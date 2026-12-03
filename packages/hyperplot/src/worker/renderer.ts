import type { HoverHit, TraceExtents, TraceStyle, ViewState } from '../engine/protocol';
import { GAP, M4Job, lowerBound, upperBound } from '../engine/m4';
import { buildLod, pickLevel, type LodLevel } from '../engine/lod';
import { ID_FS, ID_VS, LINE_FS, LINE_VS, MARKER_FS, MARKER_VS, SPLAT_VS } from './shaders';

/** Above this many points, opaque fixed-size markers use the id-splat path. */
const SPLAT_MIN_POINTS = 200_000;
/** Build the marker LOD pyramid for splat traces at least this large. */
const LOD_MIN_POINTS = 1_000_000;
/** Below this many points, lines draw every segment instead of M4. */
const M4_MIN_POINTS = 100_000;
/** Samples processed per scheduler slice by the incremental M4 job. */
const M4_SLICE = 1_500_000;
/** Build the residual (lo) position buffer once the view is this deep. */
const LO_ZOOM_THRESHOLD = 1e-3;
const GAP_HI = 3.0e38;

interface M4State {
  hi: WebGLBuffer;
  lo: WebGLBuffer | null;
  count: number;
  cov0: number;
  cov1: number;
  colsPerUnit: number;
}

interface GpuLodLevel extends LodLevel {
  count: number;
  buf: WebGLBuffer | null;
}

interface PendingM4 {
  job: M4Job;
  cov0: number;
  cov1: number;
  colsPerUnit: number;
}

export interface TraceData {
  gen: number;
  n: number;
  x: Float64Array | null;
  y: Float64Array | null;
  gotX: number;
  gotY: number;
  ready: boolean;
  ext: TraceExtents | null;
  ox: number;
  oy: number;
  // GPU state (rebuilt lazily after context loss)
  hi: WebGLBuffer | null;
  lo: WebGLBuffer | null;
  loWanted: boolean;
  idTex: WebGLTexture | null;
  idFbo: WebGLFramebuffer | null;
  idW: number;
  idH: number;
  idScale: [number, number];
  /** frame serial the id buffer was rendered for; -1 if stale */
  idFrame: number;
  m4: M4State | null;
  m4Pending: PendingM4 | null;
  /** row width of the position textures (buffers are padded to full rows) */
  posW: number;
  posTex: WebGLTexture | null;
  loTex: WebGLTexture | null;
  lod: GpuLodLevel[] | null;
  lodJob: Generator<void, LodLevel[]> | null;
}

interface Programs {
  marker: Prog;
  splat: Prog;
  id: Prog;
  line: Prog;
}

interface Prog {
  p: WebGLProgram;
  a: Record<string, number>;
  u: Record<string, WebGLUniformLocation | null>;
}

export function emptyTrace(gen: number, n: number): TraceData {
  return {
    gen,
    n,
    x: null,
    y: null,
    gotX: 0,
    gotY: 0,
    ready: false,
    ext: null,
    ox: 0,
    oy: 0,
    hi: null,
    lo: null,
    loWanted: false,
    idTex: null,
    idFbo: null,
    idW: 0,
    idH: 0,
    idScale: [1, 1],
    idFrame: -1,
    m4: null,
    m4Pending: null,
    posW: 0,
    posTex: null,
    loTex: null,
    lod: null,
    lodJob: null,
  };
}

/** Scan a finished trace: extents, sortedness, origin. */
export function analyse(t: TraceData, index: number): TraceExtents {
  const x = t.x!;
  const y = t.y!;
  const n = t.n;
  let xmin = Infinity;
  let xmax = -Infinity;
  let ymin = Infinity;
  let ymax = -Infinity;
  let finite = 0;
  let sorted = true;
  let prev = -Infinity;
  for (let i = 0; i < n; i++) {
    const xv = x[i];
    const yv = y[i];
    if (xv - xv !== 0) {
      sorted = false;
      continue;
    }
    if (xv < prev) sorted = false;
    prev = xv;
    if (yv - yv !== 0) continue;
    finite++;
    if (xv < xmin) xmin = xv;
    if (xv > xmax) xmax = xv;
    if (yv < ymin) ymin = yv;
    if (yv > ymax) ymax = yv;
  }
  t.ox = finite ? (xmin + xmax) / 2 : 0;
  t.oy = finite ? (ymin + ymax) / 2 : 0;
  return { trace: index, gen: t.gen, count: n, finite, xmin, xmax, ymin, ymax, xSorted: sorted };
}

export class Renderer {
  private gl: WebGL2RenderingContext | null = null;
  private progs: Programs | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  /** attribute-less draws (splat pass) */
  private emptyVao: WebGLVertexArrayObject | null = null;
  private maxTex = 4096;
  /** GPU pass timing (debug/bench); null when the extension is unavailable */
  private timerExt: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null = null;
  private queries: { q: WebGLQuery; label: string }[] = [];
  private activeQuery: WebGLQuery | null = null;
  readonly gpuMs: Record<string, number> = {};
  /** set during render when a trace started background work */
  private workQueued = false;
  private frameSerial = 0;
  readonly maxPointSize: number;
  readonly rendererName: string;

  constructor(
    private canvas: OffscreenCanvas,
    private onContextRestored: () => void,
  ) {
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.gl = null;
      this.progs = null;
    });
    canvas.addEventListener('webglcontextrestored', () => {
      this.init();
      this.onContextRestored();
    });
    this.init();
    const gl = this.gl!;
    const range = gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE) as Float32Array;
    this.maxPointSize = range ? range[1] : 64;
    this.rendererName = 'webgl2';
  }

  get alive() {
    return this.gl !== null;
  }

  private init() {
    const gl = this.canvas.getContext('webgl2', {
      antialias: false,
      alpha: true,
      premultipliedAlpha: true,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    }) as WebGL2RenderingContext | null;
    if (!gl) throw new Error('WebGL2 is not available in this worker');
    this.gl = gl;
    this.progs = {
      marker: this.program(MARKER_VS, MARKER_FS, ['a_hi', 'a_lo'], ['u_center', 'u_scale', 'u_size', 'u_color']),
      splat: this.program(SPLAT_VS, MARKER_FS, [], [
        'u_center', 'u_scale', 'u_size', 'u_color', 'u_ids', 'u_pos', 'u_loTex', 'u_hasLo', 'u_idW', 'u_posW',
      ]),
      id: this.program(ID_VS, ID_FS, ['a_hi', 'a_lo'], ['u_center', 'u_scale', 'u_idScale']),
      line: this.program(LINE_VS, LINE_FS, ['a_hi0', 'a_lo0', 'a_hi1', 'a_lo1'], [
        'u_center', 'u_scale', 'u_vp', 'u_halfWidth', 'u_color',
      ]),
    };
    this.vao = gl.createVertexArray();
    this.emptyVao = gl.createVertexArray();
    this.maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    this.timerExt = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    this.queries = [];
  }

  private beginTimer(label: string) {
    const gl = this.gl!;
    if (!this.timerExt || this.activeQuery) return;
    const q = gl.createQuery()!;
    gl.beginQuery(this.timerExt.TIME_ELAPSED_EXT, q);
    this.activeQuery = q;
    this.queries.push({ q, label });
  }

  private endTimer() {
    if (!this.timerExt || !this.activeQuery) return;
    this.gl!.endQuery(this.timerExt.TIME_ELAPSED_EXT);
    this.activeQuery = null;
  }

  /** Collect finished timer queries into an exponential moving average. */
  private pollTimers() {
    const gl = this.gl!;
    if (!this.timerExt) return;
    const disjoint = gl.getParameter(this.timerExt.GPU_DISJOINT_EXT);
    const keep: typeof this.queries = [];
    for (const it of this.queries) {
      if (!gl.getQueryParameter(it.q, gl.QUERY_RESULT_AVAILABLE)) {
        keep.push(it);
        continue;
      }
      if (!disjoint) {
        const ms = (gl.getQueryParameter(it.q, gl.QUERY_RESULT) as number) / 1e6;
        const prev = this.gpuMs[it.label];
        this.gpuMs[it.label] = prev === undefined ? ms : prev * 0.8 + ms * 0.2;
      }
      gl.deleteQuery(it.q);
    }
    this.queries = keep.slice(-64);
  }

  /** Drop GPU resources of a trace (data stays; they are rebuilt lazily). */
  releaseGpu(t: TraceData) {
    const gl = this.gl;
    if (gl) {
      if (t.hi) gl.deleteBuffer(t.hi);
      if (t.lo) gl.deleteBuffer(t.lo);
      if (t.idTex) gl.deleteTexture(t.idTex);
      if (t.idFbo) gl.deleteFramebuffer(t.idFbo);
      if (t.posTex) gl.deleteTexture(t.posTex);
      if (t.loTex) gl.deleteTexture(t.loTex);
      for (const l of t.lod ?? []) if (l.buf) gl.deleteBuffer(l.buf);
      if (t.m4) {
        gl.deleteBuffer(t.m4.hi);
        if (t.m4.lo) gl.deleteBuffer(t.m4.lo);
      }
    }
    t.hi = t.lo = null;
    t.idTex = null;
    t.idFbo = null;
    t.idW = t.idH = 0;
    t.idFrame = -1;
    t.posTex = t.loTex = null;
    t.m4 = null;
    t.m4Pending = null;
    t.lod = null;
    t.lodJob = null;
  }

  /** Forget GPU handles without deleting (after context loss). */
  forgetGpu(t: TraceData) {
    t.hi = t.lo = null;
    t.idTex = null;
    t.idFbo = null;
    t.idW = t.idH = 0;
    t.idFrame = -1;
    t.posTex = t.loTex = null;
    t.m4 = null;
    for (const l of t.lod ?? []) l.buf = null;
  }

  /**
   * Render one frame. Returns the per-trace LOD description and whether
   * background work (M4) is pending.
   */
  render(view: ViewState, traces: (TraceData | undefined)[], styles: TraceStyle[]): { lod: string[]; pending: boolean } {
    const gl = this.gl;
    const lod: string[] = [];
    let pending = false;
    if (!gl || !this.progs) return { lod, pending };
    this.frameSerial++;
    this.workQueued = false;
    this.pollTimers();
    const dpr = view.dpr;
    const cw = Math.max(1, Math.round(view.width * dpr));
    const ch = Math.max(1, Math.round(view.height * dpr));
    if (this.canvas.width !== cw || this.canvas.height !== ch) {
      this.canvas.width = cw;
      this.canvas.height = ch;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, cw, ch);
    gl.disable(gl.SCISSOR_TEST);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    for (const style of styles) {
      const t = traces[style.index];
      if (!style.visible || !t || !t.ready || !t.ext || t.ext.finite === 0) {
        lod.push('none');
        continue;
      }
      this.updatePrecision(t, view);
      const parts: string[] = [];
      if (style.lines && t.n > 1) {
        const r = this.drawLines(gl, t, style, view);
        parts.push(r.lod);
        pending = pending || r.pending;
      }
      if (style.markers) parts.push(this.drawMarkers(gl, t, style, view));
      lod.push(parts.join('+'));
    }
    return { lod, pending: pending || this.workQueued };
  }

  // ---------------------------------------------------------------- buffers

  /** Deep zoom needs the float32 residual so positions stay exact. */
  private updatePrecision(t: TraceData, view: ViewState) {
    if (t.loWanted) return;
    const ext = t.ext!;
    const xs = Math.abs(view.xr[1] - view.xr[0]);
    const ys = Math.abs(view.yr[1] - view.yr[0]);
    const deep =
      (ext.xmax > ext.xmin && xs < (ext.xmax - ext.xmin) * LO_ZOOM_THRESHOLD) ||
      (ext.ymax > ext.ymin && ys < (ext.ymax - ext.ymin) * LO_ZOOM_THRESHOLD);
    if (!deep) return;
    t.loWanted = true;
    // an M4 reduction built without residuals must be rebuilt
    if (t.m4 && !t.m4.lo) {
      this.gl!.deleteBuffer(t.m4.hi);
      t.m4 = null;
    }
  }

  /**
   * Full-resolution position buffers. Built lazily: the M4 line path never
   * needs them, only markers, direct lines and hover picking do.
   */
  private ensureBuffers(t: TraceData) {
    const gl = this.gl!;
    if (!t.hi) {
      const n = t.n;
      const x = t.x!;
      const y = t.y!;
      const ox = t.ox;
      const oy = t.oy;
      // pad to whole texture rows so the buffer can also fill the position texture
      let w = 4096;
      while (Math.ceil(n / w) > this.maxTex) w *= 2;
      t.posW = w;
      const padded = Math.ceil(n / w) * w;
      const hi = new Float32Array(padded * 2);
      for (let j = n * 2; j < padded * 2; j += 2) hi[j] = GAP_HI;
      for (let i = 0, j = 0; i < n; i++, j += 2) {
        const xv = x[i];
        const yv = y[i];
        if (xv - xv !== 0 || yv - yv !== 0) {
          hi[j] = GAP_HI;
          hi[j + 1] = 0;
        } else {
          hi[j] = xv - ox;
          hi[j + 1] = yv - oy;
        }
      }
      t.hi = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, t.hi);
      gl.bufferData(gl.ARRAY_BUFFER, hi, gl.STATIC_DRAW);
    }
    if (t.loWanted && !t.lo) {
      const n = t.n;
      const x = t.x!;
      const y = t.y!;
      const lo = new Float32Array(Math.ceil(n / t.posW) * t.posW * 2);
      for (let i = 0, j = 0; i < n; i++, j += 2) {
        const dx = x[i] - t.ox;
        const dy = y[i] - t.oy;
        if (dx - dx !== 0 || dy - dy !== 0) continue;
        lo[j] = dx - Math.fround(dx);
        lo[j + 1] = dy - Math.fround(dy);
      }
      t.lo = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, t.lo);
      gl.bufferData(gl.ARRAY_BUFFER, lo, gl.STATIC_DRAW);
    }
  }

  private setPosition(prog: Prog, t: TraceData, view: ViewState) {
    const gl = this.gl!;
    const cx = (view.xr[0] + view.xr[1]) / 2 - t.ox;
    const cy = (view.yr[0] + view.yr[1]) / 2 - t.oy;
    const cxh = Math.fround(cx);
    const cyh = Math.fround(cy);
    gl.uniform4f(prog.u.u_center, cxh, cyh, cx - cxh, cy - cyh);
    gl.uniform2f(prog.u.u_scale, 2 / (view.xr[1] - view.xr[0]), 2 / (view.yr[1] - view.yr[0]));
  }

  private bindAttr(loc: number, buf: WebGLBuffer | null, offset: number, divisor: number) {
    const gl = this.gl!;
    if (loc < 0) return;
    if (buf) {
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 8, offset);
      gl.vertexAttribDivisor(loc, divisor);
    } else {
      gl.disableVertexAttribArray(loc);
      gl.vertexAttrib2f(loc, 0, 0);
    }
  }

  private plotViewport(view: ViewState) {
    const gl = this.gl!;
    const d = view.dpr;
    const x = Math.round(view.plot.x * d);
    const w = Math.round((view.plot.x + view.plot.w) * d) - x;
    const top = Math.round(view.plot.y * d);
    const h = Math.round((view.plot.y + view.plot.h) * d) - top;
    const y = this.canvas.height - top - h;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(x, y, w, h);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(x, y, w, h);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    return { w, h };
  }

  // ---------------------------------------------------------------- markers

  private drawMarkers(gl: WebGL2RenderingContext, t: TraceData, s: TraceStyle, view: ViewState): string {
    this.ensureBuffers(t);
    const alpha = s.marker.color[3] * s.marker.opacity * s.opacity;
    const size = Math.min(s.marker.size * view.dpr, this.maxPointSize - 1);
    const c = s.marker.color;
    // Opaque same-size markers: only the last-drawn sample per pixel can be
    // visible, so draw just those (pixel-equivalent for a single colour).
    const splat = t.n >= SPLAT_MIN_POINTS && alpha >= 1;
    if (splat) {
      if (!t.lod && !t.lodJob && t.n >= LOD_MIN_POINTS) {
        const e = t.ext!;
        t.lodJob = buildLod({ x: t.x!, y: t.y!, n: t.n, xmin: e.xmin, xmax: e.xmax, ymin: e.ymin, ymax: e.ymax });
      }
      if (t.lodJob) this.workQueued = true;
      const level = this.renderIds(t, s, view, true);
      this.ensurePosTextures(t);
      const prog = this.progs!.splat;
      this.plotViewport(view);
      gl.useProgram(prog.p);
      gl.bindVertexArray(this.emptyVao);
      this.setPosition(prog, t, view);
      gl.uniform1f(prog.u.u_size, size);
      gl.uniform4f(prog.u.u_color, c[0] * alpha, c[1] * alpha, c[2] * alpha, alpha);
      gl.uniform1i(prog.u.u_idW, t.idW);
      gl.uniform1i(prog.u.u_posW, t.posW);
      gl.uniform1i(prog.u.u_hasLo, t.loTex ? 1 : 0);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, t.idTex);
      gl.uniform1i(prog.u.u_ids, 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, t.posTex);
      gl.uniform1i(prog.u.u_pos, 1);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, t.loTex ?? t.posTex);
      gl.uniform1i(prog.u.u_loTex, 2);
      this.beginTimer('splatPass');
      gl.drawArrays(gl.POINTS, 0, t.idW * t.idH);
      this.endTimer();
      for (const unit of [gl.TEXTURE2, gl.TEXTURE1, gl.TEXTURE0]) {
        gl.activeTexture(unit);
        gl.bindTexture(gl.TEXTURE_2D, null);
      }
      return level ? `markers:splat(lod ${level.grid}: ${level.count})` : 'markers:splat';
    }

    const prog = this.progs!.marker;
    this.plotViewport(view);
    gl.useProgram(prog.p);
    gl.bindVertexArray(this.vao);
    this.bindAttr(prog.a.a_hi, t.hi, 0, 0);
    this.bindAttr(prog.a.a_lo, t.lo, 0, 0);
    this.setPosition(prog, t, view);
    gl.uniform1f(prog.u.u_size, size);
    gl.uniform4f(prog.u.u_color, c[0] * alpha, c[1] * alpha, c[2] * alpha, alpha);
    this.beginTimer('markersDirect');
    gl.drawArrays(gl.POINTS, 0, t.n);
    this.endTimer();
    return 'markers:direct';
  }

  /** Position textures filled GPU-side from the (row-padded) vertex buffers. */
  private ensurePosTextures(t: TraceData) {
    const gl = this.gl!;
    const rows = Math.ceil(t.n / t.posW);
    const fill = (buf: WebGLBuffer) => {
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RG32F, t.posW, rows);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, buf);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, t.posW, rows, gl.RG, gl.FLOAT, 0);
      gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, null);
      gl.bindTexture(gl.TEXTURE_2D, null);
      return tex;
    };
    if (!t.posTex && t.hi) t.posTex = fill(t.hi);
    if (!t.loTex && t.lo) t.loTex = fill(t.lo);
  }

  /** Render the id buffer: one 1px id-encoded point per sample, last wins. */
  private renderIds(t: TraceData, s: TraceStyle, view: ViewState, useLod = false): GpuLodLevel | null {
    const gl = this.gl!;
    const margin = Math.ceil((s.markers ? s.marker.size : 0) / 2) + 1;
    const pw = Math.max(1, Math.round(view.plot.w));
    const ph = Math.max(1, Math.round(view.plot.h));
    const w = pw + 2 * margin;
    const h = ph + 2 * margin;
    if (!t.idTex || t.idW !== w || t.idH !== h) {
      if (t.idTex) gl.deleteTexture(t.idTex);
      if (t.idFbo) gl.deleteFramebuffer(t.idFbo);
      t.idTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t.idTex);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.bindTexture(gl.TEXTURE_2D, null);
      t.idFbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.idFbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t.idTex, 0);
      t.idW = w;
      t.idH = h;
    }
    t.idScale = [pw / w, ph / h];
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.idFbo);
    gl.viewport(0, 0, w, h);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.BLEND);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const prog = this.progs!.id;
    this.beginTimer('idPass');
    gl.useProgram(prog.p);
    gl.bindVertexArray(this.vao);
    this.bindAttr(prog.a.a_hi, t.hi, 0, 0);
    this.bindAttr(prog.a.a_lo, t.lo, 0, 0);
    this.setPosition(prog, t, view);
    gl.uniform2f(prog.u.u_idScale, t.idScale[0], t.idScale[1]);
    const level =
      useLod && t.lod
        ? pickLevel(t.lod, Math.abs(view.xr[1] - view.xr[0]) / view.plot.w, Math.abs(view.yr[1] - view.yr[0]) / view.plot.h)
        : null;
    if (level) {
      // gl_VertexID is the element value, so ids stay original sample indices
      if (!level.buf) {
        level.buf = gl.createBuffer();
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, level.buf);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, level.indices, gl.STATIC_DRAW);
      } else gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, level.buf);
      gl.drawElements(gl.POINTS, level.count, gl.UNSIGNED_INT, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
    } else {
      gl.drawArrays(gl.POINTS, 0, t.n);
    }
    this.endTimer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    t.idFrame = this.frameSerial;
    return level;
  }

  // ---------------------------------------------------------------- lines

  private drawLines(gl: WebGL2RenderingContext, t: TraceData, s: TraceStyle, view: ViewState): { lod: string; pending: boolean } {
    let hi: WebGLBuffer | null;
    let lo: WebGLBuffer | null;
    let count = t.n;
    let lod = 'lines:direct';
    let pending = false;
    if (!(t.ext!.xSorted && t.n >= M4_MIN_POINTS)) {
      this.ensureBuffers(t);
      hi = t.hi;
      lo = t.lo;
    } else {
      const r = this.m4For(t, view);
      pending = r.pending;
      if (!t.m4) return { lod: 'lines:pending', pending: true };
      hi = t.m4.hi;
      lo = t.m4.lo;
      count = t.m4.count;
      lod = `lines:m4(${count})${r.stale ? ':stale' : ''}`;
    }
    if (count < 2) return { lod, pending };
    const prog = this.progs!.line;
    const vp = this.plotViewport(view);
    gl.useProgram(prog.p);
    gl.bindVertexArray(this.vao);
    this.bindAttr(prog.a.a_hi0, hi, 0, 1);
    this.bindAttr(prog.a.a_hi1, hi, 8, 1);
    this.bindAttr(prog.a.a_lo0, lo, 0, 1);
    this.bindAttr(prog.a.a_lo1, lo, 8, 1);
    this.setPosition(prog, t, view);
    gl.uniform2f(prog.u.u_vp, vp.w, vp.h);
    const half = (s.line.width * view.dpr) / 2;
    gl.uniform1f(prog.u.u_halfWidth, half);
    const c = s.line.color;
    const a = c[3] * s.opacity;
    gl.uniform4f(prog.u.u_color, c[0] * a, c[1] * a, c[2] * a, a);
    this.beginTimer('lines');
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count - 1);
    this.endTimer();
    // reset divisors so the marker/id programs see per-vertex attributes
    for (const loc of [prog.a.a_hi0, prog.a.a_hi1, prog.a.a_lo0, prog.a.a_lo1]) {
      if (loc >= 0) gl.vertexAttribDivisor(loc, 0);
    }
    return { lod, pending };
  }

  /**
   * Make sure an M4 reduction covering the view exists. Coverage spans one
   * view-width on each side so panning reuses it; a finer or coarser zoom
   * triggers an incremental rebuild while the stale reduction keeps drawing.
   */
  private m4For(t: TraceData, view: ViewState): { pending: boolean; stale: boolean } {
    const xr0 = Math.min(view.xr[0], view.xr[1]);
    const xr1 = Math.max(view.xr[0], view.xr[1]);
    const span = xr1 - xr0;
    const cols = Math.max(1, Math.round(view.plot.w * view.dpr));
    const wantCpu = cols / span;
    const fits = (st: { cov0: number; cov1: number; colsPerUnit: number }) =>
      st.cov0 <= xr0 && st.cov1 >= xr1 && Math.abs(st.colsPerUnit / wantCpu - 1) < 0.2;
    if (t.m4 && fits(t.m4)) return { pending: false, stale: false };
    if (!t.m4Pending || !fits(t.m4Pending)) {
      const cov0 = xr0 - span;
      const cov1 = xr1 + span;
      const x = t.x!;
      const i0 = Math.max(0, lowerBound(x, cov0, t.n) - 1);
      const i1 = Math.min(t.n, upperBound(x, cov1, t.n) + 1);
      t.m4Pending = {
        job: new M4Job({ x, y: t.y!, i0, i1, x0: xr0, colsPerUnit: wantCpu }),
        cov0,
        cov1,
        colsPerUnit: wantCpu,
      };
    }
    if (!t.m4) {
      // nothing to show yet: finish synchronously (worker thread only)
      this.finishM4(t, Infinity);
      return { pending: false, stale: false };
    }
    return { pending: true, stale: true };
  }

  /** Advance pending M4 work. Returns true if a reduction was completed. */
  stepM4(t: TraceData, budget: number): boolean {
    if (!t.m4Pending) return false;
    return this.finishM4(t, budget);
  }

  hasPendingWork(traces: (TraceData | undefined)[]): boolean {
    return traces.some((t) => t && (t.m4Pending || t.lodJob));
  }

  /** Advance background jobs (M4, LOD) until the deadline. True if any finished. */
  work(traces: (TraceData | undefined)[], deadline: number): boolean {
    let finished = false;
    for (const t of traces) {
      if (!t) continue;
      while (t.m4Pending && performance.now() < deadline) {
        if (this.stepM4(t, 400_000)) finished = true;
      }
      while (t.lodJob && performance.now() < deadline) {
        const r = t.lodJob.next();
        if (r.done) {
          t.lodJob = null;
          t.lod = r.value.map((l) => ({ ...l, count: l.indices.length, buf: null }));
          finished = true;
        }
      }
    }
    return finished;
  }

  private finishM4(t: TraceData, budget: number): boolean {
    const p = t.m4Pending!;
    if (!p.job.step(budget === Infinity ? Infinity : budget)) return false;
    const gl = this.gl;
    t.m4Pending = null;
    if (!gl) return false;
    const idx = p.job.result();
    const x = t.x!;
    const y = t.y!;
    const hi = new Float32Array(idx.length * 2);
    const lo = t.loWanted ? new Float32Array(idx.length * 2) : null;
    for (let k = 0, j = 0; k < idx.length; k++, j += 2) {
      const i = idx[k];
      if (i === GAP) {
        hi[j] = GAP_HI;
        continue;
      }
      const dx = x[i] - t.ox;
      const dy = y[i] - t.oy;
      hi[j] = dx;
      hi[j + 1] = dy;
      if (lo) {
        lo[j] = dx - Math.fround(dx);
        lo[j + 1] = dy - Math.fround(dy);
      }
    }
    if (t.m4) {
      gl.deleteBuffer(t.m4.hi);
      if (t.m4.lo) gl.deleteBuffer(t.m4.lo);
    }
    const hb = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, hb);
    gl.bufferData(gl.ARRAY_BUFFER, hi, gl.STATIC_DRAW);
    let lb: WebGLBuffer | null = null;
    if (lo) {
      lb = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, lb);
      gl.bufferData(gl.ARRAY_BUFFER, lo, gl.STATIC_DRAW);
    }
    t.m4 = { hi: hb, lo: lb, count: idx.length, cov0: p.cov0, cov1: p.cov1, colsPerUnit: p.colsPerUnit };
    return true;
  }

  // ---------------------------------------------------------------- hover

  /**
   * Closest visible sample to the cursor within `radius` CSS px, read from the
   * id buffer (GPU picking) and refined with exact float64 distances.
   */
  pick(view: ViewState, traces: (TraceData | undefined)[], styles: TraceStyle[], px: number, py: number, radius: number): HoverHit | null {
    const gl = this.gl;
    if (!gl) return null;
    let best: HoverHit | null = null;
    const r = Math.ceil(radius);
    const xr = view.xr;
    const yr = view.yr;
    for (const s of styles) {
      const t = traces[s.index];
      if (!s.visible || !t || !t.ready || !t.ext || t.ext.finite === 0) continue;
      this.updatePrecision(t, view);
      this.ensureBuffers(t);
      if (t.idFrame !== this.frameSerial) this.renderIds(t, s, view);
      const pw = Math.round(view.plot.w);
      const ph = Math.round(view.plot.h);
      // cursor -> id-buffer cell
      const wx = (((px / pw) * 2 - 1) * t.idScale[0] * 0.5 + 0.5) * t.idW;
      const wy = (((1 - py / ph) * 2 - 1) * t.idScale[1] * 0.5 + 0.5) * t.idH;
      const x0 = Math.max(0, Math.floor(wx) - r);
      const y0 = Math.max(0, Math.floor(wy) - r);
      const x1 = Math.min(t.idW, Math.floor(wx) + r + 1);
      const y1 = Math.min(t.idH, Math.floor(wy) + r + 1);
      if (x1 <= x0 || y1 <= y0) continue;
      const w = x1 - x0;
      const h = y1 - y0;
      const pix = new Uint8Array(w * h * 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.idFbo);
      gl.readPixels(x0, y0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pix);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      const x = t.x!;
      const y = t.y!;
      for (let k = 0; k < w * h; k++) {
        const o = k * 4;
        const id = (pix[o] | (pix[o + 1] << 8) | (pix[o + 2] << 16) | (pix[o + 3] << 24)) >>> 0;
        if (id === 0) continue;
        const i = id - 1;
        if (i >= t.n) continue;
        const sx = ((x[i] - xr[0]) / (xr[1] - xr[0])) * view.plot.w;
        const sy = ((yr[1] - y[i]) / (yr[1] - yr[0])) * view.plot.h;
        const d = Math.hypot(sx - px, sy - py);
        if (d > radius) continue;
        // later traces are drawn on top, so they win ties
        if (!best || d < best.dist || (d === best.dist && s.index >= best.trace)) {
          best = { trace: s.index, index: i, x: x[i], y: y[i], px: sx, py: sy, dist: d };
        }
      }
    }
    return best;
  }

  // ---------------------------------------------------------------- utils

  private program(vs: string, fs: string, attrs: string[], uniforms: string[]): Prog {
    const gl = this.gl!;
    const compile = (type: number, src: string) => {
      const sh = gl.createShader(type)!;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        throw new Error('shader compile failed: ' + gl.getShaderInfoLog(sh));
      }
      return sh;
    };
    const p = gl.createProgram()!;
    gl.attachShader(p, compile(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      throw new Error('program link failed: ' + gl.getProgramInfoLog(p));
    }
    const a: Record<string, number> = {};
    for (const name of attrs) a[name] = gl.getAttribLocation(p, name);
    const u: Record<string, WebGLUniformLocation | null> = {};
    for (const name of uniforms) u[name] = gl.getUniformLocation(p, name);
    return { p, a, u };
  }
}

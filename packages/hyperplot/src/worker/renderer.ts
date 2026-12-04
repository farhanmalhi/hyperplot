import type { Column, HoverHit, ScaleStyle, TraceExtents, TraceStyle, ViewState } from '../engine/protocol';
import { GAP, M4Job, lowerBound, upperBound } from '../engine/m4';
import { glPlotRect, traceView } from './views';
import { GL_RANK } from '../engine/order';
import { axisCells, heatmapImageMode, plotlyL2p, svgCanvasShift } from '../engine/heatmapcells';
import { RunsJob } from '../engine/runs';
import { buildLod, pickLevel, type LodLevel } from '../engine/lod';
import {
  COUNT_FS,
  COUNT_VS,
  COVERAGE_FS,
  FULLSCREEN_VS,
  HEATMAP_FS,
  ID_FS,
  ID_VS,
  LINE_FS,
  LINE_VS,
  MARKER_FS,
  MARKER_VS,
  SCAN_FS,
  SPLAT_VS,
  STROKE_FS,
} from './shaders';

/** Above this many points, opaque fixed-size markers use the id-splat path. */
const SPLAT_MIN_POINTS = 200_000;
/** Build the marker LOD pyramid for traces at least this large. */
const LOD_MIN_POINTS = 1_000_000;
/** Translucent single-colour markers use the count/coverage path above this size. */
const COVERAGE_MIN_POINTS = 200_000;
/** Below this many points, lines draw every segment instead of a reduction (M4 or pixel runs). */
const LINE_LOD_MIN_POINTS = 100_000;
/** A line reduction is reused while its cell size stays within this ratio of the view's pixel size. */
const LINE_LOD_TOLERANCE = 0.2;
/**
 * Positions are float32 offsets from the trace origin, accurate to |offset| * 2^-24.
 * Once a device pixel is smaller than |offset| * 2^-20 (error above 1/16 px),
 * the float32 residuals are fetched from the main thread.
 */
const LO_PRECISION = 2 ** -20;
const GAP_HI = 3.0e38;
/** Texture uploads convert gaps to the sentinel in bands of this many samples. */
const UPLOAD_BAND = 1 << 20;

/**
 * Which part of a line trace a reduction is valid for. M4 (x sorted) covers
 * an x range at a column width; pixel runs (x unsorted) cover every pan
 * position at a cell size, so only the scale matters.
 */
interface LineLodKey {
  kind: 'm4' | 'runs';
  cov0: number;
  cov1: number;
  /** cells per data unit */
  sx: number;
  sy: number;
}

interface LineLod extends LineLodKey {
  hi: WebGLBuffer;
  lo: WebGLBuffer | null;
  count: number;
}

interface LineJob extends LineLodKey {
  job: M4Job | RunsJob;
}

interface GpuLodLevel extends LodLevel {
  count: number;
  /** element indices into the full vertex buffers (id and cull passes) */
  buf: WebGLBuffer | null;
  /** compact winner positions + counts (translucent count pass) */
  posBuf: WebGLBuffer | null;
  weightBuf: WebGLBuffer | null;
}

export interface GridData {
  rows: number;
  cols: number;
  z: Float32Array;
  xEdges: Float64Array;
  yEdges: Float64Array;
  /** how Plotly draws it: 'fast' (n x m image the browser stretches) or 'default' (bricks image); see engine/heatmapcells.ts */
  method?: 'fast' | 'default';
}

/** Lookup textures of a regular-grid heatmap for one view (see engine/heatmapcells.ts). */
interface HeatmapCells {
  key: string;
  grid: GridData;
  x: WebGLTexture;
  y: WebGLTexture;
  bytes: number;
}

/** How this browser shows Plotly's regular-grid heatmap image: decided once, from the user agent. */
const HEATMAP_IMAGE_MODE = heatmapImageMode(typeof navigator === 'undefined' ? '' : navigator.userAgent);

/** Exact (float64) statistics of a column, gathered while it streams in. */
interface ColumnStats {
  min: number;
  max: number;
  /** x only: non-decreasing with no gaps */
  sorted: boolean;
  prev: number;
  /** non-finite values seen */
  gaps: number;
}

export interface TraceData {
  gen: number;
  n: number;
  cols: Column[];
  /** float32 offsets from (ox, oy); NaN marks a gap */
  x: Float32Array | null;
  y: Float32Array | null;
  /** colour values (float32), NaN for gaps */
  c: Float32Array | null;
  /** float32 residuals for deep zoom (value = ox + x[i] + xLo[i]); filled on request */
  xLo: Float32Array | null;
  yLo: Float32Array | null;
  got: Record<Column, number>;
  loGot: { x: number; y: number };
  /** residual state: requested from the main thread once a view needs it */
  loState: 'none' | 'wanted' | 'requested' | 'ready';
  stats: Record<Column, ColumnStats>;
  /** largest |offset| per axis (precision decisions) */
  maxAbsX: number;
  maxAbsY: number;
  /** origins are the first finite value of each column */
  hasOx: boolean;
  hasOy: boolean;
  ready: boolean;
  ext: TraceExtents | null;
  ox: number;
  oy: number;
  grid: GridData | null;
  // GPU state (rebuilt lazily after context loss)
  /** interleaved positions for the direct line path (small traces only) */
  hi: WebGLBuffer | null;
  lo: WebGLBuffer | null;
  cbuf: WebGLBuffer | null;
  /** R32F position textures (vertex pulling), and residuals once loaded */
  xTex: WebGLTexture | null;
  yTex: WebGLTexture | null;
  xLoTex: WebGLTexture | null;
  yLoTex: WebGLTexture | null;
  idTex: WebGLTexture | null;
  idFbo: WebGLFramebuffer | null;
  idW: number;
  idH: number;
  idScale: [number, number];
  /** chart render serial the id buffer was rendered for; -1 if stale */
  idFrame: number;
  countTex: WebGLTexture | null;
  countFbo: WebGLFramebuffer | null;
  countW: number;
  countH: number;
  lineLod: LineLod | null;
  lineJob: LineJob | null;
  /** row width of the position textures */
  posW: number;
  lod: GpuLodLevel[] | null;
  lodJob: Generator<void, LodLevel[]> | null;
  zTex: WebGLTexture | null;
  xeTex: WebGLTexture | null;
  yeTex: WebGLTexture | null;
  /** regular-grid heatmaps: cell index per device column / row of the plot area, for one view */
  cells: HeatmapCells | null;
  /** bytes of GPU memory held by this trace */
  gpuBytes: number;
}

interface Prog {
  p: WebGLProgram;
  vs: WebGLShader;
  fs: WebGLShader;
  a: Record<string, number>;
  u: Record<string, WebGLUniformLocation | null>;
  attrs: string[];
  uniforms: string[];
}

const PULL_UNIFORMS = ['u_px', 'u_py', 'u_pxLo', 'u_pyLo', 'u_posW', 'u_hasLo'];

type ProgName = 'marker' | 'splat' | 'id' | 'line' | 'stroke' | 'count' | 'scan' | 'coverage' | 'heatmap';

interface Scratch {
  tex: WebGLTexture;
  fbo: WebGLFramebuffer;
  w: number;
  h: number;
}

const newStats = (): ColumnStats => ({ min: Infinity, max: -Infinity, sorted: true, prev: -Infinity, gaps: 0 });

export function emptyTrace(gen: number, n: number, cols: Column[]): TraceData {
  return {
    gen,
    n,
    cols,
    x: null,
    y: null,
    c: null,
    xLo: null,
    yLo: null,
    got: { x: 0, y: 0, c: 0 },
    loGot: { x: 0, y: 0 },
    loState: 'none',
    stats: { x: newStats(), y: newStats(), c: newStats() },
    maxAbsX: 0,
    maxAbsY: 0,
    hasOx: false,
    hasOy: false,
    ready: false,
    ext: null,
    ox: 0,
    oy: 0,
    grid: null,
    hi: null,
    lo: null,
    cbuf: null,
    xTex: null,
    yTex: null,
    xLoTex: null,
    yLoTex: null,
    idTex: null,
    idFbo: null,
    idW: 0,
    idH: 0,
    idScale: [1, 1],
    idFrame: -1,
    countTex: null,
    countFbo: null,
    countW: 0,
    countH: 0,
    lineLod: null,
    lineJob: null,
    posW: 0,
    lod: null,
    lodJob: null,
    zTex: null,
    xeTex: null,
    yeTex: null,
    cells: null,
    gpuBytes: 0,
  };
}

/**
 * One chunk of a column, as float64 from the main thread: stored as float32
 * offsets from the column's first finite value, with exact extents (and x
 * sortedness) tracked on the float64 values. With `lo`, the chunk is a
 * re-send for deep zoom and only the float32 residuals are kept.
 */
export function ingestColumn(t: TraceData, col: Column, offset: number, data: Float64Array, lo = false) {
  const n = data.length;
  if (col === 'c') {
    const c = t.c ?? (t.c = new Float32Array(t.n));
    const st = t.stats.c;
    for (let k = 0; k < n; k++) {
      const v = data[k];
      if (v - v !== 0) {
        c[offset + k] = NaN;
        continue;
      }
      c[offset + k] = v;
      if (v < st.min) st.min = v;
      if (v > st.max) st.max = v;
    }
    t.got.c += n;
    return;
  }
  const isX = col === 'x';
  if (lo) {
    const o = isX ? t.ox : t.oy;
    const out = (isX ? t.xLo : t.yLo) ?? new Float32Array(t.n);
    if (isX) t.xLo = out;
    else t.yLo = out;
    for (let k = 0; k < n; k++) {
      const d = data[k] - o;
      out[offset + k] = d - d === 0 ? d - Math.fround(d) : 0;
    }
    t.loGot[col] += n;
    return;
  }
  const arr = (isX ? t.x : t.y) ?? new Float32Array(t.n);
  if (isX) t.x = arr;
  else t.y = arr;
  const st = t.stats[col];
  const out = arr.subarray(offset, offset + n);
  let has = isX ? t.hasOx : t.hasOy;
  let o = isX ? t.ox : t.oy;
  let { min, max, prev, sorted, gaps } = st;
  let k = 0;
  if (!has) {
    // the column's first finite value is its origin
    while (k < n && data[k] - data[k] !== 0) {
      out[k++] = NaN;
      gaps++;
      sorted = false;
    }
    if (k < n) {
      has = true;
      o = data[k];
    }
  }
  // hot loops (tens of millions of samples): no per-sample branching beyond the gap test
  if (isX) {
    for (; k < n; k++) {
      const v = data[k];
      if (v - v === 0) {
        out[k] = v - o;
        if (v < prev) sorted = false;
        prev = v;
        if (v < min) min = v;
        if (v > max) max = v;
      } else {
        out[k] = NaN;
        gaps++;
        sorted = false;
      }
    }
  } else {
    for (; k < n; k++) {
      const v = data[k];
      if (v - v === 0) {
        out[k] = v - o;
        if (v < min) min = v;
        if (v > max) max = v;
      } else {
        out[k] = NaN;
        gaps++;
      }
    }
  }
  st.min = min;
  st.max = max;
  st.prev = prev;
  st.sorted = sorted;
  st.gaps = gaps;
  if (isX) {
    t.hasOx = has;
    t.ox = o;
  } else {
    t.hasOy = has;
    t.oy = o;
  }
  t.got[col] += n;
}

/** Implicit coordinates v0 + dv * i (x0/dx, y0/dy). */
export function ingestImplicit(t: TraceData, col: Column, v0: number, dv: number, lo = false) {
  const n = t.n;
  if (col === 'c') return;
  const isX = col === 'x';
  if (lo) {
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const d = dv * i;
      out[i] = d - Math.fround(d);
    }
    if (isX) t.xLo = out;
    else t.yLo = out;
    t.loGot[col] = n;
    return;
  }
  const arr = new Float32Array(n);
  for (let i = 0; i < n; i++) arr[i] = dv * i;
  const end = v0 + dv * (n - 1);
  Object.assign(t.stats[col], { min: Math.min(v0, end), max: Math.max(v0, end), sorted: dv >= 0, prev: end });
  if (isX) {
    t.x = arr;
    t.ox = v0;
    t.hasOx = true;
  } else {
    t.y = arr;
    t.oy = v0;
    t.hasOy = true;
  }
  t.got[col] = n;
}

/**
 * Extents of a finished scatter trace. Like Plotly (findExtremes per axis),
 * x and y extents are independent; `finite` counts points drawable on both.
 */
export function analyse(t: TraceData, index: number): TraceExtents {
  const x = t.x!;
  const y = t.y!;
  const n = t.n;
  const sx = t.stats.x;
  const sy = t.stats.y;
  // points drawable on both axes; only gaps in both columns need a scan
  let finite = n - sx.gaps - sy.gaps;
  if (sx.gaps && sy.gaps) {
    finite = 0;
    for (let i = 0; i < n; i++) if (x[i] - x[i] === 0 && y[i] - y[i] === 0) finite++;
  }
  t.maxAbsX = finite ? Math.max(Math.abs(sx.min - t.ox), Math.abs(sx.max - t.ox)) : 0;
  t.maxAbsY = finite ? Math.max(Math.abs(sy.min - t.oy), Math.abs(sy.max - t.oy)) : 0;
  const ext: TraceExtents = {
    trace: index,
    gen: t.gen,
    count: n,
    finite,
    xmin: sx.min,
    xmax: sx.max,
    ymin: sy.min,
    ymax: sy.max,
    xSorted: sx.sorted,
  };
  if (t.c) {
    ext.cmin = t.stats.c.min;
    ext.cmax = t.stats.c.max;
  }
  return ext;
}

/** Heatmap extents: cell edges and finite z range. */
export function analyseGrid(t: TraceData, index: number): TraceExtents {
  const g = t.grid!;
  let zmin = Infinity;
  let zmax = -Infinity;
  for (let i = 0; i < g.z.length; i++) {
    const v = g.z[i];
    if (v - v !== 0) continue;
    if (v < zmin) zmin = v;
    if (v > zmax) zmax = v;
  }
  const x0 = g.xEdges[0];
  const x1 = g.xEdges[g.cols];
  const y0 = g.yEdges[0];
  const y1 = g.yEdges[g.rows];
  t.ox = (x0 + x1) / 2;
  t.oy = (y0 + y1) / 2;
  return {
    trace: index,
    gen: t.gen,
    count: g.rows * g.cols,
    finite: Number.isFinite(zmin) ? g.rows * g.cols : 0,
    xmin: x0,
    xmax: x1,
    ymin: y0,
    ymax: y1,
    xSorted: true,
    cmin: zmin,
    cmax: zmax,
  };
}

export class Renderer {
  private gl: WebGL2RenderingContext | null = null;
  private progs: Record<ProgName, Prog> | null = null;
  private progsLinked = false;
  private parallelExt: { COMPLETION_STATUS_KHR: number } | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  /** attribute-less draws (splat, fullscreen passes) */
  private emptyVao: WebGLVertexArrayObject | null = null;
  /**
   * one-element buffer that keeps vertex attribute 0 an enabled array: desktop
   * GL needs attrib 0 enabled, and Firefox emulates it (a buffer of every
   * vertex, per draw) when it isn't
   */
  private attr0Buf: WebGLBuffer | null = null;
  private maxTex = 4096;
  /** attribute slots any program uses (reset by useVao) */
  private readonly maxAttribs = 8;
  private floatTargets = false;
  private lutCache = new Map<string, WebGLTexture>();
  /** shared line-coverage target (R8) */
  private stroke: Scratch | null = null;
  /** shared ping-pong targets for row prefix sums (R32F) */
  private scan: [Scratch, Scratch] | null = null;
  /** GPU pass timing (debug/bench); null when the extension is unavailable */
  private timerExt: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null = null;
  private queries: { q: WebGLQuery; label: string }[] = [];
  private activeQuery: WebGLQuery | null = null;
  private timerDepth = 0;
  readonly gpuMs: Record<string, number> = {};
  /** set during render when a trace started background work */
  private workQueued = false;
  /** the chart render serial currently being drawn */
  private serial = 0;
  readonly maxPointSize: number;
  readonly rendererName = 'webgl2';

  constructor(
    readonly canvas: OffscreenCanvas,
    private onContextRestored: () => void,
  ) {
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.gl = null;
      this.progs = null;
      this.progsLinked = false;
      this.lutCache.clear();
      this.stroke = null;
      this.scan = null;
    });
    canvas.addEventListener('webglcontextrestored', () => {
      this.init();
      this.onContextRestored();
    });
    this.init();
    const range = this.gl!.getParameter(this.gl!.ALIASED_POINT_SIZE_RANGE) as Float32Array;
    this.maxPointSize = range ? range[1] : 64;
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
    this.parallelExt = gl.getExtension('KHR_parallel_shader_compile');
    this.floatTargets = !!gl.getExtension('EXT_color_buffer_float');
    this.timerExt = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    this.queries = [];
    this.activeQuery = null;
    this.timerDepth = 0;
    this.maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    // start every compile now; with KHR_parallel_shader_compile they finish
    // off-thread while data uploads, and the first frame waits for them
    this.progsLinked = false;
    this.progs = {
      marker: this.startProgram(MARKER_VS, MARKER_FS, ['a_c'], [
        'u_center', 'u_scale', 'u_size', 'u_color', 'u_useScale', 'u_lut', 'u_crange', 'u_alpha', 'u_cull', 'u_ids', 'u_idScale', 'u_idSize', ...PULL_UNIFORMS,
      ]),
      splat: this.startProgram(SPLAT_VS, MARKER_FS, [], ['u_center', 'u_scale', 'u_size', 'u_color', 'u_ids', 'u_idW', ...PULL_UNIFORMS]),
      id: this.startProgram(ID_VS, ID_FS, [], ['u_center', 'u_scale', 'u_idScale', ...PULL_UNIFORMS]),
      // a_hi0 is always a buffer, so it takes location 0 for the instanced draw
      line: this.startProgram(LINE_VS, LINE_FS, ['a_hi0', 'a_lo0', 'a_hi1', 'a_lo1'], ['u_center', 'u_scale', 'u_vp', 'u_halfWidth'], true),
      stroke: this.startProgram(FULLSCREEN_VS, STROKE_FS, [], ['u_cov', 'u_vpOrigin', 'u_color']),
      count: this.startProgram(COUNT_VS, COUNT_FS, ['a_hi', 'a_w'], ['u_center', 'u_scale', 'u_idScale', 'u_pull', ...PULL_UNIFORMS]),
      scan: this.startProgram(FULLSCREEN_VS, SCAN_FS, [], ['u_src', 'u_offset', 'u_first', 'u_ksat']),
      coverage: this.startProgram(FULLSCREEN_VS, COVERAGE_FS, [], ['u_counts', 'u_prefix', 'u_vpOrigin', 'u_dpr', 'u_margin', 'u_radius', 'u_alpha', 'u_rgb']),
      heatmap: this.startProgram(FULLSCREEN_VS, HEATMAP_FS, [], [
        'u_center', 'u_scale', 'u_vpOrigin', 'u_vpSize', 'u_z', 'u_xe', 'u_ye', 'u_lut', 'u_cols', 'u_rows', 'u_zrange', 'u_smooth', 'u_alpha', 'u_fast', 'u_xc', 'u_yc',
      ]),
    };
    this.vao = gl.createVertexArray();
    this.emptyVao = gl.createVertexArray();
    this.attr0Buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.attr0Buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(1), gl.STATIC_DRAW);
    gl.bindVertexArray(this.emptyVao);
    this.dummyAttr0();
    gl.bindVertexArray(null);
    if (!this.parallelExt) this.finishPrograms();
  }

  /** True once every program has linked (polls KHR_parallel_shader_compile). */
  programsReady(): boolean {
    if (this.progsLinked) return true;
    const gl = this.gl;
    if (!gl || !this.progs) return false;
    if (this.parallelExt) {
      for (const p of Object.values(this.progs)) {
        if (!gl.getProgramParameter(p.p, this.parallelExt.COMPLETION_STATUS_KHR)) return false;
      }
    }
    this.finishPrograms();
    return true;
  }

  private finishPrograms() {
    const gl = this.gl!;
    for (const p of Object.values(this.progs!)) {
      if (!gl.getProgramParameter(p.p, gl.LINK_STATUS)) {
        throw new Error(
          'program link failed: ' + (gl.getProgramInfoLog(p.p) || gl.getShaderInfoLog(p.vs) || gl.getShaderInfoLog(p.fs)),
        );
      }
      for (const name of p.attrs) p.a[name] = gl.getAttribLocation(p.p, name);
      for (const name of p.uniforms) p.u[name] = gl.getUniformLocation(p.p, name);
    }
    this.progsLinked = true;
  }

  /**
   * Location 0 is the shader's `a_zero` input, fed by the dummy array (see
   * attr0Buf), and the named attributes bind from 1. With `firstAt0` the first
   * attribute, which must always be a buffer, takes 0 instead.
   */
  private startProgram(vsSrc: string, fsSrc: string, attrs: string[], uniforms: string[], firstAt0 = false): Prog {
    const gl = this.gl!;
    const vs = gl.createShader(gl.VERTEX_SHADER)!;
    gl.shaderSource(vs, vsSrc);
    gl.compileShader(vs);
    const fs = gl.createShader(gl.FRAGMENT_SHADER)!;
    gl.shaderSource(fs, fsSrc);
    gl.compileShader(fs);
    const p = gl.createProgram()!;
    gl.attachShader(p, vs);
    gl.attachShader(p, fs);
    if (!firstAt0) gl.bindAttribLocation(p, 0, 'a_zero');
    attrs.forEach((name, i) => gl.bindAttribLocation(p, firstAt0 ? i : i + 1, name));
    gl.linkProgram(p);
    return { p, vs, fs, a: {}, u: {}, attrs, uniforms };
  }

  // ---------------------------------------------------------------- timing

  private beginTimer(label: string) {
    const gl = this.gl!;
    if (!this.timerExt) return;
    if (this.activeQuery) {
      // nested: the outer query keeps running; skip the matching endTimer too
      this.timerDepth++;
      return;
    }
    const q = gl.createQuery()!;
    gl.beginQuery(this.timerExt.TIME_ELAPSED_EXT, q);
    this.activeQuery = q;
    this.queries.push({ q, label });
  }

  private endTimer() {
    if (!this.timerExt || !this.activeQuery) return;
    if (this.timerDepth > 0) {
      this.timerDepth--;
      return;
    }
    this.gl!.endQuery(this.timerExt.TIME_ELAPSED_EXT);
    this.activeQuery = null;
  }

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

  // ---------------------------------------------------------------- lifecycle

  releaseGpu(t: TraceData) {
    const gl = this.gl;
    if (gl) {
      for (const b of [t.hi, t.lo, t.cbuf]) if (b) gl.deleteBuffer(b);
      for (const tex of [t.idTex, t.countTex, t.xTex, t.yTex, t.xLoTex, t.yLoTex, t.zTex, t.xeTex, t.yeTex, t.cells?.x, t.cells?.y]) if (tex) gl.deleteTexture(tex);
      for (const f of [t.idFbo, t.countFbo]) if (f) gl.deleteFramebuffer(f);
      if (t.lineLod) {
        gl.deleteBuffer(t.lineLod.hi);
        if (t.lineLod.lo) gl.deleteBuffer(t.lineLod.lo);
      }
      for (const l of t.lod ?? []) for (const b of [l.buf, l.posBuf, l.weightBuf]) if (b) gl.deleteBuffer(b);
    }
    this.forgetGpu(t);
    t.lineJob = null;
    t.lod = null;
    t.lodJob = null;
  }

  /** Forget GPU handles without deleting (after context loss). */
  forgetGpu(t: TraceData) {
    t.hi = t.lo = t.cbuf = null;
    t.idTex = t.countTex = t.xTex = t.yTex = t.xLoTex = t.yLoTex = t.zTex = t.xeTex = t.yeTex = null;
    t.cells = null;
    t.idFbo = t.countFbo = null;
    t.idW = t.idH = 0;
    t.countW = t.countH = 0;
    t.idFrame = -1;
    t.lineLod = null;
    t.gpuBytes = 0;
    for (const l of t.lod ?? []) l.buf = l.posBuf = l.weightBuf = null;
  }

  /** Bytes held for a chart's traces: worker arrays and GPU resources. */
  memory(traces: (TraceData | undefined)[]): { cpu: number; gpu: number } {
    let cpu = 0;
    let gpu = 0;
    for (const t of traces) {
      if (!t) continue;
      for (const a of [t.x, t.y, t.c, t.xLo, t.yLo]) if (a) cpu += a.byteLength;
      if (t.grid) cpu += t.grid.z.byteLength + t.grid.xEdges.byteLength + t.grid.yEdges.byteLength;
      for (const l of t.lod ?? []) cpu += l.indices.byteLength + l.counts.byteLength;
      gpu += t.gpuBytes;
    }
    return { cpu, gpu };
  }

  // ---------------------------------------------------------------- frame

  /**
   * Render one chart into the shared canvas (sized to the chart). The caller
   * transfers the result out as an ImageBitmap.
   */
  render(view: ViewState, traces: (TraceData | undefined)[], styles: TraceStyle[], serial: number, order?: number[]): { lod: string[]; pending: boolean } {
    const gl = this.gl;
    // lod is indexed by trace; traces outside `order` (invisible) stay 'none'
    const lod: string[] = styles.map(() => 'none');
    if (!gl || !this.progs) return { lod, pending: false };
    this.serial = serial;
    this.workQueued = false;
    this.pollTimers();
    let pending = false;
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

    const views = new Map<string, ViewState>();
    const n = order ? order.length : styles.length;
    for (let k = 0; k < n; k++) {
      const style = styles[order ? order[k] : k];
      if (!style) continue;
      const t = traces[style.index];
      if (!style.visible || !t || !t.ready || !t.ext || t.ext.finite === 0) continue;
      let tv = traceView(view, style.xaxis, style.yaxis, views);
      if (!tv) continue;
      // several subplots: scattergl clips and maps to Plotly's truncated viewport (fractional subplot edges)
      if (view.axes && style.rank === GL_RANK) tv = { ...tv, plot: glPlotRect(tv.plot, view.height, dpr) };
      if (style.kind === 'heatmap') {
        lod[style.index] = this.drawHeatmap(gl, t, style, tv);
        continue;
      }
      this.updatePrecision(t, tv);
      const parts: string[] = [];
      if (style.lines && t.n > 1) {
        const r = this.drawLines(gl, t, style, tv);
        parts.push(r.lod);
        pending = pending || r.pending;
      }
      if (style.markers) parts.push(this.drawMarkers(gl, t, style, tv));
      lod[style.index] = parts.join('+');
    }
    return { lod, pending: pending || this.workQueued };
  }

  // ---------------------------------------------------------------- buffers

  /**
   * Deep zoom needs the float32 residuals so positions stay exact. The worker
   * sees `loState === 'wanted'` after the frame and asks the main thread.
   */
  updatePrecision(t: TraceData, view: ViewState) {
    if (t.loState !== 'none') return;
    const pxX = Math.abs(view.xr[1] - view.xr[0]) / Math.max(1, view.plot.w * view.dpr);
    const pxY = Math.abs(view.yr[1] - view.yr[0]) / Math.max(1, view.plot.h * view.dpr);
    if (pxX < t.maxAbsX * LO_PRECISION || pxY < t.maxAbsY * LO_PRECISION) t.loState = 'wanted';
  }

  /** Residuals arrived: rebuild what was built without them. */
  residualsReady(t: TraceData) {
    t.loState = 'ready';
    const gl = this.gl;
    if (!gl) return;
    if (t.lineLod && !t.lineLod.lo) {
      gl.deleteBuffer(t.lineLod.hi);
      t.gpuBytes -= t.lineLod.count * 8;
      t.lineLod = null;
    }
    if (t.hi && !t.lo) {
      gl.deleteBuffer(t.hi);
      t.gpuBytes -= t.n * 8;
      t.hi = null;
    }
  }

  private upload(data: ArrayBufferView, target: number = this.gl!.ARRAY_BUFFER): WebGLBuffer {
    const gl = this.gl!;
    const b = gl.createBuffer()!;
    gl.bindBuffer(target, b);
    gl.bufferData(target, data, gl.STATIC_DRAW);
    if (target === gl.ELEMENT_ARRAY_BUFFER) gl.bindBuffer(target, null);
    return b;
  }

  /**
   * One R32F texture per column (row width t.posW), uploaded in bands so no
   * full-size temporary is allocated. NaN gaps become the GAP_HI sentinel.
   */
  private columnTexture(data: Float32Array, n: number): WebGLTexture {
    const gl = this.gl!;
    const w = this.posWidth(n);
    const rows = Math.max(1, Math.ceil(n / w));
    gl.activeTexture(gl.TEXTURE7);
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R32F, w, rows);
    this.nearest();
    const bandRows = Math.max(1, Math.floor(UPLOAD_BAND / w));
    const tmp = new Float32Array(Math.min(rows, bandRows) * w);
    for (let r0 = 0; r0 < rows; r0 += bandRows) {
      const r1 = Math.min(rows, r0 + bandRows);
      const i0 = r0 * w;
      const i1 = Math.min(n, r1 * w);
      for (let i = i0; i < i1; i++) {
        const v = data[i];
        tmp[i - i0] = v - v === 0 ? v : GAP_HI;
      }
      tmp.fill(GAP_HI, i1 - i0, (r1 - r0) * w);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, r0, w, r1 - r0, gl.RED, gl.FLOAT, tmp, 0);
    }
    gl.bindTexture(gl.TEXTURE_2D, null);
    return tex;
  }

  private posWidth(n: number): number {
    let w = 4096;
    while (Math.ceil(n / w) > this.maxTex) w *= 2;
    return w;
  }

  /** Positions on the GPU, once: x/y textures for vertex pulling (+ residuals). */
  private ensurePositions(t: TraceData) {
    const rows = Math.max(1, Math.ceil(t.n / this.posWidth(t.n)));
    if (!t.xTex) {
      t.posW = this.posWidth(t.n);
      t.xTex = this.columnTexture(t.x!, t.n);
      t.yTex = this.columnTexture(t.y!, t.n);
      t.gpuBytes += 2 * t.posW * rows * 4;
    }
    if (t.loState === 'ready' && !t.xLoTex) {
      t.xLoTex = this.columnTexture(t.xLo!, t.n);
      t.yLoTex = this.columnTexture(t.yLo!, t.n);
      t.gpuBytes += 2 * t.posW * rows * 4;
    }
  }

  /** Per-point colour values as a vertex attribute (gaps → sentinel), uploaded in bands. */
  private ensureColors(t: TraceData) {
    if (!t.c || t.cbuf) return;
    const gl = this.gl!;
    const b = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, t.n * 4, gl.STATIC_DRAW);
    const c = t.c;
    const tmp = new Float32Array(Math.min(t.n, UPLOAD_BAND));
    for (let i0 = 0; i0 < t.n; i0 += UPLOAD_BAND) {
      const i1 = Math.min(t.n, i0 + UPLOAD_BAND);
      for (let i = i0; i < i1; i++) tmp[i - i0] = c[i] - c[i] === 0 ? c[i] : GAP_HI;
      gl.bufferSubData(gl.ARRAY_BUFFER, i0 * 4, tmp, 0, i1 - i0);
    }
    t.cbuf = b;
    t.gpuBytes += t.n * 4;
  }

  /** Interleaved vertex buffers for the direct (un-reduced) line path; small traces only. */
  private ensureLineBuffers(t: TraceData) {
    const x = t.x!;
    const y = t.y!;
    const n = t.n;
    if (!t.hi) {
      const hi = new Float32Array(n * 2);
      for (let i = 0, j = 0; i < n; i++, j += 2) {
        const xv = x[i];
        const yv = y[i];
        if (xv - xv !== 0 || yv - yv !== 0) hi[j] = GAP_HI;
        else {
          hi[j] = xv;
          hi[j + 1] = yv;
        }
      }
      t.hi = this.upload(hi);
      t.gpuBytes += hi.byteLength;
    }
    if (t.loState === 'ready' && !t.lo) {
      const lo = new Float32Array(n * 2);
      for (let i = 0, j = 0; i < n; i++, j += 2) {
        lo[j] = t.xLo![i];
        lo[j + 1] = t.yLo![i];
      }
      t.lo = this.upload(lo);
      t.gpuBytes += lo.byteLength;
    }
  }

  /** Bind the position textures to units first..first+3 for a vertex-pulling program. */
  private bindPositions(prog: Prog, t: TraceData, first: number): number {
    const gl = this.gl!;
    const lo = !!t.xLoTex;
    this.bindTex(first, t.xTex, prog.u.u_px);
    this.bindTex(first + 1, t.yTex, prog.u.u_py);
    this.bindTex(first + 2, lo ? t.xLoTex : t.xTex, prog.u.u_pxLo);
    this.bindTex(first + 3, lo ? t.yLoTex : t.yTex, prog.u.u_pyLo);
    gl.uniform1i(prog.u.u_posW, t.posW);
    gl.uniform1i(prog.u.u_hasLo, lo ? 1 : 0);
    return first + 4;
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

  /**
   * Bind the shared VAO with every attribute array disabled. Programs enable
   * what they use; a slot left enabled by another program could point at a
   * buffer deleted with its chart (INVALID_OPERATION on the next draw).
   */
  private useVao() {
    const gl = this.gl!;
    gl.bindVertexArray(this.vao);
    for (let i = 1; i < this.maxAttribs; i++) {
      gl.disableVertexAttribArray(i);
      gl.vertexAttribDivisor(i, 0);
    }
    this.dummyAttr0();
  }

  /** Attrib 0 of the bound VAO → the one-element dummy (divisor 1: one element covers any non-instanced draw). */
  private dummyAttr0() {
    const gl = this.gl!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.attr0Buf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 1, gl.FLOAT, false, 4, 0);
    gl.vertexAttribDivisor(0, 1);
  }

  /** Point an attribute at a buffer, or give it a constant when `buf` is null. */
  private bindAttr(loc: number, buf: WebGLBuffer | null, size: 1 | 2, offset: number, divisor: number, constant = 0) {
    const gl = this.gl!;
    if (loc < 0) return;
    if (buf) {
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, size * 4, offset);
      gl.vertexAttribDivisor(loc, divisor);
    } else {
      gl.disableVertexAttribArray(loc);
      if (size === 1) gl.vertexAttrib1f(loc, constant);
      else gl.vertexAttrib2f(loc, constant, constant);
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
    return { x, y, w, h };
  }

  /** 256x1 RGBA colour-scale texture, shared between traces with the same scale. */
  private lutTexture(scale: ScaleStyle): WebGLTexture {
    const gl = this.gl!;
    // creation must not disturb textures already bound for the current draw
    gl.activeTexture(gl.TEXTURE7);
    let key = '';
    for (let i = 0; i < scale.lut.length; i += 4) key += String.fromCharCode(scale.lut[i], scale.lut[i + 1], scale.lut[i + 2], scale.lut[i + 3]);
    let tex = this.lutCache.get(key);
    if (!tex) {
      tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, scale.lut.length / 4, 1);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, scale.lut.length / 4, 1, gl.RGBA, gl.UNSIGNED_BYTE, scale.lut);
      this.nearest();
      gl.bindTexture(gl.TEXTURE_2D, null);
      this.lutCache.set(key, tex);
      if (this.lutCache.size > 64) {
        const first = this.lutCache.keys().next().value as string;
        gl.deleteTexture(this.lutCache.get(first)!);
        this.lutCache.delete(first);
      }
    }
    return tex;
  }

  private nearest() {
    const gl = this.gl!;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  private bindTex(unit: number, tex: WebGLTexture | null, loc: WebGLUniformLocation | null) {
    const gl = this.gl!;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(loc, unit);
  }

  private unbindTextures(n: number) {
    const gl = this.gl!;
    for (let i = n - 1; i >= 0; i--) {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, null);
    }
  }

  // ---------------------------------------------------------------- markers

  private lodLevel(t: TraceData, view: ViewState): GpuLodLevel | null {
    if (!t.lod) return null;
    return pickLevel(t.lod, Math.abs(view.xr[1] - view.xr[0]) / view.plot.w, Math.abs(view.yr[1] - view.yr[0]) / view.plot.h);
  }

  private startLod(t: TraceData) {
    if (t.lod || t.lodJob || t.n < LOD_MIN_POINTS) return;
    const e = t.ext!;
    // in the float32 offset frame of the stored samples
    t.lodJob = buildLod({ x: t.x!, y: t.y!, n: t.n, xmin: e.xmin - t.ox, xmax: e.xmax - t.ox, ymin: e.ymin - t.oy, ymax: e.ymax - t.oy });
  }

  private drawMarkers(gl: WebGL2RenderingContext, t: TraceData, s: TraceStyle, view: ViewState): string {
    this.ensurePositions(t);
    if (s.marker.scale) this.ensureColors(t);
    const scale = s.marker.scale;
    const baseAlpha = s.marker.opacity * s.opacity;
    const alpha = scale ? baseAlpha * lutMinAlpha(scale) : s.marker.color[3] * baseAlpha;
    const size = Math.min(s.marker.size * view.dpr, this.maxPointSize - 1);
    const c = s.marker.color;

    if (t.n >= SPLAT_MIN_POINTS && alpha >= 1) {
      // Opaque same-size markers: only the last-drawn sample per pixel can be visible.
      this.startLod(t);
      if (t.lodJob) this.workQueued = true;
      const level = this.renderIds(t, s, view, true);
      const tag = level ? `(lod ${level.grid}: ${level.count})` : '';
      if (!scale) {
        // single colour: draw one marker per occupied cell (cost bounded by plot area)
        const prog = this.progs!.splat;
        this.plotViewport(view);
        gl.useProgram(prog.p);
        gl.bindVertexArray(this.emptyVao);
        this.setPosition(prog, t, view);
        gl.uniform1f(prog.u.u_size, size);
        gl.uniform4f(prog.u.u_color, c[0] * alpha, c[1] * alpha, c[2] * alpha, alpha);
        gl.uniform1i(prog.u.u_idW, t.idW);
        this.bindTex(0, t.idTex, prog.u.u_ids);
        const units = this.bindPositions(prog, t, 1);
        this.beginTimer('splatPass');
        gl.drawArrays(gl.POINTS, 0, t.idW * t.idH);
        this.endTimer();
        this.unbindTextures(units);
        return `markers:splat${tag}`;
      }
      // per-point colours: draw the winners in index order so overlaps stack like Plotly
      this.drawMarkerProgram(gl, t, s, view, size, true, level);
      return `markers:splat-ordered${tag}`;
    }

    if (t.n >= COVERAGE_MIN_POINTS && !scale && this.floatTargets) {
      this.startLod(t);
      if (t.lodJob) this.workQueued = true;
      return this.drawCoverage(gl, t, s, view);
    }

    this.drawMarkerProgram(gl, t, s, view, size, false, null);
    return 'markers:direct';
  }

  /** The general marker program: direct, or culled to id-buffer winners (`cull`). */
  private drawMarkerProgram(gl: WebGL2RenderingContext, t: TraceData, s: TraceStyle, view: ViewState, size: number, cull: boolean, level: GpuLodLevel | null) {
    const prog = this.progs!.marker;
    const scale = s.marker.scale;
    const c = s.marker.color;
    const a = c[3] * s.marker.opacity * s.opacity;
    // create the lookup texture before binding units (creation binds to the active unit)
    const lut = scale ? this.lutTexture(scale) : null;
    this.plotViewport(view);
    gl.useProgram(prog.p);
    this.useVao();
    this.bindAttr(prog.a.a_c, scale ? t.cbuf : null, 1, 0, 0);
    this.setPosition(prog, t, view);
    gl.uniform1f(prog.u.u_size, size);
    gl.uniform4f(prog.u.u_color, c[0] * a, c[1] * a, c[2] * a, a);
    gl.uniform1i(prog.u.u_useScale, scale ? 1 : 0);
    gl.uniform1f(prog.u.u_alpha, s.marker.opacity * s.opacity);
    if (scale) {
      gl.uniform2f(prog.u.u_crange, scale.min, scale.max);
      this.bindTex(0, lut, prog.u.u_lut);
    } else this.bindTex(0, null, prog.u.u_lut);
    gl.uniform1i(prog.u.u_cull, cull ? 1 : 0);
    gl.uniform2f(prog.u.u_idScale, t.idScale[0], t.idScale[1]);
    gl.uniform2f(prog.u.u_idSize, t.idW, t.idH);
    this.bindTex(1, cull ? t.idTex : null, prog.u.u_ids);
    const units = this.bindPositions(prog, t, 2);
    this.beginTimer(cull ? 'markersOrdered' : 'markersDirect');
    if (level) {
      if (!level.buf) {
        level.buf = this.upload(level.indices, gl.ELEMENT_ARRAY_BUFFER);
        t.gpuBytes += level.indices.byteLength;
      }
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, level.buf);
      gl.drawElements(gl.POINTS, level.count, gl.UNSIGNED_INT, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
    } else {
      gl.drawArrays(gl.POINTS, 0, t.n);
    }
    this.endTimer();
    this.unbindTextures(units);
  }

  /** CSS-pixel cell grid over the plot area plus a margin for marker overhang. */
  private cellGrid(s: TraceStyle, view: ViewState) {
    const margin = Math.ceil((s.markers ? s.marker.size : 0) / 2) + 1;
    const pw = Math.max(1, Math.round(view.plot.w));
    const ph = Math.max(1, Math.round(view.plot.h));
    return { margin, pw, ph, w: pw + 2 * margin, h: ph + 2 * margin };
  }

  private target(format: number, w: number, h: number): { tex: WebGLTexture; fbo: WebGLFramebuffer } {
    const gl = this.gl!;
    gl.activeTexture(gl.TEXTURE7);
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, format, w, h);
    this.nearest();
    gl.bindTexture(gl.TEXTURE_2D, null);
    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return { tex, fbo };
  }

  /** Render the id buffer: one 1px id-encoded point per sample, last wins. */
  private renderIds(t: TraceData, s: TraceStyle, view: ViewState, useLod: boolean): GpuLodLevel | null {
    const gl = this.gl!;
    const g = this.cellGrid(s, view);
    if (!t.idTex || t.idW !== g.w || t.idH !== g.h) {
      if (t.idTex) {
        gl.deleteTexture(t.idTex);
        t.gpuBytes -= t.idW * t.idH * 4;
      }
      if (t.idFbo) gl.deleteFramebuffer(t.idFbo);
      const r = this.target(gl.RGBA8, g.w, g.h);
      t.idTex = r.tex;
      t.idFbo = r.fbo;
      t.idW = g.w;
      t.idH = g.h;
      t.gpuBytes += g.w * g.h * 4;
    }
    t.idScale = [g.pw / g.w, g.ph / g.h];
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.idFbo);
    gl.viewport(0, 0, g.w, g.h);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.BLEND);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const prog = this.progs!.id;
    this.beginTimer('idPass');
    gl.useProgram(prog.p);
    gl.bindVertexArray(this.emptyVao);
    const units = this.bindPositions(prog, t, 0);
    this.setPosition(prog, t, view);
    gl.uniform2f(prog.u.u_idScale, t.idScale[0], t.idScale[1]);
    const level = useLod ? this.lodLevel(t, view) : null;
    if (level) {
      // gl_VertexID is the element value, so ids stay original sample indices
      if (!level.buf) {
        level.buf = this.upload(level.indices, gl.ELEMENT_ARRAY_BUFFER);
        t.gpuBytes += level.indices.byteLength;
      }
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, level.buf);
      gl.drawElements(gl.POINTS, level.count, gl.UNSIGNED_INT, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
    } else {
      gl.drawArrays(gl.POINTS, 0, t.n);
    }
    this.endTimer();
    this.unbindTextures(units);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    t.idFrame = this.serial;
    return level;
  }

  /**
   * Translucent single-colour markers: count samples per CSS-pixel cell
   * (LOD counts when zoomed out), prefix-sum the counts along rows, then
   * composite analytically per pixel. Each pixel is written once, at any N
   * and any marker size.
   */
  private drawCoverage(gl: WebGL2RenderingContext, t: TraceData, s: TraceStyle, view: ViewState): string {
    const g = this.cellGrid(s, view);
    if (!t.countTex || t.countW !== g.w || t.countH !== g.h) {
      if (t.countTex) {
        gl.deleteTexture(t.countTex);
        t.gpuBytes -= t.countW * t.countH * 2;
      }
      if (t.countFbo) gl.deleteFramebuffer(t.countFbo);
      const r = this.target(gl.R16F, g.w, g.h);
      t.countTex = r.tex;
      t.countFbo = r.fbo;
      t.countW = g.w;
      t.countH = g.h;
      t.gpuBytes += g.w * g.h * 2;
    }
    const idScale: [number, number] = [g.pw / g.w, g.ph / g.h];
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.countFbo);
    gl.viewport(0, 0, g.w, g.h);
    gl.disable(gl.SCISSOR_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const cp = this.progs!.count;
    gl.useProgram(cp.p);
    this.useVao();
    this.setPosition(cp, t, view);
    gl.uniform2f(cp.u.u_idScale, idScale[0], idScale[1]);
    const units = this.bindPositions(cp, t, 0);
    const level = this.lodLevel(t, view);
    this.beginTimer('countPass');
    if (level) {
      if (!level.posBuf) {
        const pos = new Float32Array(level.count * 2);
        const w = new Float32Array(level.count);
        const x = t.x!;
        const y = t.y!;
        for (let k = 0; k < level.count; k++) {
          const i = level.indices[k];
          pos[k * 2] = x[i];
          pos[k * 2 + 1] = y[i];
          w[k] = level.counts[k];
        }
        level.posBuf = this.upload(pos);
        level.weightBuf = this.upload(w);
        t.gpuBytes += pos.byteLength + w.byteLength;
      }
      gl.uniform1i(cp.u.u_pull, 0);
      this.bindAttr(cp.a.a_hi, level.posBuf, 2, 0, 0);
      this.bindAttr(cp.a.a_w, level.weightBuf, 1, 0, 0);
      gl.drawArrays(gl.POINTS, 0, level.count);
    } else {
      gl.uniform1i(cp.u.u_pull, 1);
      this.bindAttr(cp.a.a_hi, null, 2, 0, 0);
      this.bindAttr(cp.a.a_w, null, 1, 0, 0, 1);
      gl.drawArrays(gl.POINTS, 0, t.n);
    }
    this.endTimer();
    this.unbindTextures(units);

    const c = s.marker.color;
    const alpha = Math.min(0.999, c[3] * s.marker.opacity * s.opacity);
    const prefix = this.rowPrefix(t.countTex, g.w, g.h, alpha);

    const vp = this.plotViewport(view);
    const cov = this.progs!.coverage;
    gl.useProgram(cov.p);
    gl.bindVertexArray(this.emptyVao);
    this.bindTex(0, t.countTex, cov.u.u_counts);
    this.bindTex(1, prefix, cov.u.u_prefix);
    gl.uniform2f(cov.u.u_vpOrigin, vp.x, vp.y);
    gl.uniform1f(cov.u.u_dpr, view.dpr);
    gl.uniform1i(cov.u.u_margin, g.margin);
    gl.uniform1f(cov.u.u_radius, (s.marker.size * view.dpr) / 2);
    gl.uniform1f(cov.u.u_alpha, alpha);
    gl.uniform3f(cov.u.u_rgb, c[0], c[1], c[2]);
    this.beginTimer('coveragePass');
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.endTimer();
    this.unbindTextures(2);
    return `markers:coverage${level ? `(lod ${level.grid}: ${level.count})` : ''}`;
  }

  /**
   * Inclusive prefix sums along each row of a w x h count texture
   * (Hillis-Steele: ceil(log2 w) passes between two R32F targets). Counts
   * are clamped where a fully covered pixel already saturates, which keeps
   * every row sum an exact float32 integer.
   */
  private rowPrefix(src: WebGLTexture, w: number, h: number, alpha: number): WebGLTexture {
    const gl = this.gl!;
    if (!this.scan || this.scan[0].w < w || this.scan[0].h < h) {
      const nw = Math.max(w, this.scan?.[0].w ?? 0);
      const nh = Math.max(h, this.scan?.[0].h ?? 0);
      for (const t of this.scan ?? []) {
        gl.deleteTexture(t.tex);
        gl.deleteFramebuffer(t.fbo);
      }
      this.scan = [
        { ...this.target(gl.R32F, nw, nh), w: nw, h: nh },
        { ...this.target(gl.R32F, nw, nh), w: nw, h: nh },
      ];
    }
    // (1 - alpha)^ksat <= 1e-5, i.e. invisible at 8 bits; capped so w * ksat < 2^24
    const ksat = Math.min(Math.ceil(Math.log(1e-5) / Math.log(1 - alpha)), Math.floor(2 ** 24 / w));
    const prog = this.progs!.scan;
    gl.useProgram(prog.p);
    gl.bindVertexArray(this.emptyVao);
    gl.disable(gl.BLEND);
    gl.disable(gl.SCISSOR_TEST);
    gl.uniform1f(prog.u.u_ksat, ksat);
    this.beginTimer('scanPass');
    let read = src;
    let k = 0;
    for (let offset = 1, first = 1; ; offset *= 2, first = 0) {
      const out = this.scan[k];
      gl.bindFramebuffer(gl.FRAMEBUFFER, out.fbo);
      gl.viewport(0, 0, w, h);
      this.bindTex(0, read, prog.u.u_src);
      gl.uniform1i(prog.u.u_offset, offset);
      gl.uniform1i(prog.u.u_first, first);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      read = out.tex;
      k ^= 1;
      if (offset * 2 >= w) break;
    }
    this.endTimer();
    this.unbindTextures(1);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return read;
  }

  // ---------------------------------------------------------------- heatmap

  private floatTexture(data: Float32Array, w: number, h: number): WebGLTexture {
    const gl = this.gl!;
    gl.activeTexture(gl.TEXTURE7);
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R32F, w, h);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RED, gl.FLOAT, data);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    this.nearest();
    gl.bindTexture(gl.TEXTURE_2D, null);
    return tex;
  }

  private edgeTexture(edges: Float64Array, origin: number): WebGLTexture {
    const n = edges.length;
    const w = Math.min(n, 4096);
    const h = Math.ceil(n / w);
    const data = new Float32Array(w * h);
    for (let i = 0; i < n; i++) data[i] = edges[i] - origin;
    for (let i = n; i < w * h; i++) data[i] = Infinity;
    return this.floatTexture(data, w, h);
  }

  /**
   * Cell index per device column and row of the plot viewport, computed in
   * float64 the way this browser shows Plotly's heatmap image
   * (engine/heatmapcells.ts). O(width + height + cells), redone only when the
   * view or the grid changes; creates textures, so call it before binding any.
   */
  private heatmapCells(t: TraceData, g: GridData, view: ViewState, vp: { x: number; y: number; w: number; h: number }): HeatmapCells {
    const top = this.canvas.height - vp.y - vp.h; // device rows count from the canvas top
    const p = view.plot;
    const method = g.method!;
    // Plotly's svg may snap to a different pixel than our canvas at a fractional page offset (WebKit)
    const sx = view.page ? svgCanvasShift(HEATMAP_IMAGE_MODE, view.page[0], view.dpr) : 0;
    const sy = view.page ? svgCanvasShift(HEATMAP_IMAGE_MODE, view.page[1], view.dpr) : 0;
    const key = `${method},${view.dpr},${p.x + sx},${p.y + sy},${p.w},${p.h},${view.xr[0]},${view.xr[1]},${view.yr[0]},${view.yr[1]},${vp.x},${top},${vp.w},${vp.h}`;
    if (t.cells && t.cells.key === key && t.cells.grid === g) return t.cells;
    const gl = this.gl!;
    if (t.cells) {
      gl.deleteTexture(t.cells.x);
      gl.deleteTexture(t.cells.y);
      t.gpuBytes -= t.cells.bytes;
    }
    const lx = plotlyL2p(view.xr, p.w, false);
    const ly = plotlyL2p(view.yr, p.h, true);
    const ex = Float64Array.from(g.xEdges, lx);
    const ey = Float64Array.from(g.yEdges, ly);
    const cx = axisCells(ex, p.x + sx, p.w, view.dpr, vp.x, vp.w, HEATMAP_IMAGE_MODE, method);
    const cy = axisCells(ey, p.y + sy, p.h, view.dpr, top, vp.h, HEATMAP_IMAGE_MODE, method);
    t.cells = { key, grid: g, x: this.indexTexture(cx), y: this.indexTexture(cy), bytes: (cx.length + cy.length) * 4 };
    t.gpuBytes += t.cells.bytes;
    return t.cells;
  }

  /** A float index table wrapped into rows of 4096 texels (read with edgeAt). */
  private indexTexture(values: Float32Array): WebGLTexture {
    const n = Math.max(1, values.length);
    const w = Math.min(n, 4096);
    const h = Math.ceil(n / w);
    const data = new Float32Array(w * h).fill(-1);
    data.set(values);
    return this.floatTexture(data, w, h);
  }

  private drawHeatmap(gl: WebGL2RenderingContext, t: TraceData, s: TraceStyle, view: ViewState): string {
    const g = t.grid!;
    const hm = s.heatmap!;
    if (!t.zTex) {
      // NaN gaps become the sentinel the shader tests for
      const z = new Float32Array(g.z.length);
      for (let i = 0; i < z.length; i++) z[i] = g.z[i] - g.z[i] === 0 ? g.z[i] : GAP_HI;
      t.zTex = this.floatTexture(z, g.cols, g.rows);
      t.xeTex = this.edgeTexture(g.xEdges, t.ox);
      t.yeTex = this.edgeTexture(g.yEdges, t.oy);
      t.gpuBytes += g.z.byteLength + (g.cols + g.rows + 2) * 4;
    }
    // create textures before binding any: creation binds to the active unit
    const lut = this.lutTexture(hm.scale);
    const vp = this.plotViewport(view);
    // zsmooth keeps the data-space bilinear path
    const cells = g.method && !hm.smooth ? this.heatmapCells(t, g, view, vp) : null;
    const prog = this.progs!.heatmap;
    gl.useProgram(prog.p);
    gl.bindVertexArray(this.emptyVao);
    this.setPosition(prog, t, view);
    gl.uniform2f(prog.u.u_vpOrigin, vp.x, vp.y);
    gl.uniform2f(prog.u.u_vpSize, vp.w, vp.h);
    gl.uniform1i(prog.u.u_cols, g.cols);
    gl.uniform1i(prog.u.u_rows, g.rows);
    gl.uniform2f(prog.u.u_zrange, hm.scale.min, hm.scale.max);
    gl.uniform1i(prog.u.u_smooth, hm.smooth ? 1 : 0);
    gl.uniform1i(prog.u.u_fast, cells ? 1 : 0);
    gl.uniform1f(prog.u.u_alpha, s.opacity);
    this.bindTex(0, t.zTex, prog.u.u_z);
    this.bindTex(1, t.xeTex, prog.u.u_xe);
    this.bindTex(2, t.yeTex, prog.u.u_ye);
    this.bindTex(3, lut, prog.u.u_lut);
    if (cells) {
      this.bindTex(4, cells.x, prog.u.u_xc);
      this.bindTex(5, cells.y, prog.u.u_yc);
    }
    this.beginTimer('heatmap');
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.endTimer();
    this.unbindTextures(cells ? 6 : 4);
    return `heatmap(${g.cols}x${g.rows}${hm.smooth ? ' smooth' : ''})`;
  }

  // ---------------------------------------------------------------- lines

  /**
   * Two passes so a trace never blends over itself: segment coverage goes
   * into an R8 target with MAX blending (overlaps keep the larger coverage
   * instead of stacking), then one fullscreen pass writes the colour once per
   * pixel. Large traces draw a reduction: M4 when x is sorted, pixel runs
   * otherwise.
   */
  private drawLines(gl: WebGL2RenderingContext, t: TraceData, s: TraceStyle, view: ViewState): { lod: string; pending: boolean } {
    let hi: WebGLBuffer | null;
    let lo: WebGLBuffer | null;
    let count = t.n;
    let lod = 'lines:direct';
    let pending = false;
    if (t.n < LINE_LOD_MIN_POINTS) {
      this.ensureLineBuffers(t);
      hi = t.hi;
      lo = t.lo;
    } else {
      const r = this.lineLodFor(t, view);
      pending = r.pending;
      if (!t.lineLod) return { lod: 'lines:pending', pending: true };
      hi = t.lineLod.hi;
      lo = t.lineLod.lo;
      count = t.lineLod.count;
      lod = `lines:${t.lineLod.kind}(${count})${r.stale ? ':stale' : ''}`;
    }
    if (count < 2) return { lod, pending };
    const vp = this.plotViewport(view);
    const cov = this.strokeTarget(vp.w, vp.h);

    // pass 1: coverage, MAX-blended
    gl.bindFramebuffer(gl.FRAMEBUFFER, cov.fbo);
    gl.viewport(0, 0, vp.w, vp.h);
    gl.scissor(0, 0, vp.w, vp.h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.blendEquation(gl.MAX);
    gl.blendFunc(gl.ONE, gl.ONE);
    const prog = this.progs!.line;
    gl.useProgram(prog.p);
    this.useVao();
    this.bindAttr(prog.a.a_hi0, hi, 2, 0, 1);
    this.bindAttr(prog.a.a_hi1, hi, 2, 8, 1);
    this.bindAttr(prog.a.a_lo0, lo, 2, 0, 1);
    this.bindAttr(prog.a.a_lo1, lo, 2, 8, 1);
    this.setPosition(prog, t, view);
    gl.uniform2f(prog.u.u_vp, vp.w, vp.h);
    gl.uniform1f(prog.u.u_halfWidth, (s.line.width * view.dpr) / 2);
    this.beginTimer('lines');
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count - 1);
    this.endTimer();
    for (const loc of [prog.a.a_hi0, prog.a.a_hi1, prog.a.a_lo0, prog.a.a_lo1]) {
      if (loc >= 0) gl.vertexAttribDivisor(loc, 0);
    }
    gl.blendEquation(gl.FUNC_ADD);

    // pass 2: one write per covered pixel
    this.plotViewport(view);
    const comp = this.progs!.stroke;
    gl.useProgram(comp.p);
    gl.bindVertexArray(this.emptyVao);
    this.bindTex(0, cov.tex, comp.u.u_cov);
    gl.uniform2f(comp.u.u_vpOrigin, vp.x, vp.y);
    const c = s.line.color;
    const a = c[3] * s.opacity;
    gl.uniform4f(comp.u.u_color, c[0] * a, c[1] * a, c[2] * a, a);
    this.beginTimer('linesComposite');
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.endTimer();
    this.unbindTextures(1);
    return { lod, pending };
  }

  /** Shared R8 line-coverage target; grows to the largest plot drawn. */
  private strokeTarget(w: number, h: number): { tex: WebGLTexture; fbo: WebGLFramebuffer } {
    const gl = this.gl!;
    if (!this.stroke || this.stroke.w < w || this.stroke.h < h) {
      if (this.stroke) {
        gl.deleteTexture(this.stroke.tex);
        gl.deleteFramebuffer(this.stroke.fbo);
      }
      const nw = Math.max(w, this.stroke?.w ?? 0);
      const nh = Math.max(h, this.stroke?.h ?? 0);
      const r = this.target(gl.R8, nw, nh);
      this.stroke = { ...r, w: nw, h: nh };
    }
    return this.stroke;
  }

  /**
   * Make sure a line reduction valid for the view exists. M4 coverage spans
   * one view-width on each side so panning reuses it; pixel runs are valid at
   * any pan. A finer or coarser zoom triggers an incremental rebuild while the
   * stale reduction keeps drawing.
   */
  private lineLodFor(t: TraceData, view: ViewState): { pending: boolean; stale: boolean } {
    const xr0 = Math.min(view.xr[0], view.xr[1]);
    const xr1 = Math.max(view.xr[0], view.xr[1]);
    const span = xr1 - xr0;
    const sx = Math.max(1, Math.round(view.plot.w * view.dpr)) / span;
    const sy = Math.max(1, Math.round(view.plot.h * view.dpr)) / Math.abs(view.yr[1] - view.yr[0]);
    const kind = t.ext!.xSorted ? 'm4' : 'runs';
    const near = (a: number, b: number) => Math.abs(a / b - 1) < LINE_LOD_TOLERANCE;
    const fits = (k: LineLodKey) =>
      k.kind === kind &&
      near(k.sx, sx) &&
      (kind === 'm4' ? k.cov0 <= xr0 && k.cov1 >= xr1 : near(k.sy, sy));
    if (t.lineLod && fits(t.lineLod)) return { pending: false, stale: false };
    if (!t.lineJob || !fits(t.lineJob)) {
      // samples are float32 offsets from (ox, oy); residuals refine them on deep zoom
      const x = t.x!;
      const y = t.y!;
      const lo = t.loState === 'ready';
      const xLo = lo ? t.xLo : null;
      const yLo = lo ? t.yLo : null;
      if (kind === 'm4') {
        const cov0 = xr0 - span;
        const cov1 = xr1 + span;
        // widen by one float32 step: rounded offsets may sit just outside
        const ulp = t.maxAbsX * 2 ** -23;
        const i0 = Math.max(0, lowerBound(x, cov0 - t.ox - ulp, t.n) - 1);
        const i1 = Math.min(t.n, upperBound(x, cov1 - t.ox + ulp, t.n) + 1);
        t.lineJob = { kind, job: new M4Job({ x, y, xLo, yLo, i0, i1, x0: xr0 - t.ox, colsPerUnit: sx }), cov0, cov1, sx, sy };
      } else {
        // cells anchored at the trace origin, so the result does not depend on pan
        t.lineJob = { kind, job: new RunsJob({ x, y, xLo, yLo, n: t.n, x0: 0, y0: 0, sx, sy }), cov0: -Infinity, cov1: Infinity, sx, sy };
      }
    }
    if (!t.lineLod) {
      this.finishLineJob(t, Infinity);
      return { pending: false, stale: false };
    }
    return { pending: true, stale: true };
  }

  hasPendingWork(traces: (TraceData | undefined)[]): boolean {
    return traces.some((t) => t && (t.lineJob || t.lodJob));
  }

  /** Advance background jobs (line reductions, LOD) until the deadline. True if any finished. */
  work(traces: (TraceData | undefined)[], deadline: number): boolean {
    let finished = false;
    for (const t of traces) {
      if (!t) continue;
      while (t.lineJob && performance.now() < deadline) {
        if (this.finishLineJob(t, 400_000)) finished = true;
      }
      while (t.lodJob && performance.now() < deadline) {
        const r = t.lodJob.next();
        if (r.done) {
          t.lodJob = null;
          t.lod = r.value.map((l) => ({ ...l, count: l.indices.length, buf: null, posBuf: null, weightBuf: null }));
          finished = true;
        }
      }
    }
    return finished;
  }

  private finishLineJob(t: TraceData, budget: number): boolean {
    const p = t.lineJob!;
    if (!p.job.step(budget)) return false;
    const gl = this.gl;
    t.lineJob = null;
    if (!gl) return false;
    const idx = p.job.result();
    const x = t.x!;
    const y = t.y!;
    const ready = t.loState === 'ready';
    const hi = new Float32Array(idx.length * 2);
    const lo = ready ? new Float32Array(idx.length * 2) : null;
    for (let k = 0, j = 0; k < idx.length; k++, j += 2) {
      const i = idx[k];
      if (i === GAP) {
        hi[j] = GAP_HI;
        continue;
      }
      hi[j] = x[i];
      hi[j + 1] = y[i];
      if (lo) {
        lo[j] = t.xLo![i];
        lo[j + 1] = t.yLo![i];
      }
    }
    if (t.lineLod) {
      gl.deleteBuffer(t.lineLod.hi);
      if (t.lineLod.lo) gl.deleteBuffer(t.lineLod.lo);
      t.gpuBytes -= t.lineLod.count * (t.lineLod.lo ? 16 : 8);
    }
    const hb = this.upload(hi);
    const lb = lo ? this.upload(lo) : null;
    t.gpuBytes += hi.byteLength + (lo ? lo.byteLength : 0);
    t.lineLod = { kind: p.kind, hi: hb, lo: lb, count: idx.length, cov0: p.cov0, cov1: p.cov1, sx: p.sx, sy: p.sy };
    return true;
  }

  // ---------------------------------------------------------------- hover

  /**
   * Closest visible sample to the cursor within `radius` CSS px. Markers use
   * the id buffer (GPU picking) refined with exact float64 distances; sorted
   * line traces use a binary search on x instead (no full-size GPU buffers).
   */
  pick(vw: ViewState, traces: (TraceData | undefined)[], styles: TraceStyle[], px: number, py: number, radius: number, serial: number): HoverHit | null {
    const gl = this.gl;
    if (!gl) return null;
    this.serial = serial;
    let best: HoverHit | null = null;
    const views = new Map<string, ViewState>();
    const consider = (s: TraceStyle, t: TraceData, i: number, view: ViewState) => {
      const xr = view.xr;
      const yr = view.yr;
      // float32 offset (+ residual on deep zoom) back to data units; the main
      // thread replaces x/y/c with the exact input values for event payloads
      const lo = t.loState === 'ready';
      const xv = t.ox + t.x![i] + (lo ? t.xLo![i] : 0);
      const yv = t.oy + t.y![i] + (lo ? t.yLo![i] : 0);
      const sx = ((xv - xr[0]) / (xr[1] - xr[0])) * view.plot.w;
      const sy = ((yr[1] - yv) / (yr[1] - yr[0])) * view.plot.h;
      const d = Math.hypot(sx - px, sy - py);
      if (d > radius) return;
      // later traces are drawn on top, so they win ties (plotly.js 4.1.2)
      if (!best || d < best.dist || (d === best.dist && s.index >= best.trace)) {
        best = { trace: s.index, index: i, x: xv, y: yv, px: sx, py: sy, dist: d };
        if (t.c) best.c = t.c[i];
      }
    };
    for (const s of styles) {
      const t = traces[s.index];
      if (!s.visible || s.kind !== 'scatter' || !t || !t.ready || !t.ext || t.ext.finite === 0) continue;
      const view = traceView(vw, s.xaxis, s.yaxis, views);
      if (!view) continue;
      const xr = view.xr;
      if (s.lines && !s.markers && t.ext.xSorted) {
        // data-space window of +-radius px around the cursor
        const xAt = (p: number) => xr[0] + (p / view.plot.w) * (xr[1] - xr[0]);
        const a = Math.min(xAt(px - radius), xAt(px + radius));
        const b = Math.max(xAt(px - radius), xAt(px + radius));
        const ulp = t.maxAbsX * 2 ** -23;
        const i0 = lowerBound(t.x!, a - t.ox - ulp, t.n);
        const i1 = upperBound(t.x!, b - t.ox + ulp, t.n);
        for (let i = i0; i < i1; i++) if (t.y![i] - t.y![i] === 0) consider(s, t, i, view);
        continue;
      }
      this.updatePrecision(t, view);
      this.ensurePositions(t);
      if (t.idFrame !== serial) this.renderIds(t, s, view, false);
      const pw = Math.round(view.plot.w);
      const ph = Math.round(view.plot.h);
      const wx = (((px / pw) * 2 - 1) * t.idScale[0] * 0.5 + 0.5) * t.idW;
      const wy = (((1 - py / ph) * 2 - 1) * t.idScale[1] * 0.5 + 0.5) * t.idH;
      const r = Math.ceil(radius);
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
      for (let k = 0; k < w * h; k++) {
        const o = k * 4;
        const id = (pix[o] | (pix[o + 1] << 8) | (pix[o + 2] << 16) | (pix[o + 3] << 24)) >>> 0;
        if (id === 0 || id - 1 >= t.n) continue;
        consider(s, t, id - 1, view);
      }
    }
    return best;
  }
}

/** Smallest alpha in a colour scale (opaque scales qualify for the splat path). */
function lutMinAlpha(scale: ScaleStyle): number {
  let m = 255;
  for (let i = 3; i < scale.lut.length; i += 4) if (scale.lut[i] < m) m = scale.lut[i];
  return m / 255;
}

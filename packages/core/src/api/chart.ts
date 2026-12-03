/**
 * One accelerated chart bound to a graph div. Owns the overlay, the render
 * worker and the Plotly-compatible state on the div (data, layout,
 * _fullData, _fullLayout, _context).
 */
import { EngineHost } from '../engine/host';
import type { FrameInfo, HoverHit, TraceExtents, ViewState } from '../engine/protocol';
import { getAutoRange, scatterExtremes, type Extreme } from '../layout/autorange';
import {
  setScale,
  supplyLayoutDefaults,
  supplyTraceDefaults,
  traceStyle,
  type FullAxis,
  type FullLayout,
  type FullTrace,
} from '../layout/defaults';
import { numFormat } from '../layout/ticks';
import { Overlay } from '../overlay/overlay';
import { contrast } from '../util/color';
import { initEvents, type GraphDiv } from './events';
import { Interaction } from '../interact/interaction';

export const DEFAULT_CONFIG = {
  staticPlot: false,
  editable: false,
  autosizable: false,
  responsive: false,
  fillFrame: false,
  scrollZoom: 'gl3d+geo+map' as boolean | string,
  doubleClick: 'reset+autosize' as string | false,
  // plotly.js >= 4.1 default
  doubleClickDelay: 500,
  showTips: true,
  displayModeBar: 'hover' as boolean | 'hover',
  displaylogo: true,
  showLink: false,
  locale: 'en-US',
};

interface TraceRef {
  x: unknown;
  y: unknown;
  len: number;
  x0: unknown;
  dx: unknown;
  y0: unknown;
  dy: unknown;
}

type Obj = Record<string, any>;

export class Chart {
  readonly overlay: Overlay;
  readonly host: EngineHost;
  readonly interaction: Interaction;
  private refs: (TraceRef | null)[] = [];
  private gens: number[] = [];
  private extents: (TraceExtents | null)[] = [];
  private extentWaiters = new Map<string, () => void>();
  private datarevision: unknown = undefined;
  private uirevision: unknown = undefined;
  /** values of GUI-changed attributes before the user touched them (uirevision) */
  private preGUI: Record<string, unknown> = {};
  private measured = { width: 0, height: 0 };
  /** sticky like Plotly's context._hasZeroWidth/_hasZeroHeight */
  private zeroWidth = false;
  private zeroHeight = false;
  private stopResponsive: (() => void) | null = null;
  /** set by the API layer: queue a Plots.resize for this chart */
  requestResize: () => void = () => {};
  private frameId = 0;
  lastFrame: FrameInfo | null = null;
  destroyed = false;

  constructor(readonly gd: GraphDiv, config: Obj) {
    initEvents(gd);
    gd.classList.add('js-plotly-plot');
    this.overlay = new Overlay(gd);
    const offscreen = this.overlay.canvas.transferControlToOffscreen();
    this.host = new EngineHost(offscreen, { workerUrl: config?.hyperplot?.workerUrl });
    this.host.onExtents = (ext) => {
      if (ext.gen !== this.gens[ext.trace]) return;
      this.extents[ext.trace] = ext;
      const key = `${ext.trace}:${ext.gen}`;
      const w = this.extentWaiters.get(key);
      this.extentWaiters.delete(key);
      w?.();
    };
    this.host.onFrame = (info) => {
      this.lastFrame = info;
    };
    this.interaction = new Interaction(this);
  }

  get fullLayout(): FullLayout {
    return this.gd._fullLayout as FullLayout;
  }

  get fullData(): FullTrace[] {
    return this.gd._fullData as FullTrace[];
  }

  measure() {
    const cs = getComputedStyle(this.gd);
    this.measured = {
      width: parseFloat(cs.width) || parseFloat(cs.maxWidth) || 0,
      height: parseFloat(cs.height) || parseFloat(cs.maxHeight) || 0,
    };
  }

  /**
   * Full plot or react update. `isNew` re-measures the container like
   * Plotly.newPlot; react keeps the previous autosize.
   */
  async plot(data: Obj[], layout: Obj, config: Obj, isNew: boolean): Promise<void> {
    const gd = this.gd;
    const prevLayout = gd._fullLayout as FullLayout | undefined;
    gd.data = data;
    gd.layout = layout;
    gd._context = { ...DEFAULT_CONFIG, ...config };
    gd._transitionData = gd._transitionData || { _frames: [] };
    if (isNew || !prevLayout) this.measure();
    this.zeroWidth = this.zeroWidth || gd.clientWidth === 0;
    this.zeroHeight = this.zeroHeight || gd.clientHeight === 0;
    this.syncResponsive();

    const fl = supplyLayoutDefaults(layout, this.measured);
    this.applyUIRevision(fl, layout, prevLayout);
    const fd = data.map((t, i) => supplyTraceDefaults(t || {}, i, fl, data.length));
    gd._fullLayout = fl;
    gd._fullData = fd;

    this.overlay.layout(fl, this.containerSize(fl));
    this.host.setStyles(fd.map(traceStyle));
    await this.host.ready;

    const dataRevChanged = layout.datarevision !== this.datarevision;
    this.datarevision = layout.datarevision;
    await Promise.all(fd.map((t, i) => this.syncTrace(i, t, dataRevChanged)));
    if (this.destroyed) return;

    this.applyRanges();
    const id = this.redraw();
    const info = await this.host.waitFrame(id);
    this.lastFrame = info;
    if (this.destroyed) return;
    gd.emit('plotly_afterplot');
  }

  /** Re-send a trace's columns if its arrays (or datarevision) changed. */
  private async syncTrace(i: number, t: FullTrace, force: boolean) {
    const input = t._input;
    const ref: TraceRef = { x: input.x, y: input.y, len: t._length, x0: input.x0, dx: input.dx, y0: input.y0, dy: input.dy };
    const prev = this.refs[i];
    const same =
      !force &&
      prev &&
      prev.x === ref.x &&
      prev.y === ref.y &&
      prev.len === ref.len &&
      prev.x0 === ref.x0 &&
      prev.dx === ref.dx &&
      prev.y0 === ref.y0 &&
      prev.dy === ref.dy;
    if (same && this.extents[i]) return;
    const gen = (this.gens[i] ?? 0) + 1;
    this.gens[i] = gen;
    this.refs[i] = ref;
    this.extents[i] = null;
    if (t._length === 0) return;
    const done = new Promise<void>((resolve) => this.extentWaiters.set(`${i}:${gen}`, resolve));
    const current = () => this.gens[i] === gen && !this.destroyed;
    const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
    const hasX = input.x !== undefined && input.x !== null;
    const hasY = input.y !== undefined && input.y !== null;
    await this.host.sendColumn(i, gen, 'x', { values: hasX ? input.x : null, v0: num(input.x0, 0), dv: num(input.dx, 1) }, t._length, current);
    await this.host.sendColumn(i, gen, 'y', { values: hasY ? input.y : null, v0: num(input.y0, 0), dv: num(input.dy, 1) }, t._length, current);
    if (!current()) return;
    await done;
  }

  /** Autorange every axis that wants it, then write ranges back like Plotly. */
  applyRanges() {
    const fl = this.fullLayout;
    for (const ax of [fl.xaxis, fl.yaxis]) {
      if (ax.autorange !== false) {
        const r = this.autoRangeFor(ax);
        ax.range = r ?? (ax._id === 'x' ? [-1, 6] : [-1, 4]);
        if (ax.autorange === 'reversed') ax.range = [ax.range[1], ax.range[0]];
      }
      setScale(ax, fl._size);
      this.writeBack(ax);
    }
  }

  private autoRangeFor(ax: FullAxis): [number, number] | null {
    const mins: Extreme[] = [];
    const maxs: Extreme[] = [];
    this.fullData.forEach((t, i) => {
      const e = this.extents[i];
      if (t.visible !== true || !e || e.finite === 0) return;
      const markers = t.mode.split('+').includes('markers');
      const ex = scatterExtremes(e, { markers, markerSize: t.marker.size, count: t._length });
      const a = ax._id === 'x' ? ex.x : ex.y;
      mins.push(a.min);
      maxs.push(a.max);
    });
    // collapse to the binding extremes (findExtremes keeps only candidates)
    const r = getAutoRange(collapse(mins, true), collapse(maxs, false), { length: ax._length, rangemode: ax.rangemode });
    return r;
  }

  /** Plotly mirrors computed ranges into the user's layout object. */
  private writeBack(ax: FullAxis) {
    const layout = this.gd.layout as Obj;
    if (!layout) return;
    const name = ax._name;
    if (!layout[name] || typeof layout[name] !== 'object') layout[name] = {};
    const a = layout[name];
    a.range = ax.range.slice();
    a.autorange = ax.autorange;
    if (a.type === undefined || a.type === '-') a.type = 'linear';
  }

  private applyUIRevision(fl: FullLayout, layout: Obj, prev: FullLayout | undefined) {
    const rev = layout.uirevision;
    const keep = prev && rev !== undefined && rev === this.uirevision;
    this.uirevision = rev;
    if (!keep) {
      this.preGUI = {};
      return;
    }
    for (const ax of [fl.xaxis, fl.yaxis]) {
      const key = ax._name;
      if (!(key in this.preGUI)) continue;
      const before = this.preGUI[key] as { range: unknown; autorange: unknown };
      const inp = (layout[key] || {}) as Obj;
      // app did not change the attribute since the user did: keep the GUI value
      const untouched =
        JSON.stringify(inp.range ?? null) === JSON.stringify(before.range ?? null) &&
        (inp.autorange ?? null) === (before.autorange ?? null);
      if (untouched) {
        const p = prev![key] as FullAxis;
        ax.range = p.range.slice() as [number, number];
        ax.autorange = p.autorange;
      }
    }
  }

  viewState(): ViewState {
    const fl = this.fullLayout;
    const s = fl._size;
    return {
      width: fl.width,
      height: fl.height,
      dpr: window.devicePixelRatio || 1,
      plot: { x: s.l, y: s.t, w: s.w, h: s.h },
      xr: [fl.xaxis.range[0], fl.xaxis.range[1]],
      yr: [fl.yaxis.range[0], fl.yaxis.range[1]],
    };
  }

  /** Overlay + GPU frame for the current ranges. Returns the frame id. */
  redraw(): number {
    const fl = this.fullLayout;
    setScale(fl.xaxis, fl._size);
    setScale(fl.yaxis, fl._size);
    this.overlay.axes(fl);
    this.frameId = this.host.setView(this.viewState());
    return this.frameId;
  }

  /**
   * Range change from a GUI gesture. 'relayouting' during a drag, 'relayout'
   * when it ends (which also writes into gd.layout, as Plotly does).
   */
  guiRanges(xr: [number, number] | null, yr: [number, number] | null, phase: 'relayouting' | 'relayout') {
    const fl = this.fullLayout;
    const ev: Obj = {};
    const set = (ax: FullAxis, r: [number, number]) => {
      if (!(ax._name in this.preGUI)) {
        const inp = (this.gd.layout?.[ax._name] || {}) as Obj;
        this.preGUI[ax._name] = { range: inp.range?.slice?.() ?? null, autorange: inp.autorange ?? null };
      }
      ax.range = r;
      ax.autorange = false;
      ev[`${ax._name}.range[0]`] = r[0];
      ev[`${ax._name}.range[1]`] = r[1];
    };
    if (xr) set(fl.xaxis, xr);
    if (yr) set(fl.yaxis, yr);
    this.redraw();
    if (phase === 'relayout') {
      if (xr) this.writeBack(fl.xaxis);
      if (yr) this.writeBack(fl.yaxis);
    }
    this.gd.emit(`plotly_${phase}`, ev);
  }

  guiAutorange() {
    const fl = this.fullLayout;
    for (const ax of [fl.xaxis, fl.yaxis]) {
      if (!(ax._name in this.preGUI)) {
        const inp = (this.gd.layout?.[ax._name] || {}) as Obj;
        this.preGUI[ax._name] = { range: inp.range?.slice?.() ?? null, autorange: inp.autorange ?? null };
      }
      ax.autorange = true;
    }
    this.applyRanges();
    this.redraw();
    this.gd.emit('plotly_relayout', { 'xaxis.autorange': true, 'yaxis.autorange': true });
  }

  /** Plotly hover/click event payload for a picked point (fx/helpers.makeEventData). */
  eventPoint(hit: HoverHit): Obj {
    const fl = this.fullLayout;
    const t = this.fullData[hit.trace];
    const input = t._input;
    const pt: Obj = {
      data: input,
      fullData: t,
      curveNumber: hit.trace,
      pointNumber: hit.index,
      pointIndex: hit.index,
      x: hit.x,
      y: hit.y,
      xaxis: fl.xaxis,
      yaxis: fl.yaxis,
    };
    // appendArrayPointValue
    for (const [key, out] of [['customdata', 'customdata'], ['text', 'text'], ['hovertext', 'hovertext'], ['ids', 'id']] as const) {
      const v = input[key];
      if (Array.isArray(v) || ArrayBuffer.isView(v)) {
        const val = (v as ArrayLike<unknown>)[hit.index];
        if (val !== undefined) pt[out] = val;
      }
    }
    const rect = this.gd.getBoundingClientRect();
    const px = fl.xaxis._offset + hit.px;
    const py = fl.yaxis._offset + hit.py;
    pt.bbox = { x0: px + rect.left, x1: px + rect.left, y0: py + rect.top, y1: py + rect.top };
    pt.xPixel = px;
    pt.yPixel = py;
    return pt;
  }

  hoverLabel(hit: HoverHit) {
    const fl = this.fullLayout;
    const t = this.fullData[hit.trace];
    const input = t._input;
    const info = t.hoverinfo;
    if (info === 'none' || info === 'skip') return null;
    const parts = info === 'all' ? ['x', 'y', 'text', 'name'] : info.split('+');
    const xl = parts.includes('x') ? numFormat(hit.x, fl.xaxis, true) : undefined;
    const yl = parts.includes('y') ? numFormat(hit.y, fl.yaxis, true) : undefined;
    let text = xl !== undefined && yl !== undefined ? `(${xl}, ${yl})` : xl ?? yl ?? '';
    if (parts.includes('text')) {
      const src = input.hovertext ?? input.text;
      const v = Array.isArray(src) || ArrayBuffer.isView(src) ? (src as ArrayLike<unknown>)[hit.index] : src;
      if (v !== undefined && v !== null && v !== '') text += (text ? '<br>' : '') + String(v);
    }
    const name = parts.includes('name') ? t.name : undefined;
    const bg = t.mode.includes('markers') ? t._rgba.marker : t._rgba.line;
    const bgcolor = t.mode.includes('markers') ? t.marker.color : t.line.color;
    return {
      x: fl.xaxis._offset + hit.px,
      y: fl.yaxis._offset + hit.py,
      text: text || name || '',
      name: text ? name : undefined,
      bgcolor,
      bordercolor: contrast(bg),
      fontcolor: contrast(bg),
    };
  }

  /** Re-measure and re-layout for Plots.resize. */
  async resize() {
    const gd = this.gd;
    this.measure();
    const prev = this.fullLayout;
    const fl = supplyLayoutDefaults(gd.layout || {}, this.measured);
    if (fl.width === prev.width && fl.height === prev.height) return;
    for (const ax of [fl.xaxis, fl.yaxis]) {
      const p = prev[ax._name] as FullAxis;
      ax.range = p.range.slice() as [number, number];
      ax.autorange = p.autorange;
    }
    gd._fullLayout = fl;
    this.overlay.layout(fl, this.containerSize(fl));
    this.applyRanges();
    const id = this.redraw();
    await this.host.waitFrame(id);
    gd.emit('plotly_autosize', { width: fl.width, height: fl.height });
  }

  /** subroutines.js: responsive autosized charts fill the graph div. */
  private containerSize(fl: FullLayout): { width: string; height: string } {
    const ctx = this.gd._context ?? {};
    const layout = (this.gd.layout ?? {}) as Obj;
    const fill = (zero: boolean, explicit: unknown) => ctx.responsive && fl.autosize && !zero && !explicit;
    return {
      width: fill(this.zeroWidth, layout.width) ? '100%' : `${fl.width}px`,
      height: fill(this.zeroHeight, layout.height) ? '100%' : `${fl.height}px`,
    };
  }

  /** plot_api.js: config.responsive resizes on graph-div size changes (ResizeObserver). */
  private syncResponsive() {
    const gd = this.gd;
    const want = !!gd._context?.responsive;
    if (!want) {
      this.stopResponsive?.();
      this.stopResponsive = null;
      return;
    }
    if (this.stopResponsive) return;
    const resizeIfShown = () => {
      if (gd.offsetWidth && gd.offsetHeight) this.requestResize();
    };
    if (gd._context.fillFrame || typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', resizeIfShown);
      this.stopResponsive = () => window.removeEventListener('resize', resizeIfShown);
      return;
    }
    let pw = gd.offsetWidth;
    let ph = gd.offsetHeight;
    const observer = new ResizeObserver(() => {
      const w = gd.offsetWidth;
      const h = gd.offsetHeight;
      // ignore changes of one pixel or less, like plotAutoSize
      const changed = Math.abs(w - pw) > 1 || Math.abs(h - ph) > 1;
      pw = w;
      ph = h;
      if (changed && w && h) resizeIfShown();
    });
    observer.observe(gd);
    this.stopResponsive = () => observer.disconnect();
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.stopResponsive?.();
    this.stopResponsive = null;
    this.interaction.destroy();
    this.host.dispose();
    this.overlay.destroy();
    for (const w of this.extentWaiters.values()) w();
    this.extentWaiters.clear();
  }
}

/** Reduce per-trace extremes to the binding ones (autorange.js collapseMinArgs). */
function collapse(list: Extreme[], isMin: boolean): Extreme[] {
  const out: Extreme[] = [];
  for (const e of list) {
    let dominated = false;
    for (let i = out.length - 1; i >= 0; i--) {
      const o = out[i];
      const pe = e.pad + (e.extrapad ? 1e-9 : 0);
      const po = o.pad + (o.extrapad ? 1e-9 : 0);
      const beyond = isMin ? e.val <= o.val : e.val >= o.val;
      const within = isMin ? e.val >= o.val : e.val <= o.val;
      if (within && pe <= po) {
        dominated = true;
        break;
      }
      if (beyond && pe >= po) out.splice(i, 1);
    }
    if (!dominated) out.push(e);
  }
  return out;
}

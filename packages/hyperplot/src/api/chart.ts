/**
 * One accelerated chart bound to a graph div. Owns the overlay, the render
 * worker and the Plotly-compatible state on the div (data, layout,
 * _fullData, _fullLayout, _context).
 */
import { EngineHost, yieldToMain, type ColumnSource } from '../engine/host';
import type { FrameInfo, HoverHit, TraceExtents, ViewState } from '../engine/protocol';
import {
  supplyTraceDefaults,
  traceStyle,
  type FullAxis,
  type FullLayout,
  type FullTrace,
} from '../layout/defaults';
import { paintOrder } from '../engine/order';
import { allAxes, attachCategoryLists, listAxes, setScaleAll, supplySubplotDefaults, traceAxisId, type SubplotAxis, type SubplotLayout, type TraceExtremes } from '../layout/subplots';
import { axesOf, letterOf } from '../layout/axisref';
import { relinkInitial } from '../layout/initial';
import { buildAxisCategories, planSubplots, traceExtremes } from '../layout/pipeline';
import { numFormat } from '../layout/ticks';
import { Overlay } from '../overlay/overlay';
import { contrast, parseColor } from '../util/color';
import { initEvents, triggerHandler, type GraphDiv } from './events';
import { Interaction } from '../interact/interaction';
import { A11y } from '../a11y/a11y';
import type { CategoryList } from '../layout/category';
import { categoryHoverText, logHoverText, type CategoryTickAxis, type LogTickAxis } from '../layout/ticks';
import { dateHoverText, type DateTickAxis } from '../layout/dates';
import { resolveTokens, themeSetting, type ThemeTokens } from '../layout/theme';
import { Modebar, type ModebarAction } from '../overlay/modebar';
import { colorForValue, supplyColorscaleDefaults, type FullColorscale } from '../layout/colorscale';
import { applyAutoMargin, colorbarDefaults, colorbarMarginPush, colorbarPushAt, type ColorbarLayout, type MarginPush, type ReservedMargin } from '../overlay/colorbar';
import { usesMarkerScale, cleanNumber } from '../layout/defaults';
import { applyHovertemplate, HovertemplateError, NAME_ALLOWED_TAGS, pointEventData, templateString, traceMeta, type HoverLabels } from '../layout/hovertemplate';
import { plainText } from '../overlay/styledtext';
import type { HoverLabelSpec } from '../overlay/overlay';
import {
  createLegendMeasurer,
  drawLegend,
  legendAutoMargin,
  legendTraceFromFull,
  removeLegend,
  supplyLegendDefaults,
  type LegendClickState,
  type LegendHandle,
  type LegendItemEvent,
  type LegendLayout,
  type LegendMeasure,
  type LegendTitleEvent,
  type LegendTrace,
  type VisibilityUpdate,
} from '../overlay/legend';
import { notify } from '../overlay/notifier';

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
  /** axis types and category lists: a change re-sends the converted columns */
  xKey: unknown;
  yKey: unknown;
  /** marker.color (colour-scale values) or heatmap z */
  c: unknown;
  len: number;
  x0: unknown;
  dx: unknown;
  y0: unknown;
  dy: unknown;
}

type Obj = Record<string, any>;

/** Drawing.bBox for legend text: one cached measurer, rebuilt when web fonts finish loading. */
let measurer: LegendMeasure | null = null;
let fontsHooked = false;
function legendMeasure(): LegendMeasure {
  if (!measurer) measurer = createLegendMeasurer(document);
  if (!fontsHooked && typeof document !== 'undefined' && document.fonts?.ready) {
    fontsHooked = true;
    void document.fonts.ready.then(() => (measurer = null));
  }
  return measurer;
}

export class Chart {
  readonly overlay: Overlay;
  readonly host: EngineHost;
  readonly interaction: Interaction;
  readonly a11y: A11y;
  readonly modebar: Modebar;
  /** set by the API layer: queued Plotly.relayout (may hand the chart to Plotly) */
  requestRelayout: (update: Obj) => void = () => {};
  /** set by the API layer: hand this chart to Plotly and press one of its modebar buttons */
  requestHandover: (button: string) => void = () => {};
  /** set by the API layer: queued Plotly.restyle (legend clicks: _guiRestyle) */
  requestRestyle: (update: Obj, traces: number[]) => void = () => {};
  private legendTraces: LegendTrace[] = [];
  private legendLayout: LegendLayout | null = null;
  private legendHandle: LegendHandle | null = null;
  /** shared by every redraw so double clicks survive streaming updates */
  private legendClicks: LegendClickState = { mouseDownTime: 0 };
  private legendScrollY = 0;
  /** legend.uirevision of the last plot, and the trace visibility the user set through the legend */
  private legendRev: unknown = undefined;
  private visGUI = new Map<string, { pre: unknown; gui: unknown }>();
  private refs: (TraceRef | null)[] = [];
  private gens: number[] = [];
  private extents: (TraceExtents | null)[] = [];
  private extentWaiters = new Map<string, () => void>();
  private datarevision: unknown = undefined;
  private uirevision: unknown = undefined;
  /** the next applyRanges is the first plot of an empty graph (axes.saveRangeInitial) */
  private graphWasEmpty = false;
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
  private bitmapCtx: ImageBitmapRenderingContext | null;
  /** views sent to the worker, by frame id, until their frame is shown */
  private sentViews = new Map<number, ViewState>();
  /** the view the currently displayed frame was rendered for */
  private shownView: ViewState | null = null;
  /** document CSS px of the chart's top-left; null = measure again (after a layout) */
  private pagePos: [number, number] | null = null;
  private cleanups: (() => void)[] = [];
  /**
   * category lists (built from the data in Plotly's order), by axis id: one
   * list per match group, under the group's first axis id
   */
  private categories: Record<string, CategoryList> = {};
  /** zoom/pan history for undo/redo (opt-in): every axis' range by axis name */
  private history: Record<string, [number, number]>[] = [];
  private future: Record<string, [number, number]>[] = [];
  private restoring = false;
  private anim = 0;
  private tokens: ThemeTokens | null = null;
  /** each trace's extremes by axis id (null: not drawn), from the worker's extents */
  private extremes: (TraceExtremes | null)[] = [];
  private uiLayout: { fl: SubplotLayout; ui: FullLayout } | null = null;
  /** resolved colour scales per trace (marker colour scales, heatmaps) */
  private colorscales: (FullColorscale | null)[] = [];
  /** heatmap cell edges kept on the main thread for hover */
  /** per trace: re-send x/y at full precision when the worker zooms past float32 */
  private resend: ({ gen: number; run: () => Promise<void> } | null)[] = [];
  private grids: ({ xe: Float64Array; ye: Float64Array; flipX: boolean; flipY: boolean; rows: number; cols: number; xCentres: boolean; yCentres: boolean } | null)[] = [];

  constructor(readonly gd: GraphDiv, config: Obj) {
    initEvents(gd);
    gd.classList.add('js-plotly-plot');
    this.overlay = new Overlay(gd);
    this.bitmapCtx = this.overlay.canvas.getContext('bitmaprenderer');
    this.host = new EngineHost({ workerUrl: config?.hyperplot?.workerUrl });
    this.host.onExtents = (ext) => {
      if (ext.gen !== this.gens[ext.trace]) return;
      this.extents[ext.trace] = ext;
      const key = `${ext.trace}:${ext.gen}`;
      const w = this.extentWaiters.get(key);
      this.extentWaiters.delete(key);
      w?.();
    };
    // the worker keeps float32 offsets; payload values come from the input arrays
    this.host.refineHit = (hit) => {
      const v = this.pointValue(hit.trace, hit.index);
      if (v) {
        hit.x = v.x;
        hit.y = v.y;
      }
      if (hit.c !== undefined) {
        const cv = (this.fullData?.[hit.trace]?._input?.marker?.color as ArrayLike<unknown> | undefined)?.[hit.index];
        hit.c = typeof cv === 'number' ? cv : cleanNumber(cv);
      }
    };
    this.host.onPrecise = (trace, gen) => {
      const r = this.resend[trace];
      if (r && r.gen === gen) void r.run();
    };
    this.host.onFrame = (info, bitmap) => {
      this.lastFrame = info;
      if (bitmap) this.present(info.frameId, bitmap);
      if (this.features().lodBadge) this.overlay.badge(this.lodSummary(info));
    };
    this.interaction = new Interaction(this);
    this.modebar = new Modebar(this.overlay.svgContainer, (a) => this.onModebar(a));
    this.overlay.raiseHoverLayer();
    this.a11y = new A11y(
      {
        gd,
        fullLayout: () => (this.gd._fullLayout ? this.fullLayout : undefined),
        fullData: () => this.gd._fullData as FullTrace[] | undefined,
        describePoint: (trace, index) => {
          const hit = this.keyboardHit(trace, index);
          return hit ? (this.hoverLabel(hit)?.text ?? null)?.replace(/<br>/g, ', ') ?? null : null;
        },
        showPoint: (trace, index) => {
          const hit = this.keyboardHit(trace, index);
          this.overlay.hover(hit ? this.hoverLabel(hit) : null, this.fullLayout);
        },
        clearPoint: () => this.overlay.hover(null, this.fullLayout),
        zoom: (f) => this.zoomBy(f),
        pan: (dx, dy) => this.panBy(dx, dy),
      },
      this.overlay.svgContainer,
    );
    this.watchEnvironment();
  }

  /** Opt-in modern UI features (PRD 7): `config.hyperplot.ui: 'modern'` or one by one. */
  features() {
    const hp = (this.gd._context?.hyperplot ?? {}) as Obj;
    const modern = hp.ui === 'modern';
    const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    const on = (k: string) => (hp[k] === undefined ? modern : !!hp[k]);
    return { undo: on('undo'), inertia: on('inertia') && !reduced, animate: on('animate') && !reduced, lodBadge: on('lodBadge') };
  }

  /** Human summary of what the last frame drew, for the LOD badge. */
  private lodSummary(info: FrameInfo): string | null {
    const parts: string[] = [];
    const fmt = (n: number) => n.toLocaleString();
    info.lod.forEach((l, i) => {
      const t = this.fullData?.[i];
      if (!t) return;
      const lod = /\(lod (\d+): (\d+)\)/.exec(l);
      const m4 = /m4\((\d+)\)/.exec(l);
      const runs = /runs\((\d+)\)/.exec(l);
      if (lod) parts.push(`${fmt(+lod[2])} of ${fmt(t._length)} points (grid ${lod[1]}²)`);
      else if (m4) parts.push(`M4: ${fmt(+m4[1])} of ${fmt(t._length)} points, pixel-exact`);
      else if (runs) parts.push(`Pixel runs: ${fmt(+runs[1])} of ${fmt(t._length)} points, pixel-exact`);
    });
    return parts.length ? parts.join(' · ') : null;
  }

  canUndo() {
    return this.history.length > 0;
  }

  /** every axis' current range by axis name (the undo history's entries) */
  private rangesNow(): Record<string, [number, number]> {
    const out: Record<string, [number, number]> = {};
    for (const ax of listAxes(this.fl)) out[ax._name] = [ax.range[0], ax.range[1]];
    return out;
  }

  undo() {
    const prev = this.history.pop();
    if (!prev) return;
    this.future.push(this.rangesNow());
    this.restoring = true;
    this.guiAxisRanges(prev, 'relayout');
    this.restoring = false;
  }

  redo() {
    const next = this.future.pop();
    if (!next) return;
    this.history.push(this.rangesNow());
    this.restoring = true;
    this.guiAxisRanges(next, 'relayout');
    this.restoring = false;
  }

  /**
   * Animate to new ranges over ~200 ms (opt-in), emitting relayouting on the
   * way and one relayout at the end; jumps straight there otherwise.
   */
  animateRanges(xr: [number, number] | null, yr: [number, number] | null) {
    const { xa, ya } = this.primary();
    const target: Record<string, [number, number]> = {};
    if (xr) target[xa._name] = xr;
    if (yr) target[ya._name] = yr;
    this.animateTo(target);
  }

  private animateTo(target: Record<string, [number, number]>) {
    const fl = this.fl;
    if (!this.features().animate) return this.guiAxisRanges(target, 'relayout');
    cancelAnimationFrame(this.anim);
    const from: Record<string, [number, number]> = {};
    for (const name of Object.keys(target)) from[name] = [...(fl[name] as SubplotAxis).range] as [number, number];
    const t0 = performance.now();
    const lerp = (k: number) => {
      const out: Record<string, [number, number]> = {};
      for (const name of Object.keys(target)) {
        const a = from[name];
        const b = target[name];
        out[name] = [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
      }
      return out;
    };
    // undo should return to where the animation started
    this.pushHistory();
    this.restoring = true;
    const step = () => {
      const k = Math.min(1, (performance.now() - t0) / 200);
      const e = 1 - Math.pow(1 - k, 3);
      if (k < 1) {
        this.guiAxisRanges(lerp(e), 'relayouting');
        this.anim = requestAnimationFrame(step);
      } else {
        this.guiAxisRanges(target, 'relayout');
        this.restoring = false;
      }
    };
    this.anim = requestAnimationFrame(step);
  }

  private pushHistory() {
    if (!this.features().undo || this.restoring) return;
    this.history.push(this.rangesNow());
    if (this.history.length > 100) this.history.shift();
    this.future = [];
  }

  updateModebar() {
    const fl = this.fl;
    const input = (this.gd.layout ?? {}) as Obj;
    this.modebar.update({
      config: this.gd._context ?? {},
      layout: { ...fl, modebar: input.modebar },
      // Plotly's isSelectable: any (truthy-visible) scatter trace with markers
      hasMarkers: this.fullData.some((t) => t.visible === true && t.type !== 'heatmap' && t.mode.includes('markers')),
      allAxesFixed: listAxes(fl).every((a) => a.fixedrange),
      gd: this.gd,
    });
  }

  private onModebar(a: ModebarAction) {
    const fl = this.fl;
    switch (a.type) {
      case 'toImage': {
        const o = (this.gd._context?.toImageButtonOptions ?? {}) as Obj;
        void this.toImage(o).then((url) => download(url, o.filename || this.defaultFilename(), o.format || 'png'));
        return;
      }
      case 'dragmode':
        if (a.value === 'zoom' || a.value === 'pan') {
          fl.dragmode = a.value;
          const layout = this.gd.layout as Obj;
          if (layout) layout.dragmode = a.value;
          this.updateModebar();
          this.gd.emit('plotly_relayout', { dragmode: a.value });
        } else this.requestRelayout({ dragmode: a.value }); // selection: Plotly takes over
        return;
      case 'zoomIn':
        return this.zoomBy(0.5, true);
      case 'zoomOut':
        return this.zoomBy(2, true);
      case 'autoscale':
        return this.guiAutorange();
      case 'resetAxes':
        return this.resetAxes();
      case 'hovermode':
        return this.requestRelayout({ hovermode: a.value });
      case 'sendChartToCloud':
        return this.requestHandover('sendChartToCloud');
      case 'downloadJson': {
        const json = JSON.stringify({ data: this.gd.data, layout: this.gd.layout }, typedArrayReplacer);
        return download('data:application/json;charset=utf-8,' + encodeURIComponent(json), this.defaultFilename(), 'json');
      }
      case 'custom': {
        const click = a.button.click;
        if (typeof click === 'function') click(this.gd, a.event);
        return;
      }
      default:
        // spikelines, drawing tools: not accelerated, Plotly handles them
        if (a.type === 'toggleSpikelines') this.requestRelayout({ 'xaxis.showspikes': true, 'yaxis.showspikes': true });
        else if (a.type === 'drawmode') this.requestRelayout({ dragmode: (a as { value: string }).value });
    }
  }

  private defaultFilename() {
    // plotly.js 4.0: the title is the default download name
    return (this.fullLayout.title.text || 'newplot').replace(/<[^>]*>/g, '').trim() || 'newplot';
  }

  /** resetScale2d: back to the ranges the figure itself specified. */
  private resetAxes() {
    const { xa, ya } = this.primary();
    const initial = (ax: SubplotAxis): [number, number] | 'auto' => {
      const before = this.preGUI[ax._name] as { range: unknown[] | null; autorange: unknown } | undefined;
      const src = before ?? (() => {
        const inp = (this.gd.layout?.[ax._name] ?? {}) as Obj;
        return { range: inp.range ?? null, autorange: inp.autorange ?? null };
      })();
      if (src.autorange === false && Array.isArray(src.range)) {
        const r: [number, number] = [ax.r2l(src.range[0]), ax.r2l(src.range[1])];
        if (Number.isFinite(r[0]) && Number.isFinite(r[1])) return r;
      }
      return 'auto';
    };
    const xi = initial(xa);
    const yi = initial(ya);
    if (xi === 'auto' && yi === 'auto') return this.guiAutorange();
    for (const [ax, v] of [[xa, xi], [ya, yi]] as const) if (v === 'auto') ax.autorange = true;
    this.applyRanges();
    this.guiRanges(xi === 'auto' ? xa.range : xi, yi === 'auto' ? ya.range : yi, 'relayout');
  }

  /**
   * Plotly.toImage for an accelerated chart: the SVG layers plus the current
   * GPU frame, composited at `scale` (PNG/JPEG/WebP), or an SVG with the
   * frame embedded as an image (as Plotly does for WebGL traces).
   */
  async toImage(opts: Obj = {}): Promise<string> {
    const fl = this.fullLayout;
    const W = fl.width;
    const H = fl.height;
    const scale = typeof opts.scale === 'number' && opts.scale > 0 ? opts.scale : 1;
    const format = String(opts.format || 'png');
    await this.host.waitFrame(this.frameId);
    if (format === 'full-json') return JSON.stringify({ data: this.gd._fullData, layout: fl }, typedArrayReplacer);
    const s = fl._size;
    const gl = this.overlay.canvas;
    const dpr = gl.width / W || 1;
    // the plot-area part of the GPU frame as its own image
    const frame = document.createElement('canvas');
    frame.width = Math.max(1, Math.round(s.w * dpr));
    frame.height = Math.max(1, Math.round(s.h * dpr));
    frame.getContext('2d')!.drawImage(gl, s.l * dpr, s.t * dpr, s.w * dpr, s.h * dpr, 0, 0, frame.width, frame.height);
    const bgMarkup = new XMLSerializer().serializeToString(this.overlay.bg);
    if (format === 'svg') {
      const inner = bgMarkup.replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '');
      const img = `<image x="${s.l}" y="${s.t}" width="${s.w}" height="${s.h}" preserveAspectRatio="none" href="${frame.toDataURL('image/png')}"/>`;
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W * scale}" height="${H * scale}" viewBox="0 0 ${W} ${H}"><rect width="100%" height="100%" fill="${fl.paper_bgcolor}"/>${inner}${img}</svg>`;
      return 'data:image/svg+xml,' + encodeURIComponent(svg);
    }
    const out = document.createElement('canvas');
    out.width = Math.round(W * scale);
    out.height = Math.round(H * scale);
    const ctx = out.getContext('2d')!;
    ctx.fillStyle = fl.paper_bgcolor;
    ctx.fillRect(0, 0, out.width, out.height);
    const svgUrl = URL.createObjectURL(new Blob([bgMarkup], { type: 'image/svg+xml' }));
    try {
      const img = new Image();
      img.width = W;
      img.height = H;
      await new Promise<void>((res, rej) => {
        img.onload = () => res();
        img.onerror = () => rej(new Error('toImage: could not rasterise the chart SVG'));
        img.src = svgUrl;
      });
      ctx.drawImage(img, 0, 0, out.width, out.height);
    } finally {
      URL.revokeObjectURL(svgUrl);
    }
    ctx.drawImage(frame, s.l * scale, s.t * scale, s.w * scale, s.h * scale);
    const mime = format === 'jpeg' || format === 'jpg' ? 'image/jpeg' : format === 'webp' ? 'image/webp' : 'image/png';
    return out.toDataURL(mime);
  }

  /** Data value of a point straight from the figure (keyboard navigation). */
  private pointValue(trace: number, index: number): { x: number; y: number } | null {
    const t = this.fullData?.[trace];
    if (!t) return null;
    const input = t._input;
    const { xa, ya } = axesOf(this.fl, t);
    const coord = (ax: SubplotAxis, arr: unknown, v0: unknown, dv: unknown) => {
      if (arr !== undefined && arr !== null) return ax.d2l((arr as ArrayLike<unknown>)[index]);
      // implicit coordinates step in data space (log axes: then to log10)
      const a = v0 === undefined || v0 === null ? 0 : ax.d2c(v0);
      const d = typeof dv === 'number' ? dv : 1;
      return ax.type === 'log' ? ax.c2l(a + d * index) : a + d * index;
    };
    const x = coord(xa, input.x, input.x0, input.dx);
    const y = coord(ya, input.y, input.y0, input.dy);
    return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
  }

  /**
   * A point's data value (c-space) on a log axis, from the input array so
   * labels format the original number rather than 10^log10(v).
   */
  private dataValue(ax: SubplotAxis, trace: number, index: number, l: number): number {
    const input = this.fullData?.[trace]?._input;
    // the input's coordinate array is `x` / `y`, whatever the axis id (`x2`)
    const arr = input?.[letterOf(ax)] as ArrayLike<unknown> | undefined;
    if (arr && index < arr.length) {
      const c = ax.d2c(arr[index]);
      if (Number.isFinite(c)) return c;
    }
    return ax.l2c(l);
  }

  private keyboardHit(trace: number, index: number): HoverHit | null {
    const v = this.pointValue(trace, index);
    if (!v) return null;
    const { xa, ya } = axesOf(this.fl, this.fullData[trace]);
    return { trace, index, x: v.x, y: v.y, px: xa.l2p(v.x), py: ya.l2p(v.y), dist: 0 };
  }

  /** Zoom both axes about the centre (factor < 1 zooms in). */
  zoomBy(factor: number, animated = false) {
    const { xa, ya } = this.primary();
    const z = (r: [number, number]): [number, number] => {
      const c = (r[0] + r[1]) / 2;
      return [c + (r[0] - c) * factor, c + (r[1] - c) * factor];
    };
    const xr = xa.fixedrange ? null : z(xa.range);
    const yr = ya.fixedrange ? null : z(ya.range);
    if (animated) this.animateRanges(xr, yr);
    else this.guiRanges(xr, yr, 'relayout');
  }

  /** Pan by a fraction of the visible range. */
  panBy(dxFrac: number, dyFrac: number) {
    const { xa, ya } = this.primary();
    const p = (r: [number, number], f: number): [number, number] => {
      const d = (r[1] - r[0]) * f;
      return [r[0] + d, r[1] + d];
    };
    this.guiRanges(dxFrac && !xa.fixedrange ? p(xa.range, dxFrac) : null, dyFrac && !ya.fixedrange ? p(ya.range, dyFrac) : null, 'relayout');
  }

  /** Show a frame from the worker, aligned to the current axes. */
  private present(frameId: number, bitmap: ImageBitmap) {
    const canvas = this.overlay.canvas;
    if (!this.bitmapCtx) {
      bitmap.close();
      return;
    }
    if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
    }
    this.bitmapCtx.transferFromImageBitmap(bitmap);
    this.shownView = this.sentViews.get(frameId) ?? null;
    for (const k of this.sentViews.keys()) if (k <= frameId) this.sentViews.delete(k);
    this.alignFrame();
  }

  /**
   * While a newer frame is on its way, shift/scale the displayed one so data
   * stays glued to the axes (the SVG axes update immediately on pan/zoom).
   */
  private alignFrame() {
    const shown = this.shownView;
    if (!shown || !this.gd._fullLayout) return this.overlay.setFrameTransform(null);
    const cur = this.viewState();
    // one bitmap holds every subplot: it can only be slid as a whole for a single subplot (per-layer alignment comes with the layers)
    if (shown.axes || cur.axes) return this.overlay.setFrameTransform(null);
    const sp = shown.plot;
    const cp = cur.plot;
    if (shown.width !== cur.width || shown.height !== cur.height || shown.dpr !== cur.dpr || sp.x !== cp.x || sp.y !== cp.y || sp.w !== cp.w || sp.h !== cp.h) {
      return this.overlay.setFrameTransform(null);
    }
    const dx = cur.xr[1] - cur.xr[0];
    const dy = cur.yr[1] - cur.yr[0];
    const ax = (shown.xr[1] - shown.xr[0]) / dx;
    const ay = (shown.yr[1] - shown.yr[0]) / dy;
    const bx = ((shown.xr[0] - cur.xr[0]) / dx) * cp.w;
    const by = ((cur.yr[1] - shown.yr[1]) / dy) * cp.h;
    if (Math.abs(ax - 1) < 1e-9 && Math.abs(ay - 1) < 1e-9 && Math.abs(bx) < 1e-3 && Math.abs(by) < 1e-3) {
      return this.overlay.setFrameTransform(null);
    }
    this.overlay.setFrameTransform({ ax, ay, bx, by });
  }

  /**
   * Pause when scrolled out of view, re-render on a screen-resolution change
   * (moving between monitors), and redraw labels once web fonts load.
   */
  private watchEnvironment() {
    const gd = this.gd;
    if (typeof IntersectionObserver !== 'undefined') {
      const io = new IntersectionObserver((entries) => {
        const visible = entries.some((e) => e.isIntersecting);
        this.host.setPaused(!visible);
      });
      io.observe(gd);
      this.cleanups.push(() => io.disconnect());
    }
    // a window resize can move a chart that keeps its size (centred layouts): re-render if its page offset changed
    const onResize = () => {
      if (this.destroyed || !this.pagePos || !this.gd._fullLayout) return;
      const before = this.pagePos;
      this.pagePos = null;
      const now = this.pageOffset();
      if (now[0] !== before[0] || now[1] !== before[1]) this.redraw();
    };
    window.addEventListener('resize', onResize);
    this.cleanups.push(() => window.removeEventListener('resize', onResize));
    if (typeof matchMedia === 'function') {
      let mq: MediaQueryList | null = null;
      const onChange = () => {
        if (this.destroyed) return;
        watch();
        if (this.gd._fullLayout) this.redraw();
      };
      const watch = () => {
        mq?.removeEventListener('change', onChange);
        mq = matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
        mq.addEventListener('change', onChange);
      };
      watch();
      this.cleanups.push(() => mq?.removeEventListener('change', onChange));
    }
    const fonts = (document as Document & { fonts?: FontFaceSet }).fonts;
    if (fonts && typeof fonts.addEventListener === 'function') {
      const onFonts = () => {
        if (!this.destroyed && this.gd._fullLayout) {
          this.overlay.layout(this.fullLayout, this.containerSize(this.fullLayout));
    this.pagePos = null;
          this.redraw();
        }
      };
      fonts.addEventListener('loadingdone', onFonts);
      this.cleanups.push(() => fonts.removeEventListener('loadingdone', onFonts));
    }
  }

  /** The real full layout (Plotly's _fullLayout: every axis under its own name). */
  get fl(): SubplotLayout {
    return this.gd._fullLayout as SubplotLayout;
  }

  /**
   * The full layout as the overlay, gestures and a11y read it: `xaxis` /
   * `yaxis` are the first subplot's axes (a figure on x2 / y2 alone has no
   * `xaxis`). Reads fall through to the real layout; write to `fl`.
   */
  get fullLayout(): FullLayout {
    const fl = this.fl;
    if (!fl) return fl as unknown as FullLayout;
    if (this.uiLayout?.fl === fl) {
      const ui = this.uiLayout.ui;
      const { xa, ya } = this.primary();
      if ((ui.xaxis as unknown) === xa && (ui.yaxis as unknown) === ya) return ui;
    }
    const { xa, ya } = this.primary();
    const ui = Object.create(fl) as FullLayout;
    Object.defineProperties(ui, {
      xaxis: { value: xa as unknown as FullAxis, enumerable: true },
      yaxis: { value: ya as unknown as FullAxis, enumerable: true },
    });
    this.uiLayout = { fl, ui };
    return ui;
  }

  /** The axes of the first cartesian subplot: what range gestures and keys drive until the gestures know every subplot. */
  primary(): { xa: SubplotAxis; ya: SubplotAxis } {
    const fl = this.fl;
    const plot = fl._plots[fl._subplots.cartesian[0]];
    return plot ? { xa: plot.xaxis, ya: plot.yaxis } : { xa: listAxes(fl, 'x')[0], ya: listAxes(fl, 'y')[0] };
  }

  /** More than one cartesian subplot. */
  get multi(): boolean {
    return (this.fl?._subplots.cartesian.length ?? 0) > 1;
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
    const prevLayout = gd._fullLayout as SubplotLayout | undefined;
    gd.data = data;
    gd.layout = layout;
    gd._context = { ...DEFAULT_CONFIG, ...config };
    gd._transitionData = gd._transitionData || { _frames: [] };
    if (isNew || !prevLayout) this.measure();
    this.zeroWidth = this.zeroWidth || gd.clientWidth === 0;
    this.zeroHeight = this.zeroHeight || gd.clientHeight === 0;
    this.syncResponsive();

    this.tokens = resolveTokens(gd, themeSetting(gd._context.hyperplot));
    // plot_api _doPlot: subplots and axes first (types from the data), then the data's categories
    const fl = supplySubplotDefaults(layout, data, { measured: this.measured, tokens: this.tokens });
    await this.buildCategories(data, fl);
    if (this.destroyed) return;
    // a plot onto an empty graph stores the initial ranges (reset); later plots keep them
    const graphWasEmpty = isNew || !prevLayout;
    if (!graphWasEmpty) relinkInitial(prevLayout, fl);
    this.graphWasEmpty = graphWasEmpty;
    this.applyUIRevision(fl, layout, prevLayout);
    this.applyLegendRevision(data, layout);
    let colorCnt = 0;
    const fd = data.map((t, i) => {
      const o = (t || {}) as Obj;
      const full = supplyTraceDefaults(o, i, fl, data.length, colorCnt, { xaxis: traceAxisId(o.xaxis, 'x'), yaxis: traceAxisId(o.yaxis, 'y') });
      if ((t as Obj | undefined)?.visible !== false) colorCnt++;
      return full;
    });
    const lg = supplyLegendDefaults({
      layoutIn: layout,
      traces: fd.map((t) => legendTraceFromFull(t)),
      font: fl.font,
      paper_bgcolor: fl.paper_bgcolor,
      uirevision: layout.uirevision,
    });
    fl.showlegend = lg.showlegend;
    fl.legend = lg.legend;
    gd._fullLayout = fl;
    gd._fullData = fd;

    this.overlay.layout(this.fullLayout, this.containerSize(fl));
    this.pagePos = null;
    this.host.setStyles(this.styles(), this.paintOrder());
    await this.host.ready;

    const dataRevChanged = layout.datarevision !== this.datarevision;
    this.datarevision = layout.datarevision;
    await Promise.all(fd.map((t, i) => this.syncTrace(i, t, dataRevChanged)));
    if (this.destroyed) return;

    // colour scales need the data ranges from the worker; colour bars push the margins
    this.resolveColorscales();
    this.host.setStyles(this.styles(), this.paintOrder());
    this.layoutColorbars();
    this.applyRanges();
    const id = this.redraw();
    this.a11y.update();
    this.updateModebar();
    const info = await this.host.waitFrame(id);
    this.lastFrame = info;
    if (this.destroyed) return;
    gd.emit('plotly_afterplot');
  }

  /** The figure's category lists (layout/pipeline.ts buildAxisCategories), time-sliced, attached to the axes. */
  private async buildCategories(data: Obj[], fl: SubplotLayout) {
    let sliceStart = performance.now();
    this.categories = await buildAxisCategories(fl, data, this.categories, {
      due: () => performance.now() - sliceStart > 4,
      yield: async () => {
        await yieldToMain();
        sliceStart = performance.now();
      },
    });
  }

  /** Re-send a trace's columns if its arrays (or datarevision) changed. */
  private async syncTrace(i: number, t: FullTrace, force: boolean) {
    const input = t._input;
    const cvals = t.type === 'heatmap' ? input.z : usesMarkerScale(t) ? input.marker.color : undefined;
    const { xa, ya } = axesOf(this.fl, t);
    // an axis' category list (shared by its match group) or its type: a change re-sends the converted columns
    const xKey = xa.type === 'category' ? xa._categoryList : xa.type;
    const yKey = ya.type === 'category' ? ya._categoryList : ya.type;
    const ref: TraceRef = { x: input.x, y: input.y, xKey, yKey, c: cvals, len: t._length, x0: input.x0, dx: input.dx, y0: input.y0, dy: input.dy };
    const prev = this.refs[i];
    const same =
      !force &&
      prev &&
      prev.x === ref.x &&
      prev.y === ref.y &&
      prev.xKey === ref.xKey &&
      prev.yKey === ref.yKey &&
      prev.c === ref.c &&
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
    // date axes: strings/Dates become ms; log axes: log10 (nonpositive → gap);
    // category axes: the category's index. The worker only sees l-values.
    const conv = (ax: SubplotAxis) => (ax.type === 'linear' ? undefined : (v: unknown) => ax.d2l(v));
    const v0 = (ax: SubplotAxis, v: unknown) => {
      if (v === undefined || v === null) return 0;
      const n = ax.d2l(v);
      return Number.isFinite(n) ? n : 0;
    };
    const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
    if (t.type === 'heatmap') {
      await this.syncGrid(i, t, gen, current);
      if (!current()) return;
      return done;
    }
    const hasX = input.x !== undefined && input.x !== null;
    const hasY = input.y !== undefined && input.y !== null;
    this.host.begin(i, gen, t._length, cvals !== undefined ? ['x', 'y', 'c'] : ['x', 'y']);
    if (cvals !== undefined) {
      await this.host.sendColumn(i, gen, 'c', { values: cvals as ArrayLike<unknown>, v0: 0, dv: 0 }, t._length, current);
    }
    // implicit coordinates are linear in data space: on log axes, generate them and convert
    const source = (ax: SubplotAxis, has: boolean, vals: unknown, a: unknown, d: unknown): ColumnSource => {
      if (has) return { values: vals as ArrayLike<unknown>, v0: 0, dv: 0, convert: conv(ax) };
      if (ax.type !== 'log') return { values: null, v0: v0(ax, a), dv: num(d, 1) };
      const c0 = a === undefined || a === null ? 0 : cleanNumber(a);
      const dv = num(d, 1);
      const gen = new Float64Array(t._length);
      for (let k = 0; k < gen.length; k++) gen[k] = c0 + dv * k;
      return { values: gen, v0: 0, dv: 0, convert: conv(ax) };
    };
    const xs = source(xa, hasX, input.x, input.x0, input.dx);
    const ys = source(ya, hasY, input.y, input.y0, input.dy);
    // deep zoom: the worker asks for float64 again and keeps only float32 residuals
    this.resend[i] = {
      gen,
      run: async () => {
        await this.host.sendColumn(i, gen, 'x', xs, t._length, current, true);
        await this.host.sendColumn(i, gen, 'y', ys, t._length, current, true);
      },
    };
    await this.host.sendColumn(i, gen, 'x', xs, t._length, current);
    await this.host.sendColumn(i, gen, 'y', ys, t._length, current);
    if (!current()) return;
    await done;
  }

  /** Trace indices in Plotly's paint order: the subplots' SVG layer classes by rank, then scattergl traces after them. */
  paintOrder(): number[] {
    return paintOrder(this.fl, this.fullData.map((t) => ({ type: t.type, visible: t.visible, xaxis: t.xaxis, yaxis: t.yaxis, _length: t._length })));
  }

  styles() {
    return this.fullData.map((t, i) => traceStyle(t, this.colorscales[i] ?? null));
  }

  /**
   * Heatmap z (rows of numbers) as a flat Float32 matrix, in time-sliced chunks,
   * plus cell edges (heatmap/make_bound_array.js). Edges must ascend for the
   * GPU lookup, so reversed coordinates flip the matrix.
   */
  private async syncGrid(i: number, t: FullTrace, gen: number, current: () => boolean) {
    const input = t._input;
    const { xa, ya } = axesOf(this.fl, t);
    const rows = t._rows as number;
    const cols = t._cols as number;
    const z = new Float32Array(rows * cols);
    let slice = performance.now();
    for (let r = 0; r < rows; r++) {
      const row = input.z[r] as ArrayLike<unknown> | null;
      const base = r * cols;
      for (let c = 0; c < cols; c++) {
        const v = row && c < row.length ? row[c] : null;
        z[base + c] = typeof v === 'number' ? v : v === null || v === undefined ? NaN : cleanNumber(v);
      }
      if (performance.now() - slice > 4) {
        await yieldToMain();
        if (!current()) return;
        slice = performance.now();
      }
    }
    const xe = boundArray(xa, input.x, input.x0, input.dx, cols);
    const ye = boundArray(ya, input.y, input.y0, input.dy, rows);
    const flipX = xe[cols] < xe[0];
    const flipY = ye[rows] < ye[0];
    if (flipX) {
      xe.reverse();
      for (let r = 0; r < rows; r++) z.subarray(r * cols, (r + 1) * cols).reverse();
    }
    if (flipY) {
      ye.reverse();
      const tmp = new Float32Array(cols);
      for (let r = 0; r < rows >> 1; r++) {
        const a = z.subarray(r * cols, (r + 1) * cols);
        const b = z.subarray((rows - 1 - r) * cols, (rows - r) * cols);
        tmp.set(a);
        a.set(b);
        b.set(tmp);
      }
    }
    const centres = (arr: unknown, n: number) => (Array.isArray(arr) || ArrayBuffer.isView(arr)) && (arr as ArrayLike<unknown>).length === n;
    // heatmap/calc.js: trace._islinear tests the x / y the trace gives (centres or edges), not the bound array;
    // plot.js then draws the 'fast' image for linear grids and the 'default' bricks image otherwise
    const calc = (ax: SubplotAxis, arr: unknown) => (Array.isArray(arr) || ArrayBuffer.isView(arr) ? Array.from(arr as ArrayLike<unknown>, (v) => ax.d2l(v)) : []);
    const log = xa.type === 'log' || ya.type === 'log';
    const method = log ? undefined : scaleIsLinear(calc(xa, input.x)) && scaleIsLinear(calc(ya, input.y)) ? 'fast' : 'default';
    this.grids[i] = {
      xe: Float64Array.from(xe),
      ye: Float64Array.from(ye),
      flipX,
      flipY,
      rows,
      cols,
      xCentres: centres(input.x, cols),
      yCentres: centres(input.y, rows),
    };
    this.host.sendGrid(i, gen, rows, cols, z, Float64Array.from(xe), Float64Array.from(ye), method);
  }

  /** Colour scales resolved against the data ranges the worker reported. */
  private resolveColorscales() {
    const layout = (this.gd.layout ?? {}) as Obj;
    this.colorscales = this.fullData.map((t, i) => {
      const e = this.extents[i];
      if (t.type === 'heatmap') {
        return supplyColorscaleDefaults(t._input, { prefix: 'z', dataMin: e?.cmin ?? NaN, dataMax: e?.cmax ?? NaN, layoutColorscale: layout.colorscale });
      }
      if (usesMarkerScale(t)) {
        return supplyColorscaleDefaults(t._input.marker, { prefix: 'c', dataMin: e?.cmin ?? NaN, dataMax: e?.cmax ?? NaN, layoutColorscale: layout.colorscale });
      }
      return null;
    });
  }

  /** Colour bars push the margins (plots.autoMargin), then draw against the final size. */
  private layoutColorbars() {
    const fl = this.fl;
    const bars: { cs: FullColorscale; id: string }[] = [];
    this.fullData.forEach((t, i) => {
      const cs = this.colorscales[i];
      if (cs && cs.showscale && t.visible === true) bars.push({ cs, id: `cb${t.uid}` });
    });
    const m = fl.margin;
    const base: ColorbarLayout = {
      width: fl.width,
      height: fl.height,
      margin: m,
      _size: { l: m.l, r: m.r, t: m.t, b: m.b, w: fl.width - m.l - m.r, h: fl.height - m.t - m.b, p: m.pad },
      separators: fl.separators,
      paper_bgcolor: fl.paper_bgcolor,
    };
    if (fl.showlegend && fl.legend) {
      // the legend and the colour bars push the margins in one autoMargin pass
      const cbs = bars.map((b) => ({ ...b, cb: colorbarDefaults(b.cs.colorbar, fl.font, { width: fl.width, height: fl.height, margin: m }) }));
      this.legendTraces = this.fullData.map((t, i) => legendTraceFromFull(t, this.colorscales[i]));
      const res = legendAutoMargin({ width: fl.width, height: fl.height, margin: m }, fl.legend, this.legendTraces, legendMeasure(), {
        staticPlot: !!this.gd._context?.staticPlot,
        scrollY: this.legendScrollY,
        others: (size) => {
          const pushes: MarginPush[] = [];
          const reserved: ReservedMargin[] = [];
          for (const c of cbs) {
            const r = colorbarPushAt(base, c.cb, size, c.cs);
            if (r.push) pushes.push(r.push);
            if (r.reserved) reserved.push(r.reserved);
          }
          return { pushes, reserved };
        },
      });
      fl._size = { ...res.size };
      this.overlay.layout(this.fullLayout, this.containerSize(fl));
    this.pagePos = null;
      this.overlay.colorbars(cbs.map((c) => ({ cb: c.cb, cs: c.cs, id: c.id, size: res.legendSize })), base);
      this.legendLayout = res.layout;
      this.drawLegendLayer();
      return;
    }
    this.legendLayout = null;
    this.drawLegendLayer();
    if (!bars.length) {
      this.overlay.colorbars([], base);
      return;
    }
    const results = bars.map((b) => {
      const cb = colorbarDefaults(b.cs.colorbar, fl.font, { width: fl.width, height: fl.height, margin: m });
      return { ...b, cb, push: colorbarMarginPush(base, cb, undefined, b.cs) };
    });
    let size = results[0].push.size;
    if (results.length > 1 && m.autoexpand) {
      const pushes = results.map((r) => r.push.push).filter((p): p is NonNullable<typeof p> => !!p);
      const reserved = results.map((r) => r.push.reserved).filter((p): p is NonNullable<typeof p> => !!p);
      size = applyAutoMargin({ width: fl.width, height: fl.height, margin: m }, pushes, reserved);
    } else if (!m.autoexpand) size = base._size as typeof size;
    fl._size = { l: size.l, r: size.r, t: size.t, b: size.b, w: size.w, h: size.h, p: size.p };
    this.overlay.layout(this.fullLayout, this.containerSize(fl));
    this.pagePos = null;
    this.overlay.colorbars(
      results.map((r) => ({ cb: r.cb, cs: r.cs, id: r.id, size: results.length === 1 ? r.push.colorbarSize : size })),
      base,
    );
  }

  /** legend/draw.js: (re)draw the legend into the top svg's infolayer. */
  private drawLegendLayer() {
    const ov = this.overlay;
    const uid = this.legendUid();
    if (!this.legendLayout) {
      this.legendHandle?.destroy();
      this.legendHandle = null;
      removeLegend(ov.legendLayer, { uid, topdefs: ov.topDefs, defs: ov.defs });
      return;
    }
    const gd = this.gd;
    const ctx = gd._context ?? {};
    const itemEvent = (e: LegendItemEvent) => ({
      event: e.event,
      node: e.node,
      curveNumber: e.curveNumber,
      expandedIndex: e.expandedIndex,
      data: gd.data,
      layout: gd.layout,
      frames: gd._transitionData?._frames,
      config: gd._context,
      fullData: gd._fullData,
      fullLayout: gd._fullLayout,
    });
    const titleEvent = (e: LegendTitleEvent) => ({ event: e.event, legendId: e.legendId, data: gd.data, layout: gd.layout, fullData: gd._fullData, fullLayout: gd._fullLayout });
    this.legendHandle = drawLegend(ov.legendLayer, this.legendLayout, {
      uid,
      topdefs: ov.topDefs,
      defs: ov.defs,
      staticPlot: !!ctx.staticPlot,
      doubleClickDelay: ctx.doubleClickDelay,
      showTips: ctx.showTips !== false,
      clickState: this.legendClicks,
      isBusy: () => this.interaction.busy,
      isAlive: () => !this.destroyed,
      getTraces: () => this.legendTraces,
      onLegendClick: (e) => triggerHandler(gd, 'plotly_legendclick', itemEvent(e)),
      onLegendDoubleClick: (e) => triggerHandler(gd, 'plotly_legenddoubleclick', itemEvent(e)),
      onTitleClick: (e) => triggerHandler(gd, 'plotly_legendtitleclick', titleEvent(e)),
      onTitleDoubleClick: (e) => triggerHandler(gd, 'plotly_legendtitledoubleclick', titleEvent(e)),
      onVisibility: (u) => this.guiVisibility(u),
      onNotify: (msg) => notify(msg, 'long', ctx),
      onScroll: (y) => (this.legendScrollY = y),
    });
  }

  private uidValue = '';
  /** fullLayout._uid: ids of the legend's clipPath and swatch gradients */
  private legendUid(): string {
    if (!this.uidValue) this.uidValue = Math.random().toString(16).slice(2, 8);
    return this.uidValue;
  }

  /** plot_api _guiRestyle(gd, { visible }, indices): remember the values before the GUI edit for uirevision. */
  private guiVisibility(u: VisibilityUpdate) {
    const data = (this.gd.data ?? []) as Obj[];
    u.indices.forEach((i, k) => {
      const t = this.fullData[i];
      if (!t || !data[i]) return;
      const prev = this.visGUI.get(t.uid);
      this.visGUI.set(t.uid, { pre: prev ? prev.pre : data[i].visible, gui: u.visible[k] });
    });
    this.requestRestyle({ visible: u.visible }, u.indices);
  }

  /**
   * plot_api applyUIRevision for trace `visible` (controlled by
   * legend.uirevision, default layout.uirevision): while the revision holds,
   * a react that leaves `visible` as it was before the legend click keeps the
   * user's choice.
   */
  private applyLegendRevision(data: Obj[], layout: Obj) {
    const rev = (layout.legend as Obj | undefined)?.uirevision ?? layout.uirevision;
    const keep = rev !== undefined && rev === this.legendRev;
    this.legendRev = rev;
    if (!keep) {
      this.visGUI.clear();
      return;
    }
    data.forEach((t, i) => {
      if (!t) return;
      const uid = t.uid !== undefined ? String(t.uid) : `hp-${i}`;
      const e = this.visGUI.get(uid);
      if (!e) return;
      if (t.visible === e.gui) return;
      // the app didn't change `visible` since the user did: restore the GUI value
      if ((t.visible ?? null) === (e.pre ?? null)) t.visible = e.gui;
      else this.visGUI.delete(uid);
    });
  }

  /** Heatmap under the cursor (CPU lookup on the cell edges), for closest hover. */
  heatmapHover(px: number, py: number): { key: string; point: Obj; label: HoverLabelSpec | null } | null {
    const fl = this.fl;
    const fd = this.fullData;
    for (let k = fd.length - 1; k >= 0; k--) {
      const t = fd[k];
      const g = this.grids[k];
      const cs = this.colorscales[k];
      if (t.type !== 'heatmap' || t.visible !== true || !g || !cs || t.hoverinfo === 'skip') continue;
      const { xa, ya } = axesOf(fl, t);
      const c = findCell(g.xe, xa.p2l(px));
      const r = findCell(g.ye, ya.p2l(py));
      if (c < 0 || r < 0) continue;
      const col = g.flipX ? g.cols - 1 - c : c;
      const row = g.flipY ? g.rows - 1 - r : r;
      const input = t._input;
      const zRow = input.z[row] as ArrayLike<unknown> | undefined;
      const zv = zRow ? zRow[col] : undefined;
      // heatmap hoverPoints: given centres are reported as-is, otherwise the brick midpoint
      const xl = g.xCentres ? xa.d2l((input.x as ArrayLike<unknown>)[col]) : (g.xe[c] + g.xe[c + 1]) / 2;
      const yl = g.yCentres ? ya.d2l((input.y as ArrayLike<unknown>)[row]) : (g.ye[r] + g.ye[r + 1]) / 2;
      const point: Obj = {
        data: input,
        fullData: t,
        curveNumber: k,
        pointNumber: [row, col],
        pointIndex: [row, col],
        x: xa.c2d(xl),
        y: ya.c2d(yl),
        z: zv,
        xaxis: xa,
        yaxis: ya,
      };
      for (const [key, out] of [['customdata', 'customdata'], ['text', 'text'], ['hovertext', 'hovertext']] as const) {
        const v = input[key] as unknown[][] | undefined;
        if (Array.isArray(v) && Array.isArray(v[row]) && v[row][col] !== undefined) point[out] = v[row][col];
      }
      const cx = xa._offset + xa.l2p(xl);
      const cy = ya._offset + ya.l2p(yl);
      // hover.js bbox: the brick's pixel bounds, in page coordinates
      const rect = this.gd.getBoundingClientRect();
      const bx = [xa._offset + xa.l2p(g.xe[c]), xa._offset + xa.l2p(g.xe[c + 1])];
      const by = [ya._offset + ya.l2p(g.ye[r]), ya._offset + ya.l2p(g.ye[r + 1])];
      point.bbox = {
        x0: Math.min(bx[0], bx[1]) + rect.left,
        x1: Math.max(bx[0], bx[1]) + rect.left,
        y0: Math.min(by[0], by[1]) + rect.top,
        y1: Math.max(by[0], by[1]) + rect.top,
      };
      // hover.js: xPixel/yPixel are the middle of the hover point's x0..x1 (the brick, or the centre when smoothed)
      point.xPixel = t.zsmooth ? cx : (bx[0] + bx[1]) / 2;
      point.yPixel = t.zsmooth ? cy : (by[0] + by[1]) / 2;
      // heatmap hoverPoints: the label points at the brick (x0..x1), or at the centre when smoothed
      const smooth = !!t.zsmooth;
      const cxl = smooth ? cx : (bx[0] + bx[1]) / 2;
      const cyl = smooth ? cy : (by[0] + by[1]) / 2;
      const base = { x: cxl, y: cyl, dx: smooth ? 0 : Math.abs(bx[1] - bx[0]), dy: smooth ? 0 : Math.abs(by[1] - by[0]), color: '' };
      const zn = typeof zv === 'number' ? zv : cleanNumber(zv);
      const zLabel = Number.isFinite(zn)
        ? numFormat(zn, { ...xa, type: 'linear', range: [cs.min, cs.max], hoverformat: '', tickformat: '' } as FullAxis, true)
        : undefined;
      let label: HoverLabelSpec | null = null;
      if (t.hovertemplate) {
        const ev = pointEventData({ type: 'heatmap', trace: input, fullTrace: t, curveNumber: k, pointNumber: [row, col], x: point.x, y: point.y, z: Number.isFinite(zn) ? zn : undefined, xaxis: xa, yaxis: ya });
        Object.assign(ev, { bbox: point.bbox, xPixel: point.xPixel, yPixel: point.yPixel });
        const labels: HoverLabels = { xLabel: this.axisHoverText(xa, xl, t.xhoverformat), yLabel: this.axisHoverText(ya, yl, t.yhoverformat) };
        if (zLabel !== undefined) labels.zLabel = zLabel;
        const r = this.templateLabel(t, undefined, ev, labels);
        label = r ? { ...base, text: r.text, name: r.name } : null;
      } else if (t.hoverinfo !== 'none' && t.hoverinfo !== 'skip') {
        const parts = t.hoverinfo === 'all' ? ['x', 'y', 'z', 'text', 'name'] : t.hoverinfo.split('+');
        const lines: string[] = [];
        if (parts.includes('x')) lines.push(`x: ${this.axisHoverText(xa, xl, t.xhoverformat)}`);
        if (parts.includes('y')) lines.push(`y: ${this.axisHoverText(ya, yl, t.yhoverformat)}`);
        if (parts.includes('z') && zLabel !== undefined) lines.push(`z: ${zLabel}`);
        if (parts.includes('text') && point.hovertext !== undefined) lines.push(String(point.hovertext));
        else if (parts.includes('text') && point.text !== undefined) lines.push(String(point.text));
        const text = lines.join('<br>');
        const name = parts.includes('name') ? this.hoverName(t) : '';
        if (text || name) label = { ...base, text: text || name, name: text ? name : undefined };
      }
      return { key: `hm:${k}:${row}:${col}`, point, label };
    }
    return null;
  }

  /**
   * Autorange every axis that wants it from the traces' extents, enforce
   * scale constraints, store the initial ranges on the first plot, position
   * the axis lines, then write ranges back like Plotly. The margins must be
   * final (`fl._size`); axes are rescaled as they are ranged.
   */
  applyRanges() {
    const fl = this.fl;
    this.extremes = this.fullData.map((t, i) => traceExtremes(t, this.extents[i]));
    planSubplots(fl, this.extremes, { graphWasEmpty: this.graphWasEmpty, staticPlot: !!this.gd._context?.staticPlot });
    this.graphWasEmpty = false;
    for (const ax of allAxes(fl)) this.writeBack(ax);
  }

  /** Plotly mirrors computed ranges into the user's layout object. */
  private writeBack(ax: SubplotAxis) {
    const layout = this.gd.layout as Obj;
    if (!layout) return;
    const name = ax._name;
    if (!layout[name] || typeof layout[name] !== 'object') layout[name] = {};
    const a = layout[name];
    // r-values: date strings on date axes
    a.range = [ax.l2r(ax.range[0]), ax.l2r(ax.range[1])];
    a.autorange = ax.autorange;
    if (a.type === undefined || a.type === '-') a.type = ax.type;
  }

  private applyUIRevision(fl: SubplotLayout, layout: Obj, prev: SubplotLayout | undefined) {
    const rev = layout.uirevision;
    const keep = prev && rev !== undefined && rev === this.uirevision;
    this.uirevision = rev;
    if (!keep) {
      this.preGUI = {};
      return;
    }
    for (const ax of allAxes(fl)) {
      const key = ax._name;
      if (!(key in this.preGUI)) continue;
      const before = this.preGUI[key] as { range: unknown; autorange: unknown };
      const inp = (layout[key] || {}) as Obj;
      // app did not change the attribute since the user did: keep the GUI value
      const untouched =
        JSON.stringify(inp.range ?? null) === JSON.stringify(before.range ?? null) &&
        (inp.autorange ?? null) === (before.autorange ?? null);
      const p = prev![key] as SubplotAxis | undefined;
      if (untouched && p) {
        ax.range = p.range.slice() as [number, number];
        ax.autorange = p.autorange;
      }
    }
  }

  viewState(): ViewState {
    const fl = this.fl;
    const { xa, ya } = this.primary();
    const view: ViewState = {
      width: fl.width,
      height: fl.height,
      dpr: window.devicePixelRatio || 1,
      page: this.pageOffset(),
      plot: { x: xa._offset, y: ya._offset, w: xa._length, h: ya._length },
      xr: [xa.range[0], xa.range[1]],
      yr: [ya.range[0], ya.range[1]],
    };
    // several subplots: every axis' geometry and range; the traces draw with their own subplot's
    if (fl._subplots.cartesian.length > 1) {
      const axes: NonNullable<ViewState['axes']> = {};
      for (const ax of listAxes(fl)) axes[ax._id] = { offset: ax._offset, length: ax._length, r: [ax.range[0], ax.range[1]] };
      view.axes = axes;
    }
    return view;
  }

  /**
   * Where the chart starts on the page (document CSS px). The worker needs its fractional part where the
   * browser snaps Plotly's svg and our canvas to different pixels (heatmapcells.ts svgCanvasShift). Measured
   * after each layout and on window resizes; scrolling moves both together, so it never changes it.
   */
  private pageOffset(): [number, number] {
    if (!this.pagePos) {
      const r = this.overlay.bg.getBoundingClientRect();
      this.pagePos = [r.left + window.scrollX, r.top + window.scrollY];
    }
    return this.pagePos;
  }

  /** Overlay + GPU frame for the current ranges. Returns the frame id. */
  redraw(): number {
    const fl = this.fl;
    setScaleAll(fl);
    this.overlay.axes(this.fullLayout);
    const view = this.viewState();
    this.frameId = this.host.setView(view);
    this.sentViews.set(this.frameId, view);
    this.alignFrame();
    return this.frameId;
  }

  /**
   * Range change from a GUI gesture on the first subplot's axes. 'relayouting'
   * during a drag, 'relayout' when it ends (which also writes into gd.layout,
   * as Plotly does).
   */
  guiRanges(xr: [number, number] | null, yr: [number, number] | null, phase: 'relayouting' | 'relayout') {
    const { xa, ya } = this.primary();
    const ranges: Record<string, [number, number]> = {};
    if (xr) ranges[xa._name] = xr;
    if (yr) ranges[ya._name] = yr;
    this.guiAxisRanges(ranges, phase);
  }

  /** guiRanges for any axes, by axis name. */
  private guiAxisRanges(ranges: Record<string, [number, number]>, phase: 'relayouting' | 'relayout') {
    const fl = this.fl;
    const ev: Obj = {};
    if (phase === 'relayout') this.pushHistory();
    const changed: SubplotAxis[] = [];
    for (const name of Object.keys(ranges)) {
      const ax = fl[name] as SubplotAxis | undefined;
      if (!ax) continue;
      const r = ranges[name];
      if (!(ax._name in this.preGUI)) {
        const inp = (this.gd.layout?.[ax._name] || {}) as Obj;
        this.preGUI[ax._name] = { range: inp.range?.slice?.() ?? null, autorange: inp.autorange ?? null };
      }
      ax.range = r;
      ax.autorange = false;
      ev[`${ax._name}.range[0]`] = ax.l2r(r[0]);
      ev[`${ax._name}.range[1]`] = ax.l2r(r[1]);
      changed.push(ax);
    }
    this.redraw();
    if (phase === 'relayout') {
      for (const ax of changed) this.writeBack(ax);
      this.a11y.update();
    }
    this.gd.emit(`plotly_${phase}`, ev);
  }

  guiAutorange() {
    const { xa, ya } = this.primary();
    const axes = [xa, ya];
    if (this.features().animate) {
      // compute the autorange target, then animate to it
      const saved = axes.map((ax) => ({ range: [...ax.range] as [number, number], autorange: ax.autorange }));
      for (const ax of axes) ax.autorange = true;
      this.applyRanges();
      const target: Record<string, [number, number]> = {};
      axes.forEach((ax) => (target[ax._name] = [...ax.range] as [number, number]));
      axes.forEach((ax, k) => {
        ax.range = saved[k].range;
        ax.autorange = saved[k].autorange;
      });
      return this.animateTo(target);
    }
    this.pushHistory();
    this.restoring = true;
    for (const ax of axes) {
      if (!(ax._name in this.preGUI)) {
        const inp = (this.gd.layout?.[ax._name] || {}) as Obj;
        this.preGUI[ax._name] = { range: inp.range?.slice?.() ?? null, autorange: inp.autorange ?? null };
      }
      ax.autorange = true;
    }
    this.applyRanges();
    this.redraw();
    this.restoring = false;
    this.gd.emit('plotly_relayout', { [`${xa._name}.autorange`]: true, [`${ya._name}.autorange`]: true });
  }

  /** Plotly hover/click event payload for a picked point (fx/helpers.makeEventData). */
  eventPoint(hit: HoverHit): Obj {
    const t = this.fullData[hit.trace];
    const { xa, ya } = axesOf(this.fl, t);
    const pt = pointEventData({
      type: t.type === 'scatter' ? 'scatter' : 'scattergl',
      trace: t._input,
      fullTrace: t,
      mode: t.mode,
      curveNumber: hit.trace,
      pointNumber: hit.index,
      // d-values: date strings on date axes, category names (makeEventData uses xVal = c2d(x))
      x: xa.c2d(xa.l2c(hit.x)),
      y: ya.c2d(ya.l2c(hit.y)),
      xaxis: xa,
      yaxis: ya,
    });
    // hover.js: bbox spans the hover point's x0..x1 / y0..y1 (centre ± radius)
    const rect = this.gd.getBoundingClientRect();
    const px = xa._offset + hit.px;
    const py = ya._offset + hit.py;
    const rad = this.hoverRadius(t, hit.index);
    pt.bbox = { x0: px - rad + rect.left, x1: px + rad + rect.left, y0: py - rad + rect.top, y1: py + rad + rect.top };
    pt.xPixel = px;
    pt.yPixel = py;
    return pt;
  }

  /** scatter hoverPoints `rad = di.mrc || 1`: SVG markers' radius; scattergl never sets mrc. */
  private hoverRadius(t: FullTrace, index: number): number {
    if (t.type !== 'scatter' || !t.mode.includes('markers')) return 1;
    const s = t._input.marker?.size;
    const v = Array.isArray(s) || ArrayBuffer.isView(s) ? Number((s as ArrayLike<number>)[index]) : t.marker.size;
    return Number.isFinite(v) && v > 0 ? v / 2 : 1;
  }

  /** Axes.hoverLabelText, with the trace's x/yhoverformat. */
  private axisHoverText(ax: SubplotAxis, v: number, fmt: unknown, trace = -1, index = -1): string {
    const f = typeof fmt === 'string' && fmt ? fmt : undefined;
    if (ax.type === 'date') return dateHoverText(ax as unknown as DateTickAxis, v, f);
    if (ax.type === 'log') return logHoverText(ax as unknown as LogTickAxis, trace >= 0 ? this.dataValue(ax, trace, index, v) : ax.l2c(v), f);
    if (ax.type === 'category') return categoryHoverText(ax as unknown as CategoryTickAxis, v);
    return numFormat(v, f ? ({ ...ax, hoverformat: f } as FullAxis) : ax, true);
  }

  /**
   * fx/hover.js getHoverLabelText for a hovertemplate trace: the template's
   * text and secondary (name) label; null when the template draws nothing.
   */
  private templateLabel(t: FullTrace, pointNumber: number | undefined, eventData: Obj, labels: HoverLabels): { text: string; name: string } | null {
    try {
      return applyHovertemplate({
        hovertemplate: t.hovertemplate,
        pointNumber,
        eventData,
        meta: traceMeta(t._input.meta, (this.gd.layout as Obj | undefined)?.meta),
        labels,
        fallback: t.hovertemplatefallback,
        name: t.name,
        nameLength: -1,
        hovermode: 'closest',
        locale: { separators: this.fullLayout.separators },
      });
    } catch (e) {
      // Plotly throws inside the hover handler: no label is drawn
      if (e instanceof HovertemplateError) return null;
      throw e;
    }
  }

  /** getHoverLabelText's name: trace name through its meta, shortened to hoverlabel.namelength (15). */
  private hoverName(t: FullTrace): string {
    let n = t.name;
    const meta = traceMeta(t._input.meta, (this.gd.layout as Obj | undefined)?.meta);
    if (meta && n) n = templateString(n, meta);
    return n ? plainText(n, { len: 15, allowedTags: NAME_ALLOWED_TAGS }) : '';
  }

  /** scatter/get_trace_color: the hover point's colour. */
  private traceColor(t: FullTrace, hit: HoverHit): string {
    if (t.mode === 'lines') return t.line.color;
    const cs = this.colorscales[hit.trace];
    const mc = hit.c !== undefined && cs && Number.isFinite(hit.c) ? colorForValue(cs, hit.c) : t.marker.color;
    const rgba = parseColorSafe(mc);
    if (rgba[3] > 0) return rgba[3] < 0.3 ? `rgba(${Math.round(rgba[0] * 255)}, ${Math.round(rgba[1] * 255)}, ${Math.round(rgba[2] * 255)}, 0.3)` : mc;
    return t.mode.includes('lines') && t.line.width && t._rgba.line[3] > 0 ? t.line.color : '';
  }

  hoverLabel(hit: HoverHit): HoverLabelSpec | null {
    const t = this.fullData[hit.trace];
    const { xa, ya } = axesOf(this.fl, t);
    const input = t._input;
    const rad = this.hoverRadius(t, hit.index);
    const base = { x: xa._offset + hit.px, y: ya._offset + hit.py, dx: 2 * rad, dy: 2 * rad, color: this.traceColor(t, hit) };
    if (t.hovertemplate) {
      const labels: HoverLabels = {
        xLabel: this.axisHoverText(xa, hit.x, t.xhoverformat, hit.trace, hit.index),
        yLabel: this.axisHoverText(ya, hit.y, t.yhoverformat, hit.trace, hit.index),
      };
      const r = this.templateLabel(t, hit.index, this.eventPoint(hit), labels);
      return r ? { ...base, text: r.text, name: r.name } : null;
    }
    const info = t.hoverinfo;
    if (info === 'none' || info === 'skip') return null;
    const parts = info === 'all' ? ['x', 'y', 'text', 'name'] : info.split('+');
    const xl = parts.includes('x') ? this.axisHoverText(xa, hit.x, t.xhoverformat, hit.trace, hit.index) : undefined;
    const yl = parts.includes('y') ? this.axisHoverText(ya, hit.y, t.yhoverformat, hit.trace, hit.index) : undefined;
    let text = xl !== undefined && yl !== undefined ? `(${xl}, ${yl})` : xl ?? yl ?? '';
    if (parts.includes('text')) {
      const src = input.hovertext ?? input.text;
      const v = Array.isArray(src) || ArrayBuffer.isView(src) ? (src as ArrayLike<unknown>)[hit.index] : src;
      if (v !== undefined && v !== null && v !== '') text += (text ? '<br>' : '') + String(v);
    }
    const name = parts.includes('name') ? this.hoverName(t) : '';
    // an empty label shows the name in the main box; no name either: no label
    if (!text && !name) return null;
    return { ...base, text: text || name, name: text ? name : undefined };
  }

  /** Re-measure and re-layout for Plots.resize. */
  async resize() {
    const gd = this.gd;
    this.measure();
    const prev = this.fl;
    const fl = supplySubplotDefaults(gd.layout || {}, gd.data || [], { measured: this.measured, tokens: this.tokens });
    if (fl.width === prev.width && fl.height === prev.height) return;
    attachCategoryLists(fl, this.categories);
    relinkInitial(prev, fl);
    for (const ax of allAxes(fl)) {
      const p = prev[ax._name] as SubplotAxis | undefined;
      if (!p) continue;
      ax.range = p.range.slice() as [number, number];
      ax.autorange = p.autorange;
    }
    gd._fullLayout = fl;
    this.overlay.layout(this.fullLayout, this.containerSize(fl));
    this.pagePos = null;
    this.layoutColorbars();
    this.applyRanges();
    const id = this.redraw();
    await this.host.waitFrame(id);
    gd.emit('plotly_autosize', { width: fl.width, height: fl.height });
  }

  /** subroutines.js: responsive autosized charts fill the graph div. */
  private containerSize(fl: Pick<FullLayout, 'autosize' | 'width' | 'height'>): { width: string; height: string } {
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
    cancelAnimationFrame(this.anim);
    for (const f of this.cleanups) f();
    this.cleanups = [];
    this.legendHandle?.destroy();
    this.legendHandle = null;
    this.a11y.destroy();
    this.modebar.destroy();
    this.stopResponsive?.();
    this.stopResponsive = null;
    this.interaction.destroy();
    this.host.dispose();
    this.overlay.destroy();
    for (const w of this.extentWaiters.values()) w();
    this.extentWaiters.clear();
  }
}

/** Trigger a browser download of a data URL (Plotly's downloadImage behaviour). */
export function download(url: string, filename: string, ext: string) {
  const a = document.createElement('a');
  a.href = url;
  a.download = `${filename}.${ext === 'jpg' ? 'jpeg' : ext}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/** Typed arrays as Plotly's base64 { dtype, bdata } JSON form (plots.graphJson). */
function typedArrayReplacer(_key: string, value: unknown) {
  if (!ArrayBuffer.isView(value) || value instanceof DataView) return value;
  const dtypes: Record<string, string> = {
    Float64Array: 'f8', Float32Array: 'f4', Int32Array: 'i4', Uint32Array: 'u4', Int16Array: 'i2', Uint16Array: 'u2', Int8Array: 'i1', Uint8Array: 'u1', Uint8ClampedArray: 'u1c',
  };
  const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { dtype: dtypes[value.constructor.name] ?? 'f8', bdata: btoa(bin) };
}

function parseColorSafe(c: string): [number, number, number, number] {
  return parseColor(c) ?? [0, 0, 0, 1];
}

/** First index i with edges[i] <= v < edges[i + 1] (ascending edges), or -1. */
function findCell(edges: Float64Array, v: number): number {
  const n = edges.length - 1;
  if (!(v >= edges[0] && v < edges[n])) return -1;
  let lo = 0;
  let hi = n;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (edges[mid] <= v) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** heatmap/make_bound_array.js for cartesian heatmaps: n + 1 cell edges in linearized units. */
/** heatmap/calc.js scaleIsLinear: evenly spaced within 1% of the mean step (also true for fewer than 2 values) */
export function scaleIsLinear(s: ArrayLike<number>): boolean {
  if (s.length > 1) {
    const avg = (s[s.length - 1] - s[0]) / (s.length - 1);
    const maxErr = Math.abs(avg / 100);
    for (let i = 0; i < s.length - 1; i++) if (Math.abs(s[i + 1] - s[i] - avg) > maxErr) return false;
  }
  return true;
}

function boundArray(ax: SubplotAxis, arr: unknown, v0In: unknown, dvIn: unknown, n: number): number[] {
  const out: number[] = [];
  const isArr = Array.isArray(arr) || ArrayBuffer.isView(arr);
  const a = arr as ArrayLike<unknown>;
  if (isArr && a.length > 1) {
    const pt = (i: number) => ax.d2l(a[i]);
    if (a.length <= n) {
      // values are brick centres
      out.push(1.5 * pt(0) - 0.5 * pt(1));
      for (let i = 1; i < a.length; i++) out.push((pt(i - 1) + pt(i)) * 0.5);
      out.push(1.5 * pt(a.length - 1) - 0.5 * pt(a.length - 2));
      if (a.length < n) {
        let last = out[out.length - 1];
        const delta = last - out[out.length - 2];
        for (let i = a.length; i < n; i++) {
          last += delta;
          out.push(last);
        }
      }
    } else {
      // values are brick boundaries
      for (let i = 0; i <= n; i++) out.push(pt(i));
    }
    return out;
  }
  let v0 = 0;
  if (isArr && a.length === 1) v0 = ax.d2l(a[0]);
  else if (v0In !== undefined && v0In !== null) v0 = ax.d2l(v0In);
  const dv = typeof dvIn === 'number' && dvIn ? dvIn : 1;
  for (let i = -0.5; i < n; i++) out.push(v0 + dv * i);
  return out;
}

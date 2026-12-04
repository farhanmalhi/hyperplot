/**
 * Cartesian gestures with Plotly's defaults (plots/cartesian/dragbox.js):
 * box zoom (x-only / y-only when the drag is thin), pan, double-click
 * autorange, optional wheel zoom, closest-point hover and click.
 */
import type { HoverHit } from '../engine/protocol';
import type { Chart } from '../api/chart';

const MINDRAG = 8;
const MINZOOM = 20;
const WHEEL_SETTLE_MS = 300;

type Obj = Record<string, any>;

export class Interaction {
  private start: { x: number; y: number; xr: [number, number]; yr: [number, number] } | null = null;
  private mode: 'none' | 'zoom' | 'pan' = 'none';
  /** a zoom or pan drag is in progress (Plotly's gd._dragged) */
  get busy(): boolean {
    return this.mode !== 'none';
  }
  private zoomAxes: 'x' | 'y' | 'xy' | null = null;
  private box = { x0: 0, x1: 0, y0: 0, y1: 0 };
  private dragged = false;
  private lastClick = 0;
  private hoverPending: { px: number; py: number; evt: PointerEvent } | null = null;
  private hoverRaf = 0;
  private hoverSeq = 0;
  private current: { key: string } | null = null;
  private wheelTimer: ReturnType<typeof setTimeout> | null = null;
  /** recent pointer samples for inertial pan */
  private samples: { t: number; x: number; y: number }[] = [];
  private glide = 0;
  private off: (() => void)[] = [];

  constructor(private chart: Chart) {
    const drag = chart.overlay.drag;
    const on = <K extends keyof SVGElementEventMap>(el: SVGElement, type: K, fn: (e: SVGElementEventMap[K]) => void, opts?: AddEventListenerOptions) => {
      el.addEventListener(type, fn as EventListener, opts);
      this.off.push(() => el.removeEventListener(type, fn as EventListener, opts));
    };
    on(drag, 'pointerdown', (e) => this.down(e));
    on(drag, 'pointermove', (e) => this.move(e));
    on(drag, 'pointerup', (e) => this.up(e));
    on(drag, 'pointercancel', () => this.cancel());
    on(drag, 'pointerleave', (e) => {
      if (!this.start) this.unhover(e);
    });
    on(drag, 'wheel', (e) => this.wheel(e), { passive: false });
    const box = chart.overlay.svgContainer;
    const onKey = (e: KeyboardEvent) => {
      if (!chart.features().undo || !(e.ctrlKey || e.metaKey)) return;
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) chart.undo();
      else if ((k === 'z' && e.shiftKey) || k === 'y') chart.redo();
      else return;
      e.preventDefault();
    };
    box.addEventListener('keydown', onKey);
    this.off.push(() => box.removeEventListener('keydown', onKey));
  }

  private get gd() {
    return this.chart.gd;
  }

  private get fl() {
    return this.chart.fullLayout;
  }

  /** Pointer position relative to the plot area, CSS px. */
  private local(e: PointerEvent | WheelEvent) {
    const r = this.chart.overlay.svgContainer.getBoundingClientRect();
    // relative to the plot area of the (first) subplot whose axes these gestures drive
    const xa = this.fl.xaxis;
    const ya = this.fl.yaxis;
    // Plotly reads MouseEvent coordinates, which browsers report in whole pixels
    return { x: Math.floor(e.clientX) - r.left - xa._offset, y: Math.floor(e.clientY) - r.top - ya._offset };
  }

  private down(e: PointerEvent) {
    if (e.button !== 0) return;
    const p = this.local(e);
    const fl = this.fl;
    this.start = { x: p.x, y: p.y, xr: [...fl.xaxis.range] as [number, number], yr: [...fl.yaxis.range] as [number, number] };
    this.dragged = false;
    this.mode = 'none';
    cancelAnimationFrame(this.glide);
    this.samples = [{ t: performance.now(), x: p.x, y: p.y }];
    // keyboard shortcuts (undo/redo, arrows) work right after a click
    this.chart.overlay.svgContainer.focus({ preventScroll: true });
    try {
      (e.target as Element).setPointerCapture(e.pointerId);
    } catch {
      // synthetic events (tests, automation) have no capturable pointer
    }
  }

  private move(e: PointerEvent) {
    if (!this.start) {
      this.queueHover(e);
      return;
    }
    const p = this.local(e);
    const dx = p.x - this.start.x;
    const dy = p.y - this.start.y;
    this.samples.push({ t: performance.now(), x: p.x, y: p.y });
    if (this.samples.length > 8) this.samples.shift();
    if (!this.dragged && Math.hypot(dx, dy) < MINDRAG) return;
    // a click keeps the hover; a drag clears it
    if (!this.dragged) this.clearHover(e);
    this.dragged = true;
    const dragmode = this.fl.dragmode;
    if (dragmode === 'pan') this.pan(this.start, dx, dy, 'relayouting');
    else if (dragmode === 'zoom') this.zoomMove(p.x, p.y);
  }

  private up(e: PointerEvent) {
    const start = this.start;
    this.start = null;
    try {
      (e.target as Element).releasePointerCapture(e.pointerId);
    } catch {
      // see down()
    }
    if (!start) return;
    if (this.dragged) {
      if (this.mode === 'pan') {
        const p = this.local(e);
        if (!this.startGlide(start, p.x - start.x, p.y - start.y)) this.pan(start, p.x - start.x, p.y - start.y, 'relayout');
      } else if (this.mode === 'zoom') {
        this.zoomEnd();
      }
      this.mode = 'none';
      return;
    }
    // click / double-click
    const now = performance.now();
    const delay = this.gd._context?.doubleClickDelay ?? 300;
    if (now - this.lastClick < delay) {
      this.lastClick = 0;
      this.doubleClick();
      return;
    }
    this.lastClick = now;
    this.click(e);
  }

  private cancel() {
    this.start = null;
    this.mode = 'none';
    this.chart.overlay.zoombox(this.fl, null);
  }

  // ------------------------------------------------------------- zoom/pan

  private zoomMove(x: number, y: number) {
    const st = this.start!;
    const xa = this.fl.xaxis;
    const ya = this.fl.yaxis;
    const s = { w: xa._length, h: ya._length };
    const x1 = Math.max(0, Math.min(s.w, x));
    const y1 = Math.max(0, Math.min(s.h, y));
    const adx = Math.abs(x1 - st.x);
    const ady = Math.abs(y1 - st.y);
    let axes: 'x' | 'y' | 'xy' | null;
    if (ady < Math.min(Math.max(adx * 0.6, MINDRAG), MINZOOM)) {
      axes = adx < MINDRAG || xa.fixedrange ? null : 'x';
    } else if (adx < Math.min(ady * 0.6, MINZOOM)) {
      axes = ya.fixedrange ? null : 'y';
    } else {
      axes = xa.fixedrange ? (ya.fixedrange ? null : 'y') : ya.fixedrange ? 'x' : 'xy';
    }
    this.mode = 'zoom';
    this.zoomAxes = axes;
    if (!axes) {
      this.chart.overlay.zoombox(this.fl, null);
      return;
    }
    this.box = {
      x0: axes === 'y' ? 0 : Math.min(st.x, x1),
      x1: axes === 'y' ? s.w : Math.max(st.x, x1),
      y0: axes === 'x' ? 0 : Math.min(st.y, y1),
      y1: axes === 'x' ? s.h : Math.max(st.y, y1),
    };
    this.chart.overlay.zoombox(this.fl, {
      x0: xa._offset + this.box.x0,
      x1: xa._offset + this.box.x1,
      y0: ya._offset + this.box.y0,
      y1: ya._offset + this.box.y1,
    });
  }

  /** Inertial pan (opt-in): keep moving with the release velocity, decaying. */
  private startGlide(start: { xr: [number, number]; yr: [number, number] }, dx: number, dy: number): boolean {
    if (!this.chart.features().inertia) return false;
    const now = performance.now();
    const recent = this.samples.filter((s) => now - s.t < 80);
    if (recent.length < 2) return false;
    const a = recent[0];
    const b = recent[recent.length - 1];
    const dt = Math.max(1, b.t - a.t);
    let vx = (b.x - a.x) / dt;
    let vy = (b.y - a.y) / dt;
    if (Math.hypot(vx, vy) < 0.3) return false;
    let ox = dx;
    let oy = dy;
    let last = now;
    const step = () => {
      const t = performance.now();
      const ms = t - last;
      last = t;
      ox += vx * ms;
      oy += vy * ms;
      const decay = Math.pow(0.94, ms / 16);
      vx *= decay;
      vy *= decay;
      if (Math.hypot(vx, vy) < 0.02) {
        this.pan(start, ox, oy, 'relayout');
        return;
      }
      this.pan(start, ox, oy, 'relayouting');
      this.glide = requestAnimationFrame(step);
    };
    this.glide = requestAnimationFrame(step);
    return true;
  }

  private zoomEnd() {
    this.chart.overlay.zoombox(this.fl, null);
    const axes = this.zoomAxes;
    if (!axes) return;
    const xa = this.fl.xaxis;
    const ya = this.fl.yaxis;
    const b = this.box;
    const xr: [number, number] | null = axes === 'y' ? null : [xa.p2l(b.x0), xa.p2l(b.x1)];
    const yr: [number, number] | null = axes === 'x' ? null : [ya.p2l(b.y1), ya.p2l(b.y0)];
    this.chart.animateRanges(xr, yr);
  }

  private pan(base: { xr: [number, number]; yr: [number, number] }, dx: number, dy: number, phase: 'relayouting' | 'relayout') {
    this.mode = 'pan';
    const xa = this.fl.xaxis;
    const ya = this.fl.yaxis;
    const s = { w: xa._length, h: ya._length };
    const xs = (base.xr[1] - base.xr[0]) / s.w;
    const ys = (base.yr[1] - base.yr[0]) / s.h;
    const xr: [number, number] | null = xa.fixedrange ? null : [base.xr[0] - dx * xs, base.xr[1] - dx * xs];
    const yr: [number, number] | null = ya.fixedrange ? null : [base.yr[0] + dy * ys, base.yr[1] + dy * ys];
    this.chart.guiRanges(xr, yr, phase);
  }

  private doubleClick() {
    const dc = this.gd._context?.doubleClick;
    this.gd.emit('plotly_doubleclick', null);
    if (dc === false) return;
    this.chart.guiAutorange();
  }

  private wheel(e: WheelEvent) {
    const sz = this.gd._context?.scrollZoom;
    if (!(sz === true || (typeof sz === 'string' && sz.includes('cartesian')))) return;
    e.preventDefault();
    const p = this.local(e);
    const delta = e.deltaMode === 1 ? e.deltaY * 20 : e.deltaY;
    const zoom = Math.exp(-Math.min(Math.max(-delta, -20), 20) / 200);
    const xa = this.fl.xaxis;
    const ya = this.fl.yaxis;
    const s = { w: xa._length, h: ya._length };
    const zoomAxis = (r: [number, number], frac: number): [number, number] => {
      const v0 = r[0] + (r[1] - r[0]) * frac;
      return [v0 + (r[0] - v0) * zoom, v0 + (r[1] - v0) * zoom];
    };
    const xr = xa.fixedrange ? null : zoomAxis(xa.range, p.x / s.w);
    const yr = ya.fixedrange ? null : zoomAxis(ya.range, 1 - p.y / s.h);
    this.chart.guiRanges(xr, yr, 'relayouting');
    if (this.wheelTimer) clearTimeout(this.wheelTimer);
    this.wheelTimer = setTimeout(() => {
      this.wheelTimer = null;
      this.chart.guiRanges([...xa.range] as [number, number], [...ya.range] as [number, number], 'relayout');
    }, WHEEL_SETTLE_MS);
  }

  // ------------------------------------------------------------- hover

  private queueHover(e: PointerEvent) {
    // hover across several subplots lands with the hover step; until then only one subplot hovers
    if (this.fl.hovermode === false || this.chart.multi) return;
    const p = this.local(e);
    this.hoverPending = { px: p.x, py: p.y, evt: e };
    if (this.hoverRaf) return;
    this.hoverRaf = requestAnimationFrame(() => {
      this.hoverRaf = 0;
      const h = this.hoverPending;
      this.hoverPending = null;
      if (h) void this.runHover(h.px, h.py, h.evt);
    });
  }

  private async runHover(px: number, py: number, evt: PointerEvent) {
    const seq = ++this.hoverSeq;
    const hit = await this.chart.host.hover(px, py, this.fl.hoverdistance);
    if (seq !== this.hoverSeq || this.start || this.chart.destroyed) return;
    // closest mode: a scatter point within reach wins; otherwise the heatmap cell under the cursor
    const hm = hit ? null : this.chart.heatmapHover(px, py);
    if (!hit && !hm) {
      this.unhover(evt);
      return;
    }
    const key = hit ? `pt:${hit.trace}:${hit.index}` : hm!.key;
    const changed = !this.current || this.current.key !== key;
    // fx/hover.js: moving from one point to another unhovers the old one first
    if (changed && this.current && this.gd._hoverdata) {
      this.gd.emit('plotly_unhover', { event: evt, points: this.gd._hoverdata });
    }
    this.current = { key };
    this.chart.overlay.hover(hit ? this.chart.hoverLabel(hit) : hm!.label, this.fl);
    if (!changed) return;
    const xa = this.fl.xaxis;
    const ya = this.fl.yaxis;
    const points = [hit ? this.chart.eventPoint(hit) : hm!.point];
    this.gd._hoverdata = points;
    this.gd.emit('plotly_hover', {
      event: evt,
      points,
      xaxes: [xa],
      yaxes: [ya],
      // helpers.c2dApply: date strings on date axes
      xvals: [xa.c2d(xa.p2c(px))],
      yvals: [ya.c2d(ya.p2c(py))],
      // plotly.js 4: cursor position relative to the graph div (points[i].xPixel is the point)
      xPixel: xa._offset + px,
      yPixel: ya._offset + py,
    } satisfies Obj);
  }

  private clearHover(evt: Event) {
    this.hoverSeq++;
    this.unhover(evt);
  }

  private unhover(evt: Event) {
    this.chart.overlay.hover(null, this.fl);
    if (!this.current) return;
    const old = this.gd._hoverdata;
    this.current = null;
    this.gd._hoverdata = undefined;
    this.gd.emit('plotly_unhover', { event: evt, points: old ?? [] });
  }

  private click(evt: PointerEvent) {
    const p = this.local(evt);
    if (this.fl.hovermode === false || this.chart.multi) return;
    // fx/click.js: re-run hover at the click position, then emit with its coordinates
    void this.chart.host.hover(p.x, p.y, this.fl.hoverdistance).then((hit) => {
      if (this.chart.destroyed) return;
      const hm = hit ? null : this.chart.heatmapHover(p.x, p.y);
      if (!hit && !hm) return;
      const xa = this.fl.xaxis;
      const ya = this.fl.yaxis;
      const points = [hit ? this.chart.eventPoint(hit) : hm!.point];
      this.gd._hoverdata = points;
      // plotly.js 4.3.1 only fills axes/vals when layout.clickanywhere is on
      // (charts using clickanywhere render with Plotly); the keys are present either way
      this.gd.emit('plotly_click', {
        points,
        event: evt,
        xaxes: undefined,
        yaxes: undefined,
        xvals: undefined,
        yvals: undefined,
        xPixel: xa._offset + p.x,
        yPixel: ya._offset + p.y,
      });
    });
  }

  destroy() {
    for (const f of this.off) f();
    this.off = [];
    if (this.hoverRaf) cancelAnimationFrame(this.hoverRaf);
    cancelAnimationFrame(this.glide);
    if (this.wheelTimer) clearTimeout(this.wheelTimer);
  }
}

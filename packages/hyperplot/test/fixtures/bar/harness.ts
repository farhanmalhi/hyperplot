/**
 * Shared harness for test/bar.test.ts and test/histogram.test.ts: rebuilds a
 * recorded figure (bench/gen-fixtures-bar.mjs / gen-fixtures-histogram.mjs)
 * through src/layout/bar.ts + histogram.ts on axes carrying Plotly's final
 * transforms, then compares defaults, calcdata, extremes, bar paths, styles
 * and hover/event data with what real Plotly 4.3.1 produced.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  barAxisType,
  barColorscales,
  barEventData,
  barRect,
  barStyle,
  concatExtremes,
  supplyBarDefaults,
  supplyBarLayoutDefaults,
  type BarAxis,
  type BarCalcTrace,
  type BarHoverPoint,
  type FullBarLayout,
  type FullBarTrace,
  type FindExtremesResult,
} from '../../../src/layout/bar';
import {
  barLikeCrossTraceDefaults,
  calcBarSubplot,
  histExtras,
  histogram2dCalc,
  histogramEventData,
  hoverBarSubplot,
  newHistogramCalcContext,
  supplyHistogram2dDefaults,
  supplyHistogramDefaults,
  type FullHistogram2dTrace,
  type Histogram2dCalc,
} from '../../../src/layout/histogram';
import { getAutoRange } from '../../../src/layout/autorange';
import { CategoryList } from '../../../src/layout/category';
import { dateTime2ms } from '../../../src/layout/dates';
import { setAxisCategories, supplyLayoutDefaults, type FullAxis } from '../../../src/layout/defaults';
import { parseColor, toCss } from '../../../src/util/color';

export type Obj = Record<string, any>;

// Node has no canvas, so util/color's parser only reads hex and rgb()
// strings there. The figures use a few CSS names: a minimal OffscreenCanvas
// whose fillStyle normalises them like the browser does (installed before the
// parser first creates its context).
if (typeof (globalThis as any).OffscreenCanvas === 'undefined') {
  const NAMED: Record<string, string> = { black: '#000000', red: '#ff0000', orange: '#ffa500', purple: '#800080', white: '#ffffff', blue: '#0000ff', green: '#008000' };
  class Ctx2d {
    private v = '#000000';
    get fillStyle(): string {
      return this.v;
    }
    set fillStyle(s: string) {
      const k = String(s).trim().toLowerCase();
      if (NAMED[k]) this.v = NAMED[k];
      else if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/.test(k)) this.v = k.length === 4 ? '#' + [...k.slice(1)].map((c) => c + c).join('') : k;
      else if (/^rgba?\(/.test(k)) this.v = k;
    }
  }
  (globalThis as any).OffscreenCanvas = class {
    getContext() {
      return new Ctx2d();
    }
  };
}

/** bench/gen-fixtures-bar.mjs GEN, verbatim */
export function GEN(spec: Obj): unknown[] {
  let seed = spec.seed | 0;
  const rnd = () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out: unknown[] = [];
  const n = spec.n;
  if (spec.__gen === 'normals') {
    const digits = spec.digits === undefined ? 3 : spec.digits;
    const k = Math.pow(10, digits);
    for (let i = 0; i < n; i++) {
      const u = 1 - rnd();
      const v = rnd();
      const z = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
      out.push(Math.round((spec.mean + spec.sd * z) * k) / k);
    }
  } else if (spec.__gen === 'ints') {
    for (let i = 0; i < n; i++) out.push(spec.lo + Math.floor(rnd() * (spec.hi - spec.lo + 1)));
  } else if (spec.__gen === 'range') {
    for (let i = 0; i < n; i++) out.push(spec.start + i * spec.step);
  } else if (spec.__gen === 'dates') {
    for (let i = 0; i < n; i++) {
      const ms = spec.start + Math.floor(rnd() * spec.span) * spec.unit;
      out.push(new Date(ms).toISOString().replace('T', ' ').replace(/(\.000)?Z$/, '').replace(/ 00:00:00$/, ''));
    }
  }
  return out;
}

/** the generator's markers for values JSON can't hold */
export function dec(v: any): any {
  if (v === '__NaN__') return NaN;
  if (v === '__undefined__') return undefined;
  if (v === '__Infinity__') return Infinity;
  if (v === '__-Infinity__') return -Infinity;
  if (Array.isArray(v)) return v.map(dec);
  if (v && typeof v === 'object') {
    if (v.__typed) return (globalThis as any)[v.__typed].from(v.data.map(dec));
    if (v.__gen) return GEN(v);
    const o: Obj = {};
    for (const k of Object.keys(v)) o[k] = dec(v[k]);
    return o;
  }
  return v;
}

/** plain data with -0 as 0 and typed arrays as arrays (JSON can't tell -0 apart) */
export function plain(v: any): any {
  if (typeof v === 'number') return v === 0 ? 0 : v;
  if (ArrayBuffer.isView(v)) return Array.from(v as unknown as ArrayLike<number>, plain);
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === 'object') {
    const o: Obj = {};
    for (const k of Object.keys(v)) o[k] = plain(v[k]);
    return o;
  }
  return v;
}

const same = (a: unknown, b: unknown) =>
  a === b || (typeof a === 'number' && typeof b === 'number' && ((a !== a && b !== b) || (a === 0 && b === 0)));
/** exact equality with NaN equal to NaN and 0 equal to -0 */
export const eq = (actual: unknown, expected: unknown, msg: string) => expect(same(actual, expected) ? expected : actual, msg).toBe(expected);
/** numbers within a relative 1e-12 (float summation order) */
export const near = (actual: number, expected: number, msg: string) => {
  if (same(actual, expected)) return;
  const tol = 1e-12 * Math.max(1, Math.abs(expected));
  expect(Math.abs(actual - expected), `${msg}: ${actual} vs ${expected}`).toBeLessThanOrEqual(tol);
};

export interface Figure {
  fx: Obj;
  layoutIn: Obj;
  data: Obj[];
  xa: FullAxis;
  ya: FullAxis;
  traces: Obj[];
  layout: FullBarLayout | null;
  calcdata: (BarCalcTrace | null)[];
  hist2d: (Histogram2dCalc | null)[];
  minDtick: Record<string, { _minDtick?: number; _forceTick0?: number }>;
}

/** Axes with Plotly's final transforms, then defaults, calc and cross-trace calc in Plotly's order. */
export function build(dir: string, name: string): Figure {
  const fx = JSON.parse(readFileSync(join(dir, name), 'utf8'));
  const fl = fx.fullLayout;
  const layoutIn: Obj = dec(fx.input.layout) || {};
  const data: Obj[] = dec(fx.input.data);
  const full = supplyLayoutDefaults({ ...layoutIn, width: 700, height: 450 }, { width: 700, height: 450 }, null, {
    x: fl.xaxis.type,
    y: fl.yaxis.type,
  });
  const axes = { x: full.xaxis, y: full.yaxis };
  for (const letter of ['x', 'y'] as const) {
    const ax = axes[letter];
    const f = fl[`${letter}axis`];
    ax._m = f._m;
    ax._b = f._b;
    ax._offset = f._offset;
    ax._length = f._length;
    ax.range = (f.type === 'date' ? f.range.map((r: string) => dateTime2ms(r)) : f.range.slice()) as [number, number];
    setAxisCategories(ax, new CategoryList());
  }
  let colorCnt = 0;
  const traces = data.map((t, i) => {
    const opts = { index: i, defaultColor: full.colorway[colorCnt % full.colorway.length], dataLength: data.length };
    if (t.visible !== false) colorCnt++;
    if (t.type === 'histogram') return supplyHistogramDefaults(t, opts) as Obj;
    if (t.type === 'histogram2d') return supplyHistogram2dDefaults(t, opts) as Obj;
    return supplyBarDefaults(t, opts) as Obj;
  });
  const axisTypes = { x: full.xaxis.type, y: full.yaxis.type };
  const layout = supplyBarLayoutDefaults(layoutIn, traces as FullBarTrace[], axisTypes);
  const { alignmentOpts, binOpts } = barLikeCrossTraceDefaults(traces as FullBarTrace[], layout, axisTypes);
  let calcdata: (BarCalcTrace | null)[] = traces.map(() => null);
  let minDtick: Figure['minDtick'] = {};
  const hist2d: (Histogram2dCalc | null)[] = traces.map(() => null);
  const xa = axes.x as BarAxis & FullAxis;
  const ya = axes.y as BarAxis & FullAxis;
  // heatmap (histogram2d) and scatter calc set _minDtick = 0 on their axes before bars group
  const resets = traces.some((t) => t.visible === true && (t.type === 'histogram2d' || t.type === 'scatter'));
  if (resets) minDtick = { x: { _minDtick: 0 }, y: { _minDtick: 0 } };
  if (layout) {
    const res = calcBarSubplot(traces as FullBarTrace[], xa, ya, layout, alignmentOpts, binOpts, minDtick);
    calcdata = res.calcdata;
    minDtick = res.minDtick;
  }
  if (traces.some((t) => t.type === 'histogram2d')) {
    const ctx = newHistogramCalcContext(traces as FullBarTrace[], layout, binOpts);
    traces.forEach((t, i) => {
      if (t.type === 'histogram2d' && t.visible === true) hist2d[i] = histogram2dCalc(ctx, t as FullHistogram2dTrace, xa, ya);
    });
  }
  return { fx, layoutIn, data, xa: axes.x, ya: axes.y, traces, layout, calcdata, hist2d, minDtick };
}

const FULL_COMPARED = [
  'type', 'visible', 'name', 'orientation', 'base', 'width', 'offset', 'offsetgroup', 'alignmentgroup', '_offsetIndex', 'opacity',
  'showlegend', 'legendgroup', 'hoverinfo', 'x0', 'dx', 'y0', 'dy', '_length', 'xaxis', 'yaxis', 'index',
  'histfunc', 'histnorm', 'cumulative', 'nbinsx', 'nbinsy', 'autobinx', 'autobiny', 'bingroup', 'xbingroup', 'ybingroup',
];
/** coerced only in some cases: absent in Plotly => absent here */
const CONDITIONAL = ['base', 'width', 'offset', 'x0', 'dx', 'y0', 'dy', 'histfunc', 'nbinsx', 'nbinsy', 'autobinx', 'autobiny', 'xbingroup', 'ybingroup'];

const rgb = (c: unknown) => {
  const p = parseColor(c)!;
  return toCss([p[0], p[1], p[2], 1]);
};

/** Fx.hover over the subplot's traces: fx/hover.js's search, sort, filters and x/y-mode re-search (hoverBarSubplot). */
export function hoverSearch(fig: Figure, xpx: number, ypx: number, hovermode: 'closest' | 'x' | 'y' | 'x unified' | 'y unified'): { trace: number; pt: BarHoverPoint }[] {
  const fl = fig.fx.fullLayout;
  const xa = fig.xa as BarAxis & FullAxis;
  const ya = fig.ya as BarAxis & FullAxis;
  return hoverBarSubplot(fig.calcdata, xa, ya, xpx, ypx, { hovermode, hoverdistance: fl.hoverdistance, spikedistance: fl.spikedistance });
}

/** makeEventData + the bbox / xPixel / yPixel fx/hover.js adds (after cleanPoint clamps to the plot area). */
export function eventOf(fig: Figure, trace: number, pt: BarHoverPoint): Obj {
  const cd = fig.calcdata[trace]!;
  const xa = fig.xa as BarAxis & FullAxis;
  const ya = fig.ya as BarAxis & FullAxis;
  const ev = cd.trace.type === 'histogram' ? histogramEventData({ cd, point: pt, xa, ya }) : barEventData({ cd, point: pt, xa, ya });
  const clamp = (v: number, len: number) => Math.max(0, Math.min(len, v));
  const _x0 = clamp(pt.x0, xa._length) + xa._offset;
  const _x1 = clamp(pt.x1, xa._length) + xa._offset;
  const _y0 = clamp(pt.y0, ya._length) + ya._offset;
  const _y1 = clamp(pt.y1, ya._length) + ya._offset;
  const g = fig.fx.fullLayout.gdOffset;
  ev.bbox = { x0: Math.min(_x0, _x1) + g.left, x1: Math.max(_x0, _x1) + g.left, y0: Math.min(_y0, _y1) + g.top, y1: Math.max(_y0, _y1) + g.top };
  ev.xPixel = (_x0 + _x1) / 2;
  ev.yPixel = (_y0 + _y1) / 2;
  const out: Obj = {};
  for (const k of Object.keys(ev)) if (!['data', 'fullData', 'xaxis', 'yaxis'].includes(k)) out[k] = ev[k];
  return out;
}

/** The fixture-driven suite for one fixture directory. */
export function fixtureSuite(label: string, dir: string, minFigures: number): void {
  const NAMES: string[] = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8'));
  describe(`${label}: real Plotly 4.3.1 fixtures`, () => {
    it(`has at least ${minFigures} recorded figures`, () => {
      expect(NAMES.length).toBeGreaterThanOrEqual(minFigures);
    });

    for (const name of NAMES) {
      describe(name.replace(/\.json$/, ''), () => {
        const fig = build(dir, name);
        const { fx, traces, calcdata, xa, ya } = fig;
        const fl = fx.fullLayout;

        it('axis types (autotype incl. the histogram count axis)', () => {
          eq(barAxisType('x', traces, fig.layoutIn), fl.xaxis.type, 'x axis type');
          eq(barAxisType('y', traces, fig.layoutIn), fl.yaxis.type, 'y axis type');
        });

        it('trace defaults', () => {
          for (const ft of fx.traces) {
            const mine = traces[ft.index] as Obj;
            const full = dec(ft.full);
            for (const k of FULL_COMPARED) {
              if (k in full) {
                if (typeof full[k] === 'object' && full[k] !== null) expect(plain(mine[k]), `trace ${ft.index} ${k}`).toEqual(full[k]);
                else eq(mine[k], full[k], `trace ${ft.index} ${k}`);
              } else if (full.visible === true && CONDITIONAL.includes(k)) eq(mine[k], undefined, `trace ${ft.index} ${k} (not coerced)`);
            }
            // bin group ids embed the uid (Plotly's is random)
            for (const k of ['_xbingroup', '_ybingroup']) {
              if (k in full) eq(mine[k], String(full[k]).replace(full.uid, mine.uid), `trace ${ft.index} ${k}`);
            }
            for (const k of ['xhoverformat', 'yhoverformat', 'hovertemplate', 'hovertext', 'text']) {
              if (k in full) expect(plain(mine[k] ?? ''), `trace ${ft.index} ${k}`).toEqual(full[k] ?? '');
            }
            if (full.visible === true && full.marker && mine.type !== 'histogram2d') {
              const m = full.marker;
              const color = m.color && typeof m.color === 'object' && 'len' in m.color ? undefined : m.color;
              if (color !== undefined) expect(plain(mine.marker.color), `trace ${ft.index} marker.color`).toEqual(color);
              expect(plain(mine.marker.opacity), `trace ${ft.index} marker.opacity`).toEqual(m.opacity);
              expect(plain(mine.marker.line.color), `trace ${ft.index} marker.line.color`).toEqual(m.line.color);
              expect(plain(mine.marker.line.width), `trace ${ft.index} marker.line.width`).toEqual(m.line.width);
              eq(mine.marker.cornerradius, m.cornerradius, `trace ${ft.index} marker.cornerradius`);
            }
            if (full.visible === true && mine.type !== 'histogram2d') expect(mine._unsupported, `trace ${ft.index} unsupported`).toEqual([]);
          }
        });

        it('layout defaults', () => {
          if (!fig.layout) {
            expect(fl.barmode).toBeUndefined();
            return;
          }
          eq(fig.layout.barmode, fl.barmode, 'barmode');
          eq(fig.layout.barnorm, fl.barnorm, 'barnorm');
          eq(fig.layout.bargap, fl.bargap, 'bargap');
          eq(fig.layout.bargroupgap, fl.bargroupgap, 'bargroupgap');
        });

        it('calc + crossTraceCalc: calcdata, t, categories, minDtick', () => {
          for (const ft of fx.traces) {
            const cd = calcdata[ft.index];
            if (!ft.items) {
              if (!ft.hist2d) expect(cd, `trace ${ft.index} has no calcdata`).toBeNull();
              continue;
            }
            const trace = traces[ft.index];
            const isH = trace.orientation === 'h';
            expect(cd, `trace ${ft.index} calcdata`).not.toBeNull();
            const c = cd!;
            const items = ft.items as Obj[];
            eq(c.length, items.length, `trace ${ft.index} items`);
            const h = histExtras(c);
            for (let k = 0; k < items.length; k++) {
              const want = dec(items[k]);
              const at = `trace ${ft.index} item ${k}`;
              near(c.p[k], want.p === undefined ? NaN : want.p, `${at} p`);
              near(c.s[k], want.s === undefined ? NaN : want.s, `${at} s`);
              near(c.b[k], want.b, `${at} b`);
              eq(!!c.hasB[k], !!want.hasB, `${at} hasB`);
              near(c.w[k], want.w, `${at} w`);
              near(c.pos[k], want[isH ? 'y' : 'x'] === undefined ? NaN : want[isH ? 'y' : 'x'], `${at} pos`);
              near(c.top[k], want[isH ? 'x' : 'y'] === undefined ? NaN : want[isH ? 'x' : 'y'], `${at} top`);
              for (const key of ['p0', 'p1', 's0', 's1'] as const) near(c[key][k], want[key] === undefined ? NaN : want[key], `${at} ${key}`);
              eq(!!c.outmost[k], !!want._outmost, `${at} _outmost`);
              if (h && 'ph0' in want) {
                near(h.ph0[k], want.ph0, `${at} ph0`);
                near(h.ph1[k], want.ph1, `${at} ph1`);
              } else if (h) {
                eq(Number.isNaN(h.ph0[k]), true, `${at} no ph0`);
              }
              if (h && 'ptsLen' in want && !h.cumulative) {
                const pts = h.pts(k);
                eq(pts.length, want.ptsLen, `${at} pts length`);
                if (want.pts) expect(pts, `${at} pts`).toEqual(want.pts);
                else eq(pts.reduce((a, b) => a + b, 0), want.ptsSum, `${at} pts sum`);
              }
            }
            const t = dec(ft.t);
            for (const k of ['barwidth', 'poffset'] as const) {
              const v = c.t[k];
              expect(plain(v), `trace ${ft.index} t.${k}`).toEqual(plain(t[k]));
            }
            for (const k of ['bargroupwidth', 'bardelta', 'offsetindex'] as const) near(c.t[k], t[k], `trace ${ft.index} t.${k}`);
            eq(c.width1, dec(ft.width1), `trace ${ft.index} width1`);
            // fullData bins as calc leaves them
            for (const k of ['xbins', 'ybins']) if (k in ft.full) expect(plain(trace[k]), `trace ${ft.index} ${k}`).toEqual(dec(ft.full[k]));
          }
          for (const [letter, ax] of [['x', xa], ['y', ya]] as const) {
            if (ax.type === 'category') expect(ax._categories, `${letter} categories`).toEqual(fl[`${letter}axis`]._categories);
            const st = fig.minDtick[letter] || {};
            eq(st._minDtick, dec(fl[`${letter}axis`]._minDtick), `${letter} _minDtick`);
            if (st._minDtick) eq(st._forceTick0, dec(fl[`${letter}axis`]._forceTick0), `${letter} _forceTick0`);
          }
        });

        it('autorange extremes and ranges', () => {
          const perAxis: Record<'x' | 'y', FindExtremesResult[]> = { x: [], y: [] };
          for (const ft of fx.traces) {
            const c = calcdata[ft.index];
            if (!c || !ft.extremes) continue;
            for (const letter of ['x', 'y'] as const) {
              expect(plain(c.extremes[letter]), `trace ${ft.index} ${letter} extremes`).toEqual(ft.extremes[letter]);
              if (c.extremes[letter]) perAxis[letter].push(c.extremes[letter]!);
            }
          }
          for (const letter of ['x', 'y'] as const) {
            const axIn = fig.layoutIn[`${letter}axis`] || {};
            if (axIn.range !== undefined || !perAxis[letter].length) continue;
            const ax = letter === 'x' ? xa : ya;
            const e = concatExtremes(perAxis[letter]);
            const range = getAutoRange(e.min, e.max, { length: ax._length, reversed: axIn.autorange === 'reversed', type: ax.type });
            const want = fl[`${letter}axis`].range;
            // nothing drawable on the axis: Plotly falls back to its default range
            if (!range) continue;
            if (ax.type === 'date') {
              expect(Math.abs(range![0] - dateTime2ms(want[0]))).toBeLessThan(1);
              expect(Math.abs(range![1] - dateTime2ms(want[1]))).toBeLessThan(1);
            } else {
              near(range![0], want[0], `${letter} range[0]`);
              near(range![1], want[1], `${letter} range[1]`);
            }
          }
        });

        it('plot: bar paths and styles', () => {
          for (const ft of fx.traces) {
            const dom = ft.dom;
            const c = calcdata[ft.index];
            if (!dom || !c) continue;
            const paths: string[] = [];
            const rects = [];
            for (let i = 0; i < c.length; i++) {
              const r = barRect(c, i, xa as BarAxis & FullAxis, ya as BarAxis & FullAxis, { bargap: fl.bargap, bargroupgap: fl.bargroupgap });
              paths.push(r.path);
              rects.push(r);
            }
            expect(paths, `trace ${ft.index} path d`).toEqual(dom.d);
            const sc = barColorscales(c.trace);
            for (let i = 0; i < Math.min(c.length, dom.fill.length); i++) {
              const st = barStyle(c, i, rects[i].isBlank, sc.scale, sc.lineScale);
              eq(rgb(st.fill), dom.fill[i], `trace ${ft.index} bar ${i} fill`);
              eq(`${st.strokeWidth}px`, dom.strokeWidth[i], `trace ${ft.index} bar ${i} stroke-width`);
              if (st.strokeWidth) eq(rgb(st.stroke), dom.stroke[i], `trace ${ft.index} bar ${i} stroke`);
              eq(st.opacity, Number(dom.opacity[i]), `trace ${ft.index} bar ${i} opacity`);
            }
            eq(c.trace.opacity, Number(dom.traceOpacity), `trace ${ft.index} trace opacity`);
          }
        });

        if (fx.hovers.length) {
          it('hover: selected bars and event data', () => {
            for (const h of fx.hovers) {
              const where = `${JSON.stringify(h.target)} @ ${h.xpx},${h.ypx} (${h.hovermode})`;
              const found = hoverSearch(fig, h.xpx, h.ypx, h.hovermode);
              const events = found.map((f) => plain(eventOf(fig, f.trace, f.pt)));
              const want = dec(h.hoverdata) as Obj[];
              const norm = (e: Obj) => {
                const o: Obj = { ...e };
                delete o.z;
                for (const k of ['xPixel', 'yPixel']) if (typeof o[k] === 'number') o[k] = Math.round(o[k] * 1e6) / 1e6;
                if (o.bbox) for (const k of Object.keys(o.bbox)) o.bbox[k] = Math.round(o.bbox[k] * 1e6) / 1e6;
                for (const k of ['pointNumbers', 'pointIndices']) {
                  if (Array.isArray(o[k]) && o[k].length > 2000) o[k] = { len: o[k].length, sum: o[k].reduce((a: number, b: number) => a + b, 0) };
                }
                return o;
              };
              // in gd._hoverdata's order (sorted by distance)
              expect(events.map(norm), where).toEqual((plain(want) as Obj[]).map(norm));
            }
          });
        }

        if (fx.traces.some((t: Obj) => t.hist2d)) {
          it('histogram2d: z grid, cell edges and hover ranges', () => {
            for (const ft of fx.traces) {
              if (!ft.hist2d) continue;
              const got = fig.hist2d[ft.index]!;
              const want = dec(ft.hist2d);
              const rows = got.z.length;
              eq(rows, want.z.length, `trace ${ft.index} rows`);
              for (let r = 0; r < rows; r++) {
                eq(got.z[r].length, want.z[r].length, `trace ${ft.index} row ${r} cols`);
                for (let c2 = 0; c2 < got.z[r].length; c2++) {
                  const w = want.z[r][c2];
                  if (w === null || w === undefined) eq(got.z[r][c2], null, `trace ${ft.index} z[${r}][${c2}]`);
                  else near(got.z[r][c2] as number, w, `trace ${ft.index} z[${r}][${c2}]`);
                }
              }
              for (let i = 0; i < want.x.length; i++) near(got.xDrawEdges[i], want.x[i], `trace ${ft.index} x edge ${i}`);
              for (let i = 0; i < want.y.length; i++) near(got.yDrawEdges[i], want.y[i], `trace ${ft.index} y edge ${i}`);
              expect(plain(got.xRanges), `trace ${ft.index} xRanges`).toEqual(want.xRanges);
              expect(plain(got.yRanges), `trace ${ft.index} yRanges`).toEqual(want.yRanges);
              const lens = got.z.map((row, r) => row.map((_, c2) => got.pts(r, c2).length));
              expect(lens, `trace ${ft.index} pts per cell`).toEqual(want.ptsLen);
              for (const k of ['xbins', 'ybins']) expect(plain(traces[ft.index][k]), `trace ${ft.index} ${k}`).toEqual(dec(ft.full[k]));
            }
          });
        }
      });
    }
  });
}

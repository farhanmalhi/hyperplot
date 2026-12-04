/**
 * Hover-mode point selection (src/layout/hovermode.ts). Every expectation
 * comes from plotly.js 4.3.1 in Chromium, hovered with real mouse input
 * (bench/gen-fixtures-hover.mjs writes test/fixtures/hover/*.json): which
 * points gd._hoverdata holds, in which order, their bbox / xPixel / yPixel,
 * where the spike lines go, and the layout defaults (hovermode,
 * hoverdistance, spikedistance, hoversort, hoverlabel, axis spikes).
 */
// the 'dates-ms' fixture was recorded in this timezone (numeric ms on a date axis are shifted by it)
process.env.TZ = 'Europe/Berlin';

import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  combineCss,
  heatmapHoverSupported,
  isColorString,
  scatterMarkerRadius,
  heatmapHoverPoint,
  hoverChanged,
  hoverEventGeometry,
  isUnifiedHover,
  logClip,
  queryMode,
  rotateHoverLabels,
  scatterHoverPoint,
  scatterglTreeRank,
  selectHoverPoints,
  sortedOrder,
  supplyAxisSpikeDefaults,
  supplyHoverDefaults,
  supplyTraceHoverLabelDefaults,
  hoverLabelAt,
  type HoverAxisInfo,
  type HoverCandidate,
  type HoverMode,
  type HoverQuery,
  type PixelAxis,
  type ScatterHoverTrace,
} from '../src/layout/hovermode';
import { dateTime2ms } from '../src/layout/dates';
import { spikelineElements } from '../src/overlay/hoverlabels';
import { parseColor, toCss } from '../src/util/color';

const toCssColor = (c: unknown) => (typeof c === 'string' && parseColor(c) ? toCss(parseColor(c)!) : c);
const axisOf = (a: Obj) => ({ _id: a._id, _offset: a._offset, _length: a._length, side: a.side, range: a._rl, _mainLinePosition: a._mainLinePosition });

type Obj = Record<string, any>;
const DIR = fileURLToPath(new URL('./fixtures/hover/', import.meta.url));
const load = (name: string): Obj => JSON.parse(readFileSync(DIR + name, 'utf8'));
const FIGURES = readdirSync(DIR)
  .filter((f) => f.endsWith('.json') && f !== 'defaults.json')
  .map((f) => f.replace(/\.json$/, ''));

// ---------------------------------------------------------------- layout defaults

describe('supplyHoverDefaults (fx/layout_defaults.js, hoverlabel_defaults.js)', () => {
  const cases = load('defaults.json');
  const FONT = { family: '"Open Sans", verdana, arial, sans-serif', size: 12, color: '#444' };
  for (const [name, c] of Object.entries<Obj>(cases)) {
    it(name, () => {
      const lin: Obj = c.layout;
      const font = { ...FONT, ...(lin.font ?? {}) };
      const paper = lin.paper_bgcolor ?? '#fff';
      const legend = c.hasLegend ? { font: c.legend.font, bgcolor: c.legend.bgcolor, bordercolor: c.legend.bordercolor } : null;
      const out = supplyHoverDefaults(lin, { font, paper_bgcolor: paper, legend });
      expect(out.hovermode).toBe(c.hovermode);
      expect(out.hoverdistance).toBe(c.hoverdistance);
      expect(out.spikedistance).toBe(c.spikedistance);
      expect(out.hoversort).toBe(c.hoversort);
      expect(JSON.parse(JSON.stringify(out.hoverlabel))).toEqual(c.hoverlabel);
      // traces inherit layout.hoverlabel before the unified inheritance
      const hasTemplate = false;
      for (const th of c.traceHoverlabel) {
        expect(JSON.parse(JSON.stringify(supplyTraceHoverLabelDefaults({}, out.traceHoverlabel, hasTemplate)))).toEqual(th);
      }
      for (const letter of ['x', 'y'] as const) {
        const axIn = lin[letter + 'axis'] ?? {};
        const exp = { ...c[letter + 'axis'] };
        delete exp.color;
        expect(supplyAxisSpikeDefaults(axIn, letter, c[letter + 'axis'].color, out.hovermode)).toEqual(exp);
      }
    });
  }

  it('namelength defaults to -1 on hovertemplate traces', () => {
    const out = supplyHoverDefaults({}, { font: FONT, paper_bgcolor: '#fff' });
    expect(supplyTraceHoverLabelDefaults({}, out.traceHoverlabel, true).namelength).toBe(-1);
    expect(supplyTraceHoverLabelDefaults({ hoverlabel: { namelength: 4 } }, out.traceHoverlabel, true).namelength).toBe(4);
  });
});

describe('mode helpers', () => {
  it('unified modes search like their letter', () => {
    expect(queryMode('x unified')).toBe('x');
    expect(queryMode('y unified')).toBe('y');
    expect(queryMode('closest')).toBe('closest');
    expect(isUnifiedHover('x')).toBe(false);
    expect(isUnifiedHover('y unified')).toBe(true);
  });
  it('hoverChanged compares curve / point numbers', () => {
    const a = [{ curveNumber: 0, pointNumber: 2 }];
    expect(hoverChanged(null, a)).toBe(true);
    expect(hoverChanged(a, [{ curveNumber: 0, pointNumber: 2 }])).toBe(false);
    expect(hoverChanged(a, [{ curveNumber: 0, pointNumber: 3 }])).toBe(true);
    expect(hoverChanged([{ curveNumber: 0, pointNumber: [1, 2] }], [{ curveNumber: 0, pointNumber: [1, 2] }])).toBe(false);
  });
});

// ---------------------------------------------------------------- figure -> trace queries

/** Axis data -> linearised calc value (log10 on log axes, ms on date axes, index on category axes). */
export function linearise(ax: Obj, v: unknown): number {
  if (v === null || v === undefined) return NaN;
  if (ax.type === 'category') return ax._categories ? ax._categories.indexOf(v) : NaN;
  // Plotly's d2l: strings parse as UTC, numeric epoch ms are shifted by the local timezone offset
  if (ax.type === 'date') return dateTime2ms(v);
  const n = Number(v);
  // log axes: values <= 0 are data (calc keeps them), -Infinity in linearised form
  if (ax.type === 'log') return n > 0 ? Math.log10(n) : Number.isFinite(n) ? -Infinity : NaN;
  return n;
}

/** bench/gen-fixtures-hover.mjs expandTrace: large traces are stored as a `gen` spec */
export function expandTrace(t: Obj): Obj {
  if (!t.gen) return t;
  const g = t.gen;
  const out: Obj = { ...t };
  delete out.gen;
  const range = (n: number, f: (i: number) => number) => Array.from({ length: n }, (_, i) => f(i));
  if (g.kind === 'random') {
    let s = g.seed >>> 0;
    const rand = () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 4294967296;
    };
    out.x = new Array(g.n);
    out.y = new Array(g.n);
    for (let i = 0; i < g.n; i++) {
      out.x[i] = Math.round(rand() * g.x[0]) / g.x[1];
      out.y[i] = Math.round(rand() * g.y[0]) / g.y[1];
    }
  } else if (g.kind === 'ramp') {
    out.x = range(g.n, (i) => i * 1e-3);
    out.y = range(g.n, (i) => ((i * 7919) % 1000) / 100);
  } else if (g.kind === 'svg') {
    out.x = range(g.n, (i) => i / 30);
    out.y = range(g.n, (i) => ((i * 31) % 100) / 10);
  }
  return out;
}

/** makeBoundArray for evenly spaced centres (the fixtures' heatmaps) */
function edgesFromCenters(c: number[]): number[] {
  if (c.length === 1) return [c[0] - 0.5, c[0] + 0.5];
  const out = [c[0] - (c[1] - c[0]) / 2];
  for (let i = 1; i < c.length; i++) out.push((c[i - 1] + c[i]) / 2);
  out.push(c[c.length - 1] + (c[c.length - 1] - c[c.length - 2]) / 2);
  return out;
}

export interface FigureQuery {
  query: HoverQuery<HoverCandidate>;
  traces: number[];
  xa: HoverAxisInfo & PixelAxis;
  ya: HoverAxisInfo & PixelAxis;
}

/** The trace queries for a fixture figure in one mode (scatter / scattergl / heatmap reference queries). */
export function figureQuery(fig: Obj, info: Obj, opts: { sorted?: boolean | 'x'; noTree?: boolean } = {}): FigureQuery {
  const L = info.layout;
  const xa = { ...L.xaxis } as HoverAxisInfo & PixelAxis;
  const ya = { ...L.yaxis } as HoverAxisInfo & PixelAxis;
  const traces: number[] = [];
  const qs: ((xval: number, yval: number, mode: 'x' | 'y' | 'closest', distance: number, lim: Obj) => HoverCandidate | null)[] = [];
  fig.data.map(expandTrace).forEach((tin: Obj, i: number) => {
    const full = info.traces[i];
    // searchData: everything but hoverinfo 'skip' (visible: false traces have no hoverinfo and count)
    if (full.hoverinfo === 'skip') {
      qs.push(() => null);
      return;
    }
    traces.push(i);
    if (full.visible !== true) {
      qs.push(() => null);
      return;
    }
    if (tin.type === 'heatmap') {
      const z: (number | null)[][] = tin.z;
      const xc = tin.x ? tin.x.map((v: unknown) => linearise(L.xaxis, v)) : z[0].map((_, k) => k);
      const yc = tin.y ? tin.y.map((v: unknown) => linearise(L.yaxis, v)) : z.map((_, k) => k);
      // makeBoundArray: numbricks + 1 values are the edges themselves
      const xIsEdges = !!tin.x && xc.length === z[0].length + 1;
      const yIsEdges = !!tin.y && yc.length === z.length + 1;
      const ht = {
        xEdges: xIsEdges ? xc : edgesFromCenters(xc),
        yEdges: yIsEdges ? yc : edgesFromCenters(yc),
        xCenters: tin.x && !xIsEdges ? xc : undefined,
        yCenters: tin.y && !yIsEdges ? yc : undefined,
        xLog: L.xaxis.type === 'log',
        yLog: L.yaxis.type === 'log',
        z: (r: number, c: number) => (z[r] && z[r][c] !== null ? (z[r][c] as number) : undefined),
        zsmooth: !!full.zsmooth,
        hoverongaps: full.hoverongaps !== false,
      };
      qs.push((xval, yval, _mode, _d, lim) => {
        const h = heatmapHoverPoint(ht, xa, ya, xval, yval, { maxHoverDistance: lim.maxHoverDistance, maxSpikeDistance: lim.maxSpikeDistance });
        return h ? { ...h, trace: i, type: 'heatmap' } : null;
      });
      return;
    }
    const svg = tin.type === 'scatter';
    const mode: string = full.mode;
    const markers = mode.includes('markers');
    const X = Float64Array.from(tin.x as unknown[], (v) => linearise(L.xaxis, v));
    const Y = Float64Array.from(tin.y as unknown[], (v) => linearise(L.yaxis, v));
    const st: ScatterHoverTrace = { x: X, y: Y, svg, markers, mrc: svg ? scatterMarkerRadius(full.marker, markers) : undefined };
    if (L.xaxis.type === 'log') st.xClip = logClip(L.xaxis.range);
    if (L.yaxis.type === 'log') st.yClip = logClip(L.yaxis.range);
    // scattergl calc builds its point-cluster tree for 1e5+ points on non-log axes
    if (!svg && !opts.noTree && X.length >= 1e5 && L.xaxis.type !== 'log' && L.yaxis.type !== 'log') {
      st.tree = { rank: scatterglTreeRank(X, Y) };
      st.yRange = L.yaxis._rl;
    }
    if (opts.sorted) {
      st.xOrder = sortedOrder(X);
      // 'x': only an x index (what x-sorted lines get), used in every mode
      if (opts.sorted !== 'x') st.yOrder = sortedOrder(Y);
    }
    qs.push((xval, yval, m, distance) => {
      const h = scatterHoverPoint(st, xa, ya, xval, yval, m, distance);
      return h ? { ...h, trace: i, type: tin.type } : null;
    });
  });
  const query: HoverQuery<HoverCandidate> = (trace, xval, yval, mode, limits) => qs[trace](xval, yval, mode, limits.distance, limits);
  return { query, traces, xa, ya };
}

const p2l = (ax: PixelAxis, px: number) => (px - ax._b) / ax._m;
const close = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps;

// ---------------------------------------------------------------- selection vs Plotly

describe('selectHoverPoints vs plotly.js (gd._hoverdata)', () => {
  for (const name of FIGURES) {
    const fx = load(name + '.json');
    for (const [mode, run] of Object.entries<Obj>(fx.modes)) {
      for (const sorted of [false, true, 'x'] as const) {
        it(`${name} / ${mode}${sorted === 'x' ? ' (x index only)' : sorted ? ' (sorted index)' : ''}`, () => {
          const fq = figureQuery(fx.figure, run.info, { sorted });
          const L = run.info.layout;
          for (const s of run.snaps) {
            const xpx = s.client.x - fq.xa._offset;
            const ypx = s.client.y - fq.ya._offset;
            const sel = selectHoverPoints({
              hovermode: mode as HoverMode,
              xval: p2l(fq.xa, xpx),
              yval: p2l(fq.ya, ypx),
              hoverdistance: L.hoverdistance,
              spikedistance: L.spikedistance,
              traces: fq.traces,
              xaxis: fq.xa,
              yaxis: fq.ya,
              query: fq.query,
            });
            const exp: Obj[] = s.hoverdata ?? [];
            const got = sel.points.map((p) => ({ curveNumber: p.trace, pointNumber: p.index }));
            const ctx = `${name} ${mode} cursor ${JSON.stringify(s.cursor)}`;
            expect(got, ctx).toEqual(exp.map((p) => ({ curveNumber: p.curveNumber, pointNumber: p.pointNumber })));
            sel.points.forEach((p, k) => {
              const g = hoverEventGeometry(p, fq.xa, fq.ya);
              const e = exp[k];
              for (const key of ['x0', 'x1', 'y0', 'y1'] as const) expect(close(g.bbox[key], e.bbox[key]), `${ctx} bbox.${key}`).toBe(true);
              expect(close(g.xPixel, e.xPixel), ctx).toBe(true);
              expect(close(g.yPixel, e.yPixel), ctx).toBe(true);
            });
            // the labels Plotly drew carry posref and the clamped boxes
            const labelData: Obj[] = s.labels.map((l: Obj) => l.data);
            for (const d of labelData) {
              const p = sel.points.find((q) => q.trace === d.trace.index && String(q.index) === String(d.index));
              expect(p, ctx).toBeDefined();
              expect(close(p!.posref!, d.posref), ctx).toBe(true);
              expect(close(p!.x0, d.x0) && close(p!.x1, d.x1) && close(p!.y0, d.y0) && close(p!.y1, d.y1), ctx).toBe(true);
              expect(close(p!.distance, d.distance), `${ctx} distance`).toBe(true);
            }
            // spike lines (createSpikelines): every line / marker Plotly drew, in DOM order
            const spikeAx = (a: Obj) => ({ ...axisOf(a), showspikes: a.showspikes, spikemode: a.spikemode, spikesnap: a.spikesnap, spikethickness: a.spikethickness, spikecolor: a.spikecolor, spikedash: a.spikedash });
            const els = spikelineElements(sel.spikes, spikeAx(L.xaxis), spikeAx(L.yaxis), { plot_bgcolor: L.plot_bgcolor, paper_bgcolor: L.paper_bgcolor });
            expect(els.length, `${ctx} spikes`).toBe(s.spikes.length);
            els.forEach((e, k) => {
              const want = s.spikes[k];
              expect(e.tag, ctx).toBe(want.tag);
              expect(e.cls, ctx).toBe(want.class);
              for (const [key, v] of Object.entries(e.attrs)) {
                const w = want[key];
                if (typeof v === 'number') expect(close(v, +w, 1e-6), `${ctx} spike ${k} ${key}: ${v} vs ${w}`).toBe(true);
                else expect(v === w || (v === '' && w === undefined) || toCssColor(v) === toCssColor(w), `${ctx} spike ${k} ${key}: ${v} vs ${w}`).toBe(true);
              }
            });
            // rotateLabels: hovermode y with several traces
            if (mode === 'y' && s.labels.length) {
              const rotated = /rotate/.test(s.labels[0].transform ?? '');
              expect(rotateHoverLabels('y', sel.searched, sel.points), ctx).toBe(rotated);
            }
          }
        });
      }
    }
  }
});

describe('round 1 regressions', () => {
  const xa: PixelAxis = { _m: 54, _b: 0 };
  const ya: PixelAxis = { _m: -27, _b: 270 };
  it('SVG hovermode y with only an x index still searches by |dy|', () => {
    const X = Float64Array.from([1, 2, 3, 4, 5, 6]);
    const t: ScatterHoverTrace = { x: X, y: X, svg: true, markers: true, mrc: 3 };
    const plain = scatterHoverPoint(t, xa, ya, 6, 1, 'y', 20);
    expect(plain?.index).toBe(0);
    expect(scatterHoverPoint({ ...t, xOrder: true }, xa, ya, 6, 1, 'y', 20)?.index).toBe(0);
    expect(scatterHoverPoint({ ...t, xOrder: sortedOrder(X) }, xa, ya, 6, 1, 'y', 20)?.index).toBe(0);
  });
  it('SVG: a point missing x or y never wins; scattergl x mode reads only x', () => {
    const X = Float64Array.from([1, 2, 3, 4]);
    const Y = Float64Array.from([1, NaN, 3, 4]);
    expect(scatterHoverPoint({ x: X, y: Y, svg: true, markers: true, mrc: 3 }, xa, ya, 2, 2, 'x', 60)?.index).toBe(2);
    // scattergl: the gap wins, its NaN box is then dropped by selectHoverPoints
    const gl = scatterHoverPoint({ x: X, y: Y, svg: false }, xa, ya, 2, 2, 'x', 60);
    expect(gl?.index).toBe(1);
    expect(Number.isNaN(gl!.y0)).toBe(true);
  });
  it('only the ±3e38 sentinel is a gap (float64 or float32), huge data is not', () => {
    const t = (v: number): ScatterHoverTrace => ({ x: Float64Array.from([v]), y: Float64Array.from([1]), svg: false });
    const big: PixelAxis = { _m: 1e-298, _b: 0 };
    expect(scatterHoverPoint(t(1e300), big, ya, 1e300, 1, 'x', 20)?.index).toBe(0);
    expect(scatterHoverPoint(t(3e38), { _m: 1e-36, _b: 0 }, ya, 3e38, 1, 'x', 20)).toBeNull();
    expect(scatterHoverPoint({ x: new Float32Array([3e38]), y: Float64Array.from([1]), svg: false }, { _m: 1e-36, _b: 0 }, ya, Math.fround(3e38), 1, 'x', 20)).toBeNull();
  });
  it('gl-tree: the point-cluster order decides ties (without it Plotly is not matched)', () => {
    const fx = load('gl-tree.json');
    const run = fx.modes.x;
    const fq = figureQuery(fx.figure, run.info, { noTree: true });
    let diffs = 0;
    for (const s of run.snaps) {
      const sel = selectHoverPoints({
        hovermode: 'x',
        xval: p2l(fq.xa, s.client.x - fq.xa._offset),
        yval: p2l(fq.ya, s.client.y - fq.ya._offset),
        hoverdistance: run.info.layout.hoverdistance,
        spikedistance: run.info.layout.spikedistance,
        traces: fq.traces,
        xaxis: fq.xa,
        yaxis: fq.ya,
        query: fq.query,
      });
      const got = sel.points.map((p) => `${p.trace}:${p.index}`).join(' ');
      const exp = (s.hoverdata as Obj[]).map((p) => `${p.curveNumber}:${p.pointNumber}`).join(' ');
      if (got !== exp) diffs++;
    }
    expect(diffs).toBeGreaterThan(0);
  });
  it('heatmap edges on a log axis: the label is the calc-space mean', () => {
    const h = heatmapHoverPoint({ xEdges: [0, 1, 2], yEdges: [-0.5, 0.5], xLog: true, z: () => 1 }, xa, ya, Math.log10(3), 0, { maxHoverDistance: 20, maxSpikeDistance: 20 });
    expect(Math.pow(10, h!.xLabelVal)).toBeCloseTo(5.5, 12);
  });
});

describe('colour handling (culori semantics)', () => {
  const ctx = (legend: unknown, paper: string) => ({
    font: { family: 'Arial', size: 12, color: '#444' },
    paper_bgcolor: paper,
    legend: legend as never,
  });
  const leg = (bgcolor: string) => ({ font: { family: 'Arial', size: 12, color: '#444' }, bgcolor, bordercolor: '#444' });
  it('unified default bgcolor combines legend and paper colours incl. names and hsl (values from real Plotly)', () => {
    const bg = (legendBg: string, paper: string) => supplyHoverDefaults({ hovermode: 'x unified' }, ctx(leg(legendBg), paper)).hoverlabel.bgcolor;
    expect(bg('white', 'white')).toBe('rgb(255, 255, 255)');
    expect(bg('lightblue', 'white')).toBe('rgb(173, 216, 230)');
    expect(bg('hsl(120,50%,50%)', 'white')).toBe('rgb(64, 191, 64)');
    expect(bg('rgba(255,0,0,0.5)', 'black')).toBe('rgb(128, 0, 0)');
    expect(bg('rgba(255,0,0,0.5)', 'rgba(0,0,255,0.5)')).toBe(combineCss('rgba(255,0,0,0.5)', 'rgba(0,0,255,0.5)'));
  });
  it('validity: names, hsl, hwb, hex forms; unknown names, hsv and bare hex are invalid', () => {
    for (const ok of ['red', 'LightBlue', 'transparent', '#fff', '#ffff', '#ffffff80', 'hsl(120deg 50% 50% / .5)', 'hwb(0 0% 0%)', 'rgb(255 0 0 / 50%)', 'oklch(0.7 0.15 180)']) expect(isColorString(ok), ok).toBe(true);
    for (const bad of ['bogus', 'fff', '#ff', 'hsv(120,50%,50%)', 'rgb(1,2)', '', 5]) expect(isColorString(bad), String(bad)).toBe(false);
  });
  it('an invalid spikecolor leaves showspikes false (Plotly: coerce2 gives the default)', () => {
    expect(supplyAxisSpikeDefaults({ spikecolor: 'bogus' }, 'x', '#444', 'x')).toEqual({ showspikes: false });
    expect(supplyAxisSpikeDefaults({ spikecolor: 'red' }, 'x', '#444', 'x').showspikes).toBe(true);
  });
  it('an invalid hoverlabel colour falls back to the default', () => {
    expect(supplyHoverDefaults({ hoverlabel: { bgcolor: 'bogus' } }, ctx(null, 'white')).hoverlabel.bgcolor).toBeUndefined();
  });
});

describe('scatterMarkerRadius (calcdata mrc)', () => {
  it('matches real Plotly for every recorded bubble-sizes trace', () => {
    const fx = load('bubble-sizes.json');
    const traces = fx.modes.x.info.traces as Obj[];
    for (const t of traces) {
      const got = scatterMarkerRadius(t.marker, true);
      const arr = typeof got === 'number' ? (t.mrc as number[]).map(() => got) : Array.from(got as Float64Array);
      expect(arr).toEqual(t.mrc);
    }
  });
  it('size 0 means 6; no markers means undefined', () => {
    expect(scatterMarkerRadius({ size: 0 })).toBe(3);
    expect(scatterMarkerRadius({ size: undefined })).toBe(3);
    expect(scatterMarkerRadius({ size: 10 }, false)).toBeUndefined();
  });
});

describe('date axes', () => {
  it('numeric epoch ms must be linearised through dates.ts (local timezone shift)', () => {
    expect(dateTime2ms(1704153600000)).toBe(1704153600000 + 3600000);
    expect(dateTime2ms('2024-01-02')).toBe(1704153600000);
  });
});

describe('heatmap implicit edges on a log axis', () => {
  it('are flagged unsupported (NaN log10 edges) instead of answering wrongly', () => {
    const edges = [-0.5, 0.5, 1.5].map(Math.log10);
    expect(heatmapHoverSupported({ xEdges: edges, yEdges: [0, 1, 2] })).toBe(false);
    expect(heatmapHoverSupported({ xEdges: [0, 1, 2], yEdges: [0, 1, 2] })).toBe(true);
  });
});

describe('fixture coverage', () => {
  it('records at least 15 figures in all four multi-point modes', () => {
    let n = 0;
    for (const name of FIGURES) {
      const fx = load(name + '.json');
      if (['x', 'y', 'x unified', 'y unified'].every((m) => fx.modes[m])) n++;
    }
    expect(n).toBeGreaterThanOrEqual(15);
  });
});

describe('per-point trace hoverlabel (arrayOk, cleanPoint fill)', () => {
  const FONT = { family: 'Arial', size: 12, color: '#444' };
  const lay = supplyHoverDefaults({}, { font: FONT, paper_bgcolor: '#fff' }).traceHoverlabel;
  const hl = supplyTraceHoverLabelDefaults(
    {
      hoverlabel: {
        bgcolor: ['red', 'blue', null],
        bordercolor: ['black', 'white', 'gray'],
        namelength: [2, 0, -1],
        align: ['left', 'right', 'auto'],
        font: { size: [10, 20, 30], color: ['#f00', '#0f0', '#00f'], family: ['Courier', 'Arial', 'Times'] },
      },
    },
    lay,
    false,
  );
  it('keeps the arrays', () => {
    expect(hl.bgcolor).toEqual(['red', 'blue', null]);
    expect(hl.namelength).toEqual([2, 0, -1]);
    expect(hl.font.size).toEqual([10, 20, 30]);
  });
  it('picks the hovered point (a hole stays unset, 0 passes)', () => {
    expect(hoverLabelAt(hl, 1)).toMatchObject({ bgcolor: 'blue', borderColor: 'white', fontFamily: 'Arial', fontSize: 20, fontColor: '#0f0', nameLength: 0, textAlign: 'right' });
    expect(hoverLabelAt(hl, 2).bgcolor).toBeUndefined();
    expect(hoverLabelAt(hl, 5)).toMatchObject({ fontWeight: 'normal' });
    expect(hoverLabelAt(hl, 5).bgcolor).toBeUndefined();
    expect(hoverLabelAt(hl, 5).fontSize).toBeUndefined();
  });
  it('scalars apply to every point', () => {
    const s = supplyTraceHoverLabelDefaults({ hoverlabel: { bgcolor: 'red', font: { size: 9 } } }, lay, false);
    expect(hoverLabelAt(s, 7)).toMatchObject({ bgcolor: 'red', fontSize: 9, nameLength: 15, textAlign: 'auto' });
  });
});

describe('scatterMarkerRadius without a marker object', () => {
  it('uses the default size 6 (mrc 3) for a markers trace with no marker attribute', () => {
    expect(scatterMarkerRadius(undefined, true)).toBe(3);
    expect(scatterMarkerRadius(undefined, false)).toBeUndefined();
  });
});

describe('second-pass fixes', () => {
  it('hoverLabelAt skips array weight/style/variant/align for scattergl', () => {
    const lay = supplyHoverDefaults({}, { font: { family: 'Arial', size: 12, color: '#444' }, paper_bgcolor: '#fff' }).traceHoverlabel;
    const trace = { hoverlabel: { bgcolor: ['red', 'blue'], align: ['left', 'right'], font: { weight: [700, 300], style: ['normal', 'italic'], variant: ['normal', 'small-caps'], size: [10, 20] } } };
    const hl = supplyTraceHoverLabelDefaults(trace, lay, false);
    expect(hoverLabelAt(hl, 1)).toMatchObject({ fontWeight: 300, fontStyle: 'italic', fontVariant: 'small-caps', textAlign: 'right' });
    const gl = hoverLabelAt(hl, 1, true);
    expect(gl).toMatchObject({ bgcolor: 'blue', fontSize: 20 });
    expect(gl.fontWeight).toBeUndefined();
    expect(gl.fontStyle).toBeUndefined();
    expect(gl.fontVariant).toBeUndefined();
    expect(gl.textAlign).toBeUndefined();
  });
  it('scatterMarkerRadius coerces scalar sizes like Plotly', () => {
    expect(scatterMarkerRadius({ size: -4 }, true)).toBe(3);
    expect(scatterMarkerRadius({ size: 'abc' }, true)).toBe(3);
    expect(scatterMarkerRadius({ size: '10' }, true)).toBe(5);
    expect(scatterMarkerRadius({ size: 8 }, true)).toBe(4);
  });
});

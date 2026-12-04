/**
 * Box traces (src/layout/box.ts) against real Plotly 4.3.1. The fixtures in
 * test/fixtures/box were recorded by bench/gen-fixtures-box.mjs from
 * plotly.js-dist-min 4.3.1 in Chromium (700x450 figures): full trace
 * attributes, calcdata statistics, cd[0].t, trace._extremes, axis transforms,
 * the DOM (path.box / path.mean `d`, point transforms and styles) and
 * Plotly.Fx.hover results (gd._hoverdata and the label texts / colours).
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  SORT_LIMIT,
  PseudoRandom,
  boxArrayAttrs,
  boxAxisType,
  boxCommonLabel,
  boxCrossTraceDefaults,
  boxEventData,
  boxGeometry,
  boxHover,
  boxHoverLabelText,
  boxHovertemplate,
  boxMeanGeometry,
  boxMeanPathD,
  boxPathD,
  boxPointPositions,
  boxRotateLabels,
  boxStyle,
  calcBox,
  calcBoxes,
  concatExtremes,
  crossTraceCalcBoxes,
  distinctVals,
  findBin,
  interp,
  minDtick,
  pointTransform,
  stableArgsort,
  supplyBoxDefaults,
  supplyBoxLayoutDefaults,
  type BoxCalc,
  type BoxCalcAxis,
  type BoxHoverContext,
  type BoxTrace,
  type Extremes,
} from '../src/layout/box';
import { getAutoRange } from '../src/layout/autorange';
import { applyHovertemplate, traceMeta } from '../src/layout/hovertemplate';
import { CategoryList } from '../src/layout/category';
import { dateTime2ms } from '../src/layout/dates';
import { cleanNumber, setAxisCategories, supplyLayoutDefaults, type FullAxis } from '../src/layout/defaults';
import { DEFAULT_LINE_RGBA, combine, contrast, parseColor, toCss } from '../src/util/color';

type Obj = Record<string, any>;

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures/box');
const NAMES: string[] = JSON.parse(readFileSync(join(FIXTURES, 'index.json'), 'utf8'));
const load = (name: string): Obj => JSON.parse(readFileSync(join(FIXTURES, name), 'utf8'));

/** the generator's markers for values JSON can't hold */
function dec(v: any): any {
  if (v === '__NaN__') return NaN;
  if (v === '__undefined__') return undefined;
  if (v === '__Infinity__') return Infinity;
  if (v === '__-Infinity__') return -Infinity;
  if (Array.isArray(v)) return v.map(dec);
  if (v && typeof v === 'object') {
    if (v.__typed) return (globalThis as any)[v.__typed].from(v.data.map(dec));
    if (v.__spec) {
      // the typed-array spec Plotly's JSON form uses: { dtype, bdata (base64) }
      const ta = (globalThis as any)[v.__spec].from(v.data);
      const dtypes: Obj = { Float64Array: 'f8', Float32Array: 'f4', Int32Array: 'i4' };
      return { dtype: dtypes[v.__spec], bdata: Buffer.from(ta.buffer).toString('base64') };
    }
    const o: Obj = {};
    for (const k of Object.keys(v)) o[k] = dec(v[k]);
    return o;
  }
  return v;
}

/** plain data with -0 as 0 and typed arrays as arrays (JSON can't tell -0 apart) */
function plain(v: any): any {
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

const same = (a: unknown, b: unknown) => a === b || (typeof a === 'number' && typeof b === 'number' && a !== a && b !== b);
/** exact equality with NaN equal to NaN and 0 equal to -0 */
const eq = (actual: unknown, expected: unknown, msg: string) => expect(same(actual, expected) ? expected : actual, msg).toBe(expected);

/**
 * Color.combine's formatRgb: Plotly snaps each channel to six decimals of an
 * 8-bit step before rounding (212.49999999999997 → 213); util/color toCss
 * rounds the raw value.
 */
const snappedCss = (c: number[]) => {
  const ch = (v: number) => Math.round((Math.round(Math.max(0, Math.min(1, v)) * 255e6) / 255e6) * 255);
  return `rgb(${ch(c[0])}, ${ch(c[1])}, ${ch(c[2])})`;
};

interface Figure {
  fx: Obj;
  layoutIn: Obj;
  data: Obj[];
  xa: FullAxis;
  ya: FullAxis;
  traces: BoxTrace[];
  calcs: (BoxCalc | null)[];
  numBoxes: number;
  boxLayout: ReturnType<typeof supplyBoxLayoutDefaults>;
  ctx: BoxHoverContext;
}

/** Axes with Plotly's final transforms, then defaults, calc and cross-trace calc like Plotly's pipeline. */
function build(name: string): Figure {
  const fx = load(name);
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
    (ax as Obj).dtick = f.dtick;
    (ax as Obj).tick0 = f.tick0;
    ax._tickround = dec(f._tickround);
    setAxisCategories(ax, new CategoryList());
  }
  let colorCnt = 0;
  const traces = data.map((t, i) => {
    const tr = supplyBoxDefaults(t, { index: i, defaultColor: full.colorway[colorCnt % full.colorway.length], dataLength: data.length });
    if (t.visible !== false) colorCnt++;
    return tr;
  });
  const boxLayout = supplyBoxLayoutDefaults(layoutIn, traces);
  const alignmentOpts = boxCrossTraceDefaults(traces, boxLayout);
  // calc-time ranges: a first draw sees Plotly's default range (x [-1, 6], y [-1, 4]); the log
  // clip of nonpositive positions (dPos, path, extremes) depends on it
  const finalRange = { x: axes.x.range, y: axes.y.range };
  axes.x.range = [-1, 6];
  axes.y.range = [-1, 4];
  const { calcs, numBoxes } = calcBoxes(traces, axes.x as BoxCalcAxis, axes.y as BoxCalcAxis);
  // crossTraceCalc sees the calc-time scale: on a first draw that of the default, unreversed
  // range (x positive, y negative), whatever the final autorange direction
  axes.x._m = Math.abs(fl.xaxis._m);
  axes.y._m = -Math.abs(fl.yaxis._m);
  crossTraceCalcBoxes(traces, calcs, { ...boxLayout!, _numBoxes: numBoxes, _alignmentOpts: alignmentOpts }, axes.x, axes.y);
  axes.x._m = fl.xaxis._m;
  axes.y._m = fl.yaxis._m;
  axes.x.range = finalRange.x;
  axes.y.range = finalRange.y;
  const ctx: BoxHoverContext = { xa: axes.x, ya: axes.y, hoverdistance: fl.hoverdistance, boxmode: boxLayout!.boxmode };
  return { fx, layoutIn, data, xa: axes.x, ya: axes.y, traces, calcs, numBoxes, boxLayout, ctx };
}

const FULL_COMPARED = [
  'type', 'visible', 'name', 'orientation', 'boxpoints', 'jitter', 'pointpos', 'boxmean', 'notched', 'notchwidth', 'whiskerwidth',
  'showwhiskers', 'width', 'quartilemethod', 'sizemode', 'sdmultiple', 'fillcolor', 'hoveron', 'hoverinfo', 'x0', 'y0', 'dx', 'dy',
  '_length', 'alignmentgroup', 'offsetgroup', '_offsetIndex', 'opacity', 'zorder', 'xaxis', 'yaxis', 'index',
];
/** attributes Plotly only coerces in some cases: absent in Plotly ⇒ absent here */
const CONDITIONAL = ['jitter', 'pointpos', 'boxmean', 'notchwidth', 'sdmultiple', 'x0', 'y0', 'dx', 'dy', 'alignmentgroup', 'offsetgroup', '_offsetIndex'];
const STATS = ['pos', 'q1', 'med', 'q3', 'min', 'max', 'mean', 'sd', 'lf', 'uf', 'lo', 'uo', 'ln', 'un'] as const;

describe('box: real Plotly 4.3.1 fixtures', () => {
  it('has at least 20 recorded figures', () => {
    expect(NAMES.length).toBeGreaterThanOrEqual(20);
  });

  for (const name of NAMES) {
    describe(name.replace(/\.json$/, ''), () => {
      const fig = build(name);
      const { fx, traces, calcs, xa, ya } = fig;
      const fl = fx.fullLayout;

      it('trace defaults', () => {
        for (const ft of fx.traces) {
          const mine = traces[ft.index] as Obj;
          const full = dec(ft.full);
          for (const k of FULL_COMPARED) {
            if (k in full && Array.isArray(full[k])) expect(mine[k], `trace ${ft.index} ${k}`).toEqual(full[k]);
            else if (k in full) eq(mine[k], full[k], `trace ${ft.index} ${k}`);
            else if (full.visible === true && CONDITIONAL.includes(k)) eq(mine[k], undefined, `trace ${ft.index} ${k} (not coerced)`);
          }
          eq(!!mine._hasPreCompStats, !!full._hasPreCompStats, `trace ${ft.index} _hasPreCompStats`);
          for (const k of ['xhoverformat', 'yhoverformat']) eq(mine[k] || '', full[k] || '', `trace ${ft.index} ${k}`);
          expect(mine.hovertemplate || '', `trace ${ft.index} hovertemplate`).toEqual(full.hovertemplate || '');
          if (full.visible === true) {
            expect(mine.line, `trace ${ft.index} line`).toEqual(full.line);
            eq('marker' in mine, ft.full.hasMarker, `trace ${ft.index} has marker`);
            if (ft.full.hasMarker) expect(mine.marker, `trace ${ft.index} marker`).toEqual(full.marker);
          }
        }
      });

      it('layout defaults and axis types', () => {
        expect(fig.boxLayout).toEqual({ boxmode: fl.boxmode, boxgap: fl.boxgap, boxgroupgap: fl.boxgroupgap });
        eq(boxAxisType('x', traces, fig.layoutIn), fl.xaxis.type, 'x axis type');
        eq(boxAxisType('y', traces, fig.layoutIn), fl.yaxis.type, 'y axis type');
      });

      it('calc: statistics, points, t, categories', () => {
        eq(fig.numBoxes, fl._numBoxes, '_numBoxes');
        for (const ft of fx.traces) {
          const c = calcs[ft.index]!;
          const items = ft.items;
          eq(c.cd.length, items.length, `trace ${ft.index} boxes`);
          if (!items.length) {
            expect(c.t, `trace ${ft.index} empty`).toBeNull();
            continue;
          }
          for (let k = 0; k < items.length; k++) {
            const want = dec(items[k]);
            const got = c.cd[k] as Obj;
            // Plotly's undefined (an empty half in exclusive / inclusive quartiles) is NaN here;
            // lo / uo are absent on an invalid precomputed box in both
            for (const s of STATS) eq(got[s], want[s] === undefined && s !== 'lo' && s !== 'uo' ? NaN : want[s], `trace ${ft.index} box ${k} ${s}`);
            eq(got.N, want.N, `trace ${ft.index} box ${k} N`);
            const pts = want.pts2 as Obj[];
            eq(got.pts.v.length, pts.length, `trace ${ft.index} box ${k} pts2 length`);
            for (let j = 0; j < pts.length; j++) {
              eq(got.pts.v[j], pts[j].v, `trace ${ft.index} box ${k} pt ${j} v`);
              const i = got.pts.j ? [got.pts.i[j], got.pts.j[j]] : got.pts.i[j];
              expect(i, `trace ${ft.index} box ${k} pt ${j} i`).toEqual(pts[j].i);
            }
          }
          const t = dec(ft.t);
          for (const k of ['num', 'dPos', 'bPos', 'bdPos', 'wHover', 'wdPos', 'posLetter', 'valLetter']) eq((c.t as Obj)[k], t[k], `trace ${ft.index} t.${k}`);
          expect(c.t!.labels, `trace ${ft.index} labels`).toEqual(t.labels);
        }
        for (const [letter, ax] of [['x', xa], ['y', ya]] as const) {
          if (ax.type === 'category') expect(ax._categories, `${letter} categories`).toEqual(fl[`${letter}axis`]._categories);
          eq((ax as Obj)._minDtick, dec(fl[`${letter}axis`]._minDtick), `${letter} _minDtick`);
          if ((ax as Obj)._minDtick) eq((ax as Obj)._forceTick0, dec(fl[`${letter}axis`]._forceTick0), `${letter} _forceTick0`);
        }
      });

      it('autorange extremes and ranges', () => {
        const perAxis: Record<'x' | 'y', (Extremes | null)[]> = { x: [], y: [] };
        for (const ft of fx.traces) {
          const c = calcs[ft.index]!;
          const want = ft.extremes as Record<string, Extremes>;
          if (!c.t) {
            // no boxes: the value axis still has extremes when Plotly set them (calc ran)
            const vl = traces[ft.index].orientation === 'h' ? 'x' : 'y';
            expect(plain(c.valExtremes), `trace ${ft.index} empty-trace value-axis extremes`).toEqual(want[vl] ?? null);
            continue;
          }
          const valLetter = c.t.valLetter;
          const posLetter = c.t.posLetter;
          expect(plain(c.valExtremes), `trace ${ft.index} value-axis extremes`).toEqual(want[valLetter]);
          expect(plain(c.posExtremes), `trace ${ft.index} position-axis extremes`).toEqual(want[posLetter]);
        }
        for (const t of traces.keys()) {
          const c = calcs[t];
          if (c && !c.t && c.valExtremes) perAxis[traces[t].orientation === 'h' ? 'x' : 'y'].push(c.valExtremes);
          if (!c || !c.t) continue;
          perAxis[c.t.valLetter].push(c.valExtremes);
          perAxis[c.t.posLetter].push(c.posExtremes);
        }
        for (const letter of ['x', 'y'] as const) {
          const axIn = fig.layoutIn[`${letter}axis`] || {};
          if (axIn.range !== undefined || !perAxis[letter].length) continue;
          const ax = letter === 'x' ? xa : ya;
          const e = concatExtremes(perAxis[letter]);
          const range = getAutoRange(e.min, e.max, { length: ax._length, reversed: axIn.autorange === 'reversed', type: ax.type });
          const want = fl[`${letter}axis`].range;
          if (ax.type === 'date') {
            expect(Math.abs(range![0] - dateTime2ms(want[0]))).toBeLessThan(1);
            expect(Math.abs(range![1] - dateTime2ms(want[1]))).toBeLessThan(1);
          } else {
            // no finite extremes at all (a clipped position on a log axis): Plotly keeps the default range
            expect(range ?? (letter === 'x' ? [-1, 6] : [-1, 4]), `${letter} range`).toEqual(want);
          }
        }
      });

      it('plot: path.box / path.mean d, point transforms and styles', () => {
        for (const ft of fx.traces) {
          const dom = ft.dom;
          const c = calcs[ft.index]!;
          const trace = traces[ft.index];
          if (!dom || !c.t) continue;
          const isH = trace.orientation === 'h';
          const pa = isH ? ya : xa;
          const va = isH ? xa : ya;
          expect(c.cd.map((d) => boxPathD(boxGeometry(d, c.t!, trace, pa, va))), `trace ${ft.index} path.box`).toEqual(dom.box);
          const means = c.cd.map((d) => boxMeanGeometry(d, c.t!, trace, pa, va)).filter((g) => g !== null);
          expect(means.map((g) => boxMeanPathD(g!)), `trace ${ft.index} path.mean`).toEqual(dom.mean);
          const pos = boxPointPositions(c, trace);
          const want = ft.items as Obj[];
          const transforms: (string | null)[][] = [];
          // without boxpoints pts2 still lists the outliers, but nothing positions or draws them
          for (let k = 0; k < (trace.boxpoints ? c.cd.length : 0); k++) {
            const pts2 = dec(want[k].pts2) as Obj[];
            const row: (string | null)[] = [];
            for (let j = 0; j < c.cd[k].pts.v.length; j++) {
              const p = pos.pos[k][j];
              const v = c.cd[k].pts.v[j];
              eq(isH ? v : p, pts2[j].x, `trace ${ft.index} box ${k} pt ${j} x`);
              eq(isH ? p : v, pts2[j].y, `trace ${ft.index} box ${k} pt ${j} y`);
              eq(!!pos.so[k][j], pts2[j].so, `trace ${ft.index} box ${k} pt ${j} so`);
              const tr = isH ? pointTransform(v, p, xa, ya) : pointTransform(p, v, xa, ya);
              // Plotly leaves untranslatable points without a transform attribute
              row.push(tr);
            }
            transforms.push(row);
          }
          if (trace.boxpoints) expect(transforms, `trace ${ft.index} point transforms`).toEqual(dom.points);
          else expect(dom.points, `trace ${ft.index} no points`).toEqual([]);

          const st = boxStyle(trace);
          const rgb = (c: string) => {
            const p = parseColor(c)!;
            return toCss([p[0], p[1], p[2], 1]);
          };
          eq(st.opacity, Number(dom.opacity), `trace ${ft.index} opacity`);
          if (dom.boxStyle) {
            eq(rgb(st.box.fill), dom.boxStyle.fill, `trace ${ft.index} box fill`);
            eq(rgb(st.box.stroke), dom.boxStyle.stroke, `trace ${ft.index} box stroke`);
            eq(`${st.box.strokeWidth}px`, dom.boxStyle.strokeWidth, `trace ${ft.index} box stroke-width`);
          }
          if (dom.meanStyle) {
            eq(rgb(st.mean!.stroke), dom.meanStyle.stroke, `trace ${ft.index} mean stroke`);
            // the browser normalizes Plotly's '4px,2px' to '4px, 2px'
            eq(st.mean!.dash, dom.meanStyle.dash.replace(/\s/g, ''), `trace ${ft.index} mean dash`);
          }
          // (non-circle symbols belong to the shared marker drawing: only circles are checked)
          const circle = ft.full.marker?.symbol === undefined || ft.full.marker.symbol === 'circle';
          if (dom.pointStyle && circle) {
            const r = st.point!.radius;
            // circle path of radius mrc (Drawing.symbolFuncs circle)
            eq(`M${r},0A${r},${r} 0 1,1 0,-${r}A${r},${r} 0 0,1 ${r},0Z`, dom.pointStyle.d, `trace ${ft.index} point path`);
            eq(rgb(st.point!.fill), dom.pointStyle.fill, `trace ${ft.index} point fill`);
            eq(`${st.point!.strokeWidth}px`, dom.pointStyle.strokeWidth, `trace ${ft.index} point stroke-width`);
            eq(st.point!.opacity, Number(dom.pointStyle.opacity), `trace ${ft.index} point opacity`);
          }
          if (dom.soPointStyle && circle) {
            eq(rgb(st.outlier!.fill), dom.soPointStyle.fill, `trace ${ft.index} outlier fill`);
            eq(rgb(st.outlier!.stroke), dom.soPointStyle.stroke, `trace ${ft.index} outlier stroke`);
            eq(`${st.outlier!.strokeWidth}px`, dom.soPointStyle.strokeWidth, `trace ${ft.index} outlier stroke-width`);
          }
          expect(boxArrayAttrs(trace), `trace ${ft.index} _arrayAttrs`).toEqual(ft.arrayAttrs);
        }
      });

      if (fx.hovers.length) {
        it('hover: event data, label texts and colours', () => {
          const entries = traces.map((trace, i) => ({ trace, calc: calcs[i] }));
          const bg = combine(parseColor(fl.plot_bgcolor)!, parseColor(fl.paper_bgcolor));
          for (const h of fx.hovers) {
            const where = `${JSON.stringify(h.target)} @ ${h.xpx},${h.ypx}`;
            const hd = boxHover(entries, h.xpx, h.ypx, h.hovermode, h.target.programmatic ? { ...fig.ctx, programmatic: true } : fig.ctx);
            const events = hd.map((d) => boxEventData(d, fig.ctx, fl.gdOffset));
            expect(plain(events), `${where} hoverdata`).toEqual(dec(h.hoverdata));
            // unified hover draws one label of its own (not ported here): only the points are compared
            if (/unified/.test(h.hovermode)) continue;
            const common = boxCommonLabel(hd, h.hovermode, fl.hoverdistance);
            const labels = hd
              .map((d, k) => {
                const plainLabel = boxHoverLabelText(d, h.hovermode, common);
                const tmpl = boxHovertemplate(d);
                if (!tmpl) return { d, ...plainLabel };
                // getHoverLabelText: the template replaces the text built above
                const r = applyHovertemplate({
                  hovertemplate: tmpl,
                  // the plotly_hover point: event data plus data / fullData / axes, then trace._meta
                  eventData: { ...events[k], data: d.trace._input, fullData: d.trace, xaxis: fig.xa, yaxis: fig.ya },
                  meta: traceMeta(d.trace.meta, fig.layoutIn.meta),
                  labels: { xLabel: d.xLabel, yLabel: d.yLabel, xVal: d.xVal, yVal: d.yVal },
                  fallback: d.trace.hovertemplatefallback,
                  name: d.name,
                  hovermode: h.hovermode,
                  commonLabel: common,
                })!;
                return { d, text: r.text, name: r.name === r.text ? '' : r.name };
              })
              // createHoverText removes labels with no text and no name
              .filter((l) => l.text !== '' || l.name !== '');
            expect(
              labels.map((l) => ({ nums: l.text, name: l.name || null })),
              `${where} label texts`,
            ).toEqual(h.labels.map((l: Obj) => ({ nums: l.nums, name: l.name })));
            labels.forEach((l, k) => {
              const c = parseColor(l.d.color);
              const fill = combine(c && c[3] > 0 ? c : DEFAULT_LINE_RGBA, bg);
              eq(snappedCss(fill), h.labels[k].fill, `${where} label ${k} fill`);
              // Plotly computes the contrast colour from the formatted (8-bit) fill string
              eq(contrast(parseColor(snappedCss(fill))!), h.labels[k].stroke, `${where} label ${k} stroke`);
            });
            if (h.hovermode === 'closest' && hd.length > 1) {
              eq(boxRotateLabels(entries, hd, h.hovermode), traces.some((t) => t.orientation === 'h'), `${where} rotateLabels`);
            }
          }
        });
      }
    });
  }
});

describe('box: defaults-only Plotly fixtures (2-D precomputed-stats x and y)', () => {
  const cases: Obj[] = JSON.parse(readFileSync(join(FIXTURES, 'defaults-only.json'), 'utf8'));
  cases.forEach((c, k) => {
    it(`case ${k}: orientation and _length`, () => {
      const t = supplyBoxDefaults(dec(c.input), { index: 0, defaultColor: '#1f77b4', dataLength: 1 }) as Obj;
      const want = dec(c.full);
      eq(t.visible, want.visible, 'visible');
      eq(t.orientation, want.orientation, 'orientation');
      eq(t._length, want._length, '_length');
    });
  });
});

describe('box: axis-type-only Plotly fixtures (multicategory, typed rows, invalid types)', () => {
  const cases: Obj[] = JSON.parse(readFileSync(join(FIXTURES, 'axis-types-only.json'), 'utf8'));
  cases.forEach((c, k) => {
    it(`case ${k}: boxAxisType`, () => {
      const data: Obj[] = dec(c.input.data);
      const layout: Obj = dec(c.input.layout);
      const traces = data.map((t, i) => supplyBoxDefaults(t, { index: i, defaultColor: '#1f77b4', dataLength: data.length }));
      eq(boxAxisType('x', traces, layout), c.types.x, 'x axis type');
      eq(boxAxisType('y', traces, layout), c.types.y, 'y axis type');
    });
  });
});

// ---------------------------------------------------------------------------
// building blocks
// ---------------------------------------------------------------------------

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** a linear axis for calc (set_convert: d2c = cleanNumber, c2l = identity) */
const linearCalcAxis: BoxCalcAxis = { type: 'linear', d2c: cleanNumber, c2l: (v) => v };
const categoryCalcAxis = (): BoxCalcAxis => {
  const list = new CategoryList();
  return { type: 'category', d2c: (v) => list.add(v), c2l: (v) => v };
};

/** Plotly's statistics on a sorted copy (calc.js formulas, naive sums) */
function reference(values: ArrayLike<number>, method: 'linear' | 'exclusive' | 'inclusive' = 'linear') {
  const s = Float64Array.from(values).sort();
  const N = s.length;
  let sum = 0;
  for (let i = 0; i < N; i++) sum += s[i];
  const mean = sum / N;
  let s2 = 0;
  for (let i = 0; i < N; i++) s2 += Math.pow(s[i] - mean, 2);
  const med = interp(s, 0.5);
  let q1: number;
  let q3: number;
  if (N % 2 && method !== 'linear') {
    const lower = method === 'exclusive' ? s.slice(0, N / 2) : s.slice(0, N / 2 + 1);
    const upper = method === 'exclusive' ? s.slice(N / 2 + 1) : s.slice(N / 2);
    q1 = interp(lower, 0.5);
    q3 = interp(upper, 0.5);
  } else {
    q1 = interp(s, 0.25);
    q3 = interp(s, 0.75);
  }
  const lf = Math.min(q1, s[Math.min(findBin(2.5 * q1 - 1.5 * q3, s, true) + 1, N - 1)]);
  const uf = Math.max(q3, s[Math.max(findBin(2.5 * q3 - 1.5 * q1, s), 0)]);
  const mci = (1.57 * (q3 - q1)) / Math.sqrt(N);
  return { min: s[0], max: s[N - 1], mean, sd: Math.sqrt(s2 / N), med, q1, q3, lf, uf, ln: med - mci, un: med + mci, sorted: s };
}

describe('box: Lib helpers', () => {
  it('PseudoRandom repeats Plotly’s sequence from the fixed seed and skips close values', () => {
    const r = new PseudoRandom();
    const seq = Array.from({ length: 200 }, () => r.next());
    // the LCG itself
    let seed = 2000000000;
    const lcg: number[] = [];
    while (lcg.length < 200) {
      const last = seed;
      seed = (69069 * seed + 1) % 4294967296;
      if (Math.abs(seed - last) >= 429496729) lcg.push(seed / 4294967296);
    }
    expect(seq).toEqual(lcg);
    r.reset();
    expect(r.next()).toBe(seq[0]);
  });

  it('findBin matches a linear scan, including edges and linelow', () => {
    const bins = [0, 1, 2.5, 4, 10];
    const scan = (v: number, linelow: boolean) => {
      const n = bins.length;
      const binSize = (bins[n - 1] - bins[0]) / (n - 1);
      const w = v + binSize * 1e-9 * (linelow ? -1 : 1);
      let k = -1;
      for (let i = 0; i < n; i++) if (linelow ? bins[i] < w : bins[i] <= w) k = i;
      return k;
    };
    for (const v of [-1, 0, 0.5, 1, 2.5, 3, 4, 9.99, 10, 11]) {
      expect(findBin(v, bins), `${v}`).toBe(scan(v, false));
      expect(findBin(v, bins, true), `${v} linelow`).toBe(scan(v, true));
    }
  });

  it('distinctVals lumps rounding errors, skips NaN and finds the smallest gap', () => {
    expect(distinctVals([3, 1, 2, 2, NaN, 1 + 1e-12])).toEqual({ vals: [1, 2, 3], minDiff: 1 });
    expect(distinctVals([5])).toEqual({ vals: [5], minDiff: 1 });
    expect(distinctVals([])).toEqual({ vals: [], minDiff: 1 });
    // many distinct values take the sorting path
    const many = Array.from({ length: 20000 }, (_, i) => (i * 7919) % 20000);
    const dv = distinctVals(many);
    expect(dv.vals.length).toBe(20000);
    expect(dv.minDiff).toBe(1);
  });

  it('interp is Lib.interp (clipped ends, empty → NaN)', () => {
    expect(interp([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(interp([1, 2, 3, 4], 0.25)).toBe(1.5);
    expect(interp([1, 2, 3, 4], 0)).toBe(1);
    expect(interp([1, 2, 3, 4], 1)).toBe(4);
    expect(interp([7], 0.75)).toBe(7);
    expect(interp([], 0.5)).toBeNaN();
  });

  it('stableArgsort orders like a stable sort by value (ties, ±0, small and radix paths)', () => {
    const rnd = mulberry32(7);
    for (const n of [0, 1, 5, 100, 2048, 2049, 50000]) {
      const v = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        const r = rnd();
        v[i] = r < 0.1 ? 0 : r < 0.2 ? -0 : r < 0.5 ? Math.round((r - 0.5) * 40) : (r - 0.6) * 1e6;
      }
      const want = Array.from({ length: n }, (_, i) => i).sort((a, b) => v[a] - v[b] || a - b);
      expect(Array.from(stableArgsort(v)), `n=${n}`).toEqual(want);
    }
  });

  it('minDtick keeps a common step and its tick0 (axes.js minDtick)', () => {
    const ax: { type: string; _minDtick?: number; _forceTick0?: number } = { type: 'linear' };
    minDtick(ax, 2, 1, true);
    expect([ax._minDtick, ax._forceTick0]).toEqual([2, 1]);
    minDtick(ax, 1, 0, true); // 2 is a multiple of 1 and 1 shifts to 0
    expect([ax._minDtick, ax._forceTick0]).toEqual([1, 0]);
    minDtick(ax, 3, 0, true); // 3 is a multiple of 1: keep 1
    expect(ax._minDtick).toBe(1);
    minDtick(ax, 0.5, 0.25, true); // incompatible
    expect(ax._minDtick).toBe(0);
    const cat: { type: string; _minDtick?: number } = { type: 'category' };
    minDtick(cat, 1, 0, true);
    expect(cat._minDtick).toBe(0);
  });
});

describe('box: statistics', () => {
  const trace = (over: Obj): BoxTrace => supplyBoxDefaults({ type: 'box', ...over }, { index: 0, defaultColor: '#1f77b4', dataLength: 1 });

  it('the selection path (more than SORT_LIMIT values) gives the sorted path’s order statistics', () => {
    const rnd = mulberry32(42);
    for (const method of ['linear', 'exclusive', 'inclusive'] as const) {
      for (const n of [SORT_LIMIT + 1, SORT_LIMIT + 2]) {
        const y = new Float64Array(n);
        for (let i = 0; i < n; i++) y[i] = Math.round((rnd() - 0.5) * 2e4) / 7 + (i % 97 === 0 ? 5e3 : 0);
        const c = calcBox(trace({ y, quartilemethod: method, notched: true, boxmean: 'sd' }), linearCalcAxis, linearCalcAxis, { num: 0 });
        const d = c.cd[0];
        const ref = reference(y, method);
        for (const k of ['min', 'max', 'med', 'q1', 'q3', 'lf', 'uf', 'ln', 'un'] as const) expect(d[k], `${method} n=${n} ${k}`).toBe(ref[k]);
        expect(Math.abs(d.mean - ref.mean)).toBeLessThanOrEqual(1e-12 * Math.abs(ref.mean) + 1e-12);
        expect(Math.abs(d.sd - ref.sd)).toBeLessThanOrEqual(1e-12 * ref.sd);
        // outliers: every value beyond the fences, ascending, ties in input order
        const want: [number, number][] = [];
        for (let i = 0; i < n; i++) if (y[i] < ref.lf || y[i] > ref.uf) want.push([y[i], i]);
        want.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
        expect(Array.from(d.pts.v)).toEqual(want.map((w) => w[0]));
        expect(Array.from(d.pts.i)).toEqual(want.map((w) => w[1]));
      }
    }
  });

  it('bins values by position, skips non-numeric values and positions outside every bin', () => {
    const c = calcBox(
      trace({ x: [0, 0, 1, 1, 1, 'a', 2], y: [1, 2, 3, null, 5, 6, 'x'] }),
      linearCalcAxis,
      linearCalcAxis,
      { num: 0 },
    );
    expect(c.cd.map((d) => [d.pos, d.N])).toEqual([
      [0, 2],
      [1, 2],
    ]);
    expect(c.t!.dPos).toBe(0.5);
  });

  it('name positions on a category axis and the box number otherwise', () => {
    const cat = categoryCalcAxis();
    const a = calcBox(trace({ y: [1, 2, 3], name: 'first' }), cat, linearCalcAxis, { num: 0 });
    const b = calcBox(trace({ y: [1, 2, 3], name: 'second' }), cat, linearCalcAxis, { num: 1 });
    expect([a.cd[0].pos, b.cd[0].pos]).toEqual([0, 1]);
    const lin = calcBox(trace({ y: [1, 2, 3], name: 'not a number' }), linearCalcAxis, linearCalcAxis, { num: 3 });
    expect(lin.cd[0].pos).toBe(3);
    const num = calcBox(trace({ y: [1, 2, 3], name: '2.5' }), linearCalcAxis, linearCalcAxis, { num: 3 });
    expect(num.cd[0].pos).toBe(2.5);
  });

  it('sd is NaN unless sdmultiple was coerced (Plotly multiplies by the undefined attribute)', () => {
    const plainBox = calcBox(trace({ y: [1, 2, 3, 4] }), linearCalcAxis, linearCalcAxis, { num: 0 });
    expect(plainBox.cd[0].sd).toBeNaN();
    const sd = calcBox(trace({ y: [1, 2, 3, 4], boxmean: 'sd', sdmultiple: 2 }), linearCalcAxis, linearCalcAxis, { num: 0 });
    expect(sd.cd[0].sd).toBe(2 * Math.sqrt(1.25));
    expect(sd.t!.labels.mean).toBe('mean ± 2σ:');
  });

  it('boxHovertemplate: per-box ht picked by the point index (fx/calc.js quirk); none for box stats', () => {
    const tr = trace({ x: ['a', 'a', 'b', 'b', 'b'], y: [1, 2, 3, 4, 5], boxpoints: 'all', hovertemplate: ['t0', 't1', 't2', 't3', 't4'] });
    const c = calcBox(tr, categoryCalcAxis(), linearCalcAxis, { num: 0 });
    const pt = (index: number, hovertemplate: unknown) => ({ trace: tr, calc: c, index, hovertemplate }) as unknown as Parameters<typeof boxHovertemplate>[0];
    expect(boxHovertemplate(pt(0, tr.hovertemplate))).toBe('t0');
    expect(boxHovertemplate(pt(1, tr.hovertemplate))).toBe('t1');
    // index ≥ number of boxes: no ht, so the whole array (Plotly then fails to apply it)
    expect(boxHovertemplate(pt(3, tr.hovertemplate))).toBe(tr.hovertemplate);
    expect(boxHovertemplate(pt(0, false))).toBe(false);
  });

  it('mean / sd copy aggNums’ overflow restart, on the selection path too', () => {
    const naive = (a: Float64Array) => {
      // lib/stats.js aggNums: a sum that is no longer numeric restarts at the next raw value
      const N = a.length;
      let s = 0;
      for (let k = 0; k < N; k++) s = Number.isFinite(s) ? s + a[k] : a[k];
      const mean = s / N;
      let v = 0;
      for (let k = 0; k < N; k++) v = Number.isFinite(v) ? v + Math.pow(a[k] - mean, 2) : a[k];
      return { mean, sd: Math.sqrt(v / N) };
    };
    const n = SORT_LIMIT + 3;
    const y = new Float64Array(n);
    const rnd = mulberry32(5);
    for (let i = 0; i < n; i++) y[i] = (rnd() - 0.5) * 1e303;
    y[7] = 1.7e308;
    y[11] = -1.7e308;
    const c = calcBox(trace({ y, boxmean: 'sd' }), linearCalcAxis, linearCalcAxis, { num: 0 });
    const ref = naive(Float64Array.from(y).sort());
    expect(c.cd[0].mean).toBe(ref.mean);
    expect(c.cd[0].sd).toBe(ref.sd);
  });

  it('a 2-D precomputed-stats row of strings is read as characters by autoType', () => {
    const t = trace({ x: [[1, 2], 'z'], y: [['p', 'q'], ['r', 's']], q1: [1, 2], median: [2, 3], q3: [3, 4] });
    expect([t.orientation, t._length]).toEqual(['v', 1]);
  });

  it('10M values: selection statistics stay exact and fast', () => {
    const n = 10_000_000;
    const rnd = mulberry32(2024);
    const y = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const u = 1 - rnd();
      const v = rnd();
      y[i] = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    }
    const tr = trace({ y });
    const t0 = performance.now();
    const c = calcBox(tr, linearCalcAxis, linearCalcAxis, { num: 0 });
    const tCalc = performance.now() - t0;

    const t1 = performance.now();
    const ref = reference(y);
    const tSort = performance.now() - t1;

    const d = c.cd[0];
    for (const k of ['min', 'max', 'med', 'q1', 'q3', 'lf', 'uf', 'ln', 'un'] as const) expect(d[k], k).toBe(ref[k]);
    expect(Math.abs(d.mean - ref.mean)).toBeLessThanOrEqual(1e-12);
    // outliers come out in value order
    let outliers = 0;
    for (let i = 0; i < n; i++) if (y[i] < ref.lf || y[i] > ref.uf) outliers++;
    expect(d.pts.v.length).toBe(outliers);
    for (let j = 1; j < d.pts.v.length; j++) expect(d.pts.v[j] >= d.pts.v[j - 1]).toBe(true);

    // ten boxes by position (findBin per value)
    const x = new Float64Array(n);
    for (let i = 0; i < n; i++) x[i] = i % 10;
    const t2 = performance.now();
    const c10 = calcBox(trace({ x, y }), linearCalcAxis, linearCalcAxis, { num: 0 });
    const tCalc10 = performance.now() - t2;
    expect(c10.cd.length).toBe(10);
    expect(c10.cd.reduce((s, b) => s + b.N, 0)).toBe(n);

    console.log(
      `[box perf] 10M values, 1 box: calc ${tCalc.toFixed(0)} ms (a full sort + Plotly's formulas: ${tSort.toFixed(0)} ms); ` +
        `10 boxes by position: ${tCalc10.toFixed(0)} ms`,
    );
    // generous bound: selection must stay well under a full sort's cost on any machine
    expect(tCalc).toBeLessThan(Math.max(4000, 2 * tSort));
  }, 120_000);
});

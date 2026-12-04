/**
 * Multi-axis cartesian layout (src/layout/subplots.ts) against real
 * plotly.js 4.3.1. The fixtures in test/fixtures/subplots were recorded from
 * gd._fullLayout after Plotly.newPlot (bench/gen-fixtures-subplots.mjs): the
 * subplot lists, every axis' defaults and positions, match / constraint
 * groups, the grid, ranges after autorange + constraints, line positions,
 * shifts and the axis-line paths of every subplot. Each trace's _extremes and
 * each axis' measured depth (_fullDepth) are fed back as inputs, since those
 * come from calc and from measuring tick labels.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CategoryList } from '../src/layout/category';
import { dateTime2ms, libDateTime2ms } from '../src/layout/dates';
import { parseColor } from '../src/util/color';
import {
  allAxes,
  categorySeed,
  cleanId,
  computeAxisShifts,
  computeLinePositions,
  crispRound,
  doAutoRangeAndConstraints,
  getAxis,
  id2name,
  idSort,
  layoutSubplots,
  redrawLayoutIn,
  listAxes,
  name2id,
  setScaleAll,
  subplotDrawOrder,
  subplotRects,
  subplotSort,
  supplySubplotDefaults,
  type SubplotAxis,
  type SubplotLayout,
  type TraceExtremes,
} from '../src/layout/subplots';

type Obj = Record<string, any>;

interface Fixture {
  name: string;
  description: string;
  plotlyVersion: string;
  /** Plotly redrew (automargin): its final state comes from a second pass on the written-back input */
  redraw?: boolean;
  /** the browser's timezone when the fixture was recorded */
  timezone?: string;
  measured: { width: number; height: number };
  input: { data: Obj[]; layout: Obj; config: Obj };
  plotly: {
    width: number;
    height: number;
    _size: SubplotLayout['_size'];
    margin: { l: number; r: number; t: number; b: number; pad: number };
    _subplots: { cartesian: string[]; xaxis: string[]; yaxis: string[] };
    _plots: Record<string, Obj>;
    axes: Record<string, Obj>;
    _axisMatchGroups: Obj[] | null;
    _axisConstraintGroups: Obj[] | null;
    grid: Obj | null;
    traces: { type: string; visible: boolean | string; xaxis?: string; yaxis?: string; _extremes: Obj }[];
  };
}

const DIR = fileURLToPath(new URL('./fixtures/subplots/', import.meta.url));
const FIXTURES: Fixture[] = readdirSync(DIR)
  .filter((f) => f.endsWith('.json'))
  .sort()
  .map((f) => JSON.parse(readFileSync(join(DIR, f), 'utf8')));

const uniq = <T>(a: readonly T[]) => a.filter((v, i) => a.indexOf(v) === i);

function expectClose(actual: unknown, expected: number, where: string, tol = 1e-9) {
  expect(typeof actual, `${where}: ${String(actual)} is not a number (Plotly ${expected})`).toBe('number');
  const a = actual as number;
  const ok = a === expected || Math.abs(a - expected) <= tol * Math.max(1, Math.abs(expected));
  expect(ok, `${where}: ${a} vs Plotly ${expected}`).toBe(true);
}

/** deep equality with numbers compared to a relative tolerance */
function expectDeepClose(actual: unknown, expected: unknown, where: string, tol = 1e-9) {
  if (typeof expected === 'number') return expectClose(actual, expected, where, tol);
  if (Array.isArray(expected)) {
    expect(Array.isArray(actual), `${where}: ${JSON.stringify(actual)} is not an array`).toBe(true);
    const a = actual as unknown[];
    expect(a.length, `${where}: ${JSON.stringify(actual)} vs Plotly ${JSON.stringify(expected)}`).toBe(expected.length);
    expected.forEach((e, i) => expectDeepClose(a[i], e, `${where}[${i}]`, tol));
    return;
  }
  if (expected && typeof expected === 'object') {
    expect(!!actual && typeof actual === 'object', `${where}: ${JSON.stringify(actual)} is not an object`).toBe(true);
    const a = actual as Obj;
    expect(Object.keys(a).sort(), `${where}: keys`).toEqual(Object.keys(expected).sort());
    for (const k of Object.keys(expected)) expectDeepClose(a[k], (expected as Obj)[k], `${where}.${k}`, tol);
    return;
  }
  expect(actual, where).toEqual(expected);
}

const PATH_TOKEN = /[A-Za-z]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/g;

/** SVG path strings: same commands, numbers within a tolerance */
function expectPath(actual: string | undefined, expected: string, where: string) {
  const msg = `${where}: ${actual} vs Plotly ${expected}`;
  expect(typeof actual, msg).toBe('string');
  const a = actual!.match(PATH_TOKEN) ?? [];
  const e = expected.match(PATH_TOKEN) ?? [];
  expect(a.length, msg).toBe(e.length);
  e.forEach((tok, i) => {
    if (/^[A-Za-z]$/.test(tok)) expect(a[i], msg).toBe(tok);
    else expectClose(+a[i], +tok, msg);
  });
}

function traceExtremes(fx: Fixture): (TraceExtremes | null)[] {
  // concatExtremes only reads traces that are visible: true (not legendonly)
  return fx.plotly.traces.map((t) => (t.visible === true ? (t._extremes as TraceExtremes) : null));
}

/**
 * The category lists Plotly's calc builds (trace order; matched axes share
 * one list, seeded with categoryarray). Box traces without positions sit at
 * their names.
 */
function categoryLists(fx: Fixture): Record<string, CategoryList> {
  const base = supplySubplotDefaults(fx.input.layout, fx.input.data, { measured: fx.measured });
  const lists: Record<string, CategoryList> = {};
  fx.input.data.forEach((t, i) => {
    const ft = fx.plotly.traces[i];
    if (!ft || ft.visible === false) return;
    for (const letter of ['x', 'y'] as const) {
      const id = ft[`${letter}axis`];
      const pa = id ? fx.plotly.axes[id2name(id)!] : undefined;
      if (!pa || pa.type !== 'category') continue;
      const key = pa._matchGroup ? Object.keys(pa._matchGroup).sort(idSort)[0] : id!;
      const list = (lists[key] ||= new CategoryList(categorySeed(base, key)));
      const values = t[letter] ?? (t[`${letter}0`] !== undefined ? [t[`${letter}0`]] : t.type === 'box' || t.type === 'violin' ? [t.name] : []);
      list.addValues(values);
    }
  });
  return lists;
}

function run(fx: Fixture): SubplotLayout {
  const opts = {
    measured: fx.measured,
    size: fx.plotly._size,
    extremes: traceExtremes(fx),
    depth: (ax: SubplotAxis) => fx.plotly.axes[ax._name]?._fullDepth ?? 0,
    categories: categoryLists(fx),
  };
  const first = layoutSubplots(fx.input.layout, fx.input.data, opts);
  if (!fx.redraw) return first;
  return layoutSubplots(redrawLayoutIn(fx.input.layout, first), fx.input.data, opts);
}

function once<T>(f: () => T): () => T {
  let done = false;
  let v: T;
  return () => {
    if (!done) {
      v = f();
      done = true;
    }
    return v;
  };
}

const axisOf = (fl: SubplotLayout, name: string) => fl[name] as SubplotAxis;
const has = (o: Obj, k: string) => o[k] !== undefined && o[k] !== null;

/** attributes compared exactly when Plotly has them */
const EXACT = [
  '_id', '_name', '_attr', 'type', 'visible', 'side', 'anchor', 'overlaying', 'autoshift', 'automargin', 'layer', 'mirror', 'showline',
  'tickmode', 'ticks', 'ticklen', 'tickwidth', 'showgrid', 'gridwidth', 'zeroline', 'zerolinewidth', 'linewidth', 'linecolor', 'matches', 'scaleanchor', 'scaleratio', 'constrain', 'constraintoward',
  'fixedrange', 'rangemode', 'categoryorder', 'categoryarray', '_mainSubplot', '_traceIndices', 'uirevision',
];
/** attributes Plotly only sets in some cases: we must set them in the same cases */
const CONDITIONAL = [
  'tickmode', 'overlaying', 'position', 'shift', 'autoshift', 'mirror', 'matches', 'scaleanchor', 'scaleratio', 'categoryorder', 'categoryarray',
  'domainpad', '_counterDomainMin', '_counterDomainMax', '_mainSubplot', '_inputDomain', '_inputRange',
];
/** numbers (px or fractions) */
const NUMBERS = ['position', 'shift', '_offset', '_length', '_m', '_b', '_padStart', '_padEnd', '_counterDomainMin', '_counterDomainMax'];

/** a range in linearized units (date axes keep date strings in _inputRange) */
function rangeL(pa: Obj, r: unknown[]): number[] {
  return r.map((v) => (pa.type === 'date' && typeof v === 'string' ? dateTime2ms(v) : (v as number)));
}

describe.each(FIXTURES.map((fx) => [fx.name, fx] as const))('plotly fixture %s', (_name, fx) => {
  const p = fx.plotly;
  const get = once(() => run(fx));

  it('starts from the plot area of the margins alone (Plotly before margin pushes)', () => {
    const fl0 = supplySubplotDefaults(fx.input.layout, fx.input.data, { measured: fx.measured });
    const m = p.margin;
    const size = { l: m.l, r: m.r, t: m.t, b: m.b, p: m.pad, w: p.width - m.l - m.r, h: p.height - m.t - m.b };
    expectDeepClose(fl0._size, size, '_size');
    // only matches-legend-push has its margins pushed (by the legend)
    if (fx.name !== 'matches-legend-push') expectDeepClose(p._size, size, 'Plotly _size');
    else expect(p._size.r).toBeGreaterThan(m.r);
  });

  it('builds the same subplot and axis lists', () => {
    const fl = get();
    // Plotly lists a subplot made by finalizeSubplots twice; we keep it once
    expect(fl._subplots.cartesian).toEqual(uniq(p._subplots.cartesian));
    expect(fl._subplots.xaxis).toEqual(p._subplots.xaxis);
    expect(fl._subplots.yaxis).toEqual(p._subplots.yaxis);
    expect(allAxes(fl).map((a) => a._name).sort()).toEqual(Object.keys(p.axes).sort());
    // (by name: an axis rebuilt through an aliasing `matches` id keeps that id, e.g. xaxis._id 'x1')
    expect(listAxes(fl).map((a) => a._name)).toEqual(p._subplots.xaxis.concat(p._subplots.yaxis).map((id) => id2name(id)));
  });

  it('supplies the same axis defaults, positions and links', () => {
    const fl = get();
    for (const [name, pa] of Object.entries(p.axes)) {
      const ax = axisOf(fl, name) as unknown as Obj;
      for (const k of CONDITIONAL) expect(has(ax, k), `${name}.${k}: ${JSON.stringify(ax[k])} vs Plotly ${JSON.stringify(pa[k])}`).toBe(has(pa, k));
      // Plotly only coerces rangemode on autoranged linear axes (ours read 'normal' elsewhere)
      if (!pa._matchGroup) expect(ax._rangemodeCoerced, `${name}._rangemodeCoerced`).toBe(has(pa, 'rangemode'));
      for (const k of EXACT) {
        if (!has(pa, k)) continue;
        // util/color parses named colours through a canvas, which Node doesn't have
        if (k === 'linecolor' && parseColor(pa[k]) === null) continue;
        expect(ax[k], `${name}.${k}`).toEqual(pa[k]);
      }
      if (has(pa, 'domainpad')) expect(ax.domainpad, `${name}.domainpad`).toEqual(pa.domainpad);
      expect(ax._counterAxes, `${name}._counterAxes`).toEqual(uniq(pa._counterAxes));
      expect(ax._subplotsWith, `${name}._subplotsWith`).toEqual(uniq(pa._subplotsWith));
      expect(ax._mainAxis?._id ?? null, `${name}._mainAxis`).toBe(pa._mainAxis);
      expect(ax._anchorAxis?._id ?? null, `${name}._anchorAxis`).toBe(pa._anchorAxis);
      if (pa.type === 'category') expect(ax._categories, `${name}._categories`).toEqual(pa._categories);
    }
  });

  it('builds the same match and constraint groups', () => {
    const fl = get();
    expectDeepClose(fl._axisMatchGroups, p._axisMatchGroups ?? [], '_axisMatchGroups');
    expectDeepClose(fl._axisConstraintGroups, p._axisConstraintGroups ?? [], '_axisConstraintGroups');
    for (const [name, pa] of Object.entries(p.axes)) {
      const ax = axisOf(fl, name);
      expectDeepClose(ax._matchGroup, pa._matchGroup, `${name}._matchGroup`);
      expectDeepClose(ax._constraintGroup, pa._constraintGroup, `${name}._constraintGroup`);
    }
  });

  it('lays out the grid like components/grid', () => {
    const fl = get();
    if (!p.grid) {
      expect(fl.grid).toBeUndefined();
      return;
    }
    const grid = fl.grid as unknown as Obj;
    expect(Object.keys(grid).sort()).toEqual(Object.keys(p.grid).sort());
    for (const k of Object.keys(p.grid)) expectDeepClose(grid[k], p.grid[k], `grid.${k}`);
  });

  it('autoranges, enforces constraints and scales every axis like Plotly', () => {
    const fl = get();
    // date ranges given as numbers are epoch ms read in the local timezone (Lib.cleanDate)
    const sameZone = !fx.timezone || fx.timezone === Intl.DateTimeFormat().resolvedOptions().timeZone;
    for (const [name, pa] of Object.entries(p.axes)) {
      const ax = axisOf(fl, name) as unknown as Obj;
      expect(ax.autorange, `${name}.autorange`).toBe(pa.autorange);
      // partial autorange ('min' / 'max', from a range with a null end) is flagged, not ranged
      if (typeof pa.autorange === 'string' && /^(min|max)/.test(pa.autorange)) continue;
      if (pa.type === 'date' && !sameZone) continue;
      // Plotly keeps date ranges as strings rounded to 0.1 ms
      const tol = pa.type === 'date' ? 1 / Math.abs(pa.rangeL[0]) : 1e-9;
      expectDeepClose(ax.range, pa.rangeL, `${name}.range`, tol);
      expectDeepClose(ax.domain, pa.domain, `${name}.domain`);
      for (const k of NUMBERS) {
        if (!has(pa, k)) continue;
        // Plotly never rescales an axis that is in no subplot after doAutoRange gives it the
        // matched range (setScale runs before the range is set), so its _m / _b keep the
        // default range; ours are rescaled
        if ((k === '_m' || k === '_b') && !has(pa, '_mainSubplot')) continue;
        expectClose(ax[k], pa[k], `${name}.${k}`);
      }
      if (has(pa, '_inputDomain')) expectDeepClose(ax._inputDomain, pa._inputDomain, `${name}._inputDomain`);
      if (has(pa, '_inputRange')) expectDeepClose(rangeL(pa, ax._inputRange), rangeL(pa, pa._inputRange), `${name}._inputRange`, tol);
    }
  });

  it('positions axis lines, shifts and subplot axis-line paths like lsInner / axes.draw', () => {
    const fl = get();
    for (const [name, pa] of Object.entries(p.axes)) {
      const ax = axisOf(fl, name);
      // axes in no subplot (only there through `matches`) are never drawn
      if (!has(pa, '_lw')) continue;
      expect(ax._lw, `${name}._lw`).toBe(pa._lw);
      expectClose(ax._mainLinePosition, pa._mainLinePosition, `${name}._mainLinePosition`);
      if (pa._mainMirrorPosition === null || pa._mainMirrorPosition === undefined) expect(ax._mainMirrorPosition, `${name}._mainMirrorPosition`).toBeNull();
      else expectClose(ax._mainMirrorPosition, pa._mainMirrorPosition, `${name}._mainMirrorPosition`);
      expectDeepClose(ax._linepositions, pa._linepositions ?? {}, `${name}._linepositions`);
      if (has(pa, '_shift')) expectClose(ax._shift, pa._shift, `${name}._shift`);
      if (has(pa, '_shiftPusher')) expect(ax._shiftPusher, `${name}._shiftPusher`).toBe(pa._shiftPusher);
    }
    for (const [id, pp] of Object.entries(p._plots)) {
      const plot = fl._plots[id];
      expectPath(plot.xlines?.d, pp.xlines, `${id} xlines`);
      expectPath(plot.ylines?.d, pp.ylines, `${id} ylines`);
      // Plotly only styles the line paths it draws
      if (pp.xlinesWidth) expect(`${plot.xlines!.strokeWidth}px`, `${id} xlines width`).toBe(pp.xlinesWidth);
      if (pp.ylinesWidth) expect(`${plot.ylines!.strokeWidth}px`, `${id} ylines width`).toBe(pp.ylinesWidth);
    }
  });

  it('places the subplots (clip rect and plot translate) and their overlays like Plotly', () => {
    const fl = get();
    expect(Object.keys(fl._plots).sort()).toEqual(Object.keys(p._plots).sort());
    for (const [id, pp] of Object.entries(p._plots)) {
      const plot = fl._plots[id];
      expect(plot.xaxis._id, `${id}.xaxis`).toBe(pp.xaxis);
      expect(plot.yaxis._id, `${id}.yaxis`).toBe(pp.yaxis);
      expect(plot.mainplot ?? null, `${id}.mainplot`).toBe(pp.mainplot);
      expect(plot.overlays, `${id}.overlays`).toEqual(uniq(pp.overlays));
      expect(plot._hasClipOnAxisFalse, `${id}._hasClipOnAxisFalse`).toBe(pp._hasClipOnAxisFalse);
      expectClose(plot.rect.w, pp.clip.width, `${id} width`);
      expectClose(plot.rect.h, pp.clip.height, `${id} height`);
      const m = /translate\(([^,]+),\s*([^)]+)\)/.exec(pp.translate ?? '');
      expectClose(plot.rect.x, m ? +m[1] : 0, `${id} x`);
      expectClose(plot.rect.y, m ? +m[2] : 0, `${id} y`);
    }
    const ids = uniq(p._subplots.cartesian);
    expect(subplotDrawOrder(fl)).toEqual(ids.filter((id) => !p._plots[id].mainplot).concat(ids.filter((id) => !!p._plots[id].mainplot)));
    expect(subplotRects(fl).map((r) => r.id)).toEqual(ids);
  });

  it('reports only what is not drawn yet (tickmode sync, partial ranges) and leaves its inputs alone', () => {
    const before = JSON.stringify(fx.input);
    const fl = run(fx);
    // every axis Plotly resolves to tickmode sync is flagged, and nothing else is
    const sync = Object.entries(p.axes).filter(([, pa]) => pa.tickmode === 'sync').map(([n]) => `${n}.tickmode: sync`);
    const partial = Object.entries(p.axes).filter(([, pa]) => typeof pa.autorange === 'string' && /^(min|max)/.test(pa.autorange)).map(([n]) => n);
    expect(fl._hyperplotUnsupported.filter((u) => u.includes('.tickmode: sync')).sort()).toEqual(sync.sort());
    expect(fl._hyperplotUnsupported.filter((u) => !u.includes('.tickmode: sync') && !u.includes('.range: partial')).sort()).toEqual([]);
    expect(fl._hyperplotUnsupported.filter((u) => u.includes('.range: partial')).map((u) => u.split('.')[0]).sort()).toEqual(partial.sort());
    expect(JSON.stringify(fx.input)).toBe(before);
  });
});

describe('axis ids (axis_ids.js)', () => {
  it('converts between ids and attribute names', () => {
    expect(id2name('x')).toBe('xaxis');
    expect(id2name('x1')).toBe('xaxis');
    expect(id2name('y12')).toBe('yaxis12');
    expect(id2name('x3 domain')).toBe('xaxis3');
    expect(id2name('paper')).toBeUndefined();
    expect(name2id('xaxis')).toBe('x');
    expect(name2id('yaxis3')).toBe('y3');
    expect(name2id('xaxis1')).toBe('x');
    expect(name2id('foo')).toBeUndefined();
  });

  it('cleans ids', () => {
    expect(cleanId('x002')).toBe('x2');
    expect(cleanId('x1')).toBe('x');
    expect(cleanId('y0')).toBe('y');
    expect(cleanId('x2', 'y')).toBeUndefined();
    expect(cleanId('x2 domain')).toBeUndefined();
    expect(cleanId('x2 domain', 'x', true)).toBe('x2 domain');
    expect(cleanId(3)).toBeUndefined();
  });

  it('sorts ids and subplots numerically', () => {
    expect(['y2', 'x10', 'x', 'y', 'x2'].sort(idSort)).toEqual(['x', 'x2', 'x10', 'y', 'y2']);
    expect(['x10y', 'x2y', 'xy', 'xy10', 'xy2'].sort(subplotSort)).toEqual(['xy', 'xy2', 'xy10', 'x2y', 'x10y']);
  });

  it('finds axes by id or subplot id', () => {
    const fl = supplySubplotDefaults({}, [{ x: [1], y: [1], xaxis: 'x2', yaxis: 'y3' }]);
    expect(getAxis(fl, 'x2')?._name).toBe('xaxis2');
    expect(getAxis(fl, 'x2y3', 'y')?._name).toBe('yaxis3');
    expect(getAxis(fl, 'x2y3', 'x')?._name).toBe('xaxis2');
    expect(getAxis(fl, 'x2 domain')?._name).toBe('xaxis2');
    expect(getAxis(fl, 'x')).toBeUndefined();
  });

  it('rounds line widths like Drawing.crispRound', () => {
    expect(crispRound(undefined, 1)).toBe(1);
    expect(crispRound(0, 1)).toBe(1);
    expect(crispRound(0.3, 1)).toBe(1);
    expect(crispRound(1.6, 1)).toBe(2);
    expect(crispRound(1.6, 1, true)).toBe(1.6);
  });
});

describe('subplot layout behaviour', () => {
  it('keeps converters working on the multi-axis scales', () => {
    const fx = FIXTURES.find((f) => f.name === 'dual-y-overlaying')!;
    const fl = run(fx);
    const y2 = fl.yaxis2 as SubplotAxis;
    expect(y2.l2p(y2.range[1])).toBeCloseTo(0, 6);
    expect(y2.l2p(y2.range[0])).toBeCloseTo(y2._length, 6);
    expect(fl.xaxis!.l2p(fl.xaxis!.range[0])).toBeCloseTo(0, 6);
  });

  it('rescales every axis and subplot when the plot area changes (margin pushes)', () => {
    const fx = FIXTURES.find((f) => f.name === 'grid-2x2-manual-domains')!;
    const fl = run(fx);
    fl._size = { ...fl._size, l: 100, w: 500 };
    setScaleAll(fl);
    expect(fl.xaxis!._offset).toBe(100);
    expect(fl.xaxis!._length).toBeCloseTo(225, 9);
    expect(fl._plots.x2y2.rect.x).toBeCloseTo(100 + 0.55 * 500, 9);
    expect(fl._plots.x2y2.rect.w).toBeCloseTo(0.45 * 500, 9);
  });

  it('autoshifts by the axes drawn before on the same side (depths as given)', () => {
    const fx = FIXTURES.find((f) => f.name === 'autoshift-right')!;
    const fl = run(fx);
    computeAxisShifts(fl, () => 10);
    // y2 (anchored, right) pushes 10; y3 adds half its line (0.5) and its shift (3)
    expect((fl.yaxis3 as SubplotAxis)._shift).toBeCloseTo(13.5, 9);
    // then y3's depth (10), y4's half line + inside ticks (0.5 + 5) and shift (10)
    expect((fl.yaxis4 as SubplotAxis)._shift).toBeCloseTo(13.5 + 10 + 5.5 + 10, 9);
    computeLinePositions(fl);
    expect(fl._plots.xy3.ylines!.d).toBe(`M${458.5 + 13.5},100v270`);
  });

  it('makes no cartesian axes for figures without cartesian traces or axis references', () => {
    const fl = supplySubplotDefaults({ xaxis: { domain: [0.2, 0.8] } }, [{ type: 'pie', values: [1, 2] }]);
    expect(fl._subplots).toEqual({ cartesian: [], xaxis: [], yaxis: [] });
    expect(allAxes(fl)).toEqual([]);
    const withRef = supplySubplotDefaults({ shapes: [{ xref: 'x', yref: 'y' }] }, [{ type: 'pie', values: [1, 2] }]);
    expect(withRef._subplots.cartesian).toEqual(['xy']);
  });

  it('adds axes and subplots referenced by components (annotations before shapes)', () => {
    const fl = supplySubplotDefaults(
      { annotations: [{ xref: 'x2', yref: 'y2' }], shapes: [{ xref: 'x2', yref: 'y' }, { xref: 'x3 domain', yref: 'paper' }] },
      [{ x: [1], y: [1] }],
    );
    // the annotation adds x2 and y2 (subplot x2y2); the shape's x2/y pair then exists already
    expect(fl._subplots.cartesian).toEqual(['xy', 'x2y2']);
    expect(fl._subplots.xaxis).toEqual(['x', 'x2']);
    expect(fl._subplots.yaxis).toEqual(['y', 'y2']);
  });

  it('types an axis only from the traces on it (box positions from names, histogram counts linear)', () => {
    const fl = supplySubplotDefaults({}, [
      { type: 'box', y: [1, 2, 3], name: 'a' },
      { type: 'box', y: [1, 2, 3] },
      { type: 'histogram', y: ['2024-01-01', '2024-02-01'], xaxis: 'x2', yaxis: 'y2' },
      { x: ['2024-01-01', '2024-02-01'], y: ['u', 'v'], xaxis: 'x3', yaxis: 'y3' },
    ]);
    expect(fl.xaxis!.type).toBe('category');
    expect(fl.yaxis!.type).toBe('linear');
    // horizontal histogram: x2 counts, y2 bins dates
    expect((fl.xaxis2 as SubplotAxis).type).toBe('linear');
    expect((fl.yaxis2 as SubplotAxis).type).toBe('date');
    expect((fl.xaxis3 as SubplotAxis).type).toBe('date');
    expect((fl.yaxis3 as SubplotAxis).type).toBe('category');
  });

  it('flags what it does not support so the chart can fall back', () => {
    const fl = supplySubplotDefaults(
      {
        xaxis: { rangeslider: {}, rangebreaks: [{ bounds: ['sat', 'mon'] }] },
        yaxis: { autorange: 'max', ticklabelposition: 'inside' },
        yaxis2: { type: 'multicategory' },
      },
      [
        { x: [1, 2], y: [1, 2] },
        { x: [1, 2], y: [[1, 2], ['a', 'b']], yaxis: 'y2' },
        { type: 'splom', dimensions: [] },
      ],
    );
    expect(fl._hyperplotUnsupported).toEqual(
      expect.arrayContaining([
        'xaxis.rangeslider',
        'xaxis.rangebreaks',
        'yaxis.autorange: max',
        'yaxis.ticklabelposition: inside',
        'yaxis2.type: multicategory',
        'data[2].type: splom',
      ]),
    );
  });

  it('converts match-group pads with the other axes\' lengths from before the margin push (Plotly calc-time setScale)', () => {
    const fx = FIXTURES.find((f) => f.name === 'matches-legend-push')!;
    const fl = run(fx);
    expectDeepClose(fl.xaxis!.range, fx.plotly.axes.xaxis.rangeL, 'xaxis.range');
    // rescaling every axis to the final plot area first (what we did before) misses Plotly's range
    const eager = supplySubplotDefaults(fx.input.layout, fx.input.data, { measured: fx.measured });
    eager._size = { ...fx.plotly._size };
    setScaleAll(eager);
    doAutoRangeAndConstraints(eager, traceExtremes(fx));
    expect(Math.abs(eager.xaxis!.range[0] - fx.plotly.axes.xaxis.rangeL[0])).toBeGreaterThan(1e-3);
  });

  it('flags partial ranges (autorange min / max) but autoranges invalid partial ranges', () => {
    const data = [{ x: [1, 2, 3, 4], y: [3, 1, 4, 2] }, { x: [1, 2], y: [1, 2], xaxis: 'x2', yaxis: 'y2' }];
    const fl = supplySubplotDefaults(
      { yaxis: { range: [null, 10] }, xaxis2: { range: [0, null] }, yaxis2: { range: [null, 5], autorange: false }, xaxis: { range: [null, 3], autorange: true } },
      data,
    );
    expect(fl._hyperplotUnsupported).toEqual(['xaxis2.range: partial (autorange max)', 'yaxis.range: partial (autorange min)']);
    // explicit autorange true with a null end: autorange true; autorange false with a null end: the default range
    expect(fl.xaxis!.autorange).toBe(true);
    expect((fl.yaxis2 as SubplotAxis).autorange).toBe(false);
    expect((fl.yaxis2 as SubplotAxis).range).toEqual([-1, 4]);
    const explicit = supplySubplotDefaults({ xaxis: { range: [1, 5], autorange: 'min' }, yaxis: { autorange: 'max reversed' } }, data);
    // 'min' with a given start is invalid (autorange true); 'max reversed' without a range stays partial
    expect(explicit.xaxis!.autorange).toBe(true);
    expect(explicit._hyperplotUnsupported).toEqual(['yaxis.autorange: max reversed']);
  });

  it('flags overlays of a domain-constrained axis (Plotly draws them at the unconstrained position)', () => {
    const fl = supplySubplotDefaults(
      { xaxis: { constrain: 'domain' }, yaxis: { scaleanchor: 'x' }, yaxis2: { overlaying: 'y', side: 'right' }, xaxis2: { overlaying: 'x', side: 'top' } },
      [
        { x: [0, 4], y: [0, 4] },
        { x: [0, 4], y: [100, 0], yaxis: 'y2' },
        { x: [10, 20], y: [0, 4], xaxis: 'x2', mode: 'markers' },
      ],
    );
    expect(fl._hyperplotUnsupported).toEqual(['xaxis2.tickmode: sync', 'yaxis2.tickmode: sync', 'xaxis2.overlaying: x (domain-constrained)']);
  });

  it('defaults tickmode like tick_value_defaults and flags every resolved sync', () => {
    const fl = supplySubplotDefaults(
      {
        xaxis: { tickmode: 'array' },
        yaxis: { dtick: 1 },
        yaxis2: { overlaying: 'y', dtick: 2 },
        yaxis3: { overlaying: 'y', tickvals: [1, 2] },
        yaxis4: { overlaying: 'y', tickmode: 'bogus' },
        xaxis2: { overlaying: 'x', type: 'category' },
        yaxis5: { visible: false, overlaying: 'y' },
      },
      [
        { x: [1, 2], y: [1, 2] },
        { x: [1, 2], y: [1, 2], yaxis: 'y2' },
        { x: [1, 2], y: [1, 2], yaxis: 'y3' },
        { x: [1, 2], y: [1, 2], yaxis: 'y4' },
        { x: ['a', 'b'], y: [1, 2], xaxis: 'x2', yaxis: 'y5' },
      ],
    );
    const tm = (n: string) => (fl[n] as SubplotAxis).tickmode;
    expect([tm('xaxis'), tm('yaxis'), tm('yaxis2'), tm('yaxis3'), tm('yaxis4'), tm('xaxis2'), tm('yaxis5')]).toEqual(['auto', 'linear', 'linear', 'array', 'sync', 'auto', undefined]);
    expect(fl._hyperplotUnsupported.filter((u) => u.includes('tickmode'))).toEqual(['yaxis4.tickmode: sync']);
    expect(supplySubplotDefaults({ yaxis2: { overlaying: 'y', tickmode: 'sync' } }, [{ x: [1], y: [1] }, { x: [1], y: [1], yaxis: 'y2' }])._hyperplotUnsupported).toEqual(['yaxis2.tickmode: sync']);
  });

  it('keeps _m and _b finite for zero-span ranges and zero lengths', () => {
    for (const fx of FIXTURES) {
      const fl = run(fx);
      for (const ax of allAxes(fl)) {
        expect(Number.isFinite(ax._m), `${fx.name}.${ax._name}._m`).toBe(true);
        expect(Number.isFinite(ax._b), `${fx.name}.${ax._name}._b`).toBe(true);
      }
    }
  });

  it('flags box traces with precomputed stats whose orientation is not modelled', () => {
    const fl = supplySubplotDefaults({}, [{ type: 'box', x: [['a', 'a'], ['b', 'c']], q1: [1, 2], median: [2, 3], q3: [3, 4] }]);
    expect(fl._hyperplotUnsupported).toContain('data[0]: box with precomputed stats and 2-D or x + y positions');
  });

  it('keeps a finite scale when a constraint collapses the domain', () => {
    const fx = FIXTURES.find((f) => f.name === 'constrain-domain-extreme')!;
    const y2 = run(fx).yaxis2 as SubplotAxis;
    expect(y2._length).toBe(0);
    expect(Number.isFinite(y2._m) && Number.isFinite(y2._b)).toBe(true);
    expect(y2.range[1]).toBeGreaterThan(y2.range[0]);
  });

  it('flags annotations and shapes that would add extremes to an autoranged axis', () => {
    const data = [{ x: [1, 2], y: [1, 2] }];
    const layout = {
      xaxis: { domain: [0, 0.45] },
      xaxis2: { domain: [0.55, 1], anchor: 'y2' },
      yaxis2: { anchor: 'x2' },
      shapes: [{ type: 'line', xref: 'x', yref: 'y', x0: 0, x1: 10, y0: 0, y1: 10 }],
      annotations: [{ xref: 'x2', yref: 'y2', x: 5, y: 5 }],
    };
    // Plotly: x [-0.041, 10.041], y [-0.037, 10.037], x2 / y2 [4, 6]; component extremes are not modelled here
    expect(supplySubplotDefaults(layout, data)._hyperplotUnsupported).toEqual(['annotations[0].xref: x2 autorange extremes', 'shapes[0].xref: x autorange extremes']);
    // paper / domain refs, invisible items, fixed ranges and figures without traces add no extremes
    const none = [
      { ...layout, shapes: [{ type: 'line', xref: 'paper', yref: 'y domain', x0: 0, x1: 1, y0: 0, y1: 1 }], annotations: [{ visible: false, xref: 'x2', yref: 'y2' }] },
      { ...layout, xaxis: { ...layout.xaxis, range: [0, 3] }, yaxis: { range: [0, 3] }, xaxis2: { ...layout.xaxis2, range: [0, 9] }, yaxis2: { anchor: 'x2', range: [0, 9] } },
      { ...layout, shapes: [{ ...layout.shapes[0], visible: 'legendonly' }], annotations: [] },
    ];
    for (const l of none) expect(supplySubplotDefaults(l, data)._hyperplotUnsupported).toEqual([]);
    expect(supplySubplotDefaults(layout, [])._hyperplotUnsupported).toEqual([]);
    // a missing ref is coerceRef's default: the first axis of that letter
    expect(supplySubplotDefaults({ annotations: [{ x: 1, y: 1 }] }, data)._hyperplotUnsupported).toEqual(['annotations[0].xref: x autorange extremes']);
  });

  it('reads numeric ranges of fixed date axes as epoch ms in local time (Lib.cleanDate), not years', () => {
    const fl = supplySubplotDefaults({ xaxis: { range: [2015, 2020] } }, [{ x: ['2014-01-01', '2021-01-10'], y: [1, 2] }]);
    expect(fl.xaxis!.type).toBe('date');
    expect(fl.xaxis!.autorange).toBe(false);
    // r2l of the cleaned strings: exact only up to float rounding (2.015 * 1000 in UTC), so compare with a tolerance
    expect(fl.xaxis!.range[0]).toBeCloseTo(libDateTime2ms(new Date(2015)), 6);
    expect(fl.xaxis!.range[1]).toBeCloseTo(libDateTime2ms(new Date(2020)), 6);
    // ms strings are no dates for cleanRange: the default range
    const str = supplySubplotDefaults({ xaxis: { range: ['1420070400000', '1577836800000'] } }, [{ x: ['2014-01-01', '2021-01-10'], y: [1, 2] }]);
    expect(str.xaxis!.range).toEqual([dateTime2ms('2000-01-01'), dateTime2ms('2001-01-01')]);
  });

  it('flags ohlc / candlestick traces, which request a range slider (y fixedrange, counter domain limits)', () => {
    const base = { x: ['2020-01-01', '2020-01-02'], open: [1, 2], high: [3, 4], low: [0, 1], close: [2, 3] };
    expect(supplySubplotDefaults({}, [{ type: 'ohlc', ...base }])._hyperplotUnsupported).toEqual(['data[0]: ohlc (requests a range slider)']);
    expect(supplySubplotDefaults({}, [{ type: 'candlestick', ...base }])._hyperplotUnsupported).toEqual(['data[0]: candlestick (requests a range slider)']);
    expect(supplySubplotDefaults({}, [{ type: 'ohlc', visible: false, ...base }])._hyperplotUnsupported).toEqual([]);
  });

  it('carries the first pass into the redraw input (autorange write-back, noneOrAll domain rewrite)', () => {
    const data = [{ x: [1, 2], y: [1, 2] }, { x: [1, 2], y: [1, 2], yaxis: 'y2' }];
    const layout = { showlegend: false, grid: { rows: 2, columns: 1, ygap: 0 }, yaxis2: { domain: [0.8, 0.2], anchor: 'free', position: 0.1, autoshift: true } };
    const before = JSON.stringify(layout);
    const first = layoutSubplots(layout, data);
    // the invalid (reversed) domain falls back to the grid cell [0, 0.5]
    expect((first.yaxis2 as SubplotAxis).domain).toEqual([0, 0.5]);
    const next = redrawLayoutIn(layout, first);
    expect(JSON.stringify(layout)).toBe(before);
    // real Plotly 4.3.1 (fixture redraw-domain-noneorall-free; with the grid's anchor 'x' Plotly would not redraw at all): position_defaults' noneOrAll copied the default start
    // into input.domain[0], so the redraw reads [0, 0.2] and ends with yaxis2.domain [0, 0.2]
    expect(next.yaxis2.domain).toEqual([0, 0.2]);
    expect((supplySubplotDefaults(next, data).yaxis2 as SubplotAxis).domain).toEqual([0, 0.2]);
    // autoranged axes write range and autorange back; dates as strings
    expect(next.yaxis.autorange).toBe(true);
    expect(next.yaxis.range).toEqual(first.yaxis!.range);
    const d = layoutSubplots({ xaxis: { type: 'date' } }, [{ x: ['2020-01-01', '2020-01-03'], y: [1, 2] }]);
    expect(typeof redrawLayoutIn({}, d).xaxis.range[0]).toBe('string');
  });

  it('flags a domain-constrained group with rangemode tozero that goes through an automargin / shift redraw', () => {
    const data = [{ x: [1e6, 2e6, 3e6], y: [1e6, 3e6, 2e6] }];
    const layout = (ya: object) => ({ showlegend: false, yaxis: { scaleanchor: 'x', constrain: 'domain', rangemode: 'tozero', ...ya } });
    expect(supplySubplotDefaults(layout({ automargin: true }), data)._hyperplotUnsupported.join()).toMatch(/constrain domain with rangemode/);
    expect(supplySubplotDefaults(layout({}), data)._hyperplotUnsupported).toEqual([]);
    expect(supplySubplotDefaults(layout({ automargin: true, rangemode: 'normal' }), data)._hyperplotUnsupported).toEqual([]);
    expect(supplySubplotDefaults(layout({ automargin: true, constrain: 'range' }), data)._hyperplotUnsupported).toEqual([]);
  });

  it('seeds matched category axes with the sorted names of each axis for category ascending / descending', () => {
    const data = [{ x: ['b', 'a'], y: [1, 2] }, { x: ['d', 'c'], y: [1, 2], xaxis: 'x2', yaxis: 'y2' }];
    const fl = supplySubplotDefaults({ showlegend: false, grid: { rows: 2, columns: 1, pattern: 'independent' }, xaxis: { categoryorder: 'category ascending' }, xaxis2: { matches: 'x' } }, data);
    expect(fl._hyperplotUnsupported).toEqual([]);
    // xaxis2 has its own order 'trace' before matches propagates, so only x's sorted names seed (Plotly: a, b, d, c)
    expect(categorySeed(fl, 'x')).toEqual(['a', 'b']);
  });

  it('keeps the traces of an axis rebuilt through an aliasing matches id', () => {
    const fx = FIXTURES.find((f) => f.name === 'missing-matched-alias')!;
    const fl = run(fx);
    expect(fl.xaxis!._id).toBe('x1');
    expect((fl.xaxis as SubplotAxis)._traceIndices).toEqual([0]);
    expect((fl.xaxis as SubplotAxis)._matchedOnly).toBeUndefined();
  });

  it('does not touch the DOM', () => {
    const src = readFileSync(fileURLToPath(new URL('../src/layout/subplots.ts', import.meta.url)), 'utf8');
    expect(src).not.toMatch(/\b(document|window|getComputedStyle|getBoundingClientRect)\b/);
  });
});

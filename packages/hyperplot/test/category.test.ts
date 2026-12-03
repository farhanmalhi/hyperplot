/**
 * Category axes. Expected values follow plotly.js 4.3.1 (set_convert.js
 * setCategoryIndex & co, category_order_defaults.js, plots.js
 * sortAxisCategoriesByValue + lib/stats.js, axes.js prepTicks / autoTicks /
 * tickFirst / calcTicks / formatCategory / hoverLabelText,
 * axis_autotype.js, heatmap/clean_2d_array.js + make_bound_array.js).
 * Orders, ranges and tick lists are the ones Plotly produced for the same
 * figures (700x450, default margins).
 */
import { describe, expect, it } from 'vitest';
import {
  CategoryBuilder,
  CategoryList,
  CategoryValueAggregator,
  buildCategories,
  categoryGridMap,
  categoryOrderDefaults,
  isValueOrder,
  type CategorySource,
} from '../src/layout/category';
import {
  calcCategoryTickValues,
  categoryHoverText,
  categoryTickLabels,
  prepCategoryTicks,
  type CategoryTickAxis,
} from '../src/layout/ticks';
import { getAutoRange, heatmapBoundArray, scatterExtremes } from '../src/layout/autorange';
import { axisType, resolveAxisType } from '../src/layout/axistype';
import { setAxisCategories, setScale, supplyLayoutDefaults } from '../src/layout/defaults';

type Trace = { x?: unknown[]; y?: unknown[]; visible?: boolean | 'legendonly'; x0?: unknown };
const src = (t: Trace): CategorySource => ({
  values: t.x,
  length: t.x && t.y ? Math.min(t.x.length, t.y.length) : undefined,
  v0: t.x ? undefined : t.x0 ?? 0,
  visible: t.visible ?? true,
});
const order = (axIn: Record<string, unknown>, traces: Trace[]) => buildCategories(categoryOrderDefaults(axIn), traces.map(src)).categories;

/** value orders: categories from the traces, then aggregate y per category (scatter calc rules) */
function valueOrder(axIn: Record<string, unknown>, traces: Trace[]) {
  const spec = categoryOrderDefaults(axIn);
  const list = buildCategories(spec, traces.map(src));
  const agg = new CategoryValueAggregator(list);
  for (const t of traces) {
    if ((t.visible ?? true) !== true) continue;
    const ys = Float64Array.from(t.y!, (v) => (typeof v === 'number' ? v : NaN));
    agg.addPoints(list.indices(t.x!), ys);
  }
  return agg.finish(spec.categoryorder);
}

describe('CategoryList (set_convert category maps)', () => {
  it('adds new values in order and keys them like object properties', () => {
    const l = new CategoryList();
    expect(l.add('b')).toBe(0);
    expect(l.add('a')).toBe(1);
    expect(l.add('b')).toBe(0);
    // numbers are stored as strings and share a key with their string form
    expect(l.add(1)).toBe(2);
    expect(l.add('1')).toBe(2);
    expect(l.add(true)).toBe(3);
    expect(l.categories).toEqual(['b', 'a', '1', true]);
    expect(Number.isNaN(l.add(null))).toBe(true);
    expect(Number.isNaN(l.add(undefined))).toBe(true);
    expect(l.length).toBe(4);
  });

  it('is safe for names that collide with Object.prototype', () => {
    const l = new CategoryList(['constructor', '__proto__', 'toString']);
    expect(l.categories).toEqual(['constructor', '__proto__', 'toString']);
    expect(l.index('__proto__')).toBe(1);
    expect(Number.isNaN(l.index('hasOwnProperty'))).toBe(true);
  });

  it('converts columns to indices in chunks, with NaN gaps', () => {
    const l = new CategoryList(['a', 'b']);
    const vals = ['b', null, 'a', 'zz', 'b'];
    const out = new Float64Array(5);
    l.indices(vals, 0, 2, out, 0);
    l.indices(vals, 2, 5, out, 2);
    expect(Array.from(out)).toEqual([1, NaN, 0, NaN, 1]);
    expect(Array.from(l.indices(new Float32Array([1, 2])))).toEqual([NaN, NaN]);
  });

  it('resolves positions, ranges and names', () => {
    const l = new CategoryList(['a', '5']);
    // getCategoryPosition: a category first, else a numeric position
    expect(l.position('a')).toBe(0);
    expect(l.position('5')).toBe(1);
    expect(l.position(2.5)).toBe(2.5);
    expect(Number.isNaN(l.position('q'))).toBe(true);
    // getRangePosition: numbers first
    expect(l.rangePosition('5')).toBe(5);
    expect(l.rangePosition('a')).toBe(0);
    expect(l.name(0.6)).toBe('5');
    expect(l.name(7)).toBeUndefined();
  });
});

describe('category order (category_order_defaults + calc)', () => {
  it('coerces categoryorder like Plotly', () => {
    expect(categoryOrderDefaults(undefined)).toEqual({ categoryorder: 'trace' });
    expect(categoryOrderDefaults({ categoryorder: 'bogus' })).toEqual({ categoryorder: 'trace' });
    expect(categoryOrderDefaults({ categoryarray: ['b', 'a'] })).toEqual({ categoryorder: 'array', categoryarray: ['b', 'a'] });
    // 'array' without a usable array falls back to 'trace'
    expect(categoryOrderDefaults({ categoryorder: 'array' })).toEqual({ categoryorder: 'trace' });
    expect(categoryOrderDefaults({ categoryorder: 'array', categoryarray: [] })).toEqual({ categoryorder: 'trace' });
    expect(categoryOrderDefaults({ categoryorder: 'total descending', categoryarray: ['a'] })).toEqual({ categoryorder: 'total descending' });
    expect(isValueOrder('median ascending')).toBe(true);
    expect(isValueOrder('category ascending')).toBe(false);
  });

  it("'trace': first appearance across visible traces", () => {
    expect(order({}, [{ x: ['b', 'a'], y: [1, 2] }, { x: ['c', 'a', 'd'], y: [3, 4, 5] }])).toEqual(['b', 'a', 'c', 'd']);
    expect(order({}, [{ x: ['a', null, 'b', undefined, 'a'], y: [1, 2, 3, 4, 5] }])).toEqual(['a', 'b']);
    expect(order({}, [{ x: [1, '1', 2, true, 'x'], y: [1, 2, 3, 4, 5] }])).toEqual(['1', '2', true, 'x']);
    // legendonly traces add nothing in calc
    expect(order({}, [{ x: ['m', 'k'], y: [1, 2] }, { x: ['q', 'a'], y: [1, 2], visible: 'legendonly' }])).toEqual(['m', 'k']);
    // only the first trace._length values count
    expect(order({}, [{ x: ['a', 'b', 'c'], y: [1, 2] }])).toEqual(['a', 'b']);
    // a scatter without x converts x0 (default 0) with d2c
    expect(order({}, [{ y: [1, 2, 3] }])).toEqual(['0']);
  });

  it("'category ascending/descending': every value sorted as strings", () => {
    const traces: Trace[] = [{ x: ['b', 'a', '10', '9', 'B'], y: [1, 2, 3, 4, 5] }, { x: ['z', 'a'], y: [1, 2] }];
    expect(order({ categoryorder: 'category ascending' }, traces)).toEqual(['10', '9', 'B', 'a', 'b', 'z']);
    expect(order({ categoryorder: 'category descending' }, traces.slice(0, 1))).toEqual(['b', 'a', 'B', '9', '10']);
    expect(order({ categoryorder: 'category descending' }, [{ x: ['b', 'a', 'c'], y: [1, 2, 3] }, { x: ['d'], y: [4] }])).toEqual(['d', 'c', 'b', 'a']);
    // findCategories reads legendonly traces too
    expect(order({ categoryorder: 'category ascending' }, [{ x: ['m', 'k'], y: [1, 2] }, { x: ['q', 'a'], y: [1, 2], visible: 'legendonly' }])).toEqual(['a', 'k', 'm', 'q']);
  });

  it("'array': categoryarray first (even unseen values), then the rest in trace order", () => {
    const traces: Trace[] = [{ x: ['b', 'a', 'c'], y: [1, 2, 3] }];
    expect(order({ categoryarray: ['c', 'zz', 'a'] }, traces)).toEqual(['c', 'zz', 'a', 'b']);
    expect(order({ categoryorder: 'array', categoryarray: ['c', 'zz', 'a'] }, traces)).toEqual(['c', 'zz', 'a', 'b']);
    expect(order({ categoryorder: 'array' }, traces)).toEqual(['b', 'a', 'c']);
  });

  it('builds the same list chunk by chunk', () => {
    const x = Array.from({ length: 1000 }, (_, i) => 'k' + ((i * 7) % 13));
    const s: CategorySource = { values: x, length: 1000 };
    const b = new CategoryBuilder({ categoryorder: 'trace' });
    for (let i = 0; i < 1000; i += 64) b.addChunk(s, i, i + 64);
    expect(b.finish().categories).toEqual(buildCategories({ categoryorder: 'trace' }, [s]).categories);
  });

  it('value orders aggregate the other coordinate (sortAxisCategoriesByValue)', () => {
    expect(valueOrder({ categoryorder: 'total descending' }, [{ x: ['a', 'b', 'c', 'a'], y: [1, 5, 2, 3] }]).list.categories).toEqual(['b', 'a', 'c']);
    expect(valueOrder({ categoryorder: 'min ascending' }, [{ x: ['a', 'b', 'c', 'a'], y: [1, 5, 2, -3] }]).list.categories).toEqual(['a', 'c', 'b']);
    expect(valueOrder({ categoryorder: 'mean descending' }, [{ x: ['a', 'a', 'b', 'c'], y: [1, 3, 5, 0] }]).list.categories).toEqual(['b', 'a', 'c']);
    expect(valueOrder({ categoryorder: 'geometric mean descending' }, [{ x: ['a', 'b', 'b', 'c'], y: [4, 2, 8, 3] }]).list.categories).toEqual(['a', 'b', 'c']);
    expect(valueOrder({ categoryorder: 'max descending' }, [{ x: ['a', 'b', 'c', 'b'], y: [1, null, 3, 7] }]).list.categories).toEqual(['b', 'c', 'a']);
    const sum = valueOrder({ categoryorder: 'sum ascending' }, [{ x: ['a', 'b', 'c'], y: [5, 1, 3] }, { x: ['c', 'd', 'a'], y: [-10, 2, 1] }]);
    expect(sum.list.categories).toEqual(['c', 'b', 'd', 'a']);
    // old index → new index, for columns already converted with the trace-order list
    expect(Array.from(sum.remap)).toEqual([3, 1, 0, 2]);
  });

  it('median sorts values as strings first, as Lib.median does', () => {
    // a: [10, 9, 100] sorts to ['10', '100', '9'] → median 100
    const r = valueOrder({ categoryorder: 'median ascending' }, [{ x: ['a', 'a', 'a', 'b', 'b', 'c'], y: [10, 9, 100, 3, 4, 50] }]);
    expect(r.list.categories).toEqual(['b', 'c', 'a']);
  });

  it('leaves non-value orders alone', () => {
    const list = new CategoryList(['x', 'y']);
    const r = new CategoryValueAggregator(list).finish('trace');
    expect(r.list).toBe(list);
    expect(Array.from(r.remap)).toEqual([0, 1]);
  });
});

describe('category ticks (axes.prepTicks / calcTicks / formatCategory)', () => {
  const names = (n: number) => Array.from({ length: n }, (_, i) => 'c' + i);
  const catAxis = (range: [number, number], length: number, categories: unknown[], extra: Partial<CategoryTickAxis> = {}): CategoryTickAxis => ({
    range,
    _length: length,
    nticks: 0,
    tickmode: 'auto',
    dtick: 1,
    tick0: 0,
    tickfont: { size: 12 },
    _categories: categories,
    ...extra,
  });
  const ticks = (ax: CategoryTickAxis) => {
    prepCategoryTicks(ax);
    const vals = calcCategoryTickValues(ax);
    return { dtick: ax.dtick, vals, labels: categoryTickLabels(ax, vals) };
  };
  const step = (from: number, to: number, by: number) => Array.from({ length: Math.floor((to - from) / by) + 1 }, (_, i) => from + i * by);

  it('labels every category when there is room', () => {
    const t = ticks(catAxis([-0.12852664576802508, 2.128526645768025], 540, ['a', 'b', 'c']));
    expect(t).toEqual({ dtick: 1, vals: [0, 1, 2], labels: ['a', 'b', 'c'] });
    const long = ['alpha', 'beta', 'gamma', 'delta', 'epsilon'];
    expect(ticks(catAxis([-0.25705329153605017, 4.25705329153605], 540, long)).labels).toEqual(long);
  });

  it('skips categories when there are too many to label (one per 1.2 x font size px)', () => {
    const c200 = names(200);
    const x = ticks(catAxis([-12.788401253918495, 211.7884012539185], 540, c200));
    expect(x.dtick).toBe(6);
    expect(x.vals).toEqual(step(0, 198, 6));
    expect(x.labels.slice(0, 3)).toEqual(['c0', 'c6', 'c12']);
    // 270px y axis
    const y = ticks(catAxis([-14.57643312101911, 213.5764331210191], 270, c200));
    expect(y.dtick).toBe(12);
    expect(y.vals).toEqual(step(0, 192, 12));
    const c45 = ticks(catAxis([-2.8275862068965516, 46.827586206896555], 540, names(45)));
    expect(c45.dtick).toBe(2);
    expect(c45.labels[c45.labels.length - 1]).toBe('c44');
    // a 20px tick font needs 24px per label
    const big = ticks(catAxis([-3.79153605015674, 62.791536050156736], 540, names(60), { tickfont: { size: 20 } }));
    expect(big.dtick).toBe(3);
    expect(big.vals).toEqual(step(0, 57, 3));
  });

  it('honours nticks', () => {
    const t = ticks(catAxis([-1.8636363636363638, 30.863636363636363], 540, names(30), { nticks: 5 }));
    expect(t.dtick).toBe(7);
    expect(t.labels).toEqual(['c0', 'c7', 'c14', 'c21', 'c28']);
  });

  it('never ticks past the ends of the category list', () => {
    const abcd = ['a', 'b', 'c', 'd'];
    expect(ticks(catAxis([1.5, 10], 540, abcd)).labels).toEqual(['c', 'd']);
    expect(ticks(catAxis([5, 10], 540, abcd)).vals).toEqual([]);
    expect(ticks(catAxis([3.1927899686520376, -0.1927899686520376], 540, abcd)).labels).toEqual(['d', 'c', 'b', 'a']);
    expect(ticks(catAxis([6, -3], 540, abcd))).toEqual({ dtick: 1, vals: [3, 2, 1, 0], labels: ['d', 'c', 'b', 'a'] });
  });

  it('labels positions without a category as blank', () => {
    const ax = catAxis([-0.5, 2.5], 540, ['only']);
    expect(categoryTickLabels(ax, [0, 1])).toEqual(['only', '']);
  });

  it('hover shows the category name', () => {
    expect(categoryHoverText({ _categories: ['a', 'b', 'c'] }, 1)).toBe('b');
    expect(categoryHoverText({ _categories: names(200) }, 57)).toBe('c57');
    expect(categoryHoverText({ _categories: ['lo', 'mid', 'hi'] }, 2)).toBe('hi');
    expect(categoryHoverText({ _categories: [true] }, 0)).toBe('true');
    expect(categoryHoverText({ _categories: ['a'] }, NaN)).toBe('');
  });
});

describe('category autorange and heatmaps', () => {
  it('autoranges on category indices like numbers', () => {
    // x = ['a', 'b', 'c'], lines+markers: ppad 3.75 + 5% of 540px
    const ex = scatterExtremes({ xmin: 0, xmax: 2, ymin: 0, ymax: 0 }, { markers: true, markerSize: 6, count: 3 });
    const r = getAutoRange([ex.x.min], [ex.x.max], { length: 540, type: 'category', rangemode: 'tozero' })!;
    expect(r[0]).toBeCloseTo(-0.12852664576802508, 12);
    expect(r[1]).toBeCloseTo(2.128526645768025, 12);
    // y = ['lo', 'mid', 'hi', 'mid'], lines only: y still gets the 5% pad
    const ey = scatterExtremes({ xmin: 0, xmax: 0, ymin: 0, ymax: 2 }, { markers: false, markerSize: 6, count: 4 });
    const ry = getAutoRange([ey.y.min], [ey.y.max], { length: 270, type: 'category' })!;
    expect(ry[0]).toBeCloseTo(-0.11111111111111112, 12);
    expect(ry[1]).toBeCloseTo(2.111111111111111, 12);
  });

  it('gives heatmaps one cell per axis category', () => {
    expect(heatmapBoundArray('category', [0, 1, 2], undefined, undefined, 3)).toEqual([-0.5, 0.5, 1.5, 2.5]);
    // categories ['a', 'b', 'c'] from an earlier scatter, heatmap x = ['b', 'a']:
    // z columns are reordered to the axis order, 'c' is a gap
    const list = new CategoryList(['a', 'b', 'c']);
    expect(Array.from(categoryGridMap(list, ['b', 'a']))).toEqual([1, 0, -1]);
    expect(Array.from(categoryGridMap(list, null))).toEqual([0, 1, 2]);
    expect(heatmapBoundArray('category', Array.from(list.indices(['b', 'a'])), undefined, undefined, list.length)).toEqual([-0.5, 0.5, 1.5, 2.5]);
  });
});

describe('axis type resolution for categories (axis_autotype)', () => {
  it('counts booleans as categories', () => {
    expect(axisType('x', [{ x: [true, false, true], y: [1, 2, 3] }], {})).toBe('category');
  });

  it("treats numeric strings as categories with autotypenumbers 'strict'", () => {
    expect(axisType('x', [{ x: ['1', '2', '3'], y: [1, 2, 3] }], {})).toBe('linear');
    expect(axisType('x', [{ x: ['1', '2', '3'], y: [1, 2, 3] }], { autotypenumbers: 'strict' })).toBe('category');
    expect(axisType('x', [{ x: ['1', '2', '3'], y: [1, 2, 3] }], { xaxis: { autotypenumbers: 'strict' } })).toBe('category');
  });

  it('needs more than twice as many category values as numbers', () => {
    expect(axisType('x', [{ x: ['b', 'a', '10', '9', 'B'] }], {})).toBe('linear');
    expect(axisType('x', [{ x: ['b', 'a', '10', 'c', 'B'] }], {})).toBe('category');
  });

  it('skips invisible and empty traces, and reports multicategory and log', () => {
    expect(axisType('x', [{ x: ['a', 'b'], visible: false }, { x: [1, 2] }], {})).toBe('linear');
    expect(axisType('x', [{ x: [] }, { x: ['a', 'b'] }], {})).toBe('category');
    expect(axisType('x', [{ x: [['a', 'a'], ['p', 'q']] }], {})).toBe('other');
    expect(resolveAxisType('y', [{ y: [1, 2] }], { yaxis: { type: 'log' } })).toBe('log');
    expect(resolveAxisType('x', [{ x: [1, 2] }], { xaxis: { type: 'category' } })).toBe('category');
    expect(axisType('y', [{ y: [1, 2] }], { yaxis: { type: 'log' } })).toBe('other');
  });
});

describe('category axis defaults and converters', () => {
  const measured = { width: 700, height: 450 };

  it('seeds the list from categoryarray and drops formats Plotly does not coerce', () => {
    const fl = supplyLayoutDefaults(
      { xaxis: { categoryarray: ['c', 'a'], tickformat: '.2f', hoverformat: '.1f', rangemode: 'tozero' } },
      measured,
      null,
      { x: 'category', y: 'linear' },
    );
    const xa = fl.xaxis;
    expect(xa.type).toBe('category');
    expect(xa.categoryorder).toBe('array');
    expect(xa.categoryarray).toEqual(['c', 'a']);
    expect(xa._categories).toEqual(['c', 'a']);
    expect(xa._categoriesMap.a).toBe(1);
    expect(xa.tickformat).toBe('');
    expect(xa.hoverformat).toBe('');
    expect(xa.rangemode).toBe('normal');
    // non-category axes have an empty list, as after Plotly's calc
    expect(fl.yaxis._categories).toEqual([]);
    expect(fl.yaxis.categoryorder).toBeUndefined();
  });

  it('converts between categories, indices and pixels', () => {
    const fl = supplyLayoutDefaults({ xaxis: { range: [-0.5, 2.5] } }, measured, null, { x: 'category', y: 'linear' });
    const xa = fl.xaxis;
    expect(xa.range).toEqual([-0.5, 2.5]);
    expect(xa.autorange).toBe(false);
    // d2c / d2l add categories (setCategoryIndex)
    expect(xa.d2c('p')).toBe(0);
    expect(xa.d2l('q')).toBe(1);
    expect(xa._categories).toEqual(['p', 'q']);
    expect(xa.l2d(1)).toBe('q');
    expect(xa.c2d(0.4)).toBe('p');
    expect(xa.r2l('q')).toBe(1);
    expect(xa.r2l(1.5)).toBe(1.5);
    expect(xa.c2l(1)).toBe(1);
    setScale(xa, fl._size);
    expect(xa.c2p(-0.5)).toBe(0);
    expect(xa.d2p('q')).toBe(xa.l2p(1));
    // unknown names land mid-range (r2c → fraction2r(0.5))
    expect(xa.d2p('nope')).toBe(xa.l2p(1));
    expect(xa.p2d(xa.l2p(1.2))).toBe('q');
    expect(xa.p2c(xa.l2p(2))).toBeCloseTo(2, 10);
  });

  it('follows the list set from the data, also across re-layouts', () => {
    const list = buildCategories({ categoryorder: 'trace' }, [{ values: ['x', 'y', 'z'] }]);
    const fl = supplyLayoutDefaults({}, measured, null, { x: 'category', y: 'linear' });
    setAxisCategories(fl.xaxis, list);
    expect(fl.xaxis._categories).toEqual(['x', 'y', 'z']);
    expect(fl.xaxis.l2d(2)).toBe('z');
    // resize-style re-layout: pass the list back in
    const again = supplyLayoutDefaults({}, measured, null, { x: 'category', y: 'linear' }, false, { x: list });
    expect(again.xaxis._categoryList).toBe(list);
    expect(again.xaxis.d2c('y')).toBe(1);
    // the full axis works with the category tick functions
    again.xaxis.range = [-0.2, 2.2];
    setScale(again.xaxis, again._size);
    prepCategoryTicks(again.xaxis);
    expect(categoryTickLabels(again.xaxis, calcCategoryTickValues(again.xaxis))).toEqual(['x', 'y', 'z']);
  });
});

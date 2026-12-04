/**
 * Histogram traces (src/layout/histogram.ts) against real Plotly 4.3.1. The
 * fixtures in test/fixtures/histogram were recorded by
 * bench/gen-fixtures-histogram.mjs (same recorder as the bar fixtures): bins
 * and bin groups in fullData, calcdata (sizes after histfunc / histnorm /
 * cumulative, ph0 / ph1 hover spans, pts), extremes, bar paths, hover and
 * event data, and histogram2d grids.
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureSuite } from './fixtures/bar/harness';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures/histogram');

fixtureSuite('histogram', FIXTURES, 25);

import { describe, expect, it } from 'vitest';
import { supplyBarLayoutDefaults, type BarAxis } from '../src/layout/bar';
import { barLikeCrossTraceDefaults, calcBarSubplot, histExtras, supplyHistogramDefaults } from '../src/layout/histogram';
import { CategoryList } from '../src/layout/category';
import { setAxisCategories, supplyLayoutDefaults, type FullAxis } from '../src/layout/defaults';

function histogramOf(traceIn: Record<string, any>, xType: 'linear' | 'date' = 'linear') {
  const full = supplyLayoutDefaults({ width: 700, height: 450 }, { width: 700, height: 450 }, null, { x: xType, y: 'linear' });
  setAxisCategories(full.xaxis, new CategoryList());
  setAxisCategories(full.yaxis, new CategoryList());
  const types = { x: xType, y: 'linear' };
  const tr = supplyHistogramDefaults(traceIn, { index: 0, defaultColor: '#1f77b4', dataLength: 1 });
  const layout = supplyBarLayoutDefaults({}, [tr], types)!;
  const { alignmentOpts, binOpts } = barLikeCrossTraceDefaults([tr], layout, types);
  const res = calcBarSubplot([tr], full.xaxis as FullAxis & BarAxis, full.yaxis as FullAxis & BarAxis, layout, alignmentOpts, binOpts);
  return { trace: tr, cd: res.calcdata[0]! };
}

function seeded(n: number, seed: number): number[] {
  let s = seed;
  const out: number[] = [];
  for (let i = 0; i < n; i += 2) {
    const u = 1 - ((s = (Math.imul(s, 1103515245) + 12345) >>> 0) / 4294967296);
    const v = (s = (Math.imul(s, 1103515245) + 12345) >>> 0) / 4294967296;
    const m = Math.sqrt(-2 * Math.log(u));
    out.push(m * Math.cos(2 * Math.PI * v), m * Math.sin(2 * Math.PI * v));
  }
  return out.slice(0, n);
}

describe('histogram: beyond the fixtures', () => {
  it('Float64Array samples bin exactly like plain arrays (large-n autobin path)', () => {
    const vals = seeded(200_000, 3).map((v, i) => (i % 1000 === 0 ? NaN : v));
    const a = histogramOf({ type: 'histogram', x: vals });
    const b = histogramOf({ type: 'histogram', x: Float64Array.from(vals) });
    expect(b.trace.xbins).toEqual(a.trace.xbins);
    expect(Array.from(b.cd.s)).toEqual(Array.from(a.cd.s));
    expect(Array.from(b.cd.p)).toEqual(Array.from(a.cd.p));
    let total = 0;
    for (let i = 0; i < a.cd.length; i++) total += a.cd.s[i];
    expect(total).toBe(200_000 - 200);
  });

  it('numeric ms samples on a date axis: typed and plain arrays agree', () => {
    const t0 = Date.UTC(2021, 5, 1);
    const vals = seeded(20_000, 5).map((v) => t0 + Math.round(v * 30 * 86400000));
    const a = histogramOf({ type: 'histogram', x: vals }, 'date');
    const b = histogramOf({ type: 'histogram', x: Float64Array.from(vals) }, 'date');
    expect(b.trace.xbins).toEqual(a.trace.xbins);
    expect(Array.from(b.cd.s)).toEqual(Array.from(a.cd.s));
  });

  it('bins 2M samples in O(n) (generous bound; Node timings are in the report)', () => {
    const vals = Float64Array.from(seeded(2_000_000, 9));
    const t = performance.now();
    const { cd } = histogramOf({ type: 'histogram', x: vals });
    expect(performance.now() - t).toBeLessThan(3000);
    expect(histExtras(cd)!.binOf.length).toBe(2_000_000);
  });

  it('lists what this port does not draw (capability fallback)', () => {
    const t = supplyHistogramDefaults(
      { type: 'histogram', x: [1, 2], texttemplate: '%{y}', error_y: { value: 1 }, marker: { pattern: { shape: 'x' } } },
      { index: 0, defaultColor: '#1f77b4', dataLength: 1 },
    );
    expect(t._unsupported.sort()).toEqual(['error_y', 'marker.pattern', 'text']);
  });
});

describe('histogram: defaults edge cases', () => {
  const opts = { index: 0, defaultColor: '#1f77b4', dataLength: 1 };
  const types = { x: 'linear', y: 'linear' };

  it('marker.cornerradius: null takes layout.barcornerradius (Lib.coerce reads null as unset)', () => {
    const t = supplyHistogramDefaults({ type: 'histogram', x: [1, 2, 2, 3], marker: { cornerradius: null } }, opts);
    const layout = supplyBarLayoutDefaults({ barcornerradius: 4 }, [t], types)!;
    barLikeCrossTraceDefaults([t], layout, types);
    expect(t.marker.cornerradius).toBe(4);
    expect(t._unsupported).toContain('marker.cornerradius');
  });

  it('cleanData: autobinx true drops xbins (and itself) without touching the input', () => {
    const input = { type: 'histogram', x: [1, 2, 2, 3, 7], autobinx: true, xbins: { start: 0, end: 1, size: 0.1 } };
    const t = supplyHistogramDefaults(input, opts);
    expect(t.autobinx).toBeUndefined();
    const layout = supplyBarLayoutDefaults({}, [t], types)!;
    barLikeCrossTraceDefaults([t], layout, types);
    expect(t.nbinsx).toBe(0);
    expect(input.xbins).toEqual({ start: 0, end: 1, size: 0.1 });
    expect(input.autobinx).toBe(true);
  });
});

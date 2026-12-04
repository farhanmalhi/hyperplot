/**
 * Bar traces (src/layout/bar.ts) against real Plotly 4.3.1. The fixtures in
 * test/fixtures/bar were recorded by bench/gen-fixtures-bar.mjs from
 * plotly.js-dist-min 4.3.1 in Chromium (700x450 figures): full trace and
 * layout attributes, gd.calcdata after crossTraceCalc, trace._extremes, the
 * bars' path `d` and styles, and Plotly.Fx.hover results (gd._hoverdata).
 * The comparison harness is shared with histogram.test.ts.
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { fixtureSuite } from './fixtures/bar/harness';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures/bar');

fixtureSuite('bar', FIXTURES, 25);

import {
  barCalc,
  barRect,
  barRects,
  makeCalcdata,
  numericDateConverter,
  supplyBarDefaults,
  barAxisType,
  type BarAxis,
} from '../src/layout/bar';
import { supplyHistogramDefaults, supplyHistogram2dDefaults } from '../src/layout/histogram';
import { dateTime2ms } from '../src/layout/dates';
import { CategoryList } from '../src/layout/category';
import { setAxisCategories, supplyLayoutDefaults, type FullAxis } from '../src/layout/defaults';

function axes(types: { x: 'linear' | 'date' | 'log' | 'category'; y: 'linear' | 'date' | 'log' | 'category' }) {
  const full = supplyLayoutDefaults({ width: 700, height: 450 }, { width: 700, height: 450 }, null, types);
  setAxisCategories(full.xaxis, new CategoryList());
  setAxisCategories(full.yaxis, new CategoryList());
  return { xa: full.xaxis as FullAxis & BarAxis, ya: full.yaxis as FullAxis & BarAxis };
}
const opts = { index: 0, defaultColor: '#1f77b4', dataLength: 1 };

describe('bar: numeric dates', () => {
  it('numericDateConverter matches the date axis d2c (dateTime2ms) exactly', () => {
    const { xa } = axes({ x: 'date', y: 'linear' });
    const conv = numericDateConverter(xa);
    const r = (() => {
      let s = 7;
      return () => ((s = (Math.imul(s, 1103515245) + 12345) >>> 0) / 4294967296);
    })();
    const vals: number[] = [NaN, Infinity, -Infinity, 0, -0, 5, 10, 99, 100, 999, 1000, 2024, 9999, 10000, -1000, -9999, -10000, 12.5, 2024.5, -0.04, -0.06, 0.05, 1e15, 8.64e15, 9e15, -8.64e15, 1e20];
    // a 1-minute grid over two years (crosses the local DST changes), plus random values across eras
    const t0 = Date.UTC(2023, 0, 1);
    for (let t = t0; t < t0 + 2 * 365 * 86400000; t += 60000) vals.push(t, t + 0.04, t - 0.06, t + 29999.95);
    for (let i = 0; i < 200000; i++) vals.push((r() - 0.5) * 2 * 3e14 + r(), Math.round((r() - 0.2) * 4e12));
    let bad = 0;
    for (const v of vals) {
      const a = conv(v);
      const b = dateTime2ms(v);
      if (!(a === b || (Number.isNaN(a) && Number.isNaN(b)))) bad++;
    }
    expect(bad).toBe(0);
  });

  it('makeCalcdata: typed and plain arrays of numbers on a date axis agree', () => {
    const { xa } = axes({ x: 'date', y: 'linear' });
    const t0 = Date.UTC(2020, 2, 1);
    const plainVals = Array.from({ length: 5000 }, (_, i) => t0 + i * 3_600_000 * 7.3 + (i % 3) * 0.1);
    const typed = Float64Array.from(plainVals);
    const a = makeCalcdata(xa, { _length: 5000, x: typed }, 'x');
    const b = makeCalcdata(xa, { _length: 5000, x: plainVals }, 'x');
    const c = Float64Array.from(plainVals, (v) => xa.d2c(v));
    expect(Array.from(a)).toEqual(Array.from(c));
    expect(Array.from(b)).toEqual(Array.from(c));
  });
});

describe('bar: defaults beyond the fixtures', () => {
  it('lists what this port does not draw (capability fallback)', () => {
    const t = supplyBarDefaults(
      {
        type: 'bar',
        y: [1, 2],
        text: ['a', 'b'],
        error_y: { array: [1, 1] },
        marker: { pattern: { shape: '/' }, cornerradius: 4 },
        xperiod: 'M1',
        selectedpoints: [0],
        xaxis: 'x2',
        xcalendar: 'chinese',
        cliponaxis: false,
      },
      opts,
    );
    expect(t._unsupported.sort()).toEqual(['cliponaxis', 'error_y', 'marker.pattern', 'selectedpoints', 'text', 'xaxis', 'xcalendar', 'xperiod'].sort());
    // texttemplate without text, and text hidden by textposition 'none'
    expect(supplyBarDefaults({ type: 'bar', y: [1], texttemplate: '%{y}' }, opts)._unsupported).toEqual(['text']);
    expect(supplyBarDefaults({ type: 'bar', y: [1], text: 'x', textposition: 'none' }, opts)._unsupported).toEqual([]);
  });

  it('marker.coloraxis (and marker.line.coloraxis) is unsupported: the scale lives in layout.coloraxis', () => {
    const t = supplyBarDefaults({ type: 'bar', y: [1, 2], marker: { color: [1, 5], coloraxis: 'coloraxis', line: { coloraxis: 'coloraxis2' } } }, opts);
    expect(t._unsupported.sort()).toEqual(['marker.coloraxis', 'marker.line.coloraxis']);
    expect(supplyBarDefaults({ type: 'bar', y: [1], marker: { color: 'red' } }, opts)._unsupported).toEqual([]);
  });

  it('hoverinfo follows the input visibility, as plots.supplyTraceDefaults', () => {
    const one = { ...opts, dataLength: 1 };
    // emptied by the module: still coerced by data length
    expect(supplyBarDefaults({ type: 'bar', x: [], y: [] }, one).hoverinfo).toBe('x+y+z+text');
    expect(supplyBarDefaults({ type: 'bar', x: [], y: [] }, { ...opts, dataLength: 2 }).hoverinfo).toBe('all');
    expect(supplyHistogramDefaults({ type: 'histogram', x: [] }, one).hoverinfo).toBe('x+y+z+text');
    expect(supplyHistogram2dDefaults({ type: 'histogram2d', x: [], y: [] }, one).hoverinfo).toBe('x+y+z+text');
    // input visible:false never gets the key
    expect(supplyBarDefaults({ type: 'bar', visible: false, x: [1] }, one).hoverinfo).toBeUndefined();
  });

  it('barAxisType: the histogram count axis is linear whatever its data', () => {
    const data = [{ type: 'histogram', visible: true, orientation: 'v', x: ['a', 'b'], y: ['p', 'q'] }];
    expect(barAxisType('x', data, {})).toBe('category');
    expect(barAxisType('y', data, {})).toBe('linear');
    expect(barAxisType('y', data, { yaxis: { type: 'log' } })).toBe('log');
    expect(barAxisType('x', [{ type: 'bar', visible: true, x0: '2024-01-01', y: [1] }], {})).toBe('date');
  });
});

describe('bar: typed arrays and pixel helpers', () => {
  it('barCalc reads typed arrays like plain arrays', () => {
    const { xa, ya } = axes({ x: 'linear', y: 'linear' });
    const y = [3, -1, 2.5, NaN, 7];
    const a = barCalc(supplyBarDefaults({ type: 'bar', y }, opts), xa, ya);
    const b = barCalc(supplyBarDefaults({ type: 'bar', y: Float64Array.from(y) }, opts), xa, ya);
    expect(Array.from(b.s)).toEqual(Array.from(a.s));
    expect(Array.from(b.p)).toEqual(Array.from(a.p));
  });

  it('barRects packs barRect corners (NaN for blank bars); staticPlot skips rounding', () => {
    const { xa, ya } = axes({ x: 'linear', y: 'linear' });
    xa.range = [-1, 4];
    ya.range = [0, 10];
    xa._m = 108;
    xa._b = 108;
    ya._m = -27;
    ya._b = 270;
    const t = supplyBarDefaults({ type: 'bar', y: [3, 0, 7.3] }, opts);
    const cd = barCalc(t, xa, ya);
    for (let i = 0; i < 3; i++) {
      cd.p0[i] = i - 0.4;
      cd.p1[i] = i + 0.4;
      cd.s0[i] = 0;
      cd.s1[i] = cd.s[i];
    }
    const o = { bargap: 0.2, bargroupgap: 0 };
    const rects = barRects(cd, xa, ya, o);
    expect(Number.isNaN(rects[4])).toBe(true);
    const r2 = barRect(cd, 2, xa, ya, o);
    expect([rects[8], rects[9], rects[10], rects[11]]).toEqual([r2.x0, r2.x1, r2.y0, r2.y1].map(Math.fround));
    expect(barRect(cd, 1, xa, ya, { ...o, staticPlot: true }).path).toBe('M0,0Z');
  });
});

describe('bar: string entries in width/offset/base arrays', () => {
  it('are listed as unsupported so the manifest falls back', () => {
    const t = supplyBarDefaults({ type: 'bar', x: [1, 2, 3], y: [1, 2, 3], width: ['0.3', 0.5, '1'], offset: ['-0.2', 0, 0.1] }, { index: 0, defaultColor: '#1f77b4', dataLength: 3 } as never);
    expect(t._unsupported).toEqual(expect.arrayContaining(['width (string entries)', 'offset (string entries)']));
    const ok = supplyBarDefaults({ type: 'bar', x: [1, 2, 3], y: [1, 2, 3], width: [0.3, 0.5, 1] }, { index: 0, defaultColor: '#1f77b4', dataLength: 3 } as never);
    expect(ok._unsupported).toEqual([]);
  });
});

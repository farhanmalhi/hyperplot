import { describe, expect, it } from 'vitest';
import { getAutoRange, scatterExtremes } from '../src/layout/autorange';

describe('autorange (plotly.js getAutoRange)', () => {
  it('pads markers by 5% of the axis plus the marker radius', () => {
    const ex = scatterExtremes({ xmin: 0, xmax: 10, ymin: 0, ymax: 10 }, { markers: true, markerSize: 6, count: 100 });
    const r = getAutoRange([ex.x.min], [ex.x.max], { length: 500 })!;
    const pad = 0.05 * 500 + 3.75;
    const m = 10 / (500 - 2 * pad);
    expect(r[0]).toBeCloseTo(-m * pad, 10);
    expect(r[1]).toBeCloseTo(10 + m * pad, 10);
  });

  it('keeps lines-only x tight and y padded', () => {
    const ex = scatterExtremes({ xmin: 0, xmax: 10, ymin: 0, ymax: 10 }, { markers: false, markerSize: 6, count: 100 });
    expect(getAutoRange([ex.x.min], [ex.x.max], { length: 500 })).toEqual([0, 10]);
    const y = getAutoRange([ex.y.min], [ex.y.max], { length: 500 })!;
    expect(y[0]).toBeLessThan(0);
  });

  it('uses the big-data marker pad above 1e5 points', () => {
    const small = scatterExtremes({ xmin: 0, xmax: 1, ymin: 0, ymax: 1 }, { markers: true, markerSize: 6, count: 99_999 });
    const big = scatterExtremes({ xmin: 0, xmax: 1, ymin: 0, ymax: 1 }, { markers: true, markerSize: 6, count: 100_000 });
    expect(small.x.min.pad).toBe(3.75);
    expect(big.x.min.pad).toBe(6);
  });

  it('expands a single value by ±1', () => {
    expect(getAutoRange([{ val: 5, pad: 0, extrapad: false }], [{ val: 5, pad: 0, extrapad: false }], { length: 400 })).toEqual([4, 6]);
  });

  it('supports tozero and reversed', () => {
    const r = getAutoRange([{ val: 2, pad: 0, extrapad: false }], [{ val: 8, pad: 0, extrapad: false }], { length: 400, rangemode: 'tozero', reversed: true });
    expect(r).toEqual([8, 0]);
  });
});

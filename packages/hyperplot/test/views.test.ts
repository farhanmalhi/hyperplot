import { describe, expect, it } from 'vitest';
import { deviceRect, glPlotRect, regionOffset, regionViewport, sizeClass, subplotKey, subplotKeys, traceView, type ViewLike } from '../src/worker/views';

const base: ViewLike = { width: 700, height: 450, dpr: 2, plot: { x: 80, y: 100, w: 540, h: 270 }, xr: [0, 10], yr: [5, 0] };
const multi: ViewLike = {
  ...base,
  axes: {
    x: { offset: 80, length: 250, r: [0, 5] },
    x2: { offset: 370, length: 250, r: [10, 0] },
    y: { offset: 100, length: 130, r: [1, 3] },
    y2: { offset: 270.5, length: 100, r: [-1, 1] },
  },
};

describe('traceView', () => {
  it('is the identity without axes', () => {
    expect(traceView(base, 'x2', 'y3')).toBe(base);
  });
  it('builds the subplot view from the axes, reversed ranges kept', () => {
    const v = traceView(multi, 'x2', 'y2')!;
    expect(v.plot).toEqual({ x: 370, y: 270.5, w: 250, h: 100 });
    expect(v.xr).toEqual([10, 0]);
    expect(v.yr).toEqual([-1, 1]);
    expect(v.axes).toBeUndefined();
    expect(v.width).toBe(700);
    expect(v.dpr).toBe(2);
  });
  it('defaults to x / y', () => {
    expect(traceView(multi)!.plot).toEqual({ x: 80, y: 100, w: 250, h: 130 });
  });
  it('returns null for a missing axis', () => {
    expect(traceView(multi, 'x3', 'y')).toBeNull();
    expect(traceView(multi, 'x', 'y9')).toBeNull();
  });
  it('keeps identity stable through the cache', () => {
    const cache = new Map<string, ViewLike>();
    expect(traceView(multi, 'x', 'y2', cache)).toBe(traceView(multi, 'x', 'y2', cache));
    expect(cache.size).toBe(1);
    expect(traceView(multi, 'x', 'y2')).not.toBe(traceView(multi, 'x', 'y2'));
  });
});

describe('subplot keys', () => {
  it('changes with range, rect and dpr only', () => {
    const k = subplotKey(base);
    expect(subplotKey({ ...base, width: 999 })).toBe(k);
    expect(subplotKey({ ...base, xr: [0, 11] })).not.toBe(k);
    expect(subplotKey({ ...base, plot: { ...base.plot, w: 541 } })).not.toBe(k);
    expect(subplotKey({ ...base, dpr: 1 })).not.toBe(k);
  });
  it('keys one implicit xy without axes and each laid-out subplot with them', () => {
    expect(Object.keys(subplotKeys(base))).toEqual(['xy']);
    const keys = subplotKeys(multi, ['xy', 'xy2', 'x2y', 'x3y']);
    expect(Object.keys(keys)).toEqual(['xy', 'xy2', 'x2y']);
    const panned = { ...multi, axes: { ...multi.axes!, y2: { ...multi.axes!.y2, r: [0, 2] as [number, number] } } };
    const after = subplotKeys(panned, ['xy', 'xy2', 'x2y']);
    expect(after.xy).toBe(keys.xy);
    expect(after.x2y).toBe(keys.x2y);
    expect(after.xy2).not.toBe(keys.xy2);
  });
});

describe('device snapping', () => {
  it('rounds both edges so neighbours tile without seams', () => {
    const a = deviceRect({ x: 10.3, y: 0, w: 100.2, h: 50 }, 1.5);
    const b = deviceRect({ x: 110.5, y: 0, w: 50, h: 50 }, 1.5);
    expect(a.x + a.w).toBe(b.x);
  });
  it('matches the renderer plotViewport formula', () => {
    const r = { x: 80.4, y: 100.6, w: 250.3, h: 130.2 };
    const d = 2;
    const x = Math.round(r.x * d);
    const top = Math.round(r.y * d);
    expect(deviceRect(r, d)).toEqual({ x, y: top, w: Math.round((r.x + r.w) * d) - x, h: Math.round((r.y + r.h) * d) - top });
  });
  it('places a plot inside a region layer', () => {
    const layer = { x: 10.25, y: 20.25, w: 100, h: 60 };
    const vp = regionViewport(layer, layer, 2, 160);
    expect(vp.x).toBe(0);
    expect(vp.w).toBe(200);
    expect(vp.h).toBe(120);
    expect(vp.y).toBe(160 - 120);
    const inner = regionViewport({ x: 30, y: 30, w: 20, h: 10 }, layer, 2, 160);
    expect(inner.x).toBe(60 - Math.round(10.25 * 2));
  });
  it('offsets the canvas by the snapping residue', () => {
    expect(regionOffset({ x: 10.25, y: 3, w: 1, h: 1 }, 2)).toEqual({ x: Math.round(20.5) / 2 - 10.25, y: 0 });
  });
  it('rounds canvas sizes up to 128 classes', () => {
    expect(sizeClass(1)).toBe(128);
    expect(sizeClass(128)).toBe(128);
    expect(sizeClass(129)).toBe(256);
  });
});

describe('glPlotRect (Plotly scattergl viewport truncation)', () => {
  it('keeps whole-device-pixel rects', () => {
    expect(glPlotRect({ x: 80, y: 100, w: 540, h: 270 }, 450, 2)).toEqual({ x: 80, y: 100, w: 540, h: 270 });
  });

  it('truncates the fractional edges of a grid cell from the bottom-left, as WebGL does', () => {
    // 2x2 grid in 700x450: the bottom row spans y = 258.8235..370 (CSS), height 111.1764...
    const r = glPlotRect({ x: 80, y: 258.82352941176475, w: 240.00000000000003, h: 111.17647058823529 }, 450, 2);
    // device: y from the bottom = 160 exactly, height trunc(222.35) = 222: top = 900 - 160 - 222
    expect(r).toEqual({ x: 80, y: 518 / 2, w: 240, h: 111 });
    // the top row: bottom edge at 477.65 -> 477, height 222: top = 900 - 477 - 222 = 201
    const top = glPlotRect({ x: 80, y: 100, w: 240, h: 111.17647058823529 }, 450, 2);
    expect(top).toEqual({ x: 80, y: 201 / 2, w: 240, h: 111 });
  });

  it('is not thrown by products that are whole numbers up to rounding', () => {
    const r = glPlotRect({ x: 0.55 * 540 + 80, y: 100, w: 0.45 * 540, h: 270 }, 450, 2);
    expect(r.x).toBe(377);
    expect(r.w).toBe(243);
  });
});

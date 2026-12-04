import { describe, expect, it } from 'vitest';
import { insetFallback, layerEntries, MAX_LAYERS, planLayers, unionClipPath } from '../src/engine/layers';
import { paintOrder, type OrderTrace } from '../src/engine/order';
import { layoutSubplots } from '../src/layout/subplots';

const t = (type: string, xaxis = 'x', yaxis = 'y', extra: object = {}): OrderTrace => ({ type, visible: true, xaxis, yaxis, _length: 3, ...extra });
const pts = { x: [1, 2, 3], y: [1, 2, 3] };
const fit = (layout: object, fd: OrderTrace[]) => {
  const data = fd.map((d) => ({ ...pts, xaxis: d.xaxis, yaxis: d.yaxis }));
  const fl = layoutSubplots({ showlegend: false, ...layout }, data, { measured: { width: 700, height: 450 } });
  const order = paintOrder(fl, fd);
  return { fl, order, layers: planLayers(fl, fd, order) };
};

describe('planLayers', () => {
  it('single subplot is one chart layer with the subplot rect', () => {
    const fd = [t('scatter'), t('scattergl')];
    const { fl, layers } = fit({}, fd);
    expect(layers).toHaveLength(1);
    expect(layers[0]).toMatchObject({ index: 0, mode: 'chart', subplot: 'xy', traces: [0, 1] });
    expect(layers[0].rect).toEqual(fl._plots.xy.rect);
  });
  it('no traces is one chart layer over the plot area', () => {
    const { fl, layers } = fit({}, []);
    expect(layers).toEqual([{ index: 0, mode: 'chart', subplot: null, rect: { x: fl._size.l, y: fl._size.t, w: fl._size.w, h: fl._size.h }, traces: [] }]);
  });
  it('a 2x2 grid gives one region layer per subplot', () => {
    const fd = [t('scatter'), t('scatter', 'x2', 'y2'), t('scattergl', 'x3', 'y3'), t('scatter', 'x4', 'y4')];
    const { fl, layers } = fit({ grid: { rows: 2, columns: 2, pattern: 'independent' } }, fd);
    expect(layers.map((l) => [l.mode, l.subplot, l.traces])).toEqual([
      ['region', 'xy', [0]],
      ['region', 'x2y2', [1]],
      ['region', 'x4y4', [3]],
      ['region', 'x3y3', [2]],
    ]);
    for (const l of layers) expect(l.rect).toEqual(fl._plots[l.subplot!].rect);
    expect(layers.map((l) => l.index)).toEqual([0, 1, 2, 3]);
  });
  it('heatmap on y2 under scattergl on y gives [xy2][xy]', () => {
    const fd = [t('scattergl'), t('heatmap', 'x', 'y2')];
    const { layers } = fit({ yaxis2: { overlaying: 'y' } }, fd);
    expect(layers.map((l) => [l.subplot, l.traces])).toEqual([['xy2', [1]], ['xy', [0]]]);
  });
  it('merges consecutive traces of one subplot and re-enters a subplot after others', () => {
    const fd = [t('scatter'), t('scatter', 'x', 'y2'), t('scattergl'), t('scatter')];
    const { layers } = fit({ yaxis2: { overlaying: 'y' } }, fd);
    expect(layers.map((l) => [l.subplot, l.traces])).toEqual([['xy', [0, 3]], ['xy2', [1]], ['xy', [2]]]);
  });
  it('collapses to one chart layer beyond MAX_LAYERS', () => {
    const n = MAX_LAYERS + 1;
    const fd: OrderTrace[] = [];
    const layout: Record<string, object> = {};
    for (let i = 0; i < n; i++) {
      const s = i === 0 ? '' : String(i + 1);
      fd.push(t('scatter', 'x' + s, 'y' + s));
      if (i) layout['xaxis' + s] = { domain: [0, 1], anchor: 'y' + s };
    }
    const { fl, layers } = fit({ grid: { rows: n, columns: 1, pattern: 'independent' } }, fd);
    expect(layers).toHaveLength(1);
    expect(layers[0]).toMatchObject({ mode: 'chart', subplot: null });
    expect(layers[0].traces).toHaveLength(n);
    expect(unionClipPath(fl)).toMatch(/^path\('(M[^Z]*Z){33}'\)$/);
    expect(layers[0].rect.h).toBeGreaterThan(fl._plots.xy.rect.h);
  });
  it('entries follow subplot changes', () => {
    expect(layerEntries([t('a'), t('a', 'x', 'y2')], [0, 0, 1, 0]).map((e) => [e.subplot, e.traces])).toEqual([['xy', [0, 0]], ['xy2', [1]], ['xy', [0]]]);
  });
});

describe('insetFallback', () => {
  const layout = { xaxis2: { domain: [0.6, 0.95], anchor: 'y2' }, yaxis2: { domain: [0.6, 0.95], anchor: 'x2' } };
  it('falls back when the lower subplot has SVG-pass traces', () => {
    const fd = [t('scatter'), t('scatter', 'x2', 'y2')];
    expect(insetFallback(fit(layout, fd).fl, fd)).toMatch(/inset/);
  });
  it('accelerates when the lower subplot only has scattergl traces', () => {
    const fd = [t('scattergl'), t('scatter', 'x2', 'y2')];
    expect(insetFallback(fit(layout, fd).fl, fd)).toBeNull();
  });
  it('ignores adjacent grid cells and overlays', () => {
    const fd = [t('scatter'), t('scatter', 'x2', 'y2'), t('scatter', 'x', 'y3')];
    const g = fit({ grid: { rows: 1, columns: 2, pattern: 'independent' }, yaxis3: { overlaying: 'y' } }, fd);
    expect(insetFallback(g.fl, fd)).toBeNull();
  });
  it('treats exactly touching rects as not overlapping', () => {
    const fd = [t('scatter'), t('scatter', 'x2', 'y2')];
    const touching = { xaxis: { domain: [0, 0.5] }, xaxis2: { domain: [0.5, 1], anchor: 'y2' }, yaxis: { domain: [0, 1] }, yaxis2: { domain: [0, 1], anchor: 'x2' } };
    const g = fit(touching, fd);
    const a = g.fl._plots.xy.rect;
    const b = g.fl._plots.x2y2.rect;
    expect(a.x + a.w).toBeCloseTo(b.x, 6);
    expect(insetFallback(g.fl, fd)).toBeNull();
  });
  it('counts overlays of the lower subplot as part of it', () => {
    const fd = [t('scattergl'), t('scatter', 'x', 'y2'), t('scatter', 'x2', 'y3')];
    const l = { yaxis2: { overlaying: 'y' }, xaxis2: { domain: [0.6, 0.95], anchor: 'y3' }, yaxis3: { domain: [0.6, 0.95], anchor: 'x2' } };
    expect(insetFallback(fit(l, fd).fl, fd)).toMatch(/inset/);
  });
});

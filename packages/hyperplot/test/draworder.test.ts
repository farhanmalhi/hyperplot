/**
 * Paint order (src/engine/order.ts) against the orders real plotly.js 4.3.1
 * produced: SVG DOM order + regl draw order (bench/gen-fixtures-draworder.mjs).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { GL_RANK, LAYER_RANK, layerRank, paintOrder, type OrderTrace } from '../src/engine/order';
import { layoutSubplots, type SubplotLayout } from '../src/layout/subplots';

const DIR = join(fileURLToPath(new URL('.', import.meta.url)), 'fixtures/draworder');

interface Fixture {
  name: string;
  description: string;
  measured: { width: number; height: number };
  input: { data: Record<string, any>[]; layout: Record<string, any> };
  plotly: {
    _subplots: { cartesian: string[] };
    plots: Record<string, { xaxis: string; yaxis: string; mainplot: string | null; overlays: string[] }>;
    fd: (OrderTrace & { index: number })[];
    svgOrder: number[];
    glOrder: number[];
    order: number[];
  };
}

const fixtures: Fixture[] = readdirSync(DIR)
  .filter((f) => f.endsWith('.json'))
  .sort()
  .map((f) => JSON.parse(readFileSync(join(DIR, f), 'utf8')));

describe('paintOrder against Plotly 4.3.1', () => {
  it('has fixtures', () => expect(fixtures.length).toBeGreaterThanOrEqual(10));
  for (const fx of fixtures) {
    describe(fx.name, () => {
      const fl = layoutSubplots(fx.input.layout, fx.input.data, { measured: fx.measured }) as SubplotLayout;
      it('has Plotly subplots and overlays', () => {
        expect(fl._subplots.cartesian).toEqual(fx.plotly._subplots.cartesian);
        for (const id of fl._subplots.cartesian) {
          expect(fl._plots[id].mainplot ?? null).toBe(fx.plotly.plots[id].mainplot);
          expect(fl._plots[id].overlays).toEqual(fx.plotly.plots[id].overlays);
        }
      });
      it('paints in Plotly order', () => {
        expect(paintOrder(fl, fx.plotly.fd)).toEqual(fx.plotly.order);
      });
    });
  }
});

describe('paintOrder rules', () => {
  const fl = layoutSubplots({ yaxis2: { overlaying: 'y' } }, [{ x: [1], y: [1] }, { x: [1], y: [1], yaxis: 'y2' }]);
  const t = (type: string, yaxis = 'y', extra: object = {}): OrderTrace => ({ type, visible: true, xaxis: 'x', yaxis, _length: 3, ...extra });
  it('leaves out hidden traces and gives empty scattergl no slot', () => {
    expect(paintOrder(fl, [t('scatter', 'y', { visible: 'legendonly' }), t('scattergl', 'y', { _length: 0 }), t('scatter', 'y', { visible: false }), t('scatter')])).toEqual([3]);
  });
  it('keeps an empty scattergl trace out of the GL subplot order but draws it with its subplot', () => {
    // trace 0 is empty and on y2; trace 1 (y) takes the first slot; trace 2 (y2) makes the second
    expect(paintOrder(fl, [t('scattergl', 'y2', { _length: 0 }), t('scattergl'), t('scattergl', 'y2')])).toEqual([1, 0, 2]);
  });
  it('orders layer classes then index inside a subplot', () => {
    expect(paintOrder(fl, [t('scatter'), t('box'), t('bar'), t('heatmap'), t('histogram')])).toEqual([3, 2, 4, 1, 0]);
  });
  it('paints overlays after the main subplot regardless of index', () => {
    expect(paintOrder(fl, [t('scatter', 'y2'), t('heatmap', 'y2'), t('scatter')])).toEqual([2, 1, 0]);
  });
  it('ranks', () => {
    expect(LAYER_RANK.heatmap).toBeLessThan(LAYER_RANK.bar);
    expect(layerRank('scattergl')).toBe(GL_RANK);
    expect(layerRank('scatter')).toBe(LAYER_RANK.scatter);
  });
});

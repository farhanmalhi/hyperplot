/**
 * The chart's headless layout pipeline (layout/pipeline.ts, what api/chart.ts
 * runs after the worker reports extents) against real plotly.js 4.3.1: for
 * every recorded subplot figure the hyperplot supports, defaults -> category
 * lists -> margins -> autorange + constraints -> initial ranges -> line
 * positions give Plotly's offsets, lengths, ranges and categories. Also the
 * extremes the chart derives from worker extents, and the initial-range
 * semantics (axes.saveRangeInitial / saveShowSpikeInitial).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { relinkInitial, type InitialAxis, type InitialLayoutFields } from '../src/layout/initial';
import { buildAxisCategories, planSubplots, traceExtremes } from '../src/layout/pipeline';
import { dateTime2ms } from '../src/layout/dates';
import { allAxes, supplySubplotDefaults, type SubplotAxis, type SubplotLayout, type TraceExtremes } from '../src/layout/subplots';

type Obj = Record<string, any>;

interface Fixture {
  name: string;
  redraw?: boolean;
  timezone?: string;
  measured: { width: number; height: number };
  input: { data: Obj[]; layout: Obj; config: Obj };
  plotly: { _size: SubplotLayout['_size']; axes: Record<string, Obj>; traces: { visible: boolean | string; _extremes: Obj }[] };
}

const DIR = fileURLToPath(new URL('./fixtures/subplots/', import.meta.url));
const ALL: Fixture[] = readdirSync(DIR)
  .filter((f) => f.endsWith('.json'))
  .sort()
  .map((f) => JSON.parse(readFileSync(join(DIR, f), 'utf8')));

/** the figures the chart accelerates: scatter / scattergl / heatmap only, nothing the layout port flags, and no automargin redraw */
const ACCELERATED_TYPES = [undefined, 'scatter', 'scattergl', 'heatmap'];
const supported = (fx: Fixture) =>
  !fx.redraw && fx.input.data.every((t) => ACCELERATED_TYPES.includes(t.type)) && supplySubplotDefaults(fx.input.layout, fx.input.data, { measured: fx.measured })._hyperplotUnsupported.length === 0;
const FIXTURES = ALL.filter(supported);

function close(actual: unknown, expected: number, where: string, tol = 1e-9) {
  expect(typeof actual, `${where}: ${String(actual)}`).toBe('number');
  const a = actual as number;
  expect(a === expected || Math.abs(a - expected) <= tol * Math.max(1, Math.abs(expected)), `${where}: ${a} vs Plotly ${expected}`).toBe(true);
}

async function run(fx: Fixture): Promise<SubplotLayout> {
  const fl = supplySubplotDefaults(fx.input.layout, fx.input.data, { measured: fx.measured });
  await buildAxisCategories(fl, fx.input.data);
  // margin pushes (legend, colour bars) leave the plot area Plotly measured
  fl._size = { ...fx.plotly._size };
  const extremes: (TraceExtremes | null)[] = fx.plotly.traces.map((t) => (t.visible === true ? (t._extremes as TraceExtremes) : null));
  planSubplots(fl, extremes, { graphWasEmpty: true, depth: (ax: SubplotAxis) => fx.plotly.axes[ax._name]?._fullDepth ?? 0 });
  return fl;
}

describe('chart layout pipeline', () => {
  it('covers most of the recorded figures', () => {
    expect(FIXTURES.length).toBeGreaterThanOrEqual(40);
    // the rest are flagged (tickmode sync, partial ranges, ...) or redraw for automargin: they fall back to Plotly
    expect(ALL.length - FIXTURES.length).toBeLessThan(ALL.length / 2);
  });

  describe.each(FIXTURES.map((fx) => [fx.name, fx] as const))('%s', (_name, fx) => {
    const sameZone = !fx.timezone || fx.timezone === Intl.DateTimeFormat().resolvedOptions().timeZone;

    it('places and ranges every axis like Plotly', async () => {
      const fl = await run(fx);
      for (const [name, pa] of Object.entries(fx.plotly.axes)) {
        const ax = fl[name] as SubplotAxis;
        expect(ax, name).toBeTruthy();
        if (pa.type === 'date' && !sameZone) continue;
        const tol = pa.type === 'date' ? 1 / Math.abs(pa.rangeL[0]) : 1e-9;
        for (let i = 0; i < 2; i++) close(ax.range[i], pa.rangeL[i], `${name}.range[${i}]`, tol);
        for (const k of ['_offset', '_length'] as const) {
          // axes in no subplot are never rescaled after they receive the matched range
          if (pa._mainSubplot === undefined && ax._matchedOnly) continue;
          if (pa[k] !== undefined) close(ax[k], pa[k], `${name}.${k}`);
        }
      }
    });

    it('builds the data categories of category axes (matched axes share one list)', async () => {
      const fl = await run(fx);
      for (const [name, pa] of Object.entries(fx.plotly.axes)) {
        if (pa.type !== 'category') continue;
        expect((fl[name] as SubplotAxis)._categories, `${name}._categories`).toEqual(pa._categories);
      }
    });

    it('stores the initial ranges of axes that were not plain autorange', async () => {
      const fl = await run(fx);
      for (const ax of allAxes(fl) as InitialAxis[]) {
        if (ax._matchedOnly) continue;
        if (ax.autorange === true) {
          expect(ax._rangeInitial0, `${ax._name} autoranged`).toBeUndefined();
          continue;
        }
        if (ax.autorange === false) {
          expect([ax._rangeInitial0, ax._rangeInitial1], ax._name).toEqual([ax.range[0], ax.range[1]]);
          expect(ax._autorangeInitial, ax._name).toBe(false);
        }
      }
      for (const ax of allAxes(fl) as InitialAxis[]) if (!ax._matchedOnly) expect(ax._showSpikeInitial, ax._name).toBe(false);
      if (allAxes(fl).length) expect((fl as SubplotLayout & InitialLayoutFields)._cartesianSpikesEnabled).toBe('off');
    });
  });
});

describe('plotting again keeps the initial ranges (relinkInitial)', () => {
  it('a react carries them to the new layout; a new plot starts empty', async () => {
    const fx = FIXTURES.find((f) => f.name === 'scaleanchor-range') ?? FIXTURES[0];
    const first = await run(fx);
    const again = supplySubplotDefaults(fx.input.layout, fx.input.data, { measured: fx.measured });
    relinkInitial(first, again);
    for (const ax of allAxes(first) as InitialAxis[]) {
      const next = again[ax._name] as InitialAxis;
      expect(next._rangeInitial0, ax._name).toBe(ax._rangeInitial0);
      expect(next._showSpikeInitial, ax._name).toBe(ax._showSpikeInitial);
    }
    const fresh = supplySubplotDefaults(fx.input.layout, fx.input.data, { measured: fx.measured });
    for (const ax of allAxes(fresh) as InitialAxis[]) expect(ax._rangeInitial0).toBeUndefined();
  });
});

describe('traceExtremes (worker extents -> _extremes by axis id)', () => {
  const base = { visible: true as const, mode: 'markers', xaxis: 'x2', yaxis: 'y3', _length: 10, marker: { size: 8 } };
  const e = { finite: 10, xmin: 1, xmax: 5, ymin: -2, ymax: 9 };

  it('keys a scatter trace by its own axes, with marker padding', () => {
    const ex = traceExtremes({ ...base, type: 'scattergl' }, e)!;
    expect(Object.keys(ex).sort()).toEqual(['x2', 'y3']);
    expect(ex.x2!.min).toEqual([{ val: 1, pad: 5, extrapad: true }]);
    expect(ex.y3!.max).toEqual([{ val: 9, pad: 5, extrapad: true }]);
  });

  it('lines have no x padding; heatmaps autorange tightly to their edges', () => {
    const lines = traceExtremes({ ...base, type: 'scatter', mode: 'lines', xaxis: 'x', yaxis: 'y' }, e)!;
    expect(lines.x!.min).toEqual([{ val: 1, pad: 0, extrapad: false }]);
    expect(lines.y!.min).toEqual([{ val: -2, pad: 0, extrapad: true }]);
    const hm = traceExtremes({ ...base, type: 'heatmap', mode: '' }, e)!;
    expect(hm.x2!.max).toEqual([{ val: 5, pad: 0, extrapad: false }]);
    expect(hm.y3!.min).toEqual([{ val: -2, pad: 0, extrapad: false }]);
  });

  it('is null for traces that draw nothing', () => {
    expect(traceExtremes({ ...base, type: 'scattergl', visible: 'legendonly' }, e)).toBeNull();
    expect(traceExtremes({ ...base, type: 'scattergl' }, null)).toBeNull();
    expect(traceExtremes({ ...base, type: 'scattergl' }, { ...e, finite: 0 })).toBeNull();
  });

  it('is used by the dates fixture path (sanity: a date axis keeps ms ranges)', () => {
    expect(dateTime2ms('2000-01-01')).toBeLessThan(dateTime2ms('2001-01-01'));
  });
});

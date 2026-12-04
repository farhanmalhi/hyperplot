/**
 * Initial axis state (src/layout/initial.ts) against real plotly.js 4.3.1:
 * saveRangeInitial / saveShowSpikeInitial after the first plot and the
 * relink across Plotly.react. Fixtures: bench/gen-fixtures-syncticks.mjs.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  relinkInitial,
  saveRangeInitial,
  saveShowSpikeInitial,
  type InitialAxis,
  type InitialLayoutFields,
} from '../src/layout/initial';
import { axesOf, letterOf, splitSubplot, subplotOf } from '../src/layout/axisref';
import { layoutSubplots, listAxes, type SubplotAxis, type SubplotLayout, type TraceExtremes } from '../src/layout/subplots';

type Obj = Record<string, any>;

interface InitialRec {
  axes: Record<string, { range: number[]; autorange: unknown; _rangeInitial0?: number; _rangeInitial1?: number; _autorangeInitial?: unknown; _showSpikeInitial?: boolean }>;
  _cartesianSpikesEnabled: 'on' | 'off' | null;
}

interface Fixture {
  name: string;
  measured: { width: number; height: number };
  input: { data: Obj[]; layout: Obj; reactLayout?: Obj };
  plotly: {
    _size: SubplotLayout['_size'];
    axes: Record<string, Obj>;
    initial: InitialRec;
    afterReact?: InitialRec;
    traces: { visible: boolean | string; _extremes: Obj }[];
    depths: Record<string, number>;
  };
}

const DIR = fileURLToPath(new URL('./fixtures/syncticks/', import.meta.url));
const FIXTURES: Fixture[] = readdirSync(DIR)
  .filter((f) => f.endsWith('.json'))
  .sort()
  .map((f) => JSON.parse(readFileSync(join(DIR, f), 'utf8')));

function build(fx: Fixture, layout: Obj, data: Obj[] = fx.input.data): SubplotLayout {
  return layoutSubplots(layout, data, {
    measured: fx.measured,
    size: fx.plotly._size,
    extremes: fx.plotly.traces.map((t) => (t.visible === true ? (t._extremes as TraceExtremes) : null)),
    depth: (ax: SubplotAxis) => fx.plotly.depths[ax._name] ?? 0,
  });
}

const firstPlot = (fl: SubplotLayout) => {
  saveShowSpikeInitial(fl);
  saveRangeInitial(fl);
};

function snapshot(fl: SubplotLayout) {
  return Object.fromEntries(
    listAxes(fl).map((a) => {
      const ax = a as InitialAxis;
      const o: Obj = {};
      for (const k of ['_rangeInitial0', '_rangeInitial1', '_autorangeInitial', '_showSpikeInitial'] as const) if (ax[k] !== undefined) o[k] = ax[k];
      return [ax._id, o];
    }),
  );
}

/** the recorded initial fields of Plotly's axes */
function recorded(rec: InitialRec) {
  return Object.fromEntries(
    Object.entries(rec.axes).map(([id, a]) => {
      const o: Obj = {};
      for (const k of ['_rangeInitial0', '_rangeInitial1', '_autorangeInitial', '_showSpikeInitial'] as const) if (a[k] !== undefined) o[k] = a[k];
      return [id, o];
    }),
  );
}

function expectInitial(actual: Obj, expected: Obj, where: string, skipNumbers: (id: string) => boolean = () => false) {
  expect(Object.keys(actual).sort(), where).toEqual(Object.keys(expected).sort());
  for (const [id, e] of Object.entries<Obj>(expected)) {
    const a = actual[id];
    expect(Object.keys(a).sort(), `${where} ${id} keys`).toEqual(Object.keys(e).sort());
    for (const [k, v] of Object.entries(e)) {
      if (typeof v === 'number') {
        if (!skipNumbers(id)) expect(Math.abs(a[k] - v) <= 1e-9 * Math.max(1, Math.abs(v)), `${where} ${id}.${k}: ${a[k]} vs Plotly ${v}`).toBe(true);
      } else expect(a[k], `${where} ${id}.${k}`).toEqual(v);
    }
  }
}

describe.each(FIXTURES.map((fx) => [fx.name, fx] as const))('plotly fixture %s', (_name, fx) => {
  it('saves the initial ranges and spikes after the first plot like Plotly', () => {
    const fl = build(fx, fx.input.layout);
    firstPlot(fl);
    // one-sided ranges autorange fully here (flagged as unsupported by supplySubplotDefaults), so the kept end differs
    const partial = (id: string) => typeof fx.plotly.initial.axes[id].autorange === 'string' && fx.plotly.initial.axes[id].autorange !== 'reversed';
    expectInitial(snapshot(fl), recorded(fx.plotly.initial), 'initial', partial);
    expect((fl as SubplotLayout & InitialLayoutFields)._cartesianSpikesEnabled).toBe(fx.plotly.initial._cartesianSpikesEnabled);
  });

  it.runIf(fx.plotly.afterReact)('keeps them across a react like Plotly (relink)', () => {
    const prev = build(fx, fx.input.layout);
    firstPlot(prev);
    const next = build(fx, fx.input.reactLayout!);
    relinkInitial(prev, next);
    expectInitial(snapshot(next), recorded(fx.plotly.afterReact!), 'after react');
    expect((next as SubplotLayout & InitialLayoutFields)._cartesianSpikesEnabled).toBe(fx.plotly.afterReact!._cartesianSpikesEnabled);
  });
});

describe('saveRangeInitial', () => {
  const layout = () => build(FIXTURES.find((f) => f.name === 'grid-2x2-ranges')!, FIXTURES.find((f) => f.name === 'grid-2x2-ranges')!.input.layout);

  it('stores nothing for autorange true and the whole range for fixed axes', () => {
    const fl = layout();
    expect(saveRangeInitial(fl)).toBe(true);
    const x = fl.xaxis as InitialAxis;
    const x2 = fl.xaxis2 as InitialAxis;
    expect(x._rangeInitial0).toBeUndefined();
    expect(x._autorangeInitial).toBeUndefined();
    expect([x2._rangeInitial0, x2._rangeInitial1, x2._autorangeInitial]).toEqual([0, 10, false]);
  });

  it('is a no-op the second time and only moves with overwrite', () => {
    const fl = layout();
    saveRangeInitial(fl);
    const x2 = fl.xaxis2 as InitialAxis;
    x2.range = [2, 3];
    expect(saveRangeInitial(fl)).toBe(false);
    expect([x2._rangeInitial0, x2._rangeInitial1]).toEqual([0, 10]);
    expect(saveRangeInitial(fl, true)).toBe(true);
    expect([x2._rangeInitial0, x2._rangeInitial1]).toEqual([2, 3]);
    expect(saveRangeInitial(fl, true)).toBe(false);
  });

  it('keeps only the fixed end of a one-sided autorange', () => {
    const fl = layout();
    const x = fl.xaxis as InitialAxis;
    const cases: [SubplotAxis['autorange'], number | undefined, number | undefined][] = [
      ['min', undefined, 5],
      ['max', 1, undefined],
      ['min reversed', 1, undefined],
      ['max reversed', undefined, 5],
      ['reversed', 1, 5],
      [false, 1, 5],
    ];
    for (const [autorange, r0, r1] of cases) {
      delete x._rangeInitial0;
      delete x._rangeInitial1;
      x.autorange = autorange;
      x.range = [1, 5];
      saveRangeInitial(fl);
      expect([x._rangeInitial0, x._rangeInitial1, x._autorangeInitial], String(autorange)).toEqual([r0, r1, autorange]);
    }
  });
});

describe('saveShowSpikeInitial', () => {
  it('records per-axis showspikes and "on" only when every axis shows them', () => {
    const fl = build(FIXTURES.find((f) => f.name === 'spikes-all')!, FIXTURES.find((f) => f.name === 'spikes-all')!.input.layout);
    expect(saveShowSpikeInitial(fl)).toBe(true);
    expect((fl as SubplotLayout & InitialLayoutFields)._cartesianSpikesEnabled).toBe('on');
    expect(saveShowSpikeInitial(fl)).toBe(false);
    (fl.xaxis as SubplotAxis & { showspikes?: boolean }).showspikes = false;
    // overwrite counts every axis as changed (Plotly reads a never-set _showspikes)
    expect(saveShowSpikeInitial(fl, true)).toBe(true);
    expect((fl as SubplotLayout & InitialLayoutFields)._cartesianSpikesEnabled).toBe('off');
    expect((fl.xaxis as InitialAxis)._showSpikeInitial).toBe(false);
  });
});

describe('relinkInitial', () => {
  const fx = FIXTURES.find((f) => f.name === 'grid-2x2-ranges')!;

  it('copies stored fields to same-named axes, never over existing ones', () => {
    const prev = build(fx, fx.input.layout);
    firstPlot(prev);
    const next = build(fx, fx.input.layout);
    (next.xaxis2 as InitialAxis)._rangeInitial0 = 99;
    relinkInitial(prev, next);
    expect((next.xaxis2 as InitialAxis)._rangeInitial1).toBe(10);
    expect((next.xaxis2 as InitialAxis)._rangeInitial0).toBe(99);
    expect('_rangeInitial0' in (next.xaxis as object)).toBe(false);
  });

  it('drops axes that are gone and starts new ones empty; null prev is a no-op', () => {
    const prev = build(fx, fx.input.layout);
    firstPlot(prev);
    const single = build(fx, { showlegend: false }, fx.input.data.slice(0, 1));
    relinkInitial(prev, single);
    expect(snapshot(single).x).toEqual({ _showSpikeInitial: false });
    expect(single.xaxis2).toBeUndefined();
    const other = build(fx, fx.input.layout);
    relinkInitial(null, other);
    expect(snapshot(other).x2).toEqual({});
  });
});

describe('axisref', () => {
  it('names a trace\'s axes and subplot', () => {
    const fx = FIXTURES.find((f) => f.name === 'grid-2x2-ranges')!;
    const fl = build(fx, fx.input.layout);
    const t = { xaxis: 'x3', yaxis: 'y3' };
    expect(subplotOf(t)).toBe('x3y3');
    expect(splitSubplot('x3y3')).toEqual(['x3', 'y3']);
    expect(splitSubplot('xy')).toEqual(['x', 'y']);
    const { xa, ya } = axesOf(fl, t);
    expect([xa._name, ya._name, letterOf(xa), letterOf(ya)]).toEqual(['xaxis3', 'yaxis3', 'x', 'y']);
    expect(() => axesOf(fl, { xaxis: 'x9', yaxis: 'y9' })).toThrow();
    expect(() => splitSubplot('x2')).toThrow();
  });
});

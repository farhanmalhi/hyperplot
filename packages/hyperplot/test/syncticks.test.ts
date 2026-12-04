/**
 * tickmode 'sync' (src/layout/syncticks.ts) against real plotly.js 4.3.1.
 * test/fixtures/syncticks were recorded from gd._fullLayout after
 * Plotly.newPlot (bench/gen-fixtures-syncticks.mjs): the overlaid axis'
 * `_vals`, both axes' `_m` / `_b` / range and the follower's `_vals`.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { syncLinearTicks, syncTicks, type SyncBaseAxis, type SyncBaseTick, type SyncLinearAxis } from '../src/layout/syncticks';

interface RecAxis {
  _id: string;
  _letter: 'x' | 'y';
  type: string;
  range: [number, number];
  rangeL: [number, number];
  _length: number;
  _m: number;
  _b: number;
  _mainAxis: string | null;
  tickmode: string;
  nticks?: number;
  dtick?: number;
  tick0?: number;
  _tickround?: number;
  _tickexponent?: number;
  tickformat?: string;
  hoverformat?: string;
  exponentformat?: string;
  showexponent?: string;
  minexponent?: number;
  separatethousands?: boolean;
  _separators?: string;
  _vals: (SyncBaseTick & { text: string })[];
}

interface Fixture {
  name: string;
  input: { layout: { separators?: string } };
  plotly: { axes: Record<string, RecAxis> };
}

const DIR = fileURLToPath(new URL('./fixtures/syncticks/', import.meta.url));
const FIXTURES: Fixture[] = readdirSync(DIR)
  .filter((f) => f.endsWith('.json'))
  .sort()
  .map((f) => JSON.parse(readFileSync(join(DIR, f), 'utf8')));

/** set_convert: l2p rounds to 0.01 px, p2l is the plain inverse */
const l2p = (a: RecAxis) => (v: number) => Math.round((a._b + a._m * v) * 100) / 100;
const p2l = (a: RecAxis) => (px: number) => (px - a._b) / a._m;

function close(actual: number, expected: number, where: string, tol = 1e-9) {
  const ok = actual === expected || Math.abs(actual - expected) <= tol * Math.max(1, Math.abs(expected));
  expect(ok, `${where}: ${actual} vs Plotly ${expected}`).toBe(true);
}

const pairs = FIXTURES.flatMap((fx) =>
  Object.values(fx.plotly.axes)
    .filter((a) => a.tickmode === 'sync' && a._mainAxis && a._mainAxis !== a._id)
    .map((a) => [`${fx.name} ${a._id} on ${a._mainAxis}`, fx.plotly.axes[a._mainAxis!], a, fx.input.layout.separators ?? '.,'] as const),
);

describe('syncTicks against Plotly _vals', () => {
  it('has fixtures with sync axes', () => {
    expect(pairs.length).toBeGreaterThan(8);
  });

  describe.each(pairs)('%s', (_name, base, follower, separators) => {
    const baseAxis: SyncBaseAxis = { _vals: base._vals, l2p: l2p(base) };

    it('places the ticks like Plotly (any base axis type)', () => {
      const out = syncTicks({ p2l: p2l(follower) }, baseAxis, (v) => ({ x: v, text: '' }));
      const expected = follower._vals;
      expect(out.length).toBe(expected.length);
      expected.forEach((e, i) => {
        close(out[i].x, e.x, `tick ${i} x`);
        expect(out[i].minor === true, `tick ${i} minor`).toBe(e.minor === true);
        if (e.minor) expect(out[i].text).toBe('');
      });
    });

    it('labels the ticks like Plotly (linear follower)', () => {
      const ax: SyncLinearAxis = {
        range: follower.range,
        _length: follower._length,
        _letter: follower._letter,
        nticks: follower.nticks ?? 0,
        tickmode: 'sync',
        dtick: undefined as unknown as number,
        tick0: follower.tick0 ?? 0,
        tickformat: follower.tickformat ?? '',
        hoverformat: follower.hoverformat ?? '',
        exponentformat: follower.exponentformat ?? 'B',
        showexponent: follower.showexponent ?? 'all',
        minexponent: follower.minexponent ?? 3,
        separatethousands: follower.separatethousands ?? false,
        _separators: separators,
        p2l: p2l(follower),
      };
      const out = syncLinearTicks(ax, baseAxis);
      expect(ax.dtick, 'dtick').toBe(follower.dtick);
      expect(ax._tickround, '_tickround').toBe(follower._tickround);
      // (with a tickformat Plotly coerces no exponentformat, so its exponent is not comparable)
      if (follower.exponentformat !== undefined) expect(ax._tickexponent, '_tickexponent').toBe(follower._tickexponent);
      expect(out.map((t) => t.text)).toEqual(follower._vals.map((t) => t.text));
      out.forEach((t, i) => close(t.x, follower._vals[i].x, `tick ${i} x`));
    });
  });
});

describe('syncTicks cases', () => {
  const mk = (x: number) => ({ x, text: String(x) });
  const identity = { p2l: (px: number) => px };

  it('returns nothing when the base has no ticks yet (an axis syncing to itself)', () => {
    expect(syncTicks(identity, { l2p: (v) => v }, mk)).toEqual([]);
    expect(syncTicks(identity, { _vals: [], l2p: (v) => v }, mk)).toEqual([]);
  });

  it('skips noTick base ticks and flags the first and last labelled majors', () => {
    const flags: [number, boolean, boolean][] = [];
    const base: SyncBaseAxis = {
      _vals: [{ x: 0, noTick: true }, { x: 1, minor: true }, { x: 2 }, { x: 3 }, { x: 4, minor: true }, { x: 5 }, { x: 6, noTick: true }],
      l2p: (v) => v * 10,
    };
    const out = syncTicks({ p2l: (px) => px / 20 }, base, (v, f) => {
      flags.push([v, f.first, f.last]);
      return { x: v, text: 'T' };
    });
    expect(out.map((t) => t.x)).toEqual([0.5, 1, 1.5, 2, 2.5]);
    expect(flags).toEqual([[0.5, false, false], [1, true, false], [1.5, false, false], [2, false, false], [2.5, false, true]]);
    expect(out.map((t) => t.minor === true)).toEqual([true, false, false, true, false]);
    expect(out.filter((t) => t.minor).map((t) => t.text)).toEqual(['', '']);
    expect(out.filter((t) => !t.minor).map((t) => t.text)).toEqual(['T', 'T', 'T']);
  });

  it('goes through pixels: base l2p rounds to 0.01 px', () => {
    const base: SyncBaseAxis = { _vals: [{ x: 1 / 3 }], l2p: (v) => Math.round(v * 3 * 100) / 100 };
    const out = syncTicks({ p2l: (px) => px * 2 }, base, mk);
    expect(out[0].x).toBe(2);
  });
});

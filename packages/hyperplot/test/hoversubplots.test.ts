/**
 * Hover subplot lists (src/interact/hoversubplots.ts) against real plotly.js
 * 4.3.1. The fixtures in test/fixtures/subplot-hover hold real mouse hovers
 * for each hovermode and hoversubplots value (bench/gen-fixtures-subplot-hover.mjs):
 * the plotly_hover event's xaxes / yaxes ids, xvals / yvals and pointer pixels,
 * and the inputs and outputs of Plotly's sortHoverData.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { c2dApply, hoverPointer, hoverSubplots, pointerOutside, sortHoverData, traceSubplotId, traceSubplotIndex, type HoverPointerAxis, type HoverSubplotAxis, type HoverSubplotLayout } from '../src/interact/hoversubplots';

type Obj = Record<string, any>;

interface Snap {
  curve: number;
  index: number | [number, number];
  distance: number;
  xaxis: string;
  yaxis: string;
  type: string;
}
interface Probe {
  subplot: string;
  mouse: { x: number; y: number };
  box: { left: number; top: number; width: number; height: number };
  hover: { xaxes: string[]; yaxes: string[]; xvals: unknown[]; yvals: unknown[]; xPixel: number; yPixel: number; clientX: number; clientY: number; points: { curveNumber: number; pointNumber: number | [number, number]; xaxis: string; yaxis: string }[] } | null;
  pointerX: number;
  pointerY: number;
  hoverdata: { curveNumber: number; pointNumber: number | [number, number]; xaxis: string; yaxis: string }[];
  sorts: { pre: Snap[]; post: Snap[] }[];
}
interface Case {
  hovermode: string;
  hoversubplots: 'single' | 'overlaying' | 'axis';
  state: {
    subplots: string[];
    plots: Record<string, { id: string; xaxis: string; yaxis: string; overlays: string[] }>;
    axes: Record<string, { _id: string; type: string; _length: number; _offset: number; _m: number; _b: number; _subplotsWith?: string[] }>;
    traces: { index: number; type: string; xaxis: string; yaxis: string }[];
  };
  probes: Probe[];
}
interface Fixture {
  name: string;
  plotlyVersion: string;
  cases: Case[];
}

const dir = join(fileURLToPath(new URL('.', import.meta.url)), 'fixtures/subplot-hover');
const fixtures: Fixture[] = readdirSync(dir)
  .filter((f) => f.endsWith('.json'))
  .sort()
  .map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')));

type Ax = HoverSubplotAxis & HoverPointerAxis & { type: string };

function build(c: Case) {
  const axes: Record<string, Ax> = {};
  for (const id of Object.keys(c.state.axes)) {
    const a = c.state.axes[id];
    // p2l = (px - b) / m; log axes: calc values are 10 ** linearised, linear axes: identical
    const p2l = (px: number) => (px - a._b) / a._m;
    axes[id] = { _id: id, type: a.type, _subplotsWith: a._subplotsWith, _offset: a._offset, _length: a._length, p2c: a.type === 'log' ? (px: number) => Math.pow(10, p2l(px)) : p2l, c2d: (v: number) => v };
  }
  const fl: HoverSubplotLayout<Ax> = { _plots: {} };
  for (const id of Object.keys(c.state.plots)) {
    const p = c.state.plots[id];
    (fl._plots as Record<string, any>)[id] = { xaxis: axes[p.xaxis], yaxis: axes[p.yaxis], overlays: p.overlays };
  }
  return { axes, fl };
}

const cases = fixtures.flatMap((f) => f.cases.flatMap((c) => c.probes.map((p) => [`${f.name} ${c.hovermode} / ${c.hoversubplots} on ${p.subplot}`, c, p] as const)));
const key = (p: { curve?: number; curveNumber?: number; index?: unknown; pointNumber?: unknown; xaxis: string; yaxis: string }) => JSON.stringify([p.curve ?? p.curveNumber, p.index ?? p.pointNumber, p.xaxis, p.yaxis]);

describe('plotly version', () => {
  it('fixtures come from plotly.js 4.3.1 and cover every mode and setting', () => {
    for (const f of fixtures) expect(f.plotlyVersion).toBe('4.3.1');
    const modes = new Set(fixtures.flatMap((f) => f.cases.map((c) => `${c.hovermode}|${c.hoversubplots}`)));
    expect(modes.size).toBe(15);
    expect(cases.length).toBeGreaterThan(200);
  });
});

describe('hover subplot lists, pointer values and point order match Plotly', () => {
  it.each(cases)('%s', (_name, c, p) => {
    const { axes, fl } = build(c);
    const list = hoverSubplots(fl, p.subplot, c.hovermode, c.hoversubplots)!;
    expect(list).not.toBeNull();

    if (p.hover) {
      // xaxes / yaxes of the event: the list's axes, duplicates kept
      expect(list.xa.map((a) => a._id)).toEqual(p.hover.xaxes);
      expect(list.ya.map((a) => a._id)).toEqual(p.hover.yaxes);

      // the cursor: same local px on every axis
      const xpx = p.hover.clientX - p.box.left;
      const ypx = p.hover.clientY - p.box.top;
      expect(pointerOutside(xpx, ypx, list.xa[0], list.ya[0])).toBe(false);
      const ptr = hoverPointer(list.xa, list.ya, xpx, ypx);
      expect(ptr.pointerX).toBe(p.pointerX);
      expect(ptr.pointerY).toBe(p.pointerY);
      expect(ptr.pointerX).toBe(p.hover.xPixel);
      expect(ptr.pointerY).toBe(p.hover.yPixel);
      const xvals = c2dApply(list.xa, ptr.xvals) as number[];
      const yvals = c2dApply(list.ya, ptr.yvals) as number[];
      expect(xvals.length).toBe(p.hover.xvals.length);
      xvals.forEach((v, i) => expect(Math.abs(v - (p.hover!.xvals[i] as number))).toBeLessThanOrEqual(1e-9 * Math.max(1, Math.abs(v))));
      yvals.forEach((v, i) => expect(Math.abs(v - (p.hover!.yvals[i] as number))).toBeLessThanOrEqual(1e-9 * Math.max(1, Math.abs(v))));
    }

    // first axes: only 'axis' in x / y modes
    const xy = c.hovermode.charAt(0) === 'x' || c.hovermode.charAt(0) === 'y';
    if (xy && c.hoversubplots === 'axis') {
      expect(list.firstX?._id).toBe(c.state.plots[p.subplot].xaxis);
      expect(list.firstY?._id).toBe(c.state.plots[p.subplot].yaxis);
    } else {
      expect(list.firstX).toBeUndefined();
      expect(list.firstY).toBeUndefined();
    }

    // the sort: Plotly's last sortHoverData call (two sorts: points on the first axes, the rest) gives gd._hoverdata
    if (p.sorts.length >= 2) {
      const last = p.sorts.slice(-2);
      const pre = [...last[0].pre, ...last[1].pre];
      const post = [...last[0].post, ...last[1].post];
      const sorted = sortHoverData(
        pre.map((s) => ({ ...s, xa: { _id: s.xaxis }, ya: { _id: s.yaxis } })),
        list.firstX,
        list.firstY,
        false,
      );
      expect(sorted.map(key)).toEqual(post.map(key));
      expect(sorted.map((s) => s.distance)).toEqual(post.map((s) => s.distance));
      // no range-ordered traces here: gd._hoverdata is that order
      if (p.hoverdata.length) expect(post.map(key)).toEqual(p.hoverdata.map(key));
    }
  });
});

describe('hoverSubplots', () => {
  const mk = (id: string, x: string, y: string, overlays: string[] = []) => ({ id, xaxis: { _id: x }, yaxis: { _id: y }, overlays });
  const x = { _id: 'x', _subplotsWith: ['xy', 'xy2'] };
  const y = { _id: 'y', _subplotsWith: ['xy', 'x2y'] };
  const fl = {
    _plots: {
      xy: { xaxis: x, yaxis: y, overlays: ['x2y2'] },
      xy2: { xaxis: x, yaxis: { _id: 'y2' }, overlays: [] },
      x2y: { xaxis: { _id: 'x2' }, yaxis: y, overlays: [] },
      x2y2: { xaxis: { _id: 'x2' }, yaxis: { _id: 'y2' }, overlays: [] },
    },
  } as HoverSubplotLayout<any>;
  void mk;
  it('single: just the hovered subplot', () => {
    const l = hoverSubplots(fl, 'xy', 'x', 'single')!;
    expect(l.subplots).toEqual(['xy']);
  });
  it('overlaying: the overlays are appended, duplicates kept', () => {
    const l = hoverSubplots(fl, 'xy', 'closest', 'overlaying')!;
    expect(l.subplots).toEqual(['xy', 'x2y2']);
    expect(l.xa.map((a) => a._id)).toEqual(['x', 'x2']);
  });
  it('axis: x mode lists the subplots sharing x, y mode the ones sharing y', () => {
    expect(hoverSubplots(fl, 'xy', 'x', 'axis')!.subplots).toEqual(['xy', 'xy2', 'x2y2']);
    expect(hoverSubplots(fl, 'xy', 'y unified', 'axis')!.subplots).toEqual(['xy', 'x2y', 'x2y2']);
    expect(hoverSubplots(fl, 'xy', 'closest', 'axis')!.subplots).toEqual(['xy', 'x2y2']);
  });
  it('a subplot list is used as given; the first axes are those of its last seeded subplot', () => {
    const l = hoverSubplots(fl, ['xy', 'x2y'], 'x', 'axis')!;
    expect(l.subplots).toEqual(['xy', 'x2y', 'xy2', 'x2y2']);
    expect(l.firstX?._id).toBe('x2');
  });
  it('drops the zindex suffix of a subplot id and rejects unknown subplots', () => {
    expect(hoverSubplots(fl, 'xyz2', 'closest', 'single')!.subplots).toEqual(['xy']);
    expect(hoverSubplots(fl, 'nope', 'closest', 'single')).toBeNull();
  });
  it('trace subplot ids', () => {
    expect(traceSubplotId({ xaxis: 'x2', yaxis: 'y' })).toBe('x2y');
    expect(traceSubplotIndex(['xy', 'x2y2', 'x2y2'], { xaxis: 'x2', yaxis: 'y2' })).toBe(1);
    expect(traceSubplotIndex(['xy'], { xaxis: 'x3', yaxis: 'y' })).toBe(-1);
  });
});

describe('sortHoverData', () => {
  const p = (id: string, xa: string, ya: string, distance: number, rangeOrder?: 'period' | 'last') => ({ id, xa: { _id: xa }, ya: { _id: ya }, distance, rangeOrder });
  it('sorts by distance, stably', () => {
    const r = sortHoverData([p('a', 'x', 'y', 5), p('b', 'x', 'y', 1), p('c', 'x', 'y', 5), p('d', 'x', 'y', 3)]);
    expect(r.map((q) => q.id)).toEqual(['b', 'd', 'a', 'c']);
  });
  it('puts points on the first axes first', () => {
    const pts = [p('a', 'x', 'y2', 1), p('b', 'x', 'y', 9), p('c', 'x2', 'y', 2), p('d', 'x', 'y', 4)];
    expect(sortHoverData(pts, { _id: 'x' }, { _id: 'y' }).map((q) => q.id)).toEqual(['d', 'b', 'a', 'c']);
    expect(sortHoverData(pts).map((q) => q.id)).toEqual(['a', 'c', 'd', 'b']);
  });
  it('moves period points after plain ones and bar-like points to the end', () => {
    const pts = [p('bar', 'x', 'y', 0, 'last'), p('per', 'x', 'y', 1, 'period'), p('pt', 'x', 'y', 5)];
    expect(sortHoverData(pts).map((q) => q.id)).toEqual(['pt', 'per', 'bar']);
    expect(sortHoverData(pts, undefined, undefined, false).map((q) => q.id)).toEqual(['bar', 'per', 'pt']);
  });
  it('does not mutate its input', () => {
    const pts = [p('a', 'x', 'y', 2), p('b', 'x', 'y', 1)];
    sortHoverData(pts);
    expect(pts.map((q) => q.id)).toEqual(['a', 'b']);
  });
});

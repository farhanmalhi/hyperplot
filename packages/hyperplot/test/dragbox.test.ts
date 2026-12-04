/**
 * Drag box math (src/interact/dragbox.ts) against real plotly.js 4.3.1. The
 * fixtures in test/fixtures/dragbox hold real mouse gestures (zoom box, pan,
 * axis ends, corners, wheel, double-click) with the state before them and the
 * plotly_relayouting / plotly_relayout payloads Plotly emitted
 * (bench/gen-fixtures-dragbox.mjs). Each gesture is replayed through the pure
 * functions; the payloads must match including their Object.keys order.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { dateTime2ms, ms2DateTime } from '../src/layout/dates';
import {
  MINDRAG,
  MINZOOM,
  REDRAWDELAY,
  activeAxisIds,
  calcLinks,
  computeZoomUpdates,
  dZoom,
  doubleClickAttrs,
  dragAxList,
  dragModeFor,
  draggerEnds,
  getDragCursor,
  makeDragState,
  plotDrag,
  rangeUpdates,
  scaleZoom,
  snapshotAxis,
  updateMatchedAxRange,
  wheelFractions,
  wheelZoomFactor,
  zoomAxRanges,
  zoomBox,
  zoomWheel,
  type DragAxis,
  type DragPlot,
} from '../src/interact/dragbox';

type Obj = Record<string, any>;

interface Rec {
  keys: string[];
  payload: Obj;
}
interface Case {
  name: string;
  config: Obj;
  setup: Obj[];
  step: { kind: 'drag' | 'wheel' | 'dblclick'; delta?: [number, number]; shift?: boolean; ctrl?: boolean; deltaY?: number; clientX?: number; clientY?: number };
  mouse: { x: number; y: number };
  dragger: { class: string; subplot: string; box: { left: number; top: number; width: number; height: number } };
  mainNsew: { left: number; top: number; width: number; height: number; bottom: number };
  before: { dragmode: string; doubleClick: any; plots: Record<string, { id: string; xaxis: string; yaxis: string; overlays: string[] }>; axes: Record<string, Obj>; _axisMatchGroups: Obj[]; _axisConstraintGroups: Obj[] };
  relayouting: Rec[];
  relayout: Rec[];
  doubleclick: number;
}
interface Fixture {
  name: string;
  plotlyVersion: string;
  cases: Case[];
}

const dir = join(fileURLToPath(new URL('.', import.meta.url)), 'fixtures/dragbox');
const fixtures: Fixture[] = readdirSync(dir)
  .filter((f) => f.endsWith('.json'))
  .sort()
  .map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')));

/** a DragAxis from a recorded axis (linear / log: identity converters, dates: ms) */
function buildAxes(rec: Record<string, Obj>): Record<string, DragAxis & Obj> {
  const axes: Record<string, DragAxis & Obj> = {};
  for (const id of Object.keys(rec)) {
    const a = rec[id];
    const isDate = a.type === 'date';
    const ax: Obj = {
      ...a,
      range: [...a.range],
      l2r: isDate ? (v: number) => ms2DateTime(v) : (v: number) => v,
      r2l: isDate ? (v: unknown) => dateTime2ms(v) : (v: number) => v,
      p2l: (px: number) => (px - ax._b) / ax._m,
      limitRange: undefined,
    };
    // Plotly's setScale: refresh the scale from the range (_r / _rl stay as the last axis draw left them)
    ax.setScale = () => {
      const r0 = ax.r2l(ax.range[0]);
      const r1 = ax.r2l(ax.range[1]);
      if (id.charAt(0) === 'y') {
        ax._m = ax._length / (r0 - r1);
        ax._b = -ax._m * r1;
      } else {
        ax._m = ax._length / (r1 - r0);
        ax._b = -ax._m * r0;
      }
    };
    snapshotAxis(ax as any);
    // the recorded snapshot agrees with the one we derive
    expect(ax._rl).toEqual(a._rl);
    axes[id] = ax as DragAxis & Obj;
  }
  return axes;
}

/** undefined -> null, as the generator stored it */
const norm = (v: any): any => (v === undefined ? null : Array.isArray(v) ? v.map(norm) : v);

function expectNumbers(actual: any, expected: any, path: string) {
  if (typeof expected === 'number' && typeof actual === 'number') {
    const tol = 1e-9 * Math.max(1, Math.abs(expected));
    expect(Math.abs(actual - expected), `${path}: ${actual} vs ${expected}`).toBeLessThanOrEqual(tol);
  } else if (Array.isArray(expected)) {
    expect(Array.isArray(actual), path).toBe(true);
    expect(actual.length, path).toBe(expected.length);
    expected.forEach((e, i) => expectNumbers(actual[i], e, `${path}[${i}]`));
  } else {
    expect(actual, path).toEqual(expected);
  }
}

/** same keys in the same order, same values (numbers to 1e-9 relative) */
function expectPayload(actual: Obj, expected: Rec, label: string) {
  expect(Object.keys(actual), `${label}: key order`).toEqual(expected.keys);
  for (const k of expected.keys) expectNumbers(norm(actual[k]), expected.payload[k], `${label}: ${k}`);
}

interface Replayed {
  /** the payload of the last plotly_relayouting (and of the plotly_relayout that follows) */
  updates: Obj | null;
  /** the zoom box case: the relayout recomputes the updates (zoomDone) and a no-op zoom sends nothing */
  noop?: boolean;
}

function replay(c: Case): Replayed {
  const axes = buildAxes(c.before.axes);
  const getAxis = (id: string) => axes[id];
  const sp = c.before.plots[c.dragger.subplot];
  const plot: DragPlot = {
    xaxis: axes[sp.xaxis],
    yaxis: axes[sp.yaxis],
    overlays: sp.overlays.map((o) => ({ xaxis: axes[c.before.plots[o].xaxis], yaxis: axes[c.before.plots[o].yaxis] })),
  };
  // the dragger's ends: Plotly makes draggers per plotinfo; overlays of the plot are the plot's own overlay subplots
  const { ns, ew } = draggerEnds(c.dragger.class);
  const groups = { match: c.before._axisMatchGroups, constraint: c.before._axisConstraintGroups };
  const allPlots = Object.values(c.before.plots).map((q) => ({ xaxis: axes[q.xaxis], yaxis: axes[q.yaxis] }));
  const state = makeDragState(plot, ns, ew, groups, getAxis, allPlots);
  const overlays = sp.overlays.map((o) => ({ xaxis: axes[c.before.plots[o].xaxis], yaxis: axes[c.before.plots[o].yaxis] }));
  // an axis dragger on fixed axes is inert: no handlers, no pointer events
  if (state.allFixedRanges && ns + ew !== 'nsew') return { updates: null };
  const live = () => rangeUpdates(activeAxisIds(state, overlays), getAxis);

  if (c.step.kind === 'drag') {
    const isMain = ns + ew === 'nsew';
    // the maindrag of fixed axes has no move handler
    if (state.allFixedRanges) return { updates: null };
    const mode = dragModeFor(c.before.dragmode, isMain, state.allFixedRanges, { shiftKey: c.step.shift, ctrlKey: c.step.ctrl });
    const [dx, dy] = c.step.delta!;
    // the gesture moved in 4 equal steps; pan edits ranges cumulatively from the start-of-drag snapshot
    const moves = [1, 2, 3, 4].map((i) => [Math.round((dx * i) / 4), Math.round((dy * i) / 4)] as const);
    if (mode === 'zoom') {
      const x0 = c.mouse.x - c.dragger.box.left;
      const y0 = c.mouse.y - c.dragger.box.top;
      let updates: Obj = {};
      for (const [mx, my] of moves) {
        const { box, zoomMode } = zoomBox(state, x0, y0, mx, my);
        updates = computeZoomUpdates(state, zoomMode, box);
      }
      return { updates };
    }
    if (mode === 'pan') {
      let updates: Obj = {};
      for (const [mx, my] of moves) {
        plotDrag(state, mx, my);
        updates = live();
      }
      return { updates };
    }
    return { updates: null };
  }
  if (c.step.kind === 'wheel') {
    const zoom = wheelZoomFactor(c.step.deltaY!)!;
    const { xfrac, yfrac } = wheelFractions(c.mouse.x, c.mouse.y, c.mainNsew);
    zoomWheel(state, zoom, xfrac, yfrac);
    return { updates: live() };
  }
  const config = c.config.doubleClick ?? c.before.doubleClick;
  return { updates: doubleClickAttrs(state, config) };
}

const cases = fixtures.flatMap((f) => f.cases.map((c) => [`${f.name} ${c.name}`, c] as const));

describe('plotly version', () => {
  it('fixtures come from plotly.js 4.3.1', () => {
    expect(fixtures.length).toBeGreaterThan(5);
    for (const f of fixtures) expect(f.plotlyVersion).toBe('4.3.1');
  });
});

describe('gestures replay to Plotly payloads', () => {
  it.each(cases)('%s', (_name, c) => {
    const { updates } = replay(c);
    const kind = c.step.kind;
    if (updates === null && kind === 'dblclick') {
      expect(c.doubleclick).toBe(0);
      expect(c.relayout.length).toBe(0);
      return;
    }
    if (kind === 'dblclick') {
      // the relayout's keys are the attrs, in order (the fixture's first relayout is the first click's)
      expect(c.doubleclick).toBeGreaterThanOrEqual(1);
      expect(c.relayout.length).toBeGreaterThanOrEqual(1);
      expectPayload(updates!, c.relayout[0], 'dblclick');
      return;
    }
    if (updates === null) {
      expect(c.relayouting.length).toBe(0);
      return;
    }
    const last = c.relayouting[c.relayouting.length - 1];
    expect(last, 'a relayouting event').toBeDefined();
    expectPayload(updates, last, 'relayouting');
    if (Object.keys(updates).length) {
      expect(c.relayout.length).toBeGreaterThanOrEqual(1);
      expectPayload(updates, c.relayout[c.relayout.length - 1], 'relayout');
    } else {
      expect(c.relayout.length).toBe(0);
    }
  });
});

describe('coverage of the fixtures', () => {
  it('has zoom boxes, pans, ends, corners, wheels and double-clicks', () => {
    const names = cases.map(([n]) => n).join('\n');
    for (const part of ['zoom-xy', 'pan-shift', 'xaxis-w', 'yaxis-s', 'corner-nw', 'wheel-main-in', 'dblclick-after-reset-autosize']) expect(names).toContain(part);
  });
  it('reset+autosize resets after a zoom and autosizes at the initial range', () => {
    const find = (n: string) => cases.find(([name]) => name === n)![1];
    const reset = find('basic-fixed-x-log-y xy/dblclick-after-zoom-reset');
    expect(Object.keys(reset.relayout[0].payload)).toEqual(['xaxis.range', 'yaxis.autorange']);
    const autosize = find('basic-fixed-x-log-y xy/dblclick-after-reset-autosize');
    expect(Object.keys(autosize.relayout[0].payload)).toEqual(['xaxis.autorange', 'yaxis.autorange']);
  });
});

// ---------------------------------------------------------------- small pieces

const ax = (id: string, range: [number, number], extra: Obj = {}): DragAxis & Obj => {
  const a: Obj = {
    _id: id,
    _name: id.replace(/^([xy])(\d*)$/, '$1axis$2'),
    _length: 200,
    _m: 200 / (range[1] - range[0]),
    range: [...range],
    l2r: (v: number) => v,
    r2l: (v: number) => v,
    p2l: (px: number) => px,
    ...extra,
  };
  return snapshotAxis(a as any) as any;
};

describe('constants and helpers', () => {
  it('match Plotly', () => {
    expect([MINDRAG, MINZOOM, REDRAWDELAY]).toEqual([8, 20, 50]);
  });
  it('dZoom compresses to 0.1 and expands nonlinearly', () => {
    expect(dZoom(0)).toBe(1);
    expect(dZoom(0.5)).toBe(0.5);
    expect(dZoom(2)).toBeCloseTo(0.1, 12);
    expect(dZoom(-0.3)).toBeCloseTo(1 - 1 / (1 / -0.3 + 3.222), 12);
    expect(dZoom(-5)).toBe(dZoom(-0.3));
  });
  it('getDragCursor', () => {
    expect(getDragCursor('', 'zoom', true)).toBe('pointer');
    expect(getDragCursor('nsew', 'zoom', true)).toBe('');
    expect(getDragCursor('nsew', 'pan', false)).toBe('move');
    expect(getDragCursor('nsew', 'zoom', false)).toBe('crosshair');
    expect(getDragCursor('ew', 'zoom', false)).toBe('ew-resize');
    expect(getDragCursor('NW', 'zoom', false)).toBe('nw-resize');
  });
  it('draggerEnds', () => {
    expect(draggerEnds('nsewdrag')).toEqual({ ns: 'ns', ew: 'ew' });
    expect(draggerEnds('nwdrag')).toEqual({ ns: 'n', ew: 'w' });
    expect(draggerEnds('edrag')).toEqual({ ns: '', ew: 'e' });
    expect(draggerEnds('nsdrag')).toEqual({ ns: 'ns', ew: '' });
  });
  it('dragModeFor: shift swaps zoom and pan on the maindrag only; ctrl pans; select modes stay', () => {
    expect(dragModeFor('zoom', true, false, { shiftKey: true })).toBe('pan');
    expect(dragModeFor('pan', true, false, { shiftKey: true })).toBe('zoom');
    expect(dragModeFor('zoom', true, false, { ctrlKey: true })).toBe('pan');
    expect(dragModeFor('zoom', false, false, {})).toBe('pan');
    expect(dragModeFor('select', true, false, { shiftKey: true })).toBe('select');
    expect(dragModeFor('zoom', true, true, { shiftKey: true })).toBe('zoom');
  });
  it('wheelZoomFactor clamps the delta and falls back to wheelDelta', () => {
    expect(wheelZoomFactor(-100)).toBeCloseTo(Math.exp(-20 / 200), 12);
    expect(wheelZoomFactor(100)).toBeCloseTo(Math.exp(20 / 200), 12);
    expect(wheelZoomFactor(0)).toBe(1);
    expect(wheelZoomFactor(NaN, 40)).toBeCloseTo(Math.exp(-4 / 200), 12);
    expect(wheelZoomFactor(NaN)).toBeUndefined();
  });
  it('wheelFractions measure from the left and the bottom', () => {
    expect(wheelFractions(150, 80, { left: 100, bottom: 100, width: 200, height: 50 })).toEqual({ xfrac: 0.25, yfrac: 0.4 });
  });
});

describe('zoomAxRanges / dragAxList / scaleZoom', () => {
  it('zoomAxRanges writes both ends per axis and zooms links about their centres', () => {
    const a = ax('x', [0, 10]);
    const b = ax('x2', [100, 200]);
    const fixed = ax('x3', [0, 1], { fixedrange: true });
    const out: Obj = {};
    zoomAxRanges([a, fixed], 0.2, 0.6, out, [b]);
    expect(Object.keys(out)).toEqual(['xaxis.range[0]', 'xaxis.range[1]', 'xaxis2.range[0]', 'xaxis2.range[1]']);
    expect(out['xaxis.range[0]']).toBeCloseTo(2, 12);
    expect(out['xaxis.range[1]']).toBeCloseTo(6, 12);
    // linked: fractions (0.2 + (1 - 0.6)) / 2 = 0.3 and 0.7
    expect(out['xaxis2.range[0]']).toBeCloseTo(130, 12);
    expect(out['xaxis2.range[1]']).toBeCloseTo(170, 12);
  });
  it('zoomAxRanges mirrors the fractions for y axes with rangebreaks', () => {
    const y = ax('y', [0, 10], { rangebreaks: [{}], p2l: (px: number) => px / 20 });
    const out: Obj = {};
    zoomAxRanges([y], 0.25, 0.75, out);
    expect(out['yaxis.range[0]']).toBeCloseTo((0.75 * 200) / 20, 12);
    expect(out['yaxis.range[1]']).toBeCloseTo((0.25 * 200) / 20, 12);
  });
  it('dragAxList shifts by pixels over the start-of-drag range and calls limitRange', () => {
    let limited = 0;
    const a = ax('x', [0, 10], { limitRange: () => limited++ });
    dragAxList([a, ax('x2', [0, 1], { fixedrange: true })], 20);
    expect(a.range[0]).toBeCloseTo(-1, 12);
    expect(a.range[1]).toBeCloseTo(9, 12);
    expect(limited).toBe(1);
    dragAxList([a], 40); // from the snapshot again, not cumulative
    expect(a.range[0]).toBeCloseTo(-2, 12);
  });
  it('scaleZoom scales about constraintoward (default centre)', () => {
    const a = ax('x', [0, 10]);
    scaleZoom(a, 0.5);
    expect(a.range).toEqual([2.5, 7.5]);
    const b = ax('x', [0, 10], { constraintoward: 'right' });
    scaleZoom(b, 0.5);
    expect(b.range).toEqual([5, 10]);
    const c = ax('x', [0, 10]);
    scaleZoom(c, 2, 0);
    expect(c.range).toEqual([0, 20]);
  });
});

describe('calcLinks', () => {
  const x = ax('x', [0, 1]);
  const y = ax('y', [0, 1]);
  const x2 = ax('x2', [0, 1]);
  const y2 = ax('y2', [0, 1]);
  const all: Record<string, DragAxis> = { x, y, x2, y2 };
  const get = (id: string) => all[id];
  it('links axes of the group that are not dragged; both letters merge when the subplot is constrained', () => {
    const r = calcLinks(get, [{ x: 1, y: 1, x2: 1 }], { x }, { y });
    expect(r.isSubplotConstrained).toBe(true);
    expect(r.xaxes.map((a) => a._id)).toEqual(['x2']);
    expect(r.yaxes).toEqual([]);
    // the y pass overwrites the link's source when the two are merged (Lib.extendFlat)
    expect(r.xLinks).toEqual({ x2: 'y' });
  });
  it('keeps x and y links apart when the dragged axes are in different groups', () => {
    const r = calcLinks(get, [{ x: 1, x2: 1 }, { y: 1, y2: 1 }], { x }, { y });
    expect(r.isSubplotConstrained).toBe(false);
    expect(r.xaxes.map((a) => a._id)).toEqual(['x2']);
    expect(r.yaxes.map((a) => a._id)).toEqual(['y2']);
    expect(r.yLinks).toEqual({ y2: 'y' });
  });
  it('exclude drops what the matches already moved', () => {
    const matches = calcLinks(get, [{ x: 1, x2: 1 }], { x }, { y });
    const r = calcLinks(get, [{ x: 1, x2: 1, y: 1 }], { x }, { y }, matches);
    expect(r.xaxes).toEqual([]);
    expect(r.isSubplotConstrained).toBe(true);
  });
});

describe('makeDragState / activeAxisIds / updateMatchedAxRange', () => {
  const x = ax('x', [0, 10]);
  const y = ax('y', [0, 10]);
  const x2 = ax('x2', [0, 10]);
  const y2 = ax('y2', [0, 10], { tickmode: 'sync', side: 'right' });
  const all: Record<string, DragAxis> = { x, y, x2, y2 };
  const get = (id: string) => all[id];
  const overlay = { xaxis: x, yaxis: y2 };
  const plot: DragPlot = { xaxis: x, yaxis: y, overlays: [overlay] };
  it('the maindrag drags overlays too, axis draggers do not', () => {
    const main = makeDragState(plot, 'ns', 'ew', { match: [], constraint: [] }, get);
    expect(main.yaxes.map((a) => a._id)).toEqual(['y', 'y2']);
    expect(main.xaxes.map((a) => a._id)).toEqual(['x']);
    const only = makeDragState(plot, 'ns', '', { match: [], constraint: [] }, get);
    expect(only.yaxes.map((a) => a._id)).toEqual(['y']);
    expect(only.xActive).toBe('');
    expect(only.editX).toBe(false);
  });
  it('synced overlay axes are reported even when the dragger does not move them', () => {
    const s = makeDragState(plot, 'ns', '', { match: [], constraint: [] }, get);
    expect(activeAxisIds(s, [overlay])).toEqual(['y', 'y2']);
    const fixedY = ax('y', [0, 10], { fixedrange: true });
    const fp: DragPlot = { xaxis: x, yaxis: fixedY, overlays: [overlay] };
    const s2 = makeDragState(fp, 'ns', '', { match: [], constraint: [] }, get);
    expect(s2.yActive).toBe('');
    expect(s2.allFixedRanges).toBe(true);
  });
  it('links come after the dragged axes, matches after links', () => {
    const s = makeDragState({ xaxis: x, yaxis: y, overlays: [] }, 'ns', 'ew', { match: [{ x: 1, x2: 1 }], constraint: [{ y: 1, y2: 1 }] }, get);
    expect(s.matches.xaxes.map((a) => a._id)).toEqual(['x2']);
    expect(s.links.yaxes.map((a) => a._id)).toEqual(['y2']);
    expect(activeAxisIds(s, [])).toEqual(['x', 'x2', 'y', 'y2']);
  });
  it('updateMatchedAxRange copies the range, or the keys with out', () => {
    const s = makeDragState({ xaxis: x, yaxis: y, overlays: [] }, 'ns', 'ew', { match: [{ x: 1, x2: 1 }], constraint: [] }, get);
    x.range = [1, 2];
    updateMatchedAxRange(s, 'x');
    expect(x2.range).toEqual([1, 2]);
    const out: Obj = { 'xaxis.range[0]': 5, 'xaxis.range[1]': 6 };
    updateMatchedAxRange(s, 'x', out);
    expect(Object.keys(out)).toEqual(['xaxis.range[0]', 'xaxis.range[1]', 'xaxis2.range[0]', 'xaxis2.range[1]']);
    expect(out['xaxis2.range[1]']).toBe(6);
  });
});

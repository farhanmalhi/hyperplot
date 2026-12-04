/**
 * Pure math of plotly.js' cartesian drag boxes (plots/cartesian/dragbox.js
 * 4.3.1, line numbers below refer to that file): axis links and matches,
 * zoom boxes, panning, one-end drags, wheel zoom, double-click attributes and
 * the key order of the relayout payloads.
 *
 * Nothing here touches the DOM, the worker or a chart: the functions work on
 * axis objects (`DragAxis`) and mutate `range` the way Plotly does, so the
 * payloads (`plotly_relayouting` / `plotly_relayout`) come out equal, key
 * order included. The gesture plumbing (draggers, zoom box drawing, viewbox
 * scaling, the redraw timer, the relayout call) lives in the interaction
 * layer that calls these.
 *
 * Axis state: Plotly's `ax._rl` / `ax._r` are the range as of the last axis
 * draw (Axes.draw / doAutoRange; not setScale) and stay fixed while a drag
 * edits `ax.range`. The caller refreshes them (`snapshotAxis`) when a gesture
 * starts, and must not refresh them per move.
 */

/** plots/cartesian/constants.js */
export const MINDRAG = 8;
export const MINZOOM = 20;
/** wheel zoom waits this long (ms) after the last event before the real relayout */
export const REDRAWDELAY = 50;

type Obj = Record<string, any>;

/** constants/alignment.js FROM_BL (scale_zoom.js) */
const FROM_BL: Record<string, number> = { left: 0, center: 0.5, right: 1, bottom: 0, middle: 0.5, top: 1 };

/** The axis fields the drag math reads (and `range`, which it writes). */
export interface DragAxis {
  /** 'x', 'x2', 'y3' */
  _id: string;
  /** 'xaxis', 'xaxis2' */
  _name: string;
  _length: number;
  _m: number;
  /** the range in the axis' own units (numbers, or date strings) */
  range: [any, any];
  /** r2l(range) as of the last axis draw (see the module note) */
  _rl: [number, number];
  /** range.slice() as of the last axis draw */
  _r: [any, any];
  fixedrange?: boolean;
  rangebreaks?: unknown;
  constraintoward?: string;
  tickmode?: string;
  autorange?: unknown;
  _autorangeInitial?: unknown;
  _rangeInitial0?: unknown;
  _rangeInitial1?: unknown;
  /** linearised value -> range value */
  l2r(v: number): any;
  r2l(v: any): number;
  p2l(px: number): number;
  limitRange?(): void;
  /** Plotly's setScale: refresh _m / _b from `range` (scaleZoom calls it); it leaves _r / _rl alone */
  setScale?(): void;
}

/** `snapshotAxis`: set `_r` / `_rl` from the current range (what Plotly's axis draw stores at the start of a gesture). */
export function snapshotAxis<A extends Pick<DragAxis, 'range' | 'r2l'>>(ax: A): A & Pick<DragAxis, '_rl' | '_r'> {
  const o = ax as A & Pick<DragAxis, '_rl' | '_r'>;
  o._r = [ax.range[0], ax.range[1]];
  o._rl = [ax.r2l(ax.range[0]), ax.r2l(ax.range[1])];
  return o;
}

// ---------------------------------------------------------------- links (calcLinks, 1252)

/** the result of calcLinks */
export interface Links<A extends DragAxis = DragAxis> {
  xaHash: Record<string, A>;
  yaHash: Record<string, A>;
  xaxes: A[];
  yaxes: A[];
  /** linked axis id -> the dragged axis id it follows */
  xLinks: Record<string, string>;
  yLinks: Record<string, string>;
  isSubplotConstrained: boolean;
}

/**
 * Axes linked to the dragged ones through a constraint (or match) group.
 * `exclude` (the matches result when computing links) removes the axes the
 * other kind of link already moves.
 */
export function calcLinks<A extends DragAxis>(
  getAxis: (id: string) => A | undefined,
  groups: readonly Record<string, unknown>[],
  xaHash: Record<string, A>,
  yaHash: Record<string, A>,
  exclude?: Pick<Links<A>, 'xaHash' | 'yaHash'>,
): Links<A> {
  let isSubplotConstrained = false;
  const xLinks: Record<string, string> = {};
  let yLinks: Record<string, string> = {};
  const xExclude = exclude?.xaHash;
  const yExclude = exclude?.yaHash;

  for (const group of groups) {
    // check if any of the x axes we're dragging is in this constraint group
    for (const xID in xaHash) {
      if (group[xID]) {
        // put the rest of these axes into xLinks, if we're not already dragging them
        for (const xLinkID in group) {
          if (!(exclude && (xExclude![xLinkID] || yExclude![xLinkID])) && !(xLinkID.charAt(0) === 'x' ? xaHash : yaHash)[xLinkID]) {
            xLinks[xLinkID] = xID;
          }
        }
        // check if the x and y axes of THIS drag are linked
        for (const yID in yaHash) {
          if (!(exclude && (xExclude![yID] || yExclude![yID])) && group[yID]) isSubplotConstrained = true;
        }
      }
    }
    // now the y axes: only outside links, the ones within the dragger are done
    for (const yID in yaHash) {
      if (group[yID]) {
        for (const yLinkID in group) {
          if (!(exclude && (xExclude![yLinkID] || yExclude![yLinkID])) && !(yLinkID.charAt(0) === 'x' ? xaHash : yaHash)[yLinkID]) {
            yLinks[yLinkID] = yID;
          }
        }
      }
    }
  }

  if (isSubplotConstrained) {
    // merge xLinks and yLinks: a constrained subplot applies both anyway (Lib.extendFlat)
    Object.assign(xLinks, yLinks);
    yLinks = {};
  }

  const xaHashLinked: Record<string, A> = {};
  const xaxesLinked: A[] = [];
  for (const id in xLinks) {
    const xa = getAxis(id);
    if (!xa) continue;
    xaxesLinked.push(xa);
    xaHashLinked[xa._id] = xa;
  }
  const yaHashLinked: Record<string, A> = {};
  const yaxesLinked: A[] = [];
  for (const id in yLinks) {
    const ya = getAxis(id);
    if (!ya) continue;
    yaxesLinked.push(ya);
    yaHashLinked[ya._id] = ya;
  }
  return { xaHash: xaHashLinked, yaHash: yaHashLinked, xaxes: xaxesLinked, yaxes: yaxesLinked, xLinks, yLinks, isSubplotConstrained };
}

// ---------------------------------------------------------------- drag state (recomputeAxisLists, 93-133)

/** a subplot as the drag state reads it (fullLayout._plots[id], overlays as subplot objects) */
export interface DragPlot<A extends DragAxis = DragAxis> {
  xaxis: A;
  yaxis: A;
  overlays: readonly { xaxis: A; yaxis: A }[];
}

export interface DragGroups {
  /** fullLayout._axisMatchGroups */
  match: readonly Record<string, unknown>[];
  /** fullLayout._axisConstraintGroups */
  constraint: readonly Record<string, unknown>[];
}

/** The per-dragger state recomputeAxisLists builds. */
export interface DragState<A extends DragAxis = DragAxis> {
  /** the dragger: which ends it moves ('ns' | 'n' | 's' | '' and 'ew' | 'e' | 'w' | '') */
  ns: string;
  ew: string;
  /** main axis lengths and offsets */
  pw: number;
  ph: number;
  xs: number;
  ys: number;
  xa0: A;
  ya0: A;
  xaHash: Record<string, A>;
  yaHash: Record<string, A>;
  xaxes: A[];
  yaxes: A[];
  /** set to the ew/ns value when the direction has an editable axis, else '' */
  xActive: string;
  yActive: string;
  allFixedRanges: boolean;
  matches: Links<A>;
  links: Links<A>;
  /** do we need to edit x / y ranges? ew / ns or a constraint (true) */
  editX: string | boolean;
  editY: string | boolean;
  /** every cartesian subplot's axes: updateSubplotRanges scales the linked ones */
  plots: readonly { xaxis: A; yaxis: A }[];
}

/** isDirectionActive (1056) */
export function isDirectionActive(axList: readonly DragAxis[], activeVal: string): string {
  for (const ax of axList) if (!ax.fixedrange) return activeVal;
  return '';
}

/**
 * recomputeAxisLists (93-133). Overlays' axes are dragged along only when the
 * dragger moves both directions (the maindrag and the corners).
 */
export function makeDragState<A extends DragAxis>(
  plot: DragPlot<A>,
  ns: string,
  ew: string,
  groups: DragGroups,
  getAxis: (id: string) => A | undefined,
  /** every cartesian subplot (fullLayout._subplots.cartesian): default the plot and its overlays */
  plots: readonly { xaxis: A; yaxis: A }[] = [plot, ...plot.overlays],
): DragState<A> {
  const xa0 = plot.xaxis;
  const ya0 = plot.yaxis;
  const xaHash: Record<string, A> = { [xa0._id]: xa0 };
  const yaHash: Record<string, A> = { [ya0._id]: ya0 };
  if (ns && ew) {
    for (const o of plot.overlays) {
      xaHash[o.xaxis._id] = o.xaxis;
      yaHash[o.yaxis._id] = o.yaxis;
    }
  }
  const xaxes = Object.values(xaHash);
  const yaxes = Object.values(yaHash);
  const xActive = isDirectionActive(xaxes, ew);
  const yActive = isDirectionActive(yaxes, ns);
  const matches = calcLinks(getAxis, groups.match, xaHash, yaHash);
  const links = calcLinks(getAxis, groups.constraint, xaHash, yaHash, matches);
  const spConstrained = links.isSubplotConstrained || matches.isSubplotConstrained;
  return {
    ns,
    ew,
    pw: xa0._length,
    ph: ya0._length,
    xs: (xa0 as any)._offset,
    ys: (ya0 as any)._offset,
    xa0,
    ya0,
    xaHash,
    yaHash,
    xaxes,
    yaxes,
    xActive,
    yActive,
    allFixedRanges: !yActive && !xActive,
    matches,
    links,
    editX: ew || spConstrained,
    editY: ns || spConstrained,
    plots,
  };
}

/** The dragger's ends from its class name ('nsewdrag', 'nwdrag', 'edrag', ...). */
export function draggerEnds(dragClass: string): { ns: string; ew: string } {
  const s = dragClass.replace(/drag$/, '');
  return { ns: (s.match(/[ns]/g) || []).join(''), ew: (s.match(/[ew]/g) || []).join('') };
}

// ---------------------------------------------------------------- cursor (getDragCursor, 1155)

export function getDragCursor(nsew: string, dragmode: unknown, isMainDrag: boolean): string {
  if (!nsew) return 'pointer';
  if (nsew === 'nsew') {
    // clear the cursor and use the one set on the draglayer
    if (isMainDrag) return '';
    if (dragmode === 'pan') return 'move';
    return 'crosshair';
  }
  return nsew.toLowerCase() + '-resize';
}

/** what a mouse down on the dragger does (prepFn, 188-205): shift swaps zoom and pan on the maindrag, ctrl pans; the other draggers always pan */
export function dragModeFor(dragmode: unknown, isMainDrag: boolean, allFixedRanges: boolean, mods: { shiftKey?: boolean; ctrlKey?: boolean }): unknown {
  let mode = dragmode;
  if (!allFixedRanges) {
    if (isMainDrag) {
      if (mods.shiftKey) {
        if (mode === 'pan') mode = 'zoom';
        else if (!selectingOrDrawing(mode)) mode = 'pan';
      } else if (mods.ctrlKey) {
        mode = 'pan';
      }
    } else {
      mode = 'pan';
    }
  }
  return mode;
}

/** dragbox.js selectingOrDrawing: select / lasso and the draw* modes */
function selectingOrDrawing(mode: unknown): boolean {
  return typeof mode === 'string' && (mode === 'select' || mode === 'lasso' || mode.indexOf('draw') === 0);
}

// ---------------------------------------------------------------- zoom (zoomMove 351-422, zoomAxRanges 1091)

/** the zoom box, px relative to the plot area */
export interface ZoomBox {
  l: number;
  r: number;
  w: number;
  t: number;
  b: number;
  h: number;
}

export type ZoomMode = '' | 'x' | 'y' | 'xy';

/**
 * zoomMove's box and mode. (x0, y0) is the mouse down position relative to
 * the maindrag; (dx0, dy0) the mouse travel since (css transform scale
 * `scaleX` / `scaleY` applied here, as Plotly does).
 */
export function zoomBox(state: DragState, x0: number, y0: number, dx0: number, dy0: number, scaleX = 1, scaleY = 1): { box: ZoomBox; zoomMode: ZoomMode } {
  const { pw, ph, links, matches, xActive, yActive } = state;
  const x1 = Math.max(0, Math.min(pw, scaleX * dx0 + x0));
  const y1 = Math.max(0, Math.min(ph, scaleY * dy0 + y0));
  let dx = Math.abs(x1 - x0);
  let dy = Math.abs(y1 - y0);
  const box = { l: Math.min(x0, x1), r: Math.max(x0, x1), t: Math.min(y0, y1), b: Math.max(y0, y1), w: 0, h: 0 };
  let zoomMode: ZoomMode;

  const noZoom = () => {
    zoomMode = '';
    box.r = box.l;
    box.t = box.b;
  };

  if (links.isSubplotConstrained) {
    if (dx > MINZOOM || dy > MINZOOM) {
      zoomMode = 'xy';
      if (dx / pw > dy / ph) {
        dy = (dx * ph) / pw;
        if (y0 > y1) box.t = y0 - dy;
        else box.b = y0 + dy;
      } else {
        dx = (dy * pw) / ph;
        if (x0 > x1) box.l = x0 - dx;
        else box.r = x0 + dx;
      }
    } else {
      noZoom();
    }
  } else if (matches.isSubplotConstrained) {
    if (dx > MINZOOM || dy > MINZOOM) {
      zoomMode = 'xy';
      const r0 = Math.min(box.l / pw, (ph - box.b) / ph);
      const r1 = Math.max(box.r / pw, (ph - box.t) / ph);
      box.l = r0 * pw;
      box.r = r1 * pw;
      box.b = (1 - r0) * ph;
      box.t = (1 - r1) * ph;
    } else {
      noZoom();
    }
  } else if (!yActive || dy < Math.min(Math.max(dx * 0.6, MINDRAG), MINZOOM)) {
    // small drags in one direction: only drag the other axis
    if (dx < MINDRAG || !xActive) {
      noZoom();
    } else {
      box.t = 0;
      box.b = ph;
      zoomMode = 'x';
    }
  } else if (!xActive || dx < Math.min(dy * 0.6, MINZOOM)) {
    box.l = 0;
    box.r = pw;
    zoomMode = 'y';
  } else {
    zoomMode = 'xy';
  }
  box.w = box.r - box.l;
  box.h = box.b - box.t;
  return { box, zoomMode: zoomMode! };
}

/**
 * zoomAxRanges (1091): write the zoomed range of every non-fixed axis into
 * `updates` (r0Fraction / r1Fraction are positions along the axis, 0 at the
 * range start); linked axes zoom about their centres.
 */
export function zoomAxRanges(axList: readonly DragAxis[], r0Fraction: number, r1Fraction: number, updates: Obj, linkedAxes?: readonly DragAxis[]) {
  for (const axi of axList) {
    if (axi.fixedrange) continue;
    if (axi.rangebreaks) {
      const isY = axi._id.charAt(0) === 'y';
      const r0F = isY ? 1 - r0Fraction : r0Fraction;
      const r1F = isY ? 1 - r1Fraction : r1Fraction;
      updates[axi._name + '.range[0]'] = axi.l2r(axi.p2l(r0F * axi._length));
      updates[axi._name + '.range[1]'] = axi.l2r(axi.p2l(r1F * axi._length));
    } else {
      const axRangeLinear0 = axi._rl[0];
      const axRangeLinearSpan = axi._rl[1] - axRangeLinear0;
      updates[axi._name + '.range[0]'] = axi.l2r(axRangeLinear0 + axRangeLinearSpan * r0Fraction);
      updates[axi._name + '.range[1]'] = axi.l2r(axRangeLinear0 + axRangeLinearSpan * r1Fraction);
    }
  }
  // zoom linked axes about their centers
  if (linkedAxes && linkedAxes.length) {
    const linkedR0Fraction = (r0Fraction + (1 - r1Fraction)) / 2;
    zoomAxRanges(linkedAxes, linkedR0Fraction, 1 - linkedR0Fraction, updates, []);
  }
}

/**
 * updateMatchedAxRange (695): matched axes take the range of the axis they
 * match. With `out` (the zoom box case) only keys are added to the updates;
 * otherwise the axis' range is set.
 */
export function updateMatchedAxRange(state: DragState, axLetter: 'x' | 'y', out?: Obj) {
  const { matches, xaxes, yaxes, xaHash, yaHash } = state;
  const matchedAxes = matches.isSubplotConstrained ? { x: yaxes, y: xaxes }[axLetter] : matches[(axLetter + 'axes') as 'xaxes' | 'yaxes'];
  const constrainedAxes = matches.isSubplotConstrained ? { x: xaxes, y: yaxes }[axLetter] : [];
  for (const ax of matchedAxes) {
    const axId = ax._id;
    const axId2 = matches.xLinks[axId] || matches.yLinks[axId];
    const ax2 = constrainedAxes[0] || xaHash[axId2] || yaHash[axId2];
    if (ax2) {
      if (out) {
        out[ax._name + '.range[0]'] = out[ax2._name + '.range[0]'];
        out[ax._name + '.range[1]'] = out[ax2._name + '.range[1]'];
      } else {
        ax.range = [ax2.range[0], ax2.range[1]];
      }
    }
  }
}

/** computeZoomUpdates (424-440): the zoom box as range updates (`updates` keys in Plotly's order) */
export function computeZoomUpdates(state: DragState, zoomMode: ZoomMode, box: ZoomBox): Obj {
  const updates: Obj = {};
  const { pw, ph } = state;
  if (zoomMode === 'xy' || zoomMode === 'x') {
    zoomAxRanges(state.xaxes, box.l / pw, box.r / pw, updates, state.links.xaxes);
    updateMatchedAxRange(state, 'x', updates);
  }
  if (zoomMode === 'xy' || zoomMode === 'y') {
    zoomAxRanges(state.yaxes, (ph - box.b) / ph, (ph - box.t) / ph, updates, state.links.yaxes);
    updateMatchedAxRange(state, 'y', updates);
  }
  return updates;
}

// ---------------------------------------------------------------- pan and end drags (plotDrag 557, dragAxList 1118, dZoom 1150)

/** dragAxList (1118): shift every non-fixed axis by `pix` pixels (the range keeps its span) */
export function dragAxList(axList: readonly DragAxis[], pix: number) {
  for (const axi of axList) {
    if (axi.fixedrange) continue;
    if (axi.rangebreaks) {
      const p0 = 0;
      const p1 = axi._length;
      const d0 = axi.p2l(p0 + pix) - axi.p2l(p0);
      const d1 = axi.p2l(p1 + pix) - axi.p2l(p1);
      const delta = (d0 + d1) / 2;
      axi.range = [axi.l2r(axi._rl[0] - delta), axi.l2r(axi._rl[1] - delta)];
    } else {
      axi.range = [axi.l2r(axi._rl[0] - pix / axi._m), axi.l2r(axi._rl[1] - pix / axi._m)];
    }
    if (axi.limitRange) axi.limitRange();
  }
}

/**
 * dZoom (1150): the common transform for dragging one end of an axis.
 * d > 0 compresses the scale (the cursor is over the plot, the end follows it),
 * d < 0 expands it nonlinearly so you can expand far.
 */
export function dZoom(d: number): number {
  return 1 - (d >= 0 ? Math.min(d, 0.9) : 1 / (1 / Math.max(d, -0.3) + 3.222));
}

/** scale_zoom.js: scale the axis range by `factor` about a fraction of it (default: constraintoward) */
export function scaleZoom(ax: DragAxis, factor: number, centerFraction?: number) {
  if (centerFraction === undefined) centerFraction = FROM_BL[ax.constraintoward || 'center'];
  const rangeLinear = [ax.r2l(ax.range[0]), ax.r2l(ax.range[1])];
  const center = rangeLinear[0] + (rangeLinear[1] - rangeLinear[0]) * centerFraction;
  ax.range = [ax.l2r(center + (rangeLinear[0] - center) * factor), ax.l2r(center + (rangeLinear[1] - center) * factor)];
  if (ax.setScale) ax.setScale();
}

/**
 * The range side of updateSubplots (872-1030): while a drag moves the plot
 * layers by a viewbox, every axis linked by a constraint (`links`) is
 * rescaled from its start-of-drag range by the viewbox's scale factor
 * (scaleAndGetShift), which is what the live `plotly_relayouting` payload
 * reports for those axes. The layer translation / clip part is the caller's.
 * `viewBox` is `[xStart, yStart, xSize, ySize]` px.
 */
export function updateSubplotRanges(state: DragState, viewBox: readonly number[]) {
  const { xa0, ya0, matches, links, editX, editY, xaHash, yaHash } = state;
  const xScaleFactor = viewBox[2] / xa0._length;
  const yScaleFactor = viewBox[3] / ya0._length;

  // 0 means this axis is never scaled (getLinkedScaleFactor)
  const linkedScaleFactor = (ax: DragAxis): number => {
    if (ax.fixedrange) return 0;
    if (editX && links.xaHash[ax._id]) return xScaleFactor;
    if (editY && (links.isSubplotConstrained ? links.xaHash : links.yaHash)[ax._id]) return yScaleFactor;
    return 0;
  };
  const scaleLinked = (ax: DragAxis, factor: number) => {
    if (factor) {
      ax.range = [ax._r[0], ax._r[1]];
      scaleZoom(ax, factor);
    }
  };

  for (const sp of state.plots) {
    const xa = sp.xaxis;
    const ya = sp.yaxis;
    const editX2 = (editX || matches.isSubplotConstrained) && !xa.fixedrange && xaHash[xa._id];
    const editY2 = (editY || matches.isSubplotConstrained) && !ya.fixedrange && yaHash[ya._id];
    if (!editX2 && !matches.xaHash[xa._id] && !matches.yaHash[xa._id]) scaleLinked(xa, linkedScaleFactor(xa));
    if (!editY2 && !matches.yaHash[ya._id] && !matches.xaHash[ya._id]) scaleLinked(ya, linkedScaleFactor(ya));
  }
}

/**
 * plotDrag (557-694): move or resize the axes for a mouse travel of (dx, dy)
 * px (css scale applied), writing the ranges. Returns the viewbox
 * `[xStart, yStart, xSize, ySize]` Plotly scales the plot layers by.
 * `ax._rl` / `ax._r` must be the values from the start of the gesture.
 */
export function plotDrag(state: DragState, dx: number, dy: number, scaleX = 1, scaleY = 1): [number, number, number, number] {
  dx = dx * scaleX;
  dy = dy * scaleY;
  const { pw, ph, xActive, yActive, xaxes, yaxes, links, matches } = state;

  if (xActive === 'ew' || yActive === 'ns') {
    let spDx = xActive ? -dx : 0;
    let spDy = yActive ? -dy : 0;
    if (matches.isSubplotConstrained) {
      if (xActive && yActive) {
        const frac = (dx / pw - dy / ph) / 2;
        dx = frac * pw;
        dy = -frac * ph;
        spDx = -dx;
        spDy = -dy;
      }
      if (yActive) spDx = (-spDy * pw) / ph;
      else spDy = (-spDx * ph) / pw;
    }
    if (xActive) {
      dragAxList(xaxes, dx);
      updateMatchedAxRange(state, 'x');
    }
    if (yActive) {
      dragAxList(yaxes, dy);
      updateMatchedAxRange(state, 'y');
    }
    updateSubplotRanges(state, [spDx, spDy, pw, ph]);
    return [spDx, spDy, pw, ph];
  }

  // dz: set a new value for one end (0 or 1) of an axis array, and return a pixel shift for that end for the viewbox
  const dz = (axArray: readonly DragAxis[], end: 0 | 1, d: number): number => {
    const otherEnd = 1 - end;
    let movedAx: DragAxis | undefined;
    let newLinearizedEnd = 0;
    for (const axi of axArray) {
      if (axi.fixedrange) continue;
      movedAx = axi;
      newLinearizedEnd = axi._rl[otherEnd] + (axi._rl[end] - axi._rl[otherEnd]) / dZoom(d / axi._length);
      const newEnd = axi.l2r(newLinearizedEnd);
      // l2r comes back false or undefined past the end of the valid ranges: stop
      if ((newEnd as unknown) !== false && newEnd !== undefined) axi.range[end] = newEnd;
    }
    return (movedAx!._length * (movedAx!._rl[end] - newLinearizedEnd)) / (movedAx!._rl[end] - movedAx!._rl[otherEnd]);
  };

  const dxySign = (xActive === 'w') === (yActive === 'n') ? 1 : -1;
  if (xActive && yActive && (links.isSubplotConstrained || matches.isSubplotConstrained)) {
    // dragging a corner of a constrained subplot: respect the fixed corner, but harmonize dx and dy
    const dxyFraction = (dx / pw + (dxySign * dy) / ph) / 2;
    dx = dxyFraction * pw;
    dy = dxySign * dxyFraction * ph;
  }

  let xStart: number;
  let yStart: number;

  if (xActive === 'w') dx = dz(xaxes, 0, dx);
  else if (xActive === 'e') dx = dz(xaxes, 1, -dx);
  else if (!xActive) dx = 0;

  if (yActive === 'n') dy = dz(yaxes, 1, dy);
  else if (yActive === 's') dy = dz(yaxes, 0, -dy);
  else if (!yActive) dy = 0;

  xStart = xActive === 'w' ? dx : 0;
  yStart = yActive === 'n' ? dy : 0;

  if (
    (links.isSubplotConstrained && !matches.isSubplotConstrained) ||
    // NW or SE on matching axes: a symmetric zoom
    (matches.isSubplotConstrained && xActive && yActive && dxySign > 0)
  ) {
    if (matches.isSubplotConstrained || (!xActive && yActive.length === 1)) {
      // dragging one end of the y axis of a constrained subplot: scale the other axis the same about its middle
      for (const ax of xaxes) {
        ax.range = [ax._r[0], ax._r[1]];
        scaleZoom(ax, 1 - dy / ph);
      }
      dx = (dy * pw) / ph;
      xStart = dx / 2;
    }
    if (matches.isSubplotConstrained || (!yActive && xActive.length === 1)) {
      for (const ax of yaxes) {
        ax.range = [ax._r[0], ax._r[1]];
        scaleZoom(ax, 1 - dx / pw);
      }
      dy = (dx * ph) / pw;
      yStart = dy / 2;
    }
  }

  if (!matches.isSubplotConstrained || !yActive) updateMatchedAxRange(state, 'x');
  if (!matches.isSubplotConstrained || !xActive) updateMatchedAxRange(state, 'y');
  let xSize = pw - dx;
  let ySize = ph - dy;
  if (matches.isSubplotConstrained && !(xActive && yActive)) {
    if (xActive) {
      yStart = xStart ? 0 : (dx * ph) / pw;
      ySize = (xSize * ph) / pw;
    } else {
      xStart = yStart ? 0 : (dy * pw) / ph;
      xSize = (ySize * pw) / ph;
    }
  }
  updateSubplotRanges(state, [xStart, yStart, xSize, ySize]);
  return [xStart, yStart, xSize, ySize];
}

// ---------------------------------------------------------------- live update keys (ticksAndAnnotations, 724-767)

/** a subplot overlaid on the dragged one, as ticksAndAnnotations reads it */
export type SyncedOverlay<A extends DragAxis = DragAxis> = { xaxis: A; yaxis: A };

/**
 * The axis ids whose ranges a drag step reports, in Plotly's order: the
 * dragged axes, the linked ones, the matched ones, then the overlaid subplots'
 * synced axes (`tickmode: 'sync'`) even when unchanged, fixedrange or not (Plotly tests the overlay plotinfo's
 * fixedrange, which is never set).
 */
export function activeAxisIds(state: DragState, overlays: readonly SyncedOverlay[]): string[] {
  const ids: string[] = [];
  const pushActive = (axList: readonly DragAxis[]) => {
    for (const ax of axList) if (!ax.fixedrange) ids.push(ax._id);
  };
  const pushSynced = (axisType: 'xaxis' | 'yaxis') => {
    for (const o of overlays) {
      const ax = o[axisType];
      if (ax.tickmode === 'sync' && !ids.includes(ax._id)) ids.push(ax._id);
    }
  };
  if (state.editX) {
    pushActive(state.xaxes);
    pushActive(state.links.xaxes);
    pushActive(state.matches.xaxes);
    pushSynced('xaxis');
  }
  if (state.editY) {
    pushActive(state.yaxes);
    pushActive(state.links.yaxes);
    pushActive(state.matches.yaxes);
    pushSynced('yaxis');
  }
  return ids;
}

/** the `updates` ticksAndAnnotations records: `<axName>.range[0]` / `[1]` per id, in order */
export function rangeUpdates(ids: readonly string[], getAxis: (id: string) => DragAxis | undefined): Obj {
  const updates: Obj = {};
  for (const id of ids) {
    const ax = getAxis(id);
    if (!ax) continue;
    updates[ax._name + '.range[0]'] = ax.range[0];
    updates[ax._name + '.range[1]'] = ax.range[1];
  }
  return updates;
}

// ---------------------------------------------------------------- double-click (770-851)

export type DoubleClickConfig = 'reset+autosize' | 'reset' | 'autosize' | false;

/**
 * doubleClick's relayout attributes. 'reset+autosize' resets when any of the
 * dragged (or matched) axes is off its initial range, else autosizes.
 * `attrs` has Plotly's key order (`<ax>.autorange` / `<ax>.range` per axis).
 */
export function doubleClickAttrs(state: DragState, config: DoubleClickConfig): Obj {
  const { xActive, yActive, xaxes, yaxes, matches, links } = state;
  let axList: DragAxis[] = [];
  if (xActive) axList = axList.concat(xaxes);
  if (yActive) axList = axList.concat(yaxes);
  if (matches.xaxes) axList = axList.concat(matches.xaxes);
  if (matches.yaxes) axList = axList.concat(matches.yaxes);

  const attrs: Obj = {};
  let mode: string | false = config;

  // If any main axis is not at its initial range (or autoranged, when there is no initial range) reset; if all are, autosize.
  if (config === 'reset+autosize') {
    mode = 'autosize';
    for (const ax of axList) {
      const r0 = ax._rangeInitial0;
      const r1 = ax._rangeInitial1;
      const hasRangeInitial = r0 !== undefined || r1 !== undefined;
      if ((hasRangeInitial && ((r0 !== undefined && r0 !== ax.range[0]) || (r1 !== undefined && r1 !== ax.range[1]))) || (!hasRangeInitial && ax.autorange !== true)) {
        mode = 'reset';
        break;
      }
    }
  }

  if (mode === 'autosize') {
    // the linked axes are not set here, so relayout marks them shrinkable and only the requested axes autosize
    for (const ax of axList) if (!ax.fixedrange) attrs[ax._name + '.autorange'] = true;
  } else if (mode === 'reset') {
    // reset all linked axes too, to get back to the fully-auto-with-constraints situation
    if (xActive || links.isSubplotConstrained) axList = axList.concat(links.xaxes);
    if (yActive && !links.isSubplotConstrained) axList = axList.concat(links.yaxes);
    if (links.isSubplotConstrained) {
      if (!xActive) axList = axList.concat(xaxes);
      else if (!yActive) axList = axList.concat(yaxes);
    }
    for (const ax of axList) {
      if (ax.fixedrange) continue;
      const axName = ax._name;
      const autorangeInitial = ax._autorangeInitial;
      if (ax._rangeInitial0 === undefined && ax._rangeInitial1 === undefined) {
        attrs[axName + '.autorange'] = true;
      } else if (ax._rangeInitial0 === undefined) {
        attrs[axName + '.autorange'] = autorangeInitial;
        attrs[axName + '.range'] = [null, ax._rangeInitial1];
      } else if (ax._rangeInitial1 === undefined) {
        attrs[axName + '.range'] = [ax._rangeInitial0, null];
        attrs[axName + '.autorange'] = autorangeInitial;
      } else {
        attrs[axName + '.range'] = [ax._rangeInitial0, ax._rangeInitial1];
      }
    }
  }
  return attrs;
}

// ---------------------------------------------------------------- wheel (zoomWheel 461-556)

/** the zoom factor for a wheel event: exp(-clamp(-deltaY, +-20) / 200). `wheelDelta` is the legacy fallback when deltaY is not finite; undefined when neither is. */
export function wheelZoomFactor(deltaY: number, wheelDelta?: number): number | undefined {
  let delta = -deltaY;
  if (!isFinite(delta)) delta = (wheelDelta as number) / 10;
  if (!isFinite(delta)) return undefined;
  return Math.exp(-Math.min(Math.max(delta, -20), 20) / 200);
}

/** the cursor as fractions of the mainplot's nsewdrag box (client px): x from the left, y from the bottom */
export function wheelFractions(clientX: number, clientY: number, gbb: { left: number; bottom: number; width: number; height: number }): { xfrac: number; yfrac: number } {
  return { xfrac: (clientX - gbb.left) / gbb.width, yfrac: (gbb.bottom - clientY) / gbb.height };
}

/** zoomWheelOneAxis (505): zoom one axis about a fraction of its range */
export function zoomWheelOneAxis(ax: DragAxis, centerFraction: number, zoom: number) {
  if (ax.fixedrange) return;
  const axRange = [ax.r2l(ax.range[0]), ax.r2l(ax.range[1])];
  const v0 = axRange[0] + (axRange[1] - axRange[0]) * centerFraction;
  ax.range = [ax.l2r(v0 + (axRange[0] - v0) * zoom), ax.l2r(v0 + (axRange[1] - v0) * zoom)];
}

/**
 * zoomWheel's range math: zoom the dragged axes about the cursor (the
 * constrained-only direction about its centre), then the matched ones follow.
 * Linked (scaleanchor) axes are rescaled like updateSubplots does.
 * Returns the viewbox of the plot layers (`scrollViewBox` in, the next out).
 */
export function zoomWheel(
  state: DragState,
  zoom: number,
  xfrac: number,
  yfrac: number,
  scrollViewBox: [number, number, number, number] = [0, 0, state.pw, state.ph],
): [number, number, number, number] {
  const vb: [number, number, number, number] = [scrollViewBox[0], scrollViewBox[1], scrollViewBox[2], scrollViewBox[3]];
  if (state.editX) {
    // if we're only zooming this axis because of constraints, zoom it about the center
    if (!state.ew) xfrac = 0.5;
    for (const ax of state.xaxes) zoomWheelOneAxis(ax, xfrac, zoom);
    updateMatchedAxRange(state, 'x');
    vb[2] *= zoom;
    vb[0] += vb[2] * xfrac * (1 / zoom - 1);
  }
  if (state.editY) {
    if (!state.ns) yfrac = 0.5;
    for (const ax of state.yaxes) zoomWheelOneAxis(ax, yfrac, zoom);
    updateMatchedAxRange(state, 'y');
    vb[3] *= zoom;
    vb[1] += vb[3] * (1 - yfrac) * (1 / zoom - 1);
  }
  updateSubplotRanges(state, vb);
  return vb;
}

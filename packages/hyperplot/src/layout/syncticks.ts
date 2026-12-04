/**
 * tickmode 'sync': an overlaying axis takes its ticks from the axis it
 * overlays. Ported from plotly.js v4.3.1 axes.js syncTicks (1423-1465), with
 * the calcTicks branch that routes to it (the follower still runs prepTicks
 * first for its own dtick / rounding, then skips tick generation).
 *
 * Every non-hidden base tick (major and minor) is moved through pixels:
 * base.l2p(x) then follower.p2l. Labels come from the follower's own tick
 * formatting, with first / last set from the base's labelled major ticks (for
 * showexponent / showtickprefix / showticksuffix 'first' and 'last'). Minor
 * base ticks stay minor on the follower, with empty text. Not ported:
 * rangebreaks (the final filterRangeBreaks).
 */
import { prepTicks, tickText, type TickAxis } from './ticks';

/** a base tick as calcTicks records it in `_vals` */
export interface SyncBaseTick {
  /** linearized axis value */
  x: number;
  noTick?: boolean;
  minor?: boolean;
}

/** the overlaid axis: its last computed ticks and its value to pixel map (set_convert l2p, which rounds to 0.01 px) */
export interface SyncBaseAxis {
  _vals?: readonly SyncBaseTick[];
  l2p(v: number): number;
}

/** the overlaying axis: pixel to linearized value */
export interface SyncFollowerAxis {
  p2l(px: number): number;
}

/** first / last labelled major base tick (axes.tickText positionFlags) */
export interface SyncPositionFlags {
  first: boolean;
  last: boolean;
}

export interface SyncTickBase {
  x: number;
  text: string;
  minor?: boolean;
}

/**
 * Plotly's syncTicks. `makeTick(value, flags)` is axes.tickText for the
 * follower's type: it returns the tick object ({ x, text, ... }).
 */
export function syncTicks<T extends SyncTickBase>(
  ax: SyncFollowerAxis,
  base: SyncBaseAxis,
  makeTick: (value: number, flags: SyncPositionFlags) => T,
): T[] {
  const out: T[] = [];
  const vals = base._vals;
  if (!vals) return out;
  // indices of the first and last labelled (major, not noTick) base ticks
  let firstMajorIdx = -1;
  let lastMajorIdx = -1;
  for (let j = 0; j < vals.length; j++) {
    if (vals[j].noTick || vals[j].minor) continue;
    if (firstMajorIdx === -1) firstMajorIdx = j;
    lastMajorIdx = j;
  }
  for (let i = 0; i < vals.length; i++) {
    if (vals[i].noTick) continue;
    const pos = base.l2p(vals[i].x);
    const tick = makeTick(ax.p2l(pos), { first: i === firstMajorIdx, last: i === lastMajorIdx });
    if (vals[i].minor) {
      tick.minor = true;
      tick.text = '';
    }
    out.push(tick);
  }
  return out;
}

/** the follower fields linear tick formatting reads (a TickAxis whose p2l is the axis' own) */
export interface SyncLinearAxis extends TickAxis, SyncFollowerAxis {}

export interface SyncLinearTick extends SyncTickBase {
  x: number;
  text: string;
}

/**
 * Sync ticks for a linear follower: prepTicks (dtick, tick0, label rounding
 * from the follower's own range and length, as calcTicks does before
 * branching), then tickText with the first / last flags. Mutates the axis'
 * tick fields like prepTicks does. As in Plotly, prepTicks only recomputes
 * dtick while the axis has none (tickmode 'sync' is not 'auto'), so a
 * follower keeps its first dtick; clear `ax.dtick` to force a recompute.
 */
export function syncLinearTicks(ax: SyncLinearAxis, base: SyncBaseAxis): SyncLinearTick[] {
  prepTicks(ax);
  return syncTicks<SyncLinearTick>(ax, base, (v, { first, last }) => {
    // ticks.tickText takes index / count; pick the pair that sets exactly these flags
    const index = first ? 0 : 1;
    const count = last ? index + 1 : index + 2;
    return { x: v, text: tickText(ax, v, index, count) };
  });
}

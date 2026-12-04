/**
 * Axis references for multi-axis charts: a trace names its axes by id ('x2'),
 * its subplot is the two ids joined ('x2y3'). Pure helpers; the axis-id
 * functions themselves live in subplots.ts (ported from axis_ids.js) and are
 * re-exported here so chart, overlay and interaction code has one import.
 */
import {
  allAxes,
  cleanId,
  counterLetter,
  getAxis,
  id2name,
  idSort,
  listAxes,
  name2id,
  subplotSort,
  type AxisLetter,
  type SubplotAxis,
  type SubplotLayout,
} from './subplots';

export { allAxes, cleanId, counterLetter, getAxis, id2name, idSort, listAxes, name2id, subplotSort };
export type { AxisLetter };

/** The part of a full trace that names its axes. */
export interface TraceAxisRef {
  xaxis: string;
  yaxis: string;
}

/** A trace's axes: `{ xa, ya }`. Throws when the layout lacks one (supplySubplotDefaults creates every axis a trace names). */
export function axesOf(fl: SubplotLayout, t: TraceAxisRef): { xa: SubplotAxis; ya: SubplotAxis } {
  const xa = getAxis(fl, t.xaxis);
  const ya = getAxis(fl, t.yaxis);
  if (!xa || !ya) throw new Error(`hyperplot: trace axes ${t.xaxis}${t.yaxis} are not in the layout`);
  return { xa, ya };
}

/** A trace's subplot id: 'x2y3' (Plotly's `xaxis._id + yaxis._id`). */
export function subplotOf(t: TraceAxisRef): string {
  return t.xaxis + t.yaxis;
}

/** 'x' or 'y' */
export function letterOf(ax: Pick<SubplotAxis, '_id'>): AxisLetter {
  return ax._id.charAt(0) as AxisLetter;
}

/** The axis ids of a subplot id: 'x2y3' -> ['x2', 'y3'] */
export function splitSubplot(subplot: string): [string, string] {
  const m = /^(x[0-9]*)(y[0-9]*)$/.exec(subplot);
  if (!m) throw new Error(`hyperplot: ${subplot} is not a subplot id`);
  return [m[1], m[2]];
}

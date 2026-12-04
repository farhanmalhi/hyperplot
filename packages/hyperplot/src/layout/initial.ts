/**
 * Initial axis state for reset (modebar "reset axes", double click) and the
 * spike toggle. Ported from plotly.js v4.3.1 axes.js saveRangeInitial /
 * saveShowSpikeInitial (called from plot_api.js after the first autorange, and
 * on the first plot) and lib/relink_private.js (what keeps the stored values
 * across Plotly.react).
 *
 * The values live on the axes as Plotly's private fields so event payloads and
 * the reset gesture read them under the same names.
 */
import { allAxes, listAxes, type SubplotAxis, type SubplotLayout } from './subplots';

/** What Plotly keeps on an axis for reset. */
export interface InitialFields {
  /** undefined when that end was autoranged (autorange 'min' / 'max reversed' for 0, 'max' / 'min reversed' for 1) */
  _rangeInitial0?: number;
  _rangeInitial1?: number;
  _autorangeInitial?: SubplotAxis['autorange'];
  _showSpikeInitial?: boolean;
}

export type InitialAxis = SubplotAxis & InitialFields;

/** 'on' when every axis shows spikes (the modebar spike toggle's state) */
export interface InitialLayoutFields {
  _cartesianSpikesEnabled?: 'on' | 'off';
}

const AXIS_INITIAL_KEYS = ['_rangeInitial0', '_rangeInitial1', '_autorangeInitial', '_showSpikeInitial'] as const;

/**
 * axes.saveRangeInitial: store each axis' range the first time it is not
 * plain autorange (or, with `overwrite`, whenever it changed). Call after the
 * constraints were enforced, on the first plot. Returns whether any axis changed.
 */
export function saveRangeInitial(fl: SubplotLayout, overwrite = false): boolean {
  let hasOneAxisChanged = false;
  for (const axis of listAxes(fl)) {
    const ax = axis as InitialAxis;
    const isNew = ax._rangeInitial0 === undefined && ax._rangeInitial1 === undefined;
    const hasChanged = isNew || ax.range[0] !== ax._rangeInitial0 || ax.range[1] !== ax._rangeInitial1;
    const autorange = ax.autorange;
    if ((isNew && autorange !== true) || (overwrite && hasChanged)) {
      ax._rangeInitial0 = autorange === 'min' || autorange === 'max reversed' ? undefined : ax.range[0];
      ax._rangeInitial1 = autorange === 'max' || autorange === 'min reversed' ? undefined : ax.range[1];
      ax._autorangeInitial = autorange;
      hasOneAxisChanged = true;
    }
  }
  return hasOneAxisChanged;
}

/**
 * axes.saveShowSpikeInitial: store each axis' showspikes the first time (or,
 * with `overwrite`, when it changed) and set fl._cartesianSpikesEnabled.
 * Plotly compares against `ax._showspikes` (a field nothing sets), so with
 * `overwrite` every axis counts as changed; kept as is.
 */
export function saveShowSpikeInitial(fl: SubplotLayout, overwrite = false): boolean {
  let hasOneAxisChanged = false;
  let allSpikesEnabled: 'on' | 'off' = 'on';
  for (const axis of listAxes(fl)) {
    const ax = axis as InitialAxis & { showspikes?: boolean; _showspikes?: boolean };
    // the layout does not coerce showspikes (no spike support yet): read the input, default false as Plotly
    const showspikes = ax.showspikes ?? (ax._input as { showspikes?: unknown } | undefined)?.showspikes === true;
    const isNew = ax._showSpikeInitial === undefined;
    const hasChanged = isNew || !(showspikes === ax._showspikes);
    if (isNew || (overwrite && hasChanged)) {
      ax._showSpikeInitial = showspikes;
      hasOneAxisChanged = true;
    }
    if (allSpikesEnabled === 'on' && !showspikes) allSpikesEnabled = 'off';
  }
  (fl as SubplotLayout & InitialLayoutFields)._cartesianSpikesEnabled = allSpikesEnabled;
  return hasOneAxisChanged;
}

/**
 * relinkPrivateKeys for the initial state: a new full layout (from
 * react / newPlot on an existing chart) takes the stored initial fields of
 * the axis with the same name, unless it already has the key. Axes that are
 * gone are dropped, new ones start empty. Also carries _cartesianSpikesEnabled.
 */
export function relinkInitial(prevFl: SubplotLayout | null | undefined, fl: SubplotLayout): void {
  if (!prevFl) return;
  for (const prev of allAxes(prevFl)) {
    const next = fl[prev._name] as unknown as Record<string, unknown> | undefined;
    if (!next || typeof next !== 'object') continue;
    const from = prev as unknown as Record<string, unknown>;
    for (const k of AXIS_INITIAL_KEYS) {
      if (k in from && !(k in next)) next[k] = from[k];
    }
  }
  const prevSpikes = (prevFl as SubplotLayout & InitialLayoutFields)._cartesianSpikesEnabled;
  const target = fl as SubplotLayout & InitialLayoutFields;
  if (prevSpikes !== undefined && !('_cartesianSpikesEnabled' in target)) target._cartesianSpikesEnabled = prevSpikes;
}

/**
 * Capability manifest: an explicit allow-list of every figure attribute the
 * GPU engine renders correctly. Anything not listed, including attributes
 * we have never heard of, routes the whole chart to Plotly (PRD 5.4). The
 * list only grows when an attribute passes the image and event parity suites.
 */

import { resolveAxisType } from '../layout/axistype';
import { isValidScale } from '../layout/colorscale';

type Validator = (v: unknown) => boolean;
type Rule = true | Validator | { [key: string]: Rule };

const any: Rule = true;
const isNum: Validator = (v) => typeof v === 'number' && Number.isFinite(v);
const nonNeg: Validator = (v) => isNum(v) && (v as number) >= 0;
const unit: Validator = (v) => isNum(v) && (v as number) >= 0 && (v as number) <= 1;
const isStr: Validator = (v) => typeof v === 'string';
const isBool: Validator = (v) => typeof v === 'boolean';
const oneOf =
  (...vals: unknown[]): Validator =>
  (v) =>
    vals.includes(v);

const SAMPLE = 1000;
const DATE_LIKE = /^\s*-?\d{4}-\d{1,2}(-\d{1,2})?([ T]\d{1,2}(:\d{1,2}(:\d{1,2}(\.\d+)?)?)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/;
const NUMERIC_JUNK = /^['"%,$#\s']+|[, ]|['"%,$#\s']+$/g;

const arrayLike: Validator = (v) =>
  Array.isArray(v) || (ArrayBuffer.isView(v) && !(v instanceof DataView) && !(v instanceof BigInt64Array) && !(v instanceof BigUint64Array));

/** Numeric data for a linear axis (Plotly autotype would pick 'linear'). */
export const numericArray: Validator = (v) => {
  if (ArrayBuffer.isView(v)) return !(v instanceof DataView) && !(v instanceof BigInt64Array) && !(v instanceof BigUint64Array);
  if (!Array.isArray(v)) return false;
  const n = v.length;
  const step = Math.max(1, Math.floor(n / SAMPLE));
  for (let i = 0; i < n; i += step) {
    const e = v[i];
    if (e === null || e === undefined) continue;
    if (typeof e === 'number') continue;
    if (typeof e === 'string') {
      if (DATE_LIKE.test(e)) return false;
      const s = e.replace(NUMERIC_JUNK, '');
      if (s !== '' && Number.isFinite(Number(s))) continue;
    }
    return false;
  }
  return true;
};

const isColor: Validator = (v) => typeof v === 'string';
const font: Rule = { family: isStr, size: nonNeg, color: isColor };
const title: Rule = (v: unknown) =>
  typeof v === 'string' || (typeof v === 'object' && v !== null && checkObj(v as Record<string, unknown>, TITLE, '', []).length === 0);
const TITLE: Rule = { text: isStr, font };

const AXIS: Rule = {
  title,
  type: oneOf('linear', '-', 'date', 'log', 'category'),
  // category ordering by trace or by name; value orders (total/mean…) need calcdata aggregation
  categoryorder: oneOf('trace', 'category ascending', 'category descending', 'array'),
  categoryarray: (v) => Array.isArray(v) && v.every((e) => typeof e === 'string' || isNum(e)),
  tickangle: oneOf('auto'),
  range: (v) => Array.isArray(v) && v.length === 2 && v.every((e) => e === null || isNum(e) || typeof e === 'string'),
  autorange: oneOf(true, false, 'reversed'),
  rangemode: oneOf('normal', 'tozero', 'nonnegative'),
  showgrid: isBool,
  gridcolor: isColor,
  gridwidth: nonNeg,
  zeroline: isBool,
  zerolinecolor: isColor,
  zerolinewidth: nonNeg,
  showticklabels: isBool,
  tickfont: font,
  ticks: oneOf('', 'outside', 'inside'),
  ticklen: nonNeg,
  tickwidth: nonNeg,
  tickcolor: isColor,
  showline: isBool,
  linecolor: isColor,
  linewidth: nonNeg,
  nticks: nonNeg,
  tickmode: oneOf('auto'),
  tickformat: isStr,
  hoverformat: isStr,
  exponentformat: oneOf('none', 'e', 'E', 'power', 'SI', 'B', 'SI extended'),
  showexponent: oneOf('all', 'none'),
  minexponent: nonNeg,
  separatethousands: isBool,
  fixedrange: isBool,
  uirevision: any,
  automargin: oneOf(false),
};

/** layout.legend (one legend; overlay/legend.ts ports legend/defaults.js, draw.js and handle_click.js) */
const LEGEND_FONT: Rule = { family: isStr, size: nonNeg, color: isColor, weight: any, style: any, variant: any, textcase: any, lineposition: any, shadow: any };
const LEGEND_CLICK = oneOf('toggle', 'toggleothers', false);
const LEGEND: Rule = {
  visible: isBool,
  bgcolor: isColor,
  bordercolor: isColor,
  borderwidth: nonNeg,
  font: LEGEND_FONT,
  grouptitlefont: LEGEND_FONT,
  orientation: oneOf('v', 'h'),
  xref: oneOf('paper', 'container'),
  yref: oneOf('paper', 'container'),
  x: isNum,
  y: isNum,
  xanchor: oneOf('auto', 'left', 'center', 'right'),
  yanchor: oneOf('auto', 'top', 'middle', 'bottom'),
  traceorder: (v) => typeof v === 'string' && /^(normal|(reversed|grouped)(\+(reversed|grouped))?)$/.test(v),
  tracegroupgap: nonNeg,
  entrywidth: nonNeg,
  entrywidthmode: oneOf('fraction', 'pixels'),
  indentation: isNum,
  itemsizing: oneOf('trace', 'constant'),
  itemwidth: nonNeg,
  itemheight: nonNeg,
  itemclick: LEGEND_CLICK,
  itemdoubleclick: LEGEND_CLICK,
  groupclick: oneOf('toggleitem', 'togglegroup'),
  groupdoubleclick: oneOf('toggleitem', 'togglegroup'),
  maxheight: nonNeg,
  valign: oneOf('top', 'middle', 'bottom'),
  title: { text: any, font: LEGEND_FONT, side: oneOf('top', 'left', 'top left', 'top center', 'top right') },
  titleclick: LEGEND_CLICK,
  titledoubleclick: LEGEND_CLICK,
  uirevision: any,
};

const LAYOUT: Rule = {
  width: nonNeg,
  height: nonNeg,
  autosize: isBool,
  margin: { l: nonNeg, r: nonNeg, t: nonNeg, b: nonNeg, pad: nonNeg, autoexpand: isBool },
  paper_bgcolor: isColor,
  plot_bgcolor: isColor,
  font,
  title,
  showlegend: isBool,
  legend: LEGEND,
  hovermode: oneOf('closest', false),
  hoverdistance: nonNeg,
  dragmode: oneOf('zoom', 'pan', false),
  uirevision: any,
  datarevision: any,
  separators: isStr,
  colorway: (v) => Array.isArray(v) && v.length > 0 && v.every(isColor),
  xaxis: AXIS,
  yaxis: AXIS,
  meta: any,
  hyperplot: any,
  modebar: any,
  colorscale: any,
};

/** Numbers (or nulls) only: values mapped through a colour scale. Per-point CSS colours fall back. */
const numericValues: Validator = (v) => {
  if (ArrayBuffer.isView(v)) return !(v instanceof DataView);
  if (!Array.isArray(v)) return false;
  const step = Math.max(1, Math.floor(v.length / SAMPLE));
  for (let i = 0; i < v.length; i += step) {
    const e = v[i];
    if (e !== null && e !== undefined && typeof e !== 'number') return false;
  }
  return true;
};

const COLORSCALE_ATTRS: Record<string, Rule> = {
  colorscale: isValidScale as Validator,
  reversescale: isBool,
  autocolorscale: isBool,
  showscale: isBool,
  colorbar: any,
};

const MARKER: Rule = {
  color: (v) => isColor(v) || numericValues(v),
  ...COLORSCALE_ATTRS,
  cmin: isNum,
  cmax: isNum,
  cmid: isNum,
  cauto: isBool,
  size: nonNeg,
  opacity: unit,
  symbol: oneOf('circle', 0, '0'),
  line: { width: oneOf(0), color: any },
};

const TRACE: Rule = {
  type: oneOf('scatter', 'scattergl'),
  // value types are checked per axis below (linear or date; categories fall back)
  x: arrayLike,
  y: arrayLike,
  x0: (v) => isNum(v) || typeof v === 'string',
  dx: isNum,
  y0: (v) => isNum(v) || typeof v === 'string',
  dy: isNum,
  name: any,
  visible: oneOf(true, false, 'legendonly'),
  mode: (v) => typeof v === 'string' && /^(none|lines|markers|lines\+markers|markers\+lines)$/.test(v),
  opacity: unit,
  showlegend: isBool,
  legendgroup: any,
  legendrank: isNum,
  legendwidth: nonNeg,
  uid: any,
  ids: any,
  meta: any,
  customdata: any,
  text: any,
  hovertext: any,
  hoverinfo: (v) =>
    typeof v === 'string' && (v === 'all' || v === 'none' || v === 'skip' || /^(x|y|z|text|name)(\+(x|y|z|text|name))*$/.test(v)),
  // a string, or one per point (fx/hover.js picks hovertemplate[pointNumber])
  hovertemplate: (v) => typeof v === 'string' || (Array.isArray(v) && v.every((e) => typeof e === 'string')),
  hovertemplatefallback: any,
  xhoverformat: isStr,
  yhoverformat: isStr,
  xaxis: oneOf('x'),
  yaxis: oneOf('y'),
  marker: MARKER,
  line: { color: isColor, width: nonNeg, dash: oneOf('solid'), shape: oneOf('linear'), simplify: isBool },
  connectgaps: oneOf(false),
  fill: oneOf('none'),
};

/** 2D numeric matrix: z[row][col]; sizes the GPU texture can hold. */
const zMatrix: Validator = (v) => {
  if (!Array.isArray(v) || v.length === 0 || v.length > 16384) return false;
  let cols = 0;
  for (const row of v) {
    if (!Array.isArray(row) && !(ArrayBuffer.isView(row) && !(row instanceof DataView))) return false;
    cols = Math.max(cols, (row as ArrayLike<unknown>).length);
  }
  if (cols === 0 || cols > 16384 || cols * v.length > 64e6) return false;
  return numericValues(v[0]) && numericValues(v[v.length >> 1]);
};

const HEATMAP: Rule = {
  type: oneOf('heatmap'),
  z: zMatrix,
  x: arrayLike,
  y: arrayLike,
  x0: (v) => isNum(v) || typeof v === 'string',
  dx: isNum,
  y0: (v) => isNum(v) || typeof v === 'string',
  dy: isNum,
  ...COLORSCALE_ATTRS,
  zmin: isNum,
  zmax: isNum,
  zmid: isNum,
  zauto: isBool,
  zsmooth: oneOf(false, 'fast', 'best'),
  hoverongaps: oneOf(true),
  xgap: oneOf(0),
  ygap: oneOf(0),
  transpose: oneOf(false),
  name: any,
  visible: oneOf(true, false, 'legendonly'),
  opacity: unit,
  showlegend: isBool,
  legendgroup: any,
  legendrank: isNum,
  legendwidth: nonNeg,
  uid: any,
  meta: any,
  customdata: any,
  text: any,
  hovertext: any,
  hoverinfo: (v) => typeof v === 'string' && (v === 'all' || v === 'none' || v === 'skip' || /^(x|y|z|text|name)(\+(x|y|z|text|name))*$/.test(v)),
  // heatmaps take one template: Plotly errors on per-cell arrays
  hovertemplate: isStr,
  hovertemplatefallback: any,
  xhoverformat: isStr,
  yhoverformat: isStr,
  xaxis: oneOf('x'),
  yaxis: oneOf('y'),
};

function checkObj(obj: Record<string, unknown>, rule: Rule, path: string, out: string[]): string[] {
  if (rule === true) return out;
  if (typeof rule === 'function') {
    if (!rule(obj)) out.push(path);
    return out;
  }
  for (const key of Object.keys(obj)) {
    if (key.charAt(0) === '_') continue; // private keys set by apps or by us
    const v = obj[key];
    if (v === undefined) continue;
    const sub = rule[key];
    const p = path ? `${path}.${key}` : key;
    if (sub === undefined) {
      out.push(p);
      continue;
    }
    if (sub === true) continue;
    if (typeof sub === 'function') {
      if (!sub(v)) out.push(p);
      continue;
    }
    if (typeof v !== 'object' || v === null || Array.isArray(v)) {
      out.push(p);
      continue;
    }
    checkObj(v as Record<string, unknown>, sub, p, out);
  }
  return out;
}

export interface CapabilityReport {
  accelerated: boolean;
  reasons: string[];
}

/** Check a figure against the manifest. Reasons are attribute paths. */
export function checkFigure(data: unknown, layout: unknown, frames?: unknown): CapabilityReport {
  const reasons: string[] = [];
  if (typeof OffscreenCanvas === 'undefined' || typeof Worker === 'undefined') {
    reasons.push('environment: OffscreenCanvas/Worker unavailable');
  }
  if (!Array.isArray(data)) {
    if (data !== undefined) reasons.push('data');
  } else {
    data.forEach((trace, i) => {
      if (typeof trace !== 'object' || trace === null) {
        reasons.push(`data[${i}]`);
        return;
      }
      const t = trace as Record<string, unknown>;
      // Plotly's default trace type is 'scatter'
      const typed = 'type' in t ? t : { ...t, type: 'scatter' };
      const rule = typed.type === 'heatmap' ? HEATMAP : TRACE;
      for (const p of checkObj(typed as Record<string, unknown>, rule, '', [])) reasons.push(`data[${i}].${p}`);
    });
  }
  if (Array.isArray(data)) {
    const traces = data.filter((t): t is Record<string, unknown> => !!t && typeof t === 'object');
    const heatmaps = traces.some((t) => t.type === 'heatmap');
    for (const letter of ['x', 'y'] as const) {
      const kind = resolveAxisType(letter, data, layout as Record<string, unknown> | undefined);
      if (kind === 'other') reasons.push(`layout.${letter}axis.type (multicategory)`);
      // heatmaps on log/category axes need cell remapping that is not ported yet
      else if ((kind === 'log' || kind === 'category') && heatmaps) reasons.push(`layout.${letter}axis.type (${kind} heatmap)`);
      // category axes: every trace needs its own coordinate array (no x0/dx categories)
      else if (kind === 'category' && traces.some((t) => !arrayLike(t[letter]))) reasons.push(`data[].${letter} (implicit on category axis)`);
    }
  }
  if (layout !== undefined && layout !== null) {
    if (typeof layout !== 'object') reasons.push('layout');
    else for (const p of checkObj(layout as Record<string, unknown>, LAYOUT, '', [])) reasons.push(`layout.${p}`);
  }
  if (Array.isArray(frames) && frames.length) reasons.push('frames');
  return { accelerated: reasons.length === 0, reasons };
}

const CONFIG_FALLBACK = ['editable', 'edits', 'staticPlot'];

/** Config keys that change behaviour we have not implemented yet. */
export function checkConfig(config: unknown): string[] {
  if (!config || typeof config !== 'object') return [];
  const c = config as Record<string, unknown>;
  return CONFIG_FALLBACK.filter((k) => c[k] !== undefined && c[k] !== false).map((k) => `config.${k}`);
}

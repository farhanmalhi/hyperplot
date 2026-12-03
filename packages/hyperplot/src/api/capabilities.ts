/**
 * Capability manifest: an explicit allow-list of every figure attribute the
 * GPU engine renders correctly. Anything not listed, including attributes
 * we have never heard of, routes the whole chart to Plotly (PRD 5.4). The
 * list only grows when an attribute passes the image and event parity suites.
 */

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
  type: oneOf('linear', '-'),
  range: (v) => Array.isArray(v) && v.length === 2 && v.every((e) => e === null || isNum(e)),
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

const LAYOUT: Rule = {
  width: nonNeg,
  height: nonNeg,
  autosize: isBool,
  margin: { l: nonNeg, r: nonNeg, t: nonNeg, b: nonNeg, pad: nonNeg, autoexpand: isBool },
  paper_bgcolor: isColor,
  plot_bgcolor: isColor,
  font,
  title,
  showlegend: oneOf(false),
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
};

const MARKER: Rule = {
  color: isColor,
  size: nonNeg,
  opacity: unit,
  symbol: oneOf('circle', 0, '0'),
  line: { width: oneOf(0), color: any },
};

const TRACE: Rule = {
  type: oneOf('scatter', 'scattergl'),
  x: numericArray,
  y: numericArray,
  x0: isNum,
  dx: isNum,
  y0: isNum,
  dy: isNum,
  name: any,
  visible: oneOf(true, false, 'legendonly'),
  mode: (v) => typeof v === 'string' && /^(none|lines|markers|lines\+markers|markers\+lines)$/.test(v),
  opacity: unit,
  showlegend: isBool,
  legendgroup: any,
  uid: any,
  ids: any,
  meta: any,
  customdata: any,
  text: any,
  hovertext: any,
  hoverinfo: (v) =>
    typeof v === 'string' && (v === 'all' || v === 'none' || v === 'skip' || /^(x|y|z|text|name)(\+(x|y|z|text|name))*$/.test(v)),
  xaxis: oneOf('x'),
  yaxis: oneOf('y'),
  marker: MARKER,
  line: { color: isColor, width: nonNeg, dash: oneOf('solid'), shape: oneOf('linear'), simplify: isBool },
  connectgaps: oneOf(false),
  fill: oneOf('none'),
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
      for (const p of checkObj(typed as Record<string, unknown>, TRACE, '', [])) reasons.push(`data[${i}].${p}`);
    });
    if (layout && typeof layout === 'object') {
      const l = layout as Record<string, unknown>;
      // until the legend ships, only charts that would not draw one qualify
      if (l.showlegend === undefined && countLegendTraces(data) > 1) reasons.push('layout.showlegend (legend)');
    } else if (countLegendTraces(data) > 1) {
      reasons.push('layout.showlegend (legend)');
    }
    if (data.some((t) => t && (t as Record<string, unknown>).showlegend === true)) {
      reasons.push('data[].showlegend=true (legend)');
    }
  }
  if (layout !== undefined && layout !== null) {
    if (typeof layout !== 'object') reasons.push('layout');
    else for (const p of checkObj(layout as Record<string, unknown>, LAYOUT, '', [])) reasons.push(`layout.${p}`);
  }
  if (Array.isArray(frames) && frames.length) reasons.push('frames');
  return { accelerated: reasons.length === 0, reasons };
}

function countLegendTraces(data: unknown[]): number {
  return data.filter((t) => {
    if (!t || typeof t !== 'object') return false;
    const r = t as Record<string, unknown>;
    return r.visible !== false && r.showlegend !== false;
  }).length;
}

const CONFIG_FALLBACK = ['editable', 'edits', 'staticPlot'];

/** Config keys that change behaviour we have not implemented yet. */
export function checkConfig(config: unknown): string[] {
  if (!config || typeof config !== 'object') return [];
  const c = config as Record<string, unknown>;
  return CONFIG_FALLBACK.filter((k) => c[k] !== undefined && c[k] !== false).map((k) => `config.${k}`);
}

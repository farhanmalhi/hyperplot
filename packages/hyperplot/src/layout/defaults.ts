/**
 * Defaults for the accelerated subset, mirroring plotly.js v4 supplyDefaults
 * (layout_attributes, cartesian axis defaults, scatter/scattergl defaults).
 */
import type { RGBA, TraceStyle } from '../engine/protocol';
import { parseColor } from '../util/color';
import type { TickAxis } from './ticks';

export const DEFAULT_COLORWAY = [
  '#1f77b4', '#ff7f0e', '#2ca02c', '#d62728', '#9467bd',
  '#8c564b', '#e377c2', '#7f7f7f', '#bcbd22', '#17becf',
];
export const DEFAULT_FONT = { family: '"Open Sans", verdana, arial, sans-serif', size: 12, color: '#444' };
const PTS_LINESONLY = 20;

type Obj = Record<string, any>;

export interface Font {
  family: string;
  size: number;
  color: string;
}

export interface FullAxis extends TickAxis {
  _id: 'x' | 'y';
  _name: 'xaxis' | 'yaxis';
  type: 'linear';
  autorange: boolean | 'reversed';
  rangemode: 'normal' | 'tozero' | 'nonnegative';
  showgrid: boolean;
  gridcolor: string;
  gridwidth: number;
  zeroline: boolean;
  zerolinecolor: string;
  zerolinewidth: number;
  showticklabels: boolean;
  tickfont: Font;
  ticks: '' | 'outside' | 'inside';
  ticklen: number;
  tickwidth: number;
  tickcolor: string;
  showline: boolean;
  linecolor: string;
  linewidth: number;
  fixedrange: boolean;
  title: { text: string; font: Font; standoff: number };
  domain: [number, number];
  side: 'bottom' | 'left';
  _offset: number;
  _m: number;
  _b: number;
  l2p(v: number): number;
  p2l(px: number): number;
  d2l(v: unknown): number;
  l2d(v: number): number;
  r2l(v: unknown): number;
  l2r(v: number): number;
  c2p(v: number): number;
  p2c(px: number): number;
  d2p(v: unknown): number;
  p2d(px: number): number;
  d2c(v: unknown): number;
  c2d(v: number): number;
}

export interface FullLayout {
  width: number;
  height: number;
  autosize: boolean;
  margin: { l: number; r: number; t: number; b: number; pad: number; autoexpand: boolean };
  paper_bgcolor: string;
  plot_bgcolor: string;
  font: Font;
  title: { text: string; font: Font };
  showlegend: boolean;
  hovermode: 'closest' | false;
  hoverdistance: number;
  dragmode: 'zoom' | 'pan' | false;
  separators: string;
  colorway: string[];
  xaxis: FullAxis;
  yaxis: FullAxis;
  uirevision: unknown;
  _size: { l: number; r: number; t: number; b: number; w: number; h: number; p: number };
  _hyperplot: true;
  [key: string]: unknown;
}

export interface FullTrace {
  type: 'scatter' | 'scattergl';
  index: number;
  _input: Obj;
  _length: number;
  name: string;
  uid: string;
  visible: boolean | 'legendonly';
  mode: string;
  opacity: number;
  hoverinfo: string;
  xaxis: 'x';
  yaxis: 'y';
  marker: { color: string; size: number; opacity: number; symbol: 'circle' };
  line: { color: string; width: number; dash: 'solid'; shape: 'linear' };
  _rgba: { marker: RGBA; line: RGBA };
  [key: string]: unknown;
}

function pick<T>(v: unknown, dflt: T, ok: (v: unknown) => boolean = (x) => x !== undefined && x !== null): T {
  return ok(v) ? (v as T) : dflt;
}
const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
const nonNeg = (v: unknown) => num(v) && (v as number) >= 0;
const str = (v: unknown) => typeof v === 'string';
const bool = (v: unknown) => typeof v === 'boolean';
const color = (v: unknown) => typeof v === 'string' && parseColor(v) !== null;

function fontDefaults(f: Obj | undefined, base: Font, sizeOverride?: number): Font {
  f = f || {};
  return {
    family: pick(f.family, base.family, str),
    size: pick(f.size, sizeOverride ?? base.size, nonNeg),
    color: pick(f.color, base.color, color),
  };
}

export function arrayLength(v: unknown): number {
  if (Array.isArray(v) || ArrayBuffer.isView(v)) return (v as ArrayLike<number>).length;
  return 0;
}

/** Number of points (Plotly trace._length): min of provided coordinate arrays. */
export function traceLength(t: Obj): number {
  const hasX = t.x !== undefined && t.x !== null;
  const hasY = t.y !== undefined && t.y !== null;
  if (hasX && hasY) return Math.min(arrayLength(t.x), arrayLength(t.y));
  if (hasY) return arrayLength(t.y);
  if (hasX) return arrayLength(t.x);
  return 0;
}

export function supplyTraceDefaults(input: Obj, index: number, layout: FullLayout, dataLength: number): FullTrace {
  const len = traceLength(input);
  const colorway = layout.colorway;
  const dflt = colorway[index % colorway.length];
  const m = input.marker || {};
  const l = input.line || {};
  const lineColor = pick(l.color, pick(m.color, dflt, color), color);
  const markerColor = pick(m.color, lineColor, color);
  let visible: boolean | 'legendonly' = pick(input.visible, true, (v) => v === true || v === false || v === 'legendonly');
  if (len === 0) visible = false;
  const mode = pick(input.mode, len < PTS_LINESONLY ? 'lines+markers' : 'lines', str);
  const trace: FullTrace = {
    type: input.type === 'scattergl' ? 'scattergl' : 'scatter',
    index,
    _input: input,
    _length: len,
    name: input.name !== undefined && input.name !== null ? String(input.name) : `trace ${index}`,
    uid: input.uid !== undefined ? String(input.uid) : `hp-${index}`,
    visible,
    mode,
    opacity: pick(input.opacity, 1, num),
    // plots.supplyTraceDefaults: single-trace figures hide the name
    hoverinfo: pick(input.hoverinfo, dataLength === 1 ? 'x+y+z+text' : 'all', str),
    xaxis: 'x',
    yaxis: 'y',
    marker: {
      color: markerColor,
      size: pick(m.size, 6, nonNeg),
      opacity: pick(m.opacity, 1, num),
      symbol: 'circle',
    },
    line: {
      color: lineColor,
      width: pick(l.width, 2, nonNeg),
      dash: 'solid',
      shape: 'linear',
    },
    _rgba: { marker: parseColor(markerColor)!, line: parseColor(lineColor)! },
  };
  for (const k of ['x', 'y', 'x0', 'dx', 'y0', 'dy', 'text', 'hovertext', 'customdata', 'ids', 'meta', 'legendgroup']) {
    if (input[k] !== undefined) trace[k] = input[k];
  }
  return trace;
}

export function traceStyle(t: FullTrace): TraceStyle {
  const modes = t.mode.split('+');
  return {
    index: t.index,
    visible: t.visible === true,
    lines: modes.includes('lines'),
    markers: modes.includes('markers'),
    marker: { size: t.marker.size, color: t._rgba.marker, opacity: t.marker.opacity },
    line: { width: t.line.width, color: t._rgba.line },
    opacity: t.opacity,
  };
}

function axisDefaults(input: Obj | undefined, letter: 'x' | 'y', layoutFont: Font, separators: string): FullAxis {
  const a = input || {};
  const t = a.title;
  const titleText = typeof t === 'string' ? t : t && typeof t.text === 'string' ? t.text : '';
  const titleFont = fontDefaults(t && typeof t === 'object' ? t.font : undefined, layoutFont, Math.round(layoutFont.size * 1.2));
  const tickfont = fontDefaults(a.tickfont, layoutFont);
  const autorange = a.autorange === 'reversed' ? 'reversed' : a.autorange === false ? false : a.autorange === true ? true : !Array.isArray(a.range);
  const ax = {
    _id: letter,
    _name: letter === 'x' ? 'xaxis' : 'yaxis',
    _letter: letter,
    type: 'linear',
    autorange,
    range: Array.isArray(a.range) && a.range.length === 2 && num(a.range[0]) && num(a.range[1]) ? [a.range[0], a.range[1]] : letter === 'x' ? [-1, 6] : [-1, 4],
    rangemode: pick(a.rangemode, 'normal', str),
    showgrid: pick(a.showgrid, true, bool),
    gridcolor: pick(a.gridcolor, '#eee', color),
    gridwidth: pick(a.gridwidth, 1, nonNeg),
    zeroline: pick(a.zeroline, true, bool),
    zerolinecolor: pick(a.zerolinecolor, '#444', color),
    zerolinewidth: pick(a.zerolinewidth, 1, nonNeg),
    showticklabels: pick(a.showticklabels, true, bool),
    tickfont,
    ticks: pick(a.ticks, '', str),
    ticklen: pick(a.ticklen, 5, nonNeg),
    tickwidth: pick(a.tickwidth, 1, nonNeg),
    tickcolor: pick(a.tickcolor, '#444', color),
    showline: pick(a.showline, false, bool),
    linecolor: pick(a.linecolor, '#444', color),
    linewidth: pick(a.linewidth, 1, nonNeg),
    nticks: pick(a.nticks, 0, nonNeg),
    tickmode: 'auto',
    dtick: 1,
    tick0: 0,
    tickformat: pick(a.tickformat, '', str),
    hoverformat: pick(a.hoverformat, '', str),
    exponentformat: pick(a.exponentformat, 'B', str),
    showexponent: pick(a.showexponent, 'all', str),
    minexponent: pick(a.minexponent, 3, nonNeg),
    separatethousands: pick(a.separatethousands, false, bool),
    _separators: separators,
    fixedrange: pick(a.fixedrange, false, bool),
    title: { text: titleText, font: titleFont, standoff: 15 },
    domain: [0, 1],
    side: letter === 'x' ? 'bottom' : 'left',
    _length: 0,
    _offset: 0,
    _m: 1,
    _b: 0,
  } as unknown as FullAxis;
  attachConverters(ax);
  return ax;
}

/** Plotly's linear-axis conversion functions (set_convert.js). */
function attachConverters(ax: FullAxis) {
  const toNum = (v: unknown) => cleanNumber(v);
  ax.l2p = (v) => Math.round((ax._b + ax._m * v) * 100) / 100;
  ax.p2l = (px) => (px - ax._b) / ax._m;
  ax.c2p = ax.l2p;
  ax.p2c = ax.p2l;
  ax.d2l = toNum;
  ax.d2c = toNum;
  ax.r2l = toNum;
  ax.l2d = (v) => v;
  ax.c2d = (v) => v;
  ax.l2r = (v) => v;
  ax.d2p = (v) => ax.l2p(toNum(v));
  ax.p2d = (px) => ax.p2l(px);
}

/** Recompute pixel transforms after range or size changes (setScale). */
export function setScale(ax: FullAxis, size: FullLayout['_size']) {
  if (ax._id === 'x') {
    ax._offset = size.l + ax.domain[0] * size.w;
    ax._length = size.w * (ax.domain[1] - ax.domain[0]);
    ax._m = ax._length / (ax.range[1] - ax.range[0]);
    ax._b = -ax._m * ax.range[0];
  } else {
    ax._offset = size.t + (1 - ax.domain[1]) * size.h;
    ax._length = size.h * (ax.domain[1] - ax.domain[0]);
    ax._m = ax._length / (ax.range[0] - ax.range[1]);
    ax._b = -ax._m * ax.range[1];
  }
}

const JUNK = /^['"%,$#\s']+|[, ]|['"%,$#\s']+$/g;
export function cleanNumber(v: unknown): number {
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
  if (typeof v === 'string') {
    const s = v.replace(JUNK, '');
    if (s === '') return NaN;
    const n = Number(s);
    return Number.isFinite(n) ? n : NaN;
  }
  return NaN;
}

export function supplyLayoutDefaults(input: Obj, measured: { width: number; height: number }): FullLayout {
  const l = input || {};
  const font = fontDefaults(l.font, DEFAULT_FONT);
  const separators = pick(l.separators, '.,', (v) => typeof v === 'string' && v.length >= 1);
  const autosize = pick(l.autosize, !(nonNeg(l.width) && nonNeg(l.height)), bool);
  const width = Math.max(10, nonNeg(l.width) ? l.width : autosize ? measured.width || 700 : 700);
  const height = Math.max(10, nonNeg(l.height) ? l.height : autosize ? measured.height || 450 : 450);
  const mi = l.margin || {};
  const margin = {
    l: pick(mi.l, 80, nonNeg),
    r: pick(mi.r, 80, nonNeg),
    t: pick(mi.t, 100, nonNeg),
    b: pick(mi.b, 80, nonNeg),
    pad: pick(mi.pad, 0, nonNeg),
    autoexpand: pick(mi.autoexpand, true, bool),
  };
  // plots.sanitizeMargins: keep at least a 64px plot area
  const MIN = 64;
  if (margin.l + margin.r > width - MIN) {
    const s = (width - MIN) / (margin.l + margin.r);
    margin.l = Math.floor(margin.l * s);
    margin.r = Math.floor(margin.r * s);
  }
  if (margin.t + margin.b > height - MIN) {
    const s = (height - MIN) / (margin.t + margin.b);
    margin.t = Math.floor(margin.t * s);
    margin.b = Math.floor(margin.b * s);
  }
  const t = l.title;
  const titleText = typeof t === 'string' ? t : t && typeof t.text === 'string' ? t.text : '';
  const full: FullLayout = {
    width,
    height,
    autosize,
    margin,
    paper_bgcolor: pick(l.paper_bgcolor, '#fff', color),
    plot_bgcolor: pick(l.plot_bgcolor, '#fff', color),
    font,
    title: { text: titleText, font: fontDefaults(t && typeof t === 'object' ? t.font : undefined, font, Math.round(font.size * 1.4)) },
    showlegend: false,
    hovermode: l.hovermode === false ? false : 'closest',
    hoverdistance: pick(l.hoverdistance, 20, nonNeg),
    dragmode: l.dragmode === 'pan' ? 'pan' : l.dragmode === false ? false : 'zoom',
    separators,
    colorway: pick(l.colorway, DEFAULT_COLORWAY, (v) => Array.isArray(v) && v.length > 0),
    xaxis: axisDefaults(l.xaxis, 'x', font, separators),
    yaxis: axisDefaults(l.yaxis, 'y', font, separators),
    uirevision: l.uirevision,
    _size: {
      l: margin.l,
      r: margin.r,
      t: margin.t,
      b: margin.b,
      w: width - margin.l - margin.r,
      h: height - margin.t - margin.b,
      p: margin.pad,
    },
    _hyperplot: true,
  };
  setScale(full.xaxis, full._size);
  setScale(full.yaxis, full._size);
  return full;
}

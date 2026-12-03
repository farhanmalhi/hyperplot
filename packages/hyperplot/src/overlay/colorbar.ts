/**
 * Colorbars: defaults, geometry, the autoMargin push and the SVG drawing.
 *
 * Ported from plotly.js v4.3.1 (src/components/colorbar/attributes.js,
 * defaults.js and draw.js; the tick/label placement from
 * src/plots/cartesian/axes.js makeLabelFns/makeTickPath/getTickSigns/
 * makeTransTickLabelFn/arrayTicks/calcTicks; src/components/titles/index.js for
 * the title avoid logic; src/components/drawing/index.js gradient; and
 * src/plots/plots.js autoMargin/doAutoMargin) so the bar, its labels and the
 * plot area match Plotly. plotly.js is Copyright (c) Plotly, Inc. and released
 * under the MIT license.
 *
 * Coordinates and transforms are kept as Plotly writes them (same element
 * tree, class names and attribute values) so the DOM can be diffed against a
 * real Plotly render. Not ported: MathJax titles, multi-line (`<br>`) titles,
 * `labelalias`, `tickformatstops`, `%{meta}` title templates, contour line
 * levels, `coloraxis` sharing and dragging the bar (edits.colorbarPosition).
 */
import { format as d3Format } from 'd3-format';
import type { Font } from '../layout/defaults';
import { increment, numFormat, prepTicks, snapToGrid, tickText, type TickAxis } from '../layout/ticks';
import { isNumeric, isValidColor, rgbaArrayToString, type Colorscale, type FullColorscale } from '../layout/colorscale';
import { parseColor } from '../util/color';

type Obj = Record<string, any>;

const SVGNS = 'http://www.w3.org/2000/svg';
const LINE_SPACING = 1.3;
const CAP_SHIFT = 0.7;
const MID_SHIFT = 0.35;
const TEXTPAD = 3;
/** axes.js expandRange epsilon. */
const RANGE_EPSILON = 0.0001;
const FROM_TL: Record<string, number> = { left: 0, center: 0.5, right: 1, bottom: 1, middle: 0.5, top: 0 };
const FROM_BR: Record<string, number> = { left: 1, center: 0.5, right: 0, bottom: 0, middle: 0.5, top: 1 };

/** layout._dfltTitle.colorbar: the default `title.text`; only drawn when titles are editable. */
export const COLORBAR_TITLE_PLACEHOLDER = 'Click to enter Colorscale title';

export interface FullColorbar {
  orientation: 'v' | 'h';
  thicknessmode: 'fraction' | 'pixels';
  thickness: number;
  lenmode: 'fraction' | 'pixels';
  len: number;
  x: number;
  y: number;
  xref: 'paper' | 'container';
  yref: 'paper' | 'container';
  xanchor: 'left' | 'center' | 'right';
  yanchor: 'top' | 'middle' | 'bottom';
  xpad: number;
  ypad: number;
  outlinecolor: string;
  outlinewidth: number;
  bordercolor: string;
  borderwidth: number;
  bgcolor: string;
  tickmode: 'auto' | 'linear' | 'array';
  nticks: number;
  tick0: number;
  dtick: number;
  tickvals?: ArrayLike<unknown>;
  ticktext?: ArrayLike<unknown>;
  ticks: '' | 'outside' | 'inside';
  /** ticklen/tickwidth/tickcolor are only meaningful when `ticks` is set (Plotly deletes them otherwise). */
  ticklen: number;
  tickwidth: number;
  tickcolor: string;
  ticklabelposition: string;
  ticklabeloverflow: 'allow' | 'hide past div' | 'hide past domain';
  ticklabelstep: number;
  showticklabels: boolean;
  tickfont: Font;
  tickangle: 'auto' | number;
  tickformat: string;
  tickprefix: string;
  showtickprefix: string;
  ticksuffix: string;
  showticksuffix: string;
  separatethousands: boolean;
  exponentformat: string;
  minexponent: number;
  showexponent: string;
  title: { text: string; font: Font; side: 'right' | 'top' | 'bottom' };
}

/** The parts of a full layout the colorbar needs (FullLayout satisfies it). */
export interface ColorbarLayout {
  width: number;
  height: number;
  /** Current plot area (after any autoMargin). */
  _size: { l: number; r: number; t: number; b: number; w: number; h: number; p?: number };
  /** Requested margins (fullLayout.margin). Defaults to `_size` when absent. */
  margin?: { l: number; r: number; t: number; b: number; pad?: number; autoexpand?: boolean };
  separators?: string;
  paper_bgcolor?: string;
  minreducedwidth?: number;
  minreducedheight?: number;
}

// ---------------------------------------------------------------- coerce helpers (lib/coerce.js)

function isPlainObject(v: unknown): v is Obj {
  return Object.prototype.toString.call(v) === '[object Object]' && Object.getPrototypeOf(v) === Object.prototype;
}
function isArrayOrTypedArray(v: unknown): v is ArrayLike<unknown> {
  return Array.isArray(v) || (ArrayBuffer.isView(v) && !(v instanceof DataView));
}
function cNum(v: unknown, dflt: number, min?: number, max?: number): number {
  if (!isNumeric(v) || (min !== undefined && +(v as number) < min) || (max !== undefined && +(v as number) > max)) return dflt;
  return +(v as number);
}
function cInt(v: unknown, dflt: number, min?: number): number {
  if ((v as number) % 1 || !isNumeric(v) || (min !== undefined && +(v as number) < min)) return dflt;
  return +(v as number);
}
function cEnum<T extends string>(v: unknown, values: readonly T[], dflt: T): T {
  return values.indexOf(v as T) !== -1 ? (v as T) : dflt;
}
function cBool(v: unknown, dflt: boolean): boolean {
  return v === true || v === false ? v : dflt;
}
function cStr(v: unknown, dflt: string, opts: { noBlank?: boolean; strict?: boolean } = {}): string {
  if (typeof v !== 'string') return typeof v === 'number' && !opts.strict ? String(v) : dflt;
  return opts.noBlank && !v ? dflt : v;
}
function cColor(v: unknown, dflt: string): string {
  return isValidColor(v) ? (v as string) : dflt;
}
function cAngle(v: unknown, dflt: 'auto' | number): 'auto' | number {
  if (v === 'auto') return 'auto';
  if (!isNumeric(v)) return dflt;
  const x = +(v as number);
  // Lib.modHalf(v, 360)
  return Math.abs(x) > 180 ? x - Math.round(x / 360) * 360 : x;
}
function cFont(fIn: unknown, dflt: Font): Font {
  const f = isPlainObject(fIn) ? fIn : {};
  return {
    family: cStr(f.family, dflt.family, { noBlank: true, strict: true }),
    size: cNum(f.size, dflt.size, 1),
    color: cColor(f.color, dflt.color),
  };
}
/** cartesian/show_dflt.js */
function showAttrDflt(c: Obj): string | undefined {
  const attrs = ['showexponent', 'showtickprefix', 'showticksuffix'].filter((a) => c[a] !== undefined);
  if (attrs.every((a) => c[a] === c[attrs[0]]) || attrs.length === 1) return c[attrs[0]];
  return undefined;
}
const SHOW_VALUES = ['all', 'first', 'last', 'none'] as const;
function cShow(v: unknown, dflt: string | undefined): string {
  return (SHOW_VALUES as readonly unknown[]).indexOf(v) !== -1 ? (v as string) : dflt ?? 'all';
}

// ---------------------------------------------------------------- defaults

/**
 * colorbar/defaults.js. `layout` (width/height/requested margin) only feeds the
 * defaults of `thickness` in fraction mode and `len` in pixel mode; without it
 * Plotly's default 700x450 figure with 80/80/100/80 margins is assumed.
 */
export function colorbarDefaults(
  user: Record<string, any> | undefined,
  layoutFont: Font,
  layout?: { width: number; height: number; margin?: { l: number; r: number; t: number; b: number } },
): FullColorbar {
  const cbIn: Obj = isPlainObject(user) ? user : {};
  const W = layout ? layout.width : 700;
  const H = layout ? layout.height : 450;
  const margin = layout ? layout.margin || { t: 0, b: 0, l: 0, r: 0 } : { l: 80, r: 80, t: 100, b: 80 };
  const w = W - margin.l - margin.r;
  const h = H - margin.t - margin.b;

  const orientation = cEnum(cbIn.orientation, ['h', 'v'] as const, 'v');
  const isV = orientation === 'v';
  const thicknessmode = cEnum(cbIn.thicknessmode, ['fraction', 'pixels'] as const, 'pixels');
  const thickness = cNum(cbIn.thickness, thicknessmode === 'fraction' ? 30 / (isV ? w : h) : 30, 0);
  const lenmode = cEnum(cbIn.lenmode, ['fraction', 'pixels'] as const, 'fraction');
  const len = cNum(cbIn.len, lenmode === 'fraction' ? 1 : isV ? h : w, 0);
  const yref = cEnum(cbIn.yref, ['container', 'paper'] as const, 'paper');
  const xref = cEnum(cbIn.xref, ['container', 'paper'] as const, 'paper');
  const isPaperY = yref === 'paper';
  const isPaperX = xref === 'paper';

  let defaultX: number;
  let defaultY: number;
  let defaultYAnchor: 'top' | 'middle' | 'bottom';
  let defaultXAnchor: 'left' | 'center' | 'right';
  if (isV) {
    defaultYAnchor = 'middle';
    defaultXAnchor = isPaperX ? 'left' : 'right';
    defaultX = isPaperX ? 1.02 : 1;
    defaultY = 0.5;
  } else {
    defaultYAnchor = isPaperY ? 'bottom' : 'top';
    defaultXAnchor = 'center';
    defaultX = 0.5;
    defaultY = isPaperY ? 1.02 : 1;
  }
  const x = cNum(cbIn.x, defaultX, isPaperX ? -2 : 0, isPaperX ? 3 : 1);
  const y = cNum(cbIn.y, defaultY, isPaperY ? -2 : 0, isPaperY ? 3 : 1);
  const xanchor = cEnum(cbIn.xanchor, ['left', 'center', 'right'] as const, defaultXAnchor);
  const xpad = cNum(cbIn.xpad, 10, 0);
  const yanchor = cEnum(cbIn.yanchor, ['top', 'middle', 'bottom'] as const, defaultYAnchor);
  const ypad = cNum(cbIn.ypad, 10, 0);

  const outlinecolor = cColor(cbIn.outlinecolor, '#444');
  const outlinewidth = cNum(cbIn.outlinewidth, 1, 0);
  const bordercolor = cColor(cbIn.bordercolor, '#444');
  const borderwidth = cNum(cbIn.borderwidth, 0, 0);
  const bgcolor = cColor(cbIn.bgcolor, 'rgba(0,0,0,0)');

  const ticklabelposition = cEnum(
    cbIn.ticklabelposition,
    isV
      ? (['outside', 'inside', 'outside top', 'inside top', 'outside bottom', 'inside bottom'] as const)
      : (['outside', 'inside', 'outside left', 'inside left', 'outside right', 'inside right'] as const),
    'outside',
  ) as string;
  const insideLabels = ticklabelposition.indexOf('inside') !== -1;
  const ticklabeloverflow = cEnum(
    cbIn.ticklabeloverflow,
    ['allow', 'hide past div', 'hide past domain'] as const,
    insideLabels ? 'hide past domain' : 'hide past div',
  );

  // tick_value_defaults.js (linear axis)
  let tickmode = cEnum(
    cbIn.tickmode,
    ['auto', 'linear', 'array'] as const,
    isArrayOrTypedArray(cbIn.tickvals) ? 'array' : cbIn.dtick ? 'linear' : 'auto',
  );
  let nticks = 0;
  let tick0 = 0;
  let dtick = 1;
  let tickvals: ArrayLike<unknown> | undefined;
  let ticktext: ArrayLike<unknown> | undefined;
  if (tickmode === 'auto') nticks = cInt(cbIn.nticks, 0, 0);
  else if (tickmode === 'linear') {
    // clean_ticks.js dtick / tick0 for a linear axis
    const d = cbIn.dtick;
    dtick = !d || !isNumeric(d) || +d <= 0 ? 1 : +d;
    tick0 = isNumeric(cbIn.tick0) ? Number(cbIn.tick0) : 0;
  } else {
    tickvals = isArrayOrTypedArray(cbIn.tickvals) ? cbIn.tickvals : undefined;
    if (tickvals === undefined) tickmode = 'auto';
    else ticktext = isArrayOrTypedArray(cbIn.ticktext) ? cbIn.ticktext : undefined;
  }

  // prefix_suffix_defaults.js
  const showDflt = showAttrDflt(cbIn);
  const tickprefix = cStr(cbIn.tickprefix, '');
  const showtickprefix = tickprefix ? cShow(cbIn.showtickprefix, showDflt) : 'all';
  const ticksuffix = cStr(cbIn.ticksuffix, '');
  const showticksuffix = ticksuffix ? cShow(cbIn.showticksuffix, showDflt) : 'all';

  // tick_label_defaults.js
  const showticklabels = cBool(cbIn.showticklabels, true);
  // inside labels default to Color.contrast('black')
  const tickfont = showticklabels
    ? cFont(cbIn.tickfont, { ...layoutFont, color: insideLabels ? 'rgb(255, 255, 255)' : layoutFont.color })
    : { ...layoutFont };
  const ticklabelstep = showticklabels ? cInt(cbIn.ticklabelstep, 1, 1) : 1;
  const tickangle = showticklabels ? cAngle(cbIn.tickangle, 'auto') : 'auto';
  const tickformat = showticklabels ? cStr(cbIn.tickformat, '') : '';
  const noExp = !showticklabels || !!tickformat;
  const showexponent = noExp ? 'all' : cShow(cbIn.showexponent, showDflt);
  const exponentformat = noExp ? 'B' : cEnum(cbIn.exponentformat, ['none', 'e', 'E', 'power', 'SI', 'B', 'SI extended'], 'B');
  const minexponent = noExp ? 3 : cNum(cbIn.minexponent, 3, 0);
  const separatethousands = noExp ? false : cBool(cbIn.separatethousands, false);

  // tick_mark_defaults.js: giving ticklen/tickwidth/tickcolor implies ticks: 'outside'
  const given = (v: unknown) => v !== undefined && v !== null;
  let ticklen = cNum(cbIn.ticklen, 5, 0);
  let tickwidth = cNum(cbIn.tickwidth, 1, 0);
  let tickcolor = cColor(cbIn.tickcolor, '#444');
  const ticksDflt = (given(cbIn.ticklen) && ticklen) || (given(cbIn.tickwidth) && tickwidth) || given(cbIn.tickcolor) ? 'outside' : '';
  const ticks = cEnum(cbIn.ticks, ['outside', 'inside', ''] as const, ticksDflt);
  if (!ticks) {
    ticklen = 5;
    tickwidth = 1;
    tickcolor = '#444';
  }

  const tIn: Obj = isPlainObject(cbIn.title) ? cbIn.title : {};
  const titleBase = showticklabels ? tickfont : layoutFont;
  const title = {
    text: cStr(tIn.text, COLORBAR_TITLE_PLACEHOLDER),
    font: cFont(tIn.font, { family: titleBase.family, size: Math.round(1.2 * titleBase.size), color: layoutFont.color }),
    side: cEnum(tIn.side, ['right', 'top', 'bottom'] as const, isV ? 'top' : 'right'),
  };

  return {
    orientation, thicknessmode, thickness, lenmode, len, x, y, xref, yref, xanchor, yanchor, xpad, ypad,
    outlinecolor, outlinewidth, bordercolor, borderwidth, bgcolor,
    tickmode, nticks, tick0, dtick, tickvals, ticktext,
    ticks, ticklen, tickwidth, tickcolor, ticklabelposition, ticklabeloverflow, ticklabelstep,
    showticklabels, tickfont, tickangle, tickformat, tickprefix, showtickprefix, ticksuffix, showticksuffix,
    separatethousands, exponentformat, minexponent, showexponent, title,
  };
}

// ---------------------------------------------------------------- text measurement

export interface TextBox {
  /** advance width */
  width: number;
  /** font ascent / descent around the baseline (SVG text bbox height = ascent + descent) */
  ascent: number;
  descent: number;
  /**
   * left edge of the client rect relative to a start-anchored origin: 0 in
   * Chromium/WebKit, about -3 in Firefox (its text rects are padded on both sides)
   */
  left?: number;
}
export type TextMeasurer = (text: string, font: Font, kind: 'label' | 'title') => TextBox;

let measureCtx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null | undefined;
const textCache = new Map<string, TextBox>();

/** Strip the `<sup>` markup numFormat emits for exponentformat 'power'. */
function plainParts(s: string): { base: string; sup: string } {
  const m = /^(.*)<sup>(.*)<\/sup>(.*)$/.exec(s);
  return m ? { base: m[1] + m[3], sup: m[2] } : { base: s, sup: '' };
}

let tester: SVGTextElement | null = null;

/** Hidden off-screen <svg><text> like Plotly's Drawing.tester (main thread only). */
function svgTester(): SVGTextElement | null {
  if (tester && tester.isConnected) return tester;
  tester = null;
  if (typeof document === 'undefined' || !document.body || typeof document.createElementNS !== 'function') return null;
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.setAttribute('class', 'hp-text-tester');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('style', 'position: absolute; left: -10000px; top: -10000px; width: 9000px; height: 9000px; visibility: hidden; pointer-events: none;');
  tester = document.createElementNS(SVGNS, 'text');
  svg.appendChild(tester);
  document.body.appendChild(svg);
  return tester;
}

/**
 * Text size as Plotly's Drawing.bBox sees it. On the main thread this lays the
 * text out in a hidden SVG tester (exact); without a DOM it falls back to
 * canvas `measureText` (exact widths; ascent/descent may differ from SVG by a
 * fraction of a pixel), then to a per-character estimate.
 */
export function estimateText(text: string, font: Font): TextBox {
  const t = svgTester();
  if (t) {
    t.setAttribute('style', fontStyle(font));
    setText(t, text);
    try {
      // Drawing.bBox: getBoundingClientRect against the tester's origin (getBBox
      // agrees in Chromium but not in Firefox, whose client rects use glyph extents)
      const r = t.getBoundingClientRect();
      const o = (t.ownerSVGElement as SVGSVGElement).getBoundingClientRect();
      if (r.width || r.height) {
        const left = r.left - o.left;
        return left ? { width: r.width, ascent: o.top - r.top, descent: r.bottom - o.top, left } : { width: r.width, ascent: o.top - r.top, descent: r.bottom - o.top };
      }
    } catch {
      // not rendered: fall through
    }
  }
  const key = `${font.size}|${font.family}|${text}`;
  const hit = textCache.get(key);
  if (hit) return hit;
  const { base, sup } = plainParts(text);
  if (measureCtx === undefined) {
    measureCtx = null;
    try {
      if (typeof OffscreenCanvas !== 'undefined') measureCtx = new OffscreenCanvas(1, 1).getContext('2d');
      else if (typeof document !== 'undefined') measureCtx = document.createElement('canvas').getContext('2d');
    } catch {
      measureCtx = null;
    }
  }
  let out: TextBox;
  if (measureCtx) {
    measureCtx.font = `${font.size}px ${font.family}`;
    const m = measureCtx.measureText(base);
    let width = m.width;
    if (sup) {
      measureCtx.font = `${font.size * 0.7}px ${font.family}`;
      width += measureCtx.measureText(sup).width;
    }
    const ascent = Number.isFinite(m.fontBoundingBoxAscent) ? m.fontBoundingBoxAscent : font.size * 0.95;
    const descent = Number.isFinite(m.fontBoundingBoxDescent) ? m.fontBoundingBoxDescent : font.size * 0.25;
    out = { width, ascent, descent };
  } else {
    const em = (s: string) => {
      let n = 0;
      for (const ch of s) n += /[.,:;'|!il ]/.test(ch) ? 0.3 : /[A-Z%MW@]/.test(ch) ? 0.75 : 0.6;
      return n;
    };
    out = { width: (em(base) + 0.7 * em(sup)) * font.size, ascent: font.size * 0.95, descent: font.size * 0.25 };
  }
  textCache.set(key, out);
  return out;
}

// ---------------------------------------------------------------- colour helpers (components/color)

const rgb = (c: string) => {
  const p = parseColor(c) ?? [0, 0, 0, 1];
  return rgbaArrayToString([p[0] * 255, p[1] * 255, p[2] * 255, 1]);
};
const alpha = (c: string) => (c ? (parseColor(c) ?? [0, 0, 0, 1])[3] : 0);
const fillStyle = (c: string) => `fill: ${rgb(c)}; fill-opacity: ${alpha(c)};`;
const strokeStyle = (c: string) => `stroke: ${rgb(c)}; stroke-opacity: ${alpha(c)};`;
const strTranslate = (x: number, y: number) => (x || y ? `translate(${x},${y})` : '');
const constrain = (v: number, v0: number, v1: number) => (v0 > v1 ? Math.max(v1, Math.min(v0, v)) : Math.max(v0, Math.min(v1, v)));
const insetDomainStart = (d: [number, number], delta: number): [number, number] => [Math.min(d[0] + delta, d[1]), d[1]];
const insetDomainEnd = (d: [number, number], delta: number): [number, number] => [d[0], Math.max(d[1] - delta, d[0])];
const stopFormatter = d3Format('~f');

// ---------------------------------------------------------------- mock axis + ticks

interface CbAxis extends TickAxis {
  _id: string;
  side: 'right' | 'bottom';
  domain: [number, number];
  position: number;
  _offset: number;
  _m: number;
  _b: number;
  ticks: '' | 'outside' | 'inside';
  ticklen: number;
  tickwidth: number;
  showticklabels: boolean;
  tickfont: Font;
  tickangle: 'auto' | number;
  ticklabelposition: string;
  ticklabelstep: number;
  tickprefix: string;
  showtickprefix: string;
  ticksuffix: string;
  showticksuffix: string;
  tickvals?: ArrayLike<unknown>;
  ticktext?: ArrayLike<unknown>;
  linewidth: number;
}

function mockAxis(cb: FullColorbar, zrange: [number, number], id: string, separators: string): CbAxis {
  const isV = cb.orientation === 'v';
  return {
    _id: (isV ? 'y' : 'x') + id,
    _letter: isV ? 'y' : 'x',
    side: isV ? 'right' : 'bottom',
    range: [zrange[0], zrange[1]],
    domain: [0, 1],
    position: 1,
    _length: 0,
    _offset: 0,
    _m: 1,
    _b: 0,
    nticks: cb.nticks,
    tickmode: cb.tickmode,
    dtick: cb.dtick,
    tick0: cb.tick0,
    tickvals: cb.tickvals,
    ticktext: cb.ticktext,
    tickformat: cb.tickformat,
    hoverformat: '',
    exponentformat: cb.exponentformat,
    showexponent: cb.showexponent,
    minexponent: cb.minexponent,
    separatethousands: cb.separatethousands,
    _separators: separators,
    // tick mark attributes are deleted (so falsy) when ticks are off
    ticks: cb.ticks,
    ticklen: cb.ticks ? cb.ticklen : 0,
    tickwidth: cb.ticks ? cb.tickwidth : 0,
    showticklabels: cb.showticklabels,
    tickfont: cb.tickfont,
    tickangle: cb.tickangle,
    ticklabelposition: cb.ticklabelposition,
    ticklabelstep: cb.ticklabelstep,
    tickprefix: cb.tickprefix,
    showtickprefix: cb.showtickprefix,
    ticksuffix: cb.ticksuffix,
    showticksuffix: cb.showticksuffix,
    // the mock axis has showline: true with the default linewidth
    linewidth: 1,
  };
}

/** set_convert.js setScale for the mock axis (always against the paper size). */
function setScale(ax: CbAxis, gs: ColorbarLayout['_size']) {
  const [r0, r1] = ax.range;
  if (ax._letter === 'y') {
    ax._offset = gs.t + (1 - ax.domain[1]) * gs.h;
    ax._length = gs.h * (ax.domain[1] - ax.domain[0]);
    ax._m = ax._length / (r0 - r1);
    ax._b = -ax._m * r1;
  } else {
    ax._offset = gs.l + ax.domain[0] * gs.w;
    ax._length = gs.w * (ax.domain[1] - ax.domain[0]);
    ax._m = ax._length / (r1 - r0);
    ax._b = -ax._m * r0;
  }
}
const l2p = (ax: CbAxis, v: number) => Math.round((ax._b + ax._m * v) * 100) / 100;

interface TickOut {
  x: number;
  text: string;
}

function isHiddenAttr(s: string | undefined, first: boolean, last: boolean) {
  if (s === undefined) return true;
  if (s === 'all') return false;
  if (s === 'first') return !first;
  if (s === 'last') return !last;
  return true;
}
function addPrefixSuffix(ax: CbAxis, text: string, first: boolean, last: boolean) {
  if (ax.tickprefix && !isHiddenAttr(ax.showtickprefix, first, last)) text = ax.tickprefix + text;
  if (ax.ticksuffix && !isHiddenAttr(ax.showticksuffix, first, last)) text += ax.ticksuffix;
  return text;
}
const toLinear = (v: unknown) => (typeof v === 'number' ? v : isNumeric(v) ? +(v as string) : NaN);

/** axes.calcTicks (linear axis, major ticks) with Plotly's 1e-4 range expansion. */
function calcTicks(ax: CbAxis): TickOut[] {
  const rng = ax.range;
  const delta = (rng[1] - rng[0]) * RANGE_EPSILON;
  const ex: [number, number] = [rng[0] - delta, rng[1] + delta];
  if (ax.tickmode === 'array') {
    // prepTicks: auto dtick from 100x the tick count, only for label rounding
    const minPx = ax._letter === 'y' ? 40 : 80;
    const nt = (ax.nticks || Math.min(Math.max(ax._length / minPx, 4), 9) + 1) * 100;
    const tmp: TickAxis = { ...ax, tickmode: 'auto', nticks: nt };
    prepTicks(tmp);
    ax.dtick = tmp.dtick;
    ax.tick0 = tmp.tick0;
    ax._tickround = tmp._tickround;
    ax._tickexponent = tmp._tickexponent;
    return arrayTicks(ax, ex);
  }
  prepTicks(ax);
  const axrev = rng[1] < rng[0];
  const dtick = ax.dtick;
  const tick0 = ax.tick0;
  const x0 = (axrev ? Math.floor : Math.ceil)((ex[0] - tick0) / dtick) * dtick + tick0;
  const vals: { value: number; skip: boolean }[] = [];
  if ((x0 < ex[0]) !== axrev) return [];
  let majorId = Math.round((x0 - tick0) / dtick) - 1;
  const maxTicks = Math.max(1000, ax._length || 0);
  let prev: number | null = null;
  for (let x = x0; axrev ? x >= ex[1] : x <= ex[1]; x = increment(x, axrev ? -dtick : dtick)) {
    majorId++;
    if (vals.length > maxTicks || x === prev) break;
    prev = x;
    vals.push({ value: snapToGrid(x, tick0, dtick), skip: ax.ticklabelstep > 1 && majorId % ax.ticklabelstep !== 0 });
  }
  return vals.map((v, i) => {
    if (v.skip) return { x: v.value, text: '' };
    const first = i === 0;
    const last = i === vals.length - 1;
    return { x: v.value, text: addPrefixSuffix(ax, tickText(ax, v.value, i, vals.length), first, last) };
  });
}

/** axes.js arrayTicks + the ticktext branch of axes.tickText. */
function arrayTicks(ax: CbAxis, ex: [number, number]): TickOut[] {
  const vals = ax.tickvals;
  if (!vals) return [];
  const tickMin = Math.min(ex[0], ex[1]);
  const tickMax = Math.max(ex[0], ex[1]);
  const text: ArrayLike<unknown> = isArrayOrTypedArray(ax.ticktext) ? ax.ticktext : [];
  let firstIdx = -1;
  let lastIdx = -1;
  for (let k = 0; k < vals.length; k++) {
    const v = toLinear(vals[k]);
    if (v > tickMin && v < tickMax) {
      if (firstIdx === -1) firstIdx = k;
      lastIdx = k;
    }
  }
  const out: TickOut[] = [];
  for (let i = 0; i < vals.length; i++) {
    const v = toLinear(vals[i]);
    if (!(v > tickMin && v < tickMax)) continue;
    const first = i === firstIdx;
    const last = i === lastIdx;
    if (isArrayOrTypedArray(ax.ticktext)) {
      const minDiff = Math.abs(ax.range[1] - ax.range[0]) / 10000;
      let j = 0;
      for (; j < ax.ticktext.length; j++) if (Math.abs(v - toLinear(ax.tickvals![j])) < minDiff) break;
      if (j < ax.ticktext.length) {
        out.push({ x: v, text: String(ax.ticktext[j]) });
        continue;
      }
    }
    let hideexp = ax.exponentformat !== 'none' && isHiddenAttr(ax.showexponent, first, last) ? 'hide' : '';
    if (ax.showexponent === 'all' && Math.abs(v / ax.dtick) < 1e-6) hideexp = 'hide';
    let s = numFormat(v, ax, true, hideexp || undefined);
    if (text[i] === undefined) s = addPrefixSuffix(ax, s, first, last);
    out.push({ x: v, text: s });
  }
  return out;
}

// ---------------------------------------------------------------- geometry

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}
const boxW = (b: Box) => b.right - b.left;
const boxH = (b: Box) => b.bottom - b.top;
const emptyBox = (): Box => ({ left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity });
function unionBox(a: Box, b: Box): Box {
  return { left: Math.min(a.left, b.left), right: Math.max(a.right, b.right), top: Math.min(a.top, b.top), bottom: Math.max(a.bottom, b.bottom) };
}
const finiteBox = (b: Box): Box => (b.left <= b.right ? b : { left: 0, right: 0, top: 0, bottom: 0 });

/** Box of a text element at (x, y) with text-anchor, then `rotate(angle, cx, cy)` and `translate(tx, ty)`. */
function textBox(m: TextBox, x: number, y: number, anchor: string, rot?: { a: number; cx: number; cy: number }, tx = 0, ty = 0): Box {
  // client rects pad symmetrically (Firefox), so start/end shift by the pad and middle stays centred
  const pad = m.left ?? 0;
  const left = anchor === 'end' ? x - m.width - pad : anchor === 'middle' ? x - m.width / 2 : x + pad;
  const corners: [number, number][] = [
    [left, y - m.ascent], [left + m.width, y - m.ascent],
    [left, y + m.descent], [left + m.width, y + m.descent],
  ];
  let b = emptyBox();
  for (let [px, py] of corners) {
    if (rot && rot.a) {
      const r = (rot.a * Math.PI) / 180;
      const dx = px - rot.cx;
      const dy = py - rot.cy;
      px = rot.cx + dx * Math.cos(r) - dy * Math.sin(r);
      py = rot.cy + dx * Math.sin(r) + dy * Math.cos(r);
    }
    b = unionBox(b, { left: px + tx, right: px + tx, top: py + ty, bottom: py + ty });
  }
  return b;
}
const bBoxIntersect = (a: Box, b: Box, pad: number) =>
  a.left <= b.right + pad && b.left <= a.right + pad && a.top <= b.bottom + pad && b.top <= a.bottom + pad;

interface LabelGeom {
  value: number;
  text: string;
  x: number;
  y: number;
  anchor: string;
  transform: string;
  /** translate part of the transform (Drawing.getTranslate) */
  tx: number;
  ty: number;
  box: Box;
  measure: TextBox;
  /** display: none (ticklabeloverflow) */
  hidden?: boolean;
  /** visibility: hidden (end labels outside a horizontal bar's border) */
  visibility?: 'hidden';
}

interface TitleGeom {
  cls: string;
  text: string;
  x: number;
  y: number;
  anchor: 'start' | 'middle';
  /** text transform attribute ('' for none) */
  transform: string | null;
  /** cbtitle group transform */
  groupTransform: string;
}

/** Plotly's autoMargin option object (plots.autoMargin `o`). */
export interface MarginPush {
  x?: number;
  y?: number;
  xl?: number;
  xr?: number;
  yt?: number;
  yb?: number;
  l: number;
  r: number;
  t: number;
  b: number;
  pad?: number;
}
export type ReservedMargin = Partial<Record<'l' | 'r' | 't' | 'b', number>>;

export interface ColorbarGeometry {
  isVertical: boolean;
  thickPx: number;
  lenPx: number;
  uPx: number;
  vPx: number;
  axisId: string;
  gTransform: string;
  bg: { x: number; y: number; width: number; height: number };
  fillsTransform: string;
  fill: { x: number; y: number; width: number; height: number };
  axisTransform: string;
  tickPath: string;
  tickTransforms: string[];
  labels: LabelGeom[];
  title: TitleGeom | null;
  outline: { x: number; y: number; width: number; height: number };
  /** width (vertical) / height (horizontal) of the tick+label layer bbox, as Plotly measures it */
  axisThickness: number;
  outerThickness: number;
  /** fullLayout._hColorbarMoveTitle: how far Plotly moves the plot title up for a top horizontal bar */
  hColorbarMoveTitle: number;
  /** autoMargin push when xref and yref are both 'paper', else null */
  push: MarginPush | null;
  /** fullLayout._reservedMargin entry when either ref is 'container', else null */
  reserved: ReservedMargin | null;
}

function visibleTitle(cb: FullColorbar): string {
  const txt = (cb.title.text || '').trim();
  const strip = (s: string) => s.replace(/ [XY][0-9]* /, ' % ');
  // Titles.draw: the placeholder is only shown when titles are editable
  return strip(txt) === strip(COLORBAR_TITLE_PLACEHOLDER) ? '' : txt;
}

/**
 * colorbar/draw.js drawColorBar (drawDummyTitle, drawAxis, drawCbTitle,
 * positionCB) as pure geometry. `zrange` is [cmin, cmax]; text sizes come from
 * `measure`.
 */
export function computeColorbar(
  fl: ColorbarLayout,
  cb: FullColorbar,
  zrange: [number, number],
  measure: TextMeasurer,
  id = 'cb',
): ColorbarGeometry {
  const isV = cb.orientation === 'v';
  const gs = fl._size;
  const { len, lenmode, thickness, thicknessmode, outlinewidth, borderwidth, xanchor, yanchor, xpad, ypad } = cb;
  const optsX = cb.x;
  const optsY = isV ? cb.y : 1 - cb.y;
  const isPaperY = cb.yref === 'paper';
  const isPaperX = cb.xref === 'paper';
  const titleSide = cb.title.side;
  const titleText = visibleTitle(cb);
  const tfont = cb.title.font;
  const tfs = tfont.size;

  const thickPx = Math.round(thickness * (thicknessmode === 'fraction' ? (isV ? gs.w : gs.h) : 1));
  const thickFrac = thickPx / (isV ? gs.w : gs.h);
  const lenPx = Math.round(len * (lenmode === 'fraction' ? (isV ? gs.h : gs.w) : 1));
  const lenFrac = lenPx / (isV ? gs.h : gs.w);
  const posW = isPaperX ? gs.w : fl.width;
  const posH = isPaperY ? gs.h : fl.height;
  const uPx = Math.round(isV ? optsX * posW + xpad : optsY * posH + ypad);
  const xRatio = ({ center: 0.5, right: 1 } as Record<string, number>)[xanchor] || 0;
  const yRatio = ({ top: 1, middle: 0.5 } as Record<string, number>)[yanchor] || 0;
  const vFrac = isV ? optsY - yRatio * lenFrac : optsX - xRatio * lenFrac;
  const vPx = Math.round(isV ? posH * (1 - vFrac) : posW * vFrac);

  const ax = mockAxis(cb, zrange, id, fl.separators ?? '.,');
  ax.position = thickFrac + (isV ? optsX + xpad / gs.w : optsY + ypad / gs.h);
  const topOrBottom = titleSide === 'top' || titleSide === 'bottom';
  const padFrac = isV ? ypad / gs.h : xpad / gs.w;
  ax.domain = insetDomainEnd(insetDomainStart([vFrac, vFrac + lenFrac], padFrac), padFrac);
  setScale(ax, gs);

  // ---- drawDummyTitle
  let title: TitleGeom | null = null;
  let titleMeasure: TextBox | null = null;
  if ((isV && topOrBottom) || (!isV && !topOrBottom)) {
    let x = 0;
    let y = 0;
    if (titleSide === 'top') {
      x = xpad + gs.l + posW * optsX;
      y = ypad + gs.t + posH * (1 - vFrac - lenFrac) + 3 + tfs * 0.75;
    } else if (titleSide === 'bottom') {
      x = xpad + gs.l + posW * optsX;
      y = ypad + gs.t + posH * (1 - vFrac) - 3 - tfs * 0.25;
    } else {
      y = ypad + gs.t + posH * optsY + 3 + tfs * 0.75;
      x = xpad + gs.l + posW * vFrac;
    }
    if (titleText) {
      title = { cls: ax._id + 'title', text: titleText, x, y, anchor: isV ? 'start' : 'middle', transform: null, groupTransform: '' };
      titleMeasure = measure(titleText, tfont, 'title');
    }
  }

  // ---- drawAxis
  let titleHeight = 0;
  if ((!isV && !topOrBottom) || (isV && topOrBottom)) {
    const titleTrans = [-outlinewidth / 2, outlinewidth / 2];
    let titleWidth = 0;
    if (title && titleMeasure) {
      titleWidth = titleMeasure.width;
      titleHeight = titleMeasure.ascent + titleMeasure.descent;
    }
    if (isV) {
      if (titleHeight) {
        // buffer between colorbar and title
        titleHeight += 5;
        if (titleSide === 'top') {
          ax.domain = insetDomainEnd(ax.domain, titleHeight / gs.h);
          titleTrans[1] *= -1;
        } else {
          ax.domain = insetDomainStart(ax.domain, titleHeight / gs.h);
          // single-line titles: (1 - nlines) * lineSize = 0
        }
        if (title) title.groupTransform = strTranslate(titleTrans[0], titleTrans[1]);
        setScale(ax, gs);
      }
    } else if (titleWidth) {
      if (titleSide === 'right') ax.domain = insetDomainStart(ax.domain, (titleWidth + tfs / 2) / gs.w);
      if (title) title.groupTransform = strTranslate(titleTrans[0], titleTrans[1]);
      setScale(ax, gs);
    }
  }

  const fillsTransform = isV ? strTranslate(0, Math.round(gs.h * (1 - ax.domain[1]))) : strTranslate(Math.round(gs.w * ax.domain[0]), 0);
  const axisTransform = isV ? strTranslate(0, Math.round(-gs.t)) : strTranslate(Math.round(-gs.l), 0);

  const zBounds = zrange.map((v) => Math.round(l2p(ax, v))).sort((a, b) => a - b);
  const z = [zrange[0], zrange[1]].map((v) => Math.round(l2p(ax, v)));
  // sic: `z[1] + (z[1] > z[0]) ? 1 : -1` in Plotly
  if (isV) z[1] = constrain(z[1] + (z[1] > z[0] ? 1 : 0) ? 1 : -1, zBounds[0], zBounds[1]);
  const zmin = Math.min(z[0], z[1]);
  const zext = Math.max(Math.max(z[0], z[1]) - zmin, 2);
  const fill = isV
    ? { x: uPx, y: zmin, width: Math.max(thickPx, 2), height: zext }
    : { x: zmin, y: uPx, width: zext, height: Math.max(thickPx, 2) };

  const shift = uPx + thickPx + (outlinewidth || 0) / 2 - (cb.ticks === 'outside' ? 1 : 0);
  const vals = calcTicks(ax);
  // getTickSigns()[2]: +1 unless ticks are inside
  const tickSign = ax.ticks === 'inside' ? -1 : 1;
  const tickPos = (v: number) => ax._offset + l2p(ax, v);

  // drawTicks
  let axisBox = emptyBox();
  let tickPath = '';
  const tickTransforms: string[] = [];
  if (ax.ticks) {
    const pad = (ax.linewidth || 1) / 2;
    const a = shift + pad * tickSign;
    const b = a + ax.ticklen * tickSign;
    tickPath = isV ? `M${a},0h${ax.ticklen * tickSign}` : `M0,${a}v${ax.ticklen * tickSign}`;
    const tvals = ax.ticks === 'inside' ? vals.filter((d) => clipEnds(ax, d.x)) : vals;
    for (const d of tvals) {
      const p = tickPos(d.x);
      tickTransforms.push(isV ? strTranslate(0, p) : strTranslate(p, 0));
      const seg: Box = isV
        ? { left: Math.min(a, b), right: Math.max(a, b), top: p, bottom: p }
        : { left: p, right: p, top: Math.min(a, b), bottom: Math.max(a, b) };
      axisBox = unionBox(axisBox, seg);
    }
  }

  // drawLabels
  let labels: LabelGeom[] = [];
  if (ax.showticklabels) {
    const fns = makeLabelFns(ax, shift);
    const [u, v] = tickLabelUV(ax);
    const fs = ax.tickfont.size;
    const place = (angle: unknown): LabelGeom[] =>
      vals
        .filter((d) => d.text)
        .map((d) => {
          const x = fns.x;
          const y = fns.y(fs);
          const anchor = fns.anchor(angle);
          const tx = isV ? v : u + tickPos(d.x);
          const ty = isV ? u + tickPos(d.x) : v;
          const rotated = isNumeric(angle) && +(angle as number) !== 0;
          const a = +(angle as number);
          const transform = strTranslate(tx, ty) + (rotated ? ` rotate(${a},${x},${y - fs / 2})` : '');
          const m = measure(d.text, ax.tickfont, 'label');
          const box = textBox(m, x, y, anchor, rotated ? { a, cx: x, cy: y - fs / 2 } : undefined, tx, ty);
          return { value: d.x, text: d.text, x, y, anchor, transform, tx, ty, box, measure: m };
        });
    // ax._adjustTickLabelsOverflow: hiding is sticky across the positionLabels passes
    const overflow = (ls: LabelGeom[]) => {
      const tlo = cb.ticklabeloverflow;
      if (!tlo || tlo === 'allow' || tlo.indexOf('hide') === -1) return;
      const isX = !isV;
      let p0 = 0;
      let p1 = isX ? fl.width : fl.height;
      if (tlo.indexOf('domain') !== -1) {
        p0 = l2p(ax, ax.range[0]) + ax._offset;
        p1 = l2p(ax, ax.range[1]) + ax._offset;
      }
      const lo = Math.min(p0, p1);
      const hi = Math.max(p0, p1);
      for (const l of ls) {
        const bb = l.box;
        const out = isX ? bb.right > hi || bb.left < lo : bb.bottom > hi || bb.top + (ax.tickangle ? 0 : fs / 4) < lo;
        if (out) l.hidden = true;
      }
    };
    labels = place(ax.tickangle);
    overflow(labels);
    // fixLabelOverlaps: x labels at tickangle 'auto' rotate by autotickangles [0, 30, 90] when they collide
    if (!isV && ax.tickangle === 'auto' && labels.length) {
      const lbb = labels.map((l) => {
        const x = l2p(ax, l.value);
        const w = l.hidden ? 0 : l.measure.width;
        return { top: 0, bottom: 10, left: x - w / 2, right: x + w / 2 + 2 };
      });
      const n = labels.length;
      const adjacent = Math.abs((labels[n - 1].value - labels[0].value) * ax._m) / (n - 1);
      const opposite = fs * 1.25;
      const maxCos = adjacent / Math.sqrt(adjacent * adjacent + opposite * opposite);
      const rads = [0, 30, 90].map((d) => (d * Math.PI) / 180);
      let rad = rads.find((r) => Math.abs(Math.cos(r)) <= maxCos);
      if (rad === undefined) rad = rads.reduce((m, r) => (Math.abs(Math.cos(m)) < Math.abs(Math.cos(r)) ? m : r), rads[0]);
      const tlp = ax.ticklabelposition;
      const aligned = /top|left|right|bottom/.test(tlp);
      const pad = aligned ? (ax.tickwidth || 0) + 2 * TEXTPAD : 0;
      let autoangle = 0;
      for (let i = 0; i < n - 1; i++) {
        if (bBoxIntersect(lbb[i], lbb[i + 1], pad)) {
          autoangle = (rad * 180) / Math.PI;
          break;
        }
      }
      if (autoangle) {
        const hidden = labels.map((l) => l.hidden);
        labels = place(autoangle);
        labels.forEach((l, i) => (l.hidden = hidden[i]));
        overflow(labels);
      }
    }
    for (const l of labels) if (!l.hidden) axisBox = unionBox(axisBox, l.box);
  }
  axisBox = finiteBox(axisBox);

  // ---- drawCbTitle (vertical 'right' title, horizontal 'top'/'bottom' title)
  if ((isV && !topOrBottom) || (!isV && topOrBottom)) {
    const pos = ax.position || 0;
    const mid = ax._offset + ax._length / 2;
    let x: number;
    let y = 0;
    if (titleSide === 'right') {
      y = mid;
      x = gs.l + posW * pos + 10 + tfs * (ax.showticklabels ? 1 : 0.5);
    } else {
      x = mid;
      if (titleSide === 'bottom') {
        y = gs.t + posH * pos + 10 + (ax.ticklabelposition.indexOf('inside') === -1 ? ax.tickfont.size : 0) + (ax.ticks === 'outside' ? cb.ticklen : 0);
      } else {
        y = gs.t + posH * pos + 10 - thickPx - LINE_SPACING * tfs * 1;
      }
    }
    if (titleText) {
      const rotate = isV ? -90 : 0;
      title = {
        cls: (isV ? 'h' : 'v') + ax._id + 'title',
        text: titleText,
        x,
        y,
        anchor: 'middle',
        transform: rotate ? `rotate(${rotate},${x},${y})` : '',
        groupTransform: '',
      };
      titleMeasure = measure(titleText, tfont, 'title');
      // Titles.draw scootTitle: move away from the tick labels
      const tb = textBox(titleMeasure, x, y, 'middle', rotate ? { a: rotate, cx: x, cy: y } : undefined);
      const offsetLeft = isV ? gs.l : 0;
      const offsetTop = isV ? 0 : gs.t;
      const titlebb: Box = { left: tb.left - offsetLeft, right: tb.right - offsetLeft, top: tb.top - offsetTop, bottom: tb.bottom - offsetTop };
      const side = titleSide as 'right' | 'top' | 'bottom';
      const backside = { right: 'left', top: 'bottom', bottom: 'top' }[side] as keyof Box;
      const shiftSign = side === 'top' ? -1 : 1;
      const maxshift = isV ? fl.width : fl.height;
      let scoot = 0;
      for (const l of labels) {
        if (!l.hidden && bBoxIntersect(titlebb, l.box, 2)) scoot = Math.max(scoot, shiftSign * (l.box[side] - titlebb[backside]) + 2);
      }
      scoot = Math.min(maxshift, scoot);
      if (scoot > 0) {
        const t = { right: [scoot, 0], top: [0, -scoot], bottom: [0, scoot] }[side];
        title.groupTransform = strTranslate(t[0], t[1]);
      }
    }
  }

  // ---- positionCB
  const insideLabels = ax.ticklabelposition.indexOf('inside') !== -1;
  let innerThickness = thickPx + outlinewidth / 2;
  const axisThickness = isV ? boxW(axisBox) : boxH(axisBox);
  if (!insideLabels) innerThickness += axisThickness;

  const topSideVertical = isV && titleSide === 'top';
  const rightSideHorizontal = !isV && titleSide === 'right';
  let moveY = 0;
  let titleWidthPC = 0;
  if (title && titleMeasure) {
    // Drawing.bBox(cbtitleunshift): the title box with its text and group transforms
    const rot = title.transform ? { a: -90, cx: title.x, cy: title.y } : undefined;
    let tb = textBox(titleMeasure, title.x, title.y, title.anchor, rot);
    const gt = /translate\(([-\d.e]+),([-\d.e]+)\)/.exec(title.groupTransform);
    if (gt) tb = { left: tb.left + +gt[1], right: tb.right + +gt[1], top: tb.top + +gt[2], bottom: tb.bottom + +gt[2] };
    titleWidthPC = tb.right - gs.l - (isV ? uPx : vPx);
    const titleHeightPC = tb.bottom - gs.t - (isV ? vPx : uPx);
    if (!isV && titleSide === 'top') {
      innerThickness += boxH(tb);
      moveY = boxH(tb);
    }
    if (rightSideHorizontal) {
      title.transform = strTranslate(titleWidthPC / 2 + tfs / 2, 0);
      titleWidthPC *= 2;
    }
    innerThickness = Math.max(innerThickness, isV ? titleWidthPC : titleHeightPC);
  }

  let outerThickness = (isV ? xpad : ypad) * 2 + innerThickness + borderwidth + outlinewidth / 2;
  let hColorbarMoveTitle = 0;
  // sic: tests the stored title text, so the (undrawn) placeholder counts
  if (!isV && cb.title.text && yanchor === 'bottom' && optsY <= 0) {
    hColorbarMoveTitle = outerThickness / 2;
    outerThickness += hColorbarMoveTitle;
    moveY += hColorbarMoveTitle;
  }

  const extraW = borderwidth + outlinewidth;
  const lx = (isV ? uPx : vPx) - extraW / 2 - (isV ? xpad : 0);
  const ly = (isV ? vPx : uPx) - (isV ? lenPx : ypad + moveY - hColorbarMoveTitle);
  const bgThick = Math.max(outerThickness - hColorbarMoveTitle, 2);
  const bgLen = Math.max(lenPx + extraW, 2);
  const bg = isV ? { x: lx, y: ly, width: bgThick, height: bgLen } : { x: lx, y: ly, width: bgLen, height: bgThick };

  const moveX = rightSideHorizontal ? Math.max(titleWidthPC - 10, 0) : 0;
  const outThick = Math.max(thickPx, 2);
  const outLen = Math.max(lenPx - (isV ? 2 * ypad + titleHeight : 2 * xpad + moveX), 2);
  const outline = {
    x: (isV ? uPx : vPx + xpad) + moveX,
    y: (isV ? vPx + ypad - lenPx : uPx) + (topSideVertical ? titleHeight : 0),
    width: isV ? outThick : outLen,
    height: isV ? outLen : outThick,
  };

  let xShift = isV ? xRatio * outerThickness : 0;
  let yShift = isV ? 0 : (1 - yRatio) * outerThickness - moveY;
  xShift = isPaperX ? gs.l - xShift : -xShift;
  yShift = isPaperY ? gs.t - yShift : -yShift;

  // horizontal bars with a border or their own background: keep end labels inside it
  const paper = fl.paper_bgcolor ?? '#fff';
  if (!isV && (borderwidth || (alpha(cb.bgcolor) && rgb(paper) !== rgb(cb.bgcolor)))) {
    const n = labels.length;
    labels.forEach((l, i) => {
      if (i !== 0 && i !== n - 1) return;
      const half = l.anchor === 'middle' ? l.measure.width / 2 : 0;
      const iLeft = (l.anchor === 'end' ? -l.measure.width : -half) + l.tx;
      const iRight = (l.anchor === 'start' ? l.measure.width : half) + l.tx;
      let deltaX = 0;
      if (i === n - 1) {
        const oRight = bg.width + xShift + vPx - borderwidth - TEXTPAD + optsX;
        deltaX = Math.min(oRight - iRight, 0);
      } else {
        const oLeft = 0 + xShift + vPx + borderwidth + TEXTPAD;
        deltaX = Math.max(oLeft - iLeft, 0);
      }
      if (deltaX) {
        if (n < 3) l.transform = `translate(${deltaX},0) ${l.transform}`;
        else l.visibility = 'hidden';
      }
    });
  }

  // auto margin adjustment
  const lFrac = FROM_TL[xanchor];
  const rFrac = FROM_BR[xanchor];
  const tFrac = FROM_TL[yanchor];
  const bFrac = FROM_BR[yanchor];
  const extraThickness = outerThickness - thickPx;
  const mo: MarginPush = { l: 0, r: 0, t: 0, b: 0 };
  if (isV) {
    if (lenmode === 'pixels') {
      mo.y = optsY;
      mo.t = lenPx * tFrac;
      mo.b = lenPx * bFrac;
    } else {
      mo.yt = optsY + len * tFrac;
      mo.yb = optsY - len * bFrac;
    }
    if (thicknessmode === 'pixels') {
      mo.x = optsX;
      mo.l = outerThickness * lFrac;
      mo.r = outerThickness * rFrac;
    } else {
      mo.l = extraThickness * lFrac;
      mo.r = extraThickness * rFrac;
      mo.xl = optsX - thickness * lFrac;
      mo.xr = optsX + thickness * rFrac;
    }
  } else {
    if (lenmode === 'pixels') {
      mo.x = optsX;
      mo.l = lenPx * lFrac;
      mo.r = lenPx * rFrac;
    } else {
      mo.xl = optsX + len * lFrac;
      mo.xr = optsX - len * rFrac;
    }
    if (thicknessmode === 'pixels') {
      mo.y = 1 - optsY;
      mo.t = outerThickness * tFrac;
      mo.b = outerThickness * bFrac;
    } else {
      mo.t = extraThickness * tFrac;
      mo.b = extraThickness * bFrac;
      mo.yt = optsY - thickness * tFrac;
      mo.yb = optsY + thickness * bFrac;
    }
  }
  let push: MarginPush | null = null;
  let reserved: ReservedMargin | null = null;
  if (isPaperX && isPaperY) push = mo;
  else {
    const sideY = cb.y < 0.5 ? 'b' : 't';
    const sideX = cb.x < 0.5 ? 'l' : 'r';
    const possible = { r: fl.width - lx - xShift, l: lx + mo.r, b: fl.height - ly - yShift, t: ly + mo.b };
    const side = isPaperX ? sideY : isPaperY ? sideX : isV ? sideX : sideY;
    reserved = { [side]: possible[side] };
  }

  return {
    isVertical: isV,
    thickPx,
    lenPx,
    uPx,
    vPx,
    axisId: ax._id,
    gTransform: strTranslate(xShift, yShift),
    bg,
    fillsTransform,
    fill,
    axisTransform,
    tickPath,
    tickTransforms,
    labels,
    title,
    outline,
    axisThickness,
    outerThickness,
    hColorbarMoveTitle,
    push,
    reserved,
  };
}

function clipEnds(ax: CbAxis, v: number) {
  const p = l2p(ax, v);
  return p > 1 && p < ax._length - 1;
}

/** axes.js getTickLabelUV (tickson is never 'boundaries' here). */
function tickLabelUV(ax: CbAxis): [number, number] {
  const tlp = ax.ticklabelposition || '';
  const has = (s: string) => tlp.indexOf(s) !== -1;
  const isTop = has('top');
  const isLeft = has('left');
  const isRight = has('right');
  const isBottom = has('bottom');
  const isInside = has('inside');
  const isAligned = isBottom || isLeft || isTop || isRight;
  if (!isAligned && !isInside) return [0, 0];
  const side = ax.side;
  let u = isAligned ? (ax.tickwidth || 0) / 2 : 0;
  let v = TEXTPAD;
  const fontSize = ax.tickfont ? ax.tickfont.size : 12;
  if (isBottom || isTop) {
    u += fontSize * CAP_SHIFT;
    v += (ax.linewidth || 0) / 2;
  }
  if (isLeft || isRight) {
    u += (ax.linewidth || 0) / 2;
    v += TEXTPAD;
  }
  if (isLeft || isTop) u = -u;
  if (side === 'bottom' || side === 'right') v = -v;
  return [isAligned ? u : 0, isInside ? v : 0];
}

/** axes.js makeLabelFns for the mock axis (side 'right' or 'bottom'), no angle argument. */
function makeLabelFns(ax: CbAxis, shift: number) {
  const tlp = ax.ticklabelposition || '';
  const has = (s: string) => tlp.indexOf(s) !== -1;
  const isTop = has('top');
  const isLeft = has('left');
  const isRight = has('right');
  const isBottom = has('bottom');
  const isAligned = isBottom || isLeft || isTop || isRight;
  const inside = has('inside');
  const labelsOverTicks = (tlp === 'inside' && ax.ticks === 'inside') || (!inside && ax.ticks === 'outside');
  let labelStandoff = 0;
  let tickLen = labelsOverTicks ? ax.ticklen : 0;
  if (inside) tickLen *= -1;
  else if (isAligned) tickLen = 0;
  if (labelsOverTicks) labelStandoff += tickLen;
  // the mock axis always has showline: true
  if (ax.showticklabels) labelStandoff += 0.2 * ax.tickfont.size;
  labelStandoff += ((ax.linewidth || 1) / 2) * (inside ? -1 : 1);

  const side = ax.side;
  const tickangle = ax.tickangle;
  const angNum = typeof tickangle === 'number' ? tickangle : NaN;
  if (ax._letter === 'x') {
    const endSide = (!inside && side === 'bottom') || (inside && (side as string) === 'top');
    let flipIt = endSide ? 1 : -1;
    if (inside) flipIt *= -1;
    const y0 = shift + labelStandoff * flipIt;
    let ff = endSide ? 1 : -0.2;
    let xQ = 0;
    if (Math.abs(angNum) === 90) {
      if (inside) ff += MID_SHIFT;
      else if (angNum === -90 && side === 'bottom') ff = CAP_SHIFT;
      else ff = 0.5;
      xQ = (MID_SHIFT / 2) * (angNum / 90);
    }
    const fs = ax.tickfont.size;
    return {
      x: xQ * fs,
      y: (f: number) => y0 + f * ff,
      anchor: (a: unknown) => {
        if (isAligned) {
          if (isLeft) return 'end';
          if (isRight) return 'start';
        }
        if (!isNumeric(a) || a === 0 || a === 180) return 'middle';
        return ((a as number) * flipIt < 0) !== inside ? 'end' : 'start';
      },
    };
  }
  const endSide = (!inside && (side as string) === 'left') || (inside && side === 'right');
  let flipIt = endSide ? 1 : -1;
  if (inside) flipIt *= -1;
  const x0 = labelStandoff;
  let ff = 0;
  if (!inside && Math.abs(angNum) === 90) ff = angNum === 90 && side === 'right' ? CAP_SHIFT : 0.5;
  let xQ = 0;
  if (inside) {
    const ang = isNumeric(tickangle) ? +tickangle : 0;
    if (ang !== 0) {
      xQ = Math.abs(Math.sin((ang * Math.PI) / 180)) * CAP_SHIFT * flipIt;
      ff = 0;
    }
  }
  const fs = ax.tickfont.size;
  return {
    x: shift - (x0 + fs * ff) * flipIt + xQ * fs,
    y: (f: number) => f * MID_SHIFT,
    anchor: (a: unknown) => (isNumeric(a) && Math.abs(a as number) === 90 ? 'middle' : endSide ? 'end' : 'start'),
  };
}

// ---------------------------------------------------------------- autoMargin (plots.js)

export interface AutoMarginLayout {
  width: number;
  height: number;
  margin: { l: number; r: number; t: number; b: number; pad?: number; autoexpand?: boolean };
  minreducedwidth?: number;
  minreducedheight?: number;
}
interface PushEntry {
  l: { val?: number; size: number };
  r: { val?: number; size: number };
  t: { val?: number; size: number };
  b: { val?: number; size: number };
}
export interface PlotSize {
  l: number;
  r: number;
  t: number;
  b: number;
  w: number;
  h: number;
  p: number;
}

function minFinal(layout: AutoMarginLayout) {
  const m = layout.margin;
  return {
    w: constrain(layout.width - m.l - m.r, 2, layout.minreducedwidth ?? 64),
    h: constrain(layout.height - m.t - m.b, 2, layout.minreducedheight ?? 64),
  };
}

/** plots.autoMargin: turns an option object into a pushmargin entry. */
function pushEntry(layout: AutoMarginLayout, o: MarginPush): PushEntry {
  const m = layout.margin;
  const pad = o.pad === undefined ? Math.min(12, m.l, m.r, m.t, m.b) : o.pad;
  const mf = minFinal(layout);
  const maxSpaceW = Math.max(0, layout.width - mf.w);
  const maxSpaceH = Math.max(0, layout.height - mf.h);
  let { l, r, t, b } = o;
  if (maxSpaceW) {
    const rW = (l + r) / maxSpaceW;
    if (rW > 1) {
      l /= rW;
      r /= rW;
    }
  }
  if (maxSpaceH) {
    const rH = (t + b) / maxSpaceH;
    if (rH > 1) {
      t /= rH;
      b /= rH;
    }
  }
  return {
    l: { val: o.xl !== undefined ? o.xl : o.x, size: l + pad },
    r: { val: o.xr !== undefined ? o.xr : o.x, size: r + pad },
    b: { val: o.yb !== undefined ? o.yb : o.y, size: b + pad },
    t: { val: o.yt !== undefined ? o.yt : o.y, size: t + pad },
  };
}

/**
 * plots.doAutoMargin: the plot size once every component's push (and any
 * container-referenced reserved margin) is satisfied.
 */
export function applyAutoMargin(layout: AutoMarginLayout, pushes: MarginPush[], reserved: ReservedMargin[] = []): PlotSize {
  const { width, height, margin } = layout;
  const res = { t: 0, b: 0, l: 0, r: 0 };
  let ml = margin.l;
  let mr = margin.r;
  let mt = margin.t;
  let mb = margin.b;
  if (margin.autoexpand !== false) {
    for (const rm of reserved) for (const s of ['l', 'r', 't', 'b'] as const) if (rm[s] !== undefined) res[s] = Math.max(res[s], rm[s]!);
    const entries: PushEntry[] = [
      { l: { val: 0, size: ml }, r: { val: 1, size: mr }, t: { val: 1, size: mt }, b: { val: 0, size: mb } },
      ...pushes.map((p) => pushEntry(layout, p)),
    ];
    for (const s of ['l', 'r', 't', 'b'] as const) {
      let autoMarginPush = 0;
      for (let i = 1; i < entries.length; i++) if (isNumeric(entries[i][s].size)) autoMarginPush = Math.max(autoMarginPush, entries[i][s].size);
      const extraMargin = Math.max(0, margin[s] - autoMarginPush);
      res[s] = Math.max(0, res[s] - extraMargin);
    }
    for (const k1 of entries) {
      const fl = k1.l.val as number;
      const pl = k1.l.size;
      const fb = k1.b.val as number;
      const pb = k1.b.size;
      const availableWidth = width - res.r - res.l;
      const availableHeight = height - res.t - res.b;
      for (const k2 of entries) {
        if (isNumeric(pl)) {
          const fr = k2.r.val as number;
          const pr = k2.r.size;
          if (fr > fl) {
            const newL = (pl * fr + (pr - availableWidth) * fl) / (fr - fl);
            const newR = (pr * (1 - fl) + (pl - availableWidth) * (1 - fr)) / (fr - fl);
            if (newL + newR > ml + mr) {
              ml = newL;
              mr = newR;
            }
          }
        }
        if (isNumeric(pb)) {
          const ft = k2.t.val as number;
          const pt = k2.t.size;
          if (ft > fb) {
            const newB = (pb * ft + (pt - availableHeight) * fb) / (ft - fb);
            const newT = (pt * (1 - fb) + (pb - availableHeight) * (1 - ft)) / (ft - fb);
            if (newB + newT > mb + mt) {
              mb = newB;
              mt = newT;
            }
          }
        }
      }
    }
  }
  const mf = minFinal(layout);
  const maxSpaceW = Math.max(0, width - mf.w);
  const maxSpaceH = Math.max(0, height - mf.h);
  if (maxSpaceW) {
    const rW = (ml + mr) / maxSpaceW;
    if (rW > 1) {
      ml /= rW;
      mr /= rW;
    }
  }
  if (maxSpaceH) {
    const rH = (mb + mt) / maxSpaceH;
    if (rH > 1) {
      mb /= rH;
      mt /= rH;
    }
  }
  const l = Math.round(ml) + res.l;
  const r = Math.round(mr) + res.r;
  const t = Math.round(mt) + res.t;
  const b = Math.round(mb) + res.b;
  return { l, r, t, b, w: Math.round(width) - l - r, h: Math.round(height) - t - b, p: Math.round(margin.pad ?? 0) };
}

/** plots.didMarginChange (1px tolerance). */
function didMarginChange(a: PlotSize, b: PlotSize) {
  return (['l', 'r', 't', 'b', 'p', 'w', 'h'] as const).some((k) => !Number.isFinite(a[k]) || Math.abs(b[k] - a[k]) > 1);
}

export interface ColorbarMarginResult {
  /** px to add to the right margin (new `_size.r` minus the requested `margin.r`); l/t/b likewise */
  r: number;
  l: number;
  t: number;
  b: number;
  /** plot area after Plotly's autoMargin with this colorbar */
  size: PlotSize;
  /**
   * The `_size` Plotly lays the colorbar out against: the size from the start
   * of its last redraw pass. It differs from `size` by at most 1px, because
   * Plotly stops redrawing once the margins move by no more than 1px. Draw
   * with `drawColorbar(parent, { ...fl, _size: colorbarSize }, ...)` to match
   * Plotly pixel for pixel.
   */
  colorbarSize: PlotSize;
  /** the colorbar's plots.autoMargin options (null when xref or yref is 'container') */
  push: MarginPush | null;
  /** reserved margin used instead of `push` for container-referenced bars */
  reserved: ReservedMargin | null;
  outerThickness: number;
}

/**
 * How the colorbar grows the margins, following Plotly's autoMargin and its
 * redraw loop (geometry recomputed against the new plot size until it moves by
 * no more than 1px). Plotly sizes the bar from the measured tick-label layer;
 * pass that as `labelWidthEstimate` (the widest label's text width for a
 * vertical bar, a label's text height for a horizontal one), or pass `full`
 * so the labels are generated and measured with `estimateText`. With neither,
 * labels count as zero width.
 */
export function colorbarMarginPush(
  fl: ColorbarLayout,
  cb: FullColorbar,
  labelWidthEstimate?: number,
  full?: Pick<FullColorscale, 'min' | 'max'>,
): ColorbarMarginResult {
  const margin = fl.margin ?? { l: fl._size.l, r: fl._size.r, t: fl._size.t, b: fl._size.b, pad: fl._size.p ?? 0 };
  const layout: AutoMarginLayout = { width: fl.width, height: fl.height, margin, minreducedwidth: fl.minreducedwidth, minreducedheight: fl.minreducedheight };
  const measure: TextMeasurer = (text, font, kind) => {
    const m = estimateText(text, font);
    if (kind !== 'label') return m;
    if (labelWidthEstimate !== undefined) {
      return cb.orientation === 'v' ? { ...m, width: labelWidthEstimate } : { ...m, ascent: labelWidthEstimate * 0.8, descent: labelWidthEstimate * 0.2 };
    }
    return full ? m : { width: 0, ascent: 0, descent: 0 };
  };
  const zrange: [number, number] = full ? [full.min, full.max] : [0, 1];
  // initMargins: the first draw uses the requested margins
  const l0 = Math.round(margin.l);
  const r0 = Math.round(margin.r);
  const t0 = Math.round(margin.t);
  const b0 = Math.round(margin.b);
  let size: PlotSize = {
    l: l0,
    r: r0,
    t: t0,
    b: b0,
    w: Math.round(fl.width) - l0 - r0,
    h: Math.round(fl.height) - t0 - b0,
    p: Math.round(margin.pad ?? 0),
  };
  let geom = computeColorbar({ ...fl, _size: size }, cb, zrange, measure);
  let colorbarSize = size;
  // plots.doAutoMargin: redraw while the margins move by more than 1px, at most
  // 3 * (1 + pushers) - 1 times, then fall back to the last drawn size
  for (let redraws = 0; ; ) {
    const next = applyAutoMargin(layout, geom.push ? [geom.push] : [], geom.reserved ? [geom.reserved] : []);
    colorbarSize = size;
    if (!didMarginChange(size, next)) {
      size = next;
      break;
    }
    if (++redraws >= 6) break;
    size = next;
    geom = computeColorbar({ ...fl, _size: size }, cb, zrange, measure);
  }
  return {
    l: size.l - Math.round(margin.l),
    r: size.r - Math.round(margin.r),
    t: size.t - Math.round(margin.t),
    b: size.b - Math.round(margin.b),
    size,
    colorbarSize,
    push: geom.push,
    reserved: geom.reserved,
    outerThickness: geom.outerThickness,
  };
}

/**
 * One colour bar's margin request laid out against `size`, for an autoMargin
 * pass shared with other pushers (the legend). Labels are measured like
 * colorbarMarginPush with `full`.
 */
export function colorbarPushAt(
  fl: ColorbarLayout,
  cb: FullColorbar,
  size: PlotSize,
  full?: Pick<FullColorscale, 'min' | 'max'>,
): { push: MarginPush | null; reserved: ReservedMargin | null } {
  const measure: TextMeasurer = (text, font, kind) => (kind !== 'label' || full ? estimateText(text, font) : { width: 0, ascent: 0, descent: 0 });
  const geom = computeColorbar({ ...fl, _size: size }, cb, full ? [full.min, full.max] : [0, 1], measure);
  return { push: geom.push, reserved: geom.reserved };
}

// ---------------------------------------------------------------- SVG

function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}, parent?: Element): SVGElementTagNameMap[K] {
  const e = document.createElementNS(SVGNS, tag);
  for (const k in attrs) e.setAttribute(k, String(attrs[k]));
  if (parent) parent.appendChild(e);
  return e;
}

function fontStyle(f: Font) {
  // Drawing.font with Plotly's default weight/style/variant
  return `font-family: ${f.family}; font-size: ${Math.round(f.size * 100) / 100}px; ${fillStyle(f.color)} font-weight: normal; font-style: normal; font-variant: normal; white-space: pre;`;
}

/** Put `<sup>` exponents (exponentformat 'power') into tspans like convertToTspans. */
function setText(t: SVGTextElement, s: string) {
  t.setAttribute('data-unformatted', s);
  t.setAttribute('data-math', 'N');
  const m = /^(.*)<sup>(.*)<\/sup>(.*)$/.exec(s);
  if (!m) {
    t.textContent = s;
    return;
  }
  t.textContent = m[1] + '\u200b';
  el('tspan', { style: 'font-size:70%', dy: '-0.6em' }, t).textContent = m[2];
  el('tspan', { dy: '0.42em' }, t).textContent = '​' + m[3];
}

let gradientUid = 0;
const svgUids = new WeakMap<Element, number>();

/** Drawing.gradient: (re)define the linearGradient in the owner svg's defs and return its id. */
function gradientDef(parent: SVGGElement, id: string, isV: boolean, scale: Colorscale): string {
  const svg = parent.ownerSVGElement;
  const host: Element = svg ?? parent;
  let uid = svgUids.get(host);
  if (uid === undefined) svgUids.set(host, (uid = ++gradientUid));
  const fullID = `ghp${uid}-${id}`;
  const child = (p: Element, pred: (c: Element) => boolean) => Array.from(p.children).find(pred) ?? null;
  let defs = child(host, (c) => c.tagName.toLowerCase() === 'defs');
  if (!defs) {
    defs = el('defs');
    host.insertBefore(defs, host.firstChild);
  }
  let gradients = child(defs, (c) => c.tagName.toLowerCase() === 'g' && c.classList.contains('gradients'));
  if (!gradients) gradients = el('g', { class: 'gradients' }, defs);
  child(gradients, (c) => c.id === fullID)?.remove();
  // 'vertical' runs bottom to top; 'horizontalreversed' right to left with reversed stops
  const lg = el('linearGradient', { x1: isV ? 0 : 1, y1: isV ? 1 : 0, x2: 0, y2: 0, gradientUnits: 'objectBoundingBox', id: fullID }, gradients);
  const len = scale.length;
  const stops: [string, string][] = new Array(len);
  for (let i = 0; i < len; i++) {
    if (isV) stops[i] = [stopFormatter(scale[i][0] * 100), scale[i][1]];
    else stops[len - 1 - i] = [stopFormatter((1 - scale[i][0]) * 100), scale[i][1]];
  }
  for (const [offset, color] of stops) el('stop', { offset: offset + '%', 'stop-color': rgb(color), 'stop-opacity': alpha(color) }, lg);
  return fullID;
}

export interface ColorbarDrawResult extends ColorbarGeometry {
  group: SVGGElement;
}

/**
 * Draw (or redraw) a colorbar into `parent` (Plotly draws into the infolayer).
 * `opts.id` is the colorbar id (Plotly: 'cb' + trace.uid) used for the group
 * class, the mock axis classes and the gradient id. Returns the geometry,
 * including the measured `axisThickness` and the margin `push`, so the caller
 * can redo the margins with real text sizes as Plotly's redraw loop does.
 */
export function drawColorbar(
  parent: SVGGElement,
  fl: ColorbarLayout,
  cb: FullColorbar,
  full: Pick<FullColorscale, 'min' | 'max' | 'scale'>,
  opts: { id?: string } = {},
): ColorbarDrawResult {
  const id = opts.id ?? 'cb';
  for (const old of Array.from(parent.children)) {
    if (old.classList.contains('colorbar') && old.classList.contains(id)) old.remove();
  }
  const geom = computeColorbar(fl, cb, [full.min, full.max], estimateText, id);
  const isV = geom.isVertical;

  const g = el('g', { class: `${id} colorbar` }, parent);
  if (geom.gTransform) g.setAttribute('transform', geom.gTransform);
  el('rect', {
    class: 'cbbg',
    x: geom.bg.x,
    y: geom.bg.y,
    width: geom.bg.width,
    height: geom.bg.height,
    style: `${fillStyle(cb.bgcolor)} ${strokeStyle(cb.bordercolor)} stroke-width: ${cb.borderwidth};`,
  }, g);

  const fills = el('g', { class: 'cbfills' }, g);
  if (geom.fillsTransform) fills.setAttribute('transform', geom.fillsTransform);
  const gid = gradientDef(parent, id, isV, full.scale);
  el('rect', {
    class: 'cbfill gradient_filled',
    x: geom.fill.x,
    y: geom.fill.y,
    width: geom.fill.width,
    height: geom.fill.height,
    style: `fill: url(#${gid});`,
  }, fills);
  const lines = el('g', { class: 'cblines' }, g);
  if (geom.fillsTransform) lines.setAttribute('transform', geom.fillsTransform);

  const axLayer = el('g', { class: 'cbaxis crisp' }, g);
  if (geom.axisTransform) axLayer.setAttribute('transform', geom.axisTransform);
  const tickStyle = `${strokeStyle(cb.tickcolor)} stroke-width: ${cb.tickwidth ? (cb.tickwidth < 1 ? 1 : Math.round(cb.tickwidth)) : 1}px;`;
  for (const tr of geom.tickTransforms) {
    const p = el('path', { class: `${geom.axisId}tick ticks crisp`, style: tickStyle, d: geom.tickPath }, axLayer);
    if (tr) p.setAttribute('transform', tr);
  }
  for (const l of geom.labels) {
    const lg = el('g', { class: `${geom.axisId}tick` }, axLayer);
    const t = el('text', { 'text-anchor': l.anchor, x: l.x, y: l.y, style: fontStyle(cb.tickfont) + (l.hidden ? ' display: none;' : '') }, lg);
    if (l.transform) t.setAttribute('transform', l.transform);
    if (l.visibility) t.setAttribute('visibility', l.visibility);
    setText(t, l.text);
  }

  const unshift = el('g', { class: 'cbtitleunshift', transform: strTranslate(-Math.round(fl._size.l), -Math.round(fl._size.t)) }, g);
  const titleG = el('g', { class: 'cbtitle' }, unshift);
  if (geom.title) {
    const tt = geom.title;
    if (tt.groupTransform) titleG.setAttribute('transform', tt.groupTransform);
    const f = cb.title.font;
    const t = el('text', {
      class: tt.cls,
      x: tt.x,
      y: tt.y,
      'text-anchor': tt.anchor,
      style: `opacity: ${alpha(f.color)}; ${fontStyle(f)}`,
    }, titleG);
    if (tt.transform) t.setAttribute('transform', tt.transform);
    setText(t, tt.text);
  }

  el('rect', {
    class: 'cboutline',
    x: geom.outline.x,
    y: geom.outline.y,
    width: geom.outline.width,
    height: geom.outline.height,
    style: `${strokeStyle(cb.outlinecolor)} fill: none; stroke-width: ${cb.outlinewidth};`,
  }, g);

  return { ...geom, group: g };
}

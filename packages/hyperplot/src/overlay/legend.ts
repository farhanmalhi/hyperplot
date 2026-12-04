/**
 * Legend: defaults, item layout (positions, box size, scrolling), the
 * autoMargin push, the SVG drawing and the click semantics.
 *
 * Ported from plotly.js v4.3.1: src/components/legend/ (attributes.js,
 * constants.js, defaults.js, helpers.js, get_legend_data.js, draw.js,
 * style.js, handle_click.js) and what they call: src/components/drawing
 * (font, setTranslate/setRect/setClipUrl, lineGroupStyle, dashLine/dashStyle,
 * pointStyle/singlePointStyle, gradient, symbol_defs.js),
 * src/lib/svg_text_utils.js (convertToTspans/buildSVGText, positionText,
 * lineCount), src/lib/coerce.js (coerce, coerceFont), src/lib/anchor_utils.js,
 * src/lib/stats.js (mean), src/components/color,
 * src/components/colorscale/helpers.js, src/plots/plots.js (the legend
 * attributes of supplyTraceDefaults, autoMargin/doAutoMargin) and src/plot_api
 * (cleanLayout's legend fix-up; the marginPushers / marginPushersAgain steps of
 * _doPlot). plotly.js is Copyright (c) Plotly, Inc. and released under the MIT
 * license.
 *
 * The DOM is Plotly's (g.legend > rect.bg, g.scrollbox > g.groups > g.traces >
 * text.legendtext + g.layers + rect.legendtoggle, rect.scrollbar; the clipPath
 * in the top defs), with the same attributes and inline styles, so it can be
 * diffed against a Plotly render. Geometry is computed without a DOM: text
 * widths come from an injected measure function (`createLegendMeasurer` is the
 * Drawing.bBox equivalent for the browser).
 *
 * Pipeline for one plot call: legendTraceFromFull per full trace (with its
 * resolved colour scale) -> supplyLegendsDefaults (fullLayout.showlegend,
 * fullLayout._legends and fullLayout.legend / legend2 / ...) ->
 * legendsAutoMargin (final _size + one layout per legend, with the colorbars'
 * pushes via `others`) -> drawLegends into the top svg's info layer. Clicks
 * come back as visibility restyles (VisibilityUpdate). The one-legend entry
 * points (supplyLegendDefaults, legendAutoMargin, drawLegend) are the same
 * pipeline restricted to `layout.legend`.
 *
 * Covered: any number of legends (`layout.legend`, `legend2`, `legend3`, ...;
 * trace.legend picks one) for scatter/scattergl (lines, markers,
 * lines+markers; colour-scale markers; translucent markers; every marker
 * symbol incl. -open/-dot) and heatmap (gradient swatch) traces; visible
 * true/'legendonly'/false, showlegend, legendgroup, legendgrouptitle (group
 * title rows: text + font, measured, laid out and clickable like Plotly's),
 * legendrank, legendwidth, name; all legend attributes listed in
 * attributes.js except the ones below; scrolling (wheel, scrollbar drag,
 * touch) when a legend is taller than maxheight; item, group title and legend
 * title click and double-click (isolation stays within the clicked legend,
 * title toggles default to toggle / toggleothers with several legends).
 *
 * Not ported: pie-like traces and shapes in the legend (and per-slice
 * `legend` arrays), unified-hover legends (_inHover), MathJax, `%{meta}` name
 * templates, editable legends (edits.legendText / edits.legendPosition), fill
 * gradients/patterns (scatter fill uses plain fillcolor only), marker.gradient
 * / marker.pattern, marker.line colour scales, mode 'text' swatches ("Aa"),
 * uirevision persistence and templates.
 */
import { format as d3Format } from 'd3-format';
import type { Font, FullTrace } from '../layout/defaults';
import {
  flipScale,
  isNumeric,
  isValidColor,
  makeColorScaleFunc,
  rgbaArrayToString,
  type Colorscale,
  type FullColorscale,
} from '../layout/colorscale';
import { contrast, parseColor } from '../util/color';
import { applyAutoMargin, type AutoMarginLayout, type MarginPush, type PlotSize, type ReservedMargin } from './colorbar';

export type { MarginPush, PlotSize, ReservedMargin } from './colorbar';

type Obj = Record<string, any>;

const SVGNS = 'http://www.w3.org/2000/svg';
const XLINKNS = 'http://www.w3.org/1999/xlink';

// ---------------------------------------------------------------- constants (legend/constants.js, constants/alignment.js, legend/style.js)

const SCROLLBAR_WIDTH = 6;
const SCROLLBAR_MIN_HEIGHT = 20;
const SCROLLBAR_COLOR = '#808BA4';
const SCROLLBAR_MARGIN = 4;
const TITLE_PAD = 2;
const ITEM_GAP = 5;
const DFLT_FILL_HEIGHT = 6;
const ITEM_MIN_HEIGHT = 16;
const ITEM_HEIGHT_PAD = 3;
const LINE_SPACING = 1.3;
const FROM_TL: Record<string, number> = { left: 0, center: 0.5, right: 1, bottom: 1, middle: 0.5, top: 0 };
const FROM_BR: Record<string, number> = { left: 1, center: 0.5, right: 0, bottom: 0, middle: 0.5, top: 1 };

const CST_MARKER_SIZE = 12;
const CST_LINE_WIDTH = 5;
const CST_MARKER_LINE_WIDTH = 2;
const MAX_LINE_WIDTH = 10;

/** Default `doubleClickDelay` of plotly.js 4 (config). */
const DOUBLE_CLICK_DELAY = 500;
const ISOLATE_TIP = 'Double-click on legend to isolate one trace';

/** trace.legend (subplotid, lib/regex.js counter('legend')): 'legend', 'legend2', 'legend10', ... */
const LEGEND_ID = /^legend([2-9]|[1-9][0-9]+)?$/;
/** draw.js LEGEND_PATTERN: the legend groups in the info layer */
const LEGEND_PATTERN = /^legend[0-9]*$/;

// ---------------------------------------------------------------- coerce helpers (lib/coerce.js)

function isObj(v: unknown): v is Obj {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}
function isArrayOrTypedArray(v: unknown): v is ArrayLike<any> {
  return Array.isArray(v) || (ArrayBuffer.isView(v) && !(v instanceof DataView));
}
function cNum<D extends number | undefined>(v: unknown, dflt: D, min?: number, max?: number): number | D {
  if (!isNumeric(v) || (min !== undefined && (v as number) < min) || (max !== undefined && (v as number) > max)) return dflt;
  return +(v as number);
}
function cInt<D>(v: unknown, dflt: D, min: number, max: number, extras: readonly unknown[]): number | D {
  if (extras.indexOf(v) !== -1) return v as D;
  if ((v as number) % 1 || !isNumeric(v) || (v as number) < min || (v as number) > max) return dflt;
  return +(v as number);
}
function cEnum<T>(v: unknown, values: readonly T[], dflt: T): T {
  return values.indexOf(v as T) !== -1 ? (v as T) : dflt;
}
function cBool(v: unknown, dflt: boolean): boolean {
  return v === true || v === false ? v : dflt;
}
function cStr(v: unknown, dflt: string, noBlank = false, strict = false): string {
  if (typeof v !== 'string') return !strict && typeof v === 'number' ? String(v) : dflt;
  return noBlank && !v ? dflt : v;
}
function cColor(v: unknown, dflt: string): string {
  return isValidColor(v) ? (v as string) : dflt;
}
function cFlaglist(v: unknown, flags: readonly string[], extras: readonly string[], dflt: string): string {
  if (extras.indexOf(v as string) !== -1) return v as string;
  if (typeof v !== 'string') return dflt;
  const parts = v.split('+');
  let i = 0;
  while (i < parts.length) {
    const p = parts[i];
    if (flags.indexOf(p) === -1 || parts.indexOf(p) < i) parts.splice(i, 1);
    else i++;
  }
  return parts.length ? parts.join('+') : dflt;
}
function constrain(v: number, v0: number, v1: number): number {
  return v0 > v1 ? Math.max(v1, Math.min(v0, v)) : Math.max(v0, Math.min(v1, v));
}

// ---------------------------------------------------------------- fonts (plots/font_attributes.js, Lib.coerceFont, Drawing.font)

export interface LegendFont extends Font {
  weight: number | 'normal' | 'bold';
  style: string;
  variant: string;
  textcase: string;
  lineposition: string;
  shadow: string;
}

const VARIANTS = ['normal', 'small-caps', 'all-small-caps', 'all-petite-caps', 'petite-caps', 'unicase'] as const;

/** Lib.coerceFont against a default font (a layout Font may omit weight & co: attribute defaults apply). */
function coerceFont(fIn: unknown, d: Font & Partial<LegendFont>): LegendFont {
  const f = isObj(fIn) ? fIn : {};
  return {
    family: cStr(f.family, d.family, true, true),
    size: cNum(f.size, d.size, 1),
    color: cColor(f.color, d.color),
    weight: cInt(f.weight, d.weight ?? 'normal', 1, 1000, ['normal', 'bold']),
    style: cEnum(f.style, ['normal', 'italic'], d.style ?? 'normal'),
    variant: cEnum<string>(f.variant, VARIANTS, d.variant ?? 'normal'),
    lineposition: cFlaglist(f.lineposition, ['under', 'over', 'through'], ['none'], d.lineposition ?? 'none'),
    textcase: cEnum<string>(f.textcase, ['normal', 'word caps', 'upper', 'lower'], d.textcase ?? 'normal'),
    shadow: cStr(f.shadow, d.shadow ?? 'none'),
  };
}

// ---------------------------------------------------------------- colour + inline style helpers (components/color)

/** Color.parse: anything unparseable is opaque black. */
function rgbaOf(c: unknown): [number, number, number, number] {
  const p = typeof c === 'string' ? parseColor(c) : null;
  return p ? [p[0], p[1], p[2], p[3]] : [0, 0, 0, 1];
}
/** Color.rgb: `rgb(r, g, b)` with the alpha dropped. */
function rgbString(c: unknown): string {
  const p = rgbaOf(c);
  return rgbaArrayToString([p[0] * 255, p[1] * 255, p[2] * 255, 1]);
}
const alphaOf = (c: unknown) => rgbaOf(c)[3];

/** An element's inline style as d3 v3 builds it (CSSOM order: first set keeps its slot; null/'' removes). */
class Css {
  readonly props = new Map<string, string>();
  set(k: string, v: unknown): this {
    if (v === null || v === undefined || v === '') this.props.delete(k);
    else this.props.set(k, String(v));
    return this;
  }
  /** Color.fill */
  fill(c: unknown): this {
    return this.set('fill', rgbString(c)).set('fill-opacity', alphaOf(c));
  }
  /** Color.stroke */
  stroke(c: unknown): this {
    return this.set('stroke', rgbString(c)).set('stroke-opacity', alphaOf(c));
  }
  toString(): string {
    const out: string[] = [];
    for (const [k, v] of this.props) out.push(`${k}: ${v};`);
    return out.join(' ');
  }
}

const TEXTCASE: Record<string, string> = { normal: 'none', lower: 'lowercase', upper: 'uppercase', 'word caps': 'capitalize' };
const dropNone = (a: string | undefined) => (a === 'none' ? undefined : a);

/** svg_text_utils.makeTextShadow */
function makeTextShadow(color: string): string {
  const x = '1px ';
  const y = '1px ';
  const b = '1px ';
  return x + y + b + color + ', ' + '-' + x + '-' + y + b + color + ', ' + x + '-' + y + b + color + ', ' + '-' + x + y + b + color;
}

/** Drawing.font, then convertToTspans' `white-space: pre`. */
function fontCss(f: LegendFont, css = new Css()): Css {
  if (f.family) css.set('font-family', f.family);
  if (f.size + 1) css.set('font-size', f.size + 'px');
  if (f.color) css.fill(f.color);
  if (f.weight) css.set('font-weight', f.weight);
  if (f.style) css.set('font-style', f.style);
  if (f.variant) css.set('font-variant', f.variant);
  if (f.textcase) css.set('text-transform', dropNone(TEXTCASE[f.textcase]));
  if (f.shadow) css.set('text-shadow', f.shadow === 'auto' ? makeTextShadow(contrast(rgbaOf(f.color))) : dropNone(f.shadow));
  if (f.lineposition) {
    const deco = f.lineposition.replace('under', 'underline').replace('over', 'overline').replace('through', 'line-through').split('+').join(' ');
    css.set('text-decoration-line', dropNone(deco));
  }
  return css.set('white-space', 'pre');
}

/** Inline style (as Plotly sets it) of a legend text element in `font`. */
export function legendTextStyle(font: LegendFont): string {
  return fontCss(font).toString();
}

const strTranslate = (x: number, y: number) => (x || y ? 'translate(' + x + ',' + y + ')' : '');
/** Drawing.setTranslate on an element with no other transform. */
const setTranslate = (x: number, y: number) => strTranslate(x || 0, y || 0);

// ---------------------------------------------------------------- types

export type LegendClickMode = 'toggle' | 'toggleothers' | false;
export type LegendGroupClickMode = 'toggleitem' | 'togglegroup';
export type LegendTitleSide = 'top' | 'left' | 'top left' | 'top center' | 'top right';

export interface LegendTitle {
  text: string;
  /** set when `text` is */
  side?: LegendTitleSide;
  /** set when `text` is */
  font?: LegendFont;
}

/** trace.legendgrouptitle: the title row of the trace's legend group. */
export interface LegendGroupTitle {
  text: string;
  /**
   * legend/defaults.js coerces it against the trace's legend's grouptitlefont;
   * when unset, the layout resolves it from `_input.legendgrouptitle.font` the same way.
   */
  font?: LegendFont;
}

/**
 * fullLayout.legend (or legend2, legend3, ...) as Plotly 4.3.1 leaves it
 * after supplyDefaults.
 */
export interface FullLegend {
  /** 'legend', 'legend2', ... */
  _id: string;
  visible: true;
  bgcolor: string;
  bordercolor: string;
  borderwidth: number;
  font: LegendFont;
  grouptitlefont: LegendFont;
  uirevision: unknown;
  orientation: 'v' | 'h';
  xref: 'paper' | 'container';
  yref: 'paper' | 'container';
  x: number;
  y: number;
  xanchor: 'auto' | 'left' | 'center' | 'right';
  yanchor: 'auto' | 'top' | 'middle' | 'bottom';
  /** flaglist of 'reversed' / 'grouped', or 'normal' */
  traceorder: string;
  /** only coerced when traceorder is grouped */
  tracegroupgap?: number;
  entrywidth?: number;
  entrywidthmode: 'fraction' | 'pixels';
  indentation: number;
  itemsizing: 'trace' | 'constant';
  itemwidth: number;
  itemheight: number;
  itemclick: LegendClickMode;
  itemdoubleclick: LegendClickMode;
  groupclick: LegendGroupClickMode;
  groupdoubleclick: LegendGroupClickMode;
  /** undefined: draw.js picks 1 (side legends) or 0.5 */
  maxheight?: number;
  valign: 'top' | 'middle' | 'bottom';
  title: LegendTitle;
  /** only with a title; default false with one legend id, 'toggle' / 'toggleothers' with several */
  titleclick?: LegendClickMode;
  titledoubleclick?: LegendClickMode;
}

export interface LegendMarker {
  /** colour string, or the per-point array (numbers with `colorscale`) */
  color?: unknown;
  /** resolved (not reversed) colour scale, when `color` is mapped through one */
  colorscale?: Colorscale;
  reversescale?: boolean;
  /** the colour domain after calc (Plotly's cmin/cmax) */
  cmin?: number;
  cmax?: number;
  size?: number | ArrayLike<number>;
  opacity?: number | ArrayLike<number>;
  symbol?: unknown;
  angle?: number;
  angleref?: string;
  standoff?: number;
  line?: { color?: unknown; width?: number | ArrayLike<number>; dash?: unknown };
}

/**
 * The parts of a full trace (Plotly's fullData entry) the legend reads.
 * `legendTraceFromFull` builds one from a hyperplot FullTrace.
 */
export interface LegendTrace {
  /** position in gd.data (curveNumber) */
  index: number;
  type: string;
  uid: string;
  name: string;
  visible: boolean | 'legendonly';
  /** Plotly only coerces the legend attributes for visible traces */
  showlegend?: boolean;
  /** the legend the trace is in: 'legend' (default), 'legend2', ... */
  legend?: string;
  legendgroup?: string;
  legendgrouptitle?: LegendGroupTitle;
  legendrank?: number;
  legendwidth?: number;
  /**
   * Only on the pseudo trace of a group title row: get_legend_data.js's
   * `{ i: -1, groupTitle, trace: { showlegend, legendgroup, legend, visible } }`.
   * Such a trace has no data trace behind it (`index` -1, `type` '').
   */
  groupTitle?: LegendGroupTitle;
  opacity?: number;
  mode?: string;
  fill?: string;
  fillcolor?: string;
  line?: { color?: unknown; width?: number; dash?: string };
  marker?: LegendMarker;
  /** heatmap: resolved colour scale (not reversed) and reversescale */
  colorscale?: Colorscale;
  reversescale?: boolean;
  /** the user's trace (Plotly trace._input); `showlegend: true` there counts double for the default showlegend */
  _input?: Obj;
}

// ---------------------------------------------------------------- trace legend attributes (plots.supplyTraceDefaults)

/** Trace types whose `showlegend` defaults to false (module attributes). */
const SHOWLEGEND_DFLT_FALSE: Record<string, true> = { heatmap: true, histogram2d: true, contour: true, histogram2dcontour: true };

/**
 * The legend's view of a hyperplot FullTrace: plots.supplyTraceDefaults'
 * showlegend / legend / legendgroup / legendgrouptitle.text / legendrank /
 * legendwidth (read from `t._input`), plus the style the swatch needs. `cs` is
 * the trace's resolved colour scale (marker scale for scatter, z scale for
 * heatmap), if it has one.
 */
export function legendTraceFromFull(
  t: Pick<FullTrace, 'type' | 'index' | 'uid' | 'name' | 'visible' | 'opacity' | 'mode' | 'marker' | 'line' | '_input'>,
  cs?: Pick<FullColorscale, 'colorscale' | 'reversescale' | 'min' | 'max'> | null,
): LegendTrace {
  const input: Obj = isObj(t._input) ? t._input : {};
  const out: LegendTrace = {
    index: t.index,
    type: t.type,
    uid: t.uid,
    name: t.name,
    visible: t.visible,
    opacity: t.opacity,
    _input: input,
  };
  if (cEnum(input.visible, [true, false, 'legendonly'] as const, true)) {
    out.showlegend = cBool(input.showlegend, !SHOWLEGEND_DFLT_FALSE[t.type]);
    // subplotid: anything but 'legend', 'legend2', 'legend3', ... is 'legend'
    out.legend = typeof input.legend === 'string' && LEGEND_ID.test(input.legend) ? input.legend : 'legend';
    out.legendwidth = cNum(input.legendwidth, undefined, 0);
    out.legendgroup = cStr(input.legendgroup, '');
    out.legendgrouptitle = { text: cStr(isObj(input.legendgrouptitle) ? input.legendgrouptitle.text : undefined, '') };
    out.legendrank = cNum(input.legendrank, 1000);
  }
  if (t.type === 'heatmap') {
    if (cs) {
      out.colorscale = cs.colorscale;
      out.reversescale = cs.reversescale;
    }
    return out;
  }
  const mIn: Obj = isObj(input.marker) ? input.marker : {};
  const lIn: Obj = isObj(mIn.line) ? mIn.line : {};
  const scaled = !!cs && isArrayOrTypedArray(mIn.color);
  const markerColor = scaled ? mIn.color : t.marker.color;
  // scatter/marker_defaults.js: marker.line.color defaults to the input
  // line.color when it differs from the marker colour, else Color.background
  // for bubbles (array sizes), else Color.defaultLine; the width to 1 for
  // bubbles (scattergl: also open symbols), else 0. scattergl has no
  // marker.line.dash (the dash only orders the inline style).
  const isGl = t.type === 'scattergl';
  const isBubble = isArrayOrTypedArray(mIn.size);
  const inputLineColor = isObj(input.line) ? input.line.color : undefined;
  const dfltMLC = inputLineColor && !Array.isArray(inputLineColor) && markerColor !== inputLineColor ? inputLineColor : isBubble ? '#fff' : '#444';
  // scattergl/helpers.js isOpenSymbol
  const isOpen = isGl && (typeof mIn.symbol === 'string' ? /-open/.test(mIn.symbol) : (mIn.symbol as number) % 200 > 100);
  out.mode = t.mode;
  out.fill = 'none';
  out.marker = {
    color: markerColor,
    size: isBubble ? mIn.size : t.marker.size,
    // bubbles default to 0.7
    opacity: isArrayOrTypedArray(mIn.opacity) ? mIn.opacity : isBubble ? cNum(mIn.opacity, 0.7, 0, 1) : t.marker.opacity,
    symbol: mIn.symbol !== undefined ? mIn.symbol : t.marker.symbol,
    line: {
      color: isArrayOrTypedArray(lIn.color) || isValidColor(lIn.color) ? lIn.color : dfltMLC,
      width: isArrayOrTypedArray(lIn.width) ? lIn.width : cNum(lIn.width, isOpen || isBubble ? 1 : 0, 0),
    },
  };
  if (!isGl) out.marker.line!.dash = typeof lIn.dash === 'string' && lIn.dash ? lIn.dash : 'solid';
  // marker.angle ('angle' valType: wrapped to [-180, 180)), angleref and standoff (scatter only)
  if (isNumeric(mIn.angle)) {
    const a = +mIn.angle;
    out.marker.angle = Math.abs(a) > 180 ? a - Math.round(a / 360) * 360 : a;
  }
  if (!isGl) {
    out.marker.angleref = mIn.angleref === 'previous' ? 'previous' : 'up';
    if (isNumeric(mIn.standoff) && +mIn.standoff >= 0) out.marker.standoff = +mIn.standoff;
  }
  if (scaled && cs) {
    out.marker.colorscale = cs.colorscale;
    out.marker.reversescale = cs.reversescale;
    out.marker.cmin = cs.min;
    out.marker.cmax = cs.max;
  }
  out.line = { color: t.line.color, width: t.line.width, dash: t.line.dash };
  return out;
}

// ---------------------------------------------------------------- defaults (legend/defaults.js)

export interface LegendDefaultsInput {
  /** the user's layout: `showlegend`, `legend`, `uirevision` and `xaxis.rangeslider.visible` are read */
  layoutIn: Obj | undefined;
  /** every full trace in data order */
  traces: readonly LegendTrace[];
  /** fullLayout.font */
  font: Font & Partial<LegendFont>;
  /** fullLayout.paper_bgcolor (the default bgcolor) */
  paper_bgcolor: string;
  /** fullLayout.uirevision */
  uirevision?: unknown;
}

export interface LegendDefaults {
  /** fullLayout.showlegend */
  showlegend: boolean;
  /** fullLayout.legend; null when no legend is drawn */
  legend: FullLegend | null;
}

export interface LegendsDefaults {
  /** fullLayout.showlegend */
  showlegend: boolean;
  /** fullLayout._legends: 'legend', then every other trace.legend in data order */
  ids: string[];
  /** fullLayout[id] for each id in `ids`: null when Plotly deletes it (not shown) or it is not visible */
  byId: Record<string, FullLegend | null>;
  /** the legends that exist, in `ids` order (draw order) */
  legends: FullLegend[];
  /** what Plotly keeps of fullLayout[id] for each legend with `visible: false` (null in `byId`) */
  hidden: Record<string, HiddenLegend>;
}

/**
 * fullLayout[id] of a legend with `visible: false`: Plotly coerces font,
 * bgcolor and bordercolor before `visible` and keeps them, because unified
 * hover labels inherit them from `legend` even when it is hidden.
 */
export interface HiddenLegend {
  _id: string;
  visible: false;
  font: LegendFont;
  bgcolor: string;
  bordercolor: string;
}

const lgroupOf = (t: { legendgroup?: string }) => t.legendgroup ?? '';
/** The legend a trace (or click target) is in: Plotly's `trace.legend || 'legend'`. */
const legendOf = (t: { legend?: string }) => t.legend || 'legend';
const isGrouped = (l: { traceorder?: string }) => (l.traceorder || '').indexOf('grouped') !== -1;
const isReversed = (l: { traceorder?: string }) => (l.traceorder || '').indexOf('reversed') !== -1;

/**
 * legend/defaults.js groupDefaults for one legend id. `prevShowlegend` is
 * layoutOut.showlegend as the previous legends left it (undefined before the
 * first); `legendCount` is the number of legend ids. Returns the legend
 * (null when deleted or not visible) and the coerced showlegend (undefined
 * when a hidden legend returns before coercing it).
 */
function legendGroupDefaults(
  legendId: string,
  layoutIn: Obj,
  input: LegendDefaultsInput,
  prevShowlegend: boolean | undefined,
  legendCount: number,
): { legend: FullLegend | null; showlegend?: boolean; hidden?: HiddenLegend } {
  let legendIn: Obj = isObj(layoutIn[legendId]) ? layoutIn[legendId] : {};
  if (legendId === 'legend') {
    // plot_api/helpers.js cleanLayout (layout.legend only); like Plotly it rewrites the input in place
    if (legendIn.x > 3) {
      legendIn.x = 1.02;
      legendIn.xanchor = 'left';
    } else if (legendIn.x < -2) {
      legendIn.x = -0.02;
      legendIn.xanchor = 'right';
    }
    if (legendIn.y > 3) {
      legendIn.y = 1.02;
      legendIn.yanchor = 'bottom';
    } else if (legendIn.y < -2) {
      legendIn.y = -0.02;
      legendIn.yanchor = 'top';
    }
  }

  const globalFont: Font & Partial<LegendFont> = input.font;
  const font = coerceFont(legendIn.font, globalFont);
  const bgcolor = cColor(legendIn.bgcolor, input.paper_bgcolor);
  const bordercolor = cColor(legendIn.bordercolor, '#444');
  if (!cBool(legendIn.visible, true)) return { legend: null, hidden: { _id: legendId, visible: false, font, bgcolor, bordercolor } };
  const grouptitlefont = coerceFont(legendIn.grouptitlefont, { ...globalFont, size: Math.round(globalFont.size * 1.1) });

  let legendTraceCount = 0;
  let legendReallyHasATrace = false;
  let defaultOrder = 'normal';
  for (const trace of input.traces) {
    if (legendOf(trace) !== legendId) continue;
    if (!trace.visible) continue;
    if (trace.showlegend || !SHOWLEGEND_DFLT_FALSE[trace.type]) {
      legendTraceCount++;
      if (trace.showlegend) {
        legendReallyHasATrace = true;
        if (trace._input && trace._input.showlegend === true) legendTraceCount++;
      }
    }
    // defaults.js 121-124: stacked bars list in reverse (layoutOut.barmode only is 'stack' when the input says so)
    if (((trace.type === 'bar' || trace.type === 'histogram') && layoutIn.barmode === 'stack') || trace.fill === 'tonextx' || trace.fill === 'tonexty') {
      defaultOrder = isGrouped({ traceorder: defaultOrder }) ? 'grouped+reversed' : 'reversed';
    }
    if (trace.legendgroup !== undefined && trace.legendgroup !== '') {
      defaultOrder = isReversed({ traceorder: defaultOrder }) ? 'reversed+grouped' : 'grouped';
    }
  }

  // one coerce of layout.showlegend per legend: a shown earlier legend keeps it on,
  // and a later legend needs only one trace (the first legend two)
  const showlegend = cBool(layoutIn.showlegend, prevShowlegend || (legendReallyHasATrace && legendTraceCount > (legendId === 'legend' ? 1 : 0)));
  if (!showlegend) return { legend: null, showlegend: false };

  const uirevision = legendIn.uirevision === undefined ? input.uirevision : legendIn.uirevision;
  const borderwidth = cNum(legendIn.borderwidth, 0, 0);
  const orientation = cEnum(legendIn.orientation, ['v', 'h'] as const, 'v');
  const yref = cEnum(legendIn.yref, ['container', 'paper'] as const, 'paper');
  const xref = cEnum(legendIn.xref, ['container', 'paper'] as const, 'paper');
  const isHorizontal = orientation === 'h';
  const isPaperY = yref === 'paper';
  const isPaperX = xref === 'paper';
  let defaultX: number;
  let defaultY: number;
  let defaultYAnchor: FullLegend['yanchor'];
  let defaultXAnchor: FullLegend['xanchor'] = 'left';
  if (isHorizontal) {
    defaultX = 0;
    const xaxisIn = layoutIn.xaxis;
    // rangeslider.isVisible(layoutIn.xaxis)
    if (isObj(xaxisIn) && isObj(xaxisIn.rangeslider) && xaxisIn.rangeslider.visible) {
      if (isPaperY) {
        defaultY = 1.1;
        defaultYAnchor = 'bottom';
      } else {
        defaultY = 1;
        defaultYAnchor = 'top';
      }
    } else if (isPaperY) {
      defaultY = -0.1;
      defaultYAnchor = 'top';
    } else {
      defaultY = 0;
      defaultYAnchor = 'bottom';
    }
  } else {
    defaultY = 1;
    defaultYAnchor = 'auto';
    if (isPaperX) {
      defaultX = 1.02;
    } else {
      defaultX = 1;
      defaultXAnchor = 'right';
    }
  }
  const x = cNum(legendIn.x, defaultX, isPaperX ? -2 : 0, isPaperX ? 3 : 1);
  const y = cNum(legendIn.y, defaultY, isPaperY ? -2 : 0, isPaperY ? 3 : 1);

  const traceorder = cFlaglist(legendIn.traceorder, ['reversed', 'grouped'], ['normal'], defaultOrder);
  const groupclick = cEnum(legendIn.groupclick, ['toggleitem', 'togglegroup'] as const, 'togglegroup');
  const legend: FullLegend = {
    _id: legendId,
    visible: true,
    bgcolor,
    bordercolor,
    borderwidth,
    font,
    grouptitlefont,
    uirevision,
    orientation,
    xref,
    yref,
    x,
    y,
    traceorder,
    entrywidth: cNum(legendIn.entrywidth, undefined, 0),
    entrywidthmode: cEnum(legendIn.entrywidthmode, ['fraction', 'pixels'] as const, 'pixels'),
    indentation: cNum(legendIn.indentation, 0, -15),
    itemsizing: cEnum(legendIn.itemsizing, ['trace', 'constant'] as const, 'trace'),
    itemwidth: cNum(legendIn.itemwidth, 30, 30),
    itemheight: cNum(legendIn.itemheight, DFLT_FILL_HEIGHT, DFLT_FILL_HEIGHT),
    itemclick: cEnum<LegendClickMode>(legendIn.itemclick, ['toggle', 'toggleothers', false], 'toggle'),
    itemdoubleclick: cEnum<LegendClickMode>(legendIn.itemdoubleclick, ['toggle', 'toggleothers', false], 'toggleothers'),
    groupclick,
    groupdoubleclick: cEnum(legendIn.groupdoubleclick, ['toggleitem', 'togglegroup'] as const, groupclick),
    xanchor: cEnum(legendIn.xanchor, ['auto', 'left', 'center', 'right'] as const, defaultXAnchor),
    yanchor: cEnum(legendIn.yanchor, ['auto', 'top', 'middle', 'bottom'] as const, defaultYAnchor),
    maxheight: cNum(legendIn.maxheight, undefined, 0),
    valign: cEnum(legendIn.valign, ['top', 'middle', 'bottom'] as const, 'middle'),
    title: { text: '' },
  };
  // Lib.noneOrAll(containerIn, containerOut, ['x', 'y']): the input gets the other coordinate's coerced value
  if (isObj(layoutIn[legendId])) {
    const hasX = legendIn.x !== undefined && legendIn.x !== null;
    const hasY = legendIn.y !== undefined && legendIn.y !== null;
    if ((hasX || hasY) && !(hasX && hasY)) {
      legendIn.x = legend.x;
      legendIn.y = legend.y;
    }
  }
  if (isGrouped(legend)) legend.tracegroupgap = cNum(legendIn.tracegroupgap, 10, 0);

  const titleIn: Obj = isObj(legendIn.title) ? legendIn.title : {};
  const titleText = cStr(titleIn.text, '');
  legend.title = { text: titleText };
  if (titleText) {
    legend.title.side = cEnum<LegendTitleSide>(titleIn.side, ['top', 'left', 'top left', 'top center', 'top right'], isHorizontal ? 'left' : 'top');
    legend.title.font = coerceFont(titleIn.font, { ...font, size: Math.round(1.2 * font.size) });
    // off with one legend id; with several a title click toggles its legend, a double click isolates it
    const hasMultipleLegends = legendCount > 1;
    legend.titleclick = cEnum<LegendClickMode>(legendIn.titleclick, ['toggle', 'toggleothers', false], hasMultipleLegends ? 'toggle' : false);
    legend.titledoubleclick = cEnum<LegendClickMode>(legendIn.titledoubleclick, ['toggle', 'toggleothers', false], hasMultipleLegends ? 'toggleothers' : false);
  }
  return { legend, showlegend: true };
}

/**
 * legend/defaults.js: the legend ids in use ('legend' first, then each
 * trace.legend in data order), and groupDefaults for each against
 * `layout[id]`. Each legend counts only its own traces for the showlegend
 * default: the first legend needs at least one visible trace with
 * showlegend and more than one visible trace that would be in it by default
 * (a trace whose input says `showlegend: true` counts twice; heatmaps only
 * count with showlegend: true); a later legend needs one, or an earlier
 * legend that is shown. A legend that is not shown is deleted (so its traces
 * appear in no legend, even when a later legend turns showlegend on).
 * Also applies cleanLayout's fix-up of old-style layout.legend x/y (beyond
 * -2..3) and coerces each title click mode (default 'toggle' /
 * 'toggleothers' when there are several legend ids).
 */
export function supplyLegendsDefaults(input: LegendDefaultsInput): LegendsDefaults {
  const layoutIn: Obj = isObj(input.layoutIn) ? input.layoutIn : {};
  const ids = ['legend'];
  // Lib.pushUnique(legends, trace.legend): traces Plotly did not coerce (visible: false) add nothing
  for (const t of input.traces) if (t.legend && ids.indexOf(t.legend) === -1) ids.push(t.legend);
  let showlegend: boolean | undefined;
  const byId: Record<string, FullLegend | null> = {};
  const legends: FullLegend[] = [];
  const hidden: Record<string, HiddenLegend> = {};
  for (const id of ids) {
    const res = legendGroupDefaults(id, layoutIn, input, showlegend, ids.length);
    if (res.showlegend !== undefined) showlegend = res.showlegend;
    byId[id] = res.legend;
    if (res.legend) legends.push(res.legend);
    if (res.hidden) hidden[id] = res.hidden;
  }
  return { showlegend: !!showlegend, ids, byId, legends, hidden };
}

/**
 * legend/defaults.js for `layout.legend`: fullLayout.showlegend and
 * fullLayout.legend (see supplyLegendsDefaults; with several legend ids the
 * legend can be null while showlegend is true).
 */
export function supplyLegendDefaults(input: LegendDefaultsInput): LegendDefaults {
  const res = supplyLegendsDefaults(input);
  return { showlegend: res.showlegend, legend: res.byId.legend };
}

// ---------------------------------------------------------------- legend data (legend/get_legend_data.js)

/** The legend fields getLegendData reads (`_id`, `groupclick` and `grouptitlefont` may be left out). */
export type LegendDataOptions = Pick<FullLegend, 'traceorder'> & Partial<Pick<FullLegend, '_id' | 'groupclick' | 'grouptitlefont'>>;

/** legend/defaults.js: a trace's legendgrouptitle.font, coerced against its legend's grouptitlefont. */
function groupTitleFont(trace: LegendTrace, gt: LegendGroupTitle, dflt: LegendFont | undefined): LegendFont | undefined {
  if (gt.font || !dflt) return gt.font;
  const gtIn = trace._input && isObj(trace._input.legendgrouptitle) ? trace._input.legendgrouptitle : {};
  return coerceFont(gtIn.font, dflt);
}

/**
 * The legend's items in drawing order, as groups (each becomes a g.groups):
 * one group with every item unless traceorder is 'grouped' and some trace has
 * a legendgroup. Sorted by legendrank (groups by their smallest rank), then
 * data order; 'reversed' reverses within each group. With `legend._id` set,
 * only that legend's traces (trace.legend) are taken.
 *
 * A group whose items (in rank order) include one with a legendgrouptitle
 * text starts with a title row: a pseudo trace carrying `groupTitle`, with
 * the first-ranked item's showlegend / legendgroup / legend, and its visible
 * (always true with groupclick 'toggleitem'). Without 'grouped' all items are
 * one group, so the first such title goes on top of the whole legend.
 */
export function getLegendData(traces: readonly LegendTrace[], legend: LegendDataOptions): LegendTrace[][] {
  const grouped = isGrouped(legend);
  const reversed = isReversed(legend);
  const legendId = legend._id;
  const lgroupToTraces = new Map<string, LegendTrace[]>();
  const lgroups: string[] = [];
  let hasOneNonBlankGroup = false;
  let lgroupi = 0;

  for (const trace of traces) {
    if (!trace.visible || !trace.showlegend) continue;
    // addOneItem: with several legends only this legend's traces
    if (legendId !== undefined && legendOf(trace) !== legendId) continue;
    const legendGroup = lgroupOf(trace);
    if (legendGroup === '' || !grouped) {
      const uniqueGroup = '~~i' + lgroupi;
      lgroups.push(uniqueGroup);
      lgroupToTraces.set(uniqueGroup, [trace]);
      lgroupi++;
    } else if (!lgroupToTraces.has(legendGroup)) {
      lgroups.push(legendGroup);
      hasOneNonBlankGroup = true;
      lgroupToTraces.set(legendGroup, [trace]);
    } else {
      lgroupToTraces.get(legendGroup)!.push(trace);
    }
  }
  if (!lgroups.length) return [];

  const shouldCollapse = !hasOneNonBlankGroup || !grouped;
  let legendData: LegendTrace[][] = [];
  if (shouldCollapse) legendData = [lgroups.map((g) => lgroupToTraces.get(g)![0])];
  else for (const g of lgroups) legendData.push(lgroupToTraces.get(g)!.slice());

  const rank = (t: LegendTrace) => t.legendrank ?? 1000;
  const groups = legendData.map((items, k) => {
    let groupMinRank = Infinity;
    for (const t of items) if (groupMinRank > rank(t)) groupMinRank = rank(t);
    return { items, groupMinRank, pre: k };
  });
  groups.sort((a, b) => a.groupMinRank - b.groupMinRank || a.pre - b.pre);
  return groups.map(({ items }) => {
    const sorted = items.map((t, k) => ({ t, k })).sort((a, b) => rank(a.t) - rank(b.t) || a.k - b.k).map((e) => e.t);
    const first = sorted[0];
    let title: LegendTrace | null = null;
    for (const t of sorted) {
      const gt = t.legendgrouptitle;
      if (gt && gt.text) {
        title = {
          index: -1,
          type: '',
          uid: '',
          name: gt.text,
          visible: legend.groupclick === 'toggleitem' ? true : first.visible,
          showlegend: first.showlegend,
          legend: first.legend,
          legendgroup: first.legendgroup,
          groupTitle: { text: gt.text, font: groupTitleFont(t, gt, legend.grouptitlefont) },
        };
        break;
      }
    }
    if (reversed) sorted.reverse();
    if (title) sorted.unshift(title);
    return sorted;
  });
}

// ---------------------------------------------------------------- text (lib/svg_text_utils.js)

const NEWLINES = /(\r\n?|\n)/g;
const SPLIT_TAGS = /(<[^<>]*>)/;
const ONE_TAG = /<(\/?)([^ >]*)(\s+(.*))?>/i;
const BR_TAG = /<br(\s+.*)?>/i;

/** svgTextUtils.lineCount of the text convertToTspans builds from `str` (`<br>` starts a line). */
export function textLineCount(str: string): number {
  const s = String(str).replace(NEWLINES, ' ');
  if (!BR_TAG.test(s)) return 1;
  let n = 1;
  for (const part of s.split(SPLIT_TAGS)) {
    const m = part.match(ONE_TAG);
    if (m && m[2].toLowerCase() === 'br') n++;
  }
  return n;
}

// ---------------------------------------------------------------- marker symbols (drawing/symbol_defs.js)

const SQRT2 = Math.sqrt(2);
const SQRT3 = Math.sqrt(3);
const r2d = (x: number) => Math.round(x * 100) / 100;

interface SymbolDef {
  name: string;
  f: (r: number) => string;
  noDot?: boolean;
}

const aPart = (rc: number) => 'A ' + rc + ',' + rc + ' 0 0 1 ';

const SYMBOLS: SymbolDef[] = [
  {
    name: 'circle',
    f: (r) => {
      const rs = r2d(r);
      return 'M' + rs + ',0A' + rs + ',' + rs + ' 0 1,1 0,-' + rs + 'A' + rs + ',' + rs + ' 0 0,1 ' + rs + ',0Z';
    },
  },
  { name: 'square', f: (r) => { const rs = r2d(r); return 'M' + rs + ',' + rs + 'H-' + rs + 'V-' + rs + 'H' + rs + 'Z'; } },
  { name: 'diamond', f: (r) => { const rd = r2d(r * 1.3); return 'M' + rd + ',0L0,' + rd + 'L-' + rd + ',0L0,-' + rd + 'Z'; } },
  {
    name: 'cross',
    f: (r) => {
      const rc = r2d(r * 0.4);
      const rc2 = r2d(r * 1.2);
      return 'M' + rc2 + ',' + rc + 'H' + rc + 'V' + rc2 + 'H-' + rc + 'V' + rc + 'H-' + rc2 + 'V-' + rc + 'H-' + rc + 'V-' + rc2 + 'H' + rc + 'V-' + rc + 'H' + rc2 + 'Z';
    },
  },
  {
    name: 'x',
    f: (r) => {
      const rx = r2d((r * 0.8) / SQRT2);
      const ne = 'l' + rx + ',' + rx;
      const se = 'l' + rx + ',-' + rx;
      const sw = 'l-' + rx + ',-' + rx;
      const nw = 'l-' + rx + ',' + rx;
      return 'M0,' + rx + ne + se + sw + se + sw + nw + sw + nw + ne + nw + ne + 'Z';
    },
  },
  { name: 'triangle-up', f: (r) => { const rt = r2d((r * 2) / SQRT3); const h = r2d(r / 2); const rs = r2d(r); return 'M-' + rt + ',' + h + 'H' + rt + 'L0,-' + rs + 'Z'; } },
  { name: 'triangle-down', f: (r) => { const rt = r2d((r * 2) / SQRT3); const h = r2d(r / 2); const rs = r2d(r); return 'M-' + rt + ',-' + h + 'H' + rt + 'L0,' + rs + 'Z'; } },
  { name: 'triangle-left', f: (r) => { const rt = r2d((r * 2) / SQRT3); const h = r2d(r / 2); const rs = r2d(r); return 'M' + h + ',-' + rt + 'V' + rt + 'L-' + rs + ',0Z'; } },
  { name: 'triangle-right', f: (r) => { const rt = r2d((r * 2) / SQRT3); const h = r2d(r / 2); const rs = r2d(r); return 'M-' + h + ',-' + rt + 'V' + rt + 'L' + rs + ',0Z'; } },
  { name: 'triangle-ne', f: (r) => { const a = r2d(r * 0.6); const b = r2d(r * 1.2); return 'M-' + b + ',-' + a + 'H' + a + 'V' + b + 'Z'; } },
  { name: 'triangle-se', f: (r) => { const a = r2d(r * 0.6); const b = r2d(r * 1.2); return 'M' + a + ',-' + b + 'V' + a + 'H-' + b + 'Z'; } },
  { name: 'triangle-sw', f: (r) => { const a = r2d(r * 0.6); const b = r2d(r * 1.2); return 'M' + b + ',' + a + 'H-' + a + 'V-' + b + 'Z'; } },
  { name: 'triangle-nw', f: (r) => { const a = r2d(r * 0.6); const b = r2d(r * 1.2); return 'M-' + a + ',' + b + 'V-' + a + 'H' + b + 'Z'; } },
  {
    name: 'pentagon',
    f: (r) => {
      const x1 = r2d(r * 0.951);
      const x2 = r2d(r * 0.588);
      const y0 = r2d(-r);
      const y1 = r2d(r * -0.309);
      const y2 = r2d(r * 0.809);
      return 'M' + x1 + ',' + y1 + 'L' + x2 + ',' + y2 + 'H-' + x2 + 'L-' + x1 + ',' + y1 + 'L0,' + y0 + 'Z';
    },
  },
  {
    name: 'hexagon',
    f: (r) => {
      const y0 = r2d(r);
      const y1 = r2d(r / 2);
      const x = r2d((r * SQRT3) / 2);
      return 'M' + x + ',-' + y1 + 'V' + y1 + 'L0,' + y0 + 'L-' + x + ',' + y1 + 'V-' + y1 + 'L0,-' + y0 + 'Z';
    },
  },
  {
    name: 'hexagon2',
    f: (r) => {
      const x0 = r2d(r);
      const x1 = r2d(r / 2);
      const y = r2d((r * SQRT3) / 2);
      return 'M-' + x1 + ',' + y + 'H' + x1 + 'L' + x0 + ',0L' + x1 + ',-' + y + 'H-' + x1 + 'L-' + x0 + ',0Z';
    },
  },
  {
    name: 'octagon',
    f: (r) => {
      const a = r2d(r * 0.924);
      const b = r2d(r * 0.383);
      return 'M-' + b + ',-' + a + 'H' + b + 'L' + a + ',-' + b + 'V' + b + 'L' + b + ',' + a + 'H-' + b + 'L-' + a + ',' + b + 'V-' + b + 'Z';
    },
  },
  {
    name: 'star',
    f: (r) => {
      const rs = r * 1.4;
      const x1 = r2d(rs * 0.225);
      const x2 = r2d(rs * 0.951);
      const x3 = r2d(rs * 0.363);
      const x4 = r2d(rs * 0.588);
      const y0 = r2d(-rs);
      const y1 = r2d(rs * -0.309);
      const y3 = r2d(rs * 0.118);
      const y4 = r2d(rs * 0.809);
      const y5 = r2d(rs * 0.382);
      return (
        'M' + x1 + ',' + y1 + 'H' + x2 + 'L' + x3 + ',' + y3 + 'L' + x4 + ',' + y4 + 'L0,' + y5 + 'L-' + x4 + ',' + y4 +
        'L-' + x3 + ',' + y3 + 'L-' + x2 + ',' + y1 + 'H-' + x1 + 'L0,' + y0 + 'Z'
      );
    },
  },
  {
    name: 'hexagram',
    f: (r) => {
      const y = r2d(r * 0.66);
      const x1 = r2d(r * 0.38);
      const x2 = r2d(r * 0.76);
      return (
        'M-' + x2 + ',0l-' + x1 + ',-' + y + 'h' + x2 + 'l' + x1 + ',-' + y + 'l' + x1 + ',' + y + 'h' + x2 +
        'l-' + x1 + ',' + y + 'l' + x1 + ',' + y + 'h-' + x2 + 'l-' + x1 + ',' + y + 'l-' + x1 + ',-' + y + 'h-' + x2 + 'Z'
      );
    },
  },
  {
    name: 'star-triangle-up',
    f: (r) => {
      const x = r2d(r * SQRT3 * 0.8);
      const y1 = r2d(r * 0.8);
      const y2 = r2d(r * 1.6);
      const a = aPart(r2d(r * 4));
      return 'M-' + x + ',' + y1 + a + x + ',' + y1 + a + '0,-' + y2 + a + '-' + x + ',' + y1 + 'Z';
    },
  },
  {
    name: 'star-triangle-down',
    f: (r) => {
      const x = r2d(r * SQRT3 * 0.8);
      const y1 = r2d(r * 0.8);
      const y2 = r2d(r * 1.6);
      const a = aPart(r2d(r * 4));
      return 'M' + x + ',-' + y1 + a + '-' + x + ',-' + y1 + a + '0,' + y2 + a + x + ',-' + y1 + 'Z';
    },
  },
  {
    name: 'star-square',
    f: (r) => {
      const rp = r2d(r * 1.1);
      const a = aPart(r2d(r * 2));
      return 'M-' + rp + ',-' + rp + a + '-' + rp + ',' + rp + a + rp + ',' + rp + a + rp + ',-' + rp + a + '-' + rp + ',-' + rp + 'Z';
    },
  },
  {
    name: 'star-diamond',
    f: (r) => {
      const rp = r2d(r * 1.4);
      const a = aPart(r2d(r * 1.9));
      return 'M-' + rp + ',0' + a + '0,' + rp + a + rp + ',0' + a + '0,-' + rp + a + '-' + rp + ',0' + 'Z';
    },
  },
  { name: 'diamond-tall', f: (r) => { const x = r2d(r * 0.7); const y = r2d(r * 1.4); return 'M0,' + y + 'L' + x + ',0L0,-' + y + 'L-' + x + ',0Z'; } },
  { name: 'diamond-wide', f: (r) => { const x = r2d(r * 1.4); const y = r2d(r * 0.7); return 'M0,' + y + 'L' + x + ',0L0,-' + y + 'L-' + x + ',0Z'; } },
  { name: 'hourglass', f: (r) => { const rs = r2d(r); return 'M' + rs + ',' + rs + 'H-' + rs + 'L' + rs + ',-' + rs + 'H-' + rs + 'Z'; }, noDot: true },
  { name: 'bowtie', f: (r) => { const rs = r2d(r); return 'M' + rs + ',' + rs + 'V-' + rs + 'L-' + rs + ',' + rs + 'V-' + rs + 'Z'; }, noDot: true },
  {
    name: 'circle-cross',
    f: (r) => {
      const rs = r2d(r);
      return 'M0,' + rs + 'V-' + rs + 'M' + rs + ',0H-' + rs + 'M' + rs + ',0A' + rs + ',' + rs + ' 0 1,1 0,-' + rs + 'A' + rs + ',' + rs + ' 0 0,1 ' + rs + ',0Z';
    },
    noDot: true,
  },
  {
    name: 'circle-x',
    f: (r) => {
      const rs = r2d(r);
      const rc = r2d(r / SQRT2);
      return (
        'M' + rc + ',' + rc + 'L-' + rc + ',-' + rc + 'M' + rc + ',-' + rc + 'L-' + rc + ',' + rc +
        'M' + rs + ',0A' + rs + ',' + rs + ' 0 1,1 0,-' + rs + 'A' + rs + ',' + rs + ' 0 0,1 ' + rs + ',0Z'
      );
    },
    noDot: true,
  },
  {
    name: 'square-cross',
    f: (r) => { const rs = r2d(r); return 'M0,' + rs + 'V-' + rs + 'M' + rs + ',0H-' + rs + 'M' + rs + ',' + rs + 'H-' + rs + 'V-' + rs + 'H' + rs + 'Z'; },
    noDot: true,
  },
  {
    name: 'square-x',
    f: (r) => {
      const rs = r2d(r);
      return 'M' + rs + ',' + rs + 'L-' + rs + ',-' + rs + 'M' + rs + ',-' + rs + 'L-' + rs + ',' + rs + 'M' + rs + ',' + rs + 'H-' + rs + 'V-' + rs + 'H' + rs + 'Z';
    },
    noDot: true,
  },
  {
    name: 'diamond-cross',
    f: (r) => { const rd = r2d(r * 1.3); return 'M' + rd + ',0L0,' + rd + 'L-' + rd + ',0L0,-' + rd + 'Z' + 'M0,-' + rd + 'V' + rd + 'M-' + rd + ',0H' + rd; },
    noDot: true,
  },
  {
    name: 'diamond-x',
    f: (r) => {
      const rd = r2d(r * 1.3);
      const h = r2d(r * 0.65);
      return 'M' + rd + ',0L0,' + rd + 'L-' + rd + ',0L0,-' + rd + 'Z' + 'M-' + h + ',-' + h + 'L' + h + ',' + h + 'M-' + h + ',' + h + 'L' + h + ',-' + h;
    },
    noDot: true,
  },
  { name: 'cross-thin', f: (r) => { const rc = r2d(r * 1.4); return 'M0,' + rc + 'V-' + rc + 'M' + rc + ',0H-' + rc; }, noDot: true },
  { name: 'x-thin', f: (r) => { const rx = r2d(r); return 'M' + rx + ',' + rx + 'L-' + rx + ',-' + rx + 'M' + rx + ',-' + rx + 'L-' + rx + ',' + rx; }, noDot: true },
  {
    name: 'asterisk',
    f: (r) => {
      const rc = r2d(r * 1.2);
      const rs = r2d(r * 0.85);
      return 'M0,' + rc + 'V-' + rc + 'M' + rc + ',0H-' + rc + 'M' + rs + ',' + rs + 'L-' + rs + ',-' + rs + 'M' + rs + ',-' + rs + 'L-' + rs + ',' + rs;
    },
    noDot: true,
  },
  {
    name: 'hash',
    f: (r) => {
      const r1 = r2d(r / 2);
      const r2 = r2d(r);
      return 'M' + r1 + ',' + r2 + 'V-' + r2 + 'M' + (r1 - r2) + ',-' + r2 + 'V' + r2 + 'M' + r2 + ',' + r1 + 'H-' + r2 + 'M-' + r2 + ',' + (r1 - r2) + 'H' + r2;
    },
  },
  { name: 'y-up', f: (r) => { const x = r2d(r * 1.2); const y0 = r2d(r * 1.6); const y1 = r2d(r * 0.8); return 'M-' + x + ',' + y1 + 'L0,0M' + x + ',' + y1 + 'L0,0M0,-' + y0 + 'L0,0'; }, noDot: true },
  { name: 'y-down', f: (r) => { const x = r2d(r * 1.2); const y0 = r2d(r * 1.6); const y1 = r2d(r * 0.8); return 'M-' + x + ',-' + y1 + 'L0,0M' + x + ',-' + y1 + 'L0,0M0,' + y0 + 'L0,0'; }, noDot: true },
  { name: 'y-left', f: (r) => { const y = r2d(r * 1.2); const x0 = r2d(r * 1.6); const x1 = r2d(r * 0.8); return 'M' + x1 + ',' + y + 'L0,0M' + x1 + ',-' + y + 'L0,0M-' + x0 + ',0L0,0'; }, noDot: true },
  { name: 'y-right', f: (r) => { const y = r2d(r * 1.2); const x0 = r2d(r * 1.6); const x1 = r2d(r * 0.8); return 'M-' + x1 + ',' + y + 'L0,0M-' + x1 + ',-' + y + 'L0,0M' + x0 + ',0L0,0'; }, noDot: true },
  { name: 'line-ew', f: (r) => { const rc = r2d(r * 1.4); return 'M' + rc + ',0H-' + rc; }, noDot: true },
  { name: 'line-ns', f: (r) => { const rc = r2d(r * 1.4); return 'M0,' + rc + 'V-' + rc; }, noDot: true },
  { name: 'line-ne', f: (r) => { const rx = r2d(r); return 'M' + rx + ',-' + rx + 'L-' + rx + ',' + rx; }, noDot: true },
  { name: 'line-nw', f: (r) => { const rx = r2d(r); return 'M' + rx + ',' + rx + 'L-' + rx + ',-' + rx; }, noDot: true },
  { name: 'arrow-up', f: (r) => { const rx = r2d(r); const ry = r2d(r * 2); return 'M0,0L-' + rx + ',' + ry + 'H' + rx + 'Z'; }, noDot: true },
  { name: 'arrow-down', f: (r) => { const rx = r2d(r); const ry = r2d(r * 2); return 'M0,0L-' + rx + ',-' + ry + 'H' + rx + 'Z'; }, noDot: true },
  { name: 'arrow-left', f: (r) => { const rx = r2d(r * 2); const ry = r2d(r); return 'M0,0L' + rx + ',-' + ry + 'V' + ry + 'Z'; }, noDot: true },
  { name: 'arrow-right', f: (r) => { const rx = r2d(r * 2); const ry = r2d(r); return 'M0,0L-' + rx + ',-' + ry + 'V' + ry + 'Z'; }, noDot: true },
  { name: 'arrow-bar-up', f: (r) => { const rx = r2d(r); const ry = r2d(r * 2); return 'M-' + rx + ',0H' + rx + 'M0,0L-' + rx + ',' + ry + 'H' + rx + 'Z'; }, noDot: true },
  { name: 'arrow-bar-down', f: (r) => { const rx = r2d(r); const ry = r2d(r * 2); return 'M-' + rx + ',0H' + rx + 'M0,0L-' + rx + ',-' + ry + 'H' + rx + 'Z'; }, noDot: true },
  { name: 'arrow-bar-left', f: (r) => { const rx = r2d(r * 2); const ry = r2d(r); return 'M0,-' + ry + 'V' + ry + 'M0,0L' + rx + ',-' + ry + 'V' + ry + 'Z'; }, noDot: true },
  { name: 'arrow-bar-right', f: (r) => { const rx = r2d(r * 2); const ry = r2d(r); return 'M0,-' + ry + 'V' + ry + 'M0,0L-' + rx + ',-' + ry + 'V' + ry + 'Z'; }, noDot: true },
  {
    name: 'arrow',
    f: (r) => {
      const headAngle = Math.PI / 2.5;
      const x = 2 * r * Math.cos(headAngle);
      const y = 2 * r * Math.sin(headAngle);
      return 'M0,0' + 'L' + -x + ',' + y + 'L' + x + ',' + y + 'Z';
    },
    noDot: true,
  },
  {
    name: 'arrow-wide',
    f: (r) => {
      const headAngle = Math.PI / 4;
      const x = 2 * r * Math.cos(headAngle);
      const y = 2 * r * Math.sin(headAngle);
      return 'M0,0' + 'L' + -x + ',' + y + 'A ' + 2 * r + ',' + 2 * r + ' 0 0 1 ' + x + ',' + y + 'Z';
    },
    noDot: true,
  },
];

const SYMBOL_NAMES = SYMBOLS.map((s) => s.name);
const MAXSYMBOL = SYMBOLS.length;
const DOTPATH = 'M0,0.5L0.5,0L0,-0.5L-0.5,0Z';

/** Drawing.symbolNumber: name ('-open'/'-dot' suffixes) or number to a symbol number; NaN for non-symbols. */
export function symbolNumber(v: unknown): number {
  let n: any = v;
  if (isNumeric(n)) n = +n;
  else if (typeof n === 'string') {
    let vbase = 0;
    if (n.indexOf('-open') > 0) {
      vbase = 100;
      n = n.replace('-open', '');
    }
    if (n.indexOf('-dot') > 0) {
      vbase += 200;
      n = n.replace('-dot', '');
    }
    n = SYMBOL_NAMES.indexOf(n);
    if (n >= 0) n += vbase;
  }
  return n % 100 >= MAXSYMBOL || n >= 400 ? 0 : Math.floor(Math.max(n, 0));
}

// parse-svg-path (used by symbol_defs align)
const SEG_LEN: Record<string, number> = { a: 7, c: 6, h: 1, l: 2, m: 2, q: 4, s: 4, t: 2, v: 1, z: 0 };
const SEGMENT = /([astvzqmhlc])([^astvzqmhlc]*)/gi;
const NUMBER = /-?[0-9]*\.?[0-9]+(?:e[-+]?\d+)?/gi;

function parseSvgPath(path: string): any[][] {
  const data: any[][] = [];
  path.replace(SEGMENT, (_m: string, cmd: string, argStr: string) => {
    let command = cmd;
    let type = command.toLowerCase();
    const args: any[] = (argStr.match(NUMBER) || []).map(Number);
    if (type === 'm' && args.length > 2) {
      data.push([command].concat(args.splice(0, 2)));
      type = 'l';
      command = command === 'm' ? 'l' : 'L';
    }
    for (;;) {
      if (args.length === SEG_LEN[type]) {
        args.unshift(command);
        data.push(args);
        return '';
      }
      if (args.length < SEG_LEN[type]) throw new Error('malformed path data');
      data.push([command].concat(args.splice(0, SEG_LEN[type])));
    }
  });
  return data;
}

/** symbol_defs align: rotate a symbol path by `angle` (degrees) and shift it by `standoff`. */
function align(angle: number, standoff: number, path: string): string {
  if ((!angle || angle % 360 === 0) && !standoff) return path;
  const t = (angle / 180) * Math.PI;
  const rotate = (xy: [number, number]): [number, number] => {
    const cosT = Math.cos(t);
    const sinT = Math.sin(t);
    const x = xy[0];
    const y = xy[1] + (standoff || 0);
    return [x * cosT - y * sinT, x * sinT + y * cosT];
  };
  let x = 0;
  let y = 0;
  let str = '';
  for (const cmdI of parseSvgPath(path)) {
    let op: string = cmdI[0];
    const x0 = x;
    const y0 = y;
    if (op === 'M' || op === 'L') {
      x = +cmdI[1];
      y = +cmdI[2];
    } else if (op === 'm' || op === 'l') {
      x += +cmdI[1];
      y += +cmdI[2];
    } else if (op === 'H') x = +cmdI[1];
    else if (op === 'h') x += +cmdI[1];
    else if (op === 'V') y = +cmdI[1];
    else if (op === 'v') y += +cmdI[1];
    else if (op === 'A') {
      x = +cmdI[1];
      y = +cmdI[2];
      const E = rotate([+cmdI[6], +cmdI[7]]);
      cmdI[6] = E[0];
      cmdI[7] = E[1];
      cmdI[3] = +cmdI[3] + angle;
    }
    if (op === 'H' || op === 'V') op = 'L';
    if (op === 'h' || op === 'v') op = 'l';
    if (op === 'm' || op === 'l') {
      x -= x0;
      y -= y0;
    }
    const B = rotate([x, y]);
    if (op === 'M' || op === 'L' || op === 'm' || op === 'l') {
      cmdI[1] = B[0];
      cmdI[2] = B[1];
    }
    cmdI[0] = op;
    str += cmdI[0] + cmdI.slice(1).join(',');
  }
  return str;
}

/** drawing makePointPath (symbol functions, -dot overlay). */
export function makePointPath(symbol: number, r: number, angle: number | null, standoff: number): string {
  const base = symbol % 100;
  const def = SYMBOLS[base];
  let path: string;
  if (angle === null) path = 'M0,0Z';
  else {
    const raw = def.f(r);
    path = base === 0 && !standoff ? raw : align(angle, standoff, raw);
  }
  return path + (symbol >= 200 ? DOTPATH : '');
}

// ---------------------------------------------------------------- swatch styles (legend/style.js, Drawing)

/** One SVG path of a legend swatch. */
export interface LegendPathSpec {
  /** class attribute */
  cls: string;
  d: string;
  transform?: string;
  /** inline style as Plotly sets it (a gradient fill is added when drawing) */
  style: string;
  /** Drawing.gradient fill (heatmap swatch) */
  gradient?: LegendGradient;
}

/** A linearGradient Drawing.gradient defines; its element id is 'g' + uid + '-' + `id`. */
export interface LegendGradient {
  id: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  stops: { offset: string; color: string; opacity: number }[];
}

export interface LegendItemStyle {
  /** g.layers opacity (trace.opacity) */
  layersOpacity: number | undefined;
  /** g.layers transform: null (none), '' or a translate (valign / indentation) */
  layersTransform: string | null;
  /** transform of g.legendfill, g.legendlines and g.legendsymbols (taller fill swatches) */
  subTransform: string | null;
  /** g.legendfill > path.js-fill */
  fill: LegendPathSpec | null;
  /** g.legendlines > path.js-line */
  line: LegendPathSpec | null;
  /** g.legendsymbols > g.legendpoints children, in DOM order */
  points: LegendPathSpec[];
}

const stopFormatter = d3Format('~f');

/** Drawing.gradient's stops for the 'horizontal' / 'horizontalreversed' types. */
function gradientSpec(id: string, type: 'horizontal' | 'horizontalreversed', colorscale: Colorscale): LegendGradient {
  const reversed = type === 'horizontalreversed';
  const len = colorscale.length;
  const colorStops: [string, string][] = new Array(len);
  for (let i = 0; i < len; i++) {
    if (reversed) colorStops[len - 1 - i] = [stopFormatter((1 - colorscale[i][0]) * 100), colorscale[i][1]];
    else colorStops[i] = [stopFormatter(colorscale[i][0] * 100), colorscale[i][1]];
  }
  return {
    id,
    x1: 1,
    y1: 0,
    x2: 0,
    y2: 0,
    stops: colorStops.map(([o, c]) => ({ offset: o + '%', color: rgbString(c), opacity: alphaOf(c) })),
  };
}

/** Drawing.dashStyle */
function dashStyle(dash: string, lineWidth: number): string {
  lineWidth = +lineWidth || 1;
  const dlw = Math.max(lineWidth, 3);
  if (dash === 'solid') return '';
  if (dash === 'dot') return dlw + 'px,' + dlw + 'px';
  if (dash === 'dash') return 3 * dlw + 'px,' + 3 * dlw + 'px';
  if (dash === 'longdash') return 5 * dlw + 'px,' + 5 * dlw + 'px';
  if (dash === 'dashdot') return 3 * dlw + 'px,' + dlw + 'px,' + dlw + 'px,' + dlw + 'px';
  if (dash === 'longdashdot') return 5 * dlw + 'px,' + 2 * dlw + 'px,' + dlw + 'px,' + 2 * dlw + 'px';
  return dash;
}

/** Drawing.dashLine */
function dashLine(css: Css, dash: unknown, lineWidth: unknown): void {
  const lw = +(lineWidth as number) || 0;
  css.set('stroke-dasharray', dashStyle(dash as string, lw)).set('stroke-width', lw + 'px');
}

/** Lib.aggNums */
function aggNums(f: (a: number, b: number) => number, v: unknown, a: ArrayLike<any>): any {
  let arr: ArrayLike<any> = a;
  const len = arr.length;
  if (!isNumeric(v)) v = false;
  if (isArrayOrTypedArray(arr[0])) {
    const b = new Array(len);
    for (let i = 0; i < len; i++) b[i] = aggNums(f, v, arr[i]);
    arr = b;
  }
  for (let i = 0; i < len; i++) {
    if (!isNumeric(v)) v = arr[i];
    else if (isNumeric(arr[i])) v = f(+(v as number), +arr[i]);
  }
  return v;
}

/** Lib.mean */
function mean(data: ArrayLike<any>): number {
  const len = aggNums((x) => x + 1, 0, data);
  return aggNums((x, y) => x + y, 0, data) / len;
}

const hasLines = (t: LegendTrace) => !!(t.visible && t.mode && t.mode.indexOf('lines') !== -1);
const hasMarkers = (t: LegendTrace) => !!(t.visible && ((t.mode && t.mode.indexOf('markers') !== -1) || t.type === 'splom'));

/** Drawing.getMarkerAngle for a legend point (no axes: angleref previous/north gives 90). */
function legendMarkerAngle(marker: LegendMarker): number {
  let angle: any = marker.angle;
  if (!isNumeric(angle) || isArrayOrTypedArray(angle)) angle = 0;
  if (marker.angleref === 'previous' || marker.angleref === 'north') return 90;
  return angle;
}

/** style.js stylePoints + Drawing.singlePointStyle for a scatter swatch. */
function markerSwatch(trace: LegendTrace, legend: FullLegend, centerTransform: string): LegendPathSpec | null {
  if (!hasMarkers(trace)) return null;
  const constantItemSizing = legend.itemsizing === 'constant';
  const marker: LegendMarker = trace.marker ?? {};
  const markerLine = marker.line ?? {};

  const boundVal = (valIn: unknown, arrayToValFn: ((a: ArrayLike<any>) => unknown) | null, bounds?: [number, number], cst?: number): any => {
    let valToBound: any = isArrayOrTypedArray(valIn) && arrayToValFn ? arrayToValFn(valIn) : valIn;
    if (constantItemSizing && valToBound && cst !== undefined) valToBound = cst;
    if (bounds) {
      if (valToBound < bounds[0]) return bounds[0];
      else if (valToBound > bounds[1]) return bounds[1];
    }
    return valToBound;
  };
  const pickFirst = (a: ArrayLike<any>) => a[0];

  const mc = boundVal(marker.color, pickFirst);
  const mx = boundVal(marker.symbol, pickFirst);
  const mo = boundVal(marker.opacity, mean, [0.2, 1]);
  const mlc = boundVal(markerLine.color, pickFirst);
  const mlw = boundVal(markerLine.width, mean, [0, 5], CST_MARKER_LINE_WIDTH);
  const mld = boundVal(markerLine.dash, pickFirst);
  const ms = boundVal(marker.size, mean, [2, 16], CST_MARKER_SIZE);

  const css = new Css();
  css.set('opacity', mo === undefined ? marker.opacity : mo);
  // ms2mrc (not a bubble: the legend size is a single number)
  const r = (ms || 6) / 2;
  const x = symbolNumber(mx || marker.symbol) || 0;
  const om = x % 200 >= 100;
  const d = makePointPath(x, r, legendMarkerAngle(marker), -(marker.standoff || 0));

  const plus1 = (v: unknown): any => (v as any) + 1;
  const lineWidth: number = (plus1(mlw) || plus1(markerLine.width) || plus1(markerLine.width)) - 1 || 0;
  const lineColor = mlc;
  // Drawing.tryColorscale(marker, ''): array colours with a colour scale map the (first) value through it
  let fillColor: unknown = mc;
  if (marker.colorscale && isArrayOrTypedArray(marker.color)) {
    const scale = marker.reversescale ? flipScale(marker.colorscale) : marker.colorscale;
    fillColor = makeColorScaleFunc({ scale, min: marker.cmin as number, max: marker.cmax as number })(mc);
  }

  const lineDash = mld || markerLine.dash;
  if (lineDash) dashLine(css, lineDash, lineWidth);
  if (om) {
    css.stroke(fillColor).set('stroke-width', (lineWidth || 1) + 'px').set('fill', 'none');
  } else {
    css.set('stroke-width', lineWidth + 'px');
    css.fill(fillColor);
    if (lineWidth) css.stroke(lineColor);
  }
  return { cls: 'scatterpts', transform: centerTransform, d, style: css.toString() };
}

/**
 * legend/style.js for one item: the g.layers placement and the swatch paths
 * (styleSpatial for heatmaps, styleLines and stylePoints for scatter).
 * `lineHeight` / `height` are the item's text line height and row height.
 */
export function legendItemStyle(trace: LegendTrace, legend: FullLegend, lineHeight: number, height: number): LegendItemStyle {
  const constantItemSizing = legend.itemsizing === 'constant';
  const itemWidth = legend.itemwidth;
  const itemHeight = legend.itemheight;
  const centerPos = (itemWidth + ITEM_GAP * 2) / 2;
  const centerTransform = strTranslate(centerPos, 0);

  let layersTransform: string | null;
  const indentation = legend.indentation;
  const valign = legend.valign;
  if ((valign === 'middle' && indentation === 0) || !lineHeight || !height) layersTransform = null;
  else {
    const factor = ({ top: 1, bottom: -1 } as Record<string, number>)[valign];
    const markerOffsetY = (factor as number) * (0.5 * (lineHeight - height + 3)) || 0;
    layersTransform = strTranslate(indentation, markerOffsetY);
  }

  const points: LegendPathSpec[] = [];

  // styleSpatial
  if (trace.visible && (trace.type === 'heatmap' || trace.type === 'histogram2d')) {
    const spec: LegendPathSpec = { cls: 'legend3dandfriends', transform: centerTransform, d: 'M-15,-2V4H15V-2Z', style: 'stroke-miterlimit: 1;' };
    if (trace.colorscale) spec.gradient = gradientSpec('legendfill-' + trace.uid, trace.reversescale ? 'horizontal' : 'horizontalreversed', trace.colorscale);
    points.push(spec);
  }

  // getStyleGuide + styleLines
  const showLine = hasLines(trace);
  const showMarker = hasMarkers(trace);
  const showFill = !!(trace.visible && trace.fill && trace.fill !== 'none');
  const anyFill = showFill;
  const anyLine = showLine;
  const pathStart = showMarker || !anyFill ? 'M5,0' : anyLine ? 'M5,-2' : 'M5,-3';

  let fill: LegendPathSpec | null = null;
  if (showFill) {
    const css = new Css().set('stroke-width', 0);
    if (trace.fillcolor) css.fill(trace.fillcolor);
    fill = { cls: 'js-fill', d: pathStart + 'h' + itemWidth + 'v' + itemHeight + 'h-' + itemWidth + 'z', style: css.toString() };
  }
  const fillShiftY = showFill ? (DFLT_FILL_HEIGHT - itemHeight) / 2 : 0;
  const subTransform = fillShiftY ? strTranslate(0, fillShiftY) : null;

  let line: LegendPathSpec | null = null;
  if (showLine) {
    const cont = trace.line ?? {};
    // boundLineWidth(undefined, trace.line, MAX_LINE_WIDTH, CST_LINE_WIDTH)
    let lw = 0;
    if (cont && (cont.width as number) > 0) lw = constantItemSizing ? CST_LINE_WIDTH : Math.min(cont.width as number, MAX_LINE_WIDTH);
    // Drawing.lineGroupStyle
    const css = new Css().set('fill', 'none').stroke(cont.color);
    dashLine(css, cont.dash || '', lw || 0);
    line = { cls: 'js-line', d: pathStart + 'h' + itemWidth, style: css.toString() };
  }

  const pts = markerSwatch(trace, legend, centerTransform);
  // stylePoints inserts its path as the first child of g.legendpoints
  if (pts) points.unshift(pts);

  return { layersOpacity: trace.opacity, layersTransform, subTransform, fill, line, points };
}

// ---------------------------------------------------------------- layout (legend/draw.js)

/** Width of `text` as Drawing.bBox measures the text element Plotly builds (font = the element's font). */
export type LegendMeasure = (text: string, font: LegendFont) => number;

export interface LegendFigure {
  /** fullLayout.width / height */
  width: number;
  height: number;
  /** fullLayout._size the legend is drawn against */
  size: { l: number; r: number; t: number; b: number; w: number; h: number };
  /** fullLayout.margin.autoexpand (default true): keeps paper-referenced legends inside the figure */
  autoexpand?: boolean;
}

export interface LegendLayoutOptions {
  /** config.staticPlot: no scrollbar (the box is clipped instead) and no click targets */
  staticPlot?: boolean;
  /** the legend's current scroll offset (Plotly's legend._scrollY) */
  scrollY?: number;
}

export interface LegendRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LegendItemLayout {
  /** the item's trace; on a group title row the pseudo trace (`trace.groupTitle` set) */
  trace: LegendTrace;
  /** index of its g.groups */
  group: number;
  text: string;
  font: LegendFont;
  /** tspan.line count */
  lines: number;
  lineHeight: number;
  /** row height (legendItem.height) */
  height: number;
  /** measured text width (legendItem.width) */
  width: number;
  /** g.traces transform ('' when at the origin) */
  transform: string;
  /** text.legendtext x / y */
  textX: number;
  textY: number;
  /** rect.legendtoggle */
  toggle: LegendRect;
  /**
   * g.traces opacity: 0.5 for legendonly; on a group title row 0.5 unless a
   * trace of its group in this legend is visible
   */
  opacity: number;
  style: LegendItemStyle;
  /** set on a group title row: the title (font resolved) */
  groupTitle?: LegendGroupTitle & { font: LegendFont };
  /** no rect.legendtoggle (group title rows with groupclick 'toggleitem') */
  noToggle?: true;
}

export interface LegendTitleLayout {
  text: string;
  font: LegendFont;
  lines: number;
  lineHeight: number;
  /** text.legendtitletext x / y */
  x: number;
  y: number;
  /** measured text width */
  width: number;
  /** 0.5 when no trace is visible */
  opacity: number;
  /** rect.legendtitletoggle when titleclick or titledoubleclick is set */
  toggle: LegendRect | null;
}

export interface LegendScroll {
  /** current scroll offset (scrollBoxY) */
  y: number;
  /** scrollBoxYMax */
  max: number;
  barHeight: number;
  barYMax: number;
  ratio: number;
}

export interface LegendLayout {
  /** the legend laid out (its `_id` names the DOM classes and the clip id) */
  legend: FullLegend;
  /** every trace, in every legend (for the title opacity and click handling) */
  traces: readonly LegendTrace[];
  items: LegendItemLayout[];
  /** per g.groups: its transform attribute (null: none) */
  groupTransforms: (string | null)[];
  title: LegendTitleLayout | null;
  /** legend._width / _height / _effHeight / _maxHeight / _maxWidth (horizontal only) */
  width: number;
  height: number;
  effHeight: number;
  maxHeight: number;
  maxWidth?: number;
  titleWidth: number;
  titleHeight: number;
  maxNameLength: number;
  /** g.legend position (after the autoexpand constraint) and transform */
  x: number;
  y: number;
  transform: string;
  scrollboxTransform: string;
  bg: LegendRect;
  clip: LegendRect;
  scrollbar: LegendRect;
  /** set when the legend scrolls */
  scroll: LegendScroll | null;
  /** plots.autoMargin options for this legend's id when xref and yref are 'paper' */
  push: MarginPush | null;
  /** fullLayout._reservedMargin[id] when either ref is 'container' */
  reserved: ReservedMargin | null;
}

function getXanchor(l: Pick<FullLegend, 'xanchor' | 'x'>): 'left' | 'center' | 'right' {
  if (l.xanchor === 'right' || (l.xanchor === 'auto' && l.x >= 2 / 3)) return 'right';
  if (l.xanchor === 'center' || (l.xanchor === 'auto' && l.x > 1 / 3 && l.x < 2 / 3)) return 'center';
  return 'left';
}
function getYanchor(l: Pick<FullLegend, 'yanchor' | 'y'>): 'top' | 'middle' | 'bottom' {
  if (l.yanchor === 'bottom' || (l.yanchor === 'auto' && l.y <= 1 / 3)) return 'bottom';
  if (l.yanchor === 'middle' || (l.yanchor === 'auto' && l.y > 1 / 3 && l.y < 2 / 3)) return 'middle';
  return 'top';
}
/** draw.js getContainerRoom */
function getContainerRoom(pos: number, anchor: string): number {
  switch (anchor) {
    case 'left':
    case 'bottom':
      return 1 - pos;
    case 'right':
    case 'top':
      return pos;
    default:
      return 2 * Math.min(pos, 1 - pos);
  }
}

/** draw.js getTraceWidth */
function getTraceWidth(it: LegendItemLayout, legend: FullLegend, textGap: number, maxWidth: number | undefined): number {
  const traceLegendWidth = it.trace.legendwidth || legend.entrywidth;
  if (legend.entrywidthmode === 'fraction') return (maxWidth as number) * (traceLegendWidth as number);
  return textGap + (traceLegendWidth || it.width);
}

/**
 * draw.js drawTexts / computeTextDimensions / computeLegendDimensions and the
 * positioning step (lx/ly, expandMargin, the autoexpand constraint, scrollbox
 * and clip sizes) for one legend; `traces` are all traces (each legend takes
 * its own). Returns null when the legend has no item (Plotly removes the
 * legend and its margin push). Numbers equal Plotly's given the same text
 * widths.
 */
export function computeLegendLayout(
  fig: LegendFigure,
  legend: FullLegend | null,
  traces: readonly LegendTrace[],
  measure: LegendMeasure,
  opts: LegendLayoutOptions = {},
): LegendLayout | null {
  if (!legend) return null;
  const legendData = getLegendData(traces, legend);
  if (!legendData.length) return null;
  const gs = fig.size;
  const bw = legend.borderwidth;
  const legendId = legend._id;

  // get_legend_data.js counts every listed trace's name, whichever legend it is in
  let maxNameLength = 0;
  for (const t of traces) if (t.visible && t.showlegend) maxNameLength = Math.max(maxNameLength, (t.name || '').length);

  // title: textLayout(..., MAIN_TITLE)
  let titleWidth = 0;
  let titleHeight = 0;
  let title: LegendTitleLayout | null = null;
  if (legend.title.text) {
    const text = legend.title.text;
    const font = legend.title.font as LegendFont;
    const lineHeight = font.size * LINE_SPACING;
    const lines = textLineCount(text);
    const rawWidth = measure(text, font);
    let width = rawWidth;
    if (legend.title.side === 'left') width += ITEM_GAP * 2;
    titleWidth = width;
    titleHeight = lineHeight * lines;
    title = {
      text,
      font,
      lines,
      lineHeight,
      x: bw + TITLE_PAD,
      y: bw + lineHeight,
      width: rawWidth,
      // dimmed when no trace of this legend is visible
      opacity: traces.some((t) => legendOf(t) === legendId && t.visible === true) ? 1 : 0.5,
      toggle: null,
    };
  }

  // draw.js dims a group title row unless a trace of its group in this legend
  // is visible (Plotly scans every trace per title row; one pass gives the same set)
  let visibleGroups: Set<string | undefined> | null = null;
  const groupVisible = (groupName: string | undefined) => {
    if (!visibleGroups) {
      visibleGroups = new Set();
      for (const t of traces) if (legendOf(t) === legendId && t.visible === true) visibleGroups.add(t.legendgroup);
    }
    return visibleGroups.has(groupName);
  };

  // items: drawTexts + computeTextDimensions + style
  const groups: LegendItemLayout[][] = legendData.map((group, gi) =>
    group.map((trace) => {
      const gt = trace.groupTitle;
      // a group title row uses its own font, starts at itemGap and does not count the swatch width
      const font = gt ? (gt.font ?? legend.grouptitlefont) : legend.font;
      const text = gt ? gt.text : (trace.name ?? '');
      const lineHeight = font.size * LINE_SPACING;
      const lines = textLineCount(text);
      const textHeight = lineHeight * lines;
      let width = measure(text, font);
      if (gt) width -= legend.indentation + legend.itemwidth;
      const fillItemHeight = ITEM_MIN_HEIGHT + legend.itemheight - DFLT_FILL_HEIGHT;
      const height = Math.max(textHeight, ITEM_MIN_HEIGHT, fillItemHeight) + ITEM_HEIGHT_PAD;
      const item: LegendItemLayout = {
        trace,
        group: gi,
        text,
        font,
        lines,
        lineHeight,
        height,
        width,
        transform: '',
        textX: gt ? ITEM_GAP : ITEM_GAP * 2 + legend.indentation + legend.itemwidth,
        textY: -lineHeight * ((lines - 1) / 2 - 0.3),
        toggle: { x: 0, y: 0, width: 0, height: 0 },
        opacity: trace.visible === 'legendonly' ? 0.5 : 1,
        style: legendItemStyle(trace, legend, lineHeight, height),
      };
      if (gt) {
        item.groupTitle = { text: gt.text, font };
        // dimmed when every trace of the group (in this legend) is hidden
        item.opacity = groupVisible(trace.legendgroup) ? 1 : 0.5;
        if (legend.groupclick === 'toggleitem') item.noToggle = true;
      }
      return item;
    }),
  );
  const items = groups.flat();

  // computeLegendDimensions
  const isVertical = legend.orientation !== 'h';
  const grouped = isGrouped(legend);
  const isFraction = legend.entrywidthmode === 'fraction';
  const bw2 = 2 * bw;
  const itemGap = ITEM_GAP;
  const textGap = legend.indentation + legend.itemwidth + itemGap * 2;
  const endPad = 2 * (bw + itemGap);
  const yanchor = getYanchor(legend);
  const isBelowPlotArea = legend.y < 0 || (legend.y === 0 && yanchor === 'top');
  const isAbovePlotArea = legend.y > 1 || (legend.y === 1 && yanchor === 'bottom');
  const traceGroupGap = legend.tracegroupgap as number;
  const legendGroupWidths: Record<string, number> = {};

  const useFullLayoutHeight = isBelowPlotArea || isAbovePlotArea || legend.orientation !== 'v' || legend.yref !== 'paper';
  const maxheight = legend.maxheight || (useFullLayoutHeight ? 0.5 : 1);
  const heightToBeScaled = useFullLayoutHeight ? fig.height : gs.h;
  let maxHeight = Math.max(maxheight > 1 ? maxheight : maxheight * heightToBeScaled, 30);
  if (legend.yref === 'container') {
    const roomHeight = getContainerRoom(legend.y, yanchor) * fig.height;
    maxHeight = Math.max(Math.min(maxHeight, roomHeight), 30);
  }

  let toggleRectWidth: number | null = 0;
  let W = 0;
  let H = 0;
  let maxWidth: number | undefined;
  const titleSize = [
    legend.title.side && legend.title.side.indexOf('left') !== -1 ? titleWidth : 0,
    legend.title.side && legend.title.side.indexOf('top') !== -1 ? titleHeight : 0,
  ];
  const groupTransforms: (string | null)[] = legendData.map(() => null);
  const traceWidth = (it: LegendItemLayout) => getTraceWidth(it, legend, textGap, maxWidth);

  if (isVertical) {
    for (const it of items) {
      const h = it.height;
      it.transform = setTranslate(bw + titleSize[0], bw + titleSize[1] + H + h / 2 + itemGap);
      H += h;
      W = Math.max(W, it.width);
    }
    toggleRectWidth = textGap + W;
    W += itemGap + textGap + bw2;
    H += endPad;
    if (grouped) {
      for (let i = 0; i < groupTransforms.length; i++) groupTransforms[i] = setTranslate(0, i * traceGroupGap);
      H += (legendData.length - 1) * traceGroupGap;
    }
  } else {
    const xanchor = getXanchor(legend);
    const isLeftOfPlotArea = legend.x < 0 || (legend.x === 0 && xanchor === 'right');
    const isRightOfPlotArea = legend.x > 1 || (legend.x === 1 && xanchor === 'left');
    const isBeyondPlotAreaY = isAbovePlotArea || isBelowPlotArea;
    const hw = fig.width / 2;
    maxWidth = Math.max(
      isLeftOfPlotArea
        ? isBeyondPlotAreaY && xanchor === 'left'
          ? gs.l + gs.w
          : hw
        : isRightOfPlotArea
          ? isBeyondPlotAreaY && xanchor === 'right'
            ? gs.r + gs.w
            : hw
          : gs.w,
      2 * textGap,
    );
    if (legend.xref === 'container') {
      const roomWidth = getContainerRoom(legend.x, xanchor) * fig.width;
      maxWidth = Math.max(roomWidth, 2 * textGap);
    }

    let maxItemWidth = 0;
    let combinedItemWidth = 0;
    for (const it of items) {
      const w = traceWidth(it);
      maxItemWidth = Math.max(maxItemWidth, w);
      combinedItemWidth += w;
    }
    toggleRectWidth = null;
    let maxRowWidth = 0;

    if (grouped) {
      let maxGroupHeightInRow = 0;
      let groupOffsetX = 0;
      let groupOffsetY = 0;
      groups.forEach((group, gi) => {
        let maxWidthInGroup = 0;
        let offsetY = 0;
        for (const it of group) {
          const w = traceWidth(it);
          const h = it.height;
          it.transform = setTranslate(titleSize[0], titleSize[1] + bw + itemGap + h / 2 + offsetY);
          offsetY += h;
          maxWidthInGroup = Math.max(maxWidthInGroup, w);
          legendGroupWidths[lgroupOf(it.trace)] = maxWidthInGroup;
        }
        const next = maxWidthInGroup + itemGap;
        if (groupOffsetX > 0 && next + bw + groupOffsetX > (maxWidth as number)) {
          maxRowWidth = Math.max(maxRowWidth, groupOffsetX);
          groupOffsetX = 0;
          groupOffsetY += maxGroupHeightInRow + traceGroupGap;
          maxGroupHeightInRow = offsetY;
        } else {
          maxGroupHeightInRow = Math.max(maxGroupHeightInRow, offsetY);
        }
        groupTransforms[gi] = setTranslate(groupOffsetX, groupOffsetY);
        groupOffsetX += next;
      });
      W = Math.max(maxRowWidth, groupOffsetX) + bw;
      H = groupOffsetY + maxGroupHeightInRow + endPad;
    } else {
      const nTraces = items.length;
      const oneRowLegend = combinedItemWidth + bw2 + (nTraces - 1) * itemGap < (maxWidth as number);
      let maxItemHeightInRow = 0;
      let offsetX = 0;
      let offsetY = 0;
      let rowWidth = 0;
      for (const it of items) {
        const h = it.height;
        const w = traceWidth(it);
        let next = oneRowLegend ? w : maxItemWidth;
        if (!isFraction) next += itemGap;
        if (next + bw + offsetX - itemGap >= (maxWidth as number)) {
          maxRowWidth = Math.max(maxRowWidth, rowWidth);
          offsetX = 0;
          offsetY += maxItemHeightInRow;
          H += maxItemHeightInRow;
          maxItemHeightInRow = 0;
        }
        it.transform = setTranslate(titleSize[0] + bw + offsetX, titleSize[1] + bw + offsetY + h / 2 + itemGap);
        rowWidth = offsetX + w + itemGap;
        offsetX += next;
        maxItemHeightInRow = Math.max(maxItemHeightInRow, h);
      }
      if (oneRowLegend) {
        W = offsetX + bw2;
        H = maxItemHeightInRow + endPad;
      } else {
        W = Math.max(maxRowWidth, rowWidth) + bw2;
        H += maxItemHeightInRow + endPad;
      }
    }
  }

  W = Math.ceil(Math.max(W + titleSize[0], titleWidth + 2 * (bw + TITLE_PAD)));
  H = Math.ceil(Math.max(H + titleSize[1], titleHeight + 2 * (bw + ITEM_GAP)));
  const effHeight = Math.min(H, maxHeight);

  for (const it of items) {
    const h = it.height;
    const legendgroup = lgroupOf(it.trace);
    let tw = traceWidth(it);
    if (grouped && legendgroup !== '') tw = legendGroupWidths[legendgroup];
    let w = toggleRectWidth || tw;
    if (!isVertical && !isFraction) w += itemGap / 2;
    it.toggle = { x: 0, y: -h / 2, width: w, height: h };
  }

  if (title) {
    // horizontalAlignTitle
    const side = legend.title.side;
    if (side === 'top center' || side === 'top right') {
      let titleOffset = 0;
      if (side === 'top center') titleOffset = 0.5 * (W - 2 * bw - 2 * TITLE_PAD - title.width);
      else titleOffset = W - 2 * bw - 2 * TITLE_PAD - title.width;
      title.x = bw + TITLE_PAD + titleOffset;
      title.y = bw + title.lineHeight;
    }
    if (legend.titleclick || legend.titledoubleclick) {
      title.toggle = { x: title.x - TITLE_PAD, y: bw, width: titleWidth + 2 * TITLE_PAD, height: titleHeight + 2 * TITLE_PAD };
    }
  }

  // position + expandMargin
  const xanchor = getXanchor(legend);
  const isPaperX = legend.xref === 'paper';
  const isPaperY = legend.yref === 'paper';
  let lx = isPaperX ? gs.l + gs.w * legend.x - FROM_TL[xanchor] * W : fig.width * legend.x - FROM_TL[xanchor] * W;
  let ly = isPaperY ? gs.t + gs.h * (1 - legend.y) - FROM_TL[yanchor] * effHeight : fig.height * (1 - legend.y) - FROM_TL[yanchor] * effHeight;

  let push: MarginPush | null = null;
  let reserved: ReservedMargin | null = null;
  const sideY = legend.y < 0.5 ? 'b' : 't';
  const sideX = legend.x < 0.5 ? 'l' : 'r';
  const possible = { r: fig.width - lx, l: lx + W, b: fig.height - ly, t: ly + effHeight };
  if (isPaperX && isPaperY) {
    push = {
      x: legend.x,
      y: legend.y,
      l: W * FROM_TL[xanchor],
      r: W * FROM_BR[xanchor],
      b: effHeight * FROM_BR[yanchor],
      t: effHeight * FROM_TL[yanchor],
    };
  } else if (isPaperX) {
    reserved = { [sideY]: possible[sideY] };
  } else if (isPaperY) {
    reserved = { [sideX]: possible[sideX] };
  } else if (legend.orientation === 'v') {
    reserved = { [sideX]: possible[sideX] };
  } else {
    reserved = { [sideY]: possible[sideY] };
  }

  if (fig.autoexpand !== false) {
    lx = isPaperX ? constrain(lx, 0, fig.width - W) : lx;
    ly = isPaperY ? constrain(ly, 0, fig.height - effHeight) : ly;
  }

  let bg: LegendRect;
  let clip: LegendRect;
  let scrollbar: LegendRect;
  let scroll: LegendScroll | null = null;
  let scrollboxTransform: string;
  if (H <= maxHeight || opts.staticPlot) {
    bg = { x: bw / 2, y: bw / 2, width: W - bw, height: effHeight - bw };
    scrollboxTransform = setTranslate(0, 0);
    clip = { x: bw, y: bw, width: W - 2 * bw, height: effHeight - 2 * bw };
    scrollbar = { x: 0, y: 0, width: 0, height: 0 };
  } else {
    const barHeight = Math.max(SCROLLBAR_MIN_HEIGHT, (effHeight * effHeight) / H);
    const barYMax = effHeight - barHeight - 2 * SCROLLBAR_MARGIN;
    const boxYMax = H - effHeight;
    const ratio = barYMax / boxYMax;
    const y = Math.min(opts.scrollY || 0, boxYMax);
    const width = W - 2 * bw + SCROLLBAR_WIDTH + SCROLLBAR_MARGIN;
    bg = { x: bw / 2, y: bw / 2, width, height: effHeight - bw };
    clip = { x: bw, y: bw + y, width, height: effHeight - 2 * bw };
    scroll = { y, max: boxYMax, barHeight, barYMax, ratio };
    const s = legendScrollTo({ width: W, legend, scroll }, y);
    scrollboxTransform = s.scrollboxTransform;
    scrollbar = s.scrollbar;
  }

  return {
    legend,
    traces,
    items,
    groupTransforms,
    title,
    width: W,
    height: H,
    effHeight,
    maxHeight,
    maxWidth,
    titleWidth,
    titleHeight,
    maxNameLength,
    x: lx,
    y: ly,
    transform: setTranslate(lx, ly),
    scrollboxTransform,
    bg,
    clip,
    scrollbar,
    scroll,
    push,
    reserved,
  };
}

/** draw.js scrollHandler: where the scrollbox, scrollbar and clip rect go at offset `y`. */
export function legendScrollTo(
  layout: { width: number; legend: Pick<FullLegend, 'borderwidth'>; scroll: LegendScroll },
  y: number,
): { scrollboxTransform: string; scrollbar: LegendRect; clipY: number } {
  const s = layout.scroll;
  return {
    scrollboxTransform: setTranslate(0, -y),
    scrollbar: { x: layout.width, y: SCROLLBAR_MARGIN + y * s.ratio, width: SCROLLBAR_WIDTH, height: s.barHeight },
    clipY: layout.legend.borderwidth + y,
  };
}

/** The wheel handler's new offset for a wheel event's deltaY. */
export function legendWheelScroll(scroll: LegendScroll, deltaY: number): number {
  return constrain(scroll.y + (deltaY / scroll.max) * scroll.barYMax, 0, scroll.max);
}

// ---------------------------------------------------------------- margins (plots.autoMargin / doAutoMargin, plot_api _doPlot)

export interface LegendMarginFigure {
  width: number;
  height: number;
  /** fullLayout.margin (the requested margins) */
  margin: { l: number; r: number; t: number; b: number; pad?: number; autoexpand?: boolean };
  minreducedwidth?: number;
  minreducedheight?: number;
}

export interface LegendMarginOptions extends LegendLayoutOptions {
  /**
   * fullLayout._size before the plot call. Plotly.newPlot starts from the
   * requested margins (the default); Plotly.react/relayout keep the previous
   * call's final size.
   */
  initialSize?: PlotSize;
  /** the other margin pushers' requests (colorbars, ...) laid out against `size` */
  others?: (size: PlotSize) => { pushes?: MarginPush[]; reserved?: ReservedMargin[] };
}

export interface LegendMarginResult {
  /** the final fullLayout._size */
  size: PlotSize;
  /** the _size the legend was laid out with (Plotly does not redraw it for a last move) */
  legendSize: PlotSize;
  layout: LegendLayout | null;
}

/** plots.didMarginChange (1px tolerance) */
function didMarginChange(a: PlotSize, b: PlotSize): boolean {
  return (['l', 'r', 't', 'b', 'p', 'w', 'h'] as const).some((k) => !isNumeric(a[k]) || Math.abs(b[k] - a[k]) > 1);
}

/** plots.js initMargins: the plot size from the requested margins. */
export function initialPlotSize(fig: LegendMarginFigure): PlotSize {
  const m = fig.margin;
  const l = Math.round(m.l);
  const r = Math.round(m.r);
  const t = Math.round(m.t);
  const b = Math.round(m.b);
  return { l, r, t, b, p: Math.round(m.pad ?? 0), w: Math.round(fig.width) - l - r, h: Math.round(fig.height) - t - b };
}

/**
 * The plot size and legend layout of one Plotly plot call: marginPushers lays
 * the legend out against the starting size and doAutoMargin applies its push;
 * if that moved the margins by more than 1px, marginPushersAgain lays it out
 * once more against the new size and doAutoMargin runs again. The final
 * doAutoMargin of _doPlot sees the same pushes, so nothing moves after that.
 * (legendsAutoMargin with one legend.)
 */
export function legendAutoMargin(
  fig: LegendMarginFigure,
  legend: FullLegend | null,
  traces: readonly LegendTrace[],
  measure: LegendMeasure,
  opts: LegendMarginOptions = {},
): LegendMarginResult {
  const { scrollY, ...rest } = opts;
  const res = legendsAutoMargin(fig, [legend], traces, measure, { ...rest, scrollY: legend && scrollY !== undefined ? { [legend._id]: scrollY } : undefined });
  return { size: res.size, legendSize: res.legendSize, layout: res.layouts[0] };
}

export interface LegendsMarginOptions extends Omit<LegendMarginOptions, 'scrollY'> {
  /** each legend's scroll offset by legend id (Plotly's fullLayout[id]._scrollY) */
  scrollY?: Readonly<Record<string, number>>;
}

export interface LegendsMarginResult {
  /** the final fullLayout._size */
  size: PlotSize;
  /** the _size the legends were laid out with (Plotly does not redraw them for a last move) */
  legendSize: PlotSize;
  /** one per entry of `legends`, in the same order (null: that legend is not drawn) */
  layouts: (LegendLayout | null)[];
}

/**
 * legendAutoMargin for every legend of a plot call (fullLayout._legends
 * order): marginPushers draws each legend against the same starting size and
 * each pushes the margins under its own id (or reserves a margin when
 * container-referenced) before one doAutoMargin, together with the other
 * pushers; marginPushersAgain repeats that once if the margins moved.
 */
export function legendsAutoMargin(
  fig: LegendMarginFigure,
  legends: readonly (FullLegend | null)[],
  traces: readonly LegendTrace[],
  measure: LegendMeasure,
  opts: LegendsMarginOptions = {},
): LegendsMarginResult {
  const am: AutoMarginLayout = {
    width: fig.width,
    height: fig.height,
    margin: { pad: 0, ...fig.margin },
    minreducedwidth: fig.minreducedwidth,
    minreducedheight: fig.minreducedheight,
  };
  const autoexpand = fig.margin.autoexpand !== false;
  const pass = (size: PlotSize, scrollY: Readonly<Record<string, number>>) => {
    const layouts = legends.map((legend) =>
      computeLegendLayout({ width: fig.width, height: fig.height, size, autoexpand }, legend, traces, measure, {
        staticPlot: opts.staticPlot,
        scrollY: legend ? scrollY[legend._id] : undefined,
      }),
    );
    const other = opts.others ? opts.others(size) : {};
    const pushes: MarginPush[] = [];
    const reserved: ReservedMargin[] = [];
    for (const layout of layouts) {
      if (layout && layout.push) pushes.push(layout.push);
      if (layout && layout.reserved) reserved.push(layout.reserved);
    }
    pushes.push(...(other.pushes ?? []));
    reserved.push(...(other.reserved ?? []));
    return { layouts, next: applyAutoMargin(am, pushes, reserved) };
  };
  const size0 = opts.initialSize ?? initialPlotSize(fig);
  const scrollY0 = opts.scrollY ?? {};
  const first = pass(size0, scrollY0);
  if (!didMarginChange(size0, first.next)) return { size: first.next, legendSize: size0, layouts: first.layouts };
  // the first pass draws each legend in full: its scrollHandler stores the
  // clamped offset (or deletes it when the legend does not scroll), and
  // marginPushersAgain draws from that (legendScrollOffsets)
  const again = pass(first.next, { ...scrollY0, ...legendScrollOffsets(first.layouts) });
  return { size: again.next, legendSize: first.next, layouts: again.layouts };
}

/**
 * The scroll offset each drawn legend keeps after a draw (draw.js: the
 * scrollHandler stores the offset clamped to the new scroll range in
 * fullLayout[legendId]._scrollY; a legend that does not scroll, or a static
 * plot, deletes it, i.e. 0). Legends that are not drawn are absent: Plotly
 * leaves their offset alone. drawLegends reports the same values through
 * `onScroll` when it draws.
 */
export function legendScrollOffsets(layouts: readonly (LegendLayout | null)[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const l of layouts) if (l) out[l.legend._id] = l.scroll ? l.scroll.y : 0;
  return out;
}

// ---------------------------------------------------------------- clicks (legend/handle_click.js)

/** The trace fields the click handlers read (a LegendTrace or a fullData entry works). */
export interface LegendClickTrace {
  /** position in gd.data */
  index: number;
  visible: boolean | 'legendonly';
  showlegend?: boolean;
  /** the trace's legend id (default 'legend') */
  legend?: string;
  legendgroup?: string;
}

/**
 * A group title row as a click target: get_legend_data.js's pseudo trace
 * (getLegendData puts it first in its group; LegendItemLayout.trace on a
 * title row). It is no data trace: `visible` is its group's first-ranked
 * trace's (true with groupclick 'toggleitem').
 */
export interface LegendGroupTitleTarget {
  groupTitle: LegendGroupTitle;
  visible: boolean | 'legendonly';
  showlegend?: boolean;
  legend?: string;
  legendgroup?: string;
}

/**
 * A visibility restyle: Plotly calls `_guiRestyle(gd, { visible }, indices)`
 * (`visible[k]` is the new value for trace `indices[k]`). One case has a
 * value with no index: a group title row without a legendgroup restyles the
 * title's pseudo trace, whose index Plotly's restyle drops (so nothing
 * changes, but plotly_restyle reports `[{ visible: [v] }, []]`).
 */
export interface VisibilityUpdate {
  indices: number[];
  visible: (boolean | 'legendonly' | undefined)[];
}

/**
 * True when a visibility update restyles no trace: a group title row without
 * a legendgroup (`{ visible: [v] }` on []) or a group title action under
 * groupclick / groupdoubleclick 'toggleitem' (the empty update `{}`).
 * Plotly's restyle then still emits plotly_restyle (and adds an undo step),
 * but no trace changes, so it neither replots nor redraws the legend
 * (plot_api.js restyle: no fullReplot flag). The legend keeps its current
 * position, which right after newPlot can differ from a replot's by a pixel
 * (newPlot draws the legend before its autoMargin settles).
 */
export const visibilityChangesNothing = (u: VisibilityUpdate): boolean => u.indices.length === 0;

export interface ItemClickResult extends VisibilityUpdate {
  /**
   * Plotly would also show the notifier "Double-click on legend to isolate one
   * trace", once per page, when config.showTips is on.
   */
  isolateTip: boolean;
}

const isGroupTitleTarget = (t: unknown): t is LegendGroupTitleTarget => isObj(t) && isObj(t.groupTitle);

/**
 * handle_click.js handleItemClick (non-pie traces): the restyle a click on
 * the item of trace `curveNumber` (or on a group title row: pass its pseudo
 * trace) makes. `mode` is the legend's itemclick (numClicks 1) or
 * itemdoubleclick (numClicks 2); groupclick / groupdoubleclick decide whether
 * its legendgroup toggles with it.
 * - 'toggle': true <-> 'legendonly' (the clicked trace, or its whole group:
 *   every trace with that legendgroup, in any legend).
 * - 'toggleothers': isolate the trace (or group) within its legend: the
 *   legend's other traces become 'legendonly'; if it is already isolated,
 *   they all become visible. Traces of other legends never change. Traces not
 *   in the legend (no showlegend, no legendgroup) are set to true.
 * - Group title rows act on their group with 'togglegroup' and do nothing
 *   with 'toggleitem' (an empty restyle).
 * visible:false traces never change.
 */
export function handleItemClick(
  traces: readonly LegendClickTrace[],
  curveNumber: number | LegendGroupTitleTarget,
  mode: 'toggle' | 'toggleothers',
  numClicks: 1 | 2,
  legend: Pick<FullLegend, 'groupclick' | 'groupdoubleclick' | 'itemdoubleclick'>,
): ItemClickResult {
  const out: ItemClickResult = { indices: [], visible: [], isolateTip: mode === 'toggle' && legend.itemdoubleclick === 'toggleothers' };
  const title = isGroupTitleTarget(curveNumber) ? curveNumber : null;
  const pos = title ? -1 : traces.findIndex((t) => t.index === curveNumber);
  if (!title && pos === -1) return out;
  const groupClick = numClicks === 2 ? legend.groupdoubleclick : legend.groupclick;
  const toggleGroup = groupClick === 'togglegroup';
  const fullTrace: Omit<LegendClickTrace, 'index'> = title ?? traces[pos];
  const legendgroup = lgroupOf(fullTrace);
  const thisLegend = legendOf(fullTrace);

  const insertDataUpdate = (traceIndex: number, value: boolean | 'legendonly' | undefined) => {
    let attrIndex = out.indices.indexOf(traceIndex);
    if (attrIndex === -1) {
      out.indices.push(traceIndex);
      attrIndex = out.indices.length - 1;
    }
    out.visible[attrIndex] = value;
  };
  const setVisibility = (t: LegendClickTrace, visibility: boolean | 'legendonly' | undefined) => {
    if (title && !toggleGroup) return;
    insertDataUpdate(t.index, t.visible === false ? false : visibility);
  };

  const hasLegendgroup = !!(legendgroup && legendgroup.length);
  if (mode === 'toggle') {
    let nextVisibility: boolean | 'legendonly' | undefined;
    switch (fullTrace.visible) {
      case true:
        nextVisibility = 'legendonly';
        break;
      case false:
        nextVisibility = false;
        break;
      case 'legendonly':
        nextVisibility = true;
        break;
    }
    if (hasLegendgroup && toggleGroup) {
      for (const item of traces) {
        if (item.visible !== false && lgroupOf(item) === legendgroup) setVisibility(item, nextVisibility);
      }
    } else if (title) {
      // the pseudo trace has no index: Plotly restyles index undefined, which restyle drops
      if (toggleGroup) out.visible.push(nextVisibility);
    } else {
      setVisibility(traces[pos], nextVisibility);
    }
  } else if (mode === 'toggleothers') {
    let isIsolated = true;
    // 'toggleitem' isolates the clicked trace alone, so its group peers hide with the rest
    const isolateGroup = hasLegendgroup && toggleGroup;
    for (let i = 0; i < traces.length; i++) {
      const item = traces[i];
      if (i === pos || item.showlegend !== true) continue;
      const isInGroup = isolateGroup && lgroupOf(item) === legendgroup;
      if (!isInGroup && legendOf(item) === thisLegend && item.visible === true) {
        isIsolated = false;
        break;
      }
    }
    for (let i = 0; i < traces.length; i++) {
      const item = traces[i];
      // false is sticky, and other legends keep their state
      if (item.visible === false || legendOf(item) !== thisLegend) continue;
      switch (fullTrace.visible) {
        case 'legendonly':
          setVisibility(item, true);
          break;
        case true: {
          const otherState = isIsolated ? true : 'legendonly';
          const isClicked = i === pos;
          // traces with a legendgroup count as toggleable
          const notInLegend = item.showlegend !== true && !lgroupOf(item);
          const isInGroup = isClicked || (isolateGroup && lgroupOf(item) === legendgroup);
          setVisibility(item, isInGroup || notInLegend ? true : otherState);
          break;
        }
      }
    }
  }
  return out;
}

/**
 * The full effect of a click train on a legend item (draw.js
 * clickOrDoubleClick), given what the event handlers returned. `curveNumber`
 * is the item's trace index, or a group title row's pseudo trace.
 *
 * Event contract (plotly.js 4.3.1):
 * - Every mouseup of a click train on rect.legendtoggle (rect.legend2toggle,
 *   ... in other legends) emits `plotly_legendclick`; the second click of a
 *   double click (within config.doubleClickDelay, 500ms) emits it again and
 *   then `plotly_legenddoubleclick`. Both get the same object with exactly
 *   these keys: `event` (the mouseup MouseEvent), `node` (the item's
 *   g.traces), `curveNumber` and `expandedIndex` (both trace.index; undefined
 *   on a group title row), `data` (gd.data), `layout` (gd.layout), `frames`
 *   (gd._transitionData._frames), `config` (gd._context), `fullData` and
 *   `fullLayout`; plus `group` for traces with a `_group` and `label` for
 *   pie-like traces. There is no legend id: `node` sits in g.legend /
 *   g.legend2 / ...
 * - Single click: if the plotly_legendclick handler returned false nothing
 *   happens; otherwise, after doubleClickDelay (cancelled by a second click),
 *   handleItemClick runs with legend.itemclick (unless itemclick is false).
 * - Double click: the pending single-click action is cancelled; if neither
 *   the plotly_legenddoubleclick handler nor the (second) plotly_legendclick
 *   handler returned false, handleItemClick runs with legend.itemdoubleclick
 *   (unless it is false).
 * - Only the last registered handler's return value counts
 *   (Events.triggerHandler); the action is a `_guiRestyle` of `visible`, so
 *   `plotly_restyle` follows.
 * - Title clicks (legend.titleclick / titledoubleclick, rect.legendtitletoggle)
 *   emit `plotly_legendtitleclick` (only when titleclick is set) and
 *   `plotly_legendtitledoubleclick` with keys `event`, `legendId` ('legend',
 *   'legend2', ...), `data`, `layout`, `fullData`, `fullLayout`; returning
 *   false cancels the same way.
 * - The click-train clock (gd._legendMouseDownTime) is shared by all legends
 *   of a graph; the pending single click is per legend.
 *
 * Returns null when nothing is restyled.
 */
export function legendItemClick(
  traces: readonly LegendClickTrace[],
  curveNumber: number | LegendGroupTitleTarget,
  numClicks: 1 | 2,
  legend: Pick<FullLegend, 'itemclick' | 'itemdoubleclick' | 'groupclick' | 'groupdoubleclick'>,
  handlers: { click?: unknown; doubleClick?: unknown } = {},
): ItemClickResult | null {
  if (numClicks === 1) {
    if (handlers.click === false || !legend.itemclick) return null;
    return handleItemClick(traces, curveNumber, legend.itemclick, 1, legend);
  }
  if (handlers.doubleClick === false || handlers.click === false || !legend.itemdoubleclick) return null;
  return handleItemClick(traces, curveNumber, legend.itemdoubleclick, 2, legend);
}

/**
 * handle_click.js handleTitleClick for the legend `legendId` (default
 * 'legend'): 'toggle' hides every trace of the legend when any is visible,
 * else shows them all; 'toggleothers' shows the legend's traces and hides
 * the other legends' listed traces (shown in a legend, or with a
 * legendgroup), or shows those too when none of them is visible. Applies to
 * every trace of the legend, shown in it or not; never to visible:false.
 */
export function handleTitleClick(traces: readonly LegendClickTrace[], mode: 'toggle' | 'toggleothers', legendId = 'legend'): VisibilityUpdate {
  const isInLegend = (t: LegendClickTrace) => legendOf(t) === legendId;
  let toggleThisLegend: boolean;
  let toggleOtherLegends: boolean;
  if (mode === 'toggle') {
    toggleThisLegend = !traces.some((t) => isInLegend(t) && t.visible === true);
    toggleOtherLegends = false;
  } else {
    toggleThisLegend = true;
    toggleOtherLegends = !traces.some((t) => !isInLegend(t) && t.visible === true && t.showlegend !== false);
  }
  const out: VisibilityUpdate = { indices: [], visible: [] };
  for (const item of traces) {
    const inThisLegend = isInLegend(item);
    if (!inThisLegend) {
      const notDisplayed = item.showlegend !== true && !item.legendgroup;
      if (mode === 'toggle' || notDisplayed) continue;
    }
    const newVis = (inThisLegend ? toggleThisLegend : toggleOtherLegends) ? true : 'legendonly';
    if (item.visible !== false && item.visible !== newVis) {
      out.indices.push(item.index);
      out.visible.push(newVis);
    }
  }
  return out;
}

// ---------------------------------------------------------------- DOM: text (svg_text_utils.convertToTspans / buildSVGText)

const TAG_STYLES: Record<string, string> = {
  sup: 'font-size:70%',
  sub: 'font-size:70%',
  s: 'text-decoration:line-through',
  u: 'text-decoration:underline',
  b: 'font-weight:bold',
  i: 'font-style:italic',
  a: 'cursor:pointer',
  span: '',
  em: 'font-style:italic;font-weight:bold',
};
const SHIFT_DY: Record<string, string> = { sub: '0.3em', sup: '-0.6em' };
const RESET_DY: Record<string, string> = { sub: '-0.21em', sup: '0.42em' };
const ZERO_WIDTH_SPACE = '​';
const PROTOCOLS = ['http:', 'https:', 'mailto:', '', undefined, ':'];
const STYLEMATCH = /(^|[\s"'])style\s*=\s*("([^"]*);?"|'([^']*);?')/i;
const HREFMATCH = /(^|[\s"'])href\s*=\s*("([^"]*)"|'([^']*)')/i;
const TARGETMATCH = /(^|[\s"'])target\s*=\s*("([^"\s]*)"|'([^'\s]*)')/i;
const COLORMATCH = /(^|;)\s*color:/;
const ENTITY_MATCH = /&(#\d+|#x[\da-fA-F]+|[a-z]+);/g;
const ENTITIES: Record<string, string> = { mu: 'μ', amp: '&', lt: '<', gt: '>', nbsp: ' ', times: '×', plusmn: '±', deg: '°' };

function convertEntities(s: string): string {
  return s.replace(ENTITY_MATCH, (full, inner: string) => {
    let outChar: string | undefined;
    if (inner.charAt(0) === '#') {
      const code = inner.charAt(1) === 'x' ? parseInt(inner.slice(2), 16) : parseInt(inner.slice(1), 10);
      outChar = code > 0x10ffff ? undefined : String.fromCodePoint(code);
    } else outChar = Object.prototype.hasOwnProperty.call(ENTITIES, inner) ? ENTITIES[inner] : undefined;
    return outChar || full;
  });
}

function getQuotedMatch(s: string | undefined, re: RegExp): string | null {
  if (!s) return null;
  const m = s.match(re);
  const r = m && (m[3] || m[4]);
  return r ? convertEntities(r) : null;
}

function sanitizeHref(href: string, doc: Document): string {
  let decoded: string;
  try {
    decoded = encodeURI(decodeURI(href));
  } catch {
    return '';
  }
  const a1 = doc.createElement('a');
  const a2 = doc.createElement('a');
  a1.href = href;
  a2.href = decoded;
  return PROTOCOLS.indexOf(a1.protocol) !== -1 && PROTOCOLS.indexOf(a2.protocol) !== -1 ? decoded : '';
}

interface NodeSpec {
  type?: string;
  node?: Element;
  style?: string;
  href?: string;
  target?: string;
}

/** buildSVGText: Plotly's pseudo-HTML (br, b, i, em, sup, sub, s, u, span, a; entities) as tspans. Returns whether it has a link. */
function buildSVGText(container: SVGTextElement, input: string): boolean {
  const doc = container.ownerDocument;
  const str = input.replace(NEWLINES, ' ');
  let hasLink = false;
  let nodeStack: NodeSpec[] = [];
  let currentNode: Element = container;
  let currentLine = -1;

  const addTextNode = (node: Element, text: string) => node.appendChild(doc.createTextNode(text));

  function enterNode(spec: NodeSpec) {
    const type = spec.type as string;
    const newNode = doc.createElementNS(SVGNS, type === 'a' ? 'a' : 'tspan');
    if (type === 'a' && spec.href) {
      const target = spec.target as string;
      newNode.setAttributeNS(XLINKNS, 'xlink:show', target === '_blank' || target.charAt(0) !== '_' ? 'new' : 'replace');
      newNode.setAttribute('target', target);
      newNode.setAttributeNS(XLINKNS, 'xlink:href', spec.href);
    }
    if (spec.style) newNode.setAttribute('style', spec.style);
    if (type === 'sup' || type === 'sub') {
      addTextNode(currentNode, ZERO_WIDTH_SPACE);
      currentNode.appendChild(newNode);
      const resetter = doc.createElementNS(SVGNS, 'tspan');
      addTextNode(resetter, ZERO_WIDTH_SPACE);
      resetter.setAttribute('dy', RESET_DY[type]);
      newNode.setAttribute('dy', SHIFT_DY[type]);
      currentNode.appendChild(newNode);
      currentNode.appendChild(resetter);
    } else {
      currentNode.appendChild(newNode);
    }
    currentNode = spec.node = newNode;
    nodeStack.push(spec);
  }

  function newLine() {
    currentLine++;
    const lineNode = doc.createElementNS(SVGNS, 'tspan');
    lineNode.setAttribute('class', 'line');
    lineNode.setAttribute('dy', currentLine * LINE_SPACING + 'em');
    container.appendChild(lineNode);
    currentNode = lineNode;
    const old = nodeStack;
    nodeStack = [{ node: lineNode }];
    for (let i = 1; i < old.length; i++) enterNode(old[i]);
  }

  function exitNode() {
    if (nodeStack.length === 1) return;
    nodeStack.pop();
    currentNode = nodeStack[nodeStack.length - 1].node as Element;
  }

  if (BR_TAG.test(str)) newLine();
  else nodeStack = [{ node: container }];

  for (const part of str.split(SPLIT_TAGS)) {
    const match = part.match(ONE_TAG);
    const tagType = match && match[2].toLowerCase();
    const tagStyle = tagType !== null && Object.prototype.hasOwnProperty.call(TAG_STYLES, tagType) ? TAG_STYLES[tagType] : undefined;
    if (tagType === 'br') newLine();
    else if (tagStyle === undefined) addTextNode(currentNode, convertEntities(part));
    else if (match![1]) exitNode();
    else {
      const extra = match![4];
      const spec: NodeSpec = { type: tagType as string };
      let css = getQuotedMatch(extra, STYLEMATCH);
      if (css) {
        css = css.replace(COLORMATCH, '$1 fill:');
        if (tagStyle) css += ';' + tagStyle;
      } else if (tagStyle) css = tagStyle;
      if (css) spec.style = css;
      if (tagType === 'a') {
        hasLink = true;
        const href = getQuotedMatch(extra, HREFMATCH);
        if (href) {
          const safe = sanitizeHref(href, doc);
          if (safe) {
            spec.href = safe;
            spec.target = getQuotedMatch(extra, TARGETMATCH) || '_blank';
          }
        }
      }
      enterNode(spec);
    }
  }
  return hasLink;
}

/** svgTextUtils.positionText: x/y on the text and its tspan.line children. */
function positionText(t: SVGTextElement, x: number, y: number) {
  t.setAttribute('x', String(x));
  t.setAttribute('y', String(y));
  for (const line of Array.from(t.querySelectorAll('tspan.line'))) {
    line.setAttribute('x', String(x));
    line.setAttribute('y', String(y));
  }
}

function applyCss(e: Element, css: string | Css) {
  const style = (e as SVGElement).style;
  if (typeof css !== 'string') {
    for (const [k, v] of css.props) style.setProperty(k, v);
    return;
  }
  for (const decl of css.split(/;\s*/)) {
    const i = decl.indexOf(':');
    if (i > 0) style.setProperty(decl.slice(0, i).trim(), decl.slice(i + 1).trim());
  }
}

/** convertToTspans for plain (non-MathJax) text: data attributes, tspans, `white-space: pre`. */
function setLegendText(t: SVGTextElement, str: string, font: LegendFont) {
  t.setAttribute('data-unformatted', str);
  t.setAttribute('data-math', 'N');
  applyCss(t, fontCss(font));
  t.textContent = '';
  if (buildSVGText(t, str)) t.style.setProperty('pointer-events', 'all');
}

function el<K extends keyof SVGElementTagNameMap>(doc: Document, tag: K, attrs: Record<string, string | number> = {}, parent?: Element): SVGElementTagNameMap[K] {
  const e = doc.createElementNS(SVGNS, tag) as SVGElementTagNameMap[K];
  for (const k in attrs) e.setAttribute(k, String(attrs[k]));
  if (parent) parent.appendChild(e);
  return e;
}

function setRect(e: Element, r: LegendRect) {
  e.setAttribute('x', String(r.x));
  e.setAttribute('y', String(r.y));
  e.setAttribute('width', String(r.width));
  e.setAttribute('height', String(r.height));
}

/**
 * A Drawing.bBox-style measure for the browser: the width of the text element
 * Plotly would build (same font styles, tspans for `<br>` and tags), laid out
 * in an off-screen tester svg. Results are cached per measurer; make a new one
 * after web fonts finish loading.
 */
export function createLegendMeasurer(doc: Document = document): LegendMeasure {
  const cache = new Map<string, number>();
  let tester: SVGSVGElement | null = null;
  return (text, font) => {
    const css = fontCss(font);
    const key = text + '\u0000' + css.toString();
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    if (!tester || !tester.isConnected) {
      tester = el(doc, 'svg', { class: 'hp-legend-tester', 'aria-hidden': 'true' });
      applyCss(tester, 'position: absolute; left: -10000px; top: -10000px; width: 9000px; height: 9000px; z-index: 1; pointer-events: none;');
      doc.body.appendChild(tester);
    }
    const t = el(doc, 'text', { class: 'legendtext', 'text-anchor': 'start' }, tester);
    setLegendText(t, text, font);
    positionText(t, 0, 0);
    const w = t.getBoundingClientRect().width;
    t.remove();
    cache.set(key, w);
    return w;
  };
}

// ---------------------------------------------------------------- DOM: drawing (legend/draw.js, style.js)

export interface LegendItemEvent {
  /** the mouseup event */
  event: MouseEvent;
  /** the item's g.traces */
  node: SVGGElement;
  /** trace.index; undefined on a group title row (Plotly's pseudo trace has no index) */
  curveNumber: number | undefined;
  expandedIndex: number | undefined;
}

export interface LegendTitleEvent {
  event: MouseEvent;
  /** 'legend', 'legend2', ... */
  legendId: string;
}

export interface LegendDrawOptions {
  /** fullLayout._uid: the clip id is legend id + uid, gradient ids 'g' + uid + '-legendfill-' + trace.uid */
  uid?: string;
  /** Plotly's fullLayout._topdefs (the top svg's defs) for the clipPath; default: the parent svg's defs */
  topdefs?: Element;
  /** Plotly's fullLayout._defs (the main svg's defs) for gradients (in its g.gradients); default: `topdefs` */
  defs?: Element;
  /** config._baseUrl (pages with a <base> tag): url('base#id') references */
  baseUrl?: string;
  /** config.staticPlot: no cursor, click targets or scrolling */
  staticPlot?: boolean;
  /** config.doubleClickDelay (default 500) */
  doubleClickDelay?: number;
  /** config.showTips: allow the one-time "isolate" notifier */
  showTips?: boolean;
  /**
   * Click-train state shared by every redraw of one graph's legends: Plotly's
   * gd._legendMouseDownTime and each legend's _clickTimeout. Pass the same
   * object on each redraw so a double click and a pending single click
   * survive a redraw between clicks (e.g. streaming updates);
   * `{ mouseDownTime: 0 }` to start.
   */
  clickState?: LegendClickState;
  /** gd._dragged || gd._editing: ignore clicks */
  isBusy?: () => boolean;
  /** false once the plot is gone (deferred single clicks are dropped) */
  isAlive?: () => boolean;
  /** the traces at click time (gd._fullData); default: the layout's */
  getTraces?: () => readonly LegendClickTrace[];
  /** emit plotly_legendclick and return the last handler's value */
  onLegendClick?: (e: LegendItemEvent) => unknown;
  /** emit plotly_legenddoubleclick and return the last handler's value */
  onLegendDoubleClick?: (e: LegendItemEvent) => unknown;
  onTitleClick?: (e: LegendTitleEvent) => unknown;
  onTitleDoubleClick?: (e: LegendTitleEvent) => unknown;
  /**
   * apply a visibility change (Plotly: _guiRestyle(gd, { visible }, indices)).
   * With visibilityChangesNothing(update) only emit plotly_restyle: no replot.
   */
  onVisibility?: (update: VisibilityUpdate) => void;
  /** Lib.notifier */
  onNotify?: (message: string) => void;
  /** keep the offset for the next draw (Plotly's fullLayout[legendId]._scrollY) */
  onScroll?: (scrollY: number, legendId: string) => void;
}

/** A legend's pending single clicks (Plotly's legend._clickTimeout / _titleClickTimeout). */
export interface LegendClickTimeouts {
  clickTimeout?: ReturnType<typeof setTimeout>;
  titleClickTimeout?: ReturnType<typeof setTimeout>;
}

export interface LegendClickState extends LegendClickTimeouts {
  /** time of the first mousedown of the current click train (0: none), shared by the graph's legends */
  mouseDownTime: number;
  /** the pending clicks of legend2, legend3, ... (layout.legend's are the fields above) */
  others?: Record<string, LegendClickTimeouts>;
}

export interface LegendHandle {
  group: SVGGElement;
  layout: LegendLayout;
  /** current scroll offset */
  readonly scrollY: number;
  /**
   * Remove the legend, its clipPath, gradients and listeners. A pending
   * single click is cancelled unless `clickState` is shared (then `isAlive`
   * decides, as gd._fullLayout does in Plotly).
   */
  destroy(): void;
}

let showIsolateTip = true;
let uidCounter = 0;
const svgUids = new WeakMap<Element, string>();

function ownerSvg(e: Element): Element {
  return (e as SVGElement).ownerSVGElement ?? e;
}
function autoUid(parent: Element): string {
  const svg = ownerSvg(parent);
  let uid = svgUids.get(svg);
  if (!uid) svgUids.set(svg, (uid = 'hp' + ++uidCounter));
  return uid;
}
function ensureDefs(parent: Element): Element {
  const svg = ownerSvg(parent);
  let defs = Array.from(svg.children).find((c) => c.tagName.toLowerCase() === 'defs');
  if (!defs) {
    defs = el(parent.ownerDocument, 'defs');
    svg.insertBefore(defs, svg.firstChild);
  }
  return defs;
}
function childById(p: Element, id: string): Element | null {
  return Array.from(p.children).find((c) => c.id === id) ?? null;
}
function fullUrl(id: string, baseUrl?: string) {
  return baseUrl ? "url('" + baseUrl + '#' + id + "')" : 'url(#' + id + ')';
}
function timeoutsOf(state: LegendClickState, legendId: string): LegendClickTimeouts {
  if (legendId === 'legend') return state;
  const others = (state.others ??= {});
  return (others[legendId] ??= {});
}

type RemoveOptions = Pick<LegendDrawOptions, 'uid' | 'topdefs' | 'defs'>;

function removeGradients(parent: Element, uid: string, topdefs: Element, defs: Element | undefined) {
  const gradients = findGradients(defs ?? topdefs);
  if (gradients) for (const c of Array.from(gradients.children)) if (c.id.startsWith('g' + uid + '-legendfill-')) c.remove();
}

/**
 * Remove a legend (g.legend in `parent`, or g.legend2 ... with `id`), its
 * clipPath and the swatch gradients, as Plotly does when no legend is shown.
 */
export function removeLegend(parent: Element, opts: RemoveOptions & { id?: string } = {}): void {
  const id = opts.id ?? 'legend';
  const stack = legendStacks.get(parent);
  if (stack) legendStacks.set(parent, stack.filter((s) => s !== id));
  for (const c of Array.from(parent.children)) if (c.tagName.toLowerCase() === 'g' && c.classList.contains(id)) c.remove();
  const uid = opts.uid ?? autoUid(parent);
  const topdefs = opts.topdefs ?? ensureDefs(parent);
  childById(topdefs, id + uid)?.remove();
  removeGradients(parent, uid, topdefs, opts.defs);
}

/** Remove every legend (g.legend, g.legend2, ...) in `parent`, their clipPaths and the swatch gradients. */
export function removeLegends(parent: Element, opts: RemoveOptions = {}): void {
  legendStacks.delete(parent);
  const uid = opts.uid ?? autoUid(parent);
  const topdefs = opts.topdefs ?? ensureDefs(parent);
  for (const c of Array.from(parent.children)) {
    const cls = (c.getAttribute('class') || '').split(' ')[0];
    if (c.tagName.toLowerCase() === 'g' && LEGEND_PATTERN.test(cls)) {
      c.remove();
      childById(topdefs, cls + uid)?.remove();
    }
  }
  for (const c of Array.from(topdefs.children)) {
    if (c.tagName.toLowerCase() === 'clippath' && c.id.endsWith(uid) && LEGEND_PATTERN.test(c.id.slice(0, c.id.length - uid.length))) c.remove();
  }
  removeGradients(parent, uid, topdefs, opts.defs);
}

function findGradients(defs: Element): Element | null {
  return Array.from(defs.children).find((c) => c.tagName.toLowerCase() === 'g' && c.classList.contains('gradients')) ?? null;
}

/**
 * Draw (or redraw) one legend into `parent` (Plotly's infolayer, which lives
 * in the top svg, above the drag layer) from a layout made by
 * computeLegendLayout / legendAutoMargin. A null layout removes it. For
 * several legends use drawLegends (this one removes all swatch gradients).
 *
 * Plotly redraws the legend on every plot call (restyle, relayout, react):
 * call `destroy()` on the previous handle (or just draw again: the old DOM
 * goes, its listeners with it) with a fresh layout, passing the same
 * `clickState`, the previous `scrollY` (LegendLayoutOptions.scrollY) and
 * `getTraces` returning the current traces.
 */
export function drawLegend(parent: Element, layout: LegendLayout | null, opts: LegendDrawOptions = {}): LegendHandle | null {
  removeLegend(parent, { uid: opts.uid, topdefs: opts.topdefs, defs: opts.defs, id: layout ? layout.legend._id : 'legend' });
  if (!layout) return null;
  return drawOneLegend(parent, layout, opts, true);
}

/** The legend ids drawn in each parent, bottom to top (drawLegends / removeLegends keep it). */
const legendStacks = new WeakMap<Element, string[]>();

/**
 * The stacking order of the legends after a draw: draw.js removes the legends
 * that are not drawn any more and Lib.ensureSingle keeps each remaining g in
 * place, so a legend that was already drawn keeps its slot and a new one is
 * appended on top (in fullLayout._legends order). `previous` is the order
 * before the draw (bottom to top), `drawn` the ids drawn now in _legends order.
 */
export function legendStackOrder(previous: readonly string[], drawn: readonly string[]): string[] {
  const now = new Set(drawn);
  const kept = previous.filter((id) => now.has(id));
  const had = new Set(kept);
  return kept.concat(drawn.filter((id) => !had.has(id)));
}

/**
 * Draw (or redraw) every legend of a plot call (draw.js draw: one g per
 * legend id), after removing the legends drawn before. Null layouts are
 * skipped. Stacking follows Plotly (legendStackOrder): a legend already drawn
 * in `parent` keeps its place, a new one goes on top, so a freshly created
 * parent (newPlot) stacks them in fullLayout._legends order. Handles come back
 * in `layouts` order; each removes only its own legend.
 */
export function drawLegends(parent: Element, layouts: readonly (LegendLayout | null)[], opts: LegendDrawOptions = {}): LegendHandle[] {
  const previous = legendStacks.get(parent) ?? [];
  removeLegends(parent, opts);
  const drawn = layouts.filter((l): l is LegendLayout => !!l);
  const order = legendStackOrder(
    previous,
    drawn.map((l) => l.legend._id),
  );
  const byId = new Map<string, LegendHandle>();
  for (const id of order) {
    const layout = drawn.find((l) => l.legend._id === id)!;
    byId.set(id, drawOneLegend(parent, layout, opts, false));
  }
  legendStacks.set(parent, order);
  return drawn.map((l) => byId.get(l.legend._id)!);
}

function drawOneLegend(parent: Element, layout: LegendLayout, opts: LegendDrawOptions, removesAll: boolean): LegendHandle {
  const doc = parent.ownerDocument;
  const legend = layout.legend;
  const legendId = legend._id;
  const bw = legend.borderwidth;
  const uid = opts.uid ?? autoUid(parent);
  const clipId = legendId + uid;
  const topdefs = opts.topdefs ?? ensureDefs(parent);
  const defs = opts.defs ?? topdefs;
  const staticPlot = !!opts.staticPlot;
  const delay = opts.doubleClickDelay ?? DOUBLE_CLICK_DELAY;
  const sharedClickState = !!opts.clickState;
  const clickState: LegendClickState = opts.clickState ?? { mouseDownTime: 0 };
  const timeouts = timeoutsOf(clickState, legendId);
  const cleanups: (() => void)[] = [];
  const listen = (target: EventTarget, type: string, fn: (e: any) => void, o?: AddEventListenerOptions) => {
    target.addEventListener(type, fn, o);
    cleanups.push(() => target.removeEventListener(type, fn, o));
  };

  const g = el(doc, 'g', { class: legendId, 'pointer-events': 'all' }, parent);
  const clipPath = el(doc, 'clipPath', { id: clipId }, topdefs);
  const clipRect = el(doc, 'rect', {}, clipPath);

  const bg = el(doc, 'rect', { class: 'bg', 'shape-rendering': 'crispEdges' }, g);
  applyCss(bg, new Css().stroke(legend.bordercolor).fill(legend.bgcolor).set('stroke-width', bw + 'px'));

  const scrollBox = el(doc, 'g', { class: 'scrollbox' }, g);

  let titleEl: SVGTextElement | null = null;
  let titleToggle: SVGRectElement | null = null;
  if (layout.title) {
    const t = layout.title;
    titleEl = el(doc, 'text', { class: legendId + 'titletext', 'text-anchor': 'start' }, scrollBox);
    setLegendText(titleEl, t.text, t.font);
    positionText(titleEl, t.x, t.y);
    titleEl.style.setProperty('opacity', String(t.opacity));
    if (t.toggle) {
      titleToggle = el(doc, 'rect', { class: legendId + 'titletoggle' }, scrollBox);
      if (!staticPlot) {
        titleToggle.style.setProperty('cursor', 'pointer');
        titleToggle.setAttribute('pointer-events', 'all');
      }
      applyCss(titleToggle, new Css().fill('rgba(0,0,0,0)'));
      setRect(titleToggle, t.toggle);
    }
  }

  const scrollBar = el(doc, 'rect', { class: 'scrollbar', rx: 20, ry: 3, width: 0, height: 0 }, g);
  applyCss(scrollBar, new Css().fill(SCROLLBAR_COLOR));

  // gradients (Drawing.gradient): defs > g.gradients
  let gradients: Element | null = null;
  const madeGradients: Element[] = [];
  const gradientUrl = (spec: LegendGradient): string => {
    if (!gradients) {
      gradients = findGradients(defs) ?? el(doc, 'g', { class: 'gradients' }, defs);
    }
    const fullID = 'g' + uid + '-' + spec.id;
    childById(gradients, fullID)?.remove();
    const lg = el(doc, 'linearGradient', { x1: spec.x1, y1: spec.y1, x2: spec.x2, y2: spec.y2, gradientUnits: 'objectBoundingBox', id: fullID }, gradients);
    for (const s of spec.stops) el(doc, 'stop', { offset: s.offset, 'stop-color': s.color, 'stop-opacity': s.opacity }, lg);
    madeGradients.push(lg);
    return fullUrl(fullID, opts.baseUrl);
  };

  const groupEls = layout.groupTransforms.map((tr) => {
    const ge = el(doc, 'g', { class: 'groups' }, scrollBox);
    if (tr !== null) ge.setAttribute('transform', tr);
    return ge;
  });

  const itemEls: { item: LegendItemLayout; g: SVGGElement; toggle: SVGRectElement | null }[] = [];
  for (const item of layout.items) {
    const tg = el(doc, 'g', { class: 'traces', transform: item.transform }, groupEls[item.group]);
    tg.style.setProperty('opacity', String(item.opacity));
    const text = el(doc, 'text', { class: legendId + 'text', 'text-anchor': 'start' }, tg);
    setLegendText(text, item.text, item.font);
    positionText(text, item.textX, item.textY);

    const st = item.style;
    const layers = el(doc, 'g', { class: 'layers' }, tg);
    if (st.layersOpacity !== undefined && st.layersOpacity !== null) layers.style.setProperty('opacity', String(st.layersOpacity));
    if (st.layersTransform !== null) layers.setAttribute('transform', st.layersTransform);
    const fillG = el(doc, 'g', { class: 'legendfill' }, layers);
    const linesG = el(doc, 'g', { class: 'legendlines' }, layers);
    const symbolsG = el(doc, 'g', { class: 'legendsymbols' }, layers);
    const pointsG = el(doc, 'g', { class: 'legendpoints' }, symbolsG);
    if (st.subTransform !== null) for (const sg of [fillG, linesG, symbolsG]) sg.setAttribute('transform', st.subTransform);
    const drawPath = (spec: LegendPathSpec, into: Element) => {
      const p = el(doc, 'path', { class: spec.cls }, into);
      if (spec.transform !== undefined) p.setAttribute('transform', spec.transform);
      p.setAttribute('d', spec.d);
      applyCss(p, spec.style);
      if (spec.gradient) {
        p.style.setProperty('fill', gradientUrl(spec.gradient));
        p.style.removeProperty('fill-opacity');
        p.classList.add('gradient_filled');
      }
    };
    if (st.fill) drawPath(st.fill, fillG);
    if (st.line) drawPath(st.line, linesG);
    for (const spec of st.points) drawPath(spec, pointsG);

    // setupTraceToggle (group title rows get none with groupclick 'toggleitem')
    let toggle: SVGRectElement | null = null;
    if (!item.noToggle) {
      toggle = el(doc, 'rect', { class: legendId + 'toggle' }, tg);
      if (!staticPlot) {
        toggle.style.setProperty('cursor', 'pointer');
        toggle.setAttribute('pointer-events', 'all');
      }
      applyCss(toggle, new Css().fill('rgba(0,0,0,0)'));
      setRect(toggle, item.toggle);
    }
    itemEls.push({ item, g: tg, toggle });
  }

  g.setAttribute('transform', layout.transform);
  setRect(bg, layout.bg);
  scrollBox.setAttribute('transform', layout.scrollboxTransform);
  setRect(clipRect, layout.clip);
  scrollBox.setAttribute('clip-path', fullUrl(clipId, opts.baseUrl));
  setRect(scrollBar, layout.scrollbar);

  let scrollY = layout.scroll ? layout.scroll.y : 0;
  // draw.js stores the clamped offset at draw time (scrollHandler), or deletes
  // it when the legend no longer scrolls: report it so the next draw starts there
  opts.onScroll?.(scrollY, legendId);
  const alive = () => !opts.isAlive || opts.isAlive();

  // scrolling
  const scroll = layout.scroll;
  if (scroll && !staticPlot) {
    const scrollHandler = (y: number) => {
      scrollY = y;
      scroll.y = y;
      const s = legendScrollTo({ width: layout.width, legend, scroll }, y);
      scrollBox.setAttribute('transform', s.scrollboxTransform);
      setRect(scrollBar, s.scrollbar);
      clipRect.setAttribute('y', String(s.clipY));
      opts.onScroll?.(y, legendId);
    };
    listen(
      g,
      'wheel',
      (e: WheelEvent) => {
        const y = legendWheelScroll(scroll, e.deltaY);
        scrollHandler(y);
        if (y !== 0 && y !== scroll.max) e.preventDefault();
      },
      { passive: false },
    );
    // d3.behavior.drag on the scrollbar (mouse or touch; the box follows the
    // bar) and on the scrollbox (touch only; the box follows the finger).
    // Like d3 it suppresses text selection / native drags while dragging and
    // page scrolling during a touch drag.
    const view = doc.defaultView ?? window;
    const prevent = (ev: Event) => ev.preventDefault();
    const passive = { passive: false };
    const drag = (e: MouseEvent | TouchEvent, barDrag: boolean) => {
      const touch = e.type === 'touchstart';
      const clientY = (ev: MouseEvent | TouchEvent) => (touch ? (ev as TouchEvent).changedTouches[0].clientY : (ev as MouseEvent).clientY);
      const eventY0 = clientY(e);
      const scrollBoxY0 = scrollY;
      const move = (ev: MouseEvent | TouchEvent) => {
        if (!touch && ((ev as MouseEvent).buttons === 2 || ev.ctrlKey)) return;
        const eventY1 = clientY(ev);
        const dy = barDrag ? eventY1 - eventY0 : eventY0 - eventY1;
        scrollHandler(constrain(dy / scroll.ratio + scrollBoxY0, 0, scroll.max));
      };
      const [moveType, endType] = touch ? ['touchmove', 'touchend'] : ['mousemove', 'mouseup'];
      const end = () => {
        view.removeEventListener(moveType, move as EventListener);
        view.removeEventListener(endType, end);
        view.removeEventListener('touchcancel', end);
        view.removeEventListener('touchmove', prevent);
        view.removeEventListener('selectstart', prevent);
        view.removeEventListener('dragstart', prevent);
      };
      view.addEventListener(moveType, move as EventListener, passive);
      view.addEventListener(endType, end);
      if (touch) view.addEventListener('touchcancel', end);
      view.addEventListener('touchmove', prevent, passive);
      view.addEventListener('selectstart', prevent);
      view.addEventListener('dragstart', prevent);
      cleanups.push(end);
    };
    listen(scrollBar, 'mousedown', (e: MouseEvent) => drag(e, true));
    listen(scrollBar, 'touchstart', (e: TouchEvent) => drag(e, true), passive);
    listen(scrollBox, 'touchstart', (e: TouchEvent) => drag(e, false), passive);
  }

  // item clicks (setupTraceToggle / clickOrDoubleClick / handleItemClick)
  const runItemClick = (item: LegendItemLayout, mode: 'toggle' | 'toggleothers', numClicks: 1 | 2) => {
    if (opts.isBusy?.()) return;
    const traces = opts.getTraces ? opts.getTraces() : layout.traces;
    const target = isGroupTitleTarget(item.trace) ? item.trace : item.trace.index;
    const res = handleItemClick(traces, target, mode, numClicks, legend);
    if (res.isolateTip && showIsolateTip && opts.showTips) {
      opts.onNotify?.(ISOLATE_TIP);
      showIsolateTip = false;
    }
    opts.onVisibility?.({ indices: res.indices, visible: res.visible });
  };
  const trainHandlers = (target: Element, onUp: (numClicks: number, e: MouseEvent) => void) => {
    let numClicks = 1;
    listen(target, 'mousedown', () => {
      const t = Date.now();
      if (t - clickState.mouseDownTime < delay) numClicks += 1;
      else {
        numClicks = 1;
        clickState.mouseDownTime = t;
      }
    });
    listen(target, 'mouseup', (e: MouseEvent) => {
      if (opts.isBusy?.()) return;
      if (Date.now() - clickState.mouseDownTime > delay) numClicks = Math.max(numClicks - 1, 1);
      onUp(numClicks, e);
    });
  };
  if (!staticPlot) {
    for (const { item, g: tg, toggle } of itemEls) {
      if (!toggle) continue;
      const curveNumber = item.groupTitle ? undefined : item.trace.index;
      trainHandlers(toggle, (numClicks, e) => {
        const payload: LegendItemEvent = { event: e, node: tg, curveNumber, expandedIndex: curveNumber };
        const clickVal = opts.onLegendClick?.(payload);
        if (numClicks === 1) {
          if (clickVal === false) return;
          timeouts.clickTimeout = setTimeout(() => {
            if (!alive()) return;
            if (legend.itemclick) runItemClick(item, legend.itemclick, 1);
          }, delay);
        } else if (numClicks === 2) {
          if (timeouts.clickTimeout) clearTimeout(timeouts.clickTimeout);
          clickState.mouseDownTime = 0;
          const dblClickVal = opts.onLegendDoubleClick?.(payload);
          if (dblClickVal !== false && clickVal !== false && legend.itemdoubleclick) runItemClick(item, legend.itemdoubleclick, 2);
        }
      });
    }
    if (titleToggle) {
      const runTitle = (mode: 'toggle' | 'toggleothers') => {
        const res = handleTitleClick(opts.getTraces ? opts.getTraces() : layout.traces, mode, legendId);
        if (res.indices.length) opts.onVisibility?.(res);
      };
      trainHandlers(titleToggle, (numClicks, e) => {
        const payload: LegendTitleEvent = { event: e, legendId };
        if (numClicks === 1 && legend.titleclick) {
          if (opts.onTitleClick?.(payload) === false) return;
          const mode = legend.titleclick;
          timeouts.titleClickTimeout = setTimeout(() => {
            if (alive()) runTitle(mode);
          }, delay);
        } else if (numClicks === 2) {
          if (timeouts.titleClickTimeout) clearTimeout(timeouts.titleClickTimeout);
          clickState.mouseDownTime = 0;
          const dbl = opts.onTitleDoubleClick?.(payload);
          if (dbl !== false && legend.titledoubleclick) runTitle(legend.titledoubleclick);
        }
      });
    }
  }

  return {
    group: g,
    layout,
    get scrollY() {
      return scrollY;
    },
    destroy() {
      // a pending single click outlives a redraw when the click state is shared (isAlive guards it)
      if (!sharedClickState) {
        if (timeouts.clickTimeout) clearTimeout(timeouts.clickTimeout);
        if (timeouts.titleClickTimeout) clearTimeout(timeouts.titleClickTimeout);
      }
      for (const c of cleanups) c();
      if (removesAll) {
        if (g.parentNode) removeLegend(parent, { uid, topdefs, defs, id: legendId });
      } else {
        g.remove();
        for (const lg of madeGradients) lg.remove();
      }
      clipPath.remove();
    },
  };
}

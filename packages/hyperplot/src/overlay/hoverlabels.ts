/**
 * Hover labels for every hover mode: the per-point labels (any number of
 * them), the common axis label of hovermode 'x' / 'y', the overlap avoidance
 * between labels, and the unified hover box of 'x unified' / 'y unified'
 * (Plotly draws it with the legend component in hover mode).
 *
 * Ported from plotly.js v4.3.1: src/components/fx/hover.js (createHoverText,
 * getHoverLabelText, hoverAvoidOverlaps, getHoverLabelOffsets, getTextShiftX,
 * alignHoverText, cleanPoint's hoverinfo filter, the unified branch of
 * createHoverText, createSpikelines), src/components/fx/constants.js,
 * src/components/drawing (dashStyle), src/components/legend
 * (draw.js and get_legend_data.js with `_inHover`, style.js stylePoints'
 * `_distinct` colours) and the Drawing.font / Color.fill inline styles.
 * plotly.js is Copyright (c) Plotly, Inc. and released under the MIT license.
 *
 * Two layers:
 *  - pure functions (no DOM) that take the text boxes Plotly measures with
 *    getBoundingClientRect (relative to the paper) and return every attribute
 *    Plotly sets: prepareHoverLabels -> layoutHoverLabels for the labels and
 *    the common label, unifiedHoverEntries -> unifiedHoverLegend ->
 *    positionUnifiedHover for the unified box. Tests drive these with the
 *    boxes recorded from real Plotly renders.
 *  - drawHoverLabels: builds Plotly's DOM (g.axistext, g.hovertext > rect,
 *    text.name, path, text.nums; g.legend in the hover layer), measures the
 *    text like Plotly (client rects relative to the outer svg, the text at
 *    the origin) and applies the pure layout. One label in 'closest' mode
 *    gives the same label as Overlay.hover.
 *
 * Not ported: MathJax labels, multicategory common labels, layout scaling
 * (_invScaleX / _invScaleY taken as 1), CSS-transformed graph divs
 * (_invTransform), pie / bar / box / candlestick legend swatches in the
 * unified box, hoverlabel.split, unifiedhovertitle templates (pass the
 * rendered title), across-spike spans over several subplots or free axes.
 *
 * Plotly quirk kept on purpose: from the second unified hover after a
 * supplyDefaults, legend group titles take the group title font of the last
 * trace whose title was drawn (UnifiedGroupTitleState).
 */
import {
  HOVERARROWSIZE,
  HOVERFONT,
  HOVERFONTSIZE,
  HOVERTEXTPAD,
  YANGLE,
  isUnifiedHover,
  type FullHoverLabel,
  type HoverFont,
  type HoverMode,
  type HoverSort,
} from '../layout/hovermode';
import { NAME_ALLOWED_TAGS } from '../layout/hovertemplate';
import { combine, contrast, DEFAULT_LINE_RGBA, parseColor, toCss } from '../util/color';
import { convertToTspans, plainText, positionText } from './styledtext';
import {
  computeLegendLayout,
  getLegendData,
  legendTextStyle,
  supplyLegendsDefaults,
  type FullLegend,
  type LegendFont,
  type LegendLayout,
  type LegendMeasure,
  type LegendPathSpec,
  type LegendTrace,
} from './legend';

const SVGNS = 'http://www.w3.org/2000/svg';
const YA_RADIANS = (Math.PI * YANGLE) / 180;
/** expansion of projected height */
const YFACTOR = 1 / Math.sin(YA_RADIANS);
/** to make the appropriate post-rotation x offset, you need both x and y offsets */
const YSHIFTX = Math.cos(YA_RADIANS);
const YSHIFTY = Math.sin(YA_RADIANS);

type Obj = Record<string, any>;

// ---------------------------------------------------------------- inputs

/** The axis fields the labels read (one subplot). */
export interface HoverLabelAxis {
  /** 'x' / 'y' */
  _id: string;
  _offset: number;
  _length: number;
  /** 'bottom' | 'top' (x), 'left' | 'right' (y) */
  side: string;
  /** the axis range (linearised): only its direction is read */
  range: readonly number[];
  /** where the axis line is drawn (px from the paper's top / left) */
  _mainLinePosition: number;
}

/** The template step of getHoverLabelText: `commonLabel` is t0 (the common label's text), for %{xother}. */
export type HoverTemplateFn = (commonLabel: string | undefined) => { text: string; name: string } | null;

/**
 * A hover point as cleanPoint leaves it (fx/hover.js), with the labels
 * already formatted and filtered by hoverinfo (see applyHoverinfo).
 */
export interface HoverLabelPoint {
  /** trace index */
  trace: number;
  /** trace type (only 'choropleth' / 'scattercarpet' change the text rules; kept for callers) */
  type?: string;
  /** point number ([row, col] for heatmaps) */
  index?: unknown;
  /** px relative to the axes, clamped to the plot area (cleanHoverGeometry) */
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  /** cleanPoint's posref (paper px) */
  posref: number;
  distance: number;
  xLabel?: string;
  yLabel?: string;
  zLabel?: string;
  /** linearised label values: the unified box sorts by them (hoversort) */
  xLabelVal?: number;
  yLabelVal?: number;
  /** trace text / hovertext for this point (not shown when an array) */
  text?: unknown;
  extraText?: string;
  /** trace name (meta templates applied); shortened to nameLength */
  name?: string;
  nameOverride?: string;
  nameLength?: number;
  /** the point's hoverinfo flaglist ('all', 'x+y', 'none', ...) */
  hoverinfo?: string;
  /** set on hovertemplate points: renders the template (Plotly's hovertemplateString + <extra>) */
  hovertemplate?: HoverTemplateFn | null;
  /** hover colour (get_trace_color) */
  color?: string;
  /** hoverlabel.bgcolor / bordercolor / font of the trace */
  bgcolor?: string;
  borderColor?: string;
  fontFamily?: string;
  fontSize?: number;
  fontColor?: string;
  fontWeight?: number | string;
  fontStyle?: string;
  fontVariant?: string;
  /** hoverlabel.align */
  textAlign?: 'left' | 'right' | 'auto';
  /** a trace's preferred side ('left' / 'right'; 'top' when rotated) */
  idealAlign?: 'left' | 'right' | 'top';
  /** trace.hoverlabel.showarrow (default true) */
  showarrow?: boolean;
  /** bar-like / box-violin traces ('last'): the unified box avoids covering them */
  rangeOrder?: 'period' | 'last';
  /** the trace as the legend sees it: the unified box's swatch */
  legend?: LegendTrace;
}

/** cleanPoint's hoverinfo filter: drop the parts the flaglist leaves out. */
export function applyHoverinfo<P extends HoverLabelPoint>(p: P, hoverinfo: string | undefined = p.hoverinfo): P {
  if (hoverinfo && hoverinfo !== 'all') {
    const parts = hoverinfo.split('+');
    if (parts.indexOf('x') === -1) p.xLabel = undefined;
    if (parts.indexOf('y') === -1) p.yLabel = undefined;
    if (parts.indexOf('z') === -1) p.zLabel = undefined;
    if (parts.indexOf('text') === -1) p.text = undefined;
    if (parts.indexOf('name') === -1) p.name = undefined;
  }
  return p;
}

/** A text box as getHoverTextBBox returns it, relative to the paper (outer svg) origin. */
export interface TextBox {
  width: number;
  height: number;
  /** client top minus the paper's client top */
  top: number;
  /** client bottom minus the paper's client top (default top + height) */
  bottom?: number;
}

// ---------------------------------------------------------------- getHoverLabelText

/** getHoverLabelText's plainText: the name tags hover labels keep. */
function nameText(s: string | undefined, len: number | undefined): string {
  return plainText(s || '', { len, allowedTags: NAME_ALLOWED_TAGS });
}

/**
 * getHoverLabelText: the main text and the name of a label. `forLabel`
 * (Plotly passes the label's g) drops a label with neither text nor name
 * (`removed`) and moves the name into the main box when the text is empty.
 */
export function hoverLabelText(
  d: HoverLabelPoint,
  showCommonLabel: boolean,
  hovermode: HoverMode,
  t0: string | undefined,
  forLabel: boolean,
): { text: string; name: string; removed: boolean } {
  let name = '';
  let text = '';
  const dname = d.nameOverride !== undefined ? d.nameOverride : d.name;
  if (dname) name = nameText(dname, d.nameLength);

  const h0 = hovermode.charAt(0);
  const h1 = h0 === 'x' ? 'y' : 'x';
  const lab = (k: string) => (d as Obj)[k + 'Label'] as string | undefined;

  if (d.zLabel !== undefined) {
    if (d.xLabel !== undefined) text += 'x: ' + d.xLabel + '<br>';
    if (d.yLabel !== undefined) text += 'y: ' + d.yLabel + '<br>';
    if (d.type !== 'choropleth' && d.type !== 'choroplethmap') text += (text ? 'z: ' : '') + d.zLabel;
  } else if (showCommonLabel && lab(h0) === t0) {
    text = lab(h1) || '';
  } else if (d.xLabel === undefined) {
    if (d.yLabel !== undefined && d.type !== 'scattercarpet') text = d.yLabel;
  } else if (d.yLabel === undefined) text = d.xLabel;
  else text = '(' + d.xLabel + ', ' + d.yLabel + ')';

  if ((d.text || d.text === 0) && !Array.isArray(d.text)) text += (text ? '<br>' : '') + d.text;
  if (d.extraText !== undefined) text += (text ? '<br>' : '') + d.extraText;

  let removed = false;
  // empty text without a template: the name goes in the main label (no name either: no label)
  if (forLabel && text === '' && !d.hovertemplate) {
    if (name === '') removed = true;
    text = name;
  }

  if (d.hovertemplate) {
    const r = d.hovertemplate(t0);
    if (r) {
      text = r.text;
      name = r.name;
    }
  }
  return { text, name, removed };
}

/**
 * createHoverText's common label decision: t0 is the first point's x (y)
 * label; the box shows in hovermode 'x' ('y') when that point is within
 * `hoverdistance` (the layout value: -1 never passes), every point's
 * hoverinfo has the hovermode's letter (or 'all'), and not every point has a
 * z label.
 */
export function commonLabelState(points: readonly HoverLabelPoint[], hovermode: HoverMode, hoverdistance: number): { t0: string | undefined; show: boolean } {
  if (!points.length) return { t0: undefined, show: false };
  const c0 = points[0];
  const t0 = (c0 as Obj)[hovermode.charAt(0) + 'Label'] as string | undefined;
  let show = t0 !== undefined && c0.distance <= hoverdistance && (hovermode === 'x' || hovermode === 'y');
  if (show) {
    let allHaveZ = true;
    for (const p of points) {
      if (allHaveZ && p.zLabel === undefined) allHaveZ = false;
      const hi = p.hoverinfo;
      if (hi) {
        const parts = hi.split('+');
        if (parts.indexOf('all') === -1 && parts.indexOf(hovermode) === -1) {
          show = false;
          break;
        }
      }
    }
    if (allHaveZ) show = false;
  }
  return { t0, show };
}

// ---------------------------------------------------------------- colours and fonts

/** The font Drawing.font gets (undefined parts are not set). */
export interface LabelFont {
  family?: string;
  size?: number;
  color?: string;
  weight?: number | string;
  style?: string;
  variant?: string;
  textcase?: string;
  lineposition?: string;
  shadow?: string;
}

/** fullLayout.font's style parts the labels default to. */
export type LayoutFontParts = Partial<Pick<HoverFont, 'weight' | 'style' | 'variant' | 'textcase' | 'lineposition' | 'shadow'>>;

const rgba = (c: unknown) => (typeof c === 'string' ? parseColor(c) : null);
/** Color.combine(c, back) as a css string */
function combineCss(c: unknown, back: unknown): string {
  const f = rgba(c) ?? [0, 0, 0, 1];
  return toCss(combine(f, rgba(back)));
}
/** Color.opacity(c) ? c : Color.defaultLine, combined over `bg` */
function overBg(c: unknown, bg: string): string {
  const p = rgba(c);
  return toCss(combine(p && p[3] > 0 ? p : DEFAULT_LINE_RGBA, rgba(bg)));
}
/** Color.contrast */
function contrastOf(c: unknown): string {
  return contrast(rgba(c) ?? [0, 0, 0, 1]);
}

// ---------------------------------------------------------------- per-label layout

/** One label's state, with Plotly's field names (createHoverText's `d`). */
export interface HoverLabelBox {
  point: HoverLabelPoint;
  text: string;
  name: string;
  hasName: boolean;
  /** neither text nor name: Plotly removes the g but still counts it in hoverAvoidOverlaps */
  removed: boolean;
  /** path fill (nums colour), name text colour, border + text colour */
  numsColor: string;
  nameColor: string;
  contrastColor: string;
  numsFont: LabelFont;
  nameFont: LabelFont;
  ty0: number;
  bx: number;
  by: number;
  anchor: 'start' | 'end' | 'middle';
  txwidth: number;
  tx2width: number;
  offset: number;
  pos: number;
  crossPos: number;
  del?: boolean;
  /** the g's translate */
  htx: number;
  hty: number;
}

/** alignHoverText's output for one label. */
export interface HoverLabelGeometry {
  /** the g transform */
  transform: string;
  /** path d */
  path: string;
  nums: { x: number; y: number; anchor: 'start' | 'end' | 'middle' };
  /** text.name and its rect, when the label has a name box */
  name: { x: number; y: number; anchor: 'start' | 'end' | 'middle' } | null;
  rect: { x: number; y: number; width: number; height: number } | null;
}

export interface CommonLabelLayout {
  t0: string;
  /** g.axistext translate */
  lx: number;
  ly: number;
  path: string;
  anchor: 'start' | 'end' | 'middle';
  textX: number;
  textY: number;
  /** collision rect (commonLabelRect) */
  rect: { minX: number; maxX: number; minY: number; maxY: number };
  /** hovermode y near the left edge: the text clip path ('clip' + uid + 'commonlabel' + ya._id) */
  clipPath: string | null;
  /** per tspan (document order): an x to set (start-of-line kept visible), or null */
  tspanX: (number | null)[];
  bgcolor: string;
  stroke: string;
  font: LabelFont;
}

export interface HoverLabelsInput {
  hovermode: HoverMode;
  rotateLabels: boolean;
  /** Color.combine(plot_bgcolor, paper_bgcolor) */
  bgColor: string;
  /** fullLayout.hoverlabel: the common label's colours and font (and the unified box's) */
  hoverlabel: FullHoverLabel;
  /** fullLayout.hoverdistance (-1 as is) */
  hoverdistance: number;
  /** fullLayout.width / height (the outer container's size) */
  width: number;
  height: number;
  /** fullLayout.font's weight / style / variant / textcase / lineposition / shadow */
  font?: LayoutFontParts;
  xa: HoverLabelAxis;
  ya: HoverLabelAxis;
  /** gd._hoverdata order */
  points: HoverLabelPoint[];
}

export interface PreparedHoverLabels {
  t0: string | undefined;
  showCommonLabel: boolean;
  common: { bgcolor: string; stroke: string; font: LabelFont } | null;
  labels: HoverLabelBox[];
}

/** createHoverText up to the measurements: texts, colours and fonts of the common label and each label. */
export function prepareHoverLabels(input: HoverLabelsInput): PreparedHoverLabels {
  const { hovermode, points, bgColor } = input;
  const lf = input.font ?? {};
  const fontFamily = HOVERFONT;
  const fontSize = HOVERFONTSIZE;
  const { t0, show } = commonLabelState(points, hovermode, input.hoverdistance);

  let common: PreparedHoverLabels['common'] = null;
  if (show) {
    const o = input.hoverlabel;
    const commonBgColor = o.bgcolor || '#444';
    const commonStroke = o.bordercolor || contrastOf(commonBgColor);
    const cf = o.font;
    common = {
      bgcolor: commonBgColor,
      stroke: commonStroke,
      font: {
        weight: cf.weight || lf.weight,
        style: cf.style || lf.style,
        variant: cf.variant || lf.variant,
        textcase: cf.textcase || lf.textcase,
        lineposition: cf.lineposition || lf.lineposition,
        shadow: cf.shadow || lf.shadow,
        family: cf.family || fontFamily,
        size: cf.size || fontSize,
        color: cf.color || contrastOf(commonBgColor),
      },
    };
  }

  const labels: HoverLabelBox[] = [];
  if (!isUnifiedHover(hovermode)) {
    for (const d of points) {
      const dColor = d.color;
      const color0 = d.bgcolor || dColor;
      const numsColor = overBg(color0, bgColor);
      const nameColor = overBg(dColor, bgColor);
      const contrastColor = d.borderColor || contrastOf(numsColor);
      const t = hoverLabelText(d, show, hovermode, t0, true);
      const base: LabelFont = {
        family: d.fontFamily || fontFamily,
        size: d.fontSize || fontSize,
        weight: d.fontWeight || lf.weight,
        style: d.fontStyle || lf.style,
        variant: d.fontVariant || lf.variant,
        textcase: lf.textcase,
        lineposition: lf.lineposition,
        shadow: lf.shadow,
      };
      labels.push({
        point: d,
        text: t.text,
        name: t.name,
        hasName: !!(t.name && t.name !== t.text),
        removed: t.removed,
        numsColor,
        nameColor,
        contrastColor,
        numsFont: { ...base, color: d.fontColor || contrastColor },
        nameFont: { ...base, color: nameColor },
        ty0: 0,
        bx: 0,
        by: 0,
        anchor: 'start',
        txwidth: 0,
        tx2width: 0,
        offset: 0,
        pos: 0,
        crossPos: 0,
        htx: 0,
        hty: 0,
      });
    }
  }
  return { t0, showCommonLabel: show, common, labels };
}

/**
 * positionCommonLabel: the box on the x axis (hovermode x) or the y axis
 * (hovermode y). `tbb` is the label text's box at the origin; `tspanWidths`
 * the plain widths of each tspan (Drawing.tester), only read when the y
 * label is clipped at the left edge.
 */
export function layoutCommonLabel(
  hovermode: 'x' | 'y',
  c0: Pick<HoverLabelPoint, 'x0' | 'x1' | 'y0' | 'y1'>,
  xa: HoverLabelAxis,
  ya: HoverLabelAxis,
  width: number,
  tbb: TextBox,
  t0: string,
  style: { bgcolor: string; stroke: string; font: LabelFont },
  tspanWidths: readonly number[] = [],
): CommonLabelLayout {
  const top = tbb.top;
  const bottom = tbb.bottom ?? tbb.top + tbb.height;
  const rect = { minX: 0, maxX: 0, minY: 0, maxY: 0 };
  let lx: number;
  let ly: number;
  let path: string;
  let anchor: CommonLabelLayout['anchor'];
  let textX: number;
  let textY: number;
  let clipPath: string | null = null;
  const tspanX: (number | null)[] = tspanWidths.map(() => null);
  if (hovermode === 'x') {
    const topsign = xa.side === 'top' ? '-' : '';
    anchor = 'middle';
    textX = 0;
    textY = xa.side === 'top' ? -bottom - HOVERARROWSIZE - HOVERTEXTPAD : -top + HOVERARROWSIZE + HOVERTEXTPAD;
    lx = xa._offset + (c0.x0 + c0.x1) / 2;
    ly = ya._offset + (xa.side === 'top' ? 0 : ya._length);
    const halfWidth = tbb.width / 2 + HOVERTEXTPAD;
    let tooltipMidX = lx;
    if (lx < halfWidth) tooltipMidX = halfWidth;
    else if (lx > width - halfWidth) tooltipMidX = width - halfWidth;
    path =
      'M' + (lx - tooltipMidX) + ',0' +
      'L' + (lx - tooltipMidX + HOVERARROWSIZE) + ',' + topsign + HOVERARROWSIZE +
      'H' + halfWidth +
      'v' + topsign + (HOVERTEXTPAD * 2 + tbb.height) +
      'H' + -halfWidth +
      'V' + topsign + HOVERARROWSIZE +
      'H' + (lx - tooltipMidX - HOVERARROWSIZE) +
      'Z';
    lx = tooltipMidX;
    rect.minX = lx - halfWidth;
    rect.maxX = lx + halfWidth;
    if (xa.side === 'top') {
      rect.minY = ly - (HOVERTEXTPAD * 2 + tbb.height);
      rect.maxY = ly - HOVERTEXTPAD;
    } else {
      rect.minY = ly + HOVERTEXTPAD;
      rect.maxY = ly + (HOVERTEXTPAD * 2 + tbb.height);
    }
  } else {
    let sgn: number;
    let leftsign: string;
    if (ya.side === 'right') {
      anchor = 'start';
      sgn = 1;
      leftsign = '';
      lx = xa._offset + xa._length;
    } else {
      anchor = 'end';
      sgn = -1;
      leftsign = '-';
      lx = xa._offset;
    }
    ly = ya._offset + (c0.y0 + c0.y1) / 2;
    path =
      'M0,0' +
      'L' + leftsign + HOVERARROWSIZE + ',' + HOVERARROWSIZE +
      'V' + (HOVERTEXTPAD + tbb.height / 2) +
      'h' + leftsign + (HOVERTEXTPAD * 2 + tbb.width) +
      'V-' + (HOVERTEXTPAD + tbb.height / 2) +
      'H' + leftsign + HOVERARROWSIZE +
      'V-' + HOVERARROWSIZE +
      'Z';
    rect.minY = ly - (HOVERTEXTPAD + tbb.height / 2);
    rect.maxY = ly + (HOVERTEXTPAD + tbb.height / 2);
    if (ya.side === 'right') {
      rect.minX = lx + HOVERARROWSIZE;
      rect.maxX = lx + HOVERARROWSIZE + (HOVERTEXTPAD * 2 + tbb.width);
    } else {
      rect.minX = lx - HOVERARROWSIZE - (HOVERTEXTPAD * 2 + tbb.width);
      rect.maxX = lx - HOVERARROWSIZE;
    }
    const halfHeight = tbb.height / 2;
    const lty = -top - halfHeight;
    if (lx < tbb.width + 2 * HOVERTEXTPAD + HOVERARROWSIZE) {
      clipPath = 'M-' + (HOVERARROWSIZE + HOVERTEXTPAD) + '-' + halfHeight + 'h-' + (tbb.width - HOVERTEXTPAD) + 'V' + halfHeight + 'h' + (tbb.width - HOVERTEXTPAD) + 'Z';
      const ltx = tbb.width - lx + HOVERTEXTPAD;
      textX = ltx;
      textY = lty;
      // shift each line (except the longest) so that start-of-line is always visible
      if (anchor === 'end') {
        tspanWidths.forEach((w, i) => {
          if (Math.round(w) < Math.round(tbb.width)) tspanX[i] = ltx - w;
        });
      }
    } else {
      textX = sgn * (HOVERTEXTPAD + HOVERARROWSIZE);
      textY = lty;
    }
  }
  return { t0, lx, ly, path, anchor, textX, textY, rect, clipPath, tspanX, ...style };
}

/**
 * finalizePosition for one label: box size from the measured texts, the side
 * (anchor) that keeps it on the paper, and its translate.
 */
export function positionHoverLabel(
  L: HoverLabelBox,
  nums: TextBox,
  name: TextBox | null,
  ctx: { xa: Pick<HoverLabelAxis, '_offset'>; ya: Pick<HoverLabelAxis, '_offset'>; width: number; height: number; rotateLabels: boolean },
): void {
  const d = L.point;
  let htx = ctx.xa._offset + (d.x0 + d.x1) / 2;
  let hty = ctx.ya._offset + (d.y0 + d.y1) / 2;
  const dx = Math.abs(d.x1 - d.x0);
  const dy = Math.abs(d.y1 - d.y0);
  let tx2width = 0;
  let tx2height = 0;
  if (L.hasName && name) {
    tx2width = name.width + 2 * HOVERTEXTPAD;
    tx2height = name.height + 2 * HOVERTEXTPAD;
  }
  const tbbWidth = nums.width;
  const tbbHeight = nums.height;
  L.ty0 = -nums.top;
  L.bx = tbbWidth + 2 * HOVERTEXTPAD;
  L.by = Math.max(tbbHeight + 2 * HOVERTEXTPAD, tx2height);
  L.anchor = 'start';
  L.txwidth = tbbWidth;
  L.tx2width = tx2width;
  L.offset = 0;
  const txTotalWidth = tbbWidth + HOVERARROWSIZE + HOVERTEXTPAD + tx2width;
  if (ctx.rotateLabels) {
    L.pos = htx;
    const anchorStartOK = hty + dy / 2 + txTotalWidth <= ctx.height;
    const anchorEndOK = hty - dy / 2 - txTotalWidth >= 0;
    if ((d.idealAlign === 'top' || !anchorStartOK) && anchorEndOK) {
      hty -= dy / 2;
      L.anchor = 'end';
    } else if (anchorStartOK) {
      hty += dy / 2;
      L.anchor = 'start';
    } else {
      L.anchor = 'middle';
    }
    L.crossPos = hty;
  } else {
    L.pos = hty;
    const anchorStartOK = htx + dx / 2 + txTotalWidth <= ctx.width;
    const anchorEndOK = htx - dx / 2 - txTotalWidth >= 0;
    if ((d.idealAlign === 'left' || !anchorStartOK) && anchorEndOK) {
      htx -= dx / 2;
      L.anchor = 'end';
    } else if (anchorStartOK) {
      htx += dx / 2;
      L.anchor = 'start';
    } else {
      L.anchor = 'middle';
      const txHalfWidth = txTotalWidth / 2;
      const overflowR = htx + txHalfWidth - ctx.width;
      const overflowL = htx - txHalfWidth;
      if (overflowR > 0) htx -= overflowR;
      if (overflowL < 0) htx += -overflowL;
    }
    L.crossPos = htx;
  }
  L.htx = htx;
  L.hty = hty;
}

/** getHoverLabelOffsets */
function labelOffsets(L: HoverLabelBox, rotateLabels: boolean): { x: number; y: number } {
  let offsetX = 0;
  let offsetY = L.offset;
  if (rotateLabels) {
    offsetY *= -YSHIFTY;
    offsetX = L.offset * YSHIFTX;
  }
  return { x: offsetX, y: offsetY };
}

interface PointGroupEntry {
  datum: HoverLabelBox;
  traceIndex: number;
  dp: number;
  pos: number;
  posref: number;
  size: number;
  pmin: number;
  pmax: number;
  del?: boolean;
}

/**
 * hoverAvoidOverlaps: groups of touching labels move apart along the
 * stacking axis (y; x when rotated) keeping their mean position, stay on the
 * paper (and off the common label in hovermode x / y), and the ones that
 * cannot fit get `del`. Sets each label's `offset` and `del`.
 */
export function hoverAvoidOverlaps(
  labels: readonly HoverLabelBox[],
  rotateLabels: boolean,
  fl: { width: number; height: number; hovermode: HoverMode },
  commonRect: { minX?: number; maxX?: number; minY?: number; maxY?: number },
  xa: HoverLabelAxis,
  ya: HoverLabelAxis,
): void {
  const ax = rotateLabels ? xa : ya;
  const crossAx = rotateLabels ? ya : xa;
  let nummoves = 0;
  let axSign = 1;
  const nLabels = labels.length;
  const pointgroups: PointGroupEntry[][] = new Array(nLabels);
  let k = 0;
  const axisLabelMinX = commonRect.minX;
  const axisLabelMaxX = commonRect.maxX;
  const axisLabelMinY = commonRect.minY;
  const axisLabelMaxY = commonRect.maxY;
  const axIsX = ax._id.charAt(0) === 'x';
  const rng = ax.range;

  for (const d of labels) {
    if (k === 0 && rng && rng[0] > rng[1] !== axIsX) axSign = -1;
    let pmin = 0;
    let pmax = axIsX ? fl.width : fl.height;
    if (fl.hovermode === 'x' || fl.hovermode === 'y') {
      const offsets = labelOffsets(d, rotateLabels);
      const anchor = d.anchor;
      const horzSign = anchor === 'end' ? -1 : 1;
      let labelMin: number;
      let labelMax: number;
      if (anchor === 'middle') {
        labelMin = d.crossPos + (axIsX ? offsets.y - d.by / 2 : d.bx / 2 + d.tx2width / 2);
        labelMax = labelMin + (axIsX ? d.by : d.bx);
      } else if (axIsX) {
        labelMin = d.crossPos + (HOVERARROWSIZE + offsets.y) - (d.by / 2 - HOVERARROWSIZE);
        labelMax = labelMin + d.by;
      } else {
        const startX = horzSign * HOVERARROWSIZE + offsets.x;
        const endX = startX + horzSign * d.bx;
        labelMin = d.crossPos + Math.min(startX, endX);
        labelMax = d.crossPos + Math.max(startX, endX);
      }
      if (axIsX) {
        if (axisLabelMinY !== undefined && axisLabelMaxY !== undefined && Math.min(labelMax, axisLabelMaxY) - Math.max(labelMin, axisLabelMinY) > 1) {
          if (crossAx.side === 'left') {
            pmin = crossAx._mainLinePosition;
            pmax = fl.width;
          } else {
            pmax = crossAx._mainLinePosition;
          }
        }
      } else if (axisLabelMinX !== undefined && axisLabelMaxX !== undefined && Math.min(labelMax, axisLabelMaxX) - Math.max(labelMin, axisLabelMinX) > 1) {
        if (crossAx.side === 'top') {
          pmin = crossAx._mainLinePosition;
          pmax = fl.height;
        } else {
          pmax = crossAx._mainLinePosition;
        }
      }
    }
    pointgroups[k++] = [
      { datum: d, traceIndex: d.point.trace, dp: 0, pos: d.pos, posref: d.point.posref, size: (d.by * (axIsX ? YFACTOR : 1)) / 2, pmin, pmax },
    ];
  }

  pointgroups.sort((a, b) => a[0].posref - b[0].posref || axSign * (b[0].traceIndex - a[0].traceIndex));

  let donepositioning = false;
  let topOverlap = 0;
  let bottomOverlap = 0;
  let i: number;
  let j: number;
  let pti: PointGroupEntry;

  const constrainGroup = (grp: PointGroupEntry[]) => {
    const minPt = grp[0];
    const maxPt = grp[grp.length - 1];
    topOverlap = minPt.pmin - minPt.pos - minPt.dp + minPt.size;
    bottomOverlap = maxPt.pos + maxPt.dp + maxPt.size - minPt.pmax;
    if (topOverlap > 0.01) {
      for (j = grp.length - 1; j >= 0; j--) grp[j].dp += topOverlap;
      donepositioning = false;
    }
    if (bottomOverlap < 0.01) return;
    if (topOverlap < -0.01) {
      for (j = grp.length - 1; j >= 0; j--) grp[j].dp -= bottomOverlap;
      donepositioning = false;
    }
    if (!donepositioning) return;
    // no room to fix positioning, delete off-screen points
    let deleteCount = 0;
    for (i = 0; i < grp.length; i++) {
      pti = grp[i];
      if (pti.pos + pti.dp + pti.size > minPt.pmax) deleteCount++;
    }
    for (i = grp.length - 1; i >= 0; i--) {
      if (deleteCount <= 0) break;
      pti = grp[i];
      if (pti.pos > minPt.pmax - 1) {
        pti.del = true;
        deleteCount--;
      }
    }
    for (i = 0; i < grp.length; i++) {
      if (deleteCount <= 0) break;
      pti = grp[i];
      if (pti.pos < minPt.pmin + 1) {
        pti.del = true;
        deleteCount--;
        bottomOverlap = pti.size * 2;
        for (j = grp.length - 1; j >= 0; j--) grp[j].dp -= bottomOverlap;
      }
    }
    for (i = grp.length - 1; i >= 0; i--) {
      if (deleteCount <= 0) break;
      pti = grp[i];
      if (pti.pos + pti.dp + pti.size > minPt.pmax) {
        pti.del = true;
        deleteCount--;
      }
    }
  };

  while (!donepositioning && nummoves <= nLabels) {
    nummoves++;
    donepositioning = true;
    i = 0;
    while (i < pointgroups.length - 1) {
      const g0 = pointgroups[i];
      const g1 = pointgroups[i + 1];
      const p0 = g0[g0.length - 1];
      const p1 = g1[0];
      topOverlap = p0.pos + p0.dp + p0.size - p1.pos - p1.dp + p1.size;
      if (topOverlap > 0.01) {
        for (j = g1.length - 1; j >= 0; j--) g1[j].dp += topOverlap;
        g0.push(...g1);
        pointgroups.splice(i + 1, 1);
        let sumdp = 0;
        for (j = g0.length - 1; j >= 0; j--) sumdp += g0[j].dp;
        bottomOverlap = sumdp / g0.length;
        for (j = g0.length - 1; j >= 0; j--) g0[j].dp -= bottomOverlap;
        donepositioning = false;
      } else i++;
    }
    pointgroups.forEach(constrainGroup);
  }

  for (i = pointgroups.length - 1; i >= 0; i--) {
    const grp = pointgroups[i];
    for (j = grp.length - 1; j >= 0; j--) {
      const pt = grp[j];
      pt.datum.offset = pt.dp;
      pt.datum.del = pt.del;
    }
  }
}

const ALIGN_SHIFT = { start: 1, end: -1, middle: 0 } as const;

/** alignHoverText for one label: its path, text positions and name rect (null when deleted). */
export function alignHoverLabel(L: HoverLabelBox, rotateLabels: boolean): HoverLabelGeometry | null {
  if (L.del) return null;
  const d = L;
  const anchor = d.anchor;
  const horzSign = anchor === 'end' ? -1 : 1;
  // getTextShiftX
  const alignShift = ALIGN_SHIFT[anchor];
  let textShiftX = alignShift * (HOVERARROWSIZE + HOVERTEXTPAD);
  let text2ShiftX = textShiftX + alignShift * (d.txwidth + HOVERTEXTPAD);
  const isMiddle = anchor === 'middle';
  if (isMiddle) {
    textShiftX -= d.tx2width / 2;
    text2ShiftX += d.txwidth / 2 + HOVERTEXTPAD;
  }
  const offsets = labelOffsets(d, rotateLabels);
  const offsetX = offsets.x;
  const offsetY = offsets.y;
  const showArrow = d.point.showarrow !== false;

  let path: string;
  if (isMiddle) {
    path = 'M-' + (d.bx / 2 + d.tx2width / 2) + ',' + (offsetY - d.by / 2) + 'h' + d.bx + 'v' + d.by + 'h-' + d.bx + 'Z';
  } else if (showArrow) {
    path =
      'M0,0L' + (horzSign * HOVERARROWSIZE + offsetX) + ',' + (HOVERARROWSIZE + offsetY) +
      'v' + (d.by / 2 - HOVERARROWSIZE) +
      'h' + horzSign * d.bx +
      'v-' + d.by +
      'H' + (horzSign * HOVERARROWSIZE + offsetX) +
      'V' + (offsetY - HOVERARROWSIZE) +
      'Z';
  } else {
    path = 'M' + (horzSign * HOVERARROWSIZE + offsetX) + ',' + (offsetY - d.by / 2) + 'h' + horzSign * d.bx + 'v' + d.by + 'h' + -horzSign * d.bx + 'Z';
  }

  let posX = offsetX + textShiftX;
  const posY = offsetY + d.ty0 - d.by / 2 + HOVERTEXTPAD;
  const textAlign = d.point.textAlign || 'auto';
  let numsAnchor = anchor;
  if (textAlign !== 'auto') {
    if (textAlign === 'left' && anchor !== 'start') {
      numsAnchor = 'start';
      posX = isMiddle ? -d.bx / 2 - d.tx2width / 2 + HOVERTEXTPAD : -d.bx - HOVERTEXTPAD;
    } else if (textAlign === 'right' && anchor !== 'end') {
      numsAnchor = 'end';
      posX = isMiddle ? d.bx / 2 - d.tx2width / 2 - HOVERTEXTPAD : d.bx + HOVERTEXTPAD;
    }
  }
  let name: HoverLabelGeometry['name'] = null;
  let rect: HoverLabelGeometry['rect'] = null;
  if (d.tx2width) {
    name = { x: text2ShiftX + alignShift * HOVERTEXTPAD + offsetX, y: offsetY + d.ty0 - d.by / 2 + HOVERTEXTPAD, anchor };
    rect = { x: text2ShiftX + ((alignShift - 1) * d.tx2width) / 2 + offsetX, y: offsetY - d.by / 2 - 1, width: d.tx2width, height: d.by + 2 };
  }
  return {
    transform: 'translate(' + d.htx + ',' + d.hty + ')' + (rotateLabels ? 'rotate(' + YANGLE + ')' : ''),
    path,
    nums: { x: posX, y: posY, anchor: numsAnchor },
    name,
    rect,
  };
}

export interface HoverLabelMeasures {
  /** per label (prepared order): text.nums and text.name boxes (name null without a name box) */
  labels: { nums: TextBox; name: TextBox | null }[];
  /** the common label text's box and per-tspan plain widths */
  common?: { box: TextBox; tspanWidths?: number[] };
}

export interface HoverLabelsLayout {
  prepared: PreparedHoverLabels;
  common: CommonLabelLayout | null;
  /** per prepared label: its geometry, null when removed (no text) or deleted (no room) */
  geometry: (HoverLabelGeometry | null)[];
}

/**
 * createHoverText (after measuring) + hoverAvoidOverlaps + alignHoverText
 * for the non-unified modes.
 */
export function layoutHoverLabels(input: HoverLabelsInput, prepared: PreparedHoverLabels, m: HoverLabelMeasures): HoverLabelsLayout {
  const { hovermode, rotateLabels, xa, ya } = input;
  let common: CommonLabelLayout | null = null;
  if (prepared.showCommonLabel && prepared.common && m.common && (hovermode === 'x' || hovermode === 'y')) {
    common = layoutCommonLabel(hovermode, input.points[0], xa, ya, input.width, m.common.box, String(prepared.t0), prepared.common, m.common.tspanWidths ?? []);
  }
  const ctx = { xa, ya, width: input.width, height: input.height, rotateLabels };
  prepared.labels.forEach((L, i) => {
    const mm = m.labels[i];
    positionHoverLabel(L, L.removed ? { width: 0, height: 0, top: 0 } : mm.nums, L.removed ? null : mm.name, ctx);
  });
  const geometry: (HoverLabelGeometry | null)[] = [];
  if (!isUnifiedHover(hovermode)) {
    hoverAvoidOverlaps(prepared.labels, rotateLabels, { width: input.width, height: input.height, hovermode }, common ? common.rect : { minX: 0, maxX: 0, minY: 0, maxY: 0 }, xa, ya);
    for (const L of prepared.labels) geometry.push(L.removed ? null : alignHoverLabel(L, rotateLabels));
  }
  return { prepared, common, geometry };
}

// ---------------------------------------------------------------- unified hover

export interface UnifiedHoverEntry {
  point: HoverLabelPoint;
  /** 'name : text' (or the text alone without a name) */
  text: string;
  name: string;
}

/**
 * The unified branch of createHoverText up to legendDraw: the points shown
 * (hoverinfo not 'none'), their 'name : value' texts, sorted by hoversort
 * (values of the other axis) then trace index.
 */
export function unifiedHoverEntries(points: readonly HoverLabelPoint[], hovermode: HoverMode, t0: string | undefined, hoversort: HoverSort | undefined): UnifiedHoverEntry[] {
  const grouped = points.filter((p) => p.hoverinfo !== 'none');
  const entries: UnifiedHoverEntry[] = [];
  for (const pt of grouped) {
    const t = hoverLabelText(pt, true, hovermode, t0, false);
    entries.push({ point: pt, name: t.name, text: t.name !== '' ? t.name + ' : ' + t.text : t.text });
  }
  const valueLetter = hovermode.charAt(0) === 'x' ? 'y' : 'x';
  entries.sort((a, b) => {
    if (hoversort === 'value descending' || hoversort === 'value ascending') {
      const aVal = (a.point as Obj)[valueLetter + 'LabelVal'] as number;
      const bVal = (b.point as Obj)[valueLetter + 'LabelVal'] as number;
      if (aVal !== bVal) return hoversort === 'value descending' ? bVal - aVal : aVal - bVal;
    }
    return a.point.trace - b.point.trace;
  });
  return entries;
}

const isArr = (v: unknown): v is ArrayLike<unknown> => Array.isArray(v) || (ArrayBuffer.isView(v) && !(v instanceof DataView));

/** stylePoints' pickFirst for `_distinct` hover items: the hovered point's value of an array attribute. */
function pickDistinct<T>(v: T, index: unknown): T {
  if (!isArr(v) || typeof index !== 'number' || !index) return v;
  const e = (v as ArrayLike<unknown>)[index];
  return (e ? [e] : v) as T;
}

/** The legend item of one unified entry (Plotly's hover point in mockLegend.entries). */
function entryTrace(e: UnifiedHoverEntry, grouptitlefont: LegendFont | undefined): LegendTrace {
  const base: LegendTrace = e.point.legend ?? { index: e.point.trace, type: e.point.type ?? 'scatter', uid: String(e.point.trace), name: '', visible: true };
  const out: LegendTrace = { ...base, name: e.text, visible: true, showlegend: true, legend: 'legend' };
  const gt = base.legendgrouptitle;
  if (gt && gt.text) out.legendgrouptitle = { text: gt.text, font: grouptitlefont };
  if (base.marker) {
    const m = base.marker;
    out.marker = { ...m, color: pickDistinct(m.color, e.point.index), symbol: pickDistinct(m.symbol, e.point.index) };
    if (m.line) out.marker.line = { ...m.line, color: pickDistinct(m.line.color, e.point.index), dash: pickDistinct(m.line.dash, e.point.index) };
  }
  return out;
}

export interface UnifiedLegendInput {
  hovermode: 'x unified' | 'y unified';
  /** fullLayout.hoverlabel (unified defaults: legend / layout font and colours) */
  hoverlabel: FullHoverLabel;
  /** fullLayout.legend.traceorder when a legend exists, else undefined (legend defaults pick it from the traces) */
  traceorder?: string;
  /** every full trace as the legend sees it (gd._fullData): the default traceorder reads them */
  traces: readonly LegendTrace[];
  /** the box title: t0, or the axis' unifiedhovertitle.text rendered */
  title: string | undefined;
  entries: readonly UnifiedHoverEntry[];
  /** fullLayout.width / height / _size (the legend layout reads them; the result is placed by positionUnifiedHover) */
  width: number;
  height: number;
  size: { l: number; r: number; t: number; b: number; w: number; h: number };
  /**
   * The chart's UnifiedGroupTitleState (createUnifiedGroupTitleState), kept
   * between hovers and replaced after every supplyDefaults. Without it every
   * hover draws like the first one after a plot call.
   */
  groupTitles?: UnifiedGroupTitleState;
}

/**
 * Plotly quirk state for unified group titles. Each unified hover draws the
 * legend group titles with fullLayout.hoverlabel.grouptitlefont by pointing
 * the title trace's legendgrouptitle.font at that object (get_legend_data.js,
 * inHover). The legend defaults run by every later unified hover then write
 * each such trace's own legendgrouptitle.font (its input over the hover
 * legend's grouptitlefont: the hover font at round(1.1 * size)) into the
 * shared object, the last aliased trace winning. So from the second unified
 * hover on, group titles take the font of the last aliased trace. Any
 * supplyDefaults (newPlot, react, relayout, restyle, update, legend clicks,
 * extendTraces, addTraces / deleteTraces...) rebuilds both the traces and
 * fullLayout.hoverlabel: start a new state then.
 */
export interface UnifiedGroupTitleState {
  /** traces (curveNumber) whose legendgrouptitle.font is the shared object */
  aliased: Set<number>;
  /** the shared object's current value; null: still as supplyDefaults left it */
  font: LegendFont | null;
}

export function createUnifiedGroupTitleState(): UnifiedGroupTitleState {
  return { aliased: new Set(), font: null };
}

/** Trace types whose showlegend defaults to false (legend defaults skip them unless shown). */
const SHOWLEGEND_DFLT_FALSE: Record<string, true> = { heatmap: true, histogram2d: true, contour: true, histogram2dcontour: true };

/** a trace's legendgrouptitle.font as legend/defaults.js coerces it: its input over `dflt` */
function traceGroupTitleFont(trace: LegendTrace, dflt: LegendFont): LegendFont {
  const probe: LegendTrace = { index: trace.index, type: trace.type, uid: trace.uid, name: '', visible: true, showlegend: true, legendgrouptitle: { text: ' ' }, _input: trace._input };
  const title = getLegendData([probe], { traceorder: 'normal', grouptitlefont: dflt })[0][0];
  return (title.groupTitle && title.groupTitle.font) || dflt;
}

/**
 * legend/defaults.js run on the hover's mock legend: every visible trace the
 * legend would show, legend by legend ('legend', then the others in order of
 * first use), coerces legendgrouptitle.font; for aliased traces that write
 * lands in the shared group title font, so the last one decides it.
 */
function rewriteSharedGroupTitleFont(st: UnifiedGroupTitleState, traces: readonly LegendTrace[], dflt: LegendFont): void {
  if (!st.aliased.size) return;
  const legends = ['legend'];
  for (const t of traces) if (t.legend && legends.indexOf(t.legend) === -1) legends.push(t.legend);
  let last: LegendTrace | null = null;
  for (const id of legends) {
    for (const t of traces) {
      if ((t.legend || 'legend') !== id || !t.visible) continue;
      if (!(t.showlegend || !SHOWLEGEND_DFLT_FALSE[t.type])) continue;
      if (st.aliased.has(t.index)) last = t;
    }
  }
  if (last) st.font = traceGroupTitleFont(last, dflt);
}

/** get_legend_data.js in hover: the first item (by legendrank) with a group title text in each legend group */
function groupTitleTraces(traces: readonly LegendTrace[], traceorder: string | undefined): number[] {
  const grouped = (traceorder || '').indexOf('grouped') !== -1;
  const groups = new Map<string, LegendTrace[]>();
  let unique = 0;
  let hasOneNonBlankGroup = false;
  for (const t of traces) {
    const lg = t.legendgroup ?? '';
    if (lg === '' || !grouped) groups.set('~~i' + unique++, [t]);
    else if (!groups.has(lg)) {
      hasOneNonBlankGroup = true;
      groups.set(lg, [t]);
    } else groups.get(lg)!.push(t);
  }
  const lists = !hasOneNonBlankGroup || !grouped ? [Array.from(groups.values(), (g) => g[0])] : Array.from(groups.values());
  const rank = (t: LegendTrace) => t.legendrank ?? 1000;
  const out: number[] = [];
  for (const items of lists) {
    const sorted = items.map((t, k) => ({ t, k })).sort((a, b) => rank(a.t) - rank(b.t) || a.k - b.k);
    const first = sorted.find((e) => e.t.legendgrouptitle && e.t.legendgrouptitle.text);
    if (first) out.push(first.t.index);
  }
  return out;
}

export interface UnifiedLegendLayout {
  legend: FullLegend;
  layout: LegendLayout;
  /** per item (layout.items order): text-anchor 'end' and its x for hoverlabel.align 'right' entries */
  rightAligned: (number | null)[];
}

/**
 * The mock legend Plotly draws in the hover layer: legend defaults for
 * { title: t0, font / bgcolor / bordercolor from hoverlabel, borderwidth 1,
 * tracegroupgap 7, vertical } and the legend layout of the entries (no
 * scrolling: the box takes its full height).
 */
export function unifiedHoverLegend(input: UnifiedLegendInput, measure: LegendMeasure): UnifiedLegendLayout | null {
  const hl = input.hoverlabel;
  const font = hl.font as unknown as LegendFont;
  const mockLayoutIn: Obj = {
    showlegend: true,
    legend: {
      title: { text: input.title, font },
      font,
      bgcolor: hl.bgcolor,
      bordercolor: hl.bordercolor,
      borderwidth: 1,
      tracegroupgap: 7,
      traceorder: input.traceorder,
      orientation: 'v',
    },
  };
  const defs = supplyLegendsDefaults({
    layoutIn: mockLayoutIn,
    traces: input.traces,
    font: font as LegendFont,
    paper_bgcolor: hl.bgcolor ?? '#fff',
  });
  const legend = defs.byId.legend;
  if (!legend) return null;
  // in hover the box is never scrolled: its full height is drawn
  const mock: FullLegend = { ...legend, maxheight: Number.MAX_VALUE };
  // this hover's legend defaults rewrite the shared group title font (aliases from earlier hovers)
  const st = input.groupTitles;
  if (st) rewriteSharedGroupTitleFont(st, input.traces, mock.grouptitlefont);
  const gtf = (st && st.font) || (hl.grouptitlefont as unknown as LegendFont | undefined);
  const traces = input.entries.map((e) => entryTrace(e, gtf));
  const layout = computeLegendLayout({ width: input.width, height: input.height, size: input.size }, mock, traces, measure);
  if (!layout) return null;
  // the draw points each group's title trace at the shared font
  if (st) for (const i of groupTitleTraces(traces, mock.traceorder)) st.aliased.add(i);
  const bw = mock.borderwidth;
  const titleSizeX = mock.title.side && mock.title.side.indexOf('left') !== -1 ? layout.titleWidth : 0;
  const textRight = layout.width - 2 * bw - 5 - titleSizeX;
  const byTrace = new Map<LegendTrace, UnifiedHoverEntry>();
  traces.forEach((t, i) => byTrace.set(t, input.entries[i]));
  const rightAligned = layout.items.map((it) => {
    const e = byTrace.get(it.trace);
    return e && e.point.textAlign === 'right' ? textRight : null;
  });
  return { legend: mock, layout, rightAligned };
}

/**
 * Where the unified box goes: next to the winning point (beside it in
 * 'x unified', below it in 'y unified'; around every bar / box when one of
 * those won), flipped or pushed to stay on the paper. `box` is the drawn
 * g.legend's client size. Returns the g.legend translate.
 */
export function positionUnifiedHover(
  points: readonly HoverLabelPoint[],
  hovermode: 'x unified' | 'y unified',
  box: { width: number; height: number },
  xa: Pick<HoverLabelAxis, '_offset'>,
  ya: Pick<HoverLabelAxis, '_offset'>,
  outerWidth: number,
  outerHeight: number,
): { lx: number; ly: number; transform: string } {
  const grouped = points.filter((p) => p.hoverinfo !== 'none');
  const axLetter = hovermode.charAt(0);
  const tWidth = box.width + 2 * HOVERTEXTPAD;
  const tHeight = box.height + 2 * HOVERTEXTPAD;
  const winningPoint = grouped[0];
  const avgX = (winningPoint.x0 + winningPoint.x1) / 2;
  const avgY = (winningPoint.y0 + winningPoint.y1) / 2;
  const pointWon = winningPoint.rangeOrder !== 'last';
  const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;

  let lyBottom: number;
  let lyTop: number;
  if (axLetter === 'y') {
    if (pointWon) {
      lyTop = avgY - HOVERTEXTPAD;
      lyBottom = avgY + HOVERTEXTPAD;
    } else {
      lyTop = Math.min(...grouped.map((c) => Math.min(c.y0, c.y1)));
      lyBottom = Math.max(...grouped.map((c) => Math.max(c.y0, c.y1)));
    }
  } else {
    lyTop = lyBottom = mean(grouped.map((c) => (c.y0 + c.y1) / 2)) - tHeight / 2;
  }
  let lxRight: number;
  let lxLeft: number;
  if (axLetter === 'x') {
    if (pointWon) {
      lxRight = avgX + HOVERTEXTPAD;
      lxLeft = avgX - HOVERTEXTPAD;
    } else {
      lxRight = Math.max(...grouped.map((c) => Math.max(c.x0, c.x1)));
      lxLeft = Math.min(...grouped.map((c) => Math.min(c.x0, c.x1)));
    }
  } else {
    lxRight = lxLeft = mean(grouped.map((c) => (c.x0 + c.x1) / 2)) - tWidth / 2;
  }
  const xOffset = xa._offset;
  const yOffset = ya._offset;
  lyBottom += yOffset;
  lxRight += xOffset;
  lxLeft += xOffset - tWidth;
  lyTop += yOffset - tHeight;

  let lx: number;
  let ly: number;
  if (lxRight + tWidth < outerWidth && lxRight >= 0) lx = lxRight;
  else if (lxLeft + tWidth < outerWidth && lxLeft >= 0) lx = lxLeft;
  else if (xOffset + tWidth < outerWidth) lx = xOffset;
  else if (lxRight - avgX < avgX - lxLeft + tWidth) lx = outerWidth - tWidth;
  else lx = 0;
  lx += HOVERTEXTPAD;

  if (lyBottom + tHeight < outerHeight && lyBottom >= 0) ly = lyBottom;
  else if (lyTop + tHeight < outerHeight && lyTop >= 0) ly = lyTop;
  else if (yOffset + tHeight < outerHeight) ly = yOffset;
  else if (lyBottom - avgY < avgY - lyTop + tHeight) ly = outerHeight - tHeight;
  else ly = 0;
  ly += HOVERTEXTPAD;

  return { lx: lx - 1, ly: ly - 1, transform: 'translate(' + (lx - 1) + ',' + (ly - 1) + ')' };
}

// ---------------------------------------------------------------- spike lines (createSpikelines)

/** The spike attributes of an axis (fullAxis, see supplyAxisSpikeDefaults). */
export interface SpikeAxis extends HoverLabelAxis {
  showspikes?: boolean;
  spikemode?: string;
  spikesnap?: string;
  spikethickness?: number;
  spikecolor?: string;
  spikedash?: string;
}

/** A spike target (selectHoverPoints' spikes.h / spikes.v): px relative to the axes. */
export interface SpikeTarget {
  x: number;
  y: number;
  color?: string;
}

/** One spike element in DOM order: a line (class 'spikeline crisp') or a marker circle (class 'spikeline'). */
export interface SpikeElement {
  tag: 'line' | 'circle';
  cls: string;
  attrs: Record<string, string | number>;
}

/** Drawing.dashStyle */
export function dashStyle(dash: string | undefined, lineWidth: number): string {
  const lw = +lineWidth || 1;
  const dlw = Math.max(lw, 3);
  if (dash === 'solid') return '';
  if (dash === 'dot') return dlw + 'px,' + dlw + 'px';
  if (dash === 'dash') return 3 * dlw + 'px,' + 3 * dlw + 'px';
  if (dash === 'longdash') return 5 * dlw + 'px,' + 5 * dlw + 'px';
  if (dash === 'dashdot') return 3 * dlw + 'px,' + dlw + 'px,' + dlw + 'px,' + dlw + 'px';
  if (dash === 'longdashdot') return 5 * dlw + 'px,' + 2 * dlw + 'px,' + dlw + 'px,' + 2 * dlw + 'px';
  return dash ?? '';
}

const lum = (c: [number, number, number, number]) => {
  const lin = (v: number) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
  return 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
};

/**
 * createSpikelines for one subplot: the line to the axis ('toaxis') or across
 * the plot ('across'), drawn twice (a background line 2px wider in the plot
 * colour, then the spike), and the axis marker ('marker'). Returns the
 * elements in the order Plotly leaves them at the start of the hover layer.
 * `pointer` (graph-div px) is used by spikesnap 'cursor'.
 */
export function spikelineElements(
  spikes: { h: SpikeTarget | null; v: SpikeTarget | null },
  xa: SpikeAxis,
  ya: SpikeAxis,
  opts: { plot_bgcolor: string; paper_bgcolor: string; pointer?: { x: number; y: number } },
): SpikeElement[] {
  const out: SpikeElement[] = [];
  const contrastColor = combineCss(opts.plot_bgcolor, opts.paper_bgcolor);
  const cc = rgba(contrastColor) ?? [1, 1, 1, 1];
  const dflt = (c: string | undefined) => {
    const p = rgba(c) ?? [0, 0, 0, 1];
    const la = lum(p as [number, number, number, number]);
    const lb = lum(cc as [number, number, number, number]);
    const ratio = (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
    return ratio < 1.5 ? contrastOf(contrastColor) : (c as string);
  };
  // getPxPosition: the anchor axis edge on the axis' side
  const pxPosition = (ax: SpikeAxis, anchor: SpikeAxis) => (ax.side === 'top' || ax.side === 'left' ? anchor._offset : anchor._offset + anchor._length);
  const insert = (e: SpikeElement) => out.unshift(e);
  if (spikes.h) {
    const p = spikes.h;
    const snapCursor = ya.spikesnap === 'cursor' && opts.pointer;
    const px = snapCursor ? opts.pointer!.x : xa._offset + p.x;
    const py = snapCursor ? opts.pointer!.y : ya._offset + p.y;
    const mode = ya.spikemode || 'toaxis';
    const th = ya.spikethickness as number;
    const color = ya.spikecolor || dflt(p.color);
    const xEdge = pxPosition(ya, xa);
    let x0: number | undefined;
    let x1: number | undefined;
    if (mode.indexOf('toaxis') !== -1 || mode.indexOf('across') !== -1) {
      if (mode.indexOf('toaxis') !== -1) {
        x0 = xEdge;
        x1 = px;
      }
      if (mode.indexOf('across') !== -1) {
        x0 = xa._offset;
        x1 = xa._offset + xa._length;
      }
      insert({ tag: 'line', cls: 'spikeline crisp', attrs: { x1: x0!, x2: x1!, y1: py, y2: py, 'stroke-width': th, stroke: color, 'stroke-dasharray': dashStyle(ya.spikedash, th) } });
      insert({ tag: 'line', cls: 'spikeline crisp', attrs: { x1: x0!, x2: x1!, y1: py, y2: py, 'stroke-width': th + 2, stroke: contrastColor } });
    }
    if (mode.indexOf('marker') !== -1) {
      insert({ tag: 'circle', cls: 'spikeline', attrs: { cx: xEdge + (ya.side !== 'right' ? th : -th), cy: py, r: th, fill: color } });
    }
  }
  if (spikes.v) {
    const p = spikes.v;
    const snapCursor = xa.spikesnap === 'cursor' && opts.pointer;
    const px = snapCursor ? opts.pointer!.x : xa._offset + p.x;
    const py = snapCursor ? opts.pointer!.y : ya._offset + p.y;
    const mode = xa.spikemode || 'toaxis';
    const th = xa.spikethickness as number;
    const color = xa.spikecolor || dflt(p.color);
    const yEdge = pxPosition(xa, ya);
    let y0: number | undefined;
    let y1: number | undefined;
    if (mode.indexOf('toaxis') !== -1 || mode.indexOf('across') !== -1) {
      if (mode.indexOf('toaxis') !== -1) {
        y0 = yEdge;
        y1 = py;
      }
      if (mode.indexOf('across') !== -1) {
        y0 = ya._offset;
        y1 = ya._offset + ya._length;
      }
      insert({ tag: 'line', cls: 'spikeline crisp', attrs: { x1: px, x2: px, y1: y0!, y2: y1!, 'stroke-width': th, stroke: color, 'stroke-dasharray': dashStyle(xa.spikedash, th) } });
      insert({ tag: 'line', cls: 'spikeline crisp', attrs: { x1: px, x2: px, y1: y0!, y2: y1!, 'stroke-width': th + 2, stroke: contrastColor } });
    }
    if (mode.indexOf('marker') !== -1) {
      insert({ tag: 'circle', cls: 'spikeline', attrs: { cx: px, cy: yEdge - (xa.side !== 'top' ? th : -th), r: th, fill: color } });
    }
  }
  return out;
}

/** Replace the spike lines at the start of the hover layer (Plotly removes `.spikeline` and inserts the new ones first). */
export function drawSpikelines(container: Element, elements: readonly SpikeElement[]): void {
  for (const c of Array.from(container.querySelectorAll('.spikeline'))) c.remove();
  const doc = container.ownerDocument;
  for (let i = elements.length - 1; i >= 0; i--) {
    const e = elements[i];
    const node = el(doc, e.tag, e.attrs);
    node.setAttribute('class', e.cls);
    container.insertBefore(node, container.firstChild);
  }
}

// ---------------------------------------------------------------- DOM

const TEXTCASE: Record<string, string> = { normal: 'none', lower: 'lowercase', upper: 'uppercase', 'word caps': 'capitalize' };
const dropNone = (a: string | undefined) => (a === 'none' ? undefined : a);

function setStyle(e: Element, k: string, v: unknown) {
  const s = (e as SVGElement).style;
  if (v === undefined || v === null || v === '') s.removeProperty(k);
  else s.setProperty(k, String(v));
}

/** Color.fill: fill as rgb() plus fill-opacity */
function colorFill(e: Element, c: string, opacity?: number) {
  const p = rgba(c) ?? [0, 0, 0, 1];
  setStyle(e, 'fill', toCss([p[0], p[1], p[2], 1]));
  setStyle(e, 'fill-opacity', opacity ?? p[3]);
}

/** svg_text_utils.makeTextShadow */
function textShadow(color: string): string {
  return '1px 1px 1px ' + color + ', -1px -1px 1px ' + color + ', 1px -1px 1px ' + color + ', -1px 1px 1px ' + color;
}

/** Drawing.font */
function applyFont(e: Element, f: LabelFont) {
  if (f.family) setStyle(e, 'font-family', f.family);
  if ((f.size as number) + 1) setStyle(e, 'font-size', f.size + 'px');
  if (f.color) colorFill(e, f.color);
  if (f.weight) setStyle(e, 'font-weight', f.weight);
  if (f.style) setStyle(e, 'font-style', f.style);
  if (f.variant) setStyle(e, 'font-variant', f.variant);
  if (f.textcase) setStyle(e, 'text-transform', dropNone(TEXTCASE[f.textcase]));
  if (f.shadow) setStyle(e, 'text-shadow', f.shadow === 'auto' ? textShadow(contrastOf(f.color)) : dropNone(f.shadow));
  if (f.lineposition) {
    const deco = f.lineposition.replace('under', 'underline').replace('over', 'overline').replace('through', 'line-through').split('+').join(' ');
    setStyle(e, 'text-decoration-line', dropNone(deco));
  }
}

function el<K extends keyof SVGElementTagNameMap>(doc: Document, tag: K, attrs: Record<string, string | number> = {}, parent?: Element): SVGElementTagNameMap[K] {
  const e = doc.createElementNS(SVGNS, tag) as SVGElementTagNameMap[K];
  for (const k in attrs) e.setAttribute(k, String(attrs[k]));
  if (parent) parent.appendChild(e);
  return e;
}

/** getBoundingClientRect relative to `origin`'s client box (Plotly's getHoverTextBBox against the paper) */
function boxOf(node: Element, origin: DOMRect): TextBox {
  const r = node.getBoundingClientRect();
  return { width: r.width, height: r.height, top: r.top - origin.top, bottom: r.bottom - origin.top };
}

export interface DrawHoverLabelsOptions extends HoverLabelsInput {
  /** the hover layer (Plotly's fullLayout._hoverlayer) */
  container: SVGGElement;
  /** the paper (Plotly's outerContainer): text boxes are measured relative to its client box */
  outer: Element;
  /** where clip paths go (Plotly's _topclips / _topdefs); default: a <defs> in `outer` */
  defs?: Element;
  /** fullLayout._uid (clip ids) */
  uid: string;
  /** config._baseUrl for url(#...) references */
  baseUrl?: string;
  /** unified modes */
  unified?: {
    hoversort?: HoverSort;
    traceorder?: string;
    traces: readonly LegendTrace[];
    /** unifiedhovertitle rendered; default t0 */
    title?: string;
    size: { l: number; r: number; t: number; b: number; w: number; h: number };
    /** legend text measure (createLegendMeasurer) */
    measure: LegendMeasure;
    /** the chart's group title quirk state (UnifiedLegendInput.groupTitles) */
    groupTitles?: UnifiedGroupTitleState;
  };
}

export interface DrawHoverLabelsResult {
  layout: HoverLabelsLayout | null;
  unified: { entries: UnifiedHoverEntry[]; legend: UnifiedLegendLayout; transform: string } | null;
}

/** Remove the labels a previous call drew (g.axistext, g.hovertext, the unified g.legend). */
export function clearHoverLabels(container: Element): void {
  for (const c of Array.from(container.children)) {
    const cls = c.getAttribute('class') || '';
    if (/^(axistext|hovertext|legend)$/.test(cls)) c.remove();
  }
}

function ensureDefs(outer: Element): Element {
  const found = Array.from(outer.children).find((c) => c.tagName.toLowerCase() === 'defs');
  return found ?? el(outer.ownerDocument, 'defs', {}, outer);
}

const urlOf = (id: string, baseUrl = '') => 'url(' + baseUrl + '#' + id + ')';

/**
 * Draw the hover labels of one hover call into `container` (after removing
 * the previous ones): createHoverText, hoverAvoidOverlaps and
 * alignHoverText, or the unified box. Returns the layouts used.
 */
export function drawHoverLabels(opts: DrawHoverLabelsOptions): DrawHoverLabelsResult {
  const { container, hovermode } = opts;
  const doc = container.ownerDocument;
  clearHoverLabels(container);
  const defs = opts.defs ?? ensureDefs(opts.outer);
  for (const c of Array.from(defs.querySelectorAll('clipPath'))) if (c.id === 'clip' + opts.uid + 'commonlabel' + opts.ya._id) c.remove();
  if (!opts.points.length) return { layout: null, unified: null };
  const origin = () => opts.outer.getBoundingClientRect();
  const prepared = prepareHoverLabels(opts);
  const measures: HoverLabelMeasures = { labels: [] };

  // common label
  let commonEls: { g: SVGGElement; path: SVGPathElement; text: SVGTextElement } | null = null;
  if (prepared.showCommonLabel && prepared.common) {
    // after any spike lines, before the labels
    const g = el(doc, 'g', { class: 'axistext' }, container);
    const path = el(doc, 'path', {}, g);
    setStyle(path, 'stroke-width', '1px');
    const text = el(doc, 'text', {}, g);
    setStyle(path, 'fill', prepared.common.bgcolor);
    setStyle(path, 'stroke', prepared.common.stroke);
    applyFont(text, prepared.common.font);
    text.setAttribute('data-notex', '1');
    positionText(text, 0, 0);
    convertToTspans(text, String(prepared.t0));
    positionText(text, 0, 0);
    const box = boxOf(text, origin());
    const tspanWidths: number[] = [];
    if (hovermode === 'y') {
      // Drawing.tester widths of each tspan in the label font
      const tester = el(doc, 'text', {}, container);
      applyFont(tester, prepared.common.font);
      for (const s of Array.from(text.querySelectorAll('tspan'))) {
        tester.textContent = s.textContent;
        tspanWidths.push(tester.getBoundingClientRect().width);
      }
      tester.remove();
    }
    measures.common = { box, tspanWidths };
    commonEls = { g, path, text };
  }

  if (isUnifiedHover(hovermode)) {
    commonEls?.g.remove();
    const u = opts.unified;
    if (!u) return { layout: null, unified: null };
    const entries = unifiedHoverEntries(opts.points, hovermode, prepared.t0, u.hoversort);
    if (!entries.length) return { layout: null, unified: null };
    const legend = unifiedHoverLegend(
      { hovermode, hoverlabel: opts.hoverlabel, traceorder: u.traceorder, traces: u.traces, title: u.title ?? prepared.t0, entries, width: opts.width, height: opts.height, size: u.size, groupTitles: u.groupTitles },
      u.measure,
    );
    if (!legend) return { layout: null, unified: null };
    const g = drawUnifiedLegend(container, defs, legend, opts.uid, opts.baseUrl);
    const r = g.getBoundingClientRect();
    const pos = positionUnifiedHover(opts.points, hovermode, { width: r.width, height: r.height }, opts.xa, opts.ya, opts.width, opts.height);
    g.setAttribute('transform', pos.transform);
    return { layout: null, unified: { entries, legend, transform: pos.transform } };
  }

  // individual labels: create, fill, measure
  const els: { g: SVGGElement; rect: SVGRectElement | null; name: SVGTextElement | null; path: SVGPathElement; nums: SVGTextElement }[] = [];
  for (const L of prepared.labels) {
    const g = el(doc, 'g', { class: 'hovertext' }, container);
    let rect: SVGRectElement | null = el(doc, 'rect', {}, g);
    colorFill(rect, opts.bgColor, 0.8);
    let name: SVGTextElement | null = el(doc, 'text', { class: 'name' }, g);
    const path = el(doc, 'path', {}, g);
    setStyle(path, 'stroke-width', '1px');
    const nums = el(doc, 'text', { class: 'nums' }, g);
    applyFont(nums, { ...L.numsFont, color: undefined });
    applyFont(nums, L.numsFont);
    nums.setAttribute('data-notex', '1');
    positionText(nums, 0, 0);
    convertToTspans(nums, L.text);
    if (L.hasName) {
      applyFont(name, L.nameFont);
      name.setAttribute('data-notex', '1');
      positionText(name, 0, 0);
      convertToTspans(name, L.name);
    } else {
      name.remove();
      rect.remove();
      name = null;
      rect = null;
    }
    setStyle(path, 'fill', L.numsColor);
    setStyle(path, 'stroke', L.contrastColor);
    if (L.removed) g.remove();
    const o = origin();
    measures.labels.push({ nums: L.removed ? { width: 0, height: 0, top: 0 } : boxOf(nums, o), name: name ? boxOf(name, o) : null });
    els.push({ g, rect, name, path, nums });
  }

  const layout = layoutHoverLabels(opts, prepared, measures);

  if (commonEls && layout.common) {
    const c = layout.common;
    const { g, path, text } = commonEls;
    text.setAttribute('text-anchor', c.anchor);
    positionText(text, c.textX, c.textY);
    path.setAttribute('d', c.path);
    if (c.clipPath) {
      const id = 'clip' + opts.uid + 'commonlabel' + opts.ya._id;
      const cp = el(doc, 'clipPath', { id }, defs);
      el(doc, 'path', { d: c.clipPath }, cp);
      text.setAttribute('clip-path', urlOf(id, opts.baseUrl));
      const spans = Array.from(text.querySelectorAll('tspan'));
      c.tspanX.forEach((x, i) => {
        if (x !== null && spans[i]) spans[i].setAttribute('x', String(x));
      });
    }
    g.setAttribute('transform', 'translate(' + c.lx + ',' + c.ly + ')');
  }

  prepared.labels.forEach((L, i) => {
    const e = els[i];
    const geo = layout.geometry[i];
    if (!geo) {
      e.g.remove();
      return;
    }
    e.nums.setAttribute('text-anchor', geo.nums.anchor === L.anchor ? L.anchor : geo.nums.anchor);
    if (L.tx2width && e.name) e.name.setAttribute('text-anchor', L.anchor);
    e.g.setAttribute('transform', geo.transform);
    e.path.setAttribute('d', geo.path);
    positionText(e.nums, geo.nums.x, geo.nums.y);
    if (geo.name && e.name && e.rect) {
      positionText(e.name, geo.name.x, geo.name.y);
      e.rect.setAttribute('x', String(geo.rect!.x));
      e.rect.setAttribute('y', String(geo.rect!.y));
      e.rect.setAttribute('width', String(geo.rect!.width));
      e.rect.setAttribute('height', String(geo.rect!.height));
    }
  });
  return { layout, unified: null };
}

/** legend/draw.js drawOne with `_inHover` for the mock legend: no toggles, no pointer events, full height. */
function drawUnifiedLegend(container: SVGGElement, defs: Element, u: UnifiedLegendLayout, uid: string, baseUrl?: string): SVGGElement {
  const doc = container.ownerDocument;
  const { legend, layout } = u;
  const legendId = legend._id;
  const bw = legend.borderwidth;
  const clipId = 'hover' + uid;
  for (const c of Array.from(defs.querySelectorAll('clipPath'))) if (c.id === clipId) c.remove();

  const g = el(doc, 'g', { class: legendId }, container);
  const clipPath = el(doc, 'clipPath', { id: clipId }, defs);
  const clipRect = el(doc, 'rect', {}, clipPath);
  const bg = el(doc, 'rect', { class: 'bg', 'shape-rendering': 'crispEdges' }, g);
  const stroke = rgba(legend.bordercolor) ?? [0, 0, 0, 1];
  setStyle(bg, 'stroke', toCss([stroke[0], stroke[1], stroke[2], 1]));
  setStyle(bg, 'stroke-opacity', stroke[3]);
  colorFill(bg, legend.bgcolor);
  setStyle(bg, 'stroke-width', bw + 'px');
  const scrollBox = el(doc, 'g', { class: 'scrollbox' }, g);

  if (layout.title) {
    const t = layout.title;
    const titleEl = el(doc, 'text', { class: legendId + 'titletext', 'text-anchor': 'start' }, scrollBox);
    applyCssText(titleEl, legendTextStyle(t.font));
    titleEl.setAttribute('data-notex', 'true');
    convertToTspans(titleEl, t.text);
    positionText(titleEl, t.x, t.y);
    setStyle(titleEl, 'opacity', t.opacity);
  }
  const scrollBar = el(doc, 'rect', { class: 'scrollbar', rx: 20, ry: 3, width: 0, height: 0 }, g);
  colorFill(scrollBar, '#808BA4');

  let gradients: Element | null = null;
  const gradientUrl = (spec: NonNullable<LegendPathSpec['gradient']>): string => {
    if (!gradients) {
      gradients = Array.from(defs.children).find((c) => c.tagName.toLowerCase() === 'g' && c.classList.contains('gradients')) ?? el(doc, 'g', { class: 'gradients' }, defs);
    }
    const fullID = 'g' + uid + '-' + spec.id;
    for (const c of Array.from(gradients.children)) if (c.id === fullID) c.remove();
    const lg = el(doc, 'linearGradient', { x1: spec.x1, y1: spec.y1, x2: spec.x2, y2: spec.y2, gradientUnits: 'objectBoundingBox', id: fullID }, gradients);
    for (const s of spec.stops) el(doc, 'stop', { offset: s.offset, 'stop-color': s.color, 'stop-opacity': s.opacity }, lg);
    return urlOf(fullID, baseUrl);
  };

  const groupEls = layout.groupTransforms.map((tr) => {
    const ge = el(doc, 'g', { class: 'groups' }, scrollBox);
    if (tr !== null) ge.setAttribute('transform', tr);
    return ge;
  });
  layout.items.forEach((item, k) => {
    const tg = el(doc, 'g', { class: 'traces', transform: item.transform }, groupEls[item.group]);
    setStyle(tg, 'opacity', item.opacity);
    const text = el(doc, 'text', { class: legendId + 'text', 'text-anchor': 'start' }, tg);
    applyCssText(text, legendTextStyle(item.font));
    text.setAttribute('data-notex', 'true');
    convertToTspans(text, item.text);
    const right = u.rightAligned[k];
    if (right !== null) {
      text.setAttribute('text-anchor', 'end');
      positionText(text, right, item.textY);
    } else positionText(text, item.textX, item.textY);
    const st = item.style;
    const layers = el(doc, 'g', { class: 'layers' }, tg);
    if (st.layersOpacity !== undefined && st.layersOpacity !== null) setStyle(layers, 'opacity', st.layersOpacity);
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
      applyCssText(p, spec.style);
      if (spec.gradient) {
        setStyle(p, 'fill', gradientUrl(spec.gradient));
        setStyle(p, 'fill-opacity', undefined);
        p.classList.add('gradient_filled');
      }
    };
    if (st.fill) drawPath(st.fill, fillG);
    if (st.line) drawPath(st.line, linesG);
    for (const spec of st.points) drawPath(spec, pointsG);
  });

  // inHover: the full height, no scrollbar
  const set = (e: Element, r: { x: number; y: number; width: number; height: number }) => {
    e.setAttribute('x', String(r.x));
    e.setAttribute('y', String(r.y));
    e.setAttribute('width', String(r.width));
    e.setAttribute('height', String(r.height));
  };
  set(bg, { x: bw / 2, y: bw / 2, width: layout.width - bw, height: layout.height - bw });
  scrollBox.setAttribute('transform', '');
  set(clipRect, { x: bw, y: bw, width: layout.width - 2 * bw, height: layout.height - 2 * bw });
  scrollBox.setAttribute('clip-path', urlOf(clipId, baseUrl));
  set(scrollBar, { x: 0, y: 0, width: 0, height: 0 });
  return g;
}

function applyCssText(e: Element, css: string) {
  for (const decl of css.split(/;\s*/)) {
    const i = decl.indexOf(':');
    if (i > 0) setStyle(e, decl.slice(0, i).trim(), decl.slice(i + 1).trim());
  }
}

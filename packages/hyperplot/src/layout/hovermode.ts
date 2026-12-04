/**
 * Hover modes: which points a hover shows in hovermode 'x', 'y', 'closest',
 * 'x unified' and 'y unified', the order they come in, the event payload
 * geometry, and the layout / axis defaults behind them.
 *
 * Ported from plotly.js v4.3.1: src/components/fx/hover.js (_hover's point
 * search: hoverdistance limits, the per-trace pass, distance sort and
 * orderRangePoints, the category filter, spike point choice, the winner and
 * the second pass at its coordinates, the merge by trace, getCoord,
 * cleanPoint's posref and clamping, makeEventData's bbox / xPixel / yPixel,
 * hoverChanged, rotateLabels), src/components/fx/helpers.js,
 * src/components/fx/constants.js, src/components/fx/layout_attributes.js,
 * src/components/fx/layout_defaults.js, src/components/fx/hovermode_defaults.js,
 * src/components/fx/hoverlabel_defaults.js, src/components/fx/defaults.js,
 * src/plots/cartesian/layout_defaults.js (the spike attributes),
 * src/traces/scatter/hover.js, src/traces/scattergl/hover.js,
 * src/traces/scatter/calc.js (gaps), src/traces/scattergl/calc.js (the tree),
 * src/plots/cartesian/set_convert.js (toLog clipping),
 * src/traces/heatmap/hover.js and src/lib/search.js (findBin). plotly.js is
 * Copyright (c) Plotly, Inc. and released under the MIT license.
 * scatterglTreeRank ports the range order of @plotly/point-cluster 3.1.9
 * (quad.js, with parse-rect 1.2.0 and array-bounds 1.0.1), Copyright (c) 2017
 * Dmitry Ivanov, released under the MIT license.
 *
 * Worker-safe: no DOM. The search runs against a `query` callback (one call
 * per trace and pass, like Plotly's trace module hoverPoints), so the data can
 * stay where it lives (the render worker). Reference queries for scatter,
 * scattergl and heatmap traces work on typed arrays in linearised ("l")
 * coordinates, scan without allocating, and take an optional sorted index for
 * an O(log n) search on large traces. Gaps are NaN / null / undefined or the
 * ±3e38 sentinel and never match (on log axes, values <= 0 are -Infinity and
 * not gaps: see ScatterHoverTrace.xClip).
 *
 * Not ported: period-aligned traces (x/yperiodalignment), error bars (their
 * label suffix and the +1 distance penalty), box / violin / ohlc multi-point
 * traces (the merge by point key is here, their hoverPoints are not),
 * hoversubplots 'axis' and overlaying subplots (one subplot), user-called
 * Fx.hover with point arrays, MathJax. zorder: the caller passes `traces`
 * already sorted by zorder.
 */

// ---------------------------------------------------------------- constants (fx/constants.js)

/** Hover labels for multiple horizontal bars get tilted by this angle. */
export const YANGLE = 60;
/** Pixel size of hover arrows. */
export const HOVERARROWSIZE = 6;
/** Pixels of padding around hover text. */
export const HOVERTEXTPAD = 3;
export const HOVERFONTSIZE = 13;
export const HOVERFONT = 'Arial, sans-serif';
/** Minimum time (ms) between hover calls (Plotly throttles fx.hover). */
export const HOVERMINTIME = 50;

// ---------------------------------------------------------------- modes (fx/helpers.js)

export const HOVERMODES = ['x', 'y', 'closest', false, 'x unified', 'y unified'] as const;
export type HoverModeSetting = (typeof HOVERMODES)[number];
export type HoverMode = Exclude<HoverModeSetting, false>;
export type UnifiedHoverMode = 'x unified' | 'y unified';
/** What a trace is asked for: unified modes search like their letter. */
export type QueryMode = 'x' | 'y' | 'closest';
export type HoverSort = 'trace' | 'value descending' | 'value ascending';
export const HOVERSORTS: readonly HoverSort[] = ['trace', 'value descending', 'value ascending'];

export function isUnifiedHover(mode: unknown): mode is UnifiedHoverMode {
  return mode === 'x unified' || mode === 'y unified';
}
export function isXYHover(mode: unknown): mode is 'x' | 'y' {
  return mode === 'x' || mode === 'y';
}
/** _hover's `_mode`: the letter for unified modes. */
export function queryMode(mode: HoverMode): QueryMode {
  return isUnifiedHover(mode) ? (mode.charAt(0) as 'x' | 'y') : mode;
}

// ---------------------------------------------------------------- coerce helpers (lib/coerce.js)

type Obj = Record<string, any>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v);
/** fast-isnumeric for numbers and numeric strings */
function isNumeric(v: unknown): boolean {
  if (typeof v === 'number') return v - v < 1;
  if (typeof v === 'string') {
    const s = v.trim();
    return s !== '' && Number.isFinite(Number(s));
  }
  return false;
}
function cEnum<T>(v: unknown, values: readonly T[], dflt: T): T {
  return values.indexOf(v as T) !== -1 ? (v as T) : dflt;
}
function cBool(v: unknown, dflt: boolean): boolean {
  return v === true || v === false ? v : dflt;
}
function cNum(v: unknown, dflt: number, min?: number, max?: number): number {
  if (!isNumeric(v) || (min !== undefined && Number(v) < min) || (max !== undefined && Number(v) > max)) return dflt;
  return Number(v);
}
/** 'integer' valType (extras are returned as-is) */
function cInt<D>(v: unknown, dflt: D, min?: number, max?: number, extras: readonly unknown[] = []): number | D {
  if (extras.indexOf(v) !== -1) return v as D;
  if ((v as number) % 1 || !isNumeric(v) || (min !== undefined && Number(v) < min) || (max !== undefined && Number(v) > max)) return dflt;
  return Number(v);
}
function cStr(v: unknown, dflt: string, noBlank = false, strict = false): string {
  if (typeof v !== 'string') return !strict && typeof v === 'number' ? String(v) : dflt;
  return noBlank && !v ? dflt : v;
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

/**
 * CSS colour parsing as plotly.js 4 does it (culori's parse): hex with a
 * leading '#', rgb[a], hsl[a], hwb, the 148 CSS named colours and
 * 'transparent', case-insensitive. Modern formats (lab, lch, oklab, oklch,
 * color()) are valid here but not converted (see parseCss). Unknown names,
 * hsv() and bare hex are invalid, so they fall back to the default.
 * DOM-free (this module may run in the worker).
 */
const NAMED_SRC =
  'aliceblue:f0f8ff antiquewhite:faebd7 aqua:00ffff aquamarine:7fffd4 azure:f0ffff beige:f5f5dc bisque:ffe4c4 ' +
  'black:000000 blanchedalmond:ffebcd blue:0000ff blueviolet:8a2be2 brown:a52a2a burlywood:deb887 ' +
  'cadetblue:5f9ea0 chartreuse:7fff00 chocolate:d2691e coral:ff7f50 cornflowerblue:6495ed cornsilk:fff8dc ' +
  'crimson:dc143c cyan:00ffff darkblue:00008b darkcyan:008b8b darkgoldenrod:b8860b darkgray:a9a9a9 ' +
  'darkgreen:006400 darkgrey:a9a9a9 darkkhaki:bdb76b darkmagenta:8b008b darkolivegreen:556b2f darkorange:ff8c00 ' +
  'darkorchid:9932cc darkred:8b0000 darksalmon:e9967a darkseagreen:8fbc8f darkslateblue:483d8b ' +
  'darkslategray:2f4f4f darkslategrey:2f4f4f darkturquoise:00ced1 darkviolet:9400d3 deeppink:ff1493 ' +
  'deepskyblue:00bfff dimgray:696969 dimgrey:696969 dodgerblue:1e90ff firebrick:b22222 floralwhite:fffaf0 ' +
  'forestgreen:228b22 fuchsia:ff00ff gainsboro:dcdcdc ghostwhite:f8f8ff gold:ffd700 goldenrod:daa520 gray:808080 ' +
  'green:008000 greenyellow:adff2f grey:808080 honeydew:f0fff0 hotpink:ff69b4 indianred:cd5c5c indigo:4b0082 ' +
  'ivory:fffff0 khaki:f0e68c lavender:e6e6fa lavenderblush:fff0f5 lawngreen:7cfc00 lemonchiffon:fffacd ' +
  'lightblue:add8e6 lightcoral:f08080 lightcyan:e0ffff lightgoldenrodyellow:fafad2 lightgray:d3d3d3 ' +
  'lightgreen:90ee90 lightgrey:d3d3d3 lightpink:ffb6c1 lightsalmon:ffa07a lightseagreen:20b2aa ' +
  'lightskyblue:87cefa lightslategray:778899 lightslategrey:778899 lightsteelblue:b0c4de lightyellow:ffffe0 ' +
  'lime:00ff00 limegreen:32cd32 linen:faf0e6 magenta:ff00ff maroon:800000 mediumaquamarine:66cdaa ' +
  'mediumblue:0000cd mediumorchid:ba55d3 mediumpurple:9370db mediumseagreen:3cb371 mediumslateblue:7b68ee ' +
  'mediumspringgreen:00fa9a mediumturquoise:48d1cc mediumvioletred:c71585 midnightblue:191970 mintcream:f5fffa ' +
  'mistyrose:ffe4e1 moccasin:ffe4b5 navajowhite:ffdead navy:000080 oldlace:fdf5e6 olive:808000 olivedrab:6b8e23 ' +
  'orange:ffa500 orangered:ff4500 orchid:da70d6 palegoldenrod:eee8aa palegreen:98fb98 paleturquoise:afeeee ' +
  'palevioletred:db7093 papayawhip:ffefd5 peachpuff:ffdab9 peru:cd853f pink:ffc0cb plum:dda0dd powderblue:b0e0e6 ' +
  'purple:800080 rebeccapurple:663399 red:ff0000 rosybrown:bc8f8f royalblue:4169e1 saddlebrown:8b4513 ' +
  'salmon:fa8072 sandybrown:f4a460 seagreen:2e8b57 seashell:fff5ee sienna:a0522d silver:c0c0c0 skyblue:87ceeb ' +
  'slateblue:6a5acd slategray:708090 slategrey:708090 snow:fffafa springgreen:00ff7f steelblue:4682b4 tan:d2b48c ' +
  'teal:008080 thistle:d8bfd8 tomato:ff6347 turquoise:40e0d0 violet:ee82ee wheat:f5deb3 white:ffffff ' +
  'whitesmoke:f5f5f5 yellow:ffff00 yellowgreen:9acd32';
let NAMED: Map<string, number> | null = null;
function named(name: string): number | undefined {
  if (!NAMED) {
    NAMED = new Map();
    for (const e of NAMED_SRC.split(' ')) NAMED.set(e.slice(0, e.indexOf(':')), parseInt(e.slice(e.indexOf(':') + 1), 16));
  }
  return NAMED.get(name);
}
const MODERN_COLOR = /^(lab|lch|oklab|oklch|color)\(.*\)$/;

function parseAngle(t: string): number {
  const m = /^([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)(deg|grad|rad|turn)?$/.exec(t);
  if (!m) return NaN;
  const v = parseFloat(m[1]);
  return m[2] === 'grad' ? v * 0.9 : m[2] === 'rad' ? (v * 180) / Math.PI : m[2] === 'turn' ? v * 360 : v;
}
function parseAlpha(t: string | undefined): number {
  if (t === undefined) return 1;
  const m = /^([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)(%)?$/.exec(t);
  if (!m) return NaN;
  return m[2] ? parseFloat(m[1]) / 100 : parseFloat(m[1]);
}
function parsePct(t: string): number {
  const m = /^([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)%$/.exec(t);
  return m ? parseFloat(m[1]) / 100 : NaN;
}
function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  h = ((h % 360) + 360) % 360;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))) * 255;
  };
  return [f(0), f(8), f(4)];
}

/**
 * Colour string to [r, g, b (0..255), a], or null when it is not a CSS colour
 * (or is a modern format that needs a browser to convert).
 */
function parseCss(c: string): [number, number, number, number] | null {
  const s = c.trim().toLowerCase();
  if (!s) return null;
  if (s[0] === '#') {
    let h = s.slice(1);
    if (!/^[0-9a-f]+$/.test(h) || [3, 4, 6, 8].indexOf(h.length) === -1) return null;
    if (h.length <= 4) h = h.split('').map((ch) => ch + ch).join('');
    const n = parseInt(h.slice(0, 6), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, h.length === 8 ? parseInt(h.slice(6), 16) / 255 : 1];
  }
  if (s === 'transparent') return [0, 0, 0, 0];
  const fn = /^([a-z]+)\(\s*(.*?)\s*\)$/.exec(s);
  if (!fn) {
    const n = named(s);
    return n === undefined ? null : [(n >> 16) & 255, (n >> 8) & 255, n & 255, 1];
  }
  const name = fn[1];
  // legacy 'a, b, c, d' or modern 'a b c / d'
  const slash = fn[2].split('/');
  if (slash.length > 2) return null;
  let parts: string[];
  let alpha: string | undefined;
  if (slash.length === 2) {
    parts = slash[0].trim().split(/\s+|\s*,\s*/).filter(Boolean);
    alpha = slash[1].trim();
  } else {
    parts = fn[2].split(/\s*,\s*|\s+/).filter(Boolean);
    if (parts.length === 4) alpha = parts.pop();
  }
  if (parts.length !== 3) return null;
  let rgb: [number, number, number];
  if (name === 'rgb' || name === 'rgba') {
    const ch = (t: string) => {
      const p = parsePct(t);
      if (p === p) return p * 255;
      return /^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/.test(t) ? parseFloat(t) : NaN;
    };
    rgb = [ch(parts[0]), ch(parts[1]), ch(parts[2])];
  } else if (name === 'hsl' || name === 'hsla') {
    const sat = parsePct(parts[1]);
    const lig = parsePct(parts[2]);
    rgb = hslToRgb(parseAngle(parts[0]), sat, lig);
  } else if (name === 'hwb') {
    const w = parsePct(parts[1]);
    const bl = parsePct(parts[2]);
    const base = hslToRgb(parseAngle(parts[0]), 1, 0.5);
    const sum = w + bl;
    const ww = sum > 1 ? w / sum : w;
    const bb = sum > 1 ? bl / sum : bl;
    rgb = [base[0] * (1 - ww - bb) + ww * 255, base[1] * (1 - ww - bb) + ww * 255, base[2] * (1 - ww - bb) + ww * 255];
  } else return null;
  const a = parseAlpha(alpha);
  if (rgb.some((v) => v !== v) || a !== a) return null;
  return [rgb[0], rgb[1], rgb[2], Math.max(0, Math.min(1, a))];
}

export function isColorString(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  const s = v.trim().toLowerCase();
  if (!s) return false;
  return parseCss(s) !== null || MODERN_COLOR.test(s);
}
function cColor(v: unknown, dflt: string | undefined): string | undefined {
  return isColorString(v) ? v : dflt;
}

// ---------------------------------------------------------------- fonts (plots/font_attributes.js, Lib.coerceFont)

export interface HoverFont {
  family: string;
  size: number;
  /** no default: undefined lets each label use its contrast colour */
  color?: string;
  weight: number | 'normal' | 'bold';
  style: string;
  variant: string;
  lineposition: string;
  textcase: string;
  shadow: string;
}

const VARIANTS = ['normal', 'small-caps', 'all-small-caps', 'all-petite-caps', 'petite-caps', 'unicase'];

/** Lib.coerceFont against `d` (font attribute defaults fill what `d` leaves out). */
function coerceFont(fIn: unknown, d: Partial<HoverFont>, base: { family: string; size: number }): HoverFont {
  const f = isObj(fIn) ? fIn : {};
  return {
    family: cStr(f.family, d.family ?? base.family, true, true),
    size: cNum(f.size, d.size ?? base.size, 1),
    color: cColor(f.color, d.color),
    weight: cInt(f.weight, d.weight ?? 'normal', 1, 1000, ['normal', 'bold']) as HoverFont['weight'],
    style: cEnum(f.style, ['normal', 'italic'], d.style ?? 'normal'),
    variant: cEnum(f.variant, VARIANTS, d.variant ?? 'normal'),
    lineposition: cFlaglist(f.lineposition, ['under', 'over', 'through'], ['none'], d.lineposition ?? 'none'),
    textcase: cEnum(f.textcase, ['normal', 'word caps', 'upper', 'lower'], d.textcase ?? 'normal'),
    shadow: cStr(f.shadow, d.shadow ?? 'none'),
  };
}

// ---------------------------------------------------------------- defaults (fx/layout_defaults.js, hoverlabel_defaults.js, defaults.js)

export interface FullHoverLabel {
  bgcolor?: string;
  bordercolor?: string;
  font: HoverFont;
  namelength: number;
  showarrow: boolean;
  align: 'left' | 'right' | 'auto';
  /** layout only: unified hover group titles */
  grouptitlefont?: HoverFont;
}

export interface HoverDefaultsContext {
  /** fullLayout.font */
  font: { family: string; size: number; color: string } & Partial<HoverFont>;
  /** fullLayout.paper_bgcolor */
  paper_bgcolor: string;
  /** fullLayout.legend when Plotly keeps one (the legend is shown): unified hover inherits from it */
  legend?: { font: { family: string; size: number; color: string } & Partial<HoverFont>; bgcolor: string; bordercolor: string } | null;
}

export interface HoverLayoutDefaults {
  hovermode: HoverModeSetting;
  /** only coerced when hovermode is truthy (Plotly leaves them out otherwise) */
  hoverdistance?: number;
  spikedistance?: number;
  /** only coerced in unified modes */
  hoversort?: HoverSort;
  /** fullLayout.hoverlabel */
  hoverlabel: FullHoverLabel;
  /**
   * layout.hoverlabel as plots.supplyLayoutGlobalDefaults leaves it, before
   * the unified-hover inheritance: what traces inherit (fx/defaults.js runs
   * between the two).
   */
  traceHoverlabel: FullHoverLabel;
}

interface HoverLabelOpts {
  bgcolor?: string;
  bordercolor?: string;
  namelength?: number;
  showarrow?: boolean;
  align?: FullHoverLabel['align'];
  font?: Partial<HoverFont>;
}

/** hoverlabel_defaults.js once the unified inheritance (if any) is in `opts`. */
function hoverLabelFrom(hlIn: Obj, opts: HoverLabelOpts): FullHoverLabel {
  return {
    bgcolor: cColor(hlIn.bgcolor, opts.bgcolor),
    bordercolor: cColor(hlIn.bordercolor, opts.bordercolor),
    namelength: cInt(hlIn.namelength, opts.namelength ?? 15, -1) as number,
    showarrow: cBool(hlIn.showarrow, opts.showarrow ?? true),
    font: coerceFont(hlIn.font, opts.font ?? {}, { family: HOVERFONT, size: HOVERFONTSIZE }),
    align: cEnum(hlIn.align, ['left', 'right', 'auto'] as const, opts.align ?? 'auto'),
  };
}

/**
 * Color.combine as a string (culori formatRgb): `front` composited over
 * `back`. A colour that is valid but needs a browser to convert (lab, oklch,
 * color()) is returned unchanged when it is the front colour; as back colour
 * it counts as white. Callers with a DOM should prefer util/color.
 */
export function combineCss(front: string, back: string): string {
  const f = parseCss(front);
  if (!f) return isColorString(front) ? front : 'rgb(0, 0, 0)';
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  if (f[3] >= 1) return `rgb(${clamp(f[0])}, ${clamp(f[1])}, ${clamp(f[2])})`;
  // an invalid back colour is opaque black in Plotly's parse; a modern one needs a browser (white here)
  const b = parseCss(back) ?? (isColorString(back) ? [255, 255, 255, 1] : [0, 0, 0, 1]);
  const ba = b[3];
  const over = (fv: number, bv: number) => (ba >= 1 ? bv / 255 : 1 - ba + (bv / 255) * ba) * (1 - f[3]) * 255 + fv * f[3];
  return `rgb(${clamp(over(f[0], b[0]))}, ${clamp(over(f[1], b[1]))}, ${clamp(over(f[2], b[2]))})`;
}

/**
 * fx/layout_defaults.js + hovermode_defaults.js + hoverlabel_defaults.js:
 * hovermode, hoverdistance / spikedistance (only with a hovermode),
 * hoversort (unified only) and hoverlabel (which in unified modes inherits
 * font / bgcolor / bordercolor from the legend, or the layout font and
 * paper colour when there is no legend).
 */
export function supplyHoverDefaults(layoutIn: unknown, ctx: HoverDefaultsContext): HoverLayoutDefaults {
  const lin: Obj = isObj(layoutIn) ? layoutIn : {};
  const hlIn: Obj = isObj(lin.hoverlabel) ? lin.hoverlabel : {};
  const hovermode = cEnum<HoverModeSetting>(lin.hovermode, HOVERMODES, 'closest');
  const traceHoverlabel = hoverLabelFrom(hlIn, {});
  const out: HoverLayoutDefaults = { hovermode, hoverlabel: traceHoverlabel, traceHoverlabel };
  if (hovermode) {
    out.hoverdistance = cInt(lin.hoverdistance, 20, -1) as number;
    out.spikedistance = cInt(lin.spikedistance, -1, -1) as number;
    if (isUnifiedHover(hovermode)) out.hoversort = cEnum(lin.hoversort, HOVERSORTS, 'trace');
  }
  const opts: HoverLabelOpts = {};
  if (isUnifiedHover(hovermode)) {
    const src = ctx.legend ? ctx.legend.font : ctx.font;
    opts.font = { size: src.size, family: src.family, color: src.color, weight: src.weight, style: src.style, variant: src.variant };
    if (ctx.legend) {
      opts.bgcolor = combineCss(ctx.legend.bgcolor, ctx.paper_bgcolor);
      opts.bordercolor = ctx.legend.bordercolor;
    } else {
      opts.bgcolor = ctx.paper_bgcolor;
    }
  }
  const hoverlabel = hoverLabelFrom(hlIn, opts);
  hoverlabel.grouptitlefont = coerceFont(hlIn.grouptitlefont, hoverlabel.font, { family: HOVERFONT, size: HOVERFONTSIZE });
  out.hoverlabel = hoverlabel;
  return out;
}

/** A trace attribute that accepts a per-point array (arrayOk). */
type PerPoint<T> = T | ArrayLike<unknown>;

/**
 * A trace's hoverlabel: like FullHoverLabel, but the arrayOk attributes
 * (bgcolor, bordercolor, namelength, align, font.*) may hold a per-point
 * array, kept as given (Plotly's coerce does not validate the elements).
 * Pick a point's values with `hoverLabelAt`.
 */
export interface TraceHoverLabel {
  bgcolor?: PerPoint<string>;
  bordercolor?: PerPoint<string>;
  namelength: PerPoint<number>;
  showarrow: boolean;
  align: PerPoint<FullHoverLabel['align']>;
  font: { [K in keyof HoverFont]: PerPoint<NonNullable<HoverFont[K]>> | undefined };
}

const isPerPoint = (v: unknown): v is ArrayLike<unknown> => Array.isArray(v) || ArrayBuffer.isView(v);

/**
 * fx/defaults.js: a trace's hoverlabel, inheriting `traceHoverlabel` (see
 * HoverLayoutDefaults); namelength defaults to -1 on hovertemplate traces.
 * Array values of the arrayOk attributes are kept (see TraceHoverLabel).
 */
export function supplyTraceHoverLabelDefaults(traceIn: unknown, layoutHoverlabel: FullHoverLabel, hasHovertemplate: boolean): TraceHoverLabel {
  const tin: Obj = isObj(traceIn) ? traceIn : {};
  const hlIn: Obj = isObj(tin.hoverlabel) ? tin.hoverlabel : {};
  const out: TraceHoverLabel = hoverLabelFrom(hlIn, {
    bgcolor: layoutHoverlabel.bgcolor,
    bordercolor: layoutHoverlabel.bordercolor,
    namelength: hasHovertemplate ? -1 : layoutHoverlabel.namelength,
    showarrow: layoutHoverlabel.showarrow,
    align: layoutHoverlabel.align,
    font: layoutHoverlabel.font,
  });
  for (const k of ['bgcolor', 'bordercolor', 'namelength', 'align'] as const) {
    if (isPerPoint(hlIn[k])) (out as unknown as Obj)[k] = hlIn[k];
  }
  const fIn: Obj = isObj(hlIn.font) ? hlIn.font : {};
  for (const k of ['family', 'size', 'color', 'weight', 'style', 'variant', 'lineposition', 'textcase', 'shadow'] as const) {
    if (isPerPoint(fIn[k])) (out.font as unknown as Obj)[k] = fIn[k];
  }
  return out;
}

/** Hover label fields of one point, named as the hoverlabels.ts point input (cleanPoint's fill). */
export interface HoverLabelPoint {
  bgcolor?: string;
  borderColor?: string;
  fontFamily?: string;
  fontSize?: number;
  fontColor?: string;
  fontWeight?: number | string;
  fontStyle?: string;
  fontVariant?: string;
  nameLength?: number;
  textAlign?: 'left' | 'right' | 'auto';
}

/**
 * cleanPoint's fill() for the hoverlabel attributes: a scalar trace value
 * applies to every point; an array gives the element at the point
 * (`pointNumber`, or [i, j] for 2D arrays: Lib.castOption), and a hole
 * (undefined, null, '', NaN, false; 0 counts) leaves the field unset so the
 * label uses its own default colours / font. A scalar that is falsy and not
 * 0 is unset too. With `gl` (scattergl's calcHover builds a fake point that
 * copies only bgcolor, bordercolor, font size/family/color and namelength),
 * array weight / style / variant / align are left unset, as in Plotly.
 */
export function hoverLabelAt(hl: TraceHoverLabel, pointNumber: number | [number, number], gl = false): HoverLabelPoint {
  const pass = (v: unknown) => !!v || (typeof v === 'number' && v === 0);
  const pick = (v: unknown): unknown => {
    if (!isPerPoint(v)) return v;
    if (Array.isArray(pointNumber)) {
      const row = (v as ArrayLike<unknown>)[pointNumber[0]];
      return isPerPoint(row) ? row[pointNumber[1]] : (v as ArrayLike<unknown>)[pointNumber as unknown as number];
    }
    return v[pointNumber];
  };
  const out: Obj = {};
  const fill = (key: string, v: unknown) => {
    const val = pick(v);
    if (pass(val)) out[key] = val;
  };
  fill('bgcolor', hl.bgcolor);
  fill('borderColor', hl.bordercolor);
  fill('fontFamily', hl.font.family);
  fill('fontSize', hl.font.size);
  fill('fontColor', hl.font.color);
  const skip = (v: unknown) => gl && isPerPoint(v) ? undefined : v;
  fill('fontWeight', skip(hl.font.weight));
  fill('fontStyle', skip(hl.font.style));
  fill('fontVariant', skip(hl.font.variant));
  fill('nameLength', hl.namelength);
  fill('textAlign', skip(hl.align));
  return out as HoverLabelPoint;
}

export interface AxisSpikes {
  showspikes: boolean;
  spikecolor?: string;
  spikethickness?: number;
  spikedash?: string;
  /** flaglist of toaxis / across / marker */
  spikemode?: string;
  spikesnap?: 'data' | 'cursor' | 'hovered data';
}

/**
 * plots/cartesian/layout_defaults.js: the spike attributes of one axis. In
 * unified modes the hovermode's axis shows spikes by default (axis colour,
 * 1.5px, dotted, across); elsewhere setting any spike attribute turns them on.
 */
export function supplyAxisSpikeDefaults(axisIn: unknown, letter: 'x' | 'y', axisColor: string, hovermode: HoverModeSetting): AxisSpikes {
  const a: Obj = isObj(axisIn) ? axisIn : {};
  const unified = isUnifiedHover(hovermode);
  const unifiedSpike = unified && letter === (hovermode as string).charAt(0);
  // coerce2: the coerced value when the user gave one, else false
  const given = (k: string) => a[k] !== undefined && a[k] !== null;
  const spikecolor = cColor(a.spikecolor, unified ? axisColor : undefined);
  const spikethickness = cNum(a.spikethickness, unified ? 1.5 : 3);
  const spikedash = cStr(a.spikedash, unified ? 'dot' : 'dash');
  const spikemode = cFlaglist(a.spikemode, ['toaxis', 'across', 'marker'], [], unified ? 'across' : 'toaxis');
  const spikesnap = cEnum(a.spikesnap, ['data', 'cursor', 'hovered data'] as const, 'hovered data');
  const show = cBool(
    a.showspikes,
    unifiedSpike ||
      (given('spikecolor') && !!spikecolor) ||
      (given('spikethickness') && !!spikethickness) ||
      (given('spikedash') && !!spikedash) ||
      (given('spikemode') && !!spikemode) ||
      (given('spikesnap') && !!spikesnap),
  );
  if (!show) return { showspikes: false };
  const out: AxisSpikes = { showspikes: true, spikethickness, spikedash, spikemode, spikesnap };
  if (spikecolor !== undefined) out.spikecolor = spikecolor;
  return out;
}

// ---------------------------------------------------------------- the search (fx/hover.js _hover)

/** A hover point as a trace's hoverPoints returns it (plus what the label and event code reads). */
export interface HoverCandidate {
  /** trace index (curveNumber) */
  trace: number;
  /** trace type: 'scatter', 'scattergl' and 'splom' points win the spike line in x / y modes */
  type: string;
  /** point number; heatmap: [row, col] */
  index: number | [number, number];
  /** pixel distance (or pseudo-distance) the points are ranked by */
  distance: number;
  /** distance as if in closest mode; Infinity for no spike */
  spikeDistance: number;
  /** the label's target box in px relative to the axes (unclamped until cleanHoverGeometry) */
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  /** calc / linearised coordinates the labels are formatted from */
  xLabelVal?: number;
  yLabelVal?: number;
  /** a spike position other than the box centre */
  xSpike?: number;
  ySpike?: number;
  /** hover colour (get_trace_color): the spike line's default colour */
  color?: string;
  /** cleanPoint's label reference position: the box centre on the label stacking axis, before clamping */
  posref?: number;
  /** trace.orientation === 'h' (closest mode then stacks labels along x) */
  horizontal?: boolean;
  /** orderRangePoints: period-aligned traces sort after points, bar-like / box-violin traces last */
  rangeOrder?: 'period' | 'last';
  /** box / violin / ohlc / candlestick: several points per trace (merged by point key, not by trace) */
  multi?: boolean;
  /** hoverDataKey parts for multi-point traces */
  name?: string;
  attr?: string;
}

export interface HoverQueryLimits {
  /** the distance to beat: min(best so far in closest mode, hoverdistance) (Plotly's pointData.distance) */
  distance: number;
  /** hoverdistance (-1 as Infinity): the distance area traces such as heatmaps report */
  maxHoverDistance: number;
  /** spikedistance (-1 as Infinity) */
  maxSpikeDistance: number;
}

/**
 * One trace's hoverPoints: its point closest to (xval, yval) in `mode`, with
 * `distance <= limits.distance` (ties to the later point), or nothing.
 */
export type HoverQuery<P extends HoverCandidate> = (
  trace: number,
  xval: number,
  yval: number,
  mode: QueryMode,
  limits: HoverQueryLimits,
) => P | readonly P[] | null | undefined;

/** The axis fields the search reads. */
export interface HoverAxisInfo {
  /** 'linear' | 'log' | 'date' | 'category' | 'multicategory' */
  type: string;
  _offset: number;
  _length: number;
  showspikes?: boolean;
  spikesnap?: string;
}

export interface SpikePoint {
  /** px relative to the axes */
  x: number;
  y: number;
  distance: number;
  spikeDistance: number;
  curveNumber: number;
  color?: string;
  pointNumber: number | [number, number];
}

export interface SelectHoverInput<P extends HoverCandidate> {
  hovermode: HoverMode;
  /** cursor in calc coordinates (xaxis.p2c(xpx)): linearised values for Hyperplot's worker */
  xval: number;
  yval: number;
  /** layout.hoverdistance / spikedistance (-1: no limit) */
  hoverdistance: number;
  spikedistance: number;
  /**
   * Plotly's searchData: every trace on the subplot whose full hoverinfo is
   * not 'skip', whatever its visibility (visible: false traces keep their
   * axes but never get a coerced hoverinfo, so they count; empty traces
   * count), stably sorted by zorder. `searched` (its length) decides
   * rotateLabels in hovermode y. The query returns nothing for traces that
   * are not visible === true or have no points.
   */
  traces: readonly number[];
  xaxis: HoverAxisInfo;
  yaxis: HoverAxisInfo;
  query: HoverQuery<P>;
  /**
   * getCoord: where the second pass searches for a winning point. Default:
   * its x/yLabelVal (what getCoord's c2d / d2c round trip comes back to).
   */
  coord?: (letter: 'x' | 'y', winner: P) => number;
}

export interface HoverSelection<P extends HoverCandidate> {
  /** the hover points, in label / event order (gd._hoverdata) */
  points: P[];
  /** the first pass's winner (x / y / unified modes); else points[0] */
  winner: P | undefined;
  /** traces searched (searchData.length, hidden traces included): rotateLabels reads it */
  searched: number;
  /** spike line targets: hLinePoint (to the y axis) and vLinePoint (to the x axis) */
  spikes: { h: SpikePoint | null; v: SpikePoint | null };
}

function constrain(v: number, v0: number, v1: number): number {
  return v0 > v1 ? Math.max(v1, Math.min(v0, v)) : Math.max(v0, Math.min(v1, v));
}

/**
 * cleanPoint's geometry: posref (centre on the label stacking axis, before
 * clamping) and the label box clamped to the plot area.
 */
export function cleanHoverGeometry<P extends HoverCandidate>(d: P, hovermode: HoverMode, xa: HoverAxisInfo, ya: HoverAxisInfo): P {
  d.posref = hovermode === 'y' || (hovermode === 'closest' && d.horizontal) ? xa._offset + (d.x0 + d.x1) / 2 : ya._offset + (d.y0 + d.y1) / 2;
  d.x0 = constrain(d.x0, 0, xa._length);
  d.x1 = constrain(d.x1, 0, xa._length);
  d.y0 = constrain(d.y0, 0, ya._length);
  d.y1 = constrain(d.y1, 0, ya._length);
  return d;
}

/** orderRangePoints: points first, then period-aligned traces, then bar-like and box-violin traces. */
function orderRangePoints<P extends HoverCandidate>(hoverData: P[]): P[] {
  const first: P[] = [];
  const second: P[] = [];
  const last: P[] = [];
  for (const d of hoverData) {
    if (d.rangeOrder === 'last') last.push(d);
    else if (d.rangeOrder === 'period') second.push(d);
    else first.push(d);
  }
  return first.concat(second, last);
}

const SCATTER_TYPES: Record<string, true> = { scatter: true, scattergl: true, splom: true };
const isCategory = (ax: HoverAxisInfo) => ax.type === 'category' || ax.type === 'multicategory';
const finite = (v: unknown): v is number => typeof v === 'number' && v - v === 0;

function fillSpikePoint(p: HoverCandidate | null): SpikePoint | null {
  if (!p) return null;
  return {
    x: p.xSpike !== undefined ? p.xSpike : (p.x0 + p.x1) / 2,
    y: p.ySpike !== undefined ? p.ySpike : (p.y0 + p.y1) / 2,
    distance: p.distance,
    spikeDistance: p.spikeDistance,
    curveNumber: p.trace,
    color: p.color,
    pointNumber: p.index,
  };
}

/** selectClosestPoint (one subplot, so no axis filter) */
function selectClosestPoint<P extends HoverCandidate>(pts: readonly P[], spikedistance: number, spikeOnWinning: boolean): P | null {
  let result: P | null = null;
  let minDistance = Infinity;
  for (let i = 0; i < pts.length; i++) {
    let d = pts[i].spikeDistance;
    if (spikeOnWinning && i === 0) d = -Infinity;
    if (d <= minDistance && d <= spikedistance) {
      result = pts[i];
      minDistance = d;
    }
  }
  return result;
}

/** hoverDataKey for multi-point traces */
function pointKey(d: HoverCandidate): string {
  return [d.trace, String(d.index), d.x0, d.y0, d.name, d.attr].join(',');
}

/**
 * _hover's point search for one subplot. First pass: each trace's closest
 * point in the mode's sense (closest mode keeps only the best so far); the
 * points are sorted by distance (stable) and, on a category axis, cut to the
 * category under the cursor. In x / y (and unified) modes the first point
 * wins and every trace is searched again at the winner's coordinates; the
 * winner stays first and each other trace keeps its closer point. Spike
 * targets are chosen as Plotly does (the winner in x / y modes).
 */
export function selectHoverPoints<P extends HoverCandidate>(input: SelectHoverInput<P>): HoverSelection<P> {
  const { hovermode, xaxis: xa, yaxis: ya, query } = input;
  const hoverdistance = input.hoverdistance === -1 ? Infinity : input.hoverdistance;
  const spikedistance = input.spikedistance === -1 ? Infinity : input.spikedistance;
  const mode = queryMode(hovermode);
  const letter = mode === 'closest' ? 'c' : mode;
  const canSpikeToNonHovered = !!((xa.showspikes && xa.spikesnap !== 'hovered data') || (ya.showspikes && ya.spikesnap !== 'hovered data'));
  const spikes: { h: SpikePoint | null; v: SpikePoint | null } = { h: null, v: null };

  let hoverData: P[] = [];
  let distance = Infinity;

  const asList = (r: P | readonly P[] | null | undefined): readonly P[] => (!r ? [] : Array.isArray(r) ? r : [r as P]);

  const findHoverPoints = (xval: number, yval: number) => {
    for (const trace of input.traces) {
      const before = hoverData.length;
      if (hoverdistance !== 0) {
        const pts = asList(
          query(trace, xval, yval, mode, { distance: Math.min(distance, hoverdistance), maxHoverDistance: hoverdistance, maxSpikeDistance: spikedistance }),
        );
        for (const p of pts) if (finite(p.x0) && finite(p.y0)) hoverData.push(cleanHoverGeometry(p, hovermode, xa, ya));
      }
      // closest mode: drop the farther points, and don't look farther than the latest
      if (hovermode === 'closest' && hoverData.length > before) {
        hoverData.splice(0, before);
        distance = hoverData[0].distance;
      }
      // nothing hovered yet: spike lines may still snap to a point within spikedistance
      if (hoverData.length === 0 && spikedistance !== 0 && canSpikeToNonHovered) {
        const pts = asList(query(trace, xval, yval, 'closest', { distance: spikedistance, maxHoverDistance: hoverdistance, maxSpikeDistance: spikedistance })).filter(
          (p) => p.spikeDistance <= spikedistance,
        );
        if (pts.length) {
          if (xa.showspikes && xa.spikesnap !== 'hovered data') {
            const p = pts[0];
            if (finite(p.x0) && finite(p.y0)) {
              const sp = fillSpikePoint(p)!;
              if (!spikes.v || spikes.v.spikeDistance > sp.spikeDistance) spikes.v = sp;
            }
          }
          if (ya.showspikes && ya.spikesnap !== 'hovered data') {
            const p = pts[0];
            if (finite(p.x0) && finite(p.y0)) {
              const sp = fillSpikePoint(p)!;
              if (!spikes.h || spikes.h.spikeDistance > sp.spikeDistance) spikes.h = sp;
            }
          }
        }
      }
    }
  };

  const sortHoverData = () => {
    hoverData.sort((a, b) => a.distance - b.distance);
    hoverData = orderRangePoints(hoverData);
  };

  findHoverPoints(input.xval, input.yval);
  sortHoverData();

  // on category axes drop points outside the category under the cursor (unless none is in it)
  if (letter === 'x' || letter === 'y') {
    const ax = letter === 'x' ? xa : ya;
    if (isCategory(ax)) {
      const cat = Math.round(letter === 'x' ? input.xval : input.yval);
      const key = (letter + 'LabelVal') as 'xLabelVal' | 'yLabelVal';
      const kept = hoverData.filter((p) => p[key] === cat);
      if (kept.length) hoverData = kept;
    }
  }

  const spikeOnWinning = (letter === 'x' || letter === 'y') && !!hoverData[0] && !!SCATTER_TYPES[hoverData[0].type];
  if (spikedistance !== 0 && hoverData.length) {
    spikes.h = ya.showspikes ? fillSpikePoint(selectClosestPoint(hoverData, spikedistance, spikeOnWinning)) : null;
    spikes.v = xa.showspikes ? fillSpikePoint(selectClosestPoint(hoverData, spikedistance, spikeOnWinning)) : null;
  }

  const searched = input.traces.length;
  if (!hoverData.length) return { points: [], winner: undefined, searched, spikes };

  let winner: P | undefined = hoverData[0];
  if ((letter === 'x' || letter === 'y') && winner.type !== 'splom') {
    const win = winner;
    hoverData = win.multi ? hoverData.filter((d) => d.trace === win.trace) : [win];
    const initLen = hoverData.length;
    // a -Infinity label value (<= 0 on a log axis) comes back from c2d as the raw value, whose c2p is NaN
    const coord =
      input.coord ??
      ((l: 'x' | 'y', p: P) => {
        const v = (l === 'x' ? p.xLabelVal : p.yLabelVal) as number;
        return v === -Infinity ? NaN : v;
      });
    // in compare mode, select every point at position
    findHoverPoints(coord('x', win), coord('y', win));

    const finalPoints: P[] = [];
    const seen = new Map<string | number, number>();
    const insert = (d: P) => {
      const key = d.multi ? pointKey(d) : d.trace;
      const oldId = seen.get(key);
      if (oldId === undefined) {
        seen.set(key, finalPoints.length);
        finalPoints.push(d);
      } else if (oldId > 0 && Math.abs(d.distance) < Math.abs(finalPoints[oldId].distance)) {
        // replace with closest (the winner itself is never replaced)
        finalPoints[oldId] = d;
      }
    };
    // the winning point(s) first, then override from the end
    for (let k = 0; k < initLen; k++) insert(hoverData[k]);
    for (let k = hoverData.length - 1; k > initLen - 1; k--) insert(hoverData[k]);

    let pts = finalPoints;
    const winAx = letter === 'x' ? xa : ya;
    if (isCategory(winAx)) {
      const key = (letter + 'LabelVal') as 'xLabelVal' | 'yLabelVal';
      pts = pts.filter((p) => p[key] === win[key]);
    }
    hoverData = pts;
    sortHoverData();
  } else {
    winner = hoverData[0];
  }
  return { points: hoverData, winner, searched, spikes };
}

/**
 * rotateLabels: hovermode y with more than one trace searched or point found
 * (labels tilt by YANGLE and stack along x); closest mode with a horizontal
 * trace and several points.
 */
export function rotateHoverLabels(hovermode: HoverMode, searched: number, points: readonly HoverCandidate[]): boolean {
  return (hovermode === 'y' && (searched > 1 || points.length > 1)) || (hovermode === 'closest' && points.some((p) => p.horizontal) && points.length > 1);
}

/**
 * The event payload geometry of a hover point (_hover after makeEventData):
 * the label box in graph-div px, `bbox` (add the graph div's page offset) and
 * the box centre as xPixel / yPixel.
 */
export function hoverEventGeometry(
  p: Pick<HoverCandidate, 'x0' | 'x1' | 'y0' | 'y1'>,
  xa: Pick<HoverAxisInfo, '_offset'>,
  ya: Pick<HoverAxisInfo, '_offset'>,
): { bbox: { x0: number; x1: number; y0: number; y1: number }; xPixel: number; yPixel: number } {
  const x0 = p.x0 + xa._offset;
  const x1 = p.x1 + xa._offset;
  const y0 = p.y0 + ya._offset;
  const y1 = p.y1 + ya._offset;
  return {
    bbox: { x0: Math.min(x0, x1), x1: Math.max(x0, x1), y0: Math.min(y0, y1), y1: Math.max(y0, y1) },
    xPixel: (x0 + x1) / 2,
    yPixel: (y0 + y1) / 2,
  };
}

export interface HoverEventPointKey {
  curveNumber: number;
  pointNumber?: unknown;
  pointNumbers?: unknown;
  binNumber?: unknown;
}

/** hoverChanged: emit plotly_unhover / plotly_hover only when the hovered points changed. */
export function hoverChanged(oldPoints: readonly HoverEventPointKey[] | null | undefined, newPoints: readonly HoverEventPointKey[]): boolean {
  if (!oldPoints || oldPoints.length !== newPoints.length) return true;
  for (let i = oldPoints.length - 1; i >= 0; i--) {
    const o = oldPoints[i];
    const n = newPoints[i];
    if (o.curveNumber !== n.curveNumber || String(o.pointNumber) !== String(n.pointNumber) || String(o.pointNumbers) !== String(n.pointNumbers) || o.binNumber !== n.binNumber) {
      return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------- reference trace queries (traces/*/hover.js)

/** An axis' linear l -> px map (fullAxis._m / _b; px relative to the axis offset). */
export interface PixelAxis {
  _m: number;
  _b: number;
}

/** ax.l2p: Plotly keeps two decimals (d3.round(_b + _m * v, 2)). */
export function l2p(ax: PixelAxis, v: number): number {
  return Math.round((ax._b + ax._m * v) * 100) / 100;
}
/** ax.p2l */
export function p2l(ax: PixelAxis, px: number): number {
  return (px - ax._b) / ax._m;
}

/** Hyperplot's gap sentinel (renderer GAP_HI), as a float64 and as read back from a Float32Array */
const SENTINEL = 3e38;
const SENTINEL32 = Math.fround(3e38);
/** a usable coordinate: finite and not the ±3e38 gap sentinel (huge data such as 1e300 still counts) */
const ok = (v: number) => v - v === 0 && v !== SENTINEL && v !== -SENTINEL && v !== SENTINEL32 && v !== -SENTINEL32;
/** LOG_CLIP (constants/numerical.js) */
const LOG_CLIP = 10;

/**
 * toLog(v, true) of a non-positive value: where Plotly's c2p(v, true) puts a
 * point that is <= 0 on a log axis (LOG_CLIP axis lengths past the low end of
 * the linearised `range`, so cleanPoint then clamps it to the edge).
 */
export function logClip(range: readonly [number, number] | readonly number[]): number {
  const r0 = +range[0];
  const r1 = +range[1];
  return 0.5 * (r0 + r1 - 2 * LOG_CLIP * Math.abs(r0 - r1));
}

export interface ScatterHoverTrace {
  /**
   * linearised coordinates (log axes: log10; date axes: ms; category axes:
   * the index). Gaps are NaN or the ±3e38 sentinel. On a log axis a value
   * <= 0 is not a gap in Plotly (calc keeps it): pass it as -Infinity
   * (Math.log10(0) already is) together with `xClip` / `yClip`.
   */
  x: ArrayLike<number>;
  y: ArrayLike<number>;
  /** true: SVG scatter (scatter/hover.js); false: scattergl (scattergl/hover.js) */
  svg: boolean;
  /**
   * SVG marker radius (calcdata mrc): a number, per-point radii, or undefined
   * without markers. Plotly sets it while drawing, so points that are not
   * drawn (<= 0 on a log axis) have none and use the defaults.
   */
  mrc?: number | ArrayLike<number>;
  /** trace.mode includes 'markers' (SVG closest mode: the minimum radius is 3, else 0.5) */
  markers?: boolean;
  /**
   * Log axes: logClip(axis range). A -Infinity coordinate (a value <= 0) then
   * counts as data: it never wins along that axis (c2p gives NaN there) but a
   * point that wins along the other axis gets its label box clipped to the
   * plot edge (c2p(v, true)), and its spike distance is NaN. Without the clip
   * -Infinity is a gap.
   */
  xClip?: number;
  yClip?: number;
  /**
   * Point order by ascending x (true when x itself ascends, gaps and
   * -Infinity values allowed only at the end): enables the binary search.
   * sortedOrder() builds one. Used in hovermode x and closest, and for
   * scattergl in hovermode y (whose metric is bounded by |dx|); SVG scatter in
   * hovermode y needs `yOrder` or scans.
   */
  xOrder?: ArrayLike<number> | true;
  /** the same by y, for hovermode y */
  yOrder?: ArrayLike<number> | true;
  /**
   * scattergl with 1e5+ points (TOO_MANY_POINTS) on non-log axes: Plotly
   * searches its point-cluster tree (stash.tree), so only points inside the
   * search box count and ties go to the point latest in the tree's range
   * order. `rank` is scatterglTreeRank(x, y). The box is x within the
   * distance limit and, in hovermode x, `yRange`; else y within the limit.
   * With no limit (hoverdistance -1) the box is NaN and the trace finds
   * nothing, as in Plotly.
   */
  tree?: { rank: ArrayLike<number> };
  /**
   * The visible y range (ya._rl, linearised): the tree's box in hovermode x.
   * Without `tree` it still restricts hovermode x to points inside it.
   */
  yRange?: [number, number];
}

export interface ScatterHoverHit {
  index: number;
  distance: number;
  spikeDistance: number;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  /** linearised: -Infinity for a value <= 0 on a log axis (read the raw value at `index` for the label) */
  xLabelVal: number;
  yLabelVal: number;
}

/**
 * Indices sorted by ascending value (ties by index); gaps (and -Infinity) go
 * last. A stable LSD radix argsort on the IEEE-754 bits (four 16-bit digit
 * passes, constant digits skipped): about 6x faster than a comparator sort on
 * 1e6+ random values, no per-element closure calls.
 */
export function sortedOrder(values: ArrayLike<number>): Uint32Array {
  const n = values.length;
  // order-preserving unsigned key of each double, as two uint32 words
  const lo = new Uint32Array(n);
  const hi = new Uint32Array(n);
  const f = new Float64Array(1);
  const u = new Uint32Array(f.buffer);
  const little = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
  const L = little ? 0 : 1;
  const H = little ? 1 : 0;
  for (let i = 0; i < n; i++) {
    let v = +values[i];
    if (!ok(v)) v = Infinity;
    else if (v === 0) v = 0; // -0 sorts with +0
    f[0] = v;
    let h = u[H];
    let l = u[L];
    if (h & 0x80000000) {
      h = ~h >>> 0;
      l = ~l >>> 0;
    } else h = (h | 0x80000000) >>> 0;
    hi[i] = h;
    lo[i] = l;
  }
  let src = new Uint32Array(n);
  let dst = new Uint32Array(n);
  for (let i = 0; i < n; i++) src[i] = i;
  const count = new Uint32Array(65537);
  for (let pass = 0; pass < 4; pass++) {
    const words = pass < 2 ? lo : hi;
    const shift = (pass & 1) * 16;
    count.fill(0);
    for (let i = 0; i < n; i++) count[((words[i] >>> shift) & 0xffff) + 1]++;
    // a constant digit leaves the order unchanged
    if (n && count[((words[0] >>> shift) & 0xffff) + 1] === n) continue;
    for (let d = 0; d < 65536; d++) count[d + 1] += count[d];
    for (let i = 0; i < n; i++) {
      const idx = src[i];
      dst[count[(words[idx] >>> shift) & 0xffff]++] = idx;
    }
    const t = src;
    src = dst;
    dst = t;
  }
  return src;
}

const MAX_GROUP_ID = 1073741824;
const MAX_DEPTH = 255;

/**
 * The order in which @plotly/point-cluster's quad tree (scattergl's
 * stash.tree for traces of 1e5+ points) returns points from `range()`: a
 * pre-order walk of its buckets, each node's first point (lowest index)
 * before its quadrants (x low / y low, x low / y high, x high / y low, x high
 * / y high), every point of a node at the depth / group-id limit in index
 * order. Returns rank[i] = position of point i in that order. Ported from
 * point-cluster 3.1.9 quad.js (MIT, Dmitry Ivanov), including its bounds
 * (array-bounds: NaN ignored), its normalisation and clamping and the 32-bit
 * group id overflow. O(n * depth); build it once per trace (in the worker).
 */
export function scatterglTreeRank(x: ArrayLike<number>, y: ArrayLike<number>): Uint32Array {
  const n = Math.min(x.length, y.length);
  const px = new Float64Array(n);
  const py = new Float64Array(n);
  let lox = Infinity;
  let hix = -Infinity;
  let loy = Infinity;
  let hiy = -Infinity;
  for (let i = 0; i < n; i++) {
    // scattergl calc: BADNUM -> NaN (Hyperplot gaps: NaN or the sentinel)
    const a = +x[i];
    const b = +y[i];
    const va = ok(a) ? a : NaN;
    const vb = ok(b) ? b : NaN;
    px[i] = va;
    py[i] = vb;
    if (va > hix) hix = va;
    if (va < lox) lox = va;
    if (vb > hiy) hiy = vb;
    if (vb < loy) loy = vb;
  }
  if (lox === hix) hix++;
  if (loy === hiy) hiy++;
  const scaleX = 1.0 / (hix - lox);
  const scaleY = 1.0 / (hiy - loy);
  const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
  for (let i = 0; i < n; i++) {
    px[i] = clamp01((px[i] - lox) * scaleX);
    py[i] = clamp01((py[i] - loy) * scaleY);
  }
  const ids = new Uint32Array(n);
  for (let i = 0; i < n; i++) ids[i] = i;
  const tmp = new Uint32Array(n);
  const rank = new Uint32Array(n);
  let counter = 0;
  const quad = (idx: number, cx: number, cy: number) => (px[idx] < cx ? (py[idx] < cy ? 0 : 1) : py[idx] < cy ? 2 : 3);

  const sort = (x0: number, y0: number, diam: number, start: number, end: number, level: number, group: number): void => {
    if (start >= end) return;
    level++;
    // max depth or group id overflow: every point in this node, in order
    if (level > MAX_DEPTH || group > MAX_GROUP_ID) {
      for (let k = start; k < end; k++) rank[ids[k]] = counter++;
      return;
    }
    rank[ids[start]] = counter++;
    if (end - start <= 1) return;
    const d2 = diam * 0.5;
    const cx = x0 + d2;
    const cy = y0 + d2;
    // stable 4-way partition of the rest (point-cluster pushes them in order)
    let c0 = 0;
    let c1 = 0;
    let c2 = 0;
    for (let k = start + 1; k < end; k++) {
      const q = quad(ids[k], cx, cy);
      if (q === 0) c0++;
      else if (q === 1) c1++;
      else if (q === 2) c2++;
    }
    const s0 = start + 1;
    const s1 = s0 + c0;
    const s2 = s1 + c1;
    const s3 = s2 + c2;
    let w0 = s0;
    let w1 = s1;
    let w2 = s2;
    let w3 = s3;
    for (let k = start + 1; k < end; k++) {
      const id = ids[k];
      const q = quad(id, cx, cy);
      if (q === 0) tmp[w0++] = id;
      else if (q === 1) tmp[w1++] = id;
      else if (q === 2) tmp[w2++] = id;
      else tmp[w3++] = id;
    }
    for (let k = start + 1; k < end; k++) ids[k] = tmp[k];
    // 32-bit shift, as in point-cluster (the all-low corner wraps to 0)
    group <<= 2;
    sort(x0, y0, d2, s0, s1, level, group);
    sort(x0, cy, d2, s1, s2, level, group + 1);
    sort(cx, y0, d2, s2, s3, level, group + 2);
    sort(cx, cy, d2, s3, end, level, group + 3);
  };
  sort(0, 0, 1, 0, n, 0, 1);
  return rank;
}

/** parse-rect's [l, t, r, b] box as point-cluster's range() reads it: [min, max] of l and l + ((r - l) || 0) */
function rectSpan(a: number, b: number): [number, number] {
  const w = b - a || 0;
  return [Math.min(a, a + w), Math.max(a, a + w)];
}

/**
 * The SVG marker radius Plotly puts in calcdata as `mrc`
 * (drawing.makePointStyleFns ms2mrc): a scalar `marker.size` gives
 * (size || 6) / 2 (so 0 means 6); an array size ("bubble") goes through
 * makeBubbleSizeFn per point: v / 2 / sizeref (sqrt of it for sizemode
 * 'area'), a lower bound of sizemin, and 0 for non-numeric or non-positive
 * values. A scalar size is coerced like Plotly's (number >= 0, else 6), so callers may pass the input marker; a missing marker object counts as size 6 (mrc 3).
 * Returns undefined for traces without markers.
 */
export function scatterMarkerRadius(
  marker: { size?: unknown; sizeref?: number; sizemin?: number; sizemode?: string } | undefined | null,
  hasMarkers = true,
): number | Float64Array | undefined {
  if (!hasMarkers) return undefined;
  const size = marker?.size;
  if (!(Array.isArray(size) || ArrayBuffer.isView(size))) {
    const n = typeof size === 'number' ? size : typeof size === 'string' && size.trim() !== '' ? Number(size) : NaN;
    return ((Number.isFinite(n) && n >= 0 ? n : 6) || 6) / 2;
  }
  const ref = marker?.sizeref || 1;
  const min = marker?.sizemin || 0;
  const area = marker?.sizemode === 'area';
  const arr = size as ArrayLike<unknown>;
  const out = new Float64Array(arr.length);
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i];
    const num = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
    const base = area ? Math.sqrt(num / 2 / ref) : num / 2 / ref;
    out[i] = Number.isFinite(base) && base > 0 ? Math.max(base, min) : 0;
  }
  return out;
}

const radiusAt = (mrc: number | ArrayLike<number> | undefined, i: number): number => {
  if (mrc === undefined) return 0;
  if (typeof mrc === 'number') return mrc || 0;
  return +mrc[i] || 0;
};

function maxRadius(mrc: number | ArrayLike<number> | undefined): number {
  if (mrc === undefined) return 0;
  if (typeof mrc === 'number') return mrc || 0;
  let m = 0;
  for (let i = 0; i < mrc.length; i++) {
    const r = +mrc[i];
    if (r > m) m = r;
  }
  return m;
}

/** first position in `order` whose value is >= v (values ascending along order; gaps last) */
function lowerBound(vals: ArrayLike<number>, order: ArrayLike<number> | null, v: number): number {
  let lo = 0;
  let hi = vals.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const val = +vals[order ? order[mid] : mid];
    if (ok(val) && val < v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * scatter/hover.js and scattergl/hover.js for one trace: the index Plotly's
 * getClosest picks (the last point with the smallest distance) and the
 * hover box. `xval` / `yval` are linearised cursor coordinates; `maxDistance`
 * is the distance to beat (HoverQueryLimits.distance).
 *
 * SVG scatter: in x (y) mode the distance is |dx| (|dy|) with a kink inside
 * the marker radius, so the nearest small marker wins; closest mode uses
 * max(dist - radius, 1 - minRadius / radius). Scatter calc turns a point
 * missing x or y into a gap on both axes, so such a point never wins. The box
 * is the marker (radius mrc, else 1). scattergl: |dx| in x mode (only x is
 * read: a point without y can win, then its NaN box drops it, as in Plotly),
 * the Euclidean distance in y and closest modes, a box of radius 1; its spike
 * distance is Euclidean. scattergl traces with `tree` search Plotly's tree box
 * and break ties by its order.
 */
export function scatterHoverPoint(
  t: ScatterHoverTrace,
  xa: PixelAxis,
  ya: PixelAxis,
  xval: number,
  yval: number,
  mode: QueryMode,
  maxDistance: number,
): ScatterHoverHit | null {
  const X = t.x;
  const Y = t.y;
  const n = Math.min(X.length, Y.length);
  if (!n) return null;
  const xpx = l2p(xa, xval);
  const ypx = l2p(ya, yval);
  const svg = t.svg;
  const mrc = t.mrc;
  const minRad = t.markers ? 3 : 0.5;
  const xClip = t.xClip;
  const yClip = t.yClip;
  // calc validity: finite, or <= 0 on a log axis (-Infinity with a clip)
  const validX = (v: number) => ok(v) || (v === -Infinity && xClip !== undefined);
  const validY = (v: number) => ok(v) || (v === -Infinity && yClip !== undefined);

  // the tree's search box (scattergl, 1e5+ points): a NaN box selects nothing
  const rank = !svg && t.tree ? t.tree.rank : null;
  let bx0 = -Infinity;
  let bx1 = Infinity;
  let by0 = -Infinity;
  let by1 = Infinity;
  if (rank) {
    [bx0, bx1] = rectSpan(Math.min(p2l(xa, xpx - maxDistance), p2l(xa, xpx + maxDistance)), Math.max(p2l(xa, xpx - maxDistance), p2l(xa, xpx + maxDistance)));
    if (mode === 'x') {
      if (t.yRange) [by0, by1] = rectSpan(Math.min(t.yRange[0], t.yRange[1]), Math.max(t.yRange[0], t.yRange[1]));
    } else {
      [by0, by1] = rectSpan(Math.min(p2l(ya, ypx - maxDistance), p2l(ya, ypx + maxDistance)), Math.max(p2l(ya, ypx - maxDistance), p2l(ya, ypx + maxDistance)));
    }
    if (!(bx0 <= bx1) || !(by0 <= by1)) return null;
  }
  const inBox = (x: number, y: number) => x >= bx0 && x <= bx1 && y >= by0 && y <= by1;

  // distance of point i in the mode's metric (NaN for points that cannot win)
  let metric: (i: number) => number;
  if (svg) {
    if (mode === 'closest') {
      metric = (i) => {
        const x = +X[i];
        const y = +Y[i];
        if (!ok(x) || !ok(y)) return NaN;
        const rad = Math.max(minRad, radiusAt(mrc, i));
        const dx = l2p(xa, x) - xpx;
        const dy = l2p(ya, y) - ypx;
        return Math.max(Math.sqrt(dx * dx + dy * dy) - rad, 1 - minRad / rad);
      };
    } else {
      const byX = mode === 'x';
      const ax = byX ? xa : ya;
      const cpx = byX ? xpx : ypx;
      // scatter calc: a point missing x or y is BADNUM on both axes
      metric = (i) => {
        const x = +X[i];
        const y = +Y[i];
        if (!validX(x) || !validY(y)) return NaN;
        const v = byX ? x : y;
        if (!ok(v)) return NaN;
        // a point drawn nowhere (<= 0 on a log axis) never got its mrc
        const rad = Math.max(3, ok(x) && ok(y) ? radiusAt(mrc, i) : 0);
        const kink = 1 - 1 / rad;
        const raw = Math.abs(l2p(ax, v) - cpx);
        return raw < rad ? (kink * raw) / rad : raw - rad + kink;
      };
    }
  } else if (mode === 'x') {
    const yr = t.yRange;
    metric = (i) => {
      const x = +X[i];
      if (!ok(x)) return NaN;
      if (rank) {
        if (!inBox(x, +Y[i])) return NaN;
      } else if (yr) {
        const y = +Y[i];
        if (!(y >= Math.min(yr[0], yr[1]) && y <= Math.max(yr[0], yr[1]))) return NaN;
      }
      return Math.abs(l2p(xa, x) - xpx);
    };
  } else {
    metric = (i) => {
      const x = +X[i];
      const y = +Y[i];
      if (!ok(x) || !ok(y)) return NaN;
      if (rank && !inBox(x, y)) return NaN;
      const dx = l2p(xa, x) - xpx;
      const dy = l2p(ya, y) - ypx;
      return Math.sqrt(dx * dx + dy * dy);
    };
  }

  let best = -1;
  let bestD = maxDistance;
  const consider = (i: number) => {
    const d = metric(i);
    // getClosest: `newDistance <= pointData.distance` in data order (ties go
    // to the later point); the tree: the later point in its range order
    if (d <= bestD && (d < bestD || best < 0 || (rank ? rank[i] > rank[best] : i > best))) {
      bestD = d;
      best = i;
    }
  };

  // search window along a sorted axis: only when the metric is bounded by that axis' |d px|
  const useY = mode === 'y' && t.yOrder !== undefined;
  const useX = !useY && t.xOrder !== undefined && !(mode === 'y' && svg);
  const sortedBy = useY ? 'y' : useX ? 'x' : null;
  if (sortedBy) {
    const vals = sortedBy === 'x' ? X : Y;
    const ax = sortedBy === 'x' ? xa : ya;
    const cpx = sortedBy === 'x' ? xpx : ypx;
    const ordSrc = sortedBy === 'x' ? t.xOrder! : t.yOrder!;
    const order = ordSrc === true ? null : ordSrc;
    const at = (k: number) => (order ? order[k] : k);
    // how far along the sorted axis a qualifying point can be
    let pad = 0;
    if (svg) pad = mode === 'closest' ? Math.max(minRad, maxRadius(mrc)) : Math.max(3, maxRadius(mrc));
    const reach = maxDistance + pad + 0.02;
    if (reach < Infinity) {
      const l0 = p2l(ax, cpx - reach);
      const l1 = p2l(ax, cpx + reach);
      const k0 = lowerBound(vals, order, Math.min(l0, l1));
      for (let k = k0; k < n; k++) {
        const i = at(k);
        const v = +vals[i];
        if (!ok(v) || v > Math.max(l0, l1)) break;
        consider(i);
      }
    } else if (!svg && mode === 'x' && !t.yRange && !rank) {
      // no limit, |dx| metric: the nearest x wins, the latest index among equal distances
      const cl = p2l(ax, cpx);
      const k = lowerBound(vals, order, cl);
      let dBest = Infinity;
      for (const kk of [k - 1, k]) {
        if (kk < 0 || kk >= n) continue;
        const v = +vals[at(kk)];
        if (ok(v)) dBest = Math.min(dBest, Math.abs(l2p(ax, v) - cpx));
      }
      if (dBest < Infinity) {
        // every point at that pixel distance (equal px after rounding), both sides
        for (let kk = k - 1; kk >= 0; kk--) {
          const v = +vals[at(kk)];
          if (!ok(v) || Math.abs(l2p(ax, v) - cpx) > dBest) break;
          consider(at(kk));
        }
        for (let kk = k; kk < n; kk++) {
          const v = +vals[at(kk)];
          if (!ok(v) || Math.abs(l2p(ax, v) - cpx) > dBest) break;
          consider(at(kk));
        }
      }
    } else {
      for (let i = 0; i < n; i++) consider(i);
    }
  } else {
    for (let i = 0; i < n; i++) consider(i);
  }

  if (best < 0) return null;
  const x = +X[best];
  const y = +Y[best];
  // c2p(v, true): values <= 0 on a log axis clip past the low edge; NaN (a gap) stays NaN
  const xc = l2p(xa, x === -Infinity && xClip !== undefined ? xClip : x);
  const yc = l2p(ya, y === -Infinity && yClip !== undefined ? yClip : y);
  // dxy / the gl spike distance use the unclipped c2p: NaN for a value <= 0 on a log axis
  const dx = ok(x) ? l2p(xa, x) - xpx : NaN;
  const dy = ok(y) ? l2p(ya, y) - ypx : NaN;
  let spikeDistance: number;
  if (svg) {
    const rad = Math.max(minRad, radiusAt(mrc, best));
    spikeDistance = Math.max(Math.sqrt(dx * dx + dy * dy) - rad, 1 - minRad / rad);
  } else {
    spikeDistance = Math.sqrt(dx * dx + dy * dy);
  }
  // the label box: the marker (svg mrc, set only on drawn points) or radius 1
  const rad = (svg && ok(x) && ok(y) && radiusAt(mrc, best)) || 1;
  return { index: best, distance: bestD, spikeDistance, x0: xc - rad, x1: xc + rad, y0: yc - rad, y1: yc + rad, xLabelVal: x, yLabelVal: y };
}

/**
 * Lib.findBin for explicit bins (ascending or descending edges): the bin
 * index of `val` (-1 below, bins.length - 1 above); a value on an edge
 * belongs to the upper bin unless `linelow`.
 */
export function findBin(val: number, bins: ArrayLike<number>, linelow = false): number {
  let n1 = 0;
  let n2 = bins.length;
  let c = 0;
  const binSize = n2 > 1 ? (bins[n2 - 1] - bins[0]) / (n2 - 1) : 1;
  let test: (a: number, b: number) => boolean;
  if (binSize >= 0) test = linelow ? (a, b) => a < b : (a, b) => a <= b;
  else test = linelow ? (a, b) => a >= b : (a, b) => a > b;
  val += binSize * 1e-9 * (linelow ? -1 : 1) * (binSize >= 0 ? 1 : -1);
  while (n1 < n2 && c++ < 100) {
    const n = Math.floor((n1 + n2) / 2);
    if (test(bins[n], val)) n1 = n + 1;
    else n2 = n;
  }
  return n1 - 1;
}

export interface HeatmapHoverTrace {
  /** brick edges (calcdata x / y: columns + 1, rows + 1 values), linearised, ascending or descending */
  xEdges: ArrayLike<number>;
  yEdges: ArrayLike<number>;
  /** the trace's x / y when given as cell centres (calcdata xCenter / yCenter): labels report them */
  xCenters?: ArrayLike<number>;
  yCenters?: ArrayLike<number>;
  /** category axes report the brick middle */
  xCategory?: boolean;
  yCategory?: boolean;
  /**
   * log axes: without centres Plotly reports the mean of the two edges in
   * calc space ((10^e0 + 10^e1) / 2), not in the linearised one
   */
  xLog?: boolean;
  yLog?: boolean;
  /** z of cell (row, col), counted along the edges; undefined (or NaN) for a gap */
  z: (row: number, col: number) => number | undefined;
  zsmooth?: boolean;
  hoverongaps?: boolean;
}

export interface HeatmapHoverHit {
  /** [row, col] */
  index: [number, number];
  distance: number;
  spikeDistance: number;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  xLabelVal: number;
  yLabelVal: number;
  zLabelVal: number | undefined;
}

/**
 * Whether heatmapHoverPoint can answer for this trace. A heatmap on a log
 * axis without an explicit x (or y) array has the implicit calc-space edges
 * -0.5, 0.5, 1.5, ...; those are not positive, so they have no log10 (Plotly
 * hovers them through c2p's clipping and a calc-space label of 0). Such traces
 * (any non-finite or NaN edge) are not supported: the caller keeps them on the
 * Plotly fallback in non-closest hover modes. heatmapHoverPoint itself then
 * returns null.
 */
export function heatmapHoverSupported(t: Pick<HeatmapHoverTrace, 'xEdges' | 'yEdges'>): boolean {
  for (const e of [t.xEdges, t.yEdges]) for (let i = 0; i < e.length; i++) if (!Number.isFinite(e[i])) return false;
  return true;
}

/**
 * heatmap/hover.js: the brick under the cursor (only inside the grid; gaps
 * only with hoverongaps). Its distance is hoverdistance itself, so a point
 * trace within reach always ranks before it; zsmooth collapses the box to the
 * cell centre.
 */
export function heatmapHoverPoint(
  t: HeatmapHoverTrace,
  xa: PixelAxis,
  ya: PixelAxis,
  xval: number,
  yval: number,
  limits: Pick<HoverQueryLimits, 'maxHoverDistance' | 'maxSpikeDistance'>,
): HeatmapHoverHit | null {
  const x = t.xEdges;
  const y = t.yEdges;
  if (x.length < 2 || y.length < 2) return null;
  // Fx.inbox: strictly inside, or on the first edge
  const inbox = (v0: number, v1: number) => v0 * v1 < 0 || v0 === 0;
  if (!inbox(xval - x[0], xval - x[x.length - 1]) || !inbox(yval - y[0], yval - y[y.length - 1])) return null;
  const nx = Math.max(0, Math.min(x.length - 2, findBin(xval, x)));
  const ny = Math.max(0, Math.min(y.length - 2, findBin(yval, y)));
  let x0 = l2p(xa, x[nx]);
  let x1 = l2p(xa, x[nx + 1]);
  let y0 = l2p(ya, y[ny]);
  let y1 = l2p(ya, y[ny + 1]);
  // (_x[nx] + _x[nx + 1]) / 2 in calc space
  const mid = (e0: number, e1: number, log: boolean | undefined) => (log ? Math.log10((Math.pow(10, e0) + Math.pow(10, e1)) / 2) : (e0 + e1) / 2);
  let xl = t.xCenters ? +t.xCenters[nx] : mid(x[nx], x[nx + 1], t.xLog);
  let yl = t.yCenters ? +t.yCenters[ny] : mid(y[ny], y[ny + 1], t.yLog);
  if (t.xCategory) xl = (x[nx] + x[nx + 1]) / 2;
  if (t.yCategory) yl = (y[ny] + y[ny + 1]) / 2;
  if (t.zsmooth) {
    x0 = x1 = l2p(xa, xl);
    y0 = y1 = l2p(ya, yl);
  }
  let z = t.z(ny, nx);
  if (z !== undefined && !(z === z)) z = undefined;
  if (z === undefined && !t.hoverongaps) return null;
  return {
    index: [ny, nx],
    distance: limits.maxHoverDistance,
    spikeDistance: limits.maxSpikeDistance,
    x0,
    x1,
    y0,
    y1,
    xLabelVal: xl,
    yLabelVal: yl,
    zLabelVal: z,
  };
}

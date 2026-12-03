/**
 * Colorscales: named scales, defaults, the cmin/cmax/cmid calc step and the
 * value-to-colour mapping, for `marker.color` arrays (prefix 'c') and heatmap
 * `z` (prefix 'z').
 *
 * Ported from plotly.js v4.3.1 (src/components/colorscale/scales.js, defaults.js,
 * calc.js, helpers.js, layout_attributes.js, layout_defaults.js and
 * src/components/color/index.js) so resolved scales, ranges and colours match
 * Plotly exactly. plotly.js is Copyright (c) Plotly, Inc. and released under the
 * MIT license.
 *
 * Mapping (helpers.makeColorScaleFunc): a d3 v3 `scale.linear().clamp(true)`
 * whose domain is `cmin + fraction * (cmax - cmin)` per stop and whose range is
 * each stop's `Color.rgbaArray` ([r, g, b] in 0-255, alpha in 0-1). d3 v3
 * interpolates those arrays element-wise as plain numbers, so interpolation is
 * linear in non-linear (gamma-encoded) sRGB, alpha included, with no
 * premultiplication. Colour strings then go through culori `formatRgb` after
 * Plotly's 6-decimal snap.
 */
import { parseColor } from '../util/color';

type Obj = Record<string, any>;

/** A colorscale as Plotly stores it: `[fraction, css colour]` stops, 0 to 1. */
export type Colorscale = [number, string][];

const scales = {
  Greys: [
    [0, 'rgb(0,0,0)'], [1, 'rgb(255,255,255)'],
  ],
  YlGnBu: [
    [0, 'rgb(8,29,88)'], [0.125, 'rgb(37,52,148)'],
    [0.25, 'rgb(34,94,168)'], [0.375, 'rgb(29,145,192)'],
    [0.5, 'rgb(65,182,196)'], [0.625, 'rgb(127,205,187)'],
    [0.75, 'rgb(199,233,180)'], [0.875, 'rgb(237,248,217)'],
    [1, 'rgb(255,255,217)'],
  ],
  Greens: [
    [0, 'rgb(0,68,27)'], [0.125, 'rgb(0,109,44)'],
    [0.25, 'rgb(35,139,69)'], [0.375, 'rgb(65,171,93)'],
    [0.5, 'rgb(116,196,118)'], [0.625, 'rgb(161,217,155)'],
    [0.75, 'rgb(199,233,192)'], [0.875, 'rgb(229,245,224)'],
    [1, 'rgb(247,252,245)'],
  ],
  YlOrRd: [
    [0, 'rgb(128,0,38)'], [0.125, 'rgb(189,0,38)'],
    [0.25, 'rgb(227,26,28)'], [0.375, 'rgb(252,78,42)'],
    [0.5, 'rgb(253,141,60)'], [0.625, 'rgb(254,178,76)'],
    [0.75, 'rgb(254,217,118)'], [0.875, 'rgb(255,237,160)'],
    [1, 'rgb(255,255,204)'],
  ],
  Bluered: [
    [0, 'rgb(0,0,255)'], [1, 'rgb(255,0,0)'],
  ],
  // modified RdBu based on http://www.kennethmoreland.com/color-maps/
  RdBu: [
    [0, 'rgb(5,10,172)'], [0.35, 'rgb(106,137,247)'],
    [0.5, 'rgb(190,190,190)'], [0.6, 'rgb(220,170,132)'],
    [0.7, 'rgb(230,145,90)'], [1, 'rgb(178,10,28)'],
  ],
  // Scale for non-negative numeric values
  Reds: [
    [0, 'rgb(220,220,220)'], [0.2, 'rgb(245,195,157)'],
    [0.4, 'rgb(245,160,105)'], [1, 'rgb(178,10,28)'],
  ],
  // Scale for non-positive numeric values
  Blues: [
    [0, 'rgb(5,10,172)'], [0.35, 'rgb(40,60,190)'],
    [0.5, 'rgb(70,100,245)'], [0.6, 'rgb(90,120,245)'],
    [0.7, 'rgb(106,137,247)'], [1, 'rgb(220,220,220)'],
  ],
  Picnic: [
    [0, 'rgb(0,0,255)'], [0.1, 'rgb(51,153,255)'],
    [0.2, 'rgb(102,204,255)'], [0.3, 'rgb(153,204,255)'],
    [0.4, 'rgb(204,204,255)'], [0.5, 'rgb(255,255,255)'],
    [0.6, 'rgb(255,204,255)'], [0.7, 'rgb(255,153,255)'],
    [0.8, 'rgb(255,102,204)'], [0.9, 'rgb(255,102,102)'],
    [1, 'rgb(255,0,0)'],
  ],
  Rainbow: [
    [0, 'rgb(150,0,90)'], [0.125, 'rgb(0,0,200)'],
    [0.25, 'rgb(0,25,255)'], [0.375, 'rgb(0,152,255)'],
    [0.5, 'rgb(44,255,150)'], [0.625, 'rgb(151,255,0)'],
    [0.75, 'rgb(255,234,0)'], [0.875, 'rgb(255,111,0)'],
    [1, 'rgb(255,0,0)'],
  ],
  Portland: [
    [0, 'rgb(12,51,131)'], [0.25, 'rgb(10,136,186)'],
    [0.5, 'rgb(242,211,56)'], [0.75, 'rgb(242,143,56)'],
    [1, 'rgb(217,30,30)'],
  ],
  Jet: [
    [0, 'rgb(0,0,131)'], [0.125, 'rgb(0,60,170)'],
    [0.375, 'rgb(5,255,255)'], [0.625, 'rgb(255,255,0)'],
    [0.875, 'rgb(250,0,0)'], [1, 'rgb(128,0,0)'],
  ],
  Hot: [
    [0, 'rgb(0,0,0)'], [0.3, 'rgb(230,0,0)'],
    [0.6, 'rgb(255,210,0)'], [1, 'rgb(255,255,255)'],
  ],
  Blackbody: [
    [0, 'rgb(0,0,0)'], [0.2, 'rgb(230,0,0)'],
    [0.4, 'rgb(230,210,0)'], [0.7, 'rgb(255,255,255)'],
    [1, 'rgb(160,200,255)'],
  ],
  Earth: [
    [0, 'rgb(0,0,130)'], [0.1, 'rgb(0,180,180)'],
    [0.2, 'rgb(40,210,40)'], [0.4, 'rgb(230,230,50)'],
    [0.6, 'rgb(120,70,20)'], [1, 'rgb(255,255,255)'],
  ],
  Electric: [
    [0, 'rgb(0,0,0)'], [0.15, 'rgb(30,0,100)'],
    [0.4, 'rgb(120,0,100)'], [0.6, 'rgb(160,90,0)'],
    [0.8, 'rgb(230,200,0)'], [1, 'rgb(255,250,220)'],
  ],
  Viridis: [
    [0, '#440154'], [0.06274509803921569, '#48186a'],
    [0.12549019607843137, '#472d7b'], [0.18823529411764706, '#424086'],
    [0.25098039215686274, '#3b528b'], [0.3137254901960784, '#33638d'],
    [0.3764705882352941, '#2c728e'], [0.4392156862745098, '#26828e'],
    [0.5019607843137255, '#21918c'], [0.5647058823529412, '#1fa088'],
    [0.6274509803921569, '#28ae80'], [0.6901960784313725, '#3fbc73'],
    [0.7529411764705882, '#5ec962'], [0.8156862745098039, '#84d44b'],
    [0.8784313725490196, '#addc30'], [0.9411764705882353, '#d8e219'],
    [1, '#fde725'],
  ],
  Cividis: [
    [0.000000, 'rgb(0,32,76)'], [0.058824, 'rgb(0,42,102)'],
    [0.117647, 'rgb(0,52,110)'], [0.176471, 'rgb(39,63,108)'],
    [0.235294, 'rgb(60,74,107)'], [0.294118, 'rgb(76,85,107)'],
    [0.352941, 'rgb(91,95,109)'], [0.411765, 'rgb(104,106,112)'],
    [0.470588, 'rgb(117,117,117)'], [0.529412, 'rgb(131,129,120)'],
    [0.588235, 'rgb(146,140,120)'], [0.647059, 'rgb(161,152,118)'],
    [0.705882, 'rgb(176,165,114)'], [0.764706, 'rgb(192,177,109)'],
    [0.823529, 'rgb(209,191,102)'], [0.882353, 'rgb(225,204,92)'],
    [0.941176, 'rgb(243,219,79)'], [1.000000, 'rgb(255,233,69)'],
  ],
} satisfies Record<string, Colorscale>;

export type ColorscaleName = keyof typeof scales;

/**
 * Plotly's named colorscales (scales.js). Names are case-sensitive, as in
 * Plotly (`'Viridis'`, not `'viridis'`), and there is no `_r` suffix.
 */
export const SCALES: Readonly<Record<ColorscaleName, Colorscale>> = scales;

/** scales.defaultScale: used whenever a colorscale is missing or invalid. */
export const DEFAULT_SCALE: Colorscale = scales.RdBu;

/**
 * layout.colorscale defaults (layout_attributes.js): the palettes that
 * `autocolorscale: true` picks from in calc, by the sign of [min, max].
 */
export const LAYOUT_COLORSCALE_DEFAULTS = {
  sequential: scales.Reds,
  sequentialminus: scales.Blues,
  diverging: scales.RdBu,
} as const;

export interface LayoutColorscale {
  sequential: Colorscale;
  sequentialminus: Colorscale;
  diverging: Colorscale;
}

/** Color.defaultLine: what makeColorScaleFunc returns for non-numeric, non-colour values. */
export const DEFAULT_LINE = '#444';

// ---------------------------------------------------------------- validation

function isPlainObject(v: unknown): v is Obj {
  return Object.prototype.toString.call(v) === '[object Object]' && Object.getPrototypeOf(v) === Object.prototype;
}

function isArrayOrTypedArray(v: unknown): v is ArrayLike<unknown> {
  return Array.isArray(v) || (ArrayBuffer.isView(v) && !(v instanceof DataView));
}

/** fast-isnumeric: finite numbers and numeric strings (not blank strings). */
export function isNumeric(n: unknown): boolean {
  if (typeof n === 'string') {
    if (n.trim() === '') return false;
    const x = +n;
    return x - x < 1;
  }
  if (typeof n !== 'number') return false;
  return n - n < 1;
}

/** Color.isValid (culori in Plotly; the shared CSS parser here). */
export function isValidColor(c: unknown): boolean {
  return typeof c === 'string' && parseColor(c) !== null;
}

/** scales.js isValidScaleArray. */
export function isValidScaleArray(scl: unknown): scl is Colorscale {
  if (!Array.isArray(scl) || scl.length < 2) return false;
  if (!scl[0] || !scl[scl.length - 1]) return false;
  if (+scl[0][0] !== 0 || +scl[scl.length - 1][0] !== 1) return false;
  let highestVal = 0;
  for (let i = 0; i < scl.length; i++) {
    const si = scl[i];
    if (!si || si.length !== 2 || +si[0] < highestVal || !isValidColor(si[1])) return false;
    highestVal = +si[0];
  }
  return true;
}

/** scales.js isValid: a scale name or a valid scale array. */
export function isValidScale(scl: unknown): boolean {
  if (typeof scl === 'string' && Object.prototype.hasOwnProperty.call(scales, scl)) return true;
  return isValidScaleArray(scl);
}

/**
 * scales.js get (the `colorscale` valType coerce): resolves a name, a JSON
 * string (even double-encoded) or an array; anything invalid gives `dflt`
 * (RdBu when omitted). Fractions come back as numbers.
 */
export function getScale(scl: unknown, dflt?: Colorscale | null): Colorscale {
  const d = dflt || DEFAULT_SCALE;
  if (!scl) return normalizeScale(d);
  let s: unknown = scl;
  const parse = () => {
    try {
      s = (typeof s === 'string' && Object.prototype.hasOwnProperty.call(scales, s) ? scales[s as ColorscaleName] : null) || JSON.parse(s as string);
    } catch {
      s = d;
    }
  };
  if (typeof s === 'string') {
    parse();
    // occasionally scl is double-JSON encoded...
    if (typeof s === 'string') parse();
  }
  if (!isValidScaleArray(s)) return normalizeScale(d);
  return normalizeScale(s);
}

function normalizeScale(scl: Colorscale): Colorscale {
  return scl.map((si) => [+si[0], si[1]] as [number, string]);
}

/** helpers.flipScale: reverses a scale (`reversescale`). */
export function flipScale(scl: Colorscale): Colorscale {
  const N = scl.length;
  const out: Colorscale = new Array(N);
  for (let i = N - 1, j = 0; i >= 0; i--, j++) out[j] = [1 - scl[i][0], scl[i][1]];
  return out;
}

/**
 * helpers.hasColorscale for one container (the trace for heatmap, `marker` for
 * scatter): whether Plotly runs colorscale defaults on it at all. For markers
 * call it with `trace.marker`; scatter/scattergl skip colorscale handling
 * entirely when this is false.
 */
export function hasColorscale(container: unknown, colorKey = 'color'): boolean {
  if (!isPlainObject(container)) return false;
  const color = container[colorKey];
  let isArrayWithOneNumber = false;
  if (isArrayOrTypedArray(color)) {
    for (let i = 0; i < color.length; i++) {
      if (isNumeric(color[i])) {
        isArrayWithOneNumber = true;
        break;
      }
    }
  }
  return (
    isArrayWithOneNumber ||
    container.showscale === true ||
    (isNumeric(container.cmin) && isNumeric(container.cmax)) ||
    isValidScale(container.colorscale) ||
    isPlainObject(container.colorbar)
  );
}

/** colorscale/layout_defaults.js: `layout.colorscale.{sequential,sequentialminus,diverging}`. */
export function supplyLayoutColorscaleDefaults(layoutColorscale?: unknown): LayoutColorscale {
  const lc = isPlainObject(layoutColorscale) ? layoutColorscale : {};
  return {
    sequential: getScale(lc.sequential, LAYOUT_COLORSCALE_DEFAULTS.sequential),
    sequentialminus: getScale(lc.sequentialminus, LAYOUT_COLORSCALE_DEFAULTS.sequentialminus),
    diverging: getScale(lc.diverging, LAYOUT_COLORSCALE_DEFAULTS.diverging),
  };
}

// ---------------------------------------------------------------- defaults + calc

export interface FullColorscale {
  /** 'c' for marker.color (cmin/cmax/cmid/cauto), 'z' for heatmap (zmin/...). */
  prefix: 'c' | 'z';
  /**
   * The resolved `colorscale` attribute as Plotly's fullData holds it after calc
   * (autocolorscale already applied), NOT reversed.
   */
  colorscale: Colorscale;
  /**
   * The scale actually mapped: `colorscale`, flipped when `reversescale`. Use
   * this for the LUT and the colorbar gradient.
   */
  scale: Colorscale;
  /** Final colour-domain bounds (`_cmin`/`_zmin` after calc), min !== max. */
  min: number;
  max: number;
  /** cauto / zauto after defaults. */
  auto: boolean;
  /** cmid / zmid when set and auto (otherwise undefined). */
  mid?: number;
  autocolorscale: boolean;
  reversescale: boolean;
  showscale: boolean;
  /** The user's colorbar container (plain object) or undefined; feed it to colorbarDefaults. */
  colorbar?: Obj;
}

export interface ColorscaleDefaultsOptions {
  /** 'c' for `marker` containers, 'z' for heatmap traces. */
  prefix: 'c' | 'z';
  /** Min/max of the numeric values mapped (marker.color or z). Non-finite: no numeric data. */
  dataMin: number;
  dataMax: number;
  /** The user's `layout.colorscale` (sequential / sequentialminus / diverging). */
  layoutColorscale?: Record<string, any>;
  /**
   * Default for `showscale`. Plotly: heatmap true; scatter markers
   * `isPlainObject(marker.colorbar)` (giving `marker.colorbar` turns the bar on).
   * When omitted it is derived that way from `prefix` and the container.
   */
  showscaleDefault?: boolean;
  /**
   * Default for `autocolorscale` when `colorscale` is not given: heatmap false,
   * scatter markers true (attributes.js autoColorDflt). Omitted: derived from prefix.
   */
  autocolorscaleDefault?: boolean;
}

function coerceBool(v: unknown, dflt: boolean): boolean {
  return v === true || v === false ? v : dflt;
}

/**
 * colorscale/defaults.js + colorscale/calc.js for one container, with the data
 * range supplied by the caller (Lib.aggNums over the colour values is done in
 * the worker). `coloraxis` sharing is not supported.
 */
export function supplyColorscaleDefaults(container: Record<string, any>, opts: ColorscaleDefaultsOptions): FullColorscale {
  const c = isPlainObject(container) ? container : {};
  const L = opts.prefix;

  // ---- defaults.js
  const minIn = c[L + 'min'];
  const maxIn = c[L + 'max'];
  // raw `<` like Plotly (numeric strings compare as strings there too)
  const validMinMax = isNumeric(minIn) && isNumeric(maxIn) && (minIn as number) < (maxIn as number);
  const auto = coerceBool(c[L + 'auto'], !validMinMax);
  let mid: number | undefined;
  let minSet: number | undefined;
  let maxSet: number | undefined;
  if (auto) {
    // dflt null: an invalid value is deleted (nestedProperty), i.e. undefined
    if (isNumeric(c[L + 'mid'])) mid = +c[L + 'mid'];
  } else {
    if (isNumeric(minIn)) minSet = +minIn;
    if (isNumeric(maxIn)) maxSet = +maxIn;
  }

  const sclIn = c.colorscale;
  const autoDflt = sclIn !== undefined ? !isValidScale(sclIn) : opts.autocolorscaleDefault ?? L === 'c';
  const autocolorscale = coerceBool(c.autocolorscale, autoDflt);
  let colorscale = getScale(sclIn, null);
  const reversescale = coerceBool(c.reversescale, false);
  const showDflt = opts.showscaleDefault ?? (L === 'z' ? true : isPlainObject(c.colorbar));
  const showscale = coerceBool(c.showscale, showDflt);

  // ---- calc.js
  const finiteOr0 = (v: number) => (Number.isFinite(v) ? v : 0);
  // Lib.aggNums on an empty array gives false (0 in arithmetic); widening below then yields [-0.5, 0.5]
  const dataMin = finiteOr0(opts.dataMin);
  const dataMax = finiteOr0(opts.dataMax);
  let min = minSet === undefined || auto ? dataMin : minSet;
  let max = maxSet === undefined || auto ? dataMax : maxSet;
  if (auto && mid !== undefined) {
    if (max - mid > mid - min) min = mid - (max - mid);
    else if (max - mid < mid - min) max = mid + (mid - min);
  }
  if (min === max) {
    min -= 0.5;
    max += 0.5;
  }
  if (autocolorscale) {
    const lc = supplyLayoutColorscaleDefaults(opts.layoutColorscale);
    if (min * max < 0) colorscale = lc.diverging;
    else if (min >= 0) colorscale = lc.sequential;
    else colorscale = lc.sequentialminus;
  }

  return {
    prefix: L,
    colorscale,
    scale: reversescale ? flipScale(colorscale) : colorscale,
    min,
    max,
    auto,
    mid,
    autocolorscale,
    reversescale,
    showscale,
    colorbar: isPlainObject(c.colorbar) ? c.colorbar : undefined,
  };
}

// ---------------------------------------------------------------- mapping

type RGBA255 = [number, number, number, number];

/** Color.rgbaArray: [r, g, b] in 0-255 (unrounded), alpha 0-1; invalid colours are black. */
export function rgbaArray(css: string): RGBA255 {
  const c = parseColor(css);
  if (!c) return [0, 0, 0, 1];
  const cl = (v: number) => (v > 0 ? (v > 1 ? 1 : v) : 0);
  return [cl(c[0]) * 255, cl(c[1]) * 255, cl(c[2]) * 255, cl(c[3])];
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v || 0));
// Color.snap01: 6 decimals of an 8-bit step, so 212.49999999999997 still rounds to 213
const snap01 = (v: number) => Math.round(v * 255e6) / 255e6;
/** culori serializeRgb channel after Plotly's snap: 0-255 float to the integer Plotly prints. */
const toByte = (v255: number) => Math.round(clamp01(snap01(v255 / 255)) * 255);
const twoDecimals = (v: number) => Math.round(v * 100) / 100;

/** Color.rgbaArrayToString: culori formatRgb of 0-255 channels (snapped) and 0-1 alpha. */
export function rgbaArrayToString(c: ArrayLike<number>): string {
  const r = toByte(c[0]);
  const g = toByte(c[1]);
  const b = toByte(c[2]);
  const a = c[3];
  if (a === undefined || a === 1) return `rgb(${r}, ${g}, ${b})`;
  return `rgba(${r}, ${g}, ${b}, ${twoDecimals(clamp01(a))})`;
}

/** d3 v3 bisectRight. */
function bisectRight(a: number[], x: number, lo: number, hi: number) {
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    // d3_ascending(a[mid], x) > 0
    if (a[mid] > x) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/** d3 v3 d3_uninterpolateClamp. */
function uninterpolateClamp(a: number, b: number) {
  b = b - a || 1 / (b - a);
  return (x: number) => Math.max(0, Math.min(1, (x - a) / b));
}

/** d3 v3 interpolateArray of numbers (d3_interpolateNumber: a * (1 - t) + b * t). */
function interpolateArray(a: number[], b: number[]) {
  return (t: number) => {
    const out = new Array<number>(a.length);
    for (let i = 0; i < a.length; i++) out[i] = a[i] * (1 - t) + b[i] * t;
    return out;
  };
}

/**
 * d3 v3 `scale.linear().domain(domain).range(range).clamp(true)` with array
 * ranges (bilinear for 2 stops, polylinear otherwise).
 */
function d3LinearClamp(domain: number[], range: number[][]): (x: number) => number[] {
  const k = Math.min(domain.length, range.length) - 1;
  if (k === 1) {
    const u = uninterpolateClamp(domain[0], domain[1]);
    const i = interpolateArray(range[0], range[1]);
    return (x) => i(u(x));
  }
  if (domain[k] < domain[0]) {
    domain = domain.slice().reverse();
    range = range.slice().reverse();
  }
  const us: ((x: number) => number)[] = [];
  const is: ((t: number) => number[])[] = [];
  for (let j = 1; j <= k; j++) {
    us.push(uninterpolateClamp(domain[j - 1], domain[j]));
    is.push(interpolateArray(range[j - 1], range[j]));
  }
  return (x) => {
    const j = bisectRight(domain, x, 1, k) - 1;
    return is[j](us[j](x));
  };
}

/** helpers.extractScale: data-space domain and colour range for a resolved colorscale. */
export function extractScale(full: Pick<FullColorscale, 'scale' | 'min' | 'max'>): { domain: number[]; range: string[] } {
  const { scale, min, max } = full;
  return {
    domain: scale.map((si) => min + si[0] * (max - min)),
    range: scale.map((si) => si[1]),
  };
}

const fnCache = new WeakMap<object, (v: unknown) => string>();

/**
 * helpers.makeColorScaleFunc for a resolved colorscale: numbers map to
 * `rgb(...)`/`rgba(...)` strings, valid colour strings pass through, anything
 * else is Color.defaultLine.
 */
export function makeColorScaleFunc(full: Pick<FullColorscale, 'scale' | 'min' | 'max'>): (v: unknown) => string {
  const { domain, range } = extractScale(full);
  const f = d3LinearClamp(domain, range.map(rgbaArray));
  return (v: unknown) => {
    if (isNumeric(v)) return rgbaArrayToString(f(+(v as number)));
    if (isValidColor(v)) return v as string;
    return DEFAULT_LINE;
  };
}

/** CSS colour Plotly gives value `v` (hover labels, SVG markers). */
export function colorForValue(full: FullColorscale, v: number): string {
  let f = fnCache.get(full);
  if (!f) fnCache.set(full, (f = makeColorScaleFunc(full)));
  return f(v);
}

/**
 * RGBA8 lookup table for the GPU: entry i is the colour at fraction
 * i / (n - 1) of [min, max], interpolated exactly as Plotly does (d3 v3 linear
 * scale over the stops in sRGB 0-255, clamped), so entry 0 is the first stop's
 * colour and entry n-1 the last's. Pass `full.scale` (reversescale applied).
 *
 * `rounding` picks which Plotly path the bytes reproduce (they differ by at
 * most 1 when a channel lands within 1e-6 of .5):
 * - 'color' (default): the colour strings scatter/scattergl markers and hover
 *   use (6-decimal snap, then round; alpha rounded to 2 decimals).
 * - 'heatmap': heatmap/plot.js pixels (`Math.round` per channel,
 *   `Math.round(alpha * 255)`).
 *
 * In the shader: t = clamp((v - min) / (max - min), 0, 1), sample at
 * (t * (n - 1) + 0.5) / n with LINEAR filtering.
 */
export function colorscaleLUT(scale: Colorscale, n = 256, rounding: 'color' | 'heatmap' = 'color'): Uint8Array {
  const size = Math.max(2, Math.floor(n));
  const f = d3LinearClamp(scale.map((s) => +s[0]), scale.map((s) => rgbaArray(s[1])));
  const out = new Uint8Array(size * 4);
  const heat = rounding === 'heatmap';
  for (let i = 0; i < size; i++) {
    const c = f(i / (size - 1));
    for (let k = 0; k < 3; k++) out[i * 4 + k] = heat ? Math.round(c[k]) : toByte(c[k]);
    const a = clamp01(c[3]);
    out[i * 4 + 3] = Math.round((heat || a === 1 ? a : twoDecimals(a)) * 255);
  }
  return out;
}

/** Normalised LUT coordinate in [0, 1] for value v (what the shader computes). */
export function colorscaleFraction(full: Pick<FullColorscale, 'min' | 'max'>, v: number): number {
  const d = full.max - full.min;
  return clamp01(d ? (v - full.min) / d : 0);
}

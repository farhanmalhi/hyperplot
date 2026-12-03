/**
 * hovertemplate: Plotly's `%{...}` substitution for hover labels, the
 * per-point template pick, `<extra>` extraction into the trace-name box, and
 * the event-data variables a scatter / scattergl / heatmap point exposes.
 *
 * Ported from plotly.js v4.3.1 (src/lib/index.js templateFormatString,
 * hovertemplateString, templateString, numberFormat, adjustFormat,
 * warnBadFormat; src/lib/nested_property.js; src/components/fx/hover.js
 * _hover's hovertemplate pick and getHoverLabelText; src/components/fx/calc.js;
 * src/components/fx/helpers.js makeEventData and appendArrayPointValue;
 * src/plots/plots.js fillMetaTextHelpers and getFormatter;
 * src/plot_api/plot_schema.js findArrayAttributes; src/plots/template_attributes.js
 * templatefallbackAttrs) so labels match Plotly exactly. plotly.js is
 * Copyright (c) Plotly, Inc. and released under the MIT license.
 *
 * How Plotly resolves `%{key[:d3-format | |d3-time-format]}`:
 *   1. Look `key` up in each data object in turn, Plotly passing
 *      [eventData, trace._meta]: an own property named exactly `key` wins
 *      (so 'marker.color' matches the flat key appendArrayPointValue writes);
 *      otherwise a dotted / bracketed path (`customdata[1]`, `fullData.name`)
 *      is followed with nestedProperty. `null` counts as found.
 *   2. Not found: the template's fallback (`hovertemplatefallback`, default
 *      '-'; `false` prints the `%{...}` specifier itself), with a console
 *      warning for the first 10 misses per page.
 *   3. With `:fmt`, numbers go through d3-format in the layout's locale
 *      (separators, currency, grouping) after Plotly's adjustFormat; with
 *      `|fmt` the value is read as a date (Lib.dateTime2ms) and formatted in
 *      UTC with Plotly's extra %{n}f and %h directives.
 *   4. Without a format, `labels[key + 'Label']` replaces the raw value when
 *      present: `%{x}`, `%{y}`, `%{z}` print the axis-formatted hover labels
 *      (hoverformat, dates as on the axis) while `%{x:.2f}` formats the raw
 *      value. Everything else (`%{customdata}`, `%{text}`, ...) prints raw.
 *   5. `%{xother}` / `%{yother}` (and `_xother`, `xother_`, `_xother_`, adding a
 *      space on that side) print "(label)" for points whose x (y) differs
 *      from the common label in hovermode x (y), and '' otherwise.
 * Substituted values are not escaped: a value holding `<b>` is styled text.
 * Afterwards the first `<extra>...</extra>` (to the last `</extra>`) is cut
 * out and becomes the secondary label, tags stripped except
 * br/sub/sup/b/i/em/s/u; `<extra></extra>` leaves it empty, hiding the box.
 */
import { formatLocale, formatSpecifier } from 'd3-format';
import { formatDate, isNumeric, libDateTime2ms } from './dates';
import { plainText } from '../overlay/styledtext';

type Obj = Record<string, unknown>;

/** Lib.TEMPLATE_STRING_REGEX */
export const TEMPLATE_STRING_REGEX = /%{([^\s%{}:]*)([:|\|][^}]*)?}/g;
const SIMPLE_PROPERTY_REGEX = /^\w*$/;
const TEMPLATE_STRING_FORMAT_SEPARATOR = /^[:|\|]/;
/** fx/hover.js EXTRA_STRING_REGEX */
export const EXTRA_STRING_REGEX = /<extra>([\s\S]*)<\/extra>/;
/** tags fx/hover.js plainText keeps in the name / `<extra>` label */
export const NAME_ALLOWED_TAGS: readonly string[] = ['br', 'sub', 'sup', 'b', 'i', 'em', 's', 'u'];
/** template_attributes.js templatefallbackAttrs dflt */
export const DEFAULT_TEMPLATE_FALLBACK = '-';

/**
 * Thrown where Plotly itself throws while building the label, so the caller
 * can draw nothing as Plotly ends up doing: a property path nestedProperty
 * rejects (`%{a.__proto__}`, `%{a[-1]}`, `%{a.[0]}`), or a hovertemplate
 * array whose entry for the point is empty or not a string
 * (Plotly then falls back to the whole array and calls `.replace` on it).
 */
export class HovertemplateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HovertemplateError';
  }
}

// --------------------------------------------------------------------------
// logging (Lib.warn; hovertemplateWarnings is per page, shared by every chart)
// --------------------------------------------------------------------------

/** Lib.warn with Plotly's default config.logging = 1 */
const plotlyWarn = (msg: string) => {
  console.trace('WARN:', msg);
};

const hovertemplateWarnings = { max: 10, count: 0, name: 'hovertemplate' };
const seenBadFormats = new Set<string>();

/** Reset the per-page warning state (the missing-variable count and the bad formats seen). */
export function resetHovertemplateWarnings(): void {
  hovertemplateWarnings.count = 0;
  seenBadFormats.clear();
}

// --------------------------------------------------------------------------
// nested_property.js (getter only)
// --------------------------------------------------------------------------

function isArrayOrTypedArray(a: unknown): a is ArrayLike<unknown> {
  return Array.isArray(a) || (ArrayBuffer.isView(a) && !(a instanceof DataView));
}

type Getter = (retainNull?: boolean) => unknown;

/**
 * Lib.nestedProperty(container, propStr).get: follow 'a.b[0].c'. `[-1]`
 * inside a path maps over an array (one value if all equal). Throws
 * HovertemplateError for the strings Plotly throws 'bad property string' on.
 */
export function nestedProperty(container: unknown, propStr: string): Getter {
  if (propStr.slice(-4) === '[-1]') throw new HovertemplateError('bad property string');

  const propParts: (string | number)[] = propStr.split('.');
  for (let j = 0; j < propParts.length; j++) {
    // guard against polluting __proto__ and other internals
    if (String(propParts[j]).slice(0, 2) === '__') throw new HovertemplateError('bad property string');
  }

  // check for parts of the nesting hierarchy that are numbers (ie array elements)
  let j = 0;
  while (j < propParts.length) {
    // look for non-bracket chars, then any number of [##] blocks
    const indexed = String(propParts[j]).match(/^([^\[\]]*)((\[\-?[0-9]*\])+)$/);
    if (indexed) {
      if (indexed[1]) propParts[j] = indexed[1];
      // allow propStr to start with bracketed array indices
      else if (j === 0) propParts.splice(0, 1);
      else throw new HovertemplateError('bad property string');

      const indices = indexed[2].slice(1, -1).split('][');
      for (let i = 0; i < indices.length; i++) {
        j++;
        propParts.splice(j, 0, Number(indices[i]));
      }
    }
    j++;
  }

  if (typeof container !== 'object') return () => undefined;
  return npGet(container, propParts);
}

function npGet(cont: unknown, parts: (string | number)[]): Getter {
  return (retainNull?: boolean) => {
    let curCont = cont as any;
    let i: number;

    for (i = 0; i < parts.length - 1; i++) {
      const curPart = parts[i];
      if (curPart === -1) {
        let allSame = true;
        const out: unknown[] = [];
        for (let k = 0; k < curCont.length; k++) {
          out[k] = npGet(curCont[k], parts.slice(i + 1))(retainNull);
          if (out[k] !== out[0]) allSame = false;
        }
        return allSame ? out[0] : out;
      }
      if (typeof curPart === 'number' && !isArrayOrTypedArray(curCont)) {
        return undefined;
      }
      curCont = curCont[curPart];
      if (typeof curCont !== 'object' || curCont === null) {
        return undefined;
      }
    }

    // only hit this if parts.length === 1
    if (typeof curCont !== 'object' || curCont === null) return undefined;

    const out = curCont[parts[i]];
    if (!retainNull && out === null) return undefined;
    return out;
  };
}

// --------------------------------------------------------------------------
// number and date formatting (plots.js getFormatter, Lib.numberFormat)
// --------------------------------------------------------------------------

/** The parts of the layout locale Plotly's template formatting uses. */
export interface TemplateLocale {
  /** fullLayout.separators: decimal point then thousands separator (default '.,') */
  separators?: string;
  /** config.locale's d3 `grouping` (default [3]) */
  grouping?: number[];
  /** config.locale's d3 `currency` (default ['$', '']) */
  currency?: [string, string];
}

/**
 * Lib.adjustFormat: add d3's `~` (trim insignificant zeros) to bare f / p / s
 * / % formats, as Plotly does before every d3-format call.
 */
export function adjustFormat(formatStr: string): string {
  if (!formatStr || /^\d[.]\df/.test(formatStr) || /[.]\d%/.test(formatStr)) return formatStr;

  if (formatStr === '0.f') return '~f';
  if (/^\d%/.test(formatStr)) return '~%';
  if (/^\ds/.test(formatStr)) return '~s';

  // A d3-format spec may begin with a sign flag (+, -, (, space). Look past
  // that prefix before deciding whether to trim, and reattach it.
  const prefix = (formatStr.match(/^[+\-( ]?/) || [''])[0];
  const rest = formatStr.slice(prefix.length);

  // try adding tilde to trim trailing zeros; leave symbol-led specs ($, #)
  // untrimmed, since the symbol isn't part of the prefix we stripped above
  if (!/^[~,.0$#]/.test(rest) && /[&fps]/.test(rest)) return prefix + '~' + rest;

  return formatStr;
}

type NumFmt = (v: unknown) => string;
const localeCache = new Map<string, { format: (spec: string) => NumFmt; specs: Map<string, NumFmt> }>();

/**
 * d3-format as Plotly 4.3.1 runs it (d3-format 1.4.5): this package's d3-format
 * 3 differs in two ways we undo here: its default minus is U+2212 where 1.4.5
 * writes '-', and its `r` / `p` types print 0 as "0" where 1.4.5 keeps the
 * precision ("0.00000" for `.6r`).
 */
function d3v1Locale(separators: string, grouping: number[], currency: [string, string]) {
  const key = separators + '\u0000' + grouping.join(',') + '\u0000' + currency.join('\u0000');
  let entry = localeCache.get(key);
  if (!entry) {
    const locale = formatLocale({
      decimal: separators.charAt(0),
      thousands: separators.charAt(1),
      grouping,
      currency,
      minus: '-',
    });
    const format = (spec: string): NumFmt => {
      const f = locale.format(spec);
      const s = formatSpecifier(spec);
      if (s.type === 'r' || s.type === 'p') {
        // 1.4.5's formatRounded(0, p) is (0).toFixed(p - 1); same prefix, suffix, padding
        const p = s.precision === undefined ? 6 : Math.max(1, Math.min(21, s.precision));
        s.type = s.type === 'r' ? 'f' : '%';
        s.precision = p - 1;
        const zero = locale.format(s.toString());
        return (v) => (+(v as number) === 0 ? zero(v as number) : f(v as number));
      }
      return f as NumFmt;
    };
    entry = { format, specs: new Map() };
    if (localeCache.size > 32) localeCache.clear();
    localeCache.set(key, entry);
  }
  return entry;
}

/**
 * fullLayout._d3locale.numberFormat(formatStr): d3-format in the layout's
 * locale after adjustFormat; an invalid spec warns once and formats with String.
 */
export function templateNumberFormat(formatStr: string, locale: TemplateLocale = {}, warn: (msg: string) => void = plotlyWarn): NumFmt {
  const entry = d3v1Locale(locale.separators ?? '.,', locale.grouping ?? [3], locale.currency ?? ['$', '']);
  let fn = entry.specs.get(formatStr);
  if (fn) return fn;
  try {
    fn = entry.format(adjustFormat(formatStr));
  } catch {
    // Lib.warnBadFormat
    const key = String(formatStr);
    if (!seenBadFormats.has(key)) {
      seenBadFormats.add(key);
      warn('encountered bad format: "' + key + '"');
    }
    return (v) => String(v); // Lib.noFormat
  }
  if (entry.specs.size > 256) entry.specs.clear();
  entry.specs.set(formatStr, fn);
  return fn;
}

/**
 * `%{v|fmt}`: Lib.dateTime2ms then Lib.formatDate(ms, fmt) in UTC with the
 * en-US locale. `fmt` is never empty: in `%{x|}` the key regex takes the '|'.
 * Values that aren't dates (e.g. epoch ms numbers) format as Invalid Date.
 */
function templateDateFormat(value: unknown, fmt: string): string {
  return formatDate(libDateTime2ms(value), fmt, undefined);
}

// --------------------------------------------------------------------------
// templateFormatString / hovertemplateString / templateString
// --------------------------------------------------------------------------

export interface HovertemplateStringParams {
  /** the template */
  template: string;
  /** objects searched in order for each variable (Plotly: [eventData, trace._meta]); falsy entries skipped */
  data?: unknown[];
  /** `key + 'Label'` entries replace unformatted values; `xother`/`yother` live here too */
  labels?: Obj;
  /** value for missing variables; `false` keeps the specifier. Passed through as is (undefined prints "undefined") */
  fallback?: unknown;
  locale?: TemplateLocale;
  /** Lib.warn sink (default: console.trace('WARN:', msg), as Plotly with logging 1) */
  warn?: (msg: string) => void;
}

const hasOwn = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/**
 * Lib.hovertemplateString (templateFormatString with the hovertemplate warning
 * counter). See the module comment for the resolution rules.
 */
export function hovertemplateString(params: HovertemplateStringParams): string {
  const { data = [], fallback, labels = {}, template, locale } = params;
  const warn = params.warn ?? plotlyWarn;
  const opts = hovertemplateWarnings;

  return template.replace(TEMPLATE_STRING_REGEX, (match: string, key: string, format: string | undefined) => {
    const isOther = key === 'xother' || key === 'yother';
    const isSpaceOther = key === '_xother' || key === '_yother';
    const isSpaceOtherSpace = key === '_xother_' || key === '_yother_';
    const isOtherSpace = key === 'xother_' || key === 'yother_';
    const hasOther = isOther || isSpaceOther || isOtherSpace || isSpaceOtherSpace;

    // Remove underscores from key
    if (isSpaceOther || isSpaceOtherSpace) key = key.substring(1);
    if (isOtherSpace || isSpaceOtherSpace) key = key.substring(0, key.length - 1);

    let value: unknown = undefined;
    if (hasOther) {
      // 'other' specifiers that are undefined return an empty string by design
      if (labels[key] === undefined) return '';
      value = labels[key];
    } else {
      for (const obj of data) {
        if (!obj) continue;
        if (hasOwn(obj as object, key)) {
          value = (obj as Obj)[key];
          break;
        }

        if (!SIMPLE_PROPERTY_REGEX.test(key)) {
          // true here means don't convert null to undefined
          value = nestedProperty(obj, key)(true);
        }
        if (value !== undefined) break;
      }
    }

    if (value === undefined) {
      const { count, max, name } = opts;
      const fallbackValue = fallback === false ? match : fallback;
      if (count < max) {
        warn(
          [
            `Variable '${key}' in ${name} could not be found!`,
            'Please verify that the template is correct.',
            `Using value: '${fallbackValue}'.`,
          ].join(' '),
        );
      }
      if (count === max) warn(`Too many '${name}' warnings - additional warnings will be suppressed.`);
      opts.count++;

      return String(fallbackValue);
    }

    if (format) {
      if (format[0] === ':') {
        if (value !== '') {
          // e.g. skip missing data on heatmap
          value = templateNumberFormat(format.replace(TEMPLATE_STRING_FORMAT_SEPARATOR, ''), locale, warn)(value);
        }
      }

      if (format[0] === '|') {
        value = templateDateFormat(value, format.replace(TEMPLATE_STRING_FORMAT_SEPARATOR, ''));
      }
    } else {
      const keyLabel = key + 'Label';
      if (hasOwn(labels, keyLabel)) value = labels[keyLabel];
    }

    if (hasOther) {
      value = '(' + value + ')';
      if (isSpaceOther || isSpaceOtherSpace) value = ' ' + value;
      if (isOtherSpace || isSpaceOtherSpace) value = value + ' ';
    }

    return String(value);
  });
}

/**
 * Lib.templateString: plain substitution, no formats, missing -> ''. Plotly
 * runs the trace name through it with trace._meta (`name: 'A %{meta[0]}'`).
 */
export function templateString(str: string, obj: Obj): string {
  const getterCache = new Map<string, Getter>();
  return str.replace(TEMPLATE_STRING_REGEX, (_dummy, key: string) => {
    let v: unknown;
    if (SIMPLE_PROPERTY_REGEX.test(key)) {
      v = (obj as any)[key];
    } else {
      let g = getterCache.get(key);
      if (!g) getterCache.set(key, (g = nestedProperty(obj, key)));
      v = g(true); // true means don't replace undefined with null
    }
    return v !== undefined ? String(v) : '';
  });
}

// --------------------------------------------------------------------------
// per-point application (fx/hover.js)
// --------------------------------------------------------------------------

/**
 * The hover point's labels, as cleanPoint leaves them on Plotly's hover
 * point. Leave out what Plotly wouldn't set: keys are tested for presence.
 */
export interface HoverLabels {
  /** Axes.hoverLabelText(xaxis, xLabelVal, trace.xhoverformat) */
  xLabel?: string;
  /** Axes.hoverLabelText(yaxis, yLabelVal, trace.yhoverformat) */
  yLabel?: string;
  /** heatmap: Axes.tickText(dummy z axis, zVal, 'hover').text */
  zLabel?: string;
  /** xaxis.c2d(xLabelVal), the value `%{xother:fmt}` formats (default: eventData.x) */
  xVal?: unknown;
  /** yaxis.c2d(yLabelVal) (default: eventData.y) */
  yVal?: unknown;
  [key: string]: unknown;
}

export interface HovertemplateInput {
  /** fullData[i].hovertemplate: a string or a per-point array */
  hovertemplate: unknown;
  /** scatter / scattergl point index into a hovertemplate array; heatmap: omit (Plotly never picks per cell) */
  pointNumber?: number;
  /** the point's event data (see pointEventData), searched first */
  eventData: Obj;
  /** trace._meta (see traceMeta), searched second */
  meta?: Obj;
  labels?: HoverLabels;
  /** fullData[i].hovertemplatefallback; undefined means Plotly's default '-' */
  fallback?: unknown;
  /** the hover point's name: fullData[i].name */
  name?: string;
  /** hoverlabel.namelength for this point; Plotly defaults it to -1 (no limit) on hovertemplate traces */
  nameLength?: number;
  /** layout.hovermode (default 'closest'); 'x' / 'y' (unified too) enable %{xother} / %{yother} */
  hovermode?: string;
  /**
   * The common label: the first hover point's xLabel (yLabel) in hovermode x
   * (y). Defaults to this point's own label, so `%{xother}` stays empty.
   */
  commonLabel?: string;
  locale?: TemplateLocale;
  warn?: (msg: string) => void;
}

export interface HovertemplateResult {
  /** the main label's pseudo-html, `<extra>` removed */
  text: string;
  /** the `<extra>` content after plainText, or undefined when the template has no `<extra>` */
  extra: string | undefined;
  /**
   * the secondary (trace name) label Plotly shows: `extra` when given, else the
   * trace name through templateString(name, meta) and plainText. Plotly draws
   * the box only when `name && name !== text`.
   */
  name: string;
}

/**
 * fx/hover.js: `pt.hovertemplate = cd[index].ht || trace.hovertemplate || false`,
 * where fx/calc.js copied a hovertemplate array into calcdata (`ht`). For a
 * scatter point that is the array entry; an empty entry yields the array itself.
 */
export function pickHovertemplate(hovertemplate: unknown, pointNumber?: number): unknown {
  let ht: unknown = false;
  if (typeof pointNumber === 'number' && isArrayOrTypedArray(hovertemplate)) ht = hovertemplate[pointNumber];
  return ht || hovertemplate || false;
}

/**
 * The hover label text Plotly builds from a hovertemplate (getHoverLabelText).
 * Returns null when the point has no hovertemplate (Plotly then builds the
 * hoverinfo label). Throws HovertemplateError where Plotly throws.
 */
export function applyHovertemplate(input: HovertemplateInput): HovertemplateResult | null {
  const template = pickHovertemplate(input.hovertemplate, input.pointNumber);
  if (!template) return null;
  if (typeof template !== 'string') throw new HovertemplateError('template.replace is not a function');

  const nameLength = input.nameLength ?? -1;
  const meta = input.meta;

  let name = '';
  if (input.name) {
    let n = input.name;
    if (meta) n = templateString(n, meta);
    name = plainText(n || '', { len: nameLength, allowedTags: NAME_ALLOWED_TAGS });
  }

  // labels = d.hovertemplateLabels || d: only keys Plotly would have set
  const labels: Obj = {};
  for (const [k, v] of Object.entries(input.labels ?? {})) if (v !== undefined) labels[k] = v;

  const hovermode = input.hovermode ?? 'closest';
  const h0 = hovermode.charAt(0);
  if (h0 === 'x' || h0 === 'y') {
    const own = labels[h0 + 'Label'];
    const t0 = 'commonLabel' in input ? input.commonLabel : own;
    if (own !== t0) {
      labels[h0 + 'other'] = h0 + 'Val' in labels ? labels[h0 + 'Val'] : own === undefined ? undefined : input.eventData[h0];
      labels[h0 + 'otherLabel'] = own;
    }
  }

  let text = hovertemplateString({
    data: [input.eventData || {}, meta],
    fallback: input.fallback === undefined ? DEFAULT_TEMPLATE_FALLBACK : input.fallback,
    labels,
    locale: input.locale,
    template,
    warn: input.warn,
  });

  let extra: string | undefined;
  text = text.replace(EXTRA_STRING_REGEX, (_m, ex: string) => {
    // assign name for secondary text label
    extra = name = plainText(ex || '', { len: nameLength, allowedTags: NAME_ALLOWED_TAGS });
    // remove from main text label
    return '';
  });

  return { text, extra, name };
}

// --------------------------------------------------------------------------
// variables: event data and trace._meta (fx/helpers.js, plots.js)
// --------------------------------------------------------------------------

export type HoverTraceType = 'scatter' | 'scattergl' | 'heatmap';

const BASE_ARRAYS = ['ids', 'customdata', 'meta'];
const HOVERLABEL_ARRAYS = [
  'hoverlabel.bgcolor', 'hoverlabel.bordercolor', 'hoverlabel.font.family', 'hoverlabel.font.size',
  'hoverlabel.font.color', 'hoverlabel.font.weight', 'hoverlabel.font.style', 'hoverlabel.font.variant',
  'hoverlabel.font.textcase', 'hoverlabel.font.lineposition', 'hoverlabel.font.shadow', 'hoverlabel.align',
  'hoverlabel.namelength',
];
const FONT_ALL = ['family', 'size', 'color', 'weight', 'style', 'variant', 'textcase', 'lineposition', 'shadow'];
const FONT_GL = ['family', 'size', 'color', 'weight', 'style', 'variant'];

/**
 * The per-point (`arrayOk` / data_array) attributes of each trace type, in
 * Plotly's schema crawl order, grouped by the condition under which the trace
 * defaults keep them in fullData. (`hoverinfo` is never coerced on a
 * hovertemplate trace; colorbar tickvals/ticktext are excluded by Plotly.)
 */
export const POINT_ARRAY_ATTRS = {
  scatter: {
    always: [...BASE_ARRAYS, ...HOVERLABEL_ARRAYS, 'x', 'y', 'text', 'hovertext', 'hovertemplate'],
    lines: ['line.backoff'],
    fill: ['fillpattern.shape', 'fillpattern.path', 'fillpattern.bgcolor', 'fillpattern.fgcolor', 'fillpattern.size', 'fillpattern.solidity'],
    markers: [
      'marker.symbol', 'marker.opacity', 'marker.angle', 'marker.standoff', 'marker.size', 'marker.line.width',
      'marker.line.dash', 'marker.line.color', 'marker.gradient.type', 'marker.gradient.color', 'marker.color',
    ],
    text: ['texttemplate', 'textposition', ...FONT_ALL.map((k) => 'textfont.' + k)],
  },
  scattergl: {
    always: [...BASE_ARRAYS, ...HOVERLABEL_ARRAYS, 'x', 'y', 'text', 'hovertext', 'hovertemplate'],
    lines: [] as string[],
    fill: [] as string[],
    markers: ['marker.color', 'marker.symbol', 'marker.angle', 'marker.size', 'marker.opacity', 'marker.line.color', 'marker.line.width'],
    text: ['textposition', ...FONT_GL.map((k) => 'textfont.' + k), 'texttemplate'],
  },
  heatmap: {
    always: [...BASE_ARRAYS, ...HOVERLABEL_ARRAYS, 'z', 'x', 'y', 'text', 'hovertext', 'hovertemplate'],
    lines: [] as string[],
    fill: [] as string[],
    markers: [] as string[],
    text: [] as string[],
  },
} as const;

/** fx/helpers.js pointKeyMap (only `ids` applies to these traces) */
const POINT_KEY_MAP: Record<string, string> = { ids: 'id', locations: 'location', labels: 'label', values: 'value', 'marker.colors': 'color', parents: 'parent' };

const getPath = (obj: unknown, astr: string): unknown => {
  let cur = obj as any;
  for (const p of astr.split('.')) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = cur[p];
  }
  return cur;
};

/**
 * trace._arrayAttrs: the attributes of `trace` that hold arrays and survive
 * Plotly's defaults for this trace type, given the resolved `mode` (scatter /
 * scattergl) and `fill` (scatter).
 */
export function pointArrayAttrs(type: HoverTraceType, trace: Obj, mode = '', fill = 'none'): string[] {
  const groups = POINT_ARRAY_ATTRS[type];
  const parts = mode.split('+');
  const candidates: string[] = [...groups.always];
  if (parts.includes('lines')) candidates.push(...groups.lines);
  if (fill !== 'none') candidates.push(...groups.fill);
  if (parts.includes('markers')) {
    const gradientType = getPath(trace, 'marker.gradient.type');
    for (const a of groups.markers) {
      // marker_defaults: gradient.color only when gradient.type isn't 'none' (its default)
      if (a === 'marker.gradient.color' && (gradientType === undefined || gradientType === 'none')) continue;
      candidates.push(a);
    }
  }
  if (parts.includes('text')) candidates.push(...groups.text);
  return candidates.filter((a) => isArrayOrTypedArray(getPath(trace, a)));
}

/** fx/helpers.js getPointData */
function getPointData(val: any, pointNumber: number | [number, number]): unknown {
  if (Array.isArray(pointNumber)) {
    if (isArrayOrTypedArray(val) && isArrayOrTypedArray(val[pointNumber[0]])) {
      return (val[pointNumber[0]] as any)[pointNumber[1]];
    }
    return undefined;
  }
  return val[pointNumber];
}

/** fx/helpers.js appendArrayPointValue: copy each array attribute's entry for the point, keyed by attribute string. */
export function appendArrayPointValue(pointData: Obj, trace: Obj, arrayAttrs: readonly string[], pointNumber: number | [number, number]): void {
  for (const astr of arrayAttrs) {
    const key = POINT_KEY_MAP[astr] || astr;
    if (pointData[key] === undefined) {
      const pointVal = getPointData(getPath(trace, astr), pointNumber);
      if (pointVal !== undefined) pointData[key] = pointVal;
    }
  }
}

export interface PointEventInput {
  type: HoverTraceType;
  /** gd.data[i], the user's trace: exposed as `data`, and its per-point arrays are copied in */
  trace: Obj;
  /** gd._fullData[i]: exposed as `fullData` (default: `trace`) */
  fullTrace?: unknown;
  /** scatter / scattergl: fullData mode (Plotly's default is 'lines+markers' under 20 points, else 'lines') */
  mode?: string;
  /** scatter: fullData fill (default 'none') */
  fill?: string;
  curveNumber: number;
  /** scatter / scattergl: the point index; heatmap: [row, col] */
  pointNumber: number | [number, number];
  /** xaxis.c2d of the hovered x: numbers on linear axes, 'YYYY-MM-DD HH:MM:SS' strings on date axes */
  x: unknown;
  y: unknown;
  /**
   * heatmap: the cell's calcdata z (numeric values as numbers, else undefined).
   * Omitted: computed from trace.z[row][col] like heatmap calc's clean2dArray
   * (untransposed z only).
   */
  z?: unknown;
  xaxis?: unknown;
  yaxis?: unknown;
}

/**
 * makeEventData (no module eventData hook for these traces) plus
 * appendArrayPointValue: the object `%{...}` looks variables up in first,
 * also the hover/click event point. Plotly adds `bbox`, `xPixel` and `yPixel`
 * before the label is built; add them to the result when you have them, since
 * templates can use them.
 *
 * Variables: data, fullData, curveNumber, pointNumber, pointIndex, x, y,
 * xaxis, yaxis, z (heatmap; the raw trace.z entry in a gap), and the point's
 * entry of every per-point array attribute under its attribute string: id,
 * customdata, meta (an array meta), text, hovertext, hovertemplate,
 * hoverlabel.*, marker.color / marker.size / ... (markers modes), textposition
 * / textfont.* (text modes). Heatmap arrays are read as [row][col].
 */
export function pointEventData(p: PointEventInput): Obj {
  const out: Obj = {
    data: p.trace,
    fullData: p.fullTrace === undefined ? p.trace : p.fullTrace,
    curveNumber: p.curveNumber,
    pointNumber: p.pointNumber,
  };
  out.pointIndex = p.pointNumber;
  out.x = p.x;
  out.y = p.y;
  if (p.xaxis) out.xaxis = p.xaxis;
  if (p.yaxis) out.yaxis = p.yaxis;

  if (p.type === 'heatmap') {
    let z = p.z;
    if (!('z' in p) && Array.isArray(p.pointNumber)) {
      // clean2dArray: numeric -> number, anything else -> BADNUM
      const raw = getPointData(p.trace.z, p.pointNumber);
      z = isNumeric(raw) ? +(raw as number) : undefined;
    }
    if (z !== undefined) out.z = z;
  }

  const mode = p.mode ?? '';
  appendArrayPointValue(out, p.trace, pointArrayAttrs(p.type, p.trace, mode, p.fill ?? 'none'), p.pointNumber);
  return out;
}

/**
 * plots.js fillMetaTextHelpers: trace._meta from the trace's and the layout's
 * `meta` (each only when truthy); undefined when neither is set.
 */
export function traceMeta(meta: unknown, layoutMeta: unknown): Obj | undefined {
  let out: Obj | undefined;
  if (meta) out = { meta };
  else if (layoutMeta) out = { meta: layoutMeta };
  if (layoutMeta) (out as Obj).layout = { meta: layoutMeta };
  return out;
}

/**
 * Date-axis parsing, tick generation and label formatting (Gregorian calendar).
 *
 * Ported from plotly.js v4.3.1 (src/lib/dates.js, src/plots/cartesian/axes.js,
 * src/plots/cartesian/axis_autotype.js, src/plots/cartesian/set_convert.js,
 * src/plots/cartesian/clean_ticks.js, src/lib/index.js, src/locale-en.js,
 * src/locale-en-us.js, and fast-isnumeric) so date axes match Plotly exactly.
 * plotly.js is Copyright (c) Plotly, Inc. and released under the MIT license.
 *
 * Values on a date axis are "linearized" milliseconds since 1970-01-01 UTC, the
 * same numbers Plotly keeps in calcdata and uses for `ax.r2l(range)`. Plotly
 * formats every date in UTC, so a value means wall-clock time, not an instant.
 * Plotly's invalid marker (BADNUM, `undefined`) is NaN here.
 */
import { timeFormatLocale } from 'd3-time-format';
import { increment, roundUp } from './ticks';

// constants/numerical.js
export const ONEAVGYEAR = 31557600000; // 365.25 days
export const ONEAVGMONTH = 2629800000; // 1/12 of ONEAVGYEAR
export const ONEWEEK = 604800000;
export const ONEDAY = 86400000;
export const ONEHOUR = 3600000;
export const ONEMIN = 60000;
export const ONESEC = 1000;
const THREEDAYS = 3 * ONEDAY;
const NINETYDAYS = 90 * ONEDAY;
const THREEHOURS = 3 * ONEHOUR;
const FIVEMIN = 5 * ONEMIN;
const FP_SAFE = Number.MAX_VALUE * 1e-4;

// --------------------------------------------------------------------------
// small Lib helpers
// --------------------------------------------------------------------------

/** fast-isnumeric's whitespace test (is-string-blank). */
function isStringBlank(str: string): boolean {
  for (let i = 0; i < str.length; i++) {
    const a = str.charCodeAt(i);
    if (
      (a < 9 || a > 13) && a !== 32 && a !== 133 && a !== 160 && a !== 5760 && a !== 6158 &&
      (a < 8192 || a > 8205) && a !== 8232 && a !== 8233 && a !== 8239 && a !== 8287 &&
      a !== 8288 && a !== 12288 && a !== 65279
    ) {
      return false;
    }
  }
  return true;
}

/** fast-isnumeric: numbers and numeric strings, never NaN/Infinity, blank strings, or boxed values. */
export function isNumeric(n: unknown): boolean {
  let v: number;
  if (typeof n === 'string') {
    v = +n;
    if (v === 0 && isStringBlank(n)) return false;
  } else if (typeof n === 'number') {
    v = n;
  } else {
    return false;
  }
  return v - v < 1;
}

/** Lib.mod: modulus in [0, d). */
function mod(v: number, d: number): number {
  const out = v % d;
  return out < 0 ? out + d : out;
}

/** Lib.constrain */
function constrain(v: number, v0: number, v1: number): number {
  if (v0 > v1) return Math.max(v1, Math.min(v0, v));
  return Math.max(v0, Math.min(v1, v));
}

/** Lib.isArrayOrTypedArray */
function isArrayOrTypedArray(a: unknown): a is ArrayLike<unknown> {
  return Array.isArray(a) || (ArrayBuffer.isView(a) && !(a instanceof DataView));
}

/** pad a number with zeroes, to given # of digits before the decimal point */
function lpad(val: number, digits: number): string {
  return String(val + Math.pow(10, digits)).slice(1);
}

// --------------------------------------------------------------------------
// d3 date formatting with Plotly's default locale
// --------------------------------------------------------------------------

/**
 * The d3 locale Plotly builds for its default config locale 'en-US'
 * (plots.js getFormatObj: en-US supplies `date`, everything else comes from 'en').
 */
const PLOTLY_TIME_LOCALE = timeFormatLocale({
  dateTime: '%a %b %e %X %Y',
  date: '%m/%d/%Y',
  time: '%H:%M:%S',
  periods: ['AM', 'PM'],
  days: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
  shortDays: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
  months: [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ],
  shortMonths: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
});

/** fullLayout._extraFormat for the default locale (from locale-en.js) */
const EXTRA_FORMAT = {
  year: '%Y',
  month: '%b %Y',
  dayMonth: '%b %-d',
  dayMonthYear: '%b %-d, %Y',
};

const utcFormatCache = new Map<string, (d: Date) => string>();
/** ax._dateFormat: the locale's utcFormat */
function utcFormatter(fmt: string): (d: Date) => string {
  let f = utcFormatCache.get(fmt);
  if (!f) {
    f = PLOTLY_TIME_LOCALE.utcFormat(fmt);
    if (utcFormatCache.size > 256) utcFormatCache.clear();
    utcFormatCache.set(fmt, f);
  }
  return f;
}

const formatYMD = PLOTLY_TIME_LOCALE.utcFormat('%Y-%m-%d');
const formatYMDLocal = PLOTLY_TIME_LOCALE.format('%Y-%m-%d');

// --------------------------------------------------------------------------
// lib/dates.js: parsing
// --------------------------------------------------------------------------

const DATETIME_REGEXP =
  /^\s*(-?\d\d\d\d|\d\d)(-(\d?\d)(-(\d?\d)([ Tt]([01]?\d|2[0-3])(:([0-5]\d)(:([0-5]\d(\.\d+)?))?(Z|z|[+\-]\d\d(:?\d\d)?)?)?)?)?)?\s*$/m;

// for 2-digit years, the first year we map them onto
const YFIRST = new Date().getFullYear() - 70;

/** is an object a javascript date? */
export function isJSDate(v: unknown): v is Date {
  return typeof v === 'object' && v !== null && typeof (v as Date).getTime === 'function';
}

let MIN_MS_: number;
let MAX_MS_: number;

/**
 * Lib.dateTime2ms, exactly: a Date object or a date string/number written as a
 * date (`-?YYYY-mm-dd<sep>HH:MM:SS.sss<tz>`, truncatable after any field, sep
 * ' ', 'T' or 't'; any timezone suffix is matched and thrown away) to ms.
 * Numbers are matched as their string form, so `2020` is the year 2020, and
 * other numbers are invalid here (see `dateTime2ms` for the axis behaviour).
 * Date objects keep their local wall-clock time. Returns NaN when invalid.
 */
export function libDateTime2ms(s: unknown): number {
  if (isJSDate(s)) {
    // Convert to the UTC milliseconds that give the same
    // hours as this date has in the local timezone
    let tzOffset = s.getTimezoneOffset() * ONEMIN;
    const offsetTweak =
      (s.getUTCMinutes() - s.getMinutes()) * ONEMIN +
      (s.getUTCSeconds() - s.getSeconds()) * ONESEC +
      (s.getUTCMilliseconds() - s.getMilliseconds());

    if (offsetTweak) {
      const comb = 3 * ONEMIN;
      tzOffset = tzOffset - comb / 2 + mod(offsetTweak - tzOffset + comb / 2, comb);
    }
    const v = Number(s) - tzOffset;
    if (v >= MIN_MS_ && v <= MAX_MS_) return v;
    return NaN;
  }
  // otherwise only accept strings and numbers
  if (typeof s !== 'string' && typeof s !== 'number') return NaN;

  const match = String(s).match(DATETIME_REGEXP);
  if (!match) return NaN;
  const ys = match[1];
  const m = Number(match[3] || '1') - 1; // months from 0
  const d = Number(match[5] || 1);
  const H = Number(match[7] || 0);
  const M = Number(match[9] || 0);
  const S = Number(match[11] || 0);

  const y = ys.length === 2 ? ((Number(ys) + 2000 - YFIRST) % 100) + YFIRST : Number(ys);

  // javascript takes new Date(0..99,m,d) to mean 1900-1999, so
  // to support years 0-99 we need to use setFullYear explicitly
  const date = new Date(Date.UTC(2000, m, d, H, M));
  date.setUTCFullYear(y);

  if (date.getUTCMonth() !== m) return NaN;
  if (date.getUTCDate() !== d) return NaN;

  return date.getTime() + S * ONESEC;
}

MIN_MS_ = libDateTime2ms('-9999');
MAX_MS_ = libDateTime2ms('9999-12-31 23:59:59.9999');
/** The limits of Plotly's date system: -9999-01-01 to 9999-12-31 23:59:59.9999 */
export const MIN_MS = MIN_MS_;
export const MAX_MS = MAX_MS_;

/** Lib.isDateTime */
export function isDateTime(s: unknown): boolean {
  return !Number.isNaN(libDateTime2ms(s));
}

/**
 * A data or range value to ms, exactly as a Plotly date axis converts it
 * (set_convert.js `dt2ms`, used for d2c / r2l): anything `libDateTime2ms`
 * accepts (date strings, Date objects, and 2- or 4-digit numbers as years);
 * failing that, any other number or numeric string is taken as epoch ms read in
 * the *local* timezone (shifted so its local wall-clock time becomes the UTC
 * value, keeping tenths of a ms). Returns NaN for invalid input.
 */
export function dateTime2ms(v: unknown): number {
  let ms = libDateTime2ms(v);
  if (Number.isNaN(ms)) {
    if (!isNumeric(v)) return NaN;
    const n = +(v as number | string);
    // keep track of tenths of ms, that `new Date` will drop
    const msecTenths = Math.floor(mod(n + 0.05, 1) * 10);
    const msRounded = Math.round(n - msecTenths / 10);
    ms = libDateTime2ms(new Date(msRounded)) + msecTenths / 10;
  }
  return ms;
}

// --------------------------------------------------------------------------
// lib/dates.js: ms to string
// --------------------------------------------------------------------------

function includeTime(dateStr: string, h: number, m: number, s: number, msec10: number): string {
  // include each part that has nonzero data in or after it
  if (h || m || s || msec10) {
    dateStr += ' ' + lpad(h, 2) + ':' + lpad(m, 2);
    if (s || msec10) {
      dateStr += ':' + lpad(s, 2);
      if (msec10) {
        let digits = 4;
        while (msec10 % 10 === 0) {
          digits -= 1;
          msec10 /= 10;
        }
        dateStr += '.' + lpad(msec10, digits);
      }
    }
  }
  return dateStr;
}

/**
 * Lib.ms2DateTime: ms to 'YYYY-mm-dd HH:MM:SS.ssss', cropping trailing zero
 * time fields (never stopping right after hours). The optional range `r` (ms)
 * drops time parts too fine to matter: >= 90 days no time, >= 3 hours no
 * seconds, >= 5 minutes no fractional seconds. Returns '' (Plotly: undefined)
 * outside MIN_MS..MAX_MS.
 */
export function ms2DateTime(ms: number, r?: number): string {
  if (typeof ms !== 'number' || !(ms >= MIN_MS && ms <= MAX_MS)) return '';
  if (!r) r = 0;

  const msecTenths = Math.floor(mod(ms + 0.05, 1) * 10);
  const msRounded = Math.round(ms - msecTenths / 10);
  const d = new Date(msRounded);
  const dateStr = formatYMD(d);

  // <90 days: add hours and minutes - never *only* add hours
  const h = r < NINETYDAYS ? d.getUTCHours() : 0;
  const m = r < NINETYDAYS ? d.getUTCMinutes() : 0;
  // <3 hours: add seconds
  const s = r < THREEHOURS ? d.getUTCSeconds() : 0;
  // <5 minutes: add ms (plus one extra digit, this is msec*10)
  const msec10 = r < FIVEMIN ? d.getUTCMilliseconds() * 10 + msecTenths : 0;

  return includeTime(dateStr, h, m, s, msec10);
}

/**
 * Lib.ms2DateTimeLocal: old-style ms (as JS Dates read them, in the local
 * timezone) to a date string. Returns '' (Plotly: undefined) when out of range.
 */
export function ms2DateTimeLocal(ms: number): string {
  if (!(ms >= MIN_MS + ONEDAY && ms <= MAX_MS - ONEDAY)) return '';

  const msecTenths = Math.floor(mod(ms + 0.05, 1) * 10);
  const d = new Date(Math.round(ms - msecTenths / 10));
  const dateStr = formatYMDLocal(d);
  const msec10 = d.getUTCMilliseconds() * 10 + msecTenths;

  return includeTime(dateStr, d.getHours(), d.getMinutes(), d.getSeconds(), msec10);
}

/**
 * Lib.cleanDate: normalize a date (string, Date, or local-time ms) to a date
 * string, or return `dflt` when it is not a valid date.
 */
export function cleanDate<T>(v: unknown, dflt: T): string | T {
  if (v === undefined) return dflt;
  if (isJSDate(v) || (typeof v === 'number' && isFinite(v))) {
    // NOTE: a year given as a number is taken as epoch ms (Plotly does the same)
    const s = ms2DateTimeLocal(+(v as number));
    if (!s && dflt !== undefined) return dflt;
    return s;
  } else if (!isDateTime(v)) {
    return dflt;
  }
  return v as string;
}

/** Lib.dateTick0: '2000-01-01', or the Sunday (1) / Monday (2) after it for week ticks */
export function dateTick0(dayOfWeek = 0): string {
  const tick0 = dayOfWeek ? '2000-01-02' : '2000-01-01';
  if (dayOfWeek < 2) return tick0;
  const v = libDateTime2ms(tick0) + ONEDAY * (dayOfWeek - 1); // shift Sunday to Monday, etc.
  return ms2DateTime(v, 0);
}

/**
 * Lib.incrementMonth: shift ms by dMonth months, keeping the time of day and
 * iterating over month ends (1/31 -> 2/29 -> 3/31) by shifting 3 days first.
 */
export function incrementMonth(ms: number, dMonth: number): number {
  // pull time out and operate on pure dates, then add time back at the end
  const timeMs = mod(ms, ONEDAY);
  ms = Math.round(ms - timeMs);
  const y = new Date(ms + THREEDAYS);
  return y.setUTCMonth(y.getUTCMonth() + dMonth) + timeMs - THREEDAYS;
}

// --------------------------------------------------------------------------
// lib/dates.js: formatting for ticks and hover text
// --------------------------------------------------------------------------

const fracMatch = /%\d?f/g;
const halfYearMatch = /%h/g;
const quarterToHalfYear: Record<string, string> = { 1: '1', 2: '1', 3: '2', 4: '2' };

/**
 * modDateFormat: d3 utcFormat plus Plotly's two extra directives:
 *   %{n}f  fractional seconds with at most n (default/max 6) digits, zeros cropped
 *   %h     half of the year [1, 2]
 */
function modDateFormat(fmt: string, x: number): string {
  fmt = fmt.replace(fracMatch, (match) => {
    const digits = Math.min(+match.charAt(1) || 6, 6);
    return (((x / 1000) % 1) + 2).toFixed(digits).slice(2).replace(/0+$/, '') || '0';
  });

  const d = new Date(Math.floor(x + 0.05));

  fmt = fmt.replace(halfYearMatch, () => quarterToHalfYear[utcFormatter('%q')(d)]);

  return utcFormatter(fmt)(d);
}

const MAXSECONDS = [59, 59.9, 59.99, 59.999, 59.9999];
/**
 * formatTime: 'HH:MM' or 'HH:MM:SS(.s...)' for tickround tr ('M', 'S' or # of
 * fractional digits). Seconds are rounded (never up to 60), the rest floored.
 */
function formatTime(x: number, tr: string | number | undefined): string {
  const timePart = mod(x + 0.05, ONEDAY);

  let timeStr = lpad(Math.floor(timePart / ONEHOUR), 2) + ':' + lpad(mod(Math.floor(timePart / ONEMIN), 60), 2);

  if (tr !== 'M') {
    const digits = isNumeric(tr) ? (tr as number) : 0; // should only be 'S'
    const sec = Math.min(mod(x / ONESEC, 60), MAXSECONDS[digits]);
    let secStr = (100 + sec).toFixed(digits).slice(1);
    if (digits > 0) secStr = secStr.replace(/0+$/, '').replace(/[\.]$/, '');
    timeStr += ':' + secStr;
  }
  return timeStr;
}

/**
 * Lib.formatDate: tick or hover text for ms `x`, using an explicit d3 format
 * `fmt`, or else the tickround `tr` ('y', 'm', 'd', 'M', 'S' or # digits).
 * The leading part may be followed by a header part after '\n'.
 */
export function formatDate(x: number, fmt: string | undefined, tr: string | number | undefined): string {
  if (!fmt) {
    if (tr === 'y') fmt = EXTRA_FORMAT.year;
    else if (tr === 'm') fmt = EXTRA_FORMAT.month;
    else if (tr === 'd') fmt = EXTRA_FORMAT.dayMonth + '\n' + EXTRA_FORMAT.year;
    else return formatTime(x, tr) + '\n' + modDateFormat(EXTRA_FORMAT.dayMonthYear, x);
  }
  return modDateFormat(fmt, x);
}

// --------------------------------------------------------------------------
// axis_autotype.js
// --------------------------------------------------------------------------

/** return increment to test at most 1000 points, evenly spaced */
function getIncrement(len: number): number {
  return Math.max(1, (len - 1) / 1000);
}

/**
 * moreDates: are there more than twice as many distinct date values as
 * distinct numeric values in (an evenly spaced sample of at most ~1000 of) a?
 * 2- and 4-digit numbers count as both.
 */
function moreDates(a: ArrayLike<unknown>): boolean {
  const len = a.length;
  const inc = getIncrement(len);
  let dats = 0;
  let nums = 0;
  const seen = new Set<string>();

  for (let f = 0; f < len; f += inc) {
    const ai = a[Math.round(f)];
    const stri = String(ai);
    if (seen.has(stri)) continue;
    seen.add(stri);

    if (isDateTime(ai)) dats++;
    if (isNumeric(ai)) nums++;
  }

  return dats > nums * 2;
}

/**
 * Would Plotly auto-type an axis with this data array as 'date'?
 * (axis_autotype.js: empty arrays stay '-', two leading arrays make it
 * 'multicategory', otherwise 'date' when `moreDates`.) Pass
 * `noMultiCategory` for traces that never auto-type to multicategory: nested
 * arrays are then flattened first, as Plotly does.
 */
export function isDateArray(values: ArrayLike<unknown>, opts: { noMultiCategory?: boolean } = {}): boolean {
  let a = values;
  if (isArrayOrTypedArray(a) && !a.length) return false;
  if (!opts.noMultiCategory && isArrayOrTypedArray(a[0]) && isArrayOrTypedArray(a[1])) return false;
  if (opts.noMultiCategory && Array.isArray(a[0])) {
    const b: unknown[] = [];
    for (let i = 0; i < a.length; i++) {
      const ai = a[i];
      if (isArrayOrTypedArray(ai)) {
        for (let j = 0; j < ai.length; j++) b.push(ai[j]);
      }
    }
    a = b;
  }
  return moreDates(a);
}

// --------------------------------------------------------------------------
// axes.js: date ticks
// --------------------------------------------------------------------------

export interface DateTickAxis {
  /** [start, end] in ms (linearized date values); start > end reverses the axis */
  range: [number, number];
  /** axis length in px */
  _length: number;
  _letter: 'x' | 'y';
  /** max number of ticks; 0 picks it from the axis length */
  nticks: number;
  /** 'auto' (default when omitted) computes dtick/tick0; 'linear' keeps the given ones */
  tickmode?: 'auto' | 'linear';
  /** d3 time format for tick labels ('' for Plotly's automatic labels) */
  tickformat: string;
  /** d3 time format for hover labels ('' for automatic) */
  hoverformat: string;
  /** tick step: ms, or 'M<n>' for n months (12n for years). See cleanDateDtick. */
  dtick: number | string;
  /**
   * first tick: a date string as Plotly keeps it (auto ticks set '2000-01-01',
   * or '2000-01-02' / '2000-01-03' for day steps), or ms. See cleanDateTick0.
   */
  tick0: string | number;
  /** label precision: 'y' | 'm' | 'd' | 'M' | 'S' | # of fractional-second digits */
  _tickround?: string | number;
  /** rough tick spacing (ms) prepDateTicks derived from the range */
  _roughDTick?: number;
  /** first and last tick values from calcDateTickValues */
  _tmin?: number;
  _tmax?: number;
  /** label side; top (outside) and bottom (inside) labels keep a blank 2nd line */
  side?: 'top' | 'bottom' | 'left' | 'right';
  /** e.g. 'outside', 'inside left' */
  ticklabelposition?: string;
  /** dateTickLabels state: the date header shown most recently */
  _prevDateHead?: string;
  _inCalcTicks?: boolean;
}

const roundBase10 = [2, 5, 10];
const roundBase24 = [1, 2, 3, 6, 12];
const roundBase60 = [1, 2, 5, 10, 15, 30];
const roundDays = [1, 2, 3, 7, 14];

function roundDTick(roughDTick: number, base: number, roundingSet: number[]): number {
  return base * roundUp(roughDTick / base, roundingSet);
}

function isMonthDtick(dtick: number | string): dtick is string {
  return typeof dtick === 'string' && !isNumeric(dtick);
}

/** ax.r2l(ax.tick0): date strings parsed like the axis does, numbers taken as ms */
function tick0ms(ax: Pick<DateTickAxis, 'tick0'>): number {
  return typeof ax.tick0 === 'number' ? ax.tick0 : dateTime2ms(ax.tick0);
}

/** axes.js expandRange: add a tiny bit so we get ticks which may have rounded out */
function expandRange(range: [number, number]): [number, number] {
  const delta = (range[1] - range[0]) * 0.0001;
  return [range[0] - delta, range[1] + delta];
}

/**
 * clean_ticks.dtick for date axes: a positive ms number (at least 0.1) or
 * 'M<positive integer>'; anything else becomes one day.
 */
export function cleanDateDtick(dtick: unknown): number | string {
  if (!dtick) return ONEDAY;
  if (isNumeric(dtick)) {
    const n = Number(dtick);
    if (n <= 0) return ONEDAY;
    // date dtick must be at least 0.1ms (our current precision)
    return Math.max(0.1, n);
  }
  if (typeof dtick !== 'string') return ONEDAY;
  const prefix = dtick.charAt(0);
  const rest = dtick.slice(1);
  const dtickNum = isNumeric(rest) ? Number(rest) : 0;
  if (dtickNum <= 0 || !(prefix === 'M' && dtickNum === Math.round(dtickNum))) return ONEDAY;
  return dtick;
}

/**
 * clean_ticks.tick0 for date axes: a date string (Date objects and numbers are
 * read as local-time ms), defaulting to '2000-01-01' or, for whole-week dticks,
 * '2000-01-02'.
 */
export function cleanDateTick0(tick0: unknown, dtick: number | string): string {
  return cleanDate(tick0, dateTick0((dtick as number) % ONEWEEK === 0 ? 1 : 0));
}

/** axes.autoTicks, date branch (major ticks). */
function autoDateTicks(ax: DateTickAxis, roughDTick: number) {
  const getBase = (v: number) => Math.pow(v, Math.floor(Math.log(roughDTick) / Math.LN10));

  ax.tick0 = dateTick0(0);

  // the criteria below are all based on the rough spacing we calculate
  // being > half of the final unit - so precalculate twice the rough val
  const roughX2 = 2 * roughDTick;

  if (roughX2 > ONEAVGYEAR) {
    roughDTick /= ONEAVGYEAR;
    const base = getBase(10);
    ax.dtick = 'M' + 12 * roundDTick(roughDTick, base, roundBase10);
  } else if (roughX2 > ONEAVGMONTH) {
    roughDTick /= ONEAVGMONTH;
    ax.dtick = 'M' + roundDTick(roughDTick, 1, roundBase24);
  } else if (roughX2 > ONEDAY) {
    ax.dtick = roundDTick(roughDTick, ONEDAY, roundDays);
    // get week ticks on sunday (or monday for ISO week formats)
    ax.tick0 = /%[uVW]/.test(ax.tickformat || '') ? dateTick0(2) : dateTick0(1);
  } else if (roughX2 > ONEHOUR) {
    ax.dtick = roundDTick(roughDTick, ONEHOUR, roundBase24);
  } else if (roughX2 > ONEMIN) {
    ax.dtick = roundDTick(roughDTick, ONEMIN, roundBase60);
  } else if (roughX2 > ONESEC) {
    ax.dtick = roundDTick(roughDTick, ONESEC, roundBase60);
  } else {
    // milliseconds
    const base = getBase(10);
    ax.dtick = roundDTick(roughDTick, base, roundBase10);
  }

  // prevent infinite loops
  if (ax.dtick === 0) ax.dtick = 1;
}

/** axes.js autoTickRound, date branch. */
export function autoDateTickRound(ax: Pick<DateTickAxis, 'dtick' | 'tick0' | '_tickround'>) {
  let dtick: number | string = ax.dtick;
  if (!isNumeric(dtick) && typeof dtick !== 'string') dtick = 1;

  // If tick0 is unusual, give tickround a bit more information
  // minimal string length for tick0: 'd' is 10, 'M' is 16, 'S' is 19
  const t0 = tick0ms(ax);
  const tick0str = ms2DateTime(t0).replace(/(^-|i)/g, '');
  const tick0len = tick0str.length;

  if (String(dtick).charAt(0) === 'M') {
    // any tick0 more specific than a year: always show the full date
    if (tick0len > 10 || tick0str.slice(5) !== '01-01') ax._tickround = 'd';
    // show the month unless ticks are full multiples of a year
    else ax._tickround = +(dtick as string).slice(1) % 12 === 0 ? 'y' : 'm';
  } else {
    const dt = Number(dtick);
    if ((dt >= ONEDAY && tick0len <= 10) || dt >= ONEDAY * 15) ax._tickround = 'd';
    else if ((dt >= ONEMIN && tick0len <= 16) || dt >= ONEHOUR) ax._tickround = 'M';
    else if ((dt >= ONESEC && tick0len <= 19) || dt >= ONEMIN) ax._tickround = 'S';
    else {
      // tickround is a number of digits of fractional seconds
      const tick1len = ms2DateTime(t0 + dt).replace(/^-/, '').length;
      ax._tickround = Math.max(tick0len, tick1len) - 20;
      // fall back on maximum precision
      if (ax._tickround < 0) ax._tickround = 4;
    }
  }
}

/**
 * axes.prepTicks for a date axis: dtick, tick0 and _tickround. With
 * tickmode 'auto' (or no dtick) these come from the range and axis length
 * (milliseconds 1/2/5, seconds and minutes 1/2/5/10/15/30, hours 1/2/3/6/12,
 * days 1/2/3/7/14 starting on a Sunday, months 'M1'/'M2'/'M3'/'M6'/'M12',
 * years 'M12' x 1/2/5/10...).
 */
export function prepDateTicks(ax: DateTickAxis): void {
  const rng = ax.range;

  if (ax.tickmode === 'auto' || ax.tickmode === undefined || !ax.dtick) {
    let nt = ax.nticks;
    if (!nt) {
      const minPx = ax._letter === 'y' ? 40 : 80;
      nt = constrain(ax._length / minPx, 4, 9) + 1;
    }
    ax._roughDTick = Math.abs(rng[1] - rng[0]) / nt;
    autoDateTicks(ax, ax._roughDTick);
  }

  // check for missing tick0
  if (!ax.tick0) ax.tick0 = '2000-01-01';

  // ensure we don't try to make ticks below our minimum precision
  if (Number(ax.dtick) < 0.1) ax.dtick = 0.1;

  autoDateTickRound(ax);
}

/**
 * axes.tickIncrement for dates: constant ms steps (Lib.increment), or
 * calendar months for 'M<n>' dticks.
 */
export function dateTickIncrement(x: number, dtick: number | string, axrev = false): number {
  const axSign = axrev ? -1 : 1;
  if (!isMonthDtick(dtick)) return increment(x, axSign * Number(dtick));
  const tType = dtick.charAt(0);
  const dtSigned = axSign * Number(dtick.slice(1));
  if (tType === 'M') return incrementMonth(x, dtSigned);
  throw new Error('unrecognized dtick ' + String(dtick));
}

/** axes.tickFirst for dates: the first tick at or past the (slightly expanded) range start. */
export function dateTickFirst(ax: Pick<DateTickAxis, 'range' | 'dtick' | 'tick0'>): number {
  const rng = ax.range;
  const axrev = rng[1] < rng[0];
  const sRound = axrev ? Math.floor : Math.ceil;
  const r0 = expandRange(rng)[0];
  const dtick = ax.dtick;
  const tick0 = tick0ms(ax);

  if (!isMonthDtick(dtick)) {
    const dt = Number(dtick);
    return sRound((r0 - tick0) / dt) * dt + tick0;
  }

  const tType = dtick.charAt(0);
  const dtNum = Number(dtick.slice(1));
  if (tType !== 'M') throw new Error('unrecognized dtick ' + String(dtick));

  // works for any nonlinear (but close to linear!) tick spacing;
  // for gregorian months it normally converges in <= 3 iterations
  let cnt = 0;
  let t0 = tick0;
  while (cnt < 10) {
    const t1 = dateTickIncrement(t0, dtick, axrev);
    if ((t1 - r0) * (t0 - r0) <= 0) {
      // t1 and t0 are on opposite sides of r0! we've succeeded!
      if (axrev) return Math.min(t0, t1);
      return Math.max(t0, t1);
    }
    const mult = (r0 - (t0 + t1) / 2) / (t1 - t0);
    const newDTick = tType + (Math.abs(Math.round(mult)) || 1) * dtNum;
    t0 = dateTickIncrement(t0, newDTick, mult < 0 ? !axrev : axrev);
    cnt++;
  }
  return t0;
}

/**
 * Tick positions (ms) inside the range, as axes.calcTicks finds them for a
 * date axis (call prepDateTicks first). Ordered from range[0] to range[1].
 */
export function calcDateTickValues(ax: DateTickAxis): number[] {
  const rng = ax.range;
  const axrev = rng[1] < rng[0];
  const maxTicks = Math.max(1000, ax._length || 0);
  const [startTick, endTick] = expandRange(rng);
  const dtick = ax.dtick;

  const x0 = dateTickFirst(ax);
  ax._tmin = x0;
  const vals: number[] = [];

  // No visible ticks? Quit.
  if (x0 < startTick !== axrev) {
    ax._tmax = undefined;
    return vals;
  }

  let prevX: number | null = null;
  for (let x = x0; axrev ? x >= endTick : x <= endTick; x = dateTickIncrement(x, dtick, axrev)) {
    // prevent infinite loops - no more than one tick per pixel,
    // and make sure each value is different from the previous
    if (vals.length > maxTicks || x === prevX) break;
    prevX = x;
    vals.push(x);
  }
  ax._tmax = vals[vals.length - 1];
  return vals;
}

/**
 * axes.js formatDate: the label text for one value. On ticks the date header
 * (the year, or the date under a time) is added as a second line ('<br>') only
 * when it differs from the previous tick's while labelling a run of ticks.
 */
function formatDateText(ax: DateTickAxis, x: number, hover: boolean, hoverformat?: string): string {
  let tr = ax._tickround;
  const fmt = (hover && (hoverformat || ax.hoverformat)) || ax.tickformat;

  // Only apply extra precision if no explicit format was provided.
  const extraPrecision = !fmt && hover;

  if (extraPrecision) {
    // second or sub-second precision: extra always shows max digits.
    // for other fields, extra precision just adds one field.
    if (isNumeric(tr)) tr = 4;
    else tr = ({ y: 'm', m: 'd', d: 'M', M: 'S', S: 4 } as Record<string, string | number>)[tr as string];
  }

  let dateStr = formatDate(x, fmt, tr);
  let headStr: string | undefined;

  const splitIndex = dateStr.indexOf('\n');
  if (splitIndex !== -1) {
    headStr = dateStr.slice(splitIndex + 1);
    dateStr = dateStr.slice(0, splitIndex);
  }

  if (extraPrecision) {
    // can we remove the whole time part?
    if (headStr !== undefined && (dateStr === '00:00:00' || dateStr === '00:00')) {
      dateStr = headStr;
      headStr = '';
    } else if (dateStr.length === 8) {
      // strip off seconds if they're zero (zero fractional seconds
      // are already omitted) but never leave just hours
      dateStr = dateStr.replace(/:00$/, '');
    }
  }

  if (headStr) {
    if (hover) {
      // hover puts it all on one line, so headPart works best up front
      // except for year headPart: turn this into "Jan 1, 2000" etc.
      if (tr === 'd') dateStr += ', ' + headStr;
      else dateStr = headStr + (dateStr ? ', ' + dateStr : '');
    } else if (!ax._inCalcTicks || ax._prevDateHead !== headStr) {
      ax._prevDateHead = headStr;
      dateStr += '<br>' + headStr;
    } else {
      const isInside = (ax.ticklabelposition || '').indexOf('inside') !== -1;
      const side = ax.side;
      if ((!isInside && side === 'top') || (isInside && side === 'bottom')) {
        dateStr += '<br> ';
      }
    }
  }

  return dateStr;
}

/**
 * Tick label text for each tick value, as axes.calcTicks + tickText render
 * them on a date axis (call prepDateTicks first): automatic labels from
 * _tickround, or `tickformat` through d3 utcFormat (plus Plotly's %{n}f and
 * %h). A date header line is joined with '<br>' on the first tick and wherever
 * it changes.
 */
export function dateTickLabels(ax: DateTickAxis, values: ArrayLike<number>): string[] {
  ax._prevDateHead = '';
  ax._inCalcTicks = true;
  const out: string[] = [];
  for (let i = 0; i < values.length; i++) out.push(formatDateText(ax, values[i], false));
  ax._inCalcTicks = false;
  return out;
}

/**
 * The hover label text for a date value (axes.hoverLabelText): `hoverformat`
 * (or the trace-level override) when set, otherwise one field more precise
 * than the axis tick labels (so it depends on _tickround from prepDateTicks),
 * on one line with the date first, e.g. 'Jan 5, 2020, 12:30'.
 */
export function dateHoverText(ax: DateTickAxis, ms: number, hoverformat?: string): string {
  const v = isNumeric(ms) && Math.abs(ms) <= FP_SAFE ? Number(ms) : NaN; // ax.c2l = Lib.ensureNumber
  return formatDateText(ax, v, true, hoverformat);
}

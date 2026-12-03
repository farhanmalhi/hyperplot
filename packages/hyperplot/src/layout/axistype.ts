/**
 * Axis type resolution (cartesian type_defaults + axis_autotype): an
 * explicit `type` wins; otherwise Plotly autotypes from the first trace's
 * data on that axis (dates are checked first, then categories, else linear).
 */
import { isDateArray } from './dates';
import { cleanNumber } from './defaults';

export type AxisKind = 'linear' | 'date' | 'category' | 'other';

/** resolveAxisType: AxisKind plus explicit log axes. */
export type ResolvedAxisKind = AxisKind | 'log';

type Obj = Record<string, any>;

/** axis_autotype.js getIncrement: test at most 1000 points, evenly spaced */
function getIncrement(len: number): number {
  return Math.max(1, (len - 1) / 1000);
}

function isArrayLike(a: unknown): a is ArrayLike<unknown> {
  return Array.isArray(a) || (ArrayBuffer.isView(a) && !(a instanceof DataView));
}

/**
 * axis_autotype.js category(): more than twice as many distinct category
 * values (strings, booleans) as distinct numbers, on an evenly spaced sample.
 * With autotypenumbers 'strict' numeric strings are categories too.
 */
function looksCategorical(a: ArrayLike<unknown>, convertNumeric: boolean): boolean {
  const len = a.length;
  const inc = getIncrement(len);
  let nums = 0;
  let cats = 0;
  const seen = new Set<string>();
  for (let f = 0; f < len; f += inc) {
    const ai = a[Math.round(f)];
    const stri = String(ai);
    if (seen.has(stri)) continue;
    seen.add(stri);
    const t = typeof ai;
    if (t === 'boolean') cats++;
    else if (convertNumeric ? Number.isFinite(cleanNumber(ai)) : t === 'number') nums++;
    else if (t === 'string') cats++;
  }
  return cats > nums * 2;
}

/** axis_autotype.js linearOK: is there at least one number? */
function linearOK(a: ArrayLike<unknown>, convertNumeric: boolean): boolean {
  for (let i = 0; i < a.length; i++) {
    const v = a[i];
    if (convertNumeric ? Number.isFinite(cleanNumber(v)) : typeof v === 'number') return true;
  }
  return false;
}

/**
 * The axis type Plotly would use, including explicit 'log' (Plotly never
 * autotypes to log). Multicategory data and other explicit types are 'other'.
 */
export function resolveAxisType(letter: 'x' | 'y', data: unknown[], layout: Obj | undefined): ResolvedAxisKind {
  const ax = layout?.[`${letter}axis`];
  const axObj = ax && typeof ax === 'object' ? (ax as Obj) : undefined;
  const explicit = axObj?.type;
  if (explicit === 'linear' || explicit === 'date' || explicit === 'log' || explicit === 'category') return explicit;
  if (explicit !== undefined && explicit !== '-') return 'other';
  const atn = axObj?.autotypenumbers ?? layout?.autotypenumbers;
  const convertNumeric = atn !== 'strict';
  for (const t of data) {
    if (!t || typeof t !== 'object') continue;
    const tr = t as Obj;
    // invisible traces have no data in fullData; traces on other axes don't count
    if (tr.visible === false) continue;
    if ((tr[`${letter}axis`] || letter) !== letter) continue;
    // type_defaults getFirstNonEmptyTrace: a non-empty array, or a truthy x0/y0
    const arr = tr[letter];
    const hasArray = isArrayLike(arr) && arr.length > 0;
    if (!hasArray && !tr[`${letter}0`]) continue;
    const values: ArrayLike<unknown> = isArrayLike(arr) ? arr : [tr[`${letter}0`]];
    if (values.length === 0) return 'linear';
    if (ArrayBuffer.isView(values)) return 'linear';
    // two leading arrays: multicategory
    if (isArrayLike(values[0]) && isArrayLike(values[1])) return 'other';
    if (isDateArray(values)) return 'date';
    if (looksCategorical(values, convertNumeric)) return 'category';
    return 'linear';
  }
  return 'linear';
}

/**
 * resolveAxisType with explicit 'log' reported as 'other' (as before log
 * support; callers that handle log axes should use resolveAxisType).
 */
export function axisType(letter: 'x' | 'y', data: unknown[], layout: Obj | undefined): AxisKind {
  const k = resolveAxisType(letter, data, layout);
  return k === 'log' ? 'other' : k;
}

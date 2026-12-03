import { describe, expect, it } from 'vitest';
import {
  MAX_MS,
  MIN_MS,
  ONEDAY,
  calcDateTickValues,
  cleanDateDtick,
  cleanDateTick0,
  dateHoverText,
  dateTickLabels,
  dateTime2ms,
  formatDate,
  incrementMonth,
  isDateArray,
  libDateTime2ms,
  ms2DateTime,
  prepDateTicks,
  type DateTickAxis,
} from '../src/layout/dates';

// Expected values were produced by running plotly.js 4.3.1's own source in Node
// (lib/dates.js, axis_autotype.js, and Plots.supplyDefaults + Axes.calcTicks /
// Axes.hoverLabelText on a date axis) and are independent of the local timezone
// unless noted.

const U = Date.UTC;

function axis(range: [number, number], length: number, extra: Partial<DateTickAxis> = {}): DateTickAxis {
  return {
    range,
    _length: length,
    _letter: 'x',
    nticks: 0,
    tickformat: '',
    hoverformat: '',
    dtick: 0,
    tick0: '',
    ...extra,
  };
}

function render(ax: DateTickAxis) {
  prepDateTicks(ax);
  const vals = calcDateTickValues(ax);
  return { vals, text: dateTickLabels(ax, vals) };
}

/** the UTC ms with the same wall-clock time as `ms` has in the local timezone */
function localWallClock(ms: number) {
  const d = new Date(ms);
  const out = new Date(0);
  out.setUTCFullYear(d.getFullYear(), d.getMonth(), d.getDate());
  out.setUTCHours(d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds());
  return out.getTime();
}

describe('dateTime2ms (Plotly date parsing)', () => {
  it('parses every truncation of YYYY-mm-dd HH:MM:SS.sss', () => {
    expect(dateTime2ms('2020')).toBe(U(2020, 0, 1));
    expect(dateTime2ms('2020-03')).toBe(U(2020, 2, 1));
    expect(dateTime2ms('2020-3')).toBe(U(2020, 2, 1));
    expect(dateTime2ms('2020-03-05')).toBe(U(2020, 2, 5));
    expect(dateTime2ms('2020-3-5')).toBe(U(2020, 2, 5));
    expect(dateTime2ms('2020-01-05 12')).toBe(U(2020, 0, 5, 12));
    expect(dateTime2ms('2020-01-05 7:05')).toBe(U(2020, 0, 5, 7, 5));
    expect(dateTime2ms('2020-01-05 12:30')).toBe(U(2020, 0, 5, 12, 30));
    expect(dateTime2ms('2020-01-05 12:30:15')).toBe(U(2020, 0, 5, 12, 30, 15));
    expect(dateTime2ms('2020-01-05 12:30:15.5')).toBe(1578227415500);
  });

  it("accepts ' ', 'T' or 't' between date and time, and surrounding whitespace", () => {
    expect(dateTime2ms('2020-01-05T12:30')).toBe(U(2020, 0, 5, 12, 30));
    expect(dateTime2ms('2020-01-05t12:30:15')).toBe(U(2020, 0, 5, 12, 30, 15));
    expect(dateTime2ms('  2020-01-05  ')).toBe(U(2020, 0, 5));
    expect(dateTime2ms('\t2020-06-30\n')).toBe(U(2020, 5, 30));
  });

  it('keeps sub-millisecond precision from long fractional seconds', () => {
    expect(dateTime2ms('2020-01-05 12:30:15.123456789')).toBe(1578227415123.4568);
  });

  it('matches and discards timezone suffixes (values stay wall-clock)', () => {
    const wall = U(2020, 0, 5, 12, 30, 15);
    expect(dateTime2ms('2020-01-05T12:30:15Z')).toBe(wall);
    expect(dateTime2ms('2020-01-05T12:30:15z')).toBe(wall);
    expect(dateTime2ms('2020-01-05T12:30:15+05:30')).toBe(wall);
    expect(dateTime2ms('2020-01-05T12:30:15-0800')).toBe(wall);
    expect(dateTime2ms('2020-01-05T12:30:15+05')).toBe(wall);
    expect(dateTime2ms('2020-01-05T12:30Z')).toBe(U(2020, 0, 5, 12, 30));
    // a suffix is only allowed after the minutes
    expect(dateTime2ms('2020-01-05T12Z')).toBeNaN();
  });

  it('supports negative and 4-digit early years (with a year 0)', () => {
    expect(dateTime2ms('-0044-03-15')).toBe(-63549360000000);
    expect(dateTime2ms('0099-12-31')).toBe(-59011545600000);
    expect(dateTime2ms('0000-01-01')).toBe(-62167219200000);
    expect(dateTime2ms('-9999')).toBe(MIN_MS);
    expect(dateTime2ms('9999-12-31 23:59:59.9999')).toBe(MAX_MS);
    expect(MIN_MS).toBe(-377705116800000);
    expect(MAX_MS).toBe(253402300799999.9);
  });

  it('maps 2-digit years into [now - 70, now + 29]', () => {
    const yfirst = new Date().getFullYear() - 70;
    for (const yy of ['00', '20', '45', '69', '70', '99']) {
      const y = ((Number(yy) + 2000 - yfirst) % 100) + yfirst;
      expect(y).toBeGreaterThanOrEqual(yfirst);
      expect(y).toBeLessThan(yfirst + 100);
      expect(y % 100).toBe(Number(yy));
      const d = new Date(U(2000, 4, 6));
      d.setUTCFullYear(y);
      expect(dateTime2ms(yy + '-05-06')).toBe(d.getTime());
      expect(dateTime2ms(yy)).toBe(dateTime2ms(String(y)));
    }
  });

  it('rejects impossible dates and other formats', () => {
    for (const s of [
      '2019-02-29', '2020-02-30', '2020-04-31', '2020-13-01', '2020-00-10', '2020-01-00', '2020-01-32',
      '2020-01-05 24:00', '2020-01-05 23:60', '2020-01-05 23:59:60', '2020-01-05 07:5', '2020-01-05 12:30:15.',
      '2020/01/05', '01/05/2020', 'Jan 5 2020', '2020-01-05T', '+2020-01-05', '2020-001', '', ' ', 'abc',
    ]) {
      expect(dateTime2ms(s), s).toBeNaN();
    }
    // other numeric strings are not dates, but the axis reads them as epoch ms (below)
    for (const s of ['20200105', '123', '1e3']) {
      expect(libDateTime2ms(s), s).toBeNaN();
      expect(dateTime2ms(s), s).toBe(localWallClock(Number(s)));
    }
    expect(dateTime2ms('2020-02-29')).toBe(U(2020, 1, 29));
    for (const v of [null, undefined, true, {}, [], [2020], NaN, Infinity, new Date(NaN)]) {
      expect(dateTime2ms(v), String(v)).toBeNaN();
    }
  });

  it("matches line by line like Plotly's multiline regex", () => {
    expect(dateTime2ms('x\n2020-01-05')).toBe(U(2020, 0, 5));
    expect(dateTime2ms('2020-01-05\nx')).toBe(U(2020, 0, 5));
  });

  it('reads Date objects by their local wall-clock time', () => {
    expect(dateTime2ms(new Date(2020, 0, 5, 12, 30, 15, 250))).toBe(U(2020, 0, 5, 12, 30, 15, 250));
    expect(libDateTime2ms(new Date(1999, 11, 31, 23, 59))).toBe(U(1999, 11, 31, 23, 59));
    expect(dateTime2ms(new Date(-1e16))).toBeNaN(); // outside -9999..9999
  });

  it('treats 2- and 4-digit numbers as years and other numbers as local-time epoch ms', () => {
    expect(dateTime2ms(2020)).toBe(U(2020, 0, 1));
    expect(dateTime2ms(-2020)).toBe(dateTime2ms('-2020'));
    expect(dateTime2ms(20)).toBe(dateTime2ms('20'));
    const ms = U(2020, 0, 5, 12, 30, 15, 123);
    expect(dateTime2ms(ms)).toBe(localWallClock(ms));
    expect(dateTime2ms(String(ms))).toBe(localWallClock(ms));
    expect(dateTime2ms(ms + 0.25)).toBe(localWallClock(ms) + 0.3); // keeps (rounded) tenths of a ms
    expect(dateTime2ms(1)).toBe(localWallClock(1));
    expect(dateTime2ms(1e18)).toBeNaN();
    // the strict Lib.dateTime2ms has no epoch-ms fallback
    expect(libDateTime2ms(ms)).toBeNaN();
    expect(libDateTime2ms(2020)).toBe(U(2020, 0, 1));
  });
});

describe('ms2DateTime', () => {
  const t = U(2020, 0, 5, 12, 30, 15, 123) + 0.4;

  it('crops trailing zero fields but never leaves hours alone', () => {
    expect(ms2DateTime(t)).toBe('2020-01-05 12:30:15.1234');
    expect(ms2DateTime(U(2020, 0, 5, 12, 30, 15, 100))).toBe('2020-01-05 12:30:15.1');
    expect(ms2DateTime(U(2020, 0, 5, 12, 30, 15, 120) + 0.05)).toBe('2020-01-05 12:30:15.1201');
    expect(ms2DateTime(U(2020, 0, 5, 12, 30))).toBe('2020-01-05 12:30');
    expect(ms2DateTime(U(2020, 0, 5, 12))).toBe('2020-01-05 12:00');
    expect(ms2DateTime(U(2020, 0, 5))).toBe('2020-01-05');
    expect(ms2DateTime(-62198755200000)).toBe('-0001-01-01');
  });

  it('drops precision the range r does not need', () => {
    expect(ms2DateTime(t, 0)).toBe('2020-01-05 12:30:15.1234');
    expect(ms2DateTime(t, 3e5)).toBe('2020-01-05 12:30:15'); // >= 5 minutes
    expect(ms2DateTime(t, 3 * 3600000)).toBe('2020-01-05 12:30'); // >= 3 hours
    expect(ms2DateTime(t, 90 * ONEDAY)).toBe('2020-01-05'); // >= 90 days
  });

  it('returns an empty string outside the supported range', () => {
    expect(ms2DateTime(MAX_MS + 1)).toBe('');
    expect(ms2DateTime(NaN)).toBe('');
  });

  it('round-trips through dateTime2ms', () => {
    for (const ms of [U(1969, 6, 20, 20, 17, 40), U(2020, 1, 29, 23, 59, 59, 999), U(1, 0, 1) - 1, t]) {
      expect(dateTime2ms(ms2DateTime(ms))).toBeCloseTo(ms, 6);
    }
  });
});

describe('isDateArray (axis autotype)', () => {
  const big = (f: (i: number) => unknown) => Array.from({ length: 3001 }, (_, i) => f(i));
  const day = (i: number) => new Date(U(2000, 0, 1) + i * ONEDAY).toISOString().slice(0, 10);

  it("needs more than twice as many distinct dates as numbers (Plotly's moreDates)", () => {
    expect(isDateArray(['2020-01-01', '2020-02-01'])).toBe(true);
    expect(isDateArray(['2020-01-01T00:00:00Z', '2020-01-01T00:00:00+05:00'])).toBe(true);
    expect(isDateArray([null, '', '2020-01-01'])).toBe(true);
    expect(isDateArray([new Date(2020, 0, 1), new Date(2020, 1, 1)])).toBe(true);
    expect(isDateArray(['2020-01-01', '2020-01-02', '2020-01-03', 5])).toBe(true);
    expect(isDateArray(['2020-01-01', '2020-01-02', 5])).toBe(false); // 2 dates vs 1 number
    expect(isDateArray(['2020-01-01', 5, 6])).toBe(false);
    expect(isDateArray(['2020-01-01', '2020-01-01', '2020-01-01', 1])).toBe(false); // distinct values only
  });

  it('counts 2- and 4-digit numbers as both dates and numbers', () => {
    expect(isDateArray([2019, 2020, 2021])).toBe(false);
    expect(isDateArray(['2019', '2020', '2021'])).toBe(false);
    expect(isDateArray([2019, 2020, '2021-03-04'])).toBe(false);
    expect(isDateArray(Float64Array.from([2019, 2020]))).toBe(false);
  });

  it('is false for numbers, text, epoch ms, empty and multicategory data', () => {
    expect(isDateArray([1, 2, 3])).toBe(false);
    expect(isDateArray(['a', 'b'])).toBe(false);
    expect(isDateArray(['2020/01/01', '2020/02/01'])).toBe(false);
    expect(isDateArray([1577836800000, 1580515200000])).toBe(false);
    expect(isDateArray([])).toBe(false);
    expect(isDateArray([['2020-01-01'], ['2020-01-02']])).toBe(false);
    expect(isDateArray([['2020-01-01'], ['2020-01-02']], { noMultiCategory: true })).toBe(true);
  });

  it('samples at most ~1000 evenly spaced points', () => {
    // 3001 values: only every third index is looked at
    expect(isDateArray(big((i) => (i % 3 === 0 ? day(i) : i + 0.5)))).toBe(true);
    expect(isDateArray(big((i) => (i % 3 === 0 ? i + 0.5 : day(i))))).toBe(false);
  });
});

interface TickCase {
  name: string;
  range: [number, number];
  length: number;
  extra?: Partial<DateTickAxis>;
  dtick: number | string;
  tick0: string;
  tickround: string | number;
  ticks: string[];
  text: string[];
}

const tickCases: TickCase[] = [
  {
    name: 'sub-millisecond (0.5 ms span)',
    range: [U(2020, 0, 1, 12), U(2020, 0, 1, 12) + 0.5],
    length: 800,
    dtick: 0.1,
    tick0: '2000-01-01',
    tickround: 4,
    ticks: ['2020-01-01 12:00', '2020-01-01 12:00:00.0001', '2020-01-01 12:00:00.0002', '2020-01-01 12:00:00.0003', '2020-01-01 12:00:00.0004', '2020-01-01 12:00:00.0005'],
    text: ['12:00:00<br>Jan 1, 2020', '12:00:00.0001', '12:00:00.0002', '12:00:00.0003', '12:00:00.0004', '12:00:00.0005'],
  },
  {
    name: 'milliseconds (3 ms span)',
    range: [U(2020, 0, 1, 12), U(2020, 0, 1, 12) + 3],
    length: 800,
    dtick: 0.5,
    tick0: '2000-01-01',
    tickround: 4,
    ticks: ['2020-01-01 12:00', '2020-01-01 12:00:00.0005', '2020-01-01 12:00:00.001', '2020-01-01 12:00:00.0015', '2020-01-01 12:00:00.002', '2020-01-01 12:00:00.0025', '2020-01-01 12:00:00.003'],
    text: ['12:00:00<br>Jan 1, 2020', '12:00:00.0005', '12:00:00.001', '12:00:00.0015', '12:00:00.002', '12:00:00.0025', '12:00:00.003'],
  },
  {
    name: 'milliseconds (40 ms span)',
    range: [U(2020, 0, 1, 12, 0, 59, 980), U(2020, 0, 1, 12, 1, 0, 20)],
    length: 800,
    dtick: 5,
    tick0: '2000-01-01',
    tickround: 3,
    ticks: ['2020-01-01 12:00:59.98', '2020-01-01 12:00:59.985', '2020-01-01 12:00:59.99', '2020-01-01 12:00:59.995', '2020-01-01 12:01', '2020-01-01 12:01:00.005', '2020-01-01 12:01:00.01', '2020-01-01 12:01:00.015', '2020-01-01 12:01:00.02'],
    text: ['12:00:59.98<br>Jan 1, 2020', '12:00:59.985', '12:00:59.99', '12:00:59.995', '12:01:00', '12:01:00.005', '12:01:00.01', '12:01:00.015', '12:01:00.02'],
  },
  {
    name: 'milliseconds across midnight (900 ms span)',
    range: [U(2020, 0, 1, 23, 59, 59, 500), U(2020, 0, 2, 0, 0, 0, 400)],
    length: 800,
    dtick: 100,
    tick0: '2000-01-01',
    tickround: 1,
    ticks: ['2020-01-01 23:59:59.5', '2020-01-01 23:59:59.6', '2020-01-01 23:59:59.7', '2020-01-01 23:59:59.8', '2020-01-01 23:59:59.9', '2020-01-02', '2020-01-02 00:00:00.1', '2020-01-02 00:00:00.2', '2020-01-02 00:00:00.3', '2020-01-02 00:00:00.4'],
    text: ['23:59:59.5<br>Jan 1, 2020', '23:59:59.6', '23:59:59.7', '23:59:59.8', '23:59:59.9', '00:00:00<br>Jan 2, 2020', '00:00:00.1', '00:00:00.2', '00:00:00.3', '00:00:00.4'],
  },
  {
    name: 'seconds (20 s span)',
    range: [U(2020, 0, 1, 12, 0, 5), U(2020, 0, 1, 12, 0, 25)],
    length: 800,
    dtick: 5000,
    tick0: '2000-01-01',
    tickround: 'S',
    ticks: ['2020-01-01 12:00:05', '2020-01-01 12:00:10', '2020-01-01 12:00:15', '2020-01-01 12:00:20', '2020-01-01 12:00:25'],
    text: ['12:00:05<br>Jan 1, 2020', '12:00:10', '12:00:15', '12:00:20', '12:00:25'],
  },
  {
    name: 'seconds (2 min span)',
    range: [U(2020, 0, 1, 12), U(2020, 0, 1, 12, 2)],
    length: 800,
    dtick: 15000,
    tick0: '2000-01-01',
    tickround: 'S',
    ticks: ['2020-01-01 12:00', '2020-01-01 12:00:15', '2020-01-01 12:00:30', '2020-01-01 12:00:45', '2020-01-01 12:01', '2020-01-01 12:01:15', '2020-01-01 12:01:30', '2020-01-01 12:01:45', '2020-01-01 12:02'],
    text: ['12:00:00<br>Jan 1, 2020', '12:00:15', '12:00:30', '12:00:45', '12:01:00', '12:01:15', '12:01:30', '12:01:45', '12:02:00'],
  },
  {
    name: 'minutes (30 min span)',
    range: [U(2020, 0, 1, 12), U(2020, 0, 1, 12, 30)],
    length: 800,
    dtick: 300000,
    tick0: '2000-01-01',
    tickround: 'M',
    ticks: ['2020-01-01 12:00', '2020-01-01 12:05', '2020-01-01 12:10', '2020-01-01 12:15', '2020-01-01 12:20', '2020-01-01 12:25', '2020-01-01 12:30'],
    text: ['12:00<br>Jan 1, 2020', '12:05', '12:10', '12:15', '12:20', '12:25', '12:30'],
  },
  {
    name: 'minutes (2 h span, 400 px y axis)',
    range: [U(2020, 0, 1, 11), U(2020, 0, 1, 13)],
    length: 400,
    extra: { _letter: 'y' },
    dtick: 900000,
    tick0: '2000-01-01',
    tickround: 'M',
    ticks: ['2020-01-01 11:00', '2020-01-01 11:15', '2020-01-01 11:30', '2020-01-01 11:45', '2020-01-01 12:00', '2020-01-01 12:15', '2020-01-01 12:30', '2020-01-01 12:45', '2020-01-01 13:00'],
    text: ['11:00<br>Jan 1, 2020', '11:15', '11:30', '11:45', '12:00', '12:15', '12:30', '12:45', '13:00'],
  },
  {
    name: 'hours (6 h span)',
    range: [U(2020, 0, 1), U(2020, 0, 1, 6)],
    length: 700,
    dtick: 3600000,
    tick0: '2000-01-01',
    tickround: 'M',
    ticks: ['2020-01-01', '2020-01-01 01:00', '2020-01-01 02:00', '2020-01-01 03:00', '2020-01-01 04:00', '2020-01-01 05:00', '2020-01-01 06:00'],
    text: ['00:00<br>Jan 1, 2020', '01:00', '02:00', '03:00', '04:00', '05:00', '06:00'],
  },
  {
    name: 'hours across midnight',
    range: [U(2019, 11, 31, 20), U(2020, 0, 1, 5)],
    length: 800,
    dtick: 3600000,
    tick0: '2000-01-01',
    tickround: 'M',
    ticks: ['2019-12-31 20:00', '2019-12-31 21:00', '2019-12-31 22:00', '2019-12-31 23:00', '2020-01-01', '2020-01-01 01:00', '2020-01-01 02:00', '2020-01-01 03:00', '2020-01-01 04:00', '2020-01-01 05:00'],
    text: ['20:00<br>Dec 31, 2019', '21:00', '22:00', '23:00', '00:00<br>Jan 1, 2020', '01:00', '02:00', '03:00', '04:00', '05:00'],
  },
  {
    name: 'hours (1 day span)',
    range: [U(2020, 0, 1), U(2020, 0, 2)],
    length: 800,
    dtick: 10800000,
    tick0: '2000-01-01',
    tickround: 'M',
    ticks: ['2020-01-01', '2020-01-01 03:00', '2020-01-01 06:00', '2020-01-01 09:00', '2020-01-01 12:00', '2020-01-01 15:00', '2020-01-01 18:00', '2020-01-01 21:00', '2020-01-02'],
    text: ['00:00<br>Jan 1, 2020', '03:00', '06:00', '09:00', '12:00', '15:00', '18:00', '21:00', '00:00<br>Jan 2, 2020'],
  },
  {
    name: 'hours before 1970',
    range: [U(1969, 11, 31, 22), U(1970, 0, 1, 3)],
    length: 800,
    dtick: 1800000,
    tick0: '2000-01-01',
    tickround: 'M',
    ticks: ['1969-12-31 22:00', '1969-12-31 22:30', '1969-12-31 23:00', '1969-12-31 23:30', '1970-01-01', '1970-01-01 00:30', '1970-01-01 01:00', '1970-01-01 01:30', '1970-01-01 02:00', '1970-01-01 02:30', '1970-01-01 03:00'],
    text: ['22:00<br>Dec 31, 1969', '22:30', '23:00', '23:30', '00:00<br>Jan 1, 1970', '00:30', '01:00', '01:30', '02:00', '02:30', '03:00'],
  },
  {
    name: 'days (10 day span, ticks on even days from Sunday 2000-01-02)',
    range: [U(2020, 0, 1), U(2020, 0, 11)],
    length: 800,
    dtick: 172800000,
    tick0: '2000-01-02',
    tickround: 'd',
    ticks: ['2020-01-01', '2020-01-03', '2020-01-05', '2020-01-07', '2020-01-09', '2020-01-11'],
    text: ['Jan 1<br>2020', 'Jan 3', 'Jan 5', 'Jan 7', 'Jan 9', 'Jan 11'],
  },
  {
    name: 'days across new year',
    range: [U(2019, 11, 26), U(2020, 0, 4)],
    length: 800,
    dtick: 86400000,
    tick0: '2000-01-02',
    tickround: 'd',
    ticks: ['2019-12-26', '2019-12-27', '2019-12-28', '2019-12-29', '2019-12-30', '2019-12-31', '2020-01-01', '2020-01-02', '2020-01-03', '2020-01-04'],
    text: ['Dec 26<br>2019', 'Dec 27', 'Dec 28', 'Dec 29', 'Dec 30', 'Dec 31', 'Jan 1<br>2020', 'Jan 2', 'Jan 3', 'Jan 4'],
  },
  {
    name: 'weeks (ticks on Sundays)',
    range: [U(2020, 0, 1), U(2020, 2, 1)],
    length: 800,
    dtick: 604800000,
    tick0: '2000-01-02',
    tickround: 'd',
    ticks: ['2020-01-05', '2020-01-12', '2020-01-19', '2020-01-26', '2020-02-02', '2020-02-09', '2020-02-16', '2020-02-23', '2020-03-01'],
    text: ['Jan 5<br>2020', 'Jan 12', 'Jan 19', 'Jan 26', 'Feb 2', 'Feb 9', 'Feb 16', 'Feb 23', 'Mar 1'],
  },
  {
    name: 'months (M2)',
    range: [U(2020, 0, 1), U(2021, 0, 1)],
    length: 800,
    dtick: 'M2',
    tick0: '2000-01-01',
    tickround: 'm',
    ticks: ['2020-01-01', '2020-03-01', '2020-05-01', '2020-07-01', '2020-09-01', '2020-11-01', '2021-01-01'],
    text: ['Jan 2020', 'Mar 2020', 'May 2020', 'Jul 2020', 'Sep 2020', 'Nov 2020', 'Jan 2021'],
  },
  {
    name: 'months (M3, 400 px)',
    range: [U(2020, 0, 1), U(2021, 0, 1)],
    length: 400,
    dtick: 'M3',
    tick0: '2000-01-01',
    tickround: 'm',
    ticks: ['2020-01-01', '2020-04-01', '2020-07-01', '2020-10-01', '2021-01-01'],
    text: ['Jan 2020', 'Apr 2020', 'Jul 2020', 'Oct 2020', 'Jan 2021'],
  },
  {
    name: 'months (M1, mid-month start)',
    range: [U(2020, 1, 15), U(2020, 9, 10)],
    length: 900,
    dtick: 'M1',
    tick0: '2000-01-01',
    tickround: 'm',
    ticks: ['2020-03-01', '2020-04-01', '2020-05-01', '2020-06-01', '2020-07-01', '2020-08-01', '2020-09-01', '2020-10-01'],
    text: ['Mar 2020', 'Apr 2020', 'May 2020', 'Jun 2020', 'Jul 2020', 'Aug 2020', 'Sep 2020', 'Oct 2020'],
  },
  {
    name: 'months (M6)',
    range: [U(2019, 6, 1), U(2022, 0, 1)],
    length: 800,
    dtick: 'M6',
    tick0: '2000-01-01',
    tickround: 'm',
    ticks: ['2019-07-01', '2020-01-01', '2020-07-01', '2021-01-01', '2021-07-01', '2022-01-01'],
    text: ['Jul 2019', 'Jan 2020', 'Jul 2020', 'Jan 2021', 'Jul 2021', 'Jan 2022'],
  },
  {
    name: 'years (M12)',
    range: [U(2015, 0, 1), U(2023, 0, 1)],
    length: 800,
    dtick: 'M12',
    tick0: '2000-01-01',
    tickround: 'y',
    ticks: ['2015-01-01', '2016-01-01', '2017-01-01', '2018-01-01', '2019-01-01', '2020-01-01', '2021-01-01', '2022-01-01', '2023-01-01'],
    text: ['2015', '2016', '2017', '2018', '2019', '2020', '2021', '2022', '2023'],
  },
  {
    name: 'multi-year (M120)',
    range: [U(1960, 0, 1), U(2020, 0, 1)],
    length: 800,
    dtick: 'M120',
    tick0: '2000-01-01',
    tickround: 'y',
    ticks: ['1960-01-01', '1970-01-01', '1980-01-01', '1990-01-01', '2000-01-01', '2010-01-01', '2020-01-01'],
    text: ['1960', '1970', '1980', '1990', '2000', '2010', '2020'],
  },
  {
    name: 'multi-year (M1200)',
    range: [U(1500, 0, 1), U(2100, 0, 1)],
    length: 800,
    dtick: 'M1200',
    tick0: '2000-01-01',
    tickround: 'y',
    ticks: ['1500-01-01', '1600-01-01', '1700-01-01', '1800-01-01', '1900-01-01', '2000-01-01', '2100-01-01'],
    text: ['1500', '1600', '1700', '1800', '1900', '2000', '2100'],
  },
  {
    name: 'reversed days',
    range: [U(2020, 0, 11), U(2020, 0, 1)],
    length: 800,
    dtick: 172800000,
    tick0: '2000-01-02',
    tickround: 'd',
    ticks: ['2020-01-11', '2020-01-09', '2020-01-07', '2020-01-05', '2020-01-03', '2020-01-01'],
    text: ['Jan 11<br>2020', 'Jan 9', 'Jan 7', 'Jan 5', 'Jan 3', 'Jan 1'],
  },
  {
    name: 'reversed months',
    range: [U(2021, 0, 1), U(2020, 0, 1)],
    length: 800,
    dtick: 'M2',
    tick0: '2000-01-01',
    tickround: 'm',
    ticks: ['2021-01-01', '2020-11-01', '2020-09-01', '2020-07-01', '2020-05-01', '2020-03-01', '2020-01-01'],
    text: ['Jan 2021', 'Nov 2020', 'Sep 2020', 'Jul 2020', 'May 2020', 'Mar 2020', 'Jan 2020'],
  },
  {
    name: 'nticks 4',
    range: [U(2020, 0, 1), U(2020, 0, 2)],
    length: 800,
    extra: { nticks: 4 },
    dtick: 43200000,
    tick0: '2000-01-01',
    tickround: 'M',
    ticks: ['2020-01-01', '2020-01-01 12:00', '2020-01-02'],
    text: ['00:00<br>Jan 1, 2020', '12:00', '00:00<br>Jan 2, 2020'],
  },
];

describe('auto date ticks (prepDateTicks / calcDateTickValues / dateTickLabels)', () => {
  for (const c of tickCases) {
    it(c.name, () => {
      const ax = axis(c.range, c.length, c.extra);
      const { vals, text } = render(ax);
      expect([ax.dtick, ax.tick0, ax._tickround]).toEqual([c.dtick, c.tick0, c.tickround]);
      expect(vals.map((v) => ms2DateTime(v))).toEqual(c.ticks);
      expect(text).toEqual(c.text);
    });
  }

  it('produces exact sub-millisecond tick values', () => {
    const t = U(2020, 0, 1, 12);
    const ax = axis([t, t + 0.5], 800);
    expect(render(ax).vals).toEqual([1577880000000, 1577880000000.1, 1577880000000.2, 1577880000000.3, 1577880000000.4, 1577880000000.5]);
  });

  it('steps months by calendar month and keeps month ends', () => {
    expect(incrementMonth(U(2020, 0, 31), 1)).toBe(U(2020, 1, 29));
    expect(incrementMonth(U(2020, 1, 29), 1)).toBe(U(2020, 2, 31)); // Plotly quirk: shifts 3 days first
    expect(incrementMonth(U(2020, 0, 31, 6, 30), 2)).toBe(U(2020, 2, 31, 6, 30));
    expect(incrementMonth(U(2020, 0, 1), -12)).toBe(U(2019, 0, 1));
    const ax = axis([U(2020, 0, 1), U(2021, 0, 1)], 800);
    prepDateTicks(ax);
    expect(calcDateTickValues(ax)).toEqual([0, 2, 4, 6, 8, 10, 12].map((m) => U(2020, m, 1)));
    expect([ax._tmin, ax._tmax]).toEqual([U(2020, 0, 1), U(2021, 0, 1)]);
  });

  it('labels with tickformat through d3 utcFormat', () => {
    const ax = axis([U(2020, 0, 1), U(2020, 0, 11)], 800, { tickformat: '%Y-%m-%d' });
    expect(render(ax).text).toEqual(['2020-01-01', '2020-01-03', '2020-01-05', '2020-01-07', '2020-01-09', '2020-01-11']);
    const named = axis([U(2020, 0, 1), U(2020, 0, 11)], 800, { tickformat: '%a %e %B (%x)' });
    expect(render(named).text[0]).toBe('Wed  1 January (01/01/2020)');
  });

  it('applies the header logic to explicit formats containing a newline', () => {
    const ax = axis([U(2019, 11, 31, 20), U(2020, 0, 1, 5)], 800, { tickformat: '%H:%M\n%b %d' });
    expect(render(ax).text).toEqual([
      '20:00<br>Dec 31', '21:00', '22:00', '23:00', '00:00<br>Jan 01', '01:00', '02:00', '03:00', '04:00', '05:00',
    ]);
  });

  it("supports Plotly's %{n}f fractional seconds and %h half-year directives", () => {
    const t = U(2020, 0, 1, 12);
    expect(render(axis([t, t + 40], 800, { tickformat: '%S.%3f' })).text).toEqual([
      '00.0', '00.005', '00.01', '00.015', '00.02', '00.025', '00.03', '00.035', '00.04',
    ]);
    expect(render(axis([t, t + 0.5], 800, { tickformat: '%M:%S.%f' })).text).toEqual([
      '00:00.0', '00:00.0001', '00:00.0002', '00:00.0003', '00:00.0004', '00:00.0005',
    ]);
    const half = axis([U(2019, 0, 1), U(2021, 0, 1)], 800, { tickformat: 'H%h %Y' });
    expect(render(half).text).toEqual(['H1 2019', 'H1 2019', 'H2 2019', 'H2 2019', 'H1 2020', 'H1 2020', 'H2 2020', 'H2 2020', 'H1 2021']);
    expect(half.dtick).toBe('M3');
  });

  it('moves week ticks to Mondays for ISO week formats', () => {
    const ax = axis([U(2020, 0, 1), U(2020, 2, 1)], 800, { tickformat: 'W%V' });
    const { text } = render(ax);
    expect([ax.dtick, ax.tick0]).toEqual([7 * ONEDAY, '2000-01-03']);
    expect(text).toEqual(['W02', 'W03', 'W04', 'W05', 'W06', 'W07', 'W08', 'W09']);
  });

  it('keeps a blank second line on top labels (and inside bottom labels)', () => {
    const expected = ['00:00<br>Jan 1, 2020', '01:00<br> ', '02:00<br> ', '03:00<br> ', '04:00<br> ', '05:00<br> ', '06:00<br> '];
    expect(render(axis([U(2020, 0, 1), U(2020, 0, 1, 6)], 700, { side: 'top' })).text).toEqual(expected);
    expect(render(axis([U(2020, 0, 1), U(2020, 0, 1, 6)], 700, { side: 'bottom', ticklabelposition: 'inside' })).text).toEqual(expected);
  });

  it("keeps a user's dtick and tick0 with tickmode 'linear'", () => {
    const m3 = axis([U(2020, 0, 1), U(2021, 0, 1)], 800, { tickmode: 'linear', dtick: 'M3', tick0: '2000-02-15' });
    expect(render(m3).text).toEqual(['Feb 15<br>2020', 'May 15', 'Aug 15', 'Nov 15']);
    expect(m3._tickround).toBe('d');
    const odd = axis([U(2020, 0, 1), U(2020, 0, 1, 12)], 800, { tickmode: 'linear', dtick: 5400000, tick0: '2000-01-01 00:15' });
    expect(render(odd).text).toEqual(['00:15<br>Jan 1, 2020', '01:45', '03:15', '04:45', '06:15', '07:45', '09:15', '10:45']);
  });

  it('cleans dtick and tick0 like clean_ticks.js', () => {
    expect(cleanDateDtick('M3')).toBe('M3');
    expect(cleanDateDtick(3600000)).toBe(3600000);
    expect(cleanDateDtick('3600000')).toBe(3600000);
    expect(cleanDateDtick(0.05)).toBe(0.1);
    for (const bad of [0, -5, 'M0', 'M1.5', 'X3', null, undefined]) expect(cleanDateDtick(bad)).toBe(ONEDAY);
    expect(cleanDateTick0(undefined, ONEDAY)).toBe('2000-01-01');
    expect(cleanDateTick0(undefined, 7 * ONEDAY)).toBe('2000-01-02');
    expect(cleanDateTick0('garbage', 'M1')).toBe('2000-01-01');
    expect(cleanDateTick0('2020-03', 'M1')).toBe('2020-03');
    expect(cleanDateTick0(new Date(2020, 2, 4, 5, 6), 'M1')).toBe('2020-03-04 05:06');
  });

  it('never steps below 0.1 ms', () => {
    const t = U(2020, 0, 1);
    const ax = axis([t, t + 0.05], 800);
    prepDateTicks(ax);
    expect([ax.dtick, ax._tickround]).toEqual([0.1, 4]);
  });
});

describe('dateHoverText', () => {
  const v = [U(2017, 6, 4, 15, 30, 20, 123) + 0.4, U(2020, 0, 5), U(2020, 0, 1, 3, 15), U(2020, 0, 1, 3, 15, 20), U(2020, 0, 1, 12, 0, 5, 100), U(1969, 6, 20, 20, 17, 40)];
  const hover = (ax: DateTickAxis) => {
    prepDateTicks(ax);
    return v.map((x) => dateHoverText(ax, x));
  };

  it('shows one field more than the tick labels, on one line, date first', () => {
    expect(hover(axis([U(2015, 0, 1), U(2023, 0, 1)], 800))).toEqual(['Jul 2017', 'Jan 2020', 'Jan 2020', 'Jan 2020', 'Jan 2020', 'Jul 1969']);
    expect(hover(axis([U(2020, 0, 1), U(2021, 0, 1)], 800))).toEqual(['Jul 4, 2017', 'Jan 5, 2020', 'Jan 1, 2020', 'Jan 1, 2020', 'Jan 1, 2020', 'Jul 20, 1969']);
    expect(hover(axis([U(2020, 0, 1), U(2020, 0, 11)], 800))).toEqual([
      'Jul 4, 2017, 15:30', 'Jan 5, 2020', 'Jan 1, 2020, 03:15', 'Jan 1, 2020, 03:15', 'Jan 1, 2020, 12:00', 'Jul 20, 1969, 20:17',
    ]);
    expect(hover(axis([U(2020, 0, 1), U(2020, 0, 1, 6)], 700))).toEqual([
      'Jul 4, 2017, 15:30:20', 'Jan 5, 2020', 'Jan 1, 2020, 03:15', 'Jan 1, 2020, 03:15:20', 'Jan 1, 2020, 12:00:05', 'Jul 20, 1969, 20:17:40',
    ]);
  });

  it('shows 4 fractional digits once ticks show seconds', () => {
    const expected = ['Jul 4, 2017, 15:30:20.1234', 'Jan 5, 2020', 'Jan 1, 2020, 03:15', 'Jan 1, 2020, 03:15:20', 'Jan 1, 2020, 12:00:05.1', 'Jul 20, 1969, 20:17:40'];
    expect(hover(axis([U(2020, 0, 1, 12, 0, 5), U(2020, 0, 1, 12, 0, 25)], 800))).toEqual(expected);
    expect(hover(axis([U(2020, 0, 1, 12), U(2020, 0, 1, 12) + 40], 800))).toEqual(expected);
  });

  it('uses hoverformat, then tickformat, when set', () => {
    expect(hover(axis([U(2020, 0, 1), U(2020, 0, 1, 6)], 700, { hoverformat: '%Y-%m-%d %H:%M:%S.%f' }))).toEqual([
      '2017-07-04 15:30:20.1234', '2020-01-05 00:00:00.0', '2020-01-01 03:15:00.0', '2020-01-01 03:15:20.0', '2020-01-01 12:00:05.1', '1969-07-20 20:17:40.0',
    ]);
    expect(hover(axis([U(2020, 0, 1), U(2020, 0, 11)], 800, { tickformat: '%d/%m' }))).toEqual(['04/07', '05/01', '01/01', '01/01', '01/01', '20/07']);
  });

  it('accepts a trace-level hoverformat override', () => {
    const ax = axis([U(2020, 0, 1), U(2020, 0, 1, 6)], 700);
    prepDateTicks(ax);
    expect(dateHoverText(ax, v[3], '%b %-d')).toBe('Jan 1');
    expect(dateHoverText(ax, v[3], '%H:%M\n%b %d')).toBe('Jan 01, 03:15');
    expect(dateHoverText(ax, v[3], '%a %H:%M:%S.%2f')).toBe('Wed 03:15:20.0');
    expect(dateHoverText(ax, v[3], '%h')).toBe('1');
  });

  it('does not disturb the tick label header state', () => {
    const ax = axis([U(2020, 0, 1), U(2020, 0, 1, 6)], 700);
    const { vals, text } = render(ax);
    dateHoverText(ax, v[0]);
    expect(dateTickLabels(ax, vals)).toEqual(text);
  });
});

describe('formatDate (Lib.formatDate)', () => {
  const x = U(2020, 0, 5, 12, 30, 15, 120) + 0.3;
  it('formats by tickround with a header after a newline', () => {
    expect(formatDate(x, '', 'y')).toBe('2020');
    expect(formatDate(x, '', 'm')).toBe('Jan 2020');
    expect(formatDate(x, '', 'd')).toBe('Jan 5\n2020');
    expect(formatDate(x, '', 'M')).toBe('12:30\nJan 5, 2020');
    expect(formatDate(x, '', 'S')).toBe('12:30:15\nJan 5, 2020');
    expect(formatDate(x, '', 2)).toBe('12:30:15.12\nJan 5, 2020');
    expect(formatDate(x, '', 4)).toBe('12:30:15.1203\nJan 5, 2020');
  });

  it('never rounds seconds up to 60', () => {
    expect(formatDate(U(2020, 0, 5, 12, 30, 59, 999), '', 'S')).toBe('12:30:59\nJan 5, 2020');
    expect(formatDate(U(2020, 0, 5, 12, 30, 59, 999), '', 2)).toBe('12:30:59.99\nJan 5, 2020');
  });
});

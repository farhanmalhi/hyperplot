/**
 * hovertemplate port. Expectations are derived from plotly.js 4.3.1's source
 * (the function each block exercises is named in its describe / comment) and
 * were checked against Plotly itself: Lib.hovertemplateString run in Node with
 * a fullLayout._d3locale built like plots.js getFormatter, and real hover
 * labels (text.nums / text.name and gd._hoverdata) from Plotly 4.3.1 in
 * Chromium for the end-to-end table at the bottom.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HovertemplateError,
  adjustFormat,
  appendArrayPointValue,
  applyHovertemplate,
  hovertemplateString,
  nestedProperty,
  pickHovertemplate,
  pointArrayAttrs,
  pointEventData,
  resetHovertemplateWarnings,
  templateNumberFormat,
  templateString,
  traceMeta,
  type HovertemplateInput,
} from '../src/layout/hovertemplate';

const quiet = () => {};
/** Lib.hovertemplateString with hover's defaults: fallback '-', default locale */
const fmt = (template: string, data: Record<string, unknown>, extra: Partial<Parameters<typeof hovertemplateString>[0]> = {}) =>
  hovertemplateString({ template, data: [data], labels: {}, fallback: '-', warn: quiet, ...extra });

beforeEach(() => resetHovertemplateWarnings());

describe('number formats (templateFormatString ":" + plots.js getFormatter + Lib.adjustFormat)', () => {
  const y = { y: 30000.123, neg: -20.25, z: 0, v: 1.5, big: 1500, half: -0.5 };

  it('formats with d3-format', () => {
    expect(fmt('%{y:.2f}', y)).toBe('30000.12');
    expect(fmt('%{y:$,.0f}', y)).toBe('$30,000');
    expect(fmt('%{y:.1%}', y)).toBe('3000012.3%');
    expect(fmt('%{y:+.3s}', y)).toBe('+30.0k');
    expect(fmt('%{y:,}', y)).toBe('30,000.123');
    expect(fmt('%{v:e} %{v:.2e} %{v:d} %{v:x}', y)).toBe('1.500000e+0 1.50e+0 2 2');
    expect(fmt('%{half:(.2f}', y)).toBe('(0.50)');
  });

  it("writes d3-format 1.4.5's hyphen minus, not the axis label's U+2212", () => {
    // Plotly bundles d3-format 1.4.5 (minus '-'); axes.js numFormat swaps in MINUS_SIGN for labels only
    expect(fmt('%{neg:.2f} %{neg:.1%} %{neg:$,.0f}', y)).toBe('-20.25 -2025.0% -$20');
    expect(hovertemplateString({ template: '%{y}', data: [{ y: -20.25 }], labels: { yLabel: '−20.25' }, warn: quiet })).toBe('−20.25');
  });

  it('adds ~ like Lib.adjustFormat', () => {
    expect(adjustFormat('f')).toBe('~f');
    expect(adjustFormat('0.f')).toBe('~f');
    expect(adjustFormat('2%')).toBe('~%');
    expect(adjustFormat('3s')).toBe('~s');
    expect(adjustFormat('+.2f')).toBe('+.2f');
    expect(adjustFormat('+f')).toBe('+~f');
    expect(adjustFormat('.2f')).toBe('.2f');
    expect(adjustFormat('$.2f')).toBe('$.2f');
    expect(adjustFormat('1.2f')).toBe('1.2f');
    expect(adjustFormat('.1%')).toBe('.1%');
    expect(adjustFormat('')).toBe('');
    expect(fmt('%{v:f} %{v:0.f} %{half:2%} %{big:3s} %{v:+.2f}', y)).toBe('1.5 1.5 -50% 1.5k +1.50');
    // '>8.2f' becomes '~>8.2f': d3 reads '~' as the fill character
    expect(fmt('%{v:>8.2f}', y)).toBe('~~~~1.50');
    // empty spec: d3's default ('.12~g')
    expect(fmt('%{v:}', y)).toBe('1.5');
  });

  it("keeps d3-format 1.4.5's precision for zero in r / p formats", () => {
    // 1.4.5 formatRounded(0, p) gives (0).toFixed(p - 1); d3-format 3 gives '0'
    expect(fmt('%{z:.3r} %{z:r} %{z:.2p} %{z:~r}', y)).toBe('0.00 0.00000 0.0% 0');
  });

  it('formats non-numbers the way d3 coerces them (+value), and skips empty strings', () => {
    expect(fmt('%{t:.2f}|%{b:.1f}|%{n:.1f}|%{e:.1f}', { t: 'abc', b: true, n: null, e: '' })).toBe('NaN|1.0|0.0|');
  });

  it('falls back to String(value) for bad formats, warning once per format (Lib.numberFormat, warnBadFormat)', () => {
    const warn = vi.fn();
    expect(fmt('%{v:abc} %{v:abc}', y, { warn })).toBe('1.5 1.5');
    expect(fmt('%{v:abc}', y, { warn })).toBe('1.5');
    expect(warn.mock.calls).toEqual([['encountered bad format: "abc"']]);
    expect(templateNumberFormat('nope', {}, quiet)(2.5)).toBe('2.5');
  });

  it('uses layout.separators and the locale currency / grouping', () => {
    const v = { v: 1234567.891 };
    expect(fmt('%{v:,.2f} %{v:$,.1f} %{v:.1%}', v, { locale: { separators: ',.' } })).toBe('1.234.567,89 $1.234.567,9 123456789,1%');
    expect(fmt('%{v:,.0f}', v, { locale: { separators: '. ' } })).toBe('1 234 568');
    // one separator: no thousands separator at all
    expect(fmt('%{v:$,.2f}', v, { locale: { separators: '.', currency: ['', ' €'], grouping: [2] } })).toBe('1234567.89 €');
  });
});

describe('date formats (templateFormatString "|" -> Lib.dateTime2ms, Lib.formatDate)', () => {
  const d = { dt: '2020-03-04 05:06:07.89', yr: 2020, ms: 1583298367890, t: 'abc' };

  it('formats date strings with d3-time-format in UTC, plus %{n}f and %h', () => {
    expect(fmt('%{dt|%Y-%m-%d}', d)).toBe('2020-03-04');
    expect(fmt('%{dt|%H:%M:%S.%3f}', d)).toBe('05:06:07.89');
    expect(fmt('%{dt|%Y Q%q H%h}', d)).toBe('2020 Q1 H1');
    expect(fmt('%{dt|%A, %B %-d}', d)).toBe('Wednesday, March 4');
    expect(fmt('%{dt| }', d)).toBe(' ');
  });

  it('reads Date objects at their local wall-clock time and 4-digit numbers as years', () => {
    expect(fmt('%{d|%Y-%m-%d %H:%M}', { d: new Date(2021, 6, 9, 13, 45) })).toBe('2021-07-09 13:45');
    expect(fmt('%{yr|%Y}', d)).toBe('2020');
  });

  it('formats non-dates (epoch ms, words) as an invalid date', () => {
    // Lib.dateTime2ms only parses date strings: BADNUM -> new Date(NaN)
    expect(fmt('%{ms|%Y}', d)).toBe('0NaN');
    expect(fmt('%{t|%Y-%m}', d)).toBe('0NaN-NaN');
  });

  it("treats '|' without a % directive as part of the key", () => {
    // TEMPLATE_STRING_REGEX: the key may contain '|', so %{x|abc} looks up 'x|abc'
    expect(fmt('%{dt|abc}', d)).toBe('-');
    expect(fmt('%{dt|}', d)).toBe('-');
  });
});

describe('labels (templateFormatString: key + "Label" without a format)', () => {
  const labels = { xLabel: 'Mar 4, 2021', yLabel: '−1,234.568', zLabel: '0.5' };
  const data = [{ x: '2021-03-04', y: -1234.5678, z: 0.5, text: 'T' }];

  it('prints the axis-formatted label for %{x} / %{y} / %{z} and formats the raw value otherwise', () => {
    expect(hovertemplateString({ template: '%{x} | %{y} | %{z}', data, labels, warn: quiet })).toBe('Mar 4, 2021 | −1,234.568 | 0.5');
    expect(hovertemplateString({ template: '%{x|%d %b} | %{y:.1f} | %{z:.0%}', data, labels, warn: quiet })).toBe('04 Mar | -1234.6 | 50%');
  });

  it('only uses a label when the value itself exists, and has no label for other keys', () => {
    expect(hovertemplateString({ template: '%{x}', data: [{}], labels, fallback: '-', warn: quiet })).toBe('-');
    expect(hovertemplateString({ template: '%{text}', data, labels: { textLabel: 'L' }, warn: quiet })).toBe('L');
    expect(hovertemplateString({ template: '%{text}', data, labels, warn: quiet })).toBe('T');
  });
});

describe('variable lookup (templateFormatString, Lib.nestedProperty)', () => {
  const ev = {
    customdata: [2, 'b', { k: 'v' }, [10, 20]],
    'marker.color': 'flat',
    marker: { color: 'nested' },
    o: { a: { b: [10, 20] } },
    list: [{ v: 1 }, { v: 1 }],
    mixed: [{ v: 1 }, { v: 2 }],
    fullData: { name: 'trace 0', marker: { size: 6 } },
    meta: 'point meta',
    n: null,
  };
  const meta = { meta: ['m0', 'm1'], layout: { meta: 'LM' } };
  const look = (t: string, fallback: unknown = '-') => hovertemplateString({ template: t, data: [ev, meta], fallback, warn: quiet });

  it('indexes customdata and follows nested paths', () => {
    expect(look('%{customdata[1]} %{customdata[0]:.3f} %{customdata[2].k} %{customdata[3][1]}')).toBe('b 2.000 v 20');
    expect(look('%{o.a.b[1]} %{fullData.name} %{fullData.marker.size:.1f}')).toBe('20 trace 0 6.0');
    // arrays print with commas, objects as [object Object]
    expect(look('%{customdata} | %{o}')).toBe('2,b,[object Object],10,20 | [object Object]');
  });

  it('prefers an own flat key over a path (appendArrayPointValue keys like "marker.color")', () => {
    expect(look('%{marker.color}')).toBe('flat');
  });

  it('searches eventData first, then trace._meta', () => {
    expect(look('%{meta}')).toBe('point meta');
    // eventData.meta is a string: the path fails there and resolves in _meta
    expect(look('%{meta[1]} %{layout.meta}')).toBe('m1 LM');
  });

  it('maps [-1] inside a path and allows a leading index', () => {
    expect(look('%{list[-1].v}')).toBe('1');
    expect(look('%{mixed[-1].v}')).toBe('1,2');
    expect(nestedProperty([[5, 6]], '[0][1]')(true)).toBe(6);
  });

  it('keeps null (retainNull) and prints it', () => {
    expect(look('%{n} %{n:.1f}')).toBe('null 0.0');
  });

  it('throws where nestedProperty throws "bad property string"', () => {
    for (const t of ['%{o.__proto__}', '%{customdata[-1]}', '%{o.[0]}']) {
      expect(() => look(t)).toThrow(HovertemplateError);
    }
    // simple keys never reach nestedProperty
    expect(look('%{__proto__} %{constructor}')).toBe('- -');
  });
});

describe('missing variables (templateFormatString fallback + hovertemplateWarnings)', () => {
  it("uses the fallback: '-' by default in hover, the specifier for false, anything else as a string", () => {
    expect(fmt('v=%{nope} %{nope:.2f} %{a.b}', {})).toBe('v=- - -');
    expect(fmt('v=%{nope} %{nope:.2f}', {}, { fallback: false })).toBe('v=%{nope} %{nope:.2f}');
    expect(fmt('v=%{nope}', {}, { fallback: 'N/A' })).toBe('v=N/A');
    expect(fmt('v=%{nope}', {}, { fallback: 0 })).toBe('v=0');
    expect(fmt('v=%{nope}', {}, { fallback: null })).toBe('v=null');
  });

  it('warns for the first 10 misses per page, then once that it stops', () => {
    const warn = vi.fn();
    for (let i = 0; i < 13; i++) fmt(`%{q${i}}`, {}, { warn, fallback: i === 1 ? false : '-' });
    expect(warn).toHaveBeenCalledTimes(11);
    expect(warn.mock.calls[0][0]).toBe("Variable 'q0' in hovertemplate could not be found! Please verify that the template is correct. Using value: '-'.");
    expect(warn.mock.calls[1][0]).toBe("Variable 'q1' in hovertemplate could not be found! Please verify that the template is correct. Using value: '%{q1}'.");
    expect(warn.mock.calls[10][0]).toBe("Too many 'hovertemplate' warnings - additional warnings will be suppressed.");
    resetHovertemplateWarnings();
    fmt('%{again}', {}, { warn });
    expect(warn).toHaveBeenCalledTimes(12);
  });
});

describe('escaping and template syntax (TEMPLATE_STRING_REGEX)', () => {
  it('does not escape substituted values: they are styled text', () => {
    expect(fmt('v: %{c}', { c: '<b>x</b>&lt;' })).toBe('v: <b>x</b>&lt;');
  });

  it('leaves anything that is not a %{key} specifier alone', () => {
    const d = { x: 1 };
    // whitespace can't be in a key; an unclosed %{ stays; braces and % around a specifier stay
    expect(fmt('%{ x } %{x {%{x}} %%{x} 100% %{x', d)).toBe('%{ x } %{x {1} %1 100% %{x');
    expect(fmt('%{x}%{x}:%{x:.1f}', d)).toBe('11:1.0');
    // a second ':' belongs to the format
    expect(fmt('%{x::.2f}', d)).toBe('1');
  });
});

describe('templateString (Lib.templateString)', () => {
  it('substitutes, ignoring formats, missing -> empty', () => {
    const meta = { meta: ['A', 'B'], layout: { meta: { k: 'LK' } } };
    expect(templateString('S %{meta[1]} %{layout.meta.k} %{nope}|%{meta:.2f}', meta)).toBe('S B LK |A,B');
    expect(templateString('%{meta}', meta)).toBe('A,B');
  });
});

describe('per-point templates (fx/hover.js _hover, fx/calc.js)', () => {
  const arr = ['a %{x}', '', 'c'];

  it('picks the array entry, else the trace value', () => {
    expect(pickHovertemplate(arr, 0)).toBe('a %{x}');
    expect(pickHovertemplate('one %{y}', 4)).toBe('one %{y}');
    expect(pickHovertemplate('', 0)).toBe(false);
    expect(pickHovertemplate(undefined, 0)).toBe(false);
    // `ht || trace.hovertemplate`: an empty entry falls back to the whole array
    expect(pickHovertemplate(arr, 1)).toBe(arr);
    expect(pickHovertemplate(arr, 7)).toBe(arr);
  });

  const base: HovertemplateInput = { hovertemplate: arr, eventData: { x: 1, y: 2 }, labels: { xLabel: '1', yLabel: '2' }, name: 'trace 0', warn: quiet };

  it('applies the entry for the point', () => {
    expect(applyHovertemplate({ ...base, pointNumber: 0 })).toEqual({ text: 'a 1', extra: undefined, name: 'trace 0' });
    expect(applyHovertemplate({ ...base, pointNumber: 2 })?.text).toBe('c');
  });

  it('returns null without a template (Plotly builds the hoverinfo label)', () => {
    expect(applyHovertemplate({ ...base, hovertemplate: '' })).toBeNull();
    expect(applyHovertemplate({ ...base, hovertemplate: undefined })).toBeNull();
  });

  it('throws where Plotly calls .replace on a non-string (empty entry, heatmap 2D array)', () => {
    expect(() => applyHovertemplate({ ...base, pointNumber: 1 })).toThrow(HovertemplateError);
    expect(() => applyHovertemplate({ ...base, hovertemplate: [['a', 'b']] })).toThrow('template.replace is not a function');
    expect(() => applyHovertemplate({ ...base, hovertemplate: [5], pointNumber: 0 })).toThrow(HovertemplateError);
  });
});

describe('<extra> and the name box (fx/hover.js getHoverLabelText, plainText)', () => {
  const run = (hovertemplate: string, more: Partial<HovertemplateInput> = {}) =>
    applyHovertemplate({ hovertemplate, eventData: { y: -20.25, fullData: { name: 'trace 0' } }, labels: { yLabel: '−20.25' }, name: 'trace 0', warn: quiet, ...more });

  it('moves <extra> content into the name box after substitution', () => {
    expect(run('%{y}<extra>%{fullData.name}</extra>')).toEqual({ text: '−20.25', extra: 'trace 0', name: 'trace 0' });
  });

  it('empties the name with <extra></extra>', () => {
    expect(run('only main<extra></extra>')).toEqual({ text: 'only main', extra: '', name: '' });
  });

  it('takes the first <extra> to the last </extra> (greedy)', () => {
    expect(run('a<extra>one</extra>b<extra>two</extra>c')).toEqual({ text: 'ac', extra: 'onebtwo', name: 'onebtwo' });
  });

  it('strips tags other than br/sub/sup/b/i/em/s/u from the name, keeping entities', () => {
    expect(run('main<extra><span style="color:red">N</span> <b>b</b> <a href="x">l</a> &lt;e&gt;</extra>')?.name).toBe('N <b>b</b> l &lt;e&gt;');
  });

  it('keeps the trace name without <extra>, untruncated by default (namelength -1)', () => {
    expect(run('%{y}', { name: 'A very long trace name exceeding fifteen' })?.name).toBe('A very long trace name exceeding fifteen');
  });

  it('truncates to hoverlabel.namelength', () => {
    expect(run('%{y}<extra>abcdefghij</extra>', { nameLength: 5 })?.name).toBe('ab...');
    expect(run('%{y}', { name: 'Longname here', nameLength: 5 })?.name).toBe('Lo...');
  });

  it('runs the trace name through templateString with trace._meta', () => {
    const meta = traceMeta(['A', 'B'], undefined);
    expect(run('%{y}', { name: 'S %{meta[0]}', meta })?.name).toBe('S A');
    expect(run('%{y}', { name: 'S %{meta[0]}' })?.name).toBe('S %{meta[0]}');
  });
});

describe('%{xother} (getHoverLabelText in hovermode x / y)', () => {
  const t = '%{y} [%{xother}] [%{_xother}] [%{xother_}] [%{_xother_}] [%{xother:.3f}]';
  const point = (x: number, xLabel: string, commonLabel?: string): HovertemplateInput => ({
    hovertemplate: t,
    eventData: { x, y: 2.5 },
    labels: { xLabel, yLabel: '2.5' },
    hovermode: 'x',
    ...(commonLabel === undefined ? {} : { commonLabel }),
    warn: quiet,
  });

  it('shows (label) for points off the common label, with optional spaces', () => {
    expect(applyHovertemplate(point(2.04, '2.04', '2'))?.text).toBe('2.5 [(2.04)] [ (2.04)] [(2.04) ] [ (2.04) ] [(2.040)]');
  });

  it('is empty on the common label and in closest mode', () => {
    expect(applyHovertemplate(point(2, '2', '2'))?.text).toBe('2.5 [] [] [] [] []');
    expect(applyHovertemplate(point(2, '2'))?.text).toBe('2.5 [] [] [] [] []');
    expect(applyHovertemplate({ ...point(2.04, '2.04', '2'), hovermode: 'closest' })?.text).toBe('2.5 [] [] [] [] []');
  });
});

describe('event data variables (fx/helpers.js makeEventData + appendArrayPointValue)', () => {
  it('builds scatter point data with the per-point arrays the mode keeps', () => {
    const trace = {
      x: [1, 2, 3],
      y: [4, 5, 6],
      ids: ['a', 'b', 'c'],
      customdata: [[1, 'p'], [2, 'q'], [3, 'r']],
      text: 'scalar',
      hovertext: ['h0', 'h1', 'h2'],
      meta: ['m0', 'm1', 'm2'],
      marker: { color: [7, 8, 9], size: 4 },
      hoverlabel: { bgcolor: ['red', 'green', 'blue'] },
    };
    const full = { name: 'trace 0' };
    const ev = pointEventData({ type: 'scatter', trace, fullTrace: full, mode: 'markers', curveNumber: 2, pointNumber: 1, x: 2, y: 5 });
    expect(ev).toEqual({
      data: trace,
      fullData: full,
      curveNumber: 2,
      pointNumber: 1,
      pointIndex: 1,
      x: 2,
      y: 5,
      id: 'b',
      customdata: [2, 'q'],
      meta: 'm1',
      'hoverlabel.bgcolor': 'green',
      hovertext: 'h1',
      'marker.color': 8,
    });
    expect(ev.data).toBe(trace);
    // a scalar `text` is not an array attribute, so %{text} is missing
    expect(applyHovertemplate({ hovertemplate: '%{text}|%{hovertext}|%{marker.color}', eventData: ev, warn: quiet })?.text).toBe('-|h1|8');
  });

  it('drops marker arrays when the mode has no markers, and text-only arrays without text', () => {
    const trace = { marker: { color: [1, 2], gradient: { type: 'radial', color: ['a', 'b'] } }, textposition: ['top left', 'top right'] };
    expect(pointArrayAttrs('scatter', trace, 'lines')).toEqual([]);
    expect(pointArrayAttrs('scatter', trace, 'markers+text')).toEqual(['marker.gradient.color', 'marker.color', 'textposition']);
    expect(pointArrayAttrs('scatter', { marker: { gradient: { color: ['a'] } } }, 'markers')).toEqual([]);
    expect(pointArrayAttrs('scattergl', trace, 'markers')).toEqual(['marker.color']);
  });

  it('builds heatmap cell data: [row][col] lookups, cleaned z, raw z in gaps', () => {
    const trace = { z: [[1, '2.5'], [null, 4], [3]], customdata: [['c00', 'c01'], ['c10', 'c11']], text: [['t00', 't01'], ['t10', 't11']], x: [0, 1] };
    const cell = (r: number, c: number) => pointEventData({ type: 'heatmap', trace, curveNumber: 0, pointNumber: [r, c], x: c, y: r });
    expect(cell(0, 1)).toMatchObject({ pointNumber: [0, 1], z: 2.5, customdata: 'c01', text: 't01', x: 1, y: 0 });
    // gap: no calc z, so appendArrayPointValue copies the raw null
    expect(cell(1, 0).z).toBeNull();
    // outside the row: no z at all
    expect('z' in cell(2, 1)).toBe(false);
    expect(applyHovertemplate({ hovertemplate: 'z=%{z} %{z:.2f}', eventData: cell(1, 0), labels: { zLabel: 'NaN' }, warn: quiet })?.text).toBe('z=NaN 0.00');
    expect(applyHovertemplate({ hovertemplate: 'z=%{z} %{z:.2f} pn=%{pointNumber}', eventData: cell(2, 1), labels: { zLabel: 'NaN' }, warn: quiet })?.text).toBe('z=- - pn=2,1');
  });

  it('copies each array entry once, keyed by attribute string (ids -> id)', () => {
    const out: Record<string, unknown> = { customdata: 'kept' };
    appendArrayPointValue(out, { customdata: ['x'], ids: ['i0'], 'hoverlabel.font.size': [9] }, ['customdata', 'ids'], 0);
    expect(out).toEqual({ customdata: 'kept', id: 'i0' });
  });

  it('makes trace._meta like plots.js fillMetaTextHelpers', () => {
    expect(traceMeta(undefined, undefined)).toBeUndefined();
    expect(traceMeta(['a'], undefined)).toEqual({ meta: ['a'] });
    expect(traceMeta(undefined, 'L')).toEqual({ meta: 'L', layout: { meta: 'L' } });
    expect(traceMeta('T', 'L')).toEqual({ meta: 'T', layout: { meta: 'L' } });
    expect(traceMeta(0, '')).toBeUndefined();
  });
});

describe('end to end against Plotly 4.3.1 hover labels', () => {
  // trace (gd.data[0]), labels as Plotly's axes formatted them, and Plotly's text.nums / text.name text
  const scatter = { type: 'scatter', x: [1, 2, 3], y: [10.5, -20.25, 30000.123] };
  const cases: { name: string; trace: Record<string, any>; pt: number; labels: Record<string, string>; text: string; extra?: string; boxName: string; layoutMeta?: unknown; separators?: string }[] = [
    {
      name: 'numbers',
      trace: { ...scatter, hovertemplate: 'x=%{x}<br>y=%{y:.2f}<br>%{y:$,.0f} %{y:.1%} %{y:+.3s} %{y:,}<extra>%{fullData.name}</extra>' },
      pt: 2,
      labels: { xLabel: '3', yLabel: '30,000.12' },
      text: 'x=3<br>y=30000.12<br>$30,000 3000012.3% +30.0k 30,000.123',
      extra: 'trace 0',
      boxName: 'trace 0',
    },
    {
      name: 'customdata',
      trace: { ...scatter, customdata: [[1, 'a'], [2, 'b'], [3, 'c']], hovertemplate: '%{customdata[1]} %{customdata[0]:.3f} %{customdata} %{pointNumber} %{curveNumber} %{pointIndex}' },
      pt: 1,
      labels: { xLabel: '2', yLabel: '−20.25' },
      text: 'b 2.000 2,b 1 0 1',
      boxName: 'trace 0',
    },
    {
      name: 'meta',
      trace: { type: 'scatter', x: [1, 2, 3], y: [1, 2, 3], meta: ['A', 'B', 'C'], name: 'S %{meta[0]}', hovertemplate: '%{meta} %{meta[2]} %{layout.meta} %{data.name} %{fullData.name}' },
      pt: 1,
      labels: { xLabel: '2', yLabel: '2' },
      layoutMeta: 'LM',
      text: 'B C LM S %{meta[0]} S %{meta[0]}',
      boxName: 'S A',
    },
    {
      name: 'separators',
      trace: { type: 'scatter', x: [1, 2, 3], y: [1234567.891, 2, 3], hovertemplate: '%{y:,.2f} %{y:$,.1f} %{y:.1%} %{y}' },
      pt: 0,
      labels: { xLabel: '1', yLabel: '1,234568M' },
      separators: ',.',
      text: '1.234.567,89 $1.234.567,9 123456789,1% 1,234568M',
      boxName: 'trace 0',
    },
    {
      name: 'date axis',
      trace: { type: 'scatter', x: ['2020-01-05', '2020-02-10 12:30', '2021-03-04 05:06:07.5'], y: [1, 2, 3], hovertemplate: '%{x} | %{x|%Y-%m-%d} | %{x|%b %d %Y %H:%M:%S.%2f} | %{x|%A %j} | %{y|%Y} | %{x:.2f}' },
      pt: 2,
      labels: { xLabel: 'Mar 4, 2021', yLabel: '3' },
      text: 'Mar 4, 2021 | 2021-03-04 | Mar 04 2021 05:06:07.5 | Thursday 063 | 0NaN | NaN',
      boxName: 'trace 0',
    },
  ];

  for (const c of cases) {
    it(c.name, () => {
      const full: Record<string, any> = { ...c.trace, name: c.trace.name ?? 'trace 0', mode: 'lines+markers' };
      // x / y: xaxis.c2d of the point (the data value here; a date string on the date axis)
      const ev = pointEventData({ type: 'scatter', trace: c.trace, fullTrace: full, mode: full.mode, curveNumber: 0, pointNumber: c.pt, x: c.trace.x[c.pt], y: c.trace.y[c.pt] });
      const res = applyHovertemplate({
        hovertemplate: full.hovertemplate,
        pointNumber: c.pt,
        eventData: ev,
        meta: traceMeta(full.meta, c.layoutMeta),
        labels: c.labels,
        name: full.name,
        locale: { separators: c.separators ?? '.,' },
        warn: quiet,
      });
      expect(res).toEqual({ text: c.text, extra: c.extra, name: c.boxName });
    });
  }
});

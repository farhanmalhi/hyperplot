/**
 * Log axes. Expected values follow plotly.js 4.3.1 (axes.js autoTicks log
 * branch, tickFirst / tickIncrement 'L' 'D1' 'D2', calcTicks, formatLog,
 * numFormat, hoverLabelText; autorange.js findExtremes / getAutoRange;
 * heatmap/make_bound_array.js; set_convert.js log converters). Ranges and
 * axis lengths are the ones Plotly computed for small figures (700x450,
 * default margins), and every label below matched Plotly's own render.
 */
import { describe, expect, it } from 'vitest';
import {
  calcLogTickValues,
  logHoverText,
  logTickLabels,
  prepLogTicks,
  toLog,
  type LogTickAxis,
} from '../src/layout/ticks';
import { getAutoRange, heatmapBoundArray, logDataExtent, scatterExtremes } from '../src/layout/autorange';
import { setScale, supplyLayoutDefaults } from '../src/layout/defaults';

function logAxis(range: [number, number], length: number, letter: 'x' | 'y' = 'y', extra: Partial<LogTickAxis> = {}): LogTickAxis {
  return {
    range,
    _length: length,
    _letter: letter,
    nticks: 0,
    tickmode: 'auto',
    dtick: 1,
    tick0: 0,
    tickformat: '',
    hoverformat: '',
    exponentformat: 'B',
    showexponent: 'all',
    minexponent: 3,
    separatethousands: false,
    _separators: '.,',
    minorloglabels: 'small digits',
    tickfont: { size: 12 },
    ...extra,
  };
}

const ticks = (ax: LogTickAxis) => {
  prepLogTicks(ax);
  const vals = calcLogTickValues(ax);
  return { dtick: ax.dtick, vals, labels: logTickLabels(ax, vals) };
};
const texts = (ax: LogTickAxis) => ticks(ax).labels.map((l) => l.text);
const L = (v: number) => Math.log(v) / Math.LN10;
/** tick positions come from Plotly's incremental steps; compare to log10 within float noise */
const expectClose = (a: number[], b: number[]) => {
  expect(a.length).toBe(b.length);
  a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 12));
};

describe('log auto ticks (axes.autoTicks log branch)', () => {
  it('uses linear data steps (L) below one decade, labelled in full', () => {
    // y = [2, 5, 8]
    const a = ticks(logAxis([0.25693005999346163, 0.9471899226624629], 270));
    expect(a.dtick).toBe('L1');
    expect(a.labels.map((l) => l.text)).toEqual(['2', '3', '4', '5', '6', '7', '8']);
    expectClose(a.vals, [2, 3, 4, 5, 6, 7, 8].map(L));
    expect(a.labels.every((l) => l.fontSize === 12 && l.dx === 0 && l.dy === 0)).toBe(true);
    // y = [1.1, 1.3]
    const b = ticks(logAxis([0.03607846431612931, 0.11925757314893252], 270));
    expect(b.dtick).toBe('L0.02');
    expect(b.labels.map((l) => l.text)).toEqual(['1.1', '1.12', '1.14', '1.16', '1.18', '1.2', '1.22', '1.24', '1.26', '1.28', '1.3']);
  });

  it('shows every digit (D1) over a decade or two, as small digits', () => {
    // y = [1, 5, 30]
    const a = ticks(logAxis([-0.10819677980430649, 1.5853180345239688], 270));
    expect(a.dtick).toBe('D1');
    expect(a.labels.map((l) => l.text)).toEqual(['8', '9', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '2', '3']);
    expectClose(a.vals.slice(0, 4), [L(0.8), L(0.9), 0, L(2)]);
    // powers of ten at the tick font size, digits at 0.75x
    expect(a.labels.map((l) => l.fontSize)).toEqual([9, 9, 12, 9, 9, 9, 9, 9, 9, 9, 9, 12, 9, 9]);
  });

  it('shows 2 and 5 (D2) over a few decades', () => {
    // y = [1, 10, 100, 1000]
    expect(texts(logAxis([-0.21974522292993628, 3.219745222929936], 270))).toEqual(['1', '2', '5', '10', '2', '5', '100', '2', '5', '1000']);
    // 40-point exponential line up to ~2.8e4: 'B' switches to SI past minexponent
    expect(texts(logAxis([-0.2468772633314797, 4.690668003298114], 270))).toEqual(['1', '2', '5', '10', '2', '5', '100', '2', '5', '1000', '2', '5', '10k', '2']);
  });

  it('steps whole decades when the span is large', () => {
    const a = ticks(logAxis([-0.5859872611464968, 8.585987261146498], 270));
    expect(a.dtick).toBe(2);
    expect(a.labels.map((l) => l.text)).toEqual(['1', '100', '10k', '1M', '100M']);
    const b = ticks(logAxis([-11.464968152866241, 11.464968152866241], 270));
    expect(b.dtick).toBe(3);
    expect(b.vals).toEqual([-9, -6, -3, 0, 3, 6, 9]);
    expect(b.labels.map((l) => l.text)).toEqual(['1n', '1μ', '0.001', '1', '1000', '1M', '1B']);
  });

  it('honours nticks', () => {
    const a = ticks(logAxis([0, 6], 270, 'y', { nticks: 3 }));
    expect(a.dtick).toBe(2);
    expect(a.labels.map((l) => l.text)).toEqual(['1', '100', '10k', '1M']);
  });

  it('labels small values with SI prefixes and goes to powers beyond SI', () => {
    expect(texts(logAxis([-5.292993630573249, -0.7070063694267514], 270))).toEqual([
      '10μ', '2', '5', '100μ', '2', '5', '0.001', '2', '5', '0.01', '2', '5', '0.1',
    ]);
    expect(texts(logAxis([-22.73248407643312, -11.267515923566878], 270, 'y', { exponentformat: 'SI' }))).toEqual([
      '10<sup>−22</sup>', '10<sup>−20</sup>', '10<sup>−18</sup>', '10<sup>−16</sup>', '10f', '1p',
    ]);
  });

  it('runs reversed axes downwards', () => {
    expect(texts(logAxis([3.219745222929936, -0.21974522292993628], 270))).toEqual(['1000', '5', '2', '100', '5', '2', '10', '5', '2', '1']);
    expect(texts(logAxis([3.5648751542644366, -0.564875154264437], 270))).toEqual(['2', '1000', '5', '2', '100', '5', '2', '10', '5', '2', '1', '5']);
    expect(texts(logAxis([0.9471899226624629, 0.25693005999346163], 270))).toEqual(['8', '7', '6', '5', '4', '3', '2']);
  });
});

describe('log tick labels (formatLog)', () => {
  const decades: [number, number] = [-2.5859872611464962, 6.585987261146496];
  const digits: [number, number] = [-0.564875154264437, 3.5648751542644366];
  const fmt = (ef: string, r = decades) => ticks(logAxis(r, 270, 'y', { exponentformat: ef })).labels;

  it('formats powers of ten per exponentformat', () => {
    expect(fmt('B').map((l) => l.text)).toEqual(['0.01', '1', '100', '10k', '1M']);
    expect(fmt('SI').map((l) => l.text)).toEqual(['0.01', '1', '100', '10k', '1M']);
    expect(fmt('e').map((l) => l.text)).toEqual(['0.01', '1', '100', '1e+4', '1e+6']);
    expect(fmt('E').map((l) => l.text)).toEqual(['0.01', '1', '100', '1E+4', '1E+6']);
    expect(fmt('none').map((l) => l.text)).toEqual(['0.01', '1', '100', '10,000', '1,000,000']);
    const power = fmt('power');
    expect(power.map((l) => l.text)).toEqual(['10<sup>−2</sup>', '1', '10<sup>2</sup>', '10<sup>4</sup>', '10<sup>6</sup>']);
    // power labels are drawn 1.25x larger
    expect(power.map((l) => l.fontSize)).toEqual([15, 15, 15, 15, 15]);
  });

  it('keeps small digits between powers for every format', () => {
    expect(fmt('power', digits).map((l) => l.text)).toEqual(['5', '1', '2', '5', '10', '2', '5', '10<sup>2</sup>', '2', '5', '10<sup>3</sup>', '2']);
    expect(fmt('e', digits).map((l) => l.text)).toEqual(['5', '1', '2', '5', '10', '2', '5', '100', '2', '5', '1e+3', '2']);
    expect(fmt('none', digits).map((l) => l.text)).toEqual(['5', '1', '2', '5', '10', '2', '5', '100', '2', '5', '1000', '2']);
  });

  it('applies minexponent to the power labels', () => {
    expect(texts(logAxis([-0.3662420382165605, 5.36624203821656], 270, 'y', { minexponent: 0 }))).toEqual(['1', '10', '100', '1k', '10k', '100k']);
  });

  it('nudges 1/10 labels away from the 9s on D1 axes', () => {
    // x = [1, 2, 30] on a 540px x axis
    const x = ticks(logAxis([-0.09492472013088739, 1.5720459748505498], 540, 'x')).labels;
    expect(x.map((l) => l.text)).toEqual(['9', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '2', '3']);
    expect(x[1]).toEqual({ text: '1', fontSize: 12, dx: 3, dy: 6 });
    expect(x[10]).toEqual({ text: '10', fontSize: 12, dx: 3, dy: 6 });
    expect(x[2]).toEqual({ text: '2', fontSize: 9, dx: 0, dy: 0 });
    // reversed: shifted the other way
    const xr = ticks(logAxis([1.5720459748505498, -0.09492472013088739], 540, 'x')).labels;
    expect(xr.find((l) => l.text === '10')).toEqual({ text: '10', fontSize: 12, dx: -3, dy: 6 });
  });

  it('supports minorloglabels complete and none', () => {
    const r: [number, number] = [-0.10819677980430649, 1.5853180345239688];
    const complete = ticks(logAxis(r, 270, 'y', { minorloglabels: 'complete' })).labels;
    expect(complete.map((l) => l.text)).toEqual(['0.8', '0.9', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '20', '30']);
    // y axis D1: digits lifted by fontSize/6, 0/1 labels moved left by fontSize/4
    expect(complete[0]).toEqual({ text: '0.8', fontSize: 9, dx: -2.25, dy: -1.5 });
    expect(complete[2]).toEqual({ text: '1', fontSize: 12, dx: -3, dy: -2 });
    expect(complete[3]).toEqual({ text: '2', fontSize: 9, dx: 0, dy: -1.5 });
    const none = texts(logAxis([-0.18144518744761856, 2.6585664421672806], 270, 'y', { minorloglabels: 'none' }));
    expect(none).toEqual(['1', '', '', '10', '', '', '100', '']);
  });

  it('formats every tick with tickformat', () => {
    const a = ticks(logAxis([-0.18144518744761856, 2.6585664421672806], 270, 'y', { tickformat: '.1e' })).labels;
    expect(a.map((l) => l.text)).toEqual(['1.0e+0', '2.0e+0', '5.0e+0', '1.0e+1', '2.0e+1', '5.0e+1', '1.0e+2', '2.0e+2']);
    expect(a.every((l) => l.fontSize === 12)).toBe(true);
  });

  it('ignores showexponent on whole-decade labels', () => {
    expect(texts(logAxis([3, 9], 270, 'y', { exponentformat: 'e', showexponent: 'last' }))).toEqual(['1e+3', '1e+4', '1e+5', '1e+6', '1e+7', '1e+8', '1e+9']);
  });
});

describe('log hover labels (axes.hoverLabelText)', () => {
  const hover = (range: [number, number], c: number, extra: Partial<LogTickAxis> = {}, hoverformat?: string) => {
    const ax = logAxis(range, 270, 'y', extra);
    prepLogTicks(ax);
    return logHoverText(ax, c, hoverformat);
  };
  const decades: [number, number] = [-2.5859872611464962, 6.585987261146496];

  it('formats the data value with hover precision', () => {
    expect(hover([-0.21974522292993628, 3.219745222929936], 100)).toBe('100');
    expect(hover([0.25693005999346163, 0.9471899226624629], 5)).toBe('5');
    expect(hover([-5.292993630573249, -0.7070063694267514], 1e-5)).toBe('10μ');
    expect(hover([0.9, 7.1], 1e7)).toBe('10M');
    // numSeparate adds the thousands separator whenever there is a decimal part
    expect(hover(decades, 1234.5678)).toBe('1,234.568');
  });

  it('follows exponentformat, with × for powers', () => {
    expect(hover(decades, 1e6, { exponentformat: 'power' })).toBe('1×10<sup>6</sup>');
    expect(hover(decades, 1e6, { exponentformat: 'e' })).toBe('1e+6');
    expect(hover(decades, 1e6, { exponentformat: 'E' })).toBe('1E+6');
    expect(hover(decades, 1e6, { exponentformat: 'SI' })).toBe('1M');
    expect(hover(decades, 1e6, { exponentformat: 'none' })).toBe('1,000,000');
    expect(hover([-6.3, -1.7], 1e-6, { exponentformat: 'e' })).toBe('1e−6');
    expect(hover([-22.7, -11.3], 1e-22, { exponentformat: 'SI' })).toBe('1×10<sup>−22</sup>');
  });

  it('uses hoverformat (axis or trace override)', () => {
    expect(hover([-0.18, 2.66], 5, { hoverformat: '.3f' })).toBe('5.000');
    expect(hover([-0.18, 2.66], 5, {}, '.1f')).toBe('5.0');
  });

  it('labels values that cannot sit on the axis', () => {
    expect(hover([0.4, 1.55], -5)).toBe('−5');
    expect(hover([0.4, 1.55], 0)).toBe('0');
  });
});

describe('log autorange (findExtremes on a log axis)', () => {
  it('skips zeros and negatives, in log10 units', () => {
    expect(logDataExtent([0, -5, 3, 30, 300])).toEqual({ min: toLog(3), max: toLog(300) });
    // no positive values: no extremes at all
    const none = logDataExtent([0, -1, NaN]);
    expect(Number.isNaN(none.min) && Number.isNaN(none.max)).toBe(true);
    // chunked scans merge with min/max
    const a = logDataExtent([5, 0.5, 100, 2], 0, 2);
    const b = logDataExtent([5, 0.5, 100, 2], 2);
    expect([Math.min(a.min, b.min), Math.max(a.max, b.max)]).toEqual([toLog(0.5), toLog(100)]);
  });

  it('matches Plotly ranges for lines+markers with zeros and negatives present', () => {
    // y = [0, -5, 3, 30, 300], 5 points → ppad 3.75 + 5% on a 270px axis
    const e = logDataExtent([0, -5, 3, 30, 300]);
    const ex = scatterExtremes({ xmin: 0, xmax: 0, ymin: e.min, ymax: e.max }, { markers: true, markerSize: 6, count: 5 });
    const r = getAutoRange([ex.y.min], [ex.y.max], { length: 270, type: 'log' })!;
    expect(r[0]).toBeCloseTo(0.3306244394330382, 12);
    expect(r[1]).toBeCloseTo(2.6236180700062866, 12);
  });

  it('matches Plotly on a log-log scatter', () => {
    const x = logDataExtent([3, 40, 700]);
    const y = logDataExtent([2e-3, 4, 9e5]);
    const ex = scatterExtremes({ xmin: x.min, xmax: x.max, ymin: y.min, ymax: y.max }, { markers: true, markerSize: 6, count: 3 });
    const rx = getAutoRange([ex.x.min], [ex.x.max], { length: 540, type: 'log' })!;
    const ry = getAutoRange([ex.y.min], [ex.y.max], { length: 270, type: 'log' })!;
    expect(rx[0]).toBeCloseTo(0.32494719798442995, 12);
    expect(rx[1]).toBeCloseTo(2.997272096749489, 12);
    expect(ry[0]).toBeCloseTo(-3.332804041969244, 12);
    expect(ry[1]).toBeCloseTo(6.58807654707255, 12);
  });

  it('ignores rangemode on log axes (only coerced for linear)', () => {
    const mins = [{ val: 1, pad: 0, extrapad: false }];
    const maxs = [{ val: 3, pad: 0, extrapad: false }];
    expect(getAutoRange(mins, maxs, { length: 300, rangemode: 'tozero', type: 'log' })).toEqual([1, 3]);
    expect(getAutoRange(mins, maxs, { length: 300, rangemode: 'tozero', type: 'linear' })).toEqual([0, 3]);
    expect(getAutoRange(mins, maxs, { length: 300, rangemode: 'tozero' })).toEqual([0, 3]);
  });

  it('puts heatmap cell edges at geometric midpoints', () => {
    // x = [1, 10, 100], 3 columns: autorange [-0.5, 2.5]
    const e = heatmapBoundArray('log', [1, 10, 100], undefined, undefined, 3);
    expect(e.map(toLog).map((v) => +v.toFixed(12))).toEqual([-0.5, 0.5, 1.5, 2.5]);
    // x = [1, 4] for 4 columns: extended multiplicatively
    const ext = heatmapBoundArray('log', [1, 4], undefined, undefined, 4);
    expect(toLog(ext[0])).toBeCloseTo(-0.30102999566398114, 12);
    expect(toLog(ext[ext.length - 1])).toBeCloseTo(2.107209969647868, 12);
    // a single centre uses x0/dx-style spacing around it: [2.5, 3.5]
    expect(heatmapBoundArray('log', [3], undefined, undefined, 1)).toEqual([2.5, 3.5]);
  });
});

describe('log axis converters (set_convert.js)', () => {
  const fl = supplyLayoutDefaults({ yaxis: { range: [0, 3], rangemode: 'tozero', minorloglabels: 'complete' } }, { width: 700, height: 450 }, null, {
    x: 'linear',
    y: 'log',
  });
  const ya = fl.yaxis;

  it('keeps the range in log10 units and only normal rangemode', () => {
    expect(ya.type).toBe('log');
    expect(ya.range).toEqual([0, 3]);
    expect(ya.autorange).toBe(false);
    expect(ya.rangemode).toBe('normal');
    expect(ya.minorloglabels).toBe('complete');
    expect(fl.xaxis.minorloglabels).toBeUndefined();
  });

  it('converts between data, log and pixels', () => {
    expect(ya.d2l(100)).toBe(2);
    expect(ya.d2l('1e3')).toBeCloseTo(3, 15);
    expect(Number.isNaN(ya.d2l(0))).toBe(true);
    // clip: LOG_CLIP (10) axis lengths below the range
    expect(ya.d2l(0, true)).toBe(0.5 * (0 + 3 - 2 * 10 * 3));
    expect(ya.c2l(1000)).toBe(toLog(1000));
    expect(ya.l2c(2)).toBe(100);
    expect(ya.l2d(2)).toBe(100);
    expect(ya.d2c('50')).toBe(50);
    expect(ya.r2l(2)).toBe(2);
    expect(ya.l2r(2)).toBe(2);
    setScale(ya, fl._size);
    expect(ya.c2p(1)).toBe(ya._length);
    expect(ya.c2p(1000)).toBe(0);
    expect(ya.d2p(10)).toBe(ya.l2p(1));
    expect(ya.p2c(ya.l2p(2))).toBeCloseTo(100, 10);
    expect(ya.p2d(0)).toBeCloseTo(1000, 10);
  });

  it('works directly with the log tick functions', () => {
    prepLogTicks(ya);
    expect(ya.dtick).toBe('D2');
    const labels = logTickLabels(ya, calcLogTickValues(ya));
    // minorloglabels 'complete': full numbers at 0.75x between the powers
    expect(labels.map((l) => l.text)).toEqual(['1', '2', '5', '10', '20', '50', '100', '200', '500', '1000']);
    expect(labels.map((l) => l.fontSize)).toEqual([12, 9, 9, 12, 9, 9, 12, 9, 9, 12]);
  });
});

import { describe, expect, it } from 'vitest';
import { calcTickValues, increment, numFormat, prepTicks, tickText, type TickAxis } from '../src/layout/ticks';

function axis(range: [number, number], length: number, letter: 'x' | 'y' = 'x', extra: Partial<TickAxis> = {}): TickAxis {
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
    ...extra,
  };
}

const labels = (ax: TickAxis) => {
  prepTicks(ax);
  const vals = calcTickValues(ax);
  return vals.map((v, i) => tickText(ax, v, i, vals.length));
};

describe('auto ticks (plotly.js 4.3.1 behaviour)', () => {
  it('picks 2/5/10 steps from the axis pixel length', () => {
    // values observed in Plotly's own render of the bench figure
    expect(labels(axis([-6.0258, 6.0258], 740))).toEqual(['−6', '−4', '−2', '0', '2', '4', '6']);
    expect(labels(axis([-7.9, 6.7], 300, 'y'))).toEqual(['−6', '−4', '−2', '0', '2', '4', '6']);
  });

  it('uses SI suffixes with exponentformat B', () => {
    expect(labels(axis([0, 2e6], 640))).toEqual(['0', '0.5M', '1M', '1.5M', '2M']);
    expect(labels(axis([0, 3e9], 640))).toEqual(['0', '0.5B', '1B', '1.5B', '2B', '2.5B', '3B']);
  });

  it('shows the exponent only where showexponent asks', () => {
    expect(labels(axis([0, 2e6], 640, 'x', { exponentformat: 'e', showexponent: 'last' }))).toEqual(['0', '0.5', '1', '1.5', '2e+6']);
  });

  it('keeps ticks just inside the range edges (expandRange epsilon 1e-4)', () => {
    expect(labels(axis([0.0005, 10], 600))).toEqual(['0', '2', '4', '6', '8', '10']);
  });

  it('does not accumulate float error', () => {
    expect(increment(0.1, 0.2)).toBe(0.3);
    expect(labels(axis([0, 1], 640))).toEqual(['0', '0.2', '0.4', '0.6', '0.8', '1']);
  });

  it('adds thousands separators only past 4 digits', () => {
    expect(labels(axis([0, 25000], 640, 'x', { minexponent: 6 }))).toEqual(['0', '5000', '10,000', '15,000', '20,000', '25,000']);
  });

  it('formats hover values with extra precision', () => {
    const ax = axis([0, 10], 640);
    prepTicks(ax);
    expect(numFormat(3.14159265, ax, true)).toBe('3.141593');
    expect(numFormat(-0.5, ax, true)).toBe('−0.5');
  });

  it('honours d3 tickformat', () => {
    expect(labels(axis([0, 1], 640, 'x', { tickformat: '.0%' }))).toEqual(['0%', '20%', '40%', '60%', '80%', '100%']);
  });
});

import { describe, expect, it } from 'vitest';
import { axisType } from '../src/layout/axistype';
import { checkFigure } from '../src/api/capabilities';
import { buildLod } from '../src/engine/lod';
import { themeSetting, THEMES } from '../src/layout/theme';
import { supplyLayoutDefaults } from '../src/layout/defaults';

const notEnv = (r: string[]) => r.filter((s) => !s.startsWith('environment'));

describe('axis type resolution (Plotly autotype)', () => {
  it('detects dates, numbers and categories', () => {
    expect(axisType('x', [{ x: ['2026-01-01', '2026-01-02'], y: [1, 2] }], {})).toBe('date');
    expect(axisType('x', [{ x: [1, 2, 3], y: [1, 2] }], {})).toBe('linear');
    expect(axisType('x', [{ x: new Float64Array(3), y: [1] }], {})).toBe('linear');
    expect(axisType('x', [{ x: ['a', 'b', 'c'], y: [1, 2, 3] }], {})).toBe('category');
    expect(axisType('x', [{ x0: '2026-01-01', dx: 864e5, y: [1, 2] }], {})).toBe('date');
  });

  it('honours an explicit type', () => {
    expect(axisType('x', [{ x: [1, 2] }], { xaxis: { type: 'date' } })).toBe('date');
    expect(axisType('y', [{ y: [1, 2] }], { yaxis: { type: 'log' } })).toBe('other');
  });

  it('accelerates date, log and category axes; category heatmaps still go to Plotly', () => {
    expect(notEnv(checkFigure([{ type: 'scattergl', x: ['2026-01-01', '2026-01-02'], y: [1, 2] }], { xaxis: { range: ['2026-01-01', '2026-02-01'] } }).reasons)).toEqual([]);
    expect(notEnv(checkFigure([{ type: 'scattergl', x: ['a', 'b'], y: [1, 2] }], {}).reasons)).toEqual([]);
    expect(notEnv(checkFigure([{ type: 'scattergl', x: [1, 10], y: [1, 2] }], { xaxis: { type: 'log' } }).reasons)).toEqual([]);
    expect(notEnv(checkFigure([{ type: 'heatmap', z: [[1, 2]], x: ['a', 'b'] }], {}).reasons)).toEqual(['layout.xaxis.type (category heatmap)']);
    expect(notEnv(checkFigure([{ type: 'scattergl', x: ['a', 'b'], y: [1, 2] }, { type: 'scattergl', y: [3, 4] }], { showlegend: false }).reasons)).toEqual([
      'data[].x (implicit on category axis)',
    ]);
  });
});

describe('date axis defaults', () => {
  it('parses date-string ranges to ms and writes r-values back as strings', () => {
    const fl = supplyLayoutDefaults({ xaxis: { range: ['2026-01-01', '2026-01-02'] } }, { width: 700, height: 450 }, null, { x: 'date', y: 'linear' });
    expect(fl.xaxis.type).toBe('date');
    expect(fl.xaxis.range[1] - fl.xaxis.range[0]).toBe(864e5);
    expect(fl.xaxis.autorange).toBe(false);
    expect(fl.xaxis.l2r(fl.xaxis.range[0])).toBe('2026-01-01');
  });
});

describe('LOD counts', () => {
  it('accounts for every finite point at each level', () => {
    const n = 50_000;
    const x = new Float64Array(n).map((_, i) => Math.sin(i) * 10);
    const y = new Float64Array(n).map((_, i) => Math.cos(i * 1.3) * 5);
    const gen = buildLod({ x, y, n, xmin: -10, xmax: 10, ymin: -5, ymax: 5 }, 5000);
    let r = gen.next();
    while (!r.done) r = gen.next();
    for (const level of r.value) {
      expect(level.counts.length).toBe(level.indices.length);
      expect(level.counts.reduce((a, b) => a + b, 0)).toBe(n);
    }
  });
});

describe('themes (opt-in)', () => {
  it('stays off unless asked for', () => {
    expect(themeSetting(undefined)).toBeUndefined();
    expect(themeSetting({})).toBeUndefined();
    expect(themeSetting({ ui: 'modern' })).toBe('auto');
    expect(themeSetting({ theme: 'dark' })).toBe('dark');
  });

  it('fills only attributes the figure leaves unset', () => {
    const fl = supplyLayoutDefaults({ plot_bgcolor: '#123456' }, { width: 700, height: 450 }, THEMES.dark);
    expect(fl.paper_bgcolor).toBe(THEMES.dark.paper);
    expect(fl.plot_bgcolor).toBe('#123456');
    expect(fl.colorway[0]).toBe(THEMES.dark.colorway![0]);
  });
});

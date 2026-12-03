import { describe, expect, it } from 'vitest';
import { checkFigure, numericArray } from '../src/api/capabilities';

describe('capability manifest', () => {
  it('accelerates a plain scattergl figure', () => {
    const r = checkFigure([{ type: 'scattergl', mode: 'markers', x: new Float64Array(3), y: [1, 2, 3], marker: { size: 4, color: 'red' } }], {
      title: { text: 'x' },
      xaxis: { range: [0, 1], title: { text: 'x' } },
    });
    // the environment check fails under node (no OffscreenCanvas); everything else must pass
    expect(r.reasons.filter((s) => !s.startsWith('environment'))).toEqual([]);
  });

  it('names each unsupported attribute', () => {
    // numeric marker.color arrays are accelerated (colour scales); per-point CSS colours are not yet
    const r = checkFigure([{ type: 'bar', x: [1], y: [1] }, { x: [1], y: [1], marker: { color: ['red', 'blue'] }, line: { dash: 'dot' } }], {
      xaxis: { type: 'multicategory', rangebreaks: [] },
      annotations: [],
    });
    expect(r.reasons).toEqual(
      expect.arrayContaining([
        'data[0].type',
        'data[1].marker.color',
        'data[1].line.dash',
        'layout.xaxis.type',
        'layout.xaxis.rangebreaks',
        'layout.annotations',
      ]),
    );
  });

  it('accelerates the legend; unported legend features fall back', () => {
    const traces = [
      { type: 'scattergl', y: [1, 2], name: 'a', legendgroup: 'g', legendrank: 2 },
      { type: 'scattergl', y: [2, 1], name: 'b', visible: 'legendonly' },
      { type: 'heatmap', z: [[1, 2]], showlegend: true },
    ];
    const ok = checkFigure(traces, { legend: { orientation: 'h', x: 0, y: -0.2, title: { text: 'Lots', side: 'top' }, itemclick: 'toggleothers', traceorder: 'grouped+reversed' } });
    expect(ok.reasons.filter((s) => !s.startsWith('environment'))).toEqual([]);
    const bad = checkFigure([{ y: [1], legendgrouptitle: { text: 'G' } }, { y: [2], legend: 'legend2' }], { legend2: {}, legend: { traceorder: 'sideways' } });
    expect(bad.reasons).toEqual(expect.arrayContaining(['data[0].legendgrouptitle', 'data[1].legend', 'layout.legend2', 'layout.legend.traceorder']));
  });

  it('routes date strings and categories away from linear axes', () => {
    expect(numericArray(['2026-12-02', '2026-12-03'])).toBe(false);
    expect(numericArray(['a', 'b'])).toBe(false);
    expect(numericArray(['1,000', '$2', null, 3])).toBe(true);
  });
});

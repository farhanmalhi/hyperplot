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
    const r = checkFigure([{ type: 'bar', x: [1], y: [1] }, { x: [1], y: [1], marker: { color: [1, 2] }, line: { dash: 'dot' } }], {
      xaxis: { type: 'log', rangebreaks: [] },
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
        'layout.showlegend (legend)',
      ]),
    );
  });

  it('routes date strings and categories away from linear axes', () => {
    expect(numericArray(['2026-12-02', '2026-12-03'])).toBe(false);
    expect(numericArray(['a', 'b'])).toBe(false);
    expect(numericArray(['1,000', '$2', null, 3])).toBe(true);
  });
});

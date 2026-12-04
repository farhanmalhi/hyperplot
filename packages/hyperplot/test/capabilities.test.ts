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

describe('capability manifest: subplots (config.hyperplot.experimentalSubplots)', () => {
  const noEnv = (r: { reasons: string[] }) => r.reasons.filter((x) => !x.startsWith('environment'));
  const grid = { grid: { rows: 2, columns: 2, pattern: 'independent' } };
  const four = [
    { type: 'scattergl', y: [1, 2] },
    { type: 'scattergl', y: [1, 2], xaxis: 'x2', yaxis: 'y2' },
    { type: 'scattergl', y: [1, 2], xaxis: 'x3', yaxis: 'y3' },
    { type: 'heatmap', z: [[1, 2], [2, 1]], xaxis: 'x4', yaxis: 'y4' },
  ];

  it('without the flag every multi-axis figure falls back', () => {
    const r = checkFigure(four, { ...grid, xaxis2: {}, yaxis2: {} });
    expect(noEnv(r)).toEqual(
      expect.arrayContaining(['data[1].xaxis', 'data[1].yaxis', 'data[3].xaxis', 'layout.grid', 'layout.xaxis2', 'layout.yaxis2']),
    );
    expect(noEnv(checkFigure([{ y: [1], xaxis: 'x2' }], {}))).toEqual(['data[0].xaxis']);
    expect(noEnv(checkFigure([{ y: [1] }], { xaxis: { domain: [0, 0.5] } }))).toEqual(['layout.xaxis.domain']);
  });

  it('with the flag a grid of subplots passes', () => {
    expect(noEnv(checkFigure(four, { ...grid, xaxis3: { title: { text: 'x' } }, yaxis2: { matches: 'y' } }, undefined, { subplots: true }))).toEqual([]);
    // 'x1' is cleaned to 'x' (cleanData); overlaying axes need tickmode sync, which is not drawn yet
    expect(noEnv(checkFigure([{ y: [1], xaxis: 'x1' }], {}, undefined, { subplots: true }))).toEqual([]);
  });

  it('with the flag, attributes of the layout port that are not drawn yet still fall back', () => {
    const traces = [{ type: 'scattergl', y: [1, 2] }, { type: 'scattergl', y: [1, 2], yaxis: 'y2' }];
    // an overlaying axis defaults to tickmode sync
    const dual = noEnv(checkFigure(traces, { yaxis2: { overlaying: 'y', side: 'right' } }, undefined, { subplots: true }));
    expect(dual).toEqual(['layout.yaxis2.tickmode: sync']);
    expect(noEnv(checkFigure(traces, { yaxis2: { overlaying: 'y', side: 'right', tickmode: 'auto' } }, undefined, { subplots: true }))).toEqual([]);
    // partial ranges (also on a single subplot), position / shift / automargin, multicategory
    expect(noEnv(checkFigure([{ y: [1, 2] }], { yaxis: { range: [null, 5] } }, undefined, { subplots: true })).join()).toContain('layout.yaxis.range: partial');
    expect(noEnv(checkFigure([{ y: [1, 2] }], { yaxis: { range: [null, 5] } })).join()).toContain('layout.yaxis.range: partial');
    expect(noEnv(checkFigure(traces, { yaxis2: { position: 0.9, anchor: 'free' } }, undefined, { subplots: true }))).toEqual(['layout.yaxis2.position']);
    expect(noEnv(checkFigure([{ y: [1], x: [['a', 'b'], ['c', 'd']] }], {}))).toEqual(expect.arrayContaining(['layout.xaxis.type: multicategory']));
  });

  it('with the flag, insets over SVG-drawn traces fall back; over scattergl traces they pass', () => {
    const inset = { xaxis2: { domain: [0.6, 0.95], anchor: 'y2' }, yaxis2: { domain: [0.6, 0.95], anchor: 'x2' } };
    const gl = [{ type: 'scattergl', y: [1, 2] }, { type: 'scattergl', y: [1, 2], xaxis: 'x2', yaxis: 'y2' }];
    expect(noEnv(checkFigure(gl, inset, undefined, { subplots: true }))).toEqual([]);
    const svg = [{ type: 'scatter', y: [1, 2] }, gl[1]];
    expect(noEnv(checkFigure(svg, inset, undefined, { subplots: true })).join()).toContain('inset subplot x2y2 over xy');
  });

  it('keeps the heatmap and category restrictions per axis', () => {
    const hm = { type: 'heatmap', z: [[1, 2], [2, 1]] };
    expect(noEnv(checkFigure([hm], { xaxis: { type: 'log' } }))).toContain('layout.xaxis.type (log heatmap)');
    expect(noEnv(checkFigure([{ type: 'scattergl', x: ['a', 'b'], y: [1, 2] }, { type: 'scattergl', y: [1, 2], xaxis: 'x2', yaxis: 'y2' }], { grid: { rows: 1, columns: 2, pattern: 'independent' } }, undefined, { subplots: true }))).toEqual([]);
    expect(noEnv(checkFigure([{ type: 'scattergl', x0: 'a', y: [1, 2] }], { xaxis: { type: 'category' } }))).toContain('data[].x (implicit on category axis)');
  });
});


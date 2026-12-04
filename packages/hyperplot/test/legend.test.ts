/**
 * Legend port (src/overlay/legend.ts). Expected values come from plotly.js
 * 4.3.1 renders in Chrome (Plotly.newPlot at 700x450, default margins): its
 * fullLayout.legend, _size, the legend DOM, and the text widths Chrome measured,
 * which the fake `measure` below feeds back so the geometry must match
 * Plotly's to the last float. Click expectations were recorded by clicking the
 * legend of a real Plotly plot. Each block names the Plotly function the
 * numbers come from.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DEFAULT_FONT, supplyLayoutDefaults, supplyTraceDefaults, usesMarkerScale } from '../src/layout/defaults';
import { DEFAULT_SCALE, SCALES, supplyColorscaleDefaults } from '../src/layout/colorscale';
import { colorbarDefaults, colorbarPushAt, type MarginPush, type PlotSize, type ReservedMargin } from '../src/overlay/colorbar';
import {
  computeLegendLayout,
  getLegendData,
  handleItemClick,
  handleTitleClick,
  legendAutoMargin,
  legendItemClick,
  legendItemStyle,
  legendScrollTo,
  legendScrollOffsets,
  legendsAutoMargin,
  legendStackOrder,
  legendTextStyle,
  legendTraceFromFull,
  legendWheelScroll,
  makePointPath,
  supplyLegendDefaults,
  supplyLegendsDefaults,
  symbolNumber,
  textLineCount,
  visibilityChangesNothing,
  type FullLegend,
  type LegendClickTrace,
  type LegendGroupTitleTarget,
  type LegendLayout,
  type LegendMeasure,
  type LegendTrace,
} from '../src/overlay/legend';

type Obj = Record<string, any>;

const COLORWAY = ['#1f77b4', '#ff7f0e', '#2ca02c', '#d62728', '#9467bd', '#8c564b', '#e377c2', '#7f7f7f', '#bcbd22', '#17becf'];
const FIG = { width: 700, height: 450, margin: { l: 80, r: 80, t: 100, b: 80 } };

/** A scatter trace as Plotly's fullData has it (defaults of scatter/defaults.js + plots.supplyTraceDefaults). */
function scatter(i: number, input: Obj = {}): LegendTrace {
  const c = COLORWAY[i % COLORWAY.length];
  const visible = input.visible ?? true;
  const t: LegendTrace = {
    index: i,
    type: input.type ?? 'scatter',
    uid: 'u' + i,
    name: input.name ?? `trace ${i}`,
    visible,
    opacity: input.opacity ?? 1,
    mode: input.mode ?? 'lines+markers',
    fill: input.fill ?? 'none',
    fillcolor: input.fillcolor,
    line: { color: c, width: 2, dash: 'solid', ...input.line },
    marker: { color: c, size: 6, opacity: 1, symbol: 'circle', line: { color: '#444', width: 0, dash: 'solid' }, ...input.marker },
    _input: input,
  };
  if (visible) {
    t.showlegend = input.showlegend ?? true;
    t.legendgroup = input.legendgroup ?? '';
    t.legendrank = input.legendrank ?? 1000;
  }
  return t;
}
const heatmap = (i: number, input: Obj = {}): LegendTrace => ({
  index: i,
  type: 'heatmap',
  uid: input.uid ?? 'h' + i,
  name: input.name ?? `trace ${i}`,
  visible: input.visible ?? true,
  showlegend: input.showlegend ?? false,
  legendgroup: '',
  legendrank: 1000,
  opacity: 1,
  colorscale: input.colorscale ?? DEFAULT_SCALE,
  reversescale: !!input.reversescale,
  _input: input,
});
const many = (n: number, f: (i: number) => Obj = () => ({})) => Array.from({ length: n }, (_, i) => scatter(i, f(i)));

function defaults(traces: LegendTrace[], layoutIn: Obj = {}) {
  return supplyLegendDefaults({ layoutIn, traces, font: DEFAULT_FONT, paper_bgcolor: '#fff' });
}
/** Chrome's text widths for this figure, as Plotly measured them. */
function measureFrom(widths: Record<string, number>): LegendMeasure {
  return (text) => {
    if (!(text in widths)) throw new Error('unmeasured text ' + text);
    return widths[text];
  };
}
const W_TRACE = 42.09375; // "trace 0".."trace 9" in 12px Open Sans fallback
const traceWidths = (n: number, w: Record<string, number> = {}) => {
  for (let i = 0; i < n; i++) w[`trace ${i}`] = i < 10 ? W_TRACE : 49.734375;
  return w;
};

function plot(traces: LegendTrace[], layoutIn: Obj, widths: Record<string, number>, fig: Obj = FIG) {
  const { showlegend, legend } = defaults(traces, layoutIn);
  const res = legendAutoMargin(fig as typeof FIG, legend, traces, measureFrom(widths));
  return { showlegend, legend: legend!, ...res, layout: res.layout as LegendLayout };
}
const transforms = (l: LegendLayout) => l.items.map((it) => it.transform);
const sizeOf = (s: { l: number; r: number; t: number; b: number; w: number; h: number }) => [s.l, s.r, s.t, s.b, s.w, s.h];

// ------------------------------------------------------------------ defaults

describe('supplyLegendDefaults (legend/defaults.js)', () => {
  it('shows the legend for two or more legend traces, counting showlegend:true inputs twice', () => {
    expect(defaults([scatter(0), scatter(1)]).showlegend).toBe(true);
    expect(defaults([scatter(0)]).showlegend).toBe(false);
    expect(defaults([scatter(0, { showlegend: true })]).showlegend).toBe(true);
    // heatmaps (showlegend dflt false) do not count...
    expect(defaults([scatter(0), heatmap(1)]).showlegend).toBe(false);
    // ...unless their input says so
    expect(defaults([scatter(0), heatmap(1, { showlegend: true })]).showlegend).toBe(true);
    // hidden traces are skipped, legendonly ones count
    expect(defaults([scatter(0), scatter(1, { visible: false })]).showlegend).toBe(false);
    expect(defaults([scatter(0), scatter(1, { visible: 'legendonly' })]).showlegend).toBe(true);
    // at least one trace must really be in the legend
    expect(defaults([scatter(0, { showlegend: false }), scatter(1, { showlegend: false })]).showlegend).toBe(false);
    expect(defaults([scatter(0), scatter(1)], { showlegend: false })).toEqual({ showlegend: false, legend: null });
    expect(defaults([scatter(0)], { showlegend: true }).showlegend).toBe(true);
    expect(defaults([scatter(0), scatter(1)], { legend: { visible: false } })).toEqual({ showlegend: false, legend: null });
  });

  it('fills a vertical paper legend like Plotly', () => {
    const { legend } = defaults([scatter(0), scatter(1)]);
    expect(legend).toEqual({
      _id: 'legend',
      visible: true,
      bgcolor: '#fff',
      bordercolor: '#444',
      borderwidth: 0,
      font: { ...DEFAULT_FONT, weight: 'normal', style: 'normal', variant: 'normal', lineposition: 'none', textcase: 'normal', shadow: 'none' },
      grouptitlefont: { ...DEFAULT_FONT, size: 13, weight: 'normal', style: 'normal', variant: 'normal', lineposition: 'none', textcase: 'normal', shadow: 'none' },
      uirevision: undefined,
      orientation: 'v',
      xref: 'paper',
      yref: 'paper',
      x: 1.02,
      y: 1,
      xanchor: 'left',
      yanchor: 'auto',
      traceorder: 'normal',
      entrywidth: undefined,
      entrywidthmode: 'pixels',
      indentation: 0,
      itemsizing: 'trace',
      itemwidth: 30,
      itemheight: 6,
      itemclick: 'toggle',
      itemdoubleclick: 'toggleothers',
      groupclick: 'togglegroup',
      groupdoubleclick: 'togglegroup',
      maxheight: undefined,
      valign: 'middle',
      title: { text: '' },
    } satisfies FullLegend);
  });

  it('positions horizontal and container legends', () => {
    const two = [scatter(0), scatter(1)];
    const pos = (l: Obj) => {
      const lg = defaults(two, l).legend!;
      return [lg.x, lg.y, lg.xanchor, lg.yanchor];
    };
    expect(pos({ legend: { orientation: 'h' } })).toEqual([0, -0.1, 'left', 'top']);
    expect(pos({ legend: { orientation: 'h' }, xaxis: { rangeslider: { visible: true } } })).toEqual([0, 1.1, 'left', 'bottom']);
    expect(pos({ legend: { orientation: 'h', yref: 'container' } })).toEqual([0, 0, 'left', 'bottom']);
    expect(pos({ legend: { orientation: 'h', yref: 'container' }, xaxis: { rangeslider: { visible: true } } })).toEqual([0, 1, 'left', 'top']);
    expect(pos({ legend: { xref: 'container' } })).toEqual([1, 1, 'right', 'auto']);
    // container refs clamp to [0, 1], paper to [-2, 3]
    expect(pos({ legend: { xref: 'container', x: 1.5 } })[0]).toBe(1);
    expect(pos({ legend: { x: 2.5, y: -1.5 } }).slice(0, 2)).toEqual([2.5, -1.5]);
    // plot_api/helpers.js cleanLayout: old-style positions beyond -2..3
    expect(pos({ legend: { x: 10, y: -10 } })).toEqual([1.02, -0.02, 'left', 'top']);
    expect(pos({ legend: { x: -10, y: 10 } })).toEqual([-0.02, 1.02, 'right', 'bottom']);
  });

  it('picks traceorder from fills and legend groups; tracegroupgap only when grouped', () => {
    expect(defaults([scatter(0), scatter(1, { legendgroup: 'a' })]).legend).toMatchObject({ traceorder: 'grouped', tracegroupgap: 10 });
    expect(defaults([scatter(0), scatter(1, { fill: 'tonexty' })]).legend!.traceorder).toBe('reversed');
    expect(defaults([scatter(0, { legendgroup: 'a' }), scatter(1, { fill: 'tonexty' })]).legend!.traceorder).toBe('grouped+reversed');
    expect(defaults([scatter(0, { fill: 'tonexty' }), scatter(1, { legendgroup: 'a' })]).legend!.traceorder).toBe('reversed+grouped');
    expect(defaults([scatter(0), scatter(1)], { legend: { traceorder: 'reversed+bogus' } }).legend!.traceorder).toBe('reversed');
    expect('tracegroupgap' in defaults([scatter(0), scatter(1)]).legend!).toBe(false);
  });

  it('coerces the title, fonts and enumerated attributes', () => {
    const v = defaults([scatter(0), scatter(1)], { legend: { title: { text: 'T' } } }).legend!;
    expect(v.title).toEqual({ text: 'T', side: 'top', font: { ...v.font, size: 14 } });
    expect([v.titleclick, v.titledoubleclick]).toEqual([false, false]);
    expect(defaults([scatter(0), scatter(1)], { legend: { orientation: 'h', title: { text: 'T' } } }).legend!.title.side).toBe('left');

    const l = defaults([scatter(0), scatter(1)], {
      paper_bgcolor: '#000',
      legend: {
        font: { size: 16, weight: 'bold', style: 'oblique', family: '' },
        itemwidth: 10,
        orientation: 'x',
        maxheight: -1,
        borderwidth: 2,
        bgcolor: 'nope',
        groupclick: 'toggleitem',
        indentation: -20,
      },
    }).legend!;
    expect(l.font).toMatchObject({ size: 16, weight: 'bold', style: 'normal', family: DEFAULT_FONT.family });
    expect(l.grouptitlefont.size).toBe(13);
    expect([l.itemwidth, l.orientation, l.maxheight, l.borderwidth, l.bgcolor, l.groupdoubleclick, l.indentation]).toEqual([30, 'v', undefined, 2, '#fff', 'toggleitem', 0]);
  });

  it('builds the inline font style as Drawing.font + convertToTspans do', () => {
    const { legend } = defaults([scatter(0), scatter(1)]);
    expect(legendTextStyle(legend!.font)).toBe(
      'font-family: "Open Sans", verdana, arial, sans-serif; font-size: 12px; fill: rgb(68, 68, 68); fill-opacity: 1; font-weight: normal; font-style: normal; font-variant: normal; white-space: pre;',
    );
    const f = defaults([scatter(0), scatter(1)], { legend: { font: { textcase: 'upper', lineposition: 'under+through' } } }).legend!.font;
    expect(legendTextStyle(f)).toContain('text-transform: uppercase; text-decoration-line: underline line-through; white-space: pre;');
  });
});

// ------------------------------------------------------------------ trace attributes

describe('legendTraceFromFull (plots.supplyTraceDefaults, scatter/marker_defaults.js)', () => {
  const fl = supplyLayoutDefaults({}, { width: 700, height: 450 });

  it('coerces showlegend / legendgroup / legendrank / legendwidth for visible inputs', () => {
    const t = legendTraceFromFull(supplyTraceDefaults({ y: [1, 2], legendgroup: 7, legendrank: 'x', legendwidth: -1 }, 0, fl, 2));
    expect(t).toMatchObject({ showlegend: true, legendgroup: '7', legendrank: 1000, legendwidth: undefined, name: 'trace 0', mode: 'lines+markers' });
    const h = legendTraceFromFull(supplyTraceDefaults({ type: 'heatmap', z: [[1]] }, 1, fl, 2));
    expect(h.showlegend).toBe(false);
    const hidden = legendTraceFromFull(supplyTraceDefaults({ y: [1, 2], visible: false }, 2, fl, 3));
    expect(hidden.showlegend).toBe(undefined);
  });

  it('maps colour-scale markers through the trace scale (Viridis [5, 1, 9] -> rgb(33, 145, 140))', () => {
    const input = { type: 'scattergl', mode: 'lines+markers', y: [1, 3, 2], opacity: 0.5, marker: { color: [5, 1, 9], colorscale: 'Viridis', size: 20 } };
    const t = supplyTraceDefaults(input, 0, fl, 2);
    const cs = supplyColorscaleDefaults(input.marker, { prefix: 'c', dataMin: 1, dataMax: 9 });
    const st = legendItemStyle(legendTraceFromFull(t, cs), defaults([scatter(0), scatter(1)]).legend!, 15.6, 19);
    expect(st.layersOpacity).toBe(0.5);
    expect(st.line!.style).toBe('fill: none; stroke: rgb(31, 119, 180); stroke-opacity: 1; stroke-width: 2px;');
    expect(st.points[0]).toEqual({
      cls: 'scatterpts',
      transform: 'translate(20,0)',
      d: 'M8,0A8,8 0 1,1 0,-8A8,8 0 0,1 8,0Z',
      style: 'opacity: 1; stroke-width: 0px; fill: rgb(33, 145, 140); fill-opacity: 1;',
    });
  });

  it('gives bubbles a white 1px outline and 0.7 opacity, and a differing input line colour to the outline', () => {
    const input = { mode: 'markers', y: [1, 2, 3], marker: { color: [5, 1, 9], colorscale: 'Viridis', reversescale: true, size: [4, 8, 30], opacity: 0.6 } };
    const cs = supplyColorscaleDefaults(input.marker, { prefix: 'c', dataMin: 1, dataMax: 9 });
    const legend = defaults([scatter(0), scatter(1)]).legend!;
    const bubble = legendTraceFromFull(supplyTraceDefaults(input, 1, fl, 2), cs);
    expect(legendItemStyle(bubble, legend, 15.6, 19).points[0]).toMatchObject({
      d: 'M7,0A7,7 0 1,1 0,-7A7,7 0 0,1 7,0Z',
      style: 'opacity: 0.6; stroke-width: 1px; fill: rgb(33, 145, 140); fill-opacity: 1; stroke: rgb(255, 255, 255); stroke-opacity: 1;',
    });
    const plain = legendTraceFromFull(supplyTraceDefaults({ y: [1, 2, 3], mode: 'markers', marker: { size: [5, 10, 15] } }, 3, fl, 4));
    expect(plain.marker).toMatchObject({ opacity: 0.7, line: { color: '#fff', width: 1, dash: 'solid' } });
    const outlined = legendTraceFromFull(supplyTraceDefaults({ y: [1, 2], line: { color: '#ff0000' }, marker: { color: '#00ff00', line: { width: 2 } } }, 0, fl, 2));
    expect(outlined.marker!.line).toEqual({ color: '#ff0000', width: 2, dash: 'solid' });
  });
});

// ------------------------------------------------------------------ legend data

describe('getLegendData (legend/get_legend_data.js)', () => {
  const names = (g: LegendTrace[][]) => g.map((grp) => grp.map((t) => t.index));

  it('sorts by legendrank then data order and skips hidden / unlisted traces', () => {
    const traces = [scatter(0, { legendrank: 3 }), scatter(1, { legendrank: 1 }), scatter(2, { visible: false }), scatter(3, { showlegend: false }), scatter(4, { visible: 'legendonly', legendrank: 1 }), heatmap(5)];
    expect(names(getLegendData(traces, { traceorder: 'normal' }))).toEqual([[1, 4, 0]]);
    expect(names(getLegendData(traces, { traceorder: 'reversed' }))).toEqual([[0, 4, 1]]);
    expect(getLegendData([scatter(0, { visible: false })], { traceorder: 'normal' })).toEqual([]);
  });

  it('groups by legendgroup when grouped, ranks groups by their best rank', () => {
    const traces = many(6, (i) => ({ legendgroup: ['a', 'b', 'a', '', 'b', ''][i], legendrank: i === 4 ? 0 : 1000 }));
    expect(names(getLegendData(traces, { traceorder: 'grouped' }))).toEqual([[4, 1], [0, 2], [3], [5]]);
    expect(names(getLegendData(traces, { traceorder: 'grouped+reversed' }))).toEqual([[1, 4], [2, 0], [3], [5]]);
    // not grouped: one group in data order
    expect(names(getLegendData(traces, { traceorder: 'normal' }))).toEqual([[4, 0, 1, 2, 3, 5]]);
  });
});

// ------------------------------------------------------------------ text + symbols

describe('text and symbols (svg_text_utils.js, drawing/symbol_defs.js)', () => {
  it('counts <br> lines like svgTextUtils.lineCount', () => {
    expect(textLineCount('trace 0')).toBe(1);
    expect(textLineCount('a<br>b<BR >c')).toBe(3);
    // `<br/>` is not a line break in Plotly
    expect(textLineCount('a<br/>b')).toBe(1);
    expect(textLineCount('a\nb')).toBe(1);
  });

  it('numbers symbols like Drawing.symbolNumber', () => {
    expect(['circle', 'square-open', 'diamond-dot', 'triangle-up-open-dot', 105, '3', 'nope', 400, 'arrow-wide'].map(symbolNumber)).toEqual([0, 101, 202, 305, 105, 3, 0, 0, 54]);
  });

  it('draws symbol paths as Plotly did in the legend', () => {
    expect(makePointPath(0, 3, 0, 0)).toBe('M3,0A3,3 0 1,1 0,-3A3,3 0 0,1 3,0Z');
    expect(makePointPath(101, 6, 0, 0)).toBe('M6,6H-6V-6H6Z');
    expect(makePointPath(202, 5, 0, 0)).toBe('M6.5,0L0,6.5L-6.5,0L0,-6.5ZM0,0.5L0.5,0L0,-0.5L-0.5,0Z');
    // triangle-up, marker.angle 30, size 14
    expect(makePointPath(5, 7, 30, -0)).toBe('M-8.747485262578264,-1.0089110867544635L5.247485262578265,7.071088913245535L3.4999999999999996,-6.062177826491071Z');
  });
});

// ------------------------------------------------------------------ swatches

describe('legendItemStyle (legend/style.js)', () => {
  const legend = defaults([scatter(0), scatter(1)]).legend!;

  it('draws a line sample and a marker for scatter traces', () => {
    const st = legendItemStyle(scatter(0, { mode: 'lines' }), legend, 15.6, 19);
    expect(st).toEqual({
      layersOpacity: 1,
      layersTransform: null,
      subTransform: null,
      fill: null,
      line: { cls: 'js-line', d: 'M5,0h30', style: 'fill: none; stroke: rgb(31, 119, 180); stroke-opacity: 1; stroke-width: 2px;' },
      points: [],
    });
    expect(legendItemStyle(scatter(1, { mode: 'markers' }), legend, 15.6, 19).points).toEqual([
      { cls: 'scatterpts', transform: 'translate(20,0)', d: 'M3,0A3,3 0 1,1 0,-3A3,3 0 0,1 3,0Z', style: 'opacity: 1; stroke-width: 0px; fill: rgb(255, 127, 14); fill-opacity: 1;' },
    ]);
  });

  it('caps line widths at 10px and keeps dashes and alpha', () => {
    const dash = legendItemStyle(scatter(0, { mode: 'lines', line: { dash: 'dashdot', width: 4 } }), legend, 15.6, 19).line!;
    // Chrome serialises the dasharray as "12px, 4px, 4px, 4px"
    expect(dash.style).toBe('fill: none; stroke: rgb(31, 119, 180); stroke-opacity: 1; stroke-dasharray: 12px,4px,4px,4px; stroke-width: 4px;');
    const wide = legendItemStyle(scatter(1, { mode: 'lines', line: { width: 20, color: 'rgba(0,0,255,0.3)' } }), legend, 15.6, 19).line!;
    expect(wide.style).toBe('fill: none; stroke: rgb(0, 0, 255); stroke-opacity: 0.3; stroke-width: 10px;');
  });

  it("uses constant sizes with itemsizing: 'constant'", () => {
    const cst = { ...legend, itemsizing: 'constant' as const };
    const a = legendItemStyle(scatter(0, { marker: { size: 30 }, line: { width: 12 } }), cst, 15.6, 19);
    expect(a.line!.style).toBe('fill: none; stroke: rgb(31, 119, 180); stroke-opacity: 1; stroke-width: 5px;');
    expect(a.points[0].d).toBe('M6,0A6,6 0 1,1 0,-6A6,6 0 0,1 6,0Z');
    const b = legendItemStyle(scatter(1, { mode: 'markers', marker: { size: [1, 2, 3], opacity: 0.7, line: { width: 1, color: '#0000ff', dash: 'solid' } } }), cst, 15.6, 19);
    expect(b.points[0].style).toBe('opacity: 0.7; stroke-width: 2px; fill: rgb(255, 127, 14); fill-opacity: 1; stroke: rgb(0, 0, 255); stroke-opacity: 1;');
  });

  it('strokes open symbols with the fill colour', () => {
    const st = legendItemStyle(scatter(0, { mode: 'markers', marker: { symbol: 'square-open', size: 12, line: { width: 1, color: '#000000', dash: 'solid' } } }), legend, 15.6, 19);
    expect(st.points[0]).toMatchObject({ d: 'M6,6H-6V-6H6Z', style: 'opacity: 1; stroke-width: 1px; stroke: rgb(31, 119, 180); stroke-opacity: 1; fill: none;' });
  });

  it('fills heatmap swatches with a horizontal gradient (reversed unless reversescale)', () => {
    const st = legendItemStyle(heatmap(0, { uid: 'h1', showlegend: true }), legend, 15.6, 19);
    expect(st.points).toEqual([
      {
        cls: 'legend3dandfriends',
        transform: 'translate(20,0)',
        d: 'M-15,-2V4H15V-2Z',
        style: 'stroke-miterlimit: 1;',
        gradient: {
          id: 'legendfill-h1',
          x1: 1,
          y1: 0,
          x2: 0,
          y2: 0,
          stops: [
            { offset: '0%', color: 'rgb(178, 10, 28)', opacity: 1 },
            { offset: '30%', color: 'rgb(230, 145, 90)', opacity: 1 },
            { offset: '40%', color: 'rgb(220, 170, 132)', opacity: 1 },
            { offset: '50%', color: 'rgb(190, 190, 190)', opacity: 1 },
            { offset: '65%', color: 'rgb(106, 137, 247)', opacity: 1 },
            { offset: '100%', color: 'rgb(5, 10, 172)', opacity: 1 },
          ],
        },
      },
    ]);
    const rev = legendItemStyle(heatmap(1, { uid: 'h2', reversescale: true, colorscale: [[0, 'rgba(255,0,0,0.5)'], [0.3, '#00ff00'], [1, '#0000ff']] }), legend, 15.6, 19);
    expect(rev.points[0].gradient!.stops).toEqual([
      { offset: '0%', color: 'rgb(255, 0, 0)', opacity: 0.5 },
      { offset: '30%', color: 'rgb(0, 255, 0)', opacity: 1 },
      { offset: '100%', color: 'rgb(0, 0, 255)', opacity: 1 },
    ]);
    expect(SCALES.Viridis.length).toBeGreaterThan(2);
  });

  it('draws fills (fillcolor) under the line sample', () => {
    const st = legendItemStyle(scatter(0, { fill: 'tozeroy', fillcolor: 'rgba(31,119,180,0.5)' }), legend, 15.6, 19);
    expect(st.fill).toEqual({ cls: 'js-fill', d: 'M5,0h30v6h-30z', style: 'stroke-width: 0; fill: rgb(31, 119, 180); fill-opacity: 0.5;' });
    const tall = legendItemStyle(scatter(0, { fill: 'tozeroy', mode: 'lines' }), { ...legend, itemheight: 14 }, 15.6, 27);
    expect([tall.fill!.d, tall.subTransform]).toEqual(['M5,-2h30v14h-30z', 'translate(0,-4)']);
  });
});

// ------------------------------------------------------------------ geometry

describe('computeLegendLayout + legendAutoMargin (legend/draw.js, plots.autoMargin)', () => {
  it('lays out the default vertical legend and pushes the right margin (r 80 -> 110)', () => {
    const traces = [scatter(0, { mode: 'lines' }), scatter(1, { mode: 'markers' })];
    const p = plot(traces, {}, traceWidths(2));
    expect(p.showlegend).toBe(true);
    expect(sizeOf(p.size)).toEqual([80, 110, 100, 80, 510, 270]);
    expect(sizeOf(p.legendSize)).toEqual([80, 110, 100, 80, 510, 270]);
    const l = p.layout;
    expect([l.width, l.height, l.effHeight, l.maxHeight, l.maxWidth]).toEqual([88, 48, 48, 270, undefined]);
    expect(l.transform).toBe('translate(600.2,100)');
    expect(transforms(l)).toEqual(['translate(0,14.5)', 'translate(0,33.5)']);
    expect(l.items[0]).toMatchObject({ textX: 40, textY: 4.680000000000001, height: 19, opacity: 1, toggle: { x: 0, y: -9.5, width: 82.09375, height: 19 } });
    expect([l.bg, l.clip, l.scrollbar]).toEqual([
      { x: 0, y: 0, width: 88, height: 48 },
      { x: 0, y: 0, width: 88, height: 48 },
      { x: 0, y: 0, width: 0, height: 0 },
    ]);
    expect([l.scrollboxTransform, l.groupTransforms, l.scroll, l.reserved]).toEqual(['', [null], null, null]);
    expect(l.push).toEqual({ x: 1.02, y: 1, l: 0, r: 88, b: 48, t: 0 });
  });

  it('returns no layout (and no push) without legend items', () => {
    expect(computeLegendLayout({ width: 700, height: 450, size: { l: 80, r: 80, t: 100, b: 80, w: 540, h: 270 } }, null, [], measureFrom({}))).toBe(null);
    const { legend } = defaults([scatter(0), scatter(1)]);
    const res = legendAutoMargin(FIG, legend, [scatter(0, { showlegend: false })], measureFrom({}));
    expect([res.layout, sizeOf(res.size)]).toEqual([null, [80, 80, 100, 80, 540, 270]]);
  });

  it('adds a title, borders and the border-inset clip', () => {
    const p = plot(many(3), { legend: { title: { text: 'My legend' }, borderwidth: 2 } }, traceWidths(3, { 'My legend': 71.84375 }));
    const l = p.layout;
    expect(sizeOf(p.size)).toEqual([80, 114, 100, 80, 506, 270]);
    expect([l.width, l.height, l.titleWidth, l.titleHeight]).toEqual([92, 90, 71.84375, 18.2]);
    expect(l.transform).toBe('translate(596.12,100)');
    expect(transforms(l)).toEqual(['translate(2,34.7)', 'translate(2,53.7)', 'translate(2,72.7)']);
    expect([l.bg, l.clip]).toEqual([
      { x: 1, y: 1, width: 90, height: 88 },
      { x: 2, y: 2, width: 88, height: 86 },
    ]);
    expect(l.title).toMatchObject({ x: 4, y: 20.2, opacity: 1, toggle: null, lines: 1, lineHeight: 18.2 });
  });

  it('centres a top-center title and adds its toggle rect', () => {
    const w = { T: 8.640625, 'a much longer trace name 0': 170.828125, 'a much longer trace name 1': 170.828125 };
    const p = plot(many(2, (i) => ({ name: 'a much longer trace name ' + i })), { legend: { title: { text: 'T', side: 'top center' }, titleclick: 'toggle' } }, w);
    const l = p.layout;
    expect(sizeOf(p.size)).toEqual([80, 236, 100, 80, 384, 270]);
    expect([l.width, l.height, l.transform]).toEqual([216, 67, 'translate(471.68,100)']);
    expect(transforms(l)).toEqual(['translate(0,32.7)', 'translate(0,51.7)']);
    expect(l.items[0].toggle.width).toBe(210.828125);
    expect([l.title!.x, l.title!.y]).toEqual([103.6796875, 18.2]);
    expect(l.title!.toggle).toEqual({ x: 101.6796875, y: 0, width: 12.640625, height: 22.2 });
  });

  it('stacks legend groups with tracegroupgap', () => {
    const w: Record<string, number> = {};
    for (let i = 0; i < 6; i++) w['tr' + i] = 17.484375;
    const p = plot(many(6, (i) => ({ legendgroup: 'g' + (i % 2), name: 'tr' + i })), { legend: { tracegroupgap: 20 } }, w);
    const l = p.layout;
    expect(sizeOf(p.size)).toEqual([80, 86, 100, 80, 534, 270]);
    expect([l.width, l.height, l.transform]).toEqual([63, 144, 'translate(624.6800000000001,100)']);
    expect(l.groupTransforms).toEqual(['', 'translate(0,20)']);
    expect(l.items.map((it) => it.trace.name)).toEqual(['tr0', 'tr2', 'tr4', 'tr1', 'tr3', 'tr5']);
    expect(transforms(l)).toEqual(['translate(0,14.5)', 'translate(0,33.5)', 'translate(0,52.5)', 'translate(0,71.5)', 'translate(0,90.5)', 'translate(0,109.5)']);
    expect(l.items.every((it) => it.toggle.width === 57.484375)).toBe(true);
  });

  it('places horizontal groups side by side', () => {
    const w: Record<string, number> = {};
    for (let i = 0; i < 6; i++) w['tr' + i] = 17.484375;
    const p = plot(many(6, (i) => ({ legendgroup: 'g' + (i % 3), name: 'tr' + i })), { legend: { orientation: 'h' } }, w);
    const l = p.layout;
    expect(sizeOf(p.size)).toEqual([80, 80, 100, 86, 540, 264]);
    expect([l.width, l.height, l.maxHeight, l.maxWidth, l.transform]).toEqual([188, 48, 225, 540, 'translate(80,390.40000000000003)']);
    expect(l.groupTransforms).toEqual(['', 'translate(62.484375,0)', 'translate(124.96875,0)']);
    expect(transforms(l)).toEqual(['translate(0,14.5)', 'translate(0,33.5)', 'translate(0,14.5)', 'translate(0,33.5)', 'translate(0,14.5)', 'translate(0,33.5)']);
    expect(l.items[0].toggle.width).toBe(59.984375);
  });

  it('wraps a horizontal legend into rows of the widest item', () => {
    const w: Record<string, number> = {};
    const name = (i: number) => 'series number ' + i + (i % 3 ? '' : ' long name here');
    const short = [97.890625, 105.515625];
    const long = [196.828125, 204.453125];
    for (let i = 0; i < 14; i++) w[name(i)] = (i % 3 ? short : long)[i < 10 ? 0 : 1];
    const p = plot(many(14, (i) => ({ name: name(i) })), { legend: { orientation: 'h' } }, w);
    const l = p.layout;
    expect(sizeOf(p.size)).toEqual([80, 80, 100, 173, 540, 177]);
    expect([l.width, l.height, l.effHeight, l.maxHeight, l.maxWidth]).toEqual([492, 143, 143, 225, 540]);
    expect(l.transform).toBe('translate(80,294.70000000000005)');
    expect(transforms(l).slice(0, 4)).toEqual(['translate(0,14.5)', 'translate(249.453125,14.5)', 'translate(0,33.5)', 'translate(249.453125,33.5)']);
    expect(transforms(l)[13]).toBe('translate(249.453125,128.5)');
    expect(l.items.map((it) => it.toggle.width).slice(0, 3)).toEqual([239.328125, 140.390625, 140.390625]);
  });

  it('puts a left title before one horizontal row', () => {
    const p = plot(many(3), { legend: { orientation: 'h', title: { text: 'Series:' } } }, traceWidths(3, { 'Series:': 49.71875 }));
    const l = p.layout;
    expect(sizeOf(p.size)).toEqual([80, 80, 100, 80, 540, 270]);
    expect([l.width, l.height, l.titleWidth, l.transform]).toEqual([321, 29, 59.71875, 'translate(80,397)']);
    expect(transforms(l)).toEqual(['translate(59.71875,14.5)', 'translate(146.8125,14.5)', 'translate(233.90625,14.5)']);
    expect([l.title!.x, l.title!.y]).toEqual([2, 18.2]);
  });

  it("sizes entries as a fraction of the plot width with entrywidthmode 'fraction'", () => {
    const p = plot(many(5), { legend: { orientation: 'h', entrywidth: 0.3, entrywidthmode: 'fraction' } }, traceWidths(5));
    const l = p.layout;
    expect(sizeOf(p.size)).toEqual([80, 80, 100, 86, 540, 264]);
    expect([l.width, l.height, l.transform]).toEqual([491, 48, 'translate(80,390.40000000000003)']);
    expect(transforms(l)).toEqual(['translate(0,14.5)', 'translate(162,14.5)', 'translate(324,14.5)', 'translate(0,33.5)', 'translate(162,33.5)']);
    expect(l.items[0].toggle.width).toBe(162);
  });

  it('reserves (not pushes) margins for container-referenced legends', () => {
    const p = plot(many(3), { legend: { orientation: 'h', xref: 'container', yref: 'container' } }, traceWidths(3));
    const l = p.layout;
    expect(sizeOf(p.size)).toEqual([80, 80, 100, 80, 540, 270]);
    expect([l.width, l.height, l.maxHeight, l.maxWidth, l.transform]).toEqual([262, 29, 225, 700, 'translate(0,421)']);
    expect(transforms(l)).toEqual(['translate(0,14.5)', 'translate(87.09375,14.5)', 'translate(174.1875,14.5)']);
    expect([l.push, l.reserved]).toEqual([null, { b: 29 }]);
  });

  it('aligns multi-line items with valign and indentation', () => {
    const w = { 'line one<br>line two<br>three': 47.578125, single: 35.0625 };
    const p = plot([scatter(0, { name: 'line one<br>line two<br>three' }), scatter(1, { name: 'single' })], { legend: { valign: 'top', indentation: 10 } }, w);
    const l = p.layout;
    expect(sizeOf(p.size)).toEqual([80, 125, 100, 80, 495, 270]);
    expect([l.width, l.height, l.transform]).toEqual([103, 79, 'translate(584.9000000000001,100)']);
    expect(transforms(l)).toEqual(['translate(0,29.900000000000002)', 'translate(0,64.30000000000001)']);
    expect(l.items.map((it) => [it.lines, it.textX, it.textY, it.toggle.height, it.style.layersTransform])).toEqual([
      [3, 50, -10.92, 49.800000000000004, 'translate(10,-15.600000000000001)'],
      [1, 50, 4.680000000000001, 19, 'translate(10,-0.1999999999999993)'],
    ]);
  });

  it('scrolls a legend taller than maxheight', () => {
    const p = plot(many(40), {}, traceWidths(40));
    const l = p.layout;
    expect(sizeOf(p.size)).toEqual([80, 117, 100, 80, 503, 270]);
    expect([l.width, l.height, l.effHeight, l.maxHeight, l.transform]).toEqual([95, 770, 270, 270, 'translate(593.0600000000001,100)']);
    expect([l.bg, l.clip, l.scrollbar]).toEqual([
      { x: 0, y: 0, width: 105, height: 270 },
      { x: 0, y: 0, width: 105, height: 270 },
      { x: 95, y: 4, width: 6, height: 94.67532467532467 },
    ]);
    expect(l.scrollboxTransform).toBe('');
    const s = l.scroll!;
    expect([s.y, s.max, s.barHeight]).toEqual([0, 500, 94.67532467532467]);
    // wheel: _scrollY + deltaY / scrollBoxYMax * scrollBarYMax, clamped
    const y = legendWheelScroll(s, 120);
    expect(y).toBeCloseTo(40.15792207792208, 12);
    // Plotly's _scrollY after that wheel and a 15px scrollbar drag
    expect(y + 15 / s.ratio).toBeCloseTo(84.98095840204502, 10);
    expect([legendWheelScroll(s, 1e6), legendWheelScroll(s, -1e6)]).toEqual([500, 0]);
    const moved = legendScrollTo(l as LegendLayout & { scroll: NonNullable<LegendLayout['scroll']> }, 500);
    expect(moved).toEqual({ scrollboxTransform: 'translate(0,-500)', scrollbar: { x: 95, y: 4 + 500 * s.ratio, width: 6, height: s.barHeight }, clipY: 500 });
    // a saved offset is restored (and clamped) on redraw
    const again = computeLegendLayout({ width: 700, height: 450, size: p.legendSize }, p.legend, many(40), measureFrom(traceWidths(40)), { scrollY: 9999 });
    expect([again!.scroll!.y, again!.clip.y, again!.scrollboxTransform]).toEqual([500, 500, 'translate(0,-500)']);
    // staticPlot clips instead of scrolling
    const st = computeLegendLayout({ width: 700, height: 450, size: p.legendSize }, p.legend, many(40), measureFrom(traceWidths(40)), { staticPlot: true });
    expect([st!.scroll, st!.bg, st!.scrollbar.width]).toEqual([null, { x: 0, y: 0, width: 95, height: 270 }, 0]);
  });

  it('dims legendonly items and the title when nothing is visible', () => {
    const p = plot([scatter(0, { visible: 'legendonly' }), scatter(1, { visible: 'legendonly' })], { legend: { title: { text: 'All off' } } }, traceWidths(2, { 'All off': 40 }));
    expect(p.layout.items.map((it) => it.opacity)).toEqual([0.5, 0.5]);
    expect(p.layout.title!.opacity).toBe(0.5);
  });

  it('starts from the previous size when given one (Plotly.react)', () => {
    const traces = [scatter(0), scatter(1)];
    const { legend } = defaults(traces);
    const prev = { l: 80, r: 261, t: 100, b: 80, p: 0, w: 359, h: 270 };
    const res = legendAutoMargin(FIG, legend, traces, measureFrom(traceWidths(2)), { initialSize: prev });
    expect([sizeOf(res.size), res.layout!.transform]).toEqual([[80, 110, 100, 80, 510, 270], 'translate(600.2,100)']);
    // other pushers (e.g. a colorbar) join the same doAutoMargin
    const withBar = legendAutoMargin(FIG, legend, traces, measureFrom(traceWidths(2)), { others: () => ({ pushes: [{ x: 1.02, y: 0.5, l: 0, r: 150, t: 100, b: 100 }] }) });
    expect(withBar.size.r).toBeGreaterThan(110);
  });
});

// ------------------------------------------------------------------ clicks

describe('legend clicks (legend/handle_click.js, draw.js clickOrDoubleClick)', () => {
  const legend = defaults([scatter(0), scatter(1)]).legend!;
  const state = (traces: LegendTrace[]): LegendClickTrace[] => traces.map((t) => ({ index: t.index, visible: t.visible, showlegend: t.showlegend, legendgroup: t.legendgroup }));
  /** Apply a click's restyle (the `visible` part of _guiRestyle). */
  function apply(ts: LegendClickTrace[], up: { indices: number[]; visible: unknown[] } | null) {
    if (!up) return ts;
    return ts.map((t) => {
      const k = up.indices.indexOf(t.index);
      return k === -1 ? t : { ...t, visible: up.visible[k] as LegendClickTrace['visible'] };
    });
  }
  /** Run click trains [curveNumber, numClicks] and record the visibilities after each. */
  function run(ts: LegendClickTrace[], lg: FullLegend, actions: [number, 1 | 2][]) {
    const out: unknown[][] = [];
    for (const [curve, n] of actions) {
      ts = apply(ts, legendItemClick(ts, curve, n, lg));
      out.push(ts.map((t) => t.visible));
    }
    return out;
  }
  const L = 'legendonly';

  it('toggles one trace on click and isolates it on double click', () => {
    expect(run(state(many(4)), legend, [[1, 1], [1, 1], [2, 2], [2, 2], [0, 2], [3, 1], [0, 2]])).toEqual([
      [true, L, true, true],
      [true, true, true, true],
      [L, L, true, L],
      [true, true, true, true],
      [true, L, L, L],
      [true, L, L, true],
      [true, L, L, L],
    ]);
  });

  it('toggles and isolates whole legend groups (groupclick togglegroup)', () => {
    const ts = state(many(6, (i) => ({ legendgroup: ['a', 'b', 'a', '', 'b', ''][i] })));
    expect(run(ts, legend, [[0, 1], [0, 1], [1, 2], [1, 2], [3, 2], [2, 1], [3, 2]])).toEqual([
      [L, true, L, true, true, true],
      [true, true, true, true, true, true],
      [L, true, L, L, true, L],
      [true, true, true, true, true, true],
      [L, L, L, true, L, L],
      [true, L, true, true, L, L],
      [L, L, L, true, L, L],
    ]);
  });

  it("toggles single items of a group with groupclick 'toggleitem'", () => {
    const ts = state(many(6, (i) => ({ legendgroup: ['a', 'b', 'a', '', 'b', ''][i] })));
    const lg = { ...legend, groupclick: 'toggleitem' as const, groupdoubleclick: 'toggleitem' as const };
    expect(run(ts, lg, [[0, 1], [0, 1], [2, 2], [2, 2], [4, 2]])).toEqual([
      [L, true, true, true, true, true],
      [true, true, true, true, true, true],
      [L, L, true, L, L, L],
      [true, true, true, true, true, true],
      [L, L, L, L, true, L],
    ]);
    // groupdoubleclick alone: single clicks still toggle the group
    const lg2 = { ...legend, groupdoubleclick: 'toggleitem' as const };
    expect(run(ts, lg2, [[0, 1], [0, 1], [2, 2]])).toEqual([
      [L, true, L, true, true, true],
      [true, true, true, true, true, true],
      [L, L, true, L, L, L],
    ]);
  });

  it('never touches visible:false traces and shows traces outside the legend when isolating', () => {
    const traces = [
      scatter(0),
      scatter(1, { visible: false }),
      scatter(2, { showlegend: false }),
      scatter(3, { visible: L }),
      heatmap(4),
      scatter(5, { showlegend: false, legendgroup: 'q' }),
    ];
    expect(run(state(traces), legend, [[0, 2], [0, 2], [3, 2], [3, 1], [0, 2], [0, 1]])).toEqual([
      [true, false, true, true, true, true],
      [true, false, true, L, true, L],
      [true, false, true, true, true, true],
      [true, false, true, L, true, true],
      [true, false, true, true, true, true],
      [L, false, true, true, true, true],
    ]);
  });

  it('follows itemclick / itemdoubleclick and handler return values', () => {
    const ts = state(many(4));
    const others = { ...legend, itemclick: 'toggleothers' as const, itemdoubleclick: false as const };
    expect(run(ts, others, [[1, 1], [1, 1], [2, 2], [2, 1]])).toEqual([
      [L, true, L, L],
      [true, true, true, true],
      [true, true, true, true],
      [L, L, true, L],
    ]);
    const off = { ...legend, itemclick: false as const, itemdoubleclick: 'toggle' as const };
    expect(run(ts, off, [[1, 1], [1, 2], [1, 2]])).toEqual([
      [true, true, true, true],
      [true, L, true, true],
      [true, true, true, true],
    ]);
    // returning false from plotly_legendclick / plotly_legenddoubleclick cancels
    expect(legendItemClick(ts, 1, 1, legend, { click: false })).toBe(null);
    expect(legendItemClick(ts, 1, 2, legend, { click: false })).toBe(null);
    expect(legendItemClick(ts, 1, 2, legend, { doubleClick: false })).toBe(null);
    expect(legendItemClick(ts, 1, 1, legend, { doubleClick: false })).toMatchObject({ indices: [1], visible: [L] });
  });

  it('flags the one-time isolate tip only for toggle clicks with toggleothers double clicks', () => {
    const ts = state(many(2));
    expect(handleItemClick(ts, 0, 'toggle', 1, legend).isolateTip).toBe(true);
    expect(handleItemClick(ts, 0, 'toggleothers', 2, legend).isolateTip).toBe(false);
    expect(handleItemClick(ts, 0, 'toggle', 1, { ...legend, itemdoubleclick: 'toggle' }).isolateTip).toBe(false);
  });

  it('toggles every trace from the title (handleTitleClick)', () => {
    let ts = state([scatter(0), scatter(1, { visible: L }), scatter(2)]);
    const step = (mode: 'toggle' | 'toggleothers') => {
      const up = handleTitleClick(ts, mode);
      ts = apply(ts, up.indices.length ? up : null);
      return ts.map((t) => t.visible);
    };
    expect(step('toggle')).toEqual([L, L, L]);
    expect(step('toggle')).toEqual([true, true, true]);
    expect(handleTitleClick(ts, 'toggleothers')).toEqual({ indices: [], visible: [] });
    ts = apply(ts, { indices: [0], visible: [L] });
    expect(step('toggle')).toEqual([L, L, L]);
    expect(step('toggleothers')).toEqual([true, true, true]);
  });
});

// ------------------------------------------------------------------ multiple legends and group titles

/** Data through supplyTraceDefaults + legendTraceFromFull, as chart.ts builds the legend traces. */
function legendTraces(data: Obj[], layoutIn: Obj = {}): LegendTrace[] {
  const fl = supplyLayoutDefaults(layoutIn, { width: 700, height: 450 });
  let colorCnt = 0;
  return data.map((input, i) => {
    const t = { type: 'scatter', x: [1, 2], y: [1, 2], ...input };
    const full = supplyTraceDefaults(t, i, fl, data.length, colorCnt);
    if (t.visible !== false) colorCnt++;
    return legendTraceFromFull(full);
  });
}
const multi = (traces: LegendTrace[], layoutIn: Obj = {}) => supplyLegendsDefaults({ layoutIn, traces, font: DEFAULT_FONT, paper_bgcolor: '#fff' });
const L2 = 'legendonly';

describe('multiple legends: supplyLegendsDefaults (legend/defaults.js, one groupDefaults per legend id)', () => {
  it("lists 'legend', then each valid trace.legend in data order; invalid ids fall back to 'legend'", () => {
    const ts = legendTraces([
      { legend: 'legend3' },
      { legend: 'legend1' },
      { legend: 'legend10' },
      { legend: 7 },
      { legend: 'legend4', visible: false },
      { legend: 'legend2' },
      { legend: 'foo' },
    ]);
    // trace.legend is only coerced for visible traces
    expect(ts.map((t) => t.legend)).toEqual(['legend3', 'legend', 'legend10', 'legend', undefined, 'legend2', 'legend']);
    expect(multi(ts).ids).toEqual(['legend', 'legend3', 'legend10', 'legend2']);
  });

  it('chains showlegend: the first legend needs two traces, later ones one, and an unshown legend is deleted', () => {
    // one trace each: legend 1 is not shown (deleted, its trace in no legend) but legend2 turns showlegend on
    const quirk = multi(legendTraces([{}, { legend: 'legend2' }]));
    expect([quirk.showlegend, quirk.byId.legend, quirk.byId.legend2?._id, quirk.legends.map((l) => l._id)]).toEqual([true, null, 'legend2', ['legend2']]);
    // the backward-compatible single-legend call reports the same
    expect(supplyLegendDefaults({ layoutIn: {}, traces: legendTraces([{}, { legend: 'legend2' }]), font: DEFAULT_FONT, paper_bgcolor: '#fff' })).toEqual({ showlegend: true, legend: null });
    const both = multi(legendTraces([{}, {}, { legend: 'legend2' }]));
    expect(both.legends.map((l) => l._id)).toEqual(['legend', 'legend2']);
    expect(multi(legendTraces([{}, {}, { legend: 'legend2' }]), { showlegend: false }).legends).toEqual([]);
    expect(multi(legendTraces([{}, { legend: 'legend2' }]), { showlegend: true }).legends.map((l) => l._id)).toEqual(['legend', 'legend2']);
  });

  it('leaves a hidden legend null without coercing showlegend', () => {
    const res = multi(legendTraces([{}, {}, { legend: 'legend2' }, { legend: 'legend3' }]), { legend2: { visible: false, bgcolor: '#eeeeee' } });
    expect([res.byId.legend2, res.legends.map((l) => l._id), res.showlegend]).toEqual([null, ['legend', 'legend3'], true]);
    // Plotly keeps its font and colours (unified hover labels inherit them from `legend`)
    expect(res.hidden).toEqual({ legend2: { _id: 'legend2', visible: false, font: res.byId.legend!.font, bgcolor: '#eeeeee', bordercolor: '#444' } });
    const first = multi(legendTraces([{}, { legend: 'legend2' }]), { legend: { visible: false } });
    expect([first.byId.legend, first.byId.legend2?._id]).toEqual([null, 'legend2']);
  });

  it('coerces each legend from its own layout key; titles toggle and isolate by default with several ids', () => {
    const ts = legendTraces([{}, {}, { legend: 'legend2', legendgroup: 'g' }]);
    const res = multi(ts, { legend: { title: { text: 'One' } }, legend2: { orientation: 'h', title: { text: 'Two' }, titledoubleclick: false, font: { size: 10 } } });
    const [a, b] = res.legends;
    expect([a._id, a.orientation, a.x, a.y, a.traceorder, a.titleclick, a.titledoubleclick, a.grouptitlefont.size]).toEqual(['legend', 'v', 1.02, 1, 'normal', 'toggle', 'toggleothers', 13]);
    expect([b._id, b.orientation, b.x, b.y, b.yanchor, b.traceorder, b.tracegroupgap, b.titleclick, b.titledoubleclick, b.title.side, b.font.size, b.title.font!.size]).toEqual([
      'legend2', 'h', 0, -0.1, 'top', 'grouped', 10, 'toggle', false, 'left', 10, 12,
    ]);
    // one legend id: titles are not clickable unless asked
    const one = multi(legendTraces([{}, {}]), { legend: { title: { text: 'One' } } }).legends[0];
    expect([one.titleclick, one.titledoubleclick]).toEqual([false, false]);
  });
});

describe('group titles: getLegendData (legend/get_legend_data.js)', () => {
  it('takes only its own legend and puts a pseudo trace for the group title first', () => {
    const ts = legendTraces([
      { name: 'a1', legendgroup: 'a' },
      { name: 'a2', legendgroup: 'a', legendgrouptitle: { text: 'Group A', font: { color: '#ff0000' } } },
      { name: 'b1', legendgroup: 'b', legend: 'legend2', legendgrouptitle: { text: 'B' } },
      { name: 'c1', legendgroup: 'c', visible: 'legendonly', legendgrouptitle: { text: 'C' } },
    ]);
    const { byId } = multi(ts, { legend: { grouptitlefont: { size: 16 } } });
    const groups = getLegendData(ts, byId.legend!);
    expect(groups.map((g) => g.map((t) => t.name))).toEqual([['Group A', 'a1', 'a2'], ['C', 'c1']]);
    const [title] = groups[0];
    expect([title.index, title.legendgroup, title.legend, title.visible, title.groupTitle!.text]).toEqual([-1, 'a', 'legend', true, 'Group A']);
    // legendgrouptitle.font is coerced against the legend's grouptitlefont
    expect([title.groupTitle!.font!.size, title.groupTitle!.font!.color]).toEqual([16, '#ff0000']);
    // the title row takes its first-ranked trace's visibility (true with groupclick 'toggleitem')
    expect(groups[1][0].visible).toBe(L2);
    expect(getLegendData(ts, { ...byId.legend!, groupclick: 'toggleitem' })[1][0].visible).toBe(true);
    expect(getLegendData(ts, byId.legend2!).map((g) => g.map((t) => t.name))).toEqual([['B', 'b1']]);
  });

  it("puts a title on top of an ungrouped legend ('normal' order: one group)", () => {
    const ts = legendTraces([{ name: 'x' }, { name: 'y', legendgrouptitle: { text: 'All' } }, { name: 'z' }]);
    const groups = getLegendData(ts, multi(ts).byId.legend!);
    expect(groups.map((g) => g.map((t) => t.name))).toEqual([['All', 'x', 'y', 'z']]);
    expect(groups[0][0].legendgroup).toBe('');
  });
});

describe('multiple legends and group titles: clicks (legend/handle_click.js)', () => {
  const state = (ts: LegendTrace[]): LegendClickTrace[] => ts.map((t) => ({ index: t.index, visible: t.visible, showlegend: t.showlegend, legend: t.legend, legendgroup: t.legendgroup }));
  const ts = state(
    legendTraces([
      { name: 'g in 1', legendgroup: 'g' },
      { name: 'other in 1' },
      { name: 'g in 2', legend: 'legend2', legendgroup: 'g' },
      { name: 'other in 2', legend: 'legend2' },
    ]),
  );
  const lg = multi(legendTraces([{}, {}, { legend: 'legend2' }])).byId.legend!;

  it('toggles a legendgroup in every legend, but isolates only within the clicked legend', () => {
    expect(handleItemClick(ts, 0, 'toggle', 1, lg)).toMatchObject({ indices: [0, 2], visible: [L2, L2] });
    expect(handleItemClick(ts, 3, 'toggleothers', 2, lg)).toMatchObject({ indices: [2, 3], visible: [L2, true] });
    // already isolated in its legend: everything in that legend comes back
    const isolated = ts.map((t) => (t.index === 2 ? { ...t, visible: L2 as const } : t));
    expect(handleItemClick(isolated, 3, 'toggleothers', 2, lg)).toMatchObject({ indices: [2, 3], visible: [true, true] });
  });

  it('acts on its group from a group title row with togglegroup, and does nothing with toggleitem', () => {
    const title: LegendGroupTitleTarget = { groupTitle: { text: 'G' }, visible: true, showlegend: true, legend: 'legend2', legendgroup: 'g' };
    expect(handleItemClick(ts, title, 'toggle', 1, lg)).toMatchObject({ indices: [0, 2], visible: [L2, L2] });
    expect(handleItemClick(ts, title, 'toggleothers', 2, lg)).toMatchObject({ indices: [2, 3], visible: [true, L2] });
    expect(handleItemClick(ts, title, 'toggle', 1, { ...lg, groupclick: 'toggleitem' })).toMatchObject({ indices: [], visible: [] });
    expect(handleItemClick(ts, title, 'toggleothers', 2, { ...lg, groupdoubleclick: 'toggleitem' })).toMatchObject({ indices: [], visible: [] });
    // a title without legendgroup (ungrouped legend): Plotly restyles the pseudo trace's missing index
    expect(handleItemClick(ts, { ...title, legendgroup: '' }, 'toggle', 1, lg)).toMatchObject({ indices: [], visible: [L2] });
  });

  it('toggles or isolates one legend from its title (handleTitleClick with a legend id)', () => {
    expect(handleTitleClick(ts, 'toggle', 'legend2')).toEqual({ indices: [2, 3], visible: [L2, L2] });
    expect(handleTitleClick(ts, 'toggleothers', 'legend2')).toEqual({ indices: [0, 1], visible: [L2, L2] });
    const off = ts.map((t) => (t.legend === 'legend' ? { ...t, visible: L2 as const } : t));
    expect(handleTitleClick(off, 'toggleothers', 'legend2')).toEqual({ indices: [0, 1], visible: [true, true] });
    expect(handleTitleClick(ts, 'toggle')).toEqual({ indices: [0, 1], visible: [L2, L2] });
  });
});

describe('multiple legends: legendsAutoMargin (each legend pushes under its own id)', () => {
  it('lays every legend out against the same size and returns one layout per legend', () => {
    const ts = legendTraces([{}, {}, { legend: 'legend2' }, { legend: 'legend2' }]);
    const { byId, legends } = multi(ts, { legend2: { orientation: 'h' } });
    const res = legendsAutoMargin(FIG, [byId.legend, null, byId.legend2], ts, measureFrom(traceWidths(4)));
    expect(res.layouts.map((l) => l && l.legend._id)).toEqual(['legend', null, 'legend2']);
    // the vertical legend pushes the right margin (r 80 -> 110), the horizontal one the bottom (within b 80)
    const [v, , h] = res.layouts;
    expect([v!.push, h!.push]).toEqual([
      { x: 1.02, y: 1, l: 0, r: v!.width, b: v!.effHeight, t: 0 },
      { x: 0, y: -0.1, l: 0, r: h!.width, b: h!.effHeight, t: 0 },
    ]);
    expect(sizeOf(res.size)).toEqual([80, 110, 100, 80, 510, 270]);
    // a single legend through legendAutoMargin gives the same as through legendsAutoMargin
    const one = legendAutoMargin(FIG, legends[0], ts, measureFrom(traceWidths(4)));
    const many1 = legendsAutoMargin(FIG, [legends[0]], ts, measureFrom(traceWidths(4)));
    expect([one.size, one.legendSize, one.layout]).toEqual([many1.size, many1.legendSize, many1.layouts[0]]);
  });
});

describe('multiple legends: stacking and scroll offsets across draws (legend/draw.js)', () => {
  it('keeps the slot of a legend already drawn and puts a new one on top (Lib.ensureSingle)', () => {
    expect(legendStackOrder([], ['legend', 'legend2'])).toEqual(['legend', 'legend2']);
    // legend 1 appears on a later plot call (react): it goes above legend2
    expect(legendStackOrder(['legend2'], ['legend', 'legend2'])).toEqual(['legend2', 'legend']);
    // a legend that is not drawn any more leaves the stack; when it comes back it is appended again
    expect(legendStackOrder(['legend2', 'legend'], ['legend2'])).toEqual(['legend2']);
    expect(legendStackOrder(['legend2', 'legend', 'legend3'], ['legend', 'legend2', 'legend3'])).toEqual(['legend2', 'legend', 'legend3']);
    expect(legendStackOrder(['legend3', 'legend'], ['legend', 'legend2', 'legend3'])).toEqual(['legend3', 'legend', 'legend2']);
  });

  it('keeps the offset clamped at draw time, 0 for a legend that does not scroll (draw.js deletes _scrollY)', () => {
    const ts = legendTraces([...Array.from({ length: 20 }, () => ({})), { legend: 'legend2' }, { legend: 'legend2' }]);
    const { legends } = multi(ts, { legend: { maxheight: 100 } });
    const res = legendsAutoMargin(FIG, legends, ts, measureFrom(traceWidths(22)), { scrollY: { legend: 1e6, legend2: 50, legend3: 7 } });
    const [l1, l2] = res.layouts;
    expect(l1!.scroll!.y).toBe(l1!.scroll!.max);
    expect(l2!.scroll).toBeNull();
    // legend3 is not drawn: absent (Plotly leaves its offset alone)
    expect(legendScrollOffsets([...res.layouts, null])).toEqual({ legend: l1!.scroll!.max, legend2: 0 });
  });
});

// ------------------------------------------------------------------ fixtures (bench/gen-fixtures-legend.mjs)

interface LegendFixture {
  name: string;
  note: string;
  data: Obj[];
  layout: Obj;
  /** [text, legendTextStyle(font), width] as Chrome measured them */
  widths: [string, string, number][];
  /** colour bar pushes by `${traceIndex}|${JSON.stringify(size)}` (their labels are measured in the browser) */
  colorbarPushes?: [string, { push: MarginPush | null; reserved: ReservedMargin | null }][];
  plotly: {
    showlegend: boolean;
    legends: string[];
    size: Obj;
    full: Record<string, Obj | null>;
    fullData: Obj[];
    dom: { order: string[]; legends: Record<string, Obj> };
  };
  /** `order`: Plotly's legend stacking (infolayer order) after the action */
  clicks: { action: Obj; missing?: string; visible: unknown[]; events: Obj[]; order: string[]; after: Record<string, Obj> }[];
}

const FIXTURE_DIR = fileURLToPath(new URL('./fixtures/legend/', import.meta.url));
const FIXTURES: LegendFixture[] = readdirSync(FIXTURE_DIR)
  .filter((f) => f.endsWith('.json'))
  .sort()
  .map((f) => JSON.parse(readFileSync(FIXTURE_DIR + f, 'utf8')));

/** The coerced fullLayout[legendId] attributes the generator records. */
const LEGEND_KEYS = [
  '_id', 'visible', 'bgcolor', 'bordercolor', 'borderwidth', 'font', 'grouptitlefont', 'orientation', 'xref', 'yref', 'x', 'y', 'xanchor', 'yanchor', 'traceorder', 'tracegroupgap',
  'entrywidth', 'entrywidthmode', 'indentation', 'itemsizing', 'itemwidth', 'itemheight', 'itemclick', 'itemdoubleclick', 'groupclick', 'groupdoubleclick', 'maxheight', 'valign', 'title',
  'titleclick', 'titledoubleclick',
];
const pickLegend = (l: Obj) => JSON.parse(JSON.stringify(Object.fromEntries(LEGEND_KEYS.filter((k) => l[k] !== undefined).map((k) => [k, l[k]]))));
const rectOf = (r: { x: number; y: number; width: number; height: number } | null | undefined) => (r ? { x: r.x, y: r.y, width: r.width, height: r.height } : null);
const visOf = (t: Obj) => (t.visible === undefined ? 'unset' : t.visible);
const argVis = (v: unknown) => (v === undefined ? 'undefined' : v);

function fixtureMeasure(f: LegendFixture): LegendMeasure {
  const widths = new Map(f.widths.map(([text, style, w]) => [text + '\u0000' + style, w]));
  return (text, font) => {
    const w = widths.get(text + '\u0000' + legendTextStyle(font));
    if (w === undefined) throw new Error(`${f.name}: no width for ${JSON.stringify(text)} in ${legendTextStyle(font)}`);
    return w;
  };
}

/**
 * plots.sanitizeMargins as Plotly writes it: only a negative plot size is
 * corrected, to width-1 / height-1. layout/defaults.ts still keeps a 64px plot
 * area instead (a shared file, outside the legend track), so the fixtures
 * re-apply Plotly's rule to the requested margins, as the generator does. A
 * no-op for every figure with a plot area of at least 64px.
 */
function plotlySanitizeMargins(layout: Obj, fl: { width: number; height: number; margin: { l: number; r: number; t: number; b: number } }) {
  const mi = (layout.margin ?? {}) as Obj;
  const nn = (v: unknown, d: number) => (typeof v === 'number' && v >= 0 ? v : d);
  const m = { l: nn(mi.l, 80), r: nn(mi.r, 80), t: nn(mi.t, 100), b: nn(mi.b, 80) };
  if (fl.width - (m.l + m.r) < 0) {
    const c = (fl.width - 1) / (m.l + m.r);
    m.l = Math.floor(c * m.l);
    m.r = Math.floor(c * m.r);
  }
  if (fl.height - (m.t + m.b) < 0) {
    const c = (fl.height - 1) / (m.t + m.b);
    m.t = Math.floor(c * m.t);
    m.b = Math.floor(c * m.b);
  }
  Object.assign(fl.margin, m);
}

/**
 * One plot call of the fixture as chart.ts runs it: defaults, colour scales,
 * legend traces, legend defaults, then the legends' autoMargin pass together
 * with the colour bars. `initialSize` is the previous call's final size on a
 * replot (Plotly.restyle after a legend click, Plotly.react); `layout`
 * replaces the fixture's layout (a react action).
 */
function plotFixture(f: LegendFixture, data: Obj[], opts: { scrollY?: Record<string, number>; initialSize?: PlotSize; layout?: Obj } = {}) {
  const layout = opts.layout ?? f.layout;
  const fl = supplyLayoutDefaults(layout, { width: layout.width, height: layout.height });
  plotlySanitizeMargins(layout, fl);
  let colorCnt = 0;
  const fd = data.map((t, i) => {
    const full = supplyTraceDefaults(t, i, fl, data.length, colorCnt);
    if (t.visible !== false) colorCnt++;
    return full;
  });
  const colorscales = fd.map((t) => {
    if (t.type === 'heatmap') {
      const z = (t._input.z as number[][]).flat();
      return supplyColorscaleDefaults(t._input, { prefix: 'z', dataMin: Math.min(...z), dataMax: Math.max(...z) });
    }
    if (usesMarkerScale(t)) {
      const c = t._input.marker.color as number[];
      return supplyColorscaleDefaults(t._input.marker, { prefix: 'c', dataMin: Math.min(...c), dataMax: Math.max(...c) });
    }
    return null;
  });
  const traces = fd.map((t, i) => legendTraceFromFull(t, colorscales[i]));
  const lg = supplyLegendsDefaults({ layoutIn: layout, traces, font: fl.font, paper_bgcolor: fl.paper_bgcolor, uirevision: layout.uirevision });
  const m = fl.margin;
  const base = {
    width: fl.width,
    height: fl.height,
    margin: m,
    _size: { l: m.l, r: m.r, t: m.t, b: m.b, w: fl.width - m.l - m.r, h: fl.height - m.t - m.b, p: m.pad },
    separators: fl.separators,
    paper_bgcolor: fl.paper_bgcolor,
  };
  const bars = fd.flatMap((t, index) => {
    const cs = colorscales[index];
    return cs && cs.showscale && t.visible === true ? [{ index, cs, cb: colorbarDefaults(cs.colorbar, fl.font, { width: fl.width, height: fl.height, margin: m }) }] : [];
  });
  const recorded = new Map(f.colorbarPushes ?? []);
  const res = legendsAutoMargin({ width: fl.width, height: fl.height, margin: m }, lg.legends, traces, fixtureMeasure(f), {
    scrollY: opts.scrollY,
    initialSize: opts.initialSize,
    others: (size) => {
      const pushes: MarginPush[] = [];
      const reserved: ReservedMargin[] = [];
      for (const b of bars) {
        // what colorbarPushAt gave in the browser for this size (under node its label widths are estimates)
        const r = recorded.get(b.index + '|' + JSON.stringify(size));
        if (!r) throw new Error(`${f.name}: no recorded colour bar push for trace ${b.index} at ${JSON.stringify(size)}`);
        expect(colorbarPushAt(base, b.cb, size, b.cs).push === null).toBe(r.push === null);
        if (r.push) pushes.push(r.push);
        if (r.reserved) reserved.push(r.reserved);
      }
      return { pushes, reserved };
    },
  });
  return { traces, lg, res };
}

const layoutOf = (layouts: (LegendLayout | null)[], id: string) => layouts.find((l) => l && l.legend._id === id) ?? null;

/** A legend's layout against Plotly's DOM of it (same attribute values). */
function expectDom(l: LegendLayout, dom: Obj) {
  expect(l.transform).toBe(dom.transform);
  expect(l.scrollboxTransform).toBe(dom.scrollbox ?? '');
  expect(rectOf(l.bg)).toEqual(rectOf(dom.bg));
  expect(rectOf(l.clip)).toEqual(rectOf(dom.clip));
  expect(rectOf(l.scrollbar)).toEqual(rectOf(dom.scrollbar));
  if (dom.title) {
    expect(l.title).not.toBeNull();
    const t = l.title!;
    // the title's style also carries its opacity
    expect([t.text, t.x, t.y, t.opacity, `${legendTextStyle(t.font)} opacity: ${t.opacity};`]).toEqual([dom.title.text, +dom.title.x, +dom.title.y, +dom.title.opacity, dom.title.style]);
    expect(rectOf(t.toggle)).toEqual(rectOf(dom.titleToggle));
  } else expect(l.title).toBeNull();
  expect(l.groupTransforms.map((t) => t ?? null)).toEqual(dom.groups.map((g: Obj) => g.transform ?? null));
  const items = dom.groups.flatMap((g: Obj, group: number) => g.items.map((it: Obj) => ({ ...it, group })));
  expect(l.items.map((it) => it.text)).toEqual(items.map((it: Obj) => it.text.text));
  l.items.forEach((it, k) => {
    const d = items[k];
    expect([it.group, it.transform, it.textX, it.textY, it.opacity, legendTextStyle(it.font)]).toEqual([d.group, d.transform ?? '', +d.text.x, +d.text.y, +d.opacity, d.text.style]);
    expect(it.noToggle ? null : rectOf(it.toggle)).toEqual(rectOf(d.toggle));
  });
}

/** What the fixture keeps of the DOM after an action, from our layouts. */
function afterOf(layouts: (LegendLayout | null)[]) {
  return Object.fromEntries(
    layouts
      .filter((l): l is LegendLayout => !!l)
      .map((l) => [
        l.legend._id,
        {
          transform: l.transform,
          scrollbox: l.scrollboxTransform,
          scrollbar: { y: l.scrollbar.y, height: l.scrollbar.height },
          clipY: l.clip.y,
          title: l.title ? String(l.title.opacity) : null,
          items: l.items.map((it) => String(it.opacity)),
        },
      ]),
  );
}

describe('fixtures: multiple legends and group titles vs plotly.js 4.3.1 (bench/gen-fixtures-legend.mjs)', () => {
  it('has the fixtures', () => {
    expect(FIXTURES.length).toBeGreaterThanOrEqual(12);
  });

  for (const f of FIXTURES) {
    describe(f.name, () => {
      it('coerces each legend like fullLayout[legendId]', () => {
        const { traces, lg } = plotFixture(f, structuredClone(f.data));
        expect([lg.showlegend, lg.ids]).toEqual([f.plotly.showlegend, f.plotly.legends]);
        expect(traces.map((t) => t.legend ?? null)).toEqual(f.plotly.fullData.map((t) => t.legend ?? null));
        for (const id of f.plotly.legends) {
          const pl = f.plotly.full[id];
          const ours = lg.byId[id];
          if (!pl) expect([ours, lg.hidden[id]]).toEqual([null, undefined]);
          // a hidden legend: null, and what Plotly keeps of it ({ visible: false, font, bgcolor, bordercolor }) in `hidden`
          else if (pl.visible === false) expect([ours, pickLegend(lg.hidden[id])]).toEqual([null, pickLegend(pl)]);
          else expect(pickLegend(ours!)).toEqual(pickLegend(pl));
        }
      });

      it('sizes the margins and each legend like _size and fullLayout[legendId]._width/_height', () => {
        const { res } = plotFixture(f, structuredClone(f.data));
        expect(res.size).toEqual(f.plotly.size);
        for (const id of f.plotly.legends) {
          const pl = f.plotly.full[id];
          const l = layoutOf(res.layouts, id);
          if (!pl || pl.visible === false || !f.plotly.dom.order.includes(id)) {
            expect(l).toBeNull();
            continue;
          }
          expect([l!.width, l!.height, l!.effHeight, l!.maxHeight, l!.maxWidth, l!.titleWidth, l!.titleHeight]).toEqual([
            pl._width, pl._height, pl._effHeight, pl._maxHeight, pl._maxWidth, pl._titleWidth, pl._titleHeight,
          ]);
        }
      });

      it("places every legend, item and group title like Plotly's DOM", () => {
        const { res } = plotFixture(f, structuredClone(f.data));
        expect(res.layouts.filter((l) => l).map((l) => l!.legend._id)).toEqual(f.plotly.dom.order);
        for (const id of f.plotly.dom.order) expectDom(layoutOf(res.layouts, id)!, f.plotly.dom.legends[id]);
      });

      if (f.clicks.length) {
        it('replays the recorded clicks: events, restyles, visibility and the redrawn legends', () => {
          let data = structuredClone(f.data);
          let layout = f.layout;
          let scrollY: Record<string, number> = {};
          let plotted = plotFixture(f, data, { scrollY });
          const drawnIds = () => plotted.res.layouts.filter((l): l is LegendLayout => !!l).map((l) => l.legend._id);
          // drawLegends: what each drawn legend keeps (draw-time scrollHandler) and how they stack
          const afterDraw = () => {
            scrollY = { ...scrollY, ...legendScrollOffsets(plotted.res.layouts) };
            order = legendStackOrder(order, drawnIds());
          };
          let order: string[] = [];
          afterDraw();
          for (const step of f.clicks) {
            const a = step.action;
            const tag = `${f.name} ${JSON.stringify(a)}`;
            if (a.react) {
              // Plotly.react: new data (and layout), one plot call from the previous final size
              data = structuredClone(a.react.data);
              layout = a.react.layout ?? layout;
              plotted = plotFixture(f, data, { scrollY, initialSize: plotted.res.size, layout });
              afterDraw();
              expect([data.map(visOf), order, afterOf(plotted.res.layouts)], tag).toEqual([step.visible, step.order, step.after]);
              expect(step.events, tag).toEqual([]);
              continue;
            }
            // overlapping legends: the click lands on the legend stacked on top (its events name it)
            const hit = (step.events.find((e) => e.name === 'plotly_legendclick')?.legend as string | undefined) ?? a.legend;
            if (hit !== a.legend) expect(order.indexOf(hit), tag).toBeGreaterThan(order.indexOf(a.legend));
            const l = layoutOf(plotted.res.layouts, hit);
            expect(l, tag).not.toBeNull();
            if (a.wheel !== undefined) {
              // the wheel moves only that legend's scroll box (no restyle)
              if (l!.scroll) {
                const y = legendWheelScroll(l!.scroll, a.wheel);
                const s = legendScrollTo({ width: l!.width, legend: l!.legend, scroll: l!.scroll }, y);
                const want = step.after[a.legend];
                expect([s.scrollboxTransform, s.scrollbar.y, s.scrollbar.height, s.clipY], tag).toEqual([want.scrollbox, want.scrollbar.y, want.scrollbar.height, want.clipY]);
                scrollY = { ...scrollY, [a.legend]: y };
                // drawLegends' scrollHandler moves the drawn legend in place
                Object.assign(l!, { scrollboxTransform: s.scrollboxTransform, scrollbar: s.scrollbar, clip: { ...l!.clip, y: s.clipY } });
                l!.scroll!.y = y;
              }
              expect(step.events, tag).toEqual([]);
              // no replot (Plotly only scrolls)
              expect([data.map(visOf), order, afterOf(plotted.res.layouts)], tag).toEqual([step.visible, step.order, step.after]);
              continue;
            } else {
              let res: { indices: number[]; visible: unknown[] } | null;
              if (a.title) {
                const mode = a.kind === 'dblclick' ? l!.legend.titledoubleclick : l!.legend.titleclick;
                expect(step.events.filter((e) => e.name.startsWith('plotly_legendtitle')).map((e) => e.legendId), tag).toEqual(
                  a.kind === 'dblclick' ? (l!.legend.titleclick ? [a.legend, a.legend] : [a.legend]) : l!.legend.titleclick ? [a.legend] : [],
                );
                res = mode ? handleTitleClick(plotted.traces, mode, a.legend) : null;
              } else {
                const item = l!.items[a.item];
                if (step.missing) {
                  // nothing to click: a group title row without a toggle rect
                  expect([step.missing, item.noToggle], tag).toEqual(['toggle', true]);
                  continue;
                }
                const target = item.trace.groupTitle ? (item.trace as LegendGroupTitleTarget) : item.trace.index;
                // Plotly's events name the item: its trace index (undefined on a group title row), inside g.<legendId>
                for (const e of step.events.filter((e) => e.name === 'plotly_legendclick' || e.name === 'plotly_legenddoubleclick')) {
                  expect([e.curveNumber, e.expandedIndex, e.legend], tag).toEqual(item.trace.groupTitle ? ['undefined', 'undefined', hit] : [item.trace.index, item.trace.index, hit]);
                }
                res = legendItemClick(plotted.traces, target, a.kind === 'dblclick' ? 2 : 1, l!.legend);
              }
              const restyles = step.events.filter((e) => e.name === 'plotly_restyle');
              if (!res) expect(restyles, tag).toEqual([]);
              else {
                // chart.ts guiVisibility; an empty update is Plotly's _guiRestyle(gd, {}, []), i.e. every trace
                const empty = !res.indices.length && !res.visible.length;
                const args = empty ? [{}, data.map((_, i) => i)] : [{ visible: res.visible.map(argVis) }, res.indices];
                expect(restyles.map((e) => e.args), tag).toEqual([args]);
                res.indices.forEach((i, k) => (data[i].visible = res!.visible[k]));
              }
              // a restyle of no trace (or no restyle) does not replot: the legends stay as drawn
              if (!res || visibilityChangesNothing(res)) {
                expect(data.map(visOf), tag).toEqual(step.visible);
                expect([order, afterOf(plotted.res.layouts)], tag).toEqual([step.order, step.after]);
                continue;
              }
            }
            expect(data.map(visOf), tag).toEqual(step.visible);
            // the replot after the restyle starts from the previous final size
            plotted = plotFixture(f, data, { scrollY, initialSize: plotted.res.size, layout });
            afterDraw();
            expect([order, afterOf(plotted.res.layouts)], tag).toEqual([step.order, step.after]);
          }
        });
      }
    });
  }
});

describe('stacked bars default traceorder (legend/defaults.js 121-124)', () => {
  const bars = () => [scatter(0, { type: 'bar' }), scatter(1, { type: 'bar' })];
  it('is reversed with barmode stack, reversed+grouped with a legendgroup', () => {
    expect(defaults(bars(), { barmode: 'stack' }).legend!.traceorder).toBe('reversed');
    expect(defaults(bars(), { barmode: 'group' }).legend!.traceorder).toBe('normal');
    expect(defaults(bars(), { barmode: 'relative' }).legend!.traceorder).toBe('normal');
    const g = bars().map((t) => ({ ...t, legendgroup: 'g' }));
    expect(defaults(g, { barmode: 'stack' }).legend!.traceorder).toBe('reversed+grouped');
  });
  it('applies to histograms (traceIs bar) as well', () => {
    const h = [scatter(0, { type: 'histogram' }), scatter(1, { type: 'histogram' })];
    expect(defaults(h, { barmode: 'stack' }).legend!.traceorder).toBe('reversed');
    expect(defaults(h, { barmode: 'group' }).legend!.traceorder).toBe('normal');
  });
  it('does not apply to scatter traces', () => {
    expect(defaults([scatter(0), scatter(1)], { barmode: 'stack' }).legend!.traceorder).toBe('normal');
  });
});

describe('legend input mutation (cleanLayout + Lib.noneOrAll)', () => {
  it('fills the missing coordinate of layout.legend in place', () => {
    const l: Obj = { legend: { x: 0.5 } };
    const { legend } = defaults([scatter(0), scatter(1)], l);
    expect(l.legend).toEqual({ x: 0.5, y: 1 });
    expect(legend!.y).toBe(1);
    const m: Obj = { legend: { y: 0.3 } };
    defaults([scatter(0), scatter(1)], m);
    expect(m.legend).toEqual({ x: 1.02, y: 0.3 });
  });
  it('rewrites old-style x beyond 3 (Plotly gives {x:1.02, xanchor:left, y:1})', () => {
    const l: Obj = { legend: { x: 5 } };
    defaults([scatter(0), scatter(1)], l);
    expect(l.legend).toEqual({ x: 1.02, xanchor: 'left', y: 1 });
    const m: Obj = { legend: { y: -9, x: 0.2 } };
    defaults([scatter(0), scatter(1)], m);
    expect(m.legend).toEqual({ x: 0.2, y: -0.02, yanchor: 'top' });
  });
  it('leaves a legend with both or neither coordinate alone', () => {
    const l: Obj = { legend: { x: 0.1, y: 0.2 } };
    defaults([scatter(0), scatter(1)], l);
    expect(l.legend).toEqual({ x: 0.1, y: 0.2 });
    const n: Obj = { legend: { bgcolor: 'red' } };
    defaults([scatter(0), scatter(1)], n);
    expect(n.legend).toEqual({ bgcolor: 'red' });
  });
});

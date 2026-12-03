/**
 * Legend port (src/overlay/legend.ts). Expected values come from plotly.js
 * 4.3.1 renders in Chrome (Plotly.newPlot at 700x450, default margins): its
 * fullLayout.legend, _size, the legend DOM, and the text widths Chrome measured,
 * which the fake `measure` below feeds back so the geometry must match
 * Plotly's to the last float. Click expectations were recorded by clicking the
 * legend of a real Plotly plot. Each block names the Plotly function the
 * numbers come from.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_FONT, supplyLayoutDefaults, supplyTraceDefaults } from '../src/layout/defaults';
import { DEFAULT_SCALE, SCALES, supplyColorscaleDefaults } from '../src/layout/colorscale';
import {
  computeLegendLayout,
  getLegendData,
  handleItemClick,
  handleTitleClick,
  legendAutoMargin,
  legendItemClick,
  legendItemStyle,
  legendScrollTo,
  legendTextStyle,
  legendTraceFromFull,
  legendWheelScroll,
  makePointPath,
  supplyLegendDefaults,
  symbolNumber,
  textLineCount,
  type FullLegend,
  type LegendClickTrace,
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

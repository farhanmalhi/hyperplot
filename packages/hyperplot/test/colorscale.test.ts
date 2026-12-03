/**
 * Colorscale + colorbar port. Expected values come from running plotly.js
 * 4.3.1's own source (components/colorscale, components/color,
 * components/colorbar/defaults) in Node, and from Plotly renders in Chrome for
 * the margin push (label widths as Chrome measured them).
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_SCALE,
  LAYOUT_COLORSCALE_DEFAULTS,
  SCALES,
  colorForValue,
  colorscaleLUT,
  flipScale,
  getScale,
  hasColorscale,
  isValidScale,
  makeColorScaleFunc,
  supplyColorscaleDefaults,
  supplyLayoutColorscaleDefaults,
  type FullColorscale,
} from '../src/layout/colorscale';
import {
  COLORBAR_TITLE_PLACEHOLDER,
  applyAutoMargin,
  colorbarDefaults,
  colorbarMarginPush,
  computeColorbar,
  drawColorbar,
  type ColorbarLayout,
  type TextMeasurer,
} from '../src/overlay/colorbar';

const FONT = { family: '"Open Sans", verdana, arial, sans-serif', size: 12, color: '#444' };

const marker = (c: Record<string, unknown>, dataMin: number, dataMax: number, layoutColorscale?: Record<string, unknown>) =>
  supplyColorscaleDefaults(c, { prefix: 'c', dataMin, dataMax, layoutColorscale });
const heatmap = (c: Record<string, unknown>, dataMin: number, dataMax: number) =>
  supplyColorscaleDefaults(c, { prefix: 'z', dataMin, dataMax });

describe('named scales (scales.js)', () => {
  it('has Plotly 4.3.1 names, in order, with exact stops', () => {
    expect(Object.keys(SCALES)).toEqual([
      'Greys', 'YlGnBu', 'Greens', 'YlOrRd', 'Bluered', 'RdBu', 'Reds', 'Blues', 'Picnic',
      'Rainbow', 'Portland', 'Jet', 'Hot', 'Blackbody', 'Earth', 'Electric', 'Viridis', 'Cividis',
    ]);
    expect(SCALES.RdBu).toEqual([
      [0, 'rgb(5,10,172)'], [0.35, 'rgb(106,137,247)'], [0.5, 'rgb(190,190,190)'],
      [0.6, 'rgb(220,170,132)'], [0.7, 'rgb(230,145,90)'], [1, 'rgb(178,10,28)'],
    ]);
    expect(SCALES.Viridis).toHaveLength(17);
    expect(SCALES.Viridis[1]).toEqual([0.06274509803921569, '#48186a']);
    expect(SCALES.Cividis[17]).toEqual([1, 'rgb(255,233,69)']);
  });

  it('defaults to RdBu, and layout.colorscale to Reds / Blues / RdBu', () => {
    expect(DEFAULT_SCALE).toBe(SCALES.RdBu);
    expect(LAYOUT_COLORSCALE_DEFAULTS).toEqual({ sequential: SCALES.Reds, sequentialminus: SCALES.Blues, diverging: SCALES.RdBu });
    expect(supplyLayoutColorscaleDefaults({ sequential: 'Viridis', diverging: 'nope' })).toEqual({
      sequential: SCALES.Viridis,
      sequentialminus: SCALES.Blues,
      diverging: SCALES.RdBu,
    });
  });

  it('resolves names (case-sensitive), JSON strings and arrays like scales.get', () => {
    expect(getScale('Viridis')).toEqual(SCALES.Viridis);
    expect(getScale('viridis')).toEqual(SCALES.RdBu);
    expect(getScale(undefined)).toEqual(SCALES.RdBu);
    expect(getScale(JSON.stringify(JSON.stringify([[0, '#000'], [1, '#fff']])))).toEqual([[0, '#000'], [1, '#fff']]);
    expect(getScale([['0', '#000'], ['1', '#f00']])).toEqual([[0, '#000'], [1, '#f00']]);
    // not starting at 0 / not ending at 1 / decreasing / bad colour
    expect(getScale([[0.1, '#000'], [1, '#f00']])).toEqual(SCALES.RdBu);
    expect(getScale([[0, '#000'], [0.5, '#f00']])).toEqual(SCALES.RdBu);
    expect(getScale([[0, '#000'], [0.6, '#0f0'], [0.4, '#00f'], [1, '#f00']])).toEqual(SCALES.RdBu);
    expect(getScale([[0, '#000'], [1, 'notacolor']])).toEqual(SCALES.RdBu);
    expect(isValidScale('Jet')).toBe(true);
    expect(isValidScale([[0, '#000']])).toBe(false);
    expect(flipScale([[0, 'a'], [0.25, 'b'], [1, 'c']])).toEqual([[0, 'c'], [0.75, 'b'], [1, 'a']]);
  });

  it('hasColorscale gates marker colorscale handling', () => {
    expect(hasColorscale({ color: ['red', 2] })).toBe(true);
    expect(hasColorscale({ color: 'red' })).toBe(false);
    expect(hasColorscale({ color: 'red', colorbar: {} })).toBe(true);
    expect(hasColorscale({ cmin: 0, cmax: 1 })).toBe(true);
    expect(hasColorscale({ colorscale: 'Hot' })).toBe(true);
    expect(hasColorscale(undefined)).toBe(false);
  });
});

describe('supplyColorscaleDefaults (defaults.js + calc.js)', () => {
  it('markers: autocolorscale picks layout.colorscale by the sign of the range', () => {
    expect(marker({}, 1, 3)).toMatchObject({ colorscale: SCALES.Reds, min: 1, max: 3, auto: true, autocolorscale: true, showscale: false });
    expect(marker({}, -2, -1).colorscale).toEqual(SCALES.Blues);
    expect(marker({}, -1, 2).colorscale).toEqual(SCALES.RdBu);
    expect(marker({}, 1, 2, { sequential: 'Viridis' }).colorscale).toEqual(SCALES.Viridis);
    // an invalid scale keeps autocolorscale on; a valid one turns it off
    expect(marker({ colorscale: 'bogus' }, 1, 2)).toMatchObject({ colorscale: SCALES.Reds, autocolorscale: true });
    expect(marker({ colorscale: 'Greys' }, 1, 2)).toMatchObject({ colorscale: SCALES.Greys, autocolorscale: false });
  });

  it('markers: giving marker.colorbar turns showscale on', () => {
    const f = marker({ colorbar: { thickness: 20 } }, 1, 2);
    expect(f.showscale).toBe(true);
    expect(f.colorbar).toEqual({ thickness: 20 });
    expect(marker({ colorbar: {}, showscale: false }, 1, 2).showscale).toBe(false);
  });

  it('heatmap: RdBu without autocolorscale, showscale on', () => {
    expect(heatmap({}, 1, 2)).toMatchObject({ colorscale: SCALES.RdBu, autocolorscale: false, showscale: true });
    expect(heatmap({}, -5, -1).colorscale).toEqual(SCALES.RdBu);
    expect(heatmap({ autocolorscale: true }, -5, -1).colorscale).toEqual(SCALES.Blues);
  });

  it('cauto: explicit cmin < cmax wins, otherwise the data range', () => {
    expect(marker({ cmin: 0, cmax: 10 }, 2, 3)).toMatchObject({ min: 0, max: 10, auto: false });
    expect(marker({ cmin: 10, cmax: 0 }, 2, 3)).toMatchObject({ min: 2, max: 3, auto: true });
    expect(marker({ cauto: true, cmin: 0, cmax: 10 }, 2, 3)).toMatchObject({ min: 2, max: 3, auto: true });
    expect(marker({ cauto: false, cmax: 10 }, 2, 3)).toMatchObject({ min: 2, max: 10, auto: false });
    // forced cauto: false keeps a reversed domain
    expect(marker({ cauto: false, cmin: 10, cmax: 0 }, 2, 3)).toMatchObject({ min: 10, max: 0 });
    // Plotly compares raw inputs: '2' < '10' is false for strings
    expect(marker({ cmin: '2', cmax: '10' }, 1, 3)).toMatchObject({ min: 1, max: 3, auto: true });
    expect(heatmap({ zmin: 0, zmax: 4 }, 1, 3)).toMatchObject({ min: 0, max: 4, auto: false });
  });

  it('cmid makes the auto range symmetric (only while auto)', () => {
    expect(marker({ cmid: 0 }, 1, 3)).toMatchObject({ min: -3, max: 3, mid: 0, colorscale: SCALES.RdBu });
    expect(marker({ cmid: 10 }, 1, 3)).toMatchObject({ min: 1, max: 19, mid: 10, colorscale: SCALES.Reds });
    expect(heatmap({ zmin: 0, zmax: 4, zmid: 1 }, 1, 3)).toMatchObject({ min: 0, max: 4, mid: undefined });
  });

  it('widens a constant range by 0.5 each way; no numeric data gives [-0.5, 0.5]', () => {
    expect(heatmap({}, 5, 5)).toMatchObject({ min: 4.5, max: 5.5 });
    expect(marker({}, Infinity, -Infinity)).toMatchObject({ min: -0.5, max: 0.5, colorscale: SCALES.RdBu });
  });

  it('reversescale flips the mapped scale but not the stored colorscale', () => {
    const f = heatmap({ reversescale: true, colorscale: 'Viridis' }, 0, 1);
    expect(f.colorscale).toEqual(SCALES.Viridis);
    expect(f.scale[0]).toEqual([0, '#fde725']);
    expect(f.scale[16]).toEqual([1, '#440154']);
  });
});

describe('value to colour (helpers.makeColorScaleFunc)', () => {
  it('interpolates in sRGB 0-255 and clamps, like Plotly', () => {
    const f = heatmap({ colorscale: 'RdBu' }, 0, 10);
    expect([-1, 0, 1.75, 3.5, 5, 6.5, 8, 10, 11].map((v) => colorForValue(f, v))).toEqual([
      'rgb(5, 10, 172)', 'rgb(5, 10, 172)', 'rgb(56, 74, 210)', 'rgb(106, 137, 247)', 'rgb(190, 190, 190)',
      'rgb(225, 158, 111)', 'rgb(213, 100, 69)', 'rgb(178, 10, 28)', 'rgb(178, 10, 28)',
    ]);
    const r = heatmap({ colorscale: 'Viridis', reversescale: true }, -2, 2);
    expect([-2, -1, 0, 0.3, 2].map((v) => colorForValue(r, v))).toEqual([
      'rgb(253, 231, 37)', 'rgb(93, 200, 99)', 'rgb(33, 145, 140)', 'rgb(39, 126, 142)', 'rgb(68, 1, 84)',
    ]);
  });

  it('interpolates alpha and formats it with 2 decimals', () => {
    const f = heatmap({ colorscale: [[0, 'rgba(0,0,255,0.5)'], [1, 'rgb(255,0,0)']] }, 0, 1);
    expect([0, 0.25, 0.5, 1].map((v) => colorForValue(f, v))).toEqual([
      'rgba(0, 0, 255, 0.5)', 'rgba(64, 0, 191, 0.63)', 'rgba(128, 0, 128, 0.75)', 'rgb(255, 0, 0)',
    ]);
  });

  it('jumps at duplicate stops (d3 bisectRight)', () => {
    const f = heatmap({ colorscale: [[0, '#000'], [0.5, '#f00'], [0.5, '#00f'], [1, '#fff']] }, 0, 1);
    expect([0.49, 0.5, 0.51].map((v) => colorForValue(f, v))).toEqual(['rgb(250, 0, 0)', 'rgb(0, 0, 255)', 'rgb(5, 5, 255)']);
  });

  it('passes colour strings through and maps junk to defaultLine', () => {
    const fn = makeColorScaleFunc(heatmap({}, 0, 1));
    expect(fn('#abcdef')).toBe('#abcdef');
    expect(fn('nope')).toBe('#444');
    expect(fn(null)).toBe('#444');
  });
});

describe('colorscaleLUT', () => {
  const at = (lut: Uint8Array, i: number) => Array.from(lut.slice(i * 4, i * 4 + 4));

  it('starts and ends on the first and last stop', () => {
    for (const name of Object.keys(SCALES) as (keyof typeof SCALES)[]) {
      const lut = colorscaleLUT(SCALES[name]);
      expect(lut).toHaveLength(256 * 4);
      const first = makeColorScaleFunc({ scale: SCALES[name], min: 0, max: 1 })(0);
      const last = makeColorScaleFunc({ scale: SCALES[name], min: 0, max: 1 })(1);
      expect(`rgb(${at(lut, 0).slice(0, 3).join(', ')})`).toBe(first);
      expect(`rgb(${at(lut, 255).slice(0, 3).join(', ')})`).toBe(last);
    }
  });

  it('matches Plotly at interior samples', () => {
    const lut = colorscaleLUT(SCALES.Jet, 256, 'heatmap');
    const want = [[0, 0, 131, 255], [0, 60, 170, 255], [3, 158, 213, 255], [22, 255, 238, 255], [132, 255, 126, 255], [252, 93, 0, 255], [128, 0, 0, 255]];
    expect([0, 32, 64, 100, 128, 200, 255].map((i) => at(lut, i))).toEqual(want);
    // reversed scale = flipped LUT
    const rev = colorscaleLUT(flipScale(SCALES.Jet));
    expect(at(rev, 0)).toEqual([128, 0, 0, 255]);
    expect(at(rev, 255)).toEqual([0, 0, 131, 255]);
  });

  it('reproduces both Plotly rounding paths', () => {
    // reversed RdBu at 6/16 interpolates blue to 121.49999999999999: heatmap pixels
    // round it down, colour strings snap it to 121.5 and round up
    const s = flipScale(SCALES.RdBu);
    expect(at(colorscaleLUT(s, 17, 'heatmap'), 6)).toEqual([223, 164, 121, 255]);
    expect(at(colorscaleLUT(s, 17), 6)).toEqual([223, 164, 122, 255]);
    const a = colorscaleLUT([[0, 'rgba(0,0,255,0.5)'], [1, 'rgb(255,0,0)']], 5);
    expect(at(a, 0)).toEqual([0, 0, 255, 128]);
    expect(at(a, 4)).toEqual([255, 0, 0, 255]);
  });
});

describe('colorbarDefaults (colorbar/defaults.js)', () => {
  it('vertical defaults', () => {
    const cb = colorbarDefaults(undefined, FONT);
    expect(cb).toMatchObject({
      orientation: 'v', thicknessmode: 'pixels', thickness: 30, lenmode: 'fraction', len: 1,
      x: 1.02, y: 0.5, xref: 'paper', yref: 'paper', xanchor: 'left', yanchor: 'middle', xpad: 10, ypad: 10,
      outlinecolor: '#444', outlinewidth: 1, bordercolor: '#444', borderwidth: 0, bgcolor: 'rgba(0,0,0,0)',
      tickmode: 'auto', nticks: 0, ticks: '', ticklabelposition: 'outside', ticklabeloverflow: 'hide past div',
      showticklabels: true, tickangle: 'auto', tickformat: '', exponentformat: 'B', showexponent: 'all',
      minexponent: 3, separatethousands: false, ticklabelstep: 1, tickprefix: '', ticksuffix: '',
      tickfont: FONT,
      title: { text: COLORBAR_TITLE_PLACEHOLDER, side: 'top', font: { ...FONT, size: 14 } },
    });
  });

  it('orientation, refs and modes change the dependent defaults', () => {
    expect(colorbarDefaults({ orientation: 'h' }, FONT)).toMatchObject({ x: 0.5, y: 1.02, xanchor: 'center', yanchor: 'bottom', title: { side: 'right' } });
    expect(colorbarDefaults({ xref: 'container' }, FONT)).toMatchObject({ x: 1, xanchor: 'right' });
    expect(colorbarDefaults({ orientation: 'h', yref: 'container' }, FONT)).toMatchObject({ y: 1, yanchor: 'top' });
    const f = colorbarDefaults({ thicknessmode: 'fraction', lenmode: 'pixels' }, FONT);
    expect(f.thickness).toBeCloseTo(30 / 540, 15);
    expect(f.len).toBe(270);
    expect(colorbarDefaults({ x: 5 }, FONT).x).toBe(1.02);
  });

  it('tick settings imply tick modes like Plotly', () => {
    expect(colorbarDefaults({ ticklen: 3 }, FONT)).toMatchObject({ ticks: 'outside', ticklen: 3 });
    expect(colorbarDefaults({ ticklen: 0 }, FONT).ticks).toBe('');
    expect(colorbarDefaults({ tickcolor: 'nope' }, FONT)).toMatchObject({ ticks: 'outside', tickcolor: '#444' });
    expect(colorbarDefaults({ tickvals: [1, 2], ticktext: ['a', 'b'] }, FONT)).toMatchObject({ tickmode: 'array', tickvals: [1, 2], ticktext: ['a', 'b'] });
    expect(colorbarDefaults({ tickmode: 'array' }, FONT).tickmode).toBe('auto');
    expect(colorbarDefaults({ dtick: 0.5, tick0: '0.25' }, FONT)).toMatchObject({ tickmode: 'linear', dtick: 0.5, tick0: 0.25 });
    expect(colorbarDefaults({ tickmode: 'linear', dtick: -1 }, FONT)).toMatchObject({ dtick: 1, tick0: 0 });
    expect(colorbarDefaults({ ticklabelposition: 'inside' }, FONT)).toMatchObject({ ticklabeloverflow: 'hide past domain', tickfont: { color: 'rgb(255, 255, 255)' } });
    expect(colorbarDefaults({ tickangle: 270 }, FONT).tickangle).toBe(-90);
    expect(colorbarDefaults({ tickfont: { size: 20 } }, FONT).title.font.size).toBe(24);
    expect(colorbarDefaults({ title: 'string titles are ignored' }, FONT).title.text).toBe(COLORBAR_TITLE_PLACEHOLDER);
    expect(colorbarDefaults({ title: { text: 5 } }, FONT).title.text).toBe('5');
  });
});

// widest tick label as Chrome measured it in Plotly's own render
const fixedWidth = (w: number): TextMeasurer => (_t, font, kind) =>
  kind === 'label' ? { width: w, ascent: font.size, descent: font.size * 0.25 } : { width: 8, ascent: 14, descent: 3 };

function figure(width = 700, height = 450, margin = { l: 80, r: 80, t: 100, b: 80 }): ColorbarLayout {
  return {
    width,
    height,
    margin: { ...margin, pad: 0, autoexpand: true },
    separators: '.,',
    _size: { ...margin, w: width - margin.l - margin.r, h: height - margin.t - margin.b, p: 0 },
  };
}
const range = (min: number, max: number) => ({ min, max });

describe('colorbarMarginPush (plots.autoMargin)', () => {
  it('grows the right margin for a default vertical bar as Plotly does', () => {
    const fl = figure();
    const cb = colorbarDefaults(undefined, FONT, fl);
    // Plotly: labels 0..8 (7.63px wide) -> _size.r 81; the bar itself is laid out before that last 1px move
    const a = colorbarMarginPush(fl, cb, 7.6328125, range(0, 8));
    expect(a.size).toEqual({ l: 80, r: 81, t: 100, b: 80, w: 539, h: 270, p: 0 });
    expect(a.r).toBe(1);
    expect(a.colorbarSize).toMatchObject({ r: 80, w: 540 });
    expect(a.push).toEqual({ l: 0, r: a.outerThickness, t: 0, b: 0, x: 1.02, yt: 1, yb: 0 });
    expect(a.outerThickness).toBeCloseTo(58.6328125, 9);
    expect(colorbarMarginPush(fl, cb, 15.2578125, range(0, 50)).size.r).toBe(89);
    expect(colorbarMarginPush(fl, cb, 29.7421875, range(0, 3e6)).size.r).toBe(103);
  });

  it('matches Plotly for small figures, left bars and horizontal bars', () => {
    const small = figure(400, 300, { l: 80, r: 10, t: 100, b: 80 });
    expect(colorbarMarginPush(small, colorbarDefaults(undefined, FONT, small), 79.5859375, range(-123456.789, 98765.4321)).size).toMatchObject({ r: 144, w: 176 });
    const fl = figure();
    const left = colorbarDefaults({ x: -0.15, xanchor: 'right', len: 0.5, y: 0.2, yanchor: 'bottom' }, FONT, fl);
    expect(colorbarMarginPush(fl, left, 7.6328125, range(0, 8)).size).toMatchObject({ l: 142, r: 80, w: 478 });
    // horizontal: the estimate is the label height (14.5px for 12px text in Chrome)
    const h = colorbarDefaults({ orientation: 'h' }, FONT, fl);
    expect(colorbarMarginPush(fl, h, 14.5, range(0, 8)).size).toMatchObject({ t: 115, h: 255, r: 80 });
  });

  it('container-referenced bars reserve margin instead of pushing', () => {
    const fl = figure();
    const r = colorbarMarginPush(fl, colorbarDefaults({ xref: 'container' }, FONT, fl), 7.6328125, range(0, 8));
    expect(r.push).toBeNull();
    expect(r.reserved).toHaveProperty('r');
    expect(r.size).toMatchObject({ l: 80, r: 80, t: 100, b: 80 });
  });

  it('respects margin.autoexpand: false', () => {
    const fl = figure();
    fl.margin!.autoexpand = false;
    expect(colorbarMarginPush(fl, colorbarDefaults(undefined, FONT, fl), 30, range(0, 8)).r).toBe(0);
  });

  it('applyAutoMargin combines several pushes', () => {
    const fl = figure();
    const cb = colorbarDefaults(undefined, FONT, fl);
    const one = colorbarMarginPush(fl, cb, 7.6328125, range(0, 8)).push!;
    const wide = colorbarMarginPush(fl, cb, 29.7421875, range(0, 3e6)).push!;
    expect(applyAutoMargin({ width: 700, height: 450, margin: fl.margin! }, [one, wide]).r).toBe(103);
  });
});

describe('computeColorbar geometry (colorbar/draw.js)', () => {
  it('places the default vertical bar where Plotly does', () => {
    const fl = figure();
    const cb = colorbarDefaults(undefined, FONT, fl);
    const g = computeColorbar(fl, cb, [0, 8], fixedWidth(7.6328125), 'cb0');
    // values read back from Plotly's DOM for the same figure
    expect(g.gTransform).toBe('translate(80,100)');
    expect(g.bg).toEqual({ x: 550.5, y: 0, width: 58.6328125, height: 271 });
    expect(g.fillsTransform).toBe('translate(0,10)');
    expect(g.fill).toEqual({ x: 561, y: 0, width: 30, height: 250 });
    expect(g.outline).toEqual({ x: 561, y: 10, width: 30, height: 250 });
    expect(g.axisTransform).toBe('translate(0,-100)');
    expect(g.labels.map((l) => [l.text, l.x, l.anchor, l.transform])).toEqual([
      ['0', 594.4, 'start', 'translate(0,360)'],
      ['2', 594.4, 'start', 'translate(0,297.5)'],
      ['4', 594.4, 'start', 'translate(0,235)'],
      ['6', 594.4, 'start', 'translate(0,172.5)'],
      ['8', 594.4, 'start', 'translate(0,109.99999999999999)'],
    ]);
    // Plotly writes y="4.199999999999999" (12 * MID_SHIFT)
    expect(g.labels[0].y).toBe(4.199999999999999);
    expect(g.tickTransforms).toEqual([]);
    expect(g.title).toBeNull();
  });

  it('draws ticks, prefixes and the title like Plotly', () => {
    const fl = figure();
    const cb = colorbarDefaults({ ticks: 'outside', ticklen: 6, tickprefix: '$', title: { text: 'T' } }, FONT, fl);
    const g = computeColorbar(fl, cb, [0, 8], fixedWidth(10), 'cb0');
    expect(g.tickPath).toBe('M591,0h6');
    expect(g.labels.map((l) => l.text)).toEqual(['$0', '$2', '$4', '$6', '$8']);
    expect(g.labels[0].x).toBeCloseTo(599.4, 10);
    expect(g.title).toMatchObject({ cls: 'ycb0title', text: 'T', anchor: 'start', groupTransform: 'translate(-0.5,-0.5)' });
    expect(g.title!.x).toBeCloseTo(10 + 80 + 540 * 1.02, 10);
  });
});

// ---------------------------------------------------------------- drawColorbar on a minimal DOM

class FakeEl {
  tagName: string;
  attrs = new Map<string, string>();
  children: FakeEl[] = [];
  parentNode: FakeEl | null = null;
  textContent = '';
  ownerSVGElement = null;
  isConnected = false;
  constructor(tag: string) {
    this.tagName = tag;
  }
  setAttribute(k: string, v: string) {
    this.attrs.set(k, String(v));
  }
  getAttribute(k: string) {
    return this.attrs.get(k) ?? null;
  }
  get id() {
    return this.getAttribute('id') ?? '';
  }
  get classList() {
    const cls = (this.getAttribute('class') ?? '').split(/\s+/);
    return { contains: (c: string) => cls.includes(c) };
  }
  get firstChild() {
    return this.children[0] ?? null;
  }
  appendChild(c: FakeEl) {
    c.parentNode?.removeChild(c);
    c.parentNode = this;
    this.children.push(c);
    return c;
  }
  insertBefore(c: FakeEl, ref: FakeEl | null) {
    c.parentNode = this;
    const i = ref ? this.children.indexOf(ref) : -1;
    if (i < 0) this.children.push(c);
    else this.children.splice(i, 0, c);
    return c;
  }
  removeChild(c: FakeEl) {
    this.children = this.children.filter((x) => x !== c);
    c.parentNode = null;
  }
  remove() {
    this.parentNode?.removeChild(this);
  }
  all(): FakeEl[] {
    return this.children.flatMap((c) => [c, ...c.all()]);
  }
}

describe('drawColorbar', () => {
  const g0 = globalThis as { document?: unknown };
  const saved = g0.document;
  afterEach(() => {
    g0.document = saved;
  });

  it('builds Plotly’s element tree with a gradient fill', () => {
    g0.document = { createElementNS: (_ns: string, tag: string) => new FakeEl(tag), createElement: () => ({ getContext: () => null }) };
    const parent = new FakeEl('g');
    const fl = figure();
    const full = heatmap({ colorscale: 'Viridis', reversescale: true }, 0, 8) as FullColorscale;
    const cb = colorbarDefaults(full.colorbar, FONT, fl);
    const res = drawColorbar(parent as unknown as SVGGElement, fl, cb, full, { id: 'cbhp-0' });
    const bar = parent.children.find((c) => c.tagName === 'g')!;
    expect(bar.getAttribute('class')).toBe('cbhp-0 colorbar');
    expect(bar.children.map((c) => `${c.tagName}.${c.getAttribute('class')}`)).toEqual([
      'rect.cbbg', 'g.cbfills', 'g.cblines', 'g.cbaxis crisp', 'g.cbtitleunshift', 'rect.cboutline',
    ]);
    const fill = bar.all().find((e) => e.getAttribute('class') === 'cbfill gradient_filled')!;
    const gradId = /url\(#([^)]+)\)/.exec(fill.getAttribute('style')!)![1];
    const grad = parent.all().find((e) => e.tagName === 'linearGradient')!;
    expect(grad.id).toBe(gradId);
    expect([grad.getAttribute('x1'), grad.getAttribute('y1'), grad.getAttribute('x2'), grad.getAttribute('y2')]).toEqual(['0', '1', '0', '0']);
    const stops = grad.children.map((s) => [s.getAttribute('offset'), s.getAttribute('stop-color')]);
    expect(stops[0]).toEqual(['0%', 'rgb(253, 231, 37)']);
    expect(stops[1]).toEqual(['5.882353%', 'rgb(216, 226, 25)']);
    expect(stops[16]).toEqual(['100%', 'rgb(68, 1, 84)']);
    const labels = bar.all().filter((e) => e.tagName === 'text').map((t) => t.textContent);
    expect(labels).toEqual(['0', '2', '4', '6', '8']);
    expect(res.labels).toHaveLength(5);
    // redraw replaces the old bar instead of stacking another
    drawColorbar(parent as unknown as SVGGElement, fl, cb, full, { id: 'cbhp-0' });
    expect(parent.children.filter((c) => c.getAttribute('class') === 'cbhp-0 colorbar')).toHaveLength(1);
    expect(parent.all().filter((e) => e.tagName === 'linearGradient')).toHaveLength(1);
  });
});

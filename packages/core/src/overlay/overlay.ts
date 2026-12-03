/**
 * Thin SVG layers around the GPU canvas: background, grid, zero lines, tick
 * labels and titles below; zoom box, hover label and the drag surface above.
 * Never holds per-point nodes. Class names follow Plotly's so apps and e2e
 * tests that query `.xtick`, `.nsewdrag` or `.hovertext` keep working.
 */
import type { FullAxis, FullLayout } from '../layout/defaults';
import { calcTickValues, prepTicks, tickText } from '../layout/ticks';

const SVGNS = 'http://www.w3.org/2000/svg';
const CAP_SHIFT = 0.7;
const MID_SHIFT = 0.35;
const HOVERARROWSIZE = 6;
const HOVERTEXTPAD = 3;
const HOVERFONT = 'Arial, sans-serif';
const HOVERFONTSIZE = 13;

function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}, parent?: Element) {
  const e = document.createElementNS(SVGNS, tag);
  for (const k in attrs) e.setAttribute(k, String(attrs[k]));
  if (parent) parent.appendChild(e);
  return e;
}

function setAttrs(e: Element, attrs: Record<string, string | number>) {
  for (const k in attrs) e.setAttribute(k, String(attrs[k]));
}

/** Plotly labels may contain <sup> (power exponents); render it as tspans. */
function setLabel(t: SVGTextElement, s: string) {
  if (t.getAttribute('data-unformatted') === s) return;
  t.setAttribute('data-unformatted', s);
  const m = /^(.*)<sup>(.*)<\/sup>$/.exec(s);
  if (!m) {
    t.textContent = s;
    return;
  }
  t.textContent = m[1];
  const sup = el('tspan', { 'font-size': '70%', dy: '-0.6em' }, t);
  sup.textContent = m[2];
}

function fontAttrs(f: { family: string; size: number; color: string }) {
  return { 'font-family': f.family, 'font-size': `${f.size}px`, fill: f.color, style: 'white-space: pre;' };
}

export interface HoverLabelSpec {
  /** CSS px relative to the paper (graph div) */
  x: number;
  y: number;
  text: string;
  name?: string;
  bgcolor: string;
  bordercolor: string;
  fontcolor: string;
}

export class Overlay {
  readonly container: HTMLDivElement;
  readonly svgContainer: HTMLDivElement;
  readonly canvas: HTMLCanvasElement;
  readonly bg: SVGSVGElement;
  readonly top: SVGSVGElement;
  readonly drag: SVGRectElement;
  private plotBg: SVGRectElement;
  private gridX: SVGGElement;
  private gridY: SVGGElement;
  private zeroX: SVGPathElement;
  private zeroY: SVGPathElement;
  private ticksX: SVGGElement;
  private ticksY: SVGGElement;
  private labelsX: SVGGElement;
  private labelsY: SVGGElement;
  private lineX: SVGPathElement;
  private lineY: SVGPathElement;
  private titleX: SVGTextElement;
  private titleY: SVGTextElement;
  private title: SVGTextElement;
  private zoomLayer: SVGGElement;
  private hoverLayer: SVGGElement;
  private labelPool = new Map<string, SVGTextElement[]>();

  constructor(gd: HTMLElement) {
    this.container = document.createElement('div');
    this.container.className = 'plot-container plotly';
    // like Plotly: the plot container always fills the graph div
    this.container.style.width = '100%';
    this.container.style.height = '100%';
    this.svgContainer = document.createElement('div');
    this.svgContainer.className = 'svg-container';
    this.svgContainer.style.position = 'relative';
    this.container.appendChild(this.svgContainer);

    this.bg = el('svg', { class: 'main-svg', xmlns: SVGNS });
    this.bg.style.position = 'absolute';
    this.bg.style.top = '0';
    this.bg.style.left = '0';
    this.bg.style.pointerEvents = 'none';
    const bglayer = el('g', { class: 'bglayer' }, this.bg);
    this.plotBg = el('rect', { class: 'bg' }, bglayer);
    const cartesian = el('g', { class: 'cartesianlayer' }, this.bg);
    const sub = el('g', { class: 'subplot xy' }, cartesian);
    const grid = el('g', { class: 'gridlayer' }, sub);
    this.gridX = el('g', { class: 'x' }, grid);
    this.gridY = el('g', { class: 'y' }, grid);
    const zl = el('g', { class: 'zerolinelayer' }, sub);
    this.zeroX = el('path', { class: 'xzl zl crisp' }, zl);
    this.zeroY = el('path', { class: 'yzl zl crisp' }, zl);
    const axAbove = el('g', { class: 'xaxislayer-above' }, sub);
    this.ticksX = el('g', { class: 'xticks' }, axAbove);
    this.labelsX = el('g', { class: 'xticklabels' }, axAbove);
    const ayAbove = el('g', { class: 'yaxislayer-above' }, sub);
    this.ticksY = el('g', { class: 'yticks' }, ayAbove);
    this.labelsY = el('g', { class: 'yticklabels' }, ayAbove);
    const lines = el('g', { class: 'overlines-above' }, sub);
    this.lineX = el('path', { class: 'xlines-above crisp' }, lines);
    this.lineY = el('path', { class: 'ylines-above crisp' }, lines);
    const infolayer = el('g', { class: 'infolayer' }, this.bg);
    // title.y/yanchor 'auto' resolve to no vertical shift in Plotly (baseline at margin.t / 2)
    this.title = el('text', { class: 'gtitle', 'text-anchor': 'middle', dy: '0em' }, infolayer);
    this.titleX = el('text', { class: 'xtitle', 'text-anchor': 'middle' }, infolayer);
    this.titleY = el('text', { class: 'ytitle', 'text-anchor': 'middle' }, infolayer);

    this.canvas = document.createElement('canvas');
    this.canvas.className = 'hp-gl';
    Object.assign(this.canvas.style, { position: 'absolute', top: '0', left: '0', pointerEvents: 'none' });

    this.top = el('svg', { class: 'main-svg', xmlns: SVGNS });
    Object.assign(this.top.style, { position: 'absolute', top: '0', left: '0', background: 'rgba(0, 0, 0, 0)' });
    const draglayer = el('g', { class: 'draglayer cursor-crosshair' }, this.top);
    const xy = el('g', { class: 'xy' }, draglayer);
    this.drag = el('rect', { class: 'nsewdrag drag', 'data-subplot': 'xy', fill: 'transparent', 'stroke-width': 0 }, xy);
    this.drag.style.pointerEvents = 'all';
    this.drag.style.cursor = 'crosshair';
    this.zoomLayer = el('g', { class: 'zoomlayer' }, this.top);
    this.hoverLayer = el('g', { class: 'hoverlayer' }, this.top);

    this.svgContainer.append(this.bg, this.canvas, this.top);
    gd.appendChild(this.container);
  }

  /** Static geometry: sizes, backgrounds, titles. */
  layout(fl: FullLayout, container: { width: string; height: string } = { width: `${fl.width}px`, height: `${fl.height}px` }) {
    const { width: W, height: H } = fl;
    Object.assign(this.svgContainer.style, container);
    for (const svg of [this.bg, this.top]) setAttrs(svg, { width: W, height: H });
    this.bg.style.background = fl.paper_bgcolor;
    Object.assign(this.canvas.style, { width: `${W}px`, height: `${H}px` });
    const s = fl._size;
    setAttrs(this.plotBg, { x: s.l, y: s.t, width: s.w, height: s.h, style: `fill: ${fl.plot_bgcolor}; fill-opacity: 1; stroke-width: 0;` });
    setAttrs(this.drag, { x: s.l, y: s.t, width: s.w, height: s.h });

    this.title.textContent = fl.title.text;
    setAttrs(this.title, { x: W / 2, y: s.t / 2, ...fontAttrs(fl.title.font), opacity: fl.title.text ? 1 : 0 });
  }

  /** Ticks, grid, zero lines and axis titles for the current ranges. */
  axes(fl: FullLayout) {
    const xa = fl.xaxis;
    const ya = fl.yaxis;
    const s = fl._size;
    for (const ax of [xa, ya]) prepTicks(ax);
    this.drawAxis(xa, ya, s);
    this.drawAxis(ya, xa, s);
  }

  private drawAxis(ax: FullAxis, counter: FullAxis, s: FullLayout['_size']) {
    const isX = ax._id === 'x';
    const vals = calcTickValues(ax);
    const showZero =
      ax.range[0] * ax.range[1] <= 0 && ax.zeroline && clipEnds(ax, 0);
    const gridVals = ax.showgrid ? vals.filter((v) => clipEnds(ax, v) && !(showZero && v === 0)) : [];

    // grid
    const gridG = isX ? this.gridX : this.gridY;
    const gridPath = gridVals
      .map((v) => {
        const p = ax._offset + ax.l2p(v);
        return isX ? `M${p},${counter._offset}v${counter._length}` : `M${counter._offset},${p}h${counter._length}`;
      })
      .join('');
    let gp = gridG.firstChild as SVGPathElement | null;
    if (!gp) gp = el('path', { class: `${ax._id}grid crisp` }, gridG);
    setAttrs(gp, { d: gridPath, style: `stroke: ${ax.gridcolor}; stroke-opacity: 1; stroke-width: ${ax.gridwidth}px; fill: none;` });

    // zero line
    const zl = isX ? this.zeroX : this.zeroY;
    if (showZero) {
      const p = ax._offset + ax.l2p(0);
      setAttrs(zl, {
        d: isX ? `M${p},${counter._offset}v${counter._length}` : `M${counter._offset},${p}h${counter._length}`,
        style: `stroke: ${ax.zerolinecolor}; stroke-opacity: 1; stroke-width: ${ax.zerolinewidth}px;`,
      });
    } else zl.setAttribute('d', '');

    // axis line
    const mainLine = isX ? this.lineX : this.lineY;
    const linePos = isX ? counter._offset + counter._length : counter._offset;
    if (ax.showline) {
      setAttrs(mainLine, {
        d: isX ? `M${ax._offset},${linePos + ax.linewidth / 2}h${ax._length}` : `M${linePos - ax.linewidth / 2},${ax._offset}v${ax._length}`,
        style: `stroke: ${ax.linecolor}; stroke-opacity: 1; stroke-width: ${ax.linewidth}px; fill: none;`,
      });
    } else mainLine.setAttribute('d', '');

    // tick marks
    const tickG = isX ? this.ticksX : this.ticksY;
    let tp = tickG.firstChild as SVGPathElement | null;
    if (!tp) tp = el('path', { class: `${ax._id}tick ticks crisp` }, tickG);
    if (ax.ticks) {
      const sign = ax.ticks === 'outside' ? 1 : -1;
      const len = ax.ticklen * sign;
      const d = vals
        .map((v) => {
          const p = ax._offset + ax.l2p(v);
          return isX ? `M${p},${linePos}v${len}` : `M${linePos},${p}h${-len}`;
        })
        .join('');
      setAttrs(tp, { d, style: `stroke: ${ax.tickcolor}; stroke-opacity: 1; stroke-width: ${ax.tickwidth}px;` });
    } else tp.setAttribute('d', '');

    // labels (axes.makeLabelFns)
    const labelsOverTicks = ax.ticks === 'outside';
    let standoff = labelsOverTicks ? ax.ticklen : 0;
    if (ax.showticklabels && (labelsOverTicks || ax.showline)) standoff += 0.2 * ax.tickfont.size;
    standoff += (ax.linewidth || 1) / 2;
    const fs = ax.tickfont.size;
    const labelG = isX ? this.labelsX : this.labelsY;
    const pool = this.pool(ax._id, labelG, vals.length);
    let maxW = 0;
    for (let i = 0; i < pool.length; i++) {
      const t = pool[i];
      if (i >= vals.length || !ax.showticklabels) {
        t.style.display = 'none';
        continue;
      }
      t.style.display = '';
      const v = vals[i];
      const p = ax._offset + ax.l2p(v);
      setLabel(t, tickText(ax, v, i, vals.length));
      if (isX) setAttrs(t, { x: p, y: linePos + standoff + fs, 'text-anchor': 'middle' });
      else setAttrs(t, { x: linePos - standoff, y: p + fs * MID_SHIFT, 'text-anchor': 'end' });
      setAttrs(t, fontAttrs(ax.tickfont));
      if (!isX && ax.title.text) maxW = Math.max(maxW, t.getComputedTextLength());
    }

    // axis title (axes.js drawTitle, no explicit standoff)
    const title = isX ? this.titleX : this.titleY;
    if (ax.title.text) {
      const tfs = ax.title.font.size;
      let off = 10 + 1.5 * tfs + (ax.linewidth ? ax.linewidth - 1 : 0);
      off += isX ? tfs * (ax.showticklabels ? 1.5 : 0.5) : tfs * (ax.showticklabels ? 0.5 : 0);
      title.textContent = ax.title.text;
      setAttrs(title, fontAttrs(ax.title.font));
      if (isX) {
        setAttrs(title, { x: ax._offset + ax._length / 2, y: linePos + off, transform: '' });
      } else {
        // keep clear of the tick labels (Titles.draw avoid, pad 2)
        const x = Math.min(linePos - off, linePos - standoff - maxW - 2 - tfs * MID_SHIFT);
        const y = ax._offset + ax._length / 2;
        setAttrs(title, { x, y, transform: `rotate(-90,${x},${y})` });
      }
      title.style.display = '';
    } else title.style.display = 'none';
  }

  private pool(id: string, parent: SVGGElement, n: number): SVGTextElement[] {
    let arr = this.labelPool.get(id);
    if (!arr) this.labelPool.set(id, (arr = []));
    while (arr.length < n) arr.push(el('text', { class: `${id}tick` }, parent));
    return arr;
  }

  /** Zoom box in paper px; null clears. Dims outside the box like Plotly. */
  zoombox(fl: FullLayout, box: { x0: number; x1: number; y0: number; y1: number } | null) {
    this.zoomLayer.replaceChildren();
    if (!box) return;
    const s = fl._size;
    const outer = `M${s.l},${s.t}h${s.w}v${s.h}h${-s.w}Z`;
    const x0 = Math.min(box.x0, box.x1);
    const x1 = Math.max(box.x0, box.x1);
    const y0 = Math.min(box.y0, box.y1);
    const y1 = Math.max(box.y0, box.y1);
    const inner = `M${x0 - 0.5},${y0 - 0.5}h${x1 - x0 + 1}v${y1 - y0 + 1}h${-(x1 - x0 + 1)}Z`;
    el('path', {
      class: 'zoombox',
      d: outer + inner,
      'fill-rule': 'evenodd',
      style: 'fill: rgba(0, 0, 0, 0.2); stroke-width: 0;',
    }, this.zoomLayer);
    el('path', {
      class: 'zoombox-corners',
      d: inner,
      style: 'fill: none; stroke: #444; stroke-width: 1; opacity: 0.6;',
    }, this.zoomLayer);
  }

  hover(spec: HoverLabelSpec | null, fl: FullLayout) {
    this.hoverLayer.replaceChildren();
    if (!spec) return;
    const g = el('g', { class: 'hovertext' }, this.hoverLayer);
    const path = el('path', { style: `fill: ${spec.bgcolor}; stroke: ${spec.bordercolor}; stroke-width: 1px;` }, g);
    const lines = spec.text.split('<br>');
    const text = el('text', {
      class: 'nums',
      'font-family': HOVERFONT,
      'font-size': `${HOVERFONTSIZE}px`,
      fill: spec.fontcolor,
      style: 'white-space: pre;',
    }, g);
    lines.forEach((line, i) => {
      const ts = el('tspan', { class: 'line', dy: i === 0 ? '0em' : '1.3em', x: 0 }, text);
      ts.textContent = line;
    });
    let nameEl: SVGTextElement | null = null;
    if (spec.name) {
      nameEl = el('text', {
        class: 'name',
        'font-family': HOVERFONT,
        'font-size': `${HOVERFONTSIZE}px`,
        fill: spec.bgcolor,
        style: 'white-space: pre;',
      }, g);
      nameEl.textContent = spec.name;
    }
    const tw = Math.ceil(maxLineWidth(text));
    const nw = nameEl ? Math.ceil(nameEl.getComputedTextLength()) + 2 * HOVERTEXTPAD : 0;
    const lineH = HOVERFONTSIZE * 1.3;
    const th = HOVERFONTSIZE + (lines.length - 1) * lineH;
    const bx = tw + 2 * HOVERTEXTPAD + nw;
    const by = th + 2 * HOVERTEXTPAD + 2;
    // flip to the left when the label would leave the paper
    const right = spec.x + HOVERARROWSIZE + bx <= fl.width;
    const sgn = right ? 1 : -1;
    g.setAttribute('transform', `translate(${spec.x},${spec.y})`);
    path.setAttribute(
      'd',
      `M0,0L${sgn * HOVERARROWSIZE},${HOVERARROWSIZE}v${by / 2 - HOVERARROWSIZE}h${sgn * bx}v${-by}H${sgn * HOVERARROWSIZE}V${-HOVERARROWSIZE}Z`,
    );
    const tx = right ? HOVERARROWSIZE + HOVERTEXTPAD : -(HOVERARROWSIZE + HOVERTEXTPAD + tw);
    const ty = -th / 2 + HOVERFONTSIZE * CAP_SHIFT + 1;
    text.setAttribute('transform', `translate(${tx},${ty})`);
    if (nameEl) {
      const nx = right ? HOVERARROWSIZE + 2 * HOVERTEXTPAD + tw + HOVERTEXTPAD : -(HOVERARROWSIZE + bx) + HOVERTEXTPAD;
      setAttrs(nameEl, { x: nx, y: HOVERFONTSIZE * MID_SHIFT });
      // the name sits in a lighter box (Plotly draws it outside the main label)
      nameEl.setAttribute('fill', spec.fontcolor === '#fff' ? spec.bgcolor : spec.fontcolor);
    }
  }

  destroy() {
    this.container.remove();
  }
}

function clipEnds(ax: FullAxis, v: number) {
  const p = ax.l2p(v);
  return p > 1 && p < ax._length - 1;
}

function maxLineWidth(text: SVGTextElement): number {
  let w = 0;
  for (const ts of Array.from(text.querySelectorAll('tspan'))) {
    w = Math.max(w, (ts as SVGTSpanElement).getComputedTextLength());
  }
  return w;
}

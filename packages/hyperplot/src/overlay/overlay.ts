/**
 * Thin SVG layers around the GPU canvas: background, grid, zero lines, tick
 * labels and titles below; zoom box, hover label and the drag surface above.
 * Never holds per-point nodes. Class names follow Plotly's so apps and e2e
 * tests that query `.xtick`, `.nsewdrag` or `.hovertext` keep working.
 */
import type { FullAxis, FullLayout } from '../layout/defaults';
import {
  calcCategoryTickValues,
  calcLogTickValues,
  calcTickValues,
  categoryTickLabels,
  logTickLabels,
  prepCategoryTicks,
  prepLogTicks,
  prepTicks,
  tickText,
  type CategoryTickAxis,
  type LogTickAxis,
  type TickLabel,
} from '../layout/ticks';
import { calcDateTickValues, dateTickLabels, prepDateTicks, type DateTickAxis } from '../layout/dates';
import { drawColorbar, type ColorbarLayout, type FullColorbar } from './colorbar';
import type { FullColorscale } from '../layout/colorscale';
import { combine, contrast, DEFAULT_LINE_RGBA, parseColor, toCss } from '../util/color';
import { convertToTspans, positionText } from './styledtext';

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

/**
 * Plotly labels may contain <sup> (power exponents) and <br> (date headers on
 * a second line); render them as tspans like svg_text_utils does.
 */
function setLabel(t: SVGTextElement, s: string, x: number) {
  if (t.getAttribute('data-unformatted') === s && t.getAttribute('data-x') === String(x)) return;
  t.setAttribute('data-unformatted', s);
  t.setAttribute('data-x', String(x));
  t.textContent = '';
  const lines = s.split(/<br\s*\/?>/i);
  lines.forEach((line, i) => {
    const holder: SVGElement = lines.length > 1 ? el('tspan', { class: 'line', dy: i === 0 ? '0em' : '1.3em', x }, t) : t;
    const m = /^(.*)<sup>(.*)<\/sup>$/.exec(line);
    if (!m) {
      if (holder === t) t.textContent = line;
      else holder.textContent = line;
      return;
    }
    holder.appendChild(document.createTextNode(m[1]));
    const sup = el('tspan', { 'font-size': '70%', dy: '-0.6em' }, holder);
    sup.textContent = m[2];
  });
}

function fontAttrs(f: { family: string; size: number; color: string }) {
  return { 'font-family': f.family, 'font-size': `${f.size}px`, fill: f.color, style: 'white-space: pre;' };
}

export interface HoverLabelSpec {
  /** CSS px relative to the paper (graph div): the hovered point's centre */
  x: number;
  y: number;
  /** extent of the hovered element (heatmap bricks), px; 0 for points */
  dx?: number;
  dy?: number;
  /** pseudo-HTML (<br>, <b>, <sup>, ...) */
  text: string;
  /** secondary label (trace name); drawn when it differs from `text` */
  name?: string;
  /** the point's colour (hover point `color`); the box is this over the plot background */
  color: string;
}

/** Drawing.crispRound(gd, width, 1): integer stroke widths, at least 1 */
function crispRound(w: number): number {
  if (!w || !Number.isFinite(w)) return 1;
  return w < 1 ? 1 : Math.round(w);
}

export class Overlay {
  readonly container: HTMLDivElement;
  readonly svgContainer: HTMLDivElement;
  readonly canvas: HTMLCanvasElement;
  /** clips the GPU frame to the plot area (frames are shifted while panning) */
  private glClip: HTMLDivElement;
  private plotOrigin = { l: 0, t: 0 };
  readonly bg: SVGSVGElement;
  readonly top: SVGSVGElement;
  /** Plotly's fullLayout._defs (main svg) and _topdefs (top svg) */
  readonly defs: SVGDefsElement;
  readonly topDefs: SVGDefsElement;
  /** g.infolayer in the top svg: the legend */
  readonly legendLayer: SVGGElement;
  /** hover labels live in their own svg after the modebar, like Plotly's _hoverpaper */
  private hoverSvg: SVGSVGElement;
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
  private colorbarLayer: SVGGElement;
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
    this.defs = el('defs', {}, this.bg);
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

    this.glClip = document.createElement('div');
    this.glClip.className = 'hp-gl-clip';
    Object.assign(this.glClip.style, { position: 'absolute', overflow: 'hidden', pointerEvents: 'none' });
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'hp-gl';
    Object.assign(this.canvas.style, { position: 'absolute', pointerEvents: 'none', transformOrigin: '0 0' });
    this.glClip.appendChild(this.canvas);

    this.top = el('svg', { class: 'main-svg', xmlns: SVGNS });
    Object.assign(this.top.style, { position: 'absolute', top: '0', left: '0', background: 'rgba(0, 0, 0, 0)' });
    this.topDefs = el('defs', {}, this.top);
    const draglayer = el('g', { class: 'draglayer cursor-crosshair' }, this.top);
    const xy = el('g', { class: 'xy' }, draglayer);
    this.drag = el('rect', { class: 'nsewdrag drag', 'data-subplot': 'xy', fill: 'transparent', 'stroke-width': 0 }, xy);
    this.drag.style.pointerEvents = 'all';
    this.drag.style.cursor = 'crosshair';
    // Plotly's infolayer for the legend: above the drag layer so its items take clicks
    this.legendLayer = el('g', { class: 'infolayer' }, this.top);
    // drawMarginPushers draws the legend, then colour bars: bars sit above the legend (and the plot)
    this.colorbarLayer = el('g', { class: 'hp-colorbars' }, this.top);
    this.zoomLayer = el('g', { class: 'zoomlayer' }, this.top);
    this.hoverSvg = el('svg', { class: 'main-svg', xmlns: SVGNS });
    Object.assign(this.hoverSvg.style, { position: 'absolute', top: '0', left: '0', pointerEvents: 'none', background: 'rgba(0, 0, 0, 0)' });
    this.hoverLayer = el('g', { class: 'hoverlayer' }, this.hoverSvg);

    this.svgContainer.append(this.bg, this.glClip, this.top, this.hoverSvg);
    gd.appendChild(this.container);
  }

  /** Static geometry: sizes, backgrounds, titles. */
  layout(fl: FullLayout, container: { width: string; height: string } = { width: `${fl.width}px`, height: `${fl.height}px` }) {
    const { width: W, height: H } = fl;
    Object.assign(this.svgContainer.style, container);
    for (const svg of [this.bg, this.top, this.hoverSvg]) setAttrs(svg, { width: W, height: H });
    this.bg.style.background = fl.paper_bgcolor;
    const s = fl._size;
    // the canvas is the full chart size; the clip shows only the plot area
    Object.assign(this.glClip.style, { left: `${s.l}px`, top: `${s.t}px`, width: `${s.w}px`, height: `${s.h}px` });
    Object.assign(this.canvas.style, { left: `${-s.l}px`, top: `${-s.t}px`, width: `${W}px`, height: `${H}px` });
    this.plotOrigin = { l: s.l, t: s.t };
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
    for (const ax of [xa, ya]) {
      if (ax.type === 'date') prepDateTicks(ax as unknown as DateTickAxis);
      else if (ax.type === 'log') prepLogTicks(ax as unknown as LogTickAxis);
      else if (ax.type === 'category') prepCategoryTicks(ax as unknown as CategoryTickAxis);
      else prepTicks(ax);
    }
    this.drawAxis(xa, ya, s);
    this.drawAxis(ya, xa, s);
    // the drag rect covers the subplot these axes belong to (the whole plot area for one subplot)
    setAttrs(this.drag, { x: xa._offset, y: ya._offset, width: xa._length, height: ya._length });
  }

  private drawAxis(ax: FullAxis, counter: FullAxis, s: FullLayout['_size']) {
    const isX = ax._id.charAt(0) === 'x';
    const fs = ax.tickfont.size;
    const plain = (text: string): TickLabel => ({ text, fontSize: fs, dx: 0, dy: 0 });
    let vals: number[];
    let labels: TickLabel[];
    if (ax.type === 'date') {
      vals = calcDateTickValues(ax as unknown as DateTickAxis);
      labels = dateTickLabels(ax as unknown as DateTickAxis, vals).map(plain);
    } else if (ax.type === 'log') {
      vals = calcLogTickValues(ax as unknown as LogTickAxis);
      labels = logTickLabels(ax as unknown as LogTickAxis, vals);
    } else if (ax.type === 'category') {
      vals = calcCategoryTickValues(ax as unknown as CategoryTickAxis);
      labels = categoryTickLabels(ax as unknown as CategoryTickAxis, vals).map(plain);
    } else {
      vals = calcTickValues(ax);
      labels = vals.map((v, i) => plain(tickText(ax, v, i, vals.length)));
    }
    const multiLine = labels.some((t) => /<br/i.test(t.text));
    // axes.shouldShowZeroLine: linear axes only
    const showZero = ax.type === 'linear' && ax.range[0] * ax.range[1] <= 0 && ax.zeroline && clipEnds(ax, 0);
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

    // axis line (subroutines.lsInner getLinePosition: the main line sits half
    // its crisp width outside the plot area, even when it isn't drawn)
    const mainLine = isX ? this.lineX : this.lineY;
    const linePos = isX ? counter._offset + counter._length : counter._offset;
    const lw = crispRound(ax.linewidth);
    const main = isX ? linePos + lw / 2 : linePos - lw / 2;
    const pad = (ax.linewidth || 1) / 2;
    if (ax.showline) {
      // x lines reach into the corner by the y line's width (crisp corner)
      const corner = isX && counter.showline ? crispRound(counter.linewidth) : 0;
      setAttrs(mainLine, {
        d: isX ? `M${ax._offset - corner},${main}H${ax._offset + ax._length}` : `M${main},${ax._offset}V${ax._offset + ax._length}`,
        style: `stroke: ${ax.linecolor}; stroke-opacity: 1; stroke-width: ${lw}px; fill: none;`,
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
          return isX ? `M${p},${main + pad}v${len}` : `M${main - pad},${p}h${-len}`;
        })
        .join('');
      setAttrs(tp, { d, style: `stroke: ${ax.tickcolor}; stroke-opacity: 1; stroke-width: ${ax.tickwidth}px;` });
    } else tp.setAttribute('d', '');

    // labels (axes.makeLabelFns)
    const labelsOverTicks = ax.ticks === 'outside';
    let standoff = labelsOverTicks ? ax.ticklen : 0;
    if (ax.showticklabels && (labelsOverTicks || ax.showline)) standoff += 0.2 * ax.tickfont.size;
    standoff += (ax.linewidth || 1) / 2;
    const labelG = isX ? this.labelsX : this.labelsY;
    const pool = this.pool(ax._id, labelG, vals.length);
    let maxW = 0;
    const shown: SVGTextElement[] = [];
    for (let i = 0; i < pool.length; i++) {
      const t = pool[i];
      if (i >= vals.length || !ax.showticklabels) {
        t.style.display = 'none';
        continue;
      }
      t.style.display = '';
      const v = vals[i];
      const lab = labels[i];
      const p = ax._offset + ax.l2p(v);
      // makeLabelFns: per-label font size and nudges (log 'power' and D1 labels)
      const x = isX ? p + lab.dx : main - standoff + lab.dx;
      const y = isX ? main + standoff + lab.fontSize + lab.dy : p + lab.fontSize * MID_SHIFT + lab.dy;
      setLabel(t, lab.text, x);
      setAttrs(t, { x, y, 'text-anchor': isX ? 'middle' : 'end', transform: '' });
      setAttrs(t, fontAttrs(ax.tickfont));
      if (lab.fontSize !== fs) t.setAttribute('font-size', `${lab.fontSize}px`);
      shown.push(t);
      if (!isX && ax.title.text) maxW = Math.max(maxW, t.getComputedTextLength());
    }
    const angle = isX && ax.showticklabels ? this.autoAngle(ax, vals, labels, shown) : 0;

    // axis title (axes.js drawTitle, no explicit standoff)
    const title = isX ? this.titleX : this.titleY;
    if (ax.title.text) {
      const tfs = ax.title.font.size;
      let off = 10 + 1.5 * tfs + (ax.linewidth ? ax.linewidth - 1 : 0);
      off += isX ? tfs * (ax.showticklabels ? 1.5 : 0.5) : tfs * (ax.showticklabels ? 0.5 : 0);
      // Titles.draw avoid: keep the x title clear of two-line (date header) labels
      if (isX && multiLine && ax.showticklabels) off = Math.max(off, main - linePos + standoff + fs * (1 + 1.3) + fs * 0.3 + 2 + tfs * CAP_SHIFT);
      // ... and of rotated labels (their measured boxes)
      if (isX && angle) off = Math.max(off, this.labelsBottom(shown) - linePos + 2 + tfs * CAP_SHIFT);
      title.textContent = ax.title.text;
      setAttrs(title, fontAttrs(ax.title.font));
      if (isX) {
        setAttrs(title, { x: ax._offset + ax._length / 2, y: linePos + off, transform: '' });
      } else {
        // keep clear of the tick labels (Titles.draw avoid, pad 2)
        const x = Math.min(linePos - off, main - standoff - maxW - 2 - tfs * MID_SHIFT);
        const y = ax._offset + ax._length / 2;
        setAttrs(title, { x, y, transform: `rotate(-90,${x},${y})` });
      }
      title.style.display = '';
    } else title.style.display = 'none';
  }

  /**
   * axes.drawLabels fixLabelOverlaps: when adjacent x labels overlap, rotate
   * them by the first of autotickangles [0, 30, 90] whose cosine fits the
   * tick spacing. Returns the angle applied (0 = none).
   */
  private autoAngle(ax: FullAxis, vals: number[], labels: TickLabel[], shown: SVGTextElement[]): number {
    const n = shown.length;
    if (n < 2 || ax.type === 'log' && String(ax.dtick).charAt(0) === 'D') return 0;
    let maxFont = 0;
    let maxLines = 1;
    const boxes = shown.map((t, i) => {
      maxFont = Math.max(maxFont, labels[i].fontSize);
      maxLines = Math.max(maxLines, t.querySelectorAll('tspan.line').length || 1);
      const w = t.getBoundingClientRect().width;
      const x = ax.l2p(vals[i]);
      return { left: x - w / 2, right: x + w / 2 + 2 };
    });
    let overlap = false;
    for (let i = 0; i < n - 1 && !overlap; i++) {
      const a = boxes[i];
      const b = boxes[i + 1];
      overlap = a.left <= b.right && b.left <= a.right;
    }
    if (!overlap) return 0;
    const spacing = Math.abs((vals[n - 1] - vals[0]) * ax._m) / (n - 1);
    const opposite = maxFont * 1.25 * maxLines;
    const maxCos = spacing / Math.hypot(spacing, opposite);
    const angles = [0, 30, 90];
    let angle = angles.find((d) => Math.abs(Math.cos((d * Math.PI) / 180)) <= maxCos);
    if (angle === undefined) {
      angle = angles.reduce((m, d) => (Math.abs(Math.cos((m * Math.PI) / 180)) < Math.abs(Math.cos((d * Math.PI) / 180)) ? m : d), angles[0]);
    }
    if (!angle) return 0;
    for (let i = 0; i < n; i++) {
      const t = shown[i];
      const x = Number(t.getAttribute('x'));
      const y = Number(t.getAttribute('y'));
      const lines = t.querySelectorAll('tspan.line').length;
      // heightFn: steep angles centre multi-line labels on the tick
      const h = angle > 60 && lines > 1 ? -0.5 * (lines - 1) * 1.3 * labels[i].fontSize : 0;
      setAttrs(t, {
        'text-anchor': 'start',
        transform: `rotate(${angle},${x},${y - labels[i].fontSize / 2})${h ? ` translate(0,${h})` : ''}`,
      });
    }
    return angle;
  }

  /** Bottom of the x tick labels' boxes, in paper px. */
  private labelsBottom(shown: SVGTextElement[]): number {
    const top = this.svgContainer.getBoundingClientRect().top;
    let b = -Infinity;
    for (const t of shown) b = Math.max(b, t.getBoundingClientRect().bottom - top);
    return b;
  }

  private pool(id: string, parent: SVGGElement, n: number): SVGTextElement[] {
    let arr = this.labelPool.get(id);
    if (!arr) this.labelPool.set(id, (arr = []));
    while (arr.length < n) arr.push(el('text', { class: `${id}tick` }, parent));
    return arr;
  }

  /**
   * Map the displayed frame (rendered for an older view) onto the current
   * axes: plot-local px' = a * px + b on each axis. null = identity.
   */
  setFrameTransform(t: { ax: number; ay: number; bx: number; by: number } | null) {
    if (!t) {
      this.canvas.style.transform = '';
      return;
    }
    const { l, t: top } = this.plotOrigin;
    const tx = t.bx + l * (1 - t.ax);
    const ty = t.by + top * (1 - t.ay);
    this.canvas.style.transform = `matrix(${t.ax}, 0, 0, ${t.ay}, ${tx}, ${ty})`;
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

  /**
   * fx/hover.js createHoverText + hoverAvoidOverlaps + alignHoverText for one
   * closest-mode label: sized from the rendered text's box, flipped left when
   * it would leave the paper, nudged vertically to stay on the paper.
   */
  hover(spec: HoverLabelSpec | null, fl: FullLayout) {
    this.hoverLayer.replaceChildren();
    if (!spec) return;
    const bgColor = combine(parseColor(fl.plot_bgcolor) ?? [1, 1, 1, 1], parseColor(fl.paper_bgcolor));
    const dColor = parseColor(spec.color);
    const numsRgba = combine(dColor && dColor[3] > 0 ? dColor : DEFAULT_LINE_RGBA, bgColor);
    const numsColor = toCss(numsRgba);
    const contrastColor = contrast(numsRgba);
    const text = spec.text;
    const name = spec.name ?? '';
    const hasName = !!(name && name !== text);

    const g = el('g', { class: 'hovertext' }, this.hoverLayer);
    const font = (fill: string) => ({ 'font-family': HOVERFONT, 'font-size': `${HOVERFONTSIZE}px`, fill });
    let rect: SVGRectElement | null = null;
    let tx2: SVGTextElement | null = null;
    if (hasName) {
      rect = el('rect', { style: `fill: ${toCss([bgColor[0], bgColor[1], bgColor[2], 0.8])};` }, g);
      tx2 = el('text', { class: 'name', ...font(numsColor) }, g);
    }
    const path = el('path', { style: `stroke-width: 1px; fill: ${numsColor}; stroke: ${contrastColor};` }, g);
    const tx = el('text', { class: 'nums', 'data-notex': 1, ...font(contrastColor) }, g);
    setAttrs(tx, { x: 0, y: 0 });
    convertToTspans(tx, text);
    if (tx2) {
      setAttrs(tx2, { x: 0, y: 0 });
      convertToTspans(tx2, name);
    }

    // getHoverTextBBox: client rects relative to the hover svg (the label sits at its origin while measured)
    const origin = this.hoverSvg.getBoundingClientRect();
    let tx2width = 0;
    let tx2height = 0;
    if (tx2) {
      const b2 = tx2.getBoundingClientRect();
      tx2width = b2.width + 2 * HOVERTEXTPAD;
      tx2height = b2.height + 2 * HOVERTEXTPAD;
    }
    const tbb = tx.getBoundingClientRect();
    const ty0 = origin.top - tbb.top;
    const bx = tbb.width + 2 * HOVERTEXTPAD;
    const by = Math.max(tbb.height + 2 * HOVERTEXTPAD, tx2height);
    const txwidth = tbb.width;
    const txTotalWidth = tbb.width + HOVERARROWSIZE + HOVERTEXTPAD + tx2width;
    const dx = spec.dx ?? 0;
    let htx = spec.x;
    const hty = spec.y;
    const startOK = htx + dx / 2 + txTotalWidth <= fl.width;
    const endOK = htx - dx / 2 - txTotalWidth >= 0;
    let anchor: 'start' | 'end' | 'middle';
    if (!startOK && endOK) {
      htx -= dx / 2;
      anchor = 'end';
    } else if (startOK) {
      htx += dx / 2;
      anchor = 'start';
    } else {
      anchor = 'middle';
      const half = txTotalWidth / 2;
      const overR = htx + half - fl.width;
      const overL = htx - half;
      if (overR > 0) htx -= overR;
      if (overL < 0) htx += -overL;
    }
    // hoverAvoidOverlaps (one label): keep the box on the paper vertically
    let offsetY = 0;
    const size = by / 2;
    const topOverlap = 0 - hty + size;
    if (topOverlap > 0.01) offsetY += topOverlap;
    else {
      const bottomOverlap = hty + size - fl.height;
      if (bottomOverlap >= 0.01 && topOverlap < -0.01) offsetY -= bottomOverlap;
    }

    tx.setAttribute('text-anchor', anchor);
    if (tx2 && tx2width) tx2.setAttribute('text-anchor', anchor);
    g.setAttribute('transform', `translate(${htx},${hty})`);

    // alignHoverText
    const horzSign = anchor === 'end' ? -1 : 1;
    const alignShift = { start: 1, end: -1, middle: 0 }[anchor];
    let textShiftX = alignShift * (HOVERARROWSIZE + HOVERTEXTPAD);
    let text2ShiftX = textShiftX + alignShift * (txwidth + HOVERTEXTPAD);
    if (anchor === 'middle') {
      textShiftX -= tx2width / 2;
      text2ShiftX += txwidth / 2 + HOVERTEXTPAD;
    }
    path.setAttribute(
      'd',
      anchor === 'middle'
        ? `M-${bx / 2 + tx2width / 2},${offsetY - by / 2}h${bx}v${by}h-${bx}Z`
        : `M0,0L${horzSign * HOVERARROWSIZE},${HOVERARROWSIZE + offsetY}v${by / 2 - HOVERARROWSIZE}h${horzSign * bx}v-${by}H${horzSign * HOVERARROWSIZE}V${offsetY - HOVERARROWSIZE}Z`,
    );
    positionText(tx, textShiftX, offsetY + ty0 - by / 2 + HOVERTEXTPAD);
    if (tx2 && rect && tx2width) {
      positionText(tx2, text2ShiftX + alignShift * HOVERTEXTPAD, offsetY + ty0 - by / 2 + HOVERTEXTPAD);
      setAttrs(rect, { x: text2ShiftX + ((alignShift - 1) * tx2width) / 2, y: offsetY - by / 2 - 1, width: tx2width, height: by + 2 });
    }
  }

  private badgeEl: HTMLDivElement | null = null;

  /** Opt-in level-of-detail badge in the plot's bottom-left corner. */
  badge(text: string | null) {
    if (!text) {
      this.badgeEl?.remove();
      this.badgeEl = null;
      return;
    }
    if (!this.badgeEl) {
      this.badgeEl = document.createElement('div');
      this.badgeEl.className = 'hp-lod-badge';
      this.badgeEl.setAttribute('role', 'note');
      Object.assign(this.badgeEl.style, {
        position: 'absolute',
        font: '11px/1.4 system-ui, sans-serif',
        padding: '2px 6px',
        borderRadius: '4px',
        background: 'rgba(15, 23, 42, 0.72)',
        color: '#f8fafc',
        pointerEvents: 'auto',
        cursor: 'help',
        whiteSpace: 'nowrap',
      });
      this.badgeEl.title =
        'Aggregated for display. Lines use M4 (first/last/min/max per pixel column), which draws the same pixels as the full series. ' +
        'Dense opaque markers draw the visible point of each sub-pixel cell. Zoom in to see more detail; hover always reports real data points.';
      this.svgContainer.appendChild(this.badgeEl);
    }
    this.badgeEl.textContent = text;
    const { l, t } = this.plotOrigin;
    const h = parseFloat(this.glClip.style.height) || 0;
    Object.assign(this.badgeEl.style, { left: `${l + 6}px`, top: `${t + h - 24}px` });
  }

  /** Draw colour bars (each in its own group, like Plotly's infolayer colorbars). */
  colorbars(items: { cb: FullColorbar; cs: FullColorscale; id: string; size: ColorbarLayout['_size'] }[], base: ColorbarLayout) {
    this.colorbarLayer.replaceChildren();
    for (const it of items) {
      const g = el('g', {}, this.colorbarLayer);
      drawColorbar(g, { ...base, _size: it.size }, it.cb, it.cs, { id: it.id });
    }
  }

  /** Keep hover labels above anything appended later (the modebar). */
  raiseHoverLayer() {
    this.svgContainer.appendChild(this.hoverSvg);
  }

  destroy() {
    this.container.remove();
  }
}

function clipEnds(ax: FullAxis, v: number) {
  const p = ax.l2p(v);
  return p > 1 && p < ax._length - 1;
}


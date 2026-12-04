/**
 * Keyboard and screen-reader access (PRD 7.4). The chart container is
 * focusable and carries a generated description; arrow keys move a cursor
 * between data points and announce their values through a live region.
 *
 * Keys: Left/Right previous/next point, Up/Down previous/next trace,
 * PageUp/PageDown jump 1% of the trace, Home/End first/last point,
 * + / - zoom, Shift+arrows pan, Esc clears the cursor.
 */
import type { FullLayout, FullTrace } from '../layout/defaults';

export interface A11yHost {
  readonly gd: HTMLElement;
  fullLayout(): FullLayout | undefined;
  fullData(): FullTrace[] | undefined;
  /** label text for a point (same as the hover label) */
  describePoint(trace: number, index: number): string | null;
  /** show the hover label at a point, or clear it */
  showPoint(trace: number, index: number): void;
  clearPoint(): void;
  zoom(factor: number): void;
  pan(dxFrac: number, dyFrac: number): void;
}

const VISUALLY_HIDDEN =
  'position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0';
let nextId = 1;
let styleInjected = false;

function injectStyle() {
  if (styleInjected || typeof document === 'undefined') return;
  styleInjected = true;
  const s = document.createElement('style');
  s.setAttribute('data-hyperplot', 'a11y');
  s.textContent = '.js-plotly-plot .svg-container[data-hp-a11y]:focus{outline:none}' +
    '.js-plotly-plot .svg-container[data-hp-a11y]:focus-visible{outline:2px solid #2563eb;outline-offset:2px}';
  document.head.appendChild(s);
}

export class A11y {
  private desc: HTMLParagraphElement;
  private live: HTMLDivElement;
  private cursor: { trace: number; index: number } | null = null;
  private off: (() => void)[] = [];

  constructor(private host: A11yHost, private container: HTMLElement) {
    injectStyle();
    const id = `hp-desc-${nextId++}`;
    container.setAttribute('tabindex', '0');
    container.setAttribute('role', 'application');
    container.setAttribute('aria-roledescription', 'chart');
    container.setAttribute('aria-describedby', id);
    container.setAttribute('data-hp-a11y', '');
    this.desc = document.createElement('p');
    this.desc.id = id;
    this.desc.style.cssText = VISUALLY_HIDDEN;
    this.live = document.createElement('div');
    this.live.setAttribute('aria-live', 'polite');
    this.live.setAttribute('aria-atomic', 'true');
    this.live.style.cssText = VISUALLY_HIDDEN;
    container.append(this.desc, this.live);
    const onKey = (e: KeyboardEvent) => this.key(e);
    const onBlur = () => this.clear();
    // Plotly's dragElement cancels mousedown, so a click never moves focus. Do the
    // same: the chart is reached with Tab, and a mouse click doesn't leave it
    // focused (that would keep the hover modebar shown through :focus-within).
    const onDown = (e: MouseEvent) => {
      const t = e.target as Element | null;
      if (e.button === 0 && !t?.closest?.('a,button,input,select,textarea,[contenteditable]')) e.preventDefault();
    };
    container.addEventListener('keydown', onKey);
    container.addEventListener('blur', onBlur);
    container.addEventListener('mousedown', onDown);
    this.off.push(
      () => container.removeEventListener('keydown', onKey),
      () => container.removeEventListener('blur', onBlur),
      () => container.removeEventListener('mousedown', onDown),
    );
  }

  /** Refresh the description after (re)plotting or a range change. */
  update() {
    const fl = this.host.fullLayout();
    const fd = this.host.fullData();
    // a layout without an x or y axis (no cartesian subplot) has nothing to describe
    if (!fl || !fd || !fl.xaxis || !fl.yaxis) return;
    const visible = fd.filter((t) => t.visible === true);
    const kinds = [...new Set(visible.map((t) => (t.type === 'heatmap' ? 'heatmap' : t.mode.includes('markers') && !t.mode.includes('lines') ? 'scatter' : 'line')))];
    const fmt = (v: number) => (Number.isFinite(v) ? Number(v.toPrecision(4)).toString() : String(v));
    const axis = (name: string, ax: FullLayout['xaxis']) =>
      `${name} axis${ax.title.text ? ` "${ax.title.text}"` : ''} from ${fmt(ax.range[0])} to ${fmt(ax.range[1])}`;
    const traces = visible.map((t) => `${t.name}: ${t._length.toLocaleString()} ${t.type === 'heatmap' ? 'cells' : 'points'}`).join('; ');
    const title = fl.title.text ? `${fl.title.text}. ` : '';
    const label = `${title}${kinds.join(' and ') || 'empty'} chart`;
    this.container.setAttribute('aria-label', label);
    this.desc.textContent =
      `${label} with ${visible.length} trace${visible.length === 1 ? '' : 's'}. ${axis('X', fl.xaxis)}. ${axis('Y', fl.yaxis)}. ${traces}. ` +
      'Use arrow keys to move between points, plus and minus to zoom, shift and arrows to pan.';
  }

  private key(e: KeyboardEvent) {
    const fd = this.host.fullData();
    if (!fd) return;
    const nav = fd.map((t, i) => ({ t, i })).filter(({ t }) => t.visible === true && t.type !== 'heatmap' && t._length > 0);
    let handled = true;
    if (e.shiftKey && e.key.startsWith('Arrow')) {
      const d = 0.1;
      if (e.key === 'ArrowLeft') this.host.pan(-d, 0);
      else if (e.key === 'ArrowRight') this.host.pan(d, 0);
      else if (e.key === 'ArrowUp') this.host.pan(0, d);
      else this.host.pan(0, -d);
    } else if (e.key === '+' || e.key === '=') this.host.zoom(0.8);
    else if (e.key === '-' || e.key === '_') this.host.zoom(1.25);
    else if (e.key === 'Escape') this.clear();
    else if (nav.length && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(e.key)) {
      let pos = this.cursor ? nav.findIndex((n) => n.i === this.cursor!.trace) : -1;
      if (pos < 0) pos = 0;
      let index = this.cursor && nav[pos].i === this.cursor.trace ? this.cursor.index : -1;
      const len = nav[pos].t._length;
      const jump = Math.max(1, Math.round(len / 100));
      switch (e.key) {
        case 'ArrowRight':
          index = Math.min(len - 1, index + 1);
          break;
        case 'ArrowLeft':
          index = Math.max(0, index < 0 ? 0 : index - 1);
          break;
        case 'PageDown':
          index = Math.min(len - 1, Math.max(0, index) + jump);
          break;
        case 'PageUp':
          index = Math.max(0, index - jump);
          break;
        case 'Home':
          index = 0;
          break;
        case 'End':
          index = len - 1;
          break;
        case 'ArrowDown':
        case 'ArrowUp': {
          pos = (pos + (e.key === 'ArrowDown' ? 1 : nav.length - 1)) % nav.length;
          index = Math.min(Math.max(0, index), nav[pos].t._length - 1);
          break;
        }
      }
      this.move(nav[pos].i, index);
    } else handled = false;
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  }

  private move(trace: number, index: number) {
    this.cursor = { trace, index };
    this.host.showPoint(trace, index);
    const text = this.host.describePoint(trace, index);
    const name = this.host.fullData()?.[trace]?.name ?? `trace ${trace}`;
    this.announce(`${name}, point ${index + 1}: ${text ?? 'no value'}`);
  }

  private clear() {
    if (!this.cursor) return;
    this.cursor = null;
    this.host.clearPoint();
  }

  announce(text: string) {
    // re-set so identical consecutive messages are still read
    this.live.textContent = '';
    this.live.textContent = text;
  }

  destroy() {
    for (const f of this.off) f();
    this.desc.remove();
    this.live.remove();
  }
}

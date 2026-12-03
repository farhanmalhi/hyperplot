/**
 * Plotly's graph-div event surface (lib/events.js): gd.on / once /
 * removeListener / removeAllListeners / emit with Node EventEmitter semantics.
 */

export type Handler = (...args: any[]) => unknown;

export interface GraphDiv extends HTMLElement {
  data?: any[];
  layout?: any;
  _fullData?: any[];
  _fullLayout?: any;
  _context?: any;
  _transitionData?: { _frames: any[] };
  _hoverdata?: any[];
  _ev?: any;
  _hyperplot?: unknown;
  _hyperplotEngine?: 'gpu' | 'plotly';
  on(event: string, fn: Handler): GraphDiv;
  once(event: string, fn: Handler): GraphDiv;
  removeListener(event: string, fn: Handler): GraphDiv;
  removeAllListeners(event?: string): GraphDiv;
  emit(event: string, ...args: unknown[]): boolean;
}

class Emitter {
  readonly map = new Map<string, Handler[]>();
  on(name: string, fn: Handler) {
    const list = this.map.get(name);
    if (list) list.push(fn);
    else this.map.set(name, [fn]);
  }
  off(name: string, fn: Handler) {
    const list = this.map.get(name);
    if (!list) return;
    const i = list.lastIndexOf(fn);
    if (i >= 0) list.splice(i, 1);
    if (!list.length) this.map.delete(name);
  }
  emit(name: string, args: unknown[]): boolean {
    const list = this.map.get(name);
    if (!list || !list.length) return false;
    for (const fn of list.slice()) fn(...args);
    return true;
  }
  /** lib/events.js triggerHandler: call every handler, return the last one's value */
  trigger(name: string, args: unknown[]): unknown {
    const list = this.map.get(name);
    let out: unknown;
    if (list) for (const fn of list.slice()) out = fn(...args);
    return out;
  }
}

/**
 * Events.triggerHandler: emit `name` and return the last handler's return
 * value (Plotly cancels legend clicks when it is `false`).
 */
export function triggerHandler(gd: GraphDiv, name: string, data: unknown): unknown {
  const ev = gd._ev;
  if (ev instanceof Emitter) return ev.trigger(name, [data]);
  gd.emit?.(name, data);
  return undefined;
}

export function initEvents(el: HTMLElement): GraphDiv {
  const gd = el as GraphDiv;
  if (gd._ev instanceof Emitter) return gd;
  const ev = new Emitter();
  gd._ev = ev;
  gd.on = (name, fn) => {
    ev.on(name, fn);
    return gd;
  };
  gd.once = (name, fn) => {
    const wrap: Handler = (...a) => {
      ev.off(name, wrap);
      return fn(...a);
    };
    ev.on(name, wrap);
    return gd;
  };
  gd.removeListener = (name, fn) => {
    ev.off(name, fn);
    return gd;
  };
  gd.removeAllListeners = (name?: string) => {
    if (name === undefined) ev.map.clear();
    else ev.map.delete(name);
    return gd;
  };
  gd.emit = (name, ...args) => ev.emit(name, args);
  return gd;
}

export function purgeEvents(gd: GraphDiv) {
  const g = gd as Partial<GraphDiv> & Record<string, unknown>;
  delete g._ev;
  delete g.on;
  delete g.once;
  delete g.removeListener;
  delete g.removeAllListeners;
  delete g.emit;
}

/** Snapshot listeners from either our emitter or Plotly's EventEmitter. */
export function captureHandlers(gd: GraphDiv): [string, Handler][] {
  const ev = gd._ev;
  const out: [string, Handler][] = [];
  if (!ev) return out;
  if (ev instanceof Emitter) {
    for (const [name, list] of ev.map) for (const fn of list) out.push([name, fn]);
  } else if (typeof ev.eventNames === 'function' && typeof ev.listeners === 'function') {
    for (const name of ev.eventNames()) for (const fn of ev.listeners(name)) out.push([String(name), fn]);
  }
  return out;
}

export function restoreHandlers(gd: GraphDiv, handlers: [string, Handler][]) {
  for (const [name, fn] of handlers) gd.on(name, fn);
}

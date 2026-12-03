/**
 * Modebar: the toolbar Plotly shows over every chart (download, drag modes,
 * zoom / autoscale / reset, the Plotly logo), with its tooltips, active states
 * and hover-only display.
 *
 * Ported from plotly.js v4.3.1: src/components/modebar/manage.js (which buttons,
 * in which groups), modebar.js (DOM, active states), buttons.js (button
 * definitions), defaults.js (layout.modebar), src/plot_api/plot_config.js and
 * plot_api.js (config defaults, the .modebar-container div), src/lib/dom.js
 * (addStyleRule, setStyleOnHover), src/lib/localize.js, and the CSS that
 * build/plotcss.js injects (src/css/_base.scss, _modebar.scss, _tooltip.scss),
 * so the toolbar's DOM, classes, attributes, icons and styles match Plotly's.
 * Clicks on built-in buttons are reported as ModebarActions instead of calling
 * Plotly's relayout; custom buttons are reported with their config object.
 * plotly.js is Copyright (c) Plotly, Inc. and released under the MIT license.
 */
import { contrast, parseColor } from '../util/color';
import { ICONS, LOGO_SVG, type LogoNode, type ModebarIcon } from './modebar-icons';

export { ICONS, type ModebarIcon } from './modebar-icons';

type Obj = Record<string, any>;

const SVGNS = 'http://www.w3.org/2000/svg';
const XMLNSNS = 'http://www.w3.org/2000/xmlns/';

/** plotly.js version the logo tooltip reports ("Produced with Plotly.js (v4.3.1)"). */
export const PLOTLY_VERSION = '4.3.1';

export interface ModebarContext {
  /** the chart's merged config (displayModeBar, modeBarButtonsToRemove, …); missing keys take Plotly's defaults */
  config: Record<string, any>;
  /**
   * The chart's (full) layout. Besides `dragmode` and `modebar` (the user's
   * layout.modebar; defaults are applied here), these are read when present:
   * `paper_bgcolor` (default modebar colours), `height` (vertical modebar
   * container), `hovermode`, `_isHoriz`, `_cartesianSpikesEnabled`, `uirevision`,
   * `xaxis`/`yaxis` (`fixedrange`, `modebardisable`) and `_uid`. Button active
   * states read `layout[button.attr]` (dotted paths allowed) like Plotly.
   */
  layout: { dragmode: string | false; modebar?: Record<string, any>; [key: string]: any };
  /** any visible trace with markers or text (Plotly's isSelectable): adds Box/Lasso Select */
  hasMarkers: boolean;
  /** all axes fixedrange: drops the drag-mode and zoom groups (manage.js areAllAxesFixed); computed from layout if omitted */
  allAxesFixed?: boolean;
  /** the graph div, passed to custom buttons' `title(gd)` / `val(gd)`; found from the container if omitted */
  gd?: HTMLElement;
}

export type DrawMode = 'drawline' | 'drawopenpath' | 'drawclosedpath' | 'drawcircle' | 'drawrect';

export type ModebarAction =
  | { type: 'toImage' }
  | { type: 'dragmode'; value: 'zoom' | 'pan' | 'select' | 'lasso' }
  | { type: 'zoomIn' }
  | { type: 'zoomOut' }
  | { type: 'autoscale' }
  | { type: 'resetAxes' }
  | { type: 'custom'; button: Record<string, any>; event: MouseEvent }
  /** "Share chart..." (config.showSendToCloud, on by default in plotly.js 4) */
  | { type: 'sendChartToCloud' }
  /** opt-in 'downloadjson' (modeBarButtonsToAdd / layout.modebar.add) */
  | { type: 'downloadJson' }
  /** opt-in hover buttons: set layout.hovermode */
  | { type: 'hovermode'; value: 'closest' | 'x' | 'y' | false }
  /** opt-in 'togglespikelines' */
  | { type: 'toggleSpikelines' }
  /** opt-in shape drawing buttons: set layout.dragmode to a draw mode */
  | { type: 'drawmode'; value: DrawMode }
  /** opt-in 'eraseshape' */
  | { type: 'eraseShape' };

// ---------------------------------------------------------------------------
// config / layout.modebar defaults

/** plot_config.js defaults for the options the modebar reads. */
const CONFIG_DEFAULTS: Obj = {
  staticPlot: false,
  displayModeBar: 'hover',
  showSendToCloud: true,
  modeBarButtonsToRemove: [],
  modeBarButtonsToAdd: [],
  modeBarButtons: false,
  toImageButtonOptions: {},
  displaylogo: true,
  watermark: false,
  locale: 'en-US',
  locales: {},
};

let hoverCapable: boolean | undefined;
/** has-hover: false on touch-only devices, where 'hover' becomes always-on. */
function hasHover(): boolean {
  if (hoverCapable === undefined) {
    hoverCapable = typeof matchMedia === 'function' ? !matchMedia('(hover: none)').matches : true;
  }
  return hoverCapable;
}

/** gd._context as plot_api.js setPlotContext leaves it, for the modebar options. */
function resolveConfig(config: Obj | undefined): Obj {
  const ctx: Obj = { ...CONFIG_DEFAULTS, ...(config || {}) };
  if (ctx.staticPlot) ctx.displayModeBar = false;
  if (ctx.displayModeBar === 'hover' && !hasHover()) ctx.displayModeBar = true;
  return ctx;
}

export interface ModebarStyle {
  orientation: 'h' | 'v';
  bgcolor: string;
  color: string;
  activecolor: string;
  uirevision: unknown;
  add: string | unknown[];
  remove: string | unknown[];
}

function isValidColor(v: unknown): v is string {
  return typeof v === 'string' && parseColor(v) !== null;
}

const round2 = (v: number) => Math.round(v * 100) / 100;
const clamp01 = (v: number) => (v > 0 ? (v > 1 ? 1 : v) : 0);

/** culori formatRgb, as Plotly's Color module prints colours. */
function formatRgb(r: number, g: number, b: number, a: number): string {
  const f = (v: number) => Math.round(clamp01(Math.round(v * 255e6) / 255e6) * 255);
  return a === 1 ? `rgb(${f(r)}, ${f(g)}, ${f(b)})` : `rgba(${f(r)}, ${f(g)}, ${f(b)}, ${round2(clamp01(a))})`;
}

/** Color.addOpacity: replace the alpha (invalid colours become black, like Plotly). */
function addOpacity(cstr: string, op: number): string {
  const c = parseColor(cstr) ?? [0, 0, 0, 1];
  return formatRgb(c[0], c[1], c[2], clamp01(op));
}

/** string valType with arrayOk (Lib.coerce): arrays kept, numbers stringified, else ''. */
function coerceStringArrayOk(v: unknown): string | unknown[] {
  if (Array.isArray(v)) return v;
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  return '';
}

/**
 * layout.modebar defaults (components/modebar/defaults.js). Idempotent, so it
 * accepts either the user's layout.modebar or an already-supplied one.
 */
export function supplyModebarDefaults(layout: { modebar?: unknown; paper_bgcolor?: unknown; uirevision?: unknown }): ModebarStyle {
  const inp: Obj = layout.modebar && typeof layout.modebar === 'object' ? (layout.modebar as Obj) : {};
  const paper = isValidColor(layout.paper_bgcolor) ? layout.paper_bgcolor : '#fff';
  const orientation = inp.orientation === 'v' || inp.orientation === 'h' ? inp.orientation : 'h';
  const bgcolor = isValidColor(inp.bgcolor) ? inp.bgcolor : addOpacity(paper, 0.5);
  // Color.contrast(Color.rgb(bgcolor)): the opaque bgcolor decides light or dark icons
  const bg = parseColor(bgcolor) ?? [0, 0, 0, 1];
  const dflt = contrast([bg[0], bg[1], bg[2], 1]);
  return {
    orientation,
    bgcolor,
    color: isValidColor(inp.color) ? inp.color : addOpacity(dflt, 0.3),
    activecolor: isValidColor(inp.activecolor) ? inp.activecolor : addOpacity(dflt, 0.7),
    uirevision: inp.uirevision !== undefined ? inp.uirevision : layout.uirevision,
    add: coerceStringArrayOk(inp.add),
    remove: coerceStringArrayOk(inp.remove),
  };
}

/** Lib._ (localize.js) with config.locales; Hyperplot has no registered locale modules. */
function localize(cfg: Obj, s: string): string {
  let locale = String(cfg.locale ?? 'en-US');
  const locales: Obj = cfg.locales && typeof cfg.locales === 'object' ? cfg.locales : {};
  for (let i = 0; i < 2; i++) {
    const entry = Object.prototype.hasOwnProperty.call(locales, locale) ? locales[locale] : undefined;
    const dict = entry && entry.dictionary;
    if (dict && Object.prototype.hasOwnProperty.call(dict, s) && dict[s]) return dict[s];
    const base = locale.split('-')[0];
    if (base === locale) break;
    locale = base;
  }
  return s;
}

/** Lib.nestedProperty(obj, 'a.b[0].c').get() */
function nestedGet(obj: Obj, path: string): unknown {
  let cur: any = obj;
  for (const part of path.split('.')) {
    const m = /^([^[\]]*)((?:\[\d+\])*)$/.exec(part);
    if (!m) return undefined;
    if (m[1]) {
      if (cur == null) return undefined;
      cur = cur[m[1]];
    }
    const idx = m[2].match(/\d+/g);
    if (idx) {
      for (const i of idx) {
        if (cur == null) return undefined;
        cur = cur[+i];
      }
    }
  }
  return cur;
}

// ---------------------------------------------------------------------------
// built-in buttons (buttons.js)

interface State {
  cfg: Obj;
  style: ModebarStyle;
  layout: Obj;
  gd: HTMLElement | null;
}

interface BuiltinButton {
  name: string;
  _cat?: string;
  title: (s: State) => string;
  icon: ModebarIcon;
  attr?: string;
  val?: string | null | ((s: State) => string);
  toggle?: boolean;
  gravity?: string;
  /** what a click asks the chart to do; null: nothing applies to a 2D cartesian chart */
  action: (s: State, button: HTMLElement) => ModebarAction | null;
}

const tr = (str: string) => (s: State) => localize(s.cfg, str);
const none = () => null;

/** buttons.js getNextHover for a cartesian chart */
function nextHover(s: State): 'x' | 'y' | false {
  if (s.layout.hovermode) return false;
  return s.layout._isHoriz ? 'y' : 'x';
}

function dragButton(name: string, cat: string | undefined, title: string, val: 'zoom' | 'pan' | 'select' | 'lasso', icon: ModebarIcon): BuiltinButton {
  return { name, _cat: cat, title: tr(title), attr: 'dragmode', val, icon, action: () => ({ type: 'dragmode', value: val }) };
}

function drawButton(name: DrawMode, title: string): BuiltinButton {
  return { name, title: tr(title), attr: 'dragmode', val: name, icon: ICONS[name], action: () => ({ type: 'drawmode', value: name }) };
}

/** 3D drag buttons also set the 2D dragmode (handleDrag3d's val2d) */
function drag3dButton(name: string, cat: string | undefined, title: string, val: string, icon: ModebarIcon): BuiltinButton {
  return {
    name,
    _cat: cat,
    title: tr(title),
    attr: 'scene.dragmode',
    val,
    icon,
    action: () => ({ type: 'dragmode', value: val === 'pan' ? 'pan' : 'zoom' }),
  };
}

const BUTTONS: Record<string, BuiltinButton> = {
  toImage: {
    name: 'toImage',
    title: (s) => {
      const opts = s.cfg.toImageButtonOptions || {};
      const format = opts.format || 'png';
      return format === 'png' ? localize(s.cfg, 'Download plot as a PNG') : localize(s.cfg, 'Download plot');
    },
    icon: ICONS.camera,
    action: () => ({ type: 'toImage' }),
  },
  downloadJson: {
    name: 'downloadJson',
    title: tr('Download plot as JSON'),
    icon: ICONS.curlybraces,
    action: () => ({ type: 'downloadJson' }),
  },
  sendChartToCloud: {
    name: 'sendChartToCloud',
    title: tr('Share chart...'),
    icon: ICONS.cloudupload,
    action: () => ({ type: 'sendChartToCloud' }),
  },
  zoom2d: dragButton('zoom2d', 'zoom', 'Zoom', 'zoom', ICONS.zoombox),
  pan2d: dragButton('pan2d', 'pan', 'Pan', 'pan', ICONS.pan),
  select2d: dragButton('select2d', 'select', 'Box Select', 'select', ICONS.selectbox),
  lasso2d: dragButton('lasso2d', 'lasso', 'Lasso Select', 'lasso', ICONS.lasso),
  drawclosedpath: drawButton('drawclosedpath', 'Draw closed freeform'),
  drawopenpath: drawButton('drawopenpath', 'Draw open freeform'),
  drawline: drawButton('drawline', 'Draw line'),
  drawrect: drawButton('drawrect', 'Draw rectangle'),
  drawcircle: drawButton('drawcircle', 'Draw circle'),
  eraseshape: {
    name: 'eraseshape',
    title: tr('Erase active shape'),
    icon: ICONS.eraseshape,
    action: () => ({ type: 'eraseShape' }),
  },
  zoomIn2d: { name: 'zoomIn2d', _cat: 'zoomin', title: tr('Zoom in'), attr: 'zoom', val: 'in', icon: ICONS.zoom_plus, action: () => ({ type: 'zoomIn' }) },
  zoomOut2d: { name: 'zoomOut2d', _cat: 'zoomout', title: tr('Zoom out'), attr: 'zoom', val: 'out', icon: ICONS.zoom_minus, action: () => ({ type: 'zoomOut' }) },
  autoScale2d: { name: 'autoScale2d', _cat: 'autoscale', title: tr('Autoscale'), attr: 'zoom', val: 'auto', icon: ICONS.autoscale, action: () => ({ type: 'autoscale' }) },
  resetScale2d: { name: 'resetScale2d', _cat: 'resetscale', title: tr('Reset axes'), attr: 'zoom', val: 'reset', icon: ICONS.home, action: () => ({ type: 'resetAxes' }) },
  hoverClosestCartesian: {
    name: 'hoverClosestCartesian',
    _cat: 'hoverclosest',
    title: tr('Show closest data on hover'),
    attr: 'hovermode',
    val: 'closest',
    icon: ICONS.tooltip_basic,
    gravity: 'ne',
    action: () => ({ type: 'hovermode', value: 'closest' }),
  },
  hoverCompareCartesian: {
    name: 'hoverCompareCartesian',
    _cat: 'hoverCompare',
    title: tr('Compare data on hover'),
    attr: 'hovermode',
    val: (s) => (s.layout._isHoriz ? 'y' : 'x'),
    icon: ICONS.tooltip_compare,
    gravity: 'ne',
    action: (s, button) => {
      // handleCartesian: if ALL traces are horizontal 'y', otherwise 'x'
      const val = s.layout._isHoriz ? 'y' : 'x';
      button.setAttribute('data-val', val);
      return { type: 'hovermode', value: val };
    },
  },
  zoom3d: drag3dButton('zoom3d', 'zoom', 'Zoom', 'zoom', ICONS.zoombox),
  pan3d: drag3dButton('pan3d', 'pan', 'Pan', 'pan', ICONS.pan),
  orbitRotation: drag3dButton('orbitRotation', undefined, 'Orbital rotation', 'orbit', ICONS['3d_rotate']),
  tableRotation: drag3dButton('tableRotation', undefined, 'Turntable rotation', 'turntable', ICONS['z-axis']),
  resetCameraDefault3d: {
    name: 'resetCameraDefault3d',
    _cat: 'resetCameraDefault',
    title: tr('Reset camera to default'),
    attr: 'resetDefault',
    icon: ICONS.home,
    action: none,
  },
  resetCameraLastSave3d: {
    name: 'resetCameraLastSave3d',
    _cat: 'resetCameraLastSave',
    title: tr('Reset camera to last save'),
    attr: 'resetLastSave',
    icon: ICONS.movie,
    action: none,
  },
  hoverClosest3d: {
    name: 'hoverClosest3d',
    _cat: 'hoverclosest',
    title: tr('Toggle show closest data on hover'),
    attr: 'hovermode',
    val: null,
    toggle: true,
    icon: ICONS.tooltip_basic,
    gravity: 'ne',
    action: none,
  },
  zoomInGeo: { name: 'zoomInGeo', _cat: 'zoomin', title: tr('Zoom in'), attr: 'zoom', val: 'in', icon: ICONS.zoom_plus, action: none },
  zoomOutGeo: { name: 'zoomOutGeo', _cat: 'zoomout', title: tr('Zoom out'), attr: 'zoom', val: 'out', icon: ICONS.zoom_minus, action: none },
  resetGeo: { name: 'resetGeo', _cat: 'reset', title: tr('Reset'), attr: 'reset', val: null, icon: ICONS.autoscale, action: none },
  hoverClosestGeo: {
    name: 'hoverClosestGeo',
    _cat: 'hoverclosest',
    title: tr('Toggle show closest data on hover'),
    attr: 'hovermode',
    val: null,
    toggle: true,
    icon: ICONS.tooltip_basic,
    gravity: 'ne',
    action: (s) => ({ type: 'hovermode', value: nextHover(s) }),
  },
  hoverClosestPie: {
    name: 'hoverClosestPie',
    _cat: 'hoverclosest',
    title: tr('Toggle show closest data on hover'),
    attr: 'hovermode',
    val: 'closest',
    icon: ICONS.tooltip_basic,
    gravity: 'ne',
    action: (s) => ({ type: 'hovermode', value: nextHover(s) }),
  },
  resetViewSankey: { name: 'resetSankeyGroup', title: tr('Reset view'), icon: ICONS.home, action: none },
  toggleHover: {
    name: 'toggleHover',
    title: tr('Toggle show closest data on hover'),
    attr: 'hovermode',
    val: null,
    toggle: true,
    icon: ICONS.tooltip_basic,
    gravity: 'ne',
    action: (s) => ({ type: 'hovermode', value: nextHover(s) }),
  },
  resetViews: {
    name: 'resetViews',
    title: tr('Reset views'),
    icon: ICONS.home,
    action: (_s, button) => {
      // Plotly runs handleCartesian then handleCamera3d through the button's
      // attributes, leaving data-attr="resetLastSave" data-val="reset" behind
      button.setAttribute('data-attr', 'zoom');
      button.setAttribute('data-val', 'reset');
      button.setAttribute('data-attr', 'resetLastSave');
      return { type: 'resetAxes' };
    },
  },
  toggleSpikelines: {
    name: 'toggleSpikelines',
    title: tr('Toggle Spike Lines'),
    icon: ICONS.spikeline,
    attr: '_cartesianSpikesEnabled',
    val: 'on',
    action: () => ({ type: 'toggleSpikelines' }),
  },
  resetViewMap: { name: 'resetViewMap', _cat: 'resetView', title: tr('Reset view'), attr: 'reset', icon: ICONS.home, action: none },
  zoomInMap: { name: 'zoomInMap', _cat: 'zoomin', title: tr('Zoom in'), attr: 'zoom', val: 'in', icon: ICONS.zoom_plus, action: none },
  zoomOutMap: { name: 'zoomOutMap', _cat: 'zoomout', title: tr('Zoom out'), attr: 'zoom', val: 'out', icon: ICONS.zoom_minus, action: none },
};

const BUILTINS = new Set<object>(Object.values(BUTTONS));
const isBuiltin = (b: unknown): b is BuiltinButton => BUILTINS.has(b as object);
const hasOwn = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/** constants.js DRAW_MODES */
const DRAW_MODES = ['drawline', 'drawopenpath', 'drawclosedpath', 'drawcircle', 'drawrect', 'eraseshape'];

// ---------------------------------------------------------------------------
// which buttons (manage.js)

type ButtonConfig = BuiltinButton | Obj;

function areAllAxesFixed(layout: Obj): boolean {
  const keys = new Set(['xaxis', 'yaxis']);
  for (const k of Object.keys(layout)) if (/^[xy]axis\d*$/.test(k)) keys.add(k);
  for (const k of keys) {
    const ax: Obj = layout[k] && typeof layout[k] === 'object' ? layout[k] : {};
    const disabled = ax.modebardisable;
    if (!ax.fixedrange && disabled !== 'autoscale+zoominout' && disabled !== 'zoominout+autoscale') return false;
  }
  return true;
}

/** manage.js getButtonGroups for a graph whose only subplot type is cartesian. */
function getButtonGroups(cfg: Obj, style: ModebarStyle, layout: Obj, selectable: boolean, allAxesFixed: boolean): ButtonConfig[][] {
  const lower = (v: unknown) => String(v).toLowerCase();
  function match(name: unknown, B: unknown): boolean {
    if (typeof B === 'string') {
      if (B.toLowerCase() === lower(name)) return true;
    } else if (B && typeof B === 'object') {
      const v0 = (B as Obj).name;
      const v1 = (B as Obj)._cat || (B as Obj).name;
      if (v0 === name || v1 === lower(name)) return true;
    }
    return false;
  }

  const cfgAdd: unknown[] = cfg.modeBarButtonsToAdd;
  const cfgRemove: unknown[] = cfg.modeBarButtonsToRemove;
  const layoutAdd: unknown[] = typeof style.add === 'string' ? [style.add] : style.add;
  const layoutRemove: unknown[] = typeof style.remove === 'string' ? [style.remove] : style.remove;

  let buttonsToAdd: unknown[] = cfgAdd.concat(layoutAdd.filter((e) => !cfgRemove.some((r) => match(e, r))));
  const buttonsToRemove: unknown[] = cfgRemove.concat(layoutRemove.filter((e) => !cfgAdd.some((a) => match(e, a))));

  const groups: ButtonConfig[][] = [];
  function addGroup(newGroup: string[]) {
    if (!newGroup.length) return;
    const out: ButtonConfig[] = [];
    for (const name of newGroup) {
      const B = BUTTONS[name];
      const v0 = B.name.toLowerCase();
      const v1 = (B._cat || B.name).toLowerCase();
      const found = buttonsToRemove.some((t) => typeof t === 'string' && (t.toLowerCase() === v0 || t.toLowerCase() === v1));
      if (!found) out.push(B);
    }
    groups.push(out);
  }

  const unifiedHover = typeof layout.hovermode === 'string' && layout.hovermode.indexOf('unified') !== -1;

  // single plot type, cartesian: "always show at least one hover icon" plus the
  // cartesian closest/compare pair; none of them is shown unless added (below)
  let hoverGroup = ['toggleHover', 'toggleSpikelines', 'hoverClosestCartesian', 'hoverCompareCartesian'];
  if (unifiedHover) hoverGroup = [];

  let zoomGroup: string[] = [];
  let resetGroup: string[] = [];
  let dragModeGroup: string[] = [];
  if (!allAxesFixed) {
    zoomGroup = ['zoomIn2d', 'zoomOut2d', 'autoScale2d'];
    resetGroup = ['resetScale2d'];
    dragModeGroup = ['zoom2d', 'pan2d'];
  }
  if (selectable) dragModeGroup.push('select2d', 'lasso2d');

  let addDownloadJson = false;
  const enabledHoverGroup: string[] = [];
  const enableHover = (a: string) => {
    if (enabledHoverGroup.indexOf(a) !== -1) return;
    if (hoverGroup.indexOf(a) !== -1) enabledHoverGroup.push(a);
  };
  const newList: unknown[] = [];
  for (let b of buttonsToAdd) {
    if (typeof b === 'string') {
      b = b.toLowerCase();
      if (DRAW_MODES.indexOf(b as string) !== -1) {
        // cartesian: draw shapes in data coordinates
        dragModeGroup.push(b as string);
      } else if (b === 'togglespikelines') {
        enableHover('toggleSpikelines');
      } else if (b === 'togglehover') {
        enableHover('toggleHover');
      } else if (b === 'hovercompare') {
        enableHover('hoverCompareCartesian');
      } else if (b === 'hoverclosest') {
        enableHover('hoverClosestCartesian');
      } else if (b === 'v1hovermode') {
        enableHover('hoverClosestCartesian');
        enableHover('hoverCompareCartesian');
      } else if (b === 'downloadjson') {
        addDownloadJson = true;
      }
    } else newList.push(b);
  }
  buttonsToAdd = newList;

  // buttons common to all plot types
  const commonGroup = ['toImage'];
  if (addDownloadJson) commonGroup.push('downloadJson');
  if (cfg.showSendToCloud) commonGroup.push('sendChartToCloud');
  addGroup(commonGroup);

  addGroup(dragModeGroup);
  addGroup(zoomGroup.concat(resetGroup));
  addGroup(enabledHoverGroup);

  // appendButtonsToGroups: an array of arrays adds several groups, else one
  if (buttonsToAdd.length) {
    if (Array.isArray(buttonsToAdd[0])) {
      for (const g of buttonsToAdd) groups.push(Array.isArray(g) ? g : [g as Obj]);
    } else groups.push(buttonsToAdd as Obj[]);
  }
  return groups;
}

/** manage.js fillCustomButton: config.modeBarButtons, default buttons given by name. */
function fillCustomButton(original: unknown[]): ButtonConfig[][] {
  const invalid = () => new Error(['*modeBarButtons* configuration options', 'invalid button name'].join(' '));
  return original.map((group) => {
    if (typeof group === 'string') throw invalid();
    const list: unknown[] = Array.isArray(group) ? group : [group];
    return list.map((button) => {
      if (typeof button !== 'string') return button as Obj;
      if (!hasOwn(BUTTONS, button)) throw invalid();
      return BUTTONS[button];
    });
  });
}

// ---------------------------------------------------------------------------
// CSS (build/plotcss.js), injected like Lib.addStyleRule

const STYLE_ID = 'plotly.js-style-global';
const X = '.js-plotly-plot .plotly';
const TRANSITION = (v: string) => ['-webkit-', '-moz-', '-ms-', '-o-', ''].map((p) => `${p}transition:${v};`).join('');
const TRANSFORM = (v: string) => ['-webkit-', '-moz-', '-ms-', '-o-', ''].map((p) => `${p}transform:${v};`).join('');

/** The plotcss.js rules the modebar and its tooltips use, in Plotly's order ('X' = the plot container). */
const RULES: [string, string][] = [
  // _base.scss
  ['X,X div', 'direction:ltr;font-family:"Open Sans",verdana,arial,sans-serif;margin:0;padding:0;border:0;'],
  ['X input,X button', 'font-family:"Open Sans",verdana,arial,sans-serif;'],
  ['X input:focus,X button:focus', 'outline:none;'],
  ['X a', 'text-decoration:none;'],
  ['X a:hover', 'text-decoration:none;'],
  // _modebar.scss
  ['X .modebar', 'position:absolute;top:2px;right:2px;'],
  ['X .ease-bg', TRANSITION('background-color .3s ease 0s')],
  ['X .modebar--hover>:not(.watermark)', 'opacity:0;' + TRANSITION('opacity .3s ease 0s')],
  ['X:hover .modebar--hover .modebar-group', 'opacity:1;'],
  ['X:focus-within .modebar--hover .modebar-group', 'opacity:1;'],
  [
    'X .modebar-group',
    'float:left;display:inline-block;box-sizing:border-box;padding-left:8px;position:relative;vertical-align:middle;white-space:nowrap;',
  ],
  ['X .modebar-group a', 'display:grid;place-content:center;'],
  [
    'X .modebar-btn',
    'position:relative;font-size:16px;padding:3px 4px;height:22px;cursor:pointer;line-height:normal;box-sizing:border-box;border:none;background:rgba(0,0,0,0);',
  ],
  ['X .modebar-btn svg', 'position:relative;'],
  ['X .modebar-btn:focus-visible', 'outline:1px solid #000;outline-offset:1px;border-radius:3px;'],
  ['X .modebar.vertical', 'display:flex;flex-direction:column;flex-wrap:wrap;align-content:flex-end;max-height:100%;'],
  ['X .modebar.vertical svg', 'top:-1px;'],
  ['X .modebar.vertical .modebar-group', 'display:block;float:none;padding-left:0px;padding-bottom:8px;'],
  ['X .modebar.vertical .modebar-group .modebar-btn', 'display:block;text-align:center;'],
  // _tooltip.scss
  [
    'X [data-title]:before,X [data-title]:after',
    'position:absolute;' + TRANSFORM('translate3d(0, 0, 0)') + 'display:none;opacity:0;z-index:1001;pointer-events:none;top:110%;right:50%;',
  ],
  ['X [data-title]:hover:before,X [data-title]:hover:after', 'display:block;opacity:1;'],
  [
    'X [data-title]:before',
    'content:"";position:absolute;background:rgba(0,0,0,0);border:6px solid rgba(0,0,0,0);z-index:1002;margin-top:-12px;border-bottom-color:#69738a;margin-right:-6px;',
  ],
  [
    'X [data-title]:after',
    'content:attr(data-title);background:#69738a;color:#fff;padding:8px 10px;font-size:12px;line-height:12px;white-space:nowrap;margin-right:-18px;border-radius:2px;',
  ],
  ['X .vertical [data-title]:before,X .vertical [data-title]:after', 'top:0%;right:200%;'],
  ['X .vertical [data-title]:before', 'border:6px solid rgba(0,0,0,0);border-left-color:#69738a;margin-top:8px;margin-right:-30px;'],
];
const MARKER_SELECTOR = `${X} .modebar`;

const styled = new WeakSet<object>();

function insertRules(sheet: CSSStyleSheet) {
  for (const [selector, style] of RULES) {
    const full = selector.replace(/^,/, ' ,').replace(/X/g, X);
    // Plotly inserts every rule at index 0, so the sheet ends up in reverse order
    try {
      sheet.insertRule(`${full}{${style}}`, 0);
    } catch {
      // a selector this browser can't parse (e.g. :focus-visible): skip it
    }
  }
}

function hasModebarRules(sheet: CSSStyleSheet): boolean {
  try {
    for (const rule of Array.from(sheet.cssRules)) {
      if ((rule as CSSStyleRule).selectorText === MARKER_SELECTOR) return true;
    }
  } catch {
    // unreadable sheet
  }
  return false;
}

/**
 * Add the modebar CSS to `doc` once, in Plotly's own `<style id="plotly.js-style-global">`
 * (shared with plotly.js if it is on the page too; a `.no-inline-styles` class on that
 * element opts out, as in Plotly). When a strict CSP leaves the inline sheet empty, the
 * rules go into an adopted constructed stylesheet instead.
 */
export function injectModebarStyles(doc: Document = document): void {
  let style = doc.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (style && style.matches('.no-inline-styles')) return;
  if (!style) {
    style = doc.createElement('style');
    style.setAttribute('id', STYLE_ID);
    // WebKit hack :(
    style.appendChild(doc.createTextNode(''));
    (doc.head || doc.documentElement).appendChild(style);
  }
  const sheet = style.sheet;
  if (sheet) {
    if (!styled.has(sheet) && !hasModebarRules(sheet)) insertRules(sheet);
    styled.add(sheet);
    return;
  }
  if (styled.has(doc)) return;
  styled.add(doc);
  try {
    const constructed = new CSSStyleSheet();
    insertRules(constructed);
    doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, constructed];
  } catch {
    // no constructable stylesheets either
  }
}

// ---------------------------------------------------------------------------
// icons

function isNumeric(v: unknown): boolean {
  if (typeof v === 'number') return isFinite(v);
  return typeof v === 'string' && v.trim() !== '' && isFinite(+v);
}

function buildNode(doc: Document, n: LogoNode): Node {
  if (typeof n === 'string') return doc.createTextNode(n);
  const [tag, attrs, children] = n;
  const e = doc.createElementNS(SVGNS, tag);
  for (const [k, v] of attrs) {
    if (k === 'xmlns') e.setAttributeNS(XMLNSNS, k, v);
    else e.setAttribute(k, v);
  }
  if (children) for (const c of children) e.appendChild(buildNode(doc, c));
  return e;
}

/** ModeBar.createIcon */
function createIcon(doc: Document, thisIcon: ModebarIcon): Element {
  const iconHeight = isNumeric(thisIcon.height) ? Number(thisIcon.height) : (thisIcon.ascent as number) - (thisIcon.descent as number);
  let icon: Element | null = null;

  if (thisIcon.path) {
    icon = doc.createElementNS(SVGNS, 'svg');
    icon.setAttribute('viewBox', [0, 0, thisIcon.width, iconHeight].join(' '));
    icon.setAttribute('class', 'icon');
    const path = doc.createElementNS(SVGNS, 'path');
    path.setAttribute('d', thisIcon.path);
    if (thisIcon.transform) {
      path.setAttribute('transform', thisIcon.transform);
    } else if (thisIcon.ascent !== undefined) {
      // legacy icon transform calculation
      path.setAttribute('transform', 'matrix(1 0 0 -1 0 ' + thisIcon.ascent + ')');
    }
    icon.appendChild(path);
  }

  if (thisIcon.svg) {
    if (thisIcon.svg === ICONS.newplotlylogo.svg) {
      // built node by node: DOMParser.parseFromString is a Trusted Types sink
      icon = buildNode(doc, LOGO_SVG) as Element;
    } else {
      try {
        const parsed = new DOMParser().parseFromString(thisIcon.svg, 'application/xml').childNodes[0];
        icon = parsed && parsed.nodeType === 1 ? (parsed as Element) : null;
      } catch {
        icon = null;
      }
    }
  }

  if (!icon) return createIcon(doc, ICONS.question);
  icon.setAttribute('height', '1em');
  icon.setAttribute('width', '1em');
  return icon;
}

// ---------------------------------------------------------------------------
// the toolbar element (modebar.js ModeBar)

interface HoverStyle {
  active: string;
  inactive: string;
}
const hoverStyles = new WeakMap<Element, HoverStyle>();

// Lib.setStyleOnHover: emulate :hover with listeners (no inline CSS, for strict CSPs)
function onButtonEnter(this: HTMLElement) {
  const hs = hoverStyles.get(this);
  const child = this.querySelector<SVGElement>('.icon path');
  if (child && hs) child.style.fill = hs.active;
}
function onButtonLeave(this: HTMLElement) {
  const hs = hoverStyles.get(this);
  const child = this.querySelector<SVGElement>('.icon path');
  if (child && hs) child.style.fill = this.matches('.active') ? hs.active : hs.inactive;
}

class ModeBarView {
  readonly element: HTMLDivElement;
  private s: State;
  private buttons: ButtonConfig[][] | null = null;
  private buttonElements: HTMLButtonElement[] = [];
  private buttonsNames: string[] = [];
  private hasLogo: boolean | undefined;
  private locale: unknown;

  constructor(
    container: HTMLElement,
    state: State,
    buttons: ButtonConfig[][],
    private readonly uid: string,
    private readonly onClick: (config: ButtonConfig, ev: MouseEvent) => void,
  ) {
    this.s = state;
    this.element = container.ownerDocument.createElement('div');
    this.update(state, buttons);
    container.appendChild(this.element);
  }

  update(s: State, buttons: ButtonConfig[][]) {
    this.s = s;
    const { cfg, style } = s;
    const el = this.element;
    const modeBarId = 'modebar-' + (typeof s.layout._uid === 'string' ? s.layout._uid : this.uid);

    el.setAttribute('id', modeBarId);
    el.setAttribute('role', 'toolbar');
    el.className = 'modebar modebar--custom';
    if (cfg.displayModeBar === 'hover') el.className += ' modebar--hover ease-bg';

    const vertical = style.orientation === 'v';
    if (vertical) {
      el.className += ' vertical';
      buttons = buttons.slice().reverse();
    }

    // group backgrounds set through the CSSOM, not inline CSS (strict CSPs)
    el.querySelectorAll<HTMLElement>('.modebar-group').forEach((g) => {
      g.style.backgroundColor = style.bgcolor;
    });

    // if buttons or logo have changed, redraw modebar interior
    const needsNewButtons = !this.hasButtons(buttons);
    const needsNewLogo = this.hasLogo !== cfg.displaylogo;
    const needsNewLocale = this.locale !== cfg.locale;
    this.locale = cfg.locale;

    if (needsNewButtons || needsNewLogo || needsNewLocale) {
      this.removeAllButtons();
      this.updateButtons(buttons);
      if (cfg.watermark || cfg.displaylogo) {
        const logoGroup = this.getLogo();
        if (cfg.watermark) logoGroup.className = logoGroup.className + ' watermark';
        if (vertical) el.insertBefore(logoGroup, el.childNodes[0]);
        else el.appendChild(logoGroup);
        this.hasLogo = true;
      }
    }

    this.updateActiveButton();
    this.setStyleOnHover();
  }

  private updateButtons(buttons: ButtonConfig[][]) {
    this.buttons = buttons;
    this.buttonElements = [];
    this.buttonsNames = [];
    for (const buttonGroup of buttons) {
      const group = this.createGroup();
      for (const buttonConfig of buttonGroup) {
        const buttonName = buttonConfig && buttonConfig.name;
        if (!buttonName) throw new Error("must provide button 'name' in button config");
        if (this.buttonsNames.indexOf(buttonName) !== -1) throw new Error("button name '" + buttonName + "' is taken");
        this.buttonsNames.push(buttonName);
        const button = this.createButton(buttonConfig);
        this.buttonElements.push(button);
        group.appendChild(button);
      }
      this.element.appendChild(group);
    }
  }

  private createGroup(): HTMLDivElement {
    const group = this.element.ownerDocument.createElement('div');
    group.className = 'modebar-group';
    group.style.backgroundColor = this.s.style.bgcolor;
    return group;
  }

  private createButton(config: ButtonConfig): HTMLButtonElement {
    const doc = this.element.ownerDocument;
    const builtin = isBuiltin(config) ? config : null;
    const button = doc.createElement('button');

    button.setAttribute('type', 'button');
    button.setAttribute('rel', 'tooltip');
    button.className = 'modebar-btn';

    let title: any;
    if (builtin) title = builtin.title(this.s);
    else {
      title = config.title;
      if (title === undefined) title = config.name;
      // for localization: allow title to be a callable that takes gd as arg
      else if (typeof title === 'function') title = title(this.s.gd);
    }
    if (title || title === 0) {
      button.setAttribute('data-title', String(title));
      button.setAttribute('aria-label', String(title));
    }

    if (config.attr !== undefined) button.setAttribute('data-attr', String(config.attr));

    let val: any = config.val;
    if (val !== undefined) {
      if (typeof val === 'function') val = builtin ? val(this.s) : val(this.s.gd);
      button.setAttribute('data-val', String(val));
    }

    if (!builtin && typeof (config as Obj).click !== 'function') {
      throw new Error("must provide button 'click' function in button config");
    }
    button.addEventListener('click', (ev) => {
      const target = ev.currentTarget as HTMLElement;
      this.onClick(config, ev);
      this.updateActiveButton(target);
    });

    button.setAttribute('data-toggle', String(config.toggle || false));
    if (config.toggle) button.classList.add('active');

    const icon = config.icon;
    if (typeof icon === 'function') button.appendChild(icon());
    else button.appendChild(createIcon(doc, icon || ICONS.question));
    button.setAttribute('data-gravity', config.gravity || 'n');

    return button;
  }

  /** Active state from the layout attribute each button tracks (or its toggle state). */
  updateActiveButton(buttonClicked?: HTMLElement) {
    const { layout, style } = this.s;
    const dataAttrClicked = buttonClicked !== undefined ? buttonClicked.getAttribute('data-attr') : null;

    const updateButtonStyle = (button: HTMLElement, isActive: boolean) => {
      const childEl = button.querySelector<SVGElement>('.icon path');
      if (childEl) childEl.style.fill = isActive || button.matches(':hover') ? style.activecolor : style.color;
    };

    for (const button of this.buttonElements) {
      const thisval = button.getAttribute('data-val') || true;
      const dataAttr = button.getAttribute('data-attr');
      const isToggleButton = button.getAttribute('data-toggle') === 'true';

      if (isToggleButton) {
        // toggle buttons have no one-to-one equivalent in the layout
        if (dataAttr === dataAttrClicked) {
          const isActive = !button.classList.contains('active');
          button.classList.toggle('active', isActive);
          updateButtonStyle(button, isActive);
        }
      } else {
        const val = dataAttr === null ? dataAttr : nestedGet(layout, dataAttr);
        button.classList.toggle('active', val === thisval);
        updateButtonStyle(button, val === thisval);
      }
    }
  }

  private setStyleOnHover() {
    const hs: HoverStyle = { active: this.s.style.activecolor, inactive: this.s.style.color };
    this.element.querySelectorAll<HTMLElement>('.modebar-btn').forEach((el) => {
      hoverStyles.set(el, hs);
      if (!el.getAttribute('data-btn-style-event-added')) {
        el.addEventListener('mouseenter', onButtonEnter);
        el.addEventListener('mouseleave', onButtonLeave);
        el.setAttribute('data-btn-style-event-added', 'true');
      }
    });
  }

  private hasButtons(buttons: ButtonConfig[][]): boolean {
    const currentButtons = this.buttons;
    if (!currentButtons) return false;
    if (buttons.length !== currentButtons.length) return false;
    for (let i = 0; i < buttons.length; ++i) {
      if (buttons[i].length !== currentButtons[i].length) return false;
      for (let j = 0; j < buttons[i].length; j++) {
        if (buttons[i][j]?.name !== currentButtons[i][j]?.name) return false;
      }
    }
    return true;
  }

  private getLogo(): HTMLDivElement {
    const doc = this.element.ownerDocument;
    const group = this.createGroup();
    const a = doc.createElement('a');
    a.href = 'https://plotly.com/';
    a.target = '_blank';
    a.setAttribute('data-title', localize(this.s.cfg, 'Produced with Plotly.js') + ' (v' + PLOTLY_VERSION + ')');
    a.className = 'modebar-btn plotlyjsicon modebar-btn--logo';
    a.appendChild(createIcon(doc, ICONS.newplotlylogo));
    group.appendChild(a);
    return group;
  }

  private removeAllButtons() {
    while (this.element.firstChild) this.element.removeChild(this.element.firstChild);
    this.hasLogo = false;
  }

  destroy() {
    this.element.remove();
  }
}

// ---------------------------------------------------------------------------

/** Lib.randstr: 6 hex digits, unique among the document's modebar ids. */
function randstr(doc: Document): string {
  for (let tries = 0; ; tries++) {
    let res = '';
    for (let i = 0; i < 6; i++) res = Math.floor(Math.random() * 16).toString(16) + res;
    if (tries > 9 || !doc.getElementById('modebar-' + res)) return res;
  }
}

/**
 * The chart's modebar. Owns `div.modebar-container` (appended to the
 * `.svg-container`, as in Plotly's makePlotFramework) and the `div.modebar`
 * inside it, which exists while displayModeBar (or config.watermark) is on.
 * Call `update` after every plot/react/relayout, including right after handling
 * a 'dragmode' or 'hovermode' action, so active states follow the layout as
 * Plotly's synchronous relayout does.
 */
export class Modebar {
  /** `div.modebar-container` (position absolute, top/right 0) */
  readonly container: HTMLDivElement;
  private view: ModeBarView | null = null;
  private state: State | null = null;
  private readonly uid: string;
  private destroyed = false;

  constructor(
    private readonly svgContainer: HTMLElement,
    private readonly onAction: (a: ModebarAction) => void,
  ) {
    const doc = svgContainer.ownerDocument;
    injectModebarStyles(doc);
    this.uid = randstr(doc);
    this.container = doc.createElement('div');
    this.container.className = 'modebar-container';
    this.container.style.position = 'absolute';
    this.container.style.top = '0px';
    this.container.style.right = '0px';
    svgContainer.appendChild(this.container);
  }

  /** (Re)build the buttons when config/layout change and refresh active states (manage.js). */
  update(ctx: ModebarContext): void {
    if (this.destroyed) return;
    const layout: Obj = ctx.layout || { dragmode: 'zoom' };
    const cfg = resolveConfig(ctx.config);
    const style = supplyModebarDefaults(layout);
    const gd = ctx.gd || (this.svgContainer.closest('.js-plotly-plot') as HTMLElement | null) || this.svgContainer.parentElement?.parentElement || null;
    const state: State = { cfg, style, layout, gd };
    this.state = state;

    // plot_api.js drawFramework: the container spans the paper's width (h) or height (v)
    const cs = this.container.style;
    if (style.orientation === 'h') {
      cs.removeProperty('height');
      cs.width = '100%';
    } else {
      cs.removeProperty('width');
      cs.height = isNumeric(layout.height) ? `${Number(layout.height)}px` : '100%';
    }

    if (!cfg.displayModeBar && !cfg.watermark) {
      if (this.view) {
        this.view.destroy();
        this.view = null;
      }
      return;
    }

    if (!Array.isArray(cfg.modeBarButtonsToRemove)) {
      throw new Error(['*modeBarButtonsToRemove* configuration options', 'must be an array.'].join(' '));
    }
    if (!Array.isArray(cfg.modeBarButtonsToAdd)) {
      throw new Error(['*modeBarButtonsToAdd* configuration options', 'must be an array.'].join(' '));
    }

    const customButtons = cfg.modeBarButtons;
    let buttonGroups: ButtonConfig[][];
    if (Array.isArray(customButtons) && customButtons.length) {
      buttonGroups = fillCustomButton(customButtons);
    } else if (!cfg.displayModeBar && cfg.watermark) {
      buttonGroups = [];
    } else {
      const allFixed = typeof ctx.allAxesFixed === 'boolean' ? ctx.allAxesFixed : areAllAxesFixed(layout);
      buttonGroups = getButtonGroups(cfg, style, layout, !!ctx.hasMarkers, allFixed);
    }

    if (this.view) this.view.update(state, buttonGroups);
    else this.view = new ModeBarView(this.container, state, buttonGroups, this.uid, (c, ev) => this.click(c, ev));
  }

  /** The `div.modebar` element while the toolbar is shown. */
  get element(): HTMLDivElement | null {
    return this.view ? this.view.element : null;
  }

  private click(config: ButtonConfig, ev: MouseEvent) {
    const state = this.state;
    if (!state || this.destroyed) return;
    if (isBuiltin(config)) {
      const action = config.action(state, ev.currentTarget as HTMLElement);
      if (action) this.onAction(action);
    } else {
      this.onAction({ type: 'custom', button: config, event: ev });
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.view) this.view.destroy();
    this.view = null;
    this.container.remove();
  }
}

/**
 * Hover labels (src/overlay/hoverlabels.ts) against plotly.js 4.3.1. The
 * fixtures (bench/gen-fixtures-hover.mjs) hold, for every hover, the state
 * createHoverText left on each label (bx, by, ty0, anchor, offset, del, ...;
 * removed and deleted labels too), the label DOM (transforms, path d, text
 * positions, rects, colours), the common axis label and the unified hover box
 * as Chromium drew them, plus the text boxes Chromium measured. The tests
 * feed those boxes back, so every number must match Plotly's exactly.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  alignHoverLabel,
  applyHoverinfo,
  commonLabelState,
  createUnifiedGroupTitleState,
  hoverLabelText,
  layoutHoverLabels,
  positionUnifiedHover,
  prepareHoverLabels,
  unifiedHoverEntries,
  unifiedHoverLegend,
  type HoverLabelAxis,
  type HoverLabelMeasures,
  type HoverLabelPoint,
  type HoverLabelsInput,
} from '../src/overlay/hoverlabels';
import { legendTraceFromFull, type LegendFont, type LegendTrace } from '../src/overlay/legend';
import { applyHovertemplate } from '../src/layout/hovertemplate';
import { SCALES } from '../src/layout/colorscale';
import { parseColor, toCss } from '../src/util/color';
import type { FullHoverLabel, HoverMode } from '../src/layout/hovermode';

type Obj = Record<string, any>;
const DIR = fileURLToPath(new URL('./fixtures/hover/', import.meta.url));
const load = (name: string): Obj => JSON.parse(readFileSync(DIR + name, 'utf8'));
const FIGURES = readdirSync(DIR)
  .filter((f) => f.endsWith('.json') && f !== 'defaults.json')
  .map((f) => f.replace(/\.json$/, ''));

/** CSS names used by the fixtures (node has no canvas to parse names) */
const NAMES: Obj = { red: '#ff0000', green: '#008000', blue: '#0000ff', orange: '#ffa500', purple: '#800080', black: '#000000' };
/** the hover colour of one point: arrays are indexed by point number (createHoverText), names resolved */
function pointColor(c: unknown, index: unknown): string | undefined {
  const v = Array.isArray(c) ? c[index as number] : c;
  return typeof v === 'string' ? NAMES[v] ?? v : undefined;
}
/** recorded `{ undefined: true }` markers -> undefined */
const u = (v: unknown) => (v && typeof v === 'object' && (v as Obj).undefined === true ? undefined : v);
/** a colour as the browser serialises it into an inline style */
const css = (c: string | undefined) => (c ? toCss(parseColor(c) ?? [0, 0, 0, 1]) : c);
/** "fill: x; stroke: y" -> { fill: x, stroke: y } */
function styleMap(s: string | undefined): Obj {
  const out: Obj = {};
  for (const decl of (s ?? '').split(/;\s*/)) {
    const i = decl.indexOf(':');
    if (i > 0) out[decl.slice(0, i).trim()] = decl.slice(i + 1).trim();
  }
  return out;
}
/** compare two attribute strings number by number (Plotly builds them with the same arithmetic: exact up to float noise) */
function sameNums(a: string | null | undefined, b: string | null | undefined, eps = 1e-6): boolean {
  if (a === b) return true;
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const re = /-?\d*\.?\d+(?:e[-+]?\d+)?/gi;
  if (a.replace(re, '#') !== b.replace(re, '#')) return false;
  const na = a.match(re) ?? [];
  const nb = b.match(re) ?? [];
  return na.length === nb.length && na.every((v, i) => Math.abs(+v - +nb[i]) <= eps);
}

function axis(ax: Obj): HoverLabelAxis {
  return { _id: ax._id, _offset: ax._offset, _length: ax._length, side: ax.side, range: ax._rl, _mainLinePosition: ax._mainLinePosition };
}

/** the trace text Plotly's fillText puts on a hover point (hovertext first) */
function traceText(tin: Obj, index: unknown): unknown {
  const src = tin.hovertext !== undefined ? tin.hovertext : tin.text;
  if (Array.isArray(src)) return typeof index === 'number' ? src[index] : undefined;
  return src;
}

/** A hover point as cleanPoint leaves it, from the recorded label state + the figure. */
function pointFrom(d: Obj, fig: Obj, info: Obj, mode: string, hovermode: HoverMode, snap: Obj): HoverLabelPoint {
  const ti = d.trace.index;
  const tin = fig.data[ti];
  const full = info.traces[ti];
  const p: HoverLabelPoint = {
    trace: ti,
    type: d.trace.type,
    index: d.index,
    x0: d.x0,
    x1: d.x1,
    y0: d.y0,
    y1: d.y1,
    posref: d.posref,
    distance: d.distance,
    xLabel: u(d.xLabel) as string | undefined,
    yLabel: u(d.yLabel) as string | undefined,
    zLabel: u(d.zLabel) as string | undefined,
    xLabelVal: u(d.xLabelVal) as number | undefined,
    yLabelVal: u(d.yLabelVal) as number | undefined,
    text: traceText(tin, d.index),
    name: full.name,
    nameOverride: u(d.nameOverride) as string | undefined,
    nameLength: d.nameLength,
    hoverinfo: d.hoverinfo,
    color: pointColor(u(d.color), d.index),
    bgcolor: u(d.bgcolor) as string | undefined,
    borderColor: u(d.borderColor) as string | undefined,
    fontFamily: d.fontFamily,
    fontSize: d.fontSize,
    fontColor: u(d.fontColor) as string | undefined,
    textAlign: d.textAlign,
    idealAlign: u(d.idealAlign) as HoverLabelPoint['idealAlign'],
    showarrow: full.hoverlabel ? full.hoverlabel.showarrow : true,
  };
  applyHoverinfo(p, d.hoverinfo);
  if (typeof d.hovertemplate === 'string' && d.hovertemplate) {
    const ev = (snap.hoverdata as Obj[]).find((e) => e.curveNumber === ti && String(e.pointNumber) === String(d.index)) ?? {};
    const tmpl = d.hovertemplate;
    p.hovertemplate = (t0) =>
      applyHovertemplate({
        hovertemplate: tmpl,
        eventData: { ...ev, fullData: { name: full.name }, data: { name: full.name } },
        labels: { xLabel: p.xLabel, yLabel: p.yLabel, xVal: u(d.xVal), yVal: u(d.yVal) },
        name: full.name,
        nameLength: d.nameLength,
        hovermode,
        commonLabel: t0,
      });
  }
  void mode;
  return p;
}

function inputFor(fx: Obj, mode: string, snap: Obj, points: HoverLabelPoint[], rotateLabels: boolean): HoverLabelsInput {
  const L = fx.modes[mode].info.layout;
  const bg = toCss(parseColor(L.plot_bgcolor)!);
  return {
    hovermode: mode as HoverMode,
    rotateLabels,
    bgColor: bg,
    hoverlabel: L.hoverlabel as FullHoverLabel,
    hoverdistance: L.hoverdistance,
    width: L.width,
    height: L.height,
    font: L.font,
    xa: axis(L.xaxis),
    ya: axis(L.yaxis),
    points,
  };
}

// ---------------------------------------------------------------- individual labels + common label

describe('createHoverText / hoverAvoidOverlaps / alignHoverText vs plotly.js', () => {
  for (const name of FIGURES) {
    const fx = load(name + '.json');
    for (const mode of Object.keys(fx.modes)) {
      if (mode.includes('unified')) continue;
      it(`${name} / ${mode}`, () => {
        const run = fx.modes[mode];
        for (const s of run.snaps) {
          const ctx = `${name} ${mode} ${JSON.stringify(s.cursor)}`;
          const all: Obj[] = s.allLabels;
          if (!all.length) {
            expect(s.labels.length, ctx).toBe(0);
            continue;
          }
          const points = all.map((d) => pointFrom(d, fx.figure, run.info, mode, mode as HoverMode, s));
          const rotate = s.labels.some((l: Obj) => /rotate/.test(l.transform));
          const input = inputFor(fx, mode, s, points, rotate);
          const prepared = prepareHoverLabels(input);

          // the common label shows exactly when Plotly drew one
          expect(prepared.showCommonLabel, `${ctx} common`).toBe(!!s.common);

          // measured boxes: Plotly's own (tx widths, by, ty0)
          const measures: HoverLabelMeasures = {
            labels: all.map((d) => ({
              nums: { width: d.txwidth, height: d.by - 6, top: -d.ty0 },
              name: d.tx2width ? { width: d.tx2width - 6, height: d.by - 6, top: -d.ty0 } : null,
            })),
          };
          if (s.common) {
            const m = s.common.measure;
            measures.common = { box: { width: m.width, height: m.height, top: m.top, bottom: m.top + m.height }, tspanWidths: s.common.tspanWidths };
          }
          const out = layoutHoverLabels(input, prepared, measures);

          prepared.labels.forEach((Lb, i) => {
            const d = all[i];
            const c = `${ctx} label ${i} (trace ${d.trace.index})`;
            expect(Lb.anchor, c).toBe(d.anchor);
            expect(Lb.bx, c).toBeCloseTo(d.bx, 9);
            expect(Lb.by, c).toBeCloseTo(d.by, 9);
            expect(Lb.tx2width, c).toBeCloseTo(d.tx2width, 9);
            expect(Lb.pos, c).toBeCloseTo(d.pos, 9);
            expect(Lb.crossPos, c).toBeCloseTo(d.crossPos, 9);
            expect(Lb.offset, `${c} offset`).toBeCloseTo(d.offset, 6);
            expect(!!Lb.del, `${c} del`).toBe(!!u(d.del));
            expect(Lb.removed, `${c} removed`).toBe(!d.attached && !u(d.del));
          });

          // the drawn labels: text, colours, transform, path, text positions, name rect
          const drawn = prepared.labels.map((Lb, i) => ({ Lb, geo: out.geometry[i] })).filter((x) => x.geo);
          expect(drawn.length, `${ctx} drawn`).toBe(s.labels.length);
          drawn.forEach(({ Lb, geo }, k) => {
            const e = s.labels[k];
            const c = `${ctx} drawn ${k}`;
            expect(Lb.text, c).toBe(e.nums['data-unformatted']);
            if (e.name) expect(Lb.name, c).toBe(e.name['data-unformatted']);
            else expect(Lb.hasName && Lb.tx2width > 0, c).toBe(false);
            expect(geo!.transform, `${c} transform`).toBe(e.transform);
            expect(sameNums(geo!.path, e.path.d), `${c} path ${geo!.path} vs ${e.path.d}`).toBe(true);
            const ps = styleMap(e.path.style);
            expect(css(Lb.numsColor), `${c} fill`).toBe(ps.fill);
            expect(css(Lb.contrastColor), `${c} stroke`).toBe(ps.stroke);
            expect(geo!.nums.anchor, c).toBe(e.nums['text-anchor']);
            expect(geo!.nums.x, `${c} nums x`).toBeCloseTo(+e.nums.x, 9);
            expect(geo!.nums.y, `${c} nums y`).toBeCloseTo(+e.nums.y, 9);
            const ns = styleMap(e.nums.style);
            expect(Lb.numsFont.family, c).toBe(ns['font-family'].replace(/"/g, ''));
            expect(Lb.numsFont.size + 'px', c).toBe(ns['font-size']);
            expect(css(Lb.numsFont.color), c).toBe(ns.fill);
            if (e.name) {
              expect(geo!.name!.x, `${c} name x`).toBeCloseTo(+e.name.x, 9);
              expect(geo!.name!.y, `${c} name y`).toBeCloseTo(+e.name.y, 9);
              expect(css(Lb.nameColor), c).toBe(styleMap(e.name.style).fill);
              expect(geo!.rect!.x, c).toBeCloseTo(+e.rect.x, 9);
              expect(geo!.rect!.y, c).toBeCloseTo(+e.rect.y, 9);
              expect(geo!.rect!.width, c).toBeCloseTo(+e.rect.width, 9);
              expect(geo!.rect!.height, c).toBeCloseTo(+e.rect.height, 9);
            }
          });

          // the common axis label
          if (s.common) {
            const cl = out.common!;
            const c = `${ctx} common`;
            expect(cl.t0, c).toBe(s.common.text['data-unformatted']);
            expect(sameNums(`translate(${cl.lx},${cl.ly})`, s.common.transform), `${c} transform`).toBe(true);
            expect(sameNums(cl.path, s.common.path.d), `${c} path ${cl.path} vs ${s.common.path.d}`).toBe(true);
            expect(cl.anchor, c).toBe(s.common.text['text-anchor']);
            expect(cl.textX, c).toBeCloseTo(+s.common.text.x, 9);
            expect(cl.textY, c).toBeCloseTo(+s.common.text.y, 9);
            const ps = styleMap(s.common.path.style);
            expect(css(cl.bgcolor), c).toBe(ps.fill);
            expect(css(cl.stroke), c).toBe(ps.stroke);
            expect(css(cl.font.color), c).toBe(styleMap(s.common.text.style).fill);
            expect(cl.clipPath, c).toBe(s.common.clipPath ? s.common.clipPath.d : null);
            s.common.text.tspans.forEach((ts: Obj, i: number) => {
              if (cl.tspanX[i] !== null) expect(cl.tspanX[i], c).toBeCloseTo(+ts.x, 9);
            });
          }
        }
      });
    }
  }
});

// ---------------------------------------------------------------- unified hover

const VIRIDIS = SCALES.Viridis;

/** fullData -> the legend's view of each trace (legendTraceFromFull) */
function legendTraces(fx: Obj, info: Obj): LegendTrace[] {
  return info.traces.map((t: Obj, i: number) => {
    let tin = fx.figure.data[i];
    const mc = tin.marker && tin.marker.color;
    // node has no canvas to parse CSS names: resolve the ones the fixtures use
    if (Array.isArray(mc) && typeof mc[0] === 'string') tin = { ...tin, marker: { ...tin.marker, color: mc.map((c: string) => NAMES[c] ?? c) } };
    const scaled = Array.isArray(mc) && typeof mc[0] === 'number';
    const cs = t.type === 'heatmap' ? { colorscale: SCALES.RdBu, reversescale: false, min: 0, max: 1 } : scaled ? { colorscale: VIRIDIS, reversescale: false, min: Math.min(...mc), max: Math.max(...mc) } : null;
    return legendTraceFromFull(
      {
        type: t.type,
        index: t.index,
        uid: t.uid,
        name: t.name,
        visible: t.visible,
        opacity: t.opacity,
        mode: t.mode,
        marker: t.marker ? { ...t.marker, color: tin.marker?.color ?? t.marker.color } : {},
        line: t.line ?? {},
        _input: tin,
      } as any,
      cs as any,
    );
  });
}

describe('unified hover box vs plotly.js (legend in hover mode)', () => {
  for (const name of FIGURES) {
    const fx = load(name + '.json');
    for (const mode of ['x unified', 'y unified'] as const) {
      if (!fx.modes[mode]) continue;
      it(`${name} / ${mode}`, () => {
        const run = fx.modes[mode];
        const L = run.info.layout;
        const traces = legendTraces(fx, run.info);
        // the generator plots afresh for every mode: one quirk state per run
        const groupTitles = createUnifiedGroupTitleState();
        for (const s of run.snaps) {
          const ctx = `${name} ${mode} ${JSON.stringify(s.cursor)}`;
          if (!s.unified) {
            expect(s.hoverdata?.length ?? 0, ctx).toBe(0);
            continue;
          }
          const U = s.unified;
          const items: Obj[] = U.groups.flatMap((g: Obj) => g.traces);
          // the hover points behind the entries (the drawn items carry them; group titles do not)
          const ptData = items.map((t) => t.data).filter((d) => d.trace && d.trace.index !== undefined && d.posref !== undefined);
          const byKey = new Map(ptData.map((d) => [d.trace.index + ':' + String(d.index), d]));
          const points = (s.hoverdata as Obj[]).map((h) => {
            const d = byKey.get(h.curveNumber + ':' + String(h.pointNumber));
            if (d) {
              const p = pointFrom(d, fx.figure, run.info, mode, mode, s);
              p.legend = traces[p.trace];
              return p;
            }
            // hoverinfo 'none': not in the box
            return { trace: h.curveNumber, index: h.pointNumber, x0: 0, x1: 0, y0: 0, y1: 0, posref: 0, distance: 0, hoverinfo: 'none' } as HoverLabelPoint;
          });
          const { t0 } = commonLabelState(points, mode, L.hoverdistance);
          const entries = unifiedHoverEntries(points, mode, t0, L.hoversort);
          const expTexts = items.filter((t) => t.data && t.data.posref !== undefined).map((t) => t.text['data-unformatted']);
          // (the legend then groups and ranks them: the item order is checked below)
          expect(entries.map((e) => e.text).sort(), ctx).toEqual(expTexts.slice().sort());
          if (!L.legend || !/grouped/.test(L.legend.traceorder)) expect(entries.map((e) => e.text), ctx).toEqual(expTexts);

          // text widths Chromium measured, keyed by text
          const widths = new Map<string, number>();
          for (const t of items) widths.set(t.text['data-unformatted'], t.width);
          if (U.title) widths.set(U.title['data-unformatted'], U.titleWidth);
          const measure = (text: string, _f: LegendFont) => {
            const w = widths.get(text);
            if (w === undefined) throw new Error(`no width for ${JSON.stringify(text)}`);
            return w;
          };
          const ul = unifiedHoverLegend(
            {
              hovermode: mode,
              hoverlabel: L.hoverlabel,
              traceorder: L.legend ? L.legend.traceorder : undefined,
              traces,
              title: t0,
              entries,
              width: L.width,
              height: L.height,
              size: L._size,
              groupTitles,
            },
            measure,
          )!;
          const lay = ul.layout;
          expect(lay.title ? lay.title.text : null, ctx).toBe(U.title ? U.title['data-unformatted'] : null);
          if (U.title) {
            expect(lay.title!.x, ctx).toBeCloseTo(+U.title.x, 9);
            expect(lay.title!.y, ctx).toBeCloseTo(+U.title.y, 9);
            expect(styleMap(U.title.style)['font-size'], ctx).toBe(lay.title!.font.size + 'px');
          }
          const bw = ul.legend.borderwidth;
          expect(lay.width - bw, `${ctx} bg width`).toBe(+U.bg.width);
          expect(lay.height - bw, `${ctx} bg height`).toBe(+U.bg.height);
          expect(lay.width - 2 * bw, ctx).toBe(+U.clipRect.width);
          const bgs = styleMap(U.bg.style);
          expect(css(ul.legend.bgcolor), ctx).toBe(bgs.fill);
          expect(css(ul.legend.bordercolor), ctx).toBe(bgs.stroke);
          expect(lay.groupTransforms.map((t) => t ?? null), ctx).toEqual(U.groups.map((g: Obj) => g.transform));
          expect(lay.items.length, ctx).toBe(items.length);
          lay.items.forEach((it, k) => {
            const e = items[k];
            const c = `${ctx} item ${k}`;
            expect(it.text, c).toBe(e.text['data-unformatted']);
            expect(it.transform, c).toBe(e.transform);
            const right = ul.rightAligned[k];
            expect(right !== null ? 'end' : 'start', c).toBe(e.text['text-anchor']);
            expect(right ?? it.textX, c).toBeCloseTo(+e.text.x, 9);
            expect(it.textY, c).toBeCloseTo(+e.text.y, 9);
            // group titles: the shared group title font (UnifiedGroupTitleState)
            if (it.groupTitle) {
              const ts = styleMap(e.text.style);
              expect(it.groupTitle.font.size + 'px', `${c} group title size`).toBe(ts['font-size']);
              expect(css(it.groupTitle.font.color), `${c} group title color`).toBe(ts.fill);
              expect(it.groupTitle.font.family.replace(/"/g, ''), `${c} group title family`).toBe(ts['font-family'].replace(/"/g, ''));
            }
            // swatch paths (d + style)
            const expPaths = e.layers ? e.layers.children.flatMap((ch: Obj) => ch.paths) : [];
            const st = it.style;
            const got = [st.fill, st.line, ...st.points].filter(Boolean);
            expect(got.length, `${c} swatch`).toBe(expPaths.length);
            got.forEach((p, j) => {
              expect(p!.d, c).toBe(expPaths[j].d);
              const es = styleMap(expPaths[j].style);
              const gs = styleMap(p!.style);
              if (p!.gradient) {
                delete es.fill;
                expect(es['stroke-miterlimit'], c).toBe(gs['stroke-miterlimit']);
              } else {
                for (const k2 of Object.keys(es)) expect(gs[k2], `${c} ${k2}`).toBe(es[k2]);
              }
            });
          });

          // position next to the winning point
          // Plotly measures g.legend before moving it: the bg rect's size (the recorded client box carries float noise from its final position)
          const pos = positionUnifiedHover(points, mode, { width: +U.bg.width, height: +U.bg.height }, axis(L.xaxis), axis(L.yaxis), L.width, L.height);
          expect(sameNums(pos.transform, U.transform), `${ctx} ${pos.transform} vs ${U.transform}`).toBe(true);
        }
      });
    }
  }
});

// ---------------------------------------------------------------- getHoverLabelText rules

describe('hoverLabelText (getHoverLabelText)', () => {
  const base: HoverLabelPoint = { trace: 0, x0: 0, x1: 0, y0: 0, y1: 0, posref: 0, distance: 0 };
  it('xy pair, text, name', () => {
    expect(hoverLabelText({ ...base, xLabel: '1', yLabel: '2', name: 'n' }, false, 'closest', undefined, true)).toEqual({ text: '(1, 2)', name: 'n', removed: false });
    expect(hoverLabelText({ ...base, xLabel: '1', yLabel: '2', text: 'hi' }, false, 'closest', undefined, true).text).toBe('(1, 2)<br>hi');
    expect(hoverLabelText({ ...base, xLabel: '1', yLabel: '2', text: 0 }, false, 'closest', undefined, true).text).toBe('(1, 2)<br>0');
  });
  it('common label: only the other value', () => {
    expect(hoverLabelText({ ...base, xLabel: '1', yLabel: '2' }, true, 'x', '1', true).text).toBe('2');
    expect(hoverLabelText({ ...base, xLabel: '3', yLabel: '2' }, true, 'x', '1', true).text).toBe('(3, 2)');
  });
  it('z labels', () => {
    expect(hoverLabelText({ ...base, xLabel: '1', yLabel: '2', zLabel: '3' }, false, 'x', '1', true).text).toBe('x: 1<br>y: 2<br>z: 3');
    expect(hoverLabelText({ ...base, zLabel: '3' }, false, 'x', '1', true).text).toBe('3');
  });
  it('empty text: the name moves in, nothing at all removes the label', () => {
    expect(hoverLabelText({ ...base, name: 'n' }, false, 'closest', undefined, true)).toEqual({ text: 'n', name: 'n', removed: false });
    expect(hoverLabelText({ ...base }, false, 'closest', undefined, true).removed).toBe(true);
    expect(hoverLabelText({ ...base }, false, 'closest', undefined, false).removed).toBe(false);
  });
  it('names are shortened to nameLength', () => {
    expect(hoverLabelText({ ...base, yLabel: '1', name: 'a very long trace name indeed', nameLength: 15 }, false, 'closest', undefined, true).name).toBe('a very long ...');
  });
  it('a single deleted / removed label draws nothing', () => {
    const L = prepareHoverLabels({
      hovermode: 'closest',
      rotateLabels: false,
      bgColor: 'rgb(255, 255, 255)',
      hoverlabel: { font: { family: 'Arial', size: 13 } as any, namelength: 15, showarrow: true, align: 'auto' },
      hoverdistance: 20,
      width: 700,
      height: 450,
      xa: { _id: 'x', _offset: 80, _length: 540, side: 'bottom', range: [0, 1], _mainLinePosition: 370 },
      ya: { _id: 'y', _offset: 100, _length: 270, side: 'left', range: [0, 1], _mainLinePosition: 79 },
      points: [{ ...base }],
    }).labels[0];
    L.del = true;
    expect(alignHoverLabel(L, false)).toBeNull();
  });
});

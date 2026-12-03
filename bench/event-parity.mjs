// Event-parity suite (PRD 12): identical real mouse input on Plotly and
// Hyperplot, event payloads compared field by field.
// usage: node event-parity.mjs   (bench dev server on :5199)
import { launch } from './browser.mjs';

const figures = {
  numeric: {
    data: [
      { type: 'scattergl', mode: 'markers', x: [1, 2, 3, 4, 5, 6], y: [3, 1, 4, 1, 5, 9], customdata: ['a', 'b', 'c', 'd', 'e', 'f'], name: 'lots' },
      { type: 'scattergl', mode: 'lines+markers', x: [1, 2, 3, 4, 5, 6], y: [2, 2.5, 3, 3.5, 4, 4.5], name: 'trend' },
    ],
    layout: { width: 700, height: 450, showlegend: false, hovermode: 'closest' },
    target: { trace: 0, index: 3 },
  },
  date: {
    data: [{ type: 'scattergl', mode: 'markers', x: ['2026-01-01', '2026-01-02', '2026-01-03', '2026-01-04'], y: [10, 12, 9, 14] }],
    layout: { width: 700, height: 450 },
    target: { trace: 0, index: 2 },
  },
  heatmap: {
    data: [{ type: 'heatmap', z: [[1, 2, 3, 4], [5, 6, null, 8], [9, 10, 11, 12]], customdata: [['a', 'b', 'c', 'd'], ['e', 'f', 'g', 'h'], ['i', 'j', 'k', 'l']] }],
    layout: { width: 700, height: 450 },
    targetXY: { x: 1, y: 1 },
  },
  scatterColorscale: {
    data: [{ type: 'scattergl', mode: 'markers', x: [1, 2, 3, 4], y: [4, 3, 2, 1], marker: { color: [10, 20, 30, 40], colorscale: 'Viridis', size: 12 } }],
    layout: { width: 700, height: 450 },
    target: { trace: 0, index: 1 },
  },
  logY: {
    data: [{ type: 'scattergl', mode: 'markers', x: [1, 2, 3, 4, 5], y: [0.02, 3, 450, 12000, 7e5], customdata: ['a', 'b', 'c', 'd', 'e'] }],
    layout: { width: 700, height: 450, yaxis: { type: 'log' } },
    target: { trace: 0, index: 2 },
  },
  logX: {
    data: [{ type: 'scattergl', mode: 'lines+markers', x: [1, 10, 100, 1000, 10000], y: [3, 1, 4, 1, 5] }],
    layout: { width: 700, height: 450, xaxis: { type: 'log' }, hovermode: 'closest' },
    target: { trace: 0, index: 3 },
  },
  category: {
    data: [
      { type: 'scattergl', mode: 'markers', x: ['W01-A', 'W01-B', 'W02-A', 'W03-C', 'W05-A'], y: [92, 88, 95, 91, 87], name: 'yield' },
      { type: 'scattergl', mode: 'lines', x: ['W02-A', 'W99-Z', 'W01-A'], y: [85, 88, 90], name: 'target' },
    ],
    layout: { width: 700, height: 450, showlegend: false, hovermode: 'closest', xaxis: { categoryorder: 'category ascending' } },
    target: { trace: 0, index: 3 },
  },
  categoryY: {
    data: [{ type: 'scattergl', mode: 'markers', y: ['low', 'mid', 'high', 'mid'], x: [1, 2, 3, 4] }],
    layout: { width: 700, height: 450, yaxis: { categoryorder: 'array', categoryarray: ['high', 'mid', 'low'] } },
    target: { trace: 0, index: 2 },
  },
};

const browser = await launch();
const page = await browser.newPage({ viewport: { width: 800, height: 520 } });
await page.goto('http://localhost:5199/');
await page.waitForFunction(() => window.__libs);

async function run(lib, fig) {
  await page.evaluate(async ([lib, fig]) => {
    await window.__bench.figure(lib, fig.data, fig.layout);
    const gd = window.__bench.gd();
    window.__events = [];
    const summarize = (name, e) => {
      if (!e) return { name, payload: e };
      const out = { name, keys: Object.keys(e).sort() };
      if (e.points) {
        out.points = e.points.map((p) => ({
          keys: Object.keys(p).filter((k) => !['data', 'fullData', 'xaxis', 'yaxis'].includes(k)).sort(),
          curveNumber: p.curveNumber,
          pointNumber: p.pointNumber,
          pointIndex: p.pointIndex,
          x: p.x,
          y: p.y,
          customdata: p.customdata,
          z: p.z,
          markerColor: p['marker.color'],
          xPixel: p.xPixel,
          yPixel: p.yPixel,
          dataIsInput: p.data === gd.data[p.curveNumber],
          fullDataIndex: p.fullData?.index,
          xaxisId: p.xaxis?._id,
        }));
      }
      for (const k of ['xvals', 'yvals', 'xPixel', 'yPixel']) if (k in e) out[k] = e[k];
      if (!e.points && typeof e === 'object') for (const [k, v] of Object.entries(e)) if (typeof v !== 'object') out[k] = v;
      return out;
    };
    for (const name of ['plotly_hover', 'plotly_unhover', 'plotly_click', 'plotly_relayout', 'plotly_doubleclick']) {
      gd.on(name, (e) => window.__events.push(summarize(name, e)));
    }
  }, [lib, fig]);
  const geom = await page.evaluate(([t, xy]) => {
    const gd = window.__bench.gd();
    const fl = gd._fullLayout;
    const r = gd.getBoundingClientRect();
    let x, y;
    if (xy) {
      x = xy.x;
      y = xy.y;
    } else {
      const tr = gd.data[t.trace];
      x = fl.xaxis.d2l ? fl.xaxis.d2l(tr.x[t.index]) : tr.x[t.index];
      y = fl.yaxis.d2l ? fl.yaxis.d2l(tr.y[t.index]) : tr.y[t.index];
    }
    return { px: r.left + fl.xaxis._offset + fl.xaxis.l2p(x), py: r.top + fl.yaxis._offset + fl.yaxis.l2p(y), plot: { x: r.left + fl._size.l, y: r.top + fl._size.t, w: fl._size.w, h: fl._size.h } };
  }, [fig.target, fig.targetXY]);
  const take = () => page.evaluate(() => window.__events.splice(0));
  const res = {};
  await page.mouse.move(geom.plot.x + 2, geom.plot.y + geom.plot.h - 2);
  await page.waitForTimeout(150);
  await take();
  await page.mouse.move(geom.px + 1, geom.py + 1);
  await page.waitForTimeout(250);
  res.hover = await take();
  res.label = await page.evaluate(() => [...document.querySelectorAll('#gd .hoverlayer text')].map((t) => t.textContent).filter(Boolean).sort());
  res.ticks = await page.evaluate(() => ['x', 'y'].map((a) => [...document.querySelectorAll(`#gd .${a}tick text, #gd text.${a}tick`)].filter((t) => t.style.display !== 'none').map((t) => t.textContent)));
  await page.mouse.down();
  await page.mouse.up();
  await page.waitForTimeout(250);
  res.click = await take();
  await page.mouse.move(geom.plot.x + geom.plot.w - 3, geom.plot.y + 3);
  await page.waitForTimeout(250);
  res.unhover = (await take()).filter((e) => e.name === 'plotly_unhover');
  await page.mouse.move(geom.plot.x + geom.plot.w * 0.2, geom.plot.y + geom.plot.h * 0.2);
  await page.mouse.down();
  await page.mouse.move(geom.plot.x + geom.plot.w * 0.6, geom.plot.y + geom.plot.h * 0.7, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(500);
  res.zoom = (await take()).filter((e) => e.name === 'plotly_relayout');
  await page.mouse.dblclick(geom.plot.x + geom.plot.w / 2, geom.plot.y + geom.plot.h / 2);
  await page.waitForTimeout(700);
  res.doubleclick = (await take()).filter((e) => e.name === 'plotly_relayout' || e.name === 'plotly_doubleclick');
  return res;
}

function diff(a, b, path = '', out = []) {
  if (typeof a === 'number' && typeof b === 'number') {
    const tol = Math.max(1e-6, Math.abs(b) * 1e-6);
    if (/Pixel|bbox/.test(path) ? Math.abs(a - b) > 1.5 : Math.abs(a - b) > tol) out.push(`${path}: ${a} vs plotly ${b}`);
    return out;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) out.push(`${path}: length ${a.length} vs plotly ${b.length}`);
    for (let i = 0; i < Math.min(a.length, b.length); i++) diff(a[i], b[i], `${path}[${i}]`, out);
    return out;
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) diff(a[k], b[k], path ? `${path}.${k}` : k, out);
    return out;
  }
  if (a !== b) out.push(`${path}: ${JSON.stringify(a)} vs plotly ${JSON.stringify(b)}`);
  return out;
}

let total = 0;
for (const [name, fig] of Object.entries(figures)) {
  const hp = await run('hyperplot', fig);
  const pl = await run('plotly', fig);
  for (const step of Object.keys(pl)) {
    const d = diff(hp[step], pl[step]);
    total += d.length;
    console.log(`${name}.${step}: ${d.length ? d.length + ' difference(s)' : 'identical'}`);
    for (const line of d.slice(0, 6)) console.log('   ' + line);
  }
}
console.log(`\n${total} difference(s) in total`);
await browser.close();

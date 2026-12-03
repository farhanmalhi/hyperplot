// Browser checks for behaviour unit tests can't cover: Trusted Types / CSP,
// config.responsive, plotly.js 4 event fields, path guard, modern CSS colours.
// Serves the built hyperplot core from a fake origin so CSP headers are real.
// usage: node check-compat.mjs
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';

const core = readFileSync(new URL('../packages/hyperplot/dist/index.js', import.meta.url), 'utf8');
// d3-format's exports map hides dist/, so read the UMD build by path
const d3 = readFileSync(new URL('../packages/hyperplot/node_modules/d3-format/dist/d3-format.min.js', import.meta.url), 'utf8');

const page = (csp) => `<!doctype html><html><head><meta charset="utf-8">
<script src="/d3.js"></script>
<script type="importmap">{"imports":{"d3-format":"/d3shim.js"}}</script>
</head><body style="margin:0"><div id="wrap" style="width:600px;height:400px"><div id="gd" style="width:100%;height:100%"></div></div>
<script type="module">
import Plotly from '/core.js';
window.Plotly = Plotly;
window.ready = true;
</script></body></html>`;

async function open(browser, csp) {
  const ctx = await browser.newContext({ viewport: { width: 900, height: 600 } });
  const p = await ctx.newPage();
  const logs = [];
  p.on('console', (m) => logs.push(m.text()));
  p.on('pageerror', (e) => logs.push('pageerror: ' + e.message));
  await p.route('http://hp.test/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    const js = { 'content-type': 'text/javascript' };
    if (path === '/') return route.fulfill({ body: page(csp), headers: { 'content-type': 'text/html', ...(csp ? { 'content-security-policy': csp } : {}) } });
    if (path === '/core.js') return route.fulfill({ body: core, headers: js });
    if (path === '/d3.js') return route.fulfill({ body: d3, headers: js });
    if (path === '/d3shim.js') return route.fulfill({ body: 'export const format = window.d3.format; export const formatPrefix = window.d3.formatPrefix;', headers: js });
    return route.fulfill({ status: 404, body: '' });
  });
  await p.goto('http://hp.test/');
  await p.waitForFunction(() => window.ready);
  return { p, ctx, logs };
}

const results = {};
const browser = await chromium.launch({ args: ['--use-angle=metal', '--enable-gpu'] });

// 1. Trusted Types enforced, policy allowed -> GPU engine
{
  const { p, ctx, logs } = await open(browser, "require-trusted-types-for 'script'; trusted-types hyperplot; worker-src blob:");
  results.trustedTypesAllowed = await p.evaluate(async () => {
    const gd = document.getElementById('gd');
    await Plotly.newPlot(gd, [{ type: 'scattergl', mode: 'markers', x: [1, 2, 3], y: [3, 1, 2] }], { width: 500, height: 300 });
    return gd._hyperplotEngine;
  });
  results.ttLogs = logs.filter((l) => /trusted|violat|blocked/i.test(l));
  await ctx.close();
}

// 2. Trusted Types enforced, policy NOT allowed -> clean fallback (no Plotly loader here, so a clear rejection)
{
  const { p, ctx, logs } = await open(browser, "require-trusted-types-for 'script'; trusted-types other");
  results.trustedTypesBlocked = await p.evaluate(async () => {
    try {
      await Plotly.newPlot(document.getElementById('gd'), [{ type: 'scattergl', x: [1, 2], y: [1, 2] }], { width: 500, height: 300 });
      return 'rendered (unexpected)';
    } catch (e) {
      return 'rejected: ' + String(e.message).slice(0, 90);
    }
  });
  results.blockedWarning = logs.find((l) => l.includes('[hyperplot] fallback')) ?? null;
  await ctx.close();
}

// 3-6. responsive, xPixel, path guard, modern colour
{
  const { p, ctx } = await open(browser, null);
  const r = await p.evaluate(async () => {
    const gd = document.getElementById('gd');
    await Plotly.newPlot(gd, [{ type: 'scattergl', mode: 'markers', x: [0, 1, 2, 3], y: [0, 1, 0, 1], marker: { size: 14, color: 'oklch(62.8% 0.2577 29.23)' } }], {}, { responsive: true });
    const out = { engine: gd._hyperplotEngine, widthBefore: gd._fullLayout.width, markerRgba: gd._fullData[0]._rgba.marker.map((v) => +v.toFixed(2)) };
    document.getElementById('wrap').style.width = '800px';
    await new Promise((res) => setTimeout(res, 300));
    out.widthAfter = gd._fullLayout.width;
    out.svgContainerWidth = gd.querySelector('.svg-container').style.width;
    out.dblclickDelay = gd._context.doubleClickDelay;
    try {
      await Plotly.relayout(gd, { '__proto__.polluted': 'yes' });
      out.guard = 'accepted';
    } catch (e) {
      out.guard = 'rejected: ' + e.message;
    }
    out.polluted = {}.polluted ?? null;
    return out;
  });
  // hover the second point to read the event payload
  const box = await p.locator('.nsewdrag').boundingBox();
  const target = await p.evaluate(() => {
    const gd = document.getElementById('gd');
    const fl = gd._fullLayout;
    const rect = gd.getBoundingClientRect();
    return { x: rect.left + fl.xaxis._offset + fl.xaxis.l2p(1), y: rect.top + fl.yaxis._offset + fl.yaxis.l2p(1) };
  });
  const hover = p.evaluate(
    () =>
      new Promise((res) => {
        document.getElementById('gd').on('plotly_hover', (e) => res({ xPixel: e.xPixel, yPixel: e.yPixel, pointXPixel: e.points[0].xPixel, pointNumber: e.points[0].pointNumber }));
        setTimeout(() => res(null), 2000);
      }),
  );
  await p.mouse.move(target.x + 3, target.y + 2);
  r.hover = await hover;
  r.nsewdragWidth = Math.round(box.width);
  results.misc = r;
  await ctx.close();
}

await browser.close();
console.log(JSON.stringify(results, null, 2));

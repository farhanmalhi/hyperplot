/**
 * hyperplot: a Plotly.js-compatible API backed by a GPU engine that
 * renders in a Web Worker. `import Plotly from 'hyperplot'` is a drop-in
 * for `import Plotly from 'plotly.js-dist-min'`.
 */
import {
  Plots,
  addTraces,
  animate,
  deleteTraces,
  downloadImage,
  extendTraces,
  moveTraces,
  newPlot,
  prependTraces,
  purge,
  react,
  register,
  relayout,
  restyle,
  setPlotConfig,
  toImage,
  update,
  validate,
  version,
} from './api/plotly';
import { report, setPlotlyLoader } from './api/fallback';
import { checkFigure } from './api/capabilities';
import { engineOptions, prewarm, schedulePrewarm } from './engine/host';

/**
 * Page-wide settings. Call right after import:
 * - `workerUrl`: default worker URL for every chart (strict CSP `worker-src`);
 * - `prewarm: false`: don't start the worker when the browser is idle after import.
 */
export function configure(opts: { workerUrl?: string; prewarm?: boolean }) {
  if (opts.workerUrl !== undefined) engineOptions.workerUrl = opts.workerUrl;
  if (opts.prewarm !== undefined) engineOptions.prewarm = opts.prewarm;
}
export { prewarm };

// start the shared worker while the page is idle, so the first chart is fast
schedulePrewarm();

export {
  Plots,
  addTraces,
  animate,
  deleteTraces,
  downloadImage,
  extendTraces,
  moveTraces,
  newPlot,
  prependTraces,
  purge,
  react,
  register,
  relayout,
  restyle,
  setPlotConfig,
  toImage,
  update,
  validate,
  version,
};
export { setPlotlyLoader, report, checkFigure };
export type { PlotlyLike, PlotlyLoader, FallbackMode } from './api/fallback';
export type { GraphDiv } from './api/events';
export { m4, M4Job, GAP } from './engine/m4';

const Plotly = {
  Plots,
  addTraces,
  animate,
  deleteTraces,
  downloadImage,
  extendTraces,
  moveTraces,
  newPlot,
  prependTraces,
  purge,
  react,
  register,
  relayout,
  restyle,
  setPlotConfig,
  toImage,
  update,
  validate,
  version,
  /** Hyperplot extras (not part of Plotly's API) */
  Hyperplot: { report, setPlotlyLoader, checkFigure, configure, prewarm },
};

export default Plotly;

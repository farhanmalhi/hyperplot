/**
 * @hyperplot/core: a Plotly.js-compatible API backed by a GPU engine that
 * renders in a Web Worker. `import Plotly from '@hyperplot/core'` is a drop-in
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
  Hyperplot: { report, setPlotlyLoader, checkFigure },
};

export default Plotly;

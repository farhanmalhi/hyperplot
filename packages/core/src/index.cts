// CommonJS entry: `require('@hyperplot/core')` returns the Plotly-shaped object
// itself, like `require('plotly.js-dist-min')` does.
import Plotly from './index';
declare const module: { exports: unknown };
module.exports = Object.assign(Plotly, { default: Plotly });

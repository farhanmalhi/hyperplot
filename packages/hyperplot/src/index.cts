// CommonJS entry: `require('hyperplot')` returns the Plotly-shaped object itself,
// like `require('plotly.js-dist-min')` does, with the named exports attached.
import * as api from './index';
declare const module: { exports: unknown };
module.exports = Object.assign(api.default, api);

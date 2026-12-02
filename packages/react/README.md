# @hyperplot/react

Drop-in replacement for [react-plotly.js](https://github.com/plotly/react-plotly.js) 4.x, backed by [`@hyperplot/core`](https://www.npmjs.com/package/@hyperplot/core). Same props, lifecycle and figure callbacks.

```sh
npm install @hyperplot/react @hyperplot/core
```

```jsx
import Plot from '@hyperplot/react';

<Plot
  data={[{ type: 'scattergl', mode: 'markers', x, y }]}
  layout={{ width: 800, height: 400 }}
  onHover={(e) => setPoint(e.points[0])}
  onRelayout={(e) => setRange(e)}
/>;
```

Supported props: `data`, `layout`, `config`, `frames`, `revision`, `style`, `className`, `useResizeHandler`, `divId`, `debug`, `onInitialized`, `onUpdate`, `onPurge`, `onError`, and every `on<Event>` handler react-plotly.js accepts.

To bind a different Plotly-compatible object, use the factory, as with `react-plotly.js/factory`:

```js
import { createPlotlyComponent } from '@hyperplot/react/factory';
const Plot = createPlotlyComponent(Plotly);
```

For automatic per-chart fallback to real Plotly, alias `react-plotly.js` to `@hyperplot/compat/react` instead (see [`@hyperplot/compat`](https://www.npmjs.com/package/@hyperplot/compat)).

As with react-plotly.js, an inline `layout={{…}}` is a new object on every render, so zoom resets on re-render unless you set `layout.uirevision`.

## License

MIT. The component factory is ported from react-plotly.js (MIT); see `NOTICE`.

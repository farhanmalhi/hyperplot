/**
 * Drop-in for react-plotly.js 4.x: same props, lifecycle order and figure
 * callbacks. Ported from react-plotly.js 4.1.0 (src/factory.js, src/events.js),
 * Copyright (c) Plotly, Inc., MIT license.
 */
import React, { forwardRef, useCallback, useEffect, useRef } from 'react';

type Handler = (event: any) => void;

/** The subset of the Plotly API the component calls. */
export interface PlotlyApi {
  react(el: HTMLElement, figure: { data?: unknown[]; layout?: unknown; config?: unknown; frames?: unknown[] }): Promise<unknown>;
  purge(el: HTMLElement): unknown;
  Plots: { resize(el: HTMLElement): unknown };
}

interface PlotDiv extends HTMLDivElement {
  data: unknown[];
  layout: unknown;
  _transitionData?: { _frames: unknown[] };
  on(event: string, fn: Handler): void;
  removeListener(event: string, fn: Handler): void;
}

export interface Figure {
  data: unknown[];
  layout: unknown;
  frames: unknown[] | null;
}

export type FigureCallback = (figure: Figure, graphDiv: HTMLElement) => void;
export type EventCallback = (event: any) => void;

const events = [
  { name: 'AfterExport' },
  { name: 'AfterPlot' },
  { name: 'Animated', triggersUpdate: true },
  { name: 'Animating' },
  { name: 'AnimatingFrame' },
  { name: 'AnimationInterrupted' },
  { name: 'AutoSize' },
  { name: 'BeforeExport' },
  { name: 'BeforeHover' },
  { name: 'BeforePlot' },
  { name: 'ButtonClicked' },
  { name: 'Click' },
  { name: 'ClickAnnotation' },
  { name: 'Deselect' },
  { name: 'DoubleClick', triggersUpdate: true },
  { name: 'Framework' },
  { name: 'Hover' },
  { name: 'IcicleClick' },
  { name: 'LegendClick' },
  { name: 'LegendDoubleClick' },
  { name: 'LegendTitleClick' },
  { name: 'LegendTitleDoubleClick' },
  { name: 'Relayout', triggersUpdate: true },
  { name: 'Relayouting', triggersUpdate: true },
  { name: 'Restyle', triggersUpdate: true },
  { name: 'Redraw', triggersUpdate: true },
  { name: 'Selected' },
  { name: 'Selecting' },
  { name: 'SliderChange' },
  { name: 'SliderEnd' },
  { name: 'SliderStart' },
  { name: 'SunburstClick' },
  { name: 'Transitioned' },
  { name: 'Transitioning' },
  { name: 'TransitionInterrupted' },
  { name: 'TreemapClick' },
  { name: 'Unhover' },
  { name: 'WebGlContextLost' },
] as const;

type EventName = (typeof events)[number]['name'];
type EventProps = { [K in EventName as `on${K}`]?: EventCallback };

export interface PlotParams extends EventProps {
  data?: unknown[];
  layout?: unknown;
  config?: unknown;
  frames?: unknown[];
  revision?: number;
  onInitialized?: FigureCallback;
  onUpdate?: FigureCallback;
  onPurge?: FigureCallback;
  onError?: (err: Error) => void;
  debug?: boolean;
  style?: React.CSSProperties;
  className?: string;
  useResizeHandler?: boolean;
  divId?: string;
}

const getPlotlyEventName = (name: string) => 'plotly_' + name.toLowerCase();
const getPropName = (name: string) => 'on' + name;
const eventNames = events.map((e) => e.name);
const updateEvents = events.filter((e) => 'triggersUpdate' in e && e.triggersUpdate).map((e) => getPlotlyEventName(e.name));

const isBrowser = typeof window !== 'undefined';
const DEFAULT_DATA: unknown[] = Object.freeze([]) as unknown as unknown[];
const DEFAULT_STYLE: React.CSSProperties = Object.freeze({ position: 'relative', display: 'inline-block' });

export function createPlotlyComponent(Plotly: PlotlyApi) {
  return forwardRef<HTMLDivElement, PlotParams>(function PlotlyComponent(
    {
      data = DEFAULT_DATA,
      layout,
      config,
      frames,
      revision,
      onInitialized,
      onUpdate,
      onPurge,
      onError,
      debug = false,
      style = DEFAULT_STYLE,
      className,
      useResizeHandler = false,
      divId,
      ...eventProps
    },
    forwardedRef,
  ) {
    const elRef = useRef<PlotDiv | null>(null);
    const promiseRef = useRef<Promise<unknown>>(Promise.resolve());
    const handlersRef = useRef<Record<string, Handler>>({});
    const resizeHandlerRef = useRef<(() => void) | null>(null);
    const unmountingRef = useRef(false);
    const prevRef = useRef<{ data: unknown; layout: unknown; config: unknown; frames: unknown[] | undefined; revision: number | undefined } | null>(null);
    const onUpdateRef = useRef(onUpdate);
    onUpdateRef.current = onUpdate;
    const onPurgeRef = useRef(onPurge);
    onPurgeRef.current = onPurge;

    const handleUpdate = useRef(() => {
      const cb = onUpdateRef.current;
      const el = elRef.current;
      if (typeof cb !== 'function' || !el) return;
      cb({ data: el.data, layout: el.layout, frames: el._transitionData ? el._transitionData._frames : null }, el);
    }).current;

    const setRef = useCallback(
      (el: HTMLDivElement | null) => {
        elRef.current = el as PlotDiv | null;
        if (typeof forwardedRef === 'function') forwardedRef(el);
        else if (forwardedRef) forwardedRef.current = el;
        if (debug && isBrowser && el) (window as unknown as { gd: HTMLElement }).gd = el;
      },
      [forwardedRef, debug],
    );

    useEffect(() => {
      unmountingRef.current = false;
      if (prevRef.current === null) {
        prevRef.current = { data, layout, config, frames, revision };
        runPlotlyReact(true, onInitialized, true);
        return;
      }
      const prev = prevRef.current;
      const numPrev = prev.frames && prev.frames.length ? prev.frames.length : 0;
      const numNext = frames && frames.length ? frames.length : 0;
      const figureChanged = !(prev.layout === layout && prev.data === data && prev.config === config && numPrev === numNext);
      const revisionWasDefined = prev.revision !== undefined;
      const revisionChanged = prev.revision !== revision;
      prevRef.current = { data, layout, config, frames, revision };
      if (!figureChanged && (!revisionWasDefined || !revisionChanged)) return;
      runPlotlyReact(false, onUpdate, false);
    });

    useEffect(() => {
      const el = elRef.current;
      return () => {
        unmountingRef.current = true;
        if (el) {
          if (typeof onPurgeRef.current === 'function') {
            onPurgeRef.current({ data: el.data, layout: el.layout, frames: el._transitionData ? el._transitionData._frames : null }, el);
          }
          if (el.removeListener) updateEvents.forEach((evt) => el.removeListener(evt, handleUpdate));
          Plotly.purge(el);
        }
        if (resizeHandlerRef.current && isBrowser) {
          window.removeEventListener('resize', resizeHandlerRef.current);
          resizeHandlerRef.current = null;
        }
        prevRef.current = null;
        promiseRef.current = Promise.resolve();
        handlersRef.current = {};
      };
    }, []);

    function runPlotlyReact(shouldInvokeResize: boolean, figureCallback: FigureCallback | undefined, shouldAttachUpdateEvents: boolean) {
      promiseRef.current = promiseRef.current
        .then(() => {
          if (unmountingRef.current) return undefined;
          if (!elRef.current) throw new Error('Missing element reference');
          return Plotly.react(elRef.current, { data, layout, config, frames });
        })
        .then(() => {
          if (unmountingRef.current) return;
          syncWindowResize(shouldInvokeResize);
          syncEventHandlers();
          invokeFigureCallback(figureCallback);
          if (shouldAttachUpdateEvents) attachUpdateEvents();
        })
        .catch((err: Error) => {
          if (typeof onError === 'function') onError(err);
        });
    }

    function invokeFigureCallback(callback: FigureCallback | undefined) {
      const el = elRef.current;
      if (typeof callback !== 'function' || !el) return;
      callback({ data: el.data, layout: el.layout, frames: el._transitionData ? el._transitionData._frames : null }, el);
    }

    function attachUpdateEvents() {
      const el = elRef.current;
      if (!el || !el.removeListener) return;
      updateEvents.forEach((evt) => el.on(evt, handleUpdate));
    }

    function syncWindowResize(invoke: boolean) {
      if (!isBrowser) return;
      if (useResizeHandler && !resizeHandlerRef.current) {
        resizeHandlerRef.current = () => Plotly.Plots.resize(elRef.current!);
        window.addEventListener('resize', resizeHandlerRef.current);
        if (invoke) resizeHandlerRef.current();
      } else if (!useResizeHandler && resizeHandlerRef.current) {
        window.removeEventListener('resize', resizeHandlerRef.current);
        resizeHandlerRef.current = null;
      }
    }

    function syncEventHandlers() {
      const props = eventProps as Record<string, Handler | undefined>;
      eventNames.forEach((eventName) => {
        const prop = props[getPropName(eventName)];
        const handler = handlersRef.current[eventName];
        const hasHandler = Boolean(handler);
        if (prop && !hasHandler) addEventHandler(eventName, prop);
        else if (!prop && hasHandler) removeEventHandler(eventName);
        else if (prop && hasHandler && prop !== handler) {
          removeEventHandler(eventName);
          addEventHandler(eventName, prop);
        }
      });
    }

    function addEventHandler(eventName: string, prop: Handler) {
      handlersRef.current[eventName] = prop;
      elRef.current!.on(getPlotlyEventName(eventName), prop);
    }

    function removeEventHandler(eventName: string) {
      elRef.current!.removeListener(getPlotlyEventName(eventName), handlersRef.current[eventName]);
      delete handlersRef.current[eventName];
    }

    return React.createElement('div', { id: divId, style, ref: setRef, className });
  });
}

export default createPlotlyComponent;

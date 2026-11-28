/* SPDX-License-Identifier: GPL-3.0-or-later */
import variant from '@jitl/quickjs-singlefile-browser-release-sync';
import {
  newQuickJSWASMModuleFromVariant,
  type QuickJSContext,
  type QuickJSRuntime,
} from 'quickjs-emscripten-core';

type Turn = { type: 'start'; script: string } | { type: 'event'; event: unknown };
type Rendering = { html: string; css?: string };
const scope = self as unknown as {
  onmessage: (event: MessageEvent<Turn>) => void;
  postMessage: (result: { ok: boolean; rendering?: Rendering }) => void;
};
let vm: QuickJSContext | undefined;
let runtime: QuickJSRuntime | undefined;
let deadline = 0;
let rendering: Rendering | undefined;
let renderCalls = 0;
let exceeded = false;

async function initialize() {
  const module = await newQuickJSWASMModuleFromVariant(variant);
  runtime = module.newRuntime();
  runtime.setMemoryLimit(8 * 1024 * 1024);
  runtime.setMaxStackSize(256 * 1024);
  runtime.setInterruptHandler(() => performance.now() > deadline);
  vm = runtime.newContext();
  const context = vm;
  const render = vm.newFunction('render', (markup, style) => {
    if (++renderCalls > 4 || !markup || context.typeof(markup) !== 'string') {
      exceeded = true;
      return;
    }
    const html = context.getString(markup);
    const css = style && context.typeof(style) === 'string' ? context.getString(style) : undefined;
    if (html.length > 16 * 1024 || (css?.length ?? 0) > 12 * 1024) {
      exceeded = true;
      return;
    }
    rendering = { html, css };
  });
  vm.setProp(vm.global, 'render', render);
  render.dispose();
}

scope.onmessage = async ({ data }) => {
  try {
    if (data.type === 'start' && !vm) await initialize();
    if (!vm || !runtime) throw Error('Widget has no runtime');
    rendering = undefined;
    renderCalls = 0;
    exceeded = false;
    deadline = performance.now() + 45;
    const code =
      data.type === 'start'
        ? data.script
        : 'if (typeof onEvent === "function") onEvent(' + JSON.stringify(data.event) + ')';
    const evaluated = vm.evalCode(code, 'widget.js', { type: 'global' });
    if (evaluated.error) {
      evaluated.error.dispose();
      throw Error('Widget execution failed');
    }
    evaluated.value.dispose();
    const jobs = runtime.executePendingJobs(24);
    if (jobs.error) {
      jobs.error.dispose();
      throw Error('Widget jobs failed');
    }
    if (exceeded || runtime.hasPendingJob()) throw Error('Widget budget exceeded');
    scope.postMessage({ ok: true, rendering });
  } catch {
    // The parent terminates the worker after a failed turn. No VM values escape.
    scope.postMessage({ ok: false });
  }
};

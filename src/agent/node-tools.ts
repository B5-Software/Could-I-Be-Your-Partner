/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

type Bind = (channel: string, handler: (...args: any[]) => unknown) => void;

interface RegisterNodeToolsOptions {
  bind: Bind;
  getSettings: () => unknown;
}

interface HtmlNode {
  name?: string;
  attribs?: { class?: string; href?: string; [key: string]: string | undefined };
  children?: HtmlNode[];
}

interface WebResearchService {
  search(options: unknown): unknown;
  read(options: unknown): unknown;
}

type MathTools = Record<string, (...args: unknown[]) => unknown>;

function registerNodeTools({ bind, getSettings }: RegisterNodeToolsOptions): Set<string> {
  let web: WebResearchService | null = null;
  const getWeb = (): WebResearchService => {
    if (web) return web;
    const { WebResearch, requestText, normalizeResults } = require('../main/services/web-research');
    const service = new WebResearch({
      getSettings,
      bingSearch: async (query: string) => {
        const { parseDocument, DomUtils } = require('htmlparser2');
        const { text } = await requestText(
          'https://www.bing.com/search?q=' + encodeURIComponent(query),
          { maxBytes: 2 * 1024 * 1024 },
        );
        const dom = parseDocument(text);
        const rows = DomUtils.findAll(
          (n: HtmlNode) => n.name === 'li' && /(?:^|\s)b_algo(?:\s|$)/.test(n.attribs?.class || ''),
          dom.children,
        ).map((node: HtmlNode) => {
          const h2 = DomUtils.findOne((n: HtmlNode) => n.name === 'h2', node.children),
            a = h2 && DomUtils.findOne((n: HtmlNode) => n.name === 'a', h2.children),
            p = DomUtils.findOne((n: HtmlNode) => n.name === 'p', node.children);
          return {
            title: a ? DomUtils.textContent(a) : '',
            url: a?.attribs?.href || '',
            snippet: p ? DomUtils.textContent(p) : '',
          };
        });
        const results = normalizeResults(rows, 'bing');
        if (!results.length) throw new Error('Bing returned no results; use another engine');
        return results;
      },
    });
    web = service as WebResearchService;
    return service;
  };
  for (const [channel, action] of [
    ['web:search', 'search'],
    ['web:fetch', 'read'],
  ] as const)
    bind(channel, async (options: unknown) => {
      try {
        return await getWeb()[action](options);
      } catch (error) {
        return { ok: false, error: (error as Error).message };
      }
    });
  let math: MathTools | null = null;
  const getMath = (): MathTools => (math ||= require('../main/math-tools') as MathTools);
  for (const [action, handler] of Object.entries({
    evaluate: 'evaluateCalcExpression',
    factorInteger: 'factorInteger',
    gcdLcm: 'calcGcdLcm',
    baseConvert: 'convertBase',
    factorial: 'calcFactorial',
    complexMath: 'complexMath',
    matrixMath: 'matrixMath',
    vectorMath: 'vectorMath',
    solveInequality: 'solveInequality',
    solveLinearSystem: 'solveLinearSystem',
    solvePolynomial: 'solvePolynomial',
    distributionCalc: 'distributionCalc',
    combinatorics: 'combinatorics',
    fractionBaseConvert: 'fractionBaseConvert',
  })) {
    bind('calc:' + action, (...args: unknown[]) => {
      try {
        return { ok: true, ...(getMath()[handler](...args) as Record<string, unknown>) };
      } catch (error) {
        return { ok: false, error: (error as Error).message };
      }
    });
  }
  let casHandlers: Map<string, (...args: unknown[]) => unknown> | null = null;
  const getCasHandlers = (): Map<string, (...args: unknown[]) => unknown> => {
    if (casHandlers) return casHandlers;
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    casHandlers = handlers;
    const registerCasIpc = require('../main/ipc/cas');
    registerCasIpc({
      ipcMain: {
        handle: (channel: string, fn: (...args: unknown[]) => unknown) => handlers.set(channel, fn),
      },
      fs: require('node:fs'),
      path: require('node:path'),
    });
    return handlers;
  };
  for (const channel of [
    'cas:eval',
    'cas:plot',
    'cas:slider',
    'cas:scene',
    'cas:save',
    'cas:load',
    'cas:export',
    'cas:guide',
  ]) {
    bind(channel, (...args: unknown[]) => getCasHandlers().get(channel)!(null, ...args));
  }
  return new Set([
    'renameWorkspace',
    'casEval',
    'casSolve',
    'casCalculus',
    'casMatrix',
    'casPlot',
    'casScene',
    'casExport',
    'leanCheck',
    'leanProject',
    'leanEnv',
    'webSearch',
    'webFetch',
    'calculator',
    'factorInteger',
    'gcdLcm',
    'baseConvert',
    'factorial',
    'complexMath',
    'matrixMath',
    'vectorMath',
    'solveInequality',
    'solveLinearSystem',
    'solvePolynomial',
    'distributionCalc',
    'combinatorics',
    'fractionBaseConvert',
    'getSystemInfo',
  ]);
}

export = { registerNodeTools };

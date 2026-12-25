/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
function registerNodeTools({ bind, getSettings }) {
  let web = null;
  const getWeb = () => {
    if (web) return web;
    const { WebResearch, requestText, normalizeResults } = require('../main/services/web-research');
    web = new WebResearch({
      getSettings,
      bingSearch: async (query) => {
        const { parseDocument, DomUtils } = require('htmlparser2');
        const { text } = await requestText(
          'https://www.bing.com/search?q=' + encodeURIComponent(query),
          { maxBytes: 2 * 1024 * 1024 },
        );
        const dom = parseDocument(text);
        const rows = DomUtils.findAll(
          (n) => n.name === 'li' && /(?:^|\s)b_algo(?:\s|$)/.test(n.attribs?.class || ''),
          dom.children,
        ).map((node) => {
          const h2 = DomUtils.findOne((n) => n.name === 'h2', node.children),
            a = h2 && DomUtils.findOne((n) => n.name === 'a', h2.children),
            p = DomUtils.findOne((n) => n.name === 'p', node.children);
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
    return web;
  };
  for (const [channel, action] of [
    ['web:search', 'search'],
    ['web:fetch', 'read'],
  ])
    bind(channel, async (options) => {
      try {
        return await getWeb()[action](options);
      } catch (error) {
        return { ok: false, error: error.message };
      }
    });
  let math = null;
  const getMath = () => (math ||= require('../main/math-tools'));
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
    bind('calc:' + action, (...args) => {
      try {
        return { ok: true, ...getMath()[handler](...args) };
      } catch (error) {
        return { ok: false, error: error.message };
      }
    });
  }
  let casHandlers = null;
  const getCasHandlers = () => {
    if (casHandlers) return casHandlers;
    casHandlers = new Map();
    const registerCasIpc = require('../main/ipc/cas');
    registerCasIpc({
      ipcMain: { handle: (channel, fn) => casHandlers.set(channel, fn) },
      fs: require('node:fs'),
      path: require('node:path'),
    });
    return casHandlers;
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
    bind(channel, (...args) => getCasHandlers().get(channel)(null, ...args));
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
module.exports = { registerNodeTools };

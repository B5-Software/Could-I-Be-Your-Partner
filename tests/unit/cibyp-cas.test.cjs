/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { CasSession } = require('../../src/shared/cas');

test('CIBYP-CAS exact arithmetic, algebra, expansion, factoring, and trig identities', () => {
  const cas = new CasSession();
  assert.equal(cas.evaluate('1/3 + 1/6').exact, '1/2');
  assert.equal(cas.evaluate('sqrt(12)').exact, '2*sqrt(3)');
  assert.equal(cas.evaluate('sin(pi/6) + cos(pi/3)').exact, '1');
  assert.equal(cas.evaluate('simplify(sin(x)^2 + cos(x)^2 + 5)').exact, '6');
  assert.equal(cas.evaluate('expand((x + 1)^3)').exact, 'x^3 + 3*x^2 + 3*x + 1');
  const factored = cas.evaluate('factor(x^3 - 6*x^2 + 11*x - 6)');
  assert.equal(factored.ok, true);
  assert.equal(cas.evaluate(`expand(${factored.exact})`).exact, 'x^3 - 6*x^2 + 11*x - 6');
  assert.equal(cas.evaluate('together(1/x + 1/(x+1))').ok, true);
});

test('CIBYP-CAS symbolic calculus: differentiation, integration, series, limits, and RK4 ODE', () => {
  const cas = new CasSession();
  assert.equal(cas.evaluate('diff(x^3 + 2*x, x)').exact, '3*x^2 + 2');
  assert.equal(cas.evaluate('diff(sin(x^2), x)').ok, true);
  const intPoly = cas.evaluate('integrate(3*x^2 + 2*x, x)');
  assert.equal(intPoly.ok, true);
  assert.equal(
    cas.evaluate('diff(' + intPoly.exact.replace(/\s*\+\s*C$/, '') + ', x)').exact,
    '3*x^2 + 2*x',
  );
  // Integration by parts: integral of x*e^x = x*e^x - e^x
  const ibp = cas.evaluate('integrate(x * exp(x), x)');
  assert.equal(ibp.ok, true, ibp.error);
  const defInt = cas.evaluate('integrate(x^2, x, 0, 3)');
  assert.equal(defInt.exact, '9');
  // Numerical quadrature fallback for non-elementary integral exp(-x^2)
  const gauss = cas.evaluate('integrate(exp(-x^2), x, 0, 1)');
  assert.equal(gauss.ok, true);
  assert.ok(Math.abs(gauss.numeric - 0.7468241328) < 1e-6);
  // L'Hopital limit: lim_{x->0} sin(x)/x = 1
  const lim = cas.evaluate('limit(sin(x)/x, x, 0)');
  assert.equal(lim.exact, '1');
  // Taylor series of cos(x) around 0 up to order 4
  const ser = cas.evaluate('series(cos(x), x, 0, 4)');
  assert.equal(ser.ok, true);
  assert.ok(Math.abs(cas.evaluate(`subs(${ser.exact}, x = 0.1)`).numeric - Math.cos(0.1)) < 1e-6);
  // RK4 ODE: dy/dx = y, y(0) = 1 => y(1) ≈ e
  const ode = cas.evaluate('odesolve(y, x, y, 0, 1, 1, 200)');
  assert.equal(ode.ok, true);
  assert.ok(Math.abs(ode.numeric - Math.E) < 1e-5);
});

test('CIBYP-CAS equation solver, linear systems, matrix algebra, number theory, and statistics', () => {
  const cas = new CasSession();
  const qSol = cas.evaluate('solve(x^2 - 5*x + 6 = 0, x)');
  assert.equal(qSol.ok, true);
  assert.deepEqual(
    [...qSol.numeric].sort((a, b) => a - b),
    [2, 3],
  );

  const sys = cas.evaluate('solve([2*x + y = 5, x - y = 1], [x, y])');
  assert.equal(sys.ok, true);
  assert.equal(sys.numeric.x, 2);
  assert.equal(sys.numeric.y, 1);

  assert.equal(cas.evaluate('det([[1, 2], [3, 4]])').exact, '-2');
  assert.equal(cas.evaluate('inv([[1, 2], [3, 4]])').exact, '[[-2, 1], [3/2, -1/2]]');
  assert.equal(cas.evaluate('rank([[1, 2], [2, 4]])').exact, '1');
  const eigs = cas.evaluate('eigenvalues([[4, 1], [2, 3]])');
  assert.equal(eigs.ok, true);
  assert.ok(eigs.exact.includes('2') && eigs.exact.includes('5'));

  assert.equal(cas.evaluate('isprime(1000000007)').exact, 'true');
  assert.equal(cas.evaluate('factorint(360)').exact, '2^3 * 3^2 * 5');
  assert.equal(cas.evaluate('gcd(48, 18)').exact, '6');
  assert.equal(cas.evaluate('binomial(10, 3)').exact, '120');
  assert.equal(cas.evaluate('mean([2, 4, 6, 8])').exact, '5');

  // Stateful definitions & function calls + scene serialization
  assert.equal(cas.evaluate('f(x) := x^2 + 1').ok, true);
  assert.equal(cas.evaluate('f(5)').exact, '26');
  cas.addObject({ id: 'p1', kind: 'function2d', expr: 'sin(x)' });
  cas.setSlider({ name: 'a', value: 2, min: -5, max: 5, step: 0.5 });
  const snap = cas.snapshot();
  const cas2 = new CasSession();
  cas2.loadSnapshot(snap);
  assert.equal(cas2.evaluate('f(3)').exact, '10');
  assert.equal(cas2.objects.length, 1);
  assert.equal(cas2.sliders.length, 1);
});

test('CIBYP-CAS honors operation option, keeps numeric null for unbound symbols, and returns JSON-safe results without BigInt', () => {
  const cas = new CasSession();

  // Unbound symbolic expressions must NOT evaluate x as 0 via Complex(NaN || 0)
  const sym1 = cas.evaluate('(x+1)^2');
  assert.equal(sym1.ok, true);
  assert.equal(sym1.numeric, null);
  assert.doesNotThrow(() => JSON.stringify(sym1));

  const sym2 = cas.evaluate('x^3 - 6x^2 + 11x - 6');
  assert.equal(sym2.ok, true);
  assert.equal(sym2.numeric, null);
  assert.doesNotThrow(() => JSON.stringify(sym2));

  // Explicit operation option works directly (e.g. from cibypCas action=eval, operation=expand/factor)
  const expRes = cas.evaluate('(x+1)^2', { operation: 'expand' });
  assert.equal(expRes.ok, true);
  assert.equal(expRes.exact, 'x^2 + 2*x + 1');
  assert.equal(expRes.numeric, null);
  assert.doesNotThrow(() => JSON.stringify(expRes));

  const facRes = cas.evaluate('x^3 - 6x^2 + 11x - 6', { operation: 'factor' });
  assert.equal(facRes.ok, true);
  assert.equal(facRes.exact, '(x - 1)*(x - 2)*(x - 3)');
  assert.equal(facRes.numeric, null);
  assert.doesNotThrow(() => JSON.stringify(facRes));

  // Solve & linear system & huge factorial must serialize cleanly with standard JSON.stringify (no BigInt crash!)
  const solveRes = cas.evaluate('solve(x^2 - 5*x + 6 = 0, x)');
  assert.equal(solveRes.ok, true);
  assert.doesNotThrow(() => JSON.stringify(solveRes));
  assert.deepEqual(
    [...solveRes.numeric].sort((a, b) => a - b),
    [2, 3],
  );
  assert.deepEqual(solveRes.data.solutions, ['2', '3']);

  const sysRes = cas.evaluate('solve([2*x + y = 5, x - y = 1], [x, y])');
  assert.equal(sysRes.ok, true);
  assert.doesNotThrow(() => JSON.stringify(sysRes));
  assert.deepEqual(sysRes.data.solution, { x: '2', y: '1' });

  const bigFact = cas.evaluate('factorial(30)');
  assert.equal(bigFact.ok, true);
  assert.doesNotThrow(() => JSON.stringify(bigFact));
});

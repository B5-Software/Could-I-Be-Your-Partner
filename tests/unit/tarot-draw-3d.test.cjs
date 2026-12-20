/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const esbuild = require('esbuild');

async function loadTarot3DModule() {
  const entry = path.resolve(__dirname, '../../src/renderer/core/tarot-draw-3d.ts');
  const built = await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    target: 'node24',
  });
  const mod = { exports: {} };
  const fn = new Function('require', 'module', 'exports', built.outputFiles[0].text);
  fn(require, mod, mod.exports);
  return mod.exports;
}

test('shouldRunLocalTarot3D enables 3D effect strictly in local desktop runtime', async () => {
  const { shouldRunLocalTarot3D } = await loadTarot3DModule();

  const localBase = {
    protocol: 'file:',
    remoteConnected: false,
    noTarotBuild: false,
    tarotVisible: true,
    motionAllowed: true,
    hidden: false,
  };

  assert.equal(shouldRunLocalTarot3D(localBase), true);
  assert.equal(shouldRunLocalTarot3D({ ...localBase, protocol: 'http:' }), false);
  assert.equal(shouldRunLocalTarot3D({ ...localBase, protocol: 'https:' }), false);
  assert.equal(shouldRunLocalTarot3D({ ...localBase, remoteConnected: true }), false);
  assert.equal(shouldRunLocalTarot3D({ ...localBase, noTarotBuild: true }), false);
  assert.equal(shouldRunLocalTarot3D({ ...localBase, tarotVisible: false }), false);
  assert.equal(shouldRunLocalTarot3D({ ...localBase, motionAllowed: false }), false);
  assert.equal(shouldRunLocalTarot3D({ ...localBase, hidden: true }), false);
});

test('normalizeTarotDraw normalizes single fate card and multi-card spread payloads safely', async () => {
  const { normalizeTarotDraw, resolveTarotArtworkSrc } = await loadTarot3DModule();

  const single = normalizeTarotDraw({
    id: 7,
    name: '战车',
    nameEn: 'The Chariot',
    isReversed: true,
    meaningOfUpright: '胜利',
    meaningOfReversed: '失控',
    entropySource: 'TRNG',
    icon: 'fa-horse',
  });
  assert.ok(single);
  assert.equal(single.cards.length, 1);
  assert.equal(single.cards[0].id, 7);
  assert.equal(single.cards[0].isReversed, true);
  assert.equal(single.cards[0].meaning, '失控');
  assert.equal(single.cards[0].artworkSrc, '../assets/tarot/07.webp');
  assert.equal(single.entropySource, 'TRNG');

  const spread = normalizeTarotDraw({
    spread: {
      id: 'three-card',
      name: '三牌牌阵',
      nameEn: 'Three Card Spread',
      description: '过去、现在、未来',
      cardCount: 3,
    },
    cards: [
      {
        id: 0,
        name: '愚者',
        nameEn: 'The Fool',
        isReversed: false,
        meaningOfUpright: '新的开始',
        icon: 'bad icon"><script>',
        position: { name: '过去', nameEn: 'Past', description: '过往因素' },
      },
      {
        cardIndex: 77,
        name: '星币国王',
        nameEn: 'King of Pentacles',
        orientation: 'reversed',
        meaningOfReversed: '固执',
        position: { name: '未来', nameEn: 'Future' },
      },
    ],
  });
  assert.ok(spread);
  assert.equal(spread.title, '三牌牌阵');
  assert.equal(spread.cards.length, 2);
  assert.equal(spread.cards[0].icon, 'fa-star');
  assert.equal(spread.cards[0].artworkSrc, '../assets/tarot/00.webp');
  assert.equal(spread.cards[1].isReversed, true);
  assert.equal(spread.cards[1].artworkSrc, '../assets/tarot/77.webp');
  assert.equal(resolveTarotArtworkSrc({ id: 99 }), '');
  assert.equal(resolveTarotArtworkSrc({ id: -1 }), '');
  assert.equal(normalizeTarotDraw(null), null);
});

test('buildCardBackSvg generates unique gradient IDs for each card instance', async () => {
  const { buildCardBackSvg } = await loadTarot3DModule();
  const svgA = buildCardBackSvg();
  const svgB = buildCardBackSvg();
  const idA = svgA.match(/id="(t3d-bg-\d+)"/)?.[1];
  const idB = svgB.match(/id="(t3d-bg-\d+)"/)?.[1];
  assert.ok(idA);
  assert.ok(idB);
  assert.notEqual(idA, idB);
  assert.ok(svgA.includes(`fill="url(#${idA})"`));
  assert.ok(svgB.includes(`fill="url(#${idB})"`));
});

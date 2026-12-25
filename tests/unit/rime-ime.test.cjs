/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { ImeEngine } = require('../../src/renderer/js/oskey/ime-engine.js');
const OskIme = require('../../src/renderer/js/oskey/oskey-ime.js');

// Build a compact offline fixture dictionary AND optionally test the full rime-ice dict if present
function createCompactDict() {
  return {
    v: 1,
    syll: [
      'a',
      'an',
      'bian',
      'cheng',
      'chi',
      'de',
      'fan',
      'fang',
      'gan',
      'ge',
      'gong',
      'guo',
      'hao',
      'hen',
      'ji',
      'jin',
      'ju',
      'kai',
      'fa',
      'ni',
      'qi',
      'qu',
      'ren',
      'shi',
      'tian',
      'wen',
      'wo',
      'wu',
      'xi',
      'xian',
      'xiang',
      'yi',
      'yuan',
      'zhe',
      'zhen',
      'zhi',
      'zhong',
      'zi',
      'zong',
      'chang',
      'neng',
    ].sort(),
    chars: {
      a: [['啊', 1000000]],
      an: [
        ['按', 3800000],
        ['安', 980000],
      ],
      bian: [
        ['变', 3000000],
        ['编', 1500000],
      ],
      chang: [['长', 5000000]],
      cheng: [
        ['成', 6000000],
        ['程', 2200000],
      ],
      chi: [
        ['吃', 1445563],
        ['持', 641315],
      ],
      de: [['的', 40000000]],
      fa: [['发', 5000000]],
      fan: [
        ['翻', 1391454],
        ['反', 1250683],
        ['饭', 592046],
      ],
      fang: [
        ['放', 7730745],
        ['方', 4200000],
      ],
      gan: [['感', 3000000]],
      ge: [['个', 20000000]],
      gong: [
        ['公', 4500000],
        ['工', 4000000],
      ],
      guo: [
        ['过', 7307184],
        ['国', 3063867],
      ],
      hao: [['好', 7259684]],
      hen: [['很', 8000000]],
      jin: [
        ['今', 3000000],
        ['金', 2000000],
      ],
      ju: [['句', 1500000]],
      kai: [['开', 5000000]],
      neng: [['能', 6000000]],
      ni: [
        ['你', 14221920],
        ['拟', 300000],
      ],
      qi: [['气', 3000000]],
      qu: [['去', 9000000]],
      ren: [['人', 15000000]],
      shi: [
        ['是', 31422712],
        ['试', 2000000],
      ],
      tian: [['天', 8000000]],
      wen: [['文', 5000000]],
      wo: [['我', 29569261]],
      wu: [
        ['无', 4177289],
        ['午', 1000000],
      ],
      xi: [
        ['西', 1778761],
        ['洗', 2290306],
      ],
      xian: [
        ['先', 1662684],
        ['现', 1161139],
      ],
      xiang: [
        ['想', 6140550],
        ['向', 2570964],
      ],
      yi: [['一', 35278860]],
      yuan: [
        ['园', 1500000],
        ['元', 1400000],
      ],
      zhe: [['这', 20000000]],
      zhen: [['真', 5000000]],
      zhi: [
        ['智', 2000000],
        ['之', 8000000],
      ],
      zhong: [
        ['中', 7680869],
        ['种', 2653924],
      ],
      zi: [['子', 5000000]],
      zong: [['总', 3000000]],
    },
    words: {
      biancheng: [
        ['变成', 500403],
        ['编程', 326945],
      ],
      chiwufan: [['吃午饭', 13775]],
      fangan: [
        ['方案', 500755],
        ['反感', 76460],
      ],
      gongyuan: [
        ['公园', 488385],
        ['公元', 213810],
      ],
      jintian: [
        ['今天', 501272],
        ['金田', 3],
      ],
      juzi: [['句子', 220000]],
      kaifa: [['开发', 501339]],
      nihao: [
        ['你好', 332885],
        ['拟好', 3685],
      ],
      rengongzhineng: [['人工智能', 31450]],
      shiyishi: [['试一试', 42535]],
      tianqi: [['天气', 492855]],
      woxiang: [
        ['我想', 500589],
        ['我向', 56225],
      ],
      wufan: [['午饭', 42335]],
      xian: [
        ['西安', 55003],
        ['西岸', 33570],
      ],
      yige: [['一个', 500000]],
      zhenhao: [['真好', 98920]],
      zheshi: [['这是', 500000]],
      zhongguo: [['中国', 505879]],
      zhongguoren: [['中国人', 180000]],
      zhongwen: [['中文', 420000]],
    },
    codes: [
      'biancheng',
      'chiwufan',
      'fangan',
      'gongyuan',
      'jintian',
      'juzi',
      'kaifa',
      'nihao',
      'rengongzhineng',
      'shiyishi',
      'tianqi',
      'woxiang',
      'wufan',
      'xian',
      'yige',
      'zhenhao',
      'zheshi',
      'zhongguo',
      'zhongguoren',
      'zhongwen',
    ],
    abbr: {
      nh: [['你好', 332885]],
      zgr: [['中国人', 180000]],
      jttq: [['今天天气', 200000]],
    },
  };
}

test('RIME engine boots native WebAssembly Viterbi kernel and composes arbitrary-length sentences', () => {
  const eng = new ImeEngine();
  eng.initZh(createCompactDict());
  assert.equal(eng.isWasmActive(), true, 'Embedded WebAssembly Viterbi kernel must be active');

  // 5-syllable sentence
  const s1 = eng.getCandidates('woxiangchiwufan', { limit: 10 });
  assert.equal(s1[0].word, '我想吃午饭');
  assert.equal(s1[0].preedit, "wo'xiang'chi'wu'fan");

  // 11-syllable (37-char) sentence — far beyond old 6-char cap!
  const s2 = eng.getCandidates('jintiantianqizhenhaowoxiangqugongyuan', { limit: 10 });
  assert.equal(s2[0].word, '今天天气真好我想去公园');
  assert.equal(s2[0].consumed, 37);

  // 10-syllable sentence
  const s3 = eng.getCandidates('zheshiyigehenchangdezhongwenjuzi', { limit: 10 });
  assert.equal(s3[0].word, '这是一个很长的中文句子');
});

test('RIME engine handles apostrophe syllable barriers, fuzzy pinyin, abbreviations, and Shuangpin', () => {
  const eng = new ImeEngine();
  eng.initZh(createCompactDict());

  // Explicit apostrophe barrier: xi'an -> 西安 (never 先), fang'an -> 方案 (never 反感)
  const xianSplit = eng.getCandidates("xi'an", { limit: 10 });
  assert.equal(xianSplit[0].word, '西安');
  assert.ok(!xianSplit.some((c) => c.word === '先'));

  const fanganSplit = eng.getCandidates("fang'an", { limit: 10 });
  assert.equal(fanganSplit[0].word, '方案');
  assert.ok(!fanganSplit.some((c) => c.word === '反感'));

  // Fuzzy pinyin (z <-> zh): zongguo -> 中国
  const fuzzy = eng.getCandidates('zongguo', { limit: 6 });
  assert.equal(fuzzy[0].word, '中国');

  // Abbreviations: zgr -> 中国人, jttq -> 今天天气
  assert.equal(eng.getCandidates('zgr', { limit: 5 })[0].word, '中国人');
  assert.equal(eng.getCandidates('jttq', { limit: 5 })[0].word, '今天天气');

  // Shuangpin (Xiaohe): nihc -> 你好, woxl -> 我想, vsgo -> 中国
  eng.configure({ schema: 'xiaohe' });
  assert.equal(eng.getCandidates('nihc', { limit: 5 })[0].word, '你好');
  assert.equal(eng.getCandidates('woxl', { limit: 5 })[0].word, '我想');
  assert.equal(eng.getCandidates('vsgo', { limit: 5 })[0].word, '中国');
});

test('OskIme supports RIME incremental partial selection, Backspace un-confirm, UserDB learning, pagination, and smart punctuation', () => {
  const eng = new ImeEngine();
  eng.initZh(createCompactDict());
  eng.clearUserDict();
  globalThis.ImeEngineInstance = eng;

  const ime = new OskIme();
  ime.setMaxCandidates(4);
  for (const ch of 'woxiangchiwufan') ime.typeLetter(ch);

  // Verify pagination works
  assert.ok(ime.getState().totalPages >= 2);
  assert.equal(ime.nextPage(), true);
  assert.equal(ime.getState().page, 1);
  assert.equal(ime.prevPage(), true);
  assert.equal(ime.getState().page, 0);

  // Find partial candidate "我想" (does not consume whole 15 chars)
  const all = ime.allCandidates;
  const partialIdx = all.findIndex((c) => c.word === '我想' && c.consumedRaw < 15);
  assert.ok(partialIdx >= 0, 'Expected partial candidate 我想');
  // Navigate to the page holding partialIdx and select it
  ime.page = Math.floor(partialIdx / ime.maxCandidates);
  ime._slicePage();
  const localIdx = partialIdx % ime.maxCandidates;
  const partialCommit = ime.commitSelected(localIdx);
  assert.equal(partialCommit, null, 'Partial selection must keep remaining buffer active');
  assert.equal(ime.getState().confirmedText, '我想');
  assert.equal(ime.getState().rawBuffer, 'chiwufan');
  assert.equal(ime.candidates[0].word, '吃午饭');

  // RIME Backspace right after partial confirm un-confirms the segment cleanly!
  ime.backspace();
  assert.equal(ime.getState().confirmedText, '');
  assert.equal(ime.getState().rawBuffer, 'woxiangchiwufan');

  // Re-select partial + finish sentence -> commits complete text and learns into UserDB
  ime.page = Math.floor(partialIdx / ime.maxCandidates);
  ime._slicePage();
  assert.equal(ime.commitSelected(localIdx), null);
  const finalCommit = ime.commitSelected(0);
  assert.equal(finalCommit, '我想吃午饭');
  assert.equal(ime.hasComposition(), false);

  // UserDB boost: choosing 拟好 for nihao repeatedly promotes it to #1, forgetting restores 你好
  eng.recordCommit('nihao', '拟好');
  eng.recordCommit('nihao', '拟好');
  assert.equal(eng.getCandidates('nihao', { limit: 5 })[0].word, '拟好');
  assert.equal(eng.getCandidates('nihao', { limit: 5 })[0].isUser, true);
  eng.forgetUserWord('nihao', '拟好');
  assert.equal(eng.getCandidates('nihao', { limit: 5 })[0].word, '你好');

  // Smart Chinese punctuation pairs
  assert.equal(ime.letterForInsert(','), '，');
  assert.equal(ime.letterForInsert('.'), '。');
  assert.equal(ime.letterForInsert('"'), '“');
  assert.equal(ime.letterForInsert('"'), '”');
  assert.equal(ime.letterForInsert("'"), '‘');
  assert.equal(ime.letterForInsert("'"), '’');
});

test('Full bundled rime-ice dictionary integration (when present)', () => {
  const dictPath = path.resolve(__dirname, '../../assets/ime/ime-dict-zh.js');
  if (!fs.existsSync(dictPath)) return;
  const ctx = {};
  new Function('window', fs.readFileSync(dictPath, 'utf8'))(ctx);
  const eng = new ImeEngine();
  eng.initZh(ctx.ImeZhDict);
  assert.equal(eng.isWasmActive(), true);
  assert.equal(eng.getCandidates('woxiangchiwufan', { limit: 5 })[0].word, '我想吃午饭');
  assert.equal(
    eng.getCandidates('jintiantianqizhenhaowoxiangqugongyuan', { limit: 5 })[0].word,
    '今天天气真好我想去公园',
  );
  assert.equal(
    eng.getCandidates('rengongzhinengbianchengkaifa', { limit: 5 })[0].word,
    '人工智能编程开发',
  );
});

test('indexed pinyin pages preserve full spellings, abbreviations, prefix order, fuzzy and double pinyin', () => {
  const root = path.resolve(__dirname, '../../assets/ime');
  const index = path.join(root, 'ime-dict-zh.idx');
  const gz = path.join(root, 'ime-dict-zh.json.gz');
  if (!fs.existsSync(index) || !fs.existsSync(gz)) return;
  const whole = JSON.parse(require('node:zlib').gunzipSync(fs.readFileSync(gz)));
  const paged = require('../../src/gui-v3/ime-index.cjs').openDictionary(
    index,
    fs.statSync(gz).size,
  );
  try {
    const a = new ImeEngine(),
      b = new ImeEngine();
    a.initZh(whole);
    b.initZh(paged);
    for (const schema of ['quanpin', 'xiaohe', 'zrm', 'ms']) {
      a.configure({ schema });
      b.configure({ schema });
      for (const raw of [
        'zh',
        'zg',
        'jttq',
        'nihao',
        'n',
        'woxiangchiwufan',
        "xi'an",
        'rengongzhinengbianchengkaifa',
        'jintiantianqizhenhaowoxiangqugongyuan',
        'vi',
        'nihk',
        'shijie',
      ]) {
        assert.deepEqual(
          b.getCandidates(raw, { limit: 15 }),
          a.getCandidates(raw, { limit: 15 }),
          schema + ' ' + raw,
        );
      }
    }
    for (let i = 255; i < whole.codes.length; i += 8192) {
      const key = whole.codes[i];
      assert.deepEqual(paged.words[key], whole.words[key]);
      const prefix = key.slice(0, 3);
      const start = whole.codes.findIndex((k) => k >= prefix);
      assert.deepEqual(
        paged.prefixCodes(prefix, 40),
        whole.codes.slice(start, start + 40).filter((k) => k.startsWith(prefix)),
      );
    }
  } finally {
    paged.close();
  }
});

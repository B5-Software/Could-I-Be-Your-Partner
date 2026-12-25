/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * This file is part of Could I Be Your Partner.
 */

// Tests for core components
const assert = require('assert');

// Source assertions inspect feature modules after the main-process split.
function readRendererSource() {
  const fs = require('node:fs'),
    path = require('node:path');
  const manifest = require('../src/renderer/legacy-parts.json');
  return manifest
    .map((file) =>
      fs.readFileSync(path.join(__dirname, '../src/renderer/js/app-parts', file), 'utf8'),
    )
    .join('\n');
}
function readMainSource() {
  const fs = require('node:fs'),
    path = require('node:path');
  const root = path.join(__dirname, '../src/main');
  const dirs = ['ipc', 'services', 'settings'];
  const sourceFiles = (dir) =>
    fs
      .readdirSync(path.join(root, dir))
      .filter((file) => /\.(?:js|ts|cts)$/.test(file) && !file.endsWith('.d.ts'))
      .sort()
      .map((file) => fs.readFileSync(path.join(root, dir, file), 'utf8'))
      .join('\n');
  return (
    fs.readFileSync(path.join(root, 'main.ts'), 'utf8') +
    '\n' +
    dirs.flatMap((dir) => sourceFiles(dir)).join('\n')
  );
}
function readPreloadSource() {
  const fs = require('node:fs'),
    path = require('node:path');
  return ['preload.ts', 'api-facade.ts']
    .map((file) => fs.readFileSync(path.join(__dirname, '../src/preload', file), 'utf8'))
    .join('\n');
}

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`  PASS: ${name}`);
    passed++;
  } catch (e) {
    console.log(`  FAIL: ${name} - ${e.message}`);
    failed++;
  }
}

async function testAsync(name, fn) {
  try {
    await fn();
    console.log(`  PASS: ${name}`);
    passed++;
  } catch (e) {
    console.log(`  FAIL: ${name} - ${e.message}`);
    failed++;
  }
}

console.log('Running tests...\n');

// ---- app-parts 按功能拆分到子目录后，测试按整目录拼接读取（顺序与 app.js 一致） ----
function readAppParts(relDir) {
  const fs_ = require('fs');
  const path_ = require('path');
  const dir = path_.join(__dirname, '../src/renderer/js/app-parts', relDir);
  return fs_
    .readdirSync(dir)
    .filter((f) => f.endsWith('.js'))
    .sort()
    .map((f) => fs_.readFileSync(path_.join(dir, f), 'utf-8'))
    .join('\n');
}

// ---- Test Tarot Data ----
console.log('Tarot Data:');
const tarotCards = require('../src/data/tarot.js');

test('should have 78 tarot cards', () => {
  assert.strictEqual(tarotCards.length, 78);
});

test('should have 22 major arcana cards', () => {
  const major = tarotCards.filter((c) => c.arcana === 'major');
  assert.strictEqual(major.length, 22);
});

test('should have 56 minor arcana cards', () => {
  const minor = tarotCards.filter((c) => c.arcana === 'minor');
  assert.strictEqual(minor.length, 56);
});

test('each card should have required fields', () => {
  for (const card of tarotCards) {
    assert.ok(card.id !== undefined, `card missing id`);
    assert.ok(card.name, `card ${card.id} missing name`);
    assert.ok(card.nameEn, `card ${card.id} missing nameEn`);
    assert.ok(card.meaningOfUpright, `card ${card.id} missing meaningOfUpright`);
    assert.ok(card.icon, `card ${card.id} missing icon`);
  }
});

test('minor arcana should have 4 suits with 14 cards each', () => {
  const minor = tarotCards.filter((c) => c.arcana === 'minor');
  const suits = {};
  for (const c of minor) {
    suits[c.suit] = (suits[c.suit] || 0) + 1;
  }
  assert.strictEqual(Object.keys(suits).length, 4);
  for (const suit of Object.keys(suits)) {
    assert.strictEqual(suits[suit], 14, `suit ${suit} has ${suits[suit]} cards, expected 14`);
  }
});

// ---- Test Context Manager (simulated - it runs in browser) ----
console.log('\nContext Manager (logic tests):');

// Simulate the ContextManager class for testing
class TestContextManager {
  constructor(maxTokens = 8192) {
    this.maxTokens = maxTokens;
    this.messages = [];
    this.pinnedMessages = [];
    this.systemPrompt = null;
    this.summaries = [];
  }

  estimateTokens(text) {
    if (!text) return 0;
    const cjkCount = (text.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) || []).length;
    const otherCount = text.length - cjkCount;
    return Math.ceil(cjkCount * 1.5 + otherCount * 0.4);
  }

  estimateMessageTokens(msg) {
    let tokens = 4;
    tokens += this.estimateTokens(msg.role);
    if (typeof msg.content === 'string') tokens += this.estimateTokens(msg.content);
    if (msg.tool_calls) tokens += this.estimateTokens(JSON.stringify(msg.tool_calls));
    return tokens;
  }

  getTotalTokens() {
    let total = 0;
    if (this.systemPrompt) total += this.estimateMessageTokens(this.systemPrompt);
    for (const msg of this.messages) total += this.estimateMessageTokens(msg);
    return total;
  }

  addMessage(msg) {
    this.messages.push(msg);
  }
  setSystemPrompt(p) {
    this.systemPrompt = { role: 'system', content: p };
  }

  manage(action, options = {}) {
    switch (action) {
      case 'clear_old': {
        const keepCount = options.keepLast || 6;
        if (this.messages.length > keepCount) {
          const removed = this.messages.length - keepCount;
          this.messages = this.messages.slice(-keepCount);
          return { ok: true, message: `已清除${removed}条旧消息` };
        }
        return { ok: true, message: '无需清理' };
      }
      case 'clear_tool_results': {
        let cleared = 0;
        for (const msg of this.messages) {
          if (msg.role === 'tool' && msg.content && msg.content.length > 100) {
            msg.content = msg.content.substring(0, 100) + '...[已截断]';
            cleared++;
          }
        }
        return { ok: true, message: `已清理${cleared}条工具结果` };
      }
      default:
        return { ok: false, message: '未知操作' };
    }
  }

  getMessages() {
    const result = [];
    if (this.systemPrompt) result.push(this.systemPrompt);
    if (this.summaries.length > 0) {
      result.push({
        role: 'system',
        content: '以下是之前对话的摘要:\n' + this.summaries.slice(-3).join('\n---\n'),
      });
    }
    result.push(...this.messages);
    return result;
  }
}

test('context manager should estimate tokens', () => {
  const cm = new TestContextManager();
  assert.ok(cm.estimateTokens('hello') > 0);
  assert.ok(cm.estimateTokens('你好世界') > 0);
  // CJK should estimate higher per char
  assert.ok(cm.estimateTokens('你好') > cm.estimateTokens('hi'));
});

test('context manager should track messages', () => {
  const cm = new TestContextManager();
  cm.addMessage({ role: 'user', content: 'hello' });
  cm.addMessage({ role: 'assistant', content: 'hi there' });
  assert.strictEqual(cm.messages.length, 2);
});

test('context manager should include system prompt', () => {
  const cm = new TestContextManager();
  cm.setSystemPrompt('You are a helpful assistant');
  cm.addMessage({ role: 'user', content: 'hello' });
  const msgs = cm.getMessages();
  assert.strictEqual(msgs.length, 2);
  assert.strictEqual(msgs[0].role, 'system');
});

test('context manager clear_old should remove old messages', () => {
  const cm = new TestContextManager();
  for (let i = 0; i < 10; i++) {
    cm.addMessage({ role: 'user', content: `message ${i}` });
  }
  const result = cm.manage('clear_old', { keepLast: 3 });
  assert.ok(result.ok);
  assert.strictEqual(cm.messages.length, 3);
});

test('context manager clear_tool_results should truncate long results', () => {
  const cm = new TestContextManager();
  cm.addMessage({ role: 'tool', content: 'x'.repeat(500), tool_call_id: '1', name: 'test' });
  const result = cm.manage('clear_tool_results');
  assert.ok(result.ok);
  assert.ok(cm.messages[0].content.length < 200);
});

// ---- Test Tool Definitions ----
console.log('\nTool Definitions:');

// Load the tools-def file content to check structure
const fs = require('fs');
const toolsContent = fs.readFileSync(
  require('path').join(__dirname, '../src/renderer/js/tools-def.js'),
  'utf-8',
);

test('TOOL_DEFINITIONS should be defined', () => {
  assert.ok(toolsContent.includes('TOOL_DEFINITIONS'));
});

test('DANGEROUS_COMMANDS should include common dangerous patterns', () => {
  assert.ok(toolsContent.includes('rm -rf'));
  assert.ok(toolsContent.includes('format'));
  assert.ok(toolsContent.includes('shutdown'));
});

test('should have tool schemas function', () => {
  assert.ok(toolsContent.includes('getToolSchemas'));
});

// ---- Test Privacy Filter ----
console.log('\nPrivacy Filter:');

const vm = require('vm');
const privacyContent = fs.readFileSync(
  require('path').join(__dirname, '../src/renderer/js/privacy-filter.js'),
  'utf-8',
);
const privSandbox = { window: {} };
vm.createContext(privSandbox);
vm.runInContext(privacyContent, privSandbox);
const PrivacyFilter = privSandbox.window.PrivacyFilter;

test('PrivacyFilter module should be exposed', () => {
  assert.ok(PrivacyFilter, 'window.PrivacyFilter missing');
  assert.strictEqual(typeof PrivacyFilter.filterPrivacyInfo, 'function');
  assert.strictEqual(typeof PrivacyFilter.filterSensitiveArgs, 'function');
  assert.strictEqual(typeof PrivacyFilter.sanitizeToolCallsForContext, 'function');
});

test('privacy filter masks API keys and git keys', () => {
  assert.ok(
    !PrivacyFilter.filterPrivacyInfo('sk-abc1234567890abcdef1234567890abcdef').includes(
      'sk-abc1234567890',
    ),
  );
  assert.ok(
    PrivacyFilter.filterPrivacyInfo('sk-abc1234567890abcdef1234567890abcdef').includes('[已过滤'),
  );
  assert.ok(
    !PrivacyFilter.filterPrivacyInfo('ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefgh').includes(
      'ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefgh',
    ),
  );
  assert.ok(
    !PrivacyFilter.filterPrivacyInfo('github_pat_11ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef').includes(
      'github_pat_11ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef',
    ),
  );
  assert.ok(
    !PrivacyFilter.filterPrivacyInfo('glpat-1234567890abcdefghijkl').includes(
      'glpat-1234567890abcdefghijkl',
    ),
  );
});

test('privacy filter masks ID numbers and SSN', () => {
  assert.ok(!PrivacyFilter.filterPrivacyInfo('11010519900307123X').includes('11010519900307123X'));
  assert.ok(!PrivacyFilter.filterPrivacyInfo('110105900307123').includes('110105900307123'));
  assert.ok(!PrivacyFilter.filterPrivacyInfo('SSN 123-45-6789').includes('123-45-6789'));
});

test('privacy filter masks phone numbers', () => {
  assert.ok(!PrivacyFilter.filterPrivacyInfo('手机号13812345678').includes('13812345678'));
  assert.ok(!PrivacyFilter.filterPrivacyInfo('call (212) 555-0123 now').includes('212) 555-0123'));
  assert.ok(!PrivacyFilter.filterPrivacyInfo('tel +8613812345678').includes('8613812345678'));
});

test('privacy filter preserves numeric fragments inside tool hashes', () => {
  const callId = 'ac0882d8d09f7a7e336acdb7d1b98b10d28f13812345678f281f1c3710b6e774';
  const txHash = '0x' + 'abcdef0123456789' + '110105199003071230' + 'ab'.repeat(15);
  const result = JSON.stringify({ callId, txHash });
  assert.equal(PrivacyFilter.filterPrivacyInfo(result), result);
  assert.equal(PrivacyFilter.filterPrivacyInfo(result, { evasion: true }), result);
  assert.ok(!PrivacyFilter.filterPrivacyInfo('private_key: ' + callId).includes(callId));
});

test('privacy filter masks SSH private keys', () => {
  const key =
    '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA1ABC\n-----END RSA PRIVATE KEY-----';
  assert.ok(!PrivacyFilter.filterPrivacyInfo(key).includes('MIIEowIBAAKCAQEA1ABC'));
});

test('privacy filter masks .env secret lines and config password KV', () => {
  const envOut = PrivacyFilter.filterPrivacyInfo(
    'API_KEY=sk-abc1234567890\nDB_PASSWORD=hunter2\nPORT=8080',
  );
  assert.ok(!envOut.includes('hunter2'), '.env password should be masked');
  assert.ok(envOut.includes('PORT=8080'), 'non-sensitive .env line should be kept');
  const yamlOut = PrivacyFilter.filterPrivacyInfo('password: s3cr3t\nusername: alice');
  assert.ok(!yamlOut.includes('s3cr3t'));
  assert.ok(yamlOut.includes('username: alice'));
  const jsonOut = PrivacyFilter.filterPrivacyInfo('{"client_secret":"xyz123","name":"bob"}');
  assert.ok(!jsonOut.includes('xyz123'));
  assert.ok(jsonOut.includes('"name":"bob"'));
});

test('privacy filter masks Tor .onion addresses', () => {
  assert.ok(
    !PrivacyFilter.filterPrivacyInfo(
      'http://abcdefghijklmnopqrstuvwxyz234567abcd.onion/path',
    ).includes('.onion'),
  );
  assert.ok(
    !PrivacyFilter.filterPrivacyInfo('visit abcdefghijklmnop.onion now').includes(
      'abcdefghijklmnop.onion',
    ),
  );
});

test('privacy filter masks Tor ED25519-V3 secret key', () => {
  const key = 'ED25519-V3:zfn6hqkp3k5p3f5sq2qplz5vk3p4d3k5p3f5sq2qplz5vk3p4d3k5p3f';
  const out = PrivacyFilter.filterPrivacyInfo(`private_key=${key}`);
  assert.ok(!out.includes('ED25519-V3'), 'Tor v3 private key should be masked');
  assert.ok(out.includes('[已过滤'), 'should show filtered placeholder');
});

test('privacy filter masks CN social security card numbers', () => {
  assert.ok(
    !PrivacyFilter.filterPrivacyInfo('社保110123456789012345').includes('110123456789012345'),
    '18-digit CN social number should be masked',
  );
  assert.ok(
    !PrivacyFilter.filterPrivacyInfo('社保卡A12345678号').includes('A12345678'),
    'A+8digit social card should be masked',
  );
  // 合法身份证不能被社保号模式误伤
  assert.strictEqual(
    PrivacyFilter.filterPrivacyInfo('11010519900307123X', {
      phone: false,
      idCard: false,
      ssn: true,
      apiKey: false,
      sshKey: false,
      env: false,
      tor: false,
      gitKey: false,
      configPassword: false,
    }),
    '11010519900307123X',
    'legal ID must NOT be masked by ssn category',
  );
});

test('privacy filter masks Google and Django keys', () => {
  assert.ok(
    !PrivacyFilter.filterPrivacyInfo('key AIzaSyD1234567890abcdefghijklmnopqrstuvwx').includes(
      'AIzaSyD1234567890abcdefghijklmnopqrstuvwx',
    ),
  );
  const onlyApi = {
    phone: false,
    idCard: false,
    ssn: false,
    apiKey: true,
    sshKey: false,
    env: false,
    tor: false,
    gitKey: false,
    configPassword: false,
  };
  assert.ok(
    !PrivacyFilter.filterPrivacyInfo(
      'SECRET_KEY=django-insecure-abc123def456ghi789jkl012',
      onlyApi,
    ).includes('django-insecure'),
  );
});

test('privacy filter categories can be toggled independently', () => {
  const noPhone = PrivacyFilter.filterPrivacyInfo('手机13812345678 身份证11010519900307123X', {
    phone: false,
  });
  assert.ok(noPhone.includes('13812345678'), 'phone category off should keep phone');
  assert.ok(!noPhone.includes('11010519900307123X'), 'idCard still on should mask ID');
  const allOff = PrivacyFilter.filterPrivacyInfo('手机13812345678', {
    phone: false,
    idCard: false,
    ssn: false,
    apiKey: false,
    sshKey: false,
    env: false,
    tor: false,
    gitKey: false,
    configPassword: false,
  });
  assert.strictEqual(allOff, '手机13812345678', 'all categories off should keep text');
});

test('filterToolResult masks strings but preserves structure and imageUrl', () => {
  const r = {
    ok: true,
    content: '手机13812345678\nkey=sk-abc1234567890',
    imageUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAA',
    nested: { phone: '13812345678', url: 'https://example.com' },
  };
  const out = PrivacyFilter.filterToolResult(r);
  assert.ok(!out.content.includes('13812345678'));
  assert.ok(!out.content.includes('sk-abc1234567890'));
  assert.strictEqual(out.imageUrl, r.imageUrl, 'base64 imageUrl must be preserved');
  assert.strictEqual(out.nested.phone, '[已过滤:手机号]');
  assert.strictEqual(out.nested.url, 'https://example.com');
  assert.strictEqual(out.ok, true);
  // 原始对象不被修改
  assert.ok(r.content.includes('13812345678'));
});

test('sub-agent records are persisted in history and restored', () => {
  const agentContent = fs.readFileSync(
    require('path').join(__dirname, '../src/renderer/js/agent.js'),
    'utf-8',
  );
  assert.ok(agentContent.includes('payload.subAgents'), 'saveToHistory should persist subAgents');
  assert.ok(
    agentContent.includes('this.subAgents = conversation.subAgents.map'),
    'loadFromHistory should restore subAgents',
  );
  assert.ok(agentContent.includes('subAgent: null'), 'restored records should have subAgent null');
  const owner = fs.readFileSync(
    require('path').join(__dirname, '../src/main/services/native-subagents.ts'),
    'utf-8',
  );
  assert.ok(
    owner.includes('MAX_SUB_AGENT_RECORDS = 100'),
    'shared owner should cap sub-agent display records at 100',
  );
});

test('session cumulative token usage is persisted in history and restored', () => {
  const agentContent = fs.readFileSync(
    require('path').join(__dirname, '../src/renderer/js/agent.js'),
    'utf-8',
  );
  assert.ok(
    agentContent.includes('usage: { ...this.sessionUsage }'),
    'saveToHistory should persist sessionUsage snapshot',
  );
  const loadBlock = agentContent.slice(agentContent.indexOf('async loadFromHistory'));
  assert.ok(
    loadBlock.includes('conversation.usage'),
    'loadFromHistory should read conversation.usage',
  );
  assert.ok(
    loadBlock.includes('savedUsage.prompt'),
    'loadFromHistory should restore saved prompt tokens',
  );
  assert.ok(
    loadBlock.includes('resetSessionUsage()'),
    'loadFromHistory should reset usage first (fallback for legacy conversations)',
  );
});

test('privacy filter should not corrupt normal text', () => {
  assert.strictEqual(
    PrivacyFilter.filterPrivacyInfo('const x = 42; return x * 2;'),
    'const x = 42; return x * 2;',
  );
  const s = '{"enabled":true,"timeout":30,"name":"server","note":"authorization is tricky"}';
  assert.strictEqual(PrivacyFilter.filterPrivacyInfo(s), s);
  assert.strictEqual(
    PrivacyFilter.filterPrivacyInfo('the author wrote the book'),
    'the author wrote the book',
  );
});

test('privacy filter evasion category is off by default', () => {
  assert.strictEqual(
    PrivacyFilter.filterPrivacyInfo('138_1234_5678'),
    '138_1234_5678',
    'underscore phone should stay without evasion',
  );
  assert.strictEqual(
    PrivacyFilter.filterPrivacyInfo('１３８１２３４５６７８'),
    '１３８１２３４５６７８',
    'full-width phone should stay without evasion',
  );
  assert.strictEqual(
    PrivacyFilter.filterPrivacyInfo('MTM4MTIzNDU2Nzg='),
    'MTM4MTIzNDU2Nzg=',
    'base64 phone should stay without evasion',
  );
  // categories 对象缺 evasion 键时也按默认关闭处理
  const catsMissingEvasion = {
    phone: true,
    idCard: true,
    ssn: true,
    apiKey: true,
    sshKey: true,
    env: true,
    tor: true,
    gitKey: true,
    configPassword: true,
  };
  assert.strictEqual(
    PrivacyFilter.filterPrivacyInfo('138_1234_5678', catsMissingEvasion),
    '138_1234_5678',
    'missing evasion key should default to off',
  );
});

test('privacy filter evasion detects transformation tricks when enabled', () => {
  const cases = [
    ['138_1234_5678', '手机号'],
    ['１３８１２３４５６７８', '手机号'],
    ['138\u200B1234\u200B5678', '手机号'],
    ['138%2D1234%2D5678', '手机号'],
    ['MTM4MTIzNDU2Nzg=', '手机号'],
    ['１１０１０１１９９００１０１１２３４', '身份证号'],
    ['110101\u200B19900101\u200B1234', '身份证号'],
    ['110101%2D19900101%2D1234', '身份证号'],
    ['MTEwMTAxMTk5MDAxMDExMjM0', '身份证号'],
    ['社保号 １１０１２３４５６７８９０１２３４５', '社保号'],
  ];
  for (const [input, label] of cases) {
    const out = PrivacyFilter.filterPrivacyInfo(input, { evasion: true });
    assert.ok(
      out.includes(`[已过滤:${label}]`),
      `"${input}" should be masked as ${label}, got: ${out}`,
    );
  }
});

test('privacy filter evasion respects category toggles', () => {
  const noPhone = { evasion: true, phone: false };
  assert.strictEqual(
    PrivacyFilter.filterPrivacyInfo('１３８１２３４５６７８', noPhone),
    '１３８１２３４５６７８',
    'evasion should respect phone off',
  );
  assert.ok(
    PrivacyFilter.filterPrivacyInfo('１３８１２３４５６７８', { evasion: true }).includes(
      '[已过滤:手机号]',
    ),
  );
  const noEvasion = PrivacyFilter.filterPrivacyInfo('138_1234_5678', { evasion: false });
  assert.ok(noEvasion.includes('138_1234_5678'), 'evasion off should keep evasive phone');
});

test('privacy filter evasion skips base64 data URLs', () => {
  const url = 'data:image/png;base64,MTM4MTIzNDU2Nzg=';
  const out = PrivacyFilter.filterPrivacyInfo(url, { evasion: true });
  assert.ok(out.includes('MTM4MTIzNDU2Nzg='), 'base64 inside data URL must be preserved');
});

test('privacy filter evasion does not corrupt normal text', () => {
  const ev = { evasion: true };
  assert.strictEqual(
    PrivacyFilter.filterPrivacyInfo('const x = 42; return x * 2;', ev),
    'const x = 42; return x * 2;',
  );
  assert.strictEqual(
    PrivacyFilter.filterPrivacyInfo('config.host = "localhost"; port = 5432', ev),
    'config.host = "localhost"; port = 5432',
  );
});

test('evasion category defaults wired in main.js and settings UI', () => {
  const path = require('path');
  const mainContent = readMainSource();
  assert.ok(
    mainContent.includes('evasion: false'),
    'main.js default categories should have evasion off',
  );
  const htmlContent = fs.readFileSync(
    path.join(__dirname, '../src/renderer/pages/index.html'),
    'utf-8',
  );
  assert.ok(htmlContent.includes('data-cat="evasion"'), 'settings UI should have evasion checkbox');
});

test('i18n settings tab translations are complete for budget/notifications/terminal/language', () => {
  const path = require('path');
  const html = fs.readFileSync(path.join(__dirname, '../src/renderer/pages/index.html'), 'utf-8');
  const zh = JSON.parse(
    fs.readFileSync(path.join(__dirname, '../src/shared/locales/zh-CN.json'), 'utf-8'),
  );
  const en = JSON.parse(
    fs.readFileSync(path.join(__dirname, '../src/shared/locales/en.json'), 'utf-8'),
  );
  const de = JSON.parse(
    fs.readFileSync(path.join(__dirname, '../src/shared/locales/de.json'), 'utf-8'),
  );
  for (const tab of ['budget', 'notifications', 'terminal', 'language']) {
    const m = html.match(
      new RegExp(`data-tab="${tab}"[^>]*>[\\s\\S]{0,180}?data-i18n="([\\w.-]+)"`),
    );
    assert.ok(m, `index.html should bind data-i18n for settings tab "${tab}"`);
    assert.ok(zh[m[1]], `zh-CN.json should have ${m[1]}`);
    assert.ok(en[m[1]], `en.json should have ${m[1]}`);
    assert.ok(de[m[1]], `de.json should have ${m[1]}`);
    assert.ok(zh['ui.settings.tabs.' + tab], `zh-CN.json should have ui.settings.tabs.${tab}`);
    assert.ok(en['ui.settings.tabs.' + tab], `en.json should have ui.settings.tabs.${tab}`);
    assert.ok(de['ui.settings.tabs.' + tab], `de.json should have ui.settings.tabs.${tab}`);
  }
  const zhValues = new Set(Object.values(zh));
  for (const label of ['预算控制', '通知', '终端', '系统通知', '终端策略', '模型价格表']) {
    assert.ok(zhValues.has(label), `zh-CN.json should have "${label}"`);
  }
});

test('i18n 完整性：en/de 覆盖全部工具描述、分类、设置标签与语言键', () => {
  const pathMod = require('path');
  const loadLocale = (file) =>
    JSON.parse(fs.readFileSync(pathMod.join(__dirname, '../src/shared/locales', file), 'utf-8'));
  const zh = loadLocale('zh-CN.json');
  const en = loadLocale('en.json');
  const de = loadLocale('de.json');
  const i18nJs = fs.readFileSync(pathMod.join(__dirname, '../src/renderer/js/i18n.js'), 'utf-8');
  const html = fs.readFileSync(
    pathMod.join(__dirname, '../src/renderer/pages/index.html'),
    'utf-8',
  );
  // index.html 里的设置标签键必须能在三语词典里解析
  const tabKeys = [
    ...new Set([...html.matchAll(/data-i18n="(ui\.settings\.tabs\.[A-Za-z]+)"/g)].map((m) => m[1])),
  ];
  for (const key of tabKeys) {
    assert.ok(zh[key], `zh-CN.json 缺少设置标签 key: ${key}`);
    assert.ok(en[key], `en.json 缺少设置标签 key: ${key}`);
    assert.ok(de[key], `de.json 缺少设置标签 key: ${key}`);
  }
  // 工具描述与分类必须全覆盖（tools-def 为准）
  const toolsDef = fs.readFileSync(
    pathMod.join(__dirname, '../src/renderer/js/tools-def.js'),
    'utf-8',
  );
  const toolNames = [
    ...new Set([...toolsDef.matchAll(/name:\s*'([A-Za-z][\w]*)'/g)].map((m) => m[1])),
  ];
  const cats = [...new Set([...toolsDef.matchAll(/category:\s*'([^']+)'/g)].map((m) => m[1]))];
  for (const [lang, dict] of [
    ['zh-CN', zh],
    ['en', en],
    ['de', de],
  ]) {
    const missTools = toolNames.filter((n) => !dict['tool.desc.' + n]);
    assert.strictEqual(
      missTools.length,
      0,
      `${lang} tool.desc.* 缺 ${missTools.length} 个：${missTools.slice(0, 5).join(', ')}`,
    );
    const missCats = cats.filter((c) => !dict['tool.category.' + c]);
    assert.strictEqual(missCats.length, 0, `${lang} tool.category.* 缺：${missCats.join(', ')}`);
    assert.ok(
      dict['ui.language.notice'] && dict['ui.language.saved'] && dict['ui.language.save'],
      `${lang} 应有 ui.language.* 键`,
    );
    assert.ok(dict['oskey.title'] && !dict['ui.oskey.title'], `${lang} oskey 翻译应在顶层`);
    assert.ok(
      dict['agent.toolReturn.todo_text_required'] &&
        dict['agent.toolReturn.todo_operations_required'],
      `${lang} 应有 todo 错误翻译`,
    );
    assert.strictEqual(
      dict['js.01toolspage.85d2db7d'] !== undefined,
      true,
      `${lang} 应有「当前优化」键`,
    );
  }
  assert.ok(
    i18nJs.includes("_i18nLookup('tool.desc.' + toolName)"),
    'schema 描述缺失时应回退到 tool.desc.',
  );
});

test('filterSensitiveArgs masks sensitive keys and keeps others', () => {
  const out = PrivacyFilter.filterSensitiveArgs({
    apiKey: 'sk-xxx',
    DB_PASSWORD: 'pwd1',
    path: '/home/user',
    nested: { password: 'pwd', port: 3000 },
  });
  assert.strictEqual(out.apiKey, '[已过滤]');
  assert.strictEqual(out.DB_PASSWORD, '[已过滤]');
  assert.strictEqual(out.path, '/home/user');
  assert.strictEqual(out.nested.password, '[已过滤]');
  assert.strictEqual(out.nested.port, 3000);
});

test('sanitizeToolCallsForContext keeps original tool_calls untouched', () => {
  const tcs = [
    { id: 'call_1', function: { name: 'readFile', arguments: '{"path":"/x","apiKey":"sk-zzz"}' } },
  ];
  const orig = JSON.stringify(tcs);
  const clean = PrivacyFilter.sanitizeToolCallsForContext(tcs, {
    maskArgs: true,
    scanTerminal: true,
  });
  assert.strictEqual(orig, JSON.stringify(tcs), 'original must not be mutated');
  assert.ok(!clean[0].function.arguments.includes('sk-zzz'));
  assert.ok(clean[0].function.arguments.includes('/x'));
});

test('sanitizeToolCallsForContext scans terminal commands when enabled', () => {
  const tcs = [
    {
      id: 'c1',
      function: {
        name: 'runTerminalCommand',
        arguments:
          '{"command":"curl -H \\"Authorization: Bearer sk-abc1234567890abcdef\\" https://api.example.com"}',
      },
    },
  ];
  const withScan = PrivacyFilter.sanitizeToolCallsForContext(tcs, {
    maskArgs: false,
    scanTerminal: true,
  });
  assert.ok(
    !withScan[0].function.arguments.includes('sk-abc1234567890abcdef'),
    'terminal command should be scanned',
  );
  const withoutScan = PrivacyFilter.sanitizeToolCallsForContext(tcs, {
    maskArgs: false,
    scanTerminal: false,
  });
  assert.ok(
    withoutScan[0].function.arguments.includes('sk-abc1234567890abcdef'),
    'scanTerminal=false keeps text',
  );
});

test('sub-agent chat history should be preserved on completion', () => {
  const doneBlock = fs.readFileSync(
    require('path').join(__dirname, '../src/main/services/native-subagents.ts'),
    'utf-8',
  );
  assert.ok(
    !doneBlock.includes('subCm.messages = []'),
    'sub-agent context messages must NOT be cleared on completion',
  );
  assert.ok(
    doneBlock.includes('getHistoryMessages()'),
    'shared owner retains the child transcript snapshot',
  );
  assert.ok(
    doneBlock.includes('MAX_SUB_AGENT_RECORDS = 100'),
    'sub-agent record cap should be 100',
  );
});

// ---- Test JS Runner ----
console.log('\nJS Runner:');

const runnerContent = fs.readFileSync(
  require('path').join(__dirname, '../src/tools/js-runner.js'),
  'utf-8',
);

test('JS runner should block dangerous globals', () => {
  assert.ok(runnerContent.includes('require'));
  assert.ok(runnerContent.includes('process'));
  assert.ok(runnerContent.includes('undefined'));
});

test('JS runner should use strict mode', () => {
  assert.ok(runnerContent.includes('"use strict"'));
});

// ---- Test Main Process Structure ----
console.log('\nMain Process:');

const mainContent = readMainSource();
const llmRetry = require('../src/main/llm-retry');
const sessionPreloadContent = readPreloadSource();
const sessionIndexContent = fs.readFileSync(
  require('path').join(__dirname, '../src/renderer/pages/index.html'),
  'utf-8',
);

test('scoped abort helpers should be exported and wired', () => {
  assert.strictEqual(typeof llmRetry.abortRequests, 'function');
  const terminalContent = fs.readFileSync(
    require('path').join(__dirname, '../src/main/terminal-service.ts'),
    'utf-8',
  );
  assert.ok(
    terminalContent.includes("ipcMain.handle('agent:abort'"),
    'terminal service should register agent:abort',
  );
  assert.ok(sessionPreloadContent.includes('agentAbort'), 'preload should expose agentAbort');
});

test('multi-session infrastructure should be loaded', () => {
  assert.ok(
    sessionIndexContent.includes('session-manager.js'),
    'session-manager.js should be loaded',
  );
  assert.ok(sessionIndexContent.includes('app-utils.js'), 'app-utils.js should be loaded');
  assert.ok(sessionIndexContent.includes('skill-parsers.js'), 'skill-parsers.js should be loaded');
  assert.ok(
    mainContent.includes('sessions: { maxConcurrent: 10 }') ||
      mainContent.includes('maxConcurrent: 10'),
    'default maxConcurrent should be 10',
  );
});

test('session manager should track background sessions and queue overflow', () => {
  const vm = require('vm');
  const code = fs.readFileSync(
    require('path').join(__dirname, '../src/renderer/js/session-manager.js'),
    'utf-8',
  );
  const sandbox = { window: {}, console, EventTarget, CustomEvent, Map, Set, Date, Promise };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  const SessionManager = sandbox.SessionManager;
  const SessionStatus = sandbox.SessionStatus;
  const makeAgent = (id) => ({
    conversationId: id,
    running: false,
    onStatusChange: null,
    onMessage: null,
    onTitleChange: null,
    sessionStatus: 'idle',
    sessionLastError: null,
    sessionUsage: {
      prompt: 0,
      completion: 0,
      total: 0,
      cached: 0,
      cacheCreation: 0,
      estimated: false,
    },
    setSessionKey() {},
    stop() {
      this.running = false;
    },
  });
  const manager = new SessionManager({ maxConcurrent: 1 });
  const a = manager.registerAgent('chat', makeAgent('a'));
  const b = manager.registerAgent('chat', makeAgent('b'));
  assert.ok(a && b);
  manager.activate('chat', a.key);
  a.agent.onStatusChange('working');
  assert.strictEqual(a.status, SessionStatus.RUNNING);
  assert.strictEqual(manager.requestStart(b), false);
  assert.strictEqual(b.status, SessionStatus.QUEUED);
  a.agent.onStatusChange('idle');
  assert.strictEqual(a.status, SessionStatus.DONE);
});

test('多会话标签栏常驻并支持右键批量关闭', () => {
  const sessionsContent = readAppParts('02-modes');
  const zh = JSON.parse(
    fs.readFileSync(require('path').join(__dirname, '../src/shared/locales/zh-CN.json'), 'utf-8'),
  );
  assert.ok(sessionsContent.includes('标签栏常驻'), '标签栏应常驻，不随会话数量隐藏');
  assert.ok(
    sessionsContent.includes("t('ui.chat.openWorkspace')") ||
      sessionsContent.includes('打开工作目录'),
    '右键菜单应含打开工作目录',
  );
  assert.ok(
    sessionsContent.includes("t('js.09sessionclose.3382c8bd')") &&
      zh['js.09sessionclose.3382c8bd'] === '关闭左侧所有标签页',
    '右键菜单应含关闭左侧',
  );
  assert.ok(
    sessionsContent.includes("t('js.09sessionclose.f02b247b')") &&
      zh['js.09sessionclose.f02b247b'] === '关闭右侧所有标签页',
    '右键菜单应含关闭右侧',
  );
  assert.ok(
    sessionsContent.includes("t('js.09sessionclose.4971b553')") &&
      zh['js.09sessionclose.4971b553'] === '关闭其他标签页',
    '右键菜单应含关闭其他',
  );
  assert.ok(
    sessionsContent.includes("t('js.09sessionclose.88a493ff')") &&
      zh['js.09sessionclose.88a493ff'] === '关闭所有标签页',
    '右键菜单应含关闭所有',
  );
  assert.ok(
    sessionsContent.includes("t('js.09sessionclose.012fcb77')") &&
      zh['js.09sessionclose.012fcb77'] === '关闭此标签页',
    '右键菜单应含关闭此标签页',
  );
  assert.ok(sessionsContent.includes('createNewSession(mode)'), '关闭最后一个标签页应新建会话');
});

test('切换会话标签页应中断语音播报及其队列', () => {
  const sessionsContent = readAppParts('02-modes');
  const idx = sessionsContent.indexOf('async function activateSession');
  assert.ok(idx !== -1, '应存在 activateSession');
  const block = sessionsContent.slice(idx, idx + 1400);
  assert.ok(block.includes('stopVoicePlayback()'), '切换会话应调用 stopVoicePlayback');
  assert.ok(block.includes('activeBefore.key !== key'), '仅切换到不同会话时才中断语音');
});

test('上下文滑动条指示器应实时跟随拖动（input 事件，change 落盘）', () => {
  const settingsJs = readAppParts('06b-settings');
  assert.ok(settingsJs.includes('bindRangeIndicator'), '应有滑动条指示器绑定');
  assert.ok(
    settingsJs.includes("bindRangeIndicator('setting-context-threshold'"),
    '阈值滑动条应绑定 input',
  );
  assert.ok(
    settingsJs.includes("bindRangeIndicator('setting-context-retain'"),
    '保留比例滑动条应绑定 input',
  );
  assert.ok(settingsJs.includes("addEventListener('input'"), '应监听 input 事件（实时更新）');
  assert.ok(settingsJs.includes("addEventListener('change'"), '应保留 change 事件（释放后落盘）');
});

test('思考容器宽度约束与 Babe 标签栏圆角、光标一致性', () => {
  const chatCss = fs.readFileSync(
    require('path').join(__dirname, '../src/renderer/css/chat.css'),
    'utf-8',
  );
  const componentsCss = fs.readFileSync(
    require('path').join(__dirname, '../src/renderer/css/components.css'),
    'utf-8',
  );
  const mainCss = fs.readFileSync(
    require('path').join(__dirname, '../src/renderer/css/main.css'),
    'utf-8',
  );
  assert.ok(
    chatCss.includes('.message-body') && /\.message-body\s*\{[\s\S]*min-width:\s*0/.test(chatCss),
    '消息体应允许收缩',
  );
  assert.ok(
    /\.reasoning-content\s*\{[\s\S]*max-width:\s*100%/.test(chatCss),
    '推理内容应有最大宽度',
  );
  assert.ok(chatCss.includes('.babe-mode #babe-session-tabs'), 'Babe 标签栏应有圆角规则');
  assert.ok(
    componentsCss.includes('.reasoning-content.markdown-body pre'),
    '推理代码块应可横向滚动',
  );
  assert.ok(mainCss.includes('cursor: inherit'), '交互元素后代应继承光标');
});

test('main process should handle settings IPC', () => {
  assert.ok(mainContent.includes('settings:get'));
  assert.ok(mainContent.includes('settings:set'));
});

test('main process should handle memory IPC', () => {
  assert.ok(mainContent.includes('memory:search'));
  assert.ok(mainContent.includes('memory:add'));
  assert.ok(mainContent.includes('memory:delete'));
});

test('main process should handle knowledge IPC', () => {
  assert.ok(mainContent.includes('knowledge:search'));
  assert.ok(mainContent.includes('knowledge:add'));
});

test('main process should handle file operations', () => {
  assert.ok(mainContent.includes('fs:readFile'));
  assert.ok(mainContent.includes('fs:writeFile'));
  assert.ok(mainContent.includes('fs:deleteFile'));
  assert.ok(mainContent.includes('fs:listDirectory'));
});

test('main process should handle terminal operations', () => {
  const terminalContent = fs.readFileSync(
    require('path').join(__dirname, '../src/main/terminal-service.ts'),
    'utf-8',
  );
  assert.ok(terminalContent.includes('terminal:make'));
  assert.ok(terminalContent.includes('terminal:run'));
  assert.ok(terminalContent.includes('terminal:kill'));
});

test('main process should handle LLM calls', () => {
  assert.ok(mainContent.includes('llm:chat'));
  assert.ok(mainContent.includes('llm:chatStream'));
});

test('main process should handle sensitive operation confirmation', () => {
  assert.ok(mainContent.includes('dialog:confirm'));
});

test('main process should handle image generation', () => {
  assert.ok(mainContent.includes('image:generate'));
});

test('ocr handler should define languages as string', () => {
  const ocrContent = fs.readFileSync(
    require('path').join(__dirname, '../src/main/ocr.ts'),
    'utf-8',
  );
  assert.ok(ocrContent.includes("const languages = 'chi_sim+eng'"));
});

test('ocr handler should create worker with languages and langPath', () => {
  const ocrContent = fs.readFileSync(
    require('path').join(__dirname, '../src/main/ocr.ts'),
    'utf-8',
  );
  assert.ok(ocrContent.includes('createWorker(languages, OEM.LSTM_ONLY'));
  assert.ok(ocrContent.includes('langPath'));
});

test('ocr handler should disable gzip for local traineddata files', () => {
  const ocrContent = fs.readFileSync(
    require('path').join(__dirname, '../src/main/ocr.ts'),
    'utf-8',
  );
  assert.ok(ocrContent.includes('gzip: false'));
});

// ---- Test Preload ----
console.log('\nPreload:');

const preloadContent = readPreloadSource();

test('preload should use contextBridge', () => {
  assert.ok(preloadContent.includes('contextBridge'));
  assert.ok(
    preloadContent.includes('contextIsolation') || preloadContent.includes('exposeInMainWorld'),
  );
});

test('preload should expose all required APIs', () => {
  const required = [
    'getSettings',
    'memorySearch',
    'knowledgeSearch',
    'readFile',
    'drawTarot',
    'chatLLM',
    'generateImage',
    'webSearch',
    'listSkills',
  ];
  for (const api of required) {
    assert.ok(preloadContent.includes(api), `missing API: ${api}`);
  }
});

// ---- Test CIBYP-CAS Integration ----
console.log('\nCIBYP-CAS Integration:');

test('cas-panel HTML should exist without GeoGebra dependencies', () => {
  const htmlContent = fs.readFileSync(
    require('path').join(__dirname, '../src/renderer/pages/index.html'),
    'utf-8',
  );
  assert.ok(htmlContent.includes('id="cas-panel"'), '缺少 cas-panel');
  assert.ok(htmlContent.includes('id="cas-root"'), '缺少 cas-root 容器');
  assert.ok(!htmlContent.includes('deployggb.js'), '不应再加载 deployggb.js');
  assert.ok(!htmlContent.includes('ggb:'), 'CSP 不应再包含 ggb:');
});

test('Markdown 列表健壮化：重复编号自动递增 + 松散/嵌套/CJK 编号', () => {
  const vm = require('vm');
  const src = fs.readFileSync(
    require('path').join(__dirname, '../src/renderer/js/app-utils.js'),
    'utf-8',
  );
  // 最小 DOM/窗口 shim：escapeHtml 用 createElement，其余函数在渲染时不需要真实 DOM
  const fakeDocument = {
    createElement: () => {
      let text = '';
      return {
        set textContent(v) {
          text = String(v);
        },
        get innerHTML() {
          return text.replace(
            /[&<>"']/g,
            (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
          );
        },
      };
    },
  };
  const ctx = { document: fakeDocument, window: {} };
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  const md = ctx.renderMarkdown;

  // 全写 1. 的编号：渲染为一个有序列表，浏览器会从 1 递增
  const same = md('1. 甲\n1. 乙\n1. 丙');
  assert.strictEqual((same.match(/<ol>/g) || []).length, 1, '应合成一个有序列表');
  assert.strictEqual((same.match(/<li>/g) || []).length, 3, '应包含 3 个列表项');
  assert.ok(!same.includes('value='), '不应写死 value，应让浏览器递增编号');

  // 松散列表（项间空行）
  const loose = md('1. 甲\n\n1. 乙');
  assert.strictEqual((loose.match(/<ol>/g) || []).length, 1, '空行分隔的编号项仍应属于同一列表');
  assert.strictEqual((loose.match(/<li>/g) || []).length, 2);

  // CJK 编号（1、/1）/（1））与缩进嵌套
  assert.ok(md('1、甲\n2、乙').includes('<ol>'), '1、编号应识别为有序列表');
  assert.ok(md('1) 甲\n1) 乙').includes('<ol>'), '1) 编号应识别为有序列表');
  assert.ok(
    /(<ol><li>A<ul><li>x<\/li><li>y<\/li><\/ul><\/li><\/ol>)/.test(md('1. A\n   - x\n   - y')),
    '缩进子列表应嵌套在父项内',
  );

  // 回归保护：代码块内的编号不解析；行中编号不误判
  assert.ok(!md('```\n1. not a list\n```').includes('<ol>'), '代码块内不应解析列表');
  assert.ok(!md('前面文字 1. 不是列表').includes('<ol>'), '非行首编号不应误判为列表');
});

test('sanguosha 窗口应自带 escapeHtml（未加载 app-utils.js）', () => {
  const sgJs = fs.readFileSync(
    require('path').join(__dirname, '../src/renderer/js/sanguosha.js'),
    'utf-8',
  );
  const sgHtml = fs.readFileSync(
    require('path').join(__dirname, '../src/renderer/pages/sanguosha.html'),
    'utf-8',
  );
  assert.ok(/function escapeHtml\s*\(/.test(sgJs), 'sanguosha.js 缺少局部 escapeHtml 定义');
  assert.ok(!sgHtml.includes('app-utils.js'), 'sanguosha.html 不应依赖 app-utils.js');
  assert.ok(sgJs.includes('escapeHtml(hero.name)'), '武将名渲染应使用 escapeHtml');
});

test('LLM 模型自动获取列表：模型过多时也应全部可浏览（可滚动自绘下拉）', () => {
  const html = fs.readFileSync(
    require('path').join(__dirname, '../src/renderer/pages/index.html'),
    'utf-8',
  );
  const settingsJs = readAppParts('06b-settings');
  // 原生 datalist 已被可滚动、可搜索的自绘下拉替代
  assert.ok(
    html.includes('id="llm-model-dropdown"') && html.includes('id="llm-model-options"'),
    '缺少模型下拉面板',
  );
  assert.ok(!html.includes('datalist id="llm-model-list"'), '不应再使用原生 datalist');
  assert.ok(/llmFetchedModels\s*=.*res\.models\.slice\(\)/.test(settingsJs), '应保存全部模型');
  assert.ok(settingsJs.includes('renderLlmModelOptions'), '应有模型选项渲染函数');
  // 渲染必须遍历全部模型（无 slice/limit 截断）
  const renderFn = settingsJs.split('function renderLlmModelOptions')[1] || '';
  assert.ok(/for\s*\(const m of models\)/.test(renderFn), '渲染应遍历全部模型');
  assert.ok(!/models\.slice\(0,\s*\d+\)/.test(settingsJs), '不应截断模型列表');
  const css = fs.readFileSync(
    require('path').join(__dirname, '../src/renderer/css/settings.css'),
    'utf-8',
  );
  assert.ok(
    /\.llm-model-options\s*\{[\s\S]*max-height:\s*280px[\s\S]*overflow-y:\s*auto/.test(css),
    '下拉列表应限高可滚动',
  );
});

test('模型上下文长度：用户填写后不得被自动拉取覆盖（仅未填时补全）', () => {
  const fsLocal = require('fs');
  const pathLocal = require('path');
  const mainContent = readMainSource();
  const settingsJs = readAppParts('06b-settings');
  // 显式修改只同步当前默认条目，切换模型不再传播旧模型的容量。
  assert.ok(mainContent.includes('syncActiveEntry(settings, patch)'), '显式编辑应交由统一策略同步');
  assert.ok(
    !mainContent.includes('if (llm.maxContextLengthExplicit && Number(llm.maxContextLength) > 0)'),
    '投影不能覆盖其他模型容量',
  );
  // 自动补全：仅在非显式 + 空/默认值时执行
  assert.ok(
    settingsJs.includes('const ctxExplicit = s.llm.maxContextLengthExplicit === true'),
    '自动补全前应检查显式标记',
  );
  assert.ok(
    /!ctxExplicit\s*&&\s*\(!ctxEl\.value \|\| Number\(ctxEl\.value\) === 131072\)/.test(settingsJs),
    '显式填写后不应自动覆盖',
  );
  // 用户编辑：标记显式 + 同步池条目；清空则取消标记（允许后续自动拉取）
  assert.ok(settingsJs.includes('s.llm.maxContextLengthExplicit = true'), '用户填写后应标记显式值');
  assert.ok(
    /s\.llm\.maxContextLengthExplicit = true[\s\S]{0,400}active\.contextLength = val/.test(
      settingsJs,
    ),
    '用户填写应同步到池条目',
  );
  // 池编辑器：用户改过上下文长度后不再用元数据覆盖
  assert.ok(settingsJs.includes('_poolCtxTouched'), '池编辑器应跟踪用户是否手改上下文长度');
  assert.ok(
    /ctxEl && contextLength && !_poolCtxTouched && \(!ctxEl\.value \|\| Number\(ctxEl\.value\) === 131072\)/.test(
      settingsJs,
    ),
    '池编辑器自动补全应尊重用户输入',
  );
});

test('工具上下文 token 统计随工具开关变化（禁用工具必须显式为 false）', () => {
  const part = readAppParts('06a-tools');
  assert.ok(
    part.includes('Object.fromEntries(allDefs.map(t => [t.name, isEnabled(t.name)]))'),
    '启用状态映射应为每个工具写入 true/false',
  );
  assert.ok(
    !part.includes(
      'Object.fromEntries(allDefs.filter(t => isEnabled(t.name)).map(t => [t.name, true]))',
    ),
    '不应省略被禁用工具（getToolSchemas 只排除显式 false）',
  );
});

test('实时上下文占用：API 实测优先，估算加 ~ 前缀（圆环 / tooltip / 悬停弹窗共用）', () => {
  const fsLocal = require('fs');
  const pathLocal = require('path');
  const cmContent = fsLocal.readFileSync(
    pathLocal.join(__dirname, '../src/renderer/js/context-manager.js'),
    'utf-8',
  );
  assert.ok(cmContent.includes('getUsageBreakdown()'), 'ContextManager 应提供共用占用明细');
  assert.ok(
    /getUsageBreakdown\(\) \{[\s\S]*?\.\.\.stats,/.test(cmContent),
    '明细应复用 getStats 的真实基线字段',
  );
  const ring = readAppParts('03c-session-status');
  assert.ok(ring.includes('getUsageBreakdown()'), '圆环应使用真实基线明细');
  assert.ok(ring.includes("const pfx = exact ? '' : '~'"), '估算时数字应加 ~ 前缀');
  const zh = JSON.parse(
    fsLocal.readFileSync(pathLocal.join(__dirname, '../src/shared/locales/zh-CN.json'), 'utf-8'),
  );
  assert.ok(
    ring.includes("t('v3.ui.1077b854')") &&
      zh['v3.ui.1077b854'].includes('API 实测基线') &&
      ring.includes("t('v3.ui.38bea598')") &&
      zh['v3.ui.38bea598'].includes('估算（下一条回复后校准）'),
    'tooltip 应标注数据来源',
  );
  const popover = readAppParts('02-modes');
  assert.ok(popover.includes('getUsageBreakdown()'), '悬停弹窗应共用同一明细');
  assert.ok(
    popover.includes("t('panel.quantWorkbench.source')") &&
      zh['panel.quantWorkbench.source'] === '数据来源',
    '悬停弹窗应标注数据来源',
  );
  const wc = fsLocal.readFileSync(
    pathLocal.join(__dirname, '../src/main/web-control-service.ts'),
    'utf-8',
  );
  assert.ok(wc.includes("d.exact===false?'~':''"), 'Remote 客户端估算时应加 ~ 前缀');
});

test('SKILL.md 导入：除元数据外全部正文进 prompt（未知章节不截断）', () => {
  const vm = require('vm');
  const src = fs.readFileSync(
    require('path').join(__dirname, '../src/renderer/js/skill-parsers.js'),
    'utf-8',
  );
  const ctx = {
    getPathBasename: (p) => String(p).split('/').pop(),
    getPathDirname: (p) => String(p).split('/').slice(0, -1).join('/'),
    joinPath: (a, b) => `${a}/${b}`,
  };
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  const md = [
    '---',
    'name: 示例技能',
    'description: 元数据里的描述',
    '---',
    '# 示例技能',
    '',
    '这是一段正文介绍。',
    '',
    '## Instructions',
    '第一步……',
    '',
    '## Context',
    '一些背景知识。',
    '',
    '## Output Format',
    '### JSON',
    '{ "result": true }',
  ].join('\n');
  const skill = ctx.buildStandardSkillFromMarkdown('/skills/example/SKILL.md', md, []);
  assert.strictEqual(skill.name, '示例技能');
  assert.strictEqual(skill.description, '元数据里的描述');
  // 未知章节 Context/Output Format 与 ### 子标题都必须完整保留
  assert.ok(skill.prompt.includes('## Context'), 'prompt 缺少未知章节');
  assert.ok(skill.prompt.includes('一些背景知识。'), 'prompt 截断了 Context 内容');
  assert.ok(skill.prompt.includes('## Output Format'), 'prompt 缺少 Output Format');
  assert.ok(skill.prompt.includes('### JSON'), 'prompt 截断了 ### 子标题');
  assert.ok(skill.prompt.includes('{ "result": true }'), 'prompt 截断了示例内容');
  assert.ok(skill.prompt.includes('这是一段正文介绍。'), 'prompt 截断了 intro');
});

test('CSP should remain self-contained without external GeoGebra CDN', () => {
  const htmlContent = fs.readFileSync(
    require('path').join(__dirname, '../src/renderer/pages/index.html'),
    'utf-8',
  );
  const cspMatch = htmlContent.match(/Content-Security-P[^>]*content="([^"]+)"/);
  assert.ok(cspMatch, '未找到 CSP meta 标签');
  const csp = cspMatch[1];
  assert.ok(!csp.includes('https://www.geogebra.org'), 'CSP 不应依赖 www.geogebra.org');
  assert.ok(!csp.includes('ggb:'), 'CSP 不应再保留已移除的 ggb: 协议');
});

// ---- Test PCB-EDA ----
console.log('\nPCB-EDA:');

const path_ = require('path');
const Geo = require('../src/renderer/js/pcbeda/pcb-geometry.js');
const PCBModelT = require('../src/renderer/js/pcbeda/pcb-model.js');
const PCBFpT = require('../src/renderer/js/pcbeda/pcb-footprints.js');
const PCBSymT = require('../src/renderer/js/pcbeda/pcb-symbols.js');
const PCBGerberT = require('../src/renderer/js/pcbeda/pcb-gerber.js');
const PCBDrctT = require('../src/renderer/js/pcbeda/pcb-drc.js');
const PCBRouteT = require('../src/renderer/js/pcbeda/pcb-autorouter.js');
const PCBIoT = require('../src/renderer/js/pcbeda/pcb-io.js');

test('pcb-geometry: point/segment/polygon basics', () => {
  assert.strictEqual(Geo.dist(0, 0, 3, 4), 5);
  assert.ok(
    Geo.pointInPolygon(1, 1, [
      { x: 0, y: 0 },
      { x: 4, y: 0 },
      { x: 4, y: 4 },
      { x: 0, y: 4 },
    ]),
  );
  assert.ok(
    !Geo.pointInPolygon(5, 5, [
      { x: 0, y: 0 },
      { x: 4, y: 0 },
      { x: 4, y: 4 },
      { x: 0, y: 4 },
    ]),
  );
  const sp = Geo.snapRoutePoint(0, 0, 10, 3, '45');
  assert.ok(Math.abs(Math.atan2(sp.y, sp.x) % (Math.PI / 4)) < 1e-6 || Math.abs(sp.y) < 1e-6);
});

test('pcb-footprints: named + parametric generation', () => {
  const fp0805 = PCBFpT.generate('R_0805', {});
  assert.strictEqual(fp0805.pads.length, 2);
  assert.ok(fp0805.three.w > 0);
  const soic = PCBFpT.generate('SOIC_CUSTOM', { pins: 16, pitch: 1.27 });
  assert.strictEqual(soic.pads.length, 16);
  const dip = PCBFpT.generate('DIP_CUSTOM', { pins: 8, holeD: 0.9 });
  assert.strictEqual(dip.pads.length, 8);
  assert.ok(dip.pads[0].drill > 0);
  assert.ok(PCBFpT.list().length >= 60);
});

test('pcb-symbols: library + parametric IC/CONN', () => {
  assert.ok(PCBSymT.get('R').pins.length === 2);
  const ic = PCBSymT.get('IC', { left: ['VCC', 'D0'], right: ['GND', 'O0'] });
  assert.strictEqual(ic.pins.length, 4);
  const conn = PCBSymT.get('CONN', { pins: 6 });
  assert.strictEqual(conn.pins.length, 6);
});

function makeTestBoard() {
  const b = PCBModelT.newBoard('TestBoard', 40, 30, 2);
  PCBModelT.Board.addComponent(b, { ref: 'R1', value: '10k', footprint: 'R_0805', x: 10, y: 10 });
  PCBModelT.Board.addComponent(b, { ref: 'R2', value: '10k', footprint: 'R_0805', x: 25, y: 10 });
  PCBModelT.Board.addComponent(b, { ref: 'J1', value: '', footprint: 'HDR-1x4', x: 10, y: 22 });
  PCBModelT.Board.setPadNet(b, 'R1', '1', 'NET1');
  PCBModelT.Board.setPadNet(b, 'R2', '1', 'NET1');
  PCBModelT.Board.setPadNet(b, 'R1', '2', 'GND');
  PCBModelT.Board.setPadNet(b, 'J1', '1', 'GND');
  PCBModelT.Board.addTrace(b, {
    net: 'GND',
    layer: 'F.Cu',
    width: 0.3,
    pts: [
      { x: 9.05, y: 10 },
      { x: 5, y: 14 },
      { x: 10, y: 20.1 },
    ],
  });
  PCBModelT.Board.addVia(b, { net: 'GND', x: 6, y: 16, drill: 0.3, diameter: 0.6 });
  PCBModelT.Board.addZone(b, {
    net: 'GND',
    layer: 'F.Cu',
    pts: [
      { x: 2, y: 2 },
      { x: 38, y: 2 },
      { x: 38, y: 28 },
      { x: 2, y: 28 },
    ],
  });
  return b;
}

test('pcb-model: pads/nets/connectivity/ratsnest', () => {
  const b = makeTestBoard();
  const pads = PCBModelT.Board.allPads(b, PCBFpT);
  assert.strictEqual(pads.length, 2 + 2 + 4);
  const nets = PCBModelT.Board.netNames(b, PCBFpT);
  assert.ok(nets.includes('GND') && nets.includes('NET1'));
  const rats = PCBModelT.Board.ratsnest(b, PCBFpT);
  // NET1 (R1.1-R2.1) unrouted => at least one ratsnest line
  assert.ok(rats.some((l) => l.net === 'NET1'));
});

test('pcb-model: B 面镜像+旋转一致性（锁定当前约定，防止无意改语义）', () => {
  const mk = (rot, side, y) => {
    const b = PCBModelT.newBoard('Bside', 40, 30, 2);
    PCBModelT.Board.addComponent(b, {
      ref: 'R1',
      value: '10k',
      footprint: 'R_0805',
      x: 20,
      y,
      rot,
      side,
    });
    return PCBModelT.Board.allPads(b, PCBFpT)
      .filter((p) => p.ref === 'R1')
      .map((p) => ({ x: +(p.x - 20).toFixed(4), y: +(p.y - y).toFixed(4) }));
  };
  const key = (p) => p.x + ',' + p.y;
  const f0 = mk(0, 'F', 10),
    b0 = mk(0, 'B', 20),
    b90 = mk(90, 'B', 30);
  // B 面 rot=0 = F 面的 X 镜像
  assert.deepStrictEqual(
    b0.map(key).sort(),
    f0
      .map((p) => ({ x: -p.x, y: p.y }))
      .map(key)
      .sort(),
    'B 面 rot=0 应为 X 镜像',
  );
  // B 面 rot=90 = 镜像后按 +90° 旋转（当前约定；与 KiCad 的实机复核见 docs/CAD-EDA-审计与修复-2026-09.md B1）
  const rot90 = (p) => ({ x: +(-p.y).toFixed(4), y: +p.x.toFixed(4) });
  assert.deepStrictEqual(
    b90.map(key).sort(),
    b0.map(rot90).map(key).sort(),
    'B 面 rot=90 约定被改变',
  );
});

test('pcb-model: single-file + multi-file serialization roundtrip', () => {
  const doc = PCBModelT.Doc;
  doc.reset('RoundTrip', 50, 40, 2);
  doc.board().components.push({
    id: 'cmp_1',
    ref: 'U1',
    value: 'X',
    footprint: 'SOIC-8',
    params: {},
    x: 5,
    y: 5,
    rot: 90,
    side: 'F',
    locked: false,
    padNets: { 1: 'VCC' },
  });
  const single = JSON.parse(JSON.stringify(doc.toSingleFileJSON()));
  const multi = doc.toMultiFiles('rt');
  assert.strictEqual(multi.files.length, 2); // 1 sheet + 1 board
  const doc2 = PCBModelT.Doc;
  assert.ok(doc2.loadJSON(single).ok);
  assert.strictEqual(doc2.board().components[0].ref, 'U1');
  const fileContents = {};
  for (const f of multi.files) fileContents[f.name] = f.data;
  assert.ok(doc2.loadMultiFiles(multi.manifest, fileContents).ok);
  assert.strictEqual(doc2.board().components[0].padNets['1'], 'VCC');
  doc.reset('TestReset', 100, 80, 2);
});

test('pcb-gerber: RS-274X structure + zones (LP) + apertures', () => {
  const b = makeTestBoard();
  const files = PCBGerberT.exportAll(b, PCBFpT, 'test', { naming: 'jlc' });
  const names = files.map((f) => f.name);
  for (const need of [
    'test.gtl',
    'test.gbl',
    'test.gts',
    'test.gbs',
    'test.gto',
    'test.gko',
    'test-PTH.drl',
  ]) {
    assert.ok(names.includes(need), 'missing gerber file: ' + need);
  }
  const gtl = files.find((f) => f.name === 'test.gtl').content;
  assert.ok(gtl.includes('%FSLAX46Y46*%'), 'missing format statement');
  assert.ok(gtl.includes('%MOMM*%'), 'missing mm unit');
  assert.ok(gtl.includes('%ADD'), 'missing aperture definitions');
  assert.ok(gtl.includes('G36*'), 'zone region missing');
  assert.ok(gtl.includes('%LPC*%'), 'zone clearance polarity missing');
  assert.ok(gtl.includes('%AM'), 'thermal relief macro missing');
  assert.ok(gtl.trim().endsWith('M02*'), 'missing M02 end');
});

test('pcb-gerber: 规范符合性（%ADD 光圈号 / 宏参数 / 4.6 坐标位 / 区域配对）', () => {
  const b = makeTestBoard();
  const files = PCBGerberT.exportAll(b, PCBFpT, 'spec', { naming: 'jlc' });
  const gerbers = files.filter((f) => /\.(gtl|gbl|gts|gbs|gto|gbo|gtp|gbp|gko)$/i.test(f.name));
  assert.ok(gerbers.length >= 5, '应生成多层 Gerber');
  for (const f of gerbers) {
    const t = f.content;
    for (const m of t.matchAll(/%ADD([^*]*)\*%/g)) {
      assert.ok(/^\d+/.test(m[1]), f.name + ' 的 %ADD 光圈号非法: %ADD' + m[1].slice(0, 20));
    }
    const defs = new Set([...t.matchAll(/%ADD(\d+)/g)].map((m) => m[1]));
    for (const m of t.matchAll(/D(\d{2,})\*/g)) {
      const d = m[1];
      if (Number(d) >= 10) assert.ok(defs.has(d), f.name + ' 使用了未定义光圈 D' + d);
    }
    const fs2 = t.match(/%FSLAX(\d)(\d)Y\d\d\*%/);
    if (fs2) {
      let maxInt = 0;
      for (const m of t.matchAll(/X(-?\d+)Y(-?\d+)/g)) {
        maxInt = Math.max(maxInt, String(Math.floor(Math.abs(Number(m[1])) / 1e6)).length);
      }
      assert.ok(maxInt <= Number(fs2[1]), f.name + ' 坐标超出 FS 声明位数');
    }
    const g36 = (t.match(/G36\*/g) || []).length;
    const g37 = (t.match(/G37\*/g) || []).length;
    assert.strictEqual(g36, g37, f.name + ' G36/G37 不成对');
    for (const m of t.matchAll(/%ADD\d+([A-Za-z_][A-Za-z0-9_]*),([^*]*)\*%/g)) {
      assert.ok(!m[2].includes(','), f.name + ' 宏光圈参数应以 X 分隔: ' + m[1]);
    }
    for (const m of t.matchAll(/%AM([A-Za-z0-9_]+)\*([^*]*)\*%/g)) {
      if (/^7,/.test(m[2]))
        assert.strictEqual(m[2].split(',').length - 1, 5, f.name + ' thermal 宏参数个数错误');
    }
  }
});

test('pcb-gerber: Excellon 规范（FMAT,2 / G90 / G05 / T0 / 刀具表一致）', () => {
  const b = makeTestBoard();
  for (const plated of [true, false]) {
    const drl = PCBGerberT.emitDrill(b, plated);
    assert.ok(/^M48/m.test(drl), '缺 M48');
    assert.ok(/FMAT,2/.test(drl), '缺 FMAT,2');
    assert.ok(/^(METRIC|INCH)/m.test(drl), '缺单位');
    assert.ok(/^G90/m.test(drl), '缺 G90');
    assert.ok(/^G05/m.test(drl), '缺 G05');
    assert.ok(/^T0\s*$/m.test(drl), '缺 T0（刀具复位）');
    assert.ok(/M30/.test(drl), '缺 M30');
    const tools = new Set([...drl.matchAll(/^T(\d+)C([\d.]+)/gm)].map((m) => m[1]));
    for (const m of drl.matchAll(/^T(\d+)\s*$/gm)) {
      if (m[1] !== '0') assert.ok(tools.has(m[1]), '使用了未定义刀具 T' + m[1]);
    }
  }
});

test('pcb-gerber: Excellon drill with tool table', () => {
  const b = makeTestBoard();
  const drl = PCBGerberT.emitDrill(b, true);
  assert.ok(drl.startsWith('M48'), 'missing M48 header');
  assert.ok(drl.includes('METRIC,TZ'), 'missing metric declaration');
  assert.ok(/T\d+C0\.300/.test(drl), 'missing via tool 0.300');
  assert.ok(/T\d+C1\.000/.test(drl), 'missing header pin tool 1.000');
  assert.ok(drl.trim().endsWith('M30'), 'missing M30 end');
});

test('pcb-gerber: PnP/BOM 规范（Y 轴取反 / CSV 转义 / 分组键 / UTF-8 BOM）', () => {
  const b = PCBModelT.newBoard('PnP规范', 40, 30, 1);
  PCBModelT.Board.addComponent(b, { ref: 'U1', value: 'X,"Y"', footprint: 'SOIC-8', x: 5, y: 8 });
  PCBModelT.Board.addComponent(b, { ref: 'U2', value: 'A|B', footprint: 'R_0805', x: 12, y: 8 });
  PCBModelT.Board.addComponent(b, { ref: 'U3', value: 'A|B', footprint: 'R_0805', x: 20, y: 8 });
  const pnp = PCBGerberT.emitPnP(b);
  assert.ok(pnp.startsWith('\uFEFFDesignator'), 'PnP 应带 UTF-8 BOM 表头');
  const rows = pnp
    .replace(/^\uFEFF/, '')
    .split('\n')
    .filter(Boolean)
    .slice(1);
  assert.ok(
    rows.some((r) => r.includes('"X,""Y"""')),
    'PnP 值应 CSV 转义: ' + JSON.stringify(rows),
  );
  const rowU1 = rows.find((r) => r.startsWith('U1,'));
  assert.ok(rowU1 && rowU1.includes(',-8.000,'), 'PnP 的 Y 必须与 Gerber 一致（取反）: ' + rowU1);
  const bom = PCBGerberT.emitBOM(b);
  assert.ok(bom.startsWith('\uFEFFQuantity'), 'BOM 应带 UTF-8 BOM 表头');
  const lines = bom
    .replace(/^\uFEFF/, '')
    .trim()
    .split('\n')
    .slice(1);
  assert.ok(
    lines.some((l) => l.startsWith('2,') && l.includes('A|B')),
    'BOM 分组键不应被 | 破坏: ' + JSON.stringify(lines),
  );
});

testAsync('vm-ssh: forwardToHost 客户端断开后不产生未捕获异常（EPIPE 防护）', async () => {
  const { VmSsh } = require('../src/main/vm/vm-ssh');
  const net = require('net');
  const { PassThrough } = require('stream');
  // 最小实例：绕过真实 SSH，直接注入受控的 forwardOut 流
  const inst = Object.create(VmSsh.prototype);
  inst._forwards = new Set();
  inst.client = {
    forwardOut: (_sh, _sp, _dh, _dp, cb) => {
      const st = new PassThrough();
      cb(null, st);
      // 模拟：本地客户端断开后，guest 侧仍在推数据（旧实现在这里 sock.write EPIPE → 未捕获异常）
      setTimeout(() => {
        try {
          st.write('GUEST-DATA-AFTER-CLIENT-GONE');
        } catch {
          /* ignore */
        }
      }, 30);
      return true;
    },
  };
  let uncaught = null;
  const onUncaught = (e) => {
    uncaught = e;
  };
  process.once('uncaughtException', onUncaught);
  try {
    const entry = await inst.forwardToHost(5900);
    const sock = net.connect(entry.hostPort, '127.0.0.1');
    await new Promise((res, rej) => {
      sock.once('connect', res);
      sock.once('error', rej);
    });
    sock.destroy(); // 客户端断开
    await new Promise((r) => setTimeout(r, 200));
    entry.close();
  } finally {
    process.removeListener('uncaughtException', onUncaught);
  }
  assert.strictEqual(
    uncaught,
    null,
    'forward 错误不应冒泡为未捕获异常：' + (uncaught && uncaught.message),
  );
});

test('vm-tools: CAD/EDA 文件通道纳入 VM 路由（运行位置=虚拟机时写盘落虚拟机）', () => {
  const VMT = require('../src/main/vm/vm-tools.js');
  const expect = {
    'cipypcad:saveProject': 'writeFile',
    'cipypcad:loadProject': 'read',
    'cipypcad:exportDxf': 'writeFile',
    'cipypcad:exportImage': 'writeFile',
    'pcbeda:saveProject': 'writeDirOf',
    'pcbeda:loadProject': 'read',
    'pcbeda:exportFiles': 'writeDir',
    'pcbeda:writeFile': 'writeFile',
    'pcbeda:writeFileBase64': 'writeFile',
    'pcbeda:exportGerber': 'writeDir',
    'pcbeda:exportTextFile': 'writeFile',
    'pcbeda:importFile': 'read',
  };
  for (const [ch, kind] of Object.entries(expect)) {
    assert.ok(VMT.ROUTE_CHANNELS.has(ch), ch + ' 必须纳入 VM 路由（否则 VM 模式下直写宿主）');
    const route = VMT.TOOL_ROUTES[ch];
    assert.ok(
      route && Array.isArray(route[kind]) && route[kind].length,
      ch + ' 缺少 ' + kind + ' 索引',
    );
  }
});

test('pcb-gerber: stroke font + IPC356 + PnP + BOM', () => {
  const segs = PCBGerberT.textToSegments('R1', 0, 0, 1.2, 0, 'left');
  assert.ok(segs.length > 5);
  const b = makeTestBoard();
  const ipc = PCBGerberT.emitIPC356(b);
  assert.ok(ipc.includes('GND'), 'IPC356 missing net');
  const pnp = PCBGerberT.emitPnP(b);
  assert.ok(pnp.includes('R1'), 'PnP missing R1');
  const bom = PCBGerberT.emitBOM(b);
  assert.ok(bom.includes('2'), 'BOM should group 2x R_0805/10k');
});

test('pcb-drc: detects clearance + unrouted', () => {
  const b = makeTestBoard();
  // add a via of another net right next to R1 pad (clearance violation)
  PCBModelT.Board.addVia(b, { net: 'NET2', x: 10.95, y: 10, drill: 0.3, diameter: 0.6 });
  const errs = PCBDrctT.PCBDrc.run(b, PCBFpT);
  assert.ok(
    errs.some((e) => e.type === 'clearance'),
    'should detect clearance error',
  );
  assert.ok(
    errs.some((e) => e.type === 'unrouted'),
    'should detect unrouted net',
  );
});

test('pcb-autorouter: routes a simple net', () => {
  const b = PCBModelT.newBoard('AR', 30, 20, 2);
  PCBModelT.Board.addComponent(b, { ref: 'TP1', footprint: 'TP-TH', x: 5, y: 10 });
  PCBModelT.Board.addComponent(b, { ref: 'TP2', footprint: 'TP-TH', x: 25, y: 10 });
  PCBModelT.Board.setPadNet(b, 'TP1', '1', 'N1');
  PCBModelT.Board.setPadNet(b, 'TP2', '1', 'N1');
  const res = PCBRouteT.autoroute(b, PCBFpT, {});
  assert.ok(res.ok, 'autorouter failed: ' + (res.error || ''));
  assert.ok(res.routed >= 1, 'should route at least 1 connection');
  assert.ok(res.traces.length >= 1, 'should produce traces');
});

test('pcb-autorouter: L 形路径终点必须落在焊盘上（45° 优化不丢终点）', () => {
  const b = PCBModelT.newBoard('AR-L', 30, 20, 2);
  PCBModelT.Board.addComponent(b, { ref: 'TP1', footprint: 'TP-TH', x: 5, y: 10 });
  PCBModelT.Board.addComponent(b, { ref: 'TP2', footprint: 'TP-TH', x: 25, y: 20 });
  PCBModelT.Board.setPadNet(b, 'TP1', '1', 'N1');
  PCBModelT.Board.setPadNet(b, 'TP2', '1', 'N1');
  const res = PCBRouteT.autoroute(b, PCBFpT, {});
  assert.ok(res.ok && res.traces.length >= 1, 'autoroute failed');
  const pads = PCBModelT.Board.allPads(b, PCBFpT);
  const nearPad = (pt) => Math.min(...pads.map((p) => Math.hypot(p.x - pt.x, p.y - pt.y)));
  for (const tr of res.traces) {
    const first = tr.pts[0],
      last = tr.pts[tr.pts.length - 1];
    assert.ok(nearPad(first) < 1.0, 'trace start not on pad: ' + nearPad(first).toFixed(3));
    assert.ok(nearPad(last) < 1.0, 'trace end not on pad: ' + nearPad(last).toFixed(3));
  }
});

test('pcb-autorouter: 多网络同步布线（静态阻挡逐网重建，全部布通）', () => {
  const b = PCBModelT.newBoard('AR-M', 40, 30, 2);
  const defs = [
    ['TP1', 5, 8, 'A'],
    ['TP2', 35, 8, 'A'],
    ['TP3', 5, 22, 'B'],
    ['TP4', 35, 22, 'B'],
  ];
  for (const [ref, x, y] of defs)
    PCBModelT.Board.addComponent(b, { ref, footprint: 'TP-TH', x, y });
  for (const [ref, , , net] of defs) PCBModelT.Board.setPadNet(b, ref, '1', net);
  const res = PCBRouteT.autoroute(b, PCBFpT, {});
  assert.ok(res.ok, 'autoroute failed: ' + (res.error || ''));
  assert.strictEqual(
    res.failed,
    0,
    'both nets must route, failedNets=' + JSON.stringify(res.failedNets || []),
  );
  assert.ok(res.routed >= 2, 'routed=' + res.routed);
});

testAsync('pcb-autorouter: autorouteAsync 写板契约（writesBoard=true，板上只写一次）', async () => {
  const b = PCBModelT.newBoard('AR-A', 40, 30, 2);
  const defs = [
    ['TP1', 5, 8, 'A'],
    ['TP2', 35, 8, 'A'],
    ['TP3', 5, 22, 'B'],
    ['TP4', 35, 22, 'B'],
  ];
  for (const [ref, x, y] of defs)
    PCBModelT.Board.addComponent(b, { ref, footprint: 'TP-TH', x, y });
  for (const [ref, , , net] of defs) PCBModelT.Board.setPadNet(b, ref, '1', net);
  const before = b.traces.length;
  const res = await PCBRouteT.autorouteAsync(b, PCBFpT, {});
  assert.ok(res.ok, 'autorouteAsync failed');
  assert.strictEqual(res.writesBoard, true, 'async 版必须声明已写板（调用方才能跳过二次写入）');
  assert.strictEqual(
    b.traces.length,
    before + res.traces.length,
    '板上走线数必须等于返回数（只写一次）',
  );
});

test('pcb-drc: 增量过孔间距（新孔 vs 旧孔，对称判定）', () => {
  const b = PCBModelT.newBoard('DRC-VIA', 40, 30, 2);
  PCBModelT.Board.addVia(b, { net: 'A', x: 10, y: 10, drill: 0.3, diameter: 0.6 });
  const idx = PCBDrctT.DrcIndex.create();
  idx.run(b, PCBFpT); // 基线：此时板上无违规
  const v2 = PCBModelT.Board.addVia(b, { net: 'B', x: 10.3, y: 10, drill: 0.3, diameter: 0.6 });
  const delta = idx.runIncremental(b, PCBFpT, ['via:' + v2.id]);
  const added = (delta.added || []).filter((e) => e.type === 'clearance');
  assert.ok(added.length >= 1, '增量 DRC 必须检出新增过孔与已有过孔的间距违规');
});

test('pcb-io: kicad_pcb export/import roundtrip', () => {
  const b = makeTestBoard();
  const text = PCBIoT.exportKicadPcb(b, PCBFpT);
  assert.ok(text.startsWith('(kicad_pcb'), 'not a kicad_pcb');
  assert.ok(text.includes('(segment'), 'missing segments');
  assert.ok(text.includes('(footprint'), 'missing footprints');
  const r = PCBIoT.importKicadPcb(text, PCBFpT, 'RT');
  assert.ok(r.ok, 're-import failed: ' + (r.error || ''));
  assert.strictEqual(r.board.components.length, 3);
  assert.ok(r.board.traces.length >= 1);
  assert.strictEqual(r.board.components.find((c) => c.ref === 'R1').padNets['1'], 'NET1');
});

test('pcb-io: kicad netlist export/import + csv import', () => {
  const b = makeTestBoard();
  const net = PCBIoT.exportKiCadNetlist(b);
  const parsed = PCBIoT.importKiCadNetlist(net);
  assert.ok(parsed.nets.some((n) => n.name === 'GND'));
  const csv = PCBIoT.importCSVNetlist('Ref,Pad,Net\nU1,1,VCC\nU1,2,GND\nR1,1,VCC');
  assert.strictEqual(csv.nets.length, 2);
  assert.ok(csv.nets.find((n) => n.name === 'VCC').pads.includes('U1.1'));
});

test('pcb-io: detectAndImport dispatches formats', () => {
  assert.strictEqual(
    PCBIoT.detectAndImport('a.kicad_pcb', '(kicad_pcb (version 20221018) (generator "x"))').type,
    'kicad_pcb',
  );
  assert.strictEqual(PCBIoT.detectAndImport('a.csv', 'Ref,Pad,Net\nR1,1,GND').type, 'csv_netlist');
  assert.strictEqual(
    PCBIoT.detectAndImport('a.cipypcb', '{"kind":"cibyp-pcb-project"}').type,
    'json',
  );
});

test('PCB-EDA: main process registers pcbeda IPC channels', () => {
  for (const ch of [
    'pcbeda:open',
    'pcbeda:runCommand',
    'pcbeda:saveProject',
    'pcbeda:loadProject',
    'pcbeda:exportFiles',
    'pcbeda:exportGerber',
    'pcbeda:exportTextFile',
    'pcbeda:importFile',
    'pcbeda:confirmClose',
    'pcbeda:close-requested',
  ]) {
    assert.ok(mainContent.includes(ch), 'missing IPC channel: ' + ch);
  }
});

test('PCB-EDA: preload exposes pcb APIs (main + sub window)', () => {
  for (const api of [
    'openPcbEda',
    'pcbRunCommand',
    'pcbExportGerber',
    'pcbExportTextFile',
    'pcbImportFile',
  ]) {
    assert.ok(preloadContent.includes(api), 'main preload missing: ' + api);
  }
  const subPreload = fs.readFileSync(
    path_.join(__dirname, '../src/preload/pcbeda-preload.ts'),
    'utf-8',
  );
  for (const api of [
    'saveProject',
    'exportFiles',
    'writeFileBase64',
    'onCloseRequested',
    'importFileDialog',
  ]) {
    assert.ok(subPreload.includes(api), 'pcbeda preload missing: ' + api);
  }
});

test('PCB-EDA: tools registered in tools-def.js', () => {
  const toolsContent = fs.readFileSync(
    path_.join(__dirname, '../src/renderer/js/tools-def.js'),
    'utf-8',
  );
  for (const t of [
    'pcbProject',
    'pcbSchematic',
    'pcbBoard',
    'exportGerber',
    'autoroute',
    'sync',
    'runDRC',
  ]) {
    assert.ok(toolsContent.includes("'" + t + "'"), 'tools-def missing: ' + t);
  }
  assert.ok(toolsContent.includes("'PCB-EDA'"), 'missing PCB-EDA category');
});

test('PCB-EDA: agent.js routes pcb tools + prompt section', () => {
  const agentContent2 = fs.readFileSync(
    path_.join(__dirname, '../src/renderer/js/agent.js'),
    'utf-8',
  );
  for (const c of [
    "case 'initPcbEda'",
    "case 'pcbExportGerber'",
    "case 'pcbAutoroute'",
    "case 'pcbSchSync'",
    "case 'pcbProject'",
    "case 'pcbSchematic'",
    "case 'pcbBoard'",
  ]) {
    assert.ok(agentContent2.includes(c), 'agent.js missing route: ' + c);
  }
  const toolsDef = fs.readFileSync(
    path_.join(__dirname, '../src/renderer/js/tools-def.js'),
    'utf-8',
  );
  assert.ok(
    toolsDef.includes('pcbProject') && /newProject[\s\S]*save/.test(toolsDef),
    'pcbProject description missing workflow',
  );
});

test('PCB-EDA: sub-app page + css exist with CSP', () => {
  const html = fs.readFileSync(path_.join(__dirname, '../src/renderer/pages/pcbeda.html'), 'utf-8');
  assert.ok(html.includes('pcbeda/pcb-gerber.js'), 'page missing gerber script');
  assert.ok(html.includes('Content-Security-Policy'), 'page missing CSP');
  assert.ok(
    fs.existsSync(path_.join(__dirname, '../src/renderer/css/pcbeda.css')),
    'missing pcbeda.css',
  );
  assert.ok(
    fs.existsSync(path_.join(__dirname, '../src/renderer/js/pcbeda.js')),
    'missing pcbeda.js bootstrap',
  );
});

// ---- Test stripThinkingTags (reasoning filter) ----
console.log('\nstripThinkingTags (reasoning filter):');

// Load the function by evaluating the relevant part of i18n.js
// We can't require() the browser file directly, so extract stripThinkingTags
const i18nSrc = fs.readFileSync(path_.join(__dirname, '../src/renderer/js/i18n.js'), 'utf-8');
const stripMatch = i18nSrc.match(/function stripThinkingTags\(text\)\s*\{[\s\S]*?^}/m);
assert.ok(stripMatch, 'stripThinkingTags function not found in i18n.js');
const stripThinkingTags = new Function(stripMatch[0] + '\nreturn stripThinkingTags;')();

test('strips paired <reasoning> tags', () => {
  const input = '<reasoning>Let me think about this carefully.\nThe answer is yes.</reasoning>是';
  const result = stripThinkingTags(input);
  assert.strictEqual(result, '是', `expected "是", got "${result}"`);
});

test('strips paired <think> tags', () => {
  const input = '<think>internal monologue</think>否';
  const result = stripThinkingTags(input);
  assert.strictEqual(result, '否');
});

test('strips paired <reasoning_content> tags', () => {
  const input = '<reasoning_content>deep thoughts here</reasoning_content>这个字是"花"';
  const result = stripThinkingTags(input);
  assert.strictEqual(result, '这个字是"花"');
});

test('strips paired <thought> tags', () => {
  const input = '<thought>hmm</thought>answer here';
  const result = stripThinkingTags(input);
  assert.strictEqual(result, 'answer here');
});

test('strips paired <reflection> tags', () => {
  const input = '<reflection>self-check</reflection>final answer';
  const result = stripThinkingTags(input);
  assert.strictEqual(result, 'final answer');
});

test('strips unclosed <reasoning> tag to end of string', () => {
  const input = '是\n<reasoning>oops I forgot to close this tag';
  const result = stripThinkingTags(input);
  assert.strictEqual(result, '是\n');
});

test('strips unclosed <think> tag to end of string', () => {
  const input = 'answer<think>still thinking...';
  const result = stripThinkingTags(input);
  assert.strictEqual(result, 'answer');
});

test('preserves content when no thinking tags present', () => {
  const input = '这是一个正常的回答，没有任何思考标签。';
  const result = stripThinkingTags(input);
  assert.strictEqual(result, input);
});

test('handles multiple paired tags', () => {
  const input =
    '<reasoning>first thought</reasoning>middle text<thought>second thought</thought>end';
  const result = stripThinkingTags(input);
  assert.strictEqual(result, 'middle textend');
});

test('handles case-insensitive tags', () => {
  const input = '<REASONING>uppercase thinking</REASONING>answer';
  const result = stripThinkingTags(input);
  assert.strictEqual(result, 'answer');
});

test('handles tags with attributes', () => {
  const input = '<reasoning type="deep">thinking with attrs</reasoning>result';
  const result = stripThinkingTags(input);
  assert.strictEqual(result, 'result');
});

test('handles multiline thinking content', () => {
  const input = '<reasoning>\nLine 1\nLine 2\nLine 3\n</reasoning>\nactual answer';
  const result = stripThinkingTags(input);
  assert.strictEqual(result.trim(), 'actual answer');
});

test('returns input as-is for null/undefined', () => {
  assert.strictEqual(stripThinkingTags(null), null);
  assert.strictEqual(stripThinkingTags(undefined), undefined);
  assert.strictEqual(stripThinkingTags(123), 123);
});

test('returns empty string for empty string', () => {
  assert.strictEqual(stripThinkingTags(''), '');
});

test('does NOT destroy content after tag (bug regression)', () => {
  // The OLD broken regex used [\s\S]*$ which ate everything after an opening tag
  // The NEW regex only eats to end of string for UNCLOSED tags
  const input = '<reasoning>thinking</reasoning>\nThe real answer is here.';
  const result = stripThinkingTags(input);
  assert.ok(result.includes('The real answer is here.'), 'content after closed tag was destroyed');
});

// ---- Test parseLLMResponse does NOT merge reasoning into content ----
console.log('\nparseLLMResponse (reasoning not leaked into content):');

// Exercise the real parser and its shared reasoning adapter.
const { parseLLMResponse } = require('../src/main/llm-providers.js');

test('does NOT copy reasoning_content into content when content is empty', () => {
  const data = {
    choices: [
      {
        message: {
          content: null,
          reasoning_content:
            'This is my internal thinking process that should NOT appear as the answer.',
        },
      },
    ],
  };
  const result = parseLLMResponse(data, 'openai');
  assert.strictEqual(
    result.choices[0].message.content,
    null,
    'content should remain null, not be filled with reasoning',
  );
  assert.strictEqual(
    result.choices[0].message.reasoning,
    'This is my internal thinking process that should NOT appear as the answer.',
    'reasoning should be populated for UI',
  );
});

test('preserves content when both content and reasoning_content exist', () => {
  const data = {
    choices: [
      {
        message: {
          content: 'The final answer is 42.',
          reasoning_content: 'Let me think step by step...',
        },
      },
    ],
  };
  const result = parseLLMResponse(data, 'openai');
  assert.strictEqual(result.choices[0].message.content, 'The final answer is 42.');
  assert.strictEqual(result.choices[0].message.reasoning, 'Let me think step by step...');
});

test('preserves empty content string when reasoning_content exists', () => {
  const data = {
    choices: [
      {
        message: {
          content: '',
          reasoning_content: 'Internal reasoning',
        },
      },
    ],
  };
  const result = parseLLMResponse(data, 'openai');
  assert.strictEqual(result.choices[0].message.content, '', 'content should remain empty');
  assert.strictEqual(result.choices[0].message.reasoning, 'Internal reasoning');
});

test('handles missing reasoning_content gracefully', () => {
  const data = {
    choices: [
      {
        message: { content: 'Just an answer.' },
      },
    ],
  };
  const result = parseLLMResponse(data, 'openai');
  assert.strictEqual(result.choices[0].message.content, 'Just an answer.');
  assert.ok(!result.choices[0].message.reasoning, 'missing reasoning must remain empty');
});

test('handles reasoning field (not reasoning_content)', () => {
  const data = {
    choices: [
      {
        message: {
          content: 'Final answer.',
          reasoning: 'My reasoning process.',
        },
      },
    ],
  };
  const result = parseLLMResponse(data, 'openai');
  assert.strictEqual(result.choices[0].message.content, 'Final answer.');
  assert.strictEqual(result.choices[0].message.reasoning, 'My reasoning process.');
});

// ---- Real LLM Integration Test (reads actual AI config from settings.json) ----
console.log('\nReal LLM Integration (live API call):');

const os = require('os');
const LLMProviders = require('../src/main/llm-providers.js');

// 定位 settings.json
const settingsDir = process.env.APPDATA
  ? require('path').join(process.env.APPDATA, 'could-i-be-your-partner', 'data')
  : require('path').join(os.homedir(), '.config', 'could-i-be-your-partner', 'data');
const settingsFile = require('path').join(settingsDir, 'settings.json');

let liveLLMConfig = null;
try {
  const rawSettings = JSON.parse(fs.readFileSync(settingsFile, 'utf-8'));
  liveLLMConfig = rawSettings.llm || null;
} catch {
  /* settings not found */
}

// 异步测试辅助：返回 Promise，resolve(true) 表示通过
async function runLiveLLMTests() {
  if (!process.argv.includes('--live')) {
    console.log('  SKIP: 在线模型测试默认关闭；使用 npm run test:live 显式启用');
    return;
  }
  if (!liveLLMConfig) {
    console.log('  SKIP: 未找到 AI 配置 (settings.json)，跳过真实 LLM 测试');
    return;
  }
  if (
    liveLLMConfig.provider === 'opencode-zen' &&
    !liveLLMConfig.zenApiKey &&
    !liveLLMConfig.apiKey
  ) {
    console.log('  SKIP: OpenCode Zen 未配置任何 Key，跳过真实 LLM 测试');
    return;
  }
  if (
    liveLLMConfig.provider !== 'opencode-zen' &&
    (!liveLLMConfig.apiUrl || !liveLLMConfig.apiKey)
  ) {
    console.log('  SKIP: LLM 未配置 apiUrl/apiKey，跳过真实 LLM 测试');
    return;
  }

  console.log(`  使用模型: ${liveLLMConfig.model} (provider: ${liveLLMConfig.provider})`);

  // 构建一个简单 prompt，要求模型只回复一个字
  const testMessages = [
    { role: 'system', content: '你只能回复一个汉字"是"，不要加任何其他内容、解释或思考。' },
    { role: 'user', content: '请回复。' },
  ];

  // 测试1: 游戏场景（不传 max_tokens，用用户配置的 maxResponseTokens；不传 reasoningEffort 避免被 API 拒绝）
  async function testReasoningOff() {
    const llm = { ...liveLLMConfig };
    const req = LLMProviders.buildLLMRequest(llm, {
      messages: testMessages,
      temperature: 0.0,
      // 不传 max_tokens，让 main.js 用 llm.maxResponseTokens
      // 不传 reasoningEffort，让模型用默认行为（reasoningEffort='off' 会被某些 API 拒绝）
      stream: false,
    });

    const resp = await fetch(req.url, {
      method: 'POST',
      headers: req.headers,
      body: JSON.stringify(req.body),
    });

    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}: ${await resp.text()}`);
    }

    // 匿名 Zen 免费池强制流式：非流式测试调用需把 SSE 聚合为 JSON
    const rawData = (resp.headers.get('content-type') || '').includes('text/event-stream')
      ? llmRetry.aggregateSSEToJSON(await resp.text(), req.transport)
      : await resp.json();
    if (rawData.error) {
      throw new Error(`API error: ${rawData.error.message || JSON.stringify(rawData.error)}`);
    }

    const data = LLMProviders.parseLLMResponse(rawData, req.transport);
    const msg = data?.choices?.[0]?.message;
    if (!msg) throw new Error('响应缺少 message 字段');

    const content = (msg.content || '').trim();
    const reasoning = (msg.reasoning || msg.reasoning_content || '').trim();

    // content 不应为空
    if (!content) {
      throw new Error(
        `content 为空 (reasoning 长度=${reasoning.length})。maxResponseTokens=${llm.maxResponseTokens}, model=${llm.model}`,
      );
    }

    // content 不应包含思考标签
    const thinkingPatterns = [
      /<reasoning[\s>]/i,
      /<reasoning_content[\s>]/i,
      /<thought[\s>]/i,
      /<reflection[\s>]/i,
      /<think[\s>]/i,
    ];
    for (const p of thinkingPatterns) {
      if (p.test(content)) {
        throw new Error(
          `content 包含思考标签: ${p.source}。content 前100字: ${content.substring(0, 100)}`,
        );
      }
    }

    // content 不应该是长篇大论（期望只回复"是"）
    if (content.length > 200) {
      throw new Error(
        `content 过长 (${content.length} 字)，可能包含思考过程。前100字: ${content.substring(0, 100)}`,
      );
    }

    console.log(
      `  PASS: 游戏场景(无reasoningEffort) → content="${content.substring(0, 50)}" (len=${content.length}), reasoning=${reasoning ? `有(${reasoning.length}字)` : '无'}`,
    );
    passed++;
  }

  // 测试2: 默认 reasoningEffort（用户全局设置）时 content 也不含思考标签
  async function testDefaultReasoning() {
    const llm = { ...liveLLMConfig };
    const req = LLMProviders.buildLLMRequest(llm, {
      messages: testMessages,
      temperature: 0.0,
      max_tokens: 200,
      stream: false,
      // 不传 reasoningEffort，使用用户全局设置
    });

    const resp = await fetch(req.url, {
      method: 'POST',
      headers: req.headers,
      body: JSON.stringify(req.body),
    });

    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}: ${await resp.text()}`);
    }

    // 匿名 Zen 免费池强制流式：非流式测试调用需把 SSE 聚合为 JSON
    const rawData = (resp.headers.get('content-type') || '').includes('text/event-stream')
      ? llmRetry.aggregateSSEToJSON(await resp.text(), req.transport)
      : await resp.json();
    if (rawData.error) {
      throw new Error(`API error: ${rawData.error.message || JSON.stringify(rawData.error)}`);
    }

    const data = LLMProviders.parseLLMResponse(rawData, req.transport);
    const msg = data?.choices?.[0]?.message;
    if (!msg) throw new Error('响应缺少 message 字段');

    const content = (msg.content || '').trim();
    const reasoning = (msg.reasoning || msg.reasoning_content || '').trim();

    // content 不应包含思考标签（即使模型思考了，parseLLMResponse 也不应把 reasoning 合并到 content）
    const thinkingPatterns = [
      /<reasoning[\s>]/i,
      /<reasoning_content[\s>]/i,
      /<thought[\s>]/i,
      /<reflection[\s>]/i,
      /<think[\s>]/i,
    ];
    for (const p of thinkingPatterns) {
      if (p.test(content)) {
        throw new Error(
          `content 包含思考标签: ${p.source}。content 前100字: ${content.substring(0, 100)}`,
        );
      }
    }

    // 如果有 reasoning，验证它没有泄漏到 content
    if (reasoning && content === reasoning) {
      throw new Error('content 与 reasoning 完全相同 — reasoning 泄漏到了 content');
    }

    console.log(
      `  PASS: 默认 reasoningEffort → content="${content.substring(0, 50)}" (len=${content.length}), reasoning=${reasoning ? `有(${reasoning.length}字)` : '无'}`,
    );
    passed++;
  }

  // 测试3: 模拟游戏场景 — 让模型选定一个人物
  async function testGameScenario() {
    const llm = { ...liveLLMConfig };
    const sys = `你在玩"是否猜人物"游戏，需要选定一个人物让玩家来猜。
要求：
1. 选择一个广为人知的历史人物
2. 第一行输出人物姓名
3. 第二行起用一句话简短介绍
格式：
姓名
简介`;
    const req = LLMProviders.buildLLMRequest(llm, {
      messages: [
        { role: 'system', content: sys },
        { role: 'user', content: '请选定一个历史人物。' },
      ],
      temperature: 0.9,
      // 不传 max_tokens，用用户配置的 maxResponseTokens
      // 不传 reasoningEffort，避免 'off' 被 API 拒绝
      stream: false,
    });

    const resp = await fetch(req.url, {
      method: 'POST',
      headers: req.headers,
      body: JSON.stringify(req.body),
    });

    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}: ${await resp.text()}`);
    }

    // 匿名 Zen 免费池强制流式：非流式测试调用需把 SSE 聚合为 JSON
    const rawData = (resp.headers.get('content-type') || '').includes('text/event-stream')
      ? llmRetry.aggregateSSEToJSON(await resp.text(), req.transport)
      : await resp.json();
    if (rawData.error) {
      throw new Error(`API error: ${rawData.error.message || JSON.stringify(rawData.error)}`);
    }

    const data = LLMProviders.parseLLMResponse(rawData, req.transport);
    const msg = data?.choices?.[0]?.message;
    if (!msg) throw new Error('响应缺少 message 字段');

    let content = (msg.content || '').trim();
    if (!content) {
      throw new Error('游戏场景 content 为空 — AI 无法选定人物');
    }

    // 应用 stripThinkingTags（与游戏代码一致）
    content = stripThinkingTags(content);
    content = content
      .replace(/^```[\w]*\n?/gm, '')
      .replace(/```$/gm, '')
      .trim();

    if (!content) {
      throw new Error('stripThinkingTags 后 content 为空');
    }

    const lines = content
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) {
      throw new Error('解析后无有效行');
    }

    // 第一行应该是人物姓名（不是思考过程）
    const name = lines[0];
    if (name.length > 50) {
      throw new Error(`姓名过长 (${name.length})，可能包含思考过程: ${name.substring(0, 80)}`);
    }

    // 不应包含思考标签
    const thinkingPatterns = [
      /<reasoning[\s>]/i,
      /<reasoning_content[\s>]/i,
      /<thought[\s>]/i,
      /<reflection[\s>]/i,
      /<think[\s>]/i,
    ];
    for (const p of thinkingPatterns) {
      if (p.test(name)) {
        throw new Error(`姓名包含思考标签: ${p.source}`);
      }
    }

    console.log(`  PASS: 游戏场景 → 人物="${name}", 简介="${(lines[1] || '').substring(0, 50)}"`);
    passed++;
  }

  try {
    await testReasoningOff();
  } catch (e) {
    console.log(`  FAIL: reasoningEffort='off' 测试 - ${e.message}`);
    failed++;
  }

  try {
    await testDefaultReasoning();
  } catch (e) {
    console.log(`  FAIL: 默认 reasoningEffort 测试 - ${e.message}`);
    failed++;
  }

  try {
    await testGameScenario();
  } catch (e) {
    console.log(`  FAIL: 游戏场景测试 - ${e.message}`);
    failed++;
  }
}

// ---- Update Checker (GitHub Releases) ----
console.log('\nUpdate Checker (GitHub Releases):');
const updateChecker = require('../src/main/update-checker');

test('compareVersions: 基本 semver 排序', () => {
  assert.strictEqual(updateChecker.compareVersions('1.6.0', '1.7.0'), -1);
  assert.strictEqual(updateChecker.compareVersions('1.7.0', '1.7.0'), 0);
  assert.strictEqual(updateChecker.compareVersions('1.7.1', '1.7.0'), 1);
  assert.strictEqual(updateChecker.compareVersions('2.0.0', '1.99.99'), 1);
});

test('compareVersions: 正式版 > pre-release；pre-release 数值段按数值比较', () => {
  assert.strictEqual(updateChecker.compareVersions('1.7.0', '1.7.0-alpha.33'), 1);
  assert.strictEqual(updateChecker.compareVersions('1.7.0-alpha.33', '1.7.0-alpha.32'), 1);
  assert.strictEqual(updateChecker.compareVersions('1.7.0-alpha.2', '1.7.0-alpha.10'), -1);
  assert.strictEqual(updateChecker.compareVersions('1.7.0-alpha', '1.7.0-alpha.1'), -1);
});

test('compareVersions: build metadata（+hash）忽略', () => {
  assert.strictEqual(updateChecker.compareVersions('1.7.0-alpha.32+9f7f7fb', '1.7.0-alpha.32'), 0);
  assert.strictEqual(updateChecker.compareVersions('v1.7.0', '1.7.0'), 0);
});

test('parseVersion: 非法版本返回 null', () => {
  assert.strictEqual(updateChecker.parseVersion('abc'), null);
  assert.strictEqual(updateChecker.parseVersion(''), null);
  assert.strictEqual(updateChecker.parseVersion('1.7'), null);
});

test('pickLatestRelease: 过滤 draft，取 semver 最大（含 pre-release）', () => {
  const releases = [
    {
      tag_name: 'v1.6.0',
      draft: false,
      prerelease: false,
      html_url: 'u1',
      body: 'b1',
      published_at: '2026-01-01T00:00:00Z',
    },
    {
      tag_name: 'v1.7.0-alpha.33',
      draft: true,
      prerelease: true,
      html_url: 'u2',
      body: 'b2',
      published_at: '2026-02-01T00:00:00Z',
    },
    {
      tag_name: 'v1.7.0-alpha.32',
      draft: false,
      prerelease: true,
      html_url: 'u3',
      body: 'b3',
      published_at: '2026-01-15T00:00:00Z',
    },
  ];
  const latest = updateChecker.pickLatestRelease(releases);
  assert.ok(latest, '应返回最新 release');
  assert.strictEqual(latest.tagName, 'v1.7.0-alpha.32');
  assert.strictEqual(latest.htmlUrl, 'u3');
  assert.strictEqual(latest.body, 'b3');
});

test('pickLatestRelease: 更新通道 stable 跳过 pre-release，all 包含', () => {
  const releases = [
    {
      tag_name: 'v1.7.0',
      draft: false,
      prerelease: false,
      html_url: 's1',
      body: 's1',
      published_at: '2026-03-01T00:00:00Z',
    },
    {
      tag_name: 'v1.8.0-alpha.20',
      draft: false,
      prerelease: true,
      html_url: 'a1',
      body: 'a1',
      published_at: '2026-04-01T00:00:00Z',
    },
  ];
  const stable = updateChecker.pickLatestRelease(releases, 'stable');
  assert.ok(stable, 'stable 通道应返回最新正式版');
  assert.strictEqual(stable.tagName, 'v1.7.0');
  assert.strictEqual(stable.prerelease, false);
  const all = updateChecker.pickLatestRelease(releases, 'all');
  assert.ok(all, 'all 通道应返回含 pre-release 的最新版');
  assert.strictEqual(all.tagName, 'v1.8.0-alpha.20');
  assert.strictEqual(all.prerelease, true);
});

test('pickLatestRelease: stable 通道下全为 pre-release 时返回 null', () => {
  const releases = [
    {
      tag_name: 'v1.8.0-alpha.20',
      draft: false,
      prerelease: true,
      html_url: 'a1',
      body: 'a1',
      published_at: '2026-04-01T00:00:00Z',
    },
  ];
  assert.strictEqual(updateChecker.pickLatestRelease(releases, 'stable'), null);
  assert.ok(updateChecker.pickLatestRelease(releases, 'all'), 'all 通道仍应返回');
});

test('pickLatestRelease: 空/无效输入返回 null', () => {
  assert.strictEqual(updateChecker.pickLatestRelease([]), null);
  assert.strictEqual(updateChecker.pickLatestRelease(null), null);
  assert.strictEqual(updateChecker.pickLatestRelease([{ tag_name: 'x', draft: true }]), null);
});

// ---- OpenAI Responses API（llm-providers）----
console.log('\nOpenAI Responses API（llm-providers）:');
const llmProvidersMod = require('../src/main/llm-providers');

test('buildResponsesRequest: 结构 / instructions / store:false / tools', () => {
  const req = llmProvidersMod.buildResponsesRequest(
    {
      provider: 'openai-responses',
      apiUrl: 'https://api.openai.com/v1/responses',
      apiKey: 'sk-test',
      model: 'gpt-5.2',
      temperature: 0.7,
      maxResponseTokens: 4096,
    },
    {
      messages: [
        { role: 'system', content: '你是助手' },
        { role: 'user', content: '你好' },
      ],
      tools: [
        {
          type: 'function',
          function: {
            name: 'get_weather',
            description: '查天气',
            parameters: { type: 'object', properties: { city: { type: 'string' } } },
          },
        },
      ],
      tool_choice: 'auto',
      temperature: 0.3,
      max_tokens: 2048,
      stream: true,
    },
    'off',
  );
  assert.strictEqual(req.transport, 'responses');
  assert.strictEqual(req.url, 'https://api.openai.com/v1/responses');
  assert.strictEqual(req.headers['Authorization'], 'Bearer sk-test');
  assert.strictEqual(req.body.model, 'gpt-5.2');
  assert.strictEqual(req.body.instructions, '你是助手');
  assert.strictEqual(req.body.store, false);
  assert.strictEqual(req.body.stream, true);
  assert.strictEqual(req.body.max_output_tokens, 2048);
  assert.strictEqual(req.body.temperature, 0.3);
  assert.deepStrictEqual(req.body.input, [
    { type: 'message', role: 'user', content: [{ type: 'input_text', text: '你好' }] },
  ]);
  assert.deepStrictEqual(req.body.tools, [
    {
      type: 'function',
      name: 'get_weather',
      description: '查天气',
      parameters: { type: 'object', properties: { city: { type: 'string' } } },
    },
  ]);
  assert.deepStrictEqual(req.body.tool_choice, { type: 'auto' });
});

test('buildResponsesRequest: reasoning.effort 仅注入 gpt-5/o 系列且非 off', () => {
  const mk = (model) =>
    llmProvidersMod.buildResponsesRequest(
      { provider: 'openai-responses', apiUrl: 'u', apiKey: '', model, temperature: 0.5 },
      { messages: [{ role: 'user', content: 'hi' }] },
      'high',
    );
  assert.strictEqual(mk('gpt-5.2').body.reasoning?.effort, 'high');
  assert.strictEqual(mk('o3').body.reasoning?.effort, 'high');
  assert.strictEqual(mk('deepseek-chat').body.reasoning, undefined);
  const off = llmProvidersMod.buildResponsesRequest(
    { provider: 'openai-responses', apiUrl: 'u', apiKey: '', model: 'gpt-5.2', temperature: 0.5 },
    { messages: [{ role: 'user', content: 'hi' }] },
    'off',
  );
  assert.strictEqual(off.body.reasoning?.effort, undefined);
  assert.strictEqual(off.body.reasoning.summary, 'auto');
});

test('buildResponsesRequest: response_format → text.format（json_object 与 json_schema）', () => {
  const j1 = llmProvidersMod.buildResponsesRequest(
    { provider: 'openai-responses', apiUrl: 'u', apiKey: '', model: 'gpt-5.2', temperature: 0.5 },
    { messages: [{ role: 'user', content: 'hi' }], response_format: { type: 'json_object' } },
    'off',
  );
  assert.deepStrictEqual(j1.body.text, { format: { type: 'json_object' } });
  const j2 = llmProvidersMod.buildResponsesRequest(
    { provider: 'openai-responses', apiUrl: 'u', apiKey: '', model: 'gpt-5.2', temperature: 0.5 },
    {
      messages: [{ role: 'user', content: 'hi' }],
      response_format: {
        type: 'json_schema',
        json_schema: { schema: { type: 'object', properties: { a: { type: 'string' } } } },
      },
    },
    'off',
  );
  assert.deepStrictEqual(j2.body.text, {
    format: {
      type: 'json_schema',
      name: 'output',
      schema: { type: 'object', properties: { a: { type: 'string' } } },
      strict: false,
    },
  });
});

test('convertMessagesToResponses: system→instructions / tool→function_call_output / assistant 工具调用→function_call / 图片→input_image', () => {
  const { instructions, input } = llmProvidersMod.convertMessagesToResponses([
    { role: 'system', content: 'A' },
    { role: 'system', content: 'B' },
    { role: 'user', content: 'hi' },
    {
      role: 'assistant',
      content: '让我查下',
      tool_calls: [
        { id: 'c1', type: 'function', function: { name: 'search', arguments: '{"q":"x"}' } },
      ],
    },
    { role: 'tool', tool_call_id: 'c1', content: '结果1' },
    {
      role: 'user',
      content: [
        { type: 'text', text: '看图' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } },
      ],
    },
  ]);
  assert.strictEqual(instructions, 'A\n\nB');
  assert.deepStrictEqual(input[0], {
    type: 'message',
    role: 'user',
    content: [{ type: 'input_text', text: 'hi' }],
  });
  assert.deepStrictEqual(input[1], {
    type: 'function_call',
    call_id: 'c1',
    name: 'search',
    arguments: '{"q":"x"}',
  });
  assert.deepStrictEqual(input[2], {
    type: 'function_call_output',
    call_id: 'c1',
    output: '结果1',
  });
  assert.deepStrictEqual(input[3], {
    type: 'message',
    role: 'user',
    content: [
      { type: 'input_text', text: '看图' },
      { type: 'input_image', image_url: 'data:image/png;base64,AAA' },
    ],
  });
  assert.strictEqual(input.length, 4);
});

test('convertMessagesToResponses: assistant 纯文本包 message/output_text（顶层禁裸块）', () => {
  const { input } = llmProvidersMod.convertMessagesToResponses([
    { role: 'assistant', content: '好的' },
  ]);
  assert.deepStrictEqual(input, [
    { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '好的' }] },
  ]);
  for (const item of input) {
    assert.ok(
      ['message', 'function_call', 'function_call_output'].includes(item.type),
      'input 顶层出现非法 item 类型: ' + item.type,
    );
  }
});

test('parseResponsesResponse: output items → 统一 OpenAI shape + usage 透传', () => {
  const data = {
    status: 'completed',
    output: [
      { type: 'reasoning', summary: [{ text: '思考过程' }] },
      { type: 'message', content: [{ type: 'output_text', text: '最终答案' }] },
      { type: 'function_call', call_id: 'fc1', name: 'tool1', arguments: '{"a":1}' },
    ],
    usage: {
      input_tokens: 100,
      output_tokens: 30,
      input_tokens_details: { cached_tokens: 40 },
      output_tokens_details: { reasoning_tokens: 20 },
    },
  };
  const parsed = llmProvidersMod.parseResponsesResponse(data);
  assert.strictEqual(parsed.choices[0].message.content, '最终答案');
  assert.strictEqual(parsed.choices[0].message.reasoning, '思考过程');
  assert.strictEqual(parsed.choices[0].message.tool_calls.length, 1);
  assert.strictEqual(parsed.choices[0].message.tool_calls[0].function.name, 'tool1');
  assert.strictEqual(parsed.choices[0].finish_reason, 'stop');
  assert.strictEqual(parsed.usage.prompt_tokens, 100);
  assert.strictEqual(parsed.usage.completion_tokens, 30);
  assert.strictEqual(parsed.usage.total_tokens, 130);
  assert.strictEqual(parsed.usage.cache_read_input_tokens, 40);
  assert.strictEqual(parsed.usage.reasoning_output_tokens, 20);
});

// ---- Reasoning Variant（变体 / 思考强度）引擎 ----
console.log('\nReasoning Variant Engine（llm-providers）:');

test('resolveReasoningVariants: DeepSeek V4 七档 / 未知兼容模型五档 / Anthropic adaptive / gpt-5.1', () => {
  const ds = llmProvidersMod.resolveReasoningVariants('deepseek-v4-pro', 'openai-compat');
  assert.deepStrictEqual(
    ds.variants.map((v) => v.id),
    ['off', 'auto', 'low', 'medium', 'high', 'xhigh', 'max'],
  );
  assert.strictEqual(ds.defaultId, 'auto');

  const unknown = llmProvidersMod.resolveReasoningVariants('my-custom-model', 'openai-compat');
  assert.deepStrictEqual(
    unknown.variants.map((v) => v.id),
    ['off', 'auto', 'low', 'medium', 'high'],
  );
  assert.strictEqual(unknown.defaultId, 'auto');

  const claude = llmProvidersMod.resolveReasoningVariants('claude-opus-4-6', 'anthropic-compat');
  assert.deepStrictEqual(
    claude.variants.map((v) => v.id),
    ['off', 'minimal', 'low', 'medium', 'high'],
  );

  const legacy = llmProvidersMod.resolveReasoningVariants('claude-sonnet-4-5', 'anthropic-compat');
  assert.deepStrictEqual(
    legacy.variants.map((v) => v.id),
    ['off', 'auto', 'low', 'medium', 'high'],
  );

  const gpt51 = llmProvidersMod.resolveReasoningVariants('gpt-5.1', 'openai-responses');
  assert.deepStrictEqual(
    gpt51.variants.map((v) => v.id),
    ['off', 'none', 'low', 'medium', 'high'],
  );

  // capabilities 内省优先于模型名推断
  const caps = llmProvidersMod.resolveReasoningVariants('claude-opus-4-6', 'anthropic-compat', {
    thinking: { supported: true, type: 'adaptive' },
  });
  assert.strictEqual(caps.defaultId, 'medium');
  const noThink = llmProvidersMod.resolveReasoningVariants('claude-opus-4-6', 'anthropic-compat', {
    thinking: { supported: false },
  });
  assert.deepStrictEqual(
    noThink.variants.map((v) => v.id),
    ['off', 'auto'],
  );
});

test('validateReasoningEffort: 非法档位收敛到模型默认档', () => {
  const r1 = llmProvidersMod.validateReasoningEffort('ultra', 'gpt-5.1', 'openai-responses');
  assert.strictEqual(r1.valid, false);
  assert.strictEqual(r1.changed, true);
  assert.strictEqual(r1.resolved, 'medium');
  const r2 = llmProvidersMod.validateReasoningEffort('medium', 'gpt-5.1', 'openai-responses');
  assert.strictEqual(r2.valid, true);
  assert.strictEqual(r2.resolved, 'medium');
  const r3 = llmProvidersMod.validateReasoningEffort('xhigh', 'my-custom-model', 'openai-compat');
  assert.strictEqual(r3.resolved, 'auto');
});

test('buildOpenAIRequest: DeepSeek V4 off→thinking.disabled / 未知模型非法档收敛 / qwen 透传', () => {
  const off = llmProvidersMod.buildLLMRequest(
    { provider: 'openai-compat', apiUrl: 'u', apiKey: '', model: 'deepseek-v4-pro' },
    { messages: [{ role: 'user', content: 'hi' }], stream: false, reasoningEffort: 'off' },
  );
  assert.deepStrictEqual(off.body.thinking, { type: 'disabled' });
  assert.strictEqual(off.body.reasoning_effort, undefined);

  // 未知兼容模型不支持的 xhigh 收敛为 auto（不注入字段）
  const unknown = llmProvidersMod.buildLLMRequest(
    { provider: 'openai-compat', apiUrl: 'u', apiKey: '', model: 'my-custom-model' },
    { messages: [{ role: 'user', content: 'hi' }], stream: false, reasoningEffort: 'xhigh' },
  );
  assert.strictEqual(unknown.body.reasoning_effort, undefined);

  const qwen = llmProvidersMod.buildLLMRequest(
    { provider: 'openai-compat', apiUrl: 'u', apiKey: '', model: 'qwen3-max' },
    { messages: [{ role: 'user', content: 'hi' }], stream: false, reasoningEffort: 'medium' },
  );
  assert.strictEqual(qwen.body.reasoning_effort, 'medium');
});

test('buildAnthropicRequest: adaptive 用 effort / legacy 用 budget_tokens', () => {
  const adaptive = llmProvidersMod.buildLLMRequest(
    {
      provider: 'anthropic-compat',
      apiUrl: 'u',
      apiKey: '',
      model: 'claude-opus-4-6',
      maxResponseTokens: 8192,
    },
    {
      messages: [{ role: 'user', content: 'hi' }],
      stream: false,
      max_tokens: 8192,
      reasoningEffort: 'high',
    },
  );
  assert.deepStrictEqual(adaptive.body.thinking, { type: 'adaptive', display: 'summarized' });
  assert.strictEqual(adaptive.body.output_config.effort, 'high');

  const legacy = llmProvidersMod.buildLLMRequest(
    {
      provider: 'anthropic-compat',
      apiUrl: 'u',
      apiKey: '',
      model: 'claude-sonnet-4-5',
      maxResponseTokens: 8192,
    },
    {
      messages: [{ role: 'user', content: 'hi' }],
      stream: false,
      max_tokens: 8192,
      reasoningEffort: 'medium',
    },
  );
  assert.deepStrictEqual(legacy.body.thinking, {
    type: 'enabled',
    budget_tokens: 6144,
    display: 'summarized',
  });
  assert.strictEqual(legacy.body.max_tokens, 8192);
});

test('opencode-zen 路由：按模型名解析变体表', () => {
  const zenClaude = llmProvidersMod.resolveReasoningVariants('claude-opus-4-6', 'opencode-zen');
  assert.deepStrictEqual(
    zenClaude.variants.map((v) => v.id),
    ['off', 'minimal', 'low', 'medium', 'high'],
  );
  const zenDs = llmProvidersMod.resolveReasoningVariants('deepseek-v4-pro', 'opencode-zen');
  assert.strictEqual(
    zenDs.variants.some((v) => v.id === 'max'),
    true,
  );
});

// ---- fork-utils（/fork N 截断语义）----
console.log('\nfork-utils（/fork 截断）:');
const forkUtils = require('../src/renderer/js/fork-utils.js');

test('truncateToUserMessage: 保留到第 N 条用户消息（含），丢弃其后', () => {
  const msgs = [
    { role: 'user', content: 'q1' },
    { role: 'assistant', content: 'a1' },
    { role: 'user', content: 'q2' },
    { role: 'assistant', content: 'a2' },
    { role: 'user', content: 'q3' },
  ];
  const r = forkUtils.truncateToUserMessage(msgs, 2);
  assert.strictEqual(r.truncated.length, 3);
  assert.strictEqual(r.truncated[2].content, 'q2');
  assert.strictEqual(r.lastUserText, 'q2');
  assert.strictEqual(r.userCount, 2);
});

test('truncateToUserMessage: n=0 与越界均返回完整序列', () => {
  const msgs = [
    { role: 'user', content: 'q1' },
    { role: 'assistant', content: 'a1' },
    { role: 'user', content: 'q2' },
  ];
  const z = forkUtils.truncateToUserMessage(msgs, 0);
  assert.strictEqual(z.truncated.length, 3);
  assert.strictEqual(z.lastUserText, 'q2');
  const big = forkUtils.truncateToUserMessage(msgs, 99);
  assert.strictEqual(big.truncated.length, 3);
  assert.strictEqual(big.userCount, 2);
});

test('extractLastUserText: 兼容字符串 content 与多段数组 content', () => {
  assert.strictEqual(forkUtils.extractLastUserText([{ role: 'user', content: 'hi' }]), 'hi');
  assert.strictEqual(
    forkUtils.extractLastUserText([
      {
        role: 'user',
        content: [
          { type: 'text', text: '看图' },
          { type: 'image_url', image_url: {} },
        ],
      },
    ]),
    '看图',
  );
  assert.strictEqual(forkUtils.extractLastUserText([{ role: 'assistant', content: 'x' }]), '');
});

test('parseLLMResponse: transport=responses 分支走 parseResponsesResponse', () => {
  const parsed = llmProvidersMod.parseLLMResponse(
    {
      status: 'incomplete',
      output: [{ type: 'message', content: [{ type: 'output_text', text: '超长截断' }] }],
      usage: { input_tokens: 5, output_tokens: 6 },
    },
    'responses',
  );
  assert.strictEqual(parsed.choices[0].message.content, '超长截断');
  assert.strictEqual(parsed.choices[0].finish_reason, 'length');
  assert.strictEqual(parsed.usage.total_tokens, 11);
});

test('buildOpenAIRequest: 流式请求带 stream_options.include_usage（Token 统计全链路）', () => {
  const req = llmProvidersMod.buildLLMRequest(
    {
      provider: 'openai-compat',
      apiUrl: 'https://x/v1/chat/completions',
      apiKey: 'k',
      model: 'm',
      temperature: 0.5,
    },
    { messages: [{ role: 'user', content: 'hi' }], stream: true },
  );
  assert.deepStrictEqual(req.body.stream_options, { include_usage: true });
  const nonStream = llmProvidersMod.buildLLMRequest(
    {
      provider: 'openai-compat',
      apiUrl: 'https://x/v1/chat/completions',
      apiKey: 'k',
      model: 'm',
      temperature: 0.5,
    },
    { messages: [{ role: 'user', content: 'hi' }], stream: false },
  );
  assert.strictEqual(nonStream.body.stream_options, undefined);
});

// ---- processResponsesEvent（流式 Responses 事件处理）----
console.log('\nprocessResponsesEvent（流式 Responses）:');
const { processResponsesEvent } = require('../src/main/llm-retry');

function mkResponsesState() {
  return {
    fullContent: '',
    fullReasoning: '',
    toolCalls: [],
    finishReason: null,
    usage: null,
    responsesToolBuffer: {},
    finalizedToolIds: new Set(),
  };
}

test('processResponsesEvent: output_text / reasoning_summary delta 聚合', () => {
  const s = mkResponsesState();
  processResponsesEvent(s, { type: 'response.output_text.delta', item_id: 'o1', delta: '你好' });
  processResponsesEvent(s, { type: 'response.output_text.delta', item_id: 'o1', delta: '世界' });
  processResponsesEvent(s, {
    type: 'response.reasoning_summary_text.delta',
    item_id: 'r1',
    delta: '思考',
  });
  assert.strictEqual(s.fullContent, '你好世界');
  assert.strictEqual(s.fullReasoning, '思考');
});

test('processResponsesEvent: function_call_arguments delta + done → toolCalls', () => {
  const s = mkResponsesState();
  processResponsesEvent(s, {
    type: 'response.output_item.done',
    item: { type: 'function_call', id: 'fc1', call_id: 'call_1', name: 'search' },
  });
  processResponsesEvent(s, {
    type: 'response.function_call_arguments.delta',
    item_id: 'fc1',
    delta: '{"q":',
  });
  processResponsesEvent(s, {
    type: 'response.function_call_arguments.delta',
    item_id: 'fc1',
    delta: '"x"}',
  });
  processResponsesEvent(s, { type: 'response.function_call_arguments.done', item_id: 'fc1' });
  assert.strictEqual(s.toolCalls.length, 1);
  assert.strictEqual(s.toolCalls[0].id, 'call_1');
  assert.strictEqual(s.toolCalls[0].function.name, 'search');
  assert.strictEqual(s.toolCalls[0].function.arguments, '{"q":"x"}');
  // 重复 done 不重复入列
  processResponsesEvent(s, { type: 'response.function_call_arguments.done', item_id: 'fc1' });
  assert.strictEqual(s.toolCalls.length, 1);
});

test('processResponsesEvent: output_item.done 直接带完整 arguments 兜底', () => {
  const s = mkResponsesState();
  processResponsesEvent(s, {
    type: 'response.output_item.done',
    item: {
      type: 'function_call',
      id: 'fc9',
      call_id: 'call_9',
      name: 'tool',
      arguments: '{"full":true}',
    },
  });
  assert.strictEqual(s.toolCalls.length, 1);
  assert.strictEqual(s.toolCalls[0].function.arguments, '{"full":true}');
});

test('processResponsesEvent: response.completed → usage + finishReason（含缓存/推理透传）', () => {
  const s = mkResponsesState();
  processResponsesEvent(s, {
    type: 'response.completed',
    response: {
      status: 'incomplete',
      usage: {
        input_tokens: 50,
        output_tokens: 20,
        input_tokens_details: { cached_tokens: 10 },
        output_tokens_details: { reasoning_tokens: 8 },
      },
    },
  });
  assert.strictEqual(s.finishReason, 'length');
  assert.strictEqual(s.usage.prompt_tokens, 50);
  assert.strictEqual(s.usage.completion_tokens, 20);
  assert.strictEqual(s.usage.total_tokens, 70);
  assert.strictEqual(s.usage.cache_read_input_tokens, 10);
  assert.strictEqual(s.usage.reasoning_output_tokens, 8);
});

// ---- OpenCode 官方请求头组 / 自定义请求头（opencode-headers）----
console.log('\nOpenCode 请求头组 / 自定义请求头（opencode-headers）:');
const ocHeadersMod = require('../src/main/opencode-headers');

test('normalizeHeaderList: 数组格式 / 重复名 / 非法名 / disabled', () => {
  const { headers, errors } = ocHeadersMod.normalizeHeaderList([
    { name: 'X-Title', value: 'a' },
    { name: 'x-title', value: 'b' }, // 重复（后者覆盖）→ 记录错误
    { name: 'Bad Header\n', value: 'c' }, // 非法字符
    { name: '', value: 'd' }, // 空名跳过
    { name: 'X-Skip', value: 'e', enabled: false }, // 禁用跳过
  ]);
  assert.strictEqual(headers['X-Title'], 'b');
  assert.strictEqual(headers['X-Skip'], undefined);
  assert.strictEqual(headers['Bad Header\n'], undefined);
  assert.ok(errors.length >= 2, '应报告重复与非法名');
});

test('isOpenCodeUrl / isOpenCodeGoUrl 识别', () => {
  assert.strictEqual(
    ocHeadersMod.isOpenCodeUrl('https://opencode.ai/zen/v1/chat/completions'),
    true,
  );
  assert.strictEqual(ocHeadersMod.isOpenCodeUrl('https://evil.com/?u=opencode.ai'), false);
  assert.strictEqual(ocHeadersMod.isOpenCodeUrl('not a url'), false);
  assert.strictEqual(
    ocHeadersMod.isOpenCodeGoUrl('https://opencode.ai/zen/go/v1/chat/completions'),
    true,
  );
  assert.strictEqual(
    ocHeadersMod.isOpenCodeGoUrl('https://opencode.ai/zen/v1/chat/completions'),
    false,
  );
});

test('applyProviderHeaders: zen URL 自动会话头组（官方 ID 形状，自动 UA）+ 无 key 时 public 兜底', () => {
  const out = ocHeadersMod.applyProviderHeaders({
    url: 'https://opencode.ai/zen/v1/chat/completions',
    headers: { 'Content-Type': 'application/json' },
    llm: { provider: 'opencode-zen', zenApiKey: '' },
    sessionKey: 'sess_abc',
    requestId: 'req_1',
  });
  // Compatible UA is automatic; a custom header can override it.
  assert.strictEqual(out['User-Agent'], ocHeadersMod.getOpenCodeUserAgent());
  // sessionKey 规范化为官方形状；非法 requestId 回退为官方 msg_ 形状（2026-09 免费池校验）
  assert.strictEqual(out['x-opencode-session'], ocHeadersMod.canonicalizeSessionId('sess_abc'));
  assert.match(out['x-opencode-session'], ocHeadersMod.OPENCODE_SESSION_RE);
  assert.match(out['x-opencode-request'], ocHeadersMod.OPENCODE_REQUEST_RE);
  assert.strictEqual(out['x-opencode-client'], 'cli');
  assert.strictEqual(out['x-opencode-project'], 'global');
  assert.strictEqual(out['Authorization'], 'Bearer public');
});

test('canonicalizeSessionId: 官方形状原样保留 / 同一 sessionKey 稳定映射', () => {
  const official = 'ses_0123456789abABCDEFGHIJKLMn';
  assert.match(official, ocHeadersMod.OPENCODE_SESSION_RE);
  assert.strictEqual(ocHeadersMod.canonicalizeSessionId(official), official);
  const a = ocHeadersMod.canonicalizeSessionId('sess-abc');
  assert.match(a, ocHeadersMod.OPENCODE_SESSION_RE);
  assert.strictEqual(ocHeadersMod.canonicalizeSessionId('sess-abc'), a);
  assert.notStrictEqual(ocHeadersMod.canonicalizeSessionId('sess-def'), a);
  assert.match(ocHeadersMod.canonicalizeSessionId(undefined), ocHeadersMod.OPENCODE_SESSION_RE);
});

test('makeRequestId: 官方 msg_ 形状且每次唯一', () => {
  const r1 = ocHeadersMod.makeRequestId();
  const r2 = ocHeadersMod.makeRequestId();
  assert.match(r1, ocHeadersMod.OPENCODE_REQUEST_RE);
  assert.match(r2, ocHeadersMod.OPENCODE_REQUEST_RE);
  assert.notStrictEqual(r1, r2);
});

test('applyProviderHeaders: 用户主动添加的 UA 头生效（免费模型门控路径）', () => {
  const out = ocHeadersMod.applyProviderHeaders({
    url: 'https://opencode.ai/zen/v1/chat/completions',
    headers: { 'Content-Type': 'application/json' },
    llm: {
      provider: 'opencode-zen',
      zenApiKey: 'public',
      customHeaders: [{ name: 'User-Agent', value: 'opencode/1.18.31' }],
    },
    sessionKey: 'sess_u',
  });
  assert.strictEqual(out['User-Agent'], 'opencode/1.18.31');
  assert.strictEqual(out['Authorization'], 'Bearer public');
  assert.strictEqual(out['x-opencode-session'], ocHeadersMod.canonicalizeSessionId('sess_u'));
});

test('applyProviderHeaders: 非 opencode URL 不注入自动头；自定义头可覆盖 UA；autoOpencodeHeaders=false 关闭', () => {
  const plain = ocHeadersMod.applyProviderHeaders({
    url: 'https://api.openai.com/v1/chat/completions',
    headers: { Authorization: 'Bearer k', 'Content-Type': 'application/json' },
    llm: { customHeaders: [] },
  });
  assert.strictEqual(plain['x-opencode-session'], undefined);
  assert.strictEqual(plain['User-Agent'], undefined);

  const overridden = ocHeadersMod.applyProviderHeaders({
    url: 'https://opencode.ai/zen/v1/chat/completions',
    headers: {},
    llm: { customHeaders: [{ name: 'User-Agent', value: 'my-agent/1.0' }] },
  });
  assert.strictEqual(overridden['User-Agent'], 'my-agent/1.0');

  const disabled = ocHeadersMod.applyProviderHeaders({
    url: 'https://opencode.ai/zen/v1/chat/completions',
    headers: { 'Content-Type': 'application/json' },
    llm: { autoOpencodeHeaders: false, customHeaders: [] },
  });
  assert.strictEqual(disabled['User-Agent'], undefined);
  assert.strictEqual(disabled['Authorization'], undefined);
});

test('applyProviderHeaders: 保留已有 Authorization（Go 订阅 key 不被 public 覆盖）', () => {
  const out = ocHeadersMod.applyProviderHeaders({
    url: 'https://opencode.ai/zen/go/v1/chat/completions',
    headers: { Authorization: 'Bearer ocg-xxx', 'Content-Type': 'application/json' },
    llm: { customHeaders: [] },
  });
  assert.strictEqual(out['Authorization'], 'Bearer ocg-xxx');
  assert.match(out['x-opencode-session'], ocHeadersMod.OPENCODE_SESSION_RE);
});

test('buildLLMRequest opencode-go: glm → chat/completions / minimax → messages / gpt-5 → responses', () => {
  const mk = (model) =>
    llmProvidersMod.buildLLMRequest(
      { provider: 'opencode-go', zenApiKey: 'ocg-key', model, temperature: 0.5 },
      { messages: [{ role: 'user', content: 'hi' }], sessionKey: 'sess_x' },
    );
  const glm = mk('glm-5.3-flash');
  assert.strictEqual(glm.url, 'https://opencode.ai/zen/go/v1/chat/completions');
  assert.strictEqual(glm.transport, 'openai');
  assert.strictEqual(glm.headers['Authorization'], 'Bearer ocg-key');
  const mm = mk('minimax-m3');
  assert.strictEqual(mm.url, 'https://opencode.ai/zen/go/v1/messages');
  assert.strictEqual(mm.transport, 'anthropic');
  assert.strictEqual(mm.headers['Authorization'], 'Bearer ocg-key');
  const gp = mk('gpt-5.6-luna');
  assert.strictEqual(gp.url, 'https://opencode.ai/zen/go/v1/responses');
  assert.strictEqual(gp.transport, 'responses');
  for (const req of [glm, mm, gp]) {
    assert.strictEqual(req.headers['User-Agent'], ocHeadersMod.getOpenCodeUserAgent());
    assert.strictEqual(
      req.headers['x-opencode-session'],
      ocHeadersMod.canonicalizeSessionId('sess_x'),
    );
  }
});

test('buildLLMRequest opencode-zen: free 模型 public key + 会话头（UA 由用户自定义头提供）', () => {
  const req = llmProvidersMod.buildLLMRequest(
    {
      provider: 'opencode-zen',
      zenApiKey: 'public',
      model: 'deepseek-v4-flash-free',
      temperature: 0.5,
      customHeaders: [{ name: 'User-Agent', value: 'opencode/1.18.31' }],
    },
    { messages: [{ role: 'user', content: 'hi' }], sessionKey: 'sess_z' },
  );
  assert.strictEqual(req.url, 'https://opencode.ai/inference/openai/v1/chat/completions');
  assert.strictEqual(req.headers['Authorization'], undefined);
  assert.strictEqual(req.headers['User-Agent'], 'opencode/1.18.31');
  assert.strictEqual(
    req.headers['x-opencode-session'],
    ocHeadersMod.canonicalizeSessionId('sess_z'),
  );
});

test('buildLLMRequest opencode-zen: 匿名 public 强制 agent 形状（stream + v2 六核心工具名）', () => {
  const req = llmProvidersMod.buildLLMRequest(
    { provider: 'opencode-zen', zenApiKey: 'public', model: 'big-pickle' },
    { messages: [{ role: 'user', content: 'hi' }], stream: false, sessionKey: 'sess_a' },
  );
  assert.strictEqual(req.body.stream, true, '匿名免费池必须流式');
  assert.deepStrictEqual(req.body.stream_options, { include_usage: true });
  const names = (req.body.tools || []).map((t) => t.function?.name).filter(Boolean);
  for (const need of llmProvidersMod.FREE_TIER_CORE_TOOLS) {
    assert.ok(names.includes(need), `缺少核心工具 ${need}`);
  }
  assert.strictEqual(req.zenAnonymous, true);
});

test('buildLLMRequest opencode-zen: 带真实 key 不注入免费池工具、不强制流式', () => {
  const req = llmProvidersMod.buildLLMRequest(
    { provider: 'opencode-zen', zenApiKey: 'sk-real', model: 'claude-sonnet-4-6' },
    {
      messages: [{ role: 'user', content: 'hi' }],
      stream: false,
      tools: [{ type: 'function', function: { name: 'readFile', parameters: { type: 'object' } } }],
    },
  );
  assert.strictEqual(req.body.stream, false);
  const names = (req.body.tools || []).map((t) => t.function?.name || t.name);
  assert.deepStrictEqual(names, ['readFile']);
  assert.strictEqual(req.zenAnonymous, undefined);
});

test('buildLLMRequest opencode-zen: 已有工具时补全缺失核心工具（保留原工具）', () => {
  const req = llmProvidersMod.buildLLMRequest(
    { provider: 'opencode-zen', zenApiKey: 'public', model: 'big-pickle' },
    {
      messages: [{ role: 'user', content: 'hi' }],
      stream: true,
      tools: [{ type: 'function', function: { name: 'readFile', parameters: { type: 'object' } } }],
    },
  );
  const names = (req.body.tools || []).map((t) => t.function?.name);
  assert.ok(names.includes('readFile'));
  for (const need of llmProvidersMod.FREE_TIER_CORE_TOOLS) assert.ok(names.includes(need));
});

testAsync('aggregateSSEToJSON: OpenAI / Anthropic / Responses 聚合', async () => {
  const llmRetryMod = llmRetry;
  const openai = [
    'data: {"id":"c1","model":"m","choices":[{"index":0,"delta":{"content":"Hel"}}]}',
    'data: {"choices":[{"index":0,"delta":{"content":"lo"}}]}',
    'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"t1","function":{"name":"bash","arguments":"{\\"command\\""}}]}}]}',
    'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":":\\"ls\\"}"}}]},"finish_reason":"tool_calls"}],"usage":{"total_tokens":7}}',
    'data: [DONE]',
  ].join('\n\n');
  const o = llmRetryMod.aggregateSSEToJSON(openai, 'openai');
  assert.strictEqual(o.choices[0].message.content, 'Hello');
  assert.strictEqual(o.choices[0].message.tool_calls[0].function.name, 'bash');
  assert.strictEqual(o.choices[0].message.tool_calls[0].function.arguments, '{"command":"ls"}');
  assert.strictEqual(o.choices[0].finish_reason, 'tool_calls');
  assert.strictEqual(o.usage.total_tokens, 7);

  const anthropic = [
    'data: {"type":"message_start","message":{"id":"m1","model":"claude","usage":{"input_tokens":3,"output_tokens":0}}}',
    'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"喵"}}',
    'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":2}}',
  ].join('\n\n');
  const a = llmRetryMod.aggregateSSEToJSON(anthropic, 'anthropic');
  assert.strictEqual(a.content[0].text, '喵');
  assert.strictEqual(a.stop_reason, 'end_turn');
  assert.strictEqual(a.usage.output_tokens, 2);

  const responses = [
    'data: {"type":"response.output_text.delta","delta":"Hey"}',
    'data: {"type":"response.completed","response":{"id":"r1","status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"Hey"}]}],"usage":{"total_tokens":1}}}',
  ].join('\n\n');
  const r = llmRetryMod.aggregateSSEToJSON(responses, 'responses');
  assert.strictEqual(r.id, 'r1');
  assert.strictEqual(r.output[0].content[0].text, 'Hey');
});

testAsync('refreshOpenCodeVersion: 成功缓存 / 非法响应回退默认', async () => {
  // 注入 settings 缓存
  let saved = null;
  ocHeadersMod.setOpenCodeVersionStore({
    loadFn: async () => saved,
    saveFn: async (version, fetchedAt) => {
      saved = { version, fetchedAt };
    },
  });
  const okResp = { ok: true, json: async () => ({ version: '2.9.9-test' }) };
  const v = await ocHeadersMod.refreshOpenCodeVersion(() => okResp);
  assert.strictEqual(v, '2.9.9-test');
  assert.strictEqual(ocHeadersMod.getOpenCodeVersion(), '2.9.9-test');
  // 非法响应 → 不更新（缓存新鲜直接跳过）
  const v2 = await ocHeadersMod.refreshOpenCodeVersion(() => ({
    ok: true,
    json: async () => ({}),
  }));
  assert.strictEqual(v2, null);
  assert.strictEqual(ocHeadersMod.getOpenCodeVersion(), '2.9.9-test');
});

// ---- 生图多厂商适配（image-gen）----
console.log('\n生图多厂商适配（image-gen）:');
const imageGenMod = require('../src/main/image-gen');

test('image-gen: 配置迁移（旧版无 provider）', () => {
  assert.strictEqual(imageGenMod.normalizeImageGenConfig({}).provider, 'openai');
  assert.strictEqual(
    imageGenMod.normalizeImageGenConfig({ apiUrl: 'https://x/v1/images/generations' }).provider,
    'siliconflow',
  );
  assert.strictEqual(
    imageGenMod.normalizeImageGenConfig({ provider: 'gemini' }).provider,
    'gemini',
  );
  assert.strictEqual(
    imageGenMod.normalizeImageGenConfig({ provider: 'gemini' }).apiUrl,
    imageGenMod.PROVIDERS.gemini.defaultUrl,
  );
});

test('image-gen: 各厂商请求构建（URL / kind / body 规范）', () => {
  const openai = imageGenMod.buildImageRequest(
    {
      provider: 'openai',
      apiUrl: 'https://api.openai.com/v1/images/generations',
      apiKey: 'k',
      model: 'gpt-image-2',
      imageSize: '1024x1024',
      n: 2,
      quality: 'high',
      background: 'transparent',
      outputFormat: 'png',
    },
    'a cat',
  );
  assert.strictEqual(openai.kind, 'data');
  assert.strictEqual(openai.headers.Authorization, 'Bearer k');
  assert.strictEqual(openai.body.model, 'gpt-image-2');
  assert.strictEqual(openai.body.n, 2);
  assert.strictEqual(openai.body.quality, 'high');
  assert.strictEqual(openai.body.response_format, undefined, 'gpt-image 不支持 response_format');
  const dalle = imageGenMod.buildImageRequest(
    {
      provider: 'openai',
      apiUrl: 'https://api.openai.com/v1/images/generations',
      apiKey: 'k',
      model: 'dall-e-3',
    },
    'x',
  );
  assert.strictEqual(dalle.body.response_format, 'b64_json');
  const sf = imageGenMod.buildImageRequest(
    {
      provider: 'siliconflow',
      apiUrl: 'https://api.siliconflow.cn/v1/images/generations',
      apiKey: 'k',
      model: 'Qwen/Qwen-Image',
      imageSize: '1328x1328',
      steps: 20,
      guidance: 7.5,
      negativePrompt: 'bad',
    },
    'x',
  );
  assert.strictEqual(sf.body.image_size, '1328x1328');
  assert.strictEqual(sf.body.batch_size, 1);
  assert.strictEqual(sf.body.num_inference_steps, 20);
  assert.strictEqual(sf.body.guidance_scale, 7.5);
  assert.strictEqual(sf.body.negative_prompt, 'bad');
  const ark = imageGenMod.buildImageRequest(
    {
      provider: 'ark',
      apiUrl: 'https://ark.cn-beijing.volces.com/api/v3/images/generations',
      apiKey: 'k',
      model: 'doubao-seedream-5-0-lite-260128',
      imageSize: '2K',
    },
    'x',
  );
  assert.strictEqual(ark.body.response_format, 'b64_json');
  assert.strictEqual(ark.body.watermark, false);
  const gem = imageGenMod.buildImageRequest(
    {
      provider: 'gemini',
      apiUrl: 'https://generativelanguage.googleapis.com/v1beta',
      apiKey: 'g',
      model: 'gemini-3-pro-image',
      imageSize: '1536x1024',
    },
    'x',
  );
  assert.strictEqual(
    gem.url,
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-3-pro-image:generateContent',
  );
  assert.strictEqual(gem.headers['x-goog-api-key'], 'g');
  assert.deepStrictEqual(gem.body.generationConfig.responseModalities, ['TEXT', 'IMAGE']);
  assert.strictEqual(gem.body.generationConfig.imageConfig.aspectRatio, '3:2');
  const st = imageGenMod.buildImageRequest(
    {
      provider: 'stability',
      apiUrl: 'https://api.stability.ai',
      apiKey: 's',
      model: 'ultra',
      imageSize: '1024x1024',
    },
    'x',
  );
  assert.strictEqual(st.url, 'https://api.stability.ai/v2beta/stable-image/generate/ultra');
  assert.strictEqual(st.headers.Accept, 'image/*');
  const img = imageGenMod.buildImageRequest(
    {
      provider: 'imagen',
      apiUrl: 'https://generativelanguage.googleapis.com/v1beta',
      apiKey: 'g',
      model: 'imagen-4.0-generate-001',
      imageSize: '1024x1792',
    },
    'x',
  );
  assert.match(img.url, /:predict$/);
  assert.strictEqual(img.body.parameters.aspectRatio, '9:16');
  const cus = imageGenMod.buildImageRequest(
    {
      provider: 'custom',
      apiUrl: 'https://local/gen',
      model: 'm',
      bodyTemplate: '{"p":"{{prompt}}","m":"{{model}}"}',
    },
    'hi',
  );
  assert.deepStrictEqual(cus.body, { p: 'hi', m: 'm' });
});

testAsync('image-gen: 响应解析（b64 / inlineData / predictions / 原始二进制）', async () => {
  const mkResp = (body, ct) => ({
    ok: true,
    status: 200,
    headers: { get: () => ct || 'application/json' },
    json: async () => body,
    arrayBuffer: async () => body,
  });
  const r1 = await imageGenMod.extractImages(
    'data',
    mkResp({ data: [{ b64_json: Buffer.from('a').toString('base64') }] }),
  );
  assert.strictEqual(r1.images.length, 1);
  assert.strictEqual(r1.images[0].buffer.toString(), 'a');
  const r2 = await imageGenMod.extractImages(
    'images',
    mkResp({
      images: [{ b64_json: Buffer.from('b').toString('base64'), mime_type: 'image/webp' }],
    }),
  );
  assert.strictEqual(r2.images[0].buffer.toString(), 'b');
  assert.strictEqual(imageGenMod.extForMime(r2.images[0].mime), 'webp');
  const gem = await imageGenMod.extractImages(
    'gemini',
    mkResp({
      candidates: [
        {
          content: {
            parts: [
              { inlineData: { mimeType: 'image/png', data: Buffer.from('c').toString('base64') } },
            ],
          },
        },
      ],
    }),
  );
  assert.strictEqual(gem.images[0].buffer.toString(), 'c');
  const pred = await imageGenMod.extractImages(
    'imagen',
    mkResp({
      predictions: [
        { bytesBase64Encoded: Buffer.from('e').toString('base64'), mimeType: 'image/png' },
      ],
    }),
  );
  assert.strictEqual(pred.images[0].buffer.toString(), 'e');
  const img = await imageGenMod.extractImages('stability', {
    ok: true,
    status: 200,
    headers: { get: () => 'image/png' },
    arrayBuffer: async () => Buffer.from('d'),
  });
  assert.strictEqual(img.images[0].buffer.toString(), 'd');
  const stJson = await imageGenMod.extractImages(
    'stability',
    mkResp({ image: Buffer.from('f').toString('base64') }),
  );
  assert.strictEqual(stJson.images[0].buffer.toString(), 'f');
  const err = await imageGenMod.extractImages('data', {
    ok: false,
    status: 403,
    headers: { get: () => 'application/json' },
    json: async () => ({ error: { message: 'nope' } }),
  });
  assert.strictEqual(err.images.length, 0);
  assert.match(err.error, /nope/);
});

// ---- 语音模型目录 / 启动审计（voice-models）----
console.log('\n语音模型目录 / 启动审计（voice-models）:');
const voiceModelsMod = require('../src/main/voice-models');

test('voice-models: 镜像 URL / 必需模型 / KWS tar 回退', () => {
  const f = { type: 'hf', repo: 'csukuangfj/kokoro-int8-multi-lang-v1_0', file: 'model.int8.onnx' };
  assert.strictEqual(
    voiceModelsMod.resolveFileUrl(f, 'cn'),
    'https://hf-mirror.com/csukuangfj/kokoro-int8-multi-lang-v1_0/resolve/main/model.int8.onnx',
  );
  assert.strictEqual(
    voiceModelsMod.resolveFileUrl(f, 'official'),
    'https://huggingface.co/csukuangfj/kokoro-int8-multi-lang-v1_0/resolve/main/model.int8.onnx',
  );
  assert.strictEqual(
    voiceModelsMod.resolveFileUrl({ type: 'url', url: 'https://github.com/x/y.onnx' }, 'cn'),
    'https://github.com/x/y.onnx',
  );
  assert.deepStrictEqual(voiceModelsMod.requiredModelIds({ voice: { sttModel: 'tiny' } }).stt, [
    'stt-tiny',
  ]);
  const kws = voiceModelsMod.CATALOG.find((m) => m.id === 'kws');
  assert.ok(kws && kws.tar && kws.tar.url.includes('sherpa-onnx-kws'), 'KWS 使用 GitHub tar 包');
  assert.ok(
    voiceModelsMod.CATALOG.find((m) => m.id === 'tts-kokoro').dirs.includes('espeak-ng-data'),
  );
});

test('voice-models: 启动审计自动关闭缺失模型的语音开关', () => {
  const osLocal = require('os');
  const tmp = fs.mkdtempSync(path_.join(osLocal.tmpdir(), 'cibyp-vm-'));
  const settings = {
    voice: { sttEnabled: true, ttsEnabled: true, wakeEnabled: true, sttModel: 'base' },
  };
  const audit = voiceModelsMod.auditVoiceSettings(settings, [tmp]);
  assert.strictEqual(audit.changed, true);
  assert.strictEqual(settings.voice.sttEnabled, false);
  assert.strictEqual(settings.voice.ttsEnabled, false);
  assert.strictEqual(settings.voice.wakeEnabled, false);
  // 模型存在时不应改动
  const settings2 = {
    voice: { sttEnabled: false, ttsEnabled: false, wakeEnabled: false, sttModel: 'base' },
  };
  const audit2 = voiceModelsMod.auditVoiceSettings(settings2, [tmp]);
  assert.strictEqual(audit2.changed, false);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('voice-models: tar 模型完整性检测', () => {
  const osLocal = require('os');
  const tmp = fs.mkdtempSync(path_.join(osLocal.tmpdir(), 'cibyp-vm2-'));
  const kws = voiceModelsMod.CATALOG.find((m) => m.id === 'kws');
  assert.strictEqual(voiceModelsMod.modelStatus([tmp], kws, tmp).installed, false);
  const dir = path_.join(tmp, voiceModelsMod.KWS_DIR);
  fs.mkdirSync(dir, { recursive: true });
  for (const name of kws.tar.keep) fs.writeFileSync(path_.join(dir, name), 'x');
  const st = voiceModelsMod.modelStatus([tmp], kws, tmp);
  assert.strictEqual(st.installed, true);
  fs.rmSync(tmp, { recursive: true, force: true });
});

// ---- 决策模型服务（decision-service）----
console.log('\n决策模型服务（decision-service）:');
const decisionMod = require('../src/main/decision-service');

test('decision-service: 配置归一化与用途开关', () => {
  const cfg = decisionMod.normalizeDecisionSettings({
    enabled: true,
    confidenceThreshold: 0.2,
    guardThreshold: 0.1,
    usages: { toolSelection: false },
  });
  assert.strictEqual(cfg.confidenceThreshold, 0.2);
  assert.strictEqual(cfg.guardThreshold, 0.5);
  const svc = new decisionMod.DecisionService({ getSettings: () => ({ decision: { ...cfg } }) });
  assert.strictEqual(svc.enabledFor('toolSelection'), false);
  assert.strictEqual(svc.enabledFor('commandGuard'), true);
  assert.strictEqual(svc.enabledFor('anything'), true);
  const svc2 = new decisionMod.DecisionService({
    getSettings: () => ({ decision: { enabled: false } }),
  });
  assert.strictEqual(svc2.enabledFor('commandGuard'), false);
});

testAsync('decision-service: choice/score/noul 置信回退与解析', async () => {
  const state = {
    decision: {
      enabled: true,
      provider: 'compatible',
      apiUrl: 'http://127.0.0.1:8000/v1/systemone',
      model: 'jev-latest',
      confidenceThreshold: 0.5,
      guardThreshold: 0.85,
      cache: false,
    },
  };
  let lastBody = null;
  const mockFetch = async (url, init) => {
    lastBody = JSON.parse(init.body);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        answers: {
          v: { type: 'choice', choice: 'b', confidence: 0.9, probabilities: { a: 0.1, b: 0.9 } },
          u: {
            type: 'choice',
            choice: 'a',
            confidence: 0.3,
            probabilities: { a: 0.4, b: 0.35, c: 0.25 },
          },
          r: { type: 'noul', noul: 0.95 },
          r2: { type: 'noul', noul: 0.6 },
          s: { type: 'score', score: 1.2, confidence: 0.8 },
        },
        usage: { input_tokens: 10, output_tokens: 0 },
      }),
    };
  };
  const svc = new decisionMod.DecisionService({
    getSettings: () => state,
    persistSettings: () => {},
    fetchImpl: mockFetch,
  });
  const c1 = await svc.choice('s', 'q', { a: 'A', b: 'B' }, { key: 'v' });
  assert.strictEqual(c1.value, 'b');
  const c2 = await svc.choice('s', 'q', { a: 'A', b: 'B', c: 'C' }, { key: 'u' });
  assert.strictEqual(c2.value, null);
  assert.strictEqual(c2.lowConfidence, true);
  const n1 = await svc.noul('s', 'q', { key: 'r', threshold: 0.85 });
  assert.strictEqual(n1.value, true);
  const n2 = await svc.noul('s', 'q', { key: 'r2', threshold: 0.85 });
  assert.strictEqual(n2.value, null, '0.6 概率在 0.85 阈值下应弃权');
  const sc = await svc.score('s', 'q', ['l1', 'l2', 'l3'], { key: 's' });
  assert.strictEqual(sc.value, 1.2);
  assert.strictEqual(lastBody.model, 'jev-latest');
  assert.ok(lastBody.state);
});

testAsync('decision-service: 未启用时不发请求', async () => {
  let called = false;
  const svc = new decisionMod.DecisionService({
    getSettings: () => ({ decision: { enabled: false } }),
    fetchImpl: async () => {
      called = true;
      return { ok: true, status: 200, json: async () => ({ answers: {} }) };
    },
  });
  const r = await svc.call('s', { q: { type: 'noul', instructions: 'x' } });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(called, false);
});

// ---- 配置门控工具（生图 / 决策模型）----
console.log('\n配置门控工具（生图 / 决策模型）:');
{
  const vm = require('vm');
  const toolsContent = fs.readFileSync(
    require('path').join(__dirname, '../src/renderer/js/tools-def.js'),
    'utf-8',
  );
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(toolsContent, ctx);

  test('tools-def: 生图/决策工具仅在配置后可见，且配置后自动启用', () => {
    const off = { llm: {}, imageGen: {}, decision: { enabled: false } };
    const on = {
      llm: {},
      imageGen: { apiUrl: 'https://x/v1/images/generations', model: 'm' },
      decision: { enabled: true, usages: { llmTool: true } },
    };
    const defs = [{ name: 'generateImage' }, { name: 'decisionModel' }, { name: 'calculator' }];
    assert.deepStrictEqual(
      ctx.filterToolDefsByConfig(defs, off).map((d) => d.name),
      ['calculator'],
    );
    assert.deepStrictEqual(
      ctx.filterToolDefsByConfig(defs, on).map((d) => d.name),
      ['generateImage', 'decisionModel', 'calculator'],
    );
    // 请求侧过滤（filterToolsByConfig 基于 schema 的 function.name）
    const schemas = [
      { function: { name: 'generateImage' } },
      { function: { name: 'decisionModel' } },
      { function: { name: 'calculator' } },
    ];
    assert.deepStrictEqual(
      ctx.filterToolsByConfig(schemas, off).map((t) => t.function.name),
      ['calculator'],
    );
    assert.strictEqual(ctx.filterToolsByConfig(schemas, on).length, 3);
    // 自动启用：配置后忽略手动关闭
    assert.strictEqual(ctx.isToolEnabledForSettings('generateImage', on), true);
    assert.strictEqual(ctx.isToolEnabledForSettings('decisionModel', on), true);
    assert.strictEqual(ctx.isToolEnabledForSettings('generateImage', off), false);
    assert.strictEqual(
      ctx.isToolEnabledForSettings('generateImage', { ...on, tools: { generateImage: false } }),
      true,
      '配置后自动启用',
    );
    assert.strictEqual(
      ctx.isToolEnabledForSettings('calculator', { tools: { calculator: false } }),
      false,
      '普通工具仍可手动关闭',
    );
    // 决策模型关闭 llmTool 开关时，决策工具不可见
    assert.strictEqual(
      ctx.isToolEnabledForSettings('decisionModel', {
        decision: { enabled: true, usages: { llmTool: false } },
      }),
      false,
    );
  });

  test('tools-def: decisionModel 已注册 schema 与元数据', () => {
    const schemas = ctx.getToolSchemas({ decisionModel: true }, 'chat');
    const dm = Array.isArray(schemas)
      ? schemas.find((t) => t.function?.name === 'decisionModel')
      : schemas.decisionModel;
    assert.ok(dm, '缺少 decisionModel schema');
    assert.strictEqual(dm.function.name, 'decisionModel');
    assert.deepStrictEqual([...dm.function.parameters.required], ['type', 'instructions']);
    assert.ok(toolsContent.includes("{ name: 'decisionModel'"), '缺少工具元数据');
    assert.ok(toolsContent.includes("'decisionModel',"), 'Code/Babe 白名单缺少决策工具');
  });

  test('tools-def: normalizeDecisionCriteria 兼容多种模型写法', () => {
    // choice：对象
    assert.deepStrictEqual(
      Object.keys(ctx.normalizeDecisionCriteria('choice', { 711: '便利店', 罗森: '便利店' }).map),
      ['711', '罗森'],
    );
    // choice：字符串数组（新 schema 推荐格式）
    assert.deepStrictEqual(
      Object.keys(ctx.normalizeDecisionCriteria('choice', ['711', '罗森']).map),
      ['711', '罗森'],
    );
    // choice：官方风格对象数组
    const c1 = ctx.normalizeDecisionCriteria('choice', [
      { option: '711', description: '便利店快餐' },
      { option: '罗森', description: '便利店快餐' },
    ]);
    assert.strictEqual(c1.map['711'], '便利店快餐');
    // choice：单键对象数组（模型实测写法）
    const c2 = ctx.normalizeDecisionCriteria('choice', [
      { 711: '便利店快餐' },
      { 罗森: '便利店快餐' },
    ]);
    assert.deepStrictEqual(Object.keys(c2.map), ['711', '罗森']);
    // choice：JSON 字符串
    const c3 = ctx.normalizeDecisionCriteria('choice', '["711","罗森"]');
    assert.deepStrictEqual(Object.keys(c3.map), ['711', '罗森']);
    // choice：无 criteria，从问题文本"A还是B"推断
    const c4 = ctx.normalizeDecisionCriteria('choice', undefined, {
      instructions: '明天中午吃711还是罗森？',
    });
    assert.deepStrictEqual(Object.keys(c4.map), ['711', '罗森']);
    assert.strictEqual(c4.derived, true);
    // choice：无 criteria 且是长句 → 报错
    assert.ok(
      ctx.normalizeDecisionCriteria('choice', undefined, {
        instructions: '请综合学业、心理和现实情况判断是否应该请假',
      }).error,
    );
    // choice：不足两个选项报错
    assert.ok(ctx.normalizeDecisionCriteria('choice', ['711']).error);
    // score：字符串数组 / 对象数组 / 索引对象
    assert.deepStrictEqual(
      [...ctx.normalizeDecisionCriteria('score', ['低', '中', '高']).list],
      ['低', '中', '高'],
    );
    assert.deepStrictEqual(
      [
        ...ctx.normalizeDecisionCriteria('score', [
          { name: '低', description: '不紧急' },
          { name: '高', description: '紧急' },
        ]).list,
      ],
      ['低（不紧急）', '高（紧急）'],
    );
    assert.deepStrictEqual(
      [...ctx.normalizeDecisionCriteria('score', { 0: '低', 1: '高' }).list],
      ['低', '高'],
    );
    // score：无 criteria，从 instructions 的 "1-5分" 推断量表
    const s1 = ctx.normalizeDecisionCriteria('score', undefined, {
      instructions: '请从1-5分打分，5分最支持请假',
    });
    assert.deepStrictEqual([...s1.list], ['1', '2', '3', '4', '5']);
    assert.strictEqual(s1.derived, true);
    // score：显式 scale 参数
    const s2 = ctx.normalizeDecisionCriteria('score', undefined, { scale: '0-10' });
    assert.strictEqual(s2.list.length, 11);
    assert.strictEqual(s2.list[0], '0');
    // score：criteria 传数字（量表上限）
    const s3 = ctx.normalizeDecisionCriteria('score', 5);
    assert.deepStrictEqual([...s3.list], ['1', '2', '3', '4', '5']);
    // score：字符串 "1~5" 也算量表
    assert.deepStrictEqual(
      [...ctx.normalizeDecisionCriteria('score', '1~5').list],
      ['1', '2', '3', '4', '5'],
    );
    // score：提到"评分"但无量表 → 回退标准 1-5
    const s4 = ctx.normalizeDecisionCriteria('score', undefined, {
      instructions: '请为该方案评分',
    });
    assert.deepStrictEqual([...s4.list], ['1', '2', '3', '4', '5']);
    assert.strictEqual(s4.derived, true);
    // score：完全无线索 → 报错
    assert.ok(
      ctx.normalizeDecisionCriteria('score', undefined, { instructions: '判断是否请假' }).error,
    );
    assert.ok(ctx.normalizeDecisionCriteria('score', []).error);
    // 未知类型
    assert.ok(ctx.normalizeDecisionCriteria('foo', []).error);
  });
}

// ---- 主进程网络代理（net-proxy）----
console.log('\n主进程网络代理（net-proxy）:');
const netProxyMod = require('../src/main/net-proxy');

test('parsePacResult: PROXY/SOCKS5/DIRECT/multi', () => {
  const t = netProxyMod._test;
  assert.strictEqual(t.parsePacResult('PROXY 127.0.0.1:7890'), 'http://127.0.0.1:7890');
  assert.strictEqual(t.parsePacResult('SOCKS5 127.0.0.1:1080'), 'socks5://127.0.0.1:1080');
  assert.strictEqual(t.parsePacResult('DIRECT'), null);
  assert.strictEqual(t.parsePacResult('PROXY 1.1.1.1:1;PROXY 2.2.2.2:2'), 'http://1.1.1.1:1');
  assert.strictEqual(t.parsePacResult(''), null);
  assert.strictEqual(t.parsePacResult(null), null);
});

test('normalizeProxyUrl: 补全协议前缀', () => {
  const t = netProxyMod._test;
  assert.strictEqual(t.normalizeProxyUrl('127.0.0.1:7890'), 'http://127.0.0.1:7890');
  assert.strictEqual(t.normalizeProxyUrl('http://127.0.0.1:7890'), 'http://127.0.0.1:7890');
  assert.strictEqual(
    t.normalizeProxyUrl('socks5://u:p@127.0.0.1:1080'),
    'socks5://u:p@127.0.0.1:1080',
  );
  assert.strictEqual(t.normalizeProxyUrl('  '), null);
  assert.strictEqual(t.normalizeProxyUrl(null), null);
});

// 说明：setConfig 在 manual/none 模式下无 await（body 同步完成），可同步断言；
// system 模式依赖 Electron session（测试环境不可用），由 getProxyUrlForUrl 内部 try/catch 回退 null。
test('isBypassed: loopback 恒直连 + 手动 bypass 列表匹配', () => {
  const t = netProxyMod._test;
  netProxyMod.setConfig({
    mode: 'manual',
    http: '127.0.0.1:7890',
    https: '',
    bypass: 'localhost,127.0.0.1,*.local,<local>',
  });
  assert.strictEqual(t.isBypassed('http://localhost:3000/x'), true);
  assert.strictEqual(t.isBypassed('https://127.0.0.1:9/'), true);
  assert.strictEqual(t.isBypassed('https://api.example.com/'), false);
  assert.strictEqual(t.isBypassed('https://a.b.local/'), true);
  assert.strictEqual(t.isBypassed('https://example.local/'), true);
  assert.strictEqual(t.isBypassed('not a url'), false, '非法 URL 直接放行（不误伤）');
  // 未命中 bypass → 该代理 URL 的 dispatcher（缓存的 ProxyAgent）
  const agent = t.getAgent('http://127.0.0.1:7890');
  assert.ok(agent, '手动代理应创建 undici ProxyAgent');
  assert.strictEqual(t.getAgent('http://127.0.0.1:7890'), agent, '同代理 URL 复用缓存 dispatcher');
});

test('applyEnv: manual 模式注入子进程代理环境变量 / none 清除', () => {
  netProxyMod.setConfig({
    mode: 'manual',
    http: 'http://127.0.0.1:7890',
    https: '',
    bypass: 'localhost,127.0.0.1',
  });
  assert.strictEqual(process.env.HTTP_PROXY, 'http://127.0.0.1:7890');
  assert.strictEqual(process.env.HTTPS_PROXY, 'http://127.0.0.1:7890');
  assert.ok(process.env.NO_PROXY.includes('localhost'));
  netProxyMod.setConfig({ mode: 'none', http: '', https: '', bypass: '' });
  assert.strictEqual(process.env.HTTP_PROXY, undefined);
  assert.strictEqual(process.env.NO_PROXY, undefined);
  netProxyMod.setConfig({
    mode: 'manual',
    http: 'socks5://127.0.0.1:1080',
    https: '',
    bypass: 'localhost',
  });
  assert.strictEqual(
    process.env.HTTP_PROXY,
    'socks5://127.0.0.1:1080',
    'socks5 代理同样注入（undici/npm 均支持）',
  );
  netProxyMod.setConfig({ mode: 'none', http: '', https: '', bypass: '' });
});

// ---- 更新检查 / 通知 / 模态框 UI 接线 ----
console.log('\n更新检查 / 通知 / 模态框 UI 接线:');
const readSrc = (rel) =>
  rel === 'main/main.js'
    ? readMainSource()
    : fs.readFileSync(path_.join(__dirname, '../src/' + rel), 'utf-8');
const mainJsContent = readSrc('main/main.js');
const preloadContent2 = readPreloadSource();
const indexHtmlContent = readSrc('renderer/pages/index.html');
const settingsPartContent = readAppParts('06b-settings');
const appUtilsContent = readSrc('renderer/js/app-utils.js');
const dlManagerContent = readSrc('renderer/js/download-manager.js');
const chatUiContent = readAppParts('05-chat');
const historyContent = readAppParts('07-history');
const themeJsContent = readSrc('renderer/js/theme.js');
const componentsCssContent = readSrc('renderer/css/components.css');
const chatCssContent = readSrc('renderer/css/chat.css');
const pcbedaCssContent = readSrc('renderer/css/pcbeda.css');
const cipypcadCssContent = readSrc('renderer/css/cipypcad.css');
const pcbedaJsContent = readSrc('renderer/js/pcbeda.js');
const cipypcadJsContent = readSrc('renderer/js/cipypcad.js');

test('main.js: updates 默认值（autoCheckEnabled/intervalHours/lastResult）+ notifications.updateAvailable', () => {
  const d = mainJsContent.match(
    /updates:\s*\{[\s\S]*?autoCheckEnabled:\s*true[\s\S]*?intervalHours:\s*6[\s\S]*?lastCheckedAt:[\s\S]*?lastResult:\s*null[\s\S]*?\}/,
  );
  assert.ok(d, 'updates 默认值块未找到');
  assert.ok(
    /updateAvailable:\s*true/.test(mainJsContent),
    'notifications 默认缺少 updateAvailable',
  );
});

test('main.js: updates:check / updates:save / updates:openRelease IPC + 自动检查调度', () => {
  assert.ok(mainJsContent.includes("ipcMain.handle('updates:check'"), '缺 updates:check');
  assert.ok(mainJsContent.includes("ipcMain.handle('updates:save'"), '缺 updates:save');
  assert.ok(
    mainJsContent.includes("ipcMain.handle('updates:openRelease'"),
    '缺 updates:openRelease',
  );
  assert.ok(mainJsContent.includes('scheduleAutoUpdateCheck()'), '缺自动检查调度');
  assert.ok(
    /setTimeout\(\(\) => \{ runAutoUpdateCheck\(\)\.catch/,
    mainJsContent,
    '缺启动延迟检查',
  );
  assert.ok(
    mainJsContent.includes('updates:check 手动检查不重复弹通知') ||
      mainJsContent.includes('手动检查不重复弹通知'),
    '缺手动检查注释说明',
  );
  assert.ok(mainJsContent.includes("'openai-responses'"), 'main.js 缺 responses provider 分支');
  assert.ok(
    /provider === 'openai-responses'[\s\S]{0,200}\/responses/.test(mainJsContent),
    'llm:fetchModels 缺 responses 分支',
  );
});

test('preload.js: updatesCheck / updatesSave / updatesOpenRelease 暴露', () => {
  assert.ok(
    preloadContent2.includes("updatesCheck: () => ipcRenderer.invoke('updates:check')"),
    '缺 updatesCheck',
  );
  assert.ok(
    /updatesSave:\s*\(cfg(?:\s*:\s*[^)]+)?\)\s*=>\s*ipcRenderer\.invoke\('updates:save',\s*cfg\)/.test(
      preloadContent2,
    ),
    '缺 updatesSave',
  );
  assert.ok(
    preloadContent2.includes(
      /updatesOpenRelease:\s*\(url(?:\s*:\s*[^)]+)?\)\s*=>\s*ipcRenderer\.invoke\('updates:openRelease',\s*url\)/.test(
        preloadContent2,
      ),
    ),
    '缺 updatesOpenRelease',
  );
});

test('index.html: 「更新」tab（侧栏末尾 + 面板 + 手动检查 + 频率）+ 通知新分类 + provider 下拉×2', () => {
  assert.ok(/settings-tab" data-tab="updates"/.test(indexHtmlContent), '侧栏缺「更新」tab');
  assert.ok(/settings-panel" data-tab="updates"/.test(indexHtmlContent), '缺「更新」面板');
  assert.ok(indexHtmlContent.includes('id="setting-updates-auto"'), '缺自动检查开关');
  assert.ok(indexHtmlContent.includes('id="setting-updates-interval"'), '缺检查间隔下拉');
  assert.ok(indexHtmlContent.includes('id="btn-updates-check"'), '缺立即检查按钮');
  assert.ok(indexHtmlContent.includes('id="btn-updates-open-release"'), '缺打开 Releases 按钮');
  assert.ok(indexHtmlContent.includes('id="setting-notify-update"'), '通知页缺「发现新版本」开关');
  const providerSelect = (id) => {
    const m = indexHtmlContent.match(new RegExp('id="' + id + '"[\\s\\S]*?<\\/select>'));
    return m ? m[0] : '';
  };
  assert.ok(
    providerSelect('setting-llm-provider').includes('value="openai-responses"'),
    '设置页 provider 缺 Responses 选项',
  );
  assert.ok(
    providerSelect('ob-llm-provider').includes('value="openai-responses"'),
    '引导向导 provider 缺 Responses 选项',
  );
});

test('06: notifyToggles 含 updateAvailable + loadSettingsPage 恢复更新设置', () => {
  assert.ok(
    settingsPartContent.includes("{ id: 'setting-notify-update', key: 'updateAvailable' }"),
    'notifyToggles 缺 updateAvailable',
  );
  assert.ok(
    settingsPartContent.includes('updAutoEl.checked = upd.autoCheckEnabled !== false'),
    'loadSettingsPage 缺更新开关恢复',
  );
  assert.ok(settingsPartContent.includes('window.api.updatesSave'), '更新设置保存接线缺失');
  assert.ok(settingsPartContent.includes('btnUpdatesCheck'), '立即检查接线缺失');
});

test('模态框渐显渐隐：CSS fadeIn 替换 slideUp/scale + fadeOut 机制', () => {
  assert.ok(
    /\.modal \{[\s\S]*?animation: fadeIn 0\.25s ease;/.test(componentsCssContent),
    '.modal 未改为 fadeIn',
  );
  assert.ok(!/\.modal \{[\s\S]*?slideUp/.test(componentsCssContent), '.modal 仍用 slideUp');
  assert.ok(componentsCssContent.includes('.modal-fade-out'), 'components.css 缺 .modal-fade-out');
  assert.ok(
    componentsCssContent.includes('@keyframes fadeOut'),
    'components.css 缺 fadeOut keyframes',
  );
  assert.ok(
    /\.tools-modal-backdrop\.open \.tools-modal \{[\s\S]*?fadeIn/.test(componentsCssContent),
    '工具组内层缺 open 渐显',
  );
  assert.ok(
    /\.sub-agent-modal-dialog \{[\s\S]*?animation: fadeIn 0\.2s ease;/.test(chatCssContent),
    '子代理弹窗未改 fadeIn',
  );
  assert.ok(!chatCssContent.includes('subAgentModalIn'), 'subAgentModalIn 应已删除');
  assert.ok(
    /\.pcb-modal \{[\s\S]*?animation: fadeIn/.test(pcbedaCssContent),
    'pcbeda.css 缺 fadeIn',
  );
  assert.ok(pcbedaCssContent.includes('.pcb-modal.modal-fade-out'), 'pcbeda.css 缺渐隐规则');
  assert.ok(
    /\.cad-modal \{[\s\S]*?animation: cadFadeIn/.test(cipypcadCssContent),
    'cipypcad 内层缺渐显',
  );
  assert.ok(cipypcadCssContent.includes('@keyframes cadFadeOut'), 'cipypcad 缺 cadFadeOut');
});

test('模态框渐隐：app-utils helper + 关闭点接线', () => {
  assert.ok(/function fadeOutHide\(el, cb\)/.test(appUtilsContent), 'app-utils 缺 fadeOutHide');
  assert.ok(/function fadeOutRemove\(el, cb\)/.test(appUtilsContent), 'app-utils 缺 fadeOutRemove');
  assert.ok(appUtilsContent.includes('MODAL_FADE_MS = 200'), '渐隐时长常量缺失');
  // 主应用关闭点
  assert.ok(chatUiContent.includes('fadeOutRemove(modal)'), '子代理弹窗关闭未接 fadeOutRemove');
  assert.ok(chatUiContent.includes('fadeOutHide(imagePreviewModal)'), '图片预览关闭未接');
  assert.ok(chatUiContent.includes('fadeOutHide(toolAuthModal, () =>'), '工具授权镜像关闭未接');
  assert.ok(historyContent.includes('fadeOutHide(modal)'), 'confirm/message 关闭未接');
  assert.ok(historyContent.includes('fadeOutRemove(overlay)'), '动态 input/confirm 关闭未接');
  assert.ok(dlManagerContent.includes('fadeOutHide($(MODAL_ID))'), '下载管理器关闭未接');
  assert.ok(dlManagerContent.includes('fadeOutHide($(ADD_MODAL_ID))'), '添加下载关闭未接');
  assert.ok(mainJsContent.includes('fadeOutHide') === false, 'main.js 不应出现渲染层 helper');
  // 子应用关闭点
  assert.ok(pcbedaJsContent.includes('modal-fade-out'), 'pcbeda showModal 缺渐隐');
  assert.ok(
    cipypcadJsContent.includes("classList.add('modal-fade-out')"),
    'cipypcad hideSavePrompt 缺渐隐',
  );
});

test('模态框动效开关（设置页「动效」）: 默认值 / 开关 / 禁用规则 / 即时关闭', () => {
  assert.ok(/modalAnimations: true/.test(mainJsContent), 'main.js 缺 modalAnimations 默认值');
  assert.ok(
    indexHtmlContent.includes('id="setting-ui-modal-animations"'),
    '动效页缺模态框动画开关',
  );
  assert.ok(/setting-ui-modal-animations[^]*模态框/.test(indexHtmlContent), '开关说明文案缺失');
  assert.ok(
    themeJsContent.includes('data-modal-animations'),
    'theme.js init 缺 data-modal-animations',
  );
  assert.ok(
    /data-modal-animations', settings\.modalAnimations === false \? 'off' : 'on'/.test(
      themeJsContent,
    ),
    'theme.js 未按设置写属性',
  );
  assert.ok(
    settingsPartContent.includes(
      "document.getElementById('setting-ui-modal-animations').checked = s.modalAnimations !== false",
    ),
    'loadSettingsPage 缺模态框开关恢复',
  );
  assert.ok(
    settingsPartContent.includes("'setting-ui-modal-animations').addEventListener('change'"),
    '缺模态框开关 change 处理器',
  );
  assert.ok(
    /html\[data-modal-animations="off"\] \.modal-overlay[\s\S]*?\.modal,\s*$/.test(
      componentsCssContent,
    ) || componentsCssContent.includes('html[data-modal-animations="off"] .modal-overlay'),
    'components.css 缺禁用规则',
  );
  assert.ok(
    componentsCssContent.includes('html[data-modal-animations="off"] .modal-fade-out'),
    'components.css 缺 .modal-fade-out 禁用',
  );
  assert.ok(
    /html\[data-modal-animations="off"\] \.sub-agent-modal-dialog/.test(chatCssContent),
    'chat.css 缺子代理弹窗禁用规则',
  );
  assert.ok(
    appUtilsContent.includes('function _modalAnimationsEnabled()'),
    'app-utils 缺动效开关判断',
  );
  assert.ok(
    /data-modal-animations'\) !== 'off'/.test(appUtilsContent),
    'helper 未读 data-modal-animations',
  );
});

test('消息右键菜单：朗读（清空当前朗读队列并朗读）', () => {
  assert.ok(
    chatUiContent.includes('function getMessagePlainText(messageElement)'),
    '缺消息正文提取 helper',
  );
  assert.ok(
    chatUiContent.includes('function makeMenuEntry(icon, label, color)'),
    '缺右键菜单条目 helper',
  );
  const zh = JSON.parse(
    fs.readFileSync(require('path').join(__dirname, '../src/shared/locales/zh-CN.json'), 'utf-8'),
  );
  assert.ok(
    chatUiContent.includes(
      "makeMenuEntry('fa-volume-high', t('js.08messagecontextmenu.8f84b8a0'))",
    ) && zh['js.08messagecontextmenu.8f84b8a0'] === '朗读',
    '右键菜单缺「朗读」项',
  );
  assert.ok(/menu\.append\(speakItem\s*,/.test(chatUiContent), '朗读项未加入菜单');
  assert.ok(
    /window\.VoiceUI\.speakText\(text\)/.test(chatUiContent),
    '朗读未调用 VoiceUI.speakText',
  );
  assert.ok(/ttsEnabled === false[\s\S]*?showToast/.test(chatUiContent), 'TTS 关闭时缺提示');
  assert.ok(
    /reasoning-section, \.tool-call, \.message-time/.test(chatUiContent),
    '提取文本未排除推理/工具调用/时间戳',
  );
});

// ---- IME Engine ----
console.log('\nIME Engine:');
const ImeEngine = require('../src/renderer/js/oskey/ime-engine.js');

const mockZh = {
  v: 1,
  syll: [
    'ai',
    'an',
    'hao',
    'ni',
    'o',
    'wo',
    'men',
    'xin',
    'huo',
    'zhong',
    'guo',
    'bei',
    'jing',
    'lv',
    'lve',
    'nv',
  ],
  chars: {
    ai: [
      ['爱', 1516399],
      ['艾', 212019],
    ],
    an: [
      ['安', 867275],
      ['案', 120000],
    ],
    hao: [
      ['好', 7259684],
      ['号', 513737],
    ],
    ni: [
      ['你', 1422192],
      ['泥', 120657],
    ],
    o: [
      ['哦', 3563330],
      ['噢', 496080],
    ],
    wo: [
      ['我', 29569261],
      ['握', 340839],
    ],
    men: [
      ['们', 509405],
      ['门', 120000],
    ],
    xin: [
      ['心', 2000000],
      ['新', 1500000],
    ],
    huo: [
      ['火', 1200000],
      ['货', 1100000],
    ],
    zhong: [
      ['中', 3000000],
      ['重', 200000],
    ],
    guo: [
      ['国', 2500000],
      ['果', 300000],
    ],
    lv: [
      ['绿', 3000000],
      ['律', 1800000],
      ['旅', 900000],
    ],
    nv: [
      ['女', 2500000],
      ['恧', 100],
    ],
    lve: [
      ['略', 1200000],
      ['掠', 800000],
    ],
    bei: [
      ['北', 1000000],
      ['杯', 900000],
    ],
    jing: [
      ['京', 800000],
      ['景', 700000],
    ],
  },
  words: {
    nihao: [
      ['你好', 332885],
      ['拟好', 3685],
    ],
    women: [
      ['我们', 509405],
      ['窝门', 100],
    ],
    xinhuo: [
      ['新货', 800000],
      ['心火', 750000],
    ],
    zhongguo: [['中国', 1200000]],
    beijing: [['北京', 1000000]],
  },
  codes: ['nihao', 'women', 'xinhuo', 'zhongguo', 'beijing'],
  abbr: {
    nh: [
      ['你好', 332885],
      ['女孩', 200000],
    ],
    wm: [['我们', 509405]],
  },
};

const mockEn = ['apple', 'apples', 'applet', 'applaud', 'applause'];
const mockDe = ['ein', 'eine', 'einem', 'einer', 'einen'];

function makeEngine() {
  const e = new ImeEngine();
  assert.ok(e.initZh(JSON.parse(JSON.stringify(mockZh))));
  e.initEn(mockEn.slice());
  e.initDe(mockDe.slice());
  return e;
}

function wordsOf(engine, input, opts) {
  return engine
    .getCandidates(input, Object.assign({ maxLength: 10, limit: 8 }, opts || {}))
    .map((x) => x.word);
}

test('exact word match ranked first (nihao -> 你好)', () => {
  const r = wordsOf(makeEngine(), 'nihao');
  assert.strictEqual(r[0], '你好');
  assert.ok(r.includes('拟好'));
});

test('single syllable char first (wo -> 我)', () => {
  const r = wordsOf(makeEngine(), 'wo');
  assert.strictEqual(r[0], '我');
});

test('multi-syllable exact word (wo men -> 我们)', () => {
  const r = wordsOf(makeEngine(), 'women');
  assert.strictEqual(r[0], '我们');
});

test('combo must not override exact match', () => {
  // 'zhongguo' 存在完整词 中国，组合候选(中+国)不得压过它
  const r = wordsOf(makeEngine(), 'zhongguo');
  assert.strictEqual(r[0], '中国');
  const zhEntry = makeEngine()
    .getCandidates('zhongguo', { maxLength: 10, limit: 8 })
    .find((x) => x.word === '中国');
  assert.strictEqual(zhEntry.type, 'exact');
});

test('abbr (简拼) works', () => {
  const r = wordsOf(makeEngine(), 'nh');
  assert.ok(r.includes('你好'));
});

test('syllable splitting avoids fake syllables', () => {
  const e = makeEngine();
  assert.strictEqual(e._isSyllable('nihao'), false);
  assert.strictEqual(e._isSyllable('ni'), true);
  assert.strictEqual(e._isSyllable('hao'), true);
});

test('single syllable skips sub-segment chars (ai -> 爱 first)', () => {
  const r = wordsOf(makeEngine(), 'ai');
  assert.strictEqual(r[0], '爱');
  assert.ok(!r.includes('哦')); // 不应混入 a/i 拆分后的单字
});

test('predictEn returns prefix matches', () => {
  assert.deepStrictEqual(makeEngine().predictEn('appl', 3), ['apple', 'apples', 'applet']);
});

test('predictDe returns prefix matches (case insensitive)', () => {
  assert.deepStrictEqual(makeEngine().predictDe('Ein', 3), ['ein', 'eine', 'einem']);
});

test('empty input returns no candidates', () => {
  assert.deepStrictEqual(makeEngine().getCandidates(''), []);
  assert.deepStrictEqual(makeEngine().getCandidates('123!@#'), []);
});

// ---- OskIme Manager ----
console.log('\nOskIme Manager:');
const OskIme = require('../src/renderer/js/oskey/oskey-ime.js');

function makeOsk() {
  global.ImeEngineInstance = makeEngine();
  const o = new OskIme();
  o.setMode('zh');
  return o;
}

test('OskIme buffers letters and exposes candidates', () => {
  const o = makeOsk();
  o.typeLetter('n');
  o.typeLetter('i');
  o.typeLetter('h');
  o.typeLetter('a');
  o.typeLetter('o');
  assert.strictEqual(o.getState().buffer, 'nihao');
  const cands = o.getState().candidates;
  assert.strictEqual(cands[0].word, '你好');
});

test('OskIme commitSelected commits by index', () => {
  const o = makeOsk();
  o.typeLetter('w');
  o.typeLetter('o');
  assert.strictEqual(o.commitSelected(0), '我');
  assert.strictEqual(o.getState().buffer, '');
});

test('OskIme backspace removes last letter', () => {
  const o = makeOsk();
  o.typeLetter('w');
  o.typeLetter('o');
  o.backspace();
  assert.strictEqual(o.getState().buffer, 'w');
});

test('OskIme en mode predicts via engine', () => {
  const o = makeOsk();
  o.setMode('en');
  const preds = o.predict('appl');
  assert.ok(preds.includes('apple'));
});

test('OskIme shift controls letter case', () => {
  const o = makeOsk();
  o.shift = true;
  assert.strictEqual(o.letterForInsert('a'), 'A');
  o.shift = false;
  assert.strictEqual(o.letterForInsert('a'), 'a');
});

test('OskIme v acts as ü (lv -> 绿)', () => {
  const o = makeOsk();
  o.typeLetter('l');
  o.typeLetter('v');
  assert.strictEqual(o.getState().buffer, 'lü'); // 展示 ü
  assert.strictEqual(o.getState().candidates[0].word, '绿');
  o.typeLetter('e');
  assert.strictEqual(o.getState().buffer, 'lüe');
});

test('OskIme accepts ü key in zh (lü -> 绿)', () => {
  const o = makeOsk();
  o.typeLetter('l');
  o.typeLetter('ü');
  assert.strictEqual(o.getState().buffer, 'lü');
  assert.strictEqual(o.getState().candidates[0].word, '绿');
});

test('OskIme backspace works on ü buffer', () => {
  const o = makeOsk();
  o.typeLetter('n');
  o.typeLetter('v');
  o.backspace();
  assert.strictEqual(o.getState().buffer, 'n');
});

test('OskIme letterForInsert uppercases German umlauts', () => {
  const o = makeOsk();
  o.setMode('de');
  o.shift = true;
  assert.strictEqual(o.letterForInsert('ä'), 'Ä');
  assert.strictEqual(o.letterForInsert('ü'), 'Ü');
  assert.strictEqual(o.letterForInsert('ß'), 'ẞ');
  o.shift = false;
  assert.strictEqual(o.letterForInsert('ä'), 'ä');
  assert.strictEqual(o.letterForInsert('ß'), 'ß');
});

// ---- 文档导入 / Office 工具 / PPT Maker 回归 ----

test('LLM 重试事件按 sessionKey 过滤，避免串到其他会话', () => {
  const fsLocal = require('fs');
  const pathLocal = require('path');
  const agentContent = fsLocal.readFileSync(
    pathLocal.join(__dirname, '../src/renderer/js/agent.js'),
    'utf-8',
  );
  const mainContent = readMainSource();
  const codeContent = readAppParts('08-code');
  assert.ok(
    agentContent.includes('info.sessionKey && info.sessionKey !== this.sessionKey'),
    'agent.js 应按 sessionKey 过滤重试事件',
  );
  assert.ok(
    codeContent.includes('info.sessionKey && info.sessionKey !== ag.sessionKey'),
    'code-mode 应按 sessionKey 过滤重试事件',
  );
  assert.ok(
    mainContent.includes('sessionKey: options.sessionKey || null'),
    '主进程广播重试事件应携带 sessionKey',
  );
});

test('多模态工具结果（读图/截图）必须回填工具卡片完成状态', () => {
  const fsLocal = require('fs');
  const pathLocal = require('path');
  const agentContent = fsLocal.readFileSync(
    pathLocal.join(__dirname, '../src/renderer/js/agent.js'),
    'utf-8',
  );
  // Chat 模式工具卡片只监听 onToolCall：多模态分支 continue 前必须发射 done，
  // 否则卡片会永久停留在"执行中"。
  const branchIdx = agentContent.indexOf('toolResult._multimodal && toolResult.imageUrl');
  assert.ok(branchIdx !== -1, '应存在多模态工具结果分支');
  const branch = agentContent.slice(branchIdx, branchIdx + 2600);
  assert.ok(
    branch.includes("this.onToolCall(toolName, args, 'done', uiResult, tc.id)"),
    '多模态分支应通知 UI 工具已完成',
  );
  // UI 事件只发一次，且展示副本不含 base64 图片
  assert.strictEqual(
    (agentContent.match(/onMessage\('tool-result'/g) || []).length,
    1,
    'tool-result 事件应只发射一次',
  );
  assert.ok(
    agentContent.includes('multimodal: true, text: toolResult.text'),
    'UI 卡片展示副本应只含文字摘要，不带 base64',
  );
});

test('Office 硬解工具改名并新增正规 Word/PPT 工具', () => {
  const fsLocal = require('fs');
  const pathLocal = require('path');
  const toolsDef = fsLocal.readFileSync(
    pathLocal.join(__dirname, '../src/renderer/js/tools-def.js'),
    'utf-8',
  );
  for (const name of ['officeDocument', 'officeRaw']) {
    assert.ok(toolsDef.includes(`name: '${name}'`), `tools-def 应包含 ${name}`);
  }
  for (const act of [
    'unpack',
    'repack',
    'wordExtract',
    'wordCreate',
    'wordFillTemplate',
    'wordMetadata',
    'wordStyles',
    'pptCreate',
  ]) {
    assert.ok(toolsDef.includes(`'${act}'`), `tools-def 应支持动作 ${act}`);
  }
  assert.ok(toolsDef.includes("category: 'Office'"), 'Office 工具应统一归类为 Office');
  assert.ok(
    !toolsDef.includes("name: 'officeUnpack'"),
    '旧 officeUnpack 名称不应再作为工具定义出现',
  );
});

test('app.js 以 ESM 形式生成并作为 module 加载', () => {
  const fsLocal = require('fs');
  const pathLocal = require('path');
  const appContent = fsLocal.readFileSync(
    pathLocal.join(__dirname, '../src/renderer/js/app.js'),
    'utf8',
  );
  const indexHtml = fsLocal.readFileSync(
    pathLocal.join(__dirname, '../src/renderer/pages/index.html'),
    'utf-8',
  );
  assert.ok(appContent.trimStart().startsWith('/*'), 'app.js 应保留生成头注释');
  assert.ok(
    /export\s*\{[\s\S]*?as default/.test(appContent),
    'app.js 应为 ESM（默认导出初始化 Promise）',
  );
  assert.ok(
    appContent.includes('appReady.catch(reportBootstrapFailure)'),
    'app.js 应处理初始化失败',
  );
  assert.ok(
    indexHtml.includes('<script type="module" src="../js/app.js"></script>'),
    'index.html 应以 module 方式加载 app.js',
  );
});

test('Ctrl/Cmd+F 按页面路由：聊天搜索不泄露到其他标签页', () => {
  const fsLocal = require('fs');
  const pathLocal = require('path');
  const chatUi = readAppParts('05-chat');
  assert.ok(
    chatUi.includes("document.querySelector('.page.active')"),
    'Ctrl+F 路由应基于当前激活页面',
  );
  assert.ok(
    chatUi.includes('window.__pageSearchHandlers[pageId]'),
    'Ctrl+F 路由应查页面级搜索注册表',
  );
  assert.ok(
    !chatUi.includes(
      "if ((e.ctrlKey || e.metaKey) && (e.key === 'f' || e.key === 'F')) {\n        e.preventDefault();\n        if (isOpen())",
    ),
    '不应保留旧的无条件全局 Ctrl+F 处理',
  );
});

test('各模式历史接入虚拟滚动与搜索', () => {
  const fsLocal = require('fs');
  const pathLocal = require('path');
  const parts = ['07-history', '08-code', '09a-babe'];
  for (const part of parts) {
    const content = readAppParts(part);
    assert.ok(content.includes('HistoryList.attach'), `${part} 应接入 HistoryList 虚拟滚动`);
    assert.ok(content.includes('makeHistorySearch'), `${part} 应接入历史搜索`);
    // WebUI now renders backend state itself. The mirror stub never consumes a
    // snapshot, so materializing hidden rows on every refresh defeats virtualization.
    assert.ok(content.includes('HistoryList.setItems'), `${part} 应更新虚拟列表的数据源`);
    assert.doesNotMatch(
      content,
      /HistoryList\.materializeAll\s*\(/,
      `${part} 不应为已停用的 DOM 镜像构建全部历史项`,
    );
  }
  const historyList = fsLocal.readFileSync(
    pathLocal.join(__dirname, '../src/renderer/js/history-list.js'),
    'utf-8',
  );
  assert.ok(historyList.includes('window.HistoryList'), 'history-list.js 应暴露 HistoryList');
  assert.ok(historyList.includes('window.makeHistorySearch'), 'history-list.js 应暴露历史搜索工厂');
});

test('设置页支持搜索', () => {
  const fsLocal = require('fs');
  const pathLocal = require('path');
  const settingsPart = readAppParts('06b-settings');
  const indexHtml = fsLocal.readFileSync(
    pathLocal.join(__dirname, '../src/renderer/pages/index.html'),
    'utf-8',
  );
  assert.ok(
    settingsPart.includes("getElementById('settings-search-input')"),
    '设置搜索应绑定输入框',
  );
  assert.ok(settingsPart.includes("registerPageSearch?.('settings'"), '设置搜索应注册到页面级路由');
  assert.ok(indexHtml.includes('id="settings-search-input"'), '设置页应包含搜索输入框');
});

async function runDocumentToolTests() {
  const fsLocal = require('fs');
  const osLocal = require('os');
  const pathLocal = require('path');
  const tmp = fsLocal.mkdtempSync(pathLocal.join(osLocal.tmpdir(), 'cibyp-doc-tests-'));
  const asyncTest = async (name, fn) => {
    try {
      await fn();
      console.log(`  PASS: ${name}`);
      passed++;
    } catch (e) {
      console.log(`  FAIL: ${name} - ${e.message}`);
      failed++;
    }
  };

  console.log('Document Import & Office Tools:');

  await asyncTest('知识库导入拒绝二进制文件', async () => {
    const { importKnowledgeFile } = require('../src/main/document-import');
    const p = pathLocal.join(tmp, 'bin.png');
    fsLocal.writeFileSync(p, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]));
    const r = await importKnowledgeFile(p, { targetDir: tmp });
    assert.strictEqual(r.ok, false);
    assert.ok(r.error.includes('二进制'), '应提示二进制文件不可导入');
  });

  await asyncTest('知识库导入拒绝超大文件', async () => {
    const { importKnowledgeFile } = require('../src/main/document-import');
    const p = pathLocal.join(tmp, 'big.txt');
    const fd = fsLocal.openSync(p, 'w');
    fsLocal.closeSync(fd);
    fsLocal.truncateSync(p, 51 * 1024 * 1024);
    const r = await importKnowledgeFile(p, { targetDir: tmp });
    assert.strictEqual(r.ok, false);
    assert.ok(r.error.includes('过大'), '应提示文件过大');
  });

  await asyncTest('知识库导入 docx 使用 mammoth 提取文本', async () => {
    const { importKnowledgeFile } = require('../src/main/document-import');
    const docx = require('docx');
    const doc = new docx.Document({
      sections: [
        {
          children: [
            new docx.Paragraph({ children: [new docx.TextRun({ text: '知识库内容测试' })] }),
          ],
        },
      ],
    });
    const buf = await docx.Packer.toBuffer(doc);
    const p = pathLocal.join(tmp, 'doc.docx');
    fsLocal.writeFileSync(p, buf);
    const r = await importKnowledgeFile(p, { targetDir: tmp });
    assert.strictEqual(r.ok, true);
    assert.ok(r.content.includes('知识库内容测试'), '应提取到文档文字');
  });

  await asyncTest('知识库导入 xlsx 使用 exceljs 读取单元格', async () => {
    const { importKnowledgeFile } = require('../src/main/document-import');
    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Sheet1');
    ws.addRow(['名称', '值']);
    ws.addRow(['苹果', 42]);
    const p = pathLocal.join(tmp, 'sheet.xlsx');
    await wb.xlsx.writeFile(p);
    const r = await importKnowledgeFile(p, { targetDir: tmp });
    assert.strictEqual(r.ok, true);
    assert.ok(r.content.includes('名称'), '应包含表头');
    assert.ok(r.content.includes('42'), '应包含数值');
  });

  await asyncTest('Word 模板填充（docxtemplater）保留格式', async () => {
    const { fillWordTemplate, extractWordText } = require('../src/main/word-tools');
    const docx = require('docx');
    const doc = new docx.Document({
      sections: [
        {
          children: [
            new docx.Paragraph({ children: [new docx.TextRun({ text: '你好 {{NAME}}' })] }),
          ],
        },
      ],
    });
    const buf = await docx.Packer.toBuffer(doc);
    const tpl = pathLocal.join(tmp, 'tpl.docx');
    fsLocal.writeFileSync(tpl, buf);
    const out = pathLocal.join(tmp, 'out.docx');
    const r = fillWordTemplate(tpl, out, { NAME: '张三' }, tmp);
    assert.strictEqual(r.ok, true, r.error || '');
    const txt = await extractWordText(out);
    assert.ok(txt.content.includes('张三'), '占位符应被替换');
    assert.ok(!txt.content.includes('{{'), '占位符不应残留');
  });

  await asyncTest('PPT Maker 生成含图表的演示文稿', async () => {
    const { createPresentation } = require('../src/main/ppt-maker');
    const r = await createPresentation(
      {
        title: '测试演示',
        filename: 't.pptx',
        slides: [
          { type: 'cover', title: '测试演示' },
          {
            type: 'chart',
            title: '数据',
            chart: {
              type: 'column',
              labels: ['A', 'B'],
              series: [{ name: '系列', values: [1, 2] }],
            },
          },
        ],
      },
      { workspacePath: tmp, appTheme: { mode: 'dark', accentColor: '#4f8cff' }, nativeDark: true },
    );
    assert.strictEqual(r.ok, true, r.error || '');
    assert.ok(fsLocal.existsSync(r.path), '应生成 .pptx 文件');
    assert.strictEqual(r.slideCount, 2);
  });

  await asyncTest('PPT Maker 图表 XML 不含带 "#" 的非法颜色', async () => {
    const AdmZip = require('adm-zip');
    const { createPresentation } = require('../src/main/ppt-maker');
    const r = await createPresentation(
      {
        title: '颜色校验',
        filename: 'colors.pptx',
        slides: [
          {
            type: 'chart',
            title: '柱状图',
            chart: {
              type: 'column',
              labels: ['一', '二'],
              series: [{ name: '系列', values: [3, 7] }],
            },
          },
          {
            type: 'chart',
            title: '环形图',
            chart: {
              type: 'doughnut',
              labels: ['甲', '乙'],
              series: [{ name: '占比', values: [60, 40] }],
            },
          },
        ],
      },
      {
        workspacePath: tmp,
        appTheme: { mode: 'light', accentColor: '#4f8cff' },
        nativeDark: false,
      },
    );
    assert.strictEqual(r.ok, true, r.error || '');
    assert.strictEqual(r.accentColor, '#4F8CFF', '返回的强调色应只有一个 "#"');
    const zip = new AdmZip(r.path);
    for (const entry of zip.getEntries()) {
      if (/^ppt\/charts\/chart\d+\.xml$/.test(entry.entryName)) {
        const xml = entry.getData().toString('utf8');
        assert.ok(
          !/val="#[0-9A-Fa-f]{6}"/.test(xml),
          `${entry.entryName} 中存在带 "#" 的颜色，会被 PowerPoint 判定为损坏`,
        );
      }
    }
  });

  await asyncTest('PPT Maker 拒绝工作区外的图片', async () => {
    const { createPresentation } = require('../src/main/ppt-maker');
    const outside = pathLocal.join(osLocal.tmpdir(), 'outside-image-test.png');
    fsLocal.writeFileSync(outside, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const r = await createPresentation(
      {
        title: '图片测试',
        slides: [
          { type: 'content', title: '图文', bullets: ['点'], layout: 'split', imagePath: outside },
        ],
      },
      {
        workspacePath: tmp,
        appTheme: { mode: 'light', accentColor: '#4f8cff' },
        nativeDark: false,
      },
    );
    assert.strictEqual(r.ok, false);
    assert.ok(r.error.includes('工作区'), '应拒绝工作区外的图片');
  });

  await asyncTest('PPT Maker 支持图片/视频/音频媒体插入', async () => {
    const AdmZip = require('adm-zip');
    const { createPresentation } = require('../src/main/ppt-maker');
    const img = pathLocal.join(tmp, 'frame-test.png');
    fsLocal.writeFileSync(
      img,
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        'base64',
      ),
    );
    const video = pathLocal.join(tmp, 'sample.mp4');
    const audio = pathLocal.join(tmp, 'sample.mp3');
    let ff = null;
    try {
      ff = require('../src/main/ffmpeg-tools');
    } catch {
      /* ignore */
    }
    if (ff && ff.getFfmpegPath()) {
      const gen = await ff.runFfmpeg([
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=c=blue:size=64x64:rate=10',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:duration=1',
        '-t',
        '1',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        video,
      ]);
      if (!gen.ok) fsLocal.writeFileSync(video, Buffer.from('dummy-mp4'));
      const genAudio = await ff.runFfmpeg([
        '-y',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:duration=1',
        audio,
      ]);
      if (!genAudio.ok) fsLocal.writeFileSync(audio, Buffer.from('dummy-mp3'));
    } else {
      fsLocal.writeFileSync(video, Buffer.from('dummy-mp4'));
      fsLocal.writeFileSync(audio, Buffer.from('dummy-mp3'));
    }
    const r = await createPresentation(
      {
        title: '媒体测试',
        filename: 'media.pptx',
        slides: [
          { type: 'media', title: '视频', media: { kind: 'video', path: 'sample.mp4' } },
          { type: 'media', title: '音频', media: { kind: 'audio', path: 'sample.mp3' } },
          { type: 'gallery', title: '画廊', images: [{ path: 'frame-test.png', caption: '图1' }] },
        ],
      },
      { workspacePath: tmp },
    );
    assert.strictEqual(r.ok, true, r.error || '');
    assert.strictEqual(r.slideCount, 3);
    const zip = new AdmZip(r.path);
    const mediaNames = zip
      .getEntries()
      .map((e) => e.entryName)
      .filter((n) => n.startsWith('ppt/media/'));
    assert.ok(
      mediaNames.some((n) => /\.mp4$/.test(n)),
      '应包含视频媒体',
    );
    assert.ok(
      mediaNames.some((n) => /\.mp3$/.test(n)),
      '应包含音频媒体',
    );
    assert.ok(
      mediaNames.some((n) => /\.png$/.test(n)),
      '应包含图片媒体',
    );
    const rels1 = zip.readAsText('ppt/slides/_rels/slide1.xml.rels');
    const rels2 = zip.readAsText('ppt/slides/_rels/slide2.xml.rels');
    assert.ok(/video/.test(rels1), '视频应有关系定义');
    assert.ok(/audio/.test(rels2), '音频应有关系定义');
  });

  await asyncTest('FFmpeg 工具集可离线处理媒体', async () => {
    const ff = require('../src/main/ffmpeg-tools');
    if (!ff.getFfmpegPath() || !ff.getFfprobePath()) {
      console.log('  SKIP: 未找到 ffmpeg/ffprobe 二进制');
      return;
    }
    const src = pathLocal.join(tmp, 'ff-src.mp4');
    const gen = await ff.runFfmpeg([
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc=duration=1:size=64x64:rate=10',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      src,
    ]);
    assert.strictEqual(gen.ok, true, gen.error || '');
    const info = await ff.TOOLS.info({ input: src });
    assert.strictEqual(info.ok, true, info.error || '');
    assert.ok(info.info.video.length > 0, '应解析出视频流');
    const frame = await ff.TOOLS.extractFrame({
      input: src,
      time: 0,
      output: pathLocal.join(tmp, 'ff-frame.jpg'),
    });
    assert.strictEqual(frame.ok, true, frame.error || '');
    assert.ok(fsLocal.existsSync(frame.outputPath), '应生成截图');
    let rejected = false;
    try {
      await ff.TOOLS.transcode({ input: src, videoCodec: 'h999' });
    } catch {
      rejected = true;
    }
    assert.ok(rejected, '非法 codec 应被拒绝');
  });

  await asyncTest('表格导出保留单元格格式（xlsx/ods）', async () => {
    const AdmZip = require('adm-zip');
    const { exportSpreadsheetFile } = require('../src/main/spreadsheet-io');
    const cells = [
      {
        addr: 'A1',
        value: '指标',
        raw: '指标',
        format: { bold: true, bg: '#4f8cff', color: '#ffffff', align: 'center' },
      },
      {
        addr: 'B1',
        value: 1234.5,
        raw: '1234.5',
        format: { align: 'right', italic: true, fontSize: 14, color: 'red' },
      },
    ];
    const xlsxPath = pathLocal.join(tmp, 'fmt.xlsx');
    const xlsxRes = exportSpreadsheetFile(xlsxPath, cells, '格式');
    assert.strictEqual(xlsxRes.ok, true, xlsxRes.error || '');
    const zip = new AdmZip(xlsxPath);
    const styles = zip.getEntry('xl/styles.xml').getData().toString('utf8');
    const sheet = zip.getEntry('xl/worksheets/sheet1.xml').getData().toString('utf8');
    assert.ok(styles.includes('<b/>'), 'styles.xml 应包含粗体');
    assert.ok(styles.includes('patternType="solid"'), 'styles.xml 应包含实心背景');
    assert.ok(styles.includes('horizontal="center"'), 'styles.xml 应包含居中对齐');
    assert.ok(sheet.includes('s="1"') || sheet.includes('s="2"'), '单元格应引用样式');

    const odsPath = pathLocal.join(tmp, 'fmt.ods');
    const odsRes = exportSpreadsheetFile(odsPath, cells, '格式');
    assert.strictEqual(odsRes.ok, true, odsRes.error || '');
    const odsZip = new AdmZip(odsPath);
    const odsXml = odsZip.getEntry('content.xml').getData().toString('utf8');
    assert.ok(odsXml.includes('office:automatic-styles'), 'ODS 应包含自动样式');
    assert.ok(odsXml.includes('fo:font-weight="bold"'), 'ODS 应包含粗体样式');
    assert.ok(odsXml.includes('fo:background-color="#4F8CFF"'), 'ODS 应包含背景色');
  });

  try {
    fsLocal.rmSync(tmp, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}

// ---- Context Compaction (重构版：真实计量 + 水位线 + 配对切点 + checkpoint) ----
function runContextCompactionTests() {
  console.log('\nContext Compaction:');
  const { ContextManager } = require('../src/renderer/js/context-manager.js');

  test('findForcedCompactRange：无视水位线，压掉最后一条用户消息之前的全部内容', () => {
    const cm = new ContextManager(131072);
    cm.addUserMessage('q1');
    cm.addAssistantMessage('a1');
    cm.addUserMessage('q2');
    cm.addAssistantMessage('a2');
    const range = cm.findForcedCompactRange();
    assert.ok(range, '应找到强制压缩范围');
    assert.strictEqual(range.start, 0);
    // 最后一条用户消息 q2 的下标为 2 → 保留 q2 及其后
    assert.strictEqual(range.end, 2);
    // 单条用户消息或过短会话无可压缩内容
    const cm2 = new ContextManager(131072);
    cm2.addUserMessage('only');
    assert.strictEqual(cm2.findForcedCompactRange(), null);
    const cm3 = new ContextManager(131072);
    cm3.addUserMessage('q1');
    cm3.addAssistantMessage('a1');
    assert.strictEqual(cm3.findForcedCompactRange(), null);
  });

  test('tools schema 计入上下文预算', () => {
    const cm = new ContextManager(131072);
    cm.setToolSchemaTokens(40000);
    const raw = cm.getRawTotalTokens();
    assert.ok(raw >= 40000, `raw tokens 应包含 tools schema，got ${raw}`);
    const stats = cm.getStats();
    assert.strictEqual(stats.toolSchemaTokens, 40000);
  });

  test('usage 校准：滑动更新且被 clamp', () => {
    const cm = new ContextManager(8192);
    cm.calibrateTokens(2000, 1000); // 实际是估算的 2 倍
    assert.ok(cm.tokenCalibration > 1.0 && cm.tokenCalibration <= 2.0);
    // 离谱样本丢弃
    const before = cm.tokenCalibration;
    cm.calibrateTokens(999999, 1000);
    assert.strictEqual(cm.tokenCalibration, before);
  });

  test('配对切点：不把 assistant.tool_calls 与 tool 结果拆开', () => {
    const cm = new ContextManager(131072);
    cm.addUserMessage('读文件');
    cm.addMessage({
      role: 'assistant',
      content: '好的',
      tool_calls: [{ id: 'c1', type: 'function', function: { name: 'readFile', arguments: '{}' } }],
    });
    cm.addMessage({ role: 'tool', tool_call_id: 'c1', content: 'x'.repeat(5000) });
    cm.addMessage({ role: 'assistant', content: '完成' });
    const range = cm.findCompactRange({ retainTokens: 8, thresholdTokens: 8000 });
    assert.ok(range, '应有可压缩范围');
    // 切点不能是 tool 消息的下标（2）
    assert.notStrictEqual(range.end, 2, '切点不能落在 tool 消息上');
    assert.strictEqual(range.start, 0);
  });

  test('Tier0 剪枝：只剪旧区且字节冻结（二次调用不重复）', () => {
    const cm = new ContextManager(131072);
    cm.addUserMessage('hi');
    for (let i = 0; i < 4; i++) {
      cm.addMessage({ role: 'assistant', content: 'a' });
      cm.addMessage({ role: 'tool', tool_call_id: 'x' + i, content: 'y'.repeat(2000) });
    }
    const policy = { retainTokens: 4, thresholdTokens: 8000 };
    const first = cm.pruneOldToolResults(policy);
    assert.ok(first > 0, '第一次应剪枝');
    const second = cm.pruneOldToolResults(policy);
    assert.strictEqual(second, 0, '已剪枝内容字节冻结，不应重复剪枝');
  });

  test('checkpoint 替换 + 字节冻结 + 回放前缀一致', () => {
    const cm = new ContextManager(131072);
    cm.setSystemPrompt('SYSTEM-PROMPT');
    cm.addUserMessage('u1');
    cm.addMessage({ role: 'assistant', content: 'a1' });
    cm.addUserMessage('u2');
    cm.addMessage({ role: 'assistant', content: 'a2' });
    const applied = cm.applyCheckpoint(0, 3, '早期摘要');
    assert.strictEqual(applied.count, 3);
    assert.strictEqual(cm.messages.length, 2); // checkpoint + a2
    assert.strictEqual(cm.messages[0].role, 'user');
    assert.ok(cm.messages[0].content.includes('<compacted-summary>'));
    assert.ok(cm.checkpointIndexes.has(0));
    // 回放前缀与正式请求前缀一致（system 相同、messages 头相同）
    const replay = cm.getReplayMessages(2, '指令');
    const formal = cm.getMessages();
    assert.strictEqual(replay[0].content, formal[0].content);
    assert.strictEqual(replay[1].content, formal[1].content);
    assert.strictEqual(replay[replay.length - 1].content, '指令');
  });

  test('溢出恢复 hardTruncate 保持配对合法', () => {
    const cm = new ContextManager(8192);
    cm.addUserMessage('u');
    cm.addMessage({
      role: 'assistant',
      content: '',
      tool_calls: [{ id: 'c1', type: 'function', function: { name: 'readFile', arguments: '{}' } }],
    });
    cm.addMessage({ role: 'tool', tool_call_id: 'c1', content: 'r' });
    cm.addMessage({ role: 'assistant', content: 'done' });
    const removed = cm.hardTruncate({ retainTokens: 2, thresholdTokens: 100 });
    assert.ok(removed > 0);
    // 尾巴首条不能是 tool 消息
    assert.notStrictEqual(cm.messages[0]?.role, 'tool');
  });
}

// ---- 工具页重构（两级视图：组表格三态 + 模态下钻 + DeepSeek 独立分组）----
function runToolsPageRefactorTests() {
  console.log('\nTools Page Refactor:');
  const fsLocal = require('fs');
  const pathLocal = require('path');

  test('工具页主界面为组表格 + 三态开关 + 模态下钻', () => {
    const part = readAppParts('06a-tools');
    assert.ok(part.includes('tool-group-row'), '应渲染组表格行');
    assert.ok(part.includes('indeterminate'), '应实现三态开关');
    assert.ok(part.includes('openToolGroupModal'), '应有点组打开模态框');
    assert.ok(part.includes('tools-modal-all-on'), '模态框应有全部开');
    assert.ok(part.includes('ds-section'), 'DeepSeek 插件工具应独立分区');
  });

  test('index.html 含工具组模态框骨架', () => {
    const html = fsLocal.readFileSync(
      pathLocal.join(__dirname, '../src/renderer/pages/index.html'),
      'utf-8',
    );
    assert.ok(html.includes('id="tools-group-modal"'), '应有工具组模态框');
    assert.ok(html.includes('tools-modal-all-off'), '模态框应有全部关');
  });

  test('tools-def 提供分组元数据与 DeepSeek 插件注册表', () => {
    const content = fsLocal.readFileSync(
      pathLocal.join(__dirname, '../src/renderer/js/tools-def.js'),
      'utf-8',
    );
    assert.ok(content.includes('CATEGORY_META'), '应有分组元数据');
    assert.ok(content.includes('registerDsPluginTools'), '应有 DeepSeek 插件工具注册');
    assert.ok(content.includes('getCategoryMeta'), '应有分组元数据查询');
  });

  test('DeepSeek 插件工具注册后进入定义与 schema（功能验证）', () => {
    const vm = require('vm');
    const sandbox = { window: {} };
    vm.createContext(sandbox);
    const code = fsLocal.readFileSync(
      pathLocal.join(__dirname, '../src/renderer/js/tools-def.js'),
      'utf-8',
    );
    vm.runInContext(code, sandbox, { filename: 'tools-def.js' });
    sandbox.registerDsPluginTools('demo', 'Demo 插件', [{ name: 'hello', description: '打招呼' }], {
      hello: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
    });
    const defs = sandbox.getAllToolDefinitions('chat');
    assert.ok(
      defs.some((t) => t.name === 'ds__demo__hello'),
      'DeepSeek 工具应进入定义列表',
    );
    assert.ok(
      defs.some((t) => t.category === 'DS:demo'),
      'DeepSeek 工具应单独分组',
    );
    const schemas = sandbox.getToolSchemas({}, 'chat');
    assert.ok(
      schemas.some((s) => s.function && s.function.name === 'ds__demo__hello'),
      'DeepSeek 工具应进入 schema',
    );
  });
}

// ---- 前缀缓存纪律（会话冻结 + 追加式重优化）----
function runPromptCacheTests() {
  console.log('\nPrompt Cache Discipline:');
  const fsLocal = require('fs');
  const pathLocal = require('path');

  test('追加式重优化：只追加不重排，前缀字节稳定（功能验证）', () => {
    const vm = require('vm');
    const { ContextManager } = require('../src/renderer/js/context-manager.js');
    const toolsDefCode = fsLocal.readFileSync(
      pathLocal.join(__dirname, '../src/renderer/js/tools-def.js'),
      'utf-8',
    );
    const agentCode = fsLocal.readFileSync(
      pathLocal.join(__dirname, '../src/renderer/js/agent.js'),
      'utf-8',
    );
    const sandbox = {
      window: {},
      ContextManager,
      AgentHostKit: require('../src/agent/host.js'),
      console,
      process: { platform: 'darwin' },
    };
    vm.createContext(sandbox);
    vm.runInContext(toolsDefCode + '\n' + agentCode + '\n;this.__Agent = Agent;', sandbox, {
      filename: 'agent-bundle.js',
    });
    const Agent = sandbox.__Agent;
    const a = new Agent();
    a.mode = 'chat';
    a.settings = { tools: {}, autoOptimizeToolSelection: true, llm: {} };
    // 首轮优化
    a.optimizedToolNames = ['readFile', 'editFile'];
    // 会话中重优化：选中集合包含旧工具 + 新工具
    const merge = a._mergeOptimizedSelection([
      'readFile',
      'webSearch',
      'editFile',
      'listDirectory',
    ]);
    assert.strictEqual(merge.added, 2);
    // vm 跨 realm 数组不能用 deepStrictEqual（原型不同），用 JSON 序列化比较
    assert.strictEqual(
      JSON.stringify(a.optimizedToolNames),
      JSON.stringify(['readFile', 'editFile', 'webSearch', 'listDirectory']),
      '已有工具保持原序，新工具追加尾部',
    );
    const order1 = a._orderedActiveToolNames();
    assert.strictEqual(
      JSON.stringify(order1),
      JSON.stringify(['readFile', 'editFile', 'webSearch', 'listDirectory']),
    );
    // 禁用自动优化：冻结序在前，其余启用工具追加在后
    a.sessionAutoOptimizeDisabled = true;
    const order2 = a._orderedActiveToolNames();
    assert.strictEqual(
      JSON.stringify(order2.slice(0, 4)),
      JSON.stringify(['readFile', 'editFile', 'webSearch', 'listDirectory']),
      '禁用后前缀应保持冻结序',
    );
    assert.ok(order2.length > order1.length, '禁用后应追加其余启用工具');
  });

  test('工具 schema 按活动序重排 + 内部工具追加在末尾', () => {
    const content = fsLocal.readFileSync(
      pathLocal.join(__dirname, '../src/renderer/js/agent.js'),
      'utf-8',
    );
    assert.ok(content.includes('_orderedActiveToolNames'), '应有有序活动工具名');
    assert.ok(content.includes('_mergeOptimizedSelection'), '应有追加式合并');
    // 内部工具必须在所有业务工具之后 push，确保禁用时只截断尾部
    const pushInternal = content.indexOf('tools.push(INTERNAL_REOPTIMIZE_TOOL_SCHEMA)');
    const reorder = content.indexOf('tools = ordered');
    assert.ok(
      reorder !== -1 && pushInternal !== -1 && reorder < pushInternal,
      '先重排业务工具，再追加内部工具',
    );
  });

  test('技能激活不进 system prompt，而是尾部易变块注入（前缀缓存不被击穿）', () => {
    const vm = require('vm');
    const { ContextManager } = require('../src/renderer/js/context-manager.js');
    const toolsDefCode = fsLocal.readFileSync(
      pathLocal.join(__dirname, '../src/renderer/js/tools-def.js'),
      'utf-8',
    );
    const agentCode = fsLocal.readFileSync(
      pathLocal.join(__dirname, '../src/renderer/js/agent.js'),
      'utf-8',
    );
    const sandbox = {
      window: {},
      ContextManager,
      AgentHostKit: require('../src/agent/host.js'),
      console,
      process: { platform: 'darwin' },
    };
    vm.createContext(sandbox);
    vm.runInContext(toolsDefCode + '\n' + agentCode + '\n;this.__Agent = Agent;', sandbox, {
      filename: 'agent-bundle.js',
    });
    const Agent = sandbox.__Agent;
    const a = new Agent();
    a.mode = 'chat';
    a.settings = { tools: {}, autoOptimizeToolSelection: true, llm: {} };
    a.activeSkills = [{ id: 's1', name: '测试技能', prompt: '技能正文A' }];
    // 系统提示词必须稳定：不含已激活技能正文
    const sp = a.getSystemPrompt();
    assert.ok(!sp.includes('技能正文A'), 'system prompt 不应包含已激活技能正文');
    assert.ok(!sp.includes('已激活技能'), 'system prompt 不应包含技能注入块');
    // 构造带历史的消息序列，验证注入位置与前缀字节稳定性
    const cm = new ContextManager();
    cm.setSystemPrompt(sp);
    cm.addUserMessage('第一问');
    cm.addAssistantMessage('第一答');
    cm.addUserMessage('第二问');
    const base = cm.getMessages();
    const withSkill = a.injectActiveSkillsSuffix(base);
    const injectedIdx = withSkill.findIndex(
      (m) => m.role === 'user' && String(m.content).includes('技能正文A'),
    );
    assert.ok(injectedIdx >= 0, '应注入技能易变块');
    assert.strictEqual(
      withSkill[injectedIdx].role,
      'user',
      '注入块必须用 user 角色（system 仅允许位于首位）',
    );
    assert.strictEqual(injectedIdx, withSkill.length - 2, '技能块应位于最后一条 user 消息之前');
    assert.strictEqual(withSkill[withSkill.length - 1].role, 'user');
    // 除注入块外与 base 完全一致（稳定前缀逐字节不变）
    const without = withSkill.filter((_, i) => i !== injectedIdx);
    assert.strictEqual(JSON.stringify(without), JSON.stringify(base), '注入技能块不得改动历史前缀');
    // 停用后（空 activeSkills）应原样返回
    a.activeSkills = [];
    assert.strictEqual(
      JSON.stringify(a.injectActiveSkillsSuffix(base)),
      JSON.stringify(base),
      '无激活技能时应原样返回',
    );
  });
}

// ---- 沙箱运行器（Seatbelt profile / argv 包装 / fail-closed 语义）----
function runSandboxTests() {
  console.log('\nSandbox Runner:');
  const sb = require('../src/main/sandbox-runner.js');
  const pathLocal = require('path');

  test('resolvePolicy 规范化 + 透传默认', () => {
    const p = sb.resolvePolicy({ mode: 'workspace-write', workspaceRoot: './a/../b' });
    assert.strictEqual(p.mode, 'workspace-write');
    assert.ok(p.workspaceRoot.endsWith('b'));
    const passthrough = sb.resolvePolicy({});
    assert.strictEqual(passthrough.mode, 'danger-full-access');
  });

  test('Seatbelt profile：只读模式只允许设备写入', () => {
    const profile = sb.buildSeatbeltProfile('read-only', '/tmp/ws');
    assert.ok(profile.includes('(allow default)'));
    assert.ok(profile.includes('(deny file-write*'));
    assert.ok(profile.includes('(literal "/dev/null")'));
    assert.ok(!profile.includes('/tmp/ws'), '只读模式不应放行工作区写入');
  });

  test('Seatbelt profile：工作区可写包含 workspaceRoot', () => {
    const profile = sb.buildSeatbeltProfile('workspace-write', '/tmp/ws');
    assert.ok(profile.includes('(subpath "/tmp/ws")'));
  });

  test('confine：danger-full-access 直接透传（不包装）', () => {
    const r = sb.confine(['/bin/echo', 'hi'], { mode: 'danger-full-access', workspaceRoot: '/x' });
    assert.strictEqual(r.confined, false);
    assert.deepStrictEqual(r.argv, ['/bin/echo', 'hi']);
    assert.strictEqual(r.enforcement, 'none');
  });

  test('bwrap argv 包装包含只读根绑定与工作区绑定', () => {
    const argv = sb.buildBwrapArgv(['/bin/sh', '-c', 'ls'], {
      mode: 'workspace-write',
      workspaceRoot: '/home/u/ws',
    });
    assert.ok(argv[0] === 'bwrap');
    assert.ok(argv.includes('--ro-bind'));
    assert.ok(argv.includes('/home/u/ws'));
    const sep = argv.lastIndexOf('--');
    assert.strictEqual(argv[sep + 1], '/bin/sh');
  });

  test('isSandboxDenial 识别拒绝签名', () => {
    assert.strictEqual(
      sb.isSandboxDenial(true, 'bash: cannot create file: Operation not permitted'),
      true,
    );
    assert.strictEqual(sb.isSandboxDenial(true, 'all good'), false);
    assert.strictEqual(sb.isSandboxDenial(false, 'Operation not permitted'), false);
    assert.strictEqual(sb.isSandboxDenial(true, 'Access to the path is denied.'), true);
    assert.strictEqual(sb.isSandboxDenial(true, '拒绝访问'), true);
  });

  test('ACL（win32）包装器定位 + aclScratchPath 唯一性', () => {
    if (process.platform !== 'win32') {
      console.log('  SKIP: 非 Windows 平台');
      return;
    }
    const wrapper = sb.resolveWrapperPath();
    assert.ok(
      wrapper && /cibyp-sandbox\.exe$/.test(wrapper),
      '应定位到 cibyp-sandbox.exe: ' + wrapper,
    );
    const a = sb.aclScratchPath('t1');
    const b = sb.aclScratchPath('t1');
    assert.ok(a !== b, '每次调用应生成独立 scratch 路径');
    assert.ok(a.includes('cibyp-acl-tmp-t1-'), 'scratch 路径应含会话前缀');
  });

  test('ACL（win32）confine argv 结构 + 签名', () => {
    const backend = sb.detectBackend();
    if (process.platform !== 'win32') {
      console.log('  SKIP: 非 Windows 平台');
      return;
    }
    if (!backend.available || backend.backend !== 'acl') {
      console.log('  SKIP: ACL 后端不可用: ' + backend.detail);
      return;
    }
    const wrapper = sb.resolveWrapperPath();
    const ro = sb.confine(['node.exe', '--version'], { mode: 'read-only' });
    assert.strictEqual(ro.argv[0], wrapper);
    assert.ok(ro.argv.includes('--mode') && ro.argv.includes('read-only'));
    assert.ok(
      !ro.argv.some((a) => a === '--workspace' || a === '--temp'),
      '只读模式不应有 workspace/temp 参数',
    );
    const sep = ro.argv.indexOf('--');
    assert.ok(sep !== -1 && ro.argv[sep + 1] === 'node.exe', '-- 之后应为原始 argv');
    assert.strictEqual(ro.confined, true);
    assert.strictEqual(ro.enforcement, 'full');
    assert.ok(ro.denialSignatures.includes('拒绝访问'));
    assert.deepStrictEqual(ro.runnerFailureRules[0].fatalSignatures, ['cibyp-sandbox: ']);

    const ws = sb.confine(['node.exe', 'x'], {
      mode: 'workspace-write',
      workspaceRoot: 'C:\\tmp\\ws',
      sessionId: 't',
    });
    const wi = ws.argv.indexOf('--workspace');
    assert.ok(wi !== -1 && ws.argv[wi + 1] === 'C:\\tmp\\ws', 'workspace-write 应携带 --workspace');
    const ti = ws.argv.indexOf('--temp');
    assert.ok(
      ti !== -1 && /cibyp-acl-tmp-t-/.test(ws.argv[ti + 1]),
      'workspace-write 应携带 --temp scratch',
    );
  });

  test('ACL（win32）实测：只读拒写 / 工作区可写 / 区外拒写', () => {
    const backend = sb.detectBackend();
    if (process.platform !== 'win32' || !backend.available || backend.backend !== 'acl') {
      console.log('  SKIP: ACL 后端不可用（' + (backend.detail || '') + '）');
      return;
    }
    const fsLocal = require('fs');
    const osLocal = require('os');
    const cp = require('child_process');
    const psCmd = (file) => [
      'powershell.exe',
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `try { Set-Content -LiteralPath '${file}' -Value 'x' -ErrorAction Stop; exit 3 } catch { exit 4 }`,
    ];
    const dir = fsLocal.mkdtempSync(pathLocal.join(osLocal.tmpdir(), 'cibyp-sb-acl-'));
    try {
      // 只读：写入被拒绝
      const roFile = pathLocal.join(dir, 'ro.txt');
      const ro = sb.confine(psCmd(roFile), { mode: 'read-only', workspaceRoot: dir });
      const roRes = cp.spawnSync(ro.argv[0], ro.argv.slice(1), {
        encoding: 'utf8',
        timeout: 30000,
        windowsHide: true,
      });
      assert.ok(
        roRes.status === 4 && !fsLocal.existsSync(roFile),
        '只读模式应拒绝写入（status=' + roRes.status + ' stderr=' + (roRes.stderr || '') + '）',
      );

      // workspace-write：区内写入成功
      const wsFile = pathLocal.join(dir, 'ws.txt');
      const ws = sb.confine(psCmd(wsFile), {
        mode: 'workspace-write',
        workspaceRoot: dir,
        sessionId: 'test',
      });
      const wsRes = cp.spawnSync(ws.argv[0], ws.argv.slice(1), {
        encoding: 'utf8',
        timeout: 30000,
        windowsHide: true,
      });
      assert.strictEqual(
        wsRes.status,
        3,
        '工作区内写入应成功（status=' + wsRes.status + ' stderr=' + (wsRes.stderr || '') + '）',
      );
      assert.ok(fsLocal.existsSync(wsFile), '工作区内文件应已写入');

      // workspace-write：工作区外（未打标签目录）写入被拒绝
      const outsideDir = fsLocal.mkdtempSync(pathLocal.join(osLocal.tmpdir(), 'cibyp-sb-out-'));
      const outFile = pathLocal.join(outsideDir, 'out.txt');
      const out = sb.confine(psCmd(outFile), {
        mode: 'workspace-write',
        workspaceRoot: dir,
        sessionId: 'test',
      });
      const outRes = cp.spawnSync(out.argv[0], out.argv.slice(1), {
        encoding: 'utf8',
        timeout: 30000,
        windowsHide: true,
      });
      assert.ok(
        !fsLocal.existsSync(outFile),
        '工作区外写入应被拒绝（status=' + outRes.status + '）',
      );
      try {
        fsLocal.rmSync(outsideDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    } finally {
      try {
        fsLocal.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  });

  test('Seatbelt 实测（后端可用时）：只读拒写 / 区内可写 / 区外拒写', () => {
    const backend = sb.detectBackend();
    if (!backend.available || backend.backend !== 'seatbelt') {
      console.log('  SKIP: 当前平台无可用 Seatbelt 后端');
      return;
    }
    const fsLocal = require('fs');
    const osLocal = require('os');
    const cp = require('child_process');
    const dir = fsLocal.mkdtempSync(pathLocal.join(osLocal.tmpdir(), 'cibyp-sb-test-'));
    try {
      const ro = sb.confine(['/bin/sh', '-c', `echo x > ${pathLocal.join(dir, 'ro.txt')}`], {
        mode: 'read-only',
        workspaceRoot: dir,
      });
      const roRes = cp.spawnSync(ro.argv[0], ro.argv.slice(1), { encoding: 'utf8' });
      assert.ok(!fsLocal.existsSync(pathLocal.join(dir, 'ro.txt')), '只读模式应拒绝写入');

      const ws = sb.confine(['/bin/sh', '-c', `echo ok > ${pathLocal.join(dir, 'ws.txt')}`], {
        mode: 'workspace-write',
        workspaceRoot: dir,
      });
      const wsRes = cp.spawnSync(ws.argv[0], ws.argv.slice(1), { encoding: 'utf8' });
      assert.strictEqual(wsRes.status, 0, '工作区内写入应成功: ' + (wsRes.stderr || ''));
      assert.ok(fsLocal.existsSync(pathLocal.join(dir, 'ws.txt')), '工作区内文件应已写入');
    } finally {
      try {
        fsLocal.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  });
}

// ---- VM 沙盒（CIBYP-VM-OS：QEMU 运行时 / 镜像目录 / 路径映射 / PTY 适配）----
function runVmSandboxTests() {
  console.log('\nVM Sandbox (CIBYP-VM-OS):');
  const qemuRt = require('../src/main/vm/qemu-runtime.js');
  const vmImages = require('../src/main/vm/vm-images.js');
  const { mapHostPathToVm, shellQuote } = require('../src/main/vm/vm-pty.js');
  const provision = require('../src/main/vm/vm-provision.js');

  test('guest 架构与二进制命名（宿主架构一对一）', () => {
    assert.strictEqual(qemuRt.guestArchOf('x64'), 'amd64');
    assert.strictEqual(qemuRt.guestArchOf('arm64'), 'arm64');
    assert.ok(/^qemu-system-(x86_64|aarch64)/.test(qemuRt.qemuBinName('system', 'amd64')));
    assert.ok(/^qemu-img/.test(qemuRt.qemuBinName('img', 'arm64')));
  });

  test('WHPX 不使用自定义 CPU 模型（-cpu max 会崩）', () => {
    assert.strictEqual(qemuRt.cpuModelFor('whpx'), null);
    assert.strictEqual(qemuRt.cpuModelFor('kvm'), 'host');
    assert.strictEqual(qemuRt.cpuModelFor('hvf'), 'host');
    assert.strictEqual(qemuRt.cpuModelFor('tcg'), 'max');
  });

  test('内核命令行包含 root/console/网络名（amd64 与 arm64 控制台不同）', () => {
    const a = qemuRt.kernelCmdline('amd64');
    assert.ok(a.includes('root=LABEL=cibyp-root'));
    assert.ok(a.includes('console=ttyS0,115200'));
    const b = qemuRt.kernelCmdline('arm64');
    assert.ok(b.includes('console=ttyAMA0,115200'));
    assert.ok(b.includes('net.ifnames=0'));
  });

  test('buildArgv：镜像/内核/串口/hostfwd/cloud-init 参数齐全且顺序可解析', () => {
    const argv = qemuRt.buildArgv({
      exe: 'qemu-system-x86_64',
      dataDir: '/q/share',
      guestArch: 'amd64',
      accel: 'tcg',
      smp: 4,
      memMB: 4096,
      overlay: '/tmp/overlay.qcow2',
      kernel: '/tmp/vmlinuz',
      initrd: '/tmp/initrd',
      sshPort: 2222,
      serialPort: 2223,
      ciPort: 2224,
      netMode: 'nat',
    });
    const has = (flag, value) => {
      const i = argv.indexOf(flag);
      return i !== -1 && (value === undefined || argv[i + 1] === value);
    };
    assert.ok(has('-kernel', '/tmp/vmlinuz'));
    assert.ok(has('-initrd', '/tmp/initrd'));
    assert.ok(has('-accel', 'tcg'));
    assert.ok(
      argv.some((v) => v.includes('hostfwd=tcp:127.0.0.1:2222-:22')),
      'hostfwd 应带端口',
    );
    assert.ok(
      argv.some((v) => v.includes('ds=nocloud-net;s=http://10.0.2.2:2224/')),
      'smbios 应带 cloud-init 地址',
    );
    assert.ok(argv.includes('-L') || argv.indexOf('-L') === -1, 'dataDir 可空');
    // restricted 模式应加 restrict=on
    const restr = qemuRt.buildArgv({
      exe: 'q',
      guestArch: 'amd64',
      accel: 'tcg',
      smp: 1,
      memMB: 512,
      overlay: 'o',
      kernel: 'k',
      initrd: 'i',
      sshPort: 1,
      serialPort: 2,
      ciPort: 3,
      netMode: 'restricted',
    });
    assert.ok(
      restr.some((v) => v.includes('restrict=on')),
      'restricted 模式应隔离宿主',
    );
  });

  test('镜像资源路径与本地状态扫描（缺文件时给出 missing 列表）', () => {
    const os = require('os');
    const fsLocal = require('fs');
    const pathLocal = require('path');
    const dir = fsLocal.mkdtempSync(pathLocal.join(os.tmpdir(), 'vmos-test-'));
    try {
      const paths = vmImages.assetPaths(dir, { platform: 'win32', arch: 'x64', variant: 'base' });
      assert.ok(paths.qemuDir.endsWith(pathLocal.join('qemu', 'win32-x64')));
      assert.strictEqual(paths.guestArch, 'amd64');
      const empty = vmImages.localStatus(dir, { variant: 'base', arch: 'x64' });
      assert.strictEqual(empty.installed, false);
      assert.deepStrictEqual(empty.missing, ['image', 'kernel', 'initrd']);
      // 伪造一个完整版本目录
      const verDir = pathLocal.join(dir, 'images', 'base', '1.2.3');
      fsLocal.mkdirSync(verDir, { recursive: true });
      fsLocal.writeFileSync(pathLocal.join(verDir, 'cibyp-vmos-1.2.3-base-amd64.qcow2'), 'x');
      fsLocal.writeFileSync(pathLocal.join(verDir, 'vmlinuz-amd64'), 'y');
      fsLocal.writeFileSync(pathLocal.join(verDir, 'initrd-amd64.img'), 'z');
      const st = vmImages.localStatus(dir, { variant: 'base', arch: 'x64' });
      assert.strictEqual(st.installed, true);
      assert.strictEqual(st.selected.version, '1.2.3');
    } finally {
      try {
        fsLocal.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  });

  test('manifest 解析与镜像前缀（缺字段抛错）', () => {
    const manifest = {
      schema: 1,
      version: '1.0.0',
      variants: {
        base: { arches: { amd64: { url: 'https://x/a.qcow2', sha256: 'a'.repeat(64), size: 10 } } },
      },
      kernel: {
        amd64: {
          kernel: { url: 'https://x/vmlinuz', sha256: 'b'.repeat(64), size: 1 },
          initrd: { url: 'https://x/initrd', sha256: 'c'.repeat(64), size: 1 },
          cmdline: 'root=LABEL=cibyp-root',
        },
      },
    };
    const picked = vmImages.pickArtifacts(manifest, {
      variant: 'base',
      arch: 'x64',
      mirror: 'official',
    });
    assert.strictEqual(picked.image.downloadUrl, 'https://x/a.qcow2');
    assert.strictEqual(picked.cmdline, 'root=LABEL=cibyp-root');
    const cn = vmImages.pickArtifacts(manifest, { variant: 'base', arch: 'x64', mirror: 'cn' });
    assert.ok(cn.image.downloadUrl !== picked.image.downloadUrl, 'cn 镜像应加前缀');
    assert.throws(() =>
      vmImages.pickArtifacts({ schema: 1, variants: {} }, { variant: 'base', arch: 'x64' }),
    );
  });

  test('宿主路径 → VM 路径映射（含越界回退与引号转义）', () => {
    assert.strictEqual(
      mapHostPathToVm('D:/ws/proj/a.js', { hostRoot: 'D:/ws', vmMount: '/workspace' }),
      '/workspace/proj/a.js',
    );
    assert.strictEqual(
      mapHostPathToVm('E:/other/a.js', { hostRoot: 'D:/ws', vmMount: '/workspace' }),
      '/workspace',
    );
    assert.strictEqual(mapHostPathToVm(null, {}), '/workspace');
    assert.strictEqual(shellQuote("a b'c"), "'a b'\\''c'");
  });

  test('cloud-init user-data：用户/密钥/sudo/工作区就绪标记', () => {
    const key = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITESTKEY test';
    const ud = provision.buildUserData({ authorizedKey: key, instanceId: 'i-1', timezone: 'UTC' });
    assert.ok(ud.startsWith('#cloud-config'));
    assert.ok(ud.includes('name: cibyp'));
    assert.ok(ud.includes('sudo: ALL=(ALL) NOPASSWD:ALL'));
    assert.ok(ud.includes(key));
    assert.ok(ud.includes('/workspace/.cibyp-ready'));
    const md = provision.buildMetaData({ instanceId: 'i-1' });
    assert.ok(md.includes('instance-id: i-1'));
  });

  // ---- VM 工具路由（路径暂存/回映）----
  const {
    remapResult,
    translateDeep,
    TOOL_ROUTES,
    FS_ROUTES,
  } = require('../src/main/vm/vm-tools.js');

  test('VM 工具路由：通道覆盖表完整（fs:* 15 个 + 文档/媒体 11 个）', () => {
    const fsChannels = [
      'fs:readFile',
      'fs:writeFile',
      'fs:createFile',
      'fs:getFileInfo',
      'fs:convertFileEncoding',
      'fs:deleteFile',
      'fs:moveFile',
      'fs:copyFile',
      'fs:listDirectory',
      'fs:makeDirectory',
      'fs:deleteDirectory',
      'fs:localSearch',
      'fs:searchInFiles',
      'fs:readFileBase64',
      'fs:saveUploadedFile',
    ];
    for (const ch of fsChannels) assert.ok(FS_ROUTES[ch], '缺 fs 路由: ' + ch);
    for (const ch of [
      'word:extractText',
      'word:create',
      'word:fillTemplate',
      'word:getMetadata',
      'word:listStyles',
      'ppt:create',
      'spreadsheet:importFile',
      'spreadsheet:exportFile',
      'ocr:recognize',
      'image:generate',
      'file:download',
      'ffmpeg:invoke',
    ]) {
      assert.ok(TOOL_ROUTES[ch], '缺工具路由: ' + ch);
    }
  });

  test('VM 工具路由：返回值路径回映（宿主临时 → VM 路径）', () => {
    const tmp = 'C:\\Users\\x\\AppData\\Local\\Temp\\cibyp-vmtool-abc';
    const mappings = [
      [tmp, '/workspace/report'],
      ['/tmp/cibyp-x/a.png', '/workspace/_images/a.png'],
    ];
    const out = remapResult(
      {
        ok: true,
        path: tmp + '\\report.docx',
        items: [{ file: tmp + '\\sub\\b.txt' }, { other: 1 }],
      },
      mappings,
    );
    assert.strictEqual(out.path, '/workspace/report/report.docx');
    assert.strictEqual(out.items[0].file, '/workspace/report/sub/b.txt');
    assert.strictEqual(out.items[1].other, 1);
    assert.strictEqual(remapResult('/tmp/cibyp-x/a.png', mappings), '/workspace/_images/a.png');
  });

  test('VM 工具路由：ffmpeg params 深度翻译（对象/数组/非路径字符串）', () => {
    const toVm = (p) =>
      '/workspace' +
      String(p)
        .replace(/^D:\\ws/, '')
        .split('\\')
        .join('/');
    const params = {
      input: 'D:\\ws\\a.mp4',
      outputs: ['D:\\ws\\out.mp4'],
      flags: '-c:v libx264',
      n: 2,
      nested: { srt: 'D:\\ws\\s.srt' },
    };
    const t = translateDeep(params, toVm);
    assert.strictEqual(t.input, '/workspace/a.mp4');
    assert.deepStrictEqual(t.outputs, ['/workspace/out.mp4']);
    assert.strictEqual(t.flags, '-c:v libx264');
    assert.strictEqual(t.n, 2);
    assert.strictEqual(t.nested.srt, '/workspace/s.srt');
  });

  // ---- VM 路径映射（Code 模式外部挂载 / 写路径保护）----
  const { VmFs } = require('../src/main/vm/vm-fs.js');
  const { VmService } = require('../src/main/vm/vm-service.js');
  const _path = require('path');
  const _os = require('os');

  testAsync('VM 路径映射：工作区/POSIX/外部挂载/未挂载目录', async () => {
    // 平台无关夹具：POSIX 上必须用"真实存在且不在 guest 系统目录白名单里"的目录，
    // 否则会命中 isVmPath 的 /tmp 前缀规则（/tmp 视为 VM 内路径）
    const isWin = process.platform === 'win32';
    const fixtureRoot = fs.mkdtempSync(
      _path.join(_path.resolve(__dirname, '..'), '.cibyp-test-fixtures-'),
    );
    const WS_ROOT = _path.join(fixtureRoot, 'ws');
    const PROJ_ROOT = _path.join(fixtureRoot, 'proj');
    const OTHER_ROOT = _path.join(fixtureRoot, 'other');
    for (const d of [WS_ROOT, PROJ_ROOT, OTHER_ROOT]) fs.mkdirSync(d, { recursive: true });
    // POSIX：未挂载目录里的"真实文件"才可能被判定为宿主路径（不存在的绝对路径默认按 VM 路径处理）
    const otherFile = _path.join(OTHER_ROOT, 'a.js');
    fs.writeFileSync(otherFile, 'x');
    try {
      const vmService = {
        runtime: { vm: { workspaceMount: '/workspace' } },
        workspaceRoot: WS_ROOT,
        _externMounts: new Map([[PROJ_ROOT, '/workspace/_external/proj']]),
      };
      const vmFs = new VmFs({ vmService });
      assert.strictEqual(
        vmFs.mapVmTarget('/workspace/a.txt').vm,
        '/workspace/a.txt',
        'POSIX 路径原样',
      );
      assert.strictEqual(
        vmFs.mapVmTarget(_path.join(WS_ROOT, 'sub', 'a.txt')).vm,
        '/workspace/sub/a.txt',
        '工作区内映射',
      );
      assert.strictEqual(
        vmFs.mapVmTarget(_path.join(WS_ROOT, 'new', 'n.txt')).vm,
        '/workspace/new/n.txt',
        '工作区内新建（尚不存在）文件也应映射',
      );
      assert.strictEqual(
        vmFs.mapVmTarget(_path.join(PROJ_ROOT, 'src', 'a.js')).vm,
        '/workspace/_external/proj/src/a.js',
        '外部挂载映射',
      );
      assert.strictEqual(vmFs.mapVmTarget(WS_ROOT).vm, '/workspace', '工作区根');
      assert.strictEqual(
        vmFs.mapVmTarget(WS_ROOT, { forWrite: true }).ok,
        false,
        '目录不能被当文件写',
      );
      assert.strictEqual(
        vmFs.mapVmTarget(otherFile).ok,
        false,
        '未挂载目录应拒绝（避免误写 /workspace）',
      );
      // POSIX 风格宿主根：即使文件尚不存在，也必须判为宿主路径（映射根优先于"不存在就当 VM 路径"的兜底）
      const posixSvc = {
        runtime: { vm: { workspaceMount: '/workspace' } },
        workspaceRoot: '/home/u/ws',
        _externMounts: new Map([['/srv/proj', '/workspace/_external/proj']]),
      };
      const posixFs = new VmFs({ vmService: posixSvc });
      assert.strictEqual(
        posixFs.isVmPath('/home/u/ws/new.txt'),
        false,
        'POSIX 宿主根内的新文件不应被当作 VM 路径',
      );
      assert.strictEqual(
        posixFs.isVmPath('/srv/proj/a.js'),
        false,
        '外部挂载根内的路径不应被当作 VM 路径',
      );
      assert.strictEqual(posixFs.isVmPath('/workspace/a.txt'), true, '挂载点内 → VM 路径');
      assert.strictEqual(
        posixFs.mapVmTarget('/home/u/ws/new.txt').vm,
        '/workspace/new.txt',
        'POSIX 新文件映射到 /workspace',
      );
      // Windows 盘符路径永不当作 VM 路径（无需真实盘符）
      if (isWin)
        assert.strictEqual(
          vmFs.isVmPath('C:\\Users\\x\\a.txt'),
          false,
          'Windows 盘符路径 → 宿主路径',
        );
    } finally {
      fs.rmSync(fixtureRoot, { recursive: true, force: true });
    }
  });

  testAsync('外部挂载：重复挂载幂等（不重复 push 覆盖 VM 改动）', async () => {
    const svc = new VmService({
      getSettings: () => ({ runtime: { workspaceMode: 'isolated', vm: {} } }),
    });
    const dir = fs.mkdtempSync(_path.join(_os.tmpdir(), 'cibyp-mount-idem-'));
    svc._externMounts = new Map([[_path.resolve(dir), '/workspace/_external/keep']]);
    const r = await svc.mountExternalDir(dir);
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.reused, true, '已挂载应直接复用映射');
    assert.strictEqual(r.vmRoot, '/workspace/_external/keep');
    const miss = await svc.mountExternalDir(_path.join(dir, '__not_exists__'));
    assert.strictEqual(miss.ok, false, '目录不存在应报错');
    fs.rmSync(dir, { recursive: true, force: true });
  });

  testAsync('外部挂载：pullExternalDir 在无挂载/非挂载目录时安全跳过', async () => {
    const svc = new VmService({ getSettings: () => ({ runtime: { vm: {} } }) });
    svc.instance = { state: 'ready' };
    const a = await svc.pullExternalDir('E:\\project');
    assert.strictEqual(a.ok, true);
    assert.strictEqual(a.skipped, 'no-mounts');
    svc._externMounts = new Map([['D:\\other', '/workspace/_external/other']]);
    const b = await svc.pullExternalDir('E:\\project');
    assert.strictEqual(b.ok, true);
    assert.strictEqual(b.skipped, 'not-external');
  });

  // ---- ESLint：lintSingleFile（此前 main.js 调用了不存在的 lintFile → 工具恒失败）----
  testAsync('ESLint：lintSingleFile 对临时工程返回诊断（含 no-unused-vars）', async () => {
    const ESLintService = require('../src/main/eslint-service.js');
    assert.strictEqual(
      typeof ESLintService.lintSingleFile,
      'function',
      '服务应导出 lintSingleFile',
    );
    assert.strictEqual(
      typeof ESLintService.lintFile,
      'undefined',
      '不存在 lintFile（避免再次误用）',
    );
    const proj = fs.mkdtempSync(_path.join(_os.tmpdir(), 'cibyp-eslint-'));
    try {
      fs.writeFileSync(
        _path.join(proj, 'eslint.config.mjs'),
        "export default [{ rules: { 'no-unused-vars': 'error' } }];\n",
      );
      const file = _path.join(proj, 'a.js');
      fs.writeFileSync(file, 'const unused = 1;\n');
      assert.strictEqual(
        ESLintService.isProjectLintable(proj),
        true,
        '有 eslint.config 应判定为可 lint',
      );
      const r = await ESLintService.lintSingleFile(file);
      assert.strictEqual(r.ok, true, 'lintSingleFile 应成功: ' + JSON.stringify(r).slice(0, 200));
      assert.ok(Array.isArray(r.results) && r.results.length >= 1, '应至少有一条诊断');
      assert.strictEqual(r.results[0].ruleId, 'no-unused-vars');
      assert.strictEqual(r.results[0].severity, 'error');
    } finally {
      fs.rmSync(proj, { recursive: true, force: true });
    }
  });

  // ---- 工具选择：点名工具/触发原因/媒体类别（静态回归，防止再次出现"ok 但没补上 ffmpeg"）----
  test('工具选择：reoptimize 支持点名工具且原因进入选择（静态回归）', () => {
    const src = fs.readFileSync(
      _path.join(__dirname, '..', 'src', 'renderer', 'js', 'agent.js'),
      'utf8',
    );
    assert.ok(/__reoptimizeToolSelection/.test(src));
    assert.ok(
      /tools:\s*\{[\s\S]{0,200}type:\s*'array'/.test(src),
      '内部工具 schema 应支持点名 tools 数组',
    );
    assert.ok(/requestedValid/.test(src), '应处理点名工具');
    assert.ok(!/slice\(0,\s*24\)/.test(src), '决策模型不应再截断类别（ffmpeg 类别曾被裁掉）');
    assert.ok(/本次需要补充工具的原因/.test(src), 'System One 决策模型的 state 应包含触发原因');
    assert.ok(/FFmpeg 媒体/.test(src) && /ffmpegInfo/.test(src), '启发式应包含媒体类别/明确示例');
    assert.ok(/eslintLint/.test(src), '选择提示应包含 eslint 示例');
  });

  // ---- 路径判定（全平台生产级：不能再用"以 / 开头 = VM 路径"）----
  const vmPaths = require('../src/main/vm/vm-paths.js');

  test('VM 路径判定：工作区/系统目录/C 盘/相对路径', () => {
    assert.strictEqual(vmPaths.isVmPath('/workspace/a.txt'), true, '挂载点内 → VM');
    assert.strictEqual(vmPaths.isVmPath('/workspace'), true);
    assert.strictEqual(vmPaths.isVmPath('/tmp/x.png'), true, 'guest 系统目录 → VM');
    assert.strictEqual(vmPaths.isVmPath('/root/.bashrc'), true);
    assert.strictEqual(vmPaths.isVmPath('C:\\Users\\x\\a.txt'), false, 'Windows 宿主路径');
    assert.strictEqual(vmPaths.isVmPath('relative/file.txt'), false, '相对路径');
    assert.strictEqual(
      vmPaths.isVmPath('/workspaceXYZ/a'),
      true,
      '不在挂载点内的绝对路径默认按 VM 处理（边界由 isUnder/relUnder 保证）',
    );
  });

  test('VM 路径判定：isUnder 边界（避免 /workspaceXYZ 命中 /workspace）', () => {
    assert.strictEqual(vmPaths.isUnder('/a/b', '/a/b/c'), true);
    assert.strictEqual(vmPaths.isUnder('/a/b', '/a/b'), true);
    assert.strictEqual(vmPaths.isUnder('/a/b', '/a/bc/d'), false);
    assert.strictEqual(vmPaths.relUnder('/a/b', '/a/b/c/d.txt'), 'c/d.txt');
    assert.strictEqual(vmPaths.relUnder('/a/b', '/a/bc/d'), null);
    assert.ok(!vmPaths.shellQuote("a'b").includes("'a'b'"), 'shellQuote 应转义单引号');
  });

  test('remapResult：file:// 前缀与反斜杠路径也能回映', () => {
    const tmp = 'C:\\Users\\x\\AppData\\Local\\Temp\\cibyp-shot';
    const out = remapResult(
      {
        url: 'file://' + tmp.replace(/\\/g, '/') + '/shot.png',
        urls: ['file://' + tmp.replace(/\\/g, '/') + '/a.png'],
      },
      [[tmp, '/workspace/_uploads']],
    );
    assert.strictEqual(out.url, 'file:///workspace/_uploads/shot.png');
    assert.strictEqual(out.urls[0], 'file:///workspace/_uploads/a.png');
  });

  test('VM 工具文件接口：未映射宿主资源禁止原样传入', () => {
    const { createToolFiles } = require('../src/main/vm/tool-files');
    const io = createToolFiles({
      fs,
      getVmService: () => ({
        runtime: { location: 'vm', vm: { workspaceMount: '/workspace' } },
        workspaceRoot: null,
      }),
    });
    assert.throws(() => io.resolve('C:/app-assets/font.ttf'), /映射范围/);
    assert.strictEqual(io.resolve('/workspace/a.txt'), '/workspace/a.txt');
  });

  // ---- VM 图形栈：Wayland（sway/wayvnc/grim/wtype/wl-clipboard）与 X11 回退 ----
  test('VM 图形栈：Wayland 后端实现完整且保留 X11 回退（静态回归）', () => {
    const src = fs.readFileSync(
      _path.join(__dirname, '..', 'src', 'main', 'vm', 'vm-graphics.ts'),
      'utf8',
    );
    for (const needle of [
      '_startWayland',
      'cibyp-session',
      'WAYLAND_DISPLAY',
      'wayvnc',
      'grim',
      'wtype',
      'ydotool',
      'wl-copy',
      'wl-paste',
      'WLR_BACKENDS',
      'WLR_RENDERER',
      'ozone-platform=wayland',
    ]) {
      assert.ok(src.includes(needle), '缺少 Wayland 支持：' + needle);
    }
    for (const legacy of ['Xvfb', 'x11vnc', 'xdotool', 'xclip', 'x11grab']) {
      assert.ok(src.includes(legacy), '旧镜像 X11 回退不应被删除：' + legacy);
    }
    assert.ok(
      /'wayland' \| 'x11'/.test(src) || src.includes("? 'wayland' : 'x11'"),
      '应自动探测后端',
    );
  });

  // ---- CIBYP-VM-OS 0.2.0：镜像侧自研桌面契约（应用依赖的不变量）----
  test('镜像契约：自研桌面（cibyp-shell/cibyp-session/基础软件）由 CI 断言', () => {
    const vmos = 'D:/cibyp-vm-os-repo/tests/boot-smoke.js';
    if (!fs.existsSync(vmos)) {
      console.log('    (跳过：本机无 cibyp-vm-os 检出)');
      return;
    }
    const src = fs.readFileSync(vmos, 'utf8');
    for (const needle of [
      'cibyp-desktop-smoke',
      'cibyp-session',
      'cibyp-shell',
      'Gtk4LayerShell',
      'desktop-preview',
    ]) {
      assert.ok(src.includes(needle), 'boot 冒烟应校验：' + needle);
    }
  });

  // ---- 打包/平台：关键配置不回归 ----
  test('打包配置：mac 签名 entitlements + sherpa 平台包 + 排除 VM 构建目录', () => {
    const pkg = JSON.parse(fs.readFileSync(_path.join(__dirname, '..', 'package.json'), 'utf8'));
    const b = pkg.build || {};
    assert.ok(b.mac && b.mac.hardenedRuntime === true, 'mac.hardenedRuntime 应开启');
    assert.ok(b.mac.entitlements && b.mac.entitlementsInherit, '应配置 entitlements');
    assert.ok(
      (b.asarUnpack || []).includes('**/*') ||
        (b.asarUnpack || []).includes('node_modules/sherpa-onnx-*/**/*'),
      'sherpa 平台包应通配 unpack',
    );
    assert.ok(
      (b.files || []).some((f) => f.includes('assets/voice-models')),
      '打包应排除语音模型（运行期按需下载）',
    );
    assert.ok(
      (b.files || []).some((f) => f.includes('assets/aria2')),
      '打包应排除构建期 aria2 多平台二进制',
    );
    const packScript = fs.readFileSync(
      _path.join(__dirname, '..', 'scripts', 'package.js'),
      'utf8',
    );
    assert.ok(!packScript.includes('hideForPack'), '打包不应移动源目录');
    assert.ok(
      b.files.includes('src/**/*') && b.files.includes('assets/**/*'),
      '打包应显式收集运行资源',
    );
    assert.ok(!b.files.includes('**/*'), '不应把整个仓库打入产物');
    const pkgForHooks = JSON.parse(
      fs.readFileSync(_path.join(__dirname, '..', 'package.json'), 'utf8'),
    );
    assert.ok(
      pkgForHooks.build && pkgForHooks.build.beforePack,
      '应保留 beforePack 钩子（build-info.json）',
    );
    for (const f of [b.mac.entitlements, b.mac.entitlementsInherit]) {
      assert.ok(fs.existsSync(_path.join(__dirname, '..', f)), 'entitlements 文件应存在: ' + f);
    }
  });

  test('ssh2 密钥生成：OpenSSH 私钥格式 + authorized_keys 行', () => {
    const kp = provision.generateSshKeyPair();
    assert.ok(
      kp.privateKey.includes('BEGIN OPENSSH PRIVATE KEY') ||
        kp.privateKey.includes('BEGIN PRIVATE KEY'),
      'ssh2 只稳定支持 OpenSSH/PEM 私钥',
    );
    assert.ok(
      /^ssh-ed25519 [A-Za-z0-9+/=]+/.test(provision.toAuthorizedKey(kp.publicKey, 'x')) ||
        /^ssh-ed25519 /.test(kp.publicKey),
    );
  });

  // ---- tar 编解码（工作区同步的传输层）----
  const {
    writeTar,
    parseTar,
    dirEntriesFor,
    splitUstarName,
    paxRecord,
  } = require('../src/main/vm/vm-tar.js');

  test('tar：短路径与目录条目回环', () => {
    const entries = [...dirEntriesFor(['a/b.txt']), { name: 'a/b.txt', data: 'hello' }];
    const { entries: back, warnings } = parseTar(writeTar(entries));
    assert.deepStrictEqual(warnings, []);
    const dirs = back.filter((e) => e.type === '5').map((e) => e.name);
    assert.ok(dirs.includes('a/'), '应自动补齐目录条目');
    const file = back.find((e) => e.name === 'a/b.txt');
    assert.strictEqual(file.data.toString(), 'hello');
  });

  test('tar：长路径（ustar prefix 拆分 ≤255）与超长路径（pax）', () => {
    const midName = 'mid/' + 'x'.repeat(90) + '/file.js';
    const split = splitUstarName(midName);
    assert.ok(
      split && split.prefix === 'mid' && split.name.endsWith('/file.js'),
      '应拆出 prefix 并保留完整相对路径',
    );
    assert.ok(Buffer.byteLength(split.name) <= 100 && Buffer.byteLength(split.prefix) <= 155);
    // 真正超过 255 字节（prefix+name 装不下）才走 pax
    const huge = 'deep/'.repeat(40) + 'y'.repeat(80) + '.js';
    assert.ok(
      Buffer.byteLength(huge, 'utf8') > 255,
      'fixture 应超过 255 字节: ' + Buffer.byteLength(huge, 'utf8'),
    );
    assert.strictEqual(splitUstarName(huge), null, '超过 255 应交给 pax');
    const entries = [
      ...dirEntriesFor([midName, huge]),
      { name: midName, data: 'mid' },
      { name: huge, data: 'huge' },
    ];
    const { entries: back, warnings } = parseTar(writeTar(entries));
    assert.deepStrictEqual(warnings, []);
    assert.strictEqual(back.find((e) => e.name === midName).data.toString(), 'mid');
    assert.strictEqual(
      back.find((e) => e.name === huge).data.toString(),
      'huge',
      'pax 长路径应能回环',
    );
  });

  test('tar：pax 记录长度自洽（多字节字符也正确）', () => {
    for (const v of ['abc', '中文路径/文件.js', 'x'.repeat(120)]) {
      const rec = paxRecord('path', v);
      const len = parseInt(rec.split(' ')[0], 10);
      assert.strictEqual(Buffer.byteLength(rec, 'utf8'), len, 'pax 长度应等于实际字节数: ' + v);
      assert.ok(rec.endsWith('\n'));
    }
  });

  test('tar：损坏输入不抛错（返回 warning）', () => {
    const tar = writeTar([{ name: 'a.txt', data: 'x' }]);
    const broken = Buffer.from(tar);
    broken[0] = 0; // 破坏首头校验和
    const r = parseTar(broken);
    assert.ok(r.warnings.length > 0, '应报告 warning 而不是抛错');
  });

  // ---- 工作区同步 diff 语义 ----
  const { WorkspaceSync } = require('../src/main/vm/vm-workspace.js');

  test('工作区同步：diff 三方比较（推送/拉回/冲突/删除）', () => {
    const sync = new WorkspaceSync({
      hostRoot: '/tmp/ws',
      vmMount: '/workspace',
      options: { dryRun: true },
    });
    const t = 1000;
    sync.baseline = {
      version: 1,
      files: {
        'a.txt': { size: 1, mtimeMs: t },
        'b.txt': { size: 1, mtimeMs: t },
        'c.txt': { size: 1, mtimeMs: t },
        'd.txt': { size: 1, mtimeMs: t },
        'keep.txt': { size: 1, mtimeMs: t },
      },
    };
    const host = {
      'a.txt': { size: 2, mtimeMs: t + 5000 }, // 宿主改 → 推送
      'b.txt': { size: 1, mtimeMs: t }, // 未变
      'c.txt': { size: 1, mtimeMs: t }, // VM 改 → 不推送
      'd.txt': { size: 1, mtimeMs: t }, // 两侧未变
      'new.txt': { size: 1, mtimeMs: t + 1 }, // 宿主新增 → 推送
      'keep.txt': { size: 1, mtimeMs: t }, // VM 删除、宿主未变 → 同步删除到宿主
    };
    const vm = {
      'a.txt': { size: 1, mtimeMs: t },
      'b.txt': { size: 1, mtimeMs: t },
      'c.txt': { size: 3, mtimeMs: t + 9000 }, // VM 改 → 拉回
      'd.txt': { size: 1, mtimeMs: t },
      'gone.txt': { size: 9, mtimeMs: t + 70000 }, // VM 新增 → 拉回
      // keep.txt 在 VM 被删且宿主未变 → deletesHost
    };
    const d = sync.diff(host, vm);
    assert.deepStrictEqual(d.toVm.sort(), ['a.txt', 'new.txt'].sort());
    assert.deepStrictEqual(d.toHost.sort(), ['c.txt', 'gone.txt'].sort());
    assert.deepStrictEqual(d.deletesHost, ['keep.txt']);
    assert.deepStrictEqual(d.deletesVm, []);
    assert.deepStrictEqual(d.conflicts, []);
  });

  test('工作区同步：删除方向（宿主删→删 VM；VM 删→删宿主）', () => {
    const sync = new WorkspaceSync({ hostRoot: '/tmp/ws', options: { dryRun: true } });
    sync.baseline = {
      version: 1,
      files: { 'hostdel.txt': { size: 1, mtimeMs: 1 }, 'vmdel.txt': { size: 1, mtimeMs: 1 } },
    };
    const host = { 'vmdel.txt': { size: 1, mtimeMs: 1 } }; // hostdel.txt 宿主删除
    const vm = { 'hostdel.txt': { size: 1, mtimeMs: 1 } }; // vmdel.txt 在 VM 删除
    const d = sync.diff(host, vm);
    assert.deepStrictEqual(d.deletesVm, ['hostdel.txt'], '宿主删除应同步到 VM');
    assert.deepStrictEqual(d.deletesHost, ['vmdel.txt'], 'VM 删除应同步到宿主');
  });

  test('工作区同步：两侧同改判定冲突（较新方胜）', () => {
    const sync = new WorkspaceSync({ hostRoot: '/tmp/ws', options: { dryRun: true } });
    sync.baseline = { version: 1, files: { 'x.txt': { size: 1, mtimeMs: 1000 } } };
    const host = { 'x.txt': { size: 10, mtimeMs: 5000 } };
    const vm = { 'x.txt': { size: 20, mtimeMs: 9000 } };
    const d = sync.diff(host, vm);
    assert.strictEqual(d.conflicts.length, 1);
    assert.strictEqual(d.conflicts[0].winner, 'vm');
    assert.deepStrictEqual(d.toHost, ['x.txt']);
    assert.deepStrictEqual(d.toVm, []);
    // 两侧内容一致 → 无冲突
    const d2 = sync.diff(
      { 'x.txt': { size: 5, mtimeMs: 5000 } },
      { 'x.txt': { size: 5, mtimeMs: 5000 } },
    );
    assert.deepStrictEqual(d2.conflicts, []);
  });

  test('工作区同步：排除规则（node_modules/dist/.git/大文件后缀）', () => {
    const sync = new WorkspaceSync({ hostRoot: '/tmp/ws', options: {} });
    for (const p of [
      'node_modules/x/y.js',
      'a/dist/b.js',
      '.git/HEAD',
      'a/b.qcow2',
      'a/b.log',
      'deep/node_modules/z',
    ]) {
      assert.strictEqual(sync.shouldExclude(p), true, '应排除: ' + p);
    }
    for (const p of ['src/a.js', '.gitignore', 'docs/readme.md', 'dist.txt']) {
      assert.strictEqual(sync.shouldExclude(p), false, '不应排除: ' + p);
    }
  });

  test('工作区同步：分批（字节/文件数上限）与路径映射', () => {
    const sizes = {
      a: { size: 10 * 1024 * 1024 },
      b: { size: 10 * 1024 * 1024 },
      c: { size: 1024 },
    };
    const batches = WorkspaceSync.batches(['a', 'b', 'c'], sizes, 16 * 1024 * 1024, 2000);
    assert.strictEqual(batches.length, 2, '两个 10MB 文件不应同批（16MB 上限）');
    assert.deepStrictEqual(batches[0], ['a']);
    assert.deepStrictEqual(batches[1], ['b', 'c']);
    const byCount = WorkspaceSync.batches(['a', 'b', 'c'], sizes, 1024 ** 3, 2);
    assert.strictEqual(byCount.length, 2);
    const hostRoot = process.platform === 'win32' ? 'D:/ws' : '/tmp/cibyp-ws-test';
    const sync = new WorkspaceSync({ hostRoot, vmMount: '/workspace' });
    assert.strictEqual(sync.toVmPath(hostRoot + '/sub/a.js'), '/workspace/sub/a.js');
    assert.strictEqual(
      sync.toHostPath('/workspace/sub/a.js').replace(/\\/g, '/'),
      hostRoot + '/sub/a.js',
    );
  });
}

// ---- DeepSeek 插件兼容层（fixture 插件端到端）----
async function runDsPluginTests() {
  console.log('\nDeepSeek Plugin Compatibility:');
  const fsLocal = require('fs');
  const pathLocal = require('path');
  const osLocal = require('os');

  test('translator：dsh 工具名 → CIBYP 实现名 + 参数适配', () => {
    const t = require('../src/renderer/js/ds-compat/translator.js');
    assert.strictEqual(t.resolveDsToolName('read_file'), 'readFile');
    assert.strictEqual(t.resolveDsToolName('bash'), 'runShellScriptCode');
    assert.strictEqual(t.resolveDsToolName('unknown_tool'), 'unknown_tool');
    const adapted = t.adaptDsArgs('bash', { command: 'ls -la' });
    assert.strictEqual(adapted.script, 'ls -la');
    assert.strictEqual(t.getDsCompatTier('read_file'), 'translated');
    assert.strictEqual(t.getDsCompatTier('todo_write'), 'declared');
    assert.strictEqual(t.getDsCompatTier('custom_tool'), 'native');
  });

  await testAsync('fixture 插件：安装 → 启用 → 工具注册 → 执行 → 卸载（端到端）', async () => {
    const dataDir = fsLocal.mkdtempSync(pathLocal.join(osLocal.tmpdir(), 'cibyp-ds-test-'));
    const srcDir = pathLocal.join(dataDir, 'fixture-src');
    fsLocal.mkdirSync(srcDir);
    fsLocal.writeFileSync(
      pathLocal.join(srcDir, 'package.json'),
      JSON.stringify({
        name: 'fixture-add-plugin',
        version: '1.0.0',
        type: 'module',
        main: 'index.js',
      }),
    );
    fsLocal.writeFileSync(
      pathLocal.join(srcDir, 'index.js'),
      [
        "import { defineTool } from '@deepseek-ai/dsh-tools';",
        "export const name = 'fixture-add-plugin';",
        "export const inject = ['tools'];",
        'export function apply(ctx) {',
        '  ctx.tools.register(defineTool({',
        "    name: 'add_numbers',",
        "    description: 'Add two numbers',",
        "    parameters: { a: { type: 'number', required: true, description: 'a' }, b: { type: 'number', required: true, description: 'b' } },",
        "    output: { schema: { type: 'number' }, render: (_a, v) => [{ type: 'text', text: String(v) }] },",
        '    async execute(args) { return args.a + args.b; }',
        '  }));',
        '}',
        '',
      ].join('\n'),
    );
    const { PluginManager } = require('../src/main/ds-compat/plugin-manager.js');
    const pm = new PluginManager(dataDir, { applyTimeoutMs: 800 }).init();
    try {
      const installed = await pm.install({ type: 'local', ref: srcDir });
      assert.strictEqual(installed.id, 'fixture-add-plugin');
      const enabled = await pm.setEnabled(installed.id, true);
      assert.strictEqual(enabled.ok, true, enabled.error || '');
      assert.strictEqual(enabled.plugin.toolCount, 1);
      assert.deepStrictEqual(
        enabled.plugin.tools.map((t) => t.name),
        ['add_numbers'],
      );
      const call = await pm.callTool('fixture-add-plugin', 'add_numbers', { a: 2, b: 3 });
      assert.strictEqual(call.ok, true, call.error || '');
      assert.strictEqual(call.content, '5');
      assert.strictEqual(call.value, 5);
      const uninstalled = await pm.uninstall(installed.id);
      assert.strictEqual(uninstalled.ok, true);
      assert.strictEqual(pm.list().length, 0);
    } finally {
      try {
        await pm.dispose();
      } catch {
        /* ignore */
      }
      try {
        fsLocal.rmSync(dataDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  });

  await testAsync('fixture 插件：本地更新（换目录升级、保留启用/配置、失败回滚）', async () => {
    const dataDir = fsLocal.mkdtempSync(pathLocal.join(osLocal.tmpdir(), 'cibyp-ds-upd-'));
    const mkSrc = (ver, toolName) => {
      const dir = pathLocal.join(dataDir, `src-${ver}`);
      fsLocal.mkdirSync(dir, { recursive: true });
      fsLocal.writeFileSync(
        pathLocal.join(dir, 'package.json'),
        JSON.stringify({
          name: 'fixture-update-plugin',
          version: ver,
          type: 'module',
          main: 'index.js',
        }),
      );
      fsLocal.writeFileSync(
        pathLocal.join(dir, 'index.js'),
        [
          "import { defineTool } from '@deepseek-ai/dsh-tools';",
          "export const name = 'fixture-update-plugin';",
          "export const inject = ['tools'];",
          'export function apply(ctx) {',
          `  ctx.tools.register(defineTool({ name: '${toolName}', description: 't',`,
          "    parameters: {}, output: { schema: { type: 'number' } },",
          '    async execute() { return 42; } }));',
          '}',
          '',
        ].join('\n'),
      );
      return dir;
    };
    const { PluginManager } = require('../src/main/ds-compat/plugin-manager.js');
    const pm = new PluginManager(dataDir, { applyTimeoutMs: 800 }).init();
    try {
      const v1 = await pm.install({ type: 'local', ref: mkSrc('1.0.0', 'tool_v1') });
      await pm.setEnabled(v1.id, true);
      await pm.setConfig(v1.id, { keep: 'yes' });

      const upd = await pm.update(v1.id, { ref: mkSrc('1.1.0', 'tool_v2') });
      assert.strictEqual(upd.ok, true, upd.error || '');
      assert.strictEqual(upd.plugin.version, '1.1.0');
      assert.strictEqual(upd.plugin.config.keep, 'yes', '更新后应保留用户配置');
      assert.strictEqual(upd.plugin.enabled, true, '更新后应保留启用状态');
      assert.deepStrictEqual(
        (upd.plugin.tools || []).map((t) => t.name),
        ['tool_v2'],
      );

      // 指向不存在的目录 → 失败且旧版本回滚保留
      const bad = await pm.update(v1.id, { ref: pathLocal.join(dataDir, 'no-such-dir') });
      assert.strictEqual(bad.ok, false);
      const rec = pm.list().find((p) => p.id === v1.id);
      assert.ok(rec, '失败后旧记录应保留');
      assert.strictEqual(rec.version, '1.1.0');
    } finally {
      try {
        await pm.dispose();
      } catch {
        /* ignore */
      }
      try {
        fsLocal.rmSync(dataDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  });

  test('pluginManager：npm 安装产物定位与 spec 名解析（离线）', () => {
    const { PluginManager } = require('../src/main/ds-compat/plugin-manager.js');
    const dataDir = fsLocal.mkdtempSync(pathLocal.join(osLocal.tmpdir(), 'cibyp-pkg-find-'));
    const pm = new PluginManager(dataDir).init();
    try {
      assert.strictEqual(pm._parseSpecName('dsh-tool-git'), 'dsh-tool-git');
      assert.strictEqual(pm._parseSpecName('dsh-monitor@0.1.1'), 'dsh-monitor');
      assert.strictEqual(pm._parseSpecName('github:AbnerAI/dsh-monitor'), 'dsh-monitor');
      assert.strictEqual(
        pm._parseSpecName('git+https://github.com/lxj808624/dsh-tool-git.git#v0.1.2'),
        'dsh-tool-git',
      );
      assert.strictEqual(
        pm._parseSpecName('@deepseek-ai/dsh-tools@1.0.0'),
        '@deepseek-ai/dsh-tools',
      );

      // 模拟 npm 12 --no-save 的产物：只有 node_modules，没有根 package.json
      const tmp = pathLocal.join(dataDir, 'tmp');
      const target = pathLocal.join(tmp, 'node_modules', 'dsh-tool-git');
      fsLocal.mkdirSync(target, { recursive: true });
      fsLocal.writeFileSync(
        pathLocal.join(target, 'package.json'),
        JSON.stringify({ name: 'dsh-tool-git', version: '0.1.2' }),
      );
      fsLocal.mkdirSync(pathLocal.join(tmp, 'node_modules', '@deepseek-ai', 'cordis'), {
        recursive: true,
      });
      fsLocal.writeFileSync(
        pathLocal.join(tmp, 'node_modules', '@deepseek-ai', 'cordis', 'package.json'),
        JSON.stringify({ name: '@deepseek-ai/cordis' }),
      );
      fsLocal.writeFileSync(pathLocal.join(tmp, 'node_modules', '.package-lock.json'), '{}');
      const found = pm._findInstalledPkg(tmp, 'dsh-tool-git');
      assert.strictEqual(found, target);
      assert.strictEqual(pm._findInstalledPkg(tmp, 'nonexistent-pkg'), null);

      // GitHub 仓库名 ≠ 包名：根 package.json 的 dependencies 才是权威来源
      const tmp2 = pathLocal.join(dataDir, 'tmp2');
      const target2 = pathLocal.join(tmp2, 'node_modules', 'dsh-cc-tui');
      fsLocal.mkdirSync(target2, { recursive: true });
      fsLocal.writeFileSync(
        pathLocal.join(target2, 'package.json'),
        JSON.stringify({ name: 'dsh-cc-tui', version: '0.3.3' }),
      );
      fsLocal.mkdirSync(pathLocal.join(tmp2, 'node_modules', 'some-peer'), { recursive: true });
      fsLocal.writeFileSync(
        pathLocal.join(pathLocal.join(tmp2, 'node_modules', 'some-peer'), 'package.json'),
        JSON.stringify({ name: 'some-peer' }),
      );
      fsLocal.writeFileSync(
        pathLocal.join(tmp2, 'package.json'),
        JSON.stringify({ dependencies: { 'dsh-cc-tui': 'github:ccch1mneyyy/dsh-TUI' } }),
      );
      assert.strictEqual(pm._findInstalledPkg(tmp2, 'github:ccch1mneyyy/dsh-TUI'), target2);
    } finally {
      try {
        fsLocal.rmSync(dataDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  });

  test('pluginManager：npm 12 安全限制（EALLOWGIT 重试 + 清洗 allow-scripts 环境）', () => {
    const content = fsLocal.readFileSync(
      pathLocal.join(__dirname, '../src/main/ds-compat/plugin-manager.ts'),
      'utf-8',
    );
    assert.ok(
      content.includes('delete npmEnv.npm_config_allow_scripts'),
      '应清洗 npm_config_allow_scripts 环境变量',
    );
    assert.ok(content.includes("'--allow-git=root'"), 'EALLOWGIT 后应以 --allow-git=root 重试');
    assert.ok(content.includes('/EALLOWGIT/.test'), '应检测 EALLOWGIT 错误');
    assert.ok(
      content.includes('--allow-git=root') && content.includes('ignore-scripts'),
      'git 抓取放开但脚本仍应禁用',
    );
  });

  await testAsync(
    'fixture 插件：cordis ESM 命名导入 + class extends Service（单实例）',
    async () => {
      const dataDir = fsLocal.mkdtempSync(pathLocal.join(osLocal.tmpdir(), 'cibyp-esm-test-'));
      const srcDir = pathLocal.join(dataDir, 'src');
      fsLocal.mkdirSync(srcDir);
      fsLocal.writeFileSync(
        pathLocal.join(srcDir, 'package.json'),
        JSON.stringify({
          name: 'fixture-cordis-esm',
          version: '1.0.0',
          type: 'module',
          main: 'index.js',
        }),
      );
      fsLocal.writeFileSync(
        pathLocal.join(srcDir, 'index.js'),
        [
          "import { Context, Service } from '@deepseek-ai/cordis';",
          "export const name = 'fixture-cordis-esm';",
          'export class Plugin extends Service {',
          "  static inject = ['tools'];",
          '  constructor(ctx) {',
          "    super(ctx, 'fixture-cordis-esm');",
          '    const contextRef = ctx;',
          '    ctx.tools.register({',
          "      name: 'is_context', description: 'Check ctx', parameters: {},",
          '      async execute() { return Context.is(contextRef); },',
          "      output: { schema: { type: 'boolean' }, render: (_a, v) => [{ type: 'text', text: String(v) }] }",
          '    });',
          '  }',
          '}',
          'export default Plugin;',
          '',
        ].join('\n'),
      );
      const { PluginManager } = require('../src/main/ds-compat/plugin-manager.js');
      const pm = new PluginManager(dataDir, { applyTimeoutMs: 800 }).init();
      try {
        const installed = await pm.install({ type: 'local', ref: srcDir });
        const enabled = await pm.setEnabled(installed.id, true);
        assert.strictEqual(enabled.ok, true, enabled.error || '');
        assert.deepStrictEqual(enabled.plugin.compatIssues, []);
        assert.deepStrictEqual(
          enabled.plugin.tools.map((t) => t.name),
          ['is_context'],
        );
        const call = await pm.callTool(installed.id, 'is_context', {}, { cwd: process.cwd() });
        assert.strictEqual(call.ok, true, call.error || '');
        assert.strictEqual(call.content, 'true');
      } finally {
        try {
          await pm.dispose();
        } catch {
          /* ignore */
        }
        try {
          fsLocal.rmSync(dataDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    },
  );

  await testAsync('fixture 插件：模块级 Schemastery Config 校验（默认值合并）', async () => {
    const dataDir = fsLocal.mkdtempSync(pathLocal.join(osLocal.tmpdir(), 'cibyp-config-test-'));
    const srcDir = pathLocal.join(dataDir, 'src');
    fsLocal.mkdirSync(srcDir);
    fsLocal.writeFileSync(
      pathLocal.join(srcDir, 'package.json'),
      JSON.stringify({
        name: 'fixture-config',
        version: '1.0.0',
        type: 'module',
        main: 'index.js',
      }),
    );
    fsLocal.writeFileSync(
      pathLocal.join(srcDir, 'index.js'),
      [
        "import z from '@deepseek-ai/schemastery';",
        "export const name = 'fixture-config';",
        "export const inject = ['tools'];",
        'export const Config = z.object({ factor: z.number().default(2) });',
        'export function apply(ctx, config) {',
        '  ctx.tools.register({',
        "    name: 'multiply', description: 'n * factor', parameters: { n: { type: 'number', required: true } },",
        '    async execute(args) { return args.n * config.factor; },',
        "    output: { schema: { type: 'number' }, render: (_a, v) => [{ type: 'text', text: String(v) }] }",
        '  });',
        '}',
        '',
      ].join('\n'),
    );
    const { PluginManager } = require('../src/main/ds-compat/plugin-manager.js');
    const pm = new PluginManager(dataDir).init();
    try {
      const installed = await pm.install({ type: 'local', ref: srcDir });
      const enabled = await pm.setEnabled(installed.id, true);
      assert.strictEqual(enabled.ok, true, enabled.error || '');
      assert.deepStrictEqual(enabled.plugin.compatIssues, []);
      const call = await pm.callTool(installed.id, 'multiply', { n: 5 }, { cwd: process.cwd() });
      assert.strictEqual(call.ok, true, call.error || '');
      assert.strictEqual(call.value, 10);
    } finally {
      try {
        await pm.dispose();
      } catch {
        /* ignore */
      }
      try {
        fsLocal.rmSync(dataDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  });

  await testAsync('fixture 插件：缺失注入依赖诊断（不静默休眠）', async () => {
    const dataDir = fsLocal.mkdtempSync(pathLocal.join(osLocal.tmpdir(), 'cibyp-inject-test-'));
    const srcDir = pathLocal.join(dataDir, 'src');
    fsLocal.mkdirSync(srcDir);
    fsLocal.writeFileSync(
      pathLocal.join(srcDir, 'package.json'),
      JSON.stringify({
        name: 'fixture-inject',
        version: '1.0.0',
        type: 'module',
        main: 'index.js',
      }),
    );
    fsLocal.writeFileSync(
      pathLocal.join(srcDir, 'index.js'),
      [
        "export const name = 'fixture-inject';",
        "export const inject = ['tools', 'noSuchService'];",
        'export function apply(ctx) {',
        "  ctx.tools.register({ name: 'never_registered', description: 'x', parameters: {}, execute: async () => null });",
        '}',
        '',
      ].join('\n'),
    );
    const { PluginManager } = require('../src/main/ds-compat/plugin-manager.js');
    const pm = new PluginManager(dataDir).init();
    try {
      const installed = await pm.install({ type: 'local', ref: srcDir });
      const enabled = await pm.setEnabled(installed.id, true);
      assert.strictEqual(enabled.ok, true, enabled.error || '');
      assert.strictEqual(enabled.plugin.toolCount, 0);
      assert.ok(
        enabled.plugin.compatIssues.some((i) => i.includes('缺少宿主服务注入')),
        '应报告缺失注入依赖',
      );
    } finally {
      try {
        await pm.dispose();
      } catch {
        /* ignore */
      }
      try {
        fsLocal.rmSync(dataDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  });

  await testAsync('fixture 插件：fs/shell 桥接可用（readText + shell run）', async () => {
    const dataDir = fsLocal.mkdtempSync(pathLocal.join(osLocal.tmpdir(), 'cibyp-bridge-test-'));
    const srcDir = pathLocal.join(dataDir, 'src');
    fsLocal.mkdirSync(srcDir);
    fsLocal.writeFileSync(pathLocal.join(srcDir, 'note.txt'), 'bridge-content');
    fsLocal.writeFileSync(
      pathLocal.join(srcDir, 'package.json'),
      JSON.stringify({
        name: 'fixture-bridge',
        version: '1.0.0',
        type: 'module',
        main: 'index.js',
      }),
    );
    fsLocal.writeFileSync(
      pathLocal.join(srcDir, 'index.js'),
      [
        "export const name = 'fixture-bridge';",
        "export const inject = ['tools', 'fs', 'shell'];",
        'export function apply(ctx) {',
        "  const fsService = ctx.get('fs');",
        "  const shellService = ctx.get('shell');",
        '  ctx.tools.register({',
        "    name: 'read_note', description: 'read note.txt', parameters: {},",
        '    async execute(args, exec) {',
        "      const target = await fsService.resolve(args.rel || 'note.txt', { cwd: exec.cwd || process.cwd() });",
        '      return await fsService.readText(target);',
        '    },',
        "    output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: String(v) }] }",
        '  });',
        '  ctx.tools.register({',
        "    name: 'shell_echo', description: 'echo', parameters: { cmd: { type: 'string', required: true } },",
        '    async execute(args) {',
        '      const spec = shellService.resolve({ command: args.cmd, workdir: process.cwd(), timeoutMs: 15000 });',
        '      const res = await shellService.run(spec);',
        '      return res.stdout.text.trim();',
        '    },',
        "    output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: String(v) }] }",
        '  });',
        '}',
        '',
      ].join('\n'),
    );
    const { PluginManager } = require('../src/main/ds-compat/plugin-manager.js');
    const pm = new PluginManager(dataDir).init();
    try {
      const installed = await pm.install({ type: 'local', ref: srcDir });
      const enabled = await pm.setEnabled(installed.id, true);
      assert.strictEqual(enabled.ok, true, enabled.error || '');
      assert.deepStrictEqual(
        enabled.plugin.tools.map((t) => t.name),
        ['read_note', 'shell_echo'],
      );
      const read = await pm.callTool(installed.id, 'read_note', {}, { cwd: srcDir });
      assert.strictEqual(read.ok, true, read.error || '');
      assert.strictEqual(read.content, 'bridge-content');
      const shell = await pm.callTool(
        installed.id,
        'shell_echo',
        { cmd: 'echo hi-bridge' },
        { cwd: process.cwd() },
      );
      assert.strictEqual(shell.ok, true, shell.error || '');
      assert.strictEqual(shell.content, 'hi-bridge');
    } finally {
      try {
        await pm.dispose();
      } catch {
        /* ignore */
      }
      try {
        fsLocal.rmSync(dataDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  });

  await testAsync('DS 服务翻译层：agents/sessions/sandboxPolicy/approval 对接 CIBYP', async () => {
    const dataDir = fsLocal.mkdtempSync(pathLocal.join(osLocal.tmpdir(), 'cibyp-seams-test-'));
    const srcDir = pathLocal.join(dataDir, 'src');
    fsLocal.mkdirSync(srcDir);
    fsLocal.writeFileSync(
      pathLocal.join(srcDir, 'package.json'),
      JSON.stringify({ name: 'fixture-seams', version: '1.0.0', type: 'module', main: 'index.js' }),
    );
    fsLocal.writeFileSync(
      pathLocal.join(srcDir, 'index.js'),
      [
        "export const name = 'fixture-seams';",
        "export const inject = ['agents', 'sessions', 'sandboxPolicy', 'approval', 'tools'];",
        'export function apply(ctx) {',
        "  const agents = ctx.get('agents');",
        "  const sessions = ctx.get('sessions');",
        "  const sandboxPolicy = ctx.get('sandboxPolicy');",
        "  const approval = ctx.get('approval');",
        '  ctx.tools.register({',
        "    name: 'probe_seams', description: 'probe', parameters: {},",
        '    async execute() {',
        "      const agent = agents.get('chat:t1');",
        "      const session = sessions.get('chat:t1');",
        '      const policy = await sandboxPolicy.resolve({ session });',
        "      const outcome = await approval.request({ toolName: 'probe', reason: '测试授权', agent });",
        '      return { status: agent.status, cwd: session.header.cwd, mode: policy.mode, outcome };',
        '    },',
        "    output: { schema: { type: 'object' }, render: (_a, v) => [{ type: 'text', text: JSON.stringify(v) }] }",
        '  });',
        '}',
        '',
      ].join('\n'),
    );
    const sentMessages = [];
    const transport = {
      send: (channel, payload) => sentMessages.push({ channel, payload }),
      request: async (channel, payload) => {
        sentMessages.push({ channel, payload });
        return 'denied';
      },
    };
    const { PluginManager } = require('../src/main/ds-compat/plugin-manager.js');
    const pm = new PluginManager(dataDir, {
      transport,
      getSettings: async () => ({ sandbox: { defaultMode: 'read-only' } }),
    }).init();
    try {
      await pm.syncAgents([
        {
          key: 'chat:t1',
          id: 't1',
          mode: 'chat',
          title: 'T1',
          status: 'idle',
          cwd: '/tmp/t1-workspace',
        },
      ]);
      const installed = await pm.install({ type: 'local', ref: srcDir });
      const enabled = await pm.setEnabled(installed.id, true);
      assert.strictEqual(enabled.ok, true, enabled.error || '');
      pm.host.ctx.agents.get('chat:t1').session.append('turn/start', { turn: 1 });
      const call = await pm.callTool(
        installed.id,
        'probe_seams',
        {},
        { cwd: process.cwd(), sessionKey: 'chat:t1' },
      );
      assert.strictEqual(call.ok, true, call.error || '');
      assert.strictEqual(call.value.status, 'idle');
      assert.strictEqual(call.value.cwd, '/tmp/t1-workspace');
      assert.strictEqual(call.value.mode, 'read-only');
      assert.strictEqual(call.value.outcome, 'rejected');
      // followup 经 transport 送回渲染进程
      pm.host.ctx.agents.get('chat:t1').followup({ content: [{ type: 'text', text: 'wake up' }] });
      await pm.host.ctx.agents.get('chat:t1').whenIdle();
      const followup = sentMessages.find(
        (m) => m.channel === 'ds:pluginAgentMessage' && m.payload.kind === 'plugin-turn',
      );
      assert.ok(followup, 'followup 应经 transport 送达');
      assert.strictEqual(followup.payload.text, 'wake up');
      assert.ok(
        sentMessages.some(
          (m) => m.channel === 'ds:approvalRequest' && m.payload.toolName === 'probe',
        ),
        'approval 应经 transport 请求',
      );
    } finally {
      try {
        await pm.dispose();
      } catch {
        /* ignore */
      }
      try {
        fsLocal.rmSync(dataDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  });

  await testAsync('agents.create/resume/register 桥接（真实插件调用面）', async () => {
    const dataDir = fsLocal.mkdtempSync(pathLocal.join(osLocal.tmpdir(), 'cibyp-agents-create-'));
    const requests = [];
    const transport = {
      send: (channel, payload) => requests.push({ channel, payload }),
      request: async (channel, payload) => {
        requests.push({ channel, payload });
        if (channel === 'ds:agentCreate')
          return { sessionKey: 'chat:n1', id: 'n1', title: '新建会话', cwd: '/tmp/n1' };
        if (channel === 'ds:agentResume')
          return {
            sessionKey: 'chat:e1',
            id: 'e1',
            title: '旧会话',
            cwd: '/tmp/e1',
            status: 'idle',
          };
        return { error: 'unknown channel' };
      },
    };
    const { PluginManager } = require('../src/main/ds-compat/plugin-manager.js');
    const pm = new PluginManager(dataDir, { transport, getSettings: async () => ({}) }).init();
    try {
      await pm.host.init();
      const created = await pm.host.ctx.agents.create({ instructions: '做点事', cwd: '/tmp/n1' });
      assert.ok(created, 'create 应返回句柄');
      assert.strictEqual(created.id, 'chat:n1');
      assert.strictEqual(created.status, 'idle');
      assert.strictEqual(created.session.header.cwd, '/tmp/n1');
      assert.strictEqual(created.agent, created, 'DSH 契约：create 结果应含 .agent（= 句柄自身）');
      assert.strictEqual(created.agent.id, 'chat:n1');
      await created.whenIdle();
      const before = created.session.snapshotEvents().length;
      created.session.append('custom/probe', { ok: true });
      assert.strictEqual(created.session.snapshotEvents().length, before + 1);
      const fork = pm.host.ctx.sessions.fork(created.session);
      assert.notStrictEqual(fork.id, created.session.id);
      assert.deepStrictEqual(fork.deriveMessages(), created.session.deriveMessages());
      fork.append('custom/child', {});
      assert.notStrictEqual(fork.seq, created.session.seq);
      created.steer('用户消息');
      await created.whenIdle();
      assert.ok(
        requests.some(
          (r) =>
            r.channel === 'ds:pluginAgentMessage' &&
            r.payload.kind === 'plugin-turn' &&
            r.payload.text === '用户消息',
        ),
      );
      await created.cancel({ kind: 'user' });
      assert.ok(requests.some((r) => r.payload.kind === 'stop'));
      assert.strictEqual(created.inbox.remove('x'), false);
      assert.ok(created.ctx && typeof created.ctx.get === 'function');
      assert.ok(
        requests.some((r) => r.channel === 'ds:pluginAgentMessage' && r.payload.text === '做点事'),
      );
      const resumed = await pm.host.ctx.agents.resume({ resumeSessionId: 'e1' });
      assert.strictEqual(resumed.title, '旧会话');
      assert.strictEqual(resumed.session.header.cwd, '/tmp/e1');
      const { createScope } = require('@deepseek-ai/dsh-scope');
      const external = {
        id: 'chat:r1',
        status: 'idle',
        options: {},
        session: pm.host.ctx.sessions.prepare('chat:r1', { meta: { cwd: '/tmp/r' } }),
      };
      const scope = createScope(pm.host.ctx, external);
      external.ctx = scope.ctx;
      const dispose = pm.host.ctx.agents.register(external);
      await dispose;
      assert.strictEqual(pm.host.ctx.agents.has('chat:r1'), true);
      await dispose();
      assert.strictEqual(pm.host.ctx.agents.has('chat:r1'), false);
      await scope.dispose();
      await assert.rejects(pm.host.ctx.agents.create({}), /already live/);
    } finally {
      try {
        await pm.dispose();
      } catch {
        /* ignore */
      }
      try {
        fsLocal.rmSync(dataDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  });

  await testAsync('apply 失败的服务注册清理 + 重复启用不残留（无 duplicate）', async () => {
    const dataDir = fsLocal.mkdtempSync(pathLocal.join(osLocal.tmpdir(), 'cibyp-apply-cleanup-'));
    const srcDir = pathLocal.join(dataDir, 'src');
    fsLocal.mkdirSync(srcDir);
    fsLocal.writeFileSync(
      pathLocal.join(srcDir, 'package.json'),
      JSON.stringify({
        name: 'fixture-apply-fail',
        version: '1.0.0',
        type: 'module',
        main: 'index.js',
      }),
    );
    fsLocal.writeFileSync(
      pathLocal.join(srcDir, 'index.js'),
      [
        "import { Service } from '@deepseek-ai/cordis';",
        "export const name = 'fixture-apply-fail';",
        "class ProbeSvc extends Service { constructor(ctx) { super(ctx, 'probeSvc'); } }",
        'export function apply(ctx) {',
        '  new ProbeSvc(ctx);',
        "  throw new Error('boom-after-register');",
        '}',
        '',
      ].join('\n'),
    );
    const { PluginManager } = require('../src/main/ds-compat/plugin-manager.js');
    const pm = new PluginManager(dataDir).init();
    try {
      const installed = await pm.install({ type: 'local', ref: srcDir });
      const e1 = await pm.setEnabled(installed.id, true);
      assert.strictEqual(e1.ok, true);
      assert.ok(
        (e1.plugin.compatIssues || []).some((i) => i.includes('boom-after-register')),
        '应记录 apply 失败',
      );
      assert.strictEqual(pm.host.ctx.get('probeSvc'), undefined, '失败后服务注册应被清理');
      await pm.setEnabled(installed.id, false);
      const e2 = await pm.setEnabled(installed.id, true);
      assert.strictEqual(e2.ok, true, '重复启用不应报 service has been registered');
      assert.ok(
        (e2.plugin.compatIssues || []).some((i) => i.includes('boom-after-register')),
        '第二次仍应记录失败而非 duplicate',
      );
    } finally {
      try {
        await pm.dispose();
      } catch {
        /* ignore */
      }
      try {
        fsLocal.rmSync(dataDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  });

  await testAsync(
    'apply 永不返回的插件：超时强制卸载（不挂死宿主）',
    async () => {
      const dataDir = fsLocal.mkdtempSync(pathLocal.join(osLocal.tmpdir(), 'cibyp-apply-hang-'));
      const srcDir = pathLocal.join(dataDir, 'src');
      fsLocal.mkdirSync(srcDir);
      fsLocal.writeFileSync(
        pathLocal.join(srcDir, 'package.json'),
        JSON.stringify({
          name: 'fixture-apply-hang',
          version: '1.0.0',
          type: 'module',
          main: 'index.js',
        }),
      );
      fsLocal.writeFileSync(
        pathLocal.join(srcDir, 'index.js'),
        [
          "import { Service } from '@deepseek-ai/cordis';",
          "export const name = 'fixture-apply-hang';",
          "class HangSvc extends Service { constructor(ctx) { super(ctx, 'hangSvc'); } }",
          'export function apply(ctx) {',
          '  new HangSvc(ctx);',
          '  return new Promise(() => {});',
          '}',
          '',
        ].join('\n'),
      );
      const { PluginManager } = require('../src/main/ds-compat/plugin-manager.js');
      const pm = new PluginManager(dataDir, { applyTimeoutMs: 800 }).init();
      try {
        const installed = await pm.install({ type: 'local', ref: srcDir });
        const t0 = Date.now();
        const en = await pm.setEnabled(installed.id, true);
        const elapsed = Date.now() - t0;
        assert.ok(
          en.plugin.compatIssues.some((i) => i.includes('挂起超时')),
          '应记录 apply 挂起超时',
        );
        assert.ok(elapsed < 3000, `超时卸载应及时返回（实际 ${elapsed}ms）`);
        assert.strictEqual(pm.host.ctx.get('hangSvc'), undefined, '挂起插件注册的服务应被强制清理');
        assert.ok(pm.host.ctx.agents, '强制清理不得误伤宿主服务（agents 应仍在）');
        const en2 = await pm.setEnabled(installed.id, true);
        assert.strictEqual(en2.ok, true, '超时卸载后应可再次加载');
        assert.ok(
          !en2.plugin.compatIssues.some((i) => i.includes('has been registered')),
          '重载不得出现服务重复注册',
        );
        assert.ok(
          en2.plugin.compatIssues.some((i) => i.includes('挂起超时')),
          '重载应继续记录挂起超时（如实状态）',
        );
      } finally {
        try {
          await pm.dispose();
        } catch {
          /* ignore */
        }
        try {
          fsLocal.rmSync(dataDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    },
    10000,
  );

  test('DS 服务翻译层 IPC 接线（preload / main / renderer / 授权模态框）', () => {
    const preloadContent = readPreloadSource();
    const mainContent = readMainSource();
    const htmlContent = fsLocal.readFileSync(
      pathLocal.join(__dirname, '../src/renderer/pages/index.html'),
      'utf-8',
    );
    const appContent = readRendererSource();
    const agentContent = fsLocal.readFileSync(
      pathLocal.join(__dirname, '../src/renderer/js/agent.js'),
      'utf-8',
    );
    for (const api of [
      'dsAgentSync',
      'dsApprovalRespond',
      'onDsAgentMessage',
      'onDsAgentCreateRequest',
      'onDsAgentResumeRequest',
      'onDsApprovalRequest',
    ]) {
      assert.ok(preloadContent.includes(api), `preload 应暴露 ${api}`);
    }
    assert.ok(mainContent.includes("ipcMain.handle('ds:agentsSync'"), 'main 应注册 ds:agentsSync');
    assert.ok(
      mainContent.includes("ipcMain.handle('ds:approvalRespond'"),
      'main 应注册 ds:approvalRespond',
    );
    assert.ok(mainContent.includes('dsTransportRequest'), 'main 应有 approval 请求传输');
    assert.ok(
      mainContent.includes("ipcMain.on('ds:agentCreateResult'") &&
        mainContent.includes("ipcMain.on('ds:agentResumeResult'"),
      'main 应接收 agent create/resume 回执',
    );
    assert.ok(htmlContent.includes('id="ds-approval-modal"'), '应有 DS 授权模态框');
    assert.ok(appContent.includes('pushDsAgentSync'), 'renderer 应同步会话元数据');
    assert.ok(appContent.includes('showDsApprovalModal'), 'renderer 应处理授权请求');
    assert.ok(appContent.includes('onDsAgentCreateRequest'), 'renderer 应处理 agents.create 请求');
    assert.ok(appContent.includes('onDsAgentMessage'), 'renderer 应处理 agent 消息');
    assert.ok(agentContent.includes('this.sessionKey || null'), '插件工具调用应携带 sessionKey');
  });
}

// ---- Environment Detection ----
console.log('\nEnvironment Detection:');

test('main.js 注册 env:detect 并检测 Python/Node/npm/Bun/Git', () => {
  const mainContent = readMainSource();
  assert.ok(mainContent.includes("ipcMain.handle('env:detect'"), '应注册 env:detect IPC');
  assert.ok(
    mainContent.includes("['py', 'python', 'python3']"),
    'Python 检测应覆盖 Windows py 启动器',
  );
  for (const name of ['node', 'npm', 'bun', 'git']) {
    assert.ok(mainContent.includes(`${name}: detectEnvTool(`), `应检测 ${name}`);
  }
  assert.ok(mainContent.includes('normalizeEnvVersion'), '应有版本号归一化');
});

test('preload 暴露 detectEnvironment API', () => {
  const preloadContent = readPreloadSource();
  assert.ok(preloadContent.includes('detectEnvironment'), 'preload 应暴露 detectEnvironment');
  assert.ok(preloadContent.includes("invoke('env:detect')"), '应调用 env:detect');
});

test('index.html 含环境检测设置页（tab + 面板 + 刷新按钮）', () => {
  const htmlContent = fs.readFileSync(
    require('path').join(__dirname, '../src/renderer/pages/index.html'),
    'utf-8',
  );
  assert.ok(htmlContent.includes('data-tab="environment"'), '应有环境检测 tab');
  assert.ok(htmlContent.includes('id="env-detect-list"'), '应有检测结果列表容器');
  assert.ok(htmlContent.includes('id="btn-env-refresh"'), '应有重新检测按钮');
});

test('app.js 环境检测交互（渲染 / 一键安装 / 新会话发送）', () => {
  const appContent = readRendererSource();
  assert.ok(appContent.includes('askAgentToInstall'), '应有让 Agent 安装逻辑');
  assert.ok(appContent.includes('askAgentInstallMissing'), '应有一键安装全部缺失项');
  assert.ok(appContent.includes('openChatSessionAndSend'), '应创建新 Chat 会话并发送');
  assert.ok(appContent.includes('env-install-btn'), '应有逐项安装按钮');
  assert.ok(appContent.includes('detectEnvironment'), '应调用检测 API');
  assert.ok(appContent.includes('RUNTIME_CHOICES'), '运行时应有 node/bun 两个可选安装方案');
  const zh = JSON.parse(
    fs.readFileSync(require('path').join(__dirname, '../src/shared/locales/zh-CN.json'), 'utf-8'),
  );
  assert.ok(
    zh['panel.environment.installPrompt'].includes('二选一即可') &&
      zh['panel.environment.jsRuntimeDetail'].includes('二选一即可'),
    '安装提示应明确 Node 与 Bun 任选其一',
  );
});

test('i18n 环境检测标签翻译（zh/en/de）', () => {
  const pathMod = require('path');
  const html = fs.readFileSync(
    pathMod.join(__dirname, '../src/renderer/pages/index.html'),
    'utf-8',
  );
  const zh = JSON.parse(
    fs.readFileSync(pathMod.join(__dirname, '../src/shared/locales/zh-CN.json'), 'utf-8'),
  );
  const en = JSON.parse(
    fs.readFileSync(pathMod.join(__dirname, '../src/shared/locales/en.json'), 'utf-8'),
  );
  const de = JSON.parse(
    fs.readFileSync(pathMod.join(__dirname, '../src/shared/locales/de.json'), 'utf-8'),
  );
  const envM = html.match(/data-tab="environment"[^>]*>[\s\S]{0,180}?data-i18n="([\w.-]+)"/);
  assert.ok(
    envM && zh[envM[1]] && en[envM[1]] && de[envM[1]],
    'index.html 应绑定 environment tab 且三语完整',
  );
  assert.ok(zh['ui.settings.tabs.environment'], 'zh-CN.json 应有 environment 翻译');
  assert.ok(en['ui.settings.tabs.environment'], 'en.json 应有 environment 翻译');
  assert.ok(de['ui.settings.tabs.environment'], 'de.json 应有 environment 翻译');
});

// ---- Global Fonts ----
console.log('\nGlobal Fonts:');

test('index.html 含字体设置页（tab + zh/en/de 三选器）', () => {
  const htmlContent = fs.readFileSync(
    require('path').join(__dirname, '../src/renderer/pages/index.html'),
    'utf-8',
  );
  assert.ok(htmlContent.includes('data-tab="fonts"'), '应有字体 tab');
  for (const lang of ['zh', 'en', 'de']) {
    assert.ok(htmlContent.includes(`id="setting-font-${lang}"`), `应有 ${lang} 字体选择器`);
  }
});

test('全局字体栈：内置自由字体 + 默认外观不变', () => {
  const mainCss = fs.readFileSync(
    require('path').join(__dirname, '../src/renderer/css/main.css'),
    'utf-8',
  );
  const initJs = readAppParts('01-boot');
  for (const family of [
    'Noto Sans SC',
    'LXGW WenKai',
    'Noto Serif SC',
    'Inter',
    'Source Sans 3',
    'Noto Sans',
  ]) {
    assert.ok(mainCss.includes(`font-family: '${family}'`), `应有 ${family} @font-face`);
  }
  assert.ok(mainCss.includes('font-family: var(--font-stack)'), 'body 应使用字体栈变量');
  assert.ok(
    mainCss.includes('-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC"'),
    '默认栈应等于现有外观',
  );
  assert.ok(initJs.includes('function applyFontSettings'), '应有 applyFontSettings');
  assert.ok(initJs.includes('applyFontSettings(s)'), '启动时应应用已保存字体');
  assert.ok(initJs.includes("['en', 'de', 'zh']"), '字体栈应按 en→de→zh 组装');
  assert.ok(initJs.includes('FONT_OPTIONS'), '应有内置字体选项表');
});

test('全局字体应覆盖表单控件（按钮/输入框/搜索框等默认不继承）', () => {
  const mainCss = fs.readFileSync(
    require('path').join(__dirname, '../src/renderer/css/main.css'),
    'utf-8',
  );
  const voiceCss = fs.readFileSync(
    require('path').join(__dirname, '../src/renderer/css/voice-bar.css'),
    'utf-8',
  );
  assert.ok(
    /button,\s*input,\s*select,\s*textarea,\s*optgroup,\s*summary\s*\{[\s\S]*?font-family:\s*inherit/m.test(
      mainCss,
    ),
    '表单控件应显式继承全局字体',
  );
  assert.ok(
    mainCss.includes('button,') && mainCss.includes('letter-spacing: inherit'),
    '按钮应继承字距',
  );
  assert.ok(voiceCss.includes('var(--font-stack'), '语音条应使用全局字体栈');
  // 代码/终端等刻意使用等宽字体的规则应保留
  assert.ok(mainCss.includes("'Consolas', 'Courier New', monospace"), '等宽代码字体应保留');
});

test('资源下载脚本同步内置字体（OFL 自由字体）', () => {
  const script = fs.readFileSync(
    require('path').join(__dirname, '../scripts/download-voice-models.js'),
    'utf-8',
  );
  for (const family of [
    'Noto Sans SC',
    'Noto Serif SC',
    'LXGW WenKai',
    'Inter',
    'Source Sans 3',
    'Noto Sans',
  ]) {
    assert.ok(script.includes(family), `下载脚本应包含 ${family}`);
  }
  assert.ok(script.includes('assets/ui-fonts'), '字体应下载到 assets/ui-fonts');
  assert.ok(script.includes('SIL OFL 1.1'), '应标注 OFL 许可');
  assert.ok(script.includes('writeFontLicenses'), '应生成许可说明');
  const pkg = JSON.parse(
    fs.readFileSync(require('path').join(__dirname, '../package.json'), 'utf8'),
  );
  assert.ok(
    pkg.build.asarUnpack.includes('**/*') || pkg.build.asarUnpack.includes('assets/ui-fonts/**/*'),
    '字体应加入 asarUnpack',
  );
});

test('字体设置 i18n（zh/en/de）与 app.js 集成', () => {
  const pathMod = require('path');
  const html = fs.readFileSync(
    pathMod.join(__dirname, '../src/renderer/pages/index.html'),
    'utf-8',
  );
  const zh = JSON.parse(
    fs.readFileSync(pathMod.join(__dirname, '../src/shared/locales/zh-CN.json'), 'utf-8'),
  );
  const en = JSON.parse(
    fs.readFileSync(pathMod.join(__dirname, '../src/shared/locales/en.json'), 'utf-8'),
  );
  const de = JSON.parse(
    fs.readFileSync(pathMod.join(__dirname, '../src/shared/locales/de.json'), 'utf-8'),
  );
  const appContent = readRendererSource();
  const fontM = html.match(/data-tab="fonts"[^>]*>[\s\S]{0,180}?data-i18n="([\w.-]+)"/);
  assert.ok(
    fontM && zh[fontM[1]] && en[fontM[1]] && de[fontM[1]],
    'index.html 应绑定 fonts tab 且三语完整',
  );
  assert.ok(
    zh['ui.settings.tabs.fonts'] && zh['ui.settings.fonts.zhLabel'],
    'zh-CN.json 应有字体翻译',
  );
  assert.ok(
    en['ui.settings.tabs.fonts'] && en['ui.settings.fonts.zhLabel'],
    'en.json 应有字体翻译',
  );
  assert.ok(
    de['ui.settings.tabs.fonts'] && de['ui.settings.fonts.zhLabel'],
    'de.json 应有字体翻译',
  );
  assert.ok(appContent.includes('applyFontSettings'), 'app.js 应含字体应用逻辑');
  assert.ok(appContent.includes('populateFontSelects'), 'app.js 应含字体下拉填充');
});

// ---- Automation ----
console.log('\nAutomation:');

// ---- MCP 客户端规范符合性测试（stdio NDJSON / 兼容帧 / 生命周期 / Streamable HTTP）----
async function runMcpSpecTests() {
  console.log('\nMCP 客户端规范符合性:');

  // 测试用 harness：拦截 child_process.spawn，捕获客户端写出的原始字节，
  // 并允许测试向 stdout 回灌（模拟服务器响应/通知/请求）
  function createMcpHarness(opts = {}) {
    const cp = require('child_process');
    const origSpawn = cp.spawn;
    const state = { written: [], spawnCalls: [], stdinEnded: false, lastSignal: null };
    cp.spawn = (cmd, args, o) => {
      state.spawnCalls.push({ cmd, args, opts: o });
      const proc = {
        killed: false,
        exitCode: null,
        stdin: {
          write(s) {
            state.written.push(String(s));
            return true;
          },
          on() {},
          end() {
            state.stdinEnded = true;
          },
        },
        stdout: {
          on(ev, fn) {
            if (ev === 'data') state.feedStdout = fn;
          },
        },
        stderr: { on() {} },
        on(ev, fn) {
          if (ev === 'close') state.closeCb = fn;
        },
        once(ev, fn) {
          if (ev === 'close') state.onceCloseCb = fn;
        },
        kill(sig) {
          this.killed = true;
          this.lastSignal = sig || 'SIGTERM';
          state.lastSignal = this.lastSignal;
          if (state.closeCb) state.closeCb(0);
          else if (state.onceCloseCb) {
            const f = state.onceCloseCb;
            state.onceCloseCb = null;
            f(0);
          }
        },
      };
      state.proc = proc;
      return proc;
    };
    const store = { mcp: { servers: [] } };
    const changedEvents = [];
    const handlers = new Map();
    const registerMcpIpc = require('../src/main/mcp-service.js');
    registerMcpIpc({
      ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) },
      getSettings: () => store,
      persist: () => {},
      appVersion: 'test',
      notifyRenderer: (p) => changedEvents.push(p),
      defaultTimeoutMs: opts.timeoutMs,
      shutdownTermGraceMs: opts.shutdownGraceMs || 3000,
      shutdownKillGraceMs: opts.shutdownGraceMs || 2000,
    });
    const call = (ch, ...args) => handlers.get(ch)(null, ...args);
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    return {
      store,
      changedEvents,
      state,
      call,
      sleep,
      feed(text) {
        if (state.feedStdout) state.feedStdout(Buffer.from(text, 'utf8'));
      },
      async addAndConnect(config) {
        await call('mcp:addServer', config);
        return await call('mcp:connect', config.name);
      },
      restore() {
        cp.spawn = origSpawn;
      },
    };
  }

  const ndjson = (obj) => JSON.stringify(obj) + '\n';

  await testAsync('stdio 出站帧：NDJSON 单行 JSON + \\n（非 LSP Content-Length 帧）', async () => {
    const h = createMcpHarness();
    try {
      await h.addAndConnect({ name: 't1', command: 'fake' });
      await h.sleep(80);
      assert.ok(h.state.written.length >= 1, '应已写出 initialize');
      const first = h.state.written[0];
      assert.ok(!first.startsWith('Content-Length:'), '不得使用 Content-Length 帧');
      assert.ok(first.endsWith('\n'), '必须以换行结尾');
      assert.ok(first.trim().startsWith('{'), '必须是单行 JSON');
      const parsed = JSON.parse(first);
      assert.strictEqual(parsed.method, 'initialize');
      assert.strictEqual(parsed.params.protocolVersion, '2025-06-18', '应协商最新支持版本');
    } finally {
      h.restore();
    }
  });

  await testAsync(
    'stdio 入站：规范 NDJSON 响应可解析，initialize→tools/list 全链路成功',
    async () => {
      const h = createMcpHarness();
      try {
        const p = h.addAndConnect({ name: 't2', command: 'fake' });
        await h.sleep(60);
        h.feed(
          ndjson({
            jsonrpc: '2.0',
            id: 1,
            result: {
              protocolVersion: '2025-06-18',
              capabilities: { tools: {} },
              serverInfo: { name: 's', version: '1' },
            },
          }),
        );
        await h.sleep(40);
        h.feed(
          ndjson({
            jsonrpc: '2.0',
            id: 2,
            result: {
              tools: [
                { name: 'echo', description: 'd', inputSchema: { type: 'object', properties: {} } },
              ],
            },
          }),
        );
        const r = await Promise.race([
          p,
          h.sleep(2000).then(() => ({ ok: false, error: 'timeout' })),
        ]);
        assert.strictEqual(r.ok, true, 'connect 应成功: ' + (r.error || ''));
        assert.deepStrictEqual(
          r.tools.map((t) => t.name),
          ['echo'],
        );
      } finally {
        h.restore();
      }
    },
  );

  await testAsync('stdio 入站兼容：旧式 Content-Length 帧仍可解析', async () => {
    const h = createMcpHarness();
    try {
      const p = h.addAndConnect({ name: 't3', command: 'fake' });
      await h.sleep(60);
      const body = JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          serverInfo: { name: 'legacy', version: '1' },
        },
      });
      h.feed(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
      await h.sleep(40);
      const body2 = JSON.stringify({ jsonrpc: '2.0', id: 2, result: { tools: [] } });
      h.feed(`Content-Length: ${Buffer.byteLength(body2)}\r\n\r\n${body2}`);
      const r = await Promise.race([
        p,
        h.sleep(2000).then(() => ({ ok: false, error: 'timeout' })),
      ]);
      assert.strictEqual(r.ok, true, 'LSP 帧兼容解析应生效: ' + (r.error || ''));
      assert.strictEqual(r.protocolVersion, '2024-11-05', '应记录服务器协商的版本');
    } finally {
      h.restore();
    }
  });

  await testAsync('生命周期：服务器 ping 请求必须回应（同 id result {}）', async () => {
    const h = createMcpHarness();
    try {
      const p = h.addAndConnect({ name: 't4', command: 'fake' });
      await h.sleep(60);
      h.feed(
        ndjson({
          jsonrpc: '2.0',
          id: 1,
          result: {
            protocolVersion: '2025-06-18',
            capabilities: {},
            serverInfo: { name: 's', version: '1' },
          },
        }),
      );
      await h.sleep(40);
      h.feed(ndjson({ jsonrpc: '2.0', id: 2, result: { tools: [] } }));
      await p;
      h.state.written.length = 0;
      h.feed(ndjson({ jsonrpc: '2.0', id: 100, method: 'ping' }));
      await h.sleep(120);
      assert.ok(h.state.written.length > 0, '必须回写 ping 响应');
      const resp = JSON.parse(h.state.written[0]);
      assert.strictEqual(resp.id, 100);
      assert.deepStrictEqual(resp.result, {});
    } finally {
      h.restore();
    }
  });

  await testAsync('生命周期：未实现的服务器请求回 -32601 Method not supported', async () => {
    const h = createMcpHarness();
    try {
      const p = h.addAndConnect({ name: 't5', command: 'fake' });
      await h.sleep(60);
      h.feed(
        ndjson({
          jsonrpc: '2.0',
          id: 1,
          result: {
            protocolVersion: '2025-06-18',
            capabilities: {},
            serverInfo: { name: 's', version: '1' },
          },
        }),
      );
      await h.sleep(40);
      h.feed(ndjson({ jsonrpc: '2.0', id: 2, result: { tools: [] } }));
      await p;
      h.state.written.length = 0;
      h.feed(ndjson({ jsonrpc: '2.0', id: 101, method: 'sampling/createMessage', params: {} }));
      await h.sleep(120);
      assert.ok(h.state.written.length > 0, '应回错误响应而非静默丢弃');
      const resp = JSON.parse(h.state.written[0]);
      assert.strictEqual(resp.id, 101);
      assert.strictEqual(resp.error.code, -32601);
    } finally {
      h.restore();
    }
  });

  await testAsync('tools/list 分页：nextCursor 循环拉全所有页', async () => {
    const h = createMcpHarness();
    try {
      let phase = 0;
      const p = h.addAndConnect({ name: 't6', command: 'fake' });
      await h.sleep(60);
      h.feed(
        ndjson({
          jsonrpc: '2.0',
          id: 1,
          result: {
            protocolVersion: '2025-06-18',
            capabilities: {},
            serverInfo: { name: 's', version: '1' },
          },
        }),
      );
      await h.sleep(30);
      // 第 1 页：带 nextCursor；第 2 页：无 cursor
      h.feed(
        ndjson({
          jsonrpc: '2.0',
          id: 2,
          result: {
            tools: [
              { name: 'a', description: '', inputSchema: { type: 'object', properties: {} } },
            ],
            nextCursor: 'page2',
          },
        }),
      );
      const watcher = setInterval(() => {
        for (const w of h.state.written) {
          try {
            const m = JSON.parse(w);
            if (
              m.method === 'tools/list' &&
              m.params &&
              m.params.cursor === 'page2' &&
              phase === 0
            ) {
              phase = 1;
              h.feed(
                ndjson({
                  jsonrpc: '2.0',
                  id: m.id,
                  result: {
                    tools: [
                      {
                        name: 'b',
                        description: '',
                        inputSchema: { type: 'object', properties: {} },
                      },
                    ],
                  },
                }),
              );
            }
          } catch {
            /* ignore */
          }
        }
      }, 20);
      const r = await Promise.race([
        p,
        h.sleep(2500).then(() => ({ ok: false, error: 'timeout' })),
      ]);
      clearInterval(watcher);
      assert.strictEqual(r.ok, true, r.error || '');
      assert.deepStrictEqual(r.tools.map((t) => t.name).sort(), ['a', 'b'], '两页工具都应取到');
    } finally {
      h.restore();
    }
  });

  await testAsync(
    'tools/call 结果规范化：text 提取 / isError 透传 / image → _multimodal',
    async () => {
      const h = createMcpHarness();
      try {
        const p = h.addAndConnect({ name: 't7', command: 'fake' });
        await h.sleep(60);
        h.feed(
          ndjson({
            jsonrpc: '2.0',
            id: 1,
            result: {
              protocolVersion: '2025-06-18',
              capabilities: {},
              serverInfo: { name: 's', version: '1' },
            },
          }),
        );
        await h.sleep(40);
        h.feed(
          ndjson({
            jsonrpc: '2.0',
            id: 2,
            result: {
              tools: [
                { name: 'tool', description: '', inputSchema: { type: 'object', properties: {} } },
              ],
            },
          }),
        );
        await p;
        // 正常文本
        let pending = [...h.store.mcp.servers];
        void pending;
        let callP = h.call('mcp:callTool', 't7', 'tool', {});
        await h.sleep(30);
        h.feed(
          ndjson({
            jsonrpc: '2.0',
            id: 3,
            result: { content: [{ type: 'text', text: 'hello world' }], isError: false },
          }),
        );
        let r = await callP;
        assert.strictEqual(r.ok, true);
        assert.strictEqual(r.text, 'hello world', '应提取 text 内容而非整包 JSON');
        // isError 业务错误
        callP = h.call('mcp:callTool', 't7', 'tool', {});
        await h.sleep(30);
        h.feed(
          ndjson({
            jsonrpc: '2.0',
            id: 4,
            result: { content: [{ type: 'text', text: 'boom: file not found' }], isError: true },
          }),
        );
        r = await callP;
        assert.strictEqual(r.ok, false, 'isError:true 必须按失败处理');
        assert.ok(r.error.includes('boom'), '错误文本应透传');
        // 图片内容 → _multimodal data URL
        callP = h.call('mcp:callTool', 't7', 'tool', {});
        await h.sleep(30);
        h.feed(
          ndjson({
            jsonrpc: '2.0',
            id: 5,
            result: {
              content: [
                { type: 'image', data: 'QUJD', mimeType: 'image/png' },
                { type: 'text', text: 'see image' },
              ],
            },
          }),
        );
        r = await callP;
        assert.strictEqual(r.ok, true);
        assert.strictEqual(r._multimodal, true);
        assert.strictEqual(r.imageUrl, 'data:image/png;base64,QUJD');
        assert.strictEqual(r.text, 'see image');
      } finally {
        h.restore();
      }
    },
  );

  await testAsync('进程退出：pending 请求立即 reject（不挂满超时）', async () => {
    const h = createMcpHarness({ timeoutMs: 30000 });
    try {
      const p = h.addAndConnect({ name: 't8', command: 'fake' });
      await h.sleep(60);
      h.feed(
        ndjson({
          jsonrpc: '2.0',
          id: 1,
          result: {
            protocolVersion: '2025-06-18',
            capabilities: {},
            serverInfo: { name: 's', version: '1' },
          },
        }),
      );
      await h.sleep(40);
      h.feed(
        ndjson({
          jsonrpc: '2.0',
          id: 2,
          result: {
            tools: [
              { name: 'slow', description: '', inputSchema: { type: 'object', properties: {} } },
            ],
          },
        }),
      );
      await p;
      const callP = h.call('mcp:callTool', 't8', 'slow', {});
      await h.sleep(30);
      const t0 = Date.now();
      h.state.closeCb(1); // 模拟进程崩溃
      const r = await callP;
      const elapsed = Date.now() - t0;
      assert.strictEqual(r.ok, false);
      assert.ok(elapsed < 2000, `应在进程退出后立即拒绝（实际 ${elapsed}ms）`);
    } finally {
      h.restore();
    }
  });

  await testAsync('超时取消：请求超时发送 notifications/cancelled 并 reject', async () => {
    const h = createMcpHarness({ timeoutMs: 400 });
    try {
      const p = h.addAndConnect({ name: 't9', command: 'fake' });
      await h.sleep(60);
      h.feed(
        ndjson({
          jsonrpc: '2.0',
          id: 1,
          result: {
            protocolVersion: '2025-06-18',
            capabilities: {},
            serverInfo: { name: 's', version: '1' },
          },
        }),
      );
      await h.sleep(40);
      h.feed(
        ndjson({
          jsonrpc: '2.0',
          id: 2,
          result: {
            tools: [
              { name: 'slow', description: '', inputSchema: { type: 'object', properties: {} } },
            ],
          },
        }),
      );
      await p;
      h.state.written.length = 0;
      const callP = h.call('mcp:callTool', 't9', 'slow', {});
      const t0 = Date.now();
      const r = await callP;
      const elapsed = Date.now() - t0;
      assert.strictEqual(r.ok, false);
      assert.ok(elapsed < 3000, '应在注入的超时上限附近失败');
      const cancelled = h.state.written
        .map((w) => {
          try {
            return JSON.parse(w);
          } catch {
            return null;
          }
        })
        .find((m) => m && m.method === 'notifications/cancelled');
      assert.ok(cancelled, '超时后应发送 notifications/cancelled');
      assert.strictEqual(
        cancelled.params.reasonId !== undefined || cancelled.params.requestId !== undefined,
        true,
      );
    } finally {
      h.restore();
    }
  });

  await testAsync('notifications/tools/list_changed：自动重拉工具并广播变更', async () => {
    const h = createMcpHarness();
    try {
      const p = h.addAndConnect({ name: 't10', command: 'fake' });
      await h.sleep(60);
      h.feed(
        ndjson({
          jsonrpc: '2.0',
          id: 1,
          result: {
            protocolVersion: '2025-06-18',
            capabilities: { tools: { listChanged: true } },
            serverInfo: { name: 's', version: '1' },
          },
        }),
      );
      await h.sleep(40);
      h.feed(
        ndjson({
          jsonrpc: '2.0',
          id: 2,
          result: {
            tools: [
              { name: 'old', description: '', inputSchema: { type: 'object', properties: {} } },
            ],
          },
        }),
      );
      await p;
      const before = await h.call('mcp:listTools', null);
      assert.deepStrictEqual(
        before.tools.map((t) => t.name),
        ['old'],
      );
      h.state.written.length = 0;
      // 服务器通知工具列表变化，随后应自动重发 tools/list
      h.feed(ndjson({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' }));
      await h.sleep(150);
      const listReq = h.state.written
        .map((w) => {
          try {
            return JSON.parse(w);
          } catch {
            return null;
          }
        })
        .find((m) => m && m.method === 'tools/list');
      assert.ok(listReq, '收到 list_changed 后应重拉 tools/list');
      h.feed(
        ndjson({
          jsonrpc: '2.0',
          id: listReq.id,
          result: {
            tools: [
              { name: 'new', description: '', inputSchema: { type: 'object', properties: {} } },
            ],
          },
        }),
      );
      await h.sleep(150);
      const after = await h.call('mcp:listTools', null);
      assert.deepStrictEqual(
        after.tools.map((t) => t.name),
        ['new'],
        '工具列表应刷新',
      );
      assert.ok(h.changedEvents.length > 0, '应向渲染器广播变更');
    } finally {
      h.restore();
    }
  });

  await testAsync('服务器名净化：特殊字符名生成安全组合键且路由正确', async () => {
    const h = createMcpHarness();
    try {
      const p = h.addAndConnect({ name: '我的.服务器 v1.2', command: 'fake' });
      await h.sleep(60);
      h.feed(
        ndjson({
          jsonrpc: '2.0',
          id: 1,
          result: {
            protocolVersion: '2025-06-18',
            capabilities: {},
            serverInfo: { name: 's', version: '1' },
          },
        }),
      );
      await h.sleep(40);
      h.feed(
        ndjson({
          jsonrpc: '2.0',
          id: 2,
          result: {
            tools: [
              { name: 'do__it', description: '', inputSchema: { type: 'object', properties: {} } },
            ],
          },
        }),
      );
      const r = await p;
      assert.strictEqual(r.ok, true);
      const listed = await h.call('mcp:listTools', null);
      assert.strictEqual(listed.tools.length, 1);
      assert.match(listed.tools[0].serverName, /^[A-Za-z0-9_-]+$/, 'serverName 应净化为安全段');
      const composite = `mcp__${listed.tools[0].serverName}__do__it`;
      const callP = h.call('mcp:callTool', listed.tools[0].serverName, 'do__it', {});
      await h.sleep(30);
      h.feed(
        ndjson({ jsonrpc: '2.0', id: 3, result: { content: [{ type: 'text', text: 'ok' }] } }),
      );
      const cr = await callP;
      assert.strictEqual(cr.ok, true, '经净化 key 路由应命中会话');
      void composite;
    } finally {
      h.restore();
    }
  });

  await testAsync('Streamable HTTP 传输：initialize 协商/协议头/会话头/tools 全链路', async () => {
    const http = require('http');
    const seen = { headers: [], methods: [] };
    let deleted = false;
    const srv = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => {
        body += c;
      });
      req.on('end', () => {
        seen.methods.push(req.method);
        seen.headers.push(req.headers);
        let msg = null;
        try {
          msg = JSON.parse(body);
        } catch {
          /* ignore */
        }
        const reply = (obj) => {
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Mcp-Session-Id': 'sess-abc123',
          });
          res.end(JSON.stringify(obj));
        };
        if (req.method === 'DELETE') {
          deleted = true;
          res.writeHead(204);
          res.end();
          return;
        }
        if (!msg) {
          res.writeHead(400);
          res.end();
          return;
        }
        if (msg.method === 'initialize') {
          reply({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              protocolVersion: '2025-06-18',
              capabilities: { tools: {} },
              serverInfo: { name: 'http-srv', version: '1' },
            },
          });
        } else if (msg.method === 'tools/list') {
          reply({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              tools: [
                {
                  name: 'htool',
                  description: 'h',
                  inputSchema: { type: 'object', properties: {} },
                },
              ],
            },
          });
        } else if (msg.method === 'tools/call') {
          reply({
            jsonrpc: '2.0',
            id: msg.id,
            result: { content: [{ type: 'text', text: 'hello-http' }], isError: false },
          });
        } else {
          res.writeHead(202);
          res.end();
        }
      });
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const port = srv.address().port;
    const h = createMcpHarness();
    try {
      const r = await h.addAndConnect({
        type: 'http',
        name: 'httpt',
        url: `http://127.0.0.1:${port}/mcp`,
      });
      assert.strictEqual(r.ok, true, 'HTTP connect 应成功: ' + (r.error || ''));
      assert.deepStrictEqual(
        r.tools.map((t) => t.name),
        ['htool'],
      );
      assert.strictEqual(r.protocolVersion, '2025-06-18');
      const callR = await h.call('mcp:callTool', 'httpt', 'htool', {});
      assert.strictEqual(callR.ok, true);
      assert.strictEqual(callR.text, 'hello-http');
      // 规范：后续请求必须携带 MCP-Protocol-Version 与 Mcp-Session-Id 头
      const postHeaders = seen.headers.filter((_, i) => seen.methods[i] === 'POST');
      assert.ok(postHeaders.length >= 3, '应有 initialize/initialized/tools 等多次 POST');
      const later = postHeaders.slice(1);
      for (const hd of later) {
        assert.strictEqual(
          hd['mcp-protocol-version'],
          '2025-06-18',
          '后续请求应带 MCP-Protocol-Version 头',
        );
        assert.strictEqual(hd['mcp-session-id'], 'sess-abc123', '后续请求应带回 Mcp-Session-Id');
      }
      await h.call('mcp:disconnect', 'httpt');
      assert.strictEqual(deleted, true, '断开时应 DELETE 终止会话');
    } finally {
      h.restore();
      srv.close();
    }
  });

  await testAsync('stdio 关闭序列：stdin.end → 等待 → SIGTERM；顽固进程最终 SIGKILL', async () => {
    // 场景 A：进程收到 SIGTERM 正常退出 —— 不应升级到 SIGKILL
    {
      const h = createMcpHarness({ shutdownGraceMs: 120 });
      try {
        const p = h.addAndConnect({ name: 't11a', command: 'fake' });
        await h.sleep(60);
        h.feed(
          ndjson({
            jsonrpc: '2.0',
            id: 1,
            result: {
              protocolVersion: '2025-06-18',
              capabilities: {},
              serverInfo: { name: 's', version: '1' },
            },
          }),
        );
        await h.sleep(40);
        h.feed(ndjson({ jsonrpc: '2.0', id: 2, result: { tools: [] } }));
        await p;
        h.state.closeCb = null; // 进程不主动退出
        const discP = h.call('mcp:disconnect', 't11a');
        await h.sleep(80);
        assert.strictEqual(h.state.stdinEnded, true, '应先关闭 stdin');
        await h.sleep(200); // TERM_GRACE 120ms
        assert.strictEqual(h.state.lastSignal, 'SIGTERM', '等待期后应发 SIGTERM');
        await discP;
        assert.notStrictEqual(h.state.lastSignal, 'SIGKILL', 'SIGTERM 已退出则不应升级 SIGKILL');
      } finally {
        h.restore();
      }
    }
    // 场景 B：顽固进程忽略信号 —— 最终必须 SIGKILL
    {
      const h = createMcpHarness({ shutdownGraceMs: 120 });
      try {
        const p = h.addAndConnect({ name: 't11b', command: 'fake' });
        await h.sleep(60);
        h.feed(
          ndjson({
            jsonrpc: '2.0',
            id: 1,
            result: {
              protocolVersion: '2025-06-18',
              capabilities: {},
              serverInfo: { name: 's', version: '1' },
            },
          }),
        );
        await h.sleep(40);
        h.feed(ndjson({ jsonrpc: '2.0', id: 2, result: { tools: [] } }));
        await p;
        // 顽固进程：覆写 kill，仅记录信号、永不触发 close（模拟忽略 SIGTERM/SIGKILL 前的存活期）
        h.state.proc.kill = (sig) => {
          h.state.lastSignal = sig || 'SIGTERM';
        };
        const discP = h.call('mcp:disconnect', 't11b');
        await discP;
        assert.strictEqual(h.state.stdinEnded, true);
        assert.strictEqual(h.state.lastSignal, 'SIGKILL', '忽略信号的进程最终应被 SIGKILL');
      } finally {
        h.restore();
      }
    }
  });

  await testAsync('addServer 校验：http 类型必须有合法 URL / stdio 必须有 command', async () => {
    const h = createMcpHarness();
    try {
      const badHttp = await h.call('mcp:addServer', { type: 'http', name: 'h1', url: 'not-a-url' });
      assert.strictEqual(badHttp.ok, false);
      const badStdio = await h.call('mcp:addServer', { type: 'stdio', name: 's1' });
      assert.strictEqual(badStdio.ok, false);
      const okHttp = await h.call('mcp:addServer', {
        type: 'http',
        name: 'h2',
        url: 'https://example.com/mcp',
      });
      assert.strictEqual(okHttp.ok, true);
    } finally {
      h.restore();
    }
  });
}

// ---- Playwright 浏览器数据模式测试（纯 Node 可测部分：设置默认值/目录推导/复制与统计）----
async function runPlaywrightDataModeTests() {
  console.log('\nPlaywright 浏览器数据模式:');

  // browser-service 顶层 require('electron') 在纯 Node 下返回路径字符串，
  // 解构得到 undefined 但不报错 —— 注入 stub ipcMain 即可实例化
  function createPwHarness(userDataDir, pwSettings) {
    const handlers = new Map();
    const registerPlaywrightIpc = require('../src/main/browser-service.js');
    const exported = registerPlaywrightIpc({
      ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) },
      getSettings: () => ({ playwright: pwSettings || {} }),
      getMainWindow: () => null,
      getImagesDir: () => userDataDir,
      getUserDataPath: () => userDataDir,
    });
    return { handlers, exported };
  }

  await testAsync('dataMode 默认 isolated；非法值回退 isolated', async () => {
    const os = require('os');
    const path = require('path');
    const fs = require('fs');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-dm-'));
    const h = createPwHarness(tmp);
    const s1 = h.exported._getPwSettings();
    assert.strictEqual(s1.dataMode, 'isolated', '未配置时应为 isolated');
    h.restore && h.restore();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  await testAsync('持久化/副本目录位于 userData 下且命名正确', async () => {
    const os = require('os');
    const path = require('path');
    const fs = require('fs');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-dir-'));
    const h = createPwHarness(tmp);
    const pdir = h.exported._getPersistentProfileDir();
    const cdir = h.exported._getCloneProfileDir();
    assert.strictEqual(pdir, path.join(tmp, 'playwright-profile'));
    assert.strictEqual(cdir, path.join(tmp, 'playwright-profile-clone'));
    assert.ok(!pdir.includes('undefined'), '目录不得包含 undefined（getUserDataPath 注入失败）');
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  await testAsync('_defaultUserDataDir：按平台返回 Chrome/Edge 用户数据目录', async () => {
    const os = require('os');
    const path = require('path');
    const fs = require('fs');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-src-'));
    const h = createPwHarness(tmp);
    const chrome = h.exported._defaultUserDataDir('chrome');
    const edge = h.exported._defaultUserDataDir('edge');
    assert.ok(
      chrome && (chrome.includes('Chrome') || chrome.includes('chrome')),
      'chrome 目录应含 Chrome/chrome: ' + chrome,
    );
    assert.ok(
      edge && (edge.includes('Edge') || edge.includes('edge')),
      'edge 目录应含 Edge/edge: ' + edge,
    );
    assert.notStrictEqual(chrome, edge, '两者不得相同');
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  await testAsync(
    'dirStats + copyDirWithProgress：字节数一致、进度回调触发、嵌套目录完整',
    async () => {
      const os = require('os');
      const path = require('path');
      const fs = require('fs');
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-copy-'));
      try {
        const src = path.join(tmp, 'src');
        fs.mkdirSync(path.join(src, 'sub', 'deep'), { recursive: true });
        fs.writeFileSync(path.join(src, 'a.txt'), 'A'.repeat(1024));
        fs.writeFileSync(path.join(src, 'sub', 'b.bin'), 'B'.repeat(4096));
        fs.writeFileSync(path.join(src, 'sub', 'deep', 'c.dat'), 'C'.repeat(512));
        const dst = path.join(tmp, 'dst');
        let progressCalls = 0;
        const h = createPwHarness(tmp);
        const stat = await h.exported.dirStats(src);
        assert.strictEqual(stat.files, 3);
        assert.strictEqual(stat.bytes, 1024 + 4096 + 512);
        await h.exported.copyDirWithProgress(src, dst, () => progressCalls++);
        assert.ok(progressCalls > 0, '进度回调应被触发');
        // 完整性校验
        assert.strictEqual(fs.readFileSync(path.join(dst, 'a.txt'), 'utf8').length, 1024);
        assert.strictEqual(
          fs.readFileSync(path.join(dst, 'sub', 'deep', 'c.dat'), 'utf8').length,
          512,
        );
        const dstStat = await h.exported.dirStats(dst);
        assert.strictEqual(dstStat.files, 3);
        assert.strictEqual(dstStat.bytes, stat.bytes);
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    },
  );

  await testAsync('pw:getProfileSources：不存在的来源 exists=false 且不抛错', async () => {
    const os = require('os');
    const path = require('path');
    const fs = require('fs');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-src2-'));
    const h = createPwHarness(tmp);
    const r = await h.handlers.get('pw:getProfileSources')(null);
    assert.strictEqual(r.ok, true);
    assert.ok(Array.isArray(r.sources) && r.sources.length === 2, '应枚举 chrome+edge 两个来源');
    for (const s of r.sources) {
      assert.ok(typeof s.exists === 'boolean');
      if (!s.exists) assert.strictEqual(s.bytes, 0);
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  });
}

async function runAutomationTests() {
  await testAsync('自动化 DSL：图灵完备子集（递归/循环/插值/??/标准库）', async () => {
    const { runDsl } = require('../src/main/automation/dsl.js');
    const src = [
      'let total = 0;',
      'fn fib(n) { if (n < 2) { return n; } return fib(n-1) + fib(n-2); }',
      'for (let i = 1; i <= 8; i = i + 1) { total = total + fib(i); }',
      'let t = "求和=${total}, 上界=${str.upper(\'a\')}";',
      'return t + "|n=" + (args.n ?? 10) + "|" + json.stringify({ok: true});',
    ].join('\n');
    const out = await runDsl(src, { kind: 'http', params: { n: 42 }, time: Date.now() }, {});
    assert.ok(out.includes('求和=54'), '应正确执行递归与循环');
    assert.ok(out.includes('上界=A'), '应正确执行字符串插值与标准库');
    assert.ok(out.includes('|n=42|'), '?? 与 args 应生效');
    let guarded = false;
    try {
      await runDsl('while (true) {}', {}, {});
    } catch (e) {
      guarded = /最大执行步数/.test(e.message);
    }
    assert.ok(guarded, '死循环应被步数保护拦截');
  });

  await testAsync('AutomationManager：DSL 渲染 → 分发 + HTTP 信号服务器 + 鉴权', async () => {
    const fsLocal2 = require('fs');
    const pathLocal2 = require('path');
    const osLocal2 = require('os');
    const dataDir = fsLocal2.mkdtempSync(pathLocal2.join(osLocal2.tmpdir(), 'cibyp-auto-test-'));
    const dispatched = [];
    const transport = {
      send: (channel, payload) => {
        dispatched.push({ channel, payload });
      },
      request: async (channel, payload) => {
        dispatched.push({ channel, payload });
        return { sessionKey: 'chat:s1' };
      },
    };
    const { AutomationManager } = require('../src/main/automation/automation-manager.js');
    const mgr = new AutomationManager({
      dataDir,
      transport,
      getSettings: async () => ({
        automation: { enabled: true, serverPort: 0, serverToken: 'secret' },
      }),
    });
    try {
      const httpTask = mgr.upsert({
        name: '构建通知',
        enabled: true,
        trigger: { type: 'http', config: {} },
        dsl: 'return "构建 " + args.repo + " @ " + args.ref + " 事件=" + str.upper(args.event ?? "push");',
      });
      mgr.start();
      for (let i = 0; i < 100 && !mgr.serverInfo().running; i++) {
        await new Promise((r) => setTimeout(r, 20));
      }
      const info = mgr.serverInfo();
      assert.strictEqual(info.running, true, 'HTTP 任务启用后服务器应启动');
      const resp = await fetch(`http://127.0.0.1:${info.port}/trigger/${httpTask.id}`, {
        method: 'POST',
        headers: { Authorization: 'Bearer secret', 'Content-Type': 'application/json' },
        body: JSON.stringify({ repo: 'owner/app', ref: 'main' }),
      });
      assert.strictEqual(resp.status, 200);
      const body = await resp.json();
      assert.strictEqual(body.accepted, true);
      const dispatch = dispatched.find((m) => m.channel === 'automation:dispatch');
      assert.ok(dispatch, '应发生分发');
      assert.ok(
        dispatch.payload.prompt.includes('构建 owner/app @ main 事件=PUSH'),
        '提示词应经 DSL 渲染',
      );
      const unauth = await fetch(`http://127.0.0.1:${info.port}/trigger/${httpTask.id}`, {
        method: 'POST',
        body: '{}',
      });
      assert.strictEqual(unauth.status, 401, '无 token 应 401');
      const wrongToken = await fetch(`http://127.0.0.1:${info.port}/trigger/${httpTask.id}`, {
        method: 'POST',
        headers: { Authorization: 'Bearer wrong' },
        body: '{}',
      });
      assert.strictEqual(wrongToken.status, 401, '错误 token 应 401');
      const queryToken = await fetch(
        `http://127.0.0.1:${info.port}/trigger/${httpTask.id}?token=secret`,
        {
          method: 'POST',
          body: '{}',
        },
      );
      assert.strictEqual(queryToken.status, 401, '?token= 查询参数不再受支持，应 401');
      const cronTask = mgr.upsert({
        name: '定时',
        enabled: true,
        trigger: { type: 'schedule', config: { cron: '*/5 * * * *' } },
        delivery: { mode: 'continue' },
        dsl: 'return "tick-" + trigger.kind;',
      });
      const runRes = await mgr.run(cronTask.id, { kind: 'schedule', params: {} });
      assert.strictEqual(runRes.ok, true);
      const listed = mgr.list().find((t) => t.id === cronTask.id);
      assert.strictEqual(listed.runCount, 1);
      // 投递模式：默认 new；显式 continue 持久化并透传到 dispatch payload
      const dispatches = dispatched.filter((m) => m.channel === 'automation:dispatch');
      assert.strictEqual(dispatches[0].payload.delivery.mode, 'new', '未配置投递模式时默认 new');
      assert.strictEqual(
        dispatches[1].payload.delivery.mode,
        'continue',
        'continue 模式应透传到 dispatch',
      );
      assert.strictEqual(listed.delivery.mode, 'continue', 'continue 模式应持久化');
      // 非法值回退 new
      const badTask = mgr.upsert({
        name: '非法投递',
        enabled: false,
        trigger: { type: 'schedule', config: { cron: '*/5 * * * *' } },
        delivery: { mode: 'bogus' },
        dsl: 'return "x";',
      });
      assert.strictEqual(
        mgr.list().find((t) => t.id === badTask.id).delivery.mode,
        'new',
        '非法投递模式应回退 new',
      );
    } finally {
      mgr.stop();
      try {
        fsLocal2.rmSync(dataDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  });

  await testAsync(
    'AutomationManager：HTTP 信号服务器 fail-closed（默认禁用/缺 token 不启动，设置热应用）',
    async () => {
      const fsLocal3 = require('fs');
      const pathLocal3 = require('path');
      const osLocal3 = require('os');
      const dataDir = fsLocal3.mkdtempSync(pathLocal3.join(osLocal3.tmpdir(), 'cibyp-auto-fc-'));
      const settingsRef = {
        automation: { enabled: false, allowNoToken: false, serverPort: 0, tokens: [] },
      };
      const transport2 = {
        send: () => {},
        request: async () => ({ sessionKey: 'chat:s1' }),
      };
      const { AutomationManager: AM } = require('../src/main/automation/automation-manager.js');
      const mgr = new AM({
        dataDir,
        transport: transport2,
        getSettings: async () => settingsRef,
      });
      try {
        const httpTask = mgr.upsert({
          name: 'HTTP 触发',
          enabled: true,
          trigger: { type: 'http', config: {} },
          dsl: 'return "ok-" + args.v;',
        });
        mgr.start();
        await mgr.refreshServer();
        let info = mgr.serverInfo();
        assert.strictEqual(info.running, false, '默认禁用：服务器不应启动');
        assert.strictEqual(info.state, 'disabled', '未启用状态应为 disabled');

        settingsRef.automation.enabled = true;
        await mgr.refreshServer();
        info = mgr.serverInfo();
        assert.strictEqual(info.running, false, '启用但无 token：服务器不应启动');
        assert.strictEqual(info.state, 'missing-token', '状态应为 missing-token');

        settingsRef.automation.tokens = [
          {
            id: 't1',
            name: '默认',
            value: 'new-secret',
            scope: 'all',
            allowParams: true,
            expiresAt: 0,
          },
        ];
        await mgr.refreshServer();
        info = mgr.serverInfo();
        assert.strictEqual(info.running, true, '启用且配置 token 后应启动');
        const ok = await fetch(`http://127.0.0.1:${info.port}/trigger/${httpTask.id}`, {
          method: 'POST',
          headers: { Authorization: 'Bearer new-secret' },
          body: '{}',
        });
        assert.strictEqual(ok.status, 200, '新 token 应可触发');

        settingsRef.automation.enabled = false;
        await mgr.refreshServer();
        info = mgr.serverInfo();
        assert.strictEqual(info.running, false, '关闭开关后服务器应停止');
        assert.strictEqual(info.state, 'disabled');
      } finally {
        mgr.stop();
        try {
          fsLocal3.rmSync(dataDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    },
  );

  await testAsync(
    'AutomationManager：allowNoToken 无鉴权模式（不安全）+ insecure 标志',
    async () => {
      const fsLocal4 = require('fs');
      const pathLocal4 = require('path');
      const osLocal4 = require('os');
      const dataDir = fsLocal4.mkdtempSync(pathLocal4.join(osLocal4.tmpdir(), 'cibyp-auto-notk-'));
      const settingsRef = {
        automation: { enabled: true, allowNoToken: true, serverPort: 0, tokens: [] },
      };
      const { AutomationManager: AM } = require('../src/main/automation/automation-manager.js');
      const mgr = new AM({
        dataDir,
        transport: { send: () => {}, request: async () => ({ sessionKey: 'chat:s1' }) },
        getSettings: async () => settingsRef,
      });
      try {
        const httpTask = mgr.upsert({
          name: 'HTTP 触发',
          enabled: true,
          trigger: { type: 'http', config: {} },
          dsl: 'return "ok-" + args.v;',
        });
        mgr.start();
        await mgr.refreshServer();
        let info = mgr.serverInfo();
        assert.strictEqual(info.running, true, 'allowNoToken 且无 token 时应启动');
        assert.strictEqual(info.insecure, true, '应为 insecure 模式');
        assert.strictEqual(info.tokenCount, 0);
        const noAuth = await fetch(`http://127.0.0.1:${info.port}/trigger/${httpTask.id}`, {
          method: 'POST',
          body: '{}',
        });
        assert.strictEqual(noAuth.status, 200, '无鉴权请求应放行');
        const unrelatedOrigin = await fetch(
          `http://127.0.0.1:${info.port}/trigger/${httpTask.id}`,
          {
            method: 'POST',
            headers: { Origin: 'https://unrelated.invalid' },
            body: '{}',
          },
        );
        assert.strictEqual(unrelatedOrigin.status, 403, '浏览器来源必须匹配监听地址');
        // 配置 token 后：allowNoToken 仍放行无鉴权请求，但无效 Bearer 恒拒绝
        settingsRef.automation.tokens = [
          { id: 't1', name: '默认', value: 'sec', scope: 'all', allowParams: true, expiresAt: 0 },
        ];
        await mgr.refreshServer();
        info = mgr.serverInfo();
        assert.strictEqual(
          info.insecure,
          true,
          'allowNoToken 开启时始终为 insecure（即使有 token 列表）',
        );
        const allowed = await fetch(`http://127.0.0.1:${info.port}/trigger/${httpTask.id}`, {
          method: 'POST',
          body: '{}',
        });
        assert.strictEqual(allowed.status, 200, 'allowNoToken 开启时有 token 列表也放行无鉴权请求');
        const valid = await fetch(`http://127.0.0.1:${info.port}/trigger/${httpTask.id}`, {
          method: 'POST',
          headers: { Authorization: 'Bearer sec' },
          body: '{}',
        });
        assert.strictEqual(valid.status, 200, '有效 token 仍可触发');
        const bad = await fetch(`http://127.0.0.1:${info.port}/trigger/${httpTask.id}`, {
          method: 'POST',
          headers: { Authorization: 'Bearer wrong' },
          body: '{}',
        });
        assert.strictEqual(bad.status, 401, '无效 Bearer 仍应 401');
      } finally {
        mgr.stop();
        try {
          fsLocal4.rmSync(dataDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    },
  );

  await testAsync(
    'AutomationManager：Token 权限（scope 越权 403 / allowParams=false 忽略请求体 / 过期 401 / 多 token）',
    async () => {
      const fsLocal5 = require('fs');
      const pathLocal5 = require('path');
      const osLocal5 = require('os');
      const dataDir = fsLocal5.mkdtempSync(pathLocal5.join(osLocal5.tmpdir(), 'cibyp-auto-perm-'));
      const dispatched5 = [];
      const settingsRef = {
        automation: {
          enabled: true,
          allowNoToken: false,
          serverPort: 0,
          tokens: [
            {
              id: 'ta',
              name: '限定',
              value: 'scope-token',
              scope: ['task-a'],
              allowParams: true,
              expiresAt: 0,
            },
            {
              id: 'tb',
              name: '无参',
              value: 'noparam-token',
              scope: 'all',
              allowParams: false,
              expiresAt: 0,
            },
            {
              id: 'tc',
              name: '过期',
              value: 'expired-token',
              scope: 'all',
              allowParams: true,
              expiresAt: Date.now() - 60000,
            },
          ],
        },
      };
      const { AutomationManager: AM } = require('../src/main/automation/automation-manager.js');
      const mgr = new AM({
        dataDir,
        transport: {
          send: () => {},
          request: async (channel, payload) => {
            dispatched5.push({ channel, payload });
            return { sessionKey: 'chat:s1' };
          },
        },
        getSettings: async () => settingsRef,
      });
      try {
        const taskA = mgr.upsert({
          name: 'A',
          enabled: true,
          trigger: { type: 'http', config: {} },
          dsl: 'return "A:" + args.v;',
        });
        const taskB = mgr.upsert({
          name: 'B',
          enabled: true,
          trigger: { type: 'http', config: {} },
          dsl: 'return "B:" + args.v;',
        });
        settingsRef.automation.tokens[0].scope = [taskA.id];
        mgr.start();
        await mgr.refreshServer();
        const info = mgr.serverInfo();
        assert.strictEqual(info.running, true);
        const base = `http://127.0.0.1:${info.port}`;
        const post = (taskId, token, body = '{}') =>
          fetch(`${base}/trigger/${taskId}`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body,
          });
        // scope 内放行
        let r = await post(taskA.id, 'scope-token', JSON.stringify({ v: 1 }));
        assert.strictEqual(r.status, 200, 'scope 内任务应放行');
        // scope 越权 → 403
        r = await post(taskB.id, 'scope-token', JSON.stringify({ v: 1 }));
        assert.strictEqual(r.status, 403, '越权任务应 403');
        // allowParams=false → 请求体被忽略
        r = await post(taskA.id, 'noparam-token', JSON.stringify({ v: 'INJECT' }));
        assert.strictEqual(r.status, 200);
        const d = dispatched5.filter((m) => m.channel === 'automation:dispatch').pop();
        assert.ok(d, '应分发');
        assert.ok(d.payload.prompt.includes('A:undefined'), 'allowParams=false 时 args 应为空');
        // 过期 token → 401
        r = await post(taskA.id, 'expired-token', '{}');
        assert.strictEqual(r.status, 401, '过期 token 应 401');
        // 多 token：错误值不匹配
        r = await post(taskA.id, 'wrong', '{}');
        assert.strictEqual(r.status, 401);
      } finally {
        mgr.stop();
        try {
          fsLocal5.rmSync(dataDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    },
  );

  await testAsync('normalizeAutomationSettings：旧 serverToken 迁移 + 字段规范化', async () => {
    const { normalizeAutomationSettings } = require('../src/main/automation/automation-manager.js');
    const legacy = normalizeAutomationSettings({
      enabled: true,
      serverPort: 8765,
      serverToken: 'legacy-secret',
    });
    assert.strictEqual(legacy.tokens.length, 1, '旧 serverToken 应迁移为一条 token');
    assert.strictEqual(legacy.tokens[0].value, 'legacy-secret');
    assert.strictEqual(legacy.tokens[0].name, '默认');
    assert.strictEqual(legacy.tokens[0].scope, 'all');
    assert.strictEqual(legacy.tokens[0].allowParams, true);
    assert.strictEqual(legacy.tokens[0].expiresAt, 0);
    const full = normalizeAutomationSettings({
      enabled: true,
      allowNoToken: true,
      serverPort: 99999,
      tokens: [
        {
          id: 't1',
          name: '  a  ',
          value: '  v1  ',
          scope: ['x', 'x', ''],
          allowParams: false,
          expiresAt: 1.9,
        },
        { name: '', value: '', scope: 'all' },
        {
          id: 't2',
          name: '超长'.repeat(40),
          value: 'v2',
          scope: 'all',
          allowParams: true,
          expiresAt: -5,
        },
      ],
    });
    assert.strictEqual(full.serverPort, 8765, '非法端口应回退默认');
    assert.strictEqual(full.tokens.length, 2, '空 value 应跳过');
    assert.strictEqual(full.tokens[0].value, 'v1');
    assert.strictEqual(full.tokens[0].name, 'a');
    assert.deepStrictEqual(full.tokens[0].scope, ['x'], 'scope 数组应去重过滤空串');
    assert.strictEqual(full.tokens[0].allowParams, false);
    assert.strictEqual(full.tokens[0].expiresAt, 1);
    assert.ok(full.tokens[1].name.length <= 64, 'name 应截断到 64');
    assert.strictEqual(full.tokens[1].expiresAt, 0, '非正 expiresAt 应为 0');
  });

  await testAsync('safeRegex：超长/非法正则防 ReDoS 拦截', async () => {
    const { safeRegex } = require('../src/main/automation/automation-manager.js');
    const longPat = '(a|a?)'.repeat(60) + 'a'.repeat(300);
    assert.ok(longPat.length > 200, '构造的测试正则应超长');
    assert.ok(!safeRegex(longPat).test('a'), '超长正则应被替换为永不匹配');
    assert.ok(safeRegex('bad((').test('x') === false, '非法正则应被替换为永不匹配');
    assert.ok(safeRegex('^hi$').test('hi'), '合法正则应正常工作');
  });
}

test('cron 匹配器：5 段表达式', () => {
  const { matchesCron } = require('../src/main/automation/automation-manager.js');
  assert.strictEqual(matchesCron('*/5 * * * *', new Date(2026, 0, 1, 12, 10)), true);
  assert.strictEqual(matchesCron('*/5 * * * *', new Date(2026, 0, 1, 12, 11)), false);
  assert.strictEqual(matchesCron('0 9 * * 1-5', new Date(2026, 7, 14, 9, 0)), true); // 周五
  assert.strictEqual(matchesCron('0 9 * * 1-5', new Date(2026, 7, 15, 9, 0)), false); // 周六
  assert.strictEqual(matchesCron('0 0 1 1 *', new Date(2026, 0, 1, 0, 0)), true);
  assert.strictEqual(matchesCron('bad cron', new Date()), false);
});

test('dsh.bundle.patch：解析 rows + 受限 !!js 求值', () => {
  const fsLocal2 = require('fs');
  const pathLocal2 = require('path');
  const osLocal2 = require('os');
  const dir = fsLocal2.mkdtempSync(pathLocal2.join(osLocal2.tmpdir(), 'cibyp-patch-test-'));
  try {
    fsLocal2.writeFileSync(
      pathLocal2.join(dir, 'package.json'),
      JSON.stringify({ name: 'x', dsh: { bundle: { patch: './cordis.patch.yml' } } }),
    );
    fsLocal2.writeFileSync(
      pathLocal2.join(dir, 'cordis.patch.yml'),
      [
        '- insert:',
        '    - id: a',
        '      name: "pkg-a"',
        "      config: { mode: !!js \"process.platform === 'win32' ? 'full' : 'write'\" }",
        '- id: b',
        '  disabled: true',
        '  config: { root: !!js process.cwd() }',
      ].join('\n'),
    );
    const { readBundlePatch } = require('../src/main/ds-compat/plugin-manager.js');
    const patch = readBundlePatch(dir, {
      name: 'x',
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    });
    assert.strictEqual(patch.rows.length, 2);
    assert.strictEqual(patch.rows[0].config.mode, process.platform === 'win32' ? 'full' : 'write');
    assert.strictEqual(patch.rows[1].disabled, true);
    assert.strictEqual(patch.rows[1].config.root, process.cwd());
  } finally {
    try {
      fsLocal2.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
});

test('自动化 UI/IPC 接线（nav/页面/Monaco 编辑器/分发回执）', () => {
  const htmlContent = fs.readFileSync(
    require('path').join(__dirname, '../src/renderer/pages/index.html'),
    'utf-8',
  );
  const editorHtml = fs.readFileSync(
    require('path').join(__dirname, '../src/renderer/pages/automation-editor.html'),
    'utf-8',
  );
  const editorCss = fs.readFileSync(
    require('path').join(__dirname, '../src/renderer/css/automation-editor.css'),
    'utf-8',
  );
  const preloadContent = readPreloadSource();
  const editorPreload = fs.readFileSync(
    require('path').join(__dirname, '../src/preload/automation-editor-preload.ts'),
    'utf-8',
  );
  const mainContent = readMainSource();
  const appContent = readRendererSource();
  assert.ok(htmlContent.includes('id="nav-automation"'), '侧栏应有触发入口');
  assert.ok(htmlContent.includes('id="page-automation"'), '应有触发页');
  assert.ok(!htmlContent.includes('id="automation-editor-modal"'), '主界面不应再有编辑器模态框');
  assert.ok(editorHtml.includes('id="ae-editor-host"'), '独立窗口应有 Monaco 挂载点');
  assert.ok(editorHtml.includes('monaco-editor/min/vs/loader.js'), '独立窗口应加载本地 Monaco');
  assert.ok(
    editorCss.includes('.ae-statusbar') && editorCss.includes('--ae-accent'),
    '应有 IDE 布局样式与主题变量',
  );
  for (const api of [
    'automationList',
    'automationUpdateSettings',
    'automationGenerateTokenValue',
    'automationSave',
    'automationRun',
    'automationTest',
    'onAutomationDispatch',
  ]) {
    assert.ok(preloadContent.includes(api), `preload 应暴露 ${api}`);
  }
  assert.ok(
    !preloadContent.includes('automationRegenerateToken'),
    'preload 不应再暴露旧 regenerateToken API',
  );
  assert.ok(preloadContent.includes('openAutomationEditor'), '主窗口 preload 应能打开编辑器窗口');
  assert.ok(
    editorPreload.includes('onThemeApply') && editorPreload.includes('getTheme'),
    '编辑器 preload 应订阅主题实时变化',
  );
  assert.ok(mainContent.includes("ipcMain.handle('automation:list'"), 'main 应注册 automation IPC');
  assert.ok(
    mainContent.includes("ipcMain.handle('automation:updateSettings'"),
    'main 应注册自动化设置 IPC',
  );
  assert.ok(
    mainContent.includes("ipcMain.handle('automation:generateTokenValue'"),
    'main 应注册 token 生成 IPC',
  );
  assert.ok(
    !mainContent.includes("ipcMain.handle('automation:regenerateToken'"),
    'main 不应再注册旧 regenerateToken IPC',
  );
  assert.ok(mainContent.includes('automation: {'), 'main 默认设置应含 automation 组');
  assert.ok(
    mainContent.includes('tokens: []') && mainContent.includes('allowNoToken: false'),
    'automation 默认应含 tokens 列表与 allowNoToken 关闭',
  );
  assert.ok(
    htmlContent.includes('id="setting-automation-enabled"'),
    '设置页应有 HTTP 信号服务器开关',
  );
  assert.ok(
    htmlContent.includes('id="setting-automation-allow-notoken"'),
    '设置页应有允许无 Token 开关',
  );
  assert.ok(htmlContent.includes('id="automation-tokens-list"'), '设置页应有 Token 列表容器');
  assert.ok(
    htmlContent.includes('id="automation-settings-server-status"'),
    '设置页应有唯一的状态行 id',
  );
  assert.strictEqual(
    (htmlContent.match(/id="automation-server-status"/g) || []).length,
    1,
    'automation-server-status id 应只出现一次（自动化页）',
  );
  assert.ok(
    mainContent.includes("ipcMain.handle('automation-editor:open'"),
    'main 应注册编辑器窗口 IPC',
  );
  assert.ok(mainContent.includes('automationEditorWindow'), '应有编辑器窗口单例');
  assert.ok(
    mainContent.includes('automationManager.onSystemNotification'),
    '通知事件应接入自动化触发器',
  );
  assert.ok(appContent.includes('onAutomationDispatch'), '应处理自动化分发（新建会话发送）');
  assert.ok(
    appContent.includes('automation:dispatched') ||
      preloadContent.includes('automation:dispatched'),
    '应有分发回执通道',
  );
});

test('Splash：顶部 git 哈希 + 底部版本号（build-info 接线）', () => {
  const fsL = require('fs');
  const pathL = require('path');
  const splashHtml = fsL.readFileSync(
    pathL.join(__dirname, '../src/renderer/pages/splash.html'),
    'utf-8',
  );
  const mainContent = readMainSource();
  const pkg = JSON.parse(fsL.readFileSync(pathL.join(__dirname, '../package.json'), 'utf-8'));
  assert.ok(splashHtml.includes('id="topMeta"'), 'splash 顶部应有 git 哈希元素');
  assert.ok(splashHtml.includes('.top-meta'), 'splash 应有顶部元信息样式');
  assert.ok(splashHtml.includes("q.get('gitHash')"), 'splash 应读取 gitHash query 参数');
  assert.ok(
    splashHtml.includes("'v' + version.split('+')[0]"),
    'splash 底部应显示 v{major.minor.patch-*}（截断 build metadata）',
  );
  assert.ok(mainContent.includes('function getGitShortHash'), 'main 应有 git 哈希获取函数');
  assert.ok(
    mainContent.includes('gitHash: getGitShortHash()'),
    'main 应将 gitHash 传入 splash query',
  );
  assert.ok(mainContent.includes("'build-info.json'"), 'main 应读取 build-info.json');
  assert.ok(
    pkg.build && pkg.build.beforePack === './scripts/eb-before-pack.js',
    '打包前应生成 build-info.json（hash 打入产物）',
  );
  const buildInfoScript = fsL.readFileSync(
    pathL.join(__dirname, '../scripts/build-info.js'),
    'utf-8',
  );
  assert.ok(
    buildInfoScript.includes('git rev-parse --short HEAD'),
    'build-info.js 应执行 git 短哈希',
  );
  const bundleScript = fsL.readFileSync(
    pathL.join(__dirname, '../scripts/build-app-bundle.js'),
    'utf-8',
  );
  assert.ok(bundleScript.includes("require('./build-info')"), 'dev 构建也应刷新 build-info');
});

test('界面动效：主标签页切换动画可选 + 打包版本注入 git 哈希', () => {
  const fsL = require('fs');
  const pathL = require('path');
  const htmlContent = fsL.readFileSync(
    pathL.join(__dirname, '../src/renderer/pages/index.html'),
    'utf-8',
  );
  const mainContent = readMainSource();
  const cssContent = fsL.readFileSync(
    pathL.join(__dirname, '../src/renderer/css/main.css'),
    'utf-8',
  );
  const themeJs = fsL.readFileSync(pathL.join(__dirname, '../src/renderer/js/theme.js'), 'utf-8');
  const settingsJs = readAppParts('06b-settings');
  const pkg = JSON.parse(fsL.readFileSync(pathL.join(__dirname, '../package.json'), 'utf-8'));

  // 设置页「动效」tab
  assert.ok(htmlContent.includes('data-tab="animations"'), '设置侧栏应有独立的「动效」tab');
  assert.ok(htmlContent.includes('id="setting-ui-animations"'), '设置页应有主标签页动画开关');
  const zh = JSON.parse(
    fsL.readFileSync(pathL.join(__dirname, '../src/shared/locales/zh-CN.json'), 'utf-8'),
  );
  assert.ok(
    htmlContent.includes('data-i18n="html.index.848ad52c"') &&
      zh['html.index.848ad52c'].includes('主标签页切换动画'),
    '动效开关应有标签文案',
  );
  assert.ok(mainContent.includes('animations: true'), '默认设置应开启界面动效');
  assert.ok(themeJs.includes('data-animations'), 'theme.js 应按设置应用 data-animations');
  assert.ok(
    (settingsJs.match(/setting-ui-animations/g) || []).length >= 2,
    '设置页脚本应恢复并监听动效开关',
  );
  assert.ok(settingsJs.includes('s.animations = e.target.checked'), '动效开关应保存到设置');

  // 主标签页切换动画：统一控制器，遵守设置和减少动态效果偏好
  const surfaces = fsL.readFileSync(
    pathL.join(__dirname, '../src/renderer/core/surfaces.ts'),
    'utf-8',
  );
  assert.ok(surfaces.includes('page.animate('), '页面切换应由统一控制器驱动');
  assert.ok(surfaces.includes('prefers-reduced-motion'), '动画应遵守系统减少动态效果偏好');
  assert.ok(!cssContent.includes('@keyframes pageIn'), '不应再有 pageIn 位移动画');
  assert.ok(cssContent.includes('html[data-animations="off"] .page'), '应有关闭动画的 CSS 规则');

  // 打包时版本号注入 git 哈希（semver build metadata，extraMetadata）
  const packageJs = fsL.readFileSync(pathL.join(__dirname, '../scripts/package.js'), 'utf-8');
  assert.ok(
    packageJs.includes('extraMetadata.version'),
    'package.js 应经 extraMetadata 注入版本号',
  );
  assert.ok(
    packageJs.includes('${pkg.version}+${gitHash}'),
    '版本号应为 semver build metadata（version+hash）',
  );
  assert.ok(pkg.scripts.build.includes('node scripts/package.js'), 'build 应走 package.js');
  assert.ok(
    pkg.scripts['build:win:x64'].includes('node scripts/package.js'),
    'build:win:x64 应走 package.js',
  );
  assert.ok(
    pkg.scripts['build:win:arm64'].includes('node scripts/package.js'),
    'build:win:arm64 应走 package.js',
  );
  assert.ok(pkg.scripts.dist.includes('node scripts/package.js'), 'dist 应走 package.js');
  const noTarot = fsL.readFileSync(pathL.join(__dirname, '../scripts/build-no-tarot.js'), 'utf-8');
  assert.ok(noTarot.includes('package.js'), 'build-no-tarot 应经 package.js 打包');
});

test('插件启动兼容性重审：后台加载与卸载入口', () => {
  const pmContent = fs.readFileSync(
    require('path').join(__dirname, '../src/main/ds-compat/plugin-manager.ts'),
    'utf-8',
  );
  const mainContent = readMainSource();
  assert.ok(pmContent.includes('async refreshAll()'), '应有 refreshAll 全量重审');
  assert.ok(pmContent.includes('unloadPlugin'), '禁用插件应清理已加载的注册');
  assert.ok(mainContent.includes('pluginManager.refreshAll()'), '启动时应全量重审插件兼容性');
  assert.ok(
    mainContent.includes('pluginManager.refreshAll().catch('),
    '启动重审应后台执行，不阻塞后续 IPC 注册',
  );
  assert.ok(pmContent.includes('repairReactRuntime'), '应有 react 版本漂移自修复');
  assert.ok(
    pmContent.includes('_serialize') ||
      require('fs')
        .readFileSync(
          require('path').join(__dirname, '../src/main/ds-compat/plugin-host.ts'),
          'utf-8',
        )
        .includes('_serialize'),
    '插件加载应串行化',
  );
});

test('Agent 自动化工具集：定义/路由/指导按需获取（不注入系统提示）', () => {
  const toolsDef = fs.readFileSync(
    require('path').join(__dirname, '../src/renderer/js/tools-def.js'),
    'utf-8',
  );
  const agentJs = fs.readFileSync(
    require('path').join(__dirname, '../src/renderer/js/agent.js'),
    'utf-8',
  );
  const mainContent = readMainSource();
  const preloadContent = readPreloadSource();
  const guideJs = fs.readFileSync(
    require('path').join(__dirname, '../src/main/automation/guide.ts'),
    'utf-8',
  );
  assert.ok(toolsDef.includes("name: 'automation'"), 'tools-def 应有统一 automation 工具');
  for (const act of ['list', 'getGuide', 'create', 'toggle', 'run', 'test', 'delete']) {
    assert.ok(toolsDef.includes(`'${act}'`), `automation 应支持动作 ${act}`);
  }
  for (const name of [
    'automationList',
    'automationGetGuide',
    'automationCreate',
    'automationToggle',
    'automationRun',
    'automationTest',
    'automationDelete',
  ]) {
    assert.ok(agentJs.includes(`case '${name}'`), `agent.js 应路由 ${name}`);
  }
  assert.ok(toolsDef.includes("'自动化'"), '应有自动化工具分组');
  assert.ok(mainContent.includes("ipcMain.handle('automation:guide'"), 'main 应有指导 IPC');
  assert.ok(preloadContent.includes('automationGetGuide'), 'preload 应暴露 automationGetGuide');
  assert.ok(
    guideJs.includes('触发器') && guideJs.includes('标准库'),
    '指导模块应含完整 DSL 与触发器文档',
  );
  // 系统提示只给指针，不注入 DSL/触发器完整文档
  const rule11 = agentJs.slice(
    agentJs.indexOf('11. 需要创建/管理自动化触发任务'),
    agentJs.indexOf('11. 需要创建/管理自动化触发任务') + 400,
  );
  assert.ok(rule11.includes('getGuide'), '系统提示应有按需获取指导的指针');
  assert.ok(
    !rule11.includes('cron（分') && !rule11.includes('str.len') && !rule11.includes('标准库'),
    '系统提示不应注入 DSL 语法细节',
  );
});

test('automation/guide 模块真实加载执行（require + 各 topic 渲染）', () => {
  const { getAutomationGuide } = require('../src/main/automation/guide.js');
  for (const topic of ['all', 'trigger', 'dsl', 'examples', 'unknown']) {
    const text = getAutomationGuide(topic);
    assert.ok(typeof text === 'string' && text.length > 0, `topic=${topic} 应返回非空指导`);
  }
  assert.ok(getAutomationGuide('all').includes('标准库'), 'all 应含标准库');
  assert.ok(getAutomationGuide('dsl').includes('fn name'), 'dsl 应含函数语法');
  assert.ok(getAutomationGuide('trigger').includes('/trigger/{taskId}'), 'trigger 应含 HTTP 接口');
  assert.ok(getAutomationGuide('examples').includes('CI 事件'), 'examples 应含示例');
});

test('技能编辑器修复：Monaco 颜色归一化 / macOS 红绿灯 / 布局溢出', () => {
  const skillJs = fs.readFileSync(
    require('path').join(__dirname, '../src/renderer/js/skill-editor.js'),
    'utf-8',
  );
  const skillCss = fs.readFileSync(
    require('path').join(__dirname, '../src/renderer/css/skill-editor.css'),
    'utf-8',
  );
  const automationJs = fs.readFileSync(
    require('path').join(__dirname, '../src/renderer/js/automation-editor.js'),
    'utf-8',
  );
  const htmlContent = fs.readFileSync(
    require('path').join(__dirname, '../src/renderer/pages/index.html'),
    'utf-8',
  );
  assert.ok(skillJs.includes('normalizeMonacoColor'), '应有 Monaco 颜色归一化');
  const editorColors = require('../src/shared/editor-colors');
  assert.equal(
    editorColors.hex('rgba(115, 119, 220, 0.18)'),
    '#7377dc2e',
    'CSS rgba 应转换为 Monaco 支持的 hex alpha',
  );
  assert.ok(
    skillJs.includes("typeof monacoEditor.setTheme === 'function'"),
    'setTheme 应有能力检测与回退（部分打包版实例无该方法）',
  );
  assert.ok(
    /try\s*\{\s*defineMonacoTheme\(\);?\s*\}\s*catch/.test(skillJs),
    '主题定义失败不应阻断编辑器',
  );
  assert.ok(
    automationJs.includes("const lineHighlight = isDark ? '#ffffff0a' : '#00000009'"),
    '当前行高亮应为 Monaco 可解析的中性色',
  );
  assert.ok(
    automationJs.includes("'editor.lineHighlightBackground': lineHighlight"),
    '行高亮不应使用强调色（避免红色主题下出现红行）',
  );
  assert.ok(skillJs.includes('platform-darwin'), '应检测 macOS 并加红绿灯占位类');
  assert.ok(
    skillCss.includes('body.platform-darwin .se-titlebar') &&
      skillCss.includes('padding-left: 80px'),
    'macOS 标题应避开红绿灯',
  );
  assert.ok(
    skillCss.includes('.se-scripts-list') && /max-height:\s*240px/.test(skillCss),
    '脚本列表应限高',
  );
  assert.ok(
    /\.se-mini-btn\s*\{[\s\S]*padding:\s*0/.test(skillCss),
    '小按钮应去除默认 padding 保证图标居中',
  );
  assert.ok(
    htmlContent.includes('id="btn-automation-new"') &&
      !/btn-automation-new[^"]*btn-sm/.test(htmlContent),
    '新建任务按钮应为标准尺寸（对齐添加技能）',
  );
});

test('react 漂移自修复：健康/无关状态不动作（离线判定）', () => {
  const fsLocal2 = require('fs');
  const pathLocal2 = require('path');
  const osLocal2 = require('os');
  const { repairReactRuntime } = require('../src/main/ds-compat/plugin-manager.js');
  const dir = fsLocal2.mkdtempSync(pathLocal2.join(osLocal2.tmpdir(), 'cibyp-react-fix-'));
  try {
    const reactDir = pathLocal2.join(dir, 'node_modules', 'react');
    fsLocal2.mkdirSync(reactDir, { recursive: true });
    // 健康 react（有 compiler-runtime）→ 不动作
    fsLocal2.writeFileSync(
      pathLocal2.join(reactDir, 'package.json'),
      JSON.stringify({
        name: 'react',
        version: '19.2.8',
        exports: { './compiler-runtime': './compiler-runtime.js' },
      }),
    );
    assert.strictEqual(repairReactRuntime(dir, { dependencies: { react: '^19.2.0' } }), false);
    // 坏 react 但插件不依赖 react19 → 不动作
    fsLocal2.writeFileSync(
      pathLocal2.join(reactDir, 'package.json'),
      JSON.stringify({
        name: 'react',
        version: '18.3.1',
        exports: {},
      }),
    );
    assert.strictEqual(repairReactRuntime(dir, { dependencies: { react: '^18.2.0' } }), false);
  } finally {
    try {
      fsLocal2.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
});

test('交互式 TUI 插件识别：GUI 宿主跳过加载（不渲染到终端）', () => {
  const fsLocal2 = require('fs');
  const pathLocal2 = require('path');
  const osLocal2 = require('os');
  const { isInteractiveTuiPlugin } = require('../src/main/ds-compat/plugin-manager.js');
  const dir = fsLocal2.mkdtempSync(pathLocal2.join(osLocal2.tmpdir(), 'cibyp-tui-detect-'));
  try {
    const tuiDir = pathLocal2.join(dir, 'tui');
    fsLocal2.mkdirSync(tuiDir);
    fsLocal2.writeFileSync(
      pathLocal2.join(tuiDir, 'plugin.js'),
      'if (!process.stdout.isTTY) throw 0; render(<App/>);',
    );
    assert.strictEqual(isInteractiveTuiPlugin(tuiDir), true, 'isTTY + render 应识别为 TUI 插件');
    const normalDir = pathLocal2.join(dir, 'normal');
    fsLocal2.mkdirSync(normalDir);
    fsLocal2.writeFileSync(
      pathLocal2.join(normalDir, 'index.js'),
      "export function apply(ctx) { ctx.tools.register({ name: 'x' }); }",
    );
    assert.strictEqual(isInteractiveTuiPlugin(normalDir), false, '普通工具插件不应误判');
  } finally {
    try {
      fsLocal2.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
});

test('awesome 目录解析：提取可安装插件仓库并过滤噪音', () => {
  const { extractCatalogRepos } = require('../src/main/ds-compat/plugin-manager.js');
  const text = [
    'https://github.com/0xsline/awesome-deepseek-harness',
    'https://github.com/dsh-external/browser4-dsh',
    'https://github.com/deepseek-ai/deepseek-harness',
    'https://github.com/topics/dsh-plugin',
    'https://github.com/dsh-external/hub',
    'https://github.com/AbnerAI/dsh-monitor',
    'https://github.com/AbnerAI/dsh-monitor',
  ].join('\n');
  const repos = extractCatalogRepos(text, '0xsline/awesome-deepseek-harness');
  assert.ok(repos.includes('dsh-external/browser4-dsh'), '应提取插件仓库');
  assert.ok(repos.includes('AbnerAI/dsh-monitor'), '应提取插件仓库');
  assert.ok(!repos.includes('topics/dsh-plugin'), '应过滤 GitHub topic 链接');
  assert.ok(!repos.includes('dsh-external/hub'), '应过滤目录仓库');
  assert.ok(!repos.includes('deepseek-ai/deepseek-harness'), '应过滤官方仓库');
  assert.strictEqual(repos.filter((r) => r === 'AbnerAI/dsh-monitor').length, 1, '应去重');
});

test('pluginManager：清理 workspace:* 协议（npm EUNSUPPORTEDPROTOCOL）', () => {
  const { sanitizeWorkspaceSpecs } = require('../src/main/ds-compat/plugin-manager.js');
  const pkg = {
    name: 'x',
    dependencies: { '@org/runtime': 'workspace:*', lodash: '^4.17.0' },
    devDependencies: { '@org/dev': 'workspace:~', typescript: '5.9.3' },
    optionalDependencies: { '@org/opt': 'workspace:^1.0.0' },
    peerDependencies: { '@org/peer': 'workspace:*' },
  };
  const removed = sanitizeWorkspaceSpecs(pkg);
  assert.strictEqual(removed.length, 4, '应清理 4 个 workspace 依赖');
  assert.ok(
    !('@org/runtime' in pkg.dependencies) && pkg.dependencies.lodash === '^4.17.0',
    '运行时 workspace 依赖应删除，普通依赖保留',
  );
  assert.ok(
    !('@org/dev' in pkg.devDependencies) && pkg.devDependencies.typescript === '5.9.3',
    'dev workspace 依赖应删除',
  );
  assert.deepStrictEqual(pkg.optionalDependencies, {}, 'optional workspace 依赖应删除');
  assert.deepStrictEqual(pkg.peerDependencies, {}, 'peer workspace 依赖应删除');
  // 无 workspace 时原样
  const plain = { dependencies: { a: '^1.0.0' } };
  assert.deepStrictEqual(sanitizeWorkspaceSpecs(plain), []);
  assert.deepStrictEqual(plain, { dependencies: { a: '^1.0.0' } });
  const pmSrc = fs.readFileSync(
    require('path').join(__dirname, '../src/main/ds-compat/plugin-manager.ts'),
    'utf-8',
  );
  assert.ok(
    pmSrc.includes('sanitizeWorkspaceSpecs(rawPkg)'),
    'GitHub 安装路径未接入 workspace 清理',
  );
  assert.ok(pmSrc.includes('--omit=dev'), 'GitHub 安装未跳过 devDependencies');
});

test('dsh-tools shim：兼容 rc.6 公开契约（defineTool output 形态 + 新导出 + 逐属性 DSL）', () => {
  const shim = require('../src/main/ds-compat/shims/dsh-tools/index.js');
  // rc.6 逐属性参数 DSL：{ a: {...} } → 隐式 object 根 JSON Schema
  const rc6 = shim.defineTool({
    name: 'rc6_tool',
    description: 'd',
    parameters: { q: { type: 'string', required: true }, n: { type: 'number' } },
    output: {
      schema: { type: 'string' },
      render: (_a, v) => [{ type: 'text', text: String(v) }],
      presentationMeta: () => ({ ok: true }),
    },
    async execute(args) {
      return args.q;
    },
  });
  assert.strictEqual(rc6.name, 'rc6_tool');
  assert.deepStrictEqual(rc6.parameters.type, 'object');
  assert.deepStrictEqual(rc6.parameters.required, ['q']);
  assert.deepStrictEqual(rc6.parameters.properties.q.type, 'string');
  assert.strictEqual(typeof rc6.output.schema, 'object');
  assert.strictEqual(typeof rc6.presentationMeta, 'function');
  // 老形态：顶层 presentationMeta + wrapped parameters
  const legacy = shim.defineTool({
    name: 'legacy',
    parameters: { type: 'object', properties: { a: { type: 'number', required: true } } },
    execute: async () => 1,
    presentationMeta: () => ({}),
  });
  assert.ok(legacy._rawParameters);
  assert.strictEqual(typeof legacy.presentationMeta, 'function');
  // validateArgs：逐属性 DSL 也能校验，抛 ToolArgsError
  try {
    shim.validateArgs(rc6, {});
    assert.fail('缺少必填参数应抛错');
  } catch (e) {
    assert.strictEqual(e.name, 'ToolArgsError');
    assert.strictEqual(e.code, 'INVALID_ARGS');
  }
  assert.deepStrictEqual(shim.validateArgs(rc6, { q: 'x' }), { q: 'x' });
  // 新导出
  assert.strictEqual(shim.RUN_CODE_NAME, 'run_code');
  assert.strictEqual(typeof shim.CodeRunFailedError, 'function');
  assert.strictEqual(typeof shim.JsonSchemaError, 'function');
  assert.strictEqual(typeof shim.ToolArgsError, 'function');
  assert.strictEqual(shim.parameterSchemaSpecToJsonSchema, shim.parameterToJsonSchema);
  const vjs = shim.valueSchemaSpecToJsonSchema({
    type: 'object',
    properties: { x: { type: 'number', required: true } },
  });
  assert.deepStrictEqual(vjs.required, ['x']);
  // run_code 保留名不可注册
  try {
    shim.defineTool({ name: 'run_code' });
    assert.fail('run_code 应被拒绝');
  } catch (e) {
    assert.match(String(e.message), /reserved/);
  }
});

// ---- Conversation Title Generation ----
console.log('\nConversation Title:');

test('标题工具：照抄识别（原话/去礼貌词前缀）', () => {
  const TU = require('../src/renderer/js/title-utils.js');
  const msg = '帮我写一个Python爬虫，爬取豆瓣电影Top250';
  assert.ok(TU.looksLikeEcho('帮我写一个Python爬虫', msg), '应识别原话照抄');
  assert.ok(TU.looksLikeEcho('写一个Python爬虫', msg), '去掉礼貌词仍是照抄');
  assert.ok(!TU.looksLikeEcho('Python爬虫', msg), '提炼后的标题不应判为照抄');
  assert.ok(!TU.looksLikeEcho('查询天气', '今天天气怎么样？'), '主题名不应判为照抄');
});

test('标题工具：元描述识别与正常标题不被误伤', () => {
  const TU = require('../src/renderer/js/title-utils.js');
  for (const bad of [
    '请为以下对话生成标题',
    '我们被要求生成一个标题',
    '标题：任务',
    '只输出标题文字',
    '不超过10个字',
  ]) {
    assert.ok(TU.isMetaDescription(bad), `应识别元描述: ${bad}`);
  }
  for (const bad of ['Identify Task', '**Identify Task**:', 'Task:', 'Summary', 'Topic']) {
    assert.ok(TU.isMetaDescription(bad), `应识别思维步骤标签: ${bad}`);
  }
  for (const good of ['Python爬虫', '查询天气', 'JS闭包解释', '批量生成报表', '相对论入门']) {
    assert.ok(!TU.isMetaDescription(good), `不应误伤正常标题: ${good}`);
  }
  assert.ok(
    TU.isMetaDescription('这是一个非常非常非常非常非常非常长的标题明显超过二十四个字限制'),
    '超长应视为无效',
  );
});

test('标题工具：输出清洗（引号/前缀/多行取首行）', () => {
  const TU = require('../src/renderer/js/title-utils.js');
  assert.strictEqual(TU.cleanTitle('"Python爬虫"'), 'Python爬虫');
  assert.strictEqual(TU.cleanTitle('标题：Python爬虫'), 'Python爬虫');
  assert.strictEqual(TU.cleanTitle('Python爬虫\n这是我的解释'), 'Python爬虫');
  assert.strictEqual(TU.cleanTitle('1. 查询天气'), '查询天气');
  assert.strictEqual(TU.cleanTitle('**Identify Task**:'), 'Identify Task');
  assert.strictEqual(TU.cleanTitle('# 查询天气'), '查询天气');
});

test('标题工具：思考内容提取结论（倒序+剥引导词）', () => {
  const TU = require('../src/renderer/js/title-utils.js');
  const reasoning = '用户想要写爬虫\n我先想一下\n所以\n最终标题：Python爬虫';
  assert.strictEqual(TU.extractTitleFromReasoning(reasoning), 'Python爬虫');
  assert.strictEqual(
    TU.extractTitleFromReasoning('用户想要一个爬虫\n答案是 写爬虫脚本'),
    '写爬虫脚本',
  );
  assert.strictEqual(TU.extractTitleFromReasoning(''), '');
});

test('标题工具：识别思考过程输出（isThinkingDump）', () => {
  const TU = require('../src/renderer/js/title-utils.js');
  assert.ok(
    TU.isThinkingDump("Here's a thinking process:\n\n1. **Analyze User Input**"),
    '应识别英文 CoT 前导',
  );
  assert.ok(TU.isThinkingDump('1.  **Identify Task**'), '应识别 Identify Task 步骤');
  assert.ok(TU.isThinkingDump('Apply Rules'), '应识别 Apply Rules');
  assert.ok(!TU.isThinkingDump('Python爬虫'), '正常标题不应误判');
});

test('标题工具：从 CoT 只提取强结论标记后的结果，绝不吞示例', () => {
  const TU = require('../src/renderer/js/title-utils.js');
  const user = '帮我写一个Python爬虫，爬取豆瓣电影Top250';
  // 真实案例：模型复述提示词示例（引号对成对出现）
  const trap = `Here's a thinking process:\n\n4. **Determine Output Title**:\n - The core task is "Python爬虫"\n - Looking at the correct examples:\n   - "帮我写一个Python爬虫，爬取豆瓣电影Top250 → Python爬虫"\n   - "给我讲讲相对论 → 相对论入门"\n - So the correct output is "Python爬虫'`;
  assert.strictEqual(TU.extractTitleFromCoT(trap, user), '', '无强结论标记不应猜测（避免吞示例）');
  // 真实案例：强结论标记 + 引号答案
  const full = `Final decision: Output "Python爬虫". Let's make sure it is 2-12 characters.`;
  assert.strictEqual(TU.extractTitleFromCoT(full, user), 'Python爬虫');
  // 真实案例：截断产生散落引号，应优先取标记后第一个有效引号
  const truncated = `Final decision: Output "Python爬虫". Let's count "Python" as 6 letters + "爬虫" as 2`;
  assert.strictEqual(TU.extractTitleFromCoT(truncated, user), 'Python爬虫');
  // 中文标记行无引号
  assert.strictEqual(TU.extractTitleFromCoT('最终标题：Python爬虫', user), 'Python爬虫');
  // 回显原话应跳过
  assert.strictEqual(TU.extractTitleFromCoT('答案是 "查询天气" 不太合适', '查询天气'), '');
});

test('标题工具：启发式兜底剥礼貌前缀并截断，而非照抄整句', () => {
  const TU = require('../src/renderer/js/title-utils.js');
  const t = TU.heuristicFallback('请帮我写一个Python爬虫，用来爬取豆瓣电影Top250的数据');
  assert.ok(!t.startsWith('请'), '应剥离礼貌前缀');
  assert.ok(t.length <= 19, '应截断到合理长度');
  assert.strictEqual(TU.heuristicFallback(''), '新对话');
  assert.strictEqual(
    TU.heuristicFallback('请给我设计一个完整的用户注册登录系统，包含数据库和API'),
    '设计一个完整的用户注册登录系统',
  );
});

test('标题提示词：包含禁止照抄负例与模式风格（提示词工程）', () => {
  const TU = require('../src/renderer/js/title-utils.js');
  const prompt = TU.buildTitlePrompt('chat');
  assert.ok(prompt.includes('严禁照抄'), '提示词应明确禁止照抄');
  assert.ok(prompt.includes('去掉"请/帮我"再照抄也不行'), '提示词应含去礼貌词负例');
  assert.ok(prompt.includes('正确示例') && prompt.includes('错误示例'), '提示词应含正/负 few-shot');
  assert.ok(prompt.includes('Identify Task'), '提示词应含步骤标签负例');
  assert.ok(prompt.includes('标题语言与用户消息一致'), '提示词应要求语言一致');
  assert.ok(TU.buildTitlePrompt('code').includes('编程/代码'), 'code 模式应有主题提示');
  assert.ok(TU.buildTitlePrompt('babe').includes('温馨'), 'babe 模式应有风格提示');
  // 不能用易被复述的"请为以下对话生成标题"句式
  assert.ok(!prompt.includes('请为以下对话生成标题'), '提示词不应使用易复述句式');
});

test('agent.js 标题生成：走 title-utils 且 LLM 失败时用启发式兜底', () => {
  const agentSrc = fs.readFileSync(
    require('path').join(__dirname, '../src/renderer/js/agent.js'),
    'utf-8',
  );
  const fn = agentSrc.split('async generateConversationTitle')[1] || '';
  assert.ok(fn.includes('titleUtils'), '未接入 title-utils');
  assert.ok(fn.includes('buildTitlePrompt(this.mode)'), '未使用模式化标题提示词');
  assert.ok(fn.includes('looksLikeEcho'), '未做照抄识别');
  assert.ok(fn.includes('isThinkingDump'), '未识别思考过程输出');
  assert.ok(fn.includes('extractTitleFromCoT'), '未做 CoT 结论提取');
  assert.ok(
    /temperature:\s*0\s*,/.test(fn),
    '标题请求应使用 temperature 0（实测思考模型温度>0 会把 CoT 灌进 content）',
  );
  assert.ok(/max_tokens:\s*512/.test(fn), '标题请求应给结论留出 token 空间');
  assert.ok(/result\.ok !== true[\s\S]*fallback\(\)/.test(fn), 'LLM 失败未走启发式兜底');
  const html = fs.readFileSync(
    require('path').join(__dirname, '../src/renderer/pages/index.html'),
    'utf-8',
  );
  assert.ok(html.includes('title-utils.js'), 'index.html 未加载 title-utils.js');
});

// ---- 批量工具 + todo 批处理 ----
async function runBatchToolTests() {
  console.log('\n批量工具与待办:');
  const prevContextManager = global.ContextManager;
  global.ContextManager = class TestCM {
    constructor() {
      this.prompt = '';
    }
    setSystemPrompt() {}
    clearWorkingContext() {}
  };
  let Agent;
  try {
    ({ Agent } = require('../src/renderer/js/agent.js'));
  } catch (e) {
    global.ContextManager = prevContextManager;
    test('agent.js 可被 Node 加载（批量工具测试前提）', () => {
      throw e;
    });
    return;
  }

  try {
    test('agent.js 导出 Agent 与批量规格', () => {
      assert.strictEqual(typeof Agent, 'function');
    });

    test('todoList：单条 add 兼容旧行为', () => {
      const a = new Agent();
      let updates = 0;
      a.onTodoUpdate = () => updates++;
      const r = a.handleTodo({ action: 'add', text: 'first' });
      assert.strictEqual(r.ok, true);
      assert.strictEqual(a.todoItems.length, 1);
      assert.strictEqual(updates, 1);
    });

    test('todoList：operations 批量 add/toggle/remove 一次更新', () => {
      const a = new Agent();
      let updates = 0;
      a.onTodoUpdate = () => updates++;
      const r = a.handleTodo({
        action: 'batch',
        operations: [
          { action: 'add', text: 'a' },
          { action: 'add', text: 'b' },
          { action: 'add', text: 'c' },
        ],
      });
      assert.strictEqual(r.ok, true);
      assert.strictEqual(r.succeeded, 3);
      assert.strictEqual(a.todoItems.length, 3);
      const ids = a.todoItems.map((t) => t.id);
      const r2 = a.handleTodo({
        operations: [
          { action: 'toggle', id: ids[1] },
          { action: 'remove', id: ids[2] },
        ],
      });
      assert.strictEqual(r2.succeeded, 2);
      assert.strictEqual(a.todoItems.length, 2);
      assert.strictEqual(a.todoItems.find((t) => t.id === ids[1]).done, true);
      assert.strictEqual(updates, 2, '批量操作应只触发一次 onTodoUpdate');
    });

    test('todoList：批量中单项失败不影响其余项', () => {
      const a = new Agent();
      a.handleTodo({ action: 'add', text: 'only' });
      const r = a.handleTodo({
        operations: [
          { action: 'toggle', id: 999 },
          { action: 'add', text: 'later' },
        ],
      });
      assert.strictEqual(r.succeeded, 1);
      assert.strictEqual(a.todoItems.length, 2);
      assert.strictEqual(r.results[0].ok, false);
      assert.strictEqual(r.results[1].ok, true);
    });

    test('todoList：list 返回全部条目', () => {
      const a = new Agent();
      a.handleTodo({ action: 'add', text: 'x' });
      const r = a.handleTodo({ action: 'list' });
      assert.strictEqual(r.ok, true);
      assert.strictEqual(r.items.length, 1);
    });

    await testAsync('批量工具：paths 数组展开为并发单项调用并聚合结果', async () => {
      const a = new Agent();
      const calls = [];
      let inFlight = 0;
      let maxInFlight = 0;
      a.executeTool = async (name, arg) => {
        calls.push({ name, arg });
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 5));
        inFlight--;
        return { ok: true, path: arg.path, content: 'c' };
      };
      const r = await a._maybeBatchTool('readFile', { paths: ['a', 'b', 'c', 'd', 'e'] });
      assert.strictEqual(r.total, 5);
      assert.strictEqual(r.succeeded, 5);
      assert.strictEqual(calls.length, 5);
      assert.strictEqual(maxInFlight, 4, '并发上限应为 readFile 的 4');
      assert.ok(r.results[0].result.content === 'c');
    });

    await testAsync('批量工具：单项数组退化为普通调用', async () => {
      const a = new Agent();
      const calls = [];
      a.executeTool = async (name, arg) => {
        calls.push(arg);
        return { ok: true };
      };
      const r = await a._maybeBatchTool('listDirectory', { paths: ['only'] });
      assert.deepStrictEqual(r, { ok: true });
      assert.deepStrictEqual(calls, [{ paths: ['only'], path: 'only' }]);
    });

    await testAsync('批量工具：非批量参数返回 null，不干预普通路径', async () => {
      const a = new Agent();
      assert.strictEqual(await a._maybeBatchTool('readFile', { path: 'single' }), null);
      assert.strictEqual(await a._maybeBatchTool('unknownTool', { paths: ['a'] }), null);
    });

    test('tools-def：批量工具 schema 含数组参数', () => {
      const content = fs.readFileSync(
        require('path').join(__dirname, '../src/renderer/js/tools-def.js'),
        'utf-8',
      );
      for (const key of [
        'paths',
        'imagePaths',
        'searches',
        'requests',
        'urls',
        'hostnames',
        'items',
      ]) {
        assert.ok(
          content.includes(`${key}: { type: 'array'`) ||
            content.includes(`"${key}": {"type": "array"`),
          `缺少批量参数 ${key}`,
        );
      }
      assert.ok(
        content.includes("enum: ['add', 'update', 'remove', 'toggle', 'list', 'batch']"),
        'todoList 应支持编辑和 batch',
      );
    });
  } finally {
    global.ContextManager = prevContextManager;
  }
}

// ---- 真实 token 基线（Tier0/Tier1）----
function runTokenBasisTests() {
  console.log('\n真实 token 计量:');
  const { ContextManager } = require('../src/renderer/js/context-manager.js');

  test('Tier0：API 真实 prompt_tokens 作为占用基线', () => {
    const cm = new ContextManager(100000);
    cm.setSystemPrompt('system');
    cm.addMessage({ role: 'user', content: '你好' });
    cm.setRealBasis(5000, 'test-model');
    const stats = cm.getStats();
    assert.strictEqual(stats.basis, 'api');
    assert.strictEqual(stats.exact, true);
    assert.strictEqual(stats.realPromptTokens, 5000);
    const before = cm.getTotalTokens();
    cm.addMessage({ role: 'assistant', content: 'world world world' });
    const after = cm.getTotalTokens();
    assert.ok(after > before, '追加消息后占用应增长');
    assert.ok(after >= 5000, '基线应保留真实 prompt_tokens');
  });

  test('Tier0：压缩/剪枝后基线失效回退估算', () => {
    const cm = new ContextManager(100000);
    cm.setSystemPrompt('system');
    for (let i = 0; i < 10; i++)
      cm.addMessage({
        role: 'tool',
        name: 'readFile',
        content: 'x'.repeat(5000),
        tool_call_id: 't' + i,
      });
    cm.setRealBasis(8000, 'test-model');
    assert.strictEqual(cm.getStats().basis, 'api');
    cm.pruneOldToolResults(cm.resolvePolicy({}), 800, 400);
    assert.strictEqual(cm.getStats().basis, 'estimate');
  });

  test('Tier0：系统提示词变化使基线失效', () => {
    const cm = new ContextManager(100000);
    cm.setSystemPrompt('system A');
    cm.addMessage({ role: 'user', content: 'hi' });
    cm.setRealBasis(1234, 'm');
    assert.strictEqual(cm.getStats().basis, 'api');
    cm.setSystemPrompt('system B changed');
    assert.strictEqual(cm.getStats().basis, 'estimate');
  });

  test('Tier0：估算计入 reasoning/name/tool_call_id 与摘要', () => {
    const cm = new ContextManager(100000);
    const base = cm.estimateMessageTokens({ role: 'assistant', content: 'x' });
    const withExtras = cm.estimateMessageTokens({
      role: 'assistant',
      content: 'x',
      reasoning: 'y'.repeat(200),
      name: 'n',
      tool_call_id: 'id-123',
    });
    assert.ok(withExtras > base, 'reasoning/name/tool_call_id 应计入估算');
    cm.summaries = [{ summary: 'z'.repeat(500) }];
    const rawWithSummary = cm.getRawTotalTokens();
    cm.summaries = [];
    const rawWithout = cm.getRawTotalTokens();
    assert.ok(rawWithSummary > rawWithout, '摘要应计入 raw 估算');
  });

  test('UI 明细：getUsageBreakdown 实测优先、估算标注、分量与总量一致', () => {
    const cm = new ContextManager(100000);
    cm.setSystemPrompt('system prompt');
    cm.addMessage({ role: 'user', content: '你好，测试上下文占用' });
    cm.setToolSchemaTokens(3000);
    cm.setOutputReserve(8192);
    let bd = cm.getUsageBreakdown();
    assert.strictEqual(bd.exact, false, '无 API 基线时应为估算');
    assert.strictEqual(bd.basis, 'estimate');
    assert.ok(bd.used > 0, '估算占用应大于 0');
    assert.strictEqual(bd.totalUsed, bd.used + 8192, '总占用应包含输出预留');
    const sum =
      bd.detail.system + bd.detail.tools + bd.detail.chat + bd.detail.tool + bd.detail.summaries;
    assert.ok(Math.abs(sum - bd.used) / Math.max(1, bd.used) < 0.02, '各分量之和应约等于总量');
    cm.setRealBasis(50000, 'm');
    bd = cm.getUsageBreakdown();
    assert.strictEqual(bd.exact, true, '有 API 基线时应为实测');
    assert.strictEqual(bd.used, 50000, '实测时应直接使用 API prompt_tokens');
    assert.strictEqual(bd.realPromptTokens, 50000);
  });
}

// ---- 模型元数据（models.dev / Anthropic effort）与变体 ----
function runModelMetadataTests() {
  console.log('\n模型元数据与变体:');
  const LP = require('../src/main/llm-providers.js');

  test('metadata.effort 优先于硬编码档位', () => {
    const t = LP.resolveReasoningVariants('some-model', 'openai-compat', null, {
      reasoningOptions: { type: 'effort', values: ['low', 'high', 'max'] },
    });
    assert.deepStrictEqual(
      t.variants.map((v) => v.id),
      ['off', 'low', 'high', 'max'],
    );
  });

  test('metadata budget_tokens 映射四档', () => {
    const t = LP.resolveReasoningVariants('claude-x', 'anthropic-compat', null, {
      reasoningOptions: { type: 'budget_tokens', min: 1024, max: 32000 },
    });
    assert.deepStrictEqual(
      t.variants.map((v) => v.id),
      ['off', 'low', 'medium', 'high'],
    );
  });

  test('无 metadata 时回退硬编码档位', () => {
    const t = LP.resolveReasoningVariants('deepseek-v4', 'openai-compat');
    assert.ok(
      t.variants.some((v) => v.id === 'xhigh'),
      'deepseek-v4 应包含 xhigh',
    );
    const t2 = LP.resolveReasoningVariants('mimo-v2.6-flash-free', 'opencode-zen');
    assert.ok(t2.variants.length >= 3);
  });

  test('opencode-go 也按模型名分派（claude → anthropic 形态）', () => {
    const t = LP.resolveReasoningVariants('claude-sonnet-4-6', 'opencode-go', null, {
      reasoningOptions: { type: 'effort', values: ['low', 'medium', 'high', 'xhigh'] },
    });
    assert.deepStrictEqual(
      t.variants.map((v) => v.id),
      ['off', 'low', 'medium', 'high', 'xhigh'],
    );
  });

  test('validateReasoningEffort 接受 metadata 扩展档位', () => {
    const meta = { reasoningOptions: { type: 'effort', values: ['low', 'xhigh', 'max'] } };
    const ok = LP.validateReasoningEffort('max', 'gpt-5.1', 'openai-compat', null, meta);
    assert.strictEqual(ok.valid, true);
    assert.strictEqual(ok.resolved, 'max');
    const bad = LP.validateReasoningEffort('bogus', 'gpt-5.1', 'openai-compat', null, meta);
    assert.strictEqual(bad.changed, true);
  });
}

// ---- Summary ----
(async () => {
  // 等待异步 LLM 测试完成
  await runLiveLLMTests();
  await runDocumentToolTests();
  runContextCompactionTests();
  runToolsPageRefactorTests();
  runPromptCacheTests();
  runSandboxTests();
  runVmSandboxTests();
  await runAutomationTests();
  await runMcpSpecTests();
  await runPlaywrightDataModeTests();
  await runDsPluginTests();
  await runBatchToolTests();
  runTokenBasisTests();
  runModelMetadataTests();

  console.log(`\n${'='.repeat(40)}`);
  console.log(`Results: ${passed} passed, ${failed} failed, ${passed + failed} total`);
  process.exit(failed > 0 ? 1 : 0);
})();

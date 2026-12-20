/* SPDX-License-Identifier: GPL-3.0-or-later */
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path'),
  http = require('node:http'),
  { spawn } = require('node:child_process'),
  { createInterface } = require('node:readline');
const assert = require('node:assert/strict');
const { once } = require('node:events');
async function run() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cibyp-gui-v3-'));
  fs.mkdirSync(path.join(profile, 'data'));
  fs.mkdirSync(path.join(profile, 'documents'));
  const server = http.createServer((req, res) => {
    req.resume();
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        id: 'local',
        model: 'fixture',
        choices: [
          {
            message: { role: 'assistant', content: 'Rust GUI fixture response' },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 200, completion_tokens: 5, total_tokens: 205 },
      }),
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  fs.writeFileSync(
    path.join(profile, 'data/settings.json'),
    JSON.stringify({
      onboardingCompleted: true,
      runtime: { location: 'host' },
      updates: { autoCheckEnabled: false },
      notifications: { enabled: false },
      voice: { wakeEnabled: false },
      automaticMemory: { enabled: false },
      llm: {
        provider: 'openai-compat',
        apiUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
        apiKey: 'private-fixture-key',
        model: 'fixture',
        streamResponses: false,
        maxContextLength: 32768,
        maxResponseTokens: 1024,
      },
    }),
  );
  const start = (arg) =>
    spawn(process.execPath, [path.resolve(__dirname, '../../src/gui-v3/bridge.cjs'), arg], {
      env: {
        ...process.env,
        CIBYP_USER_DATA: profile,
        CIBYP_DOCUMENTS: path.join(profile, 'documents'),
      },
      windowsHide: true,
    });
  const reader = start('--index');
  const closed = once(reader, 'exit');
  const frames = [];
  for await (const line of createInterface({ input: reader.stdout })) {
    assert.ok(!line.includes('private-fixture-key'));
    frames.push(JSON.parse(line));
  }
  assert.equal((await closed)[0], 0);
  assert.equal(frames.at(-1).type, 'parked');
  const key = frames.find((f) => f.type === 'view').key;
  const proc = start(key);
  proc.stdin.write(JSON.stringify({ key, op: 'send', text: '你好，验证本地窗口。' }) + '\n');
  const exit = once(proc, 'exit');
  let stage = 0,
    err = '';
  proc.stderr.on('data', (d) => {
    err = (err + d).slice(-2500);
  });
  const timer = setTimeout(() => proc.kill(), 45000);
  try {
    const lines = createInterface({ input: proc.stdout });
    for await (const line of lines) {
      assert.ok(!line.includes('private-fixture-key'));
      const frame = JSON.parse(line);
      if (frame.type === 'error') throw Error(frame.text);
      if (frame.type !== 'view') continue;
      if (!stage) {
        stage++;
        assert.equal(frame.key, key);
      } else if (
        stage === 1 &&
        !frame.busy &&
        frame.messages.some(
          (m) => m.role === 'assistant' && m.text.includes('Rust GUI fixture response'),
        )
      ) {
        stage++;
        proc.stdin.write('{"op":"new","temp":true}\n');
      } else if (stage === 2 && frame.temp) {
        assert.equal(frame.messages.length, 0);
        stage++;
        proc.stdin.end();
      }
    }
    const [code] = await exit;
    assert.equal(code, 0, err);
    assert.equal(stage, 3, err);
    console.log(
      'V3 native pipe → plain Node → loopback fixture → transcript → temporary chat passed.',
    );
  } finally {
    clearTimeout(timer);
    if (proc.exitCode === null) proc.kill();
    await exit;
    server.close();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 });
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});

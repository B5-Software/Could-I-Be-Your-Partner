/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

// Exercise the actual desktop owner and history handlers across process exits.
// All data, workspaces and the provider URL are local fixtures.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');

async function stage(phase) {
  const root = process.env.CIBYP_USER_DATA;
  const workspace = path.join(root, 'workspace');
  const file = path.join(root, 'saved.json');
  const saved = phase === 'write' ? {} : JSON.parse(fs.readFileSync(file));
  const { bootNodeRuntime, waitForRuntime } = require('../../src/tui/node-entry');
  const main = bootNodeRuntime(['--headless', '--backend-owner']);
  const runtime = await waitForRuntime(main);
  for (const mode of ['chat', 'code', 'babe']) {
    const key = phase + '-' + mode;
    const options = {
      key,
      mode,
      ...(mode === 'code' && { workspacePath: workspace, codeWorkspacePath: workspace }),
    };
    const { agent } = runtime.createSession(options);
    const cm = agent.contextManager;
    if (phase === 'write') {
      await runtime.initialize(options);
      agent.conversationTitle = mode + ' fixture';
      cm.addUserMessage('TRANSCRIPT-ONLY ' + mode);
      cm.addMessage({ role: 'assistant', content: 'early reply' });
      cm.addUserMessage('follow up');
      cm.applyCheckpoint(0, 2, 'MODEL-ONLY ' + mode);
      cm.addMessage({
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            id: 'tool-id',
            type: 'function',
            function: { name: 'readFile', arguments: '{"path":"fixture.txt"}' },
          },
        ],
      });
      cm.addMessage({ role: 'tool', tool_call_id: 'tool-id', content: 'preserved data' });
      cm.addMessage({ role: 'assistant', content: 'finished' });
      await agent.observeRuntimeContext();
      const tools = agent.getRuntimeToolSchemas();
      cm.setRealBasis(9876, 'fixture');
      const input = cm.getMessages();
      await agent.saveToHistory({ strict: true });
      saved[mode] = { id: agent.conversationId, tools, input, checkpoint: cm.checkpointCount };
      continue;
    }
    const old = saved[mode];
    const result = await runtime.openHistory(key, old.id);
    assert.ok(result.ok, result.error);
    const history = JSON.stringify(cm.getHistoryMessages());
    assert.match(history, /TRANSCRIPT-ONLY/);
    assert.doesNotMatch(history, /MODEL-ONLY/);
    if (phase === 'resume') {
      const input = cm.getMessages();
      assert.equal(cm.checkpointCount, old.checkpoint);
      assert.match(JSON.stringify(input), /MODEL-ONLY/);
      assert.doesNotMatch(JSON.stringify(input), /TRANSCRIPT-ONLY/);
      assert.deepEqual(
        JSON.parse(JSON.stringify(input)),
        old.input,
        mode + ' lost its working prefix',
      );
      assert.deepEqual(
        JSON.parse(JSON.stringify(agent.getRuntimeToolSchemas())),
        old.tools,
        mode + ' reordered tools',
      );
      cm.addUserMessage('next request');
      await agent.observeRuntimeContext();
      const next = cm.getMessages();
      assert.equal(next.length, input.length + 1, mode + ' added an extra user turn');
      assert.deepEqual(
        JSON.parse(JSON.stringify(next.slice(0, input.length))),
        old.input,
        mode + ' rewrote a previous request',
      );
      cm.clearWorkingContext();
      await agent.saveToHistory({ strict: true });
    } else {
      assert.equal(cm.messages.length, 0, mode + ' expanded an explicitly empty context');
      assert.equal(cm.checkpointCount, 0);
      assert.ok((await runtime.deleteHistory(mode, old.id, workspace)).ok);
    }
  }
  if (phase === 'write') fs.writeFileSync(file, JSON.stringify(saved));
}

if (process.argv[2] && process.env.CIBYP_TEST_CONTEXT_CHILD === '1') {
  stage(process.argv[2]).then(
    () => process.exit(0),
    (e) => {
      console.error(e);
      process.exit(1);
    },
  );
} else {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cibyp-context-restart-'));
  try {
    for (const name of ['data', 'workspace', 'documents']) fs.mkdirSync(path.join(dir, name));
    fs.writeFileSync(
      path.join(dir, 'data', 'settings.json'),
      JSON.stringify({
        onboardingCompleted: true,
        runtime: { location: 'host' },
        updates: { autoCheckEnabled: false },
        notifications: { enabled: false },
        voice: { wakeEnabled: false },
        automaticMemory: { enabled: false },
        decision: { enabled: false },
        codeMode: { lastWorkspace: path.join(dir, 'workspace') },
        llm: {
          provider: 'openai-compat',
          apiUrl: 'http://127.0.0.1:1/v1',
          apiKey: 'local-fixture',
          model: 'fixture',
          opencodeVersion: { version: '2.0.30', fetchedAt: Date.now() },
          streamResponses: false,
        },
      }),
    );
    for (const phase of ['write', 'resume', 'cleared']) {
      const child = spawnSync(process.execPath, [__filename, phase], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 60000,
        env: {
          ...process.env,
          CIBYP_TEST_CONTEXT_CHILD: '1',
          CIBYP_USER_DATA: dir,
          CIBYP_DOCUMENTS: path.join(dir, 'documents'),
          CIBYP_DISABLE_NATIVE_TRAY: '1',
        },
      });
      if (child.error) throw child.error;
      if (child.status !== 0) throw Error(phase + ' failed: ' + child.stderr.slice(-2800));
      console.log('[context-restart]', phase, 'PASS');
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4 });
  }
}

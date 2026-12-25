const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ContextManager } = require('../../src/renderer/js/context-manager');
function fixture(summarizeLLM) {
  const cm = new ContextManager(32768, { api: { summarizeLLM } });
  // ContextManager expects the host as its third constructor argument.
  cm.host = { api: { summarizeLLM } };
  cm.setSystemPrompt('stable system prefix');
  cm.addUserMessage('earlier request '.repeat(500));
  cm.addAssistantMessage('important implementation details '.repeat(500));
  cm.addUserMessage('current request');
  return cm;
}
function deferred() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
test('compaction reports live progress and savings, retains transcript and cache replay prefix', async () => {
  const wait = deferred();
  let replay;
  const cm = fixture((messages) => {
    replay = messages;
    return wait.promise;
  });
  const transcript = JSON.stringify(cm.getHistoryMessages());
  const prefix = cm.getMessages();
  const states = [];
  const pending = cm.summarizeWithLLM({ force: true, onProgress: (state) => states.push(state) });
  assert.equal(cm.getStats().compaction.phase, 'running');
  assert.deepEqual(replay.slice(0, -1), prefix.slice(0, replay.length - 1));
  const competing = await cm.summarizeWithLLM({ force: true });
  assert.equal(competing.skipped, true);
  assert.equal(cm.compactionState.phase, 'running');
  wait.resolve({
    ok: true,
    content: 'Retain the user requirement and the confirmed implementation details.',
  });
  assert.equal((await pending).ok, true);
  assert.equal(states.at(-1).phase, 'done');
  assert.ok(states.at(-1).afterTokens < states.at(-1).beforeTokens);
  assert.equal(JSON.stringify(cm.getHistoryMessages()), transcript);
  assert.equal(cm.messages.at(-1).content, 'current request');
});
test('manual compaction waits for complete tool batches and ignores synthetic user turns', async () => {
  let calls = 0;
  const cm = fixture((messages) => {
    calls++;
    assert.match(messages.at(-1).content, /keep tests/);
    assert.ok(!messages.some((m) => m.content === 'current request'));
    return { ok: true, content: 'Summary with tests.' };
  });
  cm.addAssistantMessage('', [{ id: 'left' }, { id: 'right' }]);
  cm.addToolResult('right', 'read', 'result');
  cm.addUserMessage('continue', { kind: 'context-update', source: 'goal-continuation' });
  const run = () => cm.summarizeWithLLM({ force: true, focus: 'keep tests' });
  assert.equal((await run()).skipped, true);
  assert.equal(calls, 0);
  cm.addToolResult('left', 'read', 'other');
  const recent = cm.messages.slice(2);
  assert.equal((await run()).ok, true);
  assert.deepEqual(cm.messages.slice(1), recent);
  assert.equal(cm.compactionState.summarizedCount, 2);
  assert.equal(cm.compactionState.retainedCount, recent.length);
  assert.equal((await run()).skipped, true);
  assert.equal(calls, 1);
});
test('failed or oversized summaries preserve every working message and expose an error', async () => {
  for (const response of [
    { ok: false, error: 'rate limited' },
    { ok: true, content: 'x'.repeat(100000) },
  ]) {
    let calls = 0;
    const cm = fixture(() => {
      calls++;
      return response;
    });
    const before = JSON.stringify(cm.getMessages());
    const result = await cm.summarizeWithLLM({ force: true, maxRetries: 1 });
    assert.equal(result.ok, false);
    assert.equal(calls, 2);
    assert.equal(cm.compactionState.phase, 'error');
    assert.equal(JSON.stringify(cm.getMessages()), before);
  }
});
test('discarded compaction cannot overwrite a reset or release a newer transaction', async () => {
  const waits = [deferred(), deferred()];
  let calls = 0;
  const cm = fixture(() => waits[calls++].promise);
  const old = cm.summarizeWithLLM({ force: true });
  cm.clearWorkingContext();
  cm.addUserMessage('new request '.repeat(500));
  cm.addAssistantMessage('new details '.repeat(500));
  cm.addUserMessage('new tail');
  const current = cm.summarizeWithLLM({ force: true });
  const currentId = cm.compactionLock.id;
  waits[0].resolve({ ok: true, content: 'obsolete summary' });
  assert.equal((await old).skipped, true);
  assert.equal(cm.compactionLock.id, currentId);
  assert.equal(cm._compactionInProgress, true);
  assert.equal(cm.compactionState.phase, 'running');
  assert.ok(cm.messages[0].content.startsWith('new request'));
  waits[1].resolve({ ok: true, content: 'new summary' });
  assert.equal((await current).ok, true);
  assert.ok(cm.messages[0].content.includes('new summary'));
  assert.equal(cm._compactionInProgress, false);
});
test('appends during a summary are preserved while a changed prefix cancels the summary', async () => {
  for (const reset of [false, true]) {
    const wait = deferred();
    const cm = fixture(() => wait.promise);
    const pending = cm.summarizeWithLLM({ force: true });
    if (reset) cm.loadFromHistory([{ role: 'user', content: 'replacement session' }]);
    else cm.addUserMessage('hot update while compacting');
    wait.resolve({ ok: true, content: 'small summary' });
    const result = await pending;
    assert.equal(result.skipped === true, reset);
    assert.equal(
      cm.messages.at(-1).content,
      reset ? 'replacement session' : 'hot update while compacting',
    );
  }
});
test('checkpoint overhead cannot increase the working context', async () => {
  const cm = fixture(() => ({ ok: true, content: 'short' }));
  cm.loadFromHistory([
    { role: 'user', content: 'tiny' },
    { role: 'assistant', content: 'small' },
    { role: 'user', content: 'tail' },
  ]);
  const before = cm.getTotalTokens();
  const result = await cm.summarizeWithLLM({ force: true, maxRetries: 0 });
  assert.equal(result.ok, false);
  assert.equal(cm.getTotalTokens(), before);
});

test('persisted summaries, independent tails and explicit cleared contexts restore without expanding the transcript', async () => {
  const cm = fixture(() => ({ ok: true, content: 'Persist these project constraints.' }));
  const history = cm.getHistoryMessages();
  await cm.summarizeWithLLM({ force: true });
  const payload = JSON.parse(
    JSON.stringify({ history: cm.getHistoryMessages(), state: cm.exportWorkingState() }),
  );
  const restored = new ContextManager(32768);
  restored.loadFromHistory(payload.history, payload.state);
  assert.deepEqual(restored.getMessages(), cm.getMessages());
  assert.deepEqual(restored.getHistoryMessages(), history);
  assert.equal(restored.compactionState.phase, 'done');
  assert.ok(
    restored.getTotalTokens() <
      history.reduce((total, message) => total + restored.estimateMessageTokens(message), 0),
  );
  const tailId = restored.messages.at(-1).metadata.messageId;
  assert.equal(restored.removeHistoryMessages([tailId]).retainedInSummary, false);
  assert.ok(!restored.getMessages().some((m) => m.metadata?.messageId === tailId));
  assert.ok(!restored.getHistoryMessages().some((m) => m.metadata?.messageId === tailId));
  const compactedId = history[0].metadata.messageId;
  const summary = restored.messages[0].content;
  assert.equal(restored.removeHistoryMessages([compactedId]).retainedInSummary, true);
  assert.equal(restored.messages[0].content, summary);
  restored.clearWorkingContext();
  const empty = JSON.parse(JSON.stringify(restored.exportWorkingState()));
  restored.loadFromHistory(restored.getHistoryMessages(), empty);
  assert.equal(restored.messages.length, 0);
  assert.ok(restored.getHistoryMessages().length > 0);
});

test('a single long tool loop after a checkpoint still compacts at a safe boundary at 99.8% and 100%', async () => {
  for (const used of [965525, 981723]) {
    const calls = [];
    const cm = new ContextManager(1000000);
    cm.host = {
      api: {
        summarizeLLM: (messages, options) => {
          calls.push({ messages, options });
          return { ok: true, content: 'Keep the project state, tests and remaining tasks.' };
        },
      },
    };
    cm.setSystemPrompt('stable system prefix');
    cm.setOutputReserve(32768);
    cm.addUserMessage('previous task');
    cm.applyCheckpoint(0, 1, 'the project is ready');
    cm.addUserMessage('this exact task stays active');
    const active = cm.messages.at(-1);
    for (let batch = 0; batch < 12; batch++) {
      cm.addAssistantMessage('', [{ id: 'a' + batch }, { id: 'b' + batch }]);
      cm.addToolResult('b' + batch, 'read', 'part '.repeat(5000));
      cm.addToolResult('a' + batch, 'read', 'file '.repeat(5000));
    }
    const history = cm.getHistoryMessages();
    cm.setRealBasis(used, 'fixture');
    assert.equal(cm.getStats().usageWithReserve, used === 965525 ? '99.8' : '100.0');
    const current = await cm.summarizeWithLLM();
    assert.equal(current.ok, true);
    assert.equal(current.skipped, undefined);
    assert.equal(calls.length, 1);
    assert.equal(Object.hasOwn(calls[0].options, 'max_tokens'), false);
    assert.ok(calls[0].messages.some((m) => m.role === 'tool'));
    assert.equal(cm.messages[0].metadata.kind, 'compaction-checkpoint');
    assert.equal(cm.messages[0].metadata.compactedIds.includes(active.metadata.messageId), false);
    assert.equal(cm.messages[1], active);
    assert.equal(cm.messages.filter((m) => m === active).length, 1);
    assert.equal(cm.messages[2].role, 'assistant');
    assert.equal(cm._analyzeToolPairing().pending.size, 0);
    assert.deepEqual(cm.getHistoryMessages(), history);
    assert.ok(cm.getStats().occupied < used);
  }
});

test('a provider-truncated summary never replaces complete messages, with or without a user limit', async () => {
  for (const maxTokens of [undefined, 1024]) {
    const cm = fixture((_, options) => {
      assert.equal(options.max_tokens, maxTokens);
      return { ok: true, content: 'partial', data: { choices: [{ finish_reason: 'length' }] } };
    });
    const before = cm.getMessages();
    const result = await cm.summarizeWithLLM({ maxTokens, force: true, maxRetries: 0 });
    assert.equal(result.ok, false);
    assert.match(result.error, /未生成完整/);
    assert.deepEqual(cm.getMessages(), before);
  }
});

test('memory on successive ordinary turns leaves previous wire messages in place, until a privacy revision', () => {
  const cm = new ContextManager(32768);
  cm.setSystemPrompt('stable header');
  cm.addUserMessage('first question');
  cm.setGoalRecall(false, 'a private fact', 'rev-1');
  const original = structuredClone(cm.getMessages());
  cm.addAssistantMessage('answer');
  cm.addUserMessage('second question');
  cm.setGoalRecall(false, 'another private fact', 'rev-1');
  cm.setGoalRecall(false, 'fluctuating score', 'rev-1');
  assert.deepEqual(cm.getMessages().slice(0, original.length), original);
  assert.match(cm.getMessages().at(-1).content, /another private fact/);
  assert.doesNotMatch(
    JSON.stringify([
      cm.getHistoryMessages(),
      cm.exportWorkingState(),
      cm.getReplayMessages(3, 'summary'),
    ]),
    /private fact/,
  );
  cm.setGoalRecall(false, '', 'rev-2');
  assert.doesNotMatch(JSON.stringify(cm.getMessages()), /private fact/);
});

test('consecutive serialized DeepSeek-compatible requests keep the admitted user turn and tool results byte-stable', () => {
  const { buildLLMRequest } = require('../../src/main/llm-providers');
  const { guardToolOutputs } = require('../../src/shared/tool-output-safety');
  const cm = new ContextManager(1000000);
  cm.setSystemPrompt('stable instructions');
  cm.setContextSource('todos', 'read');
  cm.addUserMessage('investigate this');
  cm.admitContextUpdates();
  cm.setGoalRecall(false, 'remember the project', 1);
  const tools = [
    {
      type: 'function',
      function: {
        name: 'read',
        description: 'Read a file',
        parameters: { type: 'object', properties: {} },
      },
    },
  ];
  const wire = () => {
    const messages = guardToolOutputs(cm.getMessages(), true).map(
      ({ metadata: _metadata, ...m }) => m,
    );
    const req = buildLLMRequest(
      {
        provider: 'openai-compat',
        apiUrl: 'https://example.invalid',
        model: 'deepseek-v4.1-flash',
      },
      { messages, tools },
    );
    return JSON.parse(JSON.stringify(req.body));
  };
  let prior = wire();
  for (let n = 0; n < 8; n++) {
    cm.addAssistantMessage('', [
      { id: 'call' + n, type: 'function', function: { name: 'read', arguments: '{}' } },
    ]);
    cm.addToolResult('call' + n, 'read', 'tool output ' + n);
    cm.setContextSource('todos', 'step ' + n);
    cm.admitContextUpdates();
    if (n === 4) cm.addUserMessage('follow up');
    cm.setGoalRecall(false, 'memory ' + n, 1);
    const next = wire();
    assert.equal(
      JSON.stringify(next.messages.slice(0, prior.messages.length)),
      JSON.stringify(prior.messages),
    );
    assert.deepEqual(next.tools, prior.tools);
    assert.equal(
      next.messages.findIndex((m) => m.content?.includes('investigate this')),
      1,
    );
    assert.equal(next.messages.filter((m) => m.role === 'tool').length, n + 1);
    assert.equal(next.messages.filter((m) => m.role === 'user').length, n < 4 ? 1 : 2);
    assert.match(
      next.messages.filter((m) => m.role === 'tool').at(-1).content,
      new RegExp('step ' + n),
    );
    prior = next;
  }
});

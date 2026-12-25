/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

// A transcript is the commit record for its independent, immutable model state.
// Write a new generation first, then atomically publish its ID in the transcript.
// A crash between the two writes leaves the previous pair readable. Readers do
// not follow file names from imported JSON or guess a generation from timestamps.
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { retention } = require('../../shared/reasoning');
const generation = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

function contextDirectory(file) {
  return path.join(path.dirname(file), '.contexts', path.basename(file, '.json'));
}

function writeJSON(fs, file, data) {
  const temporary = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temporary, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
    fs.renameSync(temporary, file);
  } catch (error) {
    try { fs.unlinkSync(temporary); } catch { /* already gone */ }
    throw error;
  }
}

function collect(fs, dir, keep) {
  try {
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.ctx') || !generation.test(name.slice(0, -4)) || name === keep) continue;
      fs.unlinkSync(path.join(dir, name));
    }
    if (!keep) fs.rmdirSync(dir);
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('[history] context cleanup:', error.message);
  }
}

function selfContained(state, messages) {
  if (![1, 2].includes(state?.version ?? 1) || !Array.isArray(state.entries))
    throw new Error('INVALID_WORKING_CONTEXT');
  let lookup;
  const entries = state.entries.map((entry) => {
    let message = entry?.message;
    if (!message && state.version !== 2 && entry?.historyId) {
      lookup ||= new Map(messages.map((m) => [m.metadata?.messageId, m]));
      message = lookup.get(entry.historyId);
    }
    if (!message || typeof message.role !== 'string') throw new Error('INVALID_CONTEXT_MESSAGE');
    return { message };
  });
  return { ...state, version: 2, entries };
}

function commit(fs, file, data, preserve) {
  const { workingContext, contextRef: _ignored, ...transcript } = data;
  if (!workingContext) {
    // Metadata-only writers must not downgrade a persisted conversation.
    if (fs.existsSync(file)) {
      const previous = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (previous.contextRef) transcript.contextRef = previous.contextRef;
      else if (previous.workingContext) transcript.workingContext = previous.workingContext;
    }
    writeJSON(fs, file, retention(transcript, preserve));
    return;
  }
  const state = selfContained(workingContext, transcript.messages || []);
  const dir = contextDirectory(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const id = randomUUID();
  const name = id + '.ctx';
  const snapshot = path.join(dir, name);
  writeJSON(fs, snapshot, retention(state, preserve));
  try {
    delete transcript.summaries;
    transcript.contextRef = id;
    writeJSON(fs, file, retention(transcript, preserve));
  } catch (error) {
    try { fs.unlinkSync(snapshot); } catch { /* cleaned on the next commit */ }
    throw error;
  }
  collect(fs, dir, name);
}

function load(fs, file, transcript) {
  if (!transcript) return transcript;
  if (!Object.hasOwn(transcript, 'contextRef')) return transcript;
  const { contextRef, ...data } = transcript;
  if (typeof contextRef !== 'string' || !generation.test(contextRef))
    throw new Error('INVALID_WORKING_CONTEXT_REFERENCE');
  // Never repopulate a cleared, compacted or edited context from the UI log.
  const state = JSON.parse(fs.readFileSync(path.join(contextDirectory(file), contextRef + '.ctx'), 'utf8'));
  if (state.version !== 2 || !Array.isArray(state.entries) ||
      state.entries.some((e) => typeof e?.message?.role !== 'string'))
    throw new Error('INVALID_WORKING_CONTEXT');
  return { ...data, workingContext: state };
}

function remove(fs, file) {
  fs.unlinkSync(file);
  collect(fs, contextDirectory(file));
}

module.exports = { commit, load, remove };

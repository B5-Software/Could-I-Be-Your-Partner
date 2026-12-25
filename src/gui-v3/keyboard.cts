/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { t: __i18nT } = require('../shared/i18n.cjs');
// Prefer the paged binary index (.idx) in-process so typing never spawns a
// second V8 isolate (which spikes +16 MiB and leaks ~8 MiB on Windows even
// after terminate). Only fall back to a short-lived child process if a legacy
// package lacks the .idx file and must inflate the full 56 MiB gzipped JSON.
const { fork } = require('node:child_process');
const path = require('node:path');
const { APP_ROOT } = require('../shared/repo-paths');
const fs = require('node:fs');
const { gunzipSync } = require('node:zlib');

const ROOTS: string[] = [
  APP_ROOT,
  process.env.CIBYP_PACKAGED_RESOURCES,
  ...['app.asar.unpacked', 'app'].map(
    (dir) =>
      process.env.CIBYP_PACKAGED_RESOURCES && path.join(process.env.CIBYP_PACKAGED_RESOURCES, dir),
  ),
].filter(Boolean) as string[];

function preferences(settings: Record<string, any> = {}) {
  return {
    enabled: !!settings.enabled,
    mode: ['en', 'de'].includes(settings.mode) ? settings.mode : 'zh',
    schema: ['xiaohe', 'zrm', 'ms'].includes(settings.schema) ? settings.schema : 'quanpin',
    fuzzyPinyin: settings.fuzzyPinyin !== false,
    userDict: settings.userDict !== false,
    candidateCount: Math.min(15, Math.max(3, Number(settings.candidateCount) || 9)),
    opacity: Math.min(1, Math.max(0.3, Number(settings.opacity) || 1)),
  };
}

function readDb(file?: string | null): string | null {
  if (file && fs.existsSync(file)) return fs.readFileSync(file, 'utf8');
  return null;
}

function findDictFile(mode: string): string | undefined {
  const name = mode === 'zh' ? 'ime-dict-zh.json.gz' : 'ime-dict-' + mode + '.js';
  return ROOTS.map((root) => path.join(root, 'assets', 'ime', name)).find((f) => fs.existsSync(f));
}

function canRunZhInProcess(): boolean {
  const dict = findDictFile('zh');
  if (!dict) return true; // Let in-process path surface the localized missing-dict error cleanly.
  const index = path.join(path.dirname(dict), 'ime-dict-zh.idx');
  return fs.existsSync(index);
}

function createImeSession(
  getDb: () => string | null | undefined,
  onSaveDb: (json: string | null) => void,
) {
  const ImeEngine = require('../renderer/js/oskey/ime-engine.js');
  const OskIme = require('../renderer/js/oskey/oskey-ime.js');
  let memory = getDb();
  const storage = {
    getItem: () => memory,
    removeItem: () => {
      memory = null;
      onSaveDb(null);
    },
    setItem: (_: unknown, json: string) => {
      memory = json;
      onSaveDb(json);
    },
  };
  const engine = new ImeEngine({ storage });
  const ime = new OskIme(engine);
  const loaded = new Set<string>();
  let target = -1;

  function load(mode: string, allowGzipFallback: boolean) {
    if (loaded.has(mode)) return;
    const dict = findDictFile(mode);
    if (!dict) throw Error(__i18nT('v3.bridge.783ee669'));
    if (mode === 'zh') {
      const index = path.join(path.dirname(dict), 'ime-dict-zh.idx');
      let paged: any;
      if (fs.existsSync(index)) {
        try {
          paged = require('./ime-index.cjs').openDictionary(index, fs.statSync(dict).size);
        } catch {
          if (!allowGzipFallback)
            throw Object.assign(Error('IME_INDEX_FALLBACK'), { fallback: true });
        }
      } else if (!allowGzipFallback) {
        throw Object.assign(Error('IME_INDEX_FALLBACK'), { fallback: true });
      }
      engine.initZh(paged || JSON.parse(gunzipSync(fs.readFileSync(dict)).toString('utf8')));
    } else {
      const source = fs.readFileSync(dict, 'utf8');
      const words = JSON.parse(source.slice(source.indexOf('['), source.lastIndexOf(']') + 1));
      if (mode === 'de') engine.initDe(words);
      else engine.initEn(words);
    }
    loaded.add(mode);
  }

  function apply(msg: Record<string, any>, allowGzipFallback = true) {
    const { action, config, token, key = '', index = 0 } = msg;
    if (action === 'status' || action === 'clear_db') {
      if (action === 'clear_db') {
        engine.clearUserDict();
        ime.reset();
      }
      return { type: 'ime_status', count: engine.getConfig().userWords };
    }
    const mode = ['en', 'de', 'zh'].includes(msg.mode) ? msg.mode : config.mode;
    if (target !== token || mode !== ime.mode || config.schema !== engine.config.schema) {
      target = token;
      ime.setMode(mode);
    }
    engine.configure(config);
    ime.setMaxCandidates(config.candidateCount);
    ime.shift = !!msg.shift;
    let text = '',
      erase = false,
      prefix = '';
    const choose = (n: number) => {
      if (mode === 'zh') {
        return ime.candidates.length ? ime.commitSelected(n) || '' : ime.commitBuffer();
      }
      prefix = ime.buffer;
      const word = ime.candidates[n]?.word || prefix;
      ime.reset();
      return word;
    };
    if (action === 'key' && mode === 'zh' && /^[a-zü]$/i.test(key) && !ime.shift)
      load(mode, allowGzipFallback);
    if (action === 'prefix' && mode !== 'zh') load(mode, allowGzipFallback);
    switch (action) {
      case 'key':
        if (ime.buffer && /^[1-9]$/.test(key) && Number(key) <= ime.candidates.length)
          text = choose(Number(key) - 1);
        else if (mode !== 'zh' || !ime.typeLetter(key)) text = ime.letterForInsert(key);
        break;
      case 'prefix':
        if (mode !== 'zh') ime.setLatinBuffer(String(msg.prefix || '').slice(-64));
        break;
      case 'backspace':
        if (mode === 'zh' && ime.hasComposition()) ime.backspace();
        else erase = true;
        break;
      case 'space':
      case 'enter':
        if (mode === 'zh' && ime.hasComposition()) {
          text = ime.shift && action === 'enter' ? ime.commitBuffer() : choose(ime.selected);
        } else {
          if (mode !== 'zh' && ime.buffer) text = choose(ime.selected);
          text += action === 'space' ? ' ' : '\n';
        }
        break;
      case 'choose':
        text = choose(index);
        break;
      case 'forget':
        ime.forgetCandidate(index);
        break;
      case 'previous':
        ime.prevPage();
        break;
      case 'next':
        ime.nextPage();
        break;
      case 'clear':
      case 'reset':
        ime.clearInput();
        break;
    }
    engine.userDb.flush();
    const state = ime.getState();
    return {
      type: 'ime_data',
      token,
      text,
      erase,
      prefix,
      latin: mode !== 'zh',
      keyboard: {
        page: state.page,
        pages: state.totalPages,
        preedit: state.preedit,
        selected: state.selected,
        prev: state.hasPrevPage,
        next: state.hasNextPage,
        words: state.candidates.map((c: any) => c.word),
        count: engine.getConfig().userWords,
      },
    };
  }

  function release() {
    loaded.clear();
    ime.reset();
    engine.releaseDictionaries();
  }

  return { apply, release };
}

function controller(write: (value: Record<string, any>) => void, profile?: string) {
  const file = profile && path.join(profile, 'data', 'v3-ime-userdb.json');
  let session: ReturnType<typeof createImeSession> | null = null;
  let child: import('node:child_process').ChildProcess | null = null;
  let config: ReturnType<typeof preferences> | undefined,
    lastConfig: string | undefined,
    database: string | null | undefined,
    idle: ReturnType<typeof setTimeout> | null | undefined;

  function saveDb(json: string | null) {
    database = json;
    if (!file) return;
    if (!json) return fs.rmSync(file, { force: true });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = file + '.' + process.pid + '.tmp';
    fs.writeFileSync(temp, json, { mode: 0o600 });
    fs.renameSync(temp, file);
  }

  function configure(settings: Record<string, any> = {}) {
    config = preferences(settings);
    const serialized = JSON.stringify(config);
    if (serialized === lastConfig) return;
    if (lastConfig && !config.enabled && JSON.parse(lastConfig).enabled) shutdown();
    lastConfig = serialized;
    write({ type: 'ime_config', config, ...(file ? { userDbPath: file } : {}) });
  }

  function armIdle(result: any) {
    if (result.type !== 'ime_data') return;
    clearTimeout(idle as NodeJS.Timeout | undefined);
    if (result.latin || (!result.keyboard?.preedit && !result.keyboard?.words?.length)) {
      idle = setTimeout(shutdown, 20000).unref();
    }
  }

  function shutdown() {
    clearTimeout(idle as NodeJS.Timeout | undefined);
    idle = null;
    if (session) {
      try {
        session.release();
      } catch {
        /* ignore */
      }
      session = null;
    }
    const current = child;
    child = null;
    if (file) database = undefined;
    if (current) {
      try {
        current.kill();
      } catch {
        /* ignore */
      }
    }
  }

  function sendToChild(payload: Record<string, any>) {
    if (!child) {
      if (database === undefined) database = readDb(file);
      const current = (child = fork(__filename, ['--ime-child'], {
        execArgv: ['--optimize-for-size', '--no-sparkplug'],
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        windowsHide: true,
      }));
      current.on('message', (result: any) => {
        if (child !== current) return;
        if (result.type === 'user_db') {
          try {
            saveDb(result.data);
          } catch (err) {
            write({ type: 'ime_error', text: String((err as Error).message || err) });
          }
          return;
        }
        armIdle(result);
        write(result);
      });
      current.on('error', (err: Error) => {
        if (child !== current) return;
        child = null;
        write({ type: 'ime_error', text: String(err.message || err) });
      });
      current.on('exit', () => {
        if (child === current) child = null;
      });
      current.unref();
      current.send({ type: 'init', database });
    }
    child!.send({ type: 'cmd', msg: payload });
  }

  function command(msg: Record<string, any>) {
    if (msg.action === 'close') return shutdown();
    if (!session && !child && ['status', 'clear_db'].includes(msg.action)) {
      try {
        if (msg.action === 'clear_db') saveDb(null);
        const data = JSON.parse((database === undefined ? readDb(file) : database) || '{}');
        const count = Object.values(data.entries || {}).reduce(
          (n: number, row: any) => n + Object.keys(row).length,
          0,
        );
        write({ type: 'ime_status', count });
      } catch (err) {
        write({ type: 'error', text: String((err as Error).message || err) });
      }
      return;
    }
    clearTimeout(idle as NodeJS.Timeout | undefined);
    const payload = { ...msg, config: config || preferences() };
    if (child || !canRunZhInProcess()) {
      if (session) {
        session.release();
        session = null;
      }
      sendToChild(payload);
      return;
    }
    if (!session) {
      if (database === undefined) database = readDb(file);
      session = createImeSession(
        () => database,
        (json) => saveDb(json),
      );
    }
    try {
      const result = session.apply(payload, false);
      armIdle(result);
      write(result);
    } catch (err) {
      if (err && (err as { fallback?: boolean }).fallback) {
        session.release();
        session = null;
        sendToChild(payload);
        return;
      }
      write({ type: 'ime_error', token: msg.token, text: String((err as Error).message || err) });
    }
  }

  return { command, configure, shutdown };
}

if (require.main === module && process.argv.includes('--ime-child') && process.send) {
  let session: ReturnType<typeof createImeSession> | null = null;
  process.on('message', (packet: any) => {
    if (packet?.type === 'init') {
      session = createImeSession(
        () => packet.database ?? null,
        (data) => process.send?.({ type: 'user_db', data }),
      );
      return;
    }
    if (packet?.type === 'cmd' && session) {
      try {
        process.send?.(session.apply(packet.msg, true));
      } catch (err) {
        process.send?.({
          type: 'ime_error',
          token: packet.msg?.token,
          text: String((err as Error).message || err),
        });
      }
    }
  });
  process.once('disconnect', () => process.exit(0));
} else {
  module.exports = { controller };
}

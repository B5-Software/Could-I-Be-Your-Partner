/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';

const fs = require('node:fs/promises') as typeof import('node:fs/promises');
const path = require('node:path') as typeof import('node:path');
const { createAppPaths } = require('./electron-shim') as {
  createAppPaths: () => { userData: string };
};

interface Preferences {
  thinkingExpanded: boolean;
}

interface PreferencesInput {
  thinkingExpanded?: unknown;
}

interface PreferencesStore {
  load(): Promise<Preferences>;
  save(preferences: PreferencesInput): Promise<void>;
}

function defaultPreferencesFile(): string {
  let directory: string;
  try {
    const electron = require('electron') as { app: { getPath(name: string): string } };
    directory = electron.app.getPath('userData');
  } catch {
    directory = createAppPaths().userData;
  }
  return path.join(directory, 'data', 'tui-preferences.json');
}

// Frontend preferences are deliberately separate from GUI/Agent settings.
function createPreferencesStore(file: string = defaultPreferencesFile()): PreferencesStore {
  let queue: Promise<void> = Promise.resolve();
  async function load(): Promise<Preferences> {
    try {
      const data: unknown = JSON.parse(await fs.readFile(file, 'utf8'));
      const thinkingExpanded =
        data != null &&
        typeof data === 'object' &&
        typeof (data as { thinkingExpanded?: unknown }).thinkingExpanded === 'boolean'
          ? (data as { thinkingExpanded: boolean }).thinkingExpanded
          : true;
      return { thinkingExpanded };
    } catch {
      return { thinkingExpanded: true };
    }
  }
  return {
    load,
    save(preferences) {
      const operation = queue
        .catch(() => {})
        .then(async () => {
          await fs.mkdir(path.dirname(file), { recursive: true });
          const temporary = file + '.' + process.pid + '.tmp';
          try {
            await fs.writeFile(
              temporary,
              JSON.stringify({ thinkingExpanded: Boolean(preferences.thinkingExpanded) }, null, 2) +
                '\n',
              'utf8',
            );
            await fs.rename(temporary, file);
          } finally {
            await fs.rm(temporary, { force: true });
          }
        });
      queue = operation;
      return operation;
    },
  };
}

export = { createPreferencesStore };

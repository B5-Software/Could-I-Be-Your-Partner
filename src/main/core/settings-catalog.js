/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const fs = require('node:fs');
const { srcPath } = require('../../shared/repo-paths');
const { FIELDS } = require('../services/settings-assistant');

const CATALOG_FILE = srcPath('shared', 'generated', 'settings-catalog.json');
const CATALOG_TTL_MS = 15000;
let cachedCatalog = null;
let cachedByPath = null;
let catalogExpiryTimer = null;

function readSettingsCatalog() {
  if (!cachedCatalog) {
    if (fs.existsSync(CATALOG_FILE)) {
      cachedCatalog = JSON.parse(fs.readFileSync(CATALOG_FILE, 'utf8'));
    } else {
      cachedCatalog = require('../../shared/generated/settings-catalog.json');
    }
    cachedByPath = null;
  }
  if (catalogExpiryTimer) clearTimeout(catalogExpiryTimer);
  catalogExpiryTimer = setTimeout(() => {
    cachedCatalog = null;
    cachedByPath = null;
    catalogExpiryTimer = null;
  }, CATALOG_TTL_MS);
  catalogExpiryTimer.unref?.();
  return cachedCatalog;
}

function getFieldByPath(catalog) {
  if (cachedByPath && cachedCatalog === catalog) return cachedByPath;
  const map = new Map();
  for (const row of catalog.fields || []) {
    if (row?.path && !map.has(row.path)) map.set(row.path, row);
  }
  if (cachedCatalog === catalog) cachedByPath = map;
  return map;
}

const safeByPath = new Map(FIELDS.map((row) => [row[0], row]));

const rootCategories = {
  aiPersona: 'ai',
  automaticMemory: 'automatic-memory',
  userProfile: 'user',
  llm: 'llm',
  agent: 'context',
  decision: 'decision',
  contextCompaction: 'context',
  toolExposure: 'context',
  budget: 'budget',
  runtime: 'runtime',
  terminal: 'terminal',
  theme: 'theme',
  tui: 'tui',
  webControl: 'webcontrol',
  webResearch: 'webresearch',
  voice: 'voice',
  notifications: 'notifications',
  imageGen: 'image',
  email: 'email',
  proxy: 'proxy',
  networkPrivacy: 'network-privacy',
  mcp: 'mcp',
  updates: 'updates',
  privacyProtection: 'privacy',
  sessions: 'sessions',
  sandbox: 'sandbox',
  approval: 'security',
  entropy: 'entropy',
  babe: 'babe',
  ime: 'osk',
  logging: 'logs',
  lean4: 'resources',
};
const title = (value) =>
  String(value)
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/_/g, ' ')
    .replace(/^./, (c) => c.toUpperCase());
function settingsCatalog(settings) {
  const catalog = readSettingsCatalog();
  const controlsByPath = getFieldByPath(catalog);
  const fields = [];
  function walk(object, prefix = '') {
    for (const [name, value] of Object.entries(object || {})) {
      if (['__proto__', 'constructor', 'prototype'].includes(name)) continue;
      if (!prefix && name === 'autoApproveSensitive') continue;
      const settingPath = prefix ? prefix + '.' + name : name;
      if (
        /usageHistory|dailyTokensUsed|dailyTokenDate|^toolAuthGranted|^codeMode|^onboarding|passwordHash|^webControl\.last/.test(
          settingPath,
        )
      )
        continue;
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        walk(value, settingPath);
        continue;
      }
      if (
        /usageHistory|dailyTokensUsed|dailyTokenDate|^toolAuthGranted|^codeMode|^onboarding/.test(
          settingPath,
        )
      )
        continue;
      const control = controlsByPath.get(settingPath);
      const safe = safeByPath.get(settingPath);
      const range = safe?.[4];
      fields.push({
        path: settingPath,
        label: control?.label || safe?.[3] || title(name),
        labels: control?.labels,
        category:
          control?.category || safe?.[1] || rootCategories[settingPath.split('.')[0]] || 'general',
        fieldId: control?.id,
        type:
          control?.type === 'checkbox' ? 'boolean' : Array.isArray(value) ? 'list' : typeof value,
        secret: /api.?key|password|secret|credential|cookie|private.?key|authorization/i.test(name),
        options:
          control?.options ||
          (Array.isArray(range) && typeof range[0] === 'string'
            ? range.map((value) => ({ value, label: value }))
            : undefined),
        min: Array.isArray(range) && typeof range[0] === 'number' ? range[0] : control?.min,
        max: Array.isArray(range) && typeof range[0] === 'number' ? range[1] : control?.max,
      });
    }
  }
  walk(settings);
  return { categories: [...catalog.categories, { id: 'general', label: '其他设置' }], fields };
}
module.exports = { settingsCatalog, readSettingsCatalog };

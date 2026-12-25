/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const { randomUUID } = require('node:crypto') as typeof import('node:crypto');
interface SkillStoreOptions {
  directory: string;
  load: (file: string, fallback: unknown) => unknown;
  save: (file: string, value: unknown) => unknown;
  changed?: () => unknown;
}
function createSkillStore({ directory, load, save, changed = () => {} }: SkillStoreOptions) {
  fs.mkdirSync(directory, { recursive: true });
  const file = (id: string): string => {
    if (!/^[A-Za-z0-9_-]{1,160}$/.test(id)) throw new TypeError('Invalid skill ID');
    return path.join(directory, id + '.json');
  };
  const validate = (value: unknown): void => {
    if (
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      Buffer.byteLength(JSON.stringify(value) as string) > 1024 * 1024
    )
      throw new TypeError('Invalid skill');
  };
  return {
    list(): unknown[] {
      return fs
        .readdirSync(directory)
        .filter((name) => name.endsWith('.json'))
        .map((name) => load(path.join(directory, name), {}));
    },
    create(value: unknown): Record<string, unknown> {
      validate(value);
      const skill = {
        ...(value as Record<string, unknown>),
        id: randomUUID(),
        createdAt: new Date().toISOString(),
      };
      save(file(skill.id), skill);
      changed();
      return skill;
    },
    update(
      id: string,
      patch: unknown,
    ): { ok: true; skill: Record<string, unknown> } | { ok: false; error: string } {
      validate(patch);
      const target = file(id),
        skill = load(target, null) as Record<string, unknown> | null;
      if (!skill) return { ok: false, error: 'Skill does not exist' };
      const updated = {
        ...skill,
        ...(patch as Record<string, unknown>),
        id,
        updatedAt: new Date().toISOString(),
      };
      save(target, updated);
      changed();
      return { ok: true, skill: updated };
    },
    remove(id: string): boolean {
      try {
        fs.unlinkSync(file(id));
        changed();
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
        throw error;
      }
    },
  };
}
export { createSkillStore };

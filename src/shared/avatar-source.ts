/* SPDX-License-Identifier: GPL-3.0-or-later */
(function () {
  'use strict';
  const root = globalThis as typeof globalThis & {
    location?: { protocol?: string };
    CibypAvatarSource?: unknown;
  };
  function resolve(value: unknown, protocol: string | undefined = root.location?.protocol): string {
    if (!value) return '';
    const source = String(value);
    if (/^(data:image\/|https?:\/\/)/i.test(source)) return source;
    if (protocol === 'http:' || protocol === 'https:')
      return '/api/avatar?' + new URLSearchParams({ source });
    if (/^file:\/\//i.test(source)) return source;
    return 'file://' + (source.startsWith('/') ? '' : '/') + source.replace(/\\/g, '/');
  }
  root.CibypAvatarSource = { resolve };
  if (typeof module === 'object' && module.exports) module.exports = { resolve };
})();

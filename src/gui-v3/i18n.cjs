/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

function dictionary(language) {
  if (language !== 'en' && language !== 'de') return null;
  const base = require('../shared/generated/gui-v3-i18n.json')[language];
  const additions = require('./translations.json');
  const index = language === 'en' ? 0 : 1;
  return Object.assign(Object.create(null), base, Object.fromEntries(
    Object.entries(additions).map(([source, pair]) => [source, pair[index]]),
  ));
}

// Only translate presentation metadata. Action IDs, inputs, file names,
// messages, titles supplied by users and all saved settings stay unchanged.
function createLocale(send) {
  let language = 'zh-CN';
  let strings;
  const translate = text => strings?.[text] || text;
  function setLanguage(value) {
    const next = ['en', 'de'].includes(value) ? value : 'zh-CN';
    if (next === language) return;
    language = next;
    strings = dictionary(language);
    send({ type: 'ui_locale', language, translations: strings || {} });
  }
  function labels(items) {
    for (const item of items || []) item.label = translate(item.label);
  }
  function write(frame) {
    if (strings) {
      if (frame.type === 'settings_data' || frame.type === 'form_open') {
        const form = frame.form || frame;
        labels(frame.categories);
        labels(form.fields);
        if (frame.form) {
          for (const key of ['title', 'subtitle', 'submit_label', 'secondary_label'])
            if (form[key]) form[key] = translate(form[key]);
        }
        for (const field of form.fields || []) {
          for (const key of ['section', 'help', 'placeholder'])
            if (field[key]) field[key] = translate(field[key]);
          if (field.path !== 'language') labels(field.options);
        }
      }
      if (frame.type === 'rich_section') {
        const section = frame.section;
        for (const key of ['title', 'subtitle', 'status', 'error', 'empty'])
          if (section[key]) section[key] = translate(section[key]);
        for (const list of [section.tabs, section.toolbar, section.kpis, section.chart?.segments]) labels(list);
        for (const ring of section.chart?.rings || []) ring.title = translate(ring.title);
        for (const row of section.rows || []) labels(row.actions);
      }
      if (['note', 'error', 'form_result'].includes(frame.type)) {
        for (const key of ['text', 'status', 'error']) if (frame[key]) frame[key] = translate(frame[key]);
      }
    }
    send(frame);
  }
  return { setLanguage, write, translate };
}

module.exports = { createLocale, dictionary };

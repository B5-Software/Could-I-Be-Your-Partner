/* SPDX-License-Identifier: GPL-3.0-or-later */
  let babeRelationshipView = null;
  let babeRelationshipEditing = false;
  const babeRelationText = value => typeof chatGPTText === 'function' ? chatGPTText(value) : value;
  const babeStages = { strangers: t('ui.tui.relationshipStage.strangers'), acquaintance: t('ui.tui.relationshipStage.acquaintance'), friends: t('ui.tui.relationshipStage.friends'), close: t('ui.tui.relationshipStage.close'), dating: t('ui.tui.relationshipStage.dating'), partner: t('ui.tui.relationshipStage.partner') };
  const babeMoods = { calm: t('v3.babe.defaultMood'), bright: t('v3.ui.7420513d'), touched: t('v3.ui.fde0b826'), unsettled: t('v3.ui.5276a1e2') };
  const babeMemoryKinds = { moment: t('v3.ui.e23cdc36'), promise: t('v3.ui.b480148b'), preference: t('v3.ui.4c2f37b5'), boundary: t('v3.ui.8f822073') };

  function babeRelationElement(tag, className, text) {
    const el = document.createElement(tag); if (className) el.className = className;
    if (text !== undefined) el.textContent = babeRelationText(text); return el;
  }
  function renderBabeRelationship(state) {
    if (!state) return;
    babeRelationshipView = state;
    const badge = document.getElementById('babe-relationship-stage');
    if (badge) badge.textContent = babeRelationText(state.ok ? babeStages[state.stage] : t('ui.tui.relationshipUnavailable'));
    const mood = document.getElementById('babe-relationship-mood');
    if (mood) mood.textContent = state.enabled ? babeRelationText(babeMoods[state.mood] || babeMoods.calm) : babeRelationText(t('v3.ui.ffb4d8c5'));
    if (state.metrics) updateBabeAffection(state.metrics.affection);
    if (babeRelationshipEditing) return;
    for (const id of ['babe-relationship-detail', 'setting-babe-relationship-detail']) {
      const root = document.getElementById(id); if (!root) continue;
      root.replaceChildren();
      if (!state.ok) { root.append(babeRelationElement('p', 'setting-hint', t('ui.tui.relationshipUnavailable'))); continue; }
      const summary = babeRelationElement('div', 'babe-relationship-summary');
      const heading = babeRelationElement('div');
      heading.append(babeRelationElement('span', 'babe-relationship-eyebrow', t('ui.tui.relationshipTitle')), babeRelationElement('h3', '', babeStages[state.stage]));
      const subtitle = babeRelationElement('p', 'setting-hint');
      subtitle.textContent = `${babeRelationText(t('v3.ui.105b00a9'))} ${state.daysTogether} · ${babeRelationText(babeMoods[state.mood] || babeMoods.calm)}`;
      heading.append(subtitle); summary.append(heading);
      const icon = babeRelationElement('i', 'fa-solid fa-heart'); icon.setAttribute('aria-hidden', 'true'); summary.append(icon); root.append(summary);
      const metrics = babeRelationElement('div', 'babe-relationship-metrics');
      for (const [key, label] of [['affection', t('v3.ui.5c8bf670')], ['trust', t('v3.ui.5d540fae')], ['familiarity', t('v3.ui.2dc2a01e')]]) {
        const card = babeRelationElement('div', 'babe-relationship-metric');
        const row = babeRelationElement('div'); row.append(babeRelationElement('span', '', label), babeRelationElement('strong', '', String(Math.round(state.metrics[key]))));
        const progress = document.createElement('progress'); progress.max = 100; progress.value = state.metrics[key]; progress.setAttribute('aria-label', babeRelationText(label));
        card.append(row, progress); metrics.append(card);
      }
      root.append(metrics);
      if (state.next?.stage) {
        const next = babeRelationElement('div', 'babe-relationship-next');
        next.append(babeRelationElement('strong', '', state.next.eligible ? t('v3.bridge.325e0459') : t('v3.bridge.5d428a46')));
        next.append(babeRelationElement('p', 'setting-hint', t('v3.ui.c16728eb')));
        root.append(next);
      }
      const milestones = babeRelationElement('div', 'babe-relationship-milestones');
      for (const milestone of state.milestones || []) {
        const chip = babeRelationElement('span', 'babe-relationship-chip');
        chip.textContent = `${babeRelationText(babeStages[milestone.kind])} · ${new Date(milestone.at).toLocaleDateString(i18nGetLanguage())}`;
        milestones.append(chip);
      }
      root.append(milestones, babeRelationElement('h4', '', t('v3.ui.2e9438c9')));
      if (!state.memories?.length) root.append(babeRelationElement('p', 'setting-hint', t('v3.ui.1f8479b9')));
      for (const memory of [...state.memories || []].reverse()) {
        const item = babeRelationElement('article', 'babe-relationship-memory');
        const label = babeRelationElement('span', 'babe-relationship-eyebrow', babeMemoryKinds[memory.kind]);
        const content = babeRelationElement('p'); content.textContent = memory.content;
        const actions = babeRelationElement('div', 'babe-relationship-memory-actions');
        const edit = babeRelationElement('button', 'btn-icon'); edit.type = 'button'; edit.title = babeRelationText(t('v3.bridge.a7f814c0')); edit.setAttribute('aria-label', edit.title); edit.innerHTML = '<i class="fa-solid fa-pen"></i>';
        const remove = babeRelationElement('button', 'btn-icon'); remove.type = 'button'; remove.title = babeRelationText(t('ui.mcp.remove')); remove.setAttribute('aria-label', remove.title); remove.innerHTML = '<i class="fa-solid fa-trash-can"></i>';
        edit.addEventListener('click', () => {
          if (babeRelationshipEditing) return; babeRelationshipEditing = true;
          const input = document.createElement('textarea'); input.value = memory.content; input.rows = 3; input.maxLength = 240; input.setAttribute('aria-label', babeRelationText(t('js.10relationship.a8a3c1ac')));
          content.replaceWith(input); actions.replaceChildren();
          const save = babeRelationElement('button', 'btn-primary', t('ui.common.save')); const cancel = babeRelationElement('button', 'btn-secondary', t('ui.camera.cancel'));
          cancel.addEventListener('click', () => { babeRelationshipEditing = false; renderBabeRelationship(babeRelationshipView); });
          save.addEventListener('click', async () => {
            save.disabled = true;
            try {
              const result = await window.api.babeRelationshipEdit({ revision: state.revision, id: memory.id, content: input.value });
              if (!result.ok) { window.showToast?.(babeRelationText(result.conflict ? t('js.10relationship.00094485') : t('js.10relationship.c2a58340')), 'warn'); return; }
              babeRelationshipEditing = false; renderBabeRelationship(result);
            } catch { window.showToast?.(babeRelationText(t('js.10relationship.c2a58340')), 'warn'); }
            finally { save.disabled = false; }
          });
          actions.append(cancel, save); input.focus();
        });
        remove.addEventListener('click', async () => {
          if (!await window.api.confirmSensitive(babeRelationText(t('js.10relationship.7568eeb1')))) return;
          const result = await window.api.babeRelationshipEdit({ revision: state.revision, id: memory.id, remove: true });
          if (!result.ok) window.showToast?.(babeRelationText(t('js.10relationship.00094485')), 'warn');
          await refreshBabeRelationshipPanel();
        });
        actions.append(edit, remove); item.append(label, content, actions); root.append(item);
      }
    }
  }
  async function refreshBabeRelationshipPanel() {
    try { renderBabeRelationship(await window.api.babeRelationshipGet()); }
    catch { renderBabeRelationship({ ok: false }); }
  }
  function loadBabeRelationshipSettings(settings) {
    const b = settings.babe || {}, relationship = b.relationship || {};
    for (const key of ['enabled', 'showMetrics']) { const el = document.querySelector(`[data-babe-relationship="${key}"]`); if (el) el.checked = relationship[key] !== false; }
    for (const key of ['pace', 'start']) { const el = document.querySelector(`[data-babe-relationship="${key}"]`); if (el) el.value = relationship[key] || (key === 'pace' ? 'natural' : 'gradual'); }
    const interests = document.getElementById('setting-babe-interests'); if (interests) interests.value = b.interests || '';
    const boundaries = document.getElementById('setting-babe-boundaries'); if (boundaries) boundaries.value = b.boundaries || '';
    document.querySelector('.babe-affection-bar')?.classList.toggle('hidden', relationship.showMetrics === false);
  }
  document.getElementById('btn-babe-relationship')?.addEventListener('click', async event => {
    const panel = document.getElementById('babe-relationship-panel'); panel.hidden = !panel.hidden;
    event.currentTarget.setAttribute('aria-expanded', String(!panel.hidden));
    if (!panel.hidden) await refreshBabeRelationshipPanel();
  });
  document.getElementById('btn-babe-relationship-close')?.addEventListener('click', () => {
    document.getElementById('babe-relationship-panel').hidden = true;
    const button = document.getElementById('btn-babe-relationship'); button.setAttribute('aria-expanded', 'false'); button.focus();
  });
  document.getElementById('btn-babe-relationship-reset')?.addEventListener('click', async () => {
    if (!await window.api.confirmSensitive(babeRelationText(t('js.10relationship.8b58aaa0')))) return;
    const result = await window.api.babeRelationshipEdit({ revision: babeRelationshipView?.revision, reset: true });
    if (!result.ok) window.showToast?.(babeRelationText(t('js.10relationship.00094485')), 'warn');
    await refreshBabeRelationshipPanel();
  });
  document.querySelectorAll('[data-babe-relationship]').forEach(input => input.addEventListener('change', async () => {
    const settings = await saveSettings({ babe: { relationship: { [input.dataset.babeRelationship]: input.type === 'checkbox' ? input.checked : input.value } } });
    loadBabeRelationshipSettings(settings); await refreshBabeRelationshipPanel();
  }));
  for (const key of ['interests', 'boundaries']) document.getElementById('setting-babe-' + key)?.addEventListener('change', async event => { await saveSettings({ babe: { [key]: event.target.value } }); });
  document.querySelectorAll('[data-babe-activity]').forEach(button => button.addEventListener('click', () => {
    const prompts = { date: t('v3.ui.573599a0'), game: t('v3.ui.8a685225'), goal: t('v3.ui.22456ffd') };
    const input = document.getElementById('babe-chat-input'); input.value = babeRelationText(prompts[button.dataset.babeActivity]); input.dispatchEvent(new Event('input', { bubbles: true })); input.focus();
  }));
  window.api.onBabeRelationshipChanged?.(state => renderBabeRelationship(state));
  window.api.onSettingsChanged?.(() => readSettings().then(loadBabeRelationshipSettings).catch(() => {}));
  window.addEventListener('languagechange', () => { if (babeRelationshipView) renderBabeRelationship(babeRelationshipView); });

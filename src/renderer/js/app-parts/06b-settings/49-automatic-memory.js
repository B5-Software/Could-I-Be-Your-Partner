/* SPDX-License-Identifier: GPL-3.0-or-later */
  let automaticMemoryState = { revision: 0, items: [] };
  let automaticMemoryLoad = 0;
  let automaticMemoryEditing = false;
  const automaticMemoryList = document.getElementById('automatic-memory-list');
  const automaticMemoryStatus = document.getElementById('automatic-memory-status');
  const automaticMemorySearch = document.getElementById('automatic-memory-search');
  const autoMemoryText = value => typeof chatGPTText === 'function' ? chatGPTText(value) : value;

  function loadAutomaticMemorySettings(settings) {
    document.querySelectorAll('[data-auto-memory]').forEach(input => {
      input.checked = settings.automaticMemory?.[input.dataset.autoMemory] !== false;
    });
  }

  async function refreshAutomaticMemory() {
    if (!automaticMemoryList || automaticMemoryEditing) return;
    const request = ++automaticMemoryLoad;
    try {
      const data = await window.api.automaticMemoryList(automaticMemorySearch.value);
      if (request !== automaticMemoryLoad || automaticMemoryEditing) return;
      automaticMemoryState = data;
      automaticMemoryStatus.textContent = autoMemoryText(data.error ? t('js.49automaticmemory.f27df137') : data.busy ? t('js.49automaticmemory.ea6565ac') : t('js.49automaticmemory.e5d043fb'));
      automaticMemoryList.replaceChildren();
      document.getElementById('automatic-memory-clear').disabled = !data.error && !data.items.length && !automaticMemorySearch.value;
      if (!data.items.length) {
        const empty = document.createElement('div'); empty.className = 'automatic-memory-empty';
        const icon = document.createElement('i'); icon.className = 'fa-solid fa-seedling'; icon.setAttribute('aria-hidden', 'true');
        const title = document.createElement('strong'); title.textContent = autoMemoryText(automaticMemorySearch.value ? t('js.49automaticmemory.98bd35ed') : t('js.49automaticmemory.9a16909b'));
        const hint = document.createElement('p'); hint.textContent = autoMemoryText(t('js.49automaticmemory.7569e0eb'));
        empty.append(icon, title, hint); automaticMemoryList.append(empty); return;
      }
      for (const item of data.items) {
        const card = document.createElement('article'); card.className = 'automatic-memory-item';
        const heading = document.createElement('div'); heading.className = 'automatic-memory-heading';
        const title = document.createElement('strong'); title.textContent = item.topic;
        const badge = document.createElement('span'); badge.className = 'automatic-memory-badge'; badge.textContent = autoMemoryText(item.scope === 'babe' ? t('js.49automaticmemory.7d06098f') : item.scope === 'global' ? t('js.49automaticmemory.bc236a1c') : t('js.49automaticmemory.4499f65a'));
        heading.append(title, badge);
        const content = document.createElement('p'); content.textContent = item.content;
        const footer = document.createElement('footer');
        const meta = document.createElement('span'); meta.textContent = [item.edited ? autoMemoryText(t('js.49automaticmemory.2824f0a5')) : autoMemoryText(t('js.49automaticmemory.ad4ae0e5')), new Date(item.updatedAt).toLocaleDateString(i18nGetLanguage())].join(' · ');
        meta.title = [item.workspace, item.evidence].filter(Boolean).join('\n');
        const actions = document.createElement('div');
        const edit = document.createElement('button'); edit.className = 'btn-icon'; edit.type = 'button'; edit.title = autoMemoryText(t('v3.bridge.a7f814c0')); edit.setAttribute('aria-label', edit.title); edit.innerHTML = '<i class="fa-solid fa-pen"></i>';
        const remove = document.createElement('button'); remove.className = 'btn-icon'; remove.type = 'button'; remove.title = autoMemoryText(t('ui.mcp.remove')); remove.setAttribute('aria-label', remove.title); remove.innerHTML = '<i class="fa-solid fa-trash-can"></i>';
        edit.addEventListener('click', () => {
          if (automaticMemoryEditing) return;
          automaticMemoryEditing = true;
          const textarea = document.createElement('textarea'); textarea.value = item.content; textarea.rows = 4; textarea.maxLength = 600; textarea.setAttribute('aria-label', autoMemoryText(t('v3.ui.f38608ee')));
          content.replaceWith(textarea); actions.replaceChildren();
          const save = document.createElement('button'); save.type = 'button'; save.className = 'btn-primary'; save.textContent = autoMemoryText(t('ui.common.save'));
          const cancel = document.createElement('button'); cancel.type = 'button'; cancel.className = 'btn-secondary'; cancel.textContent = autoMemoryText(t('ui.camera.cancel'));
          const close = () => { automaticMemoryEditing = false; refreshAutomaticMemory(); };
          cancel.addEventListener('click', close);
          save.addEventListener('click', async () => {
            if (!textarea.value.trim()) { textarea.focus(); return; }
            save.disabled = true;
            try {
              const result = await window.api.automaticMemoryEdit({ id: item.id, content: textarea.value, revision: automaticMemoryState.revision });
              if (result.ok) { close(); return; }
              if (result.conflict) automaticMemoryState.revision = (await window.api.automaticMemoryList()).revision;
              automaticMemoryStatus.textContent = autoMemoryText(result.conflict ? t('js.49automaticmemory.047f759e') : t('js.49automaticmemory.68ca66a5'));
            } catch { automaticMemoryStatus.textContent = autoMemoryText(t('js.49automaticmemory.f27df137')); }
            finally { save.disabled = false; }
          });
          textarea.addEventListener('keydown', event => { if (event.key === 'Escape') close(); });
          actions.append(cancel, save); textarea.focus();
        });
        remove.addEventListener('click', async () => {
          if (!await window.api.confirmSensitive(autoMemoryText(t('js.49automaticmemory.8199f473')))) return;
          remove.disabled = true;
          try {
            const result = await window.api.automaticMemoryRemove({ id: item.id, revision: automaticMemoryState.revision });
            await refreshAutomaticMemory();
            if (!result.ok) automaticMemoryStatus.textContent = autoMemoryText(t('js.49automaticmemory.047f759e'));
          } catch { automaticMemoryStatus.textContent = autoMemoryText(t('js.49automaticmemory.f27df137')); }
          finally { remove.disabled = false; }
        });
        actions.append(edit, remove); footer.append(meta, actions); card.append(heading, content, footer); automaticMemoryList.append(card);
      }
    } catch { automaticMemoryStatus.textContent = autoMemoryText(t('js.49automaticmemory.f27df137')); }
  }

  document.querySelectorAll('[data-auto-memory]').forEach(input => input.addEventListener('change', async () => {
    try { loadAutomaticMemorySettings(await saveSettings({ automaticMemory: { [input.dataset.autoMemory]: input.checked } })); }
    catch { input.checked = !input.checked; automaticMemoryStatus.textContent = autoMemoryText(t('js.49automaticmemory.f27df137')); }
  }));
  automaticMemorySearch?.addEventListener('input', () => refreshAutomaticMemory());
  document.getElementById('automatic-memory-refresh')?.addEventListener('click', () => refreshAutomaticMemory());
  document.getElementById('automatic-memory-clear')?.addEventListener('click', async () => {
    if (!await window.api.confirmSensitive(autoMemoryText(t('js.49automaticmemory.b76f1ffb')))) return;
    try {
      const result = await window.api.automaticMemoryRemove({ all: true, revision: automaticMemoryState.revision });
      await refreshAutomaticMemory();
      if (!result.ok) automaticMemoryStatus.textContent = autoMemoryText(t('js.49automaticmemory.047f759e'));
    } catch { automaticMemoryStatus.textContent = autoMemoryText(t('js.49automaticmemory.f27df137')); }
  });
  window.api.onAutomaticMemoryChanged?.(() => {
    if (document.querySelector('.settings-panel[data-tab="automatic-memory"].active')) refreshAutomaticMemory();
  });
  window.api.onSettingsChanged?.(() => readSettings().then(loadAutomaticMemorySettings).catch(() => {}));
  window.addEventListener('languagechange', () => {
    if (document.querySelector('.settings-panel[data-tab="automatic-memory"].active')) refreshAutomaticMemory();
  });

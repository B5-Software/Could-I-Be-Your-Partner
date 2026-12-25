  // ---- Skills Page ----
  async function importStandardSkillFile(skillMdPath) {
    const readResult = await window.api.readFile(skillMdPath);
    if (!readResult?.ok) return { ok: false, error: readResult?.error || t('js.03skillspage.e28b84d0') };

    const rootDir = getPathDirname(skillMdPath);
    const scripts = await collectSkillScripts(rootDir);
    const skillPayload = buildStandardSkillFromMarkdown(skillMdPath, readResult.content || '', scripts);

    const existing = await window.api.listSkills();
    const matched = (Array.isArray(existing) ? existing : []).find(s => String(s?.sourcePath || '') === String(skillMdPath));
    if (matched?.id) {
      const updated = await window.api.updateSkill(matched.id, skillPayload);
      if (updated?.ok === false) return { ok: false, error: updated.error || t('js.03skillspage.f4c543e7') };
      return { ok: true, mode: 'updated', name: skillPayload.name };
    }
    const created = await window.api.createSkill(skillPayload);
    if (!created) return { ok: false, error: t('js.03skillspage.8049bcd1') };
    return { ok: true, mode: 'created', name: skillPayload.name };
  }

  async function loadSkillsPage() {
    const list = document.getElementById('skills-list');
    const userSkills = await window.api.listSkills();
    // Merge bundled (built-in) skills with user skills.
    // User skills with the same name override bundled skills (matching agent behavior).
    let bundled = [];
    try {
      if (typeof BUNDLED_SKILLS !== 'undefined') bundled = BUNDLED_SKILLS || [];
    } catch { /* bundled-skills.js not loaded */ }
    const overriddenNames = new Set(userSkills.map(s => s.name));
    const visibleBundled = bundled.filter(s => !overriddenNames.has(s.name));
    const allSkills = [...visibleBundled, ...userSkills];

    if (allSkills.length === 0) {
      list.innerHTML = t('js.03skillspage.c83cd6f6');
      return;
    }
    list.innerHTML = allSkills.map(s => {
      const isBundled = !!s.bundled;
      const isOverriding = !isBundled && bundled.some(b => b.name === s.name);
      const iconClass = isBundled ? 'fa-shield-halved' : 'fa-lightbulb';
      const badgeHtml = isBundled
        ? t('js.03skillspage.4ac6cddf')
        : (isOverriding ? t('js.03skillspage.ccdd1123') : '');
      const actionsHtml = isBundled
        ? `<button class="btn-icon skill-view" data-id="${escapeHtml(s.id || '')}" title="${t('js.03skillspage.f007f322')}"><i class="fa-solid fa-eye"></i></button>`
        : `<button class="btn-icon skill-edit" data-id="${escapeHtml(s.id || '')}" title="${t('v3.bridge.a7f814c0')}"><i class="fa-solid fa-pen-to-square"></i></button>
           <button class="btn-icon skill-delete" data-id="${s.id}" title="${t('ui.mcp.remove')}"><i class="fa-solid fa-trash-can"></i></button>`;
      return `
      <div class="skill-card${isBundled ? ' skill-card-builtin' : ''}" data-id="${s.id}">
        <div class="skill-icon"><i class="fa-solid ${iconClass}"></i></div>
        <div class="skill-info">
          <div class="skill-name">${escapeHtml(s.name || '')} ${badgeHtml}</div>
          <div class="skill-desc">${escapeHtml(s.description || '')}</div>
          <div class="skill-meta">${escapeHtml(getSkillSummaryMeta(s))}</div>
        </div>
        <div class="skill-actions">${actionsHtml}</div>
      </div>`;
    }).join('');

    list.querySelectorAll('.skill-delete').forEach(btn => {
      btn.addEventListener('click', async () => {
        await window.api.deleteSkill(btn.dataset.id);
        if (typeof agent.refreshSkillsCatalog === 'function') await agent.refreshSkillsCatalog();
        agent.contextManager.setSystemPrompt(agent.getSystemPrompt());
        loadSkillsPage();
      });
    });

    list.querySelectorAll('.skill-edit').forEach(btn => {
      btn.addEventListener('click', () => {
        window.api.openSkillEditor({ id: btn.dataset.id });
      });
    });

    list.querySelectorAll('.skill-view').forEach(btn => {
      btn.addEventListener('click', () => {
        window.api.openSkillEditor({ id: btn.dataset.id, readonly: true });
      });
    });
  }

  // Skill Modal
  function _resetSkillModalEditable() {
    ['skill-name', 'skill-desc', 'skill-prompt'].forEach(fid => {
      const el = document.getElementById(fid);
      if (el) el.removeAttribute('readonly');
    });
    const saveBtn = document.getElementById('btn-save-skill');
    if (saveBtn) saveBtn.style.display = '';
  }
  document.getElementById('btn-add-skill').addEventListener('click', () => {
    window.api.openSkillEditor({});
  });

  document.getElementById('btn-close-skill-modal').addEventListener('click', () => {
    _resetSkillModalEditable();
    fadeOutHide(document.getElementById('skill-modal'));
  });

  document.getElementById('btn-cancel-skill').addEventListener('click', () => {
    _resetSkillModalEditable();
    fadeOutHide(document.getElementById('skill-modal'));
  });

  document.getElementById('btn-save-skill').addEventListener('click', async () => {
    const editId = document.getElementById('skill-edit-id').value;
    const name = document.getElementById('skill-name').value.trim();
    const description = document.getElementById('skill-desc').value.trim();
    const prompt = document.getElementById('skill-prompt').value.trim();
    if (!name) return;
    if (editId) {
      await window.api.updateSkill(editId, { name, description, prompt });
    } else {
      await window.api.createSkill({ name, description, prompt });
    }
    if (typeof agent.refreshSkillsCatalog === 'function') await agent.refreshSkillsCatalog();
    agent.contextManager.setSystemPrompt(agent.getSystemPrompt());
    _resetSkillModalEditable();
    fadeOutHide(document.getElementById('skill-modal'));
    document.getElementById('skill-name').value = '';
    document.getElementById('skill-desc').value = '';
    document.getElementById('skill-prompt').value = '';
    document.getElementById('skill-edit-id').value = '';
    loadSkillsPage();
  });

  const btnImportStandardSkill = document.getElementById('btn-import-standard-skill');
  if (btnImportStandardSkill) {
    btnImportStandardSkill.addEventListener('click', async () => {
      const selectResult = await window.api.openFileDialog({
        title: t('js.03skillspage.94509a7c'),
        multiple: true,
        filters: [{ name: 'Markdown', extensions: ['md', 'markdown'] }]
      });
      if (!selectResult?.ok || !Array.isArray(selectResult.paths) || selectResult.paths.length === 0) return;

      const resultLines = [];
      for (const skillPath of selectResult.paths) {
        try {
          const imported = await importStandardSkillFile(skillPath);
          if (imported.ok) {
            resultLines.push(`${imported.mode === 'updated' ? t('ui.settings.tabs.updates') : t('cad.imported')}${t('js.03skillspage.23579efd')}${imported.name}`);
          } else {
            resultLines.push(`${t('js.03skillspage.aeec838c')}${getPathBasename(skillPath)} (${imported.error || t('ui.tui.unknownError')})`);
          }
        } catch (e) {
          resultLines.push(t('js.03skillspage.df7677c4', { p0: getPathBasename(skillPath), p1: e.message }));
        }
      }

      if (typeof agent.refreshSkillsCatalog === 'function') await agent.refreshSkillsCatalog();
      agent.contextManager.setSystemPrompt(agent.getSystemPrompt());
      loadSkillsPage();
      addMessage('system', t('js.03skillspage.ed87a8df', { p0: resultLines.join('\n- ') }));
    });
  }

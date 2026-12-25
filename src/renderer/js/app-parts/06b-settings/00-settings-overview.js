  const SETTINGS_TABS = ["overview","llm","context","budget","wallet","decision","image","usage","ai","babe","user","automatic-memory","history-management","artifacts","theme","animations","fonts","tui","language","voice","ime","notifications","mcp","email","fedikitten","cibypim","webcontrol","devices","playwright","automation","plugins","terminal","sandbox","runtime","security","network","network-privacy","entropy","firmware","resources","environment","debug","logs","app-data","updates"];
  const settingsHelp = new Proxy({}, { get: (_, id) => SETTINGS_TABS.includes(String(id)) ? [t('ui.settingsOverviewTitle.' + String(id)), t('ui.settingsHelp.' + String(id)), t('ui.settingsKeywords.' + String(id))] : undefined });
  function refreshSettingsOverview(s) {
    const grid = document.getElementById('settings-overview-cards');
    if (!grid) return;
    const cards = window.settingsOverview(s, TokenPolicy, i18nGetLanguage(), t);
    grid.replaceChildren(...cards.map(([tab, icon, title, value]) => {
      const button = document.createElement('button'); button.type = 'button'; button.dataset.settingsOpen = tab;
      const symbol = document.createElement('i'); symbol.className = `fa-solid ${icon}`;
      const label = document.createElement('strong'); label.textContent = title;
      const detail = document.createElement('span'); detail.textContent = value;
      button.append(symbol, label, detail); return button;
    }));
  }
  window.refreshSettingsOverview = refreshSettingsOverview;
  window.addEventListener('languagechange', () => {
    if (document.getElementById('page-settings').classList.contains('active'))
      readSettings().then(refreshSettingsOverview).catch(console.error);
  });
  document.addEventListener('click', e => {
    const jump = e.target.closest('[data-settings-open]');
    if (jump) { window.navigatePage('settings'); window.activateSettingsTab(jump.dataset.settingsOpen); }
    const page = e.target.closest('[data-settings-page]');
    if (page) window.navigatePage(page.dataset.settingsPage);
  });
  // Invalid numeric values never reach an asynchronous change handler.
  document.addEventListener('change', e => {
    const field = e.target;
    if (!field.closest?.('#page-settings') || !field.matches('input[type="number"]')) return;
    if (field.value === '' && field.min === '0') field.value = '0';
    if (field.value === '' || !field.checkValidity()) {
      field.setAttribute('aria-invalid', 'true'); e.stopImmediatePropagation();
      const status = document.getElementById('settings-save-status');
      const { min, max } = field;
      status.dataset.state = 'error';
      status.textContent = min !== '' && max !== '' ? t('ui.settingsSearch.invalidRange', { min, max })
        : min !== '' ? t('ui.settingsSearch.invalidMin', { min })
        : t('ui.settingsSearch.invalid');
      field.reportValidity();
    } else field.removeAttribute('aria-invalid');
  }, true);

  // Register every category with accessible names, descriptions and keyboard navigation.
  Promise.resolve().then(() => {
    document.querySelectorAll('#page-settings .settings-panel').forEach(panel => {
      const tab = panel.dataset.tab;
      panel.id ||= 'settings-panel-' + tab;
      panel.setAttribute('role', 'tabpanel'); panel.setAttribute('aria-labelledby', 'settings-tab-' + tab);
      panel.inert = !panel.classList.contains('active'); panel.setAttribute('aria-hidden', String(panel.inert));
      const info = settingsHelp[tab];
      if (info && tab !== 'overview') {
        const intro = document.createElement('p'); intro.className = 'settings-section-intro'; intro.dataset.i18n = 'ui.settingsHelp.' + tab; intro.textContent = info[1]; panel.prepend(intro);
      }
      panel.querySelectorAll('.setting-item').forEach(item => {
        const label = item.querySelector('label');
        const controls = item.querySelectorAll('input, select, textarea');
        for (const control of controls) {
          if (controls.length === 1 && label && control.id) label.htmlFor = control.id;
          if (!control.hasAttribute('aria-label') && !control.labels?.length) control.setAttribute('aria-label', control.title || label?.textContent.trim() || control.placeholder || control.id || info?.[0] || tab);
        }
      });
      panel.querySelectorAll('input, select, textarea').forEach(control => {
        if (control.labels?.length || control.hasAttribute('aria-label')) return;
        const label = control.parentElement.querySelector(':scope > label');
        if (label && control.id) label.htmlFor = control.id;
        else control.setAttribute('aria-label', control.title || control.placeholder || control.id || info?.[0] || tab);
      });
      const button = document.querySelector('.settings-tab[data-tab="' + tab + '"]');
      if (button) {
        button.id = 'settings-tab-' + tab; button.setAttribute('role', 'tab'); button.setAttribute('aria-controls', panel.id);
        button.setAttribute('aria-selected', String(!panel.inert)); button.tabIndex = panel.inert ? -1 : 0;
      }
    });
    document.querySelector('.settings-tabs').setAttribute('role', 'tablist');
    document.querySelector('.settings-tabs').setAttribute('aria-label', t('ui.settingsOverview.tabsAriaLabel'));
    document.querySelector('.settings-tabs').addEventListener('keydown', e => {
      if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key) || !e.target.matches('.settings-tab')) return;
      const tabs = [...document.querySelectorAll('.settings-tab')].filter(el => !el.hidden && el.style.display !== 'none');
      const index = tabs.indexOf(e.target);
      const next = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : (index + (['ArrowDown', 'ArrowRight'].includes(e.key) ? 1 : -1) + tabs.length) % tabs.length;
      e.preventDefault(); tabs[next].click(); tabs[next].focus();
    });
    const fold = (element, title) => {
      if (!element || element.closest('details')) return;
      const details = document.createElement('details'); details.className = 'settings-advanced';
      const summary = document.createElement('summary'); summary.textContent = title;
      element.before(details); details.append(summary, element);
    };
    fold(document.getElementById('budget-pricing-list')?.closest('.settings-group'), t('ui.settingsOverview.foldPricing'));
    fold(document.getElementById('setting-budget-peak-enabled')?.closest('.settings-group'), t('ui.settingsOverview.foldPeak'));
    const resetGroup = document.getElementById('btn-reset-usage')?.closest('.settings-group');
    if (resetGroup) {
      const panel = resetGroup.closest('.settings-panel');
      fold(resetGroup, t('ui.settingsOverview.foldResetUsage'));
      panel.append(resetGroup.parentElement);
    }
    const compression = document.getElementById('setting-context-threshold')?.closest('.setting-item');
    if (compression) {
      fold(compression, t('ui.settingsOverview.foldCompression'));
      const details = compression.parentElement;
      for (const id of ['setting-context-retain', 'setting-context-retries', 'setting-context-max-tokens']) details.append(document.getElementById(id).closest('.setting-item'));
    }
    fold(document.getElementById('setting-llm-provider')?.closest('.settings-group'), t('ui.settingsOverview.foldDefaultLlm'));
    i18nApplyToDOM(document.getElementById('page-settings'));
  });

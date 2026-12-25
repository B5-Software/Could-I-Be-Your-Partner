  async function syncAboutVersion() {
    const el = document.getElementById('about-version');
    if (!el) return;
    try {
      const version = await window.api.getAppVersion();
      el.textContent = `v${version || '-'}`;
    } catch {
      // keep fallback text
    }
  }
  syncAboutVersion();
  window.api.codeOSSVersion().then(raw => {
    const el = document.getElementById('about-codeoss-version');
    if (!el) return;
    const version = typeof raw === 'string'
      ? raw.trim()
      : (raw && typeof raw === 'object' && typeof raw.version === 'string' ? raw.version.trim() : '');
    if (version) {
      el.textContent = `Code-OSS ${version}`;
      el.hidden = false;
    } else {
      el.textContent = '';
      el.hidden = true;
    }
  }).catch(() => {});

  function syncBuiltinToolCount() {
    const el = document.getElementById('about-builtins-count');
    if (!el) return;
    const count = Array.isArray(TOOL_DEFINITIONS) ? TOOL_DEFINITIONS.length : 0;
    el.textContent = t('js.06appmeta.72478b87', { p0: count });
  }
  syncBuiltinToolCount();

  // Init agent

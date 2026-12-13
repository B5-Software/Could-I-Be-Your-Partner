  // Serialize edits so rapid color changes cannot restore an older snapshot.
  let appearanceQueue = Promise.resolve();
  function updateAppearance(change) {
    const operation = appearanceQueue.catch(() => {}).then(async () => {
      const current = await readSettings();
      const theme = { ...current.theme };
      if (typeof change === 'function') await change(theme);
      else Object.assign(theme, change);
      await saveSettings({ theme });
      ThemeManager.apply(theme);
      return theme;
    });
    appearanceQueue = operation;
    return operation;
  }

  document.getElementById('setting-frontend').addEventListener('change', e => {
    updateAppearance({ frontend: e.target.value === 'v2' ? 'v2' : 'v1' })
      .catch(error => { console.error('Appearance:', error); showToast('保存失败', 'error'); });
  });
  document.getElementById('setting-content-width').addEventListener('input', e => {
    const contentWidth = Math.max(720, Math.min(1920, Number(e.target.value) || 1280));
    document.documentElement.style.setProperty('--chat-content-width', contentWidth + 'px');
    document.getElementById('setting-content-width-value').textContent = contentWidth + ' px';
  });
  document.getElementById('setting-content-width').addEventListener('change', e => {
    updateAppearance({contentWidth: Number(e.target.value)}).catch(error => showToast(error.message, 'error'));
  });
  document.getElementById('setting-ui-density').addEventListener('change', e => {
    updateAppearance({density: e.target.value}).catch(error => showToast(error.message, 'error'));
  });

  document.querySelectorAll('.theme-mode-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const mode = btn.dataset.mode;
      document.querySelectorAll('.theme-mode-btn').forEach(b => b.classList.toggle('active', b === btn));
      await updateAppearance(async theme => {
        const oldDark = await ThemeManager.getCurrentDarkMode(theme.mode);
        const newDark = await ThemeManager.getCurrentDarkMode(mode);
        theme.mode = mode;
        if (oldDark !== newDark || ThemeManager.isBackgroundDark(theme.backgroundColor) !== newDark) {
          const scheme = ThemeManager.getRandomScheme(newDark);
          theme.accentColor = scheme.accent;
          theme.backgroundColor = scheme.bg;
          document.getElementById('setting-accent-color').value = scheme.accent;
          document.getElementById('setting-bg-color').value = scheme.bg;
        }
      });
      updateColorSchemeVisibility();
    });
  });

  document.getElementById('setting-focus-outlines').addEventListener('change', e => {
    updateAppearance({ focusOutlines: e.target.checked }).catch(error => console.error('Appearance:', error));
  });

  for (const [id, presets, field] of [
    ['setting-accent-color', 'accent-presets', 'accentColor'],
    ['setting-bg-color', 'bg-presets', 'backgroundColor'],
  ]) {
    document.getElementById(id).addEventListener('input', e => {
      const color = e.target.value;
      updateAppearance({ [field]: color }).catch(error => console.error('Appearance:', error));
    });
    document.querySelectorAll('#' + presets + ' .color-dot').forEach(dot => {
      dot.addEventListener('click', async () => {
        document.getElementById(id).value = dot.dataset.color;
        await updateAppearance({ [field]: dot.dataset.color });
      });
    });
  }

  // 界面动效开关（主标签页切换动画）
  document.getElementById('setting-ui-animations').addEventListener('change', async (e) => {
    const s = await readSettings();
    s.animations = e.target.checked;
    document.documentElement.setAttribute('data-animations', s.animations === false ? 'off' : 'on');
    await saveSettings(s);
  });

  // 模态框动效开关（打开/关闭渐显渐隐）
  document.getElementById('setting-ui-modal-animations').addEventListener('change', async (e) => {
    const s = await readSettings();
    s.modalAnimations = e.target.checked;
    document.documentElement.setAttribute('data-modal-animations', s.modalAnimations === false ? 'off' : 'on');
    await saveSettings(s);
  });

  // Color schemes
  async function updateColorSchemeVisibility() {
    const s = await readSettings();
    const isDark = await ThemeManager.getCurrentDarkMode(s.theme.mode);
    document.querySelectorAll('.scheme-btn').forEach(btn => {
      const bgColor = btn.dataset.bg;
      const btnIsDark = ThemeManager.isBackgroundDark(bgColor);
      // 只显示当前深浅色系的配色
      if (btnIsDark === isDark) {
        btn.style.display = '';
      } else {
        btn.style.display = 'none';
      }
    });
  }

  document.querySelectorAll('.scheme-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const accent = btn.dataset.accent;
      const bg = btn.dataset.bg;
      document.getElementById('setting-accent-color').value = accent;
      document.getElementById('setting-bg-color').value = bg;
      await updateAppearance({ accentColor: accent, backgroundColor: bg });
    });
  });

  // ---- 自定义全局 CSS（主界面 / WebUI / 子窗口生效，始终排除 Splash）----
  (function initCustomGlobalCssControls() {
    const toggleEl = document.getElementById('setting-custom-css-enabled');
    const textareaEl = document.getElementById('setting-custom-css');
    const monacoHostEl = document.getElementById('custom-css-monaco-host');
    const applyBtn = document.getElementById('btn-custom-css-apply');
    const importBtn = document.getElementById('btn-custom-css-import');
    const exportBtn = document.getElementById('btn-custom-css-export');
    const resetBtn = document.getElementById('btn-custom-css-reset');
    const fileInputEl = document.getElementById('custom-css-file-input');
    const statusEl = document.getElementById('custom-css-status');
    if (!toggleEl || !textareaEl) return;

    const MAX_CUSTOM_CSS_BYTES = 200 * 1024;
    let monacoEditor = null;
    let monacoLoading = false;
    let syncingValue = false;

    const setStatus = (msg) => {
      if (statusEl) statusEl.textContent = msg || '';
    };

    const getEditorValue = () => (monacoEditor ? monacoEditor.getValue() : textareaEl.value);

    const setEditorValue = (val) => {
      const next = typeof val === 'string' ? val : '';
      syncingValue = true;
      try {
        textareaEl.value = next;
        if (monacoEditor && monacoEditor.getValue() !== next) {
          monacoEditor.setValue(next);
        }
      } finally {
        syncingValue = false;
      }
    };

    const syncMonacoTheme = () => {
      if (!monacoEditor || !window.monaco?.editor) return;
      const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
      window.monaco.editor.setTheme(isDark ? 'vs-dark' : 'vs');
    };

    const ensureMonacoCssEditor = () => {
      if (monacoEditor || monacoLoading || !monacoHostEl) return;
      monacoLoading = true;
      const mount = () => {
        try {
          if (typeof window.require !== 'function' || typeof window.require.config !== 'function') {
            monacoLoading = false;
            return;
          }
          const vsBase = new URL('../../../node_modules/monaco-editor/min/vs', location.href).href;
          window.require.config({ paths: { vs: vsBase } });
          window.MonacoEnvironment = {
            getWorkerUrl() {
              const workerMain = new URL('../../../node_modules/monaco-editor/min/vs/base/worker/workerMain.js', location.href).href;
              const blob = new Blob([
                `self.MonacoEnvironment = { baseUrl: ${JSON.stringify(vsBase)} };`,
                `importScripts(${JSON.stringify(workerMain)});`
              ], { type: 'application/javascript' });
              return URL.createObjectURL(blob);
            }
          };
          window.require(['vs/editor/editor.main'], () => {
            if (!window.monaco?.editor || monacoEditor) { monacoLoading = false; return; }
            const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
            monacoHostEl.hidden = false;
            textareaEl.style.display = 'none';
            monacoEditor = window.monaco.editor.create(monacoHostEl, {
              value: textareaEl.value || '',
              language: 'css',
              theme: isDark ? 'vs-dark' : 'vs',
              automaticLayout: true,
              minimap: { enabled: false },
              lineNumbers: 'on',
              fontSize: 12.5,
              tabSize: 2,
              wordWrap: 'on',
              scrollBeyondLastLine: false,
            });
            monacoEditor.onDidChangeModelContent(() => {
              if (syncingValue) return;
              textareaEl.value = monacoEditor.getValue();
            });
            monacoEditor.addCommand(
              window.monaco.KeyMod.CtrlCmd | window.monaco.KeyCode.KeyS,
              () => { applyCustomCss(true).catch(() => {}); }
            );
            monacoLoading = false;
          }, () => {
            monacoLoading = false;
          });
        } catch {
          monacoLoading = false;
        }
      };

      if (window.monaco?.editor) {
        mount();
        return;
      }
      if (typeof window.require === 'function' && typeof window.require.config === 'function') {
        mount();
        return;
      }
      const script = document.createElement('script');
      script.src = '../../../node_modules/monaco-editor/min/vs/loader.js';
      script.onload = mount;
      script.onerror = () => { monacoLoading = false; };
      document.head.appendChild(script);
    };

    const applyCustomCss = async (autoEnable = false) => {
      const raw = getEditorValue();
      if (raw.length > MAX_CUSTOM_CSS_BYTES) {
        const msg = t('ui.customCss.tooLarge', '自定义 CSS 超过 200 KB 上限');
        setStatus(msg);
        showToast?.(msg, 'error');
        return;
      }
      const enabled = autoEnable && raw.trim() ? true : toggleEl.checked;
      toggleEl.checked = enabled;
      await updateAppearance({ customCss: raw, customCssEnabled: enabled });
      if (typeof pushThemeToWebControl === 'function') pushThemeToWebControl();
      const msg = enabled
        ? t('ui.customCss.applied', '已应用并保存自定义全局 CSS')
        : t('ui.customCss.savedDisabled', '已保存（当前未启用）');
      setStatus(msg);
      showToast?.(msg, 'success');
    };

    toggleEl.addEventListener('change', () => {
      updateAppearance({
        customCss: getEditorValue().slice(0, MAX_CUSTOM_CSS_BYTES),
        customCssEnabled: toggleEl.checked,
      }).then(() => {
        if (typeof pushThemeToWebControl === 'function') pushThemeToWebControl();
        setStatus(toggleEl.checked ? t('ui.customCss.enabledStatus', '已启用自定义全局 CSS') : t('ui.customCss.disabledStatus', '已停用自定义全局 CSS'));
      }).catch((err) => showToast?.(err.message, 'error'));
    });

    applyBtn?.addEventListener('click', () => {
      applyCustomCss(true).catch((err) => showToast?.(err.message, 'error'));
    });

    textareaEl.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        applyCustomCss(true).catch(() => {});
      }
    });

    importBtn?.addEventListener('click', () => fileInputEl?.click());
    fileInputEl?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      try {
        const text = await file.text();
        if (text.length > MAX_CUSTOM_CSS_BYTES) {
          showToast?.(t('ui.customCss.tooLarge', '自定义 CSS 超过 200 KB 上限'), 'error');
          return;
        }
        setEditorValue(text);
        await applyCustomCss(true);
      } catch (err) {
        showToast?.(err?.message || '导入失败', 'error');
      }
    });

    exportBtn?.addEventListener('click', () => {
      const blob = new Blob([getEditorValue() || ''], { type: 'text/css;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'cibyp-custom.css';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setStatus(t('ui.customCss.exported', '已导出 cibyp-custom.css'));
    });

    resetBtn?.addEventListener('click', async () => {
      try {
        if (window.api?.resetCustomCss) {
          await window.api.resetCustomCss();
        }
        setEditorValue('');
        toggleEl.checked = false;
        await updateAppearance({ customCss: '', customCssEnabled: false });
        if (typeof pushThemeToWebControl === 'function') pushThemeToWebControl();
        const msg = t('ui.customCss.resetDone', '已恢复默认 CSS');
        setStatus(msg);
        showToast?.(msg, 'success');
      } catch (err) {
        showToast?.(err?.message || '恢复失败', 'error');
      }
    });

    window.addEventListener('cibyp:custom-css-applied', (ev) => {
      const detail = ev?.detail || {};
      if (typeof detail.customCss === 'string' && !monacoEditor?.hasTextFocus?.()) {
        if (document.activeElement !== textareaEl) setEditorValue(detail.customCss);
      }
      syncMonacoTheme();
    });

    window.addEventListener('cibyp:settings-tab', (ev) => {
      if (ev?.detail?.tab === 'theme') {
        ensureMonacoCssEditor();
        setTimeout(() => monacoEditor?.layout?.(), 60);
      }
    });
  })();

  // Password toggle
  document.querySelectorAll('.btn-toggle-pwd').forEach(btn => {
    btn.addEventListener('click', () => {
      const target = document.getElementById(btn.dataset.target);
      if (target.type === 'password') {
        target.type = 'text';
        btn.innerHTML = '<i class="fa-solid fa-eye-slash"></i>';
      } else {
        target.type = 'password';
        btn.innerHTML = '<i class="fa-solid fa-eye"></i>';
      }
    });
  });

  // Auto-approve toggle

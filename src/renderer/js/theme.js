/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * This file is part of Could I Be Your Partner.
 */

// Theme Manager
const ThemeManager = {
  // Electron/WebUI hosts only V1 (tabs) and V2 (sidebar). V3 is the standalone pure-Rust native GUI.
  resolveFrontend(value) {
    return value === 'v2' || value === 'v3' ? 'v2' : 'v1';
  },
  // 浅色系配色方案
  lightSchemes: [
    { accent: '#4f8cff', bg: '#f5f7fa', get name() { return t('html.index.0e706cd0'); } },
    { accent: '#00b894', bg: '#f0fff4', get name() { return t('html.index.a857c71f'); } },
    { accent: '#0984e3', bg: '#f0f5ff', get name() { return t('html.index.b247c3e6'); } },
    { accent: '#e17055', bg: '#fff5f5', get name() { return t('html.index.8453f892'); } },
    { accent: '#00cec9', bg: '#f0fffe', get name() { return t('html.index.41565a1a'); } },
    { accent: '#6c5ce7', bg: '#f4f1ff', get name() { return t('html.index.2d35dde2'); } },
    { accent: '#fd79a8', bg: '#fff0f6', get name() { return t('html.index.42b4412e'); } },
    { accent: '#e84393', bg: '#fff0f8', get name() { return t('html.index.62e267b9'); } },
    { accent: '#2d98da', bg: '#f1f8ff', get name() { return t('html.index.f33402f2'); } },
    { accent: '#20bf6b', bg: '#f1fff7', get name() { return t('html.index.dda9fae1'); } },
    { accent: '#f7b731', bg: '#fff9e6', get name() { return t('html.index.56bd4e53'); } },
    { accent: '#eb3b5a', bg: '#fff1f2', get name() { return t('html.index.bcf527c0'); } },
    { accent: '#0fb9b1', bg: '#f0fffc', get name() { return t('html.index.5a56888a'); } },
    { accent: '#3867d6', bg: '#f0f5ff', get name() { return t('html.index.8a62a45e'); } },
    { accent: '#8854d0', bg: '#f6f0ff', get name() { return t('html.index.602f9d7b'); } },
    { accent: '#fa8231', bg: '#fff3e6', get name() { return t('html.index.6926f00a'); } },
    { accent: '#26de81', bg: '#effff5', get name() { return t('html.index.b2a76ee2'); } },
    { accent: '#45aaf2', bg: '#eef7ff', get name() { return t('html.index.1688346f'); } },
    { accent: '#a55eea', bg: '#f7f0ff', get name() { return t('html.index.8a449247'); } },
    { accent: '#2bcbba', bg: '#eefdfc', get name() { return t('html.index.a5d7933f'); } },
    { accent: '#fed330', bg: '#fffbe6', get name() { return t('html.index.3a0ccdc4'); } },
    { accent: '#fd9644', bg: '#fff2e6', get name() { return t('html.index.bf0ec9a8'); } },
    { accent: '#4b7bec', bg: '#edf2ff', get name() { return t('html.index.92cb2809'); } },
    { accent: '#fc5c65', bg: '#fff0f1', get name() { return t('html.index.cc49cf84'); } },
    { accent: '#2ecc71', bg: '#f2fff7', get name() { return t('html.index.1a7064a9'); } },
    { accent: '#9b59b6', bg: '#f9f1ff', get name() { return t('html.index.0e9114f4'); } },
    { accent: '#16a085', bg: '#eefdf8', get name() { return t('html.index.09227e66'); } },
    { accent: '#e67e22', bg: '#fff3e9', get name() { return t('html.index.6d5d8f8d'); } },
    { accent: '#e74c3c', bg: '#fff0ed', get name() { return t('html.index.b84ed60c'); } },
    { accent: '#1abc9c', bg: '#f0fffb', get name() { return t('html.index.2c0813d1'); } },
    { accent: '#34495e', bg: '#f4f6f8', get name() { return t('html.index.e6dc1c0f'); } }
  ],
  
  // 深色系配色方案
  darkSchemes: [
    { accent: '#e84393', bg: '#16213e', get name() { return t('html.index.82e3f1cd'); } },
    { accent: '#00cec9', bg: '#0f1c1c', get name() { return t('html.index.499e5a57'); } },
    { accent: '#6c5ce7', bg: '#1b1433', get name() { return t('html.index.3f8b3593'); } },
    { accent: '#fd79a8', bg: '#2a0f1f', get name() { return t('html.index.97278cc7'); } },
    { accent: '#0984e3', bg: '#0b1b2e', get name() { return t('html.index.69485987'); } },
    { accent: '#00b894', bg: '#0f2621', get name() { return t('html.index.da1aa454'); } },
    { accent: '#f7b731', bg: '#2a2312', get name() { return t('html.index.c7898761'); } },
    { accent: '#eb3b5a', bg: '#2a1015', get name() { return t('html.index.adb29104'); } },
    { accent: '#2d98da', bg: '#101b24', get name() { return t('html.index.657581e3'); } },
    { accent: '#20bf6b', bg: '#0f2419', get name() { return t('html.index.a46e3c6d'); } },
    { accent: '#fa8231', bg: '#2b1a0b', get name() { return t('html.index.0fb72548'); } },
    { accent: '#8854d0', bg: '#1a1230', get name() { return t('html.index.b0d25ec4'); } },
    { accent: '#a55eea', bg: '#1d0f2e', get name() { return t('html.index.6f979283'); } },
    { accent: '#3867d6', bg: '#0f1626', get name() { return t('html.index.a954722a'); } },
    { accent: '#2bcbba', bg: '#0f1c1a', get name() { return t('html.index.c683886f'); } },
    { accent: '#fed330', bg: '#2a2212', get name() { return t('html.index.0a990c1e'); } },
    { accent: '#fd9644', bg: '#2b1c12', get name() { return t('html.index.e6d72b69'); } },
    { accent: '#4b7bec', bg: '#121a2b', get name() { return t('html.index.57270ec5'); } },
    { accent: '#fc5c65', bg: '#2b1315', get name() { return t('html.index.f1553b8b'); } },
    { accent: '#1abc9c', bg: '#0f1f1c', get name() { return t('html.index.43333d8e'); } },
    { accent: '#2ecc71', bg: '#0f2015', get name() { return t('html.index.951c8a05'); } },
    { accent: '#9b59b6', bg: '#1b1026', get name() { return t('html.index.298989cd'); } },
    { accent: '#16a085', bg: '#0d1f1b', get name() { return t('html.index.6e65b920'); } },
    { accent: '#e67e22', bg: '#2b1b10', get name() { return t('html.index.14c5eb1b'); } },
    { accent: '#e74c3c', bg: '#2a1210', get name() { return t('html.index.0ce387c0'); } },
    { accent: '#34495e', bg: '#11161c', get name() { return t('html.index.834cb915'); } },
    { accent: '#7f8c8d', bg: '#151a1b', get name() { return t('html.index.aaa2e743'); } },
    { accent: '#f39c12', bg: '#2a1f0f', get name() { return t('html.index.eba59270'); } },
    { accent: '#c0392b', bg: '#220d0a', get name() { return t('html.index.1680c48e'); } },
    { accent: '#2980b9', bg: '#0d1720', get name() { return t('html.index.a04cc464'); } },
    { accent: '#27ae60', bg: '#0c1b12', get name() { return t('html.index.a85be9d2'); } },
    { accent: '#8e44ad', bg: '#170f24', get name() { return t('html.index.d34db211'); } }
  ],

  async init() {
    const settings = await window.api.getSettings();
    
    // 界面动效开关：关闭时主标签页切换无动画（设置页「动效」）
    document.documentElement.setAttribute('data-animations', settings.animations === false ? 'off' : 'on');
    // 模态框动效开关：关闭时模态框打开/关闭瞬时切换（设置页「动效」）
    document.documentElement.setAttribute('data-modal-animations', settings.modalAnimations === false ? 'off' : 'on');
    
    // 首次启动检测：如果配色是默认值，随机应用一套配色
    const isFirstRun = settings.theme.accentColor === '#4f8cff' && settings.theme.backgroundColor === '#f5f7fa';
    if (isFirstRun) {
      const isDark = await this.getCurrentDarkMode(settings.theme.mode);
      const scheme = this.getRandomScheme(isDark);
      settings.theme.accentColor = scheme.accent;
      settings.theme.backgroundColor = scheme.bg;
      await window.api.setSettings(settings);
    }
    
    const queryFe = (() => {
      try {
        const val = new URLSearchParams(window.location.search).get('frontend');
        return val === 'v1' || val === 'v2' ? val : '';
      } catch {
        return '';
      }
    })();
    this.frontendOverride = queryFe || null;
    this.systemDark = await this.getCurrentDarkMode('system');
    this.apply(settings.theme);
    window.api.onFrontendOverride?.((fe) => {
      if (fe === 'v1' || fe === 'v2') {
        this.frontendOverride = fe;
        if (this.activeTheme) this.apply(this.activeTheme);
      }
    });
    window.api.onSettingsChanged?.((next) => {
      if (next.theme) this.apply(next.theme);
      if (next.animations !== undefined) document.documentElement.setAttribute('data-animations', next.animations === false ? 'off' : 'on');
      if (next.modalAnimations !== undefined) document.documentElement.setAttribute('data-modal-animations', next.modalAnimations === false ? 'off' : 'on');
    });
    window.api.onThemeChanged(({ shouldUseDarkColors }) => {
      this.systemDark = shouldUseDarkColors;
      if (this.activeTheme?.mode === 'system') this.apply(this.activeTheme);
    });
  },

  async getCurrentDarkMode(mode) {
    if (mode === 'dark') return true;
    if (mode === 'light') return false;
    const { shouldUseDarkColors } = await window.api.getTheme();
    return shouldUseDarkColors;
  },

  isBackgroundDark(bgColor) {
    const r = parseInt(bgColor.slice(1, 3), 16);
    const g = parseInt(bgColor.slice(3, 5), 16);
    const b = parseInt(bgColor.slice(5, 7), 16);
    const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    return luminance < 0.5;
  },

  getRandomScheme(isDark) {
    const schemes = isDark ? this.darkSchemes : this.lightSchemes;
    return schemes[Math.floor(Math.random() * schemes.length)];
  },

  // Keep the user's stored background for the next switch back to its palette.
  applyPalette(theme) {
    const dark = theme.mode === 'system' ? this.systemDark : theme.mode === 'dark';
    const root = document.documentElement;
    root.dataset.theme = dark ? 'dark' : 'light';
    const validColor = color => /^#[0-9a-f]{6}$/i.test(color);
    const rgb = color => color.slice(1).match(/../g).map(hex => parseInt(hex, 16));
    const shift = (channels, delta) => channels.map(c => Math.max(0, Math.min(255, c + delta)));
    const set = (name, value) => root.style.setProperty(name, value);
    const bg = validColor(theme.backgroundColor) && this.isBackgroundDark(theme.backgroundColor) === dark
      ? theme.backgroundColor : dark ? '#181a20' : '#f5f7fa';
    const base = rgb(bg);
    const surface = shift(base, dark ? 20 : -10);
    set('--bg-primary', bg);
    set('--bg-secondary', `rgb(${surface.join(', ')})`);
    set('--bg-tertiary', `rgb(${shift(base, dark ? 30 : -20).join(', ')})`);
    set('--bg-hover', `rgb(${shift(base, dark ? 40 : -5).join(', ')})`);
    const picker = document.getElementById('setting-bg-color');
    if (picker && picker !== document.activeElement) picker.value = bg;

    // Brighten low-contrast accents only for display on dark surfaces.
    const accent = validColor(theme.accentColor) ? theme.accentColor : '#4f8cff';
    const original = rgb(accent);
    let channels = original;
    if (dark) {
      const luminance = values => values.reduce((sum, value, i) => {
        const c = value / 255;
        return sum + [0.2126, 0.7152, 0.0722][i] * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
      }, 0);
      const target = Math.min(0.85, 4.5 * (luminance(surface) + 0.05) - 0.05);
      for (let i = 1; i <= 20 && luminance(channels) < target; i++) {
        channels = original.map(c => Math.round(c + (255 - c) * i / 20));
      }
    }
    set('--accent', channels === original ? accent : `rgb(${channels.join(', ')})`);
    set('--accent-light', `rgb(${shift(channels, 40).join(', ')})`);
    set('--accent-dark', `rgb(${shift(channels, -30).join(', ')})`);
    set('--accent-bg', `rgba(${channels.join(', ')}, ${dark ? 0.12 : 0.08})`);
    set('--accent-bg-hover', `rgba(${channels.join(', ')}, ${dark ? 0.19 : 0.14})`);
    set('--accent-rgb', channels.join(','));
  },

  apply(theme) {
    this.activeTheme = theme;
    this.applyPalette(theme);
    const requested = this.frontendOverride || theme.frontend;
    const frontend = this.resolveFrontend(requested);
    document.documentElement.dataset.frontend = frontend;
    document.documentElement.dataset.shellLayout = frontend === 'v1' ? 'tabs' : 'sidebar';
    const contentWidth = Math.max(720, Math.min(1920, Number(theme.contentWidth) || 1280));
    document.documentElement.style.setProperty('--chat-content-width', contentWidth + 'px');
    document.documentElement.dataset.density = ['compact', 'comfortable', 'spacious'].includes(theme.density) ? theme.density : 'compact';
    const widthControl = document.getElementById('setting-content-width');
    if (widthControl && document.activeElement !== widthControl) widthControl.value = contentWidth;
    const widthOutput = document.getElementById('setting-content-width-value');
    if (widthOutput) widthOutput.textContent = contentWidth + ' px';
    const densityControl = document.getElementById('setting-ui-density');
    if (densityControl) densityControl.value = document.documentElement.dataset.density;
    try { localStorage.setItem('cibyp.frontend', frontend); } catch {}
    const selector = document.getElementById('setting-frontend');
    if (selector) {
      const targetValue = this.frontendOverride || theme.frontend;
      const hasOpt = Array.from(selector.options).some((opt) => opt.value === targetValue && !opt.hidden);
      selector.value = hasOpt ? targetValue : this.resolveFrontend(targetValue);
    }
    window.dispatchEvent(new CustomEvent('cibyp:appearance-changed', { detail: { frontend } }));
    document.documentElement.dataset.focusOutlines = theme.focusOutlines === false ? 'off' : 'on';
    

    // Apply custom global CSS (never runs on Splash; always appended last in <head>)
    this.applyCustomCss(theme);
  },

  applyCustomCss(theme) {
    const id = 'cibyp-custom-global-css';
    const enabled = !!(theme && theme.customCssEnabled);
    const css = enabled && typeof theme.customCss === 'string' ? theme.customCss.slice(0, 200 * 1024) : '';
    let styleEl = document.getElementById(id);
    if (css.trim()) {
      if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.id = id;
        styleEl.setAttribute('data-custom-global-css', '1');
      }
      styleEl.textContent = css;
      // Keep at the end of <head> so custom rules override built-in stylesheets cleanly
      document.head.appendChild(styleEl);
    } else if (styleEl) {
      styleEl.remove();
    }
    const enabledEl = document.getElementById('setting-custom-css-enabled');
    if (enabledEl && document.activeElement !== enabledEl) {
      enabledEl.checked = enabled;
    }
    const cssInput = document.getElementById('setting-custom-css');
    if (cssInput && document.activeElement !== cssInput && typeof theme?.customCss === 'string') {
      if (cssInput.value !== theme.customCss) cssInput.value = theme.customCss;
    }
    window.dispatchEvent(new CustomEvent('cibyp:custom-css-applied', {
      detail: { enabled, customCss: typeof theme?.customCss === 'string' ? theme.customCss : '' }
    }));
  }
};

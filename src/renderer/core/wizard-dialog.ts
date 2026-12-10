/* SPDX-License-Identifier: GPL-3.0-or-later */

export type WizardLocale = 'zh' | 'en' | 'de';

const WIZARD_TEXT = {
  zh: {
    stepOf: '步骤 {current} / {total}',
    prev: '上一步',
    next: '下一步',
    cancel: '取消',
    done: '完成',
    close: '关闭',
    copy: '复制',
    copied: '已复制',
    reveal: '显示助记词',
    hide: '隐藏助记词',
    showPassword: '显示密码',
    hidePassword: '隐藏密码',
    strengthLabel: '密码强度',
    strengthWeak: '较弱',
    strengthFair: '一般',
    strengthGood: '良好',
    strengthStrong: '强',
    ruleLength: '至少 12 个字符',
    ruleCase: '包含大小写字母',
    ruleDigit: '包含数字',
    ruleSymbol: '包含符号',
    confirmPassword: '确认本地钱包密码',
    confirmMismatch: '两次输入的密码不一致',
    backupSavedCheck: '我已将全部助记词离线抄写并妥善保管',
    backupCreatedBadge: '钱包已创建并加密存储',
    walletAddress: '钱包地址',
    reviewTitle: '核对配置摘要',
  },
  en: {
    stepOf: 'Step {current} of {total}',
    prev: 'Back',
    next: 'Next',
    cancel: 'Cancel',
    done: 'Done',
    close: 'Close',
    copy: 'Copy',
    copied: 'Copied',
    reveal: 'Reveal phrase',
    hide: 'Hide phrase',
    showPassword: 'Show password',
    hidePassword: 'Hide password',
    strengthLabel: 'Password strength',
    strengthWeak: 'Weak',
    strengthFair: 'Fair',
    strengthGood: 'Good',
    strengthStrong: 'Strong',
    ruleLength: '12+ characters',
    ruleCase: 'Upper & lowercase',
    ruleDigit: 'Includes a number',
    ruleSymbol: 'Includes a symbol',
    confirmPassword: 'Confirm local wallet password',
    confirmMismatch: 'Passwords do not match',
    backupSavedCheck: 'I have written down and stored this recovery phrase offline',
    backupCreatedBadge: 'Wallet created and encrypted locally',
    walletAddress: 'Wallet address',
    reviewTitle: 'Review summary',
  },
  de: {
    stepOf: 'Schritt {current} / {total}',
    prev: 'Zurück',
    next: 'Weiter',
    cancel: 'Abbrechen',
    done: 'Fertig',
    close: 'Schließen',
    copy: 'Kopieren',
    copied: 'Kopiert',
    reveal: 'Phrase anzeigen',
    hide: 'Phrase verbergen',
    showPassword: 'Passwort anzeigen',
    hidePassword: 'Passwort verbergen',
    strengthLabel: 'Passwortstärke',
    strengthWeak: 'Schwach',
    strengthFair: 'Mittel',
    strengthGood: 'Gut',
    strengthStrong: 'Stark',
    ruleLength: 'Mindestens 12 Zeichen',
    ruleCase: 'Groß- & Kleinbuchstaben',
    ruleDigit: 'Enthält eine Zahl',
    ruleSymbol: 'Enthält ein Sonderzeichen',
    confirmPassword: 'Lokales Wallet-Passwort bestätigen',
    confirmMismatch: 'Passwörter stimmen nicht überein',
    backupSavedCheck: 'Ich habe diese Wiederherstellungsphrase offline gesichert',
    backupCreatedBadge: 'Wallet erstellt und lokal verschlüsselt',
    walletAddress: 'Wallet-Adresse',
    reviewTitle: 'Zusammenfassung prüfen',
  },
} as const;

export type WizardTextKey = keyof typeof WIZARD_TEXT.zh;

export function wizardLocale(language: string): WizardLocale {
  return language.startsWith('de') ? 'de' : language.startsWith('en') ? 'en' : 'zh';
}

export function wizardText(language: string, key: WizardTextKey): string {
  return WIZARD_TEXT[wizardLocale(language)][key];
}

export const closeIconSvg =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 6 12 12M6 18 18 6"/></svg>';

const esc = (value: unknown) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );

export function renderStepperHtml(steps: readonly string[], activeIndex = 0): string {
  return `<ol class="qw-stepper" role="list">${steps
    .map((label, index) => {
      const state = index < activeIndex ? 'done' : index === activeIndex ? 'active' : 'upcoming';
      return `<li class="qw-stepper-item" data-step-index="${index}" data-step-state="${state}">
        <button type="button" class="qw-stepper-btn" data-wizard-jump="${index}" ${state === 'upcoming' ? 'disabled' : ''}>
          <span class="qw-stepper-num">${index + 1}</span>
          <span class="qw-stepper-label">${esc(label)}</span>
        </button>
      </li>`;
    })
    .join('')}</ol>`;
}

export function updateStepper(
  container: ParentNode,
  activeIndex: number,
  maxVisited?: number,
): void {
  const ceiling = maxVisited ?? activeIndex;
  container.querySelectorAll<HTMLElement>('.qw-stepper-item').forEach((item) => {
    const index = Number(item.dataset.stepIndex);
    const state = index < activeIndex ? 'done' : index === activeIndex ? 'active' : 'upcoming';
    item.dataset.stepState = state;
    const btn = item.querySelector<HTMLButtonElement>('.qw-stepper-btn');
    if (btn) btn.disabled = index > ceiling;
  });
}

export type WizardControllerOptions = {
  form: HTMLFormElement;
  language: string;
  steps: readonly string[];
  validateStep?: (step: number) => string | null;
  onStepChange?: (step: number) => void;
  errorElement?: HTMLElement | null;
  /** Optional custom submit step index; defaults to steps.length - 1. */
  submitStep?: number;
};

export type WizardController = {
  step: () => number;
  goTo: (index: number) => void;
  setLocked: (locked: boolean) => void;
  sync: () => void;
};

/**
 * Enhances a form containing `[data-wizard-step="0..n"]` panels with a visual
 * stepper, per-step validation, Back/Next navigation, and Enter-to-advance.
 * Programmatic `form.requestSubmit()` bypasses step gating for test compatibility.
 */
export function attachFormWizard(options: WizardControllerOptions): WizardController {
  const { form, language, steps, validateStep, onStepChange, errorElement } = options;
  const total = steps.length;
  const submitStep = options.submitStep ?? total - 1;
  let current = 0;
  let maxVisited = 0;
  let locked = false;

  const panels = () =>
    Array.from(form.querySelectorAll<HTMLElement>('[data-wizard-step]')).sort(
      (a, b) => Number(a.dataset.wizardStep) - Number(b.dataset.wizardStep),
    );

  const stepperHost = form.querySelector<HTMLElement>('[data-wizard-stepper]');
  if (stepperHost) stepperHost.innerHTML = renderStepperHtml(steps, 0);

  const prevBtn = form.querySelector<HTMLButtonElement>('[data-wizard-prev]');
  const nextBtn = form.querySelector<HTMLButtonElement>('[data-wizard-next]');
  const submitBtn = form.querySelector<HTMLButtonElement>('[data-wizard-submit], [type="submit"]');
  const progressLabel = form.querySelector<HTMLElement>('[data-wizard-progress]');

  const showError = (message: string | null) => {
    if (!errorElement) return;
    errorElement.hidden = !message;
    errorElement.textContent = message || '';
  };

  const validateVisibleControls = (panel: HTMLElement | undefined): boolean => {
    if (!panel) return true;
    const controls = panel.querySelectorAll<
      HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
    >('input, select, textarea');
    for (const control of controls) {
      if (control.disabled || control.closest('[hidden]')) continue;
      if (!control.checkValidity()) {
        control.reportValidity();
        return false;
      }
    }
    return true;
  };

  const sync = () => {
    const list = panels();
    for (const panel of list) {
      const idx = Number(panel.dataset.wizardStep);
      panel.hidden = idx !== current;
    }
    updateStepper(form, current, locked ? current : maxVisited);
    if (progressLabel) {
      progressLabel.textContent = wizardText(language, 'stepOf')
        .replace('{current}', String(current + 1))
        .replace('{total}', String(total));
    }
    if (prevBtn) prevBtn.hidden = current === 0 || locked;
    if (nextBtn) nextBtn.hidden = current >= submitStep || locked;
    if (submitBtn) submitBtn.hidden = current !== submitStep;
    onStepChange?.(current);
  };

  const goTo = (index: number) => {
    const clamped = Math.max(0, Math.min(total - 1, index));
    current = clamped;
    if (clamped > maxVisited) maxVisited = clamped;
    showError(null);
    sync();
    const activePanel = panels().find((p) => Number(p.dataset.wizardStep) === current);
    const focusable = activePanel?.querySelector<HTMLElement>(
      'input:not([type="hidden"]):not(:disabled), select:not(:disabled), textarea:not(:disabled), button:not(:disabled)',
    );
    focusable?.focus();
  };

  const advance = () => {
    if (locked || current >= submitStep) return;
    const activePanel = panels().find((p) => Number(p.dataset.wizardStep) === current);
    if (!validateVisibleControls(activePanel)) return;
    const customError = validateStep?.(current);
    if (customError) {
      showError(customError);
      return;
    }
    goTo(current + 1);
  };

  prevBtn?.addEventListener('click', () => {
    if (!locked && current > 0) goTo(current - 1);
  });

  nextBtn?.addEventListener('click', advance);

  form.addEventListener('click', (event) => {
    const jump = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-wizard-jump]');
    if (!jump || jump.disabled || locked) return;
    const idx = Number(jump.dataset.wizardJump);
    if (idx >= 0 && idx <= maxVisited && idx !== current) goTo(idx);
  });

  form.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    const target = event.target as HTMLElement | null;
    if (!target || target.tagName === 'TEXTAREA' || target.tagName === 'BUTTON') return;
    if (current < submitStep && !locked) {
      event.preventDefault();
      advance();
    }
  });

  sync();

  return {
    step: () => current,
    goTo,
    setLocked: (value: boolean) => {
      locked = value;
      sync();
    },
    sync,
  };
}

export function attachPasswordMeter(
  input: HTMLInputElement,
  meterRoot: HTMLElement,
  language: string,
): void {
  const t = (key: WizardTextKey) => wizardText(language, key);
  meterRoot.innerHTML = `<div class="qw-strength-head"><span>${esc(t('strengthLabel'))}</span><strong data-strength-text>—</strong></div>
    <div class="qw-strength-bars" data-strength-score="0"><span></span><span></span><span></span><span></span></div>
    <ul class="qw-strength-rules">
      <li data-rule="length">${esc(t('ruleLength'))}</li>
      <li data-rule="case">${esc(t('ruleCase'))}</li>
      <li data-rule="digit">${esc(t('ruleDigit'))}</li>
      <li data-rule="symbol">${esc(t('ruleSymbol'))}</li>
    </ul>`;
  const textEl = meterRoot.querySelector<HTMLElement>('[data-strength-text]')!;
  const barsEl = meterRoot.querySelector<HTMLElement>('.qw-strength-bars')!;

  const update = () => {
    const value = input.value;
    const rules = {
      length: value.length >= 12,
      case: /[a-z]/.test(value) && /[A-Z]/.test(value),
      digit: /\d/.test(value),
      symbol: /[^A-Za-z0-9]/.test(value),
    };
    const score = value
      ? Math.min(
          4,
          (rules.length ? 1 : 0) +
            (rules.case ? 1 : 0) +
            (rules.digit ? 1 : 0) +
            (rules.symbol ? 1 : 0) +
            (value.length >= 16 && !rules.symbol ? 1 : 0),
        )
      : 0;
    barsEl.dataset.strengthScore = String(score);
    const labelKey: WizardTextKey | null =
      score === 0
        ? null
        : score === 1
          ? 'strengthWeak'
          : score === 2
            ? 'strengthFair'
            : score === 3
              ? 'strengthGood'
              : 'strengthStrong';
    textEl.textContent = labelKey ? t(labelKey) : '—';
    textEl.dataset.score = String(score);
    for (const [key, met] of Object.entries(rules)) {
      const node = meterRoot.querySelector<HTMLElement>(`[data-rule="${key}"]`);
      if (node) node.dataset.met = String(met);
    }
  };
  input.addEventListener('input', update);
  update();
}

export function renderMnemonicCards(mnemonic: string, language: string): string {
  const words = mnemonic.trim().split(/\s+/).filter(Boolean);
  const t = (key: WizardTextKey) => wizardText(language, key);
  return `<div class="qw-mnemonic-box" data-revealed="true">
    <div class="qw-mnemonic-toolbar">
      <button type="button" class="qw-btn-subtle" data-mnemonic-toggle>${esc(t('hide'))}</button>
      <button type="button" class="qw-btn-subtle" data-mnemonic-copy>${esc(t('copy'))}</button>
    </div>
    <ol class="qw-mnemonic-grid" aria-label="${esc(t('reveal'))}">${words
      .map(
        (word, idx) =>
          `<li><span class="qw-word-idx">${String(idx + 1).padStart(2, '0')}</span><span class="qw-word-text">${esc(word)}</span></li>`,
      )
      .join('')}</ol>
    <code class="wallet-phrase qw-mnemonic-raw" hidden>${esc(mnemonic)}</code>
  </div>`;
}

export function wireMnemonicControls(root: ParentNode, mnemonic: string, language: string): void {
  const box = root.querySelector<HTMLElement>('.qw-mnemonic-box');
  const toggle = root.querySelector<HTMLButtonElement>('[data-mnemonic-toggle]');
  const copy = root.querySelector<HTMLButtonElement>('[data-mnemonic-copy]');
  toggle?.addEventListener('click', () => {
    if (!box) return;
    const revealed = box.dataset.revealed !== 'true';
    box.dataset.revealed = String(revealed);
    toggle.textContent = wizardText(language, revealed ? 'hide' : 'reveal');
  });
  copy?.addEventListener('click', () => {
    void navigator.clipboard
      ?.writeText(mnemonic)
      .then(() => {
        copy.textContent = wizardText(language, 'copied');
        setTimeout(() => {
          if (copy.isConnected) copy.textContent = wizardText(language, 'copy');
        }, 1800);
      })
      .catch(() => {});
  });
}

/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { LineEditor } = require('./editor') as typeof import('./editor');
const { t } = require('./text') as typeof import('./text');

type LineEditorInstance = InstanceType<typeof LineEditor>;

interface Question {
  question?: unknown;
  title?: unknown;
  label?: unknown;
  options?: unknown;
  multiSelect?: unknown;
  multiple?: unknown;
  custom?: unknown;
}

interface Choice {
  label: string;
  value: string;
  description: string;
}

interface AskOptionValue {
  action?: string;
  answer?: unknown;
  index?: number;
}

interface AskOption {
  label: string;
  value: AskOptionValue;
  description?: unknown;
}

interface AskModal {
  kind: string;
  phase: string;
  questionnaire: Questionnaire;
  sessionKey?: string | null | undefined;
  colorKey?: string;
  questionIndex?: number;
  title: string;
  subtitle?: unknown;
  selected: number;
  footer?: string;
  inputMode?: boolean;
  editor?: LineEditorInstance;
  options?: AskOption[];
  error?: string;
  body?: string;
  previous?: AskModal;
  busy?: boolean;
  submit?: undefined;
  [key: string]: unknown;
}

interface AskSubmit {
  submit: true;
  answers: unknown[];
}

type AskChoiceResult = AskModal | AskSubmit;

class Questionnaire {
  declare questions: Question[];
  declare sessionKey: string | null | undefined;
  declare answers: unknown[];
  declare custom: string[];
  declare confirmedCustom: string[];
  declare checked: Array<Set<string>>;
  declare interaction?: { id?: unknown; revision?: unknown };

  constructor(questions: unknown, sessionKey?: unknown) {
    this.questions = questions as Question[];
    this.sessionKey = sessionKey as string | null | undefined;
    this.answers = (questions as Question[]).map(() => null);
    this.custom = (questions as Question[]).map(() => '');
    this.confirmedCustom = (questions as Question[]).map(() => '');
    this.checked = (questions as Question[]).map(() => new Set<string>());
  }

  choices(index: number): Choice[] {
    const options = this.questions[index].options;
    return (Array.isArray(options) ? options : []).flatMap((option: unknown): Choice[] => {
      const item =
        option == null
          ? null
          : (option as { label?: unknown; value?: unknown; description?: unknown });
      const label = typeof option === 'string' ? option : (item?.label ?? item?.value);
      if (label == null || !String(label).trim()) return [];
      return [
        {
          label: String(label),
          value: String(typeof option === 'string' ? option : (item?.value ?? label)),
          description: (item?.description || '') as string,
        },
      ];
    });
  }

  build(index = 0): AskModal {
    if (index >= this.questions.length) return this.review();
    const question = this.questions[index];
    const choices = this.choices(index);
    const multiple = question.multiSelect === true || question.multiple === true;
    const modal: AskModal = {
      kind: 'ask',
      phase: 'question',
      questionnaire: this,
      sessionKey: this.sessionKey,
      colorKey: 'permission',
      questionIndex: index,
      title: t('ui.tui.askTitle', {
        index: index + 1,
        total: this.questions.length,
      }),
      subtitle: String(
        question.question || question.title || question.label || t('ui.tui.askDefault'),
      ),
      selected: 0,
      footer: multiple ? t('ui.tui.askMultiNav') : t('ui.tui.askNav'),
    };
    if (!choices.length) return this.input(modal);
    modal.options = choices.map((choice) => ({
      ...choice,
      value: { action: 'choice', answer: choice.value },
      label: `${multiple ? (this.checked[index].has(choice.value) ? '[x]' : '[ ]') : this.answers[index] === choice.value ? '●' : '○'} ${choice.label}`,
    }));
    if (question.custom !== false)
      modal.options.push({
        label: t('ui.tui.askCustom') + (this.custom[index] ? ': ' + this.custom[index] : ''),
        value: { action: 'custom' },
      });
    if (multiple) modal.options.push({ label: t('ui.tui.askContinue'), value: { action: 'next' } });
    return modal;
  }

  input(modal: AskModal): AskModal {
    const editor = new LineEditor();
    editor.setValue(this.custom[modal.questionIndex!]);
    return {
      ...modal,
      options: undefined,
      inputMode: true,
      editor,
      footer: t('ui.tui.askInputNav'),
    };
  }

  move(modal: AskModal, step: number): AskModal {
    if (modal.inputMode) this.custom[modal.questionIndex!] = modal.editor!.value;
    if (modal.phase === 'review') return this.build(step < 0 ? this.questions.length - 1 : 0);
    if (modal.phase !== 'question') return modal;
    const index = modal.questionIndex! + step;
    if (index < 0) return this.build(0);
    return index >= this.questions.length ? this.review() : this.build(index);
  }

  choose(modal: AskModal, index: number): AskChoiceResult {
    const option = modal.options?.[index];
    if (!option) return modal;
    const value = option.value;
    if (value.action === 'edit') return this.build(value.index!);
    if (value.action === 'resume') return this.build(value.index ?? 0);
    if (value.action === 'cancel') return this.cancel(modal);
    if (value.action === 'discard') return { submit: true, answers: [] };
    if (value.action === 'submit') {
      const missing = this.answers.findIndex(
        (answer) => answer == null || answer === '' || (Array.isArray(answer) && !answer.length),
      );
      if (missing >= 0) return { ...this.build(missing), error: t('ui.tui.askRequired') };
      return {
        submit: true,
        answers: this.answers.map((answer) => (Array.isArray(answer) ? [...answer] : answer)),
      };
    }
    if (value.action === 'custom') return this.input(modal);
    const question = this.questions[modal.questionIndex!];
    const multiple = question.multiSelect === true || question.multiple === true;
    if (value.action === 'choice') {
      if (!multiple) {
        this.answers[modal.questionIndex!] = value.answer;
        return this.move(modal, 1);
      }
      const checked = this.checked[modal.questionIndex!];
      if (checked.has(value.answer as string)) checked.delete(value.answer as string);
      else checked.add(value.answer as string);
      this.answers[modal.questionIndex!] = [
        ...checked,
        ...(this.confirmedCustom[modal.questionIndex!]
          ? [this.confirmedCustom[modal.questionIndex!]]
          : []),
      ];
      return { ...this.build(modal.questionIndex!), selected: index };
    }
    if (value.action === 'next') {
      const previous = this.answers[modal.questionIndex!] as
        { length?: unknown } | null | undefined;
      if (!previous?.length) return { ...modal, error: t('ui.tui.askRequired') };
      return this.move(modal, 1);
    }
    return modal;
  }

  answerInput(modal: AskModal): AskModal {
    const answer = modal.editor!.value.trim();
    this.custom[modal.questionIndex!] = modal.editor!.value;
    if (!answer) return { ...modal, error: t('ui.tui.askRequired') };
    this.confirmedCustom[modal.questionIndex!] = answer;
    const question = this.questions[modal.questionIndex!];
    if (
      (question.multiSelect === true || question.multiple === true) &&
      this.choices(modal.questionIndex!).length
    ) {
      this.answers[modal.questionIndex!] = [
        ...new Set([...this.checked[modal.questionIndex!], answer]),
      ];
      return this.build(modal.questionIndex!);
    }
    this.answers[modal.questionIndex!] = answer;
    return this.move(modal, 1);
  }

  escape(modal: AskModal): AskModal {
    if (modal.phase === 'cancel') return modal.previous!;
    if (modal.inputMode && this.choices(modal.questionIndex!).length) {
      this.custom[modal.questionIndex!] = modal.editor!.value;
      return this.build(modal.questionIndex!);
    }
    return this.cancel(modal);
  }

  cancel(previous: AskModal): AskModal {
    return {
      kind: 'ask',
      phase: 'cancel',
      questionnaire: this,
      previous,
      sessionKey: this.sessionKey,
      title: t('ui.tui.askCancelTitle'),
      body: t('ui.tui.askCancelBody'),
      options: [
        {
          label: t('ui.tui.askResume'),
          value: { action: 'resume', index: previous.questionIndex },
        },
        { label: t('ui.tui.askDiscard'), value: { action: 'discard' } },
      ],
      selected: 0,
    };
  }

  review(): AskModal {
    return {
      kind: 'ask',
      phase: 'review',
      questionnaire: this,
      sessionKey: this.sessionKey,
      colorKey: 'permission',
      title: t('ui.tui.askReview'),
      subtitle: t('ui.tui.askReviewHint'),
      options: [
        ...this.questions.map((question, index) => ({
          label: `${index + 1}. ${question.question || question.title || question.label || ''}`,
          description: Array.isArray(this.answers[index])
            ? this.answers[index].join(', ')
            : this.answers[index] || t('ui.tui.askUnanswered'),
          value: { action: 'edit', index },
        })),
        { label: t('ui.tui.askSubmit'), value: { action: 'submit' } },
        { label: t('ui.tui.cancel'), value: { action: 'cancel' } },
      ],
      selected: this.questions.length,
    };
  }
}
export = { Questionnaire };

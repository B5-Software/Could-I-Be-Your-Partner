/* SPDX-License-Identifier: GPL-3.0-or-later */
import { t } from './i18n';
type Quote = { text: string; role: 'assistant' | 'user'; time: string };
type Session = { mode: 'chat' | 'code' | 'babe'; active: boolean; draftQuote?: Quote[] };

function quoteCard(quote: Quote): HTMLElement {
  const card = document.createElement('blockquote');
  card.className = 'message-quote';
  const header = document.createElement('header');
  const icon = document.createElement('i');
  icon.className = 'fa-solid fa-quote-left';
  icon.setAttribute('aria-hidden', 'true');
  header.append(
    icon,
    [quote.role === 'user' ? t('v3.ui.34f201bc') : 'AI', quote.time].filter(Boolean).join(' · '),
  );
  const body = document.createElement('div');
  body.className = 'message-quote-text';
  body.textContent = quote.text;
  card.append(header, body);
  return card;
}

export function renderMessageQuote(message: HTMLElement, quote?: Quote | Quote[]): void {
  if (!quote || !message.classList.contains('user')) return;
  const quotes = Array.isArray(quote) ? quote : [quote];
  message
    .querySelector('.message-body, .babe-msg-body')
    ?.prepend(...quotes.filter((q) => q?.text).map(quoteCard));
}

export function renderDraftQuote(session: Session, revealLast = false): void {
  const { mode, draftQuote } = session;
  const host = document.getElementById(mode + '-quote-preview');
  if (!host) return;
  host.replaceChildren();
  if (!draftQuote) return;
  draftQuote.forEach((quote, index) => {
    const card = quoteCard(quote);
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'btn-icon quote-remove';
    remove.title = t('core.composerquote.8c14df8a');
    remove.setAttribute('aria-label', t('core.composerquote.27cd2a4c', { p0: String(index + 1) }));
    remove.innerHTML = '<i class="fa-solid fa-xmark" aria-hidden="true"></i>';
    remove.addEventListener('click', () => {
      if (draftQuote.length === 1) clearDraftQuote(session, draftQuote);
      else {
        session.draftQuote = draftQuote.filter((_, i) => i !== index);
        renderDraftQuote(session);
      }
      document
        .getElementById(mode === 'chat' ? 'chat-input' : mode + '-chat-input')
        ?.focus({ preventScroll: true });
    });
    card.querySelector('header')?.append(remove);
    host.append(card);
  });
  if (revealLast) host.scrollTop = host.scrollHeight;
}

export function clearDraftQuote(session?: Session, sent?: Quote[]): void {
  if (!session?.draftQuote || !sent) return;
  const remaining = session.draftQuote.filter((quote) => !sent.includes(quote));
  if (remaining.length) session.draftQuote = remaining;
  else delete session.draftQuote;
  if (session.active) renderDraftQuote(session);
}

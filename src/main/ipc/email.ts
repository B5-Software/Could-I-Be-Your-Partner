/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';
const { t: _t } = require('../../shared/i18n.cjs');

type IpcListener = (...args: never[]) => unknown;

interface IpcMainLike {
  handle(channel: string, listener: IpcListener): unknown;
}

interface EmailSettings {
  mode?: string;
  totpSecret?: string;
  [key: string]: unknown;
}

interface MainWindowLike {
  isDestroyed(): boolean;
  webContents: {
    send(channel: string, ...args: unknown[]): unknown;
  };
}

interface ReceivedEmail {
  from?: string;
  subject?: string;
  [key: string]: unknown;
}

interface EmailServiceLike {
  enabled: boolean;
  onEmailReceived: ((email: ReceivedEmail) => unknown) | null;
  generateTOTPSecret(): Promise<{ secret: string; uri: string; qrDataUrl: string }>;
  configure(emailSettings: EmailSettings): void;
  verifyTOTP(code: string): boolean;
  initSMTP(): Promise<{ ok: boolean; message: string }>;
  connectIMAP(): Promise<{ ok: boolean; message: string }>;
  disconnect(): Promise<void>;
  sendEmail(to?: string, subject?: string, html?: string, text?: string): Promise<unknown>;
  fetchNewEmails(): Promise<ReceivedEmail[]>;
  startPolling(): void;
  stopPolling(): void;
  requestApprovalViaEmail(toolName: string, args: unknown, chatMarkdown: string): Promise<unknown>;
  sendConversationSummary(messages: unknown[], title?: string): Promise<unknown>;
}

interface EmailIpcDeps {
  ipcMain: IpcMainLike;
  emailService: EmailServiceLike;
  getSettings: () => { email: EmailSettings; [key: string]: unknown };
  persistSettings: () => unknown;
  getMainWindow: () => MainWindowLike | null | undefined;
}

function registerEmailIpc({
  ipcMain,
  emailService,
  getSettings,
  persistSettings,
  getMainWindow,
}: EmailIpcDeps) {
  ipcMain.handle('email:generateTOTP', async () => {
    try {
      return { ok: true, ...(await emailService.generateTOTPSecret()) };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  });

  ipcMain.handle('email:saveTOTPSecret', async (_, secret: string) => {
    try {
      getSettings().email.totpSecret = secret;
      persistSettings();
      emailService.configure(getSettings().email);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  });

  ipcMain.handle('email:verifyTOTP', async (_, code: string) => {
    try {
      emailService.configure(getSettings().email);
      const valid = emailService.verifyTOTP(code);
      return { ok: true, valid };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  });

  ipcMain.handle('email:connect', async () => {
    try {
      emailService.configure(getSettings().email);
      const mode = getSettings().email.mode || 'send-receive';
      let smtpMsg = _t('main.ipc.email.skipped'),
        imapMsg = _t('main.ipc.email.skipped');
      if (mode === 'send-only' || mode === 'send-receive') {
        const smtp = await emailService.initSMTP();
        smtpMsg = smtp.message;
        console.log('[Email] SMTP connected');
      }
      if (mode === 'receive-only' || mode === 'send-receive') {
        const imap = await emailService.connectIMAP();
        imapMsg = imap.message;
        console.log('[Email] IMAP connected');
      }
      emailService.enabled = true;
      return { ok: true, smtp: smtpMsg, imap: imapMsg };
    } catch (e) {
      console.error('[Email] Connect error:', e);
      return { ok: false, error: (e as Error).message };
    }
  });

  ipcMain.handle('email:disconnect', async () => {
    try {
      await emailService.disconnect();
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  });

  ipcMain.handle(
    'email:send',
    async (_, to: string | undefined, subject: string, html: string, text?: string) => {
      try {
        return await emailService.sendEmail(to, subject, html, text);
      } catch (e) {
        return { ok: false, error: (e as Error).message };
      }
    },
  );

  ipcMain.handle('email:fetchNew', async () => {
    try {
      const emails = await emailService.fetchNewEmails();
      return { ok: true, emails };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  });

  ipcMain.handle('email:startPolling', async () => {
    try {
      const mode = getSettings().email.mode || 'send-receive';
      if (!emailService.enabled) {
        emailService.configure(getSettings().email);
        if (mode === 'send-only' || mode === 'send-receive') {
          await emailService.initSMTP();
          console.log('[Email] SMTP connected for polling start');
        }
        if (mode === 'receive-only' || mode === 'send-receive') {
          await emailService.connectIMAP();
          console.log('[Email] IMAP connected for polling start');
        }
        emailService.enabled = true;
      }
      if (mode === 'send-only') {
        return { ok: true, message: _t('main.ipc.email.sendOnlyNoPoll') };
      }
      emailService.onEmailReceived = (email: ReceivedEmail) => {
        console.log('[Email] Received email from:', email.from, 'subject:', email.subject);
        if (getMainWindow() && !getMainWindow()!.isDestroyed()) {
          getMainWindow()!.webContents.send('email:received', email);
        }
      };
      emailService.startPolling();
      return { ok: true, message: _t('main.ipc.email.pollStarted') };
    } catch (e) {
      console.error('[Email] Start polling error:', e);
      return { ok: false, error: (e as Error).message };
    }
  });

  ipcMain.handle('email:stopPolling', async () => {
    try {
      emailService.stopPolling();
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  });

  ipcMain.handle(
    'email:requestApproval',
    async (_, toolName: string, args: unknown, chatMarkdown: string) => {
      try {
        const mode = getSettings().email.mode || 'send-receive';
        if (mode === 'receive-only') {
          console.log('[Email] Cannot send approval request in receive-only mode, rejecting');
          return {
            ok: false,
            approved: false,
            reason: _t('main.ipc.email.recvOnlyApproval'),
          };
        }
        if (!emailService.enabled) {
          emailService.configure(getSettings().email);
          await emailService.initSMTP();
          if (mode === 'send-receive') await emailService.connectIMAP();
          emailService.enabled = true;
        }
        if (mode === 'send-only') {
          // Can send but cannot receive reply => auto-reject
          console.log('[Email] Send-only mode cannot receive approval reply, rejecting tool');
          return {
            ok: false,
            approved: false,
            reason: _t('main.ipc.email.sendOnlyApproval'),
          };
        }
        return await emailService.requestApprovalViaEmail(toolName, args, chatMarkdown);
      } catch (e) {
        console.error('[Email] Request approval error:', e);
        return { ok: false, error: (e as Error).message };
      }
    },
  );

  ipcMain.handle('email:sendConversation', async (_, messages: unknown[], title?: string) => {
    try {
      const mode = getSettings().email.mode || 'send-receive';
      if (mode === 'receive-only') {
        console.log('[Email] Cannot send conversation in receive-only mode');
        return { ok: false, error: _t('main.ipc.email.recvOnlySummary') };
      }
      if (!emailService.enabled) {
        emailService.configure(getSettings().email);
        await emailService.initSMTP();
        emailService.enabled = true;
      }
      return await emailService.sendConversationSummary(messages, title);
    } catch (e) {
      console.error('[Email] Send conversation error:', e);
      return { ok: false, error: (e as Error).message };
    }
  });

  // ---- FediKitten Service IPC ----

  return {};
}
export = registerEmailIpc;

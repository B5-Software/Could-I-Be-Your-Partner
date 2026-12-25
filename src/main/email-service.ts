/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * Email service: IMAP receive + SMTP send
 * TOTP-based authentication for email control
 */

const crypto = require('crypto') as typeof import('node:crypto');
const netProxy = require('./net-proxy') as {
  getProxyUrlForUrl(url: string): Promise<string | null>;
};

interface EmailSettingsInput {
  allowedSenders?: string[];
  ownerAddress?: string;
  smtpHost?: string;
  smtpPort?: string | number;
  smtpSecure?: boolean;
  emailUser?: string;
  emailPass?: string;
  imapHost?: string;
  imapPort?: string | number;
  imapTls?: boolean;
  totpSecret?: string;
  pollInterval?: string | number;
  approvalResendMinutes?: string | number;
  maxResends?: string | number;
  resendIntervalMinutes?: string | number;
}

interface EmailConfig {
  smtp: {
    host?: string;
    port: number;
    secure: boolean;
    auth: { user?: string; pass?: string };
    proxy?: string;
  };
  imap: {
    imap: {
      user?: string;
      password?: string;
      host?: string;
      port: number;
      tls: boolean;
      authTimeout: number;
      tlsOptions: { rejectUnauthorized: boolean };
    };
  };
  fromAddress?: string;
  ownerAddress?: string;
  totpSecret: string | null;
  pollInterval: number;
  approvalTimeout: number;
  maxResends: number;
  resendInterval: number;
  allowedSenders: string[];
}

interface NodemailerTransporter {
  verify(): Promise<unknown>;
  sendMail(mail: Record<string, unknown>): Promise<{ messageId?: string }>;
  close(): void;
}

interface NodemailerModule {
  createTransport(config: Record<string, unknown>): NodemailerTransporter;
}

interface ImapMessagePart {
  which?: string;
  body?: string;
}

interface ImapMessage {
  parts: ImapMessagePart[];
  attributes?: { uid?: number };
}

interface ImapSimpleConnection {
  openBox(name: string, options?: Record<string, unknown>): Promise<unknown>;
  search(criteria: unknown[], options?: Record<string, unknown>): Promise<ImapMessage[]>;
  end(): void;
}

interface ImapSimpleModule {
  connect(config: Record<string, unknown>): Promise<ImapSimpleConnection>;
}

interface ParsedMail {
  from?: { text?: string };
  subject?: string;
  text?: string;
  html?: string | false;
  date?: Date;
}

type SimpleParser = (source: string | Buffer) => Promise<ParsedMail>;

interface OtpAuthSecret {
  base32: string;
}

interface OtpAuthSecretConstructor {
  new (options?: { size?: number }): OtpAuthSecret;
  fromBase32(input: string): unknown;
}

interface OtpAuthTotp {
  toString(): string;
  validate(options: { token: string; window: number }): number | null;
  generate(): string;
}

interface OtpAuthTotpConstructor {
  new (options: Record<string, unknown>): OtpAuthTotp;
}

interface OtpAuthModule {
  TOTP: OtpAuthTotpConstructor;
  Secret: OtpAuthSecretConstructor;
}

interface QrCodeModule {
  toDataURL(text: string): Promise<string>;
}

interface ReceivedEmail {
  uid: number | undefined;
  from: string;
  subject: string;
  text: string;
  html: string;
  date: Date | undefined;
}

interface ConversationToolCall {
  function: {
    name?: string;
    arguments?: string;
  };
}

interface ConversationMessage {
  role?: string;
  content?: string;
  tool_calls?: ConversationToolCall[];
}

interface ApprovalResult {
  approved: boolean;
  reason?: string;
}

let _nodemailer: NodemailerModule | undefined;
let _imapSimple: ImapSimpleModule | undefined;
let _simpleParser: SimpleParser | undefined;
let _otpauth: OtpAuthModule | undefined;
let _qrcode: QrCodeModule | undefined;
const getNodemailer = (): NodemailerModule =>
  (_nodemailer ||= require('nodemailer') as NodemailerModule);
const getImapSimple = (): ImapSimpleModule =>
  (_imapSimple ||= require('imap-simple') as ImapSimpleModule);
const getSimpleParser = (): SimpleParser =>
  (_simpleParser ||= require('mailparser').simpleParser as SimpleParser);
const getOtpAuth = (): OtpAuthModule => (_otpauth ||= require('otpauth') as OtpAuthModule);
const getQRCode = (): QrCodeModule => (_qrcode ||= require('qrcode') as QrCodeModule);

class EmailService {
  declare config: EmailConfig | null;
  declare transporter: NodemailerTransporter | null;
  declare imapConnection: ImapSimpleConnection | null;
  declare polling: boolean;
  declare pollTimer: ReturnType<typeof setTimeout> | null;
  declare onEmailReceived: ((email: ReceivedEmail) => unknown) | null;
  declare lastSeenUID: number;
  declare enabled: boolean;

  constructor() {
    this.config = null; // { smtp, imap, fromAddress, ownerAddress, totpSecret }
    this.transporter = null; // nodemailer SMTP
    this.imapConnection = null;
    this.polling = false;
    this.pollTimer = null;
    this.onEmailReceived = null; // callback(subject, textBody, fromAddr)
    this.lastSeenUID = 0;
    this.enabled = false;
  }

  // ---- Configuration ----

  configure(emailSettings: EmailSettingsInput): void {
    // 控制白名单：仅接受这些发件人的邮件控制指令
    // 默认包含 ownerAddress（向后兼容）；用户可在设置中添加更多
    const allowedSenders = Array.isArray(emailSettings.allowedSenders)
      ? emailSettings.allowedSenders
          .map((s) =>
            String(s || '')
              .trim()
              .toLowerCase(),
          )
          .filter(Boolean)
      : [];
    const ownerAddr = String(emailSettings.ownerAddress || '')
      .trim()
      .toLowerCase();
    if (ownerAddr && !allowedSenders.includes(ownerAddr)) {
      allowedSenders.push(ownerAddr);
    }
    this.config = {
      smtp: {
        host: emailSettings.smtpHost,
        port: parseInt(emailSettings.smtpPort as string) || 587,
        secure: emailSettings.smtpSecure !== false, // default TLS
        auth: {
          user: emailSettings.emailUser,
          pass: emailSettings.emailPass,
        },
      },
      imap: {
        imap: {
          user: emailSettings.emailUser,
          password: emailSettings.emailPass,
          host: emailSettings.imapHost,
          port: parseInt(emailSettings.imapPort as string) || 993,
          tls: emailSettings.imapTls !== false,
          authTimeout: 10000,
          tlsOptions: { rejectUnauthorized: true },
        },
      },
      fromAddress: emailSettings.emailUser,
      ownerAddress: emailSettings.ownerAddress,
      totpSecret: emailSettings.totpSecret || null,
      pollInterval: (parseInt(emailSettings.pollInterval as string) || 30) * 1000, // default 30s
      approvalTimeout: parseInt(emailSettings.approvalResendMinutes as string) || 5, // TOTP validity window in minutes
      maxResends: Number.isFinite(parseInt(emailSettings.maxResends as string))
        ? Math.max(0, parseInt(emailSettings.maxResends as string))
        : 3,
      resendInterval: (parseInt(emailSettings.resendIntervalMinutes as string) || 30) * 60 * 1000,
      allowedSenders,
    };
  }

  /**
   * 检查发件人是否在控制白名单内
   * - 如果白名单为空（即未配置 ownerAddress 也未配置 allowedSenders），返回 false（拒绝所有）
   * - 如果白名单非空，发件人邮箱地址（小写）匹配任一条目则通过
   * - fromAddr 可能是 "Name <email@example.com>" 格式，需提取邮箱部分
   */
  isSenderAllowed(fromAddr: unknown): boolean {
    if (!this.config?.allowedSenders || this.config.allowedSenders.length === 0) {
      return false;
    }
    const email = String(fromAddr || '').toLowerCase();
    // 提取 <...> 中的邮箱地址
    const match = email.match(/<([^>]+)>/);
    const addr = (match ? match[1] : email).trim();
    return this.config.allowedSenders.some(
      (s) => s === addr || email.includes(`<${s}>`) || email.endsWith(s),
    );
  }

  // ---- TOTP ----

  /**
   * Generate a new TOTP secret and return the provisioning URI + QR code data URL
   */
  async generateTOTPSecret(
    accountName = 'CIBYP-Email',
  ): Promise<{ secret: string; uri: string; qrDataUrl: string }> {
    const { TOTP, Secret } = getOtpAuth();
    const secret = new Secret({ size: 20 });
    const totp = new TOTP({
      issuer: 'CouldIBeYourPartner',
      label: accountName,
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret,
    });

    const uri = totp.toString();
    const qrDataUrl = await getQRCode().toDataURL(uri);

    return {
      secret: secret.base32,
      uri,
      qrDataUrl,
    };
  }

  /**
   * Verify a TOTP code, allowing for time drift within windowMinutes
   */
  verifyTOTP(code: string, windowMinutes = 5): boolean {
    if (!this.config?.totpSecret) return false;

    const { TOTP, Secret } = getOtpAuth();
    const totp = new TOTP({
      issuer: 'CouldIBeYourPartner',
      label: 'CIBYP-Email',
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret: Secret.fromBase32(this.config.totpSecret),
    });

    // Check with window = windowMinutes * 60 / 30 (number of 30s periods)
    const windowSteps = Math.ceil((windowMinutes * 60) / 30);
    const delta = totp.validate({ token: code.trim(), window: windowSteps });
    return delta !== null;
  }

  /**
   * Generate current TOTP code (for display/testing)
   */
  getCurrentTOTP(): string | null {
    if (!this.config?.totpSecret) return null;
    const { TOTP, Secret } = getOtpAuth();
    const totp = new TOTP({
      issuer: 'CouldIBeYourPartner',
      label: 'CIBYP-Email',
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret: Secret.fromBase32(this.config.totpSecret),
    });
    return totp.generate();
  }

  // ---- SMTP Send ----

  async initSMTP(): Promise<{ ok: true; message: string }> {
    if (!this.config) throw new Error('邮箱未配置');
    // 按代理设置解析 SMTP 代理（manual → 用户值；system → resolveProxy；none → 直连）
    // nodemailer 支持 http/https/socks4/socks5 代理 URL
    try {
      const proxyUrl = await netProxy.getProxyUrlForUrl('https://' + (this.config.smtp.host || ''));
      if (proxyUrl) this.config.smtp.proxy = proxyUrl;
      else delete this.config.smtp.proxy;
    } catch {
      /* ignore */
    }
    this.transporter = getNodemailer().createTransport(this.config.smtp);
    await this.transporter.verify();
    return { ok: true, message: 'SMTP连接成功' };
  }

  async sendEmail(
    to: string | undefined,
    subject: string,
    htmlBody: string,
    textBody?: string,
  ): Promise<{ ok: true; messageId: string | undefined }> {
    if (!this.transporter) await this.initSMTP();
    const info = await this.transporter!.sendMail({
      from: this.config!.fromAddress,
      to,
      subject,
      html: htmlBody,
      text: textBody || htmlBody.replace(/<[^>]+>/g, ''),
    });
    return { ok: true, messageId: info.messageId };
  }

  // ---- IMAP Receive ----

  async connectIMAP(): Promise<{ ok: true; message: string }> {
    if (!this.config) throw new Error('邮箱未配置');
    console.log(
      '[Email] Connecting IMAP to',
      this.config.imap.imap.host + ':' + this.config.imap.imap.port,
      'user:',
      this.config.imap.imap.user,
      'tls:',
      this.config.imap.imap.tls,
    );
    this.imapConnection = await getImapSimple().connect(this.config.imap);
    await this.imapConnection.openBox('INBOX');
    console.log('[Email] IMAP connected and INBOX opened');
    return { ok: true, message: 'IMAP连接成功' };
  }

  async fetchNewEmails(): Promise<ReceivedEmail[]> {
    if (!this.imapConnection) {
      console.log('[Email] No IMAP connection, connecting...');
      await this.connectIMAP();
    }

    try {
      // 构建搜索条件：
      // - 白名单仅含 ownerAddress（默认场景）→ IMAP 直接按 FROM ownerAddress 过滤，效率高
      // - 白名单含多个发件人 → 不在 IMAP 层做 FROM 过滤，下载所有未读邮件后客户端二次过滤
      //   （imap-simple 对 OR 复杂查询支持有限，且需对所有白名单地址都生效）
      const allowed = this.config?.allowedSenders || [];
      const ownerAddr = String(this.config?.ownerAddress || '').trim();
      const multiSender = allowed.length > 1;
      const searchCriteria: unknown[] = ['UNSEEN'];
      if (ownerAddr && !multiSender) {
        searchCriteria.push(['FROM', ownerAddr]);
      }
      console.log(
        '[Email] Searching IMAP with criteria:',
        JSON.stringify(searchCriteria),
        'whitelist:',
        JSON.stringify(allowed),
        'multiSender:',
        multiSender,
      );

      const fetchOptions = { bodies: [''], markSeen: true };
      let messages = await this.imapConnection!.search(searchCriteria, fetchOptions);
      console.log('[Email] Found', messages.length, 'new messages (pre-whitelist-filter)');

      const results: ReceivedEmail[] = [];
      for (const msg of messages) {
        const all = msg.parts.find((p) => p.which === '');
        if (!all) {
          console.log('[Email] Message has no body part, skipping UID:', msg.attributes?.uid);
          continue;
        }
        const parsed = await getSimpleParser()(all.body!);
        const fromAddr = parsed.from?.text || '';
        console.log(
          '[Email] Parsed message UID:',
          msg.attributes?.uid,
          'from:',
          fromAddr,
          'subject:',
          parsed.subject,
        );
        // 白名单二次过滤：仅接受白名单内发件人的邮件
        if (!this.isSenderAllowed(fromAddr)) {
          console.warn('[Email] Rejecting email from non-whitelisted sender:', fromAddr);
          continue;
        }
        results.push({
          uid: msg.attributes?.uid,
          from: fromAddr,
          subject: parsed.subject || '',
          text: parsed.text || '',
          html: parsed.html || '',
          date: parsed.date,
        });
      }

      return results;
    } catch (e) {
      // Reconnect on error
      console.error(
        '[Email] IMAP fetch error:',
        (e as { message?: string }).message,
        '- stack:',
        (e as { stack?: unknown }).stack,
      );
      try {
        console.log('[Email] Attempting IMAP reconnect...');
        this.imapConnection = null;
        await this.connectIMAP();
        console.log('[Email] IMAP reconnected successfully');
      } catch (re) {
        console.error('[Email] IMAP reconnect failed:', (re as { message?: string }).message);
      }
      return [];
    }
  }

  // ---- Polling ----

  startPolling(): void {
    if (this.polling) return;
    this.polling = true;
    this._poll();
  }

  stopPolling(): void {
    this.polling = false;
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
  }

  async _poll(): Promise<void> {
    if (!this.polling) return;
    try {
      console.log('[Email] Polling for new emails...');
      const emails = await this.fetchNewEmails();
      for (const email of emails) {
        console.log('[Email] Poll: dispatching email from', email.from, '-', email.subject);
        if (this.onEmailReceived) {
          this.onEmailReceived(email);
        }
      }
      if (emails.length === 0) console.log('[Email] Poll: no new emails');
    } catch (e) {
      console.error('[Email] Poll error:', (e as { message?: string }).message);
    }
    if (this.polling) {
      this.pollTimer = setTimeout(() => this._poll(), this.config?.pollInterval || 30000);
    }
  }

  // ---- Approval via Email ----

  /**
   * Send approval request email with TOTP prompt
   * Returns a Promise that resolves with {approved, code} when user replies
   * Will re-send up to maxResends times every resendInterval if no reply
   */
  async requestApprovalViaEmail(
    toolName: string,
    args: unknown,
    chatSummaryMarkdown: string,
  ): Promise<ApprovalResult> {
    const subject = `[CIBYP审批] 敏感操作审批请求 - ${toolName}`;
    const htmlBody = `
      <h2>敏感操作审批请求</h2>
      <p>AI Agent 需要执行以下敏感操作，请审批：</p>
      <table border="1" cellpadding="8" style="border-collapse:collapse;max-width:600px">
        <tr><td><b>工具名称</b></td><td>${escapeHtml(toolName)}</td></tr>
        <tr><td><b>参数</b></td><td><pre>${escapeHtml(JSON.stringify(args, null, 2))}</pre></td></tr>
      </table>
      <h3>当前对话上下文</h3>
      <div style="background:#f5f5f5;padding:12px;border-radius:4px;max-height:400px;overflow:auto;font-size:13px;white-space:pre-wrap">${escapeHtml(chatSummaryMarkdown)}</div>
      <hr>
      <h3>审批方式</h3>
      <p>请直接回复此邮件，在正文中输入你的 <b>6位 TOTP 验证码</b> 来批准此操作。</p>
      <p>如果要拒绝，请回复 <b>拒绝</b> 或 <b>reject</b>。</p>
      <p style="color:#888;font-size:12px">验证码有效期 ${this.config?.approvalTimeout || 5} 分钟 | 此邮件由 Could I Be Your Partner 自动发送</p>
    `;

    return new Promise<ApprovalResult>((resolve) => {
      let resendCount = 0;
      let resolved = false;

      const sendRequest = async () => {
        try {
          await this.sendEmail(this.config!.ownerAddress, subject, htmlBody);
          console.log(`[Email] Approval request sent (attempt ${resendCount + 1})`);
        } catch (e) {
          console.error(
            '[Email] Failed to send approval request:',
            (e as { message?: string }).message,
          );
        }
      };

      // Send initial request
      sendRequest();

      // Set up resend timer
      const resendTimer = setInterval(
        async () => {
          if (resolved) {
            clearInterval(resendTimer);
            return;
          }
          if (resendCount >= (this.config?.maxResends ?? 3)) {
            clearInterval(resendTimer);
            // Don't resolve - keep waiting for reply, just stop resending
            return;
          }
          resendCount++;
          await sendRequest();
        },
        this.config?.resendInterval || 30 * 60 * 1000,
      );

      // Set up reply checker
      const checkReply = async (): Promise<void> => {
        if (resolved) return;
        try {
          const emails = await this.fetchNewEmails();
          for (const email of emails) {
            // Check if this is a reply to our approval request
            if (
              email.subject?.includes('审批') ||
              email.subject?.includes(toolName) ||
              email.subject?.includes('Re:')
            ) {
              const body = (email.text || '').trim();

              // Check for rejection
              if (/^(拒绝|reject|no|否|不)$/i.test(body)) {
                resolved = true;
                clearInterval(resendTimer);
                // Send confirmation
                await this.sendEmail(
                  this.config!.ownerAddress,
                  `[CIBYP] 审批已拒绝 - ${toolName}`,
                  `<p>操作 <b>${escapeHtml(toolName)}</b> 已被拒绝。</p>`,
                );
                resolve({ approved: false, reason: '用户通过邮件拒绝' });
                return;
              }

              // Try to extract and verify TOTP code
              const codeMatch = body.match(/\b(\d{6})\b/);
              if (codeMatch) {
                const code = codeMatch[1];
                if (this.verifyTOTP(code, this.config?.approvalTimeout || 5)) {
                  resolved = true;
                  clearInterval(resendTimer);
                  await this.sendEmail(
                    this.config!.ownerAddress,
                    `[CIBYP] 审批成功 - ${toolName}`,
                    `<p>验证码正确，操作 <b>${escapeHtml(toolName)}</b> 已批准执行。</p>`,
                  );
                  resolve({ approved: true });
                  return;
                } else {
                  // Wrong code - ask retry
                  await this.sendEmail(
                    this.config!.ownerAddress,
                    `[CIBYP] 验证码错误 - ${toolName}`,
                    `<p>验证码 <b>${code}</b> 无效或已过期。</p><p>请重新回复正确的6位验证码，或回复 <b>拒绝</b> 来取消操作。</p>`,
                  );
                }
              }
            }
          }
        } catch (e) {
          console.error('[Email] Reply check error:', (e as { message?: string }).message);
        }
        if (!resolved) {
          setTimeout(checkReply, 15000); // Check every 15s
        }
      };

      // Start checking replies after a delay
      setTimeout(checkReply, 10000);
    });
  }

  // ---- Conversation Summary ----

  async sendConversationSummary(
    messages: ConversationMessage[],
    conversationTitle?: string,
  ): Promise<{ ok: boolean; messageId?: string | undefined; error?: string }> {
    if (!this.config?.ownerAddress) return { ok: false, error: '未设置用户邮箱地址' };

    const markdown = this._messagesToMarkdown(messages, conversationTitle);
    const htmlBody = this._markdownToSimpleHtml(markdown);

    return await this.sendEmail(
      this.config.ownerAddress,
      `[CIBYP] 对话记录 - ${conversationTitle || '未命名'}`,
      htmlBody,
      markdown,
    );
  }

  _messagesToMarkdown(messages: ConversationMessage[], title?: string): string {
    let md = `# ${title || '对话记录'}\n\n`;
    md += `_生成时间: ${new Date().toLocaleString('zh-CN')}_\n\n---\n\n`;

    for (const msg of messages) {
      if (msg.role === 'system') continue;
      if (msg.role === 'user') {
        md += `## 用户\n\n${msg.content}\n\n`;
      } else if (msg.role === 'assistant') {
        if (msg.content) {
          md += `## AI\n\n${msg.content}\n\n`;
        }
        if (msg.tool_calls) {
          for (const tc of msg.tool_calls) {
            md += `> 调用工具: \`${tc.function.name}\`\n`;
            try {
              const args = JSON.parse(tc.function.arguments || '{}');
              md += `> 参数: \`${JSON.stringify(args)}\`\n\n`;
            } catch {
              md += `> 参数: \`${tc.function.arguments}\`\n\n`;
            }
          }
        }
      } else if (msg.role === 'tool') {
        md += `> 工具结果: \`${(msg.content || '').substring(0, 200)}${(msg.content?.length as number) > 200 ? '...' : ''}\`\n\n`;
      }
    }

    return md;
  }

  _markdownToSimpleHtml(md: string): string {
    return md
      .replace(/^# (.+)$/gm, '<h1>$1</h1>')
      .replace(/^## (.+)$/gm, '<h2>$1</h2>')
      .replace(/^### (.+)$/gm, '<h3>$1</h3>')
      .replace(/^> (.+)$/gm, '<blockquote>$1</blockquote>')
      .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
      .replace(/_(.+?)_/g, '<i>$1</i>')
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\n{2,}/g, '<br><br>')
      .replace(/---/g, '<hr>')
      .replace(/\n/g, '<br>');
  }

  // ---- Cleanup ----

  async disconnect(): Promise<void> {
    this.stopPolling();
    if (this.imapConnection) {
      try {
        this.imapConnection.end();
      } catch {
        /* ignore */
      }
      this.imapConnection = null;
    }
    if (this.transporter) {
      this.transporter.close();
      this.transporter = null;
    }
    this.enabled = false;
  }
}

function escapeHtml(s: unknown): string {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export { EmailService };

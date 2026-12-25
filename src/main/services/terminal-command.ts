/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const crypto = require('node:crypto') as typeof import('node:crypto');
const OSC_PATTERN = /\x1b\](?:[^\x07\x1b\r\n]|\x1b(?!\\))*(?:\x07|\x1b\\|\r?\n|$)/g;
const CSI_PATTERN = /\x1b\[[0-?]*[ -/]*[@-~]/g;
const CHARSET_PATTERN = /\x1b(?:\([A-Z0-9]|[=>])/g;
const IGNORED = '(?: |\\x1b\\[[0-?]*[ -/]*[@-~])*';

interface TerminalLike {
  write(data: string): void;
}

interface CurrentCommand {
  marker: string;
  prefix: string;
  output: string;
  running: boolean;
  offset: number;
  waiters: Set<() => void>;
  beginPattern: RegExp;
  completionPattern: RegExp;
  wrappedPattern: RegExp;
  requiresBegin?: boolean;
  truncated?: boolean;
  begun?: boolean;
  exitCode?: number;
  interrupted?: boolean;
  error?: string;
}

interface TerminalCommandResult {
  ok: boolean;
  output?: string;
  running?: boolean;
  timedOut?: boolean;
  exitCode?: number | undefined;
  interrupted?: boolean;
  error?: string | undefined;
  truncated?: boolean;
  [key: string]: unknown;
}

function wrappedLiteral(text: string): string {
  return [...text]
    .map((character) => {
      const literal = character.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      // Handle both ConPTY cursor-reposition last-column redraws and plain soft wraps.
      return (
        literal + IGNORED + '(?:\\r?\\n(?:\\x1b\\[\\d+;\\d+H' + literal + '?)?' + IGNORED + ')?'
      );
    })
    .join('');
}

function wrappedCompletion(marker: string): RegExp {
  return new RegExp(
    wrappedLiteral(marker + ':') +
      '((?:' +
      wrappedLiteral('-') +
      ')?(?:(\\d)' +
      IGNORED +
      '(?:\\r?\\n(?:\\x1b\\[\\d+;\\d+H\\2?)?' +
      IGNORED +
      ')?)+)' +
      wrappedLiteral(':' + marker + '_END'),
  );
}

function cleanTerminalOutput(raw: unknown): string {
  if (!raw) return '';
  let text = String(raw)
    .replace(OSC_PATTERN, '')
    // Preserve line/column separation when ConPTY emits cursor-position instead of newlines.
    .replace(/\x1b\[\d+;\d+[Hf]/g, '\n')
    .replace(/\x1b\[\d*[EB]/g, '\n')
    .replace(/\x1b\[(\d*)C/g, (_, count: string) =>
      ' '.repeat(Math.min(80, Math.max(1, Number(count) || 1))),
    )
    .replace(CSI_PATTERN, '')
    .replace(CHARSET_PATTERN, '')
    .replace(/\r\n/g, '\n');
  // Resolve standalone carriage returns (progress-bar overwrites) and backspaces per line.
  text = text
    .split('\n')
    .map((line) => {
      if (line.includes('\r')) {
        const parts = line.split('\r');
        let resolved = '';
        for (const part of parts) {
          if (part.length) resolved = part;
        }
        line = resolved;
      }
      if (line.includes('\x08')) {
        const chars: string[] = [];
        for (const ch of line) {
          if (ch === '\x08') chars.pop();
          else chars.push(ch);
        }
        line = chars.join('');
      }
      return line;
    })
    .join('\n');
  return text;
}

class TerminalCommand {
  declare term: TerminalLike;
  declare shellName: string;
  declare current: CurrentCommand | null;

  constructor(term: TerminalLike, shellName: string) {
    this.term = term;
    this.shellName = shellName;
    this.current = null;
  }

  start(command: unknown): TerminalCommandResult | null {
    if (this.current?.running)
      return { ok: false, error: 'A command is still running; poll it or interrupt it first' };
    if (typeof command !== 'string' || !command.trim())
      return { ok: false, error: 'command is required' };
    const marker = 'CIBYP_DONE_' + crypto.randomBytes(16).toString('hex');
    const begin = marker + '_BEGIN';
    const prefix = begin.slice(0, 16),
      suffix = begin.slice(16);
    this.current = {
      marker,
      prefix,
      output: '',
      running: true,
      offset: 0,
      waiters: new Set(),
      beginPattern: new RegExp(wrappedLiteral(begin)),
      completionPattern: new RegExp(marker + ':(-?\\d+):' + marker + '_END'),
      wrappedPattern: wrappedCompletion(marker),
    };
    // Keep execution in the same shell (cd/export survive). The marker is emitted
    // after execution and cannot be confused with echoed input or shell prompts.
    let framed: string;
    if (/powershell|pwsh/i.test(this.shellName)) {
      this.current.requiresBegin = true;
      // $? after dot-sourcing is the script invocation status. Capture it
      // inside the script so an unsuccessful native command stays visible.
      const encoded = Buffer.from(command + '\n$__cibypSucceeded = $?', 'utf8').toString('base64');
      framed =
        "[Console]::WriteLine(('" +
        prefix +
        "'+'" +
        suffix +
        "')); $global:LASTEXITCODE=0; " +
        "try { . ([scriptblock]::Create([text.encoding]::UTF8.GetString([convert]::FromBase64String('" +
        encoded +
        "')))); $cibypExit=if($__cibypSucceeded){0}elseif($LASTEXITCODE){$LASTEXITCODE}else{1} " +
        '} catch { $cibypExit=1; Write-Error -ErrorAction Continue $_ }; ' +
        "[Console]::WriteLine(('" +
        marker +
        "'+':'+$cibypExit+':" +
        marker +
        "_END'))\r";
    } else if (/(?:^|[/\\])cmd(?:\.exe)?$/i.test(this.shellName))
      framed =
        '@echo ' +
        prefix +
        '%__cibyp_e__%' +
        suffix +
        '\r' +
        command +
        '\r@echo ' +
        marker +
        ':%errorlevel%:' +
        marker +
        '_END\r';
    else if (/fish/i.test(this.shellName))
      framed =
        "printf '%s%s\\n' '" +
        prefix +
        "' '" +
        suffix +
        "'; eval '" +
        command.replace(/\\/g, '\\\\').replace(/'/g, "\\'") +
        "'; printf '\\n%s:%s:%s\\n' '" +
        marker +
        "' $status '" +
        marker +
        "_END'\r";
    else
      framed =
        "printf '%s%s\\n' '" +
        prefix +
        "' '" +
        suffix +
        "'; eval '" +
        command.replace(/'/g, "'\\''") +
        "'; printf '\\n%s:%s:%s\\n' '" +
        marker +
        '\' "$?" \'' +
        marker +
        "_END'\r";
    try {
      this.term.write(framed);
    } catch (error) {
      this.end((error as { message?: string }).message);
    }
    return null;
  }

  append(data: string): void {
    const current = this.current;
    if (!current?.running) return;
    current.output += data;
    // Bound retained output, keeping the tail and completion marker intact.
    if (current.output.length > 200000) {
      const removed = current.output.length - 100000;
      current.output = current.output.slice(removed);
      current.offset = Math.max(0, current.offset - removed);
      current.truncated = true;
    }
    // Mask title updates without shifting raw offsets. CMD titles can contain
    // the expanded echo command before the actual marker has been printed.
    let content = current.output.replace(OSC_PATTERN, (sequence: string) =>
      ' '.repeat(sequence.length),
    );
    if (!current.begun) {
      const begins = current.beginPattern.exec(content);
      if (begins) {
        const end = begins.index + begins[0].length;
        const newline = /^\r?\n/.exec(current.output.slice(end));
        const from = end + (newline?.[0].length || 0);
        current.output = current.output.slice(from);
        current.offset = Math.max(0, current.offset - from);
        current.begun = true;
        content = content.slice(from);
      }
    }
    const plain = content.replace(CSI_PATTERN, '');
    // ConPTY can use cursor escapes instead of newlines. A complete random end
    // marker also prevents a split multi-digit exit code from finishing early.
    let match = current.completionPattern.exec(plain);
    let rawMatch = current.completionPattern.exec(content);
    if (!match) {
      rawMatch = current.wrappedPattern.exec(content);
      match = rawMatch;
    }
    if (match) {
      current.output = rawMatch
        ? current.output.slice(0, rawMatch.index)
        : plain.slice(0, match.index);
      current.output = current.output.replace(/[\r\n]+$/, '');
      // The usual raw marker keeps unread offsets stable across polls.
      current.offset = Math.min(current.offset, current.output.length);
      current.exitCode = Number(
        match[1]
          .replace(/(.)(?:\x1b\[[0-?]*[ -/]*[@-~])*\r?\n\x1b\[\d+;\d+H\1/g, '$1')
          .replace(CSI_PATTERN, '')
          .replace(/[\r\n ]/g, ''),
      );
      current.running = false;
      for (const finish of [...current.waiters]) finish();
    }
  }

  interrupt(): void {
    const current = this.current;
    if (!current?.running) return;
    current.interrupted = true;
    current.exitCode = 130;
    current.running = false;
    for (const finish of [...current.waiters]) finish();
  }

  end(error: string | undefined = 'Terminal exited'): void {
    if (!this.current?.running) return;
    this.current.error = error;
    this.current.running = false;
    for (const finish of [...this.current.waiters]) finish();
  }

  async wait(timeoutMs: unknown = 10000): Promise<TerminalCommandResult> {
    const current = this.current;
    if (!current) return { ok: false, error: 'No command to poll' };
    const waitMs = Math.max(0, Math.min(120000, Number(timeoutMs) || 0));
    if (current.running && waitMs)
      await new Promise<void>((resolve) => {
        const finish = (): void => {
          clearTimeout(timer);
          current.waiters.delete(finish);
          resolve();
        };
        const timer = setTimeout(finish, waitMs);
        current.waiters.add(finish);
      });
    const canRead = current.begun || !current.requiresBegin;
    let output = '';
    if (canRead) {
      const slice = current.output.slice(current.offset);
      const cleaned = cleanTerminalOutput(slice);
      if (
        !current.begun &&
        (cleaned.includes(current.prefix) || cleaned.includes(current.marker))
      ) {
        // Strip echoed framing lines if polled before the shell prints BEGIN.
        const filtered = cleaned
          .split('\n')
          .filter((line) => !line.includes(current.prefix) && !line.includes(current.marker))
          .join('\n');
        output = filtered;
        if (filtered) current.offset = current.output.length;
      } else {
        output = cleaned;
        current.offset = current.output.length;
      }
    }
    return {
      ok: !current.error && (current.running || current.exitCode === 0),
      output,
      running: current.running,
      timedOut: current.running,
      exitCode: current.exitCode,
      ...(current.interrupted ? { interrupted: true } : {}),
      error: current.error,
      truncated: current.truncated === true,
    };
  }
}

export { TerminalCommand, cleanTerminalOutput };

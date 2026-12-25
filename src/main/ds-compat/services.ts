/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { Service } = require('@deepseek-ai/cordis');
const { ApprovalService } = require('@deepseek-ai/dsh-user-approval');
const sandbox = require('../sandbox-runner');
const { currentExecution } = require('./execution-context') as {
  currentExecution(): ExecutionValue;
};
interface ExecutionValue {
  cwd?: string;
  agent?: { mode?: string; [key: string]: unknown };
  mode?: string;
  [key: string]: unknown;
}
interface PolicySettings {
  sandbox?: { defaultMode?: string; [key: string]: unknown };
  [key: string]: unknown;
}
interface SandboxPolicyOptions {
  getSettings?: () =>
    Promise<PolicySettings | null | undefined> | PolicySettings | null | undefined;
  [key: string]: unknown;
}
interface SessionEventLike {
  type?: string;
  data: { mode?: unknown };
}
interface SessionSnapshotLike {
  snapshotEvents(): SessionEventLike[];
}
interface ArrayWithFindLast<T> extends Array<T> {
  findLast(predicate: (value: T, index: number, array: T[]) => unknown): T | undefined;
}
interface ResolveRequest {
  session?: { id?: string; header: { cwd?: string } };
  [key: string]: unknown;
}
class CibypSandboxPolicyService extends Service {
  declare options: SandboxPolicyOptions;
  declare settings: PolicySettings;
  constructor(ctx: unknown, options: SandboxPolicyOptions = {}) {
    super(ctx, 'sandboxPolicy');
    this.options = options;
    this.settings = {};
  }
  async refresh() {
    this.settings = (await this.options.getSettings?.()) || {};
  }
  get defaultMode() {
    return this.settings.sandbox?.defaultMode || 'danger-full-access';
  }
  get workspaceRoot() {
    return currentExecution().cwd || process.cwd();
  }
  overrideOf(session: SessionSnapshotLike | null | undefined) {
    if (session == null) return undefined;
    return (session.snapshotEvents() as ArrayWithFindLast<SessionEventLike>).findLast(
      (event) => event.type === 'sandbox/mode',
    )?.data.mode;
  }
  resolve(request: ResolveRequest = {}) {
    const execution = currentExecution();
    const agent = this.ctx.root.get('agents')?.get(request.session?.id) || execution.agent;
    const policy = sandbox.policyForCall(
      this.settings,
      agent?.mode || execution.mode || 'chat',
      request.session?.header.cwd || execution.cwd || process.cwd(),
    );
    // A DS plugin cannot relax CIBYP's standing policy by requesting a different mode.
    return { ...policy, ...(request.session ? { sessionId: request.session.id } : {}) };
  }
}
interface ApprovalRequest {
  toolName?: unknown;
  reason?: unknown;
  callId?: unknown;
  agent: { id?: unknown };
  signal?: AbortSignal;
}
interface ApprovalOptions {
  transport?: {
    request?: (
      channel: string,
      payload: Record<string, unknown>,
      timeoutMs: number,
      signal?: AbortSignal,
    ) => Promise<unknown>;
  } | null;
  [key: string]: unknown;
}
interface ApprovalContext {
  on(event: string, listener: (req: ApprovalRequest, next: () => unknown) => unknown): unknown;
}
class CibypApprovalService extends ApprovalService {
  constructor(ctx: ApprovalContext, options: ApprovalOptions = {}) {
    super(ctx, { policy: 'ask' });
    ctx.on('approval/request', async (req, next) => {
      if (!options.transport?.request) return next();
      const result = await options.transport!.request!(
        'ds:approvalRequest',
        {
          toolName: req.toolName,
          reason: req.reason || '',
          callId: req.callId,
          sessionKey: req.agent.id,
        },
        300000,
        req.signal,
      );
      return result === true ||
        (result as { approved?: unknown } | null | undefined)?.approved === true ||
        result === 'allowed-once'
        ? 'allowed-once'
        : result === 'cancelled'
          ? 'cancelled'
          : 'rejected';
    });
  }
}
export = {
  CibypSandboxPolicyService,
  CibypApprovalService,
  ...require('./agents'),
  ...require('./llm'),
};

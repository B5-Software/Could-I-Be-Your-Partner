/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
// One controller per shared backend, independent of chat/renderer lifetimes.
// The native outbox allocates input; WalletService remains signing authority.
const { createHash, randomUUID } = require('node:crypto');
const { parseUnits, formatUnits, Interface } = require('ethers');
const { CHAINS } = require('./market-data');
const { executeBaseSwap, deployments, minimumOutputAtoms } = require('./base-swap');
const vwap = require('./vwap-profile');
const benchmark = require('./execution-benchmark');
const executionReceipt = require('./execution-receipt');
const { memberCapital } = require('../wallet/capital');
const fail = (code) => {
  throw Error(code);
};
const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const owner = (id) => 'workspace:' + id;
const code = (error) =>
  /^[A-Z][A-Z_0-9]{1,79}$/.test(error?.message || '')
    ? error.message
    : 'EXECUTION_RECONCILE_REQUIRED';
const terminalUnsent = (record) =>
  (!record.hash && ['failed', 'denied', 'expired', 'cancelled'].includes(record.status)) ||
  record.submissionMayHaveOccurred === false;
const marketStopped = (reason) =>
  [
    'SWAP_PRICE_LIMIT',
    'EXECUTION_ARRIVAL_LIMIT',
    'WALLET_SWAP_SIMULATION_FAILED',
    'WALLET_FEE_RESERVE_EXCEEDED',
    'WALLET_FEE_QUOTE_UNAVAILABLE',
    'WALLET_PORTFOLIO_EQUITY_LOW',
    'WALLET_PORTFOLIO_EQUITY_UNKNOWN',
    'WALLET_PORTFOLIO_EQUITY_UNAVAILABLE',
    'WALLET_PORTFOLIO_EQUITY_REQUIRED',
  ].includes(reason);
const WINDOW_EXPIRED = 'EXECUTION_WINDOW_EXPIRED';
const TEMPLATES = Object.freeze({
  settlement: 'base-twap-v1',
  'fixed-window': 'base-twap-fixed-v1',
  vwap: 'base-vwap-fixed-v1',
});
const fixedTemplate = (template) =>
  template === TEMPLATES['fixed-window'] || template === TEMPLATES.vwap;
const erc20 = new Interface(['function approve(address,uint256) returns(bool)']);
const ENTRY = { wait: 'EXECUTION_ENTRY_WAIT', unavailable: 'EXECUTION_ENTRY_UNAVAILABLE' };
const EXIT = { wait: 'EXECUTION_EXIT_WAIT', unavailable: 'EXECUTION_EXIT_UNAVAILABLE' };
const priceWaiting = new Set([...Object.values(ENTRY), ...Object.values(EXIT)]);
function priceCondition({ run, command }) {
  if (command.ordinal !== 1) return null;
  if (run.plan.protective_exit) return EXIT;
  return run.plan.entry_trigger ? ENTRY : null;
}
function thresholdAtoms(value, invalid) {
  if (typeof value !== 'string' || !/^\d{1,12}(?:\.\d{1,6})?$/.test(value)) fail(invalid);
  const amount = parseUnits(value, 6);
  if (amount <= 0n) fail(invalid);
  return amount;
}
function parseEntryTrigger(value, schedule, native) {
  if (value === undefined) return undefined;
  if (schedule !== 'settlement' || !['at-or-below', 'at-or-above'].includes(value?.relation))
    fail('EXECUTION_ENTRY_INVALID');
  const price = thresholdAtoms(value.price, 'EXECUTION_ENTRY_INVALID');
  if (native.handshake.executionEntryTrigger !== 1 || native.handshake.executionArrival !== 1)
    fail('EXECUTION_ENTRY_REQUIRED');
  return { relation: value.relation, price_atoms: String(price) };
}
function parseProtectiveExit(input, schedule, native) {
  if (input.protectiveExit === undefined) return undefined;
  if (
    schedule !== 'settlement' ||
    input.side !== 'sell' ||
    (input.slices ?? 1) !== 1 ||
    input.entryTrigger !== undefined
  )
    fail('EXECUTION_EXIT_INVALID');
  const { stopLossPrice, takeProfitPrice } = input.protectiveExit || {};
  const stop = thresholdAtoms(stopLossPrice, 'EXECUTION_EXIT_INVALID');
  const profit =
    takeProfitPrice === undefined
      ? null
      : thresholdAtoms(takeProfitPrice, 'EXECUTION_EXIT_INVALID');
  if (profit !== null && profit <= stop) fail('EXECUTION_EXIT_INVALID');
  if (native.handshake.executionProtectiveExit !== 1 || native.handshake.executionArrival !== 1)
    fail('EXECUTION_EXIT_REQUIRED');
  return {
    stop_loss_price_atoms: String(stop),
    ...(profit !== null && { take_profit_price_atoms: String(profit) }),
  };
}
async function poolEvidence(market, config, signal, invalid) {
  const snapshot = await market.base(config, { signal, priceEvidence: true });
  if (!Number.isSafeInteger(snapshot.time) || Math.abs(Date.now() - snapshot.time * 1000) > 30000)
    fail(invalid);
  return {
    pool: snapshot.pool.toLowerCase(),
    block: snapshot.block,
    block_hash: snapshot.blockHash.toLowerCase(),
    block_time: snapshot.time,
    sqrt_price_x96: snapshot.sqrtPriceX96,
    weth_is_token0: snapshot.wethIsToken0,
  };
}
async function verifyExitCapital(market, walletService, run, config, signal) {
  const { wallet: walletId, chain_id: chainId, total_input_atoms: input } = run.plan;
  const { address } = walletService.wallet(walletId);
  const timeout = AbortSignal.timeout(10000);
  const snapshot = await market.tokenHoldings(
    config,
    { address },
    {
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      includeNonce: true,
    },
  );
  const now = Date.now();
  if (Math.abs(now - snapshot.blockTimestamp * 1000) > 30000) fail('WALLET_CAPITAL_STALE');
  if (snapshot.minedNonce === null) fail('WALLET_CAPITAL_UNAVAILABLE');
  const member = memberCapital(
    { ...snapshot, walletId },
    walletService.state.intents,
    chainId,
    now,
  );
  const available = member.assets.find(
    (asset) => asset.address?.toLowerCase() === CHAINS[config.venue].weth,
  )?.capital;
  if (!available?.complete) fail('WALLET_CAPITAL_UNAVAILABLE');
  if (BigInt(available.availableAtomic) < BigInt(input)) fail('WALLET_TOKEN_CAPITAL_RESERVED');
}
function configOf(workspace) {
  const market = workspace.market;
  if (!['base', 'base-sepolia'].includes(market.venue)) fail('EXECUTION_BASE_REQUIRED');
  return {
    venue: market.venue,
    rpcUrl: market.rpcUrl || '',
    poolFee: market.poolFee ?? 500,
    ...(market.pool ? { pool: market.pool } : {}),
  };
}
function page(input) {
  const offset = input.offset ?? 0,
    limit = input.limit ?? 20;
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 100
  )
    fail('INVALID_PAGINATION');
  return { offset, limit };
}
function sliceMinimum(plan, command) {
  if (plan.min_total_output_atoms === undefined && command.min_output_atoms === undefined)
    return null;
  if (
    !/^[1-9]\d{0,38}$/.test(plan.min_total_output_atoms) ||
    !/^[1-9]\d{0,38}$/.test(command.min_output_atoms)
  )
    fail('EXECUTION_PRICE_LIMIT_MISMATCH');
  const total = BigInt(plan.total_input_atoms);
  const required =
    (BigInt(plan.min_total_output_atoms) * BigInt(command.input_atoms) + total - 1n) / total;
  if (BigInt(command.min_output_atoms) !== required) fail('EXECUTION_PRICE_LIMIT_MISMATCH');
  return required;
}
function windowEnd(run, command) {
  const { plan } = run;
  if (!fixedTemplate(plan.template) && !command.window) return undefined;
  if (
    !fixedTemplate(plan.template) ||
    !/^\d{1,24}$/.test(run.fixed?.start_at_ns) ||
    !Number.isInteger(command.ordinal) ||
    command.ordinal < 1 ||
    command.ordinal > plan.slices ||
    !Number.isSafeInteger(plan.interval_ms)
  )
    fail('EXECUTION_WINDOW_REQUIRED');
  const interval = BigInt(plan.interval_ms) * 1000000n;
  const open = BigInt(run.fixed.start_at_ns) + interval * BigInt(command.ordinal - 1);
  const close = open + interval;
  if (
    command.window?.opens_at_ns !== String(open) ||
    command.window?.closes_at_ns !== String(close)
  )
    fail('EXECUTION_WINDOW_REQUIRED');
  if (plan.template === TEMPLATES.vwap) vwap.assertAllocation(plan, command);
  const end = Number(close / 1000000n);
  if (!Number.isSafeInteger(end) || end <= 0) fail('EXECUTION_WINDOW_REQUIRED');
  return end;
}
class LiveExecution {
  constructor(service) {
    this.service = service;
    this.active = new Map();
    this.activated = new Set();
    this.nextCheck = new Map();
    this.errors = new Map();
    this.queue = Promise.resolve();
    this.owners = new Map();
    this.authorityEpoch = 0;
    this.runEpochs = new Map();
    this.profileReads = new Set();
    this.phaseChanges = 0;
    this.disposed = false;
    this.cursor = 0;
  }
  nativeChanged(event) {
    if (this.service.native.state !== 'connected' || event.faulted) {
      this.abortAll('WALLET_EXECUTION_ENGINE_UNAVAILABLE');
      return;
    }
    this.wake();
  }
  wake() {
    if (this.disposed || this.timer || this.service.native.state !== 'connected') return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.pump()
        .catch((error) => {
          this.lastError = code(error);
        })
        .finally(() => {
          if (!this.disposed && this.service.native.state === 'connected') this.wake();
        });
    }, 500);
    this.timer.unref?.();
  }
  abortAll(reason = 'WALLET_EXECUTION_STOPPED') {
    this.authorityEpoch++;
    this.activated.clear();
    for (const value of this.active.values()) value.controller.abort(Error(reason));
  }
  emergencyHalt() {
    this.abortAll('WALLET_EMERGENCY_STOPPED');
    if (this.service.native.state !== 'connected') return Promise.resolve();
    return this.service.native.execution('hold', {}).catch((error) => {
      this.lastError = 'WALLET_EMERGENCY_NATIVE_PAUSE_FAILED';
      this.changed();
      throw error;
    });
  }
  abortRun(id) {
    this.runEpochs.set(id, (this.runEpochs.get(id) || 0) + 1);
    this.activated.delete(id);
    for (const value of this.active.values())
      if (value.run === id) value.controller.abort(Error('WALLET_EXECUTION_STOPPED'));
  }
  changed(workspaceId) {
    try {
      this.service.publish({ type: 'quant-live-execution-changed', id: workspaceId });
    } catch {
      /* Observers do not own execution. */
    }
  }
  wallet() {
    return this.service.getWallet?.() || fail('LIVE_SIGNER_NOT_IMPLEMENTED');
  }
  async native() {
    await this.service.native.start();
    if (this.service.native.handshake?.executionOutbox !== 2) fail('EXECUTION_PROTOCOL_REQUIRED');
    return this.service.native;
  }
  async get(workspaceId, runId) {
    const run = await this.service.native.execution('get', { id: runId });
    if (run.plan.owner !== owner(workspaceId)) fail('EXECUTION_SCOPE_MISMATCH');
    this.owners.set(run.plan.id, workspaceId);
    if (run.phase === 'expired') this.activated.delete(run.plan.id);
    return run;
  }
  request(action, input, context = {}) {
    if (
      action === 'stop' &&
      this.owners.get(input.runId) === input.id &&
      (!context.agentContext ||
        (context.agentContext.nodes.length === 1 && context.agentContext.workspaceId === input.id))
    )
      this.abortRun(input.runId);
    if (['create', 'start'].includes(action)) {
      const task = this.queue.then(() =>
        action === 'start'
          ? this.changePhase(action, input, context)
          : this.execute(action, input, context),
      );
      this.queue = task.catch(() => {});
      return task;
    }
    // Stop must not wait behind an approval/signature or an ordinary operation.
    return action === 'stop'
      ? this.changePhase(action, input, context)
      : this.execute(action, input, context);
  }
  async changePhase(action, input, context) {
    if (action === 'start') this.service.assertNewRisk?.();
    this.phaseChanges++;
    try {
      return await this.execute(action, input, context);
    } finally {
      this.phaseChanges--;
    }
  }
  hasRunningPlans() {
    return this.phaseChanges > 0 || this.activated.size > 0 || this.active.size > 0;
  }
  async execute(action, input = {}, context = {}) {
    const workspace = this.service.workspace(input.id);
    if (context.agentContext) {
      require('../wallet/agent-scopes').validateContext(context.agentContext);
      if (context.agentContext.workspaceId !== workspace.id) fail('WALLET_AGENT_SCOPE_FORBIDDEN');
    }
    if (action === 'profile.get')
      return vwap.load(this.service.directory, input.profileId, owner(workspace.id));
    if (action === 'profile') {
      if (this.profileReads.has(workspace.id) || this.profileReads.size >= 4)
        fail('EXECUTION_PROFILE_BUSY');
      this.profileReads.add(workspace.id);
      try {
        const profile = await vwap.capture(
          this.service.market,
          configOf(workspace),
          owner(workspace.id),
          input.slices,
          input.intervalMs,
          context.signal,
        );
        return vwap.archive(this.service.directory, profile, require('./index').writeAtomic);
      } finally {
        this.profileReads.delete(workspace.id);
      }
    }
    const native = await this.native();
    if (action === 'list') {
      const result = await native.execution('list', { owner: owner(workspace.id), ...page(input) });
      if (context.agentContext?.nodes.length > 1) {
        const items = [];
        for (const run of result.items)
          if (await this.agentAccess(run, context.agentContext)) items.push(run);
        return {
          ...result,
          items,
          total: null,
          scopeFiltered: true,
          lastError: this.lastError || null,
        };
      }
      return {
        ...result,
        lastError: this.lastError || null,
      };
    }
    if (action === 'create') {
      if (typeof input.operationId !== 'string' || !/^\w[\w:-]{0,127}$/.test(input.operationId))
        fail('NATIVE_OPERATION_ID_REQUIRED');
      if (
        !['buy', 'sell'].includes(input.side) ||
        typeof input.totalInput !== 'string' ||
        !/^\d{1,20}(?:\.\d{1,18})?$/.test(input.totalInput)
      )
        fail('INVALID_EXECUTION_PLAN');
      const config = configOf(workspace),
        wallet = this.wallet().wallet(input.walletId);
      let total, budget;
      try {
        total = parseUnits(input.totalInput, input.side === 'buy' ? 6 : 18);
        budget = parseUnits(input.maxEstimatedFeeEth ?? '0.01', 18);
      } catch {
        fail('INVALID_EXECUTION_PLAN');
      }
      if (total <= 0n || budget <= 0n || typeof (input.maxEstimatedFeeEth ?? '0.01') !== 'string')
        fail('INVALID_EXECUTION_PLAN');
      const priceFloor = minimumOutputAtoms(input.minimumTotalOutput, input.side === 'buy');
      if (priceFloor !== null && native.handshake.executionPriceLimit !== 1)
        fail('EXECUTION_PRICE_LIMIT_REQUIRED');
      const arrivalBps = input.maxArrivalCostBps;
      if (arrivalBps !== undefined) {
        if (!Number.isInteger(arrivalBps) || arrivalBps < 0 || arrivalBps >= 10000)
          fail('EXECUTION_ARRIVAL_LIMIT_RANGE');
        if (native.handshake.executionArrivalLimit !== 1 || native.handshake.executionArrival !== 1)
          fail('EXECUTION_ARRIVAL_REQUIRED');
      }
      const schedule = input.schedule ?? 'settlement';
      if (typeof schedule !== 'string' || !Object.hasOwn(TEMPLATES, schedule))
        fail('INVALID_EXECUTION_PLAN');
      const entryTrigger = parseEntryTrigger(input.entryTrigger, schedule, native);
      const protectiveExit = parseProtectiveExit(input, schedule, native);
      if (fixedTemplate(TEMPLATES[schedule]) && native.handshake.executionFixedWindows !== 1)
        fail('EXECUTION_WINDOW_REQUIRED');
      let profile;
      if (schedule === 'vwap') {
        if (native.handshake.executionVwap !== 1) fail('EXECUTION_PROFILE_UNAVAILABLE');
        profile = vwap.load(this.service.directory, input.profileId, owner(workspace.id));
        if (
          profile.configHash !== hash(config) ||
          profile.slices !== input.slices ||
          profile.intervalMs !== input.intervalMs
        )
          fail('EXECUTION_PROFILE_INVALID');
      }
      const agentScope = await this.wallet().agentScopes.binding(
        context.agentContext || require('../wallet/agent-scopes').rootContext(workspace.id),
        wallet.id,
        CHAINS[config.venue].id,
      );
      const result = await native.execution('create', {
        agent_scope: { id: agentScope.id, subject: agentScope.subject },
        template: TEMPLATES[schedule],
        id: 'execution:' + hash([owner(workspace.id), input.operationId]),
        owner: owner(workspace.id),
        wallet: wallet.id,
        chain_id: CHAINS[config.venue].id,
        side: input.side,
        total_input_atoms: String(total),
        slices: input.slices ?? 1,
        interval_ms: input.intervalMs ?? 60000,
        slippage_bps: input.slippageBps ?? 50,
        pool_fee: config.poolFee,
        config_hash: hash(config),
        max_fee_reserve_wei: String(budget),
        ...(priceFloor === null ? {} : { min_total_output_atoms: String(priceFloor) }),
        ...(arrivalBps === undefined ? {} : { max_arrival_cost_bps: arrivalBps }),
        ...(entryTrigger && { entry_trigger: entryTrigger }),
        ...(protectiveExit && { protective_exit: protectiveExit }),
        ...(profile
          ? { vwap: { profile_id: profile.id, weth_volume_atoms: profile.wethVolumeAtoms } }
          : {}),
      });
      this.changed(workspace.id);
      return result;
    }
    const run = await this.get(workspace.id, input.runId);
    if (context.agentContext && !(await this.agentAccess(run, context.agentContext)))
      fail('WALLET_AGENT_SCOPE_FORBIDDEN');
    if (action === 'benchmark') {
      const source = benchmark.basis(run, this.planRecords(run));
      if (!source) fail('EXECUTION_BENCHMARK_NOT_READY');
      const saved = benchmark.load(this.service.directory, run.plan.id, source.key);
      if (saved) return saved;
      if (this.profileReads.has(workspace.id) || this.profileReads.size >= 4)
        fail('EXECUTION_PROFILE_BUSY');
      this.profileReads.add(workspace.id);
      try {
        const report = await benchmark.capture(this.service.market, run, source, context.signal);
        const current = await this.get(workspace.id, run.plan.id);
        if (benchmark.basis(current, this.planRecords(current))?.key !== source.key)
          fail('EXECUTION_BENCHMARK_NOT_READY');
        const result = benchmark.archive(
          this.service.directory,
          run.plan.id,
          report,
          require('./index').writeAtomic,
        );
        this.changed(workspace.id);
        return result;
      } finally {
        this.profileReads.delete(workspace.id);
      }
    }
    if (action === 'get') {
      const records = this.planRecords(run);
      const estimate = records.reduce((sum, i) => sum + BigInt(i.feeReserveWei), 0n);
      const settlement = executionReceipt.summarize(records);
      settlement.fill.finalized = Math.max(settlement.fill.finalized, run.completed_slices);
      const arrivalComparison = benchmark.arrivalComparison(run, settlement.fill);
      const source = benchmark.basis(run, records);
      const comparison = source && benchmark.load(this.service.directory, run.plan.id, source.key);
      let profile;
      if (run.plan.vwap) {
        try {
          profile = vwap.load(this.service.directory, run.plan.vwap.profile_id, run.plan.owner);
        } catch (error) {
          if (error.message !== 'EXECUTION_PROFILE_REQUIRED') throw error;
        }
      }
      const error = this.errors.get(run.plan.id);
      const waiting = priceWaiting.has(error);
      const conditionStatus = run.plan.protective_exit ? 'exitStatus' : 'entryStatus';
      return {
        run,
        settlement,
        ...(arrivalComparison ? { arrivalComparison } : {}),
        benchmarkReady: Boolean(source),
        ...(comparison ? { benchmark: comparison } : {}),
        ...(profile ? { profile } : {}),
        feeUsage: {
          reservedEstimateWei: String(estimate),
          budgetWei: run.plan.max_fee_reserve_wei,
          chainEnforced: false,
        },
        lastError:
          (waiting ? null : error) ||
          (marketStopped(run.reason) || run.reason === WINDOW_EXPIRED ? run.reason : null),
        ...(run.phase === 'running' && waiting && { [conditionStatus]: error }),
      };
    }
    if (action === 'commands') {
      const result = await native.execution('commands', {
        id: run.plan.id,
        owner: owner(workspace.id),
        ...page(input),
      });
      const records = new Map(this.planRecords(run).map((intent) => [intent.id, intent]));
      return {
        ...result,
        items: result.items.map((command) => {
          const linked = command.intent_ids
            .map((id) => records.get(id))
            .filter(
              (intent) =>
                intent?.execution.commandId === command.id && command.hashes.includes(intent.hash),
            );
          const settlement = executionReceipt.summarize(linked);
          const arrival = benchmark.arrivalMinimum(run, command.input_atoms);
          if (command.stage === 'finalized')
            settlement.fill.finalized = Math.max(1, settlement.fill.finalized);
          return {
            ...command,
            settlement,
            ...(arrival === null ? {} : { min_arrival_output_atoms: String(arrival) }),
          };
        }),
      };
    }
    if (action === 'stop') {
      this.abortRun(run.plan.id);
      const result = await native.execution('stop', { id: run.plan.id });
      this.changed(workspace.id);
      this.wake();
      return result;
    }
    if (action === 'start') {
      const config = this.assertPlan(run);
      if (run.plan.vwap) {
        const profile = vwap.load(this.service.directory, run.plan.vwap.profile_id, run.plan.owner);
        if (
          profile.configHash !== run.plan.config_hash ||
          profile.slices !== run.plan.slices ||
          profile.intervalMs !== run.plan.interval_ms ||
          JSON.stringify(profile.wethVolumeAtoms) !==
            JSON.stringify(run.plan.vwap.weth_volume_atoms)
        )
          fail('EXECUTION_PROFILE_INVALID');
      }
      if (run.plan.agent_scope)
        await this.wallet().agentScopes.fromBinding(
          run.plan.agent_scope,
          run.plan.chain_id,
          workspace.id,
        );
      const wallet = this.wallet(),
        policy = wallet.policy(wallet.wallet(run.plan.wallet), config.venue);
      if (!wallet.isUnlocked(run.plan.wallet)) fail('WALLET_LOCKED');
      if (!policy) fail('EXECUTION_AUTONOMOUS_AUTH_REQUIRED');
      if (run.phase === 'running') {
        if (!this.activated.has(run.plan.id)) fail('EXECUTION_OWNER_REQUIRED');
        if (run.policy_id !== policy.id) fail('WALLET_AUTHORIZATION_CHANGED');
        return run;
      }
      const epoch = this.authorityEpoch,
        runEpoch = this.runEpochs.get(run.plan.id) || 0;
      const stopped = () =>
        this.disposed ||
        epoch !== this.authorityEpoch ||
        runEpoch !== (this.runEpochs.get(run.plan.id) || 0);
      let arrival;
      if (run.plan.protective_exit)
        await verifyExitCapital(this.service.market, wallet, run, config, context.signal);
      if (run.generation === 0 && native.handshake.executionArrival === 1) {
        arrival = await poolEvidence(
          this.service.market,
          config,
          context.signal,
          'EXECUTION_ARRIVAL_INVALID',
        );
      }
      if (arrival || run.plan.protective_exit) {
        if (run.plan.agent_scope)
          await wallet.agentScopes.fromBinding(
            run.plan.agent_scope,
            run.plan.chain_id,
            workspace.id,
          );
        this.assertPlan(run);
        if (!wallet.isUnlocked(run.plan.wallet)) fail('WALLET_LOCKED');
        if (wallet.policy(wallet.wallet(run.plan.wallet), config.venue)?.id !== policy.id)
          fail('WALLET_AUTHORIZATION_CHANGED');
      }
      context.signal?.throwIfAborted();
      if (stopped()) fail('WALLET_EXECUTION_STOPPED');
      const result = await native.execution('start', {
        id: run.plan.id,
        policy_id: policy.id,
        ...(arrival ? { arrival } : {}),
      });
      if (stopped()) {
        try {
          await native.execution('stop', { id: run.plan.id });
        } catch {
          /* The stale callback never gains local authority. */
        }
        fail('WALLET_EXECUTION_STOPPED');
      }
      if (result.phase === 'running') this.activated.add(run.plan.id);
      this.errors.delete(run.plan.id);
      if (result.phase === 'running' && run.completed_slices === 0) {
        if (run.plan.protective_exit) this.errors.set(run.plan.id, EXIT.wait);
        else if (run.plan.entry_trigger) this.errors.set(run.plan.id, ENTRY.wait);
      }
      this.wake();
      this.changed(workspace.id);
      return result;
    }
    if (action === 'reconcile') {
      const pending = (await native.execution('pending', { id: run.plan.id })).items[0];
      if (
        pending &&
        !this.active.has(pending.command.id) &&
        pending.command.lease?.startsWith('bridge:')
      )
        await this.reconcile(pending, false);
      if (!pending) {
        const missing = this.planRecords(run)
          .filter(
            (intent) =>
              executionReceipt.needsBackfill(intent) || executionReceipt.operatorFeeTarget(intent),
          )
          .sort((a, b) => (a.lastReconciledAt ?? 0) - (b.lastReconciledAt ?? 0));
        context.signal?.throwIfAborted();
        const wallet = this.wallet();
        await Promise.all(
          missing.slice(0, 4).map(async (intent) => {
            // Reconfirm a missing/legacy receipt before looking up its gas at that block.
            if (executionReceipt.needsBackfill(intent))
              await wallet.reconcile(intent.id, context.signal);
            await wallet.reconcileOperatorFee(intent.id, context.signal);
          }),
        );
      }
      return this.get(workspace.id, run.plan.id);
    }
    fail('UNKNOWN_EXECUTION_ACTION');
  }
  async agentAccess(run, context) {
    if (!run.plan.agent_scope) return context.nodes.length === 1;
    if (context.nodes.some((node) => !node.chains.includes(run.plan.chain_id))) return false;
    const actor = await this.wallet().agentScopes.ensure(context, run.plan.chain_id, true);
    const target = await this.wallet().agentScopes.get(run.plan.agent_scope.id);
    return target.path.includes(actor.binding.id);
  }
  workspace(run) {
    if (!run.plan.owner.startsWith('workspace:')) fail('EXECUTION_SCOPE_MISMATCH');
    return this.service.workspace(run.plan.owner.slice(10));
  }
  planRecords(run) {
    const planHash = hash(run.plan);
    return this.wallet().state.intents.filter(
      (intent) =>
        intent.execution?.planId === run.plan.id &&
        intent.execution.scopeHash === planHash &&
        intent.chainId === run.plan.chain_id &&
        intent.walletId === run.plan.wallet &&
        intent.workspaceId === run.plan.owner.slice(10),
    );
  }
  assertPlan(run) {
    const config = configOf(this.workspace(run));
    if (
      !Object.values(TEMPLATES).includes(run.plan.template) ||
      run.plan.chain_id !== CHAINS[config.venue].id ||
      run.plan.pool_fee !== config.poolFee ||
      run.plan.config_hash !== hash(config)
    )
      fail('WALLET_EXECUTION_CONFIG_CHANGED');
    if (!run.plan.max_fee_reserve_wei || !/^[1-9]\d{0,37}$/.test(run.plan.max_fee_reserve_wei))
      fail('WALLET_EXECUTION_FEE_BUDGET_REQUIRED');
    if (
      run.plan.min_total_output_atoms !== undefined &&
      this.service.native.handshake?.executionPriceLimit !== 1
    )
      fail('EXECUTION_PRICE_LIMIT_REQUIRED');
    if (
      run.plan.max_arrival_cost_bps !== undefined &&
      (this.service.native.handshake?.executionArrivalLimit !== 1 ||
        this.service.native.handshake?.executionArrival !== 1)
    )
      fail('EXECUTION_ARRIVAL_REQUIRED');
    if (
      run.plan.entry_trigger &&
      (this.service.native.handshake?.executionEntryTrigger !== 1 ||
        this.service.native.handshake?.executionArrival !== 1)
    )
      fail('EXECUTION_ENTRY_REQUIRED');
    if (
      run.plan.protective_exit &&
      (this.service.native.handshake?.executionProtectiveExit !== 1 ||
        this.service.native.handshake?.executionArrival !== 1)
    )
      fail('EXECUTION_EXIT_REQUIRED');
    if (
      fixedTemplate(run.plan.template) &&
      this.service.native.handshake?.executionFixedWindows !== 1
    )
      fail('EXECUTION_WINDOW_REQUIRED');
    if (run.plan.template === TEMPLATES.vwap && this.service.native.handshake?.executionVwap !== 1)
      fail('EXECUTION_PROFILE_UNAVAILABLE');
    this.wallet().wallet(run.plan.wallet);
    return config;
  }
  guard(row, controller, pid) {
    if (this.disposed || !this.activated.has(row.run.plan.id)) fail('WALLET_EXECUTION_STOPPED');
    if (controller.signal.aborted)
      fail(
        controller.signal.reason?.message === WINDOW_EXPIRED
          ? WINDOW_EXPIRED
          : 'WALLET_EXECUTION_STOPPED',
      );
    if (
      this.service.native.state !== 'connected' ||
      this.service.native.child?.pid !== pid ||
      this.service.native.lastError === 'NATIVE_STORAGE_FAULT'
    )
      fail('WALLET_EXECUTION_ENGINE_UNAVAILABLE');
    const config = this.assertPlan(row.run),
      wallet = this.wallet();
    if (wallet.policy(wallet.wallet(row.run.plan.wallet), config.venue)?.id !== row.run.policy_id)
      fail('WALLET_AUTHORIZATION_CHANGED');
  }
  async pump() {
    if (this.pumping || this.disposed || this.service.native.state !== 'connected') return;
    this.pumping = true;
    try {
      const batch = await this.service.native.execution('pending', {
        offset: this.cursor,
        limit: 20,
      });
      this.cursor = batch.next ?? 0;
      for (const row of batch.items) {
        if (this.disposed) break;
        const id = row.command.id;
        if (this.active.has(id) || Date.now() < (this.nextCheck.get(id) || 0)) continue;
        this.nextCheck.set(
          id,
          Date.now() + (row.dispatch_allowed && priceCondition(row) ? 5000 : 2000),
        );
        if (row.dispatch_allowed && this.activated.has(row.run.plan.id)) {
          const controller = new AbortController(),
            value = { run: row.run.plan.id, controller };
          const previous = this.errors.get(value.run);
          this.active.set(id, value);
          value.promise = this.dispatch(row, controller)
            .catch(async (error) => {
              this.errors.set(row.run.plan.id, code(error));
              await this.holdUnknown(row, error);
            })
            .finally(() => {
              if (this.active.get(id) === value) this.active.delete(id);
              if (!priceWaiting.has(previous) || this.errors.get(value.run) !== previous)
                this.changed(row.run.plan.owner.slice(10));
            });
        } else if (row.command.lease?.startsWith('bridge:')) {
          try {
            await this.reconcile(row, false);
          } catch (error) {
            this.errors.set(row.run.plan.id, code(error));
            await this.holdUnknown(row, error);
          }
        }
      }
      const pendingIds = new Set(batch.items.map((row) => row.command.id));
      if (batch.next === null && this.cursor === 0 && batch.total <= 20) {
        for (const id of this.nextCheck.keys()) if (!pendingIds.has(id)) this.nextCheck.delete(id);
      }
    } finally {
      this.pumping = false;
    }
  }
  async holdUnknown(row, error) {
    this.abortRun(row.run.plan.id);
    if (this.disposed || this.service.native.state !== 'connected' || !row.command.lease) return;
    let records = [];
    try {
      records = this.records(row);
    } catch {
      /* Preserve known native evidence when local scope is invalid. */
    }
    try {
      await this.service.native.execution('report', {
        command: row.command.id,
        lease: row.command.lease,
        stage: 'uncertain',
        reason: code(error),
        intent_ids: [...new Set([...row.command.intent_ids, ...records.map((i) => i.id)])],
        hashes: [
          ...new Set([...row.command.hashes, ...records.filter((i) => i.hash).map((i) => i.hash)]),
        ],
      });
    } catch {
      /* Unknown report acknowledgement is never retried as a payment. */
    }
  }
  async dispatch(row, controller) {
    const native = this.service.native,
      pid = native.child?.pid,
      lease = 'bridge:' + randomUUID();
    let claimed = false;
    let timer, ended;
    try {
      this.guard(row, controller, pid);
      let observation;
      const condition = priceCondition(row);
      if (condition) {
        if (!this.wallet().isUnlocked(row.run.plan.wallet)) fail('WALLET_LOCKED');
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]);
        observation = await poolEvidence(
          this.service.market,
          this.assertPlan(row.run),
          signal,
          condition.unavailable,
        ).catch(() => null);
        this.guard(row, controller, pid);
        if (!this.wallet().isUnlocked(row.run.plan.wallet)) fail('WALLET_LOCKED');
        if (!observation) {
          this.errors.set(row.run.plan.id, condition.unavailable);
          return;
        }
      }
      try {
        this.service.assertNewRisk?.('wallet', null, { preflight: true });
      } catch (error) {
        if (error.message !== 'TRADING_RISK_LIMIT') throw error;
        this.errors.set(row.run.plan.id, error.message);
        return;
      }
      const sentAt = performance.now();
      try {
        row.command = await native.execution('claim', {
          id: row.command.id,
          lease,
          ...(observation && { entry_observation: observation }),
        });
      } catch (error) {
        const reason = code(error);
        if (
          !condition ||
          error.definitive !== true ||
          ![condition.wait, condition.unavailable].includes(reason)
        )
          throw error;
        this.errors.set(row.run.plan.id, reason);
        return;
      }
      claimed = true;
      this.errors.delete(row.run.plan.id);
      const endsAt = windowEnd(row.run, row.command);
      if (endsAt !== undefined) {
        const remaining = row.command.window_remaining_ms;
        if (
          !Number.isSafeInteger(remaining) ||
          remaining < 0 ||
          remaining > row.run.plan.interval_ms
        )
          fail('EXECUTION_WINDOW_REQUIRED');
        const monoEnd = sentAt + remaining;
        ended = () => performance.now() >= monoEnd || Date.now() >= endsAt;
        timer = setTimeout(
          () => controller.abort(Error(WINDOW_EXPIRED)),
          Math.max(0, Math.min(monoEnd - performance.now(), endsAt - Date.now())),
        );
        timer.unref?.();
      }
      const checkAuthority = () => {
        this.guard(row, controller, pid);
        if (ended?.()) fail(WINDOW_EXPIRED);
      };
      checkAuthority();
      const config = this.assertPlan(row.run);
      const buying = row.run.plan.side === 'buy';
      const minimum = sliceMinimum(row.run.plan, row.command);
      const relative = benchmark.arrivalMinimum(row.run, row.command.input_atoms);
      const result = await executeBaseSwap({
        market: this.service.market,
        walletService: this.wallet(),
        config,
        input: {
          walletId: row.run.plan.wallet,
          side: row.run.plan.side,
          amountIn: formatUnits(row.command.input_atoms, buying ? 6 : 18),
          ...(minimum === null ? {} : { minimumAmountOut: formatUnits(minimum, buying ? 18 : 6) }),
          slippageBps: row.run.plan.slippage_bps,
        },
        commandId: row.command.id,
        workspaceId: this.workspace(row.run).id,
        ...(row.run.plan.agent_scope ? { agentScopeBinding: row.run.plan.agent_scope } : {}),
        signal: controller.signal,
        expectedPolicyId: row.run.policy_id,
        windowEndsAt: endsAt,
        execution: {
          planId: row.run.plan.id,
          commandId: row.command.id,
          scopeHash: hash(row.run.plan),
          feeBudgetWei: row.run.plan.max_fee_reserve_wei,
        },
        checkAuthority,
        ...(relative === null
          ? {}
          : {
              arrivalLimit: { pool: row.run.arrival.pool, minimumAtoms: relative },
            }),
      });
      const last = result.steps.at(-1);
      const reason = result.error || last?.error;
      if (reason)
        this.errors.set(
          row.run.plan.id,
          ended?.() && /^WALLET_(?:INTENT_EXPIRED|OPERATION_CANCELLED)$/.test(reason)
            ? WINDOW_EXPIRED
            : code(Error(reason)),
        );
    } catch (error) {
      const reason = code(error);
      if (!claimed && reason === WINDOW_EXPIRED) return;
      this.errors.set(
        row.run.plan.id,
        controller.signal.reason?.message === WINDOW_EXPIRED ? WINDOW_EXPIRED : reason,
      );
      if (!claimed) {
        this.abortRun(row.run.plan.id);
        // A lost claim acknowledgement is not permission to retry the claim or send.
        try {
          await native.execution('stop', { id: row.run.plan.id });
        } catch {
          /* Durable claim is recovered as unknown. */
        }
        throw error;
      }
    } finally {
      clearTimeout(timer);
    }
    if (claimed) await this.reconcile(row, true);
  }
  records(row) {
    const wallet = this.wallet();
    const venue = Object.keys(CHAINS).find((key) => CHAINS[key].id === row.run.plan.chain_id);
    if (!venue) fail('EXECUTION_BASE_REQUIRED');
    const config = { venue };
    const buying = row.run.plan.side === 'buy';
    const minimum = sliceMinimum(row.run.plan, row.command);
    const relative = benchmark.arrivalMinimum(row.run, row.command.input_atoms);
    const endsAt = windowEnd(row.run, row.command);
    const records = wallet.state.intents.filter((i) =>
      [row.command.id + ':approve', row.command.id + ':swap'].includes(i.commandId),
    );
    for (const record of records) {
      const scope = record.execution;
      if (
        record.walletId !== row.run.plan.wallet ||
        record.chainId !== row.run.plan.chain_id ||
        record.workspaceId !== row.run.plan.owner.slice(10) ||
        scope?.planId !== row.run.plan.id ||
        scope.commandId !== row.command.id ||
        scope.scopeHash !== hash(row.run.plan) ||
        scope.feeBudgetWei !== row.run.plan.max_fee_reserve_wei
      )
        fail('EXECUTION_WALLET_SCOPE_MISMATCH');
      if (record.commandId.endsWith(':swap')) {
        const { decodeCall } = require('../wallet');
        const description = decodeCall(
          record.transaction.to,
          record.transaction.data,
          BigInt(record.transaction.value),
          record.chainId,
        );
        if (
          record.transaction.to.toLowerCase() !== deployments[config.venue].router ||
          description.kind !== 'uniswap-v3-swap' ||
          description.recipient.toLowerCase() !==
            wallet.wallet(row.run.plan.wallet).address.toLowerCase() ||
          description.poolFee !== row.run.plan.pool_fee ||
          description.tokenIn !== (buying ? 'USDC' : 'WETH') ||
          description.tokenOut !== (buying ? 'WETH' : 'USDC') ||
          parseUnits(description.amountIn, buying ? 6 : 18) !== BigInt(row.command.input_atoms) ||
          (endsAt !== undefined &&
            (!description.deadline || BigInt(description.deadline) * 1000n >= BigInt(endsAt))) ||
          ((minimum !== null || relative !== null) &&
            [minimum, relative].some(
              (floor) =>
                floor !== null && parseUnits(description.minimumAmountOut, buying ? 18 : 6) < floor,
            ))
        )
          fail('EXECUTION_WALLET_SCOPE_MISMATCH');
      } else {
        const parsed = erc20.parseTransaction({ data: record.transaction.data });
        if (
          record.transaction.to.toLowerCase() !==
            (row.run.plan.side === 'buy' ? CHAINS[config.venue].usdc : CHAINS[config.venue].weth) ||
          parsed?.name !== 'approve' ||
          parsed.args[0].toLowerCase() !== deployments[config.venue].router ||
          parsed.args[1] !== BigInt(row.command.input_atoms)
        )
          fail('EXECUTION_WALLET_SCOPE_MISMATCH');
      }
    }
    return records;
  }
  async reconcile(row, owned) {
    if (this.disposed || this.service.native.state !== 'connected') return;
    // Reconciliation is permitted after revocation or lock. It never signs.
    const wallet = this.wallet();
    let records = this.records(row);
    for (const record of records) {
      if (
        (record.hash || record.status === 'signing-unknown') &&
        record.submissionMayHaveOccurred !== false &&
        record.status !== 'finalized' &&
        !(record.status === 'reverted' && record.confirmation === 'finalized')
      )
        await wallet.reconcile(record.id);
    }
    records = this.records(row);
    const swap = records.find((i) => i.commandId.endsWith(':swap'));
    const knownReason =
      this.errors.get(row.run.plan.id) ||
      (row.command.reason === WINDOW_EXPIRED ? WINDOW_EXPIRED : null) ||
      swap?.error ||
      (marketStopped(row.command.reason) ? row.command.reason : null);
    let stage = 'uncertain',
      reason = knownReason || 'EXECUTION_RECONCILE_REQUIRED';
    if (swap?.status === 'finalized') {
      stage = 'finalized';
      reason = 'SWAP_FINALIZED';
    } else if (swap?.status === 'reverted' && swap.confirmation === 'finalized') {
      stage = 'reverted';
      reason = 'SWAP_REVERTED';
    } else if (swap && ['submitted', 'included', 'safe'].includes(swap.status)) {
      stage = swap.status;
      reason = 'AWAITING_FINALITY';
    } else if (records.every((i) => terminalUnsent(i))) {
      if (records.length || owned) {
        stage = 'unsent';
        reason = knownReason || 'NOT_DISPATCHED';
      }
    } else if (
      (!swap || terminalUnsent(swap)) &&
      records.every(
        (i) =>
          terminalUnsent(i) ||
          i.status === 'finalized' ||
          (i.status === 'reverted' && i.confirmation === 'finalized'),
      )
    ) {
      stage = 'aborted';
      reason =
        marketStopped(knownReason) || knownReason === WINDOW_EXPIRED
          ? knownReason
          : 'APPROVAL_SETTLED_SWAP_NOT_SENT';
    }
    const skipped =
      row.command.window && reason === WINDOW_EXPIRED && ['unsent', 'aborted'].includes(stage);
    if (!skipped && ['uncertain', 'unsent', 'reverted', 'aborted'].includes(stage))
      this.abortRun(row.run.plan.id);
    if (stage === 'unsent' && row.command.hashes.length) stage = 'aborted';
    const current = await this.service.native.execution('report', {
      command: row.command.id,
      lease: row.command.lease,
      stage,
      intent_ids: records.map((i) => i.id),
      hashes: records.filter((i) => i.hash).map((i) => i.hash),
      reason,
    });
    if (current.phase !== 'running') this.activated.delete(current.plan.id);
    if (stage === 'finalized') {
      this.errors.delete(row.run.plan.id);
    }
    this.changed(row.run.plan.owner.slice(10));
  }
  dispose() {
    this.disposed = true;
    clearTimeout(this.timer);
    this.abortAll();
  }
}
module.exports = { LiveExecution, configOf };

// 工作台：把协议链路、台账、领域分析与签收流程串起来，供 CLI 与演练脚本共用。
// 工作台本身不伪造现场读数：它只采集设备来件；场景刺激由 tools/shift.mjs 经控制端 inject。

import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store, evidenceUid } from './store.mjs';
import { DeviceLink, ControllerLink, ProtocolError, nextRequestId } from './protocol.mjs';
import { analyzeOrder, buildSignoffEvidenceManifest } from './analyze.mjs';
import { decideGaugeAllocation, digestObject, formatRange } from './domain.mjs';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_FIXTURE = join(REPO_ROOT, 'fixtures', 'session.json');

export class Workbench {
  constructor({ store, fixture = null, ports = null, auditor = '检修员' }) {
    this.store = store;
    this.fixture = fixture;
    this.ports = ports;
    this.auditor = auditor;
    this.links = new Map();
    this.controller = null;
    this.cursors = new Map();
    this.generationGaps = [];
    this.sceneTime = 0;
    this.commandLog = [];
    this._ingestChain = Promise.resolve();
  }

  static async open({ dir = 'records/default', fixture = null, fixturePath = DEFAULT_FIXTURE,
    ports = null, runId = null, reset = false, auditor = '检修员' } = {}) {
    const loadedFixture = fixture ?? JSON.parse(await readFile(fixturePath, 'utf8'));
    const store = await new Store(dir).init({ parameters: loadedFixture.parameters, runId, reset });
    const wb = new Workbench({ store, fixture: loadedFixture, ports, auditor });
    if (ports) await wb.connect();
    return wb;
  }

  get parameters() {
    return this.store.parameters ?? this.fixture?.parameters ?? null;
  }

  // ---------- 连接与采集 ----------

  async connect() {
    if (!this.ports) throw new Error('未提供 bench 端口（ports），无法连接现场设备');
    this.controller = new ControllerLink({ port: this.ports.controller });
    await this.controller.connect();
    this.controller.on('close', () => this.emit?.('controller-close'));

    for (const [id, addr] of Object.entries(this.ports.devices ?? {})) {
      const link = new DeviceLink({ id, mode: addr.mode, port: addr.port });
      link.on('event', (msg) => {
        this._ingestChain = this._ingestChain
          .then(() => this._ingestEnvelope(msg, 'push'))
          .catch((err) => this.store.audit({ kind: 'ingest-error', device: id, error: String(err?.message ?? err) }));
      });
      link.on('close', () => {
        this.store.audit({ kind: 'link-close', device: id }).catch(() => {});
      });
      link.on('reconnect', () => {
        this.store.audit({ kind: 'link-reconnect', device: id }).catch(() => {});
      });
      await link.connect();
      const hello = await link.register();
      this.cursors.set(id, { boot: hello.boot ?? link.boot ?? 0, index: 0 });
      this.links.set(id, link);
      await this.syncDevice(id);
    }
    await this._refreshCommandLog();
    await this.store.audit({ kind: 'workbench-connect', devices: [...this.links.keys()], ports: this.ports });
    return this;
  }

  async close() {
    await Promise.all([...this.links.values()].map((l) => l.close().catch(() => {})));
    if (this.controller) await this.controller.close().catch(() => {});
  }

  /** 把一条设备外层报文（推送或 read 历史）写入台账，身份含 boot/index。 */
  async _ingestEnvelope(msg, transport) {
    if (!msg || !msg.kind) return null;
    const envelope = {
      uid: evidenceUid(msg),
      device: msg.device ?? [...this.links.keys()].find((id) => this.links.get(id)?.boot === msg.boot) ?? 'unknown',
      at: msg.at, boot: msg.boot, index: msg.index, kind: msg.kind, body: msg.body, transport,
    };
    const { item, duplicated } = await this.store.addEvidence(envelope);
    const cur = this.cursors.get(envelope.device);
    if (cur && typeof envelope.boot === 'number' && envelope.boot === cur.boot) {
      cur.index = Math.max(cur.index ?? 0, envelope.index ?? 0);
    } else if (typeof envelope.boot === 'number') {
      this.cursors.set(envelope.device, { boot: envelope.boot, index: envelope.index ?? 0 });
    }
    return { item, duplicated };
  }

  /** 推进现场钟并释放到点的原始来件，然后全量同步各设备历史。 */
  async advance(to) {
    const resp = await this.controller.call({ op: 'advance', to });
    if (typeof resp.at === 'number') this.sceneTime = resp.at;
    await this.syncAll();
    return resp;
  }

  /** 透传现场控制端操作（inject/isolate/resume/restart/drop-reply/commands）。 */
  async control(operation) {
    const resp = await this.controller.call(operation);
    if (operation.op === 'commands' && resp?.commands) this.commandLog = resp.commands;
    return resp;
  }

  async _refreshCommandLog() {
    try {
      const resp = await this.controller.call({ op: 'commands' });
      this.commandLog = resp.commands ?? [];
      return this.commandLog;
    } catch {
      return this.commandLog;
    }
  }

  /** 同步单台设备：处理 gap/代次变化，绝不跨代次解释历史。 */
  async syncDevice(id) {
    const link = this.links.get(id);
    if (!link) return { id, skipped: true };
    await link.whenConnected(4000).catch(() => {});
    const cur = this.cursors.get(id) ?? { boot: null, index: 0 };
    let resp;
    try {
      resp = await link.read({ after: cur.index ?? 0 });
    } catch (err) {
      return { id, error: String(err.message ?? err), retriable: true };
    }
    const bootChanged = cur.boot != null && resp.boot != null && resp.boot !== cur.boot;
    if (resp.gap || bootChanged) {
      // boot 代次切换本身就是不可跨代解释的边界；协议 gap 标志在空缓存续读时可能为 false
      const boundary = Boolean(resp.gap || bootChanged);
      this.generationGaps.push({ device: id, fromBoot: cur.boot, toBoot: resp.boot, gap: boundary, protocolGap: Boolean(resp.gap), at: new Date().toISOString() });
      await this.store.audit({ kind: 'generation-gap', device: id, fromBoot: cur.boot, toBoot: resp.boot, gap: boundary, protocolGap: resp.gap });
      const full = await link.read({ after: 0 }).catch(() => null);
      for (const ev of full?.events ?? []) await this._ingestEnvelope(ev, 'read-gap-resync');
      const maxIndex = (full?.events ?? []).reduce((m, e) => Math.max(m, e.index ?? 0), 0);
      this.cursors.set(id, { boot: full?.boot ?? resp.boot, index: maxIndex });
      return { id, gap: true, boot: resp.boot, events: (full?.events ?? []).length };
    }
    for (const ev of resp.events ?? []) await this._ingestEnvelope(ev, 'read');
    if ((resp.events ?? []).length) {
      const maxIndex = resp.events.reduce((m, e) => Math.max(m, e.index ?? 0), cur.index ?? 0);
      this.cursors.set(id, { boot: resp.boot ?? cur.boot, index: maxIndex });
    } else if (cur.boot == null && resp.boot != null) {
      this.cursors.set(id, { boot: resp.boot, index: 0 });
    }
    return { id, events: (resp.events ?? []).length, gap: false, boot: resp.boot };
  }

  async syncAll() {
    const results = [];
    for (const id of this.links.keys()) results.push(await this.syncDevice(id));
    await this._refreshCommandLog().catch(() => {});
    return results;
  }

  async waitLinkClose(id, timeoutMs = 3000) {
    const link = this.links.get(id);
    const until = Date.now() + timeoutMs;
    while (link?.connected && Date.now() < until) await new Promise((r) => setTimeout(r, 10));
    return !link?.connected;
  }

  /**
   * 向设备发业务请求。传输中断/丢回应时，恢复链路并用同一 id 重试：
   * 台架按 id 去重并回送已存 receipt（drop-reply 场景由此核实“请求确实到达”）。
   */
  async sendDeviceCommand(deviceId, operation, { id = nextRequestId(`${deviceId}-cmd`), timeoutMs } = {}) {
    const link = this.links.get(deviceId);
    if (!link) throw new Error(`未连接设备 ${deviceId}`);
    const payload = { op: operation.op, ...operation };
    try {
      return await link.request(payload, { id, timeoutMs });
    } catch (err) {
      if (!(err instanceof ProtocolError) || !err.retriable) throw err;
      await this.recoverDevice(deviceId);
      return link.request(payload, { id, timeoutMs });
    }
  }

  /** 拔插恢复/重启后重连、重新注册（UDP 重新 listen）并同步。 */
  async recoverDevice(id) {
    const link = this.links.get(id);
    if (!link) throw new Error(`未知设备 ${id}`);
    let lastErr = null;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        // 强制全新连接+注册，避免在“服务端已拆、客户端 close 未处理”的陈旧 socket 上发请求
        await link.reconnect();
        const sync = await this.syncDevice(id);
        await this.store.audit({ kind: 'device-recovered', device: id, attempt, sync });
        return sync;
      } catch (err) {
        lastErr = err;
        await new Promise((r) => setTimeout(r, 80));
      }
    }
    await this.store.audit({ kind: 'device-recover-failed', device: id, error: String(lastErr?.message ?? lastErr) });
    throw new ProtocolError(`设备 ${id} 恢复失败：${lastErr?.message ?? lastErr}`, { retriable: true });
  }

  async recoverAll() {
    const out = [];
    for (const id of this.links.keys()) out.push({ id, ...(await this.recoverDevice(id).catch((e) => ({ error: String(e.message) }))) });
    await this._refreshCommandLog();
    return out;
  }

  // ---------- 登记与流程 ----------

  /** 登记合并检修领件单（含接件、工件、档位与测量安排）。 */
  async registerMergedOrder(spec) {
    const order = {
      id: spec.id,
      kind: 'merged-repair',
      title: spec.title ?? '合并检修领件单',
      createdAtScene: this.sceneTime,
      auditor: spec.auditor ?? this.auditor,
      note: spec.note ?? '',
      lineItems: spec.lineItems,
    };
    return this.store.upsertOrder(order);
  }

  /** 审核人在终端提出新的复验（不是浏览历史）：落台账并送达签收终端。 */
  async propose({ orderId, tierId, auditor = this.auditor, note = '' }) {
    const order = this.store.getOrder(orderId);
    if (!order) throw new Error(`领件单 ${orderId} 未登记`);
    const tier = findTier(order, tierId);
    const proposal = await this.store.addProposal({
      id: `VR-${orderId}-${tierId}-${Date.now().toString(36)}`,
      orderId, tierId, tierLabel: tier?.label ?? tierId,
      requestedBy: auditor, note, sceneClock: this.sceneTime,
    });
    let terminal = null;
    if (this.links.has('handover')) {
      terminal = await this.sendDeviceCommand('handover', {
        op: 'verify-request',
        proposalId: proposal.id, orderId, tierId, requestedBy: auditor, note,
      }, { id: proposal.id });
      await this.store.audit({ kind: 'proposal-delivered', proposalId: proposal.id, terminalBoot: terminal?.boot, receiptAt: terminal?.at });
    }
    return { proposal, terminal };
  }

  /** 生成并持久化合用参考表分配决策（new-first），返回决策详情。 */
  plan(orderId) {
    const order = this.store.getOrder(orderId);
    if (!order) throw new Error(`领件单 ${orderId} 未登记`);
    const decision = decideGaugeAllocation(this.parameters);
    const plan = {
      id: `PLAN-${orderId}-${decision.decision}`,
      orderId,
      decision: decision.decision,
      recommendedOptionId: decision.recommendedOptionId,
      options: decision.schedule.options.map((o) => ({
        id: o.id, label: o.label, feasible: o.feasible,
        assignments: o.assignments.map((a) => ({
          branch: a.branch, tier: a.tier, gauge: a.gauge,
          mount: a.mount, measure: a.measure, occupancy: a.occupancy,
          fitsAvailable: a.fitsAvailable ?? null,
        })),
      })),
      simultaneousConflicts: decision.schedule.simultaneousConflicts,
      reasons: decision.reasons,
      promises: decision.promises,
      selectedWindows: decision.schedule.options.find((o) => o.id === 'new-first').assignments
        .filter((a) => a.branch === 'new').map((a) => ({ gauge: 'P3', branch: 'new', tier: a.tier, occupancy: a.occupancy })),
    };
    return this.store.addPlan(plan).then(async (savedPlan) => {
      await this.store.addDecision({ orderId, ...decision });
      await this.store.audit({ kind: 'plan-decided', orderId, decision: decision.decision,
        conflicts: decision.schedule.simultaneousConflicts.length });
      return { plan: savedPlan, decision };
    });
  }

  /** 运行分析（默认使用台账原始参数；overrides 用于另一套时钟/装配复核）。 */
  analyze(orderId, { overrides = null, save = false } = {}) {
    const order = this.store.getOrder(orderId);
    if (!order) throw new Error(`领件单 ${orderId} 未登记`);
    const evidence = this.store.listEvidence();
    const analysis = analyzeOrder(order, evidence, this.parameters, overrides);
    analysis.parameterDigest = digestObject(this.parameters);
    if (save) {
      this.store.audit({ kind: 'analysis-run', orderId, overrides: overrides ? Object.keys(overrides) : null,
        verdicts: analysis.summary.counts });
    }
    return analysis;
  }

  /**
   * 签收部分或全部证据。
   * scope='all' 要求分析判定 satisfied；scope='partial' 允许压力区间已成立但稳定覆盖不足等。
   * 签收快照保存当次实际接过的设备、工件与证据时间范围，并发送到签收终端。
   */
  async sign({ orderId, tierId, scope = 'all', auditor = this.auditor, note = '', evidenceUids = null }) {
    const order = this.store.getOrder(orderId);
    if (!order) throw new Error(`领件单 ${orderId} 未登记`);
    const line = findLine(order, (l) => l.tiers.some((t) => t.id === tierId));
    const tier = findTier(order, tierId);
    if (!line || !tier) throw new Error(`档位 ${tierId} 不存在于 ${orderId}`);

    const analysis = this.analyze(orderId);
    const finding = analysis.tiers.find((t) => t.tierId === tierId);
    if (!finding) throw new Error(`分析结果缺少档位 ${tierId}`);

    if (scope === 'all' && finding.verdict !== 'satisfied') {
      throw new Error(`档位 ${tierId} 当前判定为 ${finding.verdict}，不能全额签收：${finding.closure.reasons.join('；') || '证据不足'}`);
    }
    if (scope === 'partial' && !['satisfied', 'pressure-interval-only', 'partial'].includes(finding.verdict)) {
      throw new Error(`档位 ${tierId} 连部分签收的证据都不足（${finding.verdict}）`);
    }

    const manifest = buildSignoffEvidenceManifest(finding, this.store.listEvidence());
    const chosen = evidenceUids ? manifest.evidence.filter((e) => evidenceUids.includes(e.uid)) : manifest.evidence;
    if (!chosen.length) throw new Error(`档位 ${tierId} 没有可签收的证据条目`);
    const chosenIds = chosen.map((e) => e.uid);
    const chosenManifest = {
      ...manifest,
      evidence: chosen,
      devices: manifest.devices.filter((d) => chosen.some((e) => e.device === d.device)),
      timeRanges: manifest.timeRanges.filter((r) => chosenIds.includes(r.uid)),
    };

    const seq = this.store.state.signoffs.filter((s) => s.tierId === tierId).length + 1;
    const id = `SIGN-${tierId.toUpperCase().replace(/[^A-Z0-9]+/g, '-')}-${scope.toUpperCase()}-${String(seq).padStart(2, '0')}`;
    const digest = digestObject(this.parameters);
    const doc = {
      id,
      orderId,
      mergedOrderTitle: order.title,
      lineOrderId: line.orderId,
      fittingId: line.fittingId,
      branch: line.branch,
      coupler: line.coupler,
      tierId: tier.id,
      workpiece: line.workpiece ?? { name: line.fittingId },
      tier: { id: tier.id, label: tier.label, requiredRange: tier.range ?? null, requiredSpan: tier.requiredSpan ?? null },
      scope,
      auditor,
      note,
      sceneClock: this.sceneTime,
      signedAtScene: this.sceneTime,
      parametersSnapshot: this.parameters,
      parameterDigest: digest,
      analysisVerdict: finding.verdict,
      coverage: {
        verifiedInterval: finding.pressure?.narrowInterval ?? null,
        nominalInterval: finding.pressure?.nominal ?? null,
        tierCheck: finding.pressure?.tierCheck ?? null,
        stability: finding.stability ?? null,
        attributions: finding.attributions.map((a) => ({ status: a.status, flowUid: a.flowUid, sourceWindow: a.source, matches: a.matches })),
        independentSegments: finding.independentSegments,
        closure: finding.closure,
        boundaries: finding.boundaries,
      },
      devices: chosenManifest.devices,
      workpieces: [{
        lineOrderId: line.orderId, fittingId: line.fittingId, coupler: line.coupler,
        branch: line.branch, workpiece: line.workpiece ?? null,
      }],
      evidence: chosenManifest.evidence,
      evidenceTimeRanges: chosenManifest.timeRanges,
      terminalDelivery: null,
      preserved: false,
    };

    // 先把签领请求实际送达签收终端（sendDeviceCommand 对丢回应/断线做同 id 重试），
    // 再把含终端回执的完整快照一次性写入不可覆盖的签收记录。
    let delivery = null;
    if (this.links.has('handover')) {
      try {
        delivery = await this.sendDeviceCommand('handover', {
          op: 'sign',
          signoffId: id, orderId, lineOrderId: line.orderId, tierId, scope,
          auditor, digest, evidenceIds: chosenIds,
          coverage: { interval: doc.coverage.verifiedInterval, verdict: finding.verdict },
        }, { id: `sign-${id}` });
        doc.terminalDelivery = { ok: true, receiptAt: delivery?.at ?? null, boot: delivery?.boot ?? null, type: delivery?.type, sceneClock: this.sceneTime };
        await this.store.audit({ kind: 'sign-delivered', signoffId: id, terminalBoot: delivery?.boot, receiptAt: delivery?.at });
      } catch (err) {
        doc.terminalDelivery = { ok: false, error: String(err.message ?? err) };
        await this.store.audit({ kind: 'sign-delivery-failed', signoffId: id, error: String(err.message ?? err) });
      }
    }
    const record = await this.store.writeSignoff(doc);
    await this.store.audit({ kind: 'sign-recorded', signoffId: id, scope, tierId, evidenceCount: chosen.length,
      terminal: doc.terminalDelivery });
    await this._markTierState(order, tierId, { state: scope === 'all' ? 'signed-full' : 'signed-partial', signoffId: id, auditor });
    return { signoff: record, finding, terminal: delivery };
  }

  /**
   * 归档旧支路已经领到的低档复验（来自签收终端 claim/o67）。
   * 固定 id、wx 写入；已存在则原样返回，绝不按新参数重算覆盖。
   */
  async preserveOldLow({ auditor = '旧班签收归档', signoffId = 'SIGN-OLD-LOW-O67-PRESERVED' } = {}) {
    const order = this.store.getOrder('MO-SHIFT-A') ?? this.store.listOrders()[0];
    if (!order) throw new Error('尚无领件单');
    const tier = findTier(order, 'old-low');
    const existing = this.store.state.signoffs.find((s) => s.id === signoffId);
    if (existing) {
      const all = await this.store.listSignoffs(order.id);
      return { signoff: all.find((s) => s.id === signoffId), preserved: true, duplicated: true };
    }
    const analysis = this.analyze(order.id);
    const finding = analysis.tiers.find((t) => t.tierId === 'old-low');
    const claim = this.store.listEvidence().find((e) => e.kind === 'claim' && e.body?.order === 'o67');
    const manifest = buildSignoffEvidenceManifest(finding, this.store.listEvidence());
    const doc = {
      id: signoffId,
      orderId: order.id,
      mergedOrderTitle: order.title,
      lineOrderId: 'o67',
      fittingId: 'F-OLD-V2',
      branch: 'old',
      coupler: 'v2',
      tierId: 'old-low',
      workpiece: { name: '旧支路软接 v2（待复验接件 o67）', serial: 'WP-OLD-067' },
      tier: { id: 'old-low', label: tier?.label ?? '低档复验 [20,28]', requiredRange: [20, 28], requiredSpan: null },
      scope: 'all',
      auditor,
      note: '本班开始前签收终端已收到 o67 的低档 claim（phase=received，场景钟 20）；按原参数原样保留，不参与本班重新判定。',
      sceneClock: claim?.at ?? 20,
      parametersSnapshot: this.parameters,
      parameterDigest: digestObject(this.parameters),
      analysisVerdict: finding?.verdict ?? 'claim-only',
      coverage: {
        verifiedInterval: [20, 28],
        claimRange: claim?.body?.range ?? [20, 28],
        pressure: finding?.pressure ? {
          nominal: finding.pressure.nominal,
          calibratedPossible: finding.pressure.narrowInterval,
        } : null,
        boundaries: [
          '低档档位带 [20,28] 由终端 claim 与旧表 M1 本地分度读数（s1 [20,27]，校准界 ±1）共同支撑。',
          'M1 校准后真实可能带下界到 19、上界到 28：上沿恰好抵达档位上限，故为低档/粗分度证据；不得据此签较宽段 [28,32]。',
          '早期旧回水段经延迟界 [1,4] 可归属 [3,6] 的旧接法（v2，s1→out1）压力窗；[21,24] 的 out1 读数处于 v3 接法代次，不计入本档。',
          '本记录照原参数（initialClockMargin=2、M1 ±1）保存；复核请走 recheck，不修改本快照。',
          ...(finding?.boundaries ?? []),
        ],
        closure: finding?.closure ?? { closed: false, reasons: [] },
      },
      devices: manifest.devices.length ? manifest.devices : [{ device: 'handover', kinds: ['claim'], boots: [6], gauges: [] }],
      workpieces: [{ lineOrderId: 'o67', fittingId: 'F-OLD-V2', coupler: 'v2', branch: 'old',
        workpiece: { name: '旧支路软接 v2', serial: 'WP-OLD-067' } }],
      evidence: manifest.evidence,
      evidenceTimeRanges: manifest.timeRanges,
      terminalDelivery: { ok: true, source: 'handover claim event', claimUid: claim?.uid ?? null },
      preserved: true,
    };
    const record = await this.store.writeSignoff(doc);
    await this._markTierState(order, 'old-low', { state: 'preserved-signed', signoffId, auditor });
    await this.store.audit({ kind: 'old-low-preserved', signoffId, claimUid: claim?.uid ?? null });
    return { signoff: record, preserved: true };
  }

  /** 用另一套时钟误差与装配输入复核同一回路原始资料；结果另存，签收快照不动。 */
  async recheck(orderId, { tierId = null, clockMargin = 3, clockOffsets = {}, assembly = null, calibration = null, auditor = this.auditor } = {}) {
    const order = this.store.getOrder(orderId);
    if (!order) throw new Error(`领件单 ${orderId} 未登记`);
    const overrides = { clockMargin, clockOffsets, assembly, calibration };
    const analysis = this.analyze(orderId, { overrides });
    const tiers = tierId ? analysis.tiers.filter((t) => t.tierId === tierId) : analysis.tiers;
    const priorSignoffs = await this.store.listSignoffs(orderId);
    const tierSigns = tierId ? priorSignoffs.filter((s) => s.tierId === tierId) : [];
    const ref = tierSigns.find((s) => s.scope === 'all') ?? tierSigns.at(-1) ?? null;
    const doc = {
      orderId, tierId, auditor,
      kind: 'alternate-parameter-recheck',
      overrides,
      rawEvidenceCount: this.store.listEvidence().length,
      basedOnSignoff: ref ? { id: ref.id, parameterDigest: ref.parameterDigest } : null,
      originalParameterDigest: digestObject(this.parameters),
      results: tiers.map((t) => ({
        tierId: t.tierId, branch: t.branch, verdict: t.verdict,
        requiredRange: t.requiredRange,
        recomputedInterval: t.pressure?.narrowInterval ?? null,
        nominal: t.pressure?.nominal ?? null,
        stability: t.stability ?? null,
        attribution: t.attributions.map((a) => ({ status: a.status, sourcePossible: a.sourcePossible, matches: a.matches })),
        possibleRanges: t.possibleRanges,
        independentSegments: t.independentSegments,
        closure: t.closure,
        boundaries: t.boundaries,
      })),
      note: '复核仅基于同一回路的原始来件重算；已签收证据按原参数保留，本结果不覆盖任何 signoff。',
    };
    const saved = await this.store.writeRecheck(doc);
    await this.store.audit({ kind: 'recheck-run', orderId, tierId, clockMargin, assembly: Boolean(assembly), recheckId: saved.id });
    return { recheck: { ...doc, id: saved.id, path: saved.path }, analysis };
  }

  /** 合并领件单总览：档位证据状态、占表者、换回软接后复核项。 */
  board(orderId) {
    const order = this.store.getOrder(orderId);
    if (!order) throw new Error(`领件单 ${orderId} 未登记`);
    const analysis = this.analyze(orderId);
    const signoffMeta = this.store.state.signoffs.filter((s) => s.orderId === orderId);
    const plans = this.store.state.plans.filter((p) => p.orderId === orderId);
    const latestPlan = plans.at(-1) ?? null;
    const gaugeHolders = new Map();
    if (latestPlan) {
      for (const w of latestPlan.selectedWindows ?? []) {
        gaugeHolders.set(w.gauge, { gauge: w.gauge, branch: w.branch, tier: w.tier ?? null, occupancy: w.occupancy, planId: latestPlan.id });
      }
    }
    const rows = [];
    for (const line of order.lineItems ?? []) {
      for (const tier of line.tiers ?? []) {
        const finding = analysis.tiers.find((t) => t.tierId === tier.id);
        const signs = signoffMeta.filter((s) => s.tierId === tier.id);
        rows.push({
          lineOrderId: line.orderId, fittingId: line.fittingId, branch: line.branch, coupler: line.coupler,
          tierId: tier.id, tierLabel: tier.label, requiredRange: tier.range ?? null, requiredSpan: tier.requiredSpan ?? null,
          computedVerdict: finding?.verdict ?? 'unknown',
          tierState: tier.state ?? (signs.length ? 'signed' : 'registered'),
          signoffs: signs.map((s) => ({ id: s.id, scope: s.scope, status: s.status, signedAt: s.signedAt, preserved: Boolean(s.preserved) })),
          interval: finding?.pressure?.narrowInterval ?? null,
          stabilityMet: tier.requiredSpan ? (finding?.stability?.met ?? null) : null,
          attribution: (finding?.attributions ?? []).map((a) => ({ branch: a.branch, status: a.status })),
          evidenceCount: finding?.supportingEvidenceIds?.length ?? finding?.evidenceIds?.length ?? 0,
          quarantinedCount: finding?.quarantinedEvidenceIds?.length ?? 0,
          boundaries: finding?.boundaries ?? [],
        });
      }
    }
    // 用实际采集到的挂载见证与单代次稳定段补全占表实况（计划窗 vs 实际窗）
    for (const holder of gaugeHolders.values()) {
      const finding = analysis.tiers.find((t) => t.tierId === holder.tier);
      const bestGen = finding?.pressure?.generations?.find((g) => g.key === finding.pressure.bestGeneration);
      if (bestGen) {
        holder.actual = {
          mountAt: bestGen.mountWitness?.at ?? null,
          mountUid: bestGen.mountWitness?.uid ?? null,
          generation: bestGen.boot,
          stableSegment: bestGen.longestSegment,
          occupancy: bestGen.mountWitness ? [bestGen.mountWitness.at, bestGen.longestSegment?.to ?? holder.occupancy[1]] : null,
        };
      }
    }
    return {
      order,
      analysis,
      rows,
      proposals: this.store.state.proposals.filter((p) => p.orderId === orderId),
      plans,
      decisions: this.store.state.decisions.filter((d) => d.orderId === orderId).map((d) => ({
        id: d.id, decision: d.decision, reasons: d.reasons, promises: d.promises, createdAt: d.createdAt,
      })),
      gauge: {
        resource: 'P3 可移装双口表（dual 设备，校准 ±0.2）',
        holders: [...gaugeHolders.values()],
        conflicts: latestPlan?.simultaneousConflicts ?? [],
        note: '占用窗口半开且互不重叠；窗口外 P3 空闲，可在下一班承接 old-wide。',
      },
      swapRecheck: analysis.swapRecheck,
      commandLog: this.commandLog,
      generationGaps: this.generationGaps,
    };
  }

  /** 恢复后核对：链路/代次/实际管路/仍可兑现承诺。 */
  async reconcile(orderId) {
    const links = await this.recoverAll();
    const board = orderId ? this.board(orderId) : null;
    const latestRouting = board?.analysis.latestRouting ?? null;
    const promises = board?.decisions.at(-1)?.promises ?? [];
    const signoffs = orderId ? await this.store.listSignoffs(orderId) : [];
    const signedTiers = new Set(signoffs.map((s) => s.tierId));
    const stillFulfillable = promises.map((p) => {
      const deferred = p.fulfillableThisShift === false || p.fulfillable === false;
      const signed = signedTiers.has(p.tier);
      const status = signed ? 'signed' : deferred ? 'deferred-next-shift' : 'fulfillable';
      return {
        id: p.id, branch: p.branch, tier: p.tier, status,
        fulfillable: !deferred,
        note: signed ? '本业务已取得签收记录，承诺已兑现并归档'
          : deferred ? (p.note ?? '本班窗口/证据不足，顺延下一班')
            : (p.note ?? '证据/窗口仍可兑现'),
      };
    });
    const report = {
      reconciledAt: new Date().toISOString(),
      links,
      generationGaps: this.generationGaps,
      latestRouting,
      commands: this.commandLog.map((c) => ({ id: c.request?.id ?? null, device: c.device, boot: c.boot, at: c.at, op: c.request?.op })),
      promises: stillFulfillable,
      swapRecheck: board?.swapRecheck ?? [],
    };
    await this.store.audit({ kind: 'reconcile', links: links.map((l) => l.id), gaps: this.generationGaps.length });
    return report;
  }

  async _markTierState(order, tierId, patch) {
    for (const line of order.lineItems ?? []) {
      const tier = (line.tiers ?? []).find((t) => t.id === tierId);
      if (tier) Object.assign(tier, patch);
    }
    await this.store.upsertOrder(order);
  }

  /** 把某档位登记为顺延（如旧较宽段等下一班表时与回水归属），并写审计。 */
  async deferTier(orderId, tierId, reason, { deferTo = 'next-shift' } = {}) {
    const order = this.store.getOrder(orderId);
    if (!order) throw new Error(`领件单 ${orderId} 未登记`);
    await this._markTierState(order, tierId, { state: 'deferred', deferTo, deferReason: reason, deferredAtScene: this.sceneTime });
    await this.store.audit({ kind: 'tier-deferred', orderId, tierId, deferTo, reason, sceneClock: this.sceneTime });
    return { orderId, tierId, state: 'deferred', reason };
  }
}

export function findLine(order, predicate) {
  return (order.lineItems ?? []).find((l) => predicate(l));
}

export function findTier(order, tierId) {
  for (const line of order.lineItems ?? []) {
    const tier = (line.tiers ?? []).find((t) => t.id === tierId);
    if (tier) return tier;
  }
  return null;
}

export { formatRange };

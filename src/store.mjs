// 复验台账：登记合并检修领件单/接件/测量安排，追加保存原始来件，
// 签收记录一次写入不可覆盖，复核结果另存并引用原始参数摘要。

import { mkdir, readFile, writeFile, appendFile, readdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { digestObject } from './domain.mjs';

export class StoreError extends Error {}

function nowIso() {
  return new Date().toISOString();
}

export class Store {
  constructor(dir) {
    this.dir = dir;
    this.statePath = join(dir, 'state.json');
    this.ledgerPath = join(dir, 'ledger.jsonl');
    this.auditPath = join(dir, 'audit.jsonl');
    this.signoffDir = join(dir, 'signoffs');
    this.recheckDir = join(dir, 'rechecks');
    this.reportDir = join(dir, 'reports');
    this.state = null;
    this.evidence = new Map();
    this._loaded = false;
  }

  async init({ parameters = null, runId = null, reset = false } = {}) {
    if (reset) {
      await rm(this.dir, { recursive: true, force: true });
    }
    await mkdir(this.dir, { recursive: true });
    await mkdir(this.signoffDir, { recursive: true });
    await mkdir(this.recheckDir, { recursive: true });
    await mkdir(this.reportDir, { recursive: true });
    if (existsSync(this.statePath)) {
      this.state = JSON.parse(await readFile(this.statePath, 'utf8'));
    } else {
      this.state = {
        schema: 'water-bench-ledger/1',
        runId: runId ?? `shift-${new Date().toISOString().slice(0, 10)}-${randomUUID().slice(0, 8)}`,
        createdAt: nowIso(),
        updatedAt: nowIso(),
        parameters: parameters ?? null,
        parameterDigest: parameters ? digestObject(parameters) : null,
        orders: {},
        proposals: [],
        plans: [],
        decisions: [],
        signoffs: [],
        rechecks: [],
        events: [],
      };
      await this._saveState();
    }
    if (parameters && !this.state.parameters) {
      this.state.parameters = parameters;
      this.state.parameterDigest = digestObject(parameters);
      await this._saveState();
    }
    await this._loadLedger();
    this._loaded = true;
    return this;
  }

  async _loadLedger() {
    if (!existsSync(this.ledgerPath)) return;
    const text = await readFile(this.ledgerPath, 'utf8');
    for (const line of text.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const item = JSON.parse(trimmed);
      this.evidence.set(item.uid, item);
    }
  }

  get parameters() {
    return this.state.parameters;
  }

  async _saveState() {
    this.state.updatedAt = nowIso();
    const tmp = `${this.statePath}.tmp-${process.pid}`;
    await writeFile(tmp, JSON.stringify(this.state, null, 2) + '\n', 'utf8');
    await writeFile(this.statePath, await readFile(tmp, 'utf8'));
    await rm(tmp, { force: true });
  }

  async audit(entry) {
    const record = { at: nowIso(), seq: (this.state.events?.length ?? 0) + 1, ...entry };
    this.state.events.push(record);
    await appendFile(this.auditPath, JSON.stringify(record) + '\n', 'utf8');
    await this._saveState();
    return record;
  }

  /** 追加一条原始证据（按 uid 去重）。返回 {item, duplicated}。 */
  async addEvidence(raw) {
    const uid = raw.uid ?? evidenceUid(raw);
    if (this.evidence.has(uid)) return { item: this.evidence.get(uid), duplicated: true };
    const item = { uid, collectedAt: nowIso(), ...raw };
    this.evidence.set(uid, item);
    await appendFile(this.ledgerPath, JSON.stringify(item) + '\n', 'utf8');
    return { item, duplicated: false };
  }

  listEvidence(filter = {}) {
    let items = [...this.evidence.values()];
    if (filter.device) items = items.filter((e) => e.device === filter.device);
    if (filter.kind) items = items.filter((e) => e.kind === filter.kind);
    if (filter.orderId) {
      // 证据本身不直接挂单；由分析层按分支/接件绑定，这里保留通用过滤钩子
      items = items.filter((e) => e.orderId === filter.orderId);
    }
    return items.sort((a, b) => (a.at ?? 0) - (b.at ?? 0) || (a.index ?? 0) - (b.index ?? 0));
  }

  getEvidence(uid) {
    return this.evidence.get(uid) ?? null;
  }

  async upsertOrder(order) {
    const existing = this.state.orders[order.id];
    this.state.orders[order.id] = { ...(existing ?? {}), ...order, updatedAt: nowIso() };
    await this._saveState();
    return this.state.orders[order.id];
  }

  getOrder(id) {
    return this.state.orders[id] ?? null;
  }

  listOrders() {
    return Object.values(this.state.orders);
  }

  async addProposal(proposal) {
    const record = { id: proposal.id, createdAt: nowIso(), status: 'proposed', ...proposal };
    this.state.proposals.push(record);
    await this._saveState();
    return record;
  }

  getProposal(id) {
    return this.state.proposals.find((p) => p.id === id) ?? null;
  }

  async addPlan(plan) {
    const record = { id: plan.id ?? `PLAN-${randomUUID().slice(0, 8)}`, createdAt: nowIso(), ...plan };
    this.state.plans.push(record);
    await this._saveState();
    return record;
  }

  async addDecision(decision) {
    const record = { id: `DEC-${randomUUID().slice(0, 8)}`, createdAt: nowIso(), ...decision };
    this.state.decisions.push(record);
    await this._saveState();
    return record;
  }

  /**
   * 写入签收记录。文件以 wx 方式创建：同一 id 已存在则拒绝，
   * 保证“已经签收的旧证据照原参数保留”，任何复核都不改写它。
   */
  async writeSignoff(doc) {
    const id = doc.id;
    if (!id) throw new StoreError('签收记录缺少 id');
    const path = join(this.signoffDir, `${id}.json`);
    if (existsSync(path)) {
      throw new StoreError(`签收记录 ${id} 已存在且不可覆盖；如需新结论请另开签收（部分/全部分次签领）`);
    }
    const record = { ...doc, schema: 'water-bench-signoff/1', signedAt: doc.signedAt ?? nowIso() };
    await writeFile(path, JSON.stringify(record, null, 2) + '\n', { flag: 'wx' });
    this.state.signoffs.push({ id, path: `signoffs/${id}.json`, orderId: doc.orderId,
      tierId: doc.tierId ?? doc.tier?.id ?? null, scope: doc.scope, status: record.status ?? 'signed',
      signedAt: record.signedAt, parameterDigest: doc.parameterDigest ?? null });
    await this._saveState();
    return record;
  }

  listSignoffs(orderId) {
    const index = this.state.signoffs.filter((s) => !orderId || s.orderId === orderId);
    return Promise.all(index.map(async (meta) => JSON.parse(await readFile(join(this.signoffDir, `${meta.id}.json`), 'utf8'))));
  }

  async writeRecheck(doc) {
    const id = doc.id ?? `RC-${randomUUID().slice(0, 10)}`;
    const path = join(this.recheckDir, `${id}.json`);
    await writeFile(path, JSON.stringify({ ...doc, id, schema: 'water-bench-recheck/1', createdAt: nowIso() }, null, 2) + '\n', { flag: 'wx' });
    this.state.rechecks.push({ id, path: `rechecks/${id}.json`, orderId: doc.orderId, tierId: doc.tierId,
      basedOnSignoff: doc.basedOnSignoff ?? null });
    await this._saveState();
    return { id, path };
  }

  async writeReport(name, markdown) {
    const path = join(this.reportDir, name);
    await writeFile(path, markdown, 'utf8');
    return path;
  }

  async readReport(name) {
    return readFile(join(this.reportDir, name), 'utf8');
  }
}

export function evidenceUid(envelope) {
  // 代次（boot）+ 设备内 index 在重启后重新起算，必须连同 boot 组成身份。
  return `evt:${envelope.device}:b${envelope.boot}:i${envelope.index}:${envelope.kind}`;
}

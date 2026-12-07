import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, writeFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { runShift, ORDER_ID } from '../src/scenario.mjs';
import { Store } from '../src/store.mjs';
import { digestObject } from '../src/domain.mjs';

const execFileAsync = promisify(execFile);
const repoRoot = resolve(import.meta.dirname, '..');
const fixture = JSON.parse(await readFile(new URL('../fixtures/session.json', import.meta.url), 'utf8'));

async function freshDir(prefix = 'wb-e2e-') {
  return mkdtemp(join(tmpdir(), prefix));
}

test('本班演练端到端：新件窄区间全额签收、旧低档保留、旧宽段顺延、旁路不被冻结、扰动可恢复', async () => {
  const dir = await freshDir();
  try {
    const result = await runShift({ dir, reset: true, disruptions: true, writeArtifacts: true });
    const s = result.summary;

    // 核心判定与数值
    assert.equal(s.outcomes.newNarrowVerdict, 'satisfied');
    assert.deepEqual(s.outcomes.newInterval, [32.6, 33.5]);
    assert.equal(s.outcomes.newStabilityMet, true);
    assert.match(s.outcomes.newSignoff, /^SIGN-NEW-NARROW-ALL-\d+$/);
    assert.match(s.outcomes.partialSignoff, /^SIGN-NEW-NARROW-PARTIAL-\d+$/);
    assert.equal(s.outcomes.oldLowPreserved, 'SIGN-OLD-LOW-O67-PRESERVED');
    assert.match(s.outcomes.bypassSignoff, /^SIGN-BYPASS-FLOW-ALL-\d+$/);
    assert.equal(s.outcomes.oldWideState, 'deferred');
    assert.equal(s.outcomes.fullSignTerminalOk, true);
    assert.ok(s.gapCount >= 1);
    assert.ok(s.swapRecheckCount >= 3);
    assert.equal(s.reportPath, join(dir, 'report.md'));

    // 报告与摘要落盘
    const report = await readFile(join(dir, 'report.md'), 'utf8');
    assert.match(report, /新件窄压力区间/);
    assert.match(report, /\[32\.6, 33\.5\]/);
    assert.match(report, /new-first/);
    assert.match(report, /换回软接后的复核清单/);
    assert.match(report, /channel-reuse/);

    // 签收快照内容：全额新件只含支撑证据，不得混入被隔离的旧 M1 读数
    const full = JSON.parse(await readFile(join(dir, 'signoffs', `${s.outcomes.newSignoff}.json`), 'utf8'));
    assert.equal(full.scope, 'all');
    assert.equal(full.parameterDigest, digestObject(fixture.parameters));
    const fullDevices = new Map(full.devices.map((d) => [d.device, d]));
    assert.ok(fullDevices.has('dual'));
    assert.ok(fullDevices.has('fittings'));
    assert.ok(fullDevices.has('shop'));
    assert.ok(!fullDevices.has('legacy'), '全额新件签收不得把旧支路 M1 读数作为当次设备证据');
    const fullUids = full.evidence.map((e) => e.uid);
    assert.ok(fullUids.includes('evt:dual:b4:i1:pressure'));
    assert.ok(fullUids.includes('evt:dual:b4:i2:pressure'));
    assert.ok(!fullUids.some((u) => u.includes('legacy')), '隔离的旧表读数不得进入新件签收证据清单');
    assert.equal(full.coverage.stability.met, true);
    assert.deepEqual(full.coverage.stability.longest, { from: 32, to: 45, length: 13 });
    assert.equal(full.terminalDelivery.ok, true);
    assert.equal(full.terminalDelivery.boot, 6);

    // 部分签收只覆盖 boot3 代次
    const partial = JSON.parse(await readFile(join(dir, 'signoffs', `${s.outcomes.partialSignoff}.json`), 'utf8'));
    assert.equal(partial.scope, 'partial');
    assert.ok(partial.devices.every((d) => d.device !== 'shop'));
    assert.ok(partial.evidence.every((e) => e.boot === 3 || e.kind === 'port' || e.kind === 'mount'));

    // 旧低档保留记录引用原始 claim 与早期旧回路证据，且标记 preserved
    const oldLow = JSON.parse(await readFile(join(dir, 'signoffs', 'SIGN-OLD-LOW-O67-PRESERVED.json'), 'utf8'));
    assert.equal(oldLow.preserved, true);
    assert.equal(oldLow.parameterDigest, digestObject(fixture.parameters));
    const oldUids = oldLow.evidence.map((e) => e.uid);
    assert.ok(oldUids.includes('evt:handover:b6:i1:claim'));
    assert.ok(oldUids.includes('evt:legacy:b2:i1:pressure'));
    assert.ok(!oldUids.some((u) => u.includes('dual')), '旧低档归档不得混入新支路 P3 证据');

    // 旁路签收只依赖独立流量端
    const bypass = JSON.parse(await readFile(join(dir, 'signoffs', `${s.outcomes.bypassSignoff}.json`), 'utf8'));
    assert.deepEqual(bypass.devices.map((d) => d.device), ['shop']);
    assert.equal(bypass.evidence[0].body.branch, 'independent');

    // 签收记录不可覆盖（wx 语义）
    const store = await new Store(dir).init({ parameters: fixture.parameters });
    await assert.rejects(
      () => store.writeSignoff({ id: s.outcomes.newSignoff, orderId: ORDER_ID, tierId: 'new-narrow', scope: 'all' }),
      /不可覆盖|EEXIST|exists/,
    );

    // 复核结果另存两份，且基于原始参数；原签收摘要不变
    const recheckFiles = await readdir(join(dir, 'rechecks'));
    assert.equal(recheckFiles.length, 2);
    const rechecks = await Promise.all(recheckFiles.map((f) => readFile(join(dir, 'rechecks', f), 'utf8').then(JSON.parse)));
    const newRc = rechecks.find((r) => r.tierId === 'new-narrow');
    assert.equal(newRc.overrides.clockMargin, 3);
    assert.equal(newRc.results[0].verdict, 'satisfied');
    assert.deepEqual(newRc.results[0].recomputedInterval, [32.6, 33.5]);
    assert.equal(newRc.originalParameterDigest, digestObject(fixture.parameters));

    // 命令台账：全额 sign 的同 id 重试不产生第二条 seenCommand（台架按 id 去重）
    const signAllCommands = result.reconciliation.commands.filter((c) => c.id === `sign-${s.outcomes.newSignoff}`);
    assert.equal(signAllCommands.length, 1);
    assert.equal(signAllCommands[0].device, 'handover');
    assert.equal(signAllCommands[0].boot, 6);

    // 台账保留了跨代次证据且身份含 boot
    const ledger = (await readFile(join(dir, 'ledger.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
    const dualBoots = [...new Set(ledger.filter((e) => e.device === 'dual').map((e) => e.boot))].sort();
    assert.deepEqual(dualBoots, [3, 4]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('CLI 离线总览与帮助可用，JSON 结构完整', async () => {
  const dir = await freshDir('wb-cli-');
  try {
    const result = await runShift({ dir, reset: true, disruptions: false, writeArtifacts: false });
    const { stdout } = await execFileAsync(process.execPath, ['bin/wb.mjs', 'board', '--dir', dir, '--json'], { cwd: repoRoot });
    const board = JSON.parse(stdout);
    assert.equal(board.order.id, ORDER_ID);
    assert.equal(board.rows.length, 4);
    const newRow = board.rows.find((r) => r.tierId === 'new-narrow');
    assert.equal(newRow.computedVerdict, 'satisfied');
    // 无扰动快路径下所有 P3 读数同代次，包络略宽；仍须完全落在要求带 [32,34] 内
    assert.ok(newRow.interval[0] >= 32 && newRow.interval[1] <= 34, `区间越界：${JSON.stringify(newRow.interval)}`);
    assert.equal(newRow.stabilityMet, true);
    assert.ok(board.swapRecheck.length >= 3);
    assert.ok(board.gauge.holders[0].tier === 'new-narrow');

    const help = await execFileAsync(process.execPath, ['bin/wb.mjs', 'help'], { cwd: repoRoot });
    assert.match(help.stdout, /水回路复验工作台/);
    assert.match(help.stdout, /recheck/);
    assert.match(help.stdout, /board/);

    const records = await execFileAsync(process.execPath, ['bin/wb.mjs', 'records', '--dir', dir, '--json'], { cwd: repoRoot });
    const rec = JSON.parse(records.stdout);
    assert.ok(rec.signoffs.length >= 4);
    assert.ok(rec.proposals.length >= 1);
    assert.ok(rec.plans.length >= 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('CLI 经 npm run fixture 同款外部端口采集全部原始来件', async () => {
  const dir = await freshDir('wb-live-');
  const portsFile = join(dir, 'ports.json');
  const storeDir = join(dir, 'store');
  const child = spawn(process.execPath, ['tools/fixture.mjs'], { cwd: repoRoot, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
  child.stderr.on('data', () => {});
  try {
    // 首行公布地址 JSON
    const deadline = Date.now() + 8000;
    while (!stdout.includes('\n') && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    const line = stdout.split('\n')[0];
    assert.ok(line, 'fixture 未公布端口');
    const ports = JSON.parse(line);
    assert.ok(ports.controller > 0);
    assert.ok(ports.devices.dual.port > 0);
    await writeFile(portsFile, JSON.stringify(ports), 'utf8');

    const collect = await execFileAsync(process.execPath, [
      'bin/wb.mjs', 'collect', '--dir', storeDir, '--ports-file', portsFile, '--until', '26', '--json',
    ], { cwd: repoRoot, timeout: 15000 });
    const collected = JSON.parse(collect.stdout);
    assert.equal(collected.evidenceCount, fixture.events.length);
    assert.equal(collected.counts.pressure, 2);
    assert.equal(collected.counts.outflow, 2);
    assert.equal(collected.counts.port, 2);
    assert.equal(collected.counts.mount, 1);
    assert.equal(collected.counts.claim, 1);

    // 采集的原始来件 + CLI 登记同一张合并单后，离线总览可分析
    await execFileAsync(process.execPath, ['bin/wb.mjs', 'register-shift', '--dir', storeDir, '--json'], { cwd: repoRoot });
    const board = await execFileAsync(process.execPath, ['bin/wb.mjs', 'board', '--dir', storeDir, '--json'], { cwd: repoRoot });
    const b = JSON.parse(board.stdout);
    assert.equal(b.order.id, ORDER_ID);
    assert.equal(b.rows.length, 4);
    // 种子材料里旧低档 claim 与旧回路证据可见
    const oldLowRow = b.rows.find((r) => r.tierId === 'old-low');
    assert.ok(oldLowRow.evidenceCount >= 3);
  } finally {
    child.kill('SIGTERM');
    await new Promise((resolve) => child.on('exit', resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

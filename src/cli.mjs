// water-bench 命令行：登记、采集、排程、提出复验、分析、签收、复核、总览、恢复、报告、REPL。
// 所有命令默认面向 records/shift 这张合并领件单；--json 输出机器可读结果。

import { readFile, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline';
import { Workbench, DEFAULT_FIXTURE } from './workbench.mjs';
import { buildShiftOrder, runShift, ORDER_ID } from './scenario.mjs';
import { renderShiftReport } from './report.mjs';
import { formatRange } from './domain.mjs';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const HELP = `
水回路复验工作台（Node.js，零第三方依赖）

用法: node bin/wb.mjs <命令> [选项]

常用:
  shift [--dir records/shift] [--no-reset] [--fixture path]
      在本机合成台架上完整复现本班叙事并写出 report.md / summary.json
  init [--dir DIR] [--fixture path]
      初始化台账并载入 session.json 参数
  register-shift [--dir DIR]
      仅登记标准合并领件单 MO-SHIFT-A（不连接设备）
  register --spec-json '<order JSON>' | --spec-file F [--dir DIR]
      登记任意新的合成接件/测量安排（order 结构同 src/scenario.mjs 的 buildShiftOrder）
  send --device ID --op OP [--id REQID] [--body '<JSON>'] [--ports ...]
      向指定设备发送业务请求（如 route-request/mount-request），按 id 配对回收据
  collect [--until T] [--ports-json JSON | --ports-file F]
      连接台架，推进现场钟到 T 并同步全部设备历史/推送
  commands [--ports ...]
      查询控制端记录的设备请求及收到时代次
  propose --tier new-narrow [--auditor 名] [--note 文本] [--ports ...]
      审核人在终端提出新的复验（会向 handover 终端送达 verify-request）
  plan [--order MO-SHIFT-A]
      计算并持久化 P3 双口表分配决策（new-first / old-first / 冲突）
  analyze [--order ID] [--save] [--json]
      对台账原始证据做覆盖分析
  sign --tier ID --scope all|partial [--auditor 名] [--evidence uid,uid]
      接到现场读回后签领全部或部分证据（有端口时同步签收终端）
  recheck --tier ID [--clock-margin 3] [--assembly JSON] [--clock-offsets JSON]
      用另一套时钟误差/装配输入重算同一回路区间（不改写已签收记录）
  board [--order ID] [--json]
      合并领件单总览：档位证据、占表者、换回软接复核项
  records [--order ID]
      列出签收/复核/提案/计划记录
  report [--order ID] [--out path]
      生成中文 Markdown 覆盖记录
  recover [--order ID] [--ports ...]
      拔插/重启/掉线后重连、核对实际管路与可兑现承诺
  repl
      交互式终端（输入 help 查看命令）

全局选项:
  --dir DIR          台账目录（默认 records/shift）
  --fixture PATH     session.json 路径（默认 fixtures/session.json）
  --json             以 JSON 输出
  --ports-json JSON  直接传入台架地址 {controller,devices:{...}}
  --ports-file F     从文件读取台架地址（npm run fixture 首行 JSON 可保存为此文件）
  BENCH_PORTS 环境变量也可传 JSON 或端口文件路径。
`.trim();

function parseArgs(argv) {
  const opts = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) {
        opts.flags[key] = true;
      } else {
        opts.flags[key] = next;
        i += 1;
      }
    } else if (a.startsWith('-') && a.length > 1) {
      opts.flags[1] = a.slice(1);
    } else {
      opts._.push(a);
    }
  }
  return opts;
}

function tokenize(line) {
  const out = [];
  let cur = '';
  let quote = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur) { out.push(cur); cur = ''; }
    } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

function resolvePorts(flags) {
  if (flags['ports-file']) return JSON.parse(readFileSync(flags['ports-file'], 'utf8'));
  if (flags['ports-json']) return JSON.parse(flags['ports-json']);
  if (process.env.BENCH_PORTS) {
    const v = process.env.BENCH_PORTS;
    if (existsSync(v)) return JSON.parse(readFileSync(v, 'utf8'));
    return JSON.parse(v);
  }
  return null;
}

function loadFixture(flags) {
  const path = flags.fixture ? resolvePath(flags.fixture) : DEFAULT_FIXTURE;
  return JSON.parse(readFileSync(path, 'utf8'));
}

function resolvePath(p) {
  // resolve 而非 join：绝对路径（如测试传入的 tmp 目录）必须原样保留
  return resolve(process.cwd(), p);
}

function out(text, asJson, payload) {
  if (asJson) process.stdout.write(JSON.stringify(payload ?? text, null, 2) + '\n');
  else process.stdout.write(text + '\n');
}

function jparsemaybe(value, fallback = null) {
  if (value === true || value == null) return fallback;
  try { return JSON.parse(value); } catch { return fallback; }
}

async function openWb(flags, { connect = true } = {}) {
  const dir = resolvePath(flags.dir ?? join(REPO_ROOT, 'records', 'shift'));
  const fixture = loadFixture(flags);
  const ports = connect ? resolvePorts(flags) : null;
  return Workbench.open({ dir, fixture, ports, auditor: flags.auditor ?? '审核员·林' });
}

function boardText(board) {
  const b = board;
  const lines = [];
  lines.push(`合并领件单 ${b.order.id}：${b.order.title}`);
  lines.push('');
  lines.push('档位状态：');
  for (const r of b.rows) {
    const sign = r.signoffs.map((s) => `${s.scope}:${s.id}`).join(', ') || '无签收';
    lines.push(`- [${r.tierState}] ${r.fittingId} ${r.branch}/${r.coupler} · ${r.tierLabel}`);
    lines.push(`    要求=${r.requiredRange ? formatRange(r.requiredRange) : '流量连续'}${r.requiredSpan ? ` 稳定≥${r.requiredSpan}` : ''}；` +
      `判定=${r.computedVerdict}；区间=${r.interval ? formatRange(r.interval) : '—'}；稳定达标=${r.stabilityMet}；证据=${r.evidenceCount}；签收=${sign}`);
    for (const a of r.attribution ?? []) lines.push(`    回水归属 ${a.branch}: ${a.status}`);
  }
  lines.push('');
  lines.push('占表：' + (b.gauge.holders.length
    ? b.gauge.holders.map((h) => `${h.gauge}→${h.branch}/${h.tier ?? '—'} 计划[${h.occupancy.from},${h.occupancy.to})` +
      (h.actual?.occupancy ? ` 实际[${h.actual.occupancy[0]},${h.actual.occupancy[1]}]` : '')).join('；')
    : 'P3 空闲（无在途计划窗口）'));
  lines.push(`排程冲突反例检出：${b.gauge.conflicts.length} 处（实际采用的 new-first 窗口互不重叠）`);
  lines.push('');
  lines.push(`换回软接后复核项（${b.swapRecheck.length}）：`);
  for (const item of b.swapRecheck) lines.push(`- [${item.type}] ${item.action}`);
  if (b.generationGaps.length) {
    lines.push('');
    lines.push('代次缺口：' + b.generationGaps.map((g) => `${g.device} ${g.fromBoot}→${g.toBoot}`).join('；'));
  }
  return lines.join('\n');
}

async function cmdShift(flags) {
  const dir = resolvePath(flags.dir ?? join(REPO_ROOT, 'records', 'shift'));
  const result = await runShift({
    dir,
    reset: flags['no-reset'] ? false : true,
    fixturePath: flags.fixture ? resolvePath(flags.fixture) : DEFAULT_FIXTURE,
    auditor: flags.auditor ?? '审核员·林',
  });
  out('', flags.json, result.summary);
  if (!flags.json) {
    process.stdout.write(`\n本班演练完成：\n  报告：${result.summary.reportPath}\n  摘要：${join(dir, 'summary.json')}\n`);
    process.stdout.write(`  新件判定：${result.summary.outcomes.newNarrowVerdict} 区间 ${formatRange(result.summary.outcomes.newInterval)} 全额签收 ${result.summary.outcomes.newSignoff}\n`);
    process.stdout.write(`  旧低档保留：${result.summary.outcomes.oldLowPreserved}；旧较宽段：${result.summary.outcomes.oldWideState}；旁路签收：${result.summary.outcomes.bypassSignoff}\n`);
    process.stdout.write(`  扰动/恢复：gap ${result.summary.gapCount} 处；换回复核项 ${result.summary.swapRecheckCount} 条；全额签收终端投递 ok=${result.summary.outcomes.fullSignTerminalOk}\n`);
  }
}

async function cmdInit(flags) {
  const wb = await openWb(flags, { connect: false });
  out(`台账已初始化：${wb.store.dir}\n参数摘要：${wb.store.state.parameterDigest}`, flags.json, {
    dir: wb.store.dir, parameterDigest: wb.store.state.parameterDigest,
    parameters: wb.parameters,
  });
  await wb.close();
}

async function cmdRegisterShift(flags) {
  const wb = await openWb(flags, { connect: false });
  try {
    const order = await wb.registerMergedOrder(buildShiftOrder(wb.parameters));
    await wb.store.audit({ kind: 'order-registered', orderId: order.id, source: 'register-shift' });
    out(`已登记合并领件单 ${order.id}，含 ${order.lineItems.length} 个接件/支路`, flags.json, order);
  } finally {
    await wb.close();
  }
}

async function cmdRegister(flags) {
  const wb = await openWb(flags, { connect: false });
  try {
    let spec = null;
    if (flags['spec-file']) spec = JSON.parse(await readFile(resolvePath(flags['spec-file']), 'utf8'));
    else if (flags['spec-json']) spec = JSON.parse(flags['spec-json']);
    else throw new Error('register 需要 --spec-json 或 --spec-file（订单 JSON）');
    if (!spec?.id || !Array.isArray(spec.lineItems)) {
      throw new Error('订单 spec 必须包含 id 与 lineItems[]');
    }
    const order = await wb.registerMergedOrder(spec);
    await wb.store.audit({ kind: 'order-registered', orderId: order.id, source: 'cli-register' });
    out(`已登记领件单 ${order.id}，含 ${order.lineItems.length} 个接件/支路`, flags.json, order);
  } finally {
    await wb.close();
  }
}

async function cmdSend(flags) {
  if (!flags.device || !flags.op) throw new Error('send 需要 --device 与 --op');
  const wb = await openWb(flags);
  try {
    const body = jparsemaybe(flags.body, {});
    const receipt = await wb.sendDeviceCommand(flags.device, { op: flags.op, ...(body && typeof body === 'object' ? body : {}) },
      flags.id ? { id: String(flags.id) } : {});
    out(`设备 ${flags.device} 的 ${flags.op} 已获 receipt（type=${receipt.type}，boot=${receipt.boot}，at=${receipt.at ?? '?'}）`,
      flags.json, receipt);
  } finally {
    await wb.close();
  }
}

async function cmdCollect(flags) {
  const wb = await openWb(flags);
  try {
    if (flags.until !== undefined) await wb.advance(Number(flags.until));
    else await wb.syncAll();
    const counts = {};
    for (const e of wb.store.listEvidence()) counts[e.kind] = (counts[e.kind] ?? 0) + 1;
    out(`采集完成：台账证据 ${wb.store.listEvidence().length} 条，分类 ${JSON.stringify(counts)}；代次缺口 ${wb.generationGaps.length}`, flags.json, {
      evidenceCount: wb.store.listEvidence().length, counts, gaps: wb.generationGaps,
      cursors: Object.fromEntries(wb.cursors),
    });
  } finally { await wb.close(); }
}

async function cmdCommands(flags) {
  const wb = await openWb(flags);
  try {
    const log = await wb._refreshCommandLog();
    out(JSON.stringify(log, null, 2), flags.json || true, log);
  } finally { await wb.close(); }
}

async function cmdPropose(flags) {
  const wb = await openWb(flags);
  try {
    const result = await wb.propose({
      orderId: flags.order ?? ORDER_ID,
      tierId: flags.tier ?? 'new-narrow',
      auditor: flags.auditor ?? '审核员·林',
      note: flags.note ?? '',
    });
    out(`已提出新复验 ${result.proposal.id}（终端送达：${result.terminal ? `ok boot=${result.terminal.boot}` : '无连接，仅入台账'}）`, flags.json, result);
  } finally { await wb.close(); }
}

async function cmdPlan(flags) {
  const wb = await openWb(flags, { connect: false });
  try {
    const { plan, decision } = await wb.plan(flags.order ?? ORDER_ID);
    out(`排程决策：${decision.decision}；方案 ${plan.id}；同时承诺冲突 ${decision.schedule.simultaneousConflicts.length} 处`, flags.json, { plan, decision });
  } finally { await wb.close(); }
}

async function cmdAnalyze(flags) {
  const wb = await openWb(flags, { connect: false });
  try {
    const analysis = wb.analyze(flags.order ?? ORDER_ID, { save: Boolean(flags.save) });
    if (flags.json) out('', true, analysis);
    else {
      const lines = [`分析 ${analysis.orderId}：${JSON.stringify(analysis.summary.counts)}`];
      for (const t of analysis.tiers) {
        lines.push(`- ${t.tierId}（${t.branch}）判定=${t.verdict} 区间=${t.pressure?.narrowInterval ? formatRange(t.pressure.narrowInterval) : '—'} 稳定=${t.stability?.met ?? '—'}`);
        for (const b of t.boundaries.slice(0, 6)) lines.push(`    · ${b}`);
      }
      lines.push(`换回复核项 ${analysis.swapRecheck.length}`);
      out(lines.join('\n'), false);
    }
  } finally { await wb.close(); }
}

async function cmdSign(flags) {
  const wb = await openWb(flags);
  try {
    const result = await wb.sign({
      orderId: flags.order ?? ORDER_ID,
      tierId: flags.tier,
      scope: flags.scope ?? 'all',
      auditor: flags.auditor ?? '审核员·林',
      note: flags.note ?? '',
      evidenceUids: flags.evidence ? String(flags.evidence).split(',').map((s) => s.trim()).filter(Boolean) : null,
    });
    out(`签收完成：${result.signoff.id}（${result.signoff.scope}，判定 ${result.finding.verdict}）；终端投递 ${result.signoff.terminalDelivery?.ok ? 'ok' : (result.signoff.terminalDelivery ? 'failed' : '未连接')}`,
      flags.json, result.signoff);
  } finally { await wb.close(); }
}

async function cmdRecheck(flags) {
  const wb = await openWb(flags, { connect: false });
  try {
    const result = await wb.recheck(flags.order ?? ORDER_ID, {
      tierId: flags.tier ?? null,
      clockMargin: Number(flags['clock-margin'] ?? 3),
      clockOffsets: jparsemaybe(flags['clock-offsets'], {}),
      assembly: jparsemaybe(flags.assembly, null),
      auditor: flags.auditor ?? '审核员·复核',
    });
    out(`复核已保存：${result.recheck.id}；新判定：${result.recheck.results.map((r) => `${r.tierId}=${r.verdict}${r.recomputedInterval ? '/' + formatRange(r.recomputedInterval) : ''}`).join('；')}`,
      flags.json, result.recheck);
  } finally { await wb.close(); }
}

async function cmdBoard(flags) {
  const wb = await openWb(flags, { connect: false });
  try {
    const board = wb.board(flags.order ?? ORDER_ID);
    if (flags.json) out('', true, board);
    else out(boardText(board), false);
  } finally { await wb.close(); }
}

async function cmdRecords(flags) {
  const wb = await openWb(flags, { connect: false });
  try {
    const orderId = flags.order ?? ORDER_ID;
    const signoffs = await wb.store.listSignoffs(orderId);
    const payload = {
      signoffs: signoffs.map((s) => ({ id: s.id, tierId: s.tierId, scope: s.scope, auditor: s.auditor, signedAt: s.signedAt, preserved: Boolean(s.preserved), digest: s.parameterDigest })),
      rechecks: wb.store.state.rechecks.filter((r) => r.orderId === orderId),
      proposals: wb.store.state.proposals.filter((p) => p.orderId === orderId),
      plans: wb.store.state.plans.filter((p) => p.orderId === orderId).map((p) => ({ id: p.id, decision: p.decision, createdAt: p.createdAt })),
    };
    if (flags.json) out('', true, payload);
    else {
      const lines = ['签收记录：', ...payload.signoffs.map((s) => `  - ${s.id} [${s.scope}] ${s.tierId} by ${s.auditor}${s.preserved ? '（旧档保留）' : ''} ${s.signedAt}`),
        '复核记录：', ...payload.rechecks.map((r) => `  - ${r.id} ${r.tierId ?? ''}`),
        '复验提议：', ...payload.proposals.map((p) => `  - ${p.id} ${p.tierId} by ${p.requestedBy} [${p.status}]`),
        '测量计划：', ...payload.plans.map((p) => `  - ${p.id} 决策=${p.decision}`)];
      out(lines.join('\n'), false);
    }
  } finally { await wb.close(); }
}

async function cmdReport(flags) {
  const wb = await openWb(flags, { connect: false });
  try {
    const orderId = flags.order ?? ORDER_ID;
    const board = wb.board(orderId);
    const signoffs = await wb.store.listSignoffs(orderId);
    const rechecks = await Promise.all(wb.store.state.rechecks.filter((m) => m.orderId === orderId)
      .map((m) => readFile(join(wb.store.recheckDir, `${m.id}.json`), 'utf8').then(JSON.parse)));
    const md = renderShiftReport({ board, signoffs, rechecks });
    const outPath = flags.out ? resolvePath(flags.out) : join(wb.store.reportDir, 'latest-report.md');
    await writeFile(outPath, md, 'utf8');
    out(`报告已写出：${outPath}（${md.length} 字符）`, flags.json, { path: outPath, chars: md.length });
  } finally { await wb.close(); }
}

async function cmdRecover(flags) {
  const wb = await openWb(flags);
  try {
    const report = await wb.reconcile(flags.order ?? ORDER_ID);
    out(JSON.stringify(report, null, 2), flags.json || true, report);
  } finally { await wb.close(); }
}

async function cmdRepl(flags) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: 'wb> ' });
  console.log(HELP);
  rl.prompt();
  rl.on('line', async (line) => {
    const tokens = tokenize(line.trim());
    if (!tokens.length) { rl.prompt(); return; }
    if (['exit', 'quit', 'q'].includes(tokens[0])) { rl.close(); return; }
    if (tokens[0] === 'help') { console.log(HELP); rl.prompt(); return; }
    try {
      const opts = parseArgs(tokens);
      const command = opts._[0];
      opts.flags.dir ??= flags.dir;
      opts.flags.fixture ??= flags.fixture;
      opts.flags.json ??= flags.json;
      await dispatch(command, opts.flags, opts._.slice(1));
    } catch (err) {
      console.error(`错误：${err?.message ?? err}`);
    }
    rl.prompt();
  });
  await new Promise((resolve) => rl.on('close', resolve));
}

async function dispatch(command, flags) {
  switch (command) {
    case 'shift': return cmdShift(flags);
    case 'init': return cmdInit(flags);
    case 'register-shift': return cmdRegisterShift(flags);
    case 'register': return cmdRegister(flags);
    case 'send': return cmdSend(flags);
    case 'collect': return cmdCollect(flags);
    case 'commands': return cmdCommands(flags);
    case 'propose': return cmdPropose(flags);
    case 'plan': return cmdPlan(flags);
    case 'analyze': return cmdAnalyze(flags);
    case 'sign': return cmdSign(flags);
    case 'recheck': return cmdRecheck(flags);
    case 'board': return cmdBoard(flags);
    case 'records': return cmdRecords(flags);
    case 'report': return cmdReport(flags);
    case 'recover': return cmdRecover(flags);
    case 'repl': return cmdRepl(flags);
    case 'help':
    case '--help':
    case '-h':
      process.stdout.write(HELP + '\n');
      return;
    default:
      throw new Error(`未知命令 ${command}。运行 node bin/wb.mjs help 查看用法。`);
  }
}

export async function runCli(argv = process.argv.slice(2)) {
  const { _, flags } = parseArgs(argv);
  const command = _[0];
  if (!command || command === 'help' || flags.help) {
    process.stdout.write(HELP + '\n');
    return;
  }
  try {
    await dispatch(command, flags);
  } catch (err) {
    console.error(`错误：${err?.message ?? err}`);
    process.exitCode = 1;
  }
}

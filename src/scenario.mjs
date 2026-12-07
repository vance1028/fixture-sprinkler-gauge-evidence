// 本班演练脚本（现场模拟器 + 检修工作台合演）：
// 用 tools/fixture.mjs 的真实本机端口搭台，按叙事时间线释放原始来件、
// 经控制端 inject 送入“现场读回”（阀位/挂载/压力/回水），复现拔插、
// 仪表重启、丢回应与控制端掉线，最后完成排程、部分/全额签收、 alternate 复核与记录。
//
// 注意：注入的读数是合成台架的现场刺激（与测试中 inject 同一机制）；
// Workbench 本身只采集、分析、签收，不编造证据。

import { writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { once } from 'node:events';
import { createBench } from '../tools/fixture.mjs';
import { Workbench, DEFAULT_FIXTURE } from './workbench.mjs';
import { renderShiftReport } from './report.mjs';
import { formatRange } from './domain.mjs';

export const ORDER_ID = 'MO-SHIFT-A';

/** 依据 session.json 参数构造同一张合并检修领件单。 */
export function buildShiftOrder(parameters) {
  const p = parameters;
  return {
    id: ORDER_ID,
    kind: 'merged-repair',
    title: '合并检修领件单（培训室低压水台架·本班）',
    auditor: '审核员·林',
    note: '两张待复验接件分属 old/new 支路，汇入同一回水箱；另有独立旁路已验件同单管理。',
    lineItems: [
      {
        orderId: 'o67',
        fittingId: 'F-OLD-V2',
        branch: 'old',
        coupler: 'v2',
        a: 's1',
        b: 'out1',
        endpoints: ['s1', 'out1'],
        workpiece: { name: '旧支路软接 v2（接件 o67）', serial: 'WP-OLD-067', claimedTier: p.qualified?.old },
        tiers: [
          { id: 'old-low', label: '旧件低档复验（已领取）', kind: 'pressure-tier', range: [...p.qualified.old], state: 'preserved' },
          { id: 'old-wide', label: '旧件较宽段（等回水归属+P3 核缺口）', kind: 'pressure-tier',
            range: [...p.orders.old.additional], requiredSpan: p.shared.oldSpan, timeout: p.orders.old.timeout, state: 'registered' },
        ],
      },
      {
        orderId: 'o72',
        fittingId: 'F-NEW-V3',
        branch: 'new',
        coupler: 'v3',
        a: 's1',
        b: 'return',
        endpoints: ['s1', 'return'],
        workpiece: { name: '新登记软接 v3（接件 o72，本班新件）', serial: 'WP-NEW-072' },
        tiers: [
          { id: 'new-narrow', label: '新件窄压力区间 + 最短稳定覆盖', kind: 'pressure-tier',
            range: [...p.orders.new.threshold], requiredSpan: p.shared.newSpan, timeout: p.orders.new.timeout, state: 'proposed' },
        ],
      },
      {
        orderId: 'oB9',
        fittingId: 'F-BYPASS-B9',
        branch: 'independent',
        coupler: 'b9',
        a: null,
        b: null,
        endpoints: [],
        workpiece: { name: '独立旁路已验件 b9', serial: 'WP-BYPASS-09' },
        tiers: [
          { id: 'bypass-flow', label: '独立旁路稳态流量（不占双口表）', kind: 'flow-continuity', state: 'preserved' },
        ],
      },
    ],
  };
}

export async function runShift(options = {}) {
  const {
    dir = 'records/shift',
    fixturePath = DEFAULT_FIXTURE,
    fixture: fixtureArg = null,
    reset = true,
    disruptions = true,
    auditor = '审核员·林',
    writeArtifacts = true,
  } = options;

  const fixture = fixtureArg ?? JSON.parse(await readFile(fixturePath, 'utf8'));
  const runId = `shift-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}`;
  const disruptionLog = [];
  const deliveries = {};

  const bench = await createBench(fixture);
  const wb = await Workbench.open({ dir, fixture, ports: bench.addresses, runId, reset, auditor });
  const store = wb.store;

  try {
    // ---- 0. 登记合并领件单 + 审核人提出新复验（先于现场读回） ----
    await wb.registerMergedOrder(buildShiftOrder(fixture.parameters));
    const proposal = await wb.propose({
      orderId: ORDER_ID, tierId: 'new-narrow', auditor,
      note: '新接件 o72 本班申请：P3 双口表两接口实读，给出落入 [32,34] 的窄区间与单代次最短稳定覆盖 13。',
    });

    // ---- 1. 释放既有原始来件到场景钟 21（旧表短区间/旧回水/换位/未在位/旧 claim） ----
    await wb.advance(21);

    // ---- 2. 排程决策：new-first，P3 时间不两次承诺 ----
    const { plan, decision } = await wb.plan(ORDER_ID);

    // ---- 3. 一次阀请求 + 一次表计移装请求（请求时刻独立留存，带设备代次） ----
    const routeReq = await wb.sendDeviceCommand('fittings', {
      op: 'route-request', id: 'cmd-route-new-01', junction: 'J1', branch: 'new',
      coupler: 'v3', action: 'switch', requestedBy: auditor,
    }, { id: 'cmd-route-new-01' });
    const mountReq = await wb.sendDeviceCommand('dual', {
      op: 'mount-request', id: 'cmd-mount-p3-new-01', gauge: 'P3', branch: 'new', inPlace: true,
      requestedBy: auditor,
    }, { id: 'cmd-mount-p3-new-01' });

    // ---- 4. 实际接法切换与本地挂载见证（晚于请求，分别出现） ----
    await wb.control({ op: 'inject', device: 'fittings', kind: 'port', body: {
      junction: 'J1', a: 's1', b: 'return', coupler: 'v3', actualAt: 21, channelA: 'CH1', channelB: 'CH2',
    } });
    await wb.control({ op: 'inject', device: 'dual', kind: 'mount', body: {
      gauge: 'P3', branch: 'new', inPlace: true, at: 21, channels: { a: 'CH1', b: 'CH2' }, witness: 'independent local mount',
    } });
    await wb.syncAll();

    // ---- 5. 释放 24 的旧表 out1 读数与 26 的独立旁路流量 ----
    await wb.advance(24);
    await wb.advance(26);

    // ---- 6. 新支路 P3 第一代次（boot3）早期稳定回读 [25,32) ----
    await wb.advance(28);
    await wb.control({ op: 'inject', device: 'dual', kind: 'pressure', body: {
      node: 's1', gauge: 'P3', boot: 3, from: 25, to: 28, lo: 33.2, hi: 33.5, channel: 'CH1',
    } });

    if (disruptions) {
      // ---- 7a. 拔插：隔开 dual（P3）链路 ----
      await wb.advance(29);
      await wb.control({ op: 'isolate', device: 'dual' });
      const closed = await wb.waitLinkClose('dual', 4000);
      disruptionLog.push(`场景钟 29 对 dual/P3 执行 isolate（拔插）：链路关闭=${closed}；台账保留 boot3 已收读数。`);
      await wb.control({ op: 'resume', device: 'dual' });
      await wb.recoverDevice('dual');
      disruptionLog.push('resume 后重连 dual 并重新 hello/read：同 boot=3，缓存续读，未发生代次切换。');
    }

    // 拔插恢复后的 boot3 第二段 [28,32)
    await wb.advance(30);
    await wb.control({ op: 'inject', device: 'dual', kind: 'pressure', body: {
      node: 'return', gauge: 'P3', boot: 3, from: 28, to: 32, lo: 32.9, hi: 33.2, channel: 'CH2',
    } });
    await wb.syncAll();

    // ---- 8. 审核人先签部分证据：boot3 压力窄带成立但稳定覆盖仅 7 < 13 ----
    const partialSign = await wb.sign({
      orderId: ORDER_ID, tierId: 'new-narrow', scope: 'partial', auditor,
      note: 'boot3 段压力区间已落入 [32,34]，但单代次连续覆盖仅 7（<13），仅签压力区间，不签最短稳定覆盖。',
    });
    deliveries[partialSign.signoff.id] = partialSign.signoff.terminalDelivery ?? { ok: true, note: 'normal receipt' };

    if (disruptions) {
      // ---- 7b. 仪表重启：boot 3→4，index 归零、历史清空、gap ----
      await wb.advance(32);
      const restartResp = await wb.control({ op: 'restart', device: 'dual' });
      await wb.recoverDevice('dual');
      disruptionLog.push(`场景钟 32 仪表重启 dual/P3：boot→${restartResp.boot}，index 重新起算；旧 boot3 读回口径不跨代解释，恢复后按新代次重新采集。`);
    }

    // ---- 9. 新代次（扰动时为重启后的 boot4；无扰动演练时仍为 boot3）完整最短稳定覆盖 [32,45) = 13 ----
    const finalDualBoot = disruptions ? 4 : 3;
    await wb.advance(35);
    await wb.control({ op: 'inject', device: 'dual', kind: 'pressure', body: {
      node: 's1', gauge: 'P3', boot: finalDualBoot, from: 32, to: 39, lo: 33.0, hi: 33.3, channel: 'CH1',
    } });
    await wb.advance(42);
    await wb.control({ op: 'inject', device: 'dual', kind: 'pressure', body: {
      node: 'return', gauge: 'P3', boot: finalDualBoot, from: 39, to: 45, lo: 32.8, hi: 33.1, channel: 'CH2',
    } });

    // ---- 10. 独立流量端给出新支路回水段（延迟归属用） ----
    await wb.advance(45);
    await wb.control({ op: 'inject', device: 'shop', kind: 'outflow', body: {
      branch: 'new', min: 5.2, max: 5.8, from: 38, to: 44,
    } });

    // ---- 11. 换回软接：v2 回到 s1→out1，通道号 CH1/CH2 重现 ----
    await wb.advance(46);
    await wb.control({ op: 'inject', device: 'fittings', kind: 'port', body: {
      junction: 'J1', a: 's1', b: 'out1', coupler: 'v2', actualAt: 46, channelA: 'CH1', channelB: 'CH2',
      note: '软接换回旧支路；通道号与新接法时完全相同',
    } });
    await wb.syncAll();

    if (disruptions) {
      // ---- 7c. 控制端短时掉线：断开工作台到控制端的 JSON 行连接后重连，命令台账仍在 ----
      const controllerClosed = once(wb.controller, 'close').catch(() => {});
      wb.controller.simulateDrop();
      await Promise.race([controllerClosed, new Promise((r) => setTimeout(r, 500))]);
      const commandsAfterDrop = await wb.control({ op: 'commands' });
      disruptionLog.push(`控制端连接短时断开后自动重连；commands 台账保留 ${commandsAfterDrop.commands?.length ?? 0} 条已收请求（含收到时代次）。`);
    }

    // ---- 12. 最终分析 ----
    const analysis = await wb.analyze(ORDER_ID, { save: true });

    // ---- 13. 旧低档原样归档保留（固定 id，wx 不可覆盖） ----
    const oldLow = await wb.preserveOldLow({ auditor: '旧班签收归档（林复核）' });

    // ---- 14. 独立旁路签收：不依赖 P3，竞争期间照常签领 ----
    const bypassSign = await wb.sign({
      orderId: ORDER_ID, tierId: 'bypass-flow', scope: 'all', auditor,
      note: '独立旁路流量端稳态 min=max=4 @[20,25]，独立回路证据，不受 P3 排程冻结。',
    });
    deliveries[bypassSign.signoff.id] = bypassSign.signoff.terminalDelivery ?? { ok: true };

    // ---- 15. 新件全额签收：先对签收终端装 drop-reply，验证丢回应+断线后同 id 重试 ----
    if (disruptions) {
      await wb.control({ op: 'drop-reply', device: 'handover' });
      disruptionLog.push('对签收终端 handover 预置 drop-reply：全额签收请求的首个回应丢失且连接被拆；工作台用同一请求 id 重连重试，台架按 id 回送已存 receipt。');
    }
    const fullSign = await wb.sign({
      orderId: ORDER_ID, tierId: 'new-narrow', scope: 'all', auditor,
      note: 'boot4 单代次 [32,45) 连续覆盖 13；P3 校准后压力可能带落入 [32,34]；新支路回水段经延迟界与该段核心重叠。',
    });
    deliveries[fullSign.signoff.id] = fullSign.terminal?.type
      ? { ok: true, receiptType: fullSign.terminal.type, boot: fullSign.terminal.boot, at: fullSign.terminal.at, retriedSameId: true }
      : fullSign.signoff.terminalDelivery;

    // ---- 16. 旧较宽段明确顺延（证据与表时均不足） ----
    const deferral = await wb.deferTier(ORDER_ID, 'old-wide',
      'new-first 后 P3 在可用窗 [21,45] 内仅剩不足移装+15 稳定覆盖的时间；台账中无 [28,32] 压力回读与对应旧支路回水归属，按承诺顺延下一班，不用新件数据顶替。');

    // ---- 17. 用另一套时钟误差与装配输入复核同一回路原始资料 ----
    const recheckNew = await wb.recheck(ORDER_ID, {
      tierId: 'new-narrow', clockMargin: 3, clockOffsets: { dual: 1 },
      assembly: { gauge: 'P3', mountedBranch: 'new', mountAt: 21, mountDuration: 4, rebootAt: 32, note: '重启不移装，装配输入按本地 mount 见证' },
      auditor,
    });
    const recheckOldWide = await wb.recheck(ORDER_ID, {
      tierId: 'old-wide', clockMargin: 3,
      assembly: { assumeM1MovedToOut1At: 21, note: '检验若按另一装配假设，旧两端读数能否闭合——仍不能跨接法相减' },
      auditor,
    });

    // ---- 18. 总览、恢复核对、报告与摘要落盘 ----
    const board = wb.board(ORDER_ID);
    const reconciliation = await wb.reconcile(ORDER_ID);
    const signoffs = await store.listSignoffs(ORDER_ID);
    const rechecks = await Promise.all(store.state.rechecks
      .filter((m) => m.orderId === ORDER_ID)
      .map((m) => readFile(join(store.recheckDir, `${m.id}.json`), 'utf8').then(JSON.parse)));

    const reportMd = renderShiftReport({
      board, signoffs, rechecks, reconciliation,
      scenario: { runId, sceneEnd: 46, disruptions: disruptionLog },
      deliveries,
    });
    const reportPath = join(dir, 'report.md');
    if (writeArtifacts) await writeFile(reportPath, reportMd, 'utf8');

    const newFinding = board.rows.find((r) => r.tierId === 'new-narrow');
    const summary = {
      runId,
      dir,
      orderId: ORDER_ID,
      reportPath: writeArtifacts ? reportPath : null,
      decision: decision.decision,
      proposalId: proposal.proposal.id,
      commandReceipts: {
        route: { id: routeReq.id ?? 'cmd-route-new-01', type: routeReq.type, boot: routeReq.boot },
        mount: { id: mountReq.id ?? 'cmd-mount-p3-new-01', type: mountReq.type, boot: mountReq.boot },
      },
      outcomes: {
        newNarrowVerdict: newFinding.computedVerdict,
        newInterval: newFinding.interval,
        newStabilityMet: newFinding.stabilityMet,
        newSignoff: fullSign.signoff.id,
        partialSignoff: partialSign.signoff.id,
        oldLowPreserved: oldLow.signoff.id,
        bypassSignoff: bypassSign.signoff.id,
        oldWideState: deferral.state,
        fullSignTerminalOk: Boolean(deliveries[fullSign.signoff.id]?.ok),
      },
      gapCount: wb.generationGaps.length,
      gaps: wb.generationGaps,
      swapRecheckCount: board.swapRecheck.length,
      disruptionLog,
      signoffIds: signoffs.map((s) => s.id),
      recheckIds: rechecks.map((r) => r.id),
    };
    if (writeArtifacts) {
      await writeFile(join(dir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n', 'utf8');
    }
    return { wb, bench, store, board, analysis, signoffs, rechecks, reconciliation, summary, reportMd };
  } finally {
    // 调用方（CLI/测试）可选择继续使用 wb；runShift 默认关闭。
    await wb.close().catch(() => {});
    await bench.close().catch(() => {});
  }
}

export { formatRange };

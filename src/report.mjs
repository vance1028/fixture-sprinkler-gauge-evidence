// 把台账/分析/签收结果渲染成能讲清覆盖边界的中文记录（Markdown）。

import { formatRange } from './domain.mjs';

function mdTable(headers, rows) {
  const head = `| ${headers.join(' | ')} |`;
  const sep = `| ${headers.map(() => '---').join(' | ')} |`;
  const body = rows.map((r) => `| ${r.map((c) => String(c ?? '').replace(/\n/g, '<br>').replace(/\|/g, '\\|')).join(' | ')} |`);
  return [head, sep, ...body].join('\n');
}

function fmtWindow(w) {
  if (!w) return '—';
  if (Array.isArray(w)) return formatRange(w);
  return `[${w.from}, ${w.to})`;
}

export function renderShiftReport({ board, signoffs, rechecks = [], reconciliation = null, scenario = null, deliveries = {} }) {
  const b = board;
  const order = b.order;
  const lines = [];
  lines.push(`# 水回路复验本班记录：${order.title ?? order.id}`);
  lines.push('');
  lines.push(`- 领件单：\`${order.id}\`（合并检修领件单）`);
  lines.push(`- 运行编号：\`${scenario?.runId ?? '—'}\``);
  lines.push(`- 生成时间：${new Date().toISOString()}`);
  lines.push(`- 台架性质：消防器材培训室闭式低压水台架，仅用于水回路观测演练；本机合成设备，无第三方依赖。`);
  lines.push(`- 现场钟终点：${scenario?.sceneEnd ?? '—'}`);
  lines.push('');

  lines.push('## 1. 结论速览（覆盖边界）');
  lines.push('');
  lines.push(mdTable(
    ['接件/支路', '档位', '要求带/最短覆盖', '分析判定', '签收', '证据区间（校准后可能带）'],
    b.rows.map((r) => {
      const sign = r.signoffs.map((s) => `${s.scope === 'all' ? '全额' : '部分'}·${s.id}`).join('<br>') || '—';
      const req = r.requiredRange ? `${formatRange(r.requiredRange)}${r.requiredSpan ? ` / 稳定≥${r.requiredSpan}` : ''}` : '流量连续性';
      return [
        `${r.fittingId}<br>${r.branch}/${r.coupler}`,
        `${r.tierLabel}<br>\`${r.tierId}\``,
        req,
        verdictZh(r.computedVerdict),
        `${r.tierState}${sign ? `<br>${sign}` : ''}`,
        r.interval ? formatRange(r.interval) : '—',
      ];
    }),
  ));
  lines.push('');
  lines.push('**本班排程决策：双口表 P3 先给新支路（new-first）。** 原因与账见第 3 节。旧支路既有的低档复验照原参数保留；旧较宽段 [28,32] 因表时与回水归属不足，登记顺延，不用另一接件数据顶替；独立旁路已验件不参与表计竞争、未被冻结。');
  lines.push('');

  lines.push('## 2. 各档位证据与覆盖边界');
  for (const r of b.rows) {
    lines.push(`### ${r.tierLabel}（${r.tierId}）— ${r.fittingId} @ ${r.branch}/${r.coupler}`);
    lines.push('');
    lines.push(`- 要求：${r.requiredRange ? `压力带 ${formatRange(r.requiredRange)}` : '独立流量连续'}${r.requiredSpan ? `；单代次最短稳定覆盖 ${r.requiredSpan}（半开区间）` : ''}${r.timeout ? `；订单时限场景钟 ${r.timeout}` : ''}`);
    lines.push(`- 判定：**${verdictZh(r.computedVerdict)}**；证据条目 ${r.evidenceCount}；稳定覆盖达标：${r.stabilityMet === null ? '不适用' : r.stabilityMet ? '是' : '否'}`);
    if (r.interval) lines.push(`- 校准后压力可能区间：\`${formatRange(r.interval)}\`（表计校准与读数包络，保守含误差）`);
    if (r.attribution?.length) lines.push(`- 回水归属：${r.attribution.map((a) => `${a.branch}=${attributionZh(a.status)}`).join('；')}`);
    if (r.signoffs.length) lines.push(`- 签收记录：${r.signoffs.map((s) => `\`${s.id}\`（${s.scope}，${s.status}）`).join('、')}`);
    lines.push('- 覆盖边界说明：');
    for (const boundary of r.boundaries.slice(0, 12)) lines.push(`  - ${boundary}`);
    lines.push('');
  }

  lines.push('## 3. 合用双口表 P3 的时间承诺（不得两次承诺）');
  const decision = b.decisions.at(-1);
  if (decision) {
    lines.push(`决策：**${decision.decision}**（方案 ${decision.recommendedOptionId ?? 'new-first'}）`);
    lines.push('');
    for (const reason of decision.reasons ?? []) lines.push(`- ${reason}`);
    lines.push('');
    lines.push(mdTable(
      ['承诺', '支路/档位', '本班是否可兑现', '窗口/条件'],
      (decision.promises ?? []).map((p) => [
        p.id, `${p.branch}/${p.tier}`,
        p.fulfillable === false || p.fulfillableThisShift === false ? '否（顺延下一班）' : '是',
        p.window ? fmtWindow(p.window) : (p.needed ? `需移装 ${p.needed.mount} + 稳定 ${p.needed.stableSpan}，带 ${formatRange(p.needed.range)}，时限 ${p.needed.timeout}` : (p.note ?? '')),
      ]),
    ));
  }
  lines.push('');
  lines.push('当前占表：');
  if (b.gauge.holders.length) {
    for (const h of b.gauge.holders) {
      lines.push(`- P3 → ${h.branch}/${h.tier ?? '—'}：计划占用窗 ${fmtWindow(h.occupancy)}（计划 ${h.planId}）` +
        (h.actual?.occupancy ? `；实际见证占用 ${fmtWindow(h.actual.occupancy)}（${h.actual.generation != null ? `boot ${h.actual.generation}，` : ''}挂载@${h.actual.mountAt}，稳定段 ${fmtWindow(h.actual.stableSegment)}）` : ''));
    }
  } else lines.push('- 无在途占用。');
  lines.push(`冲突检出：${b.gauge.conflicts.length} 处（同时承诺两路时的重叠会被拒绝）。`);
  lines.push('');

  lines.push('## 4. 签收保存的实际设备、工件与证据时间范围');
  for (const s of signoffs) {
    lines.push(`### 签收 \`${s.id}\`（${s.scope}，审核人：${s.auditor}${s.preserved ? '，归档/保留' : ''}）`);
    lines.push('');
    lines.push(`- 领件单：\`${s.orderId}\`；工件：${(s.workpieces ?? []).map((w) => `${w.fittingId}（${w.branch}/${w.coupler}，${w.workpiece?.serial ?? w.workpiece?.name ?? ''}）`).join('；')}`);
    lines.push(`- 参数摘要：\`${s.parameterDigest}\`（签收时参数快照已随记录保存，复核不改写）`);
    lines.push('- 实际接过的设备与代次：');
    for (const d of s.devices ?? []) {
      lines.push(`  - ${d.device}：kind=[${[...(d.kinds ?? [])].join(',')}]，boot 代次=[${[...(d.boots ?? [])].join(',')}]，表计=[${[...(d.gauges ?? [])].join(',') || '—'}]`);
    }
    lines.push('- 证据时间范围（设备钟字段 → 外层场景 at）：');
    for (const tr of s.evidenceTimeRanges ?? []) {
      const field = tr.field?.from != null ? `[${tr.field.from}, ${tr.field.to})` : `at=${tr.field?.at ?? '?'}`;
      lines.push(`  - \`${tr.uid}\` ${tr.kind}@${tr.device}/b${tr.boot}：设备时间 ${field}；外层到达 at=${tr.at}`);
    }
    lines.push('- 记录的覆盖边界：');
    for (const cb of s.coverage?.boundaries ?? []) lines.push(`  - ${cb}`);
    const delivery = deliveries[s.id] ?? s.terminalDelivery;
    if (delivery?.source) {
      lines.push(`- 签收终端留存：${delivery.source}（${delivery.claimUid ?? ''}）`);
    } else if (delivery) {
      lines.push(`- 签收终端投递：${delivery.ok ? `成功（${delivery.retriedSameId ? '丢回应后同 id 重试取回 receipt；' : ''}receipt boot=${delivery.boot ?? '?'}，at=${delivery.receiptAt ?? delivery.at ?? '?'}）` : `失败：${delivery.error}`}`);
    }
    lines.push('');
  }

  if (rechecks.length) {
    lines.push('## 5. 另一套时钟误差/装配输入的复核（原签收参数保留）');
    for (const rc of rechecks) {
      lines.push(`### 复核 \`${rc.id}\`（${rc.orderId}${rc.tierId ? ` / ${rc.tierId}` : ''}）`);
      lines.push('');
      lines.push(`- 覆盖输入：clockMargin=${rc.overrides?.clockMargin ?? '—'}，clockOffsets=${JSON.stringify(rc.overrides?.clockOffsets ?? {})}，assembly=${JSON.stringify(rc.overrides?.assembly ?? null)}`);
      lines.push(`- 原参数摘要：\`${rc.originalParameterDigest}\`；基于签收：${rc.basedOnSignoff ? `\`${rc.basedOnSignoff.id}\`（\`${rc.basedOnSignoff.parameterDigest}\`）` : '无'}`);
      for (const r of rc.results ?? []) {
        lines.push(`- ${r.tierId}（${r.branch}）：重算判定 **${verdictZh(r.verdict)}**；重算区间 ${r.recomputedInterval ? formatRange(r.recomputedInterval) : '—'}；稳定覆盖 ${r.stability?.longest ? fmtWindow(r.stability.longest) + `（${r.stability.longest.length}）` : '—'}。`);
      }
      lines.push('- 结论仅为复核旁证，已签收记录照原参数保留。');
      lines.push('');
    }
  }

  lines.push('## 6. 途中扰动与恢复核对');
  if (scenario?.disruptions?.length) {
    for (const d of scenario.disruptions) lines.push(`- ${d}`);
    lines.push('');
  }
  if (reconciliation) {
    lines.push('代次缺口（gap）记录：');
    if (!reconciliation.generationGaps?.length) lines.push('- 无。');
    for (const g of reconciliation.generationGaps ?? []) {
      lines.push(`- ${g.device}：boot ${g.fromBoot} → ${g.toBoot}，gap=${g.gap}（旧代次历史不跨代解释）`);
    }
    lines.push('');
    lines.push(`恢复后最新实际管路：${reconciliation.latestRouting ? `${reconciliation.latestRouting.coupler}（${reconciliation.latestRouting.a}→${reconciliation.latestRouting.b}，actualAt=${reconciliation.latestRouting.at}）` : '—'}`);
    lines.push('恢复后测试承诺核对：');
    const promiseStatusZh = { signed: '已签收兑现', 'deferred-next-shift': '顺延下一班', fulfillable: '仍可兑现' };
    for (const p of reconciliation.promises ?? []) lines.push(`- ${p.id}（${p.branch}/${p.tier}）：**${promiseStatusZh[p.status] ?? (p.fulfillable ? '可兑现' : '顺延')}** — ${p.note}`);
    lines.push('');
    lines.push('设备命令台账（controller commands，含收到时代次）：');
    lines.push(mdTable(['设备', 'boot', '场景 at', 'op', '请求 id'],
      (reconciliation.commands ?? []).map((c) => [c.device, c.boot, c.at, c.op, c.id])));
    lines.push('');
  }

  lines.push('## 7. 换回软接后的复核清单');
  if (!b.swapRecheck?.length) lines.push('（无）');
  for (const item of b.swapRecheck ?? []) {
    lines.push(`- **[${item.type}]** ${item.action}`);
    if (item.channel) lines.push(`  - 通道 ${item.channel} 的历史归属：${(item.observations ?? []).join('；')}`);
    if (item.usedCoupler) lines.push(`  - 原接法 ${item.usedCoupler} → 现接法 ${item.latestCoupler}（${item.latestMapping?.a}→${item.latestMapping?.b}@${item.latestMapping?.at}）；相关读数：${(item.evidence ?? []).map((u) => `\`${u}\``).join('、')}`);
    if (item.uid) lines.push(`  - 相关读数：\`${item.uid}\`（${item.label ?? ''}）`);
  }
  lines.push('');

  lines.push('## 8. 方法与歧义处理规则');
  lines.push('');
  lines.push('- 时间区间一律半开 `[from, to)`；请求时刻、实际接法切换（port.actualAt）、压力稳定窗（pressure.from/to）、独立流量证据（outflow.from/to）分别留存，不合并为同一时刻。');
  lines.push('- 设备钟与参考钟的偏差按 `initialClockMargin`（本班 2；复核可换另一套，如 3）做可能范围对齐；同一设备同代次内的连续窗直接合并，跨 boot 代次不拼接。');
  lines.push('- 压力真值带 = 自报 [lo,hi] 叠加表计校准界（M1 ±1、P3 ±0.2）；接件两端压差只用同一接法代次、同一闭合管路内的两端读数合成。');
  lines.push('- 某支路被隔开时，供水总压不等于接件两端差：处于另一接法代次的读数被排除出覆盖计算，只列为可能范围。');
  lines.push('- 共用回水箱的回水按 `guardDelayByBranch`（old [1,4]、new [2,6]）反推源段并与压力稳定窗重叠归属；多候选重叠判为歧义；`branch=independent` 的流量段是可独立使用的段。');
  lines.push('- 只要局部读数、时钟或同一回路闭合仍有歧义，记录给出可能范围与可用独立段；绝不拿另一接件的数据填成正常。');
  lines.push('- 单只可移装双口表 P3 的占用窗口互不重叠；合并不了的需求登记为顺延承诺。');
  lines.push('');
  lines.push('---');
  lines.push('本记录由 `src/workbench.mjs` + `tools/shift.mjs` 对本机合成台架实端口采集生成；所有结论可由 `npm test` 与 `node tools/shift.mjs` 复现。');
  return lines.join('\n') + '\n';
}

function verdictZh(v) {
  return {
    satisfied: '满足（可全额签收）',
    'pressure-interval-only': '压力区间成立、稳定覆盖不足（可部分签收）',
    partial: '部分证据',
    missing: '证据缺失',
    ambiguous: '歧义（仅给可能范围）',
    'claim-only': '仅有终端领取记录',
    'satisfied-flow': '独立流量段满足',
    preserved: '旧档保留',
    unknown: '未分析',
  }[v] ?? v;
}

function attributionZh(s) {
  return { attributed: '已归属', ambiguous: '归属歧义', independent: '独立回路', unattributed: '未归属' }[s] ?? s;
}

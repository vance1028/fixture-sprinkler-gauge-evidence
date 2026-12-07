// 复验分析：把原始来件绑定到具体接件/档位，计算校准+时钟后的压力可能区间、
// 单代次最短稳定覆盖、回水归属与回路闭合；歧义时给出可能范围与可用独立段。
// 本模块只读原始台账与参数覆盖，绝不修改已签收记录。

import {
  interval, mergeIntervals, continuousSegment, pressureEnvelope, calibratedBand,
  calibrationFor, narrowIntervalVerdict, bindPressureToFitting, routingTimeline,
  mountWitnesses, latestMount, attributeReturnFlow, alignPossible, formatRange,
  recheckParameters,
} from './domain.mjs';

function effectiveParameters(parameters, overrides) {
  return overrides ? recheckParameters(parameters, overrides) : parameters;
}

function clockMarginOf(params) {
  return params?.intervalRule?.initialClockMargin ?? 0;
}

function itemTimeRange(item, params, overrides) {
  const margin = clockMarginOf(params);
  const offset = overrides?.clockOffsets?.[item.device] ?? 0;
  const w = interval(item.body.from ?? item.body.at ?? item.at, item.body.to ?? item.body.at ?? item.at);
  return { deviceClock: { from: w.from, to: w.to }, scenePossible: alignPossible(w, margin, offset), margin, offset };
}

/**
 * 分析整张合并领件单。
 * @param {object} order 登记的合并单（含 lineItems/tiers）
 * @param {Array} evidence 台账原始证据
 * @param {object} parameters fixtures/session.json 的 parameters
 * @param {object} overrides 复核用 {clockMargin, clockOffsets, assembly, calibration}
 */
export function analyzeOrder(order, evidence, parameters, overrides = null) {
  const params = effectiveParameters(parameters, overrides);
  const margin = clockMarginOf(params);
  const timeline = routingTimeline(evidence.filter((e) => e.kind === 'port'));
  const mounts = mountWitnesses(evidence.filter((e) => e.kind === 'mount'));
  const pressures = evidence.filter((e) => e.kind === 'pressure');
  const flows = evidence.filter((e) => e.kind === 'outflow');
  const claims = evidence.filter((e) => e.kind === 'claim');

  const tierFindings = [];
  const bindingAudit = [];

  for (const line of order.lineItems ?? []) {
    const fitting = {
      fittingId: line.fittingId, branch: line.branch, coupler: line.coupler,
      a: line.a ?? null, b: line.b ?? null, endpoints: line.endpoints ?? [line.a, line.b].filter(Boolean),
    };

    // ---- 压力来件绑定 ----
    const boundReads = [];
    const mismatchedReads = [];
    const unboundReads = [];
    for (const p of pressures) {
      const binding = bindPressureToFitting(p, fitting, timeline, margin);
      const time = itemTimeRange(p, params, overrides);
      const record = { item: p, binding, time };
      if (binding.routingMismatch) mismatchedReads.push(record);
      else if (binding.nodeMatches && binding.mappingMatches) boundReads.push(record);
      else if (binding.nodeMatches) mismatchedReads.push(record);
      else unboundReads.push(record);
      bindingAudit.push({
        uid: p.uid, device: p.device, boot: p.boot, gauge: p.body.gauge, node: p.body.node,
        branch: line.branch, outcome: binding.routingMismatch ? 'routing-mismatch'
          : binding.nodeMatches && binding.mappingMatches ? 'bound' : 'node-unmatched',
        activeCoupler: binding.mapping?.coupler ?? null, expectedCoupler: fitting.coupler ?? null,
      });
    }

    // ---- 回水归属（该支路流量段；候选压力段按 表计+代次 合并，不跨 boot） ----
    const branchFlows = flows.filter((f) => f.body.branch === line.branch);
    const segGroups = new Map();
    for (const r of boundReads) {
      const key = `${r.item.body.gauge ?? '?'}|b${r.item.boot}`;
      if (!segGroups.has(key)) segGroups.set(key, []);
      segGroups.get(key).push(interval(r.item.body.from, r.item.body.to));
    }
    const candidateSegments = [];
    for (const [key, windows] of segGroups) {
      for (const merged of mergeIntervals(windows)) {
        candidateSegments.push({
          uid: `segment:${key}:${merged.from}-${merged.to}`,
          generation: Number(key.split('b')[1] ?? 0),
          window: merged,
          aligned: alignPossible(merged, margin),
          memberUids: boundReads.filter((r) => `${r.item.body.gauge ?? '?'}|b${r.item.boot}` === key).map((r) => r.item.uid),
        });
      }
    }
    const attributions = branchFlows.map((f) => attributeReturnFlow(f, candidateSegments, params, margin));

    // ---- 挂载见证 ----
    const gaugeUsed = [...new Set(boundReads.map((r) => r.item.body.gauge).filter(Boolean))];
    const mountStates = gaugeUsed.map((gauge) => ({
      gauge,
      witness: latestMount(mounts, { gauge, branch: line.branch }),
    }));

    // ---- 档位计算 ----
    for (const tier of line.tiers ?? []) {
      const finding = analyzeTier({
        order, line, tier, boundReads, mismatchedReads, unboundReads,
        attributions, claims, mounts, mountStates, timeline, params, margin, overrides,
      });
      tierFindings.push(finding);
    }
  }

  const swapRecheck = computeSwapRecheck({ evidence, timeline });

  return {
    orderId: order.id,
    analyzedAt: new Date().toISOString(),
    overrides: overrides ? { clockMargin: overrides.clockMargin ?? null, clockOffsets: overrides.clockOffsets ?? {},
      assembly: overrides.assembly ?? null, calibration: overrides.calibration ?? null } : null,
    parametersDigest: null,
    routingTimeline: timeline.map((t) => ({ at: t.at, junction: t.junction, a: t.a, b: t.b, coupler: t.coupler,
      channelA: t.channelA, channelB: t.channelB })),
    latestRouting: timeline[timeline.length - 1] ?? null,
    bindingAudit,
    tiers: tierFindings,
    swapRecheck,
    summary: summarizeFindings(tierFindings),
  };
}

function analyzeTier(ctx) {
  const { line, tier, boundReads, mismatchedReads, unboundReads, attributions, claims, mountStates, params, margin } = ctx;
  const requiredRange = tier.range ?? null;
  const requiredSpan = tier.requiredSpan ?? null;

  const evidenceIds = new Set();
  const supportingIds = new Set();
  const quarantinedIds = new Set();
  const possibleRanges = [];
  const independentSegments = [];
  const boundaries = [];

  // 关联的终端 claim（旧低档领取记录）
  const tierClaims = claims.filter((c) => c.body.order === line.orderId || c.body.order === tier.claimOrder);
  for (const c of tierClaims) {
    evidenceIds.add(c.uid);
    supportingIds.add(c.uid);
    if (Array.isArray(c.body.range) && requiredRange &&
        c.body.range[0] === requiredRange[0] && c.body.range[1] === requiredRange[1]) {
      boundaries.push(`签收终端 ${c.device} 于场景钟 ${c.at} 留有 ${c.body.order} 的 claim/${c.body.phase} 记录，档位 ${formatRange(c.body.range)}。`);
    }
  }

  // 流量连续性档位（独立旁路）
  if (tier.kind === 'flow-continuity') {
    const flowEvidence = attributions;
    for (const a of flowEvidence) { evidenceIds.add(a.flowUid); supportingIds.add(a.flowUid); }
    const steady = flowEvidence
      .filter((a) => a.reportedRange[0] === a.reportedRange[1])
      .map((a) => ({ uid: a.flowUid, branch: a.branch, flow: a.reportedRange[0], window: a.flowWindow, status: a.status }));
    if (steady.length) {
      for (const s of steady) independentSegments.push({ kind: 'flow-steady', ...s });
      boundaries.push(`独立支路 ${line.branch} 的流量端给出 min=max=${steady[0].flow} 的稳态段 ${formatWindow(steady[0].window)}，不经过合用双口表。`);
      return baseFinding(ctx, {
        verdict: 'satisfied',
        satisfiedBy: 'independent-flow',
        pressure: null,
        stability: null,
        attributions: flowEvidence,
        steadyFlow: steady,
        evidenceIds: [...evidenceIds],
        supportingEvidenceIds: [...supportingIds],
        quarantinedEvidenceIds: [],
        possibleRanges,
        independentSegments,
        boundaries,
        closure: { closed: true, reasons: ['独立流量端自证回路段，分支标签与登记一致'], warnings: [] },
      });
    }
    return baseFinding(ctx, {
      verdict: 'missing', satisfiedBy: null, pressure: null, stability: null,
      attributions: flowEvidence, steadyFlow: [], evidenceIds: [...evidenceIds],
      supportingEvidenceIds: [...supportingIds], quarantinedEvidenceIds: [],
      possibleRanges, independentSegments,
      boundaries: ['未找到该独立支路的稳态流量证据。'],
      closure: { closed: false, reasons: ['缺少独立流量段'], warnings: [] },
    });
  }

  // 压力档位：按 表计+代次 分组，禁止跨 boot 拼接连续覆盖
  const groups = new Map();
  for (const r of boundReads) {
    const key = `${r.item.body.gauge ?? '?'}|b${r.item.boot}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
    evidenceIds.add(r.item.uid);
    supportingIds.add(r.item.uid);
    // 绑定所依据的实际接法见证（port）也要进入签收证据清单
    if (r.binding.mapping?.uid) {
      evidenceIds.add(r.binding.mapping.uid);
      supportingIds.add(r.binding.mapping.uid);
    }
  }
  for (const ms of mountStates) {
    if (ms.witness?.uid) {
      evidenceIds.add(ms.witness.uid);
      supportingIds.add(ms.witness.uid);
    }
  }

  let best = null; // 最佳代次段判定
  const generationResults = [];
  for (const [key, reads] of groups) {
    const gauge = reads[0].item.body.gauge;
    const boot = reads[0].item.boot;
    const envelope = pressureEnvelope(reads.map((r) => r.item.body), params, ctx.overrides?.calibration);
    const windows = reads.map((r) => r.time.deviceClock);
    const coverage = continuousSegment(windows, requiredSpan ?? 0);
    // 最长连续段无论是否达到要求都要如实报告（达不到时 segment 为 null，但 merged 里有真实最长段）
    const longestMerged = coverage.merged.reduce((acc, cur) =>
      (!acc || (cur.to - cur.from) > (acc.to - acc.from)) ? cur : acc, null);
    const verdict = requiredRange ? narrowIntervalVerdict(envelope.possible, requiredRange) : null;
    const mount = mountStates.find((m) => m.gauge === gauge)?.witness ?? null;
    const gen = {
      key, gauge, boot,
      readCount: reads.length,
      uids: reads.map((r) => r.item.uid),
      nominalSpan: envelope.nominal,
      calibratedPossible: envelope.possible,
      windows: windows.map((w) => ({ from: w.from, to: w.to })),
      mergedWindows: coverage.merged.map((i) => ({ from: i.from, to: i.to })),
      longestSegment: longestMerged ? { from: longestMerged.from, to: longestMerged.to, length: round(longestMerged.to - longestMerged.from) } : null,
      requiredSegment: coverage.segment ? { from: coverage.segment.from, to: coverage.segment.to, length: round(coverage.length) } : null,
      spanRequirementMet: requiredSpan ? coverage.length + 1e-9 >= requiredSpan : true,
      tierVerdict: verdict,
      mountWitness: mount ? { gauge: mount.gauge ?? gauge, at: mount.at, branch: mount.branch, inPlace: mount.inPlace, uid: mount.uid } : null,
    };
    generationResults.push(gen);
    possibleRanges.push({
      label: `${gauge}/boot${boot} 校准后压力可能带`,
      range: envelope.possible,
      nominal: envelope.nominal,
      generation: boot,
      uids: gen.uids,
    });
    const score = (verdict?.meets ? 2 : 0) + (gen.spanRequirementMet ? 1 : 0);
    if (!best || score > best.score) best = { gen, score };
  }

  // 接法错代次的读数：不能拿来填本接件，只作为歧义可能范围列出
  for (const r of mismatchedReads) {
    evidenceIds.add(r.item.uid);
    quarantinedIds.add(r.item.uid);
    const cal = calibrationFor(params, r.item.body.gauge, ctx.overrides?.calibration);
    const possible = calibratedBand(r.item.body, cal);
    possibleRanges.push({
      label: `接法代次不符的 ${r.item.body.gauge}@${r.item.body.node} 读数（active=${r.binding.mapping?.coupler ?? '?'}，expected=${fittingCoupler(ctx)}）`,
      range: possible,
      nominal: [Number(r.item.body.lo), Number(r.item.body.hi)],
      generation: r.item.boot,
      excludedFromCoverage: true,
      reason: '该读数窗口内实际生效的是另一接法；支路被隔开时供水总压不等于接件两端差',
      uids: [r.item.uid],
      window: { from: r.item.body.from, to: r.item.body.to },
    });
  }
  for (const r of unboundReads) {
    evidenceIds.add(r.item.uid);
    quarantinedIds.add(r.item.uid);
    possibleRanges.push({
      label: `未绑定到本接件端点的 ${r.item.body.gauge}@${r.item.body.node}`,
      range: null,
      excludedFromCoverage: true,
      uids: [r.item.uid],
    });
  }

  // 归属状态汇总
  const attributed = attributions.filter((a) => a.status === 'attributed');
  const ambiguousAttr = attributions.filter((a) => a.status === 'ambiguous');
  const independentAttr = attributions.filter((a) => a.status === 'independent');
  for (const a of attributions) {
    evidenceIds.add(a.flowUid);
    supportingIds.add(a.flowUid);
    const core = a.coreMatches?.[0];
    if (a.status === 'attributed' && core?.overlap) {
      independentSegments.push({
        kind: 'return-flow-attributed', flowUid: a.flowUid, branch: a.branch,
        flowWindow: a.flowWindow, sourceWindow: a.source,
        overlap: core.overlap, matchedSegment: core.pressureUid, generation: core.generation,
      });
      boundaries.push(`回水量 ${a.flowUid}（流量 ${formatRange(a.reportedRange)}，窗 ${formatWindow(a.flowWindow)}）经延迟界 ${formatRange(a.delay)} 反推源段 ${formatWindow(a.source)}，` +
        `与单代次压力段 ${core.pressureUid} 原生重叠 ${core.overlap.length}（归属 ${line.branch} 回路；压力与流量来自独立端）。`);
    } else if (a.status === 'ambiguous') {
      const coreDesc = (a.coreMatches ?? []).map((m) => `${m.pressureUid}×${m.overlap.length}`).join('、') || '无原生重叠';
      boundaries.push(`回水 ${a.flowUid} 在时钟余量保守对齐下可与多个压力段候选重叠（原生核心重叠：${coreDesc}），归属保留候选可能范围；` +
        `但压力稳定覆盖按单代次认定，不跨 boot 拼接，故不影响本档结论。`);
      for (const m of a.matches) {
        independentSegments.push({
          kind: 'return-flow-candidate', flowUid: a.flowUid, branch: a.branch,
          sourceWindow: a.sourcePossible, candidate: m.pressureUid, overlap: m.overlap,
        });
      }
    }
  }

  // 闭合判定：只对“已绑定到本接件”的证据要求闭合；被隔离的错代次读数
  // 是其他接法的资料，进入 possibleRanges 与边界说明，不拖垮本档自身闭合。
  const closureReasons = [];
  const closureWarnings = [];
  let closed = true;
  const gaugeUsed = [...new Set(boundReads.map((r) => r.item.body.gauge).filter(Boolean))];
  if (!boundReads.length) {
    closed = false;
    closureReasons.push('没有绑定到本接件当前登记接法的压力读数');
  }
  if (mismatchedReads.length) {
    closureWarnings.push(`${mismatchedReads.length} 条压力读数虽落在同名端点，但产生于另一接法代次，已隔离不计入本档（共享供水节点/换通道时尤其需要）`);
    for (const r of mismatchedReads) {
      boundaries.push(`隔离读数 ${r.item.uid}：${r.item.body.gauge}@${r.item.body.node} 窗 [${r.item.body.from},${r.item.body.to}) ` +
        `时生效接法为 ${r.binding.mapping?.coupler ?? '?'}（本接件登记 ${fittingCoupler(ctx)}）；不跨接法相减、不顶替本档。`);
    }
  }
  if (unboundReads.length) {
    closureWarnings.push(`${unboundReads.length} 条压力读数的节点不属于本接件登记端点，未纳入计算`);
  }
  const missingMount = mountStates.some((m) => m.witness === null);
  if (gaugeUsed.length && missingMount) {
    closureWarnings.push('缺少该表计在本支路的本地在位见证（mount/inPlace）；接法 port 事件部分支撑闭合，建议补挂载见证');
  }
  if (requiredSpan && best && !best.gen.spanRequirementMet) {
    closed = false;
    closureReasons.push(`单一代次最长连续稳定覆盖 ${best.gen.longestSegment?.length ?? 0} < 要求 ${requiredSpan}（不得跨 boot 拼接）`);
  }
  if (requiredRange && best?.gen.tierVerdict && !best.gen.tierVerdict.meets) {
    closed = false;
    closureReasons.push(`校准后压力可能带 ${formatRange(best.gen.calibratedPossible)} 未完全落入要求带 ${formatRange(requiredRange)}`);
  }

  let verdict = 'missing';
  if (best) {
    const pressureOk = !requiredRange || best.gen.tierVerdict?.meets;
    const spanOk = !requiredSpan || best.gen.spanRequirementMet;
    if (pressureOk && spanOk && closed) verdict = 'satisfied';
    else if (pressureOk && !spanOk) verdict = 'pressure-interval-only';
    else if (pressureOk || best.gen.readCount > 0) verdict = 'partial';
  }
  if (tierClaims.length && verdict === 'missing') verdict = 'claim-only';

  if (verdict === 'satisfied' && best) {
    const g = best.gen;
    boundaries.push(...[
      `采用 ${g.gauge}（boot ${g.boot}，单代次）${g.readCount} 条实际回读；仪表自报跨度 ${formatRange(g.nominalSpan)}，` +
      `叠加校准后压力可能区间 ${formatRange(g.calibratedPossible)}，要求带 ${formatRange(requiredRange)}，判定 ${g.tierVerdict.inside ? '完全包含' : '重叠'}。`,
      requiredSpan ? `连续稳定覆盖 ${formatWindow(g.longestSegment)} 长 ${round(g.longestSegment.length)}（≥ 最短 ${requiredSpan}，半开区间）。` : '',
      g.mountWitness ? `移装/在位由独立本地 mount 见证（${g.mountWitness.gauge}→${g.mountWitness.branch}@${g.mountWitness.at}）。` : '（无 mount 见证）',
      `时间解释使用初始时钟误差界 ±${margin}；不同设备时钟域按可能范围对齐，不把请求时刻当作实际切换时刻。`,
    ].filter(Boolean));
  } else if (best) {
    const g = best.gen;
    boundaries.push(`当前最佳代次 ${g.gauge}/boot${g.boot}：压力可能带 ${formatRange(g.calibratedPossible)}；` +
      `最长连续覆盖 ${g.longestSegment ? round(g.longestSegment.length) : 0}（要求 ${requiredSpan ?? '无'}）；结论：${verdict}。`);
  }
  if (!attributed.length && line.branch !== 'independent') {
    boundaries.push('暂无可以归属到本支路的独立回水量段；压力结论缺少流量端独立佐证。');
  }

  return baseFinding(ctx, {
    verdict,
    satisfiedBy: verdict === 'satisfied' ? 'pressure+stability+attribution' : null,
    pressure: best ? {
      bestGeneration: best.gen.key,
      narrowInterval: best.gen.calibratedPossible,
      nominal: best.gen.nominalSpan,
      tierCheck: best.gen.tierVerdict,
      generations: generationResults,
    } : null,
    stability: best ? {
      requiredSpan: requiredSpan ?? null,
      bestGeneration: best.gen.key,
      longest: best.gen.longestSegment,
      met: best.gen.spanRequirementMet,
    } : null,
    attributions,
    mountStates,
    evidenceIds: [...evidenceIds],
    supportingEvidenceIds: [...supportingIds],
    quarantinedEvidenceIds: [...quarantinedIds],
    possibleRanges,
    independentSegments,
    boundaries,
    closure: { closed, reasons: closureReasons, warnings: closureWarnings },
  });
}

function fittingCoupler(ctx) {
  return ctx.line?.coupler ?? null;
}

function baseFinding(ctx, fields) {
  return {
    orderId: ctx.order.id,
    lineOrderId: ctx.line.orderId,
    fittingId: ctx.line.fittingId,
    branch: ctx.line.branch,
    coupler: ctx.line.coupler,
    tierId: ctx.tier.id,
    tierLabel: ctx.tier.label ?? ctx.tier.id,
    kind: ctx.tier.kind ?? 'pressure-tier',
    requiredRange: ctx.tier.range ?? null,
    requiredSpan: ctx.tier.requiredSpan ?? null,
    timeout: ctx.tier.timeout ?? null,
    ...fields,
  };
}

function formatWindow(w) {
  return w ? `[${w.from}, ${w.to})` : '∅';
}

function round(x) {
  return Math.round((x + Number.EPSILON) * 1000) / 1000;
}

/**
 * 换回软接之后的复核清单：
 *  - 证据绑定所依赖的接法映射已被更新的 port 事件取代；
 *  - 同一通道号在不同接法/端点下重复出现（通道号不能单独证明归属）。
 * 已签收记录作为当时覆盖边界继续有效，不被本清单改写。
 */
export function computeSwapRecheck({ evidence, timeline }) {
  const latest = timeline[timeline.length - 1] ?? null;
  const items = [];
  const channelOwners = new Map();
  for (const t of timeline) {
    for (const [ch, node] of [[t.channelA, t.a], [t.channelB, t.b]]) {
      if (!ch) continue;
      if (!channelOwners.has(ch)) channelOwners.set(ch, new Set());
      channelOwners.get(ch).add(`${t.coupler}:${node}@${t.at}`);
    }
  }
  for (const [ch, owners] of channelOwners) {
    if (owners.size > 1) {
      items.push({
        type: 'channel-reuse',
        channel: ch,
        observations: [...owners],
        action: '软接换位后通道号可能完全相同；必须用新的 port/mount 本地见证重新绑定接口，不得按通道号沿用旧归属。',
      });
    }
  }

  // 按压力读数窗口中点归属接法代次，汇总每个历史 coupler 的证据（去重）
  const pressureItems = evidence.filter((e) => e.kind === 'pressure');
  const byCoupler = new Map();
  for (const p of pressureItems) {
    const w = interval(p.body.from, p.body.to);
    const mid = (w.from + w.to) / 2;
    const active = timeline.filter((t) => t.at <= mid).at(-1) ?? timeline[0] ?? null;
    if (!active) continue;
    if (!byCoupler.has(active.coupler)) {
      byCoupler.set(active.coupler, { mapping: active, uids: new Set(), reads: [] });
    }
    const g = byCoupler.get(active.coupler);
    g.uids.add(p.uid);
    g.reads.push({ uid: p.uid, gauge: p.body.gauge, node: p.body.node, window: [p.body.from, p.body.to], boot: p.boot });
  }
  for (const [coupler, g] of byCoupler) {
    if (latest && coupler !== latest.coupler) {
      items.push({
        type: 'mapping-superseded',
        usedCoupler: coupler,
        latestCoupler: latest.coupler,
        latestMapping: { at: latest.at, a: latest.a, b: latest.b },
        evidence: [...g.uids],
        reads: g.reads,
        action: `换回软接后当前接法已是 ${latest.coupler}（${latest.a}→${latest.b}@${latest.at}）；` +
          `${coupler} 代次下 ${g.uids.size} 条压力读数只证明当时边界，新一班复验须重新取压、重新做挂载见证与回水归属。`,
      });
    }
  }

  // 窗口跨越接法切换的读数不能作为任一接件的稳定覆盖
  const seen = new Set();
  for (const p of pressureItems) {
    const w = interval(p.body.from, p.body.to);
    const laterSwitch = timeline.some((t) => t.at > w.from + 1e-9 && t.at <= w.to + 1e-9);
    if (laterSwitch && !seen.has(p.uid)) {
      seen.add(p.uid);
      items.push({
        type: 'epoch-crossing-read',
        uid: p.uid,
        label: `${p.body.gauge}@${p.body.node} 窗 [${p.body.from},${p.body.to}) 跨越接法切换`,
        action: '读数窗口跨越实际接法切换，不能作为任一接件的稳定覆盖；换回软接后须在单一闭合管路内重新读回。',
      });
    }
  }
  return items;
}

function summarizeFindings(tiers) {
  const counts = {};
  for (const t of tiers) counts[t.verdict] = (counts[t.verdict] ?? 0) + 1;
  return { total: tiers.length, counts };
}

/** 从分析结果中提取签收所需的设备/工件/证据时间范围清单；默认只用支撑证据，可显式指定 id 集。 */
export function buildSignoffEvidenceManifest(finding, evidence, idList = null) {
  const ids = new Set(idList ?? finding.supportingEvidenceIds ?? finding.evidenceIds ?? []);
  const selected = [...ids].map((uid) => evidence.find((e) => e.uid === uid)).filter(Boolean);
  const devices = new Map();
  const timeRanges = [];
  for (const e of selected) {
    if (!devices.has(e.device)) devices.set(e.device, { device: e.device, kinds: new Set(), boots: new Set(), gauges: new Set() });
    const d = devices.get(e.device);
    d.kinds.add(e.kind);
    if (typeof e.boot === 'number') d.boots.add(e.boot);
    if (e.body?.gauge) d.gauges.add(e.body.gauge);
    if (e.body?.from != null && e.body?.to != null) {
      timeRanges.push({ uid: e.uid, kind: e.kind, device: e.device, boot: e.boot,
        field: { from: e.body.from, to: e.body.to }, at: e.at });
    } else if (e.body?.actualAt != null) {
      timeRanges.push({ uid: e.uid, kind: e.kind, device: e.device, boot: e.boot,
        field: { at: e.body.actualAt }, at: e.at });
    } else if (e.body?.at != null) {
      timeRanges.push({ uid: e.uid, kind: e.kind, device: e.device, boot: e.boot,
        field: { at: e.body.at }, at: e.at });
    }
  }
  return {
    evidence: selected.map((e) => ({ uid: e.uid, device: e.device, kind: e.kind, boot: e.boot, index: e.index, body: e.body })),
    devices: [...devices.values()].map((d) => ({ ...d, kinds: [...d.kinds], boots: [...d.boots], gauges: [...d.gauges] })),
    timeRanges,
  };
}

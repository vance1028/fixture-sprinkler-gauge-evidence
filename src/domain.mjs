// 水回路复验领域规则：半开区间、时钟误差、表计校准、压差合成、
// 回水延迟归属、回路闭合判定与合用参考表排程。
// 全部为纯函数，便于用另一套时钟误差/装配输入重新核查。

export const EPS = 1e-9;

export function num(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function round6(x) {
  return Math.round((x + Number.EPSILON) * 1e6) / 1e6;
}

// ---------- 区间（segment = half-open [from, to)） ----------

export function interval(from, to) {
  const f = num(from);
  const t = num(to);
  if (!(t > f)) throw new Error(`区间必须满足 to > from：[${f}, ${t})`);
  return { from: f, to: t };
}

export function lengthOf(i) {
  return i.to - i.from;
}

/** 半开区间相交：端点相接不算重叠。 */
export function overlaps(a, b) {
  return Math.max(a.from, b.from) < Math.min(a.to, b.to) - EPS;
}

export function intersect(a, b) {
  const from = Math.max(a.from, b.from);
  const to = Math.min(a.to, b.to);
  return to > from + EPS ? { from, to } : null;
}

export function expand(i, margin) {
  const m = Math.max(0, num(margin));
  return { from: i.from - m, to: i.to + m };
}

export function shiftInterval(i, offset) {
  const o = num(offset);
  return { from: i.from + o, to: i.to + o };
}

/** 把设备时钟区间映射到参考时钟的“可能范围”（含时钟误差界）。 */
export function alignPossible(i, clockMargin, offset = 0) {
  return expand(shiftInterval(i, offset), clockMargin);
}

/** 所有时钟偏移下都必然覆盖的核心段；过窄时为 null。 */
export function alignCore(i, clockMargin, offset = 0) {
  const m = Math.max(0, num(clockMargin));
  const s = shiftInterval(i, offset);
  if (lengthOf(s) <= 2 * m + EPS) return null;
  return { from: s.from + m, to: s.to - m };
}

/** 合并相交或首尾相接（半开）的区间，返回有序合并段。 */
export function mergeIntervals(list) {
  const sorted = list
    .filter(Boolean)
    .map((i) => ({ from: num(i.from), to: num(i.to) }))
    .filter((i) => i.to > i.from)
    .sort((a, b) => a.from - b.from || a.to - b.to);
  const merged = [];
  for (const i of sorted) {
    const last = merged[merged.length - 1];
    if (!last || i.from > last.to + EPS) merged.push({ ...i });
    else last.to = Math.max(last.to, i.to);
  }
  return merged;
}

export function totalLength(list) {
  return mergeIntervals(list).reduce((sum, i) => sum + lengthOf(i), 0);
}

/** 在合并后的连续段中找长度 >= required 的一段（单一代次内不得拼接跨代次段）。 */
export function continuousSegment(list, required) {
  const need = num(required);
  const merged = mergeIntervals(list);
  const hit = merged.find((i) => lengthOf(i) + EPS >= need);
  return hit ? { segment: hit, length: lengthOf(hit), merged } : { segment: null, length: 0, merged };
}

export function spanOf(list) {
  const items = list.filter(Boolean);
  if (!items.length) return null;
  return {
    from: Math.min(...items.map((i) => num(i.from))),
    to: Math.max(...items.map((i) => num(i.to))),
  };
}

export function formatRange(range, digits = 2) {
  if (!Array.isArray(range) || range.length !== 2) return String(range);
  const f = (x) => {
    const n = Number(x);
    return Number.isInteger(n) ? String(n) : n.toFixed(digits).replace(/0+$/, '').replace(/\.$/, '');
  };
  return `[${f(range[0])}, ${f(range[1])}]`;
}

// ---------- 压力与表计校准 ----------

export function calibrationFor(parameters, gauge, override) {
  if (override && override[gauge]) return override[gauge];
  const table = parameters?.calibration?.boundsByGauge ?? {};
  const bounds = table[gauge];
  if (!bounds) return [0, 0];
  return [num(bounds[0]), num(bounds[1])];
}

/** 读数带 [lo,hi] 叠加表计校准界 [cLo,cHi] 后的真实可能带。 */
export function calibratedBand(band, calibration) {
  const [cLo, cHi] = calibration;
  return [round6(num(band.lo ?? band[0]) + cLo), round6(num(band.hi ?? band[1]) + cHi)];
}

/**
 * 同一测点/同一段稳定覆盖内多条读数的包络。
 * nominal：仪表自报读带的跨度；possible：含校准的真实压力可能范围。
 */
export function pressureEnvelope(reads, parameters, calibrationOverride) {
  if (!reads.length) return null;
  let nomLo = Infinity;
  let nomHi = -Infinity;
  let posLo = Infinity;
  let posHi = -Infinity;
  const byGauge = new Map();
  for (const r of reads) {
    const cal = calibrationFor(parameters, r.gauge, calibrationOverride);
    const rawLo = num(r.lo);
    const rawHi = num(r.hi);
    nomLo = Math.min(nomLo, rawLo);
    nomHi = Math.max(nomHi, rawHi);
    posLo = Math.min(posLo, rawLo + cal[0]);
    posHi = Math.max(posHi, rawHi + cal[1]);
    if (!byGauge.has(r.gauge)) byGauge.set(r.gauge, cal);
  }
  return {
    nominal: [round6(nomLo), round6(nomHi)],
    possible: [round6(posLo), round6(posHi)],
    gauges: [...byGauge.keys()],
  };
}

/**
 * 两端口（上游 a、下游 b）同时读数合成接件两端压差的可能带：
 * Δ = Pa − Pb，区间算术取最坏组合。
 */
export function differentialBand(aCalibrated, bCalibrated) {
  return [round6(aCalibrated[0] - bCalibrated[1]), round6(aCalibrated[1] - bCalibrated[0])];
}

export function bandWithin(inner, outer) {
  return inner[0] >= outer[0] - EPS && inner[1] <= outer[1] + EPS;
}

export function bandsOverlap(a, b) {
  return Math.max(a[0], b[0]) <= Math.min(a[1], b[1]) + EPS;
}

/** 窄区间判定：证据可能带完全落在要求带内，且宽度明显小于要求带。 */
export function narrowIntervalVerdict(possible, required, { narrowRatio = 0.75 } = {}) {
  if (!possible || !required) return { meets: false, reason: 'no-pressure-band' };
  const inside = bandWithin(possible, required);
  const width = possible[1] - possible[0];
  const requiredWidth = required[1] - required[0];
  return {
    meets: inside,
    inside,
    width: round6(width),
    requiredWidth: round6(requiredWidth),
    narrower: width <= requiredWidth * narrowRatio + EPS,
    gap: inside ? 0 : round6(Math.max(required[0] - possible[0], possible[1] - required[1], 0)),
  };
}

// ---------- 管路接法时间线与闭合判定 ----------

/** 由 port 来件构造接法切换时间线（按 actualAt 排序）。 */
export function routingTimeline(portItems) {
  return portItems
    .map((item) => ({
      uid: item.uid,
      device: item.device,
      boot: item.boot,
      index: item.index,
      at: num(item.body.actualAt ?? item.at),
      junction: item.body.junction,
      a: item.body.a,
      b: item.body.b,
      coupler: item.body.coupler,
      channelA: item.body.channelA ?? item.body.channels?.a ?? null,
      channelB: item.body.channelB ?? item.body.channels?.b ?? null,
    }))
    .sort((x, y) => x.at - y.at || x.index - y.index);
}

/**
 * 取时刻 t 生效的接法映射（actualAt <= t 的最后一条）。
 * 时钟有误差界时，边界附近可能存在两条候选映射，调用方用 candidates。
 */
export function activeMappingAt(timeline, t, clockMargin = 0) {
  const m = Math.max(0, num(clockMargin));
  const at = num(t);
  const definite = timeline.filter((e) => e.at <= at - m + EPS);
  const boundary = timeline.filter((e) => e.at > at - m + EPS && e.at <= at + m + EPS);
  const current = definite[definite.length - 1] ?? timeline[0] ?? null;
  return { current, boundaryCandidates: boundary };
}

/** 挂载见证时间线（mount 来件，inPlace 是本地实际见证）。 */
export function mountWitnesses(mountItems) {
  return mountItems
    .map((item) => ({
      uid: item.uid,
      device: item.device,
      boot: item.boot,
      gauge: item.body.gauge,
      branch: item.body.branch,
      inPlace: Boolean(item.body.inPlace),
      at: num(item.body.at ?? item.at),
    }))
    .sort((a, b) => a.at - b.at);
}

/** 某表计在某支路的最近一次在位见证（可指定不晚于 t）。 */
export function latestMount(mounts, { gauge, branch, notAfter = Infinity }) {
  const hits = mounts.filter((m) => m.gauge === gauge && m.branch === branch && m.inPlace && m.at <= notAfter + EPS);
  return hits[hits.length - 1] ?? null;
}

/**
 * 判定一条压力读数与接件登记端点/接法是否闭合。
 * 返回 {bound, mapping, mismatch}。
 */
export function bindPressureToFitting(pressureItem, fitting, timeline, clockMargin) {
  const node = pressureItem.body.node;
  const window = interval(pressureItem.body.from, pressureItem.body.to);
  const endpoints = new Set([...(fitting.endpoints ?? []), fitting.a, fitting.b].filter(Boolean));
  const nodeMatches = endpoints.has(node);
  // 读数窗口中点所在的接法代次
  const mid = (window.from + window.to) / 2;
  const { current, boundaryCandidates } = activeMappingAt(timeline, mid, clockMargin);
  const mappingMatches = current && (current.coupler === fitting.coupler ||
    (endpoints.has(current.a) && endpoints.has(current.b) &&
      (current.a === fitting.a || current.b === fitting.b || endpoints.has(current.a))));
  // 更严格：当前映射的两个端点必须覆盖登记端点
  const mappingCovers = current &&
    [fitting.a, fitting.b].every((ep) => ep == null || ep === current.a || ep === current.b);
  const mismatch = nodeMatches && current && fitting.coupler && current.coupler !== fitting.coupler;
  return {
    nodeMatches,
    mapping: current,
    boundaryCandidates,
    mappingMatches: Boolean(mappingMatches && mappingCovers),
    routingMismatch: Boolean(mismatch),
    window,
  };
}

// ---------- 回水归属（共用回水箱 + 延迟界） ----------

/**
 * 把回水量段按支路延迟界反推到支路侧可能发生段：
 * 水箱在 [f.from, f.to) 收到水，延迟 d∈[dLo,dHi]，
 * 则支路侧对应事件在 [f.from - dHi, f.to - dLo)。
 * 再叠加两台设备时钟误差界。
 */
export function inferBranchSource(flow, guardDelay, clockMargin) {
  const [dLo, dHi] = guardDelay ?? [0, 0];
  const raw = interval(num(flow.body.from) - num(dHi), num(flow.body.to) - num(dLo));
  return {
    source: raw,
    sourcePossible: alignPossible(raw, clockMargin),
    delay: [num(dLo), num(dHi)],
  };
}

/**
 * 回水归属判定：流量段反推的支路源段与候选压力稳定段（已对齐到同一参考钟）
 * 是否有非空重叠。返回归属状态与匹配证据。
 */
export function attributeReturnFlow(flowItem, candidateSegments, parameters, clockMarginOverride) {
  const branch = flowItem.body.branch;
  const margin = clockMarginOverride ?? parameters?.intervalRule?.initialClockMargin ?? 0;
  const guard = parameters?.calibration?.guardDelayByBranch?.[branch] ?? [0, 0];
  const inferred = inferBranchSource(flowItem, guard, margin);
  const matches = [];
  const coreMatches = [];
  for (const seg of candidateSegments) {
    const segAligned = seg.aligned ?? alignPossible(seg.window, margin, seg.clockOffset ?? 0);
    if (overlaps(inferred.sourcePossible, segAligned)) {
      const core = intersect(inferred.source, seg.window);
      matches.push({
        pressureUid: seg.uid,
        memberUids: seg.memberUids ?? [seg.uid],
        generation: seg.generation ?? seg.boot ?? null,
        overlap: core ? { from: round6(core.from), to: round6(core.to), length: round6(lengthOf(core)) } : null,
        sourceWindow: inferred.source,
      });
    }
    // 不加时钟余量的保守（设备钟原生）重叠：用于指出最直接归属段
    const core = intersect(inferred.source, seg.window);
    if (core) {
      coreMatches.push({
        pressureUid: seg.uid,
        memberUids: seg.memberUids ?? [seg.uid],
        generation: seg.generation ?? seg.boot ?? null,
        overlap: { from: round6(core.from), to: round6(core.to), length: round6(lengthOf(core)) },
      });
    }
  }
  let status = 'unattributed';
  if (branch === 'independent') status = 'independent';
  else if (coreMatches.length === 1 && matches.length <= 2) status = 'attributed';
  else if (matches.length >= 2) status = 'ambiguous';
  else if (matches.length === 1) status = 'attributed';
  return {
    flowUid: flowItem.uid,
    branch,
    reportedRange: [num(flowItem.body.min), num(flowItem.body.max)],
    flowWindow: interval(flowItem.body.from, flowItem.body.to),
    ...inferred,
    status,
    matches,
    coreMatches,
  };
}

// ---------- 合用参考表（可移装双口表 P3）排程 ----------

/**
 * 构造两种分配方案的时间账。
 * available：参考表本班可用窗；mount：移装耗时；span*：各档最短稳定覆盖。
 * 所有占用均为半开区间；同一表的占用不得重叠（时间不能两次承诺）。
 */
export function buildScheduleOptions(parameters) {
  const s = parameters.shared ?? {};
  const [avLo, avHi] = s.available ?? [0, Infinity];
  const mount = num(s.mount, 0);
  const newSpan = num(s.newSpan, 0);
  const oldSpan = num(s.oldSpan, 0);
  const options = [];

  // 方案 A：先新后旧（推荐）
  const newMountA = interval(avLo, avLo + mount);
  const newMeasureA = interval(avLo + mount, avLo + mount + newSpan);
  const newOccupancyA = interval(avLo, newMeasureA.to);
  const oldMountAStart = newMeasureA.to;
  const oldMountA = interval(oldMountAStart, oldMountAStart + mount);
  const oldMeasureA = interval(oldMountA.to, oldMountA.to + oldSpan);
  options.push({
    id: 'new-first',
    label: '双口表先给新支路',
    selected: true,
    assignments: [
      { branch: 'new', tier: 'new-narrow', gauge: 'P3', mount: newMountA, measure: newMeasureA, occupancy: newOccupancyA,
        fitsAvailable: newMeasureA.to <= avHi + EPS },
      { branch: 'old', tier: 'old-wide', gauge: 'P3', mount: oldMountA, measure: oldMeasureA,
        occupancy: interval(oldMountA.from, oldMeasureA.to),
        fitsAvailable: oldMeasureA.to <= avHi + EPS },
    ],
    feasible: newMeasureA.to <= avHi + EPS,
    oldWideFits: oldMeasureA.to <= avHi + EPS,
    totalP3Demand: mount + newSpan + mount + oldSpan,
    availableLength: avHi - avLo,
  });

  // 方案 B：先旧后新
  const oldMountB = interval(avLo, avLo + mount);
  const oldMeasureB = interval(avLo + mount, avLo + mount + oldSpan);
  const oldOccupancyB = interval(avLo, oldMeasureB.to);
  const newMountBStart = oldMeasureB.to;
  const newMountB = interval(newMountBStart, newMountBStart + mount);
  const newMeasureB = interval(newMountB.to, newMountB.to + newSpan);
  options.push({
    id: 'old-first',
    label: '双口表先保留给旧支路',
    selected: false,
    assignments: [
      { branch: 'old', tier: 'old-wide', gauge: 'P3', mount: oldMountB, measure: oldMeasureB, occupancy: oldOccupancyB,
        fitsAvailable: oldMeasureB.to <= avHi + EPS },
      { branch: 'new', tier: 'new-narrow', gauge: 'P3', mount: newMountB, measure: newMeasureB,
        occupancy: interval(newMountB.from, newMeasureB.to),
        fitsAvailable: newMeasureB.to <= avHi + EPS },
    ],
    feasible: oldMeasureB.to <= avHi + EPS,
    newFitsAfterOld: newMeasureB.to <= avHi + EPS,
    totalP3Demand: mount + oldSpan + mount + newSpan,
    availableLength: avHi - avLo,
  });

  // 同时承诺两路（无排序）必然冲突
  const simultaneous = [
    { branch: 'new', gauge: 'P3', occupancy: interval(avLo, avLo + mount + newSpan) },
    { branch: 'old', gauge: 'P3', occupancy: interval(avLo, avLo + mount + oldSpan) },
  ];
  const conflicts = findGaugeConflicts(simultaneous);
  return {
    available: [avLo, avHi], mount, newSpan, oldSpan,
    availableLength: avHi - avLo,
    totalP3Demand: mount * 2 + newSpan + oldSpan,
    options, simultaneousConflicts: conflicts,
  };
}

/** 检查同一表计的占用窗口是否被两次承诺。 */
export function findGaugeConflicts(assignments) {
  const byGauge = new Map();
  for (const a of assignments) {
    const key = a.gauge ?? 'P3';
    if (!byGauge.has(key)) byGauge.set(key, []);
    byGauge.get(key).push(a);
  }
  const conflicts = [];
  for (const [gauge, list] of byGauge) {
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const x = list[i];
        const y = list[j];
        if (overlaps(x.occupancy ?? x.window, y.occupancy ?? y.window)) {
          conflicts.push({
            gauge,
            a: { branch: x.branch, tier: x.tier, window: x.occupancy ?? x.window },
            b: { branch: y.branch, tier: y.tier, window: y.occupancy ?? y.window },
            overlap: intersect(x.occupancy ?? x.window, y.occupancy ?? y.window),
          });
        }
      }
    }
  }
  return conflicts;
}

/**
 * 排程决策：新件有本班窄区间+最短稳定覆盖的硬要求且时限更早；
 * 旧件低档已保住，较宽段可顺延。返回可写入记录的决策与理由。
 */
export function decideGaugeAllocation(parameters, { newFallbackRange } = {}) {
  const schedule = buildScheduleOptions(parameters);
  const [avLo, avHi] = schedule.available;
  const newThreshold = parameters.orders?.new?.threshold ?? null;
  const fallback = newFallbackRange ?? parameters.partial?.newStandalone ?? null;
  const fallbackVerdict = fallback && newThreshold ? narrowIntervalVerdict(fallback, newThreshold) : null;

  const newFirst = schedule.options.find((o) => o.id === 'new-first');
  const oldFirst = schedule.options.find((o) => o.id === 'old-first');

  const reasons = [
    `合用双口表 P3 本班可用窗 ${formatRange([avLo, avHi])}（长 ${schedule.availableLength}），` +
      `一次移装 ${schedule.mount}，新件最短稳定覆盖 ${schedule.newSpan}、旧件较宽段 ${schedule.oldSpan}，` +
      `两路完整需求合计 ${schedule.totalP3Demand} > ${schedule.availableLength}，不能同时承诺。`,
    `若 P3 先给旧支路（old-first），旧较宽段可在窗内完成，但新支路排到 ${oldFirst.assignments[1].measure.to} 才结束，` +
      `超出可用窗末 ${avHi}，且新件时限 ${parameters.orders?.new?.timeout ?? '?'} 早于旧件 ${parameters.orders?.old?.timeout ?? '?'}。`,
    fallbackVerdict
      ? `新件在无 P3 时只能提交粗独立证据，其可能区间 ${formatRange(fallback)} 对要求带 ${formatRange(newThreshold)} 的判定：` +
        `${fallbackVerdict.meets ? '覆盖' : `不覆盖（缺口 ${fallbackVerdict.gap}）`}，无法当场完成窄区间要求。`
      : '新件无 P3 时仅有粗独立证据。',
    `若 P3 先给新支路（new-first），新件单代次稳定段可达 ${schedule.newSpan} 并由 P3 校准（±0.2）给出窄区间；` +
      `旧件已领取的低档 ${formatRange(parameters.qualified?.old)} 原样保留，较宽段 ${formatRange(parameters.orders?.old?.additional)} ` +
      `所需的移装+${schedule.oldSpan} 稳定覆盖在新件之后超出本班窗口，登记为顺延承诺，不与新件争抢表时。`,
    `同一表计时间不两次承诺：实际计划只采用 new-first 的不重叠占用；simultaneous 方案检出 ${schedule.simultaneousConflicts.length} 处冲突。`,
  ];

  return {
    decision: 'new-first',
    recommendedOptionId: 'new-first',
    schedule,
    fallbackVerdict,
    reasons,
    promises: [
      {
        id: 'PROMISE-NEW-THIS-SHIFT',
        branch: 'new',
        tier: 'new-narrow',
        fulfillable: true,
        window: newFirst.assignments[0].occupancy,
        requirement: { range: newThreshold, stableSpan: schedule.newSpan, timeout: parameters.orders?.new?.timeout },
      },
      {
        id: 'PROMISE-OLD-WIDE-DEFERRED',
        branch: 'old',
        tier: 'old-wide',
        fulfillableThisShift: false,
        deferredTo: 'next-shift',
        needed: { mount: schedule.mount, stableSpan: schedule.oldSpan, range: parameters.orders?.old?.additional, timeout: parameters.orders?.old?.timeout },
        preserved: ['old-low'],
      },
      {
        id: 'PROMISE-BYPASS-INDEPENDENT',
        branch: 'independent',
        tier: 'bypass-flow',
        fulfillable: true,
        usesGauge: false,
        note: '独立旁路证据来自独立流量端，不参与 P3 竞争，不被本次排程冻结。',
      },
    ],
  };
}

// ---------- 原始资料复核（另一套时钟误差 + 装配输入） ----------

/**
 * 用覆盖参数重新计算同一回路原始资料的区间，不触碰已签收快照。
 * overrides: { clockMargin, clockOffsets:{device:offset}, assembly:{...}, calibration:{gauge:[lo,hi]} }
 */
export function recheckParameters(parameters, overrides = {}) {
  return {
    ...parameters,
    intervalRule: {
      ...(parameters.intervalRule ?? {}),
      initialClockMargin: overrides.clockMargin ?? parameters.intervalRule?.initialClockMargin ?? 0,
    },
    calibration: overrides.calibration
      ? { ...(parameters.calibration ?? {}), boundsByGauge: { ...(parameters.calibration?.boundsByGauge ?? {}), ...overrides.calibration } }
      : parameters.calibration,
    assembly: overrides.assembly ?? null,
    clockOffsets: overrides.clockOffsets ?? {},
    recheck: { at: new Date().toISOString(), basedOn: 'raw-ledger', overrides },
  };
}

export function stableStringify(object) {
  const sort = (value) => {
    if (Array.isArray(value)) return value.map(sort);
    if (value && typeof value === 'object') {
      return Object.keys(value).sort().reduce((acc, key) => {
        acc[key] = sort(value[key]);
        return acc;
      }, {});
    }
    return value;
  };
  return JSON.stringify(sort(object));
}

/** 轻量确定性摘要（无第三方依赖），对嵌套参数与键序敏感。 */
export function digestObject(object) {
  const json = stableStringify(object);
  let h1 = 0xdeadbeef ^ json.length;
  let h2 = 0x41c6ce57 ^ json.length;
  for (let i = 0; i < json.length; i++) {
    const ch = json.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 15973351);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h2 = Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  const hex = (n) => (n >>> 0).toString(16).padStart(8, '0');
  return `${hex(h1)}${hex(h2)}`;
}

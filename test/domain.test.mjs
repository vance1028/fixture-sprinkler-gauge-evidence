import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import {
  interval, overlaps, intersect, mergeIntervals, continuousSegment, expand,
  calibratedBand, pressureEnvelope, differentialBand, narrowIntervalVerdict,
  routingTimeline, bindPressureToFitting, attributeReturnFlow,
  buildScheduleOptions, decideGaugeAllocation, findGaugeConflicts,
  recheckParameters, digestObject, formatRange,
} from '../src/domain.mjs';

const fixture = JSON.parse(await readFile(new URL('../fixtures/session.json', import.meta.url), 'utf8'));
const P = fixture.parameters;

test('半开区间：端点相接不算重叠，相邻段可合并且时长正确', () => {
  assert.equal(overlaps(interval(0, 5), interval(5, 9)), false);
  assert.equal(intersect(interval(0, 5), interval(5, 9)), null);
  assert.ok(overlaps(interval(0, 5.01), interval(5, 9)));
  const merged = mergeIntervals([interval(39, 45), interval(32, 39)]);
  assert.deepEqual(merged, [{ from: 32, to: 45 }]);
  const cov = continuousSegment([interval(25, 28), interval(28, 32)], 13);
  assert.equal(cov.segment, null); // 合计 7，不足 13
  const cov2 = continuousSegment([interval(32, 39), interval(39, 45)], 13);
  assert.equal(cov2.length, 13);
  assert.deepEqual(cov2.segment, { from: 32, to: 45 });
  assert.equal(expand(interval(32, 45), 2).from, 30);
});

test('表计校准把自报带扩成真实可能带，P3 远窄于 M1', () => {
  assert.deepEqual(calibratedBand({ lo: 20, hi: 27 }, [-1, 1]), [19, 28]);
  assert.deepEqual(calibratedBand({ lo: 33.0, hi: 33.3 }, [-0.2, 0.2]), [32.8, 33.5]);
  const env = pressureEnvelope([
    { gauge: 'P3', lo: 33.0, hi: 33.3 },
    { gauge: 'P3', lo: 32.8, hi: 33.1 },
  ], P);
  assert.deepEqual(env.nominal, [32.8, 33.3]);
  assert.deepEqual(env.possible, [32.6, 33.5]);
  const verdict = narrowIntervalVerdict(env.possible, [32, 34]);
  assert.equal(verdict.meets, true);
  assert.equal(verdict.narrower, true);
  const coarse = narrowIntervalVerdict([30, 31], [32, 34]);
  assert.equal(coarse.meets, false);
  assert.equal(coarse.gap, 2);
});

test('压差区间算术取最坏组合', () => {
  // 上游校准带 [32.8,33.5]，下游 [32.6,33.3]
  assert.deepEqual(differentialBand([32.8, 33.5], [32.6, 33.3]), [-0.5, 0.9]);
});

test('错接法代次的同名节点读数必须被判为 routing-mismatch', () => {
  const timeline = routingTimeline([
    { uid: 'p1', device: 'fittings', boot: 4, index: 1, at: 3, body: { actualAt: 3, junction: 'J1', a: 's1', b: 'out1', coupler: 'v2' } },
    { uid: 'p2', device: 'fittings', boot: 4, index: 2, at: 12, body: { actualAt: 12, junction: 'J1', a: 's1', b: 'return', coupler: 'v3' } },
  ]);
  const oldFitting = { coupler: 'v2', a: 's1', b: 'out1', endpoints: ['s1', 'out1'] };
  const newFitting = { coupler: 'v3', a: 's1', b: 'return', endpoints: ['s1', 'return'] };
  // [21,24] 的 out1 读数处于 v3 代次：对旧件是错代次
  const out1Read = { uid: 'r-out1', device: 'legacy', boot: 2, index: 2, body: { node: 'out1', from: 21, to: 24 } };
  const bindOld = bindPressureToFitting(out1Read, oldFitting, timeline, 2);
  assert.equal(bindOld.nodeMatches, true);
  assert.equal(bindOld.routingMismatch, true);
  assert.equal(bindOld.mapping.coupler, 'v3');
  // 同一读数对新件端点不匹配（out1 不在新件端点）
  const bindNew = bindPressureToFitting(out1Read, newFitting, timeline, 2);
  assert.equal(bindNew.nodeMatches, false);
  // 早期 [3,6] s1 读数属于 v2，绑定旧件成功
  const s1Early = { uid: 'r-s1e', body: { node: 's1', from: 3, to: 6 } };
  const bindEarly = bindPressureToFitting(s1Early, oldFitting, timeline, 2);
  assert.equal(bindEarly.routingMismatch, false);
  assert.equal(bindEarly.mappingMatches, true);
});

test('回水延迟归属：new 流量段反推源段与 boot4 稳定段核心重叠', () => {
  const flow = { uid: 'f-new', body: { branch: 'new', min: 5.2, max: 5.8, from: 38, to: 44 } };
  const segments = [{
    uid: 'segment:P3|b4:32-45', generation: 4,
    window: interval(32, 45), aligned: expand(interval(32, 45), 2),
  }];
  const attr = attributeReturnFlow(flow, segments, P, 2);
  assert.deepEqual(attr.source, { from: 32, to: 42 });
  assert.equal(attr.status, 'attributed');
  assert.equal(attr.coreMatches[0].overlap.length, 10);
  // 独立旁路不需要延迟归属机制
  const independent = attributeReturnFlow(
    { uid: 'f-b', body: { branch: 'independent', min: 4, max: 4, from: 20, to: 25 } },
    [], P, 2,
  );
  assert.equal(independent.status, 'independent');
});

test('排程账：两路需求超过可用窗，同时承诺检出冲突，new-first 可行而 old-first 挤掉新件', () => {
  const sched = buildScheduleOptions(P);
  assert.equal(sched.availableLength, 24);
  assert.equal(sched.totalP3Demand, 36);
  assert.equal(sched.simultaneousConflicts.length, 1);
  const conflicts = findGaugeConflicts([
    { gauge: 'P3', branch: 'new', occupancy: interval(21, 38) },
    { gauge: 'P3', branch: 'old', occupancy: interval(25, 40) },
  ]);
  assert.equal(conflicts.length, 1);
  const newFirst = sched.options.find((o) => o.id === 'new-first');
  assert.equal(newFirst.assignments[0].measure.to, 38); // 21+4+13
  assert.equal(newFirst.feasible, true);
  assert.equal(newFirst.oldWideFits, false); // 旧段排到 38+4+15=57 > 45
  const oldFirst = sched.options.find((o) => o.id === 'old-first');
  assert.equal(oldFirst.assignments[1].measure.to, 57);
  assert.equal(oldFirst.newFitsAfterOld, false);
  const decision = decideGaugeAllocation(P);
  assert.equal(decision.decision, 'new-first');
  assert.ok(decision.reasons.join('\n').includes('[30, 31]'));
  const promiseIds = decision.promises.map((p) => p.id);
  assert.ok(promiseIds.includes('PROMISE-NEW-THIS-SHIFT'));
  assert.ok(promiseIds.includes('PROMISE-OLD-WIDE-DEFERRED'));
  assert.ok(promiseIds.includes('PROMISE-BYPASS-INDEPENDENT'));
});

test('另一套时钟/装配参数只生成复核视图，不改写原参数与摘要', () => {
  const originalDigest = digestObject(P);
  const rechecked = recheckParameters(P, { clockMargin: 3, clockOffsets: { dual: 1 }, assembly: { mountAt: 22 } });
  assert.equal(rechecked.intervalRule.initialClockMargin, 3);
  assert.equal(rechecked.clockOffsets.dual, 1);
  assert.deepEqual(rechecked.assembly, { mountAt: 22 });
  assert.equal(P.intervalRule.initialClockMargin, 2); // 原对象未被修改
  assert.equal(digestObject(P), originalDigest);
  assert.notEqual(digestObject(rechecked), originalDigest);
  assert.equal(formatRange([32.6, 33.5]), '[32.6, 33.5]');
});

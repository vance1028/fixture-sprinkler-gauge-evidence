# 复验规则、参数映射与记录契约

本文说明工作台如何把 `fixtures/session.json` 的现场参数与设备来件变成可签收的覆盖结论。
所有规则都有 `test/domain.test.mjs` 与 `test/workbench.test.mjs` 固化；修改规则时先改测试。

## 1. 现场模型与参数映射

合并检修领件单 `MO-SHIFT-A` 聚合三条线：

| 行 | 订单 | 接件/软接 | 支路 | 端点（压力取压点） | 档位 |
| --- | --- | --- | --- | --- | --- |
| 旧件 | `o67` | `F-OLD-V2` / coupler `v2` | `old` | `s1`（供水）— `out1`（支路出口） | `old-low [20,28]`（已领取）、`old-wide [28,32]`（待签） |
| 新件 | `o72` | `F-NEW-V3` / coupler `v3` | `new` | `s1`（供水）— `return`（共用回水箱节点） | `new-narrow [32,34]` + 单代次稳定覆盖 `newSpan=13` |
| 旁路 | `oB9` | `F-BYPASS-B9` / `b9` | `independent` | 独立回路 | 稳态流量连续性（不占表） |

`session.json.parameters` 的使用位置：

- `shared.available=[21,45]`：合用双口表 P3 本班可用场景钟窗（半开）。
- `shared.mount=4`：一次移装/装配耗时。
- `shared.oldSpan=15` / `shared.newSpan=13`：旧较宽段 / 新窄档要求的**单代次**最短连续稳定覆盖长度。
- `qualified.old=[20,28]` 与 `partial.oldQualified`：旧低档已领取档位，与 `handover` 的 `claim{o67,range:[20,28],phase:received}` 互相印证。
- `orders.old.additional=[28,32]`、`orders.old.timeout=52`：旧较宽段延伸带与订单时限。
- `orders.new.threshold=[32,34]`、`orders.new.timeout=51`：新件验收压力带与时限（更早）。
- `partial.newStandalone=[30,31]`：P3 被旧支路占用时新件只能得到的粗独立证据可能带；它不落入 `[32,34]`（缺口 2），构成“先给新支路”的量化理由。
- `partial.claimAt=40`：本班部分领取记录的场景钟检查点（演练中部分签于场景钟 30，早于 40）。
- `intervalRule.segment="half-open"`、`initialClockMargin=2`：区间语义与设备钟/参考钟误差界；复核可换 `clockMargin`（如 3）与 `clockOffsets`。
- `calibration.boundsByGauge`：M1 `[-1,+1]`（旧表本地分度，粗）、P3 `[-0.2,+0.2]`（可移装双口表，精）。
- `calibration.guardDelayByBranch`：`old=[1,4]`、`new=[2,6]` 为回水经共用箱的延迟界。
- `switch.beforeAt=21` 与 `witness="independent local mount"`：软接换位在场景钟 21 前稳定，挂载以独立本地 mount 事件为证。
- `routing.old/new` 与延迟界同值，作为支路路由/时延账的一致性参数；通道号（`channelA/channelB`、`channel`）仅作读数附属信息，**不能单独证明归属**。

## 2. 证据身份与代次

- 设备外层报文信封为 `{device, at, boot, index, kind, body}`；`at` 是控制端场景钟到达时刻，
  `body` 内的 `from/to/actualAt/at` 是设备本地钟字段，二者不混同。
- 台账 uid = `evt:<device>:b<boot>:i<index>:<kind>`。设备重启（控制端 `restart`）后
  `boot+1`、`index` 归零、缓存与 receipts 清空；`read` 对旧 boot 返回 `gap:true` 且事件为空。
  工作台把每次 boot 变化记入 `generationGaps`，并以新代次 `after:0` 全量重同步。
- **同一条历史读回口径不能跨代次解释**：稳定覆盖只在同一 `gauge|boot` 组内合并窗口，
  不把 boot3 与 boot4 的窗拼成一条更长覆盖。演练中 boot3 段 `[25,32)` 长 7（只能部分签收），
  boot4 段 `[32,45)` 长 13（满足全额）。
- 推送与 `read` 历史可能重复到达，台账按 uid 去重；业务命令以请求 `id` 配对，
  `drop-reply` 后用**同一 id** 重连重试，台架按 id 回送已存 `received`（`controller commands`
  中该请求只出现一次）。

## 3. 区间与压力核算

全部区间按半开 `[from,to)`：端点相接不重叠（`[a,b)` 与 `[b,c)` 不相交），但相邻窗可合并为连续覆盖。

1. **时钟对齐**：设备钟区间 `I` 相对参考钟的可能范围为 `expand(shift(I, offset), margin)`；
   同设备同代次内的窗口沿用其自身连续性，margin 只在跨时钟域对齐（压力设备 vs 流量设备 vs 接法事件）时保守展开。
2. **校准**：读数带 `[lo,hi]` 叠加表计界 `[cLo,cHi]` 得真实可能带
   `[lo+cLo, hi+cHi]`；同段多条读数取包络
   `[min(lo+cLo), max(hi+cHi)]`，同时保留仪表自报跨度 `[min lo, max hi]`。
   - 新件 boot4 两条 P3 读数 `[33.0,33.3]@[32,39)`、`[32.8,33.1]@[39,45)`
     → 自报 `[32.8,33.3]`，校准后可能带 **`[32.6,33.5]`**，完全包含于要求带 `[32,34]`，宽度 0.9 < 2×0.75。
   - 旧件 M1 早期 `s1 [20,27]@[3,6)` → 校准 `[19,28]`：上沿恰好到低档上限 28，
     下沿受 ±1 分度影响到 19，说明这是粗分度低档证据，不能外推到 `[28,32]`。
3. **两端压差**：仅当两个端点读数处于同一接法代次、同一闭合管路、同一表计代次窗口时，
   才用区间算术 `Δ ∈ [Pa_lo−Pb_hi, Pa_hi−Pb_lo]` 合成；否则只分别列可能带。
4. **接法绑定与隔离**：`port` 时间线给出每个时刻生效的 `{junction,a,b,coupler}`；
   一条压力读数按其窗口中点（并带 margin 的边界候选）确定生效映射，再与接件登记的
   `coupler/端点` 比对。共享供水节点 `s1` 同时是两条支路的端点，因此**同名节点读数会按接法代次区分归属**：
   - M1 `out1 [8,10]@[21,24]` 产生于 v3（s1→return）生效期，旧支路 v2 侧已被隔开/处于死段，
     它与早期 `s1 [20,27]@[3,6]` 不是同一闭合回路，禁止相减；该读数被隔离进 `possibleRanges`。
   - 新件分析时，早期 M1 `s1@[3,6]`（v2 代次）同样被隔离，不进入新件签收清单。
   隔离是“带标签地排除”，不是删除：记录中保留其 uid、可能带与原因。
5. **回水归属**：流量段 `[f.from,f.to)`（水箱端）按支路延迟界 `[dLo,dHi]` 反推支路源段
   `[f.from−dHi, f.to−dLo)`，再与候选单代次压力稳定段做（含时钟余量的）重叠判定；
   同时计算不加余量的原生核心重叠。
   - 新流量 `new [5.2,5.8]@[38,44)`，延迟 `[2,6]` → 源段 `[32,42)`，
     与 boot4 稳定段 `[32,45)` 原生重叠 10 → 归属 new 回路（压力与流量来自独立端）。
   - 旧流量 `old [3,7]@[4,9)`，延迟 `[1,4]` → 源段 `[0,8)`，与 M1/v2 段 `[3,6)` 重叠 3，支撑旧低档。
   - 保守对齐下若与多个代次候选重叠，判 `ambiguous` 并保留全部候选；`branch="independent"`
     的稳态流量（`min=max=4@[20,25)`）是可独立使用的段，不需要 P3。
6. **歧义输出**：每个档位结论都带 `possibleRanges`（候选压力带/隔离读数）、
   `independentSegments`（可独立成立的流量/归属段）与 `boundaries`（自然语言边界）。
   判定枚举：`satisfied` / `pressure-interval-only`（带够、覆盖不够，可部分签收）/
   `partial` / `missing` / `claim-only` / `satisfied-flow`；签收闸门：`all` 要求 `satisfied`，
   `partial` 接受 `satisfied|pressure-interval-only|partial`。

## 4. 合用参考表排程

P3 是唯一可移装双口表，其占用以半开窗口表示，同一 gauge 的任意两个占用重叠即冲突
（`findGaugeConflicts`）。`decideGaugeAllocation` 生成并比较两个排序方案：

- **new-first（采纳）**：P3 `[21,25)` 移装（mount=4），计划测量 `[25,38)`（span=13）；
  演练中实际因拔插+重启，单代次完整覆盖落在 boot4 `[32,45)`，实际见证占用 `[21,45]`。
  新件当场满足；之后若再排旧件需 `[45,49)` 移装 + `[49,64)` 稳定 15，超出可用窗 45 与旧时限 52。
- **old-first（反例）**：旧件 `[21,25)` 移装 + `[25,40)` 稳定 15 可核旧缺口；
  新件最早 `[40,44)` 移装、测量到 `[57,44+13=57]`，超出窗末 45 与新时限 51；
  无 P3 时新件只有粗证据 `[30,31]`，对 `[32,34]` 缺口 2。
- **同时承诺**：两路无排序占用在 `[21,45]` 内重叠，检出 1 处冲突；总需求 36 > 窗长 24。

决策写入 `state.decisions` 与计划 `state.plans`，并生成三条承诺：
`PROMISE-NEW-THIS-SHIFT`（本班兑现并签收）、`PROMISE-OLD-WIDE-DEFERRED`（顺延下一班，
保留旧低档）、`PROMISE-BYPASS-INDEPENDENT`（不占表、不冻结）。

## 5. 签收与复核的不可变边界

- 签收文档 `signoffs/<id>.json` 以 `flag:'wx'` 写入：同 id 已存在即失败，
  任何复核/重跑都不改写。文档保存：领件单/行订单、工件（编号/ coupler/支路）、
  审核人、场景钟、**参数完整快照与 `parameterDigest`**、当次实际设备及其 boot 代次/kinds/表计、
  证据条目（含 body）、每条证据的设备时间范围与外层 `at`、覆盖区间/稳定性/归属/闭合/边界、
  签收终端投递回执。
- `rechecks/<id>.json` 由 `recheck` 用覆盖参数（`clockMargin`、`clockOffsets`、`assembly`、
  可选 `calibration`）对**同一原始台账**重算，记录 `originalParameterDigest` 与所依据签收；
  演练中 new 用 margin 3 + `{dual:1}` 偏移 + 装配输入仍得 `[32.6,33.5]`/13 覆盖；
  old-wide 换装配假设后仍不能闭合（维持 partial）。
- 旧低档 `SIGN-OLD-LOW-O67-PRESERVED` 是本班开始前已领到的 claim 的归档，
  固定 id、`preserved:true`、照原参数（margin 2、M1 ±1）保存。

## 6. 扰动恢复与换接复核

演练在本机真实端口上重现四类途中事件（均可由控制端操作或客户端断连触发）：

| 事件 | 控制操作 | 工作台行为 |
| --- | --- | --- |
| 拔插 | `isolate dual` → `resume dual` | 链路 close 检测、指数/固定退避重连、`reconnect()` 丢弃陈旧 socket 后重新 hello/read；同 boot 缓存续读 |
| 仪表重启 | `restart dual` | boot 3→4、gap 检测、代次边界入审计；旧证据保留在台账但不跨代拼接；新代次重新采集 |
| 丢回应 | `drop-reply handover` 后发 sign | 首请求连接被拆且无应答；`sendDeviceCommand` 捕获 retriable 错误→恢复链路→**同 id** 重试，台架回送已存 receipt |
| 控制端短时掉线 | 销毁 ControllerLink socket | 下次 `call` 自动重连；`commands` 台账（场景钟/boot/请求）完整可查 |

恢复后 `reconcile` 输出：各链路同步结果、`generationGaps`、最新 `port` 实际管路、
命令台账、三条承诺的状态（`signed` / `deferred-next-shift` / `fulfillable`）。

换回软接（演练末注入 v2 `s1→out1@46`，通道 CH1/CH2 与新接法时同号）后，
`board.swapRecheck` 给出三类待办（去重）：

1. `channel-reuse`：CH1 曾属 `v3:s1@21` 现属 `v2:s1@46`；CH2 曾属 `v3:return@21` 现属 `v2:out1@46`
   ——必须用新的 port/mount 见证重绑；
2. `mapping-superseded`：v3 代次的 5 条压力读数（含 M1 out1 错代次读数与 P3 四条）
   只证明当时边界，新一班须重新取压/挂载/归属；
3. `epoch-crossing-read`（若有窗口跨越切换）：不能作为任一接件稳定覆盖。

已签收记录作为历史边界继续有效，清单只规定下一步复核，不追溯作废。

## 7. 外部驱动方式

评测或现场脚本可以不起 `npm run shift`，而是自行驱动：

```bash
node tools/fixture.mjs > ports.json &   # 首行是 addresses JSON
node bin/wb.mjs collect --dir work --ports-file ports.json --until 26 --json
node bin/wb.mjs register-shift --dir work --json
node bin/wb.mjs propose --dir work --tier new-narrow --ports-file ports.json
# 由驱动方按叙事经控制端 inject 新读回（或由 tools/shift.mjs 的 scenario 函数复用时间线）
node bin/wb.mjs collect --dir work --ports-file ports.json --until 46
node bin/wb.mjs sign --dir work --tier new-narrow --scope all --ports-file ports.json
node bin/wb.mjs board --dir work --json
```

也可以在 Node 中直接 `import { runShift, Workbench, analyzeOrder, ... } from './src/index.mjs'`
以库方式嵌入；`runShift({ dir, fixture, reset, disruptions })` 返回 summary、board、
signoffs、rechecks 与 reconciliation。

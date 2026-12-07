# 水回路复验本班记录：合并检修领件单（培训室低压水台架·本班）

- 领件单：`MO-SHIFT-A`（合并检修领件单）
- 运行编号：`shift-2026-12-07T02-16-26`
- 生成时间：2026-12-07T02:16:28.652Z
- 台架性质：消防器材培训室闭式低压水台架，仅用于水回路观测演练；本机合成设备，无第三方依赖。
- 现场钟终点：46

## 1. 结论速览（覆盖边界）

| 接件/支路 | 档位 | 要求带/最短覆盖 | 分析判定 | 签收 | 证据区间（校准后可能带） |
| --- | --- | --- | --- | --- | --- |
| F-OLD-V2<br>old/v2 | 旧件低档复验（已领取）<br>`old-low` | [20, 28] | 部分证据 | preserved-signed<br>全额·SIGN-OLD-LOW-O67-PRESERVED | [19, 28] |
| F-OLD-V2<br>old/v2 | 旧件较宽段（等回水归属+P3 核缺口）<br>`old-wide` | [28, 32] / 稳定≥15 | 部分证据 | deferred<br>— | [19, 28] |
| F-NEW-V3<br>new/v3 | 新件窄压力区间 + 最短稳定覆盖<br>`new-narrow` | [32, 34] / 稳定≥13 | 满足（可全额签收） | signed-full<br>部分·SIGN-NEW-NARROW-PARTIAL-01<br>全额·SIGN-NEW-NARROW-ALL-02 | [32.6, 33.5] |
| F-BYPASS-B9<br>independent/b9 | 独立旁路稳态流量（不占双口表）<br>`bypass-flow` | 流量连续性 | 满足（可全额签收） | signed-full<br>全额·SIGN-BYPASS-FLOW-ALL-01 | — |

**本班排程决策：双口表 P3 先给新支路（new-first）。** 原因与账见第 3 节。旧支路既有的低档复验照原参数保留；旧较宽段 [28,32] 因表时与回水归属不足，登记顺延，不用另一接件数据顶替；独立旁路已验件不参与表计竞争、未被冻结。

## 2. 各档位证据与覆盖边界
### 旧件低档复验（已领取）（old-low）— F-OLD-V2 @ old/v2

- 要求：压力带 [20, 28]
- 判定：**部分证据**；证据条目 4；稳定覆盖达标：不适用
- 校准后压力可能区间：`[19, 28]`（表计校准与读数包络，保守含误差）
- 回水归属：old=已归属
- 签收记录：`SIGN-OLD-LOW-O67-PRESERVED`（all，signed）
- 覆盖边界说明：
  - 签收终端 handover 于场景钟 20 留有 o67 的 claim/received 记录，档位 [20, 28]。
  - 回水量 evt:shop:b5:i1:outflow（流量 [3, 7]，窗 [4, 9)）经延迟界 [1, 4] 反推源段 [0, 8)，与单代次压力段 segment:M1|b2:3-6 原生重叠 3（归属 old 回路；压力与流量来自独立端）。
  - 隔离读数 evt:legacy:b2:i2:pressure：M1@out1 窗 [21,24) 时生效接法为 v3（本接件登记 v2）；不跨接法相减、不顶替本档。
  - 隔离读数 evt:dual:b3:i3:pressure：P3@s1 窗 [25,28) 时生效接法为 v3（本接件登记 v2）；不跨接法相减、不顶替本档。
  - 隔离读数 evt:dual:b4:i1:pressure：P3@s1 窗 [32,39) 时生效接法为 v3（本接件登记 v2）；不跨接法相减、不顶替本档。
  - 当前最佳代次 M1/boot2：压力可能带 [19, 28]；最长连续覆盖 3（要求 无）；结论：partial。

### 旧件较宽段（等回水归属+P3 核缺口）（old-wide）— F-OLD-V2 @ old/v2

- 要求：压力带 [28, 32]；单代次最短稳定覆盖 15（半开区间）
- 判定：**部分证据**；证据条目 4；稳定覆盖达标：否
- 校准后压力可能区间：`[19, 28]`（表计校准与读数包络，保守含误差）
- 回水归属：old=已归属
- 覆盖边界说明：
  - 回水量 evt:shop:b5:i1:outflow（流量 [3, 7]，窗 [4, 9)）经延迟界 [1, 4] 反推源段 [0, 8)，与单代次压力段 segment:M1|b2:3-6 原生重叠 3（归属 old 回路；压力与流量来自独立端）。
  - 隔离读数 evt:legacy:b2:i2:pressure：M1@out1 窗 [21,24) 时生效接法为 v3（本接件登记 v2）；不跨接法相减、不顶替本档。
  - 隔离读数 evt:dual:b3:i3:pressure：P3@s1 窗 [25,28) 时生效接法为 v3（本接件登记 v2）；不跨接法相减、不顶替本档。
  - 隔离读数 evt:dual:b4:i1:pressure：P3@s1 窗 [32,39) 时生效接法为 v3（本接件登记 v2）；不跨接法相减、不顶替本档。
  - 当前最佳代次 M1/boot2：压力可能带 [19, 28]；最长连续覆盖 3（要求 15）；结论：partial。

### 新件窄压力区间 + 最短稳定覆盖（new-narrow）— F-NEW-V3 @ new/v3

- 要求：压力带 [32, 34]；单代次最短稳定覆盖 13（半开区间）
- 判定：**满足（可全额签收）**；证据条目 7；稳定覆盖达标：是
- 校准后压力可能区间：`[32.6, 33.5]`（表计校准与读数包络，保守含误差）
- 回水归属：new=已归属
- 签收记录：`SIGN-NEW-NARROW-PARTIAL-01`（partial，signed）、`SIGN-NEW-NARROW-ALL-02`（all，signed）
- 覆盖边界说明：
  - 回水量 evt:shop:b5:i3:outflow（流量 [5.2, 5.8]，窗 [38, 44)）经延迟界 [2, 6] 反推源段 [32, 42)，与单代次压力段 segment:P3|b4:32-45 原生重叠 10（归属 new 回路；压力与流量来自独立端）。
  - 隔离读数 evt:legacy:b2:i1:pressure：M1@s1 窗 [3,6) 时生效接法为 v2（本接件登记 v3）；不跨接法相减、不顶替本档。
  - 采用 P3（boot 4，单代次）2 条实际回读；仪表自报跨度 [32.8, 33.3]，叠加校准后压力可能区间 [32.6, 33.5]，要求带 [32, 34]，判定 完全包含。
  - 连续稳定覆盖 [32, 45) 长 13（≥ 最短 13，半开区间）。
  - 移装/在位由独立本地 mount 见证（P3→new@21）。
  - 时间解释使用初始时钟误差界 ±2；不同设备时钟域按可能范围对齐，不把请求时刻当作实际切换时刻。

### 独立旁路稳态流量（不占双口表）（bypass-flow）— F-BYPASS-B9 @ independent/b9

- 要求：独立流量连续
- 判定：**满足（可全额签收）**；证据条目 1；稳定覆盖达标：不适用
- 回水归属：independent=独立回路
- 签收记录：`SIGN-BYPASS-FLOW-ALL-01`（all，signed）
- 覆盖边界说明：
  - 独立支路 independent 的流量端给出 min=max=4 的稳态段 [20, 25)，不经过合用双口表。

## 3. 合用双口表 P3 的时间承诺（不得两次承诺）
决策：**new-first**（方案 new-first）

- 合用双口表 P3 本班可用窗 [21, 45]（长 24），一次移装 4，新件最短稳定覆盖 13、旧件较宽段 15，两路完整需求合计 36 > 24，不能同时承诺。
- 若 P3 先给旧支路（old-first），旧较宽段可在窗内完成，但新支路排到 57 才结束，超出可用窗末 45，且新件时限 51 早于旧件 52。
- 新件在无 P3 时只能提交粗独立证据，其可能区间 [30, 31] 对要求带 [32, 34] 的判定：不覆盖（缺口 2），无法当场完成窄区间要求。
- 若 P3 先给新支路（new-first），新件单代次稳定段可达 13 并由 P3 校准（±0.2）给出窄区间；旧件已领取的低档 [20, 28] 原样保留，较宽段 [28, 32] 所需的移装+15 稳定覆盖在新件之后超出本班窗口，登记为顺延承诺，不与新件争抢表时。
- 同一表计时间不两次承诺：实际计划只采用 new-first 的不重叠占用；simultaneous 方案检出 1 处冲突。

| 承诺 | 支路/档位 | 本班是否可兑现 | 窗口/条件 |
| --- | --- | --- | --- |
| PROMISE-NEW-THIS-SHIFT | new/new-narrow | 是 | [21, 38) |
| PROMISE-OLD-WIDE-DEFERRED | old/old-wide | 否（顺延下一班） | 需移装 4 + 稳定 15，带 [28, 32]，时限 52 |
| PROMISE-BYPASS-INDEPENDENT | independent/bypass-flow | 是 | 独立旁路证据来自独立流量端，不参与 P3 竞争，不被本次排程冻结。 |

当前占表：
- P3 → new/new-narrow：计划占用窗 [21, 38)（计划 PLAN-MO-SHIFT-A-new-first）；实际见证占用 [21, 45]（boot 4，挂载@21，稳定段 [32, 45)）
冲突检出：1 处（同时承诺两路时的重叠会被拒绝）。

## 4. 签收保存的实际设备、工件与证据时间范围
### 签收 `SIGN-NEW-NARROW-PARTIAL-01`（partial，审核人：审核员·林）

- 领件单：`MO-SHIFT-A`；工件：F-NEW-V3（new/v3，WP-NEW-072）
- 参数摘要：`b6e3223eb84fe801`（签收时参数快照已随记录保存，复核不改写）
- 实际接过的设备与代次：
  - dual：kind=[pressure,mount]，boot 代次=[3]，表计=[P3]
  - fittings：kind=[port]，boot 代次=[4]，表计=[—]
- 证据时间范围（设备钟字段 → 外层场景 at）：
  - `evt:dual:b3:i3:pressure` pressure@dual/b3：设备时间 [25, 28)；外层到达 at=28
  - `evt:fittings:b4:i3:port` port@fittings/b4：设备时间 at=21；外层到达 at=21
  - `evt:dual:b3:i4:pressure` pressure@dual/b3：设备时间 [28, 32)；外层到达 at=30
  - `evt:dual:b3:i2:mount` mount@dual/b3：设备时间 at=21；外层到达 at=21
- 记录的覆盖边界：
  - 隔离读数 evt:legacy:b2:i1:pressure：M1@s1 窗 [3,6) 时生效接法为 v2（本接件登记 v3）；不跨接法相减、不顶替本档。
  - 当前最佳代次 P3/boot3：压力可能带 [32.7, 33.7]；最长连续覆盖 7（要求 13）；结论：pressure-interval-only。
  - 暂无可以归属到本支路的独立回水量段；压力结论缺少流量端独立佐证。
- 签收终端投递：成功（receipt boot=6，at=30）

### 签收 `SIGN-OLD-LOW-O67-PRESERVED`（all，审核人：旧班签收归档（林复核），归档/保留）

- 领件单：`MO-SHIFT-A`；工件：F-OLD-V2（old/v2，WP-OLD-067）
- 参数摘要：`b6e3223eb84fe801`（签收时参数快照已随记录保存，复核不改写）
- 实际接过的设备与代次：
  - handover：kind=[claim]，boot 代次=[6]，表计=[—]
  - legacy：kind=[pressure]，boot 代次=[2]，表计=[M1]
  - fittings：kind=[port]，boot 代次=[4]，表计=[—]
  - shop：kind=[outflow]，boot 代次=[5]，表计=[—]
- 证据时间范围（设备钟字段 → 外层场景 at）：
  - `evt:legacy:b2:i1:pressure` pressure@legacy/b2：设备时间 [3, 6)；外层到达 at=6
  - `evt:fittings:b4:i1:port` port@fittings/b4：设备时间 at=3；外层到达 at=3
  - `evt:shop:b5:i1:outflow` outflow@shop/b5：设备时间 [4, 9)；外层到达 at=9
- 记录的覆盖边界：
  - 低档档位带 [20,28] 由终端 claim 与旧表 M1 本地分度读数（s1 [20,27]，校准界 ±1）共同支撑。
  - M1 校准后真实可能带下界到 19、上界到 28：上沿恰好抵达档位上限，故为低档/粗分度证据；不得据此签较宽段 [28,32]。
  - 早期旧回水段经延迟界 [1,4] 可归属 [3,6] 的旧接法（v2，s1→out1）压力窗；[21,24] 的 out1 读数处于 v3 接法代次，不计入本档。
  - 本记录照原参数（initialClockMargin=2、M1 ±1）保存；复核请走 recheck，不修改本快照。
  - 签收终端 handover 于场景钟 20 留有 o67 的 claim/received 记录，档位 [20, 28]。
  - 回水量 evt:shop:b5:i1:outflow（流量 [3, 7]，窗 [4, 9)）经延迟界 [1, 4] 反推源段 [0, 8)，与单代次压力段 segment:M1|b2:3-6 原生重叠 3（归属 old 回路；压力与流量来自独立端）。
  - 隔离读数 evt:legacy:b2:i2:pressure：M1@out1 窗 [21,24) 时生效接法为 v3（本接件登记 v2）；不跨接法相减、不顶替本档。
  - 隔离读数 evt:dual:b3:i3:pressure：P3@s1 窗 [25,28) 时生效接法为 v3（本接件登记 v2）；不跨接法相减、不顶替本档。
  - 隔离读数 evt:dual:b4:i1:pressure：P3@s1 窗 [32,39) 时生效接法为 v3（本接件登记 v2）；不跨接法相减、不顶替本档。
  - 当前最佳代次 M1/boot2：压力可能带 [19, 28]；最长连续覆盖 3（要求 无）；结论：partial。
- 签收终端留存：handover claim event（evt:handover:b6:i1:claim）

### 签收 `SIGN-BYPASS-FLOW-ALL-01`（all，审核人：审核员·林）

- 领件单：`MO-SHIFT-A`；工件：F-BYPASS-B9（independent/b9，WP-BYPASS-09）
- 参数摘要：`b6e3223eb84fe801`（签收时参数快照已随记录保存，复核不改写）
- 实际接过的设备与代次：
  - shop：kind=[outflow]，boot 代次=[5]，表计=[—]
- 证据时间范围（设备钟字段 → 外层场景 at）：
  - `evt:shop:b5:i2:outflow` outflow@shop/b5：设备时间 [20, 25)；外层到达 at=26
- 记录的覆盖边界：
  - 独立支路 independent 的流量端给出 min=max=4 的稳态段 [20, 25)，不经过合用双口表。
- 签收终端投递：成功（receipt boot=6，at=46）

### 签收 `SIGN-NEW-NARROW-ALL-02`（all，审核人：审核员·林）

- 领件单：`MO-SHIFT-A`；工件：F-NEW-V3（new/v3，WP-NEW-072）
- 参数摘要：`b6e3223eb84fe801`（签收时参数快照已随记录保存，复核不改写）
- 实际接过的设备与代次：
  - dual：kind=[pressure,mount]，boot 代次=[3,4]，表计=[P3]
  - fittings：kind=[port]，boot 代次=[4]，表计=[—]
  - shop：kind=[outflow]，boot 代次=[5]，表计=[—]
- 证据时间范围（设备钟字段 → 外层场景 at）：
  - `evt:dual:b3:i3:pressure` pressure@dual/b3：设备时间 [25, 28)；外层到达 at=28
  - `evt:fittings:b4:i3:port` port@fittings/b4：设备时间 at=21；外层到达 at=21
  - `evt:dual:b3:i4:pressure` pressure@dual/b3：设备时间 [28, 32)；外层到达 at=30
  - `evt:dual:b4:i1:pressure` pressure@dual/b4：设备时间 [32, 39)；外层到达 at=35
  - `evt:dual:b4:i2:pressure` pressure@dual/b4：设备时间 [39, 45)；外层到达 at=42
  - `evt:dual:b3:i2:mount` mount@dual/b3：设备时间 at=21；外层到达 at=21
  - `evt:shop:b5:i3:outflow` outflow@shop/b5：设备时间 [38, 44)；外层到达 at=45
- 记录的覆盖边界：
  - 回水量 evt:shop:b5:i3:outflow（流量 [5.2, 5.8]，窗 [38, 44)）经延迟界 [2, 6] 反推源段 [32, 42)，与单代次压力段 segment:P3|b4:32-45 原生重叠 10（归属 new 回路；压力与流量来自独立端）。
  - 隔离读数 evt:legacy:b2:i1:pressure：M1@s1 窗 [3,6) 时生效接法为 v2（本接件登记 v3）；不跨接法相减、不顶替本档。
  - 采用 P3（boot 4，单代次）2 条实际回读；仪表自报跨度 [32.8, 33.3]，叠加校准后压力可能区间 [32.6, 33.5]，要求带 [32, 34]，判定 完全包含。
  - 连续稳定覆盖 [32, 45) 长 13（≥ 最短 13，半开区间）。
  - 移装/在位由独立本地 mount 见证（P3→new@21）。
  - 时间解释使用初始时钟误差界 ±2；不同设备时钟域按可能范围对齐，不把请求时刻当作实际切换时刻。
- 签收终端投递：成功（丢回应后同 id 重试取回 receipt；receipt boot=6，at=46）

## 5. 另一套时钟误差/装配输入的复核（原签收参数保留）
### 复核 `RC-fbb41048-d`（MO-SHIFT-A / new-narrow）

- 覆盖输入：clockMargin=3，clockOffsets={"dual":1}，assembly={"gauge":"P3","mountedBranch":"new","mountAt":21,"mountDuration":4,"rebootAt":32,"note":"重启不移装，装配输入按本地 mount 见证"}
- 原参数摘要：`b6e3223eb84fe801`；基于签收：`SIGN-NEW-NARROW-ALL-02`（`b6e3223eb84fe801`）
- new-narrow（new）：重算判定 **满足（可全额签收）**；重算区间 [32.6, 33.5]；稳定覆盖 [32, 45)（13）。
- 结论仅为复核旁证，已签收记录照原参数保留。

### 复核 `RC-7e604155-0`（MO-SHIFT-A / old-wide）

- 覆盖输入：clockMargin=3，clockOffsets={}，assembly={"assumeM1MovedToOut1At":21,"note":"检验若按另一装配假设，旧两端读数能否闭合——仍不能跨接法相减"}
- 原参数摘要：`b6e3223eb84fe801`；基于签收：无
- old-wide（old）：重算判定 **部分证据**；重算区间 [19, 28]；稳定覆盖 [3, 6)（3）。
- 结论仅为复核旁证，已签收记录照原参数保留。

## 6. 途中扰动与恢复核对
- 场景钟 29 对 dual/P3 执行 isolate（拔插）：链路关闭=true；台账保留 boot3 已收读数。
- resume 后重连 dual 并重新 hello/read：同 boot=3，缓存续读，未发生代次切换。
- 场景钟 32 仪表重启 dual/P3：boot→4，index 重新起算；旧 boot3 读回口径不跨代解释，恢复后按新代次重新采集。
- 控制端连接短时断开后自动重连；commands 台账保留 4 条已收请求（含收到时代次）。
- 对签收终端 handover 预置 drop-reply：全额签收请求的首个回应丢失且连接被拆；工作台用同一请求 id 重连重试，台架按 id 回送已存 receipt。

代次缺口（gap）记录：
- dual：boot 3 → 4，gap=true（旧代次历史不跨代解释）

恢复后最新实际管路：v2（s1→out1，actualAt=46）
恢复后测试承诺核对：
- PROMISE-NEW-THIS-SHIFT（new/new-narrow）：**已签收兑现** — 本业务已取得签收记录，承诺已兑现并归档
- PROMISE-OLD-WIDE-DEFERRED（old/old-wide）：**顺延下一班** — 本班窗口/证据不足，顺延下一班
- PROMISE-BYPASS-INDEPENDENT（independent/bypass-flow）：**已签收兑现** — 本业务已取得签收记录，承诺已兑现并归档

设备命令台账（controller commands，含收到时代次）：
| 设备 | boot | 场景 at | op | 请求 id |
| --- | --- | --- | --- | --- |
| handover | 6 | 0 | verify-request | VR-MO-SHIFT-A-new-narrow-mxcn2vsc |
| fittings | 4 | 21 | route-request | cmd-route-new-01 |
| dual | 3 | 21 | mount-request | cmd-mount-p3-new-01 |
| handover | 6 | 30 | sign | sign-SIGN-NEW-NARROW-PARTIAL-01 |
| handover | 6 | 46 | sign | sign-SIGN-BYPASS-FLOW-ALL-01 |
| handover | 6 | 46 | sign | sign-SIGN-NEW-NARROW-ALL-02 |

## 7. 换回软接后的复核清单
- **[channel-reuse]** 软接换位后通道号可能完全相同；必须用新的 port/mount 本地见证重新绑定接口，不得按通道号沿用旧归属。
  - 通道 CH1 的历史归属：v3:s1@21；v2:s1@46
- **[channel-reuse]** 软接换位后通道号可能完全相同；必须用新的 port/mount 本地见证重新绑定接口，不得按通道号沿用旧归属。
  - 通道 CH2 的历史归属：v3:return@21；v2:out1@46
- **[mapping-superseded]** 换回软接后当前接法已是 v2（s1→out1@46）；v3 代次下 5 条压力读数只证明当时边界，新一班复验须重新取压、重新做挂载见证与回水归属。
  - 原接法 v3 → 现接法 v2（s1→out1@46）；相关读数：`evt:legacy:b2:i2:pressure`、`evt:dual:b3:i3:pressure`、`evt:dual:b3:i4:pressure`、`evt:dual:b4:i1:pressure`、`evt:dual:b4:i2:pressure`

## 8. 方法与歧义处理规则

- 时间区间一律半开 `[from, to)`；请求时刻、实际接法切换（port.actualAt）、压力稳定窗（pressure.from/to）、独立流量证据（outflow.from/to）分别留存，不合并为同一时刻。
- 设备钟与参考钟的偏差按 `initialClockMargin`（本班 2；复核可换另一套，如 3）做可能范围对齐；同一设备同代次内的连续窗直接合并，跨 boot 代次不拼接。
- 压力真值带 = 自报 [lo,hi] 叠加表计校准界（M1 ±1、P3 ±0.2）；接件两端压差只用同一接法代次、同一闭合管路内的两端读数合成。
- 某支路被隔开时，供水总压不等于接件两端差：处于另一接法代次的读数被排除出覆盖计算，只列为可能范围。
- 共用回水箱的回水按 `guardDelayByBranch`（old [1,4]、new [2,6]）反推源段并与压力稳定窗重叠归属；多候选重叠判为歧义；`branch=independent` 的流量段是可独立使用的段。
- 只要局部读数、时钟或同一回路闭合仍有歧义，记录给出可能范围与可用独立段；绝不拿另一接件的数据填成正常。
- 单只可移装双口表 P3 的占用窗口互不重叠；合并不了的需求登记为顺延承诺。

---
本记录由 `src/workbench.mjs` + `tools/shift.mjs` 对本机合成台架实端口采集生成；所有结论可由 `npm test` 与 `node tools/shift.mjs` 复现。

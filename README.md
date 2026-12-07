# 试验水回路的实际压差与分段维保签收

消防器材培训室闭式低压水台架的**复验工作台**（Node.js 22.14.0，零第三方依赖）。
它在 [合成终端通讯](docs/terminals.md) 定义的本机协议之上，登记新的合成接件与测量安排，
实际接入模拟压力（`legacy`/M1 与 `dual`/P3）、阀位与接法（`fittings`/UDP）、
回水量（`shop`）和签收终端（`handover`），完成区间核算、回水归属、合用双口表排程、
部分/全额签收、换接复核与扰动恢复，并产出能讲清覆盖边界的记录。

台架仅用于水回路观测演练；所有设备都是本机合成进程（[tools/fixture.mjs](tools/fixture.mjs)）。

## 快速开始

```bash
npm test            # 既有协议测试 + 领域规则测试 + 端到端演练测试（12 项）
npm run shift       # 一键复现本班完整叙事，生成 records/shift/report.md 与 summary.json
npm run fixture     # 单独启动台架，首行打印各设备/控制端端口 JSON（Ctrl+C 停止）
npm run wb -- board --dir records/shift   # 查看合并领件单总览
```

`npm run shift` 会在进程内启动真实台架端口，按时间线释放 `fixtures/session.json` 的原始来件，
经控制端 `inject` 送入现场读回，复现拔插（isolate/resume）、仪表重启（restart，boot 3→4）、
丢回应（drop-reply，同 id 重试）与控制端短时掉线，然后完成：

1. 登记合并检修领件单 `MO-SHIFT-A`（旧件 o67/v2、新件 o72/v3、独立旁路 oB9）；
2. 审核人向签收终端提出新复验 `VR-...`；
3. 排程决策 **P3 双口表先给新支路（new-first）**，P3 占用窗口互不重叠；
4. 新件在重启后的单代次 boot4 内取得 `[32,45)` 连续 13 单位稳定覆盖，
   P3（校准 ±0.2）压力可能区间 `[32.6, 33.5]` 完全落入要求带 `[32,34]`；
5. 先签 boot3 部分证据（稳定覆盖 7 < 13），恢复后再签全额；旧低档 `[20,28]` 原样归档保留，
   旧较宽段 `[28,32]` 登记顺延；独立旁路凭 `independent` 稳态流量独立签收，不被表计竞争冻结；
6. 用另一套时钟误差（margin 3、设备偏移）与装配输入重算同一回路（`rechecks/`），签收快照不改写；
7. 写出中文覆盖记录 `records/shift/report.md`、机器摘要 `summary.json` 与不可覆盖的签收 JSON。

## 命令行

所有命令支持 `--dir <台账目录>`（默认 `records/shift`）与 `--json`；需要连台架的命令用
`--ports-file <端口JSON>`、`--ports-json '<JSON>'` 或环境变量 `BENCH_PORTS` 传入
（`npm run fixture` 首行输出可直接保存为端口文件）。

| 命令 | 作用 |
| --- | --- |
| `shift` | 完整本班演练并落盘报告/摘要 |
| `init` | 初始化台账并载入 `fixtures/session.json` 参数 |
| `register-shift` | 登记标准合并单 `MO-SHIFT-A`（离线） |
| `register --spec-json/--spec-file` | 登记任意新接件与档位安排 |
| `collect [--until T]` | 连接台架、推进现场钟、同步全部设备历史与推送并入台账 |
| `send --device ID --op OP [--id ID] [--body JSON]` | 向设备发阀请求/移装请求等并配对回收据 |
| `commands` | 查询控制端记录的设备请求及收到时的设备代次 |
| `propose --tier ID` | 审核人提出新复验并送达 `handover` 终端 |
| `plan` | 计算 P3 分配方案、冲突与决策并持久化 |
| `analyze [--save]` | 对台账原始证据做区间/归属/闭合分析 |
| `sign --tier ID --scope all\|partial` | 签领全部或部分证据，生成不可覆盖签收记录并投递终端 |
| `recheck --tier ID [--clock-margin N] [--assembly JSON] [--clock-offsets JSON]` |  alternate 参数复核 |
| `board [--json]` | 合并单总览：档位证据、占表者、换回复核项、代次缺口 |
| `records` | 列出签收/复核/提议/计划 |
| `report [--out F]` | 由当前台账渲染 Markdown 覆盖记录 |
| `recover` | 扰动后重连、核对实际管路与仍可兑现承诺 |
| `repl` | 交互式终端 |

## 代码结构

```
src/domain.mjs      纯规则：半开区间、时钟余量、校准/压差、回水延迟归属、排程冲突、参数复核、摘要
src/protocol.mjs    设备/控制端协议客户端：id 配对、推送、boot 代次、gap、断线重连与同 id 重试
src/store.mjs       台账：state.json、append-only ledger.jsonl/audit.jsonl、wx 不可覆盖签收、复核
src/analyze.mjs     证据绑定、闭合判定、分代次稳定覆盖、歧义可能范围、换回复核清单、签收清单
src/workbench.mjs   编排：连接采集、登记、提议、排程、分析、签收、复核、总览、恢复核对
src/report.mjs      中文 Markdown 覆盖记录渲染
src/cli.mjs         命令行与 REPL
src/scenario.mjs    本班叙事脚本（被 tools/shift.mjs 与测试共用）
bin/wb.mjs          CLI 入口
tools/fixture.mjs   本机合成台架（契约与模拟器，随仓库提供）
test/               领域规则测试 + 端到端/CLI/真实端口测试
docs/terminals.md   设备通讯契约（报文格式与操作）
docs/verification.md 复验规则、参数映射与记录 schema
```

## 记录与边界

- `records/shift/ledger.jsonl`：每条原始来件一行，身份为 `device + boot + index + kind`；重启后 index 重算、boot 递增，跨代次不拼接。
- `records/shift/signoffs/SIGN-*.json`：签收快照，保存当次实际设备与代次、工件、证据条目与时间范围、参数摘要、覆盖区间与边界；以 `wx` 创建，重复 id 拒绝覆盖。
- `records/shift/rechecks/RC-*.json`：另一套时钟/装配输入的重算结果，只引用原始参数摘要，不改写签收。
- `records/shift/report.md`：面向审核与交接的完整叙事与覆盖边界。

规则细节、参数含义与歧义处理见 [docs/verification.md](docs/verification.md)。

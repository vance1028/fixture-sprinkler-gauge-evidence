# 合成终端通讯

台架只开放本机地址。JSON 行用 UTF-8 换行分隔，binary 以前置两字节大端长度分隔，udp 以一个 UDP 报文承载一条 UTF-8 JSON。最大载荷 16384 字节。TCP 数据块不代表消息边界。

设备端可用 hello，UDP 用 listen 注册接收推送；请求以 id 配对收件回应。received 只证明接到请求，真实观测单独推送。设备事件外层是 device、at、boot、index、kind、body，设备重启后 index 重新起算。read 可带 boot 和 after，结果给剩余 events、近期 receipts 和 gap。同一条历史读回口径不能跨代次解释。body 中各设备的真实时间应按下面的现场字段解释。

现场控制端用 JSON 行。advance 带 to 时钟发送已有观察；inject 指定 device、kind 和 body 可送入新的观察；isolate、resume、restart、drop-reply 可作用在单一设备。commands 查询设备已经收到的请求及收到时的设备代次。params 使用台架 fixtures/session.json 的 parameters，已有来件仅用于本地合成联调。

## 现场来件

port 报 junction、a、b、coupler、actualAt。pressure 报 node、gauge、boot、from、to、lo、hi，单位为合成刻度。outflow 报 branch、min、max、from、to。mount 报 gauge、branch、inPlace、at，inPlace 是本地实际见证。流量和压力来自独立端。保压时长和支路的回流延迟界见 parameters。

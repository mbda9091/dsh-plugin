# notify-web 跨标签页单通知与状态对齐撤回方案（v0.7）

> 完成：是。状态：D0–D4 均已实现、审查、约定范围验收通过并正式提交；N1 冷启动点击修复已由 Windows Edge 补验。隐藏仍可回答时保留通知，无需原生 hide 接入。
> 更新日期：2026-12-07（Asia/Shanghai）。完成日期：2026-12-07。归档：已归档（2026-12-17）。
> 实现 commit：D0 `bdf2e4d6d6bfd46d2e175a7ebe359d8562d48458`；D1 `08769fb435e22ea87409845482fa0703aeb5df19`；D2 `79ba54e08ecbd956f51794e9ec416ab5915625b6`；D3 `d6ab7322f81dc71547b950f3fbcf41b00dd3092b`；D4 `177d4d8011db274bedc9f6e457d4710f500f69c3`。
> 调研基线：`cdaebe1b54b66d5571df43b692355ed8d94a9881`；notify-web 2.3.1、DSH 0.2.2-rc.5。
> 验收基线：notify-web 2.3.2／DSH 0.2.2-rc.5；A1–A12 约定范围已通过，含 Windows 11／Edge 158.0.4370.45（64-bit）真实 OS 观察。最终包 SHA 与前包观察复用边界见第 8 节，不宣称所有平台或新包全场景 OS 重跑。

> 后续迭代（2026-12-07）：用户在日常实测发现“切其他应用、会话仍打开”时无完成通知，现已明确授权[前台可读完成确认新轮次](<notify-web-active-view-read-plan.md>)，把自动已读收窄为主视图＋可见＋有焦点。本文件保留 v0.7 当时 mainView-only 合同与完成事实，不作为恢复旧阅读策略的依据。

## 1. 最新结论

**复用原链路，只补共享请求身份、单点投递、精确撤回。** 不建设通用通知协调框架。

- 同一提问／审批跨页只提醒一次；**默认 legacy 与 timed 均必需覆盖**，不是可选旧版本兼容。
- 阅读完成会话，或问题实际回答／取消／结束、审批作出决定后，撤回对应通知。**只隐藏且仍可回答，按未回答保留通知。**
- 复用 Host 业务终态与原生 `mainView`，不监听面板 hide，不同步各页圆点。
- 消息保持现有平铺结构；已升协议 4 用于隔离不兼容旧页，未整体重写消息模型。
- 2026-12-07 补修后台完成通知。自动确认要求页面可见、有焦点且正展示对应会话。用户在日常 `macos-web` 的 Firefox 上回验了 2.3.2。当前 2.3.3 采用 `d84741a` 的实现。见[第 10 节](#10-macos-firefox-后台完成通知修正)和 [2.3.3 验收记录](notify-web-active-view-read-plan.md)。

## 2. 范围与简化原则

| 项目 | 本轮规则 |
|---|---|
| 完成／错误／上限 | v0.7 在对应会话进入主视图或主视图观察到对应完成时确认。后续修正加上可见性和焦点条件，并在返回前台时重新检查。见[第 10 节](#10-macos-firefox-后台完成通知修正) |
| 提问模式 | legacy 默认阻塞模式与 timed 模式均为必要范围；去重、撤回和恢复都须覆盖，不能为简化设计删掉 legacy |
| 问题 | 只隐藏／收起且仍可回答：保持待处理，保留通知；实际回答、取消或请求结束才撤回。默认 legacy 关卡若使请求取消，属于真实结束 |
| 审批 | 允许／拒绝后撤回，查看不等于决定 |
| 精确性 | 不跨会话、请求或未来回合误清；两次独立调用分别提醒，同一次调用内的题目不另拆通知 |
| 恢复 | 刷新、重连、接管、重放不得复活已确认通知；待答问题隐藏／重开不追加一条相同通知 |
| 不改项 | 完成 gate、文案／开关、点击选页规则、DSH 圆点、本体及日常 profile |

确认仅在同浏览器同源应用内同步，不新增 Host 阅读 RPC、session event 或跨设备已读产品。“保留”指插件不因面板隐藏主动关闭通知，不新增定时重弹或常驻守护，也不改变原通知点击消费与跳转。

**支持边界：Web Locks 正常可用。** 缺锁兼容按用户决定暂缓，不新增 Worker 仲裁／抢锁方案。所有页关闭后没有在线 SSE，恢复时补对账，不承诺后台实时撤回。

**只在三个边界守护：** 输入入口统一校验；实际 show 的异步边界处理撤回竞态；恢复入口用权威 sync 对账。内部使用已校验类型，不层层重复判断。不得为尚无需求的异常对象、历史版本或资源配额扩展通用框架。

## 3. 现状与依据

本节记录实施前调研基线，不表示下列旧缺口仍存在；最新实现与完成状态见第 1、5、8 节。

| 事实 | 结论／源码 |
|---|---|
| rc.5 提问工具省略 mode 时默认 legacy；显式 timed 才切换定义 | 已核对安装版工具配置与调用代码；这是标准现行路径，未据此断言日常预设实值 |
| Host 发运行、请求和业务终态；圆点由各页派生 | `dsh-api-session-controller/src/index.ts:237–239`；`dsh-client-ui-session/src/client/index.ts:486–542` |
| 问题卡片可仅在本页 hide；pending 也可能因遮挡而切换 | 无点／key 消失不是明确操作，不能据此撤回 |
| 完成、审批、带 callId 提问已有稳定 ID 和 leader 路径 | 复用[共享来源](<../../plugins/common/notify-host/src/index.ts#L176-L235>)和[提问投影](<../../plugins/notify-web/src/questions.ts>) |
| 无 callId 提问由每页随机命名后直接 show | 缺口位于[early observer](<../../plugins/notify-web/src/client/question-requests.ts#L27-L44>)与[Client 分支](<../../plugins/notify-web/src/client/index.ts#L554-L563>) |
| 已有持久通知串行队列、枚举和精确关闭 | 扩充[持久适配器](<../../plugins/notify-web/src/client/persistent-notifications.ts>)，不另造投递层 |

## 4. 最小落地设计（按里程碑实施）

以下为插件自有设计，不是 DSH 原生 API；已实现范围与验收状态分别以第 5／8 节为准。

### 4.1 模块边界

| 模块 | 开发动作 |
|---|---|
| [notify-host](<../../plugins/common/notify-host/src/index.ts>)／[questions.ts](<../../plugins/notify-web/src/questions.ts>) | 保留完成 gate、审批终态和问题投影，不重做业务状态机 |
| `src/legacy-questions.ts`（新增） | Host 为无 callId 的一次 waterfall 调用生成共享身份；提供候选、pending 快照与真正结束撤回 |
| [Host index](<../../plugins/notify-web/src/index.ts>)／[protocol](<../../plugins/notify-web/src/protocol.ts>) | 汇合 legacy 来源，定义新增字段及纯 ID 构造／解析；保持 SSE 主体结构 |
| [Client index](<../../plugins/notify-web/src/client/index.ts>)／[question-requests.ts](<../../plugins/notify-web/src/client/question-requests.ts>) | 复用选主、候选／receipt 和 seen；删除 legacy 直接 show，集中投递判断与恢复，不新增 coordinator 框架 |
| `src/client/notification-state.ts`（新增） | 只负责确认记录、本地消息和短临界区写入，不保存正文或投递证明 |
| `src/client/ui-observer.ts`（新增） | 仅观察公共主视图以确认完成通知，不接管问题卡或监听 hide |
| [持久适配器](<../../plugins/notify-web/src/client/persistent-notifications.ts>)／[Worker](<../../plugins/notify-web/src/worker.ts>) | 在现有队列内集中异步守护；保留 `{id,sessionId}` 和 Worker 点击选页，不引入新消息封套 |

仅新增上述三个包内模块；共享库继续构建内联，不新增运行时依赖。内部函数按真实职责拆分，不为每个状态再建服务。

### 4.2 身份与 Host／Client 协议

| 来源 | ID |
|---|---|
| 完成／错误／上限 | `${sessionId}:turn-end:${sourceSeq}` |
| 审批 | `${sessionId}:approval:${approvalId}` |
| 带 callId 提问 | `${sessionId}:question:${callId}` |
| 无 callId 提问 | `${sessionId}:question-request:${hostEpoch}:${requestId}` |

legacy 使用独立前缀，避免和真实 callId 混淆。通知插件内构造／解析集中在 protocol；共享来源保持既有完成／审批 ID 布局，不倒置包依赖。不按正文或 session 猜测同一次请求。

沿用现有 `ApprovalShowUpdate`、`TurnEndShowUpdate`、`QuestionShowUpdate` 及其 withdraw 类型，只增加 legacy 分支：

```ts
// D1 已定义；D2 接来源。无持久源事件，不伪造 seq 或 callId。
interface LegacyQuestionShowUpdate {
  type: 'show'; kind: 'question';
  id: string; sessionId: string; at: number; question: string;
  hostEpoch: string; requestId: string;
}
type LegacyQuestionWithdrawUpdate =
  Omit<LegacyQuestionShowUpdate, 'type' | 'question'> & { type: 'withdraw' };

// D0 已实证的原生请求插件元数据；D2 由生产入口写入。
interface NotifyWebRequestMeta {
  protocol: 4; hostEpoch: string; requestId: string;
}
interface LegacyRequestExtension { __notifyWeb?: NotifyWebRequestMeta }
```

Host 在 next 前附加身份并登记 pending；调用 next 后可发候选，不等答案。仅 Host waterfall 真正结束才撤回，保留原返回值／异常和原根会话、开关、approval-intent 过滤。

有 `wait.callId` 时只确认该 callId 候选，否则只确认 legacy 身份。其他未收讫工具候选可以保留但不显示；不通过顶层 schema 或 `wait.timed` 删除候选，覆盖 PTC、直接调用和 `timeout:-1`。前台等待超时／单页 abort 不是业务结束。

**传输只做增量扩充：**

- 保留认证 `GET /api/notify-web/events?protocol=4[&epoch=...&seq=...]`、options 和 worker 路由；旧协议返回 426，错误游标返回 400。
- sync 继续包含 `version/epoch/seq/reset/pending/replay`；update 继续包含 `version/seq/update`，不新增重放下界或逐项投递位置。
- pending 增加 live legacy 项；replay 仍是原更新数组，不包装为新结构。完成不补发首次连接前的历史通知。
- 外层 seq 是 SSE 游标，现有内层 seq 是持久源事件序号；内部变量明确命名 deliverySeq／sourceSeq，不混用。
- options 仅按需补充已有 `replayWindowMs`，供 seen 保留窗口不少于 Host 重放窗口；不新增用户配置。

协议 4 是通知插件的兼容号，不是 DSH API 代际。保留旧页拒绝／刷新机制即可，不维护多代协议实现。

### 4.3 只保存两类确认记录

```ts
// 完成通知：每会话一条；只由原生主视图确认或通知点击推进。
interface CompletionAck { sessionId: string; sourceSeq: number }
// 提问／审批通知：保留原通知点击确认，按 ID 记录；面板隐藏不写入。
interface DismissedRequest {
  id: string; sessionId: string; kind: 'question' | 'approval';
}
type PeerMessage =
  | { type: 'question-received'; id: string }
  | ({ type: 'completion-confirmed' } & CompletionAck)
  | ({ type: 'request-dismissed' | 'request-withdrawn' } & DismissedRequest);
```

- **完成确认压缩**：同会话只保存已确认完成事件的最大 sourceSeq，跳过不大于它的完成候选；更大的新回合不受影响。只是压缩已撤回的同类通知 ID，不增加阅读标准，也不成为 Host 通用已读状态。
- **并发写入**：完成值用一把应用级短 Web Lock 包住“读旧值／取 max／写回”，广播写回后的 max，回调不等待网络。它不选主、不等待长期投递锁；防止两页写入倒序使确认值倒退。
- **请求通知确认**：仅保留既有通知点击消费行为，按 ID 单独存键并幂等写入；普通查看／隐藏卡片不写确认、不关通知，也不清 receipt。请求仍 pending 时保留已有点击确认，不按短 TTL 清理；权威结束后先完成物理关闭，再清该 ID 记录。
- **不做额外 GC**：不为完成事件逐条积累 tombstone，不引入重放证明、跨页回收屏障、预算协商或自定数量阈值。完成记录按会话按需读取；请求记录随现有 pending 生命周期清理。
- **复用通信**：沿用 BroadcastChannel／storage。统一 `ns=notify-web:v4:${basePath}`；通道为 `${ns}:events`，短写锁为 `${ns}:confirm`，与长期投递锁不同。数据分别用 completion＋sessionId、dismiss＋ID、receipt＋ID 存键，ID 编码由 state 模块统一处理。消息不重复携带 sender、base、时间和 epoch。
- **动作顺序**：写确认 → 广播 → 关闭，即使不是 leader 也执行。存储失败只在这一入口诊断，仍尝试当前关闭；不能宣称重开防复活通过。广播缺失时读取共享确认仍应生效。
- **D3 收讫归属细化**：为恢复时不用从 opaque ID 猜 session，receipt 新值为 JSON `{sessionId:string}`，该字段必选、直接来自真实 Remote owner 的 `sessions.scopeOf`；ID 仍在键中，不重复存正文或 delivery proof。state 写入接口接收 id＋sessionId，按需枚举本 app 请求记录，归属通过已有精确 prefix helper 检查。Peer `question-received` 仍只有 type＋id，其他 Peer／SSE 字段不变。D2 旧值 `'1'` 只保留“已收讫”事实，缺省归属为未知、绝不猜；真实 callback 或有效 pending／原生通知提供已知归属时可补齐。未知历史项仅诊断保留，不借清理扩大关闭范围；这不是多代 SSE 实现。

进入主视图时同时处理该会话已知候选和实际存在的完成通知；主视图内收到候选则确认其 sourceSeq。先阅读、候选后到时，用已观察的持久完成事件推进同一记录。不得以数据 retain、无点或任意最后事件序号推进。

### 4.4 守护集中在三个边界

| 边界 | 必要判断 | 不再重复做 |
|---|---|---|
| 输入 | 网络／本地存储／广播入口统一解码；检查版本、必要字段、ID 归属、源 seq 安全整数 | 内部函数不再次校验整份对象，不自创身份长度／配额限制 |
| 实际投递 | 现有串行队列中，最后一个准备 await 后、调用通知 API 前检查：仍持锁、receipt 齐备、未确认、请求仍有效；已有同 tag 则幂等跳过 | 不在收候选、入队、适配器和 Worker 各复制一套判定 |
| 异步完成／恢复 | show 完成后只检查期间是否确认／结束；恢复先有效 sync、关闭失效项，再放行候选 | 不因初始空 pending 清全部通知，不加重放证据协议 |

show 成功后才记 seen，失败不吞掉候选，沿现有重连／pageshow 路径重试。正常释放 leader 锁前排空已启动的显示队列；连接回调由同一 generation／AbortController 管理，不在每层携带一套代次。

**单纯失去 leader 或关页不关闭仍有效的持久通知。** 只有确认／业务结束才关闭；关闭不存在的 ID 是幂等操作。所有页可关闭，但只有当前 leader 可发起 show。

### 4.5 运行时执行流程图

```mermaid
flowchart TD
  I["入口统一解码"]
  Q["leader 收集候选和 receipt"]
  P["队列内完成注册／同 tag 查询"]
  G{"唯一显示检查通过？"}
  N["暂存或跳过，不显示"]
  S["显示一条通知"]
  R{"显示期间已确认或业务结束？"}
  C["精确关闭该通知"]
  K["保留持久通知，成功后记 seen"]
  I --> Q
  Q --> P
  P --> G
  G -->|否| N
  G -->|是| S
  S --> R
  R -->|是| C
  R -->|否| K
```

receipt 到达或恢复完成后可重新尝试暂存候选；API 失败由现有错误／重连路径处理，不新增后台重试系统。

### 4.6 模块协作时序

#### 同一 legacy 提问只显示一次

```mermaid
sequenceDiagram
  participant H as legacy 源
  participant G as Remote
  participant A as 页 A
  participant B as leader B
  participant P as 通知适配器
  H->>H: 登记共享 ID
  H->>G: next，不等答案
  G-->>A: 请求＋元数据
  A->>A: 立即 next
  A-->>B: receipt(ID)
  G-->>B: 请求＋元数据
  B->>B: next，记 receipt
  H-->>B: SSE show(ID)
  Note over G,B: 请求与 SSE 可反序到达
  B->>P: 入现有队列
  P->>P: 唯一显示检查
  P-->>B: 已显示／已存在
```

#### 任意页阅读完成会话

```mermaid
sequenceDiagram
  participant UI as 原生 UI
  participant O as UI 观察器
  participant S as 本地状态
  participant B as 其他页
  participant P as 通知适配器
  UI-->>O: mainView 阅读完成会话
  O->>S: 完成 max sourceSeq
  S-->>B: 广播确认
  O->>P: 精确关闭，不要求持锁
  B->>B: 后续 show 读取确认
  B->>P: 关闭本页句柄
```

本图仅确认完成通知，不把进入会话、查看／隐藏问题等同回答。提问／审批按 Host 真正结束撤回；原有通知点击行为不变。

#### Host 业务真正结束

```mermaid
sequenceDiagram
  participant H as 业务来源
  participant B as leader
  participant P as 通知适配器
  participant S as 本地状态／各页
  H-->>B: withdraw(ID)
  B->>B: 从有效请求移除
  B->>S: 广播真实结束，不清记录
  B->>P: 各页精确 close(ID)
  P-->>B: 关闭完成
  B->>S: close 成功后清该 ID 记录
  Note over H,S: 前台超时／单页断线不是终态
```

来源为现有审批决定／问题结束投影，或 legacy Host waterfall finally；不另建持久终态日志。

#### leader 接管与恢复

```mermaid
sequenceDiagram
  participant O as 旧 leader
  participant N as 新 leader
  participant H as Host SSE
  participant S as 本地状态
  participant P as 通知适配器
  O->>O: 停止消费／排空队列
  O-->>N: 释放／接管 Web Lock
  N->>H: 既有游标重连
  H-->>N: sync，pending＋replay
  N->>S: 读取相关确认
  N->>P: 先关闭确认／失效项
  N->>N: 再尝试有效候选
```

### 4.7 升级与点击

Host 重启并刷新全部标签页；旧页被 426／options.version 拦住。不承诺混用旧页、旧匿名回调尚未退出时的单通知保证。

持久通知仍使用 `{id,sessionId}`，不重排为 ref／detail；Worker 选页和消息参数保持不变。接收页或新页解析现有点击参数后，先记录对应完成／请求确认，再恢复投递与跳转。通信回执不是阅读或跳转成功证明。无法可靠识别的旧匿名 ID 保留并诊断，不猜测批量清理。

## 5. 开发拆分与执行顺序

| 任务 | 开发动作及出口 | 状态 |
|---|---|---|
| D0 接入验证 | 三页验证标准 legacy 身份传输／回答取消；确认不改变原生处理与返回 | 通过并提交 `bdf2e4d` |
| D1 最小协议 | 保留旧字段，新增 legacy 分支；集中 ID／输入解码；约定两类确认和短写锁 | 通过并提交 `08769fb` |
| D2 单通知 | 接入 Host legacy 来源、receipt 和现有 leader；删除直接 show，覆盖 PTC／无限等待 | 通过并提交 `79ba54e` |
| D3 精确撤回 | 接通 state、UI observer、显示前后判断和有效 sync 对账；复用原适配器队列 | 通过并提交 `d6ab732` |
| D4 验收 | L1–L3、固定包 L4/L5、三页真实 UI 和 OS 通知；实现 commit 回写本文 | 已完成／审查与约定验收通过，已提交 `177d4d8` |

隐藏仍可回答时保持通知，不再需要 hide 接入分支；不改宿主、不替换提问 UI。拟新增文件仅为第 4.1 节三项，其余修改已有入口。

### 5.1 每个里程碑的协作与提交约定

主 Agent 固定目标、基线、字段和验收 → `deepseek-official/deepseek-flash`／max 实现验证 → `openai-codex/gpt-6.1-sol`／high 独立按 code-review-and-quality 审查并给修复方案 → DeepSeek 修复验证 → GPT 复审 → 主 Agent 核对最终差异与必要测试 → commit。无问题不强行制造修复轮次，不因可选风格意见阻塞。

修复方案写清触发／错误路径、改后流程、步骤和回归用例；协议变化逐字段写类型、必选性、语义／来源、读写方和兼容影响。实现与审查串行，主 Agent 不代写实现；相关记录只回写本文。仅提交本里程碑相关改动，不混入已有 CI 文档，不自动 push、安装到日常 profile 或重启日常 DSH。

### 5.2 D0 落地任务与验收对象

- **基线**：`cdaebe1b54b66d5571df43b692355ed8d94a9881` 加本文已确认需求；工作区原有 CI 文档改动保留，不纳入候选。D0 只扩充测试，不修改生产通知协议或直接实现后续功能。
- **路径**：沿现有通知 L5 和 web-hello fixture，执行真实 SDK 默认 legacy 工具 → Host prepend waterfall 附加元数据 → 原生 Remote → 三页 early observer 原样记录并立即 next → 原生 UI 回答／取消 → Host 得到真实结果。不得伪造 Remote 或绕过原生回答器。
- **字段**：原生请求测试附加 `__notifyWeb={protocol:4,hostEpoch,requestId}`；hostEpoch 是本次 fixture 激活 UUID，requestId 是每次调用新 UUID。三页记录实际收到的元数据及 `wait.callId`（legacy 应缺失），不把 Host 预期值写成页面收讫值。不保存正文或真实用户数据。
- **检查**：同调用三页同身份、连续不同调用不同身份；标准请求可附加且字段跨传输保留；真实答案正确返回；原生取消真实结束，错误／返回值不因观察器改变。只展示传输能力，不能计为 A1 单通知或 A11 原生弹窗已通过。
- **实现范围**：[Host fixture](<../../test/fixtures/common/web-hello/index.js>)、[Client fixture](<../../test/fixtures/common/web-hello/client.js>)、新增包内 fixture 辅助文件及必要打包清单；[L5 入口](<../../test/src/plugins/notify-web/l5/web-l5.ts>)以小改动调用独立用例辅助模块；同步[受信清单](<../../test/contracts/l5-suites.v2.json>)。不新增测试运行器，不改 CI 编排，不弱化原有检查。
- **验证**：`node scripts/dev.mjs build --check`、`node scripts/dev.mjs test`、`node scripts/dev.mjs l5 --suite notify-web --test-browser chromium`。使用受管独立 profile／合成会话；通知 API 桩只用于隔离，不视为系统实机通知。实际命令、报告和候选差异由实现者返回，主 Agent 及 reviewer 按职责复核。
- **失败出口**：元数据未穿透则停止推进 D1／D2，报告真实断点和替代方案；不改本体、不改工具模式、不退回各页随机 ID 弹窗。此门槛现已由 D0 验证通过，未覆盖路径不另预填成功。

### 5.3 D1 落地任务与阶段出口

- **基线**：D0 正式提交 `bdf2e4d6d6bfd46d2e175a7ebe359d8562d48458`。仅实现 protocol 纯身份／输入解码与 client/notification-state 模块及独立 L3 测试；不改接生产投递、UI 观察器或 Host legacy 来源。
- **激活顺序**：本阶段准备 v4 元数据、平铺 sync／update／options 解码和 PeerMessage，但生产 `PROTOCOL_VERSION` 仍保留 3，D2 接通时统一切 4。不维护两代运行时兼容实现；必要类型联合可以扩充，现有运行行为不变。
- **身份**：完成 ID 提取 sourceSeq，问题／审批验证给定 sessionId 归属；legacy 根据已知 hostEpoch／requestId 对照 canonical ID。opaque callId 不按正文或任意分隔猜测，不强加自定长度／配额。无 sessionId 的 receipt 消息只作按完整 ID 匹配的收讫，不能据其猜会话或凭空生成候选。
- **入口**：只在网络／广播／storage 的 decoder 检查对象、版本、字段、归属及 sourceSeq 安全整数；内部使用已校验类型。legacy 不伪造 seq，外层 deliverySeq 与完成 sourceSeq 不混用；非法输入返回明确无效结果，不改变工具回答。
- **state API 职责**：读取／推进完成 max；写入／查询请求通知点击确认；写入／查询 receipt；广播 Host 请求终态；物理关闭后忘记该 ID 的 receipt／dismiss；订阅 peer 与 dispose。终态广播与记录清理分开，state 不调用通知 API、不在广播时提前删除记录。
- **存储和消息**：使用第 4.3 节 namespace、channel、短锁和 PeerMessage；每会话完成值、每请求 dismiss／receipt。完成推进在同一应用短锁内重新读存储并取 max，广播合并结果；无记录与有效 sourceSeq=0 必须区分。peer 较小值不得让缓存倒退。
- **失败与生命周期**：存储不可用时诊断并保留本页可用确认，继续广播／返回供调用方关闭；不宣称刷新持久性。所有页都监听 storage 事件并接收可用 BC；发送同一 PeerMessage 时两路尽力尝试，以覆盖混合能力页面，允许按 ID／max 幂等处理重复。消息字段不变，不造发送方编号、时间戳证明、回收屏障、outbox 或后台轮询。仅承诺正常 Web Locks，不新增缺锁仲裁。dispose 移除自身通道和监听。
- **验证**：独立 L3 验证 canonical ID／malformed 帧和消息、无 seq legacy、每会话 max 及两页反序写入、只读一个会话不误清其他、点击确认独立于 receipt、记录保留直到显式结束清理、广播／storage 与失败诊断。测试直接运行模块真实代码；如需打包浏览器 helper，复用 `resolveEsbuild` 和原生 esbuild CLI 在临时目录构建，不加生产测试后门或新运行器，不为测试扩大 Host DOM 类型环境。
- **检查命令**：`node scripts/dev.mjs build --check`、`node scripts/dev.mjs test`、通知 L5 回归；若 Corepack 再出现已记录问题，可用已核验系统 pnpm 11.28.5 的支持参数。结果仍经独立 GPT 审查／必要变异验证，再由主 Agent 最终核对和提交；不把独立 state 测试计为 UI 撤回／OS 验收通过。

### 5.4 D2 落地任务与阶段出口

- **基线／边界**：`08769fb435e22ea87409845482fa0703aeb5df19`。新增包内 `src/legacy-questions.ts`；连接 Host／Client／protocol 及必要测试与 fixture。不开 UI observer，不改共享完成 gate、原生问题 UI 或日常 profile；统一最终异步守护、完整确认／close 后清理和恢复对账仍在 D3，不提前宣称通过。
- **Host 来源**：使用真实 `user-questions/request` global prepend waterfall，按现行根 Agent、开关与题目 `intent.kind === 'approval'` 过滤。有 `wait.callId` 时仍走既有持久问题来源；否则每次调用新 UUID requestId，hostEpoch 复用本次 SSE 激活 epoch。入口附加可枚举 `__notifyWeb`，登记按完整 ID 的 pending，再同步 next；next 后可发候选，真正返回／抛错后发该 ID withdraw，答案与异常原样保留。不可按 sessionId 只留一个请求、按正文猜身份或伪造持久 seq。字段冲突／不可附加只在此处诊断并保留原 next，不另造异常对象修复层。
- **汇合与协议**：legacy subscribe／snapshot 并入现有 broadcast／pending／replay，结构不重排。统一激活 protocol 4、v4 decoder、状态／选主 namespace；旧页协议 3 返回 426，错误游标 400。options 提供已有 replayWindowMs 供 seen 不早于 Host 窗口失效，不新增用户配置；保留首次连接不补历史完成。现有无 receipt 的工具候选可保留，不能按顶层 schema／wait.timed 猜删，否则会伤 PTC／timeout:-1。
- **Client 收讫**：early observer 先同步原 next，不等权限、HTTP 或答案。保留真实 owner／request，删除每页随机通知身份。已知 scope sessionId 配上 wait.callId 或合法 metadata 生成唯一 ID，才通过 D1 state 记 receipt；不能收到请求就直接 show。单页 settle／abort／隐藏不撤全局请求、不清 receipt；没有合法共享身份不退回随机 show。开关走统一有效 options／Host 候选，不为每题再建直接投递分支。
- **投递路径**：legacy 与 identified question 共用候选＋receipt＋现有 leader／seen。删除 legacy 绕过 leader 的支路及旧 receipt 数组／通道重复实现；沿用原通知文案、开关及点击选页。实际注册／getNotifications 后最后守护及跨页确认接线交 D3；本阶段至少证明正常三页同请求只有一次 API 投递，业务终态沿原 close 链路，不能在尚未物理关闭时提前 forget。
- **fixture 身份单写**：删除 D0 fixture 的身份生成／注入，只捕获真实 Host 请求供完成后核对。早期 question 启动响应可仅 ok；question-result 在原 outcome 外附真实收到的 metadata。三页验证先各自记录原始 metadata、彼此比较，再与 Host 完成结果核对，不从 Host 期望填页面。这样无需新增调试路由，也不与生产 hook 争写命名空间。
- **验证出口**：独立 L3 覆盖 Host 同一请求身份／真实终态、两个并存独立请求及异常不变；Client 先候选后 receipt／先 receipt 后候选、三页唯一投递、无随机旁路、PTC 与 timed timeout:-1。扩充原真实三页身份 L5 检查，累计 API show 数应为每调用 1、两调用 2；保持实际回答／取消保真。必要同步既有受信清单而不弱化断言。执行 build --check、test、L4 与 notify L5；系统层仍是 stub，A11 不预填。实现结果按第 5.1 节审查／返修／复审／主验证后提交。

### 5.5 D3 落地任务与阶段出口

- **基线／模块**：`79ba54e08ecbd956f51794e9ec416ab5915625b6`。只新增 `src/client/ui-observer.ts`，在既有 state／protocol／Client／persistent adapter／必要 Worker 点击接线中收尾。共享完成 gate、Host 业务来源和原生问题 UI 不重构；D2 Nit 可仅更正注释。Client 已 957 行，业务观察独立模块，删除旧生命周期支路而非继续叠模式；禁止新增通知协调框架或 NoticeRef 封套。
- **原生阅读事实（D3 当时口径）**：只借 rc.5 公开 `ISessions.list` 的 `retainedBy.mainView > 0` 与 `binding(id).eventSource`，不 retain／open 数据、不读私有 current、点标、DOM 或焦点。对当前主视图先读已在 event window 的持久 turn/end，再订阅 append／replace／prepend 新 entries 增量；仅 completed／max-tokens／error 对应完成类，seq=0 合法，普通末尾 user/message 或 transient 不推进。正计数进入／新增完成通知均处理，当时不检查页面焦点和可见性。这两项条件已在[后续修正](#10-macos-firefox-后台完成通知修正)中加入。
- **确认流程**：进入主视图先确认该 session 已知完成候选和已观察完成 sourceSeq，并枚举实际持久完成通知的合法 id＋sessionId；合并 max、写入／广播、关闭同 session 且 seq≤max 的完成项。异步读取捕获 session，已捕获确认不因后来离开撤销；离开后不能借迟到异步结果确认未观察的未来完成。主视图中候选到达则确认其自身 sourceSeq；先读后候选由已观察持久完成事件覆盖。不同 session／更大未来 seq 不受影响。
- **点击／请求终态**：沿原 Worker 选页、openWindow 查询参数与页面通知 onclick 接消费，先按实际 id＋sessionId 确认再导航；完成推进 max、question／approval 仅写该请求 dismiss。任意页 peer 确认也精确 close。普通看／hide／页面 abort 不消费问题；settled 回调不再新写 receipt，也不清既有 receipt。权威 withdraw 先移除有效请求、广播真实终态，各页 close 完成后才 forget；close 失败保留记录、沿重连／恢复重试，不以失败假装关闭，也不阻断其他页尝试。
- **唯一实际投递边界**：沿原适配器串行队列完成 ready/register 与 getNotifications 后，紧挨 Native API 检查当前有效持锁 generation、question receipt、未确认、request 仍在有效 pending；页面兜底构造前用同一策略。准备期间确认／终态不 show，同 tag 已存在幂等。show 完成后仅检查确认／终态并及时关闭，不因失 leader 关闭有效项。成功或确认已存在后才记 seen，失败保留候选。正常释放长期 leader 锁前排空已启动完整显示动作；不能在队列 action 内 await 自己新排的 close 造成死锁。
- **恢复／记录**：输入完整 valid sync 才可对账，先更新有效请求事实并排队关闭失效项，再放行 snapshot／replay 候选；初始默认空集合、非法 sync 或旧连接回调不能清全部。恢复同时枚举本 app 持久通知及已存请求记录，关闭已确认完成、已消费／已结束请求；仍 pending 的 dismiss／receipt 不删。正常请求记录保存真实归属，按第 4.3 节补充；旧匿名／未知归属不猜批量清。原事件流消费保持同一 AbortController/generation 管理，不引逐项 deliverySeq、sender/time、跨页回收证明或轮询。
- **类型与依赖**：新 UI 观察使用 SDK 正式 public 类型，可按需新增仅 devDependency 的 `@deepseek-ai/dsh-api-session-controller@0.2.2-rc.5` 并由 pnpm 更新锁文件／冻结验证，不引 runtime import/require Client SDK。若确需另一个正式类型包先说明；不以手写 object／any 服务替身绕过真实SDK。仅因类型 devDependency 变化安装，包管理仍沿用系统 registry/store，不碰 profile。
- **验收出口**：L3 覆盖数据 retain 不读、mainView 进入即读、先读后候选、seq0／跨会话／未来回合、真实点击及 pending hide 保留；state metadata/旧 flag、无 peer 时从 shared ACK 拦重放；精确延迟 register、getNotifications 后确认／终态、show Promise 期间确认、失败重试、失 leader drain 不重复／不误关；valid sync 先关后放行、关闭失败不 forget。复用／抽取小型测试 helper，别复制整套 VM、向大 test 继续堆大块或添加生产测试钩子。真实三页 L5 加 mainView 精确撤回、隐藏仍可答保留通知、跨页业务决定、刷新／重开不复活与点击选页保留。A2 至少调用真 `ctx.approval.request({agent,toolName,reason,signal})`，在合成 open turn 内由服务产生 asked／decided，原生允许／拒绝并核对真实 outcome；并存两审批只撤对应项。旧 fixture 人工 append 仅作协议回归，不能替代审批服务验收。必要同步受信清单／报告样本而不弱化 validator。build --check、test、L4／notify L5 通过后依第 5.1 节审查／必要返修／复审／主验证提交；OS 仍由 D4 单独实机核验。

### 5.6 D4 收尾任务与退出条件

- **基线与最小范围**：`d6ab7322f81dc71547b950f3fbcf41b00dd3092b`。将 notify-web 包修订为 2.3.2、由正式命令更新 catalog，更新插件使用说明，补本轮必要覆盖缺口，不另建台账／生产模块／新协调器；发现真实生产缺陷仍按原审查返修流程处理。
- **多页实证**：现 approval-live-service 与 mainview-completion-retract 主要是单页；分别扩为三页真实审批（聚合每 ID API 投递只 1，非 leader 原生允许／拒绝，仅撤该项）、非 leader 主视图确认使 leader 通知撤回。保留真实服务／导航／按钮，不改为直接写确认。其他 A1–A10／A12 对照现有明确断言核证，缺口只补最小回归；不把 case 名当覆盖证明，尤其检查全关／重开、epoch reset、seen 过期、未答 active dismiss 保留、旧 Worker 点击。
- **说明与升级**：插件 README 同步 legacy 与 timed 同一 leader／收讫路径、原生 mainView 完成确认、隐藏待答保留、真实终态撤回、点击只消费对应提醒不代答。声明 Host 重启＋全部页刷新、旧 v3 namespace／匿名通知限制，无 Web Locks 的跨页保证暂缓，存储失败不宣称刷新持久。补新增模块与 type-only SDK 依赖，不改 Config／文案／公开路由或运行时依赖。
- **自动关门**：先冻结源码再跑标准 build --check／test／L4／notify L5、完整 CI（notify-web＋integration，沿系统 pnpm/Chromium）以及当前批次 pack／verify-artifacts 的固定 tarball＋兼容集成；记录实际 manifest／SHA／来源与报告、清理结果。命令的重复覆盖可按实际 runner 组成复用，但对象／版本必须一致；失败不得删项改为通过。作者→GPT 独立审查／必要返修复审→主最终核验，沿第 5.1 节。
- **A11 独立出口**：真实浏览器／OS／最终包版本及通知出现、只一次、阅读／回答／取消／决定后消失、隐藏仍可答保留，必须有实机观察。用户已确认由 WSL 提供隔离链接，在 Windows Edge 配合；新增最小显式 live 测试入口（薄 mjs＋TS，复用既有 manifest／测试资源锁／一次性 Web harness），不新造通用 runner。固定 2.3.2 tarball＋现有 fixture 安装独立临时 profile，自动 Chromium 仅预备合成 QA-A／QA-B 后关闭，不 stub API／不作 OS 证据；随后仅用户 Edge 三页实测。临时 ready 文件 0600 保存认证 URL／源包 SHA／会话 ID，主提供准确链接，finish 文件原子写入后有序关闭自有树／端口，信号走同一清理。全部代码先独立审查，不装日常／替换 3080／安装桌面服务。API stub／WSLg 预检／getNotifications 都不能代替系统界面证据。A11 未执行时整轮仍完成否，不擅自降级／删项或把 D4 自动部分当全部完成。

### 5.7 N1：实机冷启动点击导航修复

**实际证据**：Windows Edge 人工已确认三页仅一完成通知、原生进入 A 撤回、legacy 回答／取消撤回、timed 收起保留／另一页回答撤回、两真实审批只撤已决定项。实际 SDK 返回答案 A、取消 ASK_CANCELLED、审批结果 rejected／allowed-once。关测试页后点击发给 QA-A 的完成通知，两次报告回 QA-B，故 A11 未通过；保留[逐项观察与收尾](<../../.tmp/native-a11/run-UMeyoT/finish.json>)。第一次读错 QB 和一次误点 OS 通知的 hide 尝试不计成败。辅助 fixture 同一 Agent 重复 timed 初始化报 500，换新合成 QA-B 首次 timed 成功，区别于生产通知缺陷。旧隔离服务已经 finish 文件正常退出 0，端口 46627 与共享测试锁均已释放，不靠 kill／删锁。

**真实 SDK 复现已确认**：只先补 L5 实际选中目标的断言、未改生产，旧实现失败于[运行报告](<../../.tmp/l5/run-TYYns4/report.json>)；[调试证据](<../../.tmp/l5/run-TYYns4/suites/notify-web/run-1GvoQU/artifacts/fixture/notification-reopen-continues/reopen-navigation-debug.json>)表明原通知 data 与 ACK 均指 A，navigationError 为 session navigation failed，原生选中行／持久 selection 为 B，排除仅树显示与历史 B 通知。旧自动 case 缺真实导航断言，新增断言在后续 prepare 新会话之前失败，不能用后续 fixture 掩盖。

**已核 public 前提与确认根因**：rc.5 `sessions.list` 的 phase 只有 pending／ready，ready 前 byId 可空；`uiWorkspace.openSession` 要求 known Session，`sessions.retain` 对未知 ID 抛错。现入口先删 query、立即尝试导航，失败后原 SDK 恢复最后 QB，且 Worker 先收到假 opened。SDK 工作区恢复在两个 catalog ready 且无 mainReference 时发生；显式选中 A 应让原恢复让位。不改 SDK 本体，不以停留／延迟／DOM 假选中或额外 retain 代替 readiness。

1. **复现先行**：在新受管真实 SDK 上保存 QB 为最后选择，再构造真实 Worker openWindow 形状的 A URL／全关重开，核 public mainView／原生 UI 实际目标与 navigationError。排除仅树展开位置／点错历史通知，不从两次人工报告直接伪造自动根因。不能导入会自己运行 L5 主模块的副作用。
2. **确认与等待分工**：点击的已确认／dismiss 立即沿现有 state 处理，仍先确认广播／关闭再实际导航。可同时开始监听 public catalog 到达，但不等待 readiness 才写 ACK，也不以短锁 await 充当 SDK ready 信号。复用单一观察函数（优先放现 [UI 观察模块](<../../plugins/notify-web/src/client/ui-observer.ts>) 读取 list，不新生产模块），phase ready 且目标 byId 已知才调用原 openSession；ready 缺目标明确诊断，不保留永久订阅／伪成功。所有监听在 ready、失败、superseded 或插件 dispose 清理，无轮询／固定等待。
3. **导航结果**：现 [Client 入口](<../../plugins/notify-web/src/client/index.ts>)消费函数返回真实成功 boolean；Worker 消息仅成功后回原字符串 opened，失败沿原 Worker fallback，不加中间新协议。冷启动 query 目标要保留到本次成功，失败留可诊断／刷新恢复信息；清参数前确认仍是同一次点击，避免删除后来的意图。若本页已收到另一点击，只取消本页旧等待，避免已到达回调覆盖本页新选择。Worker 保留原有按真实点击顺序串行消费／导航的行为，全部操作收敛后以最后点击为准；不额外承诺 Worker 尚未投递的新点击会阻止前一项短暂打开。只保留一个轻量本页待导航所有权，不造 manager／barrier／通用事务框架。页面兜底点击同样复用。
4. **正式回归**：L3 public list 初始 pending、openSession 未知会抛，随后 ready＋目标出现，验证先 ACK、不早 open、最终选 A 与清 query；ready 不存在／open 抛错不回 opened，后续通知仍正常；dispose／本页多次接收点击释放监听／本页旧等待不覆盖已收到的新选择。L5 现 reopen case 只查 ACK 后又 prepare 新会话，掩盖真实导航：先断言冷页选中原目标 A，再进行后续 fixture，不用新建／切会话来替代成功。新增条件做真实变异并恢复。
5. **字段及流程**：SSE v4、Peer、native data `{id,sessionId}`、Worker opened 字符串、Config／默认／依赖均不新增字段；只纠正 opened 发送时机与 Client 私有成功返回。README 同步修复导航 CR，可顺带更正已审 Nit：仅无 callId 注入 legacy epoch/requestId，有 callId 沿持久 callId，统一的是 receipt＋leader 路径。Flash 实现验证→同 GPT 独立复审→主最后核验与重打固定包；按未变逻辑及对应源哈希明确复用已通过 OS 项，仅冷跳转与刷新不复活用修后包重验，不能冒充修后包已全量 OS 实测。

### 开发执行流程图

```mermaid
flowchart TD
  A["获得实施授权"]
  I["D0：legacy 标准路径实证"]
  P["D1：最小协议与状态"]
  S["D2：接入单点投递"]
  R["D3：阅读与业务撤回"]
  V["D4：自动化、固定包与 OS 验收"]
  F["全部必要项与实现提交对账后完成"]
  A --> I
  I --> P
  P --> S
  S --> R
  R --> V
  V --> F
```

## 6. 接入门槛与未决事项

**M0-A：D0 真实 SDK 实证已通过。** 标准 rc.5 默认 legacy 路径在 next 前附加的命名空间字段原样送到三页；同调用同 ID、两次调用不同 ID／同 epoch，答案和取消错误保持原语义。见第 8 节作者、独立审查及主复核证据；生产适配仍属 D1／D2。正式入口只处理字段冲突或不可附加失败，保留原生 next 并诊断，不为任意外部冻结／复用对象设计通用修复；不能退回各页随机 ID 直接 show。

**隐藏规则已闭合。** 2026-12-06 用户明确确认“只隐藏、仍可回答”按未回答处理，并选择保留系统通知；以此替代此前“隐藏也撤通知”的规则。本轮不开发原生隐藏事件、不改 DSH 本体或替换问题 UI。

默认 legacy 关卡若取消 Host waterfall，就按真实结束撤回。带 callId 问题只隐藏或前台超时后仍可回答，都保留通知。单页断线／abort 不能自行当作全局结束，仍以 Host 真正结束为准，也不得因本页收尾删除共享 receipt。

**A11 环境预检（不算实机验收）**：执行端为 Linux／WSL2＋WSLg，有显示与 session bus；只读 DBus 查询显示当前无 `org.freedesktop.Notifications` owner，activation 列表也无该服务。没有启动／安装桌面服务；此结果不能外推为用户 Windows 浏览器不支持通知。现有隔离 Chromium L5 仍使用 API stub，后续必须单独核验真实浏览器／系统通知的出现与撤回，不以预检或 Mock 代替。随后由 WSL 提供独立链接、用户在 Windows Edge 完成实际 OS 观察；最终采集为 Windows 11／Edge 158.0.4370.45（64-bit），详见第 8 节，不以本预检替代。仅独立临时 profile，未改 3080／日常环境。

## 7. 验收要求

v0.7 的 A1–A12 **约定范围验收已通过**。A1–A10／A12 由正式 L1–L3、真实 SDK 多页 L5、固定包 L4／L5／L6 覆盖，A11 由用户在 Windows 11／Edge 158.0.4370.45（Official build，64-bit）实机观察。包哈希、原失败及复验范围见第 8 节。macOS Firefox 后续只验证后台完成通知修复，见[第 10 节](#10-macos-firefox-后台完成通知修正)。Linux 原生通知仍未实机核验，缺锁兼容仍为用户明确暂缓项。

| 项 | 可观察预期 | 验证方式 |
|---|---|---|
| A1 同一问题 | 三页同调用一条通知，带／无 callId、PTC、timeout:-1 均覆盖 | L3；真实 DSH L5 |
| A2 同一审批 | 三页仅一条，允许／拒绝后撤回，重连不重复 | L3；L5 审批服务 |
| A3 不同请求 | 同会话两次独立调用／审批分别提醒，处理其一只撤其一 | L3 并发；L5 |
| A4 主视图确认 | v0.7 在进入目标会话或主视图收到对应完成时确认。后续修正覆盖后台保留主视图仍投递，并在回到前台时撤回 | L3；L5 真导航；第 10 节后台回归 |
| A5 隐藏仍待答 | 只隐藏／收起且仍可回答就保留通知；无点、刷新、遮挡、retain 也不冒充回答或请求结束 | L3；L5 原生卡片隐藏／重开 |
| A6 非 leader | 任意页阅读完成、实际回答／取消或决定均生效；只隐藏不清通知，并发确认值不倒退 | L3 交错；L5 多页 |
| A7 精确性 | 不跨会话／请求／未来回合误清；隐藏后继续回答同一问题，不追加通知，实际结束才撤 | L3 身份；L5 新回合／隐藏后回答 |
| A8 异步收敛 | 准备／show 期间撤回、先终态后展示、API 失败均收敛；单纯退出 leader 不误关有效持久通知 | L3 Promise；L5 |
| A9 恢复 | 关页、接管、刷新／重连／epoch reset／seen 过期不复活；active 请求确认保留，结束后关闭再清理 | L3 状态／时钟；L5 |
| A10 接入升级 | M0-A 真实成立；不改宿主或提问 UI，原回答取消不变；非法输入入口拒绝，旧页拦截／旧 Worker 可点击 | 类型；L3–L5；固定包 |
| A11 系统通知 | 真正只提示一次；读完成、实际回答／取消／决定后对应通知消失；仅隐藏仍待答时通知保留 | OS／浏览器／包版本实机记录 |
| A12 无回归 | 完成 gate、点击选页、文案／开关、持久化及其他会话保持原行为 | L1–L3；L5；固定包 |

```sh
node scripts/dev.mjs build --check
node scripts/dev.mjs test
node scripts/dev.mjs l4
node scripts/dev.mjs l5 --suite notify-web --test-browser chromium
```

扩展[通知 L3](<../../test/src/plugins/notify-web/l3/notify-web-client.test.ts>)、[通知 L5](<../../test/src/plugins/notify-web/l5/web-l5.ts>)并同步[受信清单](<../../test/contracts/l5-suites.v2.json>)。只用合成会话／独立 profile；API 桩不替代 A11，缺锁兼容不在本轮。

## 8. 已有调研与本轮结果

| 调研 | 可复用结论 | 证据 |
|---|---|---|
| DSH rc.5 隔离 Chromium 观察 | 阅读／问题 hide 可只改变本页圆点；实际回答后双页收敛，多审批按身份分别撤回 | [运行报告](<../../.tmp/status-dot-probe-20261206/runs/run-mXh7sU/report.json>)、[状态与 SSE](<../../.tmp/status-dot-probe-20261206/runs/run-mXh7sU/artifacts/results.json>) |
| 当前 Client 可控复现 | 唯一 leader 下三页无 ID 提问 3 条，带 ID 提问／完成各 1 条 | [复现结果](<../../.tmp/notify-multitab-diagnosis/results.json>) |

这些仅证明旧机制与缺口，不是日常请求抓包或新功能／原生通知验收。临时证据失效不能据此新增通过结论。实施保持最小设计：不整体重排消息，不引入投递证明／复杂回收或重复守护；核心需求及全部必要业务验收保留。

### 当前实施记录

2026-12-06 D0：已完成，正式提交 `bdf2e4d6d6bfd46d2e175a7ebe359d8562d48458`；三方验证、独立审查及提交前安全扫描通过。下列证据对应提交前同一候选代码，提交后源码未变。

- 主 Agent 冻结基线与既有 CI 文档改动，细化第 5.2 节；Flash／max 已实现测试专用身份和三页真实 SDK 用例。生产插件未改、SSE 仍为 3，测试标记 4 不是协议上线。
- 作者 `build --check`、L1–L3 和通知 L5 最终通过；[作者 L5 报告](<../../.tmp/l5/run-UKUhv8/report.json>)及[三页身份／回答／取消证据](<../../.tmp/l5/run-UKUhv8/suites/notify-web/run-zWDZYo/artifacts/fixture/legacy-question-identity-three-tabs/legacy-question-identity.json>)证明：同调用三页同 ID、两次调用不同 ID／同 epoch、legacy 无 wait，真实答案与 ASK_CANCELLED 原样返回。
- 合约一致性要求同时追加[旧受信策略](<../../test/contracts/verification-policy.v1.json>)及[报告 L3 样本](<../../test/src/common/l3/verification-reports.test.ts>)中的检查名。作者首次 L3 因样本未同步失败，修正仅追加列表后 396 项中 395 通过、1 既有 skip，未放宽验证器。
- GPT-6.1 Sol／high 已独立按五轴审查，Approve／零必修。对象为[隔离候选指纹](<../../.tmp/notify-d0-review-ZC39DE/.tmp/candidate-manifest.json>)所载 `f3b1201b5973e0b4ec6b0e3c470abc3d8c258ae7`；该 ref 只在临时审查克隆，不是本仓库实现提交。[干净候选 L5](<../../.tmp/notify-d0-review-ZC39DE/.tmp/l5/run-qQksq6/report.json>)通过；反转 Client metadataPresent 判断后，前五个旧检查通过、新增用例在 assertReceipt:96 准确失败，见[变异结果](<../../.tmp/notify-d0-review-ZC39DE/.tmp/l5/run-zcjwCI/suites/notify-web/run-SvseSJ/artifacts/fixture/results.json>)。变异已恢复，[标准 L5 复绿](<../../.tmp/notify-d0-review-ZC39DE/.tmp/l5/run-DeQiWx/report.json>)，候选源码干净。
- 主 Agent `build --check` 通过；最终 `test` 与通知 L5 均退出 0：396 项中 395 通过／1 既有 skip，L5 baseline 与 11 个 fixture 检查全过，见[主复核报告](<../../.tmp/l5/run-Lmj0fi/report.json>)。审查副本与主复跑都曾在测试启动前遇到 Corepack 入口发现错误；已核对离线探针和已准备的 pnpm 11.28.5，使用受支持的 `--pnpm-script <已核验入口>` 复跑；未改工具链或断言。
- D0 不代表 A1 单通知或 A11 OS 实机验收；D1+ 未实施。D2 接入生产来源时，fixture 应转为只读观察生产身份，避免试验与生产两处写入命名空间。

2026-12-06 D1（作者侧完成，待独立审查／主复核，未提交）：Flash／max 已新增平铺 v4 decoder、canonical ID 与轻量 notification-state；生产仍请求协议 3，未接通新投递／UI 观察。作者 `build --check`、L1–L3（422 项中 421 通过、1 既有 skip）与[通知 L5](<../../.tmp/l5/run-ZiV5VH/report.json>)通过，新增 26 项协议／状态检查。当前冻结候选给 GPT 独立审查，尤其检查输入有效性、短锁 max、广播退化和终态广播／物理关闭后清理的分工；不能据此计为单通知、主视图撤回或 OS 验收通过。

D1 第一轮独立审查：Request changes，2 Required／0 Critical，候选为[审查指纹](<../../.tmp/notify-d1-review-hyZGxx/.tmp/candidate-manifest.json>)中的 `8c91ca726e224e853e9156a291ea5a38d5ca95cf`；尚未正式提交。

1. **共同传输缺口**：[混合能力实证](<../../.tmp/notify-d1-review-hyZGxx/.tmp/review-repro-mixed.log>)显示无 BC→有 BC、有 BC→无 BC、postMessage 抛错→有 BC，三种 request-withdrawn 均漏收。修复流程为所有页同时监听 storage 与可用 BC，发布时两路尽力尝试，dispose 无条件移除自身 storage listener 并关闭 channel。维持终态只广播、物理 close 后才显式 forget；补两个混合方向、constructor／postMessage 失败、确认／receipt 和 dispose 用例。
2. **持久 max 测试缺口**：`stored > merged` 反转后[原 12 state 检查仍绿](<../../.tmp/notify-d1-review-hyZGxx/.tmp/review-mutation-state.log>)；临时 cold-cache case 才[准确失败 3≠5](<../../.tmp/notify-d1-review-hyZGxx/.tmp/review-mutation-state-cold.log>)。生产 max 实现当前正确，仅补正式测试：持久值 5、新页不预读／不收 peer，直接确认 3 仍返回／保留 5；再用两页共享 storage／短锁、屏蔽 peer、缓存冷的 5→3 确认验证锁内重读，不新造 harness。

**字段与兼容影响**：本轮修复不新增／删除任何 PeerMessage、SSE 或存储业务字段；仍为第 4.2／4.3 节类型与必选性、来源及读写方，生产协议保持 3。传输可重复，消费按 ID／max 幂等；不加入 sender／时间戳／outbox。空 SID 未被 SDK／本合同禁止，不据猜测新增非空或 UUID 限制。疑似 legacy 缺 metadata 被误认 Native 的路径已由实际准确前缀拒绝，不列问题。GPT 的临时变异和测试已全部恢复，待 Flash 修复验证后复审。

D1 Flash 返修结果：两项 Required 已修改并完成作者验证，等待同一 GPT 复审。传输改为双路发送／接收、dispose 双路清理；新增 4 项混合／失败方向与 3 项 cold-cache／锁回调读取检查，未改 max 生产算法或字段。作者 `build --check`、`test`（429 项中 428 通过、1 既有 skip）及[通知 L5](<../../.tmp/l5/run-HFma6p/report.json>)退出 0；反转 stored-max 条件被新增 3 项[准确杀死](<../../.tmp/d1-fix-evidence/mutation-state-cold.log>)，已恢复。生产协议仍 3，候选未提交。

D1 复审与主复核：GPT 对返修候选 `15982c2d43955a2cbedd0900bb58f5dbb9bb3350` Approve，原 2 Required 全关闭、无新意见。独立 [33 项模块检查复绿](<../../.tmp/notify-d1-review-hyZGxx/.tmp/review-r2-restored-l3.log>)；恢复单路发送被正式混合用例[准确杀死](<../../.tmp/notify-d1-review-hyZGxx/.tmp/review-r2-mutation-transport.log>)，反转 stored-max 被正式 3 项[准确杀死](<../../.tmp/notify-d1-review-hyZGxx/.tmp/review-r2-mutation-max.log>)；变异均恢复。主 Agent 最终 `build --check`／`test`／通知 L5 均退出 0，429 项中 428 通过、1 既有 skip，baseline＋11 fixture 全过，见[主复核报告](<../../.tmp/l5/run-cpDJkS/report.json>)；源码与复审指纹一致。正式提交 `08769fb435e22ea87409845482fa0703aeb5df19`，提交前安全扫描 8 文件零发现；不把预备模块通过计为 D2／D3 或 OS 完成。

D2 作者结果（候选未提交，待独立审查）：已接通生产 legacy Host 来源、v4 codec／namespace、D1 receipt 与既有 leader，并移除各页随机身份／直接 show；fixture 改为只观察生产身份。作者 build --check、test（434 项中 433 通过、1 既有 skip）、[L4](<../../.tmp/l4/run-3pyZnM/report.json>)及[通知 L5](<../../.tmp/l5/run-qHhhTj/report.json>)退出 0。真实三页[原始收讫／投递账本](<../../.tmp/l5/run-qHhhTj/suites/notify-web/run-sjESMF/artifacts/fixture/legacy-question-identity-three-tabs/legacy-question-identity.json>)记录同调用共享身份、两调用不同 ID，API show 计数 1→2、各只一页投递，真实答案／ASK_CANCELLED 后相应通知关闭。候选源码已启用协议 4，不代表已安装日常 profile；D3 的主视图／点击全局确认、最终异步守护、完整恢复与关闭后清理尚未实现，A11 仍未执行。

D2 独立审查与主复核：GPT 对 `0a14db2e1b12477ce57d291f7c8a7207faeac72b` Approve，0 Critical／Required、1 条原因注释 Nit，不要求必修返工。独立 test 恢复后 434／433 通过／1 既有 skip，[L5](<../../.tmp/notify-d2-review-NuYaQE/.tmp/l5/run-RDvL5s/report.json>) baseline＋11 全过；固定 requestId 被新增并存请求[准确杀死](<../../.tmp/notify-d2-review-NuYaQE/.tmp/review-mutation-id.log>)，反转 receipt 被新增 join [准确杀死](<../../.tmp/notify-d2-review-NuYaQE/.tmp/review-mutation-receipt.log>)。独立首次 test 遇既有 Corepack entry 问题，离线核实后以受支持 pnpm-script 重跑；未改工具链。主最终 build --check／test（434／433／1 skip）／[L4](<../../.tmp/l4/run-U15G8E/report.json>)／[L5](<../../.tmp/l5/run-216TbD/report.json>)均退出 0，源码匹配审查指纹，已提交 `79ba54e08ecbd956f51794e9ec416ab5915625b6`，安全扫描 17 文件零发现。Nit 仅是 legacy 缺的是原生请求的 callId 对应关系，不是执行器未写 tool/call，后续相关模块修改顺手更正；不扩大阶段范围。

D3 作者结果（未提交，待独立审查）：已接 public mainView／事件窗口、完成 max 与请求点击确认、跨页精确 close、队列最后 guard／postcheck／drain、valid sync 恢复及成功 close 后 forget；receipt 新值记录真实 sessionId，保留旧 flag 事实。仅新增 rc.5 public controller 类型 devDependency，pnpm 更新锁后冻结验证退出 0。作者 build／build --check／test（464 项中 463 通过、1 既有 skip）、[L4](<../../.tmp/l4/run-utyzu9/report.json>)／[L5](<../../.tmp/l5/run-igAOem/report.json>)退出 0，baseline＋14 fixture 全过。新增真实[主视图撤回](<../../.tmp/l5/run-igAOem/suites/notify-web/run-uyZqpC/artifacts/fixture/mainview-completion-retract/mainview-completion.json>)、[审批服务与原生允许／拒绝](<../../.tmp/l5/run-igAOem/suites/notify-web/run-uyZqpC/artifacts/fixture/approval-live-service/approval-live.json>)、[隐藏待答后跨页回答](<../../.tmp/l5/run-igAOem/suites/notify-web/run-uyZqpC/artifacts/fixture/question-hide-cross-page/question-hide.json>)；尚未作为整体验收批准。待审查异步／恢复与源码结构，A11 未执行，日常未安装。

D3 验证过程更正：作者因验证开始后改了源码而取消旧 `bash-72e9dd77c11e4f63`，仅按命令行模式检查后删除残留测试锁，未完整核实锁持有者／子进程／端口，不符合仓库异常锁约定。该 job 的终结输出现于父／作者作用域均不可读（unknown job），撤销“所有 job 已 collect／进程树已核实清理”的表述。最终重跑退出 0 的报告保留，但不能由后续成功倒推旧进程清理；本阶段以冻结候选独立验证及主最终验证关门。后续冻结源码再跑检查，验证期间不修改、不因小格式差异取消；任何未知锁保留报告，不据 PID 或模式猜测抢占。独立审查进行中，已实证 fallback close 失败丢 handle、显式错误 receipt owner 被读取放行及同会话并行完成展示回归；待完整报告按原分工返修，尚未提交。

D3 第一轮审查：对 `fd0517725ce8beb692af453aefa8c89092c4497f` Request changes，0 Critical／5 Required；独立 build --check、test（464／463／1 skip）和 [14 项通知 L5](<../../.tmp/notify-d3-review-FRzql3/.tmp/l5/run-nBQAy6/report.json>)通过，但补充实证发现以下缺口，交原 Flash 最小返修后由同一 GPT 复审。首次默认 pnpm／Chrome 入口失败后采用受支持 pnpm-script／Chromium，未改工具链。独立两项变异被新增 guard／晚到 inventory 边界准确杀死，均恢复；18/18 指纹一致。

1. **R1 兜底关闭失败**：[失败→sync 实证](<../../.tmp/notify-d3-review-FRzql3/.tmp/review-repro-close.log>)显示 close 抛错后唯一 shown 句柄已删除，恢复未重试却删 receipt。先实际 close，成功才删除句柄／turnEnd 映射；失败保留、下个 valid sync 再试，成功后 forget。补无 SW 恢复重试次数／closed／记录顺序。
2. **R2 显式错误 owner**：[错误 JSON 冷读](<../../.tmp/notify-d3-review-FRzql3/.tmp/review-repro-receipt.log>)在无 Remote callback 时仍投递。唯一存储解析入口接 id，校验显式 sessionId exact-prefix，非法只诊断保留原值、不进入 receipt 缓存；枚举复用该规则。旧 `'1'` 仍合法未知归属。补 state＋Client 冷读不放行、真实 callback 可纠正、旧 flag 保留。
3. **R3 异步完成替换**：[同会话并行 show 实证](<../../.tmp/notify-d3-review-FRzql3/.tmp/review-repro-completion.log>)显示较早与较新两项都未关闭。把读取前项→close 前项→登记新项统一到成功 onDelivered，删除投递前的过早查询；第二项失败保留第一项，不能 queue 内 await 自己的新 close。补受控第一 show Promise／双 replay，仅较新项留存，其他会话不受影响。
4. **R4 prepend 完成事实**：[先 prepend 后离开实证](<../../.tmp/notify-d3-review-FRzql3/.tmp/review-repro-prepend.log>)窗口有完成但 ACK 为空。主视图内 prepend 新 entries 同样扫描 eligible durable turn/end，以 max 幂等；继续忽略 transient。补初始无完成→prepend 完成→离开→迟到候选被已有 ACK 阻止；旧历史不倒退例使用真正较低 seq。
5. **R5 非法 sync 误清**：[缺 version 实证](<../../.tmp/notify-d3-review-FRzql3/.tmp/review-repro-invalid-sync.log>)使未确认／未结束通知 close。该分支是基线既有，但违反 D3 明确出口。缺失／非法版本按 malformed 忽略；明确旧版本可停流提示刷新，不关闭现存有效通知。补缺版／非对象／明确旧版，分别验证停流与保留。

**返修协议影响：无新增／删除字段、类型或必选性变化**，仍为本节先前记录的 receipt JSON 与旧 flag、Peer／SSE v4 和 native data 合同。结构 Optional 可仅收敛 isSettled 与 stillWanted 共用消费／终态 policy，优先删重复分支，不追加 coordinator；不按行数单独强行重构。修复冻结后再跑整链，验证期不得改源码／随意取消 job 或删除未知锁。

D3 Flash 返修返回：五项 Required 均作最小修复并补正式回归；每项旧行为变异均 exit 1，恢复后目标 58/58。源码冻结后的作者 build --check／test（473 项中 472 通过、1 既有 skip）／[L4](<../../.tmp/l4/run-gHJ2eI/report.json>)／[L5](<../../.tmp/l5/run-vTY8kR/report.json>)均退出 0，baseline＋14 fixture 全过，本轮新 job 已 collect，未 kill／清锁。无字段／依赖变化；等待同一 GPT 复审，不提前计通过。旧 unknown job 的证据缺口保留，不用本次通过倒推。

D3 复审：对 `162ed30d97a3e52690eea1f4879eee827e6f5329` Approve，R1–R5 全关闭、无新必修。独立 build --check／test（473／472／1 skip）退出 0，R1／R2／R4 旧行为被正式新增断言再次杀死；恢复后[177 项通知测试](<../../.tmp/notify-d3-review-FRzql3/.tmp/review-r2-restored-notify.log>)全过，18/18 指纹一致。已核作者返修 L4／L5 报告与 cleanup；本轮复审未独立重复 L4／L5。无协议／字段／依赖变化；主最终 build --check／test（473／472／1 skip）／[L4](<../../.tmp/l4/run-YhC7my/report.json>)／[L5](<../../.tmp/l5/run-2wR85n/report.json>)全退出 0，baseline＋14 fixture 通过、cleanup 通过，源码匹配复审指纹；已提交 `d6ab7322f81dc71547b950f3fbcf41b00dd3092b`，安全扫描 19 文件零发现。

D4 原候选 `05333e3fcb6d1769aa64ac9e1b4eb306bfe7c61d`：自动收尾与 Native helper 独立 Approve（0 Required，1 身份描述 Nit），不代表 OS 通过。作者最终 [CI](<../../.tmp/ci/run-GG8hkP/report.json>)含环境 42 项、474／473／1 skip、L4／14 项 L5／L6 全过；[固定包](<../../dist/batches/a3a55aa5-b2e0-4583-ac00-5147f12e1fb2/manifest.json>) owner 2.3.2／SHA `3ce94297c39d7eefeecd6dcc168fcbdb82a21a671bafb221569e103f07bd0bc3`。主再次固定包 [L4](<../../.tmp/l4/run-tevYfT/report.json>)／[L5](<../../.tmp/l5/run-Wa6Rs7/report.json>)／[L6](<../../.tmp/l6/run-5yEdBY/report.json>)退出 0，独立 clone test／L5／L6及 Native 正常 finish／SIGTERM 清理实证通过，跨 session guard 变异被新增断言杀死。首次 CI 因嵌套环境需显式 DSH_E2E_BROWSER=chromium、第二次因 L6 主视图已读预期而失败，按真实场景修正后通过，未弱化 validator。

D4 Windows Edge 人工执行（2026-12-06 至 12-07 Asia/Shanghai）：详见第 5.7 节及原包的[逐项观察](<../../.tmp/native-a11/run-UMeyoT/finish.json>)。已通过项不撤销，但冷启动点击两次错到 QB 导致本阶段未通过、尚未提交；现交原 Flash 按 N1 复现及修复、同一 GPT 复审。旧服务由 finish 正常结束且端口／锁释放，未改日常配置。尚未采集 Windows／Edge 具体版本，尚未做修后跳转与刷新不复活实机复验，不能标完成。

N1 修后代码候选 `5943914b01a16c67ec4ebbfb5dd112bd21cf73e0`：真实冷启动选 A 回归通过；作者 [CI](<../../.tmp/ci/run-Pg36ph/report.json>)含环境 42 项、477／476／1 skip、L4／L5／L6及固定包验证退出 0。同 GPT 独立 build --check／477 项 test／[14 项 L5](<../../.tmp/notify-d4-review-iVP3iv/.tmp/l5/run-QwMCuD/report.json>)通过，readiness 与 opened 真变异均被新增断言杀死，恢复后 181/181 通知测试通过、14/14 指纹恢复。主对修后批次 a29a9972 再跑固定 [L4](<../../.tmp/l4/run-khW6pk/report.json>)／[L5](<../../.tmp/l5/run-NHMPDI/report.json>)／[L6](<../../.tmp/l6/run-GRzn6D/report.json>)全退出 0、cleanup 通过。旧包 OS 证据仅按未变逻辑复用；新包仍未做人冷点击／刷新补验，不能提前完成。

N1 范围澄清（2026-12-07）：原用户目标是保留通知点击选页。主在 5.7 额外加入“Worker 尚未投递的新点击也令旧目标绝不短暂打开”的 global-latest 强承诺；真实 Worker／Client 两轮实证均按原队列先 A 后 B、两个 ACK 完备、最终 B，无最终选错／已点通知复活证据。为保原行为和更小结构，正式撤回这条额外承诺，限定为“本页已收到的意图”，不改 Worker、wire 或新增协调器；原必要冷 A 实际 UI／确认／失败／刷新断言一条不删。SDK sidebar-right 的 released reference 日志经独立实际栈及源码核实属于被替换 QB 的 view teardown，非插件崩溃；精确来源／消息仍写 known-host-errors，不据此掩盖导航失败。GPT 按澄清合同 Approve 代码／自动范围（0 Required），只余范围文案小 delta 待轻复核，不冒充 A11 已通过。

N1 最终文字候选 `6da575a018c25d0b3dbc719e600199bb3f3354f4` 经同一 GPT 轻复核 Approve，0 Required；相对前候选仅文档／注释／测试标签，无断言条件、Worker 或执行逻辑变化。作者 build --check、308/308 定向 L3、新固定 [L4](<../../.tmp/l4/run-ayzGEe/report.json>)／[14 项 L5](<../../.tmp/l5/run-mSI2EQ/report.json>)／[L6](<../../.tmp/l6/run-OHN0WX/report.json>)与 cleanup 均退出 0；不无谓重跑 CI42，复用前已过同函数体／断言及主完整 fixed verify。最终 [manifest](<../../dist/batches/a76c5c78-bdf5-417b-9ffb-ab126f6c078f/manifest.json>) SHA `b597b948be35e3cd7dec141f955ad81dba5d9dc0827a8bc9ebb6f493925b7028`，owner 2.3.2 tarball SHA `843d0a774faa014a6212462e888feed51e4e32bbf347296433ecf020c16093ac`，SDK rc.5。与 a29 包仅 README／client source map 不同，运行时 client／Host JS 字节相同，主已 strict-current 校验及回读 [verification](<../../dist/verification/a76c5c78-bdf5-417b-9ffb-ab126f6c078f/web-linux.json>) passed／integration passed。

2026-12-07 A11 最终补验：用户报告 Windows 11、Edge `158.0.4370.45 (Official build) (64-bit)`。最终包在全新临时 profile 中，由用户关掉唯一测试标签后点击真实 OS 完成通知，明确回报“QA-A”；F5 后回报“没有重新弹出，之前的通知已消失”。见[最终人工观察与环境](<../../.tmp/native-a11/run-tykpgH/finish.json>)、[此次触发与直接回报](<../../.tmp/native-a11/run-tykpgH/cold-click-trigger-1796576413786.json>)。前包 SHA `3ce942…` 的三页单通知、原生阅读／回答／ASK_CANCELLED 撤回、timed 收起保留／另一页回答撤回、两审批分别撤回观察保留，只按未改状态／投递／Host／Worker及原生观察逻辑复用；不称新 tarball 全场景重跑。两个临时服务均由 finish 原子文件正常 exit 0，主确认 46627／45155 均 ECONNREFUSED、共享 test-work 锁释放、无 artifact 锁；未触碰日常 3080/profile。D3 历史 unknown job 证据缺口仍按原记录保留，不能用本次退出证明倒推。

主最终检查：已核对生产／测试最终 diff 与原生验收入口，13 项非主文档源码指纹全部匹配最终 Approve 候选；最后 `build --check`／全量 `test` 均退出 0，477 项中 476 pass、0 fail、1 既有 skip，job `bash-ab04fc30772c47d0` 已 collect。标准负向 fixture 的 deliberate failure stderr 不等于整体失败；Node 摘要及退出码为准。源码与测试未再改动；仅本方案和索引补写真实结果，原固定包源码基线与本次收尾 metadata 变化分开记录。

## 9. 下一步

D0–D4 均完成，D4 正式实现提交 `177d4d8011db274bedc9f6e457d4710f500f69c3`（15 文件，提交前安全扫描 15 文件零发现），主已最终核对差异、源码指纹与必要检查。本次纯文档收尾仅回写真实 commit 和完成状态，不改已验源码／包。功能收尾时未自动安装、重启或推送；后续用户明确授权的部署另记下段。原 CI 文档改动仍留在工作区，未混入提交。无未完成的本轮必要功能；缺锁兼容及其他平台 OS 实机覆盖不在本轮已决定范围，两个非阻塞 Optional（缺 catalog 的静默分支／SDK 日志白名单进一步收窄）不强行扩为返工。

### 用户追加授权后的部署记录（2026-12-07）

用户确认无阻塞问题后明确要求 push 并安装日常环境。已推送 D0–D4 与收尾文档到 origin/main（部署源码基线 `8f9c54593fad7cc653c5961e627e668aefa5ba75`），再通过仓库正式 install 入口仅更新 notify-web；其他两个包均 skipped，已有 notify-web 配置 preserved。安装器因提交／文档等快照变化重建封包，但归档 SHA 仍为实测最终包 `843d0a774faa014a6212462e888feed51e4e32bbf347296433ecf020c16093ac`，已额外核对归档哈希及安装后 Host／Client JS 字节相符，未用同版本号代替内容校验。见[安装回执](<../../dist/consumption/run-wQTlbo/report.json>)与[本次 manifest](<../../dist/batches/2127b9db-51ce-4f04-a9ec-fd418db3d1e5/manifest.json>)。

回执为 installed／complete、bundle registered、warnings 空；运行实例的 row／loaded 仍 unconfirmed、capability unverified，不能把落盘安装称为当前日常已生效。未自动重启日常 DSH；用户需重启对应日常实例并刷新全部 DSH 标签页，避免旧 v3 页面继续使用。该部署后记不改已验运行代码，不新增跨平台或日常业务能力验收结论。

## 10. macOS Firefox 后台完成通知修正

2026-12-07，用户报告 DSH 仍选中正在运行的会话时，切换 Firefox 标签页或应用后收不到该会话的完成通知。原判定把 `retainedBy.mainView > 0` 直接当成正在查看。后台页面会提前写入已读序号，导致候选在通知 API 之前被跳过。

当时回验的是 `8c2f381` 对应的 2.3.2。完成候选、会话事件窗口和已展示通知的异步枚举都要求页面可见、有焦点且主视图仍是目标会话。页面返回前台时重新读取当前会话，撤回该会话已确认序号以内的通知。合并后的 2.3.3 采用本地观察器。它保留主视图订阅，并在回到前台时主动重扫。[2.3.3 主视图观察](../../plugins/notify-web/src/client/ui-observer.ts)

- **自动验证**。在 DSH 0.2.2-rc.5 Web 上，L1–L3 共 479 项通过、1 项跳过，Firefox L5 的基线和 14 项场景通过。隔离 Firefox 157 使用真实 DSH UI 和 SSE，模拟标签页隐藏及窗口失焦，分别观察到一次通知 API 调用。返回页面后确认并撤回。该实验记录浏览器 API 调用，未直接观察系统弹窗。[L1–L3 日志](../../.tmp/notify-focus-probe-vrpPJ2/fixed-tests.log) · [Firefox L5 报告](../../.tmp/l5/run-uQzMZE/report.json) · [定向复测](../../.tmp/notify-focus-probe-vrpPJ2/run-2PkufV/firefox-probe.json)
- **日常回验**。仅更新 `macos-web` 的 `notify-web`，原插件配置保留。已安装 2.3.2 的归档 SHA-256 为 `11cd90a3b5e350fe1ebd6ac33b42cc49b9a732e02ec8865cd319e21a54c92bab`，与定向复测包一致。用户在日常 macOS Firefox 环境确认原问题已修复。用户侧 Firefox 版本和其他 macOS 原生通知场景的结果未记录。[安装回执](../../dist/consumption/run-oxPpj3/report.json)

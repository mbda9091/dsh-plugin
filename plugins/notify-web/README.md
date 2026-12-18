# @mbda9091/notify-web

在 **Web 界面（`dsh web`）** 中，当根会话需要回答问题、工具申请权限或一轮对话结束时，通过浏览器调用操作系统的系统通知；点击通知会关闭该通知，聚焦或打开 DSH 标签页并切换到对应会话。点击只消费对应提醒，不会代答问题或审批。

当前包版本 **3.0.9**，目标宿主为 DSH `0.3.0-rc.3`，通知协议为 **4**。修复原会话及分叉会话中未自动继续的 Goal 导致普通回复漏发完成通知的问题。

## 适用场景

- 形态：Web（`dsh web` 的浏览器界面）；桌面应用、headless 不适用。
- 平台：Windows、macOS、Linux 宿主（浏览器通知本身跨平台；平台声明用于宿主侧的目标校验）。
- 声明：[package.json](package.json) 的 `dsh.targets` 为 `["web"]` / `["linux","mac","windows"]`。
- macOS Firefox 日常环境曾以 2.3.2 验证后台完成通知。该次回验的场景和包版本见[记录](../../docs/archive/notify-web-read-dismiss-plan.md#10-macos-firefox-后台完成通知修正)。
- 桌面应用不在本插件适用范围；客户端检测到桌面启动标记时会主动跳过。原桌面通知插件已[归档停更](../../archive-plugins/desktop-notify/README.md)。

## 行为

Host 全局监听已提交的 `session/event`，按真实 Agent registry 只处理根会话；与当前打开哪个会话无关。

| 触发时机 | 通知 |
|---|---|
| 浏览器收到根会话的 `user-questions/request` | 「需要你的回复」+ 首个问题摘要 |
| 根会话工具申请权限 | 「需要确认权限」+ 工具名/理由 |
| 根会话正常收尾，子结果已汇总、无待处理输入，且符合下方 Goal 规则 | 「对话已完成」 |
| 根会话 `turn/end` 为 `max-tokens` | 「本轮已达到输出上限」，提示任务可能尚未完成 |
| 根会话 `turn/end` 为 `error` | 「对话出错」+ 错误信息 |
| `aborted`、`blocked`、`interrupted`、`forked` 及其他结束原因 | 不通知 |
| subagent 的审批或回合结束 | 不通知 |

- 没有 Goal 或 Goal 已完成时正常通知。Goal 暂停、受阻或未启用自动继续时（包括从原会话继承的目标），用户另发普通消息，主 Agent 回复结束也会通知。这不代表目标已完成，也不改变目标状态。
- Goal 仍在自动执行时，中间回合不报成功。暂停、阻塞等目标操作所在轮不报成功；标记 Goal 完成不会立即通知，仍等待主 Agent 最终回复收尾。
- 等待过子 agent 的旧回合不补发完成通知；由主 agent 收齐结果并汇总后的新回合重新判断。新输入、新回合或卸载会作废旧检查。
- 每批提问一条通知。无 callId 的 legacy（默认/PTC/`timeout:-1`）由 Host 在放行前附加 `hostEpoch`/`requestId` 并登记一次；有 `wait.callId` 的请求沿持久 callId 身份。两条路径共享 receipt、leader 和投递队列，接收页先同步调用 next()、保留原生卡片，再按真实 Remote owner 写 receipt；只有当前通知 leader 实际投递。回答、取消、异常或 Host 请求真正结束才撤回并清理记录；面板仅隐藏、单页 settle/abort 或刷新都不算结束，不撤通知。
- 完成、`max-tokens` 和错误通知只有在该会话是原生 `mainView`、页面 `visibilityState === 'visible'` 且 `document.hasFocus()` 为真时才自动确认：读到完成类事件（进入时已在窗口、prepend 新历史或主视图内追加）就写入按会话压缩的 ACK 并广播，各页关闭对应通知。切到其他应用、后台标签、最小化或仅可见但窗口失焦时不自动确认，仍按 Host/leader 正常通知；恢复可见且获焦时即使未切换会话也重新扫描并撤回。不要求停留或滚动；普通消息尾部和 transient 事件不推进。问题/审批的查看、收起或隐藏不写 ACK、不关通知，实际回答/取消/决定才撤回。
- 点击通知只消费该通知自己的确认：完成通知推进该会话的完成 max，问题/审批通知只写该 ID 的 dismiss，然后执行原有的聚焦或打开会话；不会代答。完成 max 按会话隔离，不误清其他会话或更大的未来回合。
- `tool/call`、`tool/ptc-dispatch-start` 只建立候选，不直接弹提醒。Client 在第一启动阶段订阅 Remote 提问入口，先调用 next() 放行真实卡片处理器，再处理通知；不加固定延迟，也不承诺卡片已经完成绘制。普通聊天问句不识别，approval intent 卡片沿用审批通知。
- 审批通知先等待 `approvalDelayMs`；延迟内收到 `approval/decided` 会取消。
- 已经显示的审批在决定或 Agent 释放后会收到 `withdraw`，浏览器关闭对应通知。
- 在 A 会话启动任务后切到 B，A 的完成/错误仍会通知；返回 A 不依赖历史事件补弹。
- 点击持久通知：Worker 先关闭通知，再聚焦已有 DSH 页面或打开新页面，由 Client 在 public Sessions catalog ready 且目标出现后切到对应会话；冷启动 query 保留到实际导航成功才清理。Worker 消息仅在真实导航成功后回 `opened`，失败不假确认、沿既有 fallback；诊断见 `window.__NOTIFY_WEB__.navigationError`。
- 关闭页面保留已弹出的持久通知；接收新通知仍需至少一个 DSH 页面打开。不支持 Service Worker 时回退为页面级通知，详见下方限制。

## 多标签页

2.3.2 让无 callId 的 legacy（默认/PTC/`timeout:-1`）与有 callId 的请求共享 receipt、leader 和投递路径；身份仍按来源区分：

1. Host 在无 callId 的 `user-questions/request` 放行前附加 `hostEpoch`/`requestId`（协议 4）并登记一次；有 `wait.callId` 时沿持久 callId 身份。不同调用不按正文猜测。
2. 每个收到请求的页面先同步 `next()`，让原生卡片照常处理；已知真实 owner 时按完整 ID 写入带 `sessionId` 的 receipt。标记不含问题正文。
3. 只有持有 Web Lock 的 leader 在 receipt 与 SSE 候选按 ID 会合后投递一条通知；其他页不重复弹。提前/延后到达的 receipt 和候选都按完整 ID 收敛。
4. Host 真正结束（实际回答、取消、异常、审批 decided 或问题结束投影）才广播 withdraw；各页精确 close 自己持有的通知，物理关闭成功后才清理该 ID 的 receipt/dismiss。
5. 完成通知由任意页的本页阅读资格（原生 `mainView`＋页面可见＋窗口有焦点）读取 `completed`/`error`/`max-tokens` 后推进按会话的 max 并广播；所有页关闭该会话已完成通知。进入主视图、页面重新可见/获焦时都会重扫已有完成事件；主视图内追加或 prepend 的新完成事件也会被读取；离开后的新回合不受旧 max 影响。后台常驻主视图不算自动已读，非 leader 的可读页也可写共享 ACK。

支持 Service Worker 的浏览器使用持久通知：关闭 DSH 页面保留已弹出的通知；点击时 Worker 先关闭通知，再聚焦已有 DSH 页面，或打开新页面并切换到对应会话。新页面不会因首次同步立即重弹刚点击的同一条通知。问题已回答、审批已决定时，仍由在线页面根据 Host 状态撤回通知。

Worker 使用独立的 `api/notify-web/` scope，不接管应用页面或拦截请求，不缓存会话内容，也不在后台连接 SSE。所有页面关闭后不会收到新的通知；已弹通知仍可点击。通知自身携带目标会话 ID 和通知 ID，用于点击跳转。安装或升级后需要重启宿主并刷新全部 DSH 页面；通知协议 4 与 `notify-web:v4` 命名空间隔离旧页面，旧协议客户端被 426/options 拦截，不能与旧页面混用。

冷启动通知点击现在等待 public `sessions.list` 进入 ready 且目标 Session 出现后才调用原生 `uiWorkspace.openSession`；等待期间不占用完成确认，也不使用固定延时或轮询。query 目标保留到本次真实导航成功后才清理；失败保留供刷新诊断，并记录 `window.__NOTIFY_WEB__.navigationError`。页面兜底点击复用同一路径。

支持 Notification 且权限已授予的页面通过 **Web Locks** 竞争一个按通知协议版本与应用 base 路径命名的锁；持锁页负责 SSE 通知，其他页在持锁页离开后接管。收讫和确认通过 `localStorage`/BroadcastChannel 同步；两类确认分别是每会话完成的 max 和每请求的 dismiss/receipt。

- 游标、带过期时间的已处理通知 id 集合，以及完成/请求确认存放在同源 `localStorage`，不保存通知正文。
- 正常 Web Locks 可用是本轮的跨页单点支持边界；缺失锁兼容暂缓，不保证跨标签页只提示一次。存储不可用时只保证本页可用确认与尽力广播，不宣称刷新后持久。
- 浏览器冻结持锁页时仍可能延迟通知；本插件不增加后台抢锁协议。
- 首次升级或清空浏览器存储后，没有共享身份的旧匿名通知/请求不会仅凭工具日志补弹，也不能可靠迁移；旧匿名 ID 保留诊断，不猜测批量清理。已记录收讫的协议 4 请求仍可在重连/接管时恢复。
- 问题只隐藏/收起且仍可回答时保留通知；查看问题面板、刷新、主视图 retain 或状态圆点变化都不自动当作回答或请求结束。

## 配置

安装器默认只展示 5 个常用通知选项，内部通信参数保留可配置能力，但不写入生成文件。在 `<home>/profiles/<profile>/mbda9091/cordis.patch.yml` 中为新插件生成以下配置：

```yaml
- id: notify-web
  name: '@mbda9091/notify-web'
  config:
    notifyOnQuestion: true
    notifyOnApproval: true
    approvalDelayMs: 300
    notifyOnTurnEnd: true
    notifyOnTurnError: true
```

直接修改上述选项即可调整通知行为；需要调优内部通信时，可按下表将对应字段手动添加到同一 `config` 下。省略的字段由插件补充默认值；显式填写的字段会固定为该值。重新安装会保留已有同 ID 配置，不会自动精简旧文件。

### 通知选项

| 字段 | 默认 | 作用 |
|---|---:|---|
| `notifyOnQuestion` | `true` | 标准用户提问需要回复时通知；旧配置省略时默认开启 |
| `notifyOnApproval` | `true` | 根会话需要工具权限审批时通知；不会替你批准权限 |
| `approvalDelayMs` | `300` 毫秒 | 等待后再弹审批通知；期间审批已决定则取消，避免短暂请求造成打扰 |
| `notifyOnTurnEnd` | `true` | 根会话通过完成检查或达到输出上限时通知；上限提醒不表示任务完成 |
| `notifyOnTurnError` | `true` | 根会话一轮因错误结束时通知 |

### 内部通信参数

以下参数控制服务端向浏览器发送通知事件的长连接（SSE），一般无需调整。它们不执行任务、不自动审批，也不是定时弹通知。

| 字段 | 默认 | 作用 |
|---|---:|---|
| `heartbeatMs` | `15000` 毫秒 | 每 15 秒发送保活信号，不显示系统通知；最小有效值为 1000 毫秒 |
| `replayWindowMs` | `120000` 毫秒 | 短暂断线重连时可补发最近 2 分钟的事件；缓存只在当前宿主进程内存中保存 |
| `maxReplayEntries` | `256` 条 | 补发缓存最多保留的事件数，与时间窗口共同限制缓存大小 |
| `maxQueuedUpdates` | `256` 条 | 每个连接的待发送队列上限；浏览器消费过慢导致积压超限时关闭连接，避免无限占用内存 |

补发不是无限历史恢复：超出缓存范围的事件不保证补发；已决定的审批、已回答的问题不会作为待处理通知重新弹出。关闭页面后也不会后台推送通知。

### 修改并加载配置

例如只关闭错误通知、把审批等待时间改为 500 毫秒，在已有 `notify-web` 行中修改：

```yaml
- id: notify-web
  name: '@mbda9091/notify-web'
  config:
    notifyOnTurnError: false
    approvalDelayMs: 500
```

安装 bundle 已负责插入插件行，这份覆盖配置不需要再写 `insert`。`mbda9091` 子目录不会被自动扫描；要让修改生效，需要在启动时显式加载文件，并重新启动宿主。例如默认 home 下的 macOS Web：

```sh
dsh --profile macos-web --patch "$HOME/.dsh/profiles/macos-web/mbda9091/cordis.patch.yml"
```

已有 provider 等其他 `--patch` 参数时保留它们，再追加通知配置的 `--patch`。多个覆盖层中同一行的 `config` 是整段替换，插件再为最终配置中省略的字段补上内置默认值。未加载这份文件时，插件仍可正常使用内置默认值。

## 权限

浏览器通知需要 `Notification` 权限。插件加载时，如果权限为 `default`（尚未决定），立即调用 `Notification.requestPermission()`，不等待通知事件或用户交互；已授权则直接连接通知流。

自动请求结束后若权限仍为 `default`（包括请求抛错/拒绝），在首次点击或按键时补充请求一次。等待授权期间不会并发重复请求；补充请求后不再因后续交互反复询问。插件卸载后，未完成请求的结果不会重新订阅或注册监听。

权限已经是 `denied` 时不重复申请，需要在浏览器站点设置中手动允许。[浏览器可能要求用户交互](https://developer.mozilla.org/en-US/docs/Web/API/Notification/requestPermission_static#examples)，因此立即调用 API 不保证加载时一定显示授权弹窗；操作系统或浏览器的限制不能由插件绕过。

- 仅支持安全上下文：`http://127.0.0.1`、`http://localhost` 或 HTTPS。
- 通知由操作系统渲染；插件只负责标题、正文、tag 和点击行为。

## 实现

- [questions.ts](src/questions.ts)：Web 专用提问源和 Host-only 会话投影，从已提交事件恢复提问状态，不接管提问回答流程。
- [legacy-questions.ts](src/legacy-questions.ts)：Host 为无 callId 的 `user-questions/request` 生成共享 `hostEpoch`/`requestId`，登记 pending，并在 waterfall 真正返回/抛错后发 withdraw；答案与异常原样传递。
- [index.ts](src/index.ts)：Web Host。汇合持久来源与 legacy 来源，通过 DSH Connection 的认证 Fetch 路由 `GET /api/notify-web/events` 提供 SSE 和 Worker 脚本。
- [protocol.ts](src/protocol.ts)：协议 4 的扁平帧、canonical 通知 ID、输入校验和 PeerMessage 解码；不把外层 deliverySeq 与持久 sourceSeq 混用。
- [client/question-requests.ts](src/client/question-requests.ts)：第一启动阶段观察 Remote 提问请求，先同步放行，原样传递回答与错误。
- [client/notification-state.ts](src/client/notification-state.ts)：每会话完成 max、每请求 dismiss 和 receipt；完成写入用应用级短 Web Lock，读取共享存储后取 max，并通过 `localStorage`/BroadcastChannel 广播。不保存正文，不调用通知 API。
- [client/ui-observer.ts](src/client/ui-observer.ts)：只借用公开的 `ISessions.list`/`binding` 与原生 `mainView` retain 计数、事件窗口，读取 completed/error/max-tokens；另提供 notification 点击使用的一次性 public catalog readiness 监听。不 retain/open 会话，不读/接管 DOM；页面 visible/focus 由 Client 本地端口注入。
- [client/index.ts](src/client/index.ts)：浏览器入口。按完整 ID 会合候选与 receipt，串行投递、最后时刻守护、精确关闭、恢复对账、点击消费和多标签页选主。
- [client/persistent-notifications.ts](src/client/persistent-notifications.ts) / [worker.ts](src/worker.ts)：持久通知队列、关闭/枚举和 Worker 点击跳转；通知仍只携带 `{id, sessionId}`。
- [@mbda9091/notify-host](../common/notify-host/src/index.ts)：Host 触发逻辑（根会话过滤、审批延迟、`turn/end`、`agent/disposed` 清理）；[@mbda9091/notify-core](../common/notify-core/src/index.ts)：共用文案与 locale。两个共享库由 esbuild 在构建期内联，profile 不需要安装。
- [package.json](package.json) 的 `@deepseek-ai/dsh-api-session-controller` 只作为 devDependency 提供 public 类型（`import type`）；Client 不 runtime `require` SDK，不新增运行时依赖。
- [build.json](build.json) 声明 Host（ESM）和 Client（IIFE classic script）两个 bundle 入口。Client 第一启动阶段只注入 `remote`，UI 就绪后再注入 `uiWorkspace`、`locale`、`sessions`。

## 构建

```sh
node tool/dev.mjs build          # tsc 声明 + esbuild 打 bundle
node tool/dev.mjs build --check  # 只做类型检查
```

`lib/client.js` 是构建产物，不入库。构建脚本直接调用平台自带的 esbuild 可执行文件，并通过继承 stdio 避免 DSH 沙箱对管道式子进程的限制；esbuild 自身不做类型检查，类型检查仍由 `tsc` 完成。

## 安装

Web GUI 左侧 **Plugins（插件）** 页 → 安装 → 填本目录的绝对路径：

```text
<repo>\plugins\notify-web
```

安装后刷新页面，插件会立即尝试申请通知权限；允许浏览器通知即可。若未显示授权提示，可点击页面触发一次补充请求。

日常 Web 由用户自行启动，仓库已移除 `web` / `daily-launcher`；安装与显式加载命名空间配置见[安装指南](../../tool/README.md#正式安装与状态查询)。开发调试使用 `dev-install` 与 `dev-web`，数据在 `.local/dsh-dev/home`，参数放在 `.local/dsh-dev/cordis.patch.yml`；不复制日常凭据或会话。升级必须同时满足 **Host 重启 + 所有 DSH 页面刷新**；只刷新通知持锁页不够。旧 v3 通知锁、游标、收讫记录与 v4 命名空间隔离，旧页面不能继续消费。旧匿名通知/收讫没有共享身份，不能可靠迁移，可能需要手动关闭。新版 Client 遇到未知协议或 426 会停止消费并在诊断中提示刷新；Host 配置修改后同样需重启对应环境，再刷新浏览器。详见 [Web 配置与启动说明](../../profiles/web/README.md)。

## 限制

### 历史 CR 与当前状态

2026-11-16 CR 以插件 2.3.1 记录了三项 P2。2.3.2 的对应状态如下；隔离夹具不能代替真实系统通知中心的实机核验。

1. **已修正：投递尚未成功就记录“已通知”。** [持久投递](src/client/persistent-notifications.ts) 只在 `show()` 返回 shown/existing、且最后时刻守卫通过后才由 [Client](src/client/index.ts) 写 `seen`；skipped、API 失败或投递期间关闭页面不写 `seen`，候选保留给既有重连/恢复路径，不会出现“seen 已存在但实际展示 0 次”就永久跳过。L3 覆盖 API 失败后不标 seen、重试和延迟投递边界。
2. **已修正：其他标签页的同步误关仍待回答询问。** 无 callId 的 legacy 请求不再由接收页各自保存、各自 show；它现在有 Host 共享身份、receipt 和单 leader，有 `wait.callId` 的请求沿持久 callId 身份，两者共享同一 receipt/leader/投递路径，恢复时按完整 ID 与真实 owner 判定，不再用本页局部集合清共享 Worker 通知。真实隐藏保留、跨页回答后撤回的证据见 L5 `question-hide-cross-page`；单页 settle 保留见 L3。
3. **已修正：会话跳转失败仍回报成功，且没有恢复入口。** [点击处理](src/client/index.ts) 现在先完成该通知自己的 ACK，再等待 public catalog ready＋目标出现，之后才调用 `openSession`；返回真实成功 boolean。[Worker](src/worker.ts) 消息只在成功后回原字符串 `opened`，失败不假 ack，沿原 1500 ms fallback。冷启动 query 保留到成功才清理，失败留诊断/刷新恢复；本页已收到多个待导航意图时，新意图取消旧的 readiness 等待。等待是 `sessions.list` 一次性订阅，不是固定延时、轮询、DOM 假选中或额外 retain。L3 覆盖 pending→ready、缺 target/open 抛错、ACK 顺序、dispose/本页多消息和 query 清理；L5 `notification-reopen-continues` 断言冷页真实选中原目标，而不是只查 ACK。真实连续点击仍由原 Worker 按 `notificationclick` 串行顺序逐个处理：前一 click 完成后才处理下一 click，最终停在最后一次点击；前一 click 的既有 1500 ms fallback 也先按原行为导航，再继续后一 click，最终仍为最后点击。Client 只仲裁已经抵达本页的待导航意图，不对 Worker 尚未到达的 click 作全局 latest 承诺，也不新增 ack 协议。

### 环境与能力边界

- 接收新通知需要至少一个 DSH 标签页保持打开；已发出的持久通知不随页面关闭而清理。
- 所有页面关闭后没有在线 SSE；重开/接管时按有效 sync 对账，不承诺后台实时撤回。
- 不支持 Service Worker 的环境回退为页面级通知，不能保证关页后点击；Worker 注册/投递失败会记录诊断错误，不静默回退到会遗留通知的路径。
- 正常 Web Locks 可用是本轮跨标签页单点的支持边界；缺锁时回退为每页独立消费，只靠稳定 tag/页内去重降低重复，不保证单通知，也不作为验收目标。
- 存储不可用时会诊断并保留本页可用确认、继续尽力广播/关闭，但不宣称刷新后仍持久。
- 本插件的完成自动已读**不等同于原生圆点**：原生 `completionUnread` 只看本页 mainView，不要求 visible/focus；本插件按本轮产品规则额外要求页面可见且窗口有焦点。两者都可能因页面/窗口状态差异而表现不同，不能用圆点代替通知语义验收。
- 自动验证边界：Chromium 完整浏览器新 headless 覆盖“前台直接读、visible 但 blur 不读并通知、恢复后撤回、重复焦点不重弹”，该子场景并入 `mainview-completion-retract`。Firefox 保留原 CLI 和原有前台/导航/通知实际断言；其 headless 无法产生原生 visible-but-blurred，焦点/失焦恢复场景明确不执行，不能把 Firefox 的 14 项实际断言算作新焦点规则完整认证。本轮必要的人工补验仅 Windows Edge 外部应用失焦/系统通知；Firefox 失焦/恢复不纳入本轮必要验收，也不宣称通过。
- 浏览器权限被拒绝或页面被冻结时，投递能力会退化；操作系统暂停/冻结页面造成的延迟不由插件轮询补偿。
- SSE 恢复窗口默认只有 2 分钟；超出窗口按重置处理，只同步当前待审批和待回答问题，不补齐丢失的完成/错误。已点击确认的完成/请求仍按共享记录阻止同 ID 重播。
- 真实操作系统提示与点击聚焦、通知是否只出现一次、阅读/回答/取消/决定后是否消失，仍需在最终包版本的浏览器/OS 人工验收；模拟 `Notification` 不能代替。

# DSH 0.3.0-rc.2 插件适配方案与迭代记录

> 2026-12-14（北京时间）｜已完成（macOS Web 隔离自动化）｜全轮完成：是｜[已归档](README.md)
> 完成与归档日期：2026-12-14。按用户决定，以隔离验证为准，真实环境问题按实际反馈另行修复。最终证据和未测边界见[第 10 节](#rc2-close)。
> 已授权实施 M0–M4；最新 Node 26 LTS、单一 DSH RC、保留四个插件的原有功能、先隔离验证。优先级按用户指定，不按改动量排序。

## 1. 目标与基线

只面向 **DSH 0.3.0-rc.2 + 普通 Node 26.15.0 LTS**，不再采用初稿中的 Node 24 选项。交付分五个里程碑：公共基础设施 M0 为前置 P0，之后每个插件一个里程碑，独立记录版本、改动、证据和缺口。日常安装须另行授权。

| 核对项 | 升级前基线 | 本轮决定 |
|---|---|---|
| 宿主 | [仓库](../../package.json)与当前会话为 `0.2.2-rc.5`；[npm](https://registry.npmjs.org/@deepseek-ai%2fdsh) 的 `latest`、`next` 均为 12 月 14 日发布的 `0.3.0-rc.2` | 锁定此候选版，禁止混用旧类型、跟随浮动标签或使用版本豁免。后续 RC 另评估。 |
| Node | 当前 `24.16.0` 不满足[宿主要求](https://registry.npmjs.org/@deepseek-ai/dsh/0.3.0-rc.2) `^24.22.3 \|\| >=26.13.1` | [官方发布索引](https://nodejs.org/dist/index.json)中最新 26 LTS 为 `26.15.0`（Lithium，12 月 7 日）。本轮开发、CI、验收和安装入口统一精确校验该版本；这是仓库约束，不是 DSH 的最低要求。 |
| 依赖 | Cordis `4.1.0`，Node 类型 24，宿主 Web 从 React 18 升为 19 | Cordis 按目标宿主 `~4.2.0` 解析并统一锁定实际补丁版；Node 类型改 26；React 取宿主模块表，不打包第二份。保留 pnpm `11.28.5`、TypeScript `7.0.2`。 |

设计依据：仓库 `2fedac486f81ade92efea1eaf3b7d21b16d4e622`，前次适配 `4cc5ca7`。核对[发布包](https://registry.npmjs.org/@deepseek-ai/dsh/-/dsh-0.3.0-rc.2.tgz)升级索引中从 `v0.2.2-rc.5` 至 `v0.3.0-rc.1` 的变化，采用 Node、工具注册表、React、模型 Remote、Session 构造与存储、投影发布和 SQLite 指南；以目标包类型判定最终接口。不涉及电脑操作、SSH、Forge、撤回等功能，不恢复归档插件，不合并 CI 重构、分插件脚本或原生压缩改造草案。

## 2. M0 · 前置 P0 · 公共基础设施适配

**交付物**：在没有日常配置的干净环境中，能用指定工具链冻结安装、启动 RC Web、加载测试包、验证报告并安全退出。M0 用公共夹具证明这条路径可用，不以四个业务插件全部通过为启动条件。以下区分已在源码中确认的阻断和必须在新宿主上回归的行为。

### 2.1 已确认需要修改

| 工作项 | 现状与落点 | 改动及判定 |
|---|---|---|
| A. Node 入口和 CI | [编译前启动器](../../scripts/launch.mjs#L15-L16)和[工具链](../../scripts/src/core/toolchain.ts#L7-L8)都只放行 24；[CI](../../.github/workflows/tests.yml)三处指定 24，[快速测试](../../test/src/common/environment/fast/tools.test.ts#L50-L52)和[隔离测试](../../test/src/common/environment/real/isolation.test.ts#L58)也写死了旧值 | 以根包 `engines.node` 的精确值 `26.15.0` 为仓库基准，启动器无需编译即可读取，TS 检查复用；CI 三个 job 同步并逐项断言。普通 Node 26.15.0 通过，24.x、26.13.1、其他补丁和 Electron 在构建或写目标前拒绝；不自动切换系统 Node。 |
| B. 依赖与锁文件 | [根包](../../package.json)、四个插件、[notify-host](../../plugins/common/notify-host/package.json)和其他共享库的 Node 类型、Cordis、DSH 包需对齐；[web-hello](../../test/fixtures/common/web-hello/package.json)与 [web-ui-support](../../test/fixtures/common/web-ui-support/package.json) 不在 workspace 匹配范围 | 逐包核对 RC 是否发布及子路径导出，替换旧 PTC 包，统一 Node 26 类型和第 1 节版本。先更新清单再生成[锁文件](../../pnpm-lock.yaml)，干净环境冻结重装；单独验证夹具安装解析的版本，不依赖 hoist 碰巧成功。交付包的元数据变更也计入对应插件升版。 |
| C. 报告校验 | [L5](../../scripts/src/core/l5-contract.ts#L31)、[L6](../../scripts/src/core/l6-contract.ts#L59)、[当前固定包报告](../../scripts/src/core/verification-contract.ts#L129)均只接受 `v24.*`，会拒绝新运行时产生的正确结果 | 当前证据统一比较精确 `v26.15.0`，保留 Node 前缀和清单、子报告、平台、宿主、时间、摘要的一致性检查。单独保留 [v1 历史读取](../../scripts/src/core/verification-contract.ts#L68-L73)的旧规则；不得让历史报告证明当前覆盖。不可将全仓 `v24` 一律改成 `v26`。 |
| D. 测试基准与夹具 | [L6 样本](../../test/src/common/harness/l6-report.ts#L16)、[报告测试](../../test/src/common/l3/verification-reports.test.ts#L70-L71)、[真实通知驱动](../../test/src/plugins/notify-web/acceptance/live.ts#L36)固定旧宿主或 SDK；公共 Web 夹具用旧 `PtcExecutor` | 正例从目标基准生成，故意错版的反例保留并加入同主版本错补丁、报告与清单不一致用例。M0 负责夹具依赖、加载和 PTC 调用路径；M1 负责通知语义。SDK 驱动只核对版本和启动契约，不在 M0 调真实账号。 |
| E. 当前使用说明 | [仓库规则](../../AGENTS.md)、[开发入口](../../README.md)、[Web 模板说明](../../profiles/web/README.md)、[安装说明](../../tool/README.md#正式安装与状态查询)、[测试说明](../../test/README.md) | 同步启动条件、CI、冻结安装、版本拒绝提示和验证入口；历史报告、归档方案与旧环境对照记录保持原值。生成目录不手改。 |

### 2.2 先回归，有差异再适配

| 工作项 | 检查与处理边界 | 验收证据 |
|---|---|---|
| F. pnpm 与原生依赖 | 复用 `process.execPath` 和 pnpm shim；验证 npm 安装的 pnpm 11.28.5 可独立工作，不能要求 Node 自带 Corepack。核对 [workspace 构建许可](../../pnpm-workspace.yaml)中 esbuild、spawn-helper、PTY、FFI、WebSocket 预编译件与 Node 26 ABI；新增脚本逐项审查，不批量放开。 | `TOOL-04` 冻结安装、CLI 与内部 pnpm 记录；macOS/Linux 的原生加载和子进程退出结果分列。 |
| G. CLI、Web 与目标守卫 | RC 发布包仍声明 `bin.dsh=lib/bin.js`，源码保留 `--version`、`--profile`、`--patch`、`--dump-config` 和 `plugin --profile … add`。复用[启动器](../../scripts/src/commands/web.ts)和[受管模板](../../profiles/web/cordis.dev.patch.yml)，实测 Web 参数转发、地址解析、HMR、`workspace-controller` 行和四包 `profileContext.startedBundles` 守卫。不要因服务尚未就绪改查 `webServer`。 | `DEV-03`、`ISO-01-real`、`ISO-02-real`、`ISO-03`：独立数据和端口、加载正确版本、超时/中断收尾；错误场景在注册副作用前失败。 |
| H. 构建、缓存及测试宿主 | [构建指纹](../../scripts/src/core/build-record.ts#L12)已有 Node，[共享宿主](../../scripts/src/core/environment-host.ts#L136-L137)已有 Node 路径、版本、ABI 与锁文件。检查[缓存选择](../../scripts/src/core/install-cache.ts)跨版本行为、Host ESM 和 Client IIFE、自包含产物、React 19 共享模块表、Web 测试夹具及 `node:test` 用例筛选。 | 旧工具链不能复用旧构建、tarball 或共享宿主；同一输入可复用，篡改摘要拒绝。实际执行用例与所选 ID 一致，不能出现零用例成功。 |
| I. 外部安装与配置保护 | [安装预检](../../scripts/src/core/install-host.ts#L9-L34)已读取根版本并隔离探测，不增加第二份宿主常量。按 RC 的 bundle 行解析规则验证实际加载来源，不能只看 profile 依赖。核对 [add/update 与回读](../../scripts/src/commands/install-artifacts.ts)、外部归档、默认 patch 补全、`status` 和重启提示。 | `TGT-02/03/04/05-real/06-real`：错宿主和预览不写目标，link 覆盖无源码残留，禁用状态及已有配置保留。文件交付、行加载、能力结果分列，部分失败不自动回滚或重启。 |

**隔离边界**：只用受管开发 home、一次性测试 home/profile、独立浏览器上下文和合成数据。外部安装仅对专用测试目标预览、安装和回读。不得读取日常凭据、复用日常会话、重启当前 GUI、修改 profile 根 patch 或上传产物。安装验证必须使用固定包，不用源码链接替代。

### 2.3 放行与复验

1. **M0 前置放行**：冻结安装、脚本及共享库编译、`test-env --suite fast`、独立 CLI 版本与 `--dump-config` 检查、`DEV-03`、隔离 Web 启停、公共测试包安装和报告正反例通过后，再进入 M1/M2 业务适配。报告用隔离样本验证结构及拒绝路径，不把样本当成功能通过。公共问题失败先修 M0，不把问题分摊给四个插件。
2. **避免循环依赖**：[构建](../../scripts/src/commands/build.ts)、[打包](../../scripts/src/commands/pack.ts)面向所有活跃插件，`l5 --suite` 只隔离功能，不隔离编译。若公共检查因业务源码无法编译而不能运行，可前移阻断项所需的最小真实迁移，记录在原插件条目，恢复后重跑 M0。不得删除插件、空实现或放宽检查。前移代码不代表插件验收通过。
3. **全量复验**：四包可构建后按第 8 节执行全部环境套件及固定包验证，补跑 [TOOL-04](../../test/src/common/environment/real/tools.test.ts#L88-L108)（含全量构建和 notify-web 打包，不能作为独立前置检查）、`ART-06`、真实 L5/L6 和完整批次回读。前置放行不等于最终关闭；公共代码再改则复验相关插件。M0 不另发插件版本。

下图针对需要启动或安装宿主的路径；离线快速检查不新增真实宿主依赖。

```mermaid
flowchart TD
  A[开发、测试或安装入口] --> B{普通 Node 26.15.0?}
  B -- 否 --> X[报错退出，不写目标]
  B -- 是 --> C{操作类型}
  C -- 开发或测试 --> D[选择 workspace DSH 与受管 home]
  C -- 安装演练 --> E[显式测试 profile 与外部测试宿主]
  D --> F{宿主精确匹配 RC.2?}
  E --> F
  F -- 否 --> X
  F -- 是 --> G{需要固定包?}
  G -- 否 --> H[运行对应检查]
  G -- 是 --> I{批次、目标和摘要一致?}
  I -- 否 --> J[拒绝该批次，重建后重验]
  I -- 是 --> K[隔离安装并核对实际加载包与行为]
```

## 3. 里程碑与交付顺序

| 里程碑 | 优先级 | 范围及原版本 | 完成条件（另须满足第 8 节） | 验收 |
|---|---|---|---|---|
| M0 | P0（前置） | 公共基础设施：Node 24 / DSH `0.2.2-rc.5` | 工具链、RC Web、公共夹具、隔离安装与报告校验放行，完整批次复验通过 | 环境 42/42、最终固定批次通过 |
| M1 | P0 | notify-web `2.3.3` | 三类通知、跨页去重、撤回、已读及冷启动导航保持原语义 | 3.0.1 隔离通过，未测 OS 投递 |
| M2 | P0 | codex-login `0.1.0` | 订阅登录和周额度两套功能分别验证，不互相代替 | 0.2.1 两套隔离通过，未测真实授权 |
| M3 | P1 | compaction-count `0.1.0` | 成功事务计数、旧日志重建、分叉、重启及只读显示一致 | 0.2.0 A4 通过，0.2.1 最终固定包通过 |
| M4 | P2 | role-agent `0.1.0` | 角色隔离、四工具、记忆溯源、审计和有界修订可用 | 0.2.2 隔离 L3、L4 通过，真实语义待验 |

M0 先放行，M1 与 M2 是同级的业务 P0，按表推进；共享夹具故障回到 M0 定位。本次单一目标提高宿主要求，包清单和随包说明已改动，按[版本规则](../../AGENTS.md#91-插件版本管理必须)在 M0 分别升至 `3.0.0`、`0.2.0`、`0.2.0`、`0.2.0`。为与此前适配包区分，2026-12-14 再升 PATCH：notify-web `3.0.1`，codex-login、compaction-count、role-agent 各 `0.2.1`。本次仅调整版本及相关说明，不改变功能；第 9 节保留各阶段实际验收版本，第 10 节记录最终批次；不声明旧宿主兼容。

## 4. M1 · P0 · notify-web

**改动落点。** [提问投影](../../plugins/notify-web/src/questions.ts)、包清单和 [L3](../../test/src/plugins/notify-web/l3/notify-web-questions.test.ts) 改用 `@deepseek-ai/dsh-tool-registry-ptc/types` 的事件增强。RC 仍声明 `tool/ptc-dispatch-start` 与 `tool/ptc-dispatch`。复用 M0 迁移的 [Web 夹具](../../test/fixtures/common/web-hello/index.js)验证嵌套提问：不再实例化 `PtcExecutor`；复用已有 `run_code` 或在隔离测试作用域用 `tools.include()` 临时引入 `PtcToolRegistry`，以 `ctx.tools.execute()` 运行 `run_code` 并观察真实子调用事件，结束释放，不替换其他用例的根。共享 `notify-host` 只处理根会话和完成事件，继续构建内联。

| 数据合同 | 归属、生命周期及兼容 |
|---|---|
| `QuestionState`：`active[]`、`timed:boolean`、`inheritedEventCount:number` | Host 保留 `mbda9091.notifyWebQuestions`、`stateVersion:2` 和同步归并。直接调用用 `callId`，嵌套用 `subCallId`，`rootCallId?` 仅供父调用收尾；忽略继承前缀和重复开始。 |
| `open → continued → 移除` | 待晚答的 pending 不因父调用结束而撤回；按原规则处理超时、未知结果、晚答和取消。普通终态撤回，子 Agent 不弹。`handle.stateOf(session)` 抛错时记录脱敏错误并停止本次对账，不把读取失败当成空列表。 |
| 协议 `4`、`notify-web:v4`、Worker `{id:string, sessionId:string}` | 不改线格式和默认设置。问题/审批按提醒 ID 确认，完成按会话取最大 `sourceSeq`，只增不减；拒绝旧协议。只有主视图、可见且有焦点才能自动已读。 |

```mermaid
sequenceDiagram
  participant H as Host 投影与 SSE
  participant C as 浏览器标签页
  participant W as Worker
  participant U as 宿主会话目录
  H->>C: show / withdraw 或断线恢复快照
  C->>C: 核对完整 ID、已读和选主状态
  alt 已撤回或已确认
    C->>W: 精确关闭对应通知
  else 仍有效且当前页负责投递
    C->>W: 投递持久通知
    W->>C: 用户点击，关闭并聚焦页面或新开页
    C->>C: 仅消费该提醒，不代答或审批
    C->>U: 等待目录 ready 且目标出现，调用 openSession
    alt 导航成功
      C-->>W: opened，清理冷启动 query
    else 失败或等待被取消
      C-->>C: 不假确认，保留失败诊断，释放监听
      W->>W: 沿用既有超时兜底
    end
  end
```

**验收。** L3 覆盖普通及 PTC 提问、晚答、终态竞争、卸载和重放；L4 验证真实 SSE，L5 `notify-web` 覆盖有锁双页一条、非主标签页已读、跨会话隔离、审批撤回、断线恢复及关页重开后实际选中目标。超出恢复窗口不补历史完成；无 Web Locks 不承诺跨页唯一，无 Worker 验证页面通知降级。最终包另记录真实 OS 展示、点击聚焦与撤回，模拟 API 不能代替。

## 5. M2 · P0 · codex-login

**改动落点。** 核对 [环境探测](../../plugins/codex-login/src/environment.ts)、[授权控制器](../../plugins/codex-login/src/controller.ts)、[额度读取](../../plugins/codex-login/src/quota.ts)及[客户端](../../plugins/codex-login/src/client/index.js)。目标包类型仍提供 `settings.models.footer` 和 `conversation.input.model.label`，保留既有入口。按 React 19 验证插槽包装、菜单和窄屏布局，不接管宿主选模。只对实际调用旧 Remote 的代码迁移到 `models.catalog` / `models.initializeDefaultModel`；不主动初始化模型或重写路由。

| 合同 | 处理与失败恢复 |
|---|---|
| [StatusView / AttemptView](../../plugins/codex-login/src/protocol.ts)：`epoch:string`、`revision:number`，尝试另有 `attemptId:string`、`deadline:number`、可选 `prompt` | Host 持有尝试，Client 仅展示当前版本；宿主换代清旧句柄，同代过期响应丢弃。环境、原生路由、可写性不满足或忙时不重复启动。配置 `loginTimeoutMs?` 默认 600000 ms。 |
| 原生 grant 边界 | 用目标宿主合成授权夹具核对 `type/access/accountId/expires` 实际格式、单位及过期规则，不把旧 pi-ai 1.4 注释当作新版保证。仅 Host 通过公开服务读取，未知格式返回 `unsupported`，不猜字段、不读凭据文件或刷新令牌。保存与刷新仍归宿主。 |
| [QuotaView](../../plugins/codex-login/src/quota-protocol.ts)：`epoch:string`、`generation:number`、`state`、`stale:boolean`、`weekly?` | `quotaCacheMs?=60000`、`quotaRequestTimeoutMs?=10000`。按周窗口时长识别，不依赖主次顺序。切账号或退出使旧请求失效；同账号刷新可保留旧采样并标过期，不能跨账号复用。 |

```mermaid
sequenceDiagram
  participant C as 设置面板
  participant H as 登录控制器
  participant A as 宿主授权服务
  participant Q as 额度读取
  C->>H: 查询状态并请求登录
  H->>A: 环境允许时启动原生流程
  loop running 与 waiting 之间切换
    A-->>H: 提示或等待输入
    H-->>C: 返回当前尝试视图
    C->>H: 提交匹配的尝试与 prompt 回答
    H->>A: 转交有效回答
  end
  alt 授权成功并已保存
    A-->>H: authorized
    H-->>C: 更新授权状态
    C->>Q: 可见且选中 Codex 时重查额度
    Q-->>C: 仅返回有效代次的展示数据
  else 取消、超时或失败
    H-->>C: cancelled 或 failed，释放本次尝试
    Note over H,A: 不删除旧授权，结束后允许重试
  end
```

**验收。** L3 覆盖并发、取消、迟到输入、超时、卸载、未知 grant、401、限流、无周窗口及旧响应。L5 `codex-login` 验证面板、原生提示和失败重试；`codex-quota` 独立验证 trigger 百分比、重置时间、切换提供方、页面隐藏暂停和恢复，菜单及 option 保留原名称与徽标。两套都必须跑。真实浏览器/设备码授权、推理、审批、子 Agent、重启和自然刷新须单独授权验证；不在报告留授权链接、设备码、令牌或原始凭据。

## 6. M3 · P1 · compaction-count

保留[投影](../../plugins/compaction-count/src/projection.ts)与[只读视图](../../plugins/compaction-count/src/client/index.ts)。RC 的 `sessionProjections.register` 已代为注册状态，不再额外调用 `sessionData.register`。沿用[原键](../../plugins/compaction-count/src/projection-key.ts#L14) `mbda9091.conversationCompactionCount`、`stateVersion:1`、`count:number`、`pending:null | {compactionId, stage}`，wire 只下发数值，`summary:false`。只要结构和含义不变就复用旧状态；若不兼容，先确定版本递增和日志重放策略，不静默清零。

| 当前状态 | 已提交事件 | 下一状态 / 结果 |
|---|---|---|
| 任意 | `compaction/start` | 新 ID 进入 `started`，替换未完成事务，不改总数 |
| `started` | 同 ID `compaction/summary` | `summarized` |
| `summarized` | 同 ID 的 `user/message`，来源 `compact-checkpoint` 且替换上下文 | `applied` |
| `applied` | 同 ID `compaction/end` 且无错误 | 按原上限加一并清 pending；重复结束不计 |
| 其他或失败 | 缺阶段、错序、错误、裁剪或 `session/end-seed` | 不增加；seed 边界清 pending，保留此前完整次数。无关事件返回原引用。 |

首次发布可能没有新压缩，批量追加可能只发布最终值。Client 读当前会话的投影值，不数帧；`0` 显示，未取得或不可用时隐藏，不借用上一会话。检查停止单元的错误及水位，不把旧快照当成新成功。沿用 `conversation.composer.dock`、`order:2`。

**验收。** L1 重放完整与残缺序列、重复、批量、分叉；[A4](../../test/src/plugins/compaction-count/l4/persistence.ts) 在同一隔离 home 先无插件压缩，装入后读 1，再压缩读 2，重启仍为 2。L5 `compaction-count` 用真实 `/compact`、自动压力、历史不足和失败验证计数；检查切换、刷新、分叉截点、中英文、明暗主题、390 px 及相邻控件。不得用历史报告或注入数字代替。

## 7. M4 · P2 · role-agent

**两项迁移已落地。** [插件入口](../../plugins/role-agent/src/index.ts)已从 `register(tool, { when })` 和 `sessions.prepare(id, options)` 迁至作用域工具注册表和 `sessions.prepare(data, options)`。工具可见性与审计数据所有权分开处理，不改角色数据格式、成长约束、队列预算、证据来源或四个工具参数。

### 7.1 作用域与绑定

- 从 `@deepseek-ai/dsh-tools/pipeline` 取得运行时 `AgentToolRegistry`（根入口仅导出其类型）。每个角色 scope 注册四个定义，`scope.tools.include(registry)` 一次，保存释放函数。构建检查实际引入的模块及副作用，不给 profile 增装依赖；若内联引入第二套宿主服务，停止并重新评估实现。
- 加载时遍历 `ctx.agents.list()`，在 `agent/created`、`session/event` 的 `agent-preset/selected`、处置与卸载时同步。显式声明所需服务。准入沿用非子 Agent、非 seeded、组合预设及会话预设均匹配、绑定已持久化。按 Session 串行绑定和解绑，按 Agent 管理可见集合；旧异步结果必须核对代次和存活状态。
- `set(agent, names)` 只给合格 Agent 提供 `role_recall`、`role_read_sources`、`role_note_feedback`、`role_correct`。无 Agent 的目录可能列出定义，不等于可执行；执行、人格和状态注入都再次检查资格与绑定。不得以全局目录非空推断泄漏，也不能只靠隐藏工具做权限控制。

```mermaid
stateDiagram-v2
  [*] --> Hidden
  Hidden --> Binding: 预设匹配且无有效绑定
  Hidden --> Ready: 恢复已有绑定并复核通过
  Binding --> Ready: 持久化成功且当前代次仍合格
  Binding --> Hidden: 失败或过期，拒绝发布
  Ready --> Revoking: 切离角色，立即清空集合
  Binding --> Revoking: 等待中切离，失效旧代次
  Revoking --> Hidden: 串行解绑完成
  Revoking --> Revoking: 解绑失败，保持拒绝并记录重试
  Hidden --> [*]: 处置
  Ready --> [*]: 处置释放可见集合，保留可恢复绑定
```

切回时先等待旧解绑完成再复核；处置或卸载期间不接受迟到回调。创建路径等待绑定后才向合格首步提供工具，运行中的步骤不修改已捕获声明。旧绑定后台恢复与活跃 Agent 准入分开。

### 7.2 审计与持久化

增加 `@deepseek-ai/dsh-session-data` 类型和 `sessionData` 注入，保留 `Session` 接口类型。反思审计由调用方拥有可写数据，取消手动创建第二个持久化 writer。源会话读取与审计写入分开，按现有 offset/length 和 signal 读取已落盘事件，读取失败不得当作无证据成功。

```mermaid
sequenceDiagram
  participant R as 反思任务
  participant D as sessionData
  participant S as Session Store
  participant T as 角色存储
  R->>D: create 新审计 ID 与 meta
  D-->>R: 可写 data
  R->>S: prepare(data, options)
  R->>D: await data.flush()
  R->>S: 在有效 effect 中 enter 并 announce
  R->>T: 关联 job.auditId
  R->>S: 追加审计事件，不加入角色绑定
  R->>D: 等待审计事件持久化
  alt 证据有效且写入成功
    R->>T: 按现有来源、修订与预算规则提交
  else 超时、取消、校验或持久化失败
    R->>T: 不提交成长，记录失败并按原预算处理
  end
  R->>S: finally 释放已进入的会话
  R->>D: 关闭已创建的数据
```

任一步失败均按已取得的资源逆序释放；审计不能回流为角色经历。不得覆盖原始错误或重复追加事件。保证旧记忆可读、反馈证据可追溯、更正后失效依据不可重新晋级。

**验收。** 同步迁移[契约夹具](../../test/fixtures/plugins/role-agent/contract/index.js)、[集成夹具](../../test/fixtures/plugins/role-agent/contract/integration.js)和[真实探针](../../test/fixtures/plugins/role-agent/contract/live.js)中的 `tools.resolve` 到 `ToolStep.capture(ctx.tools, agent)` 与 `declarations`，结合实际执行验证，不把 PTC 根的 `run_code` 当作四工具缺失。L3 覆盖切换竞态、绑定失败、无 Agent、子 Agent、seeded、晚到任务、审计失败与重启。固定包 L4 必跑 `role-agent-v1`，验证普通会话隔离及四工具正反例。真实 Hindsight 与模型短场景另验，不以模拟契约宣称语义效果或长期成长收益。

## 8. 验收、证据与关闭条件

下列为全轮验收入口；M0 实际执行范围见第 9 节。依赖变更后先更新锁文件，再以冻结安装验证。各阶段失败保留现场与脱敏证据，修复后重跑受影响项。

```sh
pnpm install --frozen-lockfile
node scripts/dev.mjs test-env --suite fast
node scripts/dev.mjs build --check
node scripts/dev.mjs test
node scripts/dev.mjs l4
# L4 编译测试运行时后，单独执行 A4
node test/.runtime/plugins/compaction-count/l4/persistence.js
node scripts/dev.mjs l5 --list
node scripts/dev.mjs l5 --suite notify-web
node scripts/dev.mjs l5 --suite codex-login --suite codex-quota
node scripts/dev.mjs l5 --suite compaction-count
node scripts/dev.mjs test-env --suite real
node scripts/dev.mjs pack
```

用本次 `pack` 返回的清单替换下方占位符，固定同一完整批次验证四套 L5、Host-only 能力和 L6 组合；不把分次构建结果拼成一个批次。

```sh
node scripts/dev.mjs verify-artifacts --manifest <本次清单> --suite notify-web --suite codex-login --suite codex-quota --suite compaction-count --integration
```

- **自动化必要证据**：记录 Node、DSH、操作系统、浏览器、源码 SHA 与未提交差异、包版本和 SHA-256、批次、环境测试报告、L4 能力、各 L5 报告/截图及 L6 组合结果。A4 单独核对；不能因 L4 启动成功默认已执行。加载结果须无失败或意外覆盖，UI 无 slot 崩溃；旧版对照仅使用隔离夹具。
- **边界**：主验证环境为 macOS Web，Linux Web 按 CI 实测；Windows Web 只覆盖声明支持的插件，桌面仅 role-agent 声明支持。未实测平台分别标未执行。OS 通知、真实授权、外部记忆及推理需要独立条件与授权，未做则列明缺口，不以模拟或历史结果替代，不宣称全功能验收完成。
- **回写**：每项回填第 3 节与第 9 节，记录通过、失败、受阻、未执行或有依据的不适用。公共依赖或夹具再改须复验已受影响的 P0。只有 M0 与四个插件的必要验收、固定包组合、实现提交和验收基线均对账后才能关闭；未提交即使本地通过也保留待验收。

## 9. 回退与实施记录

隔离验证失败即停止推广，保留失败批次、报告及必要日志；只清理由本次测试创建的资源。旧配套环境保留原 Node、DSH 与插件包，不混装新旧批次。将来若获授权切换外部环境，先备份配置和数据并验证恢复；启用 SQLite 的旧库首次打开会升级，旧宿主无法直接读取，必须恢复升级前副本。默认 JSONL 不涉及这项 SQLite 迁移。不得以回退插件代替恢复数据库。

### 9.1 M0 实施与前置验收（2026-12-14，北京时间）

基线为 `2fedac486f81ade92efea1eaf3b7d21b16d4e622` 加本次未提交工作区差异，尚无实现 commit。macOS arm64，独立 Node `26.15.0`（官方 SHA-256 核验）、pnpm `11.28.5`、DSH `0.3.0-rc.2`、Cordis `4.2.0`、TypeScript `7.0.2`、Node 类型 `26.6.12`。锁文件 SHA-256 `0c3033187f444ddf4994495a719f92af4d48b835e85725edbf6287ef0b480352`。未切换系统 Node、会话宿主或日常 profile。

| 检查 | 本机结果与证据（路径相对仓库，临时证据不入库） |
|---|---|
| 工具链与冻结安装 | 工作区 `pnpm install --frozen-lockfile` 含 postinstall 通过；另用空目录复制 workspace 清单和锁文件做 `--ignore-scripts` 冻结解析，不能替代 TOOL-04。pnpm 对当日发布的 379 个 DSH 包生成仅限 RC.2 精确版本的发布等待期例外；未扩大 `allowBuilds`，未豁免宿主兼容性。Node 24.16.0 调用两个入口均在编译前拒绝。共享库编译、CLI `--version` 和 `--dump-config` 通过，确认 HMR 和 workspace-controller 行。 |
| 环境 | `test-env --suite fast` 28/28，`.tmp/environment-tests/run-gCC1pG/report.json`；`test-env --suite real --only DEV-03,ISO-01-real,ISO-02-real,ISO-03,ISO-05,TGT-04,TGT-05-real,TGT-06-real` 8/8，`.tmp/environment-tests/run-Ir8tgV/report.json`。覆盖真实 Web 启停、并发隔离、超时中断、CI 版本声明、独立安装回读、覆盖和部分失败。 |
| 公共回归 | 按原测试 tsconfig 选编 `environment-host`、`build-record`、`coverage-v2`、`l5-features`、`l6-combination`、`test-runtime`、`verification-reports`，`node --test` 69/69，零跳过，`.tmp/m0-runtime/reports-final.log`。修复 Node 26 下 lstat 重载模拟和干净目录不存在旧私有配置的问题；历史 v1 仍只接受 Node 24，不得证明当前覆盖。 |
| 公共夹具 | 两份夹具在独立目录安装并核查每项直接依赖版本、导入 Host。另用 npm 安装的 pnpm 打包，经 `plugin --profile web add` 加入一次性 home，回读两个 bundle 行。使用仓库认证重定向、进程树管理验证 HTTP 200、stderr 为空、端口关闭（`.tmp/m0-runtime/probe-YGCjxG/`）。不等同于已执行浏览器交互。 |

**修正和交接**：旧测试锁早于系统重启，核对进程组后移至本次临时目录。独立探针首次直连未携带重定向 Cookie 返回 401，随后一次未标记树归属导致收尾被拒；核实日志归属后停止该探针，按正式 harness 重跑通过。公共夹具不执行 `setRoot()`，避免清理后遮蔽继承根。M1 的 PTC 类型引入已随依赖替换前移，真实嵌套与定时提问、作用域释放留待 M1 验证。

**M0 当时的下游阻断（本次解除，见 §9.2）**：`build --check` 的四包目标、目录索引和共享库通过，随后 [M3 Client](../../plugins/compaction-count/src/client/index.ts#L102) 的自定义命名空间未并入 `LocaleNamespaceMap`（TS2769）。逐包 `tsc --noEmit` 另确认 [M4](../../plugins/role-agent/src/index.ts#L113) 的 `sessions.prepare` 及[工具注册](../../plugins/role-agent/src/index.ts#L211) 仍用旧签名。M1、M2 单包类型检查通过。未绕过全量构建，也未把 M3/M4 业务迁移并入 M0；全插件命令需先解决这两项。尚未执行完整 real、全套 L1–L6、固定批次、Linux/Windows/桌面或真实账号验收。

### 9.2 M1、M2 实施与隔离复验（2026-12-14）

macOS arm64、系统 Chrome、普通 Node 26.15.0、pnpm 11.28.5、工作区 DSH 0.3.0-rc.2。基线 `2fedac486f81ade92efea1eaf3b7d21b16d4e622`，含未提交改动；本次锁文件 SHA-256 `81b08e03d8116494969db9c94b130cb68ef115b9eabe1469f5e7905f80ed1518`。报告和清单均为本地证据，回写文档在打包之后。

**提交对账**：验收后按里程碑拆分为 M0 `1f5630b`（含下述前移项）、M1 `1c709f5`、M2（与本记录同一提交，`fix(codex-login): M2 适配 RC.2 授权与周额度`）。以上批次仍记打包时的基线，不是提交后的重新打包结果。

- **M1 notify-web 3.0.0**：保留协议 4、存储键及 Worker 消息。使用 RC 的 PTC 注册表与会话数据；投影读取异常只记固定警告，保留已有提醒，下次成功读取再撤回。新增异常、脱敏及恢复回归。真实三页测试发现新页注册早于目录同步，修正夹具，等待真实目录包含目标再导航，不改插件的已读或导航判定。14 个浏览器场景通过，包括原生及 PTC 提问、主标签交接、完成与审批撤回、跨页隐藏和冷启动实际选中目标。通知投递接口为模拟，非 OS 证据。
- **M2 codex-login 0.2.0**：保留两个原生插槽。启动前异步复查可写性、忙状态及宿主有效性，换代清除确认与输入；按 RC 原生 OAuth grant 校验 `access/accountId/expires`（毫秒），拒绝无效字段、旧代次及跨宿主旧额度。浏览器刷新后等待恢复选中会话，避免导航收起设置。登录、额度各 6 组检查通过：真实设置保存无密钥路由、主题语言和单面板重载；合成登录失败重试、旧响应拒收、退出、额度切换、隐藏暂停与恢复。未使用真实授权或上游额度请求。
- **公共及前移项**：用内存 SessionData 构造真实 Session；Git hook 临时仓库同步根 `engines`，修复两项因缺版本声明而失败的测试。M3 补齐 locale 键与 ToolCallId 类型。M4 改用作用域工具注册表、ToolStep 和 SessionData 审计接口；首次 L4 暴露缺少 `apply_patch`、`cordis_inspect`，对齐 RC 标准预设后通过原工具与 schema 对比。未以此替代 M3 持久化、M4 审计回读或成长验收。

| 检查 | 结果与本地证据 |
|---|---|
| 冻结安装、四包构建、fast | 通过；[环境报告](../../.tmp/environment-tests/run-eitQqh/report.json) |
| L1–L3 | [515 项](../../.tmp/m0-runtime/m12-test2.log#L880)：514 通过，0 失败，1 项 Windows 启动器检查按平台跳过 |
| 独立 Web | [L4](../../.tmp/l4/run-lqKNEc/report.json)、[通知](../../.tmp/l5/run-dNdMHP/report.json)、[登录及额度](../../.tmp/l5/run-uDonSz/report.json) 均通过 |
| [四包固定清单](../../dist/batches/aef52d92-afe9-4506-b291-f4c2ead1fa7b/manifest.json) | SHA-256 `3937e48d4685a4b780987366f723550dbd962f420465c4efaec66234bd56e1ed`；同清单 [L4](../../.tmp/l4/run-BVj0XK/report.json) 包契约、Host 能力与 Web 通过；[L5](../../.tmp/l5/run-Axz2hY/report.json) 三套独立基线、安装、交互与清理通过。不是全组合验收。 |

### 9.3 M3 · compaction-count 0.2.0（2026-12-14）

基线 `d7583e5` 加本节同一提交的测试改动，打包时工作区未提交，文档在打包后回写。macOS arm64、Chrome、Node 26.15.0、pnpm 11.28.5、DSH 0.3.0-rc.2。M0 已迁移 locale 和 ToolCallId；本次确认四阶段计数和只读插槽无需更改，不重复注册状态，不改变交付包版本。第 6 节原先的 `compactionCount` 是简写，已按原实现更正，未改键或迁移缓存。

- 夹具从弃用的 `snapshot` 迁到 `getProjections`。RC.2 在单元停止时仍可返回旧值；验收拒绝报错、未注册、版本错误，以及单元位置、快照位置与持久日志末尾不一致。真实注册表回归：两次事务一次读取为 2；注入第二次事务开始时失败，读到的 1 只覆盖 seq 3，而非日志末尾 seq 7。Client 仍仅读取数字，不把帧数当压缩次数。
- [A4](../../.tmp/l4-compaction-count/run-iyA3RT/report.json) 使用统一的测试浏览器配置。同一隔离 home，未装插件先完成一次原生压缩；装入后重建为 1（seq 41），再压缩为 2（seq 58），重启仍为 2（seq 59）。这是 RC.2 下既有日志重建，不是跨宿主数据库升级测试。
- 四包构建检查通过；[L1–L3](../../.tmp/m3/tests.log#L881) 516 项，515 通过、0 失败、1 项 Windows 启动器按平台跳过。M3 定向 10/10。
- [固定包清单](../../dist/batches/d8c6adc3-993c-4617-af3f-9565eeb492a0/manifest.json) SHA-256 `73ff3a08e87e23a0127c11043bcde3d935c7c72f77afffbfccc9e59037c95b75`；[L4](../../.tmp/l4/run-WjPLNw/report.json) 和 [M3 L5](../../.tmp/l5/run-Vmv9J9/report.json) 通过。13 个浏览器场景覆盖真实 `/compact`、自动压力、空历史、摘要失败重试、父会话 2 次而分叉只继承 1 次、子会话独立压缩、切换刷新、相邻控件、中英文、明暗和 390 px。模型为合成适配器，未请求外部推理；Linux 未测。

### 9.4 M4 · role-agent 0.2.2（2026-12-14）

macOS arm64，Node 26.15.0、pnpm 11.28.5、DSH 0.3.0-rc.2。基线 `b0325ff` 加本节同一提交的代码与测试，打包时工作区有改动，文档在打包后回写。兼容修复升 PATCH（0.2.1 → 0.2.2）。

- **隔离**：日志采集、绑定和撤销按会话串行，防止并发回放写回已撤销的游标。重试先修复失败的解绑和准入。作用域卸载后，缓存的工具及人格回调立即失效。构建内联了注册表及部分 Cordis、LLM 类定义，未发现另建宿主服务实例；普通及保留符号链接两种导入均通过。
- **审计**：在流处理、资源释放及成长提交前复查取消状态。审计失败时保留首个错误，避免重复结束或重复刷新已结束的日志。注入前缀、最终持久化、流及关闭故障，验证逆序释放、保留预算、不推进经历；卸载时迟到的提案被拒，重开后可继续重试。
- **回归**：构建检查通过，[角色定向](../../.tmp/m4/targeted.log) 43/43，[全仓 L1–L3](../../.tmp/m4/full.log#L892) 526 通过、0 失败、1 项 Windows 启动器按平台跳过。[标准 L4](../../.tmp/l4/run-h7PZKi/report.json) 覆盖链接、场景不匹配与 tarball。
- **固定包**：[清单](../../dist/batches/2ce456f4-a848-494c-b04c-553a15852524/manifest.json) SHA-256 `f596eadf4d26615a88afeffe52615c99810d947b8e1f760007e712964b73c8ae`，[L4 role-agent-v1](../../.tmp/l4/run-4JeFe8/report.json#L40) 25 项通过。两轮合成对话触发一次反思，真实持久层回读 8 条连续事件，四项来源与原会话一致，写句柄可重开，不产生额外绑定或反思。实测切回普通预设后 RC.2 可先在查找层拒绝旧工具；反馈和更正各推进一次证据修订，更正后原文不可再读。已据此修正探针。未配置后端时召回必须报不可用，不以空结果冒充成功。

<a id="rc2-close"></a>

## 10. 归档结论与提交对账

2026-12-14，按用户确认的范围结束本轮。§9 保留实施过程与阶段性缺口；以下为最终 macOS arm64 Web 结果。报告、截图与包保存在本机，不随 Git 分发。

| 阶段 | 实现提交 |
|---|---|
| M0 工具链及前移接口 | `1f5630b32308ac91f15349c0ac2ee78db32517e7` |
| M1 notify-web | `1c709f51c54869f319c899791ee4c269617e1229` |
| M2 codex-login | `d7583e541eeb02118f10e1e5decf5b9318d417bf` |
| M3 compaction-count | `e5fcb8681964f17ff9eee3d06a1dafa36d3f149e` |
| 四包升版与版本规则 | `b0325ff07b02519cde39efa8ea962abbc594c508` |
| M4 role-agent | `f68db51bb93985ff0ebc6df9631ca2012e75c5fd` |

- **验收基线**：干净提交 `f68db51`，Node 26.15.0、pnpm 11.28.5、DSH 0.3.0-rc.2、Chrome。此前构建、L1–L3（526 通过、1 项 Windows 专属跳过）和 A4 分阶段执行，见 §9.3–9.4，未把这些结果当成最终批次重跑。
- **环境**：[test-env --suite all](../../.tmp/environment-tests/run-3Zi6nH/report.json) 42/42 通过，含冻结安装、隔离宿主、固定包及独立 profile 更新与失败恢复。此处 real 指实际运行工具链与隔离宿主，不代表真实账号测试。
- **同批四包**：[清单](../../dist/batches/353d485e-7cb9-47ed-990e-107c817e23af/manifest.json) SHA-256 `723fab6de80aaaf2b5042c0320d6d8ae43e1876fb9fcdb064200b020ced08f28`。[验证汇总](../../dist/verification/353d485e-7cb9-47ed-990e-107c817e23af/web-mac.json)：[L4](../../.tmp/l4/run-oxWTLt/report.json) 含 role-agent-v1、[L5](../../.tmp/l5/run-h8p1j2/report.json) 通知、登录、额度和压缩计数四套、[L6](../../.tmp/l6/run-BcoIaR/report.json) 四插件组合均通过。逐包重新计算 SHA-256 与清单一致。

| 插件 | 版本 | SHA-256 |
|---|---|---|
| @mbda9091/codex-login | 0.2.1 | `06c38f77a79063332b19505736e39309c401a98081ebced43e40b8432dc224f1` |
| @mbda9091/compaction-count | 0.2.1 | `b6b11fe32dc5726d2fdad78bb4100c227ff9da8942d9025772f523a417155082` |
| @mbda9091/notify-web | 3.0.1 | `6df7bbcdd24b347c3a532c5fe88e642fa8410ae449a60b7335e0be22bdc983eb` |
| @mbda9091/role-agent | 0.2.2 | `bf230a68dad15c63208b5a0c545172a31ad905520fbf919a33a64aa5b35c22cf` |

**日常使用与未测边界**：M1–M3 经单独授权安装并在重启后确认启用。M4 新版仅做隔离验证，未替换日常版本。真实系统通知与聚焦、Codex 授权与自然刷新、外部模型及 Hindsight 语义和长期成长、Linux／Windows／Desktop 未在本轮验证，不记作通过。后续实际问题另开修复，不在归档方案继续追加范围。

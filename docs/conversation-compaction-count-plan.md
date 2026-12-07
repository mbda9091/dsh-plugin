# 对话压缩次数标签方案与迭代记录

> 详细设计已就绪，待实施。用户已确认分叉继承压缩次数及本轮方向。完成标记为否。\
> 2026-12-07 更新（Asia/Shanghai）。设计基线为仓库 `8c2f38188716cf83c112e03215f95fed4786ae11`、workspace DSH `0.2.2-rc.5`。\
> 本轮为设计，暂无实现 commit 或验收基线。计划内验收均未执行。

## 1. 结论摘要

在 DSH Web 输入框下方、缓存命中率和上下文占用之间增加只读标签「压缩 N 次」。`N` 是当前对话完整历史中成功完成的摘要压缩总次数，包含分叉时继承的记录。独立插件在 Host 从日志计算次数，在 Client 通过现有状态栏 slot 显示。刷新、重新进入会话和重启后的数字都由同一份日志重建。

## 2. 范围

面向 DSH `0.2.2-rc.5` 的 Web 对话，目标平台为 Linux、macOS 和 Windows。首轮功能是一个中英文只读标签。压缩执行、自动触发阈值和对话分叉仍由 DSH 负责。插件交付包含源码、固定包能力验证和使用说明。

## 3. 现状与源码依据

- 缓存命中率是 `conversation.composer.dock` 中 `order: 1` 的 `usage` 条目，上下文占用组件紧跟在 slot 后面。内置统计条目已使用会话级 `useProjection` 读取数字，新条目可复用相同位置和接口。 [缓存条目](../node_modules/@deepseek-ai/dsh-client-ui-chat/src/client/apply.ts#L341) · [状态栏](../node_modules/@deepseek-ai/dsh-client-ui-conversation/src/client/skeleton/InputBar.tsx#L596) · [内置用量条目](../node_modules/@deepseek-ai/dsh-client-ui-chat/src/client/chat/StatsPills.tsx#L296)
- 手动和自动压缩写入同一套事件。原生实现先写 `compaction/summary` 和替换历史的 `compact-checkpoint`，随后写 `compaction/end`。`/compact` 无历史可压时也会返回命令成功，所以次数取自事务事件。 [压缩事务](../node_modules/@deepseek-ai/dsh-compaction-basic/src/region.ts#L210) · [摘要和历史替换](../node_modules/@deepseek-ai/dsh-compaction-basic/src/region.ts#L470) · [手动命令](../node_modules/@deepseek-ai/dsh-command-compact/src/index.ts#L67) · [DSH 压缩机制](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/compaction.md)
- 宿主投影支持完整日志回放、带序列位置的快照和后续更新。客户端按会话存储投影值，并忽略同一连接代次内落后的更新。 [日志回放](../node_modules/@deepseek-ai/dsh-session-projection/src/index.ts#L685) · [快照与订阅](../node_modules/@deepseek-ai/dsh-api-session-controller/src/history/controller.ts#L63) · [客户端序列处理](../node_modules/@deepseek-ai/dsh-api-session-controller/src/client/sessions/projection-store.ts#L78)

## 4. 具体方案

### 4.1 用户可见行为

| 场景 | 预期 |
| --- | --- |
| 已打开会话，投影已就绪，累计为 0 | 显示「压缩 0 次」 |
| 手动、自动或溢出恢复触发一次实际生效且正常结束的摘要压缩 | 事务结束后实时加 1。一次自动触发若完成多笔事务，每笔各加 1 |
| 摘要失败、提交前取消、历史不足、仅裁剪工具输出，或日志只有部分事务 | 数字保持原值 |
| 后续压缩替换了之前的摘要 | 早期成功次数保留，新一次完成后再加 1 |
| 分叉 | 累计从当前分支日志开头计算，包含截至实际分叉点的完整事务。分叉完成后，各分支根据自身日志独立累计 |
| 切换会话、刷新、重启或首次安装后打开旧会话 | 使用该会话的日志和最新投影值。有历史压缩记录的旧会话直接显示已累计的次数 |
| 无当前会话、切换中尚未收到投影、插件未加载或旧日志尚无法回放 | 隐藏标签。收到有效数字后显示，包括 0 |

原对话第 3 次压缩已完成，且分叉点包含那笔事务时，新分支显示「压缩 3 次」。它之后独立压缩一次就显示「压缩 4 次」。如果从更早的一条回复分叉，DSH 会以该回复所在回合的 `turn/end` 截断日志，该位置之后的压缩留在原对话。这也包括发生在该轮结束之后的手动 `/compact`。 [回复分叉入口](../node_modules/@deepseek-ai/dsh-client-ui-chat/src/client/chat/TurnTailNodeView.tsx#L64) · [分叉切点](../node_modules/@deepseek-ai/dsh-api-session-controller/src/commands.ts#L253) · [日志前缀复制](../node_modules/@deepseek-ai/dsh-session/src/fork.ts#L10)

### 4.2 Host 计数与数据合同

使用既有 `ctx.sessionProjections.register()` 注册独立的会话投影。初始化从 0 开始，消费当前 Session 的完整事件序列，包括分叉继承的前缀。每个 Session 各有一份投影状态，首次回放按事件数线性处理，实时归并每条事件使用常量空间和时间。 [注册接口](../node_modules/@deepseek-ai/dsh-session-projection/src/index.ts#L314) · [整段回放](../node_modules/@deepseek-ai/dsh-session-projection/src/index.ts#L826)

| 位置 | 拟新增字段 | 类型与职责 |
| --- | --- | --- |
| Host 投影状态 | `count` | 非负安全整数，初值为 0。完整事务正常结束时加 1 |
| Host 投影状态 | `pending` | 初值为 `null`。存在时只保存已有 DSH `CompactionId` 和阶段 `started`、`summarized` 或 `applied`。同一会话只有一笔进行中的原生压缩 |
| 会话投影传输 | `mbda9091.conversationCompactionCount` | 通过 `SessionProjectionMap` 声明的非负安全整数。`wire.view` 返回 `count`，用 `SessionProjectionSummaryExcluded` 与 `summary: false` 从会话列表载荷省略此字段。事件 ID、摘要内容和事务状态留在 Host |
| Client | `useProjection` 的返回值 | 数字表示已取得结果，`undefined` 表示暂时无值或能力未加载。直接渲染当前值 |

新投影的 `stateVersion` 取 1。状态与传输都使用宿主要求的 Zod schema。复用宿主投影缓存的版本和事件序列校验，缓存缺失、版本不符或日志回退时由宿主按需完整重放。 [投影定义](../node_modules/@deepseek-ai/dsh-session-projection/src/index.ts#L83) · [缓存恢复](../node_modules/@deepseek-ai/dsh-session-projection/src/index.ts#L685)

```mermaid
flowchart TD
  Start[收到 compaction/start] --> Pending[记录事务 ID 与 started]
  Pending --> Summary[同 ID 的 compaction/summary]
  Summary --> Replace[同 ID 的 compact-checkpoint 实际替换历史]
  Replace --> End{同 ID 的 compaction/end}
  End -->|无 error| Count[累计加 1 并清除事务]
  End -->|有 error| Drop[清除事务并保留次数]
  Pending -->|提前结束或跨越 seed 边界| Drop
  Summary -->|提前结束或跨越 seed 边界| Drop
  Replace -->|结束前跨越 seed 边界| Drop
```

- 历史替换要求 `user/message` 的来源为 `compact-checkpoint`、`surfaceOp.op` 为 `replace`，且其 `compactionId` 与当前事务一致。只有顺次见到同一事务的开始、摘要、替换和无错误结束，才在结束事件上加 1。重复结束、其他 ID 和仅完成部分阶段的记录无法增加计数。
- 遇到 `session/end-seed` 时清除尚未完成的事务，保留已累计的次数。分叉切到一笔压缩结束之前时，子会话按之前已完整结束的事务起算，之后的新事务照常计数。普通事件返回原状态引用，压缩进行中的变化也只留在 Host，因为发布的数字尚未变化。 [检查点类型](../node_modules/@deepseek-ai/dsh-compaction/src/checkpoint.ts#L19) · [压缩锁与 seed 边界](../node_modules/@deepseek-ai/dsh-compaction-basic/src/region.ts#L301)
- 成功以宿主已提交到会话日志的事件为准。DSH 可能在结束事件之后报告命令持久化异常。在线值跟随此时的会话日志，重启后以宿主最终恢复的日志为准。插件卸载时由 Cordis 释放投影，重装后可从同一原生日志恢复。 [原生提交与持久化顺序](../node_modules/@deepseek-ai/dsh-compaction-basic/src/region.ts#L232) · [投影注册生命周期](../node_modules/@deepseek-ai/dsh-session-projection/src/index.ts#L314)

### 4.3 打开会话与状态栏更新

```mermaid
sequenceDiagram
  participant UI as Web 状态栏
  participant DSH as DSH 会话控制器
  participant Fold as 插件会话投影
  UI->>DSH: 打开会话，宿主建立快照和更新订阅
  DSH->>Fold: 从日志或宿主缓存恢复当前会话次数
  Fold-->>DSH: 返回当前次数
  alt 已取得当前会话次数
    DSH-->>UI: 通过会话快照返回结果
    UI->>UI: 显示当前会话的压缩次数
  else 暂无投影值
    UI->>UI: 隐藏标签
  end
  DSH->>Fold: 按顺序提供提交的会话事件
  alt 完整压缩成功结束
    Fold-->>DSH: 返回增加后的累计值
    DSH-->>UI: 发布带事件序号的投影更新
    UI->>UI: 更新标签
  else 次数未变化
    UI->>UI: 保持当前显示
  end
```

Client 用独立 ID `compaction-count` 在 `conversation.composer.dock` 注册 `order: 2` 的列表条目。使用该 slot 的标准 `useProjection` 和 locale 的 `t`，从宿主模块表取 React。中文文案为「压缩 {count} 次」，英文使用 `1 compaction` 或 `{count} compactions`。只读文本沿用宿主次级字号、行高和 `--dsw-alias-label-tertiary`。以 390 px 窄屏验证与内置统计同排，缓存和上下文占用原有交互正常。样式限于插件自身元素，组件只订阅当前 Session 的一个数字。 [slot 标准参数](../node_modules/@deepseek-ai/dsh-client-ui-renderer/src/client/scoped-slots.tsx#L580) · [宿主统计样式](../node_modules/@deepseek-ai/dsh-client-ui-chat/src/client/chat/StatsPills.module.css#L6)

### 4.4 代码落点与交付

| 落点 | 职责 |
| --- | --- |
| 拟新增 `plugins/compaction-count/src/index.ts` | `apply` 首行调用场景守卫，依赖 `sessionProjections` 并等待投影注册完成 |
| 拟新增 `plugins/compaction-count/src/projection.ts` | 用 DSH `SessionEvent` 和 `CompactionId` 实现纯归并、状态 schema 和传输值。投影键及类型声明可由 Host 和 Client 共享 |
| 拟新增 `plugins/compaction-count/src/client/index.ts` | 通过 `window.__ModuleLoader__` 注册 Client、locale 字典和状态栏条目。`dsh.client.inject` 使用定义该 slot 的 `@deepseek-ai/dsh-client-ui-conversation`。跟随插件卸载清理 |
| 拟新增插件包清单、patch、图标、locale 和 README | 包名为 `@mbda9091/compaction-count`，patch 只 `insert` 对应 loader 行。声明 Web 和三平台，DSH 类型依赖锁定 rc.5。沿用 `build.json` 的 Host ESM 和 Client IIFE，像 `notify-web` 一样将构建期 Zod 打入 Host 产物。由 `catalog` 生成目录 |
| 拟新增 `test/src/plugins/compaction-count/`、`test/fixtures/plugins/compaction-count/` | 归并用例、Web 独立 fixture、浏览器入口和 `l4/persistence.ts` 重启验证入口。在 `test/contracts/l5-suites.v2.json` 登记 `compaction-count` 套件及能力证据 |

## 5. 里程碑

1. 先实现投影与归并用例，校对历史回放、成功结束和分叉边界。
2. 接入状态栏条目，走独立 Web profile 验证真实压缩、同排显示和会话切换。
3. 通过固定 tarball 重跑能力验证，在本文回写实现 commit、验收基线与报告。

## 6. 决策记录

- 2026-12-07，确定复用现有状态栏 slot 与宿主会话投影，以原生压缩事务为计数单位。
- 2026-12-07，用户确认从对话头部累计，包含分叉点之前的继承历史。分叉后的日志各自累加。

## 7. 风险与兼容边界

- 历史兼容以 rc.5 能还原出的正式事件为准。旧日志交由 DSH 自身迁移与回放，完整的压缩事务在首次可回放时自动纳入统计。缺少可验证结束事件的部分记录保持原计数。
- 宿主的状态栏为单行 flex，新增项目可能影响窄屏。实现先使用紧凑文案和局部样式，验收以实际元素边界和可点击区域为准。
- 新投影在首次打开旧会话时可能扫描完整日志，后续由宿主缓存和增量更新接管。验收用较长会话确认未加载的消息历史仍能纳入统计。

## 8. 验收状态

以下验收均未执行。Web 行为用一次性 profile、锁定的 DSH 与 Playwright 记录，固定包验证另记 manifest 和 tarball 摘要。

| 验收项 | 操作与预期证据 |
| --- | --- |
| A1 事务计数 | L1 回放真实类型结构的事件序列，覆盖 `0 → 1 → 2`、再次压缩覆盖旧摘要、重复结束、错配 ID、失败、无结束、工具输出裁剪与切过未结束事务。清空缓存完整回放与恢复检查点后继续回放结果一致 |
| A2 原生压缩 | L5 在真实 DSH 用本地确定性模型 fixture，分别执行原生 `/compact` 和触发 `compaction-basic` 自动压缩。fixture 仅实现模型输出与测试路由的上下文容量，测试 preset 为该路由配置可复现的压缩阈值和最近历史保留量。比对原生日志的摘要、替换、结束事件与浏览器中的 `+1`，执行无历史可压及摘要失败用例，标签值保持原值 |
| A3 分叉和切换 | L5 从父会话中第一个与第二个压缩完成点之间的回复分叉。父会话为 2 时，子会话为 1，子会话再完成一次后为 2。父端保持 2。切换到另一条为 0 的会话再返回，页面刷新后复核每条会话的数字。用宿主实际 fork 返回的 Session 和事件切点对账 |
| A4 旧会话与进程重启 | 定向持久化用例复用 `runIsolatedTest` 和 `serveAndCheck`，在同一测试 home 先用 fixture 写入一条成功压缩，再在实际停止 Host 后装入本插件并启动新进程。读取原会话的投影快照即为 1。再次压缩一次、关闭进程并重开，验证恢复后为 2。保留各次 Host 日志与投影读数 |
| A5 状态栏表现 | L5 对照无插件基线和装入插件的页面，确认只有一个标签，位于缓存命中率后、上下文占用前。覆盖中英文、明暗主题、390 px 窄屏、已建立的新会话显示 0，以及无会话或投影值不可用时隐藏。检查无 slot 崩溃、内置统计仍可操作 |
| A6 交付 | 通过 `node scripts/dev.mjs` 运行 `build --check`、`test` 和拟登记的 `l5 --suite compaction-count`。打包后对该批次运行 `verify-artifacts --manifest <清单> --suite compaction-count`，以固定包复验 A2、A3、A5，保存实际安装的版本、bundle 状态和能力证据 |

A2 用 fixture 提供摘要内容，压缩触发、事务写入、投影传输与 slot 渲染均由真实宿主执行。A4 计划在测试运行时编译后，用 `node test/.runtime/plugins/compaction-count/l4/persistence.js` 单独运行。浏览器刷新与进程重启分别取证。 [Web 测试说明](../test/README.md) · [确定性模型 fixture 示例](../test/fixtures/common/web-hello/completion.js#L12) · [隔离 Web 启停工具](../test/src/common/harness/web.ts#L83)

## 9. 实施结果与修正

2026-12-07 已按 workspace 锁定版本核对状态栏、压缩日志、分叉切点与投影传输接口。当前交付为设计文档，实施与运行验收尚未开始。

## 10. 当前未完成事项与下一步

实施从 Host 投影和 A1 开始，随后完成 Client、隔离 Web 验收及固定包对账。验收通过后在本文记录实际结果和对应 commit。

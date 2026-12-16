# Codex 原生压缩与 DSH 上下文管理初步方案（v0.1）

> 本文使命与轮次范围：在 DSH 中接入 Codex 原生压缩协议，并管理压缩后的上下文恢复；不以更换摘要模型或提示词替代原生压缩。
> 设计阶段：初步方案，待方向确认；本文说明已核实流程、职责设计与验证关口，不冻结尚未验证的宿主接口。
> 状态：草案。完成：否。
> 更新日期：2026-12-10（Asia/Shanghai；仅同步提交状态，不扩展初步方案）。
> 实现 commit：—，尚未实施。草案提交：`8735c858e86539dd8f3ea4dfb59985fab0f039dd`（已推送），不代表功能实现或验收。
> 调研基线：本仓库 `d6c854fd6d5d58a9ddbbc8090e7a81dc4cbcf256`；调研当时工作区另有通知与 CI 相关未提交改动，不属于本方案。
> 宿主基线：DSH `0.2.2-rc.5`；workspace 的 pi-ai 为 `1.4.0`，当前运行安装的 pi-ai 为 `1.6.1`，两者不混用验收结论。
> Codex 参考基线：官方提交 `57a86aa4a619b4df16421777106c529f88d16776`；未核查用户本机 Codex CLI 版本。
> 验收基线：尚未建立；本次未调用真实模型接口、安装插件或修改 profile。
> 关联文档：[仓库约定](<../AGENTS.md>)、[订阅登录方案](<codex-subscription-login-plan.md>)、[额度展示方案](<codex-quota-display-plan.md>)、[测试方案](<archive/testing-plan.md>)。

## 1. 结论摘要

1. **替换算法与协议，不替换 DSH Agent。** GPT 历史使用 OpenAI 原生加密 compaction 项；工具执行、审批、主／子 Agent、会话存储继续由 DSH 持有。
2. **建议独立插件，先证明接入条件。** 暂称 `codex-native-compaction`；不把压缩塞进登录插件，也不先复制整个 pi-ai adapter。纯插件能否覆盖持久化、计量、认证刷新与压缩仲裁，必须先验证。
3. **压缩与恢复是一体能力。** 密文、替换历史边界、当前上下文及下一请求的工具／配置必须一致，不能只在 HTTP 请求里隐藏旧消息。
4. **DSH 需要补的是通用接缝，不是另一套 GPT 摘要提示词。** 重点是原生 checkpoint 的完整回放、原生状态计量、请求前恢复及按路由唯一压缩所有权；能复用的现有接口不重造。
5. **不承诺零宿主修改，也不擅自修改宿主。** 先用公开接口做隔离验证；若缺正式扩展点，列明最小宿主能力需求，另获授权后再实现。不能用伪装文本、私有 monkey patch 或安装目录改写凑出“纯插件”。
6. 本次只交付方案。方向确认后在本文增量补详细设计；方向确认不是代码实施授权。

## 2. 范围

### 2.1 目标与现状对比

| 方面 | 当前行为 | 本轮拟议结果 |
|---|---|---|
| 压缩方式 | DSH 生成结构化文本摘要，替换较早历史 | 目标路由使用与参考 Codex 相同的 remote v2 协议，回放加密 compaction 项 |
| 执行引擎 | DSH 驱动模型、工具和审批 | 保持 DSH，不启动 Codex CLI／app-server |
| 上下文恢复 | DSH 已有若干独立补发机制 | 接入原生 checkpoint 后，下一次实际推理前统一检查其有效性和恢复时机 |
| 会话重建 | 由日志与 surface 重建模型历史 | 压缩后仍可重启、恢复和 fork，不依赖插件内存 |
| 路由隔离 | 默认压缩后端服务多个模型 | 目标路由只有原生压缩所有者，其他路由保留原行为 |
| 降级 | 原生能力尚未接入 | 不支持时明确报错，不静默改用 DSH 文本摘要冒充原生压缩 |

### 2.2 建议首轮范围

- 环境：Linux Web、普通 Node 24、仓库精确声明的开发 DSH；运行安装仅作只读调研对象，不替代 workspace 测试宿主。
- 目标：现有订阅通道对应、实际支持原生压缩的模型；不是凡名称含 GPT 就启用。
- 入口：手动压缩、正常上下文压力触发、服务端确认溢出后的有界恢复。
- 执行：匹配目标路由的主／子 Agent；混合路由不能互相接管压缩。
- 基础内容：文本与普通工具调用闭环。现有图片、附件及插件扩展内容的兼容性必须显式审计；不能静默丢弃，未支持组合应在变更历史前拒绝。
- 冷恢复：重启、恢复、同路由 fork，以及不兼容模型／账号切换的明确处理。

### 2.3 非目标与延期

不复制 Codex 全套 Agent、后台并行压缩、world-state 系统或所有保留预算；不新增 OAuth 流程、账号轮换、跨供应商密文转换和统一模型设置 UI。后台压缩晚于前台闭环；多平台、Desktop、Azure／自定义网关不因协议相似自动纳入支持。

禁用／卸载后的恢复策略属于本轮必要兼容行为，但不是“自动解密为文本”。原生压缩后的会话可能依赖对应 adapter／插件，不承诺卸载后仍可直接继续推理。

## 3. 已核实的 Codex 流程与 DSH 现状

### 3.1 Codex remote v2 实际流程

以下描述参考提交中的普通模型压缩路径，不穷举实验性窗口重置分支。

```mermaid
flowchart TD
  A[手动请求或上下文压力] --> B{provider 声明支持 remote v2?}
  B -- 否 --> L[Codex 自身 local 文本总结路径]
  B -- 是 --> C[选定历史与当前请求环境]
  C --> D[Responses input 末尾加入 compaction_trigger]
  D --> E[沿正常 provider 鉴权和流式传输请求]
  E --> F{响应完成且恰好有一个 Compaction?}
  F -- 否 --> X[不安装候选压缩历史，按错误策略结束或重试]
  F -- 是 --> G[客户端选择保留项并重建 canonical context]
  G --> H[持久安装 replacement history 与重建基线]
  H --> I[后续请求回放加密项和有效保留内容]
```

关键事实：

1. 当前 remote v2 走正常 Responses 请求，最后一个控制项是 `{"type":"compaction_trigger"}`。该项只属于本次请求，不留在后续历史。
2. 成功结果需包含恰好一个 `type: "compaction"` 项，持有 `encrypted_content`；密文必须完整保留，不能把它当可读摘要。只有压缩进度通知或 HTTP 成功，不足以提交 checkpoint。
3. 普通推理能走的 provider 鉴权由此复用；前台可沿正常 HTTP／WebSocket 传输，不要求复制 WebSocket 才能实现同一压缩协议。
4. Codex 客户端选择保留真实用户输入、hook prompt、指定保留内容及未消费输入，再重建 canonical initial context。**并非所有 user-role 消息都是真实用户请求。**
5. 普通 initial context 优先插入最后一个真实 user／agent 输入或指定保留输出之前；没有这些才回退到摘要／compaction 项之前。工具与 base instructions 也可使用请求级字段或专用 prefix，不能写死“全部放密文后面”。
6. 安装 checkpoint 后，后续推理从替换历史继续；冷恢复使用 checkpoint 加之后的有效后缀，而不是重新生成一次文本摘要。
7. 后台压缩还需保护捕获后的 live suffix、模型／账号所有权及历史版本。本轮首版不引入该并发路径。

**兼容边界：**Codex 于 2026-09-09 [删除旧 `/responses/compact` runner](<https://github.com/openai/codex/commit/1ac689cc7de0e637d35271edbbc132d1553d1767>)。公共独立 compact 端点仍存在，但不是本文对齐的当前 CLI 路径；服务端 `context_management` 阈值自动压缩也是另一种模式。Codex 的 local 文本总结是其自身回退，不是本方案对目标路由的默认回退。

官方证据：[触发与收集](<https://github.com/openai/codex/blob/57a86aa4a619b4df16421777106c529f88d16776/codex-rs/core/src/compact_remote_v2.rs>)、[请求控制项](<https://github.com/openai/codex/blob/57a86aa4a619b4df16421777106c529f88d16776/codex-rs/core/src/compact_remote_v2_attempt.rs>)、[上下文组装](<https://github.com/openai/codex/blob/57a86aa4a619b4df16421777106c529f88d16776/codex-rs/core/src/compact.rs>)、[安装](<https://github.com/openai/codex/blob/57a86aa4a619b4df16421777106c529f88d16776/codex-rs/core/src/compact_remote_v2_installation.rs>)、[冷恢复](<https://github.com/openai/codex/blob/57a86aa4a619b4df16421777106c529f88d16776/codex-rs/core/src/session/rollout_reconstruction.rs>)、[provider 能力](<https://github.com/openai/codex/blob/57a86aa4a619b4df16421777106c529f88d16776/codex-rs/model-provider/src/capabilities.rs>)。

### 3.2 DSH 已有能力及不能直接套用的地方

下列链接指向安装依赖中的本地源码，供冻结安装后复核，不是本仓库交付的源码。所列 DSH 核心文件与当前运行安装已按摘要比较相同；pi-ai 版本差异单独记录，不外推一致性。

| 能力 | 已核实事实 | 影响与依据 |
|---|---|---|
| 默认摘要 | 追加固定总结指令，最终只保留文本 | 改摘要模型不等于接入原生协议；见 [summarizer](<../node_modules/@deepseek-ai/dsh-compaction-basic/src/summarizer.ts#L144-L180>) |
| 默认 checkpoint | 摘要包装成 user 消息，执行一次 surface replacement | 不能只改 `summarize()` 就承载任意原生窗口；见 [region](<../node_modules/@deepseek-ai/dsh-compaction-basic/src/region.ts#L386-L427>)、[提交替换](<../node_modules/@deepseek-ai/dsh-compaction-basic/src/region.ts#L470-L509>) |
| 原生结果解析 | workspace pi-ai 1.4.0 的分支未接收 compaction；运行安装 1.6.1 也未发现该接收分支 | 需要原生 item 的正式入口；见 [workspace parser](<../node_modules/@earendil-works/pi-ai/dist/api/openai-responses-shared.js#L409-L474>)；1.6.1 调研行号为 422–487 |
| LLM 扩展 | 可注册 adapter，提供 response replay 状态与可扩展内容块 | 是候选基础，不证明持久化、UI 和计量全链路已支持；见 [adapter](<../node_modules/@deepseek-ai/dsh-llm/src/index.ts#L217-L223>)、[ReplayEnvelope](<../node_modules/@deepseek-ai/dsh-llm/src/types.ts#L467-L507>) |
| 历史派生 | 空内容 assistant 即使带 replayState 也不进入派生消息 | 不可仅塞 replayState 再假定会回传；见 [surface](<../node_modules/@deepseek-ai/dsh-session/src/surface.ts#L135-L142>) |
| 请求前协调 | loop 在每次尝试前协调 system、刷新 runtime context，再派生请求 | 可复用，但须使 surface 与实际输入一致；见 [请求前协调](<../node_modules/@deepseek-ai/dsh-agent-loop/src/agent.ts#L447-L485>) |
| 当前 v4 codec | 最小合成内存往返保留了未知内容块及其密文字段；不是已确认的阻断点 | 仍未证明真实 stream、落盘、replacement、fork 与 UI；见 [消息校验](<../node_modules/@deepseek-ai/dsh-session/src/index.ts#L337-L375>)、[当前格式恢复](<../node_modules/@deepseek-ai/dsh-session-format-catalog/src/current.ts#L38-L51>) |
| 原生计量 | 未知内容块按 JSON 字符长度估价；较小 provider usage 不一定成为计量基线 | 密文直接放扩展块不能得到正确有效 token；见 [结构估价](<../node_modules/@deepseek-ai/dsh-token-meter/src/estimate.ts#L21-L60>)、[usage 选取](<../node_modules/@deepseek-ai/dsh-token-meter/src/index.ts#L163-L185>) |
| 压缩所有权 | basic 的 `auto` 是全局开关，modelPolicies 没有按路由关闭项；监听器直接调用自身实现 | 替换 service 不会使旧监听器自动退出，也不能只关闭某模型溢出重试；见 [配置类型](<../node_modules/@deepseek-ai/dsh-compaction-basic/src/types.ts#L15-L50>)、[自动入口](<../node_modules/@deepseek-ai/dsh-compaction-basic/src/index.ts#L140-L257>) |

### 3.3 历史轮次不被本方案改写

[订阅登录方案](<codex-subscription-login-plan.md>) 的实现提交是 `35c4086868b68733a99b675016f06a72789bc3c5`；[额度展示方案](<codex-quota-display-plan.md>) 的实现提交是 `e9045deba953438035e54fdec560d2f40b916c69`，对账提交为 `e0086b874b8c3324020ab1f164c6125ef2d7ec5b`。本轮新增压缩能力，不把此前“不复制 adapter”的登录轮次约束改成其实现缺损，也不借用这些提交的验收证明压缩可用。

## 4. 初步设计

### 4.1 总体选择与模块职责

**建议：独立 Host 插件持有 OpenAI/Codex 专属策略；DSH 持有通用会话与执行约束。** 一个插件可同时包含协议适配与压缩后端，不要求拆成两个 bundle。

| 部分 | 负责 | 不负责／复用 |
|---|---|---|
| 既有登录插件与宿主凭证层 | 用户授权入口、凭证保存与正常刷新 | 不承担压缩策略，不把 access token 缓存当长期认证方案 |
| 原生协议接入层（拟新增） | trigger 请求、完整 item 接收与回放、路由／模型／账号绑定、正常推理协议转换 | 优先复用宿主传输与认证；若需独立 adapter，仅实现必要边界，不复制整个 pi-ai |
| 原生压缩协调层（拟新增） | 选择安全范围、触发与重试策略、候选校验、唯一所有权 | 不执行工具、不绕过审批、不直接改用户 profile |
| DSH checkpoint／surface 能力 | 持久替换、并发与取消约束、冷恢复、fork 继承 | 已有服务优先复用；原生项支持不足时才提议最小通用扩展 |
| DSH context providers | 提供当前 system、工作区规则、目录与运行事实 | 不由密文猜测最新状态，不重复保存第二份权威状态 |
| 预算与计量层 | 定价原生 checkpoint、保留尾部、恢复开销，决定是否可发下一请求 | 不把密文字节数简单除以 4，也不把未知内容当零成本 |
| 现有 Agent／tools／approval | 正常主／子 Agent 编排、工具调用与权限执行 | 不交给 Codex CLI 或模型自觉执行 |

正式路由选择分两步：隔离验证可先使用独立 provider id，避免与现有 adapter 冲突；生产接入优先沿用现有用户选择，若必须新增路由，则明确说明登录、额度标签、模型目录和已有会话的兼容影响，再确认迁移。不得静默覆盖同名 provider 或自动切换会话模型。

### 4.2 DSH 需要提供或补齐哪些能力

本表是**能力要求**，不是宣称已经存在的新 API；M1 验证后才能区分“插件即可补足”和“确需宿主修改”。

| 接缝 | 优先复用 | 若不足，DSH 最小补充方向 |
|---|---|---|
| 原生传输与身份 | 现有授权、刷新、模型元数据与正常请求链路 | 提供安全的原生请求／item 扩展入口，避免插件重造 OAuth 或偷改 pi-ai 私有对象 |
| 原生 checkpoint | 日志、surface、replay 与恢复机制 | 正式承载 opaque item、有效历史替换及版本绑定，兼容冷加载与 fork |
| 持久化兼容 | 当前 v4 对既有消息事件内扩展内容的最小往返能力 | 先验证完整生命周期，不能先认定需要新 codec；确实缺失时补正式支持，禁止未知自造必需 event |
| 原生计量 | token meter 与 provider usage | 为原生压缩状态提供可验证定价，声明适用模型与失效条件；未知成本时停止而非无限重试 |
| 请求前恢复 | system/runtime 协调与各 context provider | 将必要恢复覆盖到压缩后的第一请求，包括同一步溢出重试；不只依赖下一次 pre-step |
| 压缩仲裁 | 现有 compaction service／命令入口 | 按 agent 与最终路由选择一个 backend，统一手动、压力、换模型和溢出入口 |
| 展示与生命周期 | 现有会话查看、导出、归档与卸载机制 | 不把密文作为正文展示或截断；缺插件时明确会话依赖，禁止悄悄丢掉 checkpoint |

**不把声明新内容块当成设计完成。** 当前 codec 最小往返已有正向观察，不应把它虚列为已确认缺口；仍须验证日志落盘、重开、surface 派生、LLM 回放、fork 与 UI。通用 replay 状态也不会自动执行替换历史语义。

**已确认最需要处理的两点：**原生计量没有现成的通用扩展块定价入口；basic 不能用现有 modelPolicies 单独为某 provider 让位。详细设计应比较“宿主补通用定价与仲裁接缝”和“一个 route-aware 复合 engine 统一分派”的代价。复合 engine 仍须消除旧自动监听器，并覆盖换模型的直接调用路径；仅增加第二个 engine 或把全局 `auto` 关闭，不是完整方案。

### 4.3 压缩后上下文分层

| 内容 | 恢复原则 | 当前可复用能力与欠项 |
|---|---|---|
| 压缩前任务历史 | 使用原生项及选定保留内容，不再生成一份 DSH 文本摘要 | 新增原生回放与边界管理 |
| 当前 system／persona／工具指导 | 从本次 DSH assembly 取得，不从旧摘要提取 | 复用 loop 的 system 协调，验证压缩后指令版本有效 |
| 工作目录与 runtime context | 被移出 surface 或状态变化时恢复当前快照 | [runtime 投影](<../node_modules/@deepseek-ai/dsh-agent-loop/src/runtime-context.ts#L145-L179>) 已支持失效与去重 |
| 工作区指令 | 保留适用规则，或由当前指令服务恢复；不把已压缩副本算作仍可见的 baseline | [baseline 检查](<../node_modules/@deepseek-ai/dsh-agent-instructions/src/index.ts#L131-L153>)、[pre-step 补发](<../node_modules/@deepseek-ai/dsh-agent-instructions/src/index.ts#L330-L355>)；重试时机待补 |
| 技能目录 | 使用当前目录，不复活已失效技能 | [技能目录](<../node_modules/@deepseek-ai/dsh-tool-skill/src/index.ts#L217-L254>) 会检查可见性；不代表正文自动恢复 |
| 当前任务所需技能正文 | 需要精确执行时保留或按规则重载，不把所有加载历史全文重发 | 技能正文属于工具结果或显式注入；需单独恢复策略 |
| Todo／Goal／运行任务 | 如需精确延续，从权威投影／服务取得有界当前状态 | [Todo 状态](<../node_modules/@deepseek-ai/dsh-tool-todo/src/types.ts#L30-L46>) 是 log-only；UI 可见不等于模型可见。Goal 读取与任务继续状态需单独对接 |
| 工具与请求配置 | 使用当前有效定义与设置，保留必要工具配对 | 显式 trigger 不恢复旧 `additional_tools`；按当前 tools 重建。使用过的配置更新需按协议恢复 |
| 未消费输入与新增后缀 | 原样保留、正确排序、不重复消费 | 不把待处理用户输入或并发注入覆盖掉 |

以上重注入是确定性地恢复当前权威状态，不代表加密项必然丢失全部指令。不要从密文猜测内容是否已包含，用 source、消息身份和版本去重。

[OpenAI 指南](<https://developers.openai.com/api/docs/guides/compaction>) 明确：显式 trigger 后，旧 `additional_tools` 不由压缩项恢复；需要通过下一请求的 `tools` 或新声明提供。若用过 `configuration_update`，应在 compaction 项之后、下一用户消息之前恢复最新有效字段。普通请求字段不必被无故改造成配置更新项。

### 4.4 触发、提交与失败原则

- **触发归一：**手动、压力与确认溢出最终进入同一个原生协调层；原生路由不允许 basic 或工具结果 pruner 先偷偷改变目标历史。其他路由保持原行为。
- **请求前先界定候选：**保留工具配对、请求身份与历史版本；压缩期间输入可以排队，但不能被候选安装覆盖。
- **成功不等于可安装：**收到完整结果后，还要校验路由／账号、历史边界与候选有效性；变更并发状态使候选失效时，不提交过期结果。
- **提交不是删日志：**用正式持久化语义记录原生 checkpoint 和生效范围，shadow 旧模型历史，保留审计事实。跨事件崩溃时须可判别完成或未完成，不能宣称现有 append 自动拥有原子性。
- **恢复后再发：**补齐必要 context、工具与配置，再测完整请求。预留恢复开销，不能只判断密文比原历史短。
- **不只依赖 pre-step：**loop 的 [失败重试](<../node_modules/@deepseek-ai/dsh-agent-loop/src/agent.ts#L548-L569>) 不重跑整套 pre-step；必须覆盖同一步压缩后的第一次重试请求。
- **失败关闭：**压缩错误、取消、空结果、密文损坏或持久化失败，不以半成品替换原历史，也不静默调用 DSH 摘要；只允许有明确预算与进展证据的重试。
- **无跨供应商密文承诺：**对不兼容模型／账号的继续请求先拒绝。恢复原始历史或其他显式迁移需单独预算与用户选择，不自动解密、不把旧权限视为新授权。
- **禁用与卸载：**没有可用 native checkpoint 读取器时明确停止对应会话推理；保留数据，不因卸载自动删除或丢弃原生项。

### 4.5 方案取舍

不选“换摘要提示词／模型”，因为不是同一机制；不选“全交给 Codex CLI”，因为会改变执行与审批所有者；不选“adapter 内存缓存加 wire 裁剪”，因为冷恢复与宿主可见性会分裂。

优先争取“独立插件＋复用公开接缝”；若关键通用接缝不足，采用“独立插件＋经确认的最小宿主能力补齐”。最终是否允许宿主改动，必须在关口结论明确后再确认，不把它藏在插件安装或版本升级中。

## 5. 建议交付顺序

| 阶段 | 产出与出口 | 当前状态 |
|---|---|---|
| M1：关键接缝验证 | 证明原生 item 无损回放、日志重开／fork、可靠计量、认证刷新和单后端仲裁；明确哪些必须宿主补充 | 未实施、待方向确认及实施授权；先合成协议，真实网络另核授权 |
| M2：前台最小闭环 | 手动原生压缩后继续调用工具；第一请求的当前规则与状态正确，重启后同样成立 | 未实施，依赖 M1 通过 |
| M3：自动与兼容闭环 | 加入压力／有界溢出恢复、同一步补发、主／子 Agent、混合路由隔离及切换／卸载处理 | 未实施，依赖 M2 |
| M4：交付验收 | 在受管 Linux Web、固定包与真实账号上验证必要行为，核对实现 commit 和证据 | 未执行，依赖实现及账号授权 |

方向确认后，仍在本文补齐详细流程、时序、checkpoint 数据合同、恢复时机、配置及实际代码落点；不另建接替文档。编写详细设计与执行 M1 是不同授权。

## 6. 决策记录

| 决策 | 状态 | 理由 |
|---|---|---|
| 目标是原生压缩，不是换 DSH 摘要模型 | 用户需求已明确 | 保持本轮问题定义 |
| 保留 DSH Agent、工具、审批与日志权威 | 沿用用户目标及仓库定位 | 不改变执行安全边界 |
| 单独插件，不扩写登录插件的职责 | 提议中 | 登录／额度与上下文状态机分离 |
| 独立路由仅先用于隔离验证，不默认强制迁移 | 提议中 | 避免注册冲突与既有 UI／会话兼容变化 |
| 首版前台闭环，不复制 Codex 后台压缩 | 提议中 | 先解决重放与恢复，再引入并发候选 |
| 如公开接口不足，先确认最小宿主扩展 | 待关口结论与用户确认 | 不能承诺未经验证的纯插件方案 |

## 7. 风险与待验证前提

1. **两个安装基线的 pi-ai 不同。** DSH 核心相同不代表 transport 细节相同；开发以冻结依赖为准，不能把运行安装 1.6.1 的结果冒充 workspace 1.4.0。
2. **opaque item 承载未闭环。** 扩展内容块、codec、surface、UI、计量及缺插件恢复必须联测；M1 失败应报告所缺宿主接缝，而不是转成文本伪装。
3. **计量与压力控制。** 密文长度不等于模型 token 量；需要适配当前模型的可信 usage／预算来源和失效策略，否则容易重复压缩或溢出。
4. **认证与生产路由。** 独立 adapter 不天然继承原路由的刷新和账号绑定；验证前不承诺透明复用。独立路由还会影响现有额度标签识别。
5. **仲裁与恢复次序。** service 与监听器不能双重运行；listener 顺序、同一步重试及外部注入都可能造成少补／重复补，需要统一入口与请求前检查。
6. **恢复会再次增加输入。** 工作区规则、目录和技能内容可能较大；恢复预算与必要内容分级须在详细设计中确定，不为缩小请求删除必须遵守的规则。
7. **密文兼容与保密。** 不承诺跨账号／跨模型可迁移，不输出密文到聊天正文、错误文本或普通调试日志；证据记录摘要与长度，不保存真实授权或完整敏感对话到仓库。
8. **接口变动不等于账户可用。** 公开文档、provider capability 和模拟服务均不能证明当前订阅端点支持；真实账号测试需独立证据。

待确认的方向：是否采用“独立插件、先验证公开接缝、必要时另行确认最小宿主补充”的路线，以及 Linux Web 前台首版范围。尚不要求用户选择内部字段、类名或具体方法签名。

## 8. 验收预期与当前状态

这里只列方向级可观察结果，详细用例在方向确认后补齐。

| 必要结果 | 验证环境／证据 | 当前结果 |
|---|---|---|
| 使用真正 trigger／compaction 项而非文本摘要 | 合成 wire 证据＋授权真实模型调用；记录原生项摘要和请求行为 | 未执行 |
| 保存、重开、fork 后密文和有效历史一致 | 临时会话、正式持久化后端、哈希及重放输入对比 | 未执行 |
| 压缩后的第一推理看到当前规则、工具与任务状态 | 前台手动、压力及同一步溢出重试，检查派生输入与实际 wire | 未执行 |
| 工具执行与审批仍由 DSH 执行 | 真实 DSH 主／子 Agent、工具调用和权限场景 | 未执行 |
| 取消、损坏、并发输入与切换不产生半提交或漏输入 | 隔离故障注入，检查日志、surface 与下一请求 | 未执行 |
| 普通路由不被改变，禁用／卸载不静默丢历史 | 混合路由回归、依赖缺失恢复及固定包安装验证 | 未执行 |

未来验证遵循仓库既有 L1–L4 与固定包能力契约；只有新增 Client／设置页交互时再选相应 L5，不凭“Host-only”免除真实能力验收。测试全在受管开发或一次性 home/profile，不读写日常会话和授权。构建、合成响应和插件成功加载，不能替代真实推理与语义延续证据。

**当前结论：方案草案已编写，功能尚未实现；全部行为验收未执行，不能标记完成。**

## 9. 本次调研与方案记录

### 9.1 2026-12-07：形成独立初步方案

- 本次完成：整理参考 Codex 的 remote v2 流程、DSH 当前缺口、上下文恢复职责及关键验证关口。
- 版本核对：确认 workspace pi-ai 1.4.0 与运行安装 1.6.1 的差异；对本文使用的若干 DSH 核心源码进行摘要比较，一致结果仅覆盖这些文件。
- 只读内存探针：协作调研以合成 `user/message` 携带未知内容块，执行当前格式编码、JSON 往返、strict restore 和 finish，观察密文与嵌套内容保留。未读写用户会话或测试会话文件；此结果仅是当前 codec 的局部观察，未形成原生压缩功能或冷恢复验收证据。
- 接缝核查：明确默认密文计量、usage 基线回退与 basic 按路由让位的限制；不把当前 codec 误写成已确认阻断点。
- 历史核对：读取登录与额度方案及其相关 Git 提交，未重开或改写其当轮验收结论。
- 本次未做：代码实现、构建、计费 API 调用、插件安装、profile 修改、真实压缩验收。
- 实现 commit：不适用，本次只有方案文档变更；没有借用文档基线充当功能实现提交。

### 9.2 2026-12-10：草案提交与状态同步

用户要求整体提交推送，本文与既有 CI 草案以 `8735c858e86539dd8f3ea4dfb59985fab0f039dd` 提交并推送。只同步文档发布状态，未新增方向确认、实施授权或功能验收；§3 的技术调研仍沿用原基线，本次未重新核验宿主或官方协议。

## 10. 当前未完成事项与下一步

1. 等待用户确认整体方向、前台首版范围及宿主扩展的处理原则。
2. 方向确认后，在本文细化原生 checkpoint 合同、压缩所有权、请求前恢复和兼容／失败流程。
3. 获实施授权后执行 M1；若公开接口不足，先提交明确的宿主补充清单及其影响，不绕过关口开始复制 adapter。
4. M1 通过后再按 M2–M4 实施与验收，持续回写本文；不自动提交、推送、安装或重启日常环境。

# Codex 订阅额度展示方案与迭代记录（v0.2）

> **2026-12-17 按用户决定归档：已保留现有功能，取消后续工作。** 保留输入框周额度标签，取消独立模型选择面板及分组标题展示。真实账号额度及授权到期恢复未验收。下文面板设计仅供追溯，不再实施。
> 以下为当轮记录。原完成标记和验收范围保留，未验证项不记为通过，原待办不再执行。

> 本文使命与轮次范围：在对话输入框的当前 Codex 模型名称前展示周额度；后续由独立模型选择面板组件展示 Codex 分组标题后的同一份额度。
> 完成：否。
> 状态：待验收（输入框实现已提交并完成自动化及固定包对账，日常已更新；真实账号及完整面板仍待完成）。
> 更新日期：2026-12-05（Asia/Shanghai）。
> 完成日期：—。
> 实现 commit：`e9045deba953438035e54fdec560d2f40b916c69`，包含 codex-login 额度查询、输入框标签、Client 打包、测试和文档。
> 归档：已归档（2026-12-17）。
> 当前结论：三项审查问题均已修复，证据见 §9.4；移除加载占位的历史版本见 §9.5。重新加载保留上次显示的实现及日常同步见 §9.6，实际提交和验证对账见 §9.7。真实账号和完整面板仍未验，整份方案保持完成“否”。
> 调研基线：`4ca197f55d83640d03209a3697b5690de442f9b3`；DSH `0.2.2-rc.5`、Cordis `4.1.0`、codex-login `0.1.0`。
> 验收基线：实现 commit `e9045deba953438035e54fdec560d2f40b916c69`；自动化在同一份代码提交前执行，提交后核对未改变实现，见第 8、9 节。没有读取日常凭据或查询真实账号额度；当前日常安装记录见 §9.6。
> 关联文档：[订阅登录方案](codex-subscription-login-plan.md)、[插件说明](../../plugins/codex-login/README.md)、[测试方案](testing-plan.md)。

## 1. 结论摘要

- 两个最终位置保持不变：Codex 分组名后、输入框当前 Codex 模型名前。默认显示“周剩余 N%”，说明中显示重置与采样时间。
- 用户 2026-12-05 明确选择后续接管模型选择面板，要求单独拆组件；本轮只授权先做输入框。面板仍是待办，不能从验收中删除后声称两处已完成。
- 输入框使用现有 `conversation.input.model.label`，无需修改 DSH。通用额度组件和共享状态与登录面板分开，供后续面板复用。
- 额度由 Host 请求服务端；浏览器只接收脱敏的额度状态。有效授权经公开凭证服务只读取得，不读取凭据文件、不获取 refresh token、不写授权。
- 前稿把“不透明的通用凭据类型”进一步解释为“插件不能建立已知所有者格式的只读兼容层”，限制过重。本轮改为显式校验 pi-ai 已知格式，未知格式明确不支持。

## 2. 范围

### 2.1 两个最终展示位置

```text
模型列表（后续独立组件接管）：
OpenAI Codex    [周剩余 72%]
  模型 A
  模型 B

输入框当前模型（本轮实现）：
[周剩余 72%] 模型 A · 推理强度 ▾
```

上面的 72% 仅为显示示意。切换到其他提供方时隐藏输入框额度；选择失败时，以宿主已提交状态为准。模型行和下拉菜单当前值不重复显示周额度。

### 2.2 范围与完成定义

- 沿用 Linux Web、普通 Node 24；不扩张平台声明。保留原设置页登录能力。
- 本轮先完成输入框真实 slot、额度只读链路、缓存、异常与相应验证；不建设完整模型面板，不修改宿主源码或安装文件。
- 后续面板组件需保留搜索、分组、键盘和焦点、推理强度、当前状态、锁定及错误处理，并与宿主目录／选择协议对齐；独立实施与验收。
- 不提供绝对 token 总量估算、充值、兑换重置次数、自动换模型、模型是否可用的保证或新的 OAuth 流程。
- 额度查询遇到过期授权或 401/403，显示“授权需更新”。本插件不触发交互登录或自己刷新；由宿主正常刷新／用户重新登录后，公开凭据变更使额度重新读取。
- 输入框阶段完成须通过其必要验收并核对实现提交。整份方案仍须两处完成、真实账号对照与固定包通过后，才能标记完成“是”。

## 3. 现状与问题

### 3.1 可复用能力和限制

| 对象 | 已核对事实 | 本轮处理 |
|---|---|---|
| `plugins/codex-login/src/http.ts`、`controller.ts` | Connection 的 exact Fetch 及事件流已受认证保护，登录状态有 Host epoch | 增加独立 usage 路由，保留登录协议 |
| `dsh-client-ui-model-selection/src/client/slots.ts` | label slot 含 provider、model、placement、selected | 仅 provider.id=openai-codex 且 placement=trigger 加额度 |
| 同包 `ModelSelect.tsx` | 分组标题为普通 MenuGroup label，无标题 slot | 后续独立面板接管；当前不伪造分组标签 |
| 同包 `ModelSelect.module.css` | 窄屏可隐藏 triggerLabel | 用限定于本插件标签的样式保留额度，模型文字仍随宿主折叠；需真实窄屏验证 |
| `dsh-credentials/src/index.ts` | readRecord 能经公开服务读取固定记录；无需访问磁盘文件 | 固定读取 llm-pi-ai/openai-codex，禁止 Client 自选键 |
| `pi-ai 1.4.0` 的 auth/types 与 auth/oauth/openai-codex | 原生记录为 type=oauth，access、expires（毫秒）与 accountId 可核对 | 独立边界严格检查已知字段，未知格式不盲目强转；不读取 refresh 字段 |
| `dsh-llm-pi-ai/src/auth.ts` | grant payload 由 pi-ai 保管，刷新走凭证锁 | 插件只使用尚有效 access；所有写入与刷新继续归宿主 |

上述 DSH 源码均为本机 node_modules 中的只读调研对象，没有修改。新增格式兼容层有版本耦合，必须在升级 DSH/pi-ai 时复核，不能把通用 readRecord 当成稳定 OAuth 数据格式承诺。

### 3.2 版本与数据来源

已有登录实现 `35c4086868b68733a99b675016f06a72789bc3c5`，说明对账 `8e48445222e5e0c4aa07ceb345e506861be61066`、`4ca197f55d83640d03209a3697b5690de442f9b3`。本轮不重开或关闭登录方案的其他历史验收。

2026-12-04／05 查阅官方 Codex 源码：ChatGPT 后台 usage 由 GET `/backend-api/wham/usage` 提供。[请求实现](https://github.com/openai/codex/blob/main/codex-rs/backend-client/src/client/rate_limit_resets.rs)。窗口含 used_percent、limit_window_seconds、reset_at，可支持百分比及重置时间。[窗口类型](https://github.com/openai/codex/blob/main/codex-rs/codex-backend-openapi-models/src/models/rate_limit_window_snapshot.rs)。这属于后台接口的兼容接入，不等同公开稳定 HTTP API；真实账号可用性仍需单独验收。

## 4. 具体方案

### 4.1 组件边界

```mermaid
flowchart LR
  Credentials[宿主公开凭证服务：只读有效授权] --> Host[QuotaController：usage 请求与缓存]
  Host --> API[认证 usage 路由]
  API --> Store[共享 QuotaStore]
  Store --> Label[独立 QuotaLabel 组件]
  Label --> Trigger[输入框模型名称前]
  Label -. 后续复用 .-> Panel[独立 ModelSelectionPanel 组件]
```

| 模块 | 职责与当前安排 |
|---|---|
| `src/quota.ts` | 已知 grant 的只读兼容边界、固定目标请求、缓存合并、超时、退避、代际屏障 |
| `src/quota-protocol.ts` | 纯额度类型及窗口规范化；不依赖页面 |
| `src/client/quota-store.ts` | 页面级共享快照、订阅、可见性、事件通知、定时刷新和清理 |
| `src/client/quota-label.js` | 独立 QuotaLabel；输入框 label 适配保留模型名与 badge 的顺序及本地化 |
| `src/client/login-panel.js` | 保留设置页登录交互，独立于额度视图 |
| `src/client/index.js` | 组装两个现有入口、共享额度状态和生命周期 |
| `src/client/model-selection-panel.js` | **拟新增、后续实施**：接管 `conversation.input.model` 的完整模型面板；不得把面板逻辑堆入 QuotaLabel 或登录面板。本轮不建空实现 |
| `build.json`、package exports/files | Client 打成 classic-script `lib/client.js`，Host 继续由 tsc 生成各模块；不保留旧根 client.js |

浏览器 React 从宿主模块表取得，不 require 宿主内部 UI 包；额度组件不控制选模。后续面板通过独立适配层读宿主目录与提交选择，不复制维护会话模型事实。

### 4.2 额度读取与口径

- Host 先确认原生 keyless 路由，再调用公开 readRecord 固定键。只接受已知 grant 格式，access／accountId 禁止换行，expires 必须有效且留有请求超时时间。
- 固定 GET `https://chatgpt.com/backend-api/wham/usage`，携带 Bearer 和 ChatGPT-Account-Id；禁止重定向，不接受外部 URL／凭证键参数。
- 只输出规范化窗口与状态；限制响应体大小，错误不透传正文、账号标识、请求头或 token；不在日志或浏览器持久存储保存授权。
- 按 windowSeconds=604800 识别周窗口，不按 primary/secondary 位置猜测；缺周窗口显示未提供，其他作用域不混为公共订阅总量。
- 剩余=100-usedPercent；只接受有限的 0–100 值，异常不钳成正常满额。展示取整数向下，避免轻微消耗仍显示 100%。重置时间统一转换为毫秒并按本地时区显示。
- 服务端 ordinary allowed=false 时标注用量受限；周剩余百分比不保证所有模型或专属功能可用。

### 4.3 协议、缓存与异常

新增内部认证接口 `GET /api/codex-login/usage`，返回 epoch、generation、state、stale、可选 fetchedAt/retryAt、weekly 和 allowed；`Cache-Control: no-store`。它不改变登录 status 的原有含义。

| 情况 | 显示／处理 |
|---|---|
| 首次请求 | 没有历史结果时不渲染额度标签，保留原模型入口，不显示加载占位 |
| 重新加载／重新同步／切回 Codex | 保持上一次已完成的显示状态，收到新结果后替换；页面隐藏、暂时无订阅时仅保留内存中的脱敏快照，不持久化 |
| 有效周窗口 | 周剩余 N%；说明提供重置与采样时间 |
| 未授权／access 过期／上游 401/403 | 未登录／授权需更新，清除旧额度；由既有登录入口和宿主刷新恢复 |
| 无周窗口／未知 grant／自定义路由 | 周额度未提供／额度不受支持，不伪造 0% 或无限 |
| 网络／5xx／解析失败 | 有旧值时显示“已过期”，无旧值显示暂不可用；不泄露上游错误 |
| 429 | 尊重合法 Retry-After，冷却期间不穿透 |

Host 同代际共享一个在途请求和缓存，默认 quotaCacheMs=60000、quotaRequestTimeoutMs=10000。固定 usage 来源的限流／失败退避按账号独立保存在内存中，与视图缓存代际分开；配置变化和同账号 token 更新不清除，换账号不继承其他账号限制，切回原账号仍遵守未到期的冷却。成功请求清除本账号失败状态，读取时回收其他账号已到期的记录，卸载全部释放。失败从 30 秒退避至最多 5 分钟；读取不发起模型推理。Client 挂载时读取，可见时每 60 秒检查，聚焦及授权变更刷新；无订阅、隐藏或卸载停止调度和事件流。重置到期重新读取，不自行补成 100%。

固定凭证键、路由配置或宿主模型服务改变时，Host 清缓存、递增 generation 并取消在途读取。Client 收到既有公开 events 通知后取消旧请求并重新读取，等待期间保留上次已完成的显示状态；新结果（含未登录／授权失效）返回后替换。Host 和 Client 都拒绝迟到响应。重载由 epoch 隔离，卸载只清理资源，不删除授权。

### 4.4 UI 与兼容

精确按 provider.id 和 placement 渲染；不匹配时保留模型名、本地化 badge 及 trigger/menu/option 的原顺序。徽章按 neutral/info/success/warning 使用宿主对应主题 token，浏览器检查不同 tone 在明／暗主题中的前景和背景差异。single slot 存在贡献冲突时须诊断，不能默默覆盖其他插件贡献。

额度使用主题 token，无嵌套按钮或链接，不改选模回调。说明由 title 和可访问文本提供。限定于本插件插槽根节点的 CSS 适配宿主窄屏折叠，不读取或重排宿主 DOM。实际聚焦／触屏效果须用浏览器验收，不只做静态源码核对。

旧登录协议、原路由配置、主／子 Agent 行为保留。替换已加载 Host 代码仍需重启；本次不自动安装或操作日常 DSH。回退旧插件即撤掉额度贡献，无凭据／会话迁移。

## 5. 里程碑

| 阶段 | 出口条件 | 当前状态 |
|---|---|---|
| M1 额度只读链路 | 已知格式检查、固定 usage、认证、缓存／代际与异常验证 | 已提交，离线契约与认证验收及提交对账通过；真实账号未验 |
| M2 输入框组件 | 独立 QuotaLabel/Store，真实 slot、选模条件、主题／locale／窄屏验证 | 已提交，所列自动化和提交对账通过；待真实账号 |
| M3 完整模型面板 | 独立 ModelSelectionPanel 接管，分组后展示及原完整交互通过 | 待后续实施；本轮用户明确先做 M1/M2 |
| M4 完整交付 | 两处、真实账号额度、固定 tarball 和实现提交均可核对 | 本阶段固定包及提交对账通过；完整面板、真实账号未完成 |

## 6. 决策记录

| 日期 | 决定 | 影响 |
|---|---|---|
| 2026-12-04 | 两处共享周剩余额度，不推算绝对 token 总额 | 最终目标保留 |
| 2026-12-05 | 用户决定接管完整面板并拆独立组件，先做输入框 | 原“等宿主补分组 slot”路线不再采用；面板仍为必要待办 |
| 2026-12-05 | 在公开凭证服务上建立已知格式只读兼容层 | 修正前稿额外限制；不写授权、不实现 refresh，承担明确的 pi-ai 格式耦合 |
| 2026-12-05 | 共享缓存与 Client store，查询失败不阻断选模 | 可复用到后续面板 |

## 7. 风险与开放问题

| 问题 | 处理与边界 |
|---|---|
| grant 格式随 pi-ai 升级变化 | 严格校验并标 unsupported；升级时复核本适配，不假定 payload 是稳定通用格式 |
| access 到期时尚无推理触发宿主刷新 | 显示授权需更新；宿主刷新或重新登录后自动清缓存读取，不后台接管刷新 |
| 官方后台 usage 接口变化／账号网络限制 | 失败明示；真实账号未验证不能写在线通过 |
| single label slot 冲突及 badge 视觉保真 | 真实宿主对照，必要时记录冲突；后续完整面板仍保持扩展边界 |
| 窄屏隐藏模型文本 | 限定样式及 390px 实测；失败不得标视觉通过 |
| 退出／换账号后的旧响应 | 双侧代际屏障，延迟夹具覆盖 |
| 独立面板维护范围增大 | 单独组件与目录／提交适配；后续实施前补齐交互清单和完整回归 |

## 8. 验收状态

验收对象：实现 commit `e9045deba953438035e54fdec560d2f40b916c69`；Linux Web、Node v24.15.0、pnpm 11.28.5、DSH 0.2.2-rc.5、Playwright Chromium。当前保留上次状态版固定包批次为 `63c3f209-1912-4b34-a075-51c6d1717616`，提交前验证和提交后对账分别见 §9.6／9.7；无加载提示版、三项修复版及初版证据分别见 §9.5、§9.4、§9.2。真实账号对照与完整面板不由合成浏览器数据替代。

| 编号 | 可观察结果及验证方式 | 当前结果与边界 |
|---|---|---|
| A1 数据口径 | L3 检查窗口换位、缺窗口、0/100、异常数字及独立作用域 | 通过；合成数据 |
| A2 只读认证 | L3 固定凭证／URL／头、不写授权、返回无敏感数据；L4/L5 真实认证拒绝未登录调用 | 通过；凭据为内存替身，真实 Host 使用无 Codex 授权的临时 home |
| A3 缓存与代际 | L3 并发合并、TTL、429、旧值、退出迟到响应；Client 清理与隐藏 | 通过；增加延迟 401/403／429 清理、跨配置／token／账号的冷却与退避回归 |
| A4 输入框位置 | L5 真实选 Codex 后模型名前出现；菜单模型行不重复；切其他提供方隐藏并保留本地化 badge | 通过；真实宿主选择与 slot，额度响应合成；失败选模专项未执行，选择回调及事实仍由宿主持有 |
| A5 视觉／交互 | L5 中英文明暗、390px 窄屏、原选择器和登录回归，无 slot 崩溃 | 通过；覆盖首次无占位、失败恢复、切回 Codex 重新加载期间保留旧值与新结果替换，以及三种徽章 tone 明暗配色；辅助技术、触屏专项未执行 |
| A6 真实额度 | 隔离真实授权与同账号官方额度页相近采样时间对照；不迁移日常凭据、不触发测试推理 | 未执行；真实账号数据和自然刷新仍待验证 |
| A7 构建／固定包 | build/check/test、L4/L5、固定 tarball 和 Codex 报告完整性 | 通过；实现提交与已验代码核对一致，见 §9.7 |
| A8 完整面板 | 独立组件、分组后标签、搜索／推理强度／键盘／状态／错误与目录共享 | 未执行；后续阶段，不计为本轮输入框交付 |

输入框阶段的自动化与提交对账通过；整份方案不满足关闭条件。真实账号、后续面板仍未完成，完成保持“否”。

既有入口：`node scripts/dev.mjs build --check`、`build`、`test`、`l4`、`l5 --test-browser chromium`、`pack`、`verify-artifacts --manifest dist/batches/<批次>/manifest.json --test-browser chromium`。证据见 §9.2；报告与截图仅保存在本机临时／产物目录，可能随后续清理失效。

## 9. 实施结果与修正

### 9.1 初稿调研（2026-12-04）

按用户要求仅交付方案，核对登录代码、模型 slot、分组标题、凭证及官方 usage 源码。没有修改运行代码或操作账号。本轮文档最初建议等待宿主标题 slot 与所有者额度接口；这只是当时技术建议，后续调整见 §9.2，不作为继续实施的硬性前置。

### 9.2 用户调整路线与输入框实现（2026-12-05）

用户明确：“得接管整个面板”“单独拆个组件，文档里标记”“先做下输入框”。本次据此更新当前方案，保留两处最终目标，并实施输入框阶段。

已增加 Host 只读额度模块和规范化契约、usage 路由、缓存／超时／退避与代际清理；Client 拆出登录面板、共享 QuotaStore 和独立 QuotaLabel，并接入当前模型 label。Client 迁为 esbuild IIFE。构建入口原先对所有 build.json 都仅生成声明，现修正为仅 Host 声明打包时才跳过 Host JS 编译，支持本次 Client-only bundle。

真实账号没有读取或调用；不升级 DSH、不处理 stash、不安装日常或提交／推送。实现 commit：未提交。

实际验证与证据：

- `build --check`、`build` 通过。最终 Client／Host 由当前源码构建，未手改 lib；最终打包再次构建并检查源码／产物指纹。只读逐语句对照确认迁出的登录面板与原入口行为一致。
- `node scripts/dev.mjs test`：360 项，359 passed、1 skipped、0 failed，日志 `.tmp/codex-quota-test.log`，新增额度测试 7 项。首次沙箱运行的 4 项端口测试因 listen EPERM 失败，沙箱外重跑通过。随后仅调整 Client 样式、浏览器检查和离线模型目录，由最终 L5／固定包覆盖，不将旧测试声称为后续真实账号验证。
- 源码 L4：`.tmp/l4/run-ZemJV0/report.json` 通过；源码 L5：`.tmp/l5/run-rTIEAQ/report.json` 通过，Codex fixture 的 9 项检查齐全。类型日志 `.tmp/codex-quota-check.log`，L4/L5 摘要日志 `.tmp/codex-quota-l4.log`、`.tmp/codex-quota-l5.log`。
- 固定包：`dist/batches/afdea448-c70b-4beb-b4f3-5ea46102e781/manifest.json`，Codex tarball SHA-256 为 `b331c5be1af9f78acc89d1168c0cf11ff887b5d80bceda0ec7f7ab121cc86d5e`。`dist/verification/afdea448-c70b-4beb-b4f3-5ea46102e781/web-linux.json` 为 passed；对应固定包 L4 `.tmp/l4/run-M1ZRm3/report.json`、L5 `.tmp/l5/run-NfazUy/report.json` 均通过，日志 `.tmp/codex-quota-pack.log`、`.tmp/codex-quota-artifacts.log`。额外 browser 检查继续使用原 Codex 报告门禁，缺少额度项目不能标完整通过。
- 固定包截图位于 `.tmp/l5/run-NfazUy/artifacts/codex-fixture/`：`quota-light-zh.png`、`quota-dark-en.png`、`quota-narrow.png` 等。已经查看浅色中文与窄屏截图；72% 为合成响应，不是用户账号的实际额度。
- 发现并修复窄屏父标签被宿主折叠的问题：限定样式穿过 inline slot 的包装 span，仅保留额度可见；本插件模型文字仍按宿主折叠。失败现场 `.tmp/l5/run-XoG5Mq/`，修复后主题／语言／窄屏及固定包均通过。
- 首次事件订阅会清旧快照并重读，浏览器断言已等待稳定说明，失败记录 `.tmp/l5/run-FLBg0E/`。非 Codex 切换检查最初缺少离线提供方目录，已为 web-hello 的可控适配器补充 listModels／本地化徽章，不调用外部模型。
- 两次中间 L5 在既有通知场景出现宿主 API 401，未放宽错误门禁；报告 `.tmp/l5/run-zPOOTL/`、`.tmp/l5/run-LhNJ0G/` 保留，原因未专项定位。后续完整源码和固定包 L5 均通过，不以失败场次冒充通过。
- 按 code-review-and-quality 做初步自查，当时未发现剩余确定阻塞；后续独立审查发现三处问题并获授权修复，见 §9.4。本条保留初步自查的历史边界，不作为当前无缺陷的保证。周窗口条件的临时副本变异会使定向测试失败，证据 `.tmp/codex-quota-mutation/result.log`；原源码和构建输出未被变异覆盖。

本次只把自动化通过写入结果；未用真实账号读取额度，没有实施完整面板，没有提交、推送或安装日常。文档收尾晚于固定包，运行源码没有在固定包验收后再修改。

### 9.3 日常安装（2026-12-05）

用户要求“安装到日常，我看看效果”。只选择 `@mbda9091/codex-login`，目标为当前 Node 全局普通 DSH 0.2.2-rc.5、`<home>/profiles/mbda9091-lab`、Linux Web；没有选择开发 home 或更新其他插件。

执行 `node scripts/install.mjs install --profile mbda9091-lab --only @mbda9091/codex-login`。预检通过；因文档收尾使源码快照变化，安装器按既有策略重新构建／打包，批次 `830b369e-64fa-4717-83d0-ff783d14fd80`。Codex tarball SHA-256 仍为 `b331c5be1af9f78acc89d1168c0cf11ff887b5d80bceda0ec7f7ab121cc86d5e`，与此前固定包验收对象完全一致；另核对 44 个运行时／元数据文件摘要一致，没有重复运行同包功能验收。

安装结果 installed、stage=complete、bundle=registered、warnings 为空；其他包 skipped。安装回执 `dist/consumption/run-bnf4XE/report.json`，日志 `.tmp/codex-quota-daily-install.log`，归档和持久回执沿用安装器默认目录。后续 status 加本次 manifest 确认实际安装文件与 bundle 匹配，已有本插件配置保留。

未启动、停止或重启日常 DSH，未迁移开发凭据，也未发起真实额度／模型请求。运行 row／loaded 仍 unconfirmed，capability 为 unverified。需要用户重启 DSH、刷新页面后在 Codex 模型下观察；安装成功不计为真实账号额度或视觉验收通过。代码未提交，整份方案完成仍为“否”。

### 9.4 代码审查问题修复（2026-12-05）

用户要求统一修复审查发现的两项 P2 和一项 P3。本轮在已有未提交改动上继续，不提交或推送，也不实施完整模型面板。

- 在旧 401/403 响应取消完成后、写入授权状态和缓存期限前补请求代际检查；测试覆盖旧请求取消被挂起、新账号成功读取、旧请求随后完成的两种状态码。
- 将固定来源的账号冷却与 nextRead 视图缓存分开。非成功 HTTP 响应在首次等待清理前登记冷却，防止配置更新抢在登记前触发重试；清理结束后仍检查代际，异常清理不重复递增失败计数。回归覆盖无关配置失效、同账号 token 更新、切到其他账号再切回、延迟清理，以及失败退避计数不被视图刷新清零。
- 提取 typed model-badge 样式映射，四种 tone 使用宿主主题 token；扩展离线模型夹具和真实浏览器色彩断言，不只检查徽章文字。
- 新增用例在旧实现上复现三项失败，日志 `.tmp/codex-quota-fix-before.log`；修复后定向测试 12 项通过（含旧 429 响应清理期间配置失效的窄窗口），日志 `.tmp/codex-quota-fix-focused.log`。独立复核确认三项均已修正，无新增发现。整体与固定包验证结果如下。

最终结果与交付：

- 类型／构建通过，日志 `.tmp/codex-quota-fix-check.log`、`.tmp/codex-quota-fix-build.log`。最终 L1–L3 为 365 项、364 passed、1 skipped、0 failed，日志 `.tmp/codex-quota-fix-test.log`；12 项额度定向测试日志 `.tmp/codex-quota-fix-focused.log`。延迟 429 清理用例在首次修复上仍失败，日志 `.tmp/codex-quota-fix-retry-race-before.log`，补齐登记时机后通过。
- 固定包批次 `fb943cc4-4747-473d-9d42-2bb5f62aba45`，Codex tarball SHA-256 为 `3045a927defe29caa6d9637a18c7680f653ecf7b8d3a4ec5476dcc5bb5bc4782`。`dist/verification/fb943cc4-4747-473d-9d42-2bb5f62aba45/web-linux.json` 为 passed，包含 L4 `.tmp/l4/run-MIW2OT/report.json` 和 L5 `.tmp/l5/run-rYGqsR/report.json`；Codex 浏览器门禁共 10 项。日志 `.tmp/codex-quota-fix-pack.log`、`.tmp/codex-quota-fix-artifacts.log`。
- 颜色截图位于 `.tmp/l5/run-rYGqsR/artifacts/codex-fixture/model-badge-tones-light.png`、`model-badge-tones-dark.png`，已查看暗色截图，信息／成功／警告的前景和背景均明确区分。其余输入框、locale、窄屏、登录与清理回归保留。
- 沿用用户此前的日常安装授权，仅更新 `mbda9091-lab` 的 `@mbda9091/codex-login`。安装输出 reuse-tarball，直接复用上述验收包，没有重新构建；回执 `dist/consumption/run-2Lp9BL/report.json` 为 installed、bundle=registered、warnings 为空，其他插件未选择。日志 `.tmp/codex-quota-fix-daily-install.log`；随后 status 加此 manifest 确认实际安装文件和 bundle 一致。
- 未启动／停止／重启日常 DSH，运行加载仍 unconfirmed，能力 unverified；需用户重启并刷新页面。没有操作真实账号授权或查询实际额度。

实现 commit：未提交。三项修复的自动化和交付已完成；真实账号、完整面板和提交对账仍在原有边界内，不据此关闭整份方案。

### 9.5 移除输入框加载提示（2026-12-05）

用户要求删除“额度加载中”状态，避免短暂文案闪烁。界面在尚无结果或内部 loading 期间不渲染额度标签，保持订阅和正常选模；中英文加载文案移除。真实错误仍有提示，缓存失效时继续清除旧账号数据，不为避免闪烁而展示失效账号额度。

只修改 Client 呈现及浏览器回归；内部并发／传输状态不改。新增阻塞首个额度响应的真实 slot 检查：等待时无占位、模型入口正常；首次失败仍显示暂不可用，随后恢复正常额度。

验证与交付结果：

- 类型检查、JS 语法和打包通过；日志 `.tmp/codex-quota-silent-check.log`、`.tmp/codex-quota-silent-pack.log`。与 §9.4 已验包逐文件比较，仅 `lib/client.js` 和对应 source map 改变，Host 文件完全一致，证据 `.tmp/codex-quota-silent-host-comparison.json`；未重复执行无关的完整 L1–L3，复用 §9.4 的 Host 回归证据。
- 固定包批次 `a6461abd-38cb-47ec-99e1-506a233b5af5`，Codex tarball SHA-256 `0381d2695ac16bfaa461c1786e118a33127cf79ff7388d2c0b2524f205846462`。`dist/verification/a6461abd-38cb-47ec-99e1-506a233b5af5/web-linux.json` 为 passed；L4 `.tmp/l4/run-5NYIlr/report.json`、L5 `.tmp/l5/run-effb0X/report.json` 均通过。Codex 11 项浏览器检查包含 `composer-quota-silent-loading-and-error-recovery`，日志 `.tmp/codex-quota-silent-artifacts.log`。
- 日常 `mbda9091-lab` 仅更新 codex-login，直接 reuse-tarball；安装回执 `dist/consumption/run-PmGhCh/report.json` 为 installed、bundle=registered、warnings 为空，随后 status 加此 manifest 校验文件和 bundle 一致。安装日志 `.tmp/codex-quota-silent-daily-install.log`。没有启动／停止／重启日常 DSH，加载和真实账号效果仍待用户观察。

界面基础状态现为 6 种，另保留“已过期”“订阅用量受限”附加提示；内部传输仍可表达 loading，组件对此不渲染占位。代码未提交，整份方案完成仍为“否”。

### 9.6 重新加载期间保留上次状态（2026-12-05）

用户澄清：额度重新加载时应保持上一次显示，不应把额度 UI 隐藏。Client 不再在公开事件通知、页面隐藏、最后一个组件取消订阅时清空内存快照；切回 Codex 时先显示原状态，再读取新结果。中间 loading 响应不替换已完成结果；首次无历史结果仍不显示占位。确认未登录／授权失效的完成响应会替换旧额度，代际保护继续拒绝迟到结果。与 §9.5 的清空行为相比，这是本轮明确授权的展示语义调整，Host 缓存与凭证行为没有改变。

- 类型检查、构建、打包、JS 语法、diff 检查通过。L1–L3 共 366 项：365 通过、1 跳过、0 失败；日志 `.tmp/codex-quota-retain-test.log`。额度定向 13 项通过，覆盖通知刷新等待、隐藏／切换后重订阅、中间 loading，以及确认退出后拒绝迟到旧值。首次沙箱运行受本地端口限制失败，按相同入口重跑通过。
- 固定包批次 `63c3f209-1912-4b34-a075-51c6d1717616`，Codex tarball SHA-256 `86e76d4a600abfa0d7bcc15c3bcf3f84ebf01ccc5a8140235f170fb89959815d`。`dist/verification/63c3f209-1912-4b34-a075-51c6d1717616/web-linux.json` 为 passed；L4 `.tmp/l4/run-zbd1PX/report.json`、L5 `.tmp/l5/run-rwhJqm/report.json` 均通过；日志 `.tmp/codex-quota-retain-artifacts.log`。新增浏览器检查 `composer-quota-retains-last-state-while-reloading`：切走再切回 Codex，阻塞响应期间仍显示 72%，新结果返回后改为 61%。Codex 共 12 项浏览器检查通过，明暗截图位于 `.tmp/l5/run-rwhJqm/artifacts/codex-fixture/`。
- 日常 `mbda9091-lab` 仅更新 codex-login，复用同一已验 tarball；回执 `dist/consumption/run-NOWJ61/report.json` 为 installed、bundle=registered、warnings 为空，status 加当前 manifest 核对文件和 bundle 一致。日志 `.tmp/codex-quota-retain-daily-install.log`、`.tmp/codex-quota-retain-daily-status.log`。

没有启动／停止／重启日常 DSH；加载和实际账号效果待用户重启并刷新页面观察。未读日常凭据或查询真实账号额度。代码未提交，整份方案完成仍为“否”。

### 9.7 实现提交与验证对账（2026-12-05）

用户确认本轮审查结论后授权提交并推送。实现提交为 `e9045deba953438035e54fdec560d2f40b916c69`（`feat(codex-login): show weekly subscription quota in composer`）。提交包含已审查的源码、测试、打包入口和文档，无 lib/dist/临时文件；仓库 pre-commit 扫描 22 个文本文件，0 findings。

提交前最后一次审查复跑额度定向 13 项全通过；在临时副本反转 loading 发布条件，2 项回归测试按预期失败，随后恢复副本，业务源码未修改。独立审查无新增发现。当前编译的 Client store 与源代码重新编译结果一致，运行文件与 §9.6 固定包清单一致；L4/L5 报告均为 passed。提交后工作区干净，确认实现未改变；本次仅补实际 SHA 和对账文档，不重跑无代码变化的完整验收，也不改写固定包原始清单。

§9.2–9.6 的“未提交”等说明保留为当时记录。输入框交付已提交，真实账号和独立模型面板仍待验证／实施，整份方案不关闭。

## 10. 当轮未完成事项（归档后不再跟进）

1. 输入框阶段的自动化、真实 slot、固定包和实现提交核对已完成；仍需真实账号验证，不重复建设已通过部分。
2. 真实账号额度及授权到期恢复待隔离环境验证；合成结果只证明 UI／协议，不宣称在线可用。
3. 后续单独实施 ModelSelectionPanel，复用 QuotaLabel/Store，完成分组标题入口和原完整面板交互。
4. 真实账号与完整面板验收通过后再判断完成；当前整份方案完成“否”。

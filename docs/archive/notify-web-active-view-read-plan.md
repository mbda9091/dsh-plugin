# notify-web 前台可读完成确认修正（v0.1）

> 完成：是。状态：已完成。更新日期：2026-12-07（Asia/Shanghai）。完成日期：2026-12-07。归档：已归档。
> 本轮使命：修正“切到其他应用、会话仍在浏览器主视图”时完成通知被提前确认的问题。
> 实现 commit：`d84741a9f57de0a7c2676e49b66154fdc50ee0ee`。实现前基线：`d6c854fd6d5d58a9ddbbc8090e7a81dc4cbcf256`，notify-web 2.3.2／DSH 0.2.2-rc.5；本轮交付 2.3.3。
> 当前结论：2.3.3 已按用户最终确认的验证边界验收并提交，必要项无欠项。独立复审 0 Required；全量 494／493 pass／1 既有 skip。Windows Edge 已确认后台通知、点击返回 QA-A、直接返回自动撤回；其余细分 OS 场景未单独实测，不冒称通过。仅 commit，未 push／更新日常。
> 关联：[v0.7 当轮已完成方案](<../notify-web-read-dismiss-plan.md>)。本轮改变完成自动已读的条件，不撤销旧轮次按当时合同完成的事实。

## 1. 结论摘要

用户已重启并刷新全部页面；完成时切到其他应用窗口，A 仍是浏览器内主会话。2.3.2 把原生 `retainedBy.mainView > 0` 直接当已读并跨页共享，因而不发通知。SDK 自身的页内 completionUnread 也不看窗口焦点，没有更窄的 public attention 可直接复用。

用户在明确知悉会改变旧“不看焦点”约定后授权本轮：**只有原生主视图＋页面可见＋文档有焦点才自动确认完成**。这是插件自己的新阅读策略，不声称等同原生圆点；不修改宿主、圆点、问题 UI 或 SDK。

## 2. 范围与完成条件

- 切其他应用、浏览器后台标签或最小化时，不因主视图常驻而自动 ACK；按原完成 gate 和单 leader 正常发送。
- 返回可见且获焦的对应会话时，确认读到的完成 sourceSeq 并跨页精确撤回；前台原地完成仍可直接已读而不弹。
- 提问／审批的查看、隐藏、实际终态和显式通知点击确认保持原行为；点击仍先确认后导航，不受页面阅读资格限制。
- 不增加停留、滚动、定时器、轮询、焦点广播协议、阅读 RPC、配置模式、依赖或新生产模块。
- 必要自动检查、独立审查、受影响固定包与新规则实机补验通过，提交与证据可核对后才完成。本次不自动扩大到日常重新安装／重启或 push。

## 3. 事实基线

- 基线 2.3.2 的[完成入口](<../../plugins/notify-web/src/client/index.ts>)在 `observeCandidate` 为真时直接返回。
- 基线 d6c854f 的[UI 观察模块](<../../plugins/notify-web/src/client/ui-observer.ts>)只看 mainView，进入、事件追加及候选三条路径都可写 ACK；本轮必须一起收窄，不能只修候选入口。当前链接指工作树实现，不把旧行号当最终代码位置。
- 已核 rc.5 workspace navigation 的 mainView 引用只随导航／清空等释放；失焦／隐藏不会释放。原生 ui-session 的 completionUnread 亦只看 mainView。
- v0.7 实机覆盖了 A→B 切会话和冷点击，却未覆盖“会话仍开着、切其他应用”的需求差异；该覆盖缺口不以旧包观察代替本轮新规则实测。

## 4. 最小实施合同

### 4.1 模块与字段

复用 [UI 观察模块](<../../plugins/notify-web/src/client/ui-observer.ts>)和 [Client 入口](<../../plugins/notify-web/src/client/index.ts>)，无新生产模块。首版 `MainViewPorts.pageReadability` 为必选本地对象，包含以下两个方法，不属于 SSE／Peer 数据字段：

```ts
interface PageReadabilityPorts {
  isPageReadable(): boolean;
  subscribePageReadability(listener: () => void): () => void;
}
```

真实浏览器端即时读取 `document.visibilityState === 'visible' && document.hasFocus()`；监听 window focus／blur 与 document visibilitychange，返回统一 disposer。测试通过显式端口或真实 DOM fixture 提供事实；生产不可用时不得静默降级为 true。SDK mainView 继续来自 public Sessions，不用私有 current／DOM 选择器猜会话。

SSE／Peer／Worker、ID、ACK、namespace 均保持协议 4 原字段；不传焦点状态，不新建存储，不增 Config、默认值或运行时依赖。包版本 2.3.2→2.3.3；原生验收入口若有固定版本常量需对应更新。

### 4.2 流程与异步守护

1. 统一读取资格为 public mainView 正值且页面可读；所有自动确认入口均应用同一资格，不仅 `showTurnEnd`。
2. 初始进入、append／replace／prepend、候选确认、异步 native inventory 返回前均守护当前资格。普通尾部、transient／settle 不升级为完成。
3. 失焦／隐藏即停止自动读取；已同步读到并开始确认的 sourceSeq 不因随后失焦撤销。晚到回调不得替失焦页面确认新完成。
4. focus／visibility 恢复时重新对账已有事件窗口、已知候选及持久通知库存；即便会话没切换也能撤回。重复浏览器事件幂等，不引固定延时、节流状态机或重复生命周期。
5. 任一真正可读的非 leader 页也可写原共享 ACK，leader 精确 close；后台常驻 A 的另一页不得代读。跨会话与未来 seq 不误清。
6. dispose 清除浏览器监听、Sessions 监听和窗口订阅；显式通知点击仍走现有确认／readiness／导航，不加前台资格门槛。

```mermaid
flowchart TD
  E["完成候选 / 窗口持久完成 / 库存回调"] --> G{"mainView > 0<br/>且 visible 且 hasFocus?"}
  G -->|是| A["原共享 completion max ACK"]
  A --> C["按会话 / sourceSeq 关闭通知"]
  G -->|否| N["不自动 ACK；原 Host gate / leader 正常投递"]
  F["focus / visibility 恢复"] --> S["重新扫描当前 mainView 的窗口 / 候选 / 库存"]
  S --> G
  K["显式通知点击"] --> X["原点击 ACK / readiness / 导航；不经自动资格"]
```

```mermaid
sequenceDiagram
  participant P as 当前页面
  participant S as Host SSE / public Sessions
  participant O as mainView Observer
  participant A as 原共享 ACK
  participant L as 通知 Leader / Worker
  P->>O: blur / hidden；即时资格为 false
  S->>O: 完成候选 / 持久完成窗口事件
  Note over O,A: 不自动写 ACK
  L->>L: 原完成 gate 通过且未被确认后只投递一次
  P->>O: focus / visible；重新检查资格
  O->>O: rescan 当前 mainView（不要求导航）
  O->>A: confirmCompletion(sessionId, sourceSeq)
  A-->>L: 原协议 4 的 max ACK / Peer 对账
  L->>L: 精确撤回该会话已确认完成
  Note over O,A: 库存 await 返回时再检查资格；失焦晚回调不代读
```

### 4.3 迁移与限制

升级仍须 Host 重启＋所有页刷新，不假设新 Client 已运行。已由 2.3.2 过宽规则持久确认的旧 seq 不自动补发；不清 namespace／ACK，不复活历史完成，验证使用新回合。README 应明确通知阅读现与原生圆点不同，仍无跨浏览器／跨设备保证，缺 Web Locks 兼容继续暂缓。

## 5. 分工与阶段

| 阶段 | 责任与出口 | 当前状态 |
|---|---|---|
| S1 实现 | 主细化合同；DeepSeek Flash／max 写生产／测试／插件 README，先证旧行为失败再修正，必要检查通过 | 已实现，494 项检查及双浏览器实际回归通过 |
| S2 独立审查 | 同 GPT-6.1-Sol／high 调用 code-review-and-quality，多轴审查；Required 给具体步骤／字段，由原作者修复验证，再由同审查者复审 | 通过；R1–R3 全关闭，0 Critical／0 Required |
| S3 主验收提交 | 主核冻结源码／最终 diff、必要复跑、固定包与实机证据，回写并提交；不混入无关改动 | 已完成：约定范围验收通过，14 个代码／测试指纹与已审候选相符；实现提交 d84741a，安全扫描 11 文件／0 findings |

## 6. 决策与风险

2026-12-07 用户明确“按这个修一下”，所指是主视图＋visible＋focus 新约定；不是恢复旧 mainView-only。主负责方案／状态／集成，生产和正式测试交原 DeepSeek 作者，质量审查交原 GPT。

浏览器自动化中的 focus 不等于外部应用真实焦点。不得伪造 `hasFocus`／visibility 再声称真实浏览器通过；模拟端口只算 L3。浏览器无法自动证明 visible-but-blurred 时如实记录，必须由 Windows Edge 切其他应用补实机项，不把后台标签场景冒充外部应用。

**浏览器验证边界澄清（2026-12-07，返修前已向用户说明）**：Firefox 157.0／Playwright build v1555 在无 DISPLAY 的四组 launch prefs（默认、关闭 focusmanager.testmode、关闭 layout.testing.top-level-always-active、两者关闭）下，双页 native getter 始终 visible／focus=true；bringToFront／window.blur／window.focus 均未产生阴性状态。未覆盖 DOM 或修改全局配置。完整 Chromium 新 headless 已独立产生真实 blur／restore。不能继续据此强求 Firefox 阴性场景，也不能用其 true 状态假报失焦通过。

经同一独立审查者认可，将全部 Chromium 焦点／恢复／去重断言整合到已有 `mainview-completion-retract`，公共受信清单恢复原 14 名称并同步样本；不删 Chromium 断言、不改通用 validator、不引 Xvfb／能力框架。Firefox 保原合法 CLI 和实际前台 SDK 阅读检查；额外证据须明确 `status: 'not-executed'`、原因、实际 browser/version、未执行的 blur／restore 场景，不新增报告 schema。Firefox 的 14 checks 通过仅指执行断言通过，不表示新焦点合同在 Firefox 完整验收，固定包汇总也须保留这条边界。本轮新规则完整认证依赖 Chromium 自动化／L3＋Windows Edge 人工；其他浏览器的原生失焦认证不纳入本轮必要完成项，生产支持不删除。

**最终人工范围决定（2026-12-07）**：在后台通知、点击返回及不点击通知直接返回撤回均已得到用户确认后，用户质疑是否要重复测后台。主明确建议不再增加人工步骤，标签隐藏等细分场景按自动证据记录、不冒称已实机；用户回应“提交吧”，据此授权收尾提交。此决定调整本轮必要人工取样，不删除隐藏／焦点产品能力或自动断言。单独标签隐藏、最小化、新包 OS 刷新不复活及 Firefox 原生焦点不再列为本轮必须追加的人工作业，均如实记未单独实机；不把旧 2.3.2 观察说成新包通过。

## 7. 验收状态

| 项 | 可观察结果与验证方式 | 当前结果 |
|---|---|---|
| R1 正在看 | mainView＋visible＋focus 时原地完成直接确认；L3 和真实 SDK L5 | 通过：L3／最终无 DISPLAY Chromium 原生焦点 |
| R2 窗口失焦 | visible 但无 focus 的 A 不自动确认，完成能投递；L3 矩阵＋Windows Edge 后台窗口实测 | 通过：L3／原生 Chromium flags＋用户确认 Edge 切其它窗口后系统通知出现；Edge 当时 DOM flags 未自动采集 |
| R3 页面隐藏 | hidden 时无论 focus 值都不确认；后台隐藏／恢复使用同一资格；按第 6 节最终边界验收 | 通过（自动矩阵）；独立 hidden 标签页 OS 未执行，用户确认不追加人工，不宣称已实机 |
| R4 恢复阅读 | 无会话切换，仅重新获焦／可见即可撤回已有完成；重复事件不重弹；L3＋L5＋OS | 通过：自动回归＋用户按不点通知直接回 QA-A／Win+N 检查后答“没了” |
| R5 全入口竞态 | initial／候选／append／replace／prepend／延迟库存均同一资格，blur 先于晚回调时不 ACK；恢复后仍可确认 | 通过：L3＋三条独立生产变异，最终函数体未变可复用 |
| R6 多页精确 | 后台 A 不代读；可读非 leader 页撤 leader 通知；不跨会话／未来 seq | 通过：最终 L3／L5 原精确断言保留 |
| R7 无回归清理 | 显式点击在失焦／cold-ready 时仍确认，questions／approvals hide／终态不变；dispose 无残留回调；L3 与现有 L5／L6 | 通过：最终自动回归、诊断 gate 及其晚关闭反例验证 |
| R8 固定包与系统 | build --check、全量 test、固定 L4／notify L5／L6及 cleanup；固定 SHA 的 Edge 通知／返回闭环，其他 OS 细分按第 6 节边界 | 通过（约定范围）：自动与固定验收、Edge 通知／自动撤回；新包 OS 刷新不复活未单独重复，保留自动证据；临时服务正常关闭 |

只改 Client 阅读策略，不为本轮无关变化重复全环境 CI42；必要固定包与通知／互操作回归不得省略。现有 harness／受信清单需要同步时最小追加，不放宽断言／validator。旧行为真实变异应杀死新增 R2／R4／R5 断言并恢复。

## 8. 实施结果与修正

2026-12-07：主核源码与 SDK，记录用户场景及授权；作者在原模块加入本地 pageReadability 端口和全入口资格守护，focus／visibility 恢复 rescan，显式点击不受限制；版本改为 2.3.3，未改 Host／Worker／协议／Config／依赖。内部只用一次性 profile、合成会话及已有锁／清理，日常仍保留已安装 2.3.2。

首版作者 build --check／full test：485 项中 484 pass、1 既有 skip；新增及通知定向 316/316。作者记录旧行为先失败与 mainView-only 变异杀死，恢复后复绿；主尚未把作者声明记成自己执行的变异。固定批次 `3c22a425-7f58-4fe9-8373-f7e02d9a5976`，[manifest](<../../dist/batches/3c22a425-7f58-4fe9-8373-f7e02d9a5976/manifest.json>) SHA `af5ebefdf91a6656d289d916e5074d5ba88eb024f78a86cd0cb2557e40490076`，owner tarball SHA `18010cb8e53752aa10a3a8b78adab219b83a202a9975454f7a0569b271869889`。作者 [L4](<../../.tmp/l4/run-z3vsdg/report.json>)／[15 项 L5](<../../.tmp/l5/run-gS6qgI/report.json>)／[L6](<../../.tmp/l6/run-DuMKpo/report.json>)和 cleanup 通过。新增[浏览器观察](<../../.tmp/l5/run-gS6qgI/suites/notify-web/run-nVVByk/artifacts/fixture/active-view-focus-read/active-view-focus.json>)确有 visible＋focus=false、无预写 ACK，返回 focus 后 close；该首版用有界面完整 Chromium，不能外推无图形 CI 或 Windows OS。

主独立 build --check／full test 同为 485／484／1 skip，job `bash-ba77beace286424f` 已 collect；后续 fixed verify 在预检拒绝旧批次，未运行其 L4/L5/L6。已逐字段核对 source SHA／commit／dirty 都相同，唯 `dist/build-generation` 不同；这是 test 自动重建导致严格 pack provenance 过期，不绕过 guard，须在最后重建后重新 pack 再 verify。

独立候选为 `077b1871310af45b277fb6dc734f122fc3a41d3b`（隔离 clone，14 指纹＋不含 CI 的索引），不属正式实现提交。GPT 已确认 Required：无条件 headed launch 使无 DISPLAY Linux CI 失败，且硬断言非 Firefox 破坏既有 browser 参数。已实际去除 DISPLAY 复现，不以本机 WSLg 的通过推断 CI。审查者另用已准备的完整 Chromium 新 headless 原生取得 visible-but-blurred，未伪造 DOM／引 Xvfb；当时继续等待完整审查与修法，后续结果如下。首版部分自动证据不据此认定 hidden 真实浏览器及 Windows OS 通过。

首轮返修候选 `2f2e96144d15a5c55e748107653d32985efa4ab2`：14 指纹匹配，公共受信名称恢复 14，完整 Chromium 新 headless 的全部原焦点断言并入既有完成阅读检查；Firefox 原入口实际 14 断言通过，[未执行说明](<../../.tmp/l5/run-Fcq7Bh/suites/notify-web/run-mk4XY0/artifacts/fixture/mainview-completion-retract/active-view-focus.json>)明确实际版本及四个焦点子场景未执行。作者新 [manifest](<../../dist/batches/4cd259d1-9a6e-41e9-8abd-4fda1c2a8fab/manifest.json>) SHA `e7ecc5a9356d520250ef5c2b623f6b1d56c71f554d787bf9d25ca7ccaf9abf4f`，owner 2.3.3 SHA `da361aad70bbdd9d18069fa9bc16c48fc8f804e13ffb8e07edab3ec20d07f2d7`；相对首包只 README／client source map 不同，主已字节核对 client／Host JS 相同。主 `build --check` 与无 DISPLAY 的固定 [L4](<../../.tmp/l4/run-gpBJMJ/report.json>)／[14 项 L5](<../../.tmp/l5/run-M8zTw5/report.json>)／[L6](<../../.tmp/l6/run-ewoHn9/report.json>)全退出 0，cleanup 全通过，job `bash-551526987a9c4f01` 已 collect；这不扩展成 Firefox 焦点认证或 OS 通过。

复审新增 R3（测试诊断，不是生产缺陷）：Firefox 对已知 released-reference 与真正 history-open failure 都输出同样 `Sidebar Session opening failed: Error`，只按 prefix／来源 allow 会误放真实错误。[审查探针](<../../.tmp/notify-active-review-JnRDnE/.tmp/review-active-r2-firefox-errors.json>)表明 ConsoleMessage.args 的 Error.message／stack 可恢复区别。返修仅收紧该测试 gate：对 Firefox 同来源／prefix 读取真实错误，只有精确 `Session reference "…" is released` 可入 known；其他或解析失败仍计 unexpected。异步分类必须收集并在 context 关闭前取值、最终 gate 前 drain，真实原因及 stack 保留于本次测试诊断，focus 子场景同规则，不静默 return；不改通用 validator、生产或配置。

最终复审：固定候选 `5320b923e917e9547dc6e2cf3fecef0719c5d9e6`，16 指纹核对、clean；GPT 对代码与自动验证范围正式 **Approve，0 Critical／0 Required，审查 R1–R3 全关闭**。R3 除 Firefox 真正 Error 分类外，还补 focus helper 关闭后 drain／最终 gate，通过后才返回；九项正式诊断回归通过。独立重复[受控晚关闭错误](<../../.tmp/notify-active-review-JnRDnE/.tmp/review-active-r3-final-late-focus.log>)现在真实 L5 exit 1，完成阅读检查明确失败，不再错误宣称 passed；这是测试门槛反例，不是生产错误实况。审查所有 jobs、实验源码与生成输出均正常收齐／恢复。

作者最终 build --check、325 项相关 L3 与 full test 494／493 pass／1 既有 skip 通过；双浏览器各 14 实际断言通过（Firefox 焦点未执行边界保留）。最终 Root [manifest](<../../dist/batches/dc4acd00-93e0-4737-986c-a7a06a4b4a99/manifest.json>) SHA `3d1ed3dee80876a049c787be05b3364952516680b78fa9ec9257f5ff08226e7e`，owner 仍为 `da361aad70bbdd9d18069fa9bc16c48fc8f804e13ffb8e07edab3ec20d07f2d7`；作者 [L4](<../../.tmp/l4/run-CPQYZE/report.json>)／[L5](<../../.tmp/l5/run-6Lb4lQ/report.json>)／[L6](<../../.tmp/l6/run-JxwNGA/report.json>)与 cleanup 全过。主直接执行新九项 9/9，通过且未重建改变 pack 代际；此前主对同 owner e3 批次的 [L4](<../../.tmp/l4/run-XX4cpg/report.json>)／[L5](<../../.tmp/l5/run-aacuTa/report.json>)／[L6](<../../.tmp/l6/run-KmbZGM/report.json>)全过，job `bash-a03152dfa23d45a9` 已 collect。生产函数体未再改变，三项独立生产变异及原 485 项主验证可明确复用。

实机准备改用已审固定 clone，避免 Root 并发无关文档改变 strict-current。主未绕过保护：Root 首次 Native 在 preflight 因无关新文档元数据变化 exit 1，无服务／锁；clone 首次借用依赖构建得到不同包 SHA，保护断言停止，没有用作 OS 证据。已证差异仅 Host 内 95 条 zod source-location 注释及相应 map；将锁定 zod 依赖在 clone 内物化为相同内容后正规重建／pack（未手改 lib），新 clone 批次 `6a41d6dd-5c3e-44de-8f29-6e12fda871bb` 的 owner 与 Root **整包 SHA 相同**。其 [manifest](<../../.tmp/notify-active-review-JnRDnE/dist/batches/6a41d6dd-5c3e-44de-8f29-6e12fda871bb/manifest.json>) SHA `a43f4aa6b77e17c3a9bd31e67cdfc399a9ff557a56ada6fe356755fb248a81d2`，审查源 16/16 在构建时匹配；主随后只在 Root 回写文档状态，不动该固定 clone 的审查源码。

受控 clone 最终固定 [L4](<../../.tmp/notify-active-review-JnRDnE/.tmp/l4/run-QxfNAd/report.json>)／[14 项 L5](<../../.tmp/notify-active-review-JnRDnE/.tmp/l5/run-A9i95x/report.json>)／[L6](<../../.tmp/notify-active-review-JnRDnE/.tmp/l6/run-V2sury/report.json>)及 cleanup 全退出 0；[固定汇总](<../../.tmp/notify-active-review-JnRDnE/dist/verification/6a41d6dd-5c3e-44de-8f29-6e12fda871bb/web-linux.json>)已生成。随后 Native helper 已在一次性 home 内装入同 SHA 2.3.3，生成 [private ready](<../../.tmp/notify-active-review-JnRDnE/.tmp/native-a11/run-3Bq8qM/ready.json>)，setup Chromium 已关，等待 Windows Edge 人工。当时由 managed job `bash-5435809eac7249b9` 承载人工阶段服务；后续正常 finish 退出 0、已 collect。ready／lifecycle 本身不算 OS 通过，认证 URL 不入库。

Windows Edge 人工开始：用户确认当前为 QA-A。首个完成控制请求 HTTP 200，Host SSE delivery seq 已推进，但用户未见通知；随后用户明确“我没点”通知允许。故首次不是已授权条件下的有效焦点／OS 验收，不能写成通过，也不能据此认定生产焦点缺陷。保留[首个触发](<../../.tmp/notify-active-review-JnRDnE/.tmp/native-a11/run-3Bq8qM/other-app-trigger-1796584871500.json>)及[Host 检查](<../../.tmp/notify-active-review-JnRDnE/.tmp/native-a11/run-3Bq8qM/other-app-host-diagnostic-1796585096583.json>)；提醒允许后用同会话新回合重测，禁止复活或重发旧 ACK 伪造修复。

授权通知后的[新完成控制](<../../.tmp/notify-active-review-JnRDnE/.tmp/native-a11/run-3Bq8qM/other-app-permission-retry-1796585278150.json>)，用户报告：“看到了，我在 QA-A 页面切到了其他窗口，看到通知后点击，返回到了 QA-A 页面”。这证明系统显示与点击导航，但不把点击 ACK 当自动回焦撤回。另一次[不点击通知、直接返回的控制](<../../.tmp/notify-active-review-JnRDnE/.tmp/native-a11/run-3Bq8qM/plain-focus-retract-trigger-1796585421857.json>)明确要求直接回 QA-A、Win+N 查看，用户答“没了”，自动撤回闭环通过。Windows 11／Edge 158.0.4370.45 为同会话早前用户报告的环境，本轮未重新采集版本；没有接管其浏览器或读取日常数据。

用户按第 6 节最终边界授权提交后，主写 [finish 记录](<../../.tmp/notify-active-review-JnRDnE/.tmp/native-a11/run-3Bq8qM/finish.json>)，保留原话、同包 SHA、未执行 OS 项和范围决定。helper 正常退出 0，不以退出码替代人工人证。日常 profile、当前 3080 和已有配置未修改。

## 9. 当前未完成事项与下一步

本轮必要实现／审查／约定验收及提交均完成，实现 `d84741a9f57de0a7c2676e49b66154fdc50ee0ee`，与已审候选代码／测试对应；安全扫描 11 文件、0 findings。临时服务正常 finish，端口 45043 已验证 ECONNREFUSED，Root／clone 测试锁和 artifact 锁均无残留。仅提交 scoped 源码与本轮记录，保留无关 CI／其他方案改动。

标签隐藏／最小化／新包 OS 刷新／Firefox 焦点未追加实机，不计通过也不作为用户最终范围内欠项。未获新 push／日常安装授权，不自动执行；日常仍为此前已装 2.3.2，升级须另获安装授权并由用户管理重启和全页刷新。临时报告可被正常清理，历史记录不因文件失效改写为重新通过。

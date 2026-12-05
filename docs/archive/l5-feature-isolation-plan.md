# L4–L6 测试结构重构与功能隔离方案（v0.3）

> 本文使命与轮次范围：把 L4–L6 的测试实现统一收进 test/，scripts/ 保留测试命令薄入口；L5 只验证明确选择的功能；新增 L6，在同一测试环境统一安装兼容插件，验证组合运行与相互影响。不提供 L5 --all。
> 完成：是。
> 状态：已完成（M0–M3 均已审查、验收并提交）。
> 更新日期：2026-12-05（Asia/Shanghai）。
> 完成日期：2026-12-05（Asia/Shanghai）。
> 实现 commit：M0 `0b28865008f537fadf362575fbe64085127cebb5`；M1 `dccecf7590a5c1c542f74fdcaa405e587919a52c`；M2 `95a3e07b24a2ef0aecbee73c555d664b2cdd5256`；M3 `ae7ff018dd104c37e7a6272d82267f8dfe7f5330`。
> 归档：2026-12-05，docs/archive/；原路径保留跳转说明。
> 调研基线：`e0086b874b8c3324020ab1f164c6125ef2d7ec5b`，开始本轮时工作区干净；额度实现提交为 `e9045deba953438035e54fdec560d2f40b916c69`。
> 验收基线：M0–M2 的实现提交和实际证据见 §9；M3 的最终干净审查快照 c4134e0122aced1a54c6622694a888f3d4cb3dec 与实现提交 ae7ff018dd104c37e7a6272d82267f8dfe7f5330 内容一致；真实固定批次源状态及结果见 §9.12。提交后工作区干净，随后仅作本文状态和链接归档。
> 当前结论：测试结构、独立 L5 和同环境 L6 已交付；M3 覆盖门禁、CI 选择、固定批次验收与提交对账均已完成。日常开发只选受影响功能，不提供 --all。
> 关联文档：[测试与 Web L5](../testing-plan.md)、[额度实现与验收](../codex-quota-display-plan.md)、[开发与交付](../development-delivery-separation-plan.md)。

## 1. 结论摘要

- **测试归 test/**：L4 的安装／加载断言、L5 功能用例、L6 集成场景及测试专用编排都放进 test/。scripts/ 中的 L4／L5／CI／固定包测试命令只适配参数、准备运行入口和传递上下文。L1–L3 与环境套件保留既有编译／发现流程，调整受影响调用。
- **L5 单功能**：首轮拆为 notify-web、codex-login、codex-quota 三个 suite；每个只安装所需产品和夹具，使用独立状态。
- **L6 组合集成**：把当前目标兼容的活跃插件装进同一个临时 home/profile，在同一应用、会话和浏览器状态中验证共同运行。
- **不提供 L5 --all**：一次通常只改一个功能，明确选择该功能即可。多项变更可以明确列出多个 suite，不自动扩成全部功能。
- **L6 不重复所有 L5**：保留必要的组合关键路径，专门检查共同加载、共享状态和跨插件交互；不能只是把 --all 改名。
- **结果分开**：L5 只证明所选功能，L6 只证明已登记的组合场景。两者都不能替对方补写通过结果。

## 2. 范围

### 2.1 目标与完成定义

改额度时可直接运行额度 L5，不执行通知和登录业务用例。通知／登录 suite 被人为设为失败时，不影响未选择它们的额度验证。

需要检查插件共同运行时，单独执行 L6。真实安装清单必须包含当前目标全部兼容的活跃产品插件；它们在同一环境运行，而不是逐个切换成互不相干的临时环境。

完成条件：测试实现归属清晰、无旧产物依赖或编译循环，L4 原行为与覆盖保留；L5 的定向独立性、L6 的统一安装与组合场景、原覆盖迁移、CI／固定包结果门禁及安全清理全部通过，且实现提交和验收对象可核对。

### 2.2 本轮边界

- 迁移 L4–L6 的测试实现与专用设施，收拢 CI／固定包的测试阶段编排；拆分三个 L5 功能入口与最小公共夹具，新增 L6；同步 CLI、报告消费者、受影响导入及使用说明。
- L4 只调整归属和调用边界，保持既有检查、报告与运行行为；L1–L3 用例职责不变，只做必要的入口／导入／编译调整。不重写环境测试体系，不优化构建缓存，不做自动 Git 差异选测，不引入新框架或并行浏览器调度。
- 保留 workspace 精确 DSH、目标声明、包管理配置、公共测试锁、超时及清理策略；不操作日常 DSH 或真实账号。
- 首轮真实验收使用当前 Linux Web／普通 Node 24；保留 Windows/macOS 的 Node CLI 语义，未执行的平台不宣称通过。
- 现有插件构建可继续统一执行。本轮拆业务验证和运行时安装范围，不承诺隔离无关源码的编译错误；增量构建另行优化。
- L6 的通过仅限登记场景；不自动覆盖真实账号额度、真实语义记忆、长期角色成长或所有插件组合。

## 3. 现状与问题

下表为调研基线的结构与行为，M0 的实际迁移与验收见 §9.4；功能耦合留待 M1 处理。

| 位置 | 当前行为 | 缺口 |
|---|---|---|
| scripts/src/commands/l5.ts | 先运行 notify-web 浏览器脚本，再运行 Codex | 无关通知失败阻止额度验证 |
| 同文件安装／固定包逻辑 | 默认安装 web-hello、notify-web、codex-login；固定包 L5 要求 notify-web | 不支持真正独立的额度运行 |
| codex-login/e2e/web-l5.mjs | 先做登录测试，最后调用额度检查 | 额度借用登录用例建立的状态 |
| codex-login/e2e/quota.mjs | 依赖 __DSH_WEB_HELLO__、notify-completion-fixture | 额度夹具仍挂在通知场景上 |
| test/fixtures/common/web-hello/ | 混合工作区、回声、提问、完成和子 Agent 场景 | 不是最小公共设施 |
| browser results、test-run、CI 和 artifact-verification | 用固定混合检查清单判断完整通过 | 新的定向或组合结果不能只靠旧退出码和检查表判断 |
| 当前命令体系 | 没有独立 L6 组合层 | 独立功能回归和共同安装后的集成验证没有明确分工 |
| scripts/src/commands/l4.ts 与 core/ 下的测试 helper | 安装／加载断言、插件能力探针、测试生命周期和命令实现混放 | test/ 只能看到部分层级，测试职责难以定位和复用 |
| web-harness、artifact-verification | 测试实现和开发／安装也使用的脱敏、报告读取能力混合 | 整文件搬迁会让常规命令反向依赖测试执行器 |
| scripts 与 test 的 TypeScript 构建 | 各有 rootDir；部分测试已依赖 scripts/.build，test 命令会清空 test/.build | 直接跨目录静态导入会破坏编译边界，复用旧产物又掩盖冷启动问题 |

原开发日志中，两次通知场景 401 让额度尚未执行。本轮解除这种依赖，不声称同时修复 401 根因。

## 4. 具体方案

### 4.1 命令与范围

以下为当前实现的入口：

```sh
# 日常开发：只测本次修改的功能
node scripts/dev.mjs l5 --suite codex-quota --test-browser chromium
node scripts/dev.mjs l5 --suite codex-login
node scripts/dev.mjs l5 --suite notify-web
node scripts/dev.mjs l5 --list

# 确有两项功能变更时，明确列出
node scripts/dev.mjs l5 --suite codex-login --suite codex-quota

# 单独检查兼容插件统一安装后的组合运行
node scripts/dev.mjs l6 --test-browser chromium

# 固定包：功能范围仍明确；L6 核对同一批次组合
node scripts/dev.mjs l5 --suite codex-quota --manifest <manifest.json>
node scripts/dev.mjs l6 --manifest <完整组合的manifest.json>
```

- L5 的 --suite 可重复，去重后生成确定范围；裸 l5 提示选择并返回非零，--list／--help 返回 0。
- 不实现 --all；传入 --all 报不支持，不偷偷回退到全部功能。
- 未知 suite、显式选择不兼容目标、缺少被测包均在构建／启动前报错，不能空执行成功。
- L6 无功能 suite 筛选；从活跃插件清单和 dsh.targets 解析当前目标的完整兼容组合。被排除的平台插件说明原因。
- 现有 --keep、浏览器、超时、pnpm 规则保留。L5 和 L6 都是内部测试入口，不启动日常实例。

### 4.2 L5：功能与夹具拆分

用普通类型和静态清单登记 suite ID、所属包、所需夹具、入口和 baseline／fixture 预期检查。不建立通用扩展框架。

| Suite | 产品与准备 | 必须保留的检查 | 不执行的业务用例 |
|---|---|---|---|
| notify-web | notify-web 与通知专属夹具 | 现有通知、提问、完成、主题／locale／SSE | Codex 登录、额度 |
| codex-login | codex-login；自己启用原生路由 | 授权面板、认证、设置保存、合成交互、旧 Host、刷新及清理 | 额度、通知 |
| codex-quota | codex-login 与最小 Web UI 夹具；自己启用路由并建会话 | 当前额度全部检查，含静默加载、返回保留旧值、位置、主题／locale／窄屏、清理和徽章 | OAuth 交互、通知／提问／子 Agent 完成 |

登录与额度属于同一安装包，加载包内代码是产品依赖；执行另一个功能的测试不是前置条件。

将 Codex 公共设置导航、语言切换和浏览器准备提成 helper，登录和额度各有入口。额度自行建立路由与会话，不从登录测试尾部调用。

新增最小 test/fixtures/common/web-ui-support/，只提供测试会话及可控模型目录；模型保留额度检查需要的本地化徽章和 tone，使用中性的 provider ID。额度不再引用通知的全局对象或模型名。公共夹具不得注册通知、提问工具或子 Agent 完成场景；这些能力留在通知专属测试边界。

每个选中的 L5 suite 使用独立 home/profile、浏览器 context、拦截和结果目录；只安装自己的产品与必要夹具。公共启动 helper 不断言通知权限或读取通知业务状态。

### 4.3 L6：同一环境统一安装与集成

```mermaid
flowchart LR
  Change[本次变更] --> L5[选定功能的独立 L5]
  Change --> L6[单独执行 L6]
  L6 --> Install[同一 profile 安装全部兼容插件]
  Install --> Scenarios[同一应用状态下运行组合场景]
  L5 --> Evidence[功能结果]
  Scenarios --> Integration[组合结果]
```

两个入口可分开调用。日常修正当前功能时先运行其 L5；到需要验证共同运行的阶段再跑 L6，不在每次 L5 内偷偷加一次 L6。

当前 Linux Web 的预期产品组合为 notify-web、codex-login、role-agent，实际名单从活跃插件及目标声明解析，不另写一份固定安装列表。共享库不是产品插件，不独立安装为 bundle；测试夹具单列，不能冒充组合成员。

L6 创建一个全新测试 home/profile，统一安装、核对并启动全部组合成员。各场景使用这一组合，可创建自己的会话并重置明确的测试数据；不能通过卸掉其他插件把集成场景退化为独立测试。

首轮必须有以下可观察场景：

| 场景 | 同一组合环境中的通过条件 |
|---|---|
| I1 共同加载 | 实际安装、bundle、loader 状态及 Client 模块覆盖完整组合；无重复服务／slot 冲突和启动失败 |
| I2 通知＋额度 | 同一对话显示 Codex 额度时，触发受控提问／审批或完成通知，真实事件链仍能投递和撤回；切换模型后额度隐藏，通知继续正常 |
| I3 共享 UI 状态 | 同时启用全部插件时，切换主题／语言、刷新页面后，额度与通知相关 UI 各自正常，无新增控制台错误或相互覆盖 |
| I4 角色入口共存 | role-agent 在组合中加载；角色／普通模式的既有作用域契约不串用，角色会话中的模型选择／额度和通知能共存；不把合成协议结果当作真实成长收益 |

L6 可复用 L5 的导航和操作 helper，但不逐个调用全部 L5 suite。它保留组合故事中的关键断言，不重放全部 OAuth 提示、通知排列和额度边界测试。

所需模型、额度和后端使用明确的受控测试适配；真实宿主、插件加载、会话和浏览器交互保留。某场景缺少适配或证据时记未执行／受阻，不能只凭“全部装上了”通过 L6。

### 4.4 固定包、CI 与覆盖边界

- L5 --manifest 只证明选中功能对应包的结果，不给未选功能补 passed。
- L6 源码模式统一安装当前兼容组合；固定包模式要求同一 manifest 含完整组合成员及精确宿主信息，核对安装字节。不允许用源码包偷偷填补缺失 tarball。
- 只有一个产品包或缺少完整组合的 manifest，可以做包级 L4 和所选 L5，但不能标组合 L6 通过。显式要求 L6 时应拒绝不完整组合并说明缺项。
- verify-artifacts 接收明确的受影响功能范围，消费相应 L5；完整组合 manifest 还执行 L6。它不自动遍历所有独立 L5 功能。包级通过、功能覆盖和组合覆盖分别报告，缺 L6 的单包验证不冒充完整组合验收。
- CI 的 L5 阶段由调用方传明确的受影响 suite；没有 UI 验证适用项时须由任务计划明确记录不适用，不自动选择全部或静默漏掉要求。需要组合验收的 CI 流程另调用 L6，不把它藏在 L5 里。
- 对公共设施变更，明确选择受影响的代表性 L5，并跑 L6；不得把 L6 当作所有独立功能边界都已验证的证据。
- L1–L4 的现有职责保留；Host-only 的已登记能力契约仍由 L4 执行。L6 仅补充其共同运行场景。

### 4.5 报告、失败与清理

沿用 `.tmp/l5/run-*/report.json`，增加 `.tmp/l6/run-*/report.json`；二者是运行证据，不另建进度台账。

L5 v2 记录请求／实际 suite、所属包、版本或产物哈希、baseline／fixture 检查、步骤、耗时和清理。L6 v2 记录目标环境、预期／实际组合成员、同一 home/profile 的安装与加载证据、组合场景结果、哈希和清理；不能只拼接多份独立 L5 报告。

验证器从调用方计划、suite 清单和活跃插件／manifest 独立推导预期集合，不信任报告自己填写的 expected。缺项、重复、错误范围、错误哈希、未执行或清理失败均不能通过。

L5 多个显式 suite 之间可以收集独立断言失败；单个失败不会执行任何未选 suite。L6 必须全部必要组合场景通过，缺成员或共同启动失败时不能继续声称后续场景通过。取消、公共预检失败或不能确认进程退出时停止，并明确记录未执行。

同步迁移并修改测试生命周期、browser results、codex-login-browser、CI 和固定包验证器；新固定包整体报告区分包／功能／组合覆盖。L4 报告保持原格式；旧 v1 报告原样保留供追溯，不能伪造 L6 或作为本次新范围通过证据。

### 4.6 目录与职责

沿用现有 common／plugins 归属结构，在其中标明层级；不另建一套与 test/src 平行的测试目录。以下为拟定落点，不代表文件已经存在：

```text
scripts/src/
  commands/{l4,l5,l6,ci,verify-artifacts}.ts  # 测试命令薄入口
  core/test-entry.ts                       # 编译并加载测试运行入口
  core/redaction.ts                        # 开发／安装／测试共用的脱敏
  core/verification-contract.ts             # 通用证据类型、读取和完整性校验
  core/…                                   # 既有工具链、进程、锁及产物工具
test/
  tsconfig.json                            # 现有 L1–L3 编译配置
  tsconfig.runtime.json                    # 测试执行器与探针的独立编译配置
  tsconfig.browser.json                    # L5 按需编译浏览器入口
  contracts/verification-policy.v1.json     # L4 与历史报告的受信检查
  contracts/{l5-suites,l6-scenarios}.v2.json # 独立功能与组合的权威要求
  src/
    runner/{l4,l5,l6,ci,verify-artifacts}.ts # 测试阶段编排
    runner/{l5-suites,l6-scenarios}.ts       # 功能与组合场景登记
    common/{l1,l2,l3}/                      # 保留既有用例归属
    common/l4/                             # 公共安装／加载断言
    common/harness/                        # 一次性 profile、Web、固定包与报告设施
    plugins/notify-web/{l4,l5}/             # 通知探针与独立浏览器用例
    plugins/codex-login/l4/                 # 原生授权／usage 路由探针
    plugins/codex-login/l5/{login,quota}.mjs # 两个独立功能入口
    plugins/role-agent/l4/                  # 既有 Host 能力契约
    integration/l6/                        # 共同安装后的组合断言
  fixtures/common/web-ui-support/           # 最小通用 UI 夹具
  fixtures/plugins/notify-web/              # 通知专属夹具
  .build/                                  # L1–L3 产物，忽略入库
  .runtime/                                # 执行器产物，忽略入库
```

已有插件的 l1／l3／acceptance 等目录保留；原 e2e/ 中的 L5 用例迁入各插件 l5/，组合用例只放 integration/l6/。不用为凑目录而生成空文件，也不强制把现有 .mjs 全部改成 TypeScript。

### 4.7 迁移清单与共享边界

| 当前实现 | 迁移后的归属与约束 |
|---|---|
| commands/l4.ts | 编排进入 test/src/runner/l4.ts；通用加载断言进 common/l4，Codex 路由探针进插件 l4；原命令只留适配 |
| commands/l5.ts 与插件 e2e/ | 调度进 runner/l5.ts，登记进 runner/l5-suites.ts；浏览器用例进插件 l5/，再拆登录／额度独立入口 |
| 新增 L6 | 薄命令＋runner/l6.ts＋integration/l6 场景，不在 scripts/core 登记业务用例 |
| host-capability、role-agent-capability | 测试分派进 common/l4，角色能力探针进 plugins/role-agent/l4；保留既有能力证据要求 |
| test-run、artifact-harness、browser-results、codex-login-browser | 分别进入 common/harness、公共浏览器基线或插件 l5；测试断言与必需检查清单不留在命令层 |
| web-harness、test-isolation | 一次性环境、测试专属路径约束和清理编排进入 common/harness；继续调用已有通用进程／路径／锁工具，不复制底层实现 |
| web-harness 的 redactLaunchTokens | 提成 scripts/core/redaction.ts；web、install-artifacts、test-env、GitHub 注解及测试共同引用，常规命令不依赖测试 harness |
| artifact-verification | 分拆：通用证据类型、读取／哈希校验留在 scripts/core；测试步骤、功能／组合完整性判定进入 test；供安装读取的覆盖策略保留为受信声明式数据 |
| commands/ci.ts、commands/verify-artifacts.ts | 测试阶段编排进入 test/src/runner；命令保留参数与上下文适配。安装／构建等业务命令仍留 scripts/ |
| 现有 L1–L3、environment 与 acceptance 调用方 | 同批改导入和运行入口，不借迁移重写用例；需要独立启动的验收入口显式准备所需编译输出 |
| 使用说明 | AGENTS.md、README.md、docs/testing-plan.md 同步目录、编译方式、L5 单功能与 L6 组合职责 |

通用资源锁、测试存储清理／pre-push 共用工具、工具链解析、包管理、执行进程和产物哈希仍按实际复用关系留在 scripts/core，不能按文件名含 test 就整体移动。

覆盖策略只保留一份权威定义：功能／组合要求由 test 内的登记和受信策略文件维护，安装侧读取版本化的声明式要求，不加载测试执行器。策略与 suite 登记须有一致性检查；报告自带的 expected／check 清单不能成为判断完整性的依据。

### 4.8 编译、调用与冷启动

scripts/launch.mjs 继续先编译脚本入口。薄命令通过通用 test-entry 桥接器，在执行测试时编译 test/tsconfig.runtime.json，再按文件 URL 动态加载对应 runner；不从 scripts/src 静态导入 test/src。动态加载后在同一进程传递已解析的 CommandContext、取消与报告接口，不重新猜测环境，也不为跨进程序列化重造上下文。

测试执行器可以单向引用已经准备好的 scripts/.build 通用工具／类型；脚本编译不得要求已有 test/.runtime。普通 build、install、status 和帮助不编译或加载测试执行器；L5 --list 等纯查询也不启动 DSH／浏览器。测试实现真正迁出 scripts/，不能只在 test/ 增加转调旧实现的包装。

执行器编译输出独立放 test/.runtime，避免现有 test 命令清空 test/.build 时误删。runtime 配置只包含执行器、公共设施、结果校验和所需 TS 探针；浏览器入口由 L5 的独立 browser 配置编译到同一输出，fast 环境套件不编译浏览器代码。两种配置都不扫描运行 L1–L3 的 .test.ts 或环境测试集；现有单测入口也不得自动发现并执行 L4–L6。源码 .mjs 和编译后的 TS 入口由 runner 明确解析，随迁移移除过时的嵌套 e2e 编译路径；L5 保留原 compile-browser 步骤、超时和日志。

首次运行不要求先手动执行 test、l4 或其他“热身”命令。CI、固定包、环境测试和 role-agent 独立验收等现有调用方同批更新；冷启动验证在隔离工作副本／fixture 中清除生成目录，不删除用户当前现场。迁移完成后删除旧路径实现，不长期保留双份代码或转导兼容层。

裸 l5 的行为有意改变；文档、CI 和调用方同批更新。外部安装和日常启动不变，不自动修改 PKM 待办状态。

## 5. 里程碑

| 阶段 | 交付和出口条件 | 当前状态 | 实现 commit |
|---|---|---|---|
| M0 结构与入口 | 建立独立编译／动态加载边界；迁移既有 L4／L5、测试设施和共享工具；更新调用方，原检查与冷启动通过 | 已完成、已审查、已提交 | `0b28865` |
| M1 功能独立 | suite 清单、CLI、登录／额度／通知拆分；新环境中只跑所选功能 | 已完成、已审查、已提交 | `dccecf7` |
| M2 组合集成 | L6 同一环境装完整组合；I1–I4 及失败／清理边界成立 | 已完成、已审查、已提交 | `95a3e07` |
| M3 报告与调用方 | CI／固定包明确功能和组合覆盖，旧历史边界保留；全部必要验收和提交对账完成 | 已完成、已审查、已提交 | `ae7ff01` |

## 6. 决策记录

| 日期 | 决定 | 理由与影响 |
|---|---|---|
| 2026-12-05 初稿 | 曾提议 l5 --all 聚合独立 suite | 仅为未实施草案；用户澄清后不再采用 |
| 2026-12-05 当前 | 删除 --all，只明确选受影响功能 | 一次通常只改一个功能，避免无关业务验证 |
| 2026-12-05 当前 | 增加 L6，统一安装兼容插件后测试组合 | 补充独立环境无法证明的共同运行与相互影响 |
| 2026-12-05 当前 | 共享 helper，L5 隔离状态，L6 共享组合状态 | 分清测试实现复用与被测环境拓扑 |
| 2026-12-05 当前 | 结果分别标功能和组合覆盖 | L6 不冒充全部 L5，L5 不冒充组合验收 |
| 2026-12-05 结构调整 | 测试实现归 test/，测试 CLI 留薄入口 | 测试层级可查，插件断言跟随插件，避免命令与测试混放 |
| 2026-12-05 结构调整 | 拆共享工具，独立 runtime 输出与动态加载 | 常规安装不依赖测试执行器，避免循环编译、清空输出和旧产物掩盖问题 |

## 7. 风险与开放问题

- **夹具只是换名字，仍带通知依赖**：核对安装清单、注册能力与调用次数，不能只看入口文件名。
- **L6 又变成 --all**：必须有同一环境与 I2–I4 的相互影响证据，不能简单依次调用全部独立 L5。
- **公共状态污染**：L5 之间不得借状态；L6 的每个场景须描述前置状态及恢复方式，避免上一场景偶然满足断言。
- **角色和通知依赖未准备**：复用已登记能力契约及受控适配；缺能力不标成功，真实语义／自然刷新等边界仍单列。
- **接口范围仍隐式扩大**：CI 和固定包计划必须写清所选 L5 与是否执行组合 L6，删除隐藏全功能遍历。
- **跨目录静态导入或旧产物掩盖问题**：脚本独立编译，测试按需动态加载；隔离副本验证首次运行、输出清理和连续切换命令。
- **共享工具误搬导致安装依赖测试**：逐项核对生产调用方，分拆脱敏和通用证据读取；不把整个 web-harness／artifact-verification 直接挪走。
- **迁移丢检查或误触发慢测**：迁移前后逐项对账 L4 探针与旧 L5 检查；隔离单测发现范围，迁移中不顺便改 L4 判断标准。
- **原认证 401 仍可能出现**：本轮不承诺修复根因；本功能或本组合环境失败仍需失败，不能放宽错误门禁。
- **验证耗时变化**：分别记录单功能 L5、L6 准备和场景耗时；不预承诺分钟数。构建缓存、L1–L4 定向和并行优化另行讨论。

## 8. 验收状态

M0–M3 均通过并提交；A1–A12 必要验收已完成，证据与范围分别见下表和 §9。旧测试结果不替代新增验收。逻辑与报告用夹具验证，功能独立和组合交互使用临时真实 DSH／浏览器。

| 编号 | 必须观察到的结果 | 验证方式 | 当前结果 |
|---|---|---|---|
| A1 额度独立 | 新 home 只跑 codex-quota；登录／通知执行器调用为 0，安装列表无 notify-web；全部额度检查通过 | 调度契约＋真实单功能运行 | 通过：独立故障副本中额度单跑，通知／登录执行器均未运行，安装清单只含 owner＋UI 夹具 |
| A2 其他功能独立 | 登录和通知各自单跑通过，不读别的 suite 结果；明确列两项时只执行这两项 | 真实 DSH／浏览器 | 通过：登录、额度显式两项各用独立 home；通知单跑；原检查清单已对账 |
| A3 范围与 CLI | 裸命令、--all、未知 ID、目标不兼容、缺产物均得到明确结果；错误选择不启动 DSH | CLI 契约与调用记录 | 通过：M1 CLI／目标选择契约；M2 完整组合／宿主前置拒绝契约 |
| A4 原功能覆盖 | 基线检查逐项归属，静默加载、旧值保留、badge tone 等新检查也不丢失；独立顺序不影响结果 | 清单对账＋分别运行三个 suite | M1 通过：登录 6 项＋额度 6 项与原检查完整对应，通知清单未减少；独立真实运行通过 |
| A5 L6 统一安装 | 当前目标完整兼容组合在同一 profile 同时加载；包／bundle／Client 与哈希证据齐全 | 真实 L6 安装与状态核对 | 通过：源码与同一固定批次的完整组合均通过；缺成员／错宿主提前拒绝 |
| A6 L6 组合行为 | I1–I4 全部通过；构造共同安装才出现的冲突时 L6 必须失败，不能用各自 L5 通过覆盖 | 真实浏览器＋组合故障夹具 | 通过：严格 I1–I4 与组合专属冲突反例均已验证；失败保留现场与未执行场景 |
| A7 报告反例 | 缺 suite、缺组合成员、错哈希、独立报告冒充 L6、L6 冒充未选功能、旧 v1 冒充新范围均被拒绝 | L3 报告夹具 | 通过：M1–M3 报告反例、32 项独立复审回归及变异实验 |
| A8 CI／固定包 | 无隐式全功能 L5；定向包只声明自身覆盖；完整组合固定包通过 L6，缺组合成员不以源码补齐 | 调用方契约＋真实固定包验证 | 通过：CI 编排／持久证据反例；完整固定批次 L4、三个显式 L5、L6 与 --check 通过，见 §9.12 |
| A9 清理与最终回归 | 取消／超时／失败按原规则保留与清理；必要类型、L1–L3、L4、所选 L5、L6 和提交对账完成，耗时可回查 | 生命周期夹具＋正式测试入口 | 验证通过：失败／未退出保留与成功清理、396 项回归、fast 28 项、固定 L4–L6；提交与最终代码对账完成 |
| A10 结构与依赖 | L4–L6 编排、断言、能力探针和业务检查清单均在 test/；scripts 测试入口无业务断言，不静态导入 test/src；常规安装不加载测试执行器；策略无重复或报告自证 | 文件／导入审查＋入口与策略契约 | M0 通过：既有 L4／L5 及 CI／固定包测试实现归 test/，无脚本静态导入测试实现；原四份检查清单一致；M2/M3 的 L6 及 CI／固定包执行器也在 test/，元数据与覆盖读取不加载执行器 |
| A11 首次运行与输出隔离 | 无 scripts/.build、test/.build、test/.runtime 的隔离副本可直接进入各正式测试入口；unit 与 runtime 编译互不清空；build／install／status／help 不要求编译测试执行器，缺依赖给明确准备提示 | 冷启动与连续命令 fixture | M0 通过：隔离副本首次编译与加载、普通帮助无 test/ 依赖、编译失败拒绝旧输出、单测／runtime 输出隔离；CI／固定包入口加载通过，未跑完整 CI |
| A12 迁移回归 | L4 既有安装／加载／SSE／原生路由／Host 能力检查和报告保持；L1–L3 不发现 L4–L6 慢测；环境与独立 acceptance 调用方无旧路径；旧实现无残留 | 迁移清单对账＋L1–L4 与受影响调用方回归 | M0 通过：L1–L3、真实 L4／L5、fast 28 项、ART-06 与 ISO-01-real；环境 real 源码编译通过，独立 acceptance 入口已改导入并做语法检查，未执行付费 live |

实施时先修所选功能的 L5，再跑必要 L6。修一个 L5 断言不应先重跑所有通知、登录和组合场景；L6 本身变化则重跑受影响的组合场景及其完整必要验收。

## 9. 实施结果与修正

### 9.1 初稿调研（2026-12-05）

用户要求“出个方案看下这里怎么修”，已核对项目约定、Git、L5／CI／固定包调度和报告，以及 Codex 与通知夹具依赖。初稿提出独立 suite 加 --all，未修改运行代码或执行验收。

### 9.2 按用户澄清调整为 L5／L6（2026-12-05）

用户明确要求新增 L6，统一安装后进行集成测试，并指出 --all 没有必要、通常一次只改一个功能。本次据此删除当前方案中的 L5 全功能聚合设计，新增 L6 组合层，同步目标、CLI、CI／固定包、报告、阶段、风险及验收项。

此前初稿仅为方案，不是已实现能力；该轮形成 v0.2，后续以本文当前版本为准，不按旧 --all 建议恢复全功能重跑。原验证清单中的功能覆盖没有被删除，而是分别归入独立 L5 和组合 L6 的责任。

本次只改方案与导航，没有修改运行代码、实现 L6、运行新功能测试、操作日常账号、安装插件、提交或推送；也没有修改 PKM 待办。实现 commit 不适用，全部功能验收未执行，完成仍为“否”。

### 9.3 按用户要求纳入测试结构重构（2026-12-05）

用户指出 test/ 只有 L1–L3，而 L4／L5 的实现分散在 scripts/，要求一并重构。v0.3 增加测试目录职责、逐项迁移表、M0 结构阶段、独立 runtime 编译／动态入口，以及结构依赖、冷启动和迁移回归验收。

调研确认 web-harness 的脱敏被开发／安装复用，artifact-verification 的报告读取被安装／归档复用，因此明确先拆通用能力再移动测试部分；同时处理脚本 rootDir、现有 test/.build 清空和旧脚本产物导入问题。L4 保持行为和报告，L1–L3 不重写；L5／L6 的既定职责不变。

本轮仅更新方案及导航，未搬迁实现、运行功能验收或提交代码。所有里程碑与 A1–A12 仍待执行。

### 9.4 M0 实施与本地验收（2026-12-05）

本次仅执行 M0。迁移 L4／L5／CI／固定包编排到 test/src/runner，公共 profile／Web／隔离／固定包设施进 common/harness，L4 通用安装／HTTP 断言进 common/l4，通知／Codex／角色探针进各插件 l4。浏览器用例由 e2e 移到 l5，移除旧兼容启动壳和嵌套 tsconfig。L5 业务顺序与检查保持，尚无 --suite 或 L6。

脚本侧新增纯类型契约和按需编译／动态加载桥接，执行器输出到 test/.runtime；保留 L5 自己的浏览器编译阶段，使用 test/tsconfig.browser.json。抽出 redaction 与通用 verification-contract；受信检查清单集中到 test/contracts/verification-policy.v1.json，现有 v1 报告和安装校验保持。L1–L3、环境与独立 acceptance 的受影响导入同批调整；未执行付费 live acceptance。

验收中曾发现并修正两项问题：普通帮助启动不应立即读取测试策略；fast 环境编译不应依赖 Playwright 浏览器入口。新增隔离副本首次运行／旧输出拒绝／输出互不清空回归。修正后回归结果如下，代码未提交。

本次验收对象为调研基线 e0086b874b8c3324020ab1f164c6125ef2d7ec5b 加本地未提交差异。开始 M0 时方案和导航已有未提交文档，本次保留并继续回写；没有自动 commit／push，没有操作日常 profile 或真实账号。

| 验证 | 实际结果与证据 |
|---|---|
| 类型／编译 | build --check 通过，见 [.tmp/m0-check.log](../../.tmp/m0-check.log)；scripts、runtime、browser、unit、environment 分别由其正式入口成功编译 |
| L1–L3 | node scripts/dev.mjs test：367 项，366 通过、0 失败、1 个既有 Windows shim 平台跳过；见 [完整日志](../../.tmp/m0-unit.log) |
| 首次运行与故障检测 | 真实编译器＋无生成目录的隔离副本；普通帮助不需要 test/，L4／L5 正常进入预检，CI／固定包执行器可加载，清空单测输出不删 runtime，编译失败拒绝旧 JS。另在独立副本反转编译成功判断，回归按预期失败；见 [故障实验](../../.tmp/m0-mutation.log) |
| 真实 L4 | 全部 11 步通过，含角色能力、认证 SSE／Codex 路由、目标不匹配与 tarball；见 [报告](../../.tmp/l4/run-5CMVzI/report.json) |
| 最终真实 L5 | node scripts/dev.mjs l5 --test-browser chromium：9 步通过，含独立基线、原通知与 Codex 全部浏览器检查、退出清理；见 [报告](../../.tmp/l5/run-ZEv3YV/report.json) 与 [日志](../../.tmp/m0-l5-final.log) |
| fast 环境 | 28 项全部通过；见 [报告](../../.tmp/environment-tests/run-2UAxm0/report.json) |
| 真实隔离生命周期 | ISO-01-real 通过，共享系统包管理配置、独立 DSH 数据与清理；见 [用例证据](../../.tmp/environment-tests/run-85Q7ih/ISO-01-real.json) |
| 固定包完整调用链 | DSH_E2E_BROWSER=chromium node scripts/dev.mjs test-env --suite real --only ART-06：通过固定包合同、真实 L4／L5、安装字节和持久证据；见 [报告](../../.tmp/environment-tests/run-99yFPP/report.json) 与 [哈希及功能明细](../../.tmp/environment-tests/run-99yFPP/ART-06-details.json) |
| 静态对账 | 三个迁移后的浏览器源码与 HEAD 原文件字节一致；四份必需检查清单与原定义一致；脚本层无 test/src／test/.runtime 静态导入，旧实现与旧导入已移除；git diff --check 通过 |

首次 ART-06 使用 test-env 的 --test-browser chromium 时，既有 fixture 未把该参数传进 CommandContext，仍尝试 Chrome，导致预检失败；随后使用原有支持的 DSH_E2E_BROWSER=chromium 通过。首次联合报告整体仍为失败，不据此补写通过；ISO-01-real 使用自己的通过证据，ART-06 使用复跑报告。该环境用例的参数传递问题未在本轮扩大修复。

M0 结论为“实现与本地验收通过，待提交对账”。L1–L3／环境套件的编译与用例发现入口保留，未重写其体系；普通开发和安装工具留在 scripts/core。未运行完整 ci、全部 real 环境矩阵、Windows／macOS 或付费 live acceptance，也不声明这些通过。M1–M3、v2 报告与 L6 均未实现。

### 9.5 M0 审查、修正与提交（2026-12-05）

按用户要求，由独立审查模型使用 code-review-and-quality 对干净源码快照 868dce7ce5c10b9bcd0198c6e45172f50bed39ec（基于 e0086b8）检查五个维度。发现一项必修问题：删除 runner 源码时，tsc 的通配符仍可成功，随后会加载残留 JS。

已在 loadTestEntry 加入源码存在检查，位置在编译缓存与动态加载之前；新增“删除 ci.ts、保留 ci.js”的首次运行反例。定向回归通过，见 [.tmp/m0-cr-fix.log](../../.tmp/m0-cr-fix.log)。独立模型在干净修正快照 e7b7dc9cb50817677b162a887f9fa6ef7c4212ad 复现验证修复，复审无待修 Required／Critical。原 M0 功能检查有效，新增改动仅为加载前拒绝缺失源码，未重复慢测。

M0 审查、修复与必要验证已完成，按用户授权提交为 `0b28865`（完整 SHA 见最终对账）。提交安全扫描 69 个文件、0 findings。审查快照只用于固定验证对象，不作为项目实现提交。

### 9.6 M1 实施记录

拆分 notify-web／codex-login／codex-quota 三个显式 suite；登录与额度各有浏览器入口，额度改用 web-ui-support 的独立会话与中性模型目录，不安装通知夹具或执行登录业务用例。首次独立启动修复了 Preview Notice 异步出现，以及没有通知夹具时 Models 页多个 Apply 按钮的定位歧义。

为确保阶段提交后 CI／固定包入口仍能消费独立 L5，M1 提前落地 L5 v2 与必要的消费者适配；包级完整性从权威功能策略推导，所选功能通过不自动把未测的同包功能标通过。M3 继续负责组合 L6 门禁、整体覆盖与报告反例的完整验收。实现已完成，并按下述审查与验证收尾。

### 9.7 M1 审查、修复与验证

独立模型按 code-review-and-quality 审查干净快照 cb146f68，提出六项必修：CI 工作流遗漏 suite、未确认退出继续运行、固定包 --check 范围错误、工作区落盘断言缺失、嵌套 suite 数据未纳入历史清理、CI 只验内存回调。逐项修复后在 ec639167 复审，又补齐普通错误路径中浏览器／安装子进程仍存活的终止判断。最终干净快照 4b845ff3bb7faa3a8d27a85203b1882d8f61386a 复审通过，无待修 Required／Critical。

| 验证 | 结果／证据 |
|---|---|
| 完整 L1–L3 | 374 项，373 通过、0 失败、1 个既有平台跳过；[日志](../../.tmp/m1-unit.log) |
| 定向契约 | 42 项范围／报告／清理回归通过；新增固定包部分范围 --check 用例通过：[定向日志](../../.tmp/m1-focused.log)、[部分范围](../../.tmp/m1-scope.log) |
| 普通错误＋真实未停止子进程 | 两 suite 中首项失败并标 terminal，第二项未执行；fixture finally 确认停止其子进程；[日志](../../.tmp/m1-terminal.log) |
| 功能回归 | 登录与额度明确列出时分别使用独立 home，通过；通知单跑通过：[Codex](../../.tmp/m1-codex.log)、[通知](../../.tmp/m1-notify.log) |
| 无关执行器故障独立性 | 独立源码副本 /tmp/dsh-m1-isolation-ebflzy5z 故意将登录、通知执行器改成抛错，额度单跑仍通过；实际自定义 bundle 仅 codex-login＋web-ui-support；[日志](../../.tmp/m1-isolation.log)。首次因副本工具链发现失败停止，使用公开 Corepack 命令返回的同版本 pnpm 入口显式传参后通过，没有修改已安装工具 |
| CLI | list 返回 0；裸 l5、--all、未知功能返回 1，无 DSH 启动；[记录](../../.tmp/m1-cli.log) |
| fast 环境 | 28 项通过；[报告](../../.tmp/environment-tests/run-iXfCoQ/report.json) |
| 故障变异 | 独立副本关闭“suite home 不得重复”的判断，报告反例按预期失败；[记录](../../.tmp/m1-mutation.log) |

本阶段没有实现 L6。v2 固定包记录已分开功能选择与包完整性：额度通过不代表同包登录已测，部分范围可 --check，外部安装仍要求该包的全部必要功能覆盖。M3 将增加完整组合要求及更完整的反例验收。本阶段已提交为 dccecf7590a5c1c542f74fdcaa405e587919a52c。

### 9.8 M2 实施记录

M1 按流程提交为 dccecf7590a5c1c542f74fdcaa405e587919a52c，安全扫描 38 文件、0 findings。M2 新增 l6 命令与运行器，从当前活跃插件和目标声明推导完整组合；固定 manifest 缺任何成员均在启动前拒绝，绝不以源码补齐。

同一 home/profile 统一安装产品与夹具，核对实际 bundle／loader 行，再由单一 Web 进程与浏览器 context 执行 I1–I4。通知通过真实 SSE 与会话事件，额度仅替换受控 usage 响应；角色用既有作用域契约及新建的真实角色／普通会话验证，明确不证明线上模型语义或长期成长。非当前目标插件的场景仅按权威 requires 声明标不适用，不冒充通过。

首次验证修复测试准备问题：重载后的设置面板等待挂载、新工作区目录需由测试建立、Agent setup 回调不能把 preset mount 返回值当作提交对象返回。新增组合完整性、场景适用性、独立报告冒充组合、清理及冷启动回归。首次真实 I1–I4 已通过；独立审查要求补强证据、精确宿主绑定和失败保留，修正后严格版 I1–I4 再次通过。

### 9.9 M2 首轮审查与修正

独立审查干净快照 7b31c40c6a114370d4e0e81781f81a045a793754，复现了五项必修：L6 报告只校验通过标签、固定批次缺精确宿主、浏览器失败证据丢失且格式错误可能清理后才发现、过滤掉意外安装包、主题／通知译文没有真实断言。

修正为调用方提供预期 host／target／manifest hash；逐项验证安装哈希、客户端清单、同会话通知标签、重载、实际主题颜色变化、中文通知和角色／普通作用域。安装保留原始自定义 bundle 清单，产品与命名夹具分开核对。浏览器结果在 integration 步骤内校验，失败保存已完成／失败／未执行场景；零退出但结果错误也会保留 home/workspace。

为满足固定 L6 的精确宿主前置条件，M2 提前为新 pack manifest 增加 tools.dsh（读取根精确声明，无需加载宿主）；L6 拒绝缺失／不匹配。旧 manifest 的其他既有验收路径仍保留，不能冒充新 L6。新增了旧／错 host、额外 bundle、零退出错误结果、局部失败保留等反例回归。

### 9.10 M2 复审与验收

修正快照 b567d5332de607e5d604af0e0bfeb294b2c29e64 独立复审通过，无待修 Required／Critical。审查者重新编译隔离副本，真实严格报告通过；删除证据／目录、错误 host／hash、空安装清单等六个篡改样本均被拒绝。

- 严格版真实 I1–I4 全部通过：[报告](../../.tmp/l6/run-hoy9qN/report.json)、[日志](../../.tmp/m2-l6-final.log)。同一 profile 同时运行 codex-login、notify-web、role-agent，产品与夹具库存独立保存。
- 组合故障实验：独立源码副本中，只在 WebHello 与中性 UI 夹具同时存在时渲染重复额度；额度 L5 仍通过，L6 的 I2 检出冲突：[实验](../../.tmp/m2-conflict.log)。最新实现复验保留 I1 passed／I2 failed／I3–I4 not-run 及失败 home：[失败保留](../../.tmp/m2-failure-final.log)。
- 380 项 L1–L3 中 379 通过、0 失败、1 个既有平台跳过：[日志](../../.tmp/m2-unit-final.log)。额外 bundle、零退出错误结果、部分失败保留、旧／错 host 等六项定向回归：[日志](../../.tmp/m2-fixes.log)。
- 隔离副本关闭“场景适用性状态须匹配”的判断，反例测试按预期失败：[变异实验](../../.tmp/m2-mutation.log)。

M2 审查、修复和本地验收完成，按流程提交为 95a3e07b24a2ef0aecbee73c555d664b2cdd5256；M3 接入 CI／固定包整体组合门禁，并完成真实完整批次验收。未验证的平台和线上角色成长仍不声称通过。

### 9.11 M3 实施记录（2026-12-05）

M2 提交为 95a3e07b24a2ef0aecbee73c555d664b2cdd5256，安全扫描 24 文件、0 findings。M3 将 CI 的显式所选 L5、可选 --integration 与有理由的不适用分开记录；固定完整批次自动执行 L6，显式要求组合时拒绝不完整批次。生产报告读取只接受 v2；v1 仅有独立命名的历史核验入口。

报告分别给出功能 coverage、包的必要功能完整性与组合结果；完整组合由当前目标兼容清单独立推导，不能由报告自称。固定包的 L4/L5/L6 和 CI 都回读持久报告，不凭内存回调或退出码通过。新增缺组合、错哈希、冒充报告、通胀覆盖、遗失持久证据、L5 不适用、部分批次借证据与 L6 历史数据清理反例。

独立 CR 快照 d95b58e247fe781b7386a89aeb8326a62fff28ee 指出源码 CI 的 L5 模式／版本／平台预期不独立、完整 UI 批次缺 L5 仍可读、重复功能范围及空白理由互斥边界。已修正并新增反例；干净快照 c16bff5291e4ea080ddbc098a86a0fa5851e4c17 复审通过，无待修 Required／Critical。审查者独立编译并运行 32 项，作者定向 33 项通过，见 [.tmp/m3-cr-fixes.log](../../.tmp/m3-cr-fixes.log)。

最终 L1–L3 为 396 项、395 通过、0 失败、1 个既有平台跳过，见 [.tmp/m3-unit-final.log](../../.tmp/m3-unit-final.log)。隔离副本删除 featureCoverage 判断后，覆盖反例按预期失败，见 [.tmp/m3-mutation.log](../../.tmp/m3-mutation.log)。fast 环境 28 项通过：[报告](../../.tmp/environment-tests/run-31rSO1/report.json)。首轮 ART-04 因新错误文案未包含 incompatible 未通过，修正明确的不兼容提示后全套通过；没有放宽拒绝条件。完整固定批次结果见 §9.12，最终提交对账见 §9.13。

### 9.12 M3 固定批次与最终验证（2026-12-05）

当前 Linux Web／Node v24.15.0／pnpm 11.28.5／DSH 0.2.2-rc.5／Chromium，完整固定批次 7cb00be3-da91-4451-a0c3-6939270e54ff 验收通过。明确列出 notify-web、codex-login、codex-quota，因为本阶段修改它们共同的报告消费者；运行器没有隐式选择全部。完整批次按设计自动运行 L6。

- `build --check` 通过：[日志](../../.tmp/m3-check.log)。正式 pack 从源码构建并生成三包：[日志](../../.tmp/m3-pack.log)、[manifest](../../dist/batches/7cb00be3-da91-4451-a0c3-6939270e54ff/manifest.json)。
- 固定 L4 的合同、真实安装、Host 能力、Web 加载与清理全部通过：[报告](../../.tmp/l4/run-Yu8HOM/report.json)。
- 三个 L5 各自独立 home／profile，均通过：[汇总](../../.tmp/l5/run-RVrkx7/report.json)。报告步骤耗时分别约通知 33.53 秒、登录 22.68 秒、额度 21.37 秒；不含前序统一 pack/build，不作为冷启动性能承诺。
- 同一 home/profile 的固定 L6 完整产品组合 codex-login、notify-web、role-agent 与 I1–I4 全部通过，约 19.81 秒：[报告](../../.tmp/l6/run-5Ewn2f/report.json)。
- v2 持久验收分别记录三项功能、三个当前 Web/Linux 包与完整组合通过；相同显式范围的 --check 回读通过：[v2 记录](../../dist/verification/7cb00be3-da91-4451-a0c3-6939270e54ff/web-linux.json)、[运行日志](../../.tmp/m3-fixed.log)、[回读](../../.tmp/m3-fixed-check.log)。

该批次源摘要 d884adbbb2de48f98f0062bb19079d9c21146186dae3e579e02f79462173609f，manifest SHA256 f51dc38ba5fa1b7e0b78373673731e446a4ed45435847027ebfa2bcf86b47f7f。--check 在源状态不变时执行成功；随后只回写证据与提交信息，历史验收对象仍是 manifest 记录的源状态，不把它当作提交后的新缓存。业务／测试代码相对复审快照只改变不兼容错误文案，fast 28 项已复验；完整 L1–L3 结果与该文案变更无行为差异。提交前核对相同代码。

本轮没有运行完整环境 real/all 矩阵或完整 CI，也未运行其他平台、Electron、真实账号 OAuth／线上额度、真实系统通知及长期角色成长。这些不在本轮 Linux Web 的必要完成条件内；CI 的新编排和失败门禁有隔离调用方契约，真实 L4/L5/L6 有上述正式执行证据。没有操作日常 profile，没有 push。

### 9.13 提交对账与关闭（2026-12-05）

M3 按用户流程提交为 ae7ff018dd104c37e7a6272d82267f8dfe7f5330，提交前安全扫描 22 文件、0 findings。提交内容与最终批准的干净快照 c4134e0122aced1a54c6622694a888f3d4cb3dec 逐文件一致；审查模型已独立回读 manifest／报告、重算摘要并确认真实验收结果。M0–M3 的实际实现 SHA 均可由 Git 解析，全部必要验收无欠项。最后的文档归档只更新状态、实际 SHA 与相对链接，不改变测试代码或补写未执行结果。

## 10. 当前未完成事项与下一步

本文轮次已完成，无范围内欠项。后续可另行优化构建缓存、L1–L4 定向和更细的单断言重跑；其他平台、真实账号、系统 Toast 和长期角色成长仍按各自范围单独验收，不因本轮 Linux Web 测试通过而补记通过。未推送远端。

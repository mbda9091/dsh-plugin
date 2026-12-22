# 测试指南

在 Linux 或 macOS 的仓库根目录执行。先按[环境输入](../tool/README.md#环境输入)运行 `sh tool/init.sh`；有界面检查时准备测试浏览器。真实验证需要本地端口，安装依赖可能需要网络。开发实例可以保持运行，测试不使用开发或日常 profile。

## 单插件验收边界

仍按插件选测。新增断言前先说明可能出错的插件行为、输入、可观察结果和现有证据的缺口。纯逻辑优先单测；相同业务预期复用同一用例，只有插件确有独立分支或已知兼容风险才补针对性验证。

- **Host 按操作系统**：在适用平台验证加载、服务、鉴权、事件和相关文件或进程行为。独立的接口检查留在 Host，不在每个浏览器组重发相同探测。
- **Client 按浏览器引擎**：在真实页面检查交互、渲染、Web API 调用和返回、拒绝、异常及回调处理。允许控制外部输入、记录调用，不允许替身替插件决策、导航或写状态。驱动差异不能成为跳过业务断言的理由；必要输入无法建立时如实报告，不能算通过。
- **两端联通**：保留真实入口、身份、时序、恢复和副作用证据。只核对证明插件行为所需的宿主结果，不绑定无关实现细节。两个入口的最终画面相同，不代表可以合并。

例如[通知验收](plugins/notify-web/README.md)检查投递和点击回调后的真实会话定位，不要求系统展示横幅、回传点击或最终前置窗口。模拟输入须标明来源，不能证明原生行为；原生集成仅作可选排障。

## 选入口

Web 界面只验收 PC 浏览器。保留桌面布局、控件交互、主题和本地化检查，不模拟手机视口或要求移动端适配。

| 命令 | 范围 |
|---|---|
| `node tool/dev.mjs test unit notify-web` | 目标插件类型检查、必要构建和单测；不打交付包、不启 Web |
| `node tool/dev.mjs test real codex-login` | 先完成该插件单测，再验收固定包的加载、Host 能力和适用的全部界面功能（此例包括登录和额度） |
| `node tool/dev.mjs test all` | 公共检查、全部活跃插件单测、当前平台兼容的 Web 插件真实验证和同实例协作检查 |

用插件目录名替换示例 ID。根脚本等价写法：`node --run test -- real role-agent`。`role-agent` 只验证 Host 能力，无需浏览器；隔离契约不证明真实语义记忆或成长效果。需要独立服务与凭据的专项验收不随上述命令自动运行。

所有目标单测完成后才准备真实验证包。Wireit 可以复用构建和候选包，但每次都实际执行所选测试。目标插件与辅助包按包名去重，在一次性 Web profile 中各安装一次。浏览器用例分开上下文和会话，共享服务端状态；协作检查不重装、不重复配置登录路由。

固定包验收同时核对安装字节和加载来源。DSH 查找 bundle 时先查启动器所在的安装目录，再查 profile。为防止仓库同名链接遮蔽已安装包，验收在本次工作目录中复制工作区 CLI 的清单和 `lib/`，仅将待验收包名链接到测试 profile 的安装目录。Web 启动和 `--dump-config` 共用这个入口，目标缺失或解析目录不符时停止。开发链接和外部安装不使用此入口。

## 按变更验证

```sh
base=$(git merge-base HEAD origin/main)
node tool/dev.mjs ci --base "$base" --plan
node tool/dev.mjs ci --base "$base"
```

- `--plan` 只输出范围和 `needsBrowser`，不运行测试。实跑重新计算范围。基准须为可解析的非零提交 SHA；若缺历史，先获取对应提交。
- 本地比较工作树，包含未忽略的新文件；CI 比较检出的提交。PR 取与目标分支的合并基点，主分支推送取事件的 `before`。
- 仅编辑插件根目录的 `README.md` 时，检查链接、示例和格式，不触发插件单测、打包或真实验证。删除必需的 README 或同时修改其他交付文件时，仍按对应变更选择检查。
- 按改动取并集。纯逻辑和插件单测通常只跑单测；混合职责、Host、界面和真实测试改动还跑真实验证。共享库追踪使用方。仓库流程跑对应公共检查。无法归属时报错，不猜测范围。
- 依赖升级或 `test/integration/` 下协作用例及专属输入的增删改触发全仓验证。仅影响多个插件不等于全仓，不额外执行协作。无适用检查时 `not-applicable` 退出 0，不算通过。

## 查结果

以命令输出的本次报告为准。v3 报告列出范围和每项结果；首次失败停止后续步骤，未到达项为 `not-run`。缺项、重复、清理或写报告失败都不能通过。

- 登记正式包后的报告：`dist/verification/<run>/report.json`。其余报告：`.tmp/tests/<run>/report.json`。
- 工作目录：`.tmp/tests/<run>/work/`。成功即清理；失败按报告中的 `diagnostics` 定位日志和可用的 trace。不要提交或公开认证信息、截图和 trace。
- 失败先看 `runErrors` 的 `primary`（没有对应检查的运行异常），否则看首个 `failed` 的 `owner`、`id` 和 `error`。`teardown` 和 `repo/cleanup` 可能记录独立收尾错误。运行失败可以没有失败检查；旧报告可能没有 `runErrors`。
- Node 测试最多展示三条不同失败摘要。`declared` 是用例声明位置，不是断言位置；`compiled` 指编译后的文件。完整断言和堆栈看 `evidence` 指向的 TAP，路径相对 `diagnostics`。提前退出或证据不完整时可能只有退出码、信号或阶段。
- 浏览器只有明确的断言 ID 和已验证的进度一致时才标记对应项失败。组名不是失败用例；启动、超时、中断或关闭异常不归给下一项。`not-run` 表示没有可确认的完成结果，包括未到达或被中断。截图、日志等仅在现场留存期间可用。
- 普通失败保留七天后，推送前钩子可清理已登记的 `work/`。`node tool/dev.mjs test-env-clean` 预览，追加 `--apply` 才执行。报告、正式包、未确认退出的现场不清理。不要按 PID 自动删除遗留锁。
- `pack` 只产包；单测或纯打包不会刷新验收。真实验证登记后即使失败或中断，也不回退旧成功。验证结束不会向用户环境安装。另见[严格安装](../tool/README.md#正式安装与状态查询)。

## 给插件添加用例

在 `test/plugins/<id>/` 下按以下约定添加文件，不用在执行器中登记插件 ID。停更插件的历史用例不参与执行。

1. `unit/**/*.test.ts`：用 `node:test` 编写单测，辅助模块不加 `.test.ts` 后缀。单测不应依赖已启动的服务或个人配置。
2. `real/host.ts`：导出异步 `check(url, cookie, signal)`，用真实能力断言证明结果，失败抛错。需要启动前配置时再导出同步 `prepare(all)`，返回 `{ fixtures, patch }`。参见 [角色 Host 契约](plugins/role-agent/real/host.ts)。不要记录认证信息。
3. 有 Client 时在 `real/cases.json` 声明浏览器组，入口与清单同目录。Host-only 不建空清单。以下为单组格式示例：

```json
[
  { "entry": "browser.ts", "checks": ["opens-panel", "shows-status"] }
]
```

`entry` 只写 `.ts` 或 `.mjs` 文件名，`checks` 是预先确定的非空检查 ID 列表，同一插件内不得重复。浏览器入口复用 [浏览器辅助函数](../tool/test/harness/browser-results.ts)，每个断言通过后才记录对应 ID。可参考[登录双组清单](plugins/codex-login/real/cases.json)和[压缩次数用例](plugins/compaction-count/real/browser.ts)。若必须在无会话时执行，声明 `requiresEmptySession: true`；整轮仅允许一组，排在其他浏览器组前面。

`prepare` 和浏览器组的 `fixtures` 填仓库相对目录，如 `test/plugins/role-agent/fixtures/contract` 或 `test/fixtures/web-hello`。模拟包需有 `package.json`；同一包不能对应多个来源。专属素材留在本插件的 `fixtures/`，多处共用才提至 `test/fixtures/`。用例负责场景状态恢复，不自行启动另一轮验证。

## 工具、协作与专项验收

- `test/tool/<流程>/**/*.test.ts` 测工具本身。`real/` 下的用例进入公共后置，其余进入前置。`build`、`pack` 对应构建组，`dev`、`install` 对应安装组，`test` 对应测试组，`repo` 按初始化、构建和共享依赖分组。工具测试可以直接调用被测模块；测试执行、环境管理和清理在 [tool/test](../tool/test/)，见[工具指南](../tool/README.md)。
- [协作清单](integration/cases.json)和[协作用例](integration/browser.mjs)只在全仓验证中运行，沿用主验证的服务。关闭服务后核验安装字节，再执行公共后置。
- 专项场景放在 `test/plugins/<id>/acceptance/`，启动和汇总入口在 `tool/test/acceptance/`。这些场景不随 `test all` 或 CI 执行。涉及账户、付费调用、外部服务或桌面操作时，先核对授权和前置条件，见[通知人工验收](plugins/notify-web/acceptance/README.md)与[角色专项验收](plugins/role-agent/acceptance/README.md)。

# 测试指南

在 Linux 或 macOS 的仓库根目录执行。先按[环境输入](../docs/configuration-v2.md)运行 `sh scripts/init.sh`；有界面检查时准备测试浏览器。真实验证需要本地端口，安装依赖可能需要网络。开发实例可以保持运行，测试不使用开发或日常 profile。

## 选入口

| 命令 | 范围 |
|---|---|
| `node scripts/dev.mjs test unit notify-web` | 目标插件类型检查、必要构建和单测；不打交付包、不启 Web |
| `node scripts/dev.mjs test real codex-login` | 先完成该插件单测，再验收固定包的加载、Host 能力和适用的全部界面功能（此例包括登录和额度） |
| `node scripts/dev.mjs test all` | 公共检查、全部活跃插件单测、当前平台兼容的 Web 插件真实验证和同实例协作检查 |

用插件目录名替换示例 ID。根脚本等价写法：`node --run test -- real role-agent`。`role-agent` 只验证 Host 能力，无需浏览器；隔离契约不证明真实语义记忆或成长效果。需要独立服务与凭据的专项验收不随上述命令自动运行。

所有目标单测完成后才准备真实验证包。Wireit 可以复用构建和候选包，但每次都实际执行所选测试。目标插件与辅助包按包名去重，在一次性 Web profile 中各安装一次。浏览器用例分开上下文和会话，共享服务端状态；协作检查不重装、不重复配置登录路由。

## 按变更验证

```sh
base=$(git merge-base HEAD origin/main)
node scripts/dev.mjs ci --base "$base" --plan
node scripts/dev.mjs ci --base "$base"
```

- `--plan` 只输出范围和 `needsBrowser`，不运行测试。实跑重新计算范围。基准须为可解析的非零提交 SHA；若缺历史，先获取对应提交。
- 本地比较工作树，包含未忽略的新文件；CI 比较检出的提交。PR 取与目标分支的合并基点，主分支推送取事件的 `before`。
- 按改动取并集。纯逻辑和插件单测通常只跑单测；混合职责、Host、界面和真实测试改动还跑真实验证。共享库追踪使用方。仓库流程跑对应公共检查。无法归属时报错，不猜测范围。
- 依赖升级触发全仓验证。仅影响多个插件不等于全仓，不额外执行协作。无适用检查时 `not-applicable` 退出 0，不算通过。

## 查结果

以命令输出的本次报告为准。v3 报告列出范围和每项结果；首次失败停止后续步骤，未到达项为 `not-run`。缺项、重复、清理或写报告失败都不能通过。

- 登记正式包后的报告：`dist/verification/<run>/report.json`。其余报告：`.tmp/tests/<run>/report.json`。
- 工作目录：`.tmp/tests/<run>/work/`。成功即清理；失败按报告中的 `diagnostics` 定位日志和可用的 trace。不要提交或公开认证信息、截图和 trace。
- 普通失败保留七天后，推送前钩子可清理已登记的 `work/`。`node scripts/dev.mjs test-env-clean` 预览，追加 `--apply` 才执行。报告、正式包、未确认退出的现场不清理。不要按 PID 自动删除遗留锁。
- `pack` 只产包；单测或纯打包不会刷新验收。真实验证登记后即使失败或中断，也不回退旧成功。验证结束不会向用户环境安装。另见[严格安装](../docs/profile-install.md)。

## 找用例

`src/plugins/<id>/` 放插件单测与真实探针，`src/common/` 放仓库检查、环境用例和共用工具，`src/integration/` 放协作场景。`src/runner/` 编排执行，`contracts/` 声明浏览器功能与必测项，`fixtures/` 提供测试素材。目录中的层级名不是命令。停更插件的历史用例不参与执行。

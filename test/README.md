# 测试目录

使用普通 Node 26.15.0、pnpm 11.28.5 和 workspace DSH 0.3.0-rc.2。先运行 `pnpm install --frozen-lockfile`。当前 L5、L6 与固定包 v2 报告要求精确的 `v26.15.0`；旧 v1 只供历史核验。

先按归属找目录，再按测试层级找文件。

| 目录 | 测什么 |
|---|---|
| `src/common/l1/` | 脚本、配置、宿主复用、清理、Git hook 等通用逻辑 |
| `src/common/l2/` | 独立发现全部活跃插件，逐包检查打包契约 |
| `src/runner/` | L4/L5/L6、CI 和固定包验证的测试阶段编排 |
| `src/integration/l6/` | 同一 profile／Web／浏览器里的插件组合场景 |
| `src/common/l4/` | 安装／加载／认证 HTTP 公共断言及 Host 能力分派 |
| `contracts/` | 由安装与测试共同读取的受信覆盖策略；当前为 v1，报告不能自定检查清单 |
| `src/common/l3/` | 构建、安装、报告与测试生命周期的集成行为 |
| `src/common/environment/` | fast/real 环境套件，含真实冷安装和目标隔离 |
| `src/common/harness/` | 共用的 fixture、模拟 Context、打包和进程辅助工具 |
| `src/plugins/notify-web/` | 通知插件及通知共享库；内部为 l1、l3、l4、l5 |
| `src/plugins/codex-login/` | 登录与额度；内部为 l3、l4、l5 |
| `src/plugins/role-agent/` | 角色插件；内部为 l3、l4、acceptance |
| `fixtures/common/` | Web 基线和场景不匹配等通用素材，不是正式插件 |
| `fixtures/plugins/role-agent/contract/` | 角色插件真实能力契约素材 |

停更插件的旧测试留在 `archive-plugins/<id>/tests/`，不进入当前测试集合。

在仓库根执行，命令不因目录整理而改变：

```sh
node scripts/dev.mjs test                     # 全部 L1–L3
node scripts/dev.mjs test --only l1           # 通用和插件专属的全部 L1
node scripts/dev.mjs test --only l2,l3
node scripts/dev.mjs l4                     # 一次性 profile 的安装／加载与能力契约
node scripts/dev.mjs l5 --suite codex-quota --test-browser chromium
node scripts/dev.mjs l5 --list
node scripts/dev.mjs l6 --test-browser chromium # 当前目标兼容插件统一安装后的集成验证
node scripts/dev.mjs test-env --suite fast
node scripts/dev.mjs ci --suite notify-web --integration # 环境 all → 类型 → L1–L3 → L4 → 明确选择的 L5 → L6
```

L4/L5/L6 的实现均位于 test/。`scripts/src/commands/{l4,l5,l6,ci,verify-artifacts}.ts` 保留薄适配，通过 `core/test-entry.ts` 编译并动态加载 `src/runner/` 中的入口；上下文在同一进程传递。开发／安装共用的进程、工具链、资源锁、脱敏和通用证据读取继续位于 scripts/core。

测试命令自动准备编译输出，不要求先运行其他测试。`tsconfig.runtime.json` 把执行器、探针和公共设施编译到 `.runtime/`；L5 再用 `tsconfig.browser.json` 编译通知浏览器入口到同一输出。普通 build／install／status／help 不编译测试，fast 环境测试不编译浏览器入口。L1–L3 与环境套件保留各自的编译／发现流程，分别使用 `.build/`、`.build-env/`，不会清空 `.runtime/`。

角色插件 acceptance 是需相应服务／凭据的独立验收脚本，不随 node:test 自动执行；它会先准备脚本和测试运行模块，产品 lib 仍需预先构建，见该目录 README。全部生成目录不手改、不提交，报告与临时环境仍存入仓库 `.tmp/`。

L5 已按 `notify-web`、`codex-login`、`codex-quota` 拆分；裸 l5 返回选择提示，多项需重复 --suite，不提供 --all。额度只安装 codex-login 与最小 web-ui-support，不执行通知／登录业务用例。报告 v2 保存各 suite 的独立 home、实际自定义 bundle、浏览器检查与清理。L6 独立执行 I1–I4，共同安装所有目标兼容的活跃插件；它不循环独立 L5。固定批次必须含完整组合与精确 tools.dsh，旧／错 host 批次不能用于 L6。实施与验收见 [功能隔离方案](../docs/archive/l5-feature-isolation-plan.md)。


CI 的 `--integration` 单独请求 L6；无适用 L5 时用 `--no-l5-reason <原因>`，报告记不适用及原因，不生成 L5 通过证据。固定包 `verify-artifacts --manifest <清单> --suite <功能>` 只运行所选 L5；完整兼容批次自动执行 L6，部分批次不能声明组合通过。显式 `--integration` 拒绝部分批次。报告 v2 分列 featureCoverage、包 coverage 和 integration：仅额度通过时，同包登录仍未覆盖。旧 v1 仅供历史核验，不能作为当前安装覆盖证据。`--check` 必须重复相同的显式功能范围。

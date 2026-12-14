# 测试目录

使用普通 Node 26.15.0、pnpm 11.28.5 和 workspace DSH 0.3.0-rc.2。在仓库根目录先运行 `pnpm install --frozen-lockfile`。浏览器准备与环境变量见[环境输入](../docs/configuration-v2.md)。

先按归属找目录，再按测试层级找文件。

| 目录 | 测什么 |
|---|---|
| `src/common/l1/` | 脚本、配置、宿主复用、清理、Git hook 等通用逻辑 |
| `src/common/l2/` | 独立发现全部活跃插件，逐包检查打包契约 |
| `src/runner/` | 快速测试、环境、清理、L4/L5/L6、CI 和固定包验证编排 |
| `src/integration/l6/` | 同一 profile／Web／浏览器里的插件组合场景 |
| `src/common/l4/` | 安装／加载／认证 HTTP 公共断言及 Host 能力分派 |
| `contracts/` | 受信覆盖策略与功能归属；报告不能自定检查清单 |
| `src/common/l3/` | 构建、安装、报告与测试生命周期的集成行为 |
| `src/common/environment/` | fast/real 环境套件，含真实冷安装和目标隔离 |
| `src/common/harness/` | 共用的 fixture、模拟 Context、打包和进程辅助工具 |
| `src/plugins/notify-web/` | 通知插件及通知共享库；内部为 l1、l3、l4、l5 |
| `src/plugins/codex-login/` | 登录与额度；内部为 l3、l4、l5 |
| `src/plugins/compaction-count/` | 压缩次数投影、加载与浏览器场景 |
| `src/plugins/role-agent/` | 角色插件；内部为 l3、l4、acceptance |
| `fixtures/common/` | Web 基线和场景不匹配等通用素材，不是正式插件 |
| `fixtures/plugins/role-agent/contract/` | 角色插件真实能力契约素材 |

停更插件的旧测试留在 `archive-plugins/<id>/tests/`，不进入当前测试集合。

## 按目的选择入口

在仓库根目录执行，不进入插件目录直接调用 Wireit。根脚本别名有 `node --run test:plugin -- notify-web`、`node --run test:repo`、`node --run test:integration`。

```sh
node scripts/dev.mjs test plugin notify-web
node scripts/dev.mjs test plugin notify-web --accept
node scripts/dev.mjs test plugin codex-login --accept --suite codex-quota
node scripts/dev.mjs test repo
node scripts/dev.mjs test repo --real
node scripts/dev.mjs test integration
```

- `test plugin ID` 检查所选插件并准备必要依赖，限定编译和执行该插件的 L1/L3，不打交付包、不启动 Web。目前只有本地 `compaction-count` 的单文件内存投影组允许复用成功结果；`reused` 带原来源，缺少可核验证据则重跑。正式 CI 不用它代替实测。
- `--accept` 改走单包真实验收，不包含快速测试。自动准备插件包、验证 L4 和所属 L5；Host-only 插件检查登记的能力契约。可重复 `--suite` 选择本插件功能。`codex-login` 默认覆盖登录和额度，只选额度时会标明登录未跑。用 `l5 --list` 查询当前登记项。
- `test repo` 运行不依赖插件构建产物的公共 L1/L3、L2 发现与夹具契约及 fast 环境检查；`--real` 改用环境 all，包含冻结安装和真实宿主，部分用例需要浏览器。这不等于插件验收。
- `test integration` 只验证当前 Web 平台全部兼容插件同批安装后的组合 I1–I4（L6），不能代替独立功能验证。各 L5 使用独立 profile 与浏览器环境，只有同一组合内共享现场。

单包验收、`verify-artifacts`、指定清单的 `l4` 和单独调用的 `l5` 按需编译测试入口到 `test/.tmp-accept-*`。需要 L4 探针时只选清单内与当前 Web 平台兼容的插件。全仓和 CI 执行器仍使用 `test/.runtime/`。无论哪种入口，L5 只为需要编译的所选浏览器脚本创建 `test/.tmp-browser-*`。两类临时编译目录在相应任务退出时清理，`--keep` 保留的是测试现场，不是编译目录。

## 复验指定批次

```sh
node scripts/dev.mjs pack plugin notify-web
# 将 MANIFEST 换成上一步输出的 dist/batches/<批次>/manifest.json 路径
node scripts/dev.mjs verify-artifacts --manifest MANIFEST --suite notify-web
node scripts/dev.mjs verify-artifacts --manifest MANIFEST --suite notify-web --check
```

新 v2 清单记录范围、来源、工具及包摘要；发布摘要与清单、tgz 一起保留，旧 v1 清单按原范围读取。显式批次不要求仍是最新指针或源码未变，缺包、损坏或消费中替换均失败，不补编插件、不换包。只测安装与加载可用 `l4 --manifest MANIFEST`。

`verify-artifacts` 先跑 L4；含适用 Client 时须显式选择 L5。完整兼容批次自动追加 L6，部分批次不能请求 `--integration`。v2 验收报告保存在 `dist/verification/<批次>/web-<平台>.json`，分列包、功能和组合覆盖。重验先使旧成功失效；`--check` 须重复原功能范围，只读核验证据，不启动实例或生成新结论。旧 v1 报告不能证明当前覆盖。

## 全仓 CI 与兼容入口

```sh
node scripts/dev.mjs test                     # 全部 L1–L3
node scripts/dev.mjs test --only l1           # 通用和插件专属的全部 L1
node scripts/dev.mjs test --only l2,l3
node scripts/dev.mjs l4                     # 一次性 profile 的安装／加载与能力契约
node scripts/dev.mjs l5 --suite codex-quota --test-browser chromium
node scripts/dev.mjs l5 --list
node scripts/dev.mjs l6 --test-browser chromium # 当前目标兼容插件统一安装后的集成验证
node scripts/dev.mjs test-env --suite fast
node scripts/dev.mjs ci --suite notify-web --integration
```

CI 依次执行环境 all、类型检查、准备当前源码批次、L1–L3、源码 L4、所选 L5，`--integration` 追加 L6。没有适用 L5 时用 `--no-l5-reason <原因>` 替代 `--suite`，不算功能通过。L5/L6 复用同一批次；ART-04-real 与 ART-06 同跑时共用准备、分别判定。Actions 每个平台在主任务执行一次环境套件，兼容检查名只核对上游结果，不表示额外跑了一套。

环境报告在 `.tmp/environment-tests/`，本次 CI 汇总在 `.tmp/ci/run-*/report.json`，最近一次另写 `.tmp/ci/last-report.json`。CI 核对当前来源、工具、平台、批次和本次报告；缺失或过期不通过。真实测试使用临时 home、profile 和工作区，成功后清理可变数据并保留报告与日志；失败或 `--keep` 保留现场。不要提交或公开包含令牌的日志、截图和 trace。

普通构建、安装、查询和帮助不编译测试。角色插件的 `acceptance/` 另需真实服务与凭据，不随 `node:test` 自动执行，运行前准备插件 `lib/`；隔离的 Host 能力契约不能证明真实语义记忆或成长效果。

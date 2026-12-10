# 已下线配置系统清理记录

## 1. 结论摘要

2026-12-10（Asia/Shanghai）按用户“能否先清理掉”的授权，已删除旧本机 JSON 配置初始化、迁移、命名目标管理实现和静态 schema/example；现用能力、安全检查与有效测试保留。代码及相关回归已完成；用户随后明确授权提交本轮清理，不推送。实现 commit 以本文件的 Git 历史追溯。

## 2. 范围

只清理仓库遗留实现及其测试依赖，不进行整套 scripts 模块重构，不新增工具工程或配置格式，不安装到日常环境，不读取、迁移或删除真实旧配置、备份、锁、pending 或个人 patch。已有无关文档改动保持原样。

## 3. 清理前现状与基线

基线为 `a591d18f6bc5e6a2a9b3d3903499788a3a8d2072` 加本轮未提交工作区。公开开发/安装入口已经分离且不读取旧 JSON，但旧命令、schema 和测试初始化依赖仍残留。历史职责见[分离方案](development-delivery-separation-plan.md)，原阶段完成事实不因本轮删除而撤销。

## 4. 具体处理

- 删除旧配置命令、目标注册表命令、v1→v2 迁移和旧配置事务；删除三份旧 JSON 模板/schema，以及根 package scripts 中 `config` / `stable-install` 别名。
- [配置类型模块](../scripts/src/core/config.ts) 只保留现用目标、覆盖参数、运行设置类型及环境值读取；不再提供磁盘配置加载/校验 API。
- 原样保留摘要与路径包含/祖先链接检查，归入 [fs-safety](../scripts/src/core/fs-safety.ts)。[显式目标校验](../scripts/src/core/formal-target.ts) 保留实时身份与隔离防护，仅删除持久绑定、历史发现和上下文包装。
- 测试改用 [runtimeFixture](../test/src/common/harness/runtime-fixture.ts)；遗留文件按需直接构造为无效哨兵，不再依赖旧 init/schema/example。旧测试中的有效 YAML、HMR、引擎与 Web 参数断言保存在 [Web patch/tooling 测试](../test/src/common/l1/web-patch-tooling.test.ts)。
- 真实产物测试改用显式浏览器/超时参数，消除“写旧 JSON 却未被当前命令读取”的假设置。
- 保留两行 [bootstrap 退役提示](../scripts/bootstrap.mjs)、旧本机数据的忽略规则以及历史恢复说明；精确删除本机八份对应孤立编译输出，没有清空数据目录。

## 5. 里程碑

引用审计、实现删除、fixture 更新、安全回归、构建与测试、独立静态审查均完成；按后续授权单独提交本轮，推送不在操作范围。

## 6. 决策记录

此次是删除旧系统，不是把旧事务换名搬到新目录。仍有效的环境读取、安装身份复检和路径保护不能随旧配置一起删除；已移除的命名目标参数继续明确拒绝，不恢复兼容注册表。

## 7. 风险与边界

旧 JSON 的 `$schema` 引用可能失去编辑器提示，不为此改写用户文件。遗留事务的人工恢复仍需先核对进程、备份 manifest 和哈希。测试仅在 Linux / Node v24.15.0 / DSH 0.2.2-rc.5 执行；Windows、macOS、完整 real 环境套件、L5/L6 和完整 CI 本轮未执行，不引用历史结果冒充通过。

## 8. 验收状态

| 检查 | 当轮结果与证据 |
|---|---|
| 脚本及测试编译 | scripts、L1–L3、environment 类型检查通过 |
| 插件类型及构建 | `node scripts/dev.mjs build --check` 与 `test` 内实际 build 通过 |
| 全部 L1–L3 | `node scripts/dev.mjs test`：510 项，509 通过、1 项 Windows 专属跳过、0 失败 |
| fast 环境 | 28 项通过；[最终报告](../.tmp/environment-tests/run-j5qcx2/report.json) |
| 真实 L4 | 11 步通过，包括 link、真实 Web、场景不匹配、tarball、清理；[最终报告](../.tmp/l4/run-5LmPh5/report.json) |
| 安全条件变异 | 隔离内存替换模块后，分别去掉越界保护、链接保护，两项变异均被新增测试捕获；生产源码/输出未被变异；[报告](../.tmp/legacy-config-cleanup/mutations-lXYIHa/report.json) |
| 清理孤立输出后复验 | 再编译 scripts，类型检查两套测试；15 项定向回归，14 通过、同一 Windows 专属项跳过 |
| 独立审查 | 正确性、可读性、架构、安全、性能五轴静态审查批准，无必须修正项；不替代执行测试 |
| 引用与文档 | 旧 API/schema 引用清零；相关本地链接与 `git diff --check` 通过 |

## 9. 实施结果与修正

首轮 L4 在临时 profile 安装测试包时，系统 pnpm store SQLite 报 `unable to open database file`，[失败报告](../.tmp/l4/run-Q6izb6/report.json) 保留。放宽本次文件访问权限后，沿用同一系统 store 和一次性 DSH home/profile 重试通过；没有改代码掩盖失败，没有切换独立 store，没有操作日常 profile。

测试证据路径位于被忽略目录，后续清理可能失效；本轮构建/测试针对当时未提交源码，随后只补充本记录及文档链接，不声明旧固定包可在后续文档/提交变化后直接复用。

## 10. 当前未完成事项与下一步

本轮授权范围已完成，无待修复项。用户随后要求“直接提交 commit”，因此仅提交本轮清理实现、测试及相关文档；已有无关文档改动不纳入，不推送或安装到日常环境。后续 scripts 简化若继续，单独确定范围，不扩展本轮。

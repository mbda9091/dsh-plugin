# 文档导航与状态清单

目标：`docs/` 顶层只保留本索引。日常操作看对应目录的 README，历史实施与验收记录查[归档索引](archive/README.md)，角色 Agent 单独看[专题导航](companion/README.md)。

## 当前使用与约定

[仓库与安全扫描](../README.md#安全扫描) · [环境与工具](../tool/README.md) · [开发 Web](../profiles/web/README.md) · [测试与 CI](../test/README.md) · [正式安装](../tool/README.md#正式安装与状态查询) · [插件开发](../plugins/README.md) · [插件目录](../CATALOG.md)

## 进行中的方案

- [测试报告排障优化](plans/test-report-diagnostics.md)：已实施，待验收；仅优化失败定位与归因。

## 顶层清单

2026-12-17：顶层方案均已归档。历史实施及验收记录见[归档索引](archive/README.md)，持续维护的角色 Agent 资料见[专题导航](companion/README.md)。

### 浏览器测试优化

- [PC 浏览器验收范围调整](archive/pc-web-test-scope.md)：取消手机视口要求，不改变历史运行结果。
- [macOS 通知浏览器测试提速](archive/macos-notify-browser-plan.md)：本机及远端 macOS 验收通过。

### 工程重构三轮记录

1. [研发流程轻量化](archive/scripts-refactoring-plan.md#wireit-close)
2. [工程维护轻量化](archive/engineering-maintainability-plan.md#mac-validation)
3. [工具与测试分离](archive/tool-and-test-layout-plan.md#mac-validation)

第二、三轮的 PC 浏览器与语言检查已在 [#70](https://github.com/mbda9091/dsh-plugin/actions/runs/49989002679) 双平台差异验证中通过，非全仓重跑。此前 #67、#68 的结果保留在归档正文。

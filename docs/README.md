# 文档导航与状态清单

目标：`docs/` 顶层只保留本索引。日常操作看对应目录的 README，历史实施与验收记录查[归档索引](archive/README.md)，角色 Agent 单独看[专题导航](companion/README.md)。

## 当前使用与约定

[仓库与安全扫描](../README.md#安全扫描) · [环境与工具](../tool/README.md) · [开发 Web](../profiles/web/README.md) · [测试与 CI](../test/README.md) · [正式安装](../tool/README.md#正式安装与状态查询) · [插件开发](../plugins/README.md) · [插件目录](../CATALOG.md)

## 顶层清单

2026-12-17：顶层仅保留两份待跨平台验收的工程重构方案。旧工程建设、通知及其他插件方案已按实际交付范围移入[归档索引](archive/README.md)。

### 工程重构三轮记录

[第一轮：研发流程轻量化](archive/scripts-refactoring-plan.md#wireit-close)已完成并归档，不计入顶层。第二、三轮仍在顶层：

| 方案 | 当轮状态 | 待确认 |
|---|---|---|
| [第二轮：工程维护轻量化](engineering-maintainability-plan.md) | 四批已实施，`c92a494` 切换为按变更验证 | macOS 验收、分支保护要求 |
| [第三轮：工具与测试分离](tool-and-test-layout-plan.md) | M1–M4 已实施，`f33b483`；Linux 全仓与差异验证各 79/79 | macOS 验收 |

两轮合入 `main` 后的 [Plugin tests #67](https://github.com/mbda9091/dsh-plugin/actions/runs/49869417092)（`827923d`）失败：[Ubuntu 通过](https://github.com/mbda9091/dsh-plugin/actions/runs/49869417092/job/153675289014)，[macOS 未获运行器，任务取消](https://github.com/mbda9091/dsh-plugin/actions/runs/49869417092/job/153675288640)。四个兼容检查仅转发矩阵结果。应重跑失败任务，核对 macOS 实际执行结果。此记录不覆盖合并后的本地改动。

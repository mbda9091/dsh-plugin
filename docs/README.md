# 文档导航与状态清单

目标：`docs/` 顶层只保留本索引。日常操作看对应目录的 README，历史实施与验收记录查[归档索引](archive/README.md)，角色 Agent 单独看[专题导航](companion/README.md)。

## 当前使用与约定

[仓库与安全扫描](../README.md#安全扫描) · [环境与工具](../tool/README.md) · [开发 Web](../profiles/web/README.md) · [测试与 CI](../test/README.md) · [正式安装](../tool/README.md#正式安装与状态查询) · [插件开发](../plugins/README.md) · [插件目录](../CATALOG.md)

## 顶层清单

2026-12-17：两份工程重构方案待跨平台验收。[PC 浏览器验收范围调整](pc-web-test-scope.md)取消手机视口要求，不改变历史运行结果。已归档方案见[归档索引](archive/README.md)。

### 浏览器测试优化

[macOS 通知浏览器测试提速](macos-notify-browser-plan.md) · 本机回归通过，待远端 macOS 验证。不调整 Ubuntu 或 CI 门禁。

### 工程重构三轮记录

[第一轮：研发流程轻量化](archive/scripts-refactoring-plan.md#wireit-close)已完成并归档，不计入顶层。第二、三轮仍在顶层：

| 方案 | 当轮状态 | 待确认 |
|---|---|---|
| [第二轮：工程维护轻量化](engineering-maintainability-plan.md#mac-validation) | 四批已实施；原范围本机 macOS 全仓 79/79，`main` 无必需检查 | PC 远程矩阵、本机语言断言；扫描策略回退见原文 |
| [第三轮：工具与测试分离](tool-and-test-layout-plan.md#mac-validation) | M1–M4 已实施；本机已修正并复验中断报告 | 浏览器复验与远程矩阵，未关闭 |

两轮合入 `main` 后的 [Plugin tests #67](https://github.com/mbda9091/dsh-plugin/actions/runs/49869417092)（`827923d`）失败：[Ubuntu 通过](https://github.com/mbda9091/dsh-plugin/actions/runs/49869417092/job/153675289014)，[macOS 未获运行器，任务取消](https://github.com/mbda9091/dsh-plugin/actions/runs/49869417092/job/153675288640)。

2026-12-17 复核 [#68](https://github.com/mbda9091/dsh-plugin/actions/runs/49880794536)（`d886d92`）：[Ubuntu 通过](https://github.com/mbda9091/dsh-plugin/actions/runs/49880794536/job/153715529702)，macOS [首跑](https://github.com/mbda9091/dsh-plugin/actions/runs/49880794536/job/153715530478)与[重跑](https://github.com/mbda9091/dsh-plugin/actions/runs/49880794536/job/154022936157)均在 390px 内置用量栏边界断言失败。四个兼容检查仅转发矩阵结果。两轮均保留在顶层，本机全仓通过不替代远程结果。

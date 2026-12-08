# 压缩次数

在 DSH Web 对话输入框下方、缓存命中率与上下文占用之间显示只读的「压缩 N 次」。数字表示当前会话完整日志中**已成功完成**的摘要压缩事务总数；刷新、切换会话、重启或首次安装后打开旧会话，都从同一份会话日志重建，包含分叉时继承的已完成事务。

压缩执行、自动触发阈值和分叉本身仍由 DSH 负责；插件只统计原生事务事件，不接管或改变压缩行为。

## 适用场景

- 形态：Web（`dsh web` 的浏览器界面）；桌面应用与 headless 不适用。
- 平台：Linux、macOS 宿主。
- DSH：`0.2.2-rc.5`。
- 声明：[package.json](package.json) 的 `dsh.targets` 为 `["web"]` / `["linux","mac"]`。

## 计数规则

一次压缩必须依次留下以下已提交事件，才会在事务结束时加一：

1. `compaction/start`（记录 `compactionId`）；
2. 同一 ID 的 `compaction/summary`；
3. 同一 ID、来源为 `compact-checkpoint` 且 `surfaceOp.op === "replace"` 的 `user/message`；
4. 同一 ID、没有 `error` 的 `compaction/end`。

以下情况不增加计数：摘要失败、提交前取消、历史不足、只裁剪工具输出、缺少任一阶段、重复结束、ID 乱序或错配、分叉切点之后的残缺事务。遇到 `session/end-seed` 会丢弃尚未完成的事务，但保留之前已成功完成的次数。

## 显示

- 已取得当前会话投影时显示；`0` 正常显示为「压缩 0 次」/「0 compactions」。
- 尚未收到投影、无当前会话、插件未加载或旧日志无法回放时隐藏。
- 只读文本沿用宿主次级字号、行高和 `--dsw-alias-label-tertiary` 颜色，不新增按钮、点击行为或持久事件。
- 位置由 `conversation.composer.dock` 的 `order: 2` 固定为缓存命中率之后、上下文占用之前。

## 配置

无配置项。`cordis.patch.yml` 只插入插件行。

## 安装

```sh
node scripts/dev.mjs build
```

在 Web GUI 的 Plugins 页面安装本目录绝对路径：

```text
<仓库>/plugins/compaction-count
```

外部安装使用 `node scripts/install.mjs install --profile <名称>`；固定 tarball 批次可用 `--only @mbda9091/compaction-count` 限定本包。替换已加载的 Host 代码或 Client 后需要重启宿主；浏览器页面也需要刷新。

## 验收状态

2026-12-09 在仓库 Linux 环境（Asia/Shanghai）使用 workspace DSH `0.2.2-rc.5` 和一次性 home 完成：

- L1 归并回归 9 项通过：完整事务、覆盖旧摘要、重复/错配/失败/缺阶段、工具裁剪、seed 边界、重放与检查点恢复。
- L5 `compaction-count`：独立基线无标签；13 项真实 Web 检查通过，覆盖真实 `/compact`、自动 pressure、历史不足、摘要失败、UI 分叉与日志截点、切换/刷新、状态栏同排/边界/宿主控件/中英文/明暗主题/390 px/0/隐藏。
- A4 同 home 进程重启：先写入一条成功压缩且不装插件；装入后旧会话投影为 1，再次压缩为 2，停止并重启 Host 后仍为 2。
- 固定包 `verify-artifacts --suite compaction-count` 通过 Linux Web 覆盖；macOS 仅声明、未实机执行，不据此宣称 macOS 通过。

截图、报告和 trace 保存在本次 `.tmp/l5/`、`.tmp/l4-compaction-count/` 与 `dist/` 证据中，不随包发布。

## 已知限制

- 只统计 DSH `0.2.2-rc.5` 能还原的正式压缩事务；旧日志迁移和回放由 DSH 自身完成。
- 运行中只跟随在线会话日志；宿主在结束事件之后报告的持久化异常不会回滚已显示的在线值，重启后以最终恢复的日志为准。
- 本插件不修改缓存或上下文占用 UI，也不提供手动压缩入口。
- 实机验收目前只有 Linux Web；macOS 未执行，不做通过声明。

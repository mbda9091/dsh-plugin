# Codex 订阅登录

在 DSH 的模型设置页提供 ChatGPT 账号授权面板，复用宿主已有的 `openai-codex` OAuth、凭证保存和刷新。主／子 Agent、工具及审批继续由 DSH 执行，不调用 Codex CLI，不修改 DSH 内部代码。

当前选中 OpenAI Codex 时，在对话输入框的模型名称前显示订阅周剩余百分比；标签说明包含重置时间与采样时间。其他提供方不显示额度。模型列表分组标题的额度尚未实现，后续将由独立模型选择面板组件提供，见[额度方案](../../docs/codex-quota-display-plan.md)。

## 适用场景

适用于 **macOS 和 Linux 上的 DSH Web**，需要 DSH `0.3.0-rc.2` 和普通 Node 26.15.0。浏览器授权应在运行 DSH 的同一台机器上完成。Windows、桌面版、远程浏览器回调和无浏览器部署超出当前支持范围。

## 使用与安装

开发使用 `node scripts/dev.mjs dev-install codex-login` 和 `node scripts/dev.mjs dev-web --no-open`，只进入受管 home。手动调试也可运行 `node scripts/dev.mjs build` 后在 Plugins 页面安装本目录绝对路径。

外部安装前运行 `node scripts/dev.mjs test real codex-login`。登录与额度检查通过后，用 `node scripts/install.mjs codex-login --profile NAME` 安装同一份包（将 `NAME` 替换为目标 profile 名）。

外部安装器将本插件的默认超时配置补入目标 profile 的 `mbda9091/cordis.patch.yml`，保留已有配置；插件 bundle 本身不修改模型路由。开发 home 的授权不会随安装迁移，日常 home 需自行登录。

打开 Settings → Models，先通过宿主设置添加 OpenAI Codex，保持 API Key 为空、使用原生端点及协议，再在页面下方登录。按原生提示选择浏览器或设备码方式；设备码是否开放由账号或 workspace 设置决定。成功显示“已保存授权”后，在正常会话选择该 provider 的模型验证推理。

## 配置

`loginTimeoutMs?: number`：本插件登录尝试上限，默认 `600000`（10 分钟）；原生流程可能更早结束。

`quotaCacheMs?: number`：Host 额度缓存时间，默认 `60000`（1 分钟）。

`quotaRequestTimeoutMs?: number`：Host 额度查询超时，默认 `10000`（10 秒）。额度按可见性、聚焦和授权变化读取，不会发起模型推理。

首次没有额度结果时不显示标签；重新读取期间保持上次状态，新结果返回后替换。切走模型或隐藏页面会停止查询并保留内存中的显示快照，切回时重新检查；确认退出登录后显示“未登录”。

## 已知限制

- 已保存授权只表示本地 grant 存在，不证明套餐、额度或模型可用。
- 额度使用公开凭证服务中已保存的有效 Codex access token，只读兼容 RC.2 锁定的 pi-ai 1.10.0 原生 OAuth grant（`access`、`accountId`、毫秒时间戳 `expires`）；不读凭据文件、refresh token，也不写授权。access 过期或服务端拒绝时显示“授权需更新”，由宿主刷新或在模型设置重新登录后恢复。
- 额度来自 Codex 后台 usage 接口，百分比属于订阅周窗口，不代表精确 token 总量或特定模型可用性。周窗口缺失、未知授权格式、自定义端点和网络故障会明确显示状态；旧采样标为“已过期”。
- 凭证存储只读时不启动登录。重新登录会覆盖同一凭证键；失败或取消不主动删除旧授权。
- 本地退出只删除 `llm-pi-ai/openai-codex` 记录，可能影响同一 home 的其他 profile，不撤销服务端授权。在途请求、取消后的迟到保存和跨进程竞争沿用宿主行为。
- 刷新页面会丢失本页登录句柄；原尝试结束或超时后可重试。不在浏览器持久存储授权链接、设备码或回答。
- 插件卸载保留授权及模型配置；需要删除授权时先点“本地退出”。Host 更新后按宿主提示重启。
- 真实账号登录、推理、审批、子 Agent、重启及自然刷新必须单独验收；模拟交互不证明这些能力。

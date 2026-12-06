# Web L5 fixture

仅供 `node scripts/dev.mjs l4` / `l5` 安装到一次性 profile，不是正式插件，不进入 CATALOG。

- Client 使用宿主 React、locale 和 `conversation.composer.dock`，包含输入/Host 回声与中英切换。
- 测试初始化通过真实 workspace controller 创建临时会话，并写入受支持的会话事件；不调用模型。
- Host 的 `/api/web-hello/seed`、`echo`、`notify` 都经过 DSH Connection 认证。`notify` 仅操作本 fixture 已初始化的会话，用真实审批/回合事件驱动 `notify-web` 的 SSE。
- 提问用例通过真实 Agent 的 tools.execute 执行已注册的 ask_user_question，由执行器提交调用与结果；在 Host 转发边界设置可释放的测试闸门，再放行到真实 Client 卡片，由 Playwright 点击选项并提交答案，不调用模型，不直接注入通知意图。PTC 用例使用原版 PtcExecutor 执行 run_code 内的 ask_user_question，验证子调用开始时不通知、浏览器收到请求后才通知。多标签页用例使用原版 timed 工具，验证收讫页与通知持锁页不同的情况、Web Lock 接管、pending 恢复与回答撤回。
- D0 身份探针只用于默认 legacy 提问：Host 在 `next()` 前给真实请求附加可枚举 `__notifyWeb={protocol:4,hostEpoch,requestId}`；Client 仅记录页面实际收到的元数据与 `wait.callId` 是否缺失，随后原样调用 `next()`。`notify` 的 `question-result` 返回真实执行器结果，供多页运输与回答/取消语义验证；不修改通知协议，也不算单通知验收。
- Playwright 只替换操作系统 `Notification` API；HTTP、会话存储、SSE 与 Client 模块均使用真实实现。
- 空白会话的欢迎页不会渲染 composer dock，因此初始化包含一条有 id/source 的用户消息及完整回合边界。

不要安装到日常 profile；测试端点可以写入会话事件。

- `completion.js` 使用受控模型和子任务 provider，验证真实 Agent、goal、subagent 生命周期与 SSE；覆盖 goal / 普通模式双子任务返回、中间轮静默、goal complete 后最终回复收尾。它不调用外部模型，浏览器通知由 L5 stub 记录，不证明原生弹窗。

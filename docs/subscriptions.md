# 订阅账号与用量

## 凭据安全存储

- **ChatGPT / Codex**：登录和用量凭据都保存在系统加密存储中（Windows 用 DPAPI，macOS / Linux 用系统钥匙串），系统加密不可用时拒绝明文落盘。
- **Claude**：空闲时把 `.credentials.json` 加密存为 `credentials.vault`，仅在登录、查状态或运行 SDK 期间临时解密给官方运行时使用，用完自动清理明文副本。

## ChatGPT / Codex

在 **设置 → 模型与连接** 通过官方 Sign in with ChatGPT 流程（浏览器登录 + PKCE）授权，支持多账号切换与注销。

- **读取 Codex 实时额度**：新版 ChatGPT 登录令牌默认拿不到 Codex 的 5 小时/周限额接口。点击 **「连接 Codex 用量…」** 单独授权同一账号即可实时读取并自动刷新；或者点击 **「导入 Codex 用量…」** 只读导入本机已有的 `auth.json`（过期后需重导或改用独立授权）。
- **额度重置卡**：只在桌面 GUI 设置页提供手动入口，点击前刷新最新状态并弹出二次确认，Agent、TUI 和 WebUI 均不会自动触发。

参考：[OpenAI 授权与会话文档](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions)、[Codex 用量读取实现](https://github.com/openai/codex/blob/main/codex-rs/backend-client/src/client/rate_limit_resets.rs)。

## Claude Pro / Max

在 **设置 → 模型与连接 → Claude Pro / Max 账号** 点击 **「使用 Claude 登录」** 完成官方授权，选好模型即可设为默认；TUI 支持 `/claude login`、`/claude model`、`/claude` 和 `/claude logout`。

- 底层调用官方 `@anthropic-ai/claude-agent-sdk` 及其平台原生运行时，每个账号独立隔离配置目录。
- 所有模型调用在宿主机执行，工具调用、审批和工作区仍完全由 CIBYP 接管；图片以原生图片块传入，不占用多余文本 Token。
- 计费走你的 Claude 订阅额度，不会自动切去扣 API Key 或云平台账单；如需避免超额计费，可在 Claude 官网用量页关闭 Extra Usage。

## OpenCode Zen / Go

- **OpenCode Go**：配置 Go Key 后直接读取 5 小时、周和月额度窗口。
- **OpenCode Zen 免费模型**：按 OpenCode v2 协议拉取可用列表并自动维护会话 ID（保存在 `opencode-sessions.json`），仅对 Zen 免费模型注入兼容工具定义。若免费通道的默认上下文较紧，会采用保守安全窗口，避免触发上游截断。
- 可手动执行 `npm run test:zen` 做在线连通性测试。

## 价格表与用量指示器

- 价格按渠道从 `models.dev` 自动匹配，设置里的价格表支持逐项覆盖（留空继承、填 `0` 免费、删除恢复自动）。
- 订阅账号（ChatGPT / Claude / OpenCode Go）按官方限额计量；页面里的「API 等效消费」仅用于对比估算，不是实际扣款。
- 在 **设置 → 消费与用量上限** 中可切换进度条展示维度（API 等效、5 小时 / 周 / 月限额、最紧迫限额），GUI、Code 侧栏和 WebUI 同步生效，TUI 用 `/usage` 按需查看。

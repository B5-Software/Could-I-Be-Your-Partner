# OpenCode AI SDK 与 Tor 网络隐私

## OpenCode 请求引擎

在 **设置 → 模型与连接 → OpenCode 请求引擎** 中可切换为 **OpenCode AI SDK**，也可以在模型池里为单个 Zen / Go 条目单独指定，并在会话内热切换。

- 底层使用官方 [`@opencode/ai` 2.1.0](https://github.com/anomalyco/opencode/tree/dev/packages/ai) 处理协议编码和流式解析。
- 会话、上下文、工作区、工具执行、审批和用量统计全部留在 CIBYP 内，不会另起一套 Agent 或读取外部凭据。
- 该模式只负责发请求，不额外注入占位工具，也不改写系统提示词；遇到服务商明确拒绝时会立刻停止重试。

## Tor 网络隐私

打开 **设置 → 网络隐私**，开启「通过 Tor 发送主机网络请求」并点击「连接 Tor」即可（默认关闭，可设为随后台自动启动）。GUI、WebUI 和 TUI `/config` 共用同一份配置。

- 使用内置的官方 Tor 二进制（SHA-256 校验），支持 obfs4、Snowflake、WebTunnel、meek 网桥（内置常用 meek 配置，也支持手填网桥）。
- 隐私出口与远程控制用的洋葱服务完全隔离，SOCKS 端口只监听本机 `127.0.0.1`。
- **生效范围**：主机发出的所有 HTTP/HTTPS 请求（模型调用、模型目录、网页工具等），域名解析也走 Tor；本地回环保持直连。外部浏览器、终端子进程、邮件（SMTP/IMAP）和底层 ping 不走此通道。
- **断网保护（Fail-Closed）**：开启后，如果 Tor 尚未就绪或断线，范围内的请求会直接拦截，绝不静默切回直连，避免暴露真实 IP。只有首次下载 Tor 运行时本身会走原网络。

> 提示：Tor 只隐藏你的网络出口 IP，不会擦除请求正文里的账号、API Key 或代码内容。

## 对公网提供 WebUI

仓库提供 [Nginx 和 Anubis 配置](../integrations/anubis/README.md)。浏览器先通过 Anubis 挑战，再由 CIBYP 核验登录。需要原生客户端通过公网 HTTPS 连接时，可另行启用独立的 Remote 域名。内置 Tor Remote 继续使用原有洋葱服务入口。

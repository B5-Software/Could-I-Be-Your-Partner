# Anubis 前置网关

此配置为需要对公网提供 WebUI 的实例添加浏览器工作量挑战。CIBYP 和 Anubis 均监听回环地址，由 Nginx 对外提供 HTTPS。浏览器完成 Anubis 挑战后，再由 CIBYP 校验登录和后续调用。网关按来源 IP 限制登录、请求与连接，两个域名合用全局请求和并发上限。 [Anubis 官方 Nginx 指南](https://github.com/TecharoHQ/anubis/blob/v1.28.2/docs/docs/admin/environments/nginx.mdx)

## 部署

1. 在 CIBYP 的 WebUI 设置中启用访问密码与双重认证，把监听地址设置为 `127.0.0.1`。示例使用端口 `3456`。设置不同的端口时同步修改 `anubis.env` 和 `nginx.conf`。
2. 安装 Anubis v1.28.2 和仍接收安全更新的 Nginx。示例已用 Nginx 1.30.8 验证。在同一台机器上运行两个服务。将 `anubis-policy.yaml` 放到 `/etc/cibyp/anubis-policy.yaml`，让 Anubis 服务读取 `anubis.env` 中的环境变量。把 `REDIRECT_DOMAINS` 改为实际 WebUI 域名。 [Anubis 官方安装文档](https://github.com/TecharoHQ/anubis/blob/v1.28.2/docs/docs/admin/installation.mdx) · [Nginx 安全通告](https://nginx.org/en/security_advisories.html)
3. 在 Nginx 的 `http` 上下文加载 `nginx.conf`，并将 `cibyp-proxy.inc` 放到 `/etc/nginx/`。替换 WebUI 域名及 TLS 证书路径。配置包含一个拒绝未知域名的默认 TLS 站点。同一监听地址已有默认站点时，合并默认站点配置。运行 `nginx -t` 后加载配置。对外开放 TLS 入口，保留 CIBYP、Anubis 和指标端口的回环绑定。
4. 浏览器使用 `https://agent.example.net`。完成挑战后在 CIBYP 登录，再验证实时事件、附件上传和 Code 工作台。内置 Tor Remote 可继续使用原有洋葱地址，本机 TUI 和 GUI 继续经本机后台连接。

## 可选的原生 Remote 入口

需要通过普通 HTTPS 连接 Android、Wear OS、桌面 Remote、IDE 或设备时，将 `nginx-native.conf.example` 作为单独的配置文件加载到同一个 `http` 上下文。替换域名和证书路径，并在客户端使用独立的 `https://agent-api.example.net` 地址。该域名仅转发列出的 API 和 WebSocket 请求，客户端可直接采用 CIBYP 的身份验证及权限控制。浏览器版 Code 工作台从 WebUI 域名打开。部署后验证登录、实时事件和断线重连。

## 代理与日志

此示例假设 Nginx 是外部请求到达的第一跳。如果前面还有 CDN 或其他代理，只信任该代理的来源地址，并保留原域名作为回源 TLS SNI 和 HTTP Host。Nginx 会拒绝域名不匹配的请求，并自行设置转发地址。

Nginx 的访问日志默认写入 `/var/log/nginx/cibyp-access.log`，记录主机名、状态码、请求耗时等统计字段。路径、查询参数、引用来源和凭据均省略。Anubis 默认只记录警告及以上级别。Nginx 错误日志和 Anubis 的诊断消息仍可能包含请求路径，应限制这些日志的访问权限。

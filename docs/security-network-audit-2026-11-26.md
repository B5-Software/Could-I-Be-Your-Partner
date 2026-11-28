# Agent 网络安全审计（2026-11-26）

本次检查桌面和 Node 共享后台、WebUI、Tor Remote、浏览器钱包连接器、HTTP 自动化和本机 VM 桌面桥。检查内容包括监听地址、协议入口、身份校验、会话撤销、连接资源和公开新闻的出站网络。范围限于网络与传输。

## 风险与修复

| 入口 | 发现与修复 |
| --- | --- |
| WebUI 与共享后台 | 公共请求原先会先经过通用 JSON 解析。现在先校验来源和凭据，再按路由解析。登录体限制为 8 KiB，Remote v2 JSON 限制为 256 KiB，上传继续使用各路由原有大小上限。禁用请求体解压，登录同时限制来源次数和并发密码校验。读取受保护的请求体后再次校验会话。 |
| WebSocket 与会话 | 升级前检查来源、路由、连接数和待鉴权连接数。限制 WebSocket 帧为 64 KiB，音频和控制帧共用有界队列。注销、到期、凭据变更和会话淘汰会关闭对应已追踪连接。RPC 重试缓存按凭据隔离。 [OWASP WebSocket 安全指南](https://cheatsheetseries.owasp.org/cheatsheets/WebSocket_Security_Cheat_Sheet.html) |
| WebUI Code-OSS | 转发原先依赖工作台路径中的随机票据。HTTP 和 WebSocket 转发现在还要求当前 WebUI 会话，转发时移除 CIBYP Cookie 和授权头，拒绝上游覆盖该 Cookie。 |
| HTTP 自动化 | 显式启用无令牌模式时，触发器仍接受本机客户端。浏览器跨站触发会被拒绝，无令牌模式只接受对应的回环主机地址。请求超时和并发上限覆盖触发器。 |
| 钱包连接器、登录回调与 VM 桌面 | 钱包保留回环、扩展来源和签名校验，并限制未完成握手的连接。ChatGPT 的本机登录回调增加连接数和请求超时。VM 桌面在 WebSocket 升级时核验随机令牌，限制客户端数量、帧大小和转发积压。关闭 VM 桌面桥时断开已建立的连接。 |
| VM 首启配置 | 临时监听器只读取白名单中登记的文件，校验本机和 QEMU 预期的目标地址，拒绝跨站浏览器请求。限制并发、首部超时和请求日志，关闭时断开已进入的连接。 |
| 公开新闻读取 | 直连和普通代理校验全部 DNS 结果，仅连接通过校验的公网地址。代理 CONNECT 目标固定为该地址，TLS 仍校验原域名。重定向逐跳检查，全链路共用超时。Tor 隐私模式保持远端解析，并明确启用 Tor 客户端拒绝内部地址及内部 DNS 答案的选项。 [OWASP SSRF 防护指南](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html) [Tor 配置定义](https://tpo.pages.torproject.net/core/doc/tor/config_8c_source.html) |

## 依赖与剩余暴露

- 更新 `qs`、`fast-uri`、`hono`、`@hono/node-server`、`fast-xml-parser` 和 `nodemailer`。`npm audit --omit=dev` 从 21 个受影响依赖节点降到 14 个，剩余节点均为中危。报告仍列有旧图像识别依赖、路径匹配及上游 Google 客户端的间接依赖。依赖节点数量包含同一问题在依赖链上的传播。 [qs 通告](https://github.com/advisories/GHSA-6pq8-jhm2-2vcw) [Hono Node 通告](https://github.com/advisories/GHSA-qv5m-9pm6-hqp3) [Nodemailer 通告](https://github.com/advisories/GHSA-8c8m-p3m8-cjg8)
- 直接以 HTTP 启用局域网 WebUI 时，传输可见性取决于所在网络。公网使用需要额外的传输保护，例如内置 Tor 洋葱服务，或由 HTTPS 反向代理对外终止 TLS。WebUI 的访问凭据属于管理权限。
- 公网地址固定覆盖公开新闻的受限读取。允许访问内网的通用终端、浏览器、下载器和自定义 RPC 保留各自的执行位置与权限控制。独立分发的二进制及公网 Tor 端到端链路未纳入此次验证。

## 验证

- `npm run check` 通过。991 项单元测试中 988 项通过，3 项因平台条件跳过。389 项 legacy 测试全部通过。
- Electron 专业界面、WebUI 和 TUI 共享后台集成通过，包含实际浏览器 Code-OSS、鉴权会话和文件操作。Node 后台重新打包，并通过隔离的交易所集成。
- 回归覆盖鉴权早于请求体解析、注销关闭会话、公开地址校验、代理固定目标以及 VM 桌面和首启临时服务。测试在本机隔离夹具完成。

## 2026-11-28 复审

- Remote 登录、共享 RPC 和浏览器上传拒绝 HTTP 重定向。桌面 Remote 的 WebSocket 限制握手时间和单消息大小，关闭压缩并拒绝重定向。远程工作台的地址必须指向当前连接的 CIBYP 实例。
- Remote v2 在 WebSocket 升级前核对事件权限和设备凭据。事件投递前重新检查凭据，设备撤销后不能完成尚未结束的注册。WebUI 登录会话不能调用本机后台的关闭命令。
- 上传和 RPC 在进入请求体解析前限制并发。RPC 回复缓存的总量限制为 16 MiB，单条回复缓存限制为 4 MiB。超限时暂存请求 ID 与参数摘要，重复提交收到 409，避免再次执行同一命令。
- 提供可选的 [Anubis 前置网关](../integrations/anubis/README.md)。本机隔离测试覆盖 Nginx 配置检查、Chromium 完成挑战后登录与 WSS、独立原生入口登录与 WSS，以及无凭据 RPC 的拒绝。公网部署和 CDN 代理链未验证。 [Anubis 官方 Nginx 配置指南](https://github.com/TecharoHQ/anubis/blob/v1.28.2/docs/docs/admin/environments/nginx.mdx)
- 重新运行生产依赖扫描，结果仍为 14 个中危依赖节点。没有报告高危或严重级别的节点。
- 复审后 `npm run check` 通过。997 项单元测试中 994 项通过，3 项跳过，389 项 legacy 测试全部通过。Electron 共享后台、Remote 协议和 Mini 到 Micro 模拟器的鉴权连接均通过。

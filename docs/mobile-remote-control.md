# 共享后台与远程客户端

GUI、TUI 和 WebUI 共用同一个后台进程。Agent、自动化、插件、设置和 VM 都由后台统一托管，关掉任意一个前端都不会打断正在跑的任务。所有请求带幂等 ID，断线重连后按游标补全事件。

WebUI 直接复用桌面端 HTML/CSS/JS。运行 `cibyp-webui` 即可在后台拉起（默认仅监听 `127.0.0.1`，需先设好访问密码）；Remote 模式同样连接这套后台，内嵌的 Code-OSS 也可以通过后台代理远程使用。

## Tor 远程穿透

在 **设置 → WebUI** 设好密码和可选二次认证后，即可开启内置 Tor（官方 SHA-256 校验包），直接为本地 WebUI 建立 v3 Onion 隐蔽服务，不需要配置路由器端口转发。

- 支持 obfs4、Snowflake、WebTunnel、meek 网桥，也提供一键填入内置 meek 网桥。
- 隐蔽地址只是传输层隐藏，所有访问仍强制走密码/令牌认证，请保管好访问密码。
- Tor 停止或异常时不会回退为公网明文直连；关闭 WebUI 时自动停止 Tor。

## Android 与 Wear OS 客户端

原生移动客户端维护在独立仓库 [CIBYP-Mobile](https://github.com/B5-Software/CIBYP-Mobile)，手机与手表仅作控制端，文件、工具和模型调用依然在你的电脑后台完成。

- **Android**：Kotlin + Jetpack Compose Material 3，内置 Tor 与网桥支持，支持多电脑管理、聊天、工具审批、待办、桌面小组件与自动同步目标电脑主题；访问令牌由 Android Keystore 加密保存。
- **Wear OS**：通过已配对的手机 Data Layer 转发控制，无需手表扫码，也不向手表下发令牌或密钥；针对低功耗做了轮询节流，自动跟随电脑主题。
- **更新**：在任意端执行 `/update` 都会调用同一套桌面更新服务，安装前需手动确认且任务运行中不会强行重启。

推理摘要与加密保留开关见 [推理显示与保留说明](reasoning-and-verification.md)。

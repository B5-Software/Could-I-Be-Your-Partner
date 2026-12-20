# CIBYP · GUI V3 纯 Rust 原生桌面客户端

GUI V3 是独立运行的 100% 纯 Rust 原生 Windows 客户端：**零 Electron、零 `wry`/Tauri/tao、主窗口零 WebView2**。

- **V1 / V2 与 V3 彻底分离**：Electron / WebUI 仅承载 V1（标签页布局）和 V2（专业侧边栏布局），通过「设置 → 外观 → 打开独立 V3 原生窗口 (Rust)」启动 `cibyp-gui.exe`，复用同一个后台 owner（无重复后台进程）。
- **主窗口（默认 `CIBYPNativeV3`）**：纯 Rust Win32 + GDI 文本 + `tiny-skia` 矢量渲染 + 内嵌 Tabler outline SVG + 原生 Win32 `EDIT` 输入控件（完整中文 IME 支持）。全部侧边栏页面与抽屉均原生实现：Chat、Code、Babe、SuperAgent、Quant（含 `tiny-skia` 图表）、Tools、Skills、Knowledge、Memory、Automation、History、Settings（动态读取 `settings:catalog`）、About（实时 Rust/Node 内存与 GDI 计数）、Todo / Terminal / Downloads / Windows 抽屉与 `Ctrl+K` 命令面板。
- **窗口类工具按需拉起独立原生 COM WebView2 子进程**：`skill-editor`、`automation-editor`、`sanguosha`、`flyingflower`、`undercover`、`idiom`、`guesscharacter`、`cipypcad`、`pcbeda`、`vm-file-manager`、`vm-desktop`、`voice-bar`、`voice-capture` 与 `codeoss` 仅在用户点击打开时才启动 `cibyp-gui.exe --webview-surface <page>`（直连 Win32 + `webview2-com` COM API，无 `wry`），关闭窗口后进程退出并 100% 释放 WebView2 内存。

## 架构与通信

- 主窗口与 `src/gui-v3/bridge.cjs` 通过有界 JSONL 管道通信，优先复用同一用户已有的后台 owner（含 Electron 后台），断线自动重连；默认窗口类名 `CIBYPNativeV3` 支持单实例聚焦唤醒。
- 按需 `--webview-surface` 子进程通过 `AddWebResourceRequestedFilter("https://cibyp.localhost/*")` 与 `SHCreateMemStream` 直接提供白名单本地资源，并通过 `window.chrome.webview.postMessage` + `src/gui-v3/desktop.cjs --surface <page>` 严格校验页面来源与权限白名单，不监听任意 HTTP 端口。
- 严格 CSP 页面（`pcbeda.html`、`vm-file-manager.html`）通过外部 `v3-*-preload.js` 注入 `window.cibypPlatform` 与 `window.cibypSurface`，无内联脚本。
- `resources/gui-v3/cibyp-gui.exe` 由打包流程（`scripts/lib/gui-v3-runtime.cjs` / `eb-before-pack.js`）编译并随安装包分发；运行时自动识别 `<exe>/app` 或 `<exe>/../app.asar.unpacked` 与 `<exe>/../node/node.exe`。

## 启动

在仓库根目录安装 npm 依赖并准备 Windows Rust MSVC 工具链、Windows SDK（窗口类按需工具需要系统 WebView2 Runtime）。修改前端、`webview-client.js` 或 preload 后必须先运行 `npm run build-app-bundle`。

```powershell
npm run build-app-bundle
npm run gui:v3
npm run gui:v3 -- --preview --chat --dark
```

## 测试与构建

```powershell
npm run build-app-bundle
cargo clippy --manifest-path native/gui-v3/Cargo.toml --all-targets --locked -- -D warnings
npm run build:gui:v3
npm run test:gui:v3
node tests/integration/gui-v3-desktop.cjs
npx electron tests/integration/gui-v3-collab.cjs
npm run test:frontend
npm run test:frontend:memory
```

集成测试在独立临时 `CIBYP_USER_DATA`（带 `.v3-test-profile` 标记）与本机模拟模型下运行，避免读写用户真实数据，并在结束时清理自身创建的临时目录。测试会验证纯 Rust 主窗口私有内存低于 80 MiB、主窗口期间 `msedgewebview2.exe` 子进程数为 0、按需拉起的 `--webview-surface skill-editor` 原生 COM 子进程可正常加载，以及导出 8 张 `v3-native-*.png` 截图至 `.cache/screenshots/`。

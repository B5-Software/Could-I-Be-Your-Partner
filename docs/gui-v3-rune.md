# GUI V3 技术评估

目前已有[自研 Windows 原生 Chat 实现](../native/gui-v3/README.md)，可用 `npm run gui:v3` 启动。下面保留早期 Rune 原型的评估，供后续评估跨平台支持时参考。

## 可行性和限制

| 维度 | 结果与决策 |
| --- | --- |
| 原生宿主 | [Rune](https://github.com/anomalyco/rune) 是 MIT 许可的 Rust GUI 框架，仍处于预发布阶段。Windows 上用 MSVC 编译了下方最小程序，运行自带的 `--snap` 成功输出中英文界面。建议固定提交和 Cargo.lock，并封装常用视图，隔离 API 变化。 |
| 现有前端 | [V2](frontend-v2.md) 复用 V1 的页面、事件和组件。Rune 没有能接管这些 DOM 的主题开关。需要重写视图，可复用现有的会话、推理、授权、文件和设置协议。 |
| 桌面能力 | [官方迁移表](https://github.com/anomalyco/rune/blob/dev/ELECTRON.md) 列有多窗口、托盘和全局快捷键等能力。应分别验收系统权限、窗口激活和 Linux 平台行为。内嵌网页需要宿主集成相应的 WebView。 |
| 重型视图 | [OpenCode Rune](https://github.com/anomalyco/opencode-rune) 将浏览器独立并按需启动。CIBYP 可先用现有 WebUI 承接 Code OSS、复杂公式、3D 和交互画布，按需打开。若要求全程无浏览器引擎，这些视图还要逐项寻找原生实现。 |
| 资源占用 | 最小窗口仅证明了构建和渲染可行。整机收益取决于 Node、终端、编辑器与浏览器等子进程。当前没有 V3 的端到端性能数据。 |

## 如何让进程树脱离 Electron

1. 启动时复用 [后端发现](../src/main/core/backend-discovery.js)。当前 [TUI 启动逻辑](../src/tui/backend-connect.js) 在图形环境优先选择 Electron。独立发行版要明确选择系统或随包携带的 Node，运行 `src/tui/node-entry.js --headless --backend-owner`，并验证仅安装 V3 时后端依赖能独立加载。复用已存在的后端时要区分所有权，关闭客户端不应中断其他客户端的任务。
2. 按 [现有客户端](../src/shared/backend-client.js) 和 [服务端](../src/main/core/backend-server.js) 实现 Rust 客户端。使用受保护的本地发现文件和 Bearer 令牌，HTTP `/api/rpc` 发送请求，先取 snapshot 再从 `/api/events?after=<sequence>` 接续事件。断线后去重和补缺，有缺口时重新拉快照。令牌不进 URL、命令行或日志。
3. 把 [桌面工具](../src/main/core/desktop-tools.js) 现有的 `window:toolHost` 和 `window:toolCall` 抽象成按会话注册的能力。Rust 窗口只声明已实现的操作，沿用原有授权机制。没有画布、编辑器或本地图形宿主时，调用前就提示缺少的能力。窗口退出时解除注册并终止悬挂请求。
4. 只在产品层封装消息列表、工具卡片、输入框、主题、图标和视图状态。保留 [Agent 运行时](../src/main/agent-runtime.js) 和 [Node 宿主](../src/agent/node-host.js) 作为单一会话来源，避免两套历史和两次模型调用。

## 第一阶段验收

- 先在未安装 Electron 的 Windows 环境测试冷启动、首次发送、流式工具调用、权限弹窗、停止、Goal 追加、压缩和断线续接。用同一会话核对 GUI 与 TUI。
- 用包含多行文本、图片和工具结果的长会话验证逐帧增量布局。用户上翻时固定首条可见消息和偏移，位于底部时跟随新消息。验证中文输入法候选窗、组合键、选区、粘贴截图、缩放和屏幕阅读器。
- 同设备、同后端、相同的空闲与长会话分别比较 V2、V3。记录整棵进程树的私有工作集、CPU、首个可交互帧、滚动帧时间和输入延迟。单独记录打开与关闭编辑器、浏览器后的变化。
- 如果瓶颈来自协议或列表渲染，先修对应组件。如果 Rune 在关键平台的输入法、无障碍或窗口集成上无法满足验收，再用相同用例评估其他原生工具包。只有多个工具包都无法满足明确需求时，才考虑自研底层框架。

## 可复现实验

在 Windows 使用 Rust 1.99.1 MSVC 和 [Rune 7fca48d](https://github.com/anomalyco/rune/tree/7fca48d6336c57deee185f34d11bdedbe36d8d48) 的本地检出。下方列出等价的 Git 依赖。该实验不连接真实用户数据，也没有接入 Agent。

```toml
[package]
name = "cibyp-rune-probe"
edition = "2024"
version = "0.1.0"
publish = false

[dependencies]
rune = { git = "https://github.com/anomalyco/rune.git", rev = "7fca48d6336c57deee185f34d11bdedbe36d8d48" }

[profile.dev]
debug = 0
incremental = false
```

将以下内容存为 `src/main.rs`，执行 `cargo run -- --snap rune-v3.png` 可检查字体和基础布局。

```rust
use rune::{AppSpec, Cx, El, col, text, tok};
#[derive(Default)]
struct State {}
fn view(_: &State, _: &mut Cx<State>) -> El {
    let t = tok::theme(false);
    col().w_full().h_full().center().gap(12.).fill(t.bg)
        .child(text("CIBYP  ·  GUI V3").font(tok::type_::TITLE).color(t.text))
        .child(text("你好，今天想聊些什么？").color(t.text))
}
fn main() {
    rune::run(AppSpec::new("CIBYP", (460., 220.), State::default, view));
}
```

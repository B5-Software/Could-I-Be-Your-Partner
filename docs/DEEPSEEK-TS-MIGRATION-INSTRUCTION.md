# DeepSeek Agent 执行指令：将 Node 后端 JS 完整迁移至 TypeScript（零功能破坏版）

> **用途**：本指令可直接发送给 DeepSeek Coding Agent 执行。当前仓库已在开始迁移前打好干净的 Git 检查点，所有迁移必须以本指令中的架构约束、分波次顺序与强制门禁为准。

---

## 0. 任务目标与最高铁律

将本仓库的 **Node.js 后端、Agent 核心、共享库、TUI、GUI V3 桥接与手写 Preload** 从 CommonJS JavaScript（`.js` / `.cjs`）系统性重写为严格类型检查的 **TypeScript**（`.ts` / `.cts`），同时满足：

1. **零功能破坏（Zero Functional Regression）**：
   - 任何 IPC 通道名、HTTP/WebSocket RPC 协议（`/api/rpc`、`/api/events`、`/remote/v2/*`）、GUI V3 JSONL 协议（`src/gui-v3/bridge.*`）、settings.json 字段结构、历史记录 JSON 结构、工具名称与参数 Schema、双后端（Node / Rust）切换与防篡改校验机制 **一律不得改变外部行为**。
   - **禁止顺手重构业务逻辑或“优化/简化”现有功能**。本次任务是 **等价类型化迁移**，不是功能重写。
2. **严禁切换为 ESM**：
   - 本仓库是 Electron 45 + CommonJS + ASAR + Node 24 混合架构。**严禁** 在 `package.json` 中添加 `"type": "module"`，**严禁** 破坏 `require()`、Electron `sandbox: true` preload 或 `electron-builder` 打包。
3. **严禁手改自动生成文件与非目标目录**：
   - 以下路径 **绝对禁止** 手动迁移或重写：
     - `src/main/vm/generated/`（特别是 `guest-tool-worker.cjs`，26.7 万行自动打包产物）
     - `src/preload/generated/`（50+ 个由 `scripts/build-app-bundle.js` 生成的产物）
     - `src/shared/generated/`（`settings-catalog.json`、`pricing.cjs` 等自动生成产物）
     - `src/renderer/js/app.js` 与 `src/renderer/js/app-parts/`（传统 V2 渲染层拼接脚本，不在本次 Node 后端范围内）
     - `native/`（Rust 代码）
     - `tests/`（仅允许在必要时通过 Wave 0 加载器适配，不重写测试语义）
4. **小步提交、波次门禁、随时可回滚**：
   - 严格按 **Wave 0 → Wave 8** 顺序推进；每完成 1 个波次（或每批 10~20 个文件）必须运行全部门禁命令并通过，随后提交 1 个独立的 `git commit`。
   - 任何测试失败必须在当前波次内修完，**严禁带着红灯进入下一波次**，也**严禁**删改测试断言来“凑绿”。

---

## 1. 仓库真实代码盘点（排除生成产物）

本仓库已内置 `typescript` (`^7.0.2`)、`esbuild` (`^0.28.2`)、`@types/node` (`^24.0.0`)、`electron` (`^45.8.2`)，且 `src/shared/` 和 `src/renderer/core/` 已有 12+ 个现有 `.ts` 模块。

待迁移手写后端代码盘点（共约 **428 个文件，~14.2 万行**）：

| 目录 | 手写 JS/CJS 文件数 | 约略行数 (LOC) | 说明与风险等级 |
| --- | ---: | ---: | --- |
| `src/shared/`（不含 `generated/`） | ~43 | ~7,771 | 共享常量、i18n、双后端能力矩阵、协议辅助（已有 12 个 `.ts`） — **低风险，先迁** |
| `src/main/settings/` | 2 | 505 | 设置 schema 与读写 — **低风险** |
| `src/main/core/` | 23 | 4,547 | 核心抽象、锁、路径、discovery、IPC 工具 — **中风险** |
| `src/main/automation/` | 3 | 1,263 | 自动化触发与调度 — **中风险** |
| `src/main/ipc/` | 17 | 5,990 | 主进程 IPC 路由与处理器 — **中风险（强契约）** |
| `src/main/ds-compat/` | 32 | 8,525 | DeepSeek/Cordis 兼容层与工具适配 — **中高风险** |
| `src/main/vm/`（不含 `generated/`） | 31 | ~7,329 | VM 沙箱与 Guest 通信 — **中高风险** |
| `src/main/services/` | 146 | 48,024 | 业务子系统（Quant、Wallet、SuperAgent、Babe、Memory、Tools 等） — **体量最大，分批迁** |
| `src/main/` 根目录 | 42 | ~29,072 | `main.js` (5,628 行)、`agent-runtime.js` (2,647 行)、`web-control-service.js` (1,715 行) 等 — **高风险，放后面** |
| `src/agent/` | 7 | 2,070 | `node-host.js`（`build:node-core` 入口）与 Agent 宿主 — **高风险（不能泄漏 electron）** |
| `src/gui-v3/` | 19 | 8,104 | GUI V3 Node 侧 JSONL 桥接与设置布局 — **中高风险（与 Rust GUI V3 强契约）** |
| `src/tui/` | 40 | 16,543 | Node TUI 前端 — **中风险** |
| `src/preload/`（不含 `generated/`） | 21 | ~1,890 | 手写 preload（由 `build-app-bundle.js` 用 esbuild 打包进 `generated/`） — **中风险** |
| `bin/` | 5 | 125 | CLI 启动入口 — **低风险，最后收尾** |

---

## 2. 必须遵守的构建与运行时硬约束

开始写第一行 `.ts` 之前，必须先阅读并理解以下 7 个核心构建/安全文件：

1. `package.json`：
   - `"main": "src/main/main.js"`；`build.files` 中当前包含 `"!**/*.ts"`（Electron 打包不会把 `.ts` 打进 ASAR）。
2. `tsconfig.json`：
   - 目前仅覆盖 `src/shared/**/*.ts` 和 `src/renderer/core/**/*.ts`（浏览器 DOM 环境）。**不要破坏现有 `tsconfig.json`**，应新增 `tsconfig.backend.json` 专用于 Node/Electron 后端。
3. `scripts/build-app-bundle.js`：
   - 负责生成 `src/renderer/js/app.js`、`src/shared/generated/pricing.cjs`、`src/preload/generated/*.js`、`src/main/vm/generated/guest-tool-worker.cjs`、i18n 与 `settings-catalog.json`。
   - 迁移 `src/preload/*.js` 或 `src/shared/*.js` 时，必须确保 `scripts/build-app-bundle.js` 中的 `entryPoints` 和 `require()` 引用同步生效。
4. `scripts/build-node-core.cjs`：
   - 以 `src/agent/node-host.js`（迁移后为 `.ts`）为入口打包 CIBYP-Mini 的 `dist/node-core/core.cjs`。
   - **硬性断言**：metafile 中 **禁止** 出现 `electron`、`src/main/main.*` 或 `src/renderer/(pages|css)/`。迁移 `src/agent/` 和共享模块时切勿引入任何 Electron 依赖！
5. `scripts/package-slim.cjs` 与 `scripts/lib/source-integrity.cjs`：
   - 精简包会把后端可运行代码打入 `app/`，并生成 `integrity-manifest.json` 供 Rust 二进制进行防篡改哈希验证。
   - **关键**：打包产物中运行的是编译后的 `.js`/`.cjs`，**必须保持 `integrity-manifest.json` 保护所有最终运行的 `.js`/`.cjs` 文件**，并且运行 `node --test tests/unit/source-integrity.test.cjs` 100% 通过。
6. `scripts/check-runtime-deps.cjs` 与 `scripts/eb-after-pack.js`：
   - 会静态审计所有运行期依赖包是否声明在 `package.json` 的 `dependencies` 中。**不要引入任何新的运行时 npm 依赖**（类型包如 `@types/*` 只能放 `devDependencies`）。
7. `tests/unit/i18n-coverage.test.cjs` 与 `scripts/generate-api-capabilities.cjs --check`：
   - 禁止破坏 i18n key 覆盖率与 API 能力清单。

---

## 3. 推荐的零破坏迁移架构（Wave 0 必做）

**绝对不要**把 `.ts` 转译出的 `.js` 直接生成在 `src/` 里并提交到 git（这会导致代码库充斥重复文件、难以维护且容易改错生成文件）。

请采用 **单源 `.ts` + `build/backend/` 毫秒级 esbuild 产物 + `tsc` 严格类型检查** 架构：

### 3.1 新建 `tsconfig.backend.json`

```jsonc
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "CommonJS",
    "moduleResolution": "Node",
    "lib": ["ES2022"],
    "types": ["node"],
    "rootDir": ".",
    "noEmit": true,
    "strict": true,
    "allowJs": true,
    "checkJs": false,
    "esModuleInterop": true,
    "resolveJsonModule": true,
    "isolatedModules": true,
    "skipLibCheck": true,
    "forceConsistentCasingInFileNames": true,
    "noImplicitOverride": true,
    "noFallthroughCasesInSwitch": true
  },
  "include": [
    "src/shared/**/*.ts",
    "src/shared/**/*.cts",
    "src/main/**/*.ts",
    "src/main/**/*.cts",
    "src/agent/**/*.ts",
    "src/agent/**/*.cts",
    "src/gui-v3/**/*.ts",
    "src/gui-v3/**/*.cts",
    "src/tui/**/*.ts",
    "src/tui/**/*.cts",
    "src/preload/**/*.ts",
    "src/preload/**/*.cts",
    "bin/**/*.ts",
    "src/types/**/*.d.ts"
  ],
  "exclude": [
    "**/generated/**",
    "src/renderer/**",
    "node_modules",
    "dist*",
    "build/backend"
  ]
}
```

> 说明：
> - 渐进迁移期间保持 `"allowJs": true, "checkJs": false`，让已迁移 `.ts` 文件可以安全 `require`/`import` 尚未迁移的 `.js` 文件，同时**所有已迁移 `.ts` 文件从第一天起就强制过 `strict: true`**。
> - `package.json` 的 `typecheck` 脚本升级为：`tsc --noEmit && tsc -p tsconfig.backend.json --noEmit`。

### 3.2 新建 `scripts/build-backend-ts.cjs`（esbuild 1:1 转译器）

- 功能要求：
  1. 扫描 `src/{shared,main,agent,gui-v3,tui,preload}` 与 `bin/`（跳过 `**/generated/**`、`src/renderer/**`、`node_modules`）。
  2. 对所有 `.ts` / `.cts` 文件，使用 `esbuild.build`（`bundle: false`, `platform: 'node'`, `format: 'cjs'`, `target: 'node24'`, `sourcemap: true`）1:1 产出到 `build/backend/` 下对应的 `.js` / `.cjs` 路径（保持相对路径完全一致！）。
  3. 对尚未迁移的 `.js` / `.cjs` / `.json`（以及 `generated/` 下运行期需要相对路径引用的文件，或通过正确路径映射），同步复制到 `build/backend/`，保证 **已迁与未迁模块混跑零冲突**。
  4. 支持增量构建（按 mtime/size 跳过未变更文件）与 `--clean` 全量重建，单次构建控制在 1 秒内。
  5. 将 `build/backend/` 加入 `.gitignore`（构建产物不入库），并在 `package.json` 中新增：
     - `"build:backend": "node scripts/build-backend-ts.cjs"`
     - 将 `npm run build:backend` 接入 `build-app-bundle`、`start`、`test:unit`、`package:slim` 和 `package.js` 之前。

### 3.3 无侵入测试与运行时路径桥接（Wave 0 一次性搞定）

为了避免在迁移 428 个文件期间破坏 60+ 个 `tests/**/*.cjs` 里大量的 `require('../../src/main/...')`：

1. 新增 `scripts/ts-backend-resolve.cjs`（仅 ~30 行）：
   - 包装 `Module._resolveFilename`：当测试或脚本尝试 `require` `src/.../foo(.js|.cjs)` 但磁盘上该 `.js/.cjs` 已被替换为 `.ts/.cts` 时，自动重定向解析到 `build/backend/.../foo(.js|.cjs)`。
   - 在 `package.json` 的 `test:unit` / `test:legacy` 中通过 `node -r ./scripts/ts-backend-resolve.cjs ...` 注入。
2. 入口与打包适配：
   - 保持 `package.json` 的 `"main"` 在 Wave 0 就切为 `"build/backend/main/main.js"`（或通过 3 行 `src/main/main.js` 入口垫片 `module.exports = require('../../build/backend/main/main.js')` — **推荐先用入口垫片过渡到 Wave 8 再清理**，能最大程度降低 Electron/ASAR/slim/integrity 的一次性变动面！）。
   - **特别注意 `__dirname` 相对路径**：很多 `src/main/` 代码里写了 `path.join(__dirname, '../../assets/...')` 或 `path.resolve(__dirname, '../renderer/pages/...')`！
     - **致命陷阱防线**：如果文件从 `src/main/foo.js` 编译到了 `build/backend/main/foo.js`，注意目录深度完全相同（2 层 vs 2 层），**但是** `../renderer` 在 `build/backend/` 下是不存在的（`renderer` 在 `src/renderer`）！
     - **强制规则**：在 Wave 0 必须先审计所有 `path.join(__dirname, ...)` / `path.resolve(__dirname, ...)` 引用 `renderer/`、`assets/`、`build/`、`package.json`、`integrations/` 的位置，统一抽到 `src/shared/repo-paths.ts`（基于 `APP_ROOT` 定位，兼容源码运行、ASAR 打包、Slim 打包和 `build/backend/`），并在测试中验证！

### 3.4 共享类型定义目录 `src/types/`

在 Wave 0 建立以下基础类型文件（禁止到处堆 `any`）：
- `src/types/settings.d.ts`：完整 `AppSettings`、`LlmPoolEntry`、`ThemeSettings`、`ApprovalSettings`、`RuntimeSettings`、`McpServerConfig`、`BabeSettings` 等类型。
- `src/types/session.d.ts`：`SessionSummary`、`SessionView`、`ChatMessage`、`ToolCall`、`PendingInteraction`、`SessionEvent`、`ContextStats`。
- `src/types/ipc.d.ts`：核心 IPC 请求/响应契约、RPC 帧格式、Capability Manifest 类型。
- `src/types/third-party.d.ts`：为无内置类型的第三方包（如 `imap-simple`、`jsqr`、`pinyin-pro`、`@nut-tree-fork/nut-js`、`sherpa-onnx-node` 等）声明最小准确模块类型，避免滥用 `@ts-ignore`。

---

## 4. 分波次执行路线图（Wave 0 → Wave 8）

必须严格按依赖拓扑从底层到顶层推进：

### Wave 0：工具链、路径解析与基建（不改任何业务逻辑）
- 新增 `tsconfig.backend.json`、`scripts/build-backend-ts.cjs`、`scripts/ts-backend-resolve.cjs`、`src/types/*.d.ts`、`src/shared/repo-paths.ts`。
- 接入 `package.json` 脚本（`build:backend`、`typecheck`）与 `eslint.config.cjs`（支持检查 `.ts` 或明确 TypeScript 检查分工）。
- 选取 1 个极小叶子模块（如 `src/main/xml-utils.js`，30 行）做端到端冒烟迁移，验证 `build:backend` + `typecheck` + `test:unit` + `build:node-core` + `package:slim --skip-gui-v3` 全部通过。
- **提交点**：`git commit -m "chore(ts): Wave 0 backend TypeScript build harness and shared types"`

### Wave 1：底层共享库与设置 (`src/shared/` + `src/main/settings/`)
- 迁移 `src/shared/` 下除 `generated/` 外全部 ~43 个 `.js`/`.cjs`（注意保留 `i18n.cjs` 的索引热加载逻辑与二进制偏移安全，绝不改动算法）。
- 迁移 `src/main/settings/`（2 个文件）。
- 核对 `scripts/build-app-bundle.js` 中对 `src/shared/topics.js`、`src/shared/i18n.cjs`、`src/shared/browser-pages` 的引用。
- **提交点**：`git commit -m "refactor(ts): Wave 1 migrate src/shared and src/main/settings"`

### Wave 2：主进程核心基础库 (`src/main/core/` + `src/main/automation/` + 根工具模块)
- 迁移 `src/main/core/`（23 个文件，含 `backend-engine`、`backend-server`、`instance-lock`、`discovery` 等双后端核心）。
- 迁移 `src/main/automation/`（3 个文件）。
- 迁移 `src/main/` 根目录下的纯工具/独立服务模块（`app-log`, `req-log`, `file-encoding`, `xml-utils`, `net-proxy`, `opencode-headers`, `opencode-models`, `llm-retry`, `llm-providers`, `update-checker`, `tarot-tools`, `math-tools`, `word-tools`, `spreadsheet-io`, `ppt-maker`, `ffmpeg-tools`, `document-import`, `image-gen`, `eslint-service`, `ocr`, `aria2-manager`, `terminal-service`, `sandbox-runner`, `decision-service`）。
- **提交点**：每 10~15 个文件提交一次，最后标记 Wave 2 完成。

### Wave 3：Services 子系统 (`src/main/services/`，146 个文件 — 拆分为 4~5 个子批次)
按子目录逐批迁移，每批跑通对应测试后再继续：
- **Wave 3A**：通用基础服务（memory、automatic-memory、knowledge、skills、todo、babe、history、avatar、tools、context-compaction）。
- **Wave 3B**：`services/super-agent/`（运行 `npm run test:superagent` 或对应单测验证）。
- **Wave 3C**：`services/quant/` 与 `services/wallet/`（注意 `scripts/build-node-core.cjs` 里显式编译 `src/main/services/quant/research-worker.js`，迁移时务必同步更新该入口！）。
- **Wave 3D**：剩余业务服务（`services/` 其余子目录）与根目录通信/语音/控制服务（`mcp-service`, `email-service`, `fedikitten-service`, `cibyp-im-service`, `browser-service`, `computer-use-service`, `voice-*`, `web-control-service`, `frontend-window`, `backend-webui`, `webui-agent-driver`）。

### Wave 4：DeepSeek/Cordis 兼容层与 VM 层 (`src/main/ds-compat/` + `src/main/vm/`)
- 迁移 `src/main/ds-compat/`（32 个文件）。
- 迁移 `src/main/vm/` 下除 `generated/` 外的 31 个文件；同步更新 `scripts/lib/guest-tool-bundle.cjs` 指向迁移后的源码入口，重新生成 `guest-tool-worker.cjs` 并验证 diff 行为一致。

### Wave 5：IPC 层与 Agent 运行时 (`src/main/ipc/` + `src/main/agent-runtime.js` + `src/agent/`)
- 迁移 `src/main/ipc/`（17 个文件），确保所有 `ipcMain.handle` / `ipcMain.on` 通道名与返回结构 100% 保持原样。
- 迁移 `src/main/agent-runtime.js`（2,647 行）。
- 迁移 `src/agent/`（7 个文件），同步更新 `scripts/build-node-core.cjs` 入口为 `src/agent/node-host.ts` 并运行 `npm run build:node-core`，**强制确认零 desktop/electron 依赖泄漏**！

### Wave 6：主进程总入口 (`src/main/main.js`) 与手写 Preload (`src/preload/`)
- 迁移 `src/main/main.js`（5,628 行）。**极其谨慎**：不得改动启动时序、单实例锁、后端切换 (`backend:switchEngine`)、托盘逻辑、崩溃恢复与安全白名单。
- 迁移 `src/preload/` 下 21 个手写 `.js` 文件（不手改 `generated/`），同步更新 `scripts/build-app-bundle.js` 的 preload 入口并重建所有 `src/preload/generated/*.js`。

### Wave 7：GUI V3 桥接、TUI 与 CLI (`src/gui-v3/` + `src/tui/` + `bin/`)
- 迁移 `src/gui-v3/`（19 个文件），跑通 `tests/unit/gui-v3.test.cjs` 与 `tests/integration/dual-backend.cjs`。
- 迁移 `src/tui/`（40 个文件），跑通 `tests/integration/tui-tty.test.cjs` 及 TUI 相关单测。
- 迁移 `bin/`（5 个文件，注意保留 `#!/usr/bin/env node` shebang 且保持 `package.json` `"bin"` 指向可执行 `.js`）。

### Wave 8：清理、全量打包验收与防篡改对齐
- 确认 `scripts/package-slim.cjs`、`scripts/lib/source-integrity.cjs`、`package.json` `build.files`、`scripts/eb-after-pack.js` 对编译产物路径完全一致且零遗漏。
- 执行全量验证门禁（见第 6 节），确认 `src/main/`、`src/agent/`、`src/gui-v3/`、`src/tui/`、`src/preload/`（不含 `generated/`）不再残留未迁移的手写 `.js`/`.cjs`。
- 提交最终检查点。

---

## 5. TypeScript 编码规范与防回归红线（写代码时逐条自检）

1. **CommonJS 互操作陷阱（最高频 Bug 来源）**：
   - 原代码是 `module.exports = fn`（单函数/单类导出）时，在 TS 中必须使用 `export = fn` 或保持完全兼容的 CJS 导出，**绝不能**在未改完所有调用方的情况下把 `module.exports = Foo` 改成 `export default Foo`（否则 `const Foo = require('./foo')` 会变成 `{ default: Foo }` 直接崩溃！）。
   - 优先使用命名导出 `export function ...` / `export const ...` 对应原 `module.exports = { ... }`；对应原单对象/单函数导出时，检查仓库内所有 `require(...)` 调用点后再统一写法。
2. **禁止隐式改变运行时行为**：
   - 不要把 `||` 随意改成 `??`（空字符串 `""` 或 `0` 的行为会变！）。
   - 不要为了消除 TS 报错而随意给可能为 `undefined` 的对象加非空断言 `!` 或吞掉异常（`catch {}`）；用显式窄化（type guard）保持原有错误分支。
   - **禁止**无理由使用 `as any`、`@ts-ignore`、`@ts-expect-error`。确实需要绕过第三方库缺损类型时，用 `unknown` + 类型守卫或补全 `src/types/third-party.d.ts`。
3. **动态 `require()` 与可选原生模块**：
   - 仓库中存在对 `electron`、`node-pty`、`serialport`、`sharp`、`onnxruntime-node`、`sherpa-onnx-node` 等的条件 `try { require(...) } catch {}`。迁移时**必须保留延迟/条件 `require()` 语义**，严禁提升为文件顶层静态 `import`（否则在无头 Node 宿主或 Mini 模式下直接启动崩溃！）。
4. **JSON / 持久化数据结构严格向后兼容**：
   - 所有读写 `userData/data/*.json`（`settings.json`、`todos.json`、`memory.json`、`automatic-memory.json`、`knowledge.json`、`babe-relationship.json`、`history/*.json`、`backend.json`）的代码必须允许读取旧版缺字段的 JSON 并保留未知字段（`Record<string, unknown>` 透传），防止用户升级后丢失配置或历史记录。
5. **保持注释与日志洁净**：
   - 保留每文件顶部的 SPDX 许可证头 `/* SPDX-License-Identifier: GPL-3.0-or-later */`。
   - 修改后的 `.ts` 文件用 `npx prettier --write <files>` 格式化。

---

## 6. 每波次强制验证门禁（全部绿灯才允许 Commit）

每完成一个波次，按顺序运行以下命令，**全部退出码为 0** 方可提交：

```powershell
# 1. 编译后端 TS 与前端/preload bundle
npm run build:backend
npm run build-app-bundle

# 2. 全量 TypeScript 严格类型检查（零报错）
npm run typecheck

# 3. 验证 Node Core 独立打包（严禁 Electron 依赖泄漏）
npm run build:node-core

# 4. 运行时依赖审计与 API 能力清单校验
npm run check:runtime-deps
node scripts/generate-api-capabilities.cjs --check

# 5. 核心单元测试 + 双后端集成测试 + 防篡改测试 + i18n 覆盖率
npm run test:unit
node tests/integration/dual-backend.cjs
node --test tests/unit/source-integrity.test.cjs tests/unit/backend-engine.test.cjs tests/unit/i18n-coverage.test.cjs tests/unit/gui-v3.test.cjs

# 6. 验证 Slim 精简打包与完整性清单（Wave 0、Wave 5、Wave 6、Wave 8 必跑）
node scripts/package-slim.cjs --skip-gui-v3
```

---

## 7. 给 DeepSeek Agent 的首轮启动指令模板（直接复制使用）

你可以直接把以下提示词连同本文件路径一起发给 DeepSeek Agent：

> 请先完整阅读 `docs/DEEPSEEK-TS-MIGRATION-INSTRUCTION.md`，严格遵守其中的架构约束、防回归红线、分波次顺序与每波次验证门禁。
>
> **要求**：
> 1. 先检查当前 `git status` 确保工作区干净（起点在最新 checkpoint 上）。
> 2. 严格从 **Wave 0** 开始，先搭好 `tsconfig.backend.json`、`scripts/build-backend-ts.cjs`、`scripts/ts-backend-resolve.cjs`、`src/shared/repo-paths.ts` 和 `src/types/*.d.ts`，并用 `src/main/xml-utils.js` 做完端到端冒烟验证且所有第 6 节门禁命令全绿后，提交 Wave 0 commit。
> 3. 然后按 **Wave 1 → Wave 8** 逐波推进；每完成一个波次（大波次按 10~20 个文件拆分子批次），跑完第 6 节全部门禁命令确认 0 回归后再 `git commit`（不要 `git push`）。
> 4. 严禁修改 `src/main/vm/generated/`、`src/preload/generated/`、`src/shared/generated/`、`src/renderer/js/app-parts/`、`native/`，严禁删改现有测试断言，严禁把 `"type": "module"` 加入 `package.json`。
> 5. 每完成一个波次，简要汇报：已迁移文件数、残留未迁移文件数、门禁命令执行结果、以及当前 commit hash。

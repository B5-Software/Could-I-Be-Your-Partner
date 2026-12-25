/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
type ChannelCallback = (...args: unknown[]) => unknown;
interface IpcRendererLike {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
  send(channel: string, ...args: unknown[]): void;
  on(channel: string, listener: (event: unknown, ...args: unknown[]) => void): unknown;
  removeListener(channel: string, listener: (event: unknown, ...args: unknown[]) => void): unknown;
}
const { createChannelSubscriptions } =
  require('./channel-subscriptions') as typeof import('./channel-subscriptions');
function createApiFacade(ipcRenderer: IpcRendererLike) {
  const { subscribe: onChannel, dispose } = createChannelSubscriptions(ipcRenderer);
  const api = {
    backendRequest: (method: unknown, ...args: unknown[]) =>
      ipcRenderer.invoke('backend:request', method, ...args),
    remoteCall: (method: unknown, params: unknown = {}) =>
      ipcRenderer.invoke('remote:invoke', method, params),
    onBackendEvent: (callback: ChannelCallback) => onChannel('agent:session-event', callback),
    backendRemoteConnect: (options: unknown) =>
      ipcRenderer.invoke('backend:remote-connect', options),
    backendRemoteDisconnect: () => ipcRenderer.invoke('backend:remote-disconnect'),
    backendRemoteStatus: () => ipcRenderer.invoke('backend:remote-status'),
    onBackendReconnected: (callback: ChannelCallback) => onChannel('backend:reconnected', callback),
    onBackendConnection: (callback: ChannelCallback) => onChannel('backend:connection', callback),
    onVMFileDialogOpen: (cb: ChannelCallback) => onChannel('vmFileDialog:open', cb),
    onVMFileDialogClose: (cb: ChannelCallback) => onChannel('vmFileDialog:close', cb),
    vmFileDialogConfig: (id: unknown) => ipcRenderer.invoke('vmFileDialog:config', id),
    vmFileDialogBrowse: (id: unknown, directory: unknown) =>
      ipcRenderer.invoke('vmFileDialog:browse', id, directory),
    vmFileDialogMkdir: (id: unknown, directory: unknown) =>
      ipcRenderer.invoke('vmFileDialog:mkdir', id, directory),
    vmFileDialogChoose: (id: unknown, file: unknown, overwrite: unknown) =>
      ipcRenderer.invoke('vmFileDialog:choose', id, file, overwrite),
    vmFileDialogCancel: (id: unknown) => ipcRenderer.invoke('vmFileDialog:cancel', id),
    codeOSSOpen: (directory: unknown) => ipcRenderer.invoke('codeoss:open', directory),
    codeOSSOpenWeb: (directory: unknown) => ipcRenderer.invoke('codeoss:open-web', directory),
    codeOSSStatus: () => ipcRenderer.invoke('codeoss:status'),
    codeOSSVersion: () => ipcRenderer.invoke('codeoss:version'),
    todoGet: () => ipcRenderer.invoke('todo:get'),
    startupRuntime: () => ipcRenderer.invoke('app:startup-runtime'),
    todoMutate: (args: unknown) => ipcRenderer.invoke('todo:mutate', args),
    onTodoState: (callback: ChannelCallback) => onChannel('todo:state', callback),
    codeOSSLayout: (layout: unknown) => ipcRenderer.invoke('codeoss:layout', layout),
    codeOSSCommand: (command: unknown) => ipcRenderer.invoke('codeoss:command', command),
    codeOSSContext: () => ipcRenderer.invoke('codeoss:context'),
    codeOSSLanguage: (params: unknown, workspace: unknown) =>
      ipcRenderer.invoke('codeoss:language', params, workspace),
    codeOSSChanges: (action: unknown = 'list', id: unknown) =>
      ipcRenderer.invoke('codeoss:changes', action, id),
    onCodeOSSIDEState: (cb: ChannelCallback) => onChannel('codeoss:ide-state', cb),
    onCodeOSSChanges: (cb: ChannelCallback) => onChannel('codeoss:changes', cb),
    onCodeOSSInteraction: (cb: ChannelCallback) => onChannel('codeoss:interaction', cb),
    codeOSSAgentResponse: (response: unknown) =>
      ipcRenderer.invoke('codeoss:agent-response', response),
    onCodeOSSState: (cb: ChannelCallback) => onChannel('codeoss:state', cb),
    onCodeOSSWorkspace: (cb: ChannelCallback) => onChannel('codeoss:workspace', cb),
    onCodeOSSAgentRequest: (cb: ChannelCallback) => onChannel('codeoss:agent-request', cb),
    // 运行位置=虚拟机时把宿主路径翻译为 VM 内路径（顶层别名，渲染层附件提示词用）
    runtimeToVmPath: (p: unknown) => ipcRenderer.invoke('runtime:toVmPath', p),
    // Settings
    getSettings: () => ipcRenderer.invoke('settings:get'),
    settingsAssistantCatalog: (query: unknown) =>
      ipcRenderer.invoke('settings-assistant:catalog', query),
    settingsAssistantPatch: (changes: unknown) =>
      ipcRenderer.invoke('settings-assistant:patch', changes),
    settingsAssistantReset: (paths: unknown) =>
      ipcRenderer.invoke('settings-assistant:reset', paths),
    settingsAssistantNavigate: (path: unknown) =>
      ipcRenderer.invoke('settings-assistant:navigate', path),
    setSettings: (s: unknown) => ipcRenderer.invoke('settings:set', s),
    // 监听设置广播（语言/主题/输入法/语音等），返回取消订阅函数
    onSettingsChanged: (cb: ChannelCallback) => onChannel('settings:changed', cb),

    // Theme
    getTheme: () => ipcRenderer.invoke('theme:get'),
    onThemeChanged: (cb: ChannelCallback) => onChannel('theme:changed', cb),
    onFrontendOverride: (cb: ChannelCallback) => onChannel('theme:frontend-override', cb),
    resetCustomCss: () => ipcRenderer.invoke('app:reset-custom-css'),

    // 构建标志：检测是否为 --no-tarot 打包版本
    isNoTarotBuild: () => ipcRenderer.invoke('app:is-no-tarot-build'),

    // Window Controls
    windowMinimize: () => ipcRenderer.invoke('window:minimize'),
    windowMaximize: () => ipcRenderer.invoke('window:maximize'),
    windowClose: () => ipcRenderer.invoke('window:close'),
    windowIsMaximized: () => ipcRenderer.invoke('window:isMaximized'),
    // 预渲染完成通知（boot 就绪后主进程才显示窗口）
    rendererReady: () => ipcRenderer.send('app:renderer-ready'),
    rendererFailed: (message: unknown) => ipcRenderer.send('app:renderer-failed', message),

    // Tray Mode (后台托盘模式)
    // 监听主进程发出的"关闭时询问"事件 → 渲染器弹模态框
    onTrayAskCloseDecision: (cb: ChannelCallback) => onChannel('tray:ask-close-decision', cb),
    // 渲染器回传用户的决策：'always' | 'once' | 'never' | 'cancel'
    trayRespondCloseDecision: (decision: unknown) =>
      ipcRenderer.send('tray:respond-close-decision', decision),
    // 修改设置项
    traySetCloseToTray: (mode: unknown) => ipcRenderer.invoke('tray:set-close-to-tray', mode),
    traySetEnabled: (enabled: unknown) => ipcRenderer.invoke('tray:set-enabled', enabled),
    // 手动测试
    trayHideToTray: () => ipcRenderer.invoke('tray:hide-to-tray'),
    trayShowWindow: () => ipcRenderer.invoke('tray:show-window'),

    // Memory
    memorySearch: (q: unknown) => ipcRenderer.invoke('memory:search', q),
    nativeSubagentStart: (key: unknown, args: unknown) =>
      ipcRenderer.invoke('native-subagent:start', key, args),
    nativeSubagentControl: (key: unknown, args: unknown) =>
      ipcRenderer.invoke('native-subagent:control', key, args),
    babeRelationshipGet: () => ipcRenderer.invoke('babe-relationship:get'),
    babeRelationshipContext: (language: unknown) =>
      ipcRenderer.invoke('babe-relationship:context', language),
    babeRelationshipBegin: (input: unknown) => ipcRenderer.invoke('babe-relationship:begin', input),
    babeRelationshipComplete: (input: unknown) =>
      ipcRenderer.invoke('babe-relationship:complete', input),
    babeRelationshipEdit: (input: unknown) => ipcRenderer.invoke('babe-relationship:edit', input),
    onBabeRelationshipChanged: (callback: ChannelCallback) =>
      onChannel('babe-relationship:changed', callback),
    automaticMemoryList: (query: unknown) => ipcRenderer.invoke('automatic-memory:list', query),
    automaticMemoryEdit: (input: unknown) => ipcRenderer.invoke('automatic-memory:edit', input),
    automaticMemoryRemove: (input: unknown) => ipcRenderer.invoke('automatic-memory:remove', input),
    automaticMemoryRecall: (input: unknown) => ipcRenderer.invoke('automatic-memory:recall', input),
    automaticMemoryObserve: (input: unknown) =>
      ipcRenderer.invoke('automatic-memory:observe', input),
    onAutomaticMemoryChanged: (callback: ChannelCallback) =>
      onChannel('automatic-memory:changed', callback),
    memoryAdd: (item: unknown) => ipcRenderer.invoke('memory:add', item),
    memoryDelete: (id: unknown) => ipcRenderer.invoke('memory:delete', id),
    memoryUpdate: (id: unknown, data: unknown) => ipcRenderer.invoke('memory:update', { id, data }),

    // 历史搜索（标题/内容，主进程分页扫描）
    historySearch: (opts: unknown) => ipcRenderer.invoke('history:search', opts),

    // Knowledge Base
    knowledgeSearch: (q: unknown) => ipcRenderer.invoke('knowledge:search', q),
    knowledgeAdd: (item: unknown) => ipcRenderer.invoke('knowledge:add', item),
    knowledgeDelete: (id: unknown) => ipcRenderer.invoke('knowledge:delete', id),
    knowledgeUpdate: (id: unknown, data: unknown) =>
      ipcRenderer.invoke('knowledge:update', { id, data }),
    knowledgeImportFile: (p: unknown, workspacePath: unknown) =>
      ipcRenderer.invoke('knowledge:importFile', p, workspacePath),

    // File System
    readFile: (p: unknown, encoding: unknown) => ipcRenderer.invoke('fs:readFile', p, encoding),
    writeFile: (p: unknown, c: unknown, opts: unknown) =>
      ipcRenderer.invoke('fs:writeFile', p, c, opts),
    createFile: (p: unknown, c: unknown, opts: unknown) =>
      ipcRenderer.invoke('fs:createFile', p, c, opts),
    getFileEncodingInfo: (p: unknown) => ipcRenderer.invoke('fs:getFileInfo', p),
    statPresentableFile: (p: unknown) => ipcRenderer.invoke('fs:presentableFile', p),
    convertFileEncoding: (p: unknown, opts: unknown) =>
      ipcRenderer.invoke('fs:convertFileEncoding', p, opts),
    deleteFile: (p: unknown) => ipcRenderer.invoke('fs:deleteFile', p),
    moveFile: (s: unknown, d: unknown) => ipcRenderer.invoke('fs:moveFile', s, d),
    copyFile: (s: unknown, d: unknown) => ipcRenderer.invoke('fs:copyFile', s, d),
    listDirectory: (p: unknown) => ipcRenderer.invoke('fs:listDirectory', p),
    makeDirectory: (p: unknown) => ipcRenderer.invoke('fs:makeDirectory', p),
    deleteDirectory: (p: unknown) => ipcRenderer.invoke('fs:deleteDirectory', p),
    localSearch: (dir: unknown, pattern: unknown, options: unknown) =>
      ipcRenderer.invoke('fs:localSearch', dir, pattern, options),
    searchInFiles: (paths: unknown, pattern: unknown, options: unknown) =>
      ipcRenderer.invoke('fs:searchInFiles', paths, pattern, options),
    readFileBase64: (p: unknown) => ipcRenderer.invoke('fs:readFileBase64', p),
    saveUploadedFile: (name: unknown, data: unknown) =>
      ipcRenderer.invoke('fs:saveUploadedFile', name, data),

    // Terminal
    makeTerminal: (cwd: unknown, sessionKey: unknown, sandboxMode: unknown) =>
      ipcRenderer.invoke('terminal:make', cwd, { sessionKey, sandboxMode }),
    terminalShellInfo: (location: unknown) => ipcRenderer.invoke('terminal:shellInfo', location),
    terminalPickShell: (location: unknown) => ipcRenderer.invoke('terminal:pickShell', location),
    runTerminalCommand: (id: unknown, cmd: unknown, yieldMs: unknown) =>
      ipcRenderer.invoke('terminal:run', id, cmd, yieldMs),
    awaitTerminalCommand: (id: unknown, cmd: unknown, timeoutMs: unknown) =>
      ipcRenderer.invoke('terminal:await', id, cmd, timeoutMs),
    killTerminal: (id: unknown) => ipcRenderer.invoke('terminal:kill', id),
    // 终端可见化：列出所有终端、回写用户输入、调整尺寸、获取历史
    listTerminals: () => ipcRenderer.invoke('terminal:list'),
    writeTerminal: (id: unknown, data: unknown) => ipcRenderer.invoke('terminal:write', id, data),
    resizeTerminal: (id: unknown, cols: unknown, rows: unknown) =>
      ipcRenderer.invoke('terminal:resize', id, cols, rows),
    getTerminalHistory: (id: unknown) => ipcRenderer.invoke('terminal:getHistory', id),
    // 终端交互工具集：读取输出、发送文本（不带回车）、发送按键序列
    readTerminalOutput: (id: unknown, lastLines: unknown) =>
      ipcRenderer.invoke('terminal:read', id, lastLines),
    sendTerminalText: (id: unknown, text: unknown) =>
      ipcRenderer.invoke('terminal:sendText', id, text),
    pressTerminalKey: (id: unknown, keyName: unknown) =>
      ipcRenderer.invoke('terminal:pressKey', id, keyName),
    onTerminalData: (cb: ChannelCallback) => onChannel('terminal:data', cb),
    onTerminalCreated: (cb: ChannelCallback) => onChannel('terminal:created', cb),
    onTerminalExit: (cb: ChannelCallback) => onChannel('terminal:exit', cb),

    // Clipboard
    readClipboard: () => ipcRenderer.invoke('clipboard:read'),
    writeClipboard: (t: unknown) => ipcRenderer.invoke('clipboard:write', t),

    // Screenshot
    takeScreenshot: (workspacePath: unknown) =>
      ipcRenderer.invoke('screenshot:take', workspacePath),

    // System
    getSystemInfo: () => ipcRenderer.invoke('system:info'),
    getFullSystemInfo: () => ipcRenderer.invoke('system:fullInfo'),
    getNetworkStatus: () => ipcRenderer.invoke('system:network'),

    // Shell
    openBrowser: (url: unknown) => ipcRenderer.invoke('shell:openBrowser', url),
    openHostBrowser: (url: unknown) => ipcRenderer.invoke('shell:openHostBrowser', url),
    openFileExplorer: (p: unknown) => ipcRenderer.invoke('shell:openFileExplorer', p),

    // Calculator
    calcEvaluate: (expression: unknown) => ipcRenderer.invoke('calc:evaluate', expression),
    calcFactorInteger: (value: unknown) => ipcRenderer.invoke('calc:factorInteger', value),
    calcGcdLcm: (values: unknown) => ipcRenderer.invoke('calc:gcdLcm', values),
    calcBaseConvert: (value: unknown, fromBase: unknown, toBase: unknown) =>
      ipcRenderer.invoke('calc:baseConvert', value, fromBase, toBase),
    calcFactorial: (n: unknown) => ipcRenderer.invoke('calc:factorial', n),
    calcComplexMath: (operation: unknown, a: unknown, b: unknown, exponent: unknown) =>
      ipcRenderer.invoke('calc:complexMath', operation, a, b, exponent),
    calcMatrixMath: (operation: unknown, A: unknown, B: unknown) =>
      ipcRenderer.invoke('calc:matrixMath', operation, A, B),
    calcVectorMath: (operation: unknown, a: unknown, b: unknown, c: unknown) =>
      ipcRenderer.invoke('calc:vectorMath', operation, a, b, c),
    calcSolveInequality: (coefficients: unknown, relation: unknown, variable: unknown) =>
      ipcRenderer.invoke('calc:solveInequality', coefficients, relation, variable),
    calcSolveLinearSystem: (A: unknown, b: unknown) =>
      ipcRenderer.invoke('calc:solveLinearSystem', A, b),
    calcSolvePolynomial: (coefficients: unknown) =>
      ipcRenderer.invoke('calc:solvePolynomial', coefficients),
    calcDistribution: (distribution: unknown, operation: unknown, params: unknown, x: unknown) =>
      ipcRenderer.invoke('calc:distributionCalc', distribution, operation, params, x),
    calcCombinatorics: (operation: unknown, n: unknown, r: unknown, repetition: unknown) =>
      ipcRenderer.invoke('calc:combinatorics', operation, n, r, repetition),
    calcFractionBaseConvert: (
      value: unknown,
      fromBase: unknown,
      toBase: unknown,
      precision: unknown,
    ) => ipcRenderer.invoke('calc:fractionBaseConvert', value, fromBase, toBase, precision),

    // Code Execution
    runJS: (code: unknown, cwd: unknown, sandboxMode: unknown) =>
      ipcRenderer.invoke('code:runJS', code, cwd, sandboxMode),
    runNodeJS: (code: unknown, cwd: unknown, sandboxMode: unknown) =>
      ipcRenderer.invoke('code:runNodeJS', code, cwd, sandboxMode),
    runShell: (script: unknown, cwd: unknown, sandboxMode: unknown, options: unknown) =>
      ipcRenderer.invoke('code:runShell', script, cwd, sandboxMode, options),
    runPython: (code: unknown, cwd: unknown, sandboxMode: unknown) =>
      ipcRenderer.invoke('code:runPython', code, cwd, sandboxMode),
    sandboxGetStatus: () => ipcRenderer.invoke('sandbox:getStatus'),
    sandboxProbe: () => ipcRenderer.invoke('sandbox:probe'),

    // Image Generation
    generateImage: (prompt: unknown, workspacePath: unknown) =>
      ipcRenderer.invoke('image:generate', prompt, workspacePath),
    imageProviders: () => ipcRenderer.invoke('image:providers'),

    // Web
    workspaceOpenCurrent: (directory: unknown) => ipcRenderer.invoke('workspace:cwd', directory),
    webSearch: (options: unknown, workspacePath: unknown) =>
      ipcRenderer.invoke(
        'web:search',
        typeof options === 'string' ? { query: options, workspacePath } : options,
      ),
    webFetch: (options: unknown) => ipcRenderer.invoke('web:fetch', options),
    webOffscreenSnapshotOCR: (options: unknown) =>
      ipcRenderer.invoke('web:offscreenSnapshotOCR', options),
    webOffscreenRenderedContent: (options: unknown) =>
      ipcRenderer.invoke('web:offscreenRenderedContent', options),

    // Tarot
    drawTarot: (options: unknown) => ipcRenderer.invoke('tarot:draw', options),

    // TRNG
    trngListPorts: () => ipcRenderer.invoke('trng:listPorts'),
    trngTest: () => ipcRenderer.invoke('trng:test'),

    // Skills
    listSkills: () => ipcRenderer.invoke('skills:list'),
    createSkill: (s: unknown) => ipcRenderer.invoke('skills:create', s),
    deleteSkill: (id: unknown) => ipcRenderer.invoke('skills:delete', id),
    updateSkill: (id: unknown, data: unknown) => ipcRenderer.invoke('skills:update', id, data),
    openSkillEditor: (payload: unknown) => ipcRenderer.invoke('skill-editor:open', payload),
    onSkillsChanged: (cb: ChannelCallback) => onChannel('skills:changed', cb),

    // ---- Code Mode ----
    codeOpenWorkspace: () => ipcRenderer.invoke('code:openWorkspace'),
    codeGetLastWorkspace: () => ipcRenderer.invoke('code:getLastWorkspace'),
    codeSetLastWorkspace: (wsPath: unknown) => ipcRenderer.invoke('code:setLastWorkspace', wsPath),
    codeListHistory: (ws: unknown) => ipcRenderer.invoke('code:listHistory', ws),
    codeListHistoryRoots: () => ipcRenderer.invoke('code:listHistoryRoots'),
    codeLoadHistory: (ws: unknown, id: unknown) => ipcRenderer.invoke('code:loadHistory', ws, id),
    codeSaveHistory: (ws: unknown, id: unknown, data: unknown, options: unknown) =>
      ipcRenderer.invoke('code:saveHistory', ws, id, data, options),
    codeDeleteHistory: (ws: unknown, id: unknown) =>
      ipcRenderer.invoke('code:deleteHistory', ws, id),
    codeWorkingTree: (dir: unknown, file: unknown) =>
      ipcRenderer.invoke('code:workingTree', dir, file),
    codeGetFileTree: (dir: unknown) => ipcRenderer.invoke('code:getFileTree', dir),

    // ---- Playwright Browser ----
    browserNavigate: (url: unknown, waitUntil: unknown, workspacePath: unknown) =>
      ipcRenderer.invoke('browser:navigate', url, waitUntil, workspacePath),
    browserScreenshot: (fullPage: unknown, workspacePath: unknown) =>
      ipcRenderer.invoke('browser:screenshot', fullPage, workspacePath),
    browserClick: (selector: unknown, timeout: unknown, workspacePath: unknown) =>
      ipcRenderer.invoke('browser:click', selector, timeout, workspacePath),
    browserType: (
      selector: unknown,
      text: unknown,
      submit: unknown,
      clear: unknown,
      workspacePath: unknown,
    ) => ipcRenderer.invoke('browser:type', selector, text, submit, clear, workspacePath),
    browserGetContent: (selector: unknown, workspacePath: unknown) =>
      ipcRenderer.invoke('browser:getContent', selector, workspacePath),
    browserEvaluate: (script: unknown, workspacePath: unknown) =>
      ipcRenderer.invoke('browser:evaluate', script, workspacePath),
    browserScroll: (dir: unknown, amount: unknown, workspacePath: unknown) =>
      ipcRenderer.invoke('browser:scroll', dir, amount, workspacePath),
    browserBack: (workspacePath: unknown) => ipcRenderer.invoke('browser:back', workspacePath),
    browserForward: (workspacePath: unknown) =>
      ipcRenderer.invoke('browser:forward', workspacePath),
    browserRefresh: (workspacePath: unknown) =>
      ipcRenderer.invoke('browser:refresh', workspacePath),
    browserWait: (selector: unknown, timeout: unknown, workspacePath: unknown) =>
      ipcRenderer.invoke('browser:wait', selector, timeout, workspacePath),
    browserHover: (selector: unknown, workspacePath: unknown) =>
      ipcRenderer.invoke('browser:hover', selector, workspacePath),
    browserSelect: (selector: unknown, value: unknown, workspacePath: unknown) =>
      ipcRenderer.invoke('browser:select', selector, value, workspacePath),
    browserGetInfo: (workspacePath: unknown) =>
      ipcRenderer.invoke('browser:getInfo', workspacePath),
    browserClose: (workspacePath: unknown) => ipcRenderer.invoke('browser:close', workspacePath),

    // Playwright Settings
    pwSearchBrowsers: () => ipcRenderer.invoke('pw:searchBrowsers'),
    pwBrowserDialog: () => ipcRenderer.invoke('pw:browserDialog'),
    pwTestLaunch: (settings: unknown) => ipcRenderer.invoke('pw:testLaunch', settings),
    pwCloseBrowser: () => ipcRenderer.invoke('pw:closeBrowser'),
    pwHideBanner: () => ipcRenderer.invoke('pw:hideBanner'),

    // Agent Abort (停止按钮：瞬间中止所有 LLM 请求 + 杀掉所有终端)
    agentAbortAll: () => ipcRenderer.invoke('agent:abortAll'),
    agentAbort: (sessionKey: unknown) => ipcRenderer.invoke('agent:abort', { sessionKey }),

    // 头像框系统：列出/读取内置 SVG 头像框
    avatarFramesList: () => ipcRenderer.invoke('avatar-frames:list'),
    avatarFramesGet: (id: unknown) => ipcRenderer.invoke('avatar-frames:get', id),

    // Computer Use Protocol (CUP)
    computerScreenshot: (workspacePath: unknown, options: unknown) =>
      ipcRenderer.invoke('computer:screenshot', workspacePath, options),
    computerPermissions: () => ipcRenderer.invoke('computer:permissions'),
    computerRequestPermission: (permission: unknown) =>
      ipcRenderer.invoke('computer:requestPermission', permission),
    computerOpenPermissionSettings: (permission: unknown) =>
      ipcRenderer.invoke('computer:openPermissionSettings', permission),
    computerListDisplays: () => ipcRenderer.invoke('computer:listDisplays'),
    computerOcr: (options: unknown) => ipcRenderer.invoke('computer:ocr', options),
    computerFindElement: (payload: unknown) => ipcRenderer.invoke('computer:findElement', payload),
    computerClickElement: (payload: unknown) =>
      ipcRenderer.invoke('computer:clickElement', payload),
    computerMouseMove: (x: unknown, y: unknown, options: unknown) =>
      ipcRenderer.invoke('computer:mouseMove', x, y, options),
    computerClick: (
      button: unknown,
      x: unknown,
      y: unknown,
      doubleClick: unknown,
      options: unknown,
    ) => ipcRenderer.invoke('computer:click', button, x, y, doubleClick, options),
    computerDrag: (
      startX: unknown,
      startY: unknown,
      endX: unknown,
      endY: unknown,
      options: unknown,
    ) => ipcRenderer.invoke('computer:drag', startX, startY, endX, endY, options),
    computerType: (text: unknown) => ipcRenderer.invoke('computer:type', text),
    computerKey: (key: unknown) => ipcRenderer.invoke('computer:key', key),
    computerScroll: (
      x: unknown,
      y: unknown,
      direction: unknown,
      amount: unknown,
      options: unknown,
    ) => ipcRenderer.invoke('computer:scroll', x, y, direction, amount, options),
    computerCursorPosition: () => ipcRenderer.invoke('computer:cursorPosition'),
    computerWait: (duration: unknown) => ipcRenderer.invoke('computer:wait', duration),
    computerGetScreenSize: () => ipcRenderer.invoke('computer:getScreenSize'),
    computerGetUITree: (options: unknown) => ipcRenderer.invoke('computer:getUITree', options),

    // LLM
    chatLLM: (messages: unknown, options: unknown) =>
      ipcRenderer.invoke('llm:chat', messages, options),
    llmDetectFormat: (config: unknown) => ipcRenderer.invoke('llm:detectFormat', config),
    visionDescribeImage: ({ dataUrl, prompt }: { dataUrl: unknown; prompt: unknown }) =>
      ipcRenderer.invoke('vision:describeImage', { dataUrl, prompt }),
    chatLLMStream: (messages: unknown, options: unknown) =>
      ipcRenderer.invoke('llm:chatStream', messages, options),
    summarizeLLM: (messages: unknown, options: unknown) =>
      ipcRenderer.invoke('llm:summarize', messages, options),
    llmCountTokens: (payload: unknown) => ipcRenderer.invoke('llm:countTokens', payload),
    chatGPTStatus: () => ipcRenderer.invoke('chatgpt:status'),
    claudeStatus: () => ipcRenderer.invoke('claude:status'),
    claudeLogin: (id: unknown) => ipcRenderer.invoke('claude:login', id),
    claudeCancel: () => ipcRenderer.invoke('claude:cancel'),
    claudeSwitch: (id: unknown) => ipcRenderer.invoke('claude:switch', id),
    claudeLogout: (id: unknown) => ipcRenderer.invoke('claude:logout', id),
    claudeModels: () => ipcRenderer.invoke('claude:models'),
    claudeCode: (code: unknown) => ipcRenderer.invoke('claude:code', code),
    onClaudeChanged: (callback: ChannelCallback) => onChannel('claude:changed', callback),
    llmPluginProviders: () => ipcRenderer.invoke('llm:pluginProviders'),
    chatGPTLogin: (id: unknown) => ipcRenderer.invoke('chatgpt:login', id),
    chatGPTCancel: () => ipcRenderer.invoke('chatgpt:cancel'),
    chatGPTSwitch: (id: unknown) => ipcRenderer.invoke('chatgpt:switch', id),
    chatGPTLogout: (id: unknown) => ipcRenderer.invoke('chatgpt:logout', id),
    chatGPTModels: () => ipcRenderer.invoke('chatgpt:models'),
    chatGPTLimits: () => ipcRenderer.invoke('chatgpt:limits'),
    chatGPTImportCodexQuota: () => ipcRenderer.invoke('chatgpt:import-codex-quota'),
    chatGPTLoginQuota: () => ipcRenderer.invoke('chatgpt:login-quota'),
    chatGPTConsumeReset: (request: unknown) => ipcRenderer.invoke('chatgpt:consume-reset', request),
    subscriptionUsage: (options: unknown) => ipcRenderer.invoke('subscription:usage', options),
    onChatGPTChanged: (callback: ChannelCallback) => onChannel('chatgpt:changed', callback),
    llmPricing: (model: unknown, provider: unknown, force: unknown) =>
      ipcRenderer.invoke('llm:pricing', model, provider, force),
    zenFetchModels: (mode: unknown, options: unknown) =>
      ipcRenderer.invoke('zen:fetchModels', mode, options),
    llmProbe: (config: unknown) => ipcRenderer.invoke('llm:probe', config),
    llmFetchModels: (provider: unknown, apiUrl: unknown, apiKey: unknown) =>
      ipcRenderer.invoke('llm:fetchModels', provider, apiUrl, apiKey),
    // 查询模型可用的变体（思考强度）档位 + Anthropic 能力内省
    llmCapabilities: (provider: unknown, model: unknown, apiUrl: unknown, apiKey: unknown) =>
      ipcRenderer.invoke('llm:capabilities', provider, model, apiUrl, apiKey),
    usageGetRange: (period: unknown) => ipcRenderer.invoke('usage:getRange', period),
    onUsageChanged: (cb: ChannelCallback) => onChannel('usage:changed', cb),
    budgetGetStatus: () => ipcRenderer.invoke('budget:getStatus'),
    budgetCheck: () => ipcRenderer.invoke('budget:check'),
    // ESLint
    eslintIsLintable: (workspacePath: unknown) =>
      ipcRenderer.invoke('eslint:isLintable', workspacePath),
    eslintLint: (workspacePath: unknown, opts: unknown) =>
      ipcRenderer.invoke('eslint:lint', workspacePath, opts),
    eslintLintFile: (filePath: unknown) => ipcRenderer.invoke('eslint:lintFile', filePath),
    eslintClearCache: (workspacePath: unknown) =>
      ipcRenderer.invoke('eslint:clearCache', workspacePath),
    // ---- FFmpeg 媒体工具集 ----
    ffmpegInvoke: (tool: unknown, params: unknown, workspacePath: unknown, sandboxMode: unknown) =>
      ipcRenderer.invoke('ffmpeg:invoke', tool, params, workspacePath, sandboxMode),
    ffmpegAvailable: () => ipcRenderer.invoke('ffmpeg:available'),
    onStreamChunk: (cb: ChannelCallback) => onChannel('llm:stream-chunk', cb),
    onStreamEnd: (cb: ChannelCallback) => onChannel('llm:stream-end', cb),
    onLLMRetry: (cb: ChannelCallback) => onChannel('llm:retry', cb),
    // 监听游戏窗口/子窗口的 LLM usage 推送（累计到当前会话统计）
    onLLMExternalUsage: (cb: ChannelCallback) => onChannel('llm:external-usage', cb),

    // ---- 语音（STT/TTS/唤醒）----
    voiceGetStatus: () => ipcRenderer.invoke('voice:getStatus'),
    voiceSttStart: (opts: unknown) => ipcRenderer.invoke('voice:stt:start', opts || {}),
    voiceSttStop: (sessionId: unknown) => ipcRenderer.invoke('voice:stt:stop', sessionId),
    voiceSttCancel: (sessionId: unknown) => ipcRenderer.invoke('voice:stt:cancel', sessionId),
    voiceSendAudio: (target: unknown, sessionId: unknown, samples: unknown) =>
      ipcRenderer.send('voice:audio', { target, sessionId, samples }),
    voiceTtsSpeak: (data: unknown) => ipcRenderer.invoke('voice:tts:speak', data),
    voiceTtsStop: () => ipcRenderer.invoke('voice:tts:stop'),
    voiceWakeSetEnabled: (enabled: unknown) => ipcRenderer.invoke('voice:wake:setEnabled', enabled),
    voiceWakeRestart: () => ipcRenderer.invoke('voice:wake:restart'),
    voiceBarOpen: () => ipcRenderer.invoke('voice:bar:open'),
    onVoiceSttPartial: (cb: ChannelCallback) => onChannel('voice:stt-partial', cb),
    onVoiceSttFinal: (cb: ChannelCallback) => onChannel('voice:stt-final', cb),
    onVoiceTtsAudio: (cb: ChannelCallback) => onChannel('voice:tts-audio', cb),
    onVoiceTtsDone: (cb: ChannelCallback) => onChannel('voice:tts-done', cb),
    onVoiceTtsError: (cb: ChannelCallback) => onChannel('voice:tts-error', cb),
    onVoiceWake: (cb: ChannelCallback) => onChannel('voice:wake', cb),
    onVoiceHotkeyToggle: (cb: ChannelCallback) => onChannel('voice:hotkey-toggle', cb),
    onVoiceError: (cb: ChannelCallback) => onChannel('voice:error', cb),
    onVoiceClientState: (cb: ChannelCallback) => onChannel('voice:client-state', cb),

    // ---- 资源下载（语音模型）----
    voiceModelsStatus: () => ipcRenderer.invoke('resources:voiceModels:status'),
    voiceModelsDownload: (id: unknown) => ipcRenderer.invoke('resources:voiceModels:download', id),
    voiceModelsCancel: (id: unknown) => ipcRenderer.invoke('resources:voiceModels:cancel', id),
    voiceModelsDelete: (id: unknown) => ipcRenderer.invoke('resources:voiceModels:delete', id),
    voiceModelsChooseDir: () => ipcRenderer.invoke('resources:voiceModels:chooseDir'),
    voiceModelsOpenDir: (dir: unknown) => ipcRenderer.invoke('resources:voiceModels:openDir', dir),
    voiceModelsSetMirror: (mirror: unknown) =>
      ipcRenderer.invoke('resources:voiceModels:setMirror', mirror),
    onVoiceModelsProgress: (cb: ChannelCallback) => onChannel('resources:voiceModels:progress', cb),

    // ---- 可选运行时组件（中国高速镜像按需下载）----
    componentsStatus: () => ipcRenderer.invoke('resources:components:status'),
    componentsDownload: (id: unknown) => ipcRenderer.invoke('resources:components:download', id),
    componentsCancel: (id: unknown) => ipcRenderer.invoke('resources:components:cancel', id),
    componentsDelete: (id: unknown) => ipcRenderer.invoke('resources:components:delete', id),
    componentsFontFaces: () => ipcRenderer.invoke('resources:components:fontFaces'),
    componentsOpenDir: (id: unknown) => ipcRenderer.invoke('resources:components:openDir', id),
    onComponentsProgress: (cb: ChannelCallback) => onChannel('resources:components:progress', cb),
    imeLoadDict: (lang: unknown) => ipcRenderer.invoke('ime:loadDict', lang),

    // ---- 决策模型（System One）----
    decisionCall: (payload: unknown) => ipcRenderer.invoke('decision:call', payload),
    decisionNoul: (payload: unknown) => ipcRenderer.invoke('decision:noul', payload),
    decisionChoice: (payload: unknown) => ipcRenderer.invoke('decision:choice', payload),
    decisionScore: (payload: unknown) => ipcRenderer.invoke('decision:score', payload),
    decisionBox: (payload: unknown) => ipcRenderer.invoke('decision:box', payload),
    decisionTest: () => ipcRenderer.invoke('decision:test'),
    decisionStatus: () => ipcRenderer.invoke('decision:status'),
    decisionModels: () => ipcRenderer.invoke('decision:models'),

    // ---- 运行位置（本机 / 虚拟机）----
    runtime: {
      getLocation: () => ipcRenderer.invoke('runtime:getLocation'),
      setLocation: (location: unknown) => ipcRenderer.invoke('runtime:setLocation', location),
      setWorkspaceMode: (mode: unknown) => ipcRenderer.invoke('runtime:setWorkspaceMode', mode),
      relaunch: () => ipcRenderer.invoke('runtime:relaunch'),
      toVmPath: (p: unknown) => ipcRenderer.invoke('runtime:toVmPath', p),
      runtimeToVmPath: (p: unknown) => ipcRenderer.invoke('runtime:toVmPath', p),
      onChanged: (cb: ChannelCallback) => onChannel('runtime:changed', cb),
    },

    // ---- 虚拟机沙盒（CIBYP-VM-OS / QEMU）----
    vm: {
      openFileManager: () => ipcRenderer.invoke('vm-files:open'),
      status: () => ipcRenderer.invoke('vm:status'),
      start: () => ipcRenderer.invoke('vm:start'),
      stop: () => ipcRenderer.invoke('vm:stop'),
      reset: () => ipcRenderer.invoke('vm:reset'),
      probe: () => ipcRenderer.invoke('vm:probe'),
      logs: () => ipcRenderer.invoke('vm:logs'),
      variants: () => ipcRenderer.invoke('vm:variants'),
      assetsStatus: (variant: unknown) => ipcRenderer.invoke('vm:assetsStatus', variant),
      manifest: (opts: unknown) => ipcRenderer.invoke('vm:manifest', opts || {}),
      download: (opts: unknown) => ipcRenderer.invoke('vm:download', opts || {}),
      cancelDownload: () => ipcRenderer.invoke('vm:downloadCancel'),
      setVariant: (variant: unknown) => ipcRenderer.invoke('vm:setVariant', variant),
      qemuPackStatus: () => ipcRenderer.invoke('vm:qemuPackStatus'),
      enableWhpx: () => ipcRenderer.invoke('vm:enableWhpx'),
      forwardPort: (guestPort: unknown) => ipcRenderer.invoke('vm:forwardPort', guestPort),
      unforwardPort: (hostPort: unknown) => ipcRenderer.invoke('vm:unforwardPort', hostPort),
      listForwards: () => ipcRenderer.invoke('vm:listForwards'),
      openDesktop: () => ipcRenderer.invoke('vm:openDesktop'),
      downloadFile: (payload: unknown) => ipcRenderer.invoke('vm:downloadFile', payload || {}),
      mirrors: () => ipcRenderer.invoke('vm:mirrors'),
      graphicsStatus: () => ipcRenderer.invoke('vm:graphicsStatus'),
      graphicsStart: (opts: unknown) => ipcRenderer.invoke('vm:graphicsStart', opts || {}),
      graphicsStop: () => ipcRenderer.invoke('vm:graphicsStop'),
      graphicsChromium: (opts: unknown) => ipcRenderer.invoke('vm:graphicsChromium', opts || {}),
      sync: (opts: unknown) => ipcRenderer.invoke('vm:sync', opts || {}),
      syncStatus: () => ipcRenderer.invoke('vm:syncStatus'),
      chooseWorkspaceRoot: () => ipcRenderer.invoke('vm:chooseWorkspaceRoot'),
      onSyncDone: (cb: ChannelCallback) => onChannel('vm:sync-done', cb),
      onSyncWarn: (cb: ChannelCallback) => onChannel('vm:sync-warn', cb),
      chooseAssetsDir: () => ipcRenderer.invoke('vm:chooseAssetsDir'),
      openAssetsDir: () => ipcRenderer.invoke('vm:openAssetsDir'),
      emergencyHostMode: () => ipcRenderer.invoke('vm:emergencyHostMode'),
      onProgress: (cb: ChannelCallback) => onChannel('vm:progress', cb),
      onState: (cb: ChannelCallback) => onChannel('vm:state', cb),
      onSerial: (cb: ChannelCallback) => onChannel('vm:serial', cb),
    },

    // Paths
    getPath: (name: unknown) => ipcRenderer.invoke('app:getPath', name),
    getAppVersion: () => ipcRenderer.invoke('app:getVersion'),
    platform: process.platform,

    // Dialog
    confirmSensitive: (msg: unknown) => ipcRenderer.invoke('dialog:confirm', msg),
    openFileDialog: (opts: unknown) => ipcRenderer.invoke('dialog:openFile', opts),
    pickLocalFiles: (opts: unknown) => ipcRenderer.invoke('dialog:pickLocalFiles', opts),
    filePickerPrepare: (save: unknown, options: unknown) =>
      ipcRenderer.invoke('filePicker:prepare', save, options),
    filePickerBrowse: (directory: unknown) => ipcRenderer.invoke('filePicker:browse', directory),
    filePickerDownload: (file: unknown) => ipcRenderer.invoke('filePicker:download', file),
    filePickerWrite: (file: unknown, content: unknown) =>
      ipcRenderer.invoke('filePicker:write', file, content),
    filePickerMkdir: (directory: unknown) => ipcRenderer.invoke('filePicker:mkdir', directory),
    filePickerValidate: (file: unknown, config: unknown, overwrite: unknown) =>
      ipcRenderer.invoke('filePicker:validate', file, config, overwrite),
    saveFileDialog: (opts: unknown) => ipcRenderer.invoke('dialog:saveFile', opts),

    // Chat History
    historyList: () => ipcRenderer.invoke('history:list'),
    historyGet: (id: unknown) => ipcRenderer.invoke('history:get', id),
    historySave: (conv: unknown, options: unknown) =>
      ipcRenderer.invoke('history:save', conv, options),
    historyDelete: (id: unknown) => ipcRenderer.invoke('history:delete', id),
    historyRename: (id: unknown, title: unknown) => ipcRenderer.invoke('history:rename', id, title),
    historySetTopics: (id: unknown, topics: unknown) =>
      ipcRenderer.invoke('history:setTopics', id, topics),

    // Babe History (独立持久化，含好感度等会话属性)
    babeHistoryList: () => ipcRenderer.invoke('babeHistory:list'),
    babeHistoryGet: (id: unknown) => ipcRenderer.invoke('babeHistory:get', id),
    babeHistorySave: (conv: unknown, options: unknown) =>
      ipcRenderer.invoke('babeHistory:save', conv, options),
    babeHistoryDelete: (id: unknown) => ipcRenderer.invoke('babeHistory:delete', id),
    babeHistoryRename: (id: unknown, title: unknown) =>
      ipcRenderer.invoke('babeHistory:rename', id, title),

    // Workspace
    workspaceCreate: (options: unknown) => ipcRenderer.invoke('workspace:create', options),
    workspaceInspect: (directory: unknown) => ipcRenderer.invoke('workspace:inspect', directory),
    workspaceRename: (directory: unknown, name: unknown, options: unknown) =>
      ipcRenderer.invoke('workspace:rename', directory, name, options),
    workspaceRetain: (directory: unknown, hasChat: unknown) =>
      ipcRenderer.invoke('workspace:retain', directory, hasChat),
    workspaceResolve: (directory: unknown, options: unknown) =>
      ipcRenderer.invoke('workspace:resolve', directory, options),
    workspaceListLocalDirectories: (directory: unknown) =>
      ipcRenderer.invoke('workspace:listLocalDirectories', directory),
    workspaceSync: (directory: unknown, hostPath: unknown) =>
      ipcRenderer.invoke('workspace:sync', directory, hostPath),
    workspaceGetBase: () => ipcRenderer.invoke('workspace:getBase'),
    workspaceOpenInExplorer: (p: unknown) => ipcRenderer.invoke('workspace:openInExplorer', p),
    workspaceGetFileTree: (p: unknown) => ipcRenderer.invoke('workspace:getFileTree', p),

    // CIBYP-CAS
    casEval: (expression: unknown, options: unknown) =>
      ipcRenderer.invoke('cas:eval', expression, options),
    casPlot: (spec: unknown) => ipcRenderer.invoke('cas:plot', spec),
    casSlider: (slider: unknown) => ipcRenderer.invoke('cas:slider', slider),
    casScene: (action: unknown, payload: unknown) =>
      ipcRenderer.invoke('cas:scene', action, payload),
    casSave: (workspacePath: unknown, fileName: unknown) =>
      ipcRenderer.invoke('cas:save', workspacePath, fileName),
    casLoad: (filePath: unknown) => ipcRenderer.invoke('cas:load', filePath),
    casExport: (workspacePath: unknown, options: unknown) =>
      ipcRenderer.invoke('cas:export', workspacePath, options),
    casGuide: (category: unknown) => ipcRenderer.invoke('cas:guide', category),
    onCasState: (callback: ChannelCallback) => onChannel('cas:state', callback),

    // Lean 4
    lean4Request: (action: unknown, input: unknown) =>
      ipcRenderer.invoke('lean4:request', action, input),
    lean4Status: () => ipcRenderer.invoke('lean4:status'),
    lean4Check: (params: unknown) => ipcRenderer.invoke('lean4:check', params),
    lean4Project: (params: unknown) => ipcRenderer.invoke('lean4:project', params),
    lean4Install: (params: unknown) => ipcRenderer.invoke('lean4:install', params),
    onLean4InstallProgress: (callback: ChannelCallback) =>
      onChannel('lean4:install-progress', callback),

    // OCR
    ocrRecognize: (imagePath: unknown) => ipcRenderer.invoke('ocr:recognize', imagePath),

    // QR Code
    qrScan: (imagePath: unknown) => ipcRenderer.invoke('qr:scan', imagePath),
    qrGenerate: (text: unknown, workspacePath: unknown, filename: unknown) =>
      ipcRenderer.invoke('qr:generate', text, workspacePath, filename),

    // Download
    downloadFile: (url: unknown, filename: unknown, workspacePath: unknown) =>
      ipcRenderer.invoke('file:download', url, filename, workspacePath),

    // Aria2 Download Manager（异步下载、状态查询、暂停/恢复/取消）
    aria2: {
      start: () => ipcRenderer.invoke('aria2:start'),
      status: () => ipcRenderer.invoke('aria2:status'),
      addUri: (url: unknown, opts: unknown) => ipcRenderer.invoke('aria2:add-uri', url, opts),
      tellStatus: (gid: unknown) => ipcRenderer.invoke('aria2:tell-status', gid),
      listAll: () => ipcRenderer.invoke('aria2:list-all'),
      pause: (gid: unknown, force: unknown) => ipcRenderer.invoke('aria2:pause', gid, force),
      unpause: (gid: unknown) => ipcRenderer.invoke('aria2:unpause', gid),
      cancel: (gid: unknown, force: unknown) => ipcRenderer.invoke('aria2:cancel', gid, force),
      removeResult: (gid: unknown) => ipcRenderer.invoke('aria2:remove-result', gid),
    },

    // Proxy（代理设置应用 + aria2 同步）
    applyProxy: (proxy: unknown) => ipcRenderer.invoke('proxy:apply', proxy),

    // Network Tools
    httpRequest: (opts: unknown) => ipcRenderer.invoke('net:httpRequest', opts),
    httpFormPost: (opts: unknown) => ipcRenderer.invoke('net:httpFormPost', opts),
    dnsLookup: (hostname: unknown, rrtype: unknown) =>
      ipcRenderer.invoke('net:dnsLookup', hostname, rrtype),
    ping: (host: unknown, count: unknown) => ipcRenderer.invoke('net:ping', host, count),
    urlShorten: (url: unknown) => ipcRenderer.invoke('net:urlShorten', url),
    urlEncodeDecode: (input: unknown, operation: unknown) =>
      ipcRenderer.invoke('net:urlEncodeDecode', input, operation),
    checkSSLCert: (hostname: unknown, port: unknown) =>
      ipcRenderer.invoke('net:checkSSLCert', hostname, port),
    traceroute: (host: unknown) => ipcRenderer.invoke('net:traceroute', host),
    portScan: (host: unknown, ports: unknown, timeout: unknown) =>
      ipcRenderer.invoke('net:portScan', host, ports, timeout),

    // Firmware
    firmwareExport: () => ipcRenderer.invoke('firmware:export'),

    // Dialog Events (for in-app modals)
    onShowConfirmDialog: (cb: ChannelCallback) => onChannel('show-confirm-dialog', cb),
    sendConfirmDialogResponse: (response: unknown) =>
      ipcRenderer.send('confirm-dialog-response', response),
    // File picker dialog uses system dialog now

    // Sanguosha Game
    openSanguosha: (aiCount: unknown) => ipcRenderer.invoke('sanguosha:open', aiCount),

    // Flying Flower Game
    openFlyingFlower: (aiCount: unknown) => ipcRenderer.invoke('flyingflower:open', aiCount),

    // Undercover Game
    openUndercover: (aiCount: unknown) => ipcRenderer.invoke('undercover:open', aiCount),

    // Idiom Chain Game
    openIdiom: (aiCount: unknown) => ipcRenderer.invoke('idiom:open', aiCount),

    // Guess Character Game
    openGuessCharacter: (aiCount: unknown, category: unknown) =>
      ipcRenderer.invoke('guesscharacter:open', aiCount, category),

    // CIBYP-CAD - 2D drafting CAD sub-application
    openCipypCad: () => ipcRenderer.invoke('cipypcad:open'),
    cadRunCommand: (cmd: unknown) => ipcRenderer.invoke('cipypcad:runCommand', cmd),
    cadRunCommands: (cmds: unknown) => ipcRenderer.invoke('cipypcad:runCommands', cmds),
    cadGetState: () => ipcRenderer.invoke('cipypcad:getState'),
    cadGetObjectList: () => ipcRenderer.invoke('cipypcad:getObjectList'),
    cadSaveProject: (path: unknown) => ipcRenderer.invoke('cipypcad:saveProject', path),
    cadSaveProjectDialog: () => ipcRenderer.invoke('cipypcad:saveProjectDialog'),
    cadLoadProject: (path: unknown) => ipcRenderer.invoke('cipypcad:loadProject', path),
    cadLoadProjectDialog: () => ipcRenderer.invoke('cipypcad:loadProjectDialog'),
    cadExportDxf: (path: unknown) => ipcRenderer.invoke('cipypcad:exportDxf', path),
    cadImportDxfDialog: () => ipcRenderer.invoke('cipypcad:importDxfDialog'),
    cadGetHatchPatterns: () => ipcRenderer.invoke('cipypcad:getHatchPatterns'),
    cadExportImage: (path: unknown, format: unknown) =>
      ipcRenderer.invoke('cipypcad:exportImage', path, format),
    cadClose: () => ipcRenderer.invoke('cipypcad:close'),
    cadAgentClose: () => ipcRenderer.invoke('cipypcad:agentClose'),

    // CIBYP-PCB-EDA - PCB design sub-application (schematic + layout + Gerber)
    openPcbEda: () => ipcRenderer.invoke('pcbeda:open'),
    pcbRunCommand: (cmd: unknown) => ipcRenderer.invoke('pcbeda:runCommand', cmd),
    pcbRunCommands: (cmds: unknown) => ipcRenderer.invoke('pcbeda:runCommands', cmds),
    pcbGetState: () => ipcRenderer.invoke('pcbeda:getState'),
    pcbSaveProject: (path: unknown, multi: unknown) =>
      ipcRenderer.invoke('pcbeda:saveProject', path, multi),
    pcbLoadProject: (path: unknown) => ipcRenderer.invoke('pcbeda:loadProject', path),
    pcbExportFiles: (dir: unknown, files: unknown, zipName: unknown) =>
      ipcRenderer.invoke('pcbeda:exportFiles', dir, files, zipName),
    pcbWriteFile: (path: unknown, content: unknown) =>
      ipcRenderer.invoke('pcbeda:writeFile', path, content),
    pcbExportGerber: (dir: unknown, baseName: unknown, options: unknown, zipName: unknown) =>
      ipcRenderer.invoke('pcbeda:exportGerber', dir, baseName, options, zipName),
    pcbExportTextFile: (kind: unknown, path: unknown, baseName: unknown) =>
      ipcRenderer.invoke('pcbeda:exportTextFile', kind, path, baseName),
    pcbImportFile: (path: unknown) => ipcRenderer.invoke('pcbeda:importFile', path),
    pcbClose: () => ipcRenderer.invoke('pcbeda:close'),
    pcbAgentClose: () => ipcRenderer.invoke('pcbeda:agentClose'),

    // MCP
    mcpListServers: () => ipcRenderer.invoke('mcp:listServers'),
    mcpAddServer: (config: unknown) => ipcRenderer.invoke('mcp:addServer', config),
    mcpRemoveServer: (name: unknown) => ipcRenderer.invoke('mcp:removeServer', name),
    mcpUpdateServer: (name: unknown, updates: unknown) =>
      ipcRenderer.invoke('mcp:updateServer', name, updates),
    mcpConnect: (name: unknown) => ipcRenderer.invoke('mcp:connect', name),
    mcpDisconnect: (name: unknown) => ipcRenderer.invoke('mcp:disconnect', name),
    mcpListTools: (serverName: unknown) => ipcRenderer.invoke('mcp:listTools', serverName),
    pwGetProfileSources: () => ipcRenderer.invoke('pw:getProfileSources'),
    pwCopyProfile: (sourceId: unknown) => ipcRenderer.invoke('pw:copyProfile', sourceId),
    onMcpChanged: (cb: ChannelCallback) => onChannel('mcp:servers-changed', cb),
    // ---- DeepSeek 插件 ----
    dsListPlugins: () => ipcRenderer.invoke('plugins:list'),
    dsInstallLocal: (dirPath: unknown) => ipcRenderer.invoke('plugins:installLocal', dirPath),
    dsInstallNpm: (name: unknown) => ipcRenderer.invoke('plugins:installNpm', name),
    dsInstallGithub: (repo: unknown) => ipcRenderer.invoke('plugins:installGithub', repo),
    dsInstallTgz: (filePath: unknown) => ipcRenderer.invoke('plugins:installTgz', filePath),
    dsUpdatePlugin: (id: unknown, ref: unknown) => ipcRenderer.invoke('plugins:update', id, ref),
    dsSetPluginEnabled: (id: unknown, enabled: unknown) =>
      ipcRenderer.invoke('plugins:setEnabled', id, enabled),
    dsUninstallPlugin: (id: unknown) => ipcRenderer.invoke('plugins:uninstall', id),
    dsSetPluginConfig: (id: unknown, patch: unknown) =>
      ipcRenderer.invoke('plugins:setConfig', id, patch),
    dsListPluginTools: () => ipcRenderer.invoke('ds:listTools'),
    dsPluginToolCall: (
      pluginId: unknown,
      toolName: unknown,
      args: unknown,
      cwd: unknown,
      sandboxMode: unknown,
      sessionKey: unknown,
      callId: unknown,
    ) =>
      ipcRenderer.invoke('ds:toolCall', pluginId, toolName, args, {
        cwd,
        sandboxMode,
        sessionKey,
        callId,
      }),
    dsPluginTurnStopping: (sessionKey: unknown) =>
      ipcRenderer.invoke('ds:turnStopping', sessionKey),
    dsAgentSync: (entries: unknown) => ipcRenderer.invoke('ds:agentsSync', entries),
    dsApprovalRespond: (id: unknown, outcome: unknown) =>
      ipcRenderer.invoke('ds:approvalRespond', id, outcome),
    automationList: () => ipcRenderer.invoke('automation:list'),
    automationUpdateSettings: (cfg: unknown) =>
      ipcRenderer.invoke('automation:updateSettings', cfg),
    automationGenerateTokenValue: () => ipcRenderer.invoke('automation:generateTokenValue'),
    automationSave: (task: unknown) => ipcRenderer.invoke('automation:save', task),
    onAutomationChanged: (cb: ChannelCallback) => onChannel('automation:changed', cb),
    automationDelete: (id: unknown) => ipcRenderer.invoke('automation:delete', id),
    automationSetEnabled: (id: unknown, enabled: unknown) =>
      ipcRenderer.invoke('automation:setEnabled', id, enabled),
    automationRun: (id: unknown, params: unknown) =>
      ipcRenderer.invoke('automation:run', id, params),
    automationTest: (task: unknown, params: unknown) =>
      ipcRenderer.invoke('automation:test', task, params),
    automationGetGuide: (topic: unknown) => ipcRenderer.invoke('automation:guide', topic),
    openAutomationEditor: (id: unknown) =>
      ipcRenderer.invoke('automation-editor:open', id ? { id } : {}),
    detectEnvironment: () => ipcRenderer.invoke('env:detect'),
    onPluginsChanged: (cb: ChannelCallback) => onChannel('plugins:changed', cb),
    onPluginsInstallProgress: (cb: ChannelCallback) => onChannel('plugins:installProgress', cb),
    onDsAgentMessage: (cb: ChannelCallback) => onChannel('ds:pluginAgentMessage', cb),
    onDsAgentCreateRequest: (cb: ChannelCallback) => {
      return onChannel('ds:agentCreate', (payload: unknown) => {
        const request = payload as { requestId?: unknown } | null | undefined;
        if (!request || !request.requestId) return;
        Promise.resolve()
          .then(() => cb(payload))
          .then(
            (result: unknown) =>
              ipcRenderer.send('ds:agentCreateResult', request.requestId, result || {}),
            (error: { message?: unknown } | null | undefined) =>
              ipcRenderer.send('ds:agentCreateResult', request.requestId, {
                error: error && error.message ? error.message : String(error),
              }),
          );
      });
    },
    onDsAgentResumeRequest: (cb: ChannelCallback) => {
      return onChannel('ds:agentResume', (payload: unknown) => {
        const request = payload as { requestId?: unknown } | null | undefined;
        if (!request || !request.requestId) return;
        Promise.resolve()
          .then(() => cb(payload))
          .then(
            (result: unknown) =>
              ipcRenderer.send('ds:agentResumeResult', request.requestId, result || {}),
            (error: { message?: unknown } | null | undefined) =>
              ipcRenderer.send('ds:agentResumeResult', request.requestId, {
                error: error && error.message ? error.message : String(error),
              }),
          );
      });
    },
    onDsApprovalRequest: (cb: ChannelCallback) => onChannel('ds:approvalRequest', cb),
    onAutomationDispatch: (cb: ChannelCallback) => {
      return onChannel('automation:dispatch', (payload: unknown) => {
        const request = payload as { requestId?: unknown } | null | undefined;
        if (!request || !request.requestId) return;
        Promise.resolve()
          .then(() => cb(payload))
          .then(
            (result: unknown) =>
              ipcRenderer.send('automation:dispatched', request.requestId, result || {}),
            (error: { message?: unknown } | null | undefined) =>
              ipcRenderer.send('automation:dispatched', request.requestId, {
                error: error && error.message ? error.message : String(error),
              }),
          );
      });
    },
    mcpCallTool: (serverName: unknown, toolName: unknown, args: unknown) =>
      ipcRenderer.invoke('mcp:callTool', serverName, toolName, args),
    mcpGetStatus: () => ipcRenderer.invoke('mcp:getStatus'),

    // Serial Port
    serialListPorts: () => ipcRenderer.invoke('serial:listPorts'),
    serialOpenPort: (path: unknown, options: unknown) =>
      ipcRenderer.invoke('serial:openPort', path, options),
    serialWritePort: (path: unknown, data: unknown, encoding: unknown) =>
      ipcRenderer.invoke('serial:writePort', path, data, encoding),
    serialReadPort: (path: unknown, timeout: unknown, encoding: unknown) =>
      ipcRenderer.invoke('serial:readPort', path, timeout, encoding),
    serialClosePort: (path: unknown) => ipcRenderer.invoke('serial:closePort', path),
    serialSetSignals: (path: unknown, signals: unknown) =>
      ipcRenderer.invoke('serial:setSignals', path, signals),

    // Office
    officeUnpack: (path: unknown) => ipcRenderer.invoke('office:unpack', path),
    officeListContents: (dir: unknown) => ipcRenderer.invoke('office:listContents', dir),
    officeRepack: (dir: unknown, outputPath: unknown) =>
      ipcRenderer.invoke('office:repack', dir, outputPath),
    officeGetSlideTexts: (dir: unknown, slideFile: unknown) =>
      ipcRenderer.invoke('office:getSlideTexts', dir, slideFile),
    officeSetSlideTexts: (dir: unknown, slideFile: unknown, translations: unknown) =>
      ipcRenderer.invoke('office:setSlideTexts', dir, slideFile, translations),
    officeWordExtract: (pathOrDir: unknown, options: unknown) =>
      ipcRenderer.invoke('office:wordExtract', pathOrDir, options),
    officeWordApplyTexts: (pathOrDir: unknown, updates: unknown) =>
      ipcRenderer.invoke('office:wordApplyTexts', pathOrDir, updates),
    officeWordGetStyles: (pathOrDir: unknown) =>
      ipcRenderer.invoke('office:wordGetStyles', pathOrDir),
    officeWordFillTemplate: (pathOrDir: unknown, replacements: unknown) =>
      ipcRenderer.invoke('office:wordFillTemplate', pathOrDir, replacements),

    // Office-Word（正规库）
    wordExtractText: (path: unknown, format: unknown) =>
      ipcRenderer.invoke('word:extractText', path, format),
    wordCreate: (spec: unknown, workspacePath: unknown) =>
      ipcRenderer.invoke('word:create', spec, workspacePath),
    wordFillTemplate: (
      templatePath: unknown,
      outputPath: unknown,
      data: unknown,
      workspacePath: unknown,
    ) => ipcRenderer.invoke('word:fillTemplate', templatePath, outputPath, data, workspacePath),
    wordGetMetadata: (path: unknown) => ipcRenderer.invoke('word:getMetadata', path),
    wordListStyles: (path: unknown) => ipcRenderer.invoke('word:listStyles', path),

    // PPT Maker
    pptMakerCreate: (spec: unknown, workspacePath: unknown) =>
      ipcRenderer.invoke('ppt:create', spec, workspacePath),

    // Spreadsheet File I/O
    spreadsheetImportFile: (filePath: unknown) =>
      ipcRenderer.invoke('spreadsheet:importFile', filePath),
    spreadsheetExportFile: (filePath: unknown, cells: unknown, sheetName: unknown) =>
      ipcRenderer.invoke('spreadsheet:exportFile', filePath, cells, sheetName),

    // Email
    emailGenerateTOTP: () => ipcRenderer.invoke('email:generateTOTP'),
    emailSaveTOTPSecret: (secret: unknown) => ipcRenderer.invoke('email:saveTOTPSecret', secret),
    emailVerifyTOTP: (code: unknown) => ipcRenderer.invoke('email:verifyTOTP', code),
    emailConnect: () => ipcRenderer.invoke('email:connect'),
    emailDisconnect: () => ipcRenderer.invoke('email:disconnect'),
    emailSend: (to: unknown, subject: unknown, html: unknown, text: unknown) =>
      ipcRenderer.invoke('email:send', to, subject, html, text),
    emailFetchNew: () => ipcRenderer.invoke('email:fetchNew'),
    emailStartPolling: () => ipcRenderer.invoke('email:startPolling'),
    emailStopPolling: () => ipcRenderer.invoke('email:stopPolling'),
    emailRequestApproval: (toolName: unknown, args: unknown, chatMd: unknown) =>
      ipcRenderer.invoke('email:requestApproval', toolName, args, chatMd),
    emailSendConversation: (messages: unknown, title: unknown) =>
      ipcRenderer.invoke('email:sendConversation', messages, title),
    onEmailReceived: (cb: ChannelCallback) => onChannel('email:received', cb),

    // FediKitten
    fedikittenGetState: () => ipcRenderer.invoke('fedikitten:getState'),
    fedikittenLogin: (url: unknown, username: unknown, password: unknown) =>
      ipcRenderer.invoke('fedikitten:login', url, username, password),
    fedikittenLogout: () => ipcRenderer.invoke('fedikitten:logout'),
    fedikittenCall: (toolName: unknown, args: unknown) =>
      ipcRenderer.invoke('fedikitten:call', toolName, args),

    // CIBYP-IM
    cibypImGetState: () => ipcRenderer.invoke('cibypIm:getState'),
    cibypImLogin: (url: unknown, username: unknown, password: unknown, forceTakeover: unknown) =>
      ipcRenderer.invoke('cibypIm:login', url, username, password, forceTakeover),
    cibypImLogout: () => ipcRenderer.invoke('cibypIm:logout'),
    cibypImCall: (toolName: unknown, args: unknown) =>
      ipcRenderer.invoke('cibypIm:call', toolName, args),
    cibypImSaveConfig: (patch: unknown) => ipcRenderer.invoke('cibypIm:saveConfig', patch),

    // Web Control
    webControlStart: () => ipcRenderer.invoke('webControl:start'),
    webControlStop: () => ipcRenderer.invoke('webControl:stop'),
    webControlReconfigure: () => ipcRenderer.invoke('webControl:reconfigure'),
    webControlGetStatus: () => ipcRenderer.invoke('webControl:getStatus'),
    webControlHashPassword: (password: unknown) =>
      ipcRenderer.invoke('webControl:hashPassword', password),
    webControlGenerateTOTP: () => ipcRenderer.invoke('webControl:generateTOTP'),
    webControlVerifyTOTP: (code: unknown) => ipcRenderer.invoke('webControl:verifyTOTP', code),
    webControlPushMessage: (role: unknown, content: unknown, extra: unknown) =>
      ipcRenderer.send('webControl:pushMessage', role, content, extra),
    webControlPushStatus: (status: unknown) => ipcRenderer.send('webControl:pushStatus', status),
    webControlPushApproval: (toolName: unknown, args: unknown) =>
      ipcRenderer.send('webControl:pushApproval', toolName, args),
    webControlClearApproval: () => ipcRenderer.send('webControl:clearApproval'),
    webControlPushToolCall: (toolName: unknown, args: unknown, status: unknown, result: unknown) =>
      ipcRenderer.send('webControl:pushToolCall', toolName, args, status, result),
    webControlPushConversationSwitch: (conversationId: unknown) =>
      ipcRenderer.send('webControl:pushConversationSwitch', conversationId),
    webControlPushHistoryMessages: (messages: unknown) =>
      ipcRenderer.send('webControl:pushHistoryMessages', messages),
    webControlPushTheme: (vars: unknown) => ipcRenderer.send('webControl:pushTheme', vars),
    webControlPushTarot: (card: unknown) => ipcRenderer.send('webControl:pushTarot', card),
    webControlPushTitle: (title: unknown) => ipcRenderer.send('webControl:pushTitle', title),
    webControlSetWorkDir: (dir: unknown) => ipcRenderer.send('webControl:setWorkDir', dir),
    webControlSetAvatars: (avatars: unknown) => ipcRenderer.send('webControl:setAvatars', avatars),
    webControlPushModeSwitch: (mode: unknown) =>
      ipcRenderer.send('webControl:pushModeSwitch', mode),
    webControlPushContextProgress: (data: unknown) =>
      ipcRenderer.send('webControl:pushContextProgress', data),
    webControlPushSubscriptionUsage: (data: unknown) =>
      ipcRenderer.send('webControl:pushSubscriptionUsage', data),
    webControlPushReoptimizeState: (visible: unknown) =>
      ipcRenderer.send('webControl:pushReoptimizeState', visible),
    webControlPushOskState: (state: unknown) => ipcRenderer.send('webControl:pushOskState', state),
    onWebControlToggleOsk: (cb: ChannelCallback) => onChannel('webControl:toggleOsk', cb),
    onWebControlSwitchMode: (cb: ChannelCallback) => onChannel('webControl:switchMode', cb),
    onWebControlReoptimizeTools: (cb: ChannelCallback) =>
      onChannel('webControl:reoptimizeTools', cb),
    avatarPickAndEncode: () => ipcRenderer.invoke('avatar:pickAndEncode'),
    avatarEncodeFile: (filePath: unknown) => ipcRenderer.invoke('avatar:encodeFile', filePath),
    onWebControlNewChat: (cb: ChannelCallback) => onChannel('webControl:newChat', cb),
    onWebControlSendMessage: (cb: ChannelCallback) => onChannel('webControl:sendMessage', cb),
    onWebControlStopAgent: (cb: ChannelCallback) => onChannel('webControl:stopAgent', cb),
    onWebControlApprovalResponse: (cb: ChannelCallback) =>
      onChannel('webControl:approvalResponse', cb),
    onWebControlLoadConversation: (cb: ChannelCallback) =>
      onChannel('webControl:loadConversation', cb),
    onWebControlRunning: (cb: ChannelCallback) => onChannel('webControl:running', cb),
    // DOM Mirror: renderer listens for mirror-init trigger, sends mirror updates, receives UI events from WebUI
    webControlMirrorInit: (cb: ChannelCallback) => onChannel('webControl:mirrorInit', cb),
    webControlUiEvent: (data: unknown) => ipcRenderer.send('webControl:uiEvent', data),
    webControlMirrorUpdate: (data: unknown) => ipcRenderer.send('webControl:mirrorUpdate', data),
    onWebControlUiEvent: (cb: ChannelCallback) => onChannel('webControl:uiEvent', cb),
    onWebControlFileUploaded: (cb: ChannelCallback) => onChannel('webControl:fileUploaded', cb),
    onGameFinished: (cb: ChannelCallback) => onChannel('game:finished', cb),

    // 语音条：把识别文本填入当前模式输入框 / 自动发送
    onVoiceBarFill: (cb: ChannelCallback) => onChannel('voice:bar:fill', cb),

    // Pending Session: 异常中断时保存正在工作的会话，启动时弹模态框询问是否继续
    onSavePending: (cb: ChannelCallback) => onChannel('agent:save-pending', cb),
    savePendingSession: (payload: unknown) =>
      ipcRenderer.invoke('agent:save-pending-session', payload),
    skipPending: () => ipcRenderer.invoke('agent:skip-pending'),
    getPendingSession: () => ipcRenderer.invoke('agent:get-pending-session'),
    clearPendingSession: () => ipcRenderer.invoke('agent:clear-pending-session'),

    // Notifications: 系统桌面通知（敏感操作/会话完成/问卷/文件呈递等需用户干预时）
    sendNotification: (opts: unknown) => ipcRenderer.invoke('notifications:send', opts),
    onNotificationClick: (cb: ChannelCallback) => onChannel('notifications:click', cb),

    // 更新检查：GitHub Releases 自动更新（设置页「更新」tab）
    updatesCheck: () => ipcRenderer.invoke('updates:check'),
    updatesStart: () => ipcRenderer.invoke('updates:start'),
    updatesStatus: () => ipcRenderer.invoke('updates:status'),
    remoteTorStart: () => ipcRenderer.invoke('remoteTor:start'),
    remoteTorStop: () => ipcRenderer.invoke('remoteTor:stop'),
    remoteTorStatus: () => ipcRenderer.invoke('remoteTor:status'),
    onRemoteTorState: (callback: ChannelCallback) => onChannel('remoteTor:state', callback),
    privacyTorStart: () => ipcRenderer.invoke('privacyTor:start'),
    privacyTorStop: () => ipcRenderer.invoke('privacyTor:stop'),
    privacyTorStatus: () => ipcRenderer.invoke('privacyTor:status'),
    onPrivacyTorState: (callback: ChannelCallback) => onChannel('privacyTor:state', callback),
    updatesInstall: () => ipcRenderer.invoke('updates:install'),
    onUpdatesState: (callback: ChannelCallback) => onChannel('updates:state', callback),
    updatesSave: (cfg: unknown) => ipcRenderer.invoke('updates:save', cfg),
    updatesOpenRelease: (url: unknown) => ipcRenderer.invoke('updates:openRelease', url),
  };
  return { api, dispose };
}
export = { createApiFacade };

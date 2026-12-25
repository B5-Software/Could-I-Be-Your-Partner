/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { createChannelSubscriptions } = require('./channel-subscriptions');
function createApiFacade(ipcRenderer) {
  const { subscribe: onChannel, dispose } = createChannelSubscriptions(ipcRenderer);
  const api = {
    backendRequest: (method, ...args) => ipcRenderer.invoke('backend:request', method, ...args),
    remoteCall: (method, params = {}) => ipcRenderer.invoke('remote:invoke', method, params),
    onBackendEvent: (callback) => onChannel('agent:session-event', callback),
    backendRemoteConnect: (options) => ipcRenderer.invoke('backend:remote-connect', options),
    backendRemoteDisconnect: () => ipcRenderer.invoke('backend:remote-disconnect'),
    backendRemoteStatus: () => ipcRenderer.invoke('backend:remote-status'),
    onBackendReconnected: (callback) => onChannel('backend:reconnected', callback),
    onBackendConnection: (callback) => onChannel('backend:connection', callback),
    onVMFileDialogOpen: (cb) => onChannel('vmFileDialog:open', cb),
    onVMFileDialogClose: (cb) => onChannel('vmFileDialog:close', cb),
    vmFileDialogConfig: (id) => ipcRenderer.invoke('vmFileDialog:config', id),
    vmFileDialogBrowse: (id, directory) => ipcRenderer.invoke('vmFileDialog:browse', id, directory),
    vmFileDialogMkdir: (id, directory) => ipcRenderer.invoke('vmFileDialog:mkdir', id, directory),
    vmFileDialogChoose: (id, file, overwrite) =>
      ipcRenderer.invoke('vmFileDialog:choose', id, file, overwrite),
    vmFileDialogCancel: (id) => ipcRenderer.invoke('vmFileDialog:cancel', id),
    codeOSSOpen: (directory) => ipcRenderer.invoke('codeoss:open', directory),
    codeOSSOpenWeb: (directory) => ipcRenderer.invoke('codeoss:open-web', directory),
    codeOSSStatus: () => ipcRenderer.invoke('codeoss:status'),
    codeOSSVersion: () => ipcRenderer.invoke('codeoss:version'),
    todoGet: () => ipcRenderer.invoke('todo:get'),
    startupRuntime: () => ipcRenderer.invoke('app:startup-runtime'),
    todoMutate: (args) => ipcRenderer.invoke('todo:mutate', args),
    onTodoState: (callback) => onChannel('todo:state', callback),
    codeOSSLayout: (layout) => ipcRenderer.invoke('codeoss:layout', layout),
    codeOSSCommand: (command) => ipcRenderer.invoke('codeoss:command', command),
    codeOSSContext: () => ipcRenderer.invoke('codeoss:context'),
    codeOSSLanguage: (params, workspace) =>
      ipcRenderer.invoke('codeoss:language', params, workspace),
    codeOSSChanges: (action = 'list', id) => ipcRenderer.invoke('codeoss:changes', action, id),
    onCodeOSSIDEState: (cb) => onChannel('codeoss:ide-state', cb),
    onCodeOSSChanges: (cb) => onChannel('codeoss:changes', cb),
    onCodeOSSInteraction: (cb) => onChannel('codeoss:interaction', cb),
    codeOSSAgentResponse: (response) => ipcRenderer.invoke('codeoss:agent-response', response),
    onCodeOSSState: (cb) => onChannel('codeoss:state', cb),
    onCodeOSSWorkspace: (cb) => onChannel('codeoss:workspace', cb),
    onCodeOSSAgentRequest: (cb) => onChannel('codeoss:agent-request', cb),
    // 运行位置=虚拟机时把宿主路径翻译为 VM 内路径（顶层别名，渲染层附件提示词用）
    runtimeToVmPath: (p) => ipcRenderer.invoke('runtime:toVmPath', p),
    // Settings
    getSettings: () => ipcRenderer.invoke('settings:get'),
    settingsAssistantCatalog: (query) => ipcRenderer.invoke('settings-assistant:catalog', query),
    settingsAssistantPatch: (changes) => ipcRenderer.invoke('settings-assistant:patch', changes),
    settingsAssistantReset: (paths) => ipcRenderer.invoke('settings-assistant:reset', paths),
    settingsAssistantNavigate: (path) => ipcRenderer.invoke('settings-assistant:navigate', path),
    setSettings: (s) => ipcRenderer.invoke('settings:set', s),
    // 监听设置广播（语言/主题/输入法/语音等），返回取消订阅函数
    onSettingsChanged: (cb) => onChannel('settings:changed', cb),

    // Theme
    getTheme: () => ipcRenderer.invoke('theme:get'),
    onThemeChanged: (cb) => onChannel('theme:changed', cb),
    onFrontendOverride: (cb) => onChannel('theme:frontend-override', cb),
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
    rendererFailed: (message) => ipcRenderer.send('app:renderer-failed', message),

    // Tray Mode (后台托盘模式)
    // 监听主进程发出的"关闭时询问"事件 → 渲染器弹模态框
    onTrayAskCloseDecision: (cb) => onChannel('tray:ask-close-decision', cb),
    // 渲染器回传用户的决策：'always' | 'once' | 'never' | 'cancel'
    trayRespondCloseDecision: (decision) =>
      ipcRenderer.send('tray:respond-close-decision', decision),
    // 修改设置项
    traySetCloseToTray: (mode) => ipcRenderer.invoke('tray:set-close-to-tray', mode),
    traySetEnabled: (enabled) => ipcRenderer.invoke('tray:set-enabled', enabled),
    // 手动测试
    trayHideToTray: () => ipcRenderer.invoke('tray:hide-to-tray'),
    trayShowWindow: () => ipcRenderer.invoke('tray:show-window'),

    // Memory
    memorySearch: (q) => ipcRenderer.invoke('memory:search', q),
    nativeSubagentStart: (key, args) => ipcRenderer.invoke('native-subagent:start', key, args),
    nativeSubagentControl: (key, args) => ipcRenderer.invoke('native-subagent:control', key, args),
    babeRelationshipGet: () => ipcRenderer.invoke('babe-relationship:get'),
    babeRelationshipContext: (language) =>
      ipcRenderer.invoke('babe-relationship:context', language),
    babeRelationshipBegin: (input) => ipcRenderer.invoke('babe-relationship:begin', input),
    babeRelationshipComplete: (input) => ipcRenderer.invoke('babe-relationship:complete', input),
    babeRelationshipEdit: (input) => ipcRenderer.invoke('babe-relationship:edit', input),
    onBabeRelationshipChanged: (callback) => onChannel('babe-relationship:changed', callback),
    automaticMemoryList: (query) => ipcRenderer.invoke('automatic-memory:list', query),
    automaticMemoryEdit: (input) => ipcRenderer.invoke('automatic-memory:edit', input),
    automaticMemoryRemove: (input) => ipcRenderer.invoke('automatic-memory:remove', input),
    automaticMemoryRecall: (input) => ipcRenderer.invoke('automatic-memory:recall', input),
    automaticMemoryObserve: (input) => ipcRenderer.invoke('automatic-memory:observe', input),
    onAutomaticMemoryChanged: (callback) => onChannel('automatic-memory:changed', callback),
    memoryAdd: (item) => ipcRenderer.invoke('memory:add', item),
    memoryDelete: (id) => ipcRenderer.invoke('memory:delete', id),
    memoryUpdate: (id, data) => ipcRenderer.invoke('memory:update', { id, data }),

    // 历史搜索（标题/内容，主进程分页扫描）
    historySearch: (opts) => ipcRenderer.invoke('history:search', opts),

    // Knowledge Base
    knowledgeSearch: (q) => ipcRenderer.invoke('knowledge:search', q),
    knowledgeAdd: (item) => ipcRenderer.invoke('knowledge:add', item),
    knowledgeDelete: (id) => ipcRenderer.invoke('knowledge:delete', id),
    knowledgeUpdate: (id, data) => ipcRenderer.invoke('knowledge:update', { id, data }),
    knowledgeImportFile: (p, workspacePath) =>
      ipcRenderer.invoke('knowledge:importFile', p, workspacePath),

    // File System
    readFile: (p, encoding) => ipcRenderer.invoke('fs:readFile', p, encoding),
    writeFile: (p, c, opts) => ipcRenderer.invoke('fs:writeFile', p, c, opts),
    createFile: (p, c, opts) => ipcRenderer.invoke('fs:createFile', p, c, opts),
    getFileEncodingInfo: (p) => ipcRenderer.invoke('fs:getFileInfo', p),
    statPresentableFile: (p) => ipcRenderer.invoke('fs:presentableFile', p),
    convertFileEncoding: (p, opts) => ipcRenderer.invoke('fs:convertFileEncoding', p, opts),
    deleteFile: (p) => ipcRenderer.invoke('fs:deleteFile', p),
    moveFile: (s, d) => ipcRenderer.invoke('fs:moveFile', s, d),
    copyFile: (s, d) => ipcRenderer.invoke('fs:copyFile', s, d),
    listDirectory: (p) => ipcRenderer.invoke('fs:listDirectory', p),
    makeDirectory: (p) => ipcRenderer.invoke('fs:makeDirectory', p),
    deleteDirectory: (p) => ipcRenderer.invoke('fs:deleteDirectory', p),
    localSearch: (dir, pattern, options) =>
      ipcRenderer.invoke('fs:localSearch', dir, pattern, options),
    searchInFiles: (paths, pattern, options) =>
      ipcRenderer.invoke('fs:searchInFiles', paths, pattern, options),
    readFileBase64: (p) => ipcRenderer.invoke('fs:readFileBase64', p),
    saveUploadedFile: (name, data) => ipcRenderer.invoke('fs:saveUploadedFile', name, data),

    // Terminal
    makeTerminal: (cwd, sessionKey, sandboxMode) =>
      ipcRenderer.invoke('terminal:make', cwd, { sessionKey, sandboxMode }),
    terminalShellInfo: (location) => ipcRenderer.invoke('terminal:shellInfo', location),
    terminalPickShell: (location) => ipcRenderer.invoke('terminal:pickShell', location),
    runTerminalCommand: (id, cmd, yieldMs) => ipcRenderer.invoke('terminal:run', id, cmd, yieldMs),
    awaitTerminalCommand: (id, cmd, timeoutMs) =>
      ipcRenderer.invoke('terminal:await', id, cmd, timeoutMs),
    killTerminal: (id) => ipcRenderer.invoke('terminal:kill', id),
    // 终端可见化：列出所有终端、回写用户输入、调整尺寸、获取历史
    listTerminals: () => ipcRenderer.invoke('terminal:list'),
    writeTerminal: (id, data) => ipcRenderer.invoke('terminal:write', id, data),
    resizeTerminal: (id, cols, rows) => ipcRenderer.invoke('terminal:resize', id, cols, rows),
    getTerminalHistory: (id) => ipcRenderer.invoke('terminal:getHistory', id),
    // 终端交互工具集：读取输出、发送文本（不带回车）、发送按键序列
    readTerminalOutput: (id, lastLines) => ipcRenderer.invoke('terminal:read', id, lastLines),
    sendTerminalText: (id, text) => ipcRenderer.invoke('terminal:sendText', id, text),
    pressTerminalKey: (id, keyName) => ipcRenderer.invoke('terminal:pressKey', id, keyName),
    onTerminalData: (cb) => onChannel('terminal:data', cb),
    onTerminalCreated: (cb) => onChannel('terminal:created', cb),
    onTerminalExit: (cb) => onChannel('terminal:exit', cb),

    // Clipboard
    readClipboard: () => ipcRenderer.invoke('clipboard:read'),
    writeClipboard: (t) => ipcRenderer.invoke('clipboard:write', t),

    // Screenshot
    takeScreenshot: (workspacePath) => ipcRenderer.invoke('screenshot:take', workspacePath),

    // System
    getSystemInfo: () => ipcRenderer.invoke('system:info'),
    getFullSystemInfo: () => ipcRenderer.invoke('system:fullInfo'),
    getNetworkStatus: () => ipcRenderer.invoke('system:network'),

    // Shell
    openBrowser: (url) => ipcRenderer.invoke('shell:openBrowser', url),
    openHostBrowser: (url) => ipcRenderer.invoke('shell:openHostBrowser', url),
    openFileExplorer: (p) => ipcRenderer.invoke('shell:openFileExplorer', p),

    // Calculator
    calcEvaluate: (expression) => ipcRenderer.invoke('calc:evaluate', expression),
    calcFactorInteger: (value) => ipcRenderer.invoke('calc:factorInteger', value),
    calcGcdLcm: (values) => ipcRenderer.invoke('calc:gcdLcm', values),
    calcBaseConvert: (value, fromBase, toBase) =>
      ipcRenderer.invoke('calc:baseConvert', value, fromBase, toBase),
    calcFactorial: (n) => ipcRenderer.invoke('calc:factorial', n),
    calcComplexMath: (operation, a, b, exponent) =>
      ipcRenderer.invoke('calc:complexMath', operation, a, b, exponent),
    calcMatrixMath: (operation, A, B) => ipcRenderer.invoke('calc:matrixMath', operation, A, B),
    calcVectorMath: (operation, a, b, c) =>
      ipcRenderer.invoke('calc:vectorMath', operation, a, b, c),
    calcSolveInequality: (coefficients, relation, variable) =>
      ipcRenderer.invoke('calc:solveInequality', coefficients, relation, variable),
    calcSolveLinearSystem: (A, b) => ipcRenderer.invoke('calc:solveLinearSystem', A, b),
    calcSolvePolynomial: (coefficients) => ipcRenderer.invoke('calc:solvePolynomial', coefficients),
    calcDistribution: (distribution, operation, params, x) =>
      ipcRenderer.invoke('calc:distributionCalc', distribution, operation, params, x),
    calcCombinatorics: (operation, n, r, repetition) =>
      ipcRenderer.invoke('calc:combinatorics', operation, n, r, repetition),
    calcFractionBaseConvert: (value, fromBase, toBase, precision) =>
      ipcRenderer.invoke('calc:fractionBaseConvert', value, fromBase, toBase, precision),

    // Code Execution
    runJS: (code, cwd, sandboxMode) => ipcRenderer.invoke('code:runJS', code, cwd, sandboxMode),
    runNodeJS: (code, cwd, sandboxMode) =>
      ipcRenderer.invoke('code:runNodeJS', code, cwd, sandboxMode),
    runShell: (script, cwd, sandboxMode, options) =>
      ipcRenderer.invoke('code:runShell', script, cwd, sandboxMode, options),
    runPython: (code, cwd, sandboxMode) =>
      ipcRenderer.invoke('code:runPython', code, cwd, sandboxMode),
    sandboxGetStatus: () => ipcRenderer.invoke('sandbox:getStatus'),
    sandboxProbe: () => ipcRenderer.invoke('sandbox:probe'),

    // Image Generation
    generateImage: (prompt, workspacePath) =>
      ipcRenderer.invoke('image:generate', prompt, workspacePath),
    imageProviders: () => ipcRenderer.invoke('image:providers'),

    // Web
    workspaceOpenCurrent: (directory) => ipcRenderer.invoke('workspace:cwd', directory),
    webSearch: (options, workspacePath) =>
      ipcRenderer.invoke(
        'web:search',
        typeof options === 'string' ? { query: options, workspacePath } : options,
      ),
    webFetch: (options) => ipcRenderer.invoke('web:fetch', options),
    webOffscreenSnapshotOCR: (options) => ipcRenderer.invoke('web:offscreenSnapshotOCR', options),
    webOffscreenRenderedContent: (options) =>
      ipcRenderer.invoke('web:offscreenRenderedContent', options),

    // Tarot
    drawTarot: (options) => ipcRenderer.invoke('tarot:draw', options),

    // TRNG
    trngListPorts: () => ipcRenderer.invoke('trng:listPorts'),
    trngTest: () => ipcRenderer.invoke('trng:test'),

    // Skills
    listSkills: () => ipcRenderer.invoke('skills:list'),
    createSkill: (s) => ipcRenderer.invoke('skills:create', s),
    deleteSkill: (id) => ipcRenderer.invoke('skills:delete', id),
    updateSkill: (id, data) => ipcRenderer.invoke('skills:update', id, data),
    openSkillEditor: (payload) => ipcRenderer.invoke('skill-editor:open', payload),
    onSkillsChanged: (cb) => onChannel('skills:changed', cb),

    // ---- Code Mode ----
    codeOpenWorkspace: () => ipcRenderer.invoke('code:openWorkspace'),
    codeGetLastWorkspace: () => ipcRenderer.invoke('code:getLastWorkspace'),
    codeSetLastWorkspace: (wsPath) => ipcRenderer.invoke('code:setLastWorkspace', wsPath),
    codeListHistory: (ws) => ipcRenderer.invoke('code:listHistory', ws),
    codeListHistoryRoots: () => ipcRenderer.invoke('code:listHistoryRoots'),
    codeLoadHistory: (ws, id) => ipcRenderer.invoke('code:loadHistory', ws, id),
    codeSaveHistory: (ws, id, data, options) =>
      ipcRenderer.invoke('code:saveHistory', ws, id, data, options),
    codeDeleteHistory: (ws, id) => ipcRenderer.invoke('code:deleteHistory', ws, id),
    codeWorkingTree: (dir, file) => ipcRenderer.invoke('code:workingTree', dir, file),
    codeGetFileTree: (dir) => ipcRenderer.invoke('code:getFileTree', dir),

    // ---- Playwright Browser ----
    browserNavigate: (url, waitUntil, workspacePath) =>
      ipcRenderer.invoke('browser:navigate', url, waitUntil, workspacePath),
    browserScreenshot: (fullPage, workspacePath) =>
      ipcRenderer.invoke('browser:screenshot', fullPage, workspacePath),
    browserClick: (selector, timeout, workspacePath) =>
      ipcRenderer.invoke('browser:click', selector, timeout, workspacePath),
    browserType: (selector, text, submit, clear, workspacePath) =>
      ipcRenderer.invoke('browser:type', selector, text, submit, clear, workspacePath),
    browserGetContent: (selector, workspacePath) =>
      ipcRenderer.invoke('browser:getContent', selector, workspacePath),
    browserEvaluate: (script, workspacePath) =>
      ipcRenderer.invoke('browser:evaluate', script, workspacePath),
    browserScroll: (dir, amount, workspacePath) =>
      ipcRenderer.invoke('browser:scroll', dir, amount, workspacePath),
    browserBack: (workspacePath) => ipcRenderer.invoke('browser:back', workspacePath),
    browserForward: (workspacePath) => ipcRenderer.invoke('browser:forward', workspacePath),
    browserRefresh: (workspacePath) => ipcRenderer.invoke('browser:refresh', workspacePath),
    browserWait: (selector, timeout, workspacePath) =>
      ipcRenderer.invoke('browser:wait', selector, timeout, workspacePath),
    browserHover: (selector, workspacePath) =>
      ipcRenderer.invoke('browser:hover', selector, workspacePath),
    browserSelect: (selector, value, workspacePath) =>
      ipcRenderer.invoke('browser:select', selector, value, workspacePath),
    browserGetInfo: (workspacePath) => ipcRenderer.invoke('browser:getInfo', workspacePath),
    browserClose: (workspacePath) => ipcRenderer.invoke('browser:close', workspacePath),

    // Playwright Settings
    pwSearchBrowsers: () => ipcRenderer.invoke('pw:searchBrowsers'),
    pwBrowserDialog: () => ipcRenderer.invoke('pw:browserDialog'),
    pwTestLaunch: (settings) => ipcRenderer.invoke('pw:testLaunch', settings),
    pwCloseBrowser: () => ipcRenderer.invoke('pw:closeBrowser'),
    pwHideBanner: () => ipcRenderer.invoke('pw:hideBanner'),

    // Agent Abort (停止按钮：瞬间中止所有 LLM 请求 + 杀掉所有终端)
    agentAbortAll: () => ipcRenderer.invoke('agent:abortAll'),
    agentAbort: (sessionKey) => ipcRenderer.invoke('agent:abort', { sessionKey }),

    // 头像框系统：列出/读取内置 SVG 头像框
    avatarFramesList: () => ipcRenderer.invoke('avatar-frames:list'),
    avatarFramesGet: (id) => ipcRenderer.invoke('avatar-frames:get', id),

    // Computer Use Protocol (CUP)
    computerScreenshot: (workspacePath, options) =>
      ipcRenderer.invoke('computer:screenshot', workspacePath, options),
    computerPermissions: () => ipcRenderer.invoke('computer:permissions'),
    computerRequestPermission: (permission) =>
      ipcRenderer.invoke('computer:requestPermission', permission),
    computerOpenPermissionSettings: (permission) =>
      ipcRenderer.invoke('computer:openPermissionSettings', permission),
    computerListDisplays: () => ipcRenderer.invoke('computer:listDisplays'),
    computerOcr: (options) => ipcRenderer.invoke('computer:ocr', options),
    computerFindElement: (payload) => ipcRenderer.invoke('computer:findElement', payload),
    computerClickElement: (payload) => ipcRenderer.invoke('computer:clickElement', payload),
    computerMouseMove: (x, y, options) => ipcRenderer.invoke('computer:mouseMove', x, y, options),
    computerClick: (button, x, y, doubleClick, options) =>
      ipcRenderer.invoke('computer:click', button, x, y, doubleClick, options),
    computerDrag: (startX, startY, endX, endY, options) =>
      ipcRenderer.invoke('computer:drag', startX, startY, endX, endY, options),
    computerType: (text) => ipcRenderer.invoke('computer:type', text),
    computerKey: (key) => ipcRenderer.invoke('computer:key', key),
    computerScroll: (x, y, direction, amount, options) =>
      ipcRenderer.invoke('computer:scroll', x, y, direction, amount, options),
    computerCursorPosition: () => ipcRenderer.invoke('computer:cursorPosition'),
    computerWait: (duration) => ipcRenderer.invoke('computer:wait', duration),
    computerGetScreenSize: () => ipcRenderer.invoke('computer:getScreenSize'),
    computerGetUITree: (options) => ipcRenderer.invoke('computer:getUITree', options),

    // LLM
    chatLLM: (messages, options) => ipcRenderer.invoke('llm:chat', messages, options),
    llmDetectFormat: (config) => ipcRenderer.invoke('llm:detectFormat', config),
    visionDescribeImage: ({ dataUrl, prompt }) =>
      ipcRenderer.invoke('vision:describeImage', { dataUrl, prompt }),
    chatLLMStream: (messages, options) => ipcRenderer.invoke('llm:chatStream', messages, options),
    summarizeLLM: (messages, options) => ipcRenderer.invoke('llm:summarize', messages, options),
    llmCountTokens: (payload) => ipcRenderer.invoke('llm:countTokens', payload),
    chatGPTStatus: () => ipcRenderer.invoke('chatgpt:status'),
    claudeStatus: () => ipcRenderer.invoke('claude:status'),
    claudeLogin: (id) => ipcRenderer.invoke('claude:login', id),
    claudeCancel: () => ipcRenderer.invoke('claude:cancel'),
    claudeSwitch: (id) => ipcRenderer.invoke('claude:switch', id),
    claudeLogout: (id) => ipcRenderer.invoke('claude:logout', id),
    claudeModels: () => ipcRenderer.invoke('claude:models'),
    claudeCode: (code) => ipcRenderer.invoke('claude:code', code),
    onClaudeChanged: (callback) => onChannel('claude:changed', callback),
    llmPluginProviders: () => ipcRenderer.invoke('llm:pluginProviders'),
    chatGPTLogin: (id) => ipcRenderer.invoke('chatgpt:login', id),
    chatGPTCancel: () => ipcRenderer.invoke('chatgpt:cancel'),
    chatGPTSwitch: (id) => ipcRenderer.invoke('chatgpt:switch', id),
    chatGPTLogout: (id) => ipcRenderer.invoke('chatgpt:logout', id),
    chatGPTModels: () => ipcRenderer.invoke('chatgpt:models'),
    chatGPTLimits: () => ipcRenderer.invoke('chatgpt:limits'),
    chatGPTImportCodexQuota: () => ipcRenderer.invoke('chatgpt:import-codex-quota'),
    chatGPTLoginQuota: () => ipcRenderer.invoke('chatgpt:login-quota'),
    chatGPTConsumeReset: (request) => ipcRenderer.invoke('chatgpt:consume-reset', request),
    subscriptionUsage: (options) => ipcRenderer.invoke('subscription:usage', options),
    onChatGPTChanged: (callback) => onChannel('chatgpt:changed', callback),
    llmPricing: (model, provider, force) =>
      ipcRenderer.invoke('llm:pricing', model, provider, force),
    zenFetchModels: (mode, options) => ipcRenderer.invoke('zen:fetchModels', mode, options),
    llmProbe: (config) => ipcRenderer.invoke('llm:probe', config),
    llmFetchModels: (provider, apiUrl, apiKey) =>
      ipcRenderer.invoke('llm:fetchModels', provider, apiUrl, apiKey),
    // 查询模型可用的变体（思考强度）档位 + Anthropic 能力内省
    llmCapabilities: (provider, model, apiUrl, apiKey) =>
      ipcRenderer.invoke('llm:capabilities', provider, model, apiUrl, apiKey),
    usageGetRange: (period) => ipcRenderer.invoke('usage:getRange', period),
    onUsageChanged: (cb) => onChannel('usage:changed', cb),
    budgetGetStatus: () => ipcRenderer.invoke('budget:getStatus'),
    budgetCheck: () => ipcRenderer.invoke('budget:check'),
    // ESLint
    eslintIsLintable: (workspacePath) => ipcRenderer.invoke('eslint:isLintable', workspacePath),
    eslintLint: (workspacePath, opts) => ipcRenderer.invoke('eslint:lint', workspacePath, opts),
    eslintLintFile: (filePath) => ipcRenderer.invoke('eslint:lintFile', filePath),
    eslintClearCache: (workspacePath) => ipcRenderer.invoke('eslint:clearCache', workspacePath),
    // ---- FFmpeg 媒体工具集 ----
    ffmpegInvoke: (tool, params, workspacePath, sandboxMode) =>
      ipcRenderer.invoke('ffmpeg:invoke', tool, params, workspacePath, sandboxMode),
    ffmpegAvailable: () => ipcRenderer.invoke('ffmpeg:available'),
    onStreamChunk: (cb) => onChannel('llm:stream-chunk', cb),
    onStreamEnd: (cb) => onChannel('llm:stream-end', cb),
    onLLMRetry: (cb) => onChannel('llm:retry', cb),
    // 监听游戏窗口/子窗口的 LLM usage 推送（累计到当前会话统计）
    onLLMExternalUsage: (cb) => onChannel('llm:external-usage', cb),

    // ---- 语音（STT/TTS/唤醒）----
    voiceGetStatus: () => ipcRenderer.invoke('voice:getStatus'),
    voiceSttStart: (opts) => ipcRenderer.invoke('voice:stt:start', opts || {}),
    voiceSttStop: (sessionId) => ipcRenderer.invoke('voice:stt:stop', sessionId),
    voiceSttCancel: (sessionId) => ipcRenderer.invoke('voice:stt:cancel', sessionId),
    voiceSendAudio: (target, sessionId, samples) =>
      ipcRenderer.send('voice:audio', { target, sessionId, samples }),
    voiceTtsSpeak: (data) => ipcRenderer.invoke('voice:tts:speak', data),
    voiceTtsStop: () => ipcRenderer.invoke('voice:tts:stop'),
    voiceWakeSetEnabled: (enabled) => ipcRenderer.invoke('voice:wake:setEnabled', enabled),
    voiceWakeRestart: () => ipcRenderer.invoke('voice:wake:restart'),
    voiceBarOpen: () => ipcRenderer.invoke('voice:bar:open'),
    onVoiceSttPartial: (cb) => onChannel('voice:stt-partial', cb),
    onVoiceSttFinal: (cb) => onChannel('voice:stt-final', cb),
    onVoiceTtsAudio: (cb) => onChannel('voice:tts-audio', cb),
    onVoiceTtsDone: (cb) => onChannel('voice:tts-done', cb),
    onVoiceTtsError: (cb) => onChannel('voice:tts-error', cb),
    onVoiceWake: (cb) => onChannel('voice:wake', cb),
    onVoiceHotkeyToggle: (cb) => onChannel('voice:hotkey-toggle', cb),
    onVoiceError: (cb) => onChannel('voice:error', cb),
    onVoiceClientState: (cb) => onChannel('voice:client-state', cb),

    // ---- 资源下载（语音模型）----
    voiceModelsStatus: () => ipcRenderer.invoke('resources:voiceModels:status'),
    voiceModelsDownload: (id) => ipcRenderer.invoke('resources:voiceModels:download', id),
    voiceModelsCancel: (id) => ipcRenderer.invoke('resources:voiceModels:cancel', id),
    voiceModelsDelete: (id) => ipcRenderer.invoke('resources:voiceModels:delete', id),
    voiceModelsChooseDir: () => ipcRenderer.invoke('resources:voiceModels:chooseDir'),
    voiceModelsOpenDir: (dir) => ipcRenderer.invoke('resources:voiceModels:openDir', dir),
    voiceModelsSetMirror: (mirror) => ipcRenderer.invoke('resources:voiceModels:setMirror', mirror),
    onVoiceModelsProgress: (cb) => onChannel('resources:voiceModels:progress', cb),

    // ---- 可选运行时组件（中国高速镜像按需下载）----
    componentsStatus: () => ipcRenderer.invoke('resources:components:status'),
    componentsDownload: (id) => ipcRenderer.invoke('resources:components:download', id),
    componentsCancel: (id) => ipcRenderer.invoke('resources:components:cancel', id),
    componentsDelete: (id) => ipcRenderer.invoke('resources:components:delete', id),
    componentsFontFaces: () => ipcRenderer.invoke('resources:components:fontFaces'),
    componentsOpenDir: (id) => ipcRenderer.invoke('resources:components:openDir', id),
    onComponentsProgress: (cb) => onChannel('resources:components:progress', cb),
    imeLoadDict: (lang) => ipcRenderer.invoke('ime:loadDict', lang),

    // ---- 决策模型（System One）----
    decisionCall: (payload) => ipcRenderer.invoke('decision:call', payload),
    decisionNoul: (payload) => ipcRenderer.invoke('decision:noul', payload),
    decisionChoice: (payload) => ipcRenderer.invoke('decision:choice', payload),
    decisionScore: (payload) => ipcRenderer.invoke('decision:score', payload),
    decisionBox: (payload) => ipcRenderer.invoke('decision:box', payload),
    decisionTest: () => ipcRenderer.invoke('decision:test'),
    decisionStatus: () => ipcRenderer.invoke('decision:status'),
    decisionModels: () => ipcRenderer.invoke('decision:models'),

    // ---- 运行位置（本机 / 虚拟机）----
    runtime: {
      getLocation: () => ipcRenderer.invoke('runtime:getLocation'),
      setLocation: (location) => ipcRenderer.invoke('runtime:setLocation', location),
      setWorkspaceMode: (mode) => ipcRenderer.invoke('runtime:setWorkspaceMode', mode),
      relaunch: () => ipcRenderer.invoke('runtime:relaunch'),
      toVmPath: (p) => ipcRenderer.invoke('runtime:toVmPath', p),
      runtimeToVmPath: (p) => ipcRenderer.invoke('runtime:toVmPath', p),
      onChanged: (cb) => onChannel('runtime:changed', cb),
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
      assetsStatus: (variant) => ipcRenderer.invoke('vm:assetsStatus', variant),
      manifest: (opts) => ipcRenderer.invoke('vm:manifest', opts || {}),
      download: (opts) => ipcRenderer.invoke('vm:download', opts || {}),
      cancelDownload: () => ipcRenderer.invoke('vm:downloadCancel'),
      setVariant: (variant) => ipcRenderer.invoke('vm:setVariant', variant),
      qemuPackStatus: () => ipcRenderer.invoke('vm:qemuPackStatus'),
      enableWhpx: () => ipcRenderer.invoke('vm:enableWhpx'),
      forwardPort: (guestPort) => ipcRenderer.invoke('vm:forwardPort', guestPort),
      unforwardPort: (hostPort) => ipcRenderer.invoke('vm:unforwardPort', hostPort),
      listForwards: () => ipcRenderer.invoke('vm:listForwards'),
      openDesktop: () => ipcRenderer.invoke('vm:openDesktop'),
      downloadFile: (payload) => ipcRenderer.invoke('vm:downloadFile', payload || {}),
      mirrors: () => ipcRenderer.invoke('vm:mirrors'),
      graphicsStatus: () => ipcRenderer.invoke('vm:graphicsStatus'),
      graphicsStart: (opts) => ipcRenderer.invoke('vm:graphicsStart', opts || {}),
      graphicsStop: () => ipcRenderer.invoke('vm:graphicsStop'),
      graphicsChromium: (opts) => ipcRenderer.invoke('vm:graphicsChromium', opts || {}),
      sync: (opts) => ipcRenderer.invoke('vm:sync', opts || {}),
      syncStatus: () => ipcRenderer.invoke('vm:syncStatus'),
      chooseWorkspaceRoot: () => ipcRenderer.invoke('vm:chooseWorkspaceRoot'),
      onSyncDone: (cb) => onChannel('vm:sync-done', cb),
      onSyncWarn: (cb) => onChannel('vm:sync-warn', cb),
      chooseAssetsDir: () => ipcRenderer.invoke('vm:chooseAssetsDir'),
      openAssetsDir: () => ipcRenderer.invoke('vm:openAssetsDir'),
      emergencyHostMode: () => ipcRenderer.invoke('vm:emergencyHostMode'),
      onProgress: (cb) => onChannel('vm:progress', cb),
      onState: (cb) => onChannel('vm:state', cb),
      onSerial: (cb) => onChannel('vm:serial', cb),
    },

    // Paths
    getPath: (name) => ipcRenderer.invoke('app:getPath', name),
    getAppVersion: () => ipcRenderer.invoke('app:getVersion'),
    platform: process.platform,

    // Dialog
    confirmSensitive: (msg) => ipcRenderer.invoke('dialog:confirm', msg),
    openFileDialog: (opts) => ipcRenderer.invoke('dialog:openFile', opts),
    pickLocalFiles: (opts) => ipcRenderer.invoke('dialog:pickLocalFiles', opts),
    filePickerPrepare: (save, options) => ipcRenderer.invoke('filePicker:prepare', save, options),
    filePickerBrowse: (directory) => ipcRenderer.invoke('filePicker:browse', directory),
    filePickerDownload: (file) => ipcRenderer.invoke('filePicker:download', file),
    filePickerWrite: (file, content) => ipcRenderer.invoke('filePicker:write', file, content),
    filePickerMkdir: (directory) => ipcRenderer.invoke('filePicker:mkdir', directory),
    filePickerValidate: (file, config, overwrite) =>
      ipcRenderer.invoke('filePicker:validate', file, config, overwrite),
    saveFileDialog: (opts) => ipcRenderer.invoke('dialog:saveFile', opts),

    // Chat History
    historyList: () => ipcRenderer.invoke('history:list'),
    historyGet: (id) => ipcRenderer.invoke('history:get', id),
    historySave: (conv, options) => ipcRenderer.invoke('history:save', conv, options),
    historyDelete: (id) => ipcRenderer.invoke('history:delete', id),
    historyRename: (id, title) => ipcRenderer.invoke('history:rename', id, title),
    historySetTopics: (id, topics) => ipcRenderer.invoke('history:setTopics', id, topics),

    // Babe History (独立持久化，含好感度等会话属性)
    babeHistoryList: () => ipcRenderer.invoke('babeHistory:list'),
    babeHistoryGet: (id) => ipcRenderer.invoke('babeHistory:get', id),
    babeHistorySave: (conv, options) => ipcRenderer.invoke('babeHistory:save', conv, options),
    babeHistoryDelete: (id) => ipcRenderer.invoke('babeHistory:delete', id),
    babeHistoryRename: (id, title) => ipcRenderer.invoke('babeHistory:rename', id, title),

    // Workspace
    workspaceCreate: (options) => ipcRenderer.invoke('workspace:create', options),
    workspaceInspect: (directory) => ipcRenderer.invoke('workspace:inspect', directory),
    workspaceRename: (directory, name, options) =>
      ipcRenderer.invoke('workspace:rename', directory, name, options),
    workspaceRetain: (directory, hasChat) =>
      ipcRenderer.invoke('workspace:retain', directory, hasChat),
    workspaceResolve: (directory, options) =>
      ipcRenderer.invoke('workspace:resolve', directory, options),
    workspaceListLocalDirectories: (directory) =>
      ipcRenderer.invoke('workspace:listLocalDirectories', directory),
    workspaceSync: (directory, hostPath) =>
      ipcRenderer.invoke('workspace:sync', directory, hostPath),
    workspaceGetBase: () => ipcRenderer.invoke('workspace:getBase'),
    workspaceOpenInExplorer: (p) => ipcRenderer.invoke('workspace:openInExplorer', p),
    workspaceGetFileTree: (p) => ipcRenderer.invoke('workspace:getFileTree', p),

    // CIBYP-CAS
    casEval: (expression, options) => ipcRenderer.invoke('cas:eval', expression, options),
    casPlot: (spec) => ipcRenderer.invoke('cas:plot', spec),
    casSlider: (slider) => ipcRenderer.invoke('cas:slider', slider),
    casScene: (action, payload) => ipcRenderer.invoke('cas:scene', action, payload),
    casSave: (workspacePath, fileName) => ipcRenderer.invoke('cas:save', workspacePath, fileName),
    casLoad: (filePath) => ipcRenderer.invoke('cas:load', filePath),
    casExport: (workspacePath, options) => ipcRenderer.invoke('cas:export', workspacePath, options),
    casGuide: (category) => ipcRenderer.invoke('cas:guide', category),
    onCasState: (callback) => onChannel('cas:state', callback),

    // Lean 4
    lean4Request: (action, input) => ipcRenderer.invoke('lean4:request', action, input),
    lean4Status: () => ipcRenderer.invoke('lean4:status'),
    lean4Check: (params) => ipcRenderer.invoke('lean4:check', params),
    lean4Project: (params) => ipcRenderer.invoke('lean4:project', params),
    lean4Install: (params) => ipcRenderer.invoke('lean4:install', params),
    onLean4InstallProgress: (callback) => onChannel('lean4:install-progress', callback),

    // OCR
    ocrRecognize: (imagePath) => ipcRenderer.invoke('ocr:recognize', imagePath),

    // QR Code
    qrScan: (imagePath) => ipcRenderer.invoke('qr:scan', imagePath),
    qrGenerate: (text, workspacePath, filename) =>
      ipcRenderer.invoke('qr:generate', text, workspacePath, filename),

    // Download
    downloadFile: (url, filename, workspacePath) =>
      ipcRenderer.invoke('file:download', url, filename, workspacePath),

    // Aria2 Download Manager（异步下载、状态查询、暂停/恢复/取消）
    aria2: {
      start: () => ipcRenderer.invoke('aria2:start'),
      status: () => ipcRenderer.invoke('aria2:status'),
      addUri: (url, opts) => ipcRenderer.invoke('aria2:add-uri', url, opts),
      tellStatus: (gid) => ipcRenderer.invoke('aria2:tell-status', gid),
      listAll: () => ipcRenderer.invoke('aria2:list-all'),
      pause: (gid, force) => ipcRenderer.invoke('aria2:pause', gid, force),
      unpause: (gid) => ipcRenderer.invoke('aria2:unpause', gid),
      cancel: (gid, force) => ipcRenderer.invoke('aria2:cancel', gid, force),
      removeResult: (gid) => ipcRenderer.invoke('aria2:remove-result', gid),
    },

    // Proxy（代理设置应用 + aria2 同步）
    applyProxy: (proxy) => ipcRenderer.invoke('proxy:apply', proxy),

    // Network Tools
    httpRequest: (opts) => ipcRenderer.invoke('net:httpRequest', opts),
    httpFormPost: (opts) => ipcRenderer.invoke('net:httpFormPost', opts),
    dnsLookup: (hostname, rrtype) => ipcRenderer.invoke('net:dnsLookup', hostname, rrtype),
    ping: (host, count) => ipcRenderer.invoke('net:ping', host, count),
    urlShorten: (url) => ipcRenderer.invoke('net:urlShorten', url),
    urlEncodeDecode: (input, operation) =>
      ipcRenderer.invoke('net:urlEncodeDecode', input, operation),
    checkSSLCert: (hostname, port) => ipcRenderer.invoke('net:checkSSLCert', hostname, port),
    traceroute: (host) => ipcRenderer.invoke('net:traceroute', host),
    portScan: (host, ports, timeout) => ipcRenderer.invoke('net:portScan', host, ports, timeout),

    // Firmware
    firmwareExport: () => ipcRenderer.invoke('firmware:export'),

    // Dialog Events (for in-app modals)
    onShowConfirmDialog: (cb) => onChannel('show-confirm-dialog', cb),
    sendConfirmDialogResponse: (response) => ipcRenderer.send('confirm-dialog-response', response),
    // File picker dialog uses system dialog now

    // Sanguosha Game
    openSanguosha: (aiCount) => ipcRenderer.invoke('sanguosha:open', aiCount),

    // Flying Flower Game
    openFlyingFlower: (aiCount) => ipcRenderer.invoke('flyingflower:open', aiCount),

    // Undercover Game
    openUndercover: (aiCount) => ipcRenderer.invoke('undercover:open', aiCount),

    // Idiom Chain Game
    openIdiom: (aiCount) => ipcRenderer.invoke('idiom:open', aiCount),

    // Guess Character Game
    openGuessCharacter: (aiCount, category) =>
      ipcRenderer.invoke('guesscharacter:open', aiCount, category),

    // CIBYP-CAD - 2D drafting CAD sub-application
    openCipypCad: () => ipcRenderer.invoke('cipypcad:open'),
    cadRunCommand: (cmd) => ipcRenderer.invoke('cipypcad:runCommand', cmd),
    cadRunCommands: (cmds) => ipcRenderer.invoke('cipypcad:runCommands', cmds),
    cadGetState: () => ipcRenderer.invoke('cipypcad:getState'),
    cadGetObjectList: () => ipcRenderer.invoke('cipypcad:getObjectList'),
    cadSaveProject: (path) => ipcRenderer.invoke('cipypcad:saveProject', path),
    cadSaveProjectDialog: () => ipcRenderer.invoke('cipypcad:saveProjectDialog'),
    cadLoadProject: (path) => ipcRenderer.invoke('cipypcad:loadProject', path),
    cadLoadProjectDialog: () => ipcRenderer.invoke('cipypcad:loadProjectDialog'),
    cadExportDxf: (path) => ipcRenderer.invoke('cipypcad:exportDxf', path),
    cadImportDxfDialog: () => ipcRenderer.invoke('cipypcad:importDxfDialog'),
    cadGetHatchPatterns: () => ipcRenderer.invoke('cipypcad:getHatchPatterns'),
    cadExportImage: (path, format) => ipcRenderer.invoke('cipypcad:exportImage', path, format),
    cadClose: () => ipcRenderer.invoke('cipypcad:close'),
    cadAgentClose: () => ipcRenderer.invoke('cipypcad:agentClose'),

    // CIBYP-PCB-EDA - PCB design sub-application (schematic + layout + Gerber)
    openPcbEda: () => ipcRenderer.invoke('pcbeda:open'),
    pcbRunCommand: (cmd) => ipcRenderer.invoke('pcbeda:runCommand', cmd),
    pcbRunCommands: (cmds) => ipcRenderer.invoke('pcbeda:runCommands', cmds),
    pcbGetState: () => ipcRenderer.invoke('pcbeda:getState'),
    pcbSaveProject: (path, multi) => ipcRenderer.invoke('pcbeda:saveProject', path, multi),
    pcbLoadProject: (path) => ipcRenderer.invoke('pcbeda:loadProject', path),
    pcbExportFiles: (dir, files, zipName) =>
      ipcRenderer.invoke('pcbeda:exportFiles', dir, files, zipName),
    pcbWriteFile: (path, content) => ipcRenderer.invoke('pcbeda:writeFile', path, content),
    pcbExportGerber: (dir, baseName, options, zipName) =>
      ipcRenderer.invoke('pcbeda:exportGerber', dir, baseName, options, zipName),
    pcbExportTextFile: (kind, path, baseName) =>
      ipcRenderer.invoke('pcbeda:exportTextFile', kind, path, baseName),
    pcbImportFile: (path) => ipcRenderer.invoke('pcbeda:importFile', path),
    pcbClose: () => ipcRenderer.invoke('pcbeda:close'),
    pcbAgentClose: () => ipcRenderer.invoke('pcbeda:agentClose'),

    // MCP
    mcpListServers: () => ipcRenderer.invoke('mcp:listServers'),
    mcpAddServer: (config) => ipcRenderer.invoke('mcp:addServer', config),
    mcpRemoveServer: (name) => ipcRenderer.invoke('mcp:removeServer', name),
    mcpUpdateServer: (name, updates) => ipcRenderer.invoke('mcp:updateServer', name, updates),
    mcpConnect: (name) => ipcRenderer.invoke('mcp:connect', name),
    mcpDisconnect: (name) => ipcRenderer.invoke('mcp:disconnect', name),
    mcpListTools: (serverName) => ipcRenderer.invoke('mcp:listTools', serverName),
    pwGetProfileSources: () => ipcRenderer.invoke('pw:getProfileSources'),
    pwCopyProfile: (sourceId) => ipcRenderer.invoke('pw:copyProfile', sourceId),
    onMcpChanged: (cb) => onChannel('mcp:servers-changed', cb),
    // ---- DeepSeek 插件 ----
    dsListPlugins: () => ipcRenderer.invoke('plugins:list'),
    dsInstallLocal: (dirPath) => ipcRenderer.invoke('plugins:installLocal', dirPath),
    dsInstallNpm: (name) => ipcRenderer.invoke('plugins:installNpm', name),
    dsInstallGithub: (repo) => ipcRenderer.invoke('plugins:installGithub', repo),
    dsInstallTgz: (filePath) => ipcRenderer.invoke('plugins:installTgz', filePath),
    dsUpdatePlugin: (id, ref) => ipcRenderer.invoke('plugins:update', id, ref),
    dsSetPluginEnabled: (id, enabled) => ipcRenderer.invoke('plugins:setEnabled', id, enabled),
    dsUninstallPlugin: (id) => ipcRenderer.invoke('plugins:uninstall', id),
    dsSetPluginConfig: (id, patch) => ipcRenderer.invoke('plugins:setConfig', id, patch),
    dsListPluginTools: () => ipcRenderer.invoke('ds:listTools'),
    dsPluginToolCall: (pluginId, toolName, args, cwd, sandboxMode, sessionKey, callId) =>
      ipcRenderer.invoke('ds:toolCall', pluginId, toolName, args, {
        cwd,
        sandboxMode,
        sessionKey,
        callId,
      }),
    dsPluginTurnStopping: (sessionKey) => ipcRenderer.invoke('ds:turnStopping', sessionKey),
    dsAgentSync: (entries) => ipcRenderer.invoke('ds:agentsSync', entries),
    dsApprovalRespond: (id, outcome) => ipcRenderer.invoke('ds:approvalRespond', id, outcome),
    automationList: () => ipcRenderer.invoke('automation:list'),
    automationUpdateSettings: (cfg) => ipcRenderer.invoke('automation:updateSettings', cfg),
    automationGenerateTokenValue: () => ipcRenderer.invoke('automation:generateTokenValue'),
    automationSave: (task) => ipcRenderer.invoke('automation:save', task),
    onAutomationChanged: (cb) => onChannel('automation:changed', cb),
    automationDelete: (id) => ipcRenderer.invoke('automation:delete', id),
    automationSetEnabled: (id, enabled) => ipcRenderer.invoke('automation:setEnabled', id, enabled),
    automationRun: (id, params) => ipcRenderer.invoke('automation:run', id, params),
    automationTest: (task, params) => ipcRenderer.invoke('automation:test', task, params),
    automationGetGuide: (topic) => ipcRenderer.invoke('automation:guide', topic),
    openAutomationEditor: (id) => ipcRenderer.invoke('automation-editor:open', id ? { id } : {}),
    detectEnvironment: () => ipcRenderer.invoke('env:detect'),
    onPluginsChanged: (cb) => onChannel('plugins:changed', cb),
    onPluginsInstallProgress: (cb) => onChannel('plugins:installProgress', cb),
    onDsAgentMessage: (cb) => onChannel('ds:pluginAgentMessage', cb),
    onDsAgentCreateRequest: (cb) => {
      return onChannel('ds:agentCreate', (payload) => {
        if (!payload || !payload.requestId) return;
        Promise.resolve()
          .then(() => cb(payload))
          .then(
            (result) => ipcRenderer.send('ds:agentCreateResult', payload.requestId, result || {}),
            (error) =>
              ipcRenderer.send('ds:agentCreateResult', payload.requestId, {
                error: error && error.message ? error.message : String(error),
              }),
          );
      });
    },
    onDsAgentResumeRequest: (cb) => {
      return onChannel('ds:agentResume', (payload) => {
        if (!payload || !payload.requestId) return;
        Promise.resolve()
          .then(() => cb(payload))
          .then(
            (result) => ipcRenderer.send('ds:agentResumeResult', payload.requestId, result || {}),
            (error) =>
              ipcRenderer.send('ds:agentResumeResult', payload.requestId, {
                error: error && error.message ? error.message : String(error),
              }),
          );
      });
    },
    onDsApprovalRequest: (cb) => onChannel('ds:approvalRequest', cb),
    onAutomationDispatch: (cb) => {
      return onChannel('automation:dispatch', (payload) => {
        if (!payload || !payload.requestId) return;
        Promise.resolve()
          .then(() => cb(payload))
          .then(
            (result) => ipcRenderer.send('automation:dispatched', payload.requestId, result || {}),
            (error) =>
              ipcRenderer.send('automation:dispatched', payload.requestId, {
                error: error && error.message ? error.message : String(error),
              }),
          );
      });
    },
    mcpCallTool: (serverName, toolName, args) =>
      ipcRenderer.invoke('mcp:callTool', serverName, toolName, args),
    mcpGetStatus: () => ipcRenderer.invoke('mcp:getStatus'),

    // Serial Port
    serialListPorts: () => ipcRenderer.invoke('serial:listPorts'),
    serialOpenPort: (path, options) => ipcRenderer.invoke('serial:openPort', path, options),
    serialWritePort: (path, data, encoding) =>
      ipcRenderer.invoke('serial:writePort', path, data, encoding),
    serialReadPort: (path, timeout, encoding) =>
      ipcRenderer.invoke('serial:readPort', path, timeout, encoding),
    serialClosePort: (path) => ipcRenderer.invoke('serial:closePort', path),
    serialSetSignals: (path, signals) => ipcRenderer.invoke('serial:setSignals', path, signals),

    // Office
    officeUnpack: (path) => ipcRenderer.invoke('office:unpack', path),
    officeListContents: (dir) => ipcRenderer.invoke('office:listContents', dir),
    officeRepack: (dir, outputPath) => ipcRenderer.invoke('office:repack', dir, outputPath),
    officeGetSlideTexts: (dir, slideFile) =>
      ipcRenderer.invoke('office:getSlideTexts', dir, slideFile),
    officeSetSlideTexts: (dir, slideFile, translations) =>
      ipcRenderer.invoke('office:setSlideTexts', dir, slideFile, translations),
    officeWordExtract: (pathOrDir, options) =>
      ipcRenderer.invoke('office:wordExtract', pathOrDir, options),
    officeWordApplyTexts: (pathOrDir, updates) =>
      ipcRenderer.invoke('office:wordApplyTexts', pathOrDir, updates),
    officeWordGetStyles: (pathOrDir) => ipcRenderer.invoke('office:wordGetStyles', pathOrDir),
    officeWordFillTemplate: (pathOrDir, replacements) =>
      ipcRenderer.invoke('office:wordFillTemplate', pathOrDir, replacements),

    // Office-Word（正规库）
    wordExtractText: (path, format) => ipcRenderer.invoke('word:extractText', path, format),
    wordCreate: (spec, workspacePath) => ipcRenderer.invoke('word:create', spec, workspacePath),
    wordFillTemplate: (templatePath, outputPath, data, workspacePath) =>
      ipcRenderer.invoke('word:fillTemplate', templatePath, outputPath, data, workspacePath),
    wordGetMetadata: (path) => ipcRenderer.invoke('word:getMetadata', path),
    wordListStyles: (path) => ipcRenderer.invoke('word:listStyles', path),

    // PPT Maker
    pptMakerCreate: (spec, workspacePath) => ipcRenderer.invoke('ppt:create', spec, workspacePath),

    // Spreadsheet File I/O
    spreadsheetImportFile: (filePath) => ipcRenderer.invoke('spreadsheet:importFile', filePath),
    spreadsheetExportFile: (filePath, cells, sheetName) =>
      ipcRenderer.invoke('spreadsheet:exportFile', filePath, cells, sheetName),

    // Email
    emailGenerateTOTP: () => ipcRenderer.invoke('email:generateTOTP'),
    emailSaveTOTPSecret: (secret) => ipcRenderer.invoke('email:saveTOTPSecret', secret),
    emailVerifyTOTP: (code) => ipcRenderer.invoke('email:verifyTOTP', code),
    emailConnect: () => ipcRenderer.invoke('email:connect'),
    emailDisconnect: () => ipcRenderer.invoke('email:disconnect'),
    emailSend: (to, subject, html, text) =>
      ipcRenderer.invoke('email:send', to, subject, html, text),
    emailFetchNew: () => ipcRenderer.invoke('email:fetchNew'),
    emailStartPolling: () => ipcRenderer.invoke('email:startPolling'),
    emailStopPolling: () => ipcRenderer.invoke('email:stopPolling'),
    emailRequestApproval: (toolName, args, chatMd) =>
      ipcRenderer.invoke('email:requestApproval', toolName, args, chatMd),
    emailSendConversation: (messages, title) =>
      ipcRenderer.invoke('email:sendConversation', messages, title),
    onEmailReceived: (cb) => onChannel('email:received', cb),

    // FediKitten
    fedikittenGetState: () => ipcRenderer.invoke('fedikitten:getState'),
    fedikittenLogin: (url, username, password) =>
      ipcRenderer.invoke('fedikitten:login', url, username, password),
    fedikittenLogout: () => ipcRenderer.invoke('fedikitten:logout'),
    fedikittenCall: (toolName, args) => ipcRenderer.invoke('fedikitten:call', toolName, args),

    // CIBYP-IM
    cibypImGetState: () => ipcRenderer.invoke('cibypIm:getState'),
    cibypImLogin: (url, username, password, forceTakeover) =>
      ipcRenderer.invoke('cibypIm:login', url, username, password, forceTakeover),
    cibypImLogout: () => ipcRenderer.invoke('cibypIm:logout'),
    cibypImCall: (toolName, args) => ipcRenderer.invoke('cibypIm:call', toolName, args),
    cibypImSaveConfig: (patch) => ipcRenderer.invoke('cibypIm:saveConfig', patch),

    // Web Control
    webControlStart: () => ipcRenderer.invoke('webControl:start'),
    webControlStop: () => ipcRenderer.invoke('webControl:stop'),
    webControlReconfigure: () => ipcRenderer.invoke('webControl:reconfigure'),
    webControlGetStatus: () => ipcRenderer.invoke('webControl:getStatus'),
    webControlHashPassword: (password) => ipcRenderer.invoke('webControl:hashPassword', password),
    webControlGenerateTOTP: () => ipcRenderer.invoke('webControl:generateTOTP'),
    webControlVerifyTOTP: (code) => ipcRenderer.invoke('webControl:verifyTOTP', code),
    webControlPushMessage: (role, content, extra) =>
      ipcRenderer.send('webControl:pushMessage', role, content, extra),
    webControlPushStatus: (status) => ipcRenderer.send('webControl:pushStatus', status),
    webControlPushApproval: (toolName, args) =>
      ipcRenderer.send('webControl:pushApproval', toolName, args),
    webControlClearApproval: () => ipcRenderer.send('webControl:clearApproval'),
    webControlPushToolCall: (toolName, args, status, result) =>
      ipcRenderer.send('webControl:pushToolCall', toolName, args, status, result),
    webControlPushConversationSwitch: (conversationId) =>
      ipcRenderer.send('webControl:pushConversationSwitch', conversationId),
    webControlPushHistoryMessages: (messages) =>
      ipcRenderer.send('webControl:pushHistoryMessages', messages),
    webControlPushTheme: (vars) => ipcRenderer.send('webControl:pushTheme', vars),
    webControlPushTarot: (card) => ipcRenderer.send('webControl:pushTarot', card),
    webControlPushTitle: (title) => ipcRenderer.send('webControl:pushTitle', title),
    webControlSetWorkDir: (dir) => ipcRenderer.send('webControl:setWorkDir', dir),
    webControlSetAvatars: (avatars) => ipcRenderer.send('webControl:setAvatars', avatars),
    webControlPushModeSwitch: (mode) => ipcRenderer.send('webControl:pushModeSwitch', mode),
    webControlPushContextProgress: (data) =>
      ipcRenderer.send('webControl:pushContextProgress', data),
    webControlPushSubscriptionUsage: (data) =>
      ipcRenderer.send('webControl:pushSubscriptionUsage', data),
    webControlPushReoptimizeState: (visible) =>
      ipcRenderer.send('webControl:pushReoptimizeState', visible),
    webControlPushOskState: (state) => ipcRenderer.send('webControl:pushOskState', state),
    onWebControlToggleOsk: (cb) => onChannel('webControl:toggleOsk', cb),
    onWebControlSwitchMode: (cb) => onChannel('webControl:switchMode', cb),
    onWebControlReoptimizeTools: (cb) => onChannel('webControl:reoptimizeTools', cb),
    avatarPickAndEncode: () => ipcRenderer.invoke('avatar:pickAndEncode'),
    avatarEncodeFile: (filePath) => ipcRenderer.invoke('avatar:encodeFile', filePath),
    onWebControlNewChat: (cb) => onChannel('webControl:newChat', cb),
    onWebControlSendMessage: (cb) => onChannel('webControl:sendMessage', cb),
    onWebControlStopAgent: (cb) => onChannel('webControl:stopAgent', cb),
    onWebControlApprovalResponse: (cb) => onChannel('webControl:approvalResponse', cb),
    onWebControlLoadConversation: (cb) => onChannel('webControl:loadConversation', cb),
    onWebControlRunning: (cb) => onChannel('webControl:running', cb),
    // DOM Mirror: renderer listens for mirror-init trigger, sends mirror updates, receives UI events from WebUI
    webControlMirrorInit: (cb) => onChannel('webControl:mirrorInit', cb),
    webControlUiEvent: (data) => ipcRenderer.send('webControl:uiEvent', data),
    webControlMirrorUpdate: (data) => ipcRenderer.send('webControl:mirrorUpdate', data),
    onWebControlUiEvent: (cb) => onChannel('webControl:uiEvent', cb),
    onWebControlFileUploaded: (cb) => onChannel('webControl:fileUploaded', cb),
    onGameFinished: (cb) => onChannel('game:finished', cb),

    // 语音条：把识别文本填入当前模式输入框 / 自动发送
    onVoiceBarFill: (cb) => onChannel('voice:bar:fill', cb),

    // Pending Session: 异常中断时保存正在工作的会话，启动时弹模态框询问是否继续
    onSavePending: (cb) => onChannel('agent:save-pending', cb),
    savePendingSession: (payload) => ipcRenderer.invoke('agent:save-pending-session', payload),
    skipPending: () => ipcRenderer.invoke('agent:skip-pending'),
    getPendingSession: () => ipcRenderer.invoke('agent:get-pending-session'),
    clearPendingSession: () => ipcRenderer.invoke('agent:clear-pending-session'),

    // Notifications: 系统桌面通知（敏感操作/会话完成/问卷/文件呈递等需用户干预时）
    sendNotification: (opts) => ipcRenderer.invoke('notifications:send', opts),
    onNotificationClick: (cb) => onChannel('notifications:click', cb),

    // 更新检查：GitHub Releases 自动更新（设置页「更新」tab）
    updatesCheck: () => ipcRenderer.invoke('updates:check'),
    updatesStart: () => ipcRenderer.invoke('updates:start'),
    updatesStatus: () => ipcRenderer.invoke('updates:status'),
    remoteTorStart: () => ipcRenderer.invoke('remoteTor:start'),
    remoteTorStop: () => ipcRenderer.invoke('remoteTor:stop'),
    remoteTorStatus: () => ipcRenderer.invoke('remoteTor:status'),
    onRemoteTorState: (callback) => onChannel('remoteTor:state', callback),
    privacyTorStart: () => ipcRenderer.invoke('privacyTor:start'),
    privacyTorStop: () => ipcRenderer.invoke('privacyTor:stop'),
    privacyTorStatus: () => ipcRenderer.invoke('privacyTor:status'),
    onPrivacyTorState: (callback) => onChannel('privacyTor:state', callback),
    updatesInstall: () => ipcRenderer.invoke('updates:install'),
    onUpdatesState: (callback) => onChannel('updates:state', callback),
    updatesSave: (cfg) => ipcRenderer.invoke('updates:save', cfg),
    updatesOpenRelease: (url) => ipcRenderer.invoke('updates:openRelease', url),
  };
  return { api, dispose };
}
module.exports = { createApiFacade };

/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * This file is part of Could I Be Your Partner.
 */

// ---- Dynamic MCP Tool Registry ----
const MCP_DYNAMIC_TOOLS = [];   // { name, desc, icon, category, sensitive, serverName, mcpToolName, inputSchema }
const MCP_DYNAMIC_SCHEMAS = {};  // name → OpenAI-format schema

// ---- DeepSeek 插件导入工具注册表（Phase E 填充）----
// { name, desc, icon, category, sensitive, pluginId, pluginName, compatTier, dsToolName, schema }
const DS_PLUGIN_TOOLS = [];
const DS_PLUGIN_SCHEMAS = {};

function registerDsPluginTools(pluginId, pluginName, tools, schemas) {
  // 先移除同插件旧注册，再整体重灌（幂等）
  for (let i = DS_PLUGIN_TOOLS.length - 1; i >= 0; i--) {
    if (DS_PLUGIN_TOOLS[i].pluginId === pluginId) DS_PLUGIN_TOOLS.splice(i, 1);
  }
  for (const key of Object.keys(DS_PLUGIN_SCHEMAS)) {
    if (key.startsWith(pluginId + '::')) delete DS_PLUGIN_SCHEMAS[key];
  }
  for (const t of (tools || [])) {
    const safeName = `ds__${pluginId}__${t.name}`;
    DS_PLUGIN_TOOLS.push({
      name: safeName,
      desc: `[DS:${pluginName}] ${t.description || t.name}`,
      icon: t.icon || 'fa-puzzle-piece',
      category: `DS:${pluginId}`,
      categoryName: pluginName,
      sensitive: false,
      pluginId,
      pluginName,
      compatTier: t.compatTier || 'native',
      dsToolName: t.name,
      dynamic: true
    });
    const schema = schemas && schemas[t.name] ? schemas[t.name] : t.schema;
    if (schema) {
      DS_PLUGIN_SCHEMAS[safeName] = {
        type: 'function',
        function: {
          name: safeName,
          description: `[DS:${pluginName}] ${t.description || t.name}`,
          parameters: schema
        }
      };
    }
  }
}

function clearDsPluginTools() {
  DS_PLUGIN_TOOLS.length = 0;
  Object.keys(DS_PLUGIN_SCHEMAS).forEach(k => delete DS_PLUGIN_SCHEMAS[k]);
}

// ---- 工具分组元数据（组名/描述/图标）----
const CATEGORY_META = {
  '娱乐': { icon: 'fa-star', desc: '塔罗牌等娱乐互动' },
  '效率': { icon: 'fa-bolt', desc: '待办管理、定时休眠等效率工具' },
  '代理': { icon: 'fa-users', desc: '子代理与多任务分解' },
  '创作': { icon: 'fa-image', desc: 'AI 生图等创作能力' },
  '计算': { icon: 'fa-calculator', desc: '数学计算、方程求解、概率分布、进制转换' },
  '网络': { icon: 'fa-globe', desc: '网页搜索与抓取、离屏渲染' },
  '网络工具': { icon: 'fa-wifi', desc: '下载管理、HTTP 请求等网络工具' },
  '知识': { icon: 'fa-database', desc: '知识库检索与维护' },
  '记忆': { icon: 'fa-brain', desc: '跨会话长期记忆' },
  '文件': { icon: 'fa-folder-open', desc: '文件读写、编辑、搜索与编码转换' },
  '代码': { icon: 'fa-code', desc: 'JavaScript/Node/Python/Shell 代码执行' },
  '终端': { icon: 'fa-terminal', desc: '持久交互式终端（pty）' },
  '系统': { icon: 'fa-desktop', desc: '系统信息、网络状态、文件管理器' },
  '技能': { icon: 'fa-wand-magic-sparkles', desc: '技能（Skill）的列出、创建、激活与脚本运行' },
  '数据表格': { icon: 'fa-table-cells-large', desc: '内置电子表格：公式、格式、CSV/ODS/XLSX' },
  'FFmpeg 媒体': { icon: 'fa-clapperboard', desc: '离线音视频处理（转码/剪辑/水印/字幕等）' },
  'CIBYP-CAS': { icon: 'fa-square-root-variable', desc: '自研符号/数值计算机代数与 2D/3D 绘图引擎' },
  'Lean 4': { icon: 'fa-shield-halved', desc: '内置 Lean 4 形式化证明校验（本机/虚拟机高性能常驻沙箱）' },
  '画布': { icon: 'fa-palette', desc: '内置绘图画布' },
  '浏览器': { icon: 'fa-window-restore', desc: '内置浏览器（Playwright）' },
  'Office': { icon: 'fa-file-word', desc: 'Word/PPT 文档生成与底层 Office XML 操作' },
  '自动化': { icon: 'fa-bolt', desc: '自动化触发任务（定时/通知/HTTP 信号 → 新会话发送）' },
  'CIPYP-CAD': { icon: 'fa-drafting-compass', desc: '二维 CAD 制图' },
  'PCB-EDA': { icon: 'fa-microchip', desc: '原理图与 PCB 设计' },
  '串口': { icon: 'fa-plug', desc: '串口设备通信' },
  '电脑控制': { icon: 'fa-computer-mouse', desc: 'Computer Use 桌面控制' },
  '游戏': { icon: 'fa-gamepad', desc: '多人互动游戏' },
  '交互工具': { icon: 'fa-comments', desc: '提问澄清等交互工具' },
  '决策': { icon: 'fa-scale-balanced', desc: '决策模型（System One）：选择/打分/是否判断' },
  'FediKitten': { icon: 'fa-cat', desc: 'FediKitten 联邦宇宙社交（发帖/时间线/私信/关注）' },
  'CIBYP-IM': { icon: 'fa-comments', desc: '端到端加密即时通讯（私聊/群聊/文件/语音）' },
  'MCP': { icon: 'fa-plug-circle-bolt', desc: 'MCP 协议接入的外部工具' }
};

function getCategoryMeta(category) {
  if (category && category.startsWith('MCP:')) {
    return { icon: 'fa-plug-circle-bolt', desc: '来自 MCP 服务器的动态工具' };
  }
  if (category && category.startsWith('DS:')) {
    return { icon: 'fa-puzzle-piece', desc: '来自 DeepSeek 插件的导入工具' };
  }
  return CATEGORY_META[category] || { icon: 'fa-layer-group', desc: category || '其他' };
}

function clearMcpDynamicTools() {
  MCP_DYNAMIC_TOOLS.length = 0;
  Object.keys(MCP_DYNAMIC_SCHEMAS).forEach(k => delete MCP_DYNAMIC_SCHEMAS[k]);
}

/**
 * Register MCP tools fetched from connected servers.
 * Each MCP tool is converted to a first-class tool definition + schema.
 * Name format: mcp__<serverName>__<toolName> (double-underscore to avoid clash)
 */
function registerMcpTools(toolsList) {
  // toolsList: [{ name, description, inputSchema, serverName }]
  clearMcpDynamicTools();
  for (const t of toolsList) {
    const safeName = `mcp__${t.serverName}__${t.name}`;
    MCP_DYNAMIC_TOOLS.push({
      name: safeName,
      desc: `[MCP:${t.serverName}] ${t.description || t.name}`,
      icon: 'fa-plug',
      category: `MCP:${t.serverName}`,
      sensitive: false,
      serverName: t.serverName,
      mcpToolName: t.name,
      dynamic: true
    });
    // Build OpenAI-format schema from MCP inputSchema
    const params = t.inputSchema && typeof t.inputSchema === 'object'
      ? t.inputSchema
      : { type: 'object', properties: {}, required: [] };
    MCP_DYNAMIC_SCHEMAS[safeName] = {
      type: 'function',
      function: {
        name: safeName,
        description: `[MCP:${t.serverName}] ${t.description || t.name}`,
        parameters: params
      }
    };
  }
}

function getAllToolDefinitions(mode) {
  return [...TOOL_DEFINITIONS, ...MCP_DYNAMIC_TOOLS, ...DS_PLUGIN_TOOLS].filter(t => isToolAvailableForMode(t.name, mode));
}

// Tools exclusive to Chat mode (UI-heavy: entertainment, drawing, office, serial, browser, CAD/PCB, social).
// Code mode only exposes file/code/terminal/network/math/Lean/media/system utilities.
const CHAT_ONLY_TOOLS = new Set([
  'getTarot', 'generateImage', 'inviteGame',
  'canvas', 'spreadsheet', 'officeDocument', 'officeRaw',
  'serial', 'browser', 'cad',
  'pcbProject', 'pcbSchematic', 'pcbBoard',
  'fedikitten', 'cibypIm', 'automation'
]);

function isToolAvailableForMode(toolName, mode) {
  if (!mode) return true;
  if (toolName === 'codeIDE') return mode === 'code';
  // Babe 模式优先使用自己的白名单（允许包含 CHAT_ONLY_TOOLS 中的塔罗牌等）
  if (mode === 'babe') {
    return BABE_ALLOWED_TOOLS.has(toolName);
  }
  // Code 模式使用独立白名单（参考 Claude Code 工具集，不与 Chat 共用）
  // MCP 动态工具（mcp__前缀）始终可用，不受白名单限制
  if (mode === 'code') {
    if (toolName.startsWith('mcp__')) return true;
    return CODE_TOOLS.has(toolName);
  }
  if (CHAT_ONLY_TOOLS.has(toolName)) return mode === 'chat';
  return true;
}

/**
 * 返回工具的"首次使用授权"类别。
 * - 'playwright'：内置浏览器（Playwright）工具集
 * - 'computerUse'：电脑控制（Computer Use Protocol）工具
 * - null：无需首次授权
 *
 * 工具在 TOOL_DEFINITIONS 中通过 requiresAuth 字段声明类别。
 * agent.js 在 executeTool 调用前据此判断是否触发授权模态框。
 */
function getToolAuthCategory(toolName) {
  if (!toolName) return null;
  const def = TOOL_DEFINITIONS.find(t => t.name === toolName);
  if (!def) return null;
  const cat = def.requiresAuth;
  if (cat === 'playwright' || cat === 'computerUse') return cat;
  return null;
}

// 未配置生图模型时隐藏 generateImage 工具，避免 LLM 调用后失败
// （本地/自建端点可能不需要 API Key，因此只要求 URL + 模型）
function isImageGenConfigured(settings) {
  const img = settings?.imageGen;
  return !!(img && img.apiUrl && img.model);
}

// 决策工具仅在「设置 → 决策模型」启用且允许 LLM 主动调用时可用
function isDecisionToolConfigured(settings) {
  return settings?.decision?.enabled === true && settings?.decision?.usages?.llmTool !== false;
}

// 配置门控工具：仅在对应 API 配置完成后对 LLM 可见；配置后自动启用（无需手动打开开关）
const CONFIG_GATED_TOOLS = {
  generateImage: isImageGenConfigured,
  decisionModel: isDecisionToolConfigured
};

function isConfigGatedTool(name) {
  return Object.prototype.hasOwnProperty.call(CONFIG_GATED_TOOLS, name);
}

/** 该工具是否满足配置（非门控工具恒为 true） */
function isConfigGatedToolAvailable(name, settings) {
  const check = CONFIG_GATED_TOOLS[name];
  return !check || check(settings) === true;
}

/** 过滤工具元数据列表：剔除未配置的门控工具（工具页展示用） */
function filterToolDefsByConfig(defs, settings) {
  return (Array.isArray(defs) ? defs : []).filter(t => isConfigGatedToolAvailable(t?.name, settings));
}

/** 工具是否启用：门控工具配置后自动启用（忽略手动关闭） */
function isToolEnabledForSettings(name, settings) {
  if (isConfigGatedTool(name)) return isConfigGatedToolAvailable(name, settings);
  const enabled = settings?.tools || {};
  return enabled[name] !== false;
}

// ---- 决策工具参数规范化 ----
// 兼容模型常见的多种 criteria 写法：
//   choice: {"选项":"说明"} | ["选项1","选项2"] | [{"option":"选项1","description":"说明"}] | [{"选项1":"说明"},{"选项2":"说明"}] | JSON 字符串
//           | 省略时从 instructions 的"A还是B/ A或B"推断
//   score:  ["低","中","高"] | [{"name":"低","description":"..."}] | {"0":"低","1":"中"}
//           | scale:"1-5" | 省略时从 instructions 的"1-5分/0到10分"推断 | 最后回退 1-5 标准量表
// @param {object} [extra] { scale?: string, instructions?: string }
function normalizeDecisionCriteria(type, raw, extra = {}) {
  let val = raw;
  if (typeof val === 'string') {
    const s = val.trim();
    if (s.startsWith('{') || s.startsWith('[')) {
      try { val = JSON.parse(s); } catch (_) { /* 保持原字符串 */ }
    }
  }
  const pickName = (o) => {
    const cand = [o.option, o.name, o.value, o.label, o.level, o.choice];
    for (const c of cand) if (c != null && String(c).trim()) return String(c).trim();
    return '';
  };
  const pickDesc = (o) => {
    const cand = [o.description, o.desc, o.explain, o.reason];
    for (const c of cand) if (c != null && String(c).trim()) return String(c).trim();
    return '';
  };
  /** 解析量表：'1-5' / '1~5' / '1到5' / '1至5' → 档位数组 */
  const parseScale = (text) => {
    if (text == null) return null;
    const s = String(text).trim();
    if (!s) return null;
    const m = /(\d+)\s*(?:-|~|—|–|到|至|to)\s*(\d+)/i.exec(s);
    if (!m) return null;
    let lo = parseInt(m[1], 10);
    let hi = parseInt(m[2], 10);
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) return null;
    if (lo > hi) { const t = lo; lo = hi; hi = t; }
    const span = hi - lo;
    if (span < 1 || span > 10) return null; // 跨度过大时不适合逐个数字当档位
    const out = [];
    for (let i = lo; i <= hi; i++) out.push(String(i));
    return out;
  };
  if (type === 'choice') {
    const map = {};
    if (!val) {
      // 兜底：从问题文本推断二选一（"711还是罗森" / "A或B" / "A vs B"）
      const text = String(extra.instructions || '');
      const stripPrefix = (s) => {
        // 去掉"明天中午吃/去/选/买/用/玩/看…"之类的引导语，取宾语
        const m = /^.*?(?:吃|喝|去|选|买|用|玩|看|找|做|要|是)(?=[^\s])/.exec(s);
        return m ? s.slice(m[0].length).trim() : s;
      };
      const parts = text.split(/\s*(?:还是|或者|或|,|，|\/|\bvs\.?\b|\bor\b)\s*/i)
        .map(p => stripPrefix(p.replace(/[?？。！!.：:\s]+$/g, '').trim()))
        .filter(Boolean);
      const tail = parts.length > 1 ? parts[parts.length - 2] : null;
      const last = parts.length > 1 ? parts[parts.length - 1] : null;
      // 只在两侧都短且不像整句时启用（避免把长句误拆成选项）
      const clean = (s) => s && s.length <= 24 && !/[，。？！,.?!]/.test(s);
      if (clean(tail) && clean(last) && tail !== last) {
        map[tail] = tail;
        map[last] = last;
      }
      if (Object.keys(map).length >= 2) return { map, derived: true };
      return { error: 'choice 缺少 criteria：请传候选选项，如 ["711","罗森"] 或 {"711":"便利店","罗森":"便利店"}' };
    }
    if (typeof val === 'object' && !Array.isArray(val)) {
      for (const [k, v] of Object.entries(val)) {
        const key = String(k).trim();
        if (key) map[key] = String(v == null ? '' : v).trim() || key;
      }
    } else if (Array.isArray(val)) {
      for (const item of val) {
        if (item == null) continue;
        if (typeof item === 'string') {
          const k = item.trim();
          if (k) map[k] = k;
          continue;
        }
        if (typeof item !== 'object') continue;
        const name = pickName(item);
        if (name) {
          map[name] = pickDesc(item) || name;
        } else {
          // 单键对象 {选项: 说明}
          for (const [k, v] of Object.entries(item)) {
            const key = String(k).trim();
            if (key) map[key] = String(v == null ? '' : v).trim() || key;
          }
        }
      }
    }
    if (Object.keys(map).length < 2) {
      return { error: 'choice 需要至少 2 个选项（支持 ["711","罗森"]、{"711":"说明"}、[{"option":"711","description":"说明"}] 等格式）' };
    }
    return { map };
  }
  if (type === 'score') {
    const list = [];
    if (typeof val === 'string') {
      const parsed = parseScale(val);
      if (parsed) list.push(...parsed);
      else if (val.trim()) list.push(val.trim());
    } else if (typeof val === 'number') {
      const parsed = parseScale(`1-${val}`);
      if (parsed) list.push(...parsed);
    } else if (Array.isArray(val)) {
      for (const item of val) {
        if (item == null) continue;
        if (typeof item === 'string') { if (item.trim()) list.push(item.trim()); continue; }
        if (typeof item !== 'object') continue;
        const name = pickName(item);
        const desc = pickDesc(item);
        const s = name || desc;
        if (s) list.push(desc && name && desc !== name ? `${name}（${desc}）` : s);
      }
    } else if (val && typeof val === 'object') {
      for (const [k, v] of Object.entries(val)) {
        const key = String(k).trim();
        const desc = String(v == null ? '' : v).trim();
        if (!key && !desc) continue;
        // 索引键对象 {"0":"低","1":"高"}：键只是序号，档位取描述本身
        if (/^\d+$/.test(key) && desc) list.push(desc);
        else list.push(desc && desc !== key ? `${key}（${desc}）` : key);
      }
    }
    if (list.length < 2) {
      // 兜底 1：显式 scale 参数 或 instructions 中的量表（"1-5分"、"0到10分"）
      const fromScale = parseScale(extra.scale) || parseScale(extra.instructions);
      if (fromScale) return { list: fromScale, derived: true };
      // 兜底 2：标准 1-5 量表（问题里提到"分/评分/score"时）
      if (/[分评]|score/i.test(String(extra.instructions || ''))) {
        return { list: ['1', '2', '3', '4', '5'], derived: true };
      }
      return { error: 'score 需要至少 2 个有序档位（支持 ["低","中","高"]、[{"name":"低","description":"..."}]、scale:"1-5" 或 criteria:5）' };
    }
    return { list };
  }
  return { error: `未知决策类型: ${type}` };
}

// 供 agent.js 在 getRuntimeToolSchemas 时调用，过滤掉未配置的门控工具
function filterToolsByConfig(tools, settings) {
  let filtered = tools;
  // .no-tarot 构建版本：过滤掉 getTarot 工具（主进程 tarot:draw 也会拒绝调用作为兜底）
  if (typeof window !== 'undefined' && window.NO_TAROT_BUILD === true) {
    filtered = filtered.filter(t => t.function?.name !== 'getTarot');
  }
  return filtered.filter(t => isConfigGatedToolAvailable(t.function?.name, settings));
}

// readImageFile 工具定义双模式自动切换：
// 视觉模型 → 现有定义（图片注入上下文）
// 非视觉模型 + 外置视觉已配 → 替换为 VLM 描述模式（Agent 可传 prompt 指定关注点）
function adaptReadImageFileSchema(schemas, settings, isVisionModelFn) {
  const key = 'readImageFile';
  if (!schemas[key] || typeof isVisionModelFn !== 'function') return;
  const vision = isVisionModelFn();
  const ev = settings?.llm?.externalVision;
  const hasEV = ev && ev.apiUrl && ev.model;
  if (!vision && hasEV) {
    schemas[key] = {
      type: 'function',
      function: {
        name: 'readImageFile',
        description: '读取图片文件并通过外部视觉模型分析其内容。可传 prompt 指定分析重点（如"读取报错信息"、"描述界面布局"、"识别图表数据"）。返回文字描述。',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: '图片文件路径（工作区相对路径或绝对路径）' },
            prompt: { type: 'string', description: '可选：告诉视觉模型关注什么。如"读取图中所有文字"、"描述界面布局和按钮位置"。默认全面描述。' },
            description: { type: 'string', description: '可选：图片的简要说明' }
          },
          required: ['path']
        }
      }
    };
  } else {
    // 视觉模型或无外置视觉：恢复标准 schema
    schemas[key] = {
      type: 'function',
      function: {
        name: 'readImageFile',
        description: '读取图片文件，以多模态格式注入上下文供直接查看',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: '图片文件路径' },
            description: { type: 'string', description: '可选：图片简要说明' }
          },
          required: ['path']
        }
      }
    };
  }
}

// Code 模式独立工具白名单（参考 Claude Code 工具集，不与 Chat 共用）
// Code 模式聚焦文件编辑、代码搜索、终端执行和上下文管理，排除娱乐/UI-heavy 工具。
// MCP 动态工具由 getAllToolDefinitions 自动追加（不受此白名单限制，按 mode 过滤时 dynamic=true 跳过检查）。
const CODE_TOOLS = new Set([
  // 文件操作
  'readFile', 'createFile', 'editFile', 'multiEditFile', 'presentFile', 'presentInteractive', 'readImageFile',
  'listDirectory', 'localSearch', 'searchInFiles', 'renameWorkspace', 'fileOps',
  // 代码与验证
  'runCode', 'runShellScriptCode', 'eslint', 'codeIDE', 'cibypCas', 'calculator', 'lean4',
  // 终端
  'makeTerminal', 'runTerminalCommand', 'awaitTerminalCommand', 'terminalControl',
  // 网络
  'webSearch', 'webFetch', 'webRender', 'downloadFile', 'networkTool',
  // 知识、记忆与技能
  'knowledgeBase', 'memory', 'skill',
  // 代理、上下文与目标
  'manageContext', 'runSubAgent', 'sendAgentMessage', 'listSubAgents', 'interruptSubAgent',
  'todoList', 'goalSet', 'goalStatus', 'goalComplete',
  // 媒体、系统与杂项
  'ffmpeg', 'systemUtility', 'mcpListTools', 'sleep', 'askQuestions', 'decisionModel'
]);

// Babe 模式允许的工具白名单（仅应用内核心工具，无 MCP、无游戏，不含 Skills）
const BABE_ALLOWED_TOOLS = new Set([
  'presentInteractive',
  'runSubAgent', 'sendAgentMessage', 'listSubAgents', 'interruptSubAgent',
  'memory', 'knowledgeBase',
  'webSearch', 'webFetch', 'renameWorkspace',
  'readFile', 'createFile', 'listDirectory', 'readImageFile',
  'canvas', 'generateImage', 'getTarot',
  'manageContext', 'adjustAppearance', 'decisionModel'
]);

// Tool definitions for the AI Agent（精简合并版：64 个高内聚工具，按 action 分派）
const TOOL_DEFINITIONS = [
  // ---- 文件 ----
  { name: 'readFile', desc: '读取文本文件内容（支持批量 paths）', icon: 'fa-file', category: '文件', sensitive: false },
  { name: 'createFile', desc: '创建新文件（自动处理编码与换行）', icon: 'fa-file-circle-plus', category: '文件', sensitive: false },
  { name: 'editFile', desc: '编辑文件（精确替换或全量覆写）', icon: 'fa-file-pen', category: '文件', sensitive: true },
  { name: 'multiEditFile', desc: '批量编辑同一文件的多处内容', icon: 'fa-file-pen', category: '文件', sensitive: true },
  { name: 'listDirectory', desc: '列出目录内容（支持批量 paths）', icon: 'fa-folder', category: '文件', sensitive: false },
  { name: 'localSearch', desc: '搜索本地文件名与目录（限具体子目录）', icon: 'fa-folder-open', category: '文件', sensitive: false },
  { name: 'searchInFiles', desc: 'grep 风格搜索文件内容', icon: 'fa-magnifying-glass', category: '文件', sensitive: false },
  { name: 'readImageFile', desc: '读取图片文件（多模态注入或外置视觉分析）', icon: 'fa-file-image', category: '文件', sensitive: false },
  { name: 'presentFile', desc: '文件呈递器（以卡片形式呈递工作区文件）', icon: 'fa-file-export', category: '文件', sensitive: false },
  { name: 'presentInteractive', desc: '呈递交互式 HTML/SVG 可视化组件', icon: 'fa-chart-simple', category: '文件', sensitive: false },
  { name: 'renameWorkspace', desc: '直接重命名自动创建的工作区目录', icon: 'fa-folder', category: '文件', sensitive: false },
  { name: 'fileOps', desc: '文件与目录管理（删除/移动/复制/新建删目录/编码检测与转换）', icon: 'fa-folder-tree', category: '文件', sensitive: true },
  // ---- 终端 ----
  { name: 'makeTerminal', desc: '创建交互式 PTY 终端会话', icon: 'fa-terminal', category: '终端', sensitive: false },
  { name: 'runTerminalCommand', desc: '在已有 PTY 终端中启动命令', icon: 'fa-play', category: '终端', sensitive: true },
  { name: 'awaitTerminalCommand', desc: '等待 PTY 终端命令完成并返回增量输出', icon: 'fa-hourglass', category: '终端', sensitive: true },
  { name: 'terminalControl', desc: '管理交互终端（读取输出/发送输入/按键/回答提问/列会话/关闭）', icon: 'fa-keyboard', category: '终端', sensitive: false },
  // ---- 代码与编程 ----
  { name: 'runShellScriptCode', desc: '执行 Shell 命令（支持前台/后台 jobId，无需终端 ID）', icon: 'fa-terminal', category: '代码', sensitive: true },
  { name: 'runCode', desc: '运行 JavaScript 代码（浏览器沙箱或 Node.js 运行时）', icon: 'fa-code', category: '代码', sensitive: true },
  { name: 'eslint', desc: 'ESLint 代码诊断（全工作区或单文件）', icon: 'fa-shield-halved', category: '代码', sensitive: false },
  { name: 'codeIDE', desc: '调用 Code-OSS 扩展与语言服务（LSP）', icon: 'fa-code', category: '编程', sensitive: false },
  // ---- 数学 / CAS / 形式化验证 ----
  { name: 'cibypCas', desc: '自研 CIBYP-CAS 引擎（符号/数值求值、方程求解、微积分、矩阵、2D/3D 绘图、数论、分布与进制转换）', icon: 'fa-square-root-variable', category: 'CIBYP-CAS', sensitive: false },
  { name: 'calculator', desc: '快速本地数学表达式计算', icon: 'fa-calculator', category: '计算', sensitive: false },
  { name: 'lean4', desc: '内置高性能沙箱 Lean 4 形式化证明校验与 Lake 项目构建（本机/虚拟机）', icon: 'fa-shield-halved', category: 'Lean 4', sensitive: false },
  // ---- 网络与下载 ----
  { name: 'webSearch', desc: '网络搜索（Bing / Exa / Parallel / TinyFish / Fusion）', icon: 'fa-magnifying-glass', category: '网络', sensitive: false },
  { name: 'webFetch', desc: '分页抓取网页内容（支持批量 urls 与快照续读）', icon: 'fa-download', category: '网络', sensitive: true },
  { name: 'webRender', desc: '离屏渲染动态网页（提取渲染正文/HTML 或截图 OCR）', icon: 'fa-camera-retro', category: '网络', sensitive: false },
  { name: 'downloadFile', desc: '异步文件下载管理（基于 aria2：下载/查进度/暂停/恢复/取消）', icon: 'fa-download', category: '网络工具', sensitive: true },
  { name: 'networkTool', desc: '网络请求与诊断（HTTP/表单/DNS/Ping/短链/编解码/SSL/路由追踪/端口扫描）', icon: 'fa-wifi', category: '网络工具', sensitive: true },
  // ---- 知识、记忆、技能与自动化 ----
  { name: 'knowledgeBase', desc: '知识库管理（搜索/添加/更新/删除）', icon: 'fa-database', category: '知识', sensitive: false },
  { name: 'memory', desc: '跨会话长期记忆管理（搜索/添加/更新/删除）', icon: 'fa-brain', category: '记忆', sensitive: false },
  { name: 'skill', desc: '技能管理（列出/创建/更新/运行脚本/激活/停用）', icon: 'fa-wand-magic-sparkles', category: '技能', sensitive: false },
  { name: 'automation', desc: '自动化触发任务管理（列出/查指南/创建/开关/运行/测试/删除）', icon: 'fa-bolt', category: '自动化', sensitive: false },
  // ---- 代理、上下文、目标与效率 ----
  { name: 'runSubAgent', desc: '启动独立上下文子代理', icon: 'fa-users', category: '代理', sensitive: false },
  { name: 'sendAgentMessage', desc: '向子代理或父代理发送消息', icon: 'fa-paper-plane', category: '代理', sensitive: false },
  { name: 'listSubAgents', desc: '查看协作子代理列表与状态', icon: 'fa-users', category: '代理', sensitive: false },
  { name: 'interruptSubAgent', desc: '中断指定子代理执行', icon: 'fa-stop', category: '代理', sensitive: false },
  { name: 'manageContext', desc: '管理上下文（清理旧消息/压缩工具结果/LLM 语义摘要）', icon: 'fa-broom', category: '代理', sensitive: false },
  { name: 'goalSet', desc: '设置/更新长期目标（多轮自动推进）', icon: 'fa-bullseye', category: '代理', sensitive: false },
  { name: 'goalStatus', desc: '查看当前长期目标与预算状态', icon: 'fa-circle-info', category: '代理', sensitive: false },
  { name: 'goalComplete', desc: '标记当前长期目标已完成', icon: 'fa-flag-checkered', category: '代理', sensitive: false },
  { name: 'todoList', desc: '管理全局持久化待办（支持批量 operations）', icon: 'fa-list-check', category: '效率', sensitive: false },
  { name: 'sleep', desc: '休眠等待指定毫秒或目标时刻', icon: 'fa-moon', category: '效率', sensitive: false },
  // ---- 系统与外观 ----
  { name: 'systemUtility', desc: '系统工具集（剪贴板/截屏/图片 OCR/二维码/系统与网络信息/打开浏览器或文件管理器）', icon: 'fa-desktop', category: '系统', sensitive: false },
  { name: 'adjustAppearance', desc: '调整应用外观（模式、背景色、强调色、预设配色和自定义 CSS）', icon: 'fa-palette', category: '系统', sensitive: false },
  // ---- 办公、媒体与可视化 ----
  { name: 'canvas', desc: '内置 SVG 画布（初始化/清空/增删改对象/导出 SVG）', icon: 'fa-palette', category: '画布', sensitive: false },
  { name: 'spreadsheet', desc: '内置数据表格（单元格读写/公式/格式/行列增删/排序/CSV·XLSX·ODS 导入导出）', icon: 'fa-table-cells', category: '数据表格', sensitive: false },
  { name: 'officeDocument', desc: 'Word/PPT 文档工具（提取文本/生成 docx/填充模板/元数据样式/生成图文 PPT）', icon: 'fa-file-word', category: 'Office', sensitive: false },
  { name: 'officeRaw', desc: 'Office 底层 XML 操作（解压/浏览/读写 XML/重新打包/幻灯片与 Word 节点改写）', icon: 'fa-file-zipper', category: 'Office', sensitive: true },
  { name: 'ffmpeg', desc: 'FFmpeg 离线音视频处理（信息/转码/压缩/剪辑/裁剪/缩放/旋转/音频/抽帧/GIF/拼接/水印/字幕/自由命令）', icon: 'fa-clapperboard', category: 'FFmpeg 媒体', sensitive: false },
  // ---- 浏览器与电脑控制 ----
  { name: 'browser', desc: '内置 Playwright 浏览器（打开/截图/点击/输入/提取文本/滚动/导航/执行 JS/等待/关闭）', icon: 'fa-globe', category: '浏览器', sensitive: false, requiresAuth: 'playwright' },
  { name: 'computer', desc: '电脑控制（截屏/UI 树/OCR/鼠标/键盘/滚动）', icon: 'fa-desktop', category: '电脑控制', sensitive: false, requiresAuth: 'computerUse' },
  // ---- 工程制图与硬件 ----
  { name: 'cad', desc: 'CIPYP-CAD 2D 制图（打开/单条与批量命令/状态对象/保存加载/DXF 与图片导入导出/填充图案/关闭）', icon: 'fa-compass-drafting', category: 'CIPYP-CAD', sensitive: false },
  { name: 'pcbProject', desc: 'PCB-EDA 工程与规则（开关窗口/新建保存加载/设计规则/层叠/板框/Gerber 与文件导入导出/查库与指引）', icon: 'fa-microchip', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbSchematic', desc: 'PCB-EDA 原理图（放符号/连线/网络标签/电源/自动标注/同步到 PCB/运行 ERC）', icon: 'fa-puzzle-piece', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbBoard', desc: 'PCB-EDA 布局布线与 DRC（元件增移旋翻删/焊盘网络/布线过孔铺铜丝印/自动布线/图层视图/DRC/撤销重做/命令行）', icon: 'fa-route', category: 'PCB-EDA', sensitive: false },
  { name: 'serial', desc: '串口设备通信（列串口/打开/读写/关闭/控制信号 DTR·RTS）', icon: 'fa-plug', category: '串口', sensitive: true },
  // ---- 社交与通讯 ----
  { name: 'fedikitten', desc: 'FediKitten 联邦宇宙社交（发帖/私信/时间线/互动/搜索/关注/媒体上传下载/通知）', icon: 'fa-cat', category: 'FediKitten', sensitive: true },
  { name: 'cibypIm', desc: 'CIBYP-IM 端到端加密通讯（会话/收发消息与文件语音/群管理/搜索/在线状态/资料）', icon: 'fa-comments', category: 'CIBYP-IM', sensitive: true },
  // ---- 创作、决策、交互与扩展 ----
  { name: 'generateImage', desc: '生成图片（配置生图 API 后自动启用）', icon: 'fa-image', category: '创作', sensitive: false },
  { name: 'decisionModel', desc: '调用决策模型（System One）做选择/打分/是否判断', icon: 'fa-scale-balanced', category: '决策', sensitive: false },
  { name: 'askQuestions', desc: '询问用户问题收集偏好与信息', icon: 'fa-clipboard-question', category: '交互工具', sensitive: false },
  { name: 'getTarot', desc: '抽取塔罗牌', icon: 'fa-star', category: '娱乐', sensitive: false },
  { name: 'inviteGame', desc: '邀请用户玩多人互动游戏', icon: 'fa-gamepad', category: '游戏', sensitive: false },
  { name: 'mcpListTools', desc: '列出并刷新 MCP 服务端可用工具', icon: 'fa-list', category: 'MCP', sensitive: false },
];

// Dangerous command keywords for different platforms/shells
const DANGEROUS_COMMANDS = {
  common: ['rm -rf', 'rmdir', 'del /f', 'format', 'mkfs', 'dd if=', 'chmod 777', ':(){:|:&};:', 'fork bomb', '> /dev/sda', 'shutdown', 'reboot', 'halt', 'poweroff', 'kill -9', 'killall', 'pkill'],
  windows: ['Remove-Item -Recurse -Force', 'Format-Volume', 'Clear-Disk', 'Stop-Process -Force', 'Remove-Partition', 'rd /s /q', 'reg delete', 'bcdedit', 'diskpart'],
  linux: ['rm -rf /', 'chmod -R 777 /', 'chown -R', 'mv /* /dev/null', 'wget.*|.*sh', 'curl.*|.*sh', 'crontab -r', 'iptables -F', 'systemctl stop', 'service.*stop'],
  macos: ['rm -rf /', 'diskutil eraseDisk', 'csrutil disable', 'nvram -c', 'bless --unbless']
};

// OpenAI-format tool schemas for LLM
// imOwner: 可选，CIBYP-IM 主人用户名，非空时注入到 cibypim* 工具描述中
function getToolSchemas(enabledTools, mode, imOwner) {
  const schemas = {
    // ---- 文件 ----
    readFile: { type: 'function', function: { name: 'readFile', description: '读取文本文件内容（带行号，自动识别编码与换行）。仅限文本文件，禁止读取二进制文件；查看图片请用 readImageFile。支持 paths 批量并行读取。', parameters: { type: 'object', properties: { paths: { type: 'array', items: { type: 'string' }, description: '批量读取多个文件路径（与 path 二选一，建议≤8）' }, path: { type: 'string', description: '文件路径（工作区相对或绝对路径）' }, encoding: { type: 'string', description: '可选编码（utf-8/gbk/big5/shift_jis）' } }, required: [] } } },
    createFile: { type: 'function', function: { name: 'createFile', description: '创建新文件（自动按文件类型与系统推断编码和换行）。', parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' }, encoding: { type: 'string' }, eol: { type: 'string', enum: ['lf', 'crlf', 'cr'] } }, required: ['path', 'content'] } } },
    editFile: { type: 'function', function: { name: 'editFile', description: '编辑文件：支持精确字符串替换（old_string + new_string，可选 replace_all）或全量覆写（content），默认保持原编码和换行。', parameters: { type: 'object', properties: { path: { type: 'string' }, old_string: { type: 'string' }, new_string: { type: 'string' }, replace_all: { type: 'boolean' }, content: { type: 'string' }, encoding: { type: 'string' }, eol: { type: 'string', enum: ['lf', 'crlf', 'cr'] } }, required: ['path'] } } },
    multiEditFile: { type: 'function', function: { name: 'multiEditFile', description: '对同一文件按顺序应用多处字符串替换，默认保持原编码和换行。', parameters: { type: 'object', properties: { path: { type: 'string' }, edits: { type: 'array', items: { type: 'object', properties: { old_string: { type: 'string' }, new_string: { type: 'string' }, replace_all: { type: 'boolean' } }, required: ['old_string', 'new_string'] } }, encoding: { type: 'string' }, eol: { type: 'string', enum: ['lf', 'crlf', 'cr'] } }, required: ['path', 'edits'] } } },
    listDirectory: { type: 'function', function: { name: 'listDirectory', description: '列出具体目录内容（禁止直接扫磁盘根/用户主目录/系统目录）。支持 paths 批量列出。', parameters: { type: 'object', properties: { paths: { type: 'array', items: { type: 'string' } }, path: { type: 'string' } }, required: [] } } },
    localSearch: { type: 'function', function: { name: 'localSearch', description: '按文件名搜索本地文件/目录（仅限具体子目录，禁止扫盘）。支持 searches 批量搜索。', parameters: { type: 'object', properties: { searches: { type: 'array', items: { type: 'object', properties: { directory: { type: 'string' }, pattern: { type: 'string' }, options: { type: 'object' } }, required: ['directory', 'pattern'] } }, directory: { type: 'string' }, pattern: { type: 'string' }, options: { type: 'object', properties: { ignoreCase: { type: 'boolean' }, maxResults: { type: 'number' }, fileOnly: { type: 'boolean' }, dirOnly: { type: 'boolean' }, regex: { type: 'boolean' }, depth: { type: 'number' } } } }, required: [] } } },
    searchInFiles: { type: 'function', function: { name: 'searchInFiles', description: 'grep 风格搜索文件内容（仅限具体文件或小目录），自动识别编码和换行。', parameters: { type: 'object', properties: { paths: { type: 'array', items: { type: 'string' } }, pattern: { type: 'string' }, isRegex: { type: 'boolean' }, ignoreCase: { type: 'boolean' }, include: { type: 'string' }, exclude: { type: 'string' }, encoding: { type: 'string' }, maxResults: { type: 'number' }, contextLines: { type: 'number' }, multiline: { type: 'boolean' } }, required: ['paths', 'pattern'] } } },
    readImageFile: { type: 'function', function: { name: 'readImageFile', description: '读取图片文件，以多模态格式注入上下文供直接查看', parameters: { type: 'object', properties: { path: { type: 'string', description: '图片文件路径' }, description: { type: 'string', description: '可选：图片简要说明' } }, required: ['path'] } } },
    presentFile: { type: 'function', function: { name: 'presentFile', description: '将工作区内的文件以可下载卡片呈递给用户（path 必须使用工作区相对路径）。', parameters: { type: 'object', properties: { path: { type: 'string' }, title: { type: 'string' }, description: { type: 'string' } }, required: ['path'] } } },
    presentInteractive: { type: 'function', function: { name: 'presentInteractive', description: 'Show a custom interactive HTML/SVG visualization or sortable table widget in the conversation. Mark controls with data-action="choose"; isolated VM script defines globalThis.onEvent = (e) => {...} and calls render(html, optionalCss).', parameters: { type: 'object', additionalProperties: false, required: ['title'], properties: { title: { type: 'string', maxLength: 120 }, html: { type: 'string', maxLength: 16384 }, css: { type: 'string', maxLength: 12288 }, script: { type: 'string', maxLength: 24576 }, height: { type: 'integer', minimum: 120, maximum: 700 }, columns: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'string', maxLength: 60 } }, rows: { type: 'array', minItems: 1, maxItems: 120, items: { type: 'array', minItems: 1, maxItems: 8, items: { type: ['string', 'number', 'null'], maxLength: 180 } } }, chartColumn: { type: 'integer', minimum: 0, maximum: 7 } } } } },
    renameWorkspace: { type: 'function', function: { name: 'renameWorkspace', description: 'Directly rename an automatically created workspace directory (without creating symlinks). User-selected projects are never renamed.', parameters: { type: 'object', properties: { name: { type: 'string', description: 'Short meaningful directory name (max 64 chars)' } }, required: ['name'] } } },
    fileOps: { type: 'function', function: { name: 'fileOps', description: '文件与目录管理：delete(删文件)、move(移动/重命名)、copy(复制)、mkdir(建目录)、rmdir(删目录)、encodingInfo(测编码/换行，支持 paths 批量)、convertEncoding(转编码/换行)。', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['delete', 'move', 'copy', 'mkdir', 'rmdir', 'encodingInfo', 'convertEncoding'] }, path: { type: 'string' }, paths: { type: 'array', items: { type: 'string' } }, source: { type: 'string' }, destination: { type: 'string' }, encoding: { type: 'string' }, eol: { type: 'string', enum: ['lf', 'crlf', 'cr'] } }, required: ['action'] } } },
    // ---- 终端与代码 ----
    makeTerminal: { type: 'function', function: { name: 'makeTerminal', description: '创建交互式 PTY 终端会话并返回 terminalId（用于 TUI/REPL 等交互程序；普通命令请直接用 runShellScriptCode）。', parameters: { type: 'object', properties: {}, required: [] } } },
    runTerminalCommand: { type: 'function', function: { name: 'runTerminalCommand', description: '在已有 PTY 终端中启动命令，返回后可用 awaitTerminalCommand 或 terminalControl 交互。', parameters: { type: 'object', properties: { terminalId: { type: 'integer', minimum: 1 }, command: { type: 'string' }, yieldMs: { type: 'integer', minimum: 0, maximum: 10000 } }, required: ['terminalId', 'command'] } } },
    awaitTerminalCommand: { type: 'function', function: { name: 'awaitTerminalCommand', description: '等待已有 PTY 终端命令完成并返回增量输出和退出码；仅查询时省略 command。', parameters: { type: 'object', properties: { terminalId: { type: 'integer', minimum: 1 }, command: { type: 'string' }, timeoutMs: { type: 'integer', minimum: 0, maximum: 120000 } }, required: ['terminalId'] } } },
    terminalControl: { type: 'function', function: { name: 'terminalControl', description: '交互终端控制：read(读输出 lastLines)、sendInput(发送文本 text)、pressKey(发特殊键 key，如 Enter/Tab/Escape/Up/Down/CtrlC)、answerPrompt(回答交互提问 answer)、list(列会话)、kill(关闭终端)。', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['read', 'sendInput', 'pressKey', 'answerPrompt', 'list', 'kill'] }, terminalId: { type: 'integer', minimum: 1 }, lastLines: { type: 'number' }, text: { type: 'string' }, key: { type: 'string' }, answer: { type: 'string' } }, required: ['action'] } } },
    runShellScriptCode: { type: 'function', function: { name: 'runShellScriptCode', description: '默认用于普通命令行执行，无需终端 ID。foreground 立即等待结果；background 返回 jobId 后可做其他工作；用同一 jobId + action(poll/stop/list) 查询或停止。', parameters: { type: 'object', properties: { script: { type: 'string' }, cwd: { type: 'string' }, mode: { type: 'string', enum: ['foreground', 'background'] }, timeoutMs: { type: 'integer', minimum: 1, maximum: 120000 }, jobId: { type: 'string' }, action: { type: 'string', enum: ['poll', 'stop', 'list'] }, yieldMs: { type: 'integer', minimum: 0, maximum: 10000 } } } } },
    runCode: { type: 'function', function: { name: 'runCode', description: '运行 JavaScript 代码：runtime=sandbox 为无文件系统纯计算沙箱；runtime=node 为完整 Node.js（支持 require/fs/Buffer，需确认）。', parameters: { type: 'object', properties: { runtime: { type: 'string', enum: ['sandbox', 'node'], description: '默认 sandbox' }, code: { type: 'string' } }, required: ['code'] } } },
    eslint: { type: 'function', function: { name: 'eslint', description: 'ESLint 代码诊断：action=workspace 检查全工作区，action=file 检查单个 filePath。', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['workspace', 'file'] }, filePath: { type: 'string' }, fix: { type: 'boolean' } }, required: ['action'] } } },
    codeIDE: { type: 'function', function: { name: 'codeIDE', description: 'Code 模式：调用 Code-OSS 语言服务与扩展命令（diagnostics/hover/definition/references/symbols/completion/codeActions/rename/format/extensions/commands/command），行列从 1 开始。', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['extensions', 'commands', 'command', 'diagnostics', 'hover', 'definition', 'typeDefinition', 'implementation', 'references', 'symbols', 'workspaceSymbols', 'completion', 'codeActions', 'rename', 'format'] }, path: { type: 'string' }, line: { type: 'integer', minimum: 1 }, column: { type: 'integer', minimum: 1 }, query: { type: 'string' }, newName: { type: 'string' }, command: { type: 'string' }, arguments: { type: 'array', items: {} }, limit: { type: 'integer', minimum: 1, maximum: 100 } }, required: ['action'] } } },
    // ---- CIBYP-CAS / 计算 / Lean 4 ----
    cibypCas: { type: 'function', function: { name: 'cibypCas', description: '自研 CIBYP-CAS 符号与数值数学引擎。action：eval(化简/展开/因式分解/数论/统计/变量定义，可用 operation=expand/factor/simplify/together/n)、solve(方程/多项式/线性方程组/nsolve)、calculus(diff/integrate/nintegrate/limit/series/grad/jacobian/hessian/odesolve)、matrix(det/inv/rref/rank/transpose/trace/lu/qr/eigenvalues/dot/cross/norm/multiply)、plot(2D 曲线/参数/极坐标/隐函数/积分/几何/3D 曲面、隐式曲面与空间曲线。支持 objects 或用 expr 传入用分号分隔的 GeoGebra 语句，例 f(x)=x²-4;Root(f);Extremum(f)，3D 用 view=3d 搭配 Curve、Surface、Sphere、Plane、Cylinder 或方程)、scene(get/slider/delete/clear/save/load/guide)、export(png/svg/latex)、baseConvert(2~36 进制转换)、inequality(不等式)、distribution(概率分布)、combinatorics(排列组合)。', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['eval', 'solve', 'calculus', 'matrix', 'plot', 'scene', 'export', 'baseConvert', 'inequality', 'distribution', 'combinatorics'] }, expression: { type: 'string' }, equation: { type: 'string' }, operation: { type: 'string' }, variable: { type: 'string' }, order: { type: 'number' }, lower: { type: 'string' }, upper: { type: 'string' }, numeric: { type: 'boolean' }, range: { type: 'array', items: { type: 'number' } }, matrix: { type: 'string' }, matrixB: { type: 'string' }, objects: { type: 'array', items: { type: 'object' } }, kind: { type: 'string' }, expr: { type: 'string' }, exprX: { type: 'string' }, exprY: { type: 'string' }, exprZ: { type: 'string' }, label: { type: 'string' }, color: { type: 'string' }, a: { type: 'number' }, b: { type: 'number' }, x0: { type: 'number' }, y0: { type: 'number' }, yVar: { type: 'string' }, steps: { type: 'number' }, points: { type: 'array', items: {} }, center: { type: 'array', items: { type: 'number' } }, radius: { type: 'number' }, tMin: { type: 'number' }, tMax: { type: 'number' }, sliders: { type: 'array', items: { type: 'object' } }, viewport2d: { type: 'object' }, viewport3d: { type: 'object' }, sceneAction: { type: 'string', enum: ['get', 'slider', 'delete', 'clear', 'save', 'load', 'guide'] }, id: { type: 'string' }, slider: { type: 'object' }, fileName: { type: 'string' }, filePath: { type: 'string' }, format: { type: 'string', enum: ['png', 'svg', 'latex'] }, view: { type: 'string', enum: ['2d', '3d'] }, openPanel: { type: 'boolean' }, value: { type: 'string' }, fromBase: { type: 'number' }, toBase: { type: 'number' }, precision: { type: 'number' }, coefficients: { type: 'array', items: { type: 'number' } }, relation: { type: 'string', enum: ['<', '<=', '>', '>='] }, distribution: { type: 'string', enum: ['normal', 'binomial', 'poisson', 'uniform'] }, params: { type: 'object' }, x: { type: 'number' }, n: { type: 'number' }, r: { type: 'number' }, repetition: { type: 'boolean' } }, required: ['action'] } } },
    calculator: { type: 'function', function: { name: 'calculator', description: '快速本地精确计算算术表达式（支持中英文/全角符号、百分号、mod）。复杂符号/微积分/方程/绘图请用 cibypCas。', parameters: { type: 'object', properties: { expression: { type: 'string' } }, required: ['expression'] } } },
    lean4: { type: 'function', function: { name: 'lean4', description: '内置高性能常驻沙箱 Lean 4 形式化验证引擎（自动本机/虚拟机执行，默认禁止 unsafe/extern/IO 逃逸）。action：check(类型检查 code 或 filePath，返回 verified/hasSorry/diagnostics)、project(执行 lake build)、status(查询工具链与常驻 Worker 状态)。', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['check', 'project', 'status'] }, code: { type: 'string' }, filePath: { type: 'string' }, projectDir: { type: 'string' }, target: { type: 'string' }, maxHeartbeats: { type: 'number' }, timeoutMs: { type: 'number' }, allowSorry: { type: 'boolean' }, location: { type: 'string', enum: ['host', 'vm'] } }, required: ['action'] } } },
    // ---- 网络与下载 ----
    webSearch: {"type": "function", "function": {"name": "webSearch", "description": "Search the web using Bing, Exa, Parallel, TinyFish or Fusion. Returns compact relevant results with citations and resumable refs. Use webFetch to verify URLs.", "parameters": {"type": "object", "properties": {"ref": {"type": "string"}, "offset": {"type": "integer"}, "maxChars": {"type": "integer"}, "query": {"type": "string"}, "engine": {"type": "string", "enum": ["bing", "exa", "parallel", "tinyfish", "fusion"]}, "numResults": {"type": "integer"}, "resultOffset": {"type": "integer"}, "snippetChars": {"type": "integer"}, "includeContent": {"type": "boolean"}, "providerMaxChars": {"type": "integer"}, "type": {"type": "string", "enum": ["auto", "fast", "deep"]}}}}},
    webFetch: {"type": "function", "function": {"name": "webFetch", "description": "Read web content in compact resumable pages (supports batch urls and ref/nextOffset continuation). Prefer markdown/text; use html only when raw markup is needed.", "parameters": {"type": "object", "properties": {"ref": {"type": "string"}, "offset": {"type": "integer"}, "maxChars": {"type": "integer"}, "url": {"type": "string"}, "urls": {"type": "array", "items": {"type": "string"}}, "format": {"type": "string", "enum": ["markdown", "text", "html"]}, "refresh": {"type": "boolean"}, "timeoutMs": {"type": "integer"}, "maxBytes": {"type": "integer"}}}}},
    webRender: { type: 'function', function: { name: 'webRender', description: '离屏渲染动态网页：mode=content 提取渲染后文本/HTML 与可选截图；mode=ocr 截屏并 OCR 提取文字。', parameters: { type: 'object', properties: { mode: { type: 'string', enum: ['content', 'ocr'], description: '默认 content' }, url: { type: 'string' }, waitMs: { type: 'number' }, width: { type: 'number' }, height: { type: 'number' }, captureScreenshot: { type: 'boolean' }, includeHtml: { type: 'boolean' } }, required: ['url'] } } },
    downloadFile: { type: 'function', function: { name: 'downloadFile', description: '异步文件下载管理（基于 aria2）：action 省略或为 download 时启动下载并返回 gid；status/pause/resume/cancel 按 gid 管理任务。', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['download', 'status', 'pause', 'resume', 'cancel'] }, url: { type: 'string' }, filename: { type: 'string' }, subdir: { type: 'string' }, gid: { type: 'string' } }, required: [] } } },
    networkTool: { type: 'function', function: { name: 'networkTool', description: '网络请求与诊断：httpRequest(支持 requests 批量)、httpFormPost、dnsLookup(支持 hostnames 批量)、ping、urlShorten(展开短链)、urlEncodeDecode(URL/Base64 编解码)、checkSSLCert、traceroute、portScan(限单 IP)。', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['httpRequest', 'httpFormPost', 'dnsLookup', 'ping', 'urlShorten', 'urlEncodeDecode', 'checkSSLCert', 'traceroute', 'portScan'] }, url: { type: 'string' }, method: { type: 'string' }, headers: { type: 'object' }, body: { type: 'string' }, timeout: { type: 'number' }, requests: { type: 'array', items: { type: 'object' } }, fields: { type: 'object' }, files: { type: 'object' }, hostname: { type: 'string' }, hostnames: { type: 'array', items: { type: 'string' } }, host: { type: 'string' }, recordType: { type: 'string' }, count: { type: 'number' }, mode: { type: 'string' }, input: { type: 'string' }, port: { type: 'number' }, ports: { type: 'string' }, maxHops: { type: 'number' } }, required: ['action'] } } },
    // ---- 知识 / 记忆 / 技能 / 自动化 ----
    knowledgeBase: { type: 'function', function: { name: 'knowledgeBase', description: '知识库管理：search(按 query 搜索)、add(单条 title+content 或 items 批量)、update(按 id 更新)、delete(按 id 删除)。', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['search', 'add', 'update', 'delete'] }, query: { type: 'string' }, id: { type: 'string' }, title: { type: 'string' }, content: { type: 'string' }, items: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, content: { type: 'string' } }, required: ['title', 'content'] } } }, required: ['action'] } } },
    memory: { type: 'function', function: { name: 'memory', description: '跨会话长期记忆管理：search(按 query 搜索)、add(单条 content+tags 或 items 批量)、update(按 id 更新)、delete(按 id 删除)。', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['search', 'add', 'update', 'delete'] }, query: { type: 'string' }, id: { type: 'string' }, content: { type: 'string' }, tags: { type: 'array', items: { type: 'string' } }, items: { type: 'array', items: { type: 'object', properties: { content: { type: 'string' }, tags: { type: 'array', items: { type: 'string' } } }, required: ['content'] } } }, required: ['action'] } } },
    skill: { type: 'function', function: { name: 'skill', description: '技能管理：list(列出)、create(创建)、update(更新)、runScript(运行技能脚本)、activate(激活注入指令)、deactivate(停用)。', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['list', 'create', 'update', 'runScript', 'activate', 'deactivate'] }, id: { type: 'string' }, name: { type: 'string' }, description: { type: 'string' }, prompt: { type: 'string' }, license: { type: 'string' }, compatibility: { type: 'string' }, allowedTools: { type: 'array', items: { type: 'string' } }, metadata: { type: 'object' }, scripts: { type: 'object' }, scriptName: { type: 'string' }, args: { type: 'array', items: { type: 'string' } } }, required: ['action'] } } },
    automation: { type: 'function', function: { name: 'automation', description: '自动化触发任务管理：list(列出)、getGuide(先获取 DSL/触发器完整语法，topic=all|trigger|dsl|examples)、create(创建/更新)、toggle(启停)、run(立即触发)、test(测试渲染 DSL 不分发)、delete(删除)。', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['list', 'getGuide', 'create', 'toggle', 'run', 'test', 'delete'] }, id: { type: 'string' }, topic: { type: 'string', enum: ['all', 'trigger', 'dsl', 'examples'] }, name: { type: 'string' }, enabled: { type: 'boolean' }, trigger: { type: 'object' }, dsl: { type: 'string' }, params: { type: 'object' } }, required: ['action'] } } },
    // ---- 代理 / 上下文 / 目标 / 效率 ----
    runSubAgent: { type: 'function', function: { name: 'runSubAgent', description: 'Start a continuable child Agent in the shared backend with isolated context and a delegated tool whitelist. wait=true (default) returns its report; wait=false returns child ID immediately. Use sendAgentMessage to steer or continue it.', parameters: { type: 'object', properties: { task: { type: 'string' }, context: { type: 'string' }, tools: { type: 'array', items: { type: 'string' } }, wait: { type: 'boolean', default: true }, maxIterations: { type: 'integer', minimum: 0 } }, required: ['task'] } } },
    sendAgentMessage: { type: 'function', function: { name: 'sendAgentMessage', description: 'Send a message to a direct child or direct parent Agent. Steers a running recipient or wakes an idle one. Use listSubAgents for IDs.', parameters: { type: 'object', properties: { targetId: { type: 'string' }, message: { type: 'string' } }, required: ['targetId', 'message'] } } },
    listSubAgents: { type: 'function', function: { name: 'listSubAgents', description: 'List durable child Agents and their status, plus own ID and direct parent ID.', parameters: { type: 'object', properties: {} } } },
    interruptSubAgent: { type: 'function', function: { name: 'interruptSubAgent', description: 'Interrupt a direct child Agent without deleting its history.', parameters: { type: 'object', properties: { targetId: { type: 'string' } }, required: ['targetId'] } } },
    manageContext: { type: 'function', function: { name: 'manageContext', description: '管理上下文：clear_old/clear_tool_results/micro_compact/keep_essential（同步清理）或 summarize（LLM 语义摘要）。', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['summarize', 'clear_old', 'clear_tool_results', 'micro_compact', 'keep_essential'] }, keepLast: { type: 'number' } }, required: ['action'] } } },
    goalSet: { type: 'function', function: { name: 'goalSet', description: '设置或更新长期目标（多轮自动推进直到完成或达上限）。', parameters: { type: 'object', properties: { objective: { type: 'string' }, tokenBudget: { type: 'number' } }, required: ['objective'] } } },
    goalStatus: { type: 'function', function: { name: 'goalStatus', description: '查询当前目标和预算；仅当同一外部阻碍实际发生时传 blockedReason。', parameters: { type: 'object', properties: { blockedReason: { type: 'string' } }, required: [] } } },
    goalComplete: { type: 'function', function: { name: 'goalComplete', description: '在所有验收标准满足后标记当前目标为已完成。', parameters: { type: 'object', properties: { summary: { type: 'string' } }, required: ['summary'] } } },
    todoList: { type: 'function', function: { name: 'todoList', description: '管理全局持久化待办，支持批量 operations 一次添加/编辑/删除/勾选多项。复杂多步骤任务应先拆分写入待办。', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['add', 'update', 'remove', 'toggle', 'list', 'batch'] }, text: { type: 'string' }, id: { type: 'number' }, operations: { type: 'array', items: { type: 'object', properties: { action: { type: 'string', enum: ['add', 'update', 'remove', 'toggle'] }, text: { type: 'string' }, id: { type: 'number' } }, required: ['action'] } } }, required: [] } } },
    sleep: { type: 'function', function: { name: 'sleep', description: '休眠等待指定毫秒(ms: 1-60000)或目标时刻(until: 时间戳/ISO/HH:mm)。', parameters: { type: 'object', properties: { ms: { type: 'number' }, until: { type: 'string' } }, anyOf: [ { required: ['ms'] }, { required: ['until'] } ] } } },
    // ---- 系统与外观 ----
    systemUtility: { type: 'function', function: { name: 'systemUtility', description: '系统工具集：readClipboard、writeClipboard(text)、screenshot(截屏)、ocr(imagePath 或 imagePaths 批量 OCR)、scanQR(imagePath)、generateQR(text, filename)、systemInfo、networkStatus、openBrowser(url)、openExplorer(path)。', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['readClipboard', 'writeClipboard', 'screenshot', 'ocr', 'scanQR', 'generateQR', 'systemInfo', 'networkStatus', 'openBrowser', 'openExplorer'] }, text: { type: 'string' }, imagePath: { type: 'string' }, imagePaths: { type: 'array', items: { type: 'string' } }, filename: { type: 'string' }, size: { type: 'number' }, url: { type: 'string' }, path: { type: 'string' } }, required: ['action'] } } },
    adjustAppearance: { type: 'function', function: { name: 'adjustAppearance', description: '调整模式、背景色与强调色（#RRGGBB）或预设配色。设置 CSS 前必须单独调用本工具 action=describe 读取当前 CSS 定义，然后用 apply。', parameters: { type: 'object', properties: { action: {type:'string',enum:['describe','apply']}, backgroundColor:{type:'string'}, customCss:{type:'string',description:'完整 CSS，空字符串清空'}, customCssEnabled:{type:'boolean'}, mode: { type: 'string', enum: ['light', 'dark', 'system'] }, accentColor: { type: 'string' }, schemeName: { type: 'string' } }, required: [] } } },
    // ---- 画布 / 表格 / Office / FFmpeg ----
    canvas: { type: 'function', function: { name: 'canvas', description: '内置 SVG 画布：init(打开/清空)、clear、add(type=rect/circle/ellipse/line/polyline/polygon/path/text + attrs)、update(id + attrs)、delete(id)、exportSVG(filename)。', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['init', 'clear', 'add', 'update', 'delete', 'exportSVG'] }, type: { type: 'string' }, id: { type: 'string' }, attrs: { type: 'object' }, text: { type: 'string' }, filename: { type: 'string' } }, required: ['action'] } } },
    spreadsheet: { type: 'function', function: { name: 'spreadsheet', description: '内置数据表格（支持 60+ 公式与 XLSX/ODS/CSV）：init、setCells(entries)、getCells(range)、setCellFormat(addr,format)、setRangeFormat(range,format)、clearCells(range?)、insertRows/deleteRows(rowNum,count)、insertCols/deleteCols(colLetter,count)、sortRange(range,colLetter,ascending)、getData、exportCSV、importCSV(csv,startAddr)、importFile/exportFile(filePath)。', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['init', 'setCells', 'getCells', 'setCellFormat', 'setRangeFormat', 'clearCells', 'insertRows', 'deleteRows', 'insertCols', 'deleteCols', 'sortRange', 'getData', 'exportCSV', 'importCSV', 'importFile', 'exportFile'] }, title: { type: 'string' }, entries: { type: 'array', items: { type: 'object' } }, addr: { type: 'string' }, range: { type: 'string' }, format: { type: 'object' }, rowNum: { type: 'number' }, colLetter: { type: 'string' }, count: { type: 'number' }, ascending: { type: 'boolean' }, csv: { type: 'string' }, startAddr: { type: 'string' }, filePath: { type: 'string' } }, required: ['action'] } } },
    officeDocument: { type: 'function', function: { name: 'officeDocument', description: 'Word 与 PPT 正规文档工具：wordExtract(mammoth 提取文本)、wordCreate(docx JSON 生成)、wordFillTemplate(docxtemplater 填充模板)、wordMetadata、wordStyles、pptCreate(pptxgenjs 生成带图表/表格/媒体 PPT)。', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['wordExtract', 'wordCreate', 'wordFillTemplate', 'wordMetadata', 'wordStyles', 'pptCreate'] }, path: { type: 'string' }, format: { type: 'string' }, spec: { type: 'object' }, templatePath: { type: 'string' }, outputPath: { type: 'string' }, data: { type: 'object' } }, required: ['action'] } } },
    officeRaw: { type: 'function', function: { name: 'officeRaw', description: 'Office 底层 XML/容器硬解工具（仅特殊底层改写/提取对象使用）：unpack、list、readFile、writeFile、repack、getSlideTexts、setSlideTexts、wordApplyTexts。', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['unpack', 'list', 'readFile', 'writeFile', 'repack', 'getSlideTexts', 'setSlideTexts', 'wordApplyTexts'] }, path: { type: 'string' }, dir: { type: 'string' }, outputDir: { type: 'string' }, outputPath: { type: 'string' }, innerPath: { type: 'string' }, content: { type: 'string' }, updates: { type: 'array', items: { type: 'object' } }, slides: { type: 'array', items: { type: 'object' } } }, required: ['action'] } } },
    ffmpeg: { type: 'function', function: { name: 'ffmpeg', description: 'FFmpeg 离线音视频处理：info/transcode/compress/trim/crop/resize/rotate/extractAudio/removeAudio/extractFrame/extractFrames/toGif/concat/mux/volume/speed/watermark/addSubtitle/slideshow/audioMerge/runCommand(args 数组)。', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['info', 'transcode', 'compress', 'trim', 'crop', 'resize', 'rotate', 'extractAudio', 'removeAudio', 'extractFrame', 'extractFrames', 'toGif', 'concat', 'mux', 'volume', 'speed', 'watermark', 'addSubtitle', 'slideshow', 'audioMerge', 'runCommand'] }, input: { type: 'string' }, inputs: { type: 'array', items: { type: 'string' } }, images: { type: 'array', items: { type: 'string' } }, output: { type: 'string' }, video: { type: 'string' }, audio: { type: 'string' }, subtitle: { type: 'string' }, watermarkImage: { type: 'string' }, text: { type: 'string' }, start: { type: 'string' }, end: { type: 'string' }, duration: { type: 'string' }, timestamp: { type: 'string' }, format: { type: 'string' }, codec: { type: 'string' }, crf: { type: 'number' }, width: { type: 'number' }, height: { type: 'number' }, x: { type: 'number' }, y: { type: 'number' }, fps: { type: 'number' }, angle: { type: 'number' }, flip: { type: 'string' }, volume: { type: 'string' }, speed: { type: 'number' }, position: { type: 'string' }, durationPerImage: { type: 'number' }, loopAudio: { type: 'boolean' }, args: { type: 'array', items: { type: 'string' } }, timeoutSec: { type: 'number' }, options: { type: 'object' } }, required: ['action'] } } },
    // ---- 浏览器 / 电脑控制 ----
    browser: { type: 'function', function: { name: 'browser', description: '内置 Playwright 浏览器（右侧实时可见，用户可干预）：navigate(url,waitUntil)、screenshot(fullPage)、click(selector)、type(selector,text,submit,clear)、getContent(selector?)、scroll(direction,amount)、back、forward、refresh、evaluate(script)、wait(selector?,timeout)、hover(selector)、select(selector,value)、getInfo、close。', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['navigate', 'screenshot', 'click', 'type', 'getContent', 'scroll', 'back', 'forward', 'refresh', 'evaluate', 'wait', 'hover', 'select', 'getInfo', 'close'] }, url: { type: 'string' }, waitUntil: { type: 'string', enum: ['load', 'domcontentloaded', 'networkidle'] }, fullPage: { type: 'boolean' }, selector: { type: 'string' }, text: { type: 'string' }, submit: { type: 'boolean' }, clear: { type: 'boolean' }, direction: { type: 'string', enum: ['up', 'down'] }, amount: { type: 'number' }, script: { type: 'string' }, timeout: { type: 'number' }, value: { type: 'string' } }, required: ['action'] } } },
    computer: { type: 'function', function: { name: 'computer', description: '控制当前执行位置的桌面。先 permissions 检测权限；截图后使用截图局部像素，所有鼠标动作自动换算 Retina 与多显示器坐标。get_ui_tree/find_element/ocr 可获取元素；click_element 支持点击与视觉变化校验。macOS 快捷键用 cmd。VM 模式仅操作 VM。', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['permissions','screenshot', 'list_displays', 'get_ui_tree', 'ocr', 'find_element', 'click_element', 'mouse_move', 'left_click', 'right_click', 'double_click', 'middle_click', 'left_click_drag', 'type', 'key', 'scroll', 'wait', 'cursor_position', 'get_screen_size'] }, coordinate: { type: 'array', items: { type: 'number' } }, start_coordinate: { type: 'array', items: { type: 'number' } }, text: { type: 'string' }, key: { type: 'string' }, scroll_direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] }, scroll_amount: { type: 'number' }, duration: { type: 'number' }, display_id: { type: 'string' }, element_id: { type: 'string' }, role: { type: 'string' }, nth: { type: 'number' }, source: { type: 'string', enum: ['uia', 'ocr'] }, refresh: { type: 'boolean' }, include_ocr: { type: 'boolean' }, ocr_only: { type: 'boolean' }, engine: { type: 'string', enum: ['auto', 'paddleocr', 'tesseract'] }, annotate: { type: 'boolean' }, button: { type: 'string', enum: ['left', 'right', 'middle'] }, double_click: { type: 'boolean' }, verify: { type: 'boolean' }, verify_wait_ms: { type: 'number' }, coord_space: { type: 'string', enum: ['screenshot', 'physical'] } }, required: ['action'] } } },
    // ---- CAD / PCB-EDA / 串口 ----
    cad: { type: 'function', function: { name: 'cad', description: 'CIPYP-CAD 2D 制图：init(打开窗口)、close、runCommand(command)、runCommands(commands)、getState、listObjects、save(filePath)、load(filePath)、exportDxf(filePath)、exportImage(filePath,format)、importDxf(filePath)、hatchPatterns。', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['init', 'close', 'runCommand', 'runCommands', 'getState', 'listObjects', 'save', 'load', 'exportDxf', 'exportImage', 'importDxf', 'hatchPatterns'] }, command: { type: 'string' }, commands: { type: 'array', items: { type: 'string' } }, filePath: { type: 'string' }, format: { type: 'string', enum: ['png', 'svg'] } }, required: ['action'] } } },
    pcbProject: { type: 'function', function: { name: 'pcbProject', description: 'CIBYP-PCB-EDA 工程、规则与导入导出：init(打开窗口)、close、newProject(name,width,height,layers)、setDesignRules(rules)、setStackup(stackup)、setOutline(points)、save(filePath,multiFile)、load(filePath)、import(filePath,format)、export(filePath,format)、exportGerber(outputDir,zip)、getBoardInfo、listLibrary(type)、getDesignFlowGuide。', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['init', 'close', 'newProject', 'setDesignRules', 'setStackup', 'setOutline', 'save', 'load', 'import', 'export', 'exportGerber', 'getBoardInfo', 'listLibrary', 'getDesignFlowGuide'] }, name: { type: 'string' }, width: { type: 'number' }, height: { type: 'number' }, layers: { type: 'number' }, rules: { type: 'object' }, stackup: { type: 'object' }, points: { type: 'array', items: {} }, filePath: { type: 'string' }, outputDir: { type: 'string' }, format: { type: 'string' }, multiFile: { type: 'boolean' }, zip: { type: 'boolean' }, type: { type: 'string' }, params: { type: 'object' } }, required: ['action'] } } },
    pcbSchematic: { type: 'function', function: { name: 'pcbSchematic', description: 'CIBYP-PCB-EDA 原理图设计：addSymbol(symbol,ref,value,x,y,rotation)、addWire(points)、addLabel(net,x,y)、addPower(net,x,y)、annotate、sync(同步到 PCB)、runERC。', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['addSymbol', 'addWire', 'addLabel', 'addPower', 'annotate', 'sync', 'runERC'] }, symbol: { type: 'string' }, ref: { type: 'string' }, value: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' }, rotation: { type: 'number' }, points: { type: 'array', items: {} }, net: { type: 'string' }, params: { type: 'object' } }, required: ['action'] } } },
    pcbBoard: { type: 'function', function: { name: 'pcbBoard', description: 'CIBYP-PCB-EDA 布局布线与 DRC：addComponent/moveComponent/rotateComponent/deleteComponent/listComponents/flipComponent/setComponentSide/setPadNet、routeTrace/routeSingle/clearRoutes/addVia/addCopperPour/addSilkscreen/autoroute、runDRC/runDrcIncremental/setLiveDrc/getDrcDelta、setView/getView/setLayerVisibility/getLayerVisibility/setActiveLayer、undo/redo、runCommand/runCommands。', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['addComponent', 'moveComponent', 'rotateComponent', 'deleteComponent', 'listComponents', 'flipComponent', 'setComponentSide', 'setPadNet', 'routeTrace', 'routeSingle', 'clearRoutes', 'addVia', 'addCopperPour', 'addSilkscreen', 'autoroute', 'runDRC', 'runDrcIncremental', 'setLiveDrc', 'getDrcDelta', 'setView', 'getView', 'setLayerVisibility', 'getLayerVisibility', 'setActiveLayer', 'undo', 'redo', 'runCommand', 'runCommands'] }, ref: { type: 'string' }, footprint: { type: 'string' }, value: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' }, rotation: { type: 'number' }, side: { type: 'string', enum: ['F', 'B'] }, pad: { type: 'string' }, net: { type: 'string' }, layer: { type: 'string' }, width: { type: 'number' }, points: { type: 'array', items: {} }, drill: { type: 'number' }, diameter: { type: 'number' }, kind: { type: 'string' }, text: { type: 'string' }, view: { type: 'string', enum: ['top', 'bottom', 'toggle'] }, visible: { type: 'boolean' }, enabled: { type: 'boolean' }, command: { type: 'string' }, commands: { type: 'array', items: { type: 'string' } }, params: { type: 'object' } }, required: ['action'] } } },
    serial: { type: 'function', function: { name: 'serial', description: '串口设备通信：list(列串口)、open(path,baudRate)、write(path,data,encoding)、read(path,maxBytes)、close(path)、setSignals(path,dtr,rts)。', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['list', 'open', 'write', 'read', 'close', 'setSignals'] }, path: { type: 'string' }, baudRate: { type: 'number' }, data: { type: 'string' }, encoding: { type: 'string', enum: ['utf8', 'hex'] }, maxBytes: { type: 'number' }, dtr: { type: 'boolean' }, rts: { type: 'boolean' } }, required: ['action'] } } },
    // ---- FediKitten / CIBYP-IM ----
    fedikitten: { type: 'function', function: { name: 'fedikitten', description: 'FediKitten（Mastodon 兼容联邦宇宙）：postStatus(status,visibility,media_files/media_ids)、directMessage(status,acct/account_id)、homeTimeline、publicTimeline(local)、getStatus(id)、statusContext(id)、deleteStatus(id)、favourite/unfavourite/reblog/unreblog(id)、search(q,type)、lookupAccount(acct)、follow/unfollow/accountStatuses(acct/account_id)、uploadMedia(filePath,description)、getMedia(id)、downloadMedia(url,savePath)、conversations、notifications。', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['postStatus', 'directMessage', 'homeTimeline', 'publicTimeline', 'getStatus', 'statusContext', 'deleteStatus', 'favourite', 'unfavourite', 'reblog', 'unreblog', 'search', 'lookupAccount', 'follow', 'unfollow', 'accountStatuses', 'uploadMedia', 'getMedia', 'downloadMedia', 'conversations', 'notifications'] }, status: { type: 'string' }, visibility: { type: 'string', enum: ['public', 'unlisted', 'private', 'direct'] }, spoiler_text: { type: 'string' }, sensitive: { type: 'boolean' }, media_files: { type: 'array', items: { type: 'object' } }, media_ids: { type: 'array', items: { type: 'string' } }, id: { type: 'string' }, account_id: { type: 'string' }, acct: { type: 'string' }, q: { type: 'string' }, type: { type: 'string', enum: ['statuses', 'accounts', 'hashtags'] }, local: { type: 'boolean' }, limit: { type: 'number' }, filePath: { type: 'string' }, description: { type: 'string' }, url: { type: 'string' }, savePath: { type: 'string' } }, required: ['action'] } } },
    cibypIm: { type: 'function', function: { name: 'cibypIm', description: 'CIBYP-IM 端到端加密通讯：listConversations、readMessages(conversationId,limit,markRead)、sendMessage(conversationId,text,msgType,media)、searchUsers(query)、startDirect(userId)、createGroup(name,userIds)、listMembers/leaveGroup/markRead(conversationId)、addMember/removeMember(conversationId,userId)、getOnline(userIds)、sendFile/sendVoiceMessage(conversationId,filePath,text)、downloadMedia(mediaId,savePath,key,iv)、searchMessages(conversationId,keyword)、getProfile(userId)、updateProfile(displayName,bio)。', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['listConversations', 'readMessages', 'sendMessage', 'searchUsers', 'startDirect', 'createGroup', 'listMembers', 'addMember', 'removeMember', 'leaveGroup', 'markRead', 'getOnline', 'sendFile', 'downloadMedia', 'sendVoiceMessage', 'searchMessages', 'getProfile', 'updateProfile'] }, conversationId: { type: 'string' }, text: { type: 'string' }, msgType: { type: 'string' }, media: { type: 'array', items: { type: 'object' } }, query: { type: 'string' }, keyword: { type: 'string' }, limit: { type: 'number' }, markRead: { type: 'boolean' }, userId: { type: 'string' }, userIds: { type: 'array', items: { type: 'string' } }, name: { type: 'string' }, lastMessageId: { type: 'string' }, filePath: { type: 'string' }, mediaId: { type: 'string' }, savePath: { type: 'string' }, key: { type: 'string' }, iv: { type: 'string' }, displayName: { type: 'string' }, bio: { type: 'string' } }, required: ['action'] } } },
    // ---- 创作 / 决策 / 交互 / 娱乐 / 游戏 / MCP ----
    generateImage: { type: 'function', function: { name: 'generateImage', description: '根据文本提示生成图片', parameters: { type: 'object', properties: { prompt: { type: 'string', description: '图片描述(英文)' } }, required: ['prompt'] } } },
    decisionModel: { type: 'function', function: { name: 'decisionModel', description: '调用外部决策模型（System One）做结构化决策：choice(选择)/score(打分)/noul(是否判断)/box(空间定位)。一次只问一个明确问题，返回决策值、概率分布与置信度。', parameters: { type: 'object', properties: { type: { type: 'string', enum: ['choice', 'score', 'noul', 'box'] }, instructions: { type: 'string' }, state: { type: 'string' }, criteria: { type: 'array', items: { type: 'string' } }, scale: { type: 'string' }, threshold: { type: 'number' }, assets: { type: 'array', items: { type: 'object' } } }, required: ['type', 'instructions'] } } },
    askQuestions: { type: 'function', function: { name: 'askQuestions', description: '向用户提出问题收集偏好/选择（单选/多选/自由输入），需要收集多项信息时优先使用。', parameters: { type: 'object', properties: { questions: { type: 'array', items: { type: 'object', properties: { question: { type: 'string' }, options: { type: 'array', items: { type: 'string' } }, multiSelect: { type: 'boolean' } }, required: ['question'] } } }, required: ['questions'] } } },
    getTarot: { type: 'function', function: { name: 'getTarot', description: '抽取塔罗牌（使用 CSPRNG 或 TRNG 硬件真随机），支持 single/three-card/relationship/choice/body-mind-spirit/celtic-cross/horseshoe/yes-no 牌阵。', parameters: { type: 'object', properties: { spread: { type: 'string', enum: ['single', 'three-card', 'relationship', 'choice', 'body-mind-spirit', 'celtic-cross', 'horseshoe', 'yes-no'] } }, required: [] } } },
    inviteGame: { type: 'function', function: { name: 'inviteGame', description: '邀请用户玩多人互动游戏（flyingFlower/sanguosha/undercover/idiom/guessCharacter）。', parameters: { type: 'object', properties: { game: { type: 'string', enum: ['flyingFlower', 'sanguosha', 'undercover', 'idiom', 'guessCharacter'] }, message: { type: 'string' }, suggestedAgents: { type: 'number' } }, required: ['game'] } } },
    mcpListTools: { type: 'function', function: { name: 'mcpListTools', description: '列出并刷新所有已连接 MCP 服务器的工具（注册为 mcp__server__tool）。', parameters: { type: 'object', properties: { serverName: { type: 'string' } }, required: [] } } },
  };
  const result = Object.keys(schemas)
    .filter(name => (!enabledTools || enabledTools[name] !== false) && isToolAvailableForMode(name, mode))
    .map(name => schemas[name]);
  // 主人来信功能：把主人的 IM 用户名注入 cibypim* 工具描述（用副本，不污染共享 schema）
  if (imOwner) {
    const prefix = `你的主人（CIBYP-IM 用户名）：@${imOwner}。`;
    for (let i = 0; i < result.length; i++) {
      const schema = result[i];
      const fn = schema && schema.function;
      if (fn && typeof fn.name === 'string' && (fn.name === 'cibypIm' || fn.name.startsWith('cibypim')) && typeof fn.description === 'string' && !fn.description.startsWith(prefix)) {
        result[i] = { ...schema, function: { ...fn, description: prefix + fn.description } };
      }
    }
  }
  // Append dynamic MCP tool schemas (filtered by mode — MCP tools default to both modes)
  for (const [mcpName, mcpSchema] of Object.entries(MCP_DYNAMIC_SCHEMAS)) {
    if ((!enabledTools || enabledTools[mcpName] !== false) && isToolAvailableForMode(mcpName, mode)) {
      result.push(mcpSchema);
    }
  }
  // Append DeepSeek 插件导入工具的 schemas
  for (const [dsName, dsSchema] of Object.entries(DS_PLUGIN_SCHEMAS)) {
    if ((!enabledTools || enabledTools[dsName] !== false) && isToolAvailableForMode(dsName, mode)) {
      result.push(dsSchema);
    }
  }
  return result;
}

// Expose for node tests / headless runtime; in renderer these are globalThis-free
// global lexical bindings consumed as free identifiers (see src/agent/index.js).
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    MCP_DYNAMIC_TOOLS,
    MCP_DYNAMIC_SCHEMAS,
    DS_PLUGIN_TOOLS,
    DS_PLUGIN_SCHEMAS,
    registerDsPluginTools,
    clearDsPluginTools,
    CATEGORY_META,
    getCategoryMeta,
    clearMcpDynamicTools,
    registerMcpTools,
    getAllToolDefinitions,
    CHAT_ONLY_TOOLS,
    isToolAvailableForMode,
    getToolAuthCategory,
    isImageGenConfigured,
    isDecisionToolConfigured,
    CONFIG_GATED_TOOLS,
    isConfigGatedTool,
    isConfigGatedToolAvailable,
    filterToolDefsByConfig,
    isToolEnabledForSettings,
    normalizeDecisionCriteria,
    filterToolsByConfig,
    adaptReadImageFileSchema,
    CODE_TOOLS,
    BABE_ALLOWED_TOOLS,
    TOOL_DEFINITIONS,
    DANGEROUS_COMMANDS,
    getToolSchemas,
  };
}

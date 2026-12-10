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
  'Geogebra': { icon: 'fa-shapes', desc: '动态几何作图' },
  '画布': { icon: 'fa-palette', desc: '内置绘图画布' },
  '浏览器': { icon: 'fa-window-restore', desc: '内置浏览器（Playwright）' },
  'Office 硬解': { icon: 'fa-file-zipper', desc: 'Office 底层 XML 操作（仅特殊需求）' },
  '自动化': { icon: 'fa-bolt', desc: '自动化触发任务（定时/通知/HTTP 信号 → 新会话发送）' },
  'Office-Word': { icon: 'fa-file-word', desc: '正规库驱动的 Word 读写与模板填充' },
  'PPT Maker': { icon: 'fa-file-powerpoint', desc: '专业演示文稿生成（图文图表）' },
  'CIPYP-CAD': { icon: 'fa-drafting-compass', desc: '二维 CAD 制图' },
  'PCB-EDA': { icon: 'fa-microchip', desc: '原理图与 PCB 设计' },
  '串口': { icon: 'fa-plug', desc: '串口设备通信' },
  '电脑控制': { icon: 'fa-computer-mouse', desc: 'Computer Use 桌面控制' },
  '游戏': { icon: 'fa-gamepad', desc: '多人互动游戏' },
  '交互工具': { icon: 'fa-comments', desc: '提问澄清等交互工具' },
  '决策': { icon: 'fa-scale-balanced', desc: '决策模型（System One）：选择/打分/是否判断' },
  'FediKitten': { icon: 'fa-cat', desc: 'FediKitten 联邦宇宙社交（发帖/时间线/私信/关注）' },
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

// Tools exclusive to Chat mode (UI-heavy: entertainment, drawing, office, serial, browser).
// Code mode only exposes file/code/terminal/network/system utilities.
const CHAT_ONLY_TOOLS = new Set([
  'getTarot', 'generateImage', 'inviteGame',
  // Geogebra
  'initGeogebra', 'runGeogebraCommand', 'getFunctionsFromGeogebra',
  'addFunctionToGeogebra', 'updateFunctionInGeogebra', 'deleteFunctionFromGeogebra',
  'getCurrentGraphFromGeogebra', 'getCurrentGraphDataFromGeogebra',
  'geogebraEvalCAS', 'geogebraGetObject', 'geogebraGetXML', 'geogebraSetXML',
  'geogebraSetStyle', 'geogebraGetError', 'geogebraScreenshot', 'geogebraSave',
  'geogebraLoad', 'geogebraGuide',
  // Canvas
  'initCanvas', 'clearCanvas', 'addCanvasObject', 'updateCanvasObject',
  'deleteCanvasObject', 'exportCanvasSVG',
  // Spreadsheet
  'initSpreadsheet', 'spreadsheetSetCells', 'spreadsheetGetCells',
  'spreadsheetSetCellFormat', 'spreadsheetSetRangeFormat', 'spreadsheetClearCells',
  'spreadsheetInsertRows', 'spreadsheetDeleteRows', 'spreadsheetInsertCols',
  'spreadsheetDeleteCols', 'spreadsheetSortRange', 'spreadsheetGetData',
  'spreadsheetExportCSV', 'spreadsheetImportCSV', 'spreadsheetImportFile', 'spreadsheetExportFile',
  // Office 硬解（低层 XML 操作，仅特殊需求使用）
  'officeHardUnpack', 'officeHardList', 'officeHardReadFile', 'officeHardWriteFile',
  'officeHardRepack', 'officeHardGetSlideTexts', 'officeHardSetSlideTexts', 'officeHardWordApplyTexts',
  // Office-Word（正规库：mammoth/docx/docxtemplater）
  'wordExtractText', 'wordCreate', 'wordFillTemplate', 'wordGetMetadata', 'wordListStyles',
  // PPT Maker
  'pptMakerCreate',
  // Serial
  'serialListPorts', 'serialOpenPort', 'serialWritePort', 'serialReadPort',
  'serialClosePort', 'serialSetSignals',
  // Built-in browser (Playwright)
  'browserNavigate', 'browserScreenshot', 'browserClick', 'browserType',
  'browserGetContent', 'browserScroll', 'browserBack', 'browserForward',
  'browserRefresh', 'browserEvaluate', 'browserWait', 'browserHover',
  'browserSelect', 'browserGetInfo', 'browserClose',
  // CIPYP-CAD
  'initCipypCad', 'runCipypCadCommand', 'runCipypCadCommands', 'getCipypCadState',
  'getCadObjectList', 'saveCipypCadProject', 'loadCipypCadProject',
  'exportCipypCadDxf', 'exportCipypCadImage', 'closeCipypCad',
  'importCipypCadDxf', 'getCipypCadHatchPatterns',
  // CIBYP-PCB-EDA
  'initPcbEda', 'closePcbEda', 'pcbNewProject', 'pcbSetDesignRules', 'pcbSetStackup', 'pcbSetOutline',
  'pcbSchAddSymbol', 'pcbSchAddWire', 'pcbSchAddLabel', 'pcbSchAddPower', 'pcbSchAnnotate', 'pcbSchSync', 'pcbRunERC',
  'pcbAddComponent', 'pcbMoveComponent', 'pcbRotateComponent', 'pcbDeleteComponent', 'pcbListComponents',
  'pcbSetPadNet', 'pcbRouteTrace', 'pcbAddVia', 'pcbAddCopperPour', 'pcbAddSilkscreen',
  'pcbRunDRC', 'pcbAutoroute', 'pcbGetBoardInfo', 'pcbListLibrary',
  'pcbSaveProject', 'pcbLoadProject', 'pcbImportFile', 'pcbExportGerber', 'pcbExportFile',
  'runPcbEdaCommand', 'runPcbEdaCommands'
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
  // 文件操作（Read/Write/Edit/Delete/Move/Copy — 对标 Claude Code 的 Read/Write/Edit）
  'readFile', 'createFile', 'editFile', 'multiEditFile', 'presentFile', 'presentInteractive', 'readImageFile', 'deleteFile', 'moveFile', 'copyFile',
  'listDirectory', 'makeDirectory', 'deleteDirectory',
  'localSearch',  // 文件名搜索（对标 Claude Code 的 LS）
  'searchInFiles',  // 文件内容搜索（对标 Claude Code 的 Grep）
  'getFileEncodingInfo', 'convertFileEncoding',  // 文件编码/换行检测与转换
  // 代码执行
  'runJavaScriptCode', 'runNodeJavaScriptCode', 'runShellScriptCode',
  // 终端（对标 Claude Code 的 Bash）
  'makeTerminal', 'runTerminalCommand', 'awaitTerminalCommand', 'killTerminal',
  'terminalReadOutput', 'terminalSendInput', 'terminalPressKey', 'terminalAnswerPrompt', 'terminalListSessions',
  // 网络（代码任务常需搜索文档/获取依赖信息）
  'webSearch', 'webFetch', 'downloadFile', 'getDownloadStatus', 'pauseDownload', 'resumeDownload', 'cancelDownload', 'httpRequest',
  'renameWorkspace',
  // 知识库（代码片段/项目知识）
  'knowledgeBaseSearch', 'knowledgeBaseAdd',
  // 记忆（跨会话记住项目约定）
  'memorySearch', 'memoryAdd', 'memoryUpdate', 'memoryDelete',
  // 上下文管理 + 子代理 + 待办（对标 Claude Code 的 Task/TodoWrite）
  'manageContext', 'autoSummarizeContext', 'runSubAgent', 'sendAgentMessage', 'listSubAgents', 'interruptSubAgent', 'todoList',
  // 目标跟踪（长任务拆解）
  'goalSet', 'goalStatus', 'goalComplete',
  // 技能（Code 模式可用技能脚本）
  'listSkills', 'runSkillScript', 'activateSkill', 'deactivateSkill',
  // FFmpeg 媒体工具集（音视频处理也是代码任务的常见需求）
  'ffmpegInfo', 'ffmpegTranscode', 'ffmpegCompress', 'ffmpegTrim', 'ffmpegCrop', 'ffmpegResize', 'ffmpegRotate',
  'ffmpegExtractAudio', 'ffmpegRemoveAudio', 'ffmpegExtractFrame', 'ffmpegExtractFrames', 'ffmpegToGif',
  'ffmpegConcat', 'ffmpegMux', 'ffmpegVolume', 'ffmpegSpeed', 'ffmpegWatermark', 'ffmpegAddSubtitle',
  'ffmpegSlideshow', 'ffmpegAudioMerge', 'ffmpegRunCommand',
  // 系统信息
  'getSystemInfo', 'getNetworkStatus', 'openFileExplorer',
  // 内置 ESLint 代码诊断（Code 模式特有）
  'eslintLint', 'eslintLintFile',
  'codeIDE',
  // MCP 工具列表
  'mcpListTools',
  // 效率
  'sleep',
  // 询问用户（复杂任务需澄清需求）
  'askQuestions',
  // 决策模型（System One）：分类/路由/是否判断等快速结构化决策
  'decisionModel',
]);

// Babe 模式允许的工具白名单（仅应用内核心工具，无 MCP、无娱乐/创作/游戏，不含 Skills）
const BABE_ALLOWED_TOOLS = new Set([
  'presentInteractive',
  'runSubAgent', 'sendAgentMessage', 'listSubAgents', 'interruptSubAgent',
  // 记忆
  'saveMemory', 'readMemory', 'listMemories', 'deleteMemory',
  // 网络
  'webSearch', 'webFetch',
  'renameWorkspace',
  // 知识
  'searchKnowledge', 'addKnowledge',
  // 文件（基础）
  'readFile', 'writeFile', 'listFiles', 'readImageFile',
  // 画布（简单绘图）
  'initCanvas', 'clearCanvas', 'addCanvasObject', 'updateCanvasObject', 'deleteCanvasObject', 'exportCanvasSVG',
  // 图片生成（可选，让 Babe 能发图）
  'generateImage',
  // 塔罗牌（Babe 模式特有，允许 LLM 主动抽牌）
  'getTarot',
  // 上下文管理（与 Chat/Code 对齐：三层自动压缩 + 手动 LLM 摘要）
  'manageContext', 'autoSummarizeContext',
  // 主题外观（Chat/Babe 共用，LLM 可主动调节深浅色/强调色/配色）
  'adjustAppearance',
  // 决策模型（System One）：快速结构化决策
  'decisionModel'
]);

// Tool definitions for the AI Agent
const TOOL_DEFINITIONS = [
  { name: 'automationList', desc: '列出自动化触发任务', icon: 'fa-list-ul', category: '自动化', sensitive: false },
  { name: 'automationGetGuide', desc: '按需获取自动化任务的完整指导（DSL 语法/触发器/HTTP 接口/示例）', icon: 'fa-book-open', category: '自动化', sensitive: false },
  { name: 'automationCreate', desc: '创建或更新自动化触发任务（定时/系统通知/HTTP 信号）', icon: 'fa-bolt', category: '自动化', sensitive: false },
  { name: 'automationToggle', desc: '启用或禁用自动化任务', icon: 'fa-toggle-on', category: '自动化', sensitive: false },
  { name: 'automationRun', desc: '立即触发一次自动化任务', icon: 'fa-play', category: '自动化', sensitive: false },
  { name: 'automationTest', desc: '渲染测试自动化任务的 DSL（不触发分发）', icon: 'fa-flask', category: '自动化', sensitive: false },
  { name: 'automationDelete', desc: '删除自动化任务', icon: 'fa-trash-can', category: '自动化', sensitive: false },
  { name: 'getTarot', desc: '抽取塔罗牌', icon: 'fa-star', category: '娱乐', sensitive: false },
  { name: 'todoList', desc: '管理待办事项', icon: 'fa-list-check', category: '效率', sensitive: false },
  { name: 'codeIDE', desc: '调用 Code-OSS 扩展与语言服务（LSP）', icon: 'fa-code', category: '编程', sensitive: false },
  { name: 'sendAgentMessage', desc: '发送 Agent 消息', icon: 'fa-paper-plane', category: '代理', sensitive: false },
  { name: 'listSubAgents', desc: '查看协作 Agent', icon: 'fa-users', category: '代理', sensitive: false },
  { name: 'interruptSubAgent', desc: '中断子代理', icon: 'fa-stop', category: '代理', sensitive: false },
  { name: 'runSubAgent', desc: '运行子代理', icon: 'fa-users', category: '代理', sensitive: false },
  { name: 'generateImage', desc: '生成图片（配置生图 API 后自动启用）', icon: 'fa-image', category: '创作', sensitive: false },
  { name: 'decisionModel', desc: '调用决策模型（System One）做选择/打分/是否判断（启用决策模型后自动启用）', icon: 'fa-scale-balanced', category: '决策', sensitive: false },
  { name: 'calculator', desc: '精确计算表达式（本地）', icon: 'fa-calculator', category: '计算', sensitive: false },
  { name: 'factorInteger', desc: '整数质因数分解', icon: 'fa-divide', category: '计算', sensitive: false },
  { name: 'gcdLcm', desc: '计算最大公约数/最小公倍数', icon: 'fa-superscript', category: '计算', sensitive: false },
  { name: 'baseConvert', desc: '进制转换（2~36）', icon: 'fa-right-left', category: '计算', sensitive: false },
  { name: 'factorial', desc: '阶乘计算（n!）', icon: 'fa-square-root-variable', category: '计算', sensitive: false },
  { name: 'complexMath', desc: '复数运算（加减乘除/幂/模/幅角等）', icon: 'fa-wave-square', category: '计算', sensitive: false },
  { name: 'matrixMath', desc: '矩阵运算（支持自定义行列）', icon: 'fa-table-cells-large', category: '计算', sensitive: false },
  { name: 'vectorMath', desc: '向量运算（支持自定义维数与混合积）', icon: 'fa-arrows-up-down-left-right', category: '计算', sensitive: false },
  { name: 'solveInequality', desc: '不等式求解（线性/二次）', icon: 'fa-not-equal', category: '计算', sensitive: false },
  { name: 'solveLinearSystem', desc: '线性方程组求解', icon: 'fa-equals', category: '计算', sensitive: false },
  { name: 'solvePolynomial', desc: '多项式方程求根（1~4次，含复数）', icon: 'fa-superscript', category: '计算', sensitive: false },
  { name: 'distributionCalc', desc: '概率分布计算（正态/二项/泊松/均匀）', icon: 'fa-chart-area', category: '计算', sensitive: false },
  { name: 'combinatorics', desc: '排列组合计算', icon: 'fa-shuffle', category: '计算', sensitive: false },
  { name: 'fractionBaseConvert', desc: '分数（非整数）进制转换', icon: 'fa-repeat', category: '计算', sensitive: false },
  { name: 'webSearch', desc: '网络搜索（Bing / Exa / Parallel / TinyFish / Fusion）', icon: 'fa-magnifying-glass', category: '网络', sensitive: false },
  { name: 'renameWorkspace', desc: '为自动创建的工作目录命名', icon: 'fa-folder', category: '文件', sensitive: false },
  { name: 'presentInteractive', desc: '呈递交互内容', icon: 'fa-chart-simple', category: '文件', sensitive: false },
  { name: 'webFetch', desc: '获取网页数据', icon: 'fa-download', category: '网络', sensitive: true },
  { name: 'offscreenRenderOCR', desc: '离屏打开URL渲染并OCR', icon: 'fa-camera-retro', category: '网络', sensitive: false },
  { name: 'offscreenRenderContent', desc: '离屏打开URL渲染并提取页面内容（不OCR）', icon: 'fa-file-lines', category: '网络', sensitive: false },
  { name: 'knowledgeBaseSearch', desc: '搜索知识库', icon: 'fa-database', category: '知识', sensitive: false },
  { name: 'knowledgeBaseAdd', desc: '添加知识', icon: 'fa-plus', category: '知识', sensitive: false },
  { name: 'knowledgeBaseDelete', desc: '删除知识', icon: 'fa-trash-can', category: '知识', sensitive: true },
  { name: 'knowledgeBaseUpdate', desc: '更新知识', icon: 'fa-pen', category: '知识', sensitive: false },
  { name: 'memorySearch', desc: '搜索记忆', icon: 'fa-brain', category: '记忆', sensitive: false },
  { name: 'memoryAdd', desc: '添加记忆', icon: 'fa-plus', category: '记忆', sensitive: false },
  { name: 'memoryDelete', desc: '删除记忆', icon: 'fa-trash-can', category: '记忆', sensitive: true },
  { name: 'memoryUpdate', desc: '更新记忆', icon: 'fa-pen', category: '记忆', sensitive: false },
  { name: 'localSearch', desc: '搜索本地文件', icon: 'fa-folder-open', category: '文件', sensitive: false },
  { name: 'searchInFiles', desc: '文件内搜索（grep风格，搜索文件内容）', icon: 'fa-magnifying-glass', category: '文件', sensitive: false },
  { name: 'readFile', desc: '读取文件', icon: 'fa-file', category: '文件', sensitive: false },
  { name: 'editFile', desc: '编辑文件', icon: 'fa-file-pen', category: '文件', sensitive: true },
  { name: 'multiEditFile', desc: '批量编辑文件', icon: 'fa-file-pen', category: '文件', sensitive: true },
  { name: 'presentFile', desc: '文件呈递器', icon: 'fa-file-export', category: '文件', sensitive: false },
  { name: 'readImageFile', desc: '读取图片文件（多模态：图片直接注入上下文）', icon: 'fa-file-image', category: '文件', sensitive: false },
  { name: 'createFile', desc: '创建文件', icon: 'fa-file-circle-plus', category: '文件', sensitive: false },
  { name: 'deleteFile', desc: '删除文件', icon: 'fa-file-circle-minus', category: '文件', sensitive: true },
  { name: 'moveFile', desc: '移动/重命名文件', icon: 'fa-file-export', category: '文件', sensitive: true },
  { name: 'copyFile', desc: '复制文件', icon: 'fa-copy', category: '文件', sensitive: false },
  { name: 'getFileEncodingInfo', desc: '获取文件编码和换行模式', icon: 'fa-circle-info', category: '文件', sensitive: false },
  { name: 'convertFileEncoding', desc: '转换文件编码和换行模式', icon: 'fa-arrows-left-right', category: '文件', sensitive: true },
  { name: 'listDirectory', desc: '列出目录', icon: 'fa-folder', category: '文件', sensitive: false },
  { name: 'makeDirectory', desc: '创建目录', icon: 'fa-folder-plus', category: '文件', sensitive: false },
  { name: 'deleteDirectory', desc: '删除目录', icon: 'fa-folder-minus', category: '文件', sensitive: true },
  { name: 'runJavaScriptCode', desc: '运行JS代码', icon: 'fa-code', category: '代码', sensitive: false },
  { name: 'runNodeJavaScriptCode', desc: '运行JS代码(Node.js,需确认)', icon: 'fa-code', category: '代码', sensitive: true },
  { name: 'runShellScriptCode', desc: '运行Shell脚本', icon: 'fa-terminal', category: '代码', sensitive: true },
  { name: 'makeTerminal', desc: '创建终端', icon: 'fa-terminal', category: '终端', sensitive: false },
  { name: 'runTerminalCommand', desc: '执行终端命令', icon: 'fa-play', category: '终端', sensitive: true },
  { name: 'awaitTerminalCommand', desc: '等待终端命令', icon: 'fa-hourglass', category: '终端', sensitive: true },
  { name: 'killTerminal', desc: '关闭终端', icon: 'fa-xmark', category: '终端', sensitive: false },
  { name: 'terminalReadOutput', desc: '读取终端输出', icon: 'fa-file-lines', category: '终端', sensitive: false },
  { name: 'terminalSendInput', desc: '终端输入文本', icon: 'fa-keyboard', category: '终端', sensitive: true },
  { name: 'terminalPressKey', desc: '终端按键', icon: 'fa-up-down-left-right', category: '终端', sensitive: false },
  { name: 'terminalAnswerPrompt', desc: '终端回答交互', icon: 'fa-circle-question', category: '终端', sensitive: false },
  { name: 'terminalListSessions', desc: '列出终端会话', icon: 'fa-list', category: '终端', sensitive: false },
  { name: 'readClipboard', desc: '读取剪贴板', icon: 'fa-clipboard', category: '系统', sensitive: false },
  { name: 'writeClipboard', desc: '写入剪贴板', icon: 'fa-paste', category: '系统', sensitive: false },
  { name: 'takeScreenshot', desc: '截取屏幕', icon: 'fa-camera', category: '系统', sensitive: false },
  { name: 'extractTextFromImage', desc: 'OCR文字识别', icon: 'fa-file-image', category: '系统', sensitive: false },
  { name: 'scanQRCode', desc: '扫描二维码', icon: 'fa-qrcode', category: '系统', sensitive: false },
  { name: 'generateQRCode', desc: '生成二维码', icon: 'fa-qrcode', category: '系统', sensitive: false },
  { name: 'getSystemInfo', desc: '获取系统信息', icon: 'fa-computer', category: '系统', sensitive: false },
  { name: 'getNetworkStatus', desc: '获取网络状态', icon: 'fa-wifi', category: '系统', sensitive: false },
  { name: 'openBrowser', desc: '打开浏览器', icon: 'fa-globe', category: '系统', sensitive: false },
  { name: 'openFileExplorer', desc: '打开文件管理器', icon: 'fa-folder-open', category: '系统', sensitive: false },
  { name: 'eslintLint', desc: 'ESLint 代码诊断（全工作区）', icon: 'fa-shield-halved', category: '代码', sensitive: false },
  { name: 'eslintLintFile', desc: 'ESLint 单文件诊断', icon: 'fa-shield-halved', category: '代码', sensitive: false },
  { name: 'manageContext', desc: '上下文管理：clear_old/clear_tool_results/micro_compact/keep_essential（同步操作）', icon: 'fa-broom', category: '代理', sensitive: false },
  { name: 'autoSummarizeContext', desc: 'LLM 语义摘要当前对话上下文（异步，会消耗Token）', icon: 'fa-compress', category: '代理', sensitive: false },
  { name: 'listSkills', desc: '列出技能', icon: 'fa-lightbulb', category: '技能', sensitive: false },
  { name: 'makeSkill', desc: '创建技能（支持 license/compatibility/allowedTools/metadata/scripts）', icon: 'fa-wand-magic-sparkles', category: '技能', sensitive: false },
  { name: 'updateSkill', desc: '更新技能（支持 license/compatibility/allowedTools/metadata/scripts）', icon: 'fa-pen-to-square', category: '技能', sensitive: false },
  { name: 'runSkillScript', desc: '运行技能脚本（.js/.py/.sh/.ps1/.bat，自动选择运行时）', icon: 'fa-file-code', category: '技能', sensitive: false },
  { name: 'activateSkill', desc: '激活技能：将其prompt注入系统上下文，后续对话都遵循该技能的指令', icon: 'fa-toggle-on', category: '技能', sensitive: false },
  { name: 'deactivateSkill', desc: '停用已激活的技能', icon: 'fa-toggle-off', category: '技能', sensitive: false },
  { name: 'initGeogebra', desc: '初始化/切换 GeoGebra 应用（classic/graphing/3d/cas/suite…，离线）', icon: 'fa-chart-line', category: 'Geogebra', sensitive: false },
  { name: 'runGeogebraCommand', desc: '执行Geogebra命令（Classic仅1参数）', icon: 'fa-play', category: 'Geogebra', sensitive: false },
  { name: 'getFunctionsFromGeogebra', desc: '获取Geogebra对象列表', icon: 'fa-list', category: 'Geogebra', sensitive: false },
  { name: 'addFunctionToGeogebra', desc: '添加函数/对象（示例: f(x)=x^2-1）', icon: 'fa-plus', category: 'Geogebra', sensitive: false },
  { name: 'updateFunctionInGeogebra', desc: '更新函数（示例: f(x)=x^3-1）', icon: 'fa-pen', category: 'Geogebra', sensitive: false },
  { name: 'deleteFunctionFromGeogebra', desc: '删除对象（示例: f）', icon: 'fa-trash-can', category: 'Geogebra', sensitive: true },
  { name: 'getCurrentGraphFromGeogebra', desc: '导出当前图形（PNG）', icon: 'fa-image', category: 'Geogebra', sensitive: false },
  { name: 'getCurrentGraphDataFromGeogebra', desc: '获取对象/数值数据（如 Roots 返回的点需用 x(A)）', icon: 'fa-chart-bar', category: 'Geogebra', sensitive: false },
  { name: 'geogebraEvalCAS', desc: 'CAS 符号计算（Solve/Expand/Factor/Integral…）', icon: 'fa-square-root-variable', category: 'Geogebra', sensitive: false },
  { name: 'geogebraGetObject', desc: '读取单个对象详情（类型/值/定义/命令）', icon: 'fa-magnifying-glass', category: 'Geogebra', sensitive: false },
  { name: 'geogebraGetXML', desc: '导出当前作图的完整 XML 源码', icon: 'fa-code', category: 'Geogebra', sensitive: false },
  { name: 'geogebraSetXML', desc: '按 XML 清空并重建作图', icon: 'fa-file-import', category: 'Geogebra', sensitive: false },
  { name: 'geogebraSetStyle', desc: '批量修改对象样式（颜色/线宽/点型/标签/图层）', icon: 'fa-palette', category: 'Geogebra', sensitive: false },
  { name: 'geogebraGetError', desc: '读取上一条命令的错误信息', icon: 'fa-triangle-exclamation', category: 'Geogebra', sensitive: false },
  { name: 'geogebraScreenshot', desc: '获取当前图形 PNG 截图（Base64，不写文件）', icon: 'fa-camera', category: 'Geogebra', sensitive: false },
  { name: 'geogebraSave', desc: '保存当前作图为 .ggb 文件到工作目录', icon: 'fa-floppy-disk', category: 'Geogebra', sensitive: false },
  { name: 'geogebraLoad', desc: '从本地 .ggb 文件加载作图', icon: 'fa-folder-open', category: 'Geogebra', sensitive: false },
  { name: 'geogebraGuide', desc: '按需查询 GeoGebra 命令分类目录', icon: 'fa-book', category: 'Geogebra', sensitive: false },
  { name: 'initCanvas', desc: '初始化画布', icon: 'fa-palette', category: '画布', sensitive: false },
  { name: 'clearCanvas', desc: '清空画布', icon: 'fa-eraser', category: '画布', sensitive: false },
  { name: 'addCanvasObject', desc: '添加画布对象（rect/circle/ellipse/line/polyline/polygon/path/text）', icon: 'fa-plus', category: '画布', sensitive: false },
  { name: 'updateCanvasObject', desc: '更新画布对象属性', icon: 'fa-pen', category: '画布', sensitive: false },
  { name: 'deleteCanvasObject', desc: '删除画布对象', icon: 'fa-trash-can', category: '画布', sensitive: false },
  { name: 'exportCanvasSVG', desc: '导出画布为SVG到工作区', icon: 'fa-file-export', category: '画布', sensitive: false },
  // ---- CIPYP-CAD ----
  { name: 'initCipypCad', desc: '打开 CIPYP-CAD 独立窗口（2D 制图 CAD）', icon: 'fa-compass-drafting', category: 'CIPYP-CAD', sensitive: false },
  { name: 'runCipypCadCommand', desc: '在 CIPYP-CAD 中执行单条命令 (如: line 0,0 100,100)', icon: 'fa-terminal', category: 'CIPYP-CAD', sensitive: false },
  { name: 'runCipypCadCommands', desc: '批量执行多条 CIPYP-CAD 命令', icon: 'fa-list-ol', category: 'CIPYP-CAD', sensitive: false },
  { name: 'getCipypCadState', desc: '查询 CIPYP-CAD 当前状态 (对象数、图层、视图等)', icon: 'fa-circle-info', category: 'CIPYP-CAD', sensitive: false },
  { name: 'getCadObjectList', desc: '列出 CIPYP-CAD 图纸中所有对象', icon: 'fa-list', category: 'CIPYP-CAD', sensitive: false },
  { name: 'saveCipypCadProject', desc: '保存 CIPYP-CAD 工程为 .cipyproj 标准格式', icon: 'fa-floppy-disk', category: 'CIPYP-CAD', sensitive: false },
  { name: 'loadCipypCadProject', desc: '从 .cipyproj 文件加载 CIPYP-CAD 工程', icon: 'fa-folder-open', category: 'CIPYP-CAD', sensitive: false },
  { name: 'exportCipypCadDxf', desc: '导出 CIPYP-CAD 图纸为标准 DXF (AutoCAD R2000 AC1015) 格式', icon: 'fa-file-code', category: 'CIPYP-CAD', sensitive: false },
  { name: 'exportCipypCadImage', desc: '导出 CIPYP-CAD 图纸为 PNG/SVG 图片', icon: 'fa-image', category: 'CIPYP-CAD', sensitive: false },
  { name: 'importCipypCadDxf', desc: '导入外部 DXF 文件到 CIPYP-CAD (支持 R12/R2000+，自动创建图层/块展开)', icon: 'fa-file-import', category: 'CIPYP-CAD', sensitive: false },
  { name: 'getCipypCadHatchPatterns', desc: '列出 CIPYP-CAD 内置填充图案 (ansi31/cross/dot/grid/solid 等 15 种)', icon: 'fa-fill-drip', category: 'CIPYP-CAD', sensitive: false },
  { name: 'closeCipypCad', desc: '关闭 CIPYP-CAD 窗口', icon: 'fa-xmark', category: 'CIPYP-CAD', sensitive: false },
  // ---- CIBYP-PCB-EDA ----
  { name: 'initPcbEda', desc: '打开 CIBYP-PCB-EDA 独立窗口（原理图+PCB设计）', icon: 'fa-microchip', category: 'PCB-EDA', sensitive: false },
  { name: 'closePcbEda', desc: '关闭 CIBYP-PCB-EDA 窗口', icon: 'fa-xmark', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbNewProject', desc: '新建 PCB 工程（板名/尺寸/层数）', icon: 'fa-file', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbSetDesignRules', desc: '设置设计规则（间距/线宽/孔径等全参数）', icon: 'fa-ruler-combined', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbSetStackup', desc: '设置层叠结构（铜层数/板厚/材料）', icon: 'fa-layer-group', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbSetOutline', desc: '设置板框轮廓（多边形顶点）', icon: 'fa-vector-square', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbSchAddSymbol', desc: '原理图放置元件符号（R/C/IC/连接器等）', icon: 'fa-puzzle-piece', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbSchAddWire', desc: '原理图绘制导线', icon: 'fa-pen', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbSchAddLabel', desc: '原理图放置网络标签', icon: 'fa-tag', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbSchAddPower', desc: '原理图放置电源符号（GND/VCC等）', icon: 'fa-bolt', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbSchAnnotate', desc: '原理图自动标注位号', icon: 'fa-list-ol', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbSchSync', desc: '原理图同步到 PCB（生成元件+网络）', icon: 'fa-arrows-rotate', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbRunERC', desc: '运行原理图电气规则检查 (ERC)', icon: 'fa-clipboard-check', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbAddComponent', desc: 'PCB 放置元件（封装+全参数）', icon: 'fa-microchip', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbMoveComponent', desc: '移动 PCB 元件到指定坐标', icon: 'fa-arrows-up-down-left-right', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbRotateComponent', desc: '旋转 PCB 元件', icon: 'fa-rotate', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbDeleteComponent', desc: '删除 PCB 元件', icon: 'fa-trash-can', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbListComponents', desc: '列出 PCB 所有元件及焊盘网络', icon: 'fa-list', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbSetPadNet', desc: '设置元件焊盘的网络', icon: 'fa-circle-nodes', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbRouteTrace', desc: 'PCB 布线（指定网络/层/线宽/路径）', icon: 'fa-route', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbAddVia', desc: 'PCB 放置过孔', icon: 'fa-circle', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbAddCopperPour', desc: 'PCB 铺铜（多边形+避让+热焊盘）', icon: 'fa-fill', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbAddSilkscreen', desc: 'PCB 添加丝印（线/矩形/圆/文字）', icon: 'fa-font', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbRunDRC', desc: '运行 PCB 设计规则检查 (DRC)', icon: 'fa-clipboard-check', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbAutoroute', desc: '自动布线（A* 网格布线器）', icon: 'fa-wand-magic-sparkles', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbGetBoardInfo', desc: '获取 PCB 板子统计与状态信息', icon: 'fa-circle-info', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbListLibrary', desc: '列出可用封装库/符号库', icon: 'fa-book', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbSaveProject', desc: '保存 PCB 工程（单文件/多文件）', icon: 'fa-floppy-disk', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbLoadProject', desc: '加载 PCB 工程文件', icon: 'fa-folder-open', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbImportFile', desc: '导入其他 EDA 文件（KiCad 工程/网表、CSV 网表）', icon: 'fa-file-import', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbExportGerber', desc: '导出 Gerber 生产文件包（RS-274X+钻孔，可打zip）', icon: 'fa-file-zipper', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbExportFile', desc: '导出 KiCad/网表/SVG/PNG/3D OBJ/PnP/BOM 文件', icon: 'fa-file-export', category: 'PCB-EDA', sensitive: false },
  // 双面板设计工具集
  { name: 'pcbSetView', desc: '切换 PCB 视图方向（top/bottom/toggle，对应 KiCad V+B 翻面）', icon: 'fa-arrows-rotate', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbGetView', desc: '获取当前 PCB 视图方向（从顶层看/从底层看）', icon: 'fa-eye', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbFlipComponent', desc: '翻转元件到另一面（F↔B，焊盘层归属自动更新）', icon: 'fa-arrows-up-down', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbSetComponentSide', desc: '设置元件所在面（F/B，比 flip 更直接）', icon: 'fa-square-arrow-up-right', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbRouteSingle', desc: '单网络自动布线（A* + 45° 优化，从点到点）', icon: 'fa-route', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbClearRoutes', desc: '清除所有走线和过孔（可指定仅某网络）', icon: 'fa-eraser', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbSetLayerVisibility', desc: '设置铜层/阻焊/丝印层可见性', icon: 'fa-eye', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbGetLayerVisibility', desc: '获取所有层的可见性与当前激活层', icon: 'fa-layer-group', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbSetActiveLayer', desc: '设置当前激活层（影响后续布线默认层）', icon: 'fa-bullseye', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbGetDesignFlowGuide', desc: '获取双面板设计流程指引（IPC-2221 10 阶段）', icon: 'fa-list-check', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbRunDrcIncremental', desc: '增量 DRC：仅重算受影响对象的违规检查（比全量快 5-50 倍）', icon: 'fa-bolt', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbSetLiveDrc', desc: '开关实时增量 DRC（开启后每次 pcb 工具调用自动返回 drcDelta）', icon: 'fa-square-check', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbGetDrcDelta', desc: '获取最近一次 DRC 增量结果（added/removed/summary）', icon: 'fa-arrow-right-arrow-left', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbUndo', desc: '撤销上一步 PCB 操作', icon: 'fa-rotate-left', category: 'PCB-EDA', sensitive: false },
  { name: 'pcbRedo', desc: '重做 PCB 操作', icon: 'fa-rotate-right', category: 'PCB-EDA', sensitive: false },
  { name: 'runPcbEdaCommand', desc: '在 PCB-EDA 中执行单条命令', icon: 'fa-terminal', category: 'PCB-EDA', sensitive: false },
  { name: 'runPcbEdaCommands', desc: '批量执行多条 PCB-EDA 命令', icon: 'fa-list-ol', category: 'PCB-EDA', sensitive: false },
  { name: 'askQuestions', desc: '询问用户问题收集信息', icon: 'fa-clipboard-question', category: '交互工具', sensitive: false },
  { name: 'downloadFile', desc: '异步下载文件到工作区（基于aria2，立即返回gid）', icon: 'fa-download', category: '网络工具', sensitive: true },
  { name: 'getDownloadStatus', desc: '查询下载任务状态（进度/速度/完成情况）', icon: 'fa-chart-line', category: '网络工具', sensitive: false },
  { name: 'pauseDownload', desc: '暂停下载任务', icon: 'fa-pause', category: '网络工具', sensitive: false },
  { name: 'resumeDownload', desc: '恢复暂停的下载任务', icon: 'fa-play', category: '网络工具', sensitive: false },
  { name: 'cancelDownload', desc: '取消下载任务', icon: 'fa-stop', category: '网络工具', sensitive: false },
  { name: 'inviteGame', desc: '邀请用户玩游戏（飞花令/三国杀/谁是卧底/成语接龙/是否猜人物）', icon: 'fa-gamepad', category: '游戏', sensitive: false },
  { name: 'mcpListTools', desc: '列出MCP服务端可用工具（刷新动态MCP工具）', icon: 'fa-list', category: 'MCP', sensitive: false },
  // ---- 扩充网络工具 ----
  { name: 'httpRequest', desc: '发送自定义HTTP请求(GET/POST/PUT/DELETE等)', icon: 'fa-paper-plane', category: '网络工具', sensitive: true },
  { name: 'fedikittenPostStatus', desc: '发布 FediKitten 帖子', icon: 'fa-paper-plane', category: 'FediKitten', sensitive: true },
  { name: 'fedikittenDirectMessage', desc: '发送 FediKitten 私信', icon: 'fa-envelope', category: 'FediKitten', sensitive: true },
  { name: 'fedikittenHomeTimeline', desc: '获取 FediKitten 首页时间线', icon: 'fa-house', category: 'FediKitten', sensitive: false },
  { name: 'fedikittenPublicTimeline', desc: '获取 FediKitten 公共时间线', icon: 'fa-globe', category: 'FediKitten', sensitive: false },
  { name: 'fedikittenGetStatus', desc: '获取单条帖子详情', icon: 'fa-file-lines', category: 'FediKitten', sensitive: false },
  { name: 'fedikittenStatusContext', desc: '获取帖子回复上下文', icon: 'fa-diagram-project', category: 'FediKitten', sensitive: false },
  { name: 'fedikittenDeleteStatus', desc: '删除自己发布的帖子', icon: 'fa-trash-can', category: 'FediKitten', sensitive: true },
  { name: 'fedikittenFavourite', desc: '点赞帖子', icon: 'fa-heart', category: 'FediKitten', sensitive: true },
  { name: 'fedikittenUnfavourite', desc: '取消点赞', icon: 'fa-heart-crack', category: 'FediKitten', sensitive: true },
  { name: 'fedikittenReblog', desc: '转发帖子', icon: 'fa-retweet', category: 'FediKitten', sensitive: true },
  { name: 'fedikittenUnreblog', desc: '取消转发', icon: 'fa-retweet', category: 'FediKitten', sensitive: true },
  { name: 'fedikittenSearch', desc: '搜索帖子/账号/标签', icon: 'fa-magnifying-glass', category: 'FediKitten', sensitive: false },
  { name: 'fedikittenLookupAccount', desc: '按账号名查询账号信息', icon: 'fa-user', category: 'FediKitten', sensitive: false },
  { name: 'fedikittenFollow', desc: '关注账号', icon: 'fa-user-plus', category: 'FediKitten', sensitive: true },
  { name: 'fedikittenUnfollow', desc: '取消关注账号', icon: 'fa-user-minus', category: 'FediKitten', sensitive: true },
  { name: 'fedikittenAccountStatuses', desc: '获取账号发布的帖子列表', icon: 'fa-list-ul', category: 'FediKitten', sensitive: false },
  { name: 'fedikittenUploadMedia', desc: '上传本地媒体文件到 FediKitten（发带图帖前调用）', icon: 'fa-upload', category: 'FediKitten', sensitive: true },
  { name: 'fedikittenGetMedia', desc: '查询已上传媒体的信息', icon: 'fa-image', category: 'FediKitten', sensitive: false },
  { name: 'fedikittenDownloadMedia', desc: '下载媒体文件到本地（公开媒体均可，含他人帖子的）', icon: 'fa-download', category: 'FediKitten', sensitive: false },
  { name: 'fedikittenConversations', desc: '获取私信会话列表', icon: 'fa-comments', category: 'FediKitten', sensitive: false },
  { name: 'fedikittenNotifications', desc: '获取通知列表', icon: 'fa-bell', category: 'FediKitten', sensitive: false },
  // CIBYP-IM
  { name: 'cibypimListConversations', desc: '获取 CIBYP-IM 会话列表', icon: 'fa-comments', category: 'CIBYP-IM', sensitive: false },
  { name: 'cibypimReadMessages', desc: '读取会话消息（自动解密）', icon: 'fa-book-open', category: 'CIBYP-IM', sensitive: false },
  { name: 'cibypimSendMessage', desc: '发送 CIBYP-IM 加密消息', icon: 'fa-paper-plane', category: 'CIBYP-IM', sensitive: true },
  { name: 'cibypimSearchUsers', desc: '搜索 CIBYP-IM 用户', icon: 'fa-magnifying-glass', category: 'CIBYP-IM', sensitive: false },
  { name: 'cibypimStartDirect', desc: '发起私聊会话', icon: 'fa-user-plus', category: 'CIBYP-IM', sensitive: true },
  { name: 'cibypimCreateGroup', desc: '创建群聊（自动分发群密钥）', icon: 'fa-users', category: 'CIBYP-IM', sensitive: true },
  { name: 'cibypimListMembers', desc: '查看群成员列表', icon: 'fa-user-group', category: 'CIBYP-IM', sensitive: false },
  { name: 'cibypimAddMember', desc: '添加群成员', icon: 'fa-user-plus', category: 'CIBYP-IM', sensitive: true },
  { name: 'cibypimRemoveMember', desc: '移除群成员（自动轮换群密钥）', icon: 'fa-user-minus', category: 'CIBYP-IM', sensitive: true },
  { name: 'cibypimLeaveGroup', desc: '退出群聊', icon: 'fa-right-from-bracket', category: 'CIBYP-IM', sensitive: true },
  { name: 'cibypimMarkRead', desc: '标记会话已读', icon: 'fa-check-double', category: 'CIBYP-IM', sensitive: false },
  { name: 'cibypimGetOnline', desc: '查询用户在线状态', icon: 'fa-circle', category: 'CIBYP-IM', sensitive: false },
  { name: 'cibypimSendFile', desc: '发送加密文件', icon: 'fa-file-arrow-up', category: 'CIBYP-IM', sensitive: true },
  { name: 'cibypimDownloadMedia', desc: '下载解密消息中的媒体文件', icon: 'fa-download', category: 'CIBYP-IM', sensitive: false },
  { name: 'cibypimSendVoiceMessage', desc: '发送语音消息', icon: 'fa-microphone', category: 'CIBYP-IM', sensitive: true },
  { name: 'cibypimSearchMessages', desc: '在会话内搜索消息', icon: 'fa-magnifying-glass', category: 'CIBYP-IM', sensitive: false },
  { name: 'cibypimGetProfile', desc: '查看用户资料', icon: 'fa-user', category: 'CIBYP-IM', sensitive: false },
  { name: 'cibypimUpdateProfile', desc: '更新自己的资料', icon: 'fa-pen', category: 'CIBYP-IM', sensitive: true },
  { name: 'httpFormPost', desc: '发送表单/multipart请求', icon: 'fa-file-arrow-up', category: '网络工具', sensitive: true },
  { name: 'dnsLookup', desc: 'DNS域名解析', icon: 'fa-sitemap', category: '网络工具', sensitive: false },
  { name: 'ping', desc: 'Ping主机(ICMP)', icon: 'fa-satellite-dish', category: '网络工具', sensitive: false },
  { name: 'urlShorten', desc: '分析/展开短链接', icon: 'fa-link', category: '网络工具', sensitive: false },
  { name: 'urlEncodeDecode', desc: 'URL编码/解码/Base64编解码', icon: 'fa-code', category: '网络工具', sensitive: false },
  { name: 'checkSSLCert', desc: '检查网站SSL证书信息', icon: 'fa-shield-halved', category: '网络工具', sensitive: false },
  { name: 'traceroute', desc: '路由追踪', icon: 'fa-route', category: '网络工具', sensitive: false },
  { name: 'portScan', desc: '扫描目标主机端口(限单IP)', icon: 'fa-binoculars', category: '网络工具', sensitive: true },
  // Serial Port
  { name: 'serialListPorts', desc: '列出系统串口', icon: 'fa-list', category: '串口', sensitive: true },
  { name: 'serialOpenPort', desc: '打开串口连接', icon: 'fa-plug-circle-check', category: '串口', sensitive: true },
  { name: 'serialWritePort', desc: '向串口写入数据', icon: 'fa-pen-nib', category: '串口', sensitive: true },
  { name: 'serialReadPort', desc: '读取串口缓冲区', icon: 'fa-eye', category: '串口', sensitive: true },
  { name: 'serialClosePort', desc: '关闭串口连接', icon: 'fa-plug-circle-xmark', category: '串口', sensitive: true },
  { name: 'serialSetSignals', desc: '设置串口控制信号(DTR/RTS)', icon: 'fa-signal', category: '串口', sensitive: true },
  // Office 硬解（低层 XML/容器操作，仅特殊需求如提取对象、VBA恶意分析、去水印时使用）
  { name: 'officeHardUnpack', desc: '解压Office文件为目录，直接操作内部XML', icon: 'fa-box-open', category: 'Office 硬解', sensitive: true },
  { name: 'officeHardList', desc: '列出Office内部文件结构', icon: 'fa-folder-tree', category: 'Office 硬解', sensitive: false },
  { name: 'officeHardReadFile', desc: '读取Office内部文件（XML/rels等）', icon: 'fa-file-code', category: 'Office 硬解', sensitive: false },
  { name: 'officeHardWriteFile', desc: '写入Office内部文件', icon: 'fa-file-pen', category: 'Office 硬解', sensitive: true },
  { name: 'officeHardRepack', desc: '打包目录为Office文件', icon: 'fa-file-zipper', category: 'Office 硬解', sensitive: true },
  { name: 'officeHardGetSlideTexts', desc: '提取幻灯片XML文字节点（翻译等底层改写）', icon: 'fa-font', category: 'Office 硬解', sensitive: false },
  { name: 'officeHardSetSlideTexts', desc: '将改写结果写回幻灯片XML', icon: 'fa-language', category: 'Office 硬解', sensitive: true },
  { name: 'officeHardWordApplyTexts', desc: '按run索引覆写Word文字（保留原格式）', icon: 'fa-file-pen', category: 'Office 硬解', sensitive: true },
  // Office-Word（正规库驱动）
  { name: 'wordExtractText', desc: '用mammoth提取Word(.docx/.odt)纯文本', icon: 'fa-file-word', category: 'Office-Word', sensitive: false },
  { name: 'wordCreate', desc: '用docx库按结构化JSON生成新Word文档', icon: 'fa-file-circle-plus', category: 'Office-Word', sensitive: false },
  { name: 'wordFillTemplate', desc: '用docxtemplater按占位符填充Word模板', icon: 'fa-file-signature', category: 'Office-Word', sensitive: true },
  { name: 'wordGetMetadata', desc: '读取Word文档元数据（作者/标题/修改时间等）', icon: 'fa-circle-info', category: 'Office-Word', sensitive: false },
  { name: 'wordListStyles', desc: '读取Word文档样式列表（段落/字符样式）', icon: 'fa-list', category: 'Office-Word', sensitive: false },
  // PPT Maker
  { name: 'pptMakerCreate', desc: '生成图文并茂、带图表表格的PPT演示文稿', icon: 'fa-file-powerpoint', category: 'PPT Maker', sensitive: false },
  // FFmpeg 媒体工具集
  { name: 'ffmpegInfo', desc: '获取媒体文件信息（时长/分辨率/编码/码率）', icon: 'fa-circle-info', category: 'FFmpeg 媒体', sensitive: false },
  { name: 'ffmpegTranscode', desc: '转码/转换视频格式与编码', icon: 'fa-arrows-rotate', category: 'FFmpeg 媒体', sensitive: false },
  { name: 'ffmpegCompress', desc: '压缩视频体积（CRF 质量控制）', icon: 'fa-compress', category: 'FFmpeg 媒体', sensitive: false },
  { name: 'ffmpegTrim', desc: '截取时间段', icon: 'fa-scissors', category: 'FFmpeg 媒体', sensitive: false },
  { name: 'ffmpegCrop', desc: '裁剪画面区域', icon: 'fa-crop', category: 'FFmpeg 媒体', sensitive: false },
  { name: 'ffmpegResize', desc: '调整分辨率', icon: 'fa-maximize', category: 'FFmpeg 媒体', sensitive: false },
  { name: 'ffmpegRotate', desc: '旋转/翻转视频', icon: 'fa-rotate', category: 'FFmpeg 媒体', sensitive: false },
  { name: 'ffmpegExtractAudio', desc: '提取音频', icon: 'fa-music', category: 'FFmpeg 媒体', sensitive: false },
  { name: 'ffmpegRemoveAudio', desc: '去除音轨', icon: 'fa-volume-xmark', category: 'FFmpeg 媒体', sensitive: false },
  { name: 'ffmpegExtractFrame', desc: '截取单帧/封面图', icon: 'fa-image', category: 'FFmpeg 媒体', sensitive: false },
  { name: 'ffmpegExtractFrames', desc: '批量抽帧为图片序列', icon: 'fa-images', category: 'FFmpeg 媒体', sensitive: false },
  { name: 'ffmpegToGif', desc: '视频转 GIF 动图', icon: 'fa-film', category: 'FFmpeg 媒体', sensitive: false },
  { name: 'ffmpegConcat', desc: '拼接多个视频', icon: 'fa-link', category: 'FFmpeg 媒体', sensitive: false },
  { name: 'ffmpegMux', desc: '合并/替换视频音轨', icon: 'fa-object-group', category: 'FFmpeg 媒体', sensitive: false },
  { name: 'ffmpegVolume', desc: '调整音量', icon: 'fa-volume-high', category: 'FFmpeg 媒体', sensitive: false },
  { name: 'ffmpegSpeed', desc: '视频/音频变速', icon: 'fa-gauge-high', category: 'FFmpeg 媒体', sensitive: false },
  { name: 'ffmpegWatermark', desc: '添加图片/文字水印', icon: 'fa-stamp', category: 'FFmpeg 媒体', sensitive: false },
  { name: 'ffmpegAddSubtitle', desc: '烧录字幕', icon: 'fa-closed-captioning', category: 'FFmpeg 媒体', sensitive: false },
  { name: 'ffmpegSlideshow', desc: '多张图片+音频生成视频', icon: 'fa-photo-film', category: 'FFmpeg 媒体', sensitive: false },
  { name: 'ffmpegAudioMerge', desc: '拼接多个音频', icon: 'fa-headphones-simple', category: 'FFmpeg 媒体', sensitive: false },
  { name: 'ffmpegRunCommand', desc: '执行任意 FFmpeg 命令（自由参数）', icon: 'fa-terminal', category: 'FFmpeg 媒体', sensitive: true },
  // Spreadsheet
  { name: 'initSpreadsheet', desc: '打开数据表格侧栏', icon: 'fa-table-cells', category: '数据表格', sensitive: false },
  { name: 'spreadsheetSetCells', desc: '批量设置单元格值/公式', icon: 'fa-pen', category: '数据表格', sensitive: false },
  { name: 'spreadsheetGetCells', desc: '读取范围内的单元格', icon: 'fa-eye', category: '数据表格', sensitive: false },
  { name: 'spreadsheetSetCellFormat', desc: '设置单元格格式（字体/颜色/对齐等）', icon: 'fa-palette', category: '数据表格', sensitive: false },
  { name: 'spreadsheetSetRangeFormat', desc: '批量设置范围格式', icon: 'fa-fill-drip', category: '数据表格', sensitive: false },
  { name: 'spreadsheetClearCells', desc: '清空单元格（指定范围或全部）', icon: 'fa-eraser', category: '数据表格', sensitive: false },
  { name: 'spreadsheetInsertRows', desc: '插入行', icon: 'fa-plus', category: '数据表格', sensitive: false },
  { name: 'spreadsheetDeleteRows', desc: '删除行', icon: 'fa-minus', category: '数据表格', sensitive: false },
  { name: 'spreadsheetInsertCols', desc: '插入列', icon: 'fa-plus', category: '数据表格', sensitive: false },
  { name: 'spreadsheetDeleteCols', desc: '删除列', icon: 'fa-minus', category: '数据表格', sensitive: false },
  { name: 'spreadsheetSortRange', desc: '排序范围数据', icon: 'fa-arrow-down-a-z', category: '数据表格', sensitive: false },
  { name: 'spreadsheetGetData', desc: '获取所有表格数据', icon: 'fa-table', category: '数据表格', sensitive: false },
  { name: 'spreadsheetExportCSV', desc: '导出为CSV', icon: 'fa-file-csv', category: '数据表格', sensitive: false },
  { name: 'spreadsheetImportCSV', desc: '从CSV导入数据', icon: 'fa-file-import', category: '数据表格', sensitive: false },
  { name: 'spreadsheetImportFile', desc: '从文件导入表格(xlsx/ods/csv)', icon: 'fa-file-arrow-up', category: '数据表格', sensitive: false },
  { name: 'spreadsheetExportFile', desc: '导出表格到文件(xlsx/ods/csv)', icon: 'fa-file-arrow-down', category: '数据表格', sensitive: false },
  // ---- 内置浏览器 (Playwright) ----
  // 注意：Playwright 工具集不再标记为 sensitive（不再每次调用都弹敏感操作确认），
  // 改为"首次使用授权"机制：第一次调用任意 Playwright 工具时弹出授权模态框，
  // 用户同意后 settings.toolAuthGranted.playwright=true（持久化），之后允许使用；
  // 不同意则在工具选择器中禁用所有 Playwright 工具。
  { name: 'browserNavigate', desc: '在内置浏览器中打开网址（基于Playwright，用户可干预）', icon: 'fa-globe', category: '浏览器', sensitive: false, requiresAuth: 'playwright' },
  { name: 'browserScreenshot', desc: '截取内置浏览器当前页面截图', icon: 'fa-camera', category: '浏览器', sensitive: false, requiresAuth: 'playwright' },
  { name: 'browserClick', desc: '点击内置浏览器页面元素', icon: 'fa-hand-pointer', category: '浏览器', sensitive: false, requiresAuth: 'playwright' },
  { name: 'browserType', desc: '在内置浏览器页面元素中输入文字', icon: 'fa-keyboard', category: '浏览器', sensitive: false, requiresAuth: 'playwright' },
  { name: 'browserGetContent', desc: '获取内置浏览器页面文本内容', icon: 'fa-file-lines', category: '浏览器', sensitive: false, requiresAuth: 'playwright' },
  { name: 'browserScroll', desc: '滚动内置浏览器页面', icon: 'fa-arrows-up-down', category: '浏览器', sensitive: false, requiresAuth: 'playwright' },
  { name: 'browserBack', desc: '内置浏览器后退', icon: 'fa-arrow-left', category: '浏览器', sensitive: false, requiresAuth: 'playwright' },
  { name: 'browserForward', desc: '内置浏览器前进', icon: 'fa-arrow-right', category: '浏览器', sensitive: false, requiresAuth: 'playwright' },
  { name: 'browserRefresh', desc: '刷新内置浏览器页面', icon: 'fa-rotate-right', category: '浏览器', sensitive: false, requiresAuth: 'playwright' },
  { name: 'browserEvaluate', desc: '在页面中执行JavaScript代码', icon: 'fa-code', category: '浏览器', sensitive: false, requiresAuth: 'playwright' },
  { name: 'browserWait', desc: '等待元素出现或指定时间', icon: 'fa-hourglass-half', category: '浏览器', sensitive: false, requiresAuth: 'playwright' },
  { name: 'browserHover', desc: '鼠标悬停在页面元素上', icon: 'fa-arrow-pointer', category: '浏览器', sensitive: false, requiresAuth: 'playwright' },
  { name: 'browserSelect', desc: '选择下拉框选项', icon: 'fa-list', category: '浏览器', sensitive: false, requiresAuth: 'playwright' },
  { name: 'browserGetInfo', desc: '获取当前页面URL、标题等信息', icon: 'fa-circle-info', category: '浏览器', sensitive: false, requiresAuth: 'playwright' },
  { name: 'browserClose', desc: '关闭内置浏览器', icon: 'fa-xmark', category: '浏览器', sensitive: false, requiresAuth: 'playwright' },
  // ---- Goal / 长任务跟踪 ----
  { name: 'goalSet', desc: '设置/更新长期目标(让agent自动多轮推进)', icon: 'fa-bullseye', category: '代理', sensitive: false },
  { name: 'goalStatus', desc: '查看当前目标状态', icon: 'fa-circle-info', category: '代理', sensitive: false },
  { name: 'goalComplete', desc: '标记目标完成', icon: 'fa-flag-checkered', category: '代理', sensitive: false },
  { name: 'sleep', desc: '休眠等待指定毫秒', icon: 'fa-moon', category: '效率', sensitive: false },
  // ---- 外观主题 ----
  { name: 'adjustAppearance', desc: '调整应用外观：深浅色模式、强调色、配色方案', icon: 'fa-palette', category: '系统', sensitive: false },
  // ---- Computer Use Protocol ----
  // 注意：Computer Use 工具不再标记为 sensitive（不再每次调用都弹敏感操作确认），
  // 改为"首次使用授权"机制：第一次调用时弹出授权模态框说明风险，
  // 用户同意后 settings.toolAuthGranted.computerUse=true（持久化），之后允许使用；
  // 不同意则禁用工具。
  { name: 'computer', desc: '电脑控制（截屏/鼠标/键盘/滚动）', icon: 'fa-desktop', category: '电脑控制', sensitive: false, requiresAuth: 'computerUse' },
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
    renameWorkspace: { type: 'function', function: { name: 'renameWorkspace', description: 'Directly rename an automatically created workspace directory (without creating symlinks) when requested. Returns the new workspace path to use for subsequent operations. User-selected projects are never renamed.', parameters: { type: 'object', properties: { name: { type: 'string', description: 'Short meaningful directory name, not a path (maximum 64 characters)' } }, required: ['name'] } } },
    presentInteractive: {
      type: 'function', function: {
        name: 'presentInteractive',
        description: 'Show a custom interactive visualization in the conversation. Supply HTML or SVG in html, optional CSS, and optional JavaScript in script. Mark controls with data-action="choose". JavaScript runs in an isolated VM with no DOM, network, files, or host tools. Define globalThis.onEvent = (e) => {...}; events contain action, type (click/input/change/submit/keydown), value, checked, key, buttons, and local x and y. Elements with data-pointer additionally send pointerdown/pointermove/pointerup/pointercancel. Keep state in JavaScript and update the view with render(html, optionalCss). Embed data in the widget inputs. Use either html mode or columns/rows for a built-in sortable table, with optional numeric chartColumn. Give a short text summary for clients without the widget view.',
        parameters: { type: 'object', additionalProperties: false, required: ['title'], properties: {
          title: { type: 'string', maxLength: 120 }, html: { type: 'string', maxLength: 16384 }, css: { type: 'string', maxLength: 12288 }, script: { type: 'string', maxLength: 24576 }, height: { type: 'integer', minimum: 120, maximum: 700 },
          columns: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'string', maxLength: 60 } },
          rows: { type: 'array', minItems: 1, maxItems: 120, items: { type: 'array', minItems: 1, maxItems: 8, items: { type: ['string', 'number', 'null'], maxLength: 180 } } },
          chartColumn: { type: 'integer', minimum: 0, maximum: 7 }
        } }
      }
    },
    codeIDE: { type: 'function', function: { name: 'codeIDE', description: 'Code 模式：调用当前 Code-OSS 工作区已安装扩展的语言服务或公开扩展命令。支持诊断、悬停、定义、类型定义、实现、引用、符号、补全、代码修复和格式化/重命名预览；使用编辑器当前未保存的内容。行列从 1 开始。rename/format/codeActions 返回建议编辑，不自动改文件；通过文件编辑工具应用修改。extensions/commands 按 query 搜索，command 执行已发现的公开扩展命令。结果有数量/体积上限及 truncated 标志。', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['extensions', 'commands', 'command', 'diagnostics', 'hover', 'definition', 'typeDefinition', 'implementation', 'references', 'symbols', 'workspaceSymbols', 'completion', 'codeActions', 'rename', 'format'] }, path: { type: 'string', description: '工作区文件的相对或绝对路径；不传时使用当前编辑器' }, line: { type: 'integer', minimum: 1 }, column: { type: 'integer', minimum: 1 }, query: { type: 'string', description: '扩展/命令搜索词或工作区符号名' }, newName: { type: 'string' }, command: { type: 'string', description: '从 commands 获取的扩展命令 ID' }, arguments: { type: 'array', items: {}, description: '公开命令参数；按扩展文档填写' }, limit: { type: 'integer', minimum: 1, maximum: 100, description: '最多返回的条目数，默认 30' } }, required: ['action'] } } },
    automationList: { type: 'function', function: { name: 'automationList', description: '列出所有自动化触发任务（名称、启用状态、触发器摘要、运行次数、上次运行时间与错误）。', parameters: { type: 'object', properties: {}, required: [] } } },
    automationGetGuide: { type: 'function', function: { name: 'automationGetGuide', description: '按需获取自动化任务的完整指导文档。编写自动化任务（尤其 DSL 提示词构造）前必须先调用本工具获取完整语法；该文档不注入系统提示，topic 可选 all（全部，默认）/trigger（触发器）/dsl（DSL 语法与标准库）/examples（示例）。', parameters: { type: 'object', properties: { topic: { type: 'string', enum: ['all', 'trigger', 'dsl', 'examples'], description: '获取的指导主题，默认 all' } }, required: [] } } },
    automationCreate: { type: 'function', function: { name: 'automationCreate', description: '创建或更新自动化触发任务。任务被触发后会用 dsl 构造提示词并新建一个 Chat 会话发送。trigger.type: schedule=定时（config.cron 为 5 段 cron 分/时/日/月/周）、notification=系统通知（config.kind∈any|sessionDone|sessionError|approval|other，可选 titleRegex/bodyRegex）、http=专用信号服务器（POST /trigger/{id} 的 JSON 体进入 args）。dsl 语法请先用 automationGetGuide 获取。', parameters: { type: 'object', properties: { id: { type: 'string', description: '更新时传任务 id；创建时省略' }, name: { type: 'string', description: '任务名称' }, enabled: { type: 'boolean', description: '是否启用，默认 true' }, trigger: { type: 'object', description: '触发器 { type: "schedule"|"notification"|"http", config: {...} }', properties: { type: { type: 'string', enum: ['schedule', 'notification', 'http'] }, config: { type: 'object', description: 'schedule:{cron}; notification:{kind,titleRegex,bodyRegex}; http:{}' } }, required: ['type'] }, dsl: { type: 'string', description: '提示词构造 DSL 源码，return 一个字符串' } }, required: ['name', 'trigger', 'dsl'] } } },
    automationToggle: { type: 'function', function: { name: 'automationToggle', description: '启用或禁用自动化任务。', parameters: { type: 'object', properties: { id: { type: 'string', description: '任务 id' }, enabled: { type: 'boolean', description: 'true=启用，false=禁用' } }, required: ['id', 'enabled'] } } },
    automationRun: { type: 'function', function: { name: 'automationRun', description: '立即手动触发一次自动化任务（走 DSL 渲染并新建 Chat 会话发送）。', parameters: { type: 'object', properties: { id: { type: 'string', description: '任务 id' }, params: { type: 'object', description: '注入 DSL args 的 JSON 参数' } }, required: ['id'] } } },
    automationTest: { type: 'function', function: { name: 'automationTest', description: '渲染测试自动化任务的 DSL（不触发分发、不新建会话），返回构造出的提示词。保存前用于验证语法。', parameters: { type: 'object', properties: { id: { type: 'string', description: '已保存任务 id（与 dsl 二选一）' }, dsl: { type: 'string', description: '直接测试的 DSL 源码（未保存任务用）' }, params: { type: 'object', description: '注入 DSL args 的 JSON 参数' } }, required: [] } } },
    automationDelete: { type: 'function', function: { name: 'automationDelete', description: '删除自动化任务（不可恢复）。', parameters: { type: 'object', properties: { id: { type: 'string', description: '任务 id' } }, required: ['id'] } } },
    getTarot: { type: 'function', function: { name: 'getTarot', description: '抽取塔罗牌（使用设置中配置的随机数源：CSPRNG软件随机或TRNG硬件真随机，返回结果中entropySource字段标明随机数类型）。支持多种牌阵(spread)：单张牌快速回答、三牌时间线、关系分析、凯尔特十字等。返回的每张牌包含位置含义(position)和正逆位(orientation)。在向用户解析时请标明随机数类型以增强可信度。', parameters: { type: 'object', properties: { spread: { type: 'string', enum: ['single', 'three-card', 'relationship', 'choice', 'body-mind-spirit', 'celtic-cross', 'horseshoe', 'yes-no'], description: '牌阵类型。single=单张牌(1张,快速回答/每日运势), three-card=三牌牌阵(过去/现在/未来), relationship=关系牌阵(你/对方/关系), choice=选择牌阵(选项A/选项B/建议), body-mind-spirit=身心灵牌阵, celtic-cross=凯尔特十字(10牌全面分析), horseshoe=马蹄铁牌阵(7牌), yes-no=是非牌阵(正位=是,逆位=否)。默认single。' } }, required: [] } } },
    todoList: { type: 'function', function: { name: 'todoList', description: '管理全局持久化待办，跨会话共享且清空聊天不会清空待办。先 list 获取实际 ID，仅修改本任务相关条目，不要删除其他任务待办。收到含 3 个以上步骤或多个子目标的复杂任务时，必须先调用本工具拆分任务并写入待办列表；支持一次批量写入/删除/勾选多项（operations 数组，推荐），每完成子步骤立即批量 toggle 标记，防止上下文过长遗忘目标。', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['add', 'update', 'remove', 'toggle', 'list', 'batch'], description: '操作类型；batch=按 operations 批量执行（单条操作也可直接用 add/remove/toggle）' }, text: { type: 'string', description: '待办事项内容（单条 add/update 时使用）' }, id: { type: 'number', description: '待办事项ID（单条 remove/toggle 时使用）' }, operations: { type: 'array', items: { type: 'object', properties: { action: { type: 'string', enum: ['add', 'update', 'remove', 'toggle'], description: '子操作类型' }, text: { type: 'string', description: 'add/update 的内容' }, id: { type: 'number', description: 'remove/toggle 的目标ID' } }, required: ['action'] }, description: '批量操作列表：一次添加/删除/勾选多项（action=batch 或直接提供 operations 时生效）' } }, required: [] } } },
    runSubAgent: { type: 'function', function: { name: 'runSubAgent', description: 'Start a continuable child Agent in the shared backend with isolated context and a delegated tool whitelist. wait=true (default) returns its report; wait=false returns a child ID and accepted message ID immediately. Use sendAgentMessage to steer or continue it. Agent replies do not grant human authorization.', parameters: { type: 'object', properties: { task: { type: 'string' }, context: { type: 'string' }, tools: { type: 'array', items: { type: 'string' } }, wait: { type: 'boolean', default: true }, maxIterations: { type: 'integer', minimum: 0, description: 'Optional per-child cap. Omit or use 0 to inherit the application limit.' } }, required: ['task'] } } },
    sendAgentMessage: { type: 'function', function: { name: 'sendAgentMessage', description: 'Send a message to a direct child or your direct parent. Returns an inbox acceptance receipt, not task completion. Steers a running recipient at a safe step boundary or wakes an idle recipient; children cold-resume with their existing context. Use listSubAgents to find IDs.', parameters: { type: 'object', properties: { targetId: { type: 'string' }, message: { type: 'string' } }, required: ['targetId', 'message'] } } },
    listSubAgents: { type: 'function', function: { name: 'listSubAgents', description: 'List your own durable children and their status, plus your own ID and direct parent ID.', parameters: { type: 'object', properties: {} } } },
    interruptSubAgent: { type: 'function', function: { name: 'interruptSubAgent', description: 'Interrupt a direct child, preserving unclaimed inbox messages. Pending work stays parked until the next explicit waking send. This does not delete its history.', parameters: { type: 'object', properties: { targetId: { type: 'string' } }, required: ['targetId'] } } },
    generateImage: { type: 'function', function: { name: 'generateImage', description: '根据文本提示生成图片', parameters: { type: 'object', properties: { prompt: { type: 'string', description: '图片描述(英文)' } }, required: ['prompt'] } } },
    decisionModel: { type: 'function', function: { name: 'decisionModel', description: '调用外部决策模型（System One）做一次快速结构化决策。适合：分类/路由（type=choice，从候选里选一个）、按档位打分（type=score）、是/否判断（type=noul，返回成立概率）。返回决策值 + 概率分布 + 置信度；低置信时 value 为 null，需要你自行决策或补充上下文后重试。一次只问一个明确的问题：多维度评估请拆成多次调用（每次一个指标），不要把多个维度塞进一条 instructions。', parameters: { type: 'object', properties: { type: { type: 'string', enum: ['choice', 'score', 'noul'], description: '决策类型：choice=从选项中选择；score=按有序档位打分；noul=是否判断' }, instructions: { type: 'string', description: '决策问题（单一、明确）。choice 写清各选项含义；score 写清量表含义（如"1-5分，5分最支持请假"）。' }, state: { type: 'string', description: '决策依据的上下文/材料；省略时使用最近的用户消息' }, criteria: { type: 'array', items: { type: 'string' }, description: 'choice: 候选选项列表，如 ["711","罗森"]（省略时会从 instructions 的"A还是B"推断）；score: 有序档位，如 ["低","中","高"]（省略时按 scale 或 instructions 的"1-5分"推断，仍无则 1-5）。也兼容 {"选项":"说明"} 对象格式。' }, scale: { type: 'string', description: 'score 专用：量表，如 "1-5"、"0-10"。仅当未传 criteria 时生效。' }, threshold: { type: 'number', description: '可选：判定/置信阈值（0~1，越大越保守；默认 choice/score=0.25，noul=0.6；低于阈值仍会返回 suggested 倾向值）' } }, required: ['type', 'instructions'] } } },
    calculator: { type: 'function', function: { name: 'calculator', description: '精确计算数学表达式（本地执行，支持常见中英文/全角符号与百分号写法）。任何涉及算式求值都应优先使用此工具，避免模型口算误差。', parameters: { type: 'object', properties: { expression: { type: 'string', description: '表达式，例如：(1+2.5)×3^2、50%+1、10 mod 3' } }, required: ['expression'] } } },
    factorInteger: { type: 'function', function: { name: 'factorInteger', description: '对整数做质因数分解，返回每个质因子的指数。适合约分、数论、分解验证等。', parameters: { type: 'object', properties: { value: { type: 'string', description: '要分解的整数，可为字符串/数字，如 "360" 或 "-84"' } }, required: ['value'] } } },
    gcdLcm: { type: 'function', function: { name: 'gcdLcm', description: '计算多个整数的最大公约数(gcd)和最小公倍数(lcm)。', parameters: { type: 'object', properties: { values: { type: 'array', items: { type: 'string' }, description: '整数数组，至少2个元素，如 ["12","18","30"]' } }, required: ['values'] } } },
    baseConvert: { type: 'function', function: { name: 'baseConvert', description: '在2~36进制间转换整数，支持负数。', parameters: { type: 'object', properties: { value: { type: 'string', description: '输入值（按fromBase解释）' }, fromBase: { type: 'number', description: '源进制(2~36)' }, toBase: { type: 'number', description: '目标进制(2~36)' } }, required: ['value', 'fromBase', 'toBase'] } } },
    factorial: { type: 'function', function: { name: 'factorial', description: '计算非负整数 n 的阶乘 n!，返回精确整数结果。', parameters: { type: 'object', properties: { n: { type: 'number', description: '非负整数，建议不超过2000' } }, required: ['n'] } } },
    complexMath: { type: 'function', function: { name: 'complexMath', description: '复数运算工具。支持 add/sub/mul/div/pow/conjugate/abs/arg。复数格式：{re:number,im:number}。', parameters: { type: 'object', properties: { operation: { type: 'string', enum: ['add','sub','mul','div','pow','conjugate','abs','arg'], description: '运算类型' }, a: { type: 'object', properties: { re: { type: 'number' }, im: { type: 'number' } }, required: ['re','im'] }, b: { type: 'object', properties: { re: { type: 'number' }, im: { type: 'number' } } }, exponent: { type: 'number', description: '整数幂（operation=pow时使用）' } }, required: ['operation','a'] } } },
    matrixMath: { type: 'function', function: { name: 'matrixMath', description: '矩阵运算（自定义行列）。支持 add/sub/mul/transpose/determinant/inverse/rank。', parameters: { type: 'object', properties: { operation: { type: 'string', enum: ['add','sub','mul','transpose','determinant','inverse','rank'] }, A: { type: 'array', items: { type: 'array', items: { type: 'number' } }, description: '矩阵A（二维数组）' }, B: { type: 'array', items: { type: 'array', items: { type: 'number' } }, description: '矩阵B（二维数组）' } }, required: ['operation','A'] } } },
    vectorMath: { type: 'function', function: { name: 'vectorMath', description: '向量运算（自定义维度）。支持 add/sub/dot/cross/mixed/norm。cross 支持3维与7维；mixed 为三向量混合积（3维或7维）。', parameters: { type: 'object', properties: { operation: { type: 'string', enum: ['add','sub','dot','cross','mixed','norm'] }, a: { type: 'array', items: { type: 'number' } }, b: { type: 'array', items: { type: 'number' } }, c: { type: 'array', items: { type: 'number' } } }, required: ['operation','a'] } } },
    solveInequality: { type: 'function', function: { name: 'solveInequality', description: '解线性/二次不等式。输入系数表示多项式 a_n x^n + ... + a_0 与0比较。', parameters: { type: 'object', properties: { coefficients: { type: 'array', items: { type: 'number' }, description: '按降幂排列的系数，长度2或3' }, relation: { type: 'string', enum: ['<','<=','>','>='], description: '不等关系' }, variable: { type: 'string', description: '变量名，默认x' } }, required: ['coefficients','relation'] } } },
    solveLinearSystem: { type: 'function', function: { name: 'solveLinearSystem', description: '解线性方程组 Ax=b（高斯消元）。返回唯一解/无解/无穷多解。', parameters: { type: 'object', properties: { A: { type: 'array', items: { type: 'array', items: { type: 'number' } }, description: '系数矩阵' }, b: { type: 'array', items: { type: 'number' }, description: '常数向量' } }, required: ['A','b'] } } },
    solvePolynomial: { type: 'function', function: { name: 'solvePolynomial', description: '求解1~4次多项式方程 roots，支持复数结果（数值法）。coefficients按降幂输入。', parameters: { type: 'object', properties: { coefficients: { type: 'array', items: { type: 'number' }, description: '多项式系数，如 x^2+1 => [1,0,1]' } }, required: ['coefficients'] } } },
    distributionCalc: { type: 'function', function: { name: 'distributionCalc', description: '概率分布计算。支持 normal(binomial/poisson/uniform) 的 pdf/pmf/cdf/mean/variance。', parameters: { type: 'object', properties: { distribution: { type: 'string', enum: ['normal','binomial','poisson','uniform'] }, operation: { type: 'string', enum: ['pdf','pmf','cdf','mean','variance'] }, params: { type: 'object', description: '分布参数（normal:mu,sigma; binomial:n,p; poisson:lambda; uniform:a,b）' }, x: { type: 'number', description: '随机变量取值（pdf/pmf/cdf时）' } }, required: ['distribution','operation','params'] } } },
    combinatorics: { type: 'function', function: { name: 'combinatorics', description: '排列组合计算。支持 permutation/combination，支持是否可重复。', parameters: { type: 'object', properties: { operation: { type: 'string', enum: ['permutation','combination'] }, n: { type: 'number' }, r: { type: 'number' }, repetition: { type: 'boolean', description: '是否允许重复' } }, required: ['operation','n','r'] } } },
    fractionBaseConvert: { type: 'function', function: { name: 'fractionBaseConvert', description: '分数（含小数）进制转换，支持循环节识别与精度控制。', parameters: { type: 'object', properties: { value: { type: 'string', description: '输入值，如 101.101 或 -12.75' }, fromBase: { type: 'number', description: '源进制(2~36)' }, toBase: { type: 'number', description: '目标进制(2~36)' }, precision: { type: 'number', description: '小数位最大长度，默认40' } }, required: ['value','fromBase','toBase'] } } },
    fedikittenPostStatus: { type: 'function', function: { name: 'fedikittenPostStatus', description: '在 FediKitten（Mastodon 兼容联邦宇宙）发布帖子。内容会被审核，违规词会被拦截。支持直接带本地图片/视频/音频发帖（media_files 自动上传）。', parameters: { type: 'object', properties: { status: { type: 'string', description: '帖子正文，最长 5000 字符' }, visibility: { type: 'string', enum: ['public', 'unlisted', 'private', 'direct'], description: '可见范围，默认 public' }, spoiler_text: { type: 'string', description: '内容警告（可选）' }, sensitive: { type: 'boolean', description: '是否标记为敏感内容（可选）' }, media_files: { type: 'array', items: { type: 'object', properties: { path: { type: 'string', description: '本地媒体文件路径（工作区相对路径或绝对路径），支持 jpeg/png/gif/webp/avif/mp4/webm/mp3/ogg/wav，单个≤90MB' }, description: { type: 'string', description: '媒体描述/替代文本（可选）' } }, required: ['path'] }, description: '本地媒体文件列表（1-4个），自动上传后随帖发布（与 media_ids 二选一）' }, media_ids: { type: 'array', items: { type: 'string' }, description: '已上传媒体附件ID数组（可选，与 media_files 二选一，优先用 fedikittenUploadMedia 返回的 id）' } }, required: ['status'] } } },
    fedikittenDirectMessage: { type: 'function', function: { name: 'fedikittenDirectMessage', description: '给指定账号发送 FediKitten 私信（direct 可见范围的帖子）。', parameters: { type: 'object', properties: { status: { type: 'string', description: '私信内容' }, account_id: { type: 'string', description: '接收者账号ID（与 acct 二选一）' }, acct: { type: 'string', description: '接收者账号名，如 @alice@example.com 或 alice（与 account_id 二选一）' }, spoiler_text: { type: 'string', description: '内容警告（可选）' } }, required: ['status'] } } },
    fedikittenHomeTimeline: { type: 'function', function: { name: 'fedikittenHomeTimeline', description: '获取 FediKitten 首页时间线（自己关注的人的帖子）。', parameters: { type: 'object', properties: { limit: { type: 'number', description: '返回条数，默认20，最多40' } }, required: [] } } },
    fedikittenPublicTimeline: { type: 'function', function: { name: 'fedikittenPublicTimeline', description: '获取 FediKitten 公共时间线（全站公开帖子）。', parameters: { type: 'object', properties: { local: { type: 'boolean', description: '仅本站帖子（默认false=全部）' }, limit: { type: 'number', description: '返回条数，默认20，最多40' } }, required: [] } } },
    fedikittenGetStatus: { type: 'function', function: { name: 'fedikittenGetStatus', description: '获取 FediKitten 单条帖子详情。', parameters: { type: 'object', properties: { id: { type: 'string', description: '帖子ID' } }, required: ['id'] } } },
    fedikittenStatusContext: { type: 'function', function: { name: 'fedikittenStatusContext', description: '获取帖子的回复上下文（ancestors 父帖链 / descendants 回复列表）。', parameters: { type: 'object', properties: { id: { type: 'string', description: '帖子ID' } }, required: ['id'] } } },
    fedikittenDeleteStatus: { type: 'function', function: { name: 'fedikittenDeleteStatus', description: '删除自己发布的 FediKitten 帖子。', parameters: { type: 'object', properties: { id: { type: 'string', description: '帖子ID' } }, required: ['id'] } } },
    fedikittenFavourite: { type: 'function', function: { name: 'fedikittenFavourite', description: '点赞/收藏一个 FediKitten 帖子。', parameters: { type: 'object', properties: { id: { type: 'string', description: '帖子ID' } }, required: ['id'] } } },
    fedikittenUnfavourite: { type: 'function', function: { name: 'fedikittenUnfavourite', description: '取消点赞/收藏一个 FediKitten 帖子。', parameters: { type: 'object', properties: { id: { type: 'string', description: '帖子ID' } }, required: ['id'] } } },
    fedikittenReblog: { type: 'function', function: { name: 'fedikittenReblog', description: '转发（boost/reblog）一个 FediKitten 帖子。', parameters: { type: 'object', properties: { id: { type: 'string', description: '帖子ID' } }, required: ['id'] } } },
    fedikittenUnreblog: { type: 'function', function: { name: 'fedikittenUnreblog', description: '取消转发一个 FediKitten 帖子。', parameters: { type: 'object', properties: { id: { type: 'string', description: '帖子ID' } }, required: ['id'] } } },
    fedikittenSearch: { type: 'function', function: { name: 'fedikittenSearch', description: '在 FediKitten 搜索帖子/账号/标签。', parameters: { type: 'object', properties: { q: { type: 'string', description: '搜索关键词' }, type: { type: 'string', enum: ['statuses', 'accounts', 'hashtags'], description: '搜索类型，默认 statuses' }, limit: { type: 'number', description: '返回条数，默认10，最多20' } }, required: ['q'] } } },
    fedikittenLookupAccount: { type: 'function', function: { name: 'fedikittenLookupAccount', description: '按账号名（本地名或远程 @user@domain）查询 FediKitten 账号信息。', parameters: { type: 'object', properties: { acct: { type: 'string', description: '账号名，如 alice 或 @alice@example.com' } }, required: ['acct'] } } },
    fedikittenFollow: { type: 'function', function: { name: 'fedikittenFollow', description: '在 FediKitten 关注一个账号（可传 account_id 或 acct）。', parameters: { type: 'object', properties: { account_id: { type: 'string', description: '账号ID（与 acct 二选一）' }, acct: { type: 'string', description: '账号名（与 account_id 二选一）' } }, required: [] } } },
    fedikittenUnfollow: { type: 'function', function: { name: 'fedikittenUnfollow', description: '在 FediKitten 取消关注一个账号（可传 account_id 或 acct）。', parameters: { type: 'object', properties: { account_id: { type: 'string', description: '账号ID（与 acct 二选一）' }, acct: { type: 'string', description: '账号名（与 account_id 二选一）' } }, required: [] } } },
    fedikittenAccountStatuses: { type: 'function', function: { name: 'fedikittenAccountStatuses', description: '获取某个 FediKitten 账号发布的帖子列表（可传 account_id 或 acct）。', parameters: { type: 'object', properties: { account_id: { type: 'string', description: '账号ID（与 acct 二选一）' }, acct: { type: 'string', description: '账号名（与 account_id 二选一）' }, limit: { type: 'number', description: '返回条数，默认20，最多40' } }, required: [] } } },
    fedikittenUploadMedia: { type: 'function', function: { name: 'fedikittenUploadMedia', description: '上传本地媒体文件到 FediKitten，返回媒体ID与URL。之后把 media.id 传入 fedikittenPostStatus 的 media_ids 即可发带图帖（发帖也可直接传 media_files 自动上传）。', parameters: { type: 'object', properties: { filePath: { type: 'string', description: '本地媒体文件路径（工作区相对路径或绝对路径），支持 jpeg/png/gif/webp/avif/mp4/webm/mp3/ogg/wav，单个≤90MB' }, description: { type: 'string', description: '媒体描述/替代文本（可选）' } }, required: ['filePath'] } } },
    fedikittenGetMedia: { type: 'function', function: { name: 'fedikittenGetMedia', description: '查询自己上传的媒体附件信息（仅本人媒体；他人帖子的媒体请用 fedikittenDownloadMedia 直接下载）。', parameters: { type: 'object', properties: { id: { type: 'string', description: '媒体ID' } }, required: ['id'] } } },
    fedikittenDownloadMedia: { type: 'function', function: { name: 'fedikittenDownloadMedia', description: '下载媒体文件到本地。任何公开媒体的 url 均可下载（含时间线/帖子/搜索里别人发布的媒体）。下载后可用 readImageFile 查看图片内容（多模态模型）或用 extractTextFromImage 做 OCR。', parameters: { type: 'object', properties: { url: { type: 'string', description: '媒体 url（来自帖子 media 数组的 url/preview_url）' }, savePath: { type: 'string', description: '保存路径（工作区相对路径或绝对路径，文件名可自定义）' } }, required: ['url', 'savePath'] } } },
    fedikittenConversations: { type: 'function', function: { name: 'fedikittenConversations', description: '获取 FediKitten 私信会话列表。', parameters: { type: 'object', properties: { limit: { type: 'number', description: '返回条数，默认20，最多40' } }, required: [] } } },
    fedikittenNotifications: { type: 'function', function: { name: 'fedikittenNotifications', description: '获取 FediKitten 通知列表（关注/点赞/转发/回复/私信等）。', parameters: { type: 'object', properties: { limit: { type: 'number', description: '返回条数，默认20，最多40' } }, required: [] } } },
    cibypimListConversations: { type: 'function', function: { name: 'cibypimListConversations', description: '获取 CIBYP-IM 会话列表（私聊和群聊，含未读数）。', parameters: { type: 'object', properties: {}, required: [] } } },
    cibypimReadMessages: { type: 'function', function: { name: 'cibypimReadMessages', description: '读取 CIBYP-IM 会话的加密消息并自动解密（含媒体文件ID与密钥，密钥在返回的 media.key/media.iv 中）。', parameters: { type: 'object', properties: { conversationId: { type: 'string', description: '会话ID' }, limit: { type: 'number', description: '返回条数，默认30，最多100' }, markRead: { type: 'boolean', description: '是否标记已读，默认true' } }, required: ['conversationId'] } } },
    cibypimSendMessage: { type: 'function', function: { name: 'cibypimSendMessage', description: '发送 CIBYP-IM 端到端加密消息（文本或图片/文件媒体）。', parameters: { type: 'object', properties: { conversationId: { type: 'string', description: '会话ID' }, text: { type: 'string', description: '消息文本' }, msgType: { type: 'string', description: '消息类型，text/file/voice，默认text' }, media: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, size: { type: 'number' }, kind: { type: 'string' }, key: { type: 'string' }, iv: { type: 'string' } } }, description: '媒体数组（用 cibypimSendFile 时无需传）' } }, required: ['conversationId'] } } },
    cibypimSearchUsers: { type: 'function', function: { name: 'cibypimSearchUsers', description: '在 CIBYP-IM 搜索用户（用户名/昵称模糊匹配）。', parameters: { type: 'object', properties: { query: { type: 'string', description: '搜索关键词' }, limit: { type: 'number', description: '返回条数，默认10，最多50' } }, required: ['query'] } } },
    cibypimStartDirect: { type: 'function', function: { name: 'cibypimStartDirect', description: '与指定用户发起 CIBYP-IM 私聊会话（返回会话ID）。', parameters: { type: 'object', properties: { userId: { type: 'string', description: '对方用户ID（来自 cibypimSearchUsers 的 id）' } }, required: ['userId'] } } },
    cibypimCreateGroup: { type: 'function', function: { name: 'cibypimCreateGroup', description: '创建 CIBYP-IM 群聊并自动为成员分发群密钥（群消息端到端加密）。', parameters: { type: 'object', properties: { name: { type: 'string', description: '群名称' }, userIds: { type: 'array', items: { type: 'string' }, description: '初始成员用户ID列表' } }, required: ['name'] } } },
    cibypimListMembers: { type: 'function', function: { name: 'cibypimListMembers', description: '查看 CIBYP-IM 群/私聊的成员列表。', parameters: { type: 'object', properties: { conversationId: { type: 'string', description: '会话ID' } }, required: ['conversationId'] } } },
    cibypimAddMember: { type: 'function', function: { name: 'cibypimAddMember', description: '向 CIBYP-IM 群聊添加成员（自动为其封装群密钥）。', parameters: { type: 'object', properties: { conversationId: { type: 'string' }, userId: { type: 'string' } }, required: ['conversationId', 'userId'] } } },
    cibypimRemoveMember: { type: 'function', function: { name: 'cibypimRemoveMember', description: '从 CIBYP-IM 群聊移除成员（自动轮换群密钥，被移除者无法再解密新消息）。', parameters: { type: 'object', properties: { conversationId: { type: 'string' }, userId: { type: 'string' } }, required: ['conversationId', 'userId'] } } },
    cibypimLeaveGroup: { type: 'function', function: { name: 'cibypimLeaveGroup', description: '退出 CIBYP-IM 群聊。', parameters: { type: 'object', properties: { conversationId: { type: 'string' } }, required: ['conversationId'] } } },
    cibypimMarkRead: { type: 'function', function: { name: 'cibypimMarkRead', description: '标记 CIBYP-IM 会话为已读。', parameters: { type: 'object', properties: { conversationId: { type: 'string' }, lastMessageId: { type: 'string', description: '已读到的消息ID（可选，默认最新）' } }, required: ['conversationId'] } } },
    cibypimGetOnline: { type: 'function', function: { name: 'cibypimGetOnline', description: '查询多个用户的 CIBYP-IM 在线状态。', parameters: { type: 'object', properties: { userIds: { type: 'array', items: { type: 'string' }, description: '用户ID数组' } }, required: ['userIds'] } } },
    cibypimSendFile: { type: 'function', function: { name: 'cibypimSendFile', description: '发送本地文件（自动客户端加密后上传并加密发送消息）。', parameters: { type: 'object', properties: { conversationId: { type: 'string' }, filePath: { type: 'string', description: '本地文件路径（工作区相对或绝对路径），≤48MB' }, text: { type: 'string', description: '附带的说明文字（可选）' } }, required: ['conversationId', 'filePath'] } } },
    cibypimDownloadMedia: { type: 'function', function: { name: 'cibypimDownloadMedia', description: '下载并解密 CIBYP-IM 消息中的媒体文件（key/iv 来自 cibypimReadMessages 返回的 media 字段）。', parameters: { type: 'object', properties: { mediaId: { type: 'string', description: '媒体ID' }, savePath: { type: 'string', description: '保存路径' }, key: { type: 'string', description: '解密密钥（来自消息media.key）' }, iv: { type: 'string', description: '解密IV（来自消息media.iv）' } }, required: ['mediaId', 'savePath'] } } },
    cibypimSendVoiceMessage: { type: 'function', function: { name: 'cibypimSendVoiceMessage', description: '发送 CIBYP-IM 语音消息（mp3/ogg/webm 音频文件）。', parameters: { type: 'object', properties: { conversationId: { type: 'string' }, filePath: { type: 'string', description: '音频文件路径' } }, required: ['conversationId', 'filePath'] } } },
    cibypimSearchMessages: { type: 'function', function: { name: 'cibypimSearchMessages', description: '在 CIBYP-IM 会话内搜索消息文本（会解密匹配）。', parameters: { type: 'object', properties: { conversationId: { type: 'string' }, keyword: { type: 'string' }, limit: { type: 'number', description: '最多100' } }, required: ['conversationId', 'keyword'] } } },
    cibypimGetProfile: { type: 'function', function: { name: 'cibypimGetProfile', description: '查看 CIBYP-IM 用户资料。', parameters: { type: 'object', properties: { userId: { type: 'string' } }, required: ['userId'] } } },
    cibypimUpdateProfile: { type: 'function', function: { name: 'cibypimUpdateProfile', description: '更新自己的 CIBYP-IM 资料（昵称/简介）。', parameters: { type: 'object', properties: { displayName: { type: 'string', description: '昵称（≤64字符）' }, bio: { type: 'string', description: '简介（≤500字符）' } }, required: [] } } },
    webSearch: {"type": "function", "function": {"name": "webSearch", "description": "Search the web using Bing, Exa, Parallel, TinyFish or Fusion. Returns compact relevant results with citations, provider errors and resumable refs. Read more using ref/offset/maxChars or resultOffset. Open relevant URLs with webFetch to verify; unrelated results are not evidence.", "parameters": {"type": "object", "properties": {"ref": {"type": "string", "description": "Reuse returned snapshot ref to read more without repeating network requests (30-minute retention)."}, "offset": {"type": "integer", "description": "Character offset into the retained full content; default 0."}, "maxChars": {"type": "integer", "description": "Content characters per response; default 6000, 0 reads all. nextOffset is returned."}, "query": {"type": "string", "description": "Search terms; required for a new search, omitted with ref."}, "engine": {"type": "string", "enum": ["bing", "exa", "parallel", "tinyfish", "fusion"], "description": "Override configured engine. fusion searches all four, deduplicates and ranks by query relevance and source agreement."}, "numResults": {"type": "integer", "description": "Results per page, default 8, maximum 100."}, "resultOffset": {"type": "integer", "description": "Result page offset, default 0. Use nextResultOffset to continue."}, "snippetChars": {"type": "integer", "description": "Characters per snippet, default 500; 0 returns full snippets."}, "includeContent": {"type": "boolean", "description": "Also read retained complete source text, with offset/maxChars."}, "providerMaxChars": {"type": "integer", "description": "Exa requested content budget; default 50000. Increase for deeper research."}, "type": {"type": "string", "enum": ["auto", "fast", "deep"]}}}}},
    webFetch: {"type": "function", "function": {"name": "webFetch", "description": "Read web content in compact resumable pages. Returns totalChars, nextOffset, ref and truncation metadata. Use the same ref with nextOffset to read every remaining character; maxChars=0 explicitly reads all. Prefer markdown/text; request html only when source markup is needed.", "parameters": {"type": "object", "properties": {"ref": {"type": "string", "description": "Reuse returned snapshot ref to read more without repeating network requests (30-minute retention)."}, "offset": {"type": "integer", "description": "Character offset into the retained full content; default 0."}, "maxChars": {"type": "integer", "description": "Content characters per response; default 6000, 0 reads all. nextOffset is returned."}, "url": {"type": "string", "description": "HTTP(S) URL; required unless ref is supplied."}, "urls": {"type": "array", "items": {"type": "string"}, "description": "Batch URLs, optional instead of url. Paging parameters apply separately to each URL."}, "format": {"type": "string", "enum": ["markdown", "text", "html"], "description": "Default markdown: removes navigation/scripts. html retains the original source."}, "refresh": {"type": "boolean", "description": "Bypass five-minute URL cache."}, "timeoutMs": {"type": "integer", "description": "Network timeout, maximum 120000 ms."}, "maxBytes": {"type": "integer", "description": "Network response limit; default 20 MB, up to 100 MB. This does not truncate retained text."}}}}},
    offscreenRenderOCR: { type: 'function', function: { name: 'offscreenRenderOCR', description: '离屏打开指定URL（不调用外部浏览器），等待渲染后截屏并OCR提取页面文本。用于动态网页内容抓取前，必须先使用webSearch拿到准确URL。', parameters: { type: 'object', properties: { url: { type: 'string', description: '目标URL（建议来自webSearch结果）' }, waitMs: { type: 'number', description: '渲染等待毫秒数，默认10000' }, width: { type: 'number', description: '截图宽度，默认1366' }, height: { type: 'number', description: '截图高度，默认900' } }, required: ['url'] } } },
    offscreenRenderContent: { type: 'function', function: { name: 'offscreenRenderContent', description: '离屏打开指定URL并等待页面渲染后，直接提取页面已渲染内容（文本/HTML），不进行OCR。可选保存截图。', parameters: { type: 'object', properties: { url: { type: 'string', description: '目标URL（建议来自webSearch结果）' }, waitMs: { type: 'number', description: '渲染等待毫秒数，默认10000' }, width: { type: 'number', description: '渲染宽度，默认1366' }, height: { type: 'number', description: '渲染高度，默认900' }, captureScreenshot: { type: 'boolean', description: '是否保存截图（默认true）' }, includeHtml: { type: 'boolean', description: '是否返回渲染后的HTML（默认true）' } }, required: ['url'] } } },
    knowledgeBaseSearch: { type: 'function', function: { name: 'knowledgeBaseSearch', description: '搜索知识库', parameters: { type: 'object', properties: { query: { type: 'string', description: '搜索关键词' } }, required: ['query'] } } },
    knowledgeBaseAdd: { type: 'function', function: { name: 'knowledgeBaseAdd', description: '向知识库添加信息', parameters: { type: 'object', properties: { items: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, content: { type: 'string' } }, required: ['title', 'content'] }, description: '批量添加多条知识（与 title+content 单条二选一）' }, title: { type: 'string', description: '标题' }, content: { type: 'string', description: '内容' } }, required: ['title', 'content'] } } },
    knowledgeBaseDelete: { type: 'function', function: { name: 'knowledgeBaseDelete', description: '从知识库删除信息', parameters: { type: 'object', properties: { id: { type: 'string', description: '知识条目ID' } }, required: ['id'] } } },
    knowledgeBaseUpdate: { type: 'function', function: { name: 'knowledgeBaseUpdate', description: '更新知识库信息', parameters: { type: 'object', properties: { id: { type: 'string', description: '知识条目ID' }, title: { type: 'string' }, content: { type: 'string' } }, required: ['id'] } } },
    memorySearch: { type: 'function', function: { name: 'memorySearch', description: '搜索长期记忆', parameters: { type: 'object', properties: { query: { type: 'string', description: '搜索关键词' } }, required: ['query'] } } },
    memoryAdd: { type: 'function', function: { name: 'memoryAdd', description: '添加长期记忆', parameters: { type: 'object', properties: { items: { type: 'array', items: { type: 'object', properties: { content: { type: 'string' }, tags: { type: 'array', items: { type: 'string' } } }, required: ['content'] }, description: '批量添加多条长期记忆（与 content 单条二选一）' }, content: { type: 'string', description: '记忆内容' }, tags: { type: 'array', items: { type: 'string' }, description: '标签' } }, required: ['content'] } } },
    memoryDelete: { type: 'function', function: { name: 'memoryDelete', description: '删除长期记忆', parameters: { type: 'object', properties: { id: { type: 'string', description: '记忆ID' } }, required: ['id'] } } },
    memoryUpdate: { type: 'function', function: { name: 'memoryUpdate', description: '更新长期记忆', parameters: { type: 'object', properties: { id: { type: 'string', description: '记忆ID' }, content: { type: 'string' }, tags: { type: 'array', items: { type: 'string' } } }, required: ['id'] } } },
    localSearch: { type: 'function', function: { name: 'localSearch', description: '搜索本地文件和目录。严禁在磁盘根目录/用户主目录/系统目录/整个工作区根直接调用，严禁全盘通配符搜索（会导致性能崩溃）；遵循渐进式探索：先 listDirectory 看目录结构，再进入具体子目录搜索，directory 必须具体到子目录级别。', parameters: { type: 'object', properties: { searches: { type: 'array', items: { type: 'object', properties: { directory: { type: 'string' }, pattern: { type: 'string' }, options: { type: 'object' } }, required: ['directory', 'pattern'] }, description: '批量搜索：一次执行多个目录/模式组合（与 directory+pattern 二选一）' }, directory: { type: 'string', description: '搜索目录（必须是具体子目录）' }, pattern: { type: 'string', description: '搜索模式（支持通配符或正则表达式）' }, options: { type: 'object', properties: { ignoreCase: { type: 'boolean', description: '是否忽略大小写（默认true）' }, maxResults: { type: 'number', description: '最大结果数（默认200）' }, fileOnly: { type: 'boolean', description: '仅搜索文件' }, dirOnly: { type: 'boolean', description: '仅搜索目录' }, regex: { type: 'boolean', description: '使用正则表达式匹配' }, depth: { type: 'number', description: '搜索深度限制（-1表示无限制）' } }, description: '搜索选项' } }, required: ['directory', 'pattern'] } } },
    searchInFiles: { type: 'function', function: { name: 'searchInFiles', description: '在文件内容中搜索（grep风格，对标Claude Code的Grep工具）。严禁直接对磁盘根目录/用户主目录/系统目录递归搜索；请先用 listDirectory 查看目录结构，再对具体文件或小目录执行搜索。支持多文件/目录递归、文件名通配符过滤（include/exclude）、文本/正则表达式搜索、自动识别编码（utf-8/gbk/big5/shift_jis等）与换行模式（CRLF/CR/LF，已统一处理不影响行号与正则锚点），也可手动指定编码。结果按文件组织，每条匹配包含文件路径、行号、列号、匹配行文本及可选上下文行。', parameters: { type: 'object', properties: { paths: { type: 'array', items: { type: 'string' }, description: '要搜索的文件或目录路径列表（绝对路径或工作目录相对路径）。可传入多个文件或目录。' }, pattern: { type: 'string', description: '搜索模式（文本或正则表达式）' }, isRegex: { type: 'boolean', description: '是否将pattern作为正则表达式（默认false，文本搜索）' }, ignoreCase: { type: 'boolean', description: '是否忽略大小写（默认true）' }, include: { type: 'string', description: '文件名通配符（glob），多个用逗号分隔。例：*.js,*.ts 仅搜索JS和TS文件。默认搜索所有非二进制文件。' }, exclude: { type: 'string', description: '要排除的文件/目录通配符，多个用逗号分隔。例：node_modules,.git,*.min.js' }, encoding: { type: 'string', description: '手动指定文件编码（如utf-8、gbk、big5、shift_jis等）。不指定则自动检测。' }, maxResults: { type: 'number', description: '最大匹配结果数（默认500，避免超大输出）' }, contextLines: { type: 'number', description: '每个匹配项前后的上下文行数（默认0，仅返回匹配行）' }, multiline: { type: 'boolean', description: '是否允许正则跨行匹配（默认false）' } }, required: ['paths', 'pattern'] } } },
    readFile: { type: 'function', function: { name: 'readFile', description: '读取文件内容（返回带行号的内容，便于后续编辑定位）。仅适用于文本文件；严禁读取二进制文件（png/jpg/zip/exe/mp4等，会乱码污染上下文），图片内容用 OCR 工具。自动识别文件编码（chardet）与换行模式（CRLF/CR/LF），返回结果附带 encoding（编码）与 eol（换行模式）；也可手动指定编码（如utf-8、gbk、big5、shift_jis等）。', parameters: { type: 'object', properties: { paths: { type: 'array', items: { type: 'string' }, description: '批量读取多个文件路径（一次并行读取，与 path 二选一，建议≤8个）' }, path: { type: 'string', description: '文件路径（工作目录相对路径或绝对路径）' }, encoding: { type: 'string', description: '手动指定文件编码（如utf-8、gbk、big5、shift_jis等）。不指定则自动检测。' } }, required: ['path'] } } },
    editFile: { type: 'function', function: { name: 'editFile', description: '编辑文件（支持字符串替换和全量覆写两种模式）。字符串替换模式：指定 old_string（要查找的原文）和 new_string（替换文本），支持 replace_all 全局替换。全量覆写模式：仅指定 content 参数。默认自动识别并保持原文件的编码与换行模式（编辑不改动编码）；可通过 encoding/eol 参数显式指定。', parameters: { type: 'object', properties: { path: { type: 'string', description: '文件路径（工作目录相对路径或绝对路径）' }, old_string: { type: 'string', description: '要查找并替换的原文（必须与文件内容精确匹配，包括缩进和换行）' }, new_string: { type: 'string', description: '替换后的文本' }, replace_all: { type: 'boolean', description: '是否替换所有匹配项（默认false，仅替换第一个）。当old_string出现多次且未设此选项时将报错。' }, content: { type: 'string', description: '全量覆写模式：直接写入完整新内容（与old_string/new_string互斥）' }, encoding: { type: 'string', description: '手动指定文件编码（如utf-8、gbk、big5、shift_jis等）。不指定则保持原文件编码。' }, eol: { type: 'string', enum: ['lf', 'crlf', 'cr'], description: '写入时的换行模式：lf=LF（Unix）、crlf=CRLF（Windows）、cr=CR（旧Mac）。不指定则保持原文件换行模式。' } }, required: ['path'] } } },
    multiEditFile: { type: 'function', function: { name: 'multiEditFile', description: '批量编辑文件：对同一文件执行多处字符串替换。按顺序依次应用每个编辑。默认自动识别并保持原文件的编码与换行模式；可通过 encoding/eol 参数显式指定。', parameters: { type: 'object', properties: { path: { type: 'string', description: '文件路径' }, edits: { type: 'array', items: { type: 'object', properties: { old_string: { type: 'string', description: '要查找的原文' }, new_string: { type: 'string', description: '替换后的文本' }, replace_all: { type: 'boolean', description: '是否替换所有匹配项' } }, required: ['old_string', 'new_string'] }, description: '编辑列表（按顺序依次应用）' }, encoding: { type: 'string', description: '手动指定文件编码（如utf-8、gbk、big5、shift_jis等）。不指定则保持原文件编码。' }, eol: { type: 'string', enum: ['lf', 'crlf', 'cr'], description: '写入时的换行模式：lf=LF（Unix）、crlf=CRLF（Windows）、cr=CR（旧Mac）。不指定则保持原文件换行模式。' } }, required: ['path', 'edits'] } } },
    presentFile: { type: 'function', function: { name: 'presentFile', description: '文件呈递器：将工作目录中的文件以卡片形式呈递给用户，包含下载按钮。工具调用后立即返回，不阻塞Agent循环。', parameters: { type: 'object', properties: { path: { type: 'string', description: '工作目录中的文件相对路径（必须使用相对路径，禁止使用绝对路径或盘符开头的路径如C:\\或/开头）。正确示例：output/report.pdf、data/result.json；错误示例：C:\\Users\\report.pdf、/home/user/report.pdf' }, title: { type: 'string', description: '卡片标题（可选，默认为文件名）' }, description: { type: 'string', description: '文件描述（可选）' } }, required: ['path'] } } },
    readImageFile: { type: 'function', function: { name: 'readImageFile', description: '读取图片文件并将其作为图片内容直接注入上下文（仅多模态模型可用）。当模型支持视觉输入时，优先使用此工具读取图片而非OCR。图片以标准多模态格式注入，LLM可直接"看到"图片内容。', parameters: { type: 'object', properties: { path: { type: 'string', description: '图片文件的相对路径（支持 png/jpg/jpeg/gif/webp/bmp 格式）' }, description: { type: 'string', description: '对图片的描述或备注（可选，帮助模型理解图片用途）' } }, required: ['path'] } } },
    createFile: { type: 'function', function: { name: 'createFile', description: '创建新文件。默认根据文件类型与当前系统环境自动推断编码与换行模式（如 Windows 下新建 .bat/.cmd 用 GBK+CRLF 保证 cmd.exe 兼容，其余文本文件用 UTF-8 + 平台默认换行）；可通过 encoding/eol 参数显式指定。', parameters: { type: 'object', properties: { path: { type: 'string', description: '文件路径' }, content: { type: 'string', description: '文件内容' }, encoding: { type: 'string', description: '文件编码（如utf-8、gbk、big5、shift_jis等）。不指定则按文件类型与系统环境自动推断。' }, eol: { type: 'string', enum: ['lf', 'crlf', 'cr'], description: '换行模式：lf=LF（Unix）、crlf=CRLF（Windows）、cr=CR（旧Mac）。不指定则按系统环境自动推断（Windows 默认 CRLF）。' } }, required: ['path'] } } },
    getFileEncodingInfo: { type: 'function', function: { name: 'getFileEncodingInfo', description: '获取文件的编码与换行模式信息（encoding、eol、size），用于判断文件是否为 GBK/UTF-8/UTF-16 等编码，以及 CRLF/LF 换行。', parameters: { type: 'object', properties: { paths: { type: 'array', items: { type: 'string' }, description: '批量检测多个文件（与 path 二选一）' }, path: { type: 'string', description: '文件路径（工作目录相对路径或绝对路径）' } }, required: ['path'] } } },
    convertFileEncoding: { type: 'function', function: { name: 'convertFileEncoding', description: '转换文件的编码和/或换行模式（如 GBK→UTF-8、CRLF→LF）。至少指定 encoding 或 eol 之一；指定则转换，未指定则保持原值。转换后返回转换前后对比。', parameters: { type: 'object', properties: { path: { type: 'string', description: '文件路径（工作目录相对路径或绝对路径）' }, encoding: { type: 'string', description: '目标编码（如utf-8、gbk、big5、shift_jis等）' }, eol: { type: 'string', enum: ['lf', 'crlf', 'cr'], description: '目标换行模式：lf=LF（Unix）、crlf=CRLF（Windows）、cr=CR（旧Mac）' } }, required: ['path'] } } },
    deleteFile: { type: 'function', function: { name: 'deleteFile', description: '删除文件', parameters: { type: 'object', properties: { path: { type: 'string', description: '文件路径' } }, required: ['path'] } } },
    moveFile: { type: 'function', function: { name: 'moveFile', description: '移动/重命名文件', parameters: { type: 'object', properties: { source: { type: 'string', description: '源路径' }, destination: { type: 'string', description: '目标路径' } }, required: ['source', 'destination'] } } },
    copyFile: { type: 'function', function: { name: 'copyFile', description: '复制文件', parameters: { type: 'object', properties: { source: { type: 'string', description: '源路径' }, destination: { type: 'string', description: '目标路径' } }, required: ['source', 'destination'] } } },
    listDirectory: { type: 'function', function: { name: 'listDirectory', description: '列出目录内容。渐进式探索：先列当前工作目录或已知子目录，再进入具体子目录；禁止直接列磁盘根目录/用户主目录/系统目录（会阻塞并可能崩溃）。', parameters: { type: 'object', properties: { paths: { type: 'array', items: { type: 'string' }, description: '批量列出多个目录（与 path 二选一）' }, path: { type: 'string', description: '目录路径（具体子目录）' } }, required: ['path'] } } },
    makeDirectory: { type: 'function', function: { name: 'makeDirectory', description: '创建目录', parameters: { type: 'object', properties: { path: { type: 'string', description: '目录路径' } }, required: ['path'] } } },
    deleteDirectory: { type: 'function', function: { name: 'deleteDirectory', description: '删除目录', parameters: { type: 'object', properties: { path: { type: 'string', description: '目录路径' } }, required: ['path'] } } },
    runJavaScriptCode: { type: 'function', function: { name: 'runJavaScriptCode', description: '运行纯JS代码（浏览器沙箱，不支持require/fs/Buffer等Node.js API，仅适合纯计算逻辑）。严禁在此工具中使用require()，否则会报错。需要操作文件/模块时必须改用runNodeJavaScriptCode。', parameters: { type: 'object', properties: { code: { type: 'string', description: 'JavaScript代码（不能含require/fs/path等Node.js专用API）' } }, required: ['code'] } } },
    runNodeJavaScriptCode: { type: 'function', function: { name: 'runNodeJavaScriptCode', description: '运行Node.js代码（支持require/fs/path/Buffer/adm-zip等所有Node.js API，可操作文件系统，需用户确认）。凡需要require()或文件操作，必须使用此工具而非runJavaScriptCode。', parameters: { type: 'object', properties: { code: { type: 'string', description: 'Node.js代码（可使用require/fs/path等）' } }, required: ['code'] } } },
    runShellScriptCode: { type: 'function', function: { name: 'runShellScriptCode', description: '默认用于普通命令，无需终端 ID。需要立即使用结果时选 foreground；耗时任务选 background，返回 jobId 后可做其他工作。只启动一次，running=true 时用同一 jobId 查询或停止；查看退出码和实际输出。交互程序才用 PTY。', parameters: { type: 'object', properties: { script: { type: 'string', description: '新任务脚本。查询已有任务时省略。' }, cwd: { type: 'string', description: '目标目录，默认当前工作区' }, mode: { enum: ['foreground', 'background'], type: 'string' }, timeoutMs: { type: 'integer', minimum: 1, maximum: 120000, description: 'foreground 等待毫秒数；超过后返回在运行的 jobId。' }, jobId: { type: 'string', description: '上一次调用返回的任务 ID' }, action: { type: 'string', enum: ['poll', 'stop', 'list'] }, yieldMs: { type: 'integer', minimum: 0, maximum: 10000, description: '未指定 mode 时的等待毫秒数。' } } } } },
    makeTerminal: { type: 'function', function: { name: 'makeTerminal', description: '创建终端会话（pty 交互式 shell）。创建后返回 terminalId。终端具有状态和缓冲区，可与 TUI/menuconfig 等交互式程序完整交互。', parameters: { type: 'object', properties: {}, required: [] } } },
    runTerminalCommand: { type: 'function', function: { name: 'runTerminalCommand', description: '在已有交互终端中启动命令。用 makeTerminal 返回的 terminalId；运行中可发送按键或读取输出，或用 awaitTerminalCommand 查询完成状态。', parameters: { type: 'object', properties: { terminalId: { type: 'integer', minimum: 1 }, command: { type: 'string' }, yieldMs: { type: 'integer', minimum: 0, maximum: 10000, description: '返回前等待多久，默认立即返回' } }, required: ['terminalId', 'command'] } } },
    awaitTerminalCommand: { type: 'function', function: { name: 'awaitTerminalCommand', description: '等待已有交互终端的命令并返回增量输出和退出码。查询时只传 terminalId，省略 command。只在该终端空闲时传 command 启动新命令。', parameters: { type: 'object', properties: { terminalId: { type: 'integer', minimum: 1 }, command: { type: 'string' }, timeoutMs: { type: 'integer', minimum: 0, maximum: 120000, description: '最长等待时间，默认 10000 毫秒，0 立即查询' } }, required: ['terminalId'] } } },
    killTerminal: { type: 'function', function: { name: 'killTerminal', description: '关闭终端会话', parameters: { type: 'object', properties: { terminalId: { type: 'number', description: '终端ID' } }, required: ['terminalId'] } } },
    terminalReadOutput: { type: 'function', function: { name: 'terminalReadOutput', description: '读取终端当前输出。lastLines 指定只取末尾N行（如10），省略则返回全部历史。用于查看命令结果、判断TUI当前屏幕内容、检查程序是否在等待输入。', parameters: { type: 'object', properties: { terminalId: { type: 'number', description: '终端ID' }, lastLines: { type: 'number', description: '只返回末尾N行（可选，默认返回全部）' } }, required: ['terminalId'] } } },
    terminalSendInput: { type: 'function', function: { name: 'terminalSendInput', description: '向终端发送文本输入（不自动回车）。用于 TUI/menuconfig 搜索框、输入框、vi 编辑器等需要逐字符输入的场景。输入中的 \\n 会被转换为回车。', parameters: { type: 'object', properties: { terminalId: { type: 'number', description: '终端ID' }, text: { type: 'string', description: '要发送的文本（不自动追加回车）' } }, required: ['terminalId', 'text'] } } },
    terminalPressKey: { type: 'function', function: { name: 'terminalPressKey', description: '向终端发送特殊按键（Enter、Tab、Escape、方向键、功能键、Ctrl组合键等），用于操作 TUI/menuconfig/vi/nano 等键盘驱动界面。常用值：Enter、Tab、ShiftTab、Escape、Up、Down、Left、Right、Backspace、Delete、Home、End、PageUp、PageDown、Space、CtrlC、CtrlD、CtrlZ、CtrlL、CtrlW、CtrlU、CtrlR、CtrlA、CtrlE、AltEnter、F1-F12。', parameters: { type: 'object', properties: { terminalId: { type: 'number', description: '终端ID' }, key: { type: 'string', description: '按键名（Enter/Up/Down/Left/Right/Tab/Escape/CtrlC/...）' } }, required: ['terminalId', 'key'] } } },
    terminalAnswerPrompt: { type: 'function', function: { name: 'terminalAnswerPrompt', description: '回答终端的交互式提问并自动回车。用于确认对话框（Y/n）、密码输入后的回车、菜单选择等。输入 answer 后自动附加回车。', parameters: { type: 'object', properties: { terminalId: { type: 'number', description: '终端ID' }, answer: { type: 'string', description: '回答内容（如 y、n、yes、no 或自定义文本，自动附加回车）' } }, required: ['terminalId', 'answer'] } } },
    terminalListSessions: { type: 'function', function: { name: 'terminalListSessions', description: '列出所有终端会话及其状态（id、cwd、shell、最后命令、是否已退出）。', parameters: { type: 'object', properties: {}, required: [] } } },
    readClipboard: { type: 'function', function: { name: 'readClipboard', description: '读取剪贴板内容', parameters: { type: 'object', properties: {}, required: [] } } },
    writeClipboard: { type: 'function', function: { name: 'writeClipboard', description: '写入剪贴板', parameters: { type: 'object', properties: { text: { type: 'string', description: '内容' } }, required: ['text'] } } },
    takeScreenshot: { type: 'function', function: { name: 'takeScreenshot', description: '截取屏幕截图', parameters: { type: 'object', properties: {}, required: [] } } },
    extractTextFromImage: { type: 'function', function: { name: 'extractTextFromImage', description: '从图片中提取文字(OCR)', parameters: { type: 'object', properties: { imagePaths: { type: 'array', items: { type: 'string' }, description: '批量 OCR 多张图片（与 imagePath 二选一，建议≤4）' }, imagePath: { type: 'string', description: '图片路径' } }, required: ['imagePath'] } } },
    scanQRCode: { type: 'function', function: { name: 'scanQRCode', description: '扫描图片中的二维码，返回二维码包含的文本内容', parameters: { type: 'object', properties: { imagePaths: { type: 'array', items: { type: 'string' }, description: '批量扫描多张图片的二维码（与 imagePath 二选一）' }, imagePath: { type: 'string', description: '包含二维码的图片路径（PNG/JPG等）' } }, required: ['imagePath'] } } },
    generateQRCode: { type: 'function', function: { name: 'generateQRCode', description: '从文本内容生成二维码图片并保存到工作目录', parameters: { type: 'object', properties: { text: { type: 'string', description: '要编码到二维码中的文本内容（URL、文字等）' }, filename: { type: 'string', description: '输出文件名（可选，默认qrcode_时间戳.png）' } }, required: ['text'] } } },
    getSystemInfo: { type: 'function', function: { name: 'getSystemInfo', description: '获取系统信息', parameters: { type: 'object', properties: {}, required: [] } } },
    getNetworkStatus: { type: 'function', function: { name: 'getNetworkStatus', description: '获取网络状态', parameters: { type: 'object', properties: {}, required: [] } } },
    openBrowser: { type: 'function', function: { name: 'openBrowser', description: '打开浏览器访问URL', parameters: { type: 'object', properties: { url: { type: 'string', description: 'URL地址' } }, required: ['url'] } } },
    openFileExplorer: { type: 'function', function: { name: 'openFileExplorer', description: '打开文件管理器', parameters: { type: 'object', properties: { path: { type: 'string', description: '路径' } }, required: ['path'] } } },
    manageContext: { type: 'function', function: { name: 'manageContext', description: '管理上下文信息,清理不需要的内容', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['summarize', 'clear_old', 'clear_tool_results', 'keep_essential'], description: '操作类型' }, keepLast: { type: 'number', description: '保留最近N条消息' } }, required: ['action'] } } },
    autoSummarizeContext: { type: 'function', function: { name: 'autoSummarizeContext', description: '使用LLM自动总结当前上下文并覆盖', parameters: { type: 'object', properties: {}, required: [] } } },
    listSkills: { type: 'function', function: { name: 'listSkills', description: '列出所有技能，返回结果中ok字段表示是否成功，skills字段包含技能列表', parameters: { type: 'object', properties: {}, required: [] } } },
    makeSkill: { type: 'function', function: { name: 'makeSkill', description: '创建新技能，返回结果中ok字段表示是否成功。可选 license/compatibility/allowedTools/metadata/runtime/scripts。', parameters: { type: 'object', properties: { name: { type: 'string', description: '技能名称' }, description: { type: 'string', description: '技能描述' }, prompt: { type: 'string', description: '系统提示词' }, license: { type: 'string', description: '许可证（可选）' }, compatibility: { type: 'string', description: '兼容性说明（可选）' }, allowedTools: { type: 'array', items: { type: 'string' }, description: '预批准工具列表（可选）' }, metadata: { type: 'object', description: '自定义元数据键值（可选）' }, runtime: { type: 'string', description: '默认运行时（可选）' }, scripts: { type: 'array', items: { type: 'object' }, description: '脚本列表（可选）' } }, required: ['name', 'description', 'prompt'] } } },
    updateSkill: { type: 'function', function: { name: 'updateSkill', description: '更新已有技能，返回结果中ok字段表示是否成功。可选 license/compatibility/allowedTools/metadata/runtime/scripts。', parameters: { type: 'object', properties: { id: { type: 'string', description: '技能ID' }, name: { type: 'string', description: '技能名称' }, description: { type: 'string', description: '技能描述' }, prompt: { type: 'string', description: '系统提示词' }, license: { type: 'string', description: '许可证（可选）' }, compatibility: { type: 'string', description: '兼容性说明（可选）' }, allowedTools: { type: 'array', items: { type: 'string' }, description: '预批准工具列表（可选）' }, metadata: { type: 'object', description: '自定义元数据键值（可选）' }, runtime: { type: 'string', description: '默认运行时（可选）' }, scripts: { type: 'array', items: { type: 'object' }, description: '脚本列表（可选）' } }, required: ['id', 'name', 'description', 'prompt'] } } },
    runSkillScript: { type: 'function', function: { name: 'runSkillScript', description: '运行技能中的脚本。支持 .js/.mjs/.cjs/.py/.sh/.bash/.ps1/.bat。在调用前先用listSkills查看技能及scripts列表。', parameters: { type: 'object', properties: { skillId: { type: 'string', description: '技能ID（listSkills返回的id）' }, scriptName: { type: 'string', description: '脚本文件名（例如 main.py）' } }, required: ['skillId', 'scriptName'] } } },
    activateSkill: { type: 'function', function: { name: 'activateSkill', description: '激活指定技能：把技能的 prompt 注入系统上下文，后续对话都遵循该技能的指令。先调用 listSkills 查看技能列表；skillId 可传技能 id 或技能 name。', parameters: { type: 'object', properties: { skillId: { type: 'string', description: '技能 id（listSkills 返回的 id）或技能名称（name）' } }, required: ['skillId'] } } },
    deactivateSkill: { type: 'function', function: { name: 'deactivateSkill', description: '停用已激活的技能，把其 prompt 从系统上下文移除。skillId 可传技能 id 或技能 name。', parameters: { type: 'object', properties: { skillId: { type: 'string', description: '技能 id 或技能名称（name）' } }, required: ['skillId'] } } },
    initGeogebra: { type: 'function', function: { name: 'initGeogebra', description: '初始化（或切换）GeoGebra 应用，完整离线加载，无需网络。appName 可选 classic/graphing/geometry/3d/cas/scientific/notes/evaluator/suite/probability；切换 appName 会重建应用。', parameters: { type: 'object', properties: { appName: { type: 'string', enum: ['classic', 'graphing', 'geometry', '3d', 'cas', 'scientific', 'notes', 'evaluator', 'suite', 'probability'], description: '应用类型，默认 classic（含代数/几何/CAS/3D/表格/概率全视图）' }, perspective: { type: 'string', description: '视图透视字符串，如 "G"（仅图形）、"AG"（代数+图形）、"GACTS"（经典全视图），可选' }, enableCAS: { type: 'boolean', description: '是否启用 CAS 符号计算，可选' }, enable3D: { type: 'boolean', description: '是否启用 3D 视图，可选' } }, required: [] } } },
    runGeogebraCommand: { type: 'function', function: { name: 'runGeogebraCommand', description: '执行GeoGebra命令（Classic）。求解方程例：先f(x)=x^2-1，再Solve[f(x)=0]只需一个参数（方程）。求根例：Roots[f]得到点A,B,C，用x(A)提取值。⚠️必须严格使用GeoGebra官方命令语法：设置线粗用 SetLineThickness[A,5]（不是SetThickness）；设置颜色用 SetColor[A,255,0,0]；设置点样式用 SetPointStyle[A,0]；设置标签用 SetCaption[A,"P"]。命令区分大小写，参数用方括号[]包裹。', parameters: { type: 'object', properties: { command: { type: 'string', description: 'GeoGebra Classic命令（严格遵循GGB语法：SetLineThickness/SetColor/SetPointStyle等，注意Solve只取1参数，Roots返回点标签）' } }, required: ['command'] } } },
    getFunctionsFromGeogebra: { type: 'function', function: { name: 'getFunctionsFromGeogebra', description: '获取Geogebra函数列表', parameters: { type: 'object', properties: {}, required: [] } } },
    addFunctionToGeogebra: { type: 'function', function: { name: 'addFunctionToGeogebra', description: '添加函数/对象（Classic），例：f(x)=x^2-1 或 g: y=2x+1', parameters: { type: 'object', properties: { expression: { type: 'string', description: '函数表达式（Classic）' } }, required: ['expression'] } } },
    updateFunctionInGeogebra: { type: 'function', function: { name: 'updateFunctionInGeogebra', description: '更新函数（Classic），例：f(x)=x^3-1（直接重定义）', parameters: { type: 'object', properties: { name: { type: 'string', description: '函数名' }, expression: { type: 'string', description: '新表达式' } }, required: ['name', 'expression'] } } },
    deleteFunctionFromGeogebra: { type: 'function', function: { name: 'deleteFunctionFromGeogebra', description: '删除Geogebra函数', parameters: { type: 'object', properties: { name: { type: 'string', description: '函数名' } }, required: ['name'] } } },
    getCurrentGraphFromGeogebra: { type: 'function', function: { name: 'getCurrentGraphFromGeogebra', description: '获取当前Geogebra图形', parameters: { type: 'object', properties: {}, required: [] } } },
    getCurrentGraphDataFromGeogebra: { type: 'function', function: { name: 'getCurrentGraphDataFromGeogebra', description: '获取Geogebra图形数据', parameters: { type: 'object', properties: {}, required: [] } } },
    geogebraEvalCAS: { type: 'function', function: { name: 'geogebraEvalCAS', description: '把表达式传给 GeoGebra CAS 做符号计算（如 Solve/Expand/Factor/Integral 的符号解），返回字符串结果。需要 classic/cas/suite 应用；求数值解用 NSolve。', parameters: { type: 'object', properties: { command: { type: 'string', description: 'CAS 表达式，如 "Solve[x^2-1=0,x]" 或 "Expand[(x+1)^3]"' } }, required: ['command'] } } },
    geogebraGetObject: { type: 'function', function: { name: 'geogebraGetObject', description: '读取单个 GeoGebra 对象的详情：类型、值、坐标、定义、命令、可见性等。', parameters: { type: 'object', properties: { name: { type: 'string', description: '对象标签，如 "f"、"A"' } }, required: ['name'] } } },
    geogebraGetXML: { type: 'function', function: { name: 'geogebraGetXML', description: '获取当前作图的完整 GeoGebra XML 源码（可用于持久化或精确重建）。', parameters: { type: 'object', properties: {}, required: [] } } },
    geogebraSetXML: { type: 'function', function: { name: 'geogebraSetXML', description: '按 GeoGebra XML 清空并重建当前作图（相当于加载 .ggb 的内容）。', parameters: { type: 'object', properties: { xml: { type: 'string', description: 'GeoGebra construction XML 字符串' } }, required: ['xml'] } } },
    geogebraSetStyle: { type: 'function', function: { name: 'geogebraSetStyle', description: '批量修改对象样式：color（#rrggbb 或 [r,g,b]）、visible、label、caption、fixed、layer、lineStyle(0-4)、lineThickness(1-13)、pointStyle、pointSize。', parameters: { type: 'object', properties: { name: { type: 'string', description: '对象标签' }, style: { type: 'object', description: '样式对象，如 {"color":"#ff0000","lineThickness":5,"pointStyle":0,"caption":"P"}' } }, required: ['name', 'style'] } } },
    geogebraGetError: { type: 'function', function: { name: 'geogebraGetError', description: '读取上一次 GeoGebra 命令的错误信息（读取后清空）。命令执行失败时用此工具查错并修正。', parameters: { type: 'object', properties: {}, required: [] } } },
    geogebraScreenshot: { type: 'function', function: { name: 'geogebraScreenshot', description: '获取当前图形的 PNG 截图（Base64 data URI），不写文件。', parameters: { type: 'object', properties: {}, required: [] } } },
    geogebraSave: { type: 'function', function: { name: 'geogebraSave', description: '把当前作图保存为 .ggb 文件到工作目录（Base64 封装）。', parameters: { type: 'object', properties: { fileName: { type: 'string', description: '文件名，不含目录，如 "plot.ggb"' } }, required: ['fileName'] } } },
    geogebraLoad: { type: 'function', function: { name: 'geogebraLoad', description: '从本地 .ggb 文件加载作图（替换当前作图）。', parameters: { type: 'object', properties: { filePath: { type: 'string', description: '.ggb 文件的绝对路径' } }, required: ['filePath'] } } },
    geogebraGuide: { type: 'function', function: { name: 'geogebraGuide', description: '按需获取 GeoGebra 命令分类目录（basics/algebra/calculus/geometry/threed/cas/spreadsheet/statistics/transform/style/scripting），不传参数返回分类列表。不熟悉某类命令语法时先查此目录再执行。', parameters: { type: 'object', properties: { category: { type: 'string', description: '分类名，如 "calculus" 或 "geometry"' } }, required: [] } } },
    initCanvas: { type: 'function', function: { name: 'initCanvas', description: '初始化SVG画布', parameters: { type: 'object', properties: {}, required: [] } } },
    clearCanvas: { type: 'function', function: { name: 'clearCanvas', description: '清空画布所有对象', parameters: { type: 'object', properties: {}, required: [] } } },
    addCanvasObject: { type: 'function', function: { name: 'addCanvasObject', description: '添加SVG对象到画布。支持：rect(矩形)、circle(圆)、ellipse(椭圆)、line(直线)、polyline(折线)、polygon(多边形)、path(路径)、text(文本)', parameters: { type: 'object', properties: { type: { type: 'string', enum: ['rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'path', 'text'], description: 'SVG对象类型' }, id: { type: 'string', description: '对象ID（唯一标识）' }, attributes: { type: 'object', description: 'SVG属性，如{x:10,y:10,width:100,height:50,fill:"red",stroke:"black"}' } }, required: ['type', 'id', 'attributes'] } } },
    updateCanvasObject: { type: 'function', function: { name: 'updateCanvasObject', description: '更新画布对象属性', parameters: { type: 'object', properties: { id: { type: 'string', description: '对象ID' }, attributes: { type: 'object', description: '要更新的属性' } }, required: ['id', 'attributes'] } } },
    deleteCanvasObject: { type: 'function', function: { name: 'deleteCanvasObject', description: '删除画布对象', parameters: { type: 'object', properties: { id: { type: 'string', description: '对象ID' } }, required: ['id'] } } },
    exportCanvasSVG: { type: 'function', function: { name: 'exportCanvasSVG', description: '导出画布为SVG文件到工作区', parameters: { type: 'object', properties: { filename: { type: 'string', description: 'SVG文件名（默认canvas.svg）' } }, required: [] } } },
    // ---- CIPYP-CAD schemas ----
    initCipypCad: { type: 'function', function: { name: 'initCipypCad', description: '打开 CIPYP-CAD 独立子应用窗口（2D 制图 CAD，80+ 命令、DXF R2000 互导、块/标注/填充完整）。后续所有 CIPYP-CAD 工具都需要先调用本工具初始化。返回 {ok:true} 或 {ok:false,error}', parameters: { type: 'object', properties: {}, required: [] } } },
    runCipypCadCommand: { type: 'function', function: { name: 'runCipypCadCommand', description: '在 CIPYP-CAD 中执行单条命令。命令语法(类AutoCAD命令行)：\n- 基本绘图: line x1,y1 x2,y2 / polyline x1,y1 x2,y2 [x3,y3 ...] [--closed] / rect x1,y1 x2,y2 / circle cx,cy radius / arc cx,cy radius startDeg endDeg / ellipse cx,cy rx ry [rotationDeg] / text x,y "content" [height] [rotationDeg] / point x,y / spline x1,y1 x2,y2 x3,y3 ... [--closed]\n- 标注: dim|dimalign|dimlinear x1,y1 x2,y2 [offset] / dimradius cx,cy edgeX,edgeY [leaderEndX,leaderEndY] / dimdiameter cx,cy p1x,p1y [leaderEndX,leaderEndY] / dimangle vertexX,vertexY p1x,p1y p2x,p2y [offset] / dimleader startX,startY endX,endY ["text"]\n- 填充: hatch x1,y1 x2,y2 x3,y3 ... [--angle deg] [--spacing n] [--pattern NAME] (图案名见 hatchpattern list)\n- 图层: layer new NAME [color] / layer delete NAME / layer current NAME / layer color NAME COLOR / layer on|off NAME / layer lock|unlock NAME / layer list\n- 选择: select all | clear | id <id> [--add] | layer <name> | invert\n- 几何变换: move sel|all|id <id> dx,dy / rotate sel|all angleDeg [cx,cy] / scale sel|all factor [cx,cy] / mirror sel|all x1,y1 x2,y2\n- 编辑: copy sel|all|id <id> dx,dy / offset dist [side] / array rect <rows>x<cols> <rowGap>,<colGap> / array polar <count> [centerX,centerY] [fillAngle] / fillet r <radius> / chamfer d <dist1,dist2> / trim x,y / extend x,y / break x1,y1 x2,y2 / join / explode / pedit\n- 块: block define NAME [baseX,baseY] / block list / block delete NAME / insert NAME x,y [scaleX,scaleY] [rotDeg]\n- 删除/清空: delete sel | delete id <id> / clear\n- 视图: zoom factor|extents|window x1,y1 x2,y2|scale <n> / pan dx,dy / fit / grid on|off\n- 捕捉: snap on|off | snap endpoint|midpoint|center|intersection|nearest|none\n- 几何查询: dist x1,y1 x2,y2 / length [id <id>] / area x1,y1 x2,y2 x3,y3 ... / perim [id <id>] / list [id <id>] / info / bbox [id <id>] / find "text" / count / id x,y\n- DXF: dxfin (用 UI 导入按钮) / dxfout (用 文件→导出 DXF) / hatchpattern list|current|set <name> [id <id>]\n- 撤销/重做: undo / redo\n- 帮助: help [command]\n返回 {ok:true,result:{id,type,...}} 或 {ok:false,error}', parameters: { type: 'object', properties: { command: { type: 'string', description: '命令字符串, 如 "line 0,0 100,100" 或 "dimalign 0,0 100,0 0,-20"' } }, required: ['command'] } } },
    runCipypCadCommands: { type: 'function', function: { name: 'runCipypCadCommands', description: '批量执行 CIPYP-CAD 命令(原子性: 全部按顺序执行,但不会因单条失败而中止)。返回 {ok:true,results:Array}。当需要绘制多个对象时优先使用本工具以减少 IPC 开销', parameters: { type: 'object', properties: { commands: { type: 'array', items: { type: 'string' }, description: '命令字符串数组' } }, required: ['commands'] } } },
    getCipypCadState: { type: 'function', function: { name: 'getCipypCadState', description: '查询 CIPYP-CAD 当前文档状态: 对象总数、图层列表、当前图层、选中数、视图(pan/zoom)、是否已修改。返回 {ok:true,state:{...}}', parameters: { type: 'object', properties: {}, required: [] } } },
    getCadObjectList: { type: 'function', function: { name: 'getCadObjectList', description: '列出 CIPYP-CAD 图纸中所有对象的完整信息 (id/type/layer/selected/props)。返回 {ok:true,objects:Array}', parameters: { type: 'object', properties: {}, required: [] } } },
    saveCipypCadProject: { type: 'function', function: { name: 'saveCipypCadProject', description: '保存 CIPYP-CAD 工程为标准 .cipyproj 格式 (JSON)。若不指定 path 则保存到当前工作区', parameters: { type: 'object', properties: { path: { type: 'string', description: '绝对路径(可选, 默认 <工作区>/project.cipyproj)' }, filename: { type: 'string', description: '若未提供 path 则使用此文件名(默认 project.cipyproj)' } }, required: [] } } },
    loadCipypCadProject: { type: 'function', function: { name: 'loadCipypCadProject', description: '从 .cipyproj 文件加载 CIPYP-CAD 工程(替换当前图纸)', parameters: { type: 'object', properties: { path: { type: 'string', description: '工程文件绝对路径' } }, required: ['path'] } } },
    exportCipypCadDxf: { type: 'function', function: { name: 'exportCipypCadDxf', description: '导出 CIPYP-CAD 图纸为标准 DXF (AutoCAD R2000 AC1015 ASCII) 文件, 含 HEADER/TABLES/BLOCKS/ENTITIES 完整结构, 可被 AutoCAD/FreeCAD/QCAD/LibreCAD 等打开', parameters: { type: 'object', properties: { path: { type: 'string', description: '绝对路径(可选, 默认 <工作区>/export.dxf)' }, filename: { type: 'string', description: '默认 export.dxf' } }, required: [] } } },
    exportCipypCadImage: { type: 'function', function: { name: 'exportCipypCadImage', description: '导出 CIPYP-CAD 图纸为 PNG 或 SVG 图片', parameters: { type: 'object', properties: { format: { type: 'string', enum: ['png', 'svg'], description: '图片格式(默认png)' }, path: { type: 'string', description: '绝对路径(可选, 默认 <工作区>/export.<ext>)' }, filename: { type: 'string', description: '若未提供 path 则使用此文件名' } }, required: [] } } },
    importCipypCadDxf: { type: 'function', function: { name: 'importCipypCadDxf', description: '弹出系统文件选择对话框导入外部 DXF 文件到 CIPYP-CAD (支持 R12/R2000+, 自动创建图层/ACI颜色映射/INSERT块引用展开)。支持的实体: LINE/CIRCLE/ARC/ELLIPSE/POINT/TEXT/MTEXT/LWPOLYLINE/POLYLINE/HATCH/DIMENSION/INSERT。返回 {ok:true,imported:N,layers:[新建图层名]} 或 {ok:false,error}', parameters: { type: 'object', properties: {}, required: [] } } },
    getCipypCadHatchPatterns: { type: 'function', function: { name: 'getCipypCadHatchPatterns', description: '列出 CIPYP-CAD 内置所有填充图案 (15种: ansi31-38/cross/dot/grid/solid/horizontal/vertical)。返回 {ok:true,patterns:[{name,description,lines:Array}]}。调用 hatch --pattern NAME 前可先查询确认图案名', parameters: { type: 'object', properties: {}, required: [] } } },
    closeCipypCad: { type: 'function', function: { name: 'closeCipypCad', description: '关闭 CIPYP-CAD 窗口（若有未保存修改，会自动保存到最近一次保存/加载的路径，或回退到 userData/recovery/ 目录）', parameters: { type: 'object', properties: {}, required: [] } } },
    // ---- CIBYP-PCB-EDA schemas ----
    initPcbEda: { type: 'function', function: { name: 'initPcbEda', description: '打开 CIBYP-PCB-EDA 独立子应用窗口（原理图编辑器 + PCB 布局布线 + 3D 预览 + Gerber 生产文件导出）。后续所有 PCB-EDA 工具都需要先调用本工具初始化。标准流程：initPcbEda → pcbNewProject → 原理图(pcbSchAddSymbol/pcbSchAddWire/pcbSchAddLabel/pcbSchAnnotate → pcbRunERC) → pcbSchSync → 布局(功能分区，翻面后用 pcbSetView 检查) → pcbSetDesignRules → 布线(F.Cu 横向、B.Cu 纵向，换层用 pcbAddVia) → pcbAddCopperPour 铺 GND → pcbAddSilkscreen → pcbRunDRC 清零 → pcbExportGerber → pcbSaveProject。坐标直接使用 pcbSchAddSymbol/pcbAddComponent 返回值中的 pins/pads 全局坐标，不要自行换算。返回 {ok:true} 或 {ok:false,error}', parameters: { type: 'object', properties: {}, required: [] } } },
    closePcbEda: { type: 'function', function: { name: 'closePcbEda', description: '关闭 CIBYP-PCB-EDA 窗口（若有未保存修改，会自动保存到最近一次保存/加载的路径，或回退到 userData/recovery/ 目录）', parameters: { type: 'object', properties: {}, required: [] } } },
    pcbNewProject: { type: 'function', function: { name: 'pcbNewProject', description: '新建 PCB 工程（重置当前工程）。返回 {ok:true}', parameters: { type: 'object', properties: { name: { type: 'string', description: '工程名' }, width: { type: 'number', description: '板宽 mm (默认100)' }, height: { type: 'number', description: '板高 mm (默认80)' }, layers: { type: 'number', description: '铜层数 1-16 (默认2)' } }, required: ['name'] } } },
    pcbSetDesignRules: { type: 'function', function: { name: 'pcbSetDesignRules', description: '设置 PCB 设计规则（DRC 依据），全部参数可选，仅更新传入项。返回 {ok:true}', parameters: { type: 'object', properties: { minClearance: { type: 'number', description: '最小铜间距 mm (默认0.2)' }, minTraceWidth: { type: 'number', description: '最小线宽 mm (默认0.15)' }, minViaDrill: { type: 'number', description: '最小过孔钻孔 mm (默认0.3)' }, minViaDiameter: { type: 'number', description: '最小过孔外径 mm (默认0.6)' }, minAnnularRing: { type: 'number', description: '最小环宽 mm (默认0.13)' }, minHoleToHole: { type: 'number', description: '最小孔间距 mm (默认0.25)' }, copperToBoardEdge: { type: 'number', description: '铜到板边最小距离 mm (默认0.3)' }, solderMaskExpansion: { type: 'number', description: '阻焊膨胀 mm (默认0.05)' }, pasteExpansion: { type: 'number', description: '钢网膨胀/收缩 mm (默认0)' }, defaultTraceWidth: { type: 'number', description: '默认线宽 mm (默认0.25)' }, defaultViaDrill: { type: 'number', description: '默认过孔钻孔 mm (默认0.3)' }, defaultViaDiameter: { type: 'number', description: '默认过孔外径 mm (默认0.6)' }, zoneClearance: { type: 'number', description: '铺铜默认避让 mm (默认0.3)' }, zoneThermalWidth: { type: 'number', description: '热焊盘辐条宽 mm (默认0.25)' } }, required: [] } } },
    pcbSetStackup: { type: 'function', function: { name: 'pcbSetStackup', description: '设置层叠结构。返回 {ok:true}', parameters: { type: 'object', properties: { copperLayers: { type: 'number', description: '铜层数 1-16' }, boardThickness: { type: 'number', description: '板厚 mm (默认1.6)' }, material: { type: 'string', description: '基材 (默认FR4)' } }, required: [] } } },
    pcbSetOutline: { type: 'function', function: { name: 'pcbSetOutline', description: '设置板框轮廓（多边形，mm）。返回 {ok:true}', parameters: { type: 'object', properties: { points: { type: 'array', items: { type: 'string' }, description: '顶点数组 "x,y"，至少3个，如 ["0,0","80,0","80,60","0,60"]' } }, required: ['points'] } } },
    pcbSchAddSymbol: { type: 'function', function: { name: 'pcbSchAddSymbol', description: '原理图放置元件符号。返回 {ok:true,ref,x,y,rot,pins:[{num,name,x,y}]}（pins 为每个引脚的全局坐标，已含 rot/mirror 变换，画 wire 时直接用）。原理图坐标建议用 2.54 的整数倍', parameters: { type: 'object', properties: { lib: { type: 'string', enum: ['R', 'C', 'C_Polar', 'L', 'D', 'LED', 'Zener', 'Q_NPN', 'Q_PNP', 'NMOS', 'OPAMP', 'XTAL', 'FUSE', 'SW', 'SW_PUSH', 'SPK', 'ANT', 'BAT', 'TP', 'POT', 'IC', 'CONN'], description: '符号类型' }, ref: { type: 'string', description: '位号(可选,自动分配)' }, value: { type: 'string', description: '元件值(如 10k, 100nF)' }, footprint: { type: 'string', description: 'PCB 封装名(可选,默认按符号推荐, 见 pcbAddComponent 枚举)' }, x: { type: 'number', description: 'X mm' }, y: { type: 'number', description: 'Y mm' }, rot: { type: 'number', description: '旋转角度 (默认0)' }, pins: { type: 'number', description: '仅 CONN: 针数 (默认4)' }, left: { type: 'array', items: { type: 'string' }, description: '仅 IC: 左侧引脚名数组' }, right: { type: 'array', items: { type: 'string' }, description: '仅 IC: 右侧引脚名数组' } }, required: ['lib', 'x', 'y'] } } },
    pcbSchAddWire: { type: 'function', function: { name: 'pcbSchAddWire', description: '原理图绘制导线（折线）。返回 {ok:true}', parameters: { type: 'object', properties: { points: { type: 'array', items: { type: 'string' }, description: '顶点数组 "x,y"，至少2个' } }, required: ['points'] } } },
    pcbSchAddLabel: { type: 'function', function: { name: 'pcbSchAddLabel', description: '原理图放置网络标签（同名标签自动属于同一网络）。返回 {ok:true}', parameters: { type: 'object', properties: { text: { type: 'string', description: '网络名(如 VCC, SDA, NET1)' }, x: { type: 'number' }, y: { type: 'number' } }, required: ['text', 'x', 'y'] } } },
    pcbSchAddPower: { type: 'function', function: { name: 'pcbSchAddPower', description: '原理图放置电源符号（同名电源自动同网络）。返回 {ok:true}', parameters: { type: 'object', properties: { ptype: { type: 'string', description: '电源类型: GND/VCC/+5V/+3V3/+12V/-12V/AGND 或自定义名' }, x: { type: 'number' }, y: { type: 'number' } }, required: ['ptype', 'x', 'y'] } } },
    pcbSchAnnotate: { type: 'function', function: { name: 'pcbSchAnnotate', description: '原理图自动标注所有未编号元件的位号。返回 {ok:true,annotated}', parameters: { type: 'object', properties: {}, required: [] } } },
    pcbSchSync: { type: 'function', function: { name: 'pcbSchSync', description: '原理图同步到 PCB：按原理图生成/更新 PCB 元件与焊盘网络（布局布线前必须执行）。返回 {ok:true,created,updated,nets}', parameters: { type: 'object', properties: {}, required: [] } } },
    pcbRunERC: { type: 'function', function: { name: 'pcbRunERC', description: '原理图电气规则检查：未连接引脚/位号重复/缺失封装/单引脚网络。返回 {ok:true,count,errors}', parameters: { type: 'object', properties: {}, required: [] } } },
    pcbAddComponent: { type: 'function', function: { name: 'pcbAddComponent', description: 'PCB 直接放置元件（不经过原理图时）。返回 {ok:true,ref,x,y,rot,side,pads:[{num,x,y,w,h,net,side}]}（pads 为每个焊盘的全局坐标，已含 rot/side 镜像变换，画 trace 时直接用）', parameters: { type: 'object', properties: { footprint: { type: 'string', enum: ['R_0201', 'R_0402', 'R_0603', 'R_0805', 'R_1206', 'R_2512', 'C_0402', 'C_0603', 'C_0805', 'C_1206', 'L_0603', 'L_0805', 'LED_0603', 'LED_0805', 'D_SOD123', 'CHIP_CUSTOM', 'SOT23-3', 'SOT23-5', 'SOT23-6', 'SOT223', 'SOIC-8', 'SOIC-14', 'SOIC-16', 'TSSOP-8', 'TSSOP-16', 'TSSOP-20', 'SOIC_CUSTOM', 'QFP-32', 'QFP-44', 'QFP-48', 'QFP-64', 'QFP-100', 'QFP_CUSTOM', 'QFN-16', 'QFN-32', 'QFN-48', 'QFN_CUSTOM', 'DIP-8', 'DIP-14', 'DIP-16', 'DIP-20', 'DIP-28', 'DIP-40', 'DIP_CUSTOM', 'HDR-1x4', 'HDR-1x6', 'HDR-1x8', 'HDR-1x10', 'HDR-2x3', 'HDR-2x5', 'HDR-2x10', 'HDR_CUSTOM', 'TBLOCK-2', 'TBLOCK-3', 'TBLOCK-4', 'TBLOCK_CUSTOM', 'USB-C-16', 'CAP-RADIAL-5', 'CAP-RADIAL-6.3', 'CAP-RADIAL-8', 'CAP-RADIAL-10', 'CAP_CUSTOM', 'AXIAL-10.16', 'AXIAL-7.62', 'AXIAL-15.24', 'XTAL-HC49', 'XTAL-3225', 'LED-3mm', 'LED-5mm', 'BUTTON-6x6', 'POT-3296', 'BUZZER-12', 'BAT-CR2032', 'MOUNT-M2', 'MOUNT-M3', 'MOUNT-M4', 'MOUNT-NPTH-M3', 'TP-SMD', 'TP-TH'], description: '封装名。CUSTOM 系列需配合 params 全参数' }, ref: { type: 'string', description: '位号(如 R1, U2)' }, value: { type: 'string', description: '元件值' }, x: { type: 'number', description: 'X mm' }, y: { type: 'number', description: 'Y mm' }, rot: { type: 'number', description: '旋转角 (默认0)' }, side: { type: 'string', enum: ['F', 'B'], description: '顶层F/底层B (默认F)' }, params: { type: 'object', description: 'CUSTOM 封装全参数: CHIP_CUSTOM{size,padW,padH,gap} SOIC_CUSTOM{pins,pitch,padW,padL,rowDist} QFP_CUSTOM{pins,pitch,body,padW,padL} QFN_CUSTOM{pins,pitch,body,epad,epadSize} DIP_CUSTOM{pins,pitch,rowPitch,holeD,padD} HDR_CUSTOM{pins,rows,pitch,holeD,padD} TBLOCK_CUSTOM{pins,pitch,holeD,padD} CAP_CUSTOM{bodyD,pitch,holeD,padD}' } }, required: ['footprint', 'ref', 'x', 'y'] } } },
    pcbMoveComponent: { type: 'function', function: { name: 'pcbMoveComponent', description: '移动元件到指定坐标。返回 {ok:true}', parameters: { type: 'object', properties: { ref: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' } }, required: ['ref', 'x', 'y'] } } },
    pcbRotateComponent: { type: 'function', function: { name: 'pcbRotateComponent', description: '设置元件旋转角。返回 {ok:true}', parameters: { type: 'object', properties: { ref: { type: 'string' }, rot: { type: 'number', description: '角度 0/90/180/270 或任意' } }, required: ['ref', 'rot'] } } },
    pcbDeleteComponent: { type: 'function', function: { name: 'pcbDeleteComponent', description: '删除元件。返回 {ok:true}', parameters: { type: 'object', properties: { ref: { type: 'string' } }, required: ['ref'] } } },
    pcbListComponents: { type: 'function', function: { name: 'pcbListComponents', description: '列出 PCB 所有元件（位号/值/封装/坐标/焊盘网络）。返回 {ok:true,components}', parameters: { type: 'object', properties: {}, required: [] } } },
    pcbSetPadNet: { type: 'function', function: { name: 'pcbSetPadNet', description: '设置元件某焊盘的网络（空字符串表示断开）。返回 {ok:true}', parameters: { type: 'object', properties: { ref: { type: 'string' }, pad: { type: 'string', description: '焊盘号(如 "1")' }, net: { type: 'string', description: '网络名' } }, required: ['ref', 'pad', 'net'] } } },
    pcbRouteTrace: { type: 'function', function: { name: 'pcbRouteTrace', description: 'PCB 手动布线（折线）。返回 {ok:true,id}', parameters: { type: 'object', properties: { net: { type: 'string', description: '网络名' }, layer: { type: 'string', description: '铜层: F.Cu/B.Cu/In1.Cu... (默认F.Cu)' }, width: { type: 'number', description: '线宽 mm (默认设计规则默认线宽)' }, points: { type: 'array', items: { type: 'string' }, description: '路径点数组 "x,y"，至少2个，建议45°折线' } }, required: ['net', 'points'] } } },
    pcbAddVia: { type: 'function', function: { name: 'pcbAddVia', description: '放置过孔。返回 {ok:true,id}', parameters: { type: 'object', properties: { net: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' }, drill: { type: 'number', description: '钻孔 mm (默认0.3)' }, diameter: { type: 'number', description: '外径 mm (默认0.6)' } }, required: ['net', 'x', 'y'] } } },
    pcbAddCopperPour: { type: 'function', function: { name: 'pcbAddCopperPour', description: '添加铺铜区域（自动避让异网+热焊盘连接同网，Gerber 用 LP 负片工艺输出）。返回 {ok:true,id}', parameters: { type: 'object', properties: { net: { type: 'string', description: '网络名(如 GND)' }, layer: { type: 'string', description: '铜层 (默认F.Cu)' }, points: { type: 'array', items: { type: 'string' }, description: '多边形顶点 "x,y"，至少3个' }, clearance: { type: 'number', description: '避让间距 mm (默认0.3)' }, thermalWidth: { type: 'number', description: '热焊盘辐条宽 mm (默认0.25)' } }, required: ['net', 'points'] } } },
    pcbAddSilkscreen: { type: 'function', function: { name: 'pcbAddSilkscreen', description: '添加丝印图形。返回 {ok:true}', parameters: { type: 'object', properties: { kind: { type: 'string', enum: ['line', 'rect', 'circle', 'text'], description: '类型' }, side: { type: 'string', enum: ['F', 'B'], description: '面(默认F)' }, x1: { type: 'number' }, y1: { type: 'number' }, x2: { type: 'number', description: 'line/rect 需要' }, y2: { type: 'number', description: 'line/rect 需要' }, r: { type: 'number', description: 'circle 半径' }, text: { type: 'string', description: 'text 内容(仅ASCII)' }, size: { type: 'number', description: 'text 字高 mm (默认1.2)' } }, required: ['kind', 'x1', 'y1'] } } },
    pcbRunDRC: { type: 'function', function: { name: 'pcbRunDRC', description: '运行 PCB 设计规则检查：铜间距/线宽/孔径/环宽/板边距/未布线网络。返回 {ok:true,count,errors:[{severity,type,message,x,y}]}', parameters: { type: 'object', properties: {}, required: [] } } },
    pcbAutoroute: { type: 'function', function: { name: 'pcbAutoroute', description: '自动布线（A* 网格布线器，顺序布各网络，失败网络返回列表可手动处理）。返回 {ok:true,routed,failed,failedNets}', parameters: { type: 'object', properties: { nets: { type: 'array', items: { type: 'string' }, description: '仅布指定网络(可选,默认全部未布网络)' }, traceWidth: { type: 'number', description: '线宽 mm (默认设计规则默认线宽)' }, clearance: { type: 'number', description: '间距 mm (默认设计规则最小间距)' } }, required: [] } } },
    pcbGetBoardInfo: { type: 'function', function: { name: 'pcbGetBoardInfo', description: '获取板子统计信息（元件/焊盘/走线/过孔/网络/未布线数/层叠/设计规则）。返回 {ok:true,...}', parameters: { type: 'object', properties: {}, required: [] } } },
    pcbListLibrary: { type: 'function', function: { name: 'pcbListLibrary', description: '列出可用封装库或原理图符号库。返回 {ok:true,items}', parameters: { type: 'object', properties: { type: { type: 'string', enum: ['footprint', 'symbol'], description: '库类型(默认footprint)' } }, required: [] } } },
    pcbSaveProject: { type: 'function', function: { name: 'pcbSaveProject', description: '保存 PCB 工程。单文件 .cipypcb（原理图+PCB一体）或多文件工程（.cibypcbproj 清单 + 每图纸/板一文件）', parameters: { type: 'object', properties: { path: { type: 'string', description: '绝对路径(可选,默认 <工作区>/<name>.cipypcb)' }, filename: { type: 'string', description: '若未提供 path 则使用此文件名' }, multi: { type: 'boolean', description: 'true=多文件工程(清单+分文件), false=单文件(默认)' } }, required: [] } } },
    pcbLoadProject: { type: 'function', function: { name: 'pcbLoadProject', description: '加载 PCB 工程（.cipypcb/.cibypcbproj），也可直接加载 .kicad_pcb/.net/.csv 作为导入', parameters: { type: 'object', properties: { path: { type: 'string', description: '工程文件绝对路径' } }, required: ['path'] } } },
    pcbImportFile: { type: 'function', function: { name: 'pcbImportFile', description: '导入其他 EDA 文件：KiCad 工程(.kicad_pcb)、KiCad 网表(.net)、CSV 网表(ref,pad,net)。导入 KiCad 工程会替换当前 PCB；导入网表会合并元件与网络。返回 {ok:true,type,...}', parameters: { type: 'object', properties: { path: { type: 'string', description: '文件绝对路径' } }, required: ['path'] } } },
    pcbExportGerber: { type: 'function', function: { name: 'pcbExportGerber', description: '导出完整 Gerber 生产文件包：全部铜层(RS-274X)+阻焊+丝印+钢网+板框+PTH/NPTH 钻孔(Excellon)+IPC-D-356 测试网表+PnP+BOM。文件命名兼容嘉立创/JLCPCB。返回 {ok:true,count,zipPath|paths}', parameters: { type: 'object', properties: { dir: { type: 'string', description: '导出目录(可选,默认 <工作区>/gerber_<时间戳>)' }, zip: { type: 'boolean', description: '是否打包为 zip (默认true)' }, naming: { type: 'string', enum: ['jlc', 'protel'], description: '命名风格(默认jlc)' }, tentedVias: { type: 'boolean', description: '过孔盖油(默认false=开窗)' } }, required: [] } } },
    pcbExportFile: { type: 'function', function: { name: 'pcbExportFile', description: '导出单一文件：KiCad 工程/网表/SVG/PNG/3D 模型/贴片坐标/BOM。返回 {ok:true,path}', parameters: { type: 'object', properties: { kind: { type: 'string', enum: ['kicad', 'netlist-kicad', 'netlist-csv', 'svg-pcb', 'svg-sch', 'png-pcb', 'png-3d', 'obj', 'pnp', 'bom'], description: '导出类型: kicad=.kicad_pcb工程; netlist-kicad=KiCad网表; netlist-csv=CSV网表; svg-pcb/svg-sch=2D矢量预览; png-pcb/png-3d=位图预览; obj=3D模型(OBJ+MTL); pnp=贴片坐标; bom=物料清单' }, path: { type: 'string', description: '绝对路径(可选,默认 <工作区>/<name>.<ext>)' }, filename: { type: 'string', description: '若未提供 path 则使用此文件名' } }, required: ['kind'] } } },
    // ---- 双面板设计工具集 schemas ----
    pcbSetView: { type: 'function', function: { name: 'pcbSetView', description: '切换 PCB 视图方向（双面板看反面）。对应 KiCad V+B / Altium B 快捷键。从底层看时 X 轴镜像，方便检查底层元件布局与丝印。返回 {ok:true,view:"top"|"bottom"}', parameters: { type: 'object', properties: { side: { type: 'string', enum: ['top', 'bottom', 'toggle'], description: 'top=从顶层看(默认); bottom=从底层看; toggle=切换' } }, required: ['side'] } } },
    pcbGetView: { type: 'function', function: { name: 'pcbGetView', description: '获取当前 PCB 视图方向。返回 {ok:true,view:"top"|"bottom"}', parameters: { type: 'object', properties: {}, required: [] } } },
    pcbFlipComponent: { type: 'function', function: { name: 'pcbFlipComponent', description: '翻转元件到另一面（F↔B，对应 KiCad F 快捷键）。SMD 焊盘层归属自动切换（F.Cu ↔ B.Cu），THT 焊盘仍属所有铜层。元件位置 X 坐标自动镜像（板中心对称）。返回 {ok:true,ref,side}', parameters: { type: 'object', properties: { ref: { type: 'string', description: '元件位号(如 R1, U2)' } }, required: ['ref'] } } },
    pcbSetComponentSide: { type: 'function', function: { name: 'pcbSetComponentSide', description: '直接设置元件所在面（比 flip 更明确）。返回 {ok:true,ref,side}', parameters: { type: 'object', properties: { ref: { type: 'string' }, side: { type: 'string', enum: ['F', 'B'], description: 'F=顶层, B=底层' } }, required: ['ref', 'side'] } } },
    pcbRouteSingle: { type: 'function', function: { name: 'pcbRouteSingle', description: '单网络自动布线（A* 算法 + 45° 优化 + 可选 rip-up & reroute）。从 fromPt 到 toPt 在指定层布线，可自动换层插入过孔。返回 {ok:true,traces,vias} 或 {ok:false,error}', parameters: { type: 'object', properties: { net: { type: 'string', description: '网络名(如 GND, SDA)' }, fromPt: { type: 'string', description: '起点 "x,y" (mm)' }, toPt: { type: 'string', description: '终点 "x,y" (mm)' }, preferLayers: { type: 'array', items: { type: 'string' }, description: '偏好铜层(如 ["F.Cu","B.Cu"]), 偏好层代价低' }, allowDiagonal: { type: 'boolean', description: '是否允许45°斜线(默认true, false=仅正交)' }, width: { type: 'number', description: '线宽 mm (默认设计规则默认线宽)' }, clearance: { type: 'number', description: '间距 mm (默认设计规则最小间距)' }, grid: { type: 'number', description: '网格 mm (默认0.5)' } }, required: ['net', 'fromPt', 'toPt'] } } },
    pcbClearRoutes: { type: 'function', function: { name: 'pcbClearRoutes', description: '清除所有走线和过孔。可指定仅清除某个网络。返回 {ok:true,removedTraces,removedVias}', parameters: { type: 'object', properties: { net: { type: 'string', description: '可选: 仅清除该网络的走线/过孔' } }, required: [] } } },
    pcbSetLayerVisibility: { type: 'function', function: { name: 'pcbSetLayerVisibility', description: '设置层可见性。层 ID: F.Cu/B.Cu/In1.Cu.../F.Mask/B.Mask/F.Silk/B.Silk/F.Paste/B.Paste/Dwgs.User/Cmts.User/Edge.Cuts。返回 {ok:true,layer,visible}', parameters: { type: 'object', properties: { layer: { type: 'string', description: '层 ID' }, visible: { type: 'boolean', description: 'true=显示, false=隐藏' } }, required: ['layer', 'visible'] } } },
    pcbGetLayerVisibility: { type: 'function', function: { name: 'pcbGetLayerVisibility', description: '获取所有层的可见性与当前激活层。返回 {ok:true,visibility,active}', parameters: { type: 'object', properties: {}, required: [] } } },
    pcbSetActiveLayer: { type: 'function', function: { name: 'pcbSetActiveLayer', description: '设置当前激活层（影响后续手动布线/放置过孔默认所在层）。返回 {ok:true,active}', parameters: { type: 'object', properties: { layer: { type: 'string', description: '层 ID (如 F.Cu, B.Cu)' } }, required: ['layer'] } } },
    pcbGetDesignFlowGuide: { type: 'function', function: { name: 'pcbGetDesignFlowGuide', description: '获取双面板设计流程指引（参考 IPC-2221 工业标准 10 阶段）。返回 {ok:true,flow:{stages:[{phase,title,detail}]}}', parameters: { type: 'object', properties: {}, required: [] } } },
    pcbRunDrcIncremental: { type: 'function', function: { name: 'pcbRunDrcIncremental', description: '增量 DRC：仅重算与 changedIds 相关对象的违规检查，比全量 DRC 快 5-50 倍。返回 {ok:true,all,added,removed,summary,totalCount}。changedIds 格式: ["comp:R1","trace:tr_abc","via:via_xyz","silk:slk_1","net:GND","board","rules"]。"board"/"rules"/空 → 全量重算', parameters: { type: 'object', properties: { changedIds: { type: 'array', items: { type: 'string' }, description: '变更对象 ID 列表，如 ["comp:R1","trace:tr_abc"]。空或包含 "board"/"rules" 触发全量重算' } }, required: ['changedIds'] } } },
    pcbSetLiveDrc: { type: 'function', function: { name: 'pcbSetLiveDrc', description: '开关实时增量 DRC。开启后每次 pcb 工具调用（comp add/move/rot/flip、trace/via/zone/silk 等）返回值中自动带 drcDelta 字段（added/removed/summary），表示本次操作新增/消除了哪些违规。默认开启。返回 {ok:true,liveDrc}', parameters: { type: 'object', properties: { on: { type: 'boolean', description: 'true=开启, false=关闭' } }, required: ['on'] } } },
    pcbGetDrcDelta: { type: 'function', function: { name: 'pcbGetDrcDelta', description: '获取最近一次 DRC 增量结果。返回 {ok:true,delta:{added,removed,summary}}', parameters: { type: 'object', properties: {}, required: [] } } },
    pcbUndo: { type: 'function', function: { name: 'pcbUndo', description: '撤销上一步 PCB 操作（最多 120 步历史）。返回 {ok:true,done}', parameters: { type: 'object', properties: {}, required: [] } } },
    pcbRedo: { type: 'function', function: { name: 'pcbRedo', description: '重做 PCB 操作（与 pcbUndo 配对）。返回 {ok:true,done}', parameters: { type: 'object', properties: {}, required: [] } } },
    runPcbEdaCommand: { type: 'function', function: { name: 'runPcbEdaCommand', description: '在 PCB-EDA 中执行单条命令（高级兜底，优先使用专用工具）。命令: new/board/rules/stackup/comp/net/trace/via/zone/silk/sch/drc/erc/autoroute/clear/del/mode/fit/undo/redo/state/help/flow/view/layer。例: "comp add R_0805 R1 20 20"、"trace GND F.Cu 0.3 10,10 30,10 30,25"、"view bottom"、"comp flip R1"、"drc inc comp:R1 trace:tr_abc"。返回 {ok:true} 或 {ok:false,error}', parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } } },
    runPcbEdaCommands: { type: 'function', function: { name: 'runPcbEdaCommands', description: '批量执行多条 PCB-EDA 命令（顺序执行，单条失败不中止）。返回 {ok:true,results:Array}', parameters: { type: 'object', properties: { commands: { type: 'array', items: { type: 'string' }, description: '命令字符串数组' } }, required: ['commands'] } } },
    askQuestions: { type: 'function', function: { name: 'askQuestions', description: '向用户提出问题收集信息，支持单选/多选/自由输入。需要同时了解用户多个偏好/选择/信息时（需求确认、偏好收集、多选调查、初始化问卷等）必须优先使用本工具，而不是在回复中逐条文字提问；只有单个简单问题且无需选项时才用文字。返回{ok:true,answers:Array}', parameters: { type: 'object', properties: { questions: { type: 'array', items: { type: 'object', properties: { question: { type: 'string', description: '问题文本' }, options: { type: 'array', items: { type: 'string' }, description: '选项列表(可选,留空则为自由输入)' }, multiSelect: { type: 'boolean', description: '是否多选(仅当有options时有效)' } }, required: ['question'] }, description: '问题列表' } }, required: ['questions'] } } },
    eslintLint: { type: 'function', function: { name: 'eslintLint', description: '对当前 Code 模式工作区执行 ESLint 静态代码诊断。返回所有支持文件（JS/TS/JSX/TSX/Vue/Svelte 等）中的错误、警告与提示信息，包含文件路径、行号、列号、严重性、规则 ID 与消息。当用户报告代码有 bug、询问代码质量、要求重构或修复 lint 报错时优先调用本工具获取全量诊断；修复完成后重新调用本工具验证。返回 {ok, summary:{total,errors,warnings,infos,fileCount,scannedFiles}, results:[{filePath,file,line,column,severity,message,ruleId}], error?}。', parameters: { type: 'object', properties: { files: { type: 'array', items: { type: 'string' }, description: '可选：仅诊断指定的文件列表（绝对路径或相对工作区路径）。不传则扫描整个工作区。' }, maxFiles: { type: 'number', description: '可选：单次扫描文件数上限（默认 500）' } }, required: [] } } },
    eslintLintFile: { type: 'function', function: { name: 'eslintLintFile', description: '对单个文件执行 ESLint 诊断（用于打开文件后实时检查或聚焦修复某文件的 lint 问题）。返回 {ok, summary, results, error?}。', parameters: { type: 'object', properties: { paths: { type: 'array', items: { type: 'string' }, description: '批量诊断多个文件（与 path 二选一）' }, path: { type: 'string', description: '要诊断的文件路径（绝对路径或工作区相对路径）' } }, required: ['path'] } } },
    downloadFile: { type: 'function', function: { name: 'downloadFile', description: '异步下载文件到指定目录（基于 aria2，多线程+断点续传）。立即返回 gid（下载任务 ID），不阻塞后续操作。可用 getDownloadStatus 查询进度。支持 HTTP/HTTPS/FTP/BT/磁力链接。dir 可指定下载目录（默认工作目录，须为已存在的绝对路径；如需保存到其他位置请先创建目录再传入）。返回 {ok:true,gid,dir} 或 {ok:false,error}', parameters: { type: 'object', properties: { url: { type: 'string', description: '下载链接（支持 HTTP/HTTPS/FTP/磁力/magnet）' }, dir: { type: 'string', description: '下载目录绝对路径(可选,默认工作目录)' }, filename: { type: 'string', description: '保存的文件名(可选,默认从URL提取)' }, headers: { type: 'object', description: '自定义请求头键值对(可选)' }, split: { type: 'number', description: '分片数(默认5,大文件建议增大以加速)' }, maxConnections: { type: 'number', description: '每服务器最大连接数(默认5,1-16)' }, minSplitSize: { type: 'string', description: '最小分片大小(默认1M,如"2M","512K")' }, timeout: { type: 'number', description: '下载超时秒数(默认60)' }, connectTimeout: { type: 'number', description: '连接超时秒数(默认60)' }, maxRetries: { type: 'number', description: '最大重试次数(默认5,0表示无限)' }, retryWait: { type: 'number', description: '重试间隔秒数(默认0)' }, userAgent: { type: 'string', description: '自定义User-Agent(可选)' }, referer: { type: 'string', description: '自定义Referer(可选)' } }, required: ['url'] } } },
    getDownloadStatus: { type: 'function', function: { name: 'getDownloadStatus', description: '查询下载任务状态。可查单个任务(gid)或列出所有任务(不传gid)。返回 {ok, status|items}，状态含 progress/speed/totalLength/completedLength。状态值: active(下载中)/waiting(等待)/paused(已暂停)/complete(已完成)/error(错误)/removed(已取消)', parameters: { type: 'object', properties: { gid: { type: 'string', description: '下载任务ID(可选,不传则列出所有任务)' } }, required: [] } } },
    pauseDownload: { type: 'function', function: { name: 'pauseDownload', description: '暂停指定下载任务。返回 {ok:true} 或 {ok:false,error}', parameters: { type: 'object', properties: { gid: { type: 'string', description: '下载任务ID' }, force: { type: 'boolean', description: '是否强制暂停(不等待服务器响应,默认false)' } }, required: ['gid'] } } },
    resumeDownload: { type: 'function', function: { name: 'resumeDownload', description: '恢复暂停的下载任务。返回 {ok:true} 或 {ok:false,error}', parameters: { type: 'object', properties: { gid: { type: 'string', description: '下载任务ID' } }, required: ['gid'] } } },
    cancelDownload: { type: 'function', function: { name: 'cancelDownload', description: '取消下载任务并删除已下载的部分文件。返回 {ok:true} 或 {ok:false,error}', parameters: { type: 'object', properties: { gid: { type: 'string', description: '下载任务ID' }, force: { type: 'boolean', description: '是否强制取消(默认true)' } }, required: ['gid'] } } },
    inviteGame: { type: 'function', function: { name: 'inviteGame', description: '邀请用户玩游戏。游戏类型：flyingFlower(飞花令,诗词接龙)、sanguosha(三国杀,卡牌策略)、undercover(谁是卧底,推理游戏)、idiom(成语接龙,四字成语首尾相接)、guessCharacter(是否猜人物,通过是/否提问猜出人物)。会向用户展示一张游戏邀请卡片，用户可以接受或忽略，并指定AI参与人数。', parameters: { type: 'object', properties: { game: { type: 'string', enum: ['flyingFlower', 'sanguosha', 'undercover', 'idiom', 'guessCharacter'], description: '游戏类型' }, message: { type: 'string', description: '邀请语（显示在邀请卡片上）' }, suggestedAgents: { type: 'number', description: '建议的AI Agent参与人数(用户可调整)' } }, required: ['game'] } } },
    mcpListTools: { type: 'function', function: { name: 'mcpListTools', description: '列出并刷新所有已连接MCP服务器的工具。刷新后MCP工具会作为独立工具可直接调用（mcp__serverName__toolName格式）。', parameters: { type: 'object', properties: { serverName: { type: 'string', description: '可选,指定MCP服务器名称,不传则列出所有' } }, required: [] } } },
    // ---- 扩充网络工具 schemas ----
    httpRequest: { type: 'function', function: { name: 'httpRequest', description: '发送自定义HTTP/HTTPS请求。支持GET/POST/PUT/PATCH/DELETE/HEAD/OPTIONS等所有方法，可设请求头、请求体、超时。响应包含状态码、响应头和响应体。', parameters: { type: 'object', properties: { requests: { type: 'array', items: { type: 'object', properties: { url: { type: 'string' }, method: { type: 'string' }, headers: { type: 'object' }, body: { type: 'string' } }, required: ['url'] }, description: '批量 HTTP 请求：一次并行发送多个请求（与 url 单请求二选一）' }, url: { type: 'string', description: '请求URL' }, method: { type: 'string', description: 'HTTP方法(默认GET)', enum: ['GET','POST','PUT','PATCH','DELETE','HEAD','OPTIONS'] }, headers: { type: 'object', description: '请求头键值对' }, body: { type: 'string', description: '请求体(字符串或JSON字符串)' }, timeout: { type: 'number', description: '超时毫秒数(默认30000)' }, encoding: { type: 'string', description: '响应编码(默认utf8, 可选base64)' }, followRedirects: { type: 'boolean', description: '是否跟随重定向(默认true)' } }, required: ['url'] } } },
    httpFormPost: { type: 'function', function: { name: 'httpFormPost', description: '发送application/x-www-form-urlencoded或multipart/form-data表单请求', parameters: { type: 'object', properties: { url: { type: 'string', description: '请求URL' }, fields: { type: 'object', description: '表单字段键值对' }, files: { type: 'array', items: { type: 'object', properties: { fieldName: { type: 'string' }, filePath: { type: 'string' }, fileName: { type: 'string' } }, required: ['fieldName','filePath'] }, description: '要上传的文件列表(可选)' }, headers: { type: 'object', description: '额外请求头' } }, required: ['url','fields'] } } },
    dnsLookup: { type: 'function', function: { name: 'dnsLookup', description: 'DNS域名解析，返回A/AAAA/MX/TXT/NS/CNAME等记录', parameters: { type: 'object', properties: { hostnames: { type: 'array', items: { type: 'string' }, description: '批量解析多个域名（与 hostname 二选一，rrtype 对全部生效）' }, hostname: { type: 'string', description: '要解析的域名' }, rrtype: { type: 'string', description: '记录类型(默认A)', enum: ['A','AAAA','MX','TXT','NS','CNAME','SOA','SRV','ANY'] } }, required: ['hostname'] } } },
    ping: { type: 'function', function: { name: 'ping', description: 'Ping目标主机，返回延迟和可达性', parameters: { type: 'object', properties: { host: { type: 'string', description: '主机名或IP' }, count: { type: 'number', description: 'ping次数(默认4)' } }, required: ['host'] } } },
    urlShorten: { type: 'function', function: { name: 'urlShorten', description: '展开短链接/分析URL重定向链', parameters: { type: 'object', properties: { url: { type: 'string', description: '短链接URL' } }, required: ['url'] } } },
    urlEncodeDecode: { type: 'function', function: { name: 'urlEncodeDecode', description: 'URL编码/解码以及Base64编码/解码', parameters: { type: 'object', properties: { input: { type: 'string', description: '输入字符串' }, operation: { type: 'string', enum: ['urlEncode','urlDecode','base64Encode','base64Decode'], description: '操作类型' } }, required: ['input','operation'] } } },
    checkSSLCert: { type: 'function', function: { name: 'checkSSLCert', description: '获取网站HTTPS/SSL证书详情(颁发者、有效期、SAN等)', parameters: { type: 'object', properties: { hostnames: { type: 'array', items: { type: 'string' }, description: '批量检查多个域名的证书（与 hostname 二选一）' }, hostname: { type: 'string', description: '主机名(不含https://)' }, port: { type: 'number', description: '端口(默认443)' } }, required: ['hostname'] } } },
    traceroute: { type: 'function', function: { name: 'traceroute', description: '路由追踪(tracert)，显示到目标主机的跳数、延迟', parameters: { type: 'object', properties: { host: { type: 'string', description: '目标主机' } }, required: ['host'] } } },
    portScan: { type: 'function', function: { name: 'portScan', description: '扫描目标主机的指定端口范围，返回开放端口列表', parameters: { type: 'object', properties: { host: { type: 'string', description: '目标主机' }, ports: { type: 'string', description: '端口范围(如 80,443,8000-8100)' }, timeout: { type: 'number', description: '每端口超时ms(默认2000)' } }, required: ['host','ports'] } } },
    // Serial Port
    serialListPorts: { type: 'function', function: { name: 'serialListPorts', description: '列出系统所有可用串口（COM端口）及其详细信息', parameters: { type: 'object', properties: {}, required: [] } } },
    serialOpenPort: { type: 'function', function: { name: 'serialOpenPort', description: '打开指定串口并建立连接。成功后可用serialWritePort/serialReadPort读写数据。', parameters: { type: 'object', properties: { path: { type: 'string', description: '串口路径(如COM3、/dev/ttyUSB0)' }, baudRate: { type: 'number', description: '波特率(默认9600)' }, dataBits: { type: 'number', enum: [5, 6, 7, 8], description: '数据位(默认8)' }, stopBits: { type: 'number', enum: [1, 1.5, 2], description: '停止位(默认1)' }, parity: { type: 'string', enum: ['none', 'even', 'odd', 'mark', 'space'], description: '校验位(默认none)' } }, required: ['path'] } } },
    serialWritePort: { type: 'function', function: { name: 'serialWritePort', description: '向已打开的串口写入数据', parameters: { type: 'object', properties: { path: { type: 'string', description: '串口路径' }, data: { type: 'string', description: '要写入的文本数据' }, encoding: { type: 'string', enum: ['utf8', 'ascii', 'hex', 'base64'], description: '编码格式(默认utf8)' } }, required: ['path', 'data'] } } },
    serialReadPort: { type: 'function', function: { name: 'serialReadPort', description: '读取已打开串口缓冲区中的数据。返回自上次读取以来接收到的所有数据。', parameters: { type: 'object', properties: { path: { type: 'string', description: '串口路径' }, timeout: { type: 'number', description: '等待数据的超时毫秒数(默认1000)' }, encoding: { type: 'string', enum: ['utf8', 'ascii', 'hex', 'base64'], description: '返回数据的编码(默认utf8)' } }, required: ['path'] } } },
    serialClosePort: { type: 'function', function: { name: 'serialClosePort', description: '关闭已打开的串口连接', parameters: { type: 'object', properties: { path: { type: 'string', description: '串口路径' } }, required: ['path'] } } },
    serialSetSignals: { type: 'function', function: { name: 'serialSetSignals', description: '设置串口控制信号(DTR/RTS)，可用于复位开发板等', parameters: { type: 'object', properties: { path: { type: 'string', description: '串口路径' }, dtr: { type: 'boolean', description: '设置DTR信号' }, rts: { type: 'boolean', description: '设置RTS信号' }, brk: { type: 'boolean', description: '设置BREAK信号' } }, required: ['path'] } } },
    // Office 硬解（低层 XML/容器操作，仅特殊需求使用：提取文稿对象、VBA恶意软件识别、去水印、底层XML修复）
    officeHardUnpack: { type: 'function', function: { name: 'officeHardUnpack', description: '【Office 硬解】将Office文件(.docx/.xlsx/.pptx/.odt/.ods/.odp)解压到工作区目录，以便直接操作内部XML。仅用于提取文稿内嵌对象、VBA恶意软件识别、去水印等特殊需求；常规读写/生成请用 Office-Word、数据表格、PPT Maker 工具。', parameters: { type: 'object', properties: { path: { type: 'string', description: 'Office文件路径' } }, required: ['path'] } } },
    officeHardList: { type: 'function', function: { name: 'officeHardList', description: '【Office 硬解】列出Office解压目录的全部内部文件结构', parameters: { type: 'object', properties: { dir: { type: 'string', description: '解压后的目录路径' } }, required: ['dir'] } } },
    officeHardReadFile: { type: 'function', function: { name: 'officeHardReadFile', description: '【Office 硬解】读取Office解压目录中的内部文件(XML/rels/vba等)', parameters: { type: 'object', properties: { path: { type: 'string', description: '内部文件的完整路径' } }, required: ['path'] } } },
    officeHardWriteFile: { type: 'function', function: { name: 'officeHardWriteFile', description: '【Office 硬解】写入/覆盖Office解压目录中的内部文件', parameters: { type: 'object', properties: { path: { type: 'string', description: '内部文件的完整路径' }, content: { type: 'string', description: '新的文件内容' } }, required: ['path', 'content'] } } },
    officeHardRepack: { type: 'function', function: { name: 'officeHardRepack', description: '【Office 硬解】将解压目录重新打包为Office文件。输出路径默认覆盖原文件，也可指定新路径。', parameters: { type: 'object', properties: { dir: { type: 'string', description: '解压后的目录路径' }, outputPath: { type: 'string', description: '输出文件路径(可选,默认覆盖原文件)' } }, required: ['dir'] } } },
    officeHardGetSlideTexts: { type: 'function', function: { name: 'officeHardGetSlideTexts', description: '【Office 硬解】从已解压的PPTX中提取指定幻灯片XML里的所有文字节点，返回{index,text}数组。仅用于必须保持原格式的底层改写。', parameters: { type: 'object', properties: { dir: { type: 'string', description: '解压后的目录路径' }, slideFile: { type: 'string', description: '幻灯片文件相对路径，如 ppt/slides/slide1.xml' } }, required: ['dir', 'slideFile'] } } },
    officeHardSetSlideTexts: { type: 'function', function: { name: 'officeHardSetSlideTexts', description: '【Office 硬解】将改写后的文字写回指定幻灯片XML（与officeHardGetSlideTexts配套）。translations为{index,text}数组。', parameters: { type: 'object', properties: { dir: { type: 'string', description: '解压后的目录路径' }, slideFile: { type: 'string', description: '幻灯片文件相对路径' }, translations: { type: 'array', items: { type: 'object', properties: { index: { type: 'number' }, text: { type: 'string' } }, required: ['index', 'text'] }, description: '处理结果列表' } }, required: ['dir', 'slideFile', 'translations'] } } },
    officeHardWordApplyTexts: { type: 'function', function: { name: 'officeHardWordApplyTexts', description: '【Office 硬解】按run索引覆写Word文档文字，保持原有字体与段落格式。仅用于必须原位保留格式的场景。', parameters: { type: 'object', properties: { pathOrDir: { type: 'string', description: '文档路径或解压目录' }, updates: { type: 'array', items: { type: 'object', properties: { index: { type: 'number' }, text: { type: 'string' } }, required: ['index', 'text'] }, description: '要覆写的文本索引与新文本' } }, required: ['pathOrDir', 'updates'] } } },
    // Office-Word（正规库）
    wordExtractText: { type: 'function', function: { name: 'wordExtractText', description: '用mammoth（成熟Word解析库）提取 .docx 纯文本，用officeparser提取 .odt 纯文本。返回带段落的纯文本，不破坏表格顺序。', parameters: { type: 'object', properties: { path: { type: 'string', description: '.docx/.odt 文件路径' }, format: { type: 'string', enum: ['text', 'html'], description: '返回格式：text=纯文本(默认)，html=转换后的HTML' } }, required: ['path'] } } },
    wordCreate: { type: 'function', function: { name: 'wordCreate', description: '用docx库按结构化JSON生成新的.docx文档：支持标题/段落/表格/列表/图片/页码/页眉。生成结果保存到工作目录。严禁用 runNodeJavaScriptCode 手写 OOXML 或解包 ZIP 拼 XML 来生成 Word。', parameters: { type: 'object', properties: { outputPath: { type: 'string', description: '输出文件名或相对路径（如 report.docx）' }, title: { type: 'string', description: '文档标题（可选，写入元数据）' }, author: { type: 'string', description: '作者（可选）' }, blocks: { type: 'array', items: { type: 'object', description: '内容块：{type:"heading",level:1,text} / {type:"paragraph",text,bold} / {type:"bullets",items:[]} / {type:"table",headers:[],rows:[[]]} / {type:"image",path} / {type:"pageBreak"}' }, description: '按顺序排列的内容块' } }, required: ['outputPath', 'blocks'] } } },
    wordFillTemplate: { type: 'function', function: { name: 'wordFillTemplate', description: '用docxtemplater按占位符 {{KEY}} 填充.docx模板并另存为新文档。占位符即使被Word拆分到多个run也能正确替换，保留全部格式。', parameters: { type: 'object', properties: { templatePath: { type: 'string', description: '模板.docx路径' }, outputPath: { type: 'string', description: '输出.docx路径' }, data: { type: 'object', description: '键值映射，如 {"NAME":"张三","items":["a","b"]}' } }, required: ['templatePath', 'outputPath', 'data'] } } },
    wordGetMetadata: { type: 'function', function: { name: 'wordGetMetadata', description: '读取Word文档元数据（标题/作者/创建时间/修改时间/页数等）', parameters: { type: 'object', properties: { path: { type: 'string', description: '.docx/.odt 文件路径' } }, required: ['path'] } } },
    wordListStyles: { type: 'function', function: { name: 'wordListStyles', description: '读取Word文档的样式列表（样式ID/名称/类型），用于了解模板可用样式。', parameters: { type: 'object', properties: { path: { type: 'string', description: '.docx/.odt 文件路径' } }, required: ['path'] } } },
    // PPT Maker
    pptMakerCreate: { type: 'function', function: { name: 'pptMakerCreate', description: '生成图文并茂的专业PPT演示文稿(.pptx)，支持图片(多种格式)、视频、音频等媒体插入。视觉风格自动跟随应用主题（强调色+深浅色模式）。支持版式：cover封面/agenda目录/section章节/content要点(可配图分栏)/twocolumn双栏/table表格/chart图表(bar/column/line/area/pie/doughnut)/stats数据卡/quote引用/comparison对比/timeline时间线/media媒体页(视频/音频)/gallery图片画廊/end结束页。文件path用工作区相对路径；视频建议mp4/m4v/mov，音频建议mp3/m4a/wav，可先用 ffmpeg 工具转成兼容格式。', parameters: { type: 'object', properties: { title: { type: 'string', description: '演示文稿标题（同时作为默认文件名）' }, subtitle: { type: 'string', description: '副标题' }, author: { type: 'string', description: '作者' }, theme: { type: 'string', enum: ['modern', 'corporate', 'gradient', 'minimal', 'tech', 'warm'], description: '风格：modern/corporate/gradient/minimal/tech/warm（默认modern）' }, filename: { type: 'string', description: '输出文件名（默认用标题，自动加.pptx）' }, slides: { type: 'array', description: '幻灯片定义数组，每项含type与对应字段', items: { type: 'object', properties: { type: { type: 'string', enum: ['cover', 'agenda', 'section', 'content', 'twocolumn', 'table', 'chart', 'stats', 'quote', 'comparison', 'timeline', 'media', 'gallery', 'end'], description: '版式类型' }, title: { type: 'string' }, subtitle: { type: 'string' }, bullets: { type: 'array', items: { type: 'string' } }, items: { type: 'array', items: { type: 'string' } }, imagePath: { type: 'string', description: '单张图片（相对工作区路径）' }, imagePaths: { type: 'array', items: { type: 'string' }, description: '多张图片（相对工作区路径）' }, images: { type: 'array', items: { type: 'object', properties: { path: { type: 'string', description: '图片路径' }, caption: { type: 'string', description: '图注(可选)' } }, required: ['path'] }, description: 'gallery 版式用：图片列表' }, media: { type: 'object', properties: { kind: { type: 'string', enum: ['video', 'audio'], description: '媒体类型' }, path: { type: 'string', description: '媒体文件相对路径' }, cover: { type: 'string', description: '视频封面图相对路径(可选)' }, autoplay: { type: 'boolean', description: '是否自动播放(默认false)' } }, required: ['kind', 'path'], description: 'media 版式用：单个视频/音频' }, mediaItems: { type: 'array', items: { type: 'object', properties: { kind: { type: 'string', enum: ['video', 'audio'] }, path: { type: 'string' }, cover: { type: 'string' }, autoplay: { type: 'boolean' } }, required: ['kind', 'path'] }, description: 'media 版式用：多个媒体（网格布局）' }, layout: { type: 'string' }, columns: { type: 'array' }, table: { type: 'object' }, chart: { type: 'object' }, stats: { type: 'array' }, quote: { type: 'string' }, left: { type: 'object' }, right: { type: 'object' }, events: { type: 'array' }, notes: { type: 'string' } } } } }, required: ['title', 'slides'] } } },
    // ---- FFmpeg 媒体工具集 schemas ----
    ffmpegInfo: { type: 'function', function: { name: 'ffmpegInfo', description: '获取音视频文件的详细信息（时长、分辨率、帧率、编码、码率、音频流等）。input 为工作区相对路径或绝对路径。', parameters: { type: 'object', properties: { input: { type: 'string', description: '输入文件（单文件）' } }, required: ['input'] } } },
    ffmpegTranscode: { type: 'function', function: { name: 'ffmpegTranscode', description: '转码/转换媒体格式与编码。input 单文件；output 可选（默认生成在输入同目录）。', parameters: { type: 'object', properties: { input: { type: 'string' }, output: { type: 'string', description: '输出文件路径(可选)' }, videoCodec: { type: 'string', enum: ['h264', 'h265', 'vp9', 'mpeg4', 'copy'] }, audioCodec: { type: 'string', enum: ['aac', 'mp3', 'opus', 'flac', 'copy', 'none'] }, videoBitrate: { type: 'string', description: '如 2000k' }, audioBitrate: { type: 'string', description: '如 128k' }, fps: { type: 'number' }, width: { type: 'number' }, height: { type: 'number' } }, required: ['input'] } } },
    ffmpegCompress: { type: 'function', function: { name: 'ffmpegCompress', description: '压缩视频体积。crf 越小画质越高体积越大(0-51，默认28)；scaleWidth 可选按宽度缩放。', parameters: { type: 'object', properties: { input: { type: 'string' }, output: { type: 'string' }, crf: { type: 'number', minimum: 0, maximum: 51 }, preset: { type: 'string', enum: ['ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow'] }, scaleWidth: { type: 'number' }, audioBitrate: { type: 'string' } }, required: ['input'] } } },
    ffmpegTrim: { type: 'function', function: { name: 'ffmpegTrim', description: '截取媒体时间段。start/duration/end 可用秒数或 HH:MM:SS；duration 与 end 二选一。', parameters: { type: 'object', properties: { input: { type: 'string' }, output: { type: 'string' }, start: { type: ['string', 'number'] }, duration: { type: ['string', 'number'] }, end: { type: ['string', 'number'] } }, required: ['input'] } } },
    ffmpegCrop: { type: 'function', function: { name: 'ffmpegCrop', description: '裁剪画面区域（x/y 左上角坐标，width/height 目标尺寸，像素）。', parameters: { type: 'object', properties: { input: { type: 'string' }, output: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' }, width: { type: 'number' }, height: { type: 'number' } }, required: ['input', 'width', 'height'] } } },
    ffmpegResize: { type: 'function', function: { name: 'ffmpegResize', description: '调整分辨率。width/height 至少一个；keepAspect=true 时保持比例加黑边。', parameters: { type: 'object', properties: { input: { type: 'string' }, output: { type: 'string' }, width: { type: 'number' }, height: { type: 'number' }, keepAspect: { type: 'boolean' } }, required: ['input'] } } },
    ffmpegRotate: { type: 'function', function: { name: 'ffmpegRotate', description: '旋转视频（90/180/270 度）。', parameters: { type: 'object', properties: { input: { type: 'string' }, output: { type: 'string' }, angle: { type: 'number', enum: [90, 180, 270] } }, required: ['input', 'angle'] } } },
    ffmpegExtractAudio: { type: 'function', function: { name: 'ffmpegExtractAudio', description: '从视频提取音频轨道，输出格式 mp3/aac/wav/flac/opus/m4a。', parameters: { type: 'object', properties: { input: { type: 'string' }, output: { type: 'string' }, format: { type: 'string', enum: ['mp3', 'aac', 'wav', 'flac', 'opus', 'm4a'] }, bitrate: { type: 'string' }, sampleRate: { type: 'number' }, channels: { type: 'number' } }, required: ['input'] } } },
    ffmpegRemoveAudio: { type: 'function', function: { name: 'ffmpegRemoveAudio', description: '去除视频音轨（静音视频）。', parameters: { type: 'object', properties: { input: { type: 'string' }, output: { type: 'string' } }, required: ['input'] } } },
    ffmpegExtractFrame: { type: 'function', function: { name: 'ffmpegExtractFrame', description: '从视频截取单帧图片（可用作封面/缩略图）。time 秒数或 HH:MM:SS，默认 0。', parameters: { type: 'object', properties: { input: { type: 'string' }, output: { type: 'string' }, time: { type: ['string', 'number'] }, format: { type: 'string', enum: ['jpg', 'png'] }, width: { type: 'number' }, quality: { type: 'number' } }, required: ['input'] } } },
    ffmpegExtractFrames: { type: 'function', function: { name: 'ffmpegExtractFrames', description: '批量抽帧为图片序列。count(总帧数) 与 intervalSec(每N秒一帧) 二选一；输出到 outputDir，文件名 pattern 如 frame_%04d.jpg。', parameters: { type: 'object', properties: { input: { type: 'string' }, outputDir: { type: 'string' }, outputPattern: { type: 'string' }, count: { type: 'number' }, intervalSec: { type: 'number' }, width: { type: 'number' } }, required: ['input'] } } },
    ffmpegToGif: { type: 'function', function: { name: 'ffmpegToGif', description: '视频转 GIF 动图。fps 默认10，width 默认480。', parameters: { type: 'object', properties: { input: { type: 'string' }, output: { type: 'string' }, fps: { type: 'number' }, width: { type: 'number' } }, required: ['input'] } } },
    ffmpegConcat: { type: 'function', function: { name: 'ffmpegConcat', description: '按顺序拼接多个视频文件（重编码为 h264+aac）。inputs 为多文件数组。', parameters: { type: 'object', properties: { inputs: { type: 'array', items: { type: 'string' }, description: '视频文件数组（多选，按数组顺序拼接）' }, output: { type: 'string', description: '输出文件（必填）' } }, required: ['inputs', 'output'] } } },
    ffmpegMux: { type: 'function', function: { name: 'ffmpegMux', description: '把音频合并进视频（替换音轨或追加音轨）。video/audio 各为单文件。', parameters: { type: 'object', properties: { video: { type: 'string' }, audio: { type: 'string' }, output: { type: 'string' }, audioCodec: { type: 'string', enum: ['aac', 'mp3', 'copy'] }, replaceAudio: { type: 'boolean' } }, required: ['video', 'audio'] } } },
    ffmpegVolume: { type: 'function', function: { name: 'ffmpegVolume', description: '调整音量。factor 为倍数（1=原音量，0.5=减半，2=加倍）。', parameters: { type: 'object', properties: { input: { type: 'string' }, output: { type: 'string' }, factor: { type: 'number' } }, required: ['input'] } } },
    ffmpegSpeed: { type: 'function', function: { name: 'ffmpegSpeed', description: '视频/音频变速。speed 为倍数（0.5=慢速一半，2=快速两倍）；preservePitch=true 变速不变调。', parameters: { type: 'object', properties: { input: { type: 'string' }, output: { type: 'string' }, speed: { type: 'number' }, preservePitch: { type: 'boolean' } }, required: ['input', 'speed'] } } },
    ffmpegWatermark: { type: 'function', function: { name: 'ffmpegWatermark', description: '给视频添加水印：图片水印(image)或文字水印(text)，二者至少一个。position：topLeft/topRight/bottomLeft/bottomRight/center。', parameters: { type: 'object', properties: { input: { type: 'string' }, output: { type: 'string' }, image: { type: 'string', description: '水印图片（PNG 支持透明）' }, text: { type: 'string', description: '水印文字' }, position: { type: 'string', enum: ['topLeft', 'topRight', 'bottomLeft', 'bottomRight', 'center'] }, opacity: { type: 'number' }, margin: { type: 'number' }, fontSize: { type: 'number' }, color: { type: 'string', description: '文字颜色如 white/red/000000' }, fontFile: { type: 'string', description: '字体文件路径(可选)' } }, required: ['input'] } } },
    ffmpegAddSubtitle: { type: 'function', function: { name: 'ffmpegAddSubtitle', description: '把字幕烧录进视频（硬字幕）。subtitle 支持 srt/ass/ssa/vtt/sub。', parameters: { type: 'object', properties: { input: { type: 'string' }, subtitle: { type: 'string' }, output: { type: 'string' }, forceStyle: { type: 'string', description: 'ASS 样式覆盖(可选)' } }, required: ['input', 'subtitle'] } } },
    ffmpegSlideshow: { type: 'function', function: { name: 'ffmpegSlideshow', description: '把多张图片做成带背景音乐的幻灯片视频。images 多文件数组；audio 可选；durationPerImage 每张展示秒数。', parameters: { type: 'object', properties: { images: { type: 'array', items: { type: 'string' }, description: '图片数组（多选，按顺序）' }, output: { type: 'string', description: '输出视频（必填）' }, durationPerImage: { type: 'number' }, fps: { type: 'number' }, width: { type: 'number' }, height: { type: 'number' }, audio: { type: 'string', description: '背景音乐(可选)' }, loopAudio: { type: 'boolean', description: '音乐循环播放(默认true)' } }, required: ['images', 'output'] } } },
    ffmpegAudioMerge: { type: 'function', function: { name: 'ffmpegAudioMerge', description: '把多个音频文件按顺序拼接成一个。inputs 多文件数组。', parameters: { type: 'object', properties: { inputs: { type: 'array', items: { type: 'string' }, description: '音频文件数组（多选）' }, output: { type: 'string' }, format: { type: 'string', enum: ['mp3', 'wav', 'm4a', 'flac'] } }, required: ['inputs'] } } },
    ffmpegRunCommand: { type: 'function', function: { name: 'ffmpegRunCommand', description: '执行任意 FFmpeg 命令（自由兜底工具）。args 为 ffmpeg 参数数组（不含 ffmpeg 本身），如 ["-i","input.mp4","-c:v","libx264","out.mp4"]；inputs 可选声明涉及的输入文件（用于工作区相对路径解析）。敏感操作，需用户确认。', parameters: { type: 'object', properties: { args: { type: 'array', items: { type: 'string' }, description: 'ffmpeg 参数数组' }, inputs: { type: 'array', items: { type: 'string' }, description: '涉及的输入文件(可选，多选)' }, timeoutSec: { type: 'number', description: '超时秒数(默认600, 上限1800)' } }, required: ['args'] } } },
    // ---- Spreadsheet ----
    initSpreadsheet: { type: 'function', function: { name: 'initSpreadsheet', description: '打开数据表格侧栏面板。处理表格数据/数据集分析/数据可视化时应优先使用此工具，而非拆解Office文件。支持公式计算（SUM/AVERAGE/COUNT/MAX/MIN/IF/VLOOKUP等60+函数）、单元格格式设置、CSV导入导出、排序等功能。', parameters: { type: 'object', properties: { title: { type: 'string', description: '表格标题(可选)' } }, required: [] } } },
    spreadsheetSetCells: { type: 'function', function: { name: 'spreadsheetSetCells', description: '批量设置单元格的值或公式。值可以是文本、数字或以=开头的公式（如 =SUM(A1:A10)、=IF(A1>0,"正","负")）。', parameters: { type: 'object', properties: { entries: { type: 'array', items: { type: 'object', properties: { addr: { type: 'string', description: '单元格地址(如A1、B3)' }, value: { type: 'string', description: '值或公式(公式以=开头)' } }, required: ['addr', 'value'] }, description: '要设置的单元格列表' } }, required: ['entries'] } } },
    spreadsheetGetCells: { type: 'function', function: { name: 'spreadsheetGetCells', description: '读取指定范围内所有单元格的值、公式和格式', parameters: { type: 'object', properties: { range: { type: 'string', description: '单元格范围(如A1:C10)' } }, required: ['range'] } } },
    spreadsheetSetCellFormat: { type: 'function', function: { name: 'spreadsheetSetCellFormat', description: '设置单个单元格的格式', parameters: { type: 'object', properties: { addr: { type: 'string', description: '单元格地址' }, format: { type: 'object', properties: { bold: { type: 'boolean', description: '粗体' }, italic: { type: 'boolean', description: '斜体' }, color: { type: 'string', description: '文字颜色(CSS颜色值)' }, bg: { type: 'string', description: '背景颜色' }, align: { type: 'string', enum: ['left', 'center', 'right'], description: '对齐方式' }, fontSize: { type: 'number', description: '字号(px)' } }, description: '格式属性' } }, required: ['addr', 'format'] } } },
    spreadsheetSetRangeFormat: { type: 'function', function: { name: 'spreadsheetSetRangeFormat', description: '批量设置范围内所有单元格的格式', parameters: { type: 'object', properties: { range: { type: 'string', description: '范围(如A1:D1)' }, format: { type: 'object', properties: { bold: { type: 'boolean' }, italic: { type: 'boolean' }, color: { type: 'string' }, bg: { type: 'string' }, align: { type: 'string', enum: ['left', 'center', 'right'] }, fontSize: { type: 'number' } } } }, required: ['range', 'format'] } } },
    spreadsheetClearCells: { type: 'function', function: { name: 'spreadsheetClearCells', description: '清空单元格。提供range则清空该范围，不提供则清空全部。', parameters: { type: 'object', properties: { range: { type: 'string', description: '要清空的范围(可选，如A1:C10)' } }, required: [] } } },
    spreadsheetInsertRows: { type: 'function', function: { name: 'spreadsheetInsertRows', description: '在指定行号处插入新行，现有行下移', parameters: { type: 'object', properties: { rowNum: { type: 'number', description: '在此行号前插入' }, count: { type: 'number', description: '插入行数(默认1)' } }, required: ['rowNum'] } } },
    spreadsheetDeleteRows: { type: 'function', function: { name: 'spreadsheetDeleteRows', description: '删除指定行', parameters: { type: 'object', properties: { rowNum: { type: 'number', description: '起始行号' }, count: { type: 'number', description: '删除行数(默认1)' } }, required: ['rowNum'] } } },
    spreadsheetInsertCols: { type: 'function', function: { name: 'spreadsheetInsertCols', description: '在指定列前插入新列，现有列右移', parameters: { type: 'object', properties: { colLetter: { type: 'string', description: '在此列前插入(如B)' }, count: { type: 'number', description: '插入列数(默认1)' } }, required: ['colLetter'] } } },
    spreadsheetDeleteCols: { type: 'function', function: { name: 'spreadsheetDeleteCols', description: '删除指定列', parameters: { type: 'object', properties: { colLetter: { type: 'string', description: '起始列(如C)' }, count: { type: 'number', description: '删除列数(默认1)' } }, required: ['colLetter'] } } },
    spreadsheetSortRange: { type: 'function', function: { name: 'spreadsheetSortRange', description: '按指定列对范围内的数据排序', parameters: { type: 'object', properties: { range: { type: 'string', description: '要排序的范围(如A1:D20)' }, colLetter: { type: 'string', description: '排序依据的列(如B)' }, ascending: { type: 'boolean', description: '升序排列(默认true)' } }, required: ['range', 'colLetter'] } } },
    spreadsheetGetData: { type: 'function', function: { name: 'spreadsheetGetData', description: '获取当前表格的所有非空数据，包含标题、使用范围和所有单元格', parameters: { type: 'object', properties: {}, required: [] } } },
    spreadsheetExportCSV: { type: 'function', function: { name: 'spreadsheetExportCSV', description: '将当前表格数据导出为CSV格式文本', parameters: { type: 'object', properties: {}, required: [] } } },
    spreadsheetImportCSV: { type: 'function', function: { name: 'spreadsheetImportCSV', description: '从CSV文本导入数据到表格', parameters: { type: 'object', properties: { csv: { type: 'string', description: 'CSV格式文本' }, startAddr: { type: 'string', description: '起始单元格(默认A1)' } }, required: ['csv'] } } },
    spreadsheetImportFile: { type: 'function', function: { name: 'spreadsheetImportFile', description: '从磁盘文件导入表格数据，支持.xlsx(Excel)、.ods(LibreOffice)、.csv格式。导入后自动打开表格面板并显示数据。', parameters: { type: 'object', properties: { filePath: { type: 'string', description: '要导入的表格文件路径(.xlsx/.ods/.csv)' } }, required: ['filePath'] } } },
    spreadsheetExportFile: { type: 'function', function: { name: 'spreadsheetExportFile', description: '将当前表格数据导出到磁盘文件，支持.xlsx(Excel)、.ods(LibreOffice)、.csv格式。根据文件扩展名自动选择格式。', parameters: { type: 'object', properties: { filePath: { type: 'string', description: '导出文件路径(扩展名决定格式: .xlsx/.ods/.csv)' } }, required: ['filePath'] } } },
    // ---- 内置浏览器 (Playwright) ----
    browserNavigate: { type: 'function', function: { name: 'browserNavigate', description: '在内置浏览器中打开指定网址（基于Playwright引擎）。浏览器窗口会显示在应用右侧栏，用户可实时观看并干预。适合需要浏览网页、查看动态内容、与页面交互的场景。', parameters: { type: 'object', properties: { url: { type: 'string', description: '要打开的网址(需含http://或https://)' }, waitUntil: { type: 'string', enum: ['load', 'domcontentloaded', 'networkidle'], description: '等待条件(默认load): load=页面完全加载, domcontentloaded=DOM就绪, networkidle=网络空闲' } }, required: ['url'] } } },
    browserScreenshot: { type: 'function', function: { name: 'browserScreenshot', description: '截取内置浏览器当前页面截图并返回base64图像，可用于AI查看页面当前状态。', parameters: { type: 'object', properties: { fullPage: { type: 'boolean', description: '是否截取整页(默认false,仅截可视区域)' } }, required: [] } } },
    browserClick: { type: 'function', function: { name: 'browserClick', description: '点击内置浏览器页面中的元素。使用Playwright的click方法，支持自动等待元素可点击。', parameters: { type: 'object', properties: { selector: { type: 'string', description: 'CSS选择器(如 "button.submit"、"#login-link"、"a[href*=github]")' }, timeout: { type: 'number', description: '超时毫秒数(默认5000)' } }, required: ['selector'] } } },
    browserType: { type: 'function', function: { name: 'browserType', description: '在内置浏览器页面的指定输入框中输入文字。使用Playwright的fill方法模拟真实输入。', parameters: { type: 'object', properties: { selector: { type: 'string', description: 'CSS选择器定位输入框' }, text: { type: 'string', description: '要输入的文字' }, submit: { type: 'boolean', description: '输入后是否按回车提交(默认false)' }, clear: { type: 'boolean', description: '是否先清空输入框(默认true)' } }, required: ['selector', 'text'] } } },
    browserGetContent: { type: 'function', function: { name: 'browserGetContent', description: '获取内置浏览器当前页面的文本内容(去除HTML标签)。', parameters: { type: 'object', properties: { selector: { type: 'string', description: '可选CSS选择器，仅获取匹配元素的文本(不传则获取整页)' } }, required: [] } } },
    browserScroll: { type: 'function', function: { name: 'browserScroll', description: '滚动内置浏览器页面。', parameters: { type: 'object', properties: { direction: { type: 'string', enum: ['up', 'down'], description: '滚动方向' }, amount: { type: 'number', description: '滚动像素数(默认500)' } }, required: ['direction'] } } },
    browserBack: { type: 'function', function: { name: 'browserBack', description: '内置浏览器后退到上一页。', parameters: { type: 'object', properties: {}, required: [] } } },
    browserForward: { type: 'function', function: { name: 'browserForward', description: '内置浏览器前进到下一页。', parameters: { type: 'object', properties: {}, required: [] } } },
    browserRefresh: { type: 'function', function: { name: 'browserRefresh', description: '刷新内置浏览器当前页面。', parameters: { type: 'object', properties: {}, required: [] } } },
    browserEvaluate: { type: 'function', function: { name: 'browserEvaluate', description: '在内置浏览器页面中执行任意JavaScript代码并返回结果。可用于提取复杂数据、操作DOM、调用页面API等。', parameters: { type: 'object', properties: { script: { type: 'string', description: '要执行的JavaScript代码(可以是表达式或函数体)。如 "document.title" 或 "Array.from(document.querySelectorAll(\"a\")).map(a=>a.href)"' } }, required: ['script'] } } },
    browserWait: { type: 'function', function: { name: 'browserWait', description: '等待页面中某个元素出现，或等待指定时间。适合等待异步加载内容。', parameters: { type: 'object', properties: { selector: { type: 'string', description: '要等待的CSS选择器。传入则等待该元素出现(默认timeout=5000ms)。' }, timeout: { type: 'number', description: '超时毫秒数(默认5000)。若不传selector，则作为固定等待时长。' } }, required: [] } } },
    browserHover: { type: 'function', function: { name: 'browserHover', description: '将鼠标悬停在页面指定元素上，触发hover效果。', parameters: { type: 'object', properties: { selector: { type: 'string', description: 'CSS选择器定位元素' } }, required: ['selector'] } } },
    browserSelect: { type: 'function', function: { name: 'browserSelect', description: '选择下拉框(select元素)的选项。', parameters: { type: 'object', properties: { selector: { type: 'string', description: 'select元素的CSS选择器' }, value: { type: 'string', description: '要选择的选项值(value属性)' } }, required: ['selector', 'value'] } } },
    browserGetInfo: { type: 'function', function: { name: 'browserGetInfo', description: '获取内置浏览器当前页面的基本信息：URL、标题、是否可后退/前进。', parameters: { type: 'object', properties: {}, required: [] } } },
    browserClose: { type: 'function', function: { name: 'browserClose', description: '关闭内置浏览器并隐藏侧边栏面板。', parameters: { type: 'object', properties: {}, required: [] } } },
    // ---- Goal / 长任务跟踪 ----
    goalSet: { type: 'function', function: { name: 'goalSet', description: '设置或更新当前长期目标。设置后agent会自动多轮推进直到完成或达到限制。适用于需要多步骤、长时间才能完成的复杂任务。', parameters: { type: 'object', properties: { objective: { type: 'string', description: '清晰、可验证的目标描述，包含验收标准' }, tokenBudget: { type: 'number', description: '可选token预算上限，超过后agent会停止并总结进度' } }, required: ['objective'] } } },
    goalStatus: { type: 'function', function: { name: 'goalStatus', description: '查询当前目标和预算。只有同一外部阻碍已实际发生时，才传 blockedReason；连续三个模型轮次同因阻塞后暂停目标。困难、缓慢或工作未完不是阻塞。', parameters: { type: 'object', properties: { blockedReason: { type: 'string', description: '本轮已验证的外部阻碍，保持根因描述一致；同一轮重复调用不累计。' } }, required: [] } } },
    goalComplete: { type: 'function', function: { name: 'goalComplete', description: '标记当前目标为已完成。仅在目标的所有验收标准都满足时调用。', parameters: { type: 'object', properties: { summary: { type: 'string', description: '完成总结：做了什么、结果如何' } }, required: ['summary'] } } },
    sleep: { type: 'function', function: { name: 'sleep', description: '让agent休眠等待到指定时刻。可传入 ms 等待指定毫秒数，或传入 until 等待到某个具体时间点（支持：13位Unix毫秒时间戳、ISO日期时间如 "2025-06-01 08:30:00" 或 "2025-06-01T08:30:00Z"、还有简单时刻如 "08:30"）。用于等待异步操作完成、轮询、定时执行等场景。', parameters: { type: 'object', properties: { ms: { type: 'number', description: '等待毫秒数(1-60000)。与 until 二选一，优先 until' }, until: { type: 'string', description: '等待到指定时刻：13位毫秒时间戳字符串、或 "YYYY-MM-DD HH:mm:ss"、ISO "YYYY-MM-DDTHH:mm:ss"、或短时刻 "HH:mm"（今天该时刻）' } }, anyOf: [ { required: ['ms'] }, { required: ['until'] } ] } } },
    adjustAppearance: { type: 'function', function: { name: 'adjustAppearance', description: '调整应用外观主题。可切换深浅色模式、设置强调色（HEX）、或应用预设配色方案。省略的字段保持当前值不变。调用后立即生效并持久化保存。', parameters: { type: 'object', properties: { mode: { type: 'string', enum: ['light', 'dark', 'system'], description: '深浅色模式：light=浅色，dark=深色，system=跟随系统' }, accentColor: { type: 'string', description: '强调色HEX值，如 #4f8cff。仅在需要更改强调色时传入。' }, schemeName: { type: 'string', description: '预设配色方案名（优先级高于accentColor）。可取值：清新蓝/自然绿/海洋/珊瑚/青碧/紫雾/粉黛/玫瑰/浅海/薄荷/柔金/石榴/湖光/蔚蓝/薰衣/暖橙/清绿/晴空/淡紫/薄荷冰/柠檬/杏橙/清澈蓝/樱红/嫩绿/紫晶/青松/焦糖/赤霞/海风/冷灰/暗夜玫瑰/深湖/深紫/莓夜/深海蓝/松夜/暗金/赤夜/夜航/深林/暖夜/夜紫/夜绯/深蓝/墨青/深柠/炉火/午夜蓝/暗樱/深绿松/翠夜/夜晶/深松/暗橙/暗红/夜石/深灰/琥珀夜/绯红夜/极夜蓝/深绿/夜紫罗。' } }, required: [] } } },
    // ---- Computer Use Protocol ----
    computer: { type: 'function', function: { name: 'computer', description: '控制当前执行位置的桌面。先 permissions 检测权限；macOS 缺少权限时返回状态与设置指引，工具不会反复弹系统权限。截图后使用截图局部像素，所有鼠标动作自动换算 Retina 与多显示器坐标。get_ui_tree/find_element/ocr 可获取元素；click_element 支持点击与视觉变化校验。macOS 快捷键用 cmd。VM 模式仅操作 VM。', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['permissions','screenshot', 'list_displays', 'get_ui_tree', 'ocr', 'find_element', 'click_element', 'mouse_move', 'left_click', 'right_click', 'double_click', 'middle_click', 'left_click_drag', 'type', 'key', 'scroll', 'wait', 'cursor_position', 'get_screen_size'], description: '操作：permissions=检测权限（不弹窗），screenshot=截屏(返回显示尺寸/缩放/原点), list_displays=列出显示器, get_ui_tree=UI 元素树(无障碍+OCR 融合，返回 id/name/role/bbox/center), ocr=仅 OCR(截屏并返回文本行+坐标), find_element=按文本/角色搜索元素, click_element=按元素ID或文本点击并可校验, mouse_move/left_click/right_click/double_click/middle_click=鼠标, left_click_drag=拖拽, type=输入, key=按键, scroll=滚动, wait=等待, cursor_position=鼠标位置, get_screen_size=屏幕尺寸' }, coordinate: { type: 'array', items: { type: 'number' }, description: '坐标 [x, y]，默认基于最近截图（截图像素）；mouse_move/left_click/right_click/double_click/middle_click/scroll/click_element 可传' }, start_coordinate: { type: 'array', items: { type: 'number' }, description: '拖拽起始坐标 [x, y]（仅 left_click_drag）' }, text: { type: 'string', description: 'type=要输入的文本；find_element/click_element=要查找或点击的元素文本（模糊匹配）' }, key: { type: 'string', description: '按键名或组合键，+ 连接，如 Return/Tab/Escape/ctrl+c/alt+Tab/win+d' }, scroll_direction: { type: 'string', enum: ['up', 'down', 'left', 'right'], description: '滚动方向（仅 scroll）' }, scroll_amount: { type: 'number', description: '滚动量，默认 3（仅 scroll）' }, duration: { type: 'number', description: '等待秒数（仅 wait，0.1-10）' }, display_id: { type: 'string', description: '目标显示器 id/index（多屏，见 list_displays）' }, element_id: { type: 'string', description: 'click_element 的目标元素 id（来自 get_ui_tree/find_element 的 id，如 uia-12/ocr-3）' }, role: { type: 'string', description: 'find_element 按角色过滤（如 button/edit/text）' }, nth: { type: 'number', description: 'find_element/click_element 匹配第几个（默认 0）' }, source: { type: 'string', enum: ['uia', 'ocr'], description: 'find_element 限定元素来源' }, refresh: { type: 'boolean', description: 'find_element 强制重新采集元素（默认复用 30s 内快照）' }, include_ocr: { type: 'boolean', description: 'get_ui_tree 是否强制含 OCR（默认 UI 元素少于 5 个时自动加 OCR）' }, ocr_only: { type: 'boolean', description: 'get_ui_tree 仅 OCR（跳过无障碍树）' }, engine: { type: 'string', enum: ['auto', 'paddleocr', 'tesseract'], description: 'OCR 引擎（默认 auto：PaddleOCR 优先，失败回退 Tesseract）' }, annotate: { type: 'boolean', description: 'screenshot 保留参数（截图标注预留）' }, button: { type: 'string', enum: ['left', 'right', 'middle'], description: 'click_element 鼠标键（默认 left）' }, double_click: { type: 'boolean', description: 'click_element 是否双击' }, verify: { type: 'boolean', description: 'click_element 是否校验点击前后像素变化（默认 true）' }, verify_wait_ms: { type: 'number', description: 'click_element 校验等待毫秒（默认 350）' }, coord_space: { type: 'string', enum: ['screenshot', 'physical'], description: 'click_element 坐标空间：screenshot=最近截图坐标（默认），physical=屏幕物理坐标' } }, required: ['action'] } } },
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
      if (fn && typeof fn.name === 'string' && fn.name.startsWith('cibypim') && typeof fn.description === 'string' && !fn.description.startsWith(prefix)) {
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

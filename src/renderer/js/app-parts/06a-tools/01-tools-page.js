  // ---- Tools Page ----
  function renderToolsStats(mode) {
    mode = mode || codeEditorModeFilter || 'chat';
    const isEnabled = (name) => (typeof isToolEnabledForSettings === 'function'
      ? isToolEnabledForSettings(name, agent.settings)
      : (agent.settings.tools || {})[name] !== false);
    // 配置门控工具（生图/决策）未配置时直接不展示
    const allDefs = typeof filterToolDefsByConfig === 'function'
      ? filterToolDefsByConfig(getAllToolDefinitions(mode), agent.settings)
      : getAllToolDefinitions(mode);
    const runtimeAgent = mode === 'code' ? codeAgent : mode === 'babe' ? babeAgent : agent;
    const adaptive = runtimeAgent?.usesToolDiscovery?.() === true;
    const total = allDefs.length;
    const enabledCount = allDefs.filter(t => isEnabled(t.name)).length;
    // 注意：getToolSchemas 只排除显式 false 的条目；省略等于"未禁用"，
    // 因此必须为每个工具写入 true/false，否则关闭工具后 token 估算不变。
    const enabledMap = Object.fromEntries(allDefs.map(t => [t.name, isEnabled(t.name)]));
    const enabledSchemas = getToolSchemas(enabledMap, mode);
    const schemaChars = JSON.stringify(enabledSchemas).length;
    const estTokens = Math.ceil(schemaChars / 4);
    const hasOptimized = (typeof agent.hasUsableOptimizedSelection === 'function')
      ? agent.hasUsableOptimizedSelection()
      : Array.isArray(agent.optimizedToolNames);
    const activeTools = (typeof agent.getActiveToolNames === 'function') ? agent.getActiveToolNames() : allDefs.filter(t => isEnabled(t.name)).map(t => t.name);
    const activeMap = {};
    allDefs.forEach(t => { activeMap[t.name] = false; });
    activeTools.forEach(n => { activeMap[n] = true; });
    const activeSchemas = adaptive ? runtimeAgent.getRuntimeToolSchemas() : getToolSchemas(activeMap, mode);
    const activeTokens = Math.ceil(JSON.stringify(activeSchemas).length / 4);
    const savedTokens = Math.max(0, estTokens - activeTokens);
    const mcpCount = MCP_DYNAMIC_TOOLS.length;
    const mcpBadge = mcpCount > 0 ? `<span class="tools-stat-sep">·</span><span class="tools-stat"><i class="fa-solid fa-plug-circle-bolt"></i> MCP${t('js.01toolspage.753ccc8e')} <strong>${mcpCount}</strong></span>` : '';
    const optimizedInfo = adaptive
      ? `<span class="tools-stat-sep">·</span><span class="tools-stat">${t('js.01toolspage.5086744b')} <strong>${runtimeAgent.toolExposure?.lastStats?.loaded ?? activeSchemas.length}</strong>${t('js.01toolspage.1bdc1b41')} <strong>~${activeTokens.toLocaleString()}</strong> tokens${t('js.01toolspage.730a5e70')} ${Number(runtimeAgent.toolExposure?.budget || runtimeAgent.settings?.toolContextBudget || 4000).toLocaleString()}${t('js.01toolspage.1ff56d05')} ~${Math.max(0, estTokens - activeTokens).toLocaleString()}${t('js.01toolspage.62305040')}</span>`
      : agent.settings.autoOptimizeToolSelection
      ? (hasOptimized
        ? `<span class="tools-stat-sep">·</span><span class="tools-stat"><i class="fa-solid fa-wand-magic-sparkles"></i> ${t('js.01toolspage.85d2db7d')}: <strong>${activeTools.length}</strong> / ${enabledCount}</span><span class="tools-stat"><i class="fa-solid fa-compress"></i> ${t('js.01toolspage.8d788c32')} <strong>~${activeTokens.toLocaleString()}</strong> tokens${t('js.01toolspage.1ff56d05')} ~${savedTokens.toLocaleString()}）</span><span class="tools-stat" title="${escapeHtml(agent.optimizedToolReason || '')}"><i class="fa-solid fa-circle-info"></i> ${escapeHtml(agent.optimizedToolReason || t('v3.ui.c7cecf06'))}</span>`
        : `<span class="tools-stat-sep">·</span><span class="tools-stat"><i class="fa-solid fa-wand-magic-sparkles"></i> ${t('js.01toolspage.85d2db7d')}: <strong>${t('js.01toolspage.373c54c1')}</strong></span>`)
      : '';
    const selectionInfo = adaptive && runtimeAgent.settings.autoOptimizeToolSelection
      ? `<span class="tools-stat-sep">·</span><span class="tools-stat">${t('js.01toolspage.cb755d87')}${escapeHtml(runtimeAgent.optimizedToolReason || t('js.01toolspage.485162e0'))}</span>` : '';
    const statsEl = document.getElementById('tools-stats');
    if (statsEl) {
      statsEl.innerHTML = `<span class="tools-stat"><i class="fa-solid fa-toggle-on"></i> ${t('v3.bridge.25d28431')} <strong>${enabledCount}</strong> / ${total} ${t('js.01toolspage.2a84b2cc')}</span><span class="tools-stat-sep">·</span><span class="tools-stat"><i class="fa-solid fa-layer-group"></i> ${t('js.01toolspage.7b0cec5b')} <strong>~${estTokens.toLocaleString()}</strong> tokens</span>${mcpBadge}${optimizedInfo}${selectionInfo}`;
    }
  }

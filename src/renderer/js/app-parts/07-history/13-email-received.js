  // ---- Email Received Handler ----
  window.api.onEmailReceived((email) => {
    // Forward email content to agent as hot message
    if (!agent || typeof agent.injectHotMessage !== 'function') return;
    const content = `${t('js.13emailreceived.c319d17f')}${email.from || t('v3.perms.unknown')}${t('js.13emailreceived.7759f836')}${email.subject || t('js.13emailreceived.dd6026e3')}\n\n${email.text || email.html || ''}`;
    const dcfg = agent.settings?.decision || {};
    if (dcfg.enabled && dcfg.usages?.emailIntent !== false && typeof window.api.decisionChoice === 'function') {
      // 决策模型先分类：仅"值得处理"的邮件才唤醒 Agent（低置信/失败 → 默认唤醒，避免漏邮）
      window.api.decisionChoice({
        state: content.slice(0, 1500),
        instructions: t('js.13emailreceived.1668fc7d'),
        criteria: {
          agent: t('js.13emailreceived.5631954a'),
          ignore: t('js.13emailreceived.236f5925')
        },
        key: 'intent',
        usage: 'emailIntent'
      }).then((r) => {
        if (!r || !r.value || r.value === 'agent') agent.injectHotMessage(content);
      }).catch(() => agent.injectHotMessage(content));
    } else {
      agent.injectHotMessage(content);
    }
  });

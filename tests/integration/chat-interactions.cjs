/* SPDX-License-Identifier: GPL-3.0-or-later */
// Runs inside the isolated profile and local model fixture of frontend-shell.cjs.
module.exports = async (contents, helpers, screenshot) => {
  const run = (body) =>
    contents.executeJavaScript(`(async () => {
      ${helpers}
      const $ = selector => document.querySelector(selector);
      const active = () => window.__sessionManager.getActive('chat');
      const thread = $('#chat-messages'), input = $('#chat-input');
      const type = text => {
        input.value = text;
        input.dispatchEvent(new Event('input', {bubbles: true}));
      };
      ${body}
    })()`);
  await run(String.raw`
    await window.api.setSettings({theme:{frontend:'v1',mode:'light',backgroundColor:'#fff0f5',accentColor:'#e6378b'}});
    await until(() => document.documentElement.dataset.frontend === 'v1');
    window.navigatePage('chat');
    const prior=active();
    $('#btn-new-chat').click();
    await until(() => active()!==prior && $('#chat-messages .welcome-message') && !active()._replaying);
    check(!$('#attachments-preview .attachment-item'), 'Draft attachments leaked into new session');
    await window.CibypTempChat.toggle();
    check(active().agent.ephemeral && $('#temp-chat-banner').offsetHeight > 0, 'Temporary chat not marked');
    check($('#chat-session-tabs .session-tab.active .session-temp-badge'), 'Temporary tab needs a label');
    const owner = active().agent;
    check((await window.api.backendRequest('getView', owner.backendKey)).session.temporary, 'Missing backend flag');
    await paint();
  `);
  await screenshot('temporary-chat');
  await run(String.raw`
    await window.CibypTempChat.exit();
    check(!active().agent.ephemeral && !$('#temp-chat-banner').offsetHeight, 'Failed to leave temporary chat');
    const owner = active().agent, realCompact = owner.compactNow;
    let release, focus;
    owner.compactNow = value => new Promise(resolve => { focus=value; release=resolve; });
    try {
      for (const via of ['Enter', 'button']) {
        focus = null;
        type('/compact keep ' + via);
        if (via==='Enter') input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
        else $('#btn-send').click();
        check(focus==='keep '+via && input.value==='', 'Compact submission did not clear immediately via '+via);
        type('next draft');
        $('#btn-send').click();
        check(input.value==='next draft', 'Draft was sent while compacting');
        release({ok:true});
        await paint();
        check(input.value==='next draft', 'Finishing compact erased the new draft');
      }
    } finally {
      owner.compactNow = realCompact;
      type('');
    }
    document.querySelectorAll('#toast-container .toast-info').forEach(toast => toast.click());
    await until(() => !$('#toast-container .toast-info'));

    await window.api.historySave({id:'fixture-plain', title:'普通历史', messages:[{role:'user',content:'同一关键词'}]},{immediate:true});
    const messages = [{role:'user', content:'同一关键词 #回归测试'}];
    for(let i=0;i<28;i++) {
      messages.push({role:'assistant',content:'',reasoning:'推理 '+i,
        tool_calls:[{id:'call-'+i,type:'function',function:{name:'searchTools',arguments:'{}'}}]});
      messages.push({role:'tool',tool_call_id:'call-'+i,name:'searchTools',content:'{"ok":true}'});
      messages.push({role:'assistant',content:'第 '+i+' 条 **可见正文**'});
    }
    await window.api.historySave({id:'fixture-topic',title:'长对话',messages},{immediate:true});
    window.openHistoryTopic('回归测试');
    await until(() => $('#history-topics-items [data-id="fixture-topic"]'), 'Missing tagged history');
    check(!$('#history-list').offsetHeight && $('#history-topics-view').offsetHeight > 0, 'Virtual history obscures topics');
    check($('#history-topics-active-title').textContent === '回归测试', 'Lost deep-linked topic');
    const tabs = $('.history-view-switch');
    const before = tabs.getBoundingClientRect();
    $('#btn-history-view-all').click();
    await paint();
    const after = tabs.getBoundingClientRect();
    check(before.y === after.y && before.height === after.height, 'Search visibility moved history tabs');
    check($('#history-all-search-bar').offsetHeight > 0, 'Missing history search');
    $('#btn-history-view-topics').click();
    const filter = $('#history-topics-filter-input');
    filter.value = '#回归';
    filter.dispatchEvent(new Event('input'));
    filter.focus();
    await paint();
    check($('[data-topic-nav="回归测试"]'), 'Cannot filter topic by #name');
    check(getComputedStyle(filter).boxShadow === 'none' && getComputedStyle(filter.parentElement).boxShadow !== 'none', 'Focus ring is inside the search field');
    $('[data-topic-nav=""]').click();
    const search = $('#history-topics-search-input');
    $('#history-topics-search-mode').value = 'content';
    search.value = '同一关键词';
    search.dispatchEvent(new Event('input'));
    await until(() => $('#history-topics-items .history-snippet'), 'Missing content search results');
    check(!$('#history-topics-items [data-id="fixture-plain"]'), 'Untagged conversation in topic search');
    await paint();
  `);
  await screenshot('topic-search');
  await run(String.raw`
    $('#history-topics-items [data-action="continue"]').click();
    await until(() => active()?.id === 'fixture-topic' && !active()._replaying, 'Could not open topic');
    await paint();
    const bottomGap = () => thread.scrollHeight - thread.scrollTop - thread.clientHeight;
    const before = input.offsetHeight;
    type('one\ntwo\nthree\nfour\nfive');
    await paint();
    check(input.offsetHeight > before && bottomGap() <= 2, 'Multiline growth lost bottom');
    const end = thread.scrollTop;
    type(input.value + 'x');
    await paint();
    check(Math.abs(thread.scrollTop - end) < 2, 'Typing without wrapping moved transcript');
    thread.scrollTop = 0;
    await until(() => thread.querySelector('.message-content strong'), 'No rendered Markdown');
    await paint();
    const tool = thread.querySelector('.tool-call');
    const reasoning = tool.previousElementSibling;
    check(!reasoning.querySelector('.message-content').offsetHeight, 'Reasoning has a phantom bubble');
    check(tool.getBoundingClientRect().top - reasoning.getBoundingClientRect().bottom >= 16,'Reasoning overlaps tool');
    check(reasoning.querySelector('.reasoning-section').getBoundingClientRect().top >= reasoning.getBoundingClientRect().top, 'Protruding reasoning');
    check(!thread.querySelector('.vsc-placeholder-text'), 'Visible collapse marker');
    check(thread.querySelector('.message-content strong').textContent === '可见正文','Message not restored');
    type('@');
    await until(() => $('.composer-mention-item'));
    const tabs = $('.composer-mention-tabs');
    check(tabs.clientHeight >= tabs.firstElementChild.offsetHeight + 10, 'Compressed mention categories');
    $('.composer-mention-item').dispatchEvent(new MouseEvent('mousedown',{bubbles:true}));
    await paint();
    const chip = $('.composer-mention-chip');
    check(chip && $('.input-wrapper').getBoundingClientRect().top - chip.getBoundingClientRect().bottom >= 8, 'Missing chip spacing');
    window.CibypComposerMentions.clearSelection(input);
    type('请继续说明');
    await paint();
    check(thread.scrollTop <= 2, 'Resizing composer pulled reader to bottom');
    const body = thread.querySelector('.message-content strong');
    const quote = (target = body) => {
      const range = document.createRange();
      range.selectNodeContents(target);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      target.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}));
      $('.selection-context-menu .fa-quote-right').parentElement.click();
    };
    quote();
    check(input.value==='请继续说明' && $('#chat-quote-preview .message-quote-text').textContent==='可见正文', 'Quote altered draft');
    $('#chat-quote-preview .quote-remove').click();
    check(!$('#chat-quote-preview .message-quote') && input.value==='请继续说明', 'Failed to cancel quote');
    quote();
    const source = thread.querySelector('.message.user .message-content');
    quote(source);
    check(document.querySelectorAll('#chat-quote-preview .message-quote').length===2, 'Second quote replaced first');
    $('#chat-quote-preview .quote-remove').click();
    check($('#chat-quote-preview .message-quote-text').textContent.includes('同一关键词'), 'Removed wrong quote');
    quote();
    await paint();
  `);
  await screenshot('chat-quote');
  await run(String.raw`
    const theme = (await window.api.getSettings()).theme;
    ThemeManager.apply({...theme,mode:'light',backgroundColor:'#18191c'});
    check(document.documentElement.style.getPropertyValue('--bg-primary') !== '#18191c','Dark background in light mode');
    ThemeManager.apply({...theme,mode:'dark',backgroundColor:'#fff0f5'});
    check(document.documentElement.dataset.theme === 'dark' && ThemeManager.isBackgroundDark(document.documentElement.style.getPropertyValue('--bg-primary')),'Light background in dark mode');
    await paint();
  `);
  await screenshot('chat-quote-dark');
  await run(String.raw`
    ThemeManager.apply((await window.api.getSettings()).theme);
    const original = active();
    const transfer = new DataTransfer();
    transfer.items.add(new File(['private draft'], 'draft.md', {type:'text/markdown'}));
    $('.chat-input-area').dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer:transfer}));
    await until(() => $('#attachments-preview .attachment-item'));
    await window.CibypTempChat.toggle();
    check(active() !== original && active().agent.ephemeral, 'Expected separate temporary session');
    check(!$('#chat-quote-preview .message-quote'), 'Quote leaked into temporary chat');
    check(!$('#attachments-preview .attachment-item'), 'Attachment leaked into temporary chat');
    const temp = active();
    await temp.agent.setMinimalMode(true);
    await temp.agent.sendMessage('不应出现在历史记录');
    check(!(await window.api.historyList()).some(h => h.id===temp.agent.conversationId), 'Temporary chat was persisted');
    const tab = session => [...document.querySelectorAll('#chat-session-tabs .session-tab')].find(el => el.dataset.sessionKey===session.key);
    tab(original).click();
    await until(() => active()===original && !original._replaying);
    check(document.querySelectorAll('#chat-quote-preview .message-quote').length===2 && input.value==='请继续说明', 'Quotes not restored');
    check($('#attachments-preview .attachment-name').textContent==='draft.md', 'Attachment not restored');
    $('#attachments-preview .attachment-remove').click();
    await original.agent.setMinimalMode(true);
    $('#btn-send').click();
    await until(() => !original.agent.running && original.agent.contextManager.getHistoryMessages().some(m=>m.metadata?.quote), 'Quote missing from stored message');
    const sent = original.agent.contextManager.getHistoryMessages().find(m=>m.metadata?.quote);
    check(sent.metadata.quote.length===2 && sent.metadata.quote[0].role==='user' && sent.content.indexOf('同一关键词') < sent.content.indexOf('可见正文'), 'Model lost quote order');
    check(sent.content.includes('可见正文') && sent.metadata.displayContent==='请继续说明', 'Model text and draft not separated');
    check(!$('#chat-quote-preview .message-quote'), 'Quote not cleared');
    tab(temp).click();
    await until(() => active()===temp && !temp._replaying);
    tab(original).click();
    await until(() => active()===original && !original._replaying);
    const replayed = thread.querySelectorAll('.message.user .message-quote-text');
    check(replayed.length===2 && replayed[0].textContent.includes('同一关键词') && replayed[1].textContent==='可见正文','Quotes lost during replay');
    tab(temp).querySelector('.session-tab-close').click();
    await until(async () => !(await window.api.backendRequest('getView',temp.agent.backendKey)), 'Temporary backend still open');
    input.focus();
    type('/undo ');
    await until(() => $('.cmd-palette')?.textContent.includes('撤回最近一轮消息'));
    input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
    await until(()=>input.value==='请继续说明' && document.querySelectorAll('#chat-quote-preview .message-quote').length===2, 'Undo failed to restore quoted draft');
    type('平台 #示例');
    await until(()=>$('.topic-as-text'));
    $('.topic-as-text').click();
    check(input.value==='平台 #示例' && $('.plain-topic-chip'), 'Plain text topic missing');
    type('');
    await until(()=>!$('.plain-topic-chip'));
    await original.agent.setMinimalMode(false);
    const tool = (name,args) => original.agent.executeTool(name,args);
    const init = await tool('canvas',{action:'init',attrs:{width:900,height:640,viewBox:'0 0 900 640'}});
    check(init.ok && $('#canvas-svg').getAttribute('viewBox')==='0 0 900 640','Local canvas failed '+JSON.stringify(init));
    $('#btn-close-canvas').click();
    const sheet=await tool('spreadsheet',{action:'init',title:'fixture'});
    check(sheet.ok,'Local spreadsheet failed '+JSON.stringify(sheet));
    $('#btn-close-spreadsheet').click();
    const invite = tool('inviteGame',{game:'sanguosha',message:'fixture',suggestedAgents:1});
    await until(()=>$('.game-invite-card .btn-game-ignore'),'Missing local game invitation');
    $('.game-invite-card .btn-game-ignore').click();
    check((await invite).accepted===false,'Ignore invitation failed');
    const css={customCss:':root{--test-style:1}'};
    check(!(await tool('adjustAppearance',css)).ok,'CSS allowed before describe');
    const description=await tool('adjustAppearance',{action:'describe'});
    check(description.variables?.['--accent'], 'Missing live variables '+JSON.stringify(description).slice(0,200));
    check((await tool('adjustAppearance',{...css,backgroundColor:'#fafafa'})).ok,'CSS apply failed');
    await until(()=>getComputedStyle(document.documentElement).getPropertyValue('--test-style').trim()==='1','Missing custom CSS');
    await tool('adjustAppearance',{customCss:''});
    const beforeClear=await window.api.backendRequest('getView',original.agent.backendKey);
    await original.agent.clearContextOnly();
    const afterClear=await window.api.backendRequest('getView',original.agent.backendKey);
    check(afterClear.workingMessages.length===0 && beforeClear.messages.length===afterClear.messages.length,'Clearing the model context changed the visible transcript');
    check(!(await tool('adjustAppearance',css)).ok,'Clearing context retained the CSS description permission');

    // Cross the actual recycling threshold and revisit both ends, including a pause.
    thread.replaceChildren();
    VirtualScroller.reset();
    VirtualScroller.markBatchStart();
    for(let i=0;i<320;i++){
      const row = document.createElement('div');
      row.className='message assistant';
      row.innerHTML='<div class="message-body"><div class="message-content"></div><div class="message-time">12:00</div></div>';
      thread.append(row);
      VirtualScroller.observeMessage(row, '**Row '+i+'**');
    }
    VirtualScroller.markBatchEnd();
    await until(() => thread.firstElementChild.matches('.vsc-spacer'), 'Offscreen rows were not recycled');
    const last = thread.lastElementChild;
    const height = last.getBoundingClientRect().height;
    const margin = getComputedStyle(last).marginBlock;
    check(last.textContent.includes('Row 319'), 'Last row blank');
    thread.scrollTop=0;
    await until(() => thread.firstElementChild.textContent.includes('Row 0') && thread.lastElementChild.matches('.vsc-spacer'), 'Recycled row not restored');
    check(Math.abs(thread.lastElementChild.getBoundingClientRect().height-height)<1 && getComputedStyle(thread.lastElementChild).marginBlock===margin, 'Recycling changed row geometry');
    VirtualScroller.pause();
    window.forceScrollToBottom(thread);
    await paint();
    VirtualScroller.resume();
    await until(() => last.isConnected && last.textContent.includes('Row 319'), 'Resume left blank messages');
    await paint();
    check(thread.scrollHeight-thread.clientHeight-thread.scrollTop<=2, 'Recycling detached scroll position');
    thread.replaceChildren();
    VirtualScroller.reset();
    await window.api.setSettings({theme:{frontend:'v2'}});
    await until(() => document.documentElement.dataset.frontend==='v2');
  `);
};

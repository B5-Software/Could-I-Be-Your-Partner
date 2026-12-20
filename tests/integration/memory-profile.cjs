/* SPDX-License-Identifier: GPL-3.0-or-later */
// Run with electron tests/integration/frontend-shell.cjs --memory-profile.
// The normal app never forces GC. This isolated profile measures retained objects.
const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');
const { Session } = require('node:inspector/promises');

module.exports = async (contents, helpers, profile) => {
  const main = new Session();
  main.connect();
  contents.on('console-message', (detail) => {
    if (detail.level === 'error') console.error('[renderer]', detail.message.slice(0, 240));
  });
  const command = (name) => contents.debugger.sendCommand(name);
  const run = (body) =>
    contents.executeJavaScript(`(async () => {
    ${helpers}
    const active = () => window.__sessionManager.getActive('chat');
    const $ = s => document.querySelector(s);
    ${body}
  })()`);
  const mib = (bytes) => Math.round((bytes / 1048576) * 10) / 10;
  const sample = async (step) => {
    await run('await paint()');
    await new Promise((r) => setTimeout(r, 500));
    await main.post('HeapProfiler.collectGarbage');
    await command('HeapProfiler.collectGarbage');
    const { usedSize, embedderHeapUsedSize } = await command('Runtime.getHeapUsage');
    const { nodes, jsEventListeners } = await command('Memory.getDOMCounters');
    const processes = app.getAppMetrics().filter((m) => ['Browser', 'GPU', 'Tab'].includes(m.type));
    const privateMiB = Object.fromEntries(
      processes.map((m) => [m.type, mib(m.memory.privateBytes * 1024)]),
    );
    const dom = await run(`return {live: document.getElementsByTagName('*').length,
      rows: $('#chat-messages').childElementCount, sessions:window.CibypBackendViews.views.size}`);
    console.log(
      '[memory]',
      JSON.stringify({
        step,
        main: mib(process.memoryUsage().heapUsed),
        renderer: mib(usedSize),
        embedder: mib(embedderHeapUsedSize),
        nodes,
        jsEventListeners,
        ...dom,
        privateMiB,
      }),
    );
  };
  const dir = path.join(profile, 'data', 'history');
  fs.mkdirSync(dir, { recursive: true });
  for (let i = 1; i <= 2; i++) {
    const messages = [];
    for (let j = 0; j < 320; j++) {
      const id = 'tool-' + j;
      messages.push(
        { role: 'user', content: '#memory check ' + j },
        {
          role: 'assistant',
          content: '',
          reasoning: 'Reasoning ' + j + '\n\n' + '**detail** and text. '.repeat(25),
          tool_calls: [
            { id, type: 'function', function: { name: 'searchTools', arguments: '{}' } },
          ],
        },
        {
          role: 'tool',
          name: 'searchTools',
          tool_call_id: id,
          content: JSON.stringify({ ok: true, body: 'result ' + j + ' ' + 'data '.repeat(600) }),
        },
        { role: 'assistant', content: 'Message ' + j + '\n\n' + '**test** content. '.repeat(44) },
      );
    }
    const id = 'mem-' + i;
    fs.writeFileSync(path.join(dir, id + '.json'), JSON.stringify({ id, title: id, messages }));
  }
  try {
    await run(
      `await until(()=>window.CibypFrontendShell && window.__sessionManager && active());window.navigatePage('chat')`,
    );
    if (process.argv.includes('--width-only')) return await checkWidths();
    await sample('ready');
    for (const id of ['mem-1', 'mem-2']) {
      await run(`window.openHistoryTopic('memory');
        const selector='#history-topics-items [data-id="${id}"] [data-action="continue"]';
        await until(()=>$(selector));
        await paint();
        $(selector).click();
        await until(()=>active()?.id==='${id}' && !active()._replaying,'Cannot open ${id}');
        await until(()=>$('#chat-messages').textContent.includes('Message 319'),'Missing last reply')`);
      await sample(id);
    }
    await run(`for(let i=0;i<4;i++){
      const id='mem-'+(i%2+1);
      const tab=[...document.querySelectorAll('#chat-session-tabs .session-tab')].find(t=>t.dataset.historyId===id);
      tab.click();
      await until(()=>active()?.id===id && !active()._replaying);
      await paint();
    }`);
    await sample('switched');
    await run(`
      const list=$('#chat-messages');
      check(list.childElementCount<160,'Full history still mounted');
      list.scrollTop=0;
      await until(()=>list.textContent.includes('Message 0') && list.textContent.includes('result 0'),'Deferred rows missing');
      $('#btn-chat-search').click();
      const input=$('#chat-search-input');
      input.value='Message 101';
      input.dispatchEvent(new Event('input',{bubbles:true}));
      await until(()=>list.querySelector('.chat-search-mark.active')?.textContent==='Message 101','Offscreen search missed result');
      input.value='Message';
      input.dispatchEvent(new Event('input',{bubbles:true}));
      await until(()=>$('#chat-search-count').textContent.includes('320'),'Missing broad search results');
      check(list.childElementCount<180,'Search materialized the transcript');
      input.value='Reasoning 262';
      input.dispatchEvent(new Event('input',{bubbles:true}));
      await until(()=>list.querySelector('.reasoning-content .chat-search-mark.active')?.textContent==='Reasoning 262','Deferred reasoning search missed result');
      $('#chat-search-close').click();
      const marker=document.querySelectorAll('#page-chat .request-jump-stop')[197];
      check(marker,'Request markers lost when recycling');
      marker.click();
      await until(()=>list.textContent.includes('Message 197'),'Request did not reveal its page');
      await paint();
    `);
    await run(`for (const id of ['mem-1','mem-2']) {
      const tab=[...document.querySelectorAll('#chat-session-tabs .session-tab')].find(t=>t.dataset.historyId===id);
      tab.querySelector('.session-tab-close').click();
      await until(()=>active() && active().id!==id && !active()._replaying);
    }
    await until(()=>!$('#chat-messages .message'))`);
    await sample('closed');
    const stress = await run(String.raw`
      const list=$('#chat-messages');
      const emit=(type,data)=>active().agent.onMessage(type,data);
      for(let i=0;i<192;i++) {
        const requestId='live-'+i;
        emit('stream-start',{requestId});
        emit('stream-end',{requestId,content:'Live answer '+i});
      }
      window.forceScrollToBottom(list);
      await until(()=>list.firstElementChild.matches('.vsc-spacer') && list.textContent.includes('Live answer 191'),'Live cards failed to recycle');
      check(list.childElementCount<96,'Live DOM grew unbounded');
      const raw='START-REASON\n\n'+('多行 **Markdown** 思考过程，尝试推导。\n\n'.repeat(18000))+'INNER-TARGET\n\n'+'无换行段落'.repeat(100000)+' END-REASON';
      const requestId='stress';
      emit('stream-start',{requestId});
      emit('stream-chunk',{requestId,reasoning:raw});
      const pane=$('#stream-stress .reasoning-content');
      await until(()=>pane.textContent.includes('END-REASON'),'Reasoning tail not mounted');
      const maxText=pane.textContent.length;
      check(maxText<24000 && pane.scrollHeight>4000, 'Reasoning DOM unbounded');
      pane.scrollTop=0;
      await until(()=>pane.textContent.includes('START-REASON'),'Cannot revisit first block');
      pane.scrollTop=100;
      await paint();
      const first=pane.querySelector('.reasoning-block');
      emit('stream-chunk',{requestId,reasoning:' more text'});
      await until(()=>window.VirtualReasoning.raw(pane).endsWith(' more text'));
      await paint();
      check(Math.abs(pane.scrollTop-100)<3 && first===pane.querySelector('.reasoning-block'),'Lost scroll or repainted early blocks');
      pane.scrollTop=pane.scrollHeight;
      await until(()=>pane.textContent.includes(' more text'),'Missing new tail');
      emit('stream-chunk',{requestId,reasoning:' following'});
      await until(()=>pane.textContent.includes(' following'),'Follow did not resume');
      emit('stream-end',{requestId,content:'Final message'});
      await until(()=>!pane.childElementCount && pane.textContent.length===0,'Collapse retained long reasoning');
      $('#btn-chat-search').click();
      const input=$('#chat-search-input');
      input.value='INNER-TARGET';
      input.dispatchEvent(new Event('input',{bubbles:true}));
      await until(()=>pane.querySelector('.chat-search-mark.active')?.textContent==='INNER-TARGET','Inner search did not reveal target');
      const report=()=>({mark:pane.querySelector('.chat-search-mark.active')?.getBoundingClientRect().top,top:pane.getBoundingClientRect().top,scroll:pane.scrollTop,height:pane.clientHeight,first:pane.querySelector('.reasoning-block')?.dataset.start});
      const previous=report();
      await paint();
      const mark=pane.querySelector('.chat-search-mark.active')?.getBoundingClientRect();
      check(mark && mark.top>=pane.getBoundingClientRect().top-2 && mark.top<pane.getBoundingClientRect().bottom,'Search highlight not visible '+JSON.stringify([previous,report()]));
      $('#chat-search-close').click();
      await until(()=>!pane.childElementCount,'Closing search did not collapse reasoning');
      pane.closest('.reasoning-section').querySelector('.reasoning-header').click();
      await until(()=>pane.childElementCount>0,'Cannot reopen reasoning');
      check(window.VirtualReasoning.raw(pane).length===raw.length+20,'Reasoning text changed');
      window.VirtualReasoning.reveal(pane,raw.indexOf('INNER-TARGET'));
      await paint();
      const before=window.VirtualReasoning.position(pane);
      list.scrollTop=0;
      await until(()=>!pane.isConnected,'Offscreen long reasoning remained attached');
      window.forceScrollToBottom(list);
      const restored=()=>$('#stream-stress .reasoning-content');
      await until(()=>restored()?.textContent.includes('INNER-TARGET'),'Recycled reasoning lost its place');
      await paint();
      const after=window.VirtualReasoning.position(restored());
      check(before.offset===after.offset && Math.abs(before.within-after.within)<3,'Recycled inner scroll moved '+JSON.stringify([before,after]));
      return {characters:raw.length,tailDOM:maxText,liveRows:list.childElementCount};
    `);
    console.log('[memory] reasoning', stress);
    await checkWidths();
    async function checkWidths() {
      const widths = await run(String.raw`
      const emit=(type,data)=>active().agent.onMessage(type,data);
      const requestId='width-stress';
      const wide='WIDE '+('宽行会在视口以外，'.repeat(200))+'\n\n';
      const narrow='短\n\n'.repeat(1800)+'NARROW';
      emit('stream-start',{requestId});
      emit('stream-end',{requestId,reasoning:wide.repeat(4)+narrow,content:'OK'});
      const row=$('#stream-width-stress'), pane=row.querySelector('.reasoning-content');
      row.querySelector('.reasoning-header').click();
      const result={};
      for (const frontend of ['v1','v2']) {
        ThemeManager.apply({ ...(ThemeManager.activeTheme || {}), frontend });
        await paint();
        if (frontend === 'v1') check(document.documentElement.dataset.shellLayout === 'tabs', 'v1 unexpected shell layout');
        else check(document.documentElement.dataset.shellLayout === 'sidebar', frontend + ' missing sidebar layout');
        window.VirtualReasoning.reveal(pane,0);
        await paint();
        const expected=pane.clientWidth;
        check(expected>250 && pane.textContent.includes('WIDE'),'Missing wide reasoning');
        const seen=new Set([expected]);
        const sample=async()=>{await new Promise(requestAnimationFrame);seen.add(pane.clientWidth)};
        for(let i=0;i<3;i++){
          pane.scrollTop=pane.scrollHeight;
          for(let f=0; f<12 && !pane.textContent.includes('NARROW'); f++)await sample();
          check(pane.textContent.includes('NARROW') && !pane.textContent.includes('WIDE'),
            'Wide block still mounted '+JSON.stringify({frontend,i,top:pane.scrollTop,widths:[...seen]}));
          for(let f=0;f<5;f++)await sample();
          // Straddle the actual 480px overscan edge of the final wide paragraph.
          window.VirtualReasoning.reveal(pane,wide.length*4);
          await sample();
          const boundary=pane.scrollTop;
          for(const dy of [460,490,530,475,520,481]){
            pane.scrollTop=boundary+dy;
            await sample();
          }
          await paint();
          const still=pane.scrollTop;
          for(let f=0;f<6;f++) {
            await sample();
            check(Math.abs(still-pane.scrollTop)<2,'Reasoning continued scrolling at a block boundary');
          }
          pane.scrollTop=0;
          await until(()=>pane.textContent.includes('WIDE'),'Wide reasoning not restored');
          await sample();
        }
        check(seen.size===1,frontend+' reasoning width oscillated '+JSON.stringify([...seen]));
        if (frontend === 'v2') {
          const list = $('#chat-messages');
          list.scrollTop = Math.max(0, list.scrollHeight / 2);
          await paint();
          const anchorTop = list.scrollTop;
          const composer = $('#chat-input');
          composer.value = 'line1\nline2\nline3\nline4\nline5';
          composer.dispatchEvent(new Event('input', { bubbles: true }));
          await paint();
          composer.value = 'line1';
          composer.dispatchEvent(new Event('input', { bubbles: true }));
          await paint();
          check(Math.abs(list.scrollTop - anchorTop) <= 4 || list.scrollHeight - list.clientHeight >= anchorTop, 'V2 composer resize broke scroll anchor');
        }
        result[frontend]=expected;
      }
      return result;
    `);
      console.log('[memory] stable pane widths', widths);
    }
  } catch (error) {
    console.error(
      '[memory] State',
      await run(`return [active()?.id,active()?._replaying,
      document.querySelector('.page.active')?.id,window.__sessionManager.list('chat').map(s=>s.id)]`),
    );
    throw error;
  } finally {
    main.disconnect();
  }
};

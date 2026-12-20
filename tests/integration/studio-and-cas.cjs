/* SPDX-License-Identifier: GPL-3.0-or-later */
module.exports = async (contents, helpers, screenshot) => {
  const run = (body) =>
    contents.executeJavaScript(`(async()=>{${helpers}
    const $=s=>document.querySelector(s);
    const studio=s=>$('.avatar-studio '+s);
    ${body}
  })()`);
  await run(`
    window.navigatePage('settings');window.activateSettingsTab('ai');
    await until(()=>$('#setting-ai-avatar-frame-grid .avatar-studio-open'));
    const grid=$('#setting-ai-avatar-frame-grid');
    check(grid.querySelector('.avatar-legacy')&&!grid.querySelector('.avatar-legacy .avatar-frame-item'),'Legacy should be lazy');
    const frames=["moon","bloom","tide","frost","phoenix","gothic","forest","mikan","pulse","ink"];
    for(const role of ['ai','user','babe']){
      const picker=$('#setting-'+role+'-avatar-frame-grid');
      await until(()=>picker.querySelectorAll('.frame-thumb image').length===frames.length,'Built-in frames missing for '+role);
    }
    grid.querySelector('.avatar-legacy').open=true;
    await until(()=>grid.querySelector('.avatar-legacy .frame-thumb'),'Legacy preview did not load');
    grid.querySelector('.avatar-legacy').open=false;
    grid.querySelector('.avatar-studio-open').click();
    await until(()=>$('.avatar-studio[open]') && studio('.studio-library')?.textContent);
    const cards=[...document.querySelectorAll('.studio-curated [data-curated]')];
    check(cards.length===frames.length,'Curated frame count mismatch');
    for(const id of frames){
      const card=cards.find(el=>el.dataset.curated===id);
      check(card?.textContent.trim(),'Missing frame label '+id);
      const img=card.querySelector('img');
      await img.decode();
      check(img.naturalWidth===img.naturalHeight,'Frame must be square '+id);
      card.click();
      await until(()=>!card.disabled,'Frame selection timed out '+id);
      check((await window.api.getSettings()).aiPersona.avatarFrame===id,'Frame selection not saved '+id);
      check(card.getAttribute('aria-pressed')==='true','Selection indicator missing '+id);
      for(const selector of ['.studio-compose [data-preview]','#setting-ai-avatar-preview','#agent-avatar-display']){
        const overlay=$(selector+' .avatar-frame-overlay image');
        check(overlay?.getAttribute('href').endsWith('/'+id+'.png'),'Wrong frame for '+selector+' '+id);
      }
    }
    await paint();
  `);
  await screenshot('avatar-frames');
  await run(`
    for(const kind of ['avatar','frame']){
      studio('[data-kind]').value=kind;
      studio('[data-kind]').dispatchEvent(new Event('change'));
      studio('textarea').value='test-'+kind;
      studio('[data-generate]').click();
      await until(()=>!studio('[data-generate]').disabled,'Generation timed out');
      check(!studio('[data-save-row]').hidden,'Preview failed '+studio('[role=status]').textContent);
      studio('[data-save]').click();
      await until(()=>!studio('[data-save]').disabled);
      const row=[...document.querySelectorAll('.studio-item')].find(r=>r.querySelector('input').value==='test-'+kind);
      check(row,'Save failed '+studio('[role=status]').textContent);
      row.querySelector('input').value='saved-'+kind;
      row.querySelector('[data-rename]').click();
      await until(()=>!row.querySelector('[data-rename]').disabled);
      check((await window.avatarStudio.request('list')).some(p=>p.name==='saved-'+kind),'Rename failed');
      for(const [role,field] of [['ai','aiPersona'],['user','userProfile'],['babe','babe']]){
        studio('[data-role]').value=role;
        row.querySelector('[data-apply]').click();
        await until(()=>!row.querySelector('[data-apply]').disabled);
        const current=(await window.api.getSettings())[field];
        check(current[kind==='avatar'?'avatar':'avatarFrame']?.includes('preset-'),'Apply failed '+studio('[role=status]').textContent);
      }
    }
    const first=(await window.avatarStudio.request('list'))[0];
    let blocked=false;
    try{await window.avatarStudio.request('delete',{id:first.id});}catch{blocked=true;}
    check(blocked,'Active preset deleted');
    await paint();
  `);
  await screenshot('avatar-studio');
  await run(`
    $('.avatar-studio').close();
    const settings=await window.api.getSettings();
    for(const k of ['aiPersona','userProfile','babe']){settings[k].avatar='';settings[k].avatarFrame='';}
    await window.api.setSettings(settings);
    for(const p of await window.avatarStudio.request('list')) await window.avatarStudio.request('delete',{id:p.id});
    check(!(await window.avatarStudio.request('list')).length,'Preset deletion failed');
    window.navigatePage('chat');
    const plot=await window.api.casPlot({expr:'f(x)=x²-4; A=(2,1); Circle(A,2)'});
    check(plot.ok,plot.error);
    await until(()=>$('[data-cas-canvas2d]')?.clientWidth&&window.__casPanel?.targets?.length>=3,'No feature points');
    const target=window.__casPanel.targets.find(p=>p.label.includes('极小值'));
    const cv=$('[data-cas-canvas2d]'),r=cv.getBoundingClientRect();
    cv.dispatchEvent(new PointerEvent('pointermove',{clientX:r.left+target.x,clientY:r.top+target.y}));
    check($('[data-cas-coord]').textContent.includes('极小值'),'Extremum hover failed');
    await paint();
  `);
  await screenshot('cas-2d');
  await run(`
    const plot=await window.api.casPlot({view:'3d',expr:'Surface((2+cos(u))cos(v),(2+cos(u))sin(v),sin(u),u,0,2π,v,0,2π); Curve(cos(t),sin(t),t/3,t,-9,9)'});
    check(plot.ok,plot.error);
    await until(()=>$('[data-cas-canvas3d]')?.clientWidth);
    await paint();
    const panel=window.__casPanel;
    await until(()=>panel.snapshot.objects.filter(o=>o.kind.endsWith('3d')&&panel.meshes.get(o)?.faces.length>0).length===2,'Missing mesh');
    await paint();
    await new Promise(resolve=>setTimeout(resolve,200));
  `);
  await screenshot('cas-3d');
  await run(`$('#btn-close-cas').click();`);
};

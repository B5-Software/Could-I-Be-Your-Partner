  // Keep the model output only while the studio is open. Persist a square, bounded PNG.
  async function prepareAvatarAsset(dataUrl, kind) {
    const image = new Image();
    image.src = dataUrl;
    await image.decode();
    const canvas = document.createElement('canvas');
    const size = 512;
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d');
    const side = Math.min(image.naturalWidth,image.naturalHeight);
    ctx.drawImage(image,(image.naturalWidth-side)/2,(image.naturalHeight-side)/2,side,side,0,0,size,size);
    if (kind === 'frame') {
      ctx.globalCompositeOperation='destination-in';
      const mask=ctx.createRadialGradient(256,256,0,256,256,256);
      mask.addColorStop(0.68,'transparent');
      mask.addColorStop(0.705,'black');
      mask.addColorStop(0.98,'black');
      mask.addColorStop(1,'transparent');
      ctx.fillStyle=mask;
      ctx.fillRect(0,0,size,size);
    }
    return canvas.toDataURL('image/png');
  }

  async function openAvatarStudio(role) {
    const dialog=document.createElement('dialog');
    dialog.className='avatar-studio';
    dialog.setAttribute('aria-label',t('v3.ui.fbfbe3bc'));
    dialog.innerHTML=`
      <header><strong><i class="fa-solid fa-wand-magic-sparkles"></i> ${t('v3.ui.fbfbe3bc')}</strong>
        <button type="button" aria-label="${t('ui.common.close')}" data-close><i class="fa-solid fa-xmark"></i></button></header>
      <div class="studio-controls">
        <select aria-label="${t('js.04aavatarstudio.2151f7ff')}" data-role><option value="ai">AI</option><option value="user">User</option><option value="babe">Babe</option></select>
        <select aria-label="${t('js.04aavatarstudio.503ce158')}" data-kind><option value="avatar">${t('ui.settings.labels.avatar')}</option><option value="frame">${t('v3.ui.9756ba06')}</option></select>
      </div>
      <div class="studio-compose">
        <div data-preview></div>
        <div><textarea maxlength="2000" rows="3" placeholder="${t('v3.ui.d8819429')}"></textarea>
          <button type="button" class="btn btn-primary" data-generate>${t('v3.ui.b8a3f851')}</button>
          <small>${t('v3.ui.3689a2a1')}</small>
        </div>
      </div>
      <div class="studio-controls" data-save-row hidden>
        <input maxlength="60" placeholder="${t('v3.ui.a32b088c')}" aria-label="${t('v3.ui.a32b088c')}"><button type="button" class="btn btn-primary" data-save>${t('v3.ui.ce135198')}</button>
      </div>
      <p role="status"></p>
      <strong>${t('v3.ui.910dc059')}</strong>
      <div class="studio-curated"></div>
      <strong>${t('v3.ui.7c663572')}</strong>
      <div class="studio-library"></div>`;
    document.body.append(dialog);
    const $=selector=>dialog.querySelector(selector);
    const target=$('[data-role]'), kind=$('[data-kind]'), prompt=$('textarea'), name=$('input');
    const preview=$('[data-preview]'), status=$('[role=status]'), library=$('.studio-library');
    const request=window.avatarStudio.request;
    const keys={ai:'aiPersona',user:'userProfile',babe:'babe'};
    target.value=role;
    let draft='', settings=await readSettings();
    function showPreview(){
      const profile=settings[keys[target.value]]||{};
      for (const button of dialog.querySelectorAll('[data-curated]')) {
        button.setAttribute('aria-pressed', String(profile.avatarFrame===button.dataset.curated));
      }
      preview.innerHTML=makeBabeFramedAvatarHTML(profile.avatar,target.value);
      if (target.value==='ai') preview.innerHTML=makeFramedAvatarHTML(profile.avatar,true);
      if (!draft) return;
      if (kind.value==='avatar') preview.innerHTML=makeAvatarHTML(draft,false)+makeFrameOverlayHTML(profile.avatarFrame);
      else preview.innerHTML=makeAvatarHTML(profile.avatar,target.value==='ai')+'<img class="studio-frame" alt="" src="'+draft+'">';
    }
    function clearDraft(){
      draft='';
      $('[data-save-row]').hidden=true;
      showPreview();
    }
    function handle(el,action){
      el.onclick=async()=>{
        status.textContent='';
        el.disabled=true;
        try {await action();} catch(e){status.textContent=e.message;}
        finally {el.disabled=false;}
      };
    }
    async function apply(item) {
      const selected=target.value;
      const key=keys[selected];
      const prop=item.kind==='avatar'?'avatar':'avatarFrame';
      if(prop==='avatarFrame') await loadAvatarFrameSVG(item.id);
      const profile={...(await readSettings())[key],[prop]:prop==='avatar'?item.path:item.id};
      settings=await saveSettings({[key]:profile});
      _avatarFrameState[selected]=profile.avatarFrame || null;
      if(key==='aiPersona'){updateAvatarPreview(profile.avatar);updatePersonaDisplay(profile);}
      if(key==='userProfile') updateUserAvatarPreview(profile.avatar);
      if(key==='babe'){updateBabeAvatarPreview(profile.avatar);updateBabePersonaDisplay(profile);}
      if(prop==='avatar' && key!=='babe') window.api.webControlSetAvatars({
        ai:await _avatarMirrorData(settings.aiPersona?.avatar),
        user:await _avatarMirrorData(settings.userProfile?.avatar)
      });
      showPreview();
      await loadAvatarFrames();
      status.textContent=t('js.04aavatarstudio.0dd92fa3')+target.querySelector('[value="'+selected+'"]').textContent;
    }
    async function refresh(){
      const items=await request('list');
      library.replaceChildren();
      if (!items.length) library.textContent=t('v3.ui.5fd41ae5');
      for(const item of items){
        const row=document.createElement('div');
        row.className='studio-item';
        row.innerHTML=t('js.04aavatarstudio.c55749cc');
        const title=row.querySelector('input');
        title.value=item.name;
        row.querySelector('img').src=window.CibypAvatarSource.resolve(item.path);
        row.querySelector('span').textContent=item.kind==='avatar'?t('ui.settings.labels.avatar'):t('v3.ui.9756ba06');
        handle(row.querySelector('[data-apply]'),()=>apply(item));
        handle(row.querySelector('[data-rename]'),async()=>{
          await request('rename',{id:item.id,name:title.value});
          await loadAvatarFrames();
          status.textContent=t('js.04aavatarstudio.e002425c');
        });
        handle(row.querySelector('[data-delete]'),async()=>{
          if (!window.confirm(t('js.04aavatarstudio.72781043')+title.value+'」？')) return;
          await request('delete',{id:item.id});
          if (_frameUrls.has(item.id)) URL.revokeObjectURL(_frameUrls.get(item.id));
          _frameUrls.delete(item.id);
          delete _avatarFrameCache[item.id];
          row.remove();
          await loadAvatarFrames();
        });
        library.append(row);
      }
    }
    target.onchange=showPreview;
    const catalogue=await window.api.avatarFramesList();
    for(const item of (catalogue.frames||[]).filter(f=>!f.legacy && !f.id.startsWith('preset-'))){
      const button=document.createElement('button');
      button.dataset.curated=item.id;
      button.type='button';
      button.innerHTML='<img src="../assets/avatar-frames/'+item.file+'" alt=""><span>'+escapeHtml(item.name)+'</span>';
      handle(button,()=>apply({...item,kind:'frame'}));
      $('.studio-curated').append(button);
    }
    kind.onchange=clearDraft;
    handle($('[data-generate]'),async()=>{
      if(!prompt.value.trim()) throw Error(t('v3.bridge.ee1f4892'));
      const instruction=kind.value==='avatar'?'Square profile portrait, centered subject, face fully visible within a circular crop, no letters.':'Square circular avatar frame only, intricate ornament in a ring from 70% to 98% of radius, transparent empty center and corners, no face, no text.';
      kind.disabled=true;
      status.textContent=t('js.04aavatarstudio.3885305c');
      try {
        const result=await window.avatarStudio.generate(instruction+' '+prompt.value.trim());
        if(!dialog.open) return;
        if(!result.ok) throw Error(result.error);
        draft=await prepareAvatarAsset(result.dataUrl,kind.value);
        showPreview();
        $('[data-save-row]').hidden=false;
        name.value=prompt.value.trim().slice(0,24);
        status.textContent=t('v3.ui.95cc215d');
      } finally {kind.disabled=false;}
    });
    handle($('[data-save]'),async()=>{
      if(!draft) return;
      await request('save',{name:name.value,kind:kind.value,dataUrl:draft});
      clearDraft();
      await refresh();
      await loadAvatarFrames();
      status.textContent=t('js.04aavatarstudio.1020dc8f');
    });
    $('[data-close]').onclick=()=>dialog.close();
    dialog.onclose=()=>dialog.remove();
    dialog.showModal();
    prompt.focus();
    showPreview();
    try {await refresh();} catch(e){status.textContent=e.message;}
  }

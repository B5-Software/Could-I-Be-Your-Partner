  // ---- Babe 模式附件功能（与 Chat 模式独立，避免冲突）----
  let babeAttachments = [];
  const babeAttachmentsPreview = document.getElementById('babe-attachments-preview');

  function renderBabeAttachments() {
    if (!babeAttachmentsPreview) return;
    if (babeAttachments.length === 0) {
      babeAttachmentsPreview.classList.add('hidden');
      babeAttachmentsPreview.innerHTML = '';
      return;
    }
    babeAttachmentsPreview.classList.remove('hidden');
    babeAttachmentsPreview.innerHTML = babeAttachments.map((att, i) => `
      <div class="attachment-item">
        <i class="fa-solid ${att.isImage ? 'fa-image' : 'fa-file'}"></i>
        ${attachmentPreviewCopy(att)}
        <button type="button" class="btn-icon attachment-remove" data-index="${i}" aria-label="${escapeHtml(t('ui.attachments.remove'))}"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
      </div>
    `).join('');
    babeAttachmentsPreview.querySelectorAll('.attachment-remove').forEach(btn => {
      btn.addEventListener('click', () => {
        babeAttachments.splice(parseInt(btn.dataset.index), 1);
        renderBabeAttachments();
      });
    });
  }

  async function copyBabeAttachmentsToWorkspace(attachments) {
    const workspacePath = babeAgent?.workspacePath;
    if (!workspacePath || !attachments || attachments.length === 0) return;
    // 仅用于路径比较的规范化（平台无关），写入文件系统时仍用原始路径
    const norm = (p) => String(p || '').replace(/\\/g, '/');
    const normalizedWorkspace = norm(workspacePath).replace(/\/+$/, '');
    await window.api.makeDirectory(workspacePath);
    const pending = attachments.map(att => att.pendingSave).filter(Boolean);
    if (pending.length > 0) await Promise.all(pending);
    for (const att of attachments) {
      if (!att.path) continue;
      if (norm(att.path).startsWith(normalizedWorkspace + '/')) continue;
      const safeName = (att.name || 'attachment').replace(/[\\/:*?"<>|]/g, '_');
      const destPath = `${workspacePath}/${safeName}`;
      const copyResult = await window.api.copyFile(att.path, destPath);
      if (copyResult.ok) {
        att.originalPath = att.path;
        att.hostPath = destPath;
        // 运行位置=虚拟机：path 翻译为 VM 内路径（未就绪/本机模式则原样）
        att.path = (typeof window.api?.runtimeToVmPath === 'function')
          ? (await window.api.runtimeToVmPath(destPath).then(r => (r && r.ok && r.path) ? r.path : destPath).catch(() => destPath))
          : destPath;
      }
    }
  }

  // Babe 附件按钮
  document.getElementById('btn-babe-attach-file')?.addEventListener('click', async () => {
    const result = await chooseAttachmentFiles(document.getElementById('btn-babe-attach-file'), { multiple: true });
    if (result.ok && result.paths) {
      for (const p of result.paths) {
        const name = result.files?.find(file => file.path === p)?.name || p.split(/[\\/]/).pop();
        const isImage = /\.(png|jpg|jpeg|gif|bmp|webp|svg)$/i.test(name);
        babeAttachments.push({ name, path: p, isImage });
      }
      renderBabeAttachments();
    }
  });

  // Babe 输入框粘贴图片
  document.getElementById('babe-chat-input')?.addEventListener('paste', async (e) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.type.startsWith('image/')) {
        e.preventDefault();
        const file = item.getAsFile();
        if (file) {
          const name = `paste-${Date.now()}.png`;
          const arrayBuffer = await file.arrayBuffer();
          const result = await window.api.saveUploadedFile(name, arrayBuffer);
          if (result.ok) {
            babeAttachments.push({ name, path: result.path, isImage: true });
            renderBabeAttachments();
          }
        }
      }
    }
  });

  // 发送 Babe 消息
  async function sendBabeMessage() {
    const input = document.getElementById('babe-chat-input');
    if (!input) return;
    if (window.CibypHandleCompactInput?.(input)) return;
    const text = input.value.trim();
    const quote = sessionManager?.getActive('babe')?.draftQuote;
    if (!text && !quote && babeAttachments.length === 0) return;
    if (!babeAgent) {
      const ok = await initBabeAgent();
      if (!ok) return;
    }
    if (babeAgent.running) {
      window.showMessageModal(t('js.05babeattachments.ca8200e0'), t('ui.language.notice'), 'warning');
      return;
    }
    const babeSession = sessionManager?.getByAgent(babeAgent);
    const owner = babeAgent;
    if (babeSession && !babeAgent.running && !sessionManager.requestStart(babeSession)) {
      const queued = babeAttachments.map(att => ({
        name: att.name,
        path: att.path,
        isImage: att.isImage
      }));
      clearDraftQuote(babeSession, quote);
      addBabeMessage('user', text, queued, quote);
      input.value = '';
      babeAttachments = [];
      renderBabeAttachments();
      sessionManager.queue(babeSession, { text, attachments: queued, quote });
      addBabeMessage('system', t('js.15sendmessage.21612f6c'));
      return;
    }
    // 复制附件到工作区并处理（OCR/文本提取）
    const attachments = [...babeAttachments];
    babeAttachments = [];
    renderBabeAttachments();
    try {
      await copyBabeAttachmentsToWorkspace(attachments);
      for (const att of attachments) {
        if (att && 'pendingSave' in att) delete att.pendingSave;
        if (att.isImage && att.path) {
          try {
            const ocrResult = await window.api.ocrRecognize(att.path);
            if (ocrResult.ok && ocrResult.text) att.ocrText = ocrResult.text;
          } catch (e) { console.error('OCR error:', e); }
        } else if (att.path) {
          const ext = att.name.split('.').pop().toLowerCase();
          const officeFormats = ['docx', 'xlsx', 'pptx', 'doc', 'xls', 'ppt', 'pdf', 'odt', 'ods', 'odp'];
          if (officeFormats.includes(ext)) {
            try {
              const importResult = await window.api.knowledgeImportFile(att.path, owner.workspacePath);
              if (importResult.ok && importResult.content) att.extractedText = importResult.content;
            } catch (e) { console.error('Document extraction error:', e); }
          }
        }
      }
      const cleanAttachments = typeof sanitizeAttachmentsForSend === 'function'
        ? sanitizeAttachmentsForSend(attachments)
        : attachments;
      // 显示用户消息（含附件标记）
      clearDraftQuote(babeSession, quote);
      if (!babeSession || babeSession.active) {
        addBabeMessage('user', text, cleanAttachments, quote);
        input.value = '';
        input.style.height = 'auto';
        WebUIMirror.pushDomEvent({ type: 'dom_value', selector: '#babe-chat-input', value: '' });
      } else if (babeSession.draft.trim() === text) babeSession.draft = '';
      // 发送给 Agent（带附件，复用 Agent.sendMessage 的多模态注入逻辑）
      await owner.sendMessage(text, cleanAttachments, { quote });
    } catch (e) {
      console.error('[babe-send] failed:', e);
      if (owner === babeAgent) addBabeMessage('system', t('js.05babeattachments.06f4db54') + (e?.message || String(e)));
      if (typeof showToast === 'function') showToast(e?.message || t('js.05babeattachments.e767d34c'), 'error');
    }
  }

  // Babe 历史页面

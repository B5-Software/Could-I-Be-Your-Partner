  function showImageContextMenu(e, imageUrl, localPath = localPathFromUrl(imageUrl)) {
    // 移除已存在的菜单
    const existingMenu = document.querySelector('.image-context-menu');
    if (existingMenu) existingMenu.remove();

    const menu = document.createElement('div');
    menu.className = 'image-context-menu';
    menu.style.cssText = `
      position: fixed;
      left: ${e.clientX}px;
      top: ${e.clientY}px;
      background: var(--bg-primary);
      border: 1px solid var(--border-color);
      border-radius: 6px;
      box-shadow: 0 4px 12px rgba(0,0,0,0.3);
      padding: 4px 0;
      z-index: 10000;
      min-width: 120px;
    `;

    const menuItems = [
      {
        icon: 'fa-magnifying-glass-plus',
        label: t('ui.image.preview'),
        action: () => openImageModal(imageUrl, { path: localPath })
      },
      {
        icon: 'fa-copy',
        label: t('ui.image.copy'),
        action: () => copyChatImage(imageUrl)
      },
      {
        icon: 'fa-floppy-disk',
        label: t('ui.image.saveTitle'),
        action: () => saveChatImage(imageUrl, localPath)
      },
      {
        icon: 'fa-folder-open',
        label: t('ui.image.openFolder'),
        action: () => openImageInFolder(localPath || imageUrl)
      }
    ];

    menuItems.forEach(item => {
      const menuItem = document.createElement('div');
      menuItem.style.cssText = `
        padding: 8px 16px;
        cursor: pointer;
        display: flex;
        align-items: center;
        gap: 10px;
        transition: background 0.2s;
      `;
      menuItem.innerHTML = `<i class="fa-solid ${item.icon}" style="width:16px"></i><span>${escapeHtml(item.label)}</span>`;

      menuItem.addEventListener('mouseenter', () => {
        menuItem.style.background = 'var(--bg-hover)';
      });
      menuItem.addEventListener('mouseleave', () => {
        menuItem.style.background = 'transparent';
      });
      menuItem.addEventListener('click', () => {
        item.action();
        menu.remove();
      });

      menu.appendChild(menuItem);
    });

    document.body.appendChild(menu);

    // 点击其他地方关闭菜单
    const closeMenu = (evt) => {
      if (!menu.contains(evt.target)) {
        menu.remove();
        document.removeEventListener('click', closeMenu);
      }
    };
    setTimeout(() => document.addEventListener('click', closeMenu), 100);
  }

  // 提取消息正文纯文本（排除推理过程、工具调用卡片、时间戳等）
  function getMessagePlainText(messageElement) {
    const body = messageElement && messageElement.querySelector('.message-body');
    const root = body || messageElement;
    if (!root) return '';
    const clone = root.cloneNode(true);
    clone.querySelectorAll('.reasoning-section, .tool-call, .message-time, .message-avatar, .msg-actions, .message-actions, .message-edit-actions').forEach((n) => n.remove());
    let text = clone.innerText || '';
    text = text.replace(/<reasoning[\s\S]*?<\/reasoning>/gi, '').replace(/<thinking[\s\S]*?<\/thinking>/gi, '');
    return text.trim();
  }

  // 右键菜单条目
  function makeMenuEntry(icon, label, color) {
    const item = document.createElement('button'); item.type = 'button'; item.className = 'message-context-action';
    item.style.cssText = `
      padding: 8px 16px;
      cursor: pointer;
      display: flex;
      align-items: center;
      gap: 10px;
      white-space: nowrap;
      color: ${color || 'var(--text-primary)'};
    `;
    // 图标固定宽度并居中，保证不同图标下文字始终左对齐
    const iconEl = document.createElement('i');
    iconEl.className = `fa-solid ${icon}`;
    iconEl.style.cssText = 'width: 20px; flex-shrink: 0; text-align: center; font-size: 13px;';
    const labelEl = document.createElement('span');
    labelEl.textContent = label;
    item.append(iconEl, labelEl);
    item.addEventListener('mouseenter', () => {
      item.style.backgroundColor = 'var(--bg-hover)';
    });
    item.addEventListener('mouseleave', () => {
      item.style.backgroundColor = 'transparent';
    });
    return item;
  }

  // 显示消息右键菜单
  function showMessageContextMenu(e, messageElement, role) {
    // 移除已存在的菜单
    const existingMenu = document.querySelector('.message-context-menu');
    if (existingMenu) existingMenu.remove();

    const menu = document.createElement('div');
    menu.className = 'message-context-menu';
    menu.style.cssText = `
      position: fixed;
      left: ${e.clientX}px;
      top: ${e.clientY}px;
      background: var(--bg-primary);
      border: 1px solid var(--border-color);
      border-radius: 6px;
      box-shadow: 0 4px 12px rgba(0,0,0,0.3);
      padding: 4px 0;
      z-index: 10000;
      min-width: 160px;
    `;

    // 朗读：清空当前朗读队列并朗读本条消息
    const speakItem = makeMenuEntry('fa-volume-high', t('js.08messagecontextmenu.8f84b8a0'));
    speakItem.addEventListener('click', async () => {
      menu.remove();
      const text = getMessagePlainText(messageElement);
      if (!text) return;
      if (typeof window.VoiceUI !== 'object' || typeof window.VoiceUI.speakText !== 'function') return;
      const s = await window.api.getSettings();
      if (!s || (s.voice && s.voice.ttsEnabled === false)) {
        if (typeof window.showToast === 'function') window.showToast(t('js.08messagecontextmenu.7f2bdcfb'), 'error', 4000);
        return;
      }
      window.VoiceUI.speakText(text);
    });

    const mode = messageElement.closest('#page-babe') ? 'babe' : messageElement.closest('#page-code') ? 'code' : 'chat';
    const ids = messageElement.dataset.messageId ? [messageElement.dataset.messageId] : [];
    const deleteItem = makeMenuEntry('fa-trash-can', t(role === 'user' ? 'ui.messageEdit.deleteTurn' : 'ui.messageEdit.deleteMessage', role === 'user' ? t('js.08messagecontextmenu.d0454008') : t('core.messagemanager.c5dc622a')), 'var(--danger)');
    deleteItem.dataset.messageAction = 'delete'; deleteItem.disabled = !ids.length;
    deleteItem.onclick = () => { closeMenu(); window.CibypMessages.remove({mode, ids}).catch(error => showToast(error.message,'error')); };
    const deleteAfter = makeMenuEntry('fa-clock-rotate-left', t('ui.messageEdit.deleteFromHere'));
    deleteAfter.dataset.messageAction = 'delete-after'; deleteAfter.disabled = !ids.length;
    deleteAfter.onclick = () => { closeMenu(); window.CibypMessages.remove({mode, ids, fromHere:true}).catch(error => showToast(error.message,'error')); };
    const menuItem = makeMenuEntry('fa-comments', t('ui.messageEdit.title'));
    menuItem.dataset.messageAction = 'manage';
    menuItem.addEventListener('click', () => {
      closeMenu();
      window.CibypMessages.open({mode, ids}).catch(error => showToast(error.message, 'error'));
    });

    menu.append(speakItem, deleteItem, deleteAfter, menuItem);
    document.body.appendChild(menu);
    const bounds = menu.getBoundingClientRect();
    menu.style.left = Math.max(8, Math.min(e.clientX, innerWidth - bounds.width - 8)) + 'px';
    menu.style.top = Math.max(8, Math.min(e.clientY, innerHeight - bounds.height - 8)) + 'px';

    function closeMenu() { menu.remove(); document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', escape, true); }
    function outside(event) { if (!menu.contains(event.target)) closeMenu(); }
    function escape(event) { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeMenu(); } }
    document.addEventListener('pointerdown', outside, true); document.addEventListener('keydown', escape, true);
  }

  // ---- 图片预览灯箱：缩放 / 拖拽 / 下载 / 复制 / 打开位置 / Esc ----

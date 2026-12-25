  const notifyToggles = [
    { id: 'setting-notify-enabled', key: 'enabled' },
    { id: 'setting-notify-approval', key: 'approval' },
    { id: 'setting-notify-session-done', key: 'sessionDone' },
    { id: 'setting-notify-question', key: 'question' },
    { id: 'setting-notify-present', key: 'present' },
    { id: 'setting-notify-babe-proactive', key: 'babeProactive' },
    { id: 'setting-notify-update', key: 'updateAvailable' }
  ];
  notifyToggles.forEach(({ id, key }) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('change', async () => {
      const s = await readSettings();
      if (!s.notifications) s.notifications = {};
      s.notifications[key] = el.checked;
      await saveSettings(s);
    });
  });
  const btnNotifyTest = document.getElementById('btn-notify-test');
  if (btnNotifyTest) {
    btnNotifyTest.addEventListener('click', async () => {
      try {
        const r = await window.api.sendNotification({
          title: t('v3.ui.86dfb7d8'),
          body: t('v3.ui.0e49f687')
        });
        if (!r?.ok) {
          alert(t('js.37notificationssettings.f2ee4f39') + (r?.error || t('js.37notificationssettings.b98c9d9d')));
        }
      } catch (e) {
        alert(t('js.37notificationssettings.1d077a56') + e.message);
      }
    });
  }

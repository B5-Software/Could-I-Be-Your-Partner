/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * This file is part of Could I Be Your Partner.
 *
 * 主窗口语音控制器：
 *   - 输入框语音听写（麦克风按钮 / 全局热键）
 *   - AI 流式回复的实时 TTS 播报（SentenceFeeder → 主进程合成 → 流式播放）
 *   - 打断（barge-in）：开始说话/唤醒即停止播报
 */

'use strict';

(function () {
  const browserClient = /^https?:$/.test(location.protocol);
  const voiceClientId = browserClient ? crypto.randomUUID() : 'main';
  const DICTATION_SESSION = voiceClientId + '-dictation';
  const TTS_REQ_PREFIX = voiceClientId + '-tts';

  let settings = null;
  let mic = null;
  let player = null;
  let feeder = null;
  let dictating = false;
  let dictationBaseText = '';
  let dictationInput = null; // 本次听写固定的目标输入框
  let streamFeedActive = false; // 当前是否有 LLM 流在投喂
  let fedAnyChunk = false;
  let ttsReqCounter = 0;
  // 已派发 TTS 合成请求（含排队/合成中/播放中）标记：
  // 让"停止"按钮在点击朗读的瞬间立即出现，不必等首块音频返回。
  let ttsPending = false;
  let ttsPendingTimer = null; // 合成迟迟无回调的兜底，防止按钮永久悬挂

  function voiceCfg() {
    return (settings && settings.voice) || {};
  }
  function sttEnabled() { return voiceCfg().sttEnabled !== false; }
  function ttsOn() { return voiceCfg().ttsEnabled === true; }
  function autoSpeakOn() { return ttsOn() && voiceCfg().ttsAutoSpeak === true; }

  // 当前激活模式所属的输入框：'chat' | 'code' | 'babe'
  function getActiveMode() {
    if (typeof window.getCurrentMode === 'function') {
      const m = window.getCurrentMode();
      if (m === 'code' || m === 'babe') return m;
    }
    // 兜底：从激活页面推断
    if (document.getElementById('page-code')?.classList.contains('active')) return 'code';
    if (document.getElementById('page-babe')?.classList.contains('active')) return 'babe';
    return 'chat';
  }

  const INPUT_ID = { chat: 'chat-input', code: 'code-chat-input', babe: 'babe-chat-input' };
  const MIC_ID = { chat: 'btn-mic', code: 'btn-code-mic', babe: 'btn-babe-mic' };

  function getChatInput() {
    const mode = getActiveMode();
    return document.getElementById(INPUT_ID[mode]) || document.getElementById('chat-input');
  }

  function getMicButtons() {
    return Object.values(MIC_ID).map(id => document.getElementById(id)).filter(Boolean);
  }

  function ensurePlayer() {
    if (!player) {
      player = new VoicePlayer();
      player.setVolume(voiceCfg().ttsVolume != null ? voiceCfg().ttsVolume : 1.0);
      // 所有流播完/被清空后，主窗口可刷新"停止"按钮可见性
      player.onAllDrained = () => {
        ttsPending = false;
        clearTtsPendingTimer();
        if (typeof window.onVoicePlaybackIdle === 'function') {
          try { window.onVoicePlaybackIdle(); } catch (_) {}
        }
      };
    }
    return player;
  }

  function ensureFeeder() {
    if (!feeder) {
      feeder = new SentenceFeeder({
        langOverride: voiceCfg().ttsLang || 'auto',
        enabled: () => true, // speak 调用方自行判断开关
        speak: (sentence, lang) => {
          if (!window.api || !window.api.voiceTtsSpeak) return;
          const reqId = `${TTS_REQ_PREFIX}-${ttsReqCounter}`;
          ttsPending = true;
          armTtsPendingTimer();
          window.api.voiceTtsSpeak({
            reqId,
            text: sentence,
            lang,
            speed: voiceCfg().ttsSpeed != null ? voiceCfg().ttsSpeed : 1.0,
          }).catch(() => {});
          // 合成请求派发后立即让 UI 显示"停止"按钮（不必等首块音频返回）
          if (typeof window.onVoicePlaybackActive === 'function') {
            try { window.onVoicePlaybackActive(); } catch (_) {}
          }
        },
      });
    }
    feeder.opts.langOverride = voiceCfg().ttsLang || 'auto';
    return feeder;
  }

  // ---------- 听写 ----------
  async function startDictation() {
    if (dictating || !sttEnabled()) return;
    if (!window.api || !window.api.voiceSttStart) return;
    try {
      // 开始说话即打断播报
      stopSpeaking();
      const r = await window.api.voiceSttStart({ sessionId: DICTATION_SESSION });
      if (!r || !r.ok) throw new Error(r && r.error ? r.error : 'stt start failed');
      if (!r.browserRecognition) {
        if (!mic) mic = new VoiceMic();
        mic.onChunk = (buf) => window.api.voiceSendAudio('stt', DICTATION_SESSION, buf);
        mic.onLevel = null;
        await mic.start();
      }
      dictating = true;
      dictationInput = getChatInput();
      const input = dictationInput;
      if (input) {
        dictationBaseText = input.value;
        input.dataset.origPlaceholder = input.placeholder;
        input.placeholder = t('js.voiceui.0cebd851');
        input.focus();
      }
      updateMicButton(true);
    } catch (e) {
      try { await mic?.stop(); await window.api.voiceSttCancel(DICTATION_SESSION); } catch (_) {}
      dictating = false;
      updateMicButton(false);
      if (typeof window.showToast === 'function') {
        window.showToast(t('js.voiceui.c6e5058c') + (e && e.message ? e.message : e), 'error', 4000);
      }
    }
  }

  async function stopDictation(cancel) {
    if (!dictating) return;
    dictating = false;
    updateMicButton(false);
    try { if (mic) await mic.stop(); } catch (_) {}
    const input = dictationInput;
    dictationInput = null;
    if (input) input.placeholder = input.dataset.origPlaceholder || input.placeholder;
    try {
      if (cancel) await window.api.voiceSttCancel(DICTATION_SESSION);
      else await window.api.voiceSttStop(DICTATION_SESSION);
      if (cancel) {
        // 还原听写前文本
        if (input) input.value = dictationBaseText;
      }
    } catch (_) {}
  }

  function toggleDictation() {
    if (dictating) stopDictation(false);
    else startDictation();
  }

  function updateMicButton(active) {
    const activeId = MIC_ID[getActiveMode()];
    getMicButtons().forEach(btn => {
      const isActive = active && btn.id === activeId;
      btn.classList.toggle('mic-active', isActive);
      const icon = btn.querySelector('i');
      if (icon) icon.className = isActive ? 'fa-solid fa-stop' : 'fa-solid fa-microphone';
    });
  }

  // ---------- TTS 播报 ----------
  function stopSpeaking() {
    ttsPending = false;
    clearTtsPendingTimer();
    try { if (window.api && window.api.voiceTtsStop) window.api.voiceTtsStop(); } catch (_) {}
    try { if (player) player.stop(); } catch (_) {}
    try { if (feeder) feeder.cancel(); } catch (_) {}
    streamFeedActive = false;
    fedAnyChunk = false;
    ttsReqCounter++;
  }

  // 合成任务兜底：派发后长时间既无音频也无完成/错误回调时，解除 pending 标记并通知 UI 隐藏停止按钮
  function armTtsPendingTimer() {
    clearTtsPendingTimer();
    ttsPendingTimer = setTimeout(() => {
      ttsPendingTimer = null;
      if (ttsPending) {
        ttsPending = false;
        if (typeof window.onVoicePlaybackIdle === 'function') {
          try { window.onVoicePlaybackIdle(); } catch (_) {}
        }
      }
    }, 45000);
  }
  function clearTtsPendingTimer() {
    if (ttsPendingTimer) { clearTimeout(ttsPendingTimer); ttsPendingTimer = null; }
  }

  // 仅接受当前一代（counter）的 TTS 音频/完成消息，丢弃被掐掉后的陈腐包
  function isTtsCurrent(msg) {
    if (!msg || !msg.reqId || String(msg.reqId).indexOf(TTS_REQ_PREFIX) !== 0) return false;
    const parts = String(msg.reqId).split('-');
    const gen = parseInt(parts[parts.length - 1], 10);
    return Number.isFinite(gen) && gen === ttsReqCounter;
  }

  /** agent.js 流式钩子：token 增量 */
  function feedStreamChunk(content) {
    if (!autoSpeakOn()) return;
    if (!content) return;
    if (!streamFeedActive) {
      streamFeedActive = true;
      fedAnyChunk = false;
      ensureFeeder().reset();
      ttsReqCounter++;
    }
    fedAnyChunk = true;
    feeder.push(content);
  }

  /** agent.js 流式钩子：结束（data 为最终消息，用于非流式回退） */
  function feedStreamEnd(finalContent) {
    if (!autoSpeakOn()) { streamFeedActive = false; fedAnyChunk = false; return; }
    if (!streamFeedActive && !fedAnyChunk && finalContent) {
      // 非流式路径：一次性播报最终文本
      ensureFeeder().reset();
      feeder.push(finalContent);
    }
    if (feeder) feeder.flush();
    streamFeedActive = false;
    fedAnyChunk = false;
  }

  /** 手动朗读一段文本（设置页试听 / 消息喇叭按钮） */
  function speakText(text, lang) {
    if (!ttsOn() || !text) return;
    stopSpeaking();
    ensureFeeder().reset();
    const f = ensureFeeder();
    const prevOverride = f.opts.langOverride;
    if (lang) f.opts.langOverride = lang;
    f.push(text);
    f.flush();
    f.opts.langOverride = prevOverride;
  }

  // ---------- 事件接线 ----------
  function wireEvents() {
    if (!window.api) return;
    if (window.api.onVoiceSttPartial) {
      window.api.onVoiceSttPartial((msg) => {
        if (!msg || msg.sessionId !== DICTATION_SESSION || !dictating) return;
        const input = dictationInput;
        if (!input) return;
        const sep = dictationBaseText && !/\s$/.test(dictationBaseText) ? ' ' : '';
        input.value = dictationBaseText + (msg.text ? sep + msg.text : '');
        input.dispatchEvent(new Event('input', { bubbles: true })); // 触发自动增高
        input.scrollTop = input.scrollHeight;
        // 说出发送关键词 → 自动停止听写，final 事件里剥离关键词并自动发送
        const text = (msg.text || '').trim();
        const kws = (voiceCfg().sttSendKeywords || []).filter(Boolean);
        if (text && kws.length && kws.some((k) => k && text.endsWith(k))) {
          stopDictation(false);
        }
      });
    }

    if (window.api.onVoiceSttFinal) {
      window.api.onVoiceSttFinal((msg) => {
        if (!msg || msg.sessionId !== DICTATION_SESSION) return;
        if (msg.browserRecognition && dictating) void stopDictation(false);
        // 优先用本次听写固定的目标框；停止后可能已置空，回退到当前激活输入框
        const input = dictationInput || getChatInput();
        if (!input) return;
        let finalText = (msg.text || '').trim();
        const sep = dictationBaseText && !/\s$/.test(dictationBaseText) ? ' ' : '';
        // 结尾说指定关键词 → 去掉关键词并自动发送本条消息
        const kws = (voiceCfg().sttSendKeywords || []).filter(Boolean);
        const hit = kws.find(k => finalText.endsWith(k));
        if (hit) {
          finalText = finalText.slice(0, finalText.length - hit.length).trim();
          const sendText = finalText ? dictationBaseText + sep + finalText : dictationBaseText;
          input.value = sendText;
          input.dispatchEvent(new Event('input', { bubbles: true }));
          dictationInput = null;
          setTimeout(() => {
            input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
          }, 30);
          return;
        }
        input.value = finalText ? dictationBaseText + sep + finalText : dictationBaseText;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.focus();
      });
    }
    if (window.api.onVoiceTtsAudio) {
      window.api.onVoiceTtsAudio((msg) => {
        if (!isTtsCurrent(msg)) return;
        armTtsPendingTimer();
        ensurePlayer().push(msg.reqId, msg.samples, msg.sampleRate);
        // 语音开始/继续播放：主窗口据此刷新"停止"按钮可见性
        if (typeof window.onVoicePlaybackActive === 'function') {
          try { window.onVoicePlaybackActive(); } catch (_) {}
        }
      });
    }
    if (window.api.onVoiceTtsDone) {
      window.api.onVoiceTtsDone((msg) => {
        if (!isTtsCurrent(msg)) return;
        ensurePlayer().finish(msg.reqId);
      });
    }
    if (window.api.onVoiceTtsError) {
      window.api.onVoiceTtsError((msg) => {
        if (isTtsCurrent(msg)) {
          ttsPending = false;
          clearTtsPendingTimer();
        }
        if (typeof window.showToast === 'function' && msg && msg.error) {
          window.showToast(t('js.voiceui.90105185') + msg.error, 'warn', 4000);
        }
        if (player && msg && msg.reqId) player.stop(String(msg.reqId));
      });
    }
    if (window.api.onVoiceHotkeyToggle) {
      window.api.onVoiceHotkeyToggle(() => toggleDictation());
    }
    if (window.api.onVoiceWake) {
      window.api.onVoiceWake(() => stopSpeaking());
    }
    if (window.api.onVoiceError) {
      window.api.onVoiceError((msg) => {
        if (msg?.sessionId === DICTATION_SESSION && dictating) void stopDictation(true);
        if (typeof window.showToast === 'function' && msg && msg.error) {
          window.showToast(t('js.voiceui.afbd7b1a') + msg.error, 'warn', 4000);
        }
      });
    }
  }

  function bindMicButton() {
    getMicButtons().forEach(btn => btn.addEventListener('click', () => toggleDictation()));
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && dictating) stopDictation(true);
    });
  }

  /** 由 app.js 在设置加载/保存后调用 */
  function applySettings(s) {
    settings = s;
    if (player) player.setVolume(voiceCfg().ttsVolume != null ? voiceCfg().ttsVolume : 1.0);
    if (feeder) feeder.opts.langOverride = voiceCfg().ttsLang || 'auto';
    // 总开关关闭时立即停止播报与听写
    if (!ttsOn()) stopSpeaking();
    if (!sttEnabled() && dictating) stopDictation(true);
  }

  function refreshMicVisibility() {
    if (!window.api || !window.api.voiceGetStatus) return;
    window.api.voiceGetStatus()
      .then((s) => {
        // 麦克风依赖语音识别（STT）：只要 STT 模型就绪就显示，其他能力缺失不影响
        const sttReady = s && s.capabilities && s.capabilities.stt
          ? s.capabilities.stt.ready !== false
          : (s && s.modelsReady !== false);
        const ok = !!(s && s.supported !== false && sttReady);
        getMicButtons().forEach(btn => { btn.hidden = !ok; });
      })
      .catch(() => { getMicButtons().forEach(btn => { btn.hidden = true; }); });
  }

  function init() {
    bindMicButton();
    wireEvents();
    // 麦克风按钮默认隐藏（index.html hidden）；平台可用且模型就绪后显示。
    refreshMicVisibility();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  window.VoiceUI = {
    applySettings,
    feedStreamChunk,
    feedStreamEnd,
    speakText,
    stopSpeaking,
    toggleDictation,
    startDictation,
    stopDictation,
    refreshMicVisibility,
    isSpeaking: () => {
      const p = player ? (player.playing || false) : false;
      return p || ttsPending || (browserClient && !!(window.speechSynthesis?.speaking || window.speechSynthesis?.pending));
    },
    get dictating() { return dictating; },
  };
  window.addEventListener('pagehide', () => { dictating = false; mic?.stop().catch(() => {}); stopSpeaking(); });
})();

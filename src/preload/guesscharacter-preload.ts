import type { ContextBridge, IpcRenderer } from 'electron';

const { contextBridge, ipcRenderer } = require('electron') as {
  contextBridge: ContextBridge;
  ipcRenderer: IpcRenderer;
};

contextBridge.exposeInMainWorld('gameAPI', {
  decisionCall: (payload: unknown) => ipcRenderer.invoke('decision:call', payload),
  decisionNoul: (payload: unknown) => ipcRenderer.invoke('decision:noul', payload),
  decisionChoice: (payload: unknown) => ipcRenderer.invoke('decision:choice', payload),
  getGameConfig: () => ipcRenderer.invoke('guesscharacter:getConfig'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  getTheme: () => ipcRenderer.invoke('theme:get'),
  onThemeChanged: (cb: (data: unknown) => void) => {
    const l = (_: unknown, d: unknown) => cb(d);
    ipcRenderer.on('theme:changed', l);
    return () => ipcRenderer.removeListener('theme:changed', l);
  },
  onThemeApply: (cb: (data: unknown) => void) => {
    const l = (_: unknown, d: unknown) => cb(d);
    ipcRenderer.on('theme:apply', l);
    return () => ipcRenderer.removeListener('theme:apply', l);
  },
  onSettingsChanged: (cb: (data: unknown) => void) => {
    const l = (_: unknown, d: unknown) => cb(d);
    ipcRenderer.on('settings:changed', l);
    return () => ipcRenderer.removeListener('settings:changed', l);
  },
  chatLLM: (messages: unknown, options: unknown) =>
    ipcRenderer.invoke('llm:chat', messages, options),
  closeWindow: () => ipcRenderer.invoke('guesscharacter:close'),
  reportResult: (result: unknown) =>
    ipcRenderer.send('game:result', { game: 'guessCharacter', result }),
  trngGetSeed: () => ipcRenderer.invoke('game:trngGetSeed'),
  avatarFramesGet: (id: unknown) => ipcRenderer.invoke('avatar-frames:get', id),
});

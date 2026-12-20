'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const listen = (channel) => (cb) => {
  const handler = (_e, payload) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};

contextBridge.exposeInMainWorld('api', {
  getState: () => ipcRenderer.invoke('get-state'),
  saveSettings: (patch) => ipcRenderer.invoke('save-settings', patch),
  saveApiKey: (key) => ipcRenderer.invoke('save-api-key', key),
  pickImages: () => ipcRenderer.invoke('pick-images'),
  checkContent: (input) => ipcRenderer.invoke('check-content', input),
  getHistory: () => ipcRenderer.invoke('get-history'),
  deleteHistoryItem: (id) => ipcRenderer.invoke('delete-history-item', id),
  runPolicyCheck: () => ipcRenderer.invoke('run-policy-check'),
  updateRules: () => ipcRenderer.invoke('update-rules'),
  markChangeReviewed: (id) => ipcRenderer.invoke('mark-change-reviewed', id),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  exportPdf: (html, suggestedName) => ipcRenderer.invoke('export-pdf', { html, suggestedName }),
  onPolicyCheckStarted: listen('policy-check-started'),
  onPolicyCheckProgress: listen('policy-check-progress'),
  onPolicyCheckFinished: listen('policy-check-finished'),
  onPolicyChanged: listen('policy-changed'),
});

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
  saveSecret: (name, value) => ipcRenderer.invoke('save-secret', { name, value }),
  detectLink: (url) => ipcRenderer.invoke('detect-link', url),
  startScan: (url, options) => ipcRenderer.invoke('start-scan', { url, options }),
  stopScan: () => ipcRenderer.invoke('stop-scan'),
  getScans: () => ipcRenderer.invoke('get-scans'),
  deleteScan: (id) => ipcRenderer.invoke('delete-scan', id),
  clearSocialLogin: () => ipcRenderer.invoke('clear-social-login'),
  onScanEvent: listen('scan-event'),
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

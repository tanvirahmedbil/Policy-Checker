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
  importFromLink: (url) => ipcRenderer.invoke('import-from-link', url),
  openLogin: (site) => ipcRenderer.invoke('open-login', site),
  onImportEvent: listen('import-event'),
  startScan: (url, options) => ipcRenderer.invoke('start-scan', { url, options }),
  stopScan: () => ipcRenderer.invoke('stop-scan'),
  getScans: () => ipcRenderer.invoke('get-scans'),
  deleteScan: (id) => ipcRenderer.invoke('delete-scan', id),
  clearSocialLogin: () => ipcRenderer.invoke('clear-social-login'),
  onScanEvent: listen('scan-event'),
  onScanState: listen('scan-state'),
  onWatchesChanged: listen('watches-changed'),
  getWatches: () => ipcRenderer.invoke('get-watches'),
  addWatch: (w) => ipcRenderer.invoke('add-watch', w),
  updateWatch: (id, patch) => ipcRenderer.invoke('update-watch', { id, patch }),
  removeWatch: (id) => ipcRenderer.invoke('remove-watch', id),
  acknowledgeWatch: (id) => ipcRenderer.invoke('acknowledge-watch', id),
  scanWatchNow: (id) => ipcRenderer.invoke('scan-watch-now', id),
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

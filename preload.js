// 화면(집 창·알림 창)과 main process 사이의 다리
const { contextBridge, ipcRenderer } = require('electron');
const on = (ch) => (cb) => { const f = (_, d) => cb(d); ipcRenderer.on(ch, f); return () => ipcRenderer.removeListener(ch, f); };
contextBridge.exposeInMainWorld('api', {
  boot: () => ipcRenderer.sendSync('boot'),
  serverOffset: (ms) => ipcRenderer.send('server-offset', ms),
  hwpState: () => ipcRenderer.invoke('hwp-state'),
  hwpDays: () => ipcRenderer.invoke('hwp-days'),
  hwpRefresh: () => ipcRenderer.invoke('hwp-refresh'),
  hwpCheck: () => ipcRenderer.invoke('hwp-check'),
  onHwp: on('hwp'),
  notify: (item) => ipcRenderer.send('notify', item),
  onOpenReply: on('open-reply'),
  onNotifyClosed: on('notify-closed'),
  setPin: (v) => ipcRenderer.invoke('set-pin', v),
  setSound: (v) => ipcRenderer.invoke('set-sound', v),
  setZoom: (z) => ipcRenderer.invoke('set-zoom', z),
  win: (a) => ipcRenderer.send('win', a),
  log: (m) => ipcRenderer.send('log', String(m)),
  updateState: () => ipcRenderer.invoke('update-state'),
  updateCheck: () => ipcRenderer.invoke('update-check'),
  updateInstall: () => ipcRenderer.invoke('update-install'),
  onUpdate: on('update'),
  reportProblem: () => ipcRenderer.invoke('report-problem'),
  // 쪽지 쓰기 창
  openCompose: (d) => ipcRenderer.send('compose-open', d),
  onComposeInit: on('compose-init'),
  composeSend: (d) => ipcRenderer.invoke('compose-send', d),
  composeClose: () => ipcRenderer.send('compose-close'),
  onComposeDo: on('compose-do'),
  composeResult: (r) => ipcRenderer.send('compose-result', r),
  // 알림 창
  onNotifyShow: on('notify-show'),
  notifyDone: (r) => ipcRenderer.send('notify-done', r),
  // 테스트 판
  test: {
    inject: (n) => ipcRenderer.invoke('test-inject', n),
    shift: (ms) => ipcRenderer.invoke('test-shift', ms),
    shiftReset: () => ipcRenderer.invoke('test-shift-reset'),
    resetLocal: () => ipcRenderer.invoke('test-reset-local'),
    typing: (on) => ipcRenderer.invoke('test-typing', on),
  },
});

// 원고 하우스 — main process
// 집 창(480×732), 모니터 가운데 알림 창, 한글 글자수 읽기, 자동 업데이트를 맡음.
const { app, BrowserWindow, ipcMain, screen, Menu, dialog, shell, powerSaveBlocker } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

// ---------- 진짜 판 / 테스트 판 ----------
// 설치 파일을 만들 때 scripts/dist.cjs 가 flavor.json 을 써 둠. 개발 중에는 --flavor=test 로 바꿀 수 있음.
let FLAVOR = 'real';
try { FLAVOR = JSON.parse(fs.readFileSync(path.join(__dirname, 'flavor.json'), 'utf8')).flavor === 'test' ? 'test' : 'real'; } catch {}
const flavorArg = process.argv.find((a) => a.startsWith('--flavor='));
if (flavorArg) FLAVOR = flavorArg.split('=')[1] === 'test' ? 'test' : 'real';
const IS_TEST = FLAVOR === 'test';
// 개발용: --profile=이름 으로 한 PC에서 여러 명을 띄워 시험, --firebase=파일 로 Firebase 설정(에뮬레이터) 바꾸기
const argOf = (k) => { const a = process.argv.find((x) => x.startsWith(`--${k}=`)); return a ? a.slice(k.length + 3) : null; };
const PROFILE = app.isPackaged ? null : argOf('profile');
const APP_TITLE = IS_TEST ? '원고 하우스 테스트 판' : '원고 하우스';
// 테스트 판 기록은 진짜 판과 다른 폴더에 저장
app.setPath('userData', path.join(app.getPath('appData'), (IS_TEST ? 'WongoHouseTest' : 'WongoHouse') + (PROFILE ? '-' + PROFILE : '')));

// 투명 알림 창이 다른 창 뒤에서 사라지는 문제 막기 (꼬물이 마을에서 검증)
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
// 그래픽 카드 가속을 끔: 알림이 닫혀도 남아 보이거나, 작업 표시줄을 눌러도 창이 안 뜨는 문제 줄이기 (꼬물이 마을과 같음)
app.disableHardwareAcceleration();
// 창이 뒤에 있어도 Windows 가 프로그램을 재우지 않게 (접속 점이 회색으로 바뀌는 문제)
app.commandLine.appendSwitch('disable-renderer-backgrounding');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();

const readJson = (p, fb) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fb; } };
const SETTINGS = readJson(path.join(__dirname, 'config', 'settings.json'), {});
const FIREBASE = readJson((!app.isPackaged && argOf('firebase')) || path.join(__dirname, 'config', IS_TEST ? 'firebase.test.json' : 'firebase.real.json'), {});

// ---------- 이 PC 설정 (userData/config.json) ----------
const CONFIG_PATH = () => path.join(app.getPath('userData'), 'config.json');
let config = {};
function loadConfig() {
  config = readJson(CONFIG_PATH(), {});
  if (!config.device) { config.device = crypto.randomUUID(); saveConfig(); }
  if (config.sound === undefined) config.sound = true;
}
function saveConfig() { try { fs.mkdirSync(path.dirname(CONFIG_PATH()), { recursive: true }); fs.writeFileSync(CONFIG_PATH(), JSON.stringify(config, null, 2)); } catch (e) { console.error(e); } }

// ---------- 기록 파일 ----------
const LOG_PATH = () => path.join(app.getPath('userData'), 'app-log.txt');
const HWP_LOG = () => path.join(app.getPath('userData'), 'hwp-log.txt');
function logLine(src, msg) {
  try {
    const p = LOG_PATH();
    try { if (fs.statSync(p).size > 512 * 1024) { const t = fs.readFileSync(p, 'utf8'); fs.writeFileSync(p, t.slice(-256 * 1024)); } } catch {}
    fs.appendFileSync(p, `[${stamp()}] [${src}] ${String(msg).slice(0, 2000)}\n`);
  } catch {}
}
const pad = (n) => String(n).padStart(2, '0');
function stamp(d = new Date()) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; }

// ---------- 서버 시계 ----------
// 집 창이 Firebase의 .info/serverTimeOffset 을 알려 줌. 날짜(오늘)는 서버 시각을 이 PC 시간대로 본 날짜.
let serverOffset = 0;
let timeShift = 0;                       // 테스트 판 '시간 빨리 감기'
const serverNow = () => Date.now() + serverOffset + timeShift;
function dateKey(t = serverNow()) { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }

// ---------- 한글 ----------
const { HwpEngine } = require('./src/main/hwp');
let hwp = null;

// ---------- 창 ----------
let houseWin = null, notifyWin = null, quitting = false;
const webPrefs = { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false };
const ICON = path.join(__dirname, 'assets', 'ui', 'app_icon.png');

function createHouse() {
  const W = (SETTINGS.window && SETTINGS.window.width) || 480, H = (SETTINGS.window && SETTINGS.window.height) || 732;
  const pos = config.bounds && screen.getAllDisplays().some((d) => {
    const a = d.workArea; return config.bounds.x >= a.x - 40 && config.bounds.y >= a.y - 10 && config.bounds.x < a.x + a.width - 80 && config.bounds.y < a.y + a.height - 80;
  }) ? { x: config.bounds.x, y: config.bounds.y } : {};
  const z = zoomOf();
  houseWin = new BrowserWindow({
    width: Math.round(W * z), height: Math.round(H * z), useContentSize: true, ...pos, frame: false, resizable: false, maximizable: false,
    backgroundColor: '#FFF9F1', title: APP_TITLE, icon: ICON, show: false, webPreferences: webPrefs,
  });
  applyPin();
  houseWin.loadFile(path.join(__dirname, 'house.html'));
  houseWin.webContents.on('did-finish-load', () => houseWin.webContents.setZoomFactor(zoomOf()));
  houseWin.once('ready-to-show', () => houseWin.show());
  houseWin.on('moved', () => { const [x, y] = houseWin.getPosition(); config.bounds = { x, y }; saveConfig(); });
  houseWin.on('close', () => { quitting = true; });
  houseWin.on('closed', () => { houseWin = null; app.quit(); });
  // 화면이 갑자기 꺼지면 기록하고 다시 띄움 (프로그램이 저절로 닫히던 문제)
  houseWin.webContents.on('render-process-gone', (_, d) => {
    logLine('house', `화면이 멈춤: ${d.reason} (${d.exitCode})`);
    if (d.reason !== 'clean-exit' && houseWin && !houseWin.isDestroyed()) setTimeout(() => { try { houseWin.reload(); } catch {} }, 800);
  });
  houseWin.webContents.on('unresponsive', () => logLine('house', '화면이 응답 없음'));
  houseWin.on('blur', () => { if (config.pinned) applyPin(); });
  houseWin.webContents.on('console-message', (e) => { if (e.level === 'warning' || e.level === 'error') logLine('house', e.message); });
}
// 창 크기 (설정에서 80~110%): 그림 비율은 그대로 두고 화면 전체를 확대·축소
const ZOOMS = [0.8, 0.9, 1, 1.1];
function zoomOf() { return ZOOMS.includes(config.zoom) ? config.zoom : 1; }
function applyZoom() {
  if (!houseWin || houseWin.isDestroyed()) return;
  const W = (SETTINGS.window && SETTINGS.window.width) || 480, H = (SETTINGS.window && SETTINGS.window.height) || 732;
  const z = zoomOf();
  houseWin.setResizable(true); houseWin.setContentSize(Math.round(W * z), Math.round(H * z)); houseWin.setResizable(false);
  houseWin.webContents.setZoomFactor(z);
}
function applyPin() {
  if (!houseWin || houseWin.isDestroyed()) return;
  if (config.pinned) { houseWin.setAlwaysOnTop(true, 'screen-saver'); houseWin.moveTop(); } else houseWin.setAlwaysOnTop(false);
}
const toHouse = (ch, data) => { if (houseWin && !houseWin.isDestroyed()) houseWin.webContents.send(ch, data); };

// ---------- 모니터 가운데 알림 ----------
// 다른 프로그램 위에 뜨지만 키보드 입력은 빼앗지 않음(focusable:false + showInactive).
// 모니터가 2대면 마우스가 있는 모니터 가운데.
// 한글에서 글자가 바뀌는 동안에는 모아 두고, 손을 멈춘 뒤 deferMinutes 가 지나면 띄움 (뽀모도로 끝 등 immediate 는 예외).
const NOTIFY_W = 460, NOTIFY_H = 360;
const queue = [];
let showing = null, showingAt = 0;
let notifyReady = false;
function deferMs() { return ((SETTINGS.notify && SETTINGS.notify.deferMinutes) ?? 3) * 60 * 1000; }
function typingRecently() { return !!hwp && hwp.lastChangeAt > 0 && Date.now() - hwp.lastChangeAt < deferMs(); }
function ensureNotifyWin() {
  if (notifyWin && !notifyWin.isDestroyed()) return notifyWin;
  notifyReady = false;
  notifyWin = new BrowserWindow({
    width: NOTIFY_W, height: NOTIFY_H, frame: false, transparent: true, resizable: false, movable: true,
    skipTaskbar: true, focusable: false, show: false, alwaysOnTop: true, hasShadow: false,
    title: APP_TITLE + ' 알림', webPreferences: webPrefs,
  });
  notifyWin.setAlwaysOnTop(true, 'screen-saver');
  notifyWin.setVisibleOnAllWorkspaces(true);
  notifyWin.loadFile(path.join(__dirname, 'notify.html'));
  notifyWin.webContents.once('did-finish-load', () => { setTimeout(() => { notifyReady = true; pump(); }, 400); });
  notifyWin.on('closed', () => { notifyWin = null; notifyReady = false; });
  return notifyWin;
}
function enqueue(item) {
  item.qid = crypto.randomUUID();
  item.queuedAt = Date.now();
  queue.push(item);
  logLine('notify', `${item.kind} 받음 (${item.immediate ? '바로' : typingRecently() ? '타자 중이라 미룸' : '바로'})`);
  pump();
}
function pump() {
  if (showing) return;
  if (!queue.length) return;
  const now = queue.filter((q) => q.immediate);
  let item = null;
  if (now.length) item = now[0];
  else if (!typingRecently()) {
    // 미뤄 둔 쪽지가 여러 개면 가장 최근 1개만 띄우고 나머지 수를 알려 줌 (나머지는 우편함에 있음)
    const notes = queue.filter((q) => q.kind === 'note');
    if (notes.length > 1) {
      item = notes[notes.length - 1];
      item.more = notes.length - 1;
      notes.slice(0, -1).forEach((n) => queue.splice(queue.indexOf(n), 1));
    } else item = queue[0];
  }
  if (!item) return;
  queue.splice(queue.indexOf(item), 1);
  const w = ensureNotifyWin();
  if (!notifyReady) { queue.unshift(item); return; }
  showing = item; showingAt = Date.now();
  const d = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  w.setBounds({ x: Math.round(d.x + (d.width - NOTIFY_W) / 2), y: Math.round(d.y + (d.height - NOTIFY_H) / 2), width: NOTIFY_W, height: NOTIFY_H });
  w.webContents.send('notify-show', { ...item, shrinkAfterSec: (SETTINGS.notify && SETTINGS.notify.shrinkAfterSec) || 15, sound: config.sound });
  w.showInactive();
  w.setAlwaysOnTop(true, 'screen-saver');
}
setInterval(() => {
  // 알림 창이 대답 없이 오래 떠 있으면(멈춤) 풀어 줌: 다음 쪽지가 안 뜨던 문제
  const limit = (((SETTINGS.notify && SETTINGS.notify.shrinkAfterSec) || 15) + 20) * 1000;
  if (showing && Date.now() - showingAt > limit) { logLine('notify', '알림 창이 멈춰서 다시 시작'); showing = null; hideNotify(); }
  pump();
}, 5000);
function hideNotify() {
  if (!notifyWin || notifyWin.isDestroyed()) return;
  // 숨기기 전에 화면 밖으로 옮김: 닫았는데 그림이 남아 보이는 문제 막기
  try { notifyWin.setBounds({ x: -10000, y: -10000, width: NOTIFY_W, height: NOTIFY_H }); } catch {}
  notifyWin.hide();
}
ipcMain.on('notify-done', (_, r) => {
  const item = showing; showing = null;
  hideNotify();
  if (item && r && r.action === 'reply') {
    toHouse('open-reply', item.id);     // 집 창이 답장 창(모니터 가운데)을 띄움
  } else if (item && r && r.action === 'open') {
    showHouse();
  }
  toHouse('notify-closed', { kind: item && item.kind, action: r && r.action });
  setTimeout(pump, 400);
});
// ---------- 쪽지 쓰기 창 (모니터 가운데, 끌어서 옮기기) ----------
let composeWin = null, composeData = null, composeReq = 0;
const composeWaits = new Map();
ipcMain.on('compose-open', (_, d) => {
  composeData = d || {};
  const d0 = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const b = { x: Math.round(d0.x + (d0.width - NOTIFY_W) / 2), y: Math.round(d0.y + (d0.height - NOTIFY_H) / 2), width: NOTIFY_W, height: NOTIFY_H };
  if (composeWin && !composeWin.isDestroyed()) {
    composeWin.setBounds(b); composeWin.webContents.send('compose-init', composeData); composeWin.show(); composeWin.focus(); return;
  }
  composeWin = new BrowserWindow({
    ...b, frame: false, transparent: true, resizable: false, skipTaskbar: true, show: false, alwaysOnTop: true,
    hasShadow: false, title: APP_TITLE + ' 쪽지', webPreferences: webPrefs,
  });
  composeWin.setAlwaysOnTop(true, 'floating');
  composeWin.loadFile(path.join(__dirname, 'compose.html'));
  composeWin.webContents.once('did-finish-load', () => { composeWin.webContents.send('compose-init', composeData); composeWin.show(); composeWin.focus(); });
  composeWin.on('closed', () => { composeWin = null; });
});
ipcMain.on('compose-close', () => { if (composeWin && !composeWin.isDestroyed()) composeWin.close(); });
ipcMain.handle('compose-send', (_, d) => new Promise((resolve) => {
  if (!houseWin || houseWin.isDestroyed()) return resolve({ ok: false, msg: '집 창이 닫혀 있어요.' });
  const id = ++composeReq;
  const t = setTimeout(() => { composeWaits.delete(id); resolve({ ok: false, msg: '인터넷이 느려서 못 보냈어요. 다시 눌러 주세요.' }); }, 15000);
  composeWaits.set(id, (r) => { clearTimeout(t); resolve(r); if (r && r.ok && composeWin && !composeWin.isDestroyed()) composeWin.close(); });
  toHouse('compose-do', { ...d, reqId: id });
}));
ipcMain.on('compose-result', (_, r) => { const f = r && composeWaits.get(r.reqId); if (f) { composeWaits.delete(r.reqId); f(r); } });

function showHouse() { if (!houseWin) return; if (houseWin.isMinimized()) houseWin.restore(); houseWin.show(); houseWin.focus(); }

// ---------- 화면과 주고받기 ----------
ipcMain.on('boot', (e) => {
  e.returnValue = {
    flavor: FLAVOR, isTest: IS_TEST, title: APP_TITLE, version: app.getVersion(), platform: process.platform,
    device: config.device, settings: SETTINGS, firebase: FIREBASE, sound: config.sound, pinned: !!config.pinned, zoom: zoomOf(),
  };
});
ipcMain.on('server-offset', (_, ms) => { if (Number.isFinite(ms)) serverOffset = ms; });
ipcMain.handle('hwp-state', () => (hwp ? hwp.snapshot() : null));
ipcMain.handle('hwp-days', () => (hwp ? hwp.days() : {}));
ipcMain.handle('hwp-refresh', () => { if (hwp) hwp.rediagnose(); return true; });
ipcMain.handle('hwp-check', async () => (hwp ? hwp.checkConnection() : { ok: false }));
ipcMain.on('notify', (_, item) => enqueue(item || {}));
ipcMain.handle('set-pin', (_, on) => { config.pinned = !!on; saveConfig(); applyPin(); logLine('app', `항상 위 ${config.pinned ? '켬' : '끔'}`); return config.pinned; });
ipcMain.handle('set-zoom', (_, z) => { if (ZOOMS.includes(z)) { config.zoom = z; saveConfig(); applyZoom(); logLine('app', `창 크기 ${Math.round(z * 100)}%`); } return zoomOf(); });
ipcMain.handle('set-sound', (_, on) => { config.sound = !!on; saveConfig(); return config.sound; });
ipcMain.on('win', (_, a) => {
  if (a === 'quit' || a === 'close') {
    // 완전히 끄기: 알림·쪽지 창까지 모두 닫고 프로그램을 끝냄 (뒤에 남아 다음 실행을 막던 문제 방지)
    logLine('app', '끄기 버튼');
    quitting = true;
    for (const w of BrowserWindow.getAllWindows()) { try { w.destroy(); } catch {} }
    try { if (hwp) hwp.stop(); } catch {}
    setTimeout(() => app.exit(0), 3000);   // 혹시 끝나지 않고 남으면 강제로
    app.quit();
    return;
  }
  if (!houseWin) return; if (a === 'min') houseWin.minimize();
});
ipcMain.on('log', (_, m) => logLine('house', m));
ipcMain.handle('update-state', () => ({ state: updateState, version: updateVersion, current: app.getVersion(), enabled: !!updater }));
ipcMain.handle('update-check', () => { checkUpdate(true); return true; });
ipcMain.handle('update-install', () => { if (updateState === 'ready') installUpdate(); return true; });
ipcMain.handle('report-problem', () => writeDiagnostics());

// ---------- 테스트 판 시험 도구 ----------
ipcMain.handle('test-inject', (_, n) => { if (!IS_TEST || !hwp) return null; return hwp.inject(Number(n) || 0); });
ipcMain.handle('test-shift', (_, ms) => { if (!IS_TEST) return 0; timeShift += Number(ms) || 0; if (hwp) hwp.push(); return timeShift; });
ipcMain.handle('test-shift-reset', () => { if (!IS_TEST) return 0; timeShift = 0; if (hwp) hwp.push(); return 0; });
ipcMain.handle('test-reset-local', () => { if (!IS_TEST || !hwp) return false; hwp.store.data.days = {}; hwp.prev = null; hwp.store.save(); hwp.push(); return true; });
ipcMain.handle('test-typing', (_, on) => { if (!IS_TEST || !hwp) return; hwp.lastChangeAt = on ? Date.now() : Date.now() - deferMs() - 1000; pump(); return true; });

// ---------- 문제 알려 주기: 진단 파일 만들기 ----------
function writeDiagnostics() {
  const lines = [];
  const add = (t) => lines.push(t);
  add(`원고 하우스 진단 기록 (${APP_TITLE})`);
  add(`만든 시각: ${stamp()}`);
  add(`버전: ${app.getVersion()} / Electron ${process.versions.electron} / Windows ${process.getSystemVersion ? process.getSystemVersion() : ''}`);
  add(`서버 시계 차이: ${serverOffset}ms, 빨리 감기: ${timeShift}ms, 오늘: ${dateKey()}`);
  add(`업데이트: ${updateState} ${updateVersion}`);
  add(`이 PC 설정: ${JSON.stringify({ ...config, device: String(config.device).slice(0, 8) + '…' })}`);
  if (hwp) add(`한글 상태: ${JSON.stringify(hwp.snapshot())}`);
  add(`알림 대기: ${queue.length}개, 보이는 중: ${showing ? showing.kind : '없음'}`);
  const tail = (p, n) => { try { const t = fs.readFileSync(p, 'utf8'); return t.slice(-n); } catch { return '(없음)'; } };
  add('\n===== 프로그램 기록 (최근) =====\n' + tail(LOG_PATH(), 60000));
  add('\n===== 한글 연결 기록 (최근) =====\n' + tail(HWP_LOG(), 60000));
  const d = new Date();
  const name = `원고하우스_진단_${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}.txt`;
  // 바탕 화면에 못 만들면 문서 폴더, 그래도 안 되면 프로그램 기록 폴더
  const places = [['바탕 화면', () => app.getPath('desktop')], ['문서 폴더', () => app.getPath('documents')], ['프로그램 기록 폴더', () => app.getPath('userData')]];
  let lastErr = '';
  for (const [where, dir] of places) {
    try {
      const out = path.join(dir(), name);
      fs.writeFileSync(out, '\ufeff' + lines.join('\r\n'), 'utf8');
      logLine('app', `진단 파일 ${out}`);
      return { ok: true, where, name, path: out };
    } catch (e) { lastErr = e && (e.code || e.message); logLine('app', `진단 파일 실패 (${where}): ${lastErr}`); }
  }
  return { ok: false, error: lastErr };
}

// ---------- 자동 업데이트 (설치본만: GitHub Releases → Setup.exe + latest.yml) ----------
// 꼬물이 마을 main.js 의 방식을 그대로 씀. 받아 두었다가 프로그램을 끌 때 설치.
let updater = null, updateState = 'idle', updateVersion = '', manualCheck = false;
function setUpdateState(s) { updateState = s; toHouse('update', { state: s, version: updateVersion }); }
function checkUpdate(manual = false) {
  if (!updater) { if (manual) toHouse('update', { state: 'disabled' }); return; }
  manualCheck = manual;
  updater.checkForUpdates().catch((e) => logLine('update', `확인 실패: ${e && e.message}`));
}
function installUpdate() { logLine('update', `설치하고 다시 시작 (${updateVersion})`); quitting = true; setImmediate(() => updater.quitAndInstall(true, true)); }
function startUpdater() {
  if (!app.isPackaged || process.platform !== 'win32') return;
  if (!fs.existsSync(path.join(process.resourcesPath, 'app-update.yml'))) { logLine('update', '자동 업데이트 정보 없음'); return; }
  try { ({ autoUpdater: updater } = require('electron-updater')); } catch (e) { logLine('update', `불러오기 실패: ${e.message}`); return; }
  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = true;           // 끌 때 설치 (글 쓰는 중에 저절로 다시 시작하지 않음)
  updater.logger = { info: (m) => logLine('update', String(m)), warn: (m) => logLine('update', String(m)), error: (m) => logLine('update', String(m)), debug: () => {} };
  updater.on('checking-for-update', () => setUpdateState('checking'));
  updater.on('update-available', (info) => { updateVersion = info.version; setUpdateState('downloading'); });
  updater.on('update-not-available', () => { setUpdateState(manualCheck ? 'latest' : 'none'); manualCheck = false; });
  updater.on('error', (e) => { logLine('update', `오류: ${e && e.message}`); setUpdateState(manualCheck ? 'error' : 'none'); manualCheck = false; });
  updater.on('update-downloaded', (info) => {
    updateVersion = info.version; setUpdateState('ready'); manualCheck = false;
    enqueue({ kind: 'update', title: '새 버전이 준비됐어요', text: `새 버전 ${info.version}을 받아 두었어요. 프로그램을 끌 때 저절로 바뀌어요.` });
  });
  const u = SETTINGS.update || {};
  setTimeout(() => checkUpdate(false), (u.firstCheckSec || 15) * 1000);
  setInterval(() => { if (updateState !== 'ready') checkUpdate(false); }, (u.everyMinutes || 30) * 60 * 1000);
}

// ---------- 갑자기 꺼짐 기록 ----------
process.on('uncaughtException', (e) => { try { logLine('app', `예상 못한 오류: ${e && (e.stack || e.message)}`); } catch {} });
process.on('unhandledRejection', (e) => { try { logLine('app', `처리 안 된 오류: ${e && (e.stack || e.message || e)}`); } catch {} });
app.on('child-process-gone', (_, d) => { try { logLine('app', `하위 프로세스 꺼짐: ${d.type} ${d.reason} (${d.exitCode})`); } catch {} });
app.on('before-quit', () => { try { logLine('app', '프로그램 끝냄'); } catch {} });

// ---------- 시작 ----------
app.on('second-instance', () => showHouse());
app.whenReady().then(() => {
  if (!gotLock) return;
  Menu.setApplicationMenu(null);
  loadConfig();
  logLine('app', `시작 ${APP_TITLE} ${app.getVersion()}`);
  hwp = new HwpEngine({
    dataFile: path.join(app.getPath('userData'), 'counts.json'), logFile: HWP_LOG(),
    settings: SETTINGS.hwp || {}, today: () => dateKey(), onUpdate: (s) => toHouse('hwp', s),
  });
  createHouse();
  hwp.start();
  try { powerSaveBlocker.start('prevent-app-suspension'); } catch {}
  setTimeout(ensureNotifyWin, 2000);   // 알림 창을 미리 만들어 둠: 처음 오는 쪽지가 안 보이던 문제
  startUpdater();
});
app.on('before-quit', () => { quitting = true; if (hwp) hwp.stop(); });
app.on('window-all-closed', () => app.quit());

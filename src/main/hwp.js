// 한글 글자수 읽기 — 글자 햄찌(app/main.js)의 검증된 방식을 그대로 옮김
// 3초마다 켜져 있는 한글(HwpObject)에서 본문을 읽고, 같은 문서에서 늘거나 줄어든 만큼만 오늘 기록에 더함.
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { countChars, Store, UNSAVED_KEY, readFileText } = require('../hwp/core');

const METHODS = ['pagetext', 'reflect', 'adapter'];

class HwpEngine {
  constructor({ dataFile, logFile, settings, today, onUpdate }) {
    this.store = new Store(dataFile);
    this.logFile = logFile;
    this.cfg = settings;              // config/settings.json 의 hwp 부분
    this.today = today;               // () => 'YYYY-MM-DD' (서버 시계 기준)
    this.onUpdate = onUpdate || (() => {});
    this.st = { status: 'searching', statusText: '한글을 찾는 중… (한글에서 원고를 열어 두세요)', docName: '-', counts: [0, 0], lastKey: null, method: null };
    this.prev = null;
    this.lastChangeAt = 0;            // 마지막으로 글자가 바뀐 시각 (알림 미루기·타이머에 씀)
    this.lastIncreaseAt = 0;
    this.bridge = null; this.buf = ''; this.pending = null;
    this.live = { method: null, path: '', lastDiag: '' };
    this.liveFile = { path: null, mtime: null, busy: false };
    this.lastLogged = ''; this.lastOpenList = null;
    this.versionWaiters = [];
    this.timer = null;
  }

  // ---------------- 기록
  written(date = this.today()) { return this.store.written(date); }
  seconds(date = this.today()) { const d = this.store.data.days[date]; return Math.round((d && d.seconds) || 0); }
  days() { return this.store.data.days; }

  // 작업 시간: 글자가 바뀔 때만 흐르고, idleSec 동안 안 바뀌면 멈춤 (글자 햄찌 방식)
  onTextChanged(date) {
    const now = Date.now();
    const gap = now - this.lastChangeAt;
    if (this.lastChangeAt && gap <= this.idleMs()) this.store.addWorkTime(date, gap);
    this.lastChangeAt = now;
  }
  idleMs() { return (this.cfg.stopAfterSec || 60) * 1000; }

  // 같은 파일에서 직전보다 늘거나 줄어든 만큼만 더함. 파일이 바뀐 순간의 차이는 더하지 않음.
  apply(key, name, text, source = 'hwp') {
    const counts = countChars(text);
    const fp = String(text || '').replace(/\s/g, '').slice(0, 80);
    const date = this.today();
    const prev = this.prev;
    let sameDoc = !!prev && prev.key === key;
    if (prev && prev.key === UNSAVED_KEY && key !== UNSAVED_KEY && prev.fp === fp) { sameDoc = true; this.store.renameDoc(UNSAVED_KEY, key, date); }
    // 저장 안 한 새 문서는 이름이 모두 같아서, 다른 새 문서로 바뀐 걸 내용으로 구분함 (줄어들던 문제)
    if (sameDoc && key === UNSAVED_KEY && prev.counts[0] > 0 && (counts[0] === 0 || (prev.fp.length >= 5 && fp.length >= 5 && prev.fp.slice(0, 5) !== fp.slice(0, 5)))) {
      sameDoc = false;
      this.log(`다른 새 문서로 바뀐 것 같음: ${prev.counts[0]}자 → ${counts[0]}자 (오늘 쓴 양은 그대로)`);
    }
    let delta = [0, 0];
    const BIG = this.cfg.bigJump || 5000;
    if (sameDoc) {
      delta = [counts[0] - prev.counts[0], counts[1] - prev.counts[1]];
      const suspicious = Math.abs(delta[0]) > BIG || (prev.fp !== fp && prev.fp.length >= 20 && Math.abs(delta[0]) > 200);
      if (suspicious) { this.log(`건너뜀: ${name} 글자 수가 ${prev.counts[0]} → ${counts[0]}로 갑자기 바뀜`); delta = [0, 0]; }
    } else if (prev && prev.key !== key) {
      this.log(`파일 바뀜: ${this.st.docName} → ${name} (오늘 쓴 양은 그대로)`);
    }
    if (delta[0] > 0) this.lastIncreaseAt = Date.now();
    this.prev = { key, counts, fp };
    this.st.lastKey = key; this.st.docName = name; this.st.counts = counts;
    if (delta[0] !== 0 || delta[1] !== 0) {
      this.store.addDelta(key, name, delta, date);
      this.onTextChanged(date);
      this.store.save();
    }
  }

  // 테스트 판: 한글 없이 글자 넣기 (+100자, +5,000자 붙여넣기 시험)
  inject(n) {
    const date = this.today();
    const BIG = this.cfg.bigJump || 5000;
    if (n > BIG) { this.log(`시험 도구: +${n}자는 한 번에 ${BIG}자를 넘어 붙여넣기로 보고 건너뜀`); this.push(); return { skipped: true }; }
    this.store.addDelta('testkit', '시험 도구', [n, n], date);
    this.lastIncreaseAt = Date.now();
    this.onTextChanged(date);
    this.store.save();
    this.push();
    return { skipped: false };
  }
  resetToday() { const d = this.today(); delete this.store.data.days[d]; this.prev = null; this.store.save(); this.push(); }

  // ---------------- 상태 보내기
  snapshot() {
    const date = this.today();
    const running = !!this.lastChangeAt && Date.now() - this.lastChangeAt <= this.idleMs();
    return {
      date, status: this.st.status, statusText: this.st.statusText, docName: this.st.docName,
      docCounts: this.st.counts, method: this.live.method,
      written: this.written(date), seconds: this.seconds(date), timerRunning: running,
      lastChangeAt: this.lastChangeAt, lastIncreaseAt: this.lastIncreaseAt,
    };
  }
  push() { try { this.onUpdate(this.snapshot()); } catch {} }

  // ---------------- 기록 파일
  log(msg) {
    if (!msg || msg === this.lastLogged) return;
    this.lastLogged = msg;
    try {
      const f = this.logFile;
      fs.mkdirSync(path.dirname(f), { recursive: true });
      if (fs.existsSync(f) && fs.statSync(f).size > 200000) fs.writeFileSync(f, '');
      fs.appendFileSync(f, `[${new Date().toLocaleString('ko-KR')}] ${msg}\r\n`, 'utf8');
    } catch {}
  }

  // ---------------- PowerShell 다리
  bridgePath() {
    // asar를 끄고 포장하므로 설치본에서도 resources/app/src/hwp/hwp-bridge.ps1 에 그대로 있음
    return path.join(__dirname, '..', 'hwp', 'hwp-bridge.ps1');
  }
  startBridge() {
    if (process.platform !== 'win32') return;
    this.bridge = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', this.bridgePath()], { windowsHide: true });
    this.buf = '';
    this.bridge.stdout.setEncoding('utf8');
    this.bridge.stdout.on('data', (chunk) => {
      this.buf += chunk;
      let i;
      while ((i = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, i).trim(); this.buf = this.buf.slice(i + 1);
        if (line) this.onLine(line);
      }
    });
    this.bridge.stderr.setEncoding('utf8');
    this.bridge.stderr.on('data', (d) => this.log('PowerShell 오류: ' + String(d).trim().slice(0, 500)));
    this.bridge.on('error', (e) => { this.log('PowerShell 실행 실패: ' + e.message); this.bridge = null; this.pending = null; });
    this.bridge.on('exit', (code) => { if (code) this.log('PowerShell 종료 코드: ' + code); this.bridge = null; this.pending = null; });
  }
  fileStamp(p) { if (!p) return ''; try { return p + '|' + fs.statSync(p).mtimeMs; } catch { return ''; } }

  async readOpenFile(p) {
    let mtime;
    try { mtime = fs.statSync(p).mtimeMs; } catch { return null; }
    const lf = this.liveFile;
    if ((lf.path === p && lf.mtime === mtime) || lf.busy) return 'same';
    lf.busy = true;
    try { const text = await readFileText(p); lf.path = p; lf.mtime = mtime; return text; }
    catch (e) { this.log('파일 읽기 실패: ' + e.message); return null; }
    finally { lf.busy = false; }
  }

  async onLine(line) {
    let res;
    try { res = JSON.parse(line); } catch { return; }
    if (res.kind === 'version') { const w = this.versionWaiters; this.versionWaiters = []; w.forEach((f) => f(res)); return; }
    if (this.pending) { clearTimeout(this.pending); this.pending = null; }
    const st = this.st, live = this.live;
    if (!res.ok) {
      if (res.message) this.log('연결 오류: ' + res.message);
      st.status = 'searching'; st.statusText = '한글을 찾는 중… (한글에서 원고를 열어 두세요)';
      this.push(); return;
    }
    const p = res.path || '';
    const openList = (res.open || []).map((x) => (x ? path.basename(x) : '(새 문서)')).join(', ');
    if (openList !== this.lastOpenList) { this.lastOpenList = openList; this.log(`열린 한글 문서: ${openList || '-'} → 지금 세는 문서: ${p ? path.basename(p) : '(새 문서)'}`); }
    const key = p ? path.normalize(p).toLowerCase() : UNSAVED_KEY;
    const name = p ? path.basename(p) : '(저장 안 한 새 문서)';
    live.path = p;
    st.status = 'connected';

    if (res.kind === 'diag') {
      const counts = {};
      for (const m of METHODS) { const r = res.results && res.results[m]; if (r && typeof r.text === 'string') counts[m] = countChars(r.text)[0]; }
      let fileText = null;
      if (p) { try { fileText = await readFileText(p); } catch (e) { this.log('파일 읽기 실패: ' + e.message); } }
      live.lastDiag = this.fileStamp(p);
      const msg = METHODS.map((m) => `${m} ${m in counts ? counts[m] + '자' : '실패(' + ((res.results[m] || {}).error || '') + ')'}`).join(', ');
      if (fileText !== null) {
        const f = countChars(fileText)[0];
        const tol = Math.max(3, Math.round(f * 0.01));
        const ok = METHODS.filter((m) => m in counts && Math.abs(counts[m] - f) <= tol).sort((x, y) => Math.abs(counts[x] - f) - Math.abs(counts[y] - f));
        live.method = ok[0] || 'file';
        this.log(`진단: 저장 파일 ${f}자 / ${msg} → ${live.method === 'file' ? '저장할 때마다 파일로 셈' : live.method + ' 사용'}`);
        if (live.method === 'file') this.apply(key, name, fileText); else this.apply(key, name, res.results[live.method].text);
      } else {
        this.log(`진단(새 문서, 비교 불가): ${msg}`);
        // 새 문서는 0자부터 기억해야 첫 글자들이 빠지지 않음 (예: 한글 34자인데 28자로 세던 문제)
        const m = METHODS.find((x) => counts[x] > 0) || METHODS.find((x) => x in counts);
        if (m) this.apply(key, name, res.results[m].text);
      }
    } else if (res.switching) {
      // 한글 탭을 바꾸는 순간 읽은 글자는 다른 문서 것일 수 있어 버림 (다른 파일을 열면 늘었다가 닫으면 줄던 문제)
    } else if (live.method === 'file' || typeof res.text !== 'string') {
      if (res.scanError) { this.log(`${res.method} 읽기 실패: ${res.scanError}`); live.method = null; }
      if (p) { const text = await this.readOpenFile(p); if (typeof text === 'string') this.apply(key, name, text); }
    } else if (!(res.text === '' && key === st.lastKey && st.counts[0] > 0)) {
      this.apply(key, name, res.text);   // 같은 문서가 갑자기 0자로 읽히면 일시적 오류로 보고 버림
    }
    st.statusText = live.method === 'file'
      ? (p ? '한글에 연결됨 · 저장(Ctrl+S)할 때마다 갱신' : '한글에 연결됨 · 새 문서는 한 번 저장하면 셀 수 있어요')
      : '한글에 연결됨 · 3초마다 갱신';
    this.push();
  }

  nextCommand() {
    const live = this.live;
    if (!live.method) return 'diag';
    if (live.path && this.fileStamp(live.path) !== live.lastDiag) return 'diag';
    return live.method === 'file' ? 'read none' : 'read ' + live.method;
  }
  send(cmd) {
    if (!this.bridge) this.startBridge();
    if (!this.bridge) return false;
    try { this.bridge.stdin.write(cmd + '\n'); return true; } catch { this.bridge = null; return false; }
  }
  poll() {
    if (process.platform !== 'win32') {
      this.st.status = 'error'; this.st.statusText = '한글 연결은 Windows에서만 동작해요.'; this.push(); return;
    }
    if (this.pending) return;
    if (!this.send(this.nextCommand())) return;
    this.pending = setTimeout(() => {
      this.pending = null;
      this.log('한글 응답 없음(30초) → 다시 연결');
      if (this.bridge) { try { this.bridge.kill(); } catch {} this.bridge = null; }
    }, 30000);
  }
  // 새로고침: 읽는 방법을 처음부터 다시 고름
  rediagnose() { this.live.method = null; this.prev = null; this.poll(); }

  // 한글 연결 확인 버튼: 버전 + 지금 읽은 글자수
  checkConnection() {
    return new Promise((resolve) => {
      if (process.platform !== 'win32') return resolve({ ok: false, reason: 'notwin' });
      const done = (v) => resolve({ ok: true, version: v, state: this.snapshot() });
      const t = setTimeout(() => { this.versionWaiters = this.versionWaiters.filter((f) => f !== fin); resolve({ ok: false, reason: 'timeout', state: this.snapshot() }); }, 20000);
      const fin = (v) => { clearTimeout(t); done(v); };
      this.versionWaiters.push(fin);
      // 읽기 요청이 처리 중이면 끝난 뒤에 보냄 (한 줄씩 순서대로 대답하므로 섞이지 않음)
      if (!this.send('version')) { clearTimeout(t); resolve({ ok: false, reason: 'nopowershell', state: this.snapshot() }); }
    });
  }

  start() { this.timer = setInterval(() => this.poll(), this.cfg.pollMs || 3000); this.poll(); }
  stop() {
    clearInterval(this.timer);
    if (this.bridge) { try { this.bridge.stdin.write('quit\n'); this.bridge.kill(); } catch {} }
    try { this.store.save(); } catch {}
  }
}

module.exports = { HwpEngine };

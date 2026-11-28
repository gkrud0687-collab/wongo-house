// 원고 하우스 — 집 창
// Firebase로 4명의 접속·글자수·목표·쪽지를 실시간으로 나누고, 집 화면을 그림.
import { initializeApp } from 'firebase/app';
import { connectAuthEmulator, getAuth, onAuthStateChanged, signInAnonymously, signInWithEmailAndPassword, EmailAuthProvider, linkWithCredential, updatePassword, signOut } from 'firebase/auth';
import { connectDatabaseEmulator, getDatabase, ref, onValue, set, update, remove, push, get, runTransaction, onDisconnect, serverTimestamp, query, orderByChild, limitToLast, goOffline, goOnline, onChildAdded } from 'firebase/database';
import { FLOORS, FLOOR_BY_ID, charOf, face, STATUS, fmt, esc, timeLabel, hhmm } from './common.js';
import { createUI } from './ui.js';
import { mountTestkit } from './testkit.js';

const BOOT = window.api.boot();
const S = BOOT.settings || {};
const $ = (s) => document.querySelector(s);
const ui = createUI({ sound: BOOT.sound });
const { toast, open, close, play } = ui;

document.title = BOOT.title;
$('#appName').textContent = '원고 하우스';
$('#testBadge').hidden = !BOOT.isTest;

// ---------- 설정 확인 ----------
const fbc = BOOT.firebase || {};
if (!fbc.apiKey || !fbc.databaseURL) {
  ui.blocker('Firebase 설정이 아직 없어요', `config/${BOOT.isTest ? 'firebase.test.json' : 'firebase.real.json'} 에 Firebase 웹 앱 설정값을 넣은 뒤 다시 만들어야 해요.<br>이 화면은 개발 중인 판에서만 보여요.`);
  throw new Error('firebase config missing');
}
const fbApp = initializeApp(fbc);
const auth = getAuth(fbApp);
const db = getDatabase(fbApp);
if (fbc.emulator) {   // 개발용 시험 서버 (설치본에는 없음)
  connectAuthEmulator(auth, fbc.emulator.auth, { disableWarnings: true });
  connectDatabaseEmulator(db, fbc.emulator.dbHost, fbc.emulator.dbPort);
}
const loginEmail = (uid) => `u${String(uid).toLowerCase()}@wongo-house.app`;

// ---------- 시계 ----------
let serverOffset = 0, timeShift = 0;
const serverNow = () => Date.now() + serverOffset + timeShift;
const realNow = () => Date.now() + serverOffset;   // 접속 확인은 '빨리 감기'와 상관없이 진짜 시각으로
const pad = (n) => String(n).padStart(2, '0');
const dateKey = (t = serverNow()) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
onValue(ref(db, '.info/serverTimeOffset'), (s) => { serverOffset = Number(s.val()) || 0; window.api.serverOffset(serverOffset); });
let connected = false, lostAt = 0;
onValue(ref(db, '.info/connected'), (s) => { const was = connected; connected = !!s.val(); if (was !== connected) window.api.log(`서버 연결 ${connected ? '됨' : '끊김'} (창 ${document.hidden ? '숨김' : '보임'})`); lostAt = connected ? 0 : Date.now(); $('#net').classList.toggle('on', connected); $('#net').title = connected ? '서버에 연결됨' : '서버 연결 끊김 (다시 연결되면 저절로 맞춰져요)'; if (connected && me.uid && me.floor) writePresence(true); });

// 연결이 20초 넘게 끊겨 있으면 직접 다시 연결 (창을 다시 볼 때도 확인)
let healing = false;
function heal(reason) {
  if (connected || healing) return;
  healing = true; window.api.log('다시 연결 시도: ' + reason);
  goOffline(db); setTimeout(() => { goOnline(db); healing = false; }, 500);
}
setInterval(() => { if (!connected && lostAt && Date.now() - lostAt > 20000) { lostAt = Date.now(); heal('20초 끊김'); } }, 5000);
addEventListener('focus', () => heal('창 다시 봄'));
document.addEventListener('visibilitychange', () => { if (!document.hidden) heal('창 다시 보임'); });

// ---------- 상태 ----------
const me = { uid: null, floor: null, name: '', goal: (S.goal && S.goal.default) || 3000 };
let floorsMap = {};          // floorId -> uid
let usersMap = {};           // uid -> {name, floor, goal}
let presenceMap = {};        // uid -> {device: {at, st}}
let daysMap = {};            // uid -> {goal, dev:{}, doneAt}
let today = dateKey();
let hwpSnap = null;
let mails = [];
const bootAt = Date.now();

// ---------- 집 화면 ----------
const house = $('#house');
const rooms = {};
FLOORS.forEach((f) => {
  const r = document.createElement('div');
  r.className = 'room ' + f.id; r.style.top = f.top + 'px';
  r.innerHTML = `<img class="bg" src="assets/house/room_${f.id}.png" alt="">
    <div class="chr" hidden><img class="ci" alt="" draggable="false"></div>
    <div class="hud" hidden></div>
    <div class="shade"></div><div class="lamp"></div>
    <img class="wall" src="assets/house/wall_${f.id}.png" alt="">
    <div class="away">외출 중</div>`;
  house.insertBefore(r, $('#glow'));
  rooms[f.id] = { f, el: r, box: r.querySelector('.chr'), img: r.querySelector('.ci'), hud: r.querySelector('.hud'), wall: r.querySelector('.wall'), away: r.querySelector('.away'),
    x: 20 + FLOORS.indexOf(f) * 60, dir: 1, tx: 0, wait: 0, anim: null, animEnd: 0, view: null };
});

function uidOfFloor(fid) { return floorsMap[fid] || (fid === me.floor ? me.uid : null); }
function isOnline(uid) {
  const p = presenceMap[uid]; if (!p) return false;
  const stale = ((S.presence && S.presence.staleSec) || 900) * 1000;
  return Object.values(p).some((d) => d && (realNow() - Number(d.at || 0)) < stale);
}
const RANK = { writing: 3, thinking: 2, stopped: 1 };
function liveStatus(uid) {
  const p = presenceMap[uid] || {}; let best = 'stopped';
  const stale = ((S.presence && S.presence.staleSec) || 900) * 1000;
  for (const d of Object.values(p)) { if (d && realNow() - Number(d.at || 0) < stale && RANK[d.st] > RANK[best]) best = d.st; }
  return best;
}
function goalOf(uid) {
  const d = daysMap[uid]; const u = usersMap[uid] || {};
  return Number((d && d.goal) || u.goal || (S.goal && S.goal.default) || 3000);
}
function totalOf(uid) {
  const d = daysMap[uid] || {}; const dev = { ...(d.dev || {}) };
  if (uid === me.uid && hwpSnap && hwpSnap.date === today) dev[BOOT.device] = hwpSnap.written[0];   // 내 PC 숫자는 가장 최신 값
  return Object.values(dev).reduce((a, b) => a + (Number(b) || 0), 0);
}
function viewOf(fid) {
  const uid = uidOfFloor(fid); const u = uid && (usersMap[uid] || (uid === me.uid && me.floor ? { name: me.name, floor: me.floor, goal: me.goal } : null));
  if (!uid || !u) return { fid, uid: null, empty: true };
  const online = isOnline(uid) || uid === me.uid;
  const cur = totalOf(uid), goal = goalOf(uid);
  const act = !online ? 'off' : (uid === me.uid ? myStatus() : liveStatus(uid));
  const st = !online ? 'off' : cur >= goal ? 'done' : act;
  return { fid, uid, name: u.name || '이름 없음', online, cur, goal, st, act, me: uid === me.uid };
}

function renderRoom(fid) {
  const R = rooms[fid]; const v = viewOf(fid); R.view = v;
  R.el.classList.toggle('on', !!v.online);
  R.wall.classList.toggle('open', !!v.online);
  R.away.style.opacity = v.online ? 0 : 1;
  R.away.textContent = v.empty ? '빈 방' : '외출 중';
  R.box.hidden = !!v.empty;
  R.hud.hidden = !!v.empty;
  if (v.empty) return;
  const pct = Math.min(100, (v.cur / Math.max(1, v.goal)) * 100);
  const color = v.st === 'done' ? '#E58AA2' : v.st === 'writing' ? '#7FBF83' : '#F2B66B';
  const work = v.me && hwpSnap ? `<small title="한글에서 글자가 바뀔 때만 흘러요">작업 ${hhmm(hwpSnap.seconds)}</small>` : '';
  R.hud.innerHTML = `<div class="l1"><span class="nm">${esc(v.name)}</span><span class="chip ${v.st}">${STATUS[v.st]}</span></div>
    <div class="bar"><i style="width:${pct}%;background:${color}"></i></div>
    <div class="nums" title="공백 포함"><span><b>${fmt(v.cur)}</b> / ${fmt(v.goal)}자</span>${work}</div>`;
  R.img.alt = v.name + ' 캐릭터';
}
let lastOnline = {};
function renderAll() {
  FLOORS.forEach((f) => {
    const before = lastOnline[f.id];
    renderRoom(f.id);
    const v = rooms[f.id].view;
    if (before === false && v.online && !v.me) play('door_open');
    lastOnline[f.id] = !!v.online;
  });
  lights();
  $('#todayTxt').textContent = today.slice(5).replace('-', '월 ') + '일';
}
function lights() {
  const n = FLOORS.filter((f) => { const v = rooms[f.id].view; return v && v.online && v.st === 'writing'; }).length;
  const on = n >= ((S.lights && S.lights.writersForLight) || 2);
  $('#frameLight').style.opacity = on ? 1 : 0; $('#frameBase').style.opacity = on ? 0 : 1; $('#glow').classList.toggle('on', on);
}

// 하늘: PC 시계 기준 고정 시각 (낮 6~17, 저녁 17~19, 밤 19~6)
let skyForced = null;   // 시험 도구: 하늘만 바꿔 보기
function setSky() {
  const t = S.timeOfDay || { dayFrom: 6, eveningFrom: 17, nightFrom: 19 };
  const h = new Date(Date.now() + timeShift).getHours();
  const tod = skyForced || (h >= t.nightFrom || h < t.dayFrom ? 'night' : h >= t.eveningFrom ? 'eve' : 'day');
  $('#sky').className = 'sky ' + tod;
  house.className = 'house' + (tod === 'day' ? '' : ' lit ' + tod);
}
setSky(); setInterval(setSky, 60 * 1000);

// ---------- 캐릭터 움직임 (시안과 같은 규칙) ----------
const FR = { idle: 2, walk: 4, write: 2, think: 2, sleepy: 2, happy: 2 };
const FPS = { idle: 2.2, walk: 8, write: 4, think: 2, sleepy: 1.5, happy: 6 };
const ACT = { writing: 'write', thinking: 'think', stopped: 'sleepy', done: 'happy', off: 'idle' };
const now = () => performance.now() / 1000;
let last = now();
function frameSrc(ch, act, t) { const i = Math.floor(t * FPS[act]) % FR[act] + 1; return `assets/chars/char${ch}_${act}_0${i}.png`; }
function tick() {
  const t = now(), dt = Math.min(0.1, t - last); last = t;
  FLOORS.forEach((f) => {
    const R = rooms[f.id]; const v = R.view; if (!v || v.empty) return;
    let act;
    if (R.anim && t < R.animEnd) act = R.anim;
    else {
      R.anim = null;
      const roams = v.online && v.act === 'thinking';
      if (roams) {
        if (R.wait > 0) { R.wait -= dt; act = ACT[v.act]; }
        else {
          const d = R.tx - R.x;
          if (Math.abs(d) < 2) { R.wait = 1.5 + Math.random() * 2.5; R.tx = 10 + Math.random() * 180; act = ACT[v.act]; }
          else { R.dir = d > 0 ? 1 : -1; R.x += R.dir * 38 * dt; act = 'walk'; }
        }
      } else act = ACT[v.act] || 'idle';
    }
    const src = frameSrc(f.ch, act, t);
    if (R.img.getAttribute('src') !== src) R.img.setAttribute('src', src);
    R.box.style.transform = `translateX(${R.x}px)`;
    R.img.style.transform = R.dir < 0 ? 'scaleX(-1)' : '';
  });
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

// 목표 달성 연출 (별 그림 1장)
function celebrate(fid) {
  const R = rooms[fid]; const c = 10 + R.x + 52; const cx = Math.min(410, c + (c > 300 ? -64 : 64)), cy = R.f.top + 42;
  const el = document.createElement('img'); el.className = 'fx'; el.src = 'assets/effects/celebration_02.png';
  el.style.cssText = `left:${cx - 39}px;top:${cy - 39}px;width:78px;height:78px`; house.appendChild(el);
  el.animate([{ transform: 'scale(0)', opacity: 0 }, { transform: 'scale(1.15)', opacity: 1, offset: 0.18 }, { transform: 'scale(1)', opacity: 1, offset: 0.28 }, { transform: 'scale(1)', opacity: 1, offset: 0.8 }, { transform: 'translateY(-14px) scale(.9)', opacity: 0 }], { duration: 2000, easing: 'ease-out' }).onfinish = () => el.remove();
  R.anim = 'happy'; R.animEnd = now() + 4;   // 달성한 순간에만 기뻐하고, 그 뒤엔 평소 몸짓
}

// ---------- 내 글쓰기 상태 ----------
const H = S.hwp || {};
function myStatus() {
  if (!hwpSnap || !hwpSnap.lastChangeAt) return 'stopped';
  const idle = (Date.now() - hwpSnap.lastChangeAt) / 1000;
  return idle < (H.writingSec || 8) ? 'writing' : idle < (H.stopAfterSec || 60) ? 'thinking' : 'stopped';
}
let lastSentStatus = null, lastSentCount = null, lastSentAt = 0, pendingCountT = null;
function writePresence(force) {
  if (!me.uid || !me.floor) return;
  const st = myStatus();
  if (!force && st === lastSentStatus) return;
  lastSentStatus = st;
  const p = ref(db, `presence/${me.uid}/${BOOT.device}`);
  set(p, { at: serverTimestamp(), st }).catch((e) => window.api.log('presence ' + e.message));
}
let disconnectSet = false;
function armPresence() {
  if (disconnectSet || !me.uid) return;
  disconnectSet = true;
  onDisconnect(ref(db, `presence/${me.uid}/${BOOT.device}`)).remove();
}
setInterval(() => { if (me.floor) { lastSentStatus = null; writePresence(true); } }, ((S.presence && S.presence.heartbeatSec) || 60) * 1000);

// 내 PC가 센 오늘 글자수를 올림 (PC 2대면 각자 자기 숫자만 올리고, 보는 쪽에서 더함)
function sendCount() {
  if (!me.uid || !me.floor || !hwpSnap || hwpSnap.date !== today) return;
  const n = hwpSnap.written[0];
  if (n === lastSentCount) return;
  const since = Date.now() - lastSentAt;
  if (since < 2500) { clearTimeout(pendingCountT); pendingCountT = setTimeout(sendCount, 2600 - since); return; }
  lastSentCount = n; lastSentAt = Date.now();
  update(ref(db, `days/${today}/${me.uid}`), { [`dev/${BOOT.device}`]: n, goal: me.goal }).catch((e) => window.api.log('count ' + e.message));
}
let celebrated = {};
function checkGoal() {
  if (!me.uid || !me.floor) return;
  const cur = totalOf(me.uid), goal = goalOf(me.uid);
  const d = daysMap[me.uid] || {};
  if (cur >= goal && !d.doneAt && !celebrated[today]) {
    celebrated[today] = true;
    runTransaction(ref(db, `days/${today}/${me.uid}/doneAt`), (v) => v || serverNow()).catch(() => {});
    play('goal_complete'); celebrate(me.floor); toast('오늘 목표 달성! 친구들에게 알려졌어요');
  }
}
// 친구가 목표를 달성하는 순간 그 방에 별 연출
let doneSeen = {};
function watchFriendsDone() {
  FLOORS.forEach((f) => {
    const uid = uidOfFloor(f.id); if (!uid || uid === me.uid) return;
    const k = today + uid; const d = daysMap[uid];
    const done = !!(d && d.doneAt);
    if (done && doneSeen[k] === false) celebrate(f.id);
    doneSeen[k] = done;
  });
}

window.api.onHwp((s) => {
  const prevDate = hwpSnap && hwpSnap.date;
  hwpSnap = s;
  if (s.date !== today) { today = s.date; subscribeDays(); }
  else if (prevDate && prevDate !== s.date) subscribeDays();
  writePresence(false); sendCount(); renderRoom(me.floor || 'living'); renderAll(); checkGoal();
});
setInterval(() => { writePresence(false); if (me.floor) { renderRoom(me.floor); lights(); } }, 1000);
setInterval(() => { const d = dateKey(); if (d !== today) { today = d; subscribeDays(); renderAll(); } }, 15 * 1000);

// ---------- Firebase 구독 ----------
let unsubDays = null;
// 날짜가 바뀌면 한 번 알려 줌 (자정에 목표가 새로 시작됨)
let lastDayNotice = today;
function newDayNotice() {
  if (lastDayNotice === today) return;
  lastDayNotice = today;
  if (me.floor) toast('새 날이 시작됐어요. 오늘 글자수는 0부터 다시 세요.');
}
function subscribeDays() {
  newDayNotice();
  if (unsubDays) unsubDays();
  daysMap = {}; lastSentCount = null; doneSeen = {};
  const day = today;
  unsubDays = onValue(ref(db, `days/${day}`), (s) => { daysMap = s.val() || {}; renderAll(); watchFriendsDone(); checkGoal(); },
    (err) => { window.api.log('구독 끊김 days: ' + (err && (err.code || err.message))); setTimeout(() => { if (day === today) subscribeDays(); }, 5000); });
}
// 권한 오류 등으로 구독이 끊기면(Firebase는 끊긴 구독을 다시 잇지 않음) 몇 초 뒤 다시 구독
function watch(path, onData) {
  onValue(ref(db, path), onData, (err) => {
    window.api.log(`구독 끊김 ${path}: ${err && (err.code || err.message)}`);
    setTimeout(() => watch(path, onData), 5000);
  });
}
function subscribeShared() {
  watch('floors', (s) => { floorsMap = s.val() || {}; renderAll(); });
  watch('users', (s) => { usersMap = s.val() || {}; renderAll(); });
  watch('presence', (s) => { presenceMap = s.val() || {}; renderAll(); });
  subscribeDays();
}

// ---------- 시작: 로그인 → 내 층 확인 → 없으면 캐릭터 고르기 ----------
function ensureUser() {
  return new Promise((resolve, reject) => {
    const unsub = onAuthStateChanged(auth, async (user) => {
      unsub();
      if (user) return resolve(user);
      try { resolve((await signInAnonymously(auth)).user); } catch (e) { reject(e); }
    }, reject);
  });
}
async function start() {
  let user;
  try { user = await ensureUser(); }
  catch (e) { ui.blocker('서버에 들어가지 못했어요', '인터넷 연결을 확인하고 프로그램을 다시 켜 주세요.<br><small>' + esc(e.code || e.message) + '</small>'); return; }
  me.uid = user.uid;
  subscribeShared();
  let fs = null, us = null;
  for (let i = 0; i < 5 && !fs; i++) {
    try { [fs, us] = await Promise.all([get(ref(db, 'floors')), get(ref(db, `users/${me.uid}`))]); }
    catch (e) { window.api.log('시작 정보 읽기 실패: ' + (e.code || e.message)); await new Promise((r) => setTimeout(r, 2000 * (i + 1))); }
  }
  // 서버에서 못 읽었는데 캐릭터 고르기 화면을 띄우면 안 됨 (껐다 켜면 처음 화면이 뜨던 문제)
  if (!fs) { ui.blocker('서버에서 내 방 정보를 못 읽었어요', '인터넷 연결을 확인하고 아래 새로고침이나 프로그램을 다시 켜 주세요.'); return; }
  const floors = fs.val() || {}; const u = us && us.val();
  const mine = Object.keys(floors).find((k) => floors[k] === me.uid);
  window.api.log(`시작: 내 층 ${mine || '없음'}, 캐릭터 정보 ${u ? '있음' : '없음'}`);
  if (mine) enterHouse(mine, u || { name: '이름 없음', goal: me.goal });
  else firstRun(floors);
}
function enterHouse(fid, u) {
  me.floor = fid; me.name = u.name; me.goal = Number(u.goal) || me.goal;
  armPresence(); lastSentStatus = null; writePresence(true); sendCount();
  subscribeMail();
  renderAll();
}

// 처음 실행: 2×2 캐릭터 카드, 이름은 직접 정함. 이미 쓰는 층은 '사용 중' — 내 다른 PC라면 비밀번호로 연결.
function firstRun(floors) {
  let pick = null;
  const pop = open(`<h3>원고 하우스에 어서 와요!</h3><p class="sub">함께 쓸 캐릭터를 골라요. 고른 캐릭터의 층이 내 방이 돼요.</p>
    <div class="sel" id="sel">${FLOORS.map((f) => { const taken = !!floors[f.id]; const nm = taken && usersMap[floors[f.id]] ? usersMap[floors[f.id]].name : '';
      return `<button data-f="${f.id}" aria-pressed="false" class="${taken ? 'is-taken' : ''}"><img src="assets/chars/char${f.ch}_select.png" alt=""><b>${f.label}</b>${nm ? `<span class="nm2">${esc(nm)}</span>` : ''}<small>${taken ? '다른 친구가 쓰는 중!<br>내 다른 PC면 눌러 주세요!' : '고를 수 있어요.'}</small>${taken ? '<span class="taken">사용 중</span>' : ''}</button>`; }).join('')}</div>
    <div id="pickArea"></div>`, 'first', { locked: true });
  const area = pop.querySelector('#pickArea');
  function showNew() {
    area.innerHTML = `<label class="field">캐릭터 이름 (내가 정해요, 8자까지) <input id="fName" maxlength="8" placeholder="예: 레아"></label>
      <label class="field">하루 목표 글자수 (공백 포함) <input id="fGoal" type="text" inputmode="numeric" value="${me.goal}"></label>
      <div class="err" id="fErr"></div>
      <button class="abtn" id="fGo" style="width:100%;padding:8px">이 캐릭터로 시작하기</button>`;
    area.querySelector('#fGo').onclick = async () => {
      const name = area.querySelector('#fName').value.trim(); const goal = Math.round(Number(String(area.querySelector('#fGoal').value).replace(/[^0-9]/g, '')));
      const err = area.querySelector('#fErr');
      if (!name) { err.textContent = '캐릭터 이름을 써 주세요'; return; }
      if (!(goal >= S.goal.min && goal <= S.goal.max)) { err.textContent = `목표는 ${fmt(S.goal.min)}~${fmt(S.goal.max)}자 사이로 정해 주세요`; return; }
      area.querySelector('#fGo').disabled = true;
      try {
        const r = await runTransaction(ref(db, `floors/${pick}`), (v) => (v && v !== me.uid ? undefined : me.uid));
        if (!r.committed || r.snapshot.val() !== me.uid) { err.textContent = '방금 다른 친구가 이 층을 골랐어요. 다른 층을 골라 주세요'; area.querySelector('#fGo').disabled = false; return; }
        const u = { name, floor: pick, goal };
        await set(ref(db, `users/${me.uid}`), u);
        close(true); play('door_open'); enterHouse(pick, u);
        toast(`${name}, ${FLOOR_BY_ID[pick].label}에 들어왔어요`);
      } catch (e) { err.textContent = '저장하지 못했어요: ' + (e.code || e.message); area.querySelector('#fGo').disabled = false; }
    };
    setTimeout(() => area.querySelector('#fName').focus(), 50);
  }
  function showLink(fid) {
    area.innerHTML = `<p style="font-size:13px;margin:8px 0 0;text-align:left">이 층이 <b>내 캐릭터</b>이고 다른 PC에서 이미 쓰고 있다면, 그 PC의 <b>설정 → 다른 PC에서도 쓰기</b>에서 정한 연결 비밀번호를 넣어요.</p>
      <label class="field">연결 비밀번호 <input id="lPw" type="password" maxlength="40"></label><div class="err" id="lErr"></div>
      <button class="abtn" id="lGo" style="width:100%;padding:8px">이 PC를 연결하기</button>`;
    area.querySelector('#lGo').onclick = async () => {
      const pw = area.querySelector('#lPw').value; const err = area.querySelector('#lErr');
      if (pw.length < 6) { err.textContent = '비밀번호는 6자 이상이에요'; return; }
      area.querySelector('#lGo').disabled = true;
      try {
        const owner = (await get(ref(db, `floors/${fid}`))).val();
        const cred = await signInWithEmailAndPassword(auth, loginEmail(owner), pw);
        me.uid = cred.user.uid; disconnectSet = false;
        const u = (await get(ref(db, `users/${me.uid}`))).val();
        close(true); play('door_open'); enterHouse(fid, u || { name: '이름 없음', goal: me.goal });
        toast('이 PC가 연결됐어요. 두 PC의 글자수가 합쳐져요');
      } catch (e) {
        const c = e.code || '';
        err.textContent = /wrong-password|invalid-credential|user-not-found|invalid-login/.test(c) ? '비밀번호가 맞지 않거나, 아직 첫 PC에서 연결 비밀번호를 정하지 않았어요' : /too-many/.test(c) ? '여러 번 틀려서 잠시 막혔어요. 조금 뒤에 다시 해 주세요' : '연결하지 못했어요: ' + c;
        area.querySelector('#lGo').disabled = false;
      }
    };
    setTimeout(() => area.querySelector('#lPw').focus(), 50);
  }
  pop.querySelector('#sel').onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    pick = b.dataset.f;
    pop.querySelectorAll('#sel button').forEach((x) => x.setAttribute('aria-pressed', x === b));
    if (b.classList.contains('is-taken')) showLink(pick); else showNew();
  };
}

// ---------- 쪽지 ----------
const KEEP = (S.mail && S.mail.keep) || 20, MAXLEN = (S.mail && S.mail.maxLength) || 200;
let mailUnsub = null, mailAddUnsub = null;
function subscribeMail() {
  if (mailUnsub) mailUnsub();
  if (mailAddUnsub) mailAddUnsub();
  const q = query(ref(db, `mail/${me.uid}`), orderByChild('ts'), limitToLast(60));
  mailUnsub = onValue(q, (s) => {
    const list = [];
    s.forEach((c) => { list.push({ id: c.key, ...c.val() }); });
    list.sort((a, b) => (b.ts || 0) - (a.ts || 0));
    // 최근 20개만 보관 (오래된 것은 지움)
    list.slice(KEEP).forEach((m) => remove(ref(db, `mail/${me.uid}/${m.id}`)).catch(() => {}));
    mails = list.slice(0, KEEP);
    badge();
    announceNew(mails);
    if (ui.current() === 'mailbox') VIEWS.mailbox(true);
  }, (err) => { window.api.log('구독 끊김 mail: ' + (err && (err.code || err.message))); setTimeout(subscribeMail, 5000); });
}
// 마지막으로 알린 쪽지 시각을 이 PC에 기억 → 켜져 있을 때 새로 온 쪽지, 꺼져 있는 동안 온 쪽지 모두 띄움
let mailFirst = true;
const seenKey = () => 'wh.mailSeen.' + me.uid;
function announceNew(list) {
  let seen = 0; try { seen = Number(localStorage.getItem(seenKey())) || 0; } catch {}
  const fresh = list.filter((m) => m.from !== me.uid && m.ts && m.ts > seen).sort((x, y) => x.ts - y.ts);
  const max = list.reduce((a, m) => Math.max(a, m.ts || 0), seen);
  try { localStorage.setItem(seenKey(), String(max)); } catch {}
  if (!fresh.length) { mailFirst = false; return; }
  if (mailFirst) {
    // 켜기 전에 온 쪽지: 가장 최근 1개를 띄우고 나머지 수를 알려 줌
    mailFirst = false;
    const last = fresh[fresh.length - 1];
    window.api.log(`꺼져 있는 동안 온 쪽지 ${fresh.length}개`);
    announce(last, fresh.length - 1, true);
    return;
  }
  fresh.forEach((m) => announce(m));
}
function senderInfo(uid) {
  const u = usersMap[uid] || {}; const f = FLOOR_BY_ID[u.floor] || null;
  return { name: u.name || '친구', face: f ? face(f.ch) : null };
}
function announce(m, extra, whileOff) {
  const s = senderInfo(m.from);
  window.api.notify({ kind: 'note', id: m.id, whileOff: !!whileOff, title: `${s.name}의 쪽지`, text: m.text, all: !!m.all, time: timeLabel(m.ts, serverNow()), face: s.face, more: extra || 0 });
}
function badge() { const b = $('#mailBadge'); b.textContent = mails.length; b.hidden = !mails.length; }
function others() { return FLOORS.map((f) => uidOfFloor(f.id)).filter((u) => u && u !== me.uid && usersMap[u]); }
async function sendMail(to, text, replyTo) {
  const targets = to === 'all' ? others() : [to];
  if (!targets.length) throw new Error('아직 쪽지를 받을 친구가 없어요');
  const body = { from: me.uid, all: to === 'all', text, ts: serverTimestamp() };
  const id = push(ref(db, 'mail/_ids')).key;    // 같은 쪽지는 모두에게 같은 번호
  const upd = {};
  targets.forEach((t) => { upd[`mail/${t}/${id}`] = body; });
  await update(ref(db), upd);
  if (replyTo) await remove(ref(db, `mail/${me.uid}/${replyTo.id}`)).catch(() => {});   // 답장하면 내 우편함에서만 지움
  return targets.length;
}
// 쪽지 쓰기·답장은 모니터 가운데 따로 뜨는 창에서 (끌어서 옮길 수 있고, 보내면 저절로 닫힘)
function compose(reply) {
  if (!me.floor) return;
  const friends = others().map((uid) => { const s = senderInfo(uid); return { uid, name: s.name, face: s.face, online: isOnline(uid) }; });
  const r = reply ? { id: reply.id, from: reply.from, all: !!reply.all, text: reply.text, name: senderInfo(reply.from).name } : null;
  if (ui.current() === 'mailbox') close();
  window.api.openCompose({ reply: r, friends, maxLen: MAXLEN });
}
window.api.onComposeDo(async (d) => {
  try {
    const reply = d.replyId ? (mails.find((x) => x.id === d.replyId) || { id: d.replyId }) : null;
    await sendMail(d.to, String(d.text || '').slice(0, MAXLEN), reply);
    window.api.composeResult({ reqId: d.reqId, ok: true });
    toast((d.to === 'all' ? '모두에게' : senderInfo(d.to).name + '에게') + (reply ? ' 답장을 보냈어요. 받은 쪽지는 지웠어요' : ' 쪽지를 보냈어요'));
  } catch (e) {
    const msg = String((e && e.message) || e);
    window.api.composeResult({ reqId: d.reqId, ok: false, msg: msg.includes('PERMISSION') ? '보낼 수 없어요 (권한).' : msg });
  }
});
window.api.onOpenReply((id) => { const m = mails.find((x) => x.id === id); if (m) compose(m); else VIEWS.mailbox(); });
window.api.onNotifyClosed((r) => {
  if (r && r.kind === 'note' && r.action === 'timeout') $('#mailBtn').animate([{ transform: 'scale(1)' }, { transform: 'scale(1.25)' }, { transform: 'scale(1)' }], { duration: 350 });
});

// ---------- 창 ----------
const VIEWS = {
  compose: () => compose(null),
  mailbox(refresh) {
    const html = `<h3><img src="assets/mail/mailbox.png" alt="" style="width:34px;vertical-align:middle"> 우편함</h3><p style="font-size:12px;color:#9A8576;margin:-4px 0 4px;display:flex;align-items:center;gap:6px"><span>최근 ${KEEP}개만 보관해요. 읽음 표시는 없어요.</span><button class="abtn ghost" id="mailClear" style="margin-left:auto;font-size:12px;padding:2px 10px">전체 지우기</button></p><div id="mlist"></div>`;
    const pop = refresh ? ui.layer().querySelector('.pop') : open(html, '', { name: 'mailbox' });
    if (!pop) return;
    const L = pop.querySelector('#mlist');
    L.innerHTML = mails.length ? mails.map((m) => { const s = senderInfo(m.from);
      return `<div class="mail">${s.face ? `<img src="${s.face}" alt="">` : '<span style="width:38px"></span>'}<div class="b"><div class="t"><b style="color:#5A4636">${esc(s.name)}</b><span class="${m.all ? 'to-all' : 'to-me'}">${m.all ? '전체' : '나에게'}</span>${timeLabel(m.ts, serverNow())}</div><div class="m">${esc(m.text)}</div><button class="abtn ghost" data-reply="${m.id}" style="font-size:12px;padding:2px 10px">답장</button></div></div>`; }).join('') : '<div class="empty">받은 쪽지가 없어요</div>';
    L.onclick = (e) => { const b = e.target.closest('[data-reply]'); if (!b) return; const m = mails.find((x) => x.id === b.dataset.reply); if (m) compose(m); };
    const clr = pop.querySelector('#mailClear');
    if (clr) {
      clr.hidden = !mails.length;
      let armed = false;
      clr.onclick = async () => {
        if (!armed) { armed = true; clr.textContent = '한 번 더 누르면 지워요'; setTimeout(() => { armed = false; clr.textContent = '전체 지우기'; }, 4000); return; }
        try { await remove(ref(db, `mail/${me.uid}`)); toast('우편함을 비웠어요'); } catch (e) { toast('지우지 못했어요: ' + (e.code || e.message)); }
      };
    }
  },
  settings() {
    if (!me.floor) return;
    const linked = auth.currentUser && auth.currentUser.providerData.some((p) => p.providerId === 'password');
    const pop = open(`<h3>설정</h3>
      <h4>나와 하루 목표</h4>
      <label class="field">내 캐릭터 이름 <input id="setName" value="${esc(me.name)}" maxlength="8"></label>
      <label class="field">하루 목표 글자수 (공백 포함) <input id="setGoal" type="text" inputmode="numeric" value="${goalOf(me.uid)}"></label>
      <div style="text-align:right"><button class="abtn" id="save">저장</button></div>
      <h4>프로그램</h4>
      <div class="set-row"><span>소리<br><span class="sub">효과음과 쪽지 도착 소리를 켜고 꺼요.</span></span><button class="switch" id="sndSw" aria-pressed="${ui.soundOn()}" aria-label="소리 켜기/끄기"></button></div>
      <div class="set-row"><span>다른 창 위에 고정<br><span class="sub">제목줄의 압정 버튼과 같아요.</span></span><button class="switch" id="pinSw" aria-pressed="${pinned}" aria-label="창 고정"></button></div>
      <div class="set-row"><span>창 크기<br><span class="sub">모니터에 맞게 골라요.</span></span><span class="zooms" id="zooms">${[0.8, 0.9, 1, 1.1].map((z) => `<button class="abtn ghost" data-z="${z}" aria-pressed="${z === zoom}">${Math.round(z * 100)}%</button>`).join('')}</span></div>
      <h4>한글</h4>
      <div class="set-row"><span>한글 연결 확인<br><span class="sub">한글 버전과 지금 읽은 글자수를 보여 줘요.</span></span><button class="abtn" id="chk">확인하기</button></div>
      <div id="chkOut"></div>
      <h4>다른 PC에서도 쓰기</h4>
      <div class="set-row"><span>${linked ? '연결 비밀번호가 정해져 있어요.' : '연결 비밀번호를 설정하면, 다른 PC에서 내 층을 누르고<br>해당 비밀번호로 연결할 수 있어요.'}<br><span class="sub">이메일 주소는 필요 없어요. 6자 이상으로 정해요.</span></span></div>
      <div style="display:flex;gap:6px;align-items:center"><input id="pw" type="password" maxlength="40" placeholder="${linked ? '새 비밀번호' : '비밀번호 정하기'}" style="flex:1;font:inherit;border:1.5px solid #E3CDB4;border-radius:8px;padding:5px 8px"><button class="abtn" id="pwGo">${linked ? '바꾸기' : '정하기'}</button></div>
      <div class="err" id="pwErr"></div>
      <h4>버전과 도움</h4>
      <div class="set-row"><span id="verTxt">버전 ${BOOT.version}</span><button class="abtn ghost" id="upd">업데이트 확인</button></div>
      <div class="set-row"><span>문제 알려 주기<br><span class="sub">진단 기록 파일을 바탕 화면에 만들어요.<br>그 파일을 보내 주세요.</span></span><button class="abtn ghost twoline" id="diag">파일<br>만들기</button></div>
      <div class="set-row"><span>프로그램 끄기<br><span class="sub">원고 하우스를 완전히 꺼요. 제목줄의 X 버튼과 같아요.</span></span><button class="abtn ghost" id="quitApp">완전히 끄기</button></div>
      <div id="testkitHost"></div>`, 'settings', { name: 'settings' });
    pop.querySelector('#save').onclick = async () => {
      const n = pop.querySelector('#setName').value.trim(); const g = Math.round(Number(String(pop.querySelector('#setGoal').value).replace(/[^0-9]/g, '')));
      if (!n) { toast('이름을 써 주세요'); return; }
      if (!(g >= S.goal.min && g <= S.goal.max)) { toast(`목표는 ${fmt(S.goal.min)}~${fmt(S.goal.max)}자 사이예요`); return; }
      try {
        await update(ref(db, `users/${me.uid}`), { name: n, goal: g });
        await update(ref(db, `days/${today}/${me.uid}`), { goal: g });
        me.name = n; me.goal = g; delete celebrated[today];
        if (totalOf(me.uid) < g) await remove(ref(db, `days/${today}/${me.uid}/doneAt`)).catch(() => {});
        renderAll(); toast('저장했어요');
      } catch (e) { toast('저장하지 못했어요: ' + (e.code || e.message)); }
    };
    pop.querySelector('#sndSw').onclick = async (e) => { const el = e.currentTarget; const v = !ui.soundOn(); ui.setSound(v); el.setAttribute('aria-pressed', v); await window.api.setSound(v); toast(v ? '소리를 켰어요' : '소리를 껐어요'); };
    pop.querySelector('#zooms').onclick = async (e) => {
      const b = e.target.closest('[data-z]'); if (!b) return;
      zoom = await window.api.setZoom(Number(b.dataset.z));
      pop.querySelectorAll('#zooms [data-z]').forEach((x) => x.setAttribute('aria-pressed', String(Number(x.dataset.z) === zoom)));
    };
    pop.querySelector('#pinSw').onclick = async (e) => { const el = e.currentTarget; await setPinned(!pinned); el.setAttribute('aria-pressed', pinned); };
    pop.querySelector('#chk').onclick = () => hwpCheck(pop.querySelector('#chkOut'), pop.querySelector('#chk'));
    pop.querySelector('#pwGo').onclick = async () => {
      const pw = pop.querySelector('#pw').value; const err = pop.querySelector('#pwErr');
      if (pw.length < 6) { err.textContent = '6자 이상으로 정해 주세요'; return; }
      try {
        if (linked) await updatePassword(auth.currentUser, pw);
        else await linkWithCredential(auth.currentUser, EmailAuthProvider.credential(loginEmail(me.uid), pw));
        await update(ref(db, `users/${me.uid}`), { linked: true });
        err.style.color = '#2F6B34'; err.textContent = '정했어요. 다른 PC에서 처음 켤 때 내 층을 누르고 이 비밀번호를 넣어요';
      } catch (e) { err.style.color = ''; err.textContent = /requires-recent-login/.test(e.code) ? '보안을 위해 이 PC에서 다시 연결한 뒤 바꿀 수 있어요' : '정하지 못했어요: ' + (e.code || e.message); }
    };
    pop.querySelector('#upd').onclick = async () => { await window.api.updateCheck(); pop.querySelector('#verTxt').textContent = '업데이트 확인 중…'; };
    window.api.updateState().then((u) => { const t = pop.querySelector('#verTxt'); if (t) t.textContent = updateText(u); });
    pop.querySelector('#quitApp').onclick = quitApp;
    pop.querySelector('#diag').onclick = async () => { try { const r = await window.api.reportProblem(); if (r && r.ok) toast(`${r.where}에 "${r.name}" 파일을 만들었어요`); else toast('만들지 못했어요: ' + ((r && r.error) || '')); } catch (e) { toast('만들지 못했어요: ' + e.message); } };
    if (BOOT.isTest) mountTestkit(pop.querySelector('#testkitHost'), testkitCtx);
  },
};
document.querySelectorAll('[data-open]').forEach((b) => { b.onclick = () => VIEWS[b.dataset.open](); });

function updateText(u) {
  const s = u.state;
  if (!u.enabled && s !== 'ready') return `버전 ${BOOT.version}${BOOT.platform === 'win32' ? '' : ''}`;
  return s === 'checking' ? '업데이트 확인 중…' : s === 'downloading' ? `새 버전 ${u.version} 받는 중…` : s === 'ready' ? `새 버전 ${u.version} 준비됨 · 끌 때 바뀌어요` : s === 'latest' ? `버전 ${BOOT.version} · 최신이에요` : s === 'error' ? `버전 ${BOOT.version} · 확인 실패 (인터넷 확인)` : `버전 ${BOOT.version}`;
}
window.api.onUpdate((u) => {
  const t = document.querySelector('#verTxt');
  if (u.state === 'disabled') { if (t) t.textContent = `버전 ${BOOT.version} · 설치본에서만 업데이트해요`; return; }
  if (t) t.textContent = updateText({ ...u, enabled: true });
  if (u.state === 'latest') toast('지금 최신 버전이에요');
});

async function hwpCheck(out, btn) {
  btn.disabled = true; out.className = 'check-out'; out.textContent = '한글을 확인하는 중… (최대 20초)';
  const r = await window.api.hwpCheck();
  btn.disabled = false;
  if (!r || !r.ok) {
    out.className = 'check-out bad';
    out.textContent = r && r.reason === 'notwin' ? '한글 연결은 Windows에서만 돼요.' : '한글에서 대답이 없어요. 한글을 켜고 원고를 연 뒤 다시 눌러 주세요.';
    return;
  }
  const v = r.version || {}; const st = r.state || {};
  const ver = v.product || v.file || v.com || '';
  const okConn = st.status === 'connected';
  out.className = 'check-out ' + (okConn ? 'ok' : 'bad');
  out.textContent = [
    okConn ? '✓ 한글 연결 성공' : (v.found ? '△ 한글은 찾았지만 아직 본문을 못 읽었어요' : '✗ 켜져 있는 한글을 찾지 못했어요'),
    `한글 프로그램: ${v.name || '알 수 없음'}${ver ? ` (버전 ${ver}${guessYear(ver) ? ', ' + guessYear(ver) + ' 추정' : ''})` : ''}`,
    `지금 세는 문서: ${st.docName || '-'}`,
    `문서 글자수: ${fmt((st.docCounts || [0])[0])}자 (공백 포함) / ${fmt((st.docCounts || [0, 0])[1])}자 (공백 제외)`,
    `오늘 이 PC에서 쓴 양: ${fmt((st.written || [0])[0])}자`,
    `읽는 방법: ${st.method === 'file' ? '저장할 때마다 파일로' : st.method ? '실시간(' + st.method + ')' : '고르는 중'}`,
    `상태: ${st.statusText || ''}`,
  ].join('\n');
}
// [추정] 한글 제품 버전 번호와 출시 연도 대응 (8=2010, 9=NEO, 10=2018, 11=2020, 12=2022, 13=2024)
function guessYear(v) { const m = String(v).match(/^(\d+)/); const n = m ? +m[1] : 0; return { 8: '한글 2010', 9: '한글 NEO(2016)', 10: '한글 2018', 11: '한글 2020', 12: '한글 2022', 13: '한글 2024' }[n] || ''; }

// ---------- 제목줄 버튼 ----------
let pinned = !!BOOT.pinned;
let zoom = BOOT.zoom || 1;
async function setPinned(v) { pinned = await window.api.setPin(v); $('#pinBtn').setAttribute('aria-pressed', pinned); }
$('#pinBtn').setAttribute('aria-pressed', pinned);
$('#pinBtn').onclick = () => setPinned(!pinned);
$('#minBtn').onclick = () => window.api.win('min');
async function quitApp() {
  if (me.uid && me.floor) { try { await Promise.race([remove(ref(db, `presence/${me.uid}/${BOOT.device}`)), new Promise((r) => setTimeout(r, 1500))]); } catch {} }
  window.api.win('quit');
}
$('#closeBtn').onclick = quitApp;
$('#refreshBtn').onclick = async (e) => {
  const b = e.currentTarget; b.classList.remove('spin'); void b.offsetWidth; b.classList.add('spin');
  goOffline(db); setTimeout(() => goOnline(db), 300);
  await window.api.hwpRefresh();
  lastSentCount = null; lastSentStatus = null;
  setTimeout(() => { writePresence(true); sendCount(); renderAll(); }, 1500);
  toast('접속 상태와 글자수를 다시 불러왔어요');
};

// ---------- 테스트 판 시험 도구에 넘길 것 ----------
const testkitCtx = {
  toast, play, me, BOOT,
  dateKey: () => today,
  shift: async (ms) => { timeShift = await window.api.test.shift(ms); setSky(); const d = dateKey(); if (d !== today) { today = d; subscribeDays(); } renderAll(); return timeShift; },
  shiftReset: async () => { timeShift = await window.api.test.shiftReset(); setSky(); today = dateKey(); subscribeDays(); renderAll(); },
  msToMidnight: () => { const d = new Date(serverNow()); const n = new Date(d); n.setHours(24, 0, 5, 0); return n - d; },
  skyOverride: (k) => { skyForced = k; setSky(); },
  offline: (off) => { if (off) goOffline(db); else goOnline(db); },
  fakeNote: () => announce({ id: 'test-' + Date.now(), from: me.uid, all: false, text: '시험 쪽지예요. 모니터 가운데에 떴나요? 키보드는 그대로인가요?', ts: serverNow() }),
  clearAll: async () => {
    await window.api.test.resetLocal();
    const all = (await get(ref(db, 'days'))).val() || {};
    const upd = {}; Object.keys(all).forEach((d) => { if (all[d] && all[d][me.uid]) upd[`days/${d}/${me.uid}`] = null; });
    upd[`mail/${me.uid}`] = null;
    await update(ref(db), upd);
    delete celebrated[today]; lastSentCount = null; renderAll();
  },
  leaveFloor: async () => {
    const linked = auth.currentUser && auth.currentUser.providerData.some((p) => p.providerId === 'password');
    if (linked) {
      // 다른 PC와 같은 캐릭터를 쓰는 중이면 층을 비우지 않고 이 PC만 빠짐 (다른 PC 캐릭터가 사라지던 문제)
      await remove(ref(db, `presence/${me.uid}/${BOOT.device}`)).catch(() => {});
      window.api.log('시험 도구: 이 PC만 연결 끊음 (층은 그대로)');
      await signOut(auth).catch(() => {});
      location.reload();
      return;
    }
    await remove(ref(db, `presence/${me.uid}`)).catch(() => {});
    await update(ref(db), { [`floors/${me.floor}`]: null, [`users/${me.uid}`]: null });
    await signOut(auth).catch(() => {});
    location.reload();
  },
};

start();

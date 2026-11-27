// 글자 세기 · 기록 저장 · 원고 파일 읽기 (화면과 상관없는 부분)
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const UNSAVED_KEY = 'unsaved';
const CYCLE_DAYS = 30;

// 'YYYY-MM-DD' 날짜 계산 (시간대 영향 없게 UTC 기준으로)
// 문서 하나가 그날 늘어난 글자 수 (예전 형식 start/last 도 읽음)
function docValue(e) {
  if (e.added) return e.added;
  if (e.start && e.last) return [e.last[0] - e.start[0], e.last[1] - e.start[1]];
  return [0, 0];
}

function addDays(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

function countChars(text) {
  const t = String(text || '').replace(/[\r\n]/g, '');
  return [t.length, t.replace(/\s/g, '').length];   // [공백 포함, 공백 제외]
}

// ------------------------------------------------------------ 기록
class Store {
  constructor(file) {
    this.file = file;
    this.data = { settings: { goal: 5000, basis: 'with' }, known: {}, days: {} };
    if (fs.existsSync(file)) {
      try {
        const loaded = JSON.parse(fs.readFileSync(file, 'utf8'));
        this.data = { ...this.data, ...loaded,
          settings: { goal: 5000, basis: 'with', ...(loaded.settings || {}) } };
        this.data.known = this.data.known || {};
        this.data.session = this.data.session || null;
        this.data.days = this.data.days || {};
      } catch (e) {
        fs.renameSync(file, file + '.broken');   // 깨진 파일은 옆에 보관하고 새로 시작
      }
    }
  }
  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 1), 'utf8');
    fs.renameSync(tmp, this.file);
  }
  get settings() { return this.data.settings; }

  // ---------------- 오늘 쓴 양 (실시간 기록)
  // 같은 파일 안에서 늘거나 줄어든 만큼만 더함. 파일을 바꿔도 숫자는 그대로.
  // 종료할 때 '처음부터'를 고르거나 날짜가 바뀐 뒤 켜면 0부터 다시 시작.
  get session() {
    const s = this.data.session;
    if (!s || !Array.isArray(s.written)) this.data.session = { date: null, written: [0, 0], seconds: 0, goalSeconds: null };
    return this.data.session;
  }
  sessionWritten() { return [...this.session.written]; }
  resetSession(date) { this.data.session = { date, written: [0, 0], seconds: 0, goalSeconds: null }; }

  // 날짜별 기록과 실시간 기록에 변화량을 더함
  addDelta(key, name, delta, date) {
    const docs = this.day(date).docs;
    let e = docs[key];
    if (!e) e = docs[key] = { name, added: [0, 0] };
    if (!e.added) e.added = docValue(e);        // 예전 형식(start/last) 기록을 새 형식으로
    e.added[0] += delta[0]; e.added[1] += delta[1]; e.name = name;
    const s = this.session;
    s.written[0] += delta[0]; s.written[1] += delta[1];
    if (!s.date) s.date = date;
  }
  day(date) {
    if (!this.data.days[date]) this.data.days[date] = { goal: this.settings.goal, docs: {} };
    return this.data.days[date];
  }
  renameDoc(oldKey, newKey, date) {
    const docs = this.day(date).docs, known = this.data.known;
    if (docs[oldKey] && !docs[newKey]) { docs[newKey] = docs[oldKey]; delete docs[oldKey]; }
    if (known[oldKey] && !known[newKey]) { known[newKey] = known[oldKey]; delete known[oldKey]; }
  }
  record(key, name, counts, date) {
    const docs = this.day(date).docs, known = this.data.known;
    let changed = false;
    if (!docs[key]) {
      // 오늘 처음 보는 문서: 전에 본 적 있으면 그때 글자 수, 처음이면 지금 글자 수에서 시작
      const start = key === UNSAVED_KEY ? [0, 0] : (known[key] || counts);
      docs[key] = { name, start: [...start], last: [...counts] };
      changed = true;
    }
    const e = docs[key];
    if (e.last[0] !== counts[0] || e.last[1] !== counts[1] || e.name !== name) {
      e.last = [...counts]; e.name = name; changed = true;
    }
    const k = known[key];
    if (!k || k[0] !== counts[0] || k[1] !== counts[1]) { known[key] = [...counts]; changed = true; }
    return changed;
  }
  written(date) {
    const d = this.data.days[date];
    if (!d) return [0, 0];
    let a = 0, b = 0;
    for (const e of Object.values(d.docs)) { const v = docValue(e); a += v[0]; b += v[1]; }
    return [a, b];
  }
  setGoal(goal, basis, date) {
    this.settings.goal = goal; this.settings.basis = basis;
    this.day(date).goal = goal;
  }
  // ---------------- 작업 시간
  // 글자 수가 바뀔 때마다 호출. 직전 변화와의 간격이 idleSec 이하면 그 시간을 작업 시간으로 더함
  addWorkTime(date, gapMs) {
    const d = this.day(date);
    d.seconds = (d.seconds || 0) + gapMs / 1000;
    this.session.seconds = (this.session.seconds || 0) + gapMs / 1000;
  }
  idleSec() { return this.settings.idleSec || 60; }

  // ---------------- 30일 주기 정리
  cycleStart(today) {
    if (!this.settings.cycleStart) {
      const dates = Object.keys(this.data.days).sort();
      this.settings.cycleStart = dates[0] && dates[0] < today ? dates[0] : today;
    }
    return this.settings.cycleStart;
  }
  nextCleanup(today) { return addDays(this.cycleStart(today), CYCLE_DAYS); }
  reportDue(today) { return this.nextCleanup(today) <= today; }

  // from ~ to (둘 다 포함) 기간의 보고서
  report(from, to) {
    const idx = this.settings.basis === 'with' ? 0 : 1;
    const days = [];
    for (let d = from; d <= to; d = addDays(d, 1)) {
      const rec = this.data.days[d];
      const w = this.written(d);
      const goal = (rec && rec.goal) || this.settings.goal;
      days.push({ date: d, with: w[0], without: w[1], goal, recorded: !!rec, done: !!rec && w[idx] >= goal, seconds: Math.round((rec && rec.seconds) || 0) });
    }
    const sum = (k) => days.reduce((a, x) => a + x[k], 0);
    const worked = days.filter(x => x.recorded && (x.with > 0 || x.without > 0));
    let best = null, streak = 0, bestStreak = 0;
    for (const x of days) {
      const v = idx === 0 ? x.with : x.without;
      if (!best || v > (idx === 0 ? best.with : best.without)) best = x;
      streak = x.done ? streak + 1 : 0;
      bestStreak = Math.max(bestStreak, streak);
    }
    const docs = {};
    for (const x of days) {
      const rec = this.data.days[x.date];
      if (!rec) continue;
      for (const e of Object.values(rec.docs)) {
        const v = docValue(e)[idx];
        docs[e.name] = (docs[e.name] || 0) + v;
      }
    }
    const topDocs = Object.entries(docs).filter(([, v]) => v > 0)
      .sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, v]) => ({ name, value: v }));
    const total = idx === 0 ? sum('with') : sum('without');
    return {
      from, to, basis: this.settings.basis, days,
      totalWith: sum('with'), totalWithout: sum('without'), totalSeconds: sum('seconds'),
      workedDays: worked.length,
      doneDays: days.filter(x => x.done).length,
      avg: worked.length ? Math.round(total / worked.length) : 0,
      best: best && (idx === 0 ? best.with : best.without) > 0 ? best : null,
      bestStreak, topDocs,
    };
  }
  dueReport(today) {
    if (!this.reportDue(today)) return null;
    return this.report(this.cycleStart(today), addDays(today, -1));
  }
  currentReport(today) { return this.report(this.cycleStart(today), today); }

  // 보고서를 본 뒤: 오늘 이전 기록을 지우고 오늘부터 새 주기 시작
  closeCycle(today) {
    for (const d of Object.keys(this.data.days)) if (d < today) delete this.data.days[d];
    this.settings.cycleStart = today;
  }
  deleteDay(date) { delete this.data.days[date]; }
  clearAll(today) { this.data.days = {}; this.settings.cycleStart = today; }

  summary(today) {
    const idx = this.settings.basis === 'with' ? 0 : 1;
    const dates = Object.keys(this.data.days).sort().reverse();
    if (!dates.includes(today)) dates.unshift(today);
    return dates.map(date => {
      const w = this.written(date);
      const goal = (this.data.days[date] && this.data.days[date].goal) || this.settings.goal;
      const seconds = Math.round((this.data.days[date] && this.data.days[date].seconds) || 0);
      return { date, with: w[0], without: w[1], goal, done: w[idx] >= goal, seconds };
    });
  }
}

// ------------------------------------------------------------ 파일 읽기 (파일 감시 모드)
const CHAR_CTRL = new Set([0, 10, 13, 24, 25, 26, 27, 28, 29, 30, 31]);
const HWPTAG_PARA_TEXT = 0x10 + 51;

function paraText(buf) {
  let out = '';
  const n = Math.floor(buf.length / 2);
  for (let i = 0; i < n;) {
    const c = buf.readUInt16LE(i * 2);
    if (c >= 32) { out += String.fromCharCode(c); i += 1; }
    else if (CHAR_CTRL.has(c)) { if (c === 10 || c === 13) out += '\n'; i += 1; }
    else { if (c === 9) out += '\t'; i += 8; }
  }
  return out;
}

function parseHwpRecords(buf) {
  const parts = [];
  let pos = 0;
  while (pos + 4 <= buf.length) {
    const h = buf.readUInt32LE(pos); pos += 4;
    const tag = h & 0x3ff;
    let len = (h >>> 20) & 0xfff;
    if (len === 0xfff) { len = buf.readUInt32LE(pos); pos += 4; }
    if (tag === HWPTAG_PARA_TEXT) parts.push(paraText(buf.subarray(pos, pos + len)));
    pos += len;
  }
  return parts.join('\n');
}

function readHwp(file) {
  const CFB = require('cfb');
  const cfb = CFB.read(fs.readFileSync(file), { type: 'buffer' });
  const header = Buffer.from(CFB.find(cfb, 'FileHeader').content);
  const flags = header.readUInt32LE(36);
  if (flags & 0x02) throw new Error('암호가 걸린 문서는 읽을 수 없습니다.');
  const compressed = !!(flags & 0x01);
  const sections = cfb.FullPaths
    .map((p, i) => ({ p, i }))
    .filter(x => /\/BodyText\/Section\d+$/.test(x.p))
    .sort((a, b) => +a.p.match(/(\d+)$/)[1] - +b.p.match(/(\d+)$/)[1]);
  return sections.map(({ i }) => {
    let data = Buffer.from(cfb.FileIndex[i].content);
    if (compressed) data = zlib.inflateRawSync(data);
    return parseHwpRecords(data);
  }).join('\n');
}

async function readHwpx(file) {
  const JSZip = require('jszip');
  const zip = await JSZip.loadAsync(fs.readFileSync(file));
  const names = Object.keys(zip.files)
    .filter(n => /^Contents\/section\d+\.xml$/.test(n))
    .sort((a, b) => +a.match(/(\d+)\.xml$/)[1] - +b.match(/(\d+)\.xml$/)[1]);
  let out = '';
  for (const n of names) {
    const xml = await zip.file(n).async('string');
    // <hp:t> 안의 글자만 모음 (안에 있는 다른 태그는 지움)
    const re = /<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>|<(?:\w+:)?p[\s>]/g;
    let m;
    while ((m = re.exec(xml))) {
      if (m[1] !== undefined) out += decodeXml(m[1].replace(/<[^>]*>/g, ''));
      else out += '\n';
    }
  }
  return out;
}

function decodeXml(s) {
  return s.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-f]+);/gi, (_, e) => {
    const map = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
    if (map[e.toLowerCase()]) return map[e.toLowerCase()];
    return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
  });
}

async function readFileText(file) {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.hwpx') return readHwpx(file);
  if (ext === '.hwp') return readHwp(file);
  if (ext === '.txt') return fs.readFileSync(file, 'utf8');
  throw new Error('지원하지 않는 파일 형식입니다: ' + ext);
}

module.exports = { countChars, Store, UNSAVED_KEY, addDays, CYCLE_DAYS, parseHwpRecords, readHwpx, readFileText, HWPTAG_PARA_TEXT };

// 층·캐릭터·글자 표시 같은 공용 값
// 위에서부터 다락, 침실, 거실, 서재. 층마다 캐릭터가 정해져 있음 (이름은 쓰는 사람이 정함)
export const FLOORS = [
  { id: 'attic', ch: 4, label: '다락', top: 87 },
  { id: 'bedroom', ch: 1, label: '침실', top: 225 },
  { id: 'living', ch: 3, label: '거실', top: 363 },
  { id: 'study', ch: 2, label: '서재', top: 501 },
];
export const FLOOR_BY_ID = Object.fromEntries(FLOORS.map((f) => [f.id, f]));
export const charOf = (fid) => (FLOOR_BY_ID[fid] || {}).ch;
export const face = (ch) => `assets/chars/char${ch}_face.png`;
export const STATUS = { writing: '쓰는 중', thinking: '생각 중', stopped: '멈춤', done: '목표 달성!', off: '외출 중' };
export const fmt = (n) => Number(n || 0).toLocaleString('ko-KR');
export const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export function hhmm(sec) { sec = Math.max(0, Math.floor(sec || 0)); const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60); return h ? `${h}시간 ${m}분` : `${m}분`; }
export function timeLabel(ts, nowTs) {
  if (!ts) return '';
  const d = new Date(ts), n = new Date(nowTs || Date.now());
  const h = d.getHours(), m = String(d.getMinutes()).padStart(2, '0');
  const t = `${h < 12 ? '오전' : '오후'} ${h % 12 || 12}:${m}`;
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(n) - day(d)) / 86400000);
  return diff === 0 ? t : diff === 1 ? '어제 ' + t : `${d.getMonth() + 1}월 ${d.getDate()}일 ${t}`;
}

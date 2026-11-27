// 팝업·토스트·소리
const SOUNDS = ['note_arrival', 'goal_complete', 'door_open', 'window_open', 'window_close', 'ta_da'];
export function createUI({ sound }) {
  const app = document.getElementById('app');
  const layer = document.getElementById('layer');
  let soundOn = sound !== false, curName = null, locked = false;
  const audio = {};
  SOUNDS.forEach((n) => { const a = new Audio(`assets/sounds/${n}.wav`); a.preload = 'auto'; audio[n] = a; });
  function play(n, v) { if (!soundOn || !audio[n]) return; try { const a = audio[n].cloneNode(); a.volume = v || 0.8; a.play().catch(() => {}); } catch {} }
  function close(force) {
    if (locked && !force) return;
    if (layer.innerHTML) { play('window_close'); layer.innerHTML = ''; }
    curName = null; locked = false;
  }
  function open(html, cls, opt = {}) {
    play('window_open');
    locked = !!opt.locked; curName = opt.name || null;
    const noX = locked || /paper/.test(cls || '');
    layer.innerHTML = `<div class="scrim"><div class="pop ${cls || ''}" role="dialog">${noX ? '' : '<button class="x" aria-label="닫기"><img src="assets/ui/btn_close.png" alt=""></button>'}${html}</div></div>`;
    layer.querySelector('.scrim').addEventListener('click', (e) => { if (e.target.classList.contains('scrim') || e.target.closest('.x')) close(); });
    return layer.querySelector('.pop');
  }
  addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
  let tt;
  function toast(m) {
    let t = app.querySelector('.toast');
    if (!t) { t = document.createElement('div'); t.className = 'toast'; app.appendChild(t); }
    t.textContent = m; t.style.opacity = 1; clearTimeout(tt); tt = setTimeout(() => { t.style.opacity = 0; }, 2600);
  }
  function blocker(title, html) {
    const b = document.createElement('div'); b.className = 'blocker';
    b.innerHTML = `<img src="assets/ui/app_icon.png" alt="" style="width:72px"><h3>${title}</h3><p>${html}</p>`;
    app.appendChild(b);
  }
  return { play, open, close, toast, blocker, layer: () => layer, current: () => curName, soundOn: () => soundOn, setSound: (v) => { soundOn = !!v; } };
}

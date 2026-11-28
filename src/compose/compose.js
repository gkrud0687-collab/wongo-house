// 쪽지 쓰기 / 답장 창 (모니터 가운데, 끌어서 옮길 수 있음). 보내기는 집 창이 대신 하고, 성공하면 이 창은 저절로 닫힘.
(function () {
  const $ = (s) => document.querySelector(s);
  let d = null, to = 'all', busy = false;
  const ta = $('#text');
  function rw() {
    const who = $('#who');
    who.innerHTML = `<button data-to="all" aria-pressed="${to === 'all'}">전체</button>` + d.friends.map((f) =>
      `<button data-to="${f.uid}" aria-pressed="${to === f.uid}" title="${f.online ? '' : '외출 중 (켜면 받아요)'}">${f.face ? `<img src="${f.face}" alt="">` : ''}${esc(f.name)}</button>`).join('');
    if (d.reply) who.querySelectorAll('button').forEach((b) => { b.disabled = b.dataset.to !== String(to); });
  }
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function cnt() { $('#cnt').textContent = ta.value.length + ' / ' + d.maxLen; }
  window.api.onComposeInit((data) => {
    d = data; busy = false;
    const r = d.reply;
    to = r ? (r.all ? 'all' : r.from) : 'all';
    $('#title').textContent = r ? '답장 쓰기' : '쪽지 쓰기';
    $('#sub').textContent = r ? (r.all ? '전체 쪽지라 답장도 모두에게 가요.' : r.name + '에게만 가요.') : '받는 사람을 골라요.';
    const q = $('#quote'); q.hidden = !r; if (r) q.textContent = '↳ ' + r.name + ': ' + r.text;
    ta.maxLength = d.maxLen; ta.value = ''; cnt();
    $('#msg').hidden = true; $('#send').disabled = false;
    rw();
    setTimeout(() => ta.focus(), 60);
  });
  ta.oninput = cnt;
  $('#who').onclick = (e) => { const b = e.target.closest('button'); if (!b || (d && d.reply)) return; to = b.dataset.to; rw(); };
  $('#cancel').onclick = () => window.api.composeClose();
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') window.api.composeClose(); });
  $('#send').onclick = async () => {
    if (busy || !d) return;
    const txt = ta.value.trim();
    const m = $('#msg');
    if (!txt) { m.textContent = '쪽지 내용을 써 주세요.'; m.hidden = false; return; }
    busy = true; $('#send').disabled = true; m.hidden = true;
    const r = await window.api.composeSend({ to, text: txt, replyId: d.reply ? d.reply.id : null });
    if (r && r.ok) return;      // 성공하면 main 이 창을 닫음
    busy = false; $('#send').disabled = false;
    m.textContent = (r && r.msg) || '보내지 못했어요. 다시 눌러 주세요.'; m.hidden = false;
  };
})();

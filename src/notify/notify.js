// 모니터 가운데 알림 창: 쪽지 그림 위에 내용을 보여 주고, 답장/닫기. 15초 안 누르면 줄어들며 우편함으로.
(function () {
  const $ = (s) => document.querySelector(s);
  const card = $('#card');
  let timer = null, left = 0, cur = null;
  const snd = new Audio();
  function done(action) {
    if (!cur) return;
    clearInterval(timer);
    const item = cur; cur = null;
    if (action === 'timeout') {
      card.classList.add('tuck');
      setTimeout(() => { card.hidden = true; card.classList.remove('tuck'); window.api.notifyDone({ action, qid: item.qid }); }, 620);
    } else { card.hidden = true; window.api.notifyDone({ action, qid: item.qid }); }
  }
  function tick() {
    left--;
    $('#left').innerHTML = cur && cur.kind === 'note' ? `${left}초 뒤<br>우편함으로 들어가요.` : `${left}초 뒤 사라져요.`;
    if (left <= 0) done('timeout');
  }
  window.api.onNotifyShow((item) => {
    cur = item;
    $('#title').textContent = item.title || '';
    const tag = $('#tag');
    if (item.kind === 'note') { tag.className = item.all ? 'to-all' : 'to-me'; tag.textContent = item.all ? '전체' : '나에게'; tag.hidden = false; }
    else tag.hidden = true;
    $('#time').textContent = item.time || '';
    const more = $('#more');
    more.hidden = !item.more && !item.whileOff;
    more.textContent = item.whileOff
      ? (item.more ? `꺼져 있는 동안 쪽지 ${item.more + 1}개가 왔어요. 나머지는 우편함에 있어요.` : '꺼져 있는 동안 온 쪽지예요.')
      : (item.more ? `글 쓰는 동안 쪽지 ${item.more + 1}개가 왔어요. 나머지는 우편함에 있어요.` : '');
    const face = $('#face');
    face.hidden = !item.face; if (item.face) face.src = item.face;
    $('#text').textContent = item.text || '';
    $('#replyBtn').hidden = item.kind !== 'note';
    $('#replyBtn').textContent = '답장';
    $('#closeBtn').textContent = item.kind === 'note' ? '닫기' : '확인';
    left = item.shrinkAfterSec || 15;
    $('#left').innerHTML = item.kind === 'note' ? `${left}초 뒤<br>우편함으로 들어가요.` : `${left}초 뒤 사라져요.`;
    card.hidden = false;
    card.classList.remove('pop-in'); void card.offsetWidth; card.classList.add('pop-in');
    clearInterval(timer); timer = setInterval(tick, 1000);
    if (item.sound !== false && item.kind === 'note') { snd.src = 'assets/sounds/note_arrival.wav'; snd.play().catch(() => {}); }
  });
  $('#closeBtn').onclick = () => done('close');
  $('#replyBtn').onclick = () => done('reply');
})();

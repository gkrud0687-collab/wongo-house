// 테스트 판에만 보이는 시험 도구 (설정 창 맨 아래). 진짜 판에는 들어가지 않음.
export function mountTestkit(host, c) {
  host.innerHTML = `<div class="testkit"><b>시험 도구 (테스트 판에만 있어요)</b>
    <div class="row"><button class="abtn" data-t="add100">글자 +100자</button><button class="abtn" data-t="add5000">붙여넣기 +5,001자</button></div>
    <div class="row"><button class="abtn" data-t="typing">한글에서 타자 중인 척</button><button class="abtn" data-t="stop">타자 멈춘 지 3분 지난 척</button><button class="abtn" data-t="note">쪽지 도착 띄우기</button></div>
    <div class="row"><button class="abtn" data-t="midnight">자정 넘기기</button><button class="abtn" data-t="hour">1시간 빨리 감기</button><button class="abtn" data-t="back">시간 되돌리기</button></div>
    <div class="row"><button class="abtn" data-t="sky-day">낮 하늘 보기</button><button class="abtn" data-t="sky-eve">저녁 하늘 보기</button><button class="abtn" data-t="sky-night">밤 하늘 보기</button><button class="abtn" data-t="sky-auto">하늘 원래대로</button></div>
    <div class="row"><button class="abtn" data-t="off">인터넷 끊긴 척</button><button class="abtn" data-t="on">다시 연결</button></div>
    <div class="row"><button class="abtn" data-t="clear">내 시험 기록 모두 지우기</button><button class="abtn" data-t="leave">내 층 비우고 처음부터</button></div>
    <div id="tkOut" style="font-size:11px;color:#7A6656"></div></div>`;
  const out = host.querySelector('#tkOut');
  const say = (m) => { out.textContent = m; c.toast(m); };
  let confirmLeave = false, confirmClear = false;
  host.querySelector('.testkit').onclick = async (e) => {
    const b = e.target.closest('[data-t]'); if (!b) return;
    const t = b.dataset.t;
    if (t === 'add100') { await window.api.test.inject(100); say('+100자를 넣었어요'); }
    if (t === 'add5000') { const r = await window.api.test.inject(5001); say(r && r.skipped ? '한 번에 5,000자를 넘어서 붙여넣기로 보고 세지 않았어요 (정상)' : '들어갔어요 (이상함!)'); }
    if (t === 'typing') { await window.api.test.typing(true); say('지금부터 3분 동안 타자 중으로 봐요. 이때 온 쪽지는 미뤄져야 해요'); }
    if (t === 'stop') { await window.api.test.typing(false); say('타자를 멈춘 지 3분이 지난 것으로 바꿨어요. 미뤄 둔 알림이 5초 안에 떠야 해요'); }
    if (t === 'note') { c.fakeNote(); say('나에게 온 시험 쪽지를 띄웠어요 (우편함에는 안 들어가요)'); }
    if (t === 'midnight') { await c.shift(c.msToMidnight()); say(`자정을 넘겼어요. 오늘 = ${c.dateKey()}, 오늘 쓴 양이 0부터여야 해요`); }
    if (t === 'hour') { await c.shift(3600 * 1000); say(`1시간 빨리 감았어요. 오늘 = ${c.dateKey()}`); }
    if (t === 'back') { await c.shiftReset(); say(`원래 시간으로 돌아왔어요. 오늘 = ${c.dateKey()}`); }
    if (t.startsWith('sky-')) { const k = t.slice(4); c.skyOverride(k === 'auto' ? null : k); say(k === 'auto' ? '하늘을 지금 시각에 맞췄어요' : ({ day: '낮', eve: '저녁', night: '밤' })[k] + ' 하늘로 바꿨어요 (시간은 그대로)'); }
    if (t === 'off') { c.offline(true); say('인터넷이 끊긴 척해요. 이 상태로 글자를 넣고 다시 연결해 보세요'); }
    if (t === 'on') { c.offline(false); say('다시 연결했어요. 친구 화면에 숫자가 맞게 들어가야 해요'); }
    if (t === 'clear') { if (!confirmClear) { confirmClear = true; say('한 번 더 누르면 내 글자수 기록과 우편함을 지워요'); return; } await c.clearAll(); confirmClear = false; say('내 시험 기록을 지웠어요'); }
    if (t === 'leave') { if (!confirmLeave) { confirmLeave = true; say('한 번 더 누르면 내 층을 비우고 캐릭터 고르기부터 다시 해요'); return; } await c.leaveFloor(); }
  };
}

/* SMT — «مين أنا؟» live game */
(function () {
  'use strict';

  var app = document.getElementById('app');
  var flashEl = document.getElementById('flash');
  var qs = new URLSearchParams(location.search);
  var GAME_URL = location.origin + location.pathname;
  var LS = window.localStorage;

  var myId = LS.getItem('smt_pid') || ('p' + Math.random().toString(36).slice(2, 10));
  LS.setItem('smt_pid', myId);
  var myName = LS.getItem('smt_name') || '';

  var role = null;        // 'host' | 'player'
  var code = null;
  var state = null;
  var lastMoveId = 0;
  var pollTimer = null;
  var tickTimer = null;
  var busy = false;
  var hostSkew = 0;       // host clock minus this clock
  var joinSentAt = 0;
  var renderSig = '';
  var finaleShown = false;
  var notFound = false;

  /* ---------- helpers ---------- */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }
  function hostNow() { return Date.now() + hostSkew; }
  function shuffle(a) {
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }
  function genCode() {
    var A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', s = '';
    for (var i = 0; i < 5; i++) s += A[Math.floor(Math.random() * A.length)];
    return s;
  }
  function playerById(id) {
    if (!state || !state.players) return null;
    for (var i = 0; i < state.players.length; i++) if (state.players[i].id === id) return state.players[i];
    return null;
  }
  function joinUrl() { return GAME_URL + '?c=' + code; }
  function toast(msg) {
    flashEl.textContent = msg;
    flashEl.style.fontSize = '22px';
    flashEl.style.fontWeight = '900';
    flashEl.classList.add('on');
    setTimeout(function () { flashEl.classList.remove('on'); }, 1400);
  }
  function bump(sym) {
    flashEl.textContent = sym;
    flashEl.style.fontSize = '';
    flashEl.classList.add('on');
    setTimeout(function () { flashEl.classList.remove('on'); }, 320);
  }

  /* ---------- state ---------- */
  function newState() {
    return {
      v: 1, phase: 'lobby', round: 1, players: [],
      settings: { dur: 75 },
      deck: { round: 1, order: [], pos: 0 },
      turn: null, lastResult: null, finaleAt: null,
      updated: Date.now()
    };
  }

  /* ---------- host ---------- */
  // One automatic retry: the first request on a cold page can lose the race with
  // the service-worker install. If the first attempt actually landed, adopt it.
  async function createRoomSafe(c, st) {
    try { await SB.createRoom(c, st); return true; } catch (e) {}
    try { var r = await SB.getRoom(c); if (r) return true; } catch (e) {}
    await new Promise(function (res) { setTimeout(res, 800); });
    try { await SB.createRoom(c, st); return true; } catch (e) {}
    try { var r2 = await SB.getRoom(c); return !!r2; } catch (e) { return false; }
  }

  async function createRoom() {
    if (!SB.ready) { toast('الإعدادات مش مظبوطة'); return; }
    var c = genCode();
    var st = newState();
    if (!(await createRoomSafe(c, st))) { toast('مش قادر أفتح الغرفة'); return; }
    code = c; role = 'host'; state = st; lastMoveId = 0; hostSkew = 0;
    LS.setItem('smt_host', c);
    history.replaceState(null, '', '?c=' + c + '&h=1');
    startLoops();
    render(true);
  }

  async function resumeHost(c) {
    try {
      var room = await SB.getRoom(c);
      if (!room) { toast('الغرفة مش موجودة'); render(true); return; }
      code = c; role = 'host'; state = room.state; lastMoveId = 0; hostSkew = 0;
      LS.setItem('smt_host', c);
      startLoops(); render(true);
    } catch (e) { toast('مش قادر أوصل للغرفة'); render(true); }
  }

  function startLoops() {
    clearInterval(pollTimer); clearInterval(tickTimer);
    pollTimer = setInterval(role === 'host' ? hostTick : playerTick, role === 'host' ? 450 : 550);
    tickTimer = setInterval(tick, 250);
  }

  async function hostTick() {
    if (busy) return;
    busy = true;
    try {
      var moves = await SB.getMoves(code, lastMoveId);
      var dirty = false;
      if (moves && moves.length) {
        for (var i = 0; i < moves.length; i++) {
          if (moves[i].id > lastMoveId) lastMoveId = moves[i].id;
          if (applyMove(moves[i])) dirty = true;
        }
      }
      if (state.phase === 'turn' && state.turn && Date.now() > state.turn.endsAt) {
        endTurn(); dirty = true;
      }
      if (dirty) await push();
    } catch (e) {
      /* keep the room alive on a transient network error */
    } finally { busy = false; }
  }

  function applyMove(m) {
    var p = m.payload || {};
    if (m.kind === 'join') {
      if (!p.pid) return false;
      var pl = playerById(p.pid);
      if (!pl) {
        var n = state.players.length;
        state.players.push({
          id: p.pid, name: (p.name || 'لاعب').slice(0, 20),
          team: (n % 2 === 0 ? 'A' : 'B'), score: 0
        });
        return true;
      }
      if (p.name && pl.name !== p.name) { pl.name = String(p.name).slice(0, 20); return true; }
      return false;
    }
    if (m.kind === 'team') {
      var pl2 = playerById(p.pid);
      if (pl2 && (p.team === 'A' || p.team === 'B') && pl2.team !== p.team) { pl2.team = p.team; return true; }
      return false;
    }
    if (m.kind === 'answer') {
      if (state.phase === 'turn' && state.turn && state.turn.pid === p.pid && hostNow() >= state.turn.startedAt) {
        applyAnswer(!!p.ok);
        return true;
      }
      return false;
    }
    return false;
  }

  async function push() {
    state.updated = Date.now();
    hostSkew = 0;
    render(true);
    try { await SB.putState(code, state); } catch (e) { /* retried next tick */ }
  }

  /* ---------- game engine (host authoritative) ---------- */
  function deckOf(round) { return WHOAMI.rounds[round - 1].deck; }

  function pullCard() {
    var r = state.round, deck = deckOf(r);
    if (!state.deck || state.deck.round !== r || !state.deck.order || !state.deck.order.length) {
      state.deck = { round: r, order: shuffle(deck.map(function (_, i) { return i; })), pos: 0 };
    }
    if (state.deck.pos >= state.deck.order.length) {
      state.deck.order = shuffle(deck.map(function (_, i) { return i; }));
      state.deck.pos = 0;
    }
    return deck[state.deck.order[state.deck.pos++]];
  }

  function startRound(r) {
    state.round = r;
    state.deck = { round: r, order: [], pos: 0 };
    state.phase = 'round_intro';
    state.turn = null;
    state.lastResult = null;
  }

  function beginRound() {
    var order = state.players.map(function (p) { return p.id; });
    if (!order.length) return;
    startTurn(order[(state.round - 1) % order.length]);
  }

  function startTurn(pid) {
    var c = pullCard();
    var now = Date.now();
    state.phase = 'turn';
    state.lastResult = null;
    state.turn = {
      pid: pid, card: c,
      startedAt: now + 3200,
      endsAt: now + 3200 + state.settings.dur * 1000,
      got: 0, miss: 0
    };
  }

  function applyAnswer(ok) {
    var t = state.turn;
    if (!t) return;
    var pl = playerById(t.pid);
    if (ok) { if (pl) pl.score++; t.got++; } else { t.miss++; }
    var c = pullCard();
    if (!c) { endTurn(); return; }
    t.card = c;
  }

  function endTurn() {
    var t = state.turn;
    if (!t) return;
    var pl = playerById(t.pid);
    state.lastResult = { pid: t.pid, name: pl ? pl.name : '', got: t.got, miss: t.miss };
    state.phase = 'turn_result';
    state.turn = null;
  }

  function nextTurn() {
    var order = state.players.map(function (p) { return p.id; });
    var cur = state.lastResult ? state.lastResult.pid : null;
    var i = order.indexOf(cur);
    if (i >= 0 && i + 1 < order.length) startTurn(order[i + 1]);
    else state.phase = 'round_summary';
  }

  function goFinale() {
    state.phase = 'finale';
    state.finaleAt = Date.now() + 5000;
    state.turn = null;
  }

  function restart() {
    state.phase = 'lobby';
    state.round = 1;
    state.deck = { round: 1, order: [], pos: 0 };
    state.turn = null;
    state.lastResult = null;
    state.finaleAt = null;
    state.players.forEach(function (p) { p.score = 0; });
  }

  /* ---------- player ---------- */
  async function playerTick() {
    if (busy || !code) return;
    busy = true;
    try {
      var room = await SB.getRoom(code);
      if (!room) { notFound = true; render(true); return; }
      notFound = false;
      var incoming = room.state;
      var changed = !state || JSON.stringify(incoming) !== JSON.stringify(state);
      if (changed && incoming && incoming.updated) {
        var sk = incoming.updated - Date.now();
        if (Math.abs(sk) < 15000) hostSkew = sk;
      }
      state = incoming;
      if (changed) render(true);
      var inRoom = state.players && state.players.some(function (p) { return p.id === myId; });
      if (!inRoom && Date.now() - joinSentAt > 3000) sendJoin();
    } catch (e) {
      /* transient */
    } finally { busy = false; }
  }

  async function sendJoin() {
    joinSentAt = Date.now();
    try { await SB.sendMove(code, 'join', { pid: myId, name: myName || 'لاعب' }); } catch (e) {}
  }

  async function joinRoom() {
    var ci = document.getElementById('codeIn');
    var ni = document.getElementById('nameIn');
    var c = ((ci && ci.value) || '').trim().toUpperCase();
    var n = ((ni && ni.value) || '').trim();
    if (c.length < 4) { toast('اكتب الكود'); return; }
    if (!n) { toast('اكتب اسمك'); return; }
    myName = n; LS.setItem('smt_name', n);
    try {
      var room = await SB.getRoom(c);
      if (!room) { toast('مفيش غرفة بالكود ده'); return; }
      code = c; role = 'player'; state = room.state; notFound = false;
      LS.setItem('smt_room', c);
      history.replaceState(null, '', '?c=' + c);
      await sendJoin();
      startLoops(); render(true);
    } catch (e) { toast('مش قادر أدخل'); }
  }

  /* ---------- clock ---------- */
  function tick() {
    if (!state) return;
    var now = hostNow();

    if (state.phase === 'turn' && state.turn) {
      var t = state.turn;
      var pre = Math.ceil((t.startedAt - now) / 1000);
      var preEl = document.getElementById('pre');
      var playEl = document.getElementById('play');
      if (preEl && playEl) {
        if (pre > 0) { preEl.classList.remove('hidden'); playEl.classList.add('hidden'); preEl.textContent = pre; }
        else { preEl.classList.add('hidden'); playEl.classList.remove('hidden'); }
      }
      var timerEl = document.getElementById('timer');
      if (timerEl) {
        var rem = Math.max(0, Math.ceil((t.endsAt - now) / 1000));
        timerEl.textContent = rem;
        timerEl.classList.toggle('low', rem <= 10);
        if (rem <= 0 && role === 'host') { endTurn(); push(); }
      }
    }

    if (state.phase === 'finale' && state.finaleAt && !finaleShown) {
      if (now >= state.finaleAt) { finaleShown = true; render(true); }
    }
  }

  /* ---------- views ---------- */
  function header(sub, right) {
    return '<div class="between" style="margin-bottom:2px">' +
      '<div class="brand">' +
        '<div class="logo" style="width:44px;height:44px;border-radius:13px;font-size:14px">SMT</div>' +
        '<div><h1 style="font-size:18px">' + (sub || 'مين أنا؟') + '</h1>' +
        (right ? '<div class="tiny muted">' + right + '</div>' : '') + '</div>' +
      '</div>' +
      '<a class="btn sm ghost" href="../../index.html" style="text-decoration:none">الألعاب</a>' +
      '</div>';
  }

  function playerRows(editable) {
    if (!state.players.length) return '<div class="muted small center" style="padding:10px">لسه مفيش حد دخل</div>';
    return state.players.map(function (p) {
      var tgl = editable
        ? '<button class="btn sm ghost" data-act="team" data-pid="' + p.id + '" data-team="' + (p.team === 'A' ? 'B' : 'A') + '" style="min-height:34px;padding:2px 10px;font-size:12px">' + (p.team === 'A' ? '١' : '٢') + '</button>'
        : '<span class="tiny ' + (p.team === 'A' ? 'teamA' : 'teamB') + '">' + (p.team === 'A' ? 'فريق ١' : 'فريق ٢') + '</span>';
      return '<div class="prow ' + (p.id === myId ? 'me' : '') + '">' +
        '<span class="nm">' + esc(p.name) + '</span>' + tgl +
        '<span class="sc">' + p.score + '</span></div>';
    }).join('');
  }

  function scoreboard() {
    var ps = state.players.slice().sort(function (a, b) { return b.score - a.score; });
    var tA = 0, tB = 0;
    state.players.forEach(function (p) { if (p.team === 'A') tA += p.score; else tB += p.score; });
    return '<div class="row" style="gap:8px">' +
        '<div class="card tight" style="flex:1;text-align:center"><div class="tiny muted">فريق ١</div><div style="font-size:28px;font-weight:900;color:#8ab4ff">' + tA + '</div></div>' +
        '<div class="card tight" style="flex:1;text-align:center"><div class="tiny muted">فريق ٢</div><div style="font-size:28px;font-weight:900;color:#ff9ecb">' + tB + '</div></div>' +
      '</div>' +
      '<div class="col" style="gap:6px">' + ps.map(function (p, i) {
        return '<div class="prow ' + (p.id === myId ? 'me' : '') + '"><span class="muted small" style="width:16px">' + (i + 1) + '</span>' +
          '<span class="nm">' + esc(p.name) + '</span><span class="sc">' + p.score + '</span></div>';
      }).join('') + '</div>';
  }

  function vEntry() {
    var pre = qs.get('c') || '';
    return header('مين أنا؟', 'لعبة الهوية') +
      '<div class="card col fadein">' +
        '<div class="row" style="gap:10px"><span class="badge gold">متاحة</span><h2>مين أنا؟</h2></div>' +
        '<p class="muted small" style="margin:0;line-height:1.7">كل واحد بيمسك فونه على جبهته، وفريقه شايف الكارت. اسأل أسئلة بأيوه أو لأ لحد ما تعرف إنت مين.</p>' +
        '<button class="btn primary" data-act="create">افتح غرفة جديدة</button>' +
      '</div>' +
      '<div class="card col fadein">' +
        '<h3>معاك كود؟</h3>' +
        '<input type="text" id="codeIn" class="code-input" style="direction:ltr" inputmode="latin" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="5" placeholder="ABCDE" value="' + esc(pre) + '">' +
        '<input type="text" id="nameIn" placeholder="اسمك" value="' + esc(myName) + '">' +
        '<button class="btn violet" data-act="join">دخول الغرفة</button>' +
      '</div>' +
      '<p class="small muted center">لازم نت. مش لازم نفس الواي فاي.</p>';
  }

  function vLobbyHost() {
    return header('غرفة ' + code, 'الجولة ' + state.round + ' من ٣') +
      '<div class="card codebox col fadein">' +
        '<div class="tiny muted">الكود</div>' +
        '<div class="code">' + code + '</div>' +
        '<div class="row center" style="gap:8px">' +
          '<button class="btn sm ghost" data-act="copy">انسخ اللينك</button>' +
        '</div>' +
        '<img alt="" style="width:150px;height:150px;margin:6px auto 0;border-radius:12px;background:#fff;padding:6px" ' +
          'src="https://api.qrserver.com/v1/create-qr-code/?size=200x200&margin=0&data=' + encodeURIComponent(joinUrl()) + '" ' +
          'onerror="this.style.display=\'none\'">' +
      '</div>' +
      '<div class="card col fadein">' +
        '<div class="between"><h3>اللاعبين (' + state.players.length + ')</h3><span class="tiny muted">دوس على ١/٢ لتغيير الفريق</span></div>' +
        playerRows(true) +
      '</div>' +
      '<div class="card col fadein">' +
        '<h3>مدة الدور</h3>' +
        '<div class="row" style="gap:8px">' +
          [60, 75, 90].map(function (d) {
            return '<button class="btn sm ' + (state.settings.dur === d ? 'primary' : 'ghost') + '" data-act="dur" data-d="' + d + '" style="flex:1">' + d + ' ثانية</button>';
          }).join('') +
        '</div>' +
      '</div>' +
      '<button class="btn primary xl" data-act="startgame" ' + (state.players.length ? '' : 'disabled') + '>ابدأ اللعبة</button>';
  }

  function vLobbyPlayer() {
    var me = playerById(myId);
    return header('مين أنا؟', 'غرفة ' + code) +
      '<div class="card col center fadein">' +
        '<div class="muted small">إنت داخل باسم</div>' +
        '<div style="font-size:26px;font-weight:900">' + esc(me ? me.name : myName) + '</div>' +
        (me ? '<span class="badge ' + (me.team === 'A' ? 'gold' : 'muted') + '">' + (me.team === 'A' ? 'فريق ١' : 'فريق ٢') + '</span>' : '') +
      '</div>' +
      '<div class="card col fadein">' +
        '<h3>في الغرفة (' + state.players.length + ')</h3>' + playerRows(false) +
      '</div>' +
      '<div class="center pulse muted small" style="padding:16px">مستنيين القائد يبدأ…</div>';
  }

  function vRoundIntro() {
    var R = WHOAMI.rounds[state.round - 1];
    return header('الجولة ' + state.round + ' من ٣', 'غرفة ' + code) +
      '<div class="card col center fadein" style="gap:14px;padding:24px">' +
        '<div class="badge gold">الجولة ' + state.round + '</div>' +
        '<h2 style="font-size:26px">' + esc(R.title) + '</h2>' +
        '<p class="muted" style="margin:0;line-height:1.8">' + esc(R.sub) + '</p>' +
      '</div>' +
      (role === 'host'
        ? '<button class="btn primary xl" data-act="beginround">يلا نبدأ</button>' +
          '<div class="card col flat"><div class="tiny muted">ترتيب الأدوار</div>' +
            state.players.map(function (p) { return '<div class="prow"><span class="nm">' + esc(p.name) + '</span><span class="tiny muted">' + (p.team === 'A' ? 'فريق ١' : 'فريق ٢') + '</span></div>'; }).join('') +
          '</div>'
        : '<div class="center pulse muted small" style="padding:16px">مستنيين القائد يبدأ الجولة…</div>');
  }

  function vTurn() {
    var t = state.turn;
    var pl = playerById(t.pid);
    var R = WHOAMI.rounds[state.round - 1];
    var mine = t.pid === myId;
    var showCard = role === 'host' || mine;

    if (!showCard) {
      return header('دور ' + (pl ? pl.name : ''), 'الجولة ' + state.round + ' من ٣') +
        '<div class="card col center fadein" style="padding:28px;gap:12px">' +
          '<div class="muted small">دلوقتي بيسأل</div>' +
          '<div style="font-size:30px;font-weight:900">' + esc(pl ? pl.name : '') + '</div>' +
          '<div class="hint">اقعد جاهز لدورك، وخلي فونك معاك</div>' +
        '</div>' +
        '<div class="card col fadein"><h3>النقط</h3>' + scoreboard() + '</div>';
    }

    return header('دور ' + (pl ? pl.name : ''), 'الجولة ' + state.round + ' من ٣') +
      '<div class="card col" style="flex:1;justify-content:center;gap:16px;padding:22px;position:relative">' +
        '<div class="between"><span class="tiny muted">' + esc(R.label) + '</span>' +
          '<span class="tiny muted">' + (t.got || 0) + ' صح · ' + (t.miss || 0) + ' تخطي</span></div>' +
        '<div id="pre" class="count hidden">3</div>' +
        '<div id="play" class="col" style="gap:14px">' +
          '<div class="word">' + esc(t.card.w) + '</div>' +
          (t.card.h ? '<div class="hint">' + esc(t.card.h) + '</div>' : '') +
          '<div class="timer center" id="timer">--</div>' +
        '</div>' +
      '</div>' +
      (mine ? '<div class="tiny muted center">لف الموبايل ناحية فريقك — هما اللي هيجاوبوا</div>' : '') +
      '<div class="answer-btns" id="play-btns">' +
        '<button class="btn ok xl" data-act="ok">صح ✓</button>' +
        '<button class="btn no xl" data-act="no">تخطي ↷</button>' +
      '</div>';
  }

  function vTurnResult() {
    var r = state.lastResult || { name: '', got: 0, miss: 0 };
    return header('خلص الدور', 'غرفة ' + code) +
      '<div class="card col center fadein" style="padding:24px;gap:10px">' +
        '<div class="muted small">' + esc(r.name) + ' كسب</div>' +
        '<div style="font-size:64px;font-weight:900;color:var(--gold);line-height:1">' + r.got + '</div>' +
        '<div class="muted small">وتخطى ' + r.miss + '</div>' +
      '</div>' +
      (role === 'host'
        ? '<button class="btn primary xl" data-act="nextturn">اللاعب اللي بعده</button>'
        : '<div class="center pulse muted small" style="padding:14px">مستنيين القائد…</div>') +
      '<div class="card col fadein"><h3>النقط</h3>' + scoreboard() + '</div>';
  }

  function vRoundSummary() {
    var last = state.round >= 3;
    return header('خلاص الجولة ' + state.round, 'غرفة ' + code) +
      '<div class="card col fadein"><h3>النتيجة لحد دلوقتي</h3>' + scoreboard() + '</div>' +
      (role === 'host'
        ? (last
          ? '<button class="btn primary xl" data-act="finale">الختام</button>'
          : '<button class="btn primary xl" data-act="nextround">الجولة اللي بعدها</button>')
        : '<div class="center pulse muted small" style="padding:14px">مستنيين القائد…</div>');
  }

  function vFinale() {
    var F = WHOAMI.finale;
    var now = hostNow();
    var remaining = state.finaleAt ? state.finaleAt - now : 0;
    if (remaining > 0 && !finaleShown) {
      return header('الختام', '') +
        '<div class="finale fadein">' +
          '<div class="muted">كل الفونات هتقلب مع بعض…</div>' +
          '<div class="count" id="cd">' + Math.ceil(remaining / 1000) + '</div>' +
        '</div>';
    }
    return '<div class="finale fadein">' +
        '<div class="tiny muted" style="letter-spacing:2px">SMT</div>' +
        '<div class="closing">' + esc(F.closing) + '</div>' +
        '<div class="card" style="border-color:rgba(246,196,83,.35);background:rgba(246,196,83,.07)">' +
          '<div class="verse">«' + esc(F.verse) + '»</div>' +
          '<div class="tiny muted" style="margin-top:10px">' + esc(F.ref) + '</div>' +
        '</div>' +
        '<div class="muted" style="font-size:17px;line-height:1.7">' + esc(F.closing2) + '</div>' +
        (role === 'host' ? '<button class="btn ghost" data-act="restart" style="max-width:260px">لعبة جديدة</button>' : '') +
      '</div>';
  }

  function vNotFound() {
    return header('مين أنا؟', '') +
      '<div class="card col center" style="padding:26px;gap:10px">' +
        '<h2>الغرفة مش موجودة</h2>' +
        '<p class="muted small">اتأكد من الكود، أو اسأل القائد يفتح غرفة جديدة.</p>' +
        '<a class="btn primary" href="' + GAME_URL + '" style="text-decoration:none;display:grid;place-items:center">رجوع</a>' +
      '</div>';
  }

  /* ---------- render ---------- */
  function render(force) {
    if (!state) {
      if (force || renderSig !== 'entry') { renderSig = 'entry'; app.innerHTML = vEntry(); }
      return;
    }
    if (notFound) { app.innerHTML = vNotFound(); renderSig = 'nf'; return; }
    var sig = role + '|' + state.phase + '|' + JSON.stringify(state);
    if (!force && sig === renderSig) return;
    if (state.phase !== 'finale') finaleShown = false;
    renderSig = sig;

    var html = '';
    if (state.phase === 'lobby') html = role === 'host' ? vLobbyHost() : vLobbyPlayer();
    else if (state.phase === 'round_intro') html = vRoundIntro();
    else if (state.phase === 'turn') html = vTurn();
    else if (state.phase === 'turn_result') html = vTurnResult();
    else if (state.phase === 'round_summary') html = vRoundSummary();
    else if (state.phase === 'finale') html = vFinale();
    else html = vLobbyPlayer();
    app.innerHTML = html;
  }

  /* ---------- actions ---------- */
  app.addEventListener('click', async function (e) {
    var el = e.target.closest('[data-act]');
    if (!el) return;
    var act = el.getAttribute('data-act');

    if (act === 'create') return createRoom();
    if (act === 'join') return joinRoom();
    if (act === 'copy') {
      var txt = joinUrl();
      try {
        await navigator.clipboard.writeText(txt);
        toast('اتنسخ اللينك');
      } catch (err) {
        var ta = document.createElement('textarea');
        ta.value = txt; document.body.appendChild(ta); ta.select();
        try { document.execCommand('copy'); toast('اتنسخ اللينك'); } catch (e2) { toast(txt); }
        document.body.removeChild(ta);
      }
      return;
    }
    if (role !== 'host') {
      if (act === 'ok') { bump('✓'); await SB.sendMove(code, 'answer', { pid: myId, ok: true }); return; }
      if (act === 'no') { bump('↷'); await SB.sendMove(code, 'answer', { pid: myId, ok: false }); return; }
      return;
    }
    if (act === 'team') {
      var pid = el.getAttribute('data-pid'), team = el.getAttribute('data-team');
      var p = playerById(pid);
      if (p) { p.team = team; await push(); }
      return;
    }
    if (act === 'dur') { state.settings.dur = parseInt(el.getAttribute('data-d'), 10); return push(); }
    if (act === 'startgame') { state.phase = 'round_intro'; state.round = 1; state.deck = { round: 1, order: [], pos: 0 }; return push(); }
    if (act === 'beginround') { beginRound(); return push(); }
    if (act === 'ok') { applyAnswer(true); return push(); }
    if (act === 'no') { applyAnswer(false); return push(); }
    if (act === 'nextturn') { nextTurn(); return push(); }
    if (act === 'nextround') { startRound(state.round + 1); return push(); }
    if (act === 'finale') { goFinale(); return push(); }
    if (act === 'restart') { restart(); return push(); }
  });

  /* ---------- boot ---------- */
  (function boot() {
    var c = (qs.get('c') || '').trim().toUpperCase();
    var wantHost = qs.get('h') === '1';

    if (c && wantHost) { resumeHost(c); return; }
    if (c) {
      var savedRoom = LS.getItem('smt_room');
      if (savedRoom === c && myName) {
        code = c; role = 'player';
        startLoops();
        SB.getRoom(c).then(function (room) {
          if (!room) { notFound = true; render(true); return; }
          state = room.state;
          sendJoin(); render(true);
        }).catch(function () {});
        return;
      }
      render(true);
      return;
    }
    render(true);
  })();
})();

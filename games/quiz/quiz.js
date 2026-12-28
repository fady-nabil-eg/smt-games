/* SMT — «فريق ضد فريق» team quiz */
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

  var role = null;
  var code = null;
  var state = null;
  var lastMoveId = 0;
  var pollTimer = null;
  var tickTimer = null;
  var busy = false;
  var hostSkew = 0;
  var joinSentAt = 0;
  var renderSig = '';
  var notFound = false;

  var CATS = window.QUIZ.cats;
  var PTS = window.QUIZ.points;
  var SECS = window.QUIZ.seconds;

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
  function myTeam() { var p = playerById(myId); return p ? p.team : null; }
  function teamLabel(t) { return t === 'A' ? 'فريق ١' : 'فريق ٢'; }
  function teamColor(t) { return t === 'A' ? '#8ab4ff' : '#ff9ecb'; }
  function joinUrl() { return GAME_URL + '?c=' + code; }
  function toast(msg) {
    flashEl.textContent = msg;
    flashEl.style.fontSize = '20px';
    flashEl.style.fontWeight = '900';
    flashEl.classList.add('on');
    setTimeout(function () { flashEl.classList.remove('on'); }, 1400);
  }

  function newState() {
    return {
      v: 1, phase: 'lobby', players: [], scores: { A: 0, B: 0 },
      q: null, used: {}, count: 0, updated: Date.now()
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
    startLoops(); render(true);
  }

  async function resumeHost(c) {
    try {
      var room = await SB.getRoom(c);
      if (!room) { toast('الغرفة مش موجودة'); render(true); return; }
      code = c; role = 'host'; state = room.state; lastMoveId = 0; hostSkew = 0;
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
      if (state.phase === 'question' && state.q && Date.now() > state.q.endsAt) {
        state.phase = 'reveal'; dirty = true;
      }
      if (dirty) await push();
    } catch (e) { /* transient */ }
    finally { busy = false; }
  }

  function applyMove(m) {
    var p = m.payload || {};
    if (m.kind === 'join') {
      if (!p.pid) return false;
      var pl = playerById(p.pid);
      if (!pl) {
        var n = state.players.length;
        state.players.push({ id: p.pid, name: (p.name || 'لاعب').slice(0, 20), team: (n % 2 === 0 ? 'A' : 'B') });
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
      var pl3 = playerById(p.pid);
      if (!pl3 || state.phase !== 'question' || !state.q) return false;
      var q = state.q;
      if (hostNow() < q.startedAt) return false;
      var t = pl3.team;
      if (q.winner || q.answers[t]) return false;
      if (Number(p.choice) === q.correct) {
        state.scores[t] = (state.scores[t] || 0) + PTS;
        q.winner = t;
        q.answers[t] = { ok: true, choice: Number(p.choice), name: pl3.name };
        state.phase = 'reveal';
      } else {
        q.answers[t] = { ok: false, choice: Number(p.choice), name: pl3.name };
        if (q.answers.A && q.answers.B) state.phase = 'reveal';
      }
      return true;
    }
    return false;
  }

  async function push() {
    state.updated = Date.now();
    hostSkew = 0;
    render(true);
    try { await SB.putState(code, state); } catch (e) {}
  }

  /* ---------- game ---------- */
  function remaining(ci) {
    var total = CATS[ci].qs.length, used = 0;
    for (var k in state.used) {
      if (state.used[k] && k.indexOf(ci + ':') === 0) used++;
    }
    return total - used;
  }

  function askQuestion(ci) {
    var cat = CATS[ci];
    var pool = [];
    for (var i = 0; i < cat.qs.length; i++) {
      if (!state.used[ci + ':' + i]) pool.push(i);
    }
    if (!pool.length) { toast('خلصت أسئلة الفئة دي'); return false; }
    var qi = pool[Math.floor(Math.random() * pool.length)];
    state.used[ci + ':' + qi] = true;
    var src = cat.qs[qi];
    var opts = src.o.slice();
    var correctText = opts[0];
    shuffle(opts);
    var correct = opts.indexOf(correctText);
    var now = Date.now();
    state.q = {
      ci: ci, qi: qi, catName: cat.name,
      text: src.q, options: opts, correct: correct,
      startedAt: now + 2500, endsAt: now + 2500 + SECS * 1000,
      answers: { A: null, B: null }, winner: null
    };
    state.count = (state.count || 0) + 1;
    state.phase = 'question';
    return true;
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
    } catch (e) {}
    finally { busy = false; }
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
    if (state.phase === 'question' && state.q) {
      var pre = Math.ceil((state.q.startedAt - now) / 1000);
      var preEl = document.getElementById('pre');
      var playEl = document.getElementById('play');
      if (preEl && playEl) {
        if (pre > 0) { preEl.classList.remove('hidden'); playEl.classList.add('hidden'); preEl.textContent = pre; }
        else { preEl.classList.add('hidden'); playEl.classList.remove('hidden'); }
      }
      var tEl = document.getElementById('timer');
      if (tEl) {
        var rem = Math.max(0, Math.ceil((state.q.endsAt - now) / 1000));
        tEl.textContent = rem;
        tEl.classList.toggle('low', rem <= 5);
        if (rem <= 0 && role === 'host') { state.phase = 'reveal'; push(); }
      }
    }
  }

  /* ---------- views ---------- */
  function header(sub, right) {
    return '<div class="between" style="margin-bottom:2px">' +
      '<div class="brand">' +
        '<div class="logo" style="width:44px;height:44px;border-radius:13px;font-size:14px">SMT</div>' +
        '<div><h1 style="font-size:18px">' + esc(sub || 'فريق ضد فريق') + '</h1>' +
        (right ? '<div class="tiny muted">' + esc(right) + '</div>' : '') + '</div>' +
      '</div>' +
      '<a class="btn sm ghost" href="../../index.html" style="text-decoration:none">الألعاب</a>' +
      '</div>';
  }

  function scoreStrip() {
    var a = state.scores.A || 0, b = state.scores.B || 0;
    return '<div class="row" style="gap:8px">' +
      '<div class="card tight" style="flex:1;text-align:center;border-color:rgba(138,180,255,.35)">' +
        '<div class="tiny muted">فريق ١</div>' +
        '<div style="font-size:30px;font-weight:900;color:#8ab4ff;line-height:1.1">' + a + '</div></div>' +
      '<div class="card tight" style="flex:1;text-align:center;border-color:rgba(255,158,203,.35)">' +
        '<div class="tiny muted">فريق ٢</div>' +
        '<div style="font-size:30px;font-weight:900;color:#ff9ecb;line-height:1.1">' + b + '</div></div>' +
      '</div>';
  }

  function playerRows(editable) {
    if (!state.players.length) return '<div class="muted small center" style="padding:10px">لسه مفيش حد دخل</div>';
    return state.players.map(function (p) {
      var tgl = editable
        ? '<button class="btn sm ghost" data-act="team" data-pid="' + p.id + '" data-team="' + (p.team === 'A' ? 'B' : 'A') + '" style="min-height:34px;padding:2px 10px;font-size:12px">' + (p.team === 'A' ? '١' : '٢') + '</button>'
        : '<span class="tiny" style="color:' + teamColor(p.team) + '">' + teamLabel(p.team) + '</span>';
      return '<div class="prow ' + (p.id === myId ? 'me' : '') + '"><span class="nm">' + esc(p.name) + '</span>' + tgl + '</div>';
    }).join('');
  }

  function vEntry() {
    var pre = qs.get('c') || '';
    return header('فريق ضد فريق', 'لعبة الأسئلة') +
      '<div class="card col fadein">' +
        '<div class="row" style="gap:10px"><span class="badge gold">متاحة</span><h2>فريق ضد فريق</h2></div>' +
        '<p class="muted small" style="margin:0;line-height:1.7">سؤال بيظهر للفريقين في نفس اللحظة، وأول فريق يجاوب صح بياخد النقطة. ٦ فئات و' + PTS + ' نقطة للسؤال.</p>' +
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
    return header('غرفة ' + code, 'اللاعبين ' + state.players.length) +
      '<div class="card codebox col fadein">' +
        '<div class="tiny muted">الكود</div>' +
        '<div class="code">' + code + '</div>' +
        '<div class="row center"><button class="btn sm ghost" data-act="copy">انسخ اللينك</button></div>' +
        '<img alt="" style="width:150px;height:150px;margin:6px auto 0;border-radius:12px;background:#fff;padding:6px" ' +
          'src="https://api.qrserver.com/v1/create-qr-code/?size=200x200&margin=0&data=' + encodeURIComponent(joinUrl()) + '" ' +
          'onerror="this.style.display=\'none\'">' +
      '</div>' +
      '<div class="card col fadein">' +
        '<div class="between"><h3>الفرق</h3><span class="tiny muted">دوس على ١/٢ لتغيير الفريق</span></div>' +
        playerRows(true) +
      '</div>' +
      '<button class="btn primary xl" data-act="startgame" ' + (state.players.length ? '' : 'disabled') + '>ابدأ اللعبة</button>';
  }

  function vLobbyPlayer() {
    var me = playerById(myId);
    return header('فريق ضد فريق', 'غرفة ' + code) +
      '<div class="card col center fadein">' +
        '<div class="muted small">إنت داخل باسم</div>' +
        '<div style="font-size:26px;font-weight:900">' + esc(me ? me.name : myName) + '</div>' +
        (me ? '<span class="badge ' + (me.team === 'A' ? 'gold' : 'muted') + '">' + teamLabel(me.team) + '</span>' : '') +
      '</div>' +
      '<div class="card col fadein"><h3>في الغرفة (' + state.players.length + ')</h3>' + playerRows(false) + '</div>' +
      '<div class="center pulse muted small" style="padding:16px">مستنيين القائد يبدأ…</div>';
  }

  function vPick() {
    var grid = CATS.map(function (c, i) {
      var left = remaining(i);
      var inner = '<div style="font-size:26px">' + c.icon + '</div>' +
        '<div style="font-weight:800;font-size:14px;margin-top:4px">' + esc(c.name) + '</div>' +
        '<div class="tiny muted">' + left + ' سؤال</div>';
      if (role === 'host') {
        return '<button class="card col center" data-act="pick" data-ci="' + i + '" style="padding:12px;gap:2px;border:none;font-family:inherit;color:inherit;' + (left ? '' : 'opacity:.4') + '">' + inner + '</button>';
      }
      return '<div class="card col center" style="padding:12px;gap:2px;' + (left ? '' : 'opacity:.4') + '">' + inner + '</div>';
    }).join('');

    return header('اختيار الفئة', 'غرفة ' + code) +
      scoreStrip() +
      '<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">' + grid + '</div>' +
      (role === 'host'
        ? '<button class="btn ghost" data-act="finish" style="margin-top:4px">خلصنا اللعب</button>'
        : '<div class="center pulse muted small" style="padding:8px">القائد بيختار الفئة…</div>');
  }

  function vQuestion() {
    var q = state.q;
    var mine = myTeam();
    var myAnswer = mine ? q.answers[mine] : null;
    var letters = ['أ', 'ب', 'ج', 'د'];

    if (role === 'host') {
      return header('سؤال ' + (state.count || 1), q.catName) +
        scoreStrip() +
        '<div class="card col" style="gap:12px;padding:18px">' +
          '<div id="pre" class="count hidden">3</div>' +
          '<div id="play" class="col" style="gap:12px">' +
            '<div style="font-size:21px;font-weight:800;line-height:1.5">' + esc(q.text) + '</div>' +
            '<div class="col" style="gap:8px">' +
              q.options.map(function (o, i) {
                return '<div class="prow"><span class="tiny muted" style="width:18px">' + letters[i] + '</span><span class="nm">' + esc(o) + '</span></div>';
              }).join('') +
            '</div>' +
            '<div class="timer center" id="timer">--</div>' +
          '</div>' +
        '</div>' +
        '<div class="row" style="gap:8px">' +
          '<div class="card tight" style="flex:1;text-align:center"><div class="tiny" style="color:#8ab4ff">فريق ١</div><div class="small muted">' + (q.answers.A ? (q.answers.A.ok ? 'جاوب صح ✓' : 'جاوب غلط ✗') : 'لسه') + '</div></div>' +
          '<div class="card tight" style="flex:1;text-align:center"><div class="tiny" style="color:#ff9ecb">فريق ٢</div><div class="small muted">' + (q.answers.B ? (q.answers.B.ok ? 'جاوب صح ✓' : 'جاوب غلط ✗') : 'لسه') + '</div></div>' +
        '</div>' +
        '<button class="btn ghost" data-act="revealnow">اقفل السؤال</button>';
    }

    var answered = !!myAnswer;
    return header(q.catName, 'غرفة ' + code) +
      '<div class="card col" style="gap:12px;padding:16px">' +
        '<div class="between"><span class="tiny muted">' + (mine ? teamLabel(mine) : '') + '</span>' +
          '<span class="tiny muted">' + (state.scores[mine] || 0) + ' نقطة</span></div>' +
        '<div id="pre" class="count hidden">3</div>' +
        '<div id="play" class="col" style="gap:12px">' +
          '<div style="font-size:19px;font-weight:800;line-height:1.5">' + esc(q.text) + '</div>' +
          '<div class="timer center" id="timer">--</div>' +
        '</div>' +
      '</div>' +
      (answered
        ? '<div class="card col center fadein" style="padding:18px">' +
            '<div style="font-size:20px;font-weight:800">' + (myAnswer.ok ? 'إجابة صح ✓' : 'إجابة غلط') + '</div>' +
            '<div class="small muted">' + (myAnswer.ok ? 'خدتوا النقطة' : 'استنوا الفريق التاني') + '</div>' +
          '</div>'
        : '<div class="col" style="gap:10px">' +
            q.options.map(function (o, i) {
              return '<button class="btn" data-act="answer" data-choice="' + i + '" style="min-height:64px;text-align:right;font-size:17px;padding:12px 16px">' +
                '<span class="tiny muted" style="margin-left:8px">' + letters[i] + '</span> ' + esc(o) + '</button>';
            }).join('') +
          '</div>');
  }

  function vReveal() {
    var q = state.q;
    var letters = ['أ', 'ب', 'ج', 'د'];
    var win = q.winner;
    return header('الإجابة', q ? q.catName : '') +
      scoreStrip() +
      '<div class="card col fadein" style="gap:10px;padding:18px">' +
        '<div style="font-size:19px;font-weight:800;line-height:1.5">' + esc(q.text) + '</div>' +
        '<div class="divider"></div>' +
        '<div class="small muted">الإجابة الصح</div>' +
        '<div style="font-size:20px;font-weight:900;color:var(--green)">' + esc(q.options[q.correct]) + '</div>' +
      '</div>' +
      (win
        ? '<div class="card col center fadein" style="padding:16px;border-color:' + teamColor(win) + '55"><div style="font-size:22px;font-weight:900;color:' + teamColor(win) + '">' + teamLabel(win) + ' خد ' + PTS + ' نقطة</div></div>'
        : '<div class="card col center fadein" style="padding:16px"><div style="font-size:18px;font-weight:800">محدش خد النقطة</div></div>') +
      (role === 'host'
        ? '<button class="btn primary xl" data-act="nextq">السؤال اللي بعده</button>'
        : '<div class="center pulse muted small" style="padding:12px">مستنيين القائد…</div>');
  }

  function vEnded() {
    var a = state.scores.A || 0, b = state.scores.B || 0;
    var msg = a === b ? 'تعادل!' : (a > b ? 'فريق ١ كسب 🏆' : 'فريق ٢ كسب 🏆');
    return header('خلصت اللعبة', 'غرفة ' + code) +
      '<div class="finale fadein">' +
        '<div class="closing">' + msg + '</div>' +
        '<div class="row" style="gap:10px;width:100%">' +
          '<div class="card tight" style="flex:1;text-align:center"><div class="tiny muted">فريق ١</div><div style="font-size:40px;font-weight:900;color:#8ab4ff">' + a + '</div></div>' +
          '<div class="card tight" style="flex:1;text-align:center"><div class="tiny muted">فريق ٢</div><div style="font-size:40px;font-weight:900;color:#ff9ecb">' + b + '</div></div>' +
        '</div>' +
        (role === 'host' ? '<button class="btn ghost" data-act="restart" style="max-width:260px">لعبة جديدة</button>' : '') +
      '</div>';
  }

  function vNotFound() {
    return header('فريق ضد فريق', '') +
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
    renderSig = sig;

    var html = '';
    if (state.phase === 'lobby') html = role === 'host' ? vLobbyHost() : vLobbyPlayer();
    else if (state.phase === 'pick') html = vPick();
    else if (state.phase === 'question') html = vQuestion();
    else if (state.phase === 'reveal') html = vReveal();
    else if (state.phase === 'ended') html = vEnded();
    else html = role === 'host' ? vLobbyHost() : vLobbyPlayer();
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
      try { await navigator.clipboard.writeText(txt); toast('اتنسخ اللينك'); }
      catch (err) { toast(txt); }
      return;
    }
    if (role !== 'host') {
      if (act === 'answer') {
        var ch = el.getAttribute('data-choice');
        el.setAttribute('disabled', 'disabled');
        await SB.sendMove(code, 'answer', { pid: myId, choice: Number(ch) });
        return;
      }
      return;
    }
    if (act === 'team') {
      var pid = el.getAttribute('data-pid'), team = el.getAttribute('data-team');
      var p = playerById(pid);
      if (p) { p.team = team; await push(); }
      return;
    }
    if (act === 'startgame') { state.phase = 'pick'; return push(); }
    if (act === 'pick') {
      var ci = parseInt(el.getAttribute('data-ci'), 10);
      if (askQuestion(ci)) return push();
      return;
    }
    if (act === 'revealnow') { state.phase = 'reveal'; return push(); }
    if (act === 'nextq') { state.phase = 'pick'; state.q = null; return push(); }
    if (act === 'finish') { state.phase = 'ended'; return push(); }
    if (act === 'restart') {
      state.phase = 'lobby'; state.scores = { A: 0, B: 0 }; state.used = {}; state.count = 0; state.q = null;
      return push();
    }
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
          state = room.state; sendJoin(); render(true);
        }).catch(function () {});
        return;
      }
      render(true);
      return;
    }
    render(true);
  })();
})();

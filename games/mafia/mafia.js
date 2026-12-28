/* SMT — مافيا (moderator-led, everyone on their own phone) */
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

  var role = null;          // 'host' | 'player'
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
  var showRole = false;

  var MAXP = 15, MINP = 6;
  var DUR = { reveal: 15, discuss: 120, vote: 30, result: 7, night: 30 };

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
  function me() { return playerById(myId); }
  function alive() { return (state.players || []).filter(function (p) { return p.alive; }); }
  function aliveMafia() { return alive().filter(function (p) { return p.role === 'mafia'; }); }
  function joinUrl() { return GAME_URL + '?c=' + code; }
  function toast(msg) {
    flashEl.textContent = msg;
    flashEl.style.fontSize = '20px';
    flashEl.style.fontWeight = '900';
    flashEl.classList.add('on');
    setTimeout(function () { flashEl.classList.remove('on'); }, 1500);
  }
  function roleName(r) {
    return r === 'mafia' ? 'مافيا' : (r === 'doctor' ? 'الدكتور' : 'من الشعب');
  }
  function phaseName(p) {
    return ({
      lobby: 'الغرفة', reveal_roles: 'توزيع الأدوار', discussion: 'المناقشة',
      vote: 'التصويت', vote_result: 'نتيجة التصويت', mafia: 'ليلة المافيا',
      doctor: 'الدكتور', night_result: 'نتيجة الليلة', ended: 'خلصت اللعبة'
    })[p] || '';
  }
  function phaseDur(p) {
    return ({ reveal_roles: DUR.reveal, discussion: DUR.discuss, vote: DUR.vote, vote_result: DUR.result, mafia: DUR.night, doctor: DUR.night, night_result: DUR.result })[p] || 0;
  }
  function fmtDur(s) {
    if (s >= 60) { var m = Math.round(s / 60); return m === 1 ? 'دقيقة' : (m === 2 ? 'دقيقتين' : m + ' دقايق'); }
    return s + ' ثانية';
  }

  function newState() {
    return {
      v: 1, phase: 'lobby', players: [], round: 0,
      t: null, votes: {}, mafiaKill: null, mafiaBy: null, doctorSave: null,
      lastVote: null, lastNight: null, log: [], winner: null, updated: Date.now()
    };
  }

  /* ---------- host ---------- */
  async function createRoomSafe(c, st) {
    try { await SB.createRoom(c, st); return true; } catch (e) {}
    try { var r = await SB.getRoom(c); if (r) return true; } catch (e) {}
    await new Promise(function (res) { setTimeout(res, 800); });
    try { await SB.createRoom(c, st); return true; } catch (e) {}
    try { var r2 = await SB.getRoom(c); return !!r2; } catch (e) { return false; }
  }

  async function createRoom() {
    if (!SB.ready) { toast('الإعدادات مش مظبوطة'); return; }
    var c = genCode(), st = newState();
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
    pollTimer = setInterval(role === 'host' ? hostTick : playerTick, role === 'host' ? 450 : 600);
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
      if (state.t && state.phase !== 'lobby' && state.phase !== 'ended' && Date.now() > state.t.endsAt) {
        advance(); dirty = true;
      }
      if (dirty) await push();
    } catch (e) {}
    finally { busy = false; }
  }

  function applyMove(m) {
    var p = m.payload || {};
    if (m.kind === 'join') {
      if (!p.pid) return false;
      if (state.phase !== 'lobby') return false;
      var pl = playerById(p.pid);
      if (!pl) {
        if (state.players.length >= MAXP) return false;
        state.players.push({ id: p.pid, name: (p.name || 'لاعب').slice(0, 20), role: null, alive: true });
        return true;
      }
      if (p.name && pl.name !== p.name) { pl.name = String(p.name).slice(0, 20); return true; }
      return false;
    }
    var sender = playerById(p.pid);
    if (!sender || !sender.alive) return false;

    if (m.kind === 'vote' && state.phase === 'vote') {
      if (p.target !== 'skip' && !playerById(p.target)) return false;
      if (state.votes[sender.id] === p.target) return false;
      state.votes[sender.id] = p.target;
      return true;
    }
    if (m.kind === 'mafia' && state.phase === 'mafia' && sender.role === 'mafia') {
      var tgt = playerById(p.target);
      if (!tgt || !tgt.alive) return false;
      if (state.mafiaKill === p.target) return false;
      state.mafiaKill = p.target; state.mafiaBy = sender.name;
      return true;
    }
    if (m.kind === 'save' && state.phase === 'doctor' && sender.role === 'doctor') {
      var tg2 = playerById(p.target);
      if (!tg2 || !tg2.alive) return false;
      if (state.doctorSave === p.target) return false;
      state.doctorSave = p.target;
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

  /* ---------- engine ---------- */
  function setPhase(ph, secs) {
    var now = Date.now();
    state.phase = ph;
    state.t = { startedAt: now + 900, endsAt: now + 900 + secs * 1000 };
    if (ph === 'vote') state.votes = {};
    if (ph === 'mafia') { state.mafiaKill = null; state.mafiaBy = null; }
    if (ph === 'doctor') state.doctorSave = null;
  }

  function startGame() {
    var ps = state.players;
    if (ps.length < MINP) { toast('محتاج ' + MINP + ' لاعبين على الأقل'); return; }
    var mafiaCount = ps.length >= 9 ? 3 : 2;
    var order = shuffle(ps.map(function (p) { return p.id; }));
    ps.forEach(function (p) { p.role = 'town'; p.alive = true; });
    for (var i = 0; i < mafiaCount; i++) playerById(order[i]).role = 'mafia';
    playerById(order[mafiaCount]).role = 'doctor';
    state.round = 1;
    state.votes = {}; state.mafiaKill = null; state.doctorSave = null;
    state.lastVote = null; state.lastNight = null; state.winner = null;
    state.log = [{ r: 1, txt: 'اتوزعت الأدوار: ' + mafiaCount + ' مافيا، دكتور واحد، والباقي من الشعب.' }];
    setPhase('reveal_roles', DUR.reveal);
  }

  function checkWin() {
    var am = aliveMafia().length;
    var others = alive().length - am;
    if (am === 0) { state.winner = 'town'; return true; }
    if (am >= others) { state.winner = 'mafia'; return true; }
    return false;
  }

  function endGame() {
    state.phase = 'ended';
    state.t = null;
    state.log.push({ r: state.round, txt: state.winner === 'town' ? 'الشعب كسب: كل المافيا خرجت.' : 'المافيا كسبت: بقوا أكتر من الشعب.' });
  }

  function resolveVote() {
    var tally = {}, max = 0, leaders = [], total = 0;
    for (var vid in state.votes) {
      var t = state.votes[vid];
      if (t === 'skip') continue;
      var tp = playerById(t);
      if (!tp || !tp.alive) continue;
      tally[t] = (tally[t] || 0) + 1;
      total++;
    }
    for (var k in tally) {
      if (tally[k] > max) { max = tally[k]; leaders = [k]; }
      else if (tally[k] === max) leaders.push(k);
    }
    var out = null;
    if (leaders.length === 1 && max > 0) {
      out = playerById(leaders[0]);
      out.alive = false;
    }
    state.lastVote = {
      tally: tally, total: total, outId: out ? out.id : null,
      outName: out ? out.name : null, outRole: out ? out.role : null,
      tie: leaders.length > 1
    };
    state.log.push({
      r: state.round,
      txt: out
        ? (out.name + ' خرج بالتصويت، وطلع ' + roleName(out.role) + '.')
        : (leaders.length > 1 ? 'تعادل في التصويت، ومحدش خرج.' : 'مفيش أصوات كفاية، ومحدش خرج.')
    });
    setPhase('vote_result', DUR.result);
  }

  function resolveNight() {
    var killId = state.mafiaKill, saveId = state.doctorSave;
    var killed = null, saved = false;
    if (killId) {
      var victim = playerById(killId);
      if (victim && victim.alive) {
        if (saveId === killId) { saved = true; }
        else { victim.alive = false; killed = victim; }
      }
    }
    state.lastNight = { killedId: killed ? killed.id : null, killedName: killed ? killed.name : null, saved: saved };
    state.log.push({
      r: state.round,
      txt: killed ? (killed.name + ' اتقتل في الليل.' + (killed.role === 'mafia' ? ' وكان مافيا!' : ''))
        : (saved ? 'المافيا هاجمت حد، والدكتور أنقذه.' : 'الليلة عدت من غير خسائر.')
    });
    setPhase('night_result', DUR.result);
  }

  function advance() {
    var ph = state.phase;
    if (ph === 'reveal_roles') { setPhase('discussion', DUR.discuss); return; }
    if (ph === 'discussion') { setPhase('vote', DUR.vote); return; }
    if (ph === 'vote') { resolveVote(); return; }
    if (ph === 'vote_result') {
      if (checkWin()) { endGame(); return; }
      var v = state.lastVote;
      if (v && v.outId && v.outRole !== 'mafia' && aliveMafia().length > 0) { setPhase('mafia', DUR.night); return; }
      state.round++;
      state.log.push({ r: state.round, txt: 'جولة ' + state.round + ' بدأت.' });
      setPhase('discussion', DUR.discuss);
      return;
    }
    if (ph === 'mafia') { setPhase('doctor', DUR.night); return; }
    if (ph === 'doctor') { resolveNight(); return; }
    if (ph === 'night_result') {
      if (checkWin()) { endGame(); return; }
      state.round++;
      state.log.push({ r: state.round, txt: 'جولة ' + state.round + ' بدأت.' });
      setPhase('discussion', DUR.discuss);
      return;
    }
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
      if (changed) { showRole = false; render(true); }
      var inRoom = state.players && state.players.some(function (p) { return p.id === myId; });
      if (!inRoom && state.phase === 'lobby' && Date.now() - joinSentAt > 3000) sendJoin();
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
    var el = document.getElementById('timer');
    if (el && state.t) {
      var rem = Math.max(0, Math.ceil((state.t.endsAt - now) / 1000));
      el.textContent = rem;
      el.classList.toggle('low', rem <= 10);
    }
    var pre = document.getElementById('pre');
    if (pre && state.t) {
      var p2 = Math.ceil((state.t.startedAt - now) / 1000);
      if (p2 > 0) { pre.classList.remove('hidden'); pre.textContent = p2; }
      else pre.classList.add('hidden');
    }
  }

  /* ---------- views ---------- */
  function header(sub, right) {
    return '<div class="between" style="margin-bottom:2px">' +
      '<div class="brand">' +
        '<div class="logo" style="width:44px;height:44px;border-radius:13px;font-size:14px">SMT</div>' +
        '<div><h1 style="font-size:18px">' + esc(sub || 'مافيا') + '</h1>' +
        (right ? '<div class="tiny muted">' + esc(right) + '</div>' : '') + '</div>' +
      '</div>' +
      '<a class="btn sm ghost" href="../../index.html" style="text-decoration:none">الألعاب</a>' +
      '</div>';
  }

  function phaseBar() {
    if (!state.t) return '';
    return '<div class="card col center" style="gap:4px;padding:14px">' +
      '<div class="tiny muted">' + esc(phaseName(state.phase)) + ' · ' + fmtDur(phaseDur(state.phase)) + '</div>' +
      '<div class="timer" id="timer">--</div>' +
      '<div class="count hidden" id="pre" style="position:static;font-size:34px">3</div>' +
      '</div>';
  }

  function aliveRows(showRoles) {
    if (!state.players.length) return '<div class="muted small center" style="padding:10px">لسه مفيش حد دخل</div>';
    return state.players.map(function (p) {
      var dead = !p.alive;
      var roleTxt = (showRoles || dead) && p.role ? ' · ' + roleName(p.role) : '';
      return '<div class="prow ' + (p.id === myId ? 'me' : '') + '" style="' + (dead ? 'opacity:.45' : '') + '">' +
        '<span class="nm">' + esc(p.name) + (dead ? ' ✝' : '') + roleTxt + '</span>' +
        (state.phase === 'vote' && state.votes[p.id] ? '<span class="tiny muted">صوّت</span>' : '') +
        '</div>';
    }).join('');
  }

  function logFeed(n) {
    var items = (state.log || []).slice(-(n || 3));
    if (!items.length) return '';
    return '<div class="card col flat" style="gap:4px">' +
      items.map(function (l) { return '<div class="small muted">' + esc(l.txt) + '</div>'; }).join('') +
      '</div>';
  }

  function roleCard(p) {
    if (!p || !p.role) return '';
    if (!showRole) {
      return '<button class="btn violet" data-act="peek">شوف دورك (محدش يشوف معاك)</button>';
    }
    var txt = p.role === 'mafia' ? 'إنت المافيا' : (p.role === 'doctor' ? 'إنت الدكتور' : 'إنت من الشعب');
    var sub = p.role === 'mafia'
      ? 'شكّك الشعب في بعضه، واختار ضحية كل ليلة. متقولش لحد.'
      : (p.role === 'doctor' ? 'كل ليلة تختار حد تحميه من هجوم المافيا.'
        : 'هدفك تعرف مين المافيا وتطلّعه بالتصويت.');
    var mates = '';
    if (p.role === 'mafia') {
      var others = alive().filter(function (x) { return x.role === 'mafia' && x.id !== p.id; });
      if (others.length) mates = '<div class="small" style="color:var(--red)">معاك: ' + others.map(function (x) { return esc(x.name); }).join(' · ') + '</div>';
    }
    return '<div class="card col center fadein" style="gap:6px;border-color:rgba(246,196,83,.45);background:rgba(246,196,83,.08)">' +
      '<div style="font-size:26px;font-weight:900">' + txt + '</div>' +
      '<div class="small muted" style="line-height:1.7">' + sub + '</div>' + mates +
      '<button class="btn sm ghost" data-act="peek" style="margin-top:4px">اخفي</button>' +
      '</div>';
  }

  function vEntry() {
    var pre = qs.get('c') || '';
    return header('مافيا', 'لعبة القرويين') +
      '<div class="card col fadein">' +
        '<div class="row" style="gap:10px"><span class="badge gold">جديدة</span><h2>مافيا</h2></div>' +
        '<p class="muted small" style="margin:0;line-height:1.7">قرويين بيدوروا على المافيا بينهم. مناقشة، تصويت، وليل. من ' + MINP + ' لـ ' + MAXP + ' لاعب، وكل واحد على فونه.</p>' +
        '<button class="btn primary" data-act="create">افتح غرفة جديدة</button>' +
      '</div>' +
      '<div class="card col fadein">' +
        '<h3>معاك كود؟</h3>' +
        '<input type="text" id="codeIn" class="code-input" style="direction:ltr" inputmode="latin" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="5" placeholder="ABCDE" value="' + esc(pre) + '">' +
        '<input type="text" id="nameIn" placeholder="اسمك" value="' + esc(myName) + '">' +
        '<button class="btn violet" data-act="join">دخول الغرفة</button>' +
      '</div>' +
      '<p class="small muted center">القائد بيمسك شاشة كبيرة أو فون، وهو اللي بيدير الجولات.</p>';
  }

  function vLobbyHost() {
    return header('غرفة ' + code, 'القائد') +
      '<div class="card codebox col fadein">' +
        '<div class="tiny muted">الكود</div>' +
        '<div class="code">' + code + '</div>' +
        '<div class="row center"><button class="btn sm ghost" data-act="copy">انسخ اللينك</button></div>' +
        '<img alt="" style="width:150px;height:150px;margin:6px auto 0;border-radius:12px;background:#fff;padding:6px" ' +
          'src="https://api.qrserver.com/v1/create-qr-code/?size=200x200&margin=0&data=' + encodeURIComponent(joinUrl()) + '" ' +
          'onerror="this.style.display=\'none\'">' +
      '</div>' +
      '<div class="card col fadein">' +
        '<div class="between"><h3>اللاعبين (' + state.players.length + '/' + MAXP + ')</h3>' +
        '<span class="tiny muted">محتاج ' + MINP + ' على الأقل</span></div>' +
        aliveRows(false) +
      '</div>' +
      '<button class="btn primary xl" data-act="startgame" ' + (state.players.length >= MINP ? '' : 'disabled') + '>ابدأ اللعبة</button>' +
      '<div class="card flat"><div class="tiny muted">إزاي بتتلعب</div><div class="small muted" style="line-height:1.8">' +
        'دقيقتين مناقشة ← ٣٠ ثانية تصويت ← لو اللي خرج من الشعب، المافيا تختار ضحية في السر ← الدكتور يحمي حد. وكل مرحلة بوقتها ظاهر للكل.</div></div>';
  }

  function vLobbyPlayer() {
    var p = me();
    return header('مافيا', 'غرفة ' + code) +
      '<div class="card col center fadein">' +
        '<div class="muted small">إنت داخل باسم</div>' +
        '<div style="font-size:26px;font-weight:900">' + esc(p ? p.name : myName) + '</div>' +
        '<div class="small muted">' + state.players.length + ' لاعبين في الغرفة</div>' +
      '</div>' +
      '<div class="card col fadein"><h3>اللاعبين</h3>' + aliveRows(false) + '</div>' +
      '<div class="center pulse muted small" style="padding:16px">مستنيين القائد يبدأ…</div>';
  }

  function vHostScreen() {
    var extra = '';
    if (state.phase === 'vote') {
      var voted = Object.keys(state.votes || {}).length;
      extra = '<div class="card tight center"><div class="tiny muted">أصوات وصلت</div><div style="font-size:26px;font-weight:900">' + voted + ' / ' + alive().length + '</div></div>';
    } else if (state.phase === 'mafia') {
      extra = '<div class="card tight center small muted">' + (state.mafiaKill ? 'المافيا اختارت ضحيتها (مش بتظهر على الشاشة)' : 'مستنيين المافيا تختار…') + '</div>';
    } else if (state.phase === 'doctor') {
      extra = '<div class="card tight center small muted">' + (state.doctorSave ? 'الدكتور خلص دوره' : 'مستنيين الدكتور…') + '</div>';
    } else if (state.phase === 'vote_result' && state.lastVote) {
      var v = state.lastVote;
      extra = '<div class="card col center" style="gap:4px"><div class="small muted">نتيجة التصويت</div>' +
        '<div style="font-size:20px;font-weight:900">' + (v.outName ? esc(v.outName) + ' — ' + roleName(v.outRole) : (v.tie ? 'تعادل، ومحدش خرج' : 'محدش خرج')) + '</div></div>';
    } else if (state.phase === 'night_result' && state.lastNight) {
      var n = state.lastNight;
      extra = '<div class="card col center" style="gap:4px"><div class="small muted">نتيجة الليلة</div>' +
        '<div style="font-size:20px;font-weight:900">' + (n.killedName ? esc(n.killedName) + ' اتقتل' : (n.saved ? 'الدكتور أنقذ الضحية' : 'محدش مات')) + '</div></div>';
    } else if (state.phase === 'reveal_roles') {
      extra = '<div class="card tight center small muted">كل لاعب بيشوف دوره على فونه</div>';
    }

    return header('مافيا', 'الجولة ' + state.round + ' · ' + alive().length + ' عايشين') +
      phaseBar() + extra +
      '<div class="card col fadein"><h3>القرية</h3>' + aliveRows(false) + '</div>' +
      logFeed(3) +
      (state.phase !== 'ended' && state.phase !== 'lobby'
        ? '<button class="btn ghost" data-act="skip">المرحلة اللي بعدها</button>' : '');
  }

  function vPlayerScreen() {
    var p = me();
    if (!p) return vLobbyPlayer();
    var ph = state.phase;

    if (ph === 'ended') return vEnded();

    var body = '';
    if (!p.alive) {
      body = '<div class="card col center" style="padding:18px;gap:4px"><div style="font-size:20px;font-weight:900">إنت خارج اللعبة</div>' +
        '<div class="small muted">إنت ' + roleName(p.role) + ' — خليك متابع بس.</div></div>';
    } else if (ph === 'reveal_roles' || ph === 'discussion') {
      body = roleCard(p);
    } else if (ph === 'vote') {
      var mineVote = state.votes[p.id];
      body = '<div class="col" style="gap:8px">' +
        alive().filter(function (x) { return x.id !== p.id; }).map(function (x) {
          var on = mineVote === x.id;
          return '<button class="btn ' + (on ? 'primary' : '') + '" data-act="vote" data-target="' + x.id + '" style="min-height:56px;font-size:17px">' + esc(x.name) + (on ? ' ✓' : '') + '</button>';
        }).join('') +
        '<button class="btn ghost" data-act="vote" data-target="skip" style="min-height:48px;font-size:15px">' + (mineVote === 'skip' ? 'ممتنع ✓' : 'امتنع') + '</button>' +
        '</div>';
    } else if (ph === 'mafia') {
      if (p.role === 'mafia') {
        body = '<div class="col" style="gap:8px"><div class="small muted">اختار ضحية الليلة</div>' +
          alive().filter(function (x) { return x.role !== 'mafia'; }).map(function (x) {
            var on = state.mafiaKill === x.id;
            return '<button class="btn ' + (on ? 'no' : '') + '" data-act="mafia" data-target="' + x.id + '" style="min-height:56px;font-size:17px">' + esc(x.name) + (on ? ' ✓' : '') + '</button>';
          }).join('') + '</div>';
      } else {
        body = '<div class="card col center" style="padding:20px"><div style="font-size:20px;font-weight:900">المافيا بتختار…</div><div class="small muted">سيب فونك في إيدك واسكت.</div></div>';
      }
    } else if (ph === 'doctor') {
      if (p.role === 'doctor') {
        body = '<div class="col" style="gap:8px"><div class="small muted">اختار حد تحميه الليلة</div>' +
          alive().map(function (x) {
            var on = state.doctorSave === x.id;
            return '<button class="btn ' + (on ? 'ok' : '') + '" data-act="save" data-target="' + x.id + '" style="min-height:56px;font-size:17px">' + esc(x.name) + (x.id === p.id ? ' (إنت)' : '') + (on ? ' ✓' : '') + '</button>';
          }).join('') + '</div>';
      } else {
        body = '<div class="card col center" style="padding:20px"><div style="font-size:20px;font-weight:900">الدكتور بيعمل شغله…</div></div>';
      }
    } else if (ph === 'vote_result' && state.lastVote) {
      var v = state.lastVote;
      body = '<div class="card col center" style="padding:18px;gap:6px"><div class="small muted">خرج بالتصويت</div>' +
        '<div style="font-size:24px;font-weight:900">' + (v.outName ? esc(v.outName) : 'محدش') + '</div>' +
        (v.outName ? '<div class="small" style="color:' + (v.outRole === 'mafia' ? 'var(--red)' : 'var(--teal)') + '">وكان ' + roleName(v.outRole) + '</div>' : '') + '</div>';
    } else if (ph === 'night_result' && state.lastNight) {
      var n = state.lastNight;
      body = '<div class="card col center" style="padding:18px;gap:6px"><div class="small muted">الليلة</div>' +
        '<div style="font-size:24px;font-weight:900">' + (n.killedName ? esc(n.killedName) + ' اتقتل' : 'محدش مات') + '</div>' +
        (n.saved ? '<div class="small muted">الدكتور أنقذ الحالة</div>' : '') + '</div>';
    }

    return header('مافيا', 'الجولة ' + state.round + ' · ' + phaseName(ph)) +
      phaseBar() + body +
      ((ph === 'vote' || ph === 'mafia' || ph === 'doctor') ? '' : roleCard(p)) +
      '<div class="card col fadein"><h3>القرية</h3>' + aliveRows(false) + '</div>' +
      logFeed(2);
  }

  function vEnded() {
    var p = me();
    var win = state.winner === 'town' ? 'الشعب كسب 🏆' : 'المافيا كسبت 🔪';
    var mine = p && p.role ? 'إنت ' + roleName(p.role) + (p.alive ? ' وكنت عايش' : ' وخرجت') : '';
    return header('خلصت اللعبة', 'غرفة ' + code) +
      '<div class="finale fadein">' +
        '<div class="closing">' + win + '</div>' +
        (mine ? '<div class="small muted">' + mine + '</div>' : '') +
        '<div class="card col" style="width:100%"><h3>الأدوار</h3>' + aliveRows(true) + '</div>' +
        (role === 'host' ? '<button class="btn ghost" data-act="restart" style="max-width:260px">لعبة جديدة</button>' : '') +
      '</div>';
  }

  function vNotFound() {
    return header('مافيا', '') +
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
    var sig = role + '|' + state.phase + '|' + showRole + '|' + JSON.stringify(state);
    if (!force && sig === renderSig) return;
    renderSig = sig;

    var html;
    if (state.phase === 'lobby') html = role === 'host' ? vLobbyHost() : vLobbyPlayer();
    else if (state.phase === 'ended') html = vEnded();
    else html = role === 'host' ? vHostScreen() : vPlayerScreen();
    app.innerHTML = html;
  }

  /* ---------- actions ---------- */
  app.addEventListener('click', async function (e) {
    var el = e.target.closest('[data-act]');
    if (!el) return;
    var act = el.getAttribute('data-act');

    if (act === 'create') return createRoom();
    if (act === 'join') return joinRoom();
    if (act === 'peek') { showRole = !showRole; render(true); return; }
    if (act === 'copy') {
      try { await navigator.clipboard.writeText(joinUrl()); toast('اتنسخ اللينك'); }
      catch (err) { toast(joinUrl()); }
      return;
    }

    if (role !== 'host') {
      var t = el.getAttribute('data-target');
      if (act === 'vote') { el.disabled = true; await SB.sendMove(code, 'vote', { pid: myId, target: t }); return; }
      if (act === 'mafia') { el.disabled = true; await SB.sendMove(code, 'mafia', { pid: myId, target: t }); return; }
      if (act === 'save') { el.disabled = true; await SB.sendMove(code, 'save', { pid: myId, target: t }); return; }
      return;
    }

    if (act === 'startgame') { startGame(); return push(); }
    if (act === 'skip') { advance(); return push(); }
    if (act === 'restart') {
      state.phase = 'lobby'; state.players.forEach(function (p) { p.role = null; p.alive = true; });
      state.round = 0; state.votes = {}; state.mafiaKill = null; state.doctorSave = null;
      state.lastVote = null; state.lastNight = null; state.log = []; state.winner = null; state.t = null;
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

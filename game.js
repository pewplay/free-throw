/* ================================================================
   FREE THROW — PewPlay original
   Warm school gym, drag back and release: dotted arc preview, rim and
   backboard bounces, swish bonus, three-pointers from behind the
   line, streaks. The original 60-second game is kept as a card;
   for two players there is a turn-based duel from the same spots:
   Shootout (10 shots each, most points wins, sudden death on a
   tie) or H-O-R-S-E (match the setter's made shot or take a
   letter), vs Computer, 2 players on one device, or Online.

   Turn-based multiplayer: no pewplay-net.js / latency rule 4a and
   no lag-test, because nothing is shared in real time. A turn is
   one shot as an intent { x, vx, vy }; the physics runs on a
   fixed 120 Hz step, so the host re-simulates the guest's shot
   exactly, applies the authoritative result and broadcasts the
   state, and each player watches a replay of the rival's shot.
   Every relay payload carries k: tipo.
   Graphics and sounds are all drawn/synthesised in code.
   ================================================================ */
(function () {
  'use strict';
  var GAME_ID = 'free-throw';
  var canvas = document.getElementById('game');
  var ctx = canvas.getContext('2d');
  var startEl = document.getElementById('start');
  var overlayEl = document.getElementById('overlay');
  var btnPause = document.getElementById('btn-pause');
  var btnFs = document.getElementById('btn-fullscreen');
  var hudModeEl = document.getElementById('hud-mode');
  var scoreEl = document.getElementById('scoreboard');
  var pingEl = document.getElementById('ping');
  var pingMsEl = document.getElementById('ping-ms');
  var pingMs = null, pingT = 0;
  var recordEl = document.getElementById('record');
  var srEl = document.getElementById('sr-status');
  var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* court measures and physics, as in the original game */
  var GRAV = 980, BR = 17, FLOOR = 520, ARC_X = 300;
  var RIM = { x1: 618, x2: 682, y: 232 };
  var BOARD = { x: 700, y0: 120, y1: 262 };
  var STEP = 1 / 120;
  var LEVELS = [
    { label: 'Rookie', sigma: 42 },
    { label: 'Pro', sigma: 26 },
    { label: 'All-Star', sigma: 15 }
  ];
  var TEAM = [
    { col: '#ff7a45', dark: '#c24e1d', mark: '●' },
    { col: '#2ec4b6', dark: '#178a7e', mark: '■' }
  ];
  var HORSE = 'HORSE';

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function rand(a, b) { return a + Math.random() * (b - a); }
  function isDark() { return document.documentElement.getAttribute('data-theme') === 'dark'; }
  function announce(t) { srEl.textContent = t; }
  function rng(seed) {
    var s = seed >>> 0;
    return function () { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  }
  function gauss() {
    return Math.sqrt(-2 * Math.log(Math.random() + 1e-9)) * Math.cos(Math.PI * 2 * Math.random());
  }

  /* old keys kept: free-throw:best/muted (same formats as the kit store) */
  function store(k, v) {
    try {
      if (v === undefined) {
        var s = localStorage.getItem(GAME_ID + ':' + k);
        return s === null ? null : JSON.parse(s);
      }
      localStorage.setItem(GAME_ID + ':' + k, JSON.stringify(v));
    } catch (e) { /* storage full or blocked */ }
    return null;
  }

  /* ---------- sound, synthesised ---------- */
  var audio = null, muted = store('muted') === true;
  function ac() {
    if (!audio) audio = new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === 'suspended') audio.resume();
    return audio;
  }
  function beep(freq, dur, type, vol, slideTo) {
    if (muted) return;
    try {
      var a = ac(), o = a.createOscillator(), g = a.createGain(), t = a.currentTime;
      o.type = type || 'sine'; o.frequency.setValueAtTime(freq, t);
      if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
      g.gain.setValueAtTime(vol || 0.08, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(a.destination); o.start(t); o.stop(t + dur + 0.02);
    } catch (e) { /* no audio */ }
  }
  function noise(dur, vol, freq) {
    if (muted) return;
    try {
      var a = ac(), n = Math.max(1, (a.sampleRate * dur) | 0);
      var buf = a.createBuffer(1, n, a.sampleRate), d = buf.getChannelData(0);
      for (var i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n);
      var src = a.createBufferSource(); src.buffer = buf;
      var f = a.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = freq || 800; f.Q.value = 0.8;
      var g = a.createGain(); g.gain.value = vol || 0.1;
      src.connect(f); f.connect(g); g.connect(a.destination); src.start();
    } catch (e) { /* no audio */ }
  }
  var sClick = function () { beep(520, 0.06, 'triangle', 0.06); };
  var sShoot = function () { beep(220, 0.08, 'sine', 0.16, 160); noise(0.07, 0.025, 1100); };
  var sRim = function (v) { beep(520, 0.07, 'square', Math.min(0.1, v)); };
  var sBoard = function () { beep(160, 0.08, 'square', 0.09); };
  var sBounce = function () { beep(110, 0.06, 'sine', 0.13); };
  var sSwish = function () { noise(0.22, 0.09, 2400); };
  var sScore = function (swish) {
    [523, 784].concat(swish ? [1047] : []).forEach(function (f, i) {
      setTimeout(function () { beep(f, 0.16, 'triangle', 0.11); }, i * 70);
    });
  };
  var sWin = function () { [523, 659, 784, 1047].forEach(function (f, i) { setTimeout(function () { beep(f, 0.22, 'triangle', 0.09); }, i * 110); }); };
  var sLose = function () { beep(330, 0.32, 'triangle', 0.09, 196); };

  /* ---------- physics: the original, on a fixed step ---------- */
  function newBall(x) {
    return {
      x: x, y: FLOOR - 70, vx: 0, vy: 0, flying: false, scored: false,
      touched: false, rot: 0, three: x < ARC_X, t: 0, scoreT: -1, floorT: -1
    };
  }
  /* one fixed step; ev collects rim/board/floor/score for sound */
  function stepBall(b, ev) {
    if (!b.flying) return;
    b.t += STEP;
    var prevY = b.y;
    b.vy += GRAV * STEP;
    b.x += b.vx * STEP; b.y += b.vy * STEP; b.rot += b.vx * STEP * 0.03;
    [RIM.x1, RIM.x2].forEach(function (px) {
      var dx = b.x - px, dy = b.y - RIM.y, d = Math.hypot(dx, dy);
      if (d >= BR + 3 || d === 0) return;
      var nx = dx / d, ny = dy / d, dot = b.vx * nx + b.vy * ny;
      if (dot < 0) {
        b.vx -= 1.55 * dot * nx; b.vy -= 1.55 * dot * ny; b.touched = true;
        if (ev) ev.rim = Math.max(ev.rim || 0, -dot / 3000);
      }
      b.x = px + nx * (BR + 3.2); b.y = RIM.y + ny * (BR + 3.2);
    });
    if (b.x + BR > BOARD.x && b.x < BOARD.x + 10 && b.y > BOARD.y0 && b.y < BOARD.y1 && b.vx > 0) {
      b.x = BOARD.x - BR; b.vx *= -0.6; b.touched = true;
      if (ev) ev.board = true;
    }
    if (!b.scored && prevY < RIM.y && b.y >= RIM.y && b.vy > 0 && b.x > RIM.x1 + 4 && b.x < RIM.x2 - 4) {
      b.scored = true; b.scoreT = b.t; b.vx *= 0.3;
      if (ev) ev.score = true;
    }
    if (b.y > FLOOR - BR) {
      if (b.floorT < 0) b.floorT = b.t;
      b.y = FLOOR - BR;
      if (Math.abs(b.vy) > 60 && ev) ev.floor = true;
      b.vy *= -0.55; b.vx *= 0.8;
    }
  }
  function ballDone(b) {
    if (b.x < -60 || b.x > 860 || b.t > 3.2) return true;
    if (b.scored && b.t > b.scoreT + 0.5) return true;
    if (!b.scored && b.floorT > 0 && b.t > b.floorT + 0.4) return true;
    return b.y >= FLOOR - BR - 1 && Math.abs(b.vy) < 40 && b.t > 1;
  }
  /* authoritative result of a shot: same fixed steps as live play */
  function simulateShot(x, vx, vy) {
    var b = newBall(x);
    b.vx = vx; b.vy = vy; b.flying = true;
    var guard = 0;
    while (guard++ < 120 * 4 && b.t <= 3.2 && b.x > -80 && b.x < 880) {
      stepBall(b, null);
      if (b.scored && b.t > b.scoreT + 0.6) break;
      if (!b.scored && b.floorT > 0 && b.t > b.floorT + 0.5 && b.y > RIM.y + 120) break;
    }
    var swish = b.scored && !b.touched;
    return {
      made: b.scored, swish: swish, three: x < ARC_X,
      pts: b.scored ? (x < ARC_X ? 3 : 2) + (swish ? 1 : 0) : 0
    };
  }
  /* the original keyboard shot: a clean arc to the middle of the rim */
  function perfectVel(x) {
    var T = 0.95 + (650 - x) / 1200;
    return { vx: (650 - x) / T, vy: (RIM.y - (FLOOR - 70) - 0.5 * GRAV * T * T) / T };
  }
  function cpuVel(x, lvl) {
    var p = perfectVel(x), s = LEVELS[lvl].sigma;
    return { vx: p.vx + gauss() * s, vy: p.vy + gauss() * s * 0.8 };
  }

  /* ---------- state ---------- */
  var kind = 'cpu';            /* cpu | duo | online | solo */
  var format = clamp(store('format') === null ? 0 : store('format'), 0, 1); /* 0 shootout, 1 horse */
  var level = clamp(store('level') === null ? 1 : store('level'), 0, 2);
  var playing = false, paused = false, panelOpen = false, panelKind = '';
  var G = null;
  var room = null, mySlot = 0;
  var stateSeq = 0, appliedSeq = 0, replayedKey = '', pendingSnap = null;
  var againMe = false, againPeer = false, counted = false, pendingTurn = null;
  var lastPeerSeen = 0, lastPeerBeat = 0, beatTimer = 0, waitingShown = false, hiddenSince = 0;

  function slotName(slot) {
    if (kind === 'cpu') return slot === 0 ? 'You' : 'CPU';
    if (kind === 'duo') return slot === 0 ? 'Player 1' : 'Player 2';
    if (kind === 'online') return slot === mySlot ? 'You' : 'Rival';
    return 'You';
  }
  function isCpuTurn() { return kind === 'cpu' && G && G.cur === 1; }
  function isMyTurn() {
    if (!G) return false;
    if (kind === 'online') return G.cur === mySlot;
    if (kind === 'cpu') return G.cur === 0;
    return true;               /* duo / solo: whoever is at the line */
  }
  function spotsFromSeed(seed) {
    var r = rng(seed), out = [];
    for (var i = 0; i < 64; i++) out.push(Math.round((150 + r() * 320) * 10) / 10);
    return out;
  }
  function freshPlayer() {
    return { score: 0, made: 0, shots: 0, streak: 0, letters: 0 };
  }
  function newMatch(first, fmt, seed) {
    G = {
      format: fmt, seed: seed, spots: spotsFromSeed(seed),
      players: [freshPlayer(), freshPlayer()],
      cur: first, first: first, matchId: G ? G.matchId : 1, turnNo: 0,
      round: 1, spotIdx: 0, spotX: 0, stage: 'set', setter: first, turnInRound: 0,
      winner: -1, over: false,
      phase: 'aim', ball: null, aim: null, kb: null, kbShown: false,
      turnShot: null, lastRes: null, replay: null, waitT: 0, cpuT: 0.9, acc: 0,
      banner: '', bannerT: 0, bannerCol: '#fff', msgs: [], fx: [], net: 0, time: 0,
      timeLeft: 60, spawnT: 0
    };
    G.spotX = G.spots[0];
    resetBall();
    counted = false;
  }
  function resetBall() {
    G.ball = newBall(G.spotX);
    G.aim = null; G.kbShown = false;
    G.kb = { vx: (650 - G.spotX) / 1.15, vy: -620 };
    G.acc = 0;
  }
  function say(t, c, d) { G.banner = t; G.bannerT = d || 1.3; G.bannerCol = c || '#fff'; }
  function floatMsg(t, col) {
    if (reduced) return;
    G.msgs.push({ t: 0, text: t, col: col || '#ffd23f' });
  }
  function burst(x, y, cols, n) {
    if (reduced) return;
    for (var i = 0; i < n; i++) {
      var a = Math.random() * Math.PI * 2, sp = rand(40, 220);
      G.fx.push({ x: x, y: y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 60, age: 0, col: cols[i % cols.length] });
    }
  }
  function lettersText(slot) {
    var n = G.players[slot].letters, out = '';
    for (var i = 0; i < 5; i++) out += i < n ? HORSE[i] : '·';
    return out;
  }
  function announceTurn() {
    if (kind === 'solo') { announce('60 seconds. Drag back and release to shoot.'); return; }
    var spot = G.spotX < ARC_X ? 'three-point spot' : 'two-point spot';
    if (G.format === 1) {
      announce(slotName(G.cur) + (G.stage === 'set' ? ' to set the shot from a ' : ' must match from the ') +
        spot + '. Letters: ' + slotName(0) + ' ' + lettersText(0) + ', ' + slotName(1) + ' ' + lettersText(1) + '.');
    } else {
      announce('Shot ' + Math.min(G.round, 10) + (G.round > 10 ? ' (sudden death)' : ' of 10') + '. ' +
        slotName(G.cur) + ' to shoot from a ' + spot + '. Score ' +
        G.players[0].score + ' to ' + G.players[1].score + '.');
    }
  }

  /* ---------- shooting ---------- */
  function canAim() {
    return playing && G && isMyTurn() && !isCpuTurn() && G.phase === 'aim' &&
      !G.over && !panelOpen && !paused && !G.ball.flying;
  }
  function shoot(vx, vy) {
    if (!G || G.phase !== 'aim' || G.over || G.ball.flying) return false;
    var sp = Math.hypot(vx, vy), max = 1050;
    if (sp > max) { vx *= max / sp; vy *= max / sp; }
    G.preShot = stateCopy();
    G.turnShot = {
      x: G.spotX, vx: Math.round(vx * 10) / 10, vy: Math.round(vy * 10) / 10,
      slot: kind === 'solo' ? 0 : G.cur
    };
    G.ball.vx = G.turnShot.vx; G.ball.vy = G.turnShot.vy; G.ball.flying = true;
    G.phase = 'fly'; G.aim = null; G.kbShown = false;
    sShoot();
    return true;
  }
  /* apply one authoritative shot result; advances cur/round/spot */
  function applyShot(slot, res) {
    var pl = G.players[slot];
    pl.shots++;
    var note = '';
    if (res.made) {
      pl.made++; pl.streak++;
      pl.score += res.pts + (kind === 'solo' ? Math.min(3, Math.floor(pl.streak / 3)) : 0);
    } else pl.streak = 0;
    if (kind === 'solo') return note;
    if (G.format === 0) {
      if (G.turnInRound === 0) {
        G.turnInRound = 1; G.cur = 1 - slot;
      } else {
        G.turnInRound = 0;
        if (G.round >= 10 && G.players[0].score !== G.players[1].score) {
          G.winner = G.players[0].score > G.players[1].score ? 0 : 1;
          G.over = true;
        } else {
          if (G.round === 10) note = 'Tied! Sudden death';
          G.round++;
          G.spotIdx = G.round - 1;
          G.spotX = G.spots[G.spotIdx % G.spots.length];
          G.cur = (G.first + G.round - 1) % 2;
        }
      }
    } else {
      if (G.stage === 'set') {
        if (res.made) {
          G.stage = 'match'; G.cur = 1 - slot;
          note = slotName(1 - slot) + ' must match!';
        } else {
          G.setter = 1 - slot; G.cur = G.setter;
          G.spotIdx++; G.spotX = G.spots[G.spotIdx % G.spots.length];
          note = 'No shot to match';
        }
      } else {
        if (res.made) {
          note = 'Matched!';
        } else {
          pl.letters++;
          note = slotName(slot) + ' takes ' + HORSE[pl.letters - 1];
          if (pl.letters >= 5) { G.winner = 1 - slot; G.over = true; }
        }
        if (!G.over) {
          G.stage = 'set'; G.cur = G.setter;
          G.spotIdx++; G.spotX = G.spots[G.spotIdx % G.spots.length];
        }
      }
    }
    return note;
  }
  function resolveShot() {
    var slot = kind === 'solo' ? 0 : (G.turnShot ? G.turnShot.slot : G.cur);
    var res = simulateShot(G.turnShot.x, G.turnShot.vx, G.turnShot.vy);
    G.lastRes = res;
    var streakBefore = G.players[slot].streak;
    var note = applyShot(slot, res);
    if (res.made) {
      G.net = 1;
      var pts = res.pts + (kind === 'solo' ? Math.min(3, Math.floor((streakBefore + 1) / 3)) : 0);
      floatMsg((res.swish ? 'SWISH! ' : '') + '+' + pts, res.swish ? '#ffd23f' : '#ffffff');
      if (kind === 'solo' && streakBefore + 1 >= 3) {
        G.msgs.push({ t: -0.25, text: (streakBefore + 1) + ' in a row!', col: '#ffd23f' });
      }
      burst(650, RIM.y + 30, res.swish ? ['#ffd23f', '#ffffff', '#ff8a3d'] : ['#ff8a3d', '#ffffff'], res.swish ? 26 : 14);
      sSwish(); sScore(res.swish);
      announce((res.swish ? 'Swish! ' : 'Basket! ') + '+' + pts + ' for ' + slotName(slot) + '.' +
        (note ? ' ' + note + '.' : ''));
    } else {
      announce('Miss for ' + slotName(slot) + '.' + (note ? ' ' + note + '.' : ''));
    }
    if (note && kind !== 'solo') say(note, '#c24e1d', 1.4);
    G.phase = 'wait';
    G.waitT = kind === 'solo' ? 0.35 : 0.85;
  }
  function advance() {
    if (kind === 'solo') {
      if (G.timeLeft <= 0) { finishMatch(); return; }
      G.spotX = rand(150, 470);
      resetBall();
      G.phase = 'aim';
      return;
    }
    if (kind === 'online') { advanceOnline(); return; }
    if (G.over) { finishMatch(); return; }
    resetBall();
    G.phase = 'aim'; G.cpuT = 0.85;
    if (isCpuTurn()) say('CPU to shoot', '#177e7a', 0.9);
    announceTurn();
  }
  function cpuShoot() {
    var v = cpuVel(G.spotX, level);
    shoot(v.vx, v.vy);
  }

  /* ---------- finish / records ---------- */
  function finishMatch() {
    G.over = true; G.phase = 'over';
    var title, text, rec = false;
    if (kind === 'solo') {
      var pl = G.players[0], b = store('best') || 0;
      rec = pl.score > b;
      if (rec) store('best', pl.score);
      title = rec && pl.score ? 'New record!' : "Time's up!";
      text = 'Score ' + pl.score + ' · ' + pl.made + '/' + pl.shots + ' baskets (' +
        (pl.shots ? Math.round(pl.made / pl.shots * 100) : 0) + '%)\nBest: ' + Math.max(b, pl.score);
      if (rec && pl.score) sWin(); else sLose();
    } else {
      if (kind === 'cpu' && !counted) {
        counted = true;
        if (G.winner === 0) store('wins', (store('wins') || 0) + 1);
      }
      var w = G.winner;
      title = slotName(w) + ' ' + TEAM[w].mark + ' win' + (slotName(w) === 'You' ? '' : 's') + '!';
      if (G.format === 1) {
        text = 'Letters ' + lettersText(0) + ' — ' + lettersText(1) + ' · baskets ' +
          G.players[0].made + '/' + G.players[0].shots + ' vs ' +
          G.players[1].made + '/' + G.players[1].shots + '.';
      } else {
        text = slotName(0) + ' ' + G.players[0].score + ' — ' + G.players[1].score + ' ' + slotName(1) +
          ' · baskets ' + G.players[0].made + '/' + G.players[0].shots + ' vs ' +
          G.players[1].made + '/' + G.players[1].shots +
          (G.round > 10 ? ' · decided in sudden death' : '') + '.';
      }
      var youWon = kind === 'duo' ? null : w === (kind === 'online' ? mySlot : 0);
      if (youWon === null || youWon) sWin(); else sLose();
    }
    if (kind === 'online') {
      showPanel('Duel over', title, text, 'Rematch', requestRematch, 'Leave match', openMenu, 'over');
    } else {
      showPanel(kind === 'solo' ? '60 seconds' : 'Duel over', title, text,
        kind === 'solo' ? 'Shoot again' : 'Rematch', function () {
          hidePanel();
          store('played', (store('played') || 0) + 1);
          if (kind === 'solo') startSolo();
          else {
            newMatch(1 - G.first, G.format, (Math.random() * 1e9) | 0);
            G.phase = 'aim'; G.cpuT = 0.85;
            if (isCpuTurn()) say('CPU to shoot', '#177e7a', 0.9);
            announceTurn();
          }
        }, 'Main menu', openMenu, 'over');
    }
    announce(title + ' ' + text.replace('\n', ' '));
  }

  /* ---------- online: host arbitrates, turn-based ---------- */
  function sendToHost(msg) {
    if (!room.sendDirect(msg, { reliable: true })) room.send(msg.k, msg);
  }
  function playersCopy() {
    return G.players.map(function (p) {
      return { score: p.score, made: p.made, shots: p.shots, streak: p.streak, letters: p.letters };
    });
  }
  function stateCopy() {
    return {
      players: playersCopy(), cur: G.cur, round: G.round, spotX: G.spotX,
      spotIdx: G.spotIdx, stage: G.stage, setter: G.setter, turnInRound: G.turnInRound
    };
  }
  function snapshot(lastTurn) {
    return {
      seq: ++stateSeq, matchId: G.matchId, turnNo: G.turnNo,
      format: G.format, seed: G.seed, first: G.first,
      cur: G.cur, round: G.round, spotX: G.spotX, spotIdx: G.spotIdx,
      stage: G.stage, setter: G.setter, turnInRound: G.turnInRound,
      players: playersCopy(), over: G.over, winner: G.winner,
      lastTurn: lastTurn || null
    };
  }
  function broadcast(lastTurn) { if (room) room.replaceState(snapshot(lastTurn)); }
  function advanceOnline() {
    var slot = G.turnShot.slot;
    var lt = {
      slot: slot, key: G.matchId + '-' + G.turnNo,
      shot: { x: G.turnShot.x, vx: G.turnShot.vx, vy: G.turnShot.vy },
      pre: G.preShot
    };
    G.turnNo++;
    if (room.isHost) {
      broadcast(lt);
      if (G.over) { finishMatch(); return; }
      resetBall();
      /* at a round boundary the same player can shoot twice in a row */
      if (G.cur === 0) { G.phase = 'aim'; announceTurn(); }
      else { G.phase = 'waitpeer'; announce('Rival to shoot.'); }
    } else {
      sendToHost({ k: 'turn', turnNo: G.turnNo - 1, shot: lt.shot });
      G.phase = 'waitpeer';
      announce('Shot taken. Waiting for your rival.');
    }
  }
  function validShot(s) {
    if (!s || !isFinite(s.vx) || !isFinite(s.vy)) return null;
    if (Math.abs(s.vx) > 1200 || Math.abs(s.vy) > 1200) return null;
    return { x: G.spotX, vx: s.vx, vy: s.vy };   /* spot is authoritative */
  }
  function hostReceive(msg) {
    if (!room || !room.isHost || !G) return;
    if (msg.k === 'turn') {
      /* guest can shoot again at a round boundary while we replay */
      if (G.phase === 'replay') { pendingTurn = msg; return; }
      if (G.over || G.cur !== 1 || G.phase !== 'waitpeer' || msg.turnNo !== G.turnNo) return;
      var shot = validShot(msg.shot);
      if (!shot) return;
      var pre = stateCopy();
      var res = simulateShot(shot.x, shot.vx, shot.vy);
      var note = applyShot(1, res);
      var lt = { slot: 1, key: G.matchId + '-' + G.turnNo, shot: shot, pre: pre };
      G.turnNo++;
      broadcast(lt);
      /* watch the rival's shot from the pre-shot state, then apply */
      var auth = snapshot(null);
      restoreState(pre);
      startReplay(lt, function () {
        applyAuth(auth);
        if (note) say(note, '#c24e1d', 1.4);
        if (pendingTurn) { var m = pendingTurn; pendingTurn = null; hostReceive(m); }
      });
    } else if (msg.k === 'again') { againPeer = true; checkRematch(); }
  }
  function guestReceive(msg) {
    if (!room || room.isHost || !G) return;
    if (msg.k === 'again') { againPeer = true; checkRematch(); }
  }
  function restoreState(s) {
    G.players = s.players.map(function (p) {
      return { score: p.score, made: p.made, shots: p.shots, streak: p.streak, letters: p.letters };
    });
    G.cur = s.cur; G.round = s.round; G.spotX = s.spotX; G.spotIdx = s.spotIdx;
    G.stage = s.stage; G.setter = s.setter; G.turnInRound = s.turnInRound;
  }
  function applyAuth(snap) {
    G.matchId = snap.matchId; G.turnNo = snap.turnNo; G.first = snap.first;
    restoreState(snap);
    G.winner = snap.winner; G.over = snap.over;
    if (panelKind === 'again-wait') hidePanel();
    againMe = false; againPeer = false;
    resetBall();
    if (G.over) { finishMatch(); return; }
    if (G.cur === mySlot) { G.phase = 'aim'; announceTurn(); }
    else { G.phase = 'waitpeer'; announce('Rival to shoot.'); }
  }
  function applySnapshot(snap, force) {
    if (!snap || snap.seq <= appliedSeq) return;
    if (room && room.isHost) { appliedSeq = snap.seq; return; }
    if (G && G.phase === 'replay' && !force) { pendingSnap = snap; return; }
    appliedSeq = snap.seq;
    if (!G || snap.matchId !== G.matchId || G.seed !== snap.seed) {
      newMatch(snap.first, snap.format, snap.seed);
      G.matchId = snap.matchId;
      replayedKey = '';
      hidePanel();
    }
    var lt = snap.lastTurn;
    if (lt && lt.slot === 0 && replayedKey !== lt.key && lt.pre) {
      replayedKey = lt.key;
      restoreState(lt.pre);
      startReplay(lt, function () { applyAuth(snap); });
      return;
    }
    applyAuth(snap);
  }
  /* replay of the rival's shot; tap to skip */
  function startReplay(lt, done) {
    G.phase = 'replay';
    G.spotX = lt.shot.x;
    resetBall();
    G.replay = { lt: lt, t: 0.4, launched: false, done: done };
    say(slotName(lt.slot) + ' to shoot', '#177e7a', 0.9);
  }
  function finishReplay() {
    var rp = G.replay;
    G.replay = null;
    if (pendingSnap) {
      var snap = pendingSnap; pendingSnap = null;
      if (rp && rp.done) rp.done();
      applySnapshot(snap, true);
      return;
    }
    if (rp && rp.done) rp.done();
  }
  function skipReplay() {
    if (!G || G.phase !== 'replay' || !G.replay) return;
    finishReplay();
  }
  function requestRematch() {
    againMe = true;
    if (room) { if (!room.sendDirect({ k: 'again' }, { reliable: true })) room.send('again', { k: 'again' }); }
    showPanel('Duel over', 'Waiting for your rival', 'Waiting for your rival to accept the rematch…',
      'Waiting…', function () {}, 'Leave match', openMenu, 'again-wait');
    checkRematch();
  }
  function checkRematch() {
    if (!room || !room.isHost || !againMe || !againPeer) return;
    againMe = false; againPeer = false;
    hidePanel();
    store('played', (store('played') || 0) + 1);
    var first = 1 - G.first, mid = G.matchId + 1, fmt = G.format;
    newMatch(first, fmt, (Math.random() * 1e9) | 0);
    G.matchId = mid;
    replayedKey = ''; pendingSnap = null;
    G.phase = G.cur === mySlot ? 'aim' : 'waitpeer';
    broadcast(null);
    announceTurn();
  }
  function startOnline(r) {
    room = r; kind = 'online'; mySlot = r.isHost ? 0 : 1;
    playing = true; paused = false; againMe = false; againPeer = false;
    stateSeq = 0; appliedSeq = 0; waitingShown = false; replayedKey = ''; pendingSnap = null; pendingTurn = null;
    lastPeerSeen = performance.now(); lastPeerBeat = 0; beatTimer = 0;
    store('played', (store('played') || 0) + 1);
    startEl.classList.add('hidden');
    syncHud();
    hidePanel();
    newMatch(0, format, r.isHost ? ((Math.random() * 1e9) | 0) : 0);
    G.matchId = 1;
    if (r.isHost) { G.phase = 'aim'; broadcast(null); announceTurn(); }
    else G.phase = 'waitpeer';
    r.on('state', function (s) { lastPeerSeen = performance.now(); if (s) applySnapshot(s); });
    r.on('event', function (e) {
      if (e.mine) return;
      lastPeerSeen = performance.now();
      var msg = e.d || {}; msg.k = msg.k || e.type;
      if (r.isHost) hostReceive(msg); else guestReceive(msg);
    });
    r.on('direct-message', function (msg) {
      lastPeerSeen = performance.now();
      if (r.isHost) hostReceive(msg); else guestReceive(msg);
    });
    r.on('players-data', function (all) {
      Object.keys(all || {}).forEach(function (uid) {
        if (uid !== r.uid && all[uid] && all[uid].t && all[uid].t !== lastPeerBeat) {
          lastPeerBeat = all[uid].t; lastPeerSeen = performance.now();
        }
      });
    });
    r.on('player-left', function () { leftAlone('Your rival left the game.'); });
    r.on('closed', function (ev) { if (ev && ev.reason !== 'left') leftAlone('The game was closed.'); });
  }
  function leftAlone(text) {
    if (!playing || kind !== 'online') return;
    showPanel('Online', 'Match ended', text, 'Main menu', openMenu, 'Main menu', openMenu, 'left');
  }
  function leaveOnline() {
    pingMs = null;
    if (room) { var r = room; room = null; try { r.leave(); } catch (e) {} }
  }

  /* ---------- drawing ---------- */
  var view = { w: 0, h: 0, dpr: 1 };
  var v = { s: 1, x: 0, y: 0 };
  function resize() {
    view.dpr = Math.min(window.devicePixelRatio || 1, 2);
    view.w = canvas.clientWidth; view.h = canvas.clientHeight;
    canvas.width = Math.round(view.w * view.dpr);
    canvas.height = Math.round(view.h * view.dpr);
  }
  window.addEventListener('resize', resize);
  window.addEventListener('orientationchange', function () { setTimeout(resize, 120); });
  function layout() {
    var W = view.w, H = view.h;
    if (H > W) {
      /* portrait: fit the whole shot — spot on the left, hoop on the
         right, nothing cut — under the two HUD rows */
      var sp = Math.min(W / 700, H / 900);
      v = { s: sp, x: W - 10 - 800 * sp, y: Math.max(150, H * 0.18) };
      return;
    }
    var s = Math.min(W / 620, H / 600);
    v = { s: s, x: W / 2 - 430 * s, y: H / 2 - 300 * s + 10 };
    if (W / s > 800) v.x = W / 2 - 400 * s;
  }
  function S(x, y) { return { x: v.x + x * v.s, y: v.y + y * v.s }; }
  function text(t, x, y, size, col, align, weight) {
    ctx.font = (weight || 700) + ' ' + size + 'px system-ui, sans-serif';
    ctx.textAlign = align || 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = col;
    ctx.fillText(t, x, y);
  }
  function rr(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
  function drawBall(b, slot) {
    var p = S(b.x, b.y), r = BR * v.s;
    ctx.fillStyle = 'rgba(0,0,0,.25)';
    var sh = S(b.x, FLOOR);
    ctx.beginPath();
    ctx.ellipse(sh.x, sh.y, r * clamp(1 - (FLOOR - b.y) / 600, 0.3, 1), r * 0.3, 0, 0, 7);
    ctx.fill();
    var base = kind === 'solo' ? ['#ffb36b', '#e0601e'] :
      slot === 0 ? ['#ffb36b', '#e0601e'] : ['#7fe3d8', '#178a7e'];
    ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(b.rot);
    var g = ctx.createRadialGradient(-r * 0.35, -r * 0.35, r * 0.1, 0, 0, r);
    g.addColorStop(0, base[0]); g.addColorStop(1, base[1]);
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(0, 0, r, 0, 7); ctx.fill();
    ctx.strokeStyle = 'rgba(40,20,10,.85)'; ctx.lineWidth = 1.6 * v.s;
    ctx.beginPath(); ctx.moveTo(-r, 0); ctx.lineTo(r, 0); ctx.moveTo(0, -r); ctx.lineTo(0, r); ctx.stroke();
    ctx.beginPath(); ctx.arc(-r * 1.15, 0, r * 0.8, -0.9, 0.9); ctx.stroke();
    ctx.beginPath(); ctx.arc(r * 1.15, 0, r * 0.8, Math.PI - 0.9, Math.PI + 0.9); ctx.stroke();
    ctx.restore();
    if (kind !== 'solo') {
      /* shape badge so the shooter is never colour alone */
      ctx.fillStyle = 'rgba(255,255,255,.95)';
      ctx.beginPath(); ctx.arc(p.x + r * 0.72, p.y - r * 0.72, Math.max(6, r * 0.42), 0, 7); ctx.fill();
      text(TEAM[slot].mark, p.x + r * 0.72, p.y - r * 0.7, Math.max(9, r * 0.62), TEAM[slot].dark, 'center', 900);
    }
  }
  function drawNet() {
    ctx.strokeStyle = isDark() ? 'rgba(255,255,255,.85)' : 'rgba(90,70,55,.85)';
    ctx.lineWidth = 1.5 * v.s;
    var sway = reduced ? 0 : Math.sin(G.time * 30) * G.net * 4;
    for (var i = 0; i <= 6; i++) {
      var t = i / 6;
      var a = S(lerp(RIM.x1, RIM.x2, t), RIM.y);
      var b = S(lerp(RIM.x1 + 12, RIM.x2 - 12, t) + sway, RIM.y + 52 + G.net * 10);
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    }
    for (var k = 1; k <= 3; k++) {
      var y = RIM.y + k * 16 + G.net * k * 3, inset = k * 4;
      var a2 = S(RIM.x1 + inset + sway * k / 3, y), b2 = S(RIM.x2 - inset + sway * k / 3, y);
      ctx.beginPath(); ctx.moveTo(a2.x, a2.y); ctx.lineTo(b2.x, b2.y); ctx.stroke();
    }
  }
  function aimVel() {
    var dx = (G.aim.sx - G.aim.cur.x) / v.s, dy = (G.aim.sy - G.aim.cur.y) / v.s;
    var vx = dx * 4.4, vy = dy * 4.4;
    var sp = Math.hypot(vx, vy), max = 1050;
    if (sp > max) { vx *= max / sp; vy *= max / sp; }
    return { vx: vx, vy: vy };
  }
  function drawAim(vel) {
    ctx.fillStyle = isDark() ? 'rgba(255,220,170,.85)' : 'rgba(160,80,40,.75)';
    var x = G.ball.x, y = G.ball.y, vx = vel.vx, vy = vel.vy;
    for (var i = 0; i < 26; i++) {
      for (var k = 0; k < 3; k++) { vy += GRAV * 0.012; x += vx * 0.012; y += vy * 0.012; }
      if (i % 2 === 0) {
        var p = S(x, y);
        ctx.beginPath(); ctx.arc(p.x, p.y, 4 * v.s * (1 - i / 34), 0, 7); ctx.fill();
      }
    }
  }
  /* HUD in the DOM: mode top-left, big scoreboard top-centre (coral
     vs teal, turn side lit), mini ping bottom-left online only. */
  var hudCache = '';
  function syncHud() {
    var inGame = playing && !!G;
    hudModeEl.classList.toggle('hidden', !inGame);
    scoreEl.classList.toggle('hidden', !inGame);
    btnPause.classList.toggle('hidden', !inGame);
    var showPing = inGame && kind === 'online' && pingMs != null;
    pingEl.classList.toggle('hidden', !showPing);
    if (showPing) {
      pingMsEl.textContent = Math.round(pingMs) + ' ms';
      pingEl.className = pingMs <= 100 ? '' : pingMs <= 200 ? 'warn' : 'bad';
    }
    if (!inGame) { hudCache = ''; return; }
    var modeName, modeSub, nameL, nameR, scoreL, scoreR, mid1, mid2, turnL, turnR, letters = false;
    if (kind === 'solo') {
      var pl = G.players[0], tl = Math.max(0, Math.ceil(G.timeLeft));
      modeName = '60 Seconds';
      modeSub = 'Best ' + (store('best') || 0) + ' \u00b7 streak ' + pl.streak;
      nameL = 'Score'; scoreL = String(pl.score);
      nameR = 'Time'; scoreR = '0:' + String(tl).padStart(2, '0');
      mid1 = pl.made + '/' + pl.shots + ' BASKETS';
      mid2 = G.spotX < ARC_X ? '3PT spot' : '2PT spot';
      turnL = true; turnR = tl <= 10;
    } else {
      var fmtName = G.format === 1 ? 'H-O-R-S-E' : 'Shootout';
      modeName = fmtName + (kind === 'cpu' ? ' vs Computer' : kind === 'duo' ? ' \u00b7 2 players' : ' \u00b7 Online');
      modeSub = kind === 'cpu' ? LEVELS[level].label + ' \u00b7 drag back, release to shoot'
        : G.format === 1 ? 'Match the shot or take a letter' : '10 shots each, same spots';
      nameL = TEAM[0].mark + ' ' + slotName(0);
      nameR = TEAM[1].mark + ' ' + slotName(1);
      letters = G.format === 1;
      scoreL = letters ? lettersText(0).split('').join(' ') : String(G.players[0].score);
      scoreR = letters ? lettersText(1).split('').join(' ') : String(G.players[1].score);
      mid1 = G.format === 1 ? (G.stage === 'set' ? 'SET THE SHOT' : 'MATCH IT')
        : (G.round > 10 ? 'SUDDEN DEATH' : 'SHOT ' + Math.min(G.round, 10) + '/10');
      mid2 = G.spotX < ARC_X ? '3PT spot' : '2PT spot';
      turnL = G.cur === 0 && !G.over; turnR = G.cur === 1 && !G.over;
    }
    var key = [modeName, modeSub, nameL, nameR, scoreL, scoreR, mid1, mid2, turnL, turnR].join('|');
    if (key === hudCache) return;
    hudCache = key;
    document.getElementById('hud-mode-name').textContent = modeName;
    document.getElementById('hud-mode-sub').textContent = modeSub;
    document.getElementById('sb-name-l').textContent = nameL;
    document.getElementById('sb-name-r').textContent = nameR;
    var sl = document.getElementById('sb-score-l'), sr2 = document.getElementById('sb-score-r');
    sl.textContent = scoreL; sr2.textContent = scoreR;
    sl.className = 'sb-score' + (letters ? ' letters' : '');
    sr2.className = 'sb-score' + (letters ? ' letters' : '');
    document.getElementById('sb-mid-1').textContent = mid1;
    var m2 = document.getElementById('sb-mid-2');
    m2.textContent = mid2;
    m2.className = 'sb-spot' + (mid2.indexOf('3PT') === 0 ? ' three' : '');
    document.getElementById('sb-left').className = 'sb-side left' + (turnL ? ' turn' : '');
    document.getElementById('sb-right').className = 'sb-side right' + (turnR ? ' turn' : '');
  }
  function draw() {
    if (!G) return;
    layout();
    var W = view.w, H = view.h, dark = isDark();
    /* cream gym wall with a teal padding band behind the court */
    var g = ctx.createLinearGradient(0, 0, 0, H);
    if (dark) { g.addColorStop(0, '#38261b'); g.addColorStop(1, '#241811'); }
    else { g.addColorStop(0, '#f7ecd9'); g.addColorStop(1, '#eed9b8'); }
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    var fy = S(0, FLOOR).y;
    /* high windows with daylight */
    var winY = Math.max(96, fy * 0.16), winH = Math.max(34, fy * 0.2);
    for (var wi = 0; wi < 5; wi++) {
      var wx = W * (wi + 0.18) / 5, ww = W / 5 * 0.64;
      ctx.fillStyle = dark ? 'rgba(127,227,216,.14)' : 'rgba(160,205,225,.55)';
      ctx.fillRect(wx, winY, ww, winH);
      ctx.strokeStyle = dark ? 'rgba(247,236,217,.25)' : 'rgba(107,79,58,.35)';
      ctx.lineWidth = 2; ctx.strokeRect(wx, winY, ww, winH);
      ctx.beginPath();
      ctx.moveTo(wx + ww / 2, winY); ctx.lineTo(wx + ww / 2, winY + winH);
      ctx.moveTo(wx, winY + winH / 2); ctx.lineTo(wx + ww, winY + winH / 2);
      ctx.stroke();
    }
    /* championship banners hanging between the windows */
    var bannerCols = ['#c75b39', '#177e7a', '#e8a13a', '#177e7a', '#c75b39'];
    for (var bi = 0; bi < 5; bi++) {
      var bx = W * (bi + 0.5) / 5 - 17, by = winY + winH + 14, bh = Math.max(44, fy * 0.17);
      if (by + bh > fy - 30) continue;
      ctx.fillStyle = bannerCols[bi];
      ctx.beginPath();
      ctx.moveTo(bx, by); ctx.lineTo(bx + 34, by); ctx.lineTo(bx + 34, by + bh);
      ctx.lineTo(bx + 17, by + bh - 12); ctx.lineTo(bx, by + bh);
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = 'rgba(255,251,242,.92)';
      ctx.beginPath(); ctx.arc(bx + 17, by + 20, 9, 0, 7); ctx.fill();
      ctx.strokeStyle = bannerCols[bi]; ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.moveTo(bx + 8, by + 20); ctx.lineTo(bx + 26, by + 20);
      ctx.moveTo(bx + 17, by + 11); ctx.lineTo(bx + 17, by + 29); ctx.stroke();
    }
    /* painted stripe and a big faint ball logo on the wall */
    ctx.fillStyle = dark ? 'rgba(23,126,122,.5)' : 'rgba(23,126,122,.75)';
    ctx.fillRect(0, fy - Math.max(58, fy * 0.16), W, 10);
    ctx.strokeStyle = dark ? 'rgba(247,236,217,.1)' : 'rgba(199,91,57,.14)';
    ctx.lineWidth = 7;
    var logoX = W * 0.4, logoY = fy * 0.58, logoR = Math.min(W, fy) * 0.17;
    ctx.beginPath(); ctx.arc(logoX, logoY, logoR, 0, 7); ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(logoX - logoR, logoY); ctx.lineTo(logoX + logoR, logoY);
    ctx.moveTo(logoX, logoY - logoR); ctx.lineTo(logoX, logoY + logoR);
    ctx.stroke();
    ctx.beginPath(); ctx.arc(logoX - logoR * 1.15, logoY, logoR * 0.8, -0.9, 0.9); ctx.stroke();
    ctx.beginPath(); ctx.arc(logoX + logoR * 1.15, logoY, logoR * 0.8, Math.PI - 0.9, Math.PI + 0.9); ctx.stroke();
    /* bleachers: three rows of heads along the left wall */
    var blY = fy - Math.max(52, fy * 0.15);
    ctx.fillStyle = dark ? 'rgba(0,0,0,.28)' : 'rgba(107,79,58,.16)';
    ctx.fillRect(0, blY, W * 0.34, fy - blY);
    var headCols = ['#c75b39', '#177e7a', '#e8a13a', '#8a5a2b', '#5b7180', '#d96a4a'];
    for (var row = 0; row < 3; row++) {
      var hy = blY + 12 + row * Math.max(13, (fy - blY) / 3.4);
      for (var hx = 14 + (row % 2) * 11; hx < W * 0.33; hx += 23) {
        var seed = Math.sin(hx * 12.9898 + row * 78.233) * 43758.5453;
        var frac = seed - Math.floor(seed);
        ctx.fillStyle = headCols[Math.floor(frac * headCols.length)];
        ctx.beginPath(); ctx.arc(hx, hy + frac * 3, 6.5, 0, 7); ctx.fill();
        ctx.fillRect(hx - 7, hy + 6 + frac * 3, 14, 8);
      }
    }
    /* teal wall padding behind the hoop */
    var padX = S(700, 0).x;
    ctx.fillStyle = dark ? '#0c4c4a' : '#177e7a';
    ctx.fillRect(Math.max(padX, W * 0.78), fy - Math.max(64, fy * 0.19), W, Math.max(64, fy * 0.19));
    ctx.strokeStyle = 'rgba(255,255,255,.18)'; ctx.lineWidth = 2;
    for (var px2 = Math.max(padX, W * 0.78); px2 < W; px2 += 54) {
      ctx.beginPath(); ctx.moveTo(px2, fy - Math.max(64, fy * 0.19)); ctx.lineTo(px2, fy); ctx.stroke();
    }
    /* parquet floor: alternating planks in perspective */
    var fg = ctx.createLinearGradient(0, fy, 0, H);
    fg.addColorStop(0, dark ? '#b97a3e' : '#dda15e');
    fg.addColorStop(1, dark ? '#7d4f21' : '#b97a3e');
    ctx.fillStyle = fg; ctx.fillRect(0, fy, W, H - fy);
    ctx.save(); ctx.beginPath(); ctx.rect(0, fy, W, H - fy); ctx.clip();
    for (var plank = -2; plank < 26; plank++) {
      var xTop = plank * 64 * v.s + (v.x % (64 * v.s));
      ctx.fillStyle = plank % 2 ? 'rgba(255,230,190,.10)' : 'rgba(90,50,20,.08)';
      ctx.beginPath();
      ctx.moveTo(xTop, fy); ctx.lineTo(xTop + 64 * v.s, fy);
      ctx.lineTo(xTop + 64 * v.s - 46 * v.s, H); ctx.lineTo(xTop - 46 * v.s, H);
      ctx.closePath(); ctx.fill();
    }
    ctx.strokeStyle = 'rgba(90,50,20,.28)'; ctx.lineWidth = 1.6;
    for (var gy = 1; gy < 5; gy++) {
      var yy = fy + (H - fy) * gy * gy / 22;
      ctx.beginPath(); ctx.moveTo(0, yy); ctx.lineTo(W, yy); ctx.stroke();
    }
    /* painted key under the hoop + three-point line */
    var keyL = S(520, FLOOR), keyR = S(800, FLOOR);
    ctx.fillStyle = 'rgba(23,126,122,.4)';
    ctx.beginPath();
    ctx.moveTo(keyL.x, fy + 2); ctx.lineTo(keyR.x, fy + 2);
    ctx.lineTo(keyR.x - 60 * v.s, H); ctx.lineTo(keyL.x - 60 * v.s, H);
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,.8)'; ctx.lineWidth = 3.5 * v.s;
    ctx.beginPath(); ctx.moveTo(keyL.x, fy + 2); ctx.lineTo(keyL.x - 60 * v.s, H); ctx.stroke();
    ctx.beginPath(); ctx.ellipse(keyL.x - 30 * v.s, fy + (H - fy) * 0.34, 52 * v.s, 13 * v.s, 0, 0, 7); ctx.stroke();
    var arc = S(ARC_X, FLOOR + 4);
    ctx.strokeStyle = 'rgba(255,255,255,.85)'; ctx.lineWidth = 4 * v.s;
    ctx.beginPath(); ctx.moveTo(arc.x, fy + 2); ctx.lineTo(arc.x - 46 * v.s, H); ctx.stroke();
    text('3PT', arc.x - 24 * v.s, fy + 26 * v.s, Math.max(12, 15 * v.s), 'rgba(255,255,255,.9)', 'center', 900);
    ctx.restore();
    ctx.strokeStyle = 'rgba(255,255,255,.75)'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(0, fy); ctx.lineTo(W, fy); ctx.stroke();
    /* shooting spot marker */
    if (playing && !G.over) {
      var sp = S(G.spotX, FLOOR);
      ctx.strokeStyle = G.spotX < ARC_X ? '#e8a13a' : 'rgba(255,255,255,.9)';
      ctx.lineWidth = 3 * v.s; ctx.setLineDash([6 * v.s, 5 * v.s]);
      ctx.beginPath(); ctx.ellipse(sp.x, sp.y + 4 * v.s, 34 * v.s, 9 * v.s, 0, 0, 7); ctx.stroke();
      ctx.setLineDash([]);
    }
    /* padded pole, glass backboard, rim and net */
    var pole = S(764, 110), pb = S(764, FLOOR);
    ctx.fillStyle = '#444b5e'; ctx.fillRect(pole.x, pole.y, 15 * v.s, pb.y - pole.y);
    ctx.fillStyle = dark ? '#0c4c4a' : '#177e7a';
    var padTop = S(758, 330);
    rr(padTop.x, padTop.y, 27 * v.s, pb.y - padTop.y, 6 * v.s); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,.85)';
    ctx.fillRect(padTop.x, padTop.y + 26 * v.s, 27 * v.s, 5 * v.s);
    var b0 = S(BOARD.x, BOARD.y0 - 24), b1 = S(BOARD.x + 13, BOARD.y1 + 12);
    ctx.fillStyle = dark ? 'rgba(230,240,255,.92)' : 'rgba(255,255,255,.94)';
    ctx.fillRect(b0.x, b0.y, b1.x - b0.x, b1.y - b0.y);
    ctx.strokeStyle = 'rgba(51,36,26,.4)'; ctx.lineWidth = 2 * v.s;
    ctx.strokeRect(b0.x, b0.y, b1.x - b0.x, b1.y - b0.y);
    ctx.fillStyle = '#e86a2c';
    var sq = S(BOARD.x - 2, 168);
    ctx.fillRect(sq.x, sq.y, 4 * v.s, 54 * v.s);
    var arm = S(BOARD.x + 13, 148);
    ctx.fillStyle = '#444b5e';
    ctx.fillRect(arm.x, arm.y, (764 - BOARD.x - 13) * v.s, 10 * v.s);
    drawNet();
    var ballSlot = kind === 'solo' ? 0 :
      (G.phase === 'replay' && G.replay ? G.replay.lt.slot :
        (G.ball.flying && G.turnShot ? G.turnShot.slot : G.cur));
    drawBall(G.ball, ballSlot);
    var r1 = S(RIM.x1, RIM.y), r2 = S(RIM.x2, RIM.y), rc = S(BOARD.x, RIM.y);
    ctx.strokeStyle = '#e64a1f'; ctx.lineWidth = 6 * v.s; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(r1.x, r1.y); ctx.lineTo(r2.x, r2.y); ctx.lineTo(rc.x, rc.y); ctx.stroke();
    if (playing && G.phase === 'aim' && canAim()) {
      if (G.aim && G.aim.cur) drawAim(aimVel());
      else if (G.kbShown) drawAim(G.kb);
    }
    G.fx.forEach(function (f) {
      var p = S(f.x, f.y);
      ctx.globalAlpha = 1 - f.age / 0.9;
      ctx.fillStyle = f.col;
      ctx.beginPath(); ctx.arc(p.x, p.y, 3.5 * v.s, 0, 7); ctx.fill();
      ctx.globalAlpha = 1;
    });
    G.msgs.forEach(function (m) {
      if (m.t < 0) return;
      var p = S(650, RIM.y + 30);
      ctx.globalAlpha = 1 - m.t / 1.2;
      text(m.text, p.x + 2, p.y - m.t * 50 + 2, Math.max(20, 30 * v.s), 'rgba(51,36,26,.45)', 'center', 900);
      text(m.text, p.x, p.y - m.t * 50, Math.max(20, 30 * v.s), m.col, 'center', 900);
      ctx.globalAlpha = 1;
    });
    syncHud();
    if (!playing) return;
    if (G.bannerT > 0 && G.banner) {
      var fs = Math.min(34, W * 0.07);
      ctx.globalAlpha = clamp(G.bannerT / 0.4, 0, 1);
      text(G.banner, W / 2 + 2, H * 0.34 + 2, fs, 'rgba(51,36,26,.5)', 'center', 900);
      text(G.banner, W / 2, H * 0.34, fs, G.bannerCol, 'center', 900);
      ctx.globalAlpha = 1;
    }
    var hint = '';
    if (G.phase === 'replay') hint = 'Tap to skip the replay';
    else if (G.phase === 'waitpeer' && !G.over) hint = 'Rival to shoot\u2026';
    else if (canAim() && G.players[0].shots + G.players[1].shots === 0) {
      hint = W < 430 ? 'Drag back and release to shoot' :
        'Drag back and release to shoot \u00b7 arrows + Space work too';
    }
    if (hint) {
      text(hint, W / 2, H - 18, 13, dark ? 'rgba(255,247,232,.95)' : 'rgba(51,36,26,.85)', 'center', 700);
    }
  }

  /* ---------- screens ---------- */
  var primaryFn = null, secondaryFn = null;
  function showPanel(eyebrow, title, txt, primary, pf, secondary, sf, kindP) {
    document.getElementById('ov-title').textContent = eyebrow;
    document.getElementById('ov-name').textContent = title;
    document.getElementById('ov-text').textContent = txt;
    var p = document.getElementById('ov-primary'), s2 = document.getElementById('ov-secondary');
    p.textContent = primary; s2.textContent = secondary;
    primaryFn = pf; secondaryFn = sf; panelKind = kindP || '';
    /* pp-sec-dup: niente secondo pulsante uguale al primo */
    document.getElementById('ov-secondary').style.display = (!secondary || secondary === primary) ? 'none' : '';
    overlayEl.classList.remove('hidden'); panelOpen = true;
    p.focus();
  }
  function hidePanel() {
    overlayEl.classList.add('hidden'); panelOpen = false; panelKind = ''; paused = false;
  }
  document.getElementById('ov-primary').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); if (primaryFn) primaryFn(); });
  document.getElementById('ov-secondary').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); if (secondaryFn) secondaryFn(); });

  function startSolo() {
    kind = 'solo';
    newMatch(0, 0, 0);
    G.timeLeft = 60;
    G.spotX = rand(150, 470);
    resetBall();
    G.phase = 'aim';
    announceTurn();
  }
  function startLocal(k) {
    leaveOnline();
    kind = k;
    playing = true; paused = false;
    store('level', level); store('format', format);
    store('played', (store('played') || 0) + 1);
    startEl.classList.add('hidden');
    syncHud();
    hidePanel();
    if (k === 'solo') { startSolo(); return; }
    newMatch(0, format, (Math.random() * 1e9) | 0);
    G.phase = 'aim'; G.cpuT = 0.85;
    announceTurn();
  }
  function openMenu() {
    leaveOnline();
    playing = false; paused = false;
    hidePanel();
    syncHud();
    startEl.classList.remove('hidden');
    updateRecord();
  }
  function updateRecord() {
    var parts = [];
    var best = store('best') || 0, played = store('played') || 0, wins = store('wins') || 0;
    if (best) parts.push('60 Seconds best: ' + best);
    if (played) parts.push(played + ' games played');
    if (wins) parts.push(wins + ' duel wins vs Computer');
    recordEl.textContent = parts.join('  ·  ');
  }
  function pauseGame() {
    if (!playing || panelOpen || (G && G.over)) return;
    if (kind === 'online') {
      showPanel('Paused', 'Free Throw', 'Online duels keep going — your rival will not wait for you.',
        'Resume', hidePanel, 'Leave game', openMenu, 'pause');
    } else {
      paused = true;
      var info = kind === 'solo'
        ? 'Score ' + G.players[0].score + ' · ' + Math.ceil(G.timeLeft) + 's left.'
        : G.format === 1
          ? 'Letters ' + lettersText(0) + ' — ' + lettersText(1) + ' · ' + slotName(G.cur) + ' to shoot.'
          : slotName(0) + ' ' + G.players[0].score + ' — ' + G.players[1].score + ' ' + slotName(1) +
            ' · shot ' + Math.min(G.round, 10) + ' of 10.';
      showPanel('Paused', 'Free Throw', info, 'Resume', hidePanel, 'Main menu', openMenu, 'pause');
    }
  }

  /* ---------- input ---------- */
  var dragId = null;
  canvas.addEventListener('pointerdown', function (e) {
    if (!playing || !G || panelOpen || paused) return;
    e.preventDefault();
    try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
    if (G.phase === 'replay') { skipReplay(); return; }
    if (!canAim() || dragId !== null) return;
    dragId = e.pointerId;
    var r = canvas.getBoundingClientRect();
    G.aim = { sx: e.clientX - r.left, sy: e.clientY - r.top, cur: null };
    G.kbShown = false;
  });
  canvas.addEventListener('pointermove', function (e) {
    if (!G || !playing || dragId !== e.pointerId || !G.aim) return;
    var r = canvas.getBoundingClientRect();
    G.aim.cur = { x: e.clientX - r.left, y: e.clientY - r.top };
  });
  function pointerEnd(e, cancelled) {
    if (dragId !== e.pointerId) return;
    dragId = null;
    if (!G || !G.aim) return;
    var aim = G.aim;
    if (!cancelled && aim.cur && canAim() &&
        Math.hypot(aim.cur.x - aim.sx, aim.cur.y - aim.sy) > 12) {
      var vel = aimVel();
      G.aim = null;
      shoot(vel.vx, vel.vy);
    } else G.aim = null;
  }
  canvas.addEventListener('pointerup', function (e) { pointerEnd(e, false); });
  canvas.addEventListener('pointercancel', function (e) { pointerEnd(e, true); });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && fsElement()) return; /* Esc exits fullscreen, no pause */
    if (e.key === 'Escape' || e.key.toLowerCase() === 'p') {
      if (panelOpen && panelKind === 'pause') { hidePanel(); e.preventDefault(); return; }
      if (playing && !panelOpen) { pauseGame(); e.preventDefault(); }
      return;
    }
    if (!canAim() || e.repeat) return;
    var used = true;
    if (e.key === 'ArrowLeft') G.kb.vx -= 18;
    else if (e.key === 'ArrowRight') G.kb.vx += 18;
    else if (e.key === 'ArrowUp') G.kb.vy -= 18;
    else if (e.key === 'ArrowDown') G.kb.vy += 18;
    else if (e.key === ' ' || e.key === 'Enter') { shoot(G.kb.vx, G.kb.vy); }
    else used = false;
    if (used) {
      G.kb.vx = clamp(G.kb.vx, -200, 1050);
      G.kb.vy = clamp(G.kb.vy, -1050, 400);
      if (e.key.indexOf('Arrow') === 0) G.kbShown = true;
      e.preventDefault();
    }
  });

  function segGroup(selector, attr, current, apply) {
    document.querySelectorAll(selector).forEach(function (b) {
      var val = +b.dataset[attr];
      b.setAttribute('aria-pressed', String(val === current));
      b.classList.toggle('on', val === current);
      b.addEventListener('click', function () {
        apply(val); sClick();
        document.querySelectorAll(selector).forEach(function (x) {
          var xv = +x.dataset[attr];
          x.classList.toggle('on', xv === val);
          x.setAttribute('aria-pressed', String(xv === val));
        });
        b.blur();
      });
    });
  }
  segGroup('.seg-btn.lvl', 'level', level, function (v) { level = v; store('level', v); });
  segGroup('.seg-btn.fmt', 'format', format, function (v) { format = v; store('format', v); });
  document.getElementById('btn-cpu').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); startLocal('cpu'); });
  document.getElementById('btn-duo').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); startLocal('duo'); });
  document.getElementById('btn-solo').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); startLocal('solo'); });
  document.getElementById('btn-online').addEventListener('click', function (e) {
    e.currentTarget.blur(); sClick();
    if (!window.PewPlayLobby) return;
    window.PewPlayLobby.open({ game: GAME_ID, max: 2, title: 'Play online', gameTitle: 'Free Throw', onReady: startOnline, onCancel: openMenu });
  });
  document.getElementById('btn-pause').addEventListener('click', function (e) { e.currentTarget.blur(); pauseGame(); });
  var soundBtn = document.getElementById('btn-sound');
  function syncSound() {
    soundBtn.setAttribute('aria-pressed', String(!muted));
    soundBtn.setAttribute('aria-label', muted ? 'Sound off' : 'Sound on');
  }
  soundBtn.addEventListener('click', function (e) {
    e.currentTarget.blur(); muted = !muted; store('muted', muted); syncSound();
    if (!muted) sClick();
  });
  syncSound(); updateRecord();

  /* fullscreen: red button inside the game, also in the menu.
     iPhone Safari has no element fullscreen: button hidden.
     If the request is refused (iframe without allowfullscreen) it hides. */
  function fsElement() { return document.fullscreenElement || document.webkitFullscreenElement || null; }
  function fsSupported() {
    var el = document.documentElement;
    return !!((document.fullscreenEnabled || document.webkitFullscreenEnabled) &&
              (el.requestFullscreen || el.webkitRequestFullscreen));
  }
  function syncFs() { btnFs.setAttribute('aria-label', fsElement() ? 'Exit fullscreen' : 'Enter fullscreen'); }
  if (!fsSupported()) btnFs.classList.add('hidden');
  document.addEventListener('fullscreenchange', syncFs);
  document.addEventListener('webkitfullscreenchange', syncFs);
  btnFs.addEventListener('click', function (e) {
    e.currentTarget.blur();
    try {
      var pr;
      if (fsElement()) pr = document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen();
      else {
        var el = document.documentElement;
        pr = el.requestFullscreen ? el.requestFullscreen() : el.webkitRequestFullscreen();
      }
      if (pr && pr.catch) pr.catch(function () { btnFs.classList.add('hidden'); });
    } catch (err) { btnFs.classList.add('hidden'); }
  });
  [btnFs, btnPause, soundBtn].forEach(function (b) {
    b.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
  });

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      hiddenSince = performance.now();
      if (playing && kind !== 'online' && !panelOpen && !(G && G.over)) pauseGame();
    } else hiddenSince = 0;
  });
  window.addEventListener('pagehide', leaveOnline);

  /* ---------- update loop ---------- */
  function stepLive(dt) {
    G.acc += dt;
    var guard = 0;
    while (G.acc >= STEP && guard++ < 40) {
      G.acc -= STEP;
      var ev = {};
      stepBall(G.ball, ev);
      if (ev.rim) sRim(ev.rim);
      if (ev.board) sBoard();
      if (ev.floor) sBounce();
    }
  }
  function update(dt) {
    if (!G) return;
    G.time += dt;
    G.bannerT -= dt;
    G.net = Math.max(0, G.net - dt * 2.5);
    G.msgs.forEach(function (m) { m.t += dt; });
    G.msgs = G.msgs.filter(function (m) { return m.t < 1.2; });
    G.fx.forEach(function (f) { f.age += dt; f.x += f.vx * dt; f.y += f.vy * dt; f.vy += 500 * dt; });
    G.fx = G.fx.filter(function (f) { return f.age < 0.9; });
    if (kind === 'solo' && !G.over && (G.phase === 'aim' || G.phase === 'fly')) {
      G.timeLeft -= dt;
      if (G.timeLeft <= 0 && G.phase === 'aim') { G.timeLeft = 0; finishMatch(); return; }
      if (G.timeLeft < 0) G.timeLeft = 0;
    }
    if (G.phase === 'fly') {
      stepLive(dt);
      if (ballDone(G.ball)) resolveShot();
      return;
    }
    if (G.phase === 'replay' && G.replay) {
      var rp = G.replay;
      if (!rp.launched) {
        rp.t -= dt;
        if (rp.t <= 0) {
          rp.launched = true;
          G.ball.vx = rp.lt.shot.vx; G.ball.vy = rp.lt.shot.vy; G.ball.flying = true;
          sShoot();
        }
      } else {
        stepLive(dt);
        if (ballDone(G.ball)) finishReplay();
      }
      return;
    }
    if (G.phase === 'wait') {
      stepLive(dt);
      G.waitT -= dt;
      if (G.waitT <= 0) advance();
      return;
    }
    if (G.over) return;
    if (G.phase === 'aim' && isCpuTurn()) {
      G.cpuT -= dt;
      if (G.cpuT <= 0) cpuShoot();
    }
  }
  var last = performance.now();
  function frame(now) {
    requestAnimationFrame(frame);
    var dt = Math.min(0.05, (now - last) / 1000); last = now;
    if (playing && (!paused || kind === 'online') && (!panelOpen || kind === 'online')) update(dt);
    if (kind === 'online' && room && playing) {
      pingT -= dt;
      if (pingT <= 0) {
        pingT = 2;
        if (room.netStats) room.netStats().then(function (st) {
          pingMs = st && st.rtt != null ? st.rtt : null;
        }).catch(function () { pingMs = null; });
      }
      beatTimer -= dt;
      if (beatTimer <= 0) { beatTimer = 2; try { room.setMine({ t: Date.now() }); } catch (e) {} }
      var silent = (now - lastPeerSeen) / 1000;
      if (silent > 30 && G && !G.over) { leftAlone('Your rival lost the connection or closed the game.'); lastPeerSeen = now; }
      else if (silent > 9 && !panelOpen && G && !G.over && !waitingShown) {
        waitingShown = true;
        showPanel('Online', 'Waiting…', 'Waiting for your rival…', 'Keep waiting', hidePanel, 'Leave game', openMenu, 'waiting');
      }
      if (silent <= 9) waitingShown = false;
      if (hiddenSince && now - hiddenSince > 15000) openMenu();
    }
    draw();
  }

  /* Screenshot/test hook: arrange(n) puts a live scene on screen
     (0 cpu shootout aim, 1 duo H-O-R-S-E, 2 solo swish). */
  function arrange(n) {
    playing = true; paused = false;
    startEl.classList.add('hidden');
    syncHud();
    hidePanel();
    layout();
    if (n === 2) {
      kind = 'solo';
      newMatch(0, 0, 0);
      G.players[0].score = 31; G.players[0].made = 12; G.players[0].shots = 15; G.players[0].streak = 5;
      G.timeLeft = 17;
      G.spotX = 246; resetBall();
      G.ball.x = 646; G.ball.y = RIM.y + 18; G.ball.flying = false; G.ball.scored = true;
      G.phase = 'wait'; G.waitT = 99; G.net = 0.8;
      G.msgs = [{ t: 0.15, text: 'SWISH! +5', col: '#ffd23f' }];
      burst(650, RIM.y + 30, ['#ffd23f', '#ffffff', '#ff8a3d'], 26);
    } else if (n === 1) {
      kind = 'duo';
      newMatch(0, 1, 4242);
      G.players[0].letters = 2; G.players[0].made = 5; G.players[0].shots = 9;
      G.players[1].letters = 1; G.players[1].made = 4; G.players[1].shots = 8;
      G.setter = 0; G.stage = 'match'; G.cur = 1; G.spotIdx = 6; G.spotX = 238;
      resetBall();
      G.phase = 'aim';
      say('Player 2 must match!', '#c24e1d', 2);
    } else {
      kind = 'cpu';
      newMatch(0, 0, 4242);
      G.players[0].score = 14; G.players[0].made = 6; G.players[0].shots = 7;
      G.players[1].score = 12; G.players[1].made = 5; G.players[1].shots = 7;
      G.round = 8; G.spotIdx = 7; G.spotX = 380; G.cur = 0; G.turnInRound = 1;
      resetBall();
      G.phase = 'aim';
      var pv = perfectVel(G.spotX);
      G.aim = { sx: 300, sy: 420, cur: { x: 300 - pv.vx / 4.4 * v.s, y: 420 - pv.vy / 4.4 * v.s } };
    }
    draw();
  }
  window.__freeThrow = {
    arrange: arrange,
    state: function () {
      return G ? {
        kind: kind, format: G.format, phase: G.phase, cur: G.cur, first: G.first,
        round: G.round, spotX: G.spotX, stage: G.stage, setter: G.setter,
        players: playersCopy(), over: G.over, winner: G.winner,
        turnNo: G.turnNo, matchId: G.matchId, timeLeft: G.timeLeft,
        ball: { x: G.ball.x, y: G.ball.y, flying: G.ball.flying, scored: G.ball.scored },
        panel: panelKind, mySlot: mySlot, level: level
      } : null;
    },
    shootNow: function (vx, vy) { return canAim() ? shoot(vx, vy) : false; },
    cpuShootNow: function () {
      if (!G || G.phase !== 'aim' || !isCpuTurn()) return false;
      cpuShoot(); return true;
    },
    fastForward: function () {
      var guard = 0;
      while (G && guard++ < 6000 &&
             (G.phase === 'fly' || G.phase === 'wait' || G.phase === 'replay' ||
              (G.phase === 'aim' && isCpuTurn()))) {
        update(0.05);
      }
      return guard;
    },
    simulate: simulateShot,
    perfectVel: perfectVel,
    cpuVel: cpuVel,
    setLevel: function (v) { level = v; },
    debugPing: function (ms) { pingMs = ms; syncHud(); },
    setFormat: function (v) { format = v; },
    debugSet: function (o) {
      if (!G) return;
      if (o.score) { G.players[0].score = o.score[0]; if (o.score[1] !== undefined) G.players[1].score = o.score[1]; }
      if (o.letters) { G.players[0].letters = o.letters[0]; if (o.letters[1] !== undefined) G.players[1].letters = o.letters[1]; }
      if (o.cur !== undefined) G.cur = o.cur;
      if (o.round !== undefined) G.round = o.round;
      if (o.turnInRound !== undefined) G.turnInRound = o.turnInRound;
      if (o.stage) G.stage = o.stage;
      if (o.setter !== undefined) G.setter = o.setter;
      if (o.spotX !== undefined) G.spotX = o.spotX;
      if (o.timeLeft !== undefined) G.timeLeft = o.timeLeft;
      resetBall();
      G.phase = 'aim'; G.cpuT = 99; G.over = false; G.winner = -1;
    }
  };

  resize();
  kind = 'cpu';
  newMatch(0, format, 4242);
  playing = false;
  G.players[0].score = 14; G.players[1].score = 12;
  G.round = 8; G.spotX = 380; resetBall();
  requestAnimationFrame(frame);
})();

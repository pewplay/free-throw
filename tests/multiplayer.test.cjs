// Automated multiplayer test (two simulated remote users, relay path).
// Run: node tests/multiplayer.test.cjs [--delay ms] [--jitter ms] [--duplicate 0..1] [--seed n]
// See tests/README.md.
// free-throw online relay, finto Firebase semantica RTDB vera, diretto off.
// Shootout completo + rivincita doppio consenso (ospite accetta e tira per primo) giocata fino in fondo.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), http = require('http');
const root = path.join(__dirname, '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]); if (p === '/') p = '/index.html';
  fs.readFile(path.join(root, p), (e, d) => { if (e) { res.writeHead(404); res.end(); } else { res.writeHead(200, { 'Content-Type': types[path.extname(p)] || 'text/plain' }); res.end(d); } });
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
const logs = [];

(async () => {
  await new Promise(r => server.listen(0, r));
  const url = 'http://127.0.0.1:' + server.address().port + '/index.html';
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 700, height: 640 }, reducedMotion: 'reduce' });
  const fake = fs.readFileSync(path.join(__dirname, 'fake-firebase.js'), 'utf8');
  await ctx.addInitScript(() => {
    delete window.RTCPeerConnection;
    try { localStorage.setItem('free-throw:muted', 'true'); localStorage.setItem('free-throw:format', '0'); } catch (e) {}
  });
  const __arg=(n,d)=>{const i=process.argv.indexOf('--'+n);return i>=0?+process.argv[i+1]:d;};
  await ctx.addInitScript(o=>{window.__FAKE_FB__=o;},{delay:__arg('delay',0),jitter:__arg('jitter',0),duplicate:__arg('duplicate',0),seed:__arg('seed',12345)});
  await ctx.route('https://www.gstatic.com/firebasejs/**', r => r.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' }, body: fake }));
  async function mkPage(name) {
    const p = await ctx.newPage();
    p.on('console', m => { if ((m.type() === 'error' || m.type() === 'warning') && !/AudioContext/.test(m.text())) logs.push(name + ' console.' + m.type() + ': ' + m.text()); });
    p.on('pageerror', e => logs.push(name + ' PAGEERROR: ' + e.message + (e.stack ? ' | ' + e.stack.split('\n').slice(0, 3).join(' ') : '')));
    await p.goto(url);
    return p;
  }
  const host = await mkPage('HOST'), guest = await mkPage('GUEST');
  await sleep(500);
  await host.click('#btn-online');
  await host.waitForSelector('.ppl-btn.primary', { timeout: 20000 });
  await host.click('.ppl-btn.primary');
  await host.waitForSelector('.ppl-code', { timeout: 30000 });
  const code = (await host.$eval('.ppl-code', e => e.textContent)).trim();
  console.log('CODE', code);
  await guest.click('#btn-online');
  await guest.waitForSelector('.ppl-box .ppl-btn', { timeout: 20000 });
  const btns = await guest.$$('.ppl-box .ppl-btn');
  await btns[1].click();
  await guest.fill('.ppl-input', code);
  await guest.keyboard.press('Enter');
  await sleep(2500);

  const dom = p => p.evaluate(() => ({
    sr: document.getElementById('sr-status').textContent,
    panel: !document.getElementById('overlay').classList.contains('hidden'),
    panelName: document.getElementById('ov-name').textContent,
    panelText: document.getElementById('ov-text').textContent,
    panelPrimary: document.getElementById('ov-primary').textContent,
    st: window.__freeThrow ? window.__freeThrow.state() : null,
  }));
  console.log('join HOST', JSON.stringify(await dom(host)));
  console.log('join GUEST', JSON.stringify(await dom(guest)));
  console.log('errors at join', logs.length); logs.slice(0, 5).forEach(l => console.log(l));

  async function shoot(p, isGuest, round) {
    return p.evaluate(({ isGuest, round }) => {
      const ft = window.__freeThrow, st = ft.state();
      if (isGuest && round % 2 === 1) return ft.shootNow(120, -300); // weak miss on odd rounds
      const pv = ft.perfectVel(st.spotX);
      return ft.shootNow(pv.vx, pv.vy);
    }, { isGuest, round });
  }

  async function playMatch(label, timeoutMs) {
    const t0 = Date.now();
    let shots = 0, failedAim = 0, firstShooter = null;
    while (Date.now() - t0 < timeoutMs) {
      await host.evaluate(() => window.__freeThrow.fastForward()).catch(() => {});
      await guest.evaluate(() => window.__freeThrow.fastForward()).catch(() => {});
      const h = await dom(host), g = await dom(guest);
      if (h.st && g.st && h.st.over && g.st.over && h.panel && g.panel) {
        console.log(label, 'ms', Date.now() - t0, 'shots', shots, 'firstShooter slot', firstShooter, 'failedAim', failedAim);
        console.log(label, 'HOST', JSON.stringify(h));
        console.log(label, 'GUEST', JSON.stringify(g));
        return { h, g, shots, firstShooter, failedAim };
      }
      const hAim = h.st && !h.st.over && h.st.phase === 'aim' && h.st.cur === h.st.mySlot && !h.panel;
      const gAim = g.st && !g.st.over && g.st.phase === 'aim' && g.st.cur === g.st.mySlot && !g.panel;
      if (hAim || gAim) {
        const okShot = hAim ? await shoot(host, false, h.st.round) : await shoot(guest, true, g.st.round);
        if (okShot) {
          if (firstShooter === null) firstShooter = hAim ? 0 : 1;
          shots++; failedAim = 0;
          if (shots % 10 === 0) console.log(label, 'shot', shots, 'HOST sr:', h.sr, '|| GUEST sr:', g.sr, 'errors', logs.length);
        } else {
          failedAim++;
          if (failedAim > 20) { console.log(label, 'STUCK: aim but shootNow false x', failedAim, JSON.stringify(h), JSON.stringify(g)); return null; }
        }
      }
      await sleep(250);
    }
    console.log(label, 'TIMEOUT shots', shots, JSON.stringify(await dom(host)), JSON.stringify(await dom(guest)));
    return null;
  }

  const m1 = await playMatch('match1', 300000);
  let m2 = null, rematchStarted = false;
  if (m1) {
    await guest.click('#ov-primary'); // guest accepts first
    await sleep(800);
    const gWait = await dom(guest);
    console.log('rematch guest waiting panel:', gWait.panel, '|', gWait.panelName, '|', gWait.st && gWait.st.panel);
    await host.click('#ov-primary');
    for (let i = 0; i < 80 && !rematchStarted; i++) {
      const h = await dom(host), g = await dom(guest);
      rematchStarted = !h.panel && !g.panel && g.st && g.st.matchId === 2 && g.st.cur === 1
        && g.st.phase === 'aim' && g.st.players[0].score === 0 && g.st.players[1].score === 0;
      if (!rematchStarted) await sleep(300);
    }
    console.log('rematch started (match2, 0-0, guest aim first):', rematchStarted,
      JSON.stringify(await dom(host)), JSON.stringify(await dom(guest)));
    if (rematchStarted) m2 = await playMatch('match2', 300000);
  }

  const mirrored = m => m && JSON.stringify(m.h.st.players) === JSON.stringify(m.g.st.players)
    && m.h.st.winner === m.g.st.winner && m.h.st.round === m.g.st.round;
  const ok = !!(m1 && m2 && rematchStarted && mirrored(m1) && mirrored(m2)
    && m1.firstShooter === 0 && m2.firstShooter === 1 && m1.shots >= 20 && m2.shots >= 20);
  console.log('mirrored complete:', ok,
    'm1 players', m1 && JSON.stringify(m1.h.st.players), 'winner', m1 && m1.h.st.winner,
    'm2 players', m2 && JSON.stringify(m2.h.st.players), 'winner', m2 && m2.h.st.winner);
  console.log('ERRORS', logs.length);
  logs.slice(0, 20).forEach(l => console.log(l));
  await browser.close();
  server.close();
  process.exit(ok && logs.length === 0 ? 0 : 1);
})().catch(e => { console.error('FATAL', e); logs.slice(0, 20).forEach(l => console.log(l)); process.exit(2); });

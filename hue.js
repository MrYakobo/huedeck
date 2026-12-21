#!/usr/bin/env node
// Liten Hue-styrning som webbsida. Kör: node hue.js   (Node 18 eller nyare, inga paket behövs)
// Öppna sedan http://localhost:8080 på Macen, eller adressen som skrivs ut från telefonen på samma wifi.
// Bryggans IP och nyckel sparas i hue-config.json bredvid skriptet.
// Vill du ange bryggans IP själv: HUE_IP=192.168.1.23 node hue.js

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');

const PORT = Number(process.env.PORT) || 8080;
const CONFIG = path.join(__dirname, 'hue-config.json');

let config = {};
try { config = JSON.parse(fs.readFileSync(CONFIG, 'utf8')); } catch {}
if (process.env.HUE_IP) config.ip = process.env.HUE_IP;

function save() {
  fs.writeFileSync(CONFIG, JSON.stringify(config, null, 2));
}

// Anrop till bryggan. Bryggan har ett självsignerat certifikat, därför rejectUnauthorized: false.
function bridge(method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = https.request({
      host: config.ip,
      port: 443,
      path: p,
      method,
      rejectUnauthorized: false,
      timeout: 5000,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {},
    }, res => {
      let buf = '';
      res.on('data', c => (buf += c));
      res.on('end', () => {
        try { resolve(JSON.parse(buf)); } catch { reject(new Error('Konstigt svar från bryggan')); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('Bryggan svarar inte på ' + config.ip)));
    req.on('error', e => reject(e.message.includes('Bryggan') ? e : new Error('Når inte bryggan: ' + e.message)));
    if (data) req.write(data);
    req.end();
  });
}

async function discover() {
  const res = await fetch('https://discovery.meethue.com');
  const list = await res.json().catch(() => null);
  if (!Array.isArray(list) || !list.length) {
    throw new Error('Hittade ingen brygga automatiskt. Starta med HUE_IP=bryggans-ip node hue.js');
  }
  return list[0].internalipaddress;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let buf = '';
    req.on('data', c => {
      buf += c;
      if (buf.length > 10000) req.destroy();
    });
    req.on('end', () => {
      try { resolve(buf ? JSON.parse(buf) : {}); } catch { reject(new Error('Ogiltig JSON')); }
    });
    req.on('error', reject);
  });
}

function firstError(r) {
  const hit = Array.isArray(r) && r.find(x => x && x.error);
  return hit ? hit.error : null;
}

const server = http.createServer(async (req, res) => {
  const send = (code, obj) => {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(obj));
  };

  try {
    const url = new URL(req.url, 'http://localhost');

    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(PAGE);
    }

    if (req.method === 'GET' && url.pathname === '/api/status') {
      return send(200, { paired: Boolean(config.ip && config.username), ip: config.ip || null });
    }

    if (req.method === 'POST' && url.pathname === '/api/pair') {
      if (!config.ip) { config.ip = await discover(); save(); }
      const device = (os.hostname().replace(/[^\w-]/g, '') || 'mac').slice(0, 19);
      const r = await bridge('POST', '/api', { devicetype: 'hemma#' + device });
      const ok = Array.isArray(r) && r[0] && r[0].success;
      if (ok && ok.username) {
        config.username = ok.username;
        save();
        return send(200, { ok: true });
      }
      const err = firstError(r);
      if (err && err.type === 101) {
        return send(400, { error: 'Knappen på bryggan är inte tryckt. Tryck på den och klicka Koppla inom 30 sekunder.' });
      }
      return send(500, { error: (err && err.description) || 'Kopplingen misslyckades' });
    }

    if (!config.ip || !config.username) return send(400, { error: 'Bryggan är inte kopplad än' });
    const base = '/api/' + config.username;

    if (req.method === 'GET' && url.pathname === '/api/state') {
      const [groups, lights, scenes] = await Promise.all(
        ['groups', 'lights', 'scenes'].map(k => bridge('GET', `${base}/${k}`))
      );
      const err = firstError(groups);
      if (err && err.type === 1) {
        delete config.username;
        save();
        return send(401, { error: 'Kopplingen gäller inte längre. Ladda om sidan och koppla igen.' });
      }
      if (err) return send(502, { error: err.description });
      return send(200, { groups, lights, scenes });
    }

    // Snabbknappar för Genvägar: GET /scen/sova  eller  /scen/sova?rum=Barnrummet
    // Svarar med vanlig text så att det blir läsbart i Genvägar.
    if (req.method === 'GET' && (url.pathname === '/scener' || url.pathname.startsWith('/scen/'))) {
      const text = (code, s) => {
        res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(s + '\n');
      };
      const norm = s => String(s || '').trim().toLowerCase();
      const [groups, scenes] = await Promise.all([bridge('GET', `${base}/groups`), bridge('GET', `${base}/scenes`)]);
      const err = firstError(groups) || firstError(scenes);
      if (err) return text(502, 'Fel från bryggan: ' + err.description);

      const list = Object.entries(scenes)
        .filter(([, s]) => !s.recycle)
        .map(([id, s]) => ({ id, name: s.name, group: s.group || '0', room: (groups[s.group] || {}).name || 'Hela hemmet' }));

      if (url.pathname === '/scener') {
        const rows = list.sort((a, b) => a.room.localeCompare(b.room, 'sv') || a.name.localeCompare(b.name, 'sv'))
          .map(s => `${s.room}: ${s.name}`);
        return text(200, rows.join('\n') || 'Inga scener hittades');
      }

      const wanted = norm(decodeURIComponent(url.pathname.slice('/scen/'.length)));
      const room = norm(url.searchParams.get('rum'));
      let hits = list.filter(s => norm(s.name) === wanted);
      if (room) hits = hits.filter(s => norm(s.room) === room);

      if (!hits.length) return text(404, `Hittade ingen scen som heter "${wanted}"${room ? ' i ' + room : ''}. Se /scener för alla namn.`);
      if (hits.length > 1) {
        return text(409, `Det finns flera scener som heter "${wanted}". Lägg till ?rum= med något av: ${hits.map(h => h.room).join(', ')}`);
      }

      const s = hits[0];
      const r = await bridge('PUT', `${base}/groups/${s.group}/action`, { scene: s.id });
      const putErr = firstError(r);
      if (putErr) return text(502, 'Fel från bryggan: ' + putErr.description);
      return text(200, `${s.name} – ${s.room}`);
    }

    const m = url.pathname.match(/^\/api\/(groups|lights)\/(\d+)$/);
    if (req.method === 'PUT' && m) {
      const body = await readBody(req);
      const sub = m[1] === 'groups' ? 'action' : 'state';
      const r = await bridge('PUT', `${base}/${m[1]}/${m[2]}/${sub}`, body);
      const err = firstError(r);
      if (err) return send(400, { error: err.description });
      return send(200, { ok: true });
    }

    send(404, { error: 'Finns inte' });
  } catch (e) {
    send(502, { error: e.message });
  }
});

// ---------- Webbsidan ----------

// Körs i webbläsaren. Skrivs som vanlig funktion och bäddas in i sidan nedan.
function client() {
  const $ = s => document.querySelector(s);
  const app = $('#app');
  const msg = $('#msg');
  let state = null;
  let timer = null;
  let briTimer = null;

  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const setMsg = t => { msg.textContent = t || ''; msg.hidden = !t; };

  async function api(method, url, body) {
    const r = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Något gick fel');
    return j;
  }

  async function start() {
    try {
      const s = await api('GET', '/api/status');
      if (!s.paired) return renderPair(s);
      $('#allOff').hidden = false;
      await refresh();
      if (!timer) timer = setInterval(refresh, 4000);
    } catch (e) {
      setMsg(e.message);
    }
  }

  function renderPair(s) {
    $('#allOff').hidden = true;
    app.innerHTML = `
      <section class="card pair">
        <h2>Koppla bryggan</h2>
        <ol>
          <li>Tryck på den runda knappen ovanpå Hue-bryggan.</li>
          <li>Klicka på Koppla inom 30 sekunder.</li>
        </ol>
        <button id="pairBtn" class="primary">Koppla</button>
        <p class="hint">${s.ip ? 'Brygga: ' + esc(s.ip) : 'Bryggan letas upp automatiskt.'}</p>
      </section>`;
    $('#pairBtn').onclick = async () => {
      setMsg('Kopplar...');
      try {
        await api('POST', '/api/pair');
        setMsg('');
        start();
      } catch (e) {
        setMsg(e.message);
      }
    };
  }

  async function refresh() {
    // Rita inte om medan någon drar i en reglage
    if (document.activeElement && document.activeElement.type === 'range') return;
    try {
      state = await api('GET', '/api/state');
      render();
      setMsg('');
    } catch (e) {
      setMsg(e.message);
      if (/koppla igen/.test(e.message)) start();
    }
  }

  function render() {
    const { groups, lights, scenes } = state;
    const open = new Set([...app.querySelectorAll('details[open]')].map(d => d.dataset.d));

    const scenesByGroup = {};
    for (const [id, sc] of Object.entries(scenes || {})) {
      if (sc.type !== 'GroupScene' || sc.recycle) continue;
      (scenesByGroup[sc.group] = scenesByGroup[sc.group] || []).push({ id, name: sc.name });
    }

    const rooms = Object.entries(groups || {})
      .filter(([, g]) => g.type === 'Room' || g.type === 'Zone')
      .sort((a, b) => {
        if (a[1].type !== b[1].type) return a[1].type === 'Room' ? -1 : 1;
        return a[1].name.localeCompare(b[1].name, 'sv');
      });

    if (!rooms.length) {
      app.innerHTML = '<p class="hint">Inga rum hittades på bryggan.</p>';
      return;
    }

    app.innerHTML = rooms.map(([id, g]) => {
      const on = g.state && g.state.any_on;
      const bri = (g.action && g.action.bri) || 254;
      const ls = g.lights.map(lid => [lid, lights[lid]]).filter(([, l]) => l);
      const lit = ls.filter(([, l]) => l.state.on).length;
      const sc = (scenesByGroup[id] || []).sort((a, b) => a.name.localeCompare(b.name, 'sv'));

      return `
        <section class="card ${on ? 'on' : ''}">
          <header>
            <div>
              <h2>${esc(g.name)}</h2>
              <span class="sub">${g.type === 'Zone' ? 'Zon' : 'Rum'} · ${lit} av ${ls.length} tända</span>
            </div>
            <label class="switch" aria-label="Tänd eller släck ${esc(g.name)}">
              <input type="checkbox" data-group="${id}" ${on ? 'checked' : ''}><span></span>
            </label>
          </header>
          <input type="range" min="1" max="254" value="${bri}" data-bri="${id}" aria-label="Ljusstyrka ${esc(g.name)}">
          ${sc.length ? `<div class="scenes">${sc.map(s => `<button data-scene="${s.id}" data-sg="${id}">${esc(s.name)}</button>`).join('')}</div>` : ''}
          <details data-d="${id}" ${open.has(id) ? 'open' : ''}>
            <summary>Lampor</summary>
            ${ls.map(([lid, l]) => {
              const gone = l.state.reachable === false;
              return `
                <div class="light ${gone ? 'gone' : ''}">
                  <span>${esc(l.name)}${gone ? ' <em>nås ej</em>' : ''}</span>
                  <label class="switch small" aria-label="Tänd eller släck ${esc(l.name)}">
                    <input type="checkbox" data-light="${lid}" ${l.state.on ? 'checked' : ''}><span></span>
                  </label>
                </div>`;
            }).join('')}
          </details>
        </section>`;
    }).join('');
  }

  app.addEventListener('change', async e => {
    const t = e.target;
    try {
      if (t.dataset.group) await api('PUT', '/api/groups/' + t.dataset.group, { on: t.checked });
      else if (t.dataset.light) await api('PUT', '/api/lights/' + t.dataset.light, { on: t.checked });
      else if (t.dataset.bri) await api('PUT', '/api/groups/' + t.dataset.bri, { on: true, bri: Number(t.value) });
      else return;
      t.blur();
      refresh();
    } catch (err) {
      setMsg(err.message);
    }
  });

  app.addEventListener('input', e => {
    const t = e.target;
    if (!t.dataset.bri) return;
    clearTimeout(briTimer);
    briTimer = setTimeout(() => {
      api('PUT', '/api/groups/' + t.dataset.bri, { on: true, bri: Number(t.value) }).catch(err => setMsg(err.message));
    }, 300);
  });

  app.addEventListener('click', async e => {
    const b = e.target.closest('[data-scene]');
    if (!b) return;
    try {
      await api('PUT', '/api/groups/' + b.dataset.sg, { scene: b.dataset.scene });
      refresh();
    } catch (err) {
      setMsg(err.message);
    }
  });

  $('#allOff').onclick = async () => {
    try {
      await api('PUT', '/api/groups/0', { on: false });
      refresh();
    } catch (err) {
      setMsg(err.message);
    }
  };

  start();
}

const PAGE = `<!DOCTYPE html>
<html lang="sv">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#151517">
<title>Ljus</title>
<style>
  :root {
    --bg: #151517; --card: #1f1f23; --line: #2c2c32; --text: #ececef; --sub: #9a9aa3;
    --accent: #f2b45a; --glow: rgba(242, 180, 90, .14);
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; background: var(--bg); color: var(--text);
    font: 16px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
    -webkit-tap-highlight-color: transparent;
  }
  .top {
    position: sticky; top: 0; z-index: 2; display: flex; align-items: center; justify-content: space-between;
    padding: 18px 20px 14px; background: linear-gradient(var(--bg) 70%, transparent);
  }
  h1 { margin: 0; font-size: 28px; font-weight: 700; letter-spacing: -.02em; }
  main { max-width: 720px; margin: 0 auto; padding: 0 16px 40px; display: grid; gap: 12px; }
  @media (min-width: 760px) { main { grid-template-columns: 1fr 1fr; } }
  .card {
    background: var(--card); border: 1px solid var(--line); border-radius: 18px; padding: 16px;
    transition: border-color .2s, box-shadow .2s;
  }
  .card.on { border-color: rgba(242, 180, 90, .45); box-shadow: 0 0 0 4px var(--glow); }
  header { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
  h2 { margin: 0; font-size: 18px; font-weight: 600; }
  .sub { color: var(--sub); font-size: 13px; }
  input[type=range] { width: 100%; margin: 16px 0 4px; accent-color: var(--accent); height: 28px; }
  .scenes { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
  button {
    font: inherit; color: var(--text); background: #2a2a30; border: 1px solid var(--line);
    border-radius: 999px; padding: 7px 14px; font-size: 14px; cursor: pointer;
  }
  button:active { transform: scale(.97); }
  button.primary { background: var(--accent); color: #1a1205; border: 0; font-weight: 600; padding: 10px 22px; }
  details { margin-top: 12px; border-top: 1px solid var(--line); padding-top: 10px; }
  summary { color: var(--sub); font-size: 14px; cursor: pointer; }
  .light { display: flex; align-items: center; justify-content: space-between; padding: 8px 0; font-size: 15px; }
  .light.gone { opacity: .45; }
  .light em { font-style: normal; font-size: 12px; color: var(--sub); margin-left: 6px; }
  .switch { position: relative; width: 50px; height: 30px; flex: none; }
  .switch input { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: pointer; z-index: 1; }
  .switch span { position: absolute; inset: 0; background: #3a3a41; border-radius: 999px; transition: background .2s; }
  .switch span::after {
    content: ""; position: absolute; top: 3px; left: 3px; width: 24px; height: 24px;
    border-radius: 50%; background: #fff; transition: transform .2s;
  }
  .switch input:checked + span { background: var(--accent); }
  .switch input:checked + span::after { transform: translateX(20px); }
  .switch.small { width: 40px; height: 24px; }
  .switch.small span::after { width: 18px; height: 18px; }
  .switch.small input:checked + span::after { transform: translateX(16px); }
  .pair ol { padding-left: 20px; color: var(--sub); }
  .hint { color: var(--sub); font-size: 13px; }
  #msg {
    position: fixed; left: 50%; bottom: 20px; transform: translateX(-50%); max-width: 90vw;
    background: #3a2a2a; color: #ffd9d4; border-radius: 12px; padding: 10px 16px; font-size: 14px;
  }
</style>
</head>
<body>
  <div class="top">
    <h1>Ljus</h1>
    <button id="allOff" hidden>Släck allt</button>
  </div>
  <main id="app"><p class="hint">Laddar...</p></main>
  <div id="msg" hidden></div>
  <script>(${client.toString()})();</script>
</body>
</html>`;

server.listen(PORT, '0.0.0.0', () => {
  const ips = Object.values(os.networkInterfaces())
    .flat()
    .filter(i => i && (i.family === 'IPv4' || i.family === 4) && !i.internal)
    .map(i => i.address);
  console.log('Hue-styrningen körs:');
  console.log(`  http://localhost:${PORT}`);
  ips.forEach(ip => console.log(`  http://${ip}:${PORT}   (från telefonen på samma wifi)`));
  console.log('Avsluta med Ctrl+C.');
});

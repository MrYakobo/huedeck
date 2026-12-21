#!/usr/bin/env node
// HueDeck – lokal styrning av Philips Hue som webbapp.
// Servern: pratar med bryggan och serverar webbappen i public/.
// Kör: node hue.js   (Node 18 eller nyare, inga paket behövs)
// Öppna http://localhost:8080, eller adressen som skrivs ut, från telefonen på samma wifi.
// Bryggans IP och nyckel sparas i hue-config.json, korten i huedeck-data.json.
// Ange bryggans IP själv: HUE_IP=192.168.1.23 node hue.js

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');

const PORT = Number(process.env.PORT) || 8080;

// Demoläge: node hue.js --demo  kör mot en låtsasbrygga med påhittade rum, så att
// appen går att utveckla utan riktig brygga. Korten sparas då i huedeck-demo.json.
const DEMO = process.argv.includes('--demo') || process.env.HUE_DEMO === '1';
const fakeBridge = DEMO ? require('./demo/fake-bridge')() : null;

const CONFIG = path.join(__dirname, 'hue-config.json');
const DATA = path.join(__dirname, DEMO ? 'huedeck-demo.json' : 'huedeck-data.json');

let config = {};
if (DEMO) config = { ip: 'demo', username: 'demo' };
else {
  try { config = JSON.parse(fs.readFileSync(CONFIG, 'utf8')); } catch {}
  if (process.env.HUE_IP) config.ip = process.env.HUE_IP;
}

let data = {};
try { data = JSON.parse(fs.readFileSync(DATA, 'utf8')); } catch {}

const saveConfig = () => { if (!DEMO) fs.writeFileSync(CONFIG, JSON.stringify(config, null, 2)); };
const saveData = () => fs.writeFileSync(DATA, JSON.stringify(data, null, 2));

// Färger som ett kort kan ha. ct = färgtemperatur (vita lampor), hue/sat = färg.
const SWATCHES = [
  { id: 'varm', name: 'Varmvitt', css: '#ffc988', state: { ct: 454 } },
  { id: 'neutral', name: 'Neutralt vitt', css: '#fff0d8', state: { ct: 320 } },
  { id: 'kall', name: 'Kallvitt', css: '#eef3ff', state: { ct: 200 } },
  { id: 'barnsten', name: 'Bärnsten', css: '#ff9a4d', state: { hue: 5500, sat: 230 } },
  { id: 'glod', name: 'Glöd', css: '#ff6a3a', state: { hue: 2800, sat: 254 } },
  { id: 'rod', name: 'Röd', css: '#ff3b30', state: { hue: 0, sat: 254 } },
  { id: 'rosa', name: 'Rosa', css: '#ff6fa8', state: { hue: 58000, sat: 170 } },
  { id: 'lila', name: 'Lila', css: '#a27bff', state: { hue: 50000, sat: 210 } },
  { id: 'bla', name: 'Blå', css: '#5b86ff', state: { hue: 45500, sat: 220 } },
];

// ---------- Bryggan ----------

// Bryggan har ett självsignerat certifikat, därför rejectUnauthorized: false.
function bridge(method, p, body) {
  if (fakeBridge) return fakeBridge(method, p, body);
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = https.request({
      host: config.ip,
      port: 443,
      path: p,
      method,
      rejectUnauthorized: false,
      timeout: 5000,
      headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {},
    }, res => {
      let buf = '';
      res.on('data', c => (buf += c));
      res.on('end', () => {
        try { resolve(JSON.parse(buf)); } catch { reject(new Error('Konstigt svar från bryggan')); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('Bryggan svarar inte på ' + config.ip)));
    req.on('error', e => reject(e.message.includes('Bryggan') ? e : new Error('Når inte bryggan: ' + e.message)));
    if (payload) req.write(payload);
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

function firstError(r) {
  const hit = Array.isArray(r) && r.find(x => x && x.error);
  return hit ? hit.error : null;
}

const base = () => '/api/' + config.username;

// ---------- Kort ----------

const newId = () => Math.random().toString(36).slice(2, 10);
const clamp = (n, lo, hi, d) => (Number.isFinite(+n) ? Math.min(hi, Math.max(lo, Math.round(+n))) : d);

function cleanCard(c) {
  c = c && typeof c === 'object' ? c : {};
  const kind = ['scene', 'color', 'off'].includes(c.kind) ? c.kind : 'color';
  return {
    id: typeof c.id === 'string' && /^[a-z0-9]{1,16}$/.test(c.id) ? c.id : newId(),
    name: String(c.name || 'Kort').slice(0, 40),
    kind,
    group: /^\d{1,4}$/.test(String(c.group)) ? String(c.group) : '0',
    scene: kind === 'scene' ? String(c.scene || '').slice(0, 64) : '',
    bri: clamp(c.bri, 1, 100, 60),
    swatch: SWATCHES.some(s => s.id === c.swatch) ? c.swatch : 'varm',
    icon: typeof c.icon === 'string' && /^[a-z]{1,12}$/.test(c.icon) ? c.icon : '',
  };
}

function seedCards(groups, scenes) {
  const list = Object.entries(scenes)
    .filter(([, s]) => s.type === 'GroupScene' && !s.recycle && groups[s.group])
    .sort((a, b) => groups[a[1].group].name.localeCompare(groups[b[1].group].name, 'sv') || a[1].name.localeCompare(b[1].name, 'sv'))
    .slice(0, 5)
    .map(([id, s]) => cleanCard({ name: s.name, kind: 'scene', group: s.group, scene: id }));
  list.push(cleanCard({ name: 'Släck allt', kind: 'off', group: '0' }));
  return list;
}

async function runCard(card) {
  let body;
  if (card.kind === 'off') body = { on: false };
  else if (card.kind === 'scene') {
    if (!card.scene) throw new Error('Kortet har ingen scen vald');
    body = { scene: card.scene };
  } else {
    const sw = SWATCHES.find(s => s.id === card.swatch) || SWATCHES[0];
    body = { on: true, bri: Math.max(1, Math.round(card.bri * 2.54)), ...sw.state, transitiontime: 4 };
  }
  const r = await bridge('PUT', `${base()}/groups/${card.group}/action`, body);
  const err = firstError(r);
  if (err) throw new Error(err.description);
}

// ---------- Server ----------

// Webbappens filer i public/
const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/icons.js': ['icons.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    let buf = '';
    req.on('data', c => {
      buf += c;
      if (buf.length > 100000) req.destroy();
    });
    req.on('end', () => {
      try { resolve(buf ? JSON.parse(buf) : {}); } catch { reject(new Error('Ogiltig JSON')); }
    });
    req.on('error', reject);
  });
}

function lanIps() {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter(i => i && (i.family === 'IPv4' || i.family === 4) && !i.internal)
    .map(i => i.address);
}

const server = http.createServer(async (req, res) => {
  const send = (code, obj) => {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(obj));
  };
  const text = (code, s) => {
    res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(s + '\n');
  };

  try {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;

    if (req.method === 'GET' && STATIC[p]) {
      const [file, type] = STATIC[p];
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
      return fs.createReadStream(path.join(__dirname, 'public', file)).pipe(res);
    }

    if (req.method === 'GET' && p === '/api/status') {
      return send(200, {
        paired: Boolean(config.ip && config.username), ip: config.ip || null, lan: lanIps(), port: PORT,
        swatches: SWATCHES.map(({ id, name, css }) => ({ id, name, css })),
      });
    }

    if (req.method === 'POST' && p === '/api/pair') {
      if (!config.ip) { config.ip = await discover(); saveConfig(); }
      const device = (os.hostname().replace(/[^\w-]/g, '') || 'mac').slice(0, 19);
      const r = await bridge('POST', '/api', { devicetype: 'huedeck#' + device });
      const ok = Array.isArray(r) && r[0] && r[0].success;
      if (ok && ok.username) {
        config.username = ok.username;
        saveConfig();
        return send(200, { ok: true });
      }
      const err = firstError(r);
      if (err && err.type === 101) {
        return send(400, { error: 'Knappen på bryggan är inte tryckt. Tryck på den och klicka Koppla inom 30 sekunder.' });
      }
      return send(500, { error: (err && err.description) || 'Kopplingen misslyckades' });
    }

    if (!config.ip || !config.username) return send(400, { error: 'Bryggan är inte kopplad än' });

    if (req.method === 'GET' && p === '/api/state') {
      const [groups, lights, scenes, cfg] = await Promise.all(
        ['groups', 'lights', 'scenes', 'config'].map(k => bridge('GET', `${base()}/${k}`))
      );
      const err = firstError(groups);
      if (err && err.type === 1) {
        delete config.username;
        saveConfig();
        return send(401, { error: 'Kopplingen gäller inte längre. Ladda om sidan och koppla igen.' });
      }
      if (err) return send(502, { error: err.description });
      if (!Array.isArray(data.cards)) {
        data.cards = seedCards(groups, scenes);
        saveData();
      }
      return send(200, { name: (cfg && cfg.name) || 'HueDeck', groups, lights, scenes, cards: data.cards, roomOrder: data.rooms || [] });
    }

    if (req.method === 'PUT' && p === '/api/rooms') {
      const body = await readBody(req);
      if (!Array.isArray(body.order)) return send(400, { error: 'order saknas' });
      data.rooms = body.order.map(String).filter(s => /^\d{1,4}$/.test(s)).slice(0, 100);
      saveData();
      return send(200, { order: data.rooms });
    }

    // För Genvägar: GET /rum/<id> tänder rummet om det är släckt, annars släcks det
    let rm = p.match(/^\/rum\/(\d{1,4})$/);
    if (req.method === 'GET' && rm) {
      const g = await bridge('GET', `${base()}/groups/${rm[1]}`);
      const err = firstError(g);
      if (err || !g.name) return text(404, 'Rummet finns inte');
      const on = !(g.state && g.state.any_on);
      const r = await bridge('PUT', `${base()}/groups/${rm[1]}/action`, { on });
      const putErr = firstError(r);
      if (putErr) return text(502, 'Fel från bryggan: ' + putErr.description);
      return text(200, `${g.name} ${on ? 'tänt' : 'släckt'}`);
    }

    if (req.method === 'PUT' && p === '/api/cards') {
      const body = await readBody(req);
      if (!Array.isArray(body.cards)) return send(400, { error: 'cards saknas' });
      data.cards = body.cards.slice(0, 60).map(cleanCard);
      saveData();
      return send(200, { cards: data.cards });
    }

    // Testkör ett kort som inte är sparat än (från redigeraren)
    if (req.method === 'POST' && p === '/api/run') {
      const body = await readBody(req);
      await runCard(cleanCard(body.card));
      return send(200, { ok: true });
    }

    let m = p.match(/^\/api\/cards\/([a-z0-9]{1,16})\/run$/);
    if (req.method === 'POST' && m) {
      const card = (data.cards || []).find(c => c.id === m[1]);
      if (!card) return send(404, { error: 'Kortet finns inte' });
      await runCard(card);
      return send(200, { ok: true });
    }

    // För Genvägar: GET /kort/<id> kör kortet och svarar med vanlig text
    m = p.match(/^\/kort\/([a-z0-9]{1,16})$/);
    if (req.method === 'GET' && m) {
      const card = (data.cards || []).find(c => c.id === m[1]);
      if (!card) return text(404, 'Kortet finns inte längre');
      await runCard(card);
      return text(200, card.name);
    }

    // Scener via namn: GET /scen/sova  eller  /scen/sova?rum=Barnrummet. /scener listar alla.
    if (req.method === 'GET' && (p === '/scener' || p.startsWith('/scen/'))) {
      const norm = s => String(s || '').trim().toLowerCase();
      const [groups, scenes] = await Promise.all([bridge('GET', `${base()}/groups`), bridge('GET', `${base()}/scenes`)]);
      const err = firstError(groups) || firstError(scenes);
      if (err) return text(502, 'Fel från bryggan: ' + err.description);

      const list = Object.entries(scenes)
        .filter(([, s]) => !s.recycle)
        .map(([id, s]) => ({ id, name: s.name, group: s.group || '0', room: (groups[s.group] || {}).name || 'Hela hemmet' }));

      if (p === '/scener') {
        const rows = list.sort((a, b) => a.room.localeCompare(b.room, 'sv') || a.name.localeCompare(b.name, 'sv'))
          .map(s => `${s.room}: ${s.name}`);
        return text(200, rows.join('\n') || 'Inga scener hittades');
      }

      const wanted = norm(decodeURIComponent(p.slice('/scen/'.length)));
      const room = norm(url.searchParams.get('rum'));
      let hits = list.filter(s => norm(s.name) === wanted);
      if (room) hits = hits.filter(s => norm(s.room) === room);
      if (!hits.length) return text(404, `Hittade ingen scen som heter "${wanted}"${room ? ' i ' + room : ''}. Se /scener för alla namn.`);
      if (hits.length > 1) {
        return text(409, `Det finns flera scener som heter "${wanted}". Lägg till ?rum= med något av: ${hits.map(h => h.room).join(', ')}`);
      }
      const s = hits[0];
      const r = await bridge('PUT', `${base()}/groups/${s.group}/action`, { scene: s.id });
      const putErr = firstError(r);
      if (putErr) return text(502, 'Fel från bryggan: ' + putErr.description);
      return text(200, `${s.name} – ${s.room}`);
    }

    m = p.match(/^\/api\/(groups|lights)\/(\d+)$/);
    if (req.method === 'PUT' && m) {
      const body = await readBody(req);
      const sub = m[1] === 'groups' ? 'action' : 'state';
      const r = await bridge('PUT', `${base()}/${m[1]}/${m[2]}/${sub}`, body);
      const err = firstError(r);
      if (err) return send(400, { error: err.description });
      return send(200, { ok: true });
    }

    send(404, { error: 'Finns inte' });
  } catch (e) {
    send(502, { error: e.message });
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(DEMO ? 'HueDeck körs i demoläge, med en låtsasbrygga:' : 'HueDeck körs:');
  console.log(`  http://localhost:${PORT}`);
  lanIps().forEach(ip => console.log(`  http://${ip}:${PORT}   (från telefonen på samma wifi)`));
  console.log('Avsluta med Ctrl+C.');
});

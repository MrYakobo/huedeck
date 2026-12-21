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

// ---------- Färger ----------

// Lampans läge (xy, hue/sat eller ct) som en CSS-färg, för förhandsvisning i appen.
// Ljusstyrkan räknas inte med, så att färgen syns även för dämpade lampor.
const toHex = rgb => '#' + rgb.map(v => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0')).join('');

function ctHex(ct) {
  const t = Math.min(1, Math.max(0, (ct - 153) / (500 - 153)));
  return toHex([238 + 17 * t, 243 - 73 * t, 255 - 175 * t].map(v => v / 255));
}

function hsHex(hue, sat) {
  const h = (hue / 65535) * 360;
  const s = sat / 254;
  const l = 0.62;
  const a = s * Math.min(l, 1 - l);
  const f = n => { const k = (n + h / 30) % 12; return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
  return toHex([f(0), f(8), f(4)]);
}

function xyHex([x, y]) {
  if (!y) return '#ffc988';
  const X = x / y;
  const Z = (1 - x - y) / y;
  let rgb = [
    X * 1.656492 - 0.354851 - Z * 0.255038,
    -X * 0.707196 + 1.655397 + Z * 0.036152,
    X * 0.051713 - 0.121364 + Z * 1.01153,
  ].map(c => Math.max(0, c));
  const gamma = c => (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);
  rgb = rgb.map(gamma);
  const max = Math.max(...rgb) || 1;
  return toHex(rgb.map(c => c / max));
}

function stateCss(st) {
  if (!st || st.on === false) return null;
  const mode = st.colormode || (st.xy ? 'xy' : st.hue != null ? 'hs' : st.ct ? 'ct' : '');
  if (mode === 'xy' && st.xy) return xyHex(st.xy);
  if (mode === 'hs' && st.hue != null) return hsHex(st.hue, st.sat ?? 254);
  if (st.ct) return ctHex(st.ct);
  return '#ffc988';
}

// Färgerna i en scen läses från bryggan en gång och sparas tills scenen ändras
const sceneCache = new Map();
async function scenePreviews(scenes, cards) {
  const ids = [...new Set(cards.filter(c => c.kind === 'scene' && scenes[c.scene]).map(c => c.scene))];
  await Promise.all(ids.map(async id => {
    const stamp = scenes[id].lastupdated || '';
    const hit = sceneCache.get(id);
    if (hit && hit.stamp === stamp) return;
    const d = await bridge('GET', `${base()}/scenes/${id}`).catch(() => null);
    const states = d && d.lightstates ? Object.values(d.lightstates) : [];
    sceneCache.set(id, { stamp, colors: [...new Set(states.map(stateCss).filter(Boolean))].slice(0, 4) });
  }));
  return Object.fromEntries(ids.map(id => [id, sceneCache.get(id).colors]));
}

// Rummets färg: den första tända lampans
function groupColors(groups, lights) {
  const out = {};
  for (const [id, g] of Object.entries(groups)) {
    const lit = (g.lights || []).map(l => lights[l] && lights[l].state).find(st => st && st.on);
    out[id] = stateCss(lit) || stateCss({ on: true, ...g.action });
  }
  return out;
}

// ---------- Aktiva kort ----------

// Ett kort är aktivt så länge lamporna det styr ser ut som när kortet kördes.
// Ändras något, från HueDeck, Hue-appen eller en knapp, slutar kortet vara aktivt.
const active = new Map(); // kort-id -> { lights: [...], sig: sträng, eller null innan första avläsningen }

function lightsSig(all, ids) {
  return ids.map(id => {
    const st = (all[id] || {}).state || {};
    if (!st.on) return id + ':av';
    const mode = st.colormode;
    const color = mode === 'xy' && st.xy ? 'xy' + st.xy.map(v => v.toFixed(3)) : mode === 'hs' ? `hs${st.hue},${st.sat}` : `ct${st.ct}`;
    return `${id}:${st.bri}:${color}`;
  }).join('|');
}

async function track(card) {
  const [groups, lights] = await Promise.all([bridge('GET', `${base()}/groups`), bridge('GET', `${base()}/lights`)]);
  const ids = card.group === '0' ? Object.keys(lights) : ((groups[card.group] || {}).lights || []);
  for (const [id, a] of active) {
    if (id === card.id || a.lights.some(l => ids.includes(l))) active.delete(id);
  }
  const entry = { lights: ids, sig: null };
  active.set(card.id, entry);
  // Läs av lamporna när kommandot har gått fram
  setTimeout(async () => {
    try {
      const now = await bridge('GET', `${base()}/lights`);
      if (active.get(card.id) === entry) entry.sig = lightsSig(now, ids);
    } catch {}
  }, 700);
}

function activeCards(lights) {
  for (const [id, a] of active) {
    if (a.sig !== null && lightsSig(lights, a.lights) !== a.sig) active.delete(id);
  }
  const ids = new Set((data.cards || []).map(c => c.id));
  return [...active.keys()].filter(id => ids.has(id));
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
      return send(200, {
        name: (cfg && cfg.name) || 'HueDeck', groups, lights, scenes, cards: data.cards, roomOrder: data.rooms || [],
        active: activeCards(lights), previews: await scenePreviews(scenes, data.cards), groupColors: groupColors(groups, lights),
      });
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

    // Spara lamporna i ett rum som de är just nu, som en ny scen på bryggan
    if (req.method === 'POST' && p === '/api/scenes') {
      const body = await readBody(req);
      const group = String(body.group || '');
      const name = String(body.name || '').trim().slice(0, 32) || 'Min scen';
      const [groups, lights] = await Promise.all([bridge('GET', `${base()}/groups`), bridge('GET', `${base()}/lights`)]);
      if (group !== '0' && !groups[group]) return send(404, { error: 'Rummet finns inte' });
      const ids = (group === '0' ? Object.keys(lights) : groups[group].lights)
        .filter(id => lights[id] && lights[id].state.reachable !== false);
      if (!ids.length) return send(400, { error: 'Inga lampor här nås just nu' });
      const lightstates = {};
      for (const id of ids) {
        const st = lights[id].state;
        const ls = { on: Boolean(st.on) };
        if (st.on) {
          ls.bri = st.bri;
          if (st.colormode === 'xy' && st.xy) ls.xy = st.xy;
          else if (st.colormode === 'hs' && st.hue != null) Object.assign(ls, { hue: st.hue, sat: st.sat });
          else if (st.ct) ls.ct = st.ct;
        }
        lightstates[id] = ls;
      }
      const scene = group === '0'
        ? { name, type: 'LightScene', lights: ids, recycle: false, lightstates }
        : { name, type: 'GroupScene', group, recycle: false, lightstates };
      const r = await bridge('POST', `${base()}/scenes`, scene);
      const err = firstError(r);
      if (err) return send(502, { error: err.description });
      return send(200, { id: r[0].success.id, name });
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
      await track(card).catch(() => {});
      return send(200, { ok: true });
    }

    // För Genvägar: GET /kort/<id> kör kortet och svarar med vanlig text
    m = p.match(/^\/kort\/([a-z0-9]{1,16})$/);
    if (req.method === 'GET' && m) {
      const card = (data.cards || []).find(c => c.id === m[1]);
      if (!card) return text(404, 'Kortet finns inte längre');
      await runCard(card);
      await track(card).catch(() => {});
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

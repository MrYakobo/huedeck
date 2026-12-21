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

const scenes = require('./scenes')({ bridge, base, firstError, ownScenes: () => data.scenes });
const { hexXy, stateCss } = require('./scenes');

// En egen scen: { id, name, lights: { <lamp-id>: { on, bri 1–254, hex eller ct } } }
function cleanOwnScene(sc) {
  sc = sc && typeof sc === 'object' ? sc : {};
  const lights = {};
  for (const [id, st] of Object.entries(sc.lights || {})) {
    if (!/^\d{1,4}$/.test(id) || !st || typeof st !== 'object') continue;
    const out = { on: Boolean(st.on), bri: clamp(st.bri, 1, 254, 200) };
    if (typeof st.hex === 'string' && /^#[0-9a-f]{6}$/i.test(st.hex)) out.hex = st.hex.toLowerCase();
    else out.ct = clamp(st.ct, 153, 500, 366);
    lights[id] = out;
  }
  return {
    id: typeof sc.id === 'string' && /^[a-z0-9]{1,16}$/.test(sc.id) ? sc.id : newId(),
    name: String(sc.name || '').trim().slice(0, 32) || 'Min scen',
    lights,
  };
}

// Hur lamporna lyser just nu, i samma form som en egen scen
function snapshot(lights) {
  const out = {};
  for (const [id, l] of Object.entries(lights)) {
    const st = l.state || {};
    const s = { on: Boolean(st.on), bri: st.bri || 200 };
    if (st.colormode === 'ct' && st.ct) s.ct = st.ct;
    else if (st.colormode === 'xy' || st.colormode === 'hs') s.hex = stateCss({ ...st, on: true });
    else s.ct = st.ct || 366;
    out[id] = s;
  }
  return out;
}


// Ett kort är antingen en scen eller släck, för ett rum, en zon eller hela hemmet ('0').
// scene: "p:<id>" för en färdig scen, "b:<namn>" för en scen från bryggan.
// bri: 0 = scenens egen ljusstyrka, annars 1–100 %.
function cleanCard(c) {
  c = c && typeof c === 'object' ? c : {};
  const kind = c.kind === 'off' ? 'off' : 'scene';
  const scene = kind === 'scene' && typeof c.scene === 'string' && /^[pbh]:./.test(c.scene) ? c.scene.slice(0, 80) : '';
  return {
    id: typeof c.id === 'string' && /^[a-z0-9]{1,16}$/.test(c.id) ? c.id : newId(),
    name: String(c.name || 'Kort').slice(0, 40),
    kind,
    group: /^\d{1,4}$/.test(String(c.group)) ? String(c.group) : '0',
    scene,
    bri: kind === 'scene' ? clamp(c.bri, 0, 100, 0) : 0,
  };
}

function seedCards(groups) {
  const rooms = Object.entries(groups).filter(([, g]) => g.type === 'Room');
  const find = re => (rooms.find(([, g]) => re.test(g.class || '')) || rooms[0] || ['0'])[0];
  return [
    { name: 'Avkoppling', kind: 'scene', group: find(/living/i), scene: 'p:avkoppling' },
    { name: 'Läsa', kind: 'scene', group: find(/living/i), scene: 'p:lasa' },
    { name: 'Varm blomning', kind: 'scene', group: find(/living/i), scene: 'p:blomning' },
    { name: 'Sova', kind: 'scene', group: find(/kids|nursery|bedroom/i), scene: 'p:sova' },
    { name: 'Släck allt', kind: 'off', group: '0' },
  ].map(cleanCard);
}

// Kortets namn är alltid scenens namn, eller "Släck <rum>"
function cardName(card, groups) {
  if (card.kind === 'off') {
    return card.group === '0' ? 'Släck allt' : 'Släck ' + String((groups[card.group] || {}).name || 'rummet').toLowerCase();
  }
  return scenes.sceneName(card.scene) || 'Välj en scen';
}

function nameCards(groups) {
  let changed = false;
  data.cards = data.cards.map(c => {
    const name = cardName(c, groups);
    if (name !== c.name) changed = true;
    return { ...c, name };
  });
  return changed;
}

async function runCard(card) {
  if (card.kind === 'off') {
    const r = await bridge('PUT', `${base()}/groups/${card.group}/action`, { on: false });
    const err = firstError(r);
    if (err) throw new Error(err.description);
    return;
  }
  if (!card.scene) throw new Error('Kortet har ingen scen vald');
  await scenes.run(card.scene, card.group, card.bri);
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
      const [groups, lights, bridgeScenes, cfg] = await Promise.all(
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
        data.cards = seedCards(groups);
        saveData();
      } else if (data.cards.some(c => c.kind === 'color' || (c.kind === 'scene' && c.scene && !/^[pbh]:/.test(c.scene)))) {
        data.cards = data.cards.map(c => cleanCard(scenes.migrate(c, bridgeScenes)));
        saveData();
      }
      if (nameCards(groups)) saveData();
      return send(200, {
        name: (cfg && cfg.name) || 'HueDeck', groups, lights, scenes: bridgeScenes, cards: data.cards, roomOrder: data.rooms || [],
        active: activeCards(lights), previews: await scenes.previews(data.cards), groupColors: scenes.groupColors(groups, lights),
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

    // Byt namn på en lampa och flytta den till ett annat rum. En lampa kan bara ligga i ett rum.
    let lm = p.match(/^\/api\/lamps\/(\d{1,4})$/);
    if (req.method === 'PUT' && lm) {
      const id = lm[1];
      const body = await readBody(req);
      const [groups, lights] = await Promise.all([bridge('GET', `${base()}/groups`), bridge('GET', `${base()}/lights`)]);
      if (!lights[id]) return send(404, { error: 'Lampan finns inte' });
      const check = r => { const err = firstError(r); if (err) throw new Error(err.description); };

      const name = typeof body.name === 'string' ? body.name.trim().slice(0, 32) : '';
      if (name && name !== lights[id].name) check(await bridge('PUT', `${base()}/lights/${id}`, { name }));

      const room = String(body.room || '');
      if (room) {
        if (!groups[room] || groups[room].type !== 'Room') return send(400, { error: 'Rummet finns inte' });
        if (!groups[room].lights.includes(id)) {
          for (const [gid, g] of Object.entries(groups)) {
            if (g.type === 'Room' && g.lights.includes(id)) {
              check(await bridge('PUT', `${base()}/groups/${gid}`, { lights: g.lights.filter(l => l !== id) }));
            }
          }
          check(await bridge('PUT', `${base()}/groups/${room}`, { lights: [...groups[room].lights, id] }));
        }
      }
      return send(200, { ok: true });
    }

    // Egna scener (Scener-fliken)
    if (req.method === 'GET' && p === '/api/hscenes/snapshot') {
      return send(200, { lights: snapshot(await bridge('GET', `${base()}/lights`)) });
    }
    if (req.method === 'GET' && p === '/api/hscenes') {
      return send(200, { scenes: data.scenes || [] });
    }
    if (req.method === 'PUT' && p === '/api/hscenes') {
      const sc = cleanOwnScene(await readBody(req));
      data.scenes = (data.scenes || []).filter(x => x.id !== sc.id).concat(sc);
      nameCards(await bridge('GET', `${base()}/groups`));
      saveData();
      return send(200, { scene: sc, scenes: data.scenes });
    }
    let hs = p.match(/^\/api\/hscenes\/([a-z0-9]{1,16})$/);
    if (req.method === 'DELETE' && hs) {
      data.scenes = (data.scenes || []).filter(x => x.id !== hs[1]);
      data.cards = (data.cards || []).map(c => (c.scene === 'h:' + hs[1] ? { ...c, scene: '' } : c));
      nameCards(await bridge('GET', `${base()}/groups`));
      saveData();
      return send(200, { scenes: data.scenes });
    }

    if (req.method === 'GET' && p === '/api/library') {
      return send(200, await scenes.library());
    }

    if (req.method === 'PUT' && p === '/api/cards') {
      const body = await readBody(req);
      if (!Array.isArray(body.cards)) return send(400, { error: 'cards saknas' });
      data.cards = body.cards.slice(0, 60).map(cleanCard);
      nameCards(await bridge('GET', `${base()}/groups`));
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
      // Färg som #rrggbb från appen blir Hues xy
      if (typeof body.hex === 'string' && /^#[0-9a-f]{6}$/i.test(body.hex)) body.xy = hexXy(body.hex);
      delete body.hex;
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

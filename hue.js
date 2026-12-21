#!/usr/bin/env node
// HueDeck – lokal styrning av Philips Hue som webbapp.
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
const CONFIG = path.join(__dirname, 'hue-config.json');
const DATA = path.join(__dirname, 'huedeck-data.json');

let config = {};
try { config = JSON.parse(fs.readFileSync(CONFIG, 'utf8')); } catch {}
if (process.env.HUE_IP) config.ip = process.env.HUE_IP;

let data = {};
try { data = JSON.parse(fs.readFileSync(DATA, 'utf8')); } catch {}

const saveConfig = () => fs.writeFileSync(CONFIG, JSON.stringify(config, null, 2));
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

    if (req.method === 'GET' && p === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(PAGE);
    }

    if (req.method === 'GET' && p === '/api/status') {
      return send(200, { paired: Boolean(config.ip && config.username), ip: config.ip || null, lan: lanIps(), port: PORT });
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
      return send(200, { name: (cfg && cfg.name) || 'HueDeck', groups, lights, scenes, cards: data.cards });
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

// ---------- Webbappen ----------

// Körs i webbläsaren. Skrivs som vanlig funktion och bäddas in i sidan nedan.
function client(SW) {
  const $ = s => document.querySelector(s);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');

  const main = $('#main');
  const cardsEl = $('#cards');
  const fadersEl = $('#faders');
  const sheetEl = $('#sheet');
  const menuEl = $('#menu');

  const S = { data: null, cards: [], edit: false, sheet: null, menu: null, lan: [], port: 8080, fadeBusy: 0 };
  let timer = null;

  // ----- Hjälpare -----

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

  let toastTimer = null;
  function toast(msg, action, fn) {
    const t = $('#toast');
    t.innerHTML = `<span>${esc(msg)}</span>${action ? `<button id="toastAct">${esc(action)}</button>` : ''}`;
    t.hidden = false;
    if (action) $('#toastAct').onclick = () => { t.hidden = true; fn(); };
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, action ? 5000 : 3000);
  }
  const fail = e => toast(e.message || String(e));

  const groups = () => (S.data && S.data.groups) || {};
  const groupName = id => (id === '0' ? 'Hela hemmet' : (groups()[id] && groups()[id].name) || 'Okänt rum');
  const rooms = () => Object.entries(groups())
    .filter(([, g]) => g.type === 'Room' || g.type === 'Zone')
    .sort((a, b) => (a[1].type === b[1].type ? a[1].name.localeCompare(b[1].name, 'sv') : a[1].type === 'Room' ? -1 : 1));
  const levelOf = g => (g.state && g.state.any_on ? Math.max(1, Math.round(((g.action && g.action.bri) || 254) / 2.54)) : 0);
  const toBri = pct => Math.max(1, Math.round(pct * 2.54));

  function ctColor(ct) {
    const t = Math.min(1, Math.max(0, (ct - 153) / (500 - 153)));
    const mix = (a, b) => Math.round(a + (b - a) * t);
    return `rgb(${mix(238, 255)} ${mix(243, 170)} ${mix(255, 80)})`;
  }
  function lightColor(a) {
    if (!a) return '#ffc988';
    if ((a.colormode === 'hs' || a.colormode === 'xy') && a.hue != null) {
      return `hsl(${Math.round((a.hue / 65535) * 360)} ${Math.round(((a.sat || 0) / 254) * 100)}% 62%)`;
    }
    if (a.ct) return ctColor(a.ct);
    return '#ffc988';
  }
  function cardColor(c) {
    if (c.kind === 'color') return (SW.find(s => s.id === c.swatch) || SW[0]).css;
    if (c.kind === 'off') return '#6b5a60';
    return '#ffb15a';
  }
  function cardSub(c) {
    if (c.kind === 'color') return `${groupName(c.group)} · ${c.bri} %`;
    if (c.kind === 'off') return `Släck · ${groupName(c.group)}`;
    return groupName(c.group);
  }
  const cardEl = id => cardsEl.querySelector(`.card[data-id="${CSS.escape(id)}"]`);
  const findCard = id => S.cards.find(c => c.id === id);

  function shortcutUrl(c) {
    const local = /^(localhost|127\.|\[::1\])/.test(location.hostname);
    const origin = local && S.lan[0] ? `http://${S.lan[0]}:${S.port}` : location.origin;
    return `${origin}/kort/${c.id}`;
  }

  // ----- Start -----

  async function start() {
    try {
      const s = await api('GET', '/api/status');
      S.lan = s.lan || [];
      S.port = s.port || 8080;
      if (!s.paired) return renderPair(s);
      $('#dock').hidden = false;
      await refresh(true);
      if (!timer) timer = setInterval(() => refresh(false), 4000);
    } catch (e) {
      fail(e);
    }
  }

  function renderPair(s) {
    $('#dock').hidden = true;
    cardsEl.innerHTML = '';
    main.insertAdjacentHTML('afterbegin', `
      <section class="pair" id="pair">
        <h2>Koppla bryggan</h2>
        <ol>
          <li>Tryck på den runda knappen ovanpå Hue-bryggan.</li>
          <li>Tryck på Koppla inom 30 sekunder.</li>
        </ol>
        <button class="btn primary" id="pairBtn">Koppla</button>
        <p class="hint">${s.ip ? 'Brygga: ' + esc(s.ip) : 'Bryggan letas upp automatiskt.'}</p>
      </section>`);
    $('#pairBtn').onclick = async () => {
      try {
        await api('POST', '/api/pair');
        $('#pair').remove();
        start();
      } catch (e) {
        fail(e);
      }
    };
  }

  async function refresh(first) {
    try {
      const st = await api('GET', '/api/state');
      S.data = st;
      $('#title').textContent = st.name || 'HueDeck';
      if (first) {
        S.cards = st.cards || [];
        renderCards();
      }
      renderFaders();
      if (S.sheet && S.sheet.type === 'room') renderSheet();
    } catch (e) {
      fail(e);
      if (/koppla igen/.test(e.message)) location.reload();
    }
  }

  // ----- Kort -----

  function renderCards() {
    cardsEl.classList.toggle('edit', S.edit);
    $('#done').hidden = !S.edit;
    const html = S.cards.map((c, i) => `
      <div class="card" data-id="${esc(c.id)}" role="button" tabindex="0" aria-label="${esc(c.name)}, ${esc(cardSub(c))}"
           style="--c:${cardColor(c)};--d:${-(i % 5) * 0.07}s">
        ${S.edit ? `<button class="del" data-del="${esc(c.id)}" aria-label="Ta bort ${esc(c.name)}"><span>−</span></button>` : ''}
        <span class="dot"></span>
        <span class="nm">${esc(c.name)}</span>
        <span class="sub">${esc(cardSub(c))}</span>
      </div>`).join('');
    const add = S.edit || !S.cards.length ? '<button class="card add" id="addCard" aria-label="Lägg till kort">+</button>' : '';
    cardsEl.innerHTML = html + add;
  }

  function setEdit(on) {
    if (S.edit === on) return;
    S.edit = on;
    renderCards();
  }

  async function saveCards() {
    try {
      const r = await api('PUT', '/api/cards', { cards: S.cards });
      S.cards = r.cards;
    } catch (e) {
      fail(e);
    }
  }

  async function runCard(id) {
    const el = cardEl(id);
    if (el) {
      el.classList.remove('ran');
      void el.offsetWidth;
      el.classList.add('ran');
    }
    try {
      await api('POST', `/api/cards/${id}/run`);
      setTimeout(() => refresh(false), 500);
    } catch (e) {
      fail(e);
    }
  }

  function deleteCard(id) {
    const i = S.cards.findIndex(c => c.id === id);
    if (i < 0) return;
    const [gone] = S.cards.splice(i, 1);
    renderCards();
    saveCards();
    toast(`${gone.name} togs bort`, 'Ångra', () => {
      S.cards.splice(Math.min(i, S.cards.length), 0, gone);
      renderCards();
      saveCards();
    });
  }

  // ----- Tryck, långtryck och dra -----

  let press = null; // ett kort som hålls nere
  let drag = null; // ett kort som dras
  let fd = null; // en fader som dras

  cardsEl.addEventListener('pointerdown', e => {
    if (e.button > 0 || drag) return;
    if (e.target.closest('.del')) return;
    const el = e.target.closest('.card');
    if (!el || el.classList.contains('add')) return;
    press = { el, id: el.dataset.id, x: e.clientX, y: e.clientY, pid: e.pointerId, long: false, moved: false };
    el.classList.add('down');
    if (!S.edit) {
      press.timer = setTimeout(() => {
        if (!press) return;
        press.long = true;
        press.el.classList.remove('down');
        if (navigator.vibrate) navigator.vibrate(10);
        openMenu(press.id);
      }, 450);
    }
  });

  cardsEl.addEventListener('contextmenu', e => {
    const el = e.target.closest('.card');
    if (!el) return;
    e.preventDefault();
    if (!S.edit && !el.classList.contains('add')) openMenu(el.dataset.id);
  });

  window.addEventListener('pointermove', e => {
    if (drag && e.pointerId === drag.pid) {
      moveDrag(e.clientX, e.clientY);
      return;
    }
    if (fd && e.pointerId === fd.pid) {
      moveFader(e);
      return;
    }
    if (!press || e.pointerId !== press.pid) return;
    if (press.moved || Math.hypot(e.clientX - press.x, e.clientY - press.y) < 8) return;
    press.moved = true;
    clearTimeout(press.timer);
    press.el.classList.remove('down');
    if (S.edit || press.long) {
      // Som på hemskärmen: håll och dra så går du in i ordna om-läget
      const id = press.id;
      press = null;
      closeMenu();
      setEdit(true);
      startDrag(id, e.clientX, e.clientY, e.pointerId);
    } else {
      press = null; // vanlig scroll
    }
  });

  window.addEventListener('pointerup', e => {
    if (drag && e.pointerId === drag.pid) return endDrag();
    if (fd && e.pointerId === fd.pid) return endFader(false);
    if (!press || e.pointerId !== press.pid) return;
    clearTimeout(press.timer);
    press.el.classList.remove('down');
    const p = press;
    press = null;
    if (p.moved || p.long) return;
    if (S.edit) openEditor(p.id);
    else runCard(p.id);
  });

  window.addEventListener('pointercancel', e => {
    if (drag && e.pointerId === drag.pid) endDrag();
    if (fd && e.pointerId === fd.pid) endFader(true);
    if (press && e.pointerId === press.pid) {
      clearTimeout(press.timer);
      press.el.classList.remove('down');
      press = null;
    }
  });

  // Stoppa sidscroll medan något dras eller hålls efter ett långtryck
  document.addEventListener('touchmove', e => {
    if (drag || (fd && fd.moved) || (press && (press.long || S.edit))) e.preventDefault();
  }, { passive: false });

  function startDrag(id, x, y, pid) {
    const el = cardEl(id);
    if (!el) return;
    const r = el.getBoundingClientRect();
    drag = { el, pid, dx: x - r.left, dy: y - r.top, tf: '' };
    el.classList.add('dragging');
    moveDrag(x, y);
  }

  function flip(els, mutate) {
    const before = new Map(els.map(el => [el, el.getBoundingClientRect()]));
    mutate();
    if (reduce.matches) return;
    for (const el of els) {
      if (drag && el === drag.el) continue;
      const a = before.get(el);
      const b = el.getBoundingClientRect();
      const dx = a.left - b.left;
      const dy = a.top - b.top;
      if (dx || dy) {
        el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }],
          { duration: 220, easing: 'cubic-bezier(.2,.8,.2,1)' });
      }
    }
  }

  function moveDrag(x, y) {
    const g = cardsEl.getBoundingClientRect();
    const px = x - g.left;
    const py = y - g.top;
    const sibs = [...cardsEl.querySelectorAll('.card[data-id]')];
    for (const s of sibs) {
      if (s === drag.el) continue;
      if (px >= s.offsetLeft && px <= s.offsetLeft + s.offsetWidth && py >= s.offsetTop && py <= s.offsetTop + s.offsetHeight) {
        const from = sibs.indexOf(drag.el);
        const to = sibs.indexOf(s);
        flip(sibs, () => (to > from ? s.after(drag.el) : s.before(drag.el)));
        break;
      }
    }
    drag.tf = `translate(${px - drag.dx - drag.el.offsetLeft}px, ${py - drag.dy - drag.el.offsetTop}px) scale(1.06)`;
    drag.el.style.transform = drag.tf;
    const m = main.getBoundingClientRect();
    if (y < m.top + 48) main.scrollTop -= 12;
    else if (y > m.bottom - 48) main.scrollTop += 12;
  }

  function endDrag() {
    const { el, tf } = drag;
    drag = null;
    el.classList.remove('dragging');
    el.style.transform = '';
    if (!reduce.matches && tf) {
      el.animate([{ transform: tf }, { transform: 'translate(0, 0)' }], { duration: 200, easing: 'cubic-bezier(.2,.8,.2,1)' });
    }
    const ids = [...cardsEl.querySelectorAll('.card[data-id]')].map(c => c.dataset.id);
    const next = ids.map(findCard).filter(Boolean);
    if (next.map(c => c.id).join() !== S.cards.map(c => c.id).join()) {
      S.cards = next;
      saveCards();
    }
  }

  cardsEl.addEventListener('click', e => {
    const del = e.target.closest('[data-del]');
    if (del) return deleteCard(del.dataset.del);
    if (e.target.closest('#addCard')) return openEditor(null);
  });

  cardsEl.addEventListener('keydown', e => {
    const el = e.target.closest('.card[data-id]');
    if (!el || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault();
    if (S.edit) openEditor(el.dataset.id);
    else runCard(el.dataset.id);
  });

  // Tryck på tom yta eller Klar lämnar ordna om-läget
  main.addEventListener('click', e => {
    if (S.edit && (e.target === main || e.target === cardsEl)) setEdit(false);
  });
  $('#done').onclick = () => setEdit(false);

  // ----- Kontextmeny -----

  function openMenu(id) {
    if (S.menu && S.menu.id === id) return;
    const el = cardEl(id);
    if (!el) return;
    const r = el.getBoundingClientRect();
    S.menu = { id, at: Date.now() };
    const h = 4 * 49;
    const below = r.bottom + h + 16 < innerHeight;
    const top = below ? r.bottom + 10 : Math.max(12, r.top - h - 10);
    const left = Math.min(Math.max(12, r.left), innerWidth - 232);
    menuEl.innerHTML = `
      <div class="scrim" data-close></div>
      <div class="menu" role="menu" style="top:${top}px;left:${left}px">
        <button role="menuitem" data-act="shortcut">Lägg till som genväg</button>
        <button role="menuitem" data-act="edit">Redigera kort</button>
        <button role="menuitem" data-act="reorder">Ordna om kort</button>
        <button role="menuitem" class="danger" data-act="delete">Ta bort</button>
      </div>`;
    const lift = el.cloneNode(true);
    lift.classList.add('lift');
    lift.classList.remove('down', 'ran');
    lift.removeAttribute('tabindex');
    lift.setAttribute('aria-hidden', 'true');
    Object.assign(lift.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
    menuEl.appendChild(lift);
    menuEl.hidden = false;
    menuEl.querySelector('[role=menuitem]').focus({ preventScroll: true });
  }

  function closeMenu() {
    S.menu = null;
    menuEl.hidden = true;
    menuEl.innerHTML = '';
  }

  menuEl.addEventListener('click', e => {
    if (!S.menu || Date.now() - S.menu.at < 350) return;
    if (e.target.hasAttribute('data-close')) return closeMenu();
    const act = e.target.closest('[data-act]');
    if (!act) return;
    const id = S.menu.id;
    closeMenu();
    if (act.dataset.act === 'shortcut') openShortcut(id);
    else if (act.dataset.act === 'edit') openEditor(id);
    else if (act.dataset.act === 'reorder') setEdit(true);
    else if (act.dataset.act === 'delete') deleteCard(id);
  });

  // ----- Ark (nerifrån) -----

  function openSheet(sheet) {
    S.sheet = sheet;
    renderSheet();
  }

  function closeSheet() {
    S.sheet = null;
    sheetEl.hidden = true;
    sheetEl.innerHTML = '';
  }

  function renderSheet() {
    const s = S.sheet;
    if (!s) return closeSheet();
    let body = '';
    if (s.type === 'card') body = editorHtml(s.draft);
    else if (s.type === 'shortcut') body = shortcutHtml(findCard(s.id));
    else if (s.type === 'room') body = roomHtml(s.id);
    if (!body) return closeSheet();
    const keep = sheetEl.querySelector('.panel');
    const scroll = keep ? keep.scrollTop : 0;
    sheetEl.innerHTML = `<div class="scrim" data-close></div><div class="panel${keep ? ' still' : ''}" role="dialog" aria-modal="true"><div class="grab"></div>${body}</div>`;
    sheetEl.querySelector('.panel').scrollTop = scroll;
    sheetEl.hidden = false;
  }

  sheetEl.addEventListener('click', e => {
    if (e.target.hasAttribute('data-close')) return closeSheet();
    const s = S.sheet;
    if (!s) return;
    if (s.type === 'card') editorClick(e);
    else if (s.type === 'shortcut') shortcutClick(e);
    else if (s.type === 'room') roomClick(e);
  });

  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    if (S.menu) closeMenu();
    else if (S.sheet) closeSheet();
    else if (S.edit) setEdit(false);
  });

  // ----- Redigera kort -----

  function openEditor(id) {
    const c = id ? findCard(id) : null;
    const firstRoom = (rooms()[0] || ['0'])[0];
    const draft = c ? { ...c } : { id: '', name: '', kind: 'color', group: firstRoom, scene: '', bri: 60, swatch: 'varm' };
    openSheet({ type: 'card', draft });
  }

  function groupOptions(sel) {
    const opts = [['0', 'Hela hemmet'], ...rooms().map(([id, g]) => [id, g.name])];
    return opts.map(([id, n]) => `<option value="${esc(id)}"${id === sel ? ' selected' : ''}>${esc(n)}</option>`).join('');
  }

  function sceneOptions(group, sel) {
    const all = Object.entries((S.data && S.data.scenes) || {}).filter(([, s]) => !s.recycle);
    const list = group === '0' ? all : all.filter(([, s]) => s.group === group);
    if (!list.length) return '<option value="">Inga scener här</option>';
    list.sort((a, b) => a[1].name.localeCompare(b[1].name, 'sv'));
    return '<option value="">Välj scen</option>' + list.map(([id, s]) => {
      const label = group === '0' ? `${groupName(s.group || '0')}: ${s.name}` : s.name;
      return `<option value="${esc(id)}"${id === sel ? ' selected' : ''}>${esc(label)}</option>`;
    }).join('');
  }

  function editorHtml(d) {
    const kinds = [['color', 'Färg'], ['scene', 'Scen'], ['off', 'Släck']];
    return `
      <h2>${d.id ? 'Redigera kort' : 'Nytt kort'}</h2>
      <label class="fl">Namn<input id="fName" value="${esc(d.name)}" maxlength="40" placeholder="Till exempel Sova" autocomplete="off"></label>
      <div class="seg" role="radiogroup" aria-label="Vad kortet gör">
        ${kinds.map(([k, t]) => `<button role="radio" aria-checked="${d.kind === k}" data-kind="${k}">${t}</button>`).join('')}
      </div>
      <label class="fl">Rum<select id="fGroup">${groupOptions(d.group)}</select></label>
      ${d.kind === 'scene' ? `<label class="fl">Scen<select id="fScene">${sceneOptions(d.group, d.scene)}</select></label>` : ''}
      ${d.kind === 'color' ? `
        <label class="fl">Ljusstyrka <b id="fBriV">${d.bri} %</b><input id="fBri" type="range" min="1" max="100" value="${d.bri}"></label>
        <div class="fl">Färg</div>
        <div class="sw" role="radiogroup" aria-label="Färg">
          ${SW.map(s => `<button role="radio" data-sw="${s.id}" aria-label="${esc(s.name)}" aria-checked="${d.swatch === s.id}" style="--s:${s.css}"></button>`).join('')}
        </div>` : ''}
      <div class="row">
        <button class="btn primary" data-act="save">Spara</button>
        <button class="btn" data-act="test">Testa</button>
        ${d.id ? '<button class="btn danger" data-act="del">Ta bort</button>' : ''}
      </div>`;
  }

  function syncDraft() {
    const d = S.sheet.draft;
    const v = id => { const el = document.getElementById(id); return el ? el.value : null; };
    if (v('fName') !== null) d.name = v('fName');
    if (v('fGroup') !== null) d.group = v('fGroup');
    if (v('fScene') !== null) d.scene = v('fScene');
    if (v('fBri') !== null) d.bri = Number(v('fBri'));
    return d;
  }

  function finalDraft() {
    const d = { ...syncDraft() };
    if (d.kind === 'scene' && !d.scene) throw new Error('Välj en scen först');
    if (!d.name.trim()) {
      const sc = d.kind === 'scene' && S.data.scenes[d.scene];
      d.name = sc ? sc.name : d.kind === 'off' ? 'Släck ' + groupName(d.group).toLowerCase() : (SW.find(s => s.id === d.swatch) || SW[0]).name;
    }
    return d;
  }

  function editorClick(e) {
    const d = syncDraft();
    const kind = e.target.closest('[data-kind]');
    if (kind) { d.kind = kind.dataset.kind; return renderSheet(); }
    const sw = e.target.closest('[data-sw]');
    if (sw) {
      d.swatch = sw.dataset.sw;
      sheetEl.querySelectorAll('[data-sw]').forEach(b => b.setAttribute('aria-checked', String(b === sw)));
      return;
    }
    const act = e.target.closest('[data-act]');
    if (!act) return;
    try {
      if (act.dataset.act === 'save') {
        const card = finalDraft();
        if (card.id) S.cards = S.cards.map(c => (c.id === card.id ? card : c));
        else S.cards.push({ ...card, id: Math.random().toString(36).slice(2, 10) });
        closeSheet();
        renderCards();
        saveCards();
      } else if (act.dataset.act === 'test') {
        api('POST', '/api/run', { card: finalDraft() }).then(() => setTimeout(() => refresh(false), 500), fail);
      } else if (act.dataset.act === 'del') {
        closeSheet();
        deleteCard(d.id);
      }
    } catch (err) {
      fail(err);
    }
  }

  sheetEl.addEventListener('change', e => {
    if (!S.sheet || S.sheet.type !== 'card') return;
    if (e.target.id === 'fGroup') {
      const d = syncDraft();
      d.scene = '';
      renderSheet();
    }
  });

  sheetEl.addEventListener('input', e => {
    if (e.target.id === 'fBri') $('#fBriV').textContent = e.target.value + ' %';
  });

  // ----- Genväg -----

  function shortcutHtml(c) {
    if (!c) return '';
    const url = shortcutUrl(c);
    return `
      <h2>Lägg till som genväg</h2>
      <p class="lead">Kör ${esc(c.name)} direkt från låsskärmen, Kontrollcenter eller genom att knacka på telefonens baksida.</p>
      <div class="url"><input id="scUrl" readonly value="${esc(url)}" aria-label="Adress till kortet"><button class="btn primary" data-act="copy">Kopiera</button></div>
      <ol class="steps">
        <li>Öppna Genvägar och skapa en ny genväg.</li>
        <li>Sök på URL och lägg till "Hämta innehållet i URL". Klistra in adressen.</li>
        <li>Döp genvägen till ${esc(c.name)}.</li>
        <li>Lägg den i Kontrollcenter, på låsskärmen eller under Hjälpmedel › Touch › Tillbakatryck.</li>
      </ol>
      <p class="hint">Genvägen funkar när telefonen är på samma wifi som HueDeck.</p>`;
  }

  async function shortcutClick(e) {
    if (!e.target.closest('[data-act="copy"]')) return;
    const input = $('#scUrl');
    try {
      if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(input.value);
      else {
        input.focus();
        input.select();
        input.setSelectionRange(0, input.value.length);
        if (!document.execCommand('copy')) throw new Error();
      }
      toast('Adressen är kopierad');
    } catch {
      input.select();
      toast('Markera adressen och kopiera den');
    }
  }

  function openShortcut(id) {
    openSheet({ type: 'shortcut', id });
  }

  // ----- Rum -----

  function roomHtml(id) {
    const g = groups()[id];
    if (!g) return '';
    const on = levelOf(g) > 0;
    const scenes = Object.entries(S.data.scenes || {})
      .filter(([, s]) => s.group === id && !s.recycle)
      .sort((a, b) => a[1].name.localeCompare(b[1].name, 'sv'));
    const lights = g.lights.map(l => [l, S.data.lights[l]]).filter(([, l]) => l);
    return `
      <div class="rh">
        <h2>${esc(g.name)}</h2>
        <button class="btn ${on ? '' : 'primary'}" data-room-toggle>${on ? 'Släck' : 'Tänd'}</button>
      </div>
      ${scenes.length ? `<div class="fl">Scener</div><div class="chips">${scenes.map(([sid, s]) => `<button class="btn" data-scene="${esc(sid)}">${esc(s.name)}</button>`).join('')}</div>` : ''}
      <div class="fl">Lampor</div>
      ${lights.map(([lid, l]) => {
        const gone = l.state.reachable === false;
        return `<div class="lr${gone ? ' gone' : ''}"><span>${esc(l.name)}${gone ? ' <em>nås ej</em>' : ''}</span>
          <button class="tg" data-light="${esc(lid)}" aria-pressed="${Boolean(l.state.on)}" aria-label="Tänd eller släck ${esc(l.name)}"></button></div>`;
      }).join('')}`;
  }

  async function roomClick(e) {
    const id = S.sheet.id;
    const g = groups()[id];
    try {
      if (e.target.closest('[data-room-toggle]')) {
        await api('PUT', '/api/groups/' + id, { on: !(levelOf(g) > 0) });
      } else if (e.target.closest('[data-scene]')) {
        await api('PUT', '/api/groups/' + id, { scene: e.target.closest('[data-scene]').dataset.scene });
      } else if (e.target.closest('[data-light]')) {
        const b = e.target.closest('[data-light]');
        const next = b.getAttribute('aria-pressed') !== 'true';
        b.setAttribute('aria-pressed', String(next));
        await api('PUT', '/api/lights/' + b.dataset.light, { on: next });
      } else return;
      setTimeout(() => refresh(false), 400);
    } catch (err) {
      fail(err);
    }
  }

  // ----- Fadrar -----

  function renderFaders() {
    if (fd || Date.now() < S.fadeBusy) return;
    const list = rooms();
    fadersEl.innerHTML = list.length ? list.map(([id, g]) => {
      const lv = levelOf(g);
      return `
        <div class="fz">
          <div class="fader" data-g="${esc(id)}" role="slider" tabindex="0" aria-label="Ljusstyrka ${esc(g.name)}"
               aria-valuemin="0" aria-valuemax="100" aria-valuenow="${lv}" style="--c:${lightColor(g.action)}">
            <div class="fill" style="height:${lv}%"></div>
            <span class="pv">${lv ? lv + ' %' : 'Av'}</span>
          </div>
          <button class="fname" data-room="${esc(id)}">${esc(g.name)}</button>
        </div>`;
    }).join('') : '<p class="hint">Inga rum på bryggan</p>';
  }

  function showLevel(f, lv) {
    f.querySelector('.fill').style.height = lv + '%';
    f.querySelector('.pv').textContent = lv ? lv + ' %' : 'Av';
    f.setAttribute('aria-valuenow', lv);
  }

  function sendLevel(id, lv) {
    S.fadeBusy = Date.now() + 1500;
    return api('PUT', '/api/groups/' + id, lv > 0 ? { on: true, bri: toBri(lv) } : { on: false }).catch(fail);
  }

  fadersEl.addEventListener('pointerdown', e => {
    const f = e.target.closest('.fader');
    if (!f || e.button > 0) return;
    fd = { f, id: f.dataset.g, x: e.clientX, y: e.clientY, pid: e.pointerId, start: Number(f.getAttribute('aria-valuenow')), moved: false, level: null, last: 0 };
  });

  function moveFader(e) {
    const dx = e.clientX - fd.x;
    const dy = fd.y - e.clientY;
    if (!fd.moved) {
      if (Math.abs(dy) > 6 && Math.abs(dy) > Math.abs(dx)) fd.moved = true;
      else if (Math.abs(dx) > 10) { fd = null; return; }
      else return;
    }
    const lv = Math.round(Math.min(100, Math.max(0, fd.start + (dy / fd.f.clientHeight) * 100)));
    if (lv === fd.level) return;
    fd.level = lv;
    showLevel(fd.f, lv);
    const now = Date.now();
    if (now - fd.last > 450) {
      fd.last = now;
      sendLevel(fd.id, lv);
    }
  }

  function endFader(cancelled) {
    const p = fd;
    fd = null;
    if (cancelled) return;
    if (p.moved) {
      if (p.level !== null) sendLevel(p.id, p.level);
    } else {
      // Tryck utan att dra: tänd eller släck rummet
      const g = groups()[p.id];
      const on = g && levelOf(g) > 0;
      showLevel(p.f, on ? 0 : levelOf({ state: { any_on: true }, action: g ? g.action : {} }));
      S.fadeBusy = Date.now() + 1500;
      api('PUT', '/api/groups/' + p.id, { on: !on }).then(() => setTimeout(() => refresh(false), 600), fail);
    }
  }

  fadersEl.addEventListener('keydown', e => {
    const f = e.target.closest('.fader');
    if (!f) return;
    const step = { ArrowUp: 10, ArrowRight: 10, ArrowDown: -10, ArrowLeft: -10 }[e.key];
    if (!step) return;
    e.preventDefault();
    const lv = Math.min(100, Math.max(0, Number(f.getAttribute('aria-valuenow')) + step));
    showLevel(f, lv);
    sendLevel(f.dataset.g, lv);
  });

  fadersEl.addEventListener('click', e => {
    const b = e.target.closest('[data-room]');
    if (b) openSheet({ type: 'room', id: b.dataset.room });
  });

  start();
}

const PAGE = `<!DOCTYPE html>
<html lang="sv">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#140f12">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="apple-mobile-web-app-title" content="HueDeck">
<title>HueDeck</title>
<style>
  :root { --bg: #140f12; --panel: #1f171b; --line: #3a2d31; --ink: #f6ece6; --sub: #b9a8a3; --accent: #ffc46b; color-scheme: dark; }
  * { box-sizing: border-box; min-width: 0; }
  html, body { height: 100%; margin: 0; overflow: hidden; overscroll-behavior: none; }
  body { background: var(--bg); color: var(--ink); font: 16px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; -webkit-tap-highlight-color: transparent; }
  button { font: inherit; color: inherit; cursor: pointer; }
  :focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  #app { height: 100vh; height: 100dvh; display: flex; flex-direction: column; padding: env(safe-area-inset-top) env(safe-area-inset-right) 0 env(safe-area-inset-left); }
  header { flex: none; display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 14px 20px 10px; }
  h1 { margin: 0; font-size: 30px; font-weight: 700; letter-spacing: -0.02em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  #done { height: 36px; padding: 0 18px; border-radius: 18px; border: 0; background: var(--accent); color: #2a1806; font-weight: 600; }
  #main { flex: 1; overflow-y: auto; overscroll-behavior: contain; padding: 8px 16px 20px; }

  #cards { position: relative; display: grid; grid-template-columns: repeat(auto-fill, minmax(104px, 1fr)); gap: 12px; }
  .card { position: relative; height: 96px; border-radius: 22px; padding: 12px; display: flex; flex-direction: column; justify-content: flex-end;
    background: color-mix(in srgb, var(--c) 16%, var(--panel)); border: 1px solid color-mix(in srgb, var(--c) 34%, var(--line));
    user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; touch-action: manipulation; transition: transform .12s; }
  .card .dot { position: absolute; top: 12px; right: 12px; width: 14px; height: 14px; border-radius: 50%; background: var(--c); box-shadow: 0 0 14px var(--c); }
  .card .nm { font-weight: 600; font-size: 15px; line-height: 1.2; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .card .sub { font-size: 12px; color: var(--sub); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .card.down { transform: scale(.95); }
  .card.ran { animation: ran .45s; }
  @keyframes ran { 50% { box-shadow: 0 0 0 6px color-mix(in srgb, var(--c) 45%, transparent); } }
  .edit .card { touch-action: none; animation: jig .25s ease-in-out infinite alternate; animation-delay: var(--d); }
  @keyframes jig { from { transform: rotate(-1.3deg); } to { transform: rotate(1.3deg); } }
  .card.dragging { animation: none; z-index: 5; transition: none; box-shadow: 0 18px 40px rgba(0,0,0,.55); }
  .del { position: absolute; top: -10px; left: -10px; width: 44px; height: 44px; padding: 0; border: 0; background: none; display: grid; place-items: center; z-index: 1; }
  .del span { width: 26px; height: 26px; border-radius: 50%; background: #5a4a50; color: #fff; font-size: 20px; line-height: 24px; text-align: center; }
  .add { justify-content: center; align-items: center; font-size: 34px; color: var(--sub); background: transparent; border: 1.5px dashed #4a3a3f; animation: none !important; --c: transparent; }
  .lift { position: fixed; z-index: 21; margin: 0; pointer-events: none; transform: scale(1.04); box-shadow: 0 16px 40px rgba(0,0,0,.5); }

  #dock { flex: none; border-top: 1px solid #2a2125; padding: 12px 0 calc(10px + env(safe-area-inset-bottom)); }
  #faders { display: flex; gap: 12px; overflow-x: auto; overscroll-behavior-x: contain; padding: 0 16px; scroll-padding-inline: 16px; scroll-snap-type: x proximity; scrollbar-width: none; }
  #faders::-webkit-scrollbar { display: none; }
  .fz { flex: none; width: 76px; display: flex; flex-direction: column; align-items: center; gap: 4px; scroll-snap-align: start; }
  .fader { position: relative; width: 76px; height: min(32vh, 240px); border-radius: 24px; background: #241b1f; border: 1px solid var(--line); overflow: hidden; touch-action: pan-x; cursor: ns-resize; user-select: none; -webkit-user-select: none; }
  .fill { position: absolute; left: 0; right: 0; bottom: 0; background: var(--c); box-shadow: 0 0 28px var(--c); }
  .pv { position: absolute; top: 10px; left: 0; right: 0; text-align: center; font-size: 13px; font-weight: 600; text-shadow: 0 1px 3px rgba(0,0,0,.6); }
  .fname { min-height: 44px; width: 100%; padding: 0 2px; border: 0; background: none; font-size: 13px; line-height: 1.2; }

  .scrim { position: fixed; inset: 0; z-index: 20; background: rgba(10,6,8,.55); -webkit-backdrop-filter: blur(8px); backdrop-filter: blur(8px); }
  .menu { position: fixed; z-index: 22; width: 220px; border-radius: 16px; overflow: hidden; background: rgba(46,36,40,.97); box-shadow: 0 16px 40px rgba(0,0,0,.5); }
  .menu button { display: block; width: 100%; min-height: 48px; padding: 0 16px; text-align: left; background: none; border: 0; border-bottom: 1px solid var(--line); }
  .menu button:last-child { border-bottom: 0; }
  .danger { color: #ff8a80 !important; }

  .panel { position: fixed; z-index: 21; left: 0; right: 0; bottom: 0; max-width: 560px; margin: 0 auto; max-height: 85dvh; overflow-y: auto; overscroll-behavior: contain;
    background: var(--panel); border-radius: 26px 26px 0 0; padding: 10px 20px calc(24px + env(safe-area-inset-bottom)); animation: up .22s ease-out; }
  .panel.still { animation: none; }
  @keyframes up { from { transform: translateY(40px); opacity: .4; } }
  .grab { width: 40px; height: 5px; border-radius: 3px; background: #4a3a3f; margin: 0 auto 14px; }
  .panel h2 { margin: 0 0 6px; font-size: 24px; letter-spacing: -0.01em; }
  .lead { margin: 0 0 14px; color: #d9cbc6; }
  .fl { display: block; margin: 14px 0 6px; font-size: 13px; color: var(--sub); }
  .fl b { color: var(--ink); font-weight: 600; }
  .fl input:not([type=range]), .fl select, .url input { display: block; width: 100%; margin-top: 6px; font: inherit; font-size: 16px; color: var(--ink); background: var(--bg); border: 1px solid var(--line); border-radius: 12px; padding: 11px 12px; }
  input[type=range] { display: block; width: 100%; height: 32px; margin-top: 4px; accent-color: var(--accent); }
  .seg { display: flex; padding: 3px; margin: 14px 0 0; background: var(--bg); border-radius: 12px; }
  .seg button { flex: 1; height: 40px; border: 0; border-radius: 10px; background: none; color: var(--sub); font-weight: 600; }
  .seg [aria-checked=true] { background: var(--line); color: var(--ink); }
  .sw { display: flex; flex-wrap: wrap; gap: 10px; }
  .sw button { width: 44px; height: 44px; border-radius: 50%; border: 2px solid transparent; background: var(--s); }
  .sw [aria-checked=true] { border-color: #fff; box-shadow: inset 0 0 0 3px var(--panel); }
  .row, .chips { display: flex; flex-wrap: wrap; gap: 10px; }
  .row { margin-top: 22px; }
  .btn { min-height: 44px; padding: 0 18px; border-radius: 22px; border: 1px solid var(--line); background: #2a2025; font-weight: 600; }
  .primary { background: var(--accent) !important; color: #2a1806 !important; border-color: var(--accent) !important; }
  .url { display: flex; gap: 8px; align-items: center; }
  .url input { margin: 0; flex: 1; }
  .steps { padding-left: 20px; color: #d9cbc6; }
  .steps li { margin: 6px 0; }
  .hint { color: var(--sub); font-size: 13px; }
  .rh { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
  .lr { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 52px; border-bottom: 1px solid #2e2428; }
  .lr.gone { opacity: .45; }
  .lr em { font-style: normal; font-size: 12px; color: var(--sub); margin-left: 6px; }
  .tg { flex: none; position: relative; width: 52px; height: 32px; border-radius: 16px; border: 0; background: var(--line); }
  .tg::after { content: ""; position: absolute; top: 3px; left: 3px; width: 26px; height: 26px; border-radius: 50%; background: #fff; transition: transform .15s; }
  .tg[aria-pressed=true] { background: var(--accent); }
  .tg[aria-pressed=true]::after { transform: translateX(20px); }

  .pair { padding: 24px 4px; }
  .pair ol { padding-left: 20px; color: #d9cbc6; }
  #toast { position: fixed; z-index: 30; left: 50%; bottom: calc(24px + env(safe-area-inset-bottom)); transform: translateX(-50%); width: max-content; max-width: calc(100vw - 32px);
    display: flex; gap: 14px; align-items: center; padding: 10px 16px; border-radius: 14px; background: #3a2d31; box-shadow: 0 8px 24px rgba(0,0,0,.4); font-size: 14px; }
  #toast button { border: 0; background: none; color: var(--accent); font-weight: 600; min-height: 32px; }
  [hidden] { display: none !important; }
  @media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation: none !important; transition: none !important; } }
</style>
</head>
<body>
<div id="app">
  <header>
    <h1 id="title">HueDeck</h1>
    <button id="done" hidden>Klar</button>
  </header>
  <main id="main">
    <div id="cards" aria-label="Kort"></div>
  </main>
  <nav id="dock" aria-label="Rum" hidden>
    <div id="faders"></div>
  </nav>
</div>
<div id="sheet" hidden></div>
<div id="menu" hidden></div>
<div id="toast" role="status" hidden></div>
<script>(${client.toString()})(${JSON.stringify(SWATCHES.map(({ id, name, css }) => ({ id, name, css })))});</script>
</body>
</html>`;

server.listen(PORT, '0.0.0.0', () => {
  console.log('HueDeck körs:');
  console.log(`  http://localhost:${PORT}`);
  lanIps().forEach(ip => console.log(`  http://${ip}:${PORT}   (från telefonen på samma wifi)`));
  console.log('Avsluta med Ctrl+C.');
});

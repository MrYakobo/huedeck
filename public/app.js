// HueDeck – webbappen. Serveras av hue.js från mappen public/.
(() => {
  let SW = []; // färger för kort, hämtas från servern
  const $ = s => document.querySelector(s);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');

  const main = $('#main');
  const cardsEl = $('#cards');
  const fadersEl = $('#faders');
  const sheetEl = $('#sheet');
  const menuEl = $('#menu');

  const S = { data: null, cards: [], edit: false, editRooms: false, sheet: null, menu: null, lan: [], port: 8080, fadeBusy: 0 };
  let timer = null;

  // ----- Ikoner (Lucide, se icons.js) -----

  const ICONS = window.ICONS || {};
  const ICON_NAMES = Object.keys(ICONS).filter(n => n !== 'triangle-alert'); // varningen är ingen kortikon
  const icon = (name, cls) => `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ICONS.lightbulb || ''}</svg>`;

  // Rummets typ ("class") från bryggan väljer ikon
  const CLASS_ICON = [
    [/living|lounge/i, 'sofa'], [/kitchen/i, 'cooking-pot'], [/dining/i, 'utensils'], [/kids|nursery/i, 'baby'],
    [/bedroom|guest/i, 'bed-double'], [/bath|toilet/i, 'bath'], [/hall|door|corridor|stair|floor|attic|garage/i, 'door-open'],
    [/office|computer|studio/i, 'monitor'], [/tv/i, 'tv'], [/garden|terrace|balcony|porch|pool|carport|driveway/i, 'trees'],
    [/music/i, 'music'], [/recreation|gym|party/i, 'party-popper'], [/home|house/i, 'house'],
  ];
  function roomIcon(id) {
    if (id === '0') return 'house';
    const g = groups()[id];
    const hit = g && CLASS_ICON.find(([re]) => re.test(g.class || ''));
    return hit ? hit[1] : 'lightbulb';
  }

  // Kortets namn väljer ikon om ingen är vald, annars rummets ikon
  const NAME_ICON = [
    [/sov|natt|sömn|god natt/, 'moon'], [/klä/, 'shirt'], [/film|bio|serie/, 'clapperboard'], [/tv/, 'tv'], [/läs|bok/, 'book-open'],
    [/middag|mat|lunch|frukost|äta/, 'utensils'], [/fest|party|disco/, 'party-popper'], [/musik/, 'music'], [/släck/, 'power'],
    [/morgon|vakna/, 'sunrise'], [/dag|klart/, 'sun'], [/fire|eld|brasa|glöd|mys/, 'flame'], [/kaffe|fika/, 'coffee'], [/romant|kärlek/, 'heart'],
  ];
  function cardIcon(c) {
    if (c.icon && ICONS[c.icon]) return c.icon;
    if (c.kind === 'off') return 'power';
    const n = (c.name || '').toLowerCase();
    const hit = NAME_ICON.find(([re]) => re.test(n));
    return hit ? hit[1] : roomIcon(c.group);
  }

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

  function groups() { return (S.data && S.data.groups) || {}; }
  const groupName = id => (id === '0' ? 'Hela hemmet' : (groups()[id] && groups()[id].name) || 'Okänt rum');
  function rooms() {
    const order = (S.data && S.data.roomOrder) || [];
    const pos = id => { const i = order.indexOf(id); return i < 0 ? 1e6 : i; };
    return Object.entries(groups())
      .filter(([, g]) => g.type === 'Room' || g.type === 'Zone')
      .sort((a, b) => pos(a[0]) - pos(b[0])
        || (a[1].type === b[1].type ? a[1].name.localeCompare(b[1].name, 'sv') : a[1].type === 'Room' ? -1 : 1));
  }
  // Ett rums läge räknas från lamporna, inte från det senaste kommandot till gruppen.
  // Annars blir zoner som överlappar fel: släcker du Hemma ska Allmänytor också visa 0.
  // Nivå = snittet av de tända lampornas ljusstyrka, som i Hue-appen. Lampor som inte nås räknas inte.
  function roomInfo(g) {
    const ls = ((g && g.lights) || []).map(l => S.data.lights[l]).filter(Boolean);
    const reach = ls.filter(l => l.state.reachable !== false);
    const on = reach.filter(l => l.state.on);
    const avg = list => Math.max(1, Math.round(list.reduce((a, l) => a + (l.state.bri || 254), 0) / list.length / 2.54));
    return {
      level: on.length ? avg(on) : 0,
      onLevel: reach.length ? avg(reach) : 100, // nivån rummet får om man tänder det
      gone: ls.filter(l => l.state.reachable === false).map(l => l.name),
      na: ls.length > 0 && reach.length === 0,
    };
  }
  const levelOf = g => roomInfo(g).level;

  // Uppdatera lampornas läge här direkt, så att alla fadrar som delar lampor följer med
  // medan man drar. Nästa hämtning från servern rättar till det som inte stämmer.
  function applyLocal(groupId, body) {
    const ids = groupId === '0' ? Object.keys(S.data.lights) : ((groups()[groupId] || {}).lights || []);
    for (const id of ids) {
      const st = S.data.lights[id] && S.data.lights[id].state;
      if (!st || st.reachable === false) continue;
      if ('on' in body) st.on = body.on;
      if (body.bri) { st.bri = body.bri; st.on = true; }
    }
    syncFaders();
  }
  function syncFaders() {
    fadersEl.querySelectorAll('.fader').forEach(f => {
      if (fd && fd.f === f) return;
      const g = groups()[f.dataset.g];
      if (g && !f.classList.contains('na')) showLevel(f, levelOf(g));
    });
  }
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
  // Färger kommer från servern som #rrggbb; allt annat ignoreras
  const safeColor = c => (/^#[0-9a-f]{6}$/i.test(c) ? c : null);

  // Kortets färger: scenens färger från bryggan, den valda färgen, eller grått för släck
  function cardColors(c) {
    if (c.kind === 'color') return [(SW.find(s => s.id === c.swatch) || SW[0] || {}).css || '#ffc988'];
    if (c.kind === 'off') return [];
    const pv = (S.data && S.data.previews && S.data.previews[c.scene]) || [];
    return pv.map(safeColor).filter(Boolean);
  }
  function cardColor(c) {
    if (c.kind === 'off') return '#8a7a80';
    return cardColors(c)[0] || '#ffb15a';
  }

  // Aktiva kort: servern vet vilka som fortfarande stämmer med lamporna.
  // Direkt efter ett tryck visas kortet som aktivt innan servern hunnit svara.
  let optimistic = null;
  function isActive(id) {
    if (optimistic && optimistic.id === id && Date.now() < optimistic.until) return true;
    return Boolean(S.data && S.data.active && S.data.active.includes(id));
  }
  function updateActive() {
    cardsEl.querySelectorAll('.card[data-id]').forEach(el => el.classList.toggle('active', isActive(el.dataset.id)));
  }
  // Användaren ändrade ett rum själv: kort som styr rummet är inte längre aktiva
  function clearActiveFor(groupId) {
    const hit = c => c.group === groupId || c.group === '0' || groupId === '0';
    if (optimistic && S.cards.some(c => c.id === optimistic.id && hit(c))) optimistic = null;
    if (S.data && S.data.active) S.data.active = S.data.active.filter(id => !S.cards.some(c => c.id === id && hit(c)));
    updateActive();
  }
  function cardSub(c) {
    if (c.kind === 'color') return `${groupName(c.group)} · ${c.bri} %`;
    if (c.kind === 'off') return `Släck · ${groupName(c.group)}`;
    return groupName(c.group);
  }
  const cardEl = id => cardsEl.querySelector(`.card[data-id="${CSS.escape(id)}"]`);
  const roomEl = id => fadersEl.querySelector(`.fz[data-g="${CSS.escape(id)}"]`);
  const findCard = id => S.cards.find(c => c.id === id);

  function baseUrl() {
    const local = /^(localhost|127\.|\[::1\])/.test(location.hostname);
    return local && S.lan[0] ? `http://${S.lan[0]}:${S.port}` : location.origin;
  }

  // ----- Start -----

  async function start() {
    try {
      const s = await api('GET', '/api/status');
      S.lan = s.lan || [];
      S.port = s.port || 8080;
      SW = s.swatches || [];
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
      if (S.data && S.data.roomOrder && !first) st.roomOrder = S.data.roomOrder;
      S.data = st;
      $('#title').textContent = st.name || 'HueDeck';
      const previews = JSON.stringify(st.previews || {});
      if (first) {
        S.cards = st.cards || [];
        renderCards();
      } else if (previews !== S.previewKey && !drag && !press) {
        renderCards();
      } else {
        updateActive();
      }
      S.previewKey = previews;
      renderFaders();
      if (S.sheet && S.sheet.type === 'room') renderSheet();
    } catch (e) {
      fail(e);
      if (/koppla igen/.test(e.message)) location.reload();
    }
  }

  function updateDone() {
    $('#done').hidden = !(S.edit || S.editRooms);
  }

  // ----- Kort -----

  function renderCards() {
    cardsEl.classList.toggle('edit', S.edit);
    updateDone();
    const html = S.cards.map((c, i) => {
      const colors = c.kind === 'scene' ? cardColors(c) : [];
      return `
      <div class="card${isActive(c.id) ? ' active' : ''}" data-id="${esc(c.id)}" role="button" tabindex="0" aria-label="${esc(c.name)}, ${esc(cardSub(c))}"
           style="--c:${cardColor(c)};--d:${-(i % 5) * 0.07}s">
        ${S.edit ? `<button class="del" data-del="${esc(c.id)}" aria-label="Ta bort ${esc(c.name)}"><span>−</span></button>` : ''}
        ${icon(cardIcon(c), 'ic')}
        ${colors.length > 1 ? `<span class="pal" aria-hidden="true">${colors.map(x => `<i style="background:${x}"></i>`).join('')}</span>` : ''}
        <span class="nm">${esc(c.name)}</span>
        <span class="sub">${esc(cardSub(c))}</span>
      </div>`;
    }).join('');
    const add = S.edit || !S.cards.length ? '<button class="card add" id="addCard" aria-label="Lägg till kort">+</button>' : '';
    cardsEl.innerHTML = html + add;
  }

  function setEdit(on) {
    if (S.edit === on) return;
    S.edit = on;
    renderCards();
  }

  function setEditRooms(on) {
    if (S.editRooms === on) return;
    S.editRooms = on;
    fadersEl.classList.toggle('edit', on);
    updateDone();
    renderFaders(true);
  }

  async function saveCards() {
    try {
      const r = await api('PUT', '/api/cards', { cards: S.cards });
      S.cards = r.cards;
    } catch (e) {
      fail(e);
    }
  }

  async function saveRooms(order) {
    S.data.roomOrder = order;
    try {
      await api('PUT', '/api/rooms', { order });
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
    optimistic = { id, until: Date.now() + 2500 };
    updateActive();
    try {
      await api('POST', `/api/cards/${id}/run`);
      setTimeout(() => refresh(false), 900);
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

  // ----- Tryck, långtryck och dra (kort och rum) -----

  let press = null; // något som hålls nere: { kind: 'card' | 'room', el, id, ... }
  let drag = null; // något som dras
  let fd = null; // en fader som dras uppåt eller nedåt

  function beginPress(kind, el, id, e) {
    press = { kind, el, id, x: e.clientX, y: e.clientY, pid: e.pointerId, long: false, moved: false };
    const editing = kind === 'card' ? S.edit : S.editRooms;
    if (!editing) {
      press.timer = setTimeout(() => {
        if (!press) return;
        press.long = true;
        press.el.classList.remove('down');
        fd = null;
        if (navigator.vibrate) navigator.vibrate(10);
        openMenu(press.kind, press.id);
      }, 450);
    }
  }

  cardsEl.addEventListener('pointerdown', e => {
    if (e.button > 0 || drag) return;
    if (e.target.closest('.del')) return;
    const el = e.target.closest('.card');
    if (!el || el.classList.contains('add')) return;
    el.classList.add('down');
    beginPress('card', el, el.dataset.id, e);
  });

  fadersEl.addEventListener('pointerdown', e => {
    if (e.button > 0 || drag) return;
    const fz = e.target.closest('.fz');
    if (!fz) return;
    beginPress('room', fz, fz.dataset.g, e);
    const f = e.target.closest('.fader');
    if (f && !S.editRooms && !f.classList.contains('na')) {
      if (senders[f.dataset.g]) senders[f.dataset.g].sent = null;
      fd = { f, id: f.dataset.g, x: e.clientX, y: e.clientY, pid: e.pointerId, start: Number(f.getAttribute('aria-valuenow')), moved: false, level: null };
    }
  });

  document.addEventListener('contextmenu', e => {
    const card = e.target.closest('.card[data-id]');
    const fz = e.target.closest('.fz');
    if (!card && !fz) return;
    e.preventDefault();
    if (card && !S.edit) openMenu('card', card.dataset.id);
    if (fz && !S.editRooms) openMenu('room', fz.dataset.g);
  });

  window.addEventListener('pointermove', e => {
    if (drag && e.pointerId === drag.pid) {
      drag.x = e.clientX;
      drag.y = e.clientY;
      return;
    }
    if (fd && e.pointerId === fd.pid) {
      moveFader(e);
      if (fd && fd.moved && press) {
        clearTimeout(press.timer);
        press = null;
      }
    }
    if (!press || e.pointerId !== press.pid) return;
    if (press.moved || Math.hypot(e.clientX - press.x, e.clientY - press.y) < 8) return;
    press.moved = true;
    clearTimeout(press.timer);
    press.el.classList.remove('down');
    const editing = press.kind === 'card' ? S.edit : S.editRooms;
    if (editing || press.long) {
      // Som på hemskärmen: håll och dra så går du in i ordna om-läget
      const { kind, id } = press;
      press = null;
      fd = null;
      closeMenu();
      if (kind === 'card') setEdit(true);
      else setEditRooms(true);
      startDrag(kind, id, e.clientX, e.clientY, e.pointerId);
    } else {
      press = null; // vanlig scroll, eller faderdrag som fd sköter
    }
  });

  window.addEventListener('pointerup', e => {
    if (drag && e.pointerId === drag.pid) return endDrag();
    if (fd && e.pointerId === fd.pid) endFader(false);
    if (!press || e.pointerId !== press.pid) return;
    clearTimeout(press.timer);
    press.el.classList.remove('down');
    const p = press;
    press = null;
    if (p.moved || p.long || p.kind !== 'card') return;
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
    if (drag || (fd && fd.moved) || (press && (press.long || (press.kind === 'card' ? S.edit : S.editRooms)))) e.preventDefault();
  }, { passive: false });

  function startDrag(kind, id, x, y, pid) {
    const box = kind === 'card' ? cardsEl : fadersEl;
    const el = kind === 'card' ? cardEl(id) : roomEl(id);
    if (!el) return;
    const r = el.getBoundingClientRect();
    drag = { kind, box, el, pid, dx: x - r.left, dy: y - r.top, x, y, tf: '' };
    el.classList.add('dragging');
    requestAnimationFrame(dragFrame);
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

  // Varje bildruta: scrolla vid kanten, byt plats med det som ligger under fingret och flytta det dragna
  function dragFrame() {
    if (!drag) return;
    const { box, el, kind, x, y } = drag;
    if (kind === 'card') {
      const m = main.getBoundingClientRect();
      if (y < m.top + 48) main.scrollTop -= 8;
      else if (y > m.bottom - 48) main.scrollTop += 8;
    } else {
      const f = box.getBoundingClientRect();
      if (x < f.left + 44) box.scrollLeft -= 8;
      else if (x > f.right - 44) box.scrollLeft += 8;
    }
    const g = box.getBoundingClientRect();
    const px = x - g.left - box.clientLeft + box.scrollLeft;
    const py = y - g.top - box.clientTop + box.scrollTop;
    const items = [...box.querySelectorAll(kind === 'card' ? '.card[data-id]' : '.fz')];
    for (const s of items) {
      if (s === el) continue;
      const inX = px >= s.offsetLeft && px <= s.offsetLeft + s.offsetWidth;
      const inY = kind === 'room' || (py >= s.offsetTop && py <= s.offsetTop + s.offsetHeight);
      if (inX && inY) {
        const from = items.indexOf(el);
        const to = items.indexOf(s);
        flip(items, () => (to > from ? s.after(el) : s.before(el)));
        break;
      }
    }
    const ty = kind === 'room' ? 0 : py - drag.dy - el.offsetTop;
    drag.tf = `translate(${px - drag.dx - el.offsetLeft}px, ${ty}px) scale(1.06)`;
    el.style.transform = drag.tf;
    requestAnimationFrame(dragFrame);
  }

  function endDrag() {
    const { el, tf, kind, box } = drag;
    drag = null;
    el.classList.remove('dragging');
    el.style.transform = '';
    if (!reduce.matches && tf) {
      el.animate([{ transform: tf }, { transform: 'translate(0, 0)' }], { duration: 200, easing: 'cubic-bezier(.2,.8,.2,1)' });
    }
    if (kind === 'card') {
      const ids = [...box.querySelectorAll('.card[data-id]')].map(c => c.dataset.id);
      const next = ids.map(findCard).filter(Boolean);
      if (next.map(c => c.id).join() !== S.cards.map(c => c.id).join()) {
        S.cards = next;
        saveCards();
      }
    } else {
      const order = [...box.querySelectorAll('.fz')].map(f => f.dataset.g);
      if (order.join() !== rooms().map(([id]) => id).join()) saveRooms(order);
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
  $('#dock').addEventListener('click', e => {
    if (S.editRooms && (e.target.id === 'dock' || e.target === fadersEl)) setEditRooms(false);
  });
  $('#done').onclick = () => {
    setEdit(false);
    setEditRooms(false);
  };

  // ----- Kontextmeny -----

  const MENUS = {
    card: [['shortcut', 'Lägg till som genväg'], ['edit', 'Redigera kort'], ['reorder', 'Ordna om kort'], ['delete', 'Ta bort', 'danger']],
    room: [['shortcut', 'Lägg till som genväg'], ['open', 'Scener och lampor'], ['reorder', 'Ordna om rum']],
  };

  function openMenu(kind, id) {
    if (S.menu && S.menu.id === id && S.menu.kind === kind) return;
    const el = kind === 'card' ? cardEl(id) : roomEl(id);
    if (!el) return;
    const r = el.getBoundingClientRect();
    S.menu = { kind, id, at: Date.now() };
    const items = MENUS[kind];
    const h = items.length * 49;
    const below = r.bottom + h + 16 < innerHeight;
    const top = below ? r.bottom + 10 : Math.max(12, r.top - h - 10);
    const left = Math.min(Math.max(12, r.left), innerWidth - 232);
    menuEl.innerHTML = `
      <div class="scrim" data-close></div>
      <div class="menu" role="menu" style="top:${top}px;left:${left}px">
        ${items.map(([act, label, cls]) => `<button role="menuitem" data-act="${act}"${cls ? ` class="${cls}"` : ''}>${label}</button>`).join('')}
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
    const { kind, id } = S.menu;
    closeMenu();
    const a = act.dataset.act;
    if (a === 'shortcut') openSheet({ type: 'shortcut', kind, id });
    else if (a === 'edit') openEditor(id);
    else if (a === 'open') openSheet({ type: 'room', id });
    else if (a === 'reorder') (kind === 'card' ? setEdit : setEditRooms)(true);
    else if (a === 'delete') deleteCard(id);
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
    else if (s.type === 'shortcut') body = shortcutHtml(s.kind, s.id);
    else if (s.type === 'room') body = roomHtml(s.id);
    if (!body) return closeSheet();
    const keep = sheetEl.querySelector('.panel');
    const scroll = keep ? keep.scrollTop : 0;
    // Behåll det man skrivit och var markören står när arket ritas om (rummen uppdateras var 4:e sekund)
    const typed = keep ? [...keep.querySelectorAll('input[id]')].map(el => [el.id, el.type === 'checkbox' ? el.checked : el.value]) : [];
    const focus = keep && keep.contains(document.activeElement) && document.activeElement.id ? document.activeElement : null;
    const caret = focus && focus.selectionStart != null ? [focus.selectionStart, focus.selectionEnd] : null;
    sheetEl.innerHTML = `<div class="scrim" data-close></div><div class="panel${keep ? ' still' : ''}" role="dialog" aria-modal="true"><div class="grab"></div>${body}</div>`;
    for (const [id, v] of typed) {
      const el = document.getElementById(id);
      if (el && el.type === 'checkbox') el.checked = v;
      else if (el && s.type === 'room') el.value = v;
    }
    if (focus) {
      const el = document.getElementById(focus.id);
      if (el) { el.focus({ preventScroll: true }); if (caret) el.setSelectionRange(...caret); }
    }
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
    else {
      setEdit(false);
      setEditRooms(false);
    }
  });

  // ----- Redigera kort -----

  function openEditor(id) {
    const c = id ? findCard(id) : null;
    const firstRoom = (rooms()[0] || ['0'])[0];
    const draft = c ? { ...c } : { id: '', name: '', kind: 'color', group: firstRoom, scene: '', bri: 60, swatch: 'varm', icon: '' };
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

  function iconPicker(d) {
    const auto = cardIcon({ ...d, icon: '' });
    return `
      <div class="fl">Ikon</div>
      <div class="ig" role="radiogroup" aria-label="Ikon">
        <button role="radio" data-icon="" aria-checked="${!d.icon}" aria-label="Automatisk">${icon(auto, '')}<small>Auto</small></button>
        ${ICON_NAMES.map(n => `<button role="radio" data-icon="${n}" aria-checked="${d.icon === n}" aria-label="${n}">${icon(n, '')}</button>`).join('')}
      </div>`;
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
      ${iconPicker(d)}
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
    const ic = e.target.closest('[data-icon]');
    if (ic) {
      d.icon = ic.dataset.icon;
      sheetEl.querySelectorAll('[data-icon]').forEach(b => b.setAttribute('aria-checked', String(b === ic)));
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

  function shortcutHtml(kind, id) {
    let name, url, lead;
    if (kind === 'room') {
      if (!groups()[id]) return '';
      name = groupName(id);
      url = `${baseUrl()}/rum/${id}`;
      lead = `Tänd eller släck ${name} direkt från låsskärmen, Kontrollcenter eller genom att knacka på telefonens baksida.`;
    } else {
      const c = findCard(id);
      if (!c) return '';
      name = c.name;
      url = `${baseUrl()}/kort/${c.id}`;
      lead = `Kör ${name} direkt från låsskärmen, Kontrollcenter eller genom att knacka på telefonens baksida.`;
    }
    return `
      <h2>Lägg till som genväg</h2>
      <p class="lead">${esc(lead)}</p>
      <div class="url"><input id="scUrl" readonly value="${esc(url)}" aria-label="Adress"><button class="btn primary" data-act="copy">Kopiera</button></div>
      <ol class="steps">
        <li>Öppna Genvägar och skapa en ny genväg.</li>
        <li>Sök på URL och lägg till "Hämta innehållet i URL". Klistra in adressen.</li>
        <li>Döp genvägen till ${esc(name)}.</li>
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

  // ----- Rum -----

  function roomHtml(id) {
    const g = groups()[id];
    if (!g) return '';
    const on = levelOf(g) > 0;
    const scenes = Object.entries(S.data.scenes || {})
      .filter(([, s]) => s.group === id && !s.recycle)
      .sort((a, b) => a[1].name.localeCompare(b[1].name, 'sv'));
    const lights = g.lights.map(l => [l, S.data.lights[l]]).filter(([, l]) => l);
    const info = roomInfo(g);
    const warn = info.na
      ? 'Inga lampor här nås just nu. De kan vara avstängda vid strömbrytaren eller för långt från bryggan.'
      : info.gone.length
        ? `${info.gone.join(', ')} nås inte. ${info.gone.length > 1 ? 'De' : 'Den'} kan vara ${info.gone.length > 1 ? 'avstängda' : 'avstängd'} vid strömbrytaren eller för långt från bryggan.`
        : '';
    return `
      <div class="rh">
        <div class="rt">${icon(roomIcon(id), '')}<h2>${esc(g.name)}</h2></div>
        ${info.na ? '' : `<button class="btn ${on ? '' : 'primary'}" data-room-toggle>${on ? 'Släck' : 'Tänd'}</button>`}
      </div>
      ${warn ? `<div class="warnbox" role="note">${icon('triangle-alert', '')}<span>${esc(warn)}</span></div>` : ''}
      ${scenes.length ? `<div class="fl">Scener</div><div class="chips">${scenes.map(([sid, s]) => `<button class="btn" data-scene="${esc(sid)}">${esc(s.name)}</button>`).join('')}</div>` : ''}
      <div class="fl">Lampor</div>
      ${lights.map(([lid, l]) => {
        const gone = l.state.reachable === false;
        return `<div class="lr${gone ? ' gone' : ''}"><span>${esc(l.name)}${gone ? ' <em>nås ej</em>' : ''}</span>
          <button class="tg" data-light="${esc(lid)}" aria-pressed="${!gone && Boolean(l.state.on)}" aria-label="Tänd eller släck ${esc(l.name)}"${gone ? ' disabled' : ''}></button></div>`;
      }).join('')}
      ${info.na ? '' : `
      <div class="fl">Spara ljuset som det är nu</div>
      <p class="hint">Ställ in lamporna som du vill ha dem och spara läget som en scen på bryggan. Den syns då också i Hue-appen.</p>
      <div class="url"><input id="newScene" placeholder="Namn på scenen" maxlength="32" autocomplete="off" aria-label="Namn på scenen"><button class="btn primary" data-save-scene>Spara</button></div>
      <label class="chk"><input type="checkbox" id="newSceneCard" checked> Lägg också till som kort</label>`}`;
  }

  async function roomClick(e) {
    const id = S.sheet.id;
    const g = groups()[id];
    if (e.target.closest('[data-room-toggle], [data-scene], [data-light]')) clearActiveFor(id);
    try {
      if (e.target.closest('[data-room-toggle]')) {
        const body = { on: !(levelOf(g) > 0) };
        applyLocal(id, body);
        await api('PUT', '/api/groups/' + id, body);
      } else if (e.target.closest('[data-scene]')) {
        await api('PUT', '/api/groups/' + id, { scene: e.target.closest('[data-scene]').dataset.scene });
      } else if (e.target.closest('[data-light]')) {
        const b = e.target.closest('[data-light]');
        const next = b.getAttribute('aria-pressed') !== 'true';
        b.setAttribute('aria-pressed', String(next));
        if (S.data.lights[b.dataset.light]) S.data.lights[b.dataset.light].state.on = next;
        syncFaders();
        await api('PUT', '/api/lights/' + b.dataset.light, { on: next });
      } else if (e.target.closest('[data-save-scene]')) {
        const input = document.getElementById('newScene');
        const name = input.value.trim() || 'Min scen';
        const r = await api('POST', '/api/scenes', { group: id, name });
        input.value = '';
        if (document.getElementById('newSceneCard').checked) {
          S.cards.push({ id: Math.random().toString(36).slice(2, 10), name: r.name, kind: 'scene', group: id, scene: r.id, bri: 60, swatch: 'varm', icon: '' });
          renderCards();
          await saveCards();
          toast(`Scenen ${r.name} är sparad och finns som kort`);
        } else {
          toast(`Scenen ${r.name} är sparad`);
        }
      } else return;
      setTimeout(() => refresh(false), 400);
    } catch (err) {
      fail(err);
    }
  }

  // ----- Fadrar -----

  function renderFaders(force) {
    if (!force && (fd || drag || Date.now() < S.fadeBusy)) return;
    if (drag && drag.kind === 'room') return;
    const list = rooms();
    fadersEl.innerHTML = list.length ? list.map(([id, g], i) => {
      const info = roomInfo(g);
      const lv = info.na ? 0 : info.level;
      const warn = !info.na && info.gone.length
        ? `<small class="warn">${icon('triangle-alert', '')}${info.gone.length} nås ej</small>` : '';
      return `
        <div class="fz" data-g="${esc(id)}" style="--d:${-(i % 5) * 0.07}s">
          <div class="fader${lv > 12 ? ' lit' : ''}${info.na ? ' na' : ''}" data-g="${esc(id)}" role="slider" tabindex="0"
               aria-label="Ljusstyrka ${esc(g.name)}${info.na ? ', nås ej' : ''}" ${info.na ? 'aria-disabled="true"' : ''}
               aria-valuemin="0" aria-valuemax="100" aria-valuenow="${lv}" style="--c:${safeColor((S.data.groupColors || {})[id]) || lightColor(g.action)}">
            <div class="fill" style="height:${lv}%"></div>
            <span class="pv">${info.na ? 'Nås ej' : lv ? lv + ' %' : 'Av'}</span>
            ${icon(roomIcon(id), 'fic')}
          </div>
          <button class="fname" data-room="${esc(id)}"><span>${esc(g.name)}</span>${warn}</button>
        </div>`;
    }).join('') : '<p class="hint">Inga rum på bryggan</p>';
  }

  function showLevel(f, lv) {
    f.querySelector('.fill').style.height = lv + '%';
    f.querySelector('.pv').textContent = lv ? lv + ' %' : 'Av';
    f.classList.toggle('lit', lv > 12);
    f.setAttribute('aria-valuenow', lv);
  }

  // Skickar alltid det senaste värdet: aldrig mer än ett anrop i taget per rum och
  // högst ett var 250:e ms, eftersom bryggan köar gruppkommandon som kommer för tätt.
  // Kort övergång (200 ms) så att stegen flyter ihop medan man drar.
  const senders = {};
  function sendLevel(id, lv) {
    S.fadeBusy = Date.now() + 1500;
    clearActiveFor(id);
    const s = senders[id] || (senders[id] = { busy: false, pending: null, last: 0, timer: null, sent: null });
    s.pending = lv;
    pump(id);
  }
  function pump(id) {
    const s = senders[id];
    if (s.busy || s.pending === null || s.timer) return;
    const wait = s.last + 250 - Date.now();
    if (wait > 0) {
      s.timer = setTimeout(() => { s.timer = null; pump(id); }, wait);
      return;
    }
    const lv = s.pending;
    s.pending = null;
    if (lv === s.sent) return;
    s.sent = lv;
    s.busy = true;
    s.last = Date.now();
    S.fadeBusy = Date.now() + 1500;
    applyLocal(id, lv > 0 ? { on: true, bri: toBri(lv) } : { on: false });
    api('PUT', '/api/groups/' + id, lv > 0 ? { on: true, bri: toBri(lv), transitiontime: 2 } : { on: false, transitiontime: 2 })
      .catch(fail)
      .finally(() => { s.busy = false; pump(id); });
  }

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
    sendLevel(fd.id, lv);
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
      showLevel(p.f, on ? 0 : roomInfo(g).onLevel);
      S.fadeBusy = Date.now() + 1500;
      clearActiveFor(p.id);
      applyLocal(p.id, { on: !on });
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
    if (b && !S.editRooms) openSheet({ type: 'room', id: b.dataset.room });
  });

  start();
})();

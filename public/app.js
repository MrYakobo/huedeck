// HueDeck – webbappen. Serveras av hue.js från mappen public/.
(() => {
  const $ = s => document.querySelector(s);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');

  const main = $('#main');
  const cardsEl = $('#cards');
  const fadersEl = $('#faders');
  const sheetEl = $('#sheet');
  const menuEl = $('#menu');

  const S = { data: null, cards: [], edit: false, editRooms: false, sheet: null, menu: null, lan: [], port: 8080, fadeBusy: 0, tab: 'home', own: [], draft: null };
  let timer = null;

  // ----- Ikoner (Lucide, se icons.js) -----

  const ICONS = window.ICONS || {};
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

  // Kortets färger: scenens färger, eller inga för släck
  function cardColors(c) {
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
    if (c.kind === 'off') return `Släck · ${groupName(c.group)}`;
    if (!c.scene) return `${groupName(c.group)} · välj en scen`;
    return groupName(c.group) + (c.bri ? ` · ${c.bri} %` : '');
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
      if (!s.paired) return renderPair(s);
      $('#dock').hidden = S.tab !== 'home';
      $('#tabs').hidden = false;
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
      if (S.tab === 'home') $('#title').textContent = st.name || 'HueDeck';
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
        ${icon(roomIcon(c.group), 'ic')}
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
    scene: [['rename', 'Byt namn', 'pencil'], ['delete', 'Ta bort', 'trash-2', 'danger']],
    card: [['shortcut', 'Lägg till som genväg', 'zap'], ['edit', 'Redigera kort', 'pencil'], ['reorder', 'Ordna om kort', 'move'], ['delete', 'Ta bort', 'trash-2', 'danger']],
    room: [['shortcut', 'Lägg till som genväg', 'zap'], ['open', 'Scener och lampor', 'sliders-horizontal'], ['reorder', 'Ordna om rum', 'move']],
  };

  function openMenu(kind, id) {
    if (S.menu && S.menu.id === id && S.menu.kind === kind) return;
    const el = kind === 'card' ? cardEl(id) : kind === 'room' ? roomEl(id) : sceneView.querySelector(`.spill[data-own="${CSS.escape(id)}"]`);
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
        ${items.map(([act, label, ic, cls]) => `<button role="menuitem" data-act="${act}"${cls ? ` class="${cls}"` : ''}><span>${label}</span>${icon(ic, '')}</button>`).join('')}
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
    else if (a === 'delete' && kind === 'scene') deleteScene(id);
    else if (a === 'delete') deleteCard(id);
    else if (a === 'rename') {
      (async () => {
        if (!S.draft || S.draft.id !== id) await selectScene(id);
        const input = document.getElementById('scName');
        if (input) { input.focus(); input.select(); }
      })();
    }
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
    else if (s.type === 'lamp') body = lampHtml(s);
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
    else if (s.type === 'lamp') lampClick(e);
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

  // Ett kort är en scen eller släck. Rum och scen väljs var för sig, så samma scen går att
  // använda i vilket rum som helst. Ikonen följer rummet.
  const BRI_CHOICES = [[0, 'Scenens'], [1, '1 %'], [5, '5 %'], [25, '25 %'], [50, '50 %'], [100, '100 %']];

  function openEditor(id) {
    const c = id ? findCard(id) : null;
    const firstRoom = (rooms()[0] || ['0'])[0];
    const draft = c ? { ...c, bri: c.bri || 0 } : { id: '', name: '', kind: 'scene', group: firstRoom, scene: '', bri: 0 };
    openSheet({ type: 'card', draft });
    centerSelected();
    loadLibrary();
  }

  async function loadLibrary() {
    try {
      S.library = await api('GET', '/api/library');
      if (S.sheet && S.sheet.type === 'card') {
        syncDraft();
        renderSheet();
        centerSelected();
      }
    } catch (e) {
      fail(e);
    }
  }

  function centerSelected() {
    sheetEl.querySelectorAll('.strip').forEach(strip => {
      const sel = strip.querySelector('[aria-checked=true]');
      if (sel) strip.scrollLeft = sel.offsetLeft - (strip.clientWidth - sel.offsetWidth) / 2;
    });
  }

  function sceneName(key) {
    const lib = S.library;
    const hit = lib && [...lib.presets, ...(lib.own || []), ...lib.bridge].find(x => x.key === key);
    if (hit) return hit.name;
    const own = key && key.startsWith('h:') && S.own.find(x => x.id === key.slice(2));
    return own ? own.name : key ? key.slice(2) : '';
  }

  // Kortets namn är scenens namn, eller "Släck <rum>". Samma regel som på servern.
  function cardNameFor(d) {
    if (d.kind === 'off') return d.group === '0' ? 'Släck allt' : 'Släck ' + groupName(d.group).toLowerCase();
    return sceneName(d.scene) || 'Välj en scen';
  }
  function updateTitle(d) {
    const t = document.getElementById('edTitle');
    if (t) t.textContent = cardNameFor(d);
  }

  function sceneTile(sc, sel) {
    const colors = (sc.colors || []).map(safeColor).filter(Boolean);
    const stripes = (colors.length ? colors : ['#3a2d31']).map(c => `<i style="background:${c}"></i>`).join('');
    return `<button role="radio" class="st" data-scene="${esc(sc.key)}" aria-checked="${sc.key === sel}"><span class="sp">${stripes}</span><span class="n">${esc(sc.name)}</span></button>`;
  }

  function sceneStrips(d) {
    const lib = S.library;
    if (!lib) return '<p class="hint">Hämtar scener …</p>';
    const own = [...(lib.own || [])];
    const fromBridge = [...lib.bridge];
    // Ett kort kan peka på en scen som inte visas i listan, till exempel bryggans egen Läsa
    if (d.scene && ![...lib.presets, ...own, ...fromBridge].some(x => x.key === d.scene)) {
      fromBridge.unshift({ key: d.scene, name: d.scene.slice(2), colors: (S.data.previews || {})[d.scene] || [] });
    }
    const strip = (list, label) => `<div class="strip" role="radiogroup" aria-label="${label}">${list.map(sc => sceneTile(sc, d.scene)).join('')}</div>`;
    return `
      <div class="sl">Dina scener</div>
      ${own.length ? strip(own, 'Dina scener') : '<p class="hint">Scener du gör i fliken Scener hamnar här.</p>'}
      <div class="sl">Färdiga</div>
      ${strip(lib.presets, 'Färdiga scener')}
      ${fromBridge.length ? `<div class="sl">Från bryggan</div>${strip(fromBridge, 'Scener från bryggan')}` : ''}`;
  }

  function editorHtml(d) {
    const places = [['0', 'Hela hemmet'], ...rooms().map(([id, g]) => [id, g.name])];
    return `
      <div class="hint">${d.id ? 'Redigera kort' : 'Nytt kort'}</div>
      <h2 id="edTitle">${esc(cardNameFor(d))}</h2>
      <div class="fl">Vad ska hända?</div>
      <div class="opts two" role="radiogroup" aria-label="Vad kortet gör">
        <button role="radio" data-kind="scene" aria-checked="${d.kind === 'scene'}">${icon('sparkles', '')}<span>Scen</span></button>
        <button role="radio" data-kind="off" aria-checked="${d.kind === 'off'}">${icon('power', '')}<span>Släck</span></button>
      </div>
      <div class="fl">Var</div>
      <div class="opts" role="radiogroup" aria-label="Rum">
        ${places.map(([id, n]) => `<button role="radio" data-group="${esc(id)}" aria-checked="${id === d.group}">${icon(roomIcon(id), '')}<span>${esc(n)}</span></button>`).join('')}
      </div>
      ${d.kind === 'scene' ? `
        <div class="fl">Scen</div>
        ${sceneStrips(d)}
        <div class="fl">Ljusstyrka</div>
        <div class="chips" role="radiogroup" aria-label="Ljusstyrka">
          ${BRI_CHOICES.map(([v, t]) => `<button role="radio" class="btn" data-bri="${v}" aria-checked="${(d.bri || 0) === v}">${t}</button>`).join('')}
        </div>` : ''}
      <div class="row actions">
        <button class="btn primary" data-act="save">Spara</button>
        ${d.kind === 'scene' ? '<button class="btn" data-act="test">Testa</button>' : ''}
        ${d.id ? '<button class="btn danger" data-act="del">Ta bort</button>' : ''}
      </div>`;
  }

  function syncDraft() {
    return S.sheet.draft;
  }

  function finalDraft() {
    const d = { ...syncDraft() };
    if (d.kind === 'scene' && !d.scene) throw new Error('Välj en scen först');
    d.name = cardNameFor(d);
    if (d.kind === 'off') { d.scene = ''; d.bri = 0; }
    return d;
  }

  // Markera ett val i en grupp utan att rita om arket, så att listorna inte hoppar
  function pick(btn, attr) {
    sheetEl.querySelectorAll(`[${attr}]`).forEach(b => b.setAttribute('aria-checked', String(b === btn)));
  }

  function editorClick(e) {
    const d = syncDraft();
    const kind = e.target.closest('[data-kind]');
    if (kind) {
      if (d.kind !== kind.dataset.kind) { d.kind = kind.dataset.kind; renderSheet(); centerSelected(); }
      return;
    }
    const g = e.target.closest('[data-group]');
    if (g) {
      d.group = g.dataset.group;
      pick(g, 'data-group');
      updateTitle(d);
      return;
    }
    const sc = e.target.closest('[data-scene]');
    if (sc) {
      d.scene = sc.dataset.scene;
      pick(sc, 'data-scene');
      updateTitle(d);
      return;
    }
    const b = e.target.closest('[data-bri]');
    if (b) {
      d.bri = Number(b.dataset.bri);
      pick(b, 'data-bri');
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
        saveCards().then(() => refresh(false));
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
          S.library = null;
          S.cards.push({ id: Math.random().toString(36).slice(2, 10), name: r.name, kind: 'scene', group: id, scene: 'b:' + r.name, bri: 0 });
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

  // ----- Flikar -----

  $('#tabs').innerHTML = `
    <button data-tab="home" aria-current="page">${icon('house', '')}<span>Hem</span></button>
    <button data-tab="scenes">${icon('palette', '')}<span>Scener</span></button>`;

  $('#tabs').addEventListener('click', e => {
    const b = e.target.closest('[data-tab]');
    if (b) setTab(b.dataset.tab);
  });

  function setTab(tab) {
    if (S.tab === tab) return;
    if (S.tab === 'scenes') flushSave();
    S.tab = tab;
    setEdit(false);
    setEditRooms(false);
    closeMenu();
    closeSheet();
    $('#tabs').querySelectorAll('[data-tab]').forEach(b => {
      if (b.dataset.tab === tab) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    });
    cardsEl.hidden = tab !== 'home';
    main.classList.toggle('tab-scenes', tab === 'scenes');
    $('#sceneView').hidden = tab !== 'scenes';
    $('#dock').hidden = tab !== 'home';
    $('#title').textContent = tab === 'home' ? (S.data && S.data.name) || 'HueDeck' : 'Scener';
    main.scrollTop = 0;
    if (tab === 'scenes') openScenes();
  }

  // ----- Scener-fliken -----
  //
  // En egen scen sparar ett läge för varje lampa i hemmet: { on, bri, hex eller ct }.
  // Lamporna ligger som prickar i ett färghjul (eller i en skiva för vita toner) och dras dit
  // de ska. Allt du ändrar syns direkt på lamporna, så att du ser scenen medan du bygger den.

  const sceneView = $('#sceneView');

  const stColor = st => (st.hex && safeColor(st.hex)) || ctColor(st.ct || 366);
  const ownColors = sc => [...new Set(Object.entries(sc.lights || {}).sort((a, b) => a[0] - b[0])
    .map(([, st]) => st).filter(st => st.on).map(stColor))].slice(0, 4);

  // Färghjulet: vinkeln (medurs från toppen) är kulören, avståndet från mitten är mättnaden
  function hsvHex(h, s) {
    const f = n => { const k = (n + h / 60) % 6; return 1 - s * Math.max(0, Math.min(k, 4 - k, 1)); };
    return '#' + [f(5), f(3), f(1)].map(v => Math.round(v * 255).toString(16).padStart(2, '0')).join('');
  }
  function hexHsv(hex) {
    const n = parseInt(hex.slice(1), 16);
    const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(v => v / 255);
    const max = Math.max(r, g, b);
    const d = max - Math.min(r, g, b);
    let h = 0;
    if (d) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return { h: (h * 60 + 360) % 360, s: max ? d / max : 0 };
  }
  // Vita toner: kallt överst, varmt nederst
  const CT_MIN = 153;
  const CT_MAX = 500;
  const ctToY = ct => 8 + ((Math.min(CT_MAX, Math.max(CT_MIN, ct)) - CT_MIN) / (CT_MAX - CT_MIN)) * 84;
  const yToCt = y => Math.round(CT_MIN + Math.min(1, Math.max(0, (y - 8) / 84)) * (CT_MAX - CT_MIN));

  const isWhite = st => !st.hex;
  const readable = hex => {
    const n = parseInt(String(hex).replace('#', ''), 16);
    if (Number.isNaN(n)) return '#1a1206';
    const lum = 0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255);
    return lum > 140 ? '#1a1206' : '#ffffff';
  };
  const toHex = c => {
    if (c.startsWith('#')) return c;
    const m = c.match(/\d+/g) || [255, 200, 120];
    return '#' + m.slice(0, 3).map(v => Number(v).toString(16).padStart(2, '0')).join('');
  };

  // Lampornas ordning: per rum, i samma ordning som fadrarna. Numren i hjulet följer listan.
  function lampGroups() {
    const roomList = rooms().filter(([, g]) => g.type === 'Room');
    const inRoom = new Set(roomList.flatMap(([, g]) => g.lights));
    const others = Object.keys(S.data.lights).filter(l => !inRoom.has(l));
    return [...roomList.map(([id, g]) => [id, g.name, g.lights.filter(l => S.data.lights[l])]),
      ...(others.length ? [['', 'Övriga lampor', others]] : [])];
  }
  function lampOrder() {
    const seen = new Set();
    return lampGroups().flatMap(([, , lids]) => lids).filter(l => !seen.has(l) && seen.add(l));
  }

  async function openScenes() {
    try {
      S.own = (await api('GET', '/api/hscenes')).scenes || [];
    } catch (e) {
      return fail(e);
    }
    if (S.draft && S.own.some(x => x.id === S.draft.id)) return renderSceneView();
    if (S.own.length) selectScene(S.own[0].id, false);
    else { S.draft = null; renderSceneView(); }
  }

  // Plus: en ny scen som heter "Ny scen", utifrån hur det lyser just nu. Sparas direkt.
  async function newScene() {
    try {
      await flushSave();
      const snap = await api('GET', '/api/hscenes/snapshot');
      const r = await api('PUT', '/api/hscenes', { name: 'Ny scen', lights: snap.lights });
      S.own = r.scenes || [];
      S.library = null;
      S.draft = JSON.parse(JSON.stringify(r.scene));
      afterLoad();
      const input = document.getElementById('scName');
      if (input) { input.focus(); input.select(); }
      refresh(false);
    } catch (e) {
      fail(e);
    }
  }

  async function selectScene(id, preview = true) {
    await flushSave();
    const sc = S.own.find(x => x.id === id);
    if (!sc) return;
    S.draft = JSON.parse(JSON.stringify(sc));
    for (const lid of Object.keys(S.data.lights)) {
      if (!S.draft.lights[lid]) S.draft.lights[lid] = { on: false, bri: 200, ct: 366 };
    }
    afterLoad();
    if (preview) api('POST', '/api/run', { card: { kind: 'scene', group: '0', scene: 'h:' + id } }).catch(fail);
  }

  function afterLoad() {
    S.dirty = false;
    S.whiteX = {};
    const order = lampOrder();
    if (!S.selLamp || !S.draft.lights[S.selLamp]) S.selLamp = order.find(l => S.draft.lights[l] && S.draft.lights[l].on) || order[0];
    const st = S.draft.lights[S.selLamp];
    S.wheelMode = st && isWhite(st) ? 'white' : 'color';
    renderSceneView();
  }

  // Ändringar sparas av sig själva en stund efter att man slutat ändra
  let saveTimer = null;
  function scheduleSave() {
    S.dirty = true;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveScene, 800);
  }
  async function flushSave() {
    clearTimeout(saveTimer);
    if (S.dirty) await saveScene();
  }
  async function saveScene() {
    const d = S.draft;
    if (!d || !d.id) return;
    S.dirty = false;
    try {
      const r = await api('PUT', '/api/hscenes', { id: d.id, name: d.name.trim() || 'Ny scen', lights: d.lights });
      S.own = r.scenes || [];
      S.library = null;
      updatePill(d.id);
    } catch (e) {
      S.dirty = true;
      fail(e);
    }
  }

  const pillWidth = name => `${Math.max(4, Math.min(18, (name || '').length + 1))}ch`;

  function pillHtml(sc, selected) {
    const colors = ownColors(sc);
    const dots = (colors.length ? colors : ['#3a2d31']).map(c => `<i style="background:${c}"></i>`).join('');
    if (selected) {
      return `<div class="spill sel" role="radio" aria-checked="true" data-own="${esc(sc.id)}"><span class="sw4">${dots}</span><input id="scName" value="${esc(sc.name)}" maxlength="32" autocomplete="off" enterkeyhint="done" aria-label="Scenens namn" style="width:${pillWidth(sc.name)}"></div>`;
    }
    return `<button role="radio" class="spill" data-own="${esc(sc.id)}" aria-checked="false"><span class="sw4">${dots}</span>${esc(sc.name)}</button>`;
  }

  // Uppdatera färgprickarna i scenens piller efter en sparning, utan att röra namnfältet
  function updatePill(id) {
    const sc = S.own.find(x => x.id === id);
    const pill = sceneView.querySelector(`.spill[data-own="${CSS.escape(id)}"] .sw4`);
    if (!sc || !pill) return;
    const colors = ownColors(sc);
    pill.innerHTML = (colors.length ? colors : ['#3a2d31']).map(c => `<i style="background:${c}"></i>`).join('');
  }

  async function deleteScene(id) {
    const sc = S.own.find(x => x.id === id);
    if (!sc) return;
    try {
      if (S.draft && S.draft.id === id) { clearTimeout(saveTimer); S.dirty = false; }
      S.own = (await api('DELETE', '/api/hscenes/' + id)).scenes || [];
      S.library = null;
      if (S.draft && S.draft.id === id) {
        if (S.own.length) await selectScene(S.own[0].id, false);
        else { S.draft = null; renderSceneView(); }
      } else renderSceneView();
      refresh(false);
      toast(`${sc.name} togs bort`, 'Ångra', async () => {
        try {
          const r = await api('PUT', '/api/hscenes', sc);
          S.own = r.scenes || [];
          S.library = null;
          await selectScene(sc.id, false);
          refresh(false);
        } catch (e) {
          fail(e);
        }
      });
    } catch (e) {
      fail(e);
    }
  }

  function renderSceneView() {
    const d = S.draft;
    const pills = S.own.map(sc => pillHtml(sc, d && sc.id === d.id)).join('');
    const strip = `
      <div class="strip scenes" role="radiogroup" aria-label="Dina scener">
        ${pills}
        <button class="spill add" data-new aria-label="Ny scen">${icon('plus', '')}</button>
      </div>`;
    if (!d) {
      sceneView.innerHTML = strip + '<div class="sempty"><p>Du har inga egna scener än.</p><p class="hint">Tryck på plus för att göra en scen utifrån hur det lyser just nu.</p></div>';
      return;
    }
    const roomOf = lampRooms();
    const chips = lampOrder().map((lid, i) => lampChip(lid, i + 1, roomOf[lid])).join('');
    sceneView.innerHTML = `
      ${strip}
      <div class="wheelwrap">
        <div class="modesw" role="radiogroup" aria-label="Färg eller vitt">
          <button role="radio" data-mode="color" aria-checked="${S.wheelMode === 'color'}">Färg</button>
          <button role="radio" data-mode="white" aria-checked="${S.wheelMode === 'white'}">Vitt</button>
        </div>
        <div class="wheel ${S.wheelMode}" id="wheel" aria-label="${S.wheelMode === 'color' ? 'Färghjul' : 'Vita toner, kallt överst och varmt nederst'}. Välj en lampa och dra den, eller tryck där den ska vara."></div>
      </div>
      <div class="strip lamps" role="radiogroup" aria-label="Lampor">${chips}</div>
      <div class="lampctl" id="lampctl"></div>`;
    renderDots();
    renderCtl();
    for (const st of sceneView.querySelectorAll('.strip')) {
      const sel = st.querySelector('[aria-checked=true]');
      if (sel) st.scrollLeft = sel.offsetLeft - (st.clientWidth - sel.offsetWidth) / 2;
    }
  }

  // Vilket rum varje lampa ligger i (första rummet om den finns i flera)
  function lampRooms() {
    const out = {};
    for (const [id, name, lids] of lampGroups()) for (const l of lids) if (!(l in out)) out[l] = id ? name : '';
    return out;
  }

  // Prickarna i hjulet: lamporna i det läge som visas (färg eller vitt)
  function dotPos(lid, st, i) {
    if (S.wheelMode === 'color') {
      const { h, s } = hexHsv(st.hex);
      const rad = (h * Math.PI) / 180;
      return [50 + 50 * s * Math.sin(rad), 50 - 50 * s * Math.cos(rad)];
    }
    const y = ctToY(st.ct || 366);
    const half = Math.sqrt(Math.max(0, 50 * 50 - (y - 50) ** 2)) - 6; // håll pricken inom cirkeln
    const x = S.whiteX[lid] ?? 50 + ((i % 5) - 2) * 9;
    return [Math.min(50 + half, Math.max(50 - half, x)), y];
  }

  function renderDots() {
    const wheel = document.getElementById('wheel');
    if (!wheel) return;
    const order = lampOrder();
    wheel.innerHTML = order.map((lid, i) => {
      const st = S.draft.lights[lid];
      if (!st || (S.wheelMode === 'white') !== isWhite(st)) return '';
      const [x, y] = dotPos(lid, st, i);
      const c = toHex(stColor(st));
      const sel = lid === S.selLamp;
      return `<span class="ldot${sel ? ' sel' : ''}${st.on ? '' : ' off'}" data-dot="${esc(lid)}"
        style="left:${x.toFixed(2)}%;top:${y.toFixed(2)}%;--c:${c};color:${readable(c)}" aria-hidden="true">${i + 1}</span>`;
    }).join('');
  }

  function lampChip(lid, num, room) {
    const l = S.data.lights[lid];
    const st = S.draft.lights[lid] || (S.draft.lights[lid] = { on: false, bri: 200, ct: 366 });
    const c = toHex(stColor(st));
    const gone = l.state.reachable === false;
    return `
      <button role="radio" class="lchip${st.on ? '' : ' off'}${gone ? ' gone' : ''}" data-sel="${esc(lid)}" aria-checked="${lid === S.selLamp}">
        <span class="cdot" style="--c:${c};color:${readable(c)}">${num}</span>
        <span class="lt"><span class="ln">${esc(l.name)}</span><span class="lroom">${gone ? 'Nås ej' : esc(room || '')}</span></span>
      </button>`;
  }

  // Ljusstyrka och av/på för den valda lampan
  function renderCtl() {
    const box = document.getElementById('lampctl');
    const lid = S.selLamp;
    const l = lid && S.data.lights[lid];
    if (!box || !l) { if (box) box.innerHTML = ''; return; }
    const st = S.draft.lights[lid];
    const pct = Math.max(1, Math.round((st.bri || 200) / 2.54));
    box.innerHTML = `
      <span class="cname">${esc(l.name)}</span>
      <input type="range" min="1" max="100" value="${pct}" data-sbri="${esc(lid)}" aria-label="Ljusstyrka ${esc(l.name)}">
      <button class="tg" data-stoggle="${esc(lid)}" aria-pressed="${st.on}" aria-label="Tänd eller släck ${esc(l.name)} i scenen"></button>`;
  }

  // Uppdatera en lampas kort (och reglagen om den är vald) utan att rita om allt
  function updateRow(lid) {
    const chip = sceneView.querySelector(`[data-sel="${CSS.escape(lid)}"]`);
    const st = S.draft.lights[lid];
    if (!chip || !st) return;
    const c = toHex(stColor(st));
    chip.classList.toggle('off', !st.on);
    const dot = chip.querySelector('.cdot');
    dot.style.setProperty('--c', c);
    dot.style.color = readable(c);
    if (lid === S.selLamp) {
      const tg = sceneView.querySelector('#lampctl [data-stoggle]');
      if (tg) tg.setAttribute('aria-pressed', String(st.on));
      const r = sceneView.querySelector('#lampctl [data-sbri]');
      if (r && document.activeElement !== r) r.value = Math.max(1, Math.round((st.bri || 200) / 2.54));
    }
  }

  function selectLamp(lid) {
    S.selLamp = lid;
    const st = S.draft.lights[lid];
    const mode = st && isWhite(st) ? 'white' : 'color';
    if (mode !== S.wheelMode) setWheelMode(mode);
    else renderDots();
    sceneView.querySelectorAll('.lchip').forEach(b => b.setAttribute('aria-checked', String(b.dataset.sel === lid)));
    const chip = sceneView.querySelector(`.lchip[data-sel="${CSS.escape(lid)}"]`);
    const strip = chip && chip.parentElement;
    if (strip && (chip.offsetLeft < strip.scrollLeft || chip.offsetLeft + chip.offsetWidth > strip.scrollLeft + strip.clientWidth)) {
      strip.scrollTo({ left: chip.offsetLeft - (strip.clientWidth - chip.offsetWidth) / 2, behavior: reduce.matches ? 'auto' : 'smooth' });
    }
    renderCtl();
  }

  function setWheelMode(mode) {
    S.wheelMode = mode;
    const wheel = document.getElementById('wheel');
    wheel.className = 'wheel ' + mode;
    sceneView.querySelectorAll('[data-mode]').forEach(b => b.setAttribute('aria-checked', String(b.dataset.mode === mode)));
    renderDots();
  }

  // Dra i hjulet: en prick flyttar sin lampa, en tom yta flyttar den valda lampan dit
  let wdrag = null;
  sceneView.addEventListener('pointerdown', e => {
    const wheel = e.target.closest('#wheel');
    if (!wheel || e.button > 0) return;
    e.preventDefault();
    const dot = e.target.closest('[data-dot]');
    const lid = dot ? dot.dataset.dot : S.selLamp;
    if (!lid || !S.draft.lights[lid]) return;
    if (lid !== S.selLamp) selectLamp(lid);
    wdrag = { lid, pid: e.pointerId, wheel };
    try { wheel.setPointerCapture(e.pointerId); } catch {}
    if (!dot) moveLamp(e.clientX, e.clientY);
  });
  sceneView.addEventListener('pointermove', e => {
    if (wdrag && e.pointerId === wdrag.pid) moveLamp(e.clientX, e.clientY);
  });
  const endWheel = e => { if (wdrag && e.pointerId === wdrag.pid) wdrag = null; };
  sceneView.addEventListener('pointerup', endWheel);
  sceneView.addEventListener('pointercancel', endWheel);

  function moveLamp(cx, cy) {
    const r = wdrag.wheel.getBoundingClientRect();
    const px = ((cx - r.left) / r.width) * 100;
    const py = ((cy - r.top) / r.height) * 100;
    const st = S.draft.lights[wdrag.lid];
    if (S.wheelMode === 'color') {
      const dx = px - 50;
      const dy = py - 50;
      const sat = Math.min(1, Math.hypot(dx, dy) / 50);
      const hue = ((Math.atan2(dx, -dy) * 180) / Math.PI + 360) % 360;
      st.hex = hsvHex(hue, sat);
      delete st.ct;
    } else {
      st.ct = yToCt(py);
      delete st.hex;
      S.whiteX[wdrag.lid] = px;
    }
    st.on = true;
    scheduleSave();
    renderDots();
    updateRow(wdrag.lid);
    liveLight(wdrag.lid);
  }

  // Skicka en lampas läge direkt, högst ungefär sex gånger i sekunden per lampa
  const liveSenders = {};
  function liveLight(lid) {
    const l = S.data.lights[lid];
    if (!l || l.state.reachable === false) return;
    const s = liveSenders[lid] || (liveSenders[lid] = { busy: false, pending: false, last: 0, timer: null });
    s.pending = true;
    pumpLight(lid);
  }
  function pumpLight(lid) {
    const s = liveSenders[lid];
    if (s.busy || !s.pending || s.timer) return;
    const wait = s.last + 160 - Date.now();
    if (wait > 0) {
      s.timer = setTimeout(() => { s.timer = null; pumpLight(lid); }, wait);
      return;
    }
    s.pending = false;
    s.busy = true;
    s.last = Date.now();
    const st = S.draft.lights[lid];
    const body = st.on ? { on: true, bri: st.bri, transitiontime: 2, ...(st.hex ? { hex: st.hex } : { ct: st.ct }) } : { on: false, transitiontime: 2 };
    Object.assign(S.data.lights[lid].state, { on: st.on, bri: st.bri });
    S.fadeBusy = Date.now() + 1500;
    api('PUT', '/api/lights/' + lid, body).catch(fail).finally(() => { s.busy = false; pumpLight(lid); });
  }

  sceneView.addEventListener('input', e => {
    const t = e.target;
    if (t.id === 'scName') {
      S.draft.name = t.value;
      t.style.width = pillWidth(t.value);
      scheduleSave();
      return;
    }
    if (t.dataset.sbri) {
      const st = S.draft.lights[t.dataset.sbri];
      st.bri = toBri(Number(t.value));
      st.on = true;
      scheduleSave();
      updateRow(t.dataset.sbri);
      renderDots();
      liveLight(t.dataset.sbri);
    }
  });

  sceneView.addEventListener('keydown', e => {
    if (e.target.id === 'scName' && e.key === 'Enter') e.target.blur();
  });

  sceneView.addEventListener('click', async e => {
    const t = e.target;
    if (t.closest('[data-new]')) return newScene();
    const own = t.closest('[data-own]');
    if (own) {
      if (scenePress && scenePress.fired) { scenePress = null; return; }
      if (S.draft && own.dataset.own === S.draft.id) return document.getElementById('scName').focus();
      return selectScene(own.dataset.own);
    }
    const mode = t.closest('[data-mode]');
    if (mode) return setWheelMode(mode.dataset.mode);
    const tog = t.closest('[data-stoggle]');
    if (tog) {
      const st = S.draft.lights[tog.dataset.stoggle];
      st.on = !st.on;
      scheduleSave();
      updateRow(tog.dataset.stoggle);
      renderDots();
      liveLight(tog.dataset.stoggle);
      return;
    }
    // Tryck på en lampa i raden väljer den i hjulet (efter ett långtryck öppnas arket istället)
    const chip = t.closest('[data-sel]');
    if (chip) {
      if (lampPress && lampPress.fired) { lampPress = null; return; }
      return selectLamp(chip.dataset.sel);
    }
  });

  // Långtryck på en scen: meny med Byt namn och Ta bort
  let scenePress = null;
  sceneView.addEventListener('pointerdown', e => {
    const pill = e.target.closest('.spill[data-own]');
    if (!pill || e.button > 0 || e.target.closest('input')) return;
    const p = { id: pill.dataset.own, x: e.clientX, y: e.clientY, pid: e.pointerId, fired: false };
    p.timer = setTimeout(() => {
      p.fired = true;
      if (navigator.vibrate) navigator.vibrate(10);
      openMenu('scene', p.id);
    }, 450);
    scenePress = p;
  });
  sceneView.addEventListener('pointermove', e => {
    if (scenePress && e.pointerId === scenePress.pid && !scenePress.fired
      && Math.hypot(e.clientX - scenePress.x, e.clientY - scenePress.y) > 8) {
      clearTimeout(scenePress.timer);
      scenePress = null;
    }
  });
  const endScenePress = e => {
    if (scenePress && e.pointerId === scenePress.pid) {
      clearTimeout(scenePress.timer);
      if (!scenePress.fired) scenePress = null;
    }
  };
  sceneView.addEventListener('pointerup', endScenePress);
  sceneView.addEventListener('pointercancel', endScenePress);
  sceneView.addEventListener('contextmenu', e => {
    const pill = e.target.closest('.spill[data-own]');
    if (!pill || e.target.closest('input')) return;
    e.preventDefault();
    openMenu('scene', pill.dataset.own);
  });

  // Långtryck på en lampa: byt namn och rum
  let lampPress = null;
  sceneView.addEventListener('pointerdown', e => {
    const chip = e.target.closest('.lchip');
    if (!chip || e.button > 0) return;
    const p = { id: chip.dataset.sel, x: e.clientX, y: e.clientY, pid: e.pointerId, fired: false };
    p.timer = setTimeout(() => {
      p.fired = true;
      if (navigator.vibrate) navigator.vibrate(10);
      openLampSheet(p.id);
    }, 450);
    lampPress = p;
  });
  sceneView.addEventListener('pointermove', e => {
    if (lampPress && e.pointerId === lampPress.pid && !lampPress.fired
      && Math.hypot(e.clientX - lampPress.x, e.clientY - lampPress.y) > 8) {
      clearTimeout(lampPress.timer);
      lampPress = null;
    }
  });
  const endLampPress = e => {
    if (lampPress && e.pointerId === lampPress.pid) {
      clearTimeout(lampPress.timer);
      if (!lampPress.fired) lampPress = null;
    }
  };
  sceneView.addEventListener('pointerup', endLampPress);
  sceneView.addEventListener('pointercancel', endLampPress);
  sceneView.addEventListener('contextmenu', e => {
    const chip = e.target.closest('.lchip');
    if (!chip) return;
    e.preventDefault();
    openLampSheet(chip.dataset.sel);
  });

  function lampRoom(lid) {
    const hit = Object.entries(groups()).find(([, g]) => g.type === 'Room' && g.lights.includes(lid));
    return hit ? hit[0] : '';
  }

  function openLampSheet(lid) {
    if (!S.data.lights[lid]) return;
    openSheet({ type: 'lamp', id: lid, name: S.data.lights[lid].name, room: lampRoom(lid) });
  }

  function lampHtml(s) {
    const roomList = rooms().filter(([, g]) => g.type === 'Room');
    return `
      <div class="hint">Lampa</div>
      <h2>${esc(S.data.lights[s.id].name)}</h2>
      <label class="fl">Namn<input id="lpName" value="${esc(s.name)}" maxlength="32" autocomplete="off"></label>
      <div class="fl">Rum</div>
      <div class="opts" role="radiogroup" aria-label="Rum">
        ${roomList.map(([id, g]) => `<button role="radio" data-lproom="${esc(id)}" aria-checked="${id === s.room}">${icon(roomIcon(id), '')}<span>${esc(g.name)}</span></button>`).join('')}
      </div>
      <div class="row actions"><button class="btn primary" data-lpsave>Spara</button></div>`;
  }

  async function lampClick(e) {
    const s = S.sheet;
    const nameInput = document.getElementById('lpName');
    if (nameInput) s.name = nameInput.value;
    const r = e.target.closest('[data-lproom]');
    if (r) {
      s.room = r.dataset.lproom;
      sheetEl.querySelectorAll('[data-lproom]').forEach(b => b.setAttribute('aria-checked', String(b === r)));
      return;
    }
    if (!e.target.closest('[data-lpsave]')) return;
    const name = s.name.trim();
    if (!name) return toast('Lampan behöver ett namn');
    try {
      await api('PUT', '/api/lamps/' + s.id, { name, room: s.room });
      closeSheet();
      await refresh(false);
      if (S.tab === 'scenes') renderSceneView();
      toast(`${name} är sparad`);
    } catch (err) {
      fail(err);
    }
  }

  start();
})();

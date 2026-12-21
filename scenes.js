// Scener och färger för HueDeck.
//
// En scen i HueDeck är inte låst till ett rum. Det finns tre sorters scener:
//   "p:<id>"   färdiga scener i HueDeck: färgerna fördelas över rummets lampor
//   "h:<id>"   egna scener, gjorda i Scener-fliken: ett läge per lampa i hela hemmet.
//              Körs scenen i ett rum används bara de lampor som finns i rummet.
//   "b:<namn>" scener på bryggan, utpekade med namn. Har rummet en egen scen med det
//              namnet körs den exakt, annars fördelas färgerna som för färdiga scener.

// ---------- Färdiga scener ----------

// Varje scen är en lista av lägen. ct = färgtemperatur (153 kall – 500 varm), hex = färg, bri = 1–254.
const PRESETS = [
  { id: 'lasa', name: 'Läsa', states: [{ ct: 300, bri: 254 }] },
  { id: 'koncentrera', name: 'Koncentrera', states: [{ ct: 233, bri: 254 }] },
  { id: 'avkoppling', name: 'Avkoppling', states: [{ ct: 447, bri: 144 }] },
  { id: 'dampat', name: 'Dämpat', states: [{ ct: 454, bri: 60 }] },
  { id: 'myspys', name: 'Myspys', states: [{ hex: '#ffa24c', bri: 120 }, { hex: '#ff7a3a', bri: 90 }] },
  { id: 'blomning', name: 'Varm blomning', states: [{ hex: '#ff9a76', bri: 150 }, { hex: '#ff6fa8', bri: 120 }, { hex: '#ffc46b', bri: 140 }] },
  { id: 'solnedgang', name: 'Solnedgång', states: [{ hex: '#ff7a3a', bri: 160 }, { hex: '#ff4f6d', bri: 120 }, { hex: '#ffb347', bri: 140 }] },
  { id: 'brasa', name: 'Brasa', states: [{ hex: '#ff5a1f', bri: 140 }, { hex: '#ff8c2e', bri: 110 }, { hex: '#e8341c', bri: 90 }] },
  { id: 'nordljus', name: 'Nordljus', states: [{ hex: '#2bd98a', bri: 140 }, { hex: '#2a6bff', bri: 110 }, { hex: '#8a4dff', bri: 100 }] },
  { id: 'hav', name: 'Hav', states: [{ hex: '#1f7bff', bri: 140 }, { hex: '#22c3d6', bri: 120 }, { hex: '#8fd3ff', bri: 120 }] },
  { id: 'lavendel', name: 'Lavendel', states: [{ hex: '#a27bff', bri: 130 }, { hex: '#ff8fd0', bri: 110 }] },
  { id: 'fest', name: 'Fest', states: [{ hex: '#ff2f92', bri: 220 }, { hex: '#7a3cff', bri: 220 }, { hex: '#18c8ff', bri: 220 }, { hex: '#ffd23f', bri: 220 }] },
  { id: 'nattlampa', name: 'Nattlampa', states: [{ hex: '#ff8a3d', bri: 3 }] },
  { id: 'rott', name: 'Dämpat rött', states: [{ hex: '#ff3b30', bri: 13 }] },
  { id: 'sova', name: 'Sova', states: [{ hex: '#ff2a1a', bri: 2 }] },
];

// ---------- Färger ----------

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

// CSS-färg (#rrggbb) till Hues färgrymd (xy)
function hexXy(hex) {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255]
    .map(v => v / 255)
    .map(c => (c > 0.04045 ? ((c + 0.055) / 1.055) ** 2.4 : c / 12.92));
  const X = r * 0.664511 + g * 0.154324 + b * 0.162028;
  const Y = r * 0.283881 + g * 0.668433 + b * 0.047685;
  const Z = r * 0.000088 + g * 0.07231 + b * 0.986039;
  const sum = X + Y + Z || 1;
  return [+(X / sum).toFixed(4), +(Y / sum).toFixed(4)];
}

// En lampas läge som CSS-färg, för förhandsvisning. Ljusstyrkan räknas inte med.
function stateCss(st) {
  if (!st || st.on === false) return null;
  if (st.hex) return st.hex;
  const mode = st.colormode || (st.xy ? 'xy' : st.hue != null ? 'hs' : st.ct ? 'ct' : '');
  if (mode === 'xy' && st.xy) return xyHex(st.xy);
  if (mode === 'hs' && st.hue != null) return hsHex(st.hue, st.sat ?? 254);
  if (st.ct) return ctHex(st.ct);
  return '#ffc988';
}

// Ett sparat läge ({ on, bri, hex | ct }) som kommando till en lampa
function lightBody(st, bri) {
  if (!st.on) return { on: false, transitiontime: 4 };
  const body = { on: true, bri: bri ? Math.max(1, Math.round(bri * 2.54)) : st.bri || 200, transitiontime: 4 };
  if (st.hex) body.xy = hexXy(st.hex);
  else if (st.ct) body.ct = st.ct;
  return body;
}

const uniqueColors = states => [...new Set(states.map(stateCss).filter(Boolean))].slice(0, 4);

// Rummets färg: den första tända lampans
function groupColors(groups, lights) {
  const out = {};
  for (const [id, g] of Object.entries(groups)) {
    const lit = (g.lights || []).map(l => lights[l] && lights[l].state).find(st => st && st.on);
    out[id] = stateCss(lit) || stateCss({ on: true, ...g.action });
  }
  return out;
}

// ---------- Scenbiblioteket ----------

module.exports = function createScenes({ bridge, base, firstError, ownScenes }) {
  const own = () => ownScenes() || [];
  const ownStates = sc => Object.entries(sc.lights || {}).sort((a, b) => a[0] - b[0]).map(([, st]) => st).filter(st => st.on);

  // Scenerna på bryggan, med lägen per lampa. Hämtas en gång per scen och sparas tills scenen ändras.
  const cache = new Map();

  async function bridgeScenes() {
    const scenes = await bridge('GET', `${base()}/scenes`);
    const list = Object.entries(scenes).filter(([, s]) => !s.recycle);
    await Promise.all(list.map(async ([id, s]) => {
      const stamp = s.lastupdated || '';
      const hit = cache.get(id);
      if (hit && hit.stamp === stamp) return;
      const d = await bridge('GET', `${base()}/scenes/${id}`).catch(() => null);
      const states = d && d.lightstates
        ? Object.entries(d.lightstates).sort((a, b) => a[0] - b[0]).map(([, st]) => st).filter(st => st.on !== false)
        : [];
      cache.set(id, { stamp, states });
    }));
    return list.map(([id, s]) => ({ id, name: s.name, type: s.type, group: s.group || '0', states: (cache.get(id) || {}).states || [] }));
  }

  // Alla scener att välja bland: de färdiga först, sedan bryggans, en per namn
  async function library() {
    const presetNames = new Set(PRESETS.map(p => p.name.toLowerCase()));
    const seen = new Set();
    const fromBridge = [];
    for (const s of (await bridgeScenes()).sort((a, b) => a.name.localeCompare(b.name, 'sv'))) {
      const key = s.name.trim().toLowerCase();
      if (!s.states.length || presetNames.has(key) || seen.has(key)) continue;
      seen.add(key);
      fromBridge.push({ key: 'b:' + s.name, name: s.name, colors: uniqueColors(s.states) });
    }
    return {
      presets: PRESETS.map(p => ({ key: 'p:' + p.id, name: p.name, colors: uniqueColors(p.states) })),
      own: own().map(sc => ({ key: 'h:' + sc.id, name: sc.name, colors: uniqueColors(ownStates(sc)) })),
      bridge: fromBridge,
    };
  }

  // Färgerna för de scener som korten använder
  async function previews(cards) {
    const keys = [...new Set(cards.filter(c => c.kind === 'scene' && c.scene).map(c => c.scene))];
    const out = {};
    for (const k of keys) out[k] = uniqueColors((await statesFor(k)) || []);
    return out;
  }

  // Lägen för en scennyckel, eller null om scenen inte finns
  async function statesFor(key) {
    if (key.startsWith('h:')) {
      const sc = own().find(x => x.id === key.slice(2));
      return sc ? ownStates(sc) : null;
    }
    if (key.startsWith('p:')) {
      const p = PRESETS.find(x => x.id === key.slice(2));
      return p ? p.states : null;
    }
    const name = key.slice(2).trim().toLowerCase();
    const hit = (await bridgeScenes()).find(s => s.name.trim().toLowerCase() === name && s.states.length);
    return hit ? hit.states : null;
  }

  // Kör en scen i ett rum (group '0' = hela hemmet). bri = 1–100 skriver över scenens ljusstyrka, 0 = scenens egen.
  async function run(key, group, bri) {
    if (key.startsWith('h:')) return runOwn(key.slice(2), group, bri);
    // Bryggans egen scen för just det här rummet, om den finns och ljusstyrkan inte är ändrad
    if (key.startsWith('b:') && !bri) {
      const name = key.slice(2).trim().toLowerCase();
      const own = (await bridgeScenes()).find(s => s.name.trim().toLowerCase() === name
        && (group === '0' ? s.type === 'LightScene' || s.group === '0' : s.group === group));
      if (own) {
        const r = await bridge('PUT', `${base()}/groups/${group}/action`, { scene: own.id });
        const err = firstError(r);
        if (err) throw new Error(err.description);
        return;
      }
    }

    const states = await statesFor(key);
    if (!states || !states.length) throw new Error('Scenen finns inte längre');

    const [groups, lights] = await Promise.all([bridge('GET', `${base()}/groups`), bridge('GET', `${base()}/lights`)]);
    const ids = (group === '0' ? Object.keys(lights) : ((groups[group] || {}).lights || []))
      .filter(id => lights[id] && lights[id].state.reachable !== false)
      .sort((a, b) => a - b);
    if (!ids.length) throw new Error('Inga lampor här nås just nu');

    // En lampa i taget: bryggan klarar ungefär tio lampkommandon per sekund
    for (const [i, id] of ids.entries()) {
      const st = states[i % states.length];
      const body = { on: true, bri: bri ? Math.max(1, Math.round(bri * 2.54)) : st.bri || 200, transitiontime: 4 };
      if (st.hex) body.xy = hexXy(st.hex);
      else if (st.xy) body.xy = st.xy;
      else if (st.hue != null) Object.assign(body, { hue: st.hue, sat: st.sat ?? 254 });
      else if (st.ct) body.ct = st.ct;
      await bridge('PUT', `${base()}/lights/${id}/state`, body).catch(() => null);
    }
  }

  // Egen scen: varje lampa får sitt sparade läge. Bara lamporna i rummet (eller hela hemmet för '0').
  async function runOwn(id, group, bri) {
    const sc = own().find(x => x.id === id);
    if (!sc) throw new Error('Scenen finns inte längre');
    const [groups, lights] = await Promise.all([bridge('GET', `${base()}/groups`), bridge('GET', `${base()}/lights`)]);
    const ids = (group === '0' ? Object.keys(lights) : ((groups[group] || {}).lights || []))
      .filter(id => sc.lights[id] && lights[id] && lights[id].state.reachable !== false)
      .sort((a, b) => a - b);
    if (!ids.length) throw new Error('Scenen har inga lampor som nås här');
    for (const id of ids) {
      const st = sc.lights[id];
      const body = lightBody(st, bri);
      await bridge('PUT', `${base()}/lights/${id}/state`, body).catch(() => null);
    }
  }

  // Gamla kort från tidigare versioner: scen-id från bryggan blir scenens namn, färgkort blir en färdig scen
  const SWATCH_PRESET = { varm: 'avkoppling', neutral: 'lasa', kall: 'koncentrera', barnsten: 'myspys', glod: 'brasa', rod: 'rott', rosa: 'blomning', lila: 'lavendel', bla: 'hav' };
  function migrate(card, scenes) {
    if (card.kind === 'color') {
      return { ...card, kind: 'scene', scene: 'p:' + (SWATCH_PRESET[card.swatch] || 'avkoppling') };
    }
    if (card.kind === 'scene' && card.scene && !/^[pbh]:/.test(card.scene)) {
      const s = scenes[card.scene];
      return { ...card, scene: s ? 'b:' + s.name : '', bri: 0 };
    }
    return card;
  }

  // Scenens namn utifrån nyckeln
  function sceneName(key) {
    if (!key) return '';
    if (key.startsWith('h:')) return (own().find(x => x.id === key.slice(2)) || {}).name || '';
    if (key.startsWith('p:')) return (PRESETS.find(p => p.id === key.slice(2)) || {}).name || '';
    return key.slice(2);
  }

  return { library, previews, run, migrate, sceneName, groupColors, stateCss, PRESETS };
};

// Hjälpare som servern också använder
module.exports.hexXy = hexXy;
module.exports.stateCss = stateCss;
module.exports.lightBody = lightBody;

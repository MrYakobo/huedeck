// Låtsasbrygga för demoläget: node hue.js --demo
// Svarar som Hue-bryggans API (v1) med påhittade rum, lampor och scener,
// och håller allt i minnet så att ändringar syns direkt i appen.

module.exports = function createFakeBridge() {
  const ct = (bri, ct) => ({ on: true, bri, colormode: 'ct', ct });
  const hs = (bri, hue, sat) => ({ on: true, bri, colormode: 'hs', hue, sat });
  const off = { on: false };

  const lights = {
    1: { name: 'Golvlampa', room: 1, state: ct(190, 420) },
    2: { name: 'Hyllan', room: 1, state: ct(150, 450) },
    3: { name: 'Taklampa', room: 1, state: { ...off }, reachable: false },
    4: { name: 'Pendlar', room: 2, state: ct(130, 330) },
    5: { name: 'Bänkbelysning', room: 2, state: ct(200, 300) },
    6: { name: 'Nattlampa', room: 3, state: hs(20, 0, 254) },
    7: { name: 'Taklampa', room: 3, state: { ...off } },
    8: { name: 'Taklampa', room: 4, state: ct(200, 370) },
    9: { name: 'Sänglampa', room: 5, state: { ...off } },
    10: { name: 'Taklampa', room: 5, state: { ...off } },
    11: { name: 'Spegel', room: 6, state: { ...off } },
    12: { name: 'Fönsterlampa', room: 7, state: ct(110, 440), reachable: false },
  };

  const rooms = {
    1: { name: 'Vardagsrum', class: 'Living room' },
    2: { name: 'Kök', class: 'Kitchen' },
    3: { name: 'Barnrum', class: 'Kids bedroom' },
    4: { name: 'Hall', class: 'Hallway' },
    5: { name: 'Sovrum', class: 'Bedroom' },
    6: { name: 'Badrum', class: 'Bathroom' },
    7: { name: 'Kontor', class: 'Office' },
    // Zoner: egna listor med lampor, som kan överlappa rummen och varandra
    8: { name: 'Allmänytor', class: 'Other', zone: true, lights: ['1', '2', '3', '4', '5', '6', '7', '8', '11', '12'] },
    9: { name: 'Hemma', class: 'Home', zone: true, lights: ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12'] },
  };

  const xy = (bri, x, y) => ({ on: true, bri, colormode: 'xy', xy: [x, y] });

  // Varje scen sätter ett läge på lamporna i sitt rum: samma för alla (set) eller per lampa (lights)
  const scenes = {
    s1: { name: 'Sova', group: '3', set: hs(3, 0, 254) },
    s2: { name: 'Läsa', group: '3', set: ct(230, 300) },
    s3: { name: 'Myspys', group: '1', lights: { 1: hs(140, 5500, 230), 2: hs(90, 2800, 254), 3: { ...off } } },
    s4: { name: 'Läsa', group: '1', set: ct(254, 300) },
    s5: { name: 'Solnedgång', group: '1', lights: { 1: xy(160, 0.58, 0.38), 2: xy(120, 0.45, 0.25), 3: xy(90, 0.52, 0.41) } },
    s6: { name: 'Koncentrera', group: '2', set: ct(254, 233) },
    s7: { name: 'Kväll', group: '2', set: ct(90, 454) },
    s8: { name: 'Natt', group: '5', set: hs(15, 2800, 254) },
    s9: { name: 'Fokus', group: '7', set: ct(254, 200) },
    s10: { name: 'Nordljus', group: '5', lights: { 9: xy(140, 0.17, 0.55), 10: xy(110, 0.16, 0.10) } },
  };
  const sceneState = (sc, l) => (sc.lights ? sc.lights[l] || { ...off } : sc.set);

  const roomLights = id => (rooms[id] && rooms[id].lights) || Object.keys(lights).filter(l => String(lights[l].room) === String(id));

  function groupView(id) {
    const ids = roomLights(id);
    const on = ids.filter(l => lights[l].state.on);
    const first = lights[on[0] || ids[0]];
    return {
      name: rooms[id].name,
      class: rooms[id].class,
      type: rooms[id].zone ? 'Zone' : 'Room',
      lights: ids,
      state: { any_on: on.length > 0, all_on: on.length === ids.length },
      action: { ...first.state, on: on.length > 0 },
    };
  }

  function applyState(l, body) {
    const s = lights[l].state;
    if (body.scene) return;
    if ('on' in body) s.on = body.on;
    if (body.bri !== undefined) { s.bri = body.bri; s.on = body.on !== false; }
    if (body.ct !== undefined && body.xy === undefined) { s.ct = body.ct; s.colormode = 'ct'; delete s.xy; }
    if (body.xy !== undefined) { s.xy = body.xy; s.colormode = 'xy'; }
    if (body.hue !== undefined) { s.hue = body.hue; s.sat = body.sat ?? s.sat ?? 254; s.colormode = 'hs'; delete s.xy; }
    if (s.on && !s.bri) s.bri = 200;
    if (s.on && !s.colormode) Object.assign(s, { colormode: 'ct', ct: 400 });
  }

  function recall(sceneId) {
    const sc = scenes[sceneId];
    if (!sc) return false;
    for (const l of sc.lights ? Object.keys(sc.lights) : roomLights(sc.group)) lights[l].state = { ...sceneState(sc, l) };
    return true;
  }

  const ok = [{ success: {} }];
  const notFound = what => [{ error: { type: 3, description: `resource, ${what}, not available` } }];

  async function handle(method, path, body) {
    // Lite fördröjning, ungefär som en riktig brygga
    await new Promise(r => setTimeout(r, 30 + Math.random() * 40));

    if (method === 'POST' && path === '/api') return [{ success: { username: 'demo' } }];
    const [, , , kind, id, sub] = path.split('/'); // /api/<user>/<kind>/<id>/<sub>

    if (method === 'GET') {
      if (kind === 'config') return { name: 'Demohemmet' };
      if (kind === 'lights') {
        const view = l => ({ name: lights[l].name, state: { ...lights[l].state, reachable: lights[l].reachable !== false } });
        if (id) return lights[id] ? view(id) : notFound(path);
        return Object.fromEntries(Object.keys(lights).map(l => [l, view(l)]));
      }
      if (kind === 'groups') {
        if (id) return rooms[id] ? groupView(id) : notFound(path);
        return Object.fromEntries(Object.keys(rooms).map(g => [g, groupView(g)]));
      }
      if (kind === 'scenes') {
        if (id) {
          const sc = scenes[id];
          if (!sc) return notFound(path);
          const states = Object.fromEntries((sc.lights ? Object.keys(sc.lights) : roomLights(sc.group)).map(l => {
            const { colormode, ...st } = sceneState(sc, l);
            return [l, st];
          }));
          return { name: sc.name, type: 'GroupScene', group: sc.group, lightstates: states, lastupdated: '2026-12-21T12:00:00' };
        }
        return Object.fromEntries(Object.entries(scenes).map(([sid, s]) => [sid, { name: s.name, type: 'GroupScene', group: s.group, lastupdated: '2026-12-21T12:00:00' }]));
      }
      return notFound(path);
    }

    if (method === 'POST' && kind === 'scenes' && !id) {
      const sid = 'n' + (Object.keys(scenes).length + 1);
      const states = body.lightstates || {};
      const mode = st => (st.xy ? 'xy' : st.hue != null ? 'hs' : st.ct ? 'ct' : undefined);
      scenes[sid] = {
        name: String(body.name || 'Scen'),
        group: body.type === 'GroupScene' ? String(body.group) : '0',
        lights: Object.fromEntries(Object.entries(states).map(([l, st]) => [l, { ...st, colormode: mode(st) }])),
      };
      return [{ success: { id: sid } }];
    }

    // Byt namn på en lampa
    if (method === 'PUT' && kind === 'lights' && id && !sub) {
      if (!lights[id]) return notFound(path);
      if (body.name) lights[id].name = String(body.name).slice(0, 32);
      return ok;
    }

    // Ändra vilka lampor som ligger i ett rum eller en zon
    if (method === 'PUT' && kind === 'groups' && id && !sub && Array.isArray(body.lights)) {
      const g = rooms[id];
      if (!g) return notFound(path);
      if (g.zone) g.lights = body.lights.map(String);
      else {
        for (const l of Object.keys(lights)) {
          if (String(lights[l].room) === id && !body.lights.includes(l)) lights[l].room = null;
        }
        for (const l of body.lights) if (lights[l]) lights[l].room = Number(id);
      }
      return ok;
    }

    if (method === 'PUT' && kind === 'groups' && sub === 'action') {
      if (body.scene) return recall(body.scene) ? ok : notFound(body.scene);
      const ids = id === '0' ? Object.keys(lights) : rooms[id] ? roomLights(id) : null;
      if (!ids) return notFound(path);
      ids.forEach(l => applyState(l, body));
      return ok;
    }

    if (method === 'PUT' && kind === 'lights' && sub === 'state') {
      if (!lights[id]) return notFound(path);
      applyState(id, body);
      return ok;
    }

    return notFound(path);
  }

  return handle;
};

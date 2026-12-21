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
    3: { name: 'Taklampa', room: 1, state: { ...off } },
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
  };

  // Varje scen sätter ett läge på alla lampor i sitt rum
  const scenes = {
    s1: { name: 'Sova', group: '3', set: hs(3, 0, 254) },
    s2: { name: 'Läsa', group: '3', set: ct(230, 300) },
    s3: { name: 'Myspys', group: '1', set: hs(110, 5500, 230) },
    s4: { name: 'Läsa', group: '1', set: ct(254, 300) },
    s5: { name: 'Dämpat', group: '1', set: ct(50, 454) },
    s6: { name: 'Koncentrera', group: '2', set: ct(254, 233) },
    s7: { name: 'Kväll', group: '2', set: ct(90, 454) },
    s8: { name: 'Natt', group: '5', set: hs(15, 2800, 254) },
    s9: { name: 'Fokus', group: '7', set: ct(254, 200) },
  };

  const roomLights = id => Object.keys(lights).filter(l => String(lights[l].room) === String(id));

  function groupView(id) {
    const ids = roomLights(id);
    const on = ids.filter(l => lights[l].state.on);
    const first = lights[on[0] || ids[0]];
    return {
      name: rooms[id].name,
      class: rooms[id].class,
      type: 'Room',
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
    if (body.ct !== undefined) { s.ct = body.ct; s.colormode = 'ct'; }
    if (body.hue !== undefined) { s.hue = body.hue; s.sat = body.sat ?? s.sat ?? 254; s.colormode = 'hs'; }
    if (s.on && !s.bri) s.bri = 200;
    if (s.on && !s.colormode) Object.assign(s, { colormode: 'ct', ct: 400 });
  }

  function recall(sceneId) {
    const sc = scenes[sceneId];
    if (!sc) return false;
    for (const l of roomLights(sc.group)) lights[l].state = { ...sc.set };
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
        return Object.fromEntries(Object.entries(scenes).map(([sid, s]) => [sid, { name: s.name, type: 'GroupScene', group: s.group }]));
      }
      return notFound(path);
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

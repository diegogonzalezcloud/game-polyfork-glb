// Generación del mundo (aleatoria con semilla) y construcción a partir de su descripción.
// La "descripción" es lo que se guarda en el archivo .juego: kit, semilla, objetos y personajes.
import * as THREE from 'three';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { FOOD_RE } from './polyfork.js';

export const ARENA = 30;   // metros de lado del recinto

// Herramientas de Polyfork: se cogen (E) y con ellas se rompe CUALQUIER cosa (J / clic)
export const TOOLS = [
  { id: 'war-hammer-656ffd', title: 'Martillo', emoji: '🔨', mass: 4 },
  { id: 'stone-headed-maul-27e8cf', title: 'Mazo de piedra', emoji: '🔨', mass: 8 },
  { id: 'axe-b545d6', title: 'Hacha', emoji: '🪓', mass: 2.5 },
  { id: 'mining-pickaxe-90bdf6', title: 'Pico', emoji: '⛏️', mass: 3 },
  { id: 'mining-shovel-44b6d0', title: 'Pala', emoji: '🪏', mass: 4 },
];
export function toolRecs(r, n = 2) {
  const pool = [...TOOLS], out = [];
  for (let i = 0; i < n && pool.length; i++) {
    const t = pool.splice(Math.floor(r() * pool.length), 1)[0];
    out.push({ id: t.id, title: t.title, cls: 'tool', tool: t.emoji, pos: null, rotY: r() * 6.28,
               kind: 'dynamic', mass: t.mass, scale: 1.3 });
  }
  return out;
}

// Generador pseudoaleatorio con semilla (mismo número = mismo mundo)
export function rng(seed) {
  let a = (seed >>> 0) || 1;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = (r, arr) => arr[Math.floor(r() * arr.length)];
const isFence = a => /fence|wall|hedge|railing|barrier/i.test(a.title) && a.size && a.size[0] >= 0.9 && a.size[1] < 2.5;
const isFlat = a => a.size && a.size[1] < 0.12;

export function groundColorFor(kitTitle = '') {
  const t = kitTitle.toLowerCase();
  if (/snow|alpine|christmas/.test(t)) return '#e8eef5';
  if (/city|york|tokyo|office|construction|space|transit|hospital|airport|stadium|skate|restaurant/.test(t)) return '#9aa1a8';
  if (/coast|beach|pirate|island|reef/.test(t)) return '#e9d8a6';
  if (/dragon|crypt|halloween|dungeon|grimlight/.test(t)) return '#6b6f5e';
  return '#8fc56b';
}

// Crea la descripción de un mundo nuevo a partir de los assets de un kit.
// full=true ("Kit completo"): todas las piezas del kit al menos una vez, recinto a medida y,
// si el kit trae terreno propio, se usa como suelo.
export function generate({ seed, kit, assets, density = 1, full = false, npcPool = [], npcCount = 2, cast = [], foodPool = [] }) {
  const r = rng(seed);
  const footprint = a => a.size ? Math.max(a.size[0], a.size[2]) / 2 : 0.5;
  const buildings = assets.filter(a => a.cls === 'building');
  const fences = assets.filter(a => a.cls === 'prop' && isFence(a));
  const props = assets.filter(a => a.cls === 'prop' && !isFence(a) && !isFlat(a));
  const tiles = assets.filter(a => a.cls === 'prop' && isFlat(a));
  const animals = assets.filter(a => a.cls === 'animal');
  const vehicles = assets.filter(a => a.cls === 'vehicle');
  const terrain = full ? assets.find(a => a.cls === 'terrain' && a.size) : null;

  let arena = ARENA;
  if (full) {
    if (terrain) arena = Math.floor(Math.min(terrain.size[0], terrain.size[2]) - 6);
    else {
      const area = [...buildings, ...props, ...animals, ...vehicles]
        .reduce((s, a) => s + (a.size ? (a.size[0] + 1.5) * (a.size[2] + 1.5) : 2), 0);
      arena = THREE.MathUtils.clamp(Math.ceil(Math.sqrt(area * 3.5) / 2) * 2, 30, 80);
    }
  }
  const half = arena / 2;
  const objects = [];
  const used = [];   // círculos ocupados {x, z, r}
  const free = (x, z, rad) => Math.hypot(x, z) > 2.8 + rad &&
    used.every(u => Math.hypot(u.x - x, u.z - z) > u.r + rad + 0.3);
  // busca un hueco libre; ring=true -> anillo exterior (edificios)
  const spot = (a, ring, tries = 300) => {
    const rad = footprint(a);
    for (let t = 0; t < tries; t++) {
      let x, z;
      if (ring) {
        const ang = r() * Math.PI * 2, dist = Math.max(4 + rad, half - rad - 1.2 - r() * half * (full ? 0.55 : 0.15));
        x = Math.cos(ang) * dist; z = Math.sin(ang) * dist;
      } else {
        x = (r() * 2 - 1) * (half - rad - 1.5); z = (r() * 2 - 1) * (half - rad - 1.5);
      }
      if (free(x, z, rad)) { used.push({ x, z, r: rad }); return [x, z]; }
    }
    return null;
  };
  const addProp = p => {
    const pos = spot(p, false);
    if (!pos) return;
    const mass = p.mass ?? 20, maxDim = p.size ? Math.max(...p.size) : 1;
    objects.push({ id: p.id, title: p.title, cls: 'prop', pos, rotY: r() * Math.PI * 2, thumb: p.thumbnail,
                   kind: mass > 700 ? 'fixed' : 'dynamic', mass, breakable: mass <= 150 && maxDim <= 2.2,
                   food: FOOD_RE.test(p.title) && maxDim < 1.2 });
  };
  // frutas y verduras sueltas (a 3x su tamaño real para que se vean): +2 de vida al comerlas
  const addFood = f => {
    const pos = spot({ size: f.size ? f.size.map(v => v * 3) : [0.3, 0.3, 0.3] }, false, 60);
    if (pos) objects.push({ id: f.id, title: f.title, cls: 'food', pos, rotY: r() * Math.PI * 2, thumb: f.thumbnail,
                            kind: 'dynamic', mass: Math.max(0.3, f.mass ?? 0.3), scale: 3, food: true });
  };
  const addBuilding = b => {
    const pos = spot(b, true);
    if (pos) objects.push({ id: b.id, title: b.title, cls: 'building', pos, rotY: Math.atan2(-pos[0], -pos[1]), kind: 'fixed' });
  };
  const addVehicle = v => {
    const pos = spot(v, false, 80);
    if (pos) objects.push({ id: v.id, title: v.title, cls: 'vehicle', pos, rotY: r() * Math.PI * 2, kind: 'dynamic', mass: v.mass ?? 800, thumb: v.thumbnail });
  };
  const addAnimal = a => {
    const pos = spot(a, false);
    if (pos) objects.push({ id: a.id, title: a.title, cls: 'animal', pos, rotY: r() * Math.PI * 2, kind: 'dynamic', mass: a.mass ?? 50, thumb: a.thumbnail });
  };

  if (full) {
    // primero lo grande (si no, no cabe), luego todo lo demás; cada pieza al menos una vez
    [...buildings].sort((a, b) => footprint(b) - footprint(a)).forEach(addBuilding);
    vehicles.forEach(addVehicle);
    props.forEach(addProp);
    animals.forEach(addAnimal);
    for (let i = 0; i < Math.round(12 * density) && props.length; i++) addProp(pick(r, props));
    for (const t of tiles) for (let k = 0; k < 3; k++) {   // baldosas/caminos: decoración sin física
      const pos = spot(t, false, 60);
      if (pos) objects.push({ id: t.id, title: t.title, cls: 'tile', pos, rotY: 0, kind: 'deco' });
    }
  }

  // valla alrededor (si el kit tiene y no hay terreno con colinas)
  if (fences.length && !terrain) {
    const f = pick(r, fences), len = f.size[0];
    for (const side of [0, 1, 2, 3]) {
      for (let s = -half + len / 2; s <= half - len / 2 + 0.01; s += len) {
        const [x, z] = side === 0 ? [s, -half + 0.3] : side === 1 ? [s, half - 0.3] : side === 2 ? [-half + 0.3, s] : [half - 0.3, s];
        objects.push({ id: f.id, title: f.title, cls: 'fence', pos: [x, z], rotY: side < 2 ? 0 : Math.PI / 2, kind: 'fixed' });
      }
    }
  }
  if (!full) {   // muestra al azar del kit
    for (let i = 0; i < Math.min(buildings.length * 2, Math.round(3 * density)); i++) addBuilding(pick(r, buildings));
    if (vehicles.length && r() < 0.8) addVehicle(pick(r, vehicles));
    for (let i = 0; i < Math.round(30 * density) && props.length; i++) addProp(pick(r, props));
    for (let i = 0; i < Math.min(animals.length ? 6 : 0, Math.round(3 * density)); i++) addAnimal(pick(r, animals));
  }

  for (let i = 0; i < Math.round((full ? 12 : 8) * density) && foodPool.length; i++) addFood(pick(r, foodPool));
  // 2 herramientas cerca del centro (pos: null -> se colocan al montar el mundo)
  objects.push(...toolRecs(r, 2));

  // secundarios: los elegidos por el usuario + extra al azar de Polyfork
  // (valiente = se lía a golpes si le pegas; si no, huye)
  const npcs = [];
  const around = () => { const ang = r() * Math.PI * 2, d = 4 + r() * 3; return [Math.cos(ang) * d, Math.sin(ang) * d]; };
  for (const c of cast) npcs.push({ source: c.source, title: c.title, pos: around(), brave: r() < 0.5 });
  const pool = [...npcPool];
  for (let i = 0; i < npcCount && pool.length; i++) {
    const c = pool.splice(Math.floor(r() * pool.length), 1)[0];
    npcs.push({ source: { type: 'polyfork', id: c.id }, title: c.title, pos: around(), brave: r() < 0.5 });
  }
  return { version: 2, seed, kit: { id: kit.id, title: kit.title }, arena, full,
           terrain: terrain ? { id: terrain.id, title: terrain.title } : null,
           ground: groundColorFor(kit.title), objects, npcs };
}

// Terreno del kit: se centra en el origen y da colisión de malla exacta (cuestas, colinas)
export function placeTerrain(gltf, scene, physics) {
  const model = gltf.scene.clone(true);
  model.traverse(o => { if (o.isMesh) { o.receiveShadow = true; o.castShadow = false; } });
  const box = new THREE.Box3().setFromObject(model);
  const c = box.getCenter(new THREE.Vector3());
  model.position.set(-c.x, 0, -c.z);
  scene.add(model);
  model.updateMatrixWorld(true);
  const verts = [], idx = [];
  model.traverse(o => {
    if (!o.isMesh) return;
    const g = o.geometry, P = g.attributes.position, base = verts.length / 3;
    const v = new THREE.Vector3();
    for (let i = 0; i < P.count; i++) { v.fromBufferAttribute(P, i).applyMatrix4(o.matrixWorld); verts.push(v.x, v.y, v.z); }
    if (g.index) for (let i = 0; i < g.index.count; i++) idx.push(base + g.index.getX(i));
    else for (let i = 0; i < P.count; i++) idx.push(base + i);
  });
  physics.addTrimesh(new Float32Array(verts), new Uint32Array(idx));
  return new THREE.Box3().setFromObject(model);
}

// Coloca un objeto de la descripción en la escena y la física
// groundAt(x, z) -> altura del suelo (terreno); sin terreno, 0
export function placeObject(rec, gltf, scene, physics, groundAt = () => 0) {
  const model = SkeletonUtils.clone(gltf.scene);
  model.traverse(o => { if (o.isMesh) { o.castShadow = rec.kind !== 'deco'; o.receiveShadow = true; } });
  if (rec.scale) model.scale.setScalar(rec.scale);
  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const pivot = new THREE.Group();
  model.position.copy(center).multiplyScalar(-1);   // origen del pivote = centro de la caja
  pivot.add(model);
  if (rec.pos.length === 3) pivot.position.set(...rec.pos);
  else {
    const [x, z] = rec.pos, hx = size.x / 2, hz = size.z / 2;
    // fijos (edificios): se apoyan en el punto más bajo de su planta (se hunden en la cuesta);
    // sueltos: en el centro, y la física los asienta
    const ys = rec.kind === 'fixed'
      ? [groundAt(x, z), groundAt(x - hx, z - hz), groundAt(x + hx, z - hz), groundAt(x - hx, z + hz), groundAt(x + hx, z + hz)]
      : [groundAt(x, z)];
    // se hunde como mucho 0,6 m respecto al centro (si una esquina cae en un hoyo, no se va abajo)
    const gy = rec.kind === 'fixed' ? Math.max(Math.min(...ys), ys[0] - 0.6) : ys[0];
    pivot.position.set(x, gy + size.y / 2 + (rec.kind === 'dynamic' ? 0.05 : 0.002), z);
  }
  if (rec.quat) pivot.quaternion.set(...rec.quat);
  else pivot.rotation.y = rec.rotY || 0;
  scene.add(pivot);
  const half = size.clone().multiplyScalar(0.5);
  const dynamic = rec.kind === 'dynamic';
  const data = { rec, pivot, mass: rec.mass ?? 20, broken: false, half, maxDim: Math.max(size.x, size.y, size.z) };
  if (rec.kind === 'deco') return data;   // decoración: sin física
  const body = physics.addBox(pivot, half, {
    dynamic, mass: data.mass, rotY: rec.rotY || 0, data: rec.breakable ? data : null,
  });
  if (rec.quat) body.setRotation({ x: rec.quat[0], y: rec.quat[1], z: rec.quat[2], w: rec.quat[3] }, true);
  data.body = body;
  return data;
}

// ---------------------------------------------------------------- romper en trozos
// Reparte los triángulos del objeto en una rejilla 2x2x2 y cada celda es un trozo con física.
export function shatter(data, scene, physics, push = new THREE.Vector3()) {
  const { pivot } = data;
  pivot.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(pivot);
  const size = box.getSize(new THREE.Vector3());
  const cells = new Map();   // "i,j,k" -> [{material, pos[], nor[], uv[]}]
  const tmp = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  pivot.traverse(o => {
    if (!o.isMesh || o.isSkinnedMesh) return;
    const g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
    g.applyMatrix4(o.matrixWorld);
    const P = g.attributes.position;
    // resto de atributos (normal, uv, color de vértice…): se copian tal cual a los trozos
    const extra = Object.entries(g.attributes).filter(([n]) => n !== 'position' && !n.startsWith('skin'));
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    const groups = g.groups.length ? g.groups : [{ start: 0, count: P.count, materialIndex: 0 }];
    for (const grp of groups) {
      const mat = mats[grp.materialIndex ?? 0] || mats[0];
      for (let v = grp.start; v < grp.start + grp.count; v += 3) {
        for (let k = 0; k < 3; k++) tmp[k].fromBufferAttribute(P, v + k);
        const c = tmp[0].clone().add(tmp[1]).add(tmp[2]).multiplyScalar(1 / 3);
        const ci = [0, 1, 2].map(ax => Math.min(1, Math.floor(2 * (c.getComponent(ax) - box.min.getComponent(ax)) / Math.max(size.getComponent(ax), 1e-4))));
        const key = ci.join(',');
        if (!cells.has(key)) cells.set(key, new Map());
        const byMat = cells.get(key);
        if (!byMat.has(mat)) byMat.set(mat, { pos: [], attrs: Object.fromEntries(extra.map(([n, a]) => [n, { size: a.itemSize, norm: a.normalized, data: [] }])) });
        const b = byMat.get(mat);
        for (let k = 0; k < 3; k++) {
          b.pos.push(tmp[k].x, tmp[k].y, tmp[k].z);
          for (const [n, a] of extra) {
            const d = b.attrs[n]?.data;
            if (!d) continue;
            // getX..getW devuelven el valor ya des-normalizado (colores en 0-1)
            d.push(a.getX(v + k));
            if (a.itemSize > 1) d.push(a.getY(v + k));
            if (a.itemSize > 2) d.push(a.getZ(v + k));
            if (a.itemSize > 3) d.push(a.getW(v + k));
          }
        }
      }
    }
  });
  pivot.removeFromParent();          // vale también para piezas de un escenario montado
  if (data.body) physics.remove(data.body);
  data.broken = true;
  const center = box.getCenter(new THREE.Vector3());
  const pieces = [];
  for (const byMat of cells.values()) {
    const grp = new THREE.Group();
    const pb = new THREE.Box3();
    for (const b of byMat.values()) for (let i = 0; i < b.pos.length; i += 3) pb.expandByPoint(new THREE.Vector3(b.pos[i], b.pos[i + 1], b.pos[i + 2]));
    const pc = pb.getCenter(new THREE.Vector3());
    for (const [mat, b] of byMat) {
      const geo = new THREE.BufferGeometry();
      const pos = new Float32Array(b.pos);
      for (let i = 0; i < pos.length; i += 3) { pos[i] -= pc.x; pos[i + 1] -= pc.y; pos[i + 2] -= pc.z; }
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      for (const [n, a] of Object.entries(b.attrs)) {
        if (a.data.length) geo.setAttribute(n, new THREE.Float32BufferAttribute(a.data, a.size));
      }
      if (!geo.attributes.normal) geo.computeVertexNormals();
      const m = new THREE.Mesh(geo, mat);
      m.castShadow = true;
      grp.add(m);
    }
    grp.position.copy(pc);
    scene.add(grp);
    const half = pb.getSize(new THREE.Vector3()).multiplyScalar(0.5);
    // trozos de algo grande (un edificio): más pesados, para que no salgan volando como papel
    const vol = half.x * half.y * half.z * 8;
    const body = physics.addBox(grp, half, { dynamic: true, mass: Math.max(0.3, data.mass / cells.size, Math.min(vol * 40, 400)) });
    const out = pc.clone().sub(center).normalize().multiplyScalar(2 + Math.random() * 2.5);
    body.setLinvel({ x: out.x + push.x, y: 2.5 + Math.random() * 2 + push.y, z: out.z + push.z }, true);
    body.setAngvel({ x: (Math.random() - .5) * 8, y: (Math.random() - .5) * 8, z: (Math.random() - .5) * 8 }, true);
    pieces.push({ grp, body, ttl: 6 + Math.random() * 2 });
  }
  return pieces;
}

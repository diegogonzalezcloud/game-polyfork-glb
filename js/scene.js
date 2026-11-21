// Escenarios montados de Polyfork (kit-*.glb): el kit tal cual lo compuso Polyfork, con física.
// Cada hijo de la raíz es una pieza colocada (su nombre = la pieza: "crate", "tavern"...).
//   suelo (terreno, baldosas, caminos)  -> colisión de malla exacta, se puede pisar
//   construcciones grandes              -> colisión de malla exacta, sólidas
//   objetos pequeños                    -> cajas dinámicas: se empujan, cogen, lanzan y rompen
//   personajes de pie en el suelo       -> secundarios vivos (pasean, huyen, pelean)
//   resto (hierba, gente en las gradas) -> decoración
import * as THREE from 'three';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { placeObject } from './world.js';
import { FOOD_RE, rawToClip } from './polyfork.js';

const GROUND = /terrain|tile|path|paving|turf|track|blob|floor|ground|road|pavement|street|sidewalk|kerb|curb|sand|soil|gravel|car-park|water|plaza|deck|dock|pier|bridge|step/i;
const DECO = /tuft|grass|flower|weed|leaf|leaves|litter-pile|puddle|decal|shadow/i;
const TALL_PEOPLE = /spectator|crowd|audience|fan-|seated|sitting/i;

// al cargar un GLB con varios personajes, three.js renombra los huesos repetidos ("Hips_1"…)
function bonesOf(o) {
  const b = new Set();
  o.traverse(x => { if (x.isBone) b.add(x.name.replace(/_\d+$/, '')); });
  return b;
}

function collectTris(objects, verts, idx) {
  const v = new THREE.Vector3();
  for (const root of objects) {
    root.updateMatrixWorld(true);
    root.traverse(o => {
      if (!o.isMesh || o.isSkinnedMesh) return;
      const g = o.geometry, P = g.attributes.position, base = verts.length / 3;
      for (let i = 0; i < P.count; i++) { v.fromBufferAttribute(P, i).applyMatrix4(o.matrixWorld); verts.push(v.x, v.y, v.z); }
      if (g.index) for (let i = 0; i < g.index.count; i++) idx.push(base + g.index.getX(i));
      else for (let i = 0; i < P.count; i++) idx.push(base + i);
    });
  }
}

// Gente que no cobra vida: pose natural con los clips de Polyfork (en el GLB vienen en "T",
// la postura de reposo del esqueleto). Público de las gradas sentado; el resto, de pie.
function poseCrowd(list, raws) {
  const mixers = [];
  if (!raws) return mixers;
  for (const it of list) {
    // la animación con la que Polyfork compuso a esa persona (sentado, hablando, bailando…)
    const own = it.p.userData?.anim;
    const seated = /spectator|crowd|audience|fan|seated|sitting|sub/i.test(it.name) || it.onStand;
    const raw = (own && raws[own]) || (seated ? (raws['Sitting'] || raws['Idle']) : raws['Idle']);
    const clip = rawToClip(raw, 'pose', it.p);
    if (!clip) continue;
    const mixer = new THREE.AnimationMixer(it.p);
    const action = mixer.clipAction(clip);
    action.play();
    action.time = Math.random() * clip.duration;   // que no se muevan todos a la vez
    mixers.push(mixer);
  }
  return mixers;
}

// Devuelve { arena, groundAt, objects[], npcs[], spawn, mixers[] }
export function buildKitScene(gltf, kitFile, root, physics, { maxPeople = 8, raws = null } = {}) {
  const comp = SkeletonUtils.clone(gltf.scene);
  root.add(comp);
  const box = new THREE.Box3().setFromObject(comp);
  const c = box.getCenter(new THREE.Vector3());
  comp.position.set(-c.x, 0, -c.z);            // centrado en el origen (en planta)
  comp.updateMatrixWorld(true);
  const wbox = new THREE.Box3().setFromObject(comp);
  // las piezas: hijos de la raíz de la composición
  let holder = comp;
  while (holder.children.length === 1 && holder.children[0].children.length > 1) holder = holder.children[0];
  const parts = [...holder.children];

  const ground = [], solid = [], props = [], people = [], crowd = [];
  parts.forEach((p, i) => {
    const name = p.name || '';
    const pb = new THREE.Box3().setFromObject(p);
    if (pb.isEmpty()) return;
    const size = pb.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z);
    let skinned = false;
    p.traverse(o => { if (o.isSkinnedMesh) skinned = true; o.castShadow = true; o.receiveShadow = true; });
    const info = { p, i, name, pb, size, maxDim };
    if (skinned) {
      const b = bonesOf(p);
      if (['Hips', 'Spine2', 'LeftForeArm', 'RightUpLeg'].every(n => b.has(n))) {
        if (TALL_PEOPLE.test(name)) crowd.push(info);   // público: se queda, pero sentado
        else people.push(info);
      }
      return;   // animales: decoración
    }
    // primero el suelo: "grass-terrain-blob" es suelo aunque diga "grass" (si no, sin colisión: todo se hundía)
    if (GROUND.test(name) && size.y < Math.max(3, maxDim * 0.5)) { ground.push(p); return; }
    if (DECO.test(name)) return;
    const vol = size.x * size.y * size.z;
    if (maxDim <= 1.7 && vol < 1.5) props.push(info);
    else solid.push(p);
  });

  // colisiones exactas: suelo (también sirve para medir la altura) y construcciones
  // Si hay un terreno grande, las baldosas que están pegadas encima (césped del campo, pista…)
  // no se añaden a la colisión: duplicaban el suelo casi a la misma altura y mover a cada
  // personaje costaba 10-20 veces más. Las que quedan claramente por encima sí cuentan.
  // El terreno grande (con colinas) va como malla exacta; todo lo demás que es suelo (baldosas,
  // caminos, manchas de hierba: piezas planas) como cajas, mucho más baratas para los personajes.
  const terrainPart = ground.find(p => /terrain/i.test(p.name) && !/blob/i.test(p.name));
  if (terrainPart) {
    const tv = [], ti = [];
    collectTris([terrainPart], tv, ti);
    if (ti.length) physics.addTrimesh(new Float32Array(tv), new Uint32Array(ti));
  }
  const flatBoxes = ground.filter(p => p !== terrainPart).flatMap(p => boxesOf(p));
  if (flatBoxes.length) physics.addGroundBoxes(flatBoxes);
  const hasGround = !!terrainPart || flatBoxes.length > 0;
  // construcciones: cada una con su colisión de cajas orientadas (una por malla). Con mallas de
  // triángulos los personajes iban muy lentos (redes, vallas); con cajas, cada construcción
  // puede seguir teniendo la suya y romperse sola con una herramienta.
  const structures = [];
  function boxesOf(p) {   // declaración (se puede usar antes, para el suelo)
    const out = [];
    p.updateMatrixWorld(true);
    p.traverse(m => {
      if (!m.isMesh || m.isSkinnedMesh) return;
      if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
      const lb = m.geometry.boundingBox;
      const pos = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
      m.matrixWorld.decompose(pos, q, s);
      const h = lb.getSize(new THREE.Vector3()).multiply(s).multiplyScalar(0.5);
      h.set(Math.abs(h.x), Math.abs(h.y), Math.abs(h.z));
      if (Math.max(h.x, h.y, h.z) < 0.04) return;   // detalles diminutos
      out.push({ c: lb.getCenter(new THREE.Vector3()).applyMatrix4(m.matrixWorld), q, h });
    });
    return out;
  }
  for (const p of solid) {
    const boxes = boxesOf(p);
    if (!boxes.length) continue;
    const body = physics.addBoxes(boxes);
    const pb = new THREE.Box3().setFromObject(p);
    const size = pb.getSize(new THREE.Vector3());
    const idx = parts.indexOf(p);
    structures.push({ rec: { kitFile, kitIdx: idx, title: (p.name || 'pieza').replace(/-/g, ' '), cls: 'structure', kind: 'fixed',
                             mass: THREE.MathUtils.clamp(size.x * size.y * size.z * 30, 20, 5000) },
                      pivot: p, body, mass: 200, broken: false, half: size.clone().multiplyScalar(0.5),
                      maxDim: Math.max(size.x, size.y, size.z) });
  }
  physics.addGround(Math.ceil(Math.max(wbox.max.x - wbox.min.x, wbox.max.z - wbox.min.z)) + 2, wbox.min.y - 1);
  const groundAt = (x, z) => physics.groundAt(x, z);

  // objetos pequeños -> dinámicos (como los del mundo aleatorio)
  const objects = [];
  for (const it of props) {
    const { p, i, name, pb, size } = it;
    const vol = size.x * size.y * size.z;
    const mass = THREE.MathUtils.clamp(vol * 180, 0.5, 120);
    const wrapper = new THREE.Group();
    const part = p;                     // se reutiliza la propia pieza
    part.removeFromParent();
    const keep = part.matrixWorld.clone();
    keep.decompose(part.position, part.quaternion, part.scale);
    part.position.set(0, 0, 0);
    wrapper.add(part);
    const center = pb.getCenter(new THREE.Vector3());
    const title = name.replace(/-/g, ' ');
    const rec = { kitFile, kitIdx: i, id: null, title, cls: 'prop', pos: [center.x, Math.max(center.y + 0.02, groundAt(center.x, center.z) + (pb.max.y - pb.min.y) / 2 + 0.03), center.z], rotY: 0,
                  kind: 'dynamic', mass, breakable: mass <= 80, food: FOOD_RE.test(name) };
    const data = placeObject(rec, { scene: wrapper }, root, physics, groundAt);
    // empiezan dormidos donde Polyfork los puso: si uno está apoyado en un porche o escalón
    // (cuya colisión es una caja), el motor no lo "expulsa" hacia abajo a través del suelo.
    // Se despiertan al tocarlos (protagonista, golpe, algo lanzado).
    data.body.sleep();
    objects.push(data);
  }

  // personajes de pie cerca del suelo -> secundarios (los más cercanos al centro)
  const standing = people.filter(it => Math.abs(it.pb.min.y - groundAt((it.pb.min.x + it.pb.max.x) / 2, (it.pb.min.z + it.pb.max.z) / 2)) < 0.6)
    .sort((a, b) => a.pb.getCenter(new THREE.Vector3()).length() - b.pb.getCenter(new THREE.Vector3()).length())
    .slice(0, maxPeople);
  // los que no cobran vida: de pie (o sentados si están por encima del suelo, en gradas/bancos)
  for (const it of people) if (!standing.includes(it)) {
    const cx = (it.pb.min.x + it.pb.max.x) / 2, cz = (it.pb.min.z + it.pb.max.z) / 2;
    it.onStand = it.pb.min.y - groundAt(cx, cz) > 0.3;
    crowd.push(it);
  }
  const mixers = poseCrowd(crowd, raws);
  const npcs = standing.map(it => {
    const ctr = it.pb.getCenter(new THREE.Vector3());
    const q = new THREE.Quaternion(); it.p.getWorldQuaternion(q);
    const yaw = new THREE.Euler().setFromQuaternion(q, 'YXZ').y;
    it.p.removeFromParent();
    it.p.position.set(0, 0, 0); it.p.quaternion.identity();
    return { gltf: { scene: it.p, animations: [] }, title: it.name.replace(/-/g, ' '), pos: [ctr.x, ctr.z], yaw };
  });

  // punto de salida: suelo despejado lo más cerca posible del centro
  const blockers = [...solid.map(s => new THREE.Box3().setFromObject(s)), ...objects.map(o => new THREE.Box3().setFromObject(o.pivot))];
  let spawn = [0, 0];
  outer: for (let r = 0; r < 40; r += 1.5) {
    for (let a = 0; a < 16; a++) {
      const x = Math.cos(a / 16 * Math.PI * 2) * r, z = Math.sin(a / 16 * Math.PI * 2) * r;
      const gy = groundAt(x, z);
      const probe = new THREE.Box3(new THREE.Vector3(x - 0.6, gy + 0.2, z - 0.6), new THREE.Vector3(x + 0.6, gy + 1.8, z + 0.6));
      if (gy !== 0 || !hasGround) {
        if (!blockers.some(b => b.intersectsBox(probe))) { spawn = [x, z]; break outer; }
      }
      if (r === 0) break;
    }
  }
  const arena = Math.ceil(Math.max(wbox.max.x - wbox.min.x, wbox.max.z - wbox.min.z));
  objects.push(...structures);
  return { arena, groundAt, objects, npcs, spawn, mixers,
           counts: { ground: ground.length, solid: solid.length, props: props.length, people: people.length, crowd: crowd.length } };
}

// Para sacar del inventario una pieza de un escenario: copia de esa pieza
export function kitPart(gltf, idx) {
  let holder = gltf.scene;
  while (holder.children.length === 1 && holder.children[0].children.length > 1) holder = holder.children[0];
  const src = holder.children[idx];
  if (!src) return null;
  const part = SkeletonUtils.clone(src);
  part.position.set(0, 0, 0);
  const wrapper = new THREE.Group();
  wrapper.add(part);
  return { scene: wrapper };
}

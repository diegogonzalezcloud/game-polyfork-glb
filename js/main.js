// Mundo de Dibujos: une escena, física, personajes, generación y guardado.
import * as THREE from 'three';
import { initRapier, Physics } from './physics.js';
import { t, setLang, getLang, applyStatic, LANGS, GUIDE_SECTIONS } from './i18n.js';
import { Actor, NPC, PF_CLIPS, MAX_HP, MONSTERS, MONSTER_RE, setDifficulty, emojiSprite } from './actor.js';
import { generate, placeObject, placeTerrain, shatter, rng, toolRecs } from './world.js';
import * as PF from './polyfork.js';
import { saveGame, loadGame } from './save.js';
import { buildKitScene, kitPart } from './scene.js';
import { onlineKitScene, getKey, setKey, whoAmI } from './online.js';

const $ = id => document.getElementById(id);
const status = msg => { $('status').textContent = msg; };

// ---------------------------------------------------------------- escena
const canvas = $('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;
const scene = new THREE.Scene();
scene.background = new THREE.Color('#9fd3ff');
scene.fog = new THREE.Fog('#9fd3ff', 35, 80);
const camera = new THREE.PerspectiveCamera(55, 1, 0.1, 200);
scene.add(new THREE.HemisphereLight('#ffffff', '#6b7a5a', 1.6));
const sun = new THREE.DirectionalLight('#fff4dd', 2.2);
sun.position.set(12, 20, 8);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -22, right: 22, top: 22, bottom: -22, near: 1, far: 60 });
scene.add(sun);
let worldRoot = new THREE.Group();
scene.add(worldRoot);

function resize() {
  renderer.setSize(innerWidth, innerHeight, false);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize);
resize();

// ---------------------------------------------------------------- estado
const G = {
  physics: null, hero: null, npcs: [], objects: [], pieces: [], breakQueue: [],
  desc: null, score: 0, graceUntil: 0, punchAt: 0, running: false,
  held: null,          // objeto que lleva en las manos { o, rotY }
  inventory: [],       // registros de objetos guardados (máx. INV_MAX)
  thrown: [],          // objetos lanzados en vuelo { o, until }
  shake: 0,
};
const INV_MAX = 8;
const SPEED = { walk: 3.2, run: 7.5 };   // m/s del protagonista
const customFiles = new Map();      // nombre -> Blob (personajes propios)
const customUrls = new Map();       // nombre -> blob: URL
let kits = [];
let sceneKits = [];

function sourceUrl(src) {
  if (src.type === 'local') return src.file;
  if (src.type === 'polyfork') return PF.glbUrl(src.id);
  if (src.type === 'file') {
    if (!customUrls.has(src.name)) customUrls.set(src.name, URL.createObjectURL(customFiles.get(src.name)));
    return customUrls.get(src.name);
  }
  throw new Error(t('err.source'));
}

// ---------------------------------------------------------------- guía de uso
let guideCur = 'controls';
function openGuide(id) {
  if (!GUIDE_SECTIONS.includes(id)) id = 'controls';
  guideCur = id;
  $('guideTitle').textContent = t(`guide.${id}.t`);
  $('guideBody').innerHTML = t(`guide.${id}`);   // HTML propio (diccionario), no de usuarios
  const nav = $('guideNav');
  nav.innerHTML = '';
  for (const s of GUIDE_SECTIONS) {
    const b = document.createElement('button');
    b.textContent = t(`guide.${s}.t`);
    if (s === id) b.className = 'on';
    b.onclick = () => openGuide(s);
    nav.appendChild(b);
  }
  $('guide').classList.add('open');
}

// ---------------------------------------------------------------- interfaz
async function initUI() {
  $('toggle').onclick = () => $('panel').classList.toggle('hidden');
  // idioma y guía de uso (botones «?»)
  const langSel = $('lang');
  for (const [k, v] of Object.entries(LANGS)) langSel.add(new Option(v, k));
  langSel.value = getLang();
  langSel.onchange = () => {
    setLang(langSel.value);
    renderCast();
    if ($('guide').classList.contains('open')) openGuide(guideCur);
    if (!G.running && !G.desc) status(t('st.ready'));
  };
  applyStatic();
  document.addEventListener('click', e => {
    const b = e.target.closest?.('[data-guide]');
    if (b) { e.preventDefault(); openGuide(b.dataset.guide); }
  });
  $('guideClose').onclick = () => $('guide').classList.remove('open');
  $('guide').onclick = e => { if (e.target === $('guide')) $('guide').classList.remove('open'); };
  addEventListener('keydown', e => { if (e.code === 'Escape') $('guide').classList.remove('open'); });
  $('camCenter').onclick = () => recenterCamera();
  $('diff').onchange = () => {   // se puede cambiar en mitad de la partida
    setDifficulty($('diff').value);
    if (G.desc) G.desc.difficulty = $('diff').value;
  };
  $('dice').onclick = () => { $('seed').value = Math.floor(Math.random() * 99999); };
  // personajes propios incluidos en la app: el primero de protagonista
  try {
    const list = await (await fetch('personajes/personajes.json')).json();
    list.forEach((p, i) => addToCast(`🎨 ${p.name}`, { type: 'local', file: p.file }, p.name, i === 0 ? 'hero' : 'no'));
  } catch { /* sin manifiesto */ }
  $('loadGLB').onclick = () => $('glbFile').click();
  $('glbFile').onchange = e => {
    const f = e.target.files[0];
    if (!f) return;
    customFiles.set(f.name, f);
    customUrls.delete(f.name);
    addToCast(`📁 ${f.name}`, { type: 'file', name: f.name }, f.name.replace(/\.glb$/i, ''), 'walker');
    e.target.value = '';
  };
  $('pickPF').onclick = openPicker;
  $('pfClose').onclick = () => $('picker').classList.remove('open');
  let searchTimer = null;
  $('pfSearch').oninput = () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => fillPicker($('pfSearch').value), 400); };
  $('generate').onclick = () => newWorld().catch(err => { console.error(err); status('❌ ' + err.message); });
  $('save').onclick = () => {
    if (!G.desc) return status(t('st.firstGen'));
    const snap = snapshot();
    const used = new Map([...customFiles].filter(([n]) => JSON.stringify(snap).includes(`"name":"${n}"`)));
    saveGame(snap, used);
    status(t('st.saved'));
  };
  $('load').onclick = () => $('juegoFile').click();
  $('juegoFile').onchange = async e => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const { scene: desc, custom } = await loadGame(f);
      for (const [n, b] of custom) { customFiles.set(n, b); customUrls.delete(n); }
      if (desc.player?.source) addToCast(labelFor(desc.player), desc.player.source, desc.player.title, 'hero');
      for (const n of desc.npcs || []) if (n.source.type !== 'polyfork' || n.fromCast) addToCast(labelFor(n), n.source, n.title, n.evil ? 'evil' : 'walker');
      $('seed').value = desc.seed;
      $('scene').value = desc.mode === 'kit' ? desc.kitFile : '';
      const opt = [...$('kit').options].find(o => o.value === desc.kit?.id);
      if (opt) $('kit').value = opt.value;
      await build(desc);
      status(t('st.loaded', { name: f.name }));
    } catch (err) { console.error(err); status(t('st.loadFail', { msg: err.message })); }
    e.target.value = '';
  };

  // escenarios montados: 📁 descargados en esta carpeta (en local) y 🌐 en línea (en la web, con clave)
  try {
    const r = await fetch('kits/kits.json');
    if (r.ok) sceneKits = await r.json();
  } catch { /* publicado en la web: sin carpeta de kits */ }
  const local = $('sceneLocal'), web = $('sceneOnline');
  for (const k of sceneKits) local.appendChild(new Option(`📁 ${k.title.replace(/^\S+\s/, '')} (${k.mb} MB)`, k.file));
  if (!sceneKits.length) local.remove();
  $('pfkey').value = getKey() ? '••••••••' : '';
  // muestra con qué cuenta de Polyfork es la clave guardada
  const showAccount = async () => {
    if (!getKey()) { $('pfaccount').textContent = t('st.nokey'); return; }
    $('pfaccount').textContent = t('st.checking');
    try {
      const me = await whoAmI(getKey());
      $('pfaccount').textContent = t('st.account', { email: me.email, plan: me.plan ? ` (${me.plan})` : '' });
    } catch (err) { $('pfaccount').textContent = '❌ ' + err.message; }
  };
  $('pfkeySave').onclick = () => {
    const v = $('pfkey').value.trim();
    if (v && !v.startsWith('•')) setKey(v);
    if (!v) setKey('');
    $('pfkey').value = getKey() ? '••••••••' : '';
    status(getKey() ? t('st.keySaved') : t('st.keyCleared'));
    showAccount();
  };
  showAccount();
  $('scene').onchange = () => {
    const v = $('scene').value;
    if (v.startsWith('pf:') && !getKey()) $('pfkeyRow').hidden = false;
    // el kit de Polyfork pasa a ser el del escenario (luego se puede cambiar):
    // de él salen los malvados del kit y la comida/objetos extra
    const id = kitIdOfScene(v);
    if (id && [...$('kit').options].some(o => o.value === id)) $('kit').value = id;
  };
  $('random').onclick = () => randomGame().catch(err => { console.error(err); status('❌ ' + err.message); });
  $('pfkeyToggle').onclick = () => { $('pfkeyRow').hidden = !$('pfkeyRow').hidden; };
  status(t('st.kits'));
  try {
    kits = await PF.listKits();
    for (const k of kits.filter(k => k.placements > 0)) web.appendChild(new Option(`🌐 ${k.title}`, `pf:${k.id}`));
    $('kit').innerHTML = kits.map(k => `<option value="${k.id}">${k.title}</option>`).join('');
    const farm = kits.find(k => /cozy farm/i.test(k.title));
    if (farm) $('kit').value = farm.id;
    status(t('st.ready'));
  } catch (err) {
    status(t('st.noPF', { msg: err.message }));
  }
}

function labelFor(p) {
  const s = p.source;
  return s.type === 'local' ? `🎨 ${s.file.split('/').pop()}` : s.type === 'file' ? `📁 ${s.name}` : `🧍 ${p.title || s.id}`;
}

// ---------------------------------------------------------------- reparto de personajes
// Cada personaje (propio, de Polyfork o cargado) puede ser protagonista, secundario o no salir.
const cast = [];   // { label, source, title, role: 'hero' | 'walker' | 'evil' | 'no' }
const ROLES = ['hero', 'walker', 'evil', 'no'];

function addToCast(label, source, title, role = 'no') {
  const key = JSON.stringify(source);
  let c = cast.find(x => JSON.stringify(x.source) === key);
  if (!c) { c = { label, source, title }; cast.push(c); }
  setRole(c, role);
}

function setRole(c, role) {
  if (role === 'sec') role = 'walker';   // partidas antiguas
  if (role === 'hero') for (const x of cast) if (x.role === 'hero' && x !== c) x.role = 'no';
  c.role = role;
  renderCast();
}

function renderCast() {
  const box = $('cast');
  box.innerHTML = '';
  cast.forEach(c => {
    const row = document.createElement('div');
    row.className = 'castrow';
    const sel = document.createElement('select');
    for (const v of ROLES) sel.add(new Option(t('role.' + v), v));
    sel.value = c.role;
    sel.onchange = () => setRole(c, sel.value);
    const name = document.createElement('span');
    name.textContent = c.label;
    name.title = c.label;
    const del = document.createElement('button');
    del.className = 'small del';
    del.textContent = '✕';
    del.title = t('cast.remove');
    del.onclick = () => { cast.splice(cast.indexOf(c), 1); renderCast(); };
    row.append(name, sel, del);
    box.appendChild(row);
  });
}

async function openPicker() {
  $('picker').classList.add('open');
  if (!$('pfGrid').children.length) await fillPicker('');
}

async function fillPicker(q) {
  $('pfGrid').innerHTML = `<div>${t('picker.searching')}</div>`;
  try {
    const { items } = await PF.characters(q);
    $('pfGrid').innerHTML = '';
    for (const c of items) {
      const card = document.createElement('div');
      card.className = 'card';
      card.innerHTML = (c.thumbnail ? `<img loading="lazy" src="${c.thumbnail}" alt="">` : '<div style="font-size:2.2em">🧍</div>') +
        `<div>${c.title}</div>`;   // algunos personajes no traen miniatura (antes pedía "/null")
      card.onclick = () => {
        addToCast(`🧍 ${c.title}`, { type: 'polyfork', id: c.id }, c.title, 'walker');
        $('picker').classList.remove('open');
      };
      $('pfGrid').appendChild(card);
    }
    if (!items.length) $('pfGrid').innerHTML = `<div>${t('picker.none')}</div>`;
  } catch (err) { $('pfGrid').innerHTML = `<div>❌ ${err.message}</div>`; }
}

// ---------------------------------------------------------------- mundo
async function newWorld() {
  if ($('scene').value) return newKitScene($('scene').value);
  const kit = kits.find(k => k.id === $('kit').value);
  if (!kit) throw new Error(t('err.pickKit'));
  const seed = parseInt($('seed').value, 10) || 1;
  status(t('st.askParts', { kit: kit.title }));
  const assets = await PF.kitAssets(kit.id);
  const npcCount = parseInt($('npcs').value, 10);
  let npcPool = assets.filter(a => a.cls === 'character' && a.rigged);
  if (npcPool.length < npcCount) {
    const page = 1 + Math.floor(rng(seed)() * 3);
    const more = (await PF.characters('', page)).items.filter(a => a.rigged);
    npcPool = npcPool.concat(more);
  }
  const hero = getHero();
  const dens = $('density').value;
  const foodPool = await PF.foods();
  const desc = generate({ seed, kit, assets, density: dens === 'full' ? 1 : parseFloat(dens), full: dens === 'full',
                          npcPool, npcCount, cast: [], foodPool });
  const r = rng(seed + 7);
  desc.npcs = [...castNpcs(r, hero), ...desc.npcs, ...await randomEvils(r, assets)];
  desc.player = { source: hero.source, title: hero.title };
  await build(desc);
}

// "kits/kit-stadium-5db167.glb" o "pf:stadium-5db167" -> "stadium-5db167"
function kitIdOfScene(v) {
  if (!v) return null;
  if (v.startsWith('pf:')) return v.slice(3);
  return v.replace(/^.*\/kit-/, '').replace(/\.glb$/i, '');
}

// 🎲 Partida aleatoria: escenario o kit al azar, semilla nueva, gente variada
async function randomGame() {
  const R = Math.random;
  const scenes = [...$('scene').options].map(o => o.value)
    .filter(v => v && (!v.startsWith('pf:') || getKey()));   // los 🌐 solo si hay clave
  // mitad de las veces un escenario montado (si hay), si no, mundo aleatorio con un kit
  if (scenes.length && R() < 0.6) {
    $('scene').value = scenes[Math.floor(R() * scenes.length)];
    $('scene').onchange();
  } else {
    $('scene').value = '';
    const good = kits.filter(k => k.parts_published >= 25 && !/ui kit|hand|adornment|vault|runes/i.test(k.title));
    if (good.length) $('kit').value = good[Math.floor(R() * good.length)].id;
    $('density').value = ['0.6', '1', '1.6', 'full'][Math.floor(R() * 4)];
  }
  $('seed').value = Math.floor(R() * 99999);
  $('npcs').value = String(1 + Math.floor(R() * 3));
  $('evils').value = String(Math.floor(R() * 4));
  const label = $('scene').value ? $('scene').selectedOptions[0].text : `🎲 ${$('kit').selectedOptions[0]?.text}`;
  status(t('st.randomGame', { label }));
  await newWorld();
}

function getHero() {
  const hero = cast.find(c => c.role === 'hero') || cast.find(c => c.role !== 'no');
  if (!hero) throw new Error(t('err.pickHero'));
  return hero;
}

// personajes de la lista con papel de paseante o malvado
function castNpcs(r, hero) {
  return cast.filter(c => (c.role === 'walker' || c.role === 'evil') && c !== hero)
    .map(c => ({ source: c.source, title: c.title, pos: null, brave: r() < 0.5, evil: c.role === 'evil', fromCast: true }));
}

// malvados al azar: primero las criaturas del propio kit, si no, monstruos de Polyfork
async function randomEvils(r, assets = []) {
  const n = parseInt($('evils').value, 10);
  if (!n) return [];
  const fromKit = assets.filter(a => (a.cls === 'animal' || a.cls === 'character') && MONSTER_RE.test(a.title))
    .map(a => ({ id: a.id, title: a.title }));
  const pool = fromKit.length ? fromKit : MONSTERS.map(id => ({ id, title: id.replace(/-(base|[0-9a-f]{6})$/, '').replace(/-/g, ' ') }));
  const out = [];
  for (let i = 0; i < n; i++) {
    const m = pool[Math.floor(r() * pool.length)];
    out.push({ source: { type: 'polyfork', id: m.id }, title: m.title, pos: null, evil: true });
  }
  return out;
}

// paseantes al azar (personajes de Polyfork)
async function randomWalkers(r) {
  const n = parseInt($('npcs').value, 10);
  if (!n) return [];
  const pool = (await PF.characters('', 1 + Math.floor(r() * 3))).items.filter(a => a.rigged);
  const out = [];
  for (let i = 0; i < n && pool.length; i++) {
    const c = pool.splice(Math.floor(r() * pool.length), 1)[0];
    out.push({ source: { type: 'polyfork', id: c.id }, title: c.title, pos: null, brave: r() < 0.5 });
  }
  return out;
}

// Escenario montado de Polyfork: "kits/kit-*.glb" (descargado, en local) o "pf:<kit-id>" (en línea)
async function newKitScene(file) {
  const k = sceneKits.find(s => s.file === file)
    || (file.startsWith('pf:') && { title: '🌐 ' + (kits.find(x => x.id === file.slice(3))?.title || file.slice(3)) });
  const seed = parseInt($('seed').value, 10) || 1;
  const r = rng(seed);
  const hero = getHero();
  if (file.startsWith('pf:') && !getKey()) {
    $('pfkeyRow').hidden = false;
    throw new Error(t('err.needKey'));
  }
  // el kit del selector (por defecto el del escenario): de él salen los malvados si tiene criaturas
  const kitAssets = $('kit').value ? await PF.kitAssets($('kit').value).catch(() => []) : [];
  const npcs = [...castNpcs(r, hero), ...await randomWalkers(r), ...await randomEvils(r, kitAssets)];
  const foodPool = await PF.foods();
  const objects = [];
  for (let i = 0; i < 8 && foodPool.length; i++) {
    const f = foodPool[Math.floor(r() * foodPool.length)];
    objects.push({ id: f.id, title: f.title, cls: 'food', pos: null, rotY: r() * 6.28, thumb: f.thumbnail,
                   kind: 'dynamic', mass: Math.max(0.3, f.mass ?? 0.3), scale: 3, food: true });
  }
  objects.push(...toolRecs(r, 2));   // 2 herramientas cerca de la salida
  await build({ version: 2, mode: 'kit', kitFile: file, kit: { id: file, title: k?.title || file }, seed,
                objects, npcs, player: { source: hero.source, title: hero.title } });
}

// sitio libre al azar cerca de (cx, cz), con suelo debajo
function randomSpot(r, cx, cz, radius, groundAt) {
  for (let t = 0; t < 30; t++) {
    const a = r() * 6.28, d = 2 + r() * radius;
    const x = cx + Math.cos(a) * d, z = cz + Math.sin(a) * d;
    if (G.desc.mode !== 'kit' || groundAt(x, z) !== 0) return [x, z];
  }
  return [cx, cz];
}

function clearWorld() {
  G.running = false;
  scene.remove(worldRoot);
  worldRoot = new THREE.Group();
  scene.add(worldRoot);
  if (G.physics) G.physics.world.free();
  Object.assign(G, { physics: null, hero: null, npcs: [], objects: [], pieces: [], breakQueue: [], score: 0, defeated: 0,
                     held: null, thrown: [], tool: null, markers: [], rebuildSolids: null, mixers: [] });
  updateToolHUD();
  updateScore();
}

async function build(desc) {
  clearWorld();
  await initRapier();
  G.desc = desc;
  keys.clear();   // que no arranque andando con una tecla de antes
  G.physics = new Physics();
  desc.difficulty = desc.difficulty || $('diff').value || 'normal';
  $('diff').value = desc.difficulty;
  setDifficulty(desc.difficulty);

  status(t('st.anims'));
  const extraRaws = await PF.clipRaws_(Object.values(PF_CLIPS));   // clips de Polyfork para sus humanoides
  G.mixers = [];
  const isKit = desc.mode === 'kit';
  const extras = desc.objects.filter(o => o.kitIdx == null && o.id);
  const urls = [...extras.map(o => PF.glbUrl(o.id)), ...desc.npcs.map(n => sourceUrl(n.source)), sourceUrl(desc.player.source)];
  if (desc.terrain) urls.push(PF.glbUrl(desc.terrain.id));
  const online = isKit && desc.kitFile.startsWith('pf:');
  if (isKit && !online) urls.unshift(desc.kitFile);
  status(isKit ? t('st.loadingKit', { kit: desc.kit.title }) : t('st.loadingModels'));
  const loaded = await PF.loadMany(urls, (n, total) => status(t('st.models', { n, total: new Set(urls).size })));
  if (online) {   // escenario montado en línea: pieza a pieza desde Polyfork, con la clave del usuario
    loaded.set(desc.kitFile, await onlineKitScene(desc.kitFile.slice(3), getKey(),
      (n, tot) => status(t('st.online', { n, t: tot }))));
  }

  // suelo: escenario montado, terreno del kit (con colinas) o césped plano
  let groundAt = () => 0;
  let kitPeople = [], spawn = null;
  const tg = desc.terrain && loaded.get(PF.glbUrl(desc.terrain.id));
  if (isKit) {
    const kg = loaded.get(desc.kitFile);
    if (!kg) throw new Error(t('err.loadScene', { file: desc.kitFile }));
    status(t('st.mounting'));
    await new Promise(r => setTimeout(r, 30));
    // las animaciones con que Polyfork compuso a cada persona (Sitting, Talking, Dance…)
    const anims = new Set();
    kg.scene.traverse(o => { if (o.userData?.anim) anims.add(o.userData.anim); });
    const raws = { ...extraRaws, ...await PF.clipRaws_([...anims]) };
    const res = buildKitScene(kg, desc.kitFile, worldRoot, G.physics, { raws });
    G.mixers = res.mixers;   // gente quieta del escenario (de pie o sentada)

    console.log('escenario', desc.kitFile, res.counts);
    groundAt = res.groundAt;
    desc.arena = res.arena;
    spawn = res.spawn;
    kitPeople = res.npcs;   // la gente del propio escenario (se recrea siempre desde el escenario)
    G.objects = res.objects;
    if (desc.kitSaved) {   // partida guardada: lo que se movió, se rompió o se guardó
      const saved = new Map(desc.objects.filter(o => o.kitIdx != null).map(o => [o.kitIdx, o]));
      for (const o of G.objects) {
        const s = saved.get(o.rec.kitIdx);
        if (!s) { o.pivot.removeFromParent(); if (o.body) G.physics.remove(o.body); o.broken = true; continue; }
        if (s.pos?.length === 3) o.body.setTranslation({ x: s.pos[0], y: s.pos[1], z: s.pos[2] }, true);
        if (s.quat) o.body.setRotation({ x: s.quat[0], y: s.quat[1], z: s.quat[2], w: s.quat[3] }, true);
      }
      G.objects = G.objects.filter(o => !o.broken);

    }
  } else if (tg) {
    const tb = placeTerrain(tg, worldRoot, G.physics);
    G.physics.addGround(desc.arena, tb.min.y - 1);     // red de seguridad bajo el terreno
    groundAt = (x, z) => G.physics.groundAt(x, z);
  } else {
    G.physics.addGround(desc.arena);
    const ground = new THREE.Mesh(new THREE.BoxGeometry(desc.arena, 0.2, desc.arena),
      new THREE.MeshStandardMaterial({ color: desc.ground || '#8fc56b', roughness: 1 }));
    ground.position.y = -0.1;
    ground.receiveShadow = true;
    worldRoot.add(ground);
    const grid = new THREE.GridHelper(desc.arena, desc.arena / 2, 0x000000, 0x000000);
    grid.material.opacity = 0.06; grid.material.transparent = true; grid.position.y = 0.005;
    worldRoot.add(grid);
  }
  scene.fog.near = Math.max(35, desc.arena * 0.8);
  scene.fog.far = Math.max(80, desc.arena * 2);

  G.groundAt = groundAt;
  const r = rng(desc.seed + 99);
  const center = desc.player.pos || spawn || [0, 0];
  for (const rec of extras) {
    const g = loaded.get(PF.glbUrl(rec.id));
    if (!g) continue;
    if (!rec.pos) rec.pos = randomSpot(r, center[0], center[1], rec.tool ? 6 : 12, groundAt);
    const o = placeObject(rec, g, worldRoot, G.physics, groundAt);
    G.objects.push(o);
    addMarker(o);
    if (isKit && o.body) o.body.sleep();   // en escenarios: quieto hasta que lo toquen (no lo expulsa una construcción)
  }
  const heroG = loaded.get(sourceUrl(desc.player.source));
  if (!heroG) throw new Error(t('err.loadHero'));
  G.hero = new Actor(heroG, G.physics, { name: 'protagonista', extraRaws });
  const hp = desc.player.pos || spawn || [0, 0];
  G.hero.setPosition(hp[0], hp[1], desc.player.yaw || 0, groundAt(hp[0], hp[1]));
  worldRoot.add(G.hero.pivot);
  // la gente del escenario cobra vida (pasan a ser secundarios; se guardan como parte de la partida)
  for (const kp of kitPeople) {
    const a = new Actor(kp.gltf, G.physics, { name: kp.title, extraRaws });
    if (!a.clips.walk) continue;   // sin animaciones no puede andar: se queda como estaba
    a.setPosition(kp.pos[0], kp.pos[1], kp.yaw, groundAt(kp.pos[0], kp.pos[1]));
    worldRoot.add(a.pivot);
    G.npcs.push(new NPC(a, r, desc.arena / 2, { brave: r() < 0.5 }));
  }
  for (const n of desc.npcs) {
    const g = loaded.get(sourceUrl(n.source));
    if (!g) continue;
    const a = new Actor(g, G.physics, { name: n.title || 'secundario', extraRaws });
    if (!n.pos) n.pos = randomSpot(r, hp[0], hp[1], 6, groundAt);
    a.setPosition(n.pos[0], n.pos[1], r() * 6.28, groundAt(n.pos[0], n.pos[1]));
    worldRoot.add(a.pivot);
    const npc = new NPC(a, r, desc.arena / 2, { brave: n.brave, evil: n.evil });
    npc.descRec = n;
    if (n.hits >= 3) { npc.hits = n.hits; npc.state = 'scared'; a.setMood('😱'); }
    if (n.hp) a.hp = n.hp;
    G.npcs.push(npc);
  }
  if (desc.inventory) G.inventory = desc.inventory.slice(0, INV_MAX);
  renderInventory();
  if (desc.player.hp) G.hero.hp = desc.player.hp;
  updateHUD();
  const missing = Math.max(0, [...new Set(urls)].length - loaded.size + (online ? 1 : 0));
  const anims = Object.entries(G.hero.clips).filter(([, c]) => c).map(([k]) => k).join(', ');
  status(t('st.play', { kit: desc.kit?.title || '', seed: desc.seed, anims: anims || t('st.noAnims') }) +
         (missing ? t('st.missing', { n: missing }) : ''));
  // escenario en línea: avisar si el terreno o alguna pieza no se pudo montar
  const ok = online && loaded.get(desc.kitFile);
  if (ok && (ok.missing || /reserva|sin/.test(ok.terrainNote || ''))) {
    const warn = t('st.onlineWarn', { terrain: ok.terrainNote || t('st.terrainOk'), missing: ok.missing ? t('st.partsNot', { n: ok.missing }) : '' });
    flashStatus(warn);
    status($('status').textContent + '\n' + warn);
  }
  G.graceUntil = performance.now() + 2500;   // que los objetos se asienten sin romperse
  G.running = true;
  $('panel').classList.add('hidden');        // a jugar: el panel se pliega (☰ para abrirlo)
  document.activeElement?.blur();   // que Espacio no vuelva a pulsar «Generar»
  canvas.focus();
}

// Estado actual para guardar (posiciones reales; los objetos rotos no se guardan)
function snapshot() {
  const objects = G.objects.filter(o => !o.broken).map(o => {
    const rec = { ...o.rec };
    if (o.rec.kind === 'dynamic') {
      const p = o.body.translation(), q = o.body.rotation();
      rec.pos = [p.x, p.y, p.z].map(v => +v.toFixed(3));
      rec.quat = [q.x, q.y, q.z, q.w].map(v => +v.toFixed(4));
    }
    return rec;
  });
  const hp = G.hero.position;
  if (G.tool) {   // la herramienta que lleva en la mano: se guarda a sus pies
    const { pos, quat, ...rec } = G.tool.o.rec;
    objects.push({ ...rec, pos: [hp.x + 0.6, hp.z], kind: 'dynamic' });
  }
  const npcs = G.npcs.filter(w => w.descRec && w.state !== 'dead')   // los monstruos derrotados no vuelven
    .map(w => ({ ...w.descRec, pos: [+w.a.position.x.toFixed(2), +w.a.position.z.toFixed(2)], hits: w.hits, hp: Math.max(1, w.a.hp) }));
  return { ...G.desc, objects, npcs, inventory: G.inventory, kitSaved: G.desc.mode === 'kit',
           player: { ...G.desc.player, pos: [+hp.x.toFixed(2), +hp.z.toFixed(2)], yaw: G.hero.yaw, hp: Math.max(1, G.hero.hp) },
           savedAt: new Date().toISOString() };
}

// ---------------------------------------------------------------- controles y cámara
const keys = new Set();
addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
  if (e.repeat) { keys.add(e.code); return; }
  keys.add(e.code);
  if (!G.running) return;
  if (e.code === 'Space') { e.preventDefault(); G.hero?.jump(); }
  if (e.code === 'KeyJ' || e.code === 'KeyF') doAction();
  if (e.code === 'KeyE') G.held ? placeHeld() : pickUp();
  if (e.code === 'KeyQ') storeHeld();
  if (e.code === 'KeyC') eat();
  if (e.code === 'KeyV') recenterCamera();
  if (e.code === 'KeyR' && G.held) G.held.rotY += Math.PI / 4;
  const n = /^Digit([1-8])$/.exec(e.code);
  if (n) takeOut(parseInt(n[1], 10) - 1);
});
addEventListener('keyup', e => keys.delete(e.code));
// si la ventana pierde el foco con una tecla pulsada, nunca llega su "soltar": se vaciaba solo
// al volver a pulsarla y el personaje seguía andando. Ahora se sueltan todas.
const releaseAll = () => keys.clear();
addEventListener('blur', releaseAll);
document.addEventListener('visibilitychange', () => { if (document.hidden) releaseAll(); });
addEventListener('pointerdown', e => { if (!canvas.contains(e.target)) releaseAll(); });
const cam = { yaw: Math.PI, pitch: 0.35, dist: 5.5 };
// V o 🎯: cámara detrás del personaje, a la distancia y altura de siempre
function recenterCamera() {
  if (G.hero) cam.yaw = G.hero.yaw;
  cam.pitch = 0.35; cam.dist = 5.5;
  resize();   // por si la ventana cambió de tamaño sin avisar
}
let drag = null;
canvas.addEventListener('pointerdown', e => { drag = { x: e.clientX, y: e.clientY, moved: false }; canvas.setPointerCapture(e.pointerId); });
canvas.addEventListener('pointermove', e => {
  if (!drag) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
  cam.yaw -= dx * 0.006;
  cam.pitch = THREE.MathUtils.clamp(cam.pitch + dy * 0.004, 0.05, 1.2);
  drag.x = e.clientX; drag.y = e.clientY;
});
canvas.addEventListener('pointerup', () => { if (drag && !drag.moved && G.running) doAction(); drag = null; });
canvas.addEventListener('wheel', e => { cam.dist = THREE.MathUtils.clamp(cam.dist * (1 + Math.sign(e.deltaY) * 0.1), 2.5, 14); }, { passive: true });

// J / clic: si lleva algo, lo lanza; si no, golpea (con la herramienta, si la tiene)
function doAction() {
  if (!G.hero || G.hero.ko) return;
  if (G.held) return throwHeld();
  if (G.hero.punch()) G.punchAt = performance.now() + 250;
}

// ---------------------------------------------------------------- herramientas
// ¿El objeto está al alcance y delante? (mide hasta su caja, no hasta su centro: sirve
// para edificios grandes)
function inReachBox(o, reach) {
  if (!o._box || o.rec.kind !== 'fixed') o._box = new THREE.Box3().setFromObject(o.pivot);
  const hp = G.hero.position;
  const q = o._box.clampPoint(new THREE.Vector3(hp.x, THREE.MathUtils.clamp(hp.y, o._box.min.y, o._box.max.y), hp.z), new THREE.Vector3());
  const d = flat(q.sub(hp));
  const dist = d.length();
  return dist < reach && (dist < 0.4 || d.normalize().dot(G.hero.forward) > 0.2);
}

// nombre de una herramienta en el idioma actual (si no hay traducción, el de Polyfork)
const toolName = rec => t('tool.' + rec.id, {}, rec.title);

function findHand(model) {
  let hand = null;
  model.traverse(o => {
    if (!hand && o.isBone && /^(hand\.?_?r|handr|righthand|r_?hand|mixamorig:?righthand)(_\d+)?$/i.test(o.name)) hand = o;
  });
  return hand;
}

// coger la herramienta: va sujeta a la mano derecha (se mueve con el golpe)
function equip(o) {
  removeMarker(o);
  o.pivot.removeFromParent();
  if (o.body) G.physics.remove(o.body);
  o.body = null;
  o.broken = true;   // fuera del mundo mientras se lleva
  G.objects = G.objects.filter(x => x !== o);
  const bone = findHand(G.hero.model);
  const parent = bone || G.hero.pivot;
  parent.updateMatrixWorld(true);
  const ws = parent.getWorldScale(new THREE.Vector3());
  const holder = new THREE.Group();
  holder.scale.set(1 / ws.x, 1 / ws.y, 1 / ws.z);   // tamaño real aunque el hueso esté escalado
  o.pivot.position.set(0, 0, 0);
  o.pivot.quaternion.identity();
  o.pivot.updateMatrixWorld(true);
  const size = new THREE.Box3().setFromObject(o.pivot).getSize(new THREE.Vector3());
  // el lado más largo (el mango) a lo largo de los dedos (+Y del hueso de la mano)
  if (size.x >= size.y && size.x >= size.z) o.pivot.rotation.z = Math.PI / 2;
  else if (size.z > size.y) o.pivot.rotation.x = -Math.PI / 2;
  const len = Math.max(size.x, size.y, size.z);
  o.pivot.position.y = len * 0.32;      // se agarra por el mango
  holder.add(o.pivot);
  if (bone) bone.add(holder);
  else { holder.position.set(0.3, 0, 0.35); G.hero.pivot.add(holder); }
  G.tool = { o, holder };
  G.hero.playOnce('pickup', 0.6);
  updateToolHUD();
  flashStatus(t('g.gotTool', { emoji: o.rec.tool, name: toolName(o.rec).toLowerCase() }));
}

function unequip() {
  const t = G.tool;
  if (!t) return null;
  t.holder.removeFromParent();
  G.tool = null;
  updateToolHUD();
  const { pos, quat, ...rec } = t.o.rec;
  return rec;
}

// soltar la herramienta delante
async function dropTool() {
  const rec = unequip();
  if (!rec) return;
  const g = await PF.loadGLTF(PF.glbUrl(rec.id));
  const p = G.hero.position.add(G.hero.forward.multiplyScalar(1));
  const o = placeObject({ ...rec, pos: [p.x, p.z], rotY: G.hero.yaw, kind: 'dynamic' }, g, worldRoot, G.physics, G.groundAt);
  G.objects.push(o);
  addMarker(o);
}

function updateToolHUD() {
  const el = $('tooltxt');
  if (el) el.textContent = G.tool ? ` ${G.tool.o.rec.tool}` : '';
}

// emoji flotando sobre cada herramienta del mapa, para encontrarlas
function addMarker(o) {
  if (!o.rec.tool) return;
  const sprite = emojiSprite(o.rec.tool);
  sprite.scale.setScalar(0.6);
  worldRoot.add(sprite);
  G.markers.push({ o, sprite });
}
function removeMarker(o) {
  const m = G.markers.find(x => x.o === o);
  if (m) { m.sprite.removeFromParent(); G.markers = G.markers.filter(x => x !== m); }
}

const flat = v => v.setY(0);
function inFront(pos, reachExtra = 0) {
  const h = G.hero, d = flat(pos.clone().sub(h.position));
  const dist = d.length();
  return { dist, ok: dist < 0.9 + h.radius + reachExtra && (dist < 0.3 || d.normalize().dot(h.forward) > 0.25) };
}

function resolvePunch() {
  const h = G.hero, fwd = h.forward;
  if (G.tool) {   // con herramienta: se rompe CUALQUIER cosa (también edificios y vallas)
    for (const o of G.objects) {
      if (o.broken || o.rec.kind === 'deco' || o.rec.tool || !inReachBox(o, 1.1 + h.radius)) continue;
      if (o.rec.cls === 'animal') {   // a los animales solo se les empuja
        const k = Math.min(o.mass * 5, 4000);
        o.body?.applyImpulse({ x: fwd.x * k, y: k * 0.3, z: fwd.z * k }, true);
        continue;
      }
      G.breakQueue.push({ o, push: fwd.clone().multiplyScalar(4) });
    }
    for (const npc of G.npcs) {
      if (inFront(npc.a.position, npc.a.radius + 0.8).ok) npc.punched(fwd, 7, 3);   // con herramienta, 3 de daño
    }
    G.shake = 0.12;
    return;
  }
  for (const o of G.objects) {
    if (o.broken || o.rec.kind !== 'dynamic' || o === G.held?.o) continue;
    if (!inFront(o.pivot.position, Math.min(1.2, o.maxDim / 2)).ok) continue;
    if (o.rec.breakable) G.breakQueue.push({ o, push: fwd.clone().multiplyScalar(3) });
    else {
      const k = Math.min(o.mass * 4, 3000);
      o.body.applyImpulse({ x: fwd.x * k, y: k * 0.35, z: fwd.z * k }, true);
    }
  }
  for (const npc of G.npcs) {
    if (inFront(npc.a.position, npc.a.radius + 0.2).ok) npc.punched(fwd, 4.5, 1);
  }
}

// los secundarios valientes también pegan (1 punto por golpe)
function heroHit(fromNpc) {
  if (G.hero.ko) return;
  const dir = flat(G.hero.position.sub(fromNpc.a.position));
  if (G.held) placeHeld(true);   // con el golpe se le cae lo que llevaba
  const ko = G.hero.hurt(dir, 5, fromNpc.damage);
  G.shake = 0.35;
  updateHUD();
  if (ko) {   // ¡K.O.! a los 3 s vuelve a empezar en el centro con la vida llena
    flashStatus(t('g.ko'));
    setTimeout(() => {
      if (!G.hero) return;
      G.hero.getUp(MAX_HP);
      G.hero.setPosition(0, 0, 0, G.groundAt ? G.groundAt(0, 0) : 0);
      updateHUD();
    }, 3000);
  }
}

// ---------------------------------------------------------------- vida y comida
function updateScore() {
  $('score').textContent = `💥 ${G.score}` + (G.defeated ? ` · 💀 ${G.defeated}` : '');
}

function updateHUD() {
  if (!G.hero) return;
  const hp = G.hero.hp;
  $('hpfill').style.width = `${(hp / MAX_HP) * 100}%`;
  $('hptxt').textContent = `${hp}/${MAX_HP}`;
}

// C: comer la fruta/verdura que llevas en la mano o la que tienes delante (+2 de vida)
function eat() {
  if (!G.hero || G.hero.ko) return;
  let o = G.held?.o.rec.food ? G.held.o : null;
  if (!o) {
    let best = null;
    for (const x of G.objects) {
      if (x.broken || !x.rec.food) continue;
      const f = inFront(x.pivot.position, Math.min(0.8, x.maxDim / 2));
      if (f.ok && (!best || f.dist < best.dist)) best = { o: x, dist: f.dist };
    }
    o = best?.o;
  }
  if (!o) return flashStatus(t('g.noFood'));
  if (G.hero.hp >= MAX_HP) return flashStatus(t('g.fullLife'));
  if (G.held?.o === o) release();
  worldRoot.remove(o.pivot);
  if (o.body) G.physics.remove(o.body);
  o.broken = true;
  G.objects = G.objects.filter(x => x !== o);
  G.hero.heal(2);
  G.hero.playOnce('eat', 1);
  updateHUD();
  flashStatus(t('g.ate', { name: o.rec.title, hp: G.hero.hp, max: MAX_HP }));
}

// ---------------------------------------------------------------- coger, colocar, lanzar, inventario
const canCarry = o => !o.broken && o.rec.kind === 'dynamic' && o.mass <= 80 && o.maxDim <= 1.8;

function pickUp() {
  if (G.tool) return dropTool();   // con la herramienta en la mano, E la suelta
  let best = null;
  for (const o of G.objects) {
    if (!canCarry(o)) continue;
    const f = inFront(o.pivot.position, Math.min(0.9, o.maxDim / 2) + (o.rec.tool ? 0.4 : 0));
    // las herramientas tienen preferencia (se ven pequeñas en el suelo)
    const score = f.dist - (o.rec.tool ? 1 : 0);
    if (f.ok && (!best || score < best.score)) best = { o, dist: f.dist, score };
  }
  if (!best) return flashStatus(t('g.noLight'));
  if (best.o.rec.tool) return equip(best.o);
  hold(best.o);
  G.hero.playOnce('pickup', 0.6);
}

function hold(o) {
  G.physics.setHeld(o.body, true);
  G.held = { o, rotY: 0 };
  G.hero.ignore = o.collider || o.body.collider(0);
  G.hero.carrying = true;
  flashStatus(t('g.carrying', { name: o.rec.title }));
}

function release() {
  const { o } = G.held;
  G.physics.setHeld(o.body, false);
  G.hero.ignore = null;
  G.hero.carrying = false;
  G.held = null;
  return o;
}

function heldTarget() {
  const h = G.hero, o = G.held.o;
  const p = h.position.add(h.forward.multiplyScalar(h.radius + o.half.z + 0.15));
  p.y = Math.max(o.half.y + 0.02, h.position.y - h.height / 2 + h.height * 0.55);
  return p;
}

// colocar delante, en el suelo
function placeHeld(dropped = false) {
  if (!G.held) return;
  const o = G.held.o;
  const p = heldTarget();
  p.y = o.half.y + 0.03;
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), G.hero.yaw + G.held.rotY);
  release();
  o.body.setTranslation(p, true);
  o.body.setRotation(q, true);
  o.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
  o.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
  if (!dropped) flashStatus(t('g.placed', { name: o.rec.title }));
}

function throwHeld() {
  const o = release();
  const fwd = G.hero.forward;
  const v = THREE.MathUtils.clamp(14 - o.mass * 0.12, 5, 13);
  o.body.setLinvel({ x: fwd.x * v + G.hero.vel.x, y: 3.2, z: fwd.z * v + G.hero.vel.z }, true);
  o.body.setAngvel({ x: (Math.random() - 0.5) * 6, y: (Math.random() - 0.5) * 6, z: (Math.random() - 0.5) * 6 }, true);
  G.thrown.push({ o, until: performance.now() + 2500 });
  G.graceUntil = Math.min(G.graceUntil, performance.now());
  G.hero.playOnce('throw', 0.6) || G.hero.playOnce('punch', 0.6);
}

function storeHeld() {
  if (G.inventory.length >= INV_MAX) return flashStatus(t('g.invFull'));
  if (!G.held && G.tool) {   // guardar la herramienta
    G.inventory.push(unequip());
    renderInventory();
    return flashStatus(t('g.toolStored'));
  }
  if (!G.held) return flashStatus(t('g.takeFirst'));
  const o = release();
  worldRoot.remove(o.pivot);
  G.physics.remove(o.body);
  o.broken = true;   // fuera del mundo
  G.objects = G.objects.filter(x => x !== o);
  const { pos, quat, ...rec } = o.rec;
  G.inventory.push(rec);
  renderInventory();
  flashStatus(t('g.stored', { name: rec.title }));
}

async function takeOut(i) {
  const rec = G.inventory[i];
  if (!rec || !G.hero) return;
  if (G.held) placeHeld();
  const kitSrc = !rec.kitFile ? null
    : rec.kitFile.startsWith('pf:') ? await onlineKitScene(rec.kitFile.slice(3), getKey()) : await PF.loadGLTF(rec.kitFile);
  const g = kitSrc ? kitPart(kitSrc, rec.kitIdx) : await PF.loadGLTF(PF.glbUrl(rec.id));
  if (!g) return flashStatus(t('g.cantTake', { name: rec.title }));
  G.inventory.splice(i, 1);
  renderInventory();
  const p = G.hero.position.add(G.hero.forward.multiplyScalar(1));
  const o = placeObject({ ...rec, pos: [p.x, p.z], rotY: G.hero.yaw, kind: 'dynamic' }, g, worldRoot, G.physics, G.groundAt);
  G.objects.push(o);
  if (rec.tool) {   // una herramienta se saca directamente a la mano
    if (G.tool) await dropTool();
    return equip(o);
  }
  hold(o);
}

function renderInventory() {
  const bar = $('inv');
  bar.innerHTML = '';
  for (let i = 0; i < INV_MAX; i++) {
    const rec = G.inventory[i];
    const slot = document.createElement('div');
    slot.className = 'slot' + (rec ? '' : ' empty');
    slot.title = rec ? `${rec.title} (tecla ${i + 1})` : '';
    slot.innerHTML = `<span class="n">${i + 1}</span>` + (rec ? (rec.thumb ? `<img src="${rec.thumb}" alt="">` : `<b>${rec.title.slice(0, 10)}</b>`) : '');
    if (rec) slot.onclick = () => takeOut(i);
    bar.appendChild(slot);
  }
}

let statusTimer = null;
function flashStatus(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => el.classList.remove('show'), 2500);
}

// ---------------------------------------------------------------- bucle
const clock = new THREE.Clock();
const tmpV = new THREE.Vector3();
function loop() {
  requestAnimationFrame(loop);
  const dt = Math.min(clock.getDelta(), 0.05);
  if (G.running && G.hero) {
    const look = new THREE.Vector3(Math.sin(cam.yaw), 0, Math.cos(cam.yaw));
    const right = new THREE.Vector3(-look.z, 0, look.x);
    const f = (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) - (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0);
    const s = (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) - (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0);
    const move = look.multiplyScalar(f).add(right.multiplyScalar(s));
    if (move.lengthSq() > 0) move.normalize().multiplyScalar(keys.has('ShiftLeft') || keys.has('ShiftRight') ? SPEED.run : SPEED.walk);
    if (G.held) move.multiplyScalar(0.8);   // cargado se va más despacio
    // personajes y lo que se lleva en las manos: dentro de cada paso fijo de la física
    const tick = h => {
      G.hero.update(h, move);
      // nivel de detalle: lo caro es la colisión de cada personaje al moverse (~0,1 ms por
      // personaje y paso). Los que no te persiguen ni pelean se actualizan menos cuanto más
      // lejos (con el tiempo acumulado): >12 m a 30 Hz, >35 m a 15 Hz. Se alternan entre ellos
      // (según su número) para repartir el trabajo entre pasos.
      const hp = G.hero.position;
      G.stepN = (G.stepN || 0) + 1;
      G.npcs.forEach((npc, i) => {
        npc.acc = (npc.acc || 0) + h;
        const calm = npc.state !== 'hunt' && npc.state !== 'fight';
        const d2 = calm ? npc.a.position.distanceToSquared(hp) : 0;
        const every = d2 > 35 * 35 ? 4 : d2 > 12 * 12 ? 2 : 1;
        if (every > 1 && (G.stepN + i) % every && npc.acc < 0.1) return;
        const step = Math.min(npc.acc, 0.1);
        npc.acc = 0;
        if (npc.update(step, G.hero)) heroHit(npc);
      });
    // monstruos derrotados: fuera del juego (no reviven)
    for (const npc of G.npcs.filter(n => n.gone)) {
      worldRoot.remove(npc.a.pivot);
      G.physics.world.removeCharacterController(npc.a.ctrl);
      G.physics.world.removeRigidBody(npc.a.body);
      G.defeated++;
      updateScore();
    }
    G.npcs = G.npcs.filter(n => !n.gone);
      if (G.held) {   // lo que lleva va delante, a la altura del pecho
        const p = heldTarget();
        const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), G.hero.yaw + G.held.rotY);
        G.held.o.body.setNextKinematicTranslation(p);
        G.held.o.body.setNextKinematicRotation(q);
      }
    };
    if (G.punchAt && performance.now() >= G.punchAt) { G.punchAt = 0; resolvePunch(); }
    // objetos lanzados que dan a un secundario
    const now = performance.now();
    G.thrown = G.thrown.filter(t => t.until > now && !t.o.broken);
    for (const t of G.thrown) {
      const v = t.o.body.linvel();
      if (Math.hypot(v.x, v.y, v.z) < 3) continue;
      const tp = t.o.body.translation();
      for (const npc of G.npcs) {
        const np = npc.a.position;
        if (Math.hypot(np.x - tp.x, np.z - tp.z) < npc.a.radius + t.o.maxDim / 2 && Math.abs(np.y - tp.y) < npc.a.height / 2 + 0.3) {
          npc.punched(new THREE.Vector3(v.x, 0, v.z), 5, t.o.mass > 15 ? 3 : 2);   // lanzado duele más
          t.until = 0;
          if (t.o.rec.breakable) G.breakQueue.push({ o: t.o, push: new THREE.Vector3() });
          break;
        }
      }
    }
    G.physics.step(dt, (data, force) => {
      if (performance.now() > G.graceUntil && !data.broken && !G.breakQueue.some(b => b.o === data)) G.breakQueue.push({ o: data, push: new THREE.Vector3() });
    }, tick);
    for (const { o, push } of G.breakQueue.splice(0)) {
      if (o.broken || o === G.held?.o) continue;
      G.pieces.push(...shatter(o, worldRoot, G.physics, push));

      G.score++;
      updateScore();
    }
    for (const m of G.mixers || []) m.update(dt);   // gente quieta del escenario
    for (const m of G.markers) {   // emoji flotando sobre las herramientas
      m.sprite.position.copy(m.o.pivot.position);
      m.sprite.position.y += 0.9 + Math.sin(performance.now() / 300) * 0.12;
    }
    for (const p of G.pieces) {
      p.ttl -= dt;
      if (p.ttl < 1) p.grp.scale.setScalar(Math.max(0.01, p.ttl));
      if (p.ttl <= 0) { worldRoot.remove(p.grp); G.physics.remove(p.body); }
    }
    G.pieces = G.pieces.filter(p => p.ttl > 0);
    // cámara detrás del protagonista: apunta al MODELO que se ve (no al cuerpo físico invisible)
    G.hero.pivot.updateMatrixWorld();
    const target = G.hero.pivot.getWorldPosition(new THREE.Vector3()).add(tmpV.set(0, G.hero.height * 0.35, 0));
    const back = new THREE.Vector3(Math.sin(cam.yaw), 0, Math.cos(cam.yaw)).multiplyScalar(-cam.dist * Math.cos(cam.pitch));
    const want = target.clone().add(back).add(tmpV.set(0, cam.dist * Math.sin(cam.pitch), 0));
    // colisión de cámara: si un edificio/terreno tapa, se acerca al momento; al quedar libre,
    // vuelve a su distancia poco a poco
    const off = want.clone().sub(target), dmax = off.length();
    const free = G.physics.cameraFree(target, off.clone().divideScalar(dmax), dmax + 0.3);
    const dist = Math.max(0.4, Math.min(dmax, free - 0.3));
    cam.cur = dist < (cam.cur ?? dmax) ? dist : THREE.MathUtils.damp(cam.cur ?? dmax, dist, 3, dt);
    want.copy(target).addScaledVector(off, cam.cur / dmax);
    camera.position.lerp(want, cam.cur < dmax - 0.05 ? 1 - Math.exp(-dt * 30) : 1 - Math.exp(-dt * 10));
    camera.lookAt(target);
    if (G.shake > 0) {   // temblor al recibir un golpe
      G.shake -= dt;
      camera.position.add(tmpV.set(Math.random() - 0.5, Math.random() - 0.5, 0).multiplyScalar(G.shake * 0.5));
    }
    sun.position.copy(target).add(tmpV.set(12, 20, 8));
    sun.target.position.copy(target);
    sun.target.updateMatrixWorld();
  } else {
    // sin partida: la cámara da vueltas (window.orbita = radio, para ver un escenario entero)
    const t = performance.now() / 4000, rad = window.orbita || 18;
    camera.position.set(Math.sin(t) * rad, rad * 0.55, Math.cos(t) * rad);
    camera.lookAt(0, 0, 0);
  }
  renderer.render(scene, camera);
}

window.juego = G;   // para depurar desde la consola del navegador
window.juegoDebug = { snapshot, build, renderer, camera, cam };
initUI();
loop();

// Acceso a Polyfork (https://polyfork.dev): kits, assets y GLB.
// Licencia: CC BY 4.0 o licencia Polyfork. No redistribuimos los archivos: se descargan
// de su CDN al usarlos (uno a uno, con caché del navegador) y en las partidas guardadas
// solo se apunta su id.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { t } from './i18n.js';

const API = 'https://polyfork.dev/api';
const CDN = 'https://polyfork.dev/cdn';
const loader = new GLTFLoader();
const gltfCache = new Map();   // url -> Promise<gltf>

async function getJSON(url) {
  for (let intento = 0; intento < 4; intento++) {
    const r = await fetch(url);
    if (r.status === 429) { await new Promise(res => setTimeout(res, 1500 * (intento + 1))); continue; }
    if (!r.ok) throw new Error(t('err.http', { status: r.status, url }));
    return r.json();
  }
  throw new Error(t('err.rate'));
}

export async function listKits() {
  const d = await getJSON(`${API}/kits`);
  return d.kits.filter(k => k.status === 'published' && k.parts_published > 10)
    .map(k => ({ ...k, placements: k.composition?.placements || 0 }))   // >0 = tiene escenario montado
    .sort((a, b) => a.title.localeCompare(b.title));
}

export async function kitAssets(kitId) {
  const d = await getJSON(`${API}/assets?kit=${encodeURIComponent(kitId)}&per_page=100`);
  return d.assets.map(slim);
}

export async function characters(query = '', page = 1) {
  const q = query ? `&q=${encodeURIComponent(query)}` : '';
  const d = await getJSON(`${API}/assets?class=character&per_page=60&page=${page}${q}`);
  return { total: d.total, items: d.assets.map(slim) };
}

function slim(a) {
  return {
    id: a.id, title: a.title, cls: a.class, thumbnail: a.thumbnail,
    size: a.size_m ? [a.size_m.x, a.size_m.y, a.size_m.z] : null,
    mass: a.mass_kg ?? null, rigged: !!a.has_skeleton,
  };
}

// Descarga con caché persistente (Cache API) para no volver a pedir lo mismo a Polyfork
async function fetchBuffer(url) {
  let cache = null;
  try { cache = await caches.open('polyfork-glb-v1'); } catch { /* sin caché (modo privado) */ }
  if (cache) {
    const hit = await cache.match(url);
    if (hit) return hit.arrayBuffer();
  }
  let r;
  for (let intento = 0; intento < 4; intento++) {
    r = await fetch(url);
    if (r.status !== 429) break;
    await new Promise(res => setTimeout(res, 1500 * (intento + 1)));
  }
  if (!r.ok) throw new Error(t('err.download', { status: r.status, url }));
  if (cache) { try { await cache.put(url, r.clone()); } catch { /* cuota llena */ } }
  return r.arrayBuffer();
}

export function glbUrl(id) { return `${CDN}/${id}.glb`; }

// Carga un GLB (de Polyfork, de la app o de un archivo del usuario: blob:) una sola vez
export function loadGLTF(url) {
  if (!gltfCache.has(url)) {
    gltfCache.set(url, (async () => {
      const buf = !url.startsWith('http')     // blob:, personajes/, kits/ -> archivos locales
        ? await (await fetch(url)).arrayBuffer()
        : await fetchBuffer(url);
      return new Promise((res, rej) => loader.parse(buf, '', res, rej));
    })());
  }
  return gltfCache.get(url);
}

// ---------------------------------------------------------------- comida
// Frutas y verduras: sirven para recuperar vida. Polyfork tiene una colección suelta
// (clase "ultra": manzana, plátano, zanahoria…) que se reparte por cualquier mapa.
export const FOOD_RE = /apple|pear|banana|orange|lemon|berr|grape|melon|cherry|peach|plum|pineapple|avocado|carrot|tomato|cabbage|lettuce|broccoli|potato|corn|pepper|cucumber|eggplant|onion|pumpkin|turnip|radish|beet|kiwi|mango|coconut|lime|veg|fruit|produce|bread|cheese/i;
let foodCache = null;
export function foods() {
  if (!foodCache) foodCache = Promise.all([1, 2].map(p => getJSON(`${API}/assets?class=ultra&per_page=100&page=${p}`).catch(() => ({ assets: [] }))))
    .then(ds => ds.flatMap(d => d.assets).filter(a => FOOD_RE.test(a.title) && !/acorn|chili/i.test(a.title)).map(slim));
  return foodCache;
}

// ---------------------------------------------------------------- animaciones extra
// Biblioteca de clips de Polyfork (CC0, Quaternius) para sus personajes humanoides
// (esqueleto con nombres Mixamo). Formato: { times, tracks: {Hueso: [quats]}, hips: [xyz] }.
const clipRaws = new Map();
const slug = n => n.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
export function clipRaw(name) {
  const url = `${CDN}/anim-${slug(name)}.json`;
  if (!clipRaws.has(url)) clipRaws.set(url, fetch(url).then(r => r.ok ? r.json() : null).catch(() => null));
  return clipRaws.get(url);
}
export async function clipRaws_(names) {
  const raws = await Promise.all(names.map(clipRaw));
  return Object.fromEntries(names.map((n, i) => [n, raws[i]]));
}
const BAKED_HIP = 0.95;
// Convierte un clip crudo en AnimationClip para ESTE modelo (enlaza por uuid de hueso)
export function rawToClip(raw, name, root) {
  if (!raw) return null;
  const bones = {};
  // "Hips_1", "Spine2_3"…: three.js añade sufijos si el GLB tiene varios personajes
  root.traverse(o => { if (o.isBone) { const n = o.name.replace(/_\d+$/, ''); if (!bones[n]) bones[n] = o; } });
  if (!['Hips', 'Spine2', 'LeftForeArm', 'RightUpLeg'].every(n => bones[n])) return null;  // no es humanoide Polyfork
  const tracks = [];
  for (const [bone, values] of Object.entries(raw.tracks)) {
    const b = bones[bone];
    if (b && values.length) tracks.push(new THREE.QuaternionKeyframeTrack(`${b.uuid}.quaternion`, raw.times.slice(), Float32Array.from(values)));
  }
  const hips = bones.Hips, rest = hips.position.clone();
  const ratio = (rest.y || BAKED_HIP) / BAKED_HIP;
  const pos = new Float32Array(raw.hips.length);
  for (let i = 0; i < raw.hips.length; i += 3) { pos[i] = rest.x; pos[i + 1] = rest.y + raw.hips[i + 1] * ratio; pos[i + 2] = rest.z; }
  tracks.push(new THREE.VectorKeyframeTrack(`${hips.uuid}.position`, raw.times.slice(), pos));
  return new THREE.AnimationClip(name, -1, tracks);
}

// Varias descargas a la vez, pero pocas (respeto a Polyfork)
export async function loadMany(urls, onProgress, concurrency = 4) {
  const out = new Map();
  let done = 0;
  const queue = [...new Set(urls)];
  async function worker() {
    while (queue.length) {
      const u = queue.shift();
      try { out.set(u, await loadGLTF(u)); } catch (e) { console.warn('No se pudo cargar', u, e); }
      onProgress?.(++done, out.size + queue.length + (done - out.size));
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  return out;
}

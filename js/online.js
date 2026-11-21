// Escenarios montados EN LÍNEA (sin descargar nada): para cuando el juego está publicado en
// una web (Netlify…) o no se han descargado los kits.
//   1. La composición (qué pieza va dónde) la da la API de Polyfork con la clave del usuario
//      (cuenta gratuita, https://polyfork.dev/account). La clave se guarda solo en su navegador.
//   2. Cada pieza se construye con su módulo público /cdn/<id>.mjs -> createAsset(params),
//      con los mismos ajustes con los que Polyfork compuso el escenario.
//   3. El resultado tiene la misma forma que un kit-*.glb descargado: una raíz con una pieza
//      por hijo (nombre = pieza), así que scene.js lo trata igual (física, gente, objetos).
import * as THREE from 'three';
import { loadGLTF, glbUrl } from './polyfork.js';
import { t } from './i18n.js';

const API = 'https://polyfork.dev/api';
const CDN = 'https://polyfork.dev/cdn';
const built = new Map();      // kitId -> Promise<{ scene }>
const factories = new Map();  // asset id -> Promise<createAsset | null>

const KEY_STORE = 'polyfork-api-key';
export function getKey() { try { return localStorage.getItem(KEY_STORE) || ''; } catch { return ''; } }
export function setKey(k) { try { k ? localStorage.setItem(KEY_STORE, k.trim()) : localStorage.removeItem(KEY_STORE); } catch { /* sin almacenamiento */ } }

async function api(path, key) {
  const r = await fetch(`${API}${path}`, { headers: key ? { Authorization: `Bearer ${key}` } : {} });
  if (r.status === 401 || r.status === 403) throw new Error(t('err.badKey'));
  if (!r.ok) throw new Error(t('err.pfStatus', { status: r.status, path }));
  return r.json();
}

// ¿De quién es la clave? (para comprobar con qué cuenta de Polyfork se está jugando)
export async function whoAmI(key) {
  const me = await api('/me', key);
  return { email: me.email || me.account?.email || '?', plan: me.plan || me.account?.plan || '' };
}

function factory(id) {
  if (!factories.has(id)) {
    factories.set(id, import(/* @vite-ignore */ `${CDN}/${id}.mjs`)
      .then(m => m.default || m.createAsset || null)
      .catch(err => { console.warn('pieza sin módulo', id, err.message); return null; }));
  }
  return factories.get(id);
}

// módulo que exige la clave (programa del terreno): se descarga con ella y se importa desde un blob
async function importWithKey(url, key) {
  const full = url.startsWith('http') ? url : `https://polyfork.dev${url.startsWith('/') ? '' : '/'}${url}`;
  const r = await fetch(full, { headers: { Authorization: `Bearer ${key}` } });
  if (!r.ok) throw new Error(t('err.terrain', { status: r.status }));
  const src = await r.text();
  const blobUrl = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
  try { return await import(/* @vite-ignore */ blobUrl); } finally { URL.revokeObjectURL(blobUrl); }
}

const num = v => (typeof v === 'number' ? v : parseFloat(v)) || 0;
const deg = v => num(v) * Math.PI / 180;

// Normaliza una fila del layout (la API y LAYOUT.json usan nombres parecidos)
function readRow(row) {
  const key = row.part ?? row.key ?? row.asset ?? row.id ?? row.name;
  const p = row.position ?? row.pos ?? row.p ?? [row.x, row.y, row.z];
  const rot = row.rotation ?? row.rot ?? [row.rx, row.ry, row.rz];
  const s = row.s ?? row.scale ?? 1;
  return { key, pos: p.map(num), rot: rot.map(deg), scale: Array.isArray(s) ? s.map(num) : [num(s) || 1, num(s) || 1, num(s) || 1],
           params: row.params ?? row.knobs ?? {}, module: row.module ?? row.terrain_module, anim: row.anim };
}

// test (solo para pruebas): { kit, terrainUrl } ya descargados, sin usar la clave
export async function onlineKitScene(kitId, key, onProgress, test = null) {
  if (built.has(kitId) && !test) return built.get(kitId);
  const job = (async () => {
    const kit = test?.kit || await api(`/kits/${encodeURIComponent(kitId)}`, key);
    let layout = kit.layout;
    if (!Array.isArray(layout)) {
      const j = await api(`/kits/${encodeURIComponent(kitId)}/layout`, key).catch(() => null);
      layout = Array.isArray(j) ? j : (j?.layout || j?.placements || j?.rows);
    }
    if (!Array.isArray(layout) || !layout.length) throw new Error(t('err.noLayout'));
    console.log('escenario en línea', kitId, layout.length, 'piezas · ejemplo de fila:', layout[0], '· claves del kit:', Object.keys(kit));

    // nombre de pieza -> id de asset (la lista de piezas del kit trae ambos)
    const idOf = new Map();
    for (const p of kit.parts || kit.assets || []) {
      for (const k of [p.key, p.part, p.slug, p.name, p.id]) if (k) idOf.set(k, p.id);
    }
    const group = new THREE.Group();
    group.name = 'kit-composition';
    const rows = layout.map(readRow);
    let done = 0, missing = 0, terrainNote = rows.some(r => r.key === '_terrain' || r.key === 'terrain') ? '' : 'el kit no trae terreno';
    const queue = rows.map((r, i) => ({ r, i }));
    const slots = new Array(rows.length).fill(null);
    async function worker() {
      while (queue.length) {
        const { r, i } = queue.shift();
        try {
          let obj = null;
          if (r.key === '_terrain' || r.key === 'terrain') {
            try {   // programa del terreno del kit (con la clave)
              // la fila dice "terrain.mjs" (relativo a la descarga); la dirección buena está en kit.terrain
              const abs = r.module && /^(https?:|\/)/.test(r.module) ? r.module : null;
              const url = abs || kit.terrain?.module || `/api/kits/${kitId}/terrain.mjs`;
              const m = test?.terrainUrl ? await import(/* @vite-ignore */ test.terrainUrl) : await importWithKey(url, key);
              const make = m.default || m.createTerrain || m.buildTerrain || m.createAsset;
              obj = make ? await make(r.params) : null;
            } catch (err) { console.warn('programa del terreno:', err.message); }
            if (!obj?.isObject3D) {   // reserva: el terreno público del kit (GLB del CDN)
              const tp = (kit.parts || kit.assets || []).find(p => p.class === 'terrain' || /terrain/.test(p.id || ''));
              if (tp) obj = (await loadGLTF(glbUrl(tp.id))).scene.clone(true);
              terrainNote = obj ? 'terreno de reserva' : 'sin terreno';
            } else terrainNote = 'terreno del kit';
            if (obj) obj.name = 'kit-terrain';
          } else {
            const make = await factory(idOf.get(r.key) || r.key);
            obj = make ? await make(r.params) : null;
            if (obj) { obj.name = r.key; if (r.anim) obj.userData.anim = r.anim; }   // animación de esa persona
          }
          if (obj) {
            obj.position.set(...r.pos);
            obj.rotation.set(r.rot[0], r.rot[1], r.rot[2], 'XYZ');
            obj.scale.set(...r.scale);
            slots[i] = obj;
          } else missing++;
        } catch (err) { missing++; console.warn('pieza', r.key, err.message); }
        onProgress?.(++done, rows.length);
      }
    }
    await Promise.all(Array.from({ length: 6 }, worker));
    for (const o of slots) if (o) group.add(o);   // mismo orden que el layout (para guardar partida)
    if (missing) console.warn(`escenario en línea: ${missing} piezas no se pudieron montar`);
    if (!group.children.length) throw new Error(t('err.noPieces'));
    console.log('escenario en línea montado:', group.children.length, 'piezas ·', missing, 'fallaron ·', terrainNote);
    return { scene: group, animations: [], missing, terrainNote };
  })();
  built.set(kitId, job);
  job.catch(() => built.delete(kitId));
  return job;
}

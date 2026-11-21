// Guardar / cargar partidas en un archivo .juego (un ZIP):
//   escena.json  -> kit, semilla, objetos (posición actual) y personajes
//   propios/*.glb -> personajes propios cargados desde el ordenador (los de Polyfork NO se
//                    guardan: solo su id, se vuelven a descargar al cargar la partida)
import JSZip from 'jszip';

export async function saveGame(scene, customFiles) {
  const zip = new JSZip();
  zip.file('escena.json', JSON.stringify(scene, null, 1));
  for (const [name, blob] of customFiles) zip.file(`propios/${name}`, blob);
  const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
  const a = document.createElement('a');
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  a.href = URL.createObjectURL(blob);
  a.download = `mundo-${scene.kit?.title?.replace(/\W+/g, '_') || 'dibujos'}-${stamp}.juego`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

export async function loadGame(file) {
  const zip = await JSZip.loadAsync(file);
  const scene = JSON.parse(await zip.file('escena.json').async('string'));
  const custom = new Map();
  for (const f of Object.values(zip.files)) {
    if (f.name.startsWith('propios/') && !f.dir) {
      custom.set(f.name.slice('propios/'.length), await f.async('blob'));
    }
  }
  return { scene, custom };
}

// Física con Rapier: suelo, paredes invisibles, cuerpos de objetos y sincronización con three.js
import RAPIER from 'rapier';
import * as THREE from 'three';

export let R = null;            // módulo Rapier ya inicializado
export async function initRapier() {
  if (!R) { await RAPIER.init(); R = RAPIER; }
  return R;
}

export class Physics {
  constructor() {
    this.world = new R.World({ x: 0, y: -9.81, z: 0 });
    this.events = new R.EventQueue(true);
    this.bodies = [];          // { body, object3d } dinámicos a sincronizar
    this.byCollider = new Map(); // collider.handle -> datos del objeto (para roturas)
    this.acc = 0;
  }

  // suelo plano a la altura floorY (con terreno: red de seguridad por debajo) y paredes invisibles
  addGround(size, floorY = 0) {
    const b = this.world.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(0, floorY - 0.5, 0));
    this.world.createCollider(R.ColliderDesc.cuboid(size, 0.5, size).setFriction(0.9), b);
    const h = 40, t = 0.5, s = size / 2;
    for (const [x, z, hx, hz] of [[s + t, 0, t, s + t], [-s - t, 0, t, s + t], [0, s + t, s + t, t], [0, -s - t, s + t, t]]) {
      const w = this.world.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(x, floorY + h - 5, z));
      this.world.createCollider(R.ColliderDesc.cuboid(hx, h, hz), w);
    }
  }

  // Terreno: malla de colisión exacta
  addTrimesh(vertices, indices) {
    const b = this.world.createRigidBody(R.RigidBodyDesc.fixed());
    this.terrain = this.world.createCollider(R.ColliderDesc.trimesh(vertices, indices).setFriction(0.9), b);
    return b;
  }

  // Construcción hecha de cajas orientadas (una por pieza de su malla): mucho más barata para
  // los personajes que una malla de triángulos (redes de portería, vallas: miles de triángulos)
  addBoxes(boxes) {
    const b = this.world.createRigidBody(R.RigidBodyDesc.fixed());
    for (const { c, q, h } of boxes) {
      this.world.createCollider(R.ColliderDesc.cuboid(Math.max(h.x, 0.02), Math.max(h.y, 0.02), Math.max(h.z, 0.02))
        .setTranslation(c.x, c.y, c.z).setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }).setFriction(0.7), b);
    }
    return b;
  }

  // Construcciones de un escenario montado: malla de colisión exacta (no cuenta como suelo)
  addStatic(vertices, indices) {
    const b = this.world.createRigidBody(R.RigidBodyDesc.fixed());
    this.world.createCollider(R.ColliderDesc.trimesh(vertices, indices).setFriction(0.7), b);
    return b;
  }

  // Suelo hecho de cajas (baldosas, caminos, manchas de hierba): como malla de triángulos
  // (35.000 en el estadio) mover a cada personaje costaba ~1 ms; con cajas, casi nada.
  addGroundBoxes(boxes) {
    const body = this.addBoxes(boxes);
    this.groundSet = this.groundSet || new Set();
    for (let i = 0; i < body.numColliders(); i++) this.groundSet.add(body.collider(i).handle);
    this.world.step();   // que los rayos de groundAt ya las vean
    return body;
  }

  // Altura del SUELO en (x, z): rayo hacia abajo solo contra el terreno y las piezas de suelo
  // (no tejados, objetos ni personajes). Sin suelo debajo: 0.
  groundAt(x, z) {
    const ray = new R.Ray({ x, y: 300, z }, { x: 0, y: -1, z: 0 });
    let best = null;
    if (this.terrain) {
      const toi = this.terrain.castRay(ray, 600, true);
      if (toi != null && toi >= 0) best = toi;
    }
    if (this.groundSet?.size) {
      const hit = this.world.castRay(ray, 600, true, undefined, undefined, undefined, undefined,
        c => this.groundSet.has(c.handle));
      const toi = hit ? (hit.timeOfImpact ?? hit.toi) : null;
      if (toi != null && (best == null || toi < best)) best = toi;
    }
    return best != null ? 300 - best : 0;
  }

  // Cámara: distancia libre desde `from` en la dirección `dir` (unitaria) hasta `max`, chocando
  // solo con lo FIJO (construcciones, terreno, paredes; no personajes ni objetos sueltos).
  // Los impactos casi en el origen (el personaje metido en una caja) se ignoran.
  cameraFree(from, dir, max) {
    const ray = new R.Ray({ x: from.x, y: from.y, z: from.z }, { x: dir.x, y: dir.y, z: dir.z });
    const hit = this.world.castRay(ray, max, true, R.QueryFilterFlags.ONLY_FIXED, undefined, undefined, undefined,
      c => !this.groundSet?.has(c.handle) || dir.y < 0);
    const toi = hit ? (hit.timeOfImpact ?? hit.toi) : null;
    return toi != null && toi > 0.1 ? toi : max;
  }

  // Caja de colisión para un objeto. `pivot` es un Group cuyo origen es el centro de la caja.
  addBox(pivot, half, { dynamic = false, mass = 10, rotY = 0, data = null } = {}) {
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rotY);
    const desc = (dynamic ? R.RigidBodyDesc.dynamic() : R.RigidBodyDesc.fixed())
      .setTranslation(pivot.position.x, pivot.position.y, pivot.position.z)
      .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
      .setLinearDamping(0.2).setAngularDamping(0.4);
    const body = this.world.createRigidBody(desc);
    const cd = R.ColliderDesc.cuboid(Math.max(half.x, 0.03), Math.max(half.y, 0.03), Math.max(half.z, 0.03))
      .setFriction(0.7).setRestitution(0.1);
    if (dynamic) cd.setMass(Math.max(0.2, mass));
    const col = this.world.createCollider(cd, body);
    if (data) {
      col.setActiveEvents(R.ActiveEvents.CONTACT_FORCE_EVENTS);
      col.setContactForceEventThreshold(Math.max(400, mass * 160));   // golpe fuerte = se rompe
      this.byCollider.set(col.handle, data);
      data.collider = col;
    }
    if (dynamic) this.bodies.push({ body, object3d: pivot });
    return body;
  }

  // coger un objeto = pasarlo a cinemático (lo movemos nosotros); soltarlo = dinámico otra vez
  setHeld(body, held) {
    body.setBodyType(held ? R.RigidBodyType.KinematicPositionBased : R.RigidBodyType.Dynamic, true);
  }

  remove(body) {
    this.bodies = this.bodies.filter(b => b.body !== body);
    const n = body.numColliders();
    for (let i = 0; i < n; i++) this.byCollider.delete(body.collider(i).handle);
    this.world.removeRigidBody(body);
  }

  // Paso fijo de 1/60 s. `tick(h)` se llama antes de cada paso: ahí se mueven los personajes,
  // así la velocidad no depende de los Hz de la pantalla (60, 144, 165…).
  step(dt, onHit, tick) {
    this.acc = Math.min(this.acc + dt, 0.1);
    while (this.acc >= 1 / 60) {
      tick?.(1 / 60);
      this.world.step(this.events);
      this.events.drainContactForceEvents(ev => {
        for (const h of [ev.collider1(), ev.collider2()]) {
          const d = this.byCollider.get(h);
          if (d) onHit?.(d, ev.totalForceMagnitude());
        }
      });
      this.acc -= 1 / 60;
    }
    for (const { body, object3d } of this.bodies) {
      const p = body.translation(), r = body.rotation();
      object3d.position.set(p.x, p.y, p.z);
      object3d.quaternion.set(r.x, r.y, r.z, r.w);
    }
  }
}

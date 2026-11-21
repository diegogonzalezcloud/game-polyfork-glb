// Personajes: modelo GLB animado + cápsula física (controlador cinemático de Rapier).
// Funciona con cualquier GLB con esqueleto: busca las animaciones por nombre
// (idle, walk, run, jump, punch). Los humanoides de Polyfork reciben además clips de su
// biblioteca (golpe, recibir golpe, lanzar, coger, andar cargando).
import * as THREE from 'three';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { R } from './physics.js';
import { rawToClip } from './polyfork.js';

const NAMES = {
  idle: ['idle', 'stand', 'breath'],
  walk: ['walk'],
  run: ['run', 'sprint', 'jog'],
  jump: ['jump'],
  punch: ['punch', 'attack', 'swing', 'kick', 'breath', 'bite', 'claw', 'slam', 'fire'],
};
// Dificultad: cuánto atacan los malvados (y los paseantes valientes cuando se defienden)
//   aggro: distancia a la que te ven · lose: a la que te dejan · cooldown: segundos entre golpes
//   hitChance: probabilidad de que un golpe acierte · speed: factor de velocidad al perseguir
export const DIFFICULTY = {
  easy:   { aggro: 3.5, lose: 7,  cooldown: 4.0, hitChance: 0.45, speed: 0.55, bigDamage: 1 },
  normal: { aggro: 6,   lose: 10, cooldown: 2.4, hitChance: 0.8,  speed: 0.8,  bigDamage: 1 },
  hard:   { aggro: 9,   lose: 14, cooldown: 1.4, hitChance: 1,    speed: 1,    bigDamage: 2 },
};
let DIFF = DIFFICULTY.normal;
export function setDifficulty(level) { DIFF = DIFFICULTY[level] || DIFFICULTY.normal; }

// caras de enfado de los malvados (cada vez que te ven, una distinta)
const EVIL_MOODS = ['😠', '😡', '👿', '🤬', '💢', '😤', '😈', '👹', '🗯️'];
// criaturas malvadas de Polyfork (comprobadas: traen Idle/Walk/Run; el dragón además FireBreath)
export const MONSTERS = [
  'red-fire-dragon-base', 'green-gas-dragon-base', 'goblin-berserker-base', 'goblin-assassin-base', 'goblin-2461c8',
  'magma-goblin-base', 'skeleton-warrior-base', 'wolf-base', 'teen-zombie-b5bb27', 'orc-hunter-base',
  'black-bear-adbdc7', 'thorn-boar-base', 'sea-ghost-base', 'undead-pirate-608c9b', 'iridescent-treegolem-base',
];
export const MONSTER_RE = /dragon|wolf|bear|boar|monster|zombie|skeleton|ghost|ghoul|demon|troll|goblin|orc|golem|spider|undead|ogre|witch|bandit|vampire|beast|creature|kraken|serpent/i;
// clips de la biblioteca de Polyfork que se usan para cada acción
export const PF_CLIPS = { idle: 'Idle', walk: 'Walk', run: 'Run', punch: 'Punch jab', hit: 'Hit head', hit2: 'Hit chest', throw: 'Throw', pickup: 'Pick up',
                          carry: 'Walk carrying', ko: 'Death', getup: 'Get up', eat: 'Eating', sit: 'Sitting',
                          jump: 'Jump start' };   // salto: los humanoides de Polyfork no traen el suyo
export const MAX_HP = 10;

// Barra de vida estilo Diablo: verde lo que queda, rojo lo perdido
function healthBar() {
  const c = document.createElement('canvas');
  c.width = 128; c.height = 18;
  const tex = new THREE.CanvasTexture(c);
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false }));
  s.scale.set(0.75, 0.105, 1);
  s.renderOrder = 11;
  s.visible = false;
  const draw = (hp, max) => {
    const g = c.getContext('2d');
    g.fillStyle = '#111'; g.fillRect(0, 0, 128, 18);
    g.fillStyle = '#c62828'; g.fillRect(2, 2, 124, 14);
    g.fillStyle = '#43c443'; g.fillRect(2, 2, 124 * Math.max(0, hp) / max, 14);
    g.fillStyle = 'rgba(0,0,0,.35)';   // separaciones de cada punto
    for (let i = 1; i < max; i++) g.fillRect(2 + 124 * i / max, 2, 1, 14);
    tex.needsUpdate = true;
  };
  return { sprite: s, draw };
}

function findClip(clips, key) {
  const lower = clips.map(c => [c, c.name.toLowerCase()]);
  for (const w of NAMES[key] || []) {
    const hit = lower.find(([, n]) => n.includes(w));
    if (hit) return hit[0];
  }
  return null;
}

export function emojiSprite(txt) {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  g.font = '96px "Segoe UI Emoji", "Apple Color Emoji", sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(txt, 64, 70);
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false }));
  s.scale.setScalar(0.45);
  s.renderOrder = 10;
  return s;
}

export class Actor {
  constructor(gltf, physics, { name = 'personaje', height = null, extraRaws = null } = {}) {
    this.name = name;
    this.physics = physics;
    this.model = SkeletonUtils.clone(gltf.scene);
    this.mats = [];
    this.model.traverse(o => {
      if (!o.isMesh) return;
      o.castShadow = true; o.frustumCulled = false;
      o.material = Array.isArray(o.material) ? o.material.map(m => m.clone()) : o.material.clone();  // propios, para el destello
      for (const m of [].concat(o.material)) if (m.emissive) this.mats.push(m);
    });
    let box = new THREE.Box3().setFromObject(this.model);
    // velocidad a la que cada clip avanza sin patinar (la escribe rig_character.py en el
    // esqueleto: userData.velocidad_walk / velocidad_run, en m/s a su tamaño original)
    this.natSpeed = null;
    this.animScale = 1;
    gltf.scene.traverse(o => {
      const u = o.userData;
      if (u && u.velocidad_walk) this.natSpeed = { walk: u.velocidad_walk, run: u.velocidad_run || u.velocidad_walk, carry: u.velocidad_walk };
    });
    if (height) {
      this.animScale = height / (box.max.y - box.min.y);
      this.model.scale.multiplyScalar(this.animScale); box = new THREE.Box3().setFromObject(this.model);
    }
    const size = box.getSize(new THREE.Vector3());
    this.height = size.y;
    this.reach = Math.max(size.x, size.z) / 2;   // dragones y trolls llegan más lejos
    this.radius = THREE.MathUtils.clamp(this.height * 0.17, 0.12, 0.4);
    const halfH = Math.max(0.05, this.height / 2 - this.radius);
    this.pivot = new THREE.Group();
    this.pivot.add(this.model);
    const c = box.getCenter(new THREE.Vector3());
    this.model.position.set(-c.x, -this.height / 2 - box.min.y, -c.z);

    this.mixer = new THREE.AnimationMixer(this.model);
    this.clips = {};
    for (const k of Object.keys(NAMES)) this.clips[k] = findClip(gltf.animations, k);
    // clips extra de Polyfork (solo encajan en sus humanoides)
    this.polyforkHumanoid = false;
    if (extraRaws) {
      for (const [key, clipName] of Object.entries(PF_CLIPS)) {
        if (this.clips[key]) continue;
        const clip = rawToClip(extraRaws[clipName], clipName, this.model);
        if (clip) { this.clips[key] = clip; this.polyforkHumanoid = true; }
      }
    }
    if (!this.clips.run) this.clips.run = this.clips.walk;
    this.current = null;
    this.busyUntil = 0;

    const body = physics.world.createRigidBody(R.RigidBodyDesc.kinematicPositionBased().setTranslation(0, this.height / 2 + 0.05, 0));
    this.collider = physics.world.createCollider(R.ColliderDesc.capsule(halfH, this.radius).setFriction(0.5), body);
    this.body = body;
    this.ctrl = physics.world.createCharacterController(0.02);
    this.ctrl.enableAutostep(0.35, 0.2, true);
    this.ctrl.enableSnapToGround(0.3);
    this.ctrl.setMaxSlopeClimbAngle(50 * Math.PI / 180);
    this.ctrl.setApplyImpulsesToDynamicBodies(true);
    this.ctrl.setCharacterMass(Math.max(20, this.height * 35));

    this.vel = new THREE.Vector3();
    this.knockVel = new THREE.Vector3();
    this.yaw = 0;
    this.grounded = false;
    this.ignore = null;        // collider que no debe chocar con él (lo que lleva en las manos)
    this.carrying = false;
    this.flashT = 0;
    this.mood = null;
    // vida
    this.hp = MAX_HP;
    this.ko = false;
    this.bar = healthBar();
    this.bar.sprite.position.y = this.height / 2 + 0.2;
    this.pivot.add(this.bar.sprite);
    this.barT = 0;
    this.bar.draw(this.hp, MAX_HP);
    this.play('idle');
  }

  showBar(seconds = 4) {
    this.bar.draw(this.hp, MAX_HP);
    this.bar.sprite.visible = true;
    this.barT = seconds;
  }

  heal(n) {
    this.hp = Math.min(MAX_HP, this.hp + n);
    this.showBar(3);
  }

  // K.O.: cae al suelo (animación "Death" si es de Polyfork; si no, se tumba)
  knockOut() {
    this.ko = true;
    this.koClip = this.play('ko', { once: true, fade: 0.1 });
    this.busyUntil = Infinity;
  }

  getUp(hp) {
    this.ko = false;
    this.hp = hp;
    this.busyUntil = 0;
    if (!this.playOnce('getup', 1.2)) this.play('idle');
    this.showBar(3);
  }

  setPosition(x, z, yaw = 0, groundY = 0) {
    this.body.setTranslation({ x, y: groundY + this.height / 2 + 0.05, z }, true);
    this.yaw = yaw;
  }

  get position() { const p = this.body.translation(); return new THREE.Vector3(p.x, p.y, p.z); }
  get forward() { return new THREE.Vector3(Math.sin(this.yaw), 0, Math.cos(this.yaw)); }
  get busy() { return performance.now() < this.busyUntil; }

  play(key, { once = false, fade = 0.18 } = {}) {
    const clip = this.clips[key];
    if (!clip) return false;
    if (this.current === key && !once) return true;
    const action = this.mixer.clipAction(clip);
    action.reset();
    action.setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, Infinity);
    action.clampWhenFinished = once;
    action.timeScale = 1;
    if (this.currentAction && this.currentAction !== action) action.crossFadeFrom(this.currentAction, fade, false);
    action.play();
    this.currentAction = action;
    this.current = key;
    if (once) this.busyUntil = performance.now() + Math.min(clip.duration, 1.4) * 1000;
    return true;
  }

  playOnce(key, maxSeconds = 1.4) {
    const ok = this.play(key, { once: true, fade: 0.08 });
    if (ok) this.busyUntil = performance.now() + Math.min(this.clips[key].duration, maxSeconds) * 1000;
    return ok;
  }

  punch() {
    if (this.busy) return false;
    this.playOnce('punch', 0.9);
    this.busyUntil = Math.max(this.busyUntil, performance.now() + 450);
    return true;
  }

  jump() {
    if (!this.grounded || this.ko) return;
    this.vel.y = 5.2;
    this.grounded = false;
    if (this.clips.jump && !this.carrying) this.play('jump', { once: true, fade: 0.08 });
  }

  // recibir un golpe: resta vida, retroceso, destello rojo y animación de dolor si la tiene.
  // Devuelve true si este golpe le deja K.O.
  hurt(dir, strength = 4, damage = 1) {
    if (this.ko) return false;
    this.hp = Math.max(0, this.hp - damage);
    this.showBar();
    this.knockVel.copy(dir).setY(0).normalize().multiplyScalar(strength);
    this.vel.y = Math.max(this.vel.y, 2.2);
    this.flashT = 0.25;
    if (this.hp <= 0) { this.knockOut(); return true; }
    if (!this.playOnce(Math.random() < 0.5 ? 'hit' : 'hit2', 0.5) && !this.playOnce('hit', 0.5)) {
      this.busyUntil = performance.now() + 250;   // aturdido un momento, sin animación propia
    }
    return false;
  }

  setMood(emoji) {
    if (this.mood?.txt === emoji) return;
    if (this.mood) { this.pivot.remove(this.mood.sprite); this.mood = null; }
    if (!emoji) return;
    const sprite = emojiSprite(emoji);
    sprite.position.y = this.height / 2 + 0.5;
    this.pivot.add(sprite);
    this.mood = { txt: emoji, sprite };
  }

  // move: vector XZ deseado (m/s)
  update(dt, move) {
    if (this.ko) move = new THREE.Vector3();   // K.O.: no se mueve
    const speed = Math.hypot(move.x, move.z);
    this.vel.x = THREE.MathUtils.damp(this.vel.x, move.x, 12, dt);
    this.vel.z = THREE.MathUtils.damp(this.vel.z, move.z, 12, dt);
    this.vel.y -= 9.81 * dt;
    this.knockVel.multiplyScalar(Math.exp(-dt * 5));
    const desired = {
      x: (this.vel.x + this.knockVel.x) * dt, y: this.vel.y * dt, z: (this.vel.z + this.knockVel.z) * dt,
    };
    // quieto en el suelo y sin empujones: no hace falta calcular colisiones (ahorra mucho
    // con muchos secundarios parados en escenarios grandes)
    const still = this.lite && this.grounded && Math.abs(desired.x) + Math.abs(desired.z) < 1e-4 &&
      this.knockVel.lengthSq() < 0.01 && this.vel.y <= 0;
    if (!still) {
      const ign = this.ignore;
      this.ctrl.computeColliderMovement(this.collider, desired, undefined, undefined,
        ign ? (c => c.handle !== ign.handle) : undefined);
      const m = this.ctrl.computedMovement();
      this.grounded = this.ctrl.computedGrounded();
      if (this.grounded && this.vel.y < 0) this.vel.y = -0.5;
      const p = this.body.translation();
      this.body.setNextKinematicTranslation({ x: p.x + m.x, y: p.y + m.y, z: p.z + m.z });
    }

    if (speed > 0.1) {
      const target = Math.atan2(move.x, move.z);
      let d = target - this.yaw;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      this.yaw += d * Math.min(1, dt * 12);
    }
    if (!this.busy) {
      if (this.grounded || this.current !== 'jump') {
        const moving = speed > 0.25;
        const want = this.carrying && moving && this.clips.carry ? 'carry'
          : speed > 4.3 ? 'run' : moving ? 'walk' : 'idle';
        this.play(want);
      }
    }
    // ritmo de la animación según la velocidad (que los pies no patinen)
    const ws = this.currentAction && ['walk', 'run', 'carry'].includes(this.current);
    if (ws) {
      const nat = this.natSpeed?.[this.current];
      if (nat) this.currentAction.timeScale = THREE.MathUtils.clamp(speed / (nat * this.animScale), 0.6, 3.6);
      else this.currentAction.timeScale = THREE.MathUtils.clamp(speed / (this.current === 'run' ? 5.5 : 2.2), 0.6, 1.9);
    }
    this.mixer.update(dt);
    // destello rojo al recibir un golpe
    if (this.flashT > 0) {
      this.flashT -= dt;
      const k = Math.max(0, this.flashT) / 0.25;
      for (const mat of this.mats) mat.emissive.setRGB(0.9 * k, 0.05 * k, 0.05 * k);
    }
    // tumbado si está K.O. y no tiene animación propia de caer
    const lie = this.ko && !this.koClip ? -Math.PI / 2 : 0;
    this.model.rotation.x = THREE.MathUtils.damp(this.model.rotation.x, lie, 10, dt);
    // la barra de vida se ve unos segundos tras un golpe o al curarse
    if (this.barT > 0) { this.barT -= dt; if (this.barT <= 0 && !this.ko) this.bar.sprite.visible = false; }
    const t = this.body.translation();
    this.pivot.position.set(t.x, t.y, t.z);
    this.pivot.rotation.y = this.yaw;
  }
}

// Secundarios: pasean; si les pegas, unos huyen y otros se lían a golpes contigo,
// hasta que tras 3 golpes salen corriendo asustados.
export class NPC {
  constructor(actor, rng, half, { brave, evil } = {}) {
    this.a = actor; this.rng = rng; this.half = half;
    // secundario "ligero": sin subir escalones automáticamente y sin cálculo si está quieto
    actor.lite = true;
    actor.ctrl.disableAutostep();
    this.brave = brave ?? rng() < 0.5;
    this.evil = !!evil;        // malvado: te ataca en cuanto te acercas
    this.state = 'wander';     // wander | flee | fight | scared | hunt | ko
    this.hits = 0;
    this.timer = 0;
    this.cool = 0;
    this.pendingHit = 0;
    this.target = null; this.wait = 1 + rng() * 2;
    this.gone = false;         // true = derrotado y retirado del juego (main lo quita)
  }

  // daño de sus golpes según la dificultad (los grandes, dragones y trolls, más)
  get damage() { return this.a.height > 2 ? DIFF.bigDamage : 1; }

  // el protagonista le ha pegado (o le ha dado algo lanzado)
  punched(fromDir, strength = 4, damage = 1) {
    if (this.state === 'ko' || this.state === 'dead') return;
    this.hits++;
    if (this.a.hurt(fromDir, strength, damage)) {
      if (this.evil) {   // ¡monstruo derrotado! no revive: se queda en el suelo y desaparece
        this.state = 'dead'; this.timer = 6; this.a.setMood('💀');
      } else {           // paseante K.O.: al rato se levanta
        this.state = 'ko'; this.timer = 8; this.a.setMood('💫');
      }
      return;
    }
    if (this.evil) { this.state = 'hunt'; return; }  // el malvado no se asusta: sigue a por ti
    if (this.hits >= 3) { this.state = 'scared'; this.a.setMood('😱'); }
    else if (this.brave) { this.state = 'fight'; this.timer = 12; this.a.setMood('😠'); }
    else { this.state = 'flee'; this.timer = 6; this.a.setMood('😨'); }
  }

  // perseguir y pegar (pelea del paseante valiente y ataque del malvado)
  chase(dt, toHero, dist, speed) {
    const reach = this.a.reach + 0.75;
    let move = new THREE.Vector3();
    if (dist > reach) move = toHero.clone().normalize().multiplyScalar(speed * DIFF.speed);
    else if (this.cool <= 0 && !this.a.busy) {
      this.a.yaw = Math.atan2(toHero.x, toHero.z);
      this.a.punch();
      this.cool = DIFF.cooldown * (0.8 + this.rng() * 0.4);
      this.pendingHit = 0.3;
    }
    let landed = false;
    if (this.pendingHit > 0) {
      this.pendingHit -= dt;
      // en fácil/normal algunos golpes fallan
      if (this.pendingHit <= 0 && dist < reach + 0.4 && this.rng() < DIFF.hitChance) landed = true;
    }
    return { move, landed };
  }

  // devuelve true en el instante en que su golpe alcanza al protagonista
  update(dt, hero) {
    const p = this.a.position;
    const toHero = hero.position.clone().sub(p).setY(0);
    const dist = toHero.length();
    let move = new THREE.Vector3();
    let landed = false;
    this.cool -= dt;
    if (this.state === 'dead') {   // monstruo derrotado: se hunde en el suelo y se retira
      this.timer -= dt;
      if (this.timer < 1.5) this.a.model.position.y -= dt * 0.8;
      if (this.timer <= 0) this.gone = true;
      this.a.update(dt, move);
      return false;
    }
    if (this.state === 'ko') {   // en el suelo; al rato se levanta asustado
      this.timer -= dt;
      if (this.timer <= 0) { this.a.getUp(3); this.state = 'scared'; this.a.setMood('😱'); }
      this.a.update(dt, move);
      return false;
    }
    if (hero.ko && (this.state === 'fight' || this.state === 'hunt')) { this.state = 'wander'; this.a.setMood('😎'); }
    // malvado: si te acercas, te ve (cara de enfado distinta cada vez) y va a por ti
    if (this.evil && !hero.ko) {
      if (this.state === 'wander' && dist < DIFF.aggro) {
        this.state = 'hunt';
        this.a.setMood(EVIL_MOODS[Math.floor(this.rng() * EVIL_MOODS.length)]);
      } else if (this.state === 'hunt' && dist > DIFF.lose) {
        this.state = 'wander'; this.a.setMood(null);
      }
    }
    if (this.state === 'hunt') {
      const r = this.chase(dt, toHero, dist, this.a.height > 2 ? 4 : 4.6);
      this.a.update(dt, r.move);
      return r.landed;
    }
    const away = () => {
      const v = toHero.clone().multiplyScalar(-1).normalize();
      // si está contra la pared, que corra a lo largo de ella
      const nx = p.x + v.x * 2, nz = p.z + v.z * 2, h = this.half - 1;
      if (Math.abs(nx) > h) v.x = 0;
      if (Math.abs(nz) > h) v.z = 0;
      if (v.lengthSq() < 0.01) v.set(-Math.sign(p.z) || 1, 0, Math.sign(p.x) || 1);
      return v.normalize();
    };
    if (this.state === 'fight') {
      this.timer -= dt;
      if (dist > 14 || this.timer <= 0) { this.state = 'wander'; this.a.setMood(null); }
      else ({ move, landed } = this.chase(dt, toHero, dist, 4.8));
    } else if (this.state === 'flee' || this.state === 'scared') {
      if (this.state === 'flee') { this.timer -= dt; if (this.timer <= 0) { this.state = 'wander'; this.a.setMood(null); } }
      const range = this.state === 'scared' ? 8 : 12;
      if (dist < range) move = away().multiplyScalar(6.5);
      else this.wanderStep(dt, p, m => { move = m; });
    } else {
      if (dist < 1.6) move = away().multiplyScalar(3);     // que no le pisen
      else this.wanderStep(dt, p, m => { move = m; });
    }
    this.a.update(dt, move);
    return landed;
  }

  wanderStep(dt, p, set) {
    if (this.wait > 0) { this.wait -= dt; set(new THREE.Vector3()); return; }
    if (!this.target || p.distanceTo(this.target) < 0.6) {
      const h = this.half - 2;
      this.target = new THREE.Vector3((this.rng() * 2 - 1) * h, p.y, (this.rng() * 2 - 1) * h);
      if (this.rng() < 0.35) this.wait = 1 + this.rng() * 3;
    }
    set(this.target.clone().sub(p).setY(0).normalize().multiplyScalar(1.5));
  }
}

import * as THREE from 'three';
import {
  AvatarAnimator,
  avatarLod,
  clipInfo,
  clipSetUrl,
  clipSkeletonFor,
  loadAvatar,
  loadClipSet,
} from 'rocketbox-threejs';
import { createGuestBrains, GUEST_RADIUS, viewingSpots } from './lib/guest-brain.js';
import { walkableAreas } from './lib/layout.js';

const GAITS = ['stroll', 'stroll', 'walk'];
const LOOKING = ['idle', 'idle', 'idle_breathe', 'idle_look_around', 'listen'];
const FADE = 0.35; // seconds between one movement and the next
const DETAIL_WITHIN = 5; // metres from the camera at which the finer model shows
const LOAD_DETAIL_WITHIN = 9;
const BODY_HALF = 0.2; // half the side of the box the visitor bumps into
const OVERHEAD = 2.4; // a camera higher than this passes over everyone
const VISITOR_SPACE = 0.95; // how wide a berth guests give the visitor, in metres
const DRONE_SPACE = 1.6; // ... and the faster tour camera

const pick = (list) => list[Math.floor(Math.random() * list.length)];

async function loadCast(dir) {
  const res = await fetch(`${dir}guests.json`);
  // A missing file comes back as the index page from some servers, hence the type check.
  if (!res.ok || !res.headers.get('content-type')?.includes('json')) {
    throw new Error('No guests found. Run "npm run guests" first.');
  }
  return (await res.json()).cast;
}

/** One guest's body: the avatar at two levels of detail, the finer one fetched on first approach. */
async function createBody(id, dir, clipSets) {
  const load = (lod) => loadAvatar({ id, lod, baseUrl: dir }, { castShadow: true, receiveShadow: true });
  const group = new THREE.Group();
  const levels = {};
  function addLevel(name, avatar) {
    avatar.scene.visible = name === 'low';
    group.add(avatar.scene);
    levels[name] = { avatar, animator: new AvatarAnimator(avatar, { fade: FADE, inPlace: true }), clip: null };
  }
  addLevel('low', await load('low'));

  // Children fit neither skeleton exactly, so they go by their name.
  const skeleton = clipSkeletonFor(levels.low.avatar) ?? (/(^|_)Female_/.test(id) ? 'female' : 'male');
  const clips = clipSets[skeleton];
  const gait = pick(GAITS);
  const speed = clipInfo(clips.clipFor(gait, levels.low.avatar)).speed;
  let showing = 'low';
  let walking = false;
  let clip = pick(LOOKING);
  let detail = null; // the finer model's download, once it has been asked for

  function loadDetail() {
    detail = load('mid').then(
      (avatar) => addLevel('mid', avatar),
      (err) => console.error(`${id} stays at low detail`, err),
    );
  }

  /** Puts the body where the brain says it is, in step with how fast it is moving. */
  function pose(guest, camera, dt) {
    group.position.set(guest.x, 0, guest.z);
    group.rotation.y = guest.yaw;
    const distance = Math.hypot(camera.position.x - guest.x, camera.position.z - guest.z);
    if (!detail && distance < LOAD_DETAIL_WITHIN) loadDetail();

    const moving = guest.pace > 0.08;
    if (moving !== walking) {
      walking = moving;
      clip = moving ? gait : pick(LOOKING);
    }
    const before = levels[showing];
    if (levels.mid) {
      const copies = { mid: levels.mid.avatar, low: levels.low.avatar };
      showing = avatarLod(camera, group, copies, { low: DETAIL_WITHIN, hysteresis: 0.15 });
    }
    const level = levels[showing];
    const swapped = level !== before;
    if (level.clip !== clip) {
      level.clip = clip;
      level.animator.play(clips.clipFor(clip, level.avatar), swapped ? { fade: 0 } : {});
    }
    const action = level.animator.current;
    // The other copy takes over mid-stride.
    if (swapped && before.clip === clip) action.time = before.animator.current.time;
    action.timeScale = walking ? Math.max(0.4, guest.pace / speed) : 1;
    level.animator.update(dt);
  }

  return { group, speed, pose, settled: () => detail };
}

/**
 * Gallery guests: avatars who wander from sculpture to sculpture.
 * @param {THREE.Scene} scene
 * @param {object} layout from computeLayout()
 * @param {{ baseUrl: string, count: number, plinths: Array<object> }} options
 *   `count` is capped by the cast that was fetched and by the places there are to stand
 * @returns {Promise<{
 *   count: number, boxes: Array<{x:number,z:number,halfX:number,halfZ:number}>,
 *   update: (dt: number, camera: THREE.Camera, onTour: boolean) => void,
 *   settled: () => Promise<unknown>,
 * }>} `boxes` follow the guests, for the visitor's collision test
 */
export async function createGuests(scene, layout, { baseUrl, count, plinths }) {
  const dir = `${baseUrl}guests/`;
  const cast = (await loadCast(dir)).slice(0, Math.min(count, viewingSpots(layout).length));
  const [female, male] = await Promise.all([
    loadClipSet(clipSetUrl('female', dir)),
    loadClipSet(clipSetUrl('male', dir)),
  ]);
  const bodies = await Promise.all(cast.map((id) => createBody(id, dir, { female, male })));
  const brains = createGuestBrains(
    layout,
    bodies.map((body) => body.speed),
    { areas: walkableAreas(layout, GUEST_RADIUS), obstacles: plinths },
  );
  const boxes = bodies.map(() => ({ x: 0, z: 0, halfX: BODY_HALF, halfZ: BODY_HALF }));

  const crowd = new THREE.Group();
  crowd.visible = false; // until the first update has put everyone in their place
  crowd.add(...bodies.map((body) => body.group));
  scene.add(crowd);

  function update(dt, camera, onTour) {
    crowd.visible = true;
    const { x, y, z } = camera.position;
    brains.update(dt, y < OVERHEAD ? { x, z, space: onTour ? DRONE_SPACE : VISITOR_SPACE } : null);
    brains.guests.forEach((guest, i) => {
      boxes[i].x = guest.x;
      boxes[i].z = guest.z;
      bodies[i].pose(guest, camera, dt);
    });
  }

  /** Resolves when no guest's finer model is still downloading, like a sculpture's settled(). */
  const settled = () => Promise.all(bodies.map((body) => body.settled()));
  return { count: bodies.length, boxes, update, settled };
}

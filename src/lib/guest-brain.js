// Where the gallery's guests go and what they do there: stroll to a sculpture,
// look at it for a while, move on, sometimes to the next room. Pure logic, no
// three.js. Positions are { x, z } in metres; yaw 0 faces +Z, as the avatars do.

import { resolvePosition } from './collision.js';
import { roomAt } from './layout.js';

export const GUEST_RADIUS = 0.28;
export const MIN_GAP = 0.55; // centre to centre: shoulders just clear each other
const PERSONAL_SPACE = 0.95; // where guests start to lean away from each other
const VIEWING_DISTANCE = 1.0; // from the front of the plinth
const BESIDE = 0.55; // two people share a piece, one either side of its middle
const TURN_RATE = 2.6; // rad/s
const ARRIVED = 0.12;
const PASSED = 0.45; // close enough to a doorway waypoint to head for the next one
const DOOR_APPROACH = 0.8;
const CHANGE_ROOM = 0.28; // chance that the next sculpture is in a neighbouring room
const GIVE_UP_AFTER = 4; // seconds without getting any closer

/** How many guests `?guests` or `?guests=8` asks for: 0 without it, Infinity for everyone. */
export function requestedGuests(search) {
  const raw = new URLSearchParams(search).get('guests');
  if (raw === null) return 0;
  const n = Number(raw);
  return raw.trim() === '' || !Number.isFinite(n) ? Infinity : Math.max(0, Math.floor(n));
}

const angleTo = (from, to) => Math.atan2(to.x - from.x, to.z - from.z);
const wrap = (angle) => Math.atan2(Math.sin(angle), Math.cos(angle));
const gapBetween = (a, b) => Math.hypot(a.x - b.x, a.z - b.z) || 0.01;

/** Places to stand and look at each sculpture, on its aisle side. */
export function viewingSpots(layout) {
  // No plinth reaches into this strip down the middle, so guests who keep to it
  // can walk between any two spots in a room in a straight line.
  const aisle = Math.min(...layout.placements.map((p) => Math.abs(p.x) - p.halfX)) - GUEST_RADIUS;
  return layout.placements.flatMap((p, piece) =>
    [-BESIDE, BESIDE].map((dz) => ({
      x: Math.sign(p.x) * Math.min(aisle, Math.abs(p.x) - p.halfX - VIEWING_DISTANCE),
      z: p.z + dz,
      piece,
      room: roomAt(layout, p.z).index,
      lookAt: { x: p.x, z: p.z },
    })),
  );
}

/**
 * @param {object} layout from computeLayout()
 * @param {number[]} speeds walking speed of each guest in m/s; no more guests than viewing spots
 * @param {object} options
 * @param {Array<object>} options.areas walkable rectangles, already shrunk by GUEST_RADIUS
 * @param {Array<object>} options.obstacles plinth boxes
 * @param {() => number} [options.random] numbers in [0, 1)
 * @returns {{ guests: Array<{x:number,z:number,yaw:number,pace:number}>, update: Function }}
 *   `pace` is how fast a guest is moving right now, 0 when standing.
 */
export function createGuestBrains(layout, speeds, { areas, obstacles, random = Math.random }) {
  const spots = viewingSpots(layout);
  const taken = new Set();
  const pick = (list) => list[Math.floor(random() * list.length)];
  const stay = (guest, x, z) => Object.assign(guest, resolvePosition({ x, z }, areas, obstacles, GUEST_RADIUS));

  function nextSpot(guest, here) {
    const free = spots.filter((s) => !taken.has(s) && s.piece !== guest.spot?.piece);
    const step = random() < CHANGE_ROOM ? (random() < 0.5 ? -1 : 1) : 0;
    const nearby = free.filter((s) => s.room === here + step);
    return pick(nearby.length ? nearby : free);
  }

  function lookAround(guest) {
    guest.walking = false;
    guest.pace = 0;
    guest.timer = 8 + random() * 18;
  }

  function moveOn(guest) {
    const here = roomAt(layout, guest.z).index;
    const spot = nextSpot(guest, here);
    if (!spot) return lookAround(guest); // every other place is taken
    taken.delete(guest.spot);
    taken.add(spot);
    const path = [];
    const step = Math.sign(spot.room - here);
    const lane = step * (0.35 + random() * 0.4); // keep right, so opposing guests pass each other
    for (let room = here; room !== spot.room; room += step) {
      const { z } = layout.doors[step > 0 ? room : room - 1];
      path.push({ x: lane, z: z + step * DOOR_APPROACH }, { x: lane, z: z - step * DOOR_APPROACH });
    }
    path.push(spot);
    Object.assign(guest, { spot, path, walking: true, nearest: Infinity, stalled: 0 });
  }

  const guests = speeds.map((speed) => {
    const spot = pick(spots.filter((s) => !taken.has(s)));
    taken.add(spot);
    const guest = { x: spot.x, z: spot.z, yaw: angleTo(spot, spot.lookAt), pace: 0, speed, spot, path: [] };
    lookAround(guest);
    guest.timer = random() * 15; // so they do not all set off together
    return guest;
  });

  /** Turns towards a heading and returns how far off it still was. */
  function turn(guest, yaw, dt) {
    const off = wrap(yaw - guest.yaw);
    guest.yaw = wrap(guest.yaw + Math.sign(off) * Math.min(Math.abs(off), TURN_RATE * dt));
    return Math.abs(off);
  }

  function walk(guest, people, dt) {
    const target = guest.path[0];
    const last = guest.path.length === 1;
    const distance = gapBetween(guest, target);
    if (distance < (last ? ARRIVED : PASSED)) {
      guest.path.shift();
      guest.nearest = Infinity;
      if (last) lookAround(guest);
      return;
    }
    // Someone may be standing in the way, or on the very spot. Look from here, or go elsewhere.
    guest.stalled = distance < guest.nearest - 0.05 ? 0 : guest.stalled + dt;
    if (guest.stalled === 0) guest.nearest = distance;
    if (guest.stalled > GIVE_UP_AFTER) {
      if (last && distance < 1.2) lookAround(guest);
      else moveOn(guest);
      return;
    }

    let dx = (target.x - guest.x) / distance;
    let dz = (target.z - guest.z) / distance;
    let pace = guest.speed * Math.min(1, 0.35 + distance);
    for (const other of people) {
      const space = other.space ?? PERSONAL_SPACE;
      const gap = gapBetween(guest, other);
      if (other === guest || gap > space) continue;
      const awayX = (guest.x - other.x) / gap;
      const awayZ = (guest.z - other.z) / gap;
      const push = (space - gap) / space;
      // Partly sideways, always to the same hand, so two guests head-on do not stall.
      dx += (awayX * 1.4 + awayZ * 0.9) * push;
      dz += (awayZ * 1.4 - awayX * 0.9) * push;
      const ahead = -(awayX * Math.sin(guest.yaw) + awayZ * Math.cos(guest.yaw));
      if (ahead > 0.5) pace *= Math.max(0.35, gap / space);
    }
    const off = turn(guest, Math.atan2(dx, dz), dt);
    pace *= Math.max(0, Math.cos(Math.min(off, Math.PI / 2))); // turn first, then walk
    guest.pace += (pace - guest.pace) * (1 - Math.exp(-6 * dt));
    const step = guest.pace * dt;
    stay(guest, guest.x + Math.sin(guest.yaw) * step, guest.z + Math.cos(guest.yaw) * step);
  }

  /** Keeps bodies apart: walkers give way, people looking at a piece stand firm, and so does the visitor. */
  function separate(visitor) {
    const nudge = (guest, other, distance) => {
      const gap = gapBetween(guest, other);
      stay(guest, guest.x + ((guest.x - other.x) / gap) * distance, guest.z + ((guest.z - other.z) / gap) * distance);
    };
    guests.forEach((a, i) => {
      for (const b of guests.slice(i + 1)) {
        const overlap = MIN_GAP - gapBetween(a, b);
        if (overlap <= 0) continue;
        const share = a.walking === b.walking ? 0.5 : a.walking ? 1 : 0;
        if (share > 0) nudge(a, b, overlap * share);
        if (share < 1) nudge(b, a, overlap * (1 - share));
      }
      if (!visitor || !a.walking) return;
      const overlap = MIN_GAP - gapBetween(a, visitor);
      if (overlap > 0) nudge(a, visitor, overlap);
    });
  }

  /**
   * @param {number} dt seconds
   * @param {{x:number,z:number,space?:number}|null} [visitor] someone who is not a guest but whom
   *   guests make way for; `space` is how wide a berth to give them
   */
  function update(dt, visitor = null) {
    if (!(dt > 0)) return;
    const people = visitor ? [...guests, visitor] : guests;
    for (const guest of guests) {
      if (guest.walking) {
        walk(guest, people, dt);
        continue;
      }
      turn(guest, angleTo(guest, guest.spot.lookAt), dt);
      guest.timer -= dt;
      if (guest.timer <= 0) moveOn(guest);
    }
    separate(visitor);
  }

  return { guests, update };
}

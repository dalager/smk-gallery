import test from 'node:test';
import assert from 'node:assert/strict';
import { createGuestBrains, GUEST_RADIUS, MIN_GAP, requestedGuests, viewingSpots } from '../src/lib/guest-brain.js';
import { computeLayout, roomAt, walkableAreas } from '../src/lib/layout.js';
import { seededRandom } from '../src/lib/noise.js';
import { createTourPath } from '../src/lib/tour.js';

const piece = (objectNumber, room, depth = 0.6) => ({
  objectNumber,
  room,
  size: { width: 1.4, depth, height: 1.8 },
  base: { width: 1.4, depth },
});
const rooms = ['a', 'b', 'c'].map((id) => ({ id, name: id, wallColor: '#333333' }));
const sculptures = rooms.flatMap(({ id }) => [1, 2, 3, 4, 5, 6].map((n) => piece(`${id}${n}`, id, 0.3 + n * 0.28)));
const layout = computeLayout({ rooms, sculptures });
const plinths = layout.placements.map(({ x, z, halfX, halfZ }) => ({ x, z, halfX, halfZ }));
const areas = walkableAreas(layout, GUEST_RADIUS);
const SPEEDS = [0.7, 0.95, 1, 1.2];
const gap = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

function crowd(count, seed = 1) {
  const speeds = Array.from({ length: count }, (_, i) => SPEEDS[i % SPEEDS.length]);
  return createGuestBrains(layout, speeds, { areas, obstacles: plinths, random: seededRandom(seed) });
}

function inBounds({ x, z }) {
  const inArea = areas.some((a) => x >= a.minX - 1e-6 && x <= a.maxX + 1e-6 && z >= a.minZ - 1e-6 && z <= a.maxZ + 1e-6);
  const onPlinth = plinths.some(
    (p) => Math.abs(x - p.x) < p.halfX + GUEST_RADIUS - 0.02 && Math.abs(z - p.z) < p.halfZ + GUEST_RADIUS - 0.02,
  );
  return inArea && !onPlinth;
}

test('guests stay away unless the address invites them', () => {
  assert.equal(requestedGuests(''), 0);
  assert.equal(requestedGuests('?tour'), 0);
  assert.equal(requestedGuests('?guests=0'), 0);
  assert.equal(requestedGuests('?guests=-3'), 0);
  assert.equal(requestedGuests('?guests=8&tour'), 8);
  assert.equal(requestedGuests('?guests'), Infinity);
  assert.equal(requestedGuests('?guests=lots'), Infinity);
});

test('every sculpture has places to stand that are clear of plinths', () => {
  const spots = viewingSpots(layout);
  assert.equal(spots.length, layout.placements.length * 2);
  for (const spot of spots) assert.ok(inBounds(spot), JSON.stringify(spot));
});

test('twenty minutes of wandering: no walls, no plinths, no bumping, and everyone gets around', () => {
  for (const seed of [1, 2, 3]) {
    const { guests, update } = crowd(14, seed);
    const visited = guests.map(() => new Set());
    for (let t = 0; t < 1200; t += 1 / 30) {
      update(1 / 30);
      guests.forEach((guest, i) => {
        assert.ok(inBounds(guest), `guest ${i} at ${guest.x}, ${guest.z}`);
        if (!guest.walking) visited[i].add(guest.spot.piece);
        for (const other of guests.slice(i + 1)) assert.ok(gap(guest, other) > MIN_GAP - 0.1);
      });
    }
    for (const seen of visited) assert.ok(seen.size >= 8, `only ${seen.size} sculptures seen`);
    const roomsSeen = visited.map((seen) => new Set([...seen].map((p) => roomAt(layout, layout.placements[p].z).id)).size);
    assert.ok(roomsSeen.every((n) => n >= 2), `rooms seen: ${roomsSeen}`);
  }
});

test('a standing guest faces the sculpture', () => {
  const { guests, update } = crowd(4);
  for (let t = 0; t < 120; t += 1 / 30) update(1 / 30);
  for (const guest of guests.filter((g) => !g.walking && g.timer < 6)) {
    const { lookAt } = guest.spot;
    const facing = Math.sin(guest.yaw) * (lookAt.x - guest.x) + Math.cos(guest.yaw) * (lookAt.z - guest.z);
    assert.ok(facing > 0.99 * gap(guest, lookAt));
  }
});

test('a visitor blocking a doorway or a viewing spot does not trap anyone', () => {
  const spot = viewingSpots(layout)[4];
  for (const visitor of [{ x: 0, z: layout.doors[0].z }, { x: spot.x, z: spot.z }]) {
    const { guests, update } = crowd(10, 5);
    const walkingFor = guests.map(() => 0);
    for (let t = 0; t < 900; t += 1 / 30) {
      update(1 / 30, visitor);
      guests.forEach((guest, i) => {
        assert.ok(inBounds(guest));
        walkingFor[i] = guest.walking ? walkingFor[i] + 1 / 30 : 0;
        assert.ok(walkingFor[i] < 150, `guest ${i} has been walking for ${walkingFor[i]} s`);
        if (guest.walking) assert.ok(gap(guest, visitor) > MIN_GAP - 0.1);
      });
    }
  }
});

test('more guests than sculptures to go round just stay longer', () => {
  const tiny = computeLayout({ rooms: rooms.slice(0, 1), sculptures: [piece('a1', 'a')] });
  const { guests, update } = createGuestBrains(tiny, [1, 1], {
    areas: walkableAreas(tiny, GUEST_RADIUS),
    obstacles: [],
    random: seededRandom(1),
  });
  for (let t = 0; t < 120; t += 1 / 30) update(1 / 30);
  assert.ok(guests.every((g) => Number.isFinite(g.x) && !g.walking));
});

test('no time passing moves nobody', () => {
  const { guests, update } = crowd(6);
  const before = structuredClone(guests);
  update(0);
  assert.deepEqual(guests, before);
});

test('guests keep clear of a low tour camera', () => {
  for (const route of ['grand', 'quick']) {
    const path = createTourPath(layout, { route });
    for (let seed = 1; seed <= 10; seed++) {
      const { guests, update } = crowd(14, seed);
      for (let t = 0; t < path.duration; t += 1 / 30) {
        const [x, y, z] = path.sample(t).position;
        update(1 / 30, y < 2.4 ? { x, z, space: 1.6 } : null);
        if (y < 1.9) for (const guest of guests) assert.ok(gap(guest, { x, z }) > 0.3, `${route} ${seed} at ${t}`);
      }
    }
  }
});

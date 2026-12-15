#!/usr/bin/env node
// Fetches the gallery guests: Microsoft Rocketbox avatars and their animations,
// already converted to GLB by https://github.com/ch-bas/rocketbox-threejs.
//
//   npm run guests
//
// Who comes is listed in config/guests.json. The release archives are kept in
// .cache/, and only the avatars on the list are unpacked to public/guests/.

import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { downloadWithResume } from './download.mjs';
import { readZip } from './unzip.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG = path.join(ROOT, 'config/guests.json');
const OUT_DIR = path.join(ROOT, 'public/guests');
const CACHE_DIR = path.join(ROOT, '.cache');
const VERSION = 'v0.1.3';
const RELEASE = `https://github.com/ch-bas/rocketbox-threejs/releases/download/${VERSION}/`;
// Checksums from the release's own index.json.
const SHA256 = {
  low: '27b5174f8caa4ece7cb84792c77cc24dd15e1c7715557d3e42f34274102c8948',
  mid: '6b212909b4dc295462f95c3d6dd925f50e13116224373fec84e5a43d35b8ada7',
  animations: '5d55aadd98c6e9eec288f8513334283c7e5680623bb18357aaa2f377cafebf0f',
};
const AVATAR_ID = /^[A-Za-z]+(_[A-Za-z]+)*_\d+$/;

async function fetchArchive(kind) {
  const file = `rocketbox-threejs-${kind}.zip`;
  const cached = path.join(CACHE_DIR, `${VERSION}-${file}`);
  if (!(await stat(cached).catch(() => null))) {
    console.log(`downloading ${file}`);
    await downloadWithResume(RELEASE + file, cached);
  }
  const zip = await readFile(cached);
  if (createHash('sha256').update(zip).digest('hex') !== SHA256[kind]) {
    await rm(cached);
    throw new Error(`${file} does not match its checksum; run "npm run guests" again`);
  }
  return readZip(zip);
}

async function main() {
  const { cast } = JSON.parse(await readFile(CONFIG, 'utf8'));
  if (!Array.isArray(cast) || !cast.length) throw new Error('config/guests.json has no cast');
  const invalid = cast.filter((id) => !AVATAR_ID.test(id));
  if (invalid.length) throw new Error(`Invalid avatar names in config: ${JSON.stringify(invalid)}`);

  await mkdir(CACHE_DIR, { recursive: true });
  const animations = await fetchArchive('animations');
  const low = await fetchArchive('low');
  const mid = await fetchArchive('mid');

  const wanted = [
    [animations, 'rocketbox-anims-female.glb'],
    [animations, 'rocketbox-anims-male.glb'],
    // The avatars' licence asks for its notice to travel with them.
    [animations, 'LICENSE-ROCKETBOX.md'],
    [animations, 'CREDITS.md'],
    ...cast.flatMap((id) => [
      [low, `${id}.low.glb`],
      [mid, `${id}.mid.glb`],
    ]),
  ];
  const missing = wanted.filter(([archive, name]) => !archive.has(name)).map(([, name]) => name);
  if (missing.length) throw new Error(`Not in release ${VERSION}: ${missing.join(', ')}`);

  await rm(OUT_DIR, { recursive: true, force: true }); // drops anyone no longer on the list
  await mkdir(OUT_DIR, { recursive: true });
  let bytes = 0;
  for (const [archive, name] of wanted) {
    const data = archive.get(name)();
    bytes += data.length;
    await writeFile(path.join(OUT_DIR, name), data);
  }
  await writeFile(path.join(OUT_DIR, 'guests.json'), `${JSON.stringify({ cast }, null, 2)}\n`);
  console.log(`${cast.length} guests in ${path.relative(ROOT, OUT_DIR)} (${(bytes / 1e6).toFixed(1)} MB)`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});

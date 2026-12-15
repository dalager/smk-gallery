import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { readZip } from '../scripts/unzip.mjs';

/** A minimal archive; the local header carries an extra field the directory does not, as real ones do. */
function makeZip(files) {
  const locals = [];
  const directory = [];
  let offset = 0;
  for (const { name, text, deflate } of files) {
    const data = deflate ? deflateRawSync(Buffer.from(text)) : Buffer.from(text);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(4, 28);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(deflate ? 8 : 0, 10);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    locals.push(local, Buffer.from(name), Buffer.alloc(4), data);
    directory.push(entry, Buffer.from(name));
    offset += 34 + name.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...directory, end]);
}

test('reads stored and deflated files', () => {
  const long = 'sculpture '.repeat(200);
  const zip = readZip(makeZip([{ name: 'a.txt', text: 'plain' }, { name: 'b/c.txt', text: long, deflate: true }]));
  assert.deepEqual([...zip.keys()], ['a.txt', 'b/c.txt']);
  assert.equal(zip.get('a.txt')().toString(), 'plain');
  assert.equal(zip.get('b/c.txt')().toString(), long);
});

test('rejects something that is not an archive', () => {
  assert.throws(() => readZip(Buffer.from('<!doctype html><title>Not found</title>')), /Not a ZIP/);
});

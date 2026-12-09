// Builds the Guest Book data for /Projects/GuestBook/.
//
//   node tools/guestbook/build.mjs <private-source-dir> [key]
//
// <private-source-dir> holds guests.json and pages/*.jpg. It contains home
// addresses, phone numbers and photos of guests, so it must stay OUT of this
// public repository. This script writes two things into Projects/GuestBook/data:
//
//   public.json   first names, town-level places and dates. Safe to publish.
//   vault.bin     the full entries, AES-256-GCM encrypted.
//   p/NN.bin      one encrypted file per guest book page photo.
//
// Pass the existing key to keep old unlock links working. Without one a new
// key is generated and printed once.
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { webcrypto as crypto } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const src = process.argv[2];
if (!src) { console.error('usage: node tools/guestbook/build.mjs <private-source-dir> [key]'); process.exit(1); }
const out = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'Projects', 'GuestBook', 'data');
const b64u = (u) => Buffer.from(u).toString('base64url');
const raw = process.argv[3] ? Buffer.from(process.argv[3], 'base64url') : crypto.getRandomValues(new Uint8Array(32));
if (raw.length !== 32) { console.error('key must be 32 bytes, base64url'); process.exit(1); }
const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt']);
async function seal(bytes) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes));
  const o = new Uint8Array(12 + ct.length); o.set(iv); o.set(ct, 12); return o;
}

const guests = JSON.parse(readFileSync(join(src, 'guests.json'), 'utf8'));
if (existsSync(join(out, 'p'))) rmSync(join(out, 'p'), { recursive: true });
mkdirSync(join(out, 'p'), { recursive: true });

// Page photos get opaque numbers so file names reveal nothing.
const pageNo = new Map(); let n = 0;
for (const g of guests) for (const p of g.pages) if (!pageNo.has(p)) {
  const id = String(++n).padStart(2, '0'); pageNo.set(p, id);
  writeFileSync(join(out, 'p', id + '.bin'), await seal(readFileSync(join(src, 'pages', p + '.jpg'))));
}
const full = guests.map((g) => ({ ...g, pages: g.pages.map((p) => pageNo.get(p)) }));
writeFileSync(join(out, 'vault.bin'), await seal(new TextEncoder().encode(JSON.stringify(full))));

// Public layer: first names, place to town level, coordinates rounded to ~10 km.
const r1 = (v) => Math.round(v * 10) / 10;
const pub = guests.map((g) => ({
  id: g.id, names: g.pub, date: g.date, sort: g.sort, contact: g.contacts.length > 0, photos: g.pages.length,
  pins: g.pins.map((p) => ({ place: p.pubplace || p.place, country: p.country, lat: r1(p.lat), lon: r1(p.lon), kind: p.kind, ...(p.label ? { label: p.label } : {}) })),
}));
writeFileSync(join(out, 'public.json'), '[\n' + pub.map((x) => JSON.stringify(x)).join(',\n') + '\n]\n');
console.log(`${guests.length} entries, ${n} page photos`);
console.log('KEY ' + b64u(raw));

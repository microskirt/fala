/*
 * Packs extension/firefox/ into extension/fala-write-bridge-firefox.xpi.
 *
 * An XPI is a zip. Unlike the Chrome build there is no header to sign: Firefox
 * verifies a signature against Mozilla's add-on store, not against a key we
 * hold, so a local build cannot carry one. That matters for how it installs,
 * and the README says so plainly rather than implying this is a store build.
 *
 * Timestamps are fixed so the same sources give the same bytes, which is what
 * lets a diff of two builds mean something.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const srcDir = path.join(root, 'firefox');
const outPath = path.join(root, 'fala-write-bridge-firefox.xpi');

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

const DOS_TIME = 0;
const DOS_DATE = 0x0021;

function walk(dir, base = dir, out = []) {
  for (const name of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    const rel = path.relative(base, full).split(path.sep).join('/');
    const st = fs.statSync(full);
    if (st.isDirectory()) {
      if (rel === 'tools') continue;
      walk(full, base, out);
    } else if (st.isFile()) {
      if (rel === '.gitignore' || rel === 'README.md') continue;
      if (rel.endsWith('.zip') || rel.endsWith('.xpi') || rel.endsWith('.crx')) continue;
      out.push({ rel, full });
    }
  }
  return out;
}

function zip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;

  for (const f of files) {
    const raw = fs.readFileSync(f.full);
    const data = zlib.deflateRawSync(raw, { level: 9 });
    const crc = crc32(raw);
    const name = Buffer.from(f.rel, 'utf8');

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);

    offset += local.length + name.length + data.length;
  }

  const centralBuf = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  return Buffer.concat([...locals, centralBuf, end]);
}

const files = walk(srcDir);
const buf = zip(files);
fs.writeFileSync(outPath, buf);

// Firefox refuses to load a manifest with a key it does not understand, so the
// build is checked for the two things this variant exists to get right.
const manifest = JSON.parse(fs.readFileSync(path.join(srcDir, 'manifest.json'), 'utf8'));
const problems = [];
if (manifest.background?.service_worker) problems.push('background.service_worker is not supported by Firefox');
if (!manifest.background?.scripts?.length) problems.push('background.scripts is missing');
if (!manifest.browser_specific_settings?.gecko?.id) problems.push('browser_specific_settings.gecko.id is missing');
if (!manifest.content_scripts?.length) problems.push('content_scripts is missing, so the page cannot reach the bridge');
if (manifest.externally_connectable) problems.push('externally_connectable does nothing for web pages in Firefox');

if (problems.length) {
  console.error('manifest is not a valid Firefox build:');
  for (const p of problems) console.error('  - ' + p);
  fs.rmSync(outPath, { force: true });
  process.exit(1);
}

console.log(`packed ${files.length} files`);
for (const f of files) console.log(`  ${f.rel}`);
console.log(`xpi  ${buf.length} bytes -> ${path.relative(process.cwd(), outPath)}`);
console.log(`id   ${manifest.browser_specific_settings.gecko.id}`);

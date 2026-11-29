/*
 * Packs extension/ into a signed CRX3 at extension/fala-write-bridge.crx.
 *
 * Chrome can pack an extension itself, but only interactively through the
 * browser UI, and the result is not reproducible. Everything here is written
 * out by hand: the zip is built with fixed timestamps so the same sources always
 * give the same bytes, and the CRX3 header is the small protobuf the format
 * defines.
 *
 * The signing key lives beside this file as signing-key.pem. Its public half
 * determines the extension id, so keeping the key means the id stays stable
 * across releases, which is what lets the web app address it.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const keyPath = path.join(root, 'signing-key.pem');
const outPath = path.join(root, 'fala-write-bridge.crx');

/* --------------------------------- zip ---------------------------------- */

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

// Fixed DOS timestamp (1980-01-01 00:00) so archives are byte-identical.
const DOS_TIME = 0;
const DOS_DATE = 0x0021;

function walk(dir, base = dir, out = []) {
  for (const name of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    const rel = path.relative(base, full).split(path.sep).join('/');
    const st = fs.statSync(full);
    if (st.isDirectory()) {
      // Build inputs, and the separate Firefox build, are not part of this addon.
      if (rel === 'tools' || rel === 'firefox') continue;
      walk(full, base, out);
    } else if (st.isFile()) {
      if (rel === 'signing-key.pem' || rel === 'fala-write-bridge.crx') continue;
      // Documentation and ignore rules are for the repository, not the addon.
      if (rel === 'README.md' || rel === '.gitignore') continue;
      // Other builds are siblings, not payload: the Firefox archive would
      // otherwise be bundled into the Chrome addon.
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
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0, 6); // flags
    local.writeUInt16LE(8, 8); // deflate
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
    central.writeUInt16LE(20, 4); // version made by
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt16LE(0, 8); // flags
    central.writeUInt16LE(8, 10); // deflate
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30); // extra
    central.writeUInt16LE(0, 32); // comment
    central.writeUInt16LE(0, 34); // disk
    central.writeUInt16LE(0, 36); // internal attrs
    central.writeUInt32LE(0, 38); // external attrs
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

/* ------------------------------- protobuf -------------------------------- */

// Just the pieces CRX3 needs: varints and length-delimited fields.
function varint(n) {
  const out = [];
  let v = n;
  while (v > 0x7f) {
    out.push((v & 0x7f) | 0x80);
    v = Math.floor(v / 128);
  }
  out.push(v);
  return Buffer.from(out);
}

function tag(field, wire) {
  return varint(field * 8 + wire);
}

function bytesField(field, buf) {
  return Buffer.concat([tag(field, 2), varint(buf.length), buf]);
}

/* --------------------------------- crx3 ---------------------------------- */

const privateKey = crypto.createPrivateKey(fs.readFileSync(keyPath));
const spki = crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'der' });
const crxId = crypto.createHash('sha256').update(spki).digest().subarray(0, 16);

const files = walk(root);
const zipBuf = zip(files);

// SignedData { bytes crx_id = 1 }
const signedHeaderData = bytesField(1, crxId);

/*
 * What gets signed is the magic, then the signed header's length as a little
 * endian u32, then the header itself, then the archive. Signing only the header
 * would let someone swap the payload underneath it.
 */
const magic = Buffer.from('CRX3 SignedData\x00', 'binary');
const lenBuf = Buffer.alloc(4);
lenBuf.writeUInt32LE(signedHeaderData.length);
const payload = Buffer.concat([magic, lenBuf, signedHeaderData, zipBuf]);
const signature = crypto.sign('sha256', payload, privateKey);

// CrxFileHeader { sha256_with_rsa = 2, signed_header_data = 10000 }
const proof = Buffer.concat([bytesField(1, spki), bytesField(2, signature)]);
const header = Buffer.concat([bytesField(2, proof), bytesField(10000, signedHeaderData)]);

const crxHeader = Buffer.alloc(12);
crxHeader.write('Cr24', 0, 'binary');
crxHeader.writeUInt32LE(3, 4);
crxHeader.writeUInt32LE(header.length, 8);

const crx = Buffer.concat([crxHeader, header, zipBuf]);
fs.writeFileSync(outPath, crx);

const id = [...crypto.createHash('sha256').update(spki).digest('hex').slice(0, 32)]
  .map((c) => String.fromCharCode(97 + parseInt(c, 16)))
  .join('');

// The manifest's `key` must be the same public key, or Chrome derives a
// different id from the one the web app addresses.
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const manifestKey = Buffer.from(manifest.key || '', 'base64');
if (!manifestKey.equals(spki)) {
  console.error('manifest.json "key" does not match signing-key.pem');
  process.exit(1);
}

console.log(`packed ${files.length} files`);
for (const f of files) console.log(`  ${f.rel}`);
console.log(`zip  ${zipBuf.length} bytes`);
console.log(`crx  ${crx.length} bytes -> ${path.relative(process.cwd(), outPath)}`);
console.log(`id   ${id}`);

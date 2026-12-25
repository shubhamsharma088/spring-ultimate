import * as fs from 'fs';
import * as path from 'path';
import * as zlib from 'zlib';

const ROOT_DIR = process.cwd();

// Standard IEEE 802.3 CRC32 table
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Parses a standard ZIP archive (non-ZIP64) into an array of entry records.
 */
function readZipEntries(zipBuf) {
  // Locate End of Central Directory (PK\x05\x06)
  let eocdOffset = -1;
  const minOffset = Math.max(0, zipBuf.length - 65557);
  for (let i = zipBuf.length - 22; i >= minOffset; i--) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('Invalid VSIX: End of Central Directory not found.');
  }

  const totalEntries = zipBuf.readUInt16LE(eocdOffset + 10);
  const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);

  const entries = [];
  let cursor = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (zipBuf.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error(`Invalid VSIX: bad Central Directory signature at ${cursor}`);
    }
    const versionMadeBy = zipBuf.readUInt16LE(cursor + 4);
    const generalFlags = zipBuf.readUInt16LE(cursor + 8);
    const method = zipBuf.readUInt16LE(cursor + 10);
    const modTime = zipBuf.readUInt16LE(cursor + 12);
    const modDate = zipBuf.readUInt16LE(cursor + 14);
    const compressedSize = zipBuf.readUInt32LE(cursor + 20);
    const nameLen = zipBuf.readUInt16LE(cursor + 28);
    const extraLen = zipBuf.readUInt16LE(cursor + 30);
    const commentLen = zipBuf.readUInt16LE(cursor + 32);
    const internalAttrs = zipBuf.readUInt16LE(cursor + 36);
    const externalAttrs = zipBuf.readUInt32LE(cursor + 38);
    const localHeaderOffset = zipBuf.readUInt32LE(cursor + 42);

    const nameBuf = zipBuf.subarray(cursor + 46, cursor + 46 + nameLen);
    const name = nameBuf.toString('utf8');
    cursor += 46 + nameLen + extraLen + commentLen;

    if (zipBuf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error(`Invalid VSIX: bad Local File Header for ${name}`);
    }
    const lhNameLen = zipBuf.readUInt16LE(localHeaderOffset + 26);
    const lhExtraLen = zipBuf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
    const rawCompressed = zipBuf.subarray(dataStart, dataStart + compressedSize);

    let data;
    if (method === 0) {
      data = Buffer.from(rawCompressed);
    } else if (method === 8) {
      data = zlib.inflateRawSync(rawCompressed);
    } else {
      throw new Error(`Unsupported ZIP compression method ${method} for ${name}`);
    }

    entries.push({
      name,
      data,
      versionMadeBy,
      generalFlags,
      modTime,
      modDate,
      internalAttrs,
      externalAttrs,
    });
  }

  return entries;
}

/**
 * Minifies text-based VSIX assets in-memory inside the archive only, keeping
 * workspace source files untouched. Automatically handles any future JSON, SVG,
 * or XML files added to the extension.
 */
function optimizeEntryData(name, data) {
  const lower = name.toLowerCase();

  if (lower.endsWith('.json')) {
    try {
      const parsed = JSON.parse(data.toString('utf8'));
      if (lower === 'extension/package.json' && parsed && typeof parsed === 'object') {
        // Strip dev-only metadata inside the VSIX archive (workspace package.json stays untouched)
        delete parsed.devDependencies;
        delete parsed.scripts;
        delete parsed.overrides;
        delete parsed.prettier;
        delete parsed.eslintConfig;
      }
      const minified = Buffer.from(JSON.stringify(parsed), 'utf8');
      return minified.length < data.length ? minified : data;
    } catch {
      return data;
    }
  }

  if (lower.endsWith('.svg')) {
    const text = data.toString('utf8');
    const minifiedText = text
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/>\s+</g, '><')
      .replace(/\s{2,}/g, ' ')
      .trim();
    const minified = Buffer.from(minifiedText, 'utf8');
    return minified.length < data.length ? minified : data;
  }

  if (lower === '[content_types].xml' || lower === 'extension.vsixmanifest') {
    const text = data.toString('utf8');
    // Preserve xml:space="preserve" content while removing inter-tag indentation
    const minifiedText = text.replace(/>\s*\r?\n\s*</g, '><').trim();
    const minified = Buffer.from(minifiedText, 'utf8');
    return minified.length < data.length ? minified : data;
  }

  return data;
}

/**
 * Writes a standard ZIP archive using maximum Deflate compression (level 9),
 * falling back to STORE if compression doesn't reduce size.
 */
function writeZipEntries(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const uncompressed = entry.data;
    const isPrecompressed = /\.(?:br|woff2)$/i.test(entry.name);
    let useDeflate = false;
    let payload = uncompressed;
    if (!isPrecompressed) {
      const deflated = zlib.deflateRawSync(uncompressed, { level: 9, memLevel: 9 });
      if (deflated.length < uncompressed.length) {
        useDeflate = true;
        payload = deflated;
      }
    }
    const method = useDeflate ? 8 : 0;
    const crc = crc32(uncompressed);
    const flags = (entry.generalFlags & ~0x0008) | 0x0800; // UTF-8, no data descriptor

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4); // version needed: 2.0
    lh.writeUInt16LE(flags, 6);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt16LE(entry.modTime, 10);
    lh.writeUInt16LE(entry.modDate, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(payload.length, 18);
    lh.writeUInt32LE(uncompressed.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);

    localParts.push(lh, nameBuf, payload);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(entry.versionMadeBy || 0x0314, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(flags, 8);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt16LE(entry.modTime, 12);
    ch.writeUInt16LE(entry.modDate, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(payload.length, 20);
    ch.writeUInt32LE(uncompressed.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt16LE(0, 30);
    ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34);
    ch.writeUInt16LE(entry.internalAttrs, 36);
    ch.writeUInt32LE(entry.externalAttrs, 38);
    ch.writeUInt32LE(offset, 42);

    centralParts.push(ch, nameBuf);
    offset += lh.length + nameBuf.length + payload.length;
  }

  const cdBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function main() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
  const targetArg = process.argv[2];
  const vsixPath = targetArg
    ? path.resolve(ROOT_DIR, targetArg)
    : path.join(ROOT_DIR, `${pkg.name}-${pkg.version}.vsix`);

  if (!fs.existsSync(vsixPath)) {
    throw new Error(`VSIX not found at ${vsixPath}`);
  }

  const beforeBuf = fs.readFileSync(vsixPath);
  const entries = readZipEntries(beforeBuf);

  let rawBefore = 0;
  let rawAfter = 0;
  for (const entry of entries) {
    rawBefore += entry.data.length;
    entry.data = optimizeEntryData(entry.name, entry.data);
    rawAfter += entry.data.length;
  }

  const afterBuf = writeZipEntries(entries);
  fs.writeFileSync(vsixPath, afterBuf);

  const savedBytes = beforeBuf.length - afterBuf.length;
  const savedPct = ((savedBytes / beforeBuf.length) * 100).toFixed(1);
  console.log(
    `[spring-ultimate] Optimized ${path.basename(vsixPath)}: ` +
      `${(beforeBuf.length / 1024).toFixed(1)} KB -> ${(afterBuf.length / 1024).toFixed(1)} KB ` +
      `(saved ${(savedBytes / 1024).toFixed(1)} KB / ${savedPct}%; unpacked ${(rawBefore / 1024).toFixed(1)} KB -> ${(rawAfter / 1024).toFixed(1)} KB)`
  );
}

main();

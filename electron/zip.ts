// Minimal ZIP (CBZ) writing and reading for downloaded chapters. Pages are stored as they are (images are
// already compressed, so deflating them again only costs time), and a page is read straight from its offset.
import fsp from 'node:fs/promises';

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf: Uint8Array) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export interface ZipFile {
  name: string;
  /** Or a way to get it, asked when its turn comes: a whole series doesn't fit in memory. null leaves it out. */
  data: Buffer | (() => Promise<Buffer | null>);
}
/** Writes a stored (uncompressed) zip holding `files` in order. Returns how many are in it. */
export async function writeZip(file: string, files: ZipFile[]): Promise<number> {
  const fh = await fsp.open(file, 'w');
  try {
    let offset = 0;
    const central: Buffer[] = [];
    let count = 0;
    for (const f of files) {
      const data = typeof f.data === 'function' ? await f.data() : f.data;
      if (!data) continue;
      const name = Buffer.from(f.name, 'utf8');
      // What this kind of file can hold.
      if (++count > 65_535 || offset + data.length + name.length + 30 > 0xffff_0000) throw new Error('This is too big for one book (4 GB at most). Save fewer chapters at a time.');
      const crc = crc32(data);
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4); // version needed
      local.writeUInt16LE(0x0800, 6); // UTF-8 names
      local.writeUInt16LE(0, 8); // stored
      local.writeUInt32LE(0, 10); // time/date
      local.writeUInt32LE(crc, 14);
      local.writeUInt32LE(data.length, 18);
      local.writeUInt32LE(data.length, 22);
      local.writeUInt16LE(name.length, 26);
      local.writeUInt16LE(0, 28);
      await fh.write(local);
      await fh.write(name);
      await fh.write(data);
      const c = Buffer.alloc(46);
      c.writeUInt32LE(0x02014b50, 0);
      c.writeUInt16LE(20, 4);
      c.writeUInt16LE(20, 6);
      c.writeUInt16LE(0x0800, 8);
      c.writeUInt16LE(0, 10);
      c.writeUInt32LE(0, 12);
      c.writeUInt32LE(crc, 16);
      c.writeUInt32LE(data.length, 20);
      c.writeUInt32LE(data.length, 24);
      c.writeUInt16LE(name.length, 28);
      c.writeUInt32LE(offset, 42);
      central.push(c, name);
      offset += 30 + name.length + data.length;
    }
    const cd = Buffer.concat(central);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(count, 8);
    end.writeUInt16LE(count, 10);
    end.writeUInt32LE(cd.length, 12);
    end.writeUInt32LE(offset, 16);
    await fh.write(cd);
    await fh.write(end);
    return count;
  } finally {
    await fh.close();
  }
}

interface Entry {
  offset: number;
  size: number;
  method: number;
}
const dirs = new Map<string, { mtime: number; entries: Map<string, Entry> }>();

async function readDir(file: string) {
  const st = await fsp.stat(file);
  const hit = dirs.get(file);
  if (hit && hit.mtime === st.mtimeMs) return hit.entries;
  const fh = await fsp.open(file, 'r');
  try {
    const tailLen = Math.min(st.size, 22 + 65535);
    const tail = Buffer.alloc(tailLen);
    await fh.read(tail, 0, tailLen, st.size - tailLen);
    let e = -1;
    for (let i = tailLen - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) {
      e = i;
      break;
    }
    if (e < 0) throw new Error('Not a zip file');
    const count = tail.readUInt16LE(e + 10);
    const cdSize = tail.readUInt32LE(e + 12);
    const cdOff = tail.readUInt32LE(e + 16);
    const cd = Buffer.alloc(cdSize);
    await fh.read(cd, 0, cdSize, cdOff);
    const entries = new Map<string, Entry>();
    let p = 0;
    for (let i = 0; i < count && p + 46 <= cd.length; i++) {
      const method = cd.readUInt16LE(p + 10);
      const size = cd.readUInt32LE(p + 20);
      const nameLen = cd.readUInt16LE(p + 28);
      const extraLen = cd.readUInt16LE(p + 30);
      const commentLen = cd.readUInt16LE(p + 32);
      const local = cd.readUInt32LE(p + 42);
      const name = cd.toString('utf8', p + 46, p + 46 + nameLen);
      // The data starts after the local header, whose name/extra lengths can differ from the central copy.
      const lh = Buffer.alloc(30);
      await fh.read(lh, 0, 30, local);
      const offset = local + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28);
      entries.set(name, { offset, size, method });
      p += 46 + nameLen + extraLen + commentLen;
    }
    dirs.set(file, { mtime: st.mtimeMs, entries });
    if (dirs.size > 64) dirs.delete(dirs.keys().next().value!);
    return entries;
  } finally {
    await fh.close();
  }
}

/** One file from a zip, or null when it isn't there. Stored and deflated entries both work. */
export async function readZipEntry(file: string, name: string): Promise<Buffer | null> {
  const entries = await readDir(file);
  const en = entries.get(name);
  if (!en) return null;
  const fh = await fsp.open(file, 'r');
  try {
    const buf = Buffer.alloc(en.size);
    await fh.read(buf, 0, en.size, en.offset);
    if (en.method === 0) return buf;
    if (en.method === 8) return (await import('node:zlib')).inflateRawSync(buf);
    throw new Error('Unsupported zip compression');
  } finally {
    await fh.close();
  }
}

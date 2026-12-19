import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function isInsideShield(nx, ny) {
  if (ny < -0.68 || ny > 0.72) return false;
  if (ny <= 0.05) return Math.abs(nx) <= 0.58 - (ny + 0.68) * 0.04;
  const p = (ny - 0.05) / 0.67;
  return Math.abs(nx) <= 0.55 * (1 - p * p);
}

function encodePng(size) {
  const stride = size * 4 + 1;
  const raw = Buffer.alloc(stride * size);

  for (let y = 0; y < size; y++) {
    raw[y * stride] = 0;
    for (let x = 0; x < size; x++) {
      const i = y * stride + 1 + x * 4;
      const nx = (x / (size - 1)) * 2 - 1;
      const ny = (y / (size - 1)) * 2 - 1;
      const c = 0.72;
      const insideBg = Math.abs(nx) <= 0.96 && Math.abs(ny) <= 0.96 &&
        !(Math.abs(nx) > c && Math.abs(ny) > c && Math.hypot(Math.abs(nx) - c, Math.abs(ny) - c) > 0.24);

      if (!insideBg) {
        raw[i] = raw[i + 1] = raw[i + 2] = raw[i + 3] = 0;
      } else if (isInsideShield(nx, ny)) {
        raw[i] = 16; raw[i + 1] = 185; raw[i + 2] = 129; raw[i + 3] = 255;
      } else {
        raw[i] = 15; raw[i + 1] = 23; raw[i + 2] = 42; raw[i + 3] = 255;
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;

  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([sig, makeChunk("IHDR", ihdr), makeChunk("IDAT", zlib.deflateSync(raw)), makeChunk("IEND", Buffer.alloc(0))]);
}

fs.mkdirSync(path.resolve("icons"), { recursive: true });
for (const size of [16, 48, 128]) {
  const out = path.resolve("icons", `icon${size}.png`);
  fs.writeFileSync(out, encodePng(size));
  console.log(`wrote ${out}`);
}

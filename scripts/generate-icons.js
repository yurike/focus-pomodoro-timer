/*
 * Генератор PNG-иконок расширения без внешних зависимостей.
 * Запуск: node scripts/generate-icons.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const OUT_DIR = path.join(__dirname, '..', 'icons');
const SIZES = [16, 32, 48, 128];
const SUPERSAMPLING = 4;

function mix(a, b, t) {
  return a + (b - a) * t;
}

function hexToRgb(hex) {
  const value = hex.replace('#', '');
  return [
    parseInt(value.slice(0, 2), 16),
    parseInt(value.slice(2, 4), 16),
    parseInt(value.slice(4, 6), 16),
  ];
}

function mixColor(a, b, t) {
  return [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
}

function roundedRectSdf(x, y, cx, cy, halfW, halfH, radius) {
  const qx = Math.abs(x - cx) - (halfW - radius);
  const qy = Math.abs(y - cy) - (halfH - radius);
  return (
    Math.min(Math.max(qx, qy), 0) +
    Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) -
    radius
  );
}

function insideEllipse(x, y, cx, cy, rx, ry, angle) {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const dx = x - cx;
  const dy = y - cy;
  const lx = cos * dx + sin * dy;
  const ly = -sin * dx + cos * dy;
  return (lx * lx) / (rx * rx) + (ly * ly) / (ry * ry) <= 1;
}

function insideCapsule(x, y, ax, ay, bx, by, radius) {
  const abx = bx - ax;
  const aby = by - ay;
  const t = Math.max(0, Math.min(1, ((x - ax) * abx + (y - ay) * aby) / (abx * abx + aby * aby)));
  const px = ax + abx * t;
  const py = ay + aby * t;
  return (x - px) * (x - px) + (y - py) * (y - py) <= radius * radius;
}

const COLORS = {
  bgStart: hexToRgb('#FF8A6B'),
  bgEnd: hexToRgb('#D6313F'),
  leafLight: hexToRgb('#56BE84'),
  leafDark: hexToRgb('#1E8757'),
  clock: hexToRgb('#FFFCF8'),
  clockShade: hexToRgb('#F4E9E1'),
  hand: hexToRgb('#C92F3D'),
};

/**
 * Рисует одну точку иконки в нормализованных координатах [0..1].
 * Возвращает [r, g, b, a] (a — 0 или 1).
 */
function shade(x, y) {
  // Фон: скруглённый квадрат с градиентом.
  const tileSdf = roundedRectSdf(x, y, 0.5, 0.5, 0.465, 0.465, 0.21);
  if (tileSdf > 0) return [0, 0, 0, 0];

  const gradient = Math.max(0, Math.min(1, (x + y) / 2));
  let color = mixColor(COLORS.bgStart, COLORS.bgEnd, gradient);

  // Мягкий блик в левом верхнем углу.
  const highlight = Math.max(0, 1 - Math.hypot(x - 0.25, y - 0.18) / 0.55);
  color = mixColor(color, [255, 220, 200], highlight * 0.22);

  // Листья помидора (видны над циферблатом).
  const leaf =
    insideEllipse(x, y, 0.5, 0.235, 0.06, 0.145, 0) ||
    insideEllipse(x, y, 0.375, 0.3, 0.055, 0.135, -0.78) ||
    insideEllipse(x, y, 0.625, 0.3, 0.055, 0.135, 0.78);
  if (leaf) {
    const leafGradient = Math.max(0, Math.min(1, (y - 0.08) / 0.32));
    color = mixColor(COLORS.leafLight, COLORS.leafDark, leafGradient);
  }

  // Циферблат.
  const clockCx = 0.5;
  const clockCy = 0.575;
  const clockR = 0.255;
  const inClock = Math.hypot(x - clockCx, y - clockCy) <= clockR;
  if (inClock) {
    const shadeT = Math.max(0, Math.min(1, (y - (clockCy - clockR)) / (clockR * 2)));
    color = mixColor(COLORS.clock, COLORS.clockShade, shadeT * 0.55);

    // Стрелки: вертикальная и горизонтальная.
    const handRadius = 0.024;
    const inHands =
      insideCapsule(x, y, clockCx, clockCy, clockCx, clockCy - 0.135, handRadius) ||
      insideCapsule(x, y, clockCx, clockCy, clockCx + 0.105, clockCy + 0.012, handRadius) ||
      Math.hypot(x - clockCx, y - clockCy) <= 0.04;
    if (inHands) color = COLORS.hand;
  }

  return [color[0], color[1], color[2], 1];
}

function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const samples = SUPERSAMPLING * SUPERSAMPLING;

  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < SUPERSAMPLING; sy += 1) {
        for (let sx = 0; sx < SUPERSAMPLING; sx += 1) {
          const x = (px + (sx + 0.5) / SUPERSAMPLING) / size;
          const y = (py + (sy + 0.5) / SUPERSAMPLING) / size;
          const sample = shade(x, y);
          r += sample[0] * sample[3];
          g += sample[1] * sample[3];
          b += sample[2] * sample[3];
          a += sample[3];
        }
      }
      const index = (py * size + px) * 4;
      if (a > 0) {
        rgba[index] = Math.round(r / a);
        rgba[index + 1] = Math.round(g / a);
        rgba[index + 2] = Math.round(b / a);
      }
      rgba[index + 3] = Math.round((a / samples) * 255);
    }
  }

  return rgba;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuffer = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0);
  return Buffer.concat([length, typeBuffer, data, crc]);
}

function encodePng(size, rgba) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y += 1) {
    raw[y * (stride + 1)] = 0; // filter: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  SIZES.forEach(function (size) {
    const png = encodePng(size, renderIcon(size));
    const file = path.join(OUT_DIR, 'icon' + size + '.png');
    fs.writeFileSync(file, png);
    console.log('Готово:', path.relative(path.join(__dirname, '..'), file), png.length + ' байт');
  });
}

main();

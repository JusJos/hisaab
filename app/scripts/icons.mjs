// Draws the app icons (a ₹ in strokes on dark ink) as PNGs, with no image library: signed distance to line
// segments and an arc, 4x4 supersampled, written with zlib. node scripts/icons.mjs
import { writeFileSync } from 'node:fs'
import { deflateSync } from 'node:zlib'

const BG = [0x17, 0x18, 0x1a], FG = [0xff, 0xff, 0xff]
// the glyph in a 100x100 box
const segs = [[28, 24, 72, 24], [28, 40, 72, 40], [28, 56, 44, 56], [40, 56, 68, 82]]
const arc = { cx: 44, cy: 40, r: 16 } // right half: the bowl
const W = 7.5

function segDist(px, py, [x1, y1, x2, y2]) {
  const dx = x2 - x1, dy = y2 - y1
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy)))
  return Math.hypot(px - x1 - t * dx, py - y1 - t * dy)
}
function arcDist(px, py) {
  const { cx, cy, r } = arc
  if (px >= cx) return Math.abs(Math.hypot(px - cx, py - cy) - r)
  return Math.min(Math.hypot(px - cx, py - (cy - r)), Math.hypot(px - cx, py - (cy + r)))
}
function inside(x, y) {
  return Math.min(arcDist(x, y), ...segs.map((s) => segDist(x, y, s))) <= W / 2
}

function png(size, scale) {
  const rows = []
  const off = (100 - 100 * scale) / 2
  for (let y = 0; y < size; y++) {
    const row = [0]
    for (let x = 0; x < size; x++) {
      let hit = 0
      for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 4; sx++) {
        const gx = ((x + (sx + .5) / 4) / size * 100 - off) / scale
        const gy = ((y + (sy + .5) / 4) / size * 100 - off) / scale
        if (inside(gx, gy + 2)) hit++
      }
      const a = hit / 16
      for (let c = 0; c < 3; c++) row.push(Math.round(BG[c] * (1 - a) + FG[c] * a))
    }
    rows.push(Buffer.from(row))
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
  const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
    const td = Buffer.concat([Buffer.from(type), data])
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td))
    return Buffer.concat([len, td, c])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 2
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))])
}

for (const [name, size] of [['icon-192.png', 192], ['icon-512.png', 512], ['apple-touch-icon.png', 180]]) {
  writeFileSync(new URL(`../public/${name}`, import.meta.url), png(size, 0.62))
  console.log('wrote', name)
}

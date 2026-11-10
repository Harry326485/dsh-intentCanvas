/**
 * Deterministic Mock image provider.
 *
 * The plugin must be usable, testable, and demonstrable without any external
 * credential. This provider paints a small PNG that encodes the compiled
 * prompt (a prompt-derived palette, geometric shapes, and a caption strip), so
 * the whole loop — tag compile, tool call, attachment, gallery, prompt
 * provenance — runs end to end offline.
 *
 * The drawing is deliberately simple and is *not* an art generator: its job is
 * to make the pipeline observable during HCI pilot sessions and CI runs. The
 * encoder is a minimal, dependency-free PNG writer (no zlib import), which
 * keeps the plugin installable in a profile without native modules.
 */
import { deflateSync } from 'node:zlib'
import type { ImageMediaType } from '@deepseek-ai/dsh-attachment'

/** Output of a mock generation. */
export interface MockImage {
  data: Uint8Array
  mediaType: ImageMediaType
  seed: number
}

/** Derive a stable 32-bit hash so the same prompt always draws the same mock. */
export function promptHash(prompt: string): number {
  let hash = 2166136261
  for (let index = 0; index < prompt.length; index += 1) {
    hash ^= prompt.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

/** An RGB triple. */
export interface Rgb { r: number; g: number; b: number }

/** Convert HSL (h in degrees, s/l in 0..1) to RGB. */
export function hsl(h: number, s: number, l: number): Rgb {
  const hue = ((h % 360) + 360) % 360
  const c = (1 - Math.abs(2 * l - 1)) * s
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1))
  const m = l - c / 2
  const [r, g, b] = hue < 60 ? [c, x, 0]
    : hue < 120 ? [x, c, 0]
      : hue < 180 ? [0, c, x]
        : hue < 240 ? [0, x, c]
          : hue < 300 ? [x, 0, c]
            : [c, 0, x]
  return {
    r: Math.round((r + m) * 255),
    g: Math.round((g + m) * 255),
    b: Math.round((b + m) * 255),
  }
}

/** Turn a hash into a small palette that varies per prompt but stays readable. */
export function paletteFor(hash: number): { background: Rgb; accent: Rgb; ink: Rgb; card: Rgb } {
  const hue = hash % 360
  return {
    background: hsl(hue, 0.62, 0.88),
    accent: hsl(hue + 48, 0.58, 0.58),
    ink: hsl(hue + 200, 0.32, 0.22),
    card: { r: 255, g: 255, b: 255 },
  }
}

/** A tiny 5x7 bitmap font covering the printable ASCII range we draw. */
const GLYPHS: Record<string, string[]> = {
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01110', '10001', '10000', '10111', '10001', '10001', '01111'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
  J: ['00111', '00010', '00010', '00010', '00010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  ',': ['00000', '00000', '00000', '00000', '01100', '00100', '01000'],
  ':': ['00000', '01100', '01100', '00000', '01100', '01100', '00000'],
  '/': ['00001', '00010', '00010', '00100', '01000', '01000', '10000'],
  '(': ['00010', '00100', '01000', '01000', '01000', '00100', '00010'],
  ')': ['01000', '00100', '00010', '00010', '00010', '00100', '01000'],
  '[': ['01110', '01000', '01000', '01000', '01000', '01000', '01110'],
  ']': ['01110', '00010', '00010', '00010', '00010', '00010', '01110'],
  '!': ['00100', '00100', '00100', '00100', '00100', '00000', '00100'],
  '?': ['01110', '10001', '00001', '00110', '00100', '00000', '00100'],
  '+': ['00000', '00100', '00100', '11111', '00100', '00100', '00000'],
  '=': ['00000', '00000', '11111', '00000', '11111', '00000', '00000'],
  '#': ['01010', '01010', '11111', '01010', '11111', '01010', '01010'],
  '_': ['00000', '00000', '00000', '00000', '00000', '00000', '11111'],
}

/** One RGB raster being painted. */
class Raster {
  readonly pixels: Uint8Array

  constructor(readonly width: number, readonly height: number, fill: Rgb) {
    this.pixels = new Uint8Array(width * height * 3)
    this.fillRect(0, 0, width, height, fill)
  }

  set(x: number, y: number, color: Rgb, alpha = 1): void {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return
    const offset = (y * this.width + x) * 3
    const blend = Math.max(0, Math.min(1, alpha))
    const pixels = this.pixels
    if (pixels[offset] === undefined) return
    pixels[offset] = Math.round(pixels[offset]! * (1 - blend) + color.r * blend)
    pixels[offset + 1] = Math.round(pixels[offset + 1]! * (1 - blend) + color.g * blend)
    pixels[offset + 2] = Math.round(pixels[offset + 2]! * (1 - blend) + color.b * blend)
  }

  fillRect(x: number, y: number, width: number, height: number, color: Rgb, alpha = 1): void {
    for (let row = y; row < y + height; row += 1) {
      for (let column = x; column < x + width; column += 1) this.set(column, row, color, alpha)
    }
  }

  fillCircle(cx: number, cy: number, radius: number, color: Rgb, alpha = 1): void {
    const radiusSquared = radius * radius
    for (let y = Math.floor(cy - radius); y <= Math.ceil(cy + radius); y += 1) {
      for (let x = Math.floor(cx - radius); x <= Math.ceil(cx + radius); x += 1) {
        const dx = x - cx
        const dy = y - cy
        if (dx * dx + dy * dy <= radiusSquared) this.set(x, y, color, alpha)
      }
    }
  }

  /** Draw ASCII text with the bitmap font; returns the drawn width. */
  drawText(text: string, x: number, y: number, scale: number, color: Rgb): number {
    let cursor = x
    for (const character of text.toUpperCase()) {
      // The bitmap font is ASCII-only. Unknown glyphs (CJK, punctuation) are
      // skipped rather than drawn as '?', which would turn a Chinese request
      // into a row of noise on the caption card.
      const glyph = GLYPHS[character]
      if (glyph === undefined) continue
      for (let row = 0; row < glyph.length; row += 1) {
        const line = glyph[row] ?? ''
        for (let column = 0; column < line.length; column += 1) {
          if (line[column] !== '1') continue
          this.fillRect(cursor + column * scale, y + row * scale, scale, scale, color)
        }
      }
      cursor += 6 * scale
    }
    return cursor - x
  }
}

/** Wrap one prompt into lines that fit the caption strip. */
function wrap(text: string, perLine: number, maxLines: number): string[] {
  const words = text.split(/\s+/).filter(Boolean)
  const lines: string[] = []
  let current = ''
  for (const word of words) {
    const candidate = current.length === 0 ? word : `${current} ${word}`
    if (candidate.length > perLine && current.length > 0) {
      lines.push(current)
      current = word
      if (lines.length >= maxLines) break
    } else {
      current = candidate
    }
  }
  if (lines.length < maxLines && current.length > 0) lines.push(current)
  return lines.slice(0, maxLines)
}

/** Serialize a raster as a PNG (8-bit truecolor, no interlacing). */
export function encodePng(raster: Raster): Uint8Array {
  const { width, height, pixels } = raster
  const stride = width * 3
  const raw = new Uint8Array((stride + 1) * height)
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0
    raw.set(pixels.subarray(y * stride, y * stride + stride), y * (stride + 1) + 1)
  }
  const idat = deflateSync(raw, { level: 6 })
  const header = new Uint8Array(13)
  const view = new DataView(header.buffer)
  view.setUint32(0, width)
  view.setUint32(4, height)
  header[8] = 8
  header[9] = 2
  header[10] = 0
  header[11] = 0
  header[12] = 0
  return concat([
    Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', new Uint8Array(idat)),
    chunk('IEND', new Uint8Array(0)),
  ])
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = new TextEncoder().encode(type)
  const body = concat([typeBytes, data])
  const out = new Uint8Array(8 + data.length + 4)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.length)
  out.set(body, 4)
  view.setUint32(4 + body.length, crc32(body))
  return out
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let index = 0; index < 256; index += 1) {
    let value = index
    for (let bit = 0; bit < 8; bit += 1) value = (value & 1) === 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    table[index] = value >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

/**
 * Render one deterministic mock image for a prompt.
 *
 * Same prompt → same picture, which makes visual diffs in an experiment
 * meaningful: a changed image proves the compiled prompt changed.
 */
export function renderMockImage(input: {
  prompt: string
  width?: number
  height?: number
  label?: string
}): MockImage {
  const width = input.width ?? 768
  const height = input.height ?? 768
  const hash = promptHash(input.prompt)
  const palette = paletteFor(hash)
  const raster = new Raster(width, height, palette.background)

  // Background shapes: five prompt-derived circles, drawn back to front.
  for (let index = 0; index < 5; index += 1) {
    const cx = 80 + ((hash >>> (index * 3)) % Math.max(1, width - 160))
    const cy = 90 + ((hash >>> (index * 5)) % Math.max(1, height - 420))
    const radius = 40 + ((hash >>> (index * 7)) % 110)
    const alpha = 0.18 + ((hash >>> (index * 2)) % 30) / 100
    raster.fillCircle(cx, cy, radius, palette.accent, alpha)
  }

  // Caption card.
  const cardHeight = Math.min(260, Math.floor(height * 0.34))
  const cardTop = height - cardHeight - 32
  raster.fillRect(32, cardTop, width - 64, cardHeight, palette.card, 0.86)
  raster.fillRect(32, cardTop, width - 64, 4, palette.accent, 1)

  raster.drawText(input.label ?? 'IntentCanvas mock', 52, cardTop + 22, 2, palette.accent)
  // Caption lines: the ASCII-only font means non-Latin text is dropped from
  // the drawing, so the prompt hash below stays the authoritative stamp.
  const lines = wrap(input.prompt.replace(/[^\x20-\x7E]+/g, ' ').replace(/\s+/g, ' ').trim(), Math.max(18, Math.floor((width - 104) / 12)), 6)
  lines.forEach((line, index) => {
    raster.drawText(line, 52, cardTop + 66 + index * 26, 2, palette.ink)
  })
  // Provenance footer: the prompt hash proves which prompt drew this image.
  raster.drawText(`#${hash.toString(16).toUpperCase()}`, 52, height - 44, 2, palette.ink)

  return { data: encodePng(raster), mediaType: 'image/png', seed: hash }
}

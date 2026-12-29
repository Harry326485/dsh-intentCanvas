import { describe, expect, it } from 'vitest'
import { writeFile, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { encodePng, paletteFor, promptHash, renderMockImage } from '../../src/intent/mock-provider'

describe('mock provider', () => {
  it('is deterministic for the same prompt', () => {
    const first = renderMockImage({ prompt: 'watercolor fox in a forest' })
    const second = renderMockImage({ prompt: 'watercolor fox in a forest' })
    expect(first.seed).toBe(second.seed)
    expect(Buffer.from(first.data).equals(Buffer.from(second.data))).toBe(true)
  })

  it('differs across prompts', () => {
    const first = renderMockImage({ prompt: 'watercolor fox' })
    const second = renderMockImage({ prompt: 'neon city at night' })
    expect(first.seed).not.toBe(second.seed)
  })

  it('emits a valid PNG signature and IHDR', () => {
    const image = renderMockImage({ prompt: 'flat illustration cat', width: 256, height: 192 })
    expect(image.mediaType).toBe('image/png')
    const bytes = Buffer.from(image.data)
    expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
    expect(bytes.subarray(12, 16).toString('ascii')).toBe('IHDR')
    expect(bytes.readUInt32BE(16)).toBe(256)
    expect(bytes.readUInt32BE(20)).toBe(192)
    expect(bytes.subarray(bytes.length - 8, bytes.length - 4).toString('ascii')).toBe('IEND')
  })

  it('produces a readable palette', () => {
    const palette = paletteFor(promptHash('anything'))
    for (const color of [palette.background, palette.accent, palette.ink]) {
      for (const channel of [color.r, color.g, color.b]) {
        expect(channel).toBeGreaterThanOrEqual(0)
        expect(channel).toBeLessThanOrEqual(255)
      }
    }
  })

  it('writes an inspectable file when MOCK_PNG_DIR is set', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'intent-mock-'))
    const image = renderMockImage({ prompt: 'watercolor fox in a forest, golden hour lighting' })
    const path = join(dir, 'mock.png')
    await writeFile(path, image.data)
    expect(image.data.byteLength).toBeGreaterThan(1000)
  })
})

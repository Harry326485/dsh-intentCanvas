#!/usr/bin/env node
/**
 * Verify a Gemini platform API key against Gemini Nano Banana 3 using the
 * official @google/genai SDK, then save the returned image.
 *
 * This is a developer smoke test, separate from the plugin's own REST adapter.
 * It calls the same Vertex generateContent endpoint the plugin uses:
 *
 *   # Express mode (API key only, no project):
 *   POST https://aiplatform.googleapis.com/v1beta1/publishers/google/models/
 *        gemini-nano-banana-3:generateContent
 *
 *   # Standard project-scoped API key:
 *   POST https://aiplatform.googleapis.com/v1beta1/projects/<project>/locations/
 *        global/publishers/google/models/gemini-nano-banana-3:generateContent
 *
 * Usage (PowerShell):
 *   $env:GEMINI_API_KEY = '...'
 *   node scripts/gemini-vertex-smoke.mjs [output.png] [prompt]
 *
 * Set GOOGLE_CLOUD_PROJECT only when using a standard project-scoped key (the
 * project then needs billing and aiplatform.googleapis.com enabled, and the
 * caller needs the Vertex AI User role). Leave it unset to use express mode.
 * The key is read from the environment and never printed.
 */
import { writeFile } from 'node:fs/promises'
import { GoogleGenAI } from '@google/genai'

const apiKey = process.env.GEMINI_API_KEY?.trim() ?? ''
const project = process.env.GOOGLE_CLOUD_PROJECT?.trim() ?? ''
if (apiKey.length === 0) {
  console.error('GEMINI_API_KEY is not set. Set it to your Gemini platform API key.')
  process.exit(1)
}

const location = process.env.GOOGLE_CLOUD_LOCATION?.trim() || 'global'
const model = process.env.GEMINI_IMAGE_MODEL?.trim() || 'gemini-nano-banana-3'
const output = process.argv[2] || 'gemini-nano-banana-3-smoke.png'
const prompt = process.argv[3] || 'A single ripe banana on a clean studio background, product photograph.'
const baseUrl = process.env.GOOGLE_VERTEX_BASE_URL?.trim() || 'https://aiplatform.googleapis.com'

const ai = new GoogleGenAI({
  apiKey,
  enterprise: true,
  // No project/location = Vertex AI express mode (API key only).
  ...(project.length > 0 ? { project, location } : {}),
  httpOptions: { baseUrl, apiVersion: 'v1beta1', timeout: 300_000 },
})

const response = await ai.models.generateContent({
  model,
  contents: prompt,
  config: {
    responseModalities: ['TEXT', 'IMAGE'],
    imageConfig: { aspectRatio: '1:1', imageSize: '1K' },
  },
})

const parts = response.candidates?.[0]?.content?.parts ?? []
const image = parts.find(part => typeof part.inlineData?.data === 'string' && part.inlineData.data.length > 0)
if (image === undefined) {
  console.error(`No image returned by ${model}. Response text: ${response.text ?? '(none)'}`)
  process.exit(1)
}
const bytes = Buffer.from(image.inlineData.data, 'base64')
await writeFile(output, bytes)
console.log(`Saved ${output} (${String(bytes.length)} bytes, ${image.inlineData.mimeType ?? 'unknown media type'})`)

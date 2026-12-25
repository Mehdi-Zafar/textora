import { Buffer } from 'node:buffer'
import { z } from 'zod'

export const embeddingProfile =
  'minilm-fp32@1110a243fdf4706b3f48f1d95db1a4f5529b4d41/windows-v1'
export const embeddingBatchSize = 8
export const embeddingDimension = 384
export const embeddingVector = z
  .array(z.number())
  .length(embeddingDimension)
  .refine((values) => Math.abs(Math.hypot(...values) - 1) < 0.0005)
export const embeddedPassage = z.object({
  vector: embeddingVector,
  endUtf16: z.number().int().min(1).max(4096),
  truncated: z.boolean(),
})
const output = z.object({
  profile: z.literal(embeddingProfile),
  passages: z.array(embeddedPassage).max(embeddingBatchSize),
})
export type Embed = (
  passages: string[],
  signal: AbortSignal,
) => Promise<z.infer<typeof embeddedPassage>[]>
export class EmbeddingUnavailable extends Error {}

export function embeddingClient(origin: string, secret: string): Embed {
  return async (passages, signal) => {
    try {
      const response = await fetch(`${origin}/v1/embeddings`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${secret}`,
        },
        body: JSON.stringify({ passages }),
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
      })
      if (!response.ok || !response.body) {
        await response.body?.cancel()
        throw new EmbeddingUnavailable()
      }
      const chunks = []
      let bytes = 0
      for await (const chunk of response.body) {
        bytes += chunk.byteLength
        if (bytes > 96_000) throw new EmbeddingUnavailable()
        chunks.push(chunk)
      }
      return output.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')))
        .passages
    } catch {
      throw new EmbeddingUnavailable()
    }
  }
}

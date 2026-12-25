import { Buffer } from 'node:buffer'
import { z } from 'zod'
import { validateRange } from './comparison-evidence.js'
import policy from './ai-assessment-policy.json' with { type: 'json' }

const model = 'Tamarillo Tiny INT8'
const revision = 'acfef1ee789731ef2d292f3b1e3bedb1f5f2ec07'
const profile = 'english-passages-v1'
const fullProfile = `tamarillo-tiny-int8@${revision}/${profile}`
const probability = z.number().min(0).max(1)
const count = z.number().int().min(0).max(2_000_000)
const range = z.tuple([count, count])
const reason = z.enum([
  'short-text',
  'unsupported-language',
  'damaged-text',
  'input-limit',
])
const rawAssessment = z.object({
  profile: z.literal(fullProfile),
  status: z.enum(['available', 'unsupported']),
  coverage: z.object({
    totalUtf16: count,
    reviewedUtf16: count,
    scoredUtf16: count,
    truncated: z.boolean(),
  }),
  passages: z
    .array(
      z.object({
        range,
        tokenCount: count.max(512).nullable(),
        state: z.enum(['uncertain', 'unsupported']),
        reason: reason.nullable(),
        score: probability.nullable(),
      }),
    )
    .max(12),
})

const released = z
  .object({
    status: z.literal('released'),
    model: z.literal(model),
    revision: z.literal(revision),
    profile: z.literal(profile),
    lower: probability,
    upper: probability,
    evaluation: z.object({
      status: z.literal('passed'),
      releaseEligible: z.literal(true),
      resultSha256: z.string().regex(/^[a-f\d]{64}$/u),
    }),
  })
  .refine(({ lower, upper }) => lower < upper)

export const aiAssessmentRelease = released.safeParse(policy).data
export const aiAssessmentModel = { model, revision, profile }
export type AiAssessment = (
  text: string,
  excludedRanges: [number, number][],
  signal: AbortSignal,
) => Promise<z.infer<typeof rawAssessment>>

export function parseAssessment(input: unknown, text: string) {
  const result = rawAssessment.parse(input)
  const { coverage, passages } = result
  let end = 0
  let scored = 0
  for (const passage of passages) {
    validateRange(text, passage.range)
    if (passage.range[0] < end || passage.range[1] > coverage.reviewedUtf16)
      throw new Error('Invalid assessment coverage')
    end = passage.range[1]
    if (passage.score === null) {
      if (passage.reason === null || passage.state !== 'unsupported')
        throw new Error('Invalid assessment abstention')
    } else {
      if (
        passage.reason !== null ||
        passage.state !== 'uncertain' ||
        (passage.tokenCount ?? 0) < 128
      )
        throw new Error('Invalid experimental score')
      scored += end - passage.range[0]
    }
  }
  if (
    coverage.totalUtf16 !== text.length ||
    coverage.reviewedUtf16 > text.length ||
    coverage.scoredUtf16 !== scored ||
    (!coverage.truncated && coverage.reviewedUtf16 !== text.length) ||
    (result.status === 'available') !== scored > 0
  )
    throw new Error('Invalid assessment totals')
  return result
}

export function projectAssessment(
  result: z.infer<typeof rawAssessment>,
  lower: number,
  upper: number,
) {
  const passages = result.passages.map(
    ({ range, tokenCount, reason, score }) => ({
      range,
      tokenCount,
      reason,
      state:
        score === null
          ? 'unsupported'
          : score <= lower
            ? 'low'
            : score >= upper
              ? 'elevated'
              : 'uncertain',
    }),
  )
  return {
    status:
      result.status === 'unsupported'
        ? 'unsupported'
        : passages.some(({ state }) => state === 'low' || state === 'elevated')
          ? 'available'
          : 'uncertain',
    reason: result.status === 'unsupported' ? 'no-eligible-passage' : null,
    coverage: result.coverage,
    passages,
  }
}

export function aiAssessmentClient(
  origin: string,
  token: string,
): AiAssessment {
  return async (text, excludedRanges, signal) => {
    const response = await fetch(`${origin}/v1/ai-assessment`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ text, excludedRanges }),
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(16_000)]),
    })
    if (!response.ok || !response.body) {
      await response.body?.cancel()
      throw new Error('Assessment unavailable')
    }
    const chunks = []
    let length = 0
    for await (const chunk of response.body) {
      length += chunk.byteLength
      if (length > 16_384) throw new Error('Assessment too large')
      chunks.push(chunk)
    }
    return parseAssessment(
      JSON.parse(Buffer.concat(chunks).toString('utf8')),
      text,
    )
  }
}

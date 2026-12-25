import { z } from 'zod'
import { validateRange } from './comparison-evidence.js'

export const citationMarkerLimit = 2_000
const point = z.number().int().min(0).max(2_000_000)
const range = z.tuple([point, point])
const referenceNumber = z.number().int().min(1).max(99_999)
const key = z
  .discriminatedUnion('kind', [
    z.object({
      kind: z.literal('numbered'),
      first: referenceNumber,
      last: referenceNumber,
    }),
    z.object({
      kind: z.literal('author-year'),
      authors: z.array(z.string().min(1).max(160)).min(1).max(20),
      year: z.string().regex(/^(?:(?:1[5-9]|20|21)[0-9]{2}[a-z]?|n\.d\.)$/u),
      etAl: z.boolean(),
    }),
  ])
  .refine(
    (target) => target.kind === 'author-year' || target.first <= target.last,
  )

export const citationData = z.object({
  profile: z.enum(['ieee-apa-citations-v1', 'ieee-apa-citations-v2']),
  citations: z
    .array(
      z.object({
        range,
        form: z.enum(['numbered', 'narrative', 'parenthetical']),
        targets: z.array(key).min(1).max(32),
      }),
    )
    .max(citationMarkerLimit),
  references: z
    .array(
      z.object({
        range,
        key: key.nullable(),
      }),
    )
    .max(citationMarkerLimit),
  bibliographySection: range.nullable(),
  truncated: z.boolean(),
})

export function readCitationData(value: unknown, text: string) {
  const result = citationData.safeParse(value).data
  if (!result) return
  const section = result.bibliographySection
  try {
    if (section) validateRange(text, section)
    let previousStart = -1
    for (const citation of result.citations) {
      const [start, end] = citation.range
      validateRange(text, citation.range)
      if (
        start < previousStart ||
        (section && start < section[1] && end > section[0]) ||
        citation.targets.some(
          ({ kind }) =>
            (kind === 'numbered') !== (citation.form === 'numbered'),
        )
      )
        return
      previousStart = start
    }
    let previousEnd = -1
    for (const reference of result.references) {
      const [start, end] = reference.range
      validateRange(text, reference.range)
      if (
        !section ||
        start < section[0] ||
        end > section[1] ||
        start < previousEnd
      )
        return
      if (
        reference.key?.kind === 'numbered' &&
        reference.key.first !== reference.key.last
      )
        return
      previousEnd = end
    }
  } catch {
    return
  }
  return result
}

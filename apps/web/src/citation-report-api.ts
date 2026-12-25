import { z } from 'zod'
import { reportRange } from './report-view-api'

const count = z.number().int().nonnegative()
const index = count.max(1999)
const citationStatus = z.enum([
  'linked',
  'missing',
  'ambiguous',
  'unresolved',
  'partial',
])
const referenceStatus = z.enum([
  'linked',
  'ambiguous',
  'unused',
  'unresolved',
  'unparsed',
])

export const citationLinks = z.object({
  jobId: z.uuid(),
  versionId: z.uuid(),
  documentId: z.uuid(),
  status: z.enum(['available', 'unavailable']),
  bibliographySection: reportRange.nullable(),
  truncated: z.boolean(),
  citationCount: count,
  referenceCount: count,
  citationCounts: z
    .object({
      linked: count,
      missing: count,
      ambiguous: count,
      unresolved: count,
      partial: count,
    })
    .nullable(),
  referenceCounts: z
    .object({
      linked: count,
      ambiguous: count,
      unused: count,
      unresolved: count,
      unparsed: count,
      duplicateEntries: count,
    })
    .nullable(),
  nextCitationOffset: index.nullable(),
  nextReferenceOffset: index.nullable(),
  citations: z
    .array(
      z.object({
        citationIndex: index,
        range: reportRange,
        status: citationStatus,
        targets: z
          .array(
            z.object({
              counts: z.object({
                linked: count,
                missing: count,
                ambiguous: count,
                unresolved: count,
              }),
              candidates: z
                .array(z.object({ referenceIndex: index, range: reportRange }))
                .max(16),
              unmatchedNumbers: z
                .array(z.object({ first: count, last: count }))
                .max(16),
              detailsTruncated: z.boolean(),
            }),
          )
          .max(32),
      }),
    )
    .max(25),
  references: z
    .array(
      z.object({
        referenceIndex: index,
        range: reportRange,
        status: referenceStatus,
        duplicateKey: z.boolean(),
      }),
    )
    .max(25),
})

const fieldState = z.enum(['match', 'mismatch', 'unresolved'])
const crossrefUrl = z.url().refine((value) => {
  const url = new URL(value)
  return (
    url.origin === 'https://api.crossref.org' &&
    !url.username &&
    !url.password &&
    url.pathname.startsWith('/v1/works/') &&
    !url.search &&
    !url.hash
  )
})

export const referenceVerification = z.object({
  jobId: z.uuid(),
  versionId: z.uuid(),
  referenceIndex: index,
  doi: z.string().max(512).nullable(),
  providerEnabled: z.boolean(),
  result: z.object({
    status: z.enum([
      'not-checked',
      'verified',
      'mismatch',
      'unresolved',
      'unavailable',
    ]),
    reason: z.string().nullable(),
    title: z
      .object({
        local: z.string().nullable(),
        provider: z.string().nullable(),
        status: fieldState,
      })
      .nullable(),
    authors: z
      .object({
        local: z.array(z.string()),
        provider: z.array(z.string()),
        status: fieldState,
      })
      .nullable(),
    lookup: z.object({ retryAfterMs: count.nullable() }).nullable(),
    evidence: z
      .object({
        metadataUrl: crossrefUrl,
        observedAt: z.iso.datetime(),
        title: z.string().nullable(),
        authors: z.array(z.string()),
      })
      .nullable(),
  }),
})

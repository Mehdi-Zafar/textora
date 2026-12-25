import { Buffer } from 'node:buffer'
import { z } from 'zod'
import { searchProviders } from './metadata-search.js'

export const connectedSettings = z.strictObject({
  consent: z.literal(true),
  phrase: z
    .string()
    .min(8)
    .max(160)
    .regex(/^\p{L}[\p{L}\p{M}]*(?: \p{L}[\p{L}\p{M}]*){2,11}$/u)
    .refine((phrase) => Buffer.byteLength(phrase) <= 256),
  providers: z
    .array(z.enum(searchProviders))
    .min(1)
    .max(3)
    .refine((providers) => new Set(providers).size === providers.length),
})
export type ConnectedSettings = z.infer<typeof connectedSettings>

export function eligiblePhrase(
  text: string,
  phrase: string,
  quotations: readonly (readonly [number, number])[],
  bibliography: readonly [number, number] | null,
) {
  if (text.match(/[\p{L}\p{M}\p{N}]+/gu)?.join(' ') === phrase) return false
  // Both ends of the search only move forward, so one pass over the quotations is enough.
  const quotes = [...quotations].sort(([left], [right]) => left - right)
  let nextQuote = 0
  let quotedUntil = 0
  const wordOrIdentifier = /[\p{L}\p{M}\p{N}@_+]/u
  for (
    let start = text.indexOf(phrase);
    start >= 0;
    start = text.indexOf(phrase, start + phrase.length)
  ) {
    const end = start + phrase.length
    while (nextQuote < quotes.length && quotes[nextQuote]![0] < end)
      quotedUntil = Math.max(quotedUntil, quotes[nextQuote++]![1])
    const before = text.slice(Math.max(0, start - 2), start)
    const after = text.slice(end, end + 2)
    if (
      wordOrIdentifier.test(Array.from(before).at(-1) ?? '') ||
      wordOrIdentifier.test(Array.from(after)[0] ?? '') ||
      (before.endsWith('.') && wordOrIdentifier.test(before[0] ?? '')) ||
      (after.startsWith('.') && wordOrIdentifier.test(after[1] ?? ''))
    )
      continue
    if (bibliography && start < bibliography[1] && end > bibliography[0])
      continue
    if (quotedUntil <= start) return true
  }
  return false
}

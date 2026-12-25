import { ComparisonUnavailable } from './comparison-client.js'
import type { TextRange } from './similarity-score.js'

function isBoundary(text: string, offset: number) {
  const next = text.charCodeAt(offset)
  return offset === text.length || next < 0xdc00 || next > 0xdfff
}

export function validateRange(text: string, [start, end]: TextRange) {
  if (
    start < 0 ||
    end <= start ||
    end > text.length ||
    !isBoundary(text, start) ||
    !isBoundary(text, end)
  ) {
    throw new ComparisonUnavailable()
  }
}

export function excerpt(text: string, [start, end]: TextRange, limit = 240) {
  validateRange(text, [start, end])
  let excerptEnd = Math.min(end, start + limit)
  if (!isBoundary(text, excerptEnd)) excerptEnd--
  return { text: text.slice(start, excerptEnd), truncated: excerptEnd < end }
}

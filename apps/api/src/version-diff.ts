export const comparisonTextLimit = 12_000
const lineLimit = 200

function sample(text: string) {
  let end = Math.min(text.length, comparisonTextLimit)
  const boundary = text.charCodeAt(end - 1)
  if (end < text.length && boundary >= 0xd800 && boundary <= 0xdbff) end--
  const lines = (text.slice(0, end).match(/[^\n]*\n|[^\n]+$/gu) ?? []).slice(
    0,
    lineLimit,
  )
  return {
    lines,
    truncated:
      lines.reduce((length, line) => length + line.length, 0) < text.length,
  }
}

type Change = { kind: 'unchanged' | 'removed' | 'added'; text: string }

export function compareVersionText(
  before: string | null,
  after: string | null,
) {
  const changes: Change[] = []
  if (before === null || after === null)
    return { status: 'unavailable' as const, truncated: false, changes }
  if (before === after)
    return { status: 'identical' as const, truncated: false, changes }

  const left = sample(before)
  const right = sample(after)
  const width = right.lines.length + 1
  // Suffix LCS lengths for bounded line samples, stored as a flat matrix.
  const matches = new Uint16Array((left.lines.length + 1) * width)
  for (let i = left.lines.length - 1; i >= 0; i--) {
    for (let j = right.lines.length - 1; j >= 0; j--) {
      const offset = i * width + j
      matches[offset] =
        left.lines[i] === right.lines[j]
          ? 1 + matches[offset + width + 1]!
          : Math.max(matches[offset + width]!, matches[offset + 1]!)
    }
  }
  function append(kind: Change['kind'], text: string) {
    const previous = changes.at(-1)
    if (previous?.kind === kind) previous.text += text
    else changes.push({ kind, text })
  }
  let i = 0
  let j = 0
  while (i < left.lines.length && j < right.lines.length) {
    if (left.lines[i] === right.lines[j]) {
      append('unchanged', left.lines[i++]!)
      j++
    } else if (matches[(i + 1) * width + j]! >= matches[i * width + j + 1]!) {
      append('removed', left.lines[i++]!)
    } else {
      append('added', right.lines[j++]!)
    }
  }
  for (const line of left.lines.slice(i)) append('removed', line)
  for (const line of right.lines.slice(j)) append('added', line)
  return {
    status: 'different' as const,
    truncated: left.truncated || right.truncated,
    changes,
  }
}

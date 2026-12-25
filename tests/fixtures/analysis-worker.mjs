import { spawnSync } from 'node:child_process'
import { fileURLToPath, URL } from 'node:url'

const cwd = fileURLToPath(new URL('../../services/analysis/', import.meta.url))

function run(module, mode, input) {
  const result = spawnSync(
    'uv',
    ['run', '--locked', 'python', '-m', `textora_analysis.${module}`, mode],
    {
      cwd,
      input,
      encoding: 'utf8',
      timeout: 20_000,
      maxBuffer: 32 * 1024 * 1024,
    },
  )
  if (result.error) throw result.error
  if (result.status !== 0)
    throw new Error(
      `${module} exited with status ${result.status}. ${result.stderr}`,
    )
  return JSON.parse(result.stdout)
}

function compare(mode, input) {
  return run('comparison_worker', mode, JSON.stringify(input))
}

export const fixtureComparison = {
  async wordRanges(text) {
    const result = compare('word-ranges', { text })
    return result.status ?? result
  },
  async exact(submittedText, sourceText) {
    const result = compare('exact', { submittedText, sourceText })
    return result.status ?? result
  },
  async nearExact(submittedText, sourceText) {
    const result = compare('near-exact', { submittedText, sourceText })
    return result.status ?? result
  },
}

export async function fixtureExtraction(type, bytes) {
  return run('extraction_worker', type, bytes)
}

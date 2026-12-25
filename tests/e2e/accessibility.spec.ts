import { URL } from 'node:url'
import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import {
  accessibilityViolations,
  useWorkflowSession,
  type WorkflowAccount,
} from './workflow.js'

// Each test has its own account, so they can run side by side.
test.describe.configure({ mode: 'parallel' })
// A trace of every key press doubles the run time, and the findings name each problem.
test.use({ trace: 'off' })

const shared =
  'The survey team records winter tides beside the northern pier each morning'
const revised =
  'The survey team records spring tides beside the northern pier each morning'
const citations = 30
const sentences = Array.from(
  { length: citations },
  (_, index) =>
    `Observation ${index + 1} describes the shoreline [${index + 1}].`,
).join(' ')
const bibliography = Array.from(
  { length: citations },
  (_, index) =>
    `[${index + 1}] M. Reed, “Pier observations,” Field Notes, ${1990 + index}.`,
).join('\n')
const submission = `${revised}. ${sentences}\n\nReferences\n${bibliography}`

async function seedWorkspace(
  context: BrowserContext,
  origin: string,
  account: WorkflowAccount,
) {
  await useWorkflowSession(context, origin, account)
  const post = async (path: string, data: object, status: number) => {
    const send = () =>
      context.request.post(`${origin}/api/v1${path}`, {
        headers: { Origin: origin },
        data,
        timeout: 30_000,
      })
    let response = await send()
    // The analyzer reads one document at a time, and the other tests upload too.
    await expect(async () => {
      if (response.status() === 503) response = await send()
      expect(response.status()).not.toBe(503)
    }).toPass({ timeout: 30_000 })
    expect(response.status()).toBe(status)
    return response
  }
  const add = async (title: string, text: string) => {
    const response = await post('/documents', { title, text }, 201)
    return (
      (await response.json()) as {
        document: { id: string; version: { id: string } }
      }
    ).document
  }
  const reference = await add('Pier survey reference', `${shared}.`)
  const document = await add('Pier survey submission', submission)
  await add('Harbor survey notes', `${shared} in the harbor.`)
  await post(
    '/documents/organization',
    { kind: 'folder', name: 'Coursework' },
    201,
  )
  await post('/documents/organization', { kind: 'tag', name: 'Reviewed' }, 201)
  const queued = await post(
    '/analysis-jobs',
    {
      documentId: document.id,
      versionId: document.version.id,
      sourceIds: [],
      referenceVersionIds: [reference.version.id],
    },
    202,
  )
  const { jobId } = (await queued.json()) as { jobId: string }
  await expect
    .poll(
      async () => {
        const job = await context.request.get(
          `${origin}/api/v1/analysis-jobs/${jobId}`,
        )
        return ((await job.json()) as { state: string }).state
      },
      { timeout: 60_000 },
    )
    .toBe('complete')
  return { documentId: document.id, jobId }
}

type Workspace = Awaited<ReturnType<typeof seedWorkspace>>

const summary = (page: Page, name: string) =>
  page.locator('summary').filter({ hasText: name })

type Stop = { path: string; name: string; ready: (page: Page) => Promise<void> }

function heading(name: string) {
  return (page: Page) =>
    expect(page.getByRole('heading', { name, level: 1 })).toBeVisible()
}

const publicPages: Stop[] = [
  { path: '/', name: 'home', ready: heading('Beyond the words.') },
  {
    path: '/status',
    name: 'service status',
    ready: async (page) => {
      await expect(page.getByRole('status')).toHaveText('Ready')
    },
  },
  {
    path: '/sign-in',
    name: 'sign-in errors',
    ready: async (page) => {
      await page.getByRole('button', { name: 'Sign in' }).click()
      await expect(page.getByRole('alert')).toHaveCount(2)
    },
  },
  {
    path: '/register',
    name: 'registration',
    ready: heading('Create an account'),
  },
  {
    path: '/reset-password',
    name: 'password reset',
    ready: heading('Reset password'),
  },
  {
    path: '/shared-report',
    name: 'unavailable shared report',
    ready: heading('Shared similarity report'),
  },
  { path: '/missing', name: 'missing page', ready: heading('Page not found') },
]

const privatePages = ({ documentId, jobId }: Workspace): Stop[] => [
  {
    path: '/dashboard',
    name: 'dashboard',
    ready: async (page) => {
      await expect(
        page.getByRole('link', { name: /Pier survey submission Report saved/ }),
      ).toBeVisible()
    },
  },
  {
    path: '/documents',
    name: 'library',
    ready: async (page) => {
      await expect(page.getByRole('list', { name: 'Documents' })).toBeVisible()
      await summary(page, 'Folders, tags, and sorting').click()
      await page.getByRole('button', { name: 'Remove Reviewed' }).click()
      await expect(
        page.getByRole('button', { name: 'Keep label' }),
      ).toBeVisible()
    },
  },
  {
    path: '/documents/new',
    name: 'file upload',
    ready: async (page) => {
      await summary(page, 'Upload multiple files').click()
      await page
        .getByRole('button', { name: 'Add document', exact: true })
        .click()
      await expect(page.getByRole('alert')).toHaveText(
        'Choose a file to upload.',
      )
    },
  },
  {
    path: '/documents/new',
    name: 'pasted text',
    ready: async (page) => {
      await page.getByRole('radio', { name: 'Paste text' }).check()
      await page
        .getByRole('button', { name: 'Add document', exact: true })
        .click()
      await expect(page.getByRole('alert')).toBeVisible()
    },
  },
  {
    path: `/documents/${documentId}`,
    name: 'document details',
    ready: async (page) => {
      await expect(page.getByLabel('Extracted document text')).toBeVisible()
      await summary(page, 'Organize document').click()
      await expect(page.getByLabel('Document folder')).toBeVisible()
      await summary(page, 'Versions').click()
      await expect(
        page.getByRole('list', { name: 'Document versions' }),
      ).toBeVisible()
      await page.getByRole('button', { name: 'Rename', exact: true }).click()
      await expect(page.getByLabel('Document title')).toBeFocused()
    },
  },
  {
    path: '/analysis',
    name: 'analysis history',
    ready: async (page) => {
      await expect(
        page.getByRole('list', { name: 'Analysis history' }),
      ).toBeVisible()
    },
  },
  {
    path: `/analysis/new?documentId=${documentId}`,
    name: 'analysis form',
    ready: async (page) => {
      await page.getByRole('button', { name: 'Change document' }).click()
      await page
        .getByRole('checkbox', { name: /Pier survey reference/ })
        .check()
      await page.getByLabel('Minimum match length (words)').fill('2')
      await page.getByRole('button', { name: 'Queue analysis' }).click()
      await expect(page.getByRole('alert')).toHaveText(
        'Enter a minimum match length from 5 to 50,000 words.',
      )
    },
  },
  {
    path: '/analysis/batch',
    name: 'batch form',
    ready: async (page) => {
      await page
        .getByRole('checkbox', { name: /Pier survey submission/ })
        .check()
    },
  },
  {
    path: '/analysis/batches',
    name: 'recent batches',
    ready: heading('Recent batches'),
  },
  {
    path: `/analysis/${jobId}`,
    name: 'analysis progress',
    ready: async (page) => {
      await expect(
        page.getByRole('link', { name: 'Open report' }),
      ).toBeVisible()
    },
  },
  {
    path: `/analysis/${jobId}/reanalyze`,
    name: 'saved settings',
    ready: async (page) => {
      await expect(
        page.getByRole('list', { name: 'Selected references' }),
      ).toBeVisible()
    },
  },
  {
    path: `/analysis/${jobId}/report`,
    name: 'report',
    ready: async (page) => {
      await page.getByRole('button', { name: 'Next match' }).click()
      await expect(
        page.getByRole('table', { name: 'Saved word alignment' }),
      ).toBeVisible()
      await summary(page, 'Share report summary').click()
      await expect(page.getByText('No active links.')).toBeVisible()
      await summary(page, 'Citation review').click()
      await expect(
        page.getByRole('button', { name: 'Locate citation 1', exact: true }),
      ).toBeVisible()
      await summary(page, 'Writing feedback').click()
      await expect(page.getByText('Flesch Reading Ease')).toBeVisible()
      await summary(page, 'AI writing assessment').click()
    },
  },
  {
    path: '/account',
    name: 'account',
    ready: async (page) => {
      await expect(
        page.getByRole('heading', { name: 'Usage and limits' }),
      ).toBeVisible()
      for (const name of [
        'Generate recovery code',
        'Change password',
        'Delete account',
      ])
        await summary(page, name).click()
    },
  },
]

// WCAG 1.4.11: a text field needs a boundary that stands out from its surroundings.
function weakFieldBorders() {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1
  const paint = canvas.getContext('2d', { willReadFrequently: true })!
  const luminance = (color: string) => {
    paint.clearRect(0, 0, 1, 1)
    paint.fillStyle = color
    paint.fillRect(0, 0, 1, 1)
    const [red, green, blue] = [...paint.getImageData(0, 0, 1, 1).data].map(
      (value) => {
        const channel = value / 255
        return channel <= 0.04045
          ? channel / 12.92
          : ((channel + 0.055) / 1.055) ** 2.4
      },
    )
    return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!
  }
  const background = (element: Element | null): string => {
    if (!element) return 'white'
    const color = getComputedStyle(element).backgroundColor
    return color === 'rgba(0, 0, 0, 0)'
      ? background(element.parentElement)
      : color
  }
  return [
    ...document.querySelectorAll<HTMLElement>(
      'textarea, select, input:not([type="checkbox"], [type="radio"], [type="file"])',
    ),
  ]
    .filter((field) => field.checkVisibility() && !field.matches(':disabled'))
    .flatMap((field) => {
      const framed = field.closest<HTMLElement>('.theme-control') ?? field
      const style = getComputedStyle(framed)
      const [border, outside] = [
        style.borderTopColor,
        background(framed.parentElement),
      ].map(luminance) as [number, number]
      const ratio =
        (Math.max(border, outside) + 0.05) / (Math.min(border, outside) + 0.05)
      return parseFloat(style.borderTopWidth) > 0 && ratio >= 3
        ? []
        : [`${field.id || field.outerHTML.slice(0, 60)} ${ratio.toFixed(2)}`]
    })
}

function clippedContent() {
  const width = document.documentElement.clientWidth
  if (document.documentElement.scrollWidth <= width) return []
  return [...document.querySelectorAll('main *, header *')]
    .filter((element) => element.getBoundingClientRect().right > width + 1)
    .slice(0, 3)
    .map((element) => element.outerHTML.slice(0, 100))
}

// WCAG 2.4.7 and 2.4.11: every stop shows its focus and stays clear of the sticky header.
async function focusProblems(page: Page, key: 'Tab' | 'Shift+Tab') {
  const problems: string[] = []
  await page.evaluate(() => {
    ;(document.activeElement as HTMLElement | null)?.blur()
    window.getSelection()?.removeAllRanges()
    ;(window as unknown as { visited: WeakSet<Element> }).visited =
      new WeakSet()
  })
  for (let step = 0; step < 250; step++) {
    await page.keyboard.press(key)
    const result = await page.evaluate(() => {
      const element = document.activeElement as HTMLElement
      const { visited } = window as unknown as { visited: WeakSet<Element> }
      if (element === document.body) return { problem: '', done: false }
      if (visited.has(element)) return { problem: '', done: true }
      visited.add(element)
      const name = (
        element.getAttribute('aria-label') ||
        element.textContent ||
        element.id ||
        element.outerHTML
      )
        .trim()
        .slice(0, 60)
      // The hidden file input shows focus on its label.
      const target =
        element.id === 'document-file'
          ? (element as HTMLInputElement).labels![0]!
          : element
      const outline = getComputedStyle(target)
      if (outline.outlineStyle === 'none' || outline.outlineWidth === '0px')
        return { problem: `${name}: no focus outline`, done: false }
      const box = target.getBoundingClientRect()
      const x = Math.min(
        Math.max(box.left + Math.min(box.width / 2, 40), 1),
        innerWidth - 1,
      )
      const covered = [0.1, 0.5, 0.9].filter((part) => {
        const hit = document.elementFromPoint(x, box.top + box.height * part)
        return (
          !hit ||
          !(
            target.contains(hit) ||
            hit.contains(target) ||
            [...((target as HTMLInputElement).labels ?? [])].some((label) =>
              label.contains(hit),
            )
          )
        )
      }).length
      // A tall text region counts as covered only when none of it shows.
      return {
        problem:
          covered > (box.height > 120 ? 2 : 0)
            ? `${name}: covered at ${Math.round(box.top)}`
            : '',
        done: false,
      }
    })
    if (result.done) return problems
    if (result.problem) problems.push(`${key} ${result.problem}`)
  }
  return [...problems, `${key} did not return to the first control`]
}

// WCAG 1.4.12: readers can widen spacing. A constructed sheet passes the content policy.
function widenText() {
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(
    '* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important } p { margin-block-end: 2em !important }',
  )
  document.adoptedStyleSheets = [sheet]
}

for (const width of [1440, 320] as const) {
  test(`every page meets the accessibility target in both themes at ${width} px`, async ({
    page,
    browser,
    baseURL,
  }) => {
    test.setTimeout(240_000)
    page.setDefaultTimeout(15_000)
    const anonymous = await browser.newContext({ baseURL })
    const visitor = await anonymous.newPage()
    visitor.setDefaultTimeout(15_000)
    const findings: string[] = []

    async function audit(target: Page, stop: Stop) {
      const report = (check: string, problems: unknown[]) =>
        findings.push(
          ...problems.map(
            (problem) =>
              `${stop.name}, ${check}: ${typeof problem === 'string' ? problem : JSON.stringify(problem)}`,
          ),
        )
      await target.emulateMedia({ colorScheme: 'light' })
      await target.goto(stop.path)
      await stop.ready(target)
      for (const colorScheme of ['light', 'dark'] as const) {
        await target.emulateMedia({ colorScheme })
        await expect(target.locator('html')).toHaveCSS(
          'color-scheme',
          colorScheme,
        )
        report(`${colorScheme} axe`, await accessibilityViolations(target))
        report(
          `${colorScheme} field border`,
          await target.evaluate(weakFieldBorders),
        )
      }
      report('reflow', await target.evaluate(clippedContent))
      report('focus', await focusProblems(target, 'Tab'))
      report('focus', await focusProblems(target, 'Shift+Tab'))
      await target.evaluate(widenText)
      report('text spacing', await target.evaluate(clippedContent))
    }

    try {
      const workspace = await seedWorkspace(
        page.context(),
        new URL(baseURL!).origin,
        `accessibility-${width}`,
      )
      for (const [target, stops] of [
        [visitor, publicPages],
        [page, privatePages(workspace)],
      ] as const) {
        await target.setViewportSize({ width, height: 640 })
        for (const stop of stops)
          await test.step(stop.name, () => audit(target, stop))
      }
    } finally {
      await anonymous.close()
    }
    expect(findings).toEqual([])
  })
}

test('keyboard focus stays in place from the library to the report', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(150_000)
  page.setDefaultTimeout(15_000)
  const { documentId, jobId } = await seedWorkspace(
    page.context(),
    new URL(baseURL!).origin,
    'accessibility-keyboard',
  )
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true })

  await test.step('library labels', async () => {
    await page.goto('/documents')
    await summary(page, 'Folders, tags, and sorting').press('Enter')
    await button('Remove Reviewed').press('Enter')
    await expect(button('Keep label')).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(button('Remove Reviewed')).toBeFocused()
    await button('Rename Reviewed').press('Enter')
    await expect(page.getByLabel('Rename tag')).toBeFocused()
    await page.keyboard.type(' twice')
    await page.keyboard.press('Enter')
    await expect(page.getByText('Label saved.')).toBeVisible()
    await expect(page.getByLabel('Label name')).toBeFocused()
    await button('Remove Reviewed twice').press('Enter')
    await button('Remove label').press('Enter')
    await expect(page.getByText('Label removed.')).toBeVisible()
    await expect(page.getByLabel('Label name')).toBeFocused()
  })

  await test.step('document title', async () => {
    await page.goto(`/documents/${documentId}`)
    await button('Rename').press('Enter')
    const title = page.getByLabel('Document title')
    // The browser reports an empty field itself.
    await title.fill('  ')
    await title.press('Enter')
    await expect(title).toBeFocused()
    await expect(title).toHaveAccessibleDescription('Enter a title.')
    await button('Cancel rename').press('Enter')
    await expect(button('Rename')).toBeFocused()
  })

  await test.step('analysis selection', async () => {
    await page.goto('/analysis/new')
    const documents = page.getByRole('list', { name: 'Documents to analyze' })
    const choices = documents.getByRole('radio')
    await choices.first().press('Space')
    await expect(choices.first()).toBeChecked()
    // Arrow keys select each radio they pass, so the list has to stay open.
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowDown')
    await expect(choices.nth(2)).toBeChecked()
    await expect(choices.nth(2)).toBeFocused()
    await documents.getByLabel(/Pier survey submission/).press('Space')
    await page
      .getByRole('checkbox', { name: /Pier survey reference/ })
      .press('Space')
    await button('Remove Pier survey reference').press('Enter')
    await expect(
      page.getByRole('heading', { name: 'References', exact: true }),
    ).toBeFocused()
  })

  await test.step('report review', async () => {
    await page.goto(`/analysis/${jobId}/report`)
    await button('Next match').press('Enter')
    await expect(
      page.getByText('Underline styles show how the passages differ.'),
    ).toBeVisible()
    await page.getByRole('checkbox', { name: 'Near-exact matches' }).uncheck()
    await button('Apply filters').press('Enter')
    await expect(
      page.getByText(/Viewing applied filters\. Verified similarity/u),
    ).toBeVisible()
    await expect(button('Apply filters')).toBeFocused()

    await summary(page, 'Citation review').press('Enter')
    await expect(page.getByText('Citations 1–25 of 30')).toBeVisible()
    await button('Next citations').press('Enter')
    await expect(page.getByText('Citations 26–30 of 30')).toBeVisible()
    // The last page disables the pressed button.
    await expect(button('Previous citations')).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page.getByText('Citations 1–25 of 30')).toBeVisible()
    await expect(button('Next citations')).toBeFocused()

    await summary(page, 'Share report summary').press('Enter')
    await button('Create private link').press('Enter')
    await expect(page.getByLabel('Private link')).toBeVisible()
    await expect(button('Create private link')).toBeFocused()
    await page
      .getByRole('button', { name: /^Revoke link created/u })
      .press('Enter')
    await expect(page.getByText('No active links.')).toBeVisible()
    await expect(
      page.getByRole('heading', { name: 'Active links' }),
    ).toBeFocused()
  })
})

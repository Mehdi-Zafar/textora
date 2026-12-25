import process from 'node:process'
import AxeBuilder from '@axe-core/playwright'
import { expect, type BrowserContext, type Page } from '@playwright/test'

export type WorkflowAccount =
  | 'desktop'
  | 'mobile'
  | 'visitor'
  | 'mixed-owner'
  | 'mixed-visitor'
  | 'administrator'
  | 'accessibility-1440'
  | 'accessibility-320'
  | 'accessibility-keyboard'

export async function useWorkflowSession(
  context: BrowserContext,
  origin: string,
  account: WorkflowAccount,
) {
  const sessions = JSON.parse(
    process.env.TEXTORA_E2E_WORKFLOW_SESSIONS ?? '{}',
  ) as Partial<Record<WorkflowAccount, string>>
  const value = sessions[account]
  if (!value) throw new Error('The workflow requires a seeded test session.')
  await context.addCookies([
    {
      name: 'textora_session',
      value,
      url: origin,
      httpOnly: true,
      sameSite: 'Lax',
    },
  ])
}

export async function accessibilityViolations(page: Page) {
  // Colors measured partway through a transition are not the ones people read.
  await expect
    .poll(() =>
      page.evaluate(() =>
        document
          .getAnimations()
          .filter(({ playState }) => playState === 'running')
          .map(({ effect, currentTime }) => {
            const { target } = effect as KeyframeEffect
            return `${target?.outerHTML.slice(0, 160)} at ${String(currentTime)}`
          }),
      ),
    )
    .toEqual([])
  const { violations } = await new AxeBuilder({ page })
    // Axe leaves this WCAG 2.1 A rule off by default.
    .options({ rules: { 'label-content-name-mismatch': { enabled: true } } })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze()
  return violations.map(({ id, nodes }) => ({
    id,
    nodes: nodes.map(({ target, failureSummary }) => ({
      target,
      failureSummary,
    })),
  }))
}

export async function checkAccessibility(page: Page, stage: string) {
  expect(await accessibilityViolations(page), stage).toEqual([])
}

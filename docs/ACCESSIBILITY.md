# Accessibility

Textora targets [WCAG 2.2](https://www.w3.org/TR/WCAG22/) level AA for its critical workflows. Those are account access and recovery, the document library and uploads, analysis setup and progress, report review and sharing, and account settings.

## Targets

| Area | Target | Check |
| --- | --- | --- |
| Rules | No violations of the WCAG 2.0, 2.1, and 2.2 A and AA rules in axe, including visible labels matching accessible names | Automated |
| Themes | Text contrast of 4.5:1 and text field boundaries of 3:1 in light and dark mode | Automated |
| Reflow | No horizontal page scrolling at 320 CSS pixels, including with the WCAG text spacing values | Automated |
| Keyboard | Every stop is reachable in both directions, shows a focus outline, and stays clear of the sticky header | Automated |
| Focus | Actions that disable, replace, or remove the pressed control leave focus on a related control or heading | Automated on the main workflow |
| Status | Loading, paging, filter, and error messages are exposed as status or alert regions | Review |
| Color | Highlights, edits, and states have a second cue besides color | Review |
| High contrast | Current page, selections, highlights, and buttons remain distinguishable with forced colors | Review |

Run the audit with `npm run test:e2e -- accessibility.spec.ts`. [Test details](TESTING.md#accessibility-audit)

## J04 accessibility review

The first audit run covered the interface before any fixes. It found these defects, which are now resolved.

| Finding | Criterion | Resolution |
| --- | --- | --- |
| The sticky header covered all or part of focused controls when moving backward. The audit recorded 112 affected stops across the pages at both widths. | 2.4.11 | The page reserves space for the header when it scrolls to focused or linked content. |
| Boundaries of the theme selector and library organization fields had contrast between 1.2:1 and 1.8:1. | 1.4.11 | They use the same border color as the other fields. |
| The header scrolled sideways at 320 pixels with wider text spacing. | 1.4.12 | The theme selector can shrink. |

Reading the source and walking through the workflow by keyboard found these defects.

| Finding | Criterion | Resolution |
| --- | --- | --- |
| Arrow keys on the document choices selected the next document and closed the list. | 2.1.1, 3.2.2 | The list stays open until **Hide documents** is chosen. |
| Focus fell back to the page after buttons were disabled or removed, and when a citation page loaded. | 2.4.3 | Buttons regain focus after they finish. Paging moves it to the available control. Removals and confirmations move it to a related control or heading. |
| Replaced, added, and omitted words in a comparison differed only by background color. | 1.4.1 | Each has its own underline style, and a legend names the ones in use. |
| Page changes, filter results, and report downloads were silent for screen readers. | 4.1.3 | They are announced as status messages. The filter message includes the resulting similarity. |
| Some links in the sign-in, recovery, and notification views looked like plain text. | 1.4.1 | They use the underlined link style. |
| Errors for the match length, pasted text, and document title were not tied to their fields. | 3.3.1 | The fields are marked invalid and described by the message. |
| Every **Revoke link** button had the same name, and one checkbox name omitted its visible label. | 2.4.6, 2.5.3 | The names include the creation time and the visible label. |
| Some highlight labels were unreadable and main buttons lost their outline with forced colors. | Beyond the AA target | Highlights use the system mark colors, and buttons keep a border. |

## Remaining limits

- The review used Chromium and its accessibility tree. No screen reader, voice control, Firefox, Safari, or physical touch device was tested, and no people with disabilities took part. Automated rules find only part of all accessibility problems.
- The keyboard walkthroughs were driven through the browser with real key events, and the captured screens were reviewed by eye.
- The administration page has the axe and reflow checks at 320 pixels in one theme. It is an operator page outside the critical workflows.
- Exported PDF reports are untagged and were not reviewed. The HTML export is the alternative for screen readers, and its accessibility was not audited either.
- Match highlights have no spoken marker inside the submitted text. **Next match** and **Previous match** announce the type and source of each match.

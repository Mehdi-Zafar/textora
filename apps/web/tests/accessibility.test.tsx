import { useState } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { Button, PageControls } from '@textora/ui'
import { expect, it } from 'vitest'

// Browsers move focus to the page when the focused button becomes disabled. jsdom does not.
function dropFocus() {
  ;(document.activeElement as HTMLElement).blur()
  expect(document.activeElement).toBe(document.body)
}

it('returns focus to a button that was disabled while it worked', () => {
  const { rerender } = render(<Button>Save</Button>)
  const save = screen.getByRole('button')
  save.focus()
  rerender(<Button disabled>Save</Button>)
  dropFocus()
  rerender(<Button>Save</Button>)
  expect(document.activeElement).toBe(save)
})

it('leaves focus alone when the reader has moved on', () => {
  const view = (disabled: boolean) => (
    <>
      <Button disabled={disabled}>Save</Button>
      <input aria-label="Name" />
    </>
  )
  const { rerender } = render(view(false))
  screen.getByRole('button').focus()
  rerender(view(true))
  screen.getByRole('textbox').focus()
  rerender(view(false))
  expect(document.activeElement).toBe(screen.getByRole('textbox'))

  rerender(view(true))
  dropFocus()
  rerender(view(false))
  expect(document.activeElement).toBe(document.body)
})

it('moves focus to the other page control at either end', () => {
  function Pages() {
    const [page, setPage] = useState(1)
    return (
      <PageControls aria-label="Pages">
        <Button disabled={page === 1} onClick={() => setPage(page - 1)}>
          Previous
        </Button>
        <Button disabled={page === 2} onClick={() => setPage(page + 1)}>
          Next
        </Button>
      </PageControls>
    )
  }
  render(<Pages />)
  const next = screen.getByRole('button', { name: 'Next' })
  const previous = screen.getByRole('button', { name: 'Previous' })
  next.focus()
  fireEvent.click(next)
  expect(document.activeElement).toBe(previous)
  fireEvent.click(previous)
  expect(document.activeElement).toBe(next)
})

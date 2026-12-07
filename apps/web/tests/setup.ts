import { cleanup } from '@testing-library/react'
import { afterEach, beforeEach, vi } from 'vitest'

beforeEach(() => {
  if (typeof window !== 'undefined') {
    vi.stubGlobal('matchMedia', (media: string) =>
      Object.assign(new EventTarget(), { matches: false, media }),
    )
  }
})

afterEach(() => {
  cleanup()
  if (typeof window !== 'undefined') {
    localStorage.removeItem('textora-theme')
    delete document.documentElement.dataset.theme
  }
  vi.unstubAllGlobals()
})

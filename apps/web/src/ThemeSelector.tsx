import { useLayoutEffect, useState } from 'react'
import { SunMoon } from 'lucide-react'

const storageKey = 'textora-theme'
type Preference = 'system' | 'light' | 'dark'

function parsePreference(value: string | null): Preference {
  return value === 'light' || value === 'dark' ? value : 'system'
}

function readPreference(): Preference {
  try {
    return parsePreference(window.localStorage.getItem(storageKey))
  } catch {
    return 'system'
  }
}

export function ThemeSelector() {
  const [preference, setPreference] = useState(readPreference)

  useLayoutEffect(() => {
    if (preference !== 'system') {
      document.documentElement.dataset.theme = preference
      return
    }

    const scheme = window.matchMedia('(prefers-color-scheme: dark)')
    const applySystemTheme = () => {
      document.documentElement.dataset.theme = scheme.matches ? 'dark' : 'light'
    }
    applySystemTheme()
    scheme.addEventListener('change', applySystemTheme)
    return () => scheme.removeEventListener('change', applySystemTheme)
  }, [preference])

  function changePreference(value: string) {
    const next = parsePreference(value)
    setPreference(next)
    try {
      window.localStorage.setItem(storageKey, next)
    } catch {
      // The current selection still applies when browser storage is unavailable.
    }
  }

  return (
    <label className="theme-control">
      <SunMoon size={17} aria-hidden="true" />
      <span className="sr-only">Color theme</span>
      <select
        value={preference}
        onChange={(event) => changePreference(event.currentTarget.value)}
      >
        <option value="system">System</option>
        <option value="light">Light</option>
        <option value="dark">Dark</option>
      </select>
    </label>
  )
}

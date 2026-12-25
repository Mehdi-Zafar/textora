import { useEffect, useId, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  Activity,
  CircleUserRound,
  Columns3,
  Files,
  LayoutGrid,
  ListChecks,
  LogIn,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  ScanText,
  ShieldCheck,
  UserRoundPlus,
  X,
} from 'lucide-react'
import { Link, NavLink, useLocation } from 'react-router'
import { ThemeSelector } from './ThemeSelector'

const navigation = [
  { label: 'Overview', path: '/', icon: LayoutGrid },
  { label: 'Service status', path: '/status', icon: Activity },
]
const adminNavigation = {
  label: 'Administration',
  path: '/admin',
  icon: ShieldCheck,
}
const accountNavigation = {
  checking: [],
  'signed-in': [
    { label: 'Dashboard', path: '/dashboard', icon: Columns3 },
    { label: 'Documents', path: '/documents', icon: Files },
    { label: 'Analyses', path: '/analysis', icon: ListChecks },
    { label: 'Account', path: '/account', icon: CircleUserRound },
  ],
  'signed-out': [
    { label: 'Sign in', path: '/sign-in', icon: LogIn },
    { label: 'Create an account', path: '/register', icon: UserRoundPlus },
  ],
}
type AccountStatus = keyof typeof accountNavigation

function Brand({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <Link
      to="/"
      className="wordmark"
      aria-label="Textora home"
      onClick={onNavigate}
    >
      <span className="brand-mark">
        <ScanText size={20} aria-hidden="true" />
      </span>
      <span className="wordmark-text">Textora</span>
    </Link>
  )
}

function Navigation({
  accountStatus,
  admin,
  compact = false,
  onNavigate,
}: {
  accountStatus: AccountStatus
  admin: boolean
  compact?: boolean
  onNavigate?: () => void
}) {
  return (
    <nav className="shell-nav" aria-label="Primary">
      {[
        ...navigation,
        ...accountNavigation[accountStatus],
        ...(admin ? [adminNavigation] : []),
      ].map(({ icon: Icon, label, path }) => (
        <NavLink
          key={path}
          to={path}
          end={path !== '/documents' && path !== '/analysis'}
          className="shell-nav-link"
          aria-label={label}
          title={compact ? label : undefined}
          onClick={onNavigate}
        >
          <Icon size={19} aria-hidden="true" />
          <span className="nav-label">{label}</span>
        </NavLink>
      ))}
    </nav>
  )
}

export function AppShell({
  accountStatus,
  admin = false,
  children,
}: {
  accountStatus: AccountStatus
  admin?: boolean
  children: ReactNode
}) {
  const { pathname } = useLocation()
  const previousPath = useRef(pathname)
  const main = useRef<HTMLElement>(null)
  const drawer = useRef<HTMLDialogElement>(null)
  const drawerClose = useRef<HTMLButtonElement>(null)
  const sidebarToggle = useRef<HTMLButtonElement>(null)
  const [compact, setCompact] = useState(false)
  const [drawerOpen, setDrawerOpen] = useState(false)

  function closeDrawer() {
    if (drawer.current?.open) drawer.current.close()
  }

  useEffect(() => {
    if (previousPath.current === pathname) return
    previousPath.current = pathname
    if (drawer.current?.open) drawer.current.close()
    main.current?.focus()
  }, [pathname])

  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 52rem)')
    function closeOnDesktop(event: MediaQueryListEvent) {
      if (event.matches && drawer.current?.open) {
        drawer.current.close()
        sidebarToggle.current?.focus()
      }
    }
    desktop.addEventListener('change', closeOnDesktop)
    return () => desktop.removeEventListener('change', closeOnDesktop)
  }, [])

  const sidebarLabel = compact ? 'Expand sidebar' : 'Collapse sidebar'
  const SidebarIcon = compact ? PanelLeftOpen : PanelLeftClose

  return (
    <div className="app-shell" data-sidebar={compact ? 'compact' : 'expanded'}>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <aside
        id="desktop-sidebar"
        className="desktop-sidebar"
        aria-label="Workspace sidebar"
      >
        <Brand />
        <Navigation
          accountStatus={accountStatus}
          admin={admin}
          compact={compact}
        />
      </aside>
      <div className="shell-workspace">
        <header className="site-header">
          <div className="frame header-row">
            <button
              ref={sidebarToggle}
              className="shell-icon-button sidebar-toggle"
              type="button"
              aria-label={sidebarLabel}
              title={sidebarLabel}
              aria-controls="desktop-sidebar"
              aria-expanded={!compact}
              onClick={() => setCompact((value) => !value)}
            >
              <SidebarIcon size={20} aria-hidden="true" />
            </button>
            <div className="mobile-controls">
              <button
                className="shell-icon-button"
                type="button"
                aria-label="Open navigation"
                aria-controls="mobile-navigation"
                aria-expanded={drawerOpen}
                aria-haspopup="dialog"
                onClick={(event) => {
                  event.currentTarget.focus()
                  drawer.current?.showModal()
                  drawerClose.current?.focus()
                  setDrawerOpen(true)
                }}
              >
                <Menu size={21} aria-hidden="true" />
              </button>
              <Brand />
            </div>
            <ThemeSelector />
          </div>
        </header>
        <main
          id="main"
          className="frame shell-content"
          ref={main}
          tabIndex={-1}
        >
          {children}
        </main>
      </div>
      <dialog
        id="mobile-navigation"
        aria-label="Navigation"
        className="mobile-drawer"
        ref={drawer}
        onClose={() => setDrawerOpen(false)}
        onClick={(event) => {
          if (event.target === event.currentTarget) closeDrawer()
        }}
      >
        <div className="drawer-body">
          <div className="drawer-header">
            <Brand onNavigate={closeDrawer} />
            <button
              ref={drawerClose}
              className="shell-icon-button"
              type="button"
              aria-label="Close navigation"
              onClick={closeDrawer}
            >
              <X size={20} aria-hidden="true" />
            </button>
          </div>
          <Navigation
            accountStatus={accountStatus}
            admin={admin}
            onNavigate={closeDrawer}
          />
        </div>
      </dialog>
    </div>
  )
}

export function ContentPage({
  title,
  description,
  className,
  children,
}: {
  title: string
  description?: string
  className?: string
  children: ReactNode
}) {
  const heading = useId()
  return (
    <section
      className={className ? `interior ${className}` : 'interior'}
      aria-labelledby={heading}
    >
      <h1 id={heading}>{title}</h1>
      {description && <p className="intro">{description}</p>}
      {children}
    </section>
  )
}

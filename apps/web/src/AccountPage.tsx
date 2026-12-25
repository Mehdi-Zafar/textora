import { lazy, Suspense, useState } from 'react'
import type { UseQueryResult } from '@tanstack/react-query'
import { Navigate } from 'react-router'
import { LogOut } from 'lucide-react'
import { Button, Card } from '@textora/ui'
import type { Account, ApiClient } from './api'
import { ContentPage } from './AppShell'

const AccountSettings = lazy(() =>
  import('./AccountSettings').then(({ AccountSettings }) => ({
    default: AccountSettings,
  })),
)
const AccountData = lazy(() =>
  import('./AccountSettings').then(({ AccountData }) => ({
    default: AccountData,
  })),
)

export function AccountPage({
  api,
  session,
  onSignOut,
  onSessionEnded,
}: {
  api: ApiClient
  session: UseQueryResult<Account | null>
  onSignOut: () => Promise<void>
  onSessionEnded: () => Promise<void>
}) {
  const [signOutState, setSignOutState] = useState<
    'idle' | 'pending' | 'complete' | 'failed'
  >('idle')
  const [accountAction, setAccountAction] = useState<
    'password-changed' | 'account-deleted' | null
  >(null)

  async function endSession(action: 'password-changed' | 'account-deleted') {
    setAccountAction(action)
    await onSessionEnded()
  }

  async function signOut() {
    setSignOutState('pending')
    try {
      await onSignOut()
      setSignOutState('complete')
    } catch {
      setSignOutState('failed')
    }
  }

  if (signOutState === 'complete') {
    return <Navigate to="/sign-in" replace state={{ signedOut: true }} />
  }
  if (accountAction && session.data === null) {
    return <Navigate to="/sign-in" replace state={{ accountAction }} />
  }

  const signingOut = signOutState === 'pending'
  if (session.isSuccess && !session.data && !signingOut) {
    return <Navigate to="/sign-in" replace state={{ signInRequired: true }} />
  }

  return (
    <ContentPage
      title="Account"
      description="Manage your profile, security, and personal data."
    >
      <Card className="account-card p-6 sm:p-7">
        {session.isPending ? (
          <p role="status">Checking your session…</p>
        ) : session.isError ? (
          <>
            <p className="auth-error" role="alert">
              Your session could not be checked. Try again.
            </p>
            <Button
              variant="outline"
              disabled={session.isFetching}
              onClick={() => void session.refetch()}
            >
              {session.isFetching ? 'Checking…' : 'Retry session check'}
            </Button>
          </>
        ) : (
          session.data && (
            <>
              <dl>
                <dt>Signed in as</dt>
                <dd>{session.data.email}</dd>
              </dl>
              <Button
                variant="outline"
                disabled={signingOut}
                onClick={() => void signOut()}
              >
                <LogOut size={16} aria-hidden="true" />
                {signingOut ? 'Signing out…' : 'Sign out'}
              </Button>
              {signOutState === 'failed' && (
                <p className="auth-error" role="alert">
                  Sign-out could not be confirmed. Try again.
                </p>
              )}
            </>
          )
        )}
      </Card>
      {session.data && !signingOut && (
        <div className="account-controls">
          <Suspense fallback={<p role="status">Loading account controls…</p>}>
            {!session.data.deletionPending && (
              <AccountSettings
                key={`settings-${session.data.id}`}
                api={api}
                ownerId={session.data.id}
                onSessionEnded={() => endSession('password-changed')}
              />
            )}
            <AccountData
              key={`data-${session.data.id}`}
              api={api}
              pending={Boolean(session.data.deletionPending)}
              onDeleted={() => endSession('account-deleted')}
              onFailure={() => void session.refetch()}
            />
          </Suspense>
        </div>
      )}
    </ContentPage>
  )
}

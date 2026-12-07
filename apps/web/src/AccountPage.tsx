import { useState } from 'react'
import type { UseQueryResult } from '@tanstack/react-query'
import { Navigate } from 'react-router'
import { LogOut } from 'lucide-react'
import { Button, Card } from '@textora/ui'
import type { Account } from './api'
import { ContentPage } from './AppShell'

export function AccountPage({
  session,
  onSignOut,
}: {
  session: UseQueryResult<Account | null>
  onSignOut: () => Promise<void>
}) {
  const [signOutState, setSignOutState] = useState<
    'idle' | 'pending' | 'complete' | 'failed'
  >('idle')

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

  const signingOut = signOutState === 'pending'
  if (session.isSuccess && !session.data && !signingOut) {
    return <Navigate to="/sign-in" replace state={{ signInRequired: true }} />
  }

  return (
    <ContentPage
      title="Account"
      description="Manage your current Textora session."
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
    </ContentPage>
  )
}

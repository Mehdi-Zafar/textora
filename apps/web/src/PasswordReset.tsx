import { useEffect, useRef } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Link } from 'react-router'
import { Button, Card } from '@textora/ui'
import { ApiError, type ApiClient } from './api'
import { ContentPage } from './AppShell'

export function PasswordReset({ api }: { api: ApiClient }) {
  const confirmation = useRef<HTMLParagraphElement>(null)
  const reset = useMutation({
    gcTime: 0,
    mutationFn: (data: FormData) =>
      api.resetPassword(
        String(data.get('email')),
        String(data.get('code')),
        String(data.get('password')),
      ),
  })
  useEffect(() => {
    if (reset.isSuccess) confirmation.current?.focus()
  }, [reset.isSuccess])
  return (
    <ContentPage title="Reset password">
      <Card className="account-card p-6 sm:p-7">
        {reset.isSuccess ? (
          <p role="status" tabIndex={-1} ref={confirmation}>
            Password reset.{' '}
            <Link to="/sign-in" className="analysis-text-link">
              Sign in with your new password
            </Link>
            .
          </p>
        ) : (
          <form
            className="auth-form"
            onSubmit={(event) => {
              event.preventDefault()
              const form = event.currentTarget
              const data = new FormData(form)
              form.reset()
              reset.mutate(data)
            }}
          >
            <p>Enter the recovery code you saved in your account settings.</p>
            <div className="auth-field">
              <label htmlFor="reset-email">Email address</label>
              <input
                id="reset-email"
                name="email"
                type="email"
                autoComplete="username"
                required
                maxLength={254}
              />
            </div>
            <div className="auth-field">
              <label htmlFor="reset-code">Recovery code</label>
              <input
                id="reset-code"
                name="code"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                required
              />
            </div>
            <div className="auth-field">
              <label htmlFor="reset-password">New password</label>
              <input
                id="reset-password"
                name="password"
                type="password"
                autoComplete="new-password"
                required
                minLength={15}
                maxLength={256}
                aria-describedby="reset-password-hint"
              />
              <p id="reset-password-hint">Use 15 to 128 characters.</p>
            </div>
            <Button type="submit" disabled={reset.isPending}>
              {reset.isPending ? 'Resetting…' : 'Reset password'}
            </Button>
            {reset.isError && (
              <p role="alert">
                {reset.error instanceof ApiError &&
                reset.error.code === 'INVALID_RECOVERY'
                  ? 'The email and recovery code could not be verified.'
                  : reset.error instanceof ApiError &&
                      reset.error.status === 429
                    ? 'Too many attempts. Try again later.'
                    : 'The password could not be reset. Check the fields and try again.'}
              </p>
            )}
            <Link to="/sign-in" className="analysis-text-link">
              Return to sign in
            </Link>
          </form>
        )}
      </Card>
    </ContentPage>
  )
}

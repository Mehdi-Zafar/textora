import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useLocation } from 'react-router'
import { useForm } from 'react-hook-form'
import { ArrowRight } from 'lucide-react'
import { z } from 'zod'
import { Button, buttonClasses } from '@textora/ui'
import { ApiError, type Account, type ApiClient, type Credentials } from './api'
import deskImage from './assets/research-desk.jpg'

const emailSchema = z.string().trim().max(254).pipe(z.email())

function formError(error: unknown, registering: boolean) {
  if (error instanceof ApiError) {
    if (error.status === 401 && !registering) {
      return 'The email address or password is incorrect.'
    }
    if (error.status === 429) {
      return 'Too many attempts. Wait a few minutes before trying again.'
    }
    if (error.status === 400) {
      return 'Check the email address and password, then try again.'
    }
  }
  return registering
    ? 'Registration is temporarily unavailable. Try again shortly.'
    : 'Sign-in is temporarily unavailable. Try again shortly.'
}

export function AuthPage({
  mode,
  api,
  onSignIn,
}: {
  mode: 'register' | 'sign-in'
  api: ApiClient
  onSignIn: (user: Account) => Promise<void>
}) {
  const registering = mode === 'register'
  const title = registering ? 'Create an account' : 'Sign in'
  const { state } = useLocation()
  const [accepted, setAccepted] = useState(false)
  const confirmation = useRef<HTMLParagraphElement>(null)
  const submitting = useRef(false)
  const {
    register,
    handleSubmit,
    reset,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<Credentials>()

  useEffect(() => {
    if (accepted) confirmation.current?.focus()
  }, [accepted])

  const submit = handleSubmit(async (values) => {
    try {
      const credentials = {
        ...values,
        email: values.email.trim().toLowerCase(),
      }
      if (registering) {
        await api.register(credentials)
        reset()
        setAccepted(true)
      } else {
        const account = await api.signIn(credentials)
        reset()
        await onSignIn(account)
      }
    } catch (error) {
      setError('root.server', { message: formError(error, registering) })
    }
  })

  async function submitOnce(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting.current) return
    submitting.current = true
    try {
      await submit(event)
    } finally {
      submitting.current = false
    }
  }

  const passwordDescription =
    [
      registering && 'auth-password-hint',
      errors.password && 'auth-password-error',
    ]
      .filter(Boolean)
      .join(' ') || undefined

  return (
    <section className="auth-panel" aria-labelledby="auth-title">
      <div className="auth-copy">
        <div className="auth-content">
          <h1 id="auth-title">{title}</h1>
          {accepted ? (
            <>
              <p
                className="auth-notice"
                role="status"
                tabIndex={-1}
                ref={confirmation}
              >
                Registration request received. You can now try signing in.
              </p>
              <Link to="/sign-in" replace className={buttonClasses()}>
                Continue to sign in
                <ArrowRight size={16} aria-hidden="true" />
              </Link>
            </>
          ) : (
            <>
              <p className="auth-intro">
                {registering
                  ? 'Set up your Textora account with an email address and password.'
                  : 'Use your email address and password to access Textora.'}
              </p>
              {!registering && state?.signedOut === true && (
                <p className="auth-notice" role="status">
                  You signed out.
                </p>
              )}
              {!registering && state?.accountAction && (
                <p className="auth-notice" role="status">
                  {state.accountAction === 'account-deleted'
                    ? 'Your account and its data were deleted.'
                    : 'Password changed. Sign in with your new password.'}
                </p>
              )}
              {!registering && state?.signInRequired === true && (
                <p className="auth-notice" role="status">
                  Sign in to view your account.
                </p>
              )}
              {!registering && state?.documentPage && (
                <p className="auth-notice" role="status">
                  {state.documentPage === '/dashboard'
                    ? 'Sign in to open your dashboard.'
                    : state.documentPage === '/admin'
                      ? 'Sign in to check administration access.'
                      : 'Sign in to access your private documents.'}
                </p>
              )}
              <form
                className="auth-form"
                noValidate
                onSubmit={(event) => void submitOnce(event)}
              >
                <div className="auth-field">
                  <label htmlFor="auth-email">Email address</label>
                  <input
                    id="auth-email"
                    type="email"
                    autoComplete="username"
                    autoCapitalize="none"
                    spellCheck={false}
                    required
                    aria-invalid={Boolean(errors.email)}
                    aria-describedby={
                      errors.email ? 'auth-email-error' : undefined
                    }
                    {...register('email', {
                      validate: (value) =>
                        emailSchema.safeParse(value.trim().toLowerCase())
                          .success || 'Enter a valid email address.',
                    })}
                  />
                  {errors.email && (
                    <p
                      id="auth-email-error"
                      className="auth-field-error"
                      role="alert"
                    >
                      {errors.email.message}
                    </p>
                  )}
                </div>
                <div className="auth-field">
                  <label htmlFor="auth-password">Password</label>
                  <input
                    id="auth-password"
                    type="password"
                    autoComplete={
                      registering ? 'new-password' : 'current-password'
                    }
                    required
                    aria-invalid={Boolean(errors.password)}
                    aria-describedby={passwordDescription}
                    {...register('password', {
                      validate(value) {
                        if (!value) return 'Enter your password.'
                        if (value.length > 256)
                          return 'Use no more than 128 characters.'
                        const length = [...value].length
                        if (registering && length < 15)
                          return 'Use at least 15 characters.'
                        if (length > 128)
                          return 'Use no more than 128 characters.'
                        return true
                      },
                    })}
                  />
                  {registering && (
                    <p id="auth-password-hint">Use 15 to 128 characters.</p>
                  )}
                  {errors.password && (
                    <p
                      id="auth-password-error"
                      className="auth-field-error"
                      role="alert"
                    >
                      {errors.password.message}
                    </p>
                  )}
                </div>
                {errors.root?.server?.message && (
                  <p className="auth-error" role="alert">
                    {errors.root.server.message}
                  </p>
                )}
                <Button type="submit" disabled={isSubmitting}>
                  {title}
                  <ArrowRight size={16} aria-hidden="true" />
                </Button>
                <div role="status" className="auth-progress">
                  {isSubmitting &&
                    (registering ? 'Submitting registration…' : 'Signing in…')}
                </div>
              </form>
              <p className="auth-switch">
                {registering ? 'Already have an account?' : 'New to Textora?'}{' '}
                <Link to={registering ? '/sign-in' : '/register'}>
                  {registering ? 'Sign in' : 'Create an account'}
                </Link>
              </p>
              {!registering && (
                <p>
                  <Link to="/reset-password" className="analysis-text-link">
                    Forgot your password?
                  </Link>
                </p>
              )}
            </>
          )}
        </div>
      </div>
      <img
        className="auth-image"
        src={deskImage}
        alt=""
        width="1254"
        height="1254"
      />
    </section>
  )
}

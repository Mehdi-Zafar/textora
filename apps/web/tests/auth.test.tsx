import { focusManager } from '@tanstack/react-query'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { renderApp } from './renderApp'

const user = {
  id: 'dd2fcda1-bd41-4736-9ca0-2e1639c2daf6',
  email: 'reader@example.test',
}
const password = '🔑'.repeat(15)

function empty(status: number) {
  return new Response(null, { status })
}

function sessionResponse() {
  return Response.json({ user })
}

function deferredResponse() {
  let resolve!: (response: Response) => void
  const promise = new Promise<Response>((complete) => {
    resolve = complete
  })
  return { promise, resolve }
}

function fillForm(email = user.email, value = password) {
  fireEvent.change(screen.getByLabelText('Email address'), {
    target: { value: email },
  })
  fireEvent.change(screen.getByLabelText('Password'), { target: { value } })
}

function sidebar() {
  return within(
    screen.getByRole('complementary', { name: 'Workspace sidebar' }),
  )
}

test('validates registration, focuses the first error and announces neutral acceptance', async () => {
  const reply = deferredResponse()
  const register = vi.fn(() => reply.promise)
  renderApp('/register', (url) =>
    String(url).endsWith('/register')
      ? register()
      : Promise.resolve(empty(401)),
  )
  const email = screen.getByLabelText('Email address')
  const passwordInput = screen.getByLabelText('Password')
  const submit = screen.getByRole<HTMLButtonElement>('button', {
    name: 'Create an account',
  })
  expect(passwordInput.getAttribute('autocomplete')).toBe('new-password')

  fillForm('invalid-address', 'short')
  fireEvent.click(submit)
  await screen.findByText('Enter a valid email address.')
  expect(document.activeElement).toBe(email)
  expect(passwordInput.getAttribute('aria-describedby')).toBe(
    'auth-password-hint auth-password-error',
  )
  expect(register).not.toHaveBeenCalled()

  fillForm()
  fireEvent.click(submit)
  await screen.findByText('Submitting registration…')
  expect(submit.disabled).toBe(true)
  fireEvent.click(submit)
  expect(register).toHaveBeenCalledTimes(1)
  reply.resolve(empty(202))
  const message = await screen.findByText(
    'Registration request received. You can now try signing in.',
  )
  expect(document.activeElement).toBe(message)
  expect(screen.queryByLabelText('Password')).toBeNull()
  fireEvent.click(screen.getByRole('link', { name: 'Continue to sign in' }))
  expect(screen.getByRole('heading', { name: 'Sign in' })).toBeTruthy()
  expect(screen.getByLabelText<HTMLInputElement>('Password').value).toBe('')
  expect(screen.getByLabelText('Password').getAttribute('autocomplete')).toBe(
    'current-password',
  )
})

test('renders safe credential and throttling errors and updates navigation after sign-in', async () => {
  const login = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json(
        { error: { message: 'Private server detail' } },
        { status: 401 },
      ),
    )
    .mockResolvedValueOnce(empty(429))
    .mockResolvedValueOnce(sessionResponse())
  renderApp('/sign-in', (url, init) =>
    String(url).endsWith('/login')
      ? login(url, init)
      : Promise.resolve(empty(401)),
  )
  await sidebar().findByRole('link', { name: 'Sign in' })
  fillForm('READER@EXAMPLE.TEST', 'a nonempty password')
  const submit = screen.getByRole('button', { name: 'Sign in' })
  fireEvent.click(submit)
  expect((await screen.findByRole('alert')).textContent).toBe(
    'The email address or password is incorrect.',
  )
  expect(screen.queryByText('Private server detail')).toBeNull()
  expect(login).toHaveBeenNthCalledWith(
    1,
    '/gateway/v1/auth/login',
    expect.objectContaining({
      method: 'POST',
      credentials: 'same-origin',
      body: JSON.stringify({
        email: user.email,
        password: 'a nonempty password',
      }),
    }),
  )

  fireEvent.click(submit)
  await screen.findByText(
    'Too many attempts. Wait a few minutes before trying again.',
  )
  fireEvent.click(submit)
  await screen.findByRole('heading', { name: 'Account' })
  expect(screen.getByText(user.email)).toBeTruthy()
  expect(
    sidebar()
      .getByRole('link', { name: 'Account' })
      .getAttribute('aria-current'),
  ).toBe('page')
  expect(sidebar().queryByRole('link', { name: 'Sign in' })).toBeNull()
})

test('keeps a successful sign-in when a stale session request finishes afterward', async () => {
  const oldSession = deferredResponse()
  renderApp('/sign-in', (url) =>
    String(url).endsWith('/login')
      ? Promise.resolve(sessionResponse())
      : oldSession.promise,
  )
  fillForm()
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
  await screen.findByRole('heading', { name: 'Account' })
  await act(async () => oldSession.resolve(empty(401)))
  expect(screen.getByText(user.email)).toBeTruthy()
})

test('distinguishes an unavailable session check from an expired session', async () => {
  const session = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(empty(503))
    .mockResolvedValueOnce(empty(401))
  renderApp('/account', session)
  await screen.findByText('Your session could not be checked. Try again.')
  fireEvent.click(screen.getByRole('button', { name: 'Retry session check' }))
  await screen.findByRole('heading', { name: 'Sign in' })
  expect(screen.getByText('Sign in to view your account.')).toBeTruthy()
  expect(document.activeElement).toBe(screen.getByRole('main'))
})

test('revalidates an active session on focus and removes a revoked account from navigation', async () => {
  const session = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(sessionResponse())
    .mockResolvedValue(empty(401))
  renderApp('/account', session)
  await screen.findByText(user.email)
  try {
    act(() => focusManager.setFocused(false))
    act(() => focusManager.setFocused(true))
    await screen.findByRole('heading', { name: 'Sign in' })
    expect(screen.queryByText(user.email)).toBeNull()
    expect(sidebar().queryByRole('link', { name: 'Account' })).toBeNull()
  } finally {
    focusManager.setFocused(undefined)
  }
})

test('offers a retry when sign-out fails and clears the account when it succeeds', async () => {
  const logout = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(empty(503))
    .mockResolvedValueOnce(empty(204))
  renderApp('/account', (url, init) =>
    String(url).endsWith('/logout')
      ? logout(url, init)
      : Promise.resolve(sessionResponse()),
  )
  const button = await screen.findByRole('button', { name: 'Sign out' })
  fireEvent.click(button)
  await screen.findByText('Sign-out could not be confirmed. Try again.')
  expect(screen.getByText(user.email)).toBeTruthy()

  fireEvent.click(button)
  await screen.findByText('You signed out.')
  expect(sidebar().getByRole('link', { name: 'Sign in' })).toBeTruthy()
  expect(screen.queryByText(user.email)).toBeNull()
  await waitFor(() => expect(logout).toHaveBeenCalledTimes(2))
})

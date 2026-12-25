import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router'
import { Button, Card, buttonClasses } from '@textora/ui'
import { ApiError, type ApiClient } from './api'
import { documentSize } from './DocumentLibrary'

type Props = { api: ApiClient; ownerId: string }
const accountDate = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
})
const outcomes = {
  COMPLETE: 'Analysis complete',
  PARTIAL: 'Analysis complete with partial coverage',
  FAILED: 'Analysis failed',
  CANCELED: 'Analysis canceled',
}

function PasswordInput({
  id,
  name,
  label,
  fresh = false,
}: {
  id: string
  name: string
  label: string
  fresh?: boolean
}) {
  return (
    <div className="auth-field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        name={name}
        type="password"
        autoComplete={fresh ? 'new-password' : 'current-password'}
        required
        minLength={fresh ? 15 : undefined}
        maxLength={256}
        aria-describedby={fresh ? `${id}-hint` : undefined}
      />
      {fresh && <p id={`${id}-hint`}>Use 15 to 128 characters.</p>}
    </div>
  )
}

function credentialError(error: Error, fallback: string) {
  if (error instanceof ApiError && error.status === 401)
    return 'The current password or session could not be verified.'
  if (error instanceof ApiError && error.status === 429)
    return 'Too many attempts. Try again later.'
  return fallback
}

function ProfileSettings({ api, ownerId }: Props) {
  const client = useQueryClient()
  const queryKey = ['account', ownerId, 'settings']
  const settings = useQuery({
    queryKey,
    queryFn: ({ signal }) => api.accountSettings(signal),
    retry: false,
  })
  const save = useMutation({
    mutationFn: (data: FormData) =>
      api.updateAccount(
        String(data.get('displayName')),
        data.has('notifications'),
      ),
    onSuccess: (value) => {
      client.setQueryData(queryKey, value)
      void client.invalidateQueries({
        queryKey: ['account', ownerId, 'notifications'],
      })
    },
  })
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    save.mutate(new FormData(event.currentTarget))
  }
  return (
    <Card className="document-card">
      <h2>Profile and notifications</h2>
      {settings.isPending && <p role="status">Loading account settings…</p>}
      {settings.isError && (
        <Button variant="outline" onClick={() => void settings.refetch()}>
          Retry loading settings
        </Button>
      )}
      {settings.data && (
        <>
          <form className="auth-form" onSubmit={submit}>
            <div className="auth-field">
              <label htmlFor="display-name">Display name</label>
              <input
                id="display-name"
                name="displayName"
                autoComplete="nickname"
                maxLength={80}
                defaultValue={settings.data.displayName ?? ''}
              />
            </div>
            <label>
              <input
                name="notifications"
                type="checkbox"
                defaultChecked={settings.data.analysisNotifications}
              />{' '}
              Show analysis outcomes in my private notifications
            </label>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? 'Saving…' : 'Save settings'}
            </Button>
            {save.isSuccess && <p role="status">Settings saved.</p>}
            {save.isError && (
              <p role="alert">Settings could not be saved. Try again.</p>
            )}
          </form>
          {settings.data.analysisNotifications && (
            <Notifications api={api} ownerId={ownerId} />
          )}
          <p>
            {settings.data.recoveryConfigured
              ? 'A recovery code is active.'
              : 'No recovery code is saved. Generate one under Password and recovery.'}
          </p>
        </>
      )}
    </Card>
  )
}

const count = new Intl.NumberFormat()
const allowances = [
  ['storageBytes', 'Original file storage', documentSize],
  ['documents', 'Documents', count.format],
  ['sources', 'Private sources', count.format],
  ['activeAnalyses', 'Active analyses', count.format],
] as const

function Usage({ api, ownerId }: Props) {
  const usage = useQuery({
    queryKey: ['account', ownerId, 'usage'],
    queryFn: ({ signal }) => api.accountUsage(signal),
    retry: false,
    refetchOnMount: 'always',
  })
  return (
    <Card className="document-card">
      <section aria-labelledby="account-usage">
        <h2 id="account-usage">Usage and limits</h2>
        {usage.isPending && <p role="status">Loading usage…</p>}
        {usage.isError && (
          <Button variant="outline" onClick={() => void usage.refetch()}>
            Retry loading usage
          </Button>
        )}
        {usage.data && (
          <>
            <dl className="admin-health-list">
              {allowances.map(([key, label, format]) => {
                const { used, limit } = usage.data[key]
                return (
                  <div key={key}>
                    <dt>{label}</dt>
                    <dd>
                      {format(used)} of {format(limit)}
                      {used >= limit && <strong>Limit reached</strong>}
                    </dd>
                  </div>
                )
              })}
            </dl>
            <p>
              {usage.data.analysisRetentionDays === null
                ? 'Finished analyses are kept until you delete their documents.'
                : `Finished analyses and their reports are deleted after ${count.format(usage.data.analysisRetentionDays)} ${usage.data.analysisRetentionDays === 1 ? 'day' : 'days'}. Export any report you want to keep.`}
            </p>
          </>
        )}
      </section>
    </Card>
  )
}

function Notifications({ api, ownerId }: Props) {
  const client = useQueryClient()
  const queryKey = ['account', ownerId, 'notifications']
  const inbox = useQuery({
    queryKey,
    queryFn: ({ signal }) => api.notifications(signal),
    retry: false,
    refetchInterval: 60_000,
  })
  const mark = useMutation({
    mutationFn: (through: string) => api.readNotifications(through),
    onSuccess: () => client.invalidateQueries({ queryKey }),
  })
  return (
    <section aria-label="Private notifications">
      <h3>Private notifications</h3>
      {inbox.isPending && <p role="status">Loading notifications…</p>}
      {inbox.isError && (
        <Button variant="outline" onClick={() => void inbox.refetch()}>
          Retry loading notifications
        </Button>
      )}
      {inbox.data?.notifications.length === 0 && (
        <p>No analysis outcomes yet.</p>
      )}
      {inbox.data?.notifications.length ? (
        <>
          <ul className="report-list">
            {inbox.data.notifications.map(
              ({ jobId, state, updatedAt, unread }) => (
                <li key={jobId}>
                  <Link
                    className="analysis-text-link"
                    to={`/analysis/${jobId}`}
                  >
                    {outcomes[state]}
                  </Link>
                  <p>
                    {accountDate.format(new Date(updatedAt))}
                    {unread && ' · Unread'}
                  </p>
                </li>
              ),
            )}
          </ul>
          <Button
            variant="outline"
            disabled={
              mark.isPending ||
              !inbox.data.notifications.some(({ unread }) => unread)
            }
            onClick={() => mark.mutate(inbox.data.through)}
          >
            Mark all as read
          </Button>
          {mark.isError && (
            <p role="alert">Notifications could not be marked as read.</p>
          )}
        </>
      ) : null}
    </section>
  )
}

function PasswordSettings({
  api,
  ownerId,
  onSessionEnded,
}: Props & { onSessionEnded: () => Promise<void> }) {
  const client = useQueryClient()
  const [code, setCode] = useState<string | null>(null)
  const password = useMutation({
    gcTime: 0,
    mutationFn: (data: FormData) =>
      api.changePassword(
        String(data.get('password')),
        String(data.get('newPassword')),
      ),
    onSuccess: onSessionEnded,
  })
  const recovery = useMutation({
    gcTime: 0,
    mutationFn: (password: string) => api.createRecoveryCode(password),
    onSuccess: ({ code }) => {
      setCode(code)
      void client.invalidateQueries({
        queryKey: ['account', ownerId, 'settings'],
      })
    },
  })
  return (
    <Card className="document-card">
      <h2>Password and recovery</h2>
      <details
        onToggle={(event) => {
          if (!event.currentTarget.open) setCode(null)
        }}
      >
        <summary>Generate recovery code</summary>
        <form
          className="auth-form"
          onSubmit={(event) => {
            event.preventDefault()
            const form = event.currentTarget
            const value = String(new FormData(form).get('password'))
            setCode(null)
            form.reset()
            recovery.mutate(value)
          }}
        >
          <p>
            Save this single-use code in a password manager or another safe
            place. Generating a code replaces your previous code.
          </p>
          <PasswordInput
            id="recovery-password"
            name="password"
            label="Current password"
          />
          <Button type="submit" variant="outline" disabled={recovery.isPending}>
            Generate code
          </Button>
          {recovery.isError && (
            <p role="alert">
              {credentialError(
                recovery.error,
                'A recovery code could not be created.',
              )}
            </p>
          )}
          {code && (
            <div className="auth-field">
              <label htmlFor="recovery-code">Recovery code</label>
              <input
                id="recovery-code"
                value={code}
                readOnly
                onFocus={(event) => event.target.select()}
              />
              <p role="status">Save this code now. Textora displays it once.</p>
            </div>
          )}
        </form>
      </details>
      <details>
        <summary>Change password</summary>
        <form
          className="auth-form"
          onSubmit={(event) => {
            event.preventDefault()
            const form = event.currentTarget
            const data = new FormData(form)
            form.reset()
            password.mutate(data)
          }}
        >
          <p>
            Changing your password signs out every session and clears your
            recovery code.
          </p>
          <PasswordInput
            id="change-password"
            name="password"
            label="Current password"
          />
          <PasswordInput
            id="new-password"
            name="newPassword"
            label="New password"
            fresh
          />
          <Button type="submit" variant="outline" disabled={password.isPending}>
            Change password
          </Button>
          {password.isError && (
            <p role="alert">
              {credentialError(
                password.error,
                'The password could not be changed. Check the new password and try again.',
              )}
            </p>
          )}
        </form>
      </details>
    </Card>
  )
}

export function AccountSettings({
  api,
  ownerId,
  onSessionEnded,
}: Props & { onSessionEnded: () => Promise<void> }) {
  return (
    <>
      <ProfileSettings api={api} ownerId={ownerId} />
      <Usage api={api} ownerId={ownerId} />
      <PasswordSettings
        api={api}
        ownerId={ownerId}
        onSessionEnded={onSessionEnded}
      />
    </>
  )
}

export function AccountData({
  api,
  pending,
  onDeleted,
  onFailure,
}: {
  api: ApiClient
  pending: boolean
  onDeleted: () => Promise<void>
  onFailure: () => void
}) {
  const deletion = useMutation({
    gcTime: 0,
    mutationFn: (data: FormData) =>
      api.deleteAccount(
        String(data.get('password')),
        String(data.get('confirmation')),
      ),
    onSuccess: onDeleted,
    onError: onFailure,
  })
  return (
    <Card className="document-card">
      <h2>Personal data</h2>
      {pending ? (
        <p role="status">
          Account deletion is pending. Enter your password to finish removing
          your data.
        </p>
      ) : (
        <a className={buttonClasses('outline')} href={api.accountExport()}>
          Download my data
        </a>
      )}
      <details open={pending || undefined}>
        <summary>
          {pending ? 'Finish account deletion' : 'Delete account'}
        </summary>
        <form
          className="auth-form"
          onSubmit={(event) => {
            event.preventDefault()
            const form = event.currentTarget
            const data = new FormData(form)
            form.reset()
            deletion.mutate(data)
          }}
        >
          <p>
            Deletion permanently removes your account, original files, sources,
            analyses, report links, and sessions.
          </p>
          <PasswordInput
            id="delete-password"
            name="password"
            label="Current password"
          />
          <div className="auth-field">
            <label htmlFor="delete-confirmation">Type DELETE to confirm</label>
            <input
              id="delete-confirmation"
              name="confirmation"
              required
              pattern="DELETE"
              autoComplete="off"
            />
          </div>
          <Button type="submit" variant="outline" disabled={deletion.isPending}>
            {deletion.isPending
              ? 'Deleting…'
              : pending
                ? 'Finish deletion'
                : 'Permanently delete account'}
          </Button>
          {deletion.isError && (
            <p role="alert">
              {credentialError(
                deletion.error,
                'Deletion could not be completed. You can retry.',
              )}
            </p>
          )}
        </form>
      </details>
    </Card>
  )
}

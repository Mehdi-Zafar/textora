import { useEffect, useRef } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Activity,
  ArrowLeft,
  ArrowUpRight,
  CircleCheck,
  RefreshCw,
} from 'lucide-react'
import {
  Link,
  Navigate,
  Route,
  Routes,
  matchPath,
  useLocation,
} from 'react-router'
import { Badge, Button, Card, buttonClasses } from '@textora/ui'
import { ApiError, type Account, type ApiClient } from './api'
import { AccountPage } from './AccountPage'
import { AppShell, ContentPage } from './AppShell'
import { AuthPage } from './AuthPage'
import { DocumentDetails } from './DocumentDetails'
import { DocumentLibrary } from './DocumentLibrary'
import { UploadPage } from './UploadPage'
import heroImage from './assets/research-desk.jpg'

const sessionKey = ['account-session']
const pageTitles = {
  '/': '',
  '/status': 'Service status',
  '/register': 'Create an account',
  '/sign-in': 'Sign in',
  '/account': 'Account',
  '/documents': 'Document library',
  '/documents/new': 'Add a document',
  '/documents/:id': 'Document details',
}

function Home() {
  return (
    <section className="hero" aria-labelledby="welcome-title">
      <div className="hero-copy">
        <h1 id="welcome-title" className="hero-title">
          Beyond <em>the words.</em>
        </h1>
        <p>
          A privacy-first workspace for academic integrity and document
          analysis.
        </p>
        <Link to="/status" className={buttonClasses()}>
          Check service status
          <ArrowUpRight size={17} aria-hidden="true" />
        </Link>
      </div>
      <img
        className="hero-image"
        src={heroImage}
        alt=""
        width="1254"
        height="1254"
      />
    </section>
  )
}

function ServiceStatus({ api }: { api: ApiClient }) {
  const readiness = useQuery({
    queryKey: ['api-readiness'],
    queryFn: ({ signal }) => api.readiness(signal),
    networkMode: 'always',
    retry: false,
    staleTime: 15_000,
  })
  const checking = readiness.isFetching

  return (
    <ContentPage
      title="Service status"
      description="Check this browser’s connection to the Textora API."
    >
      <Card className="status-card p-6 sm:p-7">
        <div className="status-top">
          <span className="status-icon" aria-hidden="true">
            <Activity size={23} />
          </span>
          <div className="min-w-0">
            <h2>Textora API</h2>
            <div role="status" className="status-result">
              {checking ? (
                <Badge>Checking connection</Badge>
              ) : readiness.isSuccess ? (
                <Badge variant="success">
                  <CircleCheck size={14} aria-hidden="true" />
                  Ready
                </Badge>
              ) : (
                <>
                  <Badge variant="error">Check failed</Badge>
                  <p>Check that the API is running, then try again.</p>
                  {readiness.error instanceof ApiError &&
                    readiness.error.requestId && (
                      <p className="break-all font-mono text-xs">
                        Request ID {readiness.error.requestId}
                      </p>
                    )}
                </>
              )}
            </div>
          </div>
        </div>
        <Button
          variant="outline"
          onClick={() => void readiness.refetch()}
          disabled={checking}
        >
          <RefreshCw size={15} aria-hidden="true" />
          Recheck
        </Button>
      </Card>
    </ContentPage>
  )
}

function NotFound() {
  return (
    <ContentPage
      title="Page not found"
      description="The address you opened doesn’t match a Textora page."
    >
      <Link to="/" className={buttonClasses('outline')}>
        <ArrowLeft size={17} aria-hidden="true" />
        Back to Textora
      </Link>
    </ContentPage>
  )
}

export function App({ api }: { api: ApiClient }) {
  const { pathname, state } = useLocation()
  const title =
    Object.entries(pageTitles).find(([path]) =>
      matchPath(path, pathname),
    )?.[1] ?? 'Page not found'
  const queryClient = useQueryClient()
  const session = useQuery({
    queryKey: sessionKey,
    queryFn: ({ signal }) => api.session(signal),
    networkMode: 'always',
    retry: false,
    refetchOnReconnect: true,
    refetchInterval: ({ state }) => (state.data ? 60_000 : false),
  })
  const signedIn = session.isSuccess && Boolean(session.data)
  const ownerId = signedIn ? session.data?.id : undefined
  const requestedDocumentPage =
    typeof state?.documentPage === 'string' &&
    /^\/documents(?:\/(?:new|[a-f0-9-]{36}))?$/iu.test(state.documentPage)
      ? (state.documentPage as string)
      : '/account'
  const documentAccess = session.isPending ? (
    <ContentPage
      title="Documents"
      description="Checking access to your private library."
    >
      <p role="status">Checking your session…</p>
    </ContentPage>
  ) : session.isError ? (
    <ContentPage
      title="Documents"
      description="Your session could not be checked."
    >
      <Button onClick={() => void session.refetch()}>
        Retry session check
      </Button>
    </ContentPage>
  ) : (
    <Navigate to="/sign-in" replace state={{ documentPage: pathname }} />
  )
  const previousOwner = useRef(ownerId)

  useEffect(() => {
    const previous = previousOwner.current
    previousOwner.current = ownerId
    if (previous && previous !== ownerId)
      queryClient.removeQueries({ queryKey: ['documents', previous] })
  }, [ownerId, queryClient])

  async function saveSession(account: Account | null) {
    await queryClient.cancelQueries({ queryKey: sessionKey })
    queryClient.setQueryData(sessionKey, account)
  }

  async function signOut() {
    await api.signOut()
    await saveSession(null)
  }

  useEffect(() => {
    document.title = title ? `${title} | Textora` : 'Textora'
  }, [title])

  return (
    <AppShell
      accountStatus={
        session.isPending ? 'checking' : signedIn ? 'signed-in' : 'signed-out'
      }
    >
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/status" element={<ServiceStatus api={api} />} />
        <Route
          path="/register"
          element={
            signedIn ? (
              <Navigate to="/account" replace />
            ) : (
              <AuthPage
                key="register"
                mode="register"
                api={api}
                onSignIn={saveSession}
              />
            )
          }
        />
        <Route
          path="/sign-in"
          element={
            signedIn ? (
              <Navigate to={requestedDocumentPage} replace />
            ) : (
              <AuthPage
                key="sign-in"
                mode="sign-in"
                api={api}
                onSignIn={saveSession}
              />
            )
          }
        />
        <Route
          path="/account"
          element={<AccountPage session={session} onSignOut={signOut} />}
        />
        <Route
          path="/documents"
          element={
            ownerId ? (
              <DocumentLibrary key={ownerId} api={api} ownerId={ownerId} />
            ) : (
              documentAccess
            )
          }
        />
        <Route
          path="/documents/new"
          element={
            ownerId ? (
              <UploadPage key={ownerId} api={api} ownerId={ownerId} />
            ) : (
              documentAccess
            )
          }
        />
        <Route
          path="/documents/:id"
          element={
            ownerId ? (
              <DocumentDetails key={ownerId} api={api} ownerId={ownerId} />
            ) : (
              documentAccess
            )
          }
        />
        <Route path="*" element={<NotFound />} />
      </Routes>
    </AppShell>
  )
}

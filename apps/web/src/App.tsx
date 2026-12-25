import { lazy, Suspense, useEffect, useRef } from 'react'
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
  Outlet,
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

const AnalysisHistory = lazy(() =>
  import('./AnalysisPages').then(({ AnalysisHistory }) => ({
    default: AnalysisHistory,
  })),
)
const AnalysisProgress = lazy(() =>
  import('./AnalysisPages').then(({ AnalysisProgress }) => ({
    default: AnalysisProgress,
  })),
)
const AnalysisReport = lazy(() =>
  import('./AnalysisPages').then(({ AnalysisReport }) => ({
    default: AnalysisReport,
  })),
)
const NewAnalysis = lazy(() =>
  import('./NewAnalysis').then(({ NewAnalysis }) => ({ default: NewAnalysis })),
)
const Reanalysis = lazy(() =>
  import('./NewAnalysis').then(({ Reanalysis }) => ({ default: Reanalysis })),
)
const BatchAnalysis = lazy(() =>
  import('./BatchAnalysis').then(({ BatchAnalysis }) => ({
    default: BatchAnalysis,
  })),
)
const RecentAnalysisBatches = lazy(() =>
  import('./BatchAnalysis').then(({ RecentAnalysisBatches }) => ({
    default: RecentAnalysisBatches,
  })),
)
const BatchProgress = lazy(() =>
  import('./BatchAnalysis').then(({ BatchProgress }) => ({
    default: BatchProgress,
  })),
)
const Dashboard = lazy(() =>
  import('./Dashboard').then(({ Dashboard }) => ({ default: Dashboard })),
)
const AdminHealth = lazy(() =>
  import('./AdminHealth').then(({ AdminHealth }) => ({ default: AdminHealth })),
)
const SharedReportPage = lazy(() =>
  import('./ReportSharing').then(({ SharedReportPage }) => ({
    default: SharedReportPage,
  })),
)
const PasswordReset = lazy(() =>
  import('./PasswordReset').then(({ PasswordReset }) => ({
    default: PasswordReset,
  })),
)

const sessionKey = ['account-session']
const pageTitles = {
  '/': '',
  '/status': 'Service status',
  '/register': 'Create an account',
  '/sign-in': 'Sign in',
  '/account': 'Account',
  '/reset-password': 'Reset password',
  '/shared-report': 'Shared similarity report',
  '/dashboard': 'Dashboard',
  '/admin': 'Administration health',
  '/documents': 'Document library',
  '/documents/new': 'Add a document',
  '/documents/:id': 'Document details',
  '/documents/:id/versions/:versionId': 'Document version',
  '/analysis': 'Analyses',
  '/analysis/new': 'New analysis',
  '/analysis/batch': 'Batch analysis',
  '/analysis/batches': 'Recent batches',
  '/analysis/batches/:batchId': 'Batch progress',
  '/analysis/:jobId': 'Analysis progress',
  '/analysis/:jobId/report': 'Similarity report',
  '/analysis/:jobId/reanalyze': 'Run a new analysis',
}

function returnToWorkspace(value: unknown) {
  if (typeof value !== 'string') return '/account'
  if (value === '/dashboard' || value === '/admin') return value
  const documentsPage = /^\/documents(?:\/(?:new|[a-f0-9-]{36}))?$/iu
  const documentVersion =
    /^\/documents\/[a-f0-9-]{36}\/versions\/[a-f0-9-]{36}$/iu
  const analysisPage =
    /^\/analysis(?:\/[a-f0-9-]{36}(?:\/(?:report|reanalyze))?)?$/iu
  const newAnalysis =
    /^\/analysis\/new(?:\?documentId=[a-f0-9-]{36}(?:&versionId=[a-f0-9-]{36})?)?$/iu
  const batchPage = /^\/analysis\/(?:batch|batches(?:\/[a-f0-9-]{36})?)$/iu
  const documentHistory =
    /^\/analysis\?documentId=[a-f0-9-]{36}(?:&versionId=[a-f0-9-]{36})?$/iu
  return [
    documentsPage,
    documentVersion,
    analysisPage,
    newAnalysis,
    batchPage,
    documentHistory,
  ].some((path) => path.test(value))
    ? value
    : '/account'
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
  const { pathname, search, state } = useLocation()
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
  const deletionPending = signedIn && session.data?.deletionPending === true
  const ownerId = signedIn && !deletionPending ? session.data?.id : undefined
  const adminId = session.data?.admin === true ? ownerId : undefined
  const requestedWorkspacePage = returnToWorkspace(state?.documentPage)
  const workspace =
    pathname === '/admin'
      ? 'Administration health'
      : pathname === '/dashboard'
        ? 'Dashboard'
        : pathname.startsWith('/analysis')
          ? 'Analyses'
          : 'Documents'
  const documentAccess = deletionPending ? (
    <Navigate to="/account" replace />
  ) : session.isPending ? (
    <ContentPage
      title={workspace}
      description="Checking access to your private workspace."
    >
      <p role="status">Checking your session…</p>
    </ContentPage>
  ) : session.isError ? (
    <ContentPage
      title={workspace}
      description="Your session could not be checked."
    >
      <Button onClick={() => void session.refetch()}>
        Retry session check
      </Button>
    </ContentPage>
  ) : (
    <Navigate
      to="/sign-in"
      replace
      state={{ documentPage: pathname + search }}
    />
  )
  const previousOwner = useRef(ownerId)

  useEffect(() => {
    const previous = previousOwner.current
    previousOwner.current = ownerId
    if (previous && previous !== ownerId) {
      queryClient.removeQueries({ queryKey: ['documents', previous] })
      queryClient.removeQueries({ queryKey: ['analysis', previous] })
      queryClient.removeQueries({ queryKey: ['dashboard', previous] })
      queryClient.removeQueries({ queryKey: ['account', previous] })
    }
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
      admin={Boolean(adminId)}
      accountStatus={
        session.isPending ? 'checking' : signedIn ? 'signed-in' : 'signed-out'
      }
    >
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/status" element={<ServiceStatus api={api} />} />
        <Route
          path="/admin"
          element={
            adminId ? (
              <Suspense fallback={<p role="status">Loading administration…</p>}>
                <AdminHealth
                  key={adminId}
                  api={api}
                  accountId={adminId}
                  onAccessChanged={() => void session.refetch()}
                />
              </Suspense>
            ) : ownerId ? (
              <ContentPage title="Administration health">
                <p>Administrator access is required.</p>
              </ContentPage>
            ) : (
              documentAccess
            )
          }
        />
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
              <Navigate
                to={deletionPending ? '/account' : requestedWorkspacePage}
                replace
              />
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
          element={
            <AccountPage
              api={api}
              session={session}
              onSignOut={signOut}
              onSessionEnded={() => saveSession(null)}
            />
          }
        />
        <Route
          path="/reset-password"
          element={
            signedIn ? (
              <Navigate to="/account" replace />
            ) : (
              <Suspense fallback={<p role="status">Loading password reset…</p>}>
                <PasswordReset api={api} />
              </Suspense>
            )
          }
        />
        <Route
          path="/shared-report"
          element={
            <Suspense fallback={<p role="status">Loading shared report…</p>}>
              <SharedReportPage api={api} />
            </Suspense>
          }
        />
        <Route
          path="/dashboard"
          element={
            ownerId ? (
              <Suspense fallback={<p role="status">Loading dashboard…</p>}>
                <Dashboard key={ownerId} api={api} ownerId={ownerId} />
              </Suspense>
            ) : (
              documentAccess
            )
          }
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
        <Route
          path="/documents/:id/versions/:versionId"
          element={
            ownerId ? (
              <DocumentDetails key={ownerId} api={api} ownerId={ownerId} />
            ) : (
              documentAccess
            )
          }
        />
        <Route
          element={
            <Suspense fallback={<p role="status">Loading analysis page…</p>}>
              <Outlet />
            </Suspense>
          }
        >
          <Route
            path="/analysis"
            element={
              ownerId ? (
                <AnalysisHistory
                  key={ownerId + search}
                  api={api}
                  ownerId={ownerId}
                />
              ) : (
                documentAccess
              )
            }
          />
          <Route
            path="/analysis/batch"
            element={
              ownerId ? (
                <BatchAnalysis key={ownerId} api={api} ownerId={ownerId} />
              ) : (
                documentAccess
              )
            }
          />
          <Route
            path="/analysis/batches"
            element={
              ownerId ? (
                <RecentAnalysisBatches
                  key={ownerId}
                  api={api}
                  ownerId={ownerId}
                />
              ) : (
                documentAccess
              )
            }
          />
          <Route
            path="/analysis/batches/:batchId"
            element={
              ownerId ? (
                <BatchProgress
                  key={ownerId + pathname}
                  api={api}
                  ownerId={ownerId}
                />
              ) : (
                documentAccess
              )
            }
          />
          <Route
            path="/analysis/:jobId/reanalyze"
            element={
              ownerId ? (
                <Reanalysis
                  key={ownerId + pathname}
                  api={api}
                  ownerId={ownerId}
                />
              ) : (
                documentAccess
              )
            }
          />
          <Route
            path="/analysis/new"
            element={
              ownerId ? (
                <NewAnalysis
                  key={ownerId + search}
                  api={api}
                  ownerId={ownerId}
                />
              ) : (
                documentAccess
              )
            }
          />
          <Route
            path="/analysis/:jobId"
            element={
              ownerId ? (
                <AnalysisProgress
                  key={ownerId + pathname}
                  api={api}
                  ownerId={ownerId}
                />
              ) : (
                documentAccess
              )
            }
          />
          <Route
            path="/analysis/:jobId/report"
            element={
              ownerId ? (
                <AnalysisReport
                  key={ownerId + pathname}
                  api={api}
                  ownerId={ownerId}
                />
              ) : (
                documentAccess
              )
            }
          />
        </Route>
        <Route path="*" element={<NotFound />} />
      </Routes>
    </AppShell>
  )
}

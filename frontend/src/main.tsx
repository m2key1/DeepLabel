import { StrictMode, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserRouter, Navigate, RouterProvider, useParams } from 'react-router-dom'
import './index.css'
import '@fontsource-variable/jetbrains-mono'
// Plex Sans for the chrome, Plex Mono for every figure, Spectral for the names of things;
// only the weights used.
import '@fontsource/ibm-plex-sans/400.css'
import '@fontsource/ibm-plex-sans/500.css'
import '@fontsource/ibm-plex-sans/600.css'
import '@fontsource/ibm-plex-mono/400.css'
import '@fontsource/ibm-plex-mono/500.css'
import '@fontsource/spectral/500.css'
import '@fontsource/spectral/600.css'
import { AuthProvider } from './auth'
import { SettingsProvider } from './settings'
import { CommandsProvider } from './commands'
import { PresenceProvider } from './presence'
import { initTheme } from './components/ThemeToggle'
import { Shell } from './components/NavBar'
import { JobsPage } from './pages/JobsPage'
import { QueuePage } from './pages/QueuePage'
import { SearchPage } from './pages/SearchPage'
import { HistoryPage } from './pages/HistoryPage'
import { NewJobPage } from './pages/NewJobPage'
import { JobDetailPage } from './pages/JobDetailPage'
import { LayoutTemplatesPage } from './pages/LayoutTemplatesPage'
import { PageViewerPage } from './pages/PageViewerPage'
import { TileEditorPage } from './pages/TileEditorPage'
import { AdminPage } from './pages/AdminPage'
import { OwnProfileRedirect, ProfilePage } from './pages/ProfilePage'
import { ModelsPage } from './pages/ModelsPage'
import { TryPage } from './pages/TryPage'
import { ModelPage, RunPage } from './pages/ModelPage'
import { TrainingNewPage } from './pages/TrainingNewPage'
import { EvaluationPage } from './pages/EvaluationPage'
import { EvaluationsPage } from './pages/EvaluationsPage'
import { AugmentationsPage } from './pages/AugmentationsPage'
import { ConventionsPage } from './pages/ConventionsPage'
import { DatasetSettingsPage } from './pages/DatasetSettingsPage'
import { EntitiesPage } from './pages/EntitiesPage'
import { TranscriptPage } from './pages/TranscriptPage'
import { NotFoundPage, RouteError } from './pages/NotFoundPage'
import { SetPasswordPage } from './pages/SetPasswordPage'
import { SignInPage } from './pages/SignInPage'
import { SignUpPage } from './pages/SignUpPage'

function DatasetRedirect() {
  const { id } = useParams()
  return <Navigate to={`/jobs/${id}`} replace />
}

initTheme()

const router = createBrowserRouter([
  {
    element: <Shell />,
    children: [
      {
        // Pathless, so a page that throws is caught here and drawn inside the shell.
        errorElement: <RouteError />,
        children: [
          { path: '/', element: <JobsPage /> },
          { path: '/queue', element: <QueuePage /> },
          { path: '/search', element: <SearchPage /> },
          { path: '/new', element: <NewJobPage /> },
          { path: '/admin', element: <AdminPage /> },
          // The page was called Users before it grew the instance-wide settings.
          { path: '/users', element: <Navigate to="/admin" replace /> },
          // Settings became tabs on your own profile; old links land on the matching tab.
          { path: '/settings', element: <OwnProfileRedirect /> },
          { path: '/profile', element: <OwnProfileRedirect /> },
          { path: '/people/:username', element: <ProfilePage /> },
          { path: '/models', element: <ModelsPage /> },
          { path: '/try', element: <TryPage /> },
          { path: '/models/train', element: <TrainingNewPage /> },
          { path: '/models/runs/:id', element: <RunPage /> },
          { path: '/models/evaluations', element: <EvaluationsPage /> },
          { path: '/models/:id', element: <ModelPage /> },
          { path: '/evaluations/:id', element: <EvaluationPage /> },
          { path: '/augmentations', element: <AugmentationsPage /> },
          { path: '/conventions', element: <ConventionsPage /> },
          { path: '/templates', element: <LayoutTemplatesPage /> },
          { path: '/jobs/:id', element: <JobDetailPage /> },
          { path: '/jobs/:id/settings', element: <DatasetSettingsPage /> },
          { path: '/jobs/:id/transcript', element: <TranscriptPage /> },
          { path: '/jobs/:id/entities', element: <EntitiesPage /> },
          { path: '/jobs/:id/history', element: <HistoryPage /> },
          // The Corpus tab was folded into the dataset's menus; old links land on the dataset.
          { path: '/jobs/:id/corpus', element: <DatasetRedirect /> },
          { path: '/jobs/:id/pages/:pageId', element: <PageViewerPage /> },
          { path: '/jobs/:id/tiles/:pageId', element: <TileEditorPage /> },
          { path: '*', element: <NotFoundPage /> },
        ],
      },
    ],
  },
])

// The pages for getting in stand alone: everything else asks who is signed in first.
const STANDALONE: Record<string, ComponentType> = {
  '/sign-in': SignInPage, '/sign-up': SignUpPage, '/set-password': SetPasswordPage,
}
const Standalone = STANDALONE[window.location.pathname]

const page = Standalone ? <Standalone /> : (
  <AuthProvider>
    <SettingsProvider>
      <CommandsProvider>
        <PresenceProvider>
          <RouterProvider router={router} />
        </PresenceProvider>
      </CommandsProvider>
    </SettingsProvider>
  </AuthProvider>
)

createRoot(document.getElementById('root')!).render(<StrictMode>{page}</StrictMode>)

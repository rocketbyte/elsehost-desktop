import { Component, type ReactNode } from 'react'
import { useStore } from './lib/store'
import { Sidebar, StatusBar, TitleBar, Toasts } from './components/shell'
import { Dialogs } from './views/dialogs'
import { ContainersView, HostDetail, HostsView } from './views/hosts'
import { ProjectDetail, ProjectsView } from './views/projects'
import { SettingsView } from './views/settings'

function Content() {
  const route = useStore((s) => s.route)
  switch (route.view) {
    case 'projects':
      return <ProjectsView />
    case 'project':
      return <ProjectDetail id={route.id} />
    case 'hosts':
      return <HostsView />
    case 'host':
      return <HostDetail id={route.id} />
    case 'containers':
      return <ContainersView />
    case 'settings':
      return <SettingsView />
  }
}

/** Keeps a rendering bug in one view from blanking the whole window. */
class ErrorBoundary extends Component<{ children: ReactNode; resetKey: string }, { error?: Error }> {
  state: { error?: Error } = {}
  static getDerivedStateFromError(error: Error) {
    return { error }
  }
  componentDidUpdate(previous: { resetKey: string }) {
    if (previous.resetKey !== this.props.resetKey && this.state.error) this.setState({ error: undefined })
  }
  render() {
    if (this.state.error) {
      return (
        <div className="page">
          <div className="banner error">
            <div className="text">
              <strong>This page hit a problem.</strong>
              {this.state.error.message}
            </div>
          </div>
        </div>
      )
    }
    return this.props.children
  }
}

export function App() {
  const routeKey = useStore((s) => JSON.stringify(s.route))
  return (
    <div className="app">
      <TitleBar />
      <div className="body">
        <Sidebar />
        <main className="content">
          <ErrorBoundary resetKey={routeKey}>
            <Content />
          </ErrorBoundary>
        </main>
      </div>
      <StatusBar />
      <Dialogs />
      <Toasts />
    </div>
  )
}

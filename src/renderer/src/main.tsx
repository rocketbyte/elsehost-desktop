import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { initStore } from './lib/store'
// Only the weight and script the wordmark uses (about 20 KB).
import '@fontsource/space-grotesk/latin-600.css'
import './styles.css'

document.documentElement.classList.add(`platform-${window.elsehost.platform}`)

void initStore().then(() => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>
  )
})

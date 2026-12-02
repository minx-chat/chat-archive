import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'

const root = document.getElementById('root')
if (root)
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  const registerOfflineViewer = () => {
    const script = new URL(import.meta.env.BASE_URL + 'sw.js', document.baseURI)
    void navigator.serviceWorker.register(script).catch(() => {
      // Reading a local file still works when the browser disallows offline caching.
    })
  }
  if (document.readyState === 'complete') registerOfflineViewer()
  else window.addEventListener('load', registerOfflineViewer, { once: true })
}

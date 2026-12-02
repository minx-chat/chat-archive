import { createRoot } from 'react-dom/client'
import App from './App'
import './styles.css'
import type { ComponentProps } from 'react'

export function mountArchiveViewer(element: HTMLElement, props: ComponentProps<typeof App>) {
  const root = createRoot(element)
  root.render(<App {...props} />)
  return () => root.unmount()
}


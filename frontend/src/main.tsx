import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router'

import { App } from '@/app'
import { AppErrorBoundary } from '@/components/layout/app-error-boundary'
import { AuthProvider } from '@/features/auth/auth-context'
import { installRecordJumpGuard } from '@/lib/record-navigation'
import '@/styles/tailwind.css'

const container = document.getElementById('root')
if (!container) throw new Error('React root element was not found.')

installRecordJumpGuard()

createRoot(container).render(
  <StrictMode>
    <AppErrorBoundary>
      <BrowserRouter basename={import.meta.env.BASE_URL}>
        <AuthProvider>
          <App />
        </AuthProvider>
      </BrowserRouter>
    </AppErrorBoundary>
  </StrictMode>,
)

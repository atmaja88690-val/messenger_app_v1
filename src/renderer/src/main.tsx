import './assets/main.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import { router } from './config/router'
// Registrasi listener notifikasi (level-modul, lihat notification.service.ts).
// Diimpor di sini supaya aktif sejak app boot, terlepas dari status login.
import './services/notification.service'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 1000 * 30,
      retry: 1,
      refetchOnWindowFocus: false
    }
  }
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>
)

// OTA-WEB: hanya aktif di versi web; langsung kembali di EXE/APK/iOS.
import { mulaiOtaWeb } from './services/ota-web'
mulaiOtaWeb()

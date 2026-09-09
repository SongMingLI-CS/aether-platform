/// <reference types="vite/client" />

interface AetherNavigatePayload {
  kind: string
  atomId?: number
}

interface Window {
  aether?: {
    backendUrl?: string
    getOpenAtLogin?: () => Promise<boolean>
    setOpenAtLogin?: (open: boolean) => Promise<boolean>
    onNavigate?: (cb: (payload: AetherNavigatePayload) => void) => () => void
  }
}


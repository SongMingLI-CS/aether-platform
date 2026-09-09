const { contextBridge, ipcRenderer } = require('electron')

const IPC_CHANNELS = {
  navigate: 'aether:navigate',
  setOpenAtLogin: 'aether:set-open-at-login',
  getOpenAtLogin: 'aether:get-open-at-login',
}

// Minimal, safe bridge: expose only what the renderer genuinely needs.
contextBridge.exposeInMainWorld('aether', {
  backendUrl: process.env.AETHER_BACKEND_URL || 'http://localhost:8080',
  setOpenAtLogin: (open) => ipcRenderer.invoke(IPC_CHANNELS.setOpenAtLogin, open),
  getOpenAtLogin: () => ipcRenderer.invoke(IPC_CHANNELS.getOpenAtLogin),
  onNavigate: (callback) => {
    const listener = (_event, payload) => callback(payload)
    ipcRenderer.on(IPC_CHANNELS.navigate, listener)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.navigate, listener)
  },
})

const { app, BrowserWindow, Notification, Menu, Tray, ipcMain } = require('electron')
const path = require('node:path')

const BACKEND_URL = process.env.AETHER_BACKEND_URL || 'http://localhost:8080'
const DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL || ''

const IPC_CHANNELS = {
  navigate: 'aether:navigate',
  setOpenAtLogin: 'aether:set-open-at-login',
  getOpenAtLogin: 'aether:get-open-at-login',
}

let mainWindow = null
let tray = null
let isQuitting = false
const seenConnectionIds = new Set()

function iconPath() {
  return path.join(__dirname, '..', 'build', 'icon.png')
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1100,
    height: 760,
    title: 'Aether Platform',
    icon: iconPath(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  })

  if (DEV_SERVER_URL) {
    mainWindow.loadURL(DEV_SERVER_URL)
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'))
  }

  // Close-to-tray: hide instead of exiting unless the user explicitly quits.
  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault()
      mainWindow.hide()
    }
  })

  mainWindow.on('closed', () => {
    mainWindow = null
  })
}

function showMainWindow(hash) {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow()
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
  if (hash === '#connections') {
    mainWindow.webContents.send(IPC_CHANNELS.navigate, { kind: 'connections' })
  } else if (hash && /^#atom-(\d+)$/.test(hash)) {
    mainWindow.webContents.send(IPC_CHANNELS.navigate, {
      kind: 'atom',
      atomId: Number(hash.replace('#atom-', '')),
    })
  }
}

function createTray() {
  tray = new Tray(iconPath())
  tray.setToolTip('Aether Platform')
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '显示主窗口', click: () => showMainWindow() },
      { label: '查看待确认连接', click: () => showMainWindow('#connections') },
      { type: 'separator' },
      {
        label: '开机自启',
        type: 'checkbox',
        checked: app.getLoginItemSettings().openAtLogin,
        click: (item) => app.setLoginItemSettings({ openAtLogin: item.checked }),
      },
      { type: 'separator' },
      { label: '退出', click: () => { isQuitting = true; app.quit() } },
    ]),
  )
  tray.on('click', () => showMainWindow())
}

// Minimal desktop notification: "新笔记 → 旧笔记 → 相似度" (Epic 3) with
// click-through to the source atom and in-session dedup.
function showNotification(connection) {
  if (!Notification.isSupported()) return
  if (seenConnectionIds.has(connection.id)) return
  seenConnectionIds.add(connection.id)
  const pct = ((connection.similarity || 0) * 100).toFixed(1)
  const head = (s) => (s || '').replace(/\s+/g, ' ').slice(0, 30)
  const n = new Notification({
    title: '发现新的知识连接',
    body: `${head(connection.sourceText)} → ${head(connection.targetText)}（${pct}%）`,
  })
  n.on('click', () => {
    showMainWindow(`#atom-${connection.sourceAtomId}`)
    n.close()
  })
  n.show()
  // Keep the tray "N 条待确认连接" tooltip honest as new connections arrive.
  refreshPendingCount()
}

async function refreshPendingCount() {
  try {
    const res = await fetch(`${BACKEND_URL}/api/v1/connections?status=PENDING&size=1`)
    const json = await res.json()
    const total = json?.data?.totalElements ?? 0
    if (tray) {
      tray.setToolTip(total > 0 ? `Aether：${total} 条待确认连接` : 'Aether Platform')
    }
  } catch {
    // Backend not reachable - keep the default tooltip.
  }
}

// Minimal SSE frame parser: split events on blank lines, then event:/data:.
function processSseChunk(buffer) {
  const parts = buffer.split(/\r?\n\r?\n/)
  const remainder = parts.pop() || ''
  for (const part of parts) {
    let eventName = 'message'
    let data = ''
    for (const line of part.split(/\r?\n/)) {
      if (line.startsWith('event:')) eventName = line.slice(6).trim()
      else if (line.startsWith('data:')) data += line.slice(5).trim()
    }
    if (eventName === 'connection-discovered' && data) {
      try {
        showNotification(JSON.parse(data))
      } catch (err) {
        console.error('Bad SSE payload:', err)
      }
    }
  }
  return remainder
}

async function subscribeToConnections() {
  const url = `${BACKEND_URL}/api/v1/connections/stream`
  try {
    const res = await fetch(url, { headers: { Accept: 'text/event-stream' } })
    if (!res.ok || !res.body) throw new Error(`SSE status ${res.status}`)
    refreshPendingCount()
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      buffer = processSseChunk(buffer)
    }
  } catch (err) {
    console.error('SSE stream error:', err.message)
  } finally {
    // Reconnect after a short back-off (stream ended or backend unreachable).
    setTimeout(subscribeToConnections, 5000)
  }
}

app.whenReady().then(() => {
  const gotLock = app.requestSingleInstanceLock()
  if (!gotLock) {
    app.quit()
    return
  }

  ipcMain.handle(IPC_CHANNELS.getOpenAtLogin, () => app.getLoginItemSettings().openAtLogin)
  ipcMain.handle(IPC_CHANNELS.setOpenAtLogin, (_event, open) => {
    app.setLoginItemSettings({ openAtLogin: Boolean(open) })
    return app.getLoginItemSettings().openAtLogin
  })

  createWindow()
  createTray()
  subscribeToConnections()

  app.on('second-instance', () => showMainWindow())
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('before-quit', () => {
  isQuitting = true
})

// Tray resident: never quit when windows are closed; exit only via tray/quit.
app.on('window-all-closed', () => {
  /* keep running in the tray on every platform */
})

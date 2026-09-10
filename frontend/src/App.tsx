import { useCallback, useEffect, useState } from 'react'
import './App.css'
import { getPing } from './api'
import AtomsView from './components/AtomsView'
import ConnectionsView from './components/ConnectionsView'

type BackendState = 'loading' | 'online' | 'offline'
type Tab = 'atoms' | 'connections'

export default function App() {
  const [state, setState] = useState<BackendState>('loading')
  const [ping, setPing] = useState<string | null>(null)
  const [tab, setTab] = useState<Tab>('atoms')
  const [focusAtomId, setFocusAtomId] = useState<number | null>(null)
  const [autoOpen, setAutoOpen] = useState(false)
  const hasDesktopBridge = typeof window.aether !== 'undefined' && !!window.aether

  useEffect(() => {
    if (!hasDesktopBridge) return
    window.aether?.getOpenAtLogin?.().then(setAutoOpen).catch(() => setAutoOpen(false))
  }, [hasDesktopBridge])

  // Liveness probe. Uses the shared API client so the Electron shell (file://)
  // talks to window.aether.backendUrl instead of a relative URL that would
  // resolve to the local filesystem.
  const checkBackend = useCallback(() => {
    setState('loading')
    getPing()
      .then((info) => {
        setPing(info.version ? `${info.status} (v${info.version})` : info.status)
        setState('online')
      })
      .catch(() => {
        setPing(null)
        setState('offline')
      })
  }, [])

  useEffect(() => {
    checkBackend()
  }, [checkBackend])

  // Hash routing (#atom-<id> / #connections) plus Electron deep links.
  useEffect(() => {
    const applyHash = () => {
      const match = /^#atom-(\d+)$/.exec(window.location.hash)
      if (match) {
        setTab('atoms')
        setFocusAtomId(Number(match[1]))
      } else if (window.location.hash === '#connections') {
        setTab('connections')
      }
    }
    applyHash()
    window.addEventListener('hashchange', applyHash)

    // Electron main process navigation (notification/tray clicks, M7-T3/T4).
    const unsubscribe = window.aether?.onNavigate?.((payload) => {
      if (payload.kind === 'atom') {
        setTab('atoms')
        setFocusAtomId(payload.atomId ?? null)
      } else if (payload.kind === 'connections') {
        setTab('connections')
      }
    })
    return () => {
      window.removeEventListener('hashchange', applyHash)
      unsubscribe?.()
    }
  }, [])

  return (
    <main className="app">
      <header className="top">
        <div>
          <h1>Aether Platform</h1>
          <p className="subtitle">本地优先 · 知识原子 · 主动连接发现</p>
        </div>
        {hasDesktopBridge && (
          <label className="status" style={{ marginRight: 14, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={autoOpen}
              onChange={(e) => {
                const next = e.target.checked
                setAutoOpen(next)
                window.aether?.setOpenAtLogin?.(next)
              }}
            />
            开机自启
          </label>
        )}
        <div className="status" aria-live="polite">
          <span className={state === 'online' ? 'dot ok' : state === 'loading' ? 'dot pending' : 'dot bad'} />
          <span>
            {state === 'loading' && '检测中…'}
            {state === 'online' && `后端在线：${ping}`}
            {state === 'offline' && '后端不可达（请确认 8080 端口服务已启动）'}
          </span>
          {state === 'offline' && (
            <button className="btn" style={{ marginLeft: 10 }} onClick={checkBackend}>
              重试
            </button>
          )}
        </div>
      </header>

      <nav className="tabs">
        <button className={tab === 'atoms' ? 'active' : ''} onClick={() => setTab('atoms')}>
          知识原子
        </button>
        <button className={tab === 'connections' ? 'active' : ''} onClick={() => setTab('connections')}>
          连接发现
        </button>
      </nav>

      {tab === 'atoms' ? (
        <AtomsView focusAtomId={focusAtomId} onFocusHandled={() => setFocusAtomId(null)} />
      ) : (
        <ConnectionsView />
      )}
    </main>
  )
}

import { useEffect, useState, useSyncExternalStore } from 'react'
import './App.css'
import AtomsView from './components/AtomsView'
import { useAtomComposer } from './components/useAtomComposer'
import ConnectionsView from './components/ConnectionsView'
import SettingsPanel from './components/SettingsPanel'
import ShortcutsPanel from './components/ShortcutsPanel'
import CommandPalette from './components/CommandPalette'
import SyncStatus from './components/SyncStatus'
import WindowControls from './components/WindowControls'
import { ComposeIcon, GearIcon, KeyboardIcon, LinkIcon, MoonIcon, NetworkIcon, NoteIcon, SearchIcon, SunIcon } from './components/Icons'
import { useSettings } from './settings'
import { isMacPlatform } from './platform'
import { existingIdRestriction, startSync, subscribe } from './sync'
import { ApiError, browserOffline } from './transport'
import { pingBackend } from './api'

type BackendState = 'loading' | 'online' | 'offline'
type Tab = 'atoms' | 'connections' | 'graph'

type GraphModule = typeof import('./components/GraphView')
let graphModule: Promise<GraphModule> | undefined
let graphFailures = 0

// Some browsers cache rejected imports for the lifetime of the document.
// Only change the URL on an explicit retry, keeping the same build and origin.
function fetchGraph(): Promise<GraphModule> {
  const file = graphFailures > 0 && document.querySelector<HTMLMetaElement>('meta[name="aether-graph"]')?.content
  if (file && /^assets\/GraphView-[\w-]+\.js$/.test(file)) {
    const url = new URL(file, window.location.href)
    url.searchParams.set('retry', String(graphFailures))
    return import(/* @vite-ignore */ url.href)
  }
  return import('./components/GraphView')
}

function loadGraphView() {
  // Only the separate, opt-in offline build ships a cached graph chunk.
  if (!graphModule && (!browserOffline() || import.meta.env.MODE === 'offline')) {
    graphModule = fetchGraph().catch(error => {
      graphModule = undefined
      graphFailures++
      throw error
    })
  }
  return graphModule
}

function GraphPanel({ readOnly }: { readOnly: boolean }) {
  const { t } = useSettings()
  const [View, setView] = useState<GraphModule['default'] | null>(null)
  const [failed, setFailed] = useState<'offline' | 'download' | null>(null)
  useEffect(() => {
    if (failed) return
    const pending = loadGraphView()
    if (!pending) {
      setFailed('offline')
      return
    }
    let active = true
    void pending.then(module => {
      if (active) setView(() => module.default)
    }).catch(() => { if (active) setFailed('download') })
    return () => { active = false }
  }, [failed])
  if (View) return <View readOnly={readOnly} />
  if (!failed) return <div className="card" role="status">{t('common.loading')}</div>
  return <div className="card" role="alert">
    {t(failed === 'offline' ? 'graph.offline' : 'graph.loadError')}{' '}
    <button className="btn" onClick={() => setFailed(null)}>{t('atoms.retryConnections')}</button>
  </div>
}

export default function App() {
  const [state, setState] = useState<BackendState>('loading')
  const [ping, setPing] = useState<string | null>(null)
  const [tab, setTab] = useState<Tab>('atoms')
  const [selectedId, setSelectedId] = useState<number>()
  const composer = useAtomComposer()
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const { resolvedTheme, toggleTheme, settings, t } = useSettings()
  const restriction = useSyncExternalStore(subscribe, existingIdRestriction)
  const readOnly = restriction !== null
  const notice = restriction === 'changed' ? t('sync.return') : restriction && {
    unscoped: {
      zh: '当前窗口无法核对知识库，已有笔记和连接只读。请启用本地存储后重新打开页面。',
      en: 'Existing notes and connections are read-only. Enable local storage and reopen this page to verify the library.',
    },
    storage: {
      zh: '本地存储暂不可用，已有笔记和连接只读。请恢复存储后刷新。',
      en: 'Existing notes and connections are read-only. Restore local storage and refresh this page.',
    },
  }[restriction][settings.language]
  const isMac = isMacPlatform()
  const isDesktop = typeof window !== 'undefined' && !!window.aether
  const shortcutSettings = isMac ? '⌘,' : 'Ctrl+,'
  const shortcutTheme = isMac ? '⇧⌘D' : 'Ctrl+Shift+D'

  useEffect(() => {
    let generation = 0
    let pending = false
    let failures = 0
    let retryAt = 0
    let timer: number | undefined
    let syncInterrupted = false
    const offline = () => {
      if (!browserOffline()) return
      window.clearTimeout(timer)
      generation++
      pending = false
      setState('offline')
    }
    const check = () => {
      if (browserOffline()) return offline()
      if (pending || document.visibilityState === 'hidden') return
      window.clearTimeout(timer)
      if (retryAt > Date.now()) {
        timer = window.setTimeout(check, retryAt - Date.now())
        return
      }
      pending = true
      const request = ++generation
      void pingBackend().then(data => {
        if (generation !== request) return
        pending = false
        failures = 0
        setPing(data.status)
        setState('online')
      }).catch(error => {
        if (generation !== request) return
        pending = false
        setState('offline')
        retryAt = error instanceof ApiError ? error.retryAt ?? 0 : 0
        failures = Math.min(failures + 1, 6)
        const delay = Math.min(120000, 5000 * 2 ** (failures - 1))
        timer = window.setTimeout(check, Math.max(delay, retryAt - Date.now()))
      })
    }
    // A local service can restart without a browser network transition. A sync
    // recovery is a reason to probe, never evidence that ping itself succeeded.
    const unsubscribe = subscribe(({ status }) => {
      if (status === 'offline' || status === 'error') {
        if (status === 'offline' && !syncInterrupted && !failures) check()
        syncInterrupted = true
      } else if (status === 'idle' && syncInterrupted) {
        syncInterrupted = false
        if (failures) check()
      }
    })
    const resume = () => { if (document.visibilityState === 'visible') check() }
    check()
    window.addEventListener('online', check)
    window.addEventListener('offline', offline)
    document.addEventListener('visibilitychange', resume)
    return () => {
      window.clearTimeout(timer)
      generation++
      unsubscribe()
      window.removeEventListener('online', check)
      window.removeEventListener('offline', offline)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [])

  useEffect(() => {
    startSync()
  }, [])

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.isComposing || e.defaultPrevented || document.querySelector('dialog[open]')) return
      const el = e.target as HTMLElement | null
      if (
        el &&
        (el.tagName === 'INPUT' ||
          el.tagName === 'TEXTAREA' ||
          el.tagName === 'SELECT' ||
          el.isContentEditable)
      ) {
        return
      }
      const mod = isMac ? e.metaKey : e.ctrlKey
      if (!mod) return
      const key = e.key.toLowerCase()
      if (key === 'k') {
        e.preventDefault()
        setPaletteOpen((v) => !v)
      } else if (key === ',') {
        e.preventDefault()
        setSettingsOpen((v) => !v)
      } else if (key === 'd' && e.shiftKey) {
        e.preventDefault()
        toggleTheme()
      } else if (key === '/' || key === '?') {
        e.preventDefault()
        setShortcutsOpen((v) => !v)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isMac, toggleTheme])

  useEffect(() => {
    if (!window.aether?.onMenu) return
    return window.aether.onMenu((action) => {
      if (document.querySelector('dialog[open]')) return
      if (action === 'open-settings') setSettingsOpen(true)
      else if (action === 'toggle-theme') toggleTheme()
      else if (action === 'open-shortcuts') setShortcutsOpen(true)
      else if (action === 'open-palette') setPaletteOpen(true)
    })
  }, [toggleTheme])

  const statusText =
    state === 'loading'
      ? t('app.status.checking')
      : state === 'online'
        ? t('app.status.online', { status: ping ?? '' })
        : t('app.status.offline')

  const themeToggleLabel = resolvedTheme === 'dark' ? t('app.theme.toLight') : t('app.theme.toDark')

  function switchTab(next: Tab, atomId?: number) {
    setSelectedId(atomId)
    setTab(next)
  }

  function focusEditor() {
    switchTab('atoms')
    requestAnimationFrame(() => window.dispatchEvent(new CustomEvent('aether:focus-composer')))
  }

  const sections = [
    { id: 'atoms', icon: NoteIcon, label: t('app.tab.atoms') },
    { id: 'connections', icon: LinkIcon, label: t('app.tab.connections') },
    { id: 'graph', icon: NetworkIcon, label: t('app.tab.graph') },
  ] as const

  return (
    <>
      <header className="topbar">
        <div className={isDesktop ? (isMac ? 'topbar-inner mac' : 'topbar-inner') : 'topbar-inner browser'}>
          <div className="brand">
            <svg className="logo" viewBox="0 0 36 36" aria-hidden="true">
              <rect width="36" height="36" rx="10" fill="currentColor" />
              <path d="M7 27 17 7h2l10 20h-5L18 14l-6 13z" fill="var(--accent-contrast)" />
              <circle cx="18" cy="25" r="2.4" fill="var(--accent-contrast)" />
            </svg>
            <h1>Aether <span>Platform</span></h1>
          </div>

          <div className="header-actions">
            <div className="header-signals">
              <div className="status" aria-live="polite">
                <span
                  className={
                    state === 'online'
                      ? 'dot ok'
                      : state === 'loading'
                        ? 'dot pending'
                        : 'dot bad'
                  }
                />
                <span title={statusText}>{state === 'online' ? t('app.status.connected') : statusText}</span>
              </div>
              <SyncStatus notice={notice} />
            </div>
            <button
              className="icon-btn open-palette"
              onClick={() => setPaletteOpen(true)}
              aria-haspopup="dialog"
              title={`${t('app.quickSearch')} (${isMac ? '⌘K' : 'Ctrl+K'})`}
              aria-label={t('app.quickSearch')}
            >
              <SearchIcon />
              <span>{t('app.find')}</span>
              <kbd>{isMac ? '⌘ K' : 'Ctrl K'}</kbd>
            </button>
            <button
              className="icon-btn"
              onClick={toggleTheme}
              title={`${themeToggleLabel} (${shortcutTheme})`}
              aria-label={themeToggleLabel}
            >
              {resolvedTheme === 'dark' ? <SunIcon /> : <MoonIcon />}
            </button>
            <button
              className="icon-btn"
              onClick={() => setSettingsOpen(true)}
              title={`${t('app.settings')} (${shortcutSettings})`}
              aria-label={t('app.settings')}
            >
              <GearIcon />
            </button>
            {isDesktop && !isMac && <WindowControls />}
          </div>
        </div>
      </header>

      <main className={tab === 'graph' ? 'app app--graph' : 'app'}>
        <aside className="sidebar">
          <button type="button" className="write-note" onClick={focusEditor}>
            <ComposeIcon /> {composer.text ? t('app.draft') : t('app.write')}
          </button>
          <div className="nav-caption">{t('app.workspace')}</div>
          <nav className="tabs" role="tablist" aria-label={t('app.workspace')}
            onKeyDown={event => {
              const keys = ['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown', 'Home', 'End']
              if (!keys.includes(event.key)) return
              event.preventDefault()
              const index = sections.findIndex(item => item.id === tab)
              const offset = keys.indexOf(event.key) < 2 ? -1 : 1
              const next = event.key === 'Home' ? 0 : event.key === 'End' ? sections.length - 1
                : (index + offset + sections.length) % sections.length
              event.currentTarget.querySelectorAll('button')[next].focus()
              switchTab(sections[next].id)
            }}>
            {sections.map(({ id, label, icon: Icon }) => (
              <button type="button" key={id} id={'tab-' + id} role="tab"
                aria-selected={tab === id} aria-controls="workspace" tabIndex={tab === id ? 0 : -1}
                className={tab === id ? 'tab active' : 'tab'} onClick={() => switchTab(id)}>
                <Icon />{label}
              </button>
            ))}
          </nav>
          <button className="keyboard-help" onClick={() => setShortcutsOpen(true)}>
            <KeyboardIcon /> {t('settings.shortcuts')} <kbd>{isMac ? '⌘ /' : 'Ctrl /'}</kbd>
          </button>
        </aside>

        <section id="workspace" role="tabpanel" aria-labelledby={'tab-' + tab}>

          {notice && <p className="error existing-id-notice" role="status">{notice}</p>}
          {tab === 'atoms'
            ? <AtomsView readOnly={readOnly} composer={composer} selectedId={selectedId}
                onOpen={setSelectedId} onBack={() => setSelectedId(undefined)} />
            : tab === 'connections' ? <ConnectionsView readOnly={readOnly} onOpen={id => switchTab('atoms', id)} />
              : <GraphPanel readOnly={readOnly} />}
        </section>
      </main>

      {settingsOpen && <SettingsPanel onClose={() => setSettingsOpen(false)} />}
      {shortcutsOpen && <ShortcutsPanel onClose={() => setShortcutsOpen(false)} />}
      {paletteOpen && (
        <CommandPalette
          onClose={() => setPaletteOpen(false)}
          onOpenSettings={() => setSettingsOpen(true)}
          onOpenShortcuts={() => setShortcutsOpen(true)}
          onSwitchTab={switchTab}
          onOpenAtom={id => switchTab('atoms', id)}
          onNewAtom={focusEditor}
        />
      )}
    </>
  )
}


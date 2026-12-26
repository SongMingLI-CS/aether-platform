import PreferencesDialog from './PreferencesDialog'
import { useSettings } from '../settings'
import { isMacPlatform } from '../platform'

export function ShortcutList() {
  const { t } = useSettings()
  const isMac = isMacPlatform()

  const shortcuts = [
    { label: t('app.commandPalette'), keys: isMac ? '⌘ K' : 'Ctrl K' },
    { label: t('atoms.submittedShortcut'), keys: isMac ? '⌘ Enter' : 'Ctrl Enter' },
    { label: t('settings.shortcuts.open'), keys: isMac ? '⌘ ,' : 'Ctrl ,' },
    { label: t('settings.shortcuts.theme'), keys: isMac ? '⇧ ⌘ D' : 'Ctrl Shift D' },
    { label: t('settings.shortcuts.panel'), keys: isMac ? '⌘ /' : 'Ctrl /' },
  ]

  return (
    <div className="shortcuts">
      {shortcuts.map(({ label, keys }) => (
        <div className="shortcut-row" key={label}>
          <span>{label}</span>
          <span className="kbd-group">
            {keys.split(' ').map(key => <kbd key={key}>{key}</kbd>)}
          </span>
        </div>
      ))}
    </div>
  )
}

export default function ShortcutsPanel({ onClose }: { onClose: () => void }) {
  const { t } = useSettings()
  return (
    <PreferencesDialog title={t('settings.shortcuts')} onClose={onClose}>
      <ShortcutList />
    </PreferencesDialog>
  )
}

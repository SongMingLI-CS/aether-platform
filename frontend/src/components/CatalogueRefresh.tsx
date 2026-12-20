import { useState } from 'react'
import { useSettings } from '../settings'
import { refreshCatalogue } from '../sync'
import { RefreshIcon } from './Icons'

export default function CatalogueRefresh({ reload, compact = false }: {
  reload: () => void
  compact?: boolean
}) {
  const { t } = useSettings()
  const [busy, setBusy] = useState(false)

  async function handleRefresh() {
    setBusy(true)
    try {
      const result = await refreshCatalogue()
      // Success and library changes already notify all views. A failed pull must
      // still allow offline reading or an online query with storage disabled.
      if (result === 'offline' || result === 'error') reload()
    } finally {
      setBusy(false)
    }
  }

  return (
    <button type="button" className={compact ? 'btn ghost square' : 'btn ghost'}
      onClick={handleRefresh} disabled={busy} aria-busy={busy}
      title={t('common.refresh')} aria-label={t('common.refresh')}>
      <RefreshIcon size={16} />
      {!compact && (busy ? t('sync.syncing') : t('common.refresh'))}
    </button>
  )
}

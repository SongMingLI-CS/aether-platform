const english = document.documentElement.lang === 'en'
const t = (zh, en) => english ? en : zh
if (english) {
  for (const label of document.querySelectorAll('[data-en]')) label.textContent = label.dataset.en
}
const get = id => document.getElementById(id)
const scope = new URL('./', location.href).href
const worker = new URL('sw.js', scope).href
const database = 'aether-offline:' + scope

function removeFiles() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(database)
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error('Close other offline tabs'))
    request.onsuccess = () => resolve()
  })
}

function show(title, detail, actions = []) {
  get('state').textContent = title
  get('detail').textContent = detail
  get('detail').hidden = !detail
  for (const id of ['enable', 'open', 'remove']) get(id).hidden = !actions.includes(id)
  get('ready').hidden = !actions.includes('open')
  get('ready').textContent = navigator.onLine
    ? t('首次打开笔记后，请等到顶部显示“本地已同步”。', 'On your first visit, open your notes and wait for “Synced”.')
    : t('未提交的输入不会自动存档。', 'Unsubmitted text is lost on reload.')
}

function check(active) {
  return new Promise((resolve, reject) => {
    const channel = new MessageChannel()
    const timer = setTimeout(() => { channel.port1.close(); reject(new Error('No reply')) }, 10000)
    channel.port1.onmessage = event => {
      clearTimeout(timer)
      channel.port1.close()
      resolve(event.data === true)
    }
    active.postMessage('check-offline', [channel.port2])
  })
}

async function registration() {
  const reg = await navigator.serviceWorker.getRegistration(scope)
  if (reg && (reg.scope !== scope ||
      [reg.active, reg.waiting, reg.installing].some(item => item && item.scriptURL !== worker))) {
    throw new Error('Unexpected registration')
  }
  return reg
}

function waitForInstall(reg) {
  const pending = reg.installing || reg.waiting || reg.active
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(false), 30000)
    function finish(ok) {
      clearTimeout(timer)
      pending?.removeEventListener('statechange', update)
      if (ok) resolve()
      else reject(new Error('Installation incomplete'))
    }
    function update() {
      if (!pending || pending.state === 'redundant') finish(false)
      else if (pending.state === 'activated' || (pending.state === 'installed' && reg.active)) finish(true)
    }
    pending?.addEventListener('statechange', update)
    update()
  })
}

async function refresh() {
  const reg = await registration()
  if (!reg?.active && reg?.installing) await waitForInstall(reg)
  if (!reg?.active) {
    show(t('尚未启用', 'Not enabled'),
      t('只缓存本版静态文件。笔记和待同步项仍由原资料库管理。', 'Only app files are saved here. Notes and pending changes stay in your library.'),
      ['enable'])
    return
  }
  if (!await check(reg.active)) {
    show(t('离线文件不完整', 'Incomplete offline files'),
      t('请联网移除后重新启用。不要清除站点数据。', 'While online, remove offline files and enable again. Keep the browser’s site data.'), ['remove'])
    return
  }
  if (reg.waiting) {
    show(t('新版已下载', 'Update downloaded'),
      t('请保存草稿，关闭本入口和笔记页，再打开书签完成更新。', 'Save your drafts and close all offline pages. Reopen the bookmark to finish updating.'), ['open', 'remove'])
    return
  }
  show(t('离线网页已就绪', 'Ready for offline use'), navigator.onLine ? '' : t('当前离线。仅可查看已同步的内容和本机待发笔记。', 'You are offline. Only synced notes and pending changes on this device are available.'), ['open', 'remove'])
}

async function perform(action) {
  try {
    if (!isSecureContext || !location.pathname.match(/\/offline\/(?:index\.html)?$/) ||
        location.search || !navigator.serviceWorker || !window.indexedDB) {
      show(t('无法启用离线重开', 'Offline access is unavailable'),
        t('请使用 HTTPS 或本机回环站点的 /offline/ 地址，并允许站点存储。', 'Use /offline/ on HTTPS or a loopback host and allow site storage.'))
      return
    }
    if (action === 'enable') {
      show(t('正在准备离线网页…', 'Saving offline files…'),
        t('首次使用需要联网。请稍候。', 'Stay online until the download finishes.'))
      await registration()
      const reg = await navigator.serviceWorker.register(worker, { scope, updateViaCache: 'none' })
      await waitForInstall(reg)
    } else if (action === 'remove') {
      show(t('正在移除离线网页…', 'Removing offline files…'), '')
      const reg = await registration()
      if (reg && !await reg.unregister()) throw new Error('Could not unregister')
      await removeFiles()
    }
    await refresh()
  } catch {
    if (action === 'remove') {
      show(t('未能确认移除结果', 'Removal unconfirmed'),
        t('请关闭其他离线网页后重试。请勿清除站点数据。', 'Close other offline pages and try again. Keep the browser’s site data.'), ['remove'])
      return
    }
    show(t('未能确认离线网页', 'Offline access unconfirmed'),
      t('检查网络和站点存储权限后重试。请勿清除未同步的笔记。', 'Check your connection and storage permissions, then retry. Keep unsynced notes.'), ['enable'])
  }
}

get('enable').onclick = () => perform('enable')
get('remove').onclick = () => perform('remove')
perform()

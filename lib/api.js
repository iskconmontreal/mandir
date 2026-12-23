// Fetch wrapper for Goloka REST backend
// FEATURE: api — all HTTP communication

import { auth } from './auth.js'

//export const BASE = localStorage.getItem('mandir_api') || 'https://api.iskconmontreal.ca'
export const BASE = localStorage.getItem('mandir_api') || 'https://api.iskconmontrealsankirtan.com'

let refreshPromise = null

function parseDetails(details) {
  if (!details) return {}
  if (typeof details === 'string') {
    try { return JSON.parse(details) || {} }
    catch { return {} }
  }
  return details
}

// Business date fields (date_received, expense_date) are calendar dates, not timestamps.
// Go serializes time.Time as "2026-04-01T00:00:00Z" — strip time so JS treats them as local dates.
const toDateOnly = d => typeof d === 'string' && d.length >= 10 ? d.slice(0, 10) : d || ''

function normalizeIncomeItem(item) {
  if (!item || typeof item !== 'object') return item
  const details = parseDetails(item.details)
  const type = item.type || 'donation'
  const sourceName = item.source_name || item.donor_name || ''
  const category = item.category || details.category || (type === 'donation' ? 'general' : '')
  return {
    ...item,
    type,
    source_name: sourceName,
    donor_name: sourceName,
    category,
    date_received: toDateOnly(item.date_received),
    event_name: item.event_name || details.event_name || '',
    reference: item.reference || details.reference || '',
    in_kind_description: item.in_kind_description || details.in_kind_description || '',
    fair_market_value: item.fair_market_value ?? details.fair_market_value ?? null,
    advantage_amount: item.advantage_amount ?? details.advantage_amount ?? 0,
    details,
  }
}

function normalizeIncomePage(res) {
  if (!res?.items) return res
  return { ...res, items: res.items.map(normalizeIncomeItem) }
}

function normalizeExpenseItem(item) {
  if (!item || typeof item !== 'object') return item
  const note = item.note ?? item.description ?? ''
  return {
    ...item,
    note,
    description: note,
    expense_date: toDateOnly(item.expense_date),
  }
}

function normalizeExpensePage(res) {
  if (!res?.items) return res
  return { ...res, items: res.items.map(normalizeExpenseItem) }
}

async function tryRefresh() {
  if (!auth.refreshToken) return false
  try {
    const res = await fetch(`${BASE}/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: auth.refreshToken }),
      credentials: 'include',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (!res.ok) return false
    const data = await res.json()
    if (data.token) { auth.save(data.token, data.user, data.refresh_token); return true }
  } catch {}
  return false
}

let _alive = false
export function keepAlive() {
  if (_alive) return
  _alive = true
  let lastActive = Date.now()
  for (const e of ['mousedown', 'keydown', 'touchstart', 'scroll'])
    addEventListener(e, () => { lastActive = Date.now() }, { passive: true })

  setInterval(async () => {
    if (!auth.token || !auth.refreshToken) return
    if (Date.now() - lastActive > 30 * 60 * 1000) return
    try {
      const { exp } = JSON.parse(atob(auth.token.split('.')[1]))
      if (exp * 1000 - Date.now() < 2 * 60 * 1000) {
        if (!refreshPromise) refreshPromise = tryRefresh().finally(() => { refreshPromise = null })
        await refreshPromise
      }
    } catch {}
  }, 60_000)
}

// Abort requests that never complete (dead host, hung server) so buttons show a
// clear error instead of spinning forever. Generous cap — imports can be slow.
const REQUEST_TIMEOUT_MS = 30_000

// Opens a protected file in a new tab. The tab is opened at once, inside the
// click, because browsers block one opened after the download has finished.
async function openInTab(path, headers) {
  const tab = window.open('', '_blank')
  try {
    const res = await fetch(`${BASE}${path}`, { headers })
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      throw new Error(body.error || res.statusText || `The file could not be opened (${res.status})`)
    }
    const url = URL.createObjectURL(await res.blob())
    if (tab) tab.location = url
    else {
      // No tab allowed: save the file instead.
      const a = document.createElement('a')
      a.href = url
      a.download = (res.headers.get('content-disposition') || '').match(/filename="?([^"]+)"?/)?.[1] || 'document'
      a.click()
    }
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  } catch (e) {
    if (tab) tab.close()
    throw e
  }
}

// Downloads a protected file. The name comes from the server when CORS shows it.
async function saveFile(path, fallback) {
  const res = await fetch(`${BASE}${path}`, { headers: auth.token ? { Authorization: `Bearer ${auth.token}` } : {} })
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new Error(body.error || res.statusText || `The file could not be downloaded (${res.status})`)
  }
  const a = document.createElement('a')
  a.href = URL.createObjectURL(await res.blob())
  a.download = (res.headers.get('content-disposition') || '').match(/filename="?([^"]+)"?/)?.[1] || fallback
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000)
}

async function request(path, opts = {}, retry = false) {
  const headers = { ...opts.headers }
  if (opts.body && !(opts.body instanceof FormData)) headers['Content-Type'] = 'application/json'
  if (auth.token) headers['Authorization'] = `Bearer ${auth.token}`

  let res
  try {
    res = await fetch(`${BASE}${path}`, {
      ...opts, headers, credentials: 'include',
      signal: opts.signal || AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  } catch (e) {
    if (e.name === 'TimeoutError' || e.name === 'AbortError') {
      throw new Error(`Request timed out — the server at ${BASE} did not respond`)
    }
    throw new Error(`Cannot reach server at ${BASE}`)
  }

  if (res.status === 401 && auth.token && !retry) {
    if (!refreshPromise) refreshPromise = tryRefresh().finally(() => { refreshPromise = null })
    const refreshed = await refreshPromise
    if (refreshed) return request(path, opts, true)
    auth.logout('Your session has expired. Please sign in again.')
    return
  }

  const ct = res.headers.get('content-type') || ''
  const emptyOk = res.status === 204 || (res.status === 202 && !ct.includes('application/json'))
  if (!ct.includes('application/json') && !emptyOk) {
    // HTTP/2 has no statusText, so name the status ourselves.
    throw new Error(res.ok ? `Route not found: ${path}` : res.statusText || `The server answered ${res.status} for ${path} — it may be restarting, try again in a minute`)
  }

  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    const err = new Error(body.message || body.error || res.statusText)
    err.status = res.status
    err.body = body
    throw err
  }

  return emptyOk ? null : res.json()
}

export const api = {
  get:  path        => request(path),
  post: (path, body) => request(path, { method: 'POST', body: JSON.stringify(body) }),
  put:  (path, body) => request(path, { method: 'PUT',  body: JSON.stringify(body) }),
  del:  path        => request(path, { method: 'DELETE' }),

  getOrgSettings:    ()   => api.get('/api/org-settings'),
  updateOrgSettings: data => api.put('/api/org-settings', data),

  getBackupStatus: () => api.get('/api/admin/backup/status'),
  // goloka answers 503 with the full report when something is in error — that
  // is exactly when the report matters, so keep it instead of throwing.
  getAdminHealth: () => api.get('/api/admin/health').catch(e => {
    if (e.status === 503 && e.body?.status) return e.body
    throw e
  }),
  runBackup:       () => api.post('/api/admin/backup/run'),
  restoreBackup:   () => api.post('/api/admin/backup/restore'),

  login:     (email, password, device_id, device_label) => api.post('/auth/login',      { email, password, device_id, device_label }),
  verifyOtp: (email, otp, device_id, device_label)      => api.post('/auth/verify-otp', { email, otp, device_id, device_label }),
  googleUrl: () => api.get('/auth/google'),
  logoutAll: () => request('/auth/logout-all', { method: 'POST' }),

  getUsers:       p    => api.get(`/api/users?${new URLSearchParams(p)}`),
  getUser:        id   => api.get(`/api/users/${id}`),
  createUser:     data => api.post('/api/users', data),
  updateUser:     (id, d) => api.put(`/api/users/${id}`, d),
  getRoles:             ()             => api.get('/api/roles'),
  createRole:           data           => api.post('/api/roles', data),
  updateRolePermission: (id, key, on)  => api.put(`/api/roles/${id}/permissions`, { permission_key: key, enabled: on }),
  resetRolePermissions: id             => api.post(`/api/roles/${id}/reset`),
  deleteRole:           id             => api.del(`/api/roles/${id}`),
  revokeDevice:   id   => api.del(`/api/users/${id}/device`),
  getMyMember:    ()   => api.get('/api/me/member'),
  updateMyMember: data => api.put('/api/me/member', data),
  updateMyMemberPhoto: file => {
    const form = new FormData()
    form.append('photo', file)
    return request('/api/me/member/photo', { method: 'PUT', body: form })
  },
  getMyDevices:   ()   => api.get('/api/me/devices'),
  revokeMyDevice: id   => api.del(`/api/me/devices/${id}`),

  getMembers:    p    => api.get(`/api/members?${new URLSearchParams(p)}`),
  getMember:     id   => api.get(`/api/members/${id}`),
  createMember:  data => api.post('/api/members', data),
  updateMember:  (id, d) => api.put(`/api/members/${id}`, d),
  archiveMember: id   => api.del(`/api/members/${id}`),
  inviteMember:      id         => api.post(`/api/members/${id}/invite`),
  uploadMemberPhoto: (id, file) => {
    const form = new FormData()
    form.append('photo', file)
    return request(`/api/members/${id}/photo`, { method: 'PUT', body: form })
  },

  getIncome:      p    => api.get(`/api/income?${new URLSearchParams(p)}`).then(normalizeIncomePage),
  getIncomeById:  id   => api.get(`/api/income/${id}`).then(normalizeIncomeItem),
  createIncome:   data => api.post('/api/income', data).then(normalizeIncomeItem),
  updateIncome:   (id, d) => api.put(`/api/income/${id}`, d).then(normalizeIncomeItem),
  deleteIncome:   id   => api.del(`/api/income/${id}`),

  getDonations:   p    => api.getIncome({ ...(p || {}), type: (p || {}).type || 'donation' }),
  createDonation: data => api.createIncome({ type: 'donation', ...(data || {}) }),
  updateDonation: (id, d) => api.updateIncome(id, { type: 'donation', ...(d || {}) }),
  deleteDonation: id   => api.deleteIncome(id),

  uploadDoc: (file, intent) => {
    const form = new FormData()
    form.append('file', file)
    if (intent) form.append('intent', intent)
    return request('/api/documents/upload', { method: 'POST', body: form })
  },
  claimAttachment: id => api.post(`/api/documents/${id}/claim`),
  deleteAttachment: id => api.del(`/api/documents/${id}`),

  getExpenses:     p    => {
    const params = { ...(p || {}) }
    if (!params.level) params.level = 'list'
    return api.get(`/api/expenses?${new URLSearchParams(params)}`).then(normalizeExpensePage)
  },
  getExpense:      id   => api.get(`/api/expenses/${id}`).then(normalizeExpenseItem),
  createExpense:   data => api.post('/api/expenses', data).then(normalizeExpenseItem),
  updateExpense:   (id, d) => api.put(`/api/expenses/${id}`, d).then(normalizeExpenseItem),
  deleteExpense:   id   => api.del(`/api/expenses/${id}`),

  approveExpense:   (id, note) => api.post(`/api/expenses/${id}/approve`, { note }),
  rejectExpense:    (id, note) => api.post(`/api/expenses/${id}/reject`,  { note }),
  payExpense:       (id, ref, method) => api.post(`/api/expenses/${id}/pay`, { reference: ref, ...(method && { method }) }),
  closeExpense:     id         => api.post(`/api/expenses/${id}/close`),

  getMyExpenses:        p    => api.get(`/api/me/expenses?${new URLSearchParams(p)}`),
  getMyDonations:       p    => api.get(`/api/me/donations?${new URLSearchParams(p)}`),
  getMyDonationSummary: year => api.get(`/api/me/donations/summary?year=${year}`),
  getMyTaxReceipts:     ()   => api.get('/api/me/tax-receipts'),
  getFinanceSummary:    p    => api.get(`/api/finance/summary?${new URLSearchParams(p)}`),
  getDonorsSummary:     p    => api.get(`/api/donors/summary?${new URLSearchParams(p)}`),

  getTaxReceipts:    p    => api.get(`/api/tax-receipts?${new URLSearchParams(p || {})}`),
  issueTaxReceipt:   data => api.post('/api/tax-receipts', data),
  resendTaxReceipt:  id   => api.post(`/api/tax-receipts/${id}/resend`),
  uploadSignature:   (memberId, file) => {
    const form = new FormData()
    form.append('signature', file)
    return request(`/api/members/${memberId}/signature`, { method: 'POST', body: form })
  },
  fetchHtml: path => {
    const headers = {}
    if (auth.token) headers['Authorization'] = `Bearer ${auth.token}`
    return fetch(`${BASE}${path}`, { headers }).then(r => r.ok ? r.text() : Promise.reject(new Error(r.statusText)))
  },

  getCounterSales: () => api.get('/api/finance/counter-sale'),

  getSankirtanBooks:        ()                  => api.get('/api/sankirtan/books'),
  // Claude places every place not on the map yet: about a minute for thirty places.
  organizePlaces:           places              => request('/api/sankirtan/places/organize', { method: 'POST', body: JSON.stringify({ places }), signal: AbortSignal.timeout(300_000) }),
  createSankirtanBook:      data                => api.post('/api/sankirtan/books', data),
  updateSankirtanBook:      (id, d)             => api.put(`/api/sankirtan/books/${id}`, d),
  deleteSankirtanBook:      id                  => api.del(`/api/sankirtan/books/${id}`),
  // Bulk catalog import: multipart upload (FormData skips the JSON Content-Type).
  importSankirtanBooks: file => {
    const form = new FormData()
    form.append('file', file)
    return request('/api/sankirtan/books/import', { method: 'POST', body: form })
  },
  // Per-book cover image (server stores/serves WebP; t = cache-bust after upload).
  sankirtanBookCoverUrl: (id, t) => `${BASE}/uploads/sankirtan/covers/${id}.webp${t ? `?t=${t}` : ''}`,
  uploadSankirtanBookCover: (id, file) => {
    const form = new FormData()
    form.append('cover', file)
    return request(`/api/sankirtan/books/${id}/cover`, { method: 'POST', body: form })
  },
  deleteSankirtanBookCover: id => api.del(`/api/sankirtan/books/${id}/cover`),
  // Extra pictures (gallery): server returns upload paths; prefix with the goloka origin.
  sankirtanBookImageUrl: (path, t) => `${BASE}${path}${t ? `?t=${t}` : ''}`,
  getSankirtanBookImages: id => api.get(`/api/sankirtan/books/${id}/images`),
  uploadSankirtanBookImage: (id, file) => {
    const form = new FormData()
    form.append('image', file)
    return request(`/api/sankirtan/books/${id}/images`, { method: 'POST', body: form })
  },
  deleteSankirtanBookImage: (id, slot) => api.del(`/api/sankirtan/books/${id}/images/${slot}`),
  // Public storefront catalog (unauthenticated) — only website-ready books
  // (active + priced + description + cover); used for the "On website" badges.
  // Served with max-age=300 for the website; the admin badge needs the live list.
  getPublicSankirtanBooks: () => request('/api/public/books', { cache: 'no-store' }),
  // Binary download (see downloadSankirtanReportXLSX): fetch the Blob ourselves.
  downloadSankirtanCatalogXLSX: async () => {
    const headers = {}
    if (auth.token) headers['Authorization'] = `Bearer ${auth.token}`
    const res = await fetch(`${BASE}/api/sankirtan/books/export.xlsx`, { headers })
    if (!res.ok) throw new Error(res.statusText)
    const blob = await res.blob()
    const cd = res.headers.get('content-disposition') || ''
    const match = cd.match(/filename="?([^"]+)"?/)
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = match ? match[1] : 'sankirtan-catalog.xlsx'
    a.click()
    URL.revokeObjectURL(a.href)
  },

  getSankirtanInventory:    ()                  => api.get('/api/sankirtan/inventory'),

  getSankirtanOrders:       ()                  => api.get('/api/sankirtan/orders'),
  createSankirtanOrder:     items               => api.post('/api/sankirtan/orders', { items }),
  updateSankirtanOrder:     (id, items)         => api.put(`/api/sankirtan/orders/${id}`, { items }),
  setSankirtanOrderStatus:  (id, status)        => api.post(`/api/sankirtan/orders/${id}/status`, { status }),
  receiveSankirtanOrder:    (id, items)         => api.post(`/api/sankirtan/orders/${id}/receive`, { items }),
  downloadSankirtanOrderXLSX: async (id) => {
    const headers = {}
    if (auth.token) headers['Authorization'] = `Bearer ${auth.token}`
    const res = await fetch(`${BASE}/api/sankirtan/orders/${id}/export.xlsx`, { headers })
    if (!res.ok) throw new Error(res.statusText)
    const blob = await res.blob()
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `book-order-${id}.xlsx`
    a.click()
    URL.revokeObjectURL(a.href)
  },

  // What an order cost (invoice USD, rate paid, fees CAD) → landed cost and price suggestions.
  getSankirtanOrderCosts:    id                 => api.get(`/api/sankirtan/orders/${id}/costs`),
  setSankirtanOrderCosts:    (id, d)            => api.put(`/api/sankirtan/orders/${id}/costs`, d),
  applySankirtanOrderPrices: (id, items)        => api.post(`/api/sankirtan/orders/${id}/apply-prices`, { items }),
  // The papers behind an order's cost (BBT invoice, transport, customs): amount, date, number, optional file.
  addSankirtanOrderDocument: (id, fields, file) => {
    const form = new FormData()
    Object.keys(fields).forEach(k => { if (fields[k] !== null && fields[k] !== '') form.append(k, fields[k]) })
    if (file) form.append('file', file)
    return request(`/api/sankirtan/orders/${id}/documents`, { method: 'POST', body: form })
  },
  // Reads a paper (PDF text or OCR, then Claude) and suggests kind, amount, date, number. Stores nothing.
  readSankirtanOrderDocument: file => {
    const form = new FormData()
    form.append('file', file)
    return request('/api/sankirtan/order-documents/read', { method: 'POST', body: form })
  },
  updateSankirtanOrderDocument: (id, doc, d) => api.put(`/api/sankirtan/orders/${id}/documents/${doc}`, d),
  deleteSankirtanOrderDocument: (id, doc) => api.del(`/api/sankirtan/orders/${id}/documents/${doc}`),
  attachSankirtanOrderDocument: (id, doc, file) => {
    const form = new FormData()
    form.append('file', file)
    return request(`/api/sankirtan/orders/${id}/documents/${doc}/file`, { method: 'POST', body: form })
  },
  openSankirtanOrderDocument: async (id, doc) => {
    const headers = {}
    if (auth.token) headers['Authorization'] = `Bearer ${auth.token}`
    return openInTab(`/api/sankirtan/orders/${id}/documents/${doc}/file`, headers)
  },

  // BBT price list (USD, with CAD at the current rate). A PDF is previewed first, applied second.
  getBBTTitles:     p           => api.get(`/api/sankirtan/bbt/titles?${new URLSearchParams(p || {})}`),
  createBBTTitle:   d           => api.post('/api/sankirtan/bbt/titles', d),
  updateBBTTitle:   (id, d)     => api.put(`/api/sankirtan/bbt/titles/${id}`, d),
  deleteBBTTitle:   (id, force) => api.del(`/api/sankirtan/bbt/titles/${id}${force ? '?force=true' : ''}`),
  previewBBTImport: file => {
    const form = new FormData()
    form.append('file', file)
    return request('/api/sankirtan/bbt/imports/preview', { method: 'POST', body: form })
  },
  applyBBTImport:   id => api.post(`/api/sankirtan/bbt/imports/${id}/apply`, {}),
  discardBBTImport: id => api.del(`/api/sankirtan/bbt/imports/${id}`),

  getSankirtanDistributors: ()                  => api.get('/api/sankirtan/distributors'),
  getSankirtanSessions:     p                   => api.get(`/api/sankirtan/sessions?${new URLSearchParams(p || {})}`),
  getSankirtanSession:      id                  => api.get(`/api/sankirtan/sessions/${id}`),
  updateSankirtanSession:   (id, d)             => api.put(`/api/sankirtan/sessions/${id}`, d),
  deleteSankirtanSession:   id                  => api.del(`/api/sankirtan/sessions/${id}`),
  handOverSankirtanSession:     id => api.post(`/api/sankirtan/sessions/${id}/handover`, {}),
  undoHandOverSankirtanSession: id => api.del(`/api/sankirtan/sessions/${id}/handover`),
  // Sessions backup/restore (manager-only): multipart JSON import + binary download,
  // mirroring the catalog import/export above.
  importSankirtanSessions: (file, adjustStock, consolidate) => {
    const form = new FormData()
    form.append('file', file)
    form.append('adjust_stock', adjustStock ? 'true' : 'false')
    form.append('consolidate', consolidate ? 'true' : 'false')
    return request('/api/sankirtan/sessions-import', { method: 'POST', body: form })
  },
  // ids: optional array of session ids — exports only those; empty/absent → all.
  downloadSankirtanSessionsBackup: async (ids) => {
    const headers = {}
    if (auth.token) headers['Authorization'] = `Bearer ${auth.token}`
    const qs = ids && ids.length ? `?ids=${ids.join(',')}` : ''
    const res = await fetch(`${BASE}/api/sankirtan/sessions-export.json${qs}`, { headers })
    if (!res.ok) throw new Error(res.statusText)
    const blob = await res.blob()
    const cd = res.headers.get('content-disposition') || ''
    const match = cd.match(/filename="?([^"]+)"?/)
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = match ? match[1] : 'sankirtan-sessions-backup.json'
    a.click()
    URL.revokeObjectURL(a.href)
  },
  getSankirtanLeaderboard:  period              => api.get(`/api/sankirtan/leaderboard?period=${period}`),

  // Pre-orders (website deposits); rows are keyed by the website's PO-… reference.
  // Invoices to temples and devotees: goloka fills the Excel template and makes the PDF.
  listSankirtanInvoices:     ()           => api.get('/api/sankirtan/invoices'),
  saveSankirtanInvoice:      (id, d)      => id ? api.put(`/api/sankirtan/invoices/${id}`, d) : api.post('/api/sankirtan/invoices', d),
  setSankirtanInvoiceStatus: (id, status) => api.post(`/api/sankirtan/invoices/${id}/status`, { status }),
  deleteSankirtanInvoice:    id           => api.del(`/api/sankirtan/invoices/${id}`),
  openSankirtanInvoicePDF:   async id     => openInTab(`/api/sankirtan/invoices/${id}/pdf`, auth.token ? { Authorization: `Bearer ${auth.token}` } : {}),
  downloadSankirtanInvoiceXLSX:  id       => saveFile(`/api/sankirtan/invoices/${id}/xlsx`, 'invoice.xlsx'),
  getSankirtanInvoiceTemplate:   ()       => api.get('/api/sankirtan/invoice-template'),
  downloadSankirtanInvoiceTemplate: ()    => saveFile('/api/sankirtan/invoice-template/file', 'Invoice_MASTER.xltx'),
  uploadSankirtanInvoiceTemplate: file => {
    const form = new FormData()
    form.append('file', file)
    return request('/api/sankirtan/invoice-template', { method: 'POST', body: form })
  },
  resetSankirtanInvoiceTemplate: ()       => api.del('/api/sankirtan/invoice-template'),

  listSankirtanPreorders:     ()                => api.get('/api/sankirtan/preorders'),
  setSankirtanPreorderStatus: (ref, status)     => api.put(`/api/sankirtan/preorders/${ref}/status`, { status }),
  paySankirtanPreorder:       (ref, paid_with)  => api.post(`/api/sankirtan/preorders/${ref}/paid`, { paid_with, handed_over: true }),
  notifySankirtanPreordersArrived: target       => api.post('/api/sankirtan/preorders-arrived', target),
  messageSankirtanPreorders:  body              => api.post('/api/sankirtan/preorders-message', body),
  setSankirtanPreorderGoal:   (id, goal)        => request(`/api/sankirtan/books/${id}`, { method: 'PATCH', body: JSON.stringify({ preorder_goal: goal }) }),

  // Donations register (website "Sponsor books"); rows are keyed by the website's reference.
  listSankirtanDonations:         ()        => api.get('/api/sankirtan/donations'),
  recordSankirtanSponsorship:     body      => api.post('/api/sankirtan/donations', body),
  verifySankirtanDonation:        ref       => api.post(`/api/sankirtan/donations/${ref}/verify`, {}),
  unverifySankirtanDonation:      ref       => api.del(`/api/sankirtan/donations/${ref}/verify`),
  updateSankirtanDonation:        (ref, d)  => api.put(`/api/sankirtan/donations/${ref}/details`, d),
  sendSankirtanDonationsToTemple: refs      => api.post('/api/sankirtan/donations-send', { refs }),
  deleteSankirtanDonation:        ref       => api.del(`/api/sankirtan/donations/${ref}`),
  // The proof of a donation (receipt PDF, screenshot): private, so it is
  // fetched with the token and opened from memory.
  uploadSankirtanDonationProof: (ref, file) => {
    const form = new FormData()
    form.append('file', file)
    return request(`/api/sankirtan/donations/${ref}/proof`, { method: 'POST', body: form })
  },
  deleteSankirtanDonationProof: ref => api.del(`/api/sankirtan/donations/${ref}/proof`),
  openSankirtanDonationProof: async ref => {
    const headers = {}
    if (auth.token) headers['Authorization'] = `Bearer ${auth.token}`
    return openInTab(`/api/sankirtan/donations/${ref}/proof`, headers)
  },

  // Events register (public website: next event + past photo albums).
  listSankirtanEvents:      ()                  => api.get('/api/sankirtan/events'),
  createSankirtanEvent:     data                => api.post('/api/sankirtan/events', data),
  updateSankirtanEvent:     (id, d)             => api.put(`/api/sankirtan/events/${id}`, d),
  deleteSankirtanEvent:     id                  => api.del(`/api/sankirtan/events/${id}`),
  listSankirtanEventPhotos: id                  => api.get(`/api/sankirtan/events/${id}/photos`),
  uploadSankirtanEventPhoto: (id, file) => {
    const form = new FormData()
    form.append('photo', file)
    return request(`/api/sankirtan/events/${id}/photos`, { method: 'POST', body: form })
  },
  reorderSankirtanEventPhotos: (id, ids)        => api.put(`/api/sankirtan/events/${id}/photos/order`, { ids }),
  deleteSankirtanEventPhoto: (id, photoId)      => api.del(`/api/sankirtan/events/${id}/photos/${photoId}`),
  // Photo paths come from goloka (like cover_url); prefix with the goloka origin.
  sankirtanEventPhotoUrl:   (path, t)           => `${BASE}${path}${t ? `?t=${t}` : ''}`,

  // Newsletter register: one issue a month, an EN and an FR edition each made from Canva's HTML zip.
  listNewsletters:          ()                  => api.get('/api/sankirtan/newsletters'),
  createNewsletter:         data                => api.post('/api/sankirtan/newsletters', data),
  updateNewsletter:         (id, d)             => api.put(`/api/sankirtan/newsletters/${id}`, d),
  deleteNewsletter:         id                  => api.del(`/api/sankirtan/newsletters/${id}`),
  updateNewsletterEdition:  (id, lang, body)    => api.put(`/api/sankirtan/newsletters/${id}/editions/${lang}`, body),
  deleteNewsletterEdition:  (id, lang)          => api.del(`/api/sankirtan/newsletters/${id}/editions/${lang}`),
  newsletterFileUrl:        path                => path ? `${BASE}${path}` : '',
  // XHR, not fetch: fetch reports no upload progress. onProgress gets 0…1.
  uploadNewsletterZip: (id, lang, file, onProgress) => new Promise((resolve, reject) => {
    const send = retry => {
      const xhr = new XMLHttpRequest()
      xhr.open('POST', `${BASE}/api/sankirtan/newsletters/${id}/editions/${lang}`)
      if (auth.token) xhr.setRequestHeader('Authorization', `Bearer ${auth.token}`)
      xhr.withCredentials = true
      xhr.timeout = 5 * 60_000
      xhr.upload.onprogress = e => { if (e.lengthComputable) onProgress?.(e.loaded / e.total) }
      xhr.upload.onload = () => onProgress?.(1)
      xhr.onload = async () => {
        if (xhr.status === 401 && auth.token && !retry) {
          if (!refreshPromise) refreshPromise = tryRefresh().finally(() => { refreshPromise = null })
          if (await refreshPromise) return send(true)
          auth.logout('Your session has expired. Please sign in again.')
          return
        }
        let body = {}
        try { body = JSON.parse(xhr.responseText) || {} } catch {}
        if (xhr.status >= 200 && xhr.status < 300) return resolve(body)
        const err = new Error(body.message || body.error ||
          (xhr.status === 413 ? 'This zip is larger than 40 MB' : xhr.statusText || 'Upload failed'))
        err.status = xhr.status
        reject(err)
      }
      xhr.onerror = () => reject(new Error(`Cannot reach server at ${BASE}`))
      xhr.ontimeout = () => reject(new Error('The upload took too long — please try again'))
      const form = new FormData()
      form.append('zip', file)
      xhr.send(form)
    }
    send(false)
  }),

  getSankirtanReport:       (from, to)          => api.get(`/api/sankirtan/report?${new URLSearchParams({ from: from || '', to: to || '' })}`),
  getSankirtanReportEmailDefaults: (from, to)   => api.get(`/api/sankirtan/report/email-defaults?${new URLSearchParams({ from: from || '', to: to || '' })}`),
  sendSankirtanReportEmail: payload             => api.post('/api/sankirtan/report/email', payload),

  // Claude access keys (settings:manage). The secret is only in the create response.
  getMcpTokens:    ()    => api.get('/api/mcp/tokens'),
  createMcpToken:  (label, account = 'books') => api.post('/api/mcp/tokens', { label, account }),
  revokeMcpToken:  id    => api.del(`/api/mcp/tokens/${id}`),

  // Binary download: request() is JSON-only, so fetch the Blob ourselves (Bearer
  // added manually, like fetchHtml) and trigger a download via a temporary <a>.
  downloadSankirtanReportXLSX: async (from, to) => {
    const headers = {}
    if (auth.token) headers['Authorization'] = `Bearer ${auth.token}`
    const qs = new URLSearchParams({ from: from || '', to: to || '' })
    const res = await fetch(`${BASE}/api/sankirtan/report.xlsx?${qs}`, { headers })
    if (!res.ok) throw new Error(res.statusText)
    const blob = await res.blob()
    const cd = res.headers.get('content-disposition') || ''
    const match = cd.match(/filename="?([^"]+)"?/)
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = match ? match[1] : 'BBT-Score.xlsx'
    a.click()
    URL.revokeObjectURL(a.href)
  },

  getProxyStatus: () => api.get('/api/proxy/status'),
  proxySession: () => api.post('/api/proxy/session', {}),
  proxyUrl: path => new URL(path, BASE).href,
  proxyAuthorizedUrl: path => {
    const u = new URL(path, BASE)
    if (auth.token) u.searchParams.set('proxy_token', auth.token)
    return u.href
  },
}

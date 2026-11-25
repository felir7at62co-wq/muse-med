import { createElement as h, useEffect, useState } from 'react'
import { currentPart } from './text.js'
import { dateLocale, t } from './i18n.js'

// Muse: the company as its signed-in administrator sees it — systems, people, spend and generation
// records. Every read goes through the account service with that account's own sign-in, and the account
// gateway decides who may read; `ui.museAdmin` only decides whether the page is listed.
// The gateway answers these reads on its only thread, so a hidden window reads nothing.
export const COMPANY_REFRESH_MS = 60_000
const PEOPLE_REFRESH_MS = 5 * 60_000
const TABS = [['systems', 'Systems'], ['people', 'People'], ['credit', 'Credit'], ['spend', 'Spend'], ['records', 'Generation records']]
const SPEND_RANGES = [['month', 'This month'], ['last', 'Last month'], ['7d', '7 days'], ['30d', '30 days']]
const GROUPS = [['department', 'Department'], ['person', 'Person'], ['model', 'Model']]
const RECORD_RANGES = [['today', 'Today'], ['7d', '7 days'], ['30d', '30 days']]
const RECORDS = 50
// The gateway stands between the Muses above it and the services below it.
const GATEWAY = 'gateway'
// A route that fails this often is marked, once enough requests ran to tell.
const FAILING = 0.2
const FAILING_MIN = 10

const ERRORS = {
  'muse-admin/sign-in-required': 'Sign in to Muse to read company data',
  'muse-admin/administrator-required': 'This account is not a company administrator',
  'muse-admin/console-unavailable': 'The company console is not answering',
  'muse-admin/timeout': 'The company console is not answering',
}
// Why a full administrator change did not happen; anything else gets the general line.
const ROLE_ERRORS = {
  'muse-admin/password-incorrect': 'Wrong administrator password',
  'muse-admin/password-locked': 'Too many wrong passwords. Try again in 15 minutes',
  'muse-admin/confirmation-expired': 'This confirmation expired. Start again',
  'muse-admin/role-changed': "This person's role just changed. Refresh and try again",
  'muse-admin/company-sign-in-required': 'This person has not signed in to Muse with the company Feishu',
}
const roleError = code => t(ROLE_ERRORS[code] ?? 'The change did not happen. Try again')
const creditError = code => t(code === 'JINGLIU_CREDIT_NOT_MANAGER' ? 'This account does not manage Jingliu credit' : 'Could not read Jingliu credit')
const errorText = code => t(ERRORS[code] ?? 'Could not read company data')
const number = value => (value === null || value === undefined ? '—' : new Intl.NumberFormat(dateLocale()).format(value))
const yuan = value => (value === null || value === undefined ? '—' : `¥${new Intl.NumberFormat(dateLocale(), { minimumFractionDigits: 2, maximumFractionDigits: value > 0 && value < 1 ? 4 : 2 }).format(value)}`)
const clock = ms => new Date(ms).toLocaleString(dateLocale(), { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
const failing = route => route.requests >= FAILING_MIN && route.failed / route.requests >= FAILING
const serviceLevel = service => (service.state === 'running' ? 'ok' : service.state === 'unknown' ? 'unknown' : 'bad')
// systemd's states a reader meets; any other is shown as it is.
const stateName = state => (state === 'inactive' ? t('Not running') : state === 'failed' ? t('Failed') : state)
// systemd's own time text, e.g. "Tue 2026-11-24 17:20:11 CST", without the weekday and seconds.
const started = text => /(\d{4}-\d{2}-\d{2} \d{2}:\d{2})/u.exec(text ?? '')?.[1] ?? '—'

/** Read once, then again on every interval while the page shows; a failed read keeps what is on screen. */
export function useCompanyRead(read, key, interval = COMPANY_REFRESH_MS) {
  const [reply, setReply] = useState(null)
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    if (!read) return undefined
    let live = true
    let timer
    const settle = (value, error) => {
      if (!live) return
      setReply(current => ({ key, value: value ?? (current?.key === key ? current.value : null), error, revision }))
      if (interval > 0) timer = setTimeout(load, interval)
    }
    const load = () => {
      if (document.hidden) { timer = setTimeout(load, COMPANY_REFRESH_MS); return }
      void Promise.resolve().then(read).then(result => (result.ok ? settle(result.value, null) : settle(null, result.error?.code ?? '')), () => settle(null, ''))
    }
    load()
    return () => { live = false; clearTimeout(timer) }
  }, [key, revision])
  const current = reply?.key === key ? reply : null
  return { value: current?.value ?? null, error: current?.error ?? null, pending: current?.revision !== revision, again: () => setRevision(n => n + 1) }
}

function Seg({ label, options, value, pick }) {
  return h('div', { className: 'bt-seg bt-co-seg', role: 'group', 'aria-label': label },
    options.map(([id, text]) => h('button', { key: id, type: 'button', 'aria-pressed': value === id, onClick: () => pick(id) }, t(text))))
}

function Light({ level }) {
  const label = level === 'ok' ? t('Running') : level === 'bad' ? t('Not working') : t('State unknown')
  return h('span', { className: 'bt-co-light', 'data-level': level, role: 'img', 'aria-label': label })
}

function Failure({ read, text = errorText }) {
  if (!read.error && read.error !== '') return null
  return h('div', { className: 'bt-co-failure', role: 'alert' }, h('span', null, text(read.error)),
    h('button', { type: 'button', className: 'bt-mini', disabled: read.pending, onClick: read.again }, t('Retry')))
}

/** What the map shows: the gateway, the services it fronts with Jingliu as this Muse reaches it, and the model routes. */
export function systemsView(value, quota) {
  if (!value) return null
  const services = value.services.map(service => ({
    id: service.id, name: service.name, level: serviceLevel(service), state: service.state, since: service.since, version: service.version, restarts: service.restarts,
    // The service may run while this account cannot use it.
    ...(service.id === 'jingliu' && quota?.state === 'unknown' ? { level: 'bad', unreached: true } : {}),
  }))
  const routes = value.routes.map(route => ({ id: `route:${route.provider}`, name: route.provider, level: failing(route) ? 'bad' : 'ok', route }))
  return { gateway: services.find(item => item.id === GATEWAY) ?? null, services: services.filter(item => item.id !== GATEWAY), routes }
}

function Node({ item, open, pick }) {
  return h('button', { type: 'button', className: 'bt-co-node', 'aria-pressed': open === item.id, onClick: () => pick(open === item.id ? null : item.id) },
    h(Light, { level: item.level }), h('span', null, item.name))
}

function Detail({ item, ask, Section, Row }) {
  const rows = item.route
    ? [[t('Requests, 24 hours'), number(item.route.requests)], [t('Failed'), number(item.route.failed)], [t('Average time'), item.route.averageMs === null ? '—' : t('{seconds} s', { seconds: (item.route.averageMs / 1000).toFixed(1) })], [t('People'), number(item.route.people)]]
    : [[t('Status'), item.unreached ? t('This account cannot use it') : item.level === 'ok' ? t('Running') : item.level === 'unknown' ? t('State unknown') : stateName(item.state)], [t('Started'), started(item.since)], [t('Version'), item.version ?? '—'], [t('Restarts'), number(item.restarts)]]
  return h(Section, { title: item.name, action: ask ? h('button', { type: 'button', className: 'bt-mini', onClick: () => ask(t('Check {name}: what is its state, what is affected, and what changed?', { name: item.name })) }, t('Ask Muse')) : null },
    rows.map(([label, text]) => h(Row, { key: label, label }, h('span', { className: 'bt-set-value' }, text))))
}

function Systems({ admin, useUi, ask, Section, Row }) {
  const read = useCompanyRead(admin.systems, 'systems')
  const quota = useUi(state => state.quota)
  const [open, setOpen] = useState(null)
  const view = systemsView(read.value, quota)
  if (!view) return h('div', null, h(Failure, { read }))
  const all = [...(view.gateway ? [view.gateway] : []), ...view.services, ...view.routes]
  const shown = all.find(item => item.id === open)
  const bad = all.filter(item => item.level === 'bad')
  return h('div', { className: 'bt-settings-form' },
    h(Failure, { read }),
    h('div', { className: 'bt-co-map' },
      view.gateway ? h('div', { className: 'bt-co-row' }, h(Node, { item: view.gateway, open, pick: setOpen })) : null,
      h('div', { className: 'bt-co-row' }, view.services.map(item => h(Node, { key: item.id, item, open, pick: setOpen }))),
      view.routes.length > 0 ? h('div', { className: 'bt-co-row' }, view.routes.map(item => h(Node, { key: item.id, item, open, pick: setOpen }))) : null),
    shown ? h(Detail, { item: shown, ask, Section, Row }) : null,
    shown || bad.length === 0 ? null : bad.map(item => h(Detail, { key: item.id, item, ask, Section, Row })))
}

/** Whether this row can be made or stopped being a full administrator by the signed-in administrator. */
export function roleChangeable(member, roles) {
  return roles?.available === true && member.id !== roles.self && member.id !== roles.ownerId && !member.disabled
}

// One full administrator change: the gateway's confirmation first, then the administrator password once.
function RoleChange({ admin, change, setChange, done, Section, Row }) {
  const [password, setPassword] = useState('')
  const { member, to, prepared, error, busy } = change
  const begin = () => {
    setChange({ member, to, busy: true })
    void Promise.resolve().then(() => admin.prepareRole({ id: member.id, admin: to, expected: !to })).then(
      result => setChange(result.ok ? { member, to, prepared: result.value } : { member, to, error: result.error?.code ?? '' }),
      () => setChange({ member, to, error: '' }))
  }
  const confirm = () => {
    const secret = password
    setPassword('')
    setChange({ member, to, prepared, busy: true })
    // Any attempt spends the confirmation, so a refusal starts over from the gateway.
    void Promise.resolve().then(() => admin.confirmRole({ confirmation: prepared.confirmation, password: secret })).then(
      result => (result.ok ? done(member.id, result.value.admin) : setChange({ member, to, error: result.error?.code ?? '' })),
      () => setChange({ member, to, error: '' }))
  }
  useEffect(() => { if (!prepared && error === undefined && !busy) begin() }, [])
  const name = prepared?.account.name ?? member.name
  return h(Section, { title: to ? t('Make {name} a full administrator', { name }) : t('Remove {name} as administrator', { name }) },
    prepared && error === undefined ? [
      h(Row, { key: 'department', label: t('Department') }, h('span', { className: 'bt-set-value' }, prepared.account.departments.join('; ') || '—')),
      h(Row, { key: 'joined', label: t('Signed up') }, h('span', { className: 'bt-set-value' }, new Date(prepared.account.createdAt).toLocaleDateString(dateLocale()))),
      h(Row, { key: 'password', label: t('Administrator password') },
        h('input', { className: 'bt-input', type: 'password', autoComplete: 'off', value: password, 'aria-label': t('Administrator password'), onChange: event => setPassword(event.target.value) })),
    ] : null,
    error === undefined ? null : h(Row, { key: 'error', label: roleError(error), role: 'alert' }),
    h('div', { className: 'bt-co-bar' },
      error === undefined
        ? h('button', { type: 'button', className: 'bt-mini', disabled: busy === true || !prepared || password === '', onClick: confirm }, t('Confirm'))
        : h('button', { type: 'button', className: 'bt-mini', onClick: begin }, t('Retry')),
      h('button', { type: 'button', className: 'bt-mini', onClick: () => { setPassword(''); setChange(null) } }, t('Cancel'))))
}

function People({ admin, Section, Row }) {
  const read = useCompanyRead(admin.people, 'people', PEOPLE_REFRESH_MS)
  const roles = useCompanyRead(admin.administrators ?? null, 'administrators', 0)
  const [query, setQuery] = useState('')
  const [online, setOnline] = useState(false)
  // Roles confirmed here, shown at once: the company people list is refreshed only every few minutes.
  const [changed, setChanged] = useState({})
  const [change, setChange] = useState(null)
  const value = read.value
  if (!value) return h('div', null, h(Failure, { read }))
  const isAdmin = member => changed[member.id] ?? member.admin
  const done = (id, role) => { setChanged(current => ({ ...current, [id]: role })); setChange(null); roles.again() }
  const words = query.trim().toLocaleLowerCase()
  const found = value.members
    .filter(member => (words === '' || `${member.name} ${member.department ?? ''}`.toLocaleLowerCase().includes(words)) && (!online || member.devices.length > 0))
    .sort((a, b) => Number(b.devices.length > 0) - Number(a.devices.length > 0) || a.name.localeCompare(b.name, dateLocale()))
  return h('div', { className: 'bt-settings-form' },
    h(Failure, { read }),
    change ? h(RoleChange, { key: `${change.member.id}:${change.to}`, admin, change, setChange, done, Section, Row }) : null,
    h('div', { className: 'bt-co-bar' },
      h('input', { className: 'bt-input', type: 'search', value: query, placeholder: t('Name or department'), 'aria-label': t('Name or department'), onChange: event => setQuery(event.target.value) }),
      h(Seg, { label: t('People'), options: [['all', 'All'], ['online', 'Online']], value: online ? 'online' : 'all', pick: id => setOnline(id === 'online') })),
    h(Section, { title: t('{shown} of {total}, {online} online', { shown: number(found.length), total: number(value.total), online: number(value.online) }) },
      found.slice(0, 200).map(member => h(Row, {
        key: member.id,
        label: h('span', { className: 'bt-co-name' }, h(Light, { level: member.disabled ? 'bad' : member.devices.length > 0 ? 'ok' : 'unknown' }), member.name, isAdmin(member) ? h('span', { className: 'bt-tag' }, t('Administrator')) : null, member.disabled ? h('span', { className: 'bt-tag' }, t('Disabled')) : null),
        hint: member.department,
      },
      h('span', { className: 'bt-set-value' }, member.devices.map(device => device.mainBot ?? device.name).join(', ') || '—'),
      roleChangeable(member, roles.value) && change === null
        ? h('button', { type: 'button', className: 'bt-mini', onClick: () => setChange({ member, to: !isAdmin(member) }) }, isAdmin(member) ? t('Remove administrator') : t('Make administrator'))
        : null))))
}

const credits = fen => new Intl.NumberFormat(dateLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(fen / 100)
const CREDIT_ROWS = 200

/** The people in scope that match, in the order the studio's groups give them. */
export function creditRows(people, query) {
  const words = query.trim().toLocaleLowerCase()
  return people.filter(person => words === '' || `${person.name} ${person.role} ${person.group}`.toLocaleLowerCase().includes(words))
}

// Balances only: credit moves in the chat, where the owner confirms it.
function Credit({ useUi, ask, Section, Row }) {
  const source = useUi(state => state.readCredit)
  const read = useCompanyRead(source ? () => source(AbortSignal.timeout(COMPANY_REFRESH_MS)) : null, 'credit', 0)
  const [query, setQuery] = useState('')
  const value = read.value
  if (!source) return h('div', { className: 'bt-settings-form' }, h(Section, {}, h(Row, { label: t('This host does not provide Jingliu credit'), role: 'status' })))
  if (!value) return h('div', null, h(Failure, { read, text: creditError }))
  const found = creditRows(value.people, query)
  return h('div', { className: 'bt-settings-form' },
    h(Failure, { read, text: creditError }),
    h(Section, {},
      h(Row, { label: t('My role') }, h('span', { className: 'bt-set-value' }, value.role)),
      h(Row, { label: t('My balance') }, h('span', { className: 'bt-set-value bt-co-money' }, value.unlimited ? t('Unlimited') : credits(value.availableFen))),
      value.enforced === false ? h(Row, { label: t('Jingliu charging is off') }) : null),
    h('div', { className: 'bt-co-bar' },
      h('input', { className: 'bt-input', type: 'search', value: query, placeholder: t('Name or department'), 'aria-label': t('Name or department'), onChange: event => setQuery(event.target.value) }),
      h('button', { type: 'button', className: 'bt-mini', disabled: read.pending, onClick: read.again }, t('Refresh'))),
    h(Section, { title: t('Balance') }, found.slice(0, CREDIT_ROWS).map(person => h(Row, {
      key: person.userId,
      label: h('span', { className: 'bt-co-name' }, person.name, person.account ? null : h('span', { className: 'bt-tag' }, t('No credit account')), person.active ? null : h('span', { className: 'bt-tag' }, t('Disabled'))),
      hint: [person.role, person.group].filter(Boolean).join(' · ') || t('In no group'),
    },
    h('span', { className: 'bt-set-value bt-co-money' }, person.account ? credits(person.balanceFen) : '—'),
    ask && person.account && person.active && !person.self
      ? h('button', { type: 'button', className: 'bt-mini', onClick: () => ask(t('Give {name} (number {id}) credit: ', { name: person.name, id: person.userId })) }, t('Give credit'))
      : null))))
}

function Spend({ admin, Section, Row }) {
  const [range, setRange] = useState('month')
  const [group, setGroup] = useState('department')
  const read = useCompanyRead(() => admin.spend({ range, group }), `spend:${range}:${group}`, 0)
  const value = read.value
  const top = Math.max(0, ...(value?.ranking ?? []).map(row => row.yuan))
  return h('div', { className: 'bt-settings-form' },
    h('div', { className: 'bt-co-bar' }, h(Seg, { label: t('Range'), options: SPEND_RANGES, value: range, pick: setRange }), h(Seg, { label: t('Rank by'), options: GROUPS, value: group, pick: setGroup })),
    h(Failure, { read }),
    value ? h('div', { className: 'bt-co-totals' },
      [[t('Estimated spend'), yuan(value.totals.yuan)], [t('Requests'), number(value.totals.requests)], [t('People'), number(value.totals.people)], [t('Without a price'), number(value.totals.unpricedRequests)]]
        .map(([label, text]) => h('div', { key: label, className: 'bt-co-total' }, h('span', null, label), h('b', null, text)))) : null,
    value ? h(Section, { title: t('Ranking') }, value.ranking.map(row => h(Row, { key: row.key, label: row.label, hint: row.sub },
      h('span', { className: 'bt-co-meter', 'aria-hidden': true }, h('span', { style: { width: `${top > 0 ? Math.round((row.yuan / top) * 100) : 0}%` } })),
      h('span', { className: 'bt-set-value bt-co-money' }, yuan(row.yuan))))) : null)
}

const stateText = row => (row.state === 'failed' ? t('Failed {code}', { code: row.httpStatus ?? '' }).trim() : row.state === 'completed' ? t('Completed') : row.state === 'active' ? t('Running') : row.state === 'interrupted' ? t('Interrupted') : row.state ?? '—')

function Records({ admin, Section, Row }) {
  const [range, setRange] = useState('today')
  const [failed, setFailed] = useState(false)
  // Cursors of the pages gone through, so the reader can go back.
  const [pages, setPages] = useState([])
  const before = pages.at(-1)
  const key = `records:${range}:${failed}:${before ?? ''}`
  const read = useCompanyRead(() => admin.records({ range, limit: RECORDS, ...(failed ? { status: 'failed' } : {}), ...(before ? { before } : {}) }), key, 0)
  const value = read.value
  const reset = set => (id) => { setPages([]); set(id) }
  return h('div', { className: 'bt-settings-form' },
    h('div', { className: 'bt-co-bar' },
      h(Seg, { label: t('Range'), options: RECORD_RANGES, value: range, pick: reset(setRange) }),
      h(Seg, { label: t('Result'), options: [['all', 'All'], ['failed', 'Failed']], value: failed ? 'failed' : 'all', pick: reset(id => setFailed(id === 'failed')) })),
    h(Failure, { read }),
    value ? h(Section, {}, value.rows.length === 0 ? h(Row, { label: t('No records') }) : value.rows.map(row => h(Row, {
      key: row.id, label: h('span', { className: 'bt-co-name' }, h(Light, { level: row.state === 'failed' ? 'bad' : row.state === 'completed' ? 'ok' : 'unknown' }), row.name),
      hint: `${clock(row.startedAt)} · ${row.model}`,
    }, h('span', { className: 'bt-set-value' }, stateText(row)), h('span', { className: 'bt-set-value bt-co-money' }, yuan(row.yuan))))) : null,
    value && (pages.length > 0 || value.next) ? h('div', { className: 'bt-co-pages' },
      h('button', { type: 'button', className: 'bt-mini', disabled: pages.length === 0, onClick: () => setPages(list => list.slice(0, -1)) }, t('Previous page')),
      h('button', { type: 'button', className: 'bt-mini', disabled: !value.next, onClick: () => setPages(list => [...list, value.next]) }, t('Next page'))) : null)
}

const VIEWS = { systems: Systems, people: People, credit: Credit, spend: Spend, records: Records }

/** Settings → Company: the administrator's read-only view of the company. */
export function CompanyPage({ roster, useUi, actions, Section, Row }) {
  const admin = useUi(state => state.museAdmin)
  const [tab, setTab] = useState('systems')
  if (!admin) return h('div', { className: 'bt-settings-form' }, h(Section, {}, h(Row, { label: errorText('muse-admin/administrator-required'), role: 'status' })))
  const main = roster.byId?.[roster.mainBotId]
  // The question waits in the Main Bot's message box; the person sends it.
  const ask = main && actions.quote ? (text) => {
    actions.closeSettings()
    actions.openSession?.(main.id)
    actions.quote(currentPart(main), text, { plain: true })
  } : null
  return h('div', { className: 'bt-co' },
    h('div', { className: 'bt-tabs bt-tabs-many bt-co-tabs', role: 'tablist' }, TABS.map(([id, text]) => h('button', {
      key: id, type: 'button', role: 'tab', className: 'bt-tab', 'aria-selected': tab === id, onClick: () => setTab(id),
    }, t(text)))),
    h(VIEWS[tab], { key: tab, admin, useUi, ask, Section, Row }))
}

export const COMPANY_CSS = `
.bt-co{display:flex;flex-direction:column;gap:20px}
.bt-tabs.bt-tabs-many.bt-co-tabs{margin:0}
.bt-co-bar{display:flex;flex-wrap:wrap;align-items:center;gap:10px}
.bt-co-bar>.bt-input{flex:1 1 180px;min-width:0}
.bt-co-seg{flex:0 1 auto;min-width:0;overflow-x:auto;scrollbar-width:none}
.bt-seg.bt-co-seg button{flex:none;padding:0 12px;white-space:nowrap}
.bt-co-map{display:flex;flex-direction:column}
.bt-co-row{display:flex;flex-wrap:wrap;justify-content:center;gap:8px}
.bt-co-row+.bt-co-row{margin-top:12px;padding-top:12px;border-top:.5px solid var(--bt-line)}
.bt-co-node{display:inline-flex;align-items:center;gap:8px;min-height:40px;max-width:100%;padding:8px 16px;border:.5px solid var(--bt-line);border-radius:12px;background:var(--bt-card);color:var(--bt-ink);font:inherit;font-size:13px;line-height:18px;cursor:pointer;transition:background-color .12s ease}
.bt-co-node>span:last-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bt-co-node:hover{background:var(--bt-hover)}
.bt-co-node:focus-visible{outline:2px solid var(--bt-accent);outline-offset:2px}
.bt-co-node[aria-pressed=true]{border-color:var(--bt-accent)}
.bt-co-light{flex:none;width:8px;height:8px;border-radius:50%;background:var(--bt-ink-3)}
.bt-co-light[data-level=ok]{background:var(--bt-green)}
.bt-co-light[data-level=bad]{background:var(--bt-danger)}
.bt-co-name{display:inline-flex;align-items:center;gap:8px;min-width:0}
.bt-co-failure{display:flex;align-items:center;justify-content:space-between;gap:12px;font-size:13px;line-height:18px;color:var(--bt-danger)}
.bt-co-totals{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:8px}
.bt-co-total{display:flex;flex-direction:column;gap:4px;padding:12px 16px;border-radius:12px;background:var(--bt-card);border:.5px solid var(--bt-line)}
.bt-co-total>span{font-size:12px;line-height:16px;color:var(--bt-ink-2)}
.bt-co-total>b{font-size:16px;line-height:22px;font-weight:600;font-variant-numeric:tabular-nums}
.bt-co-meter{flex:none;width:96px;height:6px;border-radius:999px;background:var(--bt-hover);overflow:hidden}
.bt-co-meter>span{display:block;height:100%;border-radius:999px;background:var(--bt-accent)}
.bt-co-money{min-width:88px;font-variant-numeric:tabular-nums}
.bt-co-pages{display:flex;justify-content:center;gap:8px}
@media (max-width:640px){.bt-co-meter{display:none}}
`

/** On-demand connector and computer lists for one verified account. */
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Button, IconChevronDownOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { MuseAccountComputers, MuseConnectorStates } from '@deepseek-ai/dsh-muse-account/types'
import type { MuseAccountInjected, MuseAccountSectionProps } from './MuseAccountSection.tsx'
import type { MuseAccountLocaleKey } from './locales.ts'
import css from './MuseAccountSection.module.css'

type Section = 'connectorStates' | 'computers'
type Connector = MuseConnectorStates['connectors'][number]
type Props = Pick<MuseAccountSectionProps, 't'> & {
  readonly computers: MuseAccountInjected['computers']
  readonly connectorStates: MuseAccountInjected['connectorStates']
  readonly computersUrl: string | undefined
  readonly timeoutMs: number
  readonly onInvalidSession: () => void
  readonly openInBrowser: (url: string) => void
}

type Result = {
  readonly section: Section
  readonly value: 'loading' | 'failed' | MuseAccountComputers | MuseConnectorStates
}

const connectorNames: Record<Connector['id'], MuseAccountLocaleKey> = {
  nexus: 'connectorNexus', 'drama-shell': 'connectorDramaShell', jubian: 'connectorJubian', 'jubian-billing': 'connectorBilling',
}

const connectorLabels: Record<Connector['state'], MuseAccountLocaleKey> = {
  ready: 'connectorReady', none: 'connectorMissing', expired: 'connectorExpired', failed: 'connectorFailed',
}

const platforms = { darwin: 'computerMac', win32: 'computerWindows', linux: 'computerLinux' } as const

/** Accept only the Host's credential-free settings page for this connector. */
function settingsPage({ id, page }: Connector): boolean {
  let url: URL
  try { url = new URL(page) }
  catch (_error) { return false }
  return (url.protocol === 'https:' ||
    (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)))
    && page === url.origin + '/console/connectors?c=' + id
}

function ConnectionsList({ value, t, openInBrowser }: Pick<Props, 't' | 'openInBrowser'> & Pick<Result, 'value'>) {
  if (value === 'loading' || value === 'failed') {
    return <p className={css.status} role="status">{t(value === 'loading' ? 'connectionsLoading' : 'connectionsFailed')}</p>
  }
  if ('connectors' in value) {
    // The console's old direct login cannot describe this device's official MCP key.
    const connectors = value.connectors.filter(connector => connector.id !== 'jubian')
    if (connectors.length === 0) return <p className={css.status} role="status">{t('connectorsEmpty')}</p>
    return <ul className={css.connectionList}>{connectors.map((connector) => {
      const name = t(connectorNames[connector.id])
      return <li key={connector.id}>
        <span className={css.connectionName}>{name}</span>
        <span className={css.connectionStatus}>{t(connectorLabels[connector.state])}</span>
        {settingsPage(connector) && <Button size="sm" aria-label={t('connectorOpenNamed', { name })}
          onClick={() => { openInBrowser(connector.page) }}>{t('connectorOpen')}</Button>}
      </li>
    })}</ul>
  }
  if (value.devices.length === 0) return <p className={css.status} role="status">{t('computersEmpty')}</p>
  return <ul className={css.connectionList}>{value.devices.map((device) => {
    const platform = device.platform === 'darwin' || device.platform === 'win32' || device.platform === 'linux'
      ? t(platforms[device.platform]) : undefined
    const date = device.lastSeenAt === null ? undefined : new Date(device.lastSeenAt)
      .toLocaleString(t('numberLocale'), { dateStyle: 'medium', timeStyle: 'short' })
    return <li key={device.id}>
      <span className={css.connectionName}>
        <bdi>{device.name || t('computerUnnamed')}</bdi>
        {platform !== undefined && <span className={css.connectionStatus}>{platform}</span>}
      </span>
      <span className={css.connectionStatus}>
        {t(device.state === 'online' ? 'computerOnline' : 'computerOffline')}
        {date !== undefined && device.state === 'offline' && <span>{t('computerLastSeen', { date })}</span>}
      </span>
    </li>
  })}</ul>
}

/**
 * Read a single list in response to a click. Closing it, changing accounts or timing out drops any late answer.
 * @param props - Verified identity's read methods, optional website and localized settings actions.
 * @returns Two independent settings actions with a shared inline list, or nothing on older Hosts.
 */
export function MuseAccountConnections(props: Props): ReactNode {
  const { t, timeoutMs, computersUrl, openInBrowser, onInvalidSession } = props
  const [result, setResult] = useState<Result>()
  const current = useRef<{ timer: ReturnType<typeof setTimeout> } | undefined>(undefined)
  const id = useId()

  function cancel(): void {
    clearTimeout(current.current?.timer)
    current.current = undefined
  }

  useLayoutEffect(() => cancel, [])

  async function load(section: Section): Promise<void> {
    const read = props[section]
    if (!read) return
    cancel()
    setResult({ section, value: 'loading' })
    const request = { timer: setTimeout(() => {
      current.current = undefined
      setResult({ section, value: 'failed' })
    }, timeoutMs) }
    current.current = request
    try {
      const response = await read()
      if (current.current !== request) return
      if (response.ok) setResult({ section, value: response.value })
      else if (response.code === 'muse-account/invalid-credentials' || response.code === 'muse-connector/sign-in-required') {
        onInvalidSession()
      } else setResult({ section, value: 'failed' })
    } catch {
      // Transport messages and connector failure reasons can contain private provider details.
      if (current.current === request) setResult({ section, value: 'failed' })
    } finally {
      if (current.current === request) cancel()
    }
  }

  if (!props.computers && !props.connectorStates) return null
  return <div className={css.group}>
    <div className={css.actions}>
      {(['connectorStates', 'computers'] as const).map((section) => {
        if (!props[section]) return null
        const open = result?.section === section
        return <Button key={section} variant="outline" size="sm" aria-expanded={open} aria-controls={open ? id : undefined}
          className={css.disclosure} onClick={() => {
            if (!open) void load(section)
            else { cancel(); setResult(undefined) }
          }}>
          {t(section)}<IconChevronDownOutlineRegular size={12} />
        </Button>
      })}
    </div>
    {result !== undefined && <section id={id} aria-label={t(result.section)} aria-busy={result.value === 'loading'}
      className={css.connections}>
      <ConnectionsList value={result.value} t={t} openInBrowser={openInBrowser} />
      <div className={css.actions}>
        {result.value !== 'loading' && <Button size="sm" variant="outline" onClick={() => { void load(result.section) }}>
          {t(result.value === 'failed' ? 'retry' : 'connectionsRefresh')}
        </Button>}
        {result.section === 'computers' && computersUrl !== undefined && <Button size="sm" variant="outline"
          onClick={() => { openInBrowser(computersUrl) }}>{t('computersOpen')}</Button>}
      </div>
    </section>}
  </div>
}

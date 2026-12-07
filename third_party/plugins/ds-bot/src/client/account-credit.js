/** Watch the current Muse login's credit for the desktop sidebar. */

/**
 * Keep the quota bar current across refreshes and account changes.
 * @param {object} remote Client Remote with the Muse account service.
 * @param {number} intervalMs Polling interval in milliseconds.
 * @param {function} publish Set the displayed credit or clear it with null.
 * @param {function} onError Report a failed call for the current account.
 * @returns {{refresh: function, dispose: function}} Refresh and release the watch.
 */
export function watchCredit(remote, intervalMs, publish, onError) {
  let active = true
  let revision = 0
  const refresh = () => {
    if (!active || typeof remote.museAccount?.credit !== 'function') return
    const read = ++revision
    void remote.museAccount.credit().then(
      (result) => { if (active && read === revision) publish(result.ok ? result.value : null) },
      (error) => {
        if (!active || read !== revision) return
        publish(null)
        onError(error)
      },
    )
  }
  const off = remote.$on('muse-account/session-changed', () => {
    revision += 1
    publish(null)
    refresh()
  })
  const timer = setInterval(refresh, intervalMs)
  refresh()
  return { refresh, dispose() {
    if (!active) return
    active = false
    clearInterval(timer)
    off()
    publish(null)
  } }
}

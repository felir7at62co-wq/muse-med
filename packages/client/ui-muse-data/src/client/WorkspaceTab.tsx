/** The right sidebar's workspace tab: the folder of the current conversation and a way to add one. */
import { useState } from 'react'
import { Button, IconFolderOpenOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime, PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots'
import { workspaceDisplayTitle } from '@deepseek-ai/dsh-api-workspace-controller/default-workspace'
import type { IWorkspaces } from '@deepseek-ai/dsh-api-workspace-controller/client'
import css from './WorkspaceTab.module.css'

/**
 * Run one user action at a time and remember whether it failed.
 * @returns The busy and failed flags and the runner.
 */
function useAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  return { busy, error, run: async (action: () => Promise<void>) => {
    if (busy) return
    setBusy(true); setError(false)
    try { await action() } catch { setError(true) } finally { setBusy(false) }
  } }
}

/**
 * Show the workspace attached to the current conversation and open the directory picker.
 * @param props - The right-sidebar tab and workspace actions.
 * @returns The workspace tab body.
 */
export function WorkspaceTab({ sessionId, t, useWorkspaceList, useDirectoryFlow, addWorkspace, renderSlot }:
  & PropsRuntime<'sidebar.right.pane.tab'>
  & PropsLocale<'museData'>
  & PropsRenderSlots<'workspace.environment.directoryFlow'>
  & InjectFace<{ hooks: { workspaceList: IWorkspaces['list']; directoryFlow: HostObservable<boolean> }; addWorkspace(path: string): Promise<void> }>) {
  const workspace = useWorkspaceList(list => list.items.find(row => row.sessionIds.includes(sessionId)))
  const directoryFlowAvailable = useDirectoryFlow(available => available)
  const [pick, setPick] = useState(false)
  const [pickerError, setPickerError] = useState(false)
  const act = useAction()
  return <section className={css.workspaceTab} aria-label={t('workspaceTab')}>
    {workspace && <div className={css.workspaceFolder}>
      <span className={css.workspaceIcon}><IconFolderOpenOutlineRegular size={18} /></span>
      <div className={css.workspaceDetails}>
        <strong>{workspaceDisplayTitle(workspace.title, t('workspace.defaultName'))}</strong>
        <span className={css.workspacePath}>{workspace.path}</span>
      </div>
    </div>}
    <Button variant="ghost" size="sm" disabled={!directoryFlowAvailable || act.busy} onClick={() => { setPickerError(false); setPick(true) }}>
      {t('addWorkspace')}
    </Button>
    {renderSlot('workspace.environment.directoryFlow', {
      open: pick && directoryFlowAvailable, busy: act.busy,
      onPicked: (path) => { setPick(false); void act.run(() => addWorkspace(path)) },
      onCancel: () => { setPick(false) }, onError: () => { setPick(false); setPickerError(true) },
    })}
    {(act.error || pickerError) && <small role="alert">{t('workspaceUnavailable')}</small>}
  </section>
}

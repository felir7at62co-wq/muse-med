/** Shared settings viewing state for its mouse and command entry points. */
import { defineStore, type EngineStoreHandle } from '@deepseek-ai/dsh-client-store'
import type { SettingsSectionId } from '@deepseek-ai/dsh-client-ui-settings/client'

type State = { open: boolean; activeId: SettingsSectionId | undefined }
type Actions = {
  open(draft: State): void
  close(draft: State): void
  select(draft: State, id: SettingsSectionId): void
  openSection(draft: State, id: SettingsSectionId): void
}

/**
 * Declare the settings dialog state and its complete mutation API.
 * @returns one root-scoped store handle for the settings shell.
 */
export function createSettingsShellStore(): EngineStoreHandle<State, Actions> {
  return defineStore({
    init: (): State => ({ open: false, activeId: undefined }),
    actions: {
      open: (d) => { d.open = true },
      close: (d) => { d.open = false; d.activeId = undefined },
      select: (d, id) => { d.activeId = id },
      openSection: (d, id) => { d.activeId = id; d.open = true },
    },
  })
}

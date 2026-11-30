/** Navigation supplied by the mounted settings shell. */
import type { SettingsSectionId } from './slots.ts'

/** Open the settings dialog without changing the current conversation. */
export interface SettingsNavigation {
  /**
   * Check the live section registry while the shell is available.
   * @param sectionId - Registered section identifier to look up.
   * @returns Whether the shell can open the section.
   */
  hasSection(sectionId: SettingsSectionId): boolean
  /**
   * Open settings on the requested section or use the normal default.
   * @param sectionId - Registered section identifier, or omit it to open Settings.
   * @returns Whether the shell accepted the request. An unavailable section leaves the dialog unchanged.
   */
  open(sectionId?: SettingsSectionId): boolean
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Navigation present only while the settings shell is mounted and authorized. */
    settingsNavigation: SettingsNavigation
  }
}

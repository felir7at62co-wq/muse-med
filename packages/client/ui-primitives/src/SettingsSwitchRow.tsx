/* Shared appearance for a controlled preference in the general settings list. */
import type { ReactNode } from 'react'
import { Switch } from './Switch.tsx'
import css from './SettingsSwitchRow.module.css'

/**
 * Show the same localized name on screen and on the accessible switch.
 * @param props - Caller-owned copy, accepted value, mutation state and change request.
 * @returns A preference row with an optional inline failure notice.
 */
export function SettingsSwitchRow({ label, description, note, error, checked, disabled, hideSwitch, onChange }: {
  label: string
  description: string
  note?: string | undefined
  error?: ReactNode
  hideSwitch?: boolean
  checked: boolean
  disabled: boolean
  onChange: (next: boolean) => void
}) {
  return <div className={css.row}>
    <div>
      <div className={css.title}>{label}</div>
      <div className={css.description}>{description}</div>
      {note !== undefined && <div className={css.description}>{note}</div>}
      {error != null && <div role="alert">{error}</div>}
    </div>
    {!hideSwitch && <Switch label={label} checked={checked} disabled={disabled} onChange={onChange} />}
  </div>
}

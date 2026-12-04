/** The rank card's date panel: date choices, and a calendar that picks one day or a range of Beijing days. */
import { useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { DATE_PRESETS, presetDates, presetOf, shiftDay, spanDays, type DatePreset } from './rank-model.ts'
import type { Text } from './resources.ts'
import css from './DrawerData.module.css'

type Key = Parameters<Text>[0]
const PRESET_NAMES: Record<Exclude<DatePreset, 'latest'>, Key> = { week: 'dateWeek', days30: 'dateDays30', month: 'dateMonth', pick: 'datePick' }
/** 2024-01-01 is a Monday; the calendar's weeks start on Monday. */
const MONDAY = Date.UTC(2024, 0, 1)
const DAY_MS = 86_400_000

/** What the panel needs: the current dates, today, the longest range and how the list reads no dates. */
export interface DatePanelProps {
  t: Text
  /** The chosen dates; null on both for the list's default dates. */
  from: string | null
  to: string | null
  /** Today's Beijing date; later days cannot be picked. */
  today: string
  /** Most days one range may span. */
  maxDays: number
  /** Whether the list is a whole collection, whose default dates are every collection date rather than the latest day. */
  collected: boolean
  /** Apply dates, or null for the list's default dates. */
  choose: (dates: { from: string; to: string } | null) => void
}

/**
 * Date choices and a calendar for picking days.
 * @param props - The current dates, today, the longest range and where a choice goes.
 * @returns The panel.
 */
export function DatePanel({ t, from, to, today, maxDays, collected, choose }: DatePanelProps) {
  const preset = presetOf({ from, to }, today)
  const [picking, setPicking] = useState(preset === 'pick')
  const [draft, setDraft] = useState({ from: from ?? today, to: to ?? today })
  const [anchor, setAnchor] = useState<string | null>(null)
  const [month, setMonth] = useState((to ?? today).slice(0, 7))
  const tooLong = spanDays(draft.from, draft.to) > maxDays
  const name = (value: DatePreset) => (value === 'latest' ? t(collected ? 'dateAll' : 'dateLatest') : t(PRESET_NAMES[value]))
  const pickDay = (day: string) => {
    if (anchor === null) {
      setAnchor(day)
      setDraft({ from: day, to: day })
    } else {
      setAnchor(null)
      setDraft(day < anchor ? { from: day, to: anchor } : { from: anchor, to: day })
    }
  }
  return <div className={css.panel} role="group" aria-label={t('datePanel')}>
    <div className={css.chips}>
      {DATE_PRESETS.map(value => <button key={value} type="button" className={css.chip} aria-pressed={picking ? value === 'pick' : value === preset}
        onClick={() => { if (value === 'pick') setPicking(true); else choose(presetDates(value, today)) }}>{name(value)}</button>)}
    </div>
    {picking && <>
      <Calendar t={t} month={month} setMonth={setMonth} today={today} draft={draft} pick={pickDay} />
      <p className={css.quiet}>{draft.from === draft.to ? draft.from : t('dateRange', { from: draft.from, to: draft.to })}</p>
      <div className={css.panelFoot}>
        <small className={tooLong ? css.warn : css.quiet}>{tooLong ? t('dateTooLong', { days: String(maxDays) }) : t('dateHint')}</small>
        <Button size="sm" disabled={tooLong} onClick={() => { choose(draft) }}>{t('dateDone')}</Button>
      </div>
    </>}
  </div>
}

function Calendar({ t, month, setMonth, today, draft, pick }: {
  t: Text
  month: string
  setMonth: (month: string) => void
  today: string
  draft: { from: string; to: string }
  pick: (day: string) => void
}) {
  const locale = t('numberLocale')
  const first = `${month}-01`
  const year = Number(month.slice(0, 4))
  const index = Number(month.slice(5, 7)) - 1
  const days = new Date(Date.UTC(year, index + 1, 0)).getUTCDate()
  const lead = (new Date(Date.UTC(year, index, 1)).getUTCDay() + 6) % 7
  const title = new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'long', timeZone: 'UTC' }).format(Date.UTC(year, index, 1))
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'narrow', timeZone: 'UTC' })
  const other = (step: number) => new Date(Date.UTC(year, index + step, 1)).toISOString().slice(0, 7)
  return <div className={css.calendar}>
    <div className={css.calendarHead}>
      <button type="button" className={css.step} aria-label={t('monthPrevious')} onClick={() => { setMonth(other(-1)) }}><Chevron turn={180} /></button>
      <strong>{title}</strong>
      <button type="button" className={css.step} aria-label={t('monthNext')} disabled={other(1) > today.slice(0, 7)} onClick={() => { setMonth(other(1)) }}><Chevron turn={0} /></button>
    </div>
    <div className={css.days} role="group" aria-label={title}>
      {Array.from({ length: 7 }, (_, n) => <span key={`w${n}`} className={css.weekday} aria-hidden="true">{weekday.format(MONDAY + n * DAY_MS)}</span>)}
      {Array.from({ length: lead }, (_, n) => <span key={`l${n}`} />)}
      {Array.from({ length: days }, (_, n) => {
        const day = shiftDay(first, n)
        const end = day === draft.from || day === draft.to
        const inside = day > draft.from && day < draft.to
        return <button key={day} type="button" className={`${css.day} ${end ? css.dayEnd : inside ? css.dayIn : ''}`} aria-pressed={end || inside}
          aria-label={day} disabled={day > today} onClick={() => { pick(day) }}>{n + 1}</button>
      })}
    </div>
  </div>
}

/**
 * A small chevron.
 * @param props - `turn` degrees: 0 points right, 90 down, 180 left.
 * @returns The icon.
 */
export function Chevron({ turn }: { turn: number }) {
  return <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
    style={{ transform: `rotate(${turn}deg)` }}><path d="m9 6 6 6-6 6" /></svg>
}

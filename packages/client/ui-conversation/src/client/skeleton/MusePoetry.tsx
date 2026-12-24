/** Whole-verse transitions for the Muse blank Session. The product mark stays in place. */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import css from './MusePoetry.module.css'

interface VerseFrame {
  verse: string
  phase?: 'out' | 'in'
}

/**
 * Rotate complete verses until the person engages the composer.
 * @param props - Newline-delimited verses and theme-aware product mark.
 * @returns A decorative greeting and a complete verse for assistive reading.
 */
export function MusePoetry({ text, mark }: { text: string; mark: ReactNode }): ReactNode {
  const root = useRef<HTMLSpanElement>(null)
  const [frame, setFrame] = useState<VerseFrame>(() => ({ verse: text.split('\n', 1)[0] ?? '' }))
  useEffect(() => {
    const verses = text.split('\n').filter(verse => verse.trim().length > 0)
    const media = window.matchMedia('(prefers-reduced-motion: reduce)')
    const seat = root.current?.closest('[data-composer-seat]')
    let cycle: ReturnType<typeof setInterval> | undefined
    let swap: ReturnType<typeof setTimeout> | undefined
    let index = 0
    let editing = false

    const stop = () => {
      clearInterval(cycle)
      clearTimeout(swap)
    }
    const refresh = () => {
      stop()
      setFrame({ verse: verses[index] ?? '' })
      if (verses.length < 2 || editing || document.hidden || media.matches) return
      cycle = setInterval(() => {
        setFrame({ verse: verses[index] ?? '', phase: 'out' })
        swap = setTimeout(() => {
          index = (index + 1) % verses.length
          setFrame({ verse: verses[index] ?? '', phase: 'in' })
        }, 240)
      }, 3800)
    }

    // Desktop autofocuses the editor on launch. Only deliberate interaction in
    // this composer pauses its greeting, including IME input before the first edit.
    const interact = (event: Event) => {
      if (!(event.target instanceof Element)) return
      const editor = event.target.closest('[data-composer-input]')
      const cardClick = event.type === 'click' && event.target.closest('[data-composer-card]')
        && !event.target.closest('button, a, [data-composer-overlay]')
        && seat?.contains(document.activeElement) && document.activeElement?.matches('[data-composer-input]')
      if (!editor && !cardClick) return
      const next = event.type !== 'focusout'
      if (next === editing) return
      editing = next
      refresh()
    }
    const events = ['click', 'compositionstart', 'beforeinput', 'input', 'focusout']
    for (const event of events) seat?.addEventListener(event, interact, true)
    media.addEventListener('change', refresh)
    document.addEventListener('visibilitychange', refresh)
    refresh()
    return () => {
      stop()
      for (const event of events) seat?.removeEventListener(event, interact, true)
      media.removeEventListener('change', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [text])
  return <span ref={root} className={css.root} data-muse-poetry="">
    <span className={css.row} aria-hidden="true">
      {mark}
      <span className={css.line} data-verse-phase={frame.phase}>
        <span data-muse-poetry-line="">{frame.verse}</span>
      </span>
    </span>
    <span className={css.accessible} aria-live="off">{frame.verse}</span>
  </span>
}

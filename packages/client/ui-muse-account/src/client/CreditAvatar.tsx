/** Personal space's monochrome halftone, animated without a JavaScript frame loop. */

import type { ReactNode } from 'react'
import type { AccountCredit } from './account-credit.ts'
import { spaceMarks } from './space-mark.ts'
import css from './CreditAvatar.module.css'

/**
 * Keep a neutral mark for unmetered and unknown accounts. Only a known balance controls density.
 * @param props - Optional credit for the current identity, display size and document visibility.
 * @returns A decorative sphere. Its owner supplies the accessible description.
 */
export function CreditAvatar({ credit, size = 23, visible = true }: {
  readonly credit?: AccountCredit | undefined
  readonly size?: number
  readonly visible?: boolean
}): ReactNode {
  const mark = size < 32 ? spaceMarks.compact : spaceMarks.profile
  const funded = credit?.state === 'funded'
  const count = funded ? Math.ceil(Math.min(1, credit.leftFen / credit.totalFen) * mark.count) : 0
  const state = funded && count === 0 ? 'empty' : credit?.state ?? 'unknown'
  const unmetered = state === 'off' || state === 'record' || state === 'signedOut' || state === 'unallocated'
  const animate = visible && count > 0
  return <svg viewBox="-16 -16 32 32" width={size} height={size} aria-hidden="true" className={css.mark}
    data-muse-credit-state={state} data-moving={animate}>
    <g className={css.ink}>
      {mark.columns.map(({ column, dots, delay }) => <g key={column} className={css.current} style={{ animationDelay: delay }}>
        {dots.map((dot) => {
          const ink = funded ? dot.rank < count : unmetered ? dot.unmetered : dot.middle
          const radius = funded ? dot.radius : dot.shade * (unmetered ? 1.6 : 2)
          return <circle key={dot.rank} cx={dot.x} cy={dot.y}
            r={ink ? radius : dot.shade} opacity={ink ? 1 : 0.19} />
        })}
      </g>)}
    </g>
  </svg>
}

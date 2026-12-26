/** Two optical sizes of the Personal space halftone. Geometry is stable across credit changes. */

interface Grain {
  readonly x: number
  readonly y: number
  readonly radius: number
  readonly shade: number
  readonly column: number
  readonly level: number
  readonly unmetered: boolean
  readonly middle: boolean
}

function halftone(density: number) {
  const grains: Grain[] = []
  const step = 16 / density
  const rows = Math.ceil((density + 1) * 2 / Math.sqrt(3))

  // Keep a gap between the darkest neighbours, including where the staggered screen curves.
  for (let row = -rows; row <= rows; row++) {
    for (let i = -rows; i <= rows; i++) {
      const column = 2 * i + (row & 1)
      const u = column / (2 * density)
      const v = row * Math.sqrt(3) / (2 * density)
      const edge = Math.hypot(u, v)
      if (edge > 1) continue
      const depth = 1 - edge * edge
      const y = v + 0.06 * Math.sin(2.8 * u) * depth
      const x = u - 0.035 * Math.sin(3 * v) * depth
      const falloff = 0.15 * Math.max(0, (edge - 0.84) / 0.16)
      const light = 0.36 + 0.17 * v + 0.12 * u - 0.08 * Math.cos(3 * u - 2 * v)
      const radius = step * Math.max(0.15, Math.min(0.375, light) - falloff)

      // Keep the last few dark dots within the disc, and soften the waterline without random frames.
      const dither = (i * 0.754878 + row * 0.56984) % 1
      const level = v + 0.25 * u + 0.14 * Math.sin(3.75 * u + 2.1)
        + 0.27 * (dither < 0 ? 1 + dither : dither) - Math.max(0, Math.hypot(x, y) - 0.81)
      grains.push({
        x: 15 * x, y: 15 * y, radius, shade: Math.min(radius, 0.21 * step), column, level,
        unmetered: (i - Math.floor(row / 2) - row) % 3 === 0,
        middle: row === 0 && Math.abs(column) <= 2,
      })
    }
  }

  // Adjacent columns move together. A credit update changes only radius and opacity in place.
  const columns = new Map<number, Array<Grain & { rank: number }>>()
  grains.sort((a, b) => b.level - a.level).forEach((grain, rank) => {
    let dots = columns.get(grain.column)
    if (!dots) columns.set(grain.column, dots = [])
    dots.push({ ...grain, rank })
  })
  return {
    count: grains.length,
    columns: Array.from(columns, ([column, dots]) => ({
      column, dots, delay: `${-3.2 - 1.25 * column / density}s`,
    })),
  }
}

/** Coarse enough to resolve individual dots on the launcher and finer in the account header. */
export const spaceMarks = { compact: halftone(5.75), profile: halftone(8) }

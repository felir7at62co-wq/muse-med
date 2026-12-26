/** Two optical sizes of the Personal space halftone. Geometry is stable across credit changes. */

interface Grain {
  readonly x: number
  readonly y: number
  readonly radius: number
  readonly shade: number
  readonly column: number
  readonly level: number
}

function halftone(density: number) {
  const grains: Grain[] = []
  const step = 16 / density
  const rows = Math.ceil((density + 1) * 2 / Math.sqrt(3))

  // Bend a staggered dot screen around the sphere. Small marks face the light at the top left.
  for (let row = -rows; row <= rows; row++) {
    for (let i = -rows; i <= rows; i++) {
      const column = 2 * i + (row & 1)
      const u = column / (2 * density)
      const v = row * Math.sqrt(3) / (2 * density)
      const depth = Math.max(0, Math.min(1, 1.22 - u * u - v * v))
      const y = v + 0.13 * Math.sin(3 * u) * depth + 0.05 * u
      const x = u + 0.06 * Math.sin(3.6 * y) * depth
      const radius = step * Math.max(0.125, Math.min(0.6, 0.42 + 0.31 * v + 0.11 * u + 0.09 * Math.sin(3.6 * u)))
      if (Math.hypot(x, y) > 1 + radius / 32) continue

      // Keep the last few dark dots within the disc, and soften the waterline without random frames.
      const dither = (i * 0.754878 + row * 0.56984) % 1
      const level = v + 0.25 * u + 0.14 * Math.sin(3.75 * u + 2.1)
        + 0.27 * (dither < 0 ? 1 + dither : dither) - Math.max(0, Math.hypot(x, y) - 0.81)
      grains.push({ x: 16 * x, y: 16 * y, radius, shade: Math.min(radius, 0.2 * step), column, level })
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
      column, dots, delay: `${-3.2 - 1.45 * column / density}s`,
    })),
  }
}

/** Coarse enough to resolve individual dots on the launcher and finer in the account header. */
export const spaceMarks = { compact: halftone(5.75), profile: halftone(8) }

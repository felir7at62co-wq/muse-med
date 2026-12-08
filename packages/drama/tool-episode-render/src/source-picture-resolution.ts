/** Report encoded source pixels separately from any export scaling. */

/** One selected shot's observed video dimensions, when they could be measured. */
export interface SourcePictureObservation {
  readonly shot: number
  readonly width?: number | undefined
  readonly height?: number | undefined
}

/**
 * Compare measured source short edges with the explicit project target.
 * @param sources - Selected shots with digest-checked observations where available.
 * @param minimum - Project target for the short edge in pixels.
 * @returns A fact for the existing warning/report flow, without taking any repair action.
 */
export function summarizeSourcePictureResolution(sources: readonly SourcePictureObservation[], minimum: number): {
  readonly ok: boolean
  readonly detail: string
} {
  let ok = sources.length > 0
  const details = sources.map(({ shot, width, height }) => {
    if (width === undefined || height === undefined || !Number.isSafeInteger(width) || !Number.isSafeInteger(height)
      || width <= 0 || height <= 0) {
      ok = false
      return `镜头 ${String(shot)} 尺寸未核实`
    }
    const belowTarget = Math.min(width, height) < minimum
    if (belowTarget) ok = false
    return `镜头 ${String(shot)} ${String(width)}×${String(height)}${belowTarget ? '（低于目标）' : ''}`
  })
  return { ok, detail: `入剪素材像素短边目标 ${String(minimum)}，${details.length === 0
    ? '未取得已绑定的入剪素材' : details.join('、')}。导出画布和实际画面细节需单独核对。` }
}

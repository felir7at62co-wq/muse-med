/**
 * QR codes for the download page: a computer visitor scans the Android card's code with a phone to download there.
 */

import qrcode from 'qrcode-generator'

/**
 * Render one address as an SVG data URL.
 * @param text The address the phone opens.
 * @returns `data:image/svg+xml,…`, safe to place in `img.src`.
 */
export function qrDataUrl(text: string): string {
  const code = qrcode(0, 'M')
  code.addData(text)
  code.make()
  const svg = code.createSvgTag({ cellSize: 4, margin: 0, scalable: true })
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

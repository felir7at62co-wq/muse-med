/**
 * The card→browser bridge for links out of a card. The frame's sandbox lets
 * it open no tab, and a navigation would put another page in the card's
 * place, so the frame helper hands a click on a link out to the card, and the
 * card opens an `https:` address in a new browser tab: on Muse Desktop the
 * window's open handler passes it to the system browser.
 *
 * The frame runs model-written script, so the card decides: only a message
 * from this card's own frame window, still showing the card's document, while
 * the reader is clicking in that frame (see {@link readerIsInFrame}), at most
 * once per interval, and only an absolute `https:` address without user
 * name or password. The new tab gets no opener and no referrer.
 *
 * @module @nagi-ovo/dsh-visualize/client/link-bridge
 */

import { useEffect, useRef, type RefObject } from 'react'
import { LINK_MESSAGE_TYPE } from '../shell.ts'
import { readerIsInFrame } from './prompt-bridge.ts'

/** Longest address a card may open, in UTF-16 code units. */
export const LINK_MAX_CHARS = 2048

/** Minimum gap between two links one frame opens: one click opens one tab. */
export const LINK_INTERVAL_MS = 1000

/**
 * Read one frame message as a request to open a link.
 * @param data - the message payload.
 * @param token - this frame's correlation token.
 * @returns the normalized `https:` address, or undefined when the message is not one the card opens.
 */
export function readLinkMessage(data: unknown, token: string): string | undefined {
  if (typeof data !== 'object' || data === null) return undefined
  const message = data as { type?: unknown; token?: unknown; url?: unknown }
  if (message.type !== LINK_MESSAGE_TYPE || message.token !== token) return undefined
  if (typeof message.url !== 'string' || message.url.length > LINK_MAX_CHARS) return undefined
  let url: URL
  try {
    url = new URL(message.url)
  } catch {
    // Not an absolute address: there is nothing to open.
    return undefined
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return undefined
  return url.href
}

/**
 * Open an address in a new browser tab, without an opener or a referrer.
 * @param url - a normalized `https:` address.
 */
export function openInBrowser(url: string): void {
  window.open(url, '_blank', 'noopener,noreferrer')
}

/**
 * Open the links this frame hands over.
 * @param frameRef - the card's iframe.
 * @param token - the frame's correlation token.
 * @param navigated - whether the frame now shows a page the card did not make.
 * @param open - what opens an accepted address.
 */
export function useLinkRelay(
  frameRef: RefObject<HTMLIFrameElement | null>, token: string, navigated: () => boolean, open: (url: string) => void = openInBrowser,
): void {
  const lastAt = useRef(-Infinity)
  const elsewhere = useRef(navigated)
  elsewhere.current = navigated
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const frame = frameRef.current
      if (frame === null || event.source !== frame.contentWindow || elsewhere.current()) return
      const url = readLinkMessage(event.data, token)
      if (url === undefined || !readerIsInFrame(frame)) return
      const now = performance.now()
      if (now - lastAt.current < LINK_INTERVAL_MS) return
      lastAt.current = now
      open(url)
    }
    addEventListener('message', onMessage)
    return () => removeEventListener('message', onMessage)
  }, [frameRef, token, open])
}

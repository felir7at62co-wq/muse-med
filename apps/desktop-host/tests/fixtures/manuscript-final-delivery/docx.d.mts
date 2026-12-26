/** Word document fixture shared by the real Loader and in-process delivery tests. */
/**
 * Pack the supplied text as the main paragraphs of a Word document.
 * @param text - Main-body lines.
 * @returns Word package with those exact paragraphs.
 */
export function manuscriptDocx(text: string): Uint8Array

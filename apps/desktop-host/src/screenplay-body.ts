/** Detect the broken heredoc boundary observed in exported screenplay dialogue. */
const heredocCommand = /^(?:python(?:[23](?:\.\d+)?)?|node|bash|sh)\s+(?:-s?\s*)?<<-?\s*(['"]?)[A-Za-z_][A-Za-z_0-9]*\1$/u

/**
 * Check for a terminator glued to prose and followed by a shell command outside a fenced code block.
 * @param body - Source Markdown or extracted Word paragraphs.
 * @param source - File name used to locate the affected lines.
 */
export function assertScreenplayBody(body: string, source: string): void {
  let fence = ''
  let boundary = 0
  for (const [index, raw] of body.split(/\r\n|[\r\n]/u).entries()) {
    const line = raw.trim()
    if (!line) continue
    const marker = /^(`{3,}|~{3,})/u.exec(line)?.[1]
    if (fence) {
      if (marker === line && marker.startsWith(fence)) fence = ''
      continue
    }
    if (marker) {
      fence = marker
      boundary = 0
      continue
    }
    if (boundary && heredocCommand.test(line)) {
      throw Error(`screenplay_script_residue: ${source} 第 ${boundary}–${index + 1} 行含有疑似误入正文的 here-document 结束标记和脚本命令。请核对并修正源稿后重新导出。`)
    }
    boundary = /[\p{Script=Han}。！？…，、：；）》」』”’.!?](?:EOF|EOT)$/u.test(line) ? index + 1 : 0
  }
}

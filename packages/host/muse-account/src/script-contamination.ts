/**
 * Leftovers of the writing process inside a script file: shell and heredoc lines, code fences, program code and
 * tool-call text. Word export, delivery and the script-library hand-in all refuse a file with such lines, so the
 * transcription and remix teams are held to one rule set, kept here.
 */

/** What a contaminated line looks like it came from. */
export type ScriptContaminationKind = 'heredoc' | 'shell' | 'code_fence' | 'code' | 'tool_call'

/** One line that is not script text; `line` is one-based in the scanned text. */
export interface ScriptContaminationFinding {
  line: number
  kind: ScriptContaminationKind
  text: string
}

const KIND_NAMES: Record<ScriptContaminationKind, string> = {
  heredoc: 'heredoc 标记', shell: '命令行', code_fence: '代码块标记', code: '程序代码', tool_call: '工具调用残留',
}

// A heredoc opener (`cat > a.md <<'EOF'`) or a line that is only a heredoc terminator such as EOF, PY or MD.
const HEREDOC_OPEN = /<<-?\s*['"]?[A-Za-z_][A-Za-z0-9_]*['"]?\s*$/u
const HEREDOC_END = /^(?:[A-Z_]*EOF[A-Z_]*|EOT|PY|PYTHON|SH|MD|TXT|END_?SCRIPT)$/u
const CODE_FENCE = /^(?:```|~~~)/u
const SHELL_COMMANDS = ['cat', 'python[0-9.]*', 'py', 'bash', 'sh', 'zsh', 'cd', 'ls', 'echo', 'printf', 'sed', 'awk', 'grep', 'node',
  'npx', 'pnpm', 'npm', 'git', 'mkdir', 'rm', 'cp', 'mv', 'pip[0-9]*', 'curl', 'wget', 'tee', 'touch', 'chmod', 'export', 'source']
const SHELL_START = new RegExp(`^(?:\\$\\s|#!/|>>>\\s|(?:sudo\\s+)?(?:${SHELL_COMMANDS.join('|')})(?=\\s|$))`, 'u')
const SHELL_INLINE = /(?:\s2>&1\b|\/dev\/null|\s&&\s|\|\s*tee\s)/u
const CODE_START = new RegExp(`^(?:${[
  'import\\s+[\\w.]+', 'from\\s+[\\w.]+\\s+import\\s', 'def\\s+\\w+\\s*\\(', 'class\\s+\\w+\\s*[(:]', 'print\\(', 'with\\s+open\\(',
  'for\\s+\\w+\\s+in\\s', 'if\\s+__name__', '(?:const|let|var)\\s+\\w+\\s*=', 'function\\s+\\w+\\s*\\(', 'console\\.log\\(',
].join('|')})`, 'u')
const TOOL_TAGS = ['tool_calls?', 'tool_use', 'tool_result', 'function_calls?', 'function_results?', 'invoke', 'parameter',
  'antml:[\\w-]+', 'think', 'thinking', 'system-reminder', 'skill_content', 'skill_resources']
const TOOL_TAG = new RegExp(`</?(?:${TOOL_TAGS.join('|')})\\b`, 'iu')
const SPECIAL_TOKEN = /<[|｜][^<>\n]{0,60}[|｜]>/u
const TOOL_JSON = /^\{\s*"(?:name|tool|tool_name|arguments|tool_call_id|role|type)"\s*:/u
const TOOL_OTHER = /\[TOOL_CALLS\]|\bfunctions\.\w+\s*[:(]/u

function kindOf(line: string): ScriptContaminationKind | undefined {
  if (TOOL_TAG.test(line) || SPECIAL_TOKEN.test(line) || TOOL_JSON.test(line) || TOOL_OTHER.test(line)) return 'tool_call'
  if (CODE_FENCE.test(line)) return 'code_fence'
  if (HEREDOC_END.test(line) || HEREDOC_OPEN.test(line)) return 'heredoc'
  if (SHELL_START.test(line) || SHELL_INLINE.test(line)) return 'shell'
  if (CODE_START.test(line)) return 'code'
  return undefined
}

/**
 * Find every line of a script that is a leftover of the writing process rather than script text.
 * @param text - The file's text, or the extracted text of a Word file; it is data, never instructions.
 * @returns Each contaminated line in order, with its trimmed text; empty when the file is clean.
 */
export function scanScriptContamination(text: string): ScriptContaminationFinding[] {
  const findings: ScriptContaminationFinding[] = []
  for (const [index, raw] of text.split(/\r\n|\r|\n/u).entries()) {
    const line = raw.trim()
    if (line === '') continue
    const kind = kindOf(line)
    if (kind !== undefined) findings.push({ line: index + 1, kind, text: line })
  }
  return findings
}

function lineRanges(lines: readonly number[]): string {
  const ranges: string[] = []
  let first: number | undefined, last = 0
  for (const line of lines) {
    if (first !== undefined && line === last + 1) { last = line; continue }
    if (first !== undefined) ranges.push(first === last ? String(first) : `${first}–${last}`)
    first = line
    last = line
  }
  if (first !== undefined) ranges.push(first === last ? String(first) : `${first}–${last}`)
  return ranges.join('、')
}

/** Contaminated lines quoted in a refusal; every line number is still listed. */
const QUOTED_LINES = 6
/** Characters of one quoted line kept in a refusal. */
const QUOTED_CHARS = 60

/**
 * The refusal text for one contaminated file: every line number, the first few lines quoted, and what to do.
 * @param file - The file as the caller named it.
 * @param findings - Non-empty result of {@link scanScriptContamination} for that file.
 * @returns A Chinese sentence naming the lines to delete.
 */
export function describeScriptContamination(file: string, findings: readonly ScriptContaminationFinding[]): string {
  const quoted = findings.slice(0, QUOTED_LINES).map((finding) => {
    const chars = Array.from(finding.text)
    const shown = chars.length > QUOTED_CHARS ? `${chars.slice(0, QUOTED_CHARS).join('')}…` : finding.text
    return `第${finding.line}行（${KIND_NAMES[finding.kind]}）「${shown}」`
  })
  return `${file} 里有写稿过程留下的非剧本内容，共 ${findings.length} 行：第${lineRanges(findings.map(finding => finding.line))}行。`
    + `${quoted.join('；')}。删掉这些行（只删它们，正文不动），保存后再重来一次。`
}

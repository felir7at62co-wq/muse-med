/** Writing-process leftovers are found by line, and real script text is left alone. */
import { expect, it } from 'vitest'
import { describeScriptContamination, scanScriptContamination } from '../src/script-contamination.ts'

it('leaves screenplay, novel-adaptation and remix text alone', () => {
  const script = [
    '# 第1集', '', '1-1 宴会厅 夜 内', '人物：沈玉兰、沈曼妮、Tony', '▲沈曼妮端着两盏桂花酿快步走来。',
    '沈曼妮（OS）：姐，尝尝，今年的新酿。', 'Tony：OK，我去拿 3 万块。', '**【下集钩子】**沈玉兰把杯子推了回去。',
    '> 闪回', '- 《三万块》第 26 号', '---', '【字幕：三年后】', '旁白：那年冬天，煤窑塌了。',
  ].join('\n')
  expect(scanScriptContamination(script)).toEqual([])
})

it('finds heredoc, shell, fence, code and tool-call lines with their line numbers', () => {
  const text = [
    '第1集', "cat > 第1集.md <<'EOF'", '▲门开了。', 'EOF', 'python3 - <<\'PY\'', 'import os', 'PY', '```markdown', '```',
    'python', '$ ls -la', '<｜tool▁calls▁begin｜>', '{"name": "write_file", "arguments": {}}', '</tool_call>',
    '甲：好。 2>&1',
  ].join('\n')
  expect(scanScriptContamination(text).map(finding => [finding.line, finding.kind])).toEqual([
    [2, 'heredoc'], [4, 'heredoc'], [5, 'heredoc'], [6, 'code'], [7, 'heredoc'], [8, 'code_fence'], [9, 'code_fence'],
    [10, 'shell'], [11, 'shell'], [12, 'tool_call'], [13, 'tool_call'], [14, 'tool_call'], [15, 'shell'],
  ])
})

it('lists every line number as ranges and quotes the first lines', () => {
  const findings = scanScriptContamination(['第1集', 'EOF', '```', '```', '▲门开了。', 'python'].join('\n'))
  const refusal = describeScriptContamination('第1集.md', findings)
  expect(refusal).toContain('共 4 行：第2–4、6行')
  expect(refusal).toContain('第2行（heredoc 标记）「EOF」')
  expect(refusal).toContain('第6行（命令行）「python」')
})

it('quotes at most 60 characters from a process line while retaining all affected line numbers', () => {
  const details = 'x'.repeat(65)
  const text = ['python ' + details, '▲门开了。', 'EOF', 'PY', 'EOF', 'PY', 'EOF', 'PY'].join('\n')
  const guidance = describeScriptContamination('第1集.md', scanScriptContamination(text))
  expect(guidance).toContain('共 7 行：第1、3–8行')
  expect(guidance).toContain('「python ' + 'x'.repeat(53) + '…」')
  expect(guidance).not.toContain('第8行（')
})

it('lists all affected lines and keep long excerpts to sixty characters', () => {
  const command = `echo ${'字'.repeat(70)}`
  const findings = scanScriptContamination(['第1集', command, '', 'EOF', 'python'].join('\n'))
  const refusal = describeScriptContamination('第1集.md', findings)
  expect(refusal).toContain('第2、4–5行')
  expect(refusal).toContain(`第2行（命令行）「echo ${'字'.repeat(55)}…」`)
  expect(refusal).not.toContain(command)
})

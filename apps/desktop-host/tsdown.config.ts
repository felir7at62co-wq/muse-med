import { defineConfig } from 'tsdown'

export default defineConfig(['index', 'cli', 'retired-bot', 'product-drama-settings', 'delegation-policy', 'native-preset', 'creation-policy', 'editing-policy', 'craft', 'machine-context', 'file-history', 'bot-trash', 'bot-trash-cli', 'journal-log', 'creation-skills', 'short-drama-guidance', 'feishu-migration', 'manuscript-revisions', 'manuscript-continuity-preset', 'manuscript-source-review', 'source-recovery', 'jianying-draft', 'office', 'computer-use', 'computer-input-worker', 'workspace-owned-storage', 'workspace-owner-lease', 'workspace-storage-composition', 'workspace-handoff', 'workspace-process-snapshot', 'generation-loop-composition', 'episode-source-authority', 'approved-episode-render', 'episode-render-worker'].map(name => ({
  entry: ['lib/types/' + name + '.js'],
  outDir: 'lib',
  format: ['esm'] as const,
  outputOptions: { codeSplitting: false },
  platform: 'node',
  target: 'es2024',
  fixedExtension: false,
  dts: false,
  clean: false,
})))

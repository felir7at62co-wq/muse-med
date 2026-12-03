#!/bin/zsh
# 列出测试版和本地 main 之间会影响 Muse Dev 的文件。空输出表示无需因代码变化重开。
setopt no_unset pipe_fail

if (( $# != 1 )); then
  print -u2 -- '用法：检查测试版更新.sh 测试版提交号'
  exit 2
fi

repo=$(git -C "${0:A:h}" rev-parse --show-toplevel) || exit 1
built=$(git -C "$repo" rev-parse --verify --end-of-options "$1^{commit}") || exit 1
main=$(git -C "$repo" rev-parse --verify 'refs/heads/main^{commit}') || exit 1

git -C "$repo" diff --name-only -z --no-relative --no-renames --no-ext-diff "$built" "$main" -- |
while IFS= read -r -d '' changed_file; do
  case "/$changed_file" in
    /体验测试/*|/.agents/*|/.claude/*|/.github/*|/.artifacts/*|/docs/*|/website/*|/benchmarks/*|/deploy/*|/services/*|/snapshots/*) continue ;;
    */test/*|*/tests/*|*/__tests__/*|*/fixtures/*|*/__fixtures__/*|*.spec.*|*.test.*|*.e2e.*|*.i18n.yaml) continue ;;
  esac
  # 桌面技能和提示词随产品一起加载，其中的 Markdown 是运行资源。
  case "$changed_file" in
    apps/desktop-host/craft-skills/*|apps/desktop-host/presets/*|*/skills/*|*/prompts/*|*/SKILL.md) ;;
    packages/skill/skill-office/assets/*|third_party/plugins/dsh-visualize/assets/*) ;;
    */docs/*|*.md|*.markdown) continue ;;
  esac
  printf '%s\n' "$changed_file"
done

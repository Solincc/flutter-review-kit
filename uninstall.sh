#!/usr/bin/env bash
set -euo pipefail

for link in \
  "$HOME/.agents/skills/flutter-pre-commit-review" \
  "$HOME/.codex/skills/flutter-pre-commit-review" \
  "$HOME/.claude/skills/flutter-pre-commit-review" \
  "$HOME/.agents/skills/flutter-pre-push-review" \
  "$HOME/.codex/skills/flutter-pre-push-review" \
  "$HOME/.claude/skills/flutter-pre-push-review" \
  "$HOME/.local/bin/flr-review" \
  "$HOME/.config/flutter-review-kit-hooks"
do
  if [[ -L "$link" ]]; then
    rm "$link"
    echo "   removed symlink: $link"
  fi
done

if [[ -f "$HOME/.claude/commands/flutter-review.md" ]]; then
  rm "$HOME/.claude/commands/flutter-review.md"
  echo "   removed command: $HOME/.claude/commands/flutter-review.md"
fi

echo "✅ 已完成卸载清理。"

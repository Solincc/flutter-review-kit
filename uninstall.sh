#!/usr/bin/env bash
set -euo pipefail

for item in \
  "$HOME/.agents/skills/flutter-pre-commit-review" \
  "$HOME/.codex/skills/flutter-pre-commit-review" \
  "$HOME/.claude/skills/flutter-pre-commit-review" \
  "$HOME/.agents/skills/flr" \
  "$HOME/.codex/skills/flr" \
  "$HOME/.claude/skills/flr" \
  "$HOME/.agents/skills/flutter-pre-push-review" \
  "$HOME/.codex/skills/flutter-pre-push-review" \
  "$HOME/.claude/skills/flutter-pre-push-review" \
  "$HOME/.local/bin/flr-review" \
  "$HOME/.config/flutter-review-kit-hooks"
do
  if [[ -L "$item" || -d "$item" ]]; then
    rm -rf "$item"
    echo "   removed: $item"
  fi
done

for cmd_file in \
  "$HOME/.claude/commands/flutter-review.md" \
  "$HOME/.claude/commands/flr.md" \
  "$HOME/.gemini/antigravity/global_workflows/flr.md"
do
  if [[ -f "$cmd_file" ]]; then
    rm "$cmd_file"
    echo "   removed command: $cmd_file"
  fi
done

echo "✅ 已完成卸载清理。"

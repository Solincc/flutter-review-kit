#!/usr/bin/env bash
set -euo pipefail

KIT_ROOT="$(cd "$(dirname "$0")" && pwd)"
SKILL_NAME="flutter-pre-commit-review"
ALIAS_SKILL_NAME="flr"
OLD_SKILL_NAME="flutter-pre-push-review"
SKILL_SRC="$KIT_ROOT/skills/$SKILL_NAME"
ALIAS_SKILL_SRC="$KIT_ROOT/skills/$ALIAS_SKILL_NAME"
BIN_DIR="$HOME/.local/bin"
BIN_LINK="$BIN_DIR/flr-review"

echo "==> 检查基础环境"
if ! command -v node >/dev/null 2>&1; then
  echo "❌ 未检测到 Node.js（需要 Node.js >= 22）。" >&2
  exit 1
fi
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if (( NODE_MAJOR < 22 )); then
  echo "❌ 当前 Node.js 版本为 $(node -v)，需要 >= v22。" >&2
  exit 1
fi
echo "   node: $(node -v) (ok)"
echo "   git:  $(git --version)"

chmod +x "$SKILL_SRC/scripts/pre_commit_guard.mjs"

install_dir() {
  local src="$1"
  local dst="$2"
  mkdir -p "$(dirname "$dst")"
  if [[ -L "$dst" || -d "$dst" ]]; then
    rm -rf "$dst"
  elif [[ -e "$dst" ]]; then
    echo "⚠️  跳过非目录既有路径（请手动确认）: $dst" >&2
    return 0
  fi
  cp -R "$src" "$dst"
  echo "   installed: $dst"
}

link_path() {
  local src="$1"
  local dst="$2"
  mkdir -p "$(dirname "$dst")"
  if [[ -L "$dst" ]]; then
    rm "$dst"
  elif [[ -e "$dst" ]]; then
    echo "⚠️  跳过非软链接既有路径（请手动确认）: $dst" >&2
    return 0
  fi
  ln -s "$src" "$dst"
  echo "   linked: $dst -> $src"
}

# 清理旧版 pre-push 软链接（若存在）
for old_link in \
  "$HOME/.agents/skills/$OLD_SKILL_NAME" \
  "$HOME/.codex/skills/$OLD_SKILL_NAME" \
  "$HOME/.claude/skills/$OLD_SKILL_NAME"
do
  if [[ -L "$old_link" || -d "$old_link" ]]; then
    rm -rf "$old_link"
    echo "   cleaned old skill: $old_link"
  fi
done

echo "==> 安装跨 Agent Skill（Antigravity / Codex 使用真实目录避免软链扫描兼容问题，Claude Code 软链共享）"
install_dir "$SKILL_SRC" "$HOME/.agents/skills/$SKILL_NAME"
chmod +x "$HOME/.agents/skills/$SKILL_NAME/scripts/pre_commit_guard.mjs"
install_dir "$HOME/.agents/skills/$SKILL_NAME" "$HOME/.codex/skills/$SKILL_NAME"
link_path "$HOME/.agents/skills/$SKILL_NAME" "$HOME/.claude/skills/$SKILL_NAME"

if [[ -d "$ALIAS_SKILL_SRC" ]]; then
  install_dir "$ALIAS_SKILL_SRC" "$HOME/.agents/skills/$ALIAS_SKILL_NAME"
  install_dir "$HOME/.agents/skills/$ALIAS_SKILL_NAME" "$HOME/.codex/skills/$ALIAS_SKILL_NAME"
  link_path "$HOME/.agents/skills/$ALIAS_SKILL_NAME" "$HOME/.claude/skills/$ALIAS_SKILL_NAME"
fi

# 清理旧版已废弃的 Antigravity global_workflows/flr.md（现由 skills/flr 原生提供 /flr）
if [[ -f "$HOME/.gemini/antigravity/global_workflows/flr.md" ]]; then
  rm "$HOME/.gemini/antigravity/global_workflows/flr.md"
  echo "   cleaned deprecated workflow: $HOME/.gemini/antigravity/global_workflows/flr.md"
fi

# Claude Code 个人斜杠命令 /flutter-review 与 /flr
mkdir -p "$HOME/.claude/commands"
cat > "$HOME/.claude/commands/flutter-review.md" <<'EOF'
---
description: Run Flutter pre-commit code review (P0/P1 only) before git commit.
---

Load and strictly follow `$HOME/.agents/skills/flutter-pre-commit-review/SKILL.md`.
Run `node "$HOME/.agents/skills/flutter-pre-commit-review/scripts/pre_commit_guard.mjs" --json` first (pass through `--uncommitted`, `--staged`, `--base <ref>`, commit SHA, or path if requested by the user), verify every suspected P0/P1 finding against full file context, group repeated issues by defect class, and report "No P0/P1 findings — ready to git commit." when clean.
EOF
cp "$HOME/.claude/commands/flutter-review.md" "$HOME/.claude/commands/flr.md"
echo "   command: $HOME/.claude/commands/flutter-review.md (+ /flr)"

echo "==> 安装终端提交前预检指令 flr-review"
link_path "$HOME/.agents/skills/$SKILL_NAME/scripts/pre_commit_guard.mjs" "$BIN_LINK"

echo ""
echo "✅ 安装完成！（零仓库修改，未改动任何项目 .git/config 或 .husky）"
if [[ ":$PATH:" != *":$BIN_DIR:"* ]]; then
  echo "提示：如需在终端直接输入 flr-review，可将以下行加入 ~/.zshrc："
  echo "  export PATH=\"\$HOME/.local/bin:\$PATH\""
fi
echo "提交前用法："
echo "  1) 终端秒级确定性扫描：flr-review  （或 flr-review --staged）"
echo "  2) Agent 深度预审：在 Codex / Claude Code(/flutter-review) / Antigravity 新会话运行 flutter-pre-commit-review"

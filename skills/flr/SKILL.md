---
name: flr
description: >-
  Short alias (/flr or $flr) for flutter-pre-commit-review. Use when the user types /flr, $flr,
  or asks for 提交前审查、代码审查、审一下当前分支/提交/模块 (Flutter/Dart P0/P1 pre-commit review).
---

Load and strictly follow `$HOME/.agents/skills/flutter-pre-commit-review/SKILL.md`.

Run `node "$HOME/.agents/skills/flutter-pre-commit-review/scripts/pre_commit_guard.mjs" --json` first (pass through any user-specified scope such as `--uncommitted`, `--staged`, `--base <ref>`, `<commit-sha>`, or `<path>`), verify every suspected P0/P1 finding against full file context, group output into `🔴 阻塞必须修复（P0）` and `🟡 建议修复（P1）`, and output `No P0/P1 findings — ready to git commit.` when clean.

---
name: flr
description: Short alias (/flr or $flr) for flutter-pre-commit-review. Use when the user types /flr, $flr, or asks for 提交前审查、代码审查、审一下当前分支/提交/模块 (Flutter/Dart P0/P1 pre-commit review).
---

Load and strictly follow all 4 stages (including Stage 2 adversarial probes and Stage 4 output format) in `$HOME/.agents/skills/flutter-pre-commit-review/SKILL.md`.

Pass through any user-specified scope or arguments (such as `--uncommitted`, `--staged`, `--base <ref>`, `<commit-sha>`, or `<path>`). Do not skip Stage 2–4 or alter the Stage 4 output format defined in `SKILL.md`.

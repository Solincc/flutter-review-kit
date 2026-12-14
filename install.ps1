$ErrorActionPreference = "Stop"
$KitRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$SkillName = "flutter-pre-commit-review"
$AliasSkillName = "flr"
$SkillSrc = Join-Path $KitRoot "skills\$SkillName"
$AliasSkillSrc = Join-Path $KitRoot "skills\$AliasSkillName"

Write-Host "==> 检查 Node.js 环境"
$NodeVersion = (& node -v)
$NodeMajor = [int]($NodeVersion.TrimStart('v').Split('.')[0])
if ($NodeMajor -lt 22) {
  throw "当前 Node.js 版本为 $NodeVersion，需要 >= v22。"
}
Write-Host "   node: $NodeVersion (ok)"

function Link-Directory([string]$Src, [string]$Dst) {
  $Parent = Split-Path -Parent $Dst
  if (-not (Test-Path $Parent)) { New-Item -ItemType Directory -Path $Parent -Force | Out-Null }
  if (Test-Path $Dst) {
    $Item = Get-Item $Dst -Force
    if ($Item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
      cmd /c rmdir "$Dst" | Out-Null
    } else {
      Write-Warning "跳过非链接既有路径：$Dst"
      return
    }
  }
  New-Item -ItemType Junction -Path $Dst -Target $Src | Out-Null
  Write-Host "   linked: $Dst -> $Src"
}

function Install-Directory([string]$Src, [string]$Dst) {
  $Parent = Split-Path -Parent $Dst
  if (-not (Test-Path $Parent)) { New-Item -ItemType Directory -Path $Parent -Force | Out-Null }
  if (Test-Path $Dst) {
    $Item = Get-Item $Dst -Force
    if ($Item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
      cmd /c rmdir "$Dst" | Out-Null
    } else {
      Remove-Item -Path $Dst -Recurse -Force
    }
  }
  Copy-Item -Path $Src -Destination $Dst -Recurse -Force
  Write-Host "   installed: $Dst"
}

Write-Host "==> 安装跨 Agent Skill（真实目录安装，兼容 Codex 桌面端 / Antigravity / Claude Code）"
$CanonicalDst = Join-Path $HOME ".agents\skills\$SkillName"
Install-Directory $SkillSrc $CanonicalDst
Install-Directory $CanonicalDst (Join-Path $HOME ".codex\skills\$SkillName")
Link-Directory $CanonicalDst (Join-Path $HOME ".claude\skills\$SkillName")

if (Test-Path $AliasSkillSrc) {
  $AliasCanonicalDst = Join-Path $HOME ".agents\skills\$AliasSkillName"
  Install-Directory $AliasSkillSrc $AliasCanonicalDst
  Install-Directory $AliasCanonicalDst (Join-Path $HOME ".codex\skills\$AliasSkillName")
  Link-Directory $AliasCanonicalDst (Join-Path $HOME ".claude\skills\$AliasSkillName")
}

$ClaudeCmdDir = Join-Path $HOME ".claude\commands"
if (-not (Test-Path $ClaudeCmdDir)) { New-Item -ItemType Directory -Path $ClaudeCmdDir -Force | Out-Null }
$CmdBody = @"
---
description: Run Flutter pre-commit code review (P0/P1 only) before git commit.
---

Load and strictly follow `\$HOME/.agents/skills/flutter-pre-commit-review/SKILL.md`.
Run `node "\$HOME/.agents/skills/flutter-pre-commit-review/scripts/pre_commit_guard.mjs" --json` first (pass through `--uncommitted`, `--staged`, `--base <ref>`, commit SHA, or path if requested by the user), verify every suspected P0/P1 finding against full file context, group repeated issues by defect class, and report "No P0/P1 findings — ready to git commit." when clean.
"@
$CmdBody | Set-Content -Path (Join-Path $ClaudeCmdDir "flutter-review.md") -Encoding UTF8
$CmdBody | Set-Content -Path (Join-Path $ClaudeCmdDir "flr.md") -Encoding UTF8

# 提供 Windows 本地 cmd 包装器 ~/.local/bin/flr-review.cmd
$BinDir = Join-Path $HOME ".local\bin"
if (-not (Test-Path $BinDir)) { New-Item -ItemType Directory -Path $BinDir -Force | Out-Null }
@"
@echo off
node "%USERPROFILE%\.agents\skills\$SkillName\scripts\pre_commit_guard.mjs" %*
"@ | Set-Content -Path (Join-Path $BinDir "flr-review.cmd") -Encoding ASCII

Write-Host "✅ 安装完成！提交前可在终端运行 flr-review，或在 Codex / Claude Code(/flutter-review) / Antigravity 中运行 flutter-pre-commit-review。"

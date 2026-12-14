$ErrorActionPreference = "Stop"

foreach ($ItemPath in @(
  (Join-Path $HOME ".agents\skills\flutter-pre-commit-review"),
  (Join-Path $HOME ".codex\skills\flutter-pre-commit-review"),
  (Join-Path $HOME ".claude\skills\flutter-pre-commit-review"),
  (Join-Path $HOME ".agents\skills\flr"),
  (Join-Path $HOME ".codex\skills\flr"),
  (Join-Path $HOME ".claude\skills\flr"),
  (Join-Path $HOME ".agents\skills\flutter-pre-push-review"),
  (Join-Path $HOME ".codex\skills\flutter-pre-push-review"),
  (Join-Path $HOME ".claude\skills\flutter-pre-push-review"),
  (Join-Path $HOME ".local\bin\flr-review.cmd"),
  (Join-Path $HOME ".config\flutter-review-kit-hooks")
)) {
  if (Test-Path $ItemPath) {
    $Item = Get-Item $ItemPath -Force
    if ($Item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
      cmd /c rmdir "$ItemPath" | Out-Null
    } else {
      Remove-Item -Path $ItemPath -Recurse -Force
    }
    Write-Host "   removed: $ItemPath"
  }
}

foreach ($CmdFile in @(
  (Join-Path $HOME ".claude\commands\flutter-review.md"),
  (Join-Path $HOME ".claude\commands\flr.md"),
  (Join-Path $HOME ".gemini\antigravity\global_workflows\flr.md")
)) {
  if (Test-Path $CmdFile) {
    Remove-Item -Path $CmdFile -Force
    Write-Host "   removed command: $CmdFile"
  }
}

Write-Host "✅ 已完成卸载清理。"

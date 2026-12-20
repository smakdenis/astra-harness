#requires -Version 5.1
[CmdletBinding()]
param(
    [string]$ProjectDirectory = (Join-Path $HOME 'AI-Team-Lab'),
    [string]$ConfigDirectory
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$package = Join-Path $PSScriptRoot 'package'
$project = [IO.Path]::GetFullPath($ProjectDirectory)
if (Test-Path -LiteralPath $project) {
    $item = Get-Item -LiteralPath $project -Force
    if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Choose a normal project directory.'
    }
}
$existing = (Test-Path -LiteralPath (Join-Path $project 'opencode.json')) -or
    (Test-Path -LiteralPath (Join-Path $project 'opencode.jsonc'))
if ($existing) {
    $script = Join-Path $package 'Migrate-Team.ps1'
    $arguments = @('-ProjectDirectory', $project, '-FilesOnly')
} else {
    if ((Test-Path -LiteralPath $project) -and @(Get-ChildItem -LiteralPath $project -Force).Count) {
        throw 'This directory contains other files. Specify the team project with -ProjectDirectory.'
    }
    $script = Join-Path $package 'Install-Team.ps1'
    $arguments = @('-TargetDirectory', $project, '-FilesOnly')
}
if ($ConfigDirectory) { $arguments += @('-ConfigDirectory', [IO.Path]::GetFullPath($ConfigDirectory)) }
$engine = (Get-Process -Id $PID).Path
& $engine -NoProfile -ExecutionPolicy Bypass -File $script @arguments
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Write-Host ('Astra Harness ' + (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'VERSION') -Raw).Trim())
Write-Host 'Open TEAM_PROJECT in OpenCode. Reload configuration when current tasks finish.'
exit 0

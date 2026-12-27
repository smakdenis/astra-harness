#requires -Version 5.1
[CmdletBinding()]
param(
    [string]$ProjectDirectory = (Join-Path $HOME 'AI-Team-Lab'),
    [string]$ConfigDirectory,
    [string]$LocalModel = 'plan'
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$runtime=Get-Command node.exe,bun.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $runtime) { throw "Install Node.js LTS or Bun before installing Astra Harness." }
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
if (-not $ConfigDirectory) { $ConfigDirectory = Join-Path $(if($env:XDG_CONFIG_HOME){$env:XDG_CONFIG_HOME}else{Join-Path $HOME '.config'}) 'opencode' }
& $runtime.Source (Join-Path $package 'global-team.cjs') $ConfigDirectory $project --check
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
& $runtime.Source (Join-Path $PSScriptRoot 'tools/safe-update.cjs') --install $project 0 $ConfigDirectory
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
$engine = (Get-Process -Id $PID).Path
& $engine -NoProfile -ExecutionPolicy Bypass -File $script @arguments
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
if (-not $ConfigDirectory) { $ConfigDirectory = Join-Path $(if($env:XDG_CONFIG_HOME){$env:XDG_CONFIG_HOME}else{Join-Path $HOME '.config'}) 'opencode' }
& $runtime.Source (Join-Path $package 'global-team.cjs') $ConfigDirectory $project
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Write-Host ('Astra Harness ' + (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'VERSION') -Raw).Trim())
& $runtime.Source (Join-Path $project '.opencode/helpers/local.cjs') install $LocalModel
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Write-Host 'Open TEAM_PROJECT in OpenCode. Reload configuration when current tasks finish.'
exit 0

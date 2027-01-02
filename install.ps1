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
if (-not $runtime) { throw "Install Node.js LTS or Bun before installing Astral Harness." }
$package = Join-Path $PSScriptRoot 'package'
$project = [IO.Path]::GetFullPath($ProjectDirectory)
if (-not $ConfigDirectory) { $ConfigDirectory = Join-Path $(if($env:XDG_CONFIG_HOME){$env:XDG_CONFIG_HOME}else{Join-Path $HOME '.config'}) 'opencode' }
$ConfigDirectory = [IO.Path]::GetFullPath($ConfigDirectory)
& $runtime.Source (Join-Path $PSScriptRoot 'tools/safe-update.cjs') --install $project 0 $ConfigDirectory
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
& $runtime.Source (Join-Path $package 'install-transaction.cjs') --install $project $ConfigDirectory $LocalModel
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Write-Host ('Astral Harness ' + (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'VERSION') -Raw).Trim() + ' installed')
& $runtime.Source (Join-Path $package 'project/.opencode/helpers/local.cjs') install $LocalModel
if ($LASTEXITCODE -ne 0) { Write-Host 'Astral Harness installed. The separate local model step failed.'; exit $LASTEXITCODE }
Write-Host 'Open TEAM_PROJECT in OpenCode. Reload configuration when current tasks finish.'
exit 0

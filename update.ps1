#requires -Version 5.1
[CmdletBinding()]
param([string]$ProjectDirectory = (Join-Path $HOME 'AI-Team-Lab'), [string]$ConfigDirectory, [string]$LocalModel = 'plan')
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$origin = & git -C $PSScriptRoot remote get-url origin
if ($LASTEXITCODE -ne 0 -or $origin -ne 'https://github.com/smakdenis/astra-harness.git') {
    throw 'Unexpected source repository.'
}
$dirty = & git -C $PSScriptRoot status --porcelain
if ($LASTEXITCODE -ne 0 -or $dirty) { throw 'Save or commit source changes before updating.' }
$branch = & git -C $PSScriptRoot branch --show-current
if ($LASTEXITCODE -ne 0 -or $branch -cnotin @('main','feature/astra-harness-2.0')) { throw 'Use main or feature/astra-harness-2.0.' }
& git -C $PSScriptRoot pull --ff-only origin $branch
if ($LASTEXITCODE -ne 0) { throw 'Source update failed. Installed project was not changed.' }
$engine = (Get-Process -Id $PID).Path
$arguments = @('-ProjectDirectory', $ProjectDirectory, '-LocalModel', $LocalModel)
if ($ConfigDirectory) { $arguments += @('-ConfigDirectory', $ConfigDirectory) }
& $engine -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'install.ps1') @arguments
exit $LASTEXITCODE

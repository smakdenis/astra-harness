#requires -Version 5.1
[CmdletBinding()]
param(
    [string]$TargetDirectory = (Join-Path ([Environment]::GetFolderPath('UserProfile')) 'AI-Team-Lab'),
    [string]$ConfigDirectory,
    [switch]$FilesOnly
)

# Both modes install files only. Sign-in and app updates remain in OpenCode.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$changes = @()
$attempted = @()
$backup = $null
$staging = $null

function Get-TeamHash([string]$File) {
    return (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash
}

function Assert-PlainDirectory([string]$Directory) {
    $item = Get-Item -LiteralPath $Directory -Force
    if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw "Expected a normal directory: $Directory"
    }
}

function Assert-ManagedPath([string]$Root, [string]$Relative) {
    if ($Relative -notmatch '^[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)*$' -or
        ($Relative.Split('/') | Where-Object { $_ -eq '.' -or $_ -eq '..' })) {
        throw "Invalid package path: $Relative"
    }
    $parts = $Relative.Split('/')
    $cursor = $Root
    for ($i = 0; $i -lt $parts.Count; $i++) {
        $cursor = Join-Path $cursor $parts[$i]
        $item = Get-Item -LiteralPath $cursor -Force -ErrorAction SilentlyContinue
        if ($null -eq $item) { continue }
        if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
            ($i -lt ($parts.Count - 1) -and -not $item.PSIsContainer) -or
            ($i -eq ($parts.Count - 1) -and $item.PSIsContainer)) {
            throw "A link or incompatible item occupies the managed path: $cursor"
        }
    }
}

function Test-TeamTargetConflict([string]$Directory, [string]$ConfigHash) {
    $item = Get-Item -LiteralPath $Directory -Force -ErrorAction SilentlyContinue
    if ($null -eq $item) { return $false }
    if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        return $true
    }
    if (Get-Item -LiteralPath (Join-Path $Directory 'opencode.json') -Force -ErrorAction SilentlyContinue) {
        return $true
    }
    $config = Get-Item -LiteralPath (Join-Path $Directory 'opencode.jsonc') -Force -ErrorAction SilentlyContinue
    if ($null -ne $config) {
        if ($config.PSIsContainer -or ($config.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            return $true
        }
        return ((Get-TeamHash $config.FullName) -ne $ConfigHash)
    }
    return (@(Get-ChildItem -LiteralPath $Directory -Force).Count -gt 0)
}

function New-TeamChange([string]$Source, [string]$Root, [string]$Relative, [string]$BackupRelative) {
    Assert-ManagedPath $Root $Relative
    $destination = Join-Path $Root $Relative
    $sourceHash = Get-TeamHash $Source
    $previousHash = $null
    if (Test-Path -LiteralPath $destination -PathType Leaf) {
        $previousHash = Get-TeamHash $destination
        if ($previousHash -eq $sourceHash) { return }
    }
    return [pscustomobject]@{
        Source = $Source
        Root = $Root
        Relative = $Relative
        Destination = $destination
        BackupRelative = $BackupRelative
        Hash = $sourceHash
        PreviousHash = $previousHash
    }
}

try {
    $payload = Join-Path $PSScriptRoot 'project'
    $ui = Join-Path $PSScriptRoot 'ui/team-dots'
    $managedFiles = @(Get-Content -LiteralPath (Join-Path $PSScriptRoot 'project-files.txt') -Encoding UTF8 |
        Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
    if ($managedFiles.Count -lt 7 -or 'opencode.jsonc' -notin $managedFiles) {
        throw 'Invalid package file list.'
    }
    foreach ($relative in $managedFiles) {
        Assert-ManagedPath $payload $relative
        if (-not (Test-Path -LiteralPath (Join-Path $payload $relative) -PathType Leaf)) {
            throw "Missing package file: $relative"
        }
    }
    foreach ($relative in @('init.template.js', 'plugin.toml', 'icons/mark.svg')) {
        Assert-ManagedPath $ui $relative
        if (-not (Test-Path -LiteralPath (Join-Path $ui $relative) -PathType Leaf)) {
            throw "Missing Dots package file: $relative"
        }
    }
    $configSource = Join-Path $payload 'opencode.jsonc'
    $teamConfig = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($configSource))
    if ($teamConfig.default_agent -ne 'astra-auto' -or
        $teamConfig.model -ne 'astra-auto/auto' -or
        $teamConfig.agents.'team-lead'.model -ne 'openai/gpt-6.3-astra#high' -or
        $teamConfig.agents.'team-scout'.model -ne 'openai/gpt-6.1-terra#medium' -or
        $teamConfig.agents.'team-bulk'.model -ne 'vercel/deepseek/deepseek-v4.1-flash-1214' -or
        $teamConfig.agents.'astra-auto'.model -ne $teamConfig.model -or
        $null -eq $teamConfig.agents.'astra-worker' -or
        @($teamConfig.agents.PSObject.Properties).Count -ne 19) {
        throw 'Unexpected configuration in the package.'
    }

    $fullRequested = [IO.Path]::GetFullPath($TargetDirectory)
    if ($fullRequested -eq [IO.Path]::GetPathRoot($fullRequested)) { throw 'Choose a project directory below the drive root.' }
    $requested = $fullRequested.TrimEnd([char[]]@('\', '/'))
    if ([string]::IsNullOrWhiteSpace((Split-Path -Leaf $requested)) -or
        $requested -match '[\x00-\x1f]') { throw 'Choose a project directory.' }
    $target = $requested
    $configHash = Get-TeamHash $configSource
    $suffix = 2
    while (Test-TeamTargetConflict $target $configHash) {
        $target = "$requested-$suffix"
        $suffix++
    }
    if ($target -ne $requested) {
        Write-Host "Existing project preserved. Using: $target"
    }
    $archiveRoot = (Resolve-Path -LiteralPath $PSScriptRoot).Path.TrimEnd([char[]]@('\', '/'))
    if ($target -eq $archiveRoot -or $target.StartsWith($archiveRoot + '\', [StringComparison]::OrdinalIgnoreCase)) {
        throw 'Choose an installation directory outside the extracted package.'
    }
    $null = New-Item -ItemType Directory -Path $target -Force
    Assert-PlainDirectory $target
    $target = (Resolve-Path -LiteralPath $target).Path

    if ([string]::IsNullOrWhiteSpace($ConfigDirectory)) {
        $xdg = [Environment]::GetEnvironmentVariable('XDG_CONFIG_HOME')
        if ([string]::IsNullOrWhiteSpace($xdg)) {
            $xdg = Join-Path ([Environment]::GetFolderPath('UserProfile')) '.config'
        }
        $ConfigDirectory = Join-Path $xdg 'opencode'
    }
    $configRoot = [IO.Path]::GetFullPath($ConfigDirectory)
    $null = New-Item -ItemType Directory -Path $configRoot -Force
    Assert-PlainDirectory $configRoot
    $configRoot = (Resolve-Path -LiteralPath $configRoot).Path

    $staging = Join-Path ([IO.Path]::GetTempPath()) ('ai-team-install-' + [Guid]::NewGuid().ToString('N'))
    $null = New-Item -ItemType Directory -Path $staging
    $rendered = Join-Path $staging 'init.js'
    $template = [IO.File]::ReadAllText((Join-Path $ui 'init.template.js'))
    if ([regex]::Matches($template, '"__AI_TEAM_PROJECT_DIR__"').Count -ne 1) {
        throw 'Unexpected Dots project-path placeholder.'
    }
    $javascriptPath = ConvertTo-Json -InputObject $target -Compress
    [IO.File]::WriteAllText($rendered, $template.Replace('"__AI_TEAM_PROJECT_DIR__"', $javascriptPath), [Text.UTF8Encoding]::new($false))

    # Prepare the complete list before copying over any managed file.
    foreach ($relative in $managedFiles) {
        $change = New-TeamChange (Join-Path $payload $relative) $target $relative ("project/" + $relative)
        if ($null -ne $change) { $changes += $change }
    }
    foreach ($relative in @('plugin.toml', 'icons/mark.svg', 'init.js')) {
        $source = if ($relative -eq 'init.js') { $rendered } else { Join-Path $ui $relative }
        $change = New-TeamChange $source $configRoot ("plugins/team-dots/" + $relative) ("dots/" + $relative)
        if ($null -ne $change) { $changes += $change }
    }

    $oldFiles = @($changes | Where-Object { $null -ne $_.PreviousHash })
    if ($oldFiles.Count -gt 0) {
        $backup = $target + '-backup-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff') + '-' + [Guid]::NewGuid().ToString('N').Substring(0, 6)
        foreach ($change in $oldFiles) {
            $backupPath = Join-Path $backup $change.BackupRelative
            $null = New-Item -ItemType Directory -Path (Split-Path -Parent $backupPath) -Force
            Copy-Item -LiteralPath $change.Destination -Destination $backupPath
            if ((Get-TeamHash $backupPath) -ne $change.PreviousHash) {
                throw "Backup verification failed: $($change.Relative)"
            }
        }
        $locations = @("Project: $target", "Dots: $(Join-Path $configRoot 'plugins/team-dots')") -join [Environment]::NewLine
        [IO.File]::WriteAllText((Join-Path $backup 'locations.txt'), $locations, [Text.UTF8Encoding]::new($false))
        Write-Host "Previous managed files saved in: $backup"
    }

    foreach ($change in $changes) {
        Assert-ManagedPath $change.Root $change.Relative
        if ($null -ne $change.PreviousHash) {
            if ((Get-TeamHash $change.Destination) -ne $change.PreviousHash) {
                throw "File changed during installation: $($change.Relative)"
            }
        } elseif (Test-Path -LiteralPath $change.Destination) {
            throw "New destination occupied during installation: $($change.Relative)"
        }
        $null = New-Item -ItemType Directory -Path (Split-Path -Parent $change.Destination) -Force
        $attempted += $change
        Copy-Item -LiteralPath $change.Source -Destination $change.Destination -Force
        if ((Get-TeamHash $change.Destination) -ne $change.Hash) {
            throw "Installation verification failed: $($change.Relative)"
        }
    }

    Write-Host "TEAM_PROJECT=$target" -ForegroundColor Green
    Write-Host "DOTS_DIRECTORY=$(Join-Path $configRoot 'plugins/team-dots')"
    Write-Host ("Files updated: " + $changes.Count)
    Write-Host 'Open TEAM_PROJECT in OpenCode Desktop after checking compatibility with OpenCode 2.6.7.'
    Write-Host 'Restart OpenCode Desktop and open a new chat in TEAM_PROJECT with astra-auto (astra-auto/auto).'
    Write-Host 'Use your own existing accounts or /connect. See AI-Team-Guide.md.'
    $result = 0
} catch {
    Write-Host ("Installation failed: " + $_.Exception.Message) -ForegroundColor Red
    for ($i = $attempted.Count - 1; $i -ge 0; $i--) {
        $change = $attempted[$i]
        try {
            Assert-ManagedPath $change.Root $change.Relative
            if ($null -ne $change.PreviousHash) {
                Copy-Item -LiteralPath (Join-Path $backup $change.BackupRelative) -Destination $change.Destination -Force
            } elseif (Test-Path -LiteralPath $change.Destination -PathType Leaf) {
                Remove-Item -LiteralPath $change.Destination -Force
            }
        } catch { Write-Host "Restore manually: $($change.Destination)" -ForegroundColor Yellow }
    }
    if ($backup) { Write-Host "Backup: $backup" }
    $result = 1
} finally {
    if ($staging) {
        $tempFile = Join-Path $staging 'init.js'
        if (Test-Path -LiteralPath $tempFile -PathType Leaf) {
            Remove-Item -LiteralPath $tempFile -Force -ErrorAction SilentlyContinue
        }
        if ((Test-Path -LiteralPath $staging -PathType Container) -and
            @(Get-ChildItem -LiteralPath $staging -Force).Count -eq 0) {
            Remove-Item -LiteralPath $staging -ErrorAction SilentlyContinue
        }
    }
}
exit $result

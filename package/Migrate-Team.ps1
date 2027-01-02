#requires -Version 5.1
[CmdletBinding()]
param(
    [string]$ProjectDirectory=(Join-Path ([Environment]::GetFolderPath('UserProfile')) 'AI-Team-Lab'),
    [string]$ConfigDirectory,
    [switch]$FilesOnly,
    [switch]$NativeMerge
)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
$changes=@()
$attempted=@()
$backup=$null
$staging=$null
$files=@(
    '.opencode/plugins/astra-auto/arena.ts',
    '.opencode/plugins/astra-auto/arena-plan.ts',
    '.opencode/plugins/astra-auto/core.ts',
    '.opencode/plugins/astra-auto/parallel.ts',
    '.opencode/plugins/astra-auto/selftest.ts',
    '.opencode/plugins/astra-auto/catalog.ts',
    '.opencode/plugins/astra-auto/research.ts',
    '.opencode/plugins/astra-auto/code-only.ts',
    '.opencode/plugins/astra-auto/reconcile.ts',
    '.opencode/plugins/astra-auto/map-cases.ts',
    '.opencode/plugins/astra-auto/bounded-review.ts',
    '.opencode/plugins/astra-auto/quality.ts',
    '.opencode/plugins/astra-auto/skills.ts',
    '.opencode/plugins/astra-auto/program.ts',
    '.opencode/plugins/astra-auto/project-notes.ts',
    '.opencode/plugins/astra-auto/review-depth.ts',
    '.opencode/plugins/astra-auto/layout.ts',
    '.opencode/plugins/astra-auto/viewport.ts',
    '.opencode/plugins/astra-auto/pro-review.ts',
    '.opencode/plugins/astra-auto/js-cases.ts',
    '.opencode/plugins/astra-auto/creative.ts',
    '.opencode/plugins/astra-auto/artifacts.ts',
    '.opencode/plugins/astra-auto/delivery.ts',
    '.opencode/plugins/astra-auto/render.py',
    '.opencode/plugins/astra-auto/latent.py',
    '.opencode/plugins/astra-auto/xlsx.ts',
    '.opencode/plugins/astra-auto/xlsx.py',
    '.opencode/plugins/astra-auto/deterministic.ts',
    '.opencode/plugins/astra-auto/index.ts',
    '.opencode/plugins/astra-images/index.ts',
    '.opencode/plugins/lead-context/index.ts',
    '.opencode/plugins/vercel-token-pass/index.ts',
    '.opencode/plugins/team-memory/history.ts',
    '.opencode/plugins/team-memory/index.ts',
    '.opencode/plugins/team-quota/policy.ts',
    '.opencode/plugins/team-quota/index.ts',
    '.opencode/helpers/scene.cjs',
    '.opencode/helpers/hardware.cjs',
    '.opencode/helpers/benchmark.cjs',
    '.opencode/helpers/local.cjs',
    '.opencode/helpers/worker.cjs',
    '.opencode/helpers/code-context.cjs',
    '.opencode/helpers/layout.cjs',
    '.opencode/helpers/compare-astra.py',
    'AI-Team-Guide.md',
    'Test-Advanced.txt',
    'Test-Vercel.txt'
)

function Get-TeamHash([string]$File){
    return (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash
}
function Assert-PlainDirectory([string]$Directory){
    $item=Get-Item -LiteralPath $Directory -Force
    if(-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)){
        throw "Expected a normal directory: $Directory"
    }
}
function Assert-ManagedPath([string]$Root,[string]$Relative){
    if($Relative -notmatch '^[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)*$' -or
       ($Relative.Split('/') | Where-Object {$_ -eq '.' -or $_ -eq '..'})){throw 'Invalid package path'}
    $parts=$Relative.Split('/')
    $cursor=$Root
    for($i=0;$i -lt $parts.Count;$i++){
        $cursor=Join-Path $cursor $parts[$i]
        $item=Get-Item -LiteralPath $cursor -Force -ErrorAction SilentlyContinue
        if($null -eq $item){continue}
        if(($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
           ($i -lt ($parts.Count-1) -and -not $item.PSIsContainer) -or
           ($i -eq ($parts.Count-1) -and $item.PSIsContainer)){throw "Invalid managed path: $cursor"}
    }
}
function New-TeamChange([string]$Source,[string]$Root,[string]$Relative,[string]$BackupRelative){
    Assert-ManagedPath $Root $Relative
    $dest=Join-Path $Root $Relative
    $sourceHash=if($Source){Get-TeamHash $Source}else{$null}
    $oldHash=$null
    if(Test-Path -LiteralPath $dest -PathType Leaf){
        $oldHash=Get-TeamHash $dest
        if($oldHash -eq $sourceHash){return}
    }
    if(-not $Source -and $null -eq $oldHash){return}
    return [PSCustomObject]@{Source=$Source;Root=$Root;Relative=$Relative;Destination=$dest;BackupRelative=$BackupRelative;Hash=$sourceHash;OldHash=$oldHash}
}

# Native fallback for a Windows machine with no Node/Bun. Comments are normalized
# in this fallback only, with the original configuration preserved in the backup.
function Read-TeamJsonc([string]$File){
    try {
        $text=[IO.File]::ReadAllText($File)
        $text=[regex]::Replace($text,'"(?:\\.|[^"\\])*"|//[^\r\n]*|/\*[\s\S]*?\*/',[Text.RegularExpressions.MatchEvaluator]{
            param($m)
            if($m.Value.StartsWith('"')){return $m.Value}
            return [regex]::Replace($m.Value,'[^\r\n]',' ')
        })
        $text=[regex]::Replace($text,'"(?:\\.|[^"\\])*"|,(\s*)(?=[}\]])',[Text.RegularExpressions.MatchEvaluator]{
            param($m)
            if($m.Value.StartsWith('"')){return $m.Value}
            return $m.Groups[1].Value
        })
        return ConvertFrom-Json -InputObject $text
    }catch{throw 'Could not parse an existing JSONC configuration. Its contents were not printed.'}
}
function Get-TeamProperty($Object,[string]$Name){
    if($null -ne $Object -and $Object -is [PSCustomObject]){return $Object.PSObject.Properties[$Name]}
}
function Set-TeamProperty($Object,[string]$Name,$Value){
    $prop=Get-TeamProperty $Object $Name
    if($null -eq $prop){$Object|Add-Member -MemberType NoteProperty -Name $Name -Value $Value}
    else{$prop.Value=$Value}
}
function Fill-TeamProperties($Object,$Template){
    foreach($p in $Template.PSObject.Properties){
        $old=Get-TeamProperty $Object $p.Name
        if($null -eq $old){Set-TeamProperty $Object $p.Name $p.Value}
        elseif($old.Value -is [PSCustomObject] -and $p.Value -is [PSCustomObject]){Fill-TeamProperties $old.Value $p.Value}
    }
}
function Merge-TeamNative([string]$Current,[string]$Latest,[string]$Output){
    $old=Read-TeamJsonc $Current
    $new=Read-TeamJsonc $Latest
    $agentProp=Get-TeamProperty $old 'agents'
    if($null -eq $agentProp -or $null -eq (Get-TeamProperty $agentProp.Value 'team-lead')){Write-Host 'NO_TEAM';return}
    $agents=$agentProp.Value
    $originalCount=0
    foreach($role in $new.agents.PSObject.Properties){
        $item=Get-TeamProperty $agents $role.Name
        if($null -eq $item){Set-TeamProperty $agents $role.Name $role.Value;continue}
        $originalCount++
        if($item.Value -isnot [PSCustomObject]){Set-TeamProperty $agents $role.Name $role.Value;continue}
        foreach($key in @('mode','model','description','steps','system')){
            $value=Get-TeamProperty $role.Value $key
            if($null -ne $value){Set-TeamProperty $item.Value $key $value.Value}
        }
        $perm=Get-TeamProperty $role.Value 'permissions'
        if($null -ne $perm -and $null -eq (Get-TeamProperty $item.Value 'permissions')){
            Set-TeamProperty $item.Value 'permissions' $perm.Value
        }
    }
    Set-TeamProperty $old 'model' $new.model
    Set-TeamProperty $old 'default_agent' $new.default_agent
    foreach($key in @('$schema','permissions')){
        if($null -eq (Get-TeamProperty $old $key)){
            $value=Get-TeamProperty $new $key
            Set-TeamProperty $old $key $value.Value
        }
    }
    $lead=(Get-TeamProperty $agents 'team-lead').Value
    $perm=Get-TeamProperty $lead 'permissions'
    if($null -ne $perm -and $perm.Value -is [Array]){
        foreach($role in @('team-bulk','team-vercel-flash','team-vercel-dev','team-vercel-pro')){
            $found=@($perm.Value|Where-Object {
                $a=Get-TeamProperty $_ 'action'
                $r=Get-TeamProperty $_ 'resource'
                $null -ne $a -and $null -ne $r -and $a.Value -eq 'subagent' -and $r.Value -eq $role
            })
            if($found.Count -eq 0){
                Set-TeamProperty $lead 'permissions' (@([PSCustomObject]@{action='subagent';resource=$role;effect='allow'})+@($perm.Value))
            }
        }
    }
    foreach($key in @('provider','providers')){
        $provider=Get-TeamProperty $old $key
        if($null -ne $provider -and $provider.Value -is [PSCustomObject]){
            $provider.Value.PSObject.Properties.Remove('zidos-flash')
            if(@($provider.Value.PSObject.Properties).Count -eq 0){$old.PSObject.Properties.Remove($key)}
        }
    }
    $provider=Get-TeamProperty $old 'providers'
    if($null -eq $provider){Set-TeamProperty $old 'providers' $new.providers}
    elseif($provider.Value -is [PSCustomObject]){Fill-TeamProperties $provider.Value $new.providers}
    else{throw 'Expected an object at providers'}
    $vercel=$old.providers.vercel
    Set-TeamProperty $vercel 'name' $new.providers.vercel.name
    foreach($route in @($vercel.settings.gateway,$vercel.body.providerOptions.gateway)){
        Set-TeamProperty $route 'only' @('token-pass')
        $route.PSObject.Properties.Remove('order')
        $route.PSObject.Properties.Remove('models')
    }
    foreach($role in $agents.PSObject.Properties){
        $model=Get-TeamProperty $role.Value 'model'
        if($model -and $model.Value -is [string] -and $model.Value.StartsWith('zidos-flash/')){
            Set-TeamProperty $role.Value 'model' $new.agents.'team-bulk'.model
        }
    }
    foreach($key in @('small_model','smallModel')){
        $model=Get-TeamProperty $old $key
        if($model -and $model.Value -is [string] -and $model.Value.StartsWith('zidos-flash/')){
            Set-TeamProperty $old $key $new.agents.'team-bulk'.model
        }
    }
    foreach($role in $new.agents.PSObject.Properties){
        $actual=Get-TeamProperty $agents $role.Name
        if($null -eq $actual -or $actual.Value.model -ne $role.Value.model){throw "Role verification failed: $($role.Name)"}
    }
    [IO.File]::WriteAllText($Output,(ConvertTo-Json -InputObject $old -Depth 100)+[Environment]::NewLine,[Text.UTF8Encoding]::new($false))
    Write-Host "Native merge: standard roles $originalCount -> 17; JSON formatting normalized."
}

try{
    $payload=Join-Path $PSScriptRoot 'project'
    $ui=Join-Path $PSScriptRoot 'ui/team-dots'
    $latest=Join-Path $PSScriptRoot 'config-latest.jsonc'
    $engine=Join-Path $PSScriptRoot 'merge-team-config.js'
    foreach($relative in $files){
        Assert-ManagedPath $payload $relative
        if(-not (Test-Path -LiteralPath (Join-Path $payload $relative) -PathType Leaf)){throw "Missing package file: $relative"}
    }
    foreach($relative in @('init.template.js','plugin.toml','icons/mark.svg')){
        Assert-ManagedPath $ui $relative
        if(-not (Test-Path -LiteralPath (Join-Path $ui $relative) -PathType Leaf)){throw "Missing Dots package file: $relative"}
    }
    if(-not (Test-Path -LiteralPath $latest -PathType Leaf) -or -not (Test-Path -LiteralPath $engine -PathType Leaf)){throw 'Missing migration engine'}
    $target=(Resolve-Path -LiteralPath $ProjectDirectory).Path
    Assert-PlainDirectory $target
    $archiveRoot=(Resolve-Path -LiteralPath $PSScriptRoot).Path.TrimEnd([char[]]@('\','/'))
    if($target -eq $archiveRoot -or $target.StartsWith($archiveRoot+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Choose the existing installed project'}
    $staging=Join-Path ([IO.Path]::GetTempPath()) ('ai-team-migrate-'+[Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $staging|Out-Null
    $runtime=Get-Command node.exe,bun.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    $configs=@()
    foreach($name in @('opencode.json','opencode.jsonc')){
        $current=Join-Path $target $name
        $item=Get-Item -LiteralPath $current -Force -ErrorAction SilentlyContinue
        if($null -eq $item){continue}
        Assert-ManagedPath $target $name
        $saved=Join-Path $staging ("original-"+$name)
        $merged=Join-Path $staging ("merged-"+$name)
        Copy-Item -LiteralPath $current -Destination $saved
        Write-Host "Checking $name"
        if($null -ne $runtime -and -not $NativeMerge){
            & $runtime.Source $engine $saved $latest $merged
            if($LASTEXITCODE -ne 0){throw 'Configuration merge failed'}
        }else{throw "Astra 2.0 requires Node or Bun for lossless JSONC migration; native merge is disabled."}
        if(Test-Path -LiteralPath $merged -PathType Leaf){$configs+=@($name)}
    }
    if($configs.Count -eq 0){throw 'The existing project has no team-lead in opencode.json or opencode.jsonc.'}
    if([string]::IsNullOrWhiteSpace($ConfigDirectory)){
        $xdg=[Environment]::GetEnvironmentVariable('XDG_CONFIG_HOME')
        if([string]::IsNullOrWhiteSpace($xdg)){$xdg=Join-Path ([Environment]::GetFolderPath('UserProfile')) '.config'}
        $ConfigDirectory=Join-Path $xdg 'opencode'
    }
    New-Item -ItemType Directory -Path $ConfigDirectory -Force|Out-Null
    $configRoot=(Resolve-Path -LiteralPath $ConfigDirectory).Path
    Assert-PlainDirectory $configRoot
    $rendered=Join-Path $staging 'init.js'
    $template=[IO.File]::ReadAllText((Join-Path $ui 'init.template.js'))
    if([regex]::Matches($template,'"__AI_TEAM_PROJECT_DIR__"').Count -ne 1){throw 'Invalid Dots template'}
    $pathJS=ConvertTo-Json -InputObject $target -Compress
    [IO.File]::WriteAllText($rendered,$template.Replace('"__AI_TEAM_PROJECT_DIR__"',$pathJS),[Text.UTF8Encoding]::new($false))

    foreach($relative in $files){
        # Preserve a previous installation's local seed observations.
        if($relative -eq '.opencode/plugins/team-memory/history.ts' -and (Test-Path -LiteralPath (Join-Path $target $relative) -PathType Leaf)){continue}
        $c=New-TeamChange (Join-Path $payload $relative) $target $relative ("project/"+$relative)
        if($null -ne $c){$changes+=@($c)}
    }
    $obsolete='.opencode/plugins/zidos-compat/index.ts'
    $c=New-TeamChange '' $target $obsolete ("project/"+$obsolete)
    if($null -ne $c){$changes+=@($c)}
    foreach($name in $configs){
        if((Get-TeamHash (Join-Path $target $name)) -ne (Get-TeamHash (Join-Path $staging ("original-"+$name)))){throw "Configuration changed during migration: $name"}
        $c=New-TeamChange (Join-Path $staging ("merged-"+$name)) $target $name ("project/"+$name)
        if($null -ne $c){$changes+=@($c)}
    }
    foreach($relative in @('plugin.toml','icons/mark.svg','init.js')){
        $source=if($relative -eq 'init.js'){$rendered}else{Join-Path $ui $relative}
        $c=New-TeamChange $source $configRoot ("plugins/team-dots/"+$relative) ("dots/"+$relative)
        if($null -ne $c){$changes+=@($c)}
    }
    if(@($changes|Where-Object {$null -ne $_.OldHash}).Count -gt 0){
        $backup=$target+'-migration-backup-'+(Get-Date -Format 'yyyyMMdd-HHmmss-fff')+'-'+[Guid]::NewGuid().ToString('N').Substring(0,6)
        foreach($c in $changes|Where-Object {$null -ne $_.OldHash}){
            $old=Join-Path $backup $c.BackupRelative
            New-Item -ItemType Directory -Path (Split-Path -Parent $old) -Force|Out-Null
            Copy-Item -LiteralPath $c.Destination -Destination $old
            if((Get-TeamHash $old) -ne $c.OldHash){throw 'Backup mismatch'}
        }
        $lines=@("Project: $target","Dots: $(Join-Path $configRoot 'plugins/team-dots')") -join [Environment]::NewLine
        [IO.File]::WriteAllText((Join-Path $backup 'locations.txt'),$lines,[Text.UTF8Encoding]::new($false))
        Write-Host "BACKUP=$backup"
    }
    foreach($name in $configs){
        if((Get-TeamHash (Join-Path $target $name)) -ne (Get-TeamHash (Join-Path $staging ("original-"+$name)))){throw "Configuration changed before replacement: $name"}
    }
    foreach($c in $changes){
        Assert-ManagedPath $c.Root $c.Relative
        if($null -ne $c.OldHash){
            if((Get-TeamHash $c.Destination) -ne $c.OldHash){throw "File changed during migration: $($c.Relative)"}
        }elseif(Test-Path -LiteralPath $c.Destination){throw "Destination occupied: $($c.Relative)"}
        New-Item -ItemType Directory -Path (Split-Path -Parent $c.Destination) -Force|Out-Null
        $attempted+=@($c)
        if($c.Source){
            Copy-Item -LiteralPath $c.Source -Destination $c.Destination -Force
            if((Get-TeamHash $c.Destination) -ne $c.Hash){throw "Copy verification failed: $($c.Relative)"}
        }else{
            Remove-Item -LiteralPath $c.Destination -Force
            if(Test-Path -LiteralPath $c.Destination){throw "Removal failed: $($c.Relative)"}
        }
    }
    Write-Host "TEAM_PROJECT=$target" -ForegroundColor Green
    Write-Host "DOTS_DIRECTORY=$(Join-Path $configRoot 'plugins/team-dots')"
    Write-Host "Updated files: $($changes.Count). Migration completed in the original project."
    Write-Host 'When active work finishes, reload/restart OpenCode Desktop.'
    Write-Host 'To use Auto in a new chat, select astra-auto (astra-auto/auto). Set ASTRA_ENABLE_AUTO=1 during installation to switch the original team-lead project preset.'
    $result=0
}catch{
    Write-Host ("Migration failed: "+$_.Exception.Message) -ForegroundColor Red
    for($i=$attempted.Count-1;$i -ge 0;$i--){
        $c=$attempted[$i]
        try{
            Assert-ManagedPath $c.Root $c.Relative
            if($null -ne $c.OldHash){Copy-Item -LiteralPath (Join-Path $backup $c.BackupRelative) -Destination $c.Destination -Force}
            elseif(Test-Path -LiteralPath $c.Destination -PathType Leaf){Remove-Item -LiteralPath $c.Destination -Force}
        }catch{Write-Host "Restore manually: $($c.Destination)"}
    }
    if($backup){Write-Host "Backup: $backup"}
    $result=1
}finally{
    if($staging){
        foreach($name in @('init.js','original-opencode.json','original-opencode.jsonc','merged-opencode.json','merged-opencode.jsonc')){
            $path=Join-Path $staging $name
            if(Test-Path -LiteralPath $path -PathType Leaf){Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue}
        }
        if((Test-Path -LiteralPath $staging -PathType Container)-and @(Get-ChildItem -LiteralPath $staging -Force).Count -eq 0){Remove-Item -LiteralPath $staging -ErrorAction SilentlyContinue}
    }
}
exit $result

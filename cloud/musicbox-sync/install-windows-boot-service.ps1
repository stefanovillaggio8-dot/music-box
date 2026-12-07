[CmdletBinding(SupportsShouldProcess=$true)]
param(
    [ValidateSet('Check','Cutover','EnableAtBoot','Rollback')][string]$Mode='Check',
    [switch]$VerifyCanary,
    [switch]$ConfirmIdle
)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
$root = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'MusicBoxSync'
$data = Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'MusicBoxSync'
$exe = Join-Path $root 'MusicBoxSync.exe'
$taskName = 'Music Box Sync'
$serviceName = 'MusicBoxSync'
$stateFile = Join-Path $root 'cutover-state.json'
. (Join-Path $PSScriptRoot 'boot-service-transition.ps1')
function Get-Legacy {
    $task=Get-ScheduledTask -TaskName $taskName -TaskPath '\' -ErrorAction SilentlyContinue
    if (-not $task) { return [pscustomobject]@{Present=$false;Enabled=$false;Running=$false;ExpectedAction=$false;Root=$null} }
    $a=@($task.Actions)
    $legacyRoot=$null
    if($a.Count -eq 1 -and $a[0].Execute -ieq (Join-Path $env:SystemRoot 'System32\wscript.exe') -and
       $a[0].WorkingDirectory -match '^[A-Za-z]:\\[^"]+\\AppData\\Local\\MusicBox\\Sync(?:\\[^"]+)?$'){
        $candidate=[IO.Path]::GetFullPath($a[0].WorkingDirectory)
        # Exact installed command form; do not log it or act on an unrelated task.
        if($a[0].Arguments -ieq ('//B //Nologo "'+(Join-Path $candidate 'launch-hidden.vbs')+'"')) { $legacyRoot=$candidate }
    }
    [pscustomobject]@{Present=$true;Enabled=($task.Settings.Enabled -and $task.State -ne 'Disabled');Running=($task.State -eq 'Running');ExpectedAction=[bool]$legacyRoot;Root=$legacyRoot}
}
function Read-Contract([string]$Url) {
    try {
        $r=Invoke-RestMethod -Uri $Url -Method Get -MaximumRedirection 0 -TimeoutSec 6
        return $r.ok -eq $true -and $r.scopedRunnerContract -ceq 'musicbox-lease-upload-v1'
    } catch {return $false}
}
function Task-Processes([string]$Directory) {
    # Never stop unrelated processes. An orphan is a hard blocker, not a reason to kill a PID.
    $prefix=$Directory.TrimEnd('\')+'\'
    $filter="Name='node.exe' OR Name='ffmpeg.exe' OR Name='ffprobe.exe' OR Name='wscript.exe'"
    @(Get-CimInstance Win32_Process -Filter $filter | Where-Object {
        $_.CommandLine -and $_.CommandLine.IndexOf($prefix,[StringComparison]::OrdinalIgnoreCase) -ge 0
    })
}
function Wait-Until([scriptblock]$Predicate) {
    $until=[DateTime]::UtcNow.AddSeconds(12)
    do {
        if (& $Predicate) {return}
        Start-Sleep -Milliseconds 250
    } while ([DateTime]::UtcNow -lt $until)
    throw 'Timed out proving converter quiescence. Did not kill an orphan.'
}
function Invoke-Sc([string[]]$ScArgs) {
    $start=[Diagnostics.ProcessStartInfo]::new((Join-Path $env:SystemRoot 'System32\sc.exe'))
    $start.UseShellExecute=$false; $start.CreateNoWindow=$true
    $start.RedirectStandardOutput=$true; $start.RedirectStandardError=$true
    foreach($arg in $ScArgs) {$start.ArgumentList.Add($arg)}
    $child=[Diagnostics.Process]::Start($start)
    try {
        $null=$child.StandardOutput.ReadToEndAsync(); $null=$child.StandardError.ReadToEndAsync()
        if(-not $child.WaitForExit(20000) -or $child.ExitCode -ne 0) {throw 'Service Control Manager refused or did not confirm the change.'}
    } finally { $child.Dispose() }
}
function Check-Protected([string]$Path,[string[]]$AllowedExtras=@()) {
    $j=Get-Item -LiteralPath $Path
    if ($j.Attributes -band [IO.FileAttributes]::ReparsePoint) {throw 'Reparse points are not allowed.'}
    $acl=Get-Acl -LiteralPath $Path
    $owner=$acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
    $admins=@('S-1-5-18','S-1-5-32-544')
    if (-not $acl.AreAccessRulesProtected -or $owner -notin $admins) {throw 'Path must have administrator ownership and explicit ACLs.'}
    $rights=$acl.GetAccessRules($true,$false,[Security.Principal.SecurityIdentifier])
    $safe=$admins+$AllowedExtras
    $readOnly=[Security.AccessControl.FileSystemRights]::ReadAndExecute.value__ -bor [Security.AccessControl.FileSystemRights]::Synchronize.value__
    $serviceAccess=0
    foreach($r in $rights) {
        $sid=$r.IdentityReference.Value
        if($sid -notin $safe -or $r.AccessControlType -ne 'Allow') {throw 'Unexpected filesystem access rule.'}
        if($sid -in $AllowedExtras -and $Path -ne (Join-Path $data 'jobs') -and ($r.FileSystemRights.value__ -band (-bnot $readOnly))) {
            throw 'The worker cannot write binaries, configuration, or root folders.'
        }
        if($sid -in $AllowedExtras -and -not ($r.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly)) {
            $serviceAccess=$serviceAccess -bor $r.FileSystemRights.value__
        }
    }
    if($AllowedExtras.Count -gt 0){
        $need=if($Path -eq (Join-Path $data 'jobs')) {[Security.AccessControl.FileSystemRights]::Modify.value__} else {[Security.AccessControl.FileSystemRights]::ReadAndExecute.value__}
        if(($serviceAccess -band $need) -ne $need){throw 'The service SID has insufficient explicit access.'}
    }
}
function Get-ExpectedServiceSid {
    # Derive the service SID even when the service is not registered.
    $report = & (Join-Path $env:SystemRoot 'System32\sc.exe') showsid $serviceName
    if ($LASTEXITCODE -ne 0) {throw 'Cannot determine service identity.'}
    $match=[regex]::Match(($report -join ' '),'(?<![0-9-])S-1-5-80(?:-\d+){5}(?![0-9-])')
    if (-not $match.Success) {throw 'Cannot determine service identity.'}
    return $match.Value
}
function Validate-Bundle {
    $sid=Get-ExpectedServiceSid
    Check-Protected $root @($sid)
    Check-Protected $data @($sid)
    Check-Protected (Join-Path $data 'config.json') @($sid)
    $jobs = Join-Path $data 'jobs'
    Check-Protected $jobs @($sid)
    if (-not (Get-Item -LiteralPath $jobs).PSIsContainer) { throw 'Missing service spool directory.' }
    # Keep curated files in a flat trusted bundle; no node_modules, DLL side-loading,
    # writable code or inherited grants tolerated.
    $required=@('node.exe','ffmpeg.exe','ffprobe.exe','MusicBoxSync.exe','runner.mjs','discovery.mjs','worker.mjs','spotify-public.mjs','push.mjs','boot-publisher.mjs')
    $manifestPath=Join-Path $root 'verified-files.json'
    Check-Protected $manifestPath
    $manifest=Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
    if (@($manifest.PSObject.Properties).Count -ne $required.Count) {throw 'Verified bundle manifest is incomplete.'}
    foreach($name in $required){
        $p=Join-Path $root $name
        Check-Protected $p @($sid)
        if((Get-Item -LiteralPath $p).PSIsContainer -or $null -eq $manifest.PSObject.Properties[$name] -or
            (Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash -ine $manifest.PSObject.Properties[$name].Value) {throw 'Verified bundle hash mismatch.'}
    }
    foreach($item in Get-ChildItem -LiteralPath $root -Force) {
        if($item.Name -notin ($required+@('verified-files.json','cutover-state.json','legacy-task.xml','cutover.lock'))) { throw 'Unknown item in protected service bundle.' }
    }
}
$legacy=Get-Legacy
$service=Get-Service -Name $serviceName -ErrorAction SilentlyContinue
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
$elevated=[Security.Principal.WindowsPrincipal]::new($identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$queue=$Mode -ne 'Rollback' -and (Read-Contract 'https://musicbox-sync.stefanovillaggio8.workers.dev/health')
$publisher=$Mode -ne 'Rollback' -and (Read-Contract 'https://musicbox-dal-telefono.stefanovillaggio8.workers.dev/health')
if ($Mode -eq 'Check') {
    [pscustomobject]@{
        Elevated=$elevated
        ExpectedLegacyTask=$legacy.ExpectedAction
        LegacyRunning=$legacy.Running
        ServiceExists=[bool]$service
        QueueContract=$queue
        PublisherContract=$publisher
        LiveContract=$queue -and $publisher
        ChangesMade=$false
    }
    return
}
if ($PSVersionTable.PSVersion.Major -lt 7) {throw 'PowerShell 7 is required to preserve quoted executable paths.'}
if (-not $elevated) {throw 'Administrator elevation is required; no changes made.'}
if ($Mode -ne 'Rollback' -and (-not ($queue -and $publisher) -or -not $VerifyCanary)) {
    throw 'Both live scoped contracts and reviewed real publication evidence are required.'
}
if (-not $legacy.ExpectedAction) {throw 'The expected legacy task is missing or changed; no changes made.'}
if (-not $PSCmdlet.ShouldProcess('Music Box Sync (Windows)', $Mode)) {return}
Check-Protected $root @(Get-ExpectedServiceSid)
$lockFile=Join-Path $root 'cutover.lock'
if ((Test-Path -LiteralPath $lockFile) -and ((Get-Item -LiteralPath $lockFile).Attributes -band [IO.FileAttributes]::ReparsePoint)) {throw 'Invalid maintenance lock.'}
$lock=[IO.File]::Open($lockFile,[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
try {
$legacy=Get-Legacy  # Refresh task/service evidence after taking the exclusive maintenance lock.
$service=Get-Service -Name $serviceName -ErrorAction SilentlyContinue
if (-not $legacy.ExpectedAction) {throw 'Legacy task changed during preflight.'}
if ($Mode -eq 'Cutover' -and $service) {throw 'Existing MusicBoxSync service; review or roll it back separately.'}
if ($Mode -ne 'Cutover' -and -not $service) {throw 'MusicBoxSync service not registered.'}
if ($service) {
    $modeInfo=Get-CimInstance Win32_Service -Filter "Name='MusicBoxSync'"
    if ($modeInfo.PathName -ine ('"'+$exe+'"') -or $modeInfo.StartName -ine 'NT AUTHORITY\LocalService') {throw 'Unexpected existing service identity or executable; no changes made.'}
}
if ($Mode -eq 'EnableAtBoot') {
    Check-Protected $stateFile
    if ($legacy.Enabled -or @(Task-Processes $legacy.Root).Count -gt 0 -or $service.Status -ne 'Running' -or
        $modeInfo.StartMode -ne 'Manual' -or $modeInfo.StartName -ine 'NT AUTHORITY\LocalService') {
        throw 'Not an exclusive running manual canary; automatic startup not changed.'
    }
    Validate-Bundle
    Invoke-Sc @('config',$serviceName,'start=','delayed-auto')
    return
}
$ops=@{
    LegacyState={ Get-Legacy }
    LegacyAlive={ @(Task-Processes $legacy.Root).Count -gt 0 }
    Prepare={
        if (-not $ConfirmIdle) {throw 'Review the queues and explicitly confirm they are idle.'}
        # The SID is deterministic before registration. No legacy change here.
        Check-Protected $root @(Get-ExpectedServiceSid)
        if ((Test-Path -LiteralPath $stateFile) -or (Test-Path -LiteralPath (Join-Path $root 'legacy-task.xml'))) {throw 'Existing cutover evidence; abort.'}
        Validate-Bundle
        Invoke-Sc @('create',$serviceName,'binPath=',('"' + $exe + '"'),'start=','disabled','obj=','NT AUTHORITY\LocalService')
        try {
            Invoke-Sc @('sidtype',$serviceName,'restricted')
            $legacyExport=Export-ScheduledTask -TaskName $taskName -TaskPath '\'
            $legacyExport | Set-Content -LiteralPath (Join-Path $root 'legacy-task.xml') -Encoding Unicode
            @{ Enabled=$legacy.Enabled; Running=$legacy.Running } | ConvertTo-Json -Compress | Set-Content -LiteralPath $stateFile -Encoding ASCII
            # Backup files are operator-only, not readable via service SID.
            foreach($f in @($stateFile,(Join-Path $root 'legacy-task.xml'))) {
                $acl=Get-Acl -LiteralPath $f
                $acl.SetAccessRuleProtection($true,$false)
                $a=[Security.Principal.SecurityIdentifier]::new('S-1-5-32-544')
                $acl.SetOwner($a)
                foreach($sid in @($a,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'))){
                    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','Allow'))
                }
                Set-Acl -LiteralPath $f -AclObject $acl
                Check-Protected $f
            }
        } catch {
            # No legacy mutations yet; service remains disabled on preparation failure.
            throw
        }
    }
    DisableLegacy={Disable-ScheduledTask -TaskName $taskName -TaskPath '\' | Out-Null}
    QuiesceLegacy={
        # Disabling an already running task might not stop the child. Never kill a PID.
        Stop-ScheduledTask -TaskName $taskName -TaskPath '\'
        Wait-Until { -not (Get-Legacy).Running -and @(Task-Processes $legacy.Root).Count -eq 0 }
    }
    StartServiceManual={Invoke-Sc @('config',$serviceName,'start=','demand'); Start-Service -Name $serviceName}
    VerifyService={
        Wait-Until { (Get-Service -Name $serviceName).Status -eq 'Running' -and @(Task-Processes $root).Count -eq 1 }
        if((Get-Legacy).Enabled -or @(Task-Processes $legacy.Root).Count -gt 0) {throw 'Unexpected simultaneous legacy converter.'}
    }
    DisableService={ Invoke-Sc @('config',$serviceName,'start=','disabled') }
    QuiesceService={
        if ((Get-Service -Name $serviceName).Status -ne 'Stopped') {Stop-Service -Name $serviceName}
        Wait-Until { (Get-Service -Name $serviceName).Status -eq 'Stopped' -and @(Task-Processes $root).Count -eq 0 -and @(Task-Processes $data).Count -eq 0 }
    }
    ServiceAlive={ (Get-Service -Name $serviceName).Status -ne 'Stopped' -or @(Task-Processes $root).Count -gt 0 -or @(Task-Processes $data).Count -gt 0 }
    RestoreLegacy={param($OldState)
        if(@(Task-Processes $legacy.Root).Count -gt 0){throw 'A legacy orphan is still running; task remains disabled.'}
        if($OldState.Enabled){Enable-ScheduledTask -TaskName $taskName -TaskPath '\' | Out-Null}
        if($OldState.Running -and @(Task-Processes $legacy.Root).Count -eq 0){Start-ScheduledTask -TaskName $taskName -TaskPath '\'}
    }
}
if ($Mode -eq 'Cutover') { Invoke-MusicBoxServiceCutover $ops; return }
if ($Mode -eq 'Rollback') {
    Check-Protected $stateFile
    Invoke-MusicBoxServiceRollback $ops (Get-Content -LiteralPath $stateFile -Raw | ConvertFrom-Json)
}
} finally { $lock.Dispose() }

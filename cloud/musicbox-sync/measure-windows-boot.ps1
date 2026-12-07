# Read-only evidence. Does not stop services, launch games, or change sign-in.
[CmdletBinding()]
param(
    [DateTimeOffset]$PreviousBootUtc,
    [DateTimeOffset]$QueuedFromPhoneUtc,
    [DateTimeOffset]$PublishedAndVerifiedUtc
)
$ErrorActionPreference = 'Stop'
$start = [DateTimeOffset]((Get-CimInstance Win32_OperatingSystem).LastBootUpTime)
$svc = Get-CimInstance Win32_Service -Filter "Name='MusicBoxSync'"
$task = Get-ScheduledTask -TaskName 'Music Box Sync' -TaskPath '\' -ErrorAction SilentlyContinue
$processes = @(Get-CimInstance Win32_Process)
$hostRows = @($processes | Where-Object { $svc -and $svc.ProcessId -gt 0 -and $_.ProcessId -eq $svc.ProcessId })
$runners = @($processes | Where-Object {
    $_.Name -ieq 'node.exe' -and (
        ($svc -and $svc.ProcessId -gt 0 -and $_.ParentProcessId -eq $svc.ProcessId) -or
        ($_.CommandLine -match '(?i)[\\/]musicbox(?:sync|[\\/]+sync)[\\/].*runner\.mjs')
    )
})
$serviceUtc = if ($hostRows.Count -eq 1) { [DateTimeOffset]$hostRows[0].CreationDate } else { $null }
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$firstLogon = $null
$security = 'non verificato'
try {
    $query = "*[System[(EventID=4624) and TimeCreated[@SystemTime >= '$($start.UtcDateTime.ToString("yyyy-MM-ddTHH:mm:ss.fffZ"))']]] and *[EventData[Data[@Name='TargetUserSid']='$sid' and (Data[@Name='LogonType']='2' or Data[@Name='LogonType']='10' or Data[@Name='LogonType']='11')]]"
    $logon = Get-WinEvent -LogName Security -FilterXPath $query -Oldest -MaxEvents 1
    if ($logon) { $firstLogon = [DateTimeOffset]$logon.TimeCreated; $security = 'primo accesso interattivo rilevato' }
} catch {}
$newBoot = $PSBoundParameters.ContainsKey('PreviousBootUtc') -and $start -gt $PreviousBootUtc
$session0 = $hostRows.Count -eq 1 -and $hostRows[0].SessionId -eq 0
$single = $task -and $task.State.ToString() -eq 'Disabled' -and $runners.Count -eq 1 -and $runners[0].ParentProcessId -eq $svc.ProcessId
$preLogon = $newBoot -and $session0 -and $serviceUtc -and $firstLogon -and $serviceUtc -ge $start -and $serviceUtc -lt $firstLogon
$publishPreLogon = $preLogon -and $PSBoundParameters.ContainsKey('QueuedFromPhoneUtc') -and $PSBoundParameters.ContainsKey('PublishedAndVerifiedUtc') -and $QueuedFromPhoneUtc -lt $start -and $PublishedAndVerifiedUtc -ge $serviceUtc -and $PublishedAndVerifiedUtc -lt $firstLogon
[pscustomobject]@{
    BootUtc = $start.UtcDateTime.ToString('o')
    Service = if($svc){$svc.State}else{'Not registered'}
    ServiceStartedUtc = if($serviceUtc){$serviceUtc.UtcDateTime.ToString('o')}else{$null}
    ServiceSession0 = $session0
    LegacyTask = if($task){$task.State.ToString()}else{'Not registered'}
    DetectedRunners = $runners.Count
    SingleServiceRunner = [bool]$single
    FirstInteractiveLogonUtc = if($firstLogon){$firstLogon.UtcDateTime.ToString('o')}else{$null}
    InteractiveEvidence = $security
    StartBeforeSignInVerified = [bool]$preLogon
    PublishedBeforeSignInVerified = [bool]$publishPreLogon
}


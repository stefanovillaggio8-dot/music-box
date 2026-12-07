[CmdletBinding(DefaultParameterSetName='Capture')]
param(
    [Parameter(Mandatory,ParameterSetName='Capture')][string]$PresentMonPath,
    [Parameter(Mandatory)][ValidateRange(1,2147483647)][int]$GamePid,
    [Parameter(Mandatory,ParameterSetName='Capture')][ValidateSet('disabled','idle','converting','gaming-paused')][string]$Condition,
    [Parameter(Mandatory,ParameterSetName='Capture')][ValidatePattern('^[a-zA-Z0-9._-]{1,80}$')][string]$SceneId,
    [Parameter(ParameterSetName='Capture')][ValidateSet('Ste','Diego','Damiano','Thomas','Emanuele')][string]$Profile='Ste',
    [Parameter(ParameterSetName='Capture')][ValidatePattern('^[a-zA-Z0-9._-]{1,100}$')][string]$TestJobId,
    [Parameter(ParameterSetName='Capture')][string]$ProfileCodesPath=(Join-Path $env:LOCALAPPDATA 'MusicBox\Sync\Codici profili.json'),
    [Parameter(Mandatory,ParameterSetName='Capture')][string]$OutputDirectory,
    [Parameter(Mandatory,ParameterSetName='Analyse')][string]$ExistingCsv,
    [ValidateRange(1,300)][int]$Seconds=60
)
$ErrorActionPreference='Stop'
function Query([string]$Class,[string]$Filter,[switch]$ThrowOnFailure){
    try {
        $params=@{ClassName=$Class;OperationTimeoutSec=2;ErrorAction='Stop'}
        if ($Filter) { $params.Filter=$Filter }
        Get-CimInstance @params
    }catch{if($ThrowOnFailure){throw}}
}
function Stats($values) {
    $set=@($values | Where-Object {$null -ne $_})
    if (!$set.Count) { return $null }
    $m=$set | Measure-Object -Average -Maximum
    [ordered]@{samples=$set.Count;mean=[math]::Round($m.Average,2);max=[math]::Round($m.Maximum,2)}
}
function Get-RunnerProcessEvidence {
    try {
        $service=Query Win32_Service "Name='MusicBoxSync'" -ThrowOnFailure | Select-Object -First 1
        $processes=@(Query Win32_Process "Name='node.exe' OR Name='ffmpeg.exe'" -ThrowOnFailure)
        $servicePid=if ($service -and $service.ProcessId -gt 0){[int]$service.ProcessId}else{0}
        $runners=@($processes | Where-Object {
            $_.Name -ieq 'node.exe' -and (
                ($servicePid -gt 0 -and $_.ParentProcessId -eq $servicePid) -or
                $_.CommandLine -match '(?i)[\\/]MusicBox[\\/]Sync[\\/]runner\.mjs|[\\/]MusicBox[\\/](?:Bin|Service)[\\/].*runner\.mjs|[\\/]MusicBoxSync[\\/].*runner\.mjs'
            )
        })
        if ($servicePid -gt 0 -and $runners.Count -eq 0) { return $null }
        $ff=@($processes | Where-Object {$_.Name -ieq 'ffmpeg.exe' -and $_.ParentProcessId -in $runners.ProcessId})
        $cpu=$null
        if($ff.Count -eq 1){ $cpu=(Get-Process -Id $ff[0].ProcessId -ErrorAction SilentlyContinue).CPU }
        [pscustomobject]@{runnerCount=$runners.Count;ffmpegCount=$ff.Count;ffmpegCpuSeconds=$cpu;ffmpegPid=if($ff.Count -eq 1){[int]$ff[0].ProcessId}}
    }catch{ $null }
}
function Get-QueueEvidence {
    $codes=Get-Content -Raw -LiteralPath $ProfileCodesPath | ConvertFrom-Json
    $secret=$codes.PSObject.Properties[$Profile].Value
    if([string]::IsNullOrWhiteSpace($secret)){throw 'Missing benchmark profile pairing code.'}
    try {
        $reply=Invoke-RestMethod -Method Post -Uri 'https://musicbox-sync.stefanovillaggio8.workers.dev/v1' -Headers @{Authorization="Bearer $secret"} -ContentType 'application/json' -Body (@{profile=$Profile;action='list'} | ConvertTo-Json -Compress) -TimeoutSec 5 -MaximumRedirection 0 -ErrorAction Stop
    }catch{throw 'The read-only Music Box profile queue could not be verified.'}
    if($reply.ok -ne $true -or $reply.runner -notin @('online','busy','gaming','offline','storage')){throw 'Invalid benchmark queue response.'}
    $rows=@($reply.items | Where-Object {$_})
    $job=@($rows | Where-Object {$TestJobId -and $_.id -ceq $TestJobId})
    if($job.Count -gt 1){throw 'Ambiguous benchmark job.'}
    # Keep only states/counts in memory and output: no code, job IDs, titles, or links.
    [pscustomobject]@{
        runner=[string]$reply.runner
        active=@($rows|Where-Object {$_.state -eq 'active'}).Count
        queued=@($rows|Where-Object {$_.state -eq 'queued'}).Count
        jobState=[string]$job.state
        jobPhase=[string]$job.phase
    }
}
function Assert-BenchmarkEvidence($condition,$samples,$before,$after,[int]$seconds){
    $rows=@($samples)
    if($rows.Count -lt 5 -or $rows[0].elapsedSec -gt 5 -or $rows[-1].elapsedSec -lt ($seconds-6)){
        throw 'Insufficient converter telemetry coverage; result not comparable.'
    }
    for($i=1;$i -lt $rows.Count;$i++){
        if(($rows[$i].elapsedSec-$rows[$i-1].elapsedSec) -gt 8){throw 'Converter telemetry has a sampling gap.'}
    }
    $count=if($condition -eq 'disabled'){0}else{1}
    $ffcount=if($condition -eq 'converting'){1}else{0}
    if(@($rows|Where-Object {$null -eq $_.converterProcesses -or $null -eq $_.converterFfmpegCount -or
        $_.converterProcesses -ne $count -or $_.converterFfmpegCount -ne $ffcount}).Count){
        throw 'Local converter or FFmpeg state changed or could not be verified.'
    }
    if($condition -eq 'disabled'){return}
    foreach($state in @($before,$after)){
        if($null -eq $state){throw 'Missing queue evidence.'}
        switch($condition){
            'idle' {if($state.runner -notin @('online','gaming') -or $state.queued -ne 0 -or $state.active -ne 0){throw 'Runner was not idle on the benchmark profile.'}}
            'converting' {if($state.runner -ne 'busy' -or $state.active -ne 1 -or $state.jobState -ne 'active' -or $state.jobPhase -ne 'conversion'){throw 'The named benchmark job was not in conversion at both ends.'}}
            'gaming-paused' {if($state.runner -ne 'gaming' -or $state.active -ne 0 -or $state.jobState -ne 'queued'){throw 'Automatic gaming pause was not observed with the named job queued.'}}
        }
    }
    if($condition -eq 'converting'){
        if(@($rows|Where-Object {$null -eq $_.converterCpuSeconds -or $_.converterFfmpegPid -ne $rows[0].converterFfmpegPid}).Count){
            throw 'Conversion subprocess changed or its CPU time could not be sampled.'
        }
        if(($rows[-1].converterCpuSeconds-$rows[0].converterCpuSeconds) -le 0.1){
            throw 'No measurable CPU progress from the conversion subprocess.'
        }
    }
}
function Collect {
    $proc=Query Win32_PerfFormattedData_PerfProc_Process "IDProcess=$GamePid" | Select-Object -First 1
    $cpu=Query Win32_PerfFormattedData_PerfOS_Processor "Name='_Total'" | Select-Object -First 1
    $mem=Query Win32_PerfFormattedData_PerfOS_Memory | Select-Object -First 1
    $disk=Query Win32_PerfFormattedData_PerfDisk_PhysicalDisk "Name='_Total'" | Select-Object -First 1
    $net=@(Query Win32_PerfFormattedData_Tcpip_NetworkInterface)
    $prefix="pid_$($GamePid)_"
    $gpu=@(Query Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine "Name LIKE '$prefix%'" | Where-Object {$_.Name.StartsWith($prefix)})
    $vram=@(Query Win32_PerfFormattedData_GPUPerformanceCounters_GPUProcessMemory "Name LIKE '$prefix%'" | Where-Object {$_.Name.StartsWith($prefix)})
    $runnerState=Get-RunnerProcessEvidence
    [pscustomobject]@{
        utc=[DateTime]::UtcNow.ToString('o')
        cpuHostPct=$cpu.PercentProcessorTime
        cpuGamePctOfMachine=if($proc){[double]$proc.PercentProcessorTime/[Environment]::ProcessorCount}
        gameWorkingSetBytes=$proc.WorkingSet
        hostFreeRamBytes=$mem.AvailableBytes
        gameBusiestGpuEnginePct=if($gpu.Count){($gpu | Measure-Object -Property UtilizationPercentage -Maximum).Maximum}
        gameDedicatedVramBytes=if($vram.Count){($vram | Measure-Object -Property DedicatedUsage -Sum).Sum}
        diskReadBytesSec=$disk.DiskReadBytesPersec
        diskWriteBytesSec=$disk.DiskWriteBytesPersec
        diskPctTime=$disk.PercentDiskTime
        network=@($net | ForEach-Object {[ordered]@{adapter=$_.Name;rx=$_.BytesReceivedPersec;tx=$_.BytesSentPersec}})
        converterProcesses=$runnerState.runnerCount
        converterFfmpegCount=$runnerState.ffmpegCount
        converterCpuSeconds=$runnerState.ffmpegCpuSeconds
        converterFfmpegPid=$runnerState.ffmpegPid
        elapsedSec=$timer.Elapsed.TotalSeconds
    }
}
function Measure-PresentIntervals([string]$CsvPath,[int]$TargetPid,[int]$CaptureSeconds){
    $parsed=@(Import-Csv -LiteralPath $CsvPath | Where-Object {[string]$_.ProcessID -eq [string]$TargetPid})
    $dominant=$parsed | Group-Object SwapChainAddress | Sort-Object Count -Descending | Select-Object -First 1
    if (!$dominant.Name) { throw 'No attributable game swap chain.' }
    $durations=@(foreach($row in ($dominant.Group | Select-Object -Skip 1)) {
        $value=$row.MsBetweenPresents
        if (!$value) { $value=$row.FrameTime }
        $ms=0.0
        if ([double]::TryParse($value,[Globalization.NumberStyles]::Float,[Globalization.CultureInfo]::InvariantCulture,[ref]$ms) -and $ms -gt 0 -and ![double]::IsInfinity($ms)) { $ms }
    })
    if ($durations.Count -lt 1000) { throw 'Fewer than 1000 usable frame intervals; increase capture time before reporting 0.1% low.' }
    $ordered=@($durations | Sort-Object)
    $stats=$ordered | Measure-Object -Average -Maximum -Sum
    if (($stats.Sum / 1000.0) -lt (0.90 * $CaptureSeconds)) { throw 'Captured frame interval coverage is too short to label a full run.' }
    function Low([double]$fraction) {
        $take=[int][Math]::Ceiling($ordered.Count*$fraction)
        1000/($ordered[($ordered.Count-$take)..($ordered.Count-1)] | Measure-Object -Average).Average
    }
    [ordered]@{
        intervals=$ordered.Count
        elapsedFrameSeconds=$stats.Sum / 1000.0
        frameDefinition='Present interval, dominant swap chain (not displayed FPS); slowest-tail mean inverse.'
        fpsMean=1000/$stats.Average
        fpsLow1=Low 0.01
        fpsLow0_1=Low 0.001
        frametimeMeanMs=$stats.Average
        frametimeP99Ms=$ordered[([int][Math]::Ceiling($ordered.Count*0.99)-1)]
        frametimePeakMs=$stats.Maximum
    }
}
if ($PSCmdlet.ParameterSetName -eq 'Analyse') {
    $trace=(Get-Item -LiteralPath $ExistingCsv).FullName
    $report=Measure-PresentIntervals $trace $GamePid $Seconds
    $report['source']='historical-trace'
    $report['condition']='unknown'
    $report | ConvertTo-Json -Depth 3
    return
}
if ($Seconds -lt 30) { throw 'New game captures require at least 30 seconds.' }
$game=Get-Process -Id $GamePid
if ($game.SessionId -eq 0 -or $game.Id -eq $PID) { throw 'Target must be an already running game.' }
$presentMon=(Get-Item -LiteralPath $PresentMonPath).FullName
if ([IO.Path]::GetExtension($presentMon) -ne '.exe') { throw 'Supply the official PresentMon CLI executable.' }
if($Condition -in @('converting','gaming-paused') -and !$TestJobId){throw 'Specify the ID of an explicitly authorized test job.'}
$before=if($Condition -ne 'disabled'){Get-QueueEvidence}
$folder=[IO.Path]::GetFullPath($OutputDirectory)
if (Test-Path -LiteralPath $folder) { throw 'Specify a new output directory.' }
$null=New-Item -Path $folder -ItemType Directory
$frames=Join-Path $folder 'frames.csv'
$session='MusicBoxBench-'+[guid]::NewGuid().ToString('N')
$argList=@('--process_id',"$GamePid",'--v1_metrics','--timed',"$Seconds",'--terminate_after_timed',
    '--terminate_on_proc_exit','--no_console_stats','--no_track_input','--session_name',$session,
    '--output_file',('"{0}"' -f $frames))
$collector=Start-Process -FilePath $presentMon -ArgumentList $argList -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $folder 'presentmon.log') -RedirectStandardError (Join-Path $folder 'presentmon-error.log')
$timer=[Diagnostics.Stopwatch]::StartNew()
$samples=[Collections.Generic.List[object]]::new()
try {
    while (!$collector.HasExited -and $timer.Elapsed.TotalSeconds -lt ($Seconds+10)) {
        $samples.Add((Collect))
        $collector.Refresh()
        if (!$collector.HasExited) { Start-Sleep -Seconds 2 }
    }
    if (!$collector.WaitForExit(3000)) { throw 'PresentMon did not stop in time.' }
} finally {
    if (!$collector.HasExited) { $collector.Kill() } # Only this invocation, never an existing capture or game.
    ConvertTo-Json -InputObject @($samples.ToArray()) -Depth 6 | Set-Content -LiteralPath (Join-Path $folder 'telemetry.json') -Encoding UTF8
}
if ($collector.ExitCode -ne 0 -or !(Test-Path -LiteralPath $frames)) {
    throw 'PresentMon failed to record. Check presentmon-error.log and Windows tracing permissions.'
}
if (!(Get-Process -Id $GamePid -ErrorAction SilentlyContinue)) { throw 'Game terminated before the capture could be validated.' }
$frameReport=Measure-PresentIntervals $frames $GamePid $Seconds
$after=$null
$validationError=$null
try {
    if($Condition -ne 'disabled'){$after=Get-QueueEvidence}
    Assert-BenchmarkEvidence $Condition $samples.ToArray() $before $after $Seconds
}catch{$validationError=$_.Exception.Message}
$report=[ordered]@{
    condition=$Condition
    sceneId=$SceneId
    conditionVerified=$null -eq $validationError
    validationError=$validationError
    converterStateSamples=$samples.Count
    queueBefore=$before
    queueAfter=$after
    gamingPauseVerified=$Condition -eq 'gaming-paused' -and $null -eq $validationError
    process=$game.ProcessName
    gamePid=$GamePid
    captureSeconds=$Seconds
    cpuHostPercent=Stats ($samples | ForEach-Object cpuHostPct)
    cpuGamePercentOfMachine=Stats ($samples | ForEach-Object cpuGamePctOfMachine)
    ramGameWorkingSetBytes=Stats ($samples | ForEach-Object gameWorkingSetBytes)
    ramHostFreeBytes=Stats ($samples | ForEach-Object hostFreeRamBytes)
    gpuGameBusiestEnginePct=Stats ($samples | ForEach-Object gameBusiestGpuEnginePct)
    vramGameDedicatedBytes=Stats ($samples | ForEach-Object gameDedicatedVramBytes)
    diskReadBytesSec=Stats ($samples | ForEach-Object diskReadBytesSec)
    diskWriteBytesSec=Stats ($samples | ForEach-Object diskWriteBytesSec)
    diskBusyPct=Stats ($samples | ForEach-Object diskPctTime)
    networkByAdapter=@($samples | ForEach-Object {$_.network} | Group-Object {$_.adapter} | ForEach-Object {
        [ordered]@{adapter=$_.Name;rxBytesSec=Stats ($_.Group | ForEach-Object {$_.rx});txBytesSec=Stats ($_.Group | ForEach-Object {$_.tx})}
    })
    converterProcessCount=Stats ($samples | ForEach-Object converterProcesses)
}
foreach($key in $frameReport.Keys){$report[$key]=$frameReport[$key]}
$json=$report | ConvertTo-Json -Depth 6
$json | Set-Content -LiteralPath (Join-Path $folder 'summary.json') -Encoding UTF8
$json
if ($validationError) { throw 'Converter condition was not verified. Raw results were retained but are not comparable.' }

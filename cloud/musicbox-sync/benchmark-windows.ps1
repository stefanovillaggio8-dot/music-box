[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$PresentMonPath,
    [Parameter(Mandatory)][ValidateRange(1,2147483647)][int]$GamePid,
    [Parameter(Mandatory)][ValidateSet('converter-on','converter-off')][string]$Condition,
    [Parameter(Mandatory)][string]$OutputDirectory,
    [ValidateRange(30,300)][int]$Seconds=60
)
$ErrorActionPreference='Stop'
$game=Get-Process -Id $GamePid
if ($game.SessionId -eq 0 -or $game.Id -eq $PID) { throw 'Target must be an already running game.' }
$presentMon=(Get-Item -LiteralPath $PresentMonPath).FullName
if ([IO.Path]::GetExtension($presentMon) -ne '.exe') { throw 'Supply the official PresentMon CLI executable.' }
$folder=[IO.Path]::GetFullPath($OutputDirectory)
if (Test-Path -LiteralPath $folder) { throw 'Specify a new output directory.' }
$null=New-Item -Path $folder -ItemType Directory
$frames=Join-Path $folder 'frames.csv'
$session='MusicBoxBench-'+[guid]::NewGuid().ToString('N')
function Query([string]$Class,[string]$Filter){
    try {
        $params=@{ClassName=$Class;OperationTimeoutSec=2;ErrorAction='Stop'}
        if ($Filter) { $params.Filter=$Filter }
        Get-CimInstance @params
    }catch{}
}
function Stats($values) {
    $set=@($values | Where-Object {$null -ne $_})
    if (!$set.Count) { return $null }
    $m=$set | Measure-Object -Average -Maximum
    [ordered]@{samples=$set.Count;mean=[math]::Round($m.Average,2);max=[math]::Round($m.Maximum,2)}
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
    $runner=@(Query Win32_Process "Name='node.exe'" | Where-Object {
        $_.CommandLine -match '(?i)[\\/]MusicBox[\\/]Sync[\\/]runner\.mjs|[\\/]MusicBox[\\/](?:Bin|Service)[\\/].*runner\.mjs'})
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
        converterProcesses=$runner.Count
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
$report=[ordered]@{
    condition=$Condition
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


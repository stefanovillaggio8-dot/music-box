$ErrorActionPreference='Stop'
$scriptPath=Join-Path $PSScriptRoot '../cloud/musicbox-sync/benchmark-windows.ps1'
$tokens=$null; $errors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile($scriptPath,[ref]$tokens,[ref]$errors)
if($errors){throw ($errors|Out-String)}
function Import-Function($name){
    $f=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name},$true)
    if(!$f){throw "Missing function $name"}
    $params=($f.Parameters | ForEach-Object {$_.Extent.Text}) -join ','
    $body=$f.Body.Extent.Text
    Set-Item -Path "function:script:$name" -Value ([scriptblock]::Create("param($params)`n"+$body.Substring(1,$body.Length-2)))
}
Import-Function Assert-BenchmarkEvidence
Import-Function Measure-PresentIntervals
function Samples([int]$runner,[int]$ff,[switch]$Still){
    foreach($n in 0..15){
        [pscustomobject]@{elapsedSec=$n*2;converterProcesses=$runner;converterFfmpegCount=$ff;converterFfmpegPid=123;
            converterCpuSeconds=if(!$Still){$n*0.25}else{0}}
    }
}
function Expect-Fail($label,[scriptblock]$test){
    $failed=$false; try{ & $test }catch{ $failed=$true }
    if(!$failed){throw "Unexpectedly verified $label"}
}
$idle=[pscustomobject]@{runner='gaming';active=0;queued=0;jobState='';jobPhase=''}
$paused=[pscustomobject]@{runner='gaming';active=0;queued=1;jobState='queued';jobPhase=''}
$active=[pscustomobject]@{runner='busy';active=1;queued=0;jobState='active';jobPhase='conversion'}
Assert-BenchmarkEvidence disabled (Samples 0 0) $null $null 30
Assert-BenchmarkEvidence idle (Samples 1 0) $idle $idle 30
Assert-BenchmarkEvidence gaming-paused (Samples 1 0) $paused $paused 30
Assert-BenchmarkEvidence converting (Samples 1 1) $active $active 30
Expect-Fail 'conversion never began' { Assert-BenchmarkEvidence converting (Samples 1 0) $active $active 30 }
Expect-Fail 'FFmpeg used no CPU' { Assert-BenchmarkEvidence converting (Samples 1 1 -Still) $active $active 30 }
Expect-Fail 'missing telemetry' { Assert-BenchmarkEvidence disabled @() $null $null 30 }
Expect-Fail 'other job or idle' { Assert-BenchmarkEvidence gaming-paused (Samples 1 0) $paused $idle 30 }
Expect-Fail 'two runners' { Assert-BenchmarkEvidence idle (Samples 2 0) $idle $idle 30 }
Expect-Fail 'unexpected pending work while idle' { Assert-BenchmarkEvidence idle (Samples 1 0) $paused $paused 30 }
$csv=Join-Path ([IO.Path]::GetTempPath()) ('mb-benchmark-'+[guid]::NewGuid().ToString('N')+'.csv')
try{
    $rows=[Collections.Generic.List[string]]::new()
    $rows.Add('ProcessID,SwapChainAddress,MsBetweenPresents')
    $rows.Add('42,a,1')
    foreach($j in 1..1199){$rows.Add('42,a,25')}
    $rows.Add('42,a,100')
    foreach($j in 1..10){$rows.Add('42,b,300')}
    [IO.File]::WriteAllLines($csv,$rows)
    $v=Measure-PresentIntervals $csv 42 30
    if($v.intervals -ne 1200 -or $v.fpsMean -le 39 -or $v.fpsMean -ge 40 -or
       $v.fpsLow1 -lt 30 -or $v.fpsLow1 -gt 33 -or
       [Math]::Abs($v.fpsLow0_1-16) -gt .001 -or $v.frametimePeakMs -ne 100){
        throw 'PresentMon fixture result invalid.'
    }
}finally{Remove-Item -LiteralPath $csv -ErrorAction SilentlyContinue}
'Four arms, invalid evidence rejection and dominant-swapchain/tail metrics passed using fixtures.'

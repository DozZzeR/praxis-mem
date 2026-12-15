param(
    [Parameter(Mandatory,Position=0)][string]$Script,
    [Parameter(ValueFromRemainingArguments)][string[]]$ScriptArgs
)
$ErrorActionPreference = 'Stop'
$noProxy = if ($PSVersionTable.PSVersion.Major -ge 7) { @{ NoProxy = $true } } else { @{} }
$model = 'qwen2.5-coder:7b-instruct'
$mutex = [Threading.Mutex]::new($false,'Local\TrialMem-Ollama-pilots-v2')
$owned = $null
$locked = $false
$oldPort = $env:TRIALMEM_OLLAMA_PORT
$oldHost = $env:OLLAMA_HOST
$oldCloud = $env:OLLAMA_NO_CLOUD
$oldPrune = $env:OLLAMA_NOPRUNE
try {
    try { $locked = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $locked = $true }
    if (!$locked) { throw 'Another TrialMem pilot is using Ollama' }
    $processes = @(Get-CimInstance Win32_Process -Filter "Name='ollama.exe'")
    $servers = @($processes | Where-Object { $_.CommandLine -match '\sserve(\s|$)' })
    $listeners = @(Get-NetTCPConnection -State Listen)
    $ports = @(11434)
    if ($oldPort) { $ports += [int]$oldPort }
    if ($oldHost -match ':(\d+)/?$') { $ports += [int]$Matches[1] }
    $ports += @($listeners | Where-Object { $_.OwningProcess -in $processes.ProcessId } | Select-Object -ExpandProperty LocalPort)
    $instances = foreach ($port in ($ports | Sort-Object -Unique)) {
        try {
            $inventory = Invoke-RestMethod "http://127.0.0.1:$port/api/tags" -TimeoutSec 2 @noProxy
            $running = Invoke-RestMethod "http://127.0.0.1:$port/api/ps" -TimeoutSec 2 @noProxy
            if ($inventory.PSObject.Properties.Name -contains 'models') {
                [pscustomobject]@{port=$port; installed=($model -in @($inventory.models.name)); loaded=($model -in @($running.models.name))}
            }
        } catch { continue }
    }
    Write-Output ("Ollama API instances found: " + @($instances | Where-Object { $_ }).Count)
    $pick = $instances | Where-Object installed | Sort-Object loaded -Descending | Select-Object -First 1
    if ($pick) {
        $port=$pick.port
        Write-Output "Reusing Ollama port $port, requested model loaded: $($pick.loaded)"
    } else {
        if ($instances -or $servers) { throw 'Existing Ollama service found but requested model unavailable or API unresponsive; no duplicate started' }
        $port = if ($oldPort) { [int]$oldPort } else { 11434 }
        if ($port -in $listeners.LocalPort) { throw "Port $port is already in use" }
        $env:OLLAMA_HOST="127.0.0.1:$port"
        $env:OLLAMA_NO_CLOUD='1'
        $env:OLLAMA_NOPRUNE='1'
        $owned=Start-Process ollama -ArgumentList 'serve' -WindowStyle Hidden -PassThru
        Write-Output "Started Ollama PID $($owned.Id) on port $port"
        $ready=$false
        foreach ($attempt in 1..30) {
            if ($owned.HasExited) { throw 'Started Ollama exited unexpectedly' }
            try { $null=Invoke-RestMethod "http://127.0.0.1:$port/api/tags" -TimeoutSec 1 @noProxy; $ready=$true; break } catch { Start-Sleep -Milliseconds 500 }
        }
        if (!$ready) { throw 'Ollama did not become ready' }
    }
    $env:TRIALMEM_OLLAMA_PORT=[string]$port
    node $Script @ScriptArgs
    if ($LASTEXITCODE) { throw "Experiment exited $LASTEXITCODE" }
} finally {
    if ($owned -and !$owned.HasExited) {
        try {
            try {
                Invoke-RestMethod "http://127.0.0.1:$port/api/generate" -Method Post -ContentType 'application/json' @noProxy -TimeoutSec 15 -Body (@{model=$model;keep_alive=0} | ConvertTo-Json) | Out-Null
            } catch {}
        } finally {
            if (!$owned.HasExited) {
                Stop-Process -Id $owned.Id
                if (!$owned.WaitForExit(5000)) { throw "Ollama PID $($owned.Id) still running" }
            }
            Write-Output "Stopped owned Ollama PID $($owned.Id)"
        }
    }
    $env:TRIALMEM_OLLAMA_PORT=$oldPort
    $env:OLLAMA_HOST=$oldHost
    $env:OLLAMA_NO_CLOUD=$oldCloud
    $env:OLLAMA_NOPRUNE=$oldPrune
    if ($locked) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}

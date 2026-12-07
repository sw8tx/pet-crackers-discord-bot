param([switch]$FunctionsOnly)
$ErrorActionPreference = 'Stop'

function Get-BotDataDirectory {
    $localData = [Environment]::GetFolderPath('LocalApplicationData')
    if ([string]::IsNullOrWhiteSpace($localData)) { throw 'Windows-Anwendungsdatenordner fehlt.' }
    return (Join-Path $localData 'PetCrackersBot')
}

function Get-NodeScriptArgument {
    param([string]$CommandLine)
    if ([string]::IsNullOrWhiteSpace($CommandLine)) { return $null }
    $nodeMatch = [regex]::Match($CommandLine, '^\s*(?:"[^"]+"|\S+)\s+(?:"([^"]+)"|(\S+))(?:\s|$)')
    if (-not $nodeMatch.Success) { return $null }
    if ($nodeMatch.Groups[1].Success) { return $nodeMatch.Groups[1].Value }
    return $nodeMatch.Groups[2].Value
}

function Test-CurrentUserProcess {
    param($Process)
    try {
        $owner = Invoke-CimMethod -InputObject $Process -MethodName GetOwnerSid -ErrorAction Stop
        return ($owner.ReturnValue -eq 0 -and $owner.Sid -eq [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value)
    } catch { return $false }
}

function Get-ManagedBotProcesses {
    $expectedScript = Join-Path (Get-BotDataDirectory) 'launcher\updater.cjs'
    foreach ($process in @(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'")) {
        $scriptArgument = Get-NodeScriptArgument -CommandLine $process.CommandLine
        if ($null -eq $scriptArgument -or -not [System.IO.Path]::IsPathRooted($scriptArgument)) { continue }
        try { $actualScript = [System.IO.Path]::GetFullPath($scriptArgument) } catch { continue }
        if ([string]::Equals($actualScript, $expectedScript, [StringComparison]::OrdinalIgnoreCase) -and (Test-CurrentUserProcess -Process $process)) {
            $process
        }
    }
}

function Get-LegacyBotProcesses {
    $nodeProcesses = @(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'")
    $processById = @{}
    foreach ($process in $nodeProcesses) { $processById[[int]$process.ProcessId] = $process }
    foreach ($process in $nodeProcesses) {
        $scriptArgument = Get-NodeScriptArgument -CommandLine $process.CommandLine
        if ($null -eq $scriptArgument -or -not [System.IO.Path]::IsPathRooted($scriptArgument)) { continue }
        try { $scriptPath = [System.IO.Path]::GetFullPath($scriptArgument) } catch { continue }
        if (-not [string]::Equals([System.IO.Path]::GetFileName($scriptPath), 'index.cjs', [StringComparison]::OrdinalIgnoreCase)) { continue }
        $parentProcess = $processById[[int]$process.ParentProcessId]
        if ($null -eq $parentProcess) { continue }
        $parentScript = Get-NodeScriptArgument -CommandLine $parentProcess.CommandLine
        if ($null -eq $parentScript -or -not [string]::Equals([System.IO.Path]::GetFileName($parentScript), 'supervisor.cjs', [StringComparison]::OrdinalIgnoreCase)) { continue }
        if (-not (Test-CurrentUserProcess -Process $process) -or -not (Test-CurrentUserProcess -Process $parentProcess)) { continue }
        $folder = [System.IO.Path]::GetDirectoryName($scriptPath)
        try {
            $package = [System.IO.File]::ReadAllText((Join-Path $folder 'package.json')) | ConvertFrom-Json
            if ($package.name -cne 'discord-online-bot') { continue }
        } catch { continue }
        [pscustomobject]@{
            Folder = $folder
            TokenPath = Join-Path $folder '.token.dpapi'
            ParentProcess = $parentProcess
            ChildProcess = $process
        }
    }
}

function Test-SameBotProcess {
    param($Process)
    $currentProcess = Get-CimInstance Win32_Process -Filter ('ProcessId = ' + [int]$Process.ProcessId) -ErrorAction SilentlyContinue
    return ($null -ne $currentProcess -and $currentProcess.CreationDate -eq $Process.CreationDate)
}

function Stop-VerifiedBotTree {
    param($Process)
    if (-not (Test-SameBotProcess -Process $Process)) { return }
    if (-not (Test-CurrentUserProcess -Process $Process)) { throw 'Die Bot-Instanz gehoert nicht zum aktuellen Windows-Konto.' }
    # This PID was identified by its exact updater path, or a verified legacy
    # index.cjs/supervisor.cjs pair. Never target node.exe by image name.
    $previousErrorPreference = $ErrorActionPreference
    try {
        $ErrorActionPreference = 'Continue'
        & taskkill.exe /PID ([int]$Process.ProcessId) /T /F 2>$null | Out-Null
        $terminationCode = $LASTEXITCODE
    } finally { $ErrorActionPreference = $previousErrorPreference }
    if ($terminationCode -ne 0 -and (Test-SameBotProcess -Process $Process)) {
        throw 'Die identifizierte Bot-Instanz konnte nicht beendet werden.'
    }
}

function Stop-ManagedBotProcesses {
    $managedProcesses = @(Get-ManagedBotProcesses)
    $dataDirectory = Get-BotDataDirectory
    foreach ($process in $managedProcesses) {
        if (-not (Test-SameBotProcess -Process $process)) { continue }
        $requestPath = Join-Path $dataDirectory 'stop-request.json'
        $temporaryRequest = $requestPath + '.' + [Guid]::NewGuid().ToString('N') + '.tmp'
        $request = @{ pid = [int]$process.ProcessId } | ConvertTo-Json -Compress
        try {
            [System.IO.File]::WriteAllText($temporaryRequest, $request, [System.Text.Encoding]::ASCII)
            try {
                if ([System.IO.File]::Exists($requestPath)) { [System.IO.File]::Replace($temporaryRequest, $requestPath, $null) }
                else { [System.IO.File]::Move($temporaryRequest, $requestPath) }
            } catch [System.IO.IOException] {
                if ([System.IO.File]::Exists($temporaryRequest) -and -not [System.IO.File]::Exists($requestPath)) { [System.IO.File]::Move($temporaryRequest, $requestPath) }
                else { throw }
            }
            $deadline = (Get-Date).AddSeconds(12)
            while ((Get-Date) -lt $deadline -and (Test-SameBotProcess -Process $process)) { Start-Sleep -Milliseconds 250 }
            if (Test-SameBotProcess -Process $process) { Stop-VerifiedBotTree -Process $process }
        } finally {
            if ([System.IO.File]::Exists($temporaryRequest)) { [System.IO.File]::Delete($temporaryRequest) }
            try {
                if ([System.IO.File]::Exists($requestPath)) {
                    $remainingRequest = [System.IO.File]::ReadAllText($requestPath) | ConvertFrom-Json
                    if ([int]$remainingRequest.pid -eq [int]$process.ProcessId) { [System.IO.File]::Delete($requestPath) }
                }
            } catch { }
        }
    }
    return $managedProcesses.Count
}

function Read-BotRunnerStatus {
    try {
        return ([System.IO.File]::ReadAllText((Join-Path (Get-BotDataDirectory) 'runner-status.json')) | ConvertFrom-Json)
    } catch { return $null }
}

function Show-BotStatus {
    $managedProcesses = @(Get-ManagedBotProcesses)
    $status = Read-BotRunnerStatus
    if ($managedProcesses.Count -eq 0) {
        Write-Host 'OFFLINE: Keine laufende verwaltete Bot-Instanz gefunden.' -ForegroundColor Yellow
    } elseif ($null -ne $status -and @($managedProcesses.ProcessId) -contains [int]$status.pid) {
        if ($status.state -ceq 'online') {
            Write-Host ('ONLINE | Version: ' + $status.version) -ForegroundColor Green
        } else {
            Write-Host ('Bot-Prozess laeuft | Zustand: ' + $status.state + ' | Version: ' + $status.version) -ForegroundColor Cyan
        }
    } else {
        Write-Host 'Bot-Prozess gestartet. Verbindungsstatus wird noch ermittelt.' -ForegroundColor Cyan
    }
    Write-Host ('Statusdatei: ' + (Join-Path (Get-BotDataDirectory) 'runner-status.json'))
}

if ($FunctionsOnly) { return }
try {
    $stoppedCount = Stop-ManagedBotProcesses
    if ($stoppedCount -eq 0) { Write-Host 'Keine laufende verwaltete Bot-Instanz gefunden.' }
    else { Write-Host 'Bot beendet. Beim naechsten Windows-Login startet er wieder automatisch.' -ForegroundColor Green }
    exit 0
} catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
    exit 1
}

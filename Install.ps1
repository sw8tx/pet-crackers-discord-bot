param([switch]$NewToken)
$ErrorActionPreference = 'Stop'
$stagingDirectory = $null
try {
    $sourceDirectory = $PSScriptRoot
    foreach ($name in @('Start.ps1', 'Stop.ps1', 'updater.cjs', 'bootstrap.json')) {
        if (-not (Test-Path -LiteralPath (Join-Path $sourceDirectory $name) -PathType Leaf)) {
            throw ('Paket unvollstaendig: ' + $name + ' fehlt. Bitte zuerst die gesamte ZIP entpacken.')
        }
    }
    if (-not (Get-Command node.exe -ErrorAction SilentlyContinue) -or -not (Get-Command npm.cmd -ErrorAction SilentlyContinue)) {
        throw 'Bitte Node.js 22.12 oder neuer inklusive npm installieren: https://nodejs.org/'
    }
    $nodeExecutable = (Get-Command node.exe -ErrorAction Stop).Source
    $nodeVersion = [version]((& $nodeExecutable -p 'process.versions.node').Trim().Split('-')[0])
    if ($nodeVersion -lt [version]'22.12.0') { throw 'Node.js 22.12 oder neuer wird benoetigt.' }
    & $nodeExecutable --check (Join-Path $sourceDirectory 'updater.cjs')
    if ($LASTEXITCODE -ne 0) { throw 'Die Update-Datei ist beschaedigt. Installation abgebrochen.' }
    [System.IO.File]::ReadAllText((Join-Path $sourceDirectory 'bootstrap.json')) | ConvertFrom-Json | Out-Null
    $syntaxTokens = $null
    $syntaxErrors = $null
    [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $sourceDirectory 'Start.ps1'), [ref]$syntaxTokens, [ref]$syntaxErrors) | Out-Null
    if ($syntaxErrors.Count -gt 0) { throw 'Die Startdatei ist beschaedigt. Installation abgebrochen.' }
    . (Join-Path $sourceDirectory 'Stop.ps1') -FunctionsOnly

    $dataDirectory = Get-BotDataDirectory
    $launcherDirectory = Join-Path $dataDirectory 'launcher'
    $savedTokenPath = Join-Path $dataDirectory 'secrets\discord-token.dpapi'
    $localLegacyPath = Join-Path $sourceDirectory '.token.dpapi'
    $legacyCandidates = @(Get-LegacyBotProcesses)
    $legacyImportPath = $null
    $legacyFolderToStop = $null
    if (Test-Path -LiteralPath $localLegacyPath -PathType Leaf) {
        $legacyImportPath = $localLegacyPath
        $legacyFolderToStop = $sourceDirectory
    } elseif (-not $NewToken -and -not (Test-Path -LiteralPath $savedTokenPath -PathType Leaf)) {
        $foldersWithTokens = @($legacyCandidates | Where-Object { Test-Path -LiteralPath $_.TokenPath -PathType Leaf } | Group-Object Folder)
        if ($foldersWithTokens.Count -gt 1) {
            throw 'Mehrere alte Bot-Ordner mit gespeicherten Tokens gefunden. Diese Dateien in den gewuenschten bisherigen Bot-Ordner kopieren und START-WINDOWS.bat dort einmal starten.'
        }
        if ($foldersWithTokens.Count -eq 1) {
            $legacyImportPath = $foldersWithTokens[0].Group[0].TokenPath
            $legacyFolderToStop = $foldersWithTokens[0].Group[0].Folder
        }
    }

    $powerShellExecutable = Join-Path $PSHOME 'powershell.exe'
    $prepareArguments = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $sourceDirectory 'Start.ps1'), '-PrepareOnly')
    if ($NewToken) { $prepareArguments += '-NewToken' }
    if ($null -ne $legacyImportPath) { $prepareArguments += @('-LegacyTokenPath', $legacyImportPath) }
    & $powerShellExecutable @prepareArguments
    if ($LASTEXITCODE -ne 0) { throw 'Token konnte nicht vorbereitet werden. Bestehende Bot-Prozesse wurden nicht beendet.' }

    [System.IO.Directory]::CreateDirectory($launcherDirectory) | Out-Null
    $stagingDirectory = Join-Path $launcherDirectory ('.install-' + [Guid]::NewGuid().ToString('N'))
    [System.IO.Directory]::CreateDirectory($stagingDirectory) | Out-Null
    foreach ($name in @('Start.ps1', 'updater.cjs', 'bootstrap.json')) {
        Copy-Item -LiteralPath (Join-Path $sourceDirectory $name) -Destination (Join-Path $stagingDirectory $name) -Force
    }
    Stop-ManagedBotProcesses | Out-Null
    if ($null -ne $legacyFolderToStop) {
        foreach ($legacy in $legacyCandidates) {
            if ([string]::Equals($legacy.Folder, $legacyFolderToStop, [StringComparison]::OrdinalIgnoreCase)) {
                Stop-VerifiedBotTree -Process $legacy.ParentProcess
            }
        }
    }
    foreach ($name in @('Start.ps1', 'updater.cjs', 'bootstrap.json')) {
        Copy-Item -LiteralPath (Join-Path $stagingDirectory $name) -Destination (Join-Path $launcherDirectory $name) -Force
    }

    $stableStart = Join-Path $launcherDirectory 'Start.ps1'
    $launchArguments = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $stableStart + '" -Background'
    $startupDirectory = [Environment]::GetFolderPath('Startup')
    if ([string]::IsNullOrWhiteSpace($startupDirectory)) { throw 'Der Autostart-Ordner des Windows-Kontos fehlt.' }
    [System.IO.Directory]::CreateDirectory($startupDirectory) | Out-Null
    $shortcutShell = New-Object -ComObject WScript.Shell
    try {
        $shortcut = $shortcutShell.CreateShortcut((Join-Path $startupDirectory 'Pet Crackers Bot.lnk'))
        try {
            $shortcut.TargetPath = $powerShellExecutable
            $shortcut.Arguments = $launchArguments
            $shortcut.WorkingDirectory = $launcherDirectory
            $shortcut.WindowStyle = 7
            $shortcut.Description = 'Pet Crackers Bot mit automatischen Updates'
            $shortcut.Save()
        } finally { [System.Runtime.InteropServices.Marshal]::ReleaseComObject($shortcut) | Out-Null }
    } finally { [System.Runtime.InteropServices.Marshal]::ReleaseComObject($shortcutShell) | Out-Null }

    Start-Process -FilePath $powerShellExecutable -ArgumentList $launchArguments -WorkingDirectory $launcherDirectory -WindowStyle Hidden | Out-Null
    Write-Host 'Eingerichtet. Der Bot startet im Hintergrund und kuenftig bei deinem Windows-Login.' -ForegroundColor Green
    $deadline = (Get-Date).AddSeconds(15)
    do {
        $status = Read-BotRunnerStatus
        $managedProcesses = @(Get-ManagedBotProcesses)
        if ($null -ne $status -and $status.state -ceq 'online' -and @($managedProcesses.ProcessId) -contains [int]$status.pid) { break }
        Start-Sleep -Milliseconds 750
    } while ((Get-Date) -lt $deadline)
    Show-BotStatus
    Write-Host 'Erste Installation/Verbindung kann noch laufen. STATUS-WINDOWS.bat zeigt den aktuellen Stand.'
    exit 0
} catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
    exit 1
} finally {
    if ($null -ne $stagingDirectory -and (Test-Path -LiteralPath $stagingDirectory -PathType Container)) {
        Remove-Item -LiteralPath $stagingDirectory -Recurse -Force -ErrorAction SilentlyContinue
    }
}

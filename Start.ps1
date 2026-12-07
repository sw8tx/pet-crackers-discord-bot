param(
    [switch]$NewToken,
    [switch]$PrepareOnly,
    [switch]$Background,
    [string]$LegacyTokenPath
)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$secureToken = $null
$launcherLog = $null
$launcherMutex = $null
$ownsLauncherMutex = $false

function Read-BotToken {
    param([string]$Path)
    try {
        $encryptedToken = [System.IO.File]::ReadAllText($Path).Trim()
        if ([string]::IsNullOrWhiteSpace($encryptedToken)) { throw 'Empty token file.' }
        $savedToken = ConvertTo-SecureString -String $encryptedToken -ErrorAction Stop
        if ($savedToken.Length -eq 0) {
            $savedToken.Dispose()
            throw 'Empty token.'
        }
        return $savedToken
    } catch {
        throw 'Gespeicherter Token konnte nicht entschluesselt werden. Er gilt nur fuer dasselbe Windows-Konto auf diesem PC. Falls noetig TOKEN-AENDERN.bat starten.'
    }
}

function Save-BotToken {
    param([System.Security.SecureString]$Value, [string]$Path)
    $encryptedToken = ConvertFrom-SecureString -SecureString $Value
    $temporaryTokenFile = Join-Path ([System.IO.Path]::GetDirectoryName($Path)) ('.discord-token-' + [Guid]::NewGuid().ToString('N') + '.tmp')
    try {
        [System.IO.File]::WriteAllText($temporaryTokenFile, $encryptedToken, [System.Text.Encoding]::ASCII)
        if ([System.IO.File]::Exists($Path)) {
            [System.IO.File]::Replace($temporaryTokenFile, $Path, $null)
        } else {
            [System.IO.File]::Move($temporaryTokenFile, $Path)
        }
    } finally {
        if ([System.IO.File]::Exists($temporaryTokenFile)) {
            [System.IO.File]::Delete($temporaryTokenFile)
        }
    }
}

try {
    if ($Background -and $NewToken) { throw 'Ein neuer Token muss interaktiv mit TOKEN-AENDERN.bat hinterlegt werden.' }
    if (-not (Get-Command node.exe -ErrorAction SilentlyContinue) -or -not (Get-Command npm.cmd -ErrorAction SilentlyContinue)) {
        throw 'Bitte Node.js 22.12 oder neuer installieren: https://nodejs.org/'
    }
    $version = [version]((& node.exe -p 'process.versions.node').Trim().Split('-')[0])
    if ($version -lt [version]'22.12.0') { throw 'Node.js 22.12 oder neuer wird benoetigt.' }
    $botLocalData = [Environment]::GetFolderPath('LocalApplicationData')
    if ([string]::IsNullOrWhiteSpace($botLocalData)) {
        throw 'Der lokale Windows-Anwendungsdatenordner konnte nicht ermittelt werden.'
    }
    $botDataDirectory = Join-Path $botLocalData 'PetCrackersBot'
    $secretsDirectory = Join-Path $botDataDirectory 'secrets'
    $logsDirectory = Join-Path $botDataDirectory 'logs'
    [System.IO.Directory]::CreateDirectory($secretsDirectory) | Out-Null
    [System.IO.Directory]::CreateDirectory($logsDirectory) | Out-Null
    $launcherLog = Join-Path $logsDirectory 'launcher.log'
    $tokenFile = Join-Path $secretsDirectory 'discord-token.dpapi'
    $legacyTokenFile = Join-Path $PSScriptRoot '.token.dpapi'
    if (-not (Test-Path -LiteralPath $legacyTokenFile -PathType Leaf) -and -not [string]::IsNullOrWhiteSpace($LegacyTokenPath)) {
        $legacyTokenFile = [System.IO.Path]::GetFullPath($LegacyTokenPath)
    }

    if ($NewToken) {
        $secureToken = Read-Host 'Discord BOT-Token (Eingabe verborgen)' -AsSecureString
        if ($secureToken.Length -eq 0) { throw 'Kein Token eingegeben.' }
        Save-BotToken -Value $secureToken -Path $tokenFile
    } elseif (Test-Path -LiteralPath $tokenFile -PathType Leaf) {
        $secureToken = Read-BotToken -Path $tokenFile
    } elseif (Test-Path -LiteralPath $legacyTokenFile -PathType Leaf) {
        $secureToken = Read-BotToken -Path $legacyTokenFile
        Save-BotToken -Value $secureToken -Path $tokenFile
        Write-Host 'Vorhandenen Token automatisch in den dauerhaften Speicher uebernommen.' -ForegroundColor Cyan
    } else {
        if ($Background) { throw 'Kein gespeicherter Token vorhanden. START-WINDOWS.bat einmal interaktiv ausfuehren.' }
        $secureToken = Read-Host 'Discord BOT-Token (einmalige Eingabe, verborgen)' -AsSecureString
        if ($secureToken.Length -eq 0) { throw 'Kein Token eingegeben.' }
        Save-BotToken -Value $secureToken -Path $tokenFile
    }
    if ($PrepareOnly) {
        Write-Host 'Token sicher hinterlegt. Bei Updates wird er weiterverwendet.' -ForegroundColor Green
        exit 0
    }
    $updaterPath = Join-Path $PSScriptRoot 'updater.cjs'
    if (-not (Test-Path -LiteralPath $updaterPath -PathType Leaf)) {
        throw 'updater.cjs fehlt. START-WINDOWS.bat erneut aus dem vollstaendig entpackten Paket starten.'
    }
    # One launcher per Windows user, including across simultaneous login sessions.
    # Keep the mutex until the updater and its children have finished.
    $currentUserSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $mutexName = 'Global\PetCrackersBot.Launcher.' + $currentUserSid
    $launcherMutex = [System.Threading.Mutex]::new($false, $mutexName)
    try {
        # A previous launcher's final cleanup can briefly overlap an installer restart.
        $ownsLauncherMutex = $launcherMutex.WaitOne(5000)
    } catch [System.Threading.AbandonedMutexException] {
        $ownsLauncherMutex = $true
    }
    if (-not $ownsLauncherMutex) {
        if ($Background) {
            Add-Content -LiteralPath $launcherLog -Value ((Get-Date).ToString('o') + ' Bot-Launcher laeuft bereits; zweiter Start beendet.') -Encoding UTF8
        } else {
            Write-Host 'Der Bot-Launcher laeuft bereits. Es wurde keine zweite Instanz gestartet.' -ForegroundColor Cyan
        }
        exit 0
    }
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureToken)
    try { $env:DISCORD_BOT_TOKEN = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr).Trim() }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
    $secureToken.Dispose()
    $secureToken = $null
    $env:PET_CRACKERS_DATA_DIR = $botDataDirectory
    $nodeExecutable = (Get-Command node.exe -ErrorAction Stop).Source
    if ($Background) {
        $runnerProcess = Start-Process -FilePath $nodeExecutable -ArgumentList ('"' + $updaterPath + '"') -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -RedirectStandardOutput (Join-Path $logsDirectory 'runner-output.log') -RedirectStandardError (Join-Path $logsDirectory 'runner-error.log') -Wait -PassThru
        $code = $runnerProcess.ExitCode
    } else {
        Write-Host 'Bot mit automatischen Updates startet ...' -ForegroundColor Green
        & $nodeExecutable $updaterPath
        $code = $LASTEXITCODE
    }
    if ($code -eq 78 -and -not $Background) { Write-Host 'Token pruefen: TOKEN-AENDERN.bat starten.' -ForegroundColor Yellow }
    exit $code
} catch {
    if ($Background) {
        if ($null -ne $launcherLog) {
            try { Add-Content -LiteralPath $launcherLog -Value ((Get-Date).ToString('o') + ' ' + $_.Exception.Message) -Encoding UTF8 } catch { }
        }
    } else {
        Write-Host $_.Exception.Message -ForegroundColor Red
    }
    exit 1
} finally {
    if ($null -ne $secureToken) { $secureToken.Dispose() }
    Remove-Item Env:DISCORD_BOT_TOKEN -ErrorAction SilentlyContinue
    Remove-Item Env:PET_CRACKERS_DATA_DIR -ErrorAction SilentlyContinue
    if ($null -ne $launcherMutex) {
        if ($ownsLauncherMutex) {
            try { $launcherMutex.ReleaseMutex() } catch { }
        }
        $launcherMutex.Dispose()
    }
}

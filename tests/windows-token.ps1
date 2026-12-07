$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows') {
    throw 'This fake-token test is only for an ephemeral Windows GitHub Actions runner.'
}
$projectDirectory = Split-Path -Parent $PSScriptRoot
$dataDirectory = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'PetCrackersBot'
if (Test-Path -LiteralPath $dataDirectory) {
    throw 'Refusing to touch an existing bot data directory.'
}
$scratchDirectory = Join-Path ([System.IO.Path]::GetTempPath()) ('PetCrackersTokenTest-' + [Guid]::NewGuid().ToString('N'))
$windowsPowerShell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$dummyToken = 'test-only-not-a-discord-token-' + [Guid]::NewGuid().ToString('N')
$savedToken = Join-Path $dataDirectory 'secrets\discord-token.dpapi'

function Invoke-Preparation {
    param([string]$Script, [string]$LegacyPath, [int]$ExpectedCode = 0, [switch]$BackgroundMode)
    $startInfo = New-Object System.Diagnostics.ProcessStartInfo
    $startInfo.FileName = $windowsPowerShell
    # A raw ProcessStartInfo does not apply pwsh's native WinPS module-path cleanup.
    # Let Windows PowerShell build its own compatible module search path.
    [void]$startInfo.EnvironmentVariables.Remove('PSModulePath')
    $startInfo.Arguments = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $Script + '" -PrepareOnly'
    if ($BackgroundMode) { $startInfo.Arguments += ' -Background' }
    if ($LegacyPath) { $startInfo.Arguments += ' -LegacyTokenPath "' + $LegacyPath + '"' }
    $startInfo.UseShellExecute = $false
    $startInfo.CreateNoWindow = $true
    $startInfo.RedirectStandardOutput = $true
    $startInfo.RedirectStandardError = $true
    $child = New-Object System.Diagnostics.Process
    $child.StartInfo = $startInfo
    try {
        [void]$child.Start()
        $stdout = $child.StandardOutput.ReadToEndAsync()
        $stderr = $child.StandardError.ReadToEndAsync()
        if (-not $child.WaitForExit(30000)) {
            $child.Kill()
            throw 'Token preparation timed out.'
        }
        $output = $stdout.GetAwaiter().GetResult() + $stderr.GetAwaiter().GetResult()
        if ($child.ExitCode -ne $ExpectedCode) {
            $diagnosticLog = Join-Path $dataDirectory 'logs\launcher.log'
            if (Test-Path -LiteralPath $diagnosticLog) { $output += [System.IO.File]::ReadAllText($diagnosticLog) }
            throw ('Unexpected preparation exit code: ' + $child.ExitCode + '. ' + $output)
        }
    } finally { $child.Dispose() }
}

function Read-FakeToken {
    $value = ConvertTo-SecureString -String ([System.IO.File]::ReadAllText($savedToken).Trim())
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($value)
    try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) }
    finally {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
        $value.Dispose()
    }
}

try {
    [void][System.IO.Directory]::CreateDirectory($scratchDirectory)
    $legacyFile = Join-Path $scratchDirectory '.token.dpapi'
    $secureDummy = ConvertTo-SecureString -String $dummyToken -AsPlainText -Force
    try {
        [System.IO.File]::WriteAllText($legacyFile, (ConvertFrom-SecureString -SecureString $secureDummy))
    } finally { $secureDummy.Dispose() }

    Invoke-Preparation -Script (Join-Path $projectDirectory 'Start.ps1') -LegacyPath $legacyFile
    if ((Read-FakeToken) -ne $dummyToken) { throw 'Legacy token was not imported correctly.' }
    $savedCiphertext = [System.IO.File]::ReadAllText($savedToken)

    $freshDirectory = Join-Path $scratchDirectory 'fresh-download'
    [void][System.IO.Directory]::CreateDirectory($freshDirectory)
    $freshLauncher = Join-Path $freshDirectory 'Start.ps1'
    Copy-Item -LiteralPath (Join-Path $projectDirectory 'Start.ps1') -Destination $freshLauncher
    Remove-Item -LiteralPath $legacyFile
    Invoke-Preparation -Script $freshLauncher -BackgroundMode
    if ((Read-FakeToken) -ne $dummyToken -or [System.IO.File]::ReadAllText($savedToken) -ne $savedCiphertext) {
        throw 'A fresh download did not reuse the saved token unchanged.'
    }

    [System.IO.File]::WriteAllText($savedToken, 'deliberately-invalid-test-ciphertext')
    Invoke-Preparation -Script $freshLauncher -ExpectedCode 1 -BackgroundMode
    if ([System.IO.File]::ReadAllText($savedToken) -ne 'deliberately-invalid-test-ciphertext') {
        throw 'Unreadable credentials were silently replaced.'
    }
    Write-Host 'PASS: Windows PowerShell imported the fake legacy token, reused it from a new folder, and rejected unreadable credentials without prompting.'
} finally {
    if (Test-Path -LiteralPath $scratchDirectory) { Remove-Item -LiteralPath $scratchDirectory -Recurse -Force }
    if (Test-Path -LiteralPath $dataDirectory) { Remove-Item -LiteralPath $dataDirectory -Recurse -Force }
}

# Installs Fresta on Windows, from the releases of https://github.com/mussitech/fresta.
# The installer does not run unless it matches the release's SHA256SUMS.txt. No administrator.
#
#   $env:FRESTA_VERSION   a release, such as 1.1.0 (default: the latest)
#
# The last line calls Install-Fresta, so a download of this script that was cut short runs nothing.

function Invoke-SecureCurl {
    # The curl of Windows itself. -q comes first: no .curlrc can turn the checks of TLS off.
    # A download under 1 KB a second for a minute has stalled, and ends.
    $curl = Join-Path $env:SystemRoot 'System32\curl.exe'
    if (-not (Test-Path -LiteralPath $curl)) { throw 'This script needs Windows 10 1803 or later.' }
    # PowerShell ISE 5.1 turns what curl writes to stderr, such as the progress, into errors that
    # would end the script. The exit code is what tells.
    $ErrorActionPreference = 'Continue'
    & $curl -q --proto '=https' --proto-redir '=https' --tlsv1.2 --connect-timeout 20 --speed-limit 1024 --speed-time 60 --fail --show-error --location @args
    if ($LASTEXITCODE -ne 0) {
        throw 'The download failed. Behind a proxy, set HTTPS_PROXY. Fresta was not installed.'
    }
}

function Save-Download([string] $Url, [string] $Path, [switch] $Progress) {
    $show = if ($Progress) { '--progress-bar' } else { '--silent' }
    Invoke-SecureCurl $show --output $Path $Url
}

function Get-LatestUrl([string] $Repository) {
    Invoke-SecureCurl --silent --head --output NUL --write-out '%{url_effective}' "$Repository/releases/latest"
}

function Assert-Checksum([string] $SumsPath, [string] $Path, [string] $Name) {
    $found = @(Get-Content -LiteralPath $SumsPath | Where-Object { ($_ -split '\s+')[-1].TrimStart('*') -ceq $Name })
    if ($found.Count -ne 1 -or $found[0] -cnotmatch ('\A([0-9a-f]{64}) [ *]' + [regex]::Escape($Name) + '\z')) {
        throw "SHA256SUMS.txt does not have exactly one good line for $Name. Fresta was not installed."
    }
    $want = $Matches[1]
    if ((Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant() -cne $want) {
        throw "$Name does not match its checksum. Fresta was not installed."
    }
}

function Invoke-Installer([string] $Path) {
    $process = Start-Process -FilePath $Path -PassThru
    $null = $process.Handle # Without this, Windows PowerShell loses the exit code.
    $process.WaitForExit()
    if ($process.ExitCode -ne 0) {
        throw "The installer stopped with code $($process.ExitCode). Another Fresta installer may be running: close it and run this again."
    }
}

function Test-Elevated {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    ([Security.Principal.WindowsPrincipal] $identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Get-LocalFolder { [Environment]::GetFolderPath('LocalApplicationData') }

# Windows names the owner of another person's process only to an administrator.
function Get-OwnerSid([int] $Id) {
    (Get-CimInstance Win32_Process -Filter "ProcessId = $Id" -ErrorAction SilentlyContinue |
        Invoke-CimMethod -MethodName GetOwnerSid -ErrorAction SilentlyContinue).Sid
}

# The installer closes a running Fresta, and the connections of its agents with it.
function Assert-NotRunning {
    # Yours, in this session or in another: other people of the computer have their own copy.
    $session = [Diagnostics.Process]::GetCurrentProcess().SessionId
    $you = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    if (Get-Process -Name Fresta -ErrorAction SilentlyContinue |
        Where-Object { $_.SessionId -eq $session -or (Get-OwnerSid $_.Id) -eq $you }) {
        throw 'Fresta is running. Quit it, and the agents connected to it, then run this again.'
    }
}

# The installer may end well without installing, as when it is cancelled: ask Windows.
function Test-Installed([string] $Version) {
    $programs = Get-ChildItem -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall' -ErrorAction SilentlyContinue
    [bool] ($programs | Where-Object { $_.GetValue('DisplayName') -ceq "Fresta $Version" })
}

function Install-Fresta {
    $ErrorActionPreference = 'Stop'
    $repository = 'https://github.com/mussitech/fresta'
    $name = 'Fresta-win-x64.exe'

    if ($env:OS -ne 'Windows_NT') { throw 'This script is for Windows. On macOS and Linux use install.sh.' }
    if (-not [Environment]::Is64BitOperatingSystem) { throw 'There is only a 64-bit build for Windows.' }
    if (Test-Elevated) {
        throw "This PowerShell runs as administrator. Fresta installs for your user: open a normal one. Where every PowerShell is an administrator's, download $name from $repository/releases and run it."
    }
    Assert-NotRunning

    $version = $env:FRESTA_VERSION
    if (-not $version) {
        $url = Get-LatestUrl $repository
        $prefix = "$repository/releases/tag/"
        if (-not "$url".StartsWith($prefix)) { throw 'GitHub did not name a latest release.' }
        $version = "$url".Substring($prefix.Length)
    }
    if ($version -cnotmatch '\Av?[0-9]+\.[0-9]+\.[0-9]+\z') { throw 'Not a version such as 1.1.0.' }
    $version = $version.TrimStart('v')

    $folder = Join-Path (Get-LocalFolder) ('Temp\fresta-' + [Guid]::NewGuid().ToString('N'))
    $null = New-Item -ItemType Directory -Path $folder
    try {
        $base = "$repository/releases/download/v$version"
        $sums = Join-Path $folder 'SHA256SUMS.txt'
        $installer = Join-Path $folder $name
        Write-Output "Downloading Fresta $version ($name)..."
        Save-Download "$base/SHA256SUMS.txt" $sums
        Save-Download "$base/$name" $installer -Progress
        Assert-Checksum $sums $installer $name

        # curl does not mark what it downloads. This is the mark of a file from the internet,
        # so that SmartScreen still checks the installer and asks you.
        Set-Content -LiteralPath $installer -Stream Zone.Identifier -Value '[ZoneTransfer]', 'ZoneId=3', "HostUrl=$base/$name"
        Write-Output 'The installer is not signed by Microsoft. If SmartScreen appears, press More info and Run anyway.'
        Assert-NotRunning
        $already = Test-Installed $version
        Invoke-Installer $installer
        if (-not (Test-Installed $version)) {
            throw "The installer ended, but Fresta $version is not among your installed programs."
        }
        if ($already) {
            Write-Output "Fresta $version was already installed. If you cancelled the installer, nothing changed."
        }
        else {
            Write-Output "Fresta $version is installed."
        }
    }
    finally {
        Remove-Item -LiteralPath $folder -Recurse -Force -ErrorAction SilentlyContinue
        if (Test-Path -LiteralPath $folder) { Write-Warning "Could not remove $folder. Delete it by hand." }
    }
}

Install-Fresta

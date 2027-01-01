# Installs Fresta on Windows, from the releases of https://github.com/mussitech/fresta.
# The installer does not run unless it matches the release's SHA256SUMS.txt. No administrator.
#
#   $env:FRESTA_VERSION   a release, such as 1.1.0 (default: the latest)
#
# The last line calls Install-Fresta, so a download of this script that was cut short runs nothing.

function Invoke-SecureCurl {
    # The curl of Windows itself. -q comes first: no .curlrc can turn the checks of TLS off.
    $curl = Join-Path $env:SystemRoot 'System32\curl.exe'
    if (-not (Test-Path -LiteralPath $curl)) { throw 'This script needs Windows 10 1803 or later.' }
    & $curl -q --proto '=https' --proto-redir '=https' --tlsv1.2 --connect-timeout 20 --fail --silent --show-error --location @args
    if ($LASTEXITCODE -ne 0) { throw 'The download failed. Fresta was not installed.' }
}

function Save-Download([string] $Url, [string] $Path) {
    Invoke-SecureCurl --output $Path $Url
}

function Get-LatestUrl([string] $Repository) {
    Invoke-SecureCurl --head --output NUL --write-out '%{url_effective}' "$Repository/releases/latest"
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
    if ($process.ExitCode -ne 0) { throw "The installer stopped with code $($process.ExitCode)." }
}

function Install-Fresta {
    $ErrorActionPreference = 'Stop'
    $repository = 'https://github.com/mussitech/fresta'
    $name = 'Fresta-win-x64.exe'

    if ($env:OS -ne 'Windows_NT') { throw 'This script is for Windows. On macOS and Linux use install.sh.' }
    if (-not [Environment]::Is64BitOperatingSystem) { throw 'There is only a 64-bit build for Windows.' }
    # The installer closes a running Fresta, and the connections of its agents with it.
    if (Get-Process -Name Fresta -ErrorAction SilentlyContinue) {
        throw 'Fresta is running. Quit it, and the agents connected to it, then run this again.'
    }

    $version = $env:FRESTA_VERSION
    if (-not $version) {
        $url = Get-LatestUrl $repository
        $prefix = "$repository/releases/tag/"
        if (-not "$url".StartsWith($prefix)) { throw 'GitHub did not name a latest release.' }
        $version = "$url".Substring($prefix.Length)
    }
    if ($version -cnotmatch '\Av?[0-9]+\.[0-9]+\.[0-9]+\z') { throw 'Not a version such as 1.1.0.' }
    $version = $version.TrimStart('v')

    $folder = Join-Path ([IO.Path]::GetTempPath()) ('fresta-' + [Guid]::NewGuid().ToString('N'))
    $null = New-Item -ItemType Directory -Path $folder
    try {
        $base = "$repository/releases/download/v$version"
        $sums = Join-Path $folder 'SHA256SUMS.txt'
        $installer = Join-Path $folder $name
        Write-Output "Downloading Fresta $version ($name)..."
        Save-Download "$base/SHA256SUMS.txt" $sums
        Save-Download "$base/$name" $installer
        Assert-Checksum $sums $installer $name

        # curl does not mark what it downloads. This is the mark of a file from the internet,
        # so that SmartScreen still checks the installer and asks you.
        Set-Content -LiteralPath $installer -Stream Zone.Identifier -Value '[ZoneTransfer]', 'ZoneId=3', "HostUrl=$base/$name"
        Write-Output 'The installer is not signed by Microsoft. If SmartScreen appears, press More info and Run anyway.'
        Invoke-Installer $installer
        Write-Output "Fresta $version is installed."
    }
    finally {
        Remove-Item -LiteralPath $folder -Recurse -Force -ErrorAction SilentlyContinue
        if (Test-Path -LiteralPath $folder) { Write-Warning "Could not remove $folder. Delete it by hand." }
    }
}

Install-Fresta

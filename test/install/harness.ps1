# Runs Install-Fresta from install.ps1 with the network, the processes and the installer replaced.
param([Parameter(Mandatory)] [string] $Script)
$ErrorActionPreference = 'Stop'

$errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($Script, [ref] $null, [ref] $errors)
if ($errors) { throw "install.ps1 does not parse: $errors" }

# A download cut short runs nothing only if all there is before the last line is functions.
$statements = @($ast.EndBlock.Statements)
$functions = @($statements | Where-Object { $_ -is [Management.Automation.Language.FunctionDefinitionAst] })
if ($functions.Count -ne $statements.Count - 1 -or $statements[-1].Extent.Text -cne 'Install-Fresta') {
    throw 'install.ps1 must be functions and then one call to Install-Fresta.'
}
foreach ($function in $functions) { . ([scriptblock]::Create($function.Extent.Text)) }

function Save-Download([string] $Url, [string] $Path) {
    Add-Content -LiteralPath $env:CALLS -Value $Url
    Copy-Item -LiteralPath (Join-Path $env:FIXTURES $Url.Split('/')[-1]) -Destination $Path
}
function Get-LatestUrl([string] $Repository) { "$Repository/releases/tag/v9.9.9" }
# The runners of CI are elevated, and their LocalApplicationData cannot be moved.
function Test-Elevated { [bool] $env:FAKE_ELEVATED }
function Get-LocalFolder { $env:FAKE_LOCAL }
# 'late' is a Fresta that was opened while the installer was downloading. In a session of its own,
# 'other' is the one of another person and 'elsewhere' is yours.
function Get-Process {
    $session = [Diagnostics.Process]::GetCurrentProcess().SessionId
    if ($env:FAKE_RUNNING -in 'other', 'elsewhere') { $session++ }
    elseif ($env:FAKE_RUNNING -ne 'late' -or -not (Test-Path -LiteralPath $env:CALLS)) { return }
    [pscustomobject] @{ Id = 1; SessionId = $session }
}
function Get-OwnerSid {
    if ($env:FAKE_RUNNING -eq 'elsewhere') { [Security.Principal.WindowsIdentity]::GetCurrent().User.Value }
}
function Invoke-Installer([string] $Path) {
    $mark = Get-Content -LiteralPath $Path -Stream Zone.Identifier
    Add-Content -LiteralPath $env:CALLS -Value "ran $mark"
}
function Test-Installed {
    $ran = (Test-Path -LiteralPath $env:CALLS) -and (Select-String -LiteralPath $env:CALLS -Pattern '^ran ' -Quiet)
    $ran -and -not $env:FAKE_CANCELLED
}

Install-Fresta

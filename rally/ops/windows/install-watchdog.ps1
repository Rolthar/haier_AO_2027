<#
.SYNOPSIS
  Installs the Rally watchdog as a logon task for the kiosk user.

.DESCRIPTION
  Run once, elevated. It:
    1. copies watchdog.ps1 to C:\HaierStation\rally\ops\,
    2. creates the build folders (C:\HaierStation\rally\unity\builds) and the log folder, and lets
       the kiosk user write the log,
    3. registers the scheduled task "Haier Rally watchdog": at logon of the kiosk user, in their
       desktop session, hidden, restarted if it ever stops, never time-limited.

  Then deploy the first Unity build:
    C:\HaierStation\rally\ops\watchdog.ps1 -Deploy D:\Rally-build

.EXAMPLE
  .\install-watchdog.ps1 -KioskUser kiosk
#>
[CmdletBinding()]
param(
  [string] $KioskUser = 'kiosk',
  [string] $InstallDir = 'C:\HaierStation\rally\ops',
  [string] $UnityRoot = 'C:\HaierStation\rally\unity',
  [string] $LogDir = 'C:\ProgramData\HaierStation\rally\logs',
  [string] $TaskName = 'Haier Rally watchdog'
)

$ErrorActionPreference = 'Stop'

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'Run this from an elevated PowerShell (Run as administrator).'
}
$account = "$env:COMPUTERNAME\$KioskUser"
try { $null = (New-Object Security.Principal.NTAccount($account)).Translate([Security.Principal.SecurityIdentifier]) }
catch { throw "There is no local user '$KioskUser'. Create it first (see README.md)." }

# 1 and 2: files and folders.
foreach ($dir in @($InstallDir, (Join-Path $UnityRoot 'builds'), $LogDir)) {
  New-Item -ItemType Directory -Path $dir -Force | Out-Null
}
Copy-Item -Path (Join-Path $PSScriptRoot 'watchdog.ps1') -Destination $InstallDir -Force
# The kiosk user writes the watchdog log and last-good.txt; everything else stays admin-only.
icacls $LogDir /grant "${account}:(OI)(CI)M" | Out-Null
# (last-good.txt: the build the watchdog has seen run well, for -Rollback.)
$lastGood = Join-Path $UnityRoot 'last-good.txt'
if (-not (Test-Path $lastGood)) { New-Item -ItemType File -Path $lastGood | Out-Null }
icacls $lastGood /grant "${account}:M" | Out-Null

# 3: the logon task.
$script = Join-Path $InstallDir 'watchdog.ps1'
$action = New-ScheduledTaskAction -Execute 'powershell.exe' `
  -Argument "-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$script`" -Root `"$UnityRoot`""
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $account
$taskPrincipal = New-ScheduledTaskPrincipal -UserId $account -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
  -MultipleInstances IgnoreNew -StartWhenAvailable
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $taskPrincipal `
  -Settings $settings -Description 'Starts the Rally Unity game and restarts it if it exits or hangs.' -Force | Out-Null

Write-Host "Installed '$TaskName' for $account."
Write-Host "Deploy a build:  $script -Deploy <folder with Rally.exe>"
Write-Host 'It starts at the next logon of the kiosk user (or: Start-ScheduledTask -TaskName ''Haier Rally watchdog'' while logged in).'

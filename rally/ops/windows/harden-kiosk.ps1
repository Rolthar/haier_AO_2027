<#
.SYNOPSIS
  Hardens the Rally mini PC (Windows 11 Pro) as a kiosk. Safe to run again.

.DESCRIPTION
  Run elevated, after Windows is fully updated (bench week) and the kiosk user exists. Each step
  says what it did; steps that cannot be scripted print what to do by hand.

    1. Power: never sleep, hibernate or turn off the display or disk on AC; hibernation off
       (which also turns off Fast Startup, so every boot is a cold boot); USB selective suspend
       off, and USB hubs may not be turned off to save power.
    2. Windows Update: notify before download, active hours 06:00 to 24:00, updates paused for
       35 days, Delivery Optimisation and Store auto-updates off, and the Ethernet connection
       marked as metered.
    3. Notifications and nags off: consumer features, spotlight and OneDrive (machine policies),
       and the kiosk user's own toasts, tips, "finish setting up" and screen saver.
    4. Crash dialogs: Windows Error Reporting DontShowUI = 1, so a Unity crash never leaves a
       dialog that blocks the restart.
    5. Network: the Ethernet profile set to Private, and an inbound firewall rule for TCP 8080 on
       the Private profile only (the ambassador iPads).
    6. Defender: the game, station and data folders excluded from scans.
    7. Auto-login of the kiosk user with Sysinternals Autologon (password stored encrypted), if
       -AutologonExe is given; otherwise the steps are printed.

  Not scripted (see README.md): BIOS "Restore on AC power loss = Power On", portrait orientation
  in Settings > Display, TV 2 Game Mode, the EDID emulator.

.EXAMPLE
  .\harden-kiosk.ps1 -KioskUser kiosk -AutologonExe C:\Tools\Autologon64.exe
#>
[CmdletBinding()]
param(
  [string] $KioskUser = 'kiosk',
  [string] $AutologonExe = '',
  [int] $Port = 8080,
  [int] $PauseDays = 35,
  [string[]] $DefenderExclusions = @('C:\HaierStation', 'C:\ProgramData\HaierStation')
)

$ErrorActionPreference = 'Stop'

$me = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'Run this from an elevated PowerShell (Run as administrator).'
}

function Step([string] $Text) { Write-Host ''; Write-Host "== $Text" -ForegroundColor Cyan }
function Done([string] $Text) { Write-Host "   ok: $Text" }
function Manual([string] $Text) { Write-Host "   BY HAND: $Text" -ForegroundColor Yellow }

function Set-Reg([string] $Path, [string] $Name, $Value, [string] $Type = 'DWord') {
  if (-not (Test-Path $Path)) { New-Item -Path $Path -Force | Out-Null }
  New-ItemProperty -Path $Path -Name $Name -Value $Value -PropertyType $Type -Force | Out-Null
}

# ---------------------------------------------------------------------------------------------
Step '1. Power'

# Timeouts of 0 mean never, on AC power (the mini PC has no battery).
powercfg /change standby-timeout-ac 0
powercfg /change hibernate-timeout-ac 0
powercfg /change monitor-timeout-ac 0
powercfg /change disk-timeout-ac 0
# Fast Startup is a half-hibernate; with hibernation off there is no Fast Startup either.
powercfg /hibernate off
Done 'no sleep, hibernate, display or disk timeout on AC; hibernation and Fast Startup off'

# USB selective suspend (subgroup "USB settings", setting "USB selective suspend"): 0 = disabled.
powercfg /setacvalueindex SCHEME_CURRENT 2a737441-1930-4402-8d77-b2bebba308a3 48e6b7a6-50f5-4782-a5d4-53bb8f07e226 0
powercfg /setdcvalueindex SCHEME_CURRENT 2a737441-1930-4402-8d77-b2bebba308a3 48e6b7a6-50f5-4782-a5d4-53bb8f07e226 0
powercfg /setactive SCHEME_CURRENT
Done 'USB selective suspend off'

# "Allow the computer to turn off this device to save power", unticked on every USB hub and
# controller: a suspended hub is a dead pad.
$hubs = 0
Get-CimInstance -Namespace root\wmi -ClassName MSPower_DeviceEnable -ErrorAction SilentlyContinue |
  Where-Object { $_.InstanceName -match '^USB\\|ROOT_HUB' } |
  ForEach-Object {
    if ($_.Enable) { Set-CimInstance -InputObject $_ -Property @{ Enable = $false }; $hubs++ }
  }
Done "USB power saving off on $hubs device(s)"

# ---------------------------------------------------------------------------------------------
Step '2. Windows Update'

$wu = 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate'
$au = "$wu\AU"
Set-Reg $au 'NoAutoUpdate' 0
# 2 = notify before download, so nothing installs (or restarts) by itself. (The policy
# NoAutoRebootWithLoggedOnUsers only matters with AUOptions 4, so it is not set.)
Set-Reg $au 'AUOptions' 2
Set-Reg $wu 'SetActiveHours' 1
Set-Reg $wu 'ActiveHoursStart' 6
Set-Reg $wu 'ActiveHoursEnd' 0                  # midnight
Done 'notify before download, active hours 06:00 to 24:00'

# Pause feature and quality updates (the same values Settings > Windows Update > Pause writes).
$start = (Get-Date).ToUniversalTime()
$end = $start.AddDays($PauseDays)
$ux = 'HKLM:\SOFTWARE\Microsoft\WindowsUpdate\UX\Settings'
$fmt = 'yyyy-MM-ddTHH:mm:ssZ'
Set-Reg $ux 'PauseUpdatesStartTime' $start.ToString($fmt) 'String'
Set-Reg $ux 'PauseUpdatesExpiryTime' $end.ToString($fmt) 'String'
Set-Reg $ux 'PauseFeatureUpdatesStartTime' $start.ToString($fmt) 'String'
Set-Reg $ux 'PauseFeatureUpdatesEndTime' $end.ToString($fmt) 'String'
Set-Reg $ux 'PauseQualityUpdatesStartTime' $start.ToString($fmt) 'String'
Set-Reg $ux 'PauseQualityUpdatesEndTime' $end.ToString($fmt) 'String'
Done "updates paused until $($end.ToLocalTime().ToString('d MMM yyyy'))"
Manual "check Settings > Windows Update shows 'Updates paused until ...'"

# Delivery Optimisation (peer-to-peer update downloads) off, and Store apps not auto-updated.
Set-Reg 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\DeliveryOptimization' 'DODownloadMode' 0
Set-Reg 'HKLM:\SOFTWARE\Policies\Microsoft\WindowsStore' 'AutoDownload' 2
Done 'Delivery Optimisation and Store auto-updates off'

# Metered Ethernet. The key is owned by TrustedInstaller, so this may be refused; then do it in
# Settings > Network & internet > Ethernet > Metered connection.
try {
  $cost = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\NetworkList\DefaultMediaCost'
  Set-ItemProperty -Path $cost -Name 'Ethernet' -Value 2   # 2 = metered
  Done 'Ethernet marked as metered'
} catch {
  Manual 'Settings > Network & internet > Ethernet > Metered connection: On'
}

# ---------------------------------------------------------------------------------------------
Step '3. Notifications and nags'

Set-Reg 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\CloudContent' 'DisableWindowsConsumerFeatures' 1
Set-Reg 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\CloudContent' 'DisableSoftLanding' 1
Set-Reg 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\CloudContent' 'DisableWindowsSpotlightFeatures' 1
Set-Reg 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\OneDrive' 'DisableFileSyncNGSC' 1
Done 'consumer features, spotlight and OneDrive off (machine)'

# The kiosk user's own settings: load their registry hive if they are not logged in.
$sid = (New-Object Security.Principal.NTAccount("$env:COMPUTERNAME\$KioskUser")).Translate([Security.Principal.SecurityIdentifier]).Value
$loaded = $false
if (-not (Test-Path "Registry::HKEY_USERS\$sid")) {
  $profilePath = (Get-CimInstance Win32_UserProfile | Where-Object { $_.SID -eq $sid }).LocalPath
  if (-not $profilePath) {
    Manual "log in as $KioskUser once (to create the profile), log out, and run this again"
  } else {
    reg load "HKU\$sid" (Join-Path $profilePath 'NTUSER.DAT') | Out-Null
    $loaded = $true
  }
}
if (Test-Path "Registry::HKEY_USERS\$sid") {
  $hkcu = "Registry::HKEY_USERS\$sid\Software"
  Set-Reg "$hkcu\Microsoft\Windows\CurrentVersion\PushNotifications" 'ToastEnabled' 0
  Set-Reg "$hkcu\Microsoft\Windows\CurrentVersion\UserProfileEngagement" 'ScoobeSystemSettingEnabled' 0
  $cdm = "$hkcu\Microsoft\Windows\CurrentVersion\ContentDeliveryManager"
  foreach ($name in @('SubscribedContent-310093Enabled', 'SubscribedContent-338388Enabled',
      'SubscribedContent-338389Enabled', 'SubscribedContent-353698Enabled', 'SystemPaneSuggestionsEnabled',
      'SoftLandingEnabled', 'RotatingLockScreenEnabled', 'RotatingLockScreenOverlayEnabled')) {
    Set-Reg $cdm $name 0
  }
  # Focus assist / Do Not Disturb on: no banners at all.
  Set-Reg "$hkcu\Microsoft\Windows\CurrentVersion\Notifications\Settings" 'NOC_GLOBAL_SETTING_TOASTS_ENABLED' 0
  # No screen saver for the kiosk user.
  Set-Reg "Registry::HKEY_USERS\$sid\Control Panel\Desktop" 'ScreenSaveActive' '0' 'String'
  Done "tips, 'finish setting up', suggestions, toasts and screen saver off for $KioskUser"
  if ($loaded) {
    # Release PowerShell's handles on the hive first, or the unload fails.
    [GC]::Collect()
    [GC]::WaitForPendingFinalizers()
    reg unload "HKU\$sid" | Out-Null
    if ($LASTEXITCODE -ne 0) {
      Write-Warning "Could not unload $KioskUser's registry hive (reg exit $LASTEXITCODE). Reboot before $KioskUser logs in, or the profile may load as a temporary one."
    }
  }
}

# ---------------------------------------------------------------------------------------------
Step '4. Crash dialogs'

$wer = 'HKLM:\SOFTWARE\Microsoft\Windows\Windows Error Reporting'
Set-Reg $wer 'DontShowUI' 1
Set-Reg 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\Windows Error Reporting' 'DontShowUI' 1
# No "Program has stopped working" on the desktop either.
Set-Reg 'HKLM:\SYSTEM\CurrentControlSet\Control\Windows' 'ErrorMode' 2
Done 'Windows Error Reporting DontShowUI = 1'

# ---------------------------------------------------------------------------------------------
Step '5. Network and firewall'

$ethernet = @(Get-NetConnectionProfile | Where-Object { $_.InterfaceAlias -like 'Ethernet*' })
if ($ethernet.Count -eq 0) {
  Write-Warning 'No connected adapter named Ethernet*: plug in the Ethernet lead and run this again, or set the profile by hand.'
  Manual 'Settings > Network & internet > Ethernet > Network profile type: Private'
}
foreach ($connection in $ethernet) {
  Set-NetConnectionProfile -InterfaceIndex $connection.InterfaceIndex -NetworkCategory Private
  Done "network profile of $($connection.InterfaceAlias) is Private"
}
$ruleName = "Haier Rally station (TCP $Port)"
Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -DisplayName $ruleName -Direction Inbound -Protocol TCP -LocalPort $Port `
  -Profile Private -Action Allow -Description 'Ambassador iPads reach the Rally station server.' | Out-Null
Done "inbound TCP $Port allowed on the Private profile only"

# ---------------------------------------------------------------------------------------------
Step '6. Defender exclusions'

foreach ($path in $DefenderExclusions) {
  try { Add-MpPreference -ExclusionPath $path; Done "excluded $path" }
  catch { Manual "add a Defender exclusion for $path ($_)" }
}

# ---------------------------------------------------------------------------------------------
Step '7. Auto-login'

if ($AutologonExe) {
  if (-not (Test-Path $AutologonExe)) { throw "No Autologon at $AutologonExe" }
  $secure = Read-Host "Password for $KioskUser" -AsSecureString
  $plain = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
  # Autologon stores the password as an LSA secret, not in plain text in the registry.
  & $AutologonExe $KioskUser $env:COMPUTERNAME $plain /accepteula
  $plain = $null
  Done "auto-login as $KioskUser"
} else {
  Manual 'download Autologon from https://learn.microsoft.com/sysinternals/downloads/autologon'
  Manual "run: Autologon64.exe $KioskUser $env:COMPUTERNAME <password> /accepteula  (or run this script with -AutologonExe)"
}

Write-Host ''
Write-Host 'Done. Also by hand: BIOS power-on after AC loss, portrait display, TV 2 Game Mode. Reboot to apply.' -ForegroundColor Green

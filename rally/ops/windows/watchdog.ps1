<#
.SYNOPSIS
  Keeps the Rally Unity game running on the kiosk, and deploys or rolls back game builds.

.DESCRIPTION
  Run with no switches by the "Haier Rally watchdog" logon task (install-watchdog.ps1), as the
  kiosk user, in the desktop session. The station server cannot do this: it is a service in
  session 0 and cannot start desktop apps.

  The loop, every 500 ms:
    - Unity is not running (exited or crashed): start it again, so it is back within 2 s.
    - Unity's window has not responded for HangSeconds: kill it (the next pass restarts it).
    - The station's /health says gameConnected = false (no /game request in the last 3 s) for
      SilentSeconds (30) in a row while the station is idle: kill it. Only checked while the
      station is idle, because the game makes no requests during a rally and on its result screens. Skipped if the station is down.
    - More than 5 restarts in 5 minutes: wait 10 s between restarts (and open FallbackUrl in
      Edge kiosk mode, if one is set), so a broken build does not spin the CPU.

  Builds live in  <Root>\builds\<name>\Rally.exe . <Root>\current.txt names the build to run and
  <Root>\previous.txt the one before it.

    watchdog.ps1 -Deploy D:\Rally-1.4.0     copy a build in and switch to it
    watchdog.ps1 -Rollback                  switch back to the previous build
    watchdog.ps1 -Status                    show the builds and whether Unity runs

  Deploy and Rollback stop Unity; the running watchdog starts the new build within 2 s.

  Windows PowerShell 5.1 (the one in Windows 11); no modules needed.
#>
[CmdletBinding(DefaultParameterSetName = 'Run')]
param(
  [Parameter(ParameterSetName = 'Deploy', Mandatory = $true)] [string] $Deploy,
  [Parameter(ParameterSetName = 'Rollback', Mandatory = $true)] [switch] $Rollback,
  [Parameter(ParameterSetName = 'Status', Mandatory = $true)] [switch] $Status,

  [string] $Root = 'C:\HaierStation\rally\unity',
  [string] $ExeName = 'Rally.exe',
  [string] $GameArgs = '-screen-fullscreen 1 -window-mode borderless',
  [string] $HealthUrl = 'http://127.0.0.1:8080/health',
  [int] $HangSeconds = 10,
  [int] $SilentSeconds = 30,
  [int] $StartupGraceSeconds = 30,
  [string] $FallbackUrl = '',
  [string] $LogFile = 'C:\ProgramData\HaierStation\rally\logs\watchdog.log'
)

$ErrorActionPreference = 'Stop'
$CurrentFile = Join-Path $Root 'current.txt'
$PreviousFile = Join-Path $Root 'previous.txt'
$BuildsDir = Join-Path $Root 'builds'

function Write-Log([string] $Message) {
  $line = '{0} {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss.fff'), $Message
  try {
    $dir = Split-Path $LogFile
    if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    # Keep the log small: start again past 5 MB.
    if ((Test-Path $LogFile) -and (Get-Item $LogFile).Length -gt 5MB) {
      Move-Item $LogFile "$LogFile.old" -Force
    }
    Add-Content -Path $LogFile -Value $line
  } catch { }
  Write-Host $line
}

function Get-BuildName([string] $File) {
  if (Test-Path $File) {
    $name = (Get-Content $File -Raw).Trim()
    if ($name) { return $name }
  }
  return $null
}

function Get-GameExe {
  $name = Get-BuildName $CurrentFile
  if (-not $name) { return $null }
  $exe = Join-Path (Join-Path $BuildsDir $name) $ExeName
  if (Test-Path $exe) { return $exe }
  return $null
}

function Get-GameProcess {
  $processName = [IO.Path]::GetFileNameWithoutExtension($ExeName)
  return @(Get-Process -Name $processName -ErrorAction SilentlyContinue)
}

function Stop-Game([string] $Why) {
  foreach ($p in Get-GameProcess) {
    Write-Log "stopping $($p.ProcessName) ($($p.Id)): $Why"
    try { $p.Kill(); $p.WaitForExit(5000) | Out-Null } catch { Write-Log "could not stop: $_" }
  }
}

function Set-Build([string] $Name) {
  $old = Get-BuildName $CurrentFile
  if ($old -and $old -ne $Name) { Set-Content -Path $PreviousFile -Value $old -Encoding ASCII }
  Set-Content -Path $CurrentFile -Value $Name -Encoding ASCII
  Write-Log "current build: $Name (previous: $old)"
}

# ---------------------------------------------------------------------------------------------
# One-shot commands

if ($PSCmdlet.ParameterSetName -eq 'Deploy') {
  $source = (Resolve-Path $Deploy).Path
  if (-not (Test-Path (Join-Path $source $ExeName))) { throw "$source has no $ExeName" }
  $name = '{0}-{1}' -f (Get-Date -Format 'yyyyMMdd-HHmm'), (Split-Path $source -Leaf)
  $target = Join-Path $BuildsDir $name
  New-Item -ItemType Directory -Path $target -Force | Out-Null
  # robocopy exit codes below 8 are success.
  robocopy $source $target /E /NFL /NDL /NJH /NJS /NP | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "copy failed (robocopy $LASTEXITCODE)" }
  Set-Build $name
  Stop-Game 'deploying a new build'
  Write-Host "Deployed $name. The watchdog starts it within 2 s."
  exit 0
}

if ($PSCmdlet.ParameterSetName -eq 'Rollback') {
  $previous = Get-BuildName $PreviousFile
  if (-not $previous) { throw 'There is no previous build to roll back to.' }
  if (-not (Test-Path (Join-Path (Join-Path $BuildsDir $previous) $ExeName))) {
    throw "The previous build ($previous) is missing."
  }
  Set-Build $previous
  Stop-Game 'rolling back'
  Write-Host "Rolled back to $previous. The watchdog starts it within 2 s."
  exit 0
}

if ($PSCmdlet.ParameterSetName -eq 'Status') {
  Write-Host "Current:  $(Get-BuildName $CurrentFile)"
  Write-Host "Previous: $(Get-BuildName $PreviousFile)"
  Write-Host 'Builds:'
  if (Test-Path $BuildsDir) { Get-ChildItem $BuildsDir -Directory | ForEach-Object { Write-Host "  $($_.Name)" } }
  $running = Get-GameProcess
  if ($running.Count -gt 0) { Write-Host "Unity running: pid $($running[0].Id)" } else { Write-Host 'Unity is not running.' }
  try {
    $h = Invoke-RestMethod -Uri $HealthUrl -TimeoutSec 2
    Write-Host "Station: $($h.state), game connected: $($h.health.gameConnected)"
  } catch { Write-Host 'Station: not answering' }
  exit 0
}

# ---------------------------------------------------------------------------------------------
# The watchdog loop

# Only one watchdog per session.
$mutex = New-Object System.Threading.Mutex($false, 'Local\HaierRallyWatchdog')
if (-not $mutex.WaitOne(0)) { Write-Log 'another watchdog is running; exiting'; exit 0 }

Write-Log "watchdog started (root $Root)"
$restarts = New-Object System.Collections.Generic.List[datetime]
$startedAt = [datetime]::MinValue
$notRespondingSince = $null
$silentSince = $null
$fallbackOpen = $false

while ($true) {
  try {
    $procs = Get-GameProcess
    if ($procs.Count -eq 0) {
      $now = Get-Date
      $recent = @($restarts | Where-Object { $_ -gt $now.AddMinutes(-5) })
      $restarts = New-Object System.Collections.Generic.List[datetime]
      foreach ($r in $recent) { $restarts.Add($r) }
      if ($restarts.Count -ge 5 -and $now -lt $startedAt.AddSeconds(10)) {
        # Crash loop: slow down, and show something on TV 2 if we can.
        if ($FallbackUrl -and -not $fallbackOpen) {
          Write-Log "crash loop: opening $FallbackUrl in Edge"
          Start-Process 'msedge.exe' "--kiosk $FallbackUrl --edge-kiosk-type=fullscreen --no-first-run"
          $fallbackOpen = $true
        }
        Start-Sleep -Milliseconds 500
        continue
      }
      $exe = Get-GameExe
      if (-not $exe) {
        Write-Log "no game build to start: check $CurrentFile"
        Start-Sleep -Seconds 5
        continue
      }
      if ($fallbackOpen) {
        Get-Process -Name 'msedge' -ErrorAction SilentlyContinue | ForEach-Object { $_.Kill() }
        $fallbackOpen = $false
      }
      Write-Log "starting $exe"
      Start-Process -FilePath $exe -ArgumentList $GameArgs -WorkingDirectory (Split-Path $exe) | Out-Null
      $startedAt = Get-Date
      $restarts.Add($startedAt)
      $notRespondingSince = $null
      $silentSince = $null
    } else {
      $p = $procs[0]
      $p.Refresh()
      $now = Get-Date
      $inGrace = $now -lt $startedAt.AddSeconds($StartupGraceSeconds)

      # 1. The window has stopped responding (a frozen main thread).
      if (-not $p.Responding -and -not $inGrace) {
        if (-not $notRespondingSince) { $notRespondingSince = $now }
        elseif ($now -gt $notRespondingSince.AddSeconds($HangSeconds)) {
          Stop-Game "not responding for $HangSeconds s"
          $notRespondingSince = $null
          continue
        }
      } else { $notRespondingSince = $null }

      # 2. The station says the game has gone quiet while it should be polling.
      $health = $null
      try { $health = Invoke-RestMethod -Uri $HealthUrl -TimeoutSec 1 } catch { $health = $null }
      if ($health -and $health.state -eq 'idle' -and $health.health.gameConnected -eq $false -and -not $inGrace) {
        if (-not $silentSince) { $silentSince = $now }
        elseif ($now -gt $silentSince.AddSeconds($SilentSeconds)) {
          Stop-Game "no contact with the station for $SilentSeconds s while idle"
          $silentSince = $null
          continue
        }
      } else { $silentSince = $null }
    }
  } catch {
    Write-Log "watchdog error: $_"
  }
  Start-Sleep -Milliseconds 500
}

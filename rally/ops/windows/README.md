# Rally mini PC runbook (Windows 11 Pro)

The Rally mini PC runs two things:

- **The station server**, a Windows service (WinSW), always on, port 8080. It owns the players,
  sessions, leaderboard and settings, and serves the ambassador iPad page.
- **Unity** (the game on TV 2), started and watched by `watchdog.ps1`, a logon task of the
  kiosk user. Unity polls the station on `http://127.0.0.1:8080/game/session`.

If Unity crashes, the iPad and the leaderboard carry on. If the server restarts, Unity carries
on and resends its result.

## Folders

| Path | What |
|---|---|
| `C:\HaierStation\rally\current\` | the station server package: `rally-station.exe` (WinSW), `rally-station.xml`, `node.exe`, `server.mjs`, `ui\` |
| `C:\HaierStation\rally\previous\` | the server package before the last deploy |
| `C:\HaierStation\rally\unity\builds\<name>\Rally.exe` | Unity builds; `current.txt` and `previous.txt` name the live and the last one |
| `C:\HaierStation\rally\ops\watchdog.ps1` | the watchdog |
| `C:\ProgramData\HaierStation\rally\` | the database (`station.db`), `backups\` and `logs\` (service and watchdog) |

## First setup (bench week, about 1 hour)

All in an elevated PowerShell unless it says otherwise.

1. **Windows.** Windows 11 **Pro** (Home has no Group Policy). Fully update it first: the scripts
   pause updates afterwards. Set the BIOS to *Restore on AC power loss = Power On* and turn off
   boot-time prompts.
2. **Users.** One admin account for Rootech, and a local standard user `kiosk`:
   `net user kiosk <password> /add`. Log in as `kiosk` once, then log out (this creates its
   profile), and log back in as the admin.
3. **Display.** Settings > System > Display: TV 2 at 1080 x 1920, **Orientation: Portrait**.
   Fit the HDMI EDID emulator between the PC and TV 2. On TV 2: Game Mode on; auto-off, eco and
   HDMI-CEC off.
4. **Network.** Ethernet to the RUTX50, a DHCP reservation on the router (for example
   192.168.10.20), and Tailscale for remote access. Optional: OpenSSH Server
   (`Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0`).
5. **Hardening.** Download [Sysinternals Autologon](https://learn.microsoft.com/sysinternals/downloads/autologon),
   then from this folder:

   ```powershell
   Set-ExecutionPolicy -Scope Process Bypass
   .\harden-kiosk.ps1 -KioskUser kiosk -AutologonExe C:\Tools\Autologon64.exe
   ```

   It sets power (no sleep, USB selective suspend off), Windows Update (notify only, paused 35
   days, metered Ethernet), notifications off, `DontShowUI`, the firewall rule for TCP 8080 on
   the **Private** profile, Defender exclusions and auto-login. Do any "BY HAND" lines it prints.
6. **Station server.** On a dev machine: `pnpm --filter @haier/rally package` (see
   `rally/README.md`). Copy `rally/dist/rally-station` to `C:\HaierStation\rally\current\`, and
   add:
   - `node.exe` from the Node.js 22 (or later LTS) **Windows x64 zip** at
     <https://nodejs.org/en/download> (just `node.exe`, no installer);
   - `rally-station.exe`: **WinSW-x64.exe v2.12.0** from
     <https://github.com/winsw/winsw/releases/tag/v2.12.0>, renamed. Check its SHA-256 against
     the release page. Never commit either exe.

   ```powershell
   cd C:\HaierStation\rally\current
   .\rally-station.exe install
   .\rally-station.exe start
   Invoke-RestMethod http://127.0.0.1:8080/health
   ```

   For the cloud heartbeat, set `CLOUD_URL` and `DEVICE_TOKEN` as machine environment variables
   (never in the XML), then **reboot**: a service only sees machine variables set before boot.
7. **Watchdog and first Unity build.**

   ```powershell
   .\install-watchdog.ps1 -KioskUser kiosk
   C:\HaierStation\rally\ops\watchdog.ps1 -Deploy D:\Rally-0.3.1   # a folder with Rally.exe
   ```

8. **Reboot.** It should land in the game with no clicks. Then pull the plug and check it again.

## Everyday commands

```powershell
# Is everything up?
C:\HaierStation\rally\ops\watchdog.ps1 -Status
Invoke-RestMethod http://127.0.0.1:8080/health

# Restart the station server (the iPads reconnect by themselves).
C:\HaierStation\rally\current\rally-station.exe restart

# Restart Unity: kill it, the watchdog starts it again within 2 s.
Stop-Process -Name Rally
```

Logs: `C:\ProgramData\HaierStation\rally\logs\` (`rally-station.out.log`, `.err.log`,
`watchdog.log`). Unity's own log: `%USERPROFILE%\AppData\LocalLow\<company>\<product>\Player.log`
for the kiosk user (overwritten on every start).

## Deploying and rolling back

Never during session hours.

**A new Unity build.** Copy the build folder over (Tailscale), then:

```powershell
C:\HaierStation\rally\ops\watchdog.ps1 -Deploy D:\Rally-0.4.0
```

**Roll Unity back** in one command:

```powershell
C:\HaierStation\rally\ops\watchdog.ps1 -Rollback
```

It goes to the **last good** build (the last one that ran for 10 minutes with the game in touch
with the station), or, if that is the one running, to the previous build. It refuses if there is
nothing different to go back to. `-Status` shows all three.

Old builds stay in `unity\builds\`; delete the oldest by hand when the disk needs it.

**A new station server.** Keep the old package as `previous`:

```powershell
cd C:\HaierStation\rally
.\current\rally-station.exe stop
Remove-Item .\previous -Recurse -Force -ErrorAction SilentlyContinue
Rename-Item .\current previous
# copy the new package to .\current, with node.exe and rally-station.exe
.\current\rally-station.exe start
```

Roll back: stop, swap the folders back, start. The database is in `ProgramData`, so it is never
part of a deploy.

## What the watchdog does

Every 500 ms:

- Unity not running: start it (`Rally.exe -screen-fullscreen 1 -window-mode borderless`).
- Unity's window not responding for 10 s: kill it, start again.
- `/health` has said `gameConnected: false` for 30 s in a row: kill it, start again. The game
  polls the station every 500 ms in every state, rally included, so 30 s of silence means it is
  stuck. If the station itself is down, Unity is left alone.
- More than 5 starts in 5 minutes: one start every 10 s. Roll back with `-Rollback`.
- After 10 minutes of a build running well, it becomes the last good build.

**If Unity restarts mid-rally** (a crash, or the watchdog), the station is still playing that
session, so the restarted game picks it up again and the same player plays again from the
countdown. The iPad shows the session as playing throughout. If the player has walked off, the
docent presses Abort.

## Problems

| Symptom | Do |
|---|---|
| TV 2 shows the desktop | `watchdog.ps1 -Status`. If the task is not running: `Start-ScheduledTask 'Haier Rally watchdog'` (as kiosk), or reboot |
| Unity crash-loops after a deploy | `watchdog.ps1 -Rollback` |
| iPad says "Game not connected" | Unity is down or restarting; the watchdog log says why |
| iPad cannot reach the station | `rally-station.exe status`; the network profile is Private (`Get-NetConnectionProfile`); the firewall rule exists |
| Pad does nothing | USB cable and extension; `joy.cpl` shows the presses; replug and wait 5 s |
| Windows wants to restart for an update | Pause again: Settings > Windows Update, or re-run `harden-kiosk.ps1` |
| Wrong rotation after the TV was off | Check the EDID emulator; Settings > Display > Orientation |

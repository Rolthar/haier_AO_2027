# Rally: Rootech code for the Unity project

For Neon Badger. This folder holds Rootech's C# for the Rally game: the link to the station
server, saving results, reading the dance pad, and the step-counting and difficulty rules.
Neon Badger owns the scenes, art, animation and screens, and wires them to the events below.

## What to copy

Copy `Rootech/` from this folder into the Unity 6 project as `Assets/Rootech/`:

```
Assets/Rootech/Rally/
  link.xml                          keeps the message types in IL2CPP builds
  Core/                             plain .NET, no UnityEngine (assembly Rootech.Rally.Core)
    GameApi.cs                      the station's JSON messages
    StationPoller.cs                the HTTP poller (background task + queue)
    PendingResultStore.cs           results saved to disk until the station answers
    StepCounter.cs                  what counts as a step
    RallyDifficulty.cs              required rate, stamina meter, hard cap
    RallyRun.cs                     one rally: StepCounter + RallyDifficulty on one clock
  Unity/                            thin MonoBehaviours (assembly Rootech.Rally.Unity)
    StationPollerBehaviour.cs
    DancePadInput.cs
```

Do not edit these files in the Unity repo. Send changes to Rootech, who test them here and send
a new copy. `Tests/` stays here: it builds `Core/` outside Unity and runs its tests.

## Packages

- **Newtonsoft JSON:** add `com.unity.nuget.newtonsoft-json` (3.2.1 or later) in the Package
  Manager (Add package by name). `Rootech.Rally.Core` references its `Newtonsoft.Json.dll`.
- **Input System:** `com.unity.inputsystem` (bundled with Unity 6). Set Project Settings >
  Player > Active Input Handling to "Input System Package (New)" or "Both".

API Compatibility Level: .NET Standard 2.1 (the Unity 6 default). The code is C# 9.

## How the game talks to the station

The station server runs on the same PC as a Windows service. It owns who plays and the
leaderboard; the game owns what happens in a rally. The game makes three local HTTP calls to
`http://127.0.0.1:8080` (always `127.0.0.1`, not `localhost`):

| Call | When | Answer |
|---|---|---|
| `GET /game/session` | every 500 ms in attract mode | `{session: null \| {id, player: {displayName}, settings}, leaderboard: [today's top 10]}` |
| `POST /game/session/{id}/start` | once, for a new session | 200, or 409 if the docent aborted it |
| `POST /game/session/{id}/result` with `{score, outcome}` | when the rally ends | `{rank, entryId, leaderboard}`, or 409 if the docent aborted it |

`score` is how long the player lasted, in ms. `outcome` is `"too_slow"` or `"cap"`; both carry a score.
`GET /game/session` returns a session only once the docent has pressed Play, and keeps returning
it while it is playing; the poller starts each session once and ignores the repeats. The shapes
are defined in `shared/src/game-api.ts`, with JSON Schema in `shared/json-schema/game-api/` and
sample messages in `shared/fixtures/game-api/` (the C# tests read every one).

`StationPoller` does all of this on a background task, so a slow or missing station never
blocks a frame. Requests time out after 2 s. When the station is down it retries after 0.5, 1, 2,
then every 5 s. The game keeps running either way: attract mode plays from boot with no station.

Results are never lost: `SubmitResult` writes the result to
`Application.persistentDataPath/pending.json` first, then sends it until the station answers
200 (saved) or 409 (the docent aborted that session; the result is dropped). If the game or the
station restarts, the saved result is sent as soon as the station answers, before anything
else.

## Scene flow (Neon Badger owns it)

```
Attract ──OnSessionStarted──▶ Next up "Sam" + Countdown (settings.CountdownMs)
   ▲                                   │
   │                                   ▼
Leaderboard (LeaderboardMs) ◀── Result (ResultMs) ◀── Rally (until RallyRun.Ended)
```

1. **Attract.** Set `station.Idle = true` on entering. Show `station.Leaderboard` (today's top
   10, refreshed by every poll). The game starts here at boot.
2. **Next up and countdown.** On `OnSessionStarted(GameSession session)`: show
   `session.Player.DisplayName` and count down `session.Settings.CountdownMs`. The poller has
   already cleared `Idle`, so no second session can start.
3. **Rally.** When the countdown ends, create `new RallyRun(session.Id, session.Settings)` and
   note the start time. Feed it every `DancePadInput.OnPanelPressed`, and call `Update` every
   frame. `RallyTick.Required`, `RallyTick.Stamina` (0 to 1) and `run.Rate` drive the visuals.
4. **Result.** When `run.Ended`: `station.SubmitResult(run.Result())` and show the duration.
   `OnResultSaved(result, response)` brings `response.Rank` and `response.Leaderboard`; it is
   usually there within a frame or two, but show the result screen without waiting for it (the
   station might be restarting).
5. **Leaderboard,** then back to **Attract** (`Idle = true` again).

`OnSessionRejected(sessionId)`: the docent aborted the session before the game started it. Stay
in attract mode; nothing to show.

There is no abort message during a rally. If the docent aborts mid-rally, the game plays on, and
the result is dropped (409) when it is sent. That is expected.

## Wiring example

```csharp
using Rootech.Rally;
using Rootech.Rally.Unity;
using UnityEngine;

public sealed class RallyFlow : MonoBehaviour
{
    [SerializeField] StationPollerBehaviour station;
    [SerializeField] DancePadInput pad;

    GameSession _session;
    RallyRun _run;
    double _startedAt;   // on the Time.realtimeSinceStartupAsDouble clock

    void OnEnable()
    {
        station.OnSessionStarted += s => { _session = s; ShowNextUp(s.Player.DisplayName, s.Settings.CountdownMs); };
        station.OnResultSaved += (result, response) => ShowRank(response.Rank, response.Leaderboard);
        pad.OnPanelPressed += (panel, time) => _run?.Press(panel, (time - _startedAt) * 1000.0);
        pad.OnPadConnectedChanged += connected => ShowPadWarning(!connected);
    }

    // Called by the countdown animation when it reaches "Go".
    public void BeginRally()
    {
        _startedAt = Time.realtimeSinceStartupAsDouble;
        _run = new RallyRun(_session.Id, _session.Settings);
    }

    void Update()
    {
        if (_run == null) return;
        var tick = _run.Update((Time.realtimeSinceStartupAsDouble - _startedAt) * 1000.0);
        ShowMeters(_run.Rate, tick.Required, tick.Stamina);
        if (_run.Ended)
        {
            station.SubmitResult(_run.Result());
            ShowResult(_run.Result().Score);
            _run = null;
        }
    }

    // Called when the leaderboard screen hands back to attract mode.
    public void EnterAttract() => station.Idle = true;

    // Neon Badger's screens:
    void ShowNextUp(string name, int countdownMs) { }
    void ShowMeters(double rate, double required, double stamina) { }
    void ShowResult(double durationMs) { }
    void ShowRank(int? rank, System.Collections.Generic.IReadOnlyList<LeaderboardEntry> board) { }
    void ShowPadWarning(bool show) { }
}
```

Put `StationPollerBehaviour` and `DancePadInput` on one object in the first scene (the poller
keeps itself across scene loads).

## The dance pad

The L-TEK pad is a generic USB HID joystick. `DancePadInput` reads it with Input System action
callbacks, which see every press with its own timestamp even when press and release happen in
one frame. It sets the Input System's background behaviour to **Ignore Focus** and
`Application.runInBackground`, so a Windows popup that steals focus cannot freeze the pad.

- **Check the button numbers on day one.** Open Window > Analysis > Input Debugger, step on each
  arrow and note the control names. The defaults are `<Joystick>/trigger` (left),
  `button2` (down), `button3` (up) and `button4` (right). Change them in the inspector
  (`Panel Bindings`).
- The arrow keys work as the four panels, for development without the pad.
- Panels are numbered 0 left, 1 down, 2 up, 3 right. The step rules only care that consecutive
  steps are on different panels, so running on left and right works.

Step rules (`StepCounter`, all from the settings page unless noted):

- A step counts only on a fresh press of a different panel from the last counted step.
  Holding a panel, or tapping one panel with one foot, counts nothing.
- A second press of the same panel within `panelLockoutMs` (60 ms) is ignored (bounce).
- Two panels pressed within 40 ms count as one step (a jump). Fixed in code.
- The rate is the steps in the last `rateWindowMs` (2 s), per second.

Difficulty (`RallyDifficulty`):

- Required rate = `startRequiredHz + rampHzPerS × seconds` (2.5 rising to 7.5 at 40 s by default).
- For the first `rateWindowMs` the meter does not drain (the rate window is still filling).
- Stamina drains in real time while the rate is below the required rate and refills at half
  speed above it. `staminaMs` (1.5 s) of being under ends the rally (`too_slow`).
- The rally always ends at `maxDurationMs` (90 s, `cap`).

## Settings

The station sends the settings with each session (`session.Settings`), so the rally always uses
the numbers it started with. The docent tunes them on the iPad's settings page; the next session
picks them up.

## Testing outside Unity

`Tests/` builds `Core/` for .NET Standard 2.1 with C# 9 (as Unity does) and runs xunit tests:
the shared step and difficulty cases (`rally/test/vectors/rules.json`, also used by the
TypeScript copy of the rules), the shared JSON samples, the poller against a fake station and
the pending-result file.

```
cd rally/unity/Tests/Rootech.Rally.Tests
dotnet test
```

On a Linux or Mac machine with no Unity, `pnpm --filter @haier/rally demo` runs the station with
a mock game that uses the same three calls (see `rally/README.md`).

## What only Unity or the real PC can check

- That the two assemblies compile in the Unity project, with Newtonsoft and the Input System.
- The pad's button names, and that presses arrive while another window has focus.
- `HttpClient` to `127.0.0.1` in an IL2CPP build (it works in Mono and IL2CPP standalone builds;
  `link.xml` keeps the message types from being stripped).

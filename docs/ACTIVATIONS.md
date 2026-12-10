# Activations

How each experience in the Haier Performance Lab (Australian Open 2027) works, for the guest, for the brand ambassador, and behind the scenes.

- The parts and wiring behind each one: see [HARDWARE.md](HARDWARE.md)
- Creative source: Taboo's Creative Development deck, R4.1

## Contents

- [Overview](#overview)
- [Architecture](#architecture)
- [1. Precision Game](#1-precision-game)
- [2. Rally](#2-rally)
- [3. Photo moment](#3-photo-moment)
- [4. iPad tennis game](#4-ipad-tennis-game)
- [Leaderboards](#leaderboards)
- [What runs where](#what-runs-where)
- [When things go wrong](#when-things-go-wrong)
- [Not part of this build](#not-part-of-this-build)
- [Open decisions](#open-decisions)

## Overview

| Activation | Guest does | Runs on | Started by | Needs the internet |
|---|---|---|---|---|
| Precision Game | Hits a big button the moment a racing light reaches the target | Its own Raspberry Pi 5 | Ambassador iPad | No |
| Rally | Runs on the spot on a sensor pad to keep a tennis rally going | Its own mini PC (Unity) | Ambassador iPad | No |
| Photo moment | Sits on a replica umpire's chair and gets a photo by email | Its own Raspberry Pi 5 with camera | Photo iPad | Yes, to email photos |
| iPad tennis game | Taps the screen and plays a tennis game. Nothing is asked and nothing is saved | Hosted online, played on three bench iPads | The guest taps to play, with an ambassador at the bench | Yes, to load the game |

The activations are independent. Each has its own computer or hosting, there is no shared server, and there is no guest account or profile across stations. If one stops, the others carry on.

The photo moment is the only activation that sends or stores guest information in the cloud: the email address, the photo (which may show children), the answers to "Are you 18 or over?" and "Is anyone in the photo under 18?", and a record of the consent. The games keep a display name on their own machine and nowhere else. The tennis game collects nothing.

## Architecture

The build splits into two groups.

- **Local:** the two games. Each runs its own game and leaderboard server on its own machine at the booth. They need the booth Wi-Fi, but never the internet.
- **Online:** the photo moment and the iPad tennis game. The photo Pi sends photos, email addresses and consent records to the cloud. The bench iPads only load the game and save nothing. Both need the 5G link.

```mermaid
flowchart TB
    subgraph Booth["At the booth: 5G router's Wi-Fi"]
        direction TB
        subgraph Local["Local: no internet needed"]
            direction LR
            AmbA["Ambassador iPad"] -.-> PrecPi["Precision Pi<br/>game + leaderboard"]
            AmbB["Ambassador iPad"] -.-> RallyPC["Rally mini PC<br/>game + leaderboard"]
        end
        subgraph Online["Online: needs the 5G link"]
            direction LR
            PhotoiPad["Photo iPad"] -.-> PhotoPi["Photo Pi + camera"]
            Bench["3 bench iPads"]
        end
    end

    Router(["5G router"])
    subgraph Cloud["Cloud"]
        Email["Photo storage + email"]
        Wrapper["Tennis wrapper"]
        Game["Neon Badger tennis game<br/>(PlayCanvas)"]
    end

    PhotoPi -- "photos" --> Router
    Bench -- "load the game" --> Router
    Router --> Email
    Router --> Wrapper
    Router --> Game
```

Dotted lines are local Wi-Fi traffic. Solid lines leave the booth over 5G.

How the pieces talk:

- **Ambassador iPads** open a web page served by their station's own computer. Each station computer has a fixed address on the router, so the iPad always finds it.
- **The photo iPad** opens a web page served by the photo Pi. It only sends the trigger; the Pi does the upload.
- **The bench iPads** open the hosted tennis wrapper over the internet, like any website. They send nothing back.
- **The game stations** never talk to the cloud and send it nothing, not even a health check. The ambassador at each station watches it on the ambassador iPad, which shows whether the game is connected.
- **Cloud stack:** Vercel hosts the tennis wrapper and the photo service, Neon Postgres (Sydney) stores the photo records and email addresses, a private Vercel Blob store (Sydney) holds photos, and Resend sends the photo emails. The tennis game is Neon Badger's PlayCanvas build. Where it is hosted is still open (see [Open decisions](#open-decisions)). See [PLAN.md](PLAN.md).

## 1. Precision Game

> **Name:** the guest-facing name of this game is **"Heat Zone"**. "Precision" is the internal name used in code, folders, hostnames and these docs.

Taboo's brief: "A light races down a floor-to-ceiling LED strip at the speed of a professional tennis serve. Players must slam the big button at exactly the moment it reaches the target zone. A leaderboard screen displays the best times from recent players."

### What the guest sees

- A 2 m vertical LED strip on the wall, a large red button on a plinth, and an 85 inch portrait TV.
- When nobody is playing, the TV and strip run an attract mode.
- On start, a light races down the strip. The bottom section of the strip is the target zone.
- The guest hits the button as the light reaches the target.
- The TV shows how close they were, then the leaderboard.

### Flow

```mermaid
sequenceDiagram
    participant A as Ambassador iPad
    participant Pi as Raspberry Pi
    participant L as LED controller + strip
    participant B as Button
    participant TV as TV 1
    A->>Pi: Player details + start (Wi-Fi)
    Pi->>TV: Countdown
    Pi->>L: LAUNCH (speed, zone size), once
    L->>L: Moves the light down the strip on its own clock
    B->>Pi: Button pressed
    Pi->>Pi: Compare press time with the target time
    Pi->>TV: Result, then leaderboard
    Pi->>L: Back to attract mode
```

### How it works

- **Everything runs on the Pi.** The game screen, the leaderboard, the ambassador's start page, the button and the LED control all live on one Raspberry Pi.
- **The Pi keeps the game clock.** It picks the launch moment and sends one `LAUNCH` command (speed and zone size) to the LED controller over USB. It records the launch time and works out when the light reaches the target: launch time, plus a small calibration offset measured on the bench, plus distance divided by speed. When the button is pressed, the Pi compares the press time with that target time.
- **The LED controller animates the run.** The Plasma 2350 moves the light down the strip on its own clock, using the same geometry as the Pi, and enforces the current cap and a maximum brightness whatever the Pi sends. It blanks the strip if the Pi's heartbeat stops for 2 s.
- **The target zone is software.** It is the bottom section of the strip, lit in a different colour. Its size is a setting, so difficulty can be tuned.
- **The game screen is a web page** shown full screen on the Pi, with the leaderboard on the same screen.
- **The button light is always on.** It runs from its own 12V plug pack and is not controlled by the game.

### Things to know

- A real serve would cross 2 m in a few hundredths of a second, which is faster than anyone can react to. The light's speed is a tuning setting chosen for a fair game, themed on a serve.
- The strip's brightness is capped in firmware at about 2.5 A. Attract animations must stay inside that, so no full-strip white.

## 2. Rally

Taboo's brief (titled "Endurance Game"): "A visitor stands on a sensor pad in front of a screen. An animation shows a tennis opponent hitting a ball back towards the visitor as if in a rally. The visitor must keep moving their feet quickly up and down to keep the rally going as long as possible. If they slow down too much or stop the rally is over. The challenge is to see how long you can go. But we'll make it harder to go beyond 40 seconds at the most."

### What the guest sees

- A dance pad set into a half-court floor graphic, in front of an 85 inch portrait TV.
- When nobody is playing, the TV runs an attract mode.
- On start, an opponent on screen rallies with them. The guest runs on the spot to keep it going.
- If their feet slow down too much, the rally ends. The TV shows how long they lasted, then the leaderboard.

### Flow

```mermaid
sequenceDiagram
    participant A as Ambassador iPad
    participant PC as Mini PC (Unity)
    participant P as Dance pad
    participant TV as TV 2
    A->>PC: Player details + start (Wi-Fi)
    PC->>TV: Countdown, rally begins
    loop While the rally is alive
        P->>PC: Foot steps (USB)
        PC->>PC: Measure step rate against the required rate
        PC->>TV: Rally animation
    end
    PC->>TV: Rally over, time survived, leaderboard
```

### How it works

- **Everything runs on the mini PC.** The Unity game, the leaderboard and the ambassador's start page all live on Neon Badger's mini PC.
- **The pad is a game controller.** The L-TEK pad has its own USB controller, so the mini PC sees each panel as a button press. No extra electronics sit between them.
- **The game measures step rate.** Unity counts steps over a short window and compares the rate with what the rally currently demands.
- **Difficulty ramps up.** The required step rate rises over time, so that going past about 40 seconds is hard.
- **Build split:** Rootech builds the game mechanic and the hardware integration. Neon Badger's artists supply and implement the art.
- **The game runs in Unity,** including the attract mode.

### Things to know

- Foot tracking by camera was considered and rejected in favour of a pad, because fast feet blur on camera and a pad has no such lag.
- There is one pad and no spare. A replacement takes 8 to 12 working days to make, plus shipping from Europe.

## 3. Photo moment

Taboo's brief: "A replica Haier umpires chair sits at one end of the container structure. At the other end of the container is a fixed camera where a brand ambassador takes the guests photo. The photo is then emailed to the guests for sharing on socials."

The chair is about 2.6 m tall, in a space 2.89 m high.

### What the guest sees

- The ambassador asks "Are you 18 or over?" and whether anyone in the photo is under 18. A child can be in the photo, but the adult responsible for them must be there, and the photo goes to that adult.
- They climb onto the umpire's chair in front of a stadium crowd mural.
- An ambassador triggers the photo from an iPad, and the guest picks the shot or retakes it.
- The guest (or the adult responsible for a child in the photo) types their email address on the iPad. If the domain looks like a typo, the iPad asks "Did you mean gmail.com?", then reads the address back in large type to confirm. They tick one box to agree to the photo being emailed. There is no marketing opt-in.
- The photo arrives by email as a link to a Haier download page (Download, Share, Delete my photo, Not your photo?).

### Flow

```mermaid
sequenceDiagram
    participant A as Photo iPad
    participant Pi as Raspberry Pi + camera
    participant C as Cloud (storage + email)
    participant G as Guest's inbox
    A->>Pi: Take photo (Wi-Fi)
    Pi->>Pi: Take the picture and save it
    Pi-->>A: Preview
    A->>Pi: Guest's email, checked and confirmed
    Pi->>C: Upload framed photo (5G)
    C->>G: Email with the download link (no attachment)
```

### How it works

- **A Raspberry Pi with a Pi camera** sits on a fixed, covered bracket aimed at the chair.
- **The camera just takes the picture.** There is no extra processing.
- **The iPad is only the remote control.** It sends the trigger, the two age answers, the email address and the consent tick to the Pi over the booth Wi-Fi, and keeps nothing itself. The Pi checks the address and suggests a fix for a likely typo.
- **Focus and exposure are locked in software,** so every guest's photo looks the same.
- **Photos are saved on the Pi first, then sent.** If the 5G link drops, photos queue and go out when it returns. A dropout delays an email but does not lose a photo.
- **The cloud stores the photo and emails a link to it,** using a private Vercel Blob store and Resend. The photo is not attached to the email.
- **The iPad shows each photo's status,** including "Email bounced" with **Fix email** if the address was refused.

### Things to know

- **A link can be withdrawn; an attachment could not.** The email carries only the link, so Delete my photo and Not your photo? remove the only copy, and Fix email kills a link sent to a mistyped address. Until then that link works for whoever received it, which is why the address is read back before the photo is sent.
- Resend has no Australian region, so guest email addresses and photos pass through an overseas processor. Haier's privacy policy must say so.
- The Pi deletes the photo and the address 24 hours after the cloud confirms it has them. The cloud keeps the photo, the address and the download link until the proposed date of 28 February 2027 (see [PLAN.md](PLAN.md#age-consent-and-data-policy)).
- The Pi switches on its own photo light for about a second around each photo, and the ambassador can turn that off on the iPad. Photo quality still depends on Taboo's lighting on the chair as well. A Pi camera does not do the automatic clean-up a phone does.
- The wide or standard camera lens is chosen on site, by the distance from the bracket to the chair.

## 4. iPad tennis game

Taboo's brief: "A long bench runs along the wall towards the end of the corridor. Sitting atop the bench are 3 ipads where guests can play our Haier Appliance Open game. They can choose which appliance they want to play with and play a fun tennis game where they unlock special moves related to the products."

### What the guest sees

- Three iPads fixed to a long bench, each showing a "Tap to play" screen.
- They tap, and the game opens straight away. There are no questions and no form.
- They play.
- When they finish, a thank-you screen shows, then the iPad resets for the next guest.

### Flow

```mermaid
sequenceDiagram
    participant G as Guest
    participant W as Web wrapper (hosted)
    participant T as Tennis game (PlayCanvas)
    G->>W: Taps "Tap to play"
    W->>T: Load the game (5G)
    G->>T: Plays
    T-->>W: Game over
    W->>G: Thank you
    W->>W: Check the internet, then reload for the next guest
```

### How it works

- **Neon Badger builds the game in PlayCanvas.** Rootech builds only a thin wrapper that hosts it on the web.
- **Both are online.** The bench iPads open the wrapper's web address like any website. Nothing for this activation is served from the booth.
- **The wrapper is a small kiosk page.** It shows the attract screen, loads the game inside the same page, then shows a thank-you.
- **It collects nothing.** There is no age question, form, email or consent. The wrapper stores nothing on the iPad and sends nothing to the cloud, and the game gets only an anonymous session number.
- **It resets itself** after each game with a full reload, so the next guest always starts fresh.
- **It keeps Safari's error page off the screen.** Before each reload it checks the internet. If the link is down, it shows "Game back in a moment" and reloads once the link returns.

### Things to know

- The game loads over the internet, so a 5G dropout stops new games on the bench until the link returns. There is no guest data to lose.
- The game can tell the wrapper when a game has finished, using a small agreed message. If Neon Badger's build does not send it, the wrapper still works: a time limit and the ambassador's staff reset end each game.
- Where the game is hosted is not decided yet (see [Open decisions](#open-decisions)). The wrapper is built to work with the game on another website or served from our own cloud app. Neither has been tried with a real PlayCanvas build yet.

## Leaderboards

- Each game has its own leaderboard, shown on that game's TV.
- Each leaderboard is stored on that game's own computer, so it works without the internet. The two are not linked.
- The ambassador types the player's display name on the iPad before starting the game, and that name is what appears on the leaderboard. It stays on that game's computer and nowhere else.
- Play counts stay on each game's computer too. Nothing about the games is sent to the cloud, and the admin shows no game play counts.
- Names appear on a public screen with a brand's logo on it, so they need a profanity filter or ambassador approval.
- The iPad tennis game has no leaderboard in this build.

## What runs where

| Device | Runs | Needs internet |
|---|---|---|
| Precision Pi | Game web page, leaderboard, ambassador start page, LED and button handling | No |
| Plasma 2350 | LED firmware: runs the light, current cap, watchdog | No |
| Rally mini PC | Unity game, leaderboard, ambassador start page | No |
| Photo Pi | Camera capture, photo queue, photo iPad page | Yes, to upload photos |
| Ambassador iPads (2) | Their station's start page | No |
| Photo iPad | The photo Pi's page | No |
| Bench iPads (3) | The hosted wrapper and tennis game. Nothing is saved | Yes |
| Cloud | Tennis wrapper, photo storage, photo email addresses and email sending | n/a |
| 5G router | Booth Wi-Fi and the internet link | n/a |

Start-up behaviour: both Pis and the mini PC should boot straight into their app with no keyboard, so a power cut or a morning switch-on needs no technical help. Every iPad should be locked to its one page.

## When things go wrong

| Problem | What still works | What to do |
|---|---|---|
| 5G drops | Both games, and photos are still taken | Photos queue on the Pi and send later. New tennis games will not load: the bench iPads show "Game back in a moment" and reload when the link returns |
| A bench iPad is frozen or blank | Everything else | Use the staff reset (five quick taps in the top-right corner). If that fails, restart that iPad |
| Booth Wi-Fi drops | Nothing can be started from the iPads | Restart the router. Check it is not blocked inside the enclosure |
| Precision Pi fails | Rally, photos, tennis game | Swap in the spare Pi with the spare SD card |
| LED strip section dead | Rally, photos, tennis game | Swap the roll for the spare |
| LED controller fails | Rally, photos, tennis game | Swap in the spare Plasma 2350 |
| Button stops registering | Rally, photos, tennis game | Check the two wires in the Pi's screw terminals. Swap in the spare button |
| Rally mini PC fails | Precision, photos, tennis game | No spare on hand |
| Dance pad fails | Precision, photos, tennis game | No spare on hand |
| Photo Pi fails | Both games, tennis game | Swap in the spare Pi |

## Not part of this build

- **The tennis game itself.** Neon Badger builds it in PlayCanvas. Only the wrapper that hosts it on the web is part of this build.
- **The Connected Living wall** TV and its media player.
- **The exit wall competition** (QR code, microsite and quiz).
- **Display machines,** appliances, wall LED strips, lighting and audio.

## Open decisions

- **5G signal in the container.** Two activations now depend on it. Test early at bump-in, and ask Taboo whether a venue network line is available as a fallback.
- **Tennis game hosting.** Confirm how Neon Badger publishes the PlayCanvas build: on another website (which must let our wrapper show it in a frame), or as an exported zip that our cloud app serves. Nobody has checked yet whether PlayCanvas's own hosting allows that. Also confirm whether the game tells the wrapper when a game has finished, and how big the build is, which sets how much 5G data the bench uses.
- **Consent and privacy.** Only the photo moment collects guest information: email addresses and photos, some of children, and no phone numbers. Photos are emailed as a link only, with nothing attached, so a link can be cancelled. The games keep a display name on their own machine only, and the tennis game collects nothing. Haier's privacy and legal contact to sign off the photo moment, supply its consent wording and decide how long photos and email addresses are kept. See [PLAN.md](PLAN.md#age-consent-and-data-policy).
- **Email sending domain** and whether replies go to a monitored inbox or no-reply. Haier and Taboo to choose.
- **Leaderboard names.** Decide between a profanity filter and ambassador approval.
- **Light speed and target size** for the Precision Game, and the **difficulty curve** for Rally. Both are tuned on the bench.

# Hardware

Everything physical in the Haier Performance Lab activation (Australian Open 2027), what each part is for, and how it all connects.

The build is plug and play. Nothing is soldered. Every part plugs in or screws into a terminal with a small screwdriver.

- How each experience works for a guest: see [ACTIVATIONS.md](ACTIVATIONS.md)
- Status: design agreed 27 November 2026. The Photo Pi parts (Pi 5 8GB, Active Cooler, Camera Module 3) had arrived by 7 December 2026 and are set up on the bench: see [PHOTO_PI_SETUP.md](PHOTO_PI_SETUP.md). The rest is not confirmed as ordered. Items still to confirm are listed at the end. The software plan proposes a few cheap additions (spare router, EDID emulators, RTC batteries, high-endurance SD cards, external antennas) that are not in these lists yet: see [PLAN.md](PLAN.md#changes-to-the-agreed-design).

## Contents

- [System overview](#system-overview)
- [Who supplies what](#who-supplies-what)
- [Precision Game hardware](#precision-game-hardware)
- [Rally hardware](#rally-hardware)
- [Photo moment hardware](#photo-moment-hardware)
- [iPads](#ipads)
- [Network](#network)
- [Power](#power)
- [Spares](#spares)
- [Assembly order](#assembly-order)
- [Rules that keep it working](#rules-that-keep-it-working)
- [Tools](#tools)
- [Still to confirm](#still-to-confirm)

## System overview

There are three stations with their own computer, each controlled from a handheld iPad over the booth Wi-Fi, plus three bench iPads that play a hosted tennis game.

```mermaid
flowchart LR
    subgraph Precision["Precision Game"]
        iPadA["Ambassador iPad"] -. Wi-Fi .-> PiA["Raspberry Pi 5"]
        PiA -- HDMI --> TV1["TV 1 (85 inch, portrait)"]
        Button["100 mm arcade button"] -- 2 wires --> PiA
        PiA -- USB --> Plasma["Plasma 2350 LED controller"]
        Plasma -- "data, clock, ground" --> Strip["LED strip, 2 m"]
        PSU5["5V 6A supply"] -- 5V power --> Strip
        PSU12["12V plug pack"] -- 12V --> ButtonLight["Button light"]
    end

    subgraph Rally["Rally"]
        iPadB["Ambassador iPad"] -. Wi-Fi .-> PC["Mini PC"]
        Pad["Dance pad"] -- USB --> PC
        PC -- HDMI --> TV2["TV 2 (85 inch, portrait)"]
    end

    subgraph Photo["Photo moment"]
        iPadC["Photo iPad"] -. Wi-Fi .-> PiB["Raspberry Pi 5 + camera"]
    end

    subgraph Tennis["iPad tennis game"]
        BenchiPads["3 bench iPads (Haier)"]
    end

    Router["5G router (booth Wi-Fi)"]
    Cloud["Cloud: photo storage and email, tennis wrapper and game"]
    PC -- Ethernet --- Router
    Router -.- Precision
    Router -.- Rally
    Router -.- Photo
    Router -.- Tennis
    Router == 5G ==> Cloud
```

Solid lines are cables. Dotted lines are Wi-Fi. The double line is the 5G link to the internet.

Key points:

- **The two games run locally, each on its own machine.** The Precision Pi and the Rally mini PC each run their own game and leaderboard server, so both games work with no internet, and one failing does not stop the other. There is no shared server.
- **Two activations need the internet:** the photo moment, to upload photos for the cloud to email, and the iPad tennis game, which is hosted online. The tennis game loads over the internet but saves nothing.
- **Every device joins the 5G router's Wi-Fi, except the Rally mini PC.** It shares the enclosure with the router and connects by a short Ethernet lead, the only network cable.

## Who supplies what

| Supplier | Items |
|---|---|
| Haier | Two 85 inch TVs (hung in portrait), the three iPads on the tennis game bench |
| Neon Badger | Rally mini PC, dance pad, power boards |
| Taboo (builder) | Button plinth, LED wall face, Rally enclosure and pad platform, camera bracket, power outlets |
| This list | Everything else below |

## Precision Game hardware

A light races down a 2 m LED strip and the player hits a big button when it reaches the target zone. The target zone is the bottom section of the same strip, drawn in software. There is no separate target light.

| Qty | Part | What it does |
|---|---|---|
| 1 | [Raspberry Pi 5 8GB starter bundle](https://core-electronics.com.au/raspberry-pi-5-8gb-starter-bundle.html) | Runs the game screen and leaderboard, reads the button, tells the LED controller what to draw. Bundle includes power supply, case with fan, SD card and micro-HDMI cables |
| 2 | [Massive arcade button with LED, 100 mm, red](https://core-electronics.com.au/massive-arcade-button-with-led-100mm-red.html) | The button the player hits. One spare |
| 1 | [Quick-connect wires, 0.187 inch, 10-pack](https://core-electronics.com.au/arcade-button-and-switch-quick-connect-wires-0-187-10-pack.html) | Pre-made lead for the button's switch terminals |
| 1 | [Quick-connect wires, 0.25 inch, 10-pack](https://core-electronics.com.au/arcade-button-and-switch-quick-connect-wires-0-25-10-pack.html) | Pre-made lead for the button's light terminals |
| 1 | [52Pi mini screw terminal GPIO breakout](https://core-electronics.com.au/52pi-mini-screw-terminal-gpio-breakout-board-for-raspberry-pi.html) | Sits on the Pi's pin header so the button's switch wires screw down firmly. The Pi runs with its case lid off |
| 1 | [12V 1A plug pack, 2.1 mm, centre positive](https://core-electronics.com.au/12v-dc-1a-fixed-21mm-appliance-plugpack.html) | Powers the button light. The light is built for 12V and looks unlit at 5V |
| 2 | [Pimoroni Plasma 2350](https://core-electronics.com.au/plasma-2350-usbc-controller-ws2812-neopixel-apa102-dotstar-leds.html) | LED controller. Takes instructions from the Pi over USB and sends the fast 5V signal the strip needs. One spare |
| 3 | [APA102C LED strip, 144 per metre, 1 m roll](https://core-electronics.com.au/1m-rgb-led-strip-apa102c-60-per-meter-black-strip-weatherproof.html) | The light. Two rolls plug end to end for the 2 m run (288 LEDs). One spare. The link's address says "60-per-meter" but the product is 144 per metre |
| 2 | [4-pin JST SM lead set](https://core-electronics.com.au/4-pin-jst-sm-plug-receptacle-cable-set.html) | Plugs into the strip's input plug and gives bare wires for the controller's screw terminals. One spare |
| 1 | [Mean Well GST60A05-P1J, 5V 6A](https://www.power-supplies-australia.com.au/mean-well-gst60a05-p1j-desktop-adapter) | Powers the LED strip. Desktop brick, about 125 x 50 x 32 mm |
| 2 | [Mains lead, Australian plug to IEC C13, 1.8 m](https://www.power-supplies-australia.com.au/power-source-3-pin-ac-plug-to-iec-c13-power-cable-18m) | For the 5V supply and its spare. Not included with the supply |
| 3 | [2.1 mm barrel jack to screw terminal adapter](https://core-electronics.com.au/catalog/product/view/sku/CE08698) | Turns a plug pack's barrel plug into two screw terminals. One for the LED supply, one for the 12V button light, one spare |
| 10 | [Wago 221-413 lever connectors](https://core-electronics.com.au/catalog/product/view/sku/WG-221-413) | Caps for the strip's unused live wire ends, plus spares |
| 1 | [USB-A to USB-C cable, 2 m](https://core-electronics.com.au/usb-a-to-c-cable-2m-2a.html) | Pi to the LED controller. Also powers the controller |
| 1 | [Micro-HDMI to HDMI cable, 5 m](https://au.rs-online.com/web/p/hdmi-cables/2369117) | Pi to TV 1 |
| 1 | 4-outlet surge-protected power board | Pi, 12V plug pack and an iPad charger, inside the plinth |

### How the Precision Game is wired

```mermaid
flowchart TB
    subgraph Plinth["Button plinth"]
        Pi["Raspberry Pi 5<br/>+ screw terminal breakout"]
        Btn["Arcade button"]
        P12["12V plug pack<br/>+ barrel adapter"]
        Btn -- "switch: GPIO 21 + ground" --> Pi
        P12 -- "12V to the light terminals" --> Btn
    end

    subgraph Wall["Back wall, base of the LED run"]
        Plasma["Plasma 2350<br/>(in a small box)"]
        P5["5V 6A supply<br/>+ barrel adapter"]
        Strip["LED strip: roll 1 + roll 2<br/>input plug at the bottom"]
        Plasma -- "JST lead: ground, data, clock" --> Strip
        P5 -- "strip's red and black power wires" --> Strip
    end

    Pi -- "USB, 2 m max" --> Plasma
    Pi -- "micro-HDMI, 5 m" --> TV["TV 1"]
```

Connection details:

| From | To | How |
|---|---|---|
| Button switch terminals | Pi | 0.187 inch lead pushed onto the terminals. Plug cut off the other end, two wires screwed into the breakout's **GPIO 21** and **ground** terminals. The Pi's internal pull-up is turned on in software |
| Button light terminals | 12V plug pack | 0.25 inch lead pushed onto the terminals. Plug cut off, two wires screwed into a barrel adapter. The light never connects to the Pi. If it does not light, swap the two wires |
| Pi | Plasma 2350 | USB-A to USB-C cable |
| Plasma 2350 | Strip input plug | JST lead set. Ground, data and clock wires go into the Plasma's screw terminals. The lead's red wire is capped and left unconnected |
| 5V supply | Strip | The strip's own red and black power wires screw straight into a barrel adapter (red to plus, black to minus) |
| Roll 1 | Roll 2 | The rolls' own 4-pin plugs |

Notes on the strip:

- The strip's wire colours are red (5V), green (data), yellow (clock) and black (ground).
- Each roll has a 4-pin plug at each end plus separate red and black power wires. The power wires that are not used are live and must each be capped.
- The strip is about 14 mm wide in its silicone sleeve. Fixing it to the wall is not on this list (see [Still to confirm](#still-to-confirm)).

## Rally hardware

The player runs on the spot on a dance pad to keep a rally going on screen.

| Qty | Part | What it does |
|---|---|---|
| 1 | Mini PC (Neon Badger's) | Runs the Unity game and the local leaderboard |
| 1 | L-TEK EX Pro dance pad (already ordered) | The sensor pad. It has its own USB controller, so it shows up on the PC as a game controller with no extra electronics |
| 1 | [USB 3.0 active extension cable, 5 m](https://www.altronics.com.au/product/d2336a-usb-30-active-extension-cable-5m) | Pad to the mini PC, run under the platform |
| 1 | HDMI cable, 3 m | Mini PC to TV 2 |
| 1 | Short Ethernet lead | Mini PC to the router, which shares the enclosure |
| 1 | 4-outlet surge-protected power board | Mini PC, router and an iPad charger, inside the enclosure |

The mini PC and the 5G router both live in the enclosure behind the perforated grille next to TV 2.

## Photo moment hardware

A fixed camera takes a photo of the guest sitting on the replica umpire's chair. An ambassador triggers it from a handheld iPad.

| Qty | Part | What it does |
|---|---|---|
| 1 | [Raspberry Pi 5 8GB starter bundle](https://core-electronics.com.au/raspberry-pi-5-8gb-starter-bundle.html) | Runs the camera and sends the photos out |
| 1 | [Raspberry Pi Camera Module 3 Wide](https://core-electronics.com.au/raspberry-pi-camera-v3-wide-angle.html) | 12 megapixels, autofocus, 102 degree view. Likely the one used, because the camera sits close to a tall chair |
| 1 | [Raspberry Pi Camera Module 3, standard lens](https://core-electronics.com.au/raspberry-pi-camera-3.html) | Narrower view. Bought as well so the choice can be made on site. This is the one fitted on the bench on 7 December 2026: the Pi reports `imx708`, and the Wide reports `imx708_wide` |
| 2 | [Pi 5 camera cable, 500 mm](https://core-electronics.com.au/raspberry-pi-camera-fpc-adapter-cable-500mm.html) | The cameras ship with a cable that does not fit the Pi 5. One spare |
| 1 | [Tripod mount plate for Pi camera modules](https://core-electronics.com.au/tripod-mount-raspberry-pi-camera-modules.html) | Holds the camera board and screws to Taboo's bracket |

The camera needs a fixed, covered bracket built by Taboo, with a shelf for the Pi within 0.3 m (the ribbon cable is 500 mm).

## iPads

| Qty | Part | Use |
|---|---|---|
| 3 | iPad 11 inch (A16), Wi-Fi, 128GB | One per game to enter the player's display name and start the game. One to trigger the photo camera |
| 3 | Rugged case with strap | All three iPads are handheld |

These are separate from the three iPads on the tennis game bench, which Haier supplies. Those run Neon Badger's PlayCanvas tennis game inside a small kiosk web page that collects no data, and join the same booth Wi-Fi. See [ACTIVATIONS.md](ACTIVATIONS.md#4-ipad-tennis-game).

## Network

| Qty | Part | What it does |
|---|---|---|
| 1 | Teltonika RUTX50 dual-SIM 5G router | Provides the booth Wi-Fi and the internet link |
| 2 | Prepaid SIMs, one Telstra and one Optus | Two carriers, so one can cover for the other |

- Both Pis and the mini PC get a **fixed IP address** reserved on the router, so the iPads always find them.
- The Pi 5 has Wi-Fi built in. The mini PC uses the Ethernet lead, so it needs no Wi-Fi.
- The 5G link carries the photo uploads and the whole iPad tennis game, so it matters for two activations. The two SIMs are on different carriers so one can cover for the other.
- The SIM data plans are not sized yet. The bench iPads load the tennis game for every guest, so the size of Neon Badger's PlayCanvas build sets most of the data use. Size the plans once the build size is known, and prefer large or postpaid plans (see [PLAN.md](PLAN.md#actions-this-week)).
- The router sits inside a steel container. 5G signal needs checking on site early in bump-in.

## Power

Outlet IDs match the Neon Badger power and cabling markup, Rev D.

| Outlet | Where | What plugs in | Load |
|---|---|---|---|
| P1 | Inside the button plinth | 4-way board: Precision Pi, 12V button light plug pack, iPad charger | about 60 W |
| P2 | Behind TV 1 | TV | allow 400 W |
| P3 | Inside the Rally enclosure | 4-way board: mini PC, router, iPad charger | allow 185 W |
| P4 | Behind TV 2 | TV | allow 400 W |
| P5 | At the photo camera | Photo Pi, iPad charger | about 47 W |
| P10 | Back wall, base of the LED run | 5V 6A LED supply | allow 35 W |

- The total is about 1.2 kW, which fits one 10 A circuit. Two circuits are recommended so one game stays up if a breaker trips.
- P10 exists so the LED supply sits beside the strip. The supply's own lead is about 1 m long, so no extension cable is needed.
- LED current is capped in firmware at about 2.5 A. The game itself needs under 1.5 A.

## Spares

| Part | Why |
|---|---|
| Raspberry Pi 5 8GB, board only | Covers either Pi |
| 64GB microSD card | A ready-to-swap copy of the game |
| Raspberry Pi 27W power supply | Spare Pi power |
| Mean Well 5V 6A supply and mains lead | Spare LED power |
| USB-A to USB-C cable | Spare Pi to controller cable |
| Button, Plasma 2350, strip roll, JST lead, barrel adapter | Counted in the tables above |

The LED strip and the Plasma 2350 are online-only parts, so their spares matter most. There is no spare dance pad.

## Assembly order

1. **Strip:** plug the two 1 m rolls end to end. Fix them to the wall with the input plug at the bottom.
2. **Strip power:** screw the red and black power wires at the bottom of the strip into a barrel adapter (red to plus, black to minus). Plug the 5V supply into the adapter, and the supply into outlet P10.
3. **Cap unused wires:** put each unused red and black strip wire in its own lever connector so none can touch metal.
4. **Controller to strip:** plug a JST lead set into the strip's input plug. Screw its ground, data and clock wires into the Plasma's terminals. Cap its red wire. If the strip does not respond, swap data and clock.
5. **Controller to Pi:** USB cable from the Plasma to the Pi.
6. **Button switch:** 0.187 inch lead onto the switch terminals, wires into the breakout's ground and GPIO 21 terminals.
7. **Button light:** 0.25 inch lead onto the light terminals, wires into the second barrel adapter, then plug in the 12V plug pack.
8. **Screen:** micro-HDMI cable from the Pi to TV 1.
9. **Power:** Pi power supply and 12V plug pack into the plinth power board.
10. **Rally:** pad to mini PC through the USB extension, mini PC to TV 2 by HDMI.
11. **Photo:** camera onto the mount plate and bracket, ribbon cable to the Pi, Pi power supply into P5.
12. **Network:** SIMs into the router, Ethernet lead from the mini PC to the router, join every other device to its Wi-Fi, reserve the fixed addresses.

## Rules that keep it working

- **Only the two switch wires go to the Pi.** Never connect 5V or 12V to a GPIO terminal.
- **Label the two plug packs.** 12V into the LED strip destroys every LED.
- **Leave the Plasma's 5V terminal empty.** Only ground, data and clock go from the controller to the strip.
- **Keep the brightness cap.** Full-strip white would dim and discolour the far end and overheat the small barrel plug.
- **The Pi keeps the game clock.** It sends the controller one `LAUNCH` command per run, the controller moves the light on its own clock, and the Pi judges the hit against its own copy of the motion.
- **Keep the Pi within 20 cm of the button,** so the pre-made leads reach.
- **Keep the controller within 2 m of cable from the Pi,** in a small box so nothing touches the bare board.
- **Bench test** the full strip, the button and the camera before bump-in.
- **Test and tag** all mains-powered equipment before bump-in.

## Tools

- Small flat screwdriver, about 2 mm, for the screw terminals
- Wire cutters and strippers
- Phillips screwdriver or drill for wall fixings

No soldering iron is needed.

## Still to confirm

- **Strip plug type.** The JST SM lead sets assume the strip uses the common JST SM plug. The seller's page does not name it. Check when the strip arrives. If it differs, cut the plug off and join the wires with lever connectors.
- **Outlet P10.** Taboo to confirm an outlet within 0.5 m of the bottom of the strip.
- **Strip fixing.** Not yet chosen. Tape alone will not hold on the silicone sleeve in the heat. Options are screw-on strip clips, an aluminium channel with a diffuser, or a wall face built by Taboo.
- **Camera distance.** Measure from the bracket to the chair to choose between the wide and standard camera.
- **5G signal** inside the container. Two activations depend on it, so ask Taboo whether a venue network line is available as a fallback.
- **Handheld iPads.** Whether Haier or Taboo supplies any of the three handheld iPads on this list.
- **Bench iPad power.** The three bench iPads are not in the power table. They run a WebGL game all day, so Taboo to provide an outlet and chargers at the bench.

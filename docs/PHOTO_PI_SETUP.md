# Setting up a photo station Pi from a blank SD card

This takes a new Raspberry Pi 5 from a blank SD card to the point where a laptop can log in over SSH. The last section installs the photo station; its settings and calibration are in [photo/README.md](../photo/README.md) under "On the Pi".

## Where the Photo Pi stands (7 December 2026)

| | |
|---|---|
| Hardware | Raspberry Pi 5 8GB, Active Cooler, Camera Module 3 standard lens (`imx708`) |
| Operating system | Raspberry Pi OS Trixie, 32-bit desktop |
| Name and login | hostname `photo-pi`, user `pi1`, SSH by key only |
| Address | `192.168.1.216`, fixed, on the home test Wi-Fi. The booth will use `photo.lab` (section 9) |
| Pages | iPad page `http://<address>:8080/`, booth status `http://<address>:8080/status` |
| Done | Station installed, starts at power-on (reboot tested), real camera live, connected to the cloud with a device token (first photo uploaded) |
| Photo light | Software done and the pin tested (GPIO 20 goes high for a photo and a Lock). The light itself is not wired yet: see [HARDWARE.md](HARDWARE.md#the-photo-light-the-flash) |
| Not done | Wiring and bench-testing the photo light, locking the camera under the booth lights with the light on (Status tab > Focus and brightness > Lock, at bump-in), the Wide lens has not been tried |

You need, once: a monitor with a micro-HDMI cable, a USB keyboard and mouse, and an ethernet cable to a router with internet. No SD card reader is needed.

## 1. Install the operating system (network install)

1. Push the SD card into the slot under the Pi. Attach the camera ribbon, monitor, keyboard and ethernet while the Pi is unpowered.
2. Hold **Shift** while plugging in power, until the screen mentions network install. Press **Space** to confirm.
3. In the installer choose Raspberry Pi 5, then Raspberry Pi OS, then the SD card.
4. Write the card and let the Pi restart.

The Photo Pi runs the **32-bit** desktop version, which is what the installer gave us on 7 December 2026. The photo station works on 32-bit and 64-bit, desktop and Lite. The only difference is that 32-bit compiles one library during the install (section 7). To see which a Pi has, run `dpkg --print-architecture`: `armhf` is 32-bit, `arm64` is 64-bit.

The Precision Pi runs the 32-bit version too. What that changes for it is in [precision/ops/README.md](../precision/ops/README.md#32-bit-and-64-bit).

A blank card shows a pink and white screen with "Failed to open partition" and "Unable to read partition as FAT". That is the Pi saying there is no operating system, not a fault.

If you have an SD card reader, flash the card with Raspberry Pi Imager on a laptop instead, and set the hostname, user and SSH key in Imager's settings. Then skip to section 4.

## 2. First-run wizard (desktop version only)

1. Create the user. We use `pi1`.
2. Join Wi-Fi, or skip it if the ethernet cable stays in.
3. Let the software update run. It takes 10 to 20 minutes.

## 3. Turn on SSH and name the Pi

In a terminal on the Pi:

```
hostname -I
sudo raspi-config nonint do_ssh 0
sudo raspi-config nonint do_hostname photo-pi
sudo reboot
```

Note the address `hostname -I` prints.

## 4. Log in from the laptop

The laptop must be on the same network as the Pi. Compare the first three numbers of the Pi's address with the laptop's (`ipconfig`). A router's Wi-Fi and its wired ports can be different networks (for example `192.168.1.x` and `192.168.0.x`), and then the laptop cannot reach the Pi until it joins the same one.

Create a key if the laptop has none, then copy it to the Pi (PowerShell, type the Pi password when asked):

```
ssh-keygen -t ed25519
type $env:USERPROFILE\.ssh\id_ed25519.pub | ssh pi1@<pi address> "mkdir -p ~/.ssh && cat >> ~/.ssh/authorized_keys"
```

Check it works without a password:

```
ssh pi1@<pi address> hostname
```

`photo-pi.local` can be used in place of the address where the network resolves it.

## 5. Turn off password login over SSH

Once the key works, only keys should be able to log in remotely:

```
echo "PasswordAuthentication no" | sudo tee /etc/ssh/sshd_config.d/10-no-password.conf
sudo systemctl reload ssh
```

The password still works at the Pi's own keyboard.

## 6. Check the camera and fan

```
dpkg --print-architecture          # armhf (32-bit) or arm64
rpicam-hello --list-cameras        # lists imx708 (Camera Module 3)
rpicam-still -n -t 2000 -o /tmp/test.jpg
vcgencmd measure_temp
```

The Active Cooler needs no setup when it is plugged into the fan header. It stays off below 50°C, so a still fan on an idle Pi is normal.

## 7. Install the photo station

On the Pi, once:

```
sudo apt install -y python3-picamera2 --no-install-recommends
sudo apt install -y libjpeg-dev zlib1g-dev libfreetype-dev python3-dev
curl -LsSf https://astral.sh/uv/install.sh | sudo env UV_INSTALL_DIR=/usr/local/bin UV_NO_MODIFY_PATH=1 sh
sudo useradd --system -U --groups video --home /opt/haier photo
sudo mkdir -p /opt/haier /data/photo && sudo chown photo:photo /data/photo
```

The second line is for 32-bit: Pillow has no ready-made 32-bit build, so the install compiles it and needs those packages. Without them `uv sync` stops with "The headers or library files could not be found for jpeg".

On the laptop, from the repo root (Git Bash), build the iPad page and copy the code across. Repeat this for every code update:

```
pnpm --filter @haier/photo-web build
tar czf - --exclude=node_modules --exclude=.venv --exclude=__pycache__ --exclude=data --exclude=.env photo | ssh pi1@<pi address> 'sudo tar xzf - -C /opt/haier --no-same-owner && sudo chown -R photo:photo /opt/haier'
```

On the Pi, install the dependencies (about a minute on 32-bit), then restart the service after an update:

```
cd /opt/haier/photo
sudo -u photo -H uv venv --python /usr/bin/python3 --system-site-packages     # first time only
sudo -u photo -H uv sync --locked --no-dev
sudo systemctl restart photo-station                                          # after an update
```

First time only, write `/etc/photo-station.env` (the full list of settings, including the cloud address and device token, is in [photo/README.md](../photo/README.md)) and turn on the service that starts the station on boot:

```
printf "DATA_DIR=/data/photo
CALIBRATION_PATH=/data/photo/calibration.json
CAMERA=picamera2
" | sudo tee /etc/photo-station.env
sudo chmod 600 /etc/photo-station.env
sudo cp deploy/photo-station.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now photo-station
```

Check it:

```
systemctl is-active photo-station
curl -s http://127.0.0.1:8080/health
```

`"ok":true` with `"framesFlowing":true` means the camera is live. The iPad page is at `http://<pi address>:8080/` and the booth status at `/status`. Until the cloud address and token are set, photos queue on the Pi and do not upload.

## 8. Connect the Pi to the cloud

Without this, photos queue on the Pi and nothing is uploaded or emailed.

1. Sign in at https://haier-ao-2027.vercel.app/admin/login (the admin account is described in [cloud/README.md](../cloud/README.md) under "The live deployment").
2. Go to Devices > Add a device and name it for the Photo Pi. Copy the token; it is shown once.
3. On the Pi, add both lines to `/etc/photo-station.env` and restart. The token in use is recorded in `docs/CREDENTIALS.local.md`, which git ignores because this repo is public:

```
CLOUD_BASE_URL=https://haier-ao-2027.vercel.app
DEVICE_TOKEN=<the token>
```

```
sudo systemctl restart photo-station
curl -s http://127.0.0.1:8080/health
```

`"cloud":{"online":true` means the Pi is talking to the cloud. With no token set, the status tab shows "No device token set". A token the cloud does not know shows `401: Missing or invalid token`.

## 9. Give the Pi a fixed address

The iPad needs one address that never changes. The port is always `8080`.

**At the booth:** do it on the router, not on the Pi. Reserve the Pi's address in the booth router and give it the name `photo.lab` in the router's DNS, as [PLAN.md](PLAN.md) describes. The iPad then uses `http://photo.lab:8080/`. The Pi stays on automatic addressing for the booth Wi-Fi.

**On a test network** where you cannot or do not want to change the router, fix the address on the Pi for that one Wi-Fi network. Use the address, gateway and DNS the Pi already has (`nmcli -g IP4.ADDRESS,IP4.GATEWAY,IP4.DNS dev show wlan0`):

```
sudo nmcli con mod "<wifi name>" ipv4.method manual ipv4.addresses 192.168.1.216/24 ipv4.gateway 192.168.1.1 ipv4.dns 192.168.1.1
sudo reboot
```

This applies only to that Wi-Fi network. The router does not know about it, so it could give the same address to another device while the Pi is off; reserving the address in the router avoids that. To go back to automatic: `sudo nmcli con mod "<wifi name>" ipv4.method auto ipv4.addresses "" ipv4.gateway "" ipv4.dns ""`.

## 10. Check it survives a power cycle

```
sudo reboot
```

Wait a minute, then from the laptop:

```
ssh pi1@<pi address> 'systemctl is-active photo-station; hostname -I; curl -s http://127.0.0.1:8080/health'
```

It should print `active`, the same address as before, and `"ok":true` with `"framesFlowing":true`. Nobody needs to log in to the Pi for the station to start.

## Things that caught us out

- **The laptop and the Pi were on different networks.** The router's Wi-Fi gave `192.168.1.x` and its wired ports `192.168.0.x`, so a cabled laptop could not reach the Pi until its own Wi-Fi joined the same network.
- **`photo-pi.local` did not resolve from Windows.** Use the address.
- **The installer gave the 32-bit system.** It works, with the extra packages in section 7.
- **Pillow compiled without a library stays that way.** uv caches the compiled build, so after adding a `-dev` package run `uv cache clean pillow` before `uv sync --locked --reinstall-package pillow`.
- **The Python tests do not run on Windows.** Run them on the Pi: copy `photo/` and `shared/` (`json-schema`, `fixtures`, `vectors`, `scripts`) to `/opt/haier`, then `uv sync --locked` and `.venv/bin/pytest -q` in `/opt/haier/photo` as the `photo` user.
- **The service file changed for the photo light.** It now adds the `gpio` group. After copying new code, also run `sudo cp deploy/photo-station.service /etc/systemd/system/ && sudo systemctl daemon-reload` before the restart. Without it, `/health` shows a `light` error and photos are taken without the light.
- **Testing from a second device moves the first.** The Pi holds one photo session, shared by every open page.
- **"5G offline" does not always mean no internet.** It is shown whenever the cloud does not accept the Pi, including when the device token is missing or wrong (section 8).

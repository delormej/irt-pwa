# Inside Ride ANT+ Bench (WebUSB PWA + Python CLI)

**Live App:** [https://jjdelorme.github.io/irt-pwa/](https://jjdelorme.github.io/irt-pwa/)

Cross-platform WebUSB Progressive Web App and companion Python CLI for Inside Ride (IRT) rollers — works on **Linux (Omarchy / Arch)**, **macOS**, **Windows (WinUSB)**, and **Android (USB-C OTG)** in Chrome / Chromium / Edge / Brave.

Supports both **Modern FE-C (`0x11`)** rollers (pages `0xF1`, `0xF2`, `0xF3`, `0x37`, `0x30`, `0x31`, `0x33`) and **Legacy Bike Power (`0x0B`)** rollers (page `0x24` + `0x02` calibration subpages).

## Features
- **Live Ride Tab:** Instant & max power, selectable 3s/10s/30s rolling average power, speed (mph & km/h), cadence, elapsed time & distance, live 5-minute SVG telemetry chart, and quick ERG / Sim Grade / Basic % / Servo controls.
- **Bench & Settings Tab:** ANT+ USB stick connect & device scanner, direct servo positioning (`800`–`2000`), trainer mode switcher, LED blink, full firmware/calibration read & write (with flash persist), DFU reboot trigger, and a filterable raw TX/RX ANT+ packet inspector.
- **Companion Python CLI (`cli/`):** Scriptable ANT+ commands (`scan`, `status`, `servo`, `blink`, `resistance`, `power`) **plus** Nordic Legacy BLE DFU firmware flashing (`irt dfu <firmware.zip>`).

## Linux One-Time USB Setup (Omarchy / Arch)

Plug in your Dynastream/Garmin ANT+ USB stick (`0fcf:1008` USB2 or `0fcf:1009` USB-m) and run:

```bash
./cli/setup-udev.sh
```

This installs `/etc/udev/rules.d/99-ant-usb.rules` to:
1. Grant non-root access (`MODE="0666"`) to the ANT+ stick.
2. Unbind Linux's `usb_serial_simple` kernel driver so Chrome WebUSB can claim interface `0`.

## Local Development (Desktop)

```bash
npm install
npm run dev
```

Open **`http://localhost:5173`** in Chromium/Chrome, click **Connect ANT+ Stick** → **Scan** → **Connect**.

## Running on Android (USB-C OTG)

1. Open **[https://jjdelorme.github.io/irt-pwa/](https://jjdelorme.github.io/irt-pwa/)** in Chrome on Android.
2. Tap **Add to Home Screen** to install as a standalone PWA.
3. Plug in your ANT+ USB stick via a USB-C OTG adapter and tap **Connect ANT+ Stick**.

## Flashing Firmware (Nordic Legacy BLE DFU)

### Why firmware flashing uses the CLI instead of the browser
Inside Ride nRF51 rollers use the **Nordic SDK 7.x Legacy BLE DFU** bootloader (service UUID `00001530-1212-efde-1523-785feabcd123`). Because this older bootloader does not require cryptographic firmware signatures, the Web Bluetooth specification **permanently blocklists `00001530-1212-efde-1523-785feabcd123`** in Chrome/Chromium's hardcoded GATT security blocklist so websites cannot silently flash or brick nearby nRF51 devices. No browser-side JavaScript can bypass that blocklist.

The companion Python CLI (`bleak`) talks directly to Linux's BlueZ stack outside the browser — and **nRF Connect / nRF DFU** talks directly to Android's native Bluetooth stack — so neither is subject to Chrome's blocklist.

### Option A — Linux (one-command CLI flash)
Make sure no browser tab currently has the ANT+ USB stick open if using `--reboot`, then run:

```bash
cd cli
uv sync

# Reboot the roller into DFU mode over ANT+ and immediately flash over BLE:
uv run irt dfu --reboot /path/to/IRT_V2_REV_A1_C_1_15_4.zip

# Or if the roller is already in DFU mode:
uv run irt dfu /path/to/IRT_V2_REV_A1_C_1_15_4.zip
```

The CLI auto-discovers `IRT DFU` (`0x1530`) via BlueZ, erases flash, sends the init packet, streams the firmware with progress, validates, and reboots the roller (~35–40s for a 50 KB image).

### Option B — Android (nRF Connect / nRF DFU)
1. Put the roller into DFU mode (e.g. via `uv run irt dfu --reboot` or a button hold if supported by your unit).
2. Open **nRF Connect for Mobile** (or **nRF Device Firmware Update**) from the Play Store, connect to **`IRT DFU`**, select your `.zip` firmware package, and tap **Start**.

## Tests & Production Build

```bash
# PWA tests & build
npm test
npm run build

# Python CLI tests
cd cli && uv run pytest
```

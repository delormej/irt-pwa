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

Inside Ride nRF51 rollers use the **Nordic SDK 7.x Legacy BLE DFU** bootloader (service UUID `00001530-1212-efde-1523-785feabcd123`). Because Chrome's Web Bluetooth specification permanently blocklists `0x1530` in browsers, firmware flashing is a 2-step workflow:

### Option A — Linux (using the included Python CLI)
1. Put the roller into DFU mode by clicking **1. Reboot Roller to DFU (ANT+)** in Section 4 of the PWA.
2. Flash the Nordic DFU `.zip` (or raw `.bin`) over Bluetooth from the `cli/` directory:
   ```bash
   cd cli
   uv sync
   uv run irt dfu /path/to/IRT_V2_REV_A1_C_1_15_4.zip
   ```
   The CLI auto-discovers `IRT DFU` (`0x1530`) via BlueZ (`bleak`), erases flash, sends the init packet, streams the firmware with progress, validates, and reboots the roller (~35–40s for a 50 KB image).
3. Click **Read All from Device** in the PWA to verify the new firmware version.

### Option B — Android (using nRF Connect / nRF DFU)
1. Tap **1. Reboot Roller to DFU (ANT+)** in Section 4 of the PWA.
2. Open **nRF Connect for Mobile** (or **nRF Device Firmware Update**) from the Play Store, connect to **`IRT DFU`**, select your `.zip` firmware package, and tap **Start**.

## Tests & Production Build

```bash
# PWA tests & build
npm test
npm run build

# Python CLI tests
cd cli && uv run pytest
```

# Inside Ride ANT+ Bench (WebUSB PWA)

**Live App:** [https://jjdelorme.github.io/irt-pwa/](https://jjdelorme.github.io/irt-pwa/)

Cross-platform WebUSB Progressive Web App for Inside Ride (IRT) rollers — works on **Omarchy Linux**, **macOS**, **Windows (WinUSB)**, and **Android (USB-C OTG)** in Chrome / Chromium / Edge / Brave.

Supports both **Legacy Bike Power (`0x0B`)** rollers (page `0x24` + `0x02` calibration subpages) and **Modern FE-C (`0x11`)** rollers (pages `0xF1`, `0xF2`, `0x37`, `0x30`, `0x31`).

## Local Development (Omarchy Desktop)

```bash
cd /home/delormej/dev/inside-ride/irt_pwa
npm run dev
```

Open **`http://localhost:5173`** in Chromium/Chrome, click **Connect ANT+ Stick**, select your ANTUSB-m / ANTUSB2 stick, then **Scan** → **Connect**.

*(Linux requires the one-time udev rule installed via `/home/delormej/dev/inside-ride/irt_cli/setup-udev.sh`.)*

## Launching on Android (with ANT+ USB Stick via USB-C OTG)

WebUSB requires a **secure context** (`https://` or `http://localhost`):

- **Option A — Deploy `dist/` to HTTPS (recommended for installing as a PWA):**
  Run `npm run build` and host `dist/` on GitHub Pages, Cloudflare Pages, or Netlify. Open the HTTPS URL in Chrome on Android, tap **Add to Home Screen**, plug in the ANT+ stick via USB-C OTG, and tap **Connect ANT+ Stick**.
- **Option B — Quick local test via ADB:**
  With USB debugging enabled, run `adb reverse tcp:5173 tcp:5173`, then open `http://localhost:5173` in Chrome on your Android phone (note: if your phone only has one USB-C port, Option A over HTTPS lets you keep the ANT+ stick plugged in).

## Tests & Production Build

```bash
npm test
npm run build
```

/**
 * WebUSB ANT+ USB stick driver (Dynastream / Garmin USB2 0fcf:1008 & USB-m 0fcf:1009).
 * Works in Chromium on Linux, macOS, Windows (WinUSB), and Android (USB-C OTG).
 */

import {
  AntChannelType,
  AntEventCode,
  AntFrame,
  AntFrameParser,
  AntMsgId,
  buildAntFrame,
} from './framer';

export const ANT_USB_FILTERS: USBDeviceFilter[] = [
  { vendorId: 0x0fcf, productId: 0x1008 }, // ANTUSB2
  { vendorId: 0x0fcf, productId: 0x1009 }, // ANTUSB-m
];

export const ANTPLUS_NETWORK_KEY = [0xb9, 0xa5, 0x21, 0xfb, 0xbd, 0x72, 0xc3, 0x45];
export const ANTPLUS_RF_FREQ = 57; // 2457 MHz

export interface DiscoveredAntDevice {
  deviceId: number;
  deviceType: number;
  transmissionType: number;
  lastSeenMs: number;
}

export interface PacketLogEntry {
  id: number;
  timestampMs: number;
  direction: 'TX' | 'RX';
  channel: number;
  page: number;
  data: Uint8Array;
  note?: string;
}

interface PendingWaiter {
  predicate: (frame: AntFrame) => boolean;
  resolve: (frame: AntFrame) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export function isWebUsbSupported(): boolean {
  return typeof navigator !== 'undefined' && 'usb' in navigator;
}

export const ANT_CHANNEL_TRAINER = 0;
export const ANT_CHANNEL_POWER_METER = 1;

export class WebUsbAntStick {
  private device: USBDevice | null = null;
  private epIn = 0;
  private epOut = 0;
  private reading = false;
  private parser = new AntFrameParser();
  private waiters: PendingWaiter[] = [];
  private channels = new Map<number, { assigned: boolean; open: boolean }>();
  private extRxEnabled = false;
  private logSeq = 0;

  public onPage:
    | ((pageData: Uint8Array, extended?: DiscoveredAntDevice, channel?: number) => void)
    | null = null;
  public onPacketLog: ((entry: PacketLogEntry) => void) | null = null;
  public onChannelEvent: ((eventCode: number, channel: number) => void) | null = null;
  public onDisconnect: ((reason?: string) => void) | null = null;

  get isConnected(): boolean {
    return this.device !== null && this.device.opened;
  }

  get productName(): string {
    return this.device?.productName ?? 'ANT+ USB Stick';
  }

  async requestAndOpen(): Promise<void> {
    if (!isWebUsbSupported()) {
      throw new Error(
        'WebUSB is not supported in this browser. Use Chrome, Chromium, Edge, or Brave on desktop or Android.',
      );
    }

    const device = await navigator.usb.requestDevice({ filters: ANT_USB_FILTERS });
    await this.openDevice(device);
  }

  async openDevice(device: USBDevice): Promise<void> {
    await this.close();
    this.device = device;
    try {
      await device.open();

      if (device.configuration === null) {
        await device.selectConfiguration(1);
      }

      const iface = device.configuration?.interfaces[0];
      if (!iface) {
        throw new Error('ANT+ USB device has no interface 0');
      }

      try {
        await device.claimInterface(iface.interfaceNumber);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(
          `${msg} — On Linux, run setup-udev.sh to unbind the kernel usb_serial_simple driver from the ANT+ stick (and make sure no other tab/CLI is using it).`,
        );
      }

      const endpoints = iface.alternate.endpoints;
      const inEp = endpoints.find((e) => e.direction === 'in' && e.type === 'bulk');
      const outEp = endpoints.find((e) => e.direction === 'out' && e.type === 'bulk');
      if (!inEp || !outEp) {
        throw new Error('Could not find bulk IN/OUT endpoints on ANT+ USB stick');
      }

      this.epIn = inEp.endpointNumber;
      this.epOut = outEp.endpointNumber;
      this.parser.reset();
      this.startReadLoop();

      // Reset ANT radio and set ANT+ network key
      await this.writeRaw(buildAntFrame(AntMsgId.RESET_SYSTEM, [0x00]));
      await this.sleep(550);
      await this.sendCommand(AntMsgId.SET_NETWORK_KEY, [0x00, ...ANTPLUS_NETWORK_KEY]);
    } catch (err) {
      await this.close();
      throw err;
    }
  }

  async closeChannel(channel = ANT_CHANNEL_TRAINER): Promise<void> {
    if (!this.isConnected) return;
    const state = this.channels.get(channel);
    if (!state) return;
    if (state.open) {
      try {
        await this.sendCommand(AntMsgId.CLOSE_CHANNEL, [channel], 1000);
      } catch {
        // Ignore if already closed
      }
      state.open = false;
    }
    if (state.assigned) {
      try {
        await this.sendCommand(AntMsgId.UNASSIGN_CHANNEL, [channel], 1000);
      } catch {
        // Ignore if already unassigned
      }
      state.assigned = false;
    }
    this.channels.delete(channel);
  }

  async closeAllChannels(): Promise<void> {
    const channelIds = Array.from(this.channels.keys());
    for (const ch of channelIds) {
      await this.closeChannel(ch);
    }
  }

  async startScan(): Promise<void> {
    // ANT RX Scan Mode requires all other channels to be closed first.
    await this.closeAllChannels();
    await this.sendCommand(AntMsgId.ASSIGN_CHANNEL, [
      ANT_CHANNEL_TRAINER,
      AntChannelType.UNIDIRECTIONAL_RECEIVE_ONLY,
      0x00,
    ]);
    this.channels.set(ANT_CHANNEL_TRAINER, { assigned: true, open: false });
    await this.sendCommand(AntMsgId.CHANNEL_ID, [ANT_CHANNEL_TRAINER, 0x00, 0x00, 0x00, 0x00]);
    await this.sendCommand(AntMsgId.CHANNEL_RF_FREQ, [ANT_CHANNEL_TRAINER, ANTPLUS_RF_FREQ]);
    await this.sendCommand(AntMsgId.ENABLE_EXT_RX_MESGS, [0x00, 0x01]);
    this.extRxEnabled = true;
    await this.sendCommand(AntMsgId.OPEN_RX_SCAN_MODE, [ANT_CHANNEL_TRAINER]);
    this.channels.set(ANT_CHANNEL_TRAINER, { assigned: true, open: true });
  }

  async openChannel(
    deviceId: number,
    deviceType: number,
    period: number,
    channel = ANT_CHANNEL_TRAINER,
  ): Promise<void> {
    await this.closeChannel(channel);
    if (this.extRxEnabled) {
      await this.sendCommand(AntMsgId.ENABLE_EXT_RX_MESGS, [0x00, 0x00]);
      this.extRxEnabled = false;
    }
    await this.sendCommand(AntMsgId.ASSIGN_CHANNEL, [
      channel,
      AntChannelType.BIDIRECTIONAL_RECEIVE,
      0x00,
    ]);
    this.channels.set(channel, { assigned: true, open: false });
    await this.sendCommand(AntMsgId.CHANNEL_ID, [
      channel,
      deviceId & 0xff,
      (deviceId >> 8) & 0xff,
      deviceType & 0xff,
      0x00,
    ]);
    await this.sendCommand(AntMsgId.CHANNEL_RF_FREQ, [channel, ANTPLUS_RF_FREQ]);
    await this.sendCommand(AntMsgId.CHANNEL_PERIOD, [
      channel,
      period & 0xff,
      (period >> 8) & 0xff,
    ]);
    await this.sendCommand(AntMsgId.SEARCH_TIMEOUT, [channel, 0xff]);
    await this.sendCommand(AntMsgId.OPEN_CHANNEL, [channel]);
    this.channels.set(channel, { assigned: true, open: true });
  }

  async sendAcknowledged(
    payload: Uint8Array,
    retries = 5,
    note?: string,
    channel = ANT_CHANNEL_TRAINER,
  ): Promise<void> {
    if (!this.isConnected || !this.channels.get(channel)?.open) {
      throw new Error('ANT+ channel is not open');
    }
    if (payload.length !== 8) {
      throw new Error(`ANT+ payload must be 8 bytes, got ${payload.length}`);
    }

    this.emitLog('TX', channel, payload, note);

    const frame = buildAntFrame(AntMsgId.ACKNOWLEDGED_DATA, [channel, ...payload]);
    for (let attempt = 1; attempt <= retries; attempt++) {
      const waiter = this.waitForFrame(
        (f) =>
          f.msgId === AntMsgId.CHANNEL_RESPONSE &&
          f.payload[0] === channel &&
          f.payload[1] === 0x01 &&
          (f.payload[2] === AntEventCode.EVENT_TRANSFER_TX_COMPLETED ||
            f.payload[2] === AntEventCode.EVENT_TRANSFER_TX_FAILED),
        2000,
      );

      await this.writeRaw(frame);
      const response = await waiter;
      if (response.payload[2] === AntEventCode.EVENT_TRANSFER_TX_COMPLETED) {
        return;
      }
      await this.sleep(100);
    }

    throw new Error(`ANT+ acknowledged transfer failed after ${retries} attempts`);
  }

  async close(): Promise<void> {
    this.reading = false;
    for (const w of this.waiters) {
      clearTimeout(w.timer);
      w.reject(new Error('ANT+ stick closed'));
    }
    this.waiters = [];

    if (this.device) {
      const dev = this.device;
      this.device = null;
      this.channels.clear();
      this.extRxEnabled = false;
      try {
        if (dev.opened) {
          await dev.releaseInterface(0);
          await dev.close();
        }
      } catch {
        // Device may already be unplugged
      }
    }
  }

  private async sendCommand(msgId: number, payload: number[], timeoutMs = 2000): Promise<void> {
    const waiter = this.waitForFrame(
      (f) =>
        f.msgId === AntMsgId.CHANNEL_RESPONSE &&
        f.payload[1] === msgId &&
        (payload.length === 0 || f.payload[0] === payload[0]),
      timeoutMs,
    );
    await this.writeRaw(buildAntFrame(msgId, payload));
    const resp = await waiter;
    const code = resp.payload[2];
    if (code !== AntEventCode.RESPONSE_NO_ERROR) {
      throw new Error(
        `ANT command 0x${msgId.toString(16).toUpperCase()} failed with code 0x${code
          .toString(16)
          .toUpperCase()}`,
      );
    }
  }

  private async writeRaw(frame: Uint8Array): Promise<void> {
    if (!this.device || !this.device.opened) {
      throw new Error('ANT+ USB stick is not connected');
    }
    await this.device.transferOut(this.epOut, frame as BufferSource);
  }

  private waitForFrame(
    predicate: (frame: AntFrame) => boolean,
    timeoutMs: number,
  ): Promise<AntFrame> {
    return new Promise((resolve, reject) => {
      const entry: PendingWaiter = {
        predicate,
        resolve,
        reject,
        timer: setTimeout(() => {
          this.waiters = this.waiters.filter((w) => w !== entry);
          reject(new Error('Timed out waiting for ANT+ USB response'));
        }, timeoutMs),
      };
      this.waiters.push(entry);
    });
  }

  private startReadLoop(): void {
    this.reading = true;
    const loop = async () => {
      while (this.reading && this.device && this.device.opened) {
        try {
          const result = await this.device.transferIn(this.epIn, 64);
          if (result.status === 'ok' && result.data && result.data.byteLength > 0) {
            const bytes = new Uint8Array(
              result.data.buffer,
              result.data.byteOffset,
              result.data.byteLength,
            );
            const frames = this.parser.push(bytes);
            for (const frame of frames) {
              this.handleFrame(frame);
            }
          }
        } catch (err) {
          if (this.reading) {
            this.reading = false;
            const msg = err instanceof Error ? err.message : String(err);
            this.onDisconnect?.(msg);
          }
          break;
        }
      }
    };
    void loop();
  }

  private handleFrame(frame: AntFrame): void {
    // Check pending waiters first
    for (let i = 0; i < this.waiters.length; i++) {
      const w = this.waiters[i];
      if (w.predicate(frame)) {
        clearTimeout(w.timer);
        this.waiters.splice(i, 1);
        w.resolve(frame);
        break;
      }
    }

    if (
      frame.msgId === AntMsgId.CHANNEL_RESPONSE &&
      frame.payload.length >= 3 &&
      frame.payload[1] === 0x01
    ) {
      this.onChannelEvent?.(frame.payload[2], frame.payload[0]);
    }

    if (
      frame.msgId === AntMsgId.BROADCAST_DATA ||
      frame.msgId === AntMsgId.ACKNOWLEDGED_DATA
    ) {
      if (frame.payload.length < 9) return;
      const channel = frame.payload[0];
      const pageData = frame.payload.slice(1, 9);
      let extended: DiscoveredAntDevice | undefined;

      // Extended RX data: payload[9] is flag byte, [10..11] deviceId LE, [12] deviceType, [13] transType
      if (frame.payload.length >= 14) {
        const flag = frame.payload[9];
        if (flag & 0x80) {
          extended = {
            deviceId: frame.payload[10] | (frame.payload[11] << 8),
            deviceType: frame.payload[12],
            transmissionType: frame.payload[13],
            lastSeenMs: Date.now(),
          };
        }
      }

      this.emitLog('RX', channel, pageData);
      this.onPage?.(pageData, extended, channel);
    }
  }

  private emitLog(direction: 'TX' | 'RX', channel: number, data: Uint8Array, note?: string): void {
    if (!this.onPacketLog) return;
    this.onPacketLog({
      id: ++this.logSeq,
      timestampMs: Date.now(),
      direction,
      channel,
      page: data[0] ?? 0,
      data: new Uint8Array(data),
      note,
    });
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}

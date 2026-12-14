import { describe, expect, it, vi } from 'vitest';
import {
  AntSessionRecorder,
  SessionMetadata,
  decodeAntPacketForLog,
  formatRecordingFilename,
} from './antRecorder';
import { AntPage, DeviceType, decodeBikePowerData } from './irtProtocol';
import { ANT_CHANNEL_POWER_METER, ANT_CHANNEL_TRAINER, PacketLogEntry } from './webusbAnt';

function emptyMeta(overrides?: Partial<SessionMetadata>): SessionMetadata {
  return {
    trainer: { deviceId: 12345, deviceType: DeviceType.FEC },
    powerMeter: { deviceId: 54321, deviceType: DeviceType.BIKE_POWER },
    productInfo: { swRevision: '2.3.1', serialNumber: 987654 },
    manufacturerInfo: null,
    batteryStatus: null,
    fecSettings: { drag: 0.0025, rr: 0.004, servoOffset: 1200, settingsFlags: 0x3f },
    fecUserConfig: { userWeightKg: 75, bikeWeightKg: 8.5 },
    fecPowerAdjust: null,
    legacyCal: {},
    ...overrides,
  };
}

describe('decodeBikePowerData', () => {
  it('decodes Standard Power-Only page 0x10 with pedal balance and cadence', () => {
    // eventCount=42, pedalPower=0x80|51 (right 51%), cadence=92, accumPower=1200 (0x04B0), instantPower=245 (0x00F5)
    const data = new Uint8Array([0x10, 42, 0x80 | 51, 92, 0xb0, 0x04, 0xf5, 0x00]);
    const decoded = decodeBikePowerData(data);
    expect(decoded).toEqual({
      page: 0x10,
      eventCount: 42,
      pedalPowerPct: 51,
      pedalPowerRight: true,
      cadenceRpm: 92,
      accumulatedPowerW: 1200,
      instantPowerW: 245,
    });
  });

  it('handles 0xFF invalid cadence and unused pedal power on page 0x10', () => {
    const data = new Uint8Array([0x10, 7, 0xff, 0xff, 0x10, 0x00, 0xc8, 0x00]);
    const decoded = decodeBikePowerData(data);
    expect(decoded?.pedalPowerPct).toBeUndefined();
    expect(decoded?.pedalPowerRight).toBeUndefined();
    expect(decoded?.cadenceRpm).toBeUndefined();
    expect(decoded?.instantPowerW).toBe(200);
  });

  it('decodes Crank Torque page 0x12 and ignores unknown pages', () => {
    const crank = new Uint8Array([0x12, 10, 5, 88, 0x00, 0x08, 0x40, 0x01]);
    expect(decodeBikePowerData(crank)).toEqual({
      page: 0x12,
      eventCount: 10,
      crankTicks: 5,
      cadenceRpm: 88,
      periodTicks: 0x0800,
      accumulatedTorqueRaw: 0x0140,
    });
    expect(decodeBikePowerData(new Uint8Array([0x99, 0, 0, 0, 0, 0, 0, 0]))).toBeNull();
  });
});

describe('AntSessionRecorder', () => {
  it('formats a clean timestamped .jsonl filename', () => {
    const name = formatRecordingFilename(new Date(2026, 11, 13, 18, 5, 9));
    expect(name).toBe('irt-ant-log-2026-12-13_18-05-09.jsonl');
  });

  it('decodes IRT Extra Info and Bike Power packets for JSONL logging', () => {
    // IRT Extra Info 0xF1: servo=1200 (0x04B0), target=200, mode=1 (0x40), flywheelRevs=500, temp=28, pmConn=true
    const irtBytes = new Uint8Array([
      AntPage.IRT_EXTRA_INFO,
      0xb0,
      0x04,
      200,
      0x40,
      0xf4,
      0x01,
      0x80 | 28,
    ]);
    const decodedIrt = decodeAntPacketForLog(irtBytes, DeviceType.FEC, 'trainer');
    expect(decodedIrt).toMatchObject({
      page: AntPage.IRT_EXTRA_INFO,
      servoPosition: 1200,
      target: 200,
      resistanceMode: 1,
      flywheelRevs: 500,
      temperature: 28,
      powerMeterConnected: true,
    });

    const pmBytes = new Uint8Array([0x10, 3, 0xff, 90, 0xe8, 0x03, 0xfa, 0x00]);
    const decodedPm = decodeAntPacketForLog(pmBytes, DeviceType.BIKE_POWER, 'power_meter');
    expect(decodedPm).toMatchObject({
      page: 0x10,
      eventCount: 3,
      cadenceRpm: 90,
      accumulatedPowerW: 1000,
      instantPowerW: 250,
    });
  });

  it('records session header, trainer & power meter packets, meta updates, and session_end in memory mode', async () => {
    const recorder = new AntSessionRecorder();
    const startMs = 1_700_000_000_000;
    const started = await recorder.start(emptyMeta(), { preferStream: false, nowMs: startMs });
    expect(started).toBe(true);
    expect(recorder.isRecording).toBe(true);
    expect(recorder.currentMode).toBe('memory');

    const trainerEntry: PacketLogEntry = {
      id: 1,
      timestampMs: startMs + 250,
      direction: 'RX',
      channel: ANT_CHANNEL_TRAINER,
      page: AntPage.GENERAL_FE_DATA,
      data: new Uint8Array([AntPage.GENERAL_FE_DATA, 0x19, 0x40, 0x20, 0x10, 0x27, 0x00, 0x00]),
    };
    const pmEntry: PacketLogEntry = {
      id: 2,
      timestampMs: startMs + 300,
      direction: 'RX',
      channel: ANT_CHANNEL_POWER_METER,
      page: 0x10,
      data: new Uint8Array([0x10, 12, 0xff, 85, 0x64, 0x00, 0xdc, 0x00]),
    };
    const txEntry: PacketLogEntry = {
      id: 3,
      timestampMs: startMs + 500,
      direction: 'TX',
      channel: ANT_CHANNEL_TRAINER,
      page: AntPage.IRT_SPECIFIC,
      data: new Uint8Array([AntPage.IRT_SPECIFIC, 0x61, 0xff, 0xb0, 0x04, 0xff, 0xff, 0xff]),
      note: 'Set Servo 1200',
    };

    recorder.recordPacket(trainerEntry, {
      source: 'trainer',
      deviceId: 12345,
      deviceType: DeviceType.FEC,
    });
    recorder.recordPacket(pmEntry, {
      source: 'power_meter',
      deviceId: 54321,
      deviceType: DeviceType.BIKE_POWER,
    });
    recorder.recordMeta(emptyMeta({ fecSettings: { drag: 0.003, rr: 0.005, servoOffset: 1180, settingsFlags: 0x3f } }), startMs + 400);
    recorder.recordPacket(txEntry, {
      source: 'trainer',
      deviceId: 12345,
      deviceType: DeviceType.FEC,
    });

    const result = await recorder.stop(startMs + 1000);
    expect(recorder.isRecording).toBe(false);
    expect(result.packetCount).toBe(3);
    expect(result.jsonlContent).toBeDefined();

    const lines = result.jsonlContent!.trim().split('\n').map((l) => JSON.parse(l));
    expect(lines).toHaveLength(6);
    expect(lines[0]).toMatchObject({
      v: 1,
      type: 'session',
      trainer: { deviceId: 12345, deviceType: DeviceType.FEC },
      powerMeter: { deviceId: 54321, deviceType: DeviceType.BIKE_POWER },
    });
    expect(lines[1]).toMatchObject({
      type: 'packet',
      elapsedMs: 250,
      dir: 'RX',
      ch: 0,
      src: 'trainer',
      page: AntPage.GENERAL_FE_DATA,
      decoded: { speedMps: 10, elapsedTimeRaw: 0x40, distanceRaw: 0x20 },
    });
    expect(lines[2]).toMatchObject({
      type: 'packet',
      elapsedMs: 300,
      dir: 'RX',
      ch: 1,
      src: 'power_meter',
      deviceId: 54321,
      decoded: { instantPowerW: 220, cadenceRpm: 85, eventCount: 12 },
    });
    expect(lines[3]).toMatchObject({
      type: 'meta',
      elapsedMs: 400,
      fecSettings: { servoOffset: 1180 },
    });
    expect(lines[4]).toMatchObject({
      type: 'packet',
      dir: 'TX',
      note: 'Set Servo 1200',
    });
    expect(lines[4].decoded).toBeUndefined();
    expect(lines[5]).toMatchObject({
      type: 'session_end',
      elapsedMs: 1000,
      packetCount: 3,
    });
  });

  it('streams lines to FileSystemWritableFileStream when showSaveFilePicker is available', async () => {
    const written: string[] = [];
    const closeSpy = vi.fn(async () => {});
    const mockWindow = {
      showSaveFilePicker: vi.fn(async () => ({
        name: 'custom-ride.jsonl',
        createWritable: async () => ({
          write: async (chunk: string) => {
            written.push(chunk);
          },
          close: closeSpy,
        }),
      })),
    };
    vi.stubGlobal('window', mockWindow);

    try {
      const recorder = new AntSessionRecorder();
      const started = await recorder.start(emptyMeta(), { preferStream: true, nowMs: 1000 });
      expect(started).toBe(true);
      expect(recorder.currentMode).toBe('stream');
      expect(recorder.currentFilename).toBe('custom-ride.jsonl');

      recorder.recordPacket(
        {
          id: 1,
          timestampMs: 1200,
          direction: 'RX',
          channel: ANT_CHANNEL_POWER_METER,
          page: 0x10,
          data: new Uint8Array([0x10, 1, 0xff, 80, 0x00, 0x00, 0xc8, 0x00]),
        },
        { source: 'power_meter', deviceId: 54321, deviceType: DeviceType.BIKE_POWER },
      );

      const res = await recorder.stop(2000);
      expect(res.mode).toBe('stream');
      expect(res.jsonlContent).toBeUndefined();
      expect(res.packetCount).toBe(1);
      expect(closeSpy).toHaveBeenCalledTimes(1);
      expect(written).toHaveLength(3); // session + packet + session_end
      expect(JSON.parse(written[1]).decoded.instantPowerW).toBe(200);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('returns false cleanly when user cancels showSaveFilePicker', async () => {
    const mockWindow = {
      showSaveFilePicker: vi.fn(async () => {
        throw new DOMException('User cancelled', 'AbortError');
      }),
    };
    vi.stubGlobal('window', mockWindow);

    try {
      const recorder = new AntSessionRecorder();
      const started = await recorder.start(emptyMeta(), { preferStream: true });
      expect(started).toBe(false);
      expect(recorder.isRecording).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

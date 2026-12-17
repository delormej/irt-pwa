/**
 * Inside Ride (IRT) ANT+ protocol encoders & decoders.
 * Supports BOTH:
 *   - Modern FE-C profile (deviceType 0x11, period 8192, pages 0xF1/0xF2/0xF3/0x37/0x30/0x31)
 *   - Legacy Bike Power profile (deviceType 0x0B, period 8182, pages 0x24 & 0x02 GetSetMessage)
 */

export const DeviceType = {
  BIKE_POWER: 0x0b,
  CONTROLS: 0x10,
  FEC: 0x11,
  HEART_RATE: 0x78,
} as const;

export const ChannelPeriod = {
  FEC: 8192,
  BIKE_POWER: 8182,
} as const;

export const AntPage = {
  GET_SET_PARAM: 0x02,
  GENERAL_FE_DATA: 0x10,
  GENERAL_SETTINGS: 0x11,
  SPECIFIC_TRAINER_DATA: 0x19,
  IRT_EXTRA_INFO_LEGACY: 0x24,
  BASIC_RESISTANCE: 0x30,
  TARGET_POWER: 0x31,
  TRACK_RESISTANCE: 0x33,
  USER_CONFIGURATION: 0x37,
  REQUEST_DATA: 0x46,
  COMMAND_STATUS: 0x47,
  MANUFACTURER_INFO: 0x50,
  PRODUCT_INFO: 0x51,
  BATTERY_STATUS: 0x52,
  IRT_SPECIFIC: 0xf0,
  IRT_EXTRA_INFO: 0xf1,
  IRT_SETTINGS: 0xf2,
  IRT_POWER_ADJUST: 0xf3,
  IRT_DIAGNOSTICS: 0xf4,
} as const;

export const BootResetReasonBit = {
  RESETPIN: 0x01,
  DOG: 0x02,
  SREQ: 0x04,
  LOCKUP: 0x08,
  OFF: 0x10,
  LPCOMP: 0x20,
  DIF: 0x40,
  APP_ERROR: 0x80,
} as const;

export const IrtCommand = {
  SET_WEIGHT: 0x60,
  SET_SERVO: 0x61,
  SET_DFU: 0x64,
  TOGGLE_BG_SCAN: 0x65,
  BLINK_LED: 0x66,
} as const;

export const LegacySubpage = {
  CRR: 16,
  SETTINGS: 17,
  TOTAL_WEIGHT: 18,
  WHEEL_SIZE: 19,
  SERVO_POSITIONS: 20,
  CHARGER: 21,
  LAST_ERROR: 22,
  SERVO_OFFSET: 23,
  FEATURES: 29,
  DRAG: 30,
  RR: 31,
  GAP_OFFSET: 32,
} as const;

export const SettingsBit = {
  ACCELEROMETER_SLEEP: 0x0001,
  BLUETOOTH_ENABLED: 0x0002,
  ANT_REMOTE_ENABLED: 0x0004,
  ANT_BIKE_POWER_ENABLED: 0x0008,
  ANT_FEC_ENABLED: 0x0010,
  ANT_EXTRA_INFO_ENABLED: 0x0020,
  ANT_BIKE_SPEED_ENABLED: 0x0040,
  ANT_TR_PAUSE_ENABLED: 0x0080,
  PERSIST: 0x8000,
} as const;

export const SERVO_LIMITS = {
  MAX_RESISTANCE: 800,
  MIN_RESISTANCE: 1600,
  PARKED_OFF: 2000,
} as const;

export const RESISTANCE_MODE_LABELS: Record<number, string> = {
  0: 'Basic / %',
  1: 'Standard / Servo',
  2: 'ERG',
  3: 'Sim / Grade',
};

export interface IrtExtraInfo {
  page: number;
  servoPosition: number;
  target: number;
  resistanceMode: number;
  flywheelRevs: number;
  temperature: number;
  powerMeterConnected: boolean;
}

export interface ProductInfo {
  swRevision: string;
  serialNumber: number;
}

export interface ManufacturerInfo {
  hwRevision: number;
  manufacturerId: number;
  modelNumber: number;
}

export interface BatteryStatus {
  voltage: number;
  statusCode: number;
  statusLabel: string;
  operatingHours: number;
}

export interface FecIrtSettings {
  drag: number;
  rr: number;
  servoOffset: number;
  settingsFlags: number;
}

export interface FecUserConfig {
  userWeightKg: number;
  bikeWeightKg: number;
}

export interface FecPowerAdjustSettings {
  powerMeterId: number;
  adjustSeconds: number;
  averageSeconds: number;
  servoSmoothingSteps: number;
  minAdjustSpeedMps: number;
}

export interface BootDiagnostics {
  bootCount: number;
  resetReasonMask: number;
  resetReasons: string[];
  hasErrorReset: boolean;
  lastErrorCode: number;
  lastLine: number;
  uptimeS: number;
  uptimeSaturated: boolean;
}

export interface LegacyCalibrationState {
  crrSlope?: number;
  crrIntercept?: number;
  settingsFlags?: number;
  totalWeightKg?: number;
  wheelSizeMm?: number;
  lastError?: number;
  servoOffset?: number;
  drag?: number;
  rr?: number;
  gapOffset?: number;
}

export interface TrainerTelemetry {
  instantPowerW?: number;
  speedMps?: number;
  cadenceRpm?: number;
  resistancePct?: number;
  elapsedTimeRaw?: number;
  distanceRaw?: number;
}

export interface BikePowerTelemetry {
  page: number;
  eventCount: number;
  instantPowerW?: number;
  accumulatedPowerW?: number;
  cadenceRpm?: number;
  pedalPowerPct?: number;
  pedalPowerRight?: boolean;
  wheelTicks?: number;
  crankTicks?: number;
  periodTicks?: number;
  accumulatedTorqueRaw?: number;
}

export function accumulateRollover8(prevRaw: number | null, nextRaw: number): number {
  if (prevRaw === null) return 0;
  return nextRaw >= prevRaw ? nextRaw - prevRaw : 256 - prevRaw + nextRaw;
}

const BATTERY_STATUS_LABELS: Record<number, string> = {
  1: 'New',
  2: 'Good',
  3: 'OK',
  4: 'Low',
  5: 'Critical',
  7: 'Invalid',
};

function readU16LE(b: ArrayLike<number>, offset: number): number {
  return (b[offset] | (b[offset + 1] << 8)) & 0xffff;
}

function readI16LE(b: ArrayLike<number>, offset: number): number {
  const u = readU16LE(b, offset);
  return u >= 0x8000 ? u - 0x10000 : u;
}

function readF32LE(b: ArrayLike<number>, offset: number): number {
  const buf = new ArrayBuffer(4);
  const view = new DataView(buf);
  for (let i = 0; i < 4; i++) {
    view.setUint8(i, b[offset + i] & 0xff);
  }
  return view.getFloat32(0, true);
}

function writeF32LE(val: number): [number, number, number, number] {
  const buf = new ArrayBuffer(4);
  const view = new DataView(buf);
  view.setFloat32(0, val, true);
  return [view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3)];
}

export function decodeIrtExtraInfo(data: ArrayLike<number>): IrtExtraInfo {
  const page = data[0];
  if (page !== AntPage.IRT_EXTRA_INFO && page !== AntPage.IRT_EXTRA_INFO_LEGACY) {
    throw new Error(`Unexpected extra-info page 0x${page.toString(16)}`);
  }
  return {
    page,
    servoPosition: readU16LE(data, 1),
    target: data[3] | ((data[4] & 0x3f) << 8),
    resistanceMode: (data[4] >> 6) & 0x03,
    flywheelRevs: readU16LE(data, 5),
    temperature: data[7] & 0x7f,
    powerMeterConnected: (data[7] & 0x80) !== 0,
  };
}

export function decodeProductInfo(data: ArrayLike<number>): ProductInfo {
  const supplemental = data[2];
  const main = data[3];
  const major = (main >> 4) & 0x0f;
  const minor = main & 0x0f;
  const swRevision = supplemental === 0xff ? `${major}.${minor}` : `${major}.${minor}.${supplemental}`;
  const serialNumber =
    ((data[4] | (data[5] << 8) | (data[6] << 16) | (data[7] << 24)) >>> 0);
  return { swRevision, serialNumber };
}

export function decodeManufacturerInfo(data: ArrayLike<number>): ManufacturerInfo {
  return {
    hwRevision: data[3],
    manufacturerId: readU16LE(data, 4),
    modelNumber: readU16LE(data, 6),
  };
}

export function decodeBatteryStatus(data: ArrayLike<number>): BatteryStatus {
  const coarseVoltage = data[7] & 0x0f;
  const fractionalVoltage = data[6] / 256;
  const statusCode = (data[7] >> 4) & 0x07;
  const rawTime = data[3] | (data[4] << 8) | (data[5] << 16);
  const res2s = (data[7] & 0x80) !== 0;
  const operatingHours = (rawTime * (res2s ? 2 : 16)) / 3600;
  return {
    voltage: coarseVoltage + fractionalVoltage,
    statusCode,
    statusLabel: BATTERY_STATUS_LABELS[statusCode] ?? `Unknown (${statusCode})`,
    operatingHours,
  };
}

export function decodeFecIrtSettings(data: ArrayLike<number>): FecIrtSettings {
  return {
    drag: readU16LE(data, 1) / 1_000_000,
    rr: readU16LE(data, 3) / 1_000,
    servoOffset: readU16LE(data, 5) & 0x7fff,
    settingsFlags: data[7],
  };
}

export function decodeFecUserConfig(data: ArrayLike<number>): FecUserConfig {
  return {
    userWeightKg: readU16LE(data, 1) / 100,
    bikeWeightKg: ((data[4] & 0x0f) | (data[5] << 4)) * 0.05,
  };
}

export function decodeFecPowerAdjust(data: ArrayLike<number>): FecPowerAdjustSettings {
  return {
    powerMeterId: readU16LE(data, 1),
    adjustSeconds: data[3],
    averageSeconds: data[4],
    servoSmoothingSteps: data[5],
    minAdjustSpeedMps: data[6],
  };
}

const BOOT_RESET_REASON_ENTRIES: ReadonlyArray<readonly [number, string]> = [
  [BootResetReasonBit.RESETPIN, 'PIN'],
  [BootResetReasonBit.DOG, 'WDT'],
  [BootResetReasonBit.SREQ, 'SREQ'],
  [BootResetReasonBit.LOCKUP, 'LOCKUP'],
  [BootResetReasonBit.OFF, 'OFF'],
  [BootResetReasonBit.LPCOMP, 'LPCOMP'],
  [BootResetReasonBit.DIF, 'DIF'],
  [BootResetReasonBit.APP_ERROR, 'APP_ERROR'],
];

const BOOT_ERROR_RESET_MASK =
  BootResetReasonBit.APP_ERROR | BootResetReasonBit.LOCKUP | BootResetReasonBit.DOG;

export function decodeBootResetReasons(mask: number): string[] {
  const m = mask & 0xff;
  if (m === 0) return ['POR'];
  const reasons: string[] = [];
  for (const [bit, label] of BOOT_RESET_REASON_ENTRIES) {
    if ((m & bit) !== 0) {
      reasons.push(label);
    }
  }
  return reasons;
}

export function decodeBootDiagnostics(data: ArrayLike<number>): BootDiagnostics {
  if (data.length < 8) {
    throw new Error(`Boot diagnostics payload too short (${data.length} < 8)`);
  }
  const page = data[0];
  if (page !== AntPage.IRT_DIAGNOSTICS) {
    throw new Error(`Unexpected boot diagnostics page 0x${page.toString(16)}`);
  }
  const bootCount = data[1] & 0xff;
  const resetReasonMask = data[2] & 0xff;
  const lastErrorCode = readU16LE(data, 3);
  const lastLine = readU16LE(data, 5);
  const uptimeS = data[7] & 0xff;
  return {
    bootCount,
    resetReasonMask,
    resetReasons: decodeBootResetReasons(resetReasonMask),
    hasErrorReset: (resetReasonMask & BOOT_ERROR_RESET_MASK) !== 0,
    lastErrorCode,
    lastLine,
    uptimeS,
    uptimeSaturated: uptimeS === 255,
  };
}

export function detectMidSessionReboot(
  prev: BootDiagnostics | null,
  next: BootDiagnostics,
): { rebooted: boolean; reason?: 'boot_count_jump' | 'uptime_drop' } {
  if (!prev) return { rebooted: false };
  if (next.bootCount > prev.bootCount) {
    return { rebooted: true, reason: 'boot_count_jump' };
  }
  if (next.uptimeS < prev.uptimeS && prev.uptimeS - next.uptimeS >= 5) {
    return { rebooted: true, reason: 'uptime_drop' };
  }
  if (next.bootCount < prev.bootCount) {
    return { rebooted: true, reason: 'boot_count_jump' };
  }
  return { rebooted: false };
}

export function decodeLegacyGetSetSubpage(
  data: ArrayLike<number>,
): Partial<LegacyCalibrationState> {
  if (data[0] !== AntPage.GET_SET_PARAM) return {};
  const subpage = data[1];
  switch (subpage) {
    case LegacySubpage.CRR: {
      const slope = readU16LE(data, 2);
      const intercept = readU16LE(data, 4);
      return {
        crrSlope: slope === 0x7fff ? 0 : slope,
        crrIntercept: intercept === 0x7fff ? 0 : intercept,
      };
    }
    case LegacySubpage.SETTINGS:
      return { settingsFlags: readU16LE(data, 2) };
    case LegacySubpage.TOTAL_WEIGHT:
      return { totalWeightKg: readU16LE(data, 2) / 100 };
    case LegacySubpage.WHEEL_SIZE:
      return { wheelSizeMm: readU16LE(data, 2) };
    case LegacySubpage.LAST_ERROR:
      return { lastError: readU16LE(data, 2) };
    case LegacySubpage.SERVO_OFFSET:
      return { servoOffset: readI16LE(data, 2) };
    case LegacySubpage.DRAG:
      return { drag: readF32LE(data, 2) };
    case LegacySubpage.RR:
      return { rr: readF32LE(data, 2) };
    case LegacySubpage.GAP_OFFSET:
      return { gapOffset: readI16LE(data, 2) / 100 };
    default:
      return {};
  }
}

export function decodeTrainerTelemetry(
  data: ArrayLike<number>,
  deviceType: number,
): TrainerTelemetry {
  const page = data[0];
  if (deviceType === DeviceType.FEC) {
    if (page === AntPage.GENERAL_FE_DATA) {
      return {
        elapsedTimeRaw: data[2],
        distanceRaw: data[3],
        speedMps: readU16LE(data, 4) / 1000,
      };
    }
    if (page === AntPage.GENERAL_SETTINGS) {
      return {
        resistancePct: data[6] === 0xff ? undefined : data[6] / 2,
      };
    }
    if (page === AntPage.SPECIFIC_TRAINER_DATA) {
      const cadence = data[2];
      return {
        cadenceRpm: cadence === 0xff ? undefined : cadence,
        instantPowerW: ((data[6] & 0x0f) << 8) | data[5],
      };
    }
  } else if (deviceType === DeviceType.BIKE_POWER) {
    if (page === 0x10) {
      const cadence = data[3];
      return {
        cadenceRpm: cadence === 0xff ? undefined : cadence,
        instantPowerW: readU16LE(data, 6),
      };
    }
  }
  return {};
}

/**
 * Decode standard ANT+ Bike Power pages (0x10 Power-Only, 0x11 Wheel Torque, 0x12 Crank Torque).
 * Returns null for unrecognized pages.
 */
export function decodeBikePowerData(data: ArrayLike<number>): BikePowerTelemetry | null {
  const page = data[0];
  if (page === 0x10) {
    const pedalRaw = data[2];
    const hasPedal = pedalRaw !== 0xff;
    const cadence = data[3];
    return {
      page,
      eventCount: data[1],
      pedalPowerPct: hasPedal ? pedalRaw & 0x7f : undefined,
      pedalPowerRight: hasPedal ? (pedalRaw & 0x80) !== 0 : undefined,
      cadenceRpm: cadence === 0xff ? undefined : cadence,
      accumulatedPowerW: readU16LE(data, 4),
      instantPowerW: readU16LE(data, 6),
    };
  }
  if (page === 0x11) {
    const cadence = data[3];
    return {
      page,
      eventCount: data[1],
      wheelTicks: data[2],
      cadenceRpm: cadence === 0xff ? undefined : cadence,
      periodTicks: readU16LE(data, 4),
      accumulatedTorqueRaw: readU16LE(data, 6),
    };
  }
  if (page === 0x12) {
    const cadence = data[3];
    return {
      page,
      eventCount: data[1],
      crankTicks: data[2],
      cadenceRpm: cadence === 0xff ? undefined : cadence,
      periodTicks: readU16LE(data, 4),
      accumulatedTorqueRaw: readU16LE(data, 6),
    };
  }
  return null;
}

// --- Encoders ---

export function encodeIrtSpecificCommand(command: number, value?: number): Uint8Array {
  const raw = value === undefined ? 0xffff : value;
  if (raw < 0 || raw > 0xffff) {
    throw new RangeError(`Command value out of range (0..65535): ${raw}`);
  }
  return new Uint8Array([
    AntPage.IRT_SPECIFIC,
    command & 0xff,
    0xff,
    raw & 0xff,
    (raw >> 8) & 0xff,
    0xff,
    0xff,
    0xff,
  ]);
}

export function encodeSetServoPosition(position: number): Uint8Array {
  return encodeIrtSpecificCommand(IrtCommand.SET_SERVO, Math.round(position));
}

export function encodeBlinkLed(): Uint8Array {
  return encodeIrtSpecificCommand(IrtCommand.BLINK_LED);
}

export function encodeSetDfuMode(): Uint8Array {
  return encodeIrtSpecificCommand(IrtCommand.SET_DFU);
}

export function encodeBasicResistance(percent: number): Uint8Array {
  if (percent < 0 || percent > 100) {
    throw new RangeError(`Basic resistance must be 0..100%, got ${percent}`);
  }
  const raw = Math.round(percent * 2) & 0xff;
  return new Uint8Array([AntPage.BASIC_RESISTANCE, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, raw]);
}

export function encodeTargetPower(watts: number): Uint8Array {
  if (watts < 0 || watts > 4000) {
    throw new RangeError(`Target power must be 0..4000 W, got ${watts}`);
  }
  const raw = Math.round(watts * 4);
  return new Uint8Array([
    AntPage.TARGET_POWER,
    0xff,
    0xff,
    0xff,
    0xff,
    0xff,
    raw & 0xff,
    (raw >> 8) & 0xff,
  ]);
}

export function encodeTrackResistance(gradePct: number, crr = 0.004): Uint8Array {
  if (gradePct < -200 || gradePct > 200) {
    throw new RangeError(`Grade must be -200..200%, got ${gradePct}`);
  }
  const simGrade = Math.round(gradePct * 100) + 20000;
  const simCrr = Math.round(crr / 0.00005) & 0xff;
  return new Uint8Array([
    AntPage.TRACK_RESISTANCE,
    0xff,
    0xff,
    0xff,
    0xff,
    simGrade & 0xff,
    (simGrade >> 8) & 0xff,
    simCrr,
  ]);
}

export function encodeRequestDataPage(pageNumber: number, subpage = 0xff): Uint8Array {
  return new Uint8Array([
    AntPage.REQUEST_DATA,
    0xff,
    0xff,
    subpage & 0xff,
    0xff,
    0x80,
    pageNumber & 0xff,
    0x01,
  ]);
}

export function encodeLegacyRequestSubpage(subpage: number): Uint8Array {
  return new Uint8Array([
    AntPage.REQUEST_DATA,
    0xff,
    0xff,
    subpage & 0xff,
    0xff,
    0x02, // transmit twice as broadcast
    AntPage.GET_SET_PARAM,
    0x01,
  ]);
}

// --- Legacy Page 0x02 Write Encoders ---

export function encodeLegacyWriteCrr(slope: number, intercept: number): Uint8Array {
  const s = Math.round(slope) & 0xffff;
  const i = Math.round(intercept) & 0xffff;
  return new Uint8Array([
    AntPage.GET_SET_PARAM,
    LegacySubpage.CRR,
    s & 0xff,
    (s >> 8) & 0xff,
    i & 0xff,
    (i >> 8) & 0xff,
    0x00,
    0x00,
  ]);
}

export function encodeLegacyWriteSettings(flags: number, persist: boolean): Uint8Array {
  const value = (flags & 0x7fff) | (persist ? SettingsBit.PERSIST : 0);
  return new Uint8Array([
    AntPage.GET_SET_PARAM,
    LegacySubpage.SETTINGS,
    value & 0xff,
    (value >> 8) & 0xff,
    0x00,
    0x00,
    0x00,
    0x00,
  ]);
}

export function encodeLegacyWriteTotalWeight(weightKg: number): Uint8Array {
  const raw = Math.round(weightKg * 100) & 0xffff;
  return new Uint8Array([
    AntPage.GET_SET_PARAM,
    LegacySubpage.TOTAL_WEIGHT,
    raw & 0xff,
    (raw >> 8) & 0xff,
    0x00,
    0x00,
    0x00,
    0x00,
  ]);
}

export function encodeLegacyWriteWheelSize(wheelSizeMm: number): Uint8Array {
  const raw = Math.round(wheelSizeMm) & 0xffff;
  return new Uint8Array([
    AntPage.GET_SET_PARAM,
    LegacySubpage.WHEEL_SIZE,
    raw & 0xff,
    (raw >> 8) & 0xff,
    0x00,
    0x00,
    0x00,
    0x00,
  ]);
}

export function encodeLegacyWriteServoOffset(offset: number): Uint8Array {
  const raw = Math.round(offset) & 0xffff;
  return new Uint8Array([
    AntPage.GET_SET_PARAM,
    LegacySubpage.SERVO_OFFSET,
    raw & 0xff,
    (raw >> 8) & 0xff,
    0x00,
    0x00,
    0x00,
    0x00,
  ]);
}

export function encodeLegacyWriteDrag(drag: number): Uint8Array {
  const [b0, b1, b2, b3] = writeF32LE(drag);
  return new Uint8Array([AntPage.GET_SET_PARAM, LegacySubpage.DRAG, b0, b1, b2, b3, 0x00, 0x00]);
}

export function encodeLegacyWriteRr(rr: number): Uint8Array {
  const [b0, b1, b2, b3] = writeF32LE(rr);
  return new Uint8Array([AntPage.GET_SET_PARAM, LegacySubpage.RR, b0, b1, b2, b3, 0x00, 0x00]);
}

export function encodeLegacyWriteGapOffset(gapOffset: number): Uint8Array {
  const raw = Math.round(gapOffset * 100) & 0xffff;
  return new Uint8Array([
    AntPage.GET_SET_PARAM,
    LegacySubpage.GAP_OFFSET,
    raw & 0xff,
    (raw >> 8) & 0xff,
    0x00,
    0x00,
    0x00,
    0x00,
  ]);
}

// --- Modern FE-C Write Encoders ---

export function encodeFecWriteIrtSettings(opts: {
  drag?: number;
  rr?: number;
  servoOffset?: number;
  settingsFlags?: number;
  persist: boolean;
}): Uint8Array {
  const buf = new Uint8Array([AntPage.IRT_SETTINGS, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
  if (opts.drag !== undefined && opts.drag > 0) {
    const d = Math.round(opts.drag * 1_000_000);
    if (d >= 0xffff) throw new RangeError('Drag must be < 0.065535');
    buf[1] = d & 0xff;
    buf[2] = (d >> 8) & 0xff;
  }
  if (opts.rr !== undefined && opts.rr > 0) {
    const r = Math.round(opts.rr * 1000);
    buf[3] = r & 0xff;
    buf[4] = (r >> 8) & 0xff;
  }
  if (opts.servoOffset !== undefined) {
    const o = Math.round(opts.servoOffset) & 0x7fff;
    buf[5] = o & 0xff;
    buf[6] = (o >> 8) & 0x7f;
  }
  if (opts.settingsFlags !== undefined) {
    buf[7] = opts.settingsFlags & 0xff;
  }
  if (opts.persist) {
    buf[6] |= 0x80;
  } else {
    buf[6] &= 0x7f;
  }
  return buf;
}

export function encodeFecWritePowerAdjust(opts: {
  powerMeterId: number;
  adjustSeconds: number;
  averageSeconds: number;
  servoSmoothingSteps: number;
  minAdjustSpeedMps: number;
  persist: boolean;
}): Uint8Array {
  const pmId = Math.round(opts.powerMeterId) & 0xffff;
  return new Uint8Array([
    AntPage.IRT_POWER_ADJUST,
    pmId & 0xff,
    (pmId >> 8) & 0xff,
    opts.adjustSeconds & 0xff,
    opts.averageSeconds & 0xff,
    opts.servoSmoothingSteps & 0xff,
    opts.minAdjustSpeedMps & 0xff,
    opts.persist ? 0xff : 0x7f,
  ]);
}

export function encodeFecWriteUserConfig(opts: {
  userWeightKg?: number;
  bikeWeightKg?: number;
}): Uint8Array {
  const buf = new Uint8Array([
    AntPage.USER_CONFIGURATION,
    0xff,
    0xff,
    0xff,
    0xff,
    0xff,
    0xff,
    0x00,
  ]);
  if (opts.userWeightKg !== undefined) {
    const w = Math.round(opts.userWeightKg * 100);
    buf[1] = w & 0xff;
    buf[2] = (w >> 8) & 0xff;
  }
  if (opts.bikeWeightKg !== undefined) {
    if (opts.bikeWeightKg < 0 || opts.bikeWeightKg >= 51) {
      throw new RangeError('Bike weight must be in 0..50.95 kg');
    }
    const bw = Math.round(opts.bikeWeightKg / 0.05);
    buf[4] = 0xf0 | (bw & 0x0f);
    buf[5] = (bw >> 4) & 0xff;
  }
  return buf;
}

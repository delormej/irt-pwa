/**
 * JSON backup & restore helpers for Inside Ride (IRT) device calibration and settings.
 */

import {
  DeviceType,
  FecIrtSettings,
  FecPowerAdjustSettings,
  FecUserConfig,
  LegacyCalibrationState,
  ManufacturerInfo,
  ProductInfo,
} from './irtProtocol';

export interface IrtSettingsBackup {
  schemaVersion: 1;
  exportedAt: string;
  deviceId: number;
  profile: 'fec' | 'bp';
  firmware?: string;
  serialNumber?: number;
  hwRevision?: number;
  modelNumber?: number;
  fec?: {
    irtSettings?: FecIrtSettings;
    userConfig?: FecUserConfig;
    powerAdjust?: FecPowerAdjustSettings;
  };
  legacy?: LegacyCalibrationState;
}

export function buildSettingsBackup(params: {
  deviceId: number;
  deviceType: number;
  productInfo: ProductInfo | null;
  manufacturerInfo: ManufacturerInfo | null;
  fecSettings: FecIrtSettings | null;
  fecUserConfig: FecUserConfig | null;
  fecPowerAdjust: FecPowerAdjustSettings | null;
  legacyCal: LegacyCalibrationState;
}): IrtSettingsBackup {
  const isFec = params.deviceType === DeviceType.FEC;
  const backup: IrtSettingsBackup = {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    deviceId: params.deviceId,
    profile: isFec ? 'fec' : 'bp',
    firmware: params.productInfo?.swRevision,
    serialNumber: params.productInfo?.serialNumber,
    hwRevision: params.manufacturerInfo?.hwRevision,
    modelNumber: params.manufacturerInfo?.modelNumber,
  };

  if (isFec) {
    backup.fec = {
      ...(params.fecSettings ? { irtSettings: params.fecSettings } : {}),
      ...(params.fecUserConfig ? { userConfig: params.fecUserConfig } : {}),
      ...(params.fecPowerAdjust ? { powerAdjust: params.fecPowerAdjust } : {}),
    };
  } else {
    backup.legacy = { ...params.legacyCal };
  }

  return backup;
}

export function parseSettingsBackup(jsonText: string): IrtSettingsBackup {
  let raw: unknown;
  try {
    raw = JSON.parse(jsonText);
  } catch {
    throw new Error('Backup file is not valid JSON.');
  }

  if (!raw || typeof raw !== 'object') {
    throw new Error('Backup file must contain a JSON object.');
  }

  const obj = raw as Record<string, unknown>;
  if (obj.schemaVersion !== 1) {
    throw new Error(`Unsupported backup schemaVersion: ${String(obj.schemaVersion)}`);
  }
  if (obj.profile !== 'fec' && obj.profile !== 'bp') {
    throw new Error(`Invalid backup profile: ${String(obj.profile)}`);
  }

  const backup = obj as unknown as IrtSettingsBackup;
  const hasFec =
    backup.fec !== undefined &&
    (backup.fec.irtSettings !== undefined ||
      backup.fec.userConfig !== undefined ||
      backup.fec.powerAdjust !== undefined);
  const hasLegacy = backup.legacy !== undefined && Object.keys(backup.legacy).length > 0;

  if (!hasFec && !hasLegacy) {
    throw new Error('Backup file contains no FE-C or Legacy calibration settings.');
  }

  return backup;
}

export function formatBackupSummary(backup: IrtSettingsBackup): string {
  const lines: string[] = [
    `Device ID: ${backup.deviceId} (${backup.profile.toUpperCase()}${backup.firmware ? `, FW ${backup.firmware}` : ''})`,
  ];

  if (backup.fec) {
    const s = backup.fec.irtSettings;
    if (s) {
      lines.push(
        `IRT Settings (0xF2): Servo Offset=${s.servoOffset}, Drag=${s.drag}, RR=${s.rr}, Flags=0x${s.settingsFlags.toString(16).toUpperCase()}`,
      );
    }
    const u = backup.fec.userConfig;
    if (u) {
      lines.push(`User Config (0x37): Rider=${u.userWeightKg} kg, Bike=${u.bikeWeightKg} kg`);
    }
    const p = backup.fec.powerAdjust;
    if (p) {
      const pmDesc =
        p.powerMeterId === 0
          ? 'Auto (0)'
          : p.powerMeterId === 0xffff
            ? 'Disabled (65535)'
            : `ID ${p.powerMeterId}`;
      lines.push(
        `Power Adjust (0xF3): PM=${pmDesc}, Adj=${p.adjustSeconds}s, Avg=${p.averageSeconds}s, Smooth=${p.servoSmoothingSteps}, MinSpd=${p.minAdjustSpeedMps}`,
      );
    }
  }

  if (backup.legacy) {
    const l = backup.legacy;
    const parts: string[] = [];
    if (l.crrSlope !== undefined && l.crrIntercept !== undefined) {
      parts.push(`Crr=${l.crrSlope}/${l.crrIntercept}`);
    }
    if (l.totalWeightKg !== undefined) parts.push(`Weight=${l.totalWeightKg}kg`);
    if (l.wheelSizeMm !== undefined) parts.push(`Wheel=${l.wheelSizeMm}mm`);
    if (l.servoOffset !== undefined) parts.push(`ServoOffset=${l.servoOffset}`);
    if (l.drag !== undefined) parts.push(`Drag=${l.drag}`);
    if (l.rr !== undefined) parts.push(`RR=${l.rr}`);
    if (l.gapOffset !== undefined) parts.push(`GapOffset=${l.gapOffset}`);
    if (l.settingsFlags !== undefined) {
      parts.push(`Flags=0x${l.settingsFlags.toString(16).toUpperCase()}`);
    }
    if (parts.length > 0) {
      lines.push(`Legacy (0x02): ${parts.join(', ')}`);
    }
  }

  return lines.join('\n');
}

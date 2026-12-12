import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AntPage,
  BatteryStatus,
  ChannelPeriod,
  DeviceType,
  FecIrtSettings,
  FecPowerAdjustSettings,
  FecUserConfig,
  IrtExtraInfo,
  LegacyCalibrationState,
  LegacySubpage,
  ManufacturerInfo,
  ProductInfo,
  TrainerTelemetry,
  accumulateRollover8,
  decodeBatteryStatus,
  decodeFecIrtSettings,
  decodeFecPowerAdjust,
  decodeFecUserConfig,
  decodeIrtExtraInfo,
  decodeLegacyGetSetSubpage,
  decodeManufacturerInfo,
  decodeProductInfo,
  decodeTrainerTelemetry,
  encodeBasicResistance,
  encodeBlinkLed,
  encodeFecWriteIrtSettings,
  encodeFecWritePowerAdjust,
  encodeFecWriteUserConfig,
  encodeLegacyRequestSubpage,
  encodeLegacyWriteCrr,
  encodeLegacyWriteDrag,
  encodeLegacyWriteGapOffset,
  encodeLegacyWriteRr,
  encodeLegacyWriteServoOffset,
  encodeLegacyWriteSettings,
  encodeLegacyWriteTotalWeight,
  encodeLegacyWriteWheelSize,
  encodeRequestDataPage,
  encodeSetDfuMode,
  encodeSetServoPosition,
  encodeTargetPower,
  encodeTrackResistance,
} from '../ant/irtProtocol';
import { IrtSettingsBackup } from '../ant/settingsBackup';
import {
  DiscoveredAntDevice,
  PacketLogEntry,
  WebUsbAntStick,
  isWebUsbSupported,
} from '../ant/webusbAnt';

export interface ActiveDevice {
  deviceId: number;
  deviceType: number;
}

export interface RideSample {
  timestampMs: number;
  powerW: number;
  speedMph: number;
  cadenceRpm: number | null;
  servoPos: number | null;
  target: number | null;
}

export interface RideStats {
  elapsedSeconds: number;
  distanceMeters: number;
  powerAvg3s: number;
  powerAvg10s: number;
  powerAvg30s: number;
  maxPowerW: number;
}

const MAX_LOG_ENTRIES = 200;
const MAX_RIDE_SAMPLES = 300; // 5 minutes at 1 Hz
const MPS_TO_MPH = 2.23693629;

export function useAntDevice() {
  const stickRef = useRef<WebUsbAntStick | null>(null);
  const activeDeviceRef = useRef<ActiveDevice | null>(null);
  const logPausedRef = useRef(false);

  const [webUsbSupported] = useState(() => isWebUsbSupported());
  const [stickConnected, setStickConnected] = useState(false);
  const [stickName, setStickName] = useState('');
  const [scanning, setScanning] = useState(false);
  const [discovered, setDiscovered] = useState<DiscoveredAntDevice[]>([]);
  const [activeDevice, setActiveDevice] = useState<ActiveDevice | null>(null);
  const [statusMessage, setStatusMessage] = useState('Plug in an ANT+ USB stick to begin.');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [extraInfo, setExtraInfo] = useState<IrtExtraInfo | null>(null);
  const [telemetry, setTelemetry] = useState<TrainerTelemetry>({});
  const [rideSamples, setRideSamples] = useState<RideSample[]>([]);
  const [rideStats, setRideStats] = useState<RideStats>({
    elapsedSeconds: 0,
    distanceMeters: 0,
    powerAvg3s: 0,
    powerAvg10s: 0,
    powerAvg30s: 0,
    maxPowerW: 0,
  });

  // Refs for rollover accumulation & 1 Hz ride chart sampling
  const prevElapsedRawRef = useRef<number | null>(null);
  const prevDistRawRef = useRef<number | null>(null);
  const accumElapsedQtrRef = useRef(0);
  const accumDistMetersRef = useRef(0);
  const maxPowerRef = useRef(0);
  const latestTelemetryRef = useRef<TrainerTelemetry>({});
  const latestExtraRef = useRef<IrtExtraInfo | null>(null);
  const powerHistoryRef = useRef<Array<{ t: number; w: number }>>([]);
  const lastSampleMsRef = useRef(0);
  const [productInfo, setProductInfo] = useState<ProductInfo | null>(null);
  const [manufacturerInfo, setManufacturerInfo] = useState<ManufacturerInfo | null>(null);
  const [batteryStatus, setBatteryStatus] = useState<BatteryStatus | null>(null);
  const [legacyCal, setLegacyCal] = useState<LegacyCalibrationState>({});
  const [fecSettings, setFecSettings] = useState<FecIrtSettings | null>(null);
  const [fecUserConfig, setFecUserConfig] = useState<FecUserConfig | null>(null);
  const [fecPowerAdjust, setFecPowerAdjust] = useState<FecPowerAdjustSettings | null>(null);
  const [packetLogs, setPacketLogs] = useState<PacketLogEntry[]>([]);
  const [logPaused, setLogPaused] = useState(false);

  useEffect(() => {
    logPausedRef.current = logPaused;
  }, [logPaused]);

  useEffect(() => {
    activeDeviceRef.current = activeDevice;
  }, [activeDevice]);

  useEffect(() => {
    return () => {
      void stickRef.current?.close();
    };
  }, []);

  const resetRide = useCallback(() => {
    prevElapsedRawRef.current = null;
    prevDistRawRef.current = null;
    accumElapsedQtrRef.current = 0;
    accumDistMetersRef.current = 0;
    maxPowerRef.current = 0;
    powerHistoryRef.current = [];
    lastSampleMsRef.current = 0;
    setRideSamples([]);
    setRideStats({
      elapsedSeconds: 0,
      distanceMeters: 0,
      powerAvg3s: 0,
      powerAvg10s: 0,
      powerAvg30s: 0,
      maxPowerW: 0,
    });
  }, []);

  const recordRidePoint = useCallback((now: number) => {
    const t = latestTelemetryRef.current;
    const ex = latestExtraRef.current;
    const powerW = t.instantPowerW ?? 0;

    if (powerW > maxPowerRef.current) {
      maxPowerRef.current = powerW;
    }

    const hist = powerHistoryRef.current;
    hist.push({ t: now, w: powerW });
    const cutoff30 = now - 30_000;
    while (hist.length > 0 && hist[0].t < cutoff30) {
      hist.shift();
    }

    const avgWindow = (sec: number) => {
      const minT = now - sec * 1000;
      let sum = 0;
      let count = 0;
      for (let i = hist.length - 1; i >= 0; i--) {
        if (hist[i].t < minT) break;
        sum += hist[i].w;
        count++;
      }
      return count > 0 ? Math.round(sum / count) : 0;
    };

    setRideStats({
      elapsedSeconds: accumElapsedQtrRef.current / 4,
      distanceMeters: accumDistMetersRef.current,
      powerAvg3s: avgWindow(3),
      powerAvg10s: avgWindow(10),
      powerAvg30s: avgWindow(30),
      maxPowerW: maxPowerRef.current,
    });

    if (now - lastSampleMsRef.current >= 1000) {
      lastSampleMsRef.current = now;
      const sample: RideSample = {
        timestampMs: now,
        powerW,
        speedMph: (t.speedMps ?? 0) * MPS_TO_MPH,
        cadenceRpm: t.cadenceRpm ?? null,
        servoPos: ex?.servoPosition ?? null,
        target: ex?.target ?? null,
      };
      setRideSamples((prev) => {
        const next = [...prev, sample];
        return next.length > MAX_RIDE_SAMPLES ? next.slice(next.length - MAX_RIDE_SAMPLES) : next;
      });
    }
  }, []);

  const handlePage = useCallback((data: Uint8Array, extended?: DiscoveredAntDevice) => {
    if (extended) {
      setDiscovered((prev) => {
        const idx = prev.findIndex(
          (d) => d.deviceId === extended.deviceId && d.deviceType === extended.deviceType,
        );
        if (idx === -1) return [...prev, extended];
        const copy = [...prev];
        copy[idx] = extended;
        return copy;
      });
      return;
    }

    const page = data[0];
    if (page === AntPage.IRT_EXTRA_INFO || page === AntPage.IRT_EXTRA_INFO_LEGACY) {
      const decoded = decodeIrtExtraInfo(data);
      latestExtraRef.current = decoded;
      setExtraInfo(decoded);
      recordRidePoint(Date.now());
      return;
    }
    if (page === AntPage.PRODUCT_INFO) {
      setProductInfo(decodeProductInfo(data));
      return;
    }
    if (page === AntPage.MANUFACTURER_INFO) {
      setManufacturerInfo(decodeManufacturerInfo(data));
      return;
    }
    if (page === AntPage.BATTERY_STATUS) {
      setBatteryStatus(decodeBatteryStatus(data));
      return;
    }
    if (page === AntPage.GET_SET_PARAM) {
      const decoded = decodeLegacyGetSetSubpage(data);
      if (Object.keys(decoded).length > 0) {
        setLegacyCal((prev) => ({ ...prev, ...decoded }));
      }
      return;
    }
    if (page === AntPage.IRT_SETTINGS) {
      setFecSettings(decodeFecIrtSettings(data));
      return;
    }
    if (page === AntPage.USER_CONFIGURATION) {
      setFecUserConfig(decodeFecUserConfig(data));
      return;
    }
    if (page === AntPage.IRT_POWER_ADJUST) {
      setFecPowerAdjust(decodeFecPowerAdjust(data));
      return;
    }

    const dev = activeDeviceRef.current;
    if (dev) {
      const t = decodeTrainerTelemetry(data, dev.deviceType);
      if (Object.keys(t).length > 0) {
        if (t.elapsedTimeRaw !== undefined) {
          accumElapsedQtrRef.current += accumulateRollover8(
            prevElapsedRawRef.current,
            t.elapsedTimeRaw,
          );
          prevElapsedRawRef.current = t.elapsedTimeRaw;
        }
        if (t.distanceRaw !== undefined) {
          accumDistMetersRef.current += accumulateRollover8(prevDistRawRef.current, t.distanceRaw);
          prevDistRawRef.current = t.distanceRaw;
        }
        latestTelemetryRef.current = { ...latestTelemetryRef.current, ...t };
        setTelemetry(latestTelemetryRef.current);
        recordRidePoint(Date.now());
      }
    }
  }, [recordRidePoint]);

  const connectStick = useCallback(async () => {
    setError(null);
    setBusy(true);
    try {
      const stick = new WebUsbAntStick();
      stick.onPage = handlePage;
      stick.onPacketLog = (entry) => {
        if (logPausedRef.current) return;
        setPacketLogs((prev) => {
          const next = [entry, ...prev];
          return next.length > MAX_LOG_ENTRIES ? next.slice(0, MAX_LOG_ENTRIES) : next;
        });
      };
      stick.onDisconnect = (reason) => {
        setStickConnected(false);
        setScanning(false);
        setActiveDevice(null);
        setStatusMessage(`USB stick disconnected${reason ? `: ${reason}` : ''}`);
      };

      await stick.requestAndOpen();
      stickRef.current = stick;
      setStickConnected(true);
      setStickName(stick.productName);
      setStatusMessage(`Connected to ${stick.productName}. Ready to scan.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [handlePage]);

  const disconnectStick = useCallback(async () => {
    setBusy(true);
    try {
      await stickRef.current?.close();
      stickRef.current = null;
      setStickConnected(false);
      setScanning(false);
      setActiveDevice(null);
      setStatusMessage('Disconnected.');
    } finally {
      setBusy(false);
    }
  }, []);

  const startScan = useCallback(async () => {
    const stick = stickRef.current;
    if (!stick) return;
    setError(null);
    setBusy(true);
    try {
      setActiveDevice(null);
      setDiscovered([]);
      await stick.startScan();
      setScanning(true);
      setStatusMessage('Scanning for ANT+ devices… spin rollers to wake if asleep.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, []);

  const stopScan = useCallback(async () => {
    const stick = stickRef.current;
    if (!stick) return;
    await stick.closeChannel();
    setScanning(false);
    setStatusMessage('Scan stopped.');
  }, []);

  const disconnectDevice = useCallback(async () => {
    const stick = stickRef.current;
    if (!stick) return;
    setBusy(true);
    try {
      await stick.closeChannel();
      setActiveDevice(null);
      setExtraInfo(null);
      latestExtraRef.current = null;
      latestTelemetryRef.current = {};
      setTelemetry({});
      setStatusMessage('Disconnected from roller. Ready to scan or connect.');
    } finally {
      setBusy(false);
    }
  }, []);

  const connectDevice = useCallback(async (deviceId: number, deviceType: number) => {
    const stick = stickRef.current;
    if (!stick) return;
    setError(null);
    setBusy(true);
    try {
      setScanning(false);
      setExtraInfo(null);
      latestExtraRef.current = null;
      latestTelemetryRef.current = {};
      setTelemetry({});
      resetRide();
      setProductInfo(null);
      setManufacturerInfo(null);
      setBatteryStatus(null);
      setLegacyCal({});
      setFecSettings(null);
      setFecUserConfig(null);
      setFecPowerAdjust(null);

      const period =
        deviceType === DeviceType.BIKE_POWER ? ChannelPeriod.BIKE_POWER : ChannelPeriod.FEC;
      await stick.openChannel(deviceId, deviceType, period);
      const dev = { deviceId, deviceType };
      setActiveDevice(dev);
      const label = deviceType === DeviceType.FEC ? 'FE-C (0x11)' : 'Bike Power (0x0B)';
      setStatusMessage(`Tracking device ${deviceId || 'wildcard'} via ${label}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, []);

  const sendPayload = useCallback(async (payload: Uint8Array, label: string) => {
    const stick = stickRef.current;
    if (!stick) throw new Error('ANT+ stick not connected');
    setError(null);
    setBusy(true);
    try {
      await stick.sendAcknowledged(payload, 5, label);
      setStatusMessage(`ACK: ${label}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(`${label} failed: ${msg}`);
      throw err;
    } finally {
      setBusy(false);
    }
  }, []);

  const moveServo = useCallback(
    (position: number) => sendPayload(encodeSetServoPosition(position), `Set Servo ${position}`),
    [sendPayload],
  );

  const blinkLed = useCallback(
    () => sendPayload(encodeBlinkLed(), 'Blink LED'),
    [sendPayload],
  );

  const enterDfu = useCallback(
    () => sendPayload(encodeSetDfuMode(), 'Enter DFU Mode'),
    [sendPayload],
  );

  const setBasicResistance = useCallback(
    (pct: number) => sendPayload(encodeBasicResistance(pct), `Basic Resistance ${pct}%`),
    [sendPayload],
  );

  const setTargetPower = useCallback(
    (watts: number) => sendPayload(encodeTargetPower(watts), `Target Power ${watts}W`),
    [sendPayload],
  );

  const setTrackResistance = useCallback(
    (gradePct: number, crr = 0.004) =>
      sendPayload(encodeTrackResistance(gradePct, crr), `Track Grade ${gradePct}%`),
    [sendPayload],
  );

  const readAllCalibration = useCallback(async () => {
    const stick = stickRef.current;
    const dev = activeDeviceRef.current;
    if (!stick || !dev) return;

    setError(null);
    setBusy(true);
    setLegacyCal({});
    setFecSettings(null);
    setFecUserConfig(null);
    setFecPowerAdjust(null);
    setStatusMessage('Reading firmware info & calibration…');

    const tryReq = async (payload: Uint8Array, note: string) => {
      try {
        await stick.sendAcknowledged(payload, 2, note);
      } catch {
        // Older firmware may ignore unsupported pages
      }
      await new Promise((r) => setTimeout(r, 300));
    };

    try {
      await tryReq(encodeRequestDataPage(AntPage.MANUFACTURER_INFO), 'Req 0x50 Manufacturer');
      await tryReq(encodeRequestDataPage(AntPage.PRODUCT_INFO), 'Req 0x51 Product/FW');
      await tryReq(encodeRequestDataPage(AntPage.BATTERY_STATUS), 'Req 0x52 Battery');

      if (dev.deviceType === DeviceType.FEC) {
        await tryReq(encodeRequestDataPage(AntPage.IRT_SETTINGS), 'Req 0xF2 IRT Settings');
        await tryReq(encodeRequestDataPage(AntPage.USER_CONFIGURATION), 'Req 0x37 User Config');
        await tryReq(encodeRequestDataPage(AntPage.IRT_POWER_ADJUST), 'Req 0xF3 Power Adjust');
      } else {
        const subpages: Array<[number, string]> = [
          [LegacySubpage.CRR, 'Req Subpage 16 (Crr)'],
          [LegacySubpage.SETTINGS, 'Req Subpage 17 (Settings)'],
          [LegacySubpage.TOTAL_WEIGHT, 'Req Subpage 18 (Weight)'],
          [LegacySubpage.WHEEL_SIZE, 'Req Subpage 19 (WheelSize)'],
          [LegacySubpage.LAST_ERROR, 'Req Subpage 22 (LastError)'],
          [LegacySubpage.SERVO_OFFSET, 'Req Subpage 23 (ServoOffset)'],
          [LegacySubpage.DRAG, 'Req Subpage 30 (Drag)'],
          [LegacySubpage.RR, 'Req Subpage 31 (RR)'],
          [LegacySubpage.GAP_OFFSET, 'Req Subpage 32 (GapOffset)'],
        ];
        for (const [sub, label] of subpages) {
          await tryReq(encodeLegacyRequestSubpage(sub), label);
        }
      }
      setStatusMessage('Finished calibration readout.');
    } finally {
      setBusy(false);
    }
  }, []);

  const writeLegacyCrr = useCallback(
    (slope: number, intercept: number) =>
      sendPayload(encodeLegacyWriteCrr(slope, intercept), `Write Crr (${slope}, ${intercept})`),
    [sendPayload],
  );

  const writeLegacyWeight = useCallback(
    (kg: number) => sendPayload(encodeLegacyWriteTotalWeight(kg), `Write Weight ${kg} kg`),
    [sendPayload],
  );

  const writeLegacyWheelSize = useCallback(
    (mm: number) => sendPayload(encodeLegacyWriteWheelSize(mm), `Write Wheel Size ${mm} mm`),
    [sendPayload],
  );

  const writeLegacyServoOffset = useCallback(
    (offset: number) =>
      sendPayload(encodeLegacyWriteServoOffset(offset), `Write Servo Offset ${offset}`),
    [sendPayload],
  );

  const writeLegacyDrag = useCallback(
    (drag: number) => sendPayload(encodeLegacyWriteDrag(drag), `Write Drag ${drag}`),
    [sendPayload],
  );

  const writeLegacyRr = useCallback(
    (rr: number) => sendPayload(encodeLegacyWriteRr(rr), `Write RR ${rr}`),
    [sendPayload],
  );

  const writeLegacyGapOffset = useCallback(
    (gap: number) => sendPayload(encodeLegacyWriteGapOffset(gap), `Write Gap Offset ${gap}`),
    [sendPayload],
  );

  const writeLegacySettings = useCallback(
    (flags: number, persist: boolean) =>
      sendPayload(
        encodeLegacyWriteSettings(flags, persist),
        `Write Settings 0x${flags.toString(16).toUpperCase()}${persist ? ' (Persist)' : ''}`,
      ),
    [sendPayload],
  );

  const writeFecSettings = useCallback(
    async (opts: {
      drag?: number;
      rr?: number;
      servoOffset?: number;
      settingsFlags?: number;
      persist: boolean;
    }) => {
      try {
        const payload = encodeFecWriteIrtSettings(opts);
        await sendPayload(payload, 'Write FE-C IRT Settings (0xF2)');
        // Re-read 0xF2 after a short delay to confirm updated values from device
        await new Promise((r) => setTimeout(r, 400));
        await stickRef.current
          ?.sendAcknowledged(encodeRequestDataPage(AntPage.IRT_SETTINGS), 2, 'Verify 0xF2')
          .catch(() => {});
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [sendPayload],
  );

  const writeFecPowerAdjust = useCallback(
    async (opts: {
      powerMeterId: number;
      adjustSeconds: number;
      averageSeconds: number;
      servoSmoothingSteps: number;
      minAdjustSpeedMps: number;
      persist: boolean;
    }) => {
      try {
        const payload = encodeFecWritePowerAdjust(opts);
        await sendPayload(payload, `Write FE-C Power Adjust (0xF3, PM=${opts.powerMeterId})`);
        await new Promise((r) => setTimeout(r, 400));
        await stickRef.current
          ?.sendAcknowledged(encodeRequestDataPage(AntPage.IRT_POWER_ADJUST), 2, 'Verify 0xF3')
          .catch(() => {});
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [sendPayload],
  );

  const writeFecUserConfig = useCallback(
    async (opts: { userWeightKg?: number; bikeWeightKg?: number }) => {
      try {
        const payload = encodeFecWriteUserConfig(opts);
        await sendPayload(payload, 'Write FE-C User Config (0x37)');
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [sendPayload],
  );

  const restoreSettingsBackup = useCallback(
    async (backup: IrtSettingsBackup, persist: boolean) => {
      const stick = stickRef.current;
      const dev = activeDeviceRef.current;
      if (!stick || !dev) {
        throw new Error('Connect to a roller before restoring settings.');
      }

      const isFec = dev.deviceType === DeviceType.FEC;
      setError(null);
      setBusy(true);
      setStatusMessage('Restoring settings from backup…');

      const sendStep = async (payload: Uint8Array, note: string) => {
        await stick.sendAcknowledged(payload, 5, note);
        await new Promise((r) => setTimeout(r, 350));
      };

      try {
        let count = 0;
        if (isFec && backup.fec) {
          if (backup.fec.irtSettings) {
            const s = backup.fec.irtSettings;
            await sendStep(
              encodeFecWriteIrtSettings({
                drag: s.drag,
                rr: s.rr,
                servoOffset: s.servoOffset,
                settingsFlags: s.settingsFlags,
                persist,
              }),
              'Restore 0xF2 IRT Settings',
            );
            count++;
          }
          if (backup.fec.userConfig) {
            const u = backup.fec.userConfig;
            await sendStep(
              encodeFecWriteUserConfig({
                userWeightKg: u.userWeightKg,
                bikeWeightKg: u.bikeWeightKg,
              }),
              'Restore 0x37 User Config',
            );
            count++;
          }
          if (backup.fec.powerAdjust) {
            const p = backup.fec.powerAdjust;
            await sendStep(
              encodeFecWritePowerAdjust({
                ...p,
                persist,
              }),
              'Restore 0xF3 Power Adjust',
            );
            count++;
          }
        } else if (!isFec && backup.legacy) {
          const l = backup.legacy;
          if (l.crrSlope !== undefined && l.crrIntercept !== undefined) {
            await sendStep(encodeLegacyWriteCrr(l.crrSlope, l.crrIntercept), 'Restore Crr');
            count++;
          }
          if (l.totalWeightKg !== undefined) {
            await sendStep(encodeLegacyWriteTotalWeight(l.totalWeightKg), 'Restore Weight');
            count++;
          }
          if (l.wheelSizeMm !== undefined) {
            await sendStep(encodeLegacyWriteWheelSize(l.wheelSizeMm), 'Restore Wheel Size');
            count++;
          }
          if (l.servoOffset !== undefined) {
            await sendStep(encodeLegacyWriteServoOffset(l.servoOffset), 'Restore Servo Offset');
            count++;
          }
          if (l.drag !== undefined) {
            await sendStep(encodeLegacyWriteDrag(l.drag), 'Restore Drag');
            count++;
          }
          if (l.rr !== undefined) {
            await sendStep(encodeLegacyWriteRr(l.rr), 'Restore RR');
            count++;
          }
          if (l.gapOffset !== undefined) {
            await sendStep(encodeLegacyWriteGapOffset(l.gapOffset), 'Restore Gap Offset');
            count++;
          }
          if (l.settingsFlags !== undefined) {
            await sendStep(
              encodeLegacyWriteSettings(l.settingsFlags, persist),
              'Restore Settings Flags',
            );
            count++;
          }
        } else {
          throw new Error(
            `Backup profile (${backup.profile.toUpperCase()}) does not match connected device (${isFec ? 'FE-C' : 'BP'}).`,
          );
        }

        if (count === 0) {
          throw new Error('No applicable settings found in backup file.');
        }

        setStatusMessage(`Restored ${count} settings group(s). Re-reading to verify…`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setError(`Restore failed: ${msg}`);
        setBusy(false);
        return;
      }

      setBusy(false);
      await readAllCalibration();
    },
    [readAllCalibration],
  );

  const clearLogs = useCallback(() => setPacketLogs([]), []);

  return {
    webUsbSupported,
    stickConnected,
    stickName,
    scanning,
    discovered,
    activeDevice,
    statusMessage,
    error,
    busy,
    extraInfo,
    telemetry,
    rideSamples,
    rideStats,
    resetRide,
    productInfo,
    manufacturerInfo,
    batteryStatus,
    legacyCal,
    fecSettings,
    fecUserConfig,
    fecPowerAdjust,
    packetLogs,
    logPaused,
    setLogPaused,
    clearLogs,
    connectStick,
    disconnectStick,
    startScan,
    stopScan,
    connectDevice,
    disconnectDevice,
    moveServo,
    blinkLed,
    enterDfu,
    setBasicResistance,
    setTargetPower,
    setTrackResistance,
    readAllCalibration,
    writeLegacyCrr,
    writeLegacyWeight,
    writeLegacyWheelSize,
    writeLegacyServoOffset,
    writeLegacyDrag,
    writeLegacyRr,
    writeLegacyGapOffset,
    writeLegacySettings,
    writeFecSettings,
    writeFecPowerAdjust,
    writeFecUserConfig,
    restoreSettingsBackup,
  };
}

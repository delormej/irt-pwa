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

const MAX_LOG_ENTRIES = 200;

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
      setExtraInfo(decodeIrtExtraInfo(data));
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
      if (t.instantPowerW !== undefined || t.speedMps !== undefined) {
        setTelemetry((prev) => ({ ...prev, ...t }));
      }
    }
  }, []);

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

  const connectDevice = useCallback(async (deviceId: number, deviceType: number) => {
    const stick = stickRef.current;
    if (!stick) return;
    setError(null);
    setBusy(true);
    try {
      setScanning(false);
      setExtraInfo(null);
      setTelemetry({});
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
  };
}

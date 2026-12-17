import { useCallback, useEffect, useRef, useState } from 'react';
import { AntEventCode } from '../ant/framer';
import {
  AntSessionRecorder,
  PacketRecordContext,
  RecordingMode,
  SessionMetadata,
  isFileSystemSaveSupported,
  triggerJsonlDownload,
} from '../ant/antRecorder';
import {
  AntPage,
  BatteryStatus,
  BikePowerTelemetry,
  BootDiagnostics,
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
  decodeBikePowerData,
  decodeBootDiagnostics,
  decodeFecIrtSettings,
  decodeFecPowerAdjust,
  decodeFecUserConfig,
  decodeIrtExtraInfo,
  decodeLegacyGetSetSubpage,
  decodeManufacturerInfo,
  decodeProductInfo,
  decodeTrainerTelemetry,
  detectMidSessionReboot,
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
  ANT_CHANNEL_POWER_METER,
  ANT_CHANNEL_TRAINER,
  DiscoveredAntDevice,
  PacketLogEntry,
  WebUsbAntStick,
  isWebUsbSupported,
} from '../ant/webusbAnt';

export interface ActiveDevice {
  deviceId: number;
  deviceType: number;
}

export type DeviceConnectionState = 'disconnected' | 'searching' | 'connected' | 'lost';

export const DEVICE_RX_TIMEOUT_MS = 8_000; // ~32 missed 4 Hz ANT+ broadcast packets

export function evaluateConnectionState(params: {
  hasActiveDevice: boolean;
  connectedAtMs: number | null;
  lastRxMs: number | null;
  channelClosed: boolean;
  nowMs: number;
  timeoutMs?: number;
}): DeviceConnectionState {
  if (!params.hasActiveDevice) return 'disconnected';
  if (params.channelClosed) return 'lost';

  const timeoutMs = params.timeoutMs ?? DEVICE_RX_TIMEOUT_MS;
  if (params.lastRxMs !== null) {
    return params.nowMs - params.lastRxMs >= timeoutMs ? 'lost' : 'connected';
  }
  if (params.connectedAtMs !== null && params.nowMs - params.connectedAtMs >= timeoutMs) {
    return 'lost';
  }
  return 'searching';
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
  const powerMeterDeviceRef = useRef<ActiveDevice | null>(null);
  const scanningRef = useRef(false);
  const logPausedRef = useRef(false);
  const recorderRef = useRef<AntSessionRecorder>(new AntSessionRecorder());

  const [webUsbSupported] = useState(() => isWebUsbSupported());
  const [fileSystemSaveSupported] = useState(() => isFileSystemSaveSupported());
  const [stickConnected, setStickConnected] = useState(false);
  const [stickName, setStickName] = useState('');
  const [scanning, setScanning] = useState(false);
  const [discovered, setDiscovered] = useState<DiscoveredAntDevice[]>([]);
  const [activeDevice, setActiveDevice] = useState<ActiveDevice | null>(null);
  const [deviceConnectionState, setDeviceConnectionState] =
    useState<DeviceConnectionState>('disconnected');
  const [powerMeterDevice, setPowerMeterDevice] = useState<ActiveDevice | null>(null);
  const [powerMeterConnectionState, setPowerMeterConnectionState] =
    useState<DeviceConnectionState>('disconnected');
  const [powerMeterTelemetry, setPowerMeterTelemetry] = useState<BikePowerTelemetry | null>(null);
  const [recording, setRecording] = useState(false);
  const [recordingMode, setRecordingMode] = useState<RecordingMode | null>(null);
  const [recordingFilename, setRecordingFilename] = useState('');
  const [recordedPacketCount, setRecordedPacketCount] = useState(0);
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
  const connectedAtMsRef = useRef<number | null>(null);
  const lastRxMsRef = useRef<number | null>(null);
  const channelClosedRef = useRef(false);
  const deviceConnectionStateRef = useRef<DeviceConnectionState>('disconnected');
  const pmConnectedAtMsRef = useRef<number | null>(null);
  const pmLastRxMsRef = useRef<number | null>(null);
  const pmChannelClosedRef = useRef(false);
  const pmConnectionStateRef = useRef<DeviceConnectionState>('disconnected');
  const autoReadCalDoneRef = useRef(false);
  const readingCalRef = useRef(false);
  const [productInfo, setProductInfo] = useState<ProductInfo | null>(null);
  const [manufacturerInfo, setManufacturerInfo] = useState<ManufacturerInfo | null>(null);
  const [batteryStatus, setBatteryStatus] = useState<BatteryStatus | null>(null);
  const [legacyCal, setLegacyCal] = useState<LegacyCalibrationState>({});
  const [fecSettings, setFecSettings] = useState<FecIrtSettings | null>(null);
  const [fecUserConfig, setFecUserConfig] = useState<FecUserConfig | null>(null);
  const [fecPowerAdjust, setFecPowerAdjust] = useState<FecPowerAdjustSettings | null>(null);
  const [bootDiagnostics, setBootDiagnostics] = useState<BootDiagnostics | null>(null);
  const [rebootDetectedInSession, setRebootDetectedInSession] = useState(false);
  const [packetLogs, setPacketLogs] = useState<PacketLogEntry[]>([]);
  const [logPaused, setLogPaused] = useState(false);

  // Latest metadata refs so recorder snapshots always have fresh calibration context
  const productInfoRef = useRef<ProductInfo | null>(null);
  const manufacturerInfoRef = useRef<ManufacturerInfo | null>(null);
  const batteryStatusRef = useRef<BatteryStatus | null>(null);
  const legacyCalRef = useRef<LegacyCalibrationState>({});
  const fecSettingsRef = useRef<FecIrtSettings | null>(null);
  const fecUserConfigRef = useRef<FecUserConfig | null>(null);
  const fecPowerAdjustRef = useRef<FecPowerAdjustSettings | null>(null);
  const bootDiagnosticsRef = useRef<BootDiagnostics | null>(null);

  const getSessionMetadata = useCallback(
    (): SessionMetadata => ({
      trainer: activeDeviceRef.current,
      powerMeter: powerMeterDeviceRef.current,
      productInfo: productInfoRef.current,
      manufacturerInfo: manufacturerInfoRef.current,
      batteryStatus: batteryStatusRef.current,
      fecSettings: fecSettingsRef.current,
      fecUserConfig: fecUserConfigRef.current,
      fecPowerAdjust: fecPowerAdjustRef.current,
      legacyCal: legacyCalRef.current,
      bootDiagnostics: bootDiagnosticsRef.current,
    }),
    [],
  );

  useEffect(() => {
    logPausedRef.current = logPaused;
  }, [logPaused]);

  useEffect(() => {
    scanningRef.current = scanning;
  }, [scanning]);

  useEffect(() => {
    activeDeviceRef.current = activeDevice;
  }, [activeDevice]);

  useEffect(() => {
    powerMeterDeviceRef.current = powerMeterDevice;
  }, [powerMeterDevice]);

  useEffect(() => {
    deviceConnectionStateRef.current = deviceConnectionState;
  }, [deviceConnectionState]);

  useEffect(() => {
    pmConnectionStateRef.current = powerMeterConnectionState;
  }, [powerMeterConnectionState]);

  useEffect(() => {
    productInfoRef.current = productInfo;
  }, [productInfo]);

  useEffect(() => {
    manufacturerInfoRef.current = manufacturerInfo;
  }, [manufacturerInfo]);

  useEffect(() => {
    batteryStatusRef.current = batteryStatus;
  }, [batteryStatus]);

  useEffect(() => {
    legacyCalRef.current = legacyCal;
  }, [legacyCal]);

  useEffect(() => {
    fecSettingsRef.current = fecSettings;
  }, [fecSettings]);

  useEffect(() => {
    fecUserConfigRef.current = fecUserConfig;
  }, [fecUserConfig]);

  useEffect(() => {
    fecPowerAdjustRef.current = fecPowerAdjust;
  }, [fecPowerAdjust]);

  useEffect(() => {
    bootDiagnosticsRef.current = bootDiagnostics;
  }, [bootDiagnostics]);

  // Periodically sync recorded packet count to UI without re-rendering on every ANT packet
  useEffect(() => {
    if (!recording) return;
    const timer = setInterval(() => {
      setRecordedPacketCount(recorderRef.current.count);
      const writeErr = recorderRef.current.writeError;
      if (writeErr) {
        setError(`ANT log write error: ${writeErr}`);
      }
    }, 500);
    return () => clearInterval(timer);
  }, [recording]);

  // Watchdog: mark trainer disconnected ('lost') if no ANT+ broadcasts arrive within DEVICE_RX_TIMEOUT_MS
  useEffect(() => {
    if (!activeDevice) {
      setDeviceConnectionState('disconnected');
      return;
    }

    const timer = setInterval(() => {
      const next = evaluateConnectionState({
        hasActiveDevice: Boolean(activeDeviceRef.current),
        connectedAtMs: connectedAtMsRef.current,
        lastRxMs: lastRxMsRef.current,
        channelClosed: channelClosedRef.current,
        nowMs: Date.now(),
      });
      if (next !== deviceConnectionStateRef.current) {
        deviceConnectionStateRef.current = next;
        setDeviceConnectionState(next);
        if (next === 'lost') {
          const id = activeDeviceRef.current?.deviceId || 'wildcard';
          setStatusMessage(
            `Device ${id} disconnected (no signal for ${Math.round(DEVICE_RX_TIMEOUT_MS / 1000)}s). Spin rollers to wake or reconnect.`,
          );
        }
      }
    }, 1000);

    return () => clearInterval(timer);
  }, [activeDevice]);

  // Watchdog: mark external Power Meter disconnected ('lost') if no ANT+ broadcasts arrive
  useEffect(() => {
    if (!powerMeterDevice) {
      setPowerMeterConnectionState('disconnected');
      return;
    }

    const timer = setInterval(() => {
      const next = evaluateConnectionState({
        hasActiveDevice: Boolean(powerMeterDeviceRef.current),
        connectedAtMs: pmConnectedAtMsRef.current,
        lastRxMs: pmLastRxMsRef.current,
        channelClosed: pmChannelClosedRef.current,
        nowMs: Date.now(),
      });
      if (next !== pmConnectionStateRef.current) {
        pmConnectionStateRef.current = next;
        setPowerMeterConnectionState(next);
      }
    }, 1000);

    return () => clearInterval(timer);
  }, [powerMeterDevice]);

  useEffect(() => {
    return () => {
      if (recorderRef.current.isRecording) {
        void recorderRef.current.stop().catch(() => {});
      }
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

  const handlePage = useCallback(
    (data: Uint8Array, extended?: DiscoveredAntDevice, channel = ANT_CHANNEL_TRAINER) => {
      if (extended) {
        setDiscovered((prev) => {
          const idx = prev.findIndex(
            (d) => d.deviceId === extended.deviceId && d.deviceType === extended.deviceType,
          );
          if (idx === -1) return [...prev, extended];
          const existing = prev[idx];
          let rssiDbm = existing.rssiDbm;
          if (extended.rssiDbm !== undefined) {
            rssiDbm =
              existing.rssiDbm !== undefined
                ? Math.round(existing.rssiDbm * 0.65 + extended.rssiDbm * 0.35)
                : extended.rssiDbm;
          }
          let rssiAgc = existing.rssiAgc;
          if (extended.rssiAgc !== undefined) {
            rssiAgc =
              existing.rssiAgc !== undefined
                ? Math.round((existing.rssiAgc * 0.8 + extended.rssiAgc * 0.2) * 10) / 10
                : extended.rssiAgc;
          }
          const copy = [...prev];
          copy[idx] = { ...extended, rssiDbm, rssiAgc };
          return copy;
        });
        return;
      }

      // External Bike Power meter on Channel 1
      if (channel === ANT_CHANNEL_POWER_METER) {
        if (powerMeterDeviceRef.current) {
          pmLastRxMsRef.current = Date.now();
          pmChannelClosedRef.current = false;
          if (pmConnectionStateRef.current !== 'connected') {
            pmConnectionStateRef.current = 'connected';
            setPowerMeterConnectionState('connected');
          }
        }
        const bp = decodeBikePowerData(data);
        if (bp) {
          setPowerMeterTelemetry((prev) => ({
            ...(prev ?? {}),
            ...bp,
          }));
        }
        return;
      }

      // Ignore trainer-channel pages when no roller is connected (e.g., stray broadcasts or stale packets).
      const dev = activeDeviceRef.current;
      if (!dev) return;

      // Any non-extended page on the open trainer channel proves the device is alive.
      lastRxMsRef.current = Date.now();
      channelClosedRef.current = false;
      if (deviceConnectionStateRef.current !== 'connected') {
        const wasLost = deviceConnectionStateRef.current === 'lost';
        deviceConnectionStateRef.current = 'connected';
        setDeviceConnectionState('connected');
        if (wasLost) {
          setStatusMessage(`Reconnected to device ${dev.deviceId || 'wildcard'}.`);
        }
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
        const decoded = decodeProductInfo(data);
        productInfoRef.current = decoded;
        setProductInfo(decoded);
        recorderRef.current.recordMeta(getSessionMetadata());
        return;
      }
      if (page === AntPage.MANUFACTURER_INFO) {
        const decoded = decodeManufacturerInfo(data);
        manufacturerInfoRef.current = decoded;
        setManufacturerInfo(decoded);
        recorderRef.current.recordMeta(getSessionMetadata());
        return;
      }
      if (page === AntPage.BATTERY_STATUS) {
        const decoded = decodeBatteryStatus(data);
        batteryStatusRef.current = decoded;
        setBatteryStatus(decoded);
        return;
      }
      if (page === AntPage.GET_SET_PARAM) {
        const decoded = decodeLegacyGetSetSubpage(data);
        if (Object.keys(decoded).length > 0) {
          legacyCalRef.current = { ...legacyCalRef.current, ...decoded };
          setLegacyCal(legacyCalRef.current);
          recorderRef.current.recordMeta(getSessionMetadata());
        }
        return;
      }
      if (page === AntPage.IRT_SETTINGS) {
        const decoded = decodeFecIrtSettings(data);
        fecSettingsRef.current = decoded;
        setFecSettings(decoded);
        recorderRef.current.recordMeta(getSessionMetadata());
        return;
      }
      if (page === AntPage.USER_CONFIGURATION) {
        const decoded = decodeFecUserConfig(data);
        fecUserConfigRef.current = decoded;
        setFecUserConfig(decoded);
        recorderRef.current.recordMeta(getSessionMetadata());
        return;
      }
      if (page === AntPage.IRT_POWER_ADJUST) {
        const decoded = decodeFecPowerAdjust(data);
        fecPowerAdjustRef.current = decoded;
        setFecPowerAdjust(decoded);
        recorderRef.current.recordMeta(getSessionMetadata());
        return;
      }
      if (page === AntPage.IRT_DIAGNOSTICS) {
        const decoded = decodeBootDiagnostics(data);
        const prev = bootDiagnosticsRef.current;
        const reboot = detectMidSessionReboot(prev, decoded);
        if (reboot.rebooted) {
          setRebootDetectedInSession(true);
        }
        const metaChanged =
          !prev ||
          prev.bootCount !== decoded.bootCount ||
          prev.resetReasonMask !== decoded.resetReasonMask ||
          prev.lastErrorCode !== decoded.lastErrorCode ||
          prev.lastLine !== decoded.lastLine;
        bootDiagnosticsRef.current = decoded;
        setBootDiagnostics(decoded);
        if (metaChanged) {
          recorderRef.current.recordMeta(getSessionMetadata());
        }
        return;
      }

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
    },
    [getSessionMetadata, recordRidePoint],
  );

  const buildPacketContext = useCallback((channel: number): PacketRecordContext => {
    if (channel === ANT_CHANNEL_POWER_METER) {
      const pm = powerMeterDeviceRef.current;
      return {
        source: 'power_meter',
        deviceId: pm?.deviceId,
        deviceType: pm?.deviceType ?? DeviceType.BIKE_POWER,
      };
    }
    if (channel === ANT_CHANNEL_TRAINER) {
      if (scanningRef.current) {
        return { source: 'scan' };
      }
      const dev = activeDeviceRef.current;
      return {
        source: 'trainer',
        deviceId: dev?.deviceId,
        deviceType: dev?.deviceType,
      };
    }
    return { source: 'other' };
  }, []);

  const stopRecording = useCallback(async () => {
    const rec = recorderRef.current;
    if (!rec.isRecording) return;
    setError(null);
    try {
      const res = await rec.stop();
      setRecording(false);
      setRecordingMode(null);
      setRecordedPacketCount(res.packetCount);
      if (res.mode === 'memory' && res.jsonlContent) {
        triggerJsonlDownload(res.filename, res.jsonlContent);
      }
      setStatusMessage(
        `Saved ANT+ log (${res.packetCount.toLocaleString()} packets) to ${res.filename}.`,
      );
    } catch (err) {
      setRecording(false);
      setRecordingMode(null);
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const startRecording = useCallback(
    async (preferStream = true) => {
      const rec = recorderRef.current;
      if (rec.isRecording) return;
      setError(null);
      try {
        const started = await rec.start(getSessionMetadata(), { preferStream });
        if (!started) return; // User cancelled save picker
        setRecording(true);
        setRecordingMode(rec.currentMode);
        setRecordingFilename(rec.currentFilename);
        setRecordedPacketCount(0);
        const modeLabel =
          rec.currentMode === 'stream' ? 'streaming to' : 'buffering for download as';
        setStatusMessage(`Recording ANT+ log (${modeLabel} ${rec.currentFilename}).`);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [getSessionMetadata],
  );

  const clearRollerData = useCallback(() => {
    latestExtraRef.current = null;
    setExtraInfo(null);
    latestTelemetryRef.current = {};
    setTelemetry({});
    productInfoRef.current = null;
    setProductInfo(null);
    manufacturerInfoRef.current = null;
    setManufacturerInfo(null);
    batteryStatusRef.current = null;
    setBatteryStatus(null);
    legacyCalRef.current = {};
    setLegacyCal({});
    fecSettingsRef.current = null;
    setFecSettings(null);
    fecUserConfigRef.current = null;
    setFecUserConfig(null);
    fecPowerAdjustRef.current = null;
    setFecPowerAdjust(null);
    bootDiagnosticsRef.current = null;
    setBootDiagnostics(null);
    setRebootDetectedInSession(false);
  }, []);

  const connectStick = useCallback(async () => {
    setError(null);
    setBusy(true);
    try {
      const stick = new WebUsbAntStick();
      stick.onPage = handlePage;
      stick.onPacketLog = (entry) => {
        if (recorderRef.current.isRecording) {
          recorderRef.current.recordPacket(entry, buildPacketContext(entry.channel));
        }
        if (logPausedRef.current) return;
        setPacketLogs((prev) => {
          const next = [entry, ...prev];
          return next.length > MAX_LOG_ENTRIES ? next.slice(0, MAX_LOG_ENTRIES) : next;
        });
      };
      stick.onChannelEvent = (eventCode, channel) => {
        const isTimeoutOrClose =
          eventCode === AntEventCode.EVENT_CHANNEL_CLOSED ||
          eventCode === AntEventCode.EVENT_RX_SEARCH_TIMEOUT;
        if (!isTimeoutOrClose) return;

        if (channel === ANT_CHANNEL_POWER_METER) {
          if (!powerMeterDeviceRef.current) return;
          pmChannelClosedRef.current = true;
          if (pmConnectionStateRef.current !== 'lost') {
            pmConnectionStateRef.current = 'lost';
            setPowerMeterConnectionState('lost');
          }
          return;
        }

        if (channel === ANT_CHANNEL_TRAINER) {
          if (!activeDeviceRef.current) return;
          channelClosedRef.current = true;
          if (deviceConnectionStateRef.current !== 'lost') {
            deviceConnectionStateRef.current = 'lost';
            setDeviceConnectionState('lost');
            const id = activeDeviceRef.current.deviceId || 'wildcard';
            setStatusMessage(`Device ${id} disconnected (ANT+ channel timed out).`);
          }
        }
      };
      stick.onDisconnect = (reason) => {
        setStickConnected(false);
        setScanning(false);
        scanningRef.current = false;
        setDiscovered([]);
        activeDeviceRef.current = null;
        setActiveDevice(null);
        connectedAtMsRef.current = null;
        lastRxMsRef.current = null;
        channelClosedRef.current = false;
        autoReadCalDoneRef.current = false;
        deviceConnectionStateRef.current = 'disconnected';
        setDeviceConnectionState('disconnected');
        powerMeterDeviceRef.current = null;
        setPowerMeterDevice(null);
        pmConnectedAtMsRef.current = null;
        pmLastRxMsRef.current = null;
        pmChannelClosedRef.current = false;
        pmConnectionStateRef.current = 'disconnected';
        setPowerMeterConnectionState('disconnected');
        setPowerMeterTelemetry(null);
        clearRollerData();
        setStatusMessage(`USB stick disconnected${reason ? `: ${reason}` : ''}`);
      };

      await stick.requestAndOpen();
      stickRef.current = stick;
      setStickConnected(true);
      setStickName(stick.productName);
      clearRollerData();
      setDiscovered([]);
      await stick.startScan();
      scanningRef.current = true;
      setScanning(true);
      setStatusMessage(
        `Connected to ${stick.productName}. Scanning for ANT+ devices… spin rollers or pedals to wake if asleep.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [buildPacketContext, clearRollerData, handlePage]);

  const disconnectStick = useCallback(async () => {
    setBusy(true);
    try {
      if (recorderRef.current.isRecording) {
        await stopRecording();
      }
      await stickRef.current?.close();
      stickRef.current = null;
      setStickConnected(false);
      setScanning(false);
      scanningRef.current = false;
      setDiscovered([]);
      activeDeviceRef.current = null;
      setActiveDevice(null);
      connectedAtMsRef.current = null;
      lastRxMsRef.current = null;
      channelClosedRef.current = false;
      autoReadCalDoneRef.current = false;
      deviceConnectionStateRef.current = 'disconnected';
      setDeviceConnectionState('disconnected');
      powerMeterDeviceRef.current = null;
      setPowerMeterDevice(null);
      pmConnectedAtMsRef.current = null;
      pmLastRxMsRef.current = null;
      pmChannelClosedRef.current = false;
      pmConnectionStateRef.current = 'disconnected';
      setPowerMeterConnectionState('disconnected');
      setPowerMeterTelemetry(null);
      clearRollerData();
      setStatusMessage('Disconnected.');
    } finally {
      setBusy(false);
    }
  }, [clearRollerData, stopRecording]);

  const startScan = useCallback(async () => {
    const stick = stickRef.current;
    if (!stick) return;
    setError(null);
    setBusy(true);
    try {
      activeDeviceRef.current = null;
      setActiveDevice(null);
      connectedAtMsRef.current = null;
      lastRxMsRef.current = null;
      channelClosedRef.current = false;
      autoReadCalDoneRef.current = false;
      deviceConnectionStateRef.current = 'disconnected';
      setDeviceConnectionState('disconnected');
      powerMeterDeviceRef.current = null;
      setPowerMeterDevice(null);
      pmConnectedAtMsRef.current = null;
      pmLastRxMsRef.current = null;
      pmChannelClosedRef.current = false;
      pmConnectionStateRef.current = 'disconnected';
      setPowerMeterConnectionState('disconnected');
      setPowerMeterTelemetry(null);
      clearRollerData();
      setDiscovered([]);
      await stick.startScan();
      scanningRef.current = true;
      setScanning(true);
      setStatusMessage('Scanning for ANT+ devices… spin rollers or pedals to wake if asleep.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [clearRollerData]);

  const stopScan = useCallback(async () => {
    const stick = stickRef.current;
    if (!stick) return;
    await stick.closeChannel(ANT_CHANNEL_TRAINER);
    scanningRef.current = false;
    setScanning(false);
    setStatusMessage('Scan stopped.');
  }, []);

  const disconnectDevice = useCallback(async () => {
    const stick = stickRef.current;
    if (!stick) return;
    setBusy(true);
    try {
      activeDeviceRef.current = null;
      connectedAtMsRef.current = null;
      lastRxMsRef.current = null;
      channelClosedRef.current = false;
      autoReadCalDoneRef.current = false;
      deviceConnectionStateRef.current = 'disconnected';
      setDeviceConnectionState('disconnected');
      await stick.closeChannel(ANT_CHANNEL_TRAINER);
      setActiveDevice(null);
      clearRollerData();
      setStatusMessage('Disconnected from roller. Ready to scan or connect.');
    } finally {
      setBusy(false);
    }
  }, [clearRollerData]);

  const connectDevice = useCallback(
    async (deviceId: number, deviceType: number) => {
      const stick = stickRef.current;
      if (!stick) return;
      setError(null);
      setBusy(true);
      try {
        scanningRef.current = false;
        setScanning(false);
        setExtraInfo(null);
        latestExtraRef.current = null;
        latestTelemetryRef.current = {};
        setTelemetry({});
        resetRide();
        productInfoRef.current = null;
        manufacturerInfoRef.current = null;
        batteryStatusRef.current = null;
        legacyCalRef.current = {};
        fecSettingsRef.current = null;
        fecUserConfigRef.current = null;
        fecPowerAdjustRef.current = null;
        bootDiagnosticsRef.current = null;
        setProductInfo(null);
        setManufacturerInfo(null);
        setBatteryStatus(null);
        setLegacyCal({});
        setFecSettings(null);
        setFecUserConfig(null);
        setFecPowerAdjust(null);
        setBootDiagnostics(null);
        setRebootDetectedInSession(false);

        const period =
          deviceType === DeviceType.BIKE_POWER ? ChannelPeriod.BIKE_POWER : ChannelPeriod.FEC;
        activeDeviceRef.current = null;
        connectedAtMsRef.current = null;
        lastRxMsRef.current = null;
        channelClosedRef.current = false;
        autoReadCalDoneRef.current = false;
        await stick.openChannel(deviceId, deviceType, period, ANT_CHANNEL_TRAINER);
        const dev = { deviceId, deviceType };
        activeDeviceRef.current = dev;
        connectedAtMsRef.current = Date.now();
        deviceConnectionStateRef.current = 'searching';
        setActiveDevice(dev);
        setDeviceConnectionState('searching');
        recorderRef.current.recordMeta(getSessionMetadata());
        const label = deviceType === DeviceType.FEC ? 'FE-C (0x11)' : 'Bike Power (0x0B)';
        setStatusMessage(`Searching for device ${deviceId || 'wildcard'} via ${label}…`);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    },
    [getSessionMetadata, resetRide],
  );

  const connectPowerMeter = useCallback(
    async (deviceId: number) => {
      const stick = stickRef.current;
      if (!stick) return;
      setError(null);
      setBusy(true);
      try {
        if (scanningRef.current) {
          await stick.closeChannel(ANT_CHANNEL_TRAINER);
          scanningRef.current = false;
          setScanning(false);
        }
        powerMeterDeviceRef.current = null;
        pmConnectedAtMsRef.current = null;
        pmLastRxMsRef.current = null;
        pmChannelClosedRef.current = false;
        setPowerMeterTelemetry(null);

        await stick.openChannel(
          deviceId,
          DeviceType.BIKE_POWER,
          ChannelPeriod.BIKE_POWER,
          ANT_CHANNEL_POWER_METER,
        );
        const pmDev: ActiveDevice = { deviceId, deviceType: DeviceType.BIKE_POWER };
        powerMeterDeviceRef.current = pmDev;
        pmConnectedAtMsRef.current = Date.now();
        pmConnectionStateRef.current = 'searching';
        setPowerMeterDevice(pmDev);
        setPowerMeterConnectionState('searching');
        recorderRef.current.recordMeta(getSessionMetadata());
        setStatusMessage(
          `Searching for Power Meter ${deviceId || 'wildcard'} on ANT+ Ch 1…`,
        );
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    },
    [getSessionMetadata],
  );

  const disconnectPowerMeter = useCallback(async () => {
    const stick = stickRef.current;
    if (!stick) return;
    setBusy(true);
    try {
      powerMeterDeviceRef.current = null;
      pmConnectedAtMsRef.current = null;
      pmLastRxMsRef.current = null;
      pmChannelClosedRef.current = false;
      pmConnectionStateRef.current = 'disconnected';
      await stick.closeChannel(ANT_CHANNEL_POWER_METER);
      setPowerMeterDevice(null);
      setPowerMeterConnectionState('disconnected');
      setPowerMeterTelemetry(null);
      recorderRef.current.recordMeta(getSessionMetadata());
      setStatusMessage('Disconnected from Power Meter.');
    } finally {
      setBusy(false);
    }
  }, [getSessionMetadata]);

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
    if (!stick || !dev || readingCalRef.current) return;

    readingCalRef.current = true;
    setError(null);
    setBusy(true);
    legacyCalRef.current = {};
    fecSettingsRef.current = null;
    fecUserConfigRef.current = null;
    fecPowerAdjustRef.current = null;
    setLegacyCal({});
    setFecSettings(null);
    setFecUserConfig(null);
    setFecPowerAdjust(null);
    setStatusMessage('Reading firmware info & calibration…');

    const tryReq = async (payload: Uint8Array, note: string) => {
      if (activeDeviceRef.current !== dev || !stickRef.current?.isConnected) return;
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
        await tryReq(encodeRequestDataPage(AntPage.IRT_DIAGNOSTICS), 'Req 0xF4 Diagnostics');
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
      if (activeDeviceRef.current === dev) {
        setStatusMessage('Finished calibration readout.');
      }
    } finally {
      readingCalRef.current = false;
      setBusy(false);
    }
  }, []);

  // Automatically read firmware info & calibration once a connected roller begins broadcasting
  useEffect(() => {
    if (!activeDevice || deviceConnectionState !== 'connected' || autoReadCalDoneRef.current) {
      return;
    }
    const timer = setTimeout(() => {
      if (
        !autoReadCalDoneRef.current &&
        activeDeviceRef.current &&
        deviceConnectionStateRef.current === 'connected'
      ) {
        autoReadCalDoneRef.current = true;
        void readAllCalibration();
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [activeDevice, deviceConnectionState, readAllCalibration]);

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

  const recordMarker = useCallback((label: string, details?: Record<string, unknown>) => {
    recorderRef.current.recordMarker(label, details);
  }, []);

  return {
    webUsbSupported,
    fileSystemSaveSupported,
    stickConnected,
    stickName,
    scanning,
    discovered,
    activeDevice,
    deviceConnectionState,
    powerMeterDevice,
    powerMeterConnectionState,
    powerMeterTelemetry,
    recording,
    recordingMode,
    recordingFilename,
    recordedPacketCount,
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
    bootDiagnostics,
    rebootDetectedInSession,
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
    connectPowerMeter,
    disconnectPowerMeter,
    startRecording,
    stopRecording,
    recordMarker,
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

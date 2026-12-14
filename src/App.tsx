import { useEffect, useRef, useState } from 'react';
import { formatHex } from './ant/framer';
import {
  AntPage,
  DeviceType,
  RESISTANCE_MODE_LABELS,
  SERVO_LIMITS,
  SettingsBit,
} from './ant/irtProtocol';
import { ANT_CHANNEL_POWER_METER } from './ant/webusbAnt';
import {
  buildSettingsBackup,
  formatBackupSummary,
  parseSettingsBackup,
} from './ant/settingsBackup';
import { DfuPackage, parseDfuFile } from './dfu/dfuPackage';
import {
  downloadGithubDfuAsset,
  fetchGithubDfuReleases,
  formatBytes,
  GithubAssetCorsError,
  GithubDfuRelease,
  IRT_GITHUB_SLUG,
  IRT_RELEASES_PAGE_URL,
} from './dfu/githubReleases';
import {
  DfuProgress,
  flashNordicLegacyDfu,
  isWebBluetoothSupported,
} from './dfu/nordicLegacyDfu';
import { CalibrationLabView } from './components/CalibrationLabView';
import { RideView } from './components/RideView';
import { useAntDevice } from './hooks/useAntDevice';
import { useWakeLock } from './hooks/useWakeLock';

const DEVICE_TYPE_LABELS: Record<number, string> = {
  [DeviceType.BIKE_POWER]: 'Bike Power (0x0B)',
  [DeviceType.CONTROLS]: 'Controls (0x10)',
  [DeviceType.FEC]: 'FE-C Trainer (0x11)',
  [DeviceType.HEART_RATE]: 'Heart Rate (0x78)',
};

const SETTINGS_OPTIONS = [
  { bit: SettingsBit.ACCELEROMETER_SLEEP, label: 'Accel Sleep' },
  { bit: SettingsBit.BLUETOOTH_ENABLED, label: 'Bluetooth LE' },
  { bit: SettingsBit.ANT_REMOTE_ENABLED, label: 'ANT Remote' },
  { bit: SettingsBit.ANT_BIKE_POWER_ENABLED, label: 'ANT Bike Power' },
  { bit: SettingsBit.ANT_FEC_ENABLED, label: 'ANT FE-C' },
  { bit: SettingsBit.ANT_EXTRA_INFO_ENABLED, label: 'Extra Info Page' },
  { bit: SettingsBit.ANT_BIKE_SPEED_ENABLED, label: 'ANT Bike Speed' },
];

export function App() {
  const ant = useAntDevice();
  const [activeTab, setActiveTab] = useState<'bench' | 'ride' | 'calibration'>('bench');
  const wakeLock = useWakeLock(activeTab === 'ride' || activeTab === 'calibration');

  // Manual connect fields
  const [manualId, setManualId] = useState('0');
  const [manualType, setManualType] = useState<number>(DeviceType.BIKE_POWER);
  const [manualPmId, setManualPmId] = useState('0');
  const [showAllDevices, setShowAllDevices] = useState(false);

  // Servo & trainer mode controls
  const [trainerMode, setTrainerMode] = useState<'servo' | 'erg' | 'resistance' | 'grade'>('servo');
  const [servoInput, setServoInput] = useState<number>(SERVO_LIMITS.PARKED_OFF);
  const [resInput, setResInput] = useState('25');
  const [powerInput, setPowerInput] = useState('200');
  const [gradeInput, setGradeInput] = useState('3.0');

  // Legacy calibration form fields
  const [crrSlope, setCrrSlope] = useState('');
  const [crrIntercept, setCrrIntercept] = useState('');
  const [weightKg, setWeightKg] = useState('');
  const [wheelMm, setWheelMm] = useState('');
  const [servoOffset, setServoOffset] = useState('');
  const [dragVal, setDragVal] = useState('');
  const [rrVal, setRrVal] = useState('');
  const [gapOffset, setGapOffset] = useState('');
  const [settingsFlags, setSettingsFlags] = useState(0);
  const [persistSettings, setPersistSettings] = useState(true);

  // FE-C user config & power meter pairing (0xF3) fields
  const [fecBikeWeight, setFecBikeWeight] = useState('9.0');
  const [pmMode, setPmMode] = useState<'auto' | 'specific' | 'disabled'>('disabled');
  const [pmIdInput, setPmIdInput] = useState('0');
  const [pmAdjustSec, setPmAdjustSec] = useState('5');
  const [pmAverageSec, setPmAverageSec] = useState('5');
  const [pmSmoothing, setPmSmoothing] = useState('0');
  const [pmMinSpeed, setPmMinSpeed] = useState('0');

  // Log filter
  const [logFilter, setLogFilter] = useState<'all' | 'tx' | 'irt' | 'pm'>('all');
  const restoreInputRef = useRef<HTMLInputElement | null>(null);

  // BLE DFU firmware update state (bootloader v1.3+ custom Inside Ride UUID)
  const [dfuSource, setDfuSource] = useState<'local' | 'github'>('local');
  const [dfuPackage, setDfuPackage] = useState<DfuPackage | null>(null);
  const [dfuFlashing, setDfuFlashing] = useState(false);
  const [dfuProgress, setDfuProgress] = useState<DfuProgress | null>(null);
  const [dfuError, setDfuError] = useState<string | null>(null);
  const [dfuFallbackUrl, setDfuFallbackUrl] = useState<string | null>(null);
  const [ghReleases, setGhReleases] = useState<GithubDfuRelease[]>([]);
  const [ghReleasesLoaded, setGhReleasesLoaded] = useState(false);
  const [ghLoadingList, setGhLoadingList] = useState(false);
  const [ghDownloading, setGhDownloading] = useState(false);
  const [ghWarning, setGhWarning] = useState<string | null>(null);
  const [selectedReleaseTag, setSelectedReleaseTag] = useState('');
  const [selectedAssetName, setSelectedAssetName] = useState('');
  const webBleSupported = isWebBluetoothSupported();

  const selectedGhRelease =
    ghReleases.find((r) => r.tagName === selectedReleaseTag) ?? ghReleases[0] ?? null;
  const selectedGhAsset =
    selectedGhRelease?.assets.find((a) => a.name === selectedAssetName) ??
    selectedGhRelease?.assets[0] ??
    null;

  const loadGithubReleases = async () => {
    setGhLoadingList(true);
    setDfuError(null);
    setDfuFallbackUrl(null);
    setGhWarning(null);
    try {
      const result = await fetchGithubDfuReleases();
      setGhReleases(result.releases);
      setGhReleasesLoaded(true);
      if (result.warning) setGhWarning(result.warning);
      if (result.releases.length > 0) {
        const firstRel = result.releases[0];
        setSelectedReleaseTag((prev) =>
          result.releases.some((r) => r.tagName === prev) ? prev : firstRel.tagName,
        );
        setSelectedAssetName((prev) => {
          const activeRel = result.releases.find((r) => r.tagName === selectedReleaseTag) ?? firstRel;
          return activeRel.assets.some((a) => a.name === prev)
            ? prev
            : (activeRel.assets[0]?.name ?? '');
        });
      }
    } catch (err) {
      setGhReleasesLoaded(true);
      setDfuError(err instanceof Error ? err.message : String(err));
    } finally {
      setGhLoadingList(false);
    }
  };

  useEffect(() => {
    if (dfuSource === 'github' && !ghReleasesLoaded && !ghLoadingList) {
      void loadGithubReleases();
    }
  }, [dfuSource, ghReleasesLoaded, ghLoadingList]);

  const handleLoadGithubAsset = async () => {
    if (!selectedGhRelease || !selectedGhAsset) return;
    setDfuError(null);
    setDfuFallbackUrl(null);
    setDfuProgress(null);
    setGhDownloading(true);
    try {
      const parsed = await downloadGithubDfuAsset(selectedGhRelease, selectedGhAsset);
      setDfuPackage(parsed);
    } catch (err) {
      setDfuPackage(null);
      if (err instanceof GithubAssetCorsError) {
        setDfuFallbackUrl(err.browserDownloadUrl);
      }
      setDfuError(err instanceof Error ? err.message : String(err));
    } finally {
      setGhDownloading(false);
    }
  };

  const handleDfuFileChange = async (file: File | null) => {
    setDfuError(null);
    setDfuFallbackUrl(null);
    setDfuProgress(null);
    if (!file) {
      setDfuPackage(null);
      return;
    }
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      const parsed = parseDfuFile(file.name, buf);
      setDfuPackage(parsed);
    } catch (err) {
      setDfuPackage(null);
      setDfuError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleFlashDfu = async () => {
    if (!dfuPackage) return;
    setDfuError(null);
    setDfuFlashing(true);
    try {
      await flashNordicLegacyDfu(dfuPackage, setDfuProgress);
    } catch (err) {
      setDfuError(err instanceof Error ? err.message : String(err));
    } finally {
      setDfuFlashing(false);
    }
  };

  // Sync calibration inputs when device responds
  useEffect(() => {
    if (ant.legacyCal.crrSlope !== undefined) setCrrSlope(String(ant.legacyCal.crrSlope));
    if (ant.legacyCal.crrIntercept !== undefined) setCrrIntercept(String(ant.legacyCal.crrIntercept));
    if (ant.legacyCal.totalWeightKg !== undefined) setWeightKg(ant.legacyCal.totalWeightKg.toFixed(2));
    if (ant.legacyCal.wheelSizeMm !== undefined) setWheelMm(String(ant.legacyCal.wheelSizeMm));
    if (ant.legacyCal.servoOffset !== undefined) setServoOffset(String(ant.legacyCal.servoOffset));
    if (ant.legacyCal.drag !== undefined) setDragVal(String(Number(ant.legacyCal.drag.toFixed(6))));
    if (ant.legacyCal.rr !== undefined) setRrVal(String(Number(ant.legacyCal.rr.toFixed(6))));
    if (ant.legacyCal.gapOffset !== undefined) setGapOffset(ant.legacyCal.gapOffset.toFixed(2));
    if (ant.legacyCal.settingsFlags !== undefined) setSettingsFlags(ant.legacyCal.settingsFlags);
  }, [ant.legacyCal]);

  useEffect(() => {
    if (ant.fecSettings) {
      setDragVal(String(ant.fecSettings.drag));
      setRrVal(String(ant.fecSettings.rr));
      setServoOffset(String(ant.fecSettings.servoOffset));
      setSettingsFlags(ant.fecSettings.settingsFlags);
    }
  }, [ant.fecSettings]);

  useEffect(() => {
    if (ant.fecUserConfig) {
      setWeightKg(ant.fecUserConfig.userWeightKg.toFixed(2));
      setFecBikeWeight(ant.fecUserConfig.bikeWeightKg.toFixed(2));
    }
  }, [ant.fecUserConfig]);

  useEffect(() => {
    if (ant.fecPowerAdjust) {
      const id = ant.fecPowerAdjust.powerMeterId;
      if (id === 0) {
        setPmMode('auto');
      } else if (id === 0xffff) {
        setPmMode('disabled');
      } else {
        setPmMode('specific');
        setPmIdInput(String(id));
      }
      setPmAdjustSec(String(ant.fecPowerAdjust.adjustSeconds));
      setPmAverageSec(String(ant.fecPowerAdjust.averageSeconds));
      setPmSmoothing(String(ant.fecPowerAdjust.servoSmoothingSteps));
      setPmMinSpeed(String(ant.fecPowerAdjust.minAdjustSpeedMps));
    }
  }, [ant.fecPowerAdjust]);

  const isFec = ant.activeDevice?.deviceType === DeviceType.FEC;

  const hasSettingsToBackup = Boolean(
    ant.activeDevice &&
      (isFec
        ? ant.fecSettings || ant.fecUserConfig || ant.fecPowerAdjust
        : Object.keys(ant.legacyCal).length > 0),
  );

  const handleBackupSettings = () => {
    if (!ant.activeDevice) return;
    const backup = buildSettingsBackup({
      deviceId: ant.activeDevice.deviceId,
      deviceType: ant.activeDevice.deviceType,
      productInfo: ant.productInfo,
      manufacturerInfo: ant.manufacturerInfo,
      fecSettings: ant.fecSettings,
      fecUserConfig: ant.fecUserConfig,
      fecPowerAdjust: ant.fecPowerAdjust,
      legacyCal: ant.legacyCal,
    });
    const json = JSON.stringify(backup, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const dateTag = new Date().toISOString().slice(0, 10);
    const a = document.createElement('a');
    a.href = url;
    a.download = `irt-settings-${ant.activeDevice.deviceId || 'device'}-${dateTag}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleRestoreFile = async (file: File | null) => {
    if (!file) return;
    try {
      const text = await file.text();
      const backup = parseSettingsBackup(text);
      const summary = formatBackupSummary(backup);
      const ok = window.confirm(
        `Restore these settings to the connected roller?${persistSettings ? ' (Will persist to flash)' : ' (RAM only — Persist to Flash is unchecked)'}\n\n${summary}`,
      );
      if (ok) {
        await ant.restoreSettingsBackup(backup, persistSettings);
      }
    } catch (err) {
      window.alert(err instanceof Error ? err.message : String(err));
    } finally {
      if (restoreInputRef.current) restoreInputRef.current.value = '';
    }
  };

  const visibleDevices = ant.discovered.filter((d) =>
    showAllDevices
      ? true
      : d.deviceType === DeviceType.FEC || d.deviceType === DeviceType.BIKE_POWER,
  );

  // Include activeDevice and powerMeterDevice in the Scan & Connect list even if connected manually
  const listedDevices = (() => {
    const extra: typeof visibleDevices = [];
    const hasEntry = (id: number, type: number) =>
      visibleDevices.some((d) => d.deviceId === id && d.deviceType === type) ||
      extra.some((d) => d.deviceId === id && d.deviceType === type);

    if (ant.activeDevice && !hasEntry(ant.activeDevice.deviceId, ant.activeDevice.deviceType)) {
      extra.push({
        deviceId: ant.activeDevice.deviceId,
        deviceType: ant.activeDevice.deviceType,
        transmissionType: 0,
        lastSeenMs: 0,
      });
    }
    if (
      ant.powerMeterDevice &&
      !hasEntry(ant.powerMeterDevice.deviceId, ant.powerMeterDevice.deviceType)
    ) {
      extra.push({
        deviceId: ant.powerMeterDevice.deviceId,
        deviceType: ant.powerMeterDevice.deviceType,
        transmissionType: 0,
        lastSeenMs: 0,
      });
    }
    return [...extra, ...visibleDevices];
  })();

  const devicePillClass =
    ant.deviceConnectionState === 'connected'
      ? 'ok'
      : ant.deviceConnectionState === 'searching'
        ? 'warn'
        : 'danger';

  const devicePillStatus =
    ant.deviceConnectionState === 'connected'
      ? ''
      : ant.deviceConnectionState === 'searching'
        ? ' · Searching…'
        : ' · Disconnected';

  const pmPillClass =
    ant.powerMeterConnectionState === 'connected'
      ? 'ok'
      : ant.powerMeterConnectionState === 'searching'
        ? 'warn'
        : 'danger';

  const visibleLogs = ant.packetLogs.filter((entry) => {
    if (logFilter === 'tx') return entry.direction === 'TX';
    if (logFilter === 'pm') return entry.channel === ANT_CHANNEL_POWER_METER;
    if (logFilter === 'irt') {
      return (
        entry.channel !== ANT_CHANNEL_POWER_METER &&
        (entry.direction === 'TX' ||
          entry.page === AntPage.IRT_EXTRA_INFO ||
          entry.page === AntPage.IRT_EXTRA_INFO_LEGACY ||
          entry.page === AntPage.GET_SET_PARAM ||
          entry.page === AntPage.IRT_SETTINGS ||
          entry.page === AntPage.PRODUCT_INFO ||
          entry.page === AntPage.MANUFACTURER_INFO ||
          entry.page === AntPage.BATTERY_STATUS)
      );
    }
    return true;
  });

  const toggleSettingBit = (bit: number) => {
    setSettingsFlags((prev) => prev ^ bit);
  };

  return (
    <div className="app">
      <header className="header">
        <div className="header-title">
          <h1>Inside Ride ANT+ Bench</h1>
          <span className={`pill ${ant.stickConnected ? 'ok' : ''}`}>
            {ant.stickConnected ? `USB: ${ant.stickName}` : 'USB: Disconnected'}
          </span>
          {ant.activeDevice && (
            <span className={`pill ${devicePillClass}`}>
              Roller {ant.activeDevice.deviceId || 'Wildcard'} ·{' '}
              {DEVICE_TYPE_LABELS[ant.activeDevice.deviceType] ??
                `0x${ant.activeDevice.deviceType.toString(16)}`}
              {devicePillStatus}
            </span>
          )}
          {ant.powerMeterDevice && (
            <span className={`pill ${pmPillClass}`}>
              PM {ant.powerMeterDevice.deviceId || 'Wildcard'}
              {ant.powerMeterConnectionState === 'connected' &&
              ant.powerMeterTelemetry?.instantPowerW !== undefined
                ? ` · ${ant.powerMeterTelemetry.instantPowerW} W`
                : ant.powerMeterConnectionState === 'searching'
                  ? ' · Searching…'
                  : ant.powerMeterConnectionState === 'lost'
                    ? ' · No signal'
                    : ''}
            </span>
          )}
        </div>
        <div className="row">
          {ant.stickConnected &&
            (!ant.recording ? (
              <button
                className="btn sm"
                onClick={() => void ant.startRecording(true)}
                title={
                  ant.fileSystemSaveSupported
                    ? 'Stream all ANT+ messages to a .jsonl file on disk'
                    : 'Record all ANT+ messages and download as .jsonl when stopped'
                }
              >
                ● Record ANT Log
              </button>
            ) : (
              <button
                className="btn danger sm"
                onClick={() => void ant.stopRecording()}
                title={`Recording to ${ant.recordingFilename}`}
              >
                ■ Stop Rec ({ant.recordedPacketCount.toLocaleString()})
              </button>
            ))}
          {!ant.stickConnected ? (
            <button
              className="btn primary"
              onClick={() => void ant.connectStick()}
              disabled={!ant.webUsbSupported || ant.busy}
            >
              Connect ANT+ Stick
            </button>
          ) : (
            <button
              className="btn danger"
              onClick={() => void ant.disconnectStick()}
              disabled={ant.busy}
            >
              Disconnect USB
            </button>
          )}
        </div>
      </header>

      {!ant.webUsbSupported && (
        <div className="banner error">
          WebUSB is unavailable in this browser. Open this PWA in Chrome, Chromium, Edge, or Brave
          (desktop or Android with USB-C OTG).
        </div>
      )}

      {ant.error && <div className="banner error">{ant.error}</div>}
      <div className="banner">{ant.statusMessage}</div>

      <nav className="tab-bar" role="tablist">
        <button
          role="tab"
          aria-selected={activeTab === 'ride'}
          className={`tab-btn ${activeTab === 'ride' ? 'active' : ''}`}
          onClick={() => setActiveTab('ride')}
        >
          Live Ride
        </button>
        <button
          role="tab"
          aria-selected={activeTab === 'calibration'}
          className={`tab-btn ${activeTab === 'calibration' ? 'active' : ''}`}
          onClick={() => setActiveTab('calibration')}
        >
          Calibration Lab
        </button>
        <button
          role="tab"
          aria-selected={activeTab === 'bench'}
          className={`tab-btn ${activeTab === 'bench' ? 'active' : ''}`}
          onClick={() => setActiveTab('bench')}
        >
          Bench &amp; Settings
        </button>
      </nav>

      {activeTab === 'calibration' ? (
        <CalibrationLabView
          activeDevice={ant.activeDevice}
          connectionState={ant.deviceConnectionState}
          powerMeterDevice={ant.powerMeterDevice}
          powerMeterConnectionState={ant.powerMeterConnectionState}
          powerMeterTelemetry={ant.powerMeterTelemetry}
          busy={ant.busy}
          screenAwake={wakeLock.active}
          recording={ant.recording}
          extraInfo={ant.extraInfo}
          telemetry={ant.telemetry}
          onMoveServo={async (pos) => {
            setTrainerMode('servo');
            setServoInput(pos);
            await ant.moveServo(pos);
          }}
          onRecordMarker={ant.recordMarker}
        />
      ) : activeTab === 'ride' ? (
        <RideView
          activeDevice={ant.activeDevice}
          connectionState={ant.deviceConnectionState}
          powerMeterDevice={ant.powerMeterDevice}
          powerMeterConnectionState={ant.powerMeterConnectionState}
          powerMeterTelemetry={ant.powerMeterTelemetry}
          busy={ant.busy}
          screenAwake={wakeLock.active}
          extraInfo={ant.extraInfo}
          telemetry={ant.telemetry}
          rideSamples={ant.rideSamples}
          rideStats={ant.rideStats}
          trainerMode={trainerMode}
          ergWatts={Number(powerInput) || 0}
          gradePct={Number(gradeInput) || 0}
          basicPct={Number(resInput) || 0}
          onErgWattsChange={(w) => setPowerInput(String(w))}
          onGradePctChange={(g) => setGradeInput(String(g))}
          onBasicPctChange={(p) => setResInput(String(p))}
          onResetRide={ant.resetRide}
          onSetTargetPower={async (w) => {
            setTrainerMode('erg');
            setPowerInput(String(w));
            await ant.setTargetPower(w);
          }}
          onSetTrackResistance={async (g) => {
            setTrainerMode('grade');
            setGradeInput(String(g));
            await ant.setTrackResistance(g);
          }}
          onSetBasicResistance={async (p) => {
            setTrainerMode('resistance');
            setResInput(String(p));
            await ant.setBasicResistance(p);
          }}
          onMoveServo={async (pos) => {
            setTrainerMode('servo');
            setServoInput(pos);
            await ant.moveServo(pos);
          }}
        />
      ) : (
      <div className="grid">
        {/* Scanner & Connection */}
        <section className="card">
          <div className="card-header">
            <h2>1. Scan &amp; Connect</h2>
            <div className="row">
              <label className="checkbox-item">
                <input
                  type="checkbox"
                  checked={showAllDevices}
                  onChange={(e) => setShowAllDevices(e.target.checked)}
                />
                Show all ANT+
              </label>
              {!ant.scanning ? (
                <button
                  className="btn primary sm"
                  onClick={() => void ant.startScan()}
                  disabled={!ant.stickConnected || ant.busy}
                >
                  Scan
                </button>
              ) : (
                <button className="btn sm" onClick={() => void ant.stopScan()}>
                  Stop Scan
                </button>
              )}
            </div>
          </div>

          <div className="device-list">
            {listedDevices.length === 0 ? (
              <div className="muted">
                {ant.scanning
                  ? 'Listening for ANT+ broadcasts…'
                  : 'Click Scan to discover nearby rollers, or connect manually below.'}
              </div>
            ) : (
              listedDevices.map((d) => {
                const isSelectedRoller =
                  ant.activeDevice?.deviceId === d.deviceId &&
                  ant.activeDevice?.deviceType === d.deviceType;
                const isSelectedPm =
                  ant.powerMeterDevice?.deviceId === d.deviceId &&
                  ant.powerMeterDevice?.deviceType === d.deviceType;
                const borderColor = isSelectedRoller
                  ? ant.deviceConnectionState === 'connected'
                    ? 'rgba(34, 197, 94, 0.5)'
                    : ant.deviceConnectionState === 'searching'
                      ? 'rgba(245, 158, 11, 0.5)'
                      : 'rgba(239, 68, 68, 0.55)'
                  : isSelectedPm
                    ? ant.powerMeterConnectionState === 'connected'
                      ? 'rgba(192, 132, 252, 0.55)'
                      : ant.powerMeterConnectionState === 'searching'
                        ? 'rgba(245, 158, 11, 0.5)'
                        : 'rgba(239, 68, 68, 0.55)'
                    : undefined;
                return (
                  <div
                    className="device-item"
                    key={`${d.deviceId}-${d.deviceType}`}
                    style={borderColor ? { borderColor } : undefined}
                  >
                    <div>
                      <strong>ID {d.deviceId || 'Wildcard'}</strong>{' '}
                      <span className="muted">
                        {DEVICE_TYPE_LABELS[d.deviceType] ?? `0x${d.deviceType.toString(16)}`}
                      </span>
                    </div>
                    {isSelectedRoller ? (
                      <div className="row">
                        {ant.deviceConnectionState === 'connected' && (
                          <span className="pill ok">Roller Connected</span>
                        )}
                        {ant.deviceConnectionState === 'searching' && (
                          <span className="pill warn">Searching…</span>
                        )}
                        {ant.deviceConnectionState === 'lost' && (
                          <>
                            <span className="pill danger">Disconnected (No signal)</span>
                            <button
                              className="btn primary sm"
                              onClick={() => void ant.connectDevice(d.deviceId, d.deviceType)}
                              disabled={ant.busy}
                            >
                              Reconnect
                            </button>
                          </>
                        )}
                        <button
                          className="btn sm"
                          onClick={() => void ant.disconnectDevice()}
                          disabled={ant.busy}
                        >
                          Disconnect
                        </button>
                      </div>
                    ) : isSelectedPm ? (
                      <div className="row">
                        {ant.powerMeterConnectionState === 'connected' && (
                          <span className="pill ok">
                            PM Connected
                            {ant.powerMeterTelemetry?.instantPowerW !== undefined
                              ? ` · ${ant.powerMeterTelemetry.instantPowerW} W`
                              : ''}
                          </span>
                        )}
                        {ant.powerMeterConnectionState === 'searching' && (
                          <span className="pill warn">PM Searching…</span>
                        )}
                        {ant.powerMeterConnectionState === 'lost' && (
                          <>
                            <span className="pill danger">PM No signal</span>
                            <button
                              className="btn primary sm"
                              onClick={() => void ant.connectPowerMeter(d.deviceId)}
                              disabled={ant.busy}
                            >
                              Reconnect
                            </button>
                          </>
                        )}
                        <button
                          className="btn sm"
                          onClick={() => void ant.disconnectPowerMeter()}
                          disabled={ant.busy}
                        >
                          Disconnect
                        </button>
                      </div>
                    ) : (
                      <div className="row">
                        <button
                          className="btn primary sm"
                          onClick={() => void ant.connectDevice(d.deviceId, d.deviceType)}
                          disabled={ant.busy}
                        >
                          Connect Roller
                        </button>
                        {d.deviceType === DeviceType.BIKE_POWER && (
                          <button
                            className="btn sm"
                            onClick={() => void ant.connectPowerMeter(d.deviceId)}
                            disabled={ant.busy}
                            title="Pair as external Bike Power meter on ANT+ Channel 1"
                          >
                            Pair as PM
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          <div className="row">
            <input
              type="number"
              value={manualId}
              onChange={(e) => setManualId(e.target.value)}
              placeholder="Device ID (0=any)"
              style={{ width: 130 }}
            />
            <select
              value={manualType}
              onChange={(e) => setManualType(Number(e.target.value))}
            >
              <option value={DeviceType.BIKE_POWER}>Bike Power (0x0B)</option>
              <option value={DeviceType.FEC}>FE-C (0x11)</option>
            </select>
            <button
              className="btn sm"
              onClick={() => void ant.connectDevice(Number(manualId) || 0, manualType)}
              disabled={!ant.stickConnected || ant.busy}
            >
              Direct Connect Roller
            </button>
          </div>

          <div className="row" style={{ marginTop: 8 }}>
            <input
              type="number"
              value={manualPmId}
              onChange={(e) => setManualPmId(e.target.value)}
              placeholder="PM ID (0=any)"
              style={{ width: 130 }}
            />
            <button
              className="btn sm"
              onClick={() => void ant.connectPowerMeter(Number(manualPmId) || 0)}
              disabled={!ant.stickConnected || ant.busy}
              title="Open ANT+ Channel 1 for an external Bike Power meter"
            >
              Pair Power Meter (Ch 1)
            </button>
            {ant.powerMeterDevice && (
              <button
                className="btn sm"
                onClick={() => void ant.disconnectPowerMeter()}
                disabled={ant.busy}
              >
                Unpair PM
              </button>
            )}
          </div>
        </section>

        {/* Live Telemetry & Servo Control */}
        <section className="card">
          <div className="card-header">
            <h2>2. Servo &amp; Live Telemetry</h2>
            <div className="row">
              <button
                className="btn sm"
                onClick={() => void ant.blinkLed()}
                disabled={!ant.activeDevice || ant.busy}
              >
                Blink LED
              </button>
            </div>
          </div>

          <div className="metrics">
            <div className="metric">
              <div className="metric-label">Servo Pos</div>
              <div className="metric-value hero">
                {ant.extraInfo ? ant.extraInfo.servoPosition : '—'}
              </div>
            </div>
            <div className="metric">
              <div className="metric-label">Temp</div>
              <div className="metric-value">
                {ant.extraInfo ? `${ant.extraInfo.temperature}°C` : '—'}
              </div>
            </div>
            <div className="metric">
              <div className="metric-label">Mode / Target</div>
              <div className="metric-value" style={{ fontSize: '1.05rem' }}>
                {ant.extraInfo
                  ? `${RESISTANCE_MODE_LABELS[ant.extraInfo.resistanceMode] ?? ant.extraInfo.resistanceMode} (${ant.extraInfo.target})`
                  : '—'}
              </div>
            </div>
            <div className="metric">
              <div className="metric-label">Power</div>
              <div className="metric-value">
                {ant.telemetry.instantPowerW !== undefined ? `${ant.telemetry.instantPowerW}W` : '—'}
              </div>
            </div>
          </div>

          <div className="field">
            <label>Trainer Mode</label>
            <div className="row">
              {(
                [
                  ['servo', 'Direct Servo'],
                  ['erg', 'ERG (Watts)'],
                  ['resistance', 'Basic (%)'],
                  ['grade', 'Grade (Sim %)'],
                ] as const
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  className={`btn sm ${trainerMode === mode ? 'primary' : ''}`}
                  onClick={() => setTrainerMode(mode)}
                  disabled={mode !== 'servo' && !isFec}
                  title={mode !== 'servo' && !isFec ? 'Requires FE-C (0x11) connection' : undefined}
                >
                  {label}
                </button>
              ))}
            </div>

            {trainerMode === 'servo' && (
              <>
                <input
                  type="range"
                  min={SERVO_LIMITS.MAX_RESISTANCE}
                  max={SERVO_LIMITS.PARKED_OFF}
                  step={10}
                  value={Math.min(
                    SERVO_LIMITS.PARKED_OFF,
                    Math.max(SERVO_LIMITS.MAX_RESISTANCE, servoInput),
                  )}
                  onChange={(e) => setServoInput(Number(e.target.value))}
                />
                <div className="row">
                  <input
                    type="number"
                    min={0}
                    max={65535}
                    value={servoInput}
                    onChange={(e) => setServoInput(Number(e.target.value))}
                    style={{ width: 110 }}
                  />
                  <button
                    className="btn primary"
                    onClick={() => void ant.moveServo(servoInput)}
                    disabled={!ant.activeDevice || ant.busy}
                  >
                    Move Servo
                  </button>
                  <button
                    className="btn sm"
                    onClick={() => {
                      setServoInput(SERVO_LIMITS.MAX_RESISTANCE);
                      void ant.moveServo(SERVO_LIMITS.MAX_RESISTANCE);
                    }}
                    disabled={!ant.activeDevice || ant.busy}
                  >
                    800 (Max Res)
                  </button>
                  <button
                    className="btn sm"
                    onClick={() => {
                      setServoInput(SERVO_LIMITS.MIN_RESISTANCE);
                      void ant.moveServo(SERVO_LIMITS.MIN_RESISTANCE);
                    }}
                    disabled={!ant.activeDevice || ant.busy}
                  >
                    1600 (Min Res)
                  </button>
                  <button
                    className="btn sm"
                    onClick={() => {
                      setServoInput(SERVO_LIMITS.PARKED_OFF);
                      void ant.moveServo(SERVO_LIMITS.PARKED_OFF);
                    }}
                    disabled={!ant.activeDevice || ant.busy}
                  >
                    2000 (Park)
                  </button>
                </div>
              </>
            )}

            {trainerMode === 'erg' && (
              <div className="field-row" style={{ marginTop: 6 }}>
                <input
                  type="number"
                  min={0}
                  max={2000}
                  step={5}
                  value={powerInput}
                  onChange={(e) => setPowerInput(e.target.value)}
                  placeholder="Watts"
                />
                <button
                  className="btn primary"
                  onClick={() => void ant.setTargetPower(Number(powerInput))}
                  disabled={!ant.activeDevice || ant.busy}
                >
                  Set ERG ({powerInput} W)
                </button>
              </div>
            )}

            {trainerMode === 'resistance' && (
              <div className="field-row" style={{ marginTop: 6 }}>
                <input
                  type="number"
                  min={0}
                  max={100}
                  step={0.5}
                  value={resInput}
                  onChange={(e) => setResInput(e.target.value)}
                  placeholder="0..100%"
                />
                <button
                  className="btn primary"
                  onClick={() => void ant.setBasicResistance(Number(resInput))}
                  disabled={!ant.activeDevice || ant.busy}
                >
                  Set Resistance ({resInput}%)
                </button>
              </div>
            )}

            {trainerMode === 'grade' && (
              <div className="field-row" style={{ marginTop: 6 }}>
                <input
                  type="number"
                  min={-20}
                  max={25}
                  step={0.5}
                  value={gradeInput}
                  onChange={(e) => setGradeInput(e.target.value)}
                  placeholder="Grade %"
                />
                <button
                  className="btn primary"
                  onClick={() => void ant.setTrackResistance(Number(gradeInput))}
                  disabled={!ant.activeDevice || ant.busy}
                >
                  Set Grade ({gradeInput}%)
                </button>
              </div>
            )}
          </div>
        </section>

        {/* Firmware & Calibration Read/Write */}
        <section className="card span-2">
          <div className="card-header">
            <h2>3. Firmware &amp; Calibration (Read / Write)</h2>
            <div className="row">
              <label className="checkbox-item">
                <input
                  type="checkbox"
                  checked={persistSettings}
                  onChange={(e) => setPersistSettings(e.target.checked)}
                />
                Persist to Flash
              </label>
              <button
                className="btn primary sm"
                onClick={() => void ant.readAllCalibration()}
                disabled={!ant.activeDevice || ant.busy}
              >
                Read All from Device
              </button>
              <button
                className="btn sm"
                onClick={handleBackupSettings}
                disabled={!hasSettingsToBackup || ant.busy}
                title="Download current device settings as JSON"
              >
                Backup JSON
              </button>
              <button
                className="btn sm"
                onClick={() => restoreInputRef.current?.click()}
                disabled={!ant.activeDevice || ant.busy}
                title="Load and write settings from a JSON backup file"
              >
                Restore JSON
              </button>
              <input
                ref={restoreInputRef}
                type="file"
                accept=".json,application/json"
                style={{ display: 'none' }}
                onChange={(e) => void handleRestoreFile(e.target.files?.[0] ?? null)}
              />
            </div>
          </div>

          <div className="metrics">
            <div className="metric">
              <div className="metric-label">Firmware</div>
              <div className="metric-value">{ant.productInfo?.swRevision ?? '—'}</div>
            </div>
            <div className="metric">
              <div className="metric-label">Serial</div>
              <div className="metric-value">
                {ant.productInfo ? ant.productInfo.serialNumber : '—'}
              </div>
            </div>
            <div className="metric">
              <div className="metric-label">HW / Model</div>
              <div className="metric-value">
                {ant.manufacturerInfo
                  ? `${ant.manufacturerInfo.hwRevision} / ${ant.manufacturerInfo.modelNumber}`
                  : '—'}
              </div>
            </div>
            <div className="metric">
              <div className="metric-label">Battery</div>
              <div className="metric-value">
                {ant.batteryStatus
                  ? `${ant.batteryStatus.voltage.toFixed(2)}V (${ant.batteryStatus.statusLabel})`
                  : '—'}
              </div>
            </div>
            {!isFec && (
              <div className="metric">
                <div className="metric-label">Last Error</div>
                <div className="metric-value">
                  {ant.legacyCal.lastError !== undefined ? ant.legacyCal.lastError : '—'}
                </div>
              </div>
            )}
          </div>

          {!isFec ? (
            <>
              <div className="form-grid">
                <fieldset
                  className="field"
                  disabled={!ant.activeDevice || ant.busy || ant.legacyCal.crrSlope === undefined}
                >
                  <label>Crr Calibration (Subpage 16 — Slope / Intercept)</label>
                  <div className="field-row">
                    <input
                      type="number"
                      placeholder="Slope"
                      value={crrSlope}
                      onChange={(e) => setCrrSlope(e.target.value)}
                    />
                    <input
                      type="number"
                      placeholder="Intercept"
                      value={crrIntercept}
                      onChange={(e) => setCrrIntercept(e.target.value)}
                    />
                    <button
                      className="btn sm"
                      onClick={() =>
                        void ant.writeLegacyCrr(Number(crrSlope), Number(crrIntercept))
                      }
                      disabled={!crrSlope || !crrIntercept}
                    >
                      Write
                    </button>
                  </div>
                </fieldset>

                <fieldset
                  className="field"
                  disabled={
                    !ant.activeDevice || ant.busy || ant.legacyCal.totalWeightKg === undefined
                  }
                >
                  <label>Total Weight kg (Subpage 18)</label>
                  <div className="field-row">
                    <input
                      type="number"
                      step="0.01"
                      placeholder="e.g. 85.00"
                      value={weightKg}
                      onChange={(e) => setWeightKg(e.target.value)}
                    />
                    <button
                      className="btn sm"
                      onClick={() => void ant.writeLegacyWeight(Number(weightKg))}
                      disabled={!weightKg}
                    >
                      Write
                    </button>
                  </div>
                </fieldset>

                <fieldset
                  className="field"
                  disabled={
                    !ant.activeDevice || ant.busy || ant.legacyCal.wheelSizeMm === undefined
                  }
                >
                  <label>Wheel Size mm (Subpage 19)</label>
                  <div className="field-row">
                    <input
                      type="number"
                      placeholder="e.g. 2096"
                      value={wheelMm}
                      onChange={(e) => setWheelMm(e.target.value)}
                    />
                    <button
                      className="btn sm"
                      onClick={() => void ant.writeLegacyWheelSize(Number(wheelMm))}
                      disabled={!wheelMm}
                    >
                      Write
                    </button>
                  </div>
                </fieldset>

                <fieldset
                  className="field"
                  disabled={
                    !ant.activeDevice || ant.busy || ant.legacyCal.servoOffset === undefined
                  }
                >
                  <label>Servo Offset (Subpage 23 — signed int16)</label>
                  <div className="field-row">
                    <input
                      type="number"
                      placeholder="e.g. 0"
                      value={servoOffset}
                      onChange={(e) => setServoOffset(e.target.value)}
                    />
                    <button
                      className="btn sm"
                      onClick={() => void ant.writeLegacyServoOffset(Number(servoOffset))}
                      disabled={!servoOffset}
                    >
                      Write
                    </button>
                  </div>
                </fieldset>

                <fieldset
                  className="field"
                  disabled={!ant.activeDevice || ant.busy || ant.legacyCal.drag === undefined}
                >
                  <label>Drag Coeff (Subpage 30 — float32)</label>
                  <div className="field-row">
                    <input
                      type="number"
                      step="0.0001"
                      placeholder="e.g. 0.001"
                      value={dragVal}
                      onChange={(e) => setDragVal(e.target.value)}
                    />
                    <button
                      className="btn sm"
                      onClick={() => void ant.writeLegacyDrag(Number(dragVal))}
                      disabled={!dragVal}
                    >
                      Write
                    </button>
                  </div>
                </fieldset>

                <fieldset
                  className="field"
                  disabled={!ant.activeDevice || ant.busy || ant.legacyCal.rr === undefined}
                >
                  <label>Rolling Resistance RR (Subpage 31 — float32)</label>
                  <div className="field-row">
                    <input
                      type="number"
                      step="0.0001"
                      placeholder="e.g. 0.004"
                      value={rrVal}
                      onChange={(e) => setRrVal(e.target.value)}
                    />
                    <button
                      className="btn sm"
                      onClick={() => void ant.writeLegacyRr(Number(rrVal))}
                      disabled={!rrVal}
                    >
                      Write
                    </button>
                  </div>
                </fieldset>

                <fieldset
                  className="field"
                  disabled={!ant.activeDevice || ant.busy || ant.legacyCal.gapOffset === undefined}
                >
                  <label>Magnet Gap Offset (Subpage 32)</label>
                  <div className="field-row">
                    <input
                      type="number"
                      step="0.01"
                      placeholder="e.g. 0.00"
                      value={gapOffset}
                      onChange={(e) => setGapOffset(e.target.value)}
                    />
                    <button
                      className="btn sm"
                      onClick={() => void ant.writeLegacyGapOffset(Number(gapOffset))}
                      disabled={!gapOffset}
                    >
                      Write
                    </button>
                  </div>
                </fieldset>
              </div>

              <fieldset
                className="field"
                disabled={
                  !ant.activeDevice || ant.busy || ant.legacyCal.settingsFlags === undefined
                }
              >
                <label>
                  Settings Flags (Subpage 17 — 0x{settingsFlags.toString(16).toUpperCase()})
                </label>
                <div className="checkbox-grid">
                  {SETTINGS_OPTIONS.map((opt) => (
                    <label className="checkbox-item" key={opt.bit}>
                      <input
                        type="checkbox"
                        checked={(settingsFlags & opt.bit) !== 0}
                        onChange={() => toggleSettingBit(opt.bit)}
                      />
                      {opt.label}
                    </label>
                  ))}
                </div>
                <div className="row" style={{ marginTop: 6 }}>
                  <button
                    className="btn primary sm"
                    onClick={() => void ant.writeLegacySettings(settingsFlags, persistSettings)}
                  >
                    Write Settings
                  </button>
                </div>
              </fieldset>
            </>
          ) : (
            <div className="form-grid">
              <fieldset
                className="field"
                disabled={!ant.activeDevice || ant.busy || ant.fecSettings === null}
              >
                <label>
                  FE-C IRT Settings (Page 0xF2)
                  {ant.fecSettings === null ? ' — Click Read All' : ''}
                </label>
                <div className="row" style={{ alignItems: 'flex-end' }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                    <label style={{ fontSize: '0.72rem' }}>Drag</label>
                    <input
                      type="number"
                      step="0.0001"
                      placeholder="Drag"
                      value={dragVal}
                      onChange={(e) => setDragVal(e.target.value)}
                      style={{ width: 110 }}
                    />
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                    <label style={{ fontSize: '0.72rem' }}>RR</label>
                    <input
                      type="number"
                      step="0.0001"
                      placeholder="RR"
                      value={rrVal}
                      onChange={(e) => setRrVal(e.target.value)}
                      style={{ width: 110 }}
                    />
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                    <label style={{ fontSize: '0.72rem' }}>Servo Offset</label>
                    <input
                      type="number"
                      placeholder="Servo Offset"
                      value={servoOffset}
                      onChange={(e) => setServoOffset(e.target.value)}
                      style={{ width: 115 }}
                    />
                  </div>
                  <button
                    className="btn primary sm"
                    onClick={() =>
                      void ant.writeFecSettings({
                        drag: dragVal ? Number(dragVal) : undefined,
                        rr: rrVal ? Number(rrVal) : undefined,
                        servoOffset: servoOffset ? Number(servoOffset) : undefined,
                        settingsFlags,
                        persist: persistSettings,
                      })
                    }
                  >
                    Write 0xF2
                  </button>
                </div>
              </fieldset>

              <fieldset
                className="field"
                disabled={!ant.activeDevice || ant.busy || ant.fecUserConfig === null}
              >
                <label>
                  FE-C User Config (Page 0x37)
                  {ant.fecUserConfig === null ? ' — Click Read All' : ''}
                </label>
                <div className="row" style={{ alignItems: 'flex-end' }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                    <label style={{ fontSize: '0.72rem' }}>Rider (kg)</label>
                    <input
                      type="number"
                      step="0.1"
                      placeholder="Rider kg"
                      value={weightKg}
                      onChange={(e) => setWeightKg(e.target.value)}
                      style={{ width: 115 }}
                    />
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                    <label style={{ fontSize: '0.72rem' }}>Bike (kg)</label>
                    <input
                      type="number"
                      step="0.1"
                      placeholder="Bike kg"
                      value={fecBikeWeight}
                      onChange={(e) => setFecBikeWeight(e.target.value)}
                      style={{ width: 115 }}
                    />
                  </div>
                  <button
                    className="btn primary sm"
                    onClick={() =>
                      void ant.writeFecUserConfig({
                        userWeightKg: weightKg ? Number(weightKg) : undefined,
                        bikeWeightKg: fecBikeWeight ? Number(fecBikeWeight) : undefined,
                      })
                    }
                  >
                    Write 0x37
                  </button>
                </div>
              </fieldset>

              <fieldset
                className="field"
                style={{ gridColumn: '1 / -1' }}
                disabled={!ant.activeDevice || ant.busy || ant.fecPowerAdjust === null}
              >
                <label>
                  FE-C Power Meter Pairing &amp; Adjust (Page 0xF3) —{' '}
                  {ant.fecPowerAdjust === null
                    ? 'Click Read All'
                    : ant.extraInfo?.powerMeterConnected
                      ? 'PM Connected'
                      : 'PM Not Connected'}
                </label>
                <div className="row">
                  <label className="checkbox-item">
                    <input
                      type="radio"
                      name="pmMode"
                      checked={pmMode === 'auto'}
                      onChange={() => setPmMode('auto')}
                    />
                    Auto-connect any (ID 0)
                  </label>
                  <label className="checkbox-item">
                    <input
                      type="radio"
                      name="pmMode"
                      checked={pmMode === 'specific'}
                      onChange={() => setPmMode('specific')}
                    />
                    Specific ID
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={65534}
                    disabled={pmMode !== 'specific'}
                    value={pmIdInput}
                    onChange={(e) => setPmIdInput(e.target.value)}
                    placeholder="PM ANT+ ID"
                    style={{ width: 120 }}
                  />
                  <label className="checkbox-item">
                    <input
                      type="radio"
                      name="pmMode"
                      checked={pmMode === 'disabled'}
                      onChange={() => setPmMode('disabled')}
                    />
                    Disabled (65535)
                  </label>
                </div>
                <div className="row" style={{ marginTop: 8, alignItems: 'flex-end' }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                    <label style={{ fontSize: '0.72rem' }}>Adjust (s)</label>
                    <input
                      type="number"
                      min={0}
                      max={254}
                      value={pmAdjustSec}
                      onChange={(e) => setPmAdjustSec(e.target.value)}
                      style={{ width: 95 }}
                    />
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                    <label style={{ fontSize: '0.72rem' }}>Average (s)</label>
                    <input
                      type="number"
                      min={0}
                      max={126}
                      value={pmAverageSec}
                      onChange={(e) => setPmAverageSec(e.target.value)}
                      style={{ width: 95 }}
                    />
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                    <label style={{ fontSize: '0.72rem' }}>Smoothing</label>
                    <input
                      type="number"
                      min={0}
                      max={255}
                      value={pmSmoothing}
                      onChange={(e) => setPmSmoothing(e.target.value)}
                      style={{ width: 95 }}
                    />
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                    <label style={{ fontSize: '0.72rem' }}>Min Spd (0.1 m/s)</label>
                    <input
                      type="number"
                      min={0}
                      max={255}
                      value={pmMinSpeed}
                      onChange={(e) => setPmMinSpeed(e.target.value)}
                      style={{ width: 115 }}
                    />
                  </div>
                  <button
                    className="btn primary sm"
                    onClick={() => {
                      const resolvedId =
                        pmMode === 'auto'
                          ? 0
                          : pmMode === 'disabled'
                            ? 0xffff
                            : Number(pmIdInput) || 0;
                      void ant.writeFecPowerAdjust({
                        powerMeterId: resolvedId,
                        adjustSeconds: Number(pmAdjustSec) || 0,
                        averageSeconds: Number(pmAverageSec) || 0,
                        servoSmoothingSteps: Number(pmSmoothing) || 0,
                        minAdjustSpeedMps: Number(pmMinSpeed) || 0,
                        persist: persistSettings,
                      });
                    }}
                  >
                    Write 0xF3
                  </button>
                </div>
              </fieldset>
            </div>
          )}
        </section>

        {/* Firmware Update (BLE DFU — Bootloader v1.3+) */}
        <section className="card span-2">
          <div className="card-header">
            <h2>4. Firmware Update (BLE DFU · Bootloader v1.3+)</h2>
            <span className={`pill ${webBleSupported ? 'ok' : 'warn'}`}>
              {webBleSupported ? 'Web Bluetooth Ready' : 'Web Bluetooth Unavailable'}
            </span>
          </div>

          {!webBleSupported && (
            <div className="banner error">
              Web Bluetooth is disabled in this browser. On Linux Chromium, enable{' '}
              <code>chrome://flags/#enable-web-bluetooth</code> and restart (on Android Chrome it
              works out of the box).
            </div>
          )}

          {dfuError && (
            <div className="banner error">
              <div>{dfuError}</div>
              {dfuFallbackUrl && (
                <div style={{ marginTop: 6 }}>
                  <a
                    href={dfuFallbackUrl}
                    target="_blank"
                    rel="noreferrer"
                    style={{ color: 'var(--accent)', fontWeight: 600 }}
                  >
                    Download .zip directly from GitHub
                  </a>{' '}
                  and then switch to <strong>Local File</strong> to load it.
                </div>
              )}
            </div>
          )}

          {ghWarning && dfuSource === 'github' && <div className="banner">{ghWarning}</div>}

          <div className="row">
            <button
              className={`btn sm ${dfuSource === 'local' ? 'primary' : ''}`}
              disabled={dfuFlashing || ghDownloading}
              onClick={() => {
                setDfuSource('local');
                setDfuError(null);
                setDfuFallbackUrl(null);
              }}
            >
              Local File
            </button>
            <button
              className={`btn sm ${dfuSource === 'github' ? 'primary' : ''}`}
              disabled={dfuFlashing || ghDownloading}
              onClick={() => setDfuSource('github')}
            >
              GitHub Releases ({IRT_GITHUB_SLUG})
            </button>
            {dfuSource === 'github' && (
              <>
                <button
                  className="btn sm"
                  disabled={ghLoadingList || ghDownloading || dfuFlashing}
                  onClick={() => void loadGithubReleases()}
                >
                  {ghLoadingList ? 'Checking…' : 'Refresh'}
                </button>
                <a
                  href={IRT_RELEASES_PAGE_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="muted"
                  style={{ fontSize: '0.82rem' }}
                >
                  View releases ↗
                </a>
              </>
            )}
          </div>

          {dfuSource === 'local' ? (
            <div className="row">
              <input
                type="file"
                accept=".zip,.bin"
                disabled={dfuFlashing}
                onChange={(e) => void handleDfuFileChange(e.target.files?.[0] ?? null)}
              />
            </div>
          ) : ghLoadingList && ghReleases.length === 0 ? (
            <div className="muted">Fetching releases from github.com/{IRT_GITHUB_SLUG}…</div>
          ) : ghReleases.length === 0 ? (
            <div className="muted">
              No published releases with <code>.zip</code> DFU binaries found in{' '}
              <a
                href={IRT_RELEASES_PAGE_URL}
                target="_blank"
                rel="noreferrer"
                style={{ color: 'var(--accent)' }}
              >
                github.com/{IRT_GITHUB_SLUG}/releases
              </a>
              .
            </div>
          ) : (
            <div className="row">
              <select
                value={selectedGhRelease?.tagName ?? ''}
                disabled={ghDownloading || dfuFlashing}
                onChange={(e) => {
                  const nextTag = e.target.value;
                  setSelectedReleaseTag(nextTag);
                  const nextRel = ghReleases.find((r) => r.tagName === nextTag);
                  setSelectedAssetName(nextRel?.assets[0]?.name ?? '');
                }}
              >
                {ghReleases.map((rel) => {
                  const dateTag = rel.publishedAt ? ` · ${rel.publishedAt.slice(0, 10)}` : '';
                  const preTag = rel.prerelease ? ' (pre-release)' : '';
                  const label =
                    rel.name && rel.name !== rel.tagName
                      ? `${rel.tagName} — ${rel.name}${dateTag}${preTag}`
                      : `${rel.tagName}${dateTag}${preTag}`;
                  return (
                    <option key={rel.tagName} value={rel.tagName}>
                      {label}
                    </option>
                  );
                })}
              </select>

              {selectedGhRelease && selectedGhRelease.assets.length > 1 ? (
                <select
                  value={selectedGhAsset?.name ?? ''}
                  disabled={ghDownloading || dfuFlashing}
                  onChange={(e) => setSelectedAssetName(e.target.value)}
                >
                  {selectedGhRelease.assets.map((asset) => (
                    <option key={asset.name} value={asset.name}>
                      {asset.name} ({formatBytes(asset.size)})
                    </option>
                  ))}
                </select>
              ) : selectedGhAsset ? (
                <span className="muted" style={{ fontSize: '0.85rem' }}>
                  <code>{selectedGhAsset.name}</code> ({formatBytes(selectedGhAsset.size)})
                </span>
              ) : null}

              <button
                className="btn primary sm"
                disabled={!selectedGhAsset || ghDownloading || dfuFlashing}
                onClick={() => void handleLoadGithubAsset()}
              >
                {ghDownloading ? 'Downloading…' : 'Load .zip'}
              </button>
            </div>
          )}

          <div className="row">
            <button
              className="btn danger sm"
              disabled={!ant.activeDevice || ant.busy || dfuFlashing || ghDownloading}
              onClick={() => {
                if (
                  window.confirm(
                    'Reboot the roller into BLE DFU bootloader mode? (ANT+ will disconnect while in DFU mode.)',
                  )
                ) {
                  void ant.enterDfu();
                }
              }}
            >
              1. Reboot to DFU (ANT+)
            </button>
            <button
              className="btn primary sm"
              disabled={!dfuPackage || !webBleSupported || dfuFlashing || ghDownloading}
              onClick={() => void handleFlashDfu()}
            >
              {dfuFlashing ? 'Flashing…' : '2. Connect BLE & Flash'}
            </button>
          </div>

          {dfuPackage && (
            <div className="muted">
              Loaded <strong>{dfuPackage.fileName}</strong> ({dfuPackage.source.toUpperCase()}) ·{' '}
              Firmware: <code>{dfuPackage.firmware.length.toLocaleString()} bytes</code> · Init
              packet: <code>{dfuPackage.initPacket.length} bytes</code> · CRC16:{' '}
              <code>0x{dfuPackage.crc16.toString(16).toUpperCase().padStart(4, '0')}</code>
            </div>
          )}

          {dfuProgress && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div className="progress-track">
                <div className="progress-fill" style={{ width: `${dfuProgress.percent}%` }} />
              </div>
              <div className="muted">{dfuProgress.message}</div>
            </div>
          )}
        </section>

        {/* Raw Packet Inspector */}
        <section className="card span-2">
          <div className="card-header">
            <h2>5. Raw ANT+ Packet Log</h2>
            <div className="row">
              {ant.recording && (
                <span className="pill danger">
                  REC · {ant.recordedPacketCount.toLocaleString()} pkts ·{' '}
                  {ant.recordingMode === 'stream' ? 'Streaming' : 'Buffered'}
                </span>
              )}
              {!ant.recording ? (
                <button
                  className="btn primary sm"
                  onClick={() => void ant.startRecording(true)}
                  disabled={!ant.stickConnected}
                >
                  ● Record .jsonl
                </button>
              ) : (
                <button className="btn danger sm" onClick={() => void ant.stopRecording()}>
                  ■ Stop &amp; Save
                </button>
              )}
              <select
                value={logFilter}
                onChange={(e) =>
                  setLogFilter(e.target.value as 'all' | 'tx' | 'irt' | 'pm')
                }
              >
                <option value="all">All packets</option>
                <option value="irt">IRT &amp; Calibration</option>
                <option value="pm">Power Meter (Ch 1)</option>
                <option value="tx">TX only</option>
              </select>
              <button className="btn sm" onClick={() => ant.setLogPaused(!ant.logPaused)}>
                {ant.logPaused ? 'Resume' : 'Pause'}
              </button>
              <button className="btn sm" onClick={ant.clearLogs}>
                Clear
              </button>
            </div>
          </div>

          <div className="log-box">
            {visibleLogs.length === 0 ? (
              <div className="muted">No packets logged yet.</div>
            ) : (
              visibleLogs.map((entry) => (
                <div className="log-line" key={entry.id}>
                  <span className="muted">
                    {new Date(entry.timestampMs).toISOString().slice(11, 23)}
                  </span>
                  <span className={entry.direction === 'TX' ? 'log-tx' : 'log-rx'}>
                    {entry.direction}
                  </span>
                  <span className="muted">
                    {entry.channel === ANT_CHANNEL_POWER_METER ? 'PM' : 'IRT'}
                  </span>
                  <span>p=0x{entry.page.toString(16).toUpperCase().padStart(2, '0')}</span>
                  <span>[{formatHex(entry.data)}]</span>
                  {entry.note && <span className="muted">— {entry.note}</span>}
                </div>
              ))
            )}
          </div>
        </section>
      </div>
      )}
    </div>
  );
}

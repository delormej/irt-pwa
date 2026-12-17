import { useEffect, useRef, useState } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';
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
import {
  describeNrfErrorCode,
  describeResetReasons,
  formatBootUptime,
} from './ant/bootDiagnosticsInfo';
import {
  convertSpeedInput,
  formatDeciMpsSpeed,
  parseSpeedToDeciMps,
  SpeedUnit,
} from './ant/speedUnits';
import {
  convertWeightInput,
  formatWeightFromKg,
  parseWeightToKg,
  WeightUnit,
} from './ant/weightUnits';
import {
  SERVO_OFFSET_MAX,
  SERVO_OFFSET_MIN_FEC,
  SERVO_OFFSET_MIN_LEGACY,
  validateAdjustSeconds,
  validateAverageSeconds,
  validateBasicPercent,
  validateBikeWeight,
  validateDrag,
  validateErgWatts,
  validateGapOffset,
  validateGradePercent,
  validateMinSpeed,
  validatePmAntId,
  validateRiderWeight,
  validateRr,
  validateServoOffset,
  validateServoPosition,
  validateSmoothingSteps,
  validateTotalWeight,
  validateWheelSizeMm,
} from './ant/settingsValidation';
import { BootDiagnosticsCard } from './components/BootDiagnosticsCard';
import { CalibrationLabView } from './components/CalibrationLabView';
import { RideView } from './components/RideView';
import { ServoModelExplorerView } from './components/ServoModelExplorerView';
import { SettingsReferenceModal } from './components/SettingsReferenceCard';
import {
  BikeIcon,
  BluetoothIcon,
  BoltIcon,
  CheckIcon,
  InfoIcon,
  InsightsIcon,
  MemoryIcon,
  MoonIcon,
  RecordDotIcon,
  ScienceIcon,
  SensorsIcon,
  SignalBarsIcon,
  SpeedIcon,
  StopIcon,
  SunIcon,
  TerminalIcon,
  TuneIcon,
  UsbIcon,
  WarningIcon,
} from './components/m3/Icons';
import { MdSwitch } from './components/m3/MdSwitch';
import { useAntDevice } from './hooks/useAntDevice';
import { useWakeLock } from './hooks/useWakeLock';

const DEVICE_TYPE_LABELS: Record<number, string> = {
  [DeviceType.BIKE_POWER]: 'Bike Power (0x0B)',
  [DeviceType.CONTROLS]: 'Controls (0x10)',
  [DeviceType.FEC]: 'FE-C Trainer (0x11)',
  [DeviceType.HEART_RATE]: 'Heart Rate (0x78)',
};

function getSignalInfo(device: {
  rssiDbm?: number;
  rssiAgc?: number;
}): { level: 1 | 2 | 3 | 4; title: string } | null {
  if (device.rssiDbm !== undefined) {
    const level: 1 | 2 | 3 | 4 =
      device.rssiDbm >= -55 ? 4 : device.rssiDbm >= -68 ? 3 : device.rssiDbm >= -80 ? 2 : 1;
    return {
      level,
      title: `Signal strength: ${device.rssiDbm} dBm`,
    };
  }
  if (device.rssiAgc !== undefined) {
    // AGC = receiver gain needed to normalize the signal: lower AGC = stronger / closer.
    const level: 1 | 2 | 3 | 4 =
      device.rssiAgc <= 105.0 ? 4 : device.rssiAgc <= 106.5 ? 3 : device.rssiAgc <= 108.0 ? 2 : 1;
    const tier = level === 4 ? 'Strong' : level === 3 ? 'Good' : level === 2 ? 'Fair' : 'Weak';
    return {
      level,
      title: `${tier} signal (AGC ${device.rssiAgc.toFixed(1)})`,
    };
  }
  return null;
}

const SETTINGS_OPTIONS = [
  {
    bit: SettingsBit.ACCELEROMETER_SLEEP,
    label: 'Accel Sleep',
    description: 'Puts the rollers to sleep automatically when no motion is detected.',
  },
  {
    bit: SettingsBit.BLUETOOTH_ENABLED,
    label: 'Bluetooth LE',
    description: 'Enables Bluetooth for phone/tablet apps and wireless firmware updates.',
  },
  {
    bit: SettingsBit.ANT_REMOTE_ENABLED,
    label: 'ANT Remote',
    description: 'Enables the ANT+ remote channel for wireless handlebar resistance buttons.',
  },
  {
    bit: SettingsBit.ANT_BIKE_POWER_ENABLED,
    label: 'ANT Bike Power',
    description: 'Broadcasts power over the standard ANT+ Bike Power channel.',
  },
  {
    bit: SettingsBit.ANT_FEC_ENABLED,
    label: 'ANT FE-C',
    description: 'Enables interactive ANT+ FE-C trainer control for apps like Zwift and Garmin.',
  },
  {
    bit: SettingsBit.ANT_EXTRA_INFO_ENABLED,
    label: 'Extra Info Page',
    description: 'Sends extra Inside Ride telemetry (servo position, flywheel ticks, temperature).',
  },
  {
    bit: SettingsBit.ANT_BIKE_SPEED_ENABLED,
    label: 'ANT Bike Speed',
    description: 'Broadcasts speed and distance on a separate ANT+ Bike Speed channel.',
  },
];

type NavTab = 'ride' | 'calibration' | 'explorer' | 'bench';
type ThemeMode = 'dark' | 'light';

const NAV_ITEMS: { id: NavTab; label: string; shortLabel: string; title: string }[] = [
  { id: 'ride', label: 'Live Ride', shortLabel: 'Ride', title: 'Live Ride' },
  {
    id: 'calibration',
    label: 'Calibration Lab',
    shortLabel: 'Calibrate',
    title: 'Calibration Lab',
  },
  {
    id: 'explorer',
    label: 'Model Explorer',
    shortLabel: 'Model',
    title: 'Magnet Servo Model Explorer',
  },
  { id: 'bench', label: 'Bench & Settings', shortLabel: 'Bench', title: 'Bench & Settings' },
];

function getInitialTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'light';
  try {
    const saved = window.localStorage.getItem('irt-m3-theme');
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // Ignore storage errors in sandboxed iframes
  }
  return 'light';
}

function getInitialWeightUnit(): WeightUnit {
  if (typeof window === 'undefined') return 'kg';
  try {
    const saved = window.localStorage.getItem('irt-weight-unit');
    if (saved === 'kg' || saved === 'lbs') return saved;
  } catch {
    // Ignore storage errors
  }
  return 'kg';
}

function getInitialSpeedUnit(): SpeedUnit {
  if (typeof window === 'undefined') return 'kph';
  try {
    const saved = window.localStorage.getItem('irt-speed-unit');
    if (saved === 'kph' || saved === 'mph') return saved;
  } catch {
    // Ignore storage errors
  }
  return 'kph';
}

export function App() {
  const ant = useAntDevice();
  const [activeTab, setActiveTab] = useState<NavTab>('bench');
  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme);
  const wakeLock = useWakeLock(activeTab === 'ride' || activeTab === 'calibration');
  const {
    needRefresh: [pwaNeedRefresh, setPwaNeedRefresh],
    updateServiceWorker,
  } = useRegisterSW();
  const appVersionLabel = `v${__APP_VERSION__} · ${__GIT_SHA__}`;

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      window.localStorage.setItem('irt-m3-theme', theme);
    } catch {
      // Ignore storage errors in sandboxed iframes
    }
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', theme === 'dark' ? '#0e1416' : '#f5fafb');
    }
  }, [theme]);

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
  const [weightUnit, setWeightUnit] = useState<WeightUnit>(getInitialWeightUnit);
  const [speedUnit, setSpeedUnit] = useState<SpeedUnit>(getInitialSpeedUnit);
  const [weightInput, setWeightInput] = useState('');
  const [wheelMm, setWheelMm] = useState('');
  const [servoOffset, setServoOffset] = useState('');
  const [dragVal, setDragVal] = useState('');
  const [rrVal, setRrVal] = useState('');
  const [gapOffset, setGapOffset] = useState('');
  const [settingsFlags, setSettingsFlags] = useState(0);
  const [persistSettings, setPersistSettings] = useState(true);
  const [showSettingsRef, setShowSettingsRef] = useState(false);

  // Weight & FE-C power meter pairing (0xF3) fields
  const [bikeWeightInput, setBikeWeightInput] = useState(() =>
    formatWeightFromKg(9.0, getInitialWeightUnit()),
  );
  const bikeWeightRef = useRef(bikeWeightInput);
  bikeWeightRef.current = bikeWeightInput;
  const weightUnitRef = useRef(weightUnit);
  weightUnitRef.current = weightUnit;
  const [pmMode, setPmMode] = useState<'auto' | 'specific' | 'disabled'>('disabled');
  const [pmIdInput, setPmIdInput] = useState('0');
  const [pmAdjustSec, setPmAdjustSec] = useState('3');
  const [pmAverageSec, setPmAverageSec] = useState('3');
  const [pmSmoothing, setPmSmoothing] = useState('4');
  const [pmMinSpeed, setPmMinSpeed] = useState('0.0');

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

  const handleWeightUnitChange = (nextUnit: WeightUnit) => {
    if (nextUnit === weightUnit) return;
    setWeightInput((prev) => convertWeightInput(prev, weightUnit, nextUnit));
    setBikeWeightInput((prev) => convertWeightInput(prev, weightUnit, nextUnit));
    setWeightUnit(nextUnit);
    try {
      window.localStorage.setItem('irt-weight-unit', nextUnit);
    } catch {
      // Ignore storage errors
    }
  };

  const handleSpeedUnitChange = (nextUnit: SpeedUnit) => {
    if (nextUnit === speedUnit) return;
    setPmMinSpeed((prev) => convertSpeedInput(prev, speedUnit, nextUnit));
    setSpeedUnit(nextUnit);
    try {
      window.localStorage.setItem('irt-speed-unit', nextUnit);
    } catch {
      // Ignore storage errors
    }
  };

  // Sync calibration inputs when device responds
  useEffect(() => {
    if (ant.legacyCal.totalWeightKg !== undefined) {
      const unit = weightUnitRef.current;
      const totalKg = ant.legacyCal.totalWeightKg;
      const currentBikeKg = parseWeightToKg(bikeWeightRef.current, unit) ?? 0;
      if (currentBikeKg > 0 && totalKg - currentBikeKg >= 20) {
        setWeightInput(formatWeightFromKg(totalKg - currentBikeKg, unit));
      } else {
        setWeightInput(formatWeightFromKg(totalKg, unit));
        setBikeWeightInput(formatWeightFromKg(0, unit));
      }
    }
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
      setWeightInput(formatWeightFromKg(ant.fecUserConfig.userWeightKg, weightUnit));
      setBikeWeightInput(formatWeightFromKg(ant.fecUserConfig.bikeWeightKg, weightUnit));
    }
  }, [ant.fecUserConfig, weightUnit]);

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
      setPmMinSpeed(formatDeciMpsSpeed(ant.fecPowerAdjust.minAdjustSpeedMps, speedUnit));
    }
  }, [ant.fecPowerAdjust, speedUnit]);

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
    const sortedVisible = [...visibleDevices].sort((a, b) => {
      // Higher dBm = stronger; lower AGC gain = stronger (negate AGC so higher score = stronger).
      const aScore =
        a.rssiDbm !== undefined ? a.rssiDbm : a.rssiAgc !== undefined ? -a.rssiAgc : -999;
      const bScore =
        b.rssiDbm !== undefined ? b.rssiDbm : b.rssiAgc !== undefined ? -b.rssiAgc : -999;
      if (bScore !== aScore) return bScore - aScore;
      return a.deviceId - b.deviceId;
    });
    return [...extra, ...sortedVisible];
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
      ? 'tertiary'
      : ant.powerMeterConnectionState === 'searching'
        ? 'warn'
        : 'danger';

  // Input validation (red outlines + disabled Write/Set buttons on invalid values)
  const servoErr = validateServoPosition(servoInput);
  const ergErr = validateErgWatts(powerInput);
  const basicErr = validateBasicPercent(resInput);
  const gradeErr = validateGradePercent(gradeInput);

  const legacyRiderKg = parseWeightToKg(weightInput, weightUnit);
  const legacyBikeKg = parseWeightToKg(bikeWeightInput, weightUnit);
  const legacyTotalKg =
    legacyRiderKg !== undefined && legacyBikeKg !== undefined
      ? legacyRiderKg + legacyBikeKg
      : undefined;
  const legacyRiderWeightErr =
    ant.legacyCal.totalWeightKg !== undefined
      ? validateRiderWeight(weightInput, weightUnit)
      : null;
  const legacyBikeWeightErr =
    ant.legacyCal.totalWeightKg !== undefined
      ? validateBikeWeight(bikeWeightInput, weightUnit)
      : null;
  const legacyTotalWeightErr =
    ant.legacyCal.totalWeightKg !== undefined &&
    !legacyRiderWeightErr &&
    !legacyBikeWeightErr &&
    legacyTotalKg !== undefined
      ? validateTotalWeight(formatWeightFromKg(legacyTotalKg, weightUnit), weightUnit)
      : null;
  const legacyWheelErr =
    ant.legacyCal.wheelSizeMm !== undefined ? validateWheelSizeMm(wheelMm) : null;
  const legacyServoOffsetErr =
    ant.legacyCal.servoOffset !== undefined ? validateServoOffset(servoOffset, false, true) : null;
  const legacyDragErr = ant.legacyCal.drag !== undefined ? validateDrag(dragVal) : null;
  const legacyRrErr = ant.legacyCal.rr !== undefined ? validateRr(rrVal) : null;
  const legacyGapErr = ant.legacyCal.gapOffset !== undefined ? validateGapOffset(gapOffset) : null;

  const fecSettingsLoaded = ant.fecSettings !== null;
  const fecDragErr = fecSettingsLoaded ? validateDrag(dragVal, true) : null;
  const fecRrErr = fecSettingsLoaded ? validateRr(rrVal, true) : null;
  const fecServoOffsetErr = fecSettingsLoaded ? validateServoOffset(servoOffset, true, false) : null;
  const fecSettingsValid = !fecDragErr && !fecRrErr && !fecServoOffsetErr;

  const fecUserLoaded = ant.fecUserConfig !== null;
  const fecRiderWeightErr = fecUserLoaded ? validateRiderWeight(weightInput, weightUnit, true) : null;
  const fecBikeWeightErr = fecUserLoaded ? validateBikeWeight(bikeWeightInput, weightUnit, true) : null;
  const fecUserCanWrite =
    fecUserLoaded &&
    !fecRiderWeightErr &&
    !fecBikeWeightErr &&
    Boolean(weightInput.trim() || bikeWeightInput.trim());

  const fecPaLoaded = ant.fecPowerAdjust !== null;
  const pmIdErr = fecPaLoaded ? validatePmAntId(pmIdInput, pmMode === 'specific') : null;
  const pmAdjustErr = fecPaLoaded ? validateAdjustSeconds(pmAdjustSec) : null;
  const pmAverageErr = fecPaLoaded ? validateAverageSeconds(pmAverageSec) : null;
  const pmSmoothingErr = fecPaLoaded ? validateSmoothingSteps(pmSmoothing) : null;
  const pmMinSpeedErr = fecPaLoaded ? validateMinSpeed(pmMinSpeed, speedUnit) : null;
  const fecPaCanWrite =
    fecPaLoaded && !pmIdErr && !pmAdjustErr && !pmAverageErr && !pmSmoothingErr && !pmMinSpeedErr;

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
          entry.page === AntPage.IRT_DIAGNOSTICS ||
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

  const renderNavIcon = (id: NavTab) => {
    if (id === 'ride') return <BikeIcon size={22} />;
    if (id === 'calibration') return <ScienceIcon size={22} />;
    if (id === 'explorer') return <InsightsIcon size={22} />;
    return <TuneIcon size={22} />;
  };

  const currentNav = NAV_ITEMS.find((item) => item.id === activeTab) ?? NAV_ITEMS[3];

  const handleToggleUsb = () => {
    if (!ant.stickConnected) {
      void ant.connectStick();
    } else {
      void ant.disconnectStick();
    }
  };

  return (
    <div className="md-shell">
      {/* Adaptive Navigation Rail (Tablet) / Standard Drawer (Desktop >= 1200px) */}
      <aside className="md-nav-rail" aria-label="Primary navigation">
        <div className="md-rail-brand">
          <span className="md-brand-mark" aria-hidden="true">
            <BikeIcon size={22} />
          </span>
          <div className="md-brand-text">
            <span className="md-brand-title">Inside Ride</span>
            <span className="md-brand-sub">ANT+ Bench</span>
          </div>
        </div>

        <div className="md-rail-fab-wrap">
          <button
            type="button"
            className={`md-fab ${ant.stickConnected ? 'connected' : ''}`}
            onClick={handleToggleUsb}
            disabled={(!ant.stickConnected && !ant.webUsbSupported) || ant.busy}
            title={ant.stickConnected ? 'Disconnect ANT+ USB Stick' : 'Connect ANT+ USB Stick'}
          >
            <UsbIcon size={22} />
            <span className="md-fab-label">
              {ant.stickConnected ? 'Disconnect USB' : 'Connect ANT+'}
            </span>
          </button>
        </div>

        <nav className="md-rail-destinations" role="tablist" aria-orientation="vertical">
          {NAV_ITEMS.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                className={`md-rail-item ${active ? 'active' : ''}`}
                onClick={() => setActiveTab(item.id)}
              >
                <span className="md-rail-indicator">{renderNavIcon(item.id)}</span>
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="md-rail-footer">
          <div className="md-rail-status-card">
            <div className="md-rail-status-row">
              <span className={`md-status-dot ${ant.stickConnected ? 'ok' : ''}`} />
              <span>{ant.stickConnected ? ant.stickName : 'USB Disconnected'}</span>
            </div>
            {ant.activeDevice && (
              <div className="md-rail-status-row">
                <span className={`md-status-dot ${devicePillClass}`} />
                <span>
                  Roller {ant.activeDevice.deviceId || 'Any'}
                  {devicePillStatus}
                </span>
              </div>
            )}
            {ant.powerMeterDevice && (
              <div className="md-rail-status-row">
                <span
                  className={`md-status-dot ${
                    ant.powerMeterConnectionState === 'connected'
                      ? 'ok'
                      : ant.powerMeterConnectionState === 'searching'
                        ? 'warn'
                        : 'danger'
                  }`}
                />
                <span>
                  PM {ant.powerMeterDevice.deviceId || 'Any'}
                  {ant.powerMeterConnectionState === 'connected' &&
                  ant.powerMeterTelemetry?.instantPowerW !== undefined
                    ? ` · ${ant.powerMeterTelemetry.instantPowerW} W`
                    : ''}
                </span>
              </div>
            )}
          </div>

          <div className="md-rail-footer-bar">
            <span className="md-rail-version" title={`Inside Ride ANT+ Bench ${appVersionLabel}`}>
              {appVersionLabel}
            </span>
            <button
              type="button"
              className="md-icon-btn"
              onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
              aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
              title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
            >
              {theme === 'dark' ? <SunIcon size={20} /> : <MoonIcon size={20} />}
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content Shell */}
      <div className="md-main-wrap">
        {/* M3 Top App Bar */}
        <header className="md-top-app-bar">
          <div className="md-top-bar-leading">
            <span className="md-brand-mark md-mobile-brand" aria-hidden="true">
              <BikeIcon size={20} />
            </span>
            <h1 className="md-top-bar-title">{currentNav.title}</h1>
          </div>

          <div className="md-top-bar-actions">
            <span className={`md-chip ${ant.stickConnected ? 'ok' : ''}`}>
              <UsbIcon size={16} />
              {ant.stickConnected ? ant.stickName : 'USB Off'}
            </span>

            {ant.activeDevice && (
              <span className={`md-chip ${devicePillClass}`}>
                <SensorsIcon size={16} />
                Roller {ant.activeDevice.deviceId || 'Wildcard'} ·{' '}
                {DEVICE_TYPE_LABELS[ant.activeDevice.deviceType] ??
                  `0x${ant.activeDevice.deviceType.toString(16)}`}
                {devicePillStatus}
              </span>
            )}

            {ant.activeDevice &&
              ant.bootDiagnostics &&
              (ant.rebootDetectedInSession ||
                ant.bootDiagnostics.bootCount > 1 ||
                ant.bootDiagnostics.hasErrorReset) && (
                <span
                  className={`md-chip ${
                    ant.bootDiagnostics.hasErrorReset || ant.rebootDetectedInSession
                      ? 'danger'
                      : 'warn'
                  }`}
                  title={`Boot #${ant.bootDiagnostics.bootCount} · ${describeResetReasons(
                    ant.bootDiagnostics.resetReasonMask,
                  )
                    .map((r) => `${r.title} (${r.code})`)
                    .join(' + ')} · ${
                    ant.bootDiagnostics.lastErrorCode !== 0 || ant.bootDiagnostics.lastLine !== 0
                      ? `${describeNrfErrorCode(ant.bootDiagnostics.lastErrorCode).name} (${
                          describeNrfErrorCode(ant.bootDiagnostics.lastErrorCode).hex
                        }${ant.bootDiagnostics.lastLine > 0 ? ` @ line ${ant.bootDiagnostics.lastLine}` : ''})`
                      : 'No firmware fault'
                  } · Uptime: ${formatBootUptime(
                    ant.bootDiagnostics.uptimeS,
                    ant.bootDiagnostics.uptimeSaturated,
                  )}`}
                >
                  <WarningIcon size={15} />
                  {ant.rebootDetectedInSession
                    ? 'Rebooted'
                    : `Boot #${ant.bootDiagnostics.bootCount}`}
                  {ant.bootDiagnostics.hasErrorReset
                    ? ` · ${describeNrfErrorCode(ant.bootDiagnostics.lastErrorCode).name}`
                    : ''}
                </span>
              )}

            {ant.powerMeterDevice && (
              <span className={`md-chip ${pmPillClass}`}>
                <BoltIcon size={16} />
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

            {ant.stickConnected &&
              (!ant.recording ? (
                <button
                  type="button"
                  className="md-btn md-btn-tonal sm"
                  onClick={() => void ant.startRecording(true)}
                  title={
                    ant.fileSystemSaveSupported
                      ? 'Stream all ANT+ messages to a .jsonl file on disk'
                      : 'Record all ANT+ messages and download as .jsonl when stopped'
                  }
                >
                  <RecordDotIcon size={14} />
                  Record ANT Log
                </button>
              ) : (
                <button
                  type="button"
                  className="md-btn md-btn-danger sm"
                  onClick={() => void ant.stopRecording()}
                  title={`Recording to ${ant.recordingFilename}`}
                >
                  <StopIcon size={14} />
                  Stop Rec ({ant.recordedPacketCount.toLocaleString()})
                </button>
              ))}

            <button
              type="button"
              className={`md-btn sm md-mobile-usb-btn ${
                ant.stickConnected ? 'md-btn-danger' : 'md-btn-filled'
              }`}
              onClick={handleToggleUsb}
              disabled={(!ant.stickConnected && !ant.webUsbSupported) || ant.busy}
            >
              <UsbIcon size={16} />
              {ant.stickConnected ? 'Disconnect' : 'Connect USB'}
            </button>

            <button
              type="button"
              className="md-icon-btn md-mobile-usb-btn"
              onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
              aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
              title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
            >
              {theme === 'dark' ? <SunIcon size={20} /> : <MoonIcon size={20} />}
            </button>
          </div>
        </header>

        <main className="md-content">
          {!ant.webUsbSupported && (
            <div className="md-banner error" role="alert">
              <span className="md-banner-icon">
                <WarningIcon size={20} />
              </span>
              <span>
                WebUSB is unavailable in this browser. Open this PWA in Chrome, Chromium, Edge, or
                Brave (desktop or Android with USB-C OTG).
              </span>
            </div>
          )}

          {ant.error && (
            <div className="md-banner error" role="alert">
              <span className="md-banner-icon">
                <WarningIcon size={20} />
              </span>
              <span>{ant.error}</span>
            </div>
          )}

          {pwaNeedRefresh && (
            <div className="md-banner update" role="status" aria-live="polite">
              <span className="md-banner-icon">
                <InfoIcon size={18} />
              </span>
              <span>A new version of Inside Ride ANT+ Bench is ready.</span>
              <div className="md-banner-actions">
                <button
                  type="button"
                  className="md-btn md-btn-filled sm"
                  onClick={() => void updateServiceWorker(true)}
                >
                  Reload to update
                </button>
                <button
                  type="button"
                  className="md-btn md-btn-text sm"
                  onClick={() => setPwaNeedRefresh(false)}
                >
                  Later
                </button>
              </div>
            </div>
          )}

          <div className="md-banner info" role="status" aria-live="polite">
            <span className="md-banner-icon">
              <InfoIcon size={18} />
            </span>
            <span>{ant.statusMessage}</span>
          </div>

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
          ) : activeTab === 'explorer' ? (
            <ServoModelExplorerView
              activeDevice={ant.activeDevice}
              extraInfo={ant.extraInfo}
              telemetry={ant.telemetry}
              legacyCal={ant.legacyCal}
              fecSettings={ant.fecSettings}
              fecUserConfig={ant.fecUserConfig}
              fecPowerAdjust={ant.fecPowerAdjust}
              weightUnit={weightUnit}
              onWeightUnitChange={handleWeightUnitChange}
            />
          ) : (
            <div className="md-grid">
              {/* 1. Scan & Connect */}
              <section className="md-card">
                <div className="md-card-header">
                  <div className="md-card-title-group">
                    <span className="md-card-icon">
                      <SensorsIcon size={22} />
                    </span>
                    <h2>Scan &amp; Connect</h2>
                  </div>
                  <div className="md-row">
                    <MdSwitch
                      checked={showAllDevices}
                      onChange={setShowAllDevices}
                      label="All ANT+"
                    />
                    {!ant.scanning ? (
                      <button
                        type="button"
                        className="md-btn md-btn-filled sm"
                        onClick={() => void ant.startScan()}
                        disabled={!ant.stickConnected || ant.busy}
                      >
                        Scan
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="md-btn md-btn-tonal sm"
                        onClick={() => void ant.stopScan()}
                      >
                        Stop Scan
                      </button>
                    )}
                  </div>
                </div>

                <div className="md-list">
                  {listedDevices.length === 0 ? (
                    <div className="md-muted">
                      {ant.scanning
                        ? 'Listening for ANT+ broadcasts…'
                        : 'Select Scan to discover nearby rollers, or connect manually below.'}
                    </div>
                  ) : (
                    listedDevices.map((d) => {
                      const isSelectedRoller =
                        ant.activeDevice?.deviceId === d.deviceId &&
                        ant.activeDevice?.deviceType === d.deviceType;
                      const isSelectedPm =
                        ant.powerMeterDevice?.deviceId === d.deviceId &&
                        ant.powerMeterDevice?.deviceType === d.deviceType;
                      const itemToneClass = isSelectedRoller
                        ? ant.deviceConnectionState === 'connected'
                          ? 'selected-ok'
                          : ant.deviceConnectionState === 'searching'
                            ? 'selected-warn'
                            : 'selected-danger'
                        : isSelectedPm
                          ? ant.powerMeterConnectionState === 'connected'
                            ? 'selected-pm'
                            : ant.powerMeterConnectionState === 'searching'
                              ? 'selected-warn'
                              : 'selected-danger'
                          : '';
                      return (
                        <div
                          className={`md-list-item ${itemToneClass}`}
                          key={`${d.deviceId}-${d.deviceType}`}
                        >
                          <div className="md-list-leading">
                            <span className="md-list-avatar">
                              {d.deviceType === DeviceType.BIKE_POWER ? (
                                <BoltIcon size={20} />
                              ) : (
                                <SensorsIcon size={20} />
                              )}
                            </span>
                            <div className="md-list-text">
                              <span className="md-list-headline">
                                ID {d.deviceId || 'Wildcard'}
                              </span>
                              <span className="md-list-supporting">
                                {DEVICE_TYPE_LABELS[d.deviceType] ??
                                  `0x${d.deviceType.toString(16)}`}
                                {(() => {
                                  const sig = getSignalInfo(d);
                                  if (!sig) return null;
                                  return (
                                    <span
                                      className={`md-signal-badge level-${sig.level}`}
                                      title={sig.title}
                                      aria-label={sig.title}
                                    >
                                      <SignalBarsIcon level={sig.level} size={15} />
                                    </span>
                                  );
                                })()}
                              </span>
                            </div>
                          </div>

                          {isSelectedRoller ? (
                            <div className="md-row">
                              {ant.deviceConnectionState === 'connected' && (
                                <span className="md-chip ok">Roller Connected</span>
                              )}
                              {ant.deviceConnectionState === 'searching' && (
                                <span className="md-chip warn">Searching…</span>
                              )}
                              {ant.deviceConnectionState === 'lost' && (
                                <>
                                  <span className="md-chip danger">No signal</span>
                                  <button
                                    type="button"
                                    className="md-btn md-btn-filled sm"
                                    onClick={() => void ant.connectDevice(d.deviceId, d.deviceType)}
                                    disabled={ant.busy}
                                  >
                                    Reconnect
                                  </button>
                                </>
                              )}
                              <button
                                type="button"
                                className="md-btn md-btn-outlined sm"
                                onClick={() => void ant.disconnectDevice()}
                                disabled={ant.busy}
                              >
                                Disconnect
                              </button>
                            </div>
                          ) : isSelectedPm ? (
                            <div className="md-row">
                              {ant.powerMeterConnectionState === 'connected' && (
                                <span className="md-chip tertiary">
                                  PM Connected
                                  {ant.powerMeterTelemetry?.instantPowerW !== undefined
                                    ? ` · ${ant.powerMeterTelemetry.instantPowerW} W`
                                    : ''}
                                </span>
                              )}
                              {ant.powerMeterConnectionState === 'searching' && (
                                <span className="md-chip warn">PM Searching…</span>
                              )}
                              {ant.powerMeterConnectionState === 'lost' && (
                                <>
                                  <span className="md-chip danger">PM No signal</span>
                                  <button
                                    type="button"
                                    className="md-btn md-btn-filled sm"
                                    onClick={() => void ant.connectPowerMeter(d.deviceId)}
                                    disabled={ant.busy}
                                  >
                                    Reconnect
                                  </button>
                                </>
                              )}
                              <button
                                type="button"
                                className="md-btn md-btn-outlined sm"
                                onClick={() => void ant.disconnectPowerMeter()}
                                disabled={ant.busy}
                              >
                                Disconnect
                              </button>
                            </div>
                          ) : (
                            <div className="md-row">
                              {!ant.activeDevice && (
                                <button
                                  type="button"
                                  className="md-btn md-btn-filled sm"
                                  onClick={() => void ant.connectDevice(d.deviceId, d.deviceType)}
                                  disabled={ant.busy}
                                >
                                  Connect Roller
                                </button>
                              )}
                              {d.deviceType === DeviceType.BIKE_POWER && !ant.powerMeterDevice && (
                                <button
                                  type="button"
                                  className="md-btn md-btn-tonal sm"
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

                <div className="md-field-group">
                  <span className="md-field-label">Direct Connect Roller</span>
                  <div className="md-field-row">
                    <input
                      type="number"
                      className="md-input"
                      value={manualId}
                      onChange={(e) => setManualId(e.target.value)}
                      placeholder="ID (0=any)"
                      style={{ width: 112 }}
                    />
                    <select
                      className="md-select"
                      value={manualType}
                      onChange={(e) => setManualType(Number(e.target.value))}
                    >
                      <option value={DeviceType.BIKE_POWER}>Bike Power (0x0B)</option>
                      <option value={DeviceType.FEC}>FE-C (0x11)</option>
                    </select>
                    <button
                      type="button"
                      className="md-btn md-btn-tonal sm"
                      onClick={() => void ant.connectDevice(Number(manualId) || 0, manualType)}
                      disabled={!ant.stickConnected || ant.busy || Boolean(ant.activeDevice)}
                      title={
                        ant.activeDevice
                          ? 'Disconnect the current roller before connecting another'
                          : undefined
                      }
                    >
                      Connect
                    </button>
                  </div>
                </div>

                <div className="md-field-group">
                  <span className="md-field-label">External Power Meter (ANT+ Channel 1)</span>
                  <div className="md-field-row">
                    <input
                      type="number"
                      className="md-input"
                      value={manualPmId}
                      onChange={(e) => setManualPmId(e.target.value)}
                      placeholder="PM ID (0=any)"
                      style={{ width: 120 }}
                    />
                    <button
                      type="button"
                      className="md-btn md-btn-tonal sm"
                      onClick={() => void ant.connectPowerMeter(Number(manualPmId) || 0)}
                      disabled={!ant.stickConnected || ant.busy || Boolean(ant.powerMeterDevice)}
                      title={
                        ant.powerMeterDevice
                          ? 'Unpair the current power meter before pairing another'
                          : 'Open ANT+ Channel 1 for an external Bike Power meter'
                      }
                    >
                      Pair PM
                    </button>
                    {ant.powerMeterDevice && (
                      <button
                        type="button"
                        className="md-btn md-btn-outlined sm"
                        onClick={() => void ant.disconnectPowerMeter()}
                        disabled={ant.busy}
                      >
                        Unpair PM
                      </button>
                    )}
                  </div>
                </div>
              </section>

              {/* 2. Servo & Resistance Mode */}
              <section className="md-card">
                <div className="md-card-header">
                  <div className="md-card-title-group">
                    <span className="md-card-icon">
                      <SpeedIcon size={22} />
                    </span>
                    <h2>Servo &amp; Resistance Mode</h2>
                  </div>
                  <button
                    type="button"
                    className="md-btn md-btn-tonal sm"
                    onClick={() => void ant.blinkLed()}
                    disabled={!ant.activeDevice || ant.busy}
                  >
                    Blink LED
                  </button>
                </div>

                <div className="md-metrics">
                  <div className="md-metric hero-card">
                    <div className="md-metric-label">Servo Pos</div>
                    <div className="md-metric-value hero">
                      {ant.extraInfo ? ant.extraInfo.servoPosition : '—'}
                    </div>
                  </div>
                  <div className="md-metric">
                    <div className="md-metric-label">Temp</div>
                    <div className="md-metric-value">
                      {ant.extraInfo ? `${ant.extraInfo.temperature}°C` : '—'}
                    </div>
                  </div>
                  <div className="md-metric">
                    <div className="md-metric-label">Mode / Target</div>
                    <div className="md-metric-value" style={{ fontSize: '1.05rem' }}>
                      {ant.extraInfo
                        ? `${RESISTANCE_MODE_LABELS[ant.extraInfo.resistanceMode] ?? ant.extraInfo.resistanceMode} (${ant.extraInfo.target})`
                        : '—'}
                    </div>
                  </div>
                  <div className="md-metric">
                    <div className="md-metric-label">Power</div>
                    <div className="md-metric-value tone-primary">
                      {ant.telemetry.instantPowerW !== undefined
                        ? `${ant.telemetry.instantPowerW}W`
                        : '—'}
                    </div>
                  </div>
                </div>

                <div className="md-field-group">
                  <span className="md-field-label">Trainer Mode</span>
                  <div className="md-segmented" role="group" aria-label="Trainer control mode">
                    {(
                      [
                        ['servo', 'Direct Servo'],
                        ['erg', 'ERG (W)'],
                        ['resistance', 'Basic (%)'],
                        ['grade', 'Grade (%)'],
                      ] as const
                    ).map(([mode, label]) => {
                      const selected = trainerMode === mode;
                      return (
                        <button
                          key={mode}
                          type="button"
                          className={`md-segmented-btn ${selected ? 'selected' : ''}`}
                          onClick={() => setTrainerMode(mode)}
                          disabled={mode !== 'servo' && !isFec}
                          title={
                            mode !== 'servo' && !isFec
                              ? 'Requires FE-C (0x11) connection'
                              : undefined
                          }
                        >
                          {selected && <CheckIcon size={16} />}
                          {label}
                        </button>
                      );
                    })}
                  </div>

                  {trainerMode === 'servo' && (
                    <>
                      <input
                        type="range"
                        className="md-slider"
                        min={SERVO_LIMITS.MAX_RESISTANCE}
                        max={SERVO_LIMITS.PARKED_OFF}
                        step={10}
                        value={Math.min(
                          SERVO_LIMITS.PARKED_OFF,
                          Math.max(SERVO_LIMITS.MAX_RESISTANCE, servoInput),
                        )}
                        onChange={(e) => setServoInput(Number(e.target.value))}
                        aria-label="Servo target position"
                      />
                      <div className="md-row">
                        <input
                          type="number"
                          className={`md-input ${servoErr ? 'invalid' : ''}`}
                          aria-invalid={servoErr ? true : undefined}
                          min={699}
                          max={2107}
                          value={servoInput}
                          onChange={(e) => setServoInput(Number(e.target.value))}
                          style={{ width: 108 }}
                        />
                        <button
                          type="button"
                          className="md-btn md-btn-filled"
                          onClick={() => void ant.moveServo(servoInput)}
                          disabled={!ant.activeDevice || ant.busy || servoErr !== null}
                        >
                          Move Servo
                        </button>
                        <button
                          type="button"
                          className="md-btn md-btn-tonal sm"
                          onClick={() => {
                            setServoInput(SERVO_LIMITS.MAX_RESISTANCE);
                            void ant.moveServo(SERVO_LIMITS.MAX_RESISTANCE);
                          }}
                          disabled={!ant.activeDevice || ant.busy}
                        >
                          800 (Max)
                        </button>
                        <button
                          type="button"
                          className="md-btn md-btn-tonal sm"
                          onClick={() => {
                            setServoInput(SERVO_LIMITS.MIN_RESISTANCE);
                            void ant.moveServo(SERVO_LIMITS.MIN_RESISTANCE);
                          }}
                          disabled={!ant.activeDevice || ant.busy}
                        >
                          1600 (Min)
                        </button>
                        <button
                          type="button"
                          className="md-btn md-btn-outlined sm"
                          onClick={() => {
                            setServoInput(SERVO_LIMITS.PARKED_OFF);
                            void ant.moveServo(SERVO_LIMITS.PARKED_OFF);
                          }}
                          disabled={!ant.activeDevice || ant.busy}
                        >
                          2000 (Park)
                        </button>
                      </div>
                      {servoErr && <span className="md-field-error">{servoErr}</span>}
                    </>
                  )}

                  {trainerMode === 'erg' && (
                    <div className="md-stack" style={{ gap: 4 }}>
                      <div className="md-field-row">
                        <input
                          type="number"
                          className={`md-input md-input-flex ${ergErr ? 'invalid' : ''}`}
                          aria-invalid={ergErr ? true : undefined}
                          min={0}
                          max={4000}
                          step={5}
                          value={powerInput}
                          onChange={(e) => setPowerInput(e.target.value)}
                          placeholder="Watts"
                        />
                        <button
                          type="button"
                          className="md-btn md-btn-filled"
                          onClick={() => void ant.setTargetPower(Number(powerInput))}
                          disabled={!ant.activeDevice || ant.busy || ergErr !== null}
                        >
                          Set ERG ({powerInput} W)
                        </button>
                      </div>
                      {ergErr && <span className="md-field-error">{ergErr}</span>}
                    </div>
                  )}

                  {trainerMode === 'resistance' && (
                    <div className="md-stack" style={{ gap: 4 }}>
                      <div className="md-field-row">
                        <input
                          type="number"
                          className={`md-input md-input-flex ${basicErr ? 'invalid' : ''}`}
                          aria-invalid={basicErr ? true : undefined}
                          min={0}
                          max={100}
                          step={0.5}
                          value={resInput}
                          onChange={(e) => setResInput(e.target.value)}
                          placeholder="0..100%"
                        />
                        <button
                          type="button"
                          className="md-btn md-btn-filled"
                          onClick={() => void ant.setBasicResistance(Number(resInput))}
                          disabled={!ant.activeDevice || ant.busy || basicErr !== null}
                        >
                          Set Resistance ({resInput}%)
                        </button>
                      </div>
                      {basicErr && <span className="md-field-error">{basicErr}</span>}
                    </div>
                  )}

                  {trainerMode === 'grade' && (
                    <div className="md-stack" style={{ gap: 4 }}>
                      <div className="md-field-row">
                        <input
                          type="number"
                          className={`md-input md-input-flex ${gradeErr ? 'invalid' : ''}`}
                          aria-invalid={gradeErr ? true : undefined}
                          min={-200}
                          max={200}
                          step={0.5}
                          value={gradeInput}
                          onChange={(e) => setGradeInput(e.target.value)}
                          placeholder="Grade %"
                        />
                        <button
                          type="button"
                          className="md-btn md-btn-filled"
                          onClick={() => void ant.setTrackResistance(Number(gradeInput))}
                          disabled={!ant.activeDevice || ant.busy || gradeErr !== null}
                        >
                          Set Grade ({gradeInput}%)
                        </button>
                      </div>
                      {gradeErr && <span className="md-field-error">{gradeErr}</span>}
                    </div>
                  )}
                </div>
              </section>

              {/* 3. Firmware & Calibration */}
              <section className="md-card md-span-2">
                <div className="md-card-header">
                  <div className="md-card-title-group">
                    <span className="md-card-icon">
                      <MemoryIcon size={22} />
                    </span>
                    <h2>Firmware &amp; Calibration</h2>
                  </div>
                  <div className="md-row">
                    <button
                      type="button"
                      className="md-btn md-btn-outlined sm"
                      onClick={() => setShowSettingsRef(true)}
                    >
                      <InfoIcon size={16} />
                      Settings Reference
                    </button>
                    <MdSwitch
                      checked={persistSettings}
                      onChange={setPersistSettings}
                      label="Persist to Flash"
                    />
                    <button
                      type="button"
                      className="md-btn md-btn-filled sm"
                      onClick={() => void ant.readAllCalibration()}
                      disabled={!ant.activeDevice || ant.busy}
                    >
                      Read All from Device
                    </button>
                    <button
                      type="button"
                      className="md-btn md-btn-tonal sm"
                      onClick={handleBackupSettings}
                      disabled={!hasSettingsToBackup || ant.busy}
                      title="Download current device settings as JSON"
                    >
                      Backup JSON
                    </button>
                    <button
                      type="button"
                      className="md-btn md-btn-outlined sm"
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

                <div className="md-metrics">
                  <div className="md-metric">
                    <div className="md-metric-label">Firmware</div>
                    <div className="md-metric-value">{ant.productInfo?.swRevision ?? '—'}</div>
                  </div>
                  <div className="md-metric">
                    <div className="md-metric-label">Serial</div>
                    <div className="md-metric-value">
                      {ant.productInfo ? ant.productInfo.serialNumber : '—'}
                    </div>
                  </div>
                  <div className="md-metric">
                    <div className="md-metric-label">HW / Model</div>
                    <div className="md-metric-value">
                      {ant.manufacturerInfo
                        ? `${ant.manufacturerInfo.hwRevision} / ${ant.manufacturerInfo.modelNumber}`
                        : '—'}
                    </div>
                  </div>
                  <div className="md-metric">
                    <div className="md-metric-label">Battery</div>
                    <div className="md-metric-value">
                      {ant.batteryStatus
                        ? `${ant.batteryStatus.voltage.toFixed(2)}V (${ant.batteryStatus.statusLabel})`
                        : '—'}
                    </div>
                  </div>
                  {!isFec && (
                    <div className="md-metric">
                      <div className="md-metric-label">Last Error</div>
                      <div className="md-metric-value">
                        {ant.legacyCal.lastError !== undefined ? ant.legacyCal.lastError : '—'}
                      </div>
                    </div>
                  )}
                </div>

                {!isFec ? (
                  <>
                    <div className="md-form-grid">
                      <fieldset
                        className="md-field-group"
                        disabled={
                          !ant.activeDevice ||
                          ant.busy ||
                          ant.legacyCal.totalWeightKg === undefined
                        }
                      >
                        <div className="md-row" style={{ justifyContent: 'space-between' }}>
                          <label className="md-field-label">
                            Rider &amp; Bike Weight {weightUnit} (Subpage 18
                            {legacyTotalKg !== undefined
                              ? ` · Total ${formatWeightFromKg(legacyTotalKg, weightUnit)} ${weightUnit}`
                              : ''}
                            )
                          </label>
                          <div className="md-row" style={{ gap: 4 }}>
                            <button
                              type="button"
                              className={`md-filter-chip ${weightUnit === 'kg' ? 'selected' : ''}`}
                              style={{ minHeight: 26, padding: '0 8px', fontSize: '0.75rem' }}
                              onClick={() => handleWeightUnitChange('kg')}
                            >
                              kg
                            </button>
                            <button
                              type="button"
                              className={`md-filter-chip ${weightUnit === 'lbs' ? 'selected' : ''}`}
                              style={{ minHeight: 26, padding: '0 8px', fontSize: '0.75rem' }}
                              onClick={() => handleWeightUnitChange('lbs')}
                            >
                              lbs
                            </button>
                          </div>
                        </div>
                        <div className="md-row" style={{ alignItems: 'flex-start' }}>
                          <div className="md-stack" style={{ gap: 4, flex: 1, minWidth: 96 }}>
                            <span className="md-field-label">Rider Weight ({weightUnit})</span>
                            <input
                              type="number"
                              className={`md-input ${legacyRiderWeightErr ? 'invalid' : ''}`}
                              aria-invalid={legacyRiderWeightErr ? true : undefined}
                              step={weightUnit === 'lbs' ? '0.1' : '0.01'}
                              placeholder={weightUnit === 'lbs' ? 'e.g. 167.5' : 'e.g. 76.00'}
                              value={weightInput}
                              onChange={(e) => setWeightInput(e.target.value)}
                              style={{ width: '100%' }}
                            />
                            {legacyRiderWeightErr && (
                              <span className="md-field-error">{legacyRiderWeightErr}</span>
                            )}
                          </div>
                          <div className="md-stack" style={{ gap: 4, flex: 1, minWidth: 96 }}>
                            <span className="md-field-label">Bike Weight ({weightUnit})</span>
                            <input
                              type="number"
                              className={`md-input ${legacyBikeWeightErr ? 'invalid' : ''}`}
                              aria-invalid={legacyBikeWeightErr ? true : undefined}
                              step={weightUnit === 'lbs' ? '0.1' : '0.01'}
                              placeholder={weightUnit === 'lbs' ? 'e.g. 19.8' : 'e.g. 9.00'}
                              value={bikeWeightInput}
                              onChange={(e) => setBikeWeightInput(e.target.value)}
                              style={{ width: '100%' }}
                            />
                            {legacyBikeWeightErr && (
                              <span className="md-field-error">{legacyBikeWeightErr}</span>
                            )}
                          </div>
                          <button
                            type="button"
                            className="md-btn md-btn-tonal sm"
                            style={{ marginTop: 20 }}
                            onClick={() => {
                              if (legacyTotalKg !== undefined) void ant.writeLegacyWeight(legacyTotalKg);
                            }}
                            disabled={
                              legacyRiderWeightErr !== null ||
                              legacyBikeWeightErr !== null ||
                              legacyTotalWeightErr !== null ||
                              legacyTotalKg === undefined
                            }
                          >
                            Write
                          </button>
                        </div>
                        {legacyTotalWeightErr && (
                          <span className="md-field-error">Total: {legacyTotalWeightErr}</span>
                        )}
                      </fieldset>

                      <fieldset
                        className="md-field-group"
                        disabled={
                          !ant.activeDevice || ant.busy || ant.legacyCal.wheelSizeMm === undefined
                        }
                      >
                        <label className="md-field-label">Wheel Size mm (Subpage 19)</label>
                        <div className="md-field-row">
                          <input
                            type="number"
                            className={`md-input md-input-flex ${legacyWheelErr ? 'invalid' : ''}`}
                            aria-invalid={legacyWheelErr ? true : undefined}
                            min={1000}
                            max={3000}
                            step={1}
                            placeholder="e.g. 2096"
                            value={wheelMm}
                            onChange={(e) => setWheelMm(e.target.value)}
                          />
                          <button
                            type="button"
                            className="md-btn md-btn-tonal sm"
                            onClick={() => void ant.writeLegacyWheelSize(Number(wheelMm))}
                            disabled={!wheelMm || legacyWheelErr !== null}
                          >
                            Write
                          </button>
                        </div>
                        {legacyWheelErr && <span className="md-field-error">{legacyWheelErr}</span>}
                      </fieldset>

                      <fieldset
                        className="md-field-group"
                        disabled={
                          !ant.activeDevice || ant.busy || ant.legacyCal.servoOffset === undefined
                        }
                      >
                        <label className="md-field-label">
                          Servo Offset ({SERVO_OFFSET_MIN_LEGACY}–{SERVO_OFFSET_MAX} · Subpage 23)
                        </label>
                        <div className="md-field-row">
                          <input
                            type="text"
                            inputMode="numeric"
                            className={`md-input md-input-flex ${legacyServoOffsetErr ? 'invalid' : ''}`}
                            aria-invalid={legacyServoOffsetErr ? true : undefined}
                            placeholder="0"
                            value={servoOffset}
                            onChange={(e) => {
                              const cleaned = e.target.value
                                .replace(/[^0-9-]/g, '')
                                .replace(/(?!^)-/g, '');
                              setServoOffset(cleaned);
                            }}
                          />
                          <button
                            type="button"
                            className="md-btn md-btn-tonal sm"
                            onClick={() => void ant.writeLegacyServoOffset(Number(servoOffset))}
                            disabled={
                              !servoOffset || servoOffset === '-' || legacyServoOffsetErr !== null
                            }
                          >
                            Write
                          </button>
                        </div>
                        {legacyServoOffsetErr && <span className="md-field-error">{legacyServoOffsetErr}</span>}
                      </fieldset>

                      <fieldset
                        className="md-field-group"
                        disabled={!ant.activeDevice || ant.busy || ant.legacyCal.drag === undefined}
                      >
                        <label className="md-field-label">
                          Drag Coeff (Subpage 30 — float32)
                        </label>
                        <div className="md-field-row">
                          <input
                            type="number"
                            className={`md-input md-input-flex ${legacyDragErr ? 'invalid' : ''}`}
                            aria-invalid={legacyDragErr ? true : undefined}
                            step="0.0001"
                            placeholder="e.g. 0.015728"
                            value={dragVal}
                            onChange={(e) => setDragVal(e.target.value)}
                          />
                          <button
                            type="button"
                            className="md-btn md-btn-tonal sm"
                            onClick={() => void ant.writeLegacyDrag(Number(dragVal))}
                            disabled={!dragVal || legacyDragErr !== null}
                          >
                            Write
                          </button>
                        </div>
                        {legacyDragErr && <span className="md-field-error">{legacyDragErr}</span>}
                      </fieldset>

                      <fieldset
                        className="md-field-group"
                        disabled={!ant.activeDevice || ant.busy || ant.legacyCal.rr === undefined}
                      >
                        <label className="md-field-label">
                          Rolling Resistance RR (Subpage 31 — float32)
                        </label>
                        <div className="md-field-row">
                          <input
                            type="number"
                            className={`md-input md-input-flex ${legacyRrErr ? 'invalid' : ''}`}
                            aria-invalid={legacyRrErr ? true : undefined}
                            step="0.0001"
                            placeholder="e.g. 15.018"
                            value={rrVal}
                            onChange={(e) => setRrVal(e.target.value)}
                          />
                          <button
                            type="button"
                            className="md-btn md-btn-tonal sm"
                            onClick={() => void ant.writeLegacyRr(Number(rrVal))}
                            disabled={!rrVal || legacyRrErr !== null}
                          >
                            Write
                          </button>
                        </div>
                        {legacyRrErr && <span className="md-field-error">{legacyRrErr}</span>}
                      </fieldset>

                      <fieldset
                        className="md-field-group"
                        disabled={
                          !ant.activeDevice || ant.busy || ant.legacyCal.gapOffset === undefined
                        }
                      >
                        <label className="md-field-label">Magnet Gap Offset (Subpage 32)</label>
                        <div className="md-field-row">
                          <input
                            type="number"
                            className={`md-input md-input-flex ${legacyGapErr ? 'invalid' : ''}`}
                            aria-invalid={legacyGapErr ? true : undefined}
                            step="0.01"
                            placeholder="e.g. 0.00"
                            value={gapOffset}
                            onChange={(e) => setGapOffset(e.target.value)}
                          />
                          <button
                            type="button"
                            className="md-btn md-btn-tonal sm"
                            onClick={() => void ant.writeLegacyGapOffset(Number(gapOffset))}
                            disabled={!gapOffset || legacyGapErr !== null}
                          >
                            Write
                          </button>
                        </div>
                        {legacyGapErr && <span className="md-field-error">{legacyGapErr}</span>}
                      </fieldset>
                    </div>

                    <fieldset
                      className="md-field-group"
                      disabled={
                        !ant.activeDevice || ant.busy || ant.legacyCal.settingsFlags === undefined
                      }
                    >
                      <label className="md-field-label">
                        Settings Flags (Subpage 17 — 0x{settingsFlags.toString(16).toUpperCase()})
                      </label>
                      <div className="md-choice-grid md-choice-grid-detailed">
                        {SETTINGS_OPTIONS.map((opt) => (
                          <label className="md-choice-item md-choice-item-detailed" key={opt.bit}>
                            <input
                              type="checkbox"
                              checked={(settingsFlags & opt.bit) !== 0}
                              onChange={() => toggleSettingBit(opt.bit)}
                            />
                            <span className="md-choice-copy">
                              <span className="md-choice-title">{opt.label}</span>
                              <span className="md-choice-desc">{opt.description}</span>
                            </span>
                          </label>
                        ))}
                      </div>
                      <div className="md-row">
                        <button
                          type="button"
                          className="md-btn md-btn-filled sm"
                          onClick={() =>
                            void ant.writeLegacySettings(settingsFlags, persistSettings)
                          }
                        >
                          Write Settings
                        </button>
                      </div>
                    </fieldset>
                  </>
                ) : (
                  <div className="md-form-grid">
                    <fieldset
                      className="md-field-group"
                      disabled={!ant.activeDevice || ant.busy || ant.fecSettings === null}
                    >
                      <label className="md-field-label">
                        FE-C IRT Settings (Page 0xF2)
                        {ant.fecSettings === null ? ' — Select Read All' : ''}
                      </label>
                      <div className="md-row" style={{ alignItems: 'flex-start' }}>
                        <div className="md-stack" style={{ gap: 4 }}>
                          <span className="md-field-label">Drag</span>
                          <input
                            type="number"
                            className={`md-input ${fecDragErr ? 'invalid' : ''}`}
                            aria-invalid={fecDragErr ? true : undefined}
                            step="0.0001"
                            placeholder="Drag"
                            value={dragVal}
                            onChange={(e) => setDragVal(e.target.value)}
                            style={{ width: 108 }}
                          />
                          {fecDragErr && <span className="md-field-error">{fecDragErr}</span>}
                        </div>
                        <div className="md-stack" style={{ gap: 4 }}>
                          <span className="md-field-label">RR</span>
                          <input
                            type="number"
                            className={`md-input ${fecRrErr ? 'invalid' : ''}`}
                            aria-invalid={fecRrErr ? true : undefined}
                            step="0.0001"
                            placeholder="RR"
                            value={rrVal}
                            onChange={(e) => setRrVal(e.target.value)}
                            style={{ width: 108 }}
                          />
                          {fecRrErr && <span className="md-field-error">{fecRrErr}</span>}
                        </div>
                        <div className="md-stack" style={{ gap: 4 }}>
                          <span className="md-field-label">
                            Servo Offset ({SERVO_OFFSET_MIN_FEC}–{SERVO_OFFSET_MAX})
                          </span>
                          <input
                            type="text"
                            inputMode="numeric"
                            pattern="[0-9]*"
                            className={`md-input ${fecServoOffsetErr ? 'invalid' : ''}`}
                            aria-invalid={fecServoOffsetErr ? true : undefined}
                            placeholder="0"
                            value={servoOffset}
                            onChange={(e) => setServoOffset(e.target.value.replace(/\D+/g, ''))}
                            style={{ width: 132 }}
                          />
                          {fecServoOffsetErr && (
                            <span className="md-field-error">{fecServoOffsetErr}</span>
                          )}
                        </div>
                        <button
                          type="button"
                          className="md-btn md-btn-filled sm"
                          style={{ marginTop: 20 }}
                          disabled={!fecSettingsValid}
                          onClick={() =>
                            void ant.writeFecSettings({
                              drag: dragVal.trim() ? Number(dragVal) : undefined,
                              rr: rrVal.trim() ? Number(rrVal) : undefined,
                              servoOffset: servoOffset.trim() ? Number(servoOffset) : undefined,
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
                      className="md-field-group"
                      disabled={!ant.activeDevice || ant.busy || ant.fecUserConfig === null}
                    >
                      <div className="md-row" style={{ justifyContent: 'space-between' }}>
                        <label className="md-field-label">
                          FE-C User Config (Page 0x37)
                          {ant.fecUserConfig === null ? ' — Select Read All' : ''}
                        </label>
                        <div className="md-row" style={{ gap: 4 }}>
                          <button
                            type="button"
                            className={`md-filter-chip ${weightUnit === 'kg' ? 'selected' : ''}`}
                            style={{ minHeight: 26, padding: '0 8px', fontSize: '0.75rem' }}
                            onClick={() => handleWeightUnitChange('kg')}
                          >
                            kg
                          </button>
                          <button
                            type="button"
                            className={`md-filter-chip ${weightUnit === 'lbs' ? 'selected' : ''}`}
                            style={{ minHeight: 26, padding: '0 8px', fontSize: '0.75rem' }}
                            onClick={() => handleWeightUnitChange('lbs')}
                          >
                            lbs
                          </button>
                        </div>
                      </div>
                      <div className="md-row" style={{ alignItems: 'flex-start' }}>
                        <div className="md-stack" style={{ gap: 4 }}>
                          <span className="md-field-label">Rider Weight ({weightUnit})</span>
                          <input
                            type="number"
                            className={`md-input ${fecRiderWeightErr ? 'invalid' : ''}`}
                            aria-invalid={fecRiderWeightErr ? true : undefined}
                            step="0.1"
                            placeholder={`Rider ${weightUnit}`}
                            value={weightInput}
                            onChange={(e) => setWeightInput(e.target.value)}
                            style={{ width: 112 }}
                          />
                          {fecRiderWeightErr && (
                            <span className="md-field-error">{fecRiderWeightErr}</span>
                          )}
                        </div>
                        <div className="md-stack" style={{ gap: 4 }}>
                          <span className="md-field-label">Bike Weight ({weightUnit})</span>
                          <input
                            type="number"
                            className={`md-input ${fecBikeWeightErr ? 'invalid' : ''}`}
                            aria-invalid={fecBikeWeightErr ? true : undefined}
                            step="0.1"
                            placeholder={`Bike ${weightUnit}`}
                            value={bikeWeightInput}
                            onChange={(e) => setBikeWeightInput(e.target.value)}
                            style={{ width: 112 }}
                          />
                          {fecBikeWeightErr && (
                            <span className="md-field-error">{fecBikeWeightErr}</span>
                          )}
                        </div>
                        <button
                          type="button"
                          className="md-btn md-btn-filled sm"
                          style={{ marginTop: 20 }}
                          disabled={!fecUserCanWrite}
                          onClick={() =>
                            void ant.writeFecUserConfig({
                              userWeightKg: parseWeightToKg(weightInput, weightUnit),
                              bikeWeightKg: parseWeightToKg(bikeWeightInput, weightUnit),
                            })
                          }
                        >
                          Write 0x37
                        </button>
                      </div>
                    </fieldset>

                    <fieldset
                      className="md-field-group"
                      style={{ gridColumn: '1 / -1' }}
                      disabled={!ant.activeDevice || ant.busy || ant.fecPowerAdjust === null}
                    >
                      <div className="md-row" style={{ justifyContent: 'space-between' }}>
                        <label className="md-field-label">
                          FE-C Power Meter Pairing &amp; Adjust (Page 0xF3) —{' '}
                          {ant.fecPowerAdjust === null
                            ? 'Select Read All'
                            : ant.extraInfo?.powerMeterConnected
                              ? 'PM Connected'
                              : 'PM Not Connected'}
                        </label>
                        <div className="md-row" style={{ gap: 4 }}>
                          <button
                            type="button"
                            className={`md-filter-chip ${speedUnit === 'kph' ? 'selected' : ''}`}
                            style={{ minHeight: 26, padding: '0 8px', fontSize: '0.75rem' }}
                            onClick={() => handleSpeedUnitChange('kph')}
                          >
                            kph
                          </button>
                          <button
                            type="button"
                            className={`md-filter-chip ${speedUnit === 'mph' ? 'selected' : ''}`}
                            style={{ minHeight: 26, padding: '0 8px', fontSize: '0.75rem' }}
                            onClick={() => handleSpeedUnitChange('mph')}
                          >
                            mph
                          </button>
                        </div>
                      </div>
                      <div className="md-row">
                        <label className="md-choice-item">
                          <input
                            type="radio"
                            name="pmMode"
                            checked={pmMode === 'auto'}
                            onChange={() => setPmMode('auto')}
                          />
                          Auto-connect any (ID 0)
                        </label>
                        <label className="md-choice-item">
                          <input
                            type="radio"
                            name="pmMode"
                            checked={pmMode === 'specific'}
                            onChange={() => setPmMode('specific')}
                          />
                          Specific ID
                        </label>
                        <div className="md-stack" style={{ gap: 4 }}>
                          <input
                            type="number"
                            className={`md-input ${pmIdErr ? 'invalid' : ''}`}
                            aria-invalid={pmIdErr ? true : undefined}
                            min={1}
                            max={65534}
                            step={1}
                            disabled={pmMode !== 'specific'}
                            value={pmIdInput}
                            onChange={(e) => setPmIdInput(e.target.value)}
                            placeholder="PM ANT+ ID"
                            style={{ width: 120 }}
                          />
                          {pmIdErr && <span className="md-field-error">{pmIdErr}</span>}
                        </div>
                        <label className="md-choice-item">
                          <input
                            type="radio"
                            name="pmMode"
                            checked={pmMode === 'disabled'}
                            onChange={() => setPmMode('disabled')}
                          />
                          Disabled (65535)
                        </label>
                      </div>
                      <div className="md-row" style={{ alignItems: 'flex-start' }}>
                        <div className="md-stack" style={{ gap: 4 }}>
                          <span className="md-field-label">Adjust (s)</span>
                          <input
                            type="number"
                            className={`md-input ${pmAdjustErr ? 'invalid' : ''}`}
                            aria-invalid={pmAdjustErr ? true : undefined}
                            min={0}
                            max={254}
                            step={1}
                            value={pmAdjustSec}
                            onChange={(e) => setPmAdjustSec(e.target.value)}
                            style={{ width: 92 }}
                          />
                          {pmAdjustErr && <span className="md-field-error">{pmAdjustErr}</span>}
                        </div>
                        <div className="md-stack" style={{ gap: 4 }}>
                          <span className="md-field-label">Average (1–4 s)</span>
                          <input
                            type="number"
                            className={`md-input ${pmAverageErr ? 'invalid' : ''}`}
                            aria-invalid={pmAverageErr ? true : undefined}
                            min={1}
                            max={4}
                            step={1}
                            value={pmAverageSec}
                            onChange={(e) => setPmAverageSec(e.target.value)}
                            style={{ width: 108 }}
                          />
                          {pmAverageErr && <span className="md-field-error">{pmAverageErr}</span>}
                        </div>
                        <div className="md-stack" style={{ gap: 4 }}>
                          <span className="md-field-label">Smoothing (0–20)</span>
                          <input
                            type="number"
                            className={`md-input ${pmSmoothingErr ? 'invalid' : ''}`}
                            aria-invalid={pmSmoothingErr ? true : undefined}
                            min={0}
                            max={20}
                            step={1}
                            value={pmSmoothing}
                            onChange={(e) => setPmSmoothing(e.target.value)}
                            style={{ width: 112 }}
                          />
                          {pmSmoothingErr && (
                            <span className="md-field-error">{pmSmoothingErr}</span>
                          )}
                        </div>
                        <div className="md-stack" style={{ gap: 4 }}>
                          <span className="md-field-label">Min Speed ({speedUnit})</span>
                          <input
                            type="number"
                            className={`md-input ${pmMinSpeedErr ? 'invalid' : ''}`}
                            aria-invalid={pmMinSpeedErr ? true : undefined}
                            min={0}
                            max={speedUnit === 'mph' ? 56.8 : 91.4}
                            step="0.1"
                            value={pmMinSpeed}
                            onChange={(e) => setPmMinSpeed(e.target.value)}
                            style={{ width: 112 }}
                          />
                          {pmMinSpeedErr && (
                            <span className="md-field-error">{pmMinSpeedErr}</span>
                          )}
                        </div>
                        <button
                          type="button"
                          className="md-btn md-btn-filled sm"
                          style={{ marginTop: 20 }}
                          disabled={!fecPaCanWrite}
                          onClick={() => {
                            const resolvedId =
                              pmMode === 'auto'
                                ? 0
                                : pmMode === 'disabled'
                                  ? 0xffff
                                  : Number(pmIdInput);
                            const minSpeedDeciMps = parseSpeedToDeciMps(pmMinSpeed, speedUnit);
                            if (minSpeedDeciMps === undefined) return;
                            void ant.writeFecPowerAdjust({
                              powerMeterId: resolvedId,
                              adjustSeconds: Number(pmAdjustSec),
                              averageSeconds: Number(pmAverageSec),
                              servoSmoothingSteps: Number(pmSmoothing),
                              minAdjustSpeedMps: minSpeedDeciMps,
                              persist: persistSettings,
                            });
                          }}
                        >
                          Write 0xF3
                        </button>
                      </div>
                    </fieldset>

                    <fieldset
                      className="md-field-group"
                      style={{ gridColumn: '1 / -1' }}
                      disabled={!ant.activeDevice || ant.busy || ant.fecSettings === null}
                    >
                      <label className="md-field-label">
                        Device Feature Flags (Page 0xF2 — 0x
                        {settingsFlags.toString(16).toUpperCase().padStart(2, '0')})
                        {ant.fecSettings === null ? ' — Select Read All' : ''}
                      </label>
                      <div className="md-choice-grid md-choice-grid-detailed">
                        {SETTINGS_OPTIONS.map((opt) => (
                          <label className="md-choice-item md-choice-item-detailed" key={opt.bit}>
                            <input
                              type="checkbox"
                              checked={(settingsFlags & opt.bit) !== 0}
                              onChange={() => toggleSettingBit(opt.bit)}
                            />
                            <span className="md-choice-copy">
                              <span className="md-choice-title">{opt.label}</span>
                              <span className="md-choice-desc">{opt.description}</span>
                            </span>
                          </label>
                        ))}
                      </div>
                      <div className="md-row">
                        <button
                          type="button"
                          className="md-btn md-btn-filled sm"
                          onClick={() =>
                            void ant.writeFecSettings({
                              settingsFlags,
                              persist: persistSettings,
                            })
                          }
                        >
                          Write Flags (0xF2)
                        </button>
                      </div>
                    </fieldset>
                  </div>
                )}
              </section>

              <SettingsReferenceModal
                open={showSettingsRef}
                onClose={() => setShowSettingsRef(false)}
              />

              {/* 4. Boot & System Diagnostics (Page 0xF4) */}
              <BootDiagnosticsCard
                bootDiagnostics={ant.bootDiagnostics}
                rebootDetectedInSession={ant.rebootDetectedInSession}
                isFec={isFec}
                connected={Boolean(ant.activeDevice)}
              />

              {/* 5. Firmware Update (BLE DFU — Bootloader v1.3+) */}
              <section className="md-card md-span-2">
                <div className="md-card-header">
                  <div className="md-card-title-group">
                    <span className="md-card-icon">
                      <BluetoothIcon size={22} />
                    </span>
                    <h2>Firmware Update (BLE DFU · Bootloader v1.3+)</h2>
                  </div>
                  <span className={`md-chip ${webBleSupported ? 'ok' : 'warn'}`}>
                    <BluetoothIcon size={16} />
                    {webBleSupported ? 'Web Bluetooth Ready' : 'Web Bluetooth Unavailable'}
                  </span>
                </div>

                {!webBleSupported && (
                  <div className="md-banner error">
                    <span className="md-banner-icon">
                      <WarningIcon size={18} />
                    </span>
                    <span>
                      Web Bluetooth is disabled in this browser. On Linux Chromium, enable{' '}
                      <code>chrome://flags/#enable-web-bluetooth</code> and restart (on Android
                      Chrome it works out of the box).
                    </span>
                  </div>
                )}

                {dfuError && (
                  <div className="md-banner error">
                    <span className="md-banner-icon">
                      <WarningIcon size={18} />
                    </span>
                    <div>
                      <div>{dfuError}</div>
                      {dfuFallbackUrl && (
                        <div style={{ marginTop: 6 }}>
                          <a
                            href={dfuFallbackUrl}
                            target="_blank"
                            rel="noreferrer"
                            style={{ fontWeight: 600 }}
                          >
                            Download .zip directly from GitHub
                          </a>{' '}
                          and then switch to <strong>Local File</strong> to load it.
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {ghWarning && dfuSource === 'github' && (
                  <div className="md-banner warn">
                    <span className="md-banner-icon">
                      <WarningIcon size={18} />
                    </span>
                    <span>{ghWarning}</span>
                  </div>
                )}

                <div className="md-row">
                  <div className="md-segmented" role="group" aria-label="DFU firmware source">
                    <button
                      type="button"
                      className={`md-segmented-btn ${dfuSource === 'local' ? 'selected' : ''}`}
                      disabled={dfuFlashing || ghDownloading}
                      onClick={() => {
                        setDfuSource('local');
                        setDfuError(null);
                        setDfuFallbackUrl(null);
                      }}
                    >
                      {dfuSource === 'local' && <CheckIcon size={16} />}
                      Local File
                    </button>
                    <button
                      type="button"
                      className={`md-segmented-btn ${dfuSource === 'github' ? 'selected' : ''}`}
                      disabled={dfuFlashing || ghDownloading}
                      onClick={() => setDfuSource('github')}
                    >
                      {dfuSource === 'github' && <CheckIcon size={16} />}
                      GitHub Releases ({IRT_GITHUB_SLUG})
                    </button>
                  </div>

                  {dfuSource === 'github' && (
                    <>
                      <button
                        type="button"
                        className="md-btn md-btn-tonal sm"
                        disabled={ghLoadingList || ghDownloading || dfuFlashing}
                        onClick={() => void loadGithubReleases()}
                      >
                        {ghLoadingList ? 'Checking…' : 'Refresh'}
                      </button>
                      <a
                        href={IRT_RELEASES_PAGE_URL}
                        target="_blank"
                        rel="noreferrer"
                        className="md-btn md-btn-text sm"
                      >
                        View releases ↗
                      </a>
                    </>
                  )}
                </div>

                {dfuSource === 'local' ? (
                  <div className="md-row">
                    <input
                      type="file"
                      className="md-file-input"
                      accept=".zip,.bin"
                      disabled={dfuFlashing}
                      onChange={(e) => void handleDfuFileChange(e.target.files?.[0] ?? null)}
                    />
                  </div>
                ) : ghLoadingList && ghReleases.length === 0 ? (
                  <div className="md-muted">
                    Fetching releases from github.com/{IRT_GITHUB_SLUG}…
                  </div>
                ) : ghReleases.length === 0 ? (
                  <div className="md-muted">
                    No published releases with <code>.zip</code> DFU binaries found in{' '}
                    <a href={IRT_RELEASES_PAGE_URL} target="_blank" rel="noreferrer">
                      github.com/{IRT_GITHUB_SLUG}/releases
                    </a>
                    .
                  </div>
                ) : (
                  <div className="md-row">
                    <select
                      className="md-select"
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
                        className="md-select"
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
                      <span className="md-muted">
                        <code>{selectedGhAsset.name}</code> ({formatBytes(selectedGhAsset.size)})
                      </span>
                    ) : null}

                    <button
                      type="button"
                      className="md-btn md-btn-tonal sm"
                      disabled={!selectedGhAsset || ghDownloading || dfuFlashing}
                      onClick={() => void handleLoadGithubAsset()}
                    >
                      {ghDownloading ? 'Downloading…' : 'Load .zip'}
                    </button>
                  </div>
                )}

                <div className="md-row">
                  <button
                    type="button"
                    className="md-btn md-btn-danger"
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
                    type="button"
                    className="md-btn md-btn-filled"
                    disabled={!dfuPackage || !webBleSupported || dfuFlashing || ghDownloading}
                    onClick={() => void handleFlashDfu()}
                  >
                    <BluetoothIcon size={18} />
                    {dfuFlashing ? 'Flashing…' : '2. Connect BLE & Flash'}
                  </button>
                </div>

                {dfuPackage && (
                  <div className="md-muted">
                    Loaded <strong>{dfuPackage.fileName}</strong> ({dfuPackage.source.toUpperCase()}
                    ) · Firmware: <code>{dfuPackage.firmware.length.toLocaleString()} bytes</code> ·
                    Init packet: <code>{dfuPackage.initPacket.length} bytes</code> · CRC16:{' '}
                    <code>0x{dfuPackage.crc16.toString(16).toUpperCase().padStart(4, '0')}</code>
                  </div>
                )}

                {dfuProgress && (
                  <div className="md-stack" style={{ gap: 8 }}>
                    <div
                      className="md-progress-track"
                      role="progressbar"
                      aria-valuenow={dfuProgress.percent}
                      aria-valuemin={0}
                      aria-valuemax={100}
                    >
                      <div
                        className="md-progress-fill"
                        style={{ width: `${dfuProgress.percent}%` }}
                      />
                    </div>
                    <div className="md-muted">{dfuProgress.message}</div>
                  </div>
                )}
              </section>

              {/* 5. Raw ANT+ Packet Log */}
              <section className="md-card md-span-2">
                <div className="md-card-header">
                  <div className="md-card-title-group">
                    <span className="md-card-icon">
                      <TerminalIcon size={22} />
                    </span>
                    <h2>Raw ANT+ Packet Log</h2>
                    {ant.recording && (
                      <span className="md-chip danger">
                        REC · {ant.recordedPacketCount.toLocaleString()} pkts ·{' '}
                        {ant.recordingMode === 'stream' ? 'Streaming' : 'Buffered'}
                      </span>
                    )}
                  </div>
                  <div className="md-row">
                    {!ant.recording ? (
                      <button
                        type="button"
                        className="md-btn md-btn-filled sm"
                        onClick={() => void ant.startRecording(true)}
                        disabled={!ant.stickConnected}
                      >
                        <RecordDotIcon size={14} />
                        Record .jsonl
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="md-btn md-btn-danger sm"
                        onClick={() => void ant.stopRecording()}
                      >
                        <StopIcon size={14} />
                        Stop &amp; Save
                      </button>
                    )}
                    <button
                      type="button"
                      className="md-btn md-btn-tonal sm"
                      onClick={() => ant.setLogPaused(!ant.logPaused)}
                    >
                      {ant.logPaused ? 'Resume' : 'Pause'}
                    </button>
                    <button
                      type="button"
                      className="md-btn md-btn-text sm"
                      onClick={ant.clearLogs}
                    >
                      Clear
                    </button>
                  </div>
                </div>

                {/* M3 Filter Chips for Packet Log */}
                <div className="md-row" role="group" aria-label="Filter packet log">
                  {(
                    [
                      ['all', 'All packets'],
                      ['irt', 'IRT & Calibration'],
                      ['pm', 'Power Meter (Ch 1)'],
                      ['tx', 'TX only'],
                    ] as const
                  ).map(([value, label]) => {
                    const selected = logFilter === value;
                    return (
                      <button
                        key={value}
                        type="button"
                        className={`md-filter-chip ${selected ? 'selected' : ''}`}
                        aria-pressed={selected}
                        onClick={() => setLogFilter(value)}
                      >
                        {selected && <CheckIcon size={16} />}
                        {label}
                      </button>
                    );
                  })}
                </div>

                <div className="md-log-box">
                  {visibleLogs.length === 0 ? (
                    <div className="md-muted">No packets logged yet.</div>
                  ) : (
                    visibleLogs.map((entry) => (
                      <div className="md-log-line" key={entry.id}>
                        <span className="md-muted">
                          {new Date(entry.timestampMs).toISOString().slice(11, 23)}
                        </span>
                        <span className={entry.direction === 'TX' ? 'md-log-tx' : 'md-log-rx'}>
                          {entry.direction}
                        </span>
                        <span className="md-muted">
                          {entry.channel === ANT_CHANNEL_POWER_METER ? 'PM' : 'IRT'}
                        </span>
                        <span>p=0x{entry.page.toString(16).toUpperCase().padStart(2, '0')}</span>
                        <span>[{formatHex(entry.data)}]</span>
                        {entry.note && <span className="md-muted">— {entry.note}</span>}
                      </div>
                    ))
                  )}
                </div>
              </section>
            </div>
          )}

          <footer className="md-app-footer">
            Inside Ride ANT+ Bench · {appVersionLabel}
          </footer>
        </main>
      </div>

      {/* Bottom Navigation Bar (Mobile / Compact < 600px) */}
      <nav className="md-nav-bar" role="tablist" aria-label="Mobile navigation">
        {NAV_ITEMS.map((item) => {
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              className={`md-nav-bar-item ${active ? 'active' : ''}`}
              onClick={() => setActiveTab(item.id)}
            >
              <span className="md-nav-bar-pill">{renderNavIcon(item.id)}</span>
              <span>{item.shortLabel}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}

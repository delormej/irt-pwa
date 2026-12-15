import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BikePowerTelemetry,
  IrtExtraInfo,
  SERVO_LIMITS,
  TrainerTelemetry,
} from '../ant/irtProtocol';
import { ActiveDevice, DeviceConnectionState } from '../hooks/useAntDevice';
import {
  CalibrationProtocolId,
  DEFAULT_THERMAL_DURATION_MIN,
  DEFAULT_THERMAL_SERVO,
  DEFAULT_THERMAL_SPEED_MPH,
  MPS_TO_MPH,
  buildAllProtocols,
  buildProtocol,
} from '../calibration/protocols';
import {
  CalibrationSessionState,
  SessionTransitionResult,
  TelemetrySnapshot,
  abortSession,
  buildCalibrationCsv,
  canShareCsvFiles,
  createIdleSession,
  formatCalibrationCsvFilename,
  getCurrentStep,
  getStepRemainingSec,
  nextStep,
  pauseSession,
  repeatStep,
  resumeSession,
  shareCsvFile,
  startSession,
  tickSession,
  triggerCsvDownload,
} from '../calibration/calibrationSession';
import {
  CheckIcon,
  DownloadIcon,
  PauseIcon,
  PlayIcon,
  ReplayIcon,
  ScienceIcon,
  ShareIcon,
  SkipNextIcon,
  StopIcon,
  WarningIcon,
} from './m3/Icons';
import { MdSwitch } from './m3/MdSwitch';

const SAMPLE_INTERVAL_MS = 250; // 4 Hz synchronized telemetry sampling

function formatClock(totalSeconds: number): string {
  const sec = Math.max(0, Math.ceil(totalSeconds));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatElapsed(totalSeconds: number): string {
  const sec = Math.max(0, Math.floor(totalSeconds));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export interface CalibrationLabViewProps {
  activeDevice: ActiveDevice | null;
  connectionState: DeviceConnectionState;
  powerMeterDevice: ActiveDevice | null;
  powerMeterConnectionState: DeviceConnectionState;
  powerMeterTelemetry: BikePowerTelemetry | null;
  busy: boolean;
  screenAwake?: boolean;
  recording?: boolean;
  extraInfo: IrtExtraInfo | null;
  telemetry: TrainerTelemetry;
  onMoveServo: (pos: number) => Promise<void>;
  onRecordMarker?: (label: string, details?: Record<string, unknown>) => void;
}

export function CalibrationLabView({
  activeDevice,
  connectionState,
  powerMeterDevice,
  powerMeterConnectionState,
  powerMeterTelemetry,
  busy,
  screenAwake = false,
  recording = false,
  extraInfo,
  telemetry,
  onMoveServo,
  onRecordMarker,
}: CalibrationLabViewProps) {
  const [selectedProtocolId, setSelectedProtocolId] = useState<CalibrationProtocolId>('full_suite');
  const [thermalServo, setThermalServo] = useState<number>(DEFAULT_THERMAL_SERVO);
  const [thermalSpeedMph, setThermalSpeedMph] = useState<number>(DEFAULT_THERMAL_SPEED_MPH);
  const [thermalDurationMin, setThermalDurationMin] = useState<number>(
    DEFAULT_THERMAL_DURATION_MIN,
  );
  const [includeLowResCheck, setIncludeLowResCheck] = useState(false);
  const [voiceCues, setVoiceCues] = useState(true);
  const [servoError, setServoError] = useState<string | null>(null);
  const voiceCuesRef = useRef(voiceCues);
  voiceCuesRef.current = voiceCues;

  const protocolConfig = useMemo(
    () => ({
      thermalServo,
      thermalSpeedMph,
      thermalDurationMin,
      includeLowResCheck,
    }),
    [thermalServo, thermalSpeedMph, thermalDurationMin, includeLowResCheck],
  );

  const allProtocols = useMemo(() => buildAllProtocols(protocolConfig), [protocolConfig]);
  const selectedProtocol = useMemo(
    () => buildProtocol(selectedProtocolId, protocolConfig),
    [selectedProtocolId, protocolConfig],
  );

  const [session, setSession] = useState<CalibrationSessionState>(() =>
    createIdleSession(buildProtocol('full_suite')),
  );
  const sessionRef = useRef(session);
  sessionRef.current = session;

  // Keep latest telemetry & callbacks in refs so the 4 Hz interval never resets
  const telemetryRef = useRef<TelemetrySnapshot>({
    actualServo: null,
    flywheelTicks: null,
    rollerSpeedMps: null,
    rollerWatts: null,
    pmWatts: null,
    pmCadence: null,
    pcbTempC: null,
  });

  telemetryRef.current = {
    actualServo: extraInfo?.servoPosition ?? null,
    flywheelTicks: extraInfo?.flywheelRevs ?? null,
    rollerSpeedMps: telemetry.speedMps ?? null,
    rollerWatts: telemetry.instantPowerW ?? null,
    pmWatts: powerMeterTelemetry?.instantPowerW ?? null,
    pmCadence: powerMeterTelemetry?.cadenceRpm ?? null,
    pcbTempC: extraInfo?.temperature ?? null,
  };

  const activeDeviceRef = useRef(activeDevice);
  activeDeviceRef.current = activeDevice;

  const onMoveServoRef = useRef(onMoveServo);
  onMoveServoRef.current = onMoveServo;

  const onRecordMarkerRef = useRef(onRecordMarker);
  onRecordMarkerRef.current = onRecordMarker;

  const isSessionActive = session.status === 'running' || session.status === 'paused';

  // Keep idle session synced with selected protocol & config changes
  useEffect(() => {
    if (sessionRef.current.status === 'idle') {
      setSession(createIdleSession(selectedProtocol));
    }
  }, [selectedProtocol]);

  const applyTransition = useCallback((result: SessionTransitionResult) => {
    sessionRef.current = result.state;
    setSession(result.state);

    if (result.marker && onRecordMarkerRef.current) {
      onRecordMarkerRef.current(result.marker.label, result.marker.details);
    }

    if (
      result.marker &&
      voiceCuesRef.current &&
      typeof window !== 'undefined' &&
      'speechSynthesis' in window
    ) {
      const nextStepObj = getCurrentStep(result.state);
      let phrase: string | null = null;
      if (result.marker.label === 'calibration_complete') {
        phrase = 'Calibration complete. Magnet parked.';
      } else if (
        (result.marker.label === 'calibration_start' ||
          result.marker.label === 'calibration_step' ||
          result.marker.label === 'calibration_repeat') &&
        nextStepObj
      ) {
        phrase = nextStepObj.instruction.replace(/MPH/gi, 'miles per hour');
      }
      if (phrase) {
        try {
          window.speechSynthesis.cancel();
          window.speechSynthesis.speak(new SpeechSynthesisUtterance(phrase));
        } catch {
          // Ignore speech synthesis errors on unsupported browsers
        }
      }
    }

    if (result.servoCommand !== null) {
      if (activeDeviceRef.current) {
        const target = result.servoCommand;
        setServoError(null);
        void onMoveServoRef.current(target).catch((err) => {
          setServoError(
            `Servo ${target} command failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        });
      }
    }
  }, []);

  // 4 Hz sampling & auto-transition tick loop while running
  useEffect(() => {
    if (session.status !== 'running') return;
    const timer = setInterval(() => {
      const current = sessionRef.current;
      if (current.status !== 'running') return;
      const result = tickSession(current, Date.now(), telemetryRef.current, {
        recordSample: true,
      });
      applyTransition(result);
    }, SAMPLE_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [session.status, applyTransition]);

  const handleStart = () => {
    setServoError(null);
    const proto = buildProtocol(selectedProtocolId, protocolConfig);
    applyTransition(startSession(proto, Date.now()));
  };

  const handlePauseResume = () => {
    const now = Date.now();
    if (session.status === 'running') {
      applyTransition(pauseSession(sessionRef.current, now));
    } else if (session.status === 'paused') {
      applyTransition(resumeSession(sessionRef.current, now));
    }
  };

  const handleNext = () => {
    applyTransition(nextStep(sessionRef.current, Date.now(), false));
  };

  const handleSkip = () => {
    applyTransition(nextStep(sessionRef.current, Date.now(), true));
  };

  const handleRepeat = () => {
    applyTransition(repeatStep(sessionRef.current, Date.now()));
  };

  const handleAbort = () => {
    applyTransition(abortSession(sessionRef.current, Date.now()));
  };

  const handleDownloadCsv = () => {
    if (session.samples.length === 0) return;
    const csv = buildCalibrationCsv(session.samples);
    const filename = formatCalibrationCsvFilename(session.protocol.id);
    triggerCsvDownload(filename, csv);
  };

  const canShareCsv = useMemo(() => canShareCsvFiles(), []);

  const handleShareCsv = async () => {
    if (session.samples.length === 0) return;
    const csv = buildCalibrationCsv(session.samples);
    const filename = formatCalibrationCsvFilename(session.protocol.id);
    try {
      const result = await shareCsvFile(filename, csv, `IRT ${session.protocol.shortName}`);
      if (result === 'unsupported') {
        triggerCsvDownload(filename, csv);
      }
    } catch (err) {
      setServoError(`Share CSV failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const activeProtocol =
    isSessionActive || session.samples.length > 0 ? session.protocol : selectedProtocol;
  const currentStep = getCurrentStep(session);
  const remainingSec = getStepRemainingSec(session);

  const liveSpeedMph = telemetry.speedMps !== undefined ? telemetry.speedMps * MPS_TO_MPH : null;
  const trainerConnected = Boolean(activeDevice && connectionState === 'connected');
  const pmConnected = Boolean(powerMeterDevice && powerMeterConnectionState === 'connected');

  // Speed band evaluation for `hold` / `cooldown` steps
  const speedBandStatus = (() => {
    if (!currentStep || liveSpeedMph === null) return null;
    if (currentStep.targetSpeedMph !== undefined && currentStep.speedToleranceMph !== undefined) {
      const low = currentStep.targetSpeedMph - currentStep.speedToleranceMph;
      const high = currentStep.targetSpeedMph + currentStep.speedToleranceMph;
      if (liveSpeedMph < low) return 'low';
      if (liveSpeedMph > high) return 'high';
      return 'in';
    }
    if (currentStep.targetMinSpeedMph !== undefined) {
      return liveSpeedMph >= currentStep.targetMinSpeedMph ? 'in' : 'low';
    }
    if (currentStep.targetMaxSpeedMph !== undefined) {
      return liveSpeedMph <= currentStep.targetMaxSpeedMph ? 'in' : 'high';
    }
    return null;
  })();

  const totalSteps = activeProtocol.steps.length;
  const progressPct =
    session.status === 'completed'
      ? 100
      : totalSteps > 0
        ? Math.round(((session.stepIndex + (isSessionActive ? 0.5 : 0)) / totalSteps) * 100)
        : 0;

  const servoDelta =
    currentStep && extraInfo ? Math.abs(extraInfo.servoPosition - currentStep.targetServo) : null;

  const wattsDelta =
    powerMeterTelemetry?.instantPowerW !== undefined && telemetry.instantPowerW !== undefined
      ? powerMeterTelemetry.instantPowerW - telemetry.instantPowerW
      : null;

  const heroPhaseClass =
    session.status === 'completed'
      ? 'phase-done'
      : session.status === 'aborted'
        ? 'phase-aborted'
        : session.status === 'paused'
          ? 'phase-paused'
          : currentStep
            ? `phase-${currentStep.phase}`
            : '';

  return (
    <div className="md-stack">
      {/* Connection Readiness & Status */}
      <section className="md-card">
        <div className="md-card-header">
          <div className="md-card-title-group">
            <span className="md-card-icon">
              <ScienceIcon size={22} />
            </span>
            <h2>Calibration Readiness</h2>
            <span
              className={`md-chip ${
                trainerConnected ? 'ok' : connectionState === 'searching' ? 'warn' : 'danger'
              }`}
            >
              Trainer:{' '}
              {trainerConnected
                ? `Connected (ID ${activeDevice?.deviceId || 'Any'})`
                : connectionState === 'searching'
                  ? 'Searching…'
                  : 'Disconnected'}
            </span>
            <span className={`md-chip ${pmConnected ? 'tertiary' : 'warn'}`}>
              Power Meter:{' '}
              {pmConnected
                ? `Connected${powerMeterTelemetry?.instantPowerW !== undefined ? ` · ${powerMeterTelemetry.instantPowerW} W` : ''}`
                : powerMeterConnectionState === 'searching'
                  ? 'Searching…'
                  : 'Not Connected'}
            </span>
            {screenAwake && <span className="md-chip ok">Screen Awake</span>}
            {recording && <span className="md-chip ok">ANT+ Log Markers Active</span>}
          </div>

          <div className="md-row">
            <MdSwitch
              checked={voiceCues}
              onChange={setVoiceCues}
              label="Voice Cues"
              title="Speak step transitions aloud so you can ride hands-free"
            />
            {canShareCsv && (
              <button
                type="button"
                className="md-btn md-btn-filled sm"
                onClick={() => void handleShareCsv()}
                disabled={session.samples.length === 0}
                title="Share CSV via Android/mobile Share Sheet (Google Drive, Syncthing, email, etc.)"
              >
                <ShareIcon size={16} />
                Share CSV
              </button>
            )}
            <button
              type="button"
              className="md-btn md-btn-tonal sm"
              onClick={handleDownloadCsv}
              disabled={session.samples.length === 0}
              title="Export collected synchronized calibration telemetry as CSV"
            >
              <DownloadIcon size={16} />
              Download CSV ({session.samples.length.toLocaleString()})
            </button>
          </div>
        </div>

        {!pmConnected && (
          <div className="md-banner warn">
            <span className="md-banner-icon">
              <WarningIcon size={18} />
            </span>
            <span>
              Reference Power Meter is not connected. You can still run any protocol, but{' '}
              <code>pm_watts</code> and <code>pm_cadence</code> will be blank in the exported CSV.
              Pair an external ANT+ Bike Power meter in <strong>Bench &amp; Settings</strong> for
              model fitting.
            </span>
          </div>
        )}

        {!trainerConnected && (
          <div className="md-banner warn">
            <span className="md-banner-icon">
              <WarningIcon size={18} />
            </span>
            <span>
              Trainer is not connected. Automatic servo commands will be skipped until you connect a
              roller in <strong>Bench &amp; Settings</strong>.
            </span>
          </div>
        )}

        {servoError && (
          <div className="md-banner error" role="alert">
            <span className="md-banner-icon">
              <WarningIcon size={18} />
            </span>
            <span>{servoError}</span>
          </div>
        )}
      </section>

      {/* Protocol Selector Cards */}
      <section className="md-card">
        <div className="md-card-header">
          <h2>1. Select Calibration Protocol</h2>
          <span className="md-muted">
            {isSessionActive
              ? 'Protocol locked while session is active — Abort to switch.'
              : 'Choose a protocol and adjust options before starting.'}
          </span>
        </div>

        <div className="md-protocol-grid">
          {allProtocols.map((proto) => {
            const isSelected = selectedProtocolId === proto.id;
            return (
              <button
                key={proto.id}
                type="button"
                className={`md-protocol-card ${isSelected ? 'selected' : ''}`}
                onClick={() => setSelectedProtocolId(proto.id)}
                disabled={isSessionActive}
              >
                <div className="md-protocol-top">
                  <span className="md-row" style={{ gap: 6 }}>
                    {isSelected && <CheckIcon size={18} />}
                    <strong>{proto.shortName}</strong>
                  </span>
                  <span className="md-chip">
                    ~{proto.estimatedMinutes} min · {proto.steps.length} steps
                  </span>
                </div>
                <div className="md-protocol-desc">{proto.description}</div>
                <div className="md-protocol-purpose">{proto.purpose}</div>
              </button>
            );
          })}
        </div>

        {/* Per-protocol configuration options */}
        {(selectedProtocolId === 'full_suite' || selectedProtocolId === 'thermal_soak') && (
          <div className="md-form-grid">
            <div className="md-field-group">
              <label className="md-field-label" htmlFor="thermal-servo-input">
                Thermal Soak Servo Position ({SERVO_LIMITS.MAX_RESISTANCE}–{SERVO_LIMITS.PARKED_OFF}
                )
              </label>
              <input
                id="thermal-servo-input"
                type="number"
                className="md-input"
                min={SERVO_LIMITS.MAX_RESISTANCE}
                max={SERVO_LIMITS.PARKED_OFF}
                step={25}
                value={thermalServo}
                disabled={isSessionActive}
                onChange={(e) => setThermalServo(Number(e.target.value) || DEFAULT_THERMAL_SERVO)}
              />
            </div>
            <div className="md-field-group">
              <label className="md-field-label" htmlFor="thermal-speed-input">
                Thermal Target Speed (mph)
              </label>
              <input
                id="thermal-speed-input"
                type="number"
                className="md-input"
                min={10}
                max={28}
                step={1}
                value={thermalSpeedMph}
                disabled={isSessionActive}
                onChange={(e) =>
                  setThermalSpeedMph(Number(e.target.value) || DEFAULT_THERMAL_SPEED_MPH)
                }
              />
            </div>
            <div className="md-field-group">
              <label className="md-field-label" htmlFor="thermal-duration-input">
                Heat-Soak Duration (minutes)
              </label>
              <input
                id="thermal-duration-input"
                type="number"
                className="md-input"
                min={1}
                max={60}
                step={1}
                value={thermalDurationMin}
                disabled={isSessionActive}
                onChange={(e) =>
                  setThermalDurationMin(Number(e.target.value) || DEFAULT_THERMAL_DURATION_MIN)
                }
              />
            </div>
          </div>
        )}

        {(selectedProtocolId === 'full_suite' || selectedProtocolId === 'speed_sweep') && (
          <div className="md-row">
            <MdSwitch
              checked={includeLowResCheck}
              disabled={isSessionActive}
              onChange={setIncludeLowResCheck}
              label="Include optional servo 1450 low-resistance check (+5 steps, ~1.5 min)"
            />
          </div>
        )}
      </section>

      {/* Active Bike-Readable Instruction Hero & Controls */}
      <section className="md-card">
        <div className="md-card-header">
          <div className="md-card-title-group">
            <h2>{activeProtocol.name}</h2>
            <span className="md-chip">
              Step {Math.min(session.stepIndex + 1, totalSteps)} / {totalSteps}
            </span>
            <span className="md-chip">Elapsed {formatElapsed(session.elapsedSec)}</span>
            <span className="md-chip">{session.samples.length.toLocaleString()} rows</span>
          </div>
          <span
            className={`md-chip ${
              session.status === 'running'
                ? 'ok'
                : session.status === 'paused'
                  ? 'warn'
                  : session.status === 'aborted'
                    ? 'danger'
                    : ''
            }`}
          >
            {session.status.toUpperCase()}
          </span>
        </div>

        <div
          className="md-progress-track"
          role="progressbar"
          aria-valuenow={progressPct}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div className="md-progress-fill" style={{ width: `${progressPct}%` }} />
        </div>

        {/* Big Bike-Readable Instruction Banner */}
        <div className={`md-cal-hero ${heroPhaseClass}`}>
          {session.status === 'completed' ? (
            <>
              <div className="md-cal-hero-phase">PROTOCOL COMPLETE · MAGNET PARKED (2000)</div>
              <div className="md-cal-hero-instruction">DONE! READY TO EXPORT CSV</div>
              <div className="md-cal-hero-sub">
                {session.completedSteps} completed · {session.skippedSteps} skipped ·{' '}
                {session.samples.length.toLocaleString()} synchronized samples recorded
              </div>
            </>
          ) : session.status === 'aborted' ? (
            <>
              <div className="md-cal-hero-phase">SESSION ABORTED · MAGNET PARKED (2000)</div>
              <div className="md-cal-hero-instruction">PARTIAL DATA PRESERVED</div>
              <div className="md-cal-hero-sub">
                {session.samples.length.toLocaleString()} samples captured — you can still download
                the CSV or start again.
              </div>
            </>
          ) : currentStep ? (
            <>
              <div className="md-cal-hero-phase">
                {session.status === 'paused' ? 'PAUSED · ' : ''}
                {currentStep.title} · TARGET SERVO {currentStep.targetServo}
              </div>
              <div className="md-cal-hero-instruction">{currentStep.instruction}</div>

              <div className="md-cal-hero-target-row">
                {remainingSec !== null && (
                  <div className="md-cal-hero-timer">{formatClock(remainingSec)}</div>
                )}

                {currentStep.phase === 'spinup' && currentStep.targetMinSpeedMph !== undefined && (
                  <div className="md-cal-hero-badge">
                    Target ≥ {currentStep.targetMinSpeedMph} mph · Now{' '}
                    {liveSpeedMph !== null ? `${liveSpeedMph.toFixed(1)} mph` : '—'}
                  </div>
                )}

                {currentStep.phase === 'coastdown' &&
                  currentStep.targetMaxSpeedMph !== undefined && (
                    <div className="md-cal-hero-badge">
                      Coast to ≤ {currentStep.targetMaxSpeedMph} mph · Now{' '}
                      {liveSpeedMph !== null ? `${liveSpeedMph.toFixed(1)} mph` : '—'}
                    </div>
                  )}

                {currentStep.targetSpeedMph !== undefined &&
                  currentStep.speedToleranceMph !== undefined && (
                    <div
                      className={`md-cal-hero-badge ${
                        speedBandStatus === 'in'
                          ? 'band-ok'
                          : speedBandStatus === 'low' || speedBandStatus === 'high'
                            ? 'band-warn'
                            : ''
                      }`}
                    >
                      Target {currentStep.targetSpeedMph} ± {currentStep.speedToleranceMph} mph
                      {speedBandStatus === 'in'
                        ? ' · ON TARGET'
                        : speedBandStatus === 'low'
                          ? ' · SPEED UP ↑'
                          : speedBandStatus === 'high'
                            ? ' · EASE OFF ↓'
                            : ''}
                    </div>
                  )}
              </div>
            </>
          ) : null}
        </div>

        {/* Session Control Buttons */}
        <div className="md-cal-controls">
          {!isSessionActive ? (
            <button
              type="button"
              className="md-btn md-btn-filled lg"
              onClick={handleStart}
              disabled={busy}
            >
              <PlayIcon size={20} />
              {session.status === 'completed' || session.status === 'aborted'
                ? `Restart ${selectedProtocol.shortName}`
                : `Start ${selectedProtocol.shortName}`}
            </button>
          ) : (
            <>
              <button
                type="button"
                className="md-btn md-btn-filled lg"
                onClick={handlePauseResume}
              >
                {session.status === 'running' ? <PauseIcon size={20} /> : <PlayIcon size={20} />}
                {session.status === 'running' ? 'Pause' : 'Resume'}
              </button>
              <button type="button" className="md-btn md-btn-tonal lg" onClick={handleNext}>
                <SkipNextIcon size={20} />
                Next Step
              </button>
              <button type="button" className="md-btn md-btn-outlined lg" onClick={handleSkip}>
                Skip Step
              </button>
              <button type="button" className="md-btn md-btn-outlined lg" onClick={handleRepeat}>
                <ReplayIcon size={18} />
                Repeat Step
              </button>
              <button type="button" className="md-btn md-btn-danger lg" onClick={handleAbort}>
                <StopIcon size={18} />
                Abort
              </button>
            </>
          )}

          {session.samples.length > 0 && canShareCsv && (
            <button
              type="button"
              className="md-btn md-btn-filled lg"
              onClick={() => void handleShareCsv()}
            >
              <ShareIcon size={18} />
              Share CSV ({session.samples.length.toLocaleString()})
            </button>
          )}

          {session.samples.length > 0 && (
            <button type="button" className="md-btn md-btn-tonal lg" onClick={handleDownloadCsv}>
              <DownloadIcon size={18} />
              Download CSV ({session.samples.length.toLocaleString()})
            </button>
          )}
        </div>

        {/* Bike-Readable Live Telemetry */}
        <div className="md-cal-telemetry-grid">
          <div className="md-metric">
            <div className="md-metric-label">Live Speed</div>
            <div className="md-metric-value md-cal-metric-xl tone-success">
              {liveSpeedMph !== null ? liveSpeedMph.toFixed(1) : '—'}
              <span className="md-unit"> mph</span>
            </div>
            <div className="md-metric-sub">
              {telemetry.speedMps !== undefined ? `${telemetry.speedMps.toFixed(2)} m/s` : '—'}
              {currentStep?.targetSpeedMph !== undefined
                ? ` · Target ${currentStep.targetSpeedMph} mph`
                : currentStep?.targetMinSpeedMph !== undefined
                  ? ` · Goal ≥${currentStep.targetMinSpeedMph} mph`
                  : currentStep?.targetMaxSpeedMph !== undefined
                    ? ` · Goal ≤${currentStep.targetMaxSpeedMph} mph`
                    : ''}
            </div>
          </div>

          <div className="md-metric">
            <div className="md-metric-label">Trainer Watts</div>
            <div className="md-metric-value md-cal-metric-xl tone-primary">
              {telemetry.instantPowerW !== undefined ? telemetry.instantPowerW : '—'}
              <span className="md-unit"> W</span>
            </div>
            <div className="md-metric-sub">
              {wattsDelta !== null
                ? `PM Δ ${wattsDelta >= 0 ? '+' : ''}${wattsDelta} W`
                : 'Roller reported power'}
            </div>
          </div>

          <div className="md-metric">
            <div className="md-metric-label">Reference PM Watts</div>
            <div className="md-metric-value md-cal-metric-xl tone-tertiary">
              {powerMeterTelemetry?.instantPowerW !== undefined
                ? powerMeterTelemetry.instantPowerW
                : '—'}
              <span className="md-unit"> W</span>
            </div>
            <div className="md-metric-sub">
              Cadence:{' '}
              {powerMeterTelemetry?.cadenceRpm !== undefined
                ? `${powerMeterTelemetry.cadenceRpm} rpm`
                : '—'}
            </div>
          </div>

          <div className="md-metric">
            <div className="md-metric-label">Servo (Actual / Target)</div>
            <div className="md-metric-value md-cal-metric-xl tone-warning">
              {extraInfo ? extraInfo.servoPosition : '—'}
              <span className="md-unit"> / {currentStep ? currentStep.targetServo : '—'}</span>
            </div>
            <div className="md-metric-sub">
              {servoDelta === null
                ? 'Waiting for extra info'
                : servoDelta <= 15
                  ? 'Servo on target'
                  : `Moving (Δ ${servoDelta})`}
            </div>
          </div>

          <div className="md-metric">
            <div className="md-metric-label">PCB Temp &amp; Ticks</div>
            <div className="md-metric-value md-cal-metric-xl">
              {extraInfo ? `${extraInfo.temperature}` : '—'}
              <span className="md-unit"> °C</span>
            </div>
            <div className="md-metric-sub">
              Flywheel: {extraInfo ? extraInfo.flywheelRevs : '—'}
            </div>
          </div>
        </div>
      </section>

      {/* Step Schedule */}
      <section className="md-card">
        <div className="md-card-header">
          <h2>Protocol Steps ({totalSteps})</h2>
          <span className="md-muted">
            Automatic servo positioning &amp; phase-labeled 4 Hz CSV logging
          </span>
        </div>

        <div className="md-step-list">
          {activeProtocol.steps.map((step, idx) => {
            const isCurrent = isSessionActive && idx === session.stepIndex;
            const isDone =
              session.status === 'completed' || (isSessionActive && idx < session.stepIndex);
            return (
              <div
                key={step.id}
                className={`md-step-row ${isCurrent ? 'active' : isDone ? 'done' : ''}`}
              >
                <span className="md-step-num">{idx + 1}</span>
                <span className="md-step-title">{step.title}</span>
                <span className="md-step-meta">
                  Servo {step.targetServo} ·{' '}
                  {step.durationSec !== undefined
                    ? `${step.durationSec}s`
                    : step.targetMinSpeedMph !== undefined
                      ? `≥${step.targetMinSpeedMph} mph`
                      : step.targetMaxSpeedMph !== undefined
                        ? `≤${step.targetMaxSpeedMph} mph`
                        : step.phase}
                </span>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}

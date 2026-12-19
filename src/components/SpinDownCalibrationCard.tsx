import { type CSSProperties, useState } from 'react';
import {
  FecCalibrationProgress,
  FecCalibrationResponse,
  FecConditionCode,
  FecIrtSettings,
  SpinDownUiStage,
} from '../ant/irtProtocol';
import { mpsToDisplaySpeed } from '../ant/speedUnits';
import { SpinDownMode } from '../hooks/useAntDevice';
import {
  CheckIcon,
  InfoIcon,
  PlayIcon,
  ReplayIcon,
  SpeedIcon,
  StopIcon,
  WarningIcon,
} from './m3/Icons';
import { MdSwitch } from './m3/MdSwitch';

interface SpinDownCalibrationCardProps {
  connected: boolean;
  busy: boolean;
  liveSpeedMps?: number;
  fecSettings: FecIrtSettings | null;
  stage: SpinDownUiStage;
  activeMode: SpinDownMode | null;
  progress: FecCalibrationProgress | null;
  response: FecCalibrationResponse | null;
  refreshingSettings: boolean;
  onStartMagOff: (opts?: { skipWarmup?: boolean }) => Promise<void>;
  onStartMagOnKGap: (opts?: { skipWarmup?: boolean }) => Promise<void>;
  onAbort: () => Promise<void>;
  onClearResult: () => void;
}

const DEFAULT_TARGET_SPEED_MPS = 11.18;
export const DEFAULT_MAG_OFF_TARGET_MS = 5720;
export const DEFAULT_MAG_ON_TARGET_MS = 1830;

type StepStatus = 'pending' | 'active' | 'done' | 'error';

function getStepStatuses(stage: SpinDownUiStage): [StepStatus, StepStatus, StepStatus, StepStatus] {
  switch (stage) {
    case 'idle':
      return ['pending', 'pending', 'pending', 'pending'];
    case 'starting':
      return ['active', 'pending', 'pending', 'pending'];
    case 'warmup':
      return ['active', 'pending', 'pending', 'pending'];
    case 'accel':
      return ['done', 'active', 'pending', 'pending'];
    case 'coast':
      return ['done', 'done', 'active', 'pending'];
    case 'passed':
      return ['done', 'done', 'done', 'done'];
    case 'failed':
      return ['done', 'done', 'done', 'error'];
  }
}

function formatSpeedMph(mps: number): string {
  return `${mpsToDisplaySpeed(mps, 'mph').toFixed(1)} mph`;
}

function formatConditionLabel(code: FecConditionCode): string {
  switch (code) {
    case 'ok':
      return 'OK';
    case 'too_low':
      return 'Low';
    default:
      return '—';
  }
}

export function SpinDownCalibrationCard({
  connected,
  busy,
  liveSpeedMps,
  fecSettings,
  stage,
  activeMode,
  progress,
  response,
  refreshingSettings,
  onStartMagOff,
  onStartMagOnKGap,
  onAbort,
  onClearResult,
}: SpinDownCalibrationCardProps) {
  const [selectedMode, setSelectedMode] = useState<SpinDownMode>('mag_off');
  const [skipWarmup, setSkipWarmup] = useState(false);

  const isActive =
    stage === 'starting' || stage === 'warmup' || stage === 'accel' || stage === 'coast';
  const isResult = stage === 'passed' || stage === 'failed';
  const effectiveMode: SpinDownMode = isActive || isResult ? (activeMode ?? selectedMode) : selectedMode;

  const targetSpeedMps = progress?.targetSpeedMps ?? DEFAULT_TARGET_SPEED_MPS;
  const targetSpinDownMs =
    progress?.targetSpinDownTimeMs ??
    (effectiveMode === 'mag_on' ? DEFAULT_MAG_ON_TARGET_MS : DEFAULT_MAG_OFF_TARGET_MS);
  const ambientTempC = progress?.temperatureC ?? response?.temperatureC;
  const speedPct =
    liveSpeedMps !== undefined && targetSpeedMps > 0
      ? Math.min(100, Math.max(0, Math.round((liveSpeedMps / targetSpeedMps) * 100)))
      : 0;

  const stepStatuses = getStepStatuses(stage);
  const steps = [
    { key: 'warmup', label: '1. Warmup', status: stepStatuses[0] },
    { key: 'accel', label: '2. Accelerate', status: stepStatuses[1] },
    { key: 'coast', label: '3. Coast', status: stepStatuses[2] },
    { key: 'result', label: '4. Result', status: stepStatuses[3] },
  ] as const;

  const statusChip = (() => {
    switch (stage) {
      case 'starting':
        return <span className="md-chip warn">Starting…</span>;
      case 'warmup':
        return <span className="md-chip warn">Warmup Required</span>;
      case 'accel':
        return <span className="md-chip primary">Accelerate</span>;
      case 'coast':
        return <span className="md-chip tertiary">Coasting…</span>;
      case 'passed':
        return (
          <span className="md-chip ok">
            <CheckIcon size={14} /> Passed
          </span>
        );
      case 'failed':
        return (
          <span className="md-chip danger">
            <WarningIcon size={14} /> Failed / Aborted
          </span>
        );
      default:
        return <span className="md-chip">{connected ? 'Ready' : 'Roller Disconnected'}</span>;
    }
  })();

  const handleStart = () => {
    if (selectedMode === 'mag_on') {
      void onStartMagOnKGap({ skipWarmup }).catch(() => {});
    } else {
      void onStartMagOff({ skipWarmup }).catch(() => {});
    }
  };

  const stepPillStyle = (status: StepStatus): CSSProperties => {
    if (status === 'active') {
      return {
        background: 'var(--md-sys-color-primary-container)',
        color: 'var(--md-sys-color-on-primary-container)',
        border: '1px solid var(--md-sys-color-primary)',
        fontWeight: 600,
      };
    }
    if (status === 'done') {
      return {
        background: 'var(--md-ext-color-success-container)',
        color: 'var(--md-ext-color-on-success-container)',
        border: '1px solid transparent',
        fontWeight: 500,
      };
    }
    if (status === 'error') {
      return {
        background: 'var(--md-sys-color-error-container)',
        color: 'var(--md-sys-color-on-error-container)',
        border: '1px solid var(--md-sys-color-error)',
        fontWeight: 600,
      };
    }
    return {
      background: 'var(--md-sys-color-surface-container)',
      color: 'var(--md-sys-color-on-surface-variant)',
      border: '1px solid var(--md-sys-color-outline-variant)',
    };
  };

  return (
    <section className="md-card">
      <div className="md-card-header">
        <div className="md-card-title-group">
          <span className="md-card-icon">
            <SpeedIcon size={22} />
          </span>
          <div>
            <h2>Spin-Down Calibration</h2>
            <p className="md-muted" style={{ margin: 0, fontSize: '0.8rem' }}>
              Measure tire rolling resistance (F_rr) or magnetic air-gap scale (k_gap) directly on
              the roller
            </p>
          </div>
        </div>
        <div className="md-row">{statusChip}</div>
      </div>

      <div className="md-stack" style={{ gap: 14 }}>
        {/* Mode Selector & Bench Skip-Warmup Toggle */}
        <div
          className="md-row"
          style={{ justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}
        >
          <div className="md-segmented" role="group" aria-label="Spin-down calibration mode">
            <button
              type="button"
              className={`md-segmented-btn ${effectiveMode === 'mag_off' ? 'selected' : ''}`}
              disabled={isActive}
              onClick={() => setSelectedMode('mag_off')}
            >
              {effectiveMode === 'mag_off' && <CheckIcon size={16} />}
              Rolling Resistance (Mag-OFF)
            </button>
            <button
              type="button"
              className={`md-segmented-btn ${effectiveMode === 'mag_on' ? 'selected' : ''}`}
              disabled={isActive}
              onClick={() => setSelectedMode('mag_on')}
            >
              {effectiveMode === 'mag_on' && <CheckIcon size={16} />}
              Magnetic Scale · k_gap (Mag-ON)
            </button>
          </div>

          <MdSwitch
            checked={skipWarmup}
            onChange={setSkipWarmup}
            disabled={isActive}
            label="Skip Warmup (Bench Override)"
          />
        </div>

        {/* Mode Prerequisite & Command Info */}
        {effectiveMode === 'mag_on' ? (
          <div className="md-banner info">
            <span className="md-banner-icon">
              <InfoIcon size={18} />
            </span>
            <div>
              <strong>Mag-ON k_gap Prerequisite:</strong> Requires zeroed servo offset and a prior{' '}
              <strong>Mag-OFF</strong> calibration. Spins up to 25.0 mph with the magnet parked OFF
              (~190 W), then engages the magnet automatically as you coast down from ~18 mph to 4.5
              mph, compensates for drum heating, saves <strong>k_gap</strong>, and parks the magnet
              OFF on exit.
            </div>
          </div>
        ) : (
          <div className="md-banner info">
            <span className="md-banner-icon">
              <InfoIcon size={18} />
            </span>
            <div>
              <strong>Mag-OFF Rolling Resistance:</strong> Automatically parks the magnet OFF and
              measures rolling resistance as the rollers coast from ~22 mph down to 4.5 mph.{' '}
              {skipWarmup
                ? 'Bench override enabled — warmup requirement bypassed.'
                : 'Includes a ~5-minute (~1.25 mi) warmup check before coastdown.'}
            </div>
          </div>
        )}

        {/* 4-Step Progress Indicator */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))',
            gap: 8,
          }}
          aria-label="Spin-down calibration steps"
        >
          {steps.map((step) => (
            <div
              key={step.key}
              style={{
                ...stepPillStyle(step.status),
                padding: '8px 12px',
                borderRadius: 'var(--md-sys-shape-corner-small)',
                fontSize: '0.82rem',
                display: 'flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              {step.status === 'done' && <CheckIcon size={15} />}
              {step.status === 'error' && <WarningIcon size={15} />}
              <span>{step.label}</span>
            </div>
          ))}
        </div>

        {/* Live Stage Guidance Banner */}
        {stage === 'starting' && (
          <div className="md-banner warn">
            <span className="md-banner-icon">
              <InfoIcon size={18} />
            </span>
            <div>
              <strong>Starting calibration…</strong> Waiting for the roller to enter calibration
              mode…
            </div>
          </div>
        )}

        {stage === 'warmup' && (
          <div className="md-banner warn">
            <span className="md-banner-icon">
              <WarningIcon size={18} />
            </span>
            <div>
              <strong>Warmup in progress:</strong> Pedal steadily at a comfortable pace (~15 mph)
              until the rollers finish warming up (~5 min / 1.25 mi). Acceleration guidance will
              start automatically once warm.
            </div>
          </div>
        )}

        {stage === 'accel' && (
          <div className="md-stack" style={{ gap: 8 }}>
            <div className="md-banner update">
              <span className="md-banner-icon">
                <SpeedIcon size={18} />
              </span>
              <div>
                <strong>Accelerate to {formatSpeedMph(targetSpeedMps)}:</strong> Pedal smoothly up
                to {formatSpeedMph(targetSpeedMps)}. Wait for the <strong>Coast</strong> prompt
                before stopping.
              </div>
            </div>
            <div
              className="md-progress-track"
              role="progressbar"
              aria-valuenow={speedPct}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label="Speed progress toward target"
            >
              <div className="md-progress-fill" style={{ width: `${speedPct}%` }} />
            </div>
          </div>
        )}

        {stage === 'coast' && (
          <div className="md-banner update">
            <span className="md-banner-icon">
              <SpeedIcon size={18} />
            </span>
            <div>
              <strong>Stop pedaling &amp; coast!</strong>{' '}
              {effectiveMode === 'mag_on'
                ? 'The magnet is engaging automatically — keep your feet still and let the rollers coast freely down below '
                : 'Keep your feet still and let the rollers coast freely down below '}
              {formatSpeedMph(2.0)}. Do not brake or re-pedal.
            </div>
          </div>
        )}

        {stage === 'passed' && response && (
          <div
            className="md-banner"
            style={{
              background: 'var(--md-ext-color-success-container)',
              color: 'var(--md-ext-color-on-success-container)',
            }}
          >
            <span className="md-banner-icon">
              <CheckIcon size={18} />
            </span>
            <div>
              <strong>
                {effectiveMode === 'mag_on'
                  ? 'Magnetic scale (k_gap) calibration passed & saved!'
                  : 'Rolling resistance calibration passed & saved!'}
              </strong>{' '}
              Measured coast time:{' '}
              <strong>
                {response.spinDownTimeMs !== undefined
                  ? `${(response.spinDownTimeMs / 1000).toFixed(2)} s`
                  : '—'}
              </strong>
              {effectiveMode === 'mag_off' && (
                <>
                  {' · '}
                  {refreshingSettings ? (
                    <span>Refreshing saved F_rr…</span>
                  ) : fecSettings ? (
                    <span>
                      Saved <strong>F_rr = {fecSettings.rr.toFixed(3)} N</strong>
                    </span>
                  ) : (
                    <span>Read settings on Bench tab to view saved F_rr.</span>
                  )}
                </>
              )}
              {effectiveMode === 'mag_on' && <> · Magnetic calibration saved and magnet parked OFF.</>}
            </div>
          </div>
        )}

        {stage === 'failed' && (
          <div className="md-banner error" role="alert">
            <span className="md-banner-icon">
              <WarningIcon size={18} />
            </span>
            <div>
              <strong>Spin-down calibration failed or was aborted.</strong> Previous calibration
              values remain unchanged. Common causes: re-pedaling or braking during coastdown,
              taking too long on a step, out-of-range result, or manual abort.
            </div>
          </div>
        )}

        {/* Live Telemetry & Calibration Metrics */}
        <div className="md-metrics">
          <div className="md-metric">
            <div className="md-metric-label">Live Speed</div>
            <div className="md-metric-value">
              {liveSpeedMps !== undefined ? formatSpeedMph(liveSpeedMps) : '—'}
            </div>
            <div className="md-muted" style={{ fontSize: '0.75rem', marginTop: 2 }}>
              {!connected
                ? 'Connect roller to read'
                : liveSpeedMps === undefined
                  ? 'Waiting for speed…'
                  : stage === 'accel'
                    ? `${speedPct}% of target`
                    : 'Current roller speed'}
            </div>
          </div>

          <div className="md-metric">
            <div className="md-metric-label">Target Speed</div>
            <div className="md-metric-value">{formatSpeedMph(targetSpeedMps)}</div>
            <div className="md-muted" style={{ fontSize: '0.75rem', marginTop: 2 }}>
              {effectiveMode === 'mag_on'
                ? stage === 'coast'
                  ? 'Magnet engaged for coast'
                  : 'Magnet OFF for spin-up (~190 W)'
                : 'Magnet parked (OFF)'}
            </div>
          </div>

          <div className="md-metric">
            <div className="md-metric-label">Roller Temp</div>
            <div className="md-metric-value">
              {ambientTempC !== undefined ? `${ambientTempC.toFixed(1)} °C` : '—'}
            </div>
            <div className="md-muted" style={{ fontSize: '0.75rem', marginTop: 2 }}>
              {progress
                ? `Warmup: ${formatConditionLabel(progress.temperatureCondition)} · Speed: ${formatConditionLabel(progress.speedCondition)}`
                : 'Measured during calibration'}
            </div>
          </div>

          <div className="md-metric">
            <div className="md-metric-label">
              {stage === 'passed' && response?.spinDownTimeMs !== undefined
                ? 'Measured Spin-Down'
                : 'Target Spin-Down'}
            </div>
            <div className="md-metric-value">
              {stage === 'passed' && response?.spinDownTimeMs !== undefined
                ? `${(response.spinDownTimeMs / 1000).toFixed(2)} s`
                : `${(targetSpinDownMs / 1000).toFixed(2)} s`}
            </div>
            <div className="md-muted" style={{ fontSize: '0.75rem', marginTop: 2 }}>
              {stage === 'passed' && response?.spinDownTimeMs !== undefined
                ? `Target ~${(targetSpinDownMs / 1000).toFixed(2)} s`
                : effectiveMode === 'mag_on'
                  ? 'Expected coast time (Mag-ON)'
                  : 'Expected coast time (Mag-OFF)'}
            </div>
          </div>

          <div className="md-metric">
            <div className="md-metric-label">Rolling Resistance (F_rr)</div>
            <div className="md-metric-value">
              {fecSettings ? `${fecSettings.rr.toFixed(3)} N` : '—'}
            </div>
            <div className="md-muted" style={{ fontSize: '0.75rem', marginTop: 2 }}>
              {refreshingSettings
                ? 'Refreshing from roller…'
                : fecSettings
                  ? 'Saved on roller'
                  : 'Read settings on Bench tab'}
            </div>
          </div>
        </div>

        {/* Action Buttons */}
        <div className="md-row">
          <button
            type="button"
            className="md-btn md-btn-filled"
            disabled={!connected || busy || isActive}
            onClick={handleStart}
          >
            <PlayIcon size={18} />
            {selectedMode === 'mag_on'
              ? 'Start Mag-ON Spin-Down'
              : 'Start Mag-OFF Spin-Down'}
          </button>

          <button
            type="button"
            className="md-btn md-btn-danger"
            disabled={!connected || busy || !isActive}
            onClick={() => void onAbort().catch(() => {})}
          >
            <StopIcon size={16} />
            Abort
          </button>

          {isResult && (
            <button
              type="button"
              className="md-btn md-btn-tonal"
              disabled={busy}
              onClick={onClearResult}
            >
              <ReplayIcon size={16} />
              Clear Result
            </button>
          )}
        </div>
      </div>
    </section>
  );
}

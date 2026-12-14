import { useState } from 'react';
import {
  BikePowerTelemetry,
  DeviceType,
  IrtExtraInfo,
  RESISTANCE_MODE_LABELS,
  SERVO_LIMITS,
  TrainerTelemetry,
} from '../ant/irtProtocol';
import {
  ActiveDevice,
  DeviceConnectionState,
  RideSample,
  RideStats,
} from '../hooks/useAntDevice';
import { LiveRideChart } from './LiveRideChart';

const MPS_TO_MPH = 2.23693629;
const METERS_TO_MILES = 0.000621371;

function formatElapsed(totalSeconds: number): string {
  const sec = Math.floor(totalSeconds);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

interface RideViewProps {
  activeDevice: ActiveDevice | null;
  connectionState?: DeviceConnectionState;
  powerMeterDevice?: ActiveDevice | null;
  powerMeterConnectionState?: DeviceConnectionState;
  powerMeterTelemetry?: BikePowerTelemetry | null;
  busy: boolean;
  screenAwake?: boolean;
  extraInfo: IrtExtraInfo | null;
  telemetry: TrainerTelemetry;
  rideSamples: RideSample[];
  rideStats: RideStats;
  trainerMode: 'servo' | 'erg' | 'resistance' | 'grade';
  ergWatts: number;
  gradePct: number;
  basicPct: number;
  onErgWattsChange: (watts: number) => void;
  onGradePctChange: (grade: number) => void;
  onBasicPctChange: (pct: number) => void;
  onResetRide: () => void;
  onSetTargetPower: (watts: number) => Promise<void>;
  onSetTrackResistance: (gradePct: number) => Promise<void>;
  onSetBasicResistance: (pct: number) => Promise<void>;
  onMoveServo: (pos: number) => Promise<void>;
}

export function RideView({
  activeDevice,
  connectionState = 'disconnected',
  powerMeterDevice = null,
  powerMeterConnectionState = 'disconnected',
  powerMeterTelemetry = null,
  busy,
  screenAwake = false,
  extraInfo,
  telemetry,
  rideSamples,
  rideStats,
  trainerMode,
  ergWatts,
  gradePct,
  basicPct,
  onErgWattsChange,
  onGradePctChange,
  onBasicPctChange,
  onResetRide,
  onSetTargetPower,
  onSetTrackResistance,
  onSetBasicResistance,
  onMoveServo,
}: RideViewProps) {
  const [avgWindow, setAvgWindow] = useState<3 | 10 | 30>(3);
  const [showSpeed, setShowSpeed] = useState(true);
  const [showServo, setShowServo] = useState(true);

  const isFec = activeDevice?.deviceType === DeviceType.FEC;
  const speedMph = telemetry.speedMps !== undefined ? telemetry.speedMps * MPS_TO_MPH : null;
  const speedKph = telemetry.speedMps !== undefined ? telemetry.speedMps * 3.6 : null;
  const distMiles = rideStats.distanceMeters * METERS_TO_MILES;
  const avgPower =
    avgWindow === 3
      ? rideStats.powerAvg3s
      : avgWindow === 10
        ? rideStats.powerAvg10s
        : rideStats.powerAvg30s;

  return (
    <div className="ride-layout">
      {/* Hero Ride Metrics */}
      <section className="card">
        <div className="card-header">
          <div className="row">
            <h2>Live Ride Telemetry</h2>
            {connectionState === 'searching' && <span className="pill warn">Searching…</span>}
            {connectionState === 'lost' && (
              <span className="pill danger">Disconnected (No signal)</span>
            )}
            {screenAwake && <span className="pill ok">Screen Awake</span>}
          </div>
          <div className="row">
            <select
              value={avgWindow}
              onChange={(e) => setAvgWindow(Number(e.target.value) as 3 | 10 | 30)}
              aria-label="Power average window"
            >
              <option value={3}>3s Avg Power</option>
              <option value={10}>10s Avg Power</option>
              <option value={30}>30s Avg Power</option>
            </select>
            <button className="btn sm" onClick={onResetRide}>
              Reset Ride
            </button>
          </div>
        </div>

        <div className="ride-metrics">
          <div className="metric">
            <div className="metric-label">
              {powerMeterDevice ? 'Roller Power' : 'Power'}
            </div>
            <div className="metric-value hero">
              {telemetry.instantPowerW !== undefined ? `${telemetry.instantPowerW}` : '—'}
              <span className="unit"> W</span>
            </div>
            <div className="metric-sub">Max {rideStats.maxPowerW} W</div>
          </div>

          {powerMeterDevice && (
            <div className="metric">
              <div className="metric-label">
                Power Meter (ID {powerMeterDevice.deviceId || 'Any'})
              </div>
              <div className="metric-value hero" style={{ color: '#c084fc' }}>
                {powerMeterTelemetry?.instantPowerW !== undefined
                  ? `${powerMeterTelemetry.instantPowerW}`
                  : '—'}
                <span className="unit"> W</span>
              </div>
              <div className="metric-sub">
                {powerMeterConnectionState === 'connected' &&
                powerMeterTelemetry?.instantPowerW !== undefined &&
                telemetry.instantPowerW !== undefined
                  ? `Δ ${powerMeterTelemetry.instantPowerW - telemetry.instantPowerW >= 0 ? '+' : ''}${powerMeterTelemetry.instantPowerW - telemetry.instantPowerW} W vs Roller`
                  : powerMeterConnectionState === 'searching'
                    ? 'Searching…'
                    : powerMeterConnectionState === 'lost'
                      ? 'No signal'
                      : 'Waiting for data'}
              </div>
            </div>
          )}

          <div className="metric">
            <div className="metric-label">{avgWindow}s Avg Power</div>
            <div className="metric-value" style={{ color: '#38bdf8' }}>
              {avgPower}
              <span className="unit"> W</span>
            </div>
            <div className="metric-sub">
              Target: {extraInfo ? extraInfo.target : '—'}
            </div>
          </div>

          <div className="metric">
            <div className="metric-label">Speed</div>
            <div className="metric-value" style={{ color: '#4ade80' }}>
              {speedMph !== null ? speedMph.toFixed(1) : '—'}
              <span className="unit"> mph</span>
            </div>
            <div className="metric-sub">
              {speedKph !== null ? `${speedKph.toFixed(1)} km/h` : '—'}
            </div>
          </div>

          <div className="metric">
            <div className="metric-label">Cadence</div>
            <div className="metric-value">
              {telemetry.cadenceRpm !== undefined ? telemetry.cadenceRpm : '—'}
              <span className="unit"> rpm</span>
            </div>
            <div className="metric-sub">
              PM: {extraInfo?.powerMeterConnected ? 'Connected' : 'Off'}
            </div>
          </div>

          <div className="metric">
            <div className="metric-label">Elapsed Time</div>
            <div className="metric-value">{formatElapsed(rideStats.elapsedSeconds)}</div>
            <div className="metric-sub">
              Dist: {distMiles.toFixed(2)} mi ({(rideStats.distanceMeters / 1000).toFixed(2)} km)
            </div>
          </div>

          <div className="metric">
            <div className="metric-label">Servo / Mode</div>
            <div className="metric-value" style={{ color: '#f59e0b' }}>
              {extraInfo ? extraInfo.servoPosition : '—'}
            </div>
            <div className="metric-sub">
              {extraInfo
                ? `${RESISTANCE_MODE_LABELS[extraInfo.resistanceMode] ?? extraInfo.resistanceMode} · ${extraInfo.temperature}°C`
                : '—'}
              {telemetry.resistancePct !== undefined ? ` · ${telemetry.resistancePct}%` : ''}
            </div>
          </div>
        </div>
      </section>

      {/* Live Chart */}
      <section className="card">
        <div className="card-header">
          <h2>Realtime Chart (5 min window)</h2>
          <div className="row">
            <span className="legend-dot" style={{ color: '#38bdf8' }}>
              ● Power (W)
            </span>
            <label className="checkbox-item">
              <input
                type="checkbox"
                checked={showSpeed}
                onChange={(e) => setShowSpeed(e.target.checked)}
              />
              <span style={{ color: '#4ade80' }}>Speed (mph)</span>
            </label>
            <label className="checkbox-item">
              <input
                type="checkbox"
                checked={showServo}
                onChange={(e) => setShowServo(e.target.checked)}
              />
              <span style={{ color: '#f59e0b' }}>Servo</span>
            </label>
          </div>
        </div>

        <LiveRideChart samples={rideSamples} showSpeed={showSpeed} showServo={showServo} />
      </section>

      {/* Quick In-Ride Resistance Controls */}
      <section className="card">
        <div className="card-header">
          <h2>Quick Resistance Controls</h2>
          <span className="muted">
            {isFec ? 'FE-C active (ERG / Grade / Basic / Servo)' : 'Bike Power mode (Direct Servo)'}
          </span>
        </div>

        <div className="form-grid">
          {isFec && (
            <>
              <div className="field">
                <label>
                  ERG Target Power (Watts){trainerMode === 'erg' ? ' · Active' : ''}
                </label>
                <div className="row">
                  <button
                    className="btn sm"
                    disabled={!activeDevice || busy}
                    onClick={() => {
                      const next = Math.max(0, ergWatts - 10);
                      onErgWattsChange(next);
                      void onSetTargetPower(next);
                    }}
                  >
                    -10W
                  </button>
                  <input
                    type="number"
                    min={0}
                    max={2000}
                    step={5}
                    value={ergWatts}
                    onChange={(e) => onErgWattsChange(Number(e.target.value))}
                    style={{ width: 90 }}
                  />
                  <button
                    className="btn sm"
                    disabled={!activeDevice || busy}
                    onClick={() => {
                      const next = Math.min(2000, ergWatts + 10);
                      onErgWattsChange(next);
                      void onSetTargetPower(next);
                    }}
                  >
                    +10W
                  </button>
                  <button
                    className={`btn sm ${trainerMode === 'erg' ? 'primary' : ''}`}
                    disabled={!activeDevice || busy}
                    onClick={() => void onSetTargetPower(ergWatts)}
                  >
                    Set ERG
                  </button>
                </div>
              </div>

              <div className="field">
                <label>Sim Grade (%){trainerMode === 'grade' ? ' · Active' : ''}</label>
                <div className="row">
                  <button
                    className="btn sm"
                    disabled={!activeDevice || busy}
                    onClick={() => {
                      const next = Number((gradePct - 1).toFixed(1));
                      onGradePctChange(next);
                      void onSetTrackResistance(next);
                    }}
                  >
                    -1%
                  </button>
                  <input
                    type="number"
                    min={-20}
                    max={25}
                    step={0.5}
                    value={gradePct}
                    onChange={(e) => onGradePctChange(Number(e.target.value))}
                    style={{ width: 85 }}
                  />
                  <button
                    className="btn sm"
                    disabled={!activeDevice || busy}
                    onClick={() => {
                      const next = Number((gradePct + 1).toFixed(1));
                      onGradePctChange(next);
                      void onSetTrackResistance(next);
                    }}
                  >
                    +1%
                  </button>
                  <button
                    className={`btn sm ${trainerMode === 'grade' ? 'primary' : ''}`}
                    disabled={!activeDevice || busy}
                    onClick={() => void onSetTrackResistance(gradePct)}
                  >
                    Set Grade
                  </button>
                </div>
              </div>

              <div className="field">
                <label>
                  Basic Resistance (%){trainerMode === 'resistance' ? ' · Active' : ''}
                </label>
                <div className="row">
                  <input
                    type="number"
                    min={0}
                    max={100}
                    step={5}
                    value={basicPct}
                    onChange={(e) => onBasicPctChange(Number(e.target.value))}
                    style={{ width: 90 }}
                  />
                  <button
                    className={`btn sm ${trainerMode === 'resistance' ? 'primary' : ''}`}
                    disabled={!activeDevice || busy}
                    onClick={() => void onSetBasicResistance(basicPct)}
                  >
                    Set %
                  </button>
                </div>
              </div>
            </>
          )}

          <div className="field">
            <label>Quick Servo Stops</label>
            <div className="row">
              <button
                className="btn sm"
                disabled={!activeDevice || busy}
                onClick={() => void onMoveServo(SERVO_LIMITS.MAX_RESISTANCE)}
              >
                800 (Max)
              </button>
              <button
                className="btn sm"
                disabled={!activeDevice || busy}
                onClick={() => void onMoveServo(1200)}
              >
                1200 (Mid)
              </button>
              <button
                className="btn sm"
                disabled={!activeDevice || busy}
                onClick={() => void onMoveServo(SERVO_LIMITS.MIN_RESISTANCE)}
              >
                1600 (Min)
              </button>
              <button
                className="btn sm"
                disabled={!activeDevice || busy}
                onClick={() => void onMoveServo(SERVO_LIMITS.PARKED_OFF)}
              >
                2000 (Park)
              </button>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

import { RideSample } from '../hooks/useAntDevice';

interface LiveRideChartProps {
  samples: RideSample[];
  showSpeed: boolean;
  showServo: boolean;
}

export function LiveRideChart({ samples, showSpeed, showServo }: LiveRideChartProps) {
  const width = 800;
  const height = 240;
  const padL = 48;
  const padR = 44;
  const padT = 16;
  const padB = 26;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  if (samples.length < 2) {
    return (
      <div className="chart-empty">
        Waiting for live telemetry samples… Connect to a roller and spin to see the realtime chart.
      </div>
    );
  }

  const maxPower = Math.max(250, Math.ceil((Math.max(...samples.map((s) => s.powerW)) + 40) / 50) * 50);
  const maxSpeed = Math.max(25, Math.ceil((Math.max(...samples.map((s) => s.speedMph)) + 5) / 5) * 5);

  const xAt = (i: number) => padL + (i / (samples.length - 1)) * plotW;
  const yPower = (w: number) => padT + plotH - (Math.min(w, maxPower) / maxPower) * plotH;
  const ySpeed = (mph: number) => padT + plotH - (Math.min(mph, maxSpeed) / maxSpeed) * plotH;
  // Servo range 800..2000 (inverted: 800 = max resistance = top, 2000 = off = bottom)
  const yServo = (pos: number) => {
    const clamped = Math.min(2000, Math.max(800, pos));
    const norm = (2000 - clamped) / 1200;
    return padT + plotH - norm * plotH;
  };

  const powerPoints = samples.map((s, i) => `${xAt(i).toFixed(1)},${yPower(s.powerW).toFixed(1)}`).join(' ');
  const powerArea = `${padL},${padT + plotH} ${powerPoints} ${(padL + plotW).toFixed(1)},${padT + plotH}`;

  const speedPoints = samples
    .map((s, i) => `${xAt(i).toFixed(1)},${ySpeed(s.speedMph).toFixed(1)}`)
    .join(' ');

  const servoPoints = samples
    .map((s, i) => (s.servoPos !== null ? `${xAt(i).toFixed(1)},${yServo(s.servoPos).toFixed(1)}` : null))
    .filter(Boolean)
    .join(' ');

  const gridTicks = [0, 0.25, 0.5, 0.75, 1];
  const spanSec = Math.round((samples[samples.length - 1].timestampMs - samples[0].timestampMs) / 1000);

  return (
    <div className="chart-wrap">
      <svg viewBox={`0 0 ${width} ${height}`} className="ride-svg" role="img" aria-label="Live ride telemetry chart">
        <defs>
          <linearGradient id="pwrGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.35" />
            <stop offset="100%" stopColor="#38bdf8" stopOpacity="0.02" />
          </linearGradient>
        </defs>

        {gridTicks.map((frac) => {
          const y = padT + plotH - frac * plotH;
          const pLabel = Math.round(maxPower * frac);
          const sLabel = Math.round(maxSpeed * frac);
          return (
            <g key={frac}>
              <line x1={padL} y1={y} x2={padL + plotW} y2={y} stroke="#1e293b" strokeWidth="1" />
              <text x={padL - 8} y={y + 4} textAnchor="end" fill="#94a3b8" fontSize="11" fontFamily="monospace">
                {pLabel}W
              </text>
              {showSpeed && (
                <text x={padL + plotW + 8} y={y + 4} textAnchor="start" fill="#4ade80" fontSize="11" fontFamily="monospace">
                  {sLabel}
                </text>
              )}
            </g>
          );
        })}

        {/* Power area + line */}
        <polygon points={powerArea} fill="url(#pwrGrad)" />
        <polyline points={powerPoints} fill="none" stroke="#38bdf8" strokeWidth="2.2" strokeLinejoin="round" />

        {/* Speed line */}
        {showSpeed && (
          <polyline points={speedPoints} fill="none" stroke="#4ade80" strokeWidth="1.8" strokeLinejoin="round" />
        )}

        {/* Servo resistance line */}
        {showServo && servoPoints && (
          <polyline
            points={servoPoints}
            fill="none"
            stroke="#f59e0b"
            strokeWidth="1.6"
            strokeDasharray="4 3"
            strokeLinejoin="round"
          />
        )}

        {/* X-axis labels */}
        <text x={padL} y={height - 6} fill="#64748b" fontSize="11" fontFamily="monospace">
          -{spanSec}s
        </text>
        <text x={padL + plotW} y={height - 6} textAnchor="end" fill="#64748b" fontSize="11" fontFamily="monospace">
          now ({samples.length} pts)
        </text>
      </svg>
    </div>
  );
}

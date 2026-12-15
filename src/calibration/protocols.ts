import { SERVO_LIMITS } from '../ant/irtProtocol';

export const MPS_TO_MPH = 2.23693629;
export const DEFAULT_THERMAL_SERVO = 1150;
export const DEFAULT_THERMAL_SPEED_MPH = 15;
export const DEFAULT_THERMAL_DURATION_MIN = 15;

export type CalibrationProtocolId =
  | 'full_suite'
  | 'coastdown'
  | 'speed_sweep'
  | 'sprints'
  | 'thermal_soak';

export type CalibrationPhase =
  | 'spinup'
  | 'coastdown'
  | 'hold'
  | 'sprint'
  | 'rest'
  | 'cooldown';

export interface CalibrationStep {
  id: string;
  phase: CalibrationPhase;
  title: string;
  instruction: string;
  targetServo: number;
  /** Auto-advance threshold for `spinup` steps (mph) */
  targetMinSpeedMph?: number;
  /** Auto-advance threshold for speed-triggered `coastdown` steps (mph) */
  targetMaxSpeedMph?: number;
  /** Target steady speed (mph) for `hold` / `cooldown` / `sprint` guidance */
  targetSpeedMph?: number;
  /** Plus/minus tolerance band (mph) around `targetSpeedMph` */
  speedToleranceMph?: number;
  /** Duration in seconds for timed steps (`hold`, `sprint`, `rest`, `cooldown`, or timed `coastdown`) */
  durationSec?: number;
}

export interface CalibrationProtocolConfig {
  /** Thermal soak servo position (default 1150, clamped to 800..2000) */
  thermalServo?: number;
  /** Thermal soak steady target speed in mph (default 15, clamped to 10..28) */
  thermalSpeedMph?: number;
  /** Thermal soak steady-state duration in minutes (default 15, clamped to 1..60) */
  thermalDurationMin?: number;
  /** Include optional 1450 low-resistance servo check in speed_sweep (default false) */
  includeLowResCheck?: boolean;
}

export interface CalibrationProtocol {
  id: CalibrationProtocolId;
  name: string;
  shortName: string;
  estimatedMinutes: number;
  description: string;
  purpose: string;
  steps: CalibrationStep[];
}

function clamp(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.min(max, Math.max(min, val));
}

function buildCoastdownProtocol(): CalibrationProtocol {
  const steps: CalibrationStep[] = [];

  // 3x Magnet Parked OFF (2000) coastdowns
  for (let i = 1; i <= 3; i++) {
    steps.push({
      id: `mag_off_spinup_${i}`,
      phase: 'spinup',
      title: `Mag OFF Spin-Up ${i}/3`,
      instruction: 'SPIN UP TO 25 MPH',
      targetServo: SERVO_LIMITS.PARKED_OFF,
      targetMinSpeedMph: 25,
    });
    steps.push({
      id: `mag_off_coast_${i}`,
      phase: 'coastdown',
      title: `Mag OFF Coastdown ${i}/3`,
      instruction: 'STOP PEDALING & COAST',
      targetServo: SERVO_LIMITS.PARKED_OFF,
      targetMaxSpeedMph: 8,
    });
  }

  // 2x Magnet Locked at 1100 coastdowns
  for (let i = 1; i <= 2; i++) {
    steps.push({
      id: `mag_1100_spinup_${i}`,
      phase: 'spinup',
      title: `Mag 1100 Spin-Up ${i}/2`,
      instruction: 'SPIN UP TO 25 MPH',
      targetServo: 1100,
      targetMinSpeedMph: 25,
    });
    steps.push({
      id: `mag_1100_coast_${i}`,
      phase: 'coastdown',
      title: `Mag 1100 Coastdown ${i}/2`,
      instruction: 'STOP PEDALING & COAST',
      targetServo: 1100,
      targetMaxSpeedMph: 8,
    });
  }

  return {
    id: 'coastdown',
    name: 'Coastdowns (Base Curve & Inertia)',
    shortName: 'Coastdowns',
    estimatedMinutes: 3,
    description:
      '3× spin-up to ≥25 mph & coast to ≤8 mph with magnet parked (2000), then 2× with magnet at 1100.',
    purpose: 'Measures base drag/rolling resistance P_base(v) and effective rotational mass M_eff.',
    steps,
  };
}

function buildSpeedSweepProtocol(config?: CalibrationProtocolConfig): CalibrationProtocol {
  const includeLowResCheck = config?.includeLowResCheck ?? false;
  const sweepPlan: Array<{ servo: number; speedsMph: number[] }> = [
    ...(includeLowResCheck ? [{ servo: 1450, speedsMph: [10, 15, 20, 25, 30] }] : []),
    { servo: 1300, speedsMph: [10, 15, 20, 25, 30] },
    { servo: 1100, speedsMph: [10, 15, 20, 25] },
    { servo: 900, speedsMph: [10, 15] },
  ];
  const steps: CalibrationStep[] = [];

  for (const { servo, speedsMph } of sweepPlan) {
    for (const speed of speedsMph) {
      steps.push({
        id: `servo_${servo}_mph_${speed}`,
        phase: 'hold',
        title: `Servo ${servo} · ${speed} mph`,
        instruction: `HOLD ${speed} MPH`,
        targetServo: servo,
        targetSpeedMph: speed,
        speedToleranceMph: 1.5,
        durationSec: 15,
      });
    }
  }

  const rangeSummary = sweepPlan
    .map(({ servo, speedsMph }) => `${servo} (${speedsMph[0]}–${speedsMph[speedsMph.length - 1]} mph)`)
    .join(', ');

  return {
    id: 'speed_sweep',
    name: 'Speed Sweep (Eddy Curve & LUT)',
    shortName: 'Speed Sweep',
    estimatedMinutes: includeLowResCheck ? 5 : 4,
    description: `15 s steady holds across realistic speed ranges: ${rangeSummary}.`,
    purpose:
      'Measures peak eddy speed v_pk, high-speed rollover exponent α, and 1D magnet engagement LUT A(x).',
    steps,
  };
}

function buildSprintsProtocol(): CalibrationProtocol {
  const steps: CalibrationStep[] = [];
  const servo = 1100;

  for (let i = 1; i <= 3; i++) {
    steps.push({
      id: `cycle_${i}_steady`,
      phase: 'hold',
      title: `Cycle ${i}/3 · Steady`,
      instruction: 'HOLD 15 MPH STEADY',
      targetServo: servo,
      targetSpeedMph: 15,
      speedToleranceMph: 1.5,
      durationSec: 15,
    });
    steps.push({
      id: `cycle_${i}_sprint`,
      phase: 'sprint',
      title: `Cycle ${i}/3 · Hard Sprint`,
      instruction: 'HARD SPRINT SURGE!',
      targetServo: servo,
      targetSpeedMph: 28,
      durationSec: 5,
    });
    steps.push({
      id: `cycle_${i}_stop`,
      phase: 'coastdown',
      title: `Cycle ${i}/3 · Abrupt Coast`,
      instruction: 'STOP PEDALING & COAST',
      targetServo: servo,
      durationSec: 10,
    });
  }

  return {
    id: 'sprints',
    name: 'Sprints & Stops (Inertia & Smoothing)',
    shortName: 'Sprints & Stops',
    estimatedMinutes: 2,
    description:
      'Servo locked at 1100. 3× cycles of 15 s steady (~15 mph) → 5 s hard sprint → 10 s abrupt coast.',
    purpose: 'Validates inertial power P_accel magnitude and tunes velocity smoothing window.',
    steps,
  };
}

function buildThermalSoakProtocol(config?: CalibrationProtocolConfig): CalibrationProtocol {
  const thermalServo = Math.round(
    clamp(config?.thermalServo ?? DEFAULT_THERMAL_SERVO, SERVO_LIMITS.MAX_RESISTANCE, SERVO_LIMITS.PARKED_OFF),
  );
  const thermalSpeedMph = Math.round(
    clamp(config?.thermalSpeedMph ?? DEFAULT_THERMAL_SPEED_MPH, 10, 28),
  );
  const thermalDurationMin = Math.round(
    clamp(config?.thermalDurationMin ?? DEFAULT_THERMAL_DURATION_MIN, 1, 60),
  );
  const cooldownSec = 180;

  const steps: CalibrationStep[] = [
    {
      id: `thermal_hold_${thermalServo}`,
      phase: 'hold',
      title: `Heat-Soak · Servo ${thermalServo} @ ${thermalSpeedMph} mph (${thermalDurationMin} min)`,
      instruction: `HOLD ${thermalSpeedMph} MPH STEADY`,
      targetServo: thermalServo,
      targetSpeedMph: thermalSpeedMph,
      speedToleranceMph: 1.5,
      durationSec: thermalDurationMin * 60,
    },
    {
      id: 'thermal_cooldown',
      phase: 'cooldown',
      title: 'Cool-Down · Magnet Parked (3 min)',
      instruction: 'EASY SPIN COOL-DOWN',
      targetServo: SERVO_LIMITS.PARKED_OFF,
      targetSpeedMph: 12,
      speedToleranceMph: 4,
      durationSec: cooldownSec,
    },
  ];

  return {
    id: 'thermal_soak',
    name: 'Thermal Heat-Soak (Drum Drift)',
    shortName: 'Thermal Soak',
    estimatedMinutes: thermalDurationMin + 3,
    description: `Cold-drum start at servo ${thermalServo}: ${thermalDurationMin} min steady hold at ~${thermalSpeedMph} mph (~230–250 W), then 3 min cool-down at 2000.`,
    purpose:
      'Quantifies drum thermal power drift %, PCB temperature sensor lag, and fits thermal ODE parameters.',
    steps,
  };
}

function buildFullSuiteProtocol(config?: CalibrationProtocolConfig): CalibrationProtocol {
  const coast = buildCoastdownProtocol();
  const sweep = buildSpeedSweepProtocol(config);
  const sprints = buildSprintsProtocol();
  const thermal = buildThermalSoakProtocol(config);

  const steps: CalibrationStep[] = [
    ...thermal.steps.map((s) => ({ ...s, id: `thermal_soak__${s.id}` })),
    {
      id: 'transition__to_coastdown',
      phase: 'rest',
      title: 'Transition · Easy Spin (15 s)',
      instruction: 'EASY SPIN — COASTDOWNS NEXT',
      targetServo: SERVO_LIMITS.PARKED_OFF,
      targetSpeedMph: 12,
      speedToleranceMph: 4,
      durationSec: 15,
    },
    ...coast.steps.map((s) => ({ ...s, id: `coastdown__${s.id}` })),
    {
      id: 'transition__to_speed_sweep',
      phase: 'rest',
      title: 'Transition · Easy Spin (15 s)',
      instruction: 'EASY SPIN — SPEED SWEEP NEXT',
      targetServo: SERVO_LIMITS.PARKED_OFF,
      targetSpeedMph: 12,
      speedToleranceMph: 4,
      durationSec: 15,
    },
    ...sweep.steps.map((s) => ({ ...s, id: `speed_sweep__${s.id}` })),
    {
      id: 'transition__to_sprints',
      phase: 'rest',
      title: 'Transition · Easy Spin (20 s)',
      instruction: 'EASY SPIN — SPRINTS NEXT',
      targetServo: SERVO_LIMITS.PARKED_OFF,
      targetSpeedMph: 12,
      speedToleranceMph: 4,
      durationSec: 20,
    },
    ...sprints.steps.map((s) => ({ ...s, id: `sprints__${s.id}` })),
  ];

  const estimatedMinutes =
    thermal.estimatedMinutes +
    coast.estimatedMinutes +
    sweep.estimatedMinutes +
    sprints.estimatedMinutes +
    1;

  return {
    id: 'full_suite',
    name: 'Full Calibration Suite (Hands-Free)',
    shortName: 'Full Suite',
    estimatedMinutes,
    description:
      'Runs Thermal Soak (cold drum) → Coastdowns → Speed Sweep → Sprints & Stops automatically in one continuous ride and exports a single labeled CSV.',
    purpose:
      'Collects all 4 calibration datasets hands-free with automatic servo control, transitions, and voice prompts.',
    steps,
  };
}

export function buildProtocol(
  id: CalibrationProtocolId,
  config?: CalibrationProtocolConfig,
): CalibrationProtocol {
  switch (id) {
    case 'full_suite':
      return buildFullSuiteProtocol(config);
    case 'coastdown':
      return buildCoastdownProtocol();
    case 'speed_sweep':
      return buildSpeedSweepProtocol(config);
    case 'sprints':
      return buildSprintsProtocol();
    case 'thermal_soak':
      return buildThermalSoakProtocol(config);
  }
}

export const CALIBRATION_PROTOCOL_IDS: CalibrationProtocolId[] = [
  'full_suite',
  'thermal_soak',
  'coastdown',
  'speed_sweep',
  'sprints',
];

export function buildAllProtocols(config?: CalibrationProtocolConfig): CalibrationProtocol[] {
  return CALIBRATION_PROTOCOL_IDS.map((id) => buildProtocol(id, config));
}

import { SERVO_LIMITS } from '../ant/irtProtocol';

export const MPS_TO_MPH = 2.23693629;
export const DEFAULT_THERMAL_SERVO = 1150;
export const DEFAULT_THERMAL_SPEED_MPH = 15;
export const DEFAULT_THERMAL_DURATION_MIN = 15;
export const DEFAULT_TIRE_WARMUP_MIN = 5;

export type CalibrationProtocolId =
  | 'full_suite'
  | 'verification_ride'
  | 'coastdown'
  | 'speed_sweep'
  | 'sprints'
  | 'thermal_soak';

export type CalibrationPhase =
  | 'spinup'
  | 'coastdown'
  | 'hold'
  | 'sprint'
  | 'erg'
  | 'rest'
  | 'cooldown';

export interface CalibrationStep {
  id: string;
  phase: CalibrationPhase;
  title: string;
  instruction: string;
  /** Target servo position for resistance/manual steps (omitted for ERG steps) */
  targetServo?: number;
  /** Target power in watts for ERG mode steps */
  targetPowerW?: number;
  /** Plus/minus tolerance band (W) around `targetPowerW` */
  powerToleranceW?: number;
  /** Auto-advance threshold for `spinup` steps (mph) */
  targetMinSpeedMph?: number;
  /** Auto-advance threshold for speed-triggered `coastdown` steps (mph) */
  targetMaxSpeedMph?: number;
  /** Target steady speed (mph) for `hold` / `cooldown` / `sprint` guidance */
  targetSpeedMph?: number;
  /** Plus/minus tolerance band (mph) around `targetSpeedMph` */
  speedToleranceMph?: number;
  /** Duration in seconds for timed steps (`hold`, `sprint`, `erg`, `rest`, `cooldown`, or timed `coastdown`) */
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
  /** Include Mag-OFF tire warm-up step at start of protocol (default true) */
  includeTireWarmup?: boolean;
  /** Tire warm-up duration in minutes at servo 2000 / 15 mph (default 5, clamped to 1..15) */
  tireWarmupMin?: number;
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

function resolveTireWarmupMin(config?: CalibrationProtocolConfig): number {
  if (config?.includeTireWarmup === false) return 0;
  return Math.round(clamp(config?.tireWarmupMin ?? DEFAULT_TIRE_WARMUP_MIN, 1, 15));
}

function buildTireWarmupStep(minutes: number, id = 'tire_warmup'): CalibrationStep {
  return {
    id,
    phase: 'hold',
    title: `Tire Warm-Up · Magnet Parked (${minutes} min)`,
    instruction: 'WARM UP TIRES · SPIN 15 MPH (MAG OFF)',
    targetServo: SERVO_LIMITS.PARKED_OFF,
    targetSpeedMph: 15,
    speedToleranceMph: 2,
    durationSec: minutes * 60,
  };
}

function buildCoastdownProtocol(config?: CalibrationProtocolConfig): CalibrationProtocol {
  const warmupMin = resolveTireWarmupMin(config);
  const steps: CalibrationStep[] = [];
  if (warmupMin > 0) {
    steps.push(buildTireWarmupStep(warmupMin));
  }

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

  const warmupDesc = warmupMin > 0 ? `${warmupMin} min Mag-OFF tire warm-up, then ` : '';
  return {
    id: 'coastdown',
    name: 'Coastdowns (Base Curve & Inertia)',
    shortName: 'Coastdowns',
    estimatedMinutes: 3 + warmupMin,
    description: `${warmupDesc}3× spin-up to ≥25 mph & coast to ≤8 mph with magnet parked (2000), then 2× with magnet at 1100.`,
    purpose: 'Measures base drag/rolling resistance P_base(v) and effective rotational mass M_eff.',
    steps,
  };
}

function buildSpeedSweepProtocol(config?: CalibrationProtocolConfig): CalibrationProtocol {
  const warmupMin = resolveTireWarmupMin(config);
  const includeLowResCheck = config?.includeLowResCheck ?? false;
  const sweepPlan: Array<{ servo: number; speedsMph: number[] }> = [
    ...(includeLowResCheck ? [{ servo: 1450, speedsMph: [10, 15, 20, 25, 30] }] : []),
    { servo: 1300, speedsMph: [10, 15, 20, 25, 30] },
    { servo: 1100, speedsMph: [10, 15, 20, 25] },
    { servo: 900, speedsMph: [10, 15] },
  ];
  const steps: CalibrationStep[] = [];
  if (warmupMin > 0) {
    steps.push(buildTireWarmupStep(warmupMin));
  }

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
  const warmupDesc = warmupMin > 0 ? `${warmupMin} min Mag-OFF tire warm-up, then ` : '';

  return {
    id: 'speed_sweep',
    name: 'Speed Sweep (Eddy Curve & LUT)',
    shortName: 'Speed Sweep',
    estimatedMinutes: (includeLowResCheck ? 5 : 4) + warmupMin,
    description: `${warmupDesc}15 s steady holds across realistic speed ranges: ${rangeSummary}.`,
    purpose:
      'Measures peak eddy speed v_pk, high-speed rollover exponent α, and 1D magnet engagement LUT A(x).',
    steps,
  };
}

function buildSprintsProtocol(config?: CalibrationProtocolConfig): CalibrationProtocol {
  const warmupMin = resolveTireWarmupMin(config);
  const steps: CalibrationStep[] = [];
  if (warmupMin > 0) {
    steps.push(buildTireWarmupStep(warmupMin));
  }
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

  const warmupDesc = warmupMin > 0 ? `${warmupMin} min Mag-OFF tire warm-up, then ` : '';
  return {
    id: 'sprints',
    name: 'Sprints & Stops (Inertia & Smoothing)',
    shortName: 'Sprints & Stops',
    estimatedMinutes: 2 + warmupMin,
    description: `${warmupDesc}servo locked at 1100: 3× cycles of 15 s steady (~15 mph) → 5 s hard sprint → 10 s abrupt coast.`,
    purpose: 'Validates inertial power P_accel magnitude and tunes velocity smoothing window.',
    steps,
  };
}

function buildThermalSoakProtocol(config?: CalibrationProtocolConfig): CalibrationProtocol {
  const warmupMin = resolveTireWarmupMin(config);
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
    ...(warmupMin > 0 ? [buildTireWarmupStep(warmupMin)] : []),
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

  const warmupDesc =
    warmupMin > 0
      ? `${warmupMin} min Mag-OFF tire warm-up (keeps drum cold), then `
      : 'Cold-drum start: ';
  return {
    id: 'thermal_soak',
    name: 'Thermal Heat-Soak (Drum Drift)',
    shortName: 'Thermal Soak',
    estimatedMinutes: warmupMin + thermalDurationMin + 3,
    description: `${warmupDesc}servo ${thermalServo} ${thermalDurationMin} min steady hold at ~${thermalSpeedMph} mph (~230–250 W), then 3 min cool-down at 2000.`,
    purpose:
      'Quantifies drum thermal power drift %, PCB temperature sensor lag, and fits thermal ODE parameters.',
    steps,
  };
}

function buildFullSuiteProtocol(config?: CalibrationProtocolConfig): CalibrationProtocol {
  const noExtraWarmup: CalibrationProtocolConfig = { ...config, includeTireWarmup: false };
  const thermal = buildThermalSoakProtocol(config);
  const coast = buildCoastdownProtocol(noExtraWarmup);
  const sweep = buildSpeedSweepProtocol(noExtraWarmup);
  const sprints = buildSprintsProtocol(noExtraWarmup);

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

function buildVerificationRideProtocol(config?: CalibrationProtocolConfig): CalibrationProtocol {
  const warmupMin = resolveTireWarmupMin(config);
  const steps: CalibrationStep[] = [
    ...(warmupMin > 0 ? [buildTireWarmupStep(warmupMin, 'verify_warmup_easy')] : []),
    {
      id: 'verify_warmup_build',
      phase: 'hold',
      title: 'Warm-Up · Build (2 min)',
      instruction: 'WARM UP · BUILD TO 16 MPH',
      targetServo: 1350,
      targetSpeedMph: 16,
      speedToleranceMph: 2,
      durationSec: 120,
    },
    {
      id: 'verify_low_speed_check',
      phase: 'hold',
      title: 'Low-Speed Steady Check (1 min)',
      instruction: 'HOLD 8 MPH STEADY',
      targetServo: 1250,
      targetSpeedMph: 8,
      speedToleranceMph: 1.5,
      durationSec: 60,
    },
    {
      id: 'verify_sweetspot_1',
      phase: 'hold',
      title: 'Sweet-Spot 1/2 (4 min)',
      instruction: 'SWEET SPOT · HOLD 18 MPH',
      targetServo: 1150,
      targetSpeedMph: 18,
      speedToleranceMph: 1.5,
      durationSec: 240,
    },
    {
      id: 'verify_sweetspot_rec_1',
      phase: 'rest',
      title: 'Recovery Spin (2 min)',
      instruction: 'EASY SPIN 14 MPH',
      targetServo: 1500,
      targetSpeedMph: 14,
      speedToleranceMph: 2.5,
      durationSec: 120,
    },
    {
      id: 'verify_sweetspot_2',
      phase: 'hold',
      title: 'Sweet-Spot 2/2 (4 min)',
      instruction: 'SWEET SPOT · HOLD 18 MPH',
      targetServo: 1150,
      targetSpeedMph: 18,
      speedToleranceMph: 1.5,
      durationSec: 240,
    },
    {
      id: 'verify_pre_erg_rest',
      phase: 'rest',
      title: 'Transition · Easy Spin Before ERG (2 min)',
      instruction: 'EASY SPIN — ERG MODE NEXT',
      targetServo: 1600,
      targetSpeedMph: 14,
      speedToleranceMph: 2.5,
      durationSec: 120,
    },
    {
      id: 'verify_erg_150w',
      phase: 'erg',
      title: 'ERG Step 1/4 · 150 W (3 min)',
      instruction: 'ERG 150 W · STEADY CADENCE',
      targetPowerW: 150,
      powerToleranceW: 15,
      durationSec: 180,
    },
    {
      id: 'verify_erg_220w',
      phase: 'erg',
      title: 'ERG Step 2/4 · 220 W (3 min)',
      instruction: 'ERG 220 W · STEADY CADENCE',
      targetPowerW: 220,
      powerToleranceW: 15,
      durationSec: 180,
    },
    {
      id: 'verify_erg_275w',
      phase: 'erg',
      title: 'ERG Step 3/4 · 275 W (2 min)',
      instruction: 'ERG 275 W · HOLD CADENCE',
      targetPowerW: 275,
      powerToleranceW: 15,
      durationSec: 120,
    },
    {
      id: 'verify_erg_140w',
      phase: 'erg',
      title: 'ERG Step 4/4 · 140 W Recovery (2 min)',
      instruction: 'ERG 140 W · EASY CADENCE',
      targetPowerW: 140,
      powerToleranceW: 15,
      durationSec: 120,
    },
    {
      id: 'verify_pre_sprint_rest',
      phase: 'rest',
      title: 'Transition · Easy Spin Before Sprints (1 min)',
      instruction: 'EASY SPIN — SPRINTS NEXT',
      targetServo: 1400,
      targetSpeedMph: 15,
      speedToleranceMph: 2.5,
      durationSec: 60,
    },
  ];

  for (let i = 1; i <= 3; i++) {
    steps.push({
      id: `verify_sprint_${i}_leadin`,
      phase: 'hold',
      title: `Sprint ${i}/3 · Lead-In (30 s)`,
      instruction: 'HOLD 18 MPH · SPRINT NEXT',
      targetServo: 1250,
      targetSpeedMph: 18,
      speedToleranceMph: 1.5,
      durationSec: 30,
    });
    steps.push({
      id: `verify_sprint_${i}_surge`,
      phase: 'sprint',
      title: `Sprint ${i}/3 · 30+ mph Surge (10 s)`,
      instruction: 'HARD SPRINT! HIT 30–35 MPH',
      targetServo: 1250,
      targetSpeedMph: 32,
      durationSec: 10,
    });
    steps.push({
      id: `verify_sprint_${i}_coast`,
      phase: 'coastdown',
      title: `Sprint ${i}/3 · Abrupt Coastdown (20 s)`,
      instruction: 'STOP PEDALING & COAST',
      targetServo: 1250,
      durationSec: 20,
    });
    steps.push({
      id: `verify_sprint_${i}_recovery`,
      phase: 'rest',
      title: `Sprint ${i}/3 · Easy Recovery (60 s)`,
      instruction: 'EASY RECOVERY SPIN',
      targetServo: SERVO_LIMITS.PARKED_OFF,
      targetSpeedMph: 13,
      speedToleranceMph: 3,
      durationSec: 60,
    });
  }

  steps.push(
    {
      id: 'verify_thermal_check',
      phase: 'hold',
      title: 'Late-Ride Thermal Check (2 min)',
      instruction: 'THERMAL CHECK · HOLD 16 MPH',
      targetServo: 1150,
      targetSpeedMph: 16,
      speedToleranceMph: 1.5,
      durationSec: 120,
    },
    {
      id: 'verify_cooldown',
      phase: 'cooldown',
      title: 'Cool-Down · Magnet Parked (3 min)',
      instruction: 'EASY COOL-DOWN SPIN',
      targetServo: SERVO_LIMITS.PARKED_OFF,
      targetSpeedMph: 12,
      speedToleranceMph: 3,
      durationSec: 180,
    },
  );

  const estimatedMinutes = 37 + warmupMin;
  return {
    id: 'verification_ride',
    name: 'Phase 5.2 Mixed Verification Ride',
    shortName: 'Verification Ride',
    estimatedMinutes,
    description: `${estimatedMinutes} min mixed ride: ${warmupMin > 0 ? `${warmupMin} min Mag-OFF tire warm-up, ` : ''}build & 8 mph check, sweet-spot intervals, ERG steps (150→220→275→140 W), 3× 30+ mph sprints with abrupt coastdowns, and thermal check.`,
    purpose:
      'Verifies 6–35 mph power accuracy, sprint surge & 0 W coastdown drop, smooth ERG hold, thermal drift, and zero mid-ride faults.',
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
    case 'verification_ride':
      return buildVerificationRideProtocol(config);
    case 'coastdown':
      return buildCoastdownProtocol(config);
    case 'speed_sweep':
      return buildSpeedSweepProtocol(config);
    case 'sprints':
      return buildSprintsProtocol(config);
    case 'thermal_soak':
      return buildThermalSoakProtocol(config);
  }
}

export const CALIBRATION_PROTOCOL_IDS: CalibrationProtocolId[] = [
  'full_suite',
  'verification_ride',
  'thermal_soak',
  'coastdown',
  'speed_sweep',
  'sprints',
];

export function buildAllProtocols(config?: CalibrationProtocolConfig): CalibrationProtocol[] {
  return CALIBRATION_PROTOCOL_IDS.map((id) => buildProtocol(id, config));
}

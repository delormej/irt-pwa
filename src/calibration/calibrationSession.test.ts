import { afterEach, describe, expect, it, vi } from 'vitest';
import { SERVO_LIMITS } from '../ant/irtProtocol';
import {
  DEFAULT_THERMAL_DURATION_MIN,
  DEFAULT_THERMAL_SERVO,
  DEFAULT_TIRE_WARMUP_MIN,
  MPS_TO_MPH,
  buildAllProtocols,
  buildProtocol,
} from './protocols';
import {
  CALIBRATION_CSV_HEADER,
  CalibrationSampleRow,
  ROLLER_PM_DISABLED_ID,
  TelemetrySnapshot,
  abortSession,
  buildCalibrationCsv,
  buildRollerPmOverride,
  canShareCsvFiles,
  createIdleSession,
  escapeCsvField,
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
} from './calibrationSession';

function makeTelemetry(overrides: Partial<TelemetrySnapshot> = {}): TelemetrySnapshot {
  return {
    actualServo: 1100,
    flywheelTicks: 1234,
    rollerSpeedMps: 15 / MPS_TO_MPH,
    rollerWatts: 210,
    pmWatts: 215,
    pmCadence: 90,
    pcbTempC: 31,
    ...overrides,
  };
}

describe('Calibration protocols', () => {
  it('builds all 5 protocols (including full_suite) with non-empty steps', () => {
    const all = buildAllProtocols();
    expect(all.map((p) => p.id)).toEqual([
      'full_suite',
      'verification_ride',
      'thermal_soak',
      'coastdown',
      'speed_sweep',
      'sprints',
    ]);
    for (const proto of all) {
      expect(proto.steps.length).toBeGreaterThan(0);
      expect(proto.estimatedMinutes).toBeGreaterThan(0);
    }
  });

  it('prepends a 5-min Mag-OFF tire warm-up to every protocol by default (and allows disabling or customizing)', () => {
    for (const proto of buildAllProtocols()) {
      expect(proto.steps[0].targetServo).toBe(SERVO_LIMITS.PARKED_OFF);
      expect(proto.steps[0].targetSpeedMph).toBe(15);
      expect(proto.steps[0].durationSec).toBe(DEFAULT_TIRE_WARMUP_MIN * 60);
    }

    const custom = buildProtocol('coastdown', { tireWarmupMin: 7 });
    expect(custom.steps[0].durationSec).toBe(7 * 60);
    expect(custom.estimatedMinutes).toBe(10);

    const skipped = buildProtocol('coastdown', { includeTireWarmup: false });
    expect(skipped.steps[0].phase).toBe('spinup');
    expect(skipped.estimatedMinutes).toBe(3);
  });

  it('chains all 4 protocols in cold-drum order inside full_suite with a single Mag-OFF tire warm-up', () => {
    const suite = buildProtocol('full_suite');
    // 1 tire_warmup + 2 thermal + 10 coastdown + 11 speed_sweep + 9 sprints + 3 transitions = 36 steps
    expect(suite.steps).toHaveLength(36);
    expect(suite.steps.filter((s) => s.id.includes('tire_warmup'))).toHaveLength(1);
    const thermalIdx = suite.steps.findIndex((s) => s.id.startsWith('thermal_soak__'));
    const coastIdx = suite.steps.findIndex((s) => s.id.startsWith('coastdown__'));
    const sweepIdx = suite.steps.findIndex((s) => s.id.startsWith('speed_sweep__'));
    const sprintsIdx = suite.steps.findIndex((s) => s.id.startsWith('sprints__'));
    expect(thermalIdx).toBe(0);
    expect(thermalIdx).toBeLessThan(coastIdx);
    expect(coastIdx).toBeLessThan(sweepIdx);
    expect(sweepIdx).toBeLessThan(sprintsIdx);
    expect(suite.steps.some((s) => s.id.includes('servo_900_mph_30'))).toBe(false);
  });

  it('defines coastdown with tire warm-up plus 3x mag-off (2000) and 2x mag-1100 spinup+coastdown pairs', () => {
    const proto = buildProtocol('coastdown', { includeTireWarmup: false });
    expect(proto.steps).toHaveLength(10);

    // First 6 steps (3 pairs): servo 2000
    for (let i = 0; i < 6; i += 2) {
      expect(proto.steps[i].phase).toBe('spinup');
      expect(proto.steps[i].targetServo).toBe(SERVO_LIMITS.PARKED_OFF);
      expect(proto.steps[i].targetMinSpeedMph).toBe(25);
      expect(proto.steps[i + 1].phase).toBe('coastdown');
      expect(proto.steps[i + 1].targetServo).toBe(SERVO_LIMITS.PARKED_OFF);
      expect(proto.steps[i + 1].targetMaxSpeedMph).toBe(8);
    }

    // Last 4 steps (2 pairs): servo 1100
    for (let i = 6; i < 10; i += 2) {
      expect(proto.steps[i].phase).toBe('spinup');
      expect(proto.steps[i].targetServo).toBe(1100);
      expect(proto.steps[i + 1].phase).toBe('coastdown');
      expect(proto.steps[i + 1].targetServo).toBe(1100);
    }
  });

  it('defines speed_sweep across realistic 1300/1100/900 ranges and optional 1450', () => {
    const defaultSweep = buildProtocol('speed_sweep', { includeTireWarmup: false });
    expect(defaultSweep.steps).toHaveLength(11); // 5 (1300) + 4 (1100) + 2 (900)
    expect(defaultSweep.steps[0].targetServo).toBe(1300);
    expect(defaultSweep.steps[0].targetSpeedMph).toBe(10);
    expect(defaultSweep.steps[0].durationSec).toBe(15);
    expect(defaultSweep.steps[10].targetServo).toBe(900);
    expect(defaultSweep.steps[10].targetSpeedMph).toBe(15);
    // Unrealistic high-power combos are omitted
    expect(defaultSweep.steps.some((s) => s.id === 'servo_1100_mph_30')).toBe(false);
    expect(defaultSweep.steps.some((s) => s.id === 'servo_900_mph_20')).toBe(false);
    expect(defaultSweep.steps.some((s) => s.id === 'servo_900_mph_25')).toBe(false);
    expect(defaultSweep.steps.some((s) => s.id === 'servo_900_mph_30')).toBe(false);

    const withLowRes = buildProtocol('speed_sweep', {
      includeLowResCheck: true,
      includeTireWarmup: false,
    });
    expect(withLowRes.steps).toHaveLength(16); // +5 (1450: 10..30 mph)
    expect(withLowRes.steps[0].targetServo).toBe(1450);
  });

  it('defines sprints protocol with 3x (15s steady -> 5s sprint -> 10s coast) at servo 1100', () => {
    const proto = buildProtocol('sprints', { includeTireWarmup: false });
    expect(proto.steps).toHaveLength(9);
    for (let c = 0; c < 3; c++) {
      const base = c * 3;
      expect(proto.steps[base].phase).toBe('hold');
      expect(proto.steps[base].durationSec).toBe(15);
      expect(proto.steps[base].targetServo).toBe(1100);

      expect(proto.steps[base + 1].phase).toBe('sprint');
      expect(proto.steps[base + 1].durationSec).toBe(5);
      expect(proto.steps[base + 1].targetServo).toBe(1100);

      expect(proto.steps[base + 2].phase).toBe('coastdown');
      expect(proto.steps[base + 2].durationSec).toBe(10);
      expect(proto.steps[base + 2].targetServo).toBe(1100);
    }
  });

  it('defines thermal_soak with configurable servo & duration and clamps out-of-range values', () => {
    const def = buildProtocol('thermal_soak');
    expect(def.steps).toHaveLength(3);
    expect(def.steps[0].id).toBe('tire_warmup');
    expect(def.steps[0].targetServo).toBe(SERVO_LIMITS.PARKED_OFF);
    expect(def.steps[0].durationSec).toBe(DEFAULT_TIRE_WARMUP_MIN * 60);
    expect(def.steps[1].targetServo).toBe(DEFAULT_THERMAL_SERVO);
    expect(def.steps[1].durationSec).toBe(DEFAULT_THERMAL_DURATION_MIN * 60);
    expect(def.steps[2].phase).toBe('cooldown');
    expect(def.steps[2].targetServo).toBe(SERVO_LIMITS.PARKED_OFF);
    expect(def.steps[2].durationSec).toBe(180);

    const custom = buildProtocol('thermal_soak', {
      thermalServo: 950,
      thermalDurationMin: 20,
      includeTireWarmup: false,
    });
    expect(custom.steps).toHaveLength(2);
    expect(custom.steps[0].targetServo).toBe(950);
    expect(custom.steps[0].durationSec).toBe(1200);
    expect(custom.estimatedMinutes).toBe(23);

    const clamped = buildProtocol('thermal_soak', {
      thermalServo: 100,
      thermalDurationMin: 999,
      includeTireWarmup: false,
    });
    expect(clamped.steps[0].targetServo).toBe(SERVO_LIMITS.MAX_RESISTANCE);
    expect(clamped.steps[0].durationSec).toBe(60 * 60);
  });
});

describe('Calibration session state machine', () => {
  it('starts idle, dispatches initial servo on start, and auto-advances spinup & coastdown', () => {
    const proto = buildProtocol('coastdown', { includeTireWarmup: false });
    const idle = createIdleSession(proto);
    expect(idle.status).toBe('idle');
    expect(idle.samples).toHaveLength(0);

    const started = startSession(proto, 10_000);
    expect(started.state.status).toBe('running');
    expect(started.servoCommand).toBe(SERVO_LIMITS.PARKED_OFF);
    expect(started.marker?.label).toBe('calibration_start');

    // Speed below 25 mph -> stays on step 0 (spinup)
    const t1 = tickSession(started.state, 10_500, makeTelemetry({ rollerSpeedMps: 20 / MPS_TO_MPH }));
    expect(t1.state.stepIndex).toBe(0);
    expect(t1.servoCommand).toBeNull();
    expect(t1.state.samples).toHaveLength(1);
    expect(t1.state.samples[0].phase).toBe('spinup');

    // Speed reaches >= 25 mph -> auto-advances to step 1 (coastdown), same servo (2000) so no redundant command
    const t2 = tickSession(t1.state, 11_000, makeTelemetry({ rollerSpeedMps: 25.2 / MPS_TO_MPH }));
    expect(t2.state.stepIndex).toBe(1);
    expect(getCurrentStep(t2.state)?.phase).toBe('coastdown');
    expect(t2.servoCommand).toBeNull();
    expect(t2.marker?.label).toBe('calibration_step');

    // Coasting at 12 mph -> stays on step 1
    const t3 = tickSession(t2.state, 15_000, makeTelemetry({ rollerSpeedMps: 12 / MPS_TO_MPH }));
    expect(t3.state.stepIndex).toBe(1);

    // Coasting drops <= 8 mph -> advances to step 2 (spinup #2)
    const t4 = tickSession(t3.state, 20_000, makeTelemetry({ rollerSpeedMps: 7.8 / MPS_TO_MPH }));
    expect(t4.state.stepIndex).toBe(2);
    expect(t4.state.completedSteps).toBe(2);

    // Fast-forward through steps 2..5 to reach step 6 (servo 1100) and verify servoCommand dispatches
    let s = t4.state;
    let lastServoCmd: number | null = null;
    for (let k = 0; k < 4; k++) {
      const res = nextStep(s, 21_000 + k * 1000, false);
      s = res.state;
      lastServoCmd = res.servoCommand;
    }
    expect(s.stepIndex).toBe(6);
    expect(lastServoCmd).toBe(1100);
  });

  it('completes timed hold steps and parks servo at 2000 on final step completion', () => {
    const proto = buildProtocol('thermal_soak', {
      thermalServo: 1050,
      thermalDurationMin: 1,
      includeTireWarmup: false,
    });
    let res = startSession(proto, 1_000);
    expect(res.servoCommand).toBe(1050);

    // 30s into 60s hold
    res = tickSession(res.state, 31_000, makeTelemetry());
    expect(res.state.stepIndex).toBe(0);
    expect(getStepRemainingSec(res.state)).toBeCloseTo(30, 3);

    // 60s -> transitions to cooldown (servo 2000)
    res = tickSession(res.state, 61_000, makeTelemetry());
    expect(res.state.stepIndex).toBe(1);
    expect(getCurrentStep(res.state)?.phase).toBe('cooldown');
    expect(res.servoCommand).toBe(SERVO_LIMITS.PARKED_OFF);

    // 180s cooldown completes session and parks magnet
    res = tickSession(res.state, 241_000, makeTelemetry());
    expect(res.state.status).toBe('completed');
    expect(res.servoCommand).toBe(SERVO_LIMITS.PARKED_OFF);
    expect(res.marker?.label).toBe('calibration_complete');
    expect(res.state.completedSteps).toBe(2);
  });

  it('freezes elapsed time and skips sampling while paused, then resumes cleanly', () => {
    const proto = buildProtocol('sprints');
    let res = startSession(proto, 0);
    res = tickSession(res.state, 5_000, makeTelemetry());
    expect(res.state.elapsedSec).toBeCloseTo(5, 3);
    expect(res.state.samples).toHaveLength(1);

    // Pause at t=6s
    res = pauseSession(res.state, 6_000);
    expect(res.state.status).toBe('paused');
    expect(res.state.elapsedSec).toBeCloseTo(6, 3);

    // Tick while paused -> no-op
    const pausedTick = tickSession(res.state, 16_000, makeTelemetry());
    expect(pausedTick.state.elapsedSec).toBeCloseTo(6, 3);
    expect(pausedTick.state.samples).toHaveLength(1);

    // Resume at t=20s -> paused 14s should NOT count toward elapsedSec or stepElapsedSec
    res = resumeSession(res.state, 20_000);
    expect(res.state.status).toBe('running');
    res = tickSession(res.state, 22_000, makeTelemetry());
    expect(res.state.elapsedSec).toBeCloseTo(8, 3);
    expect(res.state.stepElapsedSec).toBeCloseTo(8, 3);
    expect(res.state.samples).toHaveLength(2);
  });

  it('supports skip, repeat, and abort while preserving collected samples', () => {
    const proto = buildProtocol('sprints', { includeTireWarmup: false });
    let res = startSession(proto, 0);
    res = tickSession(res.state, 4_000, makeTelemetry());
    expect(res.state.samples).toHaveLength(1);

    // Repeat step 0: resets stepElapsedSec and re-emits servoCommand
    res = repeatStep(res.state, 5_000);
    expect(res.state.stepIndex).toBe(0);
    expect(res.state.stepElapsedSec).toBe(0);
    expect(res.servoCommand).toBe(1100);
    expect(res.marker?.label).toBe('calibration_step_repeat');

    // Skip step 0
    res = nextStep(res.state, 6_000, true);
    expect(res.state.stepIndex).toBe(1);
    expect(res.state.skippedSteps).toBe(1);
    expect(res.marker?.label).toBe('calibration_step_skipped');

    // Abort preserves samples and parks magnet at 2000
    res = abortSession(res.state, 7_000);
    expect(res.state.status).toBe('aborted');
    expect(res.servoCommand).toBe(SERVO_LIMITS.PARKED_OFF);
    expect(res.state.samples).toHaveLength(1);
    expect(res.marker?.label).toBe('calibration_abort');
  });
});

describe('Calibration CSV export', () => {
  it('outputs the exact 15-column header and formats rows accurately', () => {
    expect(CALIBRATION_CSV_HEADER).toBe(
      'timestamp_ms,elapsed_s,protocol_id,step_index,step_id,phase,target_servo,actual_servo,flywheel_ticks,roller_speed_mps,roller_speed_mph,roller_watts,pm_watts,pm_cadence,pcb_temp_c',
    );

    const row: CalibrationSampleRow = {
      timestampMs: 1700000000250,
      elapsedSec: 12.5,
      protocolId: 'speed_sweep',
      stepIndex: 2,
      stepId: 'servo_1300_mph_15',
      phase: 'hold',
      targetServo: 1300,
      actualServo: 1298,
      flywheelTicks: 4567,
      rollerSpeedMps: 6.7056,
      rollerSpeedMph: 15.0,
      rollerWatts: 185,
      pmWatts: 192,
      pmCadence: 88,
      pcbTempC: 34,
    };

    const csv = buildCalibrationCsv([row]);
    const lines = csv.trimEnd().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe(CALIBRATION_CSV_HEADER);
    expect(lines[1]).toBe(
      '1700000000250,12.500,speed_sweep,2,servo_1300_mph_15,hold,1300,1298,4567,6.7056,15.000,185,192,88,34',
    );
  });

  it('renders null/missing telemetry fields as empty CSV cells', () => {
    const row: CalibrationSampleRow = {
      timestampMs: 1000,
      elapsedSec: 0.25,
      protocolId: 'coastdown',
      stepIndex: 0,
      stepId: 'mag_off_spinup_1',
      phase: 'spinup',
      targetServo: 2000,
      actualServo: null,
      flywheelTicks: null,
      rollerSpeedMps: null,
      rollerSpeedMph: null,
      rollerWatts: null,
      pmWatts: null,
      pmCadence: null,
      pcbTempC: null,
    };

    const csv = buildCalibrationCsv([row]);
    const dataLine = csv.trimEnd().split('\n')[1];
    expect(dataLine).toBe('1000,0.250,coastdown,0,mag_off_spinup_1,spinup,2000,,,,,,,,');
    expect(dataLine.split(',')).toHaveLength(15);
  });

  it('escapes commas, quotes, and newlines per RFC 4180', () => {
    expect(escapeCsvField('plain')).toBe('plain');
    expect(escapeCsvField('a,b')).toBe('"a,b"');
    expect(escapeCsvField('say "hi"')).toBe('"say ""hi"""');
    expect(escapeCsvField('line1\nline2')).toBe('"line1\nline2"');
    expect(escapeCsvField(null)).toBe('');
    expect(escapeCsvField(undefined)).toBe('');
  });

  it('formats CSV download filename with protocol id and timestamp', () => {
    const date = new Date(2026, 4, 9, 8, 5, 3); // 2026-05-09 08:05:03 local
    expect(formatCalibrationCsvFilename('thermal_soak', date)).toBe(
      'irt-cal-thermal_soak-2026-05-09_08-05-03.csv',
    );
  });
});

describe('Calibration CSV Web Share API', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reports unsupported when navigator.share is unavailable', async () => {
    vi.stubGlobal('navigator', {});
    expect(canShareCsvFiles()).toBe(false);
    await expect(shareCsvFile('test.csv', 'a,b\n1,2\n')).resolves.toBe('unsupported');
  });

  it('shares a CSV File via navigator.share when supported', async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    const canShare = vi.fn().mockReturnValue(true);
    vi.stubGlobal('navigator', { share, canShare });

    expect(canShareCsvFiles()).toBe(true);
    const result = await shareCsvFile('irt-cal-full_suite.csv', 'a,b\n1,2\n', 'IRT Full Suite');
    expect(result).toBe('shared');
    expect(share).toHaveBeenCalledTimes(1);
    const arg = share.mock.calls[0][0];
    expect(arg.title).toBe('IRT Full Suite');
    expect(arg.files).toHaveLength(1);
    expect(arg.files[0].name).toBe('irt-cal-full_suite.csv');
  });

  it('returns cancelled without throwing when user dismisses share sheet (AbortError)', async () => {
    const abortErr = new Error('User cancelled');
    abortErr.name = 'AbortError';
    const share = vi.fn().mockRejectedValue(abortErr);
    const canShare = vi.fn().mockReturnValue(true);
    vi.stubGlobal('navigator', { share, canShare });

    await expect(shareCsvFile('irt-cal-full_suite.csv', 'a,b\n')).resolves.toBe('cancelled');
  });
});

describe('Phase 5.2 Verification Ride & ERG step transitions', () => {
  it('builds verification_ride with 42 min curriculum (5 min Mag-OFF tire warm-up + sweet-spot, ERG, sprints, coastdowns, thermal check)', () => {
    const proto = buildProtocol('verification_ride');
    expect(proto.id).toBe('verification_ride');
    expect(proto.estimatedMinutes).toBe(42);
    const totalSec = proto.steps.reduce((sum, s) => sum + (s.durationSec ?? 0), 0);
    expect(totalSec).toBe(42 * 60);
    expect(proto.steps[0].id).toBe('verify_warmup_easy');
    expect(proto.steps[0].durationSec).toBe(DEFAULT_TIRE_WARMUP_MIN * 60);
    expect(proto.steps[0].targetServo).toBe(SERVO_LIMITS.PARKED_OFF);

    expect(proto.steps.some((s) => s.id.includes('warmup'))).toBe(true);
    expect(proto.steps.some((s) => s.id.includes('sweetspot'))).toBe(true);
    const ergSteps = proto.steps.filter((s) => s.phase === 'erg');
    expect(ergSteps.map((s) => s.targetPowerW)).toEqual([150, 220, 275, 140]);
    expect(proto.steps.filter((s) => s.phase === 'sprint')).toHaveLength(3);
    expect(proto.steps.filter((s) => s.phase === 'coastdown')).toHaveLength(3);
    expect(proto.steps.some((s) => s.id === 'verify_thermal_check')).toBe(true);
  });

  it('emits ergCommand on ERG steps, clears target_servo in CSV, and re-emits servoCommand when returning to servo steps', () => {
    const proto = buildProtocol('verification_ride');
    let res = startSession(proto, 1000);
    expect(res.servoCommand).toBe(SERVO_LIMITS.PARKED_OFF);
    expect(res.ergCommand).toBeNull();

    // Advance to first ERG step (verify_erg_150w at index 7)
    const ergIndex = proto.steps.findIndex((s) => s.id === 'verify_erg_150w');
    expect(ergIndex).toBeGreaterThan(0);
    for (let i = 0; i < ergIndex - 1; i++) {
      res = nextStep(res.state, 2000 + i * 1000, false);
    }
    res = nextStep(res.state, 10000, false);
    expect(getCurrentStep(res.state)?.id).toBe('verify_erg_150w');
    expect(res.ergCommand).toBe(150);
    expect(res.servoCommand).toBeNull();

    // Record a sample during ERG step -> target_servo is blank in CSV
    res = tickSession(res.state, 10250, makeTelemetry(), { recordSample: true });
    expect(res.state.samples).toHaveLength(1);
    expect(res.state.samples[0].targetServo).toBeNull();
    const csv = buildCalibrationCsv(res.state.samples);
    const dataRow = csv.trim().split('\n')[1].split(',');
    expect(dataRow[6]).toBe(''); // target_servo column

    // Advance through remaining ERG steps and back to pre-sprint servo step
    res = nextStep(res.state, 20000, false); // 220 W
    expect(res.ergCommand).toBe(220);
    res = nextStep(res.state, 30000, false); // 275 W
    expect(res.ergCommand).toBe(275);
    res = nextStep(res.state, 40000, false); // 140 W
    expect(res.ergCommand).toBe(140);
    res = nextStep(res.state, 50000, false); // verify_pre_sprint_rest (servo 1400)
    expect(res.ergCommand).toBeNull();
    expect(res.servoCommand).toBe(1400);
  });

  it('builds RAM-only Page 0xF3 override to disable and restore roller PM pass-through', () => {
    const existing = {
      powerMeterId: 40894,
      adjustSeconds: 5,
      averageSeconds: 3,
      servoSmoothingSteps: 4,
      minAdjustSpeedMps: 40,
    };
    const disabled = buildRollerPmOverride(existing, ROLLER_PM_DISABLED_ID);
    expect(disabled).toEqual({
      powerMeterId: 0xffff,
      adjustSeconds: 5,
      averageSeconds: 3,
      servoSmoothingSteps: 4,
      minAdjustSpeedMps: 40,
      persist: false,
    });

    const restored = buildRollerPmOverride(existing, 40894);
    expect(restored.powerMeterId).toBe(40894);
    expect(restored.persist).toBe(false);

    const fallback = buildRollerPmOverride(null, ROLLER_PM_DISABLED_ID);
    expect(fallback).toEqual({
      powerMeterId: 0xffff,
      adjustSeconds: 3,
      averageSeconds: 3,
      servoSmoothingSteps: 4,
      minAdjustSpeedMps: 40,
      persist: false,
    });
  });
});

import { FecPowerAdjustSettings, SERVO_LIMITS } from '../ant/irtProtocol';
import {
  CalibrationPhase,
  CalibrationProtocol,
  CalibrationProtocolId,
  CalibrationStep,
  MPS_TO_MPH,
} from './protocols';

/** ANT+ Page 0xF3 sentinel that disables the roller's internal Bike Power RX channel. */
export const ROLLER_PM_DISABLED_ID = 0xffff;

export interface PowerAdjustWriteParams extends FecPowerAdjustSettings {
  persist: boolean;
}

/**
 * Builds a RAM-only (`persist: false`) Page 0xF3 payload to temporarily disable
 * (or restore) the roller's internal ANT+ power-meter pass-through while
 * preserving the roller's other ERG/power-adjust parameters.
 */
export function buildRollerPmOverride(
  current: FecPowerAdjustSettings | null,
  powerMeterId: number,
): PowerAdjustWriteParams {
  return {
    powerMeterId: powerMeterId & 0xffff,
    adjustSeconds: current?.adjustSeconds ?? 3,
    averageSeconds: current?.averageSeconds ?? 3,
    servoSmoothingSteps: current?.servoSmoothingSteps ?? 4,
    minAdjustSpeedMps: current?.minAdjustSpeedMps ?? 40,
    persist: false,
  };
}

export type SessionStatus = 'idle' | 'running' | 'paused' | 'completed' | 'aborted';

export interface TelemetrySnapshot {
  actualServo: number | null;
  flywheelTicks: number | null;
  rollerSpeedMps: number | null;
  rollerWatts: number | null;
  pmWatts: number | null;
  pmCadence: number | null;
  pcbTempC: number | null;
}

export interface CalibrationSampleRow {
  timestampMs: number;
  elapsedSec: number;
  protocolId: CalibrationProtocolId;
  stepIndex: number;
  stepId: string;
  phase: CalibrationPhase;
  targetServo: number | null;
  actualServo: number | null;
  flywheelTicks: number | null;
  rollerSpeedMps: number | null;
  rollerSpeedMph: number | null;
  rollerWatts: number | null;
  pmWatts: number | null;
  pmCadence: number | null;
  pcbTempC: number | null;
}

export interface CalibrationSessionState {
  status: SessionStatus;
  protocol: CalibrationProtocol;
  stepIndex: number;
  startedAtMs: number | null;
  lastTickMs: number | null;
  /** Total active (non-paused) elapsed seconds for the session */
  elapsedSec: number;
  /** Active (non-paused) elapsed seconds within the current step */
  stepElapsedSec: number;
  completedSteps: number;
  skippedSteps: number;
  lastCommandedServo: number | null;
  lastCommandedPowerW: number | null;
  samples: CalibrationSampleRow[];
}

export interface CalibrationMarker {
  label: string;
  details?: Record<string, unknown>;
}

export interface SessionTransitionResult {
  state: CalibrationSessionState;
  servoCommand: number | null;
  ergCommand: number | null;
  marker: CalibrationMarker | null;
}

export const CALIBRATION_CSV_COLUMNS = [
  'timestamp_ms',
  'elapsed_s',
  'protocol_id',
  'step_index',
  'step_id',
  'phase',
  'target_servo',
  'actual_servo',
  'flywheel_ticks',
  'roller_speed_mps',
  'roller_speed_mph',
  'roller_watts',
  'pm_watts',
  'pm_cadence',
  'pcb_temp_c',
] as const;

export const CALIBRATION_CSV_HEADER = CALIBRATION_CSV_COLUMNS.join(',');

export function getCurrentStep(state: CalibrationSessionState): CalibrationStep | null {
  if (state.stepIndex < 0 || state.stepIndex >= state.protocol.steps.length) {
    return null;
  }
  return state.protocol.steps[state.stepIndex];
}

export function getStepRemainingSec(state: CalibrationSessionState): number | null {
  const step = getCurrentStep(state);
  if (!step || step.durationSec === undefined) return null;
  return Math.max(0, step.durationSec - state.stepElapsedSec);
}

export function createIdleSession(protocol: CalibrationProtocol): CalibrationSessionState {
  return {
    status: 'idle',
    protocol,
    stepIndex: 0,
    startedAtMs: null,
    lastTickMs: null,
    elapsedSec: 0,
    stepElapsedSec: 0,
    completedSteps: 0,
    skippedSteps: 0,
    lastCommandedServo: null,
    lastCommandedPowerW: null,
    samples: [],
  };
}

function buildStepCommands(step: CalibrationStep): {
  servoCommand: number | null;
  ergCommand: number | null;
  lastCommandedServo: number | null;
  lastCommandedPowerW: number | null;
} {
  if (step.targetPowerW !== undefined) {
    return {
      servoCommand: null,
      ergCommand: step.targetPowerW,
      lastCommandedServo: null,
      lastCommandedPowerW: step.targetPowerW,
    };
  }
  const targetServo = step.targetServo ?? SERVO_LIMITS.PARKED_OFF;
  return {
    servoCommand: targetServo,
    ergCommand: null,
    lastCommandedServo: targetServo,
    lastCommandedPowerW: null,
  };
}

export function startSession(
  protocol: CalibrationProtocol,
  nowMs: number,
): SessionTransitionResult {
  if (protocol.steps.length === 0) {
    return {
      state: {
        ...createIdleSession(protocol),
        status: 'completed',
        startedAtMs: nowMs,
        lastTickMs: nowMs,
      },
      servoCommand: SERVO_LIMITS.PARKED_OFF,
      ergCommand: null,
      marker: {
        label: 'calibration_complete',
        details: { protocolId: protocol.id, samples: 0 },
      },
    };
  }

  const firstStep = protocol.steps[0];
  const cmds = buildStepCommands(firstStep);
  return {
    state: {
      status: 'running',
      protocol,
      stepIndex: 0,
      startedAtMs: nowMs,
      lastTickMs: nowMs,
      elapsedSec: 0,
      stepElapsedSec: 0,
      completedSteps: 0,
      skippedSteps: 0,
      lastCommandedServo: cmds.lastCommandedServo,
      lastCommandedPowerW: cmds.lastCommandedPowerW,
      samples: [],
    },
    servoCommand: cmds.servoCommand,
    ergCommand: cmds.ergCommand,
    marker: {
      label: 'calibration_start',
      details: {
        protocolId: protocol.id,
        stepIndex: 0,
        stepId: firstStep.id,
        phase: firstStep.phase,
        targetServo: firstStep.targetServo ?? null,
        targetPowerW: firstStep.targetPowerW ?? null,
      },
    },
  };
}

function shouldAutoAdvance(
  step: CalibrationStep,
  stepElapsedSec: number,
  speedMph: number | null,
): boolean {
  if (step.phase === 'spinup') {
    return (
      step.targetMinSpeedMph !== undefined &&
      speedMph !== null &&
      speedMph >= step.targetMinSpeedMph
    );
  }
  if (step.phase === 'coastdown') {
    if (step.durationSec !== undefined && stepElapsedSec >= step.durationSec) {
      return true;
    }
    if (
      step.targetMaxSpeedMph !== undefined &&
      speedMph !== null &&
      speedMph <= step.targetMaxSpeedMph
    ) {
      return true;
    }
    return false;
  }
  // hold | sprint | rest | cooldown
  return step.durationSec !== undefined && stepElapsedSec >= step.durationSec;
}

function advanceToNextStep(
  state: CalibrationSessionState,
  nowMs: number,
  skipped: boolean,
): SessionTransitionResult {
  const nextIndex = state.stepIndex + 1;
  const completedSteps = skipped ? state.completedSteps : state.completedSteps + 1;
  const skippedSteps = skipped ? state.skippedSteps + 1 : state.skippedSteps;

  if (nextIndex >= state.protocol.steps.length) {
    return {
      state: {
        ...state,
        status: 'completed',
        lastTickMs: nowMs,
        stepElapsedSec: 0,
        completedSteps,
        skippedSteps,
        lastCommandedServo: SERVO_LIMITS.PARKED_OFF,
        lastCommandedPowerW: null,
      },
      servoCommand: SERVO_LIMITS.PARKED_OFF,
      ergCommand: null,
      marker: {
        label: 'calibration_complete',
        details: {
          protocolId: state.protocol.id,
          completedSteps,
          skippedSteps,
          samples: state.samples.length,
        },
      },
    };
  }

  const nextStepDef = state.protocol.steps[nextIndex];
  const cmds = buildStepCommands(nextStepDef);
  const servoCommand =
    cmds.servoCommand !== null && cmds.servoCommand !== state.lastCommandedServo
      ? cmds.servoCommand
      : null;
  const ergCommand =
    cmds.ergCommand !== null && cmds.ergCommand !== state.lastCommandedPowerW
      ? cmds.ergCommand
      : null;

  return {
    state: {
      ...state,
      stepIndex: nextIndex,
      lastTickMs: nowMs,
      stepElapsedSec: 0,
      completedSteps,
      skippedSteps,
      lastCommandedServo: cmds.lastCommandedServo,
      lastCommandedPowerW: cmds.lastCommandedPowerW,
    },
    servoCommand,
    ergCommand,
    marker: {
      label: skipped ? 'calibration_step_skipped' : 'calibration_step',
      details: {
        protocolId: state.protocol.id,
        stepIndex: nextIndex,
        stepId: nextStepDef.id,
        phase: nextStepDef.phase,
        targetServo: nextStepDef.targetServo ?? null,
        targetPowerW: nextStepDef.targetPowerW ?? null,
      },
    },
  };
}

export function tickSession(
  state: CalibrationSessionState,
  nowMs: number,
  telemetry: TelemetrySnapshot,
  options?: { recordSample?: boolean },
): SessionTransitionResult {
  if (state.status !== 'running') {
    return { state, servoCommand: null, ergCommand: null, marker: null };
  }

  const step = getCurrentStep(state);
  if (!step) {
    return {
      state: { ...state, status: 'completed', lastTickMs: nowMs },
      servoCommand: null,
      ergCommand: null,
      marker: null,
    };
  }

  const dtSec = state.lastTickMs !== null ? Math.max(0, (nowMs - state.lastTickMs) / 1000) : 0;
  const elapsedSec = state.elapsedSec + dtSec;
  const stepElapsedSec = state.stepElapsedSec + dtSec;
  const speedMph =
    telemetry.rollerSpeedMps !== null ? telemetry.rollerSpeedMps * MPS_TO_MPH : null;

  const recordSample = options?.recordSample ?? true;
  let samples = state.samples;
  if (recordSample) {
    const row: CalibrationSampleRow = {
      timestampMs: nowMs,
      elapsedSec,
      protocolId: state.protocol.id,
      stepIndex: state.stepIndex,
      stepId: step.id,
      phase: step.phase,
      targetServo: step.targetServo ?? null,
      actualServo: telemetry.actualServo,
      flywheelTicks: telemetry.flywheelTicks,
      rollerSpeedMps: telemetry.rollerSpeedMps,
      rollerSpeedMph: speedMph,
      rollerWatts: telemetry.rollerWatts,
      pmWatts: telemetry.pmWatts,
      pmCadence: telemetry.pmCadence,
      pcbTempC: telemetry.pcbTempC,
    };
    samples = [...state.samples, row];
  }

  const updatedState: CalibrationSessionState = {
    ...state,
    lastTickMs: nowMs,
    elapsedSec,
    stepElapsedSec,
    samples,
  };

  if (shouldAutoAdvance(step, stepElapsedSec, speedMph)) {
    return advanceToNextStep(updatedState, nowMs, false);
  }

  return {
    state: updatedState,
    servoCommand: null,
    ergCommand: null,
    marker: null,
  };
}

export function pauseSession(
  state: CalibrationSessionState,
  nowMs: number,
): SessionTransitionResult {
  if (state.status !== 'running') {
    return { state, servoCommand: null, ergCommand: null, marker: null };
  }
  const dtSec = state.lastTickMs !== null ? Math.max(0, (nowMs - state.lastTickMs) / 1000) : 0;
  return {
    state: {
      ...state,
      status: 'paused',
      lastTickMs: nowMs,
      elapsedSec: state.elapsedSec + dtSec,
      stepElapsedSec: state.stepElapsedSec + dtSec,
    },
    servoCommand: null,
    ergCommand: null,
    marker: {
      label: 'calibration_pause',
      details: { protocolId: state.protocol.id, stepIndex: state.stepIndex },
    },
  };
}

export function resumeSession(
  state: CalibrationSessionState,
  nowMs: number,
): SessionTransitionResult {
  if (state.status !== 'paused') {
    return { state, servoCommand: null, ergCommand: null, marker: null };
  }
  return {
    state: {
      ...state,
      status: 'running',
      lastTickMs: nowMs,
    },
    servoCommand: null,
    ergCommand: null,
    marker: {
      label: 'calibration_resume',
      details: { protocolId: state.protocol.id, stepIndex: state.stepIndex },
    },
  };
}

export function nextStep(
  state: CalibrationSessionState,
  nowMs: number,
  skipped = false,
): SessionTransitionResult {
  if (state.status !== 'running' && state.status !== 'paused') {
    return { state, servoCommand: null, ergCommand: null, marker: null };
  }
  return advanceToNextStep(state, nowMs, skipped);
}

export function repeatStep(
  state: CalibrationSessionState,
  nowMs: number,
): SessionTransitionResult {
  if (state.status !== 'running' && state.status !== 'paused') {
    return { state, servoCommand: null, ergCommand: null, marker: null };
  }
  const step = getCurrentStep(state);
  if (!step) {
    return { state, servoCommand: null, ergCommand: null, marker: null };
  }
  const cmds = buildStepCommands(step);
  return {
    state: {
      ...state,
      lastTickMs: nowMs,
      stepElapsedSec: 0,
      lastCommandedServo: cmds.lastCommandedServo,
      lastCommandedPowerW: cmds.lastCommandedPowerW,
    },
    servoCommand: cmds.servoCommand,
    ergCommand: cmds.ergCommand,
    marker: {
      label: 'calibration_step_repeat',
      details: {
        protocolId: state.protocol.id,
        stepIndex: state.stepIndex,
        stepId: step.id,
        phase: step.phase,
        targetServo: step.targetServo ?? null,
        targetPowerW: step.targetPowerW ?? null,
      },
    },
  };
}

export function abortSession(
  state: CalibrationSessionState,
  nowMs: number,
): SessionTransitionResult {
  if (state.status !== 'running' && state.status !== 'paused') {
    return { state, servoCommand: null, ergCommand: null, marker: null };
  }
  return {
    state: {
      ...state,
      status: 'aborted',
      lastTickMs: nowMs,
      lastCommandedServo: SERVO_LIMITS.PARKED_OFF,
      lastCommandedPowerW: null,
    },
    servoCommand: SERVO_LIMITS.PARKED_OFF,
    ergCommand: null,
    marker: {
      label: 'calibration_abort',
      details: {
        protocolId: state.protocol.id,
        stepIndex: state.stepIndex,
        samples: state.samples.length,
      },
    },
  };
}

export function escapeCsvField(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function fmtFloat(val: number | null | undefined, digits: number): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '';
  return val.toFixed(digits);
}

function fmtInt(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '';
  return String(Math.round(val));
}

export function formatCalibrationCsvRow(row: CalibrationSampleRow): string {
  const fields = [
    fmtInt(row.timestampMs),
    fmtFloat(row.elapsedSec, 3),
    row.protocolId,
    fmtInt(row.stepIndex),
    row.stepId,
    row.phase,
    fmtInt(row.targetServo),
    fmtInt(row.actualServo),
    fmtInt(row.flywheelTicks),
    fmtFloat(row.rollerSpeedMps, 4),
    fmtFloat(row.rollerSpeedMph, 3),
    fmtInt(row.rollerWatts),
    fmtInt(row.pmWatts),
    fmtInt(row.pmCadence),
    fmtInt(row.pcbTempC),
  ];
  return fields.map(escapeCsvField).join(',');
}

export function buildCalibrationCsv(samples: CalibrationSampleRow[]): string {
  const lines = [CALIBRATION_CSV_HEADER, ...samples.map(formatCalibrationCsvRow)];
  return lines.join('\n') + '\n';
}

export function formatCalibrationCsvFilename(
  protocolId: CalibrationProtocolId,
  date = new Date(),
): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp =
    [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('-') +
    '_' +
    [pad(date.getHours()), pad(date.getMinutes()), pad(date.getSeconds())].join('-');
  return `irt-cal-${protocolId}-${stamp}.csv`;
}

export function triggerCsvDownload(filename: string, csvContent: string): void {
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export type ShareCsvResult = 'shared' | 'cancelled' | 'unsupported';

export function canShareCsvFiles(): boolean {
  if (
    typeof navigator === 'undefined' ||
    typeof navigator.share !== 'function' ||
    typeof File === 'undefined'
  ) {
    return false;
  }
  if (typeof navigator.canShare === 'function') {
    try {
      const probe = new File([''], 'probe.csv', { type: 'text/csv' });
      return navigator.canShare({ files: [probe] });
    } catch {
      return false;
    }
  }
  return true;
}

export async function shareCsvFile(
  filename: string,
  csvContent: string,
  title = 'IRT Calibration Data',
): Promise<ShareCsvResult> {
  if (!canShareCsvFiles()) {
    return 'unsupported';
  }
  const file = new File([csvContent], filename, { type: 'text/csv;charset=utf-8' });
  try {
    await navigator.share({
      title,
      text: filename,
      files: [file],
    });
    return 'shared';
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return 'cancelled';
    }
    throw err;
  }
}

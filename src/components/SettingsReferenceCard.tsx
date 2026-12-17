import { useState } from 'react';
import { InfoIcon } from './m3/Icons';

export type SettingSource = 'calibration' | 'manual';

export interface SettingReferenceEntry {
  id: string;
  name: string;
  protocol: string;
  source: SettingSource;
  sourceDetail: string;
  defaultUnit: string;
  description: string;
}

export const SETTINGS_REFERENCE: SettingReferenceEntry[] = [
  {
    id: 'ca_drag',
    name: 'Drag (K_drag)',
    protocol: 'Page 0xF2 / Subpage 30',
    source: 'calibration',
    sourceDetail: 'Calibration (coastdown; manual override allowed)',
    defaultUnit: '0.015728 N·s²/m² (v2.0.0)',
    description:
      'Aerodynamic & bearing cubic-speed drag term in P_base(v) = (K_drag·v² + F_rr)·v. Governs high-speed base resistance.',
  },
  {
    id: 'ca_rr',
    name: 'Rolling Resistance (RR / F_rr)',
    protocol: 'Page 0xF2 / Subpage 31',
    source: 'calibration',
    sourceDetail: 'Calibration (mag-OFF coastdown; manual override)',
    defaultUnit: '15.018 N (v2.0.0)',
    description:
      'Tire-on-drum and bearing rolling resistance force (N) in P_base(v). Depends on rider weight, tire pressure, and tire compound.',
  },
  {
    id: 'servo_offset',
    name: 'Servo Offset',
    protocol: 'Page 0xF2 / Subpage 23',
    source: 'manual',
    sourceDetail: 'Manual (factory / mechanical zero trim)',
    defaultUnit: '0 ticks (signed int16)',
    description:
      'Signed tick offset added to every servo move (actual = pos + servo_offset) to zero the mechanical horn/linkage across the 800–1600 range. Preserved across v2.0.0 updates.',
  },
  {
    id: 'gap_offset',
    name: 'Magnet Gap Offset (k_gap)',
    protocol: 'Subpage 32',
    source: 'calibration',
    sourceDetail: 'Calibration (mag-ON spin-down / factory trim)',
    defaultUnit: '0 → k_gap = 1.000 (0.1%/LSB in v2.0.0)',
    description:
      'Multiplicative magnet scale compensating for air-gap tolerance (P_mag ∝ k_gap). v2.0.0 maps k_gap = 1 + raw/1000 (clamped 0.25–2.50); pre-v2.0 added raw/100·v.',
  },
  {
    id: 'crr_legacy',
    name: 'Crr Slope / Intercept',
    protocol: 'Subpage 16 (Legacy)',
    source: 'calibration',
    sourceDetail: 'Calibration (legacy pre-v2.0 coastdown)',
    defaultUnit: 'Legacy Bike Power only',
    description:
      'Legacy linear rolling-resistance regression coefficients used only on pre-v2.0 / non-FE-C devices. Unused on v2.0.0 FE-C.',
  },
  {
    id: 'user_bike_weight',
    name: 'Rider & Bike Weight',
    protocol: 'Page 0x37 / Subpage 18',
    source: 'manual',
    sourceDetail: 'Manual (or FE-C app such as Zwift)',
    defaultUnit: 'kg (0.01 / 0.05 kg)',
    description:
      'Combined rider + bike mass used in Simulation (SIM) mode to calculate gravitational grade resistance and virtual inertia forces.',
  },
  {
    id: 'wheel_size_mm',
    name: 'Wheel Size',
    protocol: 'Page 0x37 / 0x11 / Subpage 19',
    source: 'manual',
    sourceDetail: 'Manual',
    defaultUnit: '2096–2107 mm',
    description:
      'Rear wheel circumference in millimeters. Broadcast as FE-C CycleLength and used to convert flywheel ticks to wheel distance/speed.',
  },
  {
    id: 'power_meter_ant_id',
    name: 'PM ANT+ ID',
    protocol: 'Page 0xF3',
    source: 'manual',
    sourceDetail: 'Manual',
    defaultUnit: '0 = Auto, 65535 = Disabled',
    description:
      'External ANT+ Power Meter ID for closed-loop ERG/SIM control. When paired, ERG/SIM tracks true PM watts and Page 25 relays external PM power.',
  },
  {
    id: 'power_adjust_seconds',
    name: 'Adjust (s)',
    protocol: 'Page 0xF3',
    source: 'manual',
    sourceDetail: 'Manual',
    defaultUnit: '3 s (0–254 s)',
    description:
      'Closed-loop timer interval in seconds for evaluating external PM error and adjusting servo position in ERG/SIM modes.',
  },
  {
    id: 'power_average_seconds',
    name: 'Average (s)',
    protocol: 'Page 0xF3',
    source: 'manual',
    sourceDetail: 'Manual',
    defaultUnit: '3 s (max 3.75 s on 4 Hz FIFO)',
    description:
      'Averaging window in seconds for roller speed and external PM watts before comparing against target watts in ERG/SIM updates.',
  },
  {
    id: 'servo_smoothing_steps',
    name: 'Smoothing',
    protocol: 'Page 0xF3',
    source: 'manual',
    sourceDetail: 'Manual',
    defaultUnit: '4 steps / 20 ms',
    description:
      'Maximum servo step rate per 20 ms tick for smooth resistance changes in SIM mode and ERG increases (bypassed when dropping ERG power).',
  },
  {
    id: 'min_adjust_speed_mps',
    name: 'Min Spd (0.1 m/s)',
    protocol: 'Page 0xF3',
    source: 'manual',
    sourceDetail: 'Manual',
    defaultUnit: '40 (4.0 m/s ≈ 9.0 mph)',
    description:
      'Low-speed safety threshold in ERG/SIM mode. Below this speed, the magnet retracts to 1600 (TARGET_SPEED_TOO_LOW) to prevent stalling.',
  },
  {
    id: 'settings_flags',
    name: 'Settings Flags',
    protocol: 'Page 0xF2 / Subpage 17',
    source: 'manual',
    sourceDetail: 'Manual',
    defaultUnit: 'Bitmask (uint16)',
    description:
      'Enables/disables Accelerometer Sleep, BLE, ANT Remote, ANT Bike Power, ANT FE-C, Extra Info (0xF1), and ANT Bike Speed channels.',
  },
  {
    id: 'persist_flash',
    name: 'Persist to Flash',
    protocol: 'Page 0xF2 / 0xF3 / Subpage',
    source: 'manual',
    sourceDetail: 'Manual (PWA write toggle)',
    defaultUnit: 'On / Off',
    description:
      'When enabled on write, saves changes to nRF51 non-volatile flash across power cycles; when off, applies to RAM for the current session only.',
  },
];

type FilterMode = 'all' | SettingSource;

export function SettingsReferenceCard() {
  const [filter, setFilter] = useState<FilterMode>('all');

  const visibleRows =
    filter === 'all'
      ? SETTINGS_REFERENCE
      : SETTINGS_REFERENCE.filter((row) => row.source === filter);

  const calCount = SETTINGS_REFERENCE.filter((r) => r.source === 'calibration').length;
  const manCount = SETTINGS_REFERENCE.filter((r) => r.source === 'manual').length;

  return (
    <section className="md-card md-span-2" aria-label="Device Settings Reference">
      <div className="md-card-header">
        <div className="md-card-title-group">
          <span className="md-card-icon">
            <InfoIcon size={22} />
          </span>
          <h2>Settings Reference (Calibration vs. Manual)</h2>
        </div>
        <div className="md-row">
          <button
            type="button"
            className={`md-filter-chip ${filter === 'all' ? 'selected' : ''}`}
            onClick={() => setFilter('all')}
          >
            All ({SETTINGS_REFERENCE.length})
          </button>
          <button
            type="button"
            className={`md-filter-chip ${filter === 'calibration' ? 'selected' : ''}`}
            onClick={() => setFilter('calibration')}
          >
            Calibration ({calCount})
          </button>
          <button
            type="button"
            className={`md-filter-chip ${filter === 'manual' ? 'selected' : ''}`}
            onClick={() => setFilter('manual')}
          >
            Manual ({manCount})
          </button>
        </div>
      </div>

      <div className="md-table-wrap">
        <table className="md-table">
          <thead>
            <tr>
              <th>Setting</th>
              <th>ANT+ Page / Subpage</th>
              <th>Set By</th>
              <th>Default / Units</th>
              <th>What It Does</th>
            </tr>
          </thead>
          <tbody>
            {visibleRows.map((row) => (
              <tr key={row.id}>
                <td>
                  <strong>{row.name}</strong>
                </td>
                <td className="md-mono">{row.protocol}</td>
                <td>
                  <span
                    className={`md-chip ${row.source === 'calibration' ? 'tertiary' : 'primary'}`}
                    title={row.sourceDetail}
                  >
                    {row.source === 'calibration' ? 'Calibration' : 'Manual'}
                  </span>
                  <div className="md-table-sub">{row.sourceDetail}</div>
                </td>
                <td className="md-mono">{row.defaultUnit}</td>
                <td>{row.description}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

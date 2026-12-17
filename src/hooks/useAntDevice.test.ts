import { describe, expect, it } from 'vitest';
import {
  DEVICE_RX_TIMEOUT_MS,
  buildMoveServoPayloads,
  evaluateConnectionState,
} from './useAntDevice';
import { AntPage, IrtCommand } from '../ant/irtProtocol';

describe('evaluateConnectionState', () => {
  it('returns disconnected when there is no active device', () => {
    expect(
      evaluateConnectionState({
        hasActiveDevice: false,
        connectedAtMs: null,
        lastRxMs: null,
        channelClosed: false,
        nowMs: 10_000,
      }),
    ).toBe('disconnected');
  });

  it('returns searching right after opening a channel before the first packet arrives', () => {
    expect(
      evaluateConnectionState({
        hasActiveDevice: true,
        connectedAtMs: 10_000,
        lastRxMs: null,
        channelClosed: false,
        nowMs: 10_000 + DEVICE_RX_TIMEOUT_MS - 1,
      }),
    ).toBe('searching');
  });

  it('transitions from searching to lost when no initial packet arrives before timeout', () => {
    expect(
      evaluateConnectionState({
        hasActiveDevice: true,
        connectedAtMs: 10_000,
        lastRxMs: null,
        channelClosed: false,
        nowMs: 10_000 + DEVICE_RX_TIMEOUT_MS,
      }),
    ).toBe('lost');
  });

  it('returns connected while RX packets are recent', () => {
    expect(
      evaluateConnectionState({
        hasActiveDevice: true,
        connectedAtMs: 1_000,
        lastRxMs: 20_000,
        channelClosed: false,
        nowMs: 20_000 + DEVICE_RX_TIMEOUT_MS - 1,
      }),
    ).toBe('connected');
  });

  it('returns lost once no RX packets have arrived for DEVICE_RX_TIMEOUT_MS', () => {
    expect(
      evaluateConnectionState({
        hasActiveDevice: true,
        connectedAtMs: 1_000,
        lastRxMs: 20_000,
        channelClosed: false,
        nowMs: 20_000 + DEVICE_RX_TIMEOUT_MS,
      }),
    ).toBe('lost');
  });

  it('returns lost immediately if the ANT+ channel closed', () => {
    expect(
      evaluateConnectionState({
        hasActiveDevice: true,
        connectedAtMs: 1_000,
        lastRxMs: 20_000,
        channelClosed: true,
        nowMs: 20_500,
      }),
    ).toBe('lost');
  });
});

describe('buildMoveServoPayloads', () => {
  it('sends only SET_SERVO when already in Basic (0) or Standard (1) mode', () => {
    for (const mode of [undefined, 0, 1]) {
      const steps = buildMoveServoPayloads(1200, mode);
      expect(steps).toHaveLength(1);
      expect(steps[0].payload[0]).toBe(AntPage.IRT_SPECIFIC);
      expect(steps[0].payload[1]).toBe(IrtCommand.SET_SERVO);
    }
  });

  it('prepends matching Basic Resistance (0x30) before SET_SERVO when exiting ERG (2) or Sim (3)', () => {
    // 1200 is halfway between 1600 (0%) and 800 (100%) => 50% (raw = 100)
    const ergSteps = buildMoveServoPayloads(1200, 2);
    expect(ergSteps).toHaveLength(2);
    expect(ergSteps[0].payload[0]).toBe(AntPage.BASIC_RESISTANCE);
    expect(ergSteps[0].payload[7]).toBe(100);
    expect(ergSteps[1].payload[0]).toBe(AntPage.IRT_SPECIFIC);
    expect(ergSteps[1].payload[1]).toBe(IrtCommand.SET_SERVO);

    // 2000 (Park) from Sim mode => 0% (raw = 0) then SET_SERVO 2000
    const simParkSteps = buildMoveServoPayloads(2000, 3);
    expect(simParkSteps).toHaveLength(2);
    expect(simParkSteps[0].payload[0]).toBe(AntPage.BASIC_RESISTANCE);
    expect(simParkSteps[0].payload[7]).toBe(0);
    expect(simParkSteps[1].payload[0]).toBe(AntPage.IRT_SPECIFIC);
    expect(simParkSteps[1].payload[1]).toBe(IrtCommand.SET_SERVO);
  });
});

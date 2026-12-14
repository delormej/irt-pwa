import { describe, expect, it } from 'vitest';
import { DEVICE_RX_TIMEOUT_MS, evaluateConnectionState } from './useAntDevice';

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

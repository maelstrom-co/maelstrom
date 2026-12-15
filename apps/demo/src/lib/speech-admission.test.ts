import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  canStartDemoConversation,
  releaseSpeechAdmission,
  reserveSpeechAdmission,
  startDemoConversation,
  speechAdmissionStore,
} from './speech-admission';

afterEach(() => {
  const owner = speechAdmissionStore.state.owner;
  if (owner) releaseSpeechAdmission(owner);
});

describe('demo speech admission', () => {
  it('reserves synchronously and rejects conversation start until owner releases', () => {
    const owner = reserveSpeechAdmission();
    expect(owner).not.toBeNull();
    expect(reserveSpeechAdmission()).toBeNull();
    expect(canStartDemoConversation()).toBe(false);

    expect(releaseSpeechAdmission(owner!)).toBe(true);
    expect(canStartDemoConversation()).toBe(true);
  });

  it('denies later conversation starts while synthesis owns the slot and does not retry them', () => {
    const connect = vi.fn(async () => {});
    expect(startDemoConversation(connect)).toBe(true);
    expect(connect).toHaveBeenCalledOnce();
    const owner = reserveSpeechAdmission()!;

    expect(startDemoConversation(connect)).toBe(false);
    expect(connect).toHaveBeenCalledOnce();
    releaseSpeechAdmission(owner);
    expect(connect).toHaveBeenCalledOnce();
  });

  it('does not let a stale owner release a newer reservation', () => {
    const oldOwner = reserveSpeechAdmission()!;
    expect(releaseSpeechAdmission(oldOwner)).toBe(true);
    const newOwner = reserveSpeechAdmission()!;

    expect(releaseSpeechAdmission(oldOwner)).toBe(false);
    expect(speechAdmissionStore.state.owner).toBe(newOwner);
    expect(canStartDemoConversation()).toBe(false);
  });
});

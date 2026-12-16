import { Store } from '@tanstack/store';

export type SpeechAdmissionOwner = symbol;

export const speechAdmissionStore = new Store<{
  readonly owner: SpeechAdmissionOwner | null;
}>({ owner: null });

/** Reserves the demo's shared conversation/synthesis slot synchronously. */
export function reserveSpeechAdmission(): SpeechAdmissionOwner | null {
  if (speechAdmissionStore.state.owner !== null) return null;
  const owner = Symbol('standalone-speech');
  speechAdmissionStore.setState(() => ({ owner }));
  return owner;
}

/** Releases only the matching reservation owner. */
export function releaseSpeechAdmission(owner: SpeechAdmissionOwner): boolean {
  if (speechAdmissionStore.state.owner !== owner) return false;
  speechAdmissionStore.setState(() => ({ owner: null }));
  return true;
}

export function canStartDemoConversation(): boolean {
  return speechAdmissionStore.state.owner === null;
}

/** Starts one demo conversation only when no synthesis owns the shared slot. */
export function startDemoConversation(connect: () => Promise<void>): boolean {
  if (!canStartDemoConversation()) return false;
  void connect().catch(() => undefined);
  return true;
}

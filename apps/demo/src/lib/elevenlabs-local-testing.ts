import { isHosted } from './hosted-mode';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export function isElevenLabsLocalTestingAvailable(): boolean {
  if (!import.meta.env.DEV || isHosted() || typeof window === 'undefined') {
    return false;
  }
  const { hostname, protocol } = window.location;
  return (
    LOOPBACK_HOSTS.has(hostname) &&
    (protocol === 'http:' || protocol === 'https:')
  );
}

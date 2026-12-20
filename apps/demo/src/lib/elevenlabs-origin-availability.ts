import { isHosted } from './hosted-mode';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export function isElevenLabsOriginAvailable(): boolean {
  if (typeof window === 'undefined') return false;
  const { hostname, protocol } = window.location;
  if (protocol === 'https:') return true;
  return (
    import.meta.env.DEV &&
    !isHosted() &&
    protocol === 'http:' &&
    LOOPBACK_HOSTS.has(hostname)
  );
}

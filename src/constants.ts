/** AbrovaTrace API endpoint - hardcoded, not user-configurable */
// Internal dev override via env var (not documented, not in public API)
export const ABROVATRACE_API_URL =
  (typeof process !== 'undefined' && process.env?.ABROVATRACE_DEV_API_URL) ||
  'https://trace.abrova.ir';

/** Default port of the Trace part of the local Abrova Emulator. */
export const DEFAULT_EMULATOR_PORT = 9504;

export const DEMO_KEY_WITHOUT_EMULATOR =
  'Demo keys (ab_demo_…) work only with the Abrova Emulator. Call useEmulator(...) first.';

/** True for a demo key, which only the local Abrova Emulator accepts. */
export function isDemoKey(apiKey: unknown): boolean {
  return typeof apiKey === 'string' && apiKey.startsWith('ab_demo_');
}

/** `http://host:port` for the emulator. A leading `http://` and trailing `/` are dropped; the host is kept as given. */
export function emulatorBaseUrl(host: string, port: number): string {
  const h = String(host ?? '').trim().replace(/^http:\/\//i, '').replace(/\/+$/, '');
  if (!h || /[\s/]/.test(h)) throw new Error(`useEmulator: invalid host "${host}"`);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`useEmulator: invalid port ${port}`);
  return `http://${h}:${port}`;
}

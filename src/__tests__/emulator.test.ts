import { AbrovaTrace, useEmulator } from '../AbrovaTrace';
import { ReleaseHealth, type StorageLike } from '../services/ReleaseHealth';
import { CrashDetector } from '../services/CrashDetector';
import { emulatorBaseUrl } from '../constants';

class MemoryStorage implements StorageLike {
  data = new Map<string, string>();
  getItem(k: string) {
    return this.data.has(k) ? this.data.get(k)! : null;
  }
  setItem(k: string, v: string) {
    this.data.set(k, v);
  }
}

const DEMO_MESSAGE = 'Demo keys (ab_demo_…) work only with the Abrova Emulator. Call useEmulator(...) first.';

function reset() {
  (AbrovaTrace as any).instance = null;
  (AbrovaTrace as any).emulatorUrl = null;
  CrashDetector.setStorageScope('');
}

function config(apiKey: string, extra: Record<string, unknown> = {}) {
  return {
    apiKey,
    captureUncaughtErrors: false,
    enableCrashDetection: false,
    enableClientSide: false,
    enableServerSide: false,
    ...extra,
  };
}

describe('Abrova Emulator', () => {
  let originalFetch: typeof global.fetch;
  let fetchMock: jest.Mock;

  beforeEach(() => {
    reset();
    originalFetch = global.fetch;
    fetchMock = jest.fn().mockResolvedValue({ ok: true, status: 201, text: () => Promise.resolve('') });
    global.fetch = fetchMock as any;
    jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    global.fetch = originalFetch;
    reset();
  });

  it('without useEmulator the production URL is unchanged', async () => {
    const sdk = AbrovaTrace.init(config('ab_live_key'));
    await sdk.captureMessage('hello');
    expect(fetchMock.mock.calls[0][0]).toBe('https://trace.abrova.ir/api/messages');
  });

  it('useEmulator sends over plain http to host:port (default 9504) and warns once', async () => {
    useEmulator('127.0.0.1');
    const sdk = AbrovaTrace.init(config('ab_demo_test'));
    await sdk.captureMessage('hello');
    await new Promise<void>((resolve) => sdk.captureException(new Error('boom'), undefined, undefined, 'error', () => resolve()));
    expect(fetchMock.mock.calls[0][0]).toBe('http://127.0.0.1:9504/api/messages');
    expect(fetchMock.mock.calls[1][0]).toBe('http://127.0.0.1:9504/api/errors');
    const warns = (console.warn as jest.Mock).mock.calls.filter((c) => String(c[0]).includes('Abrova Emulator'));
    expect(warns).toEqual([['[AbrovaTrace] Using the local Abrova Emulator at http://127.0.0.1:9504 (development only).']]);
  });

  it('useEmulator wins over apiUrl and keeps the host as given', () => {
    expect(emulatorBaseUrl('http://10.0.2.2', 9504)).toBe('http://10.0.2.2:9504');
    expect(emulatorBaseUrl('[::1]', 1234)).toBe('http://[::1]:1234');
    expect(emulatorBaseUrl('192.168.1.20/', 9504)).toBe('http://192.168.1.20:9504');
    expect(() => emulatorBaseUrl('', 9504)).toThrow();
    expect(() => emulatorBaseUrl('localhost', 0)).toThrow();
    AbrovaTrace.useEmulator('localhost', 9999);
    AbrovaTrace.init(config('ab_demo_test', { apiUrl: 'https://example.com' }));
    expect((AbrovaTrace.getInstance() as any).config.apiUrl).toBe('http://localhost:9999');
  });

  it('a demo key without useEmulator is refused locally, with no request', () => {
    expect(() => AbrovaTrace.init(config('ab_demo_test'))).toThrow(DEMO_MESSAGE);
    expect(AbrovaTrace.getInstance()).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('useEmulator after init throws', () => {
    AbrovaTrace.init(config('ab_live_key'));
    expect(() => useEmulator('127.0.0.1')).toThrow('useEmulator must be called before any other call');
  });

  it('feedback goes to the emulator', async () => {
    useEmulator('127.0.0.1');
    const sdk = AbrovaTrace.init(config('ab_demo_test'));
    await sdk.sendFeedback({ message: 'it broke' });
    expect(fetchMock.mock.calls[0][0]).toBe('http://127.0.0.1:9504/api/feedback');
  });

  it('unsent sessions saved for one target are never sent to the other', async () => {
    const local = new MemoryStorage();
    const session = new MemoryStorage();
    const report = (sid: string) => ({
      sid,
      did: 'd'.repeat(32),
      status: 'ok',
      started: new Date().toISOString(),
      release: '1.0.0',
      environment: 'production',
      platform: 'nextjs',
    });
    local.setItem('abrova_trace_rh_queue', JSON.stringify([report('a'.repeat(32))]));
    local.setItem('abrova_trace_rh_queue_emulator', JSON.stringify([report('b'.repeat(32))]));
    const bodies: any[] = [];
    const fetchFn = jest.fn(async (_url: string, init: any) => {
      bodies.push(...JSON.parse(init.body).sessions);
      return { ok: true, status: 200 } as any;
    });
    const make = (apiUrl: string, storageScope?: string) =>
      new ReleaseHealth({
        apiUrl,
        apiKey: 'k',
        platform: 'nextjs',
        environment: 'production',
        release: '1.0.0',
        storageScope,
        userId: () => undefined,
        fetchFn: fetchFn as any,
        localStorage: () => local,
        sessionStorage: () => session,
        win: new EventTarget(),
        doc: Object.assign(new EventTarget(), { visibilityState: 'visible' }),
        origin: 'http://localhost',
        channel: () => null,
      });

    const emu = make('http://127.0.0.1:9504', 'emulator');
    emu.start();
    await new Promise((r) => setTimeout(r, 10));
    emu.stop?.();
    const sentToEmulator = fetchFn.mock.calls.map((c) => c[0]);
    expect(sentToEmulator.every((u) => u.startsWith('http://127.0.0.1:9504'))).toBe(true);
    expect(bodies.map((b) => b.sid)).toContain('b'.repeat(32));
    expect(bodies.map((b) => b.sid)).not.toContain('a'.repeat(32));
    // The production queue is still there, untouched.
    expect(JSON.parse(local.getItem('abrova_trace_rh_queue')!)).toHaveLength(1);
  });
});

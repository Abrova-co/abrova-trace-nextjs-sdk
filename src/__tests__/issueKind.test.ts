import { AbrovaTrace } from '../AbrovaTrace';
import { BreadcrumbService } from '../services/BreadcrumbService';
import { CrashDetector } from '../services/CrashDetector';
import { RateLimiter } from '../utils/rateLimiter';
import { RouterIntegration } from '../utils/routerIntegration';
import { issueKind } from '../utils/issueKind';
import type { AbrovaTraceConfig } from '../models/AbrovaTraceConfig';

function config(overrides?: Partial<AbrovaTraceConfig>): AbrovaTraceConfig {
  return {
    apiKey: 'ab_test_key_12345678901234567890',
    environment: 'test',
    captureUncaughtErrors: false,
    enableCrashDetection: false,
    enableClientSide: false,
    enableServerSide: false,
    ...overrides,
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

function bodies(): any[] {
  return (global.fetch as jest.Mock).mock.calls
    .filter(([url]) => String(url).endsWith('/api/errors'))
    .map(([, init]) => JSON.parse(init.body));
}

describe('issue kind on error reports', () => {
  let originalFetch: typeof global.fetch;

  beforeEach(() => {
    originalFetch = global.fetch;
    global.fetch = jest.fn().mockResolvedValue({ ok: true, status: 200, text: () => Promise.resolve('') });
    (AbrovaTrace as any).instance = null;
    BreadcrumbService.clear();
    RateLimiter.clearCache();
    RouterIntegration.reset();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    delete (global as any).window;
    delete (global as any).localStorage;
  });

  describe('manual capture', () => {
    it('captureException sends kind error and level error by default', async () => {
      AbrovaTrace.init(config()).captureException(new Error('caught'));
      await flush();
      const [body] = bodies();
      expect(body.kind).toBe('error');
      expect(body.level).toBe('error');
      expect(body.message).toBe('caught');
    });

    it("level 'warning' gives kind and level warning", async () => {
      AbrovaTrace.init(config()).captureException(new Error('handled'), undefined, undefined, 'warning');
      await flush();
      const [body] = bodies();
      expect(body.kind).toBe('warning');
      expect(body.level).toBe('warning');
    });

    it("level 'fatal' stays an error, as the server files it today", async () => {
      AbrovaTrace.init(config()).captureException(new Error('x'), undefined, undefined, 'fatal');
      await flush();
      expect(bodies()[0]).toMatchObject({ kind: 'error', level: 'fatal' });
    });

    it('a kind set in beforeSend is kept', async () => {
      AbrovaTrace.init(config({ beforeSend: (e) => ({ ...e, kind: 'warning' }) })).captureException(new Error('x'));
      await flush();
      expect(bodies()[0].kind).toBe('warning');
    });

    it('a level changed in beforeSend gives the type the server gives it', async () => {
      AbrovaTrace.init(config({ beforeSend: (e) => ({ ...e, level: 'warning' }) })).captureException(new Error('x'));
      await flush();
      expect(bodies()[0].kind).toBe('warning');
    });
  });

  describe('automatic reports', () => {
    it('ErrorBoundary report (errorBoundary: true) is a crash', async () => {
      AbrovaTrace.init(config()).captureException(new Error('render'), undefined, { componentStack: 'x', errorBoundary: true });
      await flush();
      expect(bodies()[0]).toMatchObject({ kind: 'crash', level: 'error' });
    });

    it('server uncaught exception is a crash, server unhandled rejection an error', async () => {
      const sdk = AbrovaTrace.init(config());
      sdk.captureException(new Error('a'), undefined, { error_type: 'uncaught_exception' });
      sdk.captureException(new Error('b'), undefined, { error_type: 'unhandled_rejection' });
      await flush();
      const [a, b] = bodies();
      expect(a.kind).toBe('crash');
      expect(b.kind).toBe('error');
    });

    it('browser window error and unhandled rejection are errors (the page keeps working)', async () => {
      (global as any).window = { location: { href: 'https://app.test/page' }, addEventListener: () => {} };
      const sdk: any = AbrovaTrace.init(config());
      sdk.handleBrowserError({ message: 'oops', filename: 'a.js', lineno: 1, colno: 2, error: new Error('oops') });
      sdk.handleUnhandledRejection({ reason: new Error('rejected') });
      await flush();
      const [err, rej] = bodies();
      expect(err.extra.error_type).toBe('javascript_error');
      expect(err.kind).toBe('error');
      expect(rej.extra.error_type).toBe('unhandled_rejection');
      expect(rej.kind).toBe('error');
    });

    it.each([
      ['abnormal_termination', 'crash'],
      ['unresponsive', 'freeze'],
    ])('crash detector report %s is a %s', async (crashType, kind) => {
      const sdk: any = AbrovaTrace.init(config());
      await sdk.reportCrash({ message: 'tab', detectedTime: new Date().toISOString(), crashType });
      expect(bodies()[0]).toMatchObject({ kind, level: 'fatal' });
    });

    it('a crash marker stored by an older version is still read and sent with its kind', async () => {
      const store: Record<string, string> = {};
      (global as any).window = { location: { href: 'https://app.test/' }, addEventListener: () => {} };
      (global as any).localStorage = {
        getItem: (k: string) => (k in store ? store[k] : null),
        setItem: (k: string, v: string) => { store[k] = String(v); },
        removeItem: (k: string) => { delete store[k]; },
      };
      // The marker as earlier versions wrote it: no kind anywhere.
      store[(CrashDetector as any).CRASH_MARKER_KEY] = JSON.stringify({
        timestamp: new Date(Date.now() - 60000).toISOString(),
        url: 'https://app.test/',
        userAgent: 'test',
      });
      const report = CrashDetector.getCrashReport();
      expect(report).not.toBeNull();
      const sdk: any = AbrovaTrace.init(config());
      await sdk.reportCrash(report);
      expect(bodies()[0].kind).toBe(report.crashType === 'unresponsive' ? 'freeze' : 'crash');
    });
  });

  describe('same rule as the server', () => {
    it.each([
      [{ extra: { error_type: 'uncaught_exception' } }, 'crash'],
      [{ extra: { error_type: 'javascript_error' } }, 'error'],
      [{ extra: { error_type: 'unhandled_rejection' } }, 'error'],
      [{ extra: { crashType: 'unresponsive' } }, 'freeze'],
      [{ extra: { crashType: 'abnormal_termination' } }, 'crash'],
      [{ extra: { errorBoundary: true }, level: 'warning' }, 'crash'],
      [{ level: 'warn' }, 'warning'],
      [{ extra: { level: 'warning' } }, 'warning'],
      [{ level: 'fatal' }, 'error'],
      [{ kind: 'freeze' }, 'freeze'],
      [{ kind: 'other' }, 'error'],
      [{}, 'error'],
    ])('%j is %s', (report, kind) => {
      expect(issueKind(report as any)).toBe(kind);
    });
  });
});

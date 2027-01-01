import { PerformanceClient, createPerformanceFetch } from '../performance/PerformanceClient';
import { createHttpSpan } from '../performance/PerformanceSpan';
import { BreadcrumbService } from '../services/BreadcrumbService';

/** Secret query values must never leave the SDK: not in spans, not in breadcrumbs. */
describe('secret query values', () => {
  const URL_WITH_SECRETS = 'https://shop.example.com:8443/api/orders?page=2&access_token=SECRET_A1&apiKey=SECRET_K1#frag';

  afterEach(() => {
    (PerformanceClient as any).instance = null;
  });

  test('createPerformanceFetch spans hide secret query values (keeps port, drops fragment)', async () => {
    const realFetch = global.fetch;
    global.fetch = jest.fn(async () => new Response('{}', { status: 200 })) as any;
    try {
      const client = PerformanceClient.init({ apiKey: 'ab_live_x', apiUrl: 'https://trace.test' });
      const spans: any[] = [];
      jest.spyOn(client, 'reportSpan').mockImplementation((s) => void spans.push(s));
      const f = createPerformanceFetch({ apiKey: 'ab_live_x', apiUrl: 'https://trace.test' });
      await f(URL_WITH_SECRETS);
      expect(spans).toHaveLength(1);
      const json = JSON.stringify(spans[0]);
      expect(json).not.toContain('SECRET_A1');
      expect(json).not.toContain('SECRET_K1');
      expect(json).not.toContain('#frag');
      expect(spans[0].httpUrl).toBe('https://shop.example.com:8443/api/orders?page=2&access_token=%5BREDACTED%5D&apiKey=%5BREDACTED%5D');
    } finally {
      global.fetch = realFetch;
    }
  });

  test('createHttpSpan hides them for manual spans too', () => {
    const span = createHttpSpan({ method: 'GET', url: URL_WITH_SECRETS, durationMs: 5, startTime: new Date() });
    expect(JSON.stringify(span)).not.toMatch(/SECRET_/);
  });

  test('addHttp breadcrumbs hide them', () => {
    BreadcrumbService.clear();
    BreadcrumbService.addHttp('GET', URL_WITH_SECRETS, 200);
    expect(JSON.stringify(BreadcrumbService.getAll())).not.toMatch(/SECRET_/);
  });

  test('navigation breadcrumbs hide them', () => {
    BreadcrumbService.clear();
    BreadcrumbService.addNavigation('/login?token=SECRET_N1', '/home?session=SECRET_N2&tab=1');
    const json = JSON.stringify(BreadcrumbService.getAll());
    expect(json).not.toMatch(/SECRET_/);
    expect(json).toContain('tab=1');
  });
});

describe('other places URLs leave the SDK', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
    delete (global as any).window;
    delete (global as any).localStorage;
  });

  it('error reports store the page URL without secrets', async () => {
    const { AbrovaTrace } = require('../AbrovaTrace');
    const fetchMock = jest.fn().mockResolvedValue({ ok: true, status: 200, text: async () => '' });
    global.fetch = fetchMock as any;
    (AbrovaTrace as any).instance = null;
    const trace = AbrovaTrace.init({
      apiKey: 'ab_test_key_12345678901234567890',
      captureUncaughtErrors: false,
      enableCrashDetection: false,
      enableClientSide: false,
      enableServerSide: false,
    });
    trace.captureException(new Error('x'), undefined, { url: 'https://shop.example.com/reset?token=SECRET_E1#x' });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.url).toBe('https://shop.example.com/reset?token=%5BREDACTED%5D');
  });

  it('crash markers and Web Vitals store the page URL without secrets', async () => {
    const store: Record<string, string> = {};
    (global as any).window = { location: { href: 'https://shop.example.com/a?session=SECRET_W1', pathname: '/a' } };
    (global as any).localStorage = {
      setItem: (k: string, v: string) => (store[k] = v),
      getItem: (k: string) => store[k] ?? null,
      removeItem: (k: string) => delete store[k],
    };
    const { CrashDetector } = require('../services/CrashDetector');
    (CrashDetector as any).isEnabled = true;
    (CrashDetector as any).startHeartbeat = () => undefined;
    CrashDetector.markAppStart();
    expect(Object.values(store).join()).not.toContain('SECRET_W1');
    expect(Object.values(store).join()).toContain('%5BREDACTED%5D');

    const { WebVitalsTracker } = require('../performance/WebVitalsTracker');
    const fetchMock = jest.fn().mockResolvedValue({ ok: true, status: 200 });
    global.fetch = fetchMock as any;
    const tracker = Object.create(WebVitalsTracker.prototype);
    Object.assign(tracker, {
      config: { apiKey: 'k', apiUrl: 'https://trace.example.com', environment: 'test' },
      pendingVitals: { lcpMs: 1200 },
      sessionId: 's',
      getDeviceType: () => 'desktop',
      getConnectionType: () => 'wifi',
    });
    await tracker.sendVitals();
    const sent = fetchMock.mock.calls.map((c: any[]) => String(c[1]?.body)).join();
    expect(sent).toContain('lcp');
    expect(sent).not.toContain('SECRET_W1');
  });
});

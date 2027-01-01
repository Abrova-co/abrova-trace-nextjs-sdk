import { AbrovaTrace } from '../AbrovaTrace';
import { BreadcrumbService } from '../services/BreadcrumbService';
import { RateLimiter } from '../utils/rateLimiter';
import { FEEDBACK_TEXTS, pageLanguage, showFeedbackDialog } from '../feedback/FeedbackDialog';

function init(overrides: Record<string, any> = {}) {
  (AbrovaTrace as any).instance = null;
  return AbrovaTrace.init({
    apiKey: 'ab_test_key_12345678901234567890',
    environment: 'staging',
    release: '2.1.0',
    captureUncaughtErrors: false,
    enableCrashDetection: false,
    enableClientSide: false,
    enableServerSide: false,
    apiUrl: 'https://trace.example.com',
    ...overrides,
  });
}

describe('bug reports', () => {
  let originalFetch: typeof fetch;
  let fetchMock: jest.Mock;

  beforeEach(() => {
    originalFetch = global.fetch;
    fetchMock = jest.fn().mockResolvedValue({ ok: true, status: 201, text: async () => '' });
    global.fetch = fetchMock as any;
    BreadcrumbService.clear();
    RateLimiter.clearCache();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  const lastBody = () => JSON.parse(fetchMock.mock.calls[fetchMock.mock.calls.length - 1][1].body);

  it('posts the report with the same fields as the other SDKs', async () => {
    const trace = init();
    trace.setUserId('user-42');
    trace.setTag('plan', 'pro');
    BreadcrumbService.addUser('Tapped pay');
    const ok = await trace.sendFeedback({
      message: '  Pay button does nothing  ',
      name: ' Ali ',
      email: 'a@example.com',
      tags: { screen: 'checkout' },
      eventId: 'abcdef0123456789',
    });
    expect(ok).toBe(true);
    const [url, req] = fetchMock.mock.calls[0];
    expect(url).toBe('https://trace.example.com/api/feedback');
    expect(req.method).toBe('POST');
    expect(req.headers['x-api-key']).toBe('ab_test_key_12345678901234567890');
    const body = JSON.parse(req.body);
    expect(body).toMatchObject({
      message: 'Pay button does nothing',
      name: 'Ali',
      email: 'a@example.com',
      user_id: 'user-42',
      platform: expect.any(String),
      environment: 'staging',
      release: '2.1.0',
      event_id: 'abcdef0123456789',
      tags: { plan: 'pro', screen: 'checkout' },
    });
    expect(body.breadcrumbs.map((b: any) => b.message)).toContain('Tapped pay');
    expect(body.context).toEqual(expect.objectContaining({ sdk_version: expect.any(String) }));
    expect(body.screenshot).toBeUndefined();
    expect(BreadcrumbService.getAll().map((b) => b.message)).toContain('Sent a bug report');
  });

  it('links to the last error by default (every error now has an event_id)', async () => {
    const trace = init();
    expect(trace.lastEventId).toBeNull();
    trace.captureException(new Error('checkout failed'));
    await new Promise((r) => setTimeout(r, 0));
    const errorBody = lastBody();
    expect(errorBody.event_id).toMatch(/^[0-9a-f]{32}$/);
    expect(trace.lastEventId).toBe(errorBody.event_id);
    await trace.sendFeedback({ message: 'It broke' });
    expect(lastBody().event_id).toBe(errorBody.event_id);
  });

  it('gives each error its own event_id', async () => {
    const trace = init();
    trace.captureException(new Error('first'));
    const a = trace.lastEventId;
    trace.captureException(new Error('second'));
    expect(trace.lastEventId).not.toBe(a);
  });

  it('sends a screenshot as base64', async () => {
    const trace = init();
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    await trace.sendFeedback({ message: 'see picture', screenshot: png });
    expect(lastBody().screenshot).toEqual({ data: Buffer.from(png).toString('base64') });
    await trace.sendFeedback({ message: 'blob', screenshot: new Blob([png], { type: 'image/png' }) });
    expect(lastBody().screenshot).toEqual({ data: Buffer.from(png).toString('base64') });
  });

  it('refuses an empty message and reports a failed store as false', async () => {
    const trace = init();
    expect(await trace.sendFeedback({ message: '   ' })).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockResolvedValueOnce({ ok: false, status: 400 });
    expect(await trace.sendFeedback({ message: 'x' })).toBe(false);
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    expect(await trace.sendFeedback({ message: 'x' })).toBe(false);
  });

  it('sends nothing when the SDK is off', async () => {
    const trace = init({ enabled: false });
    expect(await trace.sendFeedback({ message: 'x' })).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('showFeedbackDialog does nothing outside the browser', async () => {
    const trace = init();
    expect(await trace.showFeedbackDialog()).toBe(false);
    expect(await showFeedbackDialog(async () => true)).toBe(false);
  });
});

describe('report form texts', () => {
  it('has the same keys in English and Persian', () => {
    expect(Object.keys(FEEDBACK_TEXTS.fa).sort()).toEqual(Object.keys(FEEDBACK_TEXTS.en).sort());
    expect(FEEDBACK_TEXTS.fa.send).toBe('ارسال');
  });

  it('picks Persian from the page language', () => {
    const doc = (lang: string | null) => ({ documentElement: { getAttribute: () => lang } }) as any;
    expect(pageLanguage(doc('fa'))).toBe('fa');
    expect(pageLanguage(doc('fa-IR'))).toBe('fa');
    expect(pageLanguage(doc('en-US'))).toBe('en');
    expect(pageLanguage(doc(null))).toBe('en');
    expect(pageLanguage(undefined)).toBe('en');
  });
});

describe('detailed capture in the SDK', () => {
  let originalFetch: typeof fetch;
  let fetchMock: jest.Mock;

  beforeEach(() => {
    originalFetch = global.fetch;
    fetchMock = jest.fn().mockResolvedValue({ ok: true, status: 200, text: async () => '' });
    global.fetch = fetchMock as any;
    BreadcrumbService.clear();
    RateLimiter.clearCache();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('tags reports, keeps at least 100 breadcrumbs and adds on/off breadcrumbs', () => {
    const trace = init({ maxBreadcrumbs: 20 });
    (trace as any).onDetailedCapture(true, new Date('2027-01-02T00:00:00Z'));
    for (let i = 0; i < 150; i++) BreadcrumbService.addUser(`b${i}`);
    expect(BreadcrumbService.count()).toBe(100);
    trace.captureException(new Error('with tag'));
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.tags.detailed_capture).toBe('true');

    (trace as any).onDetailedCapture(false, null);
    expect(BreadcrumbService.count()).toBe(20);
    const messages = BreadcrumbService.getAll().map((b) => b.message);
    expect(messages[messages.length - 1]).toBe('Detailed capture off');
    expect(trace.getTags().detailed_capture).toBeUndefined();
  });

  it('does not poll on a server (one SDK serves many users there)', () => {
    const trace = init();
    trace.setUserId('user-1');
    expect(trace.detailedCaptureActive).toBe(false);
    expect((trace as any).remoteCapture).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('new options have safe defaults', () => {
    const trace = init();
    const cfg = (trace as any).config;
    expect(cfg).toMatchObject({ networkBreadcrumbs: true, failedRequestDetails: false, maxBodyLength: 2048, remoteCapture: true });
  });
});

import { installNetworkBreadcrumbs, uninstallNetworkBreadcrumbs } from '../network/NetworkBreadcrumbs';
import { AbrovaTraceNetwork } from '../network/AbrovaTraceNetwork';
import { BreadcrumbService } from '../services/BreadcrumbService';

type Target = { fetch: jest.Mock | typeof fetch; XMLHttpRequest?: any };

function errorCrumbs() {
  return BreadcrumbService.filterByType('error' as any);
}

describe('network breadcrumbs (fetch)', () => {
  let target: Target;
  let inner: jest.Mock;

  beforeEach(() => {
    BreadcrumbService.clear();
    BreadcrumbService.setMaxBreadcrumbs(50);
    AbrovaTraceNetwork.detailedCapture = false;
    AbrovaTraceNetwork.setTraceServerUrl('https://trace.example.com');
    inner = jest.fn();
    target = { fetch: inner };
  });

  afterEach(() => uninstallNetworkBreadcrumbs(target));

  it('wraps fetch once and puts it back', () => {
    installNetworkBreadcrumbs({ failedRequestDetails: false, maxBodyLength: 2048 }, target);
    const wrapped = target.fetch;
    expect(wrapped).not.toBe(inner);
    installNetworkBreadcrumbs({ failedRequestDetails: true, maxBodyLength: 2048 }, target);
    expect(target.fetch).toBe(wrapped);
    uninstallNetworkBreadcrumbs(target);
    expect(target.fetch).toBe(inner);
  });

  it('adds one http breadcrumb for a good answer, with the secret query hidden', async () => {
    inner.mockResolvedValue(new Response('ok', { status: 200 }));
    installNetworkBreadcrumbs({ failedRequestDetails: false, maxBodyLength: 2048 }, target);
    const res = await (target.fetch as typeof fetch)('https://shop.example.com/api/cart?token=SECRET_T1');
    expect(await res.text()).toBe('ok');
    const all = BreadcrumbService.getAll();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ type: 'http', message: 'GET https://shop.example.com/api/cart?token=%5BREDACTED%5D → 200' });
  });

  it('adds an error breadcrumb without details by default', async () => {
    inner.mockResolvedValue(new Response('{"error":"bad"}', { status: 500 }));
    installNetworkBreadcrumbs({ failedRequestDetails: false, maxBodyLength: 2048 }, target);
    await (target.fetch as typeof fetch)('https://shop.example.com/api/pay', { method: 'post', body: '{"cvv":"123"}' });
    const [err] = errorCrumbs();
    expect(err.message).toBe('HTTP Server Error: POST https://shop.example.com/api/pay');
    expect(err.data!.request).toBeUndefined();
    expect(err.data!.response).toBeUndefined();
  });

  it('attaches cleaned details of a failed request and leaves the app its whole response', async () => {
    const big = JSON.stringify({ error: 'declined', token: 'SECRET_R1', pad: 'x'.repeat(5000) });
    inner.mockResolvedValue(
      new Response(big, { status: 402, headers: { 'content-type': 'application/json', 'set-cookie': 'sid=SECRET_R2' } })
    );
    installNetworkBreadcrumbs({ failedRequestDetails: true, maxBodyLength: 100 }, target);
    const res = await (target.fetch as typeof fetch)('https://shop.example.com/api/pay', {
      method: 'POST',
      headers: { Authorization: 'Bearer SECRET_Q1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ card_number: '4111111111111111', amount: 10, password: 'SECRET_Q2' }),
    });
    // The app still reads all of it.
    expect(await res.text()).toBe(big);

    const [err] = errorCrumbs();
    expect(err.message).toBe('HTTP Client Error: POST https://shop.example.com/api/pay');
    expect(err.data!.request.headers).toEqual({ Authorization: '[REDACTED]', 'Content-Type': 'application/json' });
    expect(err.data!.request.body).toBe('{"card_number":"[REDACTED]","amount":10,"password":"[REDACTED]"}');
    expect(err.data!.response.headers['set-cookie']).toBe('[REDACTED]');
    expect(err.data!.response.body.endsWith('…')).toBe(true);
    expect(err.data!.response.body.length).toBe(101);
    expect(JSON.stringify(BreadcrumbService.getAll())).not.toMatch(/SECRET_|4111111111111111/);
  });

  it('reads a Request object body from a copy', async () => {
    inner.mockImplementation(async (req: Request) => {
      expect(await req.text()).toBe('user=ali&password=SECRET_P1'); // the app's request is untouched
      return new Response('no', { status: 401 });
    });
    installNetworkBreadcrumbs({ failedRequestDetails: true, maxBodyLength: 2048 }, target);
    const req = new Request('https://shop.example.com/login', {
      method: 'POST',
      body: 'user=ali&password=SECRET_P1',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    });
    await (target.fetch as typeof fetch)(req);
    const [err] = errorCrumbs();
    expect(err.data!.request.body).toBe('user=ali&password=[REDACTED]');
  });

  it('describes form data, binary and stream bodies', async () => {
    inner.mockResolvedValue(new Response('', { status: 400 }));
    installNetworkBreadcrumbs({ failedRequestDetails: true, maxBodyLength: 2048 }, target);
    const form = new FormData();
    form.append('name', 'ali');
    form.append('otp', '12345');
    form.append('avatar', new Blob([new Uint8Array([1, 2, 3])]), 'a.png');
    await (target.fetch as typeof fetch)('https://shop.example.com/a', { method: 'POST', body: form });
    await (target.fetch as typeof fetch)('https://shop.example.com/b', {
      method: 'POST',
      body: new Uint8Array([0, 0, 0, 0xff, 0xfe, 0, 0, 0]),
    });
    const [a, b] = errorCrumbs();
    expect(a.data!.request.body).toBe('name=ali&otp=[REDACTED]&avatar=[file]');
    expect(b.data!.request.body).toBe('[binary, 8 bytes]');
  });

  it('never reads an event stream', async () => {
    let pulled = 0;
    const stream = new ReadableStream({
      pull(controller) {
        pulled++;
        controller.enqueue(new TextEncoder().encode('data: x\n\n'));
      },
    });
    inner.mockResolvedValue(new Response(stream, { status: 503, headers: { 'content-type': 'text/event-stream' } }));
    installNetworkBreadcrumbs({ failedRequestDetails: true, maxBodyLength: 2048 }, target);
    const res = await (target.fetch as typeof fetch)('https://shop.example.com/events');
    const [err] = errorCrumbs();
    expect(err.data!.response.body).toBe('[stream]');
    const reader = res.body!.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toBe('data: x\n\n');
    await reader.cancel();
    expect(pulled).toBeGreaterThan(0);
  });

  it('reads only the start of an endless failed answer', async () => {
    const stream = new ReadableStream({
      pull(controller) {
        controller.enqueue(new TextEncoder().encode('y'.repeat(1000)));
      },
    });
    inner.mockResolvedValue(new Response(stream, { status: 500, headers: { 'content-type': 'text/plain' } }));
    installNetworkBreadcrumbs({ failedRequestDetails: true, maxBodyLength: 50 }, target);
    const res = await (target.fetch as typeof fetch)('https://shop.example.com/endless');
    const [err] = errorCrumbs();
    expect(err.data!.response.body).toBe(`${'y'.repeat(50)}…`);
    await res.body!.cancel();
  });

  it('records a failure and throws the same error', async () => {
    const boom = new TypeError('Failed to fetch');
    inner.mockRejectedValue(boom);
    installNetworkBreadcrumbs({ failedRequestDetails: true, maxBodyLength: 2048 }, target);
    await expect(
      (target.fetch as typeof fetch)('https://shop.example.com/x?apikey=SECRET_K', { headers: { Cookie: 'a=SECRET_C' } })
    ).rejects.toBe(boom);
    const [err] = errorCrumbs();
    expect(err.message).toBe('HTTP Request Failed: GET https://shop.example.com/x?apikey=%5BREDACTED%5D');
    expect(err.data).toMatchObject({ error: 'TypeError: Failed to fetch', request: { headers: { Cookie: '[REDACTED]' } } });
  });

  it('stores relative URLs as absolute page URLs', async () => {
    (target as any).location = { href: 'https://shop.example.com/checkout?step=1' };
    inner.mockResolvedValue(new Response('', { status: 200 }));
    installNetworkBreadcrumbs({ failedRequestDetails: false, maxBodyLength: 2048 }, target);
    await (target.fetch as typeof fetch)('/api/cart?apikey=SECRET_REL');
    expect(BreadcrumbService.getAll()[0].message).toBe('GET https://shop.example.com/api/cart?apikey=%5BREDACTED%5D → 200');
  });

  it('skips the Trace server and data: URLs', async () => {
    inner.mockResolvedValue(new Response('', { status: 500 }));
    installNetworkBreadcrumbs({ failedRequestDetails: true, maxBodyLength: 2048 }, target);
    await (target.fetch as typeof fetch)('https://trace.example.com/api/errors', { method: 'POST' });
    await (target.fetch as typeof fetch)('data:text/plain,hello');
    expect(BreadcrumbService.getAll()).toHaveLength(0);
  });

  it('attaches details while detailed capture is on, even with the option off', async () => {
    inner.mockResolvedValue(new Response('denied', { status: 403 }));
    installNetworkBreadcrumbs({ failedRequestDetails: false, maxBodyLength: 2048 }, target);
    AbrovaTraceNetwork.detailedCapture = true;
    await (target.fetch as typeof fetch)('https://shop.example.com/admin');
    AbrovaTraceNetwork.detailedCapture = false;
    const [err] = errorCrumbs();
    expect(err.data!.response.body).toBe('denied');
  });
});

describe('network breadcrumbs (XMLHttpRequest)', () => {
  class FakeXhr {
    status = 0;
    readyState = 0;
    responseType = '';
    responseText = '';
    response: any = null;
    private listeners: Record<string, Array<() => void>> = {};
    sent: any;
    opened: any[] = [];
    headers: Record<string, string> = {};
    open(...args: any[]) {
      this.opened = args;
    }
    setRequestHeader(n: string, v: string) {
      this.headers[n] = v;
    }
    send(body?: any) {
      this.sent = body;
    }
    addEventListener(name: string, fn: () => void) {
      (this.listeners[name] ||= []).push(fn);
    }
    getAllResponseHeaders() {
      return 'content-type: application/json\r\nset-cookie: sid=SECRET_X3\r\n';
    }
    fire(name: string) {
      for (const fn of this.listeners[name] || []) fn();
    }
  }

  let target: Target;
  const flush = () => new Promise((r) => setTimeout(r, 0));

  beforeEach(() => {
    BreadcrumbService.clear();
    AbrovaTraceNetwork.detailedCapture = false;
    AbrovaTraceNetwork.setTraceServerUrl('https://trace.example.com');
    target = { fetch: jest.fn(), XMLHttpRequest: FakeXhr };
  });

  afterEach(() => uninstallNetworkBreadcrumbs(target));

  it('records a failed XHR with cleaned details and calls the real methods', async () => {
    installNetworkBreadcrumbs({ failedRequestDetails: true, maxBodyLength: 2048 }, target);
    const xhr: any = new target.XMLHttpRequest();
    xhr.open('PUT', 'https://shop.example.com/profile?session=SECRET_X0');
    xhr.setRequestHeader('Authorization', 'Bearer SECRET_X1');
    xhr.send('{"national_code":"0012345678","city":"Tehran"}');
    expect(xhr.opened[0]).toBe('PUT');
    expect(xhr.headers.Authorization).toBe('Bearer SECRET_X1');
    xhr.status = 422;
    xhr.responseText = '{"error":"bad","password":"SECRET_X2"}';
    xhr.fire('loadend');
    await flush();
    const [http, err] = BreadcrumbService.getAll();
    expect(http.message).toBe('PUT https://shop.example.com/profile?session=%5BREDACTED%5D → 422');
    expect(err.data).toMatchObject({
      status_code: 422,
      request: { headers: { Authorization: '[REDACTED]' }, body: '{"national_code":"[REDACTED]","city":"Tehran"}' },
      response: { headers: { 'set-cookie': '[REDACTED]' }, body: '{"error":"bad","password":"[REDACTED]"}' },
    });
    expect(JSON.stringify(BreadcrumbService.getAll())).not.toContain('SECRET_');
  });

  it('records a network error as a failed request', async () => {
    installNetworkBreadcrumbs({ failedRequestDetails: false, maxBodyLength: 2048 }, target);
    const xhr: any = new target.XMLHttpRequest();
    xhr.open('GET', 'https://shop.example.com/x');
    xhr.send();
    xhr.fire('error');
    xhr.fire('loadend');
    await flush();
    const [err] = BreadcrumbService.getAll();
    expect(err.message).toBe('HTTP Request Failed: GET https://shop.example.com/x');
    expect(err.data!.error).toBe('Network error');
  });

  it('records a finished answer before the app\'s loadend handler runs, once', () => {
    installNetworkBreadcrumbs({ failedRequestDetails: false, maxBodyLength: 2048 }, target);
    const xhr: any = new target.XMLHttpRequest();
    xhr.open('GET', 'https://shop.example.com/list');
    xhr.send();
    xhr.status = 200;
    xhr.readyState = 4;
    xhr.fire('readystatechange');
    expect(BreadcrumbService.getAll()).toHaveLength(1);
    xhr.fire('loadend');
    expect(BreadcrumbService.getAll()).toHaveLength(1);
  });

  it('skips the Trace server', async () => {
    installNetworkBreadcrumbs({ failedRequestDetails: false, maxBodyLength: 2048 }, target);
    const xhr: any = new target.XMLHttpRequest();
    xhr.open('POST', 'https://trace.example.com/api/errors');
    xhr.send('{}');
    xhr.status = 500;
    xhr.fire('loadend');
    await flush();
    expect(BreadcrumbService.getAll()).toHaveLength(0);
  });
});

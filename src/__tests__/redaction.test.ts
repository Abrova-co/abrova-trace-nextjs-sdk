import {
  sanitizeUrl,
  redactHeaders,
  redactBody,
  bodyText,
  detailsToJson,
  redactedDetails,
  isSensitiveName,
} from '../network/redaction';
import { AbrovaTraceNetwork } from '../network/AbrovaTraceNetwork';
import { BreadcrumbService } from '../services/BreadcrumbService';

describe('sanitizeUrl', () => {
  it('hides secret query values, keeps the port and other values, drops the fragment', () => {
    expect(sanitizeUrl('https://api.example.com:8443/v1/items?page=2&token=abc&Session_Id=x#top')).toBe(
      'https://api.example.com:8443/v1/items?page=2&token=%5BREDACTED%5D&Session_Id=%5BREDACTED%5D'
    );
  });

  it('matches names that contain a secret word, case-insensitive', () => {
    const out = sanitizeUrl('https://a.example/x?X-Api-Key=1&my_password=2&authCode=3&user=ali&cookieId=4');
    expect(out).not.toMatch(/=1|=2|=3|=4/);
    expect(out).toContain('user=ali');
  });

  it('keeps URLs without a query as they are (minus fragment and user info)', () => {
    expect(sanitizeUrl('https://a.example/path')).toBe('https://a.example/path');
    expect(sanitizeUrl('https://a.example/path#frag')).toBe('https://a.example/path');
    expect(sanitizeUrl('https://user:pass@a.example/p?q=1')).toBe('https://a.example/p?q=1');
  });

  it('keeps relative URLs relative', () => {
    expect(sanitizeUrl('/login?token=abc&next=%2Fhome')).toBe('/login?token=%5BREDACTED%5D&next=%2Fhome');
    expect(sanitizeUrl('/home')).toBe('/home');
    expect(sanitizeUrl('search?q=shoes#r')).toBe('search?q=shoes');
  });

  it('never returns a secret for a URL it cannot read', () => {
    const out = sanitizeUrl('http://[bad-host/x?token=SECRET_Z');
    expect(out).not.toContain('SECRET_Z');
  });

  it('returns empty input unchanged', () => {
    expect(sanitizeUrl('')).toBe('');
  });
});

describe('redactHeaders', () => {
  it('hides secret headers and keeps access-control-* headers', () => {
    expect(
      redactHeaders({
        Authorization: 'Bearer SECRET_H1',
        Cookie: 'sid=SECRET_H2',
        'Set-Cookie': 'sid=SECRET_H3',
        'X-API-Key': 'SECRET_H4',
        'Access-Control-Allow-Headers': 'Authorization, X-API-Key',
        'Content-Type': 'application/json',
      })
    ).toEqual({
      Authorization: '[REDACTED]',
      Cookie: '[REDACTED]',
      'Set-Cookie': '[REDACTED]',
      'X-API-Key': '[REDACTED]',
      'Access-Control-Allow-Headers': 'Authorization, X-API-Key',
      'Content-Type': 'application/json',
    });
  });
});

describe('redactBody', () => {
  it('hides secret JSON fields at any depth, with the exact-match list', () => {
    const body = JSON.stringify({
      user: { email: 'a@b.c', password: 'SECRET_B1', pin: '1234', otp: '5555' },
      payment: { card_number: '5022291012345678', cvv2: '123', iban: 'x', sheba: 'y', code_melli: '0012345678' },
      shipping: 'fast',
      items: [{ access_token: 'SECRET_B2', name: 'shoe' }],
      nullable: { token: null },
    });
    const out = JSON.parse(redactBody(body)!);
    expect(out.user).toEqual({ email: 'a@b.c', password: '[REDACTED]', pin: '[REDACTED]', otp: '[REDACTED]' });
    expect(out.payment).toEqual({
      card_number: '[REDACTED]',
      cvv2: '[REDACTED]',
      iban: '[REDACTED]',
      sheba: '[REDACTED]',
      code_melli: '[REDACTED]',
    });
    expect(out.shipping).toBe('fast'); // "pin" is inside "shipping": exact match only
    expect(out.items[0]).toEqual({ access_token: '[REDACTED]', name: 'shoe' });
    expect(out.nullable).toEqual({ token: null });
  });

  it('hides form fields', () => {
    expect(redactBody('user=ali&password=SECRET_F1&national_code=123&card=4111111111111111&note=hi')).toBe(
      'user=ali&password=[REDACTED]&national_code=[REDACTED]&card=[REDACTED]&note=hi'
    );
  });

  it('hides Luhn-valid card numbers and IR IBANs in any text, not other long numbers', () => {
    const out = redactBody('paid with 4111 1111 1111 1111 at 1735689600123 from IR820540102680020817909002 ok')!;
    expect(out).toBe('paid with [REDACTED] at 1735689600123 from [REDACTED] ok');
    expect(redactBody('order 1234567890123456')).toBe('order 1234567890123456'); // fails Luhn
    expect(redactBody('{"msg":"card 5555-5555-5555-4444"}')).toBe('{"msg":"card [REDACTED]"}');
  });

  it('cuts long bodies with an ellipsis and gives null for an empty body', () => {
    expect(redactBody('a'.repeat(30), 10)).toBe('aaaaaaaaaa…');
    expect(redactBody('')).toBeNull();
    expect(redactBody(null)).toBeNull();
  });

  it('treats broken JSON as text', () => {
    expect(redactBody('{"password": "x", 4111111111111111')).toContain('[REDACTED]');
  });
});

describe('bodyText', () => {
  it('decodes UTF-8 text and describes binary data', () => {
    expect(bodyText(new TextEncoder().encode('سلام'))).toBe('سلام');
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0xff, 0xfe, 0xfd, 0, 0, 0]);
    expect(bodyText(png)).toBe('[binary, 14 bytes]');
    expect(bodyText(new Uint8Array())).toBeNull();
  });
});

describe('request details', () => {
  it('stores request/response headers and body like the other SDKs', () => {
    const details = redactedDetails({
      requestHeaders: { Authorization: 'Bearer x', Accept: 'application/json' },
      requestBody: '{"password":"p","q":1}',
      responseHeaders: {},
      responseBody: 'nope',
    });
    expect(detailsToJson(details)).toEqual({
      request: { headers: { Authorization: '[REDACTED]', Accept: 'application/json' }, body: '{"password":"[REDACTED]","q":1}' },
      response: { body: 'nope' },
    });
    expect(detailsToJson(undefined)).toEqual({});
  });

  it('isSensitiveName covers cookie and authorization', () => {
    expect(isSensitiveName('cookie')).toBe(true);
    expect(isSensitiveName('authorization')).toBe(true);
    expect(isSensitiveName('accept')).toBe(false);
  });
});

describe('AbrovaTraceNetwork.recordRequest', () => {
  beforeEach(() => BreadcrumbService.clear());

  it('adds an http breadcrumb for a good answer', () => {
    AbrovaTraceNetwork.recordRequest({ method: 'get', url: 'https://a.example/x?token=S1', statusCode: 200, durationMs: 5 });
    const all = BreadcrumbService.getAll();
    expect(all).toHaveLength(1);
    expect(all[0].type).toBe('http');
    expect(JSON.stringify(all)).not.toContain('S1');
  });

  it('adds an error breadcrumb for 4xx and 5xx', () => {
    AbrovaTraceNetwork.recordRequest({ method: 'POST', url: 'https://a.example/a', statusCode: 404, durationMs: 1 });
    AbrovaTraceNetwork.recordRequest({ method: 'POST', url: 'https://a.example/b', statusCode: 503, durationMs: 2 });
    const errors = BreadcrumbService.filterByType('error' as any);
    expect(errors.map((b) => b.message)).toEqual([
      'HTTP Client Error: POST https://a.example/a',
      'HTTP Server Error: POST https://a.example/b',
    ]);
    expect(errors[1].data).toMatchObject({ status_code: 503, duration_ms: 2, method: 'POST', url: 'https://a.example/b' });
  });

  it('adds only the http breadcrumb when error capture is off', () => {
    AbrovaTraceNetwork.recordRequest({ method: 'GET', url: 'https://a.example/', statusCode: 500, durationMs: 1, captureErrors: false });
    expect(BreadcrumbService.filterByType('error' as any)).toHaveLength(0);
  });

  it('adds a failed-request breadcrumb when there is no answer', () => {
    AbrovaTraceNetwork.recordRequest({ method: 'GET', url: 'https://a.example/', durationMs: 7, error: new TypeError('Failed to fetch') });
    const [b] = BreadcrumbService.getAll();
    expect(b.message).toBe('HTTP Request Failed: GET https://a.example/');
    expect(b.data).toMatchObject({ error: 'TypeError: Failed to fetch', duration_ms: 7 });
  });

  it('knows the Trace server by host and port', () => {
    AbrovaTraceNetwork.setTraceServerUrl('https://trace.example.com');
    expect(AbrovaTraceNetwork.isTraceServer('https://trace.example.com/api/errors')).toBe(true);
    expect(AbrovaTraceNetwork.isTraceServer('https://shop.example.com/api')).toBe(false);
    AbrovaTraceNetwork.setTraceServerUrl('http://127.0.0.1:15001');
    expect(AbrovaTraceNetwork.isTraceServer('http://127.0.0.1:15001/api/feedback')).toBe(true);
    expect(AbrovaTraceNetwork.isTraceServer('http://127.0.0.1:3000/api')).toBe(false);
  });

  it('detailsFor is on while detailed capture is on', () => {
    expect(AbrovaTraceNetwork.detailsFor(false)).toBe(false);
    AbrovaTraceNetwork.detailedCapture = true;
    expect(AbrovaTraceNetwork.detailsFor(false)).toBe(true);
    AbrovaTraceNetwork.detailedCapture = false;
  });
});

describe('redactBody on cut-off JSON', () => {
  it('still hides secret fields when the JSON is not whole', () => {
    const cut = '{"error":"declined","token":"SECRET_J1","pin":1234,"ok":true,"password":"SECRET_J2';
    const out = redactBody(cut)!;
    expect(out).toBe('{"error":"declined","token":"[REDACTED]","pin":"[REDACTED]","ok":true,"password":"[REDACTED]"');
  });
});

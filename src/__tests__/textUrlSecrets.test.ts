import { redactBody, redactHeaders, redactText } from '../network/redaction';

describe('secret query values inside text', () => {
  it('hides them in a link inside a plain-text body', () => {
    const out = redactBody('Go to https://shop.example.com/reset?user=7&token=SECRET_T1 now')!;
    expect(out).not.toContain('SECRET_T1');
    expect(out).toContain('token=[REDACTED]');
    expect(out).toContain('user=7');
  });

  it('hides them in a link inside a JSON value', () => {
    const out = redactBody(JSON.stringify({ next: 'https://api.example.com/v1?page=2&api_key=SECRET_K1' }))!;
    expect(out).not.toContain('SECRET_K1');
    expect(out).toContain('page=2');
  });

  it('hides them in error text', () => {
    const out = redactText('Could not reach https://a.example.com/x?page=3&access_token=SECRET_E1');
    expect(out).not.toContain('SECRET_E1');
    expect(out).toContain('page=3');
  });

  it('leaves ordinary text alone', () => {
    expect(redactText('a=b and c=d ok? yes=no')).toBe('a=b and c=d ok? yes=no');
  });
});

describe('more secret names', () => {
  it('hides jwt fields and headers', () => {
    expect(redactHeaders({ 'X-Jwt': 'eyJabc' })['X-Jwt']).toBe('[REDACTED]');
    expect(redactBody('{"jwt":"eyJSECRET_J1"}')).not.toContain('SECRET_J1');
  });

  it('hides a bearer token inside text', () => {
    const out = redactBody('sent header Bearer eyJSECRET_B1.part2 and failed')!;
    expect(out).not.toContain('SECRET_B1');
    expect(out).toContain('and failed');
  });

  it('hides secret query values in a header whose value is a URL', () => {
    const out = redactHeaders({ Location: 'https://a.example.com/cb?code=1&token=SECRET_L1' });
    expect(out.Location).not.toContain('SECRET_L1');
    expect(out.Location).toContain('code=1');
  });
});

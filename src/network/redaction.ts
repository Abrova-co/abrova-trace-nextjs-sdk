/**
 * Shared URL and request-data cleaning, used everywhere a URL or a request leaves the SDK
 * (breadcrumbs, performance spans, error reports, Web Vitals, crash reports).
 *
 * The rules are the same in every Abrova Trace SDK:
 *  - secret query values become `[REDACTED]`, the fragment is dropped, the port is kept;
 *  - secret headers (Authorization, Cookie, API keys, tokens) are hidden, `access-control-*` kept;
 *  - secret fields of JSON and form bodies are hidden, card numbers (Luhn) and IBANs hidden anywhere;
 *  - binary bodies are described, long bodies are cut with "…".
 */

/** Query parameter / header / field names hidden when they contain one of these (case-insensitive). */
export const SENSITIVE_PARAMS: readonly string[] = [
  'token', 'api_key', 'apikey', 'key', 'secret', 'password', 'pwd', 'auth',
  'authorization', 'access_token', 'refresh_token', 'session', 'sessionid',
  'session_id', 'credential', 'credentials', 'jwt', 'bearer',
];

/**
 * Body field names hidden when they match exactly (case-insensitive): short names that would
 * hide too much as a part of another name ("pin" is in "shipping").
 */
export const SENSITIVE_FIELD_NAMES: ReadonlySet<string> = new Set([
  'pin', 'otp', 'cvv', 'cvv2', 'pan', 'card', 'cardnumber', 'card_number',
  'iban', 'sheba', 'code_melli', 'national_code', 'nationalcode',
]);

export const REDACTED = '[REDACTED]';

/** True when `name` (a query parameter, header or field name) looks like it holds a secret. */
export function isSensitiveName(name: string): boolean {
  const lower = String(name).toLowerCase();
  return SENSITIVE_PARAMS.some((p) => lower.includes(p)) || lower.includes('cookie');
}

function isSensitiveField(name: string): boolean {
  return isSensitiveName(name) || SENSITIVE_FIELD_NAMES.has(String(name).toLowerCase());
}

const ABSOLUTE_URL = /^[a-z][a-z0-9+.-]*:\/\//i;

/**
 * `url` without the values of secret query parameters and without the fragment. Works for
 * absolute URLs (scheme, host, port and path are kept, user info is dropped) and for relative
 * ones such as `/login?token=…` (kept relative).
 */
export function sanitizeUrl(url: string): string {
  if (typeof url !== 'string' || url === '') return url;
  try {
    const hashAt = url.indexOf('#');
    const noHash = hashAt >= 0 ? url.slice(0, hashAt) : url;
    const queryAt = noHash.indexOf('?');
    const query = queryAt >= 0 ? noHash.slice(queryAt + 1) : '';

    let base: string;
    if (ABSOLUTE_URL.test(noHash)) {
      const parsed = new URL(noHash);
      base = `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
    } else {
      base = queryAt >= 0 ? noHash.slice(0, queryAt) : noHash;
    }
    if (!query) return base;

    const clean = new URLSearchParams();
    new URLSearchParams(query).forEach((value, key) => {
      clean.append(key, isSensitiveName(key) ? REDACTED : value);
    });
    const out = clean.toString();
    return out ? `${base}?${out}` : base;
  } catch {
    // Not a URL we can read: hide every query value rather than send it as it is.
    const at = url.indexOf('?');
    return at >= 0 ? `${url.slice(0, at)}?${REDACTED}` : url.split('#')[0];
  }
}

// 13 to 19 digits, optionally split by spaces or dashes: card numbers.
const CARD_NUMBER = /(?<![0-9])(?:[0-9][ -]?){12,18}[0-9](?![0-9])/g;
// IR + 24 digits: Iranian IBAN (Sheba).
const IBAN = /IR[0-9]{24}/gi;
const FORM_BODY = /^[^\s=&]+=[^&]*(&[^\s=&]+=[^&]*)*$/;

// Card numbers pass the Luhn check; timestamps and order numbers almost never do.
function luhn(candidate: string): boolean {
  const digits = candidate.replace(/[^0-9]/g, '');
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = digits.charCodeAt(digits.length - 1 - i) - 48;
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

// name=value after ? or & inside text: an error message that repeats the URL, a link in a body.
// A bearer token written out in text ("Authorization: Bearer eyJ…").
const BEARER = /Bearer\s+[A-Za-z0-9._~+/=-]+/gi;

const QUERY_PAIR = /(?<=[?&])([A-Za-z0-9_.%\-]+)=([^&\s"'#<>]*)/g;

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '));
  } catch {
    return s;
  }
}

/** Text (an error message) without card numbers, IBANs and the values of secret query parameters in URLs. */
export function redactText(text: string): string {
  return text
    .replace(CARD_NUMBER, (m) => (luhn(m) ? REDACTED : m))
    .replace(IBAN, REDACTED)
    .replace(BEARER, `Bearer ${REDACTED}`)
    .replace(QUERY_PAIR, (m, name: string) => (isSensitiveName(safeDecode(name)) ? `${name}=${REDACTED}` : m));
}

function redactJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactJson);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = isSensitiveField(k) && v !== null && v !== undefined ? REDACTED : redactJson(v);
    }
    return out;
  }
  if (typeof value === 'string') return redactText(value);
  return value;
}

// "name": value, where the value is a string (maybe cut off at the end), a number or a literal.
const JSON_FIELD = /"((?:[^"\\]|\\.)*)"(\s*:\s*)("(?:[^"\\]|\\.)*(?:"|$)|-?[0-9][^,}\]\s]*|true|false)/g;

function redactJsonLikeText(text: string): string {
  return text.replace(JSON_FIELD, (whole, name: string, colon: string) =>
    isSensitiveField(name) ? `"${name}"${colon}"${REDACTED}"` : whole
  );
}

function decodeFormName(raw: string): string {
  try {
    return decodeURIComponent(raw.replace(/\+/g, ' '));
  } catch {
    return raw;
  }
}

/** `headers` with the values of secret headers replaced by `[REDACTED]`. */
export function redactHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    out[name] =
      isSensitiveName(name) && !name.toLowerCase().startsWith('access-control-') ? REDACTED : redactText(value);
  }
  return out;
}

/**
 * `body` ready to store: secret fields of a JSON or form body hidden, card and IBAN numbers
 * hidden anywhere, shortened to `maxLength` characters. Null for an empty body.
 */
export function redactBody(body: string | null | undefined, maxLength = 2048): string | null {
  if (body === null || body === undefined || body === '') return null;
  let out: string;
  const trimmed = body.trimStart();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      out = JSON.stringify(redactJson(JSON.parse(body)));
    } catch {
      // Not whole JSON (e.g. only the start of a long answer was read): hide secret fields by pattern.
      out = redactText(redactJsonLikeText(body));
    }
  } else if (FORM_BODY.test(trimmed)) {
    out = trimmed
      .split('&')
      .map((pair) => {
        const i = pair.indexOf('=');
        const name = decodeFormName(pair.slice(0, i));
        return isSensitiveField(name) ? `${pair.slice(0, i)}=${REDACTED}` : redactText(pair);
      })
      .join('&');
  } else {
    out = redactText(body);
  }
  return out.length <= maxLength ? out : `${out.slice(0, maxLength)}…`;
}

/** Bytes as text for {@link redactBody}: UTF-8 text, or a short description for binary data. */
export function bodyText(bytes: Uint8Array | null | undefined): string | null {
  if (!bytes || bytes.length === 0) return null;
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  let bad = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 0xfffd || c === 0) bad++;
  }
  if (bad > 0 && bad * 20 > text.length) return `[binary, ${bytes.length} bytes]`;
  return text;
}

/** Headers and bodies of a failed request, already cleaned. */
export interface RequestDetails {
  requestHeaders?: Record<string, string>;
  requestBody?: string | null;
  responseHeaders?: Record<string, string>;
  responseBody?: string | null;
}

/** Cleans raw headers and bodies (hides secrets, shortens bodies to `maxBodyLength`). */
export function redactedDetails(raw: RequestDetails, maxBodyLength = 2048): RequestDetails {
  return {
    requestHeaders: raw.requestHeaders ? redactHeaders(raw.requestHeaders) : undefined,
    requestBody: redactBody(raw.requestBody, maxBodyLength),
    responseHeaders: raw.responseHeaders ? redactHeaders(raw.responseHeaders) : undefined,
    responseBody: redactBody(raw.responseBody, maxBodyLength),
  };
}

/** Details as breadcrumb data: `{request: {headers, body}, response: {headers, body}}`. */
export function detailsToJson(details?: RequestDetails): Record<string, any> {
  if (!details) return {};
  const out: Record<string, any> = {};
  const part = (headers?: Record<string, string>, body?: string | null) => {
    if (!headers && (body === null || body === undefined)) return undefined;
    const p: Record<string, any> = {};
    if (headers && Object.keys(headers).length > 0) p.headers = headers;
    if (body !== null && body !== undefined) p.body = body;
    return p;
  };
  const request = part(details.requestHeaders, details.requestBody);
  const response = part(details.responseHeaders, details.responseBody);
  if (request) out.request = request;
  if (response) out.response = response;
  return out;
}

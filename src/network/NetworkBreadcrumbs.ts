import { AbrovaTraceNetwork } from './AbrovaTraceNetwork';
import { bodyText, redactedDetails, type RequestDetails } from './redaction';

/**
 * Automatic network breadcrumbs in the browser: wraps `fetch` and `XMLHttpRequest` once.
 *
 * Every request gets an `http` breadcrumb; a 4xx/5xx answer or a failed request also gets an
 * `error` breadcrumb. With failed-request details on (or while the Console has detailed capture on
 * for this user) the error breadcrumb carries the cleaned headers and bodies of that request.
 *
 * The app's request and response are never changed: a failed answer is read from a clone, up to a
 * size limit, and event streams are never read. Requests to the Trace server are not tracked.
 */
export interface NetworkBreadcrumbOptions {
  /** Attach headers and bodies of failed requests (cleaned). */
  failedRequestDetails: boolean;
  /** Longest body kept, in characters. */
  maxBodyLength: number;
  /** Add an error breadcrumb for 4xx/5xx answers. */
  captureErrors?: boolean;
}

interface Installed {
  target: any;
  fetch?: typeof fetch;
  wrappedFetch?: typeof fetch;
  xhrProto?: any;
  open?: any;
  send?: any;
  setRequestHeader?: any;
  wrappedSend?: any;
}

const STATE = Symbol.for('abrova.trace.nextjs.network');
/** How long a failed answer may take to read before the breadcrumb is added without its body. */
const READ_TIMEOUT_MS = 1500;

let options: NetworkBreadcrumbOptions = { failedRequestDetails: false, maxBodyLength: 2048 };

/** Change the options of the installed wrappers. */
export function setNetworkBreadcrumbOptions(next: NetworkBreadcrumbOptions): void {
  options = { ...next, maxBodyLength: Math.max(0, Math.floor(next.maxBodyLength || 0)) || 2048 };
}

function now(): number {
  return typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
}

function headersToRecord(headers: any): Record<string, string> | undefined {
  if (!headers) return undefined;
  const out: Record<string, string> = {};
  try {
    if (typeof headers.forEach === 'function' && !Array.isArray(headers)) {
      headers.forEach((value: string, name: string) => {
        out[name] = String(value);
      });
    } else if (Array.isArray(headers)) {
      for (const pair of headers) if (pair && pair.length >= 2) out[String(pair[0])] = String(pair[1]);
    } else if (typeof headers === 'object') {
      for (const [k, v] of Object.entries(headers)) out[k] = String(v);
    }
  } catch {
    return undefined;
  }
  return out;
}

function parseRawHeaders(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of raw.trim().split(/[\r\n]+/)) {
    const i = line.indexOf(':');
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

function limitBytes(): number {
  // A UTF-8 character is at most 4 bytes; a little extra lets the "…" show that the body was cut.
  // At least 64 KB are read, so a JSON answer is usually whole and its secret fields are found.
  return Math.max(options.maxBodyLength * 4 + 4, 65536);
}

function withTimeout<T>(promise: Promise<T>, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    const timer = setTimeout(() => resolve(fallback), READ_TIMEOUT_MS);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(fallback);
      }
    );
  });
}

function isFile(value: unknown): boolean {
  return typeof Blob !== 'undefined' && value instanceof Blob;
}

/** A request body as text without waiting: Blobs are only described. */
function requestBodyTextNow(body: any): string | null {
  if (body === null || body === undefined) return null;
  if (typeof body === 'string') return body;
  if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) return body.toString();
  if (typeof FormData !== 'undefined' && body instanceof FormData) {
    const parts: string[] = [];
    body.forEach((value, name) => {
      parts.push(`${encodeURIComponent(name)}=${isFile(value) ? '[file]' : encodeURIComponent(String(value))}`);
    });
    return parts.join('&');
  }
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
    const bytes =
      body instanceof ArrayBuffer ? new Uint8Array(body) : new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
    const text = bodyText(bytes.subarray(0, limitBytes()));
    return text && text.startsWith('[binary,') ? `[binary, ${bytes.length} bytes]` : text;
  }
  if (typeof Blob !== 'undefined' && body instanceof Blob) return `[binary, ${body.size} bytes]`;
  if (typeof ReadableStream !== 'undefined' && body instanceof ReadableStream) return '[stream]';
  if (typeof Document !== 'undefined' && body instanceof Document) return '[document]';
  return null;
}

/** A request body as text, without reading more than the size limit (a Blob's text is read). */
async function requestBodyText(body: any): Promise<string | null> {
  if (typeof Blob !== 'undefined' && body instanceof Blob) {
    const slice = body.size > limitBytes() ? body.slice(0, limitBytes()) : body;
    const text = bodyText(new Uint8Array(await slice.arrayBuffer()));
    return text && text.startsWith('[binary,') ? `[binary, ${body.size} bytes]` : text;
  }
  return requestBodyTextNow(body);
}

/** Up to the size limit of a readable stream, then the rest is cancelled. */
async function readLimited(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  const limit = limitBytes();
  try {
    while (total < limit) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      chunks.push(value);
      total += value.length;
    }
  } finally {
    reader.cancel().catch(() => undefined);
  }
  const out = new Uint8Array(Math.min(total, limit));
  let at = 0;
  for (const chunk of chunks) {
    const take = Math.min(chunk.length, out.length - at);
    out.set(chunk.subarray(0, take), at);
    at += take;
    if (at >= out.length) break;
  }
  return out;
}

/** The body of a failed answer, read from a clone (the app's response is left untouched). */
async function responseBodyText(response: Response): Promise<string | null> {
  const type = (response.headers && response.headers.get && response.headers.get('content-type')) || '';
  if (/text\/event-stream/i.test(type)) return '[stream]';
  let copy: Response;
  try {
    copy = response.clone();
  } catch {
    return null; // already read by someone else
  }
  if (!copy.body) return null;
  const bytes = await readLimited(copy.body);
  return bodyText(bytes);
}

/** `url` made absolute against the page, like the other SDKs store it. */
function absolute(url: string, win: any): string {
  try {
    const base = win && win.location && win.location.href;
    return base ? new URL(url, base).href : url;
  } catch {
    return url;
  }
}

/** Not the Trace server, and not an in-page data: or blob: URL. */
function isTracked(url: string): boolean {
  return !/^(data|blob):/i.test(url) && !AbrovaTraceNetwork.isTraceServer(url);
}

function wantDetails(): boolean {
  return AbrovaTraceNetwork.detailsFor(options.failedRequestDetails);
}

function wrapFetch(original: typeof fetch, target: any): typeof fetch {
  const wrapped = async function abrovaTraceFetch(input: any, init?: any): Promise<Response> {
    let url: string;
    let method: string;
    const isRequest = typeof Request !== 'undefined' && input instanceof Request;
    try {
      url = absolute(isRequest ? input.url : input instanceof URL ? input.href : String(input), target);
      method = String((init && init.method) || (isRequest ? input.method : 'GET')).toUpperCase();
    } catch {
      return original.call(target, input, init);
    }
    if (!isTracked(url)) return original.call(target, input, init);

    // A Request's body can be read only once: keep a copy now in case the request fails.
    let requestCopy: Request | null = null;
    if (wantDetails() && isRequest && !(init && 'body' in init) && input.body) {
      try {
        requestCopy = input.clone();
      } catch {
        requestCopy = null;
      }
    }

    const details = async (response?: Response): Promise<RequestDetails | undefined> => {
      if (!wantDetails()) return undefined;
      const work = (async () => {
        const requestHeaders = headersToRecord((init && init.headers) || (isRequest ? input.headers : undefined));
        let requestBody: string | null = null;
        if (init && 'body' in init) requestBody = await requestBodyText(init.body);
        else if (requestCopy && requestCopy.body) requestBody = bodyText(await readLimited(requestCopy.body));
        const raw: RequestDetails = { requestHeaders, requestBody };
        if (response) {
          raw.responseHeaders = headersToRecord(response.headers);
          raw.responseBody = await responseBodyText(response);
        }
        return redactedDetails(raw, options.maxBodyLength);
      })();
      return withTimeout(work, undefined);
    };

    const start = now();
    let response: Response;
    try {
      response = await original.call(target, input, init);
    } catch (error) {
      const durationMs = Math.round(now() - start);
      try {
        AbrovaTraceNetwork.recordRequest({ method, url, durationMs, error, details: await details() });
      } catch {
        /* never break the app's request */
      }
      throw error;
    }
    try {
      const durationMs = Math.round(now() - start);
      const failed = response.status >= 400;
      AbrovaTraceNetwork.recordRequest({
        method,
        url,
        statusCode: response.status,
        durationMs,
        captureErrors: options.captureErrors !== false,
        details: failed && options.captureErrors !== false ? await details(response) : undefined,
      });
    } catch {
      /* never break the app's request */
    }
    return response;
  };
  return wrapped as typeof fetch;
}

function wrapXhr(proto: any, installed: Installed): void {
  const open = proto.open;
  const send = proto.send;
  const setRequestHeader = proto.setRequestHeader;
  installed.xhrProto = proto;
  installed.open = open;
  installed.send = send;
  installed.setRequestHeader = setRequestHeader;
  const KEY = '__abrovaTrace';

  proto.open = function (this: any, method: string, url: string | URL, ...rest: any[]) {
    try {
      this[KEY] = { method: String(method || 'GET').toUpperCase(), url: absolute(url instanceof URL ? url.href : String(url), installed.target), headers: {} };
    } catch {
      /* ignore */
    }
    return open.call(this, method, url, ...rest);
  };

  proto.setRequestHeader = function (this: any, name: string, value: string) {
    try {
      if (this[KEY]) this[KEY].headers[name] = String(value);
    } catch {
      /* ignore */
    }
    return setRequestHeader.call(this, name, value);
  };

  proto.send = function (this: any, body?: any) {
    const info = this[KEY];
    if (info && isTracked(info.url)) {
      const start = now();
      const xhr = this;
      let reason: string | null = null;
      let recorded = false;
      const record = () => {
        if (recorded) return;
        recorded = true;
        try {
          const durationMs = Math.round(now() - start);
          const status: number = xhr.status;
          const failed = status === 0 || status >= 400;
          let details: RequestDetails | undefined;
          if (failed && wantDetails()) {
            const raw: RequestDetails = { requestHeaders: info.headers, requestBody: requestBodyTextNow(body) };
            if (status !== 0) {
              raw.responseHeaders = parseRawHeaders(xhr.getAllResponseHeaders() || '');
              raw.responseBody = xhrResponseText(xhr);
            }
            details = redactedDetails(raw, options.maxBodyLength);
          }
          if (status === 0) {
            AbrovaTraceNetwork.recordRequest({ method: info.method, url: info.url, durationMs, error: reason || 'Network error', details });
          } else {
            AbrovaTraceNetwork.recordRequest({
              method: info.method,
              url: info.url,
              statusCode: status,
              durationMs,
              captureErrors: options.captureErrors !== false,
              details,
            });
          }
        } catch {
          /* never break the app's request */
        }
      };
      const onFail = (name: string) => () => {
        reason = name;
      };
      try {
        xhr.addEventListener('error', onFail('Network error'));
        xhr.addEventListener('abort', onFail('Request aborted'));
        xhr.addEventListener('timeout', onFail('Request timed out'));
        // An answer is recorded as soon as it is complete, before the app's load/loadend handlers run;
        // a request without an answer is recorded at loadend, when the reason is known.
        xhr.addEventListener('readystatechange', () => {
          if (xhr.readyState === 4 && xhr.status !== 0) record();
        });
        xhr.addEventListener('loadend', record);
      } catch {
        /* ignore */
      }
    }
    return send.call(this, body);
  };
  installed.wrappedSend = proto.send;
}

function xhrResponseText(xhr: any): string | null {
  try {
    const type = xhr.responseType;
    if (type === '' || type === 'text') {
      const text: string = xhr.responseText || '';
      return text.length > limitBytes() ? text.slice(0, limitBytes()) : text;
    }
    if (type === 'json') return xhr.response == null ? null : JSON.stringify(xhr.response);
    if (type === 'arraybuffer' && xhr.response) {
      const bytes = new Uint8Array(xhr.response);
      const text = bodyText(bytes.subarray(0, limitBytes()));
      return text && text.startsWith('[binary,') ? `[binary, ${bytes.length} bytes]` : text;
    }
    if (type === 'blob' && xhr.response) return `[binary, ${xhr.response.size} bytes]`;
  } catch {
    /* ignore */
  }
  return null;
}

/**
 * Wraps `fetch` and `XMLHttpRequest` of `target` (the browser window) once. Calling it again only
 * changes the options.
 */
export function installNetworkBreadcrumbs(next: NetworkBreadcrumbOptions, target?: any): void {
  setNetworkBreadcrumbOptions(next);
  const win = target ?? (typeof window !== 'undefined' ? window : undefined);
  if (!win) return;
  if (win[STATE]) return;
  const installed: Installed = { target: win };
  if (typeof win.fetch === 'function') {
    installed.fetch = win.fetch;
    installed.wrappedFetch = wrapFetch(win.fetch, win);
    win.fetch = installed.wrappedFetch;
  }
  const Xhr = win.XMLHttpRequest;
  if (Xhr && Xhr.prototype && typeof Xhr.prototype.send === 'function') wrapXhr(Xhr.prototype, installed);
  win[STATE] = installed;
}

/** Puts back the original `fetch` and `XMLHttpRequest` methods (when nothing wrapped them after us). */
export function uninstallNetworkBreadcrumbs(target?: any): void {
  const win = target ?? (typeof window !== 'undefined' ? window : undefined);
  const installed: Installed | undefined = win && win[STATE];
  if (!installed) return;
  if (installed.fetch && win.fetch === installed.wrappedFetch) win.fetch = installed.fetch;
  if (installed.xhrProto && installed.xhrProto.send === installed.wrappedSend) {
    installed.xhrProto.open = installed.open;
    installed.xhrProto.send = installed.send;
    installed.xhrProto.setRequestHeader = installed.setRequestHeader;
  }
  delete win[STATE];
}

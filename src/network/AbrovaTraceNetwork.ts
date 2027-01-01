import { BreadcrumbService } from '../services/BreadcrumbService';
import {
  sanitizeUrl,
  redactHeaders,
  redactBody,
  bodyText,
  detailsToJson,
  type RequestDetails,
  redactText,
} from './redaction';

export * from './redaction';

/**
 * Shared state of the network integrations.
 */
export class AbrovaTraceNetwork {
  /**
   * True while the Console has switched on detailed capture for this user: failed requests then
   * carry their details even when failedRequestDetails is off.
   */
  static detailedCapture = false;

  private static traceServer: { host: string; port: string } | null = null;

  /** Whether a client configured with `own` should attach failed-request details now. */
  static detailsFor(own: boolean): boolean {
    return own || AbrovaTraceNetwork.detailedCapture;
  }

  /** The Trace server the SDK sends to; requests to it are never tracked. */
  static setTraceServerUrl(url: string): void {
    try {
      const parsed = new URL(url);
      if (parsed.host) AbrovaTraceNetwork.traceServer = { host: parsed.hostname, port: parsed.port };
    } catch {
      /* keep the previous value */
    }
  }

  /** True for requests to the Trace server itself (same host, and same port when one is set). */
  static isTraceServer(url: string): boolean {
    const server = AbrovaTraceNetwork.traceServer;
    if (!server) return false;
    try {
      const base = typeof window !== 'undefined' && window.location ? window.location.href : undefined;
      const parsed = new URL(url, base);
      return parsed.hostname === server.host && (!server.port || parsed.port === server.port);
    } catch {
      return false;
    }
  }

  static sanitizeUrl = sanitizeUrl;
  static redactHeaders = redactHeaders;
  static redactBody = redactBody;
  static bodyText = bodyText;

  /**
   * Records a finished request as breadcrumbs: one `http` breadcrumb when there is a status,
   * plus an `error` breadcrumb for a 4xx/5xx status (when `captureErrors`) or a failure
   * without an answer (`error`).
   */
  static recordRequest(options: {
    method: string;
    url: string;
    statusCode?: number;
    durationMs: number;
    error?: unknown;
    captureErrors?: boolean;
    details?: RequestDetails;
  }): void {
    const { statusCode, durationMs, error, captureErrors = true, details } = options;
    const clean = sanitizeUrl(options.url);
    const upper = String(options.method || 'GET').toUpperCase();
    const extra = detailsToJson(details);

    if (statusCode !== undefined && statusCode !== null) {
      BreadcrumbService.addHttp(upper, clean, statusCode, { duration_ms: durationMs });
      if (statusCode >= 400 && captureErrors) {
        const kind = statusCode >= 500 ? 'Server Error' : 'Client Error';
        BreadcrumbService.addError(`HTTP ${kind}: ${upper} ${clean}`, {
          status_code: statusCode,
          duration_ms: durationMs,
          method: upper,
          url: clean,
          ...extra,
        });
      }
      return;
    }

    if (error !== undefined && error !== null) {
      BreadcrumbService.addError(`HTTP Request Failed: ${upper} ${clean}`, {
        error: redactText(error instanceof Error ? `${error.name}: ${error.message}` : String(error)),
        duration_ms: durationMs,
        method: upper,
        url: clean,
        ...extra,
      });
    }
  }
}

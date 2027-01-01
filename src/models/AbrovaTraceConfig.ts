/**
 * Configuration options for AbrovaTrace SDK
 */
export interface AbrovaTraceConfig {
  /**
   * API Key from Abrova Console
   * Format: ab_live_xxx or ab_test_xxx
   */
  apiKey: string;

  /**
   * Environment name (e.g., 'production', 'staging', 'development')
   * @default 'production'
   */
  environment?: string;

  /**
   * Release version of your application
   * @default undefined
   */
  release?: string;

  /**
   * Whether to automatically capture uncaught errors
   * @default true
   */
  captureUncaughtErrors?: boolean;

  /**
   * Enable or disable the SDK
   * @default true
   */
  enabled?: boolean;

  /**
   * Enable debug logging to console
   * @default false
   */
  debug?: boolean;

  /**
   * HTTP timeout in seconds
   * @default 10
   */
  timeout?: number;

  /**
   * Maximum number of breadcrumbs to keep in memory
   * @default 20
   */
  maxBreadcrumbs?: number;

  /**
   * Sample rate for error reporting (0.0 to 1.0)
   * 1.0 = 100% of errors reported
   * @default 1.0
   */
  sampleRate?: number;

  /**
   * Custom tags to attach to all events
   */
  tags?: Record<string, string>;

  /**
   * Enable server-side error tracking (Next.js API routes, server components)
   * @default true
   */
  enableServerSide?: boolean;

  /**
   * Enable client-side error tracking (browser errors)
   * @default true
   */
  enableClientSide?: boolean;

  /**
   * Enable crash detection (tab crashes, page unresponsiveness)
   * @default true
   */
  enableCrashDetection?: boolean;

  /**
   * Release health: report browser sessions so the console shows crash-free
   * sessions and users per release. Browser only; sessions are free.
   * @default true
   */
  enableReleaseHealth?: boolean;

  /**
   * Callback function called before sending an error
   * Return false to prevent sending
   */
  beforeSend?: (error: AbrovaTraceError) => AbrovaTraceError | null | false;

  /**
   * List of error messages to ignore (regex patterns)
   */
  ignoreErrors?: (string | RegExp)[];

  /**
   * List of URLs to ignore errors from
   */
  ignoreUrls?: (string | RegExp)[];

  /**
   * Custom API URL for self-hosted AbrovaTrace instances
   * @default 'https://trace.abrova.ir'
   * @example 'https://my-server.com'
   */
  apiUrl?: string;

  /**
   * Browser: add a breadcrumb for every `fetch` and `XMLHttpRequest` request, and an error
   * breadcrumb for 4xx/5xx answers and failed requests. URLs are stored without secret query
   * values. Requests to Trace itself are not tracked.
   * @default true
   */
  networkBreadcrumbs?: boolean;

  /**
   * Browser: attach the headers and bodies of failed requests (4xx/5xx or no answer) to their
   * error breadcrumb. Secrets are hidden before anything is stored: Authorization, Cookie and
   * API-key headers, password/token/card fields of JSON and form bodies, card numbers and IBANs.
   * The answer is read from a copy; the app's response is never changed.
   * @default false
   */
  failedRequestDetails?: boolean;

  /**
   * Longest request or response body kept with failedRequestDetails, in characters.
   * @default 2048
   */
  maxBodyLength?: number;

  /**
   * Browser: let the Console switch on detailed capture for a user (set with setUserId) for a
   * while. While it is on, failed requests carry their details, at least 100 breadcrumbs are kept,
   * and reports get the tag `detailed_capture=true`.
   * @default true
   */
  remoteCapture?: boolean;
}

/**
 * Error data structure sent to AbrovaTrace API
 */
export interface AbrovaTraceError {
  /** A random id of this event: a bug report sent after it is linked to it. */
  event_id?: string;
  message: string;
  stack_trace?: string;
  platform: string;
  environment?: string;
  release_version?: string;
  timestamp: string;
  breadcrumbs?: Breadcrumb[];
  extra?: Record<string, any>;
  tags?: Record<string, string>;
  user_id?: string;
  session_id?: string;
  level?: 'fatal' | 'error' | 'warning' | 'info' | 'debug';
  url?: string;
  /** Browser UA (browser) or SDK UA (server); filled in when sending. */
  user_agent?: string;
  /**
   * The issue type in the Console: crash, freeze, error or warning. Filled in when sending, from the report
   * (a `warning` level gives `warning`); set it in `beforeSend` to choose it yourself.
   */
  kind?: 'crash' | 'freeze' | 'error' | 'warning';
}

/**
 * Message/log data structure
 */
export interface AbrovaTraceMessage {
  message: string;
  level: MessageLevel | 'info' | 'warning' | 'error' | 'debug';
  platform: string;
  environment?: string;
  release?: string;
  timestamp: string;
  user_id?: string;
  session_id?: string;
  extra?: Record<string, any>;
  tags?: Record<string, string>;
  breadcrumbs?: Breadcrumb[];
}

/**
 * Log/message severity levels
 */
export enum MessageLevel {
  Debug = 'debug',
  Info = 'info',
  Warning = 'warning',
  Error = 'error',
}

/**
 * Breadcrumb - user action tracking
 */
export interface Breadcrumb {
  message: string;
  type: BreadcrumbType;
  timestamp: string;
  data?: Record<string, any>;
  level?: 'debug' | 'info' | 'warning' | 'error';
}

/**
 * Breadcrumb types
 */
export enum BreadcrumbType {
  Navigation = 'navigation',
  User = 'user',
  Http = 'http',
  State = 'state',
  Error = 'error',
  Info = 'info',
  Console = 'console',
  Query = 'query',
}

/**
 * Platform detection result
 */
export interface PlatformInfo {
  platform: string;
  userAgent?: string;
  isServer: boolean;
  isBrowser: boolean;
  browser?: string;
  os?: string;
  device?: string;
}

/**
 * Internal SDK options with defaults applied
 */
export interface NormalizedConfig extends Required<Omit<AbrovaTraceConfig, 'beforeSend' | 'ignoreErrors' | 'ignoreUrls' | 'tags'>> {
  beforeSend?: AbrovaTraceConfig['beforeSend'];
  ignoreErrors: (string | RegExp)[];
  ignoreUrls: (string | RegExp)[];
  tags: Record<string, string>;
  apiUrl: string;
}

import type {
  AbrovaTraceConfig,
  AbrovaTraceError,
  AbrovaTraceMessage,
  MessageLevel,
  NormalizedConfig,
} from './models';
import { BreadcrumbService } from './services/BreadcrumbService';
import { CrashDetector } from './services/CrashDetector';
import { ReleaseHealth } from './services/ReleaseHealth';
import { RateLimiter } from './utils/rateLimiter';
import {
  getPlatformString,
  isBrowser,
  isServer,
  getRequestHeaders,
  withSdkContext,
  getClientInfo,
  getReportUserAgent,
  SDK_VERSION,
} from './utils/platform';
import { issueKind } from './utils/issueKind';
import { RouterIntegration } from './utils/routerIntegration';
import { WebVitalsTracker } from './performance/WebVitalsTracker';
import { PerformanceClient, createPerformanceFetch } from './performance/PerformanceClient';
import type { PerformanceSpan } from './performance/PerformanceSpan';
import { ABROVATRACE_API_URL, DEFAULT_EMULATOR_PORT, DEMO_KEY_WITHOUT_EMULATOR, emulatorBaseUrl, isDemoKey } from './constants';
import { sanitizeUrl } from './network/redaction';
import { AbrovaTraceNetwork } from './network/AbrovaTraceNetwork';
import { installNetworkBreadcrumbs, uninstallNetworkBreadcrumbs } from './network/NetworkBreadcrumbs';
import { RemoteCapture } from './services/RemoteCapture';
import { showFeedbackDialog, type FeedbackDialogOptions, type FeedbackInput } from './feedback/FeedbackDialog';

const INSTANCE_KEY = Symbol.for('abrova.trace.nextjs.instance');

/**
 * AbrovaTrace SDK for Next.js
 * Comprehensive error tracking, crash detection, and breadcrumbs
 */
export class AbrovaTrace {
  // The instance lives on globalThis, not on the class: the package ships two
  // bundles (the main entry and "/react") and each has its own copy of this
  // class. Both must see the instance created by init().
  private static get instance(): AbrovaTrace | null {
    return (globalThis as any)[INSTANCE_KEY] ?? null;
  }
  private static set instance(value: AbrovaTrace | null) {
    (globalThis as any)[INSTANCE_KEY] = value;
  }
  private config: NormalizedConfig;
  private userId?: string;
  private sessionId: string;
  private extras: Record<string, any> = {};
  private tags: Record<string, string> = {};
  private isInitialized = false;
  private webVitalsTracker: WebVitalsTracker | null = null;
  private performanceClient: PerformanceClient | null = null;
  private logService: import('./logging').LogService | null = null;
  private logServiceInitPromise: Promise<void> | null = null;
  private releaseHealth: ReleaseHealth | null = null;
  private remoteCapture: RemoteCapture | null = null;
  private _lastEventId: string | null = null;

  /** Base URL of the local Abrova Emulator, set by useEmulator() before init. */
  private static emulatorUrl: string | null = null;

  /** Default port of the Trace part of the Abrova Emulator. */
  static readonly DEFAULT_EMULATOR_PORT = DEFAULT_EMULATOR_PORT;

  private constructor(config: AbrovaTraceConfig) {
    this.config = this.normalizeConfig(config);
    this.sessionId = this.generateSessionId();
    this.tags = { ...(config.tags || {}) };
  }

  /**
   * Generate a random session ID (16 hex bytes, matching Flutter SDK)
   */
  private generateSessionId(): string {
    return AbrovaTrace.randomHex(16);
  }

  private static randomHex(size: number): string {
    const bytes = new Uint8Array(size);
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < size; i++) {
        bytes[i] = Math.floor(Math.random() * 256);
      }
    }
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }

  /**
   * Initialize AbrovaTrace SDK
   */
  static init(config: AbrovaTraceConfig): AbrovaTrace {
    if (AbrovaTrace.instance) {
      console.warn('[AbrovaTrace] SDK already initialized');
      return AbrovaTrace.instance;
    }

    // Demo keys are for the local emulator only: refuse them here, before any request.
    if (isDemoKey(config?.apiKey) && !AbrovaTrace.emulatorUrl) {
      throw new Error(DEMO_KEY_WITHOUT_EMULATOR);
    }

    AbrovaTrace.instance = new AbrovaTrace(config);
    AbrovaTrace.instance.setup();

    return AbrovaTrace.instance;
  }

  /**
   * Send everything to the local Abrova Emulator instead of Abrova Trace, for development and tests.
   * Call it before init(), e.g. only in development builds. Plain http and demo keys (ab_demo_…)
   * are allowed only in this mode.
   *
   * @param host e.g. '127.0.0.1', 'localhost' or a LAN IP (a leading 'http://' is ignored)
   * @param port the emulator's Trace port, 9504 by default
   */
  static useEmulator(host: string, port: number = DEFAULT_EMULATOR_PORT): void {
    if (AbrovaTrace.instance) {
      throw new Error('useEmulator must be called before any other call');
    }
    AbrovaTrace.emulatorUrl = emulatorBaseUrl(host, port);
  }

  /**
   * Get SDK instance
   */
  static getInstance(): AbrovaTrace | null {
    return AbrovaTrace.instance;
  }

  /**
   * Setup SDK - configure error handlers and crash detection
   */
  private setup(): void {
    if (this.isInitialized) return;

    if (AbrovaTrace.emulatorUrl) {
      console.warn(`[AbrovaTrace] Using the local Abrova Emulator at ${AbrovaTrace.emulatorUrl} (development only).`);
    }
    // Stored crash markers and unsent sessions are kept apart per target, so nothing saved
    // while using the emulator is ever sent to Abrova Trace, and the other way round.
    CrashDetector.setStorageScope(AbrovaTrace.emulatorUrl ? 'emulator' : '');

    if (this.config.debug) {
      console.log('[AbrovaTrace] Initializing SDK...', {
        // Only the key type (e.g. ab_live_…): debug output can end up in shared screenshots or logs.
        apiKey: /^[a-z]+_[a-z]+_/.test(this.config.apiKey) ? this.config.apiKey.replace(/^([a-z]+_[a-z]+_).*$/s, '$1…') : `${this.config.apiKey.slice(0, 3)}…`,
        environment: this.config.environment,
        platform: getPlatformString(),
      });
    }

    // Set max breadcrumbs
    BreadcrumbService.setMaxBreadcrumbs(this.config.maxBreadcrumbs);

    // Setup error handlers
    if (this.config.captureUncaughtErrors) {
      this.setupErrorHandlers();
    }

    // Setup crash detection
    if (this.config.enableCrashDetection && isBrowser()) {
      this.setupCrashDetection();
    }

    // Release health: sessions and crash-free sessions per release (browser only)
    this.setupReleaseHealth();

    // Requests to Trace itself are never tracked.
    AbrovaTraceNetwork.setTraceServerUrl(this.config.apiUrl);

    // Network breadcrumbs (browser only)
    if (isBrowser() && this.config.enabled && this.config.enableClientSide && this.config.networkBreadcrumbs) {
      installNetworkBreadcrumbs({
        failedRequestDetails: this.config.failedRequestDetails,
        maxBodyLength: this.config.maxBodyLength,
      });
    }

    // Detailed capture from the Console (browser only: on a server one SDK serves many users)
    this.startRemoteCapture();

    this.isInitialized = true;

    if (this.config.debug) {
      console.log('[AbrovaTrace] SDK initialized successfully');
    }
  }

  /**
   * Setup error handlers for browser and server
   */
  private setupErrorHandlers(): void {
    if (isBrowser() && this.config.enableClientSide) {
      // Browser error handler
      window.addEventListener('error', (event) => {
        this.handleBrowserError(event);
      });

      // Unhandled promise rejection handler
      window.addEventListener('unhandledrejection', (event) => {
        this.handleUnhandledRejection(event);
      });

      // Console error capture (optional)
      this.interceptConsoleErrors();
    }

    if (isServer() && this.config.enableServerSide) {
      // Node.js uncaught exception handler
      process.on('uncaughtException', (error) => {
        this.captureException(error, undefined, { error_type: 'uncaught_exception' });
      });

      // Node.js unhandled promise rejection
      process.on('unhandledRejection', (reason) => {
        const error = reason instanceof Error ? reason : new Error(String(reason));
        this.captureException(error, undefined, { error_type: 'unhandled_rejection' });
      });
    }
  }

  /**
   * Release health, in the browser only (server and edge code never send sessions).
   * Crashes come from the error handlers below and from the React ErrorBoundary.
   */
  private setupReleaseHealth(): void {
    if (!isBrowser() || !this.config.enabled || !this.config.enableReleaseHealth || !this.config.enableClientSide) return;
    try {
      this.releaseHealth = new ReleaseHealth({
        apiUrl: this.config.apiUrl,
        apiKey: this.config.apiKey,
        platform: getPlatformString(),
        environment: this.config.environment,
        release: this.config.release,
        storageScope: AbrovaTrace.emulatorUrl ? 'emulator' : undefined,
        userId: () => this.userId,
        timeoutMs: this.config.timeout * 1000,
        debug: this.config.debug,
      });
      this.releaseHealth.start();
      // Without the SDK's own handlers, still listen for crashes.
      if (!this.config.captureUncaughtErrors) {
        window.addEventListener('error', (event) => this.releaseHealthError(event));
        window.addEventListener('unhandledrejection', (event) => this.releaseHealthRejection(event));
      }
    } catch (err) {
      this.releaseHealth = null;
      if (this.config.debug) console.log('[AbrovaTrace] Release health not started:', err);
    }
  }

  /** An uncaught browser error: the session crashed if the error is the app's (see isAppError). */
  private releaseHealthError(event: ErrorEvent): void {
    if (!this.releaseHealth) return;
    const stack = event?.error && typeof event.error.stack === 'string' ? event.error.stack : undefined;
    if (this.shouldIgnoreError(String(event?.message ?? ''), stack)) return;
    this.releaseHealth.onErrorEvent(event);
  }

  private releaseHealthRejection(event: PromiseRejectionEvent): void {
    if (!this.releaseHealth) return;
    const reason = event?.reason;
    const message = reason instanceof Error ? reason.message : String(reason);
    if (this.shouldIgnoreError(message, reason instanceof Error ? reason.stack : undefined)) return;
    this.releaseHealth.onRejection(reason);
  }

  /**
   * A render crash caught by the SDK's ErrorBoundary: the current session crashed.
   * @internal
   */
  markSessionCrashed(): void {
    try {
      this.releaseHealth?.markCrashed();
    } catch {
      // never into the app
    }
  }

  /**
   * Setup crash detection
   */
  private async setupCrashDetection(): Promise<void> {
    CrashDetector.enable();

    // Check for previous crash
    if (CrashDetector.didCrashLastSession()) {
      const crashReport = CrashDetector.getCrashReport();
      if (crashReport) {
        await this.reportCrash(crashReport);
        CrashDetector.clearCrashMarker();
      }
    }

    // Mark app start
    CrashDetector.markAppStart();
  }

  /**
   * Handle browser errors
   */
  private handleBrowserError(event: ErrorEvent): void {
    this.releaseHealthError(event);
    const { message, filename, lineno, colno, error } = event;

    // Build stack trace
    let stackTrace = '';
    if (error && error.stack) {
      stackTrace = error.stack;
    } else if (filename) {
      stackTrace = `Error\n    at ${filename}:${lineno}:${colno}`;
    }

    const extra: Record<string, any> = {
      ...this.extras,
      filename,
      lineno,
      colno,
      error_type: 'javascript_error',
      url: window.location.href,
    };

    // Add navigation context
    const navContext = RouterIntegration.getNavigationContext();
    Object.assign(extra, navContext);

    this.captureError(message, stackTrace, extra, 'error');
  }

  /**
   * Handle unhandled promise rejections
   */
  private handleUnhandledRejection(event: PromiseRejectionEvent): void {
    this.releaseHealthRejection(event);
    const reason = event.reason;
    const message = reason instanceof Error ? reason.message : String(reason);
    const stackTrace = reason instanceof Error ? reason.stack : undefined;

    const extra: Record<string, any> = {
      ...this.extras,
      error_type: 'unhandled_rejection',
      url: isBrowser() ? window.location.href : undefined,
    };

    // Add navigation context
    if (isBrowser()) {
      const navContext = RouterIntegration.getNavigationContext();
      Object.assign(extra, navContext);
    }

    this.captureError(message, stackTrace, extra, 'error');
  }

  /**
   * Intercept console errors
   */
  private interceptConsoleErrors(): void {
    const originalError = console.error;
    console.error = (...args: any[]) => {
      // Add console breadcrumb
      BreadcrumbService.addConsole('error', args.map(String).join(' '));

      // Call original
      originalError.apply(console, args);
    };

    const originalWarn = console.warn;
    console.warn = (...args: any[]) => {
      BreadcrumbService.addConsole('warn', args.map(String).join(' '));
      originalWarn.apply(console, args);
    };
  }

  /**
   * Capture exception manually
   */
  captureException(
    error: Error | string,
    message?: string,
    extra?: Record<string, any>,
    level: 'fatal' | 'error' | 'warning' = 'error',
    callback?: (success: boolean) => void
  ): void {
    const errorMessage = message || (error instanceof Error ? error.message : String(error));
    const stackTrace = error instanceof Error ? error.stack : undefined;

    const extraData = { ...this.extras, ...extra };

    // Add navigation context if in browser
    if (isBrowser()) {
      const navContext = RouterIntegration.getNavigationContext();
      Object.assign(extraData, navContext);
    }

    this.captureError(errorMessage, stackTrace, extraData, level, callback);
  }

  /**
   * Capture message/log
   */
  async captureMessage(
    message: string,
    level: MessageLevel | 'info' | 'warning' | 'error' | 'debug' = 'info',
    extra?: Record<string, any>,
    callback?: (success: boolean) => void
  ): Promise<void> {
    if (!this.config.enabled) {
      callback?.(false);
      return;
    }

    // Sample rate check
    if (Math.random() > this.config.sampleRate) {
      callback?.(false);
      return;
    }

    const messageData: AbrovaTraceMessage = {
      message,
      level,
      platform: getPlatformString(),
      environment: this.config.environment,
      release: this.config.release,
      timestamp: new Date().toISOString(),
      user_id: this.userId,
      session_id: this.getSessionId(),
      extra: { ...this.extras, ...extra },
      tags: this.tags,
      breadcrumbs: BreadcrumbService.toJSON(),
    };

    await this.sendMessage(messageData, callback);
  }

  /**
   * Internal error capture
   */
  private captureError(
    message: string,
    stackTrace?: string,
    extra?: Record<string, any>,
    level: 'fatal' | 'error' | 'warning' | 'info' | 'debug' = 'error',
    callback?: (success: boolean) => void
  ): void {
    if (!this.config.enabled) {
      callback?.(false);
      return;
    }

    // Sample rate check
    if (Math.random() > this.config.sampleRate) {
      callback?.(false);
      return;
    }

    // Ignore errors check
    if (this.shouldIgnoreError(message, stackTrace)) {
      callback?.(false);
      return;
    }

    // Rate limiting
    const errorKey = RateLimiter.generateErrorKey(message, stackTrace);
    if (!RateLimiter.shouldSendError(errorKey)) {
      if (this.config.debug) {
        console.log('[AbrovaTrace] Error rate limited:', message);
      }
      callback?.(false);
      return;
    }

    // Extract url from extra to root level (backend expects it at root)
    let url: string | undefined;
    let cleanExtra = extra ? { ...extra } : undefined;
    if (cleanExtra?.url) {
      url = typeof cleanExtra.url === 'string' ? sanitizeUrl(cleanExtra.url) : cleanExtra.url;
      delete cleanExtra.url;
    }

    const eventId = AbrovaTrace.randomHex(16);
    this._lastEventId = eventId;

    const errorData: AbrovaTraceError = {
      event_id: eventId,
      message,
      stack_trace: stackTrace,
      platform: getPlatformString(),
      environment: this.config.environment,
      release_version: this.config.release,
      timestamp: new Date().toISOString(),
      user_id: this.userId,
      session_id: this.getSessionId(),
      extra: cleanExtra,
      tags: { ...this.tags },
      level,
      url,
    };

    // Extract breadcrumbs to root level (matching Flutter SDK behavior)
    const breadcrumbs = BreadcrumbService.toJSON();
    errorData.breadcrumbs = breadcrumbs;

    // beforeSend hook
    if (this.config.beforeSend) {
      const result = this.config.beforeSend(errorData);
      if (result === false || result === null) {
        if (this.config.debug) {
          console.log('[AbrovaTrace] Error filtered by beforeSend:', message);
        }
        callback?.(false);
        return;
      }
      // Use modified error data
      this.sendError(result, callback);
    } else {
      this.sendError(errorData, callback);
    }
  }

  /**
   * Check if error should be ignored
   */
  private shouldIgnoreError(message: string, stackTrace?: string): boolean {
    // Check ignore patterns
    for (const pattern of this.config.ignoreErrors) {
      if (pattern instanceof RegExp) {
        if (pattern.test(message)) return true;
      } else if (message.includes(pattern)) {
        return true;
      }
    }

    // Check ignore URLs
    if (stackTrace) {
      for (const pattern of this.config.ignoreUrls) {
        if (pattern instanceof RegExp) {
          if (pattern.test(stackTrace)) return true;
        } else if (stackTrace.includes(pattern)) {
          return true;
        }
      }
    }

    return false;
  }

  /**
   * Send error to API
   */
  private async sendError(error: AbrovaTraceError, callback?: (success: boolean) => void): Promise<void> {
    try {
      const url = `${this.config.apiUrl}/api/errors`;
      const body = withSdkContext(error);
      body.kind = issueKind(body);

      const response = await fetch(url, {
        method: 'POST',
        headers: getRequestHeaders(this.config.apiKey),
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.config.timeout * 1000),
      });

      const success = response.ok || response.status === 409;

      if (this.config.debug) {
        if (response.ok) {
          console.log('[AbrovaTrace] Error sent successfully:', error.message);
        } else if (response.status === 409) {
          console.log('[AbrovaTrace] Duplicate error (expected):', error.message);
        } else {
          console.error('[AbrovaTrace] Failed to send error:', response.status, await response.text());
        }
      }

      callback?.(success);
    } catch (err) {
      console.error('[AbrovaTrace] Error sending error:', err);
      callback?.(false);
    }
  }

  /**
   * Send message to API
   */
  private async sendMessage(message: AbrovaTraceMessage, callback?: (success: boolean) => void): Promise<void> {
    try {
      const url = `${this.config.apiUrl}/api/messages`;

      const response = await fetch(url, {
        method: 'POST',
        headers: getRequestHeaders(this.config.apiKey),
        body: JSON.stringify(withSdkContext(message)),
        signal: AbortSignal.timeout(this.config.timeout * 1000),
      });

      if (this.config.debug) {
        if (response.ok) {
          console.log('[AbrovaTrace] Message sent successfully:', message.message);
        } else {
          console.error('[AbrovaTrace] Failed to send message:', response.status);
        }
      }

      callback?.(response.ok);
    } catch (err) {
      console.error('[AbrovaTrace] Error sending message:', err);
      callback?.(false);
    }
  }

  /**
   * Report crash
   */
  private async reportCrash(crashReport: any): Promise<void> {
    if (this.config.debug) {
      console.log('[AbrovaTrace] Reporting crash from previous session:', crashReport);
    }

    const eventId = AbrovaTrace.randomHex(16);
    this._lastEventId = eventId;

    const errorData: AbrovaTraceError = {
      event_id: eventId,
      message: crashReport.message,
      platform: getPlatformString(),
      environment: this.config.environment,
      release_version: this.config.release,
      timestamp: crashReport.detectedTime,
      user_id: this.userId,
      session_id: this.getSessionId(),
      extra: { ...this.extras, ...crashReport },
      tags: this.tags,
      level: 'fatal',
    };

    await this.sendError(errorData);
  }

  /**
   * Set user ID
   */
  setUserId(userId: string | null | undefined): void {
    const id = typeof userId === 'string' && userId.trim() ? userId : undefined;
    this.userId = id;
    void this.remoteCapture?.setUser(id ?? null);
  }

  /**
   * Clear the user ID (e.g. on sign-out). Detailed capture for the previous user stops.
   */
  clearUserId(): void {
    this.setUserId(undefined);
  }

  // ==================== DETAILED CAPTURE ====================

  /**
   * True while the Console has switched on detailed capture for the current user (browser only).
   */
  get detailedCaptureActive(): boolean {
    return this.remoteCapture?.active ?? false;
  }

  private startRemoteCapture(): void {
    this.remoteCapture?.dispose();
    this.remoteCapture = null;
    if (!isBrowser() || !this.config.enabled || !this.config.remoteCapture) return;
    this.remoteCapture = new RemoteCapture({
      apiUrl: this.config.apiUrl,
      headers: () => getRequestHeaders(this.config.apiKey),
      onChange: (on, until) => this.onDetailedCapture(on, until),
      timeoutMs: Math.max(this.config.timeout, 15) * 1000,
    });
    if (this.userId) void this.remoteCapture.setUser(this.userId);
  }

  private onDetailedCapture(on: boolean, until: Date | null): void {
    AbrovaTraceNetwork.detailedCapture = on;
    BreadcrumbService.setMaxBreadcrumbs(on ? Math.max(this.config.maxBreadcrumbs, 100) : this.config.maxBreadcrumbs);
    if (on) {
      this.tags.detailed_capture = 'true';
      BreadcrumbService.addInfo('Detailed capture on', { until: until ? until.toISOString() : null });
    } else {
      delete this.tags.detailed_capture;
      BreadcrumbService.addInfo('Detailed capture off');
    }
  }

  // ==================== BUG REPORTS ====================

  /**
   * The event id of the last error this page reported (or tried to), or null. A bug report sent
   * with {@link sendFeedback} is linked to it.
   */
  get lastEventId(): string | null {
    return this._lastEventId;
  }

  /**
   * Send a bug report (user feedback) with the breadcrumbs, user and release of this moment.
   * `screenshot` is a PNG or JPEG the app made itself (at most 3 MB); none is taken automatically.
   * `eventId` links the report to an error; by default the last error of this page.
   * Resolves with true when Trace stored the report.
   */
  async sendFeedback(input: FeedbackInput): Promise<boolean> {
    if (!this.config.enabled || !input || typeof input.message !== 'string') return false;
    const message = input.message.trim();
    if (!message) return false;
    try {
      const context: Record<string, any> = {
        ...this.extras,
        client: getClientInfo(),
        user_agent: getReportUserAgent(),
        sdk_version: SDK_VERSION,
      };
      if (isBrowser()) {
        context.url = sanitizeUrl(window.location.href);
        if (typeof document !== 'undefined' && document.documentElement?.lang) {
          context.language = document.documentElement.lang;
        }
        if (window.screen) context.screen = `${window.screen.width}x${window.screen.height}`;
      }
      const name = typeof input.name === 'string' ? input.name.trim() : '';
      const email = typeof input.email === 'string' ? input.email.trim() : '';
      const payload: Record<string, any> = {
        message,
        ...(name ? { name } : {}),
        ...(email ? { email } : {}),
        user_id: this.userId ?? null,
        platform: getPlatformString(),
        environment: this.config.environment,
        release: this.config.release || null,
        event_id: input.eventId ?? this._lastEventId,
        breadcrumbs: BreadcrumbService.toJSON(),
        context,
        tags: { ...this.tags, ...(input.tags || {}) },
      };
      if (input.screenshot) payload.screenshot = { data: await toBase64(input.screenshot) };

      const response = await fetch(`${this.config.apiUrl}/api/feedback`, {
        method: 'POST',
        headers: getRequestHeaders(this.config.apiKey),
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(Math.max(this.config.timeout, 30) * 1000),
      });
      const ok = response.status === 201;
      if (ok) {
        BreadcrumbService.addUser('Sent a bug report');
      } else if (this.config.debug) {
        console.warn('[AbrovaTrace] Bug report not stored:', response.status);
      }
      return ok;
    } catch (err) {
      if (this.config.debug) console.warn('[AbrovaTrace] Bug report not sent:', err);
      return false;
    }
  }

  /**
   * Show a ready-made bug report form (browser only). Persian with a right-to-left layout when the
   * page's language is Persian, English otherwise. Resolves with true when the report was stored.
   */
  showFeedbackDialog(options: FeedbackDialogOptions = {}): Promise<boolean> {
    if (!isBrowser()) return Promise.resolve(false);
    return showFeedbackDialog((input) => this.sendFeedback(input), options);
  }

  /**
   * Get user ID
   */
  getUserId(): string | undefined {
    return this.userId;
  }

  /**
   * Get session ID: the release health session in the browser (one per tab), else one per SDK init
   */
  getSessionId(): string {
    return this.releaseHealth?.sessionId ?? this.sessionId;
  }

  // ==================== EXTRAS (Global Context) ====================

  /**
   * Set a single extra context value (persists across all captures)
   */
  setExtra(key: string, value: any): void {
    this.extras[key] = value;
  }

  /**
   * Set multiple extra context values
   */
  setExtras(extras: Record<string, any>): void {
    Object.assign(this.extras, extras);
  }

  /**
   * Get a single extra context value
   */
  getExtra(key: string): any {
    return this.extras[key];
  }

  /**
   * Get all extra context values
   */
  getExtras(): Record<string, any> {
    return { ...this.extras };
  }

  /**
   * Clear all extra context values
   */
  clearExtras(): void {
    this.extras = {};
  }

  // ==================== TAGS (Post-Init) ====================

  /**
   * Set a single tag (persists across all captures)
   */
  setTag(key: string, value: string): void {
    this.tags[key] = value;
  }

  /**
   * Set multiple tags
   */
  setTags(tags: Record<string, string>): void {
    Object.assign(this.tags, tags);
  }

  /**
   * Get a single tag value
   */
  getTag(key: string): string | undefined {
    return this.tags[key];
  }

  /**
   * Get all tags
   */
  getTags(): Record<string, string> {
    return { ...this.tags };
  }

  /**
   * Clear all tags
   */
  clearTags(): void {
    this.tags = {};
  }

  /**
   * Enable Web Vitals tracking (LCP, FID, CLS, INP, TTFB, FCP)
   * Uses Google's official web-vitals library
   */
  enableWebVitals(options?: { reportAllChanges?: boolean; batchInterval?: number }): void {
    if (!isBrowser()) {
      if (this.config.debug) {
        console.log('[AbrovaTrace] Web Vitals skipped - not in browser');
      }
      return;
    }

    this.webVitalsTracker = WebVitalsTracker.init({
      apiKey: this.config.apiKey,
      apiUrl: this.config.apiUrl,
      environment: this.config.environment,
      releaseVersion: this.config.release,
      debug: this.config.debug,
      reportAllChanges: options?.reportAllChanges,
      batchInterval: options?.batchInterval,
    });

    if (this.config.debug) {
      console.log('[AbrovaTrace] Web Vitals tracking enabled');
    }
  }

  /**
   * Enable automatic HTTP request performance tracking
   */
  enablePerformanceTracking(options?: { batchSize?: number; flushInterval?: number }): void {
    this.performanceClient = PerformanceClient.init({
      apiKey: this.config.apiKey,
      apiUrl: this.config.apiUrl,
      environment: this.config.environment,
      releaseVersion: this.config.release,
      debug: this.config.debug,
      batchSize: options?.batchSize,
      flushInterval: options?.flushInterval,
    });

    if (isBrowser()) {
      this.performanceClient.enableAutoTracking();
    }

    if (this.config.debug) {
      console.log('[AbrovaTrace] Performance tracking enabled');
    }
  }

  /**
   * Report a performance span manually
   */
  reportPerformanceSpan(span: PerformanceSpan): void {
    if (!this.performanceClient) {
      this.performanceClient = PerformanceClient.init({
        apiKey: this.config.apiKey,
        apiUrl: this.config.apiUrl,
        environment: this.config.environment,
        releaseVersion: this.config.release,
        debug: this.config.debug,
      });
    }

    this.performanceClient.reportSpan(span);
  }

  /**
   * Report multiple performance spans in a batch
   */
  reportPerformanceSpanBatch(spans: PerformanceSpan[]): void {
    if (!this.performanceClient) {
      this.performanceClient = PerformanceClient.init({
        apiKey: this.config.apiKey,
        apiUrl: this.config.apiUrl,
        environment: this.config.environment,
        releaseVersion: this.config.release,
        debug: this.config.debug,
      });
    }

    for (const span of spans) {
      this.performanceClient.reportSpan(span);
    }
  }

  /**
   * Track a custom operation and report its duration
   */
  async trackOperation<T>(
    operation: string,
    fn: () => Promise<T>,
    options?: { operationType?: 'http' | 'db' | 'custom'; tags?: Record<string, string> }
  ): Promise<T> {
    if (!this.performanceClient) {
      this.performanceClient = PerformanceClient.init({
        apiKey: this.config.apiKey,
        apiUrl: this.config.apiUrl,
        environment: this.config.environment,
        releaseVersion: this.config.release,
        debug: this.config.debug,
      });
    }

    return this.performanceClient.trackOperation(operation, fn, options);
  }

  /**
   * Create a fetch function with built-in performance tracking
   */
  createPerformanceFetch(): typeof fetch {
    return createPerformanceFetch({
      apiKey: this.config.apiKey,
      apiUrl: this.config.apiUrl,
      environment: this.config.environment,
      releaseVersion: this.config.release,
      debug: this.config.debug,
    });
  }

  /**
   * Flush any pending performance data
   */
  async flushPerformance(): Promise<void> {
    if (this.performanceClient) {
      await this.performanceClient.flush();
    }
    if (this.webVitalsTracker) {
      this.webVitalsTracker.reportNow();
    }
  }

  // ==================== LOGGING ====================

  /**
   * Enable logging with optional configuration
   */
  async enableLogging(options?: {
    sourceId?: string;
    sourceName?: string;
    batchSize?: number;
    flushIntervalMs?: number;
  }): Promise<void> {
    // If already initialized, skip
    if (this.logService) return;

    // If initialization is in progress, wait for it
    if (this.logServiceInitPromise) {
      await this.logServiceInitPromise;
      return;
    }

    this.logServiceInitPromise = (async () => {
      const { LogService } = await import('./logging');

      this.logService = new LogService({
        apiKey: this.config.apiKey,
        apiUrl: this.config.apiUrl,
        sourceId: options?.sourceId,
        sourceName: options?.sourceName,
        platform: getPlatformString(),
        environment: this.config.environment,
        release: this.config.release,
        batchSize: options?.batchSize,
        flushIntervalMs: options?.flushIntervalMs,
        debug: this.config.debug,
      });

      if (this.config.debug) {
        console.log(`[AbrovaTrace] Logging enabled with sourceId: ${options?.sourceId}`);
      }
    })();

    await this.logServiceInitPromise;
  }

  /**
   * Log a message with the specified level
   */
  async log(
    message: string,
    level: import('./logging').LogLevel = 'info',
    metadata?: Record<string, any>
  ): Promise<void> {
    if (!this.config.enabled) return;

    // Auto-enable logging if not already enabled, and wait for it
    if (!this.logService) {
      await this.enableLogging();
    }

    this.logService!.log(message, level, metadata, this.userId);
  }

  /**
   * Log a trace-level message
   */
  async trace(message: string, metadata?: Record<string, any>): Promise<void> {
    await this.log(message, 'trace', metadata);
  }

  /**
   * Log a debug-level message
   */
  async logDebug(message: string, metadata?: Record<string, any>): Promise<void> {
    await this.log(message, 'debug', metadata);
  }

  /**
   * Log an info-level message
   */
  async info(message: string, metadata?: Record<string, any>): Promise<void> {
    await this.log(message, 'info', metadata);
  }

  /**
   * Log a warning-level message
   */
  async warn(message: string, metadata?: Record<string, any>): Promise<void> {
    await this.log(message, 'warn', metadata);
  }

  /**
   * Log an error-level message (for non-exception errors)
   */
  async logError(message: string, metadata?: Record<string, any>): Promise<void> {
    await this.log(message, 'error', metadata);
  }

  /**
   * Log a fatal-level message
   */
  async fatal(message: string, metadata?: Record<string, any>): Promise<void> {
    await this.log(message, 'fatal', metadata);
  }

  /**
   * Flush all pending logs immediately
   */
  async flushLogs(): Promise<boolean> {
    if (!this.logService) return true;
    return this.logService.flush();
  }

  /**
   * Get the number of logs currently buffered
   */
  get pendingLogCount(): number {
    return this.logService?.bufferSize ?? 0;
  }

  /**
   * Close SDK and cleanup
   */
  close(): void {
    if (isBrowser() && this.config.enableCrashDetection) {
      CrashDetector.markAppClose();
    }

    this.releaseHealth?.stop();

    this.remoteCapture?.dispose();
    this.remoteCapture = null;
    if (isBrowser()) uninstallNetworkBreadcrumbs();

    // Flush logs before closing
    this.logService?.dispose();

    // Flush performance data before closing
    this.flushPerformance();

    if (this.config.debug) {
      console.log('[AbrovaTrace] SDK closed');
    }
  }

  /**
   * Normalize configuration with defaults
   */
  private normalizeConfig(config: AbrovaTraceConfig): NormalizedConfig {
    return {
      apiKey: config.apiKey,
      environment: config.environment || 'production',
      release: config.release || '',
      captureUncaughtErrors: config.captureUncaughtErrors ?? true,
      enabled: config.enabled ?? true,
      debug: config.debug ?? false,
      timeout: config.timeout || 10,
      maxBreadcrumbs: config.maxBreadcrumbs || 20,
      sampleRate: config.sampleRate ?? 1.0,
      tags: config.tags || {},
      enableServerSide: config.enableServerSide ?? true,
      enableClientSide: config.enableClientSide ?? true,
      enableCrashDetection: config.enableCrashDetection ?? true,
      enableReleaseHealth: config.enableReleaseHealth ?? true,
      beforeSend: config.beforeSend,
      ignoreErrors: config.ignoreErrors || [],
      ignoreUrls: config.ignoreUrls || [],
      apiUrl: AbrovaTrace.emulatorUrl || config.apiUrl || ABROVATRACE_API_URL,
      networkBreadcrumbs: config.networkBreadcrumbs ?? true,
      failedRequestDetails: config.failedRequestDetails ?? false,
      maxBodyLength: config.maxBodyLength && config.maxBodyLength > 0 ? Math.floor(config.maxBodyLength) : 2048,
      remoteCapture: config.remoteCapture ?? true,
    };
  }
}

// Export convenience methods
export const init = AbrovaTrace.init.bind(AbrovaTrace);
export const getInstance = AbrovaTrace.getInstance.bind(AbrovaTrace);
export const useEmulator = AbrovaTrace.useEmulator.bind(AbrovaTrace);

/** Base64 of an image given as a Blob or bytes. */
async function toBase64(data: Blob | Uint8Array): Promise<string> {
  const bytes =
    typeof Blob !== 'undefined' && data instanceof Blob ? new Uint8Array(await data.arrayBuffer()) : (data as Uint8Array);
  if (typeof Buffer !== 'undefined') return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + chunk)));
  }
  return btoa(binary);
}

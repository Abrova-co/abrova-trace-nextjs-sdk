// Main SDK
export { AbrovaTrace, init, getInstance, useEmulator } from './AbrovaTrace';

// Models
export * from './models';

// Services
export { BreadcrumbService, CrashDetector } from './services';

// Utilities
export { RouterIntegration, getPlatformInfo, isBrowser, isServer } from './utils';

// Performance / APM
export {
  WebVitalsTracker,
  PerformanceClient,
  createPerformanceFetch,
  createHttpSpan,
  generateTraceId,
  generateSpanId,
  PerformanceSpanFactory,
} from './performance';
export type { PerformanceSpan, WebVitalsData } from './performance';

// Network breadcrumbs and cleaning of URLs and request data
export {
  AbrovaTraceNetwork,
  sanitizeUrl,
  redactHeaders,
  redactBody,
  SENSITIVE_PARAMS,
  SENSITIVE_FIELD_NAMES,
} from './network/AbrovaTraceNetwork';
export type { RequestDetails } from './network/AbrovaTraceNetwork';

// Bug reports
export { showFeedbackDialog, FEEDBACK_TEXTS } from './feedback/FeedbackDialog';
export type { FeedbackInput, FeedbackDialogOptions, FeedbackTexts } from './feedback/FeedbackDialog';

// Logging
export { LogService } from './logging';
export type { LogEntry, LogLevel, LogServiceConfig } from './logging';

// Issue types
export type { IssueKind } from './utils/issueKind';

// Constants
export { SDK_VERSION } from './utils/platform';
export const SDK_NAME = '@abrova-trace/nextjs-sdk';

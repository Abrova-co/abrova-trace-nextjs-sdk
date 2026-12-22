/**
 * The issue type a report has in the Console: crash, freeze, error or warning.
 *
 * crash   an uncaught error on the server, a render error caught by ErrorBoundary, a tab that crashed or was
 *         force-closed
 * freeze  a tab that stopped answering
 * error   everything else: browser `window` errors and unhandled promise rejections (the page keeps working),
 *         unhandled rejections on the server, captureException()
 * warning captureException(error, message, extra, 'warning')
 */
export type IssueKind = 'crash' | 'freeze' | 'error' | 'warning';

export const ISSUE_KINDS: readonly IssueKind[] = ['crash', 'freeze', 'error', 'warning'];

const CRASH_TYPES = new Set([
  'uncaught_exception',
  'uncaughtException',
  'async_zone_error',
  'isolate_error',
  'isolate_error_unexpected_format',
  'native_crash',
]);

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The type of one report from its own marks; a valid `kind` already on the report wins. */
export function issueKind(report: {
  kind?: unknown;
  level?: unknown;
  platform?: unknown;
  extra?: Record<string, any> | null;
} | null | undefined): IssueKind {
  if (!report || typeof report !== 'object') return 'error';
  if (ISSUE_KINDS.includes(report.kind as IssueKind)) return report.kind as IssueKind;
  const extra: Record<string, any> = report.extra && typeof report.extra === 'object' ? report.extra : {};
  const type = str(extra.error_type);

  if (type === 'anr' || extra.exit_reason === 'anr' || extra.crashType === 'unresponsive') return 'freeze';
  if (CRASH_TYPES.has(type)) return 'crash';
  if (extra.crashType === 'abnormal_termination' || extra.errorBoundary === true) return 'crash';
  if (!type && str(report.platform).startsWith('flutter') && (extra.library !== undefined || extra.widget_tree !== undefined)) {
    return 'crash';
  }

  const level = str(report.level) || str(extra.level);
  if (level === 'warning' || level === 'warn') return 'warning';
  return 'error';
}

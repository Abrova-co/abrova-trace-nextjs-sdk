/**
 * Detailed capture switched on from the Console for one user (browser only).
 *
 * With a user ID set, the SDK asks the Trace server whether a detailed-capture rule covers that
 * user. The server says how often to ask again (60 s to 24 h, 15 min by default). While a rule is
 * on, failed requests carry their details and more breadcrumbs are kept; it ends at the rule's end
 * time on its own, when the user is cleared, or when the SDK closes. Asking pauses while the page
 * is hidden. A failed answer keeps the current state (it still ends on time).
 */
export interface RemoteCaptureOptions {
  apiUrl: string;
  headers: () => Record<string, string>;
  onChange: (on: boolean, until: Date | null) => void;
  fetchFn?: () => typeof fetch;
  timeoutMs?: number;
  /** The page's document, for pausing while hidden. Defaults to the global document. */
  doc?: Document | null;
}

const DEFAULT_POLL_S = 900;
const MIN_POLL_S = 60;
const MAX_POLL_S = 86400;
// setTimeout holds at most ~24.8 days; a rule end further away is checked again later.
const MAX_TIMER_MS = 2_147_000_000;

export class RemoteCapture {
  private userId: string | null = null;
  private until: Date | null = null;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private endTimer: ReturnType<typeof setTimeout> | null = null;
  private nextAskAt = 0;
  private disposed = false;
  /** What onChange was last told (the clock alone cannot say whether "off" was reported). */
  private reportedOn = false;
  private generation = 0;
  private readonly doc: Document | null;
  private readonly onVisibility = () => this.visibilityChanged();

  constructor(private readonly options: RemoteCaptureOptions) {
    this.doc = options.doc !== undefined ? options.doc : typeof document !== 'undefined' ? document : null;
    this.doc?.addEventListener?.('visibilitychange', this.onVisibility);
  }

  /** True while a rule from the Console covers this user. */
  get active(): boolean {
    return this.until !== null && Date.now() < this.until.getTime();
  }

  /** End of the current rule, or null. */
  get activeUntil(): Date | null {
    return this.active ? this.until : null;
  }

  /** True while a next question is planned. */
  get polling(): boolean {
    return this.pollTimer !== null;
  }

  /** The user changed (or was cleared): ask again for that user. */
  setUser(userId: string | null | undefined): Promise<void> {
    const id = typeof userId === 'string' && userId.trim() ? userId.trim() : null;
    if (id === this.userId && (this.pollTimer !== null || id === null)) return Promise.resolve();
    const changed = id !== this.userId;
    this.userId = id;
    if (changed) {
      // Another user: the previous user's rule never carries over.
      this.generation++;
      this.apply(null);
    }
    this.clearPoll();
    if (id === null) return Promise.resolve();
    return this.refresh();
  }

  /** Asks now. */
  async refresh(): Promise<void> {
    const userId = this.userId;
    if (this.disposed || userId === null) return;
    const generation = ++this.generation;
    let nextS = DEFAULT_POLL_S;
    try {
      const url = `${this.options.apiUrl}/api/capture/config?user_id=${encodeURIComponent(userId)}`;
      const fetchFn = this.options.fetchFn ? this.options.fetchFn() : fetch;
      const signal =
        typeof AbortSignal !== 'undefined' && (AbortSignal as any).timeout
          ? (AbortSignal as any).timeout(this.options.timeoutMs ?? 15000)
          : undefined;
      const response = await fetchFn(url, { method: 'GET', headers: this.options.headers(), signal });
      if (this.disposed || generation !== this.generation || userId !== this.userId) return;
      if (response.status === 200) {
        const body: any = await response.json();
        if (this.disposed || generation !== this.generation || userId !== this.userId) return;
        const poll = typeof body?.poll === 'number' && isFinite(body.poll) ? Math.floor(body.poll) : null;
        if (poll !== null) nextS = Math.min(MAX_POLL_S, Math.max(MIN_POLL_S, poll));
        const until = body?.detailed === true && body.until ? new Date(String(body.until)) : null;
        this.apply(until && !isNaN(until.getTime()) ? until : null);
      }
    } catch {
      // Offline or the server is busy: keep what we have.
    }
    if (this.disposed || generation !== this.generation) return;
    this.schedule(nextS * 1000);
  }

  private schedule(ms: number): void {
    this.clearPoll();
    this.nextAskAt = Date.now() + ms;
    if (this.hidden()) return; // asked again when the page is shown
    this.pollTimer = setTimeout(() => {
      this.pollTimer = null;
      void this.refresh();
    }, ms);
  }

  private hidden(): boolean {
    return !!this.doc && (this.doc as any).hidden === true;
  }

  private visibilityChanged(): void {
    if (this.disposed || this.userId === null) return;
    if (this.hidden()) {
      if (this.pollTimer !== null) {
        clearTimeout(this.pollTimer);
        this.pollTimer = null;
      }
      return;
    }
    if (this.pollTimer !== null) return;
    const wait = this.nextAskAt - Date.now();
    if (wait <= 0) void this.refresh();
    else this.schedule(wait);
  }

  private clearPoll(): void {
    if (this.pollTimer !== null) clearTimeout(this.pollTimer);
    this.pollTimer = null;
  }

  private apply(until: Date | null): void {
    this.until = until && Date.now() < until.getTime() ? until : null;
    if (this.endTimer !== null) clearTimeout(this.endTimer);
    this.endTimer = null;
    if (this.until) {
      const left = this.until.getTime() - Date.now();
      this.endTimer = setTimeout(() => {
        this.endTimer = null;
        if (this.until && Date.now() >= this.until.getTime() - 5) this.apply(null);
        else this.apply(this.until);
      }, Math.min(left, MAX_TIMER_MS));
    }
    const on = this.until !== null;
    if (on !== this.reportedOn) {
      this.reportedOn = on;
      this.options.onChange(on, this.until);
    }
  }

  /** Stops asking; turns detailed capture off when it was on. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.generation++;
    this.clearPoll();
    if (this.endTimer !== null) clearTimeout(this.endTimer);
    this.endTimer = null;
    this.doc?.removeEventListener?.('visibilitychange', this.onVisibility);
    this.until = null;
    if (this.reportedOn) {
      this.reportedOn = false;
      this.options.onChange(false, null);
    }
  }
}

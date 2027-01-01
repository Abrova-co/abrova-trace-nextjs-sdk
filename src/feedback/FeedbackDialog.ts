/**
 * A small, framework-free bug report form for the browser.
 *
 * The user writes what happened (required) and can leave an e-mail (optional). The report goes
 * to Trace with the breadcrumbs, user and release of this moment. Persian texts and a right-to-left
 * layout are used when the page's language is Persian (`<html lang="fa">`) or `lang: 'fa'` is given.
 * The form lives in a shadow root, so the page's styles do not change it and it does not change the page.
 */

export interface FeedbackTexts {
  title: string;
  messageHint: string;
  emailHint: string;
  includeScreenshot: string;
  send: string;
  cancel: string;
  sent: string;
  failed: string;
  emptyMessage: string;
}

export const FEEDBACK_TEXTS: { en: FeedbackTexts; fa: FeedbackTexts } = {
  en: {
    title: 'Report a problem',
    messageHint: 'What happened? What did you expect?',
    emailHint: 'E-mail (optional, if you want an answer)',
    includeScreenshot: 'Attach a screenshot',
    send: 'Send',
    cancel: 'Cancel',
    sent: 'Thanks, your report was sent.',
    failed: "The report wasn't sent. Check your connection and try again.",
    emptyMessage: 'Write a few words about the problem.',
  },
  fa: {
    title: 'گزارش مشکل',
    messageHint: 'چه اتفاقی افتاد؟ انتظار داشتید چه شود؟',
    emailHint: 'ایمیل (اختیاری، اگر پاسخ می‌خواهید)',
    includeScreenshot: 'پیوست تصویر صفحه',
    send: 'ارسال',
    cancel: 'انصراف',
    sent: 'ممنون، گزارش شما ارسال شد.',
    failed: 'گزارش ارسال نشد. اتصال اینترنت را بررسی کنید و دوباره امتحان کنید.',
    emptyMessage: 'چند کلمه درباره‌ی مشکل بنویسید.',
  },
};

/** What a bug report carries. */
export interface FeedbackInput {
  /** What the user wrote (required). */
  message: string;
  /** The user's name (optional). */
  name?: string;
  /** The user's e-mail (optional). */
  email?: string;
  /** A PNG or JPEG image, at most 3 MB. No screenshot is taken automatically. */
  screenshot?: Blob | Uint8Array;
  /** Tags for this report only. */
  tags?: Record<string, string>;
  /** The error this report is about; by default the last error of this page ({@link lastEventId}). */
  eventId?: string;
}

export interface FeedbackDialogOptions {
  /** `'fa'` or `'en'`. By default Persian when the page's language is Persian, else English. */
  lang?: 'en' | 'fa';
  /** Replace some or all texts. */
  texts?: Partial<FeedbackTexts>;
  /** Filled in for the user (they can change it). */
  email?: string;
  /** Sent with the report (not shown). */
  name?: string;
  /** An image the app made itself; the user can choose not to attach it. */
  screenshot?: Blob | Uint8Array;
  tags?: Record<string, string>;
  eventId?: string;
  /** Element the form is added to. Defaults to `document.body`. */
  container?: HTMLElement;
}

/** The page's language as 'fa' or 'en'. */
export function pageLanguage(doc: Document | undefined = typeof document !== 'undefined' ? document : undefined): 'fa' | 'en' {
  const lang = (doc?.documentElement?.getAttribute('lang') || '').toLowerCase();
  return lang === 'fa' || lang.startsWith('fa-') ? 'fa' : 'en';
}

const STYLE = `
:host { all: initial; }
.backdrop { position: fixed; inset: 0; background: rgba(15, 23, 42, 0.45); display: flex; align-items: center;
  justify-content: center; z-index: 2147483000; padding: 16px; box-sizing: border-box; }
.dialog { background: #fff; color: #0f172a; width: 100%; max-width: 440px; border-radius: 12px; padding: 20px;
  box-shadow: 0 20px 50px rgba(15, 23, 42, 0.25); box-sizing: border-box;
  font: 14px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, Vazirmatn, Tahoma, sans-serif; }
.dialog[dir="rtl"] { text-align: right; }
h2 { margin: 0 0 12px; font-size: 17px; font-weight: 600; }
textarea, input[type="email"] { width: 100%; box-sizing: border-box; border: 1px solid #cbd5e1; border-radius: 8px;
  padding: 10px 12px; font: inherit; color: inherit; background: #fff; margin: 0 0 10px; }
textarea { min-height: 110px; resize: vertical; }
textarea:focus, input:focus { outline: 2px solid #2563eb; outline-offset: 0; border-color: #2563eb; }
input[type="email"] { direction: ltr; text-align: left; }
.dialog[dir="rtl"] input[type="email"]:placeholder-shown { direction: rtl; text-align: right; }
label.shot { display: flex; gap: 8px; align-items: center; margin: 0 0 10px; cursor: pointer; }
.status { min-height: 20px; margin: 0 0 10px; font-size: 13px; }
.status.error { color: #b91c1c; }
.status.ok { color: #15803d; }
.buttons { display: flex; gap: 8px; justify-content: flex-end; }
button { font: inherit; border-radius: 8px; padding: 8px 16px; cursor: pointer; border: 1px solid #cbd5e1;
  background: #fff; color: #0f172a; }
button.primary { background: #2563eb; border-color: #2563eb; color: #fff; }
button:disabled { opacity: 0.6; cursor: default; }
`;

/**
 * Shows the form and resolves with true when the report was stored, false when the user closed
 * the form without sending. `send` delivers the report (AbrovaTrace.sendFeedback).
 */
export function showFeedbackDialog(
  send: (input: FeedbackInput) => Promise<boolean>,
  options: FeedbackDialogOptions = {}
): Promise<boolean> {
  if (typeof document === 'undefined' || !document.body) return Promise.resolve(false);
  const lang = options.lang ?? pageLanguage(document);
  const t: FeedbackTexts = { ...FEEDBACK_TEXTS[lang], ...(options.texts || {}) };
  const dir = lang === 'fa' ? 'rtl' : 'ltr';

  const host = document.createElement('div');
  host.setAttribute('data-abrova-trace-feedback', '');
  const root: ShadowRoot | HTMLElement = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;

  const style = document.createElement('style');
  style.textContent = STYLE;

  const backdrop = document.createElement('div');
  backdrop.className = 'backdrop';

  const dialog = document.createElement('form');
  dialog.className = 'dialog';
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('dir', dir);
  dialog.setAttribute('lang', lang);
  dialog.noValidate = true;

  const title = document.createElement('h2');
  title.id = 'abrova-trace-feedback-title';
  title.textContent = t.title;
  dialog.setAttribute('aria-labelledby', title.id);

  const message = document.createElement('textarea');
  message.name = 'message';
  message.required = true;
  message.maxLength = 5000;
  message.placeholder = t.messageHint;
  message.setAttribute('aria-label', t.messageHint);

  const email = document.createElement('input');
  email.type = 'email';
  email.name = 'email';
  email.autocomplete = 'email';
  email.placeholder = t.emailHint;
  email.setAttribute('aria-label', t.emailHint);
  if (options.email) email.value = options.email;

  let shotBox: HTMLInputElement | null = null;
  let shotLabel: HTMLLabelElement | null = null;
  if (options.screenshot) {
    shotLabel = document.createElement('label');
    shotLabel.className = 'shot';
    shotBox = document.createElement('input');
    shotBox.type = 'checkbox';
    shotBox.checked = true;
    shotBox.name = 'screenshot';
    const span = document.createElement('span');
    span.textContent = t.includeScreenshot;
    shotLabel.append(shotBox, span);
  }

  const status = document.createElement('div');
  status.className = 'status';
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');

  const buttons = document.createElement('div');
  buttons.className = 'buttons';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.textContent = t.cancel;
  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.className = 'primary';
  submit.textContent = t.send;
  buttons.append(cancel, submit);

  dialog.append(title, message, email);
  if (shotLabel) dialog.append(shotLabel);
  dialog.append(status, buttons);
  backdrop.append(dialog);
  root.append(style, backdrop);
  (options.container ?? document.body).append(host);

  const previousFocus = document.activeElement as HTMLElement | null;
  setTimeout(() => message.focus(), 0);

  return new Promise<boolean>((resolve) => {
    let done = false;
    let sending = false;
    const close = (sent: boolean) => {
      if (done) return;
      done = true;
      document.removeEventListener('keydown', onKey, true);
      host.remove();
      try {
        previousFocus?.focus?.();
      } catch {
        /* ignore */
      }
      resolve(sent);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !sending) {
        e.stopPropagation();
        close(false);
      }
    };
    document.addEventListener('keydown', onKey, true);
    cancel.addEventListener('click', () => {
      if (!sending) close(false);
    });
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop && !sending) close(false);
    });

    dialog.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (sending) return;
      const text = message.value.trim();
      if (!text) {
        status.className = 'status error';
        status.textContent = t.emptyMessage;
        message.focus();
        return;
      }
      sending = true;
      submit.disabled = true;
      cancel.disabled = true;
      status.className = 'status';
      status.textContent = '';
      let ok = false;
      try {
        ok = await send({
          message: text,
          name: options.name,
          email: email.value.trim() || undefined,
          screenshot: shotBox && shotBox.checked ? options.screenshot : undefined,
          tags: options.tags,
          eventId: options.eventId,
        });
      } catch {
        ok = false;
      }
      sending = false;
      if (ok) {
        status.className = 'status ok';
        status.textContent = t.sent;
        submit.disabled = true;
        setTimeout(() => close(true), 1500);
      } else {
        status.className = 'status error';
        status.textContent = t.failed;
        submit.disabled = false;
        cancel.disabled = false;
      }
    });
  });
}

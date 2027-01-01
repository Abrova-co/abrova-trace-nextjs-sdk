import React, { useCallback } from 'react';
import { AbrovaTrace } from '../index';
import type { FeedbackDialogOptions } from '../index';

export interface FeedbackButtonProps
  extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'onClick' | 'lang'>,
    FeedbackDialogOptions {
  /** Called when the form closes: true when the report was stored. */
  onClose?: (sent: boolean) => void;
}

/**
 * A button that opens the bug report form (AbrovaTrace.showFeedbackDialog). Style it like any
 * button; its text is its children.
 *
 * ```tsx
 * <FeedbackButton className="btn">Report a problem</FeedbackButton>
 * ```
 */
export function FeedbackButton({
  lang,
  texts,
  email,
  name,
  screenshot,
  tags,
  eventId,
  container,
  onClose,
  children,
  type = 'button',
  ...rest
}: FeedbackButtonProps) {
  const open = useCallback(async () => {
    const trace = AbrovaTrace.getInstance();
    const sent = trace
      ? await trace.showFeedbackDialog({ lang, texts, email, name, screenshot, tags, eventId, container })
      : false;
    onClose?.(sent);
  }, [lang, texts, email, name, screenshot, tags, eventId, container, onClose]);

  return (
    <button type={type} {...rest} onClick={open}>
      {children}
    </button>
  );
}

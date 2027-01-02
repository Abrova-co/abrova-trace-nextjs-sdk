# Abrova Trace for Next.js

Error tracking, crash detection, breadcrumbs, logging and performance monitoring for Next.js applications, reported to Abrova Trace.

## Requirements

- Next.js 12 or later (the App Router setup needs Next.js 13 or later)
- React 17 or later
- Node.js 16 or later (reporting from server code needs Node.js 18 or later)

## Install

```
# .npmrc (in your project root)
@abrova-trace:registry=https://center.abrova.ir/api/packages/abrova/npm/
```

```
npm install @abrova-trace/nextjs-sdk
```

## Quick start

### App Router

Create a client component, `app/providers.tsx`. The API key comes from the Abrova console.

```tsx
'use client';

import { ReactNode, Suspense, useEffect } from 'react';
import { AbrovaTrace } from '@abrova-trace/nextjs-sdk';
import { ErrorBoundary, useAbrovaTraceNavigation } from '@abrova-trace/nextjs-sdk/react';

function NavigationTracker() {
  useAbrovaTraceNavigation();
  return null;
}

export function Providers({ children }: { children: ReactNode }) {
  useEffect(() => {
    AbrovaTrace.init({
      apiKey: 'ab_live_your_api_key',
      environment: process.env.NODE_ENV,
      release: '1.0.0',
    });
  }, []);

  return (
    <ErrorBoundary>
      <Suspense fallback={null}>
        <NavigationTracker />
      </Suspense>
      {children}
    </ErrorBoundary>
  );
}
```

Then wrap `{children}` in `<Providers>` inside the `<body>` of `app/layout.tsx`.

Uncaught browser errors, unhandled promise rejections, React render errors and route changes are now reported.

### Pages Router

In `pages/_app.tsx`, call `AbrovaTrace.init()` in a `useEffect` in the same way, and call `useAbrovaTracePagesRouter()` from `@abrova-trace/nextjs-sdk/react` instead of `useAbrovaTraceNavigation()`.

### Server code

The browser and the server each need their own `init()`. For route handlers and API routes, create one shared module, for example `lib/trace.ts`, and import `trace` from it:

```ts
import { AbrovaTrace } from '@abrova-trace/nextjs-sdk';

export const trace =
  AbrovaTrace.getInstance() ?? AbrovaTrace.init({ apiKey: 'ab_live_your_api_key' });
```

## Usage

`AbrovaTrace.getInstance()` returns the initialised SDK, or `null` before `init()`.

```ts
import { AbrovaTrace, BreadcrumbService } from '@abrova-trace/nextjs-sdk';

const trace = AbrovaTrace.getInstance();

// Capture an exception: (error, message?, extra?, level?)
trace?.captureException(error, 'Checkout failed', { orderId: 'A-1' });
// Handled, but worth knowing: level 'warning' files it under Warnings (default 'error')
trace?.captureException(error, 'Payment retried', undefined, 'warning');
// Capture a message: (message, level?, extra?) with level debug, info, warning or error
trace?.captureMessage('Checkout completed', 'info', { orderId: 'A-1' });
// Set the user, tags and extra data sent with every event
trace?.setUserId('user-123');
trace?.setTag('plan', 'pro');
trace?.setExtra('cartSize', 3);
// Add a breadcrumb (also: addHttp, addState, addNavigation, addInfo, addQuery)
BreadcrumbService.addUser('Clicked checkout', { cartTotal: 99 });
```

In client components, the `useAbrovaTrace()` and `useBreadcrumbs()` hooks from `@abrova-trace/nextjs-sdk/react` return the same functions (`captureException`, `captureMessage`, `setUserId`, `addBreadcrumb` and others).

`ErrorBoundary` reports render errors of its children. It accepts `fallback` (an element, or a function `(error, errorInfo, resetError) => element`), `onError`, `fallbackMessage` and `showErrorDetails`. The default fallback shows the error message and stack trace in development only.

### Logging

Logs are sent in batches. Available levels: `trace`, `logDebug`, `info`, `warn`, `logError`, `fatal`.

```ts
await trace?.enableLogging({ sourceId: 'web', sourceName: 'Web app' });
trace?.info('Checkout started', { cartSize: 3 });
trace?.logError('Payment failed', { orderId: 'A-1' });
```

### Performance tracing

```ts
trace?.enablePerformanceTracking(); // times every fetch() call in the browser
trace?.enableWebVitals();           // LCP, FID, CLS, INP, TTFB, FCP
const users = await trace?.trackOperation('load-users', () => loadUsers(), { operationType: 'db' });
```

### Release health

In the browser, the SDK reports sessions so the console shows crash-free sessions and crash-free users for each `release`. Set `release` in `init()` to see them per version.

- A session is one browser tab. Reloads and page changes in the same tab keep it. A new tab, or a tab that comes back after 30 minutes in the background, starts a new session.
- A session counts as crashed when the `ErrorBoundary` catches a render error, or when an uncaught error or unhandled promise rejection comes from your own code. Errors from browser extensions and from scripts on other sites do not count. Errors you filter with `ignoreErrors` or `ignoreUrls` do not count either.
- Each report holds a random session id, a random install id (made in the browser and kept in `localStorage`, never a device id), the start time, the release, the environment, the platform and the user id you set with `setUserId()`. Reports that cannot be sent are kept and sent later.
- Server code never reports sessions.
- Sessions are free; they do not count toward your plan.

To turn it off, pass `enableReleaseHealth: false` to `init()`.

### Network breadcrumbs

In the browser, every `fetch()` and `XMLHttpRequest` request adds a breadcrumb, and a 4xx/5xx answer or a request that
got no answer adds an error breadcrumb, so an error report shows the requests that came before it. Requests to Trace
itself are not recorded. Turn it off with `networkBreadcrumbs: false`.

To see what a failed request sent and got back, turn on `failedRequestDetails`. The error breadcrumb then holds
`request` and `response`, each with `headers` and `body`:

```ts
AbrovaTrace.init({ apiKey: '...', failedRequestDetails: true, maxBodyLength: 2048 });
```

Secrets are hidden in the browser, before anything is sent:

- query values whose name contains `token`, `key`, `secret`, `password`, `auth`, `session`, `credential` or `cookie`
  become `[REDACTED]` in every URL the SDK stores (breadcrumbs, performance spans, error reports, Web Vitals);
- headers such as `Authorization`, `Cookie`, `Set-Cookie` and `X-API-Key` are hidden (`Access-Control-*` headers are kept);
- in JSON and form bodies, fields with those names, and the fields `pin`, `otp`, `cvv`, `cvv2`, `pan`, `card`,
  `cardnumber`, `card_number`, `iban`, `sheba`, `code_melli`, `national_code` and `nationalcode`, are hidden;
- card numbers and IR IBANs are hidden anywhere in a body;
- binary bodies are stored as `[binary, N bytes]`, and bodies longer than `maxBodyLength` are cut with `…`.

The answer is read from a copy, up to a size limit; your code still gets the whole response, and event streams are
never read.

### Bug reports

Let users tell you what went wrong. The report holds their message, an optional e-mail, the breadcrumbs, the user,
the release and the last error of the page, and shows up in the Console under Bug reports.

```ts
// A ready-made form (Persian and right-to-left when <html lang="fa">)
await trace?.showFeedbackDialog();

// Or your own form
await trace?.sendFeedback({ message: 'The pay button does nothing', email: 'user@example.com' });
```

`sendFeedback` also takes `name`, `tags`, `eventId` (default: `trace.lastEventId`, the last error of the page) and
`screenshot`, a PNG or JPEG `Blob` or `Uint8Array` of at most 3 MB that your app made. No screenshot is taken
automatically. In React, `<FeedbackButton>` from `@abrova-trace/nextjs-sdk/react` opens the form.

### Detailed capture

From the Console you can switch on detailed capture for one user for a while, to see more when they report a
problem. The browser SDK asks for the user set with `setUserId()` (again every 15 minutes, as the Console says,
and not while the tab is hidden). While it is on, failed requests carry their details, at least 100 breadcrumbs are
kept and reports get the tag `detailed_capture=true`. It ends on its own at the end time, and stops on
`clearUserId()`. `trace.detailedCaptureActive` says whether it is on. Server code never asks. Turn it off with
`remoteCapture: false`.

## Configuration

Options for `AbrovaTrace.init()`:

| Option | Default | Description |
|---|---|---|
| `apiKey` | required | Project API key |
| `environment` | `production` | Environment name |
| `release` | none | Version of your application |
| `enabled` | `true` | Set to `false` to stop reporting |
| `debug` | `false` | Print SDK activity to the console |
| `captureUncaughtErrors` | `true` | Report uncaught errors and unhandled promise rejections |
| `enableClientSide`, `enableServerSide` | `true` | Install the automatic error handlers in the browser / on the server |
| `enableCrashDetection` | `true` | Report a browser session that ended without closing normally |
| `enableReleaseHealth` | `true` | Report browser sessions for crash-free sessions and users per release |
| `sampleRate` | `1.0` | Share of errors and messages to report, from 0.0 to 1.0 |
| `maxBreadcrumbs` | `20` | Breadcrumbs kept in memory |
| `timeout` | `10` | Request timeout in seconds |
| `tags` | `{}` | Tags attached to every event |
| `ignoreErrors` | `[]` | Strings or RegExps; errors with a matching message are not reported |
| `ignoreUrls` | `[]` | Strings or RegExps; errors with a matching stack trace are not reported |
| `beforeSend` | none | Function called with each error before it is sent; return `null` or `false` to drop it |
| `apiUrl` | `https://trace.abrova.ir` | Base URL of the Trace API |
| `networkBreadcrumbs` | `true` | Breadcrumbs for `fetch()` and `XMLHttpRequest` requests in the browser |
| `failedRequestDetails` | `false` | Add the cleaned headers and bodies of failed requests to their breadcrumb |
| `maxBodyLength` | `2048` | Longest body kept with `failedRequestDetails`, in characters |
| `remoteCapture` | `true` | Let the Console switch on detailed capture for a user |

For readable stack traces, set `productionBrowserSourceMaps: true` in `next.config.js` and upload the generated `.map` files with `@abrova-trace/cli`.

## Local development with the Abrova Emulator

Build and test against the Abrova Emulator on your own computer instead of the real service:

```sh
npx @abrova/emulator start
```

Call `useEmulator` before `init()`, in development only, and use a demo key (`ab_demo_<anything>`):

```ts
import { AbrovaTrace } from '@abrova-trace/nextjs-sdk';

if (process.env.NODE_ENV === 'development') {
  AbrovaTrace.useEmulator('127.0.0.1', 9504);
}
AbrovaTrace.init({ apiKey: process.env.NODE_ENV === 'development' ? 'ab_demo_myapp' : 'ab_live_your_api_key' });
```

Errors, messages, logs, bug reports, sessions and performance data then go to `http://127.0.0.1:9504` and show in
the Emulator UI (http://127.0.0.1:9500). Demo keys work only with the emulator: `init()` throws for a demo key when
`useEmulator` was not called, and `useEmulator` throws when called after `init()`. The browser and the server each
need their own call. Sessions and crash markers saved in the browser while using the emulator are kept apart and are
never sent to the real service.

## License

MIT, see LICENSE

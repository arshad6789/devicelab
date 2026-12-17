# DeviceLab

A self-hosted, BrowserStack-style tool for testing your website on many devices at once.

## Features

**Live mode** (interactive)
- Side-by-side previews of 27 devices (iPhones, Pixels, Galaxys, iPads, laptops/desktops) with exact
  viewport sizes, pixel ratios and real user-agent strings from Playwright's device database
- Each device fetches your page with its own user agent (server-side and `navigator.userAgent`), so
  mobile detection and UA-based redirects behave like on the real device
- Sync navigation: click a link on one device and every device follows
- Per-device console: `console.*` output, JS errors and unhandled rejections, with an error badge
- Rotate (per device or all), reload, back, zoom, open in a new tab
- Works with `localhost` dev servers, because DeviceLab runs on your machine

**Screenshot mode** (real browser engines)
- Renders each device in a headless **Chromium**, **WebKit (Safari engine)** or **Firefox** with
  touch, mobile viewport and device pixel ratio emulation
- Automatic checks: HTTP status, load time, horizontal overflow, missing viewport meta tag,
  JS errors, failed network requests
- Full-page and landscape capture, PNG download

## Run it

Requires Node.js 18+.

```bash
npm install
```

```bash
npm start
```

Then open http://localhost:4000. `npm install` also downloads the Chromium, WebKit and Firefox
engines. Set `PORT` to change the port. The server listens on 127.0.0.1 only; it contains a
proxy, so don't expose it publicly without adding authentication.

## Limits (vs. BrowserStack)

DeviceLab emulates devices; it doesn't run your site on physical phones. Screen size, pixel ratio,
user agent, touch and the browser engine are accurate, but OS-specific behaviour (iOS keyboard,
Safari toolbars, real GPU/CPU performance, hardware sensors) is not. WebKit screenshots are the
closest you'll get to iPhone Safari without a Mac or device. In live mode the page is served from
DeviceLab's origin, so `fetch()` calls to your own API may hit CORS; turn off "Device UA proxy"
to load the site directly (if it allows being framed).

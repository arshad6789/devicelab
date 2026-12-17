// DeviceLab — a self-hosted, BrowserStack-style cross-device website tester.
// Live interactive device previews (via a framing proxy that spoofs each device's
// user agent) plus real-browser-engine screenshots driven by Playwright.

const express = require('express');
const path = require('path');
const { chromium, webkit, firefox, devices: pwDevices } = require('playwright');

const PORT = Number(process.env.PORT) || 4000;
const HOST = process.env.HOST || '127.0.0.1'; // keep the proxy private by default

// ---------------------------------------------------------------------------
// Device catalog (built from Playwright's real device descriptors)
// ---------------------------------------------------------------------------
const CATALOG = [
  // [Playwright descriptor, category, os, preferred engine]
  ['iPhone 17 Pro Max', 'phone', 'iOS', 'webkit'],
  ['iPhone 17 Pro', 'phone', 'iOS', 'webkit'],
  ['iPhone 16', 'phone', 'iOS', 'webkit'],
  ['iPhone 15', 'phone', 'iOS', 'webkit'],
  ['iPhone 14 Pro Max', 'phone', 'iOS', 'webkit'],
  ['iPhone 13 Mini', 'phone', 'iOS', 'webkit'],
  ['iPhone SE (3rd gen)', 'phone', 'iOS', 'webkit'],
  ['Pixel 10 Pro', 'phone', 'Android', 'chromium'],
  ['Pixel 9', 'phone', 'Android', 'chromium'],
  ['Pixel 8', 'phone', 'Android', 'chromium'],
  ['Pixel 7', 'phone', 'Android', 'chromium'],
  ['Galaxy S24', 'phone', 'Android', 'chromium'],
  ['Galaxy A55', 'phone', 'Android', 'chromium'],
  ['Galaxy S9+', 'phone', 'Android', 'chromium'],
  ['Galaxy Z Flip 7', 'phone', 'Android', 'chromium'],
  ['Galaxy Z Fold 7', 'tablet', 'Android', 'chromium'],
  ['Moto G4', 'phone', 'Android', 'chromium'],
  ['iPad Pro 11', 'tablet', 'iPadOS', 'webkit'],
  ['iPad (gen 11)', 'tablet', 'iPadOS', 'webkit'],
  ['iPad Mini', 'tablet', 'iPadOS', 'webkit'],
  ['Galaxy Tab S9', 'tablet', 'Android', 'chromium'],
  ['Nexus 10', 'tablet', 'Android', 'chromium'],
];

const DESKTOPS = [
  { name: 'Laptop 1366×768', base: 'Desktop Chrome', width: 1366, height: 768, os: 'Windows' },
  { name: 'MacBook Air 13"', base: 'Desktop Safari', width: 1440, height: 900, os: 'macOS', engine: 'webkit' },
  { name: 'Desktop 1920×1080', base: 'Desktop Chrome', width: 1920, height: 1080, os: 'Windows' },
  { name: 'Desktop Firefox 1280', base: 'Desktop Firefox', width: 1280, height: 800, os: 'Windows', engine: 'firefox' },
  { name: 'Desktop Edge 1536', base: 'Desktop Edge', width: 1536, height: 864, os: 'Windows' },
];

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');

const DEVICES = [
  ...CATALOG.map(([name, category, os, engine]) => {
    const d = pwDevices[name];
    return {
      id: slug(name), name, category, os, engine,
      width: d.viewport.width, height: d.viewport.height,
      dpr: d.deviceScaleFactor, isMobile: !!d.isMobile, hasTouch: !!d.hasTouch,
      userAgent: d.userAgent,
    };
  }),
  ...DESKTOPS.map((x) => {
    const d = pwDevices[x.base];
    return {
      id: slug(x.name), name: x.name, category: 'desktop', os: x.os, engine: x.engine || 'chromium',
      width: x.width, height: x.height, dpr: 1, isMobile: false, hasTouch: false,
      userAgent: d.userAgent,
    };
  }),
];
const deviceById = Object.fromEntries(DEVICES.map((d) => [d.id, d]));

// ---------------------------------------------------------------------------
// Browser engines (launched lazily, reused across requests)
// ---------------------------------------------------------------------------
const ENGINES = { chromium, webkit, firefox };
const browsers = {};
const engineStatus = {};

async function getBrowser(engine) {
  if (!ENGINES[engine]) throw new Error(`Unknown engine "${engine}"`);
  if (!browsers[engine]) {
    browsers[engine] = ENGINES[engine].launch().catch((err) => {
      delete browsers[engine];
      engineStatus[engine] = false;
      throw err;
    });
  }
  const b = await browsers[engine];
  engineStatus[engine] = true;
  return b;
}

async function probeEngines() {
  await Promise.all(Object.keys(ENGINES).map(async (e) => {
    try { await getBrowser(e); } catch { engineStatus[e] = false; }
  }));
  return engineStatus;
}

// ---------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------
const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/devices', (_req, res) => res.json(DEVICES));
app.get('/api/engines', async (_req, res) => res.json(await probeEngines()));

function normalizeUrl(raw) {
  if (!raw) throw new Error('Missing url');
  let u = String(raw).trim();
  if (!/^https?:\/\//i.test(u)) u = (/^(localhost|127\.|\[::1\])/.test(u) ? 'http://' : 'https://') + u;
  const parsed = new URL(u);
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Only http(s) URLs are supported');
  return parsed.toString();
}

// --- Live preview proxy ------------------------------------------------------
// Fetches the page with the device's real user agent, drops headers that block
// framing, and injects a small agent script that reports navigation, console
// output and errors back to the DeviceLab UI.
const AGENT = (frameId, device) => `
<script>(function(){
  var FID=${JSON.stringify(frameId)};
  // Make client-side UA / touch detection see the emulated device too.
  try{
    Object.defineProperty(navigator,'userAgent',{get:function(){return ${JSON.stringify(device.userAgent)};}});
    Object.defineProperty(navigator,'maxTouchPoints',{get:function(){return ${device.hasTouch ? 5 : 0};}});
    ${device.hasTouch ? "if(!('ontouchstart' in window)) window.ontouchstart=null;" : ''}
  }catch(e){}
  function send(type,data){try{parent.postMessage({__devicelab:1,frameId:FID,type:type,data:data},'*');}catch(e){}}
  function fmt(a){return Array.prototype.map.call(a,function(x){
    if(x instanceof Error) return x.stack||String(x);
    if(typeof x==='object'){try{return JSON.stringify(x);}catch(e){return String(x);}}
    return String(x);}).join(' ');}
  ['log','info','warn','error','debug'].forEach(function(l){
    var o=console[l]; console[l]=function(){send('console',{level:l,text:fmt(arguments)});return o.apply(console,arguments);};
  });
  window.addEventListener('error',function(e){send('console',{level:'error',text:(e.message||'Error')+(e.filename?' ('+e.filename+':'+e.lineno+')':'')});});
  window.addEventListener('unhandledrejection',function(e){send('console',{level:'error',text:'Unhandled promise rejection: '+fmt([e.reason])});});
  var real=document.querySelector('base[data-devicelab]');
  var pageUrl=real?real.href:location.href;
  function proxied(href){return '/proxy?frame='+encodeURIComponent(FID)+'&device='+encodeURIComponent(${JSON.stringify(device.id)})+'&url='+encodeURIComponent(href);}
  document.addEventListener('click',function(e){
    var a=e.target.closest&&e.target.closest('a[href]');
    if(!a||e.defaultPrevented||a.target==='_blank') return;
    var href=a.href; if(!/^https?:/i.test(href)) return;
    var u=new URL(href); var cur=new URL(pageUrl);
    if(u.origin===cur.origin&&u.pathname===cur.pathname&&u.search===cur.search&&u.hash) return; // in-page anchor
    e.preventDefault(); send('navigate',{url:href}); location.href=proxied(href);
  },true);
  document.addEventListener('submit',function(e){
    var f=e.target; if((f.method||'get').toLowerCase()!=='get') return;
    e.preventDefault(); var u=new URL(f.action||pageUrl);
    new FormData(f).forEach(function(v,k){u.searchParams.append(k,v);});
    send('navigate',{url:u.href}); location.href=proxied(u.href);
  },true);
  addEventListener('DOMContentLoaded',function(){send('loaded',{url:pageUrl,title:document.title});});
})();</script>`;

app.get('/proxy', async (req, res) => {
  const frameId = String(req.query.frame || '');
  const device = deviceById[req.query.device] || DEVICES[0];
  let target;
  try { target = normalizeUrl(req.query.url); } catch (e) { return res.status(400).send(e.message); }

  try {
    const upstream = await fetch(target, {
      redirect: 'follow',
      headers: {
        'user-agent': device.userAgent,
        accept: req.headers.accept || 'text/html,*/*',
        'accept-language': req.headers['accept-language'] || 'en-US,en;q=0.9',
      },
    });
    const finalUrl = upstream.url || target;
    const type = upstream.headers.get('content-type') || '';

    if (!type.includes('text/html')) {
      // Non-HTML: stream through untouched (minus framing restrictions).
      res.status(upstream.status);
      if (type) res.set('content-type', type);
      return res.send(Buffer.from(await upstream.arrayBuffer()));
    }

    let html = await upstream.text();
    const base = `<base data-devicelab href="${finalUrl.replace(/"/g, '&quot;')}">`;
    const agent = AGENT(frameId, device);
    const inject = base + agent;
    // Remove any existing <base> and CSP meta tags that would break the preview.
    html = html
      .replace(/<base\b[^>]*>/gi, '')
      .replace(/<meta[^>]+http-equiv=["']?content-security-policy["']?[^>]*>/gi, '');
    if (/<head[^>]*>/i.test(html)) html = html.replace(/<head[^>]*>/i, (m) => m + inject);
    else html = inject + html;

    res.status(upstream.status)
      .set('content-type', 'text/html; charset=utf-8')
      .set('x-devicelab-final-url', finalUrl)
      .set('cache-control', 'no-store')
      .send(html);
  } catch (err) {
    res.status(502).set('content-type', 'text/html').send(
      `<body style="font-family:system-ui;padding:24px;color:#b91c1c">
       <h3>Could not load page</h3><p>${String(err.cause?.message || err.message).replace(/</g, '&lt;')}</p>
       <p style="color:#555">Target: ${target.replace(/</g, '&lt;')}</p></body>`);
  }
});

// --- Real-engine screenshots -------------------------------------------------
app.post('/api/screenshot', async (req, res) => {
  const { url, deviceId, landscape = false, fullPage = false, engine: forced, waitMs = 500 } = req.body || {};
  const device = deviceById[deviceId];
  if (!device) return res.status(400).json({ error: 'Unknown device' });
  let target;
  try { target = normalizeUrl(url); } catch (e) { return res.status(400).json({ error: e.message }); }

  let engine = forced && forced !== 'auto' ? forced : device.engine;
  let browser;
  try { browser = await getBrowser(engine); } catch {
    engine = 'chromium'; // fall back when WebKit/Firefox aren't installed
    browser = await getBrowser(engine);
  }

  const w = landscape ? device.height : device.width;
  const h = landscape ? device.width : device.height;
  const ctxOpts = {
    viewport: { width: w, height: h },
    deviceScaleFactor: Math.min(device.dpr, 3),
    userAgent: device.userAgent,
    hasTouch: device.hasTouch,
  };
  if (engine !== 'firefox') ctxOpts.isMobile = device.isMobile; // Firefox doesn't support isMobile

  const context = await browser.newContext(ctxOpts);
  const page = await context.newPage();
  const logs = [];
  page.on('console', (m) => logs.push({ level: m.type(), text: m.text() }));
  page.on('pageerror', (e) => logs.push({ level: 'error', text: e.message }));
  page.on('requestfailed', (r) => logs.push({ level: 'network', text: `${r.failure()?.errorText || 'failed'} ${r.url()}` }));

  const started = Date.now();
  try {
    const resp = await page.goto(target, { waitUntil: 'load', timeout: 30000 });
    await page.waitForTimeout(Math.min(Number(waitMs) || 0, 5000));
    const loadMs = Date.now() - started;
    const metrics = await page.evaluate(() => ({
      title: document.title,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      hasViewportMeta: !!document.querySelector('meta[name="viewport"]'),
    }));
    const png = await page.screenshot({ fullPage: !!fullPage });
    res.json({
      image: 'data:image/png;base64,' + png.toString('base64'),
      status: resp?.status() ?? null,
      finalUrl: page.url(),
      engine, loadMs, logs,
      checks: {
        horizontalOverflow: metrics.scrollWidth > metrics.innerWidth,
        hasViewportMeta: metrics.hasViewportMeta,
      },
      title: metrics.title,
      viewport: { width: w, height: h, dpr: ctxOpts.deviceScaleFactor },
    });
  } catch (err) {
    res.status(500).json({ error: err.message.split('\n')[0], engine, logs });
  } finally {
    await context.close().catch(() => {});
  }
});

const server = app.listen(PORT, HOST, () => {
  console.log(`DeviceLab running at http://${HOST}:${PORT}`);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    server.close();
    await Promise.all(Object.values(browsers).map((p) => p.then((b) => b.close()).catch(() => {})));
    process.exit(0);
  });
}

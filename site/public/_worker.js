const CONTENT_SIGNAL = 'ai-train=yes, search=yes, ai-input=yes';
const REFERRER_POLICY = 'strict-origin-when-cross-origin';

function parseQuality(rawParams) {
  for (const param of rawParams) {
    const eq = param.indexOf('=');
    if (eq === -1) continue;
    const key = param.slice(0, eq).trim().toLowerCase();
    if (key !== 'q') continue;
    const val = Number.parseFloat(param.slice(eq + 1).trim());
    if (!Number.isFinite(val) || val < 0) return 0;
    return val > 1 ? 1 : val;
  }
  return 1;
}

function prefersMarkdown(acceptHeader) {
  if (!acceptHeader) return false;
  let mdQ = 0;
  let htmlQ = null;
  for (const part of acceptHeader.split(',')) {
    const segments = part.split(';');
    const type = segments[0].trim().toLowerCase();
    if (type !== 'text/markdown' && type !== 'text/html') continue;
    const q = parseQuality(segments.slice(1));
    if (type === 'text/markdown') {
      if (q > mdQ) mdQ = q;
    } else if (htmlQ === null || q > htmlQ) {
      htmlQ = q;
    }
  }
  return mdQ > 0 && (htmlQ === null || mdQ >= htmlQ);
}

function canonicalHtmlUrl(origin, mdPathname) {
  if (mdPathname === '/index.md') return `${origin}/`;
  if (mdPathname.endsWith('.md')) return `${origin}${mdPathname.slice(0, -3)}/`;
  return `${origin}${mdPathname}`;
}

function mdPathForHtml(pathname) {
  if (pathname === '/' || pathname === '/index.html') return '/index.md';
  let clean = pathname;
  if (clean.endsWith('/index.html')) {
    clean = clean.slice(0, -'/index.html'.length);
  }
  clean = clean.replace(/\/+$/, '');
  if (!clean) return '/index.md';
  const lastSegment = clean.slice(clean.lastIndexOf('/') + 1);
  if (lastSegment.includes('.')) return null;
  return `${clean}.md`;
}

function isHtmlContentType(headers) {
  return (headers.get('content-type') || '').toLowerCase().includes('text/html');
}

function appendVaryAccept(headers) {
  const existing = headers.get('vary');
  if (!existing) {
    headers.set('Vary', 'Accept');
    return;
  }
  const tokens = existing
    .split(',')
    .map((v) => v.trim().toLowerCase())
    .filter(Boolean);
  if (!tokens.includes('accept')) {
    headers.set('Vary', `${existing}, Accept`);
  }
}

async function formatMarkdownResponse(res, request, origin, lookupPath) {
  const headers = new Headers(res.headers);
  headers.set('Content-Type', 'text/markdown; charset=utf-8');
  appendVaryAccept(headers);
  headers.set('Content-Signal', CONTENT_SIGNAL);
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', REFERRER_POLICY);
  headers.set(
    'Link',
    `<${canonicalHtmlUrl(origin, lookupPath)}>; rel="canonical", </llms.txt>; rel="alternate"; type="text/markdown"`
  );

  let body = res.body;
  const contentLength = headers.get('content-length');
  if (contentLength !== null && /^\d+$/.test(contentLength.trim())) {
    const bytes = Number.parseInt(contentLength.trim(), 10);
    headers.set('x-markdown-tokens', String(Math.max(1, Math.ceil(bytes / 4))));
  } else if (request.method === 'GET') {
    const buf = await res.arrayBuffer();
    headers.set('x-markdown-tokens', String(Math.max(1, Math.ceil(buf.byteLength / 4))));
    body = buf;
  }

  return new Response(request.method === 'HEAD' ? null : body, {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}

async function fetchMarkdownAsset(env, origin, lookupPath, method) {
  const assetUrl = new URL(lookupPath, origin);
  const res = await env.ASSETS.fetch(new Request(assetUrl, { method }));
  if (res.status === 200 && !isHtmlContentType(res.headers)) {
    return res;
  }
  return null;
}

export default {
  async fetch(request, env) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return env.ASSETS.fetch(request);
    }

    const url = new URL(request.url);
    const { pathname, origin } = url;

    // 0. Legacy path redirects (301 preserves URL fragments in browsers)
    if (pathname === '/docs/place/groups-and-views' || pathname === '/docs/place/groups-and-views/') {
      return Response.redirect(new URL(`/docs/place/groups-and-controllers/${url.search}`, origin), 301);
    }
    if (
      pathname === '/docs/place/groups-and-views.md' ||
      pathname === '/docs/place/groups-and-views/index.md'
    ) {
      return Response.redirect(new URL(`/docs/place/groups-and-controllers.md${url.search}`, origin), 301);
    }

    // 1. Direct .md requests (supports both /page.md and /page/index.md)
    if (pathname.endsWith('.md')) {
      const lookupPath =
        pathname.endsWith('/index.md') && pathname !== '/index.md'
          ? `${pathname.slice(0, -'/index.md'.length)}.md`
          : pathname;
      const mdRes = await fetchMarkdownAsset(env, origin, lookupPath, request.method);
      if (mdRes) {
        return formatMarkdownResponse(mdRes, request, origin, lookupPath);
      }
      return env.ASSETS.fetch(request);
    }

    // 2. Content negotiation via Accept: text/markdown
    const mdPath = mdPathForHtml(pathname);
    if (mdPath && prefersMarkdown(request.headers.get('accept'))) {
      const mdRes = await fetchMarkdownAsset(env, origin, mdPath, request.method);
      if (mdRes) {
        return formatMarkdownResponse(mdRes, request, origin, mdPath);
      }
    }

    // 3. Default HTML / asset response
    const res = await env.ASSETS.fetch(request);
    if (res.status === 200 && isHtmlContentType(res.headers)) {
      const headers = new Headers(res.headers);
      appendVaryAccept(headers);
      headers.set('X-Content-Type-Options', 'nosniff');
      headers.set('Referrer-Policy', REFERRER_POLICY);
      headers.set(
        'Link',
        mdPath
          ? `<${mdPath}>; rel="alternate"; type="text/markdown", </llms.txt>; rel="alternate"; type="text/markdown"`
          : '</llms.txt>; rel="alternate"; type="text/markdown"'
      );
      return new Response(res.body, {
        status: res.status,
        statusText: res.statusText,
        headers,
      });
    }
    return res;
  },
};

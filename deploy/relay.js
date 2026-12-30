// A Fly Sprite can't have its own domain, and it sleeps when nobody is using it. This Cloudflare Worker answers
// spool.timidan.xyz: it opens the pages at once (deploy/pages.py gathers them) and wakes the Sprite while someone
// reads. Everything else, from captions to backup, is passed on to the Sprite.
// Logs stay off: this carries people's diaries.
const SPRITE = 'https://spool-editor-b6vmx.sprites.app';
const PAGES = ['/', '/record', '/record/', '/privacy', '/privacy/'];
const SOUNDS = new Set(['/note-1.mp3', '/note-2.mp3', '/note-3.mp3', '/note-4.mp3', '/note-5.mp3', '/example.mp3']);

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.protocol === 'http:') { url.protocol = 'https:'; return Response.redirect(url.href, 301); }
    if (PAGES.includes(url.pathname) && ['GET', 'HEAD'].includes(request.method)) {
      ctx.waitUntil(fetch(SPRITE + '/health', {cache: 'no-store'}).catch(() => {}));
      return env.ASSETS.fetch(request);
    }
    const needsSprite = url.pathname.startsWith('/api/') || url.pathname === '/health' || SOUNDS.has(url.pathname);
    if (!needsSprite) {
      if (request.method === 'GET' || request.method === 'HEAD') {
        const page = await env.ASSETS.fetch(new Request(new URL('/404.html', request.url)));
        return new Response(request.method === 'HEAD' ? null : page.body, {status: 404, headers: page.headers});
      }
      return new Response('Not found', {status: 404});
    }
    const headers = new Headers(request.headers);
    headers.delete('Host');
    headers.set('X-Spool-Relay', env.RELAY_KEY);
    headers.set('X-Spool-Visitor', request.headers.get('CF-Connecting-IP') || '');
    try {
      const reply = await fetch(SPRITE + url.pathname + url.search,
        {method: request.method, headers, body: request.body, redirect: 'manual', cache: 'no-store'});
      if (request.method === 'GET' && reply.status === 404 &&
          !url.pathname.startsWith('/api/') && url.pathname !== '/health') {
        const page = await env.ASSETS.fetch(new Request(new URL('/404.html', request.url)));
        return new Response(page.body, {status: 404, headers: page.headers});
      }
      return reply;
    } catch {
      return Response.json({detail: 'Spool is unavailable. Your notes are safe on this device.'}, {status: 503});
    }
  },
};

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const API = 'https://api.redgifs.com/v2';

let TOKEN = '';
let TOKEN_AT = 0;
const SEARCH = new Map();
const ORDERS = ['score', 'trending', 'top', 'top7', 'top28', 'latest'];

const sleep = ms => new Promise(r => setTimeout(r, ms));
const delayOf = t => { try { const d = JSON.parse(t).error.delay; return typeof d === 'number' ? d : 0; } catch { return 0; } };

async function call(url, opts, tries, budget) {
  const t0 = Date.now();
  let last = { status: 500, body: 'no attempt' };
  for (let i = 0; i < tries; i++) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 9000);
    try {
      const r = await fetch(url, { ...opts, signal: ctl.signal });
      const body = await r.text();
      last = { status: r.status, body };
      if (r.status !== 429) return last;
      const wait = Math.min(Math.max(delayOf(body), 900), 6000);
      if (Date.now() - t0 + wait > budget) return last;
      await sleep(wait);
    } catch {
      return { status: 504, body: 'timeout' };
    } finally {
      clearTimeout(timer);
    }
  }
  return last;
}

async function token() {
  if (TOKEN && Date.now() - TOKEN_AT < 25 * 60 * 1000) return { tok: TOKEN };
  const r = await call(API + '/auth/temporary', { headers: { 'User-Agent': UA, 'Accept': 'application/json' } }, 3, 12000);
  let tok = '';
  try { tok = JSON.parse(r.body).token; } catch {}
  if (!tok) return { err: r.status + ' ' + r.body.slice(0, 140) };
  TOKEN = tok;
  TOKEN_AT = Date.now();
  return { tok };
}

async function grab(path) {
  for (let a = 0; a < 2; a++) {
    const t = await token();
    if (t.err) return { status: 502, body: 'token: ' + t.err };
    const r = await call(API + path, {
      headers: { 'User-Agent': UA, 'Accept': 'application/json', 'Authorization': 'Bearer ' + t.tok }
    }, 3, 20000);
    if (r.status !== 401) return r;
    TOKEN = '';
  }
  return { status: 401, body: '{"error":"401 after refresh"}' };
}

async function fromSub(sub) {
  const feeds = [
    'https://arctic-shift.photon-reddit.com/api/posts/search?subreddit=' + sub + '&limit=100&sort=desc',
    'https://r.jina.ai/https://www.reddit.com/r/' + sub + '/hot/',
    'https://www.reddit.com/r/' + sub + '/hot.json?limit=100&raw_json=1'
  ];
  const log = [];
  for (const feed of feeds) {
    const r = await call(feed, { headers: { 'User-Agent': UA, 'Accept': 'application/json, text/plain, */*' } }, 1, 9000);
    log.push(feed.split('/')[2] + ' ' + r.status);
    if (r.status !== 200) continue;

    const map = new Map();
    let m;
    const re1 = /redgifs\.com\/(?:watch|ifr)\/([A-Za-z0-9]{5,})/g;
    while ((m = re1.exec(r.body))) {
      const id = m[1].toLowerCase();
      if (!map.has(id)) map.set(id, { id, mp4: '', poster: '' });
    }
    const re2 = /(?:media|v3)\.redgifs\.com\/([A-Za-z0-9]+)\.mp4/g;
    while ((m = re2.exec(r.body))) {
      const name = m[1];
      const id = name.toLowerCase();
      map.set(id, {
        id,
        mp4: 'https://' + m[0].replace(/^https?:\/\//, ''),
        poster: 'https://media.redgifs.com/' + name + '-mobile.jpg'
      });
    }
    const items = Array.from(map.values());
    if (items.length) return { items, log };
  }
  return { items: [], log };
}

async function watchLookup(id) {
  const r = await call('https://www.redgifs.com/watch/' + encodeURIComponent(id), {
    headers: {
      'User-Agent': UA,
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9',
      'sec-fetch-dest': 'document',
      'sec-fetch-mode': 'navigate',
      'sec-fetch-site': 'none',
      'upgrade-insecure-requests': '1'
    }
  }, 1, 8000);
  if (r.status !== 200) return null;
  const m = r.body.match(/(?:media|v3)\.redgifs\.com\/([A-Za-z0-9]+)\.mp4/);
  if (!m) return null;
  return {
    mp4: 'https://' + m[0].replace(/^https?:\/\//, ''),
    poster: 'https://media.redgifs.com/' + m[1] + '-mobile.jpg'
  };
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(204).end();

  const u = new URL(req.url, 'http://x');
  try {
    if (u.searchParams.get('debug')) {
      const r = await grab('/gifs/search?search_text=lesbian&count=1&type=g');
      let n = 0;
      try { n = JSON.parse(r.body).gifs.length; } catch {}
      return res.status(200).send(JSON.stringify({ status: r.status, gifs: n, body: n ? null : r.body.slice(0, 220) }));
    }

    const id = u.searchParams.get('id');
    if (id) {
      let out = await grab('/gifs/' + encodeURIComponent(id));
      if (out.status >= 400) {
        const w = await watchLookup(id);
        if (w) out = { status: 200, body: JSON.stringify({ gif: { id, urls: { sd: w.mp4, hd: w.mp4, poster: w.poster } } }) };
      }
      return res.status(out.status).send(out.body);
    }

    const q = u.searchParams.get('q') || 'lesbian';

    if (q.slice(0, 2).toLowerCase() === 'r/') {
      const subs = q.slice(2).split(',')
        .map(s => s.replace(/^\s*r\//i, '').replace(/[^A-Za-z0-9_+]/g, '').toLowerCase())
        .filter(Boolean)
        .slice(0, 4);
      if (!subs.length) return res.status(200).send(JSON.stringify({ gifs: [] }));

      const ck = 'sub|' + subs.join('+');
      const ch = SEARCH.get(ck);
      if (ch && Date.now() - ch.at < 120000) return res.status(200).send(ch.body);

      const all = new Map();
      const log = [];
      for (const s of subs) {
        const r = await fromSub(s);
        for (const it of r.items) if (!all.has(it.id) || (it.mp4 && !all.get(it.id).mp4)) all.set(it.id, it);
        log.push(s + ':' + r.items.length);
        if (all.size >= 150) break;
      }
      const items = Array.from(all.values());
      if (!items.length) return res.status(200).send(JSON.stringify({ gifs: [], log }));

      for (let i = items.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const t = items[i]; items[i] = items[j]; items[j] = t;
      }
      items.sort(function(a, b){ return (b.mp4 ? 1 : 0) - (a.mp4 ? 1 : 0); });

      const subBody = JSON.stringify({
        gifs: items.slice(0, 100).map(function(x){
          if (!x.mp4) return { id: x.id };
          return { id: x.id, urls: { sd: x.mp4, hd: x.mp4, poster: x.poster } };
        })
      });
      SEARCH.set(ck, { at: Date.now(), body: subBody });
      return res.status(200).send(subBody);
    }

    const o = ORDERS[Math.floor(Math.random() * ORDERS.length)];
    const pg = 1 + Math.floor(Math.random() * 5);
    const key = q + '|' + o + '|' + pg;
    const hit = SEARCH.get(key);
    if (hit && Date.now() - hit.at < 45000) return res.status(200).send(hit.body);

    const out = await grab('/gifs/search?search_text=' + encodeURIComponent(q) + '&count=60&order=' + o + '&type=g&page=' + pg);
    if (out.status === 200) {
      let body = out.body;
      try {
        const j = JSON.parse(body);
        const words = q.toLowerCase().replace(/\{t\}/g, ' ').split(/\s+/).filter(Boolean);
        const hitTag = g => {
          const tags = (g.tags || []).map(t => String(t).toLowerCase());
          return words.some(w => tags.some(t => t === w || t.split(/\s+/).indexOf(w) > -1));
        };
        const good = j.gifs.filter(hitTag);
        if (good.length >= 5) j.gifs = good;
        else if (good.length) j.gifs = good.concat(j.gifs.filter(g => good.indexOf(g) === -1).slice(0, 12));
        else j.gifs = j.gifs.slice(0, 20);
        body = JSON.stringify(j);
      } catch {}
      SEARCH.set(key, { at: Date.now(), body });
      return res.status(200).send(body);
    }
    return res.status(out.status).send(out.body);
  } catch (e) {
    return res.status(502).send(JSON.stringify({ error: String(e).slice(0, 160) }));
  }
}

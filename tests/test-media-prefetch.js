'use strict';

const path = require('path');
const fs = require('fs');
const http = require('http');

function src(file) {
  const root = path.join(__dirname, '..', 'src', file);
  const live = path.join(__dirname, '..', file);
  return require(fs.existsSync(root) ? root : live);
}

const mp = src('media_prefetch.js');
const { start } = src('act_http.js');

let failed = 0;
function check(cond, label) {
  if (cond) console.log(`ok  - ${label}`);
  else { failed += 1; console.error(`FAIL - ${label}`); }
}

check(mp.isSimple({}), 'empty payload is simple');
check(mp.isSimple({ content: 'salut', images: [], links: [] }), 'empty media arrays are simple');
check(!mp.isSimple({ images: [{ url: 'https://cdn.discordapp.com/a.png' }] }), 'an image is not simple');
check(!mp.isSimple({ links: [{ url: 'https://example.com/x.pdf' }] }), 'a link is not simple');
check(!mp.isSimple({ referenced: { videos: [{ url: 'https://cdn.discordapp.com/a.mp4' }] } }), 'referenced video is not simple');
check(mp.isSimple({ recent: [{ images: [{ url: 'https://cdn.discordapp.com/a.png' }] }] }), 'recent-only media still counts as simple (current message has none)');

check(mp.isHttpUrl('https://example.com/a.png') === true, 'public https is allowed');
check(mp.isHttpUrl('http://127.0.0.1/a') === true, 'isHttpUrl is syntactic; SSRF stays in the fetch scripts');
check(mp.isHttpUrl('https://user:pass@example.com/a') === false, 'userinfo is rejected');
check(mp.isHttpUrl('ftp://example.com/a') === false, 'non-http is rejected');

check(mp.kindFromUrl('https://cdn.example/a.PNG', 'image') === 'image', 'hint image wins');
check(mp.kindFromUrl('https://cdn.example/clip.mp4') === 'video', 'mp4 is video');
check(mp.kindFromUrl('https://www.youtube.com/watch?v=abc') === 'video', 'YouTube is video');
check(mp.kindFromUrl('https://youtu.be/abc') === 'video', 'youtu.be is video');
check(mp.kindFromUrl('https://example.com/doc.pdf') === 'file', 'pdf is file');

const jobs = mp.collectJobs({
  images: [{ url: 'https://cdn.discordapp.com/a.png' }],
  videos: [{ url: 'https://cdn.discordapp.com/a.mp4' }],
  files: [{ url: 'https://cdn.discordapp.com/a.pdf' }],
  links: [{ url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw' }, { url: 'https://example.com/x.png' }],
  referenced: { files: [{ url: 'https://cdn.discordapp.com/a.pdf' }] },
});
check(jobs.some((j) => j.kind === 'image' && j.url.endsWith('a.png')), 'collects payload images');
check(jobs.some((j) => j.kind === 'video' && j.url.endsWith('a.mp4')), 'collects payload videos');
check(jobs.some((j) => j.kind === 'file' && j.url.endsWith('a.pdf')), 'collects payload files once');
check(jobs.filter((j) => j.url.endsWith('a.pdf')).length === 1, 'dedupes the same file url');
check(jobs.some((j) => j.kind === 'video' && j.url.includes('youtube.com')), 'link to YouTube is a video job');
check(jobs.every((j) => j.url && j.kind), 'every job has kind+url');

const dropped = mp.collectJobs({
  links: [
    { url: 'https://evil.example/a?x=1#user:pass@not' },
    { url: 'javascript:alert(1)' },
    { url: 'https://user:secret@example.com/a.pdf' },
  ],
});
check(dropped.every((j) => !String(j.url).includes('secret') && !j.url.startsWith('javascript:')), 'drops credentialed and non-http links');

const many = mp.collectJobs({
  images: Array.from({ length: 8 }, (_, i) => ({ url: `https://cdn.example/${i}.png` })),
  videos: Array.from({ length: 5 }, (_, i) => ({ url: `https://cdn.example/${i}.mp4` })),
});
check(many.filter((j) => j.kind === 'image').length === 4, 'caps images at 4');
check(many.filter((j) => j.kind === 'video').length === 2, 'caps videos at 2');

const q = new mp.PrefetchQueue({ max: 3, now: () => 42 });
check(q.enqueue(mp.collectJobs({ images: [{ url: 'https://cdn.example/a.png' }] })) === 1, 'enqueue adds one');
check(q.enqueue(mp.collectJobs({ images: [{ url: 'https://cdn.example/a.png' }] })) === 0, 'enqueue dedupes');
check(q.size === 1, 'queue size 1 after dedupe');
q.enqueue([
  { kind: 'file', url: 'https://cdn.example/b.pdf' },
  { kind: 'video', url: 'https://cdn.example/c.mp4' },
  { kind: 'file', url: 'https://cdn.example/d.pdf' },
]);
check(q.size === 3, 'queue is capped at max 3 (oldest dropped)');
const claimed = q.claim(2);
check(claimed.length === 2 && q.size === 1, 'claim(2) returns two and leaves one');
check(!JSON.stringify(claimed).includes('secret'), 'claimed jobs have no leaked secrets');

const payload = {
  images: [{ url: 'https://cdn.example/z.png' }],
  content: 'regarde',
};
const q2 = new mp.PrefetchQueue();
mp.applyPayloadFlags(payload, q2);
check(payload.simple === false && payload.media_prefetch === true && q2.size === 1, 'applyPayloadFlags sets simple=false and queues');
const plain = { content: 'salut' };
mp.applyPayloadFlags(plain, q2);
check(plain.simple === true && plain.media_prefetch === false, 'plain text is simple and does not queue');

function req(port, opts) {
  return new Promise((resolve, reject) => {
    const r = http.request({ hostname: '127.0.0.1', port, method: opts.method, path: opts.path, headers: opts.headers || {} }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(body); } catch { /* ignore */ }
        resolve({ status: res.statusCode, json, body });
      });
    });
    r.on('error', reject);
    if (opts.body) r.write(opts.body);
    r.end();
  });
}

(async () => {
  process.env.ACT_HTTP = 'on';
  process.env.ACT_SHARED_SECRET = 'test-prefetch-secret';
  process.env.ACT_HTTP_HOST = '127.0.0.1';
  process.env.PORT = '0';
  const queue = new mp.PrefetchQueue();
  queue.enqueue([{ kind: 'image', url: 'https://cdn.example/prefetch.png' }]);
  const logs = [];
  const server = start({ log: (m) => logs.push(m), getReady: () => true, prefetchQueue: queue });
  if (!server) {
    check(false, 'act-http server started');
  } else {
    await new Promise((resolve) => server.on('listening', resolve));
    const port = server.address().port;
    const noAuth = await req(port, { method: 'GET', path: '/prefetch' });
    check(noAuth.status === 401, `GET /prefetch without bearer is 401 (got ${noAuth.status})`);
    const auth = { authorization: 'Bearer test-prefetch-secret' };
    const got = await req(port, { method: 'GET', path: '/prefetch?limit=2', headers: auth });
    check(got.status === 200 && got.json && got.json.ok === true, 'GET /prefetch with bearer is 200');
    check(Array.isArray(got.json.jobs) && got.json.jobs.length === 1, 'claim returns the queued job');
    check(got.json.jobs[0].kind === 'image' && got.json.jobs[0].url === 'https://cdn.example/prefetch.png', 'job url is given only over auth');
    check(!logs.some((m) => /prefetch\.png/.test(m)), 'server logs do not print the url');
    const empty = await req(port, { method: 'GET', path: '/prefetch', headers: auth });
    check(empty.json.jobs.length === 0, 'second claim is empty');
    server.close();
  }

  if (failed) {
    console.error(`\n${failed} test(s) failed`);
    process.exit(1);
  }
  console.log('\nAll media-prefetch tests passed.');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});

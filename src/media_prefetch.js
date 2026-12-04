'use strict';

/**
 * Box-side media prefetch queue + payload helpers.
 * Fly only stores a tiny in-memory list of already-validated payload URLs.
 * Heavy download/transcode/whisper stays on the routine box, never on the
 * 256MB Fly machine. URLs are never logged.
 */

const MAX_QUEUE = 8;
const MAX_PER_KIND = Object.freeze({ image: 4, video: 2, file: 2 });

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp)(?:$|[?#])/i;
const VIDEO_EXT = /\.(mp4|m4v|mov|webm|qt)(?:$|[?#])/i;
const VIDEO_HOST = /(^|\.)(youtube|youtu\.be|tiktok|vimeo|twitter|x\.com|giphy|tenor)(\.|$)/i;

function isHttpUrl(raw) {
  if (typeof raw !== 'string') return false;
  const s = raw.trim();
  if (!s || s.length > 2000) return false;
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    if (u.username || u.password) return false;
    return true;
  } catch {
    return false;
  }
}

function kindFromUrl(url, hint) {
  if (hint === 'image' || hint === 'video' || hint === 'file') return hint;
  const path = String(url).split(/[?#]/, 1)[0];
  if (IMAGE_EXT.test(path)) return 'image';
  if (VIDEO_EXT.test(path)) return 'video';
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (host === 'youtu.be' || host === 'x.com' || VIDEO_HOST.test(host)) return 'video';
  } catch { /* ignore */ }
  return 'file';
}

function hasAny(list) {
  return Array.isArray(list) && list.length > 0;
}

/** An embed that carries a picture/video is not "text only", even if its URL list was capped. */
function embedsHaveMedia(list) {
  return Array.isArray(list) && list.some((e) => e && (e.image || e.thumbnail || e.video));
}

function isSimple(payload) {
  if (!payload || typeof payload !== 'object') return true;
  const ref = payload.referenced || {};
  return !embedsHaveMedia(payload.embeds)
    && !embedsHaveMedia(ref.embeds)
    && !hasAny(payload.images)
    && !hasAny(payload.videos)
    && !hasAny(payload.files)
    && !hasAny(payload.links)
    && !hasAny(ref.images)
    && !hasAny(ref.videos)
    && !hasAny(ref.files)
    && !hasAny(ref.links);
}

function pushUrl(jobs, seen, counts, url, hint) {
  if (!isHttpUrl(url)) return;
  const kind = kindFromUrl(url, hint);
  const key = `${kind}:${url}`;
  if (seen.has(key)) return;
  if ((counts[kind] || 0) >= (MAX_PER_KIND[kind] || 0)) return;
  seen.add(key);
  counts[kind] = (counts[kind] || 0) + 1;
  jobs.push({ kind, url });
}

function collectFromBag(jobs, seen, counts, bag, hint) {
  if (!Array.isArray(bag)) return;
  for (const item of bag) {
    const url = typeof item === 'string' ? item : (item && item.url);
    pushUrl(jobs, seen, counts, url, hint);
  }
}

function collectJobs(payload) {
  const jobs = [];
  const seen = new Set();
  const counts = { image: 0, video: 0, file: 0 };
  if (!payload || typeof payload !== 'object') return jobs;
  const ref = payload.referenced || {};
  collectFromBag(jobs, seen, counts, payload.images, 'image');
  collectFromBag(jobs, seen, counts, ref.images, 'image');
  collectFromBag(jobs, seen, counts, payload.videos, 'video');
  collectFromBag(jobs, seen, counts, ref.videos, 'video');
  collectFromBag(jobs, seen, counts, payload.files, 'file');
  collectFromBag(jobs, seen, counts, ref.files, 'file');
  collectFromBag(jobs, seen, counts, payload.links, null);
  collectFromBag(jobs, seen, counts, ref.links, null);
  return jobs;
}

class PrefetchQueue {
  constructor({ max = MAX_QUEUE, now = () => Date.now() } = {}) {
    this.max = max;
    this._now = now;
    this._jobs = [];
  }

  get size() {
    return this._jobs.length;
  }

  enqueue(jobs) {
    if (!Array.isArray(jobs) || !jobs.length) return 0;
    const have = new Set(this._jobs.map((j) => `${j.kind}:${j.url}`));
    let added = 0;
    for (const job of jobs) {
      if (!job || !isHttpUrl(job.url)) continue;
      const kind = kindFromUrl(job.url, job.kind);
      const key = `${kind}:${job.url}`;
      if (have.has(key)) continue;
      if (this._jobs.length >= this.max) this._jobs.shift();
      this._jobs.push({ kind, url: job.url, enqueuedAt: this._now() });
      have.add(key);
      added += 1;
    }
    return added;
  }

  claim(limit = 2) {
    const n = Math.max(0, Math.min(4, Number(limit) || 2));
    return this._jobs.splice(0, n);
  }

  clear() {
    this._jobs = [];
  }
}

const defaultQueue = new PrefetchQueue();

function getQueue() {
  return defaultQueue;
}

function applyPayloadFlags(payload, queue = defaultQueue) {
  if (!payload || typeof payload !== 'object') return payload;
  payload.simple = isSimple(payload);
  const jobs = collectJobs(payload);
  if (!jobs.length) {
    payload.media_prefetch = false;
    return payload;
  }
  const added = queue.enqueue(jobs);
  payload.media_prefetch = added > 0;
  return payload;
}

module.exports = {
  MAX_QUEUE,
  MAX_PER_KIND,
  isHttpUrl,
  kindFromUrl,
  isSimple,
  collectJobs,
  PrefetchQueue,
  getQueue,
  applyPayloadFlags,
};

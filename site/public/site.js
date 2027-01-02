'use strict';

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

function plainClick(event) {
  return !event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

function showVideoDuration(badge, duration) {
  if (!badge?.hidden || !Number.isFinite(duration) || duration <= 0) return false;
  const total = Math.max(1, Math.round(duration));
  if (!Number.isSafeInteger(total)) return false;
  const pad = (value) => String(value).padStart(2, '0');
  const minutes = Math.floor(total / 60);
  const hours = Math.floor(minutes / 60);
  badge.textContent = hours ? `${hours}:${pad(minutes % 60)}:${pad(total % 60)}` : `${minutes}:${pad(total % 60)}`;
  badge.hidden = false;
  const link = badge.parentElement;
  link.setAttribute('aria-label', `${link.getAttribute('aria-label')} · Durée ${badge.textContent}`);
  return true;
}

function initializeVideoDurations(thread, viewer) {
  const badges = [...thread.querySelectorAll('.context-media-duration')];
  const missing = badges.filter((badge) => !showVideoDuration(badge, Number(badge.dataset.seconds)));
  if (!missing.length || typeof IntersectionObserver !== 'function' || navigator.connection?.saveData) return;

  const probe = document.createElement('video');
  probe.preload = 'metadata';
  const visible = new Set();
  let reading = null;
  let timer;

  function stopReading() {
    if (!reading) return;
    reading = null;
    clearTimeout(timer);
    probe.removeAttribute('src');
    probe.load();
  }

  function readNext() {
    if (reading || viewer.open) return;
    for (const link of visible) {
      visible.delete(link);
      observer.unobserve(link);
      const badge = link.querySelector('.context-media-duration');
      if (!badge.hidden) continue;
      reading = badge;
      probe.src = link.href;
      timer = setTimeout(finish, 5000);
      break;
    }
  }

  function finish(duration) {
    if (!reading) return;
    showVideoDuration(reading, duration);
    stopReading();
    readNext();
  }

  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting) visible.add(entry.target);
      else visible.delete(entry.target);
    }
    readNext();
  });
  probe.addEventListener('loadedmetadata', () => finish(probe.duration));
  probe.addEventListener('error', () => finish());
  viewer.addEventListener('close', readNext);
  for (const badge of missing) observer.observe(badge.parentElement);

  return () => {
    observer.disconnect();
    observer.takeRecords();
    viewer.removeEventListener('close', readNext);
    visible.clear();
    stopReading();
  };
}

let cleanupVideoDurations;

function initializeContextMedia(root) {
  cleanupVideoDurations?.();
  const thread = root.querySelector('.context-thread');
  const viewer = root.querySelector('.context-media-viewer');
  cleanupVideoDurations = thread && viewer ? initializeVideoDurations(thread, viewer) : undefined;
  if (!thread || !viewer) return;

  function previewFailed(image) {
    const link = image.closest('[data-context-media]');
    if (!link) return;
    if (!link.hasAttribute('data-media-video') && image.src !== link.href) {
      image.src = link.href;
      return;
    }
    image.hidden = true;
    link.querySelector('.context-media-label').hidden = false;
  }
  thread.addEventListener('error', (event) => {
    if (event.target instanceof HTMLImageElement) previewFailed(event.target);
  }, true);
  for (const image of thread.querySelectorAll('[data-context-media] img')) {
    if (image.complete && !image.naturalWidth) previewFailed(image);
  }

  if (typeof viewer.showModal !== 'function') return;
  const photo = viewer.querySelector('img');
  const video = viewer.querySelector('video');
  const title = viewer.querySelector('h2');
  const status = viewer.querySelector('[role="status"]');
  const original = viewer.querySelector('a');
  let opener = null;
  let active = null;
  thread.addEventListener('click', (event) => {
    const link = event.target.closest?.('[data-context-media]');
    if (!link || !plainClick(event)) return;
    event.preventDefault();
    opener = link;
    const playsVideo = link.hasAttribute('data-media-video');
    active = playsVideo ? video : photo;
    title.textContent = link.dataset.mediaTitle;
    original.href = link.href;
    photo.alt = link.dataset.mediaDescription;
    video.setAttribute('aria-label', link.dataset.mediaDescription);
    video.loop = link.hasAttribute('data-media-loop');
    video.muted = video.loop;
    active.hidden = !playsVideo;
    status.textContent = 'Chargement…';
    status.hidden = playsVideo;
    viewer.showModal();
    active.src = link.href;
    if (playsVideo && (!video.loop || !reducedMotion.matches)) video.play().catch(() => {});
  });
  photo.addEventListener('load', () => {
    if (!viewer.open || active !== photo) return;
    photo.hidden = false;
    status.hidden = true;
  });
  function mediaFailed(event) {
    if (!viewer.open || event.currentTarget !== active) return;
    active.hidden = true;
    status.textContent = 'Impossible de charger le fichier.';
    status.hidden = false;
  }
  photo.addEventListener('error', mediaFailed);
  video.addEventListener('error', mediaFailed);
  video.addEventListener('loadedmetadata', () => {
    if (viewer.open && active === video) showVideoDuration(opener.querySelector('.context-media-duration'), video.duration);
  });
  viewer.addEventListener('click', (event) => { if (event.target === viewer) viewer.close(); });
  viewer.addEventListener('close', () => {
    if (active) {
      active.hidden = true;
      active.removeAttribute('src');
      if (active === video) video.load();
      active = null;
    }
    opener?.focus({ preventScroll: true });
    opener = null;
  });
}

// Onglets (tableau des parties) : un volet visible à la fois, flèches au clavier.
function initializeTabs(root) {
  for (const box of root.querySelectorAll('[data-tabs]')) {
    const tabs = [...box.querySelectorAll('[role="tab"]')];
    const show = (tab) => {
      for (const t of tabs) {
        const on = t === tab;
        t.classList.toggle('on', on);
        t.setAttribute('aria-selected', String(on));
        t.tabIndex = on ? 0 : -1;
        document.getElementById(t.getAttribute('aria-controls')).hidden = !on;
      }
    };
    tabs.forEach((tab, i) => {
      tab.addEventListener('click', () => show(tab));
      tab.addEventListener('keydown', (event) => {
        const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
        if (!step) return;
        const next = tabs[(i + step + tabs.length) % tabs.length];
        show(next);
        next.focus();
      });
    });
  }
}

// Rangée qui défile : flèches seulement s'il y a de quoi défiler.
function initializeShelves(root) {
  for (const shelf of root.querySelectorAll('[data-shelf]')) {
    const list = shelf.querySelector('ul');
    const nav = shelf.querySelector('.shelf-nav');
    const [back, on] = nav.children;
    const update = () => {
      nav.hidden = list.scrollWidth <= list.clientWidth + 2;
      back.disabled = list.scrollLeft < 4;
      on.disabled = list.scrollLeft + list.clientWidth > list.scrollWidth - 4;
    };
    const move = (way) => list.scrollBy({ left: way * list.clientWidth * .8, behavior: reducedMotion.matches ? 'auto' : 'smooth' });
    back.addEventListener('click', () => move(-1));
    on.addEventListener('click', () => move(1));
    list.addEventListener('scroll', update, { passive: true });
    if (typeof ResizeObserver === 'function') new ResizeObserver(update).observe(list); else update();
  }
}

function initializeContent(root, how) {
  initializeContextMedia(root);
  initializeTabs(root);
  initializeShelves(root);
  window.initializeCasino?.(root, how);
  if (!navigator.clipboard?.writeText) return;
  const status = root.querySelector('#copie-statut');
  for (const button of root.querySelectorAll('button[data-copy]')) {
    let timer;
    button.hidden = false;
    button.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(button.dataset.copy);
        status.textContent = button.dataset.copy + ' copié';
        button.textContent = 'Copié';
      } catch {
        status.textContent = 'Copie impossible';
        button.textContent = 'Copie impossible';
      }
      clearTimeout(timer);
      timer = setTimeout(() => { button.textContent = 'Copier'; }, 1800);
    });
  }
}

function samePage(a, b) { return a.pathname === b.pathname && a.search === b.search; }
function siteDestination(url) {
  return url.protocol === location.protocol && url.origin === location.origin
    && !/^\/(?:auth|login|logout)(?:\/|$)/.test(url.pathname);
}

function updateRanking(main, content) {
  const rows = main.querySelector('.lb tbody');
  const nextRows = content.querySelector('.lb tbody');
  const source = main.querySelector('.ranking-source');
  const nextSource = content.querySelector('.ranking-source');
  const activity = main.querySelector('.ranking-activity');
  const nextActivity = content.querySelector('.ranking-activity');
  const tabs = [...main.querySelectorAll('.ranking-periods .tab')];
  const nextTab = content.querySelector('.ranking-periods [aria-current]');
  const tab = tabs.find((link) => link.getAttribute('href') === nextTab?.getAttribute('href'));
  const indicator = main.querySelector('.period-indicator');
  if (!rows || !nextRows || !source || !nextSource || !activity || !nextActivity || !tab || !indicator) return false;

  const motion = !reducedMotion.matches;
  const start = motion ? indicator.getBoundingClientRect() : null;
  const previous = new Map();
  if (motion) {
    for (const bar of rows.querySelectorAll('.barcell i')) {
      const ratio = bar.getBoundingClientRect().width / (bar.parentElement.getBoundingClientRect().width || 1);
      previous.set(bar.closest('tr').dataset.memberId, ratio);
    }
  }

  const openCharts = [...activity.querySelectorAll('details')].map((detail) => detail.open);
  nextActivity.querySelectorAll('details').forEach((detail, i) => { detail.open = Boolean(openCharts[i]); });
  const refreshActivity = activity.innerHTML !== nextActivity.innerHTML;
  const restoreFocus = rows.contains(document.activeElement) || (refreshActivity && activity.contains(document.activeElement));
  source.textContent = nextSource.textContent;
  if (refreshActivity) {
    nextActivity.classList.add('ranking-updated');
    activity.replaceWith(nextActivity);
  }
  nextRows.classList.add('ranking-updated');
  rows.replaceWith(nextRows);

  for (const link of tabs) {
    link.classList.toggle('on', link === tab);
    if (link === tab) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  indicator.getAnimations?.().forEach((animation) => animation.cancel());
  tab.append(indicator);
  if (restoreFocus) tab.focus({ preventScroll: true });

  if (motion) {
    const end = indicator.getBoundingClientRect();
    const easing = 'cubic-bezier(.22, 1, .36, 1)';
    indicator.animate?.([
      { transform: `translate(${start.left - end.left}px, ${start.top - end.top}px)`, width: start.width + 'px' },
      { transform: 'translate(0, 0)', width: end.width + 'px' },
    ], { duration: 280, easing });
    nextRows.animate?.([{ opacity: .58 }, { opacity: 1 }], { duration: 200, easing });
    for (const bar of nextRows.querySelectorAll('.barcell i')) {
      const from = (previous.get(bar.closest('tr').dataset.memberId) ?? 0) * 100;
      bar.animate?.([{ width: from + '%' }, { width: bar.style.width }], { duration: 390, easing });
    }
  }
  return true;
}

// Le menu, l'en-tête et la barre du bas restent en place d'une page à l'autre : on y reporte l'onglet ouvert et le portefeuille.
function syncShell(page, kept) {
  const current = new Set([...page.querySelectorAll('[data-shell] a[aria-current]')].map((a) => a.getAttribute('href')));
  for (const link of document.querySelectorAll('[data-shell] a')) {
    if (current.has(link.getAttribute('href')) && !link.matches('.royaume')) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  document.querySelector('.rail-tile.royaume')?.classList.toggle('on', Boolean(page.querySelector('.rail-tile.royaume.on')));
  const purse = page.querySelector('[data-purse]')?.dataset.purse;
  if (purse && !kept) window.casinoWallet?.draw(JSON.parse(purse)); // page gardée : son solde date, le casino le relit
  closeMenu();
  for (const drop of document.querySelectorAll('details.drop[open]')) drop.open = false;
  document.querySelector('[data-finder][open]')?.close();
}

function setMenu(open) {
  document.body.classList.toggle('menu-open', open);
  document.querySelector('[data-veil]')?.toggleAttribute('hidden', !open);
  document.querySelector('[data-menu]')?.setAttribute('aria-expanded', String(open));
}
function closeMenu() { if (document.body.classList.contains('menu-open')) setMenu(false); }

// Menu replié (retenu dans un cookie, que le serveur lit pour ne pas sauter au chargement), tiroir du téléphone, recherche, panneaux.
function enableShell() {
  document.addEventListener('click', (event) => {
    const hit = (selector) => event.target.closest?.(selector);
    for (const drop of document.querySelectorAll('details.drop[open]')) if (!drop.contains(event.target)) drop.open = false;
    if (hit('[data-menu]')) setMenu(!document.body.classList.contains('menu-open'));
    else if (hit('[data-veil]')) setMenu(false);
    else if (hit('button[data-rail]')) { // pas [data-rail] seul : <body> le porte aussi, tout clic basculerait le menu
      if (document.body.classList.contains('menu-open')) { setMenu(false); return; }
      const mini = document.querySelector('.rail').offsetWidth > 100; // une fenêtre étroite le réduit d'elle-même
      document.body.dataset.rail = mini ? 'mini' : 'full';
      document.cookie = `cs_rail=${mini ? 'mini' : 'full'}; path=/; max-age=31536000; SameSite=Lax`;
    }
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    closeMenu();
    for (const drop of document.querySelectorAll('details.drop[open]')) { drop.open = false; drop.querySelector('summary').focus(); }
  });

  const finder = document.querySelector('[data-finder]');
  if (!finder?.showModal) return;
  const input = finder.querySelector('input');
  const members = finder.querySelector('[data-members]');
  const links = [...finder.querySelectorAll('a')];
  const key = (text) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
  const sift = () => {
    const q = key(input.value);
    for (const link of links) link.hidden = !key(link.dataset.name).includes(q);
    members.hidden = !q || members.hasAttribute('data-off');
    members.querySelector('span').textContent = `Chercher « ${input.value.trim()} » parmi les membres`;
  };
  const goMembers = () => {
    const link = document.createElement('a');
    link.href = `/membres?q=${encodeURIComponent(input.value.trim())}`;
    document.body.append(link);
    link.click();
    link.remove();
  };
  document.addEventListener('click', (event) => {
    if (!event.target.closest?.('[data-find]')) return;
    input.value = '';
    sift();
    finder.showModal();
    // Au doigt, le clavier ne s'ouvre qu'en touchant le champ (le bouton « Fermer » prend le focus, voir shell.js).
    if (window.matchMedia('(pointer: fine)').matches) input.focus();
  });
  input.addEventListener('input', sift);
  members.addEventListener('click', goMembers);
  finder.querySelector('[data-close]').addEventListener('click', () => finder.close());
  finder.addEventListener('click', (event) => { if (event.target === finder || event.target.closest('a')) finder.close(); });
  finder.querySelector('form').addEventListener('submit', (event) => {
    event.preventDefault();
    const first = input.value.trim() && links.find((link) => !link.hidden);
    if (first) first.click(); else if (input.value.trim() && !members.hasAttribute('data-off')) goMembers();
  });
}

function enableNavigation(main) {
  const progress = document.querySelector('.page-progress');
  const stylesheet = document.querySelector('link[rel="stylesheet"]').getAttribute('href');
  const scrollPositions = new Map();
  const entryPrefix = Date.now();
  let nextEntry = 0;
  let displayedUrl = new URL(location.href);
  let displayedEntry = history.state?.royaumeEntry || entryKey();
  let pending;
  let animation;

  history.replaceState({ ...history.state, royaumeEntry: displayedEntry }, '');
  history.scrollRestoration = 'manual';

  function entryKey() { return entryPrefix + '-' + ++nextEntry; }

  // Pages gardées : on les précharge (celles du casino au calme, les autres dès que la souris ou le doigt vise le lien) et on les
  // affiche sans attendre. Ce qui bouge au casino (solde, partie en cours) est relu juste après par casino.js.
  const pages = new Map(); // adresse -> { at, got }
  const pageKey = (url) => url.pathname + url.search;
  const keepMs = (url) => (!/^\/(casino|arene)$/.test(url.pathname) ? (/^\/(moi|membres\/\d)/.test(url.pathname) ? 5_000 : 60_000) : url.searchParams.has('jeu') ? 30 * 60_000 : 2 * 60_000);
  const keepable = (url) => !url.pathname.startsWith('/admin') && !url.searchParams.has('redirect');
  const images = new Set();
  function warmImage(src) {
    if (images.has(src)) return;
    images.add(src);
    new Image().src = src;
  }
  async function fetchPage(url, signal) {
    const response = await fetch(pageKey(url), { signal, cache: 'no-store', credentials: 'same-origin', headers: { 'X-Navigation': '1' } });
    const type = response.headers.get('content-type') || '';
    return { ok: response.ok, url: response.url, html: type.includes('text/html') ? await response.text() : null };
  }
  function keep(url) {
    const key = pageKey(url);
    const entry = { at: Date.now(), got: fetchPage(url) };
    pages.set(key, entry);
    // Refusée, ailleurs (connexion) ou en panne : rien à garder.
    entry.got.then((got) => {
      if (got.ok && got.html && new URL(got.url).pathname === url.pathname) for (const [src] of got.html.matchAll(/\/static\/[\w-]+\.(?:webp|png)/g)) warmImage(src);
      else if (pages.get(key) === entry) pages.delete(key);
    }, () => { if (pages.get(key) === entry) pages.delete(key); });
    return entry.got;
  }
  const keptFor = (url, ms = keepMs(url)) => { const entry = pages.get(pageKey(url)); return entry && Date.now() - entry.at < ms ? entry.got : null; };
  function intend(event) {
    const link = event.target.closest?.('a[href]');
    if (!link || link.hasAttribute('download') || link.target === '_blank') return;
    const url = new URL(link.href, location.href);
    if (siteDestination(url) && keepable(url) && !samePage(url, displayedUrl) && !keptFor(url, 30_000)) keep(url);
  }
  for (const type of ['pointerover', 'pointerdown', 'focusin']) document.addEventListener(type, intend, { passive: true });
  let warming = false;
  async function warm() {
    if (warming || document.hidden || navigator.connection?.saveData) return;
    const games = [...document.querySelectorAll('.rail a[href^="/casino"], .rail a[href^="/arene"]')].map((a) => new URL(a.href, location.href));
    if (!games.length) return;
    warming = true;
    for (const name of ['plateau', 'cuvette', 'jetons', 'coffre', 'echecs', 'mains']) warmImage(`/static/${name}.webp`);
    for (const url of games) if (!samePage(url, displayedUrl) && !keptFor(url)) await keep(url).catch(() => {});
    warming = false;
  }
  const warmSoon = () => (window.requestIdleCallback ? requestIdleCallback(warm, { timeout: 2000 }) : setTimeout(warm, 800));
  warmSoon();
  function rememberScroll() { scrollPositions.set(displayedEntry, window.scrollY); }
  function setLoading(loading) {
    progress.hidden = !loading;
    if (loading) main.setAttribute('aria-busy', 'true');
    else main.removeAttribute('aria-busy');
  }

  function show(url, savedEntry, { smooth = false, keepTop = 0 } = {}) {
    const currentEntry = history.state?.royaumeEntry;
    if (url.href !== location.href) {
      if (savedEntry) history.replaceState({ royaumeEntry: savedEntry }, '', url.href);
      else history.pushState({ royaumeEntry: entryKey() }, '', url.href);
    } else if (!currentEntry) {
      history.replaceState({ ...history.state, royaumeEntry: savedEntry || entryKey() }, '');
    }
    displayedUrl = url;
    displayedEntry = history.state.royaumeEntry;

    const savedTop = savedEntry ? scrollPositions.get(savedEntry) : undefined;
    if (savedTop !== undefined) {
      window.scrollTo(0, savedTop);
      return;
    }
    const hash = url.hash.slice(1);
    let id = hash;
    try { id = decodeURIComponent(hash); } catch { /* malformed fragment */ }
    const anchor = id && document.getElementById(id);
    if (anchor) {
      anchor.focus({ preventScroll: true });
      anchor.scrollIntoView({ behavior: smooth && !reducedMotion.matches ? 'smooth' : 'auto' });
    } else {
      window.scrollTo(0, keepTop);
    }
  }

  function fullNavigation(url, savedEntry) {
    if (savedEntry || url.href === location.href) location.replace(url.href);
    else location.assign(url.href);
  }

  async function visit(url, savedEntry = null) {
    pending?.abort();
    if (samePage(url, displayedUrl) && (savedEntry || url.hash || displayedUrl.hash)) {
      pending = null;
      setLoading(false);
      rememberScroll();
      show(url, savedEntry, { smooth: !savedEntry });
      return;
    }

    const request = new AbortController();
    pending = request;
    const held = keepable(url) && !samePage(url, displayedUrl) ? keptFor(url) : null;
    const waiting = setTimeout(() => setLoading(true), held ? 150 : 0); // page gardée : la barre ne clignote pas
    try {
      const got = await (held || fetchPage(url, request.signal));
      clearTimeout(waiting);
      if (request.signal.aborted) return;
      const destination = new URL(got.url);
      if (destination.origin !== location.origin) return fullNavigation(url, savedEntry);
      if (url.hash && !destination.hash && siteDestination(destination)) destination.hash = url.hash;
      if (!siteDestination(destination) || got.html === null) return fullNavigation(destination, savedEntry);
      const page = new DOMParser().parseFromString(got.html, 'text/html');
      const content = page.querySelector('.app #contenu');
      // Casino et L'Arène n'ont ni le même menu ni le même thème : on change de maison en rechargeant.
      if (!content || page.body.dataset.area !== document.body.dataset.area || page.querySelector('link[rel="stylesheet"]')?.getAttribute('href') !== stylesheet) {
        return fullNavigation(destination, savedEntry);
      }

      rememberScroll();
      animation?.cancel();
      main.classList.add('page-swapped');
      const keepTop = window.scrollY;
      if (displayedUrl.pathname === '/classement' && destination.pathname === '/classement'
        && updateRanking(main, content)) {
        show(destination, savedEntry, { keepTop });
        return;
      }
      main.querySelector('.context-media-viewer[open]')?.close();
      main.replaceChildren(...content.childNodes);
      document.title = page.title;
      syncShell(page, Boolean(held));
      initializeContent(main, { swapped: true, kept: Boolean(held) });
      setLoading(false);
      main.focus({ preventScroll: true });
      show(destination, savedEntry);
      pollChallenges(); // l’accueil de L’Arène se remplit sans attendre
      if (!reducedMotion.matches) {
        animation = main.animate?.([{ opacity: .85, transform: 'translateY(4px)' }, { opacity: 1, transform: 'translateY(0)' }], {
          duration: 140, easing: 'cubic-bezier(.22, 1, .36, 1)',
        });
      }
    } catch {
      if (!request.signal.aborted) fullNavigation(url, savedEntry);
    } finally {
      clearTimeout(waiting);
      warmSoon();
      if (pending === request) {
        pending = null;
        setLoading(false);
      }
    }
  }

  document.addEventListener('click', (event) => {
    if (!plainClick(event)) return;
    const link = event.target.closest?.('a[href]');
    if (!link || link.hasAttribute('download') || (link.target && link.target !== '_self')) return;
    const url = new URL(link.href, location.href);
    if (!siteDestination(url)) return;
    event.preventDefault();
    visit(url);
  });

  document.addEventListener('submit', (event) => {
    const form = event.target;
    if (event.defaultPrevented || !form.matches('form[method="get"]') || (form.target && form.target !== '_self')) return;
    const url = new URL(form.action, location.href);
    if (!siteDestination(url)) return;
    url.search = new URLSearchParams(new FormData(form, event.submitter || undefined)).toString();
    event.preventDefault();
    visit(url);
  });

  window.addEventListener('popstate', (event) => {
    const url = new URL(location.href);
    if (siteDestination(url)) visit(url, event.state?.royaumeEntry || entryKey());
  });

  // Recheck the session when the browser restores the whole app after leaving it.
  window.addEventListener('pageshow', (event) => { if (event.persisted) location.reload(); });
}

document.addEventListener('click', (event) => {
  const toggle = event.target.closest?.('[data-md-spoiler]');
  if (!toggle) return;
  const content = toggle.nextElementSibling;
  content.hidden = !content.hidden;
  toggle.setAttribute('aria-expanded', String(!content.hidden));
  toggle.textContent = content.hidden ? 'Afficher le spoiler' : 'Masquer le spoiler';
});

initializeContent(document);
const main = document.querySelector('.app #contenu');
if (main) enableShell();
if (main && typeof fetch === 'function' && typeof AbortController === 'function') enableNavigation(main);

// Logs admin : les nouvelles lignes arrivent sans recharger la page (flux /admin/logs/feed).
let logsLive = true;
let logsBusy = false;
let logsOffline = false;

function setLiveState() {
  const button = document.querySelector('[data-live-toggle]');
  if (!button) return;
  const label = button.querySelector('[data-live-label]');
  button.classList.toggle('on', logsLive && !logsOffline);
  button.classList.toggle('err', logsLive && logsOffline);
  button.setAttribute('aria-pressed', String(logsLive));
  if (label) label.textContent = !logsLive ? 'En pause' : (logsOffline ? 'Hors ligne' : 'En direct');
}

document.addEventListener('click', (event) => {
  if (!event.target.closest?.('[data-live-toggle]')) return;
  logsLive = !logsLive;
  setLiveState();
  if (logsLive) pollLogs();
});

// Détails des cartes Routage et Santé.
document.addEventListener('click', (event) => {
  const more = event.target.closest?.('.lg-more');
  if (!more) return;
  const card = more.closest('.lg-card');
  const open = card.classList.toggle('open');
  more.setAttribute('aria-expanded', String(open));
  // Un seul détail ouvert à la fois : la boîte de logs garde sa place.
  if (open) {
    for (const other of document.querySelectorAll('.lg-card.open')) {
      if (other === card) continue;
      other.classList.remove('open');
      other.querySelector('.lg-more')?.setAttribute('aria-expanded', 'false');
    }
  }
});

// Fiches en direct (demandé par le créateur le 28 déc. 2026) : solde et bloc casino relus toutes les 4 s tant que la fiche est à l'écran.
async function pollProfile() {
  const path = location.pathname;
  if (document.hidden || !/^\/(moi|membres\/\d)/.test(path) || !document.querySelector('#casino')) return;
  try {
    const response = await fetch(path, { cache: 'no-store', credentials: 'same-origin', headers: { 'X-Navigation': '1' } });
    if (!response.ok || location.pathname !== path) return;
    const fresh = new DOMParser().parseFromString(await response.text(), 'text/html');
    for (const selector of ['#casino', '.pf-purse']) {
      const [now, next] = [document.querySelector(selector), fresh.querySelector(selector)];
      if (now && next && now.innerHTML !== next.innerHTML) now.innerHTML = next.innerHTML;
    }
  } catch { /* réseau coupé : au prochain tour */ }
}
setInterval(pollProfile, 4000);

// Tables des stats du casino : un clic sur un titre trie la colonne, un second l'inverse.
document.addEventListener('click', (event) => {
  const th = event.target.closest?.('table[data-sortable] th');
  if (!th) return;
  sortTable(th, th.getAttribute('aria-sort') === 'descending' ? 'ascending' : 'descending');
});
function sortTable(th, order) {
  for (const other of th.parentElement.children) other.removeAttribute('aria-sort');
  th.setAttribute('aria-sort', order);
  const body = th.closest('table').tBodies[0];
  const value = (row) => { const cell = row.cells[th.cellIndex]; return cell.dataset.v ?? cell.textContent; };
  const rows = [...body.rows].sort((a, b) => {
    const x = value(a); const y = value(b);
    const diff = Number.isFinite(Number(x)) && Number.isFinite(Number(y)) ? Number(x) - Number(y) : String(x).localeCompare(String(y), 'fr');
    return order === 'ascending' ? diff : -diff;
  });
  body.append(...rows);
}

// Stats du casino en direct : la page redemande chaque seconde, le serveur répond 204 tant que rien n'a changé. Le tri choisi
// et le défilement des tables sont gardés.
let statsBusy = false;
async function pollStats() {
  const page = document.querySelector('.st-page[data-rev]');
  if (!page || statsBusy || document.hidden) return;
  statsBusy = true;
  try {
    const url = new URL(location.href);
    url.searchParams.set('v', page.dataset.rev);
    const response = await fetch(url, { cache: 'no-store', credentials: 'same-origin' });
    if (response.status !== 200) return;
    const next = new DOMParser().parseFromString(await response.text(), 'text/html').querySelector('.st-page[data-rev]');
    if (!next || !page.isConnected) return; // session finie, ou autre page ouverte entre-temps
    const sorted = [...page.querySelectorAll('table')].map((table) => table.querySelector('th[aria-sort]'))
      .map((th) => th && [th.closest('table').closest('section')?.querySelector('h2').textContent, th.cellIndex, th.getAttribute('aria-sort')]).filter(Boolean);
    const opened = [...page.querySelectorAll('details')].map((d) => d.open);
    const rows = [...page.querySelectorAll('.st-row, .st-views')].map((nav) => nav.scrollLeft);
    const scrolls = [...page.querySelectorAll('.st-scroll')].map((box) => [box.closest('section')?.querySelector('h2').textContent, box.scrollLeft, box.scrollTop]);
    page.replaceWith(next);
    next.querySelectorAll('details').forEach((d, i) => { d.open = Boolean(opened[i]); });
    next.querySelectorAll('.st-row, .st-views').forEach((nav, i) => { nav.scrollLeft = rows[i] || 0; });
    const inCard = (title, selector) => [...next.querySelectorAll('section')].find((s) => s.querySelector('h2').textContent === title)?.querySelector(selector);
    for (const [title, column, order] of sorted) {
      const th = inCard(title, 'table[data-sortable]')?.tHead.rows[0].cells[column];
      if (th) sortTable(th, order);
    }
    for (const [title, left, top] of scrolls) inCard(title, '.st-scroll')?.scrollTo(left, top);
  } catch { /* hors ligne : on réessaie */ } finally {
    statsBusy = false;
  }
}
setInterval(pollStats, 1000);

// Accueil de L’Arène : les parties en cours, et le bandeau des défis s’efface (ils sont dans la liste).
const LIVE = { echecs: 'Échecs', puissance4: 'Puissance 4', pfc: 'Pierre-feuille-ciseaux', chaos: 'Chaos' };
function showParties(box, list) {
  const key = JSON.stringify(list);
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  box.hidden = !list.length;
  box.querySelector('ul').replaceChildren(...list.map((p) => {
    const row = document.createElement('li');
    const link = document.createElement('a');
    link.href = `/arene?jeu=${p.jeu}`;
    if (p.mine) link.className = 'mine';
    const art = document.createElement('img');
    art.src = document.querySelector(`.cs-poster-${p.jeu} img`)?.src || '';
    art.alt = '';
    const text = document.createElement('span');
    const name = document.createElement('strong');
    name.textContent = `${LIVE[p.jeu]} · ${p.title}`;
    const state = document.createElement('small');
    state.textContent = `${p.text}${p.stake ? ` · ${p.stake.toLocaleString('fr-FR')} ROY` : ''}`;
    text.append(name, state);
    link.append(art, text);
    row.append(link);
    return row;
  }));
}

// Défis reçus : un bandeau sur toutes les pages, sauf sur celle du jeu concerné, où le défi s'affiche déjà.
const CHALLENGES = { echecs: 'aux échecs', puissance4: 'au puissance 4', pfc: 'à pierre-feuille-ciseaux' };
const hiddenChallenges = new Set();
let challengeBox = null;
async function pollChallenges() {
  if (document.hidden || !document.querySelector('a[href^="/casino"], a[href^="/arene"]')) return;
  let data;
  try {
    const response = await fetch('/casino/api', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'defis' }) });
    data = await response.json();
  } catch { return; } // hors ligne ou session finie
  const parties = document.querySelector('[data-parties]');
  if (parties) showParties(parties, data.parties || []);
  const here = /^\/(casino|arene)$/.test(location.pathname) ? new URLSearchParams(location.search).get('jeu') : null;
  const shown = (parties ? [] : data.defis || []).filter((c) => c.jeu !== here && !hiddenChallenges.has(c.id));
  const key = JSON.stringify(shown);
  if (!challengeBox) {
    if (!shown.length) return;
    challengeBox = document.createElement('div');
    challengeBox.className = 'df-alerts';
    challengeBox.setAttribute('role', 'status');
    document.body.append(challengeBox);
  }
  if (challengeBox.dataset.key === key) return;
  challengeBox.dataset.key = key;
  challengeBox.replaceChildren(...shown.map((c) => {
    const row = document.createElement('div');
    const text = document.createElement('p');
    const who = document.createElement('strong');
    who.textContent = c.from;
    text.append(who, ` te défie ${CHALLENGES[c.jeu]}${c.stake ? ` · ${c.stake.toLocaleString('fr-FR')} ROY` : ''}`);
    const go = document.createElement('a');
    go.href = `/casino?jeu=${c.jeu}`;
    go.textContent = 'Voir';
    const close = document.createElement('button');
    close.type = 'button';
    close.setAttribute('aria-label', 'Masquer ce défi');
    close.textContent = '✕';
    close.addEventListener('click', () => { hiddenChallenges.add(c.id); row.remove(); });
    row.append(text, go, close);
    return row;
  }));
}
setInterval(pollChallenges, 3000);
pollChallenges();

// Filtres des logs appliqués sur place : la page ne se recharge pas, seules les lignes changent.
function logFilters() {
  const params = new URLSearchParams(location.search);
  return { q: params.get('q') || '', n: params.get('n') || '300', t: params.get('t') || 'all' };
}

function logsHref(base, { q, n, t }) {
  const params = new URLSearchParams();
  if (q) params.set('q', q);
  params.set('n', n);
  if (t && t !== 'all') params.set('t', t);
  return `${base}?${params}`;
}

async function applyLogFilters(next) {
  const box = document.getElementById('logbox');
  if (!box) return false;
  history.replaceState(history.state, '', logsHref('/admin/logs', next));
  box.dataset.feed = logsHref('/admin/logs/feed', next);
  box.dataset.limit = next.n;
  for (const chip of document.querySelectorAll('.lg-chips .chip')) {
    const on = chip.dataset.q === next.q;
    chip.classList.toggle('on', on);
    if (on) chip.setAttribute('aria-current', 'true'); else chip.removeAttribute('aria-current');
    chip.href = logsHref('/admin/logs', { ...next, q: chip.dataset.q });
  }
  const form = document.querySelector('.lg-form');
  if (form) {
    form.elements.q.value = next.q;
    form.elements.t.value = next.t;
    form.elements.n.value = next.n;
  }
  box.classList.add('loading');
  await pollLogs({ force: true });
  box.classList.remove('loading');
  box.scrollTop = 0;
  return true;
}

// Un message=ID cliqué filtre tout son parcours ; « tout afficher » retire le filtre. En capture, comme les puces : sinon la navigation du site prend le clic.
document.addEventListener('click', (event) => {
  const link = event.target.closest?.('.lg-id');
  if (!link || !document.getElementById('logbox')) return;
  event.preventDefault();
  applyLogFilters({ ...logFilters(), q: link.dataset.q || '' });
}, true);

// Capture : passe avant la navigation du site, qui ne doit pas remplacer toute la page.
document.addEventListener('click', (event) => {
  const chip = event.target.closest?.('.lg-chips .chip');
  if (!chip || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  if (!document.getElementById('logbox')) return;
  event.preventDefault();
  applyLogFilters({ ...logFilters(), q: chip.dataset.q || '' });
}, true);

document.addEventListener('submit', (event) => {
  const form = event.target.closest?.('.lg-form');
  if (!form || !document.getElementById('logbox')) return;
  event.preventDefault();
  applyLogFilters({ q: form.elements.q.value.trim().slice(0, 80), n: form.elements.n.value, t: form.elements.t.value });
}, true);

// Changer la période ou le nombre de lignes applique le filtre tout de suite.
document.addEventListener('change', (event) => {
  const select = event.target.closest?.('.lg-form select');
  if (select?.form?.requestSubmit) select.form.requestSubmit();
});

// Insère seulement les lignes nouvelles en haut (elles s'animent) ; sinon remplace tout.
function applyLogRows(box, html, replaceAll = false) {
  const next = document.createElement('template');
  next.innerHTML = html;
  const incoming = [...next.content.children];
  const oldFirst = box.firstElementChild;
  let fresh = -1;
  if (oldFirst && !replaceAll) fresh = incoming.findIndex((node) => node.outerHTML === oldFirst.outerHTML.replace(/ class="l( lv-\w+)? new"/, ' class="l$1"'));
  const before = box.scrollHeight;
  const top = box.scrollTop;
  if (fresh > 0) {
    const added = incoming.slice(0, fresh);
    for (const node of added) node.classList.add('new');
    box.prepend(...added);
    setTimeout(() => { for (const node of added) node.classList.remove('new'); }, 1000);
    const limit = Number(box.dataset.limit) || 300;
    while (box.children.length > limit) box.lastElementChild.remove();
  } else if (fresh !== 0) {
    box.replaceChildren(...incoming);
  }
  if (top > 0) box.scrollTop = top + (box.scrollHeight - before);
}

async function pollLogs({ force = false } = {}) {
  const box = document.getElementById('logbox');
  if (!box?.dataset.feed || (!force && (!logsLive || logsBusy || document.hidden))) return;
  if (force) while (logsBusy) await new Promise((resolve) => setTimeout(resolve, 50));
  logsBusy = true;
  try {
    const response = await fetch(box.dataset.feed, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
    if (!response.ok || !/json/.test(response.headers.get('content-type') || '')) throw new Error('feed');
    const feed = await response.json();
    if (logsOffline) { logsOffline = false; setLiveState(); }
    if (box !== document.getElementById('logbox')) return;
    if (force || feed.rows !== box.lastRows) {
      box.lastRows = feed.rows;
      applyLogRows(box, feed.rows, force);
    }
    const set = (selector, html) => { const node = document.querySelector(selector); if (node && node.innerHTML !== html) node.innerHTML = html; };
    set('[data-live-count]', `${feed.count} · secrets masqués`);
    set('[data-live-trace]', feed.trace || '');
    set('[data-live-stats]', feed.stats);
    set('[data-live-health]', feed.health);
    document.querySelector('[data-live-health]')?.classList.toggle('bad', Boolean(feed.bad));
  } catch {
    if (!logsOffline) { logsOffline = true; setLiveState(); }
  } finally {
    logsBusy = false;
  }
}
setInterval(pollLogs, 2000);

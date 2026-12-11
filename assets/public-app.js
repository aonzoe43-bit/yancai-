import { createSiteApi } from './site-api.js';
import { setupFieldNotesViewer } from './field-notes-viewer.js';

export const VISITOR_STORAGE_KEY = 'yancaiVisitorId';
const ADMIN_TOKEN_KEY = 'yancaiAdminAccessToken';
const ADMIN_REFRESH_TOKEN_KEY = 'yancaiAdminRefreshToken';
const ADMIN_EXPIRES_AT_KEY = 'yancaiAdminExpiresAt';
const PREVIEW_DRAFT_KEY = 'yancaiAdminPreviewDraft';
const ADMIN_EMAIL = 'yancaistudio@gmail.com';

const MAX_CONTENT_LENGTH = 5_000;

function plainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function validText(value, maximum = MAX_CONTENT_LENGTH) {
  return typeof value === 'string' && value.length > 0 && value.length <= maximum;
}

function safeHttpsUrl(value) {
  if (typeof value !== 'string' || value.length > 2_048) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url.href : undefined;
  } catch {
    return undefined;
  }
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character]);
}

export function stableWorkId(work) {
  if (validText(work?.id, 200)) return work.id;

  const source = `${work?.title ?? ''}\u0000${work?.youtube ?? ''}`;
  let hash = 0x811c9dc5;
  for (let index = 0; index < source.length; index += 1) {
    hash ^= source.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `work-${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

function normalizedWork(work) {
  if (!plainObject(work) || work.visible !== true) return null;
  if (!validText(work.title, 300)) return null;
  const category = work.category ?? '';
  if (typeof category !== 'string' || category.length > 300) return null;
  const youtube = safeHttpsUrl(work.youtube);
  const image = safeHttpsUrl(work.image);
  if (!youtube || !image) return null;

  const optionalText = (value, maximum = 500) => (
    typeof value === 'string' && value.length > 0 && value.length <= maximum
      ? value
      : undefined
  );
  const scope = Array.isArray(work.scope)
    ? work.scope
      .filter((item) => typeof item === 'string' && item.length > 0 && item.length <= 100)
      .slice(0, 10)
    : undefined;

  return {
    id: stableWorkId(work),
    title: work.title,
    category,
    youtube,
    image,
    visible: true,
    ...(optionalText(work.client) ? { client: optionalText(work.client) } : {}),
    ...(optionalText(work.role) ? { role: optionalText(work.role) } : {}),
    ...(scope?.length ? { scope } : {}),
    ...(optionalText(work.about, 800) ? { about: optionalText(work.about, 800) } : {}),
  };
}

function normalizedFieldNote(note, index) {
  if (!plainObject(note)) return null;
  if (note.visible === false) return null;
  const image = safeHttpsUrl(note.image);
  if (!image || !validText(note.alt, 300)) return null;
  const optionalText = (value, maximum = 300) => (
    typeof value === 'string' && value.length > 0 && value.length <= maximum
      ? value
      : undefined
  );
  const width = Number(note.width);
  const height = Number(note.height);
  const hasWidth = Number.isInteger(width) && width >= 1 && width <= 10_000;
  const hasHeight = Number.isInteger(height) && height >= 1 && height <= 10_000;
  if (hasWidth !== hasHeight) return null;

  return {
    id: optionalText(note.id, 200) ?? `field-note-${index + 1}`,
    image,
    alt: note.alt,
    category: optionalText(note.category, 120) ?? 'FIELD PRODUCTION',
    ...(optionalText(note.caption, 180) ? { caption: optionalText(note.caption, 180) } : {}),
    ...(hasWidth ? { width, height } : {}),
    order: Number.isInteger(note.order) ? note.order : index + 1,
    featured: note.featured === true,
    displayStyle: note.display_style === 'bw' ? 'bw' : 'color',
    ...(optionalText(note.title, 180) ? { title: optionalText(note.title, 180) } : {}),
    ...(optionalText(note.project, 180) ? { project: optionalText(note.project, 180) } : {}),
    ...(optionalText(note.platform, 120) ? { platform: optionalText(note.platform, 120) } : {}),
    ...(optionalText(note.year, 40) ? { year: optionalText(note.year, 40) } : {}),
    ...(optionalText(note.location, 120) ? { location: optionalText(note.location, 120) } : {}),
  };
}

export function normalizePublishedPayload(payload) {
  if (!plainObject(payload)) return null;

  const normalized = {};
  if (plainObject(payload.content)) {
    normalized.content = Object.fromEntries(
      Object.entries(payload.content)
        .filter(([, value]) => validText(value)),
    );
  }
  if (Array.isArray(payload.heroImages)) {
    normalized.heroImages = payload.heroImages
      .slice(0, 3)
      .map((value) => safeHttpsUrl(value) ?? null);
  }
  if (Array.isArray(payload.heroAlts)) {
    normalized.heroAlts = payload.heroAlts
      .slice(0, 3)
      .map((value) => (typeof value === 'string' ? value : null));
  }
  if (Array.isArray(payload.works)) {
    normalized.works = payload.works
      .map(normalizedWork)
      .filter(Boolean);
  }
  if (Array.isArray(payload.fieldNotes)) {
    normalized.fieldNotes = payload.fieldNotes
      .map(normalizedFieldNote)
      .filter(Boolean)
      .sort((a, b) => a.order - b.order);
    normalized.fieldNotesSource = payload.fieldNotesSource === 'cms' ? 'cms' : 'folder';
  } else if (Object.hasOwn(payload, 'fieldNotesSource')) {
    normalized.fieldNotesSource = payload.fieldNotesSource === 'cms' ? 'cms' : 'folder';
  }
  const youtubeChannel = safeHttpsUrl(payload.youtubeChannel);
  if (youtubeChannel) normalized.youtubeChannel = youtubeChannel;

  return normalized;
}

export async function readSessionPreview({
  search = '',
  storage,
  fetchImpl = fetch,
  createApi = createSiteApi,
} = {}) {
  if (new URLSearchParams(search).get('preview') !== 'draft') return null;
  const clearSession = ({ preservePreview = false } = {}) => {
    storage?.removeItem?.(ADMIN_TOKEN_KEY);
    storage?.removeItem?.(ADMIN_REFRESH_TOKEN_KEY);
    storage?.removeItem?.(ADMIN_EXPIRES_AT_KEY);
    if (!preservePreview) storage?.removeItem?.(PREVIEW_DRAFT_KEY);
  };
  let token = storage?.getItem?.(ADMIN_TOKEN_KEY);
  let refreshToken = storage?.getItem?.(ADMIN_REFRESH_TOKEN_KEY);
  if (!token) {
    return null;
  }

  let api;
  try {
    const response = await fetchImpl('/api/config');
    if (!response.ok) throw new Error('Preview identity configuration unavailable');
    api = createApi({ config: await response.json(), fetchImpl });
    const refresh = async () => {
      if (!refreshToken || typeof api.refreshSession !== 'function') {
        throw Object.assign(new Error('Preview session expired'), { status: 401 });
      }
      const result = await api.refreshSession(refreshToken);
      if (
        result?.user?.email !== ADMIN_EMAIL
        || !result?.accessToken
        || !result?.refreshToken
      ) {
        throw Object.assign(new Error('Preview identity denied'), { status: 403 });
      }
      token = result.accessToken;
      refreshToken = result.refreshToken;
      storage?.setItem?.(ADMIN_TOKEN_KEY, token);
      storage?.setItem?.(ADMIN_REFRESH_TOKEN_KEY, refreshToken);
      if (Number.isFinite(Number(result.expiresAt))) {
        storage?.setItem?.(ADMIN_EXPIRES_AT_KEY, String(result.expiresAt));
      }
    };
    const storedExpiresAt = Number(storage?.getItem?.(ADMIN_EXPIRES_AT_KEY));
    if (
      Number.isFinite(storedExpiresAt)
      && storedExpiresAt > 0
      && storedExpiresAt - Date.now() <= 60_000
    ) {
      await refresh();
    }

    let identity;
    try {
      identity = await api.getUser(token);
    } catch (error) {
      if (error?.status !== 401) throw error;
      await refresh();
      identity = await api.getUser(token);
    }
    if (identity?.email !== ADMIN_EMAIL) {
      throw Object.assign(new Error('Preview identity denied'), { status: 403 });
    }
  } catch (error) {
    try {
      await api?.signOut?.(token);
    } catch {
      // Local preview credentials are cleared even if logout is unavailable.
    }
    clearSession({
      preservePreview: error?.status !== 403 && Boolean(refreshToken),
    });
    return null;
  }

  try {
    const storedDraft = storage.getItem(PREVIEW_DRAFT_KEY);
    if (!storedDraft) return null;
    const parsed = JSON.parse(storedDraft);
    return plainObject(parsed) ? parsed : null;
  } catch {
    storage?.removeItem?.(PREVIEW_DRAFT_KEY);
    return null;
  }
}

export async function startPreviewOrPublished({
  search = '',
  storage,
  fetchImpl = fetch,
  createApi = createSiteApi,
  markNoIndex = () => {},
  renderPreview = () => {},
  startPublished = () => {},
} = {}) {
  if (new URLSearchParams(search).get('preview') !== 'draft') {
    startPublished();
    return false;
  }

  markNoIndex();
  const preview = normalizePublishedPayload(await readSessionPreview({
    search,
    storage,
    fetchImpl,
    createApi,
  }));
  if (!preview) {
    startPublished();
    return false;
  }
  renderPreview(preview);
  return true;
}

export function buildWorkCards(works) {
  if (!Array.isArray(works)) return null;
  return works
    .map(normalizedWork)
    .filter(Boolean)
    .map((work) => (
      `<a class="work-card reveal" href="${escapeHtml(work.youtube)}" `
      + `target="_blank" rel="noopener" data-work-id="${escapeHtml(work.id)}" `
      + `data-work-title="${escapeHtml(work.title)}">`
      + `<img src="${escapeHtml(work.image)}" alt="${escapeHtml(work.title)}" loading="lazy" decoding="async">`
      + '<div class="work-meta"><div>'
      + `<small>${escapeHtml(work.category)}</small>`
      + `<h3>${escapeHtml(work.title)}</h3>`
      + '</div><span class="round">▶</span></div>'
      + (work.client || work.role || work.scope?.length || work.about
        ? '<div class="case-study-detail">'
          + (work.client ? `<span><b>CLIENT</b>${escapeHtml(work.client)}</span>` : '')
          + (work.role ? `<span><b>ROLE</b>${escapeHtml(work.role)}</span>` : '')
          + (work.scope?.length ? `<span><b>SCOPE</b>${escapeHtml(work.scope.join(' · '))}</span>` : '')
          + (work.about ? `<p><b>ABOUT</b>${escapeHtml(work.about)}</p>` : '')
          + '</div>'
        : '')
      + '</a>'
    ))
    .join('');
}

export function buildFieldNoteCards(fieldNotes) {
  if (!Array.isArray(fieldNotes)) return null;
  const notes = fieldNotes
    .map(normalizedFieldNote)
    .filter(Boolean)
    .sort((a, b) => a.order - b.order);
  if (!notes.length) return '';

  const patterns = ['a', 'b', 'c'];
  const mobileFullSlot = { a: 1, b: 2, c: 1 };
  const desktopSizes = {
    a: ['66vw', '33vw', '25vw', '17vw', '25vw'],
    b: ['33vw', '66vw', '17vw', '25vw', '25vw'],
    c: ['58vw', '42vw', '33vw', '25vw', '42vw'],
  };
  const renderCluster = (cluster, pattern) => (
    `<div class="archive-cluster archive-cluster--${pattern} archive-cluster--count-${cluster.length}">`
    + cluster.map((note, index) => {
      const slot = index + 1;
      const dimensions = note.width && note.height
        ? ` width="${note.width}" height="${note.height}"`
        : '';
      const size = slot === mobileFullSlot[pattern] ? '100vw' : '50vw';
      const sizes = `(max-width: 700px) ${size}, ${desktopSizes[pattern][index]}`;
      const metadata = note.caption || note.title || note.project || note.location || note.year;
      const caption = metadata || note.category;
      return (
        `<figure class="archive-frame archive-frame--${slot}${note.displayStyle === 'bw' ? ' archive-frame--bw' : ''} reveal" data-field-note-id="${escapeHtml(note.id)}" data-category="${escapeHtml(note.category)}"${note.featured ? ' data-featured="true" data-anchor="true"' : ''}>`
        + `<button class="archive-frame__trigger" type="button" aria-haspopup="dialog" aria-label="放大檢視：${escapeHtml(note.alt)}" data-viewer-src="${escapeHtml(note.image)}" data-viewer-alt="${escapeHtml(note.alt)}" data-viewer-caption="${escapeHtml(caption)}"${note.displayStyle === 'bw' ? ' data-viewer-tone="bw"' : ''}>`
        + `<img src="${escapeHtml(note.image)}" sizes="${escapeHtml(sizes)}" alt="${escapeHtml(note.alt)}" loading="lazy" decoding="async"${dimensions}>`
        + `<figcaption><strong>${escapeHtml(caption)}</strong></figcaption>`
        + '</button></figure>'
      );
    }).join('')
    + '</div>'
  );
  const renderGroup = (group, groupNumber, patternOffset) => {
    const clusters = [];
    for (let index = 0; index < group.length; index += 5) {
      const pattern = patterns[(patternOffset + (index / 5)) % patterns.length];
      clusters.push(renderCluster(group.slice(index, index + 5), pattern));
    }
    return `<div class="archive-group" data-archive-group="${groupNumber}">${clusters.join('')}</div>`;
  };

  if (notes.length <= 5) return renderGroup(notes, 1, 0);
  const halfway = Math.ceil(notes.length / 2);
  const split = Math.max(5, Math.min(notes.length - 5, Math.round(halfway / 5) * 5));
  const first = notes.slice(0, split);
  const second = notes.slice(split);
  return (
    renderGroup(first, 1, 0)
    + '<div class="archive-break reveal" aria-hidden="true"><strong>故事發生的地方，<br>就是我們工作的地方。</strong><span>STORIES WORTH REMEMBERING</span></div>'
    + renderGroup(second, 2, Math.ceil(first.length / 5))
  );
}

export async function loadPublishedPayload({
  fetchImpl = fetch,
  createApi = createSiteApi,
} = {}) {
  try {
    const response = await fetchImpl('/api/config');
    if (!response.ok) return null;
    const config = await response.json();
    const api = createApi({ config, fetchImpl });
    const published = await api.getContent('published');
    return normalizePublishedPayload(published?.payload);
  } catch {
    return null;
  }
}

function randomVisitorId(cryptoImpl) {
  if (typeof cryptoImpl?.randomUUID === 'function') {
    return cryptoImpl.randomUUID();
  }
  const bytes = new Uint8Array(16);
  cryptoImpl?.getRandomValues?.(bytes);
  const value = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return value.length >= 8 ? value : `visitor-${Date.now().toString(36)}`;
}

export function getVisitorId(storage, cryptoImpl) {
  try {
    const existing = storage?.getItem(VISITOR_STORAGE_KEY);
    if (validText(existing, 80) && existing.length >= 8) return existing;
  } catch {
    // Privacy/storage settings may deny access; tracking remains best effort.
  }

  const visitorId = randomVisitorId(cryptoImpl);
  try {
    storage?.setItem(VISITOR_STORAGE_KEY, visitorId);
  } catch {
    // An in-memory ID is enough for this page view.
  }
  return visitorId;
}

export function sendTracking(api, event) {
  try {
    Promise.resolve(api?.trackPageView?.(event)).catch(() => {});
  } catch {
    // Analytics must never interrupt the public experience.
  }
}

function replaceMultilineText(element, value, hero = false) {
  const lines = value.split('\n');
  element.replaceChildren();
  if (!hero) {
    lines.forEach((line, index) => {
      if (index) element.append(document.createElement('br'));
      element.append(document.createTextNode(line));
    });
    return;
  }

  element.append(document.createTextNode(lines.shift() ?? ''));
  if (lines.length) {
    const accent = document.createElement('span');
    lines.forEach((line, index) => {
      if (index) accent.append(document.createElement('br'));
      accent.append(document.createTextNode(line));
    });
    element.append(accent);
  }
}

function applyContent(content) {
  if (!plainObject(content)) return;
  document.querySelectorAll('[data-content]').forEach((element) => {
    const key = element.dataset.content;
    const value = content[key];
    if (!validText(value)) return;
    if (element.dataset.contentMultiline !== undefined) {
      replaceMultilineText(element, value, key === 'heroTitle');
    } else {
      element.textContent = value;
    }
  });
}

function setupReveals(root = document) {
  const elements = root.querySelectorAll('.reveal:not(.show)');
  if (typeof IntersectionObserver !== 'function') {
    elements.forEach((element) => element.classList.add('show'));
    return;
  }
  const observer = new IntersectionObserver((entries) => entries.forEach((entry) => {
    if (entry.isIntersecting) {
      entry.target.classList.add('show');
      observer.unobserve(entry.target);
    }
  }), { threshold: 0.1 });
  elements.forEach((element) => observer.observe(element));
}

export function bindWorkTracking(root, api, {
  visitorId,
  pagePath,
  referrer,
}) {
  root.querySelectorAll('[data-work-id]').forEach((link) => {
    if (link.dataset.trackingReady === 'true') return;
    link.dataset.trackingReady = 'true';
    link.addEventListener('click', () => sendTracking(api, {
      eventType: 'work_click',
      visitorId,
      pagePath,
      referrer,
      workId: link.dataset.workId,
      title: link.dataset.workTitle || '',
    }));
  });
}

export function applyPublishedPayload(payload) {
  if (!payload) return;
  applyContent(payload.content);

  payload.heroImages?.forEach((source, index) => {
    if (!source) return;
    const image = document.querySelector(`[data-hero-image="${index}"]`);
    if (image) {
      image.src = source;
      if (typeof payload.heroAlts?.[index] === 'string') {
        image.alt = payload.heroAlts[index];
      }
    }
  });

  if (Array.isArray(payload.works)) {
    const container = document.querySelector('[data-works]');
    if (container) container.innerHTML = buildWorkCards(payload.works);
  }

  if (Array.isArray(payload.fieldNotes)) {
    const container = document.querySelector('[data-field-notes]');
    const cards = buildFieldNoteCards(payload.fieldNotes);
    const hasFolderArchive = container?.querySelector('[data-field-notes-source="folder"]');
    const useCms = payload.fieldNotesSource === 'cms';
    if (container && cards !== null && (useCms || !hasFolderArchive)) container.innerHTML = cards;
  }

  if (payload.youtubeChannel) {
    const channel = document.querySelector('#youtubeChannel');
    if (channel) channel.href = payload.youtubeChannel;
  }
}

function setupNavigation() {
  const header = document.querySelector('#header');
  const menu = document.querySelector('#menu');
  const nav = document.querySelector('#nav');
  if (!header || !menu || !nav) return;

  const onScroll = () => header.classList.toggle('scrolled', scrollY > 20);
  onScroll();
  addEventListener('scroll', onScroll, { passive: true });
  menu.addEventListener('click', () => {
    const open = nav.classList.toggle('open');
    menu.setAttribute('aria-expanded', String(open));
    menu.textContent = open ? '✕' : '☰';
  });
  nav.querySelectorAll('a').forEach((link) => link.addEventListener('click', () => {
    nav.classList.remove('open');
    menu.setAttribute('aria-expanded', 'false');
    menu.textContent = '☰';
  }));
}

export function createMetricCounterController({
  elements = [],
  reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches,
  now = () => performance.now(),
  requestFrame = (callback) => requestAnimationFrame(callback),
  cancelFrame = (id) => cancelAnimationFrame(id),
  duration = 1_450,
} = {}) {
  const active = new Map();
  const targets = new Map();
  let started = false;

  const readTarget = (element) => {
    const match = element.textContent.trim().match(/^(\d+)(.*)$/);
    return match ? { target: Number(match[1]), suffix: match[2] } : null;
  };
  elements.forEach((element) => {
    const target = readTarget(element);
    if (target) targets.set(element, target);
  });

  const cancelActive = () => {
    active.forEach((state) => {
      state.cancelled = true;
      if (state.frameId !== undefined) cancelFrame(state.frameId);
    });
    active.clear();
  };

  const animate = (element) => {
    const metric = targets.get(element);
    if (!metric) return;
    const { target, suffix } = metric;
    if (reducedMotion()) {
      element.textContent = `${target}${suffix}`;
      return;
    }

    const state = { cancelled: false, frameId: undefined };
    const startTime = now();
    element.textContent = `0${suffix}`;
    active.set(element, state);
    const tick = (frameTime) => {
      if (state.cancelled || active.get(element) !== state) return;
      const progress = Math.min((frameTime - startTime) / duration, 1);
      element.textContent = `${Math.round(target * (1 - (1 - progress) ** 3))}${suffix}`;
      if (progress < 1) {
        state.frameId = requestFrame(tick);
      } else {
        active.delete(element);
      }
    };
    state.frameId = requestFrame(tick);
  };

  const animateCurrentValues = () => elements.forEach(animate);
  return {
    start() {
      started = true;
      cancelActive();
      animateCurrentValues();
    },
    refresh(updatedElements = []) {
      updatedElements.forEach((element) => {
        const target = readTarget(element);
        if (target) targets.set(element, target);
        else targets.delete(element);
      });
      if (!started) return;
      cancelActive();
      animateCurrentValues();
    },
    cancel() {
      started = false;
      cancelActive();
    },
  };
}

export function metricElementsUpdatedByContent(root, content) {
  if (!plainObject(content)) return [];
  return [...root.querySelectorAll('.metric strong[data-content]')]
    .filter((element) => (
      /^metric[1-4]Value$/.test(element.dataset.content)
      && validText(content[element.dataset.content])
    ));
}

function setupMetricCounters() {
  const controller = createMetricCounterController({
    elements: [...document.querySelectorAll('.metric strong')],
  });
  const section = document.querySelector('.metrics');
  if (!section) return controller;
  if (typeof IntersectionObserver !== 'function') {
    controller.start();
    return controller;
  }
  const observer = new IntersectionObserver((entries) => entries.forEach((entry) => {
    if (entry.isIntersecting) {
      controller.start();
      observer.disconnect();
    }
  }), { threshold: 0.35 });
  observer.observe(section);
  return controller;
}

export async function startPublicApp({
  fetchImpl = fetch,
  createApi = createSiteApi,
  trackingContext,
  startCounters = () => {},
  bindWorks = () => {},
  renderPayload = () => {},
} = {}) {
  startCounters();
  try {
    const response = await fetchImpl('/api/config');
    if (!response.ok) return null;
    const config = await response.json();
    const api = createApi({ config, fetchImpl });

    sendTracking(api, { ...trackingContext, eventType: 'page_view' });
    bindWorks(api);

    const published = await api.getContent('published');
    const payload = normalizePublishedPayload(published?.payload);
    if (!payload) return null;
    renderPayload(payload);
    bindWorks(api);
    return payload;
  } catch {
    return null;
  }
}

function boot() {
  setupNavigation();
  setupReveals();
  setupFieldNotesViewer();
  const year = document.querySelector('#year');
  if (year) year.textContent = new Date().getFullYear();

  const startPublishedPage = () => {
    const visitorId = getVisitorId(window.localStorage, window.crypto);
    const trackingContext = {
      visitorId,
      pagePath: location.pathname,
      referrer: document.referrer,
    };
    let metricCounters;
    void startPublicApp({
      fetchImpl: window.fetch.bind(window),
      trackingContext,
      startCounters: () => {
        metricCounters = setupMetricCounters();
      },
      bindWorks: (api) => bindWorkTracking(document, api, trackingContext),
      renderPayload: (payload) => {
        applyPublishedPayload(payload);
        const updatedMetrics = metricElementsUpdatedByContent(document, payload.content);
        if (updatedMetrics.length) metricCounters?.refresh(updatedMetrics);
        setupReveals();
      },
    });
  };

  void startPreviewOrPublished({
    search: location.search,
    storage: window.sessionStorage,
    fetchImpl: window.fetch.bind(window),
    markNoIndex: () => {
      let robots = document.querySelector('meta[name="robots"]');
      if (!robots) {
        robots = document.createElement('meta');
        robots.name = 'robots';
        document.head.append(robots);
      }
      robots.content = 'noindex,nofollow';
    },
    renderPreview: (preview) => {
      applyPublishedPayload(preview);
      setupMetricCounters();
      setupReveals();
    },
    startPublished: startPublishedPage,
  });
}

if (typeof document !== 'undefined') {
  boot();
}

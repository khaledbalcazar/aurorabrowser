// main.js — Proceso principal
// Ventanas sin marco con efecto acrílico (Windows 11) y pestañas
// implementadas con WebContentsView (una vista de Chromium por pestaña).
// Soporta varias ventanas (normal y privada), lista de lectura, historial,
// bloqueo de rastreadores, descargas, configuración, menús y atajos.

const { app, BrowserWindow, WebContentsView, ipcMain, shell, Menu, clipboard, dialog, session } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');

const TOOLBAR_HEIGHT = 72;           // 38px barra de dirección + 34px barra de pestañas
const FINDBAR_HEIGHT = 38;           // barra "Buscar en la página"
const SIDEBAR_WIDTH = 280;           // barra lateral (lista de lectura)

const pageURL = f => pathToFileURL(path.join(__dirname, 'ui', f)).href;
const PAGES = {
  start:     pageURL('startpage.html'),
  welcome:   pageURL('welcome.html'),
  settings:  pageURL('settings.html'),
  downloads: pageURL('downloads.html'),
  security:  pageURL('security.html'),
};

const ENGINES = {
  duckduckgo: { name: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=' },
  google:     { name: 'Google',     url: 'https://www.google.com/search?q=' },
  bing:       { name: 'Bing',       url: 'https://www.bing.com/search?q=' },
};

/* --------------------------------------------------------------- estado */

const wins = new Map();              // winId -> { id, bw, tabs, activeTabId, sidebarOpen, findOpen, isPrivate }
let nextWinId = 1;
let nextTabId = 1;
const recentlyClosed = [];           // URLs de pestañas cerradas (Ctrl+Mayús+T)

let dlSeq = 0;
const downloads = [];                // registros de descargas (más reciente primero)
const dlItems = new Map();           // id -> DownloadItem activo (para cancelar)

/* ------------------------------------------------------ datos persistentes */

const DEFAULTS = {
  onboarded: false,                  // false hasta cerrar la pantalla de bienvenida
  settings: {
    searchEngine: 'duckduckgo',
    trackerBlocking: true,
    sections: { favorites: true, frequent: true, privacy: true, readingList: true, background: true },
    background: { id: 'aurora', custom: null },   // custom: URL file:// de una imagen propia
  },
  favorites: [
    { name: 'Wikipedia',   url: 'https://www.wikipedia.org' },
    { name: 'YouTube',     url: 'https://www.youtube.com' },
    { name: 'GitHub',      url: 'https://github.com' },
    { name: 'DuckDuckGo',  url: 'https://duckduckgo.com' },
    { name: 'Reddit',      url: 'https://www.reddit.com' },
    { name: 'X',           url: 'https://x.com' },
    { name: 'MDN',         url: 'https://developer.mozilla.org' },
    { name: 'Hacker News', url: 'https://news.ycombinator.com' },
  ],
  readingList: [],                   // { id, url, title, added, read }
  bookmarks: [],                     // { name, url, added }
  history: {},                       // url -> { title, count, last }  (frecuentes)
  visits: [],                        // { url, title, time }           (historial)
  trackersBlocked: 0,
};

let data;
let saveTimer = null;
const dataFile = () => path.join(app.getPath('userData'), 'aurora-data.json');

function loadData() {
  let disk = {};
  try { disk = JSON.parse(fs.readFileSync(dataFile(), 'utf8')); } catch { /* primera ejecución */ }
  data = {
    ...structuredClone(DEFAULTS),
    ...disk,
    settings: {
      ...DEFAULTS.settings,
      ...disk.settings,
      sections:   { ...DEFAULTS.settings.sections,   ...(disk.settings && disk.settings.sections) },
      background: { ...DEFAULTS.settings.background, ...(disk.settings && disk.settings.background) },
    },
  };
}

function saveNow()  { try { fs.writeFileSync(dataFile(), JSON.stringify(data)); } catch {} }
function saveSoon() { clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 400); }

/* ------------------------------------------------------ utilidades ventana */

function sendUI(w, channel, payload) {
  if (w && w.bw && !w.bw.isDestroyed()) w.bw.webContents.send(channel, payload);
}
function sendAllUI(channel, payload) { for (const w of wins.values()) sendUI(w, channel, payload); }

function wFromUI(e)  { for (const w of wins.values()) if (w.bw.webContents === e.sender) return w; return null; }
function wFromTab(e) {
  for (const w of wins.values())
    for (const v of w.tabs.values())
      if (v.webContents === e.sender) return w;
  return null;
}

/* ------------------------------------------------------------- historial */

function recordVisit(url, title) {
  if (!/^https?:/.test(url)) return;
  const now = Date.now();
  const entry = data.history[url] || { count: 0, title: '' };
  entry.count++;
  entry.last = now;
  if (title) entry.title = title;
  data.history[url] = entry;

  const keys = Object.keys(data.history);
  if (keys.length > 500) {           // conserva solo las 400 más recientes
    keys.sort((a, b) => data.history[b].last - data.history[a].last)
        .slice(400).forEach(k => delete data.history[k]);
  }

  // historial cronológico (evita duplicados por recargas seguidas)
  const last = data.visits[0];
  if (!last || last.url !== url || now - last.time > 30000) {
    data.visits.unshift({ url, title: title || url, time: now });
    if (data.visits.length > 800) data.visits.length = 800;
    sendAllUI('history-updated');
  }
  saveSoon();
}

function frequentTop(n = 8) {
  return Object.entries(data.history)
    .sort((a, b) => b[1].count - a[1].count || b[1].last - a[1].last)
    .slice(0, n)
    .map(([url, h]) => ({ url, title: h.title || url }));
}

/* ------------------------------------------------------- lista de lectura */

function broadcastReading() { sendAllUI('reading-updated', data.readingList); }

function addToReadingList(url, title) {
  if (!/^https?:/.test(url)) return;
  data.readingList = data.readingList.filter(i => i.url !== url);
  data.readingList.unshift({ id: Date.now(), url, title: title || url, added: Date.now(), read: false });
  saveSoon();
  broadcastReading();
  sendAllUI('reading-pulse');
}

function addActiveToReading(w) {
  const wc = w.tabs.get(w.activeTabId)?.webContents;
  if (wc) addToReadingList(wc.getURL(), wc.getTitle());
}

/* ------------------------------------------- bloqueo de rastreadores (ITP) */

const TRACKER_DOMAINS = [
  'doubleclick.net', 'googlesyndication.com', 'google-analytics.com', 'googletagmanager.com',
  'connect.facebook.net', 'amazon-adsystem.com', 'scorecardresearch.com', 'outbrain.com',
  'taboola.com', 'criteo.com', 'adnxs.com', 'hotjar.com', 'mixpanel.com', 'segment.io',
  'quantserve.com', 'moatads.com', 'pubmatic.com',
];

const tabTrackers = new Map();       // webContents.id -> rastreadores bloqueados en la página actual

function setupTrackerBlocking(sess) {
  sess.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
    if (data.settings.trackerBlocking && details.resourceType !== 'mainFrame') {
      try {
        const host = new URL(details.url).hostname;
        if (TRACKER_DOMAINS.some(d => host === d || host.endsWith('.' + d))) {
          data.trackersBlocked++;
          if (details.webContentsId !== undefined) {
            tabTrackers.set(details.webContentsId, (tabTrackers.get(details.webContentsId) || 0) + 1);
          }
          saveSoon();
          return callback({ cancel: true });
        }
      } catch {}
    }
    callback({});
  });
}

/* --------------------------------------------------------------- descargas */

function watchDownloads(sess) {
  sess.on('will-download', (_e, item) => {
    const id = ++dlSeq;
    const parsed = path.parse(item.getFilename() || 'descarga');
    let savePath = path.join(app.getPath('downloads'), parsed.base);
    for (let i = 1; fs.existsSync(savePath); i++) {
      savePath = path.join(app.getPath('downloads'), `${parsed.name} (${i})${parsed.ext}`);
    }
    item.setSavePath(savePath);

    const rec = {
      id,
      filename: path.basename(savePath),
      path: savePath,
      url: item.getURL(),
      total: item.getTotalBytes(),
      received: 0,
      state: 'progressing',
      added: Date.now(),
    };
    downloads.unshift(rec);
    dlItems.set(id, item);

    item.on('updated', () => {
      rec.received = item.getReceivedBytes();
      rec.total = item.getTotalBytes();
      rec.state = item.isPaused() ? 'paused' : 'progressing';
    });
    item.once('done', (_e2, state) => {
      rec.state = state;                       // completed | cancelled | interrupted
      rec.received = item.getReceivedBytes();
      dlItems.delete(id);
    });
  });
}

/* ---------------------------------------------------------------- ventanas */

function createWindow(isPrivate = false, initialUrl = null) {
  const w = {
    id: nextWinId++,
    bw: null,
    tabs: new Map(),
    activeTabId: null,
    sidebarOpen: false,
    findOpen: false,
    isPrivate,
  };

  w.bw = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 760,
    minHeight: 480,
    frame: false,                    // sin marco: dibujamos nuestro propio toolbar
    backgroundColor: '#00000000',
    backgroundMaterial: 'acrylic',   // translucidez nativa en Windows 11
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  wins.set(w.id, w);

  w.bw.loadFile(path.join(__dirname, 'ui', 'index.html'));
  w.bw.once('ready-to-show', () => {
    w.bw.show();
    createTab(w, initialUrl || (data.onboarded ? PAGES.start : PAGES.welcome));
  });
  w.bw.webContents.on('did-finish-load', () => sendUI(w, 'private-mode', isPrivate));

  // los atajos también funcionan cuando el foco está en el toolbar
  w.bw.webContents.on('before-input-event', (e, input) => {
    if (handleShortcut(w, input)) e.preventDefault();
  });

  w.bw.on('resize', () => layoutActiveTab(w));
  w.bw.on('maximize', () => sendUI(w, 'window-state', { maximized: true }));
  w.bw.on('unmaximize', () => sendUI(w, 'window-state', { maximized: false }));
  w.bw.on('focus', () => sendUI(w, 'window-focus', true));
  w.bw.on('blur', () => sendUI(w, 'window-focus', false));
  w.bw.on('closed', () => {
    for (const view of w.tabs.values()) view.webContents.close();
    wins.delete(w.id);
  });
  return w;
}

/* --------------------------------------------------------------- pestañas */

function layoutActiveTab(w) {
  if (!w || !w.bw || w.activeTabId === null) return;
  const view = w.tabs.get(w.activeTabId);
  if (!view) return;
  const { width, height } = w.bw.getContentBounds();
  const x = w.sidebarOpen ? SIDEBAR_WIDTH : 0;
  const y = TOOLBAR_HEIGHT + (w.findOpen ? FINDBAR_HEIGHT : 0);
  view.setBounds({ x, y, width: width - x, height: height - y });
}

function tabState(w, id) {
  const view = w.tabs.get(id);
  if (!view) return null;
  const wc = view.webContents;
  const url = wc.getURL();
  return {
    id,
    title: wc.getTitle() || 'Nueva pestaña',
    url: url.startsWith('file://') ? '' : url,   // las páginas internas se muestran vacías
    loading: wc.isLoading(),
    canGoBack: wc.navigationHistory.canGoBack(),
    canGoForward: wc.navigationHistory.canGoForward(),
    audible: wc.isCurrentlyAudible(),
    muted: wc.isAudioMuted(),
    bookmarked: data.bookmarks.some(b => b.url === url),
    active: id === w.activeTabId,
  };
}

function broadcastTabs(w) {
  sendUI(w, 'tabs-updated', [...w.tabs.keys()].map(id => tabState(w, id)).filter(Boolean));
}

function createTab(w, url = PAGES.start, activate = true) {
  const id = nextTabId++;
  const view = new WebContentsView({
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      preload: path.join(__dirname, 'tab-preload.js'),   // API solo para páginas internas
      // la ventana privada usa una sesión efímera separada (sin 'persist:')
      ...(w.isPrivate ? { partition: 'aurora-private' } : {}),
    },
  });
  w.tabs.set(id, view);

  const wc = view.webContents;

  // Eventos que refrescan la UI (título, favicon, carga, navegación, audio)
  ['page-title-updated', 'did-start-loading', 'did-stop-loading',
   'did-navigate', 'did-navigate-in-page', 'audio-state-changed'].forEach(ev =>
    wc.on(ev, () => broadcastTabs(w)));

  wc.on('page-favicon-updated', (_e, favicons) =>
    sendUI(w, 'tab-favicon', { id, favicon: favicons[0] || null }));

  // historial para "visitados frecuentemente" (nunca en ventana privada)
  if (!w.isPrivate) {
    wc.on('did-navigate', (_e, u) => recordVisit(u, wc.getTitle()));
    wc.on('page-title-updated', (_e, t) => {
      const u = wc.getURL();
      if (data.history[u]) data.history[u].title = t;
      if (data.visits[0] && data.visits[0].url === u) data.visits[0].title = t;
      saveSoon();
    });
  }

  // reinicia el contador de rastreadores de la página al navegar
  wc.on('did-navigate', () => tabTrackers.set(wc.id, 0));
  wc.once('destroyed', () => tabTrackers.delete(wc.id));

  wc.on('found-in-page', (_e, r) =>
    sendUI(w, 'find-result', { active: r.activeMatchOrdinal, matches: r.matches }));

  wc.on('before-input-event', (e, input) => {
    if (handleShortcut(w, input)) e.preventDefault();
  });

  attachPageContextMenu(w, wc);

  // target=_blank y window.open abren una pestaña nueva, como en Safari
  wc.setWindowOpenHandler(({ url: targetUrl }) => {
    if (targetUrl.startsWith('http')) createTab(w, targetUrl);
    else shell.openExternal(targetUrl);
    return { action: 'deny' };
  });

  wc.loadURL(url);
  if (activate) activateTab(w, id); else broadcastTabs(w);
  return id;
}

function activateTab(w, id) {
  if (!w.tabs.has(id) || !w.bw) return;
  closeFind(w, false);
  const previous = w.tabs.get(w.activeTabId);
  if (previous) w.bw.contentView.removeChildView(previous);
  w.activeTabId = id;
  w.bw.contentView.addChildView(w.tabs.get(id));
  layoutActiveTab(w);
  broadcastTabs(w);
}

function closeTab(w, id) {
  const view = w.tabs.get(id);
  if (!view) return;
  const url = view.webContents.getURL();
  if (/^https?:/.test(url) && !w.isPrivate) recentlyClosed.push(url);

  if (id === w.activeTabId) w.bw.contentView.removeChildView(view);
  view.webContents.close();
  w.tabs.delete(id);

  if (w.tabs.size === 0) { w.bw.close(); return; }
  if (id === w.activeTabId) activateTab(w, [...w.tabs.keys()].pop());
  else broadcastTabs(w);
}

/* ------------------------------------------------------ buscar en la página */

function openFind(w) {
  if (!w.findOpen) { w.findOpen = true; layoutActiveTab(w); }
  sendUI(w, 'find-open');
  w.bw?.webContents.focus();
}

function closeFind(w, refocusPage = true) {
  if (!w.findOpen) return;
  w.findOpen = false;
  w.tabs.get(w.activeTabId)?.webContents.stopFindInPage('keepSelection');
  layoutActiveTab(w);
  sendUI(w, 'find-close');
  if (refocusPage) w.tabs.get(w.activeTabId)?.webContents.focus();
}

/* ------------------------------------------------------------ barra lateral */

function toggleSidebar(w) {
  w.sidebarOpen = !w.sidebarOpen;
  layoutActiveTab(w);
  sendUI(w, 'sidebar-set', w.sidebarOpen);
  if (w.sidebarOpen) sendUI(w, 'reading-updated', data.readingList);
}

function openSidebarPanel(w, panel) {
  if (!w.sidebarOpen) toggleSidebar(w);
  sendUI(w, 'sidebar-panel', panel);
}

/* -------------------------------------------------------------- marcadores */

function broadcastBookmarks() { sendAllUI('bookmarks-updated', data.bookmarks); }

function toggleBookmarkActive(w) {
  const wc = w.tabs.get(w.activeTabId)?.webContents;
  if (!wc) return;
  const url = wc.getURL();
  if (!/^https?:/.test(url)) return;
  if (data.bookmarks.some(b => b.url === url)) {
    data.bookmarks = data.bookmarks.filter(b => b.url !== url);
  } else {
    data.bookmarks.unshift({ name: wc.getTitle() || url, url, added: Date.now() });
  }
  saveSoon();
  broadcastBookmarks();
  for (const win of wins.values()) broadcastTabs(win);   // refresca la estrella
}

/* ------------------------------------------------------- centro de seguridad */

let secPopup = null;

function closeSecurityPopup() {
  if (secPopup && !secPopup.isDestroyed()) secPopup.close();
  secPopup = null;
}

function openSecurityPopup(w, anchor) {
  closeSecurityPopup();
  const cb = w.bw.getContentBounds();
  secPopup = new BrowserWindow({
    parent: w.bw,
    frame: false,
    resizable: false,
    movable: false,
    skipTaskbar: true,
    show: false,
    width: 330,
    height: 348,
    x: Math.round(cb.x + anchor.x),
    y: Math.round(cb.y + anchor.y + 8),
    backgroundColor: '#00000000',
    backgroundMaterial: 'acrylic',
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      preload: path.join(__dirname, 'tab-preload.js'),
    },
  });
  secPopup.targetWinId = w.id;
  secPopup.loadFile(path.join(__dirname, 'ui', 'security.html'));
  secPopup.once('ready-to-show', () => secPopup.show());
  secPopup.on('blur', closeSecurityPopup);
  secPopup.on('closed', () => { secPopup = null; });
}

function securityTarget() {
  if (!secPopup) return null;
  const w = wins.get(secPopup.targetWinId);
  const wc = w?.tabs.get(w.activeTabId)?.webContents;
  return w && wc ? { w, wc } : null;
}

/* ------------------------------------------------------------------ web apps */

function slugify(s) {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '')
          .replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, ' ').slice(0, 50) || 'App web';
}

function openWebAppWindow(url, title) {
  const appWin = new BrowserWindow({
    width: 1100,
    height: 760,
    autoHideMenuBar: true,
    title: title || url,
    webPreferences: { sandbox: true, contextIsolation: true },
  });
  appWin.loadURL(url);
  appWin.webContents.setWindowOpenHandler(({ url: u }) => {
    shell.openExternal(u);
    return { action: 'deny' };
  });
  return appWin;
}

async function installWebApp(w) {
  const wc = w.tabs.get(w.activeTabId)?.webContents;
  if (!wc) return;
  const url = wc.getURL();
  if (!/^https?:/.test(url)) return;
  const title = slugify(wc.getTitle() || new URL(url).hostname);
  const host = new URL(url).hostname;

  const args = `"${app.getAppPath()}" --webapp="${url}" --webapp-title="${title}"`;
  const linkOpts = {
    target: process.execPath,
    args,
    description: `${title} — app web de Aurora`,
    appUserModelId: `aurora.webapp.${host}`,
  };
  let created = false;
  try {
    created = shell.writeShortcutLink(path.join(app.getPath('desktop'), `${title}.lnk`), 'create', linkOpts);
    // también en el menú Inicio, para poder anclarla a la barra de tareas
    const startMenu = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', `${title}.lnk`);
    shell.writeShortcutLink(startMenu, 'create', linkOpts);
  } catch {}

  openWebAppWindow(url, title);
  dialog.showMessageBox(w.bw, {
    type: 'info',
    title: 'App instalada',
    message: `"${title}" se abrió como aplicación.`,
    detail: created
      ? 'Se creó un acceso directo en el escritorio y en el menú Inicio. Desde el menú Inicio puedes anclarla a la barra de tareas.'
      : 'No se pudo crear el acceso directo, pero puedes volver a abrirla desde este menú.',
    buttons: ['Entendido'],
  });
}

/* -------------------------------------------------------- atajos de teclado */

function handleShortcut(w, input) {
  if (input.type !== 'keyDown' || !input.control || input.alt || input.meta) return false;
  const key = (input.key || '').toLowerCase();
  const wc = w.tabs.get(w.activeTabId)?.webContents;
  const ids = [...w.tabs.keys()];

  if (key === 'tab') {               // Ctrl+Tab / Ctrl+Mayús+Tab: ciclar pestañas
    if (ids.length > 1) {
      const i = ids.indexOf(w.activeTabId);
      activateTab(w, ids[(i + (input.shift ? -1 : 1) + ids.length) % ids.length]);
    }
    return true;
  }

  if (input.shift) {
    if (key === 't') { const u = recentlyClosed.pop(); if (u) createTab(w, u); return true; }
    if (key === 'n') { createWindow(true, PAGES.start); return true; }
    if (key === 'd') { addActiveToReading(w); return true; }
    if (key === 'l') { toggleSidebar(w); return true; }
    if (key === 'b') { openSidebarPanel(w, 'bookmarks'); return true; }
    return false;
  }

  if (key === 't') { createTab(w); return true; }
  if (key === 'n') { createWindow(false, PAGES.start); return true; }
  if (key === 'w') { if (w.activeTabId !== null) closeTab(w, w.activeTabId); return true; }
  if (key === 'l') { sendUI(w, 'focus-address'); w.bw?.webContents.focus(); return true; }
  if (key === 'r') { wc?.reload(); return true; }
  if (key === 'f') { openFind(w); return true; }
  if (key === 'j') { createTab(w, PAGES.downloads); return true; }
  if (key === 'h') { openSidebarPanel(w, 'history'); return true; }
  if (key === 'd') { toggleBookmarkActive(w); return true; }
  if (key === '=' || key === '+') { if (wc) wc.setZoomLevel(Math.min(wc.getZoomLevel() + 0.5, 5)); return true; }
  if (key === '-') { if (wc) wc.setZoomLevel(Math.max(wc.getZoomLevel() - 0.5, -5)); return true; }
  if (key === '0') { wc?.setZoomLevel(0); return true; }
  if (/^[1-9]$/.test(key)) {         // Ctrl+1…8 selecciona; Ctrl+9 la última
    const n = key === '9' ? ids.length - 1 : Number(key) - 1;
    if (ids[n] !== undefined) activateTab(w, ids[n]);
    return true;
  }
  return false;
}

/* ---------------------------------------------------------- menú principal */

function showAppMenu(w) {
  const wc = w.tabs.get(w.activeTabId)?.webContents;
  const zoomPct = wc ? Math.round(wc.getZoomFactor() * 100) : 100;
  const canInstall = wc && /^https?:/.test(wc.getURL());
  Menu.buildFromTemplate([
    { label: 'Nueva pestaña', accelerator: 'CmdOrCtrl+T', registerAccelerator: false,
      click: () => createTab(w) },
    { label: 'Nueva ventana', accelerator: 'CmdOrCtrl+N', registerAccelerator: false,
      click: () => createWindow(false, PAGES.start) },
    { label: 'Nueva ventana privada', accelerator: 'CmdOrCtrl+Shift+N', registerAccelerator: false,
      click: () => createWindow(true, PAGES.start) },
    { type: 'separator' },
    { label: `Tamaño de página: ${zoomPct} %`, enabled: false },
    { label: 'Acercar', accelerator: 'CmdOrCtrl+=', registerAccelerator: false,
      click: () => wc && wc.setZoomLevel(Math.min(wc.getZoomLevel() + 0.5, 5)) },
    { label: 'Alejar', accelerator: 'CmdOrCtrl+-', registerAccelerator: false,
      click: () => wc && wc.setZoomLevel(Math.max(wc.getZoomLevel() - 0.5, -5)) },
    { label: 'Tamaño real', accelerator: 'CmdOrCtrl+0', registerAccelerator: false,
      click: () => wc?.setZoomLevel(0) },
    { type: 'separator' },
    { label: 'Buscar en la página…', accelerator: 'CmdOrCtrl+F', registerAccelerator: false,
      click: () => openFind(w) },
    { label: 'Marcadores', accelerator: 'CmdOrCtrl+Shift+B', registerAccelerator: false,
      click: () => openSidebarPanel(w, 'bookmarks') },
    { label: 'Lista de lectura', accelerator: 'CmdOrCtrl+Shift+L', registerAccelerator: false,
      click: () => openSidebarPanel(w, 'reading') },
    { label: 'Historial', accelerator: 'CmdOrCtrl+H', registerAccelerator: false,
      click: () => openSidebarPanel(w, 'history') },
    { label: 'Descargas', accelerator: 'CmdOrCtrl+J', registerAccelerator: false,
      click: () => createTab(w, PAGES.downloads) },
    { type: 'separator' },
    { label: 'Instalar sitio como aplicación…', enabled: !!canInstall,
      click: () => installWebApp(w) },
    { type: 'separator' },
    { label: 'Eliminar datos de navegación…', click: () => createTab(w, PAGES.settings + '#privacidad') },
    { label: 'Configuración', click: () => createTab(w, PAGES.settings) },
    { type: 'separator' },
    { label: 'Salir de Aurora', click: () => app.quit() },
  ]).popup({ window: w.bw });
}

/* ------------------------------------------------------- menús contextuales */

function searchURL(q) {
  const engine = ENGINES[data.settings.searchEngine] || ENGINES.duckduckgo;
  return engine.url + encodeURIComponent(q);
}

function attachPageContextMenu(w, wc) {
  wc.on('context-menu', (_e, p) => {
    if ((p.pageURL || '').startsWith('file://')) return;  // las páginas internas dibujan el suyo
    const items = [];
    const sel = (p.selectionText || '').trim();
    const engineName = (ENGINES[data.settings.searchEngine] || ENGINES.duckduckgo).name;

    if (p.linkURL) {
      items.push(
        { label: 'Abrir enlace en una pestaña nueva', click: () => createTab(w, p.linkURL, false) },
        { label: 'Añadir enlace a la lista de lectura', click: () => addToReadingList(p.linkURL, p.linkText || p.linkURL) },
        { label: 'Copiar enlace', click: () => clipboard.writeText(p.linkURL) },
        { type: 'separator' },
      );
    }
    if (p.mediaType === 'image' && p.srcURL) {
      items.push(
        { label: 'Guardar imagen como…', click: () => wc.downloadURL(p.srcURL) },
        { label: 'Copiar imagen', click: () => wc.copyImageAt(p.x, p.y) },
        { label: 'Copiar dirección de la imagen', click: () => clipboard.writeText(p.srcURL) },
        { type: 'separator' },
      );
    }
    if (sel) {
      items.push(
        { label: 'Copiar', click: () => wc.copy() },
        { label: `Buscar “${sel.length > 24 ? sel.slice(0, 24) + '…' : sel}” en ${engineName}`,
          click: () => createTab(w, searchURL(sel)) },
        { type: 'separator' },
      );
    }
    if (p.isEditable) {
      items.push(
        { label: 'Cortar', enabled: !!sel, click: () => wc.cut() },
        { label: 'Pegar', click: () => wc.paste() },
        { label: 'Seleccionar todo', click: () => wc.selectAll() },
        { type: 'separator' },
      );
    }
    if (!p.linkURL && !sel && !p.isEditable && p.mediaType === 'none') {
      items.push(
        { label: 'Atrás',    enabled: wc.navigationHistory.canGoBack(),    click: () => wc.navigationHistory.goBack() },
        { label: 'Adelante', enabled: wc.navigationHistory.canGoForward(), click: () => wc.navigationHistory.goForward() },
        { label: 'Recargar página', click: () => wc.reload() },
        { type: 'separator' },
        { label: 'Añadir página a la lista de lectura', click: () => addToReadingList(wc.getURL(), wc.getTitle()) },
        { label: 'Copiar dirección de la página', click: () => clipboard.writeText(wc.getURL()) },
        { type: 'separator' },
      );
    }
    items.push({ label: 'Inspeccionar elemento', click: () => wc.inspectElement(p.x, p.y) });
    Menu.buildFromTemplate(items).popup({ window: w.bw });
  });
}

ipcMain.on('tab:menu', (e, id) => {
  const w = wFromUI(e);
  const view = w?.tabs.get(id);
  if (!view) return;
  const wc = view.webContents;
  const muted = wc.isAudioMuted();
  Menu.buildFromTemplate([
    { label: 'Nueva pestaña', click: () => createTab(w) },
    { type: 'separator' },
    { label: 'Recargar pestaña', click: () => wc.reload() },
    { label: 'Duplicar pestaña', click: () => createTab(w, wc.getURL(), false) },
    { label: muted ? 'Activar sonido de la pestaña' : 'Silenciar pestaña',
      click: () => { wc.setAudioMuted(!muted); broadcastTabs(w); } },
    { type: 'separator' },
    { label: 'Cerrar pestaña', click: () => closeTab(w, id) },
    { label: 'Cerrar las demás pestañas', enabled: w.tabs.size > 1,
      click: () => [...w.tabs.keys()].filter(t => t !== id).forEach(t => closeTab(w, t)) },
  ]).popup({ window: w.bw });
});

/* ------------------------------------------------- barra de direcciones */

function normalizeInput(text) {
  const value = text.trim();
  if (!value) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return value;           // ya tiene esquema
  if (/^[\w-]+(\.[\w-]+)+(:\d+)?(\/.*)?$/.test(value)) return `https://${value}`; // parece dominio
  return searchURL(value);                                            // búsqueda
}

/* -------------------------------------------------------------------- IPC */

ipcMain.on('app:menu', e => { const w = wFromUI(e); if (w) showAppMenu(w); });

ipcMain.on('tab:new', e => { const w = wFromUI(e); if (w) createTab(w); });
ipcMain.on('tab:activate', (e, id) => { const w = wFromUI(e); if (w) activateTab(w, id); });
ipcMain.on('tab:close', (e, id) => { const w = wFromUI(e); if (w) closeTab(w, id); });
ipcMain.on('tab:mute', (e, id) => {
  const w = wFromUI(e);
  const wc = w?.tabs.get(id)?.webContents;
  if (wc) { wc.setAudioMuted(!wc.isAudioMuted()); broadcastTabs(w); }
});

ipcMain.on('nav:go', (e, text) => {
  const w = wFromUI(e);
  const url = normalizeInput(text);
  const view = w?.tabs.get(w.activeTabId);
  if (url && view) view.webContents.loadURL(url);
});
ipcMain.on('nav:back',    e => wFromUI(e)?.tabs.get(wFromUI(e).activeTabId)?.webContents.navigationHistory.goBack());
ipcMain.on('nav:forward', e => wFromUI(e)?.tabs.get(wFromUI(e).activeTabId)?.webContents.navigationHistory.goForward());
ipcMain.on('nav:reload',  e => wFromUI(e)?.tabs.get(wFromUI(e).activeTabId)?.webContents.reload());
ipcMain.on('nav:stop',    e => wFromUI(e)?.tabs.get(wFromUI(e).activeTabId)?.webContents.stop());

ipcMain.on('window:minimize', e => wFromUI(e)?.bw.minimize());
ipcMain.on('window:maximize', e => {
  const bw = wFromUI(e)?.bw;
  if (bw) bw.isMaximized() ? bw.unmaximize() : bw.maximize();
});
ipcMain.on('window:close', e => wFromUI(e)?.bw.close());

ipcMain.on('sidebar:toggle', e => { const w = wFromUI(e); if (w) toggleSidebar(w); });
ipcMain.handle('reading:list', () => data.readingList);
ipcMain.on('reading:add', e => { const w = wFromUI(e); if (w) addActiveToReading(w); });
ipcMain.on('reading:open', (e, id) => {
  const w = wFromUI(e);
  const item = data.readingList.find(i => i.id === id);
  if (!w || !item) return;
  item.read = true;
  saveSoon();
  broadcastReading();
  const view = w.tabs.get(w.activeTabId);
  if (view) view.webContents.loadURL(item.url); else createTab(w, item.url);
});
ipcMain.on('reading:remove', (_e, id) => {
  data.readingList = data.readingList.filter(i => i.id !== id);
  saveSoon();
  broadcastReading();
});

ipcMain.on('find:query', (e, text, opts) => {
  const w = wFromUI(e);
  const wc = w?.tabs.get(w.activeTabId)?.webContents;
  if (!wc) return;
  if (!text) {
    wc.stopFindInPage('clearSelection');
    sendUI(w, 'find-result', { active: 0, matches: 0 });
    return;
  }
  wc.findInPage(text, { forward: opts?.forward !== false, findNext: !!opts?.findNext });
});
ipcMain.on('find:close', e => { const w = wFromUI(e); if (w) closeFind(w); });

/* --- marcadores --- */

ipcMain.handle('bookmarks:list', () => data.bookmarks);
ipcMain.on('bookmark:toggle', e => { const w = wFromUI(e); if (w) toggleBookmarkActive(w); });
ipcMain.on('bookmark:open', (e, url) => {
  const w = wFromUI(e);
  const view = w?.tabs.get(w.activeTabId);
  if (view && /^https?:/.test(url)) view.webContents.loadURL(url);
});
ipcMain.on('bookmark:remove', (e, url) => {
  data.bookmarks = data.bookmarks.filter(b => b.url !== url);
  saveSoon();
  broadcastBookmarks();
  for (const win of wins.values()) broadcastTabs(win);
});

/* --- historial --- */

ipcMain.handle('history:list', () => data.visits.slice(0, 300));
ipcMain.on('history:open', (e, url) => {
  const w = wFromUI(e);
  const view = w?.tabs.get(w.activeTabId);
  if (view && /^https?:/.test(url)) view.webContents.loadURL(url);
});
ipcMain.on('history:remove', (_e, { url, time }) => {
  data.visits = data.visits.filter(v => !(v.url === url && v.time === time));
  saveSoon();
  sendAllUI('history-updated');
});
ipcMain.on('history:clear', () => {
  data.visits = [];
  data.history = {};
  saveSoon();
  sendAllUI('history-updated');
});

/* --- centro de seguridad --- */

ipcMain.on('security:open', (e, anchor) => {
  const w = wFromUI(e);
  if (w) openSecurityPopup(w, anchor);
});

ipcMain.handle('security:data', (e) => {
  if (!fromPage(e, PAGES.security)) return null;
  const t = securityTarget();
  if (!t) return null;
  const url = t.wc.getURL();
  let host = '';
  try { host = new URL(url).hostname; } catch {}
  return {
    host,
    internal: url.startsWith('file://'),
    secure: url.startsWith('https://'),
    trackers: tabTrackers.get(t.wc.id) || 0,
    blocking: data.settings.trackerBlocking,
    isPrivate: t.w.isPrivate,
  };
});
ipcMain.handle('security:toggle-blocking', (e, on) => {
  if (!fromPage(e, PAGES.security)) return;
  data.settings.trackerBlocking = !!on;
  saveSoon();
});
ipcMain.handle('security:clear-site', async (e) => {
  if (!fromPage(e, PAGES.security)) return false;
  const t = securityTarget();
  if (!t) return false;
  const url = t.wc.getURL();
  let origin;
  try { origin = new URL(url).origin; } catch { return false; }
  const sess = t.w.isPrivate ? session.fromPartition('aurora-private') : session.defaultSession;
  await sess.clearStorageData({ origin, storages: ['cookies', 'localstorage', 'indexdb', 'serviceworkers', 'cachestorage'] });
  t.wc.reload();
  return true;
});
ipcMain.handle('security:open-settings', (e) => {
  if (!fromPage(e, PAGES.security)) return;
  const t = securityTarget();
  if (t) createTab(t.w, PAGES.settings + '#privacidad');
  closeSecurityPopup();
});
ipcMain.handle('security:close', (e) => {
  if (fromPage(e, PAGES.security)) closeSecurityPopup();
});

/* --------------------------------------------- IPC de las páginas internas */

const senderPage = (e) => ((e.senderFrame && e.senderFrame.url) || e.sender.getURL() || '');
const fromPage = (e, page) => senderPage(e).startsWith(page);

/* --- página de inicio --- */

ipcMain.handle('start:data', (e) => {
  if (!fromPage(e, PAGES.start)) return null;
  return {
    settings: data.settings,
    favorites: data.favorites,
    frequent: frequentTop(8),
    readingList: data.readingList.slice(0, 8),
    trackersBlocked: data.trackersBlocked,
  };
});
ipcMain.handle('start:set-sections', (e, sections) => {
  if (!fromPage(e, PAGES.start)) return;
  Object.assign(data.settings.sections, sections);
  saveSoon();
});
ipcMain.handle('start:set-background', (e, bg) => {
  if (!fromPage(e, PAGES.start)) return;
  Object.assign(data.settings.background, bg);
  saveSoon();
});
ipcMain.handle('start:choose-bg', async (e) => {
  if (!fromPage(e, PAGES.start)) return null;
  const w = wFromTab(e);
  const { canceled, filePaths } = await dialog.showOpenDialog(w?.bw, {
    title: 'Elegir imagen de fondo',
    filters: [{ name: 'Imágenes', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif'] }],
    properties: ['openFile'],
  });
  if (canceled || !filePaths[0]) return null;
  const url = pathToFileURL(filePaths[0]).href;
  data.settings.background = { id: 'custom', custom: url };
  saveSoon();
  return url;
});
ipcMain.handle('start:add-favorite', (e, fav) => {
  if (!fromPage(e, PAGES.start) || !fav || !fav.url) return;
  let url = String(fav.url).trim();
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  let parsed;
  try { parsed = new URL(url); } catch { return; }
  if (!data.favorites.some(f => f.url === url)) {
    data.favorites.push({ name: (fav.name || parsed.hostname).slice(0, 40), url });
  }
  saveSoon();
});
ipcMain.handle('start:remove-favorite', (e, url) => {
  if (!fromPage(e, PAGES.start)) return;
  data.favorites = data.favorites.filter(f => f.url !== url);
  saveSoon();
});
ipcMain.handle('start:remove-frequent', (e, url) => {
  if (!fromPage(e, PAGES.start)) return;
  delete data.history[url];
  saveSoon();
});
ipcMain.handle('start:remove-reading', (e, id) => {
  if (!fromPage(e, PAGES.start)) return;
  data.readingList = data.readingList.filter(i => i.id !== id);
  saveSoon();
  broadcastReading();
});
ipcMain.handle('start:mark-read', (e, id) => {
  if (!fromPage(e, PAGES.start)) return;
  const item = data.readingList.find(i => i.id === id);
  if (item) { item.read = true; saveSoon(); broadcastReading(); }
});

/* --- configuración --- */

ipcMain.handle('settings:get', (e) => {
  if (!fromPage(e, PAGES.settings)) return null;
  return {
    searchEngine: data.settings.searchEngine,
    trackerBlocking: data.settings.trackerBlocking,
    trackersBlocked: data.trackersBlocked,
    engines: Object.entries(ENGINES).map(([id, eng]) => ({ id, name: eng.name })),
    version: app.getVersion(),
  };
});
ipcMain.handle('settings:set', (e, patch) => {
  if (!fromPage(e, PAGES.settings) || !patch) return;
  if (patch.searchEngine in ENGINES) data.settings.searchEngine = patch.searchEngine;
  if (typeof patch.trackerBlocking === 'boolean') data.settings.trackerBlocking = patch.trackerBlocking;
  saveSoon();
});
ipcMain.handle('settings:clear', async (e, what) => {
  if (!fromPage(e, PAGES.settings)) return false;
  if (what === 'history') {
    data.history = {};
    data.visits = [];
    recentlyClosed.length = 0;
    saveSoon();
    sendAllUI('history-updated');
  } else if (what === 'cookies') {
    await session.defaultSession.clearStorageData({
      storages: ['cookies', 'localstorage', 'indexdb', 'serviceworkers', 'cachestorage'],
    });
  } else if (what === 'cache') {
    await session.defaultSession.clearCache();
  }
  return true;
});

/* --- descargas --- */

ipcMain.handle('dl:list', (e) => fromPage(e, PAGES.downloads) ? downloads : null);
ipcMain.handle('dl:open', (e, id) => {
  if (!fromPage(e, PAGES.downloads)) return;
  const rec = downloads.find(d => d.id === id);
  if (rec && rec.state === 'completed') shell.openPath(rec.path);
});
ipcMain.handle('dl:show', (e, id) => {
  if (!fromPage(e, PAGES.downloads)) return;
  const rec = downloads.find(d => d.id === id);
  if (rec) shell.showItemInFolder(rec.path);
});
ipcMain.handle('dl:cancel', (e, id) => {
  if (!fromPage(e, PAGES.downloads)) return;
  dlItems.get(id)?.cancel();
});
ipcMain.handle('dl:clear', (e) => {
  if (!fromPage(e, PAGES.downloads)) return;
  for (let i = downloads.length - 1; i >= 0; i--) {
    if (downloads[i].state !== 'progressing' && downloads[i].state !== 'paused') downloads.splice(i, 1);
  }
});

/* --- bienvenida --- */

ipcMain.handle('welcome:done', (e) => {
  if (!fromPage(e, PAGES.welcome)) return;
  data.onboarded = true;
  saveNow();
});

/* ----------------------------------------------------------------- ciclo */

// ¿lanzado como app web desde un acceso directo?
const webappArg = process.argv.find(a => a.startsWith('--webapp='));
const webappTitleArg = process.argv.find(a => a.startsWith('--webapp-title='));

app.whenReady().then(() => {
  loadData();

  if (webappArg) {                   // modo app: una sola ventana, sin navegador
    const url = webappArg.slice('--webapp='.length).replace(/^"|"$/g, '');
    const title = webappTitleArg ? webappTitleArg.slice('--webapp-title='.length).replace(/^"|"$/g, '') : '';
    try { app.setAppUserModelId(`aurora.webapp.${new URL(url).hostname}`); } catch {}
    openWebAppWindow(url, title);
    return;
  }

  setupTrackerBlocking(session.defaultSession);
  watchDownloads(session.defaultSession);
  const privateSession = session.fromPartition('aurora-private');   // efímera
  setupTrackerBlocking(privateSession);
  watchDownloads(privateSession);
  createWindow();
});
app.on('before-quit', () => { clearTimeout(saveTimer); saveNow(); });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });

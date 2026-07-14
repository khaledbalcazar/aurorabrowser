// preload.js — expone una API mínima y segura a la interfaz del navegador
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('aurora', {
  // menú principal
  appMenu: () => ipcRenderer.send('app:menu'),

  // pestañas
  newTab:      ()   => ipcRenderer.send('tab:new'),
  activateTab: (id) => ipcRenderer.send('tab:activate', id),
  closeTab:    (id) => ipcRenderer.send('tab:close', id),
  tabMenu:     (id) => ipcRenderer.send('tab:menu', id),
  toggleMute:  (id) => ipcRenderer.send('tab:mute', id),

  // navegación
  go:      (text) => ipcRenderer.send('nav:go', text),
  back:    ()     => ipcRenderer.send('nav:back'),
  forward: ()     => ipcRenderer.send('nav:forward'),
  reload:  ()     => ipcRenderer.send('nav:reload'),
  stop:    ()     => ipcRenderer.send('nav:stop'),

  // ventana
  minimize: () => ipcRenderer.send('window:minimize'),
  maximize: () => ipcRenderer.send('window:maximize'),
  close:    () => ipcRenderer.send('window:close'),

  // barra lateral y lista de lectura
  toggleSidebar: ()   => ipcRenderer.send('sidebar:toggle'),
  readingList:   ()   => ipcRenderer.invoke('reading:list'),
  readingAdd:    ()   => ipcRenderer.send('reading:add'),
  readingOpen:   (id) => ipcRenderer.send('reading:open', id),
  readingRemove: (id) => ipcRenderer.send('reading:remove', id),

  // marcadores e historial
  bookmarksList:  ()    => ipcRenderer.invoke('bookmarks:list'),
  bookmarkToggle: ()    => ipcRenderer.send('bookmark:toggle'),
  bookmarkOpen:   (url) => ipcRenderer.send('bookmark:open', url),
  bookmarkRemove: (url) => ipcRenderer.send('bookmark:remove', url),
  historyList:    ()    => ipcRenderer.invoke('history:list'),
  historyOpen:    (url) => ipcRenderer.send('history:open', url),
  historyRemove:  (v)   => ipcRenderer.send('history:remove', v),
  historyClear:   ()    => ipcRenderer.send('history:clear'),

  // centro de seguridad
  securityOpen: (anchor) => ipcRenderer.send('security:open', anchor),

  // buscar en la página
  findQuery: (text, opts) => ipcRenderer.send('find:query', text, opts),
  findClose: ()           => ipcRenderer.send('find:close'),

  // eventos desde el proceso principal
  onTabs:         (cb) => ipcRenderer.on('tabs-updated', (_e, tabs) => cb(tabs)),
  onFavicon:      (cb) => ipcRenderer.on('tab-favicon', (_e, data) => cb(data)),
  onWindowState:  (cb) => ipcRenderer.on('window-state', (_e, s) => cb(s)),
  onFocusChange:  (cb) => ipcRenderer.on('window-focus', (_e, focused) => cb(focused)),
  onSidebar:      (cb) => ipcRenderer.on('sidebar-set', (_e, open) => cb(open)),
  onReading:      (cb) => ipcRenderer.on('reading-updated', (_e, list) => cb(list)),
  onReadingPulse: (cb) => ipcRenderer.on('reading-pulse', () => cb()),
  onFindOpen:     (cb) => ipcRenderer.on('find-open', () => cb()),
  onFindClose:    (cb) => ipcRenderer.on('find-close', () => cb()),
  onFindResult:   (cb) => ipcRenderer.on('find-result', (_e, r) => cb(r)),
  onFocusAddress: (cb) => ipcRenderer.on('focus-address', () => cb()),
  onPrivateMode:  (cb) => ipcRenderer.on('private-mode', (_e, isPrivate) => cb(isPrivate)),
  onSidebarPanel: (cb) => ipcRenderer.on('sidebar-panel', (_e, panel) => cb(panel)),
  onBookmarks:    (cb) => ipcRenderer.on('bookmarks-updated', (_e, list) => cb(list)),
  onHistory:      (cb) => ipcRenderer.on('history-updated', () => cb()),
});

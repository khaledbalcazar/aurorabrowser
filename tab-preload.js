// tab-preload.js — se inyecta en cada pestaña, pero solo expone APIs
// cuando el documento es una de las páginas internas empaquetadas.
// El proceso principal vuelve a validar el origen de cada llamada.

const { contextBridge, ipcRenderer } = require('electron');

let page = '';
try {
  const here = new URL(location.href);
  if (here.protocol === 'file:') page = here.pathname.split('/').pop();
} catch {}

if (page === 'startpage.html') {
  contextBridge.exposeInMainWorld('auroraStart', {
    getData:          ()    => ipcRenderer.invoke('start:data'),
    setSections:      (s)   => ipcRenderer.invoke('start:set-sections', s),
    setBackground:    (bg)  => ipcRenderer.invoke('start:set-background', bg),
    chooseBackground: ()    => ipcRenderer.invoke('start:choose-bg'),
    addFavorite:      (fav) => ipcRenderer.invoke('start:add-favorite', fav),
    removeFavorite:   (url) => ipcRenderer.invoke('start:remove-favorite', url),
    removeFrequent:   (url) => ipcRenderer.invoke('start:remove-frequent', url),
    removeReading:    (id)  => ipcRenderer.invoke('start:remove-reading', id),
    markRead:         (id)  => ipcRenderer.invoke('start:mark-read', id),
  });
}

if (page === 'settings.html') {
  contextBridge.exposeInMainWorld('auroraSettings', {
    get:   ()      => ipcRenderer.invoke('settings:get'),
    set:   (patch) => ipcRenderer.invoke('settings:set', patch),
    clear: (what)  => ipcRenderer.invoke('settings:clear', what),
  });
}

if (page === 'downloads.html') {
  contextBridge.exposeInMainWorld('auroraDownloads', {
    list:   ()   => ipcRenderer.invoke('dl:list'),
    open:   (id) => ipcRenderer.invoke('dl:open', id),
    show:   (id) => ipcRenderer.invoke('dl:show', id),
    cancel: (id) => ipcRenderer.invoke('dl:cancel', id),
    clear:  ()   => ipcRenderer.invoke('dl:clear'),
  });
}

if (page === 'security.html') {
  contextBridge.exposeInMainWorld('auroraSecurity', {
    data:           ()   => ipcRenderer.invoke('security:data'),
    toggleBlocking: (on) => ipcRenderer.invoke('security:toggle-blocking', on),
    clearSite:      ()   => ipcRenderer.invoke('security:clear-site'),
    openSettings:   ()   => ipcRenderer.invoke('security:open-settings'),
    close:          ()   => ipcRenderer.invoke('security:close'),
  });
}

if (page === 'welcome.html') {
  contextBridge.exposeInMainWorld('auroraWelcome', {
    done: () => ipcRenderer.invoke('welcome:done'),
  });
}

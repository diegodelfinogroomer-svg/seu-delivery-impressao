const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('sd', {
  estado: () => ipcRenderer.invoke('estado'),
  parear: (d) => ipcRenderer.invoke('parear', d),
  salvar: (d) => ipcRenderer.invoke('salvar', d),
  teste: (via) => ipcRenderer.invoke('teste', via),
  desconectar: () => ipcRenderer.invoke('desconectar'),
  aoMudar: (fn) => ipcRenderer.on('estado', (_e, d) => fn(d)),
});

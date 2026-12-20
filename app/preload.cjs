// The only bridge between the setup window and the app: a few named actions, no Node access.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('lab', {
  state: () => ipcRenderer.invoke('state'),
  fix: id => ipcRenderer.invoke('fix', id),
  pick: () => ipcRenderer.invoke('pick'),
  use: dir => ipcRenderer.invoke('use', dir),
  newApp: (name, about) => ipcRenderer.invoke('newApp', name, about),
  clone: url => ipcRenderer.invoke('clone', url),
  connect: id => ipcRenderer.invoke('connect', id),
  phones: n => ipcRenderer.invoke('phones', n),
  stopPhones: () => ipcRenderer.invoke('stopPhones'),
  phone: on => ipcRenderer.invoke('phone', on),
  phoneNewLinks: () => ipcRenderer.invoke('phoneNewLinks'),
  wall: () => ipcRenderer.invoke('wall'),
  remote: on => ipcRenderer.invoke('remote', on),
  remoteNew: () => ipcRenderer.invoke('remoteNew'),
  lid: allow => ipcRenderer.invoke('lid', allow),
  copy: text => ipcRenderer.invoke('copy', text),
  ghLogin: () => ipcRenderer.invoke('ghLogin'),
  ghCancel: () => ipcRenderer.invoke('ghCancel'),
  ghLogout: () => ipcRenderer.invoke('ghLogout'),
  ghRepos: () => ipcRenderer.invoke('ghRepos'),
  open: url => ipcRenderer.invoke('open', url),
  onProgress: cb => ipcRenderer.on('progress', (_e, d) => cb(d)),
  onHelper: cb => ipcRenderer.on('helper', (_e, d) => cb(d)),
});

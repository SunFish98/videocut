const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  // File dialogs
  openSlides: () => ipcRenderer.invoke('dialog:open-slides'),
  saveVideo: () => ipcRenderer.invoke('dialog:save-video'),

  // Screen capture sources
  getSources: () => ipcRenderer.invoke('get-sources'),

  // File operations
  readFileBase64: (filePath) =>
    ipcRenderer.invoke('read-file-base64', filePath),
  readFileBuffer: (filePath) =>
    ipcRenderer.invoke('read-file-buffer', filePath),
  saveBlob: (arrayBuffer, filePath) =>
    ipcRenderer.invoke('save-blob', arrayBuffer, filePath),

  // Video conversion
  convertToMp4: (webmPath, mp4Path) =>
    ipcRenderer.invoke('convert-to-mp4', webmPath, mp4Path),

  // PPT conversion
  convertPptxToPdf: (pptxPath) =>
    ipcRenderer.invoke('convert-pptx-to-pdf', pptxPath),

  // Temp directory
  getTempDir: () => ipcRenderer.invoke('get-temp-dir'),
});

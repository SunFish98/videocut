const {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  desktopCapturer,
  protocol,
  net,
  session,
} = require('electron');
const path = require('path');
const fs = require('fs');
const url = require('url');
const { execFile, execFileSync } = require('child_process');

// Register custom protocol before app is ready
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

let mainWindow;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    title: 'VideoCut',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 16 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.loadURL('app://localhost/src/index.html');
}

app.whenReady().then(() => {
  // Handle custom protocol for serving local files
  protocol.handle('app', (request) => {
    const { pathname } = new URL(request.url);
    const filePath = path.join(
      __dirname,
      decodeURIComponent(pathname)
    );
    return net.fetch(url.pathToFileURL(filePath).toString());
  });

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// ---- IPC Handlers ----

// Open file dialog for importing slides (PDF / images / PPTX)
ipcMain.handle('dialog:open-slides', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Import Slides',
    filters: [
      { name: 'Presentations', extensions: ['pdf', 'pptx', 'ppt'] },
      { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] },
      { name: 'All Files', extensions: ['*'] },
    ],
    properties: ['openFile', 'multiSelections'],
  });
  if (result.canceled) return null;
  return result.filePaths;
});

// Save file dialog
ipcMain.handle('dialog:save-video', async () => {
  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Save Video',
    defaultPath: `recording-${Date.now()}.mp4`,
    filters: [{ name: 'MP4 Video', extensions: ['mp4'] }],
  });
  if (result.canceled) return null;
  return result.filePath;
});

// Get screen capture sources
ipcMain.handle('get-sources', async () => {
  const sources = await desktopCapturer.getSources({
    types: ['window', 'screen'],
    thumbnailSize: { width: 320, height: 180 },
    fetchWindowIcons: true,
  });
  return sources.map((s) => ({
    id: s.id,
    name: s.name,
    thumbnail: s.thumbnail.toDataURL(),
    appIcon: s.appIcon ? s.appIcon.toDataURL() : null,
  }));
});

// Read a file and return as base64
ipcMain.handle('read-file-base64', async (_event, filePath) => {
  const buf = fs.readFileSync(filePath);
  const ext = path.extname(filePath).toLowerCase();
  let mime = 'application/octet-stream';
  if (ext === '.pdf') mime = 'application/pdf';
  else if (ext === '.png') mime = 'image/png';
  else if (['.jpg', '.jpeg'].includes(ext)) mime = 'image/jpeg';
  else if (ext === '.webp') mime = 'image/webp';
  else if (ext === '.gif') mime = 'image/gif';
  return { data: buf.toString('base64'), mime, ext };
});

// Read raw file buffer (for pdf.js)
ipcMain.handle('read-file-buffer', async (_event, filePath) => {
  return fs.readFileSync(filePath);
});

// Save recording blob to file
ipcMain.handle('save-blob', async (_event, arrayBuffer, filePath) => {
  fs.writeFileSync(filePath, Buffer.from(arrayBuffer));
  return true;
});

// Find ffmpeg binary on the system
function findFfmpeg() {
  const candidates = [
    '/opt/homebrew/bin/ffmpeg',       // Apple Silicon Homebrew
    '/usr/local/bin/ffmpeg',          // Intel Homebrew
    '/usr/bin/ffmpeg',                // System
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  // Try PATH
  try {
    const result = execFileSync('which', ['ffmpeg'], { encoding: 'utf8' });
    return result.trim();
  } catch {
    return null;
  }
}

// Convert WebM to MP4 using system ffmpeg
ipcMain.handle('convert-to-mp4', async (_event, webmPath, mp4Path) => {
  const ffmpegPath = findFfmpeg();
  if (!ffmpegPath) {
    throw new Error(
      'ffmpeg not found. Please install it: brew install ffmpeg'
    );
  }

  return new Promise((resolve, reject) => {
    execFile(
      ffmpegPath,
      [
        '-i', webmPath,
        '-c:v', 'libx264',
        '-preset', 'fast',
        '-crf', '23',
        '-c:a', 'aac',
        '-b:a', '128k',
        '-movflags', '+faststart',
        '-y',
        mp4Path,
      ],
      { timeout: 600000 },
      (error, _stdout, stderr) => {
        if (error) {
          reject(`ffmpeg failed: ${error.message}\n${stderr}`);
        } else {
          resolve(mp4Path);
        }
      }
    );
  });
});

// Convert PPTX to PDF using LibreOffice (if available)
ipcMain.handle('convert-pptx-to-pdf', async (_event, pptxPath) => {
  const outputDir = path.dirname(pptxPath);
  const baseName = path.basename(pptxPath, path.extname(pptxPath));
  const pdfPath = path.join(outputDir, `${baseName}.pdf`);

  // Try common LibreOffice paths on macOS
  const sofficePathCandidates = [
    '/Applications/LibreOffice.app/Contents/MacOS/soffice',
    '/usr/local/bin/soffice',
    'soffice',
  ];

  let sofficePath = null;
  for (const candidate of sofficePathCandidates) {
    try {
      execFileSync('which', [candidate]);
      sofficePath = candidate;
      break;
    } catch {
      if (fs.existsSync(candidate)) {
        sofficePath = candidate;
        break;
      }
    }
  }

  if (!sofficePath) {
    throw new Error(
      'LibreOffice not found. Please install LibreOffice to convert PPTX files, or export your presentation as PDF.'
    );
  }

  return new Promise((resolve, reject) => {
    execFile(
      sofficePath,
      [
        '--headless',
        '--convert-to',
        'pdf',
        '--outdir',
        outputDir,
        pptxPath,
      ],
      (error) => {
        if (error) {
          reject(
            `LibreOffice conversion failed: ${error.message}`
          );
        } else if (fs.existsSync(pdfPath)) {
          resolve(pdfPath);
        } else {
          reject('PDF output not found after conversion');
        }
      }
    );
  });
});

// Get temp directory path
ipcMain.handle('get-temp-dir', () => {
  const tmpDir = path.join(app.getPath('temp'), 'videocut');
  fs.mkdirSync(tmpDir, { recursive: true });
  return tmpDir;
});

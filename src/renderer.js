// ============================================================
// VideoCut - Renderer Process
// Handles camera, slides, screen capture, compositing, recording
// ============================================================

// We'll load pdf.js dynamically since it's an ES module
let pdfjsLib = null;

async function loadPdfJs() {
  if (pdfjsLib) return pdfjsLib;
  try {
    pdfjsLib = await import('/node_modules/pdfjs-dist/build/pdf.mjs');
    pdfjsLib.GlobalWorkerOptions.workerSrc =
      '/node_modules/pdfjs-dist/build/pdf.worker.mjs';
  } catch (err) {
    console.warn('Failed to load pdf.js ES module, trying legacy:', err);
    // Fallback: try legacy build
    try {
      pdfjsLib = await import('/node_modules/pdfjs-dist/legacy/build/pdf.mjs');
      pdfjsLib.GlobalWorkerOptions.workerSrc =
        '/node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs';
    } catch (err2) {
      console.error('Failed to load pdf.js:', err2);
      throw new Error('Could not load PDF library');
    }
  }
  return pdfjsLib;
}

// ============================================================
// SlideManager - handles PDF/image loading and rendering
// ============================================================
class SlideManager {
  constructor() {
    this.slides = []; // Array of { img: HTMLImageElement, thumb: string }
    this.currentIndex = 0;
    this.onSlideChange = null;
  }

  get currentSlide() {
    return this.slides[this.currentIndex] || null;
  }

  get totalSlides() {
    return this.slides.length;
  }

  async loadPDF(fileBuffer) {
    const pdfjs = await loadPdfJs();
    const pdf = await pdfjs.getDocument({ data: fileBuffer }).promise;
    const slides = [];

    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      // Render at 2x for high quality
      const viewport = page.getViewport({ scale: 2.0 });
      const canvas = document.createElement('canvas');
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      const ctx = canvas.getContext('2d');

      await page.render({ canvasContext: ctx, viewport }).promise;

      const img = new Image();
      img.src = canvas.toDataURL('image/png');
      await new Promise((resolve) => (img.onload = resolve));

      // Smaller thumbnail
      const thumbCanvas = document.createElement('canvas');
      thumbCanvas.width = 320;
      thumbCanvas.height = Math.round(320 * (viewport.height / viewport.width));
      const thumbCtx = thumbCanvas.getContext('2d');
      thumbCtx.drawImage(canvas, 0, 0, thumbCanvas.width, thumbCanvas.height);

      slides.push({
        img,
        thumb: thumbCanvas.toDataURL('image/jpeg', 0.7),
      });
    }

    this.slides = slides;
    this.currentIndex = 0;
    this._notifyChange();
  }

  async loadImages(filePaths) {
    const slides = [];

    for (const filePath of filePaths) {
      const { data, mime } = await window.electronAPI.readFileBase64(filePath);
      const img = new Image();
      img.src = `data:${mime};base64,${data}`;
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = reject;
      });

      // Generate thumbnail
      const thumbCanvas = document.createElement('canvas');
      thumbCanvas.width = 320;
      thumbCanvas.height = Math.round(
        320 * (img.naturalHeight / img.naturalWidth)
      );
      const thumbCtx = thumbCanvas.getContext('2d');
      thumbCtx.drawImage(img, 0, 0, thumbCanvas.width, thumbCanvas.height);

      slides.push({
        img,
        thumb: thumbCanvas.toDataURL('image/jpeg', 0.7),
      });
    }

    this.slides = slides;
    this.currentIndex = 0;
    this._notifyChange();
  }

  goTo(index) {
    if (index >= 0 && index < this.slides.length) {
      this.currentIndex = index;
      this._notifyChange();
    }
  }

  next() {
    this.goTo(this.currentIndex + 1);
  }

  prev() {
    this.goTo(this.currentIndex - 1);
  }

  _notifyChange() {
    if (this.onSlideChange) this.onSlideChange(this.currentIndex);
  }
}

// ============================================================
// VideoCompositor - canvas compositing engine
// ============================================================
class VideoCompositor {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.width = 1920;
    this.height = 1080;
    canvas.width = this.width;
    canvas.height = this.height;

    // Sources
    this.backgroundImage = null; // current slide image
    this.screenVideo = null; // screen capture video element
    this.cameraVideo = null; // camera video element

    // Camera PiP settings
    this.cameraPosition = 'bottom-right';
    this.cameraSize = 0.22; // fraction of canvas width
    this.showCamera = true;

    // State
    this.mode = 'slides'; // 'slides', 'screen', 'camera'
    this.isRunning = false;
    this.backgroundColor = '#1a1a2e';
  }

  setResolution(w, h) {
    this.width = w;
    this.height = h;
    this.canvas.width = w;
    this.canvas.height = h;
  }

  start() {
    if (this.isRunning) return;
    this.isRunning = true;
    this._renderLoop();
  }

  stop() {
    this.isRunning = false;
  }

  _renderLoop() {
    if (!this.isRunning) return;
    this._render();
    requestAnimationFrame(() => this._renderLoop());
  }

  _render() {
    const { ctx, width: w, height: h } = this;

    // Clear
    ctx.fillStyle = this.backgroundColor;
    ctx.fillRect(0, 0, w, h);

    // Draw main content based on mode
    if (this.mode === 'slides' && this.backgroundImage) {
      this._drawFitted(this.backgroundImage, 0, 0, w, h);
    } else if (this.mode === 'screen' && this.screenVideo) {
      if (this.screenVideo.readyState >= 2) {
        this._drawFitted(this.screenVideo, 0, 0, w, h);
      }
    } else if (this.mode === 'camera' && this.cameraVideo) {
      if (this.cameraVideo.readyState >= 2) {
        this._drawFitted(this.cameraVideo, 0, 0, w, h);
      }
      return; // No PiP in camera-only mode
    }

    // Draw camera PiP overlay (except in camera-only mode)
    if (
      this.showCamera &&
      this.cameraVideo &&
      this.cameraVideo.readyState >= 2 &&
      this.mode !== 'camera'
    ) {
      this._drawCameraPiP();
    }
  }

  _drawCameraPiP() {
    const { ctx, cameraVideo, width: w, height: h } = this;
    const pipW = w * this.cameraSize;
    const aspect = cameraVideo.videoHeight / cameraVideo.videoWidth || 0.75;
    const pipH = pipW * aspect;
    const margin = w * 0.02;
    let x, y;

    switch (this.cameraPosition) {
      case 'top-left':
        x = margin;
        y = margin;
        break;
      case 'top-right':
        x = w - pipW - margin;
        y = margin;
        break;
      case 'bottom-left':
        x = margin;
        y = h - pipH - margin;
        break;
      case 'bottom-right':
      default:
        x = w - pipW - margin;
        y = h - pipH - margin;
        break;
    }

    const r = 16;

    // Shadow
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.5)';
    ctx.shadowBlur = 20;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 4;

    // Rounded clip
    ctx.beginPath();
    ctx.roundRect(x, y, pipW, pipH, r);
    ctx.closePath();
    ctx.clip();

    // Draw camera (mirrored horizontally for natural feel)
    ctx.translate(x + pipW, y);
    ctx.scale(-1, 1);
    ctx.drawImage(cameraVideo, 0, 0, pipW, pipH);
    ctx.restore();

    // Border
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.2)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(x, y, pipW, pipH, r);
    ctx.stroke();
  }

  _drawFitted(source, x, y, maxW, maxH) {
    let sw, sh;
    if (source instanceof HTMLImageElement) {
      sw = source.naturalWidth;
      sh = source.naturalHeight;
    } else if (source instanceof HTMLVideoElement) {
      sw = source.videoWidth;
      sh = source.videoHeight;
    } else {
      return;
    }
    if (!sw || !sh) return;

    const scale = Math.min(maxW / sw, maxH / sh);
    const dw = sw * scale;
    const dh = sh * scale;
    const dx = x + (maxW - dw) / 2;
    const dy = y + (maxH - dh) / 2;

    this.ctx.drawImage(source, dx, dy, dw, dh);
  }
}

// ============================================================
// RecordingManager - handles MediaRecorder + conversion
// ============================================================
class RecordingManager {
  constructor(compositor) {
    this.compositor = compositor;
    this.mediaRecorder = null;
    this.chunks = [];
    this.audioStream = null;
    this.isRecording = false;
    this.isPaused = false;
    this.startTime = 0;
    this.elapsed = 0;
    this.timerInterval = null;
    this.onTimeUpdate = null;
    this.onStateChange = null;
  }

  async start() {
    // Canvas stream at 30fps
    const canvasStream = this.compositor.canvas.captureStream(30);

    // Audio from microphone
    try {
      this.audioStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    } catch (err) {
      console.warn('No microphone available:', err);
      this.audioStream = null;
    }

    // Combine streams
    const tracks = [...canvasStream.getVideoTracks()];
    if (this.audioStream) {
      tracks.push(...this.audioStream.getAudioTracks());
    }
    const combinedStream = new MediaStream(tracks);

    // Determine best codec
    const mimeType = MediaRecorder.isTypeSupported(
      'video/webm;codecs=vp9,opus'
    )
      ? 'video/webm;codecs=vp9,opus'
      : 'video/webm;codecs=vp8,opus';

    this.chunks = [];
    this.mediaRecorder = new MediaRecorder(combinedStream, {
      mimeType,
      videoBitsPerSecond: 8_000_000, // 8 Mbps for high quality
    });

    this.mediaRecorder.ondataavailable = (e) => {
      if (e.data.size > 0) this.chunks.push(e.data);
    };

    this.mediaRecorder.start(1000);
    this.isRecording = true;
    this.isPaused = false;
    this.startTime = Date.now();
    this.elapsed = 0;

    this.timerInterval = setInterval(() => {
      if (!this.isPaused) {
        this.elapsed = Date.now() - this.startTime;
        if (this.onTimeUpdate) this.onTimeUpdate(this.elapsed);
      }
    }, 200);

    if (this.onStateChange) this.onStateChange('recording');
  }

  pause() {
    if (!this.isRecording || this.isPaused) return;
    this.mediaRecorder.pause();
    this.isPaused = true;
    if (this.onStateChange) this.onStateChange('paused');
  }

  resume() {
    if (!this.isRecording || !this.isPaused) return;
    this.mediaRecorder.resume();
    this.isPaused = false;
    this.startTime = Date.now() - this.elapsed;
    if (this.onStateChange) this.onStateChange('recording');
  }

  async stop() {
    if (!this.isRecording) return null;

    clearInterval(this.timerInterval);

    return new Promise((resolve) => {
      this.mediaRecorder.onstop = () => {
        const blob = new Blob(this.chunks, { type: 'video/webm' });
        this.isRecording = false;
        this.isPaused = false;

        // Stop audio tracks
        if (this.audioStream) {
          this.audioStream.getTracks().forEach((t) => t.stop());
          this.audioStream = null;
        }

        if (this.onStateChange) this.onStateChange('stopped');
        resolve(blob);
      };
      this.mediaRecorder.stop();
    });
  }
}

// ============================================================
// App - main controller
// ============================================================
class App {
  constructor() {
    this.slideManager = new SlideManager();
    this.compositor = new VideoCompositor(
      document.getElementById('previewCanvas')
    );
    this.recorder = new RecordingManager(this.compositor);

    this.mode = 'slides';
    this.cameraStream = null;
    this.screenStream = null;
    this.cameraEnabled = true;
    this.micEnabled = true;

    // Hidden video elements for feeding into compositor
    this.cameraVideoEl = document.createElement('video');
    this.cameraVideoEl.playsInline = true;
    this.cameraVideoEl.muted = true;

    this.screenVideoEl = document.createElement('video');
    this.screenVideoEl.playsInline = true;
    this.screenVideoEl.muted = true;
  }

  async init() {
    this._bindUI();
    this._bindKeyboard();
    this.compositor.start();

    // Try starting camera automatically
    await this._startCamera();

    this._updateUI();
    this._setStatus('Ready - select a mode and import your content');
  }

  // ---- Camera ----
  async _startCamera() {
    try {
      this.cameraStream = await navigator.mediaDevices.getUserMedia({
        video: { width: 1280, height: 720, facingMode: 'user' },
        audio: false,
      });
      this.cameraVideoEl.srcObject = this.cameraStream;
      await this.cameraVideoEl.play();
      this.compositor.cameraVideo = this.cameraVideoEl;
      this.cameraEnabled = true;
    } catch (err) {
      console.warn('Camera not available:', err);
      this.cameraEnabled = false;
      this.compositor.cameraVideo = null;
    }
  }

  _stopCamera() {
    if (this.cameraStream) {
      this.cameraStream.getTracks().forEach((t) => t.stop());
      this.cameraStream = null;
    }
    this.cameraVideoEl.srcObject = null;
    this.compositor.cameraVideo = null;
    this.cameraEnabled = false;
  }

  // ---- Screen Capture ----
  async _startScreenCapture(sourceId) {
    try {
      this.screenStream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          mandatory: {
            chromeMediaSource: 'desktop',
            chromeMediaSourceId: sourceId,
          },
        },
      });
      this.screenVideoEl.srcObject = this.screenStream;
      await this.screenVideoEl.play();
      this.compositor.screenVideo = this.screenVideoEl;
      this._setStatus('Screen capture active');
    } catch (err) {
      console.error('Screen capture failed:', err);
      this._setStatus('Screen capture failed: ' + err.message);
    }
  }

  _stopScreenCapture() {
    if (this.screenStream) {
      this.screenStream.getTracks().forEach((t) => t.stop());
      this.screenStream = null;
    }
    this.screenVideoEl.srcObject = null;
    this.compositor.screenVideo = null;
  }

  // ---- Slides ----
  async _importSlides() {
    const filePaths = await window.electronAPI.openSlides();
    if (!filePaths || filePaths.length === 0) return;

    this._showLoading('Loading slides...');

    try {
      const ext = filePaths[0].split('.').pop().toLowerCase();

      if (ext === 'pdf') {
        // Load PDF
        const buffer = await window.electronAPI.readFileBuffer(filePaths[0]);
        await this.slideManager.loadPDF(buffer);
        this._setStatus(`Loaded ${this.slideManager.totalSlides} slides from PDF`);
      } else if (['pptx', 'ppt'].includes(ext)) {
        // Convert PPTX to PDF first
        this._showLoading('Converting presentation to PDF...');
        try {
          const pdfPath = await window.electronAPI.convertPptxToPdf(filePaths[0]);
          const buffer = await window.electronAPI.readFileBuffer(pdfPath);
          await this.slideManager.loadPDF(buffer);
          this._setStatus(
            `Loaded ${this.slideManager.totalSlides} slides from PPTX`
          );
        } catch (err) {
          alert(
            'Could not convert PPTX: ' +
              err +
              '\n\nPlease export your presentation as PDF and try again.'
          );
          this._hideLoading();
          return;
        }
      } else {
        // Load as images
        await this.slideManager.loadImages(filePaths);
        this._setStatus(`Loaded ${this.slideManager.totalSlides} image slides`);
      }

      this._renderSlideList();
      this._updateSlideDisplay();
    } catch (err) {
      console.error('Failed to import slides:', err);
      this._setStatus('Failed to import slides: ' + err.message);
    }

    this._hideLoading();
  }

  // ---- Recording ----
  async _startRecording() {
    await this.recorder.start();
    this._setStatus('Recording...');
  }

  async _stopRecording() {
    this._showLoading('Stopping recording...');
    const webmBlob = await this.recorder.stop();
    if (!webmBlob) {
      this._hideLoading();
      return;
    }

    // Ask where to save
    const savePath = await window.electronAPI.saveVideo();
    if (!savePath) {
      this._hideLoading();
      this._setStatus('Recording discarded');
      return;
    }

    this._showLoading('Converting to MP4...');

    try {
      // Save WebM to temp
      const tempDir = await window.electronAPI.getTempDir();
      const webmPath = tempDir + '/recording-' + Date.now() + '.webm';
      const arrayBuffer = await webmBlob.arrayBuffer();
      await window.electronAPI.saveBlob(arrayBuffer, webmPath);

      // Convert to MP4
      await window.electronAPI.convertToMp4(webmPath, savePath);
      this._setStatus('Video saved: ' + savePath);
    } catch (err) {
      console.error('Conversion failed:', err);
      // Fallback: save as WebM
      const webmSavePath = savePath.replace(/\.mp4$/i, '.webm');
      const arrayBuffer = await webmBlob.arrayBuffer();
      await window.electronAPI.saveBlob(arrayBuffer, webmSavePath);
      this._setStatus('Saved as WebM (MP4 conversion failed): ' + webmSavePath);
    }

    this._hideLoading();
  }

  // ---- UI ----
  _bindUI() {
    // Mode buttons
    document.querySelectorAll('.mode-btn').forEach((btn) => {
      btn.addEventListener('click', () => this._switchMode(btn.dataset.mode));
    });

    // Import slides
    document
      .getElementById('btnImportSlides')
      .addEventListener('click', () => this._importSlides());
    document
      .getElementById('btnImportSlidesEmpty')
      .addEventListener('click', () => this._importSlides());

    // Slide navigation
    document
      .getElementById('btnPrevSlide')
      .addEventListener('click', () => this.slideManager.prev());
    document
      .getElementById('btnNextSlide')
      .addEventListener('click', () => this.slideManager.next());

    this.slideManager.onSlideChange = () => this._updateSlideDisplay();

    // Camera toggle
    document.getElementById('btnToggleCamera').addEventListener('click', () => {
      if (this.cameraEnabled) {
        this._stopCamera();
      } else {
        this._startCamera();
      }
      this._updateUI();
    });

    // Mic toggle
    document.getElementById('btnToggleMic').addEventListener('click', () => {
      this.micEnabled = !this.micEnabled;
      this._updateUI();
    });

    // Camera position
    document.getElementById('cameraPosition').addEventListener('change', (e) => {
      this.compositor.cameraPosition = e.target.value;
    });

    // Camera size
    document.getElementById('cameraSize').addEventListener('change', (e) => {
      this.compositor.cameraSize = parseFloat(e.target.value);
    });

    // Resolution
    document.getElementById('resolution').addEventListener('change', (e) => {
      const [w, h] = e.target.value.split('x').map(Number);
      this.compositor.setResolution(w, h);
    });

    // Record button
    document.getElementById('btnRecord').addEventListener('click', () => {
      if (this.recorder.isRecording) return;
      this._startRecording();
    });

    // Pause button
    document.getElementById('btnPause').addEventListener('click', () => {
      if (this.recorder.isPaused) {
        this.recorder.resume();
      } else {
        this.recorder.pause();
      }
    });

    // Stop button
    document.getElementById('btnStop').addEventListener('click', () => {
      this._stopRecording();
    });

    // Cancel screen source
    document
      .getElementById('btnCancelSource')
      .addEventListener('click', () => {
        document.getElementById('sourceSelector').style.display = 'none';
      });

    // Recorder callbacks
    this.recorder.onTimeUpdate = (ms) => {
      const secs = Math.floor(ms / 1000);
      const m = String(Math.floor(secs / 60)).padStart(2, '0');
      const s = String(secs % 60).padStart(2, '0');
      document.getElementById('timer').textContent = `${m}:${s}`;
    };

    this.recorder.onStateChange = (state) => {
      this._updateRecordingUI(state);
    };
  }

  _bindKeyboard() {
    document.addEventListener('keydown', (e) => {
      // Don't capture when focused on input
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;

      switch (e.key) {
        case 'ArrowLeft':
          if (this.mode === 'slides') this.slideManager.prev();
          break;
        case 'ArrowRight':
        case ' ':
          if (this.mode === 'slides') {
            e.preventDefault();
            this.slideManager.next();
          }
          break;
        case 'r':
          if (!this.recorder.isRecording) this._startRecording();
          break;
        case 'Escape':
          if (this.recorder.isRecording) this._stopRecording();
          break;
      }
    });
  }

  _switchMode(mode) {
    this.mode = mode;
    this.compositor.mode = mode;

    // Update mode buttons
    document.querySelectorAll('.mode-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === mode);
    });

    // Show/hide sidebar
    const sidebar = document.getElementById('slideSidebar');
    sidebar.classList.toggle('hidden', mode !== 'slides');

    // Show/hide slide nav
    document.getElementById('slideNav').style.display =
      mode === 'slides' && this.slideManager.totalSlides > 0 ? 'flex' : 'none';

    // Handle screen capture mode
    if (mode === 'screen') {
      this._showScreenSourcePicker();
    } else {
      document.getElementById('sourceSelector').style.display = 'none';
      this._stopScreenCapture();
    }

    // Show/hide camera controls
    this.compositor.showCamera = mode !== 'camera' && this.cameraEnabled;

    this._updateUI();
    this._setStatus(
      mode === 'slides'
        ? 'Slide mode - import PDF or images'
        : mode === 'screen'
          ? 'Screen capture mode - select a source'
          : 'Camera only mode'
    );
  }

  async _showScreenSourcePicker() {
    const sources = await window.electronAPI.getSources();
    const grid = document.getElementById('sourceGrid');
    grid.innerHTML = '';

    sources.forEach((source) => {
      const item = document.createElement('div');
      item.className = 'source-item';
      item.innerHTML = `
        <img src="${source.thumbnail}" alt="${source.name}">
        <div class="source-name">${source.name}</div>
      `;
      item.addEventListener('click', () => {
        document.getElementById('sourceSelector').style.display = 'none';
        this._startScreenCapture(source.id);
      });
      grid.appendChild(item);
    });

    document.getElementById('sourceSelector').style.display = 'flex';
  }

  _renderSlideList() {
    const list = document.getElementById('slideList');
    list.innerHTML = '';

    this.slideManager.slides.forEach((slide, i) => {
      const thumb = document.createElement('div');
      thumb.className = 'slide-thumb' + (i === 0 ? ' active' : '');
      thumb.innerHTML = `
        <img src="${slide.thumb}" alt="Slide ${i + 1}">
        <span class="slide-number">${i + 1}</span>
      `;
      thumb.addEventListener('click', () => this.slideManager.goTo(i));
      list.appendChild(thumb);
    });
  }

  _updateSlideDisplay() {
    const slide = this.slideManager.currentSlide;
    if (slide) {
      this.compositor.backgroundImage = slide.img;
    }

    // Update counter
    document.getElementById('slideCounter').textContent =
      `${this.slideManager.currentIndex + 1} / ${this.slideManager.totalSlides}`;

    // Update slide nav visibility
    document.getElementById('slideNav').style.display =
      this.mode === 'slides' && this.slideManager.totalSlides > 0
        ? 'flex'
        : 'none';

    // Update active thumbnail
    document.querySelectorAll('.slide-thumb').forEach((thumb, i) => {
      thumb.classList.toggle('active', i === this.slideManager.currentIndex);
    });

    // Scroll active thumbnail into view
    const activeThumbs = document.querySelectorAll('.slide-thumb.active');
    if (activeThumbs.length > 0) {
      activeThumbs[0].scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }

  _updateRecordingUI(state) {
    const btnRecord = document.getElementById('btnRecord');
    const btnPause = document.getElementById('btnPause');
    const btnStop = document.getElementById('btnStop');
    const timer = document.getElementById('timer');

    if (state === 'recording') {
      btnRecord.classList.add('recording');
      btnRecord.style.display = 'flex';
      btnPause.style.display = 'flex';
      btnStop.style.display = 'flex';
      timer.classList.add('recording');
    } else if (state === 'paused') {
      btnRecord.classList.add('recording');
    } else {
      // stopped
      btnRecord.classList.remove('recording');
      btnRecord.style.display = 'flex';
      btnPause.style.display = 'none';
      btnStop.style.display = 'none';
      timer.classList.remove('recording');
      timer.textContent = '00:00';
    }
  }

  _updateUI() {
    // Camera toggle state
    const camBtn = document.getElementById('btnToggleCamera');
    camBtn.classList.toggle('active', this.cameraEnabled);

    // Mic toggle state
    const micBtn = document.getElementById('btnToggleMic');
    micBtn.classList.toggle('active', this.micEnabled);

    // Camera visibility in compositor
    if (this.mode !== 'camera') {
      this.compositor.showCamera = this.cameraEnabled;
    }
  }

  _setStatus(text) {
    document.getElementById('statusText').textContent = text;
  }

  _showLoading(text) {
    document.getElementById('loadingText').textContent = text || 'Processing...';
    document.getElementById('loadingOverlay').style.display = 'flex';
  }

  _hideLoading() {
    document.getElementById('loadingOverlay').style.display = 'none';
  }
}

// ============================================================
// Initialize
// ============================================================
const app = new App();
app.init();

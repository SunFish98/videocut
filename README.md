# VideoCut

Video recording tool with PPT presentation, screen capture, and camera overlay.
Built with Electron for macOS.

## Features

- **PPT Slide Mode** — Import PDF or images as slides, navigate with arrow keys while recording
- **Screen Capture Mode** — Capture any window or screen as the main content
- **Camera Only Mode** — Full-screen camera recording
- **Camera PiP** — Webcam overlay in any corner with adjustable size
- **Audio Recording** — Microphone capture with noise suppression
- **MP4 Output** — Automatic WebM → MP4 conversion via ffmpeg

## Prerequisites

- **Node.js** >= 18
- **ffmpeg** (for MP4 output):
  ```bash
  brew install ffmpeg
  ```
- **LibreOffice** (optional, for PPTX → PDF conversion):
  ```bash
  brew install --cask libreoffice
  ```

## Setup

```bash
npm install
npm start
```

## Usage

1. **Select a mode** — PPT Slides, Screen Capture, or Camera Only
2. **Import slides** (Slide mode) — Click Import to load PDF, PPTX, or image files
3. **Select source** (Screen Capture mode) — Pick a window or screen to capture
4. **Adjust camera** — Toggle camera on/off, choose corner position and size
5. **Record** — Click the red record button (or press `R`)
6. **Navigate slides** — Use `←` `→` arrow keys or `Space` during recording
7. **Stop** — Click stop (or press `Escape`) → choose save location → MP4 is generated

## Keyboard Shortcuts

| Key | Action |
|-----|--------|
| `←` | Previous slide |
| `→` / `Space` | Next slide |
| `R` | Start recording |
| `Escape` | Stop recording |

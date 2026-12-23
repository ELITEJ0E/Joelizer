# Rendering outside the browser tab

Joelizer's normal export runs in your browser and uses your own computer. That stays the default: it is free and needs no account. A desktop with a graphics card can decode and encode video in hardware there, which a free notebook cannot.

For long videos, or to keep a slow laptop free, you can render a project somewhere else.

## 1. Save a project file

Export → **Save project file for cloud render**. This downloads `Your song.joelizer`, a ZIP that holds the export settings, the editor settings the renderer reads, and every media file the project uses. It also works as a full backup.

## 2a. Render on a free notebook

Open `colab/Joelizer_Render.ipynb` in Google Colab (File → Open notebook → GitHub) or Kaggle, and run the cells top to bottom. It installs Chrome, builds Joelizer, asks for the project file and gives you the MP4.

- A GPU runtime is not needed. See "Why no GPU" below.
- Free sessions end after a while. Keep the tab open during the render.
- This notebook could not be run on Colab while it was written. The render script it calls was tested on Linux with Chrome.

## 2b. Render on another computer

Any computer with Node 22, Google Chrome and ffmpeg:

```
npm ci
npm run build
npm run render -- "Your song.joelizer" -o out.mp4
```

Options: `--workers N` renders N parts of the timeline at once (worth trying with 4 or more CPU cores), `--benchmark` prints the speed, `--chrome /path/to/chrome` picks a browser.

## Why no GPU

Measured on a 2-core machine without a GPU, 1080p at 30 fps, 12-second test project with transitions, titles and picture-in-picture:

| Method | Speed |
|---|---|
| Chrome decodes, draws and encodes (default) | about 17 frames per second |
| Raw frames to ffmpeg/libx264 (`--encoder x264`) | about 8 frames per second |

Decoding and drawing take most of the time, and moving uncompressed frames out of Chrome is slow. A faster encoder, including an NVIDIA one, therefore has little to gain. `--encoder nvenc` exists for experiments but is untested on real GPU hardware.

The renderer does not check Google's current Colab terms for you. Using a notebook interactively to process your own file is the intended kind of use; running it as a hidden server for a website is not, and Joelizer does not do that.

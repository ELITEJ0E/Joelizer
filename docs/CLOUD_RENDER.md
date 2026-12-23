# Cloud rendering

The normal **Export video** button renders in your browser on your own computer. It is free, needs no account, and uses your graphics card where the browser supports it. Use it first.

Cloud rendering runs the same renderer on a free Google Colab machine. It is for slow computers and long videos you do not want to wait for.

## How to use it

1. **Export → Render in the cloud → Save project file.** This downloads one `.joelizer` file holding your settings, song and clips.
2. **Open Google Colab** from the same place.
3. In Colab choose **Runtime → Run all** and pick the file. The MP4 downloads when it is done.

For files over about 500 MB, put the file in Google Drive and tick **USE_GOOGLE_DRIVE** in step 1 of the notebook.

The notebook is loaded from the `main` branch, so changes to it work only after they are merged there.

## Does it use the GPU?

Only when that is faster. The notebook asks Colab for a T4 GPU. The script then renders three seconds of your project on the CPU, with GPU drawing, and with GPU encoding, and uses the fastest for the whole video.

Do not expect a big gain. Measured at 1080p on 2 CPU cores with a transition-heavy project, one frame took about 16 ms to decode, 20 ms to draw and 6 ms to encode. A GPU encoder only helps with the last part. A desktop with a graphics card will often beat a free notebook.

**Not tested:** Colab itself and real NVIDIA hardware. The notebook steps, the speed test, and the return to CPU rendering were tested on Linux with Google Chrome.

## Run it on another computer

With Node 22, Google Chrome and ffmpeg:

```
npm ci
npm run build:render
npm run render -- "Your song.joelizer" -o out.mp4
```

Options: `--encoder auto|chrome|nvenc|x264`, `--workers N` (try it with 4 or more CPU cores), `--benchmark`, `--chrome /path/to/chrome`.

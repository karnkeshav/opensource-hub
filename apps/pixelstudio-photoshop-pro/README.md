# PixelStudio Photoshop Pro

An offline, layered image editor in **one HTML file (about 135 KB, 48 KB gzipped)**. No install, no account, no cloud, no runtime dependencies. Nothing is uploaded.

It is **not** a replacement for Adobe Photoshop. It covers everyday editing: cut-outs, retouching, colour correction, compositing, text and export. The comparison below is candid.

## What it lacks compared with Photoshop

- **8-bit RGB only.** No CMYK, Lab, 16/32-bit editing, ICC colour management or soft-proofing. 16-bit and grayscale PSDs open (converted to 8-bit RGB); CMYK PSDs are refused with a message.
- **No adjustment layers, smart objects, smart filters, layer groups or vector shapes.** Adjustments and filters are applied destructively to the active layer (undo works). Groups in a PSD are flattened into one list; adjustment layers are skipped.
- **PSD support is partial.** Reading and writing covers pixel layers, names, opacity, blend modes and visibility. Masks are baked into the layer on export, and layer styles and live text are not written. PSD files using ZIP compression are not read (the flattened image is used if present). **Interoperability with Adobe Photoshop was tested only against this app's own reader and writer, not against Adobe's software.**
- **No RAW camera files, no AI tools** (generative fill, subject selection, content-aware fill), no pen/path tools, no rulers or guides, no actions or plug-ins.
- **Text** is one style per text layer (font, size, colour, bold/italic, alignment, line height, letter spacing) using fonts installed on your computer.
- **Blend modes** use the browser's canvas implementations; results can differ slightly from Photoshop's.
- **Large images:** limited to 16384 px on a side and 64 megapixels. Undo history is capped by memory.
- Saving downloads a new file each time (a web page cannot overwrite files). Pixels with very low alpha lose some colour precision in PNG/project files because browsers store canvases premultiplied.

## What it does

| Area | Features |
| :--- | :--- |
| Layers | Add, duplicate, delete, reorder (drag), merge down/visible, flatten, opacity, 16 blend modes, lock transparency/all, rename, layer via copy/cut |
| Masks and styles | Layer masks (reveal/hide/from selection, paint in grey, apply, disable), drop shadow, outside stroke, colour overlay |
| Selection | Rectangle, ellipse, freehand and polygonal lasso, magic wand (tolerance, contiguous, all layers), colour range, add/subtract/intersect, feather, grow, shrink, invert, layer pixels, anti-aliased marching ants |
| Paint | Brush (size, hardness, opacity, flow, smoothing, pen pressure), pencil, eraser, paint bucket, gradient, shapes (rectangle, rounded, ellipse, line, polygon, star), eyedropper |
| Retouch | Clone stamp, blur, sharpen, smudge, dodge, burn |
| Transform | Move, free transform (scale, rotate), crop with overlay, image size, canvas size with anchor, rotate/flip canvas, trim |
| Adjust | Brightness/contrast, levels (with histogram and auto), curves (per channel), hue/saturation, temperature/tint, invert, desaturate, sepia, threshold, posterize, all with live preview and respecting the selection |
| Filters | Gaussian and motion blur, unsharp mask, sharpen, add noise, median noise reduction, pixelate, emboss, find edges, vignette |
| Text | Editable text layers with live preview |
| Files | Open PNG, JPEG, WebP, GIF, BMP, PSD and `.pxs`; drag and drop; paste images; export PNG/JPEG/WebP with quality and size preview; save lossless `.pxs` projects; save PSD |
| Workflow | Multiple documents in tabs, history panel (click to jump), zoom/pan, pixel grid at high zoom, keyboard shortcuts (Help menu) |

## Build and test

```
npm install
npm run build   # writes dist/index.html
npm test        # unit tests for the pixel, selection, PSD and project-file code
```

The canvas, tools and dialogs run only in a browser and were checked by driving the built page in Chrome (every menu command, strokes, selections, undo/redo, free transform, PSD and project save and re-open). The pure code (filters, selections, flood fill, PSD and project formats) is unit tested in Node.

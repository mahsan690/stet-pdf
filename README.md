<img src="public/logo.svg" width="64" alt="">

# Stet

A PDF editor that runs in the browser. Click any text or picture, change it, download the PDF. Scanned pages are read with OCR first and then edited the same way.

"Stet" is the proofreader's mark for *let it stand*: whatever you do not touch stays exactly as it was.

## What it does

- **Edit existing text** by paragraph or by line, in the document's own fonts, with its original size, colour and spacing.
- **Edit existing images**: move, resize, rotate, replace, fade or delete them.
- **Edit scans**: pages without text go through OCR automatically. Stet matches the typeface, weight, size and ink colour, lifts the old letters off the paper, and keeps the grain, stains and table lines around them. Exported scans become searchable.
- **Add** text, images, freehand drawing or signatures, highlights and cover-ups.
- **Pages**: reorder, rotate, delete.
- **Private**: files are processed on the device and never uploaded.

Shortcuts: `V` edit, `T` text, `I` image, `P` draw, `H` highlight, `C` cover, `Ctrl+Z` / `Ctrl+Y`, `Ctrl+S` download, `Ctrl` + wheel to zoom.

## How the page stays intact

1. The MuPDF engine (WebAssembly, in a worker) draws each page and reports every glyph with its font, glyph id and matrix.
2. The glyph outlines are rebuilt into small OpenType fonts. The browser shows them while you type, and the same file is embedded on export, so the screen and the PDF match.
3. Old text is removed from the page's instructions, not hidden under a white box. Everything else in the page is left alone.
4. Word positions are measured in the browser and written to the PDF at those exact coordinates.

`npm test` checks this by comparing rendered pages pixel by pixel.

## Known limits

- Right-to-left and other scripts that need shaping (Arabic, Urdu, Hindi) are shown correctly but cannot be edited yet.
- Text inside form fields and comments is kept but not editable.
- OCR quality depends on the scan. 300 dpi, straight pages work best.
- **Cover** removes digital text beneath it. On scans it only hides the picture beneath, so do not rely on it to redact a scan.

## Run it

```bash
npm install
npm run dev     # http://localhost:5173
npm test
npm run build   # output in dist/
```

The build is a static site. `vercel.json` has everything Vercel needs.

## License

AGPL-3.0, because the PDF engine ([MuPDF](https://mupdf.com)) is AGPL. If you run a modified version for other people, you must offer them its source. Using it in a closed-source product needs a commercial MuPDF licence from Artifex.

OCR by [Tesseract.js](https://github.com/naptha/tesseract.js) (Apache-2.0). Bundled fonts are open licensed, from Google Fonts.

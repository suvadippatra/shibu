# Shibu's — প্রশ্নপত্র & CBT Suite

> A fast, zero-backend browser toolkit for creating Bengali and English question papers, building computer-based exams, collaborating on an online whiteboard, and working with PDFs. Guests load only the lightweight UI over the network on demand, while opt-in offline mode caches everything locally.

[![Status](https://img.shields.io/badge/status-Active-success)](https://suvadippatra.github.io/shibu/)
[![License](https://img.shields.io/badge/license-MIT-green)](LICENSE)

## 🌐 What You Can Do

### 📝 Create Question Papers

Use the QP Maker to prepare Bengali or English papers for print or digital use:

- Create MCQ, short-answer, descriptive, and long-answer questions
- Add labelled diagrams, tables, and images
- Typeset mathematics and chemistry, including LaTeX-style equations, formulas, symbols, subscripts, and superscripts (KaTeX loads lazily when math markup appears)
- Add custom or protected watermarks with a source-first setup, remove uploaded images anytime, or save a reusable watermark template in browser cache for offline reuse
- Choose Mono, Double, Quad, or Booklet Flow layouts
- Pick a Paper Font from presets or fonts uploaded to the system (via **Settings** or directly in QP Maker)
- Adjust pagination and answer space, and preview the paper while editing (2-tab **Edit** / **Preview & Settings** layout on mobile)
- Validate math delimiters and use undo/redo while editing
- Print or save as PDF, export to ODT (on-demand JSZip), save/import `.qpf`, or convert to CBT format

**Open:** [QP Maker](https://suvadippatra.github.io/shibu/qp/)

### 💻 Build CBT Exams

Create portable, single-file computer-based exams, including NTA/JEE/NEET-style assessments:

- Organize questions into sections with configurable marks, negative marking, and attempt limits
- Create MCQ and numerical-answer (NAT) questions
- Include images, on-demand cropped question images (lazy-loaded Cropper.js), tables, and math
- Choose from available math rendering modes, including MathML, KaTeX, and HTML fallback
- Compile a standalone `_Final.html` exam for use online or offline
- Use the exam timer, scientific calculator, virtual keyboard, automatic dark/light theme, and printable scorecard
- Import and export `.cbt` files and start from a sample exam

**Open:** [CBT Builder](https://suvadippatra.github.io/shibu/cbt/cbt_index.html)

### 🎨 Whiteboard (Draw.Chat)

Sketch diagrams, solve problems visually, or collaborate live inside the suite:

- Embeds the official [Draw.Chat](https://draw.chat/) landing page seamlessly inside a compact top bar with a circular **Info (`ⓘ`)** modal (usage guide & ownership disclaimer) and a circular **triple-dot (`⋮`)** menu containing **Back to Home**, **Reload**, **Fullscreen**, and **Theme** controls
- Displays an attribution notice during load crediting the Draw.Chat team for their whiteboard platform
- Requires an active internet connection (live online tool)

**Open:** [Whiteboard](https://suvadippatra.github.io/shibu/whiteboard.html)

### 📄 Work with PDFs

All PDF utilities run locally on your device:

- Add Bengali text, custom image, offline cached template, or protected default vector watermarks with a source-first control flow
- Merge PDFs and reorder documents
- Invert PDF colours for dark/night reading
- Clean watermarks with **PDF Watermark Cleaner** (detects repeated elements, stamps, and hidden layers, with on-demand local PDF.js **On page** / **Isolated** previews)

**Open:** [Shibu Suite](https://suvadippatra.github.io/shibu/)

### 🌍 Suite Features & Performance

- Switch the landing page between Bengali and English
- **System-Auto Theme:** Defaults to your device OS light/dark theme automatically on every page (`Auto`, `Dark`, and `Light` selector in `settings.html`)
- **Fast Guest Mode:** First-time visitors load pages directly over the network with no service-worker interception; heavy libraries (`KaTeX`, `Cropper.js`, `JSZip`, `PDF.js`) load only when needed
- **Opt-In Offline Mode:** Enabling offline caching installs the service worker and stores core assets locally; clicking **Refresh App** in `settings.html` clears stale caches and re-downloads all offline files
- Import `.qpf` and `.cbt` files by dropping them on the landing page or pasting text
- Resume recent drafts and manage previously saved items in the **Saved Library** using the per-item **triple-dot (`⋮`)** menu (**Edit**, **Rename**, **Delete**) when offline mode or app installation is active

## 🚀 Getting Started

Open the [Shibu Suite](https://suvadippatra.github.io/shibu/) and choose a tool.

To run locally with Node.js (includes gzip compression and ETag caching):

```bash
npm start
```

Or with Python's built-in static server:

```bash
python3 -m http.server 8080
```

Then open **http://localhost:3000/** (Node.js) or **http://localhost:8080/** (Python). Serving over HTTP or HTTPS is required for ES modules, Web Crypto watermark unlock, and optional offline service worker caching.

## 📦 Dependencies & Attribution

The application libraries are bundled in `libs/` and `cbt/vendor/`:

| Library / Service | Used for |
|---|---|
| [pdf-lib](https://pdf-lib.js.org/) | PDF editing, merging, watermark cleaning, and watermark operations |
| [PDF.js](https://mozilla.github.io/pdf.js/) | Local on-demand previews in PDF Watermark Cleaner |
| [fontkit](https://github.com/foliojs/fontkit) | Embedding Bengali fonts in PDF output |
| [JSZip](https://stuk.github.io/jszip/) | On-demand ODT document export |
| [KaTeX](https://katex.org/) and auto-render | On-demand mathematical typesetting |
| [Cropper.js](https://fengyuanchen.github.io/cropperjs/) | On-demand image cropping in CBT Builder |
| [Draw.Chat](https://draw.chat/) | Embedded interactive online whiteboard (all rights & copyrights belong to the Draw.Chat team) |

Bengali and Latin fonts are provided in `fonts/`.

## ⚠️ Known Limitations

- **Browser-based processing:** Document and PDF files stay on your device. Very large PDFs or image-heavy exams use more device memory.
- **Whiteboard requires internet:** The Draw.Chat whiteboard embeds the live online Draw.Chat web application and is not available offline.
- **Offline cache storage:** Saved watermark templates and offline app assets are stored in browser Cache Storage and IndexedDB; clearing browser site data removes them.
- **Secure context required for crypto/PWA:** Encrypted default watermark unlocking and service-worker caching require HTTPS or `localhost`.

## 🧪 Tests

Run the automated test suite with Node.js 18 or newer:

```bash
node --test tests/*.mjs
```

## Bugs & Feature Requests

Please [open an issue or request](https://github.com/suvadippatra/shibu/issues/new/choose), or fork the repository to customize it for your needs.

## 📁 Repository Contents

- `index.html` — bilingual landing hub, quick import, saved library, whiteboard launcher, and math playground
- `whiteboard.html` — embedded Draw.Chat workspace with fullscreen support and attribution overlay
- `settings.html` — Auto/Dark/Light theme control, full Refresh App cache renewal, and separate data resets
- `server.js` — lightweight static Node.js server with gzip compression and ETag support
- `qp/` — question-paper editor, renderer, and export modules
- `cbt/` — CBT editor, parser, compiler, and exam runtime
- `pdf/` — PDF utility modules including watermark adder, cleaner engine, and PDF.js previewer
- `shared/` — shared styles, lazy loaders, watermark template Cache Storage helper, math pipeline, and IndexedDB library store
- `libs/` — bundled third-party browser libraries
- `fonts/` — Bengali and Latin font files
- `tests/` — automated unit tests

## 📄 License

This project is released under the [MIT License](LICENSE).

---

<div align="center">

Made for Bengali and English question papers and assessments.

**[Open Shibu Suite](https://suvadippatra.github.io/shibu/)**

*Last updated: December 19, 2026*

</div>

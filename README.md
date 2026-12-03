# CAP Situation Report Generator

A lightweight browser-based tool for Civil Air Patrol teams to draft and export Situation Reports (SITREPs) as an editable Word document or a print-ready PDF.

## Features

- Guided form for key SITREP data fields.
- Required-field validation before export, with inline highlighting.
- Draft persistence in browser `localStorage`, with automatic background saving as you type.
- Report date/time pre-filled with the current local date and time.
- Dates rendered into the document in a readable `DD MMM YYYY` format.
- One-click export to a populated `.docx` file.
- One-click export to a letter-size PDF that mirrors the `SITREP.docx` layout (CAP seal, title, gray section bars), with long sections flowing onto extra pages and a "Page X of Y" footer.
- Automatic filename generation from incident name (kept to plain ASCII so downloads work everywhere).
- Upload a previous SITREP (Word or PDF, by button or drag-and-drop) to fill the form and build the next report from it.
- Clear-form workflow that also removes saved draft data.
- Inline status messages instead of pop-up alerts.

## Project Files

- `index.html` – UI layout and form fields.
- `script.js` – draft save/load, form actions, and export logic.
- `pdf-export.js` – PDF layout, drawn with jsPDF to match the DOCX template, plus the embedded form data used for re-uploads.
- `sitrep-import.js` – reads an uploaded Word or PDF SITREP back into form values.
- `style.css` – site styling.
- `SITREP.docx` – DOCX template consumed at export time.
- `assets/cap-seal.png` – CAP seal used in the PDF header (a downscaled copy of the seal in `SITREP.docx`).

## How It Works

1. Open the app in a browser.
2. Complete the SITREP form fields.
3. Optionally click **Save Draft** to store values in your current browser.
4. Click **Export Word (.docx)** for an editable document, or **Export PDF** for a print-ready copy.
5. Next operational period, click **Upload Previous SITREP** (or drop the file on the page) to start from the last report.
6. Use **Clear Form** to reset all fields and remove the saved draft.

## Local Usage

Because the app fetches `SITREP.docx` and the seal image, run it behind a local web server (instead of opening the HTML file directly).

### Option A: Python

```bash
python3 -m http.server 8000
```

Then open: `http://localhost:8000`

### Option B: Node (serve)

```bash
npx serve .
```

## Template and Placeholder Notes

The export flow uses Docxtemplater with custom delimiters:

- Start delimiter: `[[`
- End delimiter: `]]`

Ensure placeholders inside `SITREP.docx` match the field keys used in `script.js` (for example `[[incidentName]]`, `[[missionNumber]]`, etc.).

The PDF does not use the DOCX file. Its layout lives in `pdf-export.js`, so if you change the template's sections or labels, update that file to match.

## Uploading a Previous SITREP

- **Word (.docx):** Values are read from the template's table by their labels ("Date From:", "CURRENT SITUATION:" and so on). Any Word file built on `SITREP.docx` works, including ones edited in Word after export, and those edits come along. Dates and times written in other common formats (for example `Nov 29, 2026`, `29NOV26`, `0700L` or `7:30 PM`) are converted for the form. Anything that can't be read is left blank, and the app says which fields.
- **PDF:** Each exported PDF carries a copy of the form data in its XMP metadata, so it reloads exactly, including characters the PDF itself had to show as "?". PDFs exported before upload support was added don't have this data; upload the Word version of those instead.
- If the form already has content, the app asks before replacing it. Uploaded values are saved as the browser draft right away.
- Files are read in the browser and never leave the device.

## PDF Notes

- The PDF uses the standard Helvetica font, so text stays selectable and searchable and the file stays small (about 40 KB).
- Those built-in fonts cover English and Western European characters, including curly quotes, dashes and bullets. Anything they can't draw, such as emoji or non-Latin scripts, prints as "?", and the app tells you when that happens. The Word export keeps those characters.

## Dependencies (CDN)

Loaded via script tags in `index.html`:

- PizZip
- Docxtemplater
- FileSaver.js
- jsPDF

## Data Storage

Draft data is stored locally under this key:

- `capSitrepDraft`

No backend services are used.

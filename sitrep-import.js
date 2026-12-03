/**
 * Upload support for the CAP Situation Report Generator: reads a SITREP
 * exported earlier back into form values.
 *
 * - Word (.docx): values are read from the SITREP.docx table by their
 *   labels, so anything edited in Word after export comes along too.
 * - PDF: reads the copy of the form data that buildSitrepPdf embeds
 *   (see readSitrepPdfData in pdf-export.js).
 *
 * Exposes two globals:
 *   readSitrepFile(file) -> Promise<{ fields, warnings, format }>
 *   SitrepImportError    the error type for problems worth showing the user.
 */
(function (global) {
  "use strict";

  const MAX_FILE_BYTES = 25 * 1024 * 1024;
  const MAX_FIELD_LENGTH = 20000;
  const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

  // Form field ids with the names people see, used in messages.
  const FIELD_NAMES = {
    incidentName: "Incident Name",
    missionNumber: "Mission Number",
    dateFrom: "Date From",
    dateTo: "Date To",
    timeFrom: "Time From",
    timeTo: "Time To",
    currentSituation: "Current Situation",
    criticalIssues: "Critical Issues",
    equipmentStatus: "Equipment Status",
    teamStatus: "Team Status",
    assetsAvailable: "Assets Available",
    plannedActivities: "Planned Activities",
    additionalInfo: "Additional Information",
    preparedBy: "Prepared By",
    distribution: "Distribution",
    reportDate: "Report Date",
    reportTime: "Report Time"
  };

  const DATE_FIELDS = new Set(["dateFrom", "dateTo", "reportDate"]);
  const TIME_FIELDS = new Set(["timeFrom", "timeTo", "reportTime"]);
  const SINGLE_LINE_FIELDS = new Set(["incidentName", "missionNumber", "preparedBy", "distribution"]);

  // Where each value sits relative to its label in SITREP.docx:
  //   same  - in the label's own cell ("MISSION NUMBER: 26-1234")
  //   next  - in the next cell of the same row ("Date From:" | value)
  //   below - in the row under the label (the gray section bars)
  const DOCX_LAYOUT = [
    { id: "incidentName", label: /^incident\s+name\s*:?/i, from: "same" },
    { id: "missionNumber", label: /^mission\s+(number|no\.?|#)\s*:?/i, from: "same" },
    { id: "dateFrom", label: /^date\s+from\s*:?/i, from: "next" },
    { id: "dateTo", label: /^date\s+to\s*:?/i, from: "next" },
    { id: "timeFrom", label: /^time\s+from\s*:?/i, from: "next" },
    { id: "timeTo", label: /^time\s+to\s*:?/i, from: "next" },
    { id: "currentSituation", label: /^current\s+situation/i, from: "below" },
    { id: "criticalIssues", label: /^critical\s+issues/i, from: "below" },
    { id: "equipmentStatus", label: /^equipment\s+status/i, from: "below" },
    { id: "teamStatus", label: /^team\s+status/i, from: "below" },
    { id: "assetsAvailable", label: /^assets\s+available/i, from: "below" },
    { id: "plannedActivities", label: /^planned\s+activities/i, from: "below" },
    { id: "additionalInfo", label: /^additional\s+info(rmation)?/i, from: "below" },
    { id: "preparedBy", label: /^prepared\s+by\s*:?/i, from: "next" },
    { id: "distribution", label: /^distribution\s*:?/i, from: "same" },
    // Checked after "Date From"/"Time From": these need the colon right
    // after the word, so they only match the report date and time cells.
    { id: "reportDate", label: /^date\s*:/i, from: "same" },
    { id: "reportTime", label: /^time\s*:/i, from: "same" }
  ];

  const MONTHS = [
    "january", "february", "march", "april", "may", "june",
    "july", "august", "september", "october", "november", "december"
  ];

  class SitrepImportError extends Error {}

  /* ---------- Dates and times ---------- */

  function pad(number) {
    return String(number).padStart(2, "0");
  }

  function monthIndex(word) {
    const lower = word.toLowerCase().replace(/\.$/, "");
    if (lower.length < 3) return -1;
    if (lower === "sept") return 8;
    return MONTHS.findIndex((month) => month.startsWith(lower));
  }

  function buildIsoDate(year, month, day) {
    if (year < 100) year += 2000;
    if (month < 1 || month > 12 || day < 1) return null;
    const daysInMonth = new Date(year, month, 0).getDate();
    if (day > daysInMonth) return null;
    return `${year}-${pad(month)}-${pad(day)}`;
  }

  /**
   * Turns the dates this tool writes ("29 Nov 2026") and other common forms
   * (2026-11-29, 29NOV26, Nov 29, 2026, 11/29/2026) into YYYY-MM-DD.
   * Returns "" for blank input and null when the text isn't a date.
   */
  function toIsoDate(text) {
    const value = text.trim().replace(/\s+/g, " ");
    if (!value) return "";

    let match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(value);
    if (match) return buildIsoDate(+match[1], +match[2], +match[3]);

    // 29 Nov 2026, 29-Nov-26, 29NOV2026
    match = /^(\d{1,2})[ -]?([A-Za-z]{3,9}\.?)[ ,-]*(\d{4}|\d{2})$/.exec(value);
    if (match) {
      const month = monthIndex(match[2]);
      return month < 0 ? null : buildIsoDate(+match[3], month + 1, +match[1]);
    }

    // Nov 29, 2026
    match = /^([A-Za-z]{3,9}\.?) (\d{1,2}),? (\d{4})$/.exec(value);
    if (match) {
      const month = monthIndex(match[1]);
      return month < 0 ? null : buildIsoDate(+match[3], month + 1, +match[2]);
    }

    // 11/29/2026 (U.S. order)
    match = /^(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})$/.exec(value);
    if (match) return buildIsoDate(+match[3], +match[1], +match[2]);

    return null;
  }

  /**
   * Turns times like 07:00, 7:00, 0700, 0700L, 1430 hrs or 7:30 PM into the
   * 24-hour HH:MM the form uses. Returns "" for blank input and null when
   * the text isn't a time.
   */
  function toFormTime(text) {
    const value = text
      .trim()
      .toLowerCase()
      .replace(/\s*(hours|hrs?|local|[lz])\.?$/, "");
    if (!value) return "";

    let hours;
    let minutes;
    let match = /^(\d{1,2})(?::(\d{2}))?(?::\d{2})? ?([ap])\.? ?m?\.?$/.exec(value);

    if (match) {
      hours = +match[1];
      minutes = match[2] ? +match[2] : 0;
      if (hours < 1 || hours > 12) return null;
      if (match[3] === "a" && hours === 12) hours = 0;
      if (match[3] === "p" && hours !== 12) hours += 12;
    } else if ((match = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(value))) {
      hours = +match[1];
      minutes = +match[2];
    } else if ((match = /^(\d{2})(\d{2})$/.exec(value))) {
      hours = +match[1];
      minutes = +match[2];
    } else {
      return null;
    }

    if (hours > 23 || minutes > 59) return null;
    return `${pad(hours)}:${pad(minutes)}`;
  }

  /* ---------- Word files ---------- */

  // Text of a Word XML element, with paragraphs and line breaks as "\n".
  function wordText(node) {
    let out = "";

    node.childNodes.forEach((child) => {
      if (child.nodeType !== 1) return;

      switch (child.localName) {
        case "t":
          out += child.textContent;
          break;
        case "tab":
          out += "\t";
          break;
        case "br":
        case "cr":
          out += "\n";
          break;
        case "p":
          out += wordText(child) + "\n";
          break;
        // Formatting blocks hold tab-stop definitions, not text.
        case "pPr":
        case "rPr":
        case "tcPr":
        case "trPr":
        case "tblPr":
        case "sectPr":
          break;
        default:
          out += wordText(child);
      }
    });

    return out;
  }

  function childElements(node, name) {
    return Array.from(node.childNodes).filter(
      (child) => child.nodeType === 1 && child.localName === name && child.namespaceURI === W_NS
    );
  }

  // Every table row in the document, each as an array of cell texts.
  function tableRows(xml) {
    const rows = [];

    Array.from(xml.getElementsByTagNameNS(W_NS, "tbl")).forEach((table) => {
      childElements(table, "tr").forEach((row) => {
        rows.push(childElements(row, "tc").map((cell) => wordText(cell)));
      });
    });

    return rows;
  }

  function findLabel(rows, label) {
    for (let row = 0; row < rows.length; row += 1) {
      for (let cell = 0; cell < rows[row].length; cell += 1) {
        if (label.test(rows[row][cell].trim())) return { row, cell };
      }
    }
    return null;
  }

  function readDocx(buffer) {
    if (typeof global.PizZip === "undefined") {
      throw new SitrepImportError("The Word reader didn't load. Check your connection and reload the page.");
    }

    let xmlText;
    try {
      const entry = new global.PizZip(buffer).file("word/document.xml");
      if (!entry) throw new Error("No word/document.xml");
      xmlText = entry.asText();
    } catch (error) {
      throw new SitrepImportError("That file couldn't be opened as a Word document.");
    }

    const xml = new DOMParser().parseFromString(xmlText, "application/xml");
    if (xml.getElementsByTagName("parsererror").length > 0) {
      throw new SitrepImportError("That Word document appears to be damaged.");
    }

    const rows = tableRows(xml);
    const raw = {};

    DOCX_LAYOUT.forEach(({ id, label, from }) => {
      const found = findLabel(rows, label);
      if (!found) return;

      const { row, cell } = found;
      const own = rows[row][cell].trim().replace(label, "").replace(/^[\s:]+/, "");

      if (from === "same") {
        raw[id] = own;
      } else if (from === "next") {
        raw[id] = own.trim() || (rows[row][cell + 1] || "");
      } else {
        raw[id] = (rows[row + 1] && rows[row + 1][0]) || "";
      }
    });

    if (Object.keys(raw).length === 0) {
      throw new SitrepImportError(
        "That Word document doesn't look like a SITREP. Upload one exported from this tool or built on SITREP.docx."
      );
    }

    return raw;
  }

  /* ---------- PDF files ---------- */

  function readPdf(bytes) {
    if (typeof global.readSitrepPdfData !== "function") {
      throw new SitrepImportError("The PDF reader didn't load. Reload the page and try again.");
    }

    const fields = global.readSitrepPdfData(bytes);
    if (!fields) {
      throw new SitrepImportError(
        "This PDF doesn't include the form data needed to reload it. That's the case for PDFs from " +
          "other tools and ones exported here before uploads were supported. Upload the Word version instead."
      );
    }

    return fields;
  }

  /* ---------- Shared ---------- */

  function hasPrefix(bytes, prefix, within = 1) {
    const limit = Math.min(within, bytes.length - prefix.length + 1);
    for (let start = 0; start < limit; start += 1) {
      let matched = true;
      for (let i = 0; i < prefix.length; i += 1) {
        if (bytes[start + i] !== prefix.charCodeAt(i)) {
          matched = false;
          break;
        }
      }
      if (matched) return true;
    }
    return false;
  }

  // Cleans raw values into what each form field accepts, noting anything
  // that had to be left blank.
  function normalizeFields(raw) {
    const fields = {};
    const unreadable = [];
    const missing = [];

    Object.keys(FIELD_NAMES).forEach((id) => {
      if (!Object.prototype.hasOwnProperty.call(raw, id)) {
        missing.push(FIELD_NAMES[id]);
        return;
      }

      let value = raw[id] == null ? "" : String(raw[id]);
      value = value.replace(/\r\n?/g, "\n").slice(0, MAX_FIELD_LENGTH).trim();

      // An untouched template placeholder means the field was never filled.
      if (/^\[\[\w+\]\]$/.test(value)) value = "";

      if (DATE_FIELDS.has(id) || TIME_FIELDS.has(id)) {
        const converted = DATE_FIELDS.has(id) ? toIsoDate(value) : toFormTime(value);
        if (converted === null) {
          unreadable.push(`${FIELD_NAMES[id]} ("${value.slice(0, 40)}")`);
          value = "";
        } else {
          value = converted;
        }
      } else if (SINGLE_LINE_FIELDS.has(id)) {
        value = value.replace(/\s*\n\s*/g, id === "distribution" ? "; " : " ");
      }

      fields[id] = value;
    });

    const warnings = [];
    if (unreadable.length) {
      warnings.push(`Left blank because the format wasn't recognized: ${unreadable.join(", ")}.`);
    }
    if (missing.length && missing.length < Object.keys(FIELD_NAMES).length) {
      warnings.push(`Not found in the file: ${missing.join(", ")}.`);
    }

    return { fields, warnings };
  }

  /**
   * Reads a SITREP file chosen or dropped by the user.
   *
   * @param {File} file
   * @returns {Promise<{fields: Object, warnings: string[], format: "docx"|"pdf"}>}
   */
  async function readSitrepFile(file) {
    if (!file) throw new SitrepImportError("No file was selected.");
    if (file.size > MAX_FILE_BYTES) {
      throw new SitrepImportError("That file is too large to be a SITREP (25 MB limit).");
    }

    const buffer = await file.arrayBuffer();
    const bytes = new Uint8Array(buffer);

    if (hasPrefix(bytes, "%PDF", 1024)) {
      return { ...normalizeFields(readPdf(bytes)), format: "pdf" };
    }
    if (hasPrefix(bytes, "PK")) {
      return { ...normalizeFields(readDocx(buffer)), format: "docx" };
    }
    if (/\.doc$/i.test(file.name)) {
      throw new SitrepImportError("Older .doc files aren't supported. Save it as .docx in Word and upload that.");
    }

    throw new SitrepImportError("Choose a Word (.docx) or PDF SITREP file.");
  }

  global.readSitrepFile = readSitrepFile;
  global.SitrepImportError = SitrepImportError;
})(window);

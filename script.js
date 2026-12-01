const fields = [
  "incidentName",
  "missionNumber",
  "dateFrom",
  "dateTo",
  "timeFrom",
  "timeTo",
  "currentSituation",
  "criticalIssues",
  "equipmentStatus",
  "teamStatus",
  "assetsAvailable",
  "plannedActivities",
  "additionalInfo",
  "preparedBy",
  "distribution",
  "reportDate",
  "reportTime"
];

// Fields that must be filled before a report can be exported.
const requiredFields = ["incidentName", "missionNumber"];

const DRAFT_KEY = "capSitrepDraft";
const MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"
];

function getValue(id) {
  const element = document.getElementById(id);
  return element ? element.value.trim() : "";
}

/**
 * Convert an ISO date (YYYY-MM-DD) from a date input into a readable
 * "DD MMM YYYY" form for the exported document. Falls back to the raw
 * value if it cannot be parsed.
 */
function formatDate(value) {
  if (!value) return "";

  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return value;

  const [, year, month, day] = match;
  const monthIndex = Number(month) - 1;

  if (monthIndex < 0 || monthIndex > 11) return value;

  return `${Number(day)} ${MONTHS[monthIndex]} ${year}`;
}

function showStatus(message, type = "info", duration = 4000) {
  const statusEl = document.getElementById("status");
  if (!statusEl) {
    // Fall back to alert if the status region is missing.
    window.alert(message);
    return;
  }

  statusEl.textContent = message;
  statusEl.className = `status status--${type} is-visible`;

  clearTimeout(showStatus.timer);
  showStatus.timer = setTimeout(() => {
    statusEl.classList.remove("is-visible");
  }, duration);
}

function collectFormData() {
  const data = {};
  fields.forEach((field) => {
    data[field] = getValue(field);
  });
  return data;
}

function saveDraft({ announce = true } = {}) {
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify(collectFormData()));
    if (announce) {
      showStatus("Draft saved to this browser.", "success");
    }
  } catch (error) {
    console.error("Draft save error:", error);
    showStatus("Could not save draft (storage unavailable).", "error");
  }
}

function loadDraft() {
  const saved = localStorage.getItem(DRAFT_KEY);
  if (!saved) return false;

  try {
    const data = JSON.parse(saved);
    let restored = false;

    fields.forEach((field) => {
      const element = document.getElementById(field);
      if (element && data[field]) {
        element.value = data[field];
        restored = true;
      }
    });

    return restored;
  } catch (error) {
    console.error("Draft load error:", error);
    return false;
  }
}

function clearForm() {
  if (!confirm("Clear all fields and remove the saved draft?")) return;

  fields.forEach((field) => {
    const element = document.getElementById(field);
    if (element) {
      element.value = "";
    }
  });

  localStorage.removeItem(DRAFT_KEY);
  showStatus("Form cleared.", "info");
}

/**
 * Highlight any missing required fields and return the list of their ids.
 */
function findMissingRequired() {
  const missing = [];

  requiredFields.forEach((field) => {
    const element = document.getElementById(field);
    if (!element) return;

    const isEmpty = !element.value.trim();
    element.classList.toggle("input-error", isEmpty);
    if (isEmpty) {
      missing.push(field);
    }
  });

  return missing;
}

function formatDocxError(error) {
  if (error.properties && error.properties.errors) {
    return error.properties.errors
      .map((err) => {
        return (
          err.properties?.explanation ||
          err.message ||
          "Unknown template error"
        );
      })
      .join("\n\n");
  }

  return error.message || "Unknown export error";
}

/**
 * Build a download filename from the incident name. Names are kept to plain
 * ASCII (accents stripped, curly quotes and dashes swapped) because some
 * browsers and systems fall back to a generic "download" name otherwise.
 */
function buildExportFileName(extension) {
  let name = getValue("incidentName");

  try {
    name = name.normalize("NFKD");
  } catch (error) {
    // String.prototype.normalize unavailable: use the name as typed.
  }

  const safeName = name
    .replace(/[\u0300-\u036F]/g, "")
    .replace(/[\u2018\u2019\u201A\u201B\u2032]/g, "'")
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/[^\x20-\x7E]/g, "")
    .replace(/[<>:"/\\|?*]/g, "")
    .replace(/\s+/g, " ")
    .slice(0, 120)
    .replace(/[. ]+$/, "")
    .trim();

  return `${safeName || "CAP-SITREP"}.${extension}`;
}

/**
 * Collect the form values formatted for the exported documents (dates in
 * "DD MMM YYYY" form). Shared by the Word and PDF exports so they always match.
 */
function buildReportData() {
  const data = collectFormData();

  ["dateFrom", "dateTo", "reportDate"].forEach((field) => {
    data[field] = formatDate(data[field]);
  });

  return data;
}

/**
 * Highlight missing required fields. Returns true when the form is ready
 * to export; otherwise focuses the first missing field and explains why.
 */
function validateForExport() {
  const missing = findMissingRequired();
  if (missing.length === 0) return true;

  const first = document.getElementById(missing[0]);
  if (first) first.focus();
  showStatus("Please fill in the highlighted required fields.", "error");
  return false;
}

/**
 * Run an export task with its button disabled and relabeled, restoring the
 * button when the task finishes (or fails).
 */
async function withBusyButton(buttonId, busyLabel, task) {
  const button = document.getElementById(buttonId);
  const originalLabel = button ? button.textContent : "";

  if (button) {
    button.disabled = true;
    button.textContent = busyLabel;
  }

  try {
    await task();
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = originalLabel;
    }
  }
}

async function exportSitrep() {
  if (!validateForExport()) return;

  await withBusyButton("exportBtn", "Generating…", async () => {
    try {
      // Verify required libraries loaded.
      if (typeof PizZip === "undefined") {
        throw new Error("PizZip library failed to load.");
      }
      if (typeof window.docxtemplater === "undefined") {
        throw new Error("Docxtemplater library failed to load.");
      }
      if (typeof saveAs === "undefined") {
        throw new Error("FileSaver library failed to load.");
      }

      // Load DOCX template. Use a relative path so the tool works when
      // served from a subpath (e.g. GitHub Pages project sites).
      const response = await fetch("SITREP.docx");

      if (!response.ok) {
        throw new Error(`Unable to load SITREP.docx (HTTP ${response.status})`);
      }

      const arrayBuffer = await response.arrayBuffer();
      const zip = new PizZip(arrayBuffer);

      const doc = new window.docxtemplater(zip, {
        paragraphLoop: true,
        linebreaks: true,
        delimiters: {
          start: "[[",
          end: "]]"
        }
      });

      doc.render(buildReportData());

      const blob = doc.getZip().generate({
        type: "blob",
        mimeType:
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
      });

      saveAs(blob, buildExportFileName("docx"));
      showStatus("SITREP exported as a Word document.", "success");
    } catch (error) {
      console.error("SITREP Export Error:", error);
      showStatus(`Export failed: ${formatDocxError(error)}`, "error");
    }
  });
}

/**
 * Fetch the CAP seal for the PDF header and reuse it after the first
 * successful load. Returns null if it cannot be loaded, in which case the
 * PDF is built without it (and the next export tries again).
 */
async function loadSealImage() {
  if (loadSealImage.cache) return loadSealImage.cache;

  try {
    const response = await fetch("assets/cap-seal.png");
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    loadSealImage.cache = new Uint8Array(await response.arrayBuffer());
    return loadSealImage.cache;
  } catch (error) {
    console.warn("CAP seal unavailable for PDF export:", error);
    return null;
  }
}

async function exportPdf() {
  if (!validateForExport()) return;

  await withBusyButton("exportPdfBtn", "Generating…", async () => {
    try {
      if (!window.jspdf || typeof window.jspdf.jsPDF === "undefined") {
        throw new Error("jsPDF library failed to load.");
      }
      if (typeof window.buildSitrepPdf !== "function") {
        throw new Error("PDF layout script failed to load.");
      }

      const seal = await loadSealImage();
      const { doc, replacedCharacters } = window.buildSitrepPdf(buildReportData(), { seal });
      const blob = doc.output("blob");

      if (typeof saveAs === "function") {
        saveAs(blob, buildExportFileName("pdf"));
      } else {
        doc.save(buildExportFileName("pdf"));
      }

      if (replacedCharacters > 0) {
        showStatus(
          "SITREP exported as a PDF. A few characters the PDF can't display " +
            "(such as emoji or non-Latin scripts) were replaced with \"?\". " +
            "The Word export keeps them.",
          "info",
          10000
        );
      } else {
        showStatus("SITREP exported as a PDF.", "success");
      }
    } catch (error) {
      console.error("PDF Export Error:", error);
      showStatus(`PDF export failed: ${error.message || "Unknown error"}`, "error");
    }
  });
}

/**
 * Pre-fill the report date and time with the current local values when
 * they are empty, so a fresh report is stamped sensibly by default.
 */
function prefillReportTimestamp() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");

  const dateEl = document.getElementById("reportDate");
  if (dateEl && !dateEl.value) {
    dateEl.value =
      `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  }

  const timeEl = document.getElementById("reportTime");
  if (timeEl && !timeEl.value) {
    timeEl.value = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
  }
}

// Debounced auto-save so work is not lost between manual saves.
function scheduleAutoSave() {
  clearTimeout(scheduleAutoSave.timer);
  scheduleAutoSave.timer = setTimeout(() => {
    saveDraft({ announce: false });
  }, 800);
}

document.addEventListener("DOMContentLoaded", () => {
  const restored = loadDraft();
  prefillReportTimestamp();

  if (restored) {
    showStatus("Draft restored from your last session.", "info");
  }

  const saveBtn = document.getElementById("saveBtn");
  const clearBtn = document.getElementById("clearBtn");
  const exportBtn = document.getElementById("exportBtn");
  const exportPdfBtn = document.getElementById("exportPdfBtn");

  if (saveBtn) saveBtn.addEventListener("click", () => saveDraft());
  if (clearBtn) clearBtn.addEventListener("click", clearForm);
  if (exportBtn) exportBtn.addEventListener("click", exportSitrep);
  if (exportPdfBtn) exportPdfBtn.addEventListener("click", exportPdf);

  // Auto-save on edits and clear the error highlight as the user types.
  fields.forEach((field) => {
    const element = document.getElementById(field);
    if (!element) return;

    element.addEventListener("input", () => {
      element.classList.remove("input-error");
      scheduleAutoSave();
    });
  });
});

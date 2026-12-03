/**
 * PDF export for the CAP Situation Report Generator.
 *
 * Draws the SITREP with jsPDF using the same layout as SITREP.docx: the CAP
 * seal and "SITUATION REPORT" title at the top of every page, the incident
 * and operational-period rows, gray section bars, and the prepared-by block.
 * Text stays real text (selectable and searchable), and long sections flow
 * onto additional pages instead of being cut off.
 *
 * Exposes two globals:
 *   buildSitrepPdf(data, options)  builds the PDF.
 *   readSitrepPdfData(bytes)       reads back the form data a PDF carries.
 */
(function (global) {
  "use strict";

  // Letter size, in points.
  const PAGE_WIDTH = 612;
  const PAGE_HEIGHT = 792;

  // The table matches the SITREP.docx grid: 1-inch side margins and a
  // 9,350-twip (467.5 pt) table.
  const TABLE_X = 72;
  const TABLE_WIDTH = 467.5;

  const HEADER_TOP = 26;
  const SEAL_SIZE = 56;
  const TABLE_TOP = 94;
  const CONTENT_BOTTOM = PAGE_HEIGHT - 58;
  const FOOTER_BASELINE = PAGE_HEIGHT - 34;

  const PAD = 5;
  const BAR_HEIGHT = 15;
  const MIN_SECTION_BODY = 54;
  const LINE_FACTOR = 1.25;

  // jsPDF's built-in Helvetica widths run up to about 1% narrow, so wrap a
  // little short of the box to keep text clear of the right border.
  const WRAP_SAFETY = 0.97;

  const LABEL_SIZE = 8.5;
  const NOTE_SIZE = 7.5;
  const VALUE_SIZE = 10;
  const TITLE_SIZE = 18;
  const FOOTER_SIZE = 7.5;

  const BORDER_WIDTH = 0.6;
  const BAR_FILL = [231, 230, 230]; // #E7E6E6, the template's header shading
  const TEXT_COLOR = [0, 0, 0];
  const FOOTER_COLOR = [102, 102, 102];

  // Column stops from the SITREP.docx table grid, in twips from the left edge.
  const COL = {
    opPeriodEnd: 2155,
    fromValue: 3685,
    toLabel: 5610,
    toValue: 6745,
    preparedEnd: 4675,
    end: 9350
  };

  // Characters outside WinAnsi (what the built-in PDF fonts can draw) are
  // swapped for close equivalents so they never print as garbage.
  const CHAR_REPLACEMENTS = {
    "\u2010": "-", "\u2011": "-", "\u2012": "-", "\u2015": "\u2014",
    "\u2032": "'", "\u2033": "\"", "\u2212": "-", "\u00A0": " ",
    "\u2002": " ", "\u2003": " ", "\u2009": " ", "\u200A": " ",
    "\u202F": " ", "\u2190": "<-", "\u2192": "->", "\u2194": "<->",
    "\u2264": "<=", "\u2265": ">=", "\u2260": "!=", "\u2713": "x",
    "\u2714": "x", "\u2610": "[ ]", "\u2611": "[x]", "\u2612": "[x]",
    "\u25CF": "\u2022", "\u25AA": "\u2022", "\u25E6": "\u2022",
    "\u2023": "\u2022", "\u2043": "-",
    // Letters that do not decompose into a base letter plus an accent.
    "\u0141": "L", "\u0142": "l", "\u0110": "D", "\u0111": "d",
    "\u0126": "H", "\u0127": "h", "\u0131": "i", "\u0138": "k"
  };

  // Unicode characters (above Latin-1) that exist in WinAnsiEncoding.
  const WIN_ANSI_EXTRAS = new Set(
    "\u20AC\u201A\u0192\u201E\u2026\u2020\u2021\u02C6\u2030\u0160\u2039" +
    "\u0152\u017D\u2018\u2019\u201C\u201D\u2022\u2013\u2014\u02DC\u2122" +
    "\u0161\u203A\u0153\u017E\u0178"
  );

  // A copy of the form data rides inside the PDF as an XMP metadata packet
  // so an exported PDF can be uploaded again later. The visible page may
  // have swapped characters for "?"; this copy keeps the original text.
  const DATA_NAMESPACE = "urn:cap-sitrep-generator:xmp:1.0#";
  const DATA_APP = "cap-sitrep-generator";
  const DATA_VERSION = 1;
  const DATA_PATTERN = /<sitrep:formData>([A-Za-z0-9+\/=\s]*)<\/sitrep:formData>/;

  function twips(value) {
    return TABLE_X + value / 20;
  }

  function utf8ToBase64(text) {
    const bytes = new TextEncoder().encode(text);
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(binary);
  }

  function base64ToUtf8(base64) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  }

  // Builds the XMP packet. The payload is base64, so nothing user-typed
  // ever lands in the XML as markup.
  function buildDataPacket(formData) {
    const payload = JSON.stringify({ app: DATA_APP, version: DATA_VERSION, fields: formData });
    return (
      '<x:xmpmeta xmlns:x="adobe:ns:meta/">' +
      '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
      `<rdf:Description rdf:about="" xmlns:sitrep="${DATA_NAMESPACE}">` +
      `<sitrep:formData>${utf8ToBase64(payload)}</sitrep:formData>` +
      "</rdf:Description></rdf:RDF></x:xmpmeta>"
    );
  }

  /**
   * Reads the form data that buildSitrepPdf embeds.
   *
   * @param {Uint8Array} bytes  The PDF file's contents.
   * @returns {Object|null} Field values keyed by form field id, or null if
   *   the PDF carries none (made elsewhere, or before upload support).
   */
  function readSitrepPdfData(bytes) {
    // The packet is plain ASCII, so a single-byte decode finds it intact.
    const text = new TextDecoder("latin1").decode(bytes);
    const match = DATA_PATTERN.exec(text);
    if (!match) return null;

    try {
      const payload = JSON.parse(base64ToUtf8(match[1].replace(/\s+/g, "")));
      if (!payload || payload.app !== DATA_APP || typeof payload.fields !== "object" || !payload.fields) {
        return null;
      }
      return payload.fields;
    } catch (error) {
      console.warn("Embedded SITREP data could not be read:", error);
      return null;
    }
  }

  function lineHeight(size) {
    return size * LINE_FACTOR;
  }

  /**
   * Make text safe for the standard PDF fonts: normalize line endings and
   * tabs, swap common look-alikes, and replace anything unprintable with
   * "?" (counted in stats.replaced so the user can be told).
   */
  function cleanText(value, stats) {
    if (!value) return "";

    let text = String(value)
      .replace(/\r\n?/g, "\n")
      .replace(/\t/g, "    ");

    try {
      text = text.normalize("NFC");
    } catch (error) {
      // Older browsers without String.prototype.normalize: use as-is.
    }

    let result = "";
    for (const char of text) {
      const code = char.codePointAt(0);

      if (char === "\n" || (code >= 0x20 && code <= 0x7e) || (code >= 0xa1 && code <= 0xff)) {
        result += char;
      } else if (CHAR_REPLACEMENTS[char] !== undefined) {
        result += CHAR_REPLACEMENTS[char];
      } else if (WIN_ANSI_EXTRAS.has(char)) {
        result += char;
      } else if (/\p{Mn}/u.test(char) || code < 0x20 || (code >= 0x7f && code < 0xa0)) {
        // Drop combining marks and control characters.
      } else {
        // Try stripping accents (e.g. letters from Latin Extended).
        const base = char.normalize ? char.normalize("NFD").replace(/\p{Mn}/gu, "") : char;
        if (base.length === 1 && base.codePointAt(0) < 0x100) {
          result += base;
        } else {
          result += "?";
          if (stats) stats.replaced += 1;
        }
      }
    }

    return result;
  }

  /**
   * Builds the SITREP PDF.
   *
   * @param {Object} data  Report values, already formatted for display.
   * @param {Object} [options]
   * @param {Uint8Array} [options.seal]  PNG bytes for the CAP seal.
   * @param {Object} [options.formData]  Raw form values to embed so the PDF
   *   can be uploaded again later (see readSitrepPdfData).
   * @returns {{doc: jsPDF, replacedCharacters: number}} The finished PDF and
   *   how many characters had to be replaced with "?".
   */
  function buildSitrepPdf(data, options = {}) {
    const { jsPDF } = global.jspdf;
    const doc = new jsPDF({
      unit: "pt",
      format: "letter",
      orientation: "portrait",
      compress: true
    });
    const values = {};
    const stats = { replaced: 0 };

    Object.keys(data).forEach((key) => {
      values[key] = cleanText(data[key], stats).trim();
    });

    doc.setProperties({
      title: values.incidentName ? `SITREP: ${values.incidentName}` : "Situation Report",
      subject: "Civil Air Patrol Situation Report",
      keywords: values.missionNumber ? `SITREP, ${values.missionNumber}` : "SITREP",
      creator: "CAP Situation Report Generator"
    });

    if (options.formData) {
      doc.addMetadata(buildDataPacket(options.formData), true);
    }
    doc.setLineWidth(BORDER_WIDTH);
    doc.setDrawColor(0, 0, 0);
    doc.setTextColor(...TEXT_COLOR);

    let y = TABLE_TOP;
    let sealFailed = false;

    function drawPageHeader() {
      if (options.seal && !sealFailed) {
        try {
          doc.addImage(options.seal, "PNG", TABLE_X - 6, HEADER_TOP, SEAL_SIZE, SEAL_SIZE, "cap-seal");
        } catch (error) {
          // A bad image should never block the report itself.
          console.warn("Could not add CAP seal to PDF:", error);
          sealFailed = true;
        }
      }

      doc.setFont("helvetica", "bold");
      doc.setFontSize(TITLE_SIZE);
      doc.text("SITUATION REPORT", PAGE_WIDTH / 2, HEADER_TOP + SEAL_SIZE / 2 + TITLE_SIZE * 0.35, {
        align: "center"
      });
    }

    function newPage() {
      doc.addPage();
      drawPageHeader();
      y = TABLE_TOP;
    }

    function remaining() {
      return CONTENT_BOTTOM - y;
    }

    function wrap(text, width, size, style = "normal") {
      if (!text) return [];
      doc.setFont("helvetica", style);
      doc.setFontSize(size);
      return doc.splitTextToSize(text, width * WRAP_SAFETY);
    }

    // Draws lines of text with their first line box starting at `top`.
    function drawLines(lines, x, top, size, style = "normal") {
      if (!lines.length) return;
      doc.setFont("helvetica", style);
      doc.setFontSize(size);
      const lh = lineHeight(size);
      lines.forEach((line, index) => {
        doc.text(line, x, top + index * lh + size * 0.88);
      });
    }

    // A cell with a small bold label on top and the value underneath.
    function stackedCell(label, value, x1, x2) {
      const width = x2 - x1 - PAD * 2;
      const labelLines = wrap(label, width, LABEL_SIZE, "bold");
      const valueLines = wrap(value, width, VALUE_SIZE);
      const height =
        PAD * 2 +
        labelLines.length * lineHeight(LABEL_SIZE) +
        Math.max(1, valueLines.length) * lineHeight(VALUE_SIZE);

      return {
        height,
        draw(top, rowHeight) {
          doc.rect(x1, top, x2 - x1, rowHeight);
          drawLines(labelLines, x1 + PAD, top + PAD, LABEL_SIZE, "bold");
          drawLines(
            valueLines,
            x1 + PAD,
            top + PAD + labelLines.length * lineHeight(LABEL_SIZE),
            VALUE_SIZE
          );
        }
      };
    }

    // A single-line cell: either a label or a value.
    function inlineCell(text, x1, x2, style) {
      const size = style === "bold" ? LABEL_SIZE : VALUE_SIZE;
      const lines = wrap(text, x2 - x1 - PAD * 2, size, style);
      const height = PAD + Math.max(1, lines.length) * lineHeight(size) + PAD * 0.6;

      return {
        height,
        draw(top, rowHeight) {
          doc.rect(x1, top, x2 - x1, rowHeight);
          drawLines(lines, x1 + PAD, top + PAD * 0.8, size, style);
        }
      };
    }

    function drawRow(cells) {
      const height = Math.max(...cells.map((cell) => cell.height));
      if (height > remaining()) newPage();
      cells.forEach((cell) => cell.draw(y, height));
      y += height;
    }

    function drawIncidentRow() {
      drawRow([
        stackedCell("INCIDENT NAME:", values.incidentName, twips(0), twips(COL.toLabel)),
        stackedCell("MISSION NUMBER:", values.missionNumber, twips(COL.toLabel), twips(COL.end))
      ]);
    }

    function drawOperationalPeriod() {
      const rows = [
        [
          inlineCell("Date From:", twips(COL.opPeriodEnd), twips(COL.fromValue), "bold"),
          inlineCell(values.dateFrom, twips(COL.fromValue), twips(COL.toLabel)),
          inlineCell("Date To:", twips(COL.toLabel), twips(COL.toValue), "bold"),
          inlineCell(values.dateTo, twips(COL.toValue), twips(COL.end))
        ],
        [
          inlineCell("Time From:", twips(COL.opPeriodEnd), twips(COL.fromValue), "bold"),
          inlineCell(values.timeFrom, twips(COL.fromValue), twips(COL.toLabel)),
          inlineCell("Time To:", twips(COL.toLabel), twips(COL.toValue), "bold"),
          inlineCell(values.timeTo, twips(COL.toValue), twips(COL.end))
        ]
      ];

      const heights = rows.map((row) => Math.max(...row.map((cell) => cell.height)));
      const total = heights[0] + heights[1];
      if (total > remaining()) newPage();

      // "OPERATIONAL PERIOD" spans both rows on the left.
      const x1 = twips(0);
      const x2 = twips(COL.opPeriodEnd);
      doc.rect(x1, y, x2 - x1, total);
      drawLines(
        wrap("OPERATIONAL PERIOD", x2 - x1 - PAD * 2, LABEL_SIZE, "bold"),
        x1 + PAD,
        y + PAD * 0.8,
        LABEL_SIZE,
        "bold"
      );

      rows.forEach((row, index) => {
        row.forEach((cell) => cell.draw(y, heights[index]));
        y += heights[index];
      });
    }

    function drawSectionBar(label, note) {
      const x = twips(0);
      doc.setFillColor(...BAR_FILL);
      doc.rect(x, y, TABLE_WIDTH, BAR_HEIGHT, "FD");

      const baseline = y + BAR_HEIGHT / 2 + LABEL_SIZE * 0.35;
      doc.setFont("helvetica", "bold");
      doc.setFontSize(LABEL_SIZE);
      doc.text(label, x + PAD, baseline);

      if (note) {
        const labelWidth = doc.getTextWidth(label);
        doc.setFont("helvetica", "normal");
        doc.setFontSize(NOTE_SIZE);
        doc.text(note, x + PAD + labelWidth + 4, baseline);
      }

      y += BAR_HEIGHT;
    }

    function drawSection({ label, note, value }) {
      const innerWidth = TABLE_WIDTH - PAD * 2;
      const lh = lineHeight(VALUE_SIZE);
      let lines = wrap(value, innerWidth, VALUE_SIZE);

      // Start the section here only if the whole box fits, or if it is long
      // enough to split with at least three lines under the bar. Otherwise
      // move it to the next page so a heading is never stranded.
      const naturalBody = Math.max(MIN_SECTION_BODY, PAD * 2 + lines.length * lh);
      const fitsWhole = BAR_HEIGHT + naturalBody <= remaining();
      const canSplit = lines.length >= 6 && BAR_HEIGHT + PAD * 2 + 3 * lh <= remaining();
      if (!fitsWhole && !canSplit) newPage();

      drawSectionBar(label, note);

      let continued = false;
      do {
        let fitCount = Math.max(Math.floor((remaining() - PAD * 2) / lh), 1);
        // Avoid carrying a single orphaned line over to the next page.
        if (lines.length - fitCount === 1 && fitCount > 3) fitCount -= 1;

        const chunk = lines.slice(0, fitCount);
        lines = lines.slice(chunk.length);

        const height = lines.length
          ? remaining()
          : Math.max(continued ? PAD * 2 + chunk.length * lh : MIN_SECTION_BODY, PAD * 2 + chunk.length * lh);

        doc.rect(twips(0), y, TABLE_WIDTH, height);
        drawLines(chunk, twips(0) + PAD, y + PAD, VALUE_SIZE);
        y += height;

        if (lines.length) {
          newPage();
          drawSectionBar(label, "(continued)");
          continued = true;
        }
      } while (lines.length);
    }

    function drawSignOff() {
      const prepared = stackedCell("PREPARED BY:", values.preparedBy, twips(0), twips(COL.preparedEnd));
      const date = stackedCell("DATE:", values.reportDate, twips(0), twips(COL.opPeriodEnd));
      const time = stackedCell("TIME:", values.reportTime, twips(COL.opPeriodEnd), twips(COL.preparedEnd));
      const distribution = stackedCell("DISTRIBUTION:", values.distribution, twips(COL.preparedEnd), twips(COL.end));

      const topHeight = prepared.height;
      let bottomHeight = Math.max(date.height, time.height);
      if (distribution.height > topHeight + bottomHeight) {
        bottomHeight = distribution.height - topHeight;
      }

      if (topHeight + bottomHeight > remaining()) newPage();

      prepared.draw(y, topHeight);
      date.draw(y + topHeight, bottomHeight);
      time.draw(y + topHeight, bottomHeight);
      distribution.draw(y, topHeight + bottomHeight);
      y += topHeight + bottomHeight;
    }

    function drawFooters() {
      const pageCount = doc.getNumberOfPages();
      const left = [
        values.missionNumber ? `Mission ${values.missionNumber}` : "",
        values.incidentName
      ].filter(Boolean).join("  |  ");

      for (let page = 1; page <= pageCount; page += 1) {
        doc.setPage(page);
        doc.setFont("helvetica", "normal");
        doc.setFontSize(FOOTER_SIZE);
        doc.setTextColor(...FOOTER_COLOR);

        const pageLabel = `Page ${page} of ${pageCount}`;
        const pageLabelWidth = doc.getTextWidth(pageLabel);
        doc.text(pageLabel, twips(COL.end), FOOTER_BASELINE, { align: "right" });

        if (left) {
          const maxWidth = TABLE_WIDTH - pageLabelWidth - 24;
          let text = left;
          while (text.length > 1 && doc.getTextWidth(text) > maxWidth) {
            text = text.slice(0, -2) + "\u2026";
          }
          doc.text(text, twips(0), FOOTER_BASELINE);
        }
      }

      doc.setTextColor(...TEXT_COLOR);
    }

    drawPageHeader();
    drawIncidentRow();
    drawOperationalPeriod();

    [
      { label: "CURRENT SITUATION:", value: values.currentSituation },
      { label: "CRITICAL ISSUES:", value: values.criticalIssues },
      { label: "EQUIPMENT STATUS:", value: values.equipmentStatus },
      { label: "TEAM STATUS:", note: "(Status colors are self-reported)", value: values.teamStatus },
      { label: "ASSETS AVAILABLE:", value: values.assetsAvailable },
      { label: "PLANNED ACTIVITIES:", note: "(Projected next 24-72 hours)", value: values.plannedActivities },
      { label: "ADDITIONAL INFORMATION:", value: values.additionalInfo }
    ].forEach(drawSection);

    drawSignOff();
    drawFooters();

    return { doc, replacedCharacters: stats.replaced };
  }

  global.buildSitrepPdf = buildSitrepPdf;
  global.readSitrepPdfData = readSitrepPdfData;
})(window);

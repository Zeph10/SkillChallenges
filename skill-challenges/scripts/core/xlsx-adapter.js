/**
 * Convert between SheetJS workbooks and the importer's plain rows. The XLSX object is passed in: the bundled
 * browser build in Foundry, the npm package in tests.
 */
export function workbookToSheets(XLSX, data) {
  const wb = XLSX.read(data, { type: data instanceof ArrayBuffer ? "array" : "buffer", cellDates: false });
  const sheets = {};
  for (const name of wb.SheetNames) {
    if (name === "Lists" || name === "Instructions") continue;
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[name], { defval: "", raw: true });
    sheets[name] = rows.map(r => ({ ...r, __row: (r.__rowNum__ ?? 0) + 1 }));
  }
  return sheets;
}

/** Plain data workbook (no dropdowns) for exporting a template from Foundry. */
export function sheetsToWorkbook(XLSX, sheets, columns) {
  const wb = XLSX.utils.book_new();
  for (const [name, rows] of Object.entries(sheets)) {
    const header = columns[name] ?? Object.keys(rows[0] ?? {});
    const ws = XLSX.utils.json_to_sheet(rows, { header });
    XLSX.utils.book_append_sheet(wb, ws, name);
  }
  return wb;
}

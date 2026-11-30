/**
 * CSV for Excel. Guest-typed fields could start with a formula, so any cell starting with
 * `=`, `+`, `-`, `@`, a tab or a carriage return gets a leading `'`, which Excel shows as text.
 */

export type CsvValue = string | number | boolean | Date | null | undefined;

const FORMULA_START = /^[=+\-@\t\r]/;

export function escapeCsvCell(value: CsvValue): string {
  let text: string;
  if (value === null || value === undefined) text = "";
  else if (value instanceof Date) text = value.toISOString();
  else text = String(value);
  // Numbers we produce are safe; a negative count never happens, but a typed "-1" is guarded.
  if (typeof value !== "number" && FORMULA_START.test(text)) text = `'${text}`;
  if (/[",\r\n]/.test(text)) text = `"${text.replace(/"/g, '""')}"`;
  return text;
}

/** A whole CSV file, with a UTF-8 byte order mark so Excel reads accents correctly. */
export function toCsv(header: string[], rows: CsvValue[][]): string {
  const lines = [header, ...rows].map((row) => row.map(escapeCsvCell).join(","));
  return `﻿${lines.join("\r\n")}\r\n`;
}

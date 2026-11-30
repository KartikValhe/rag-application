import { STRIPPED_CHARS } from "./ast.ts";

// Small character helpers. Nothing here normalises text: a character is only ever classified, never changed.

const STRIP_ALL = new RegExp(STRIPPED_CHARS.source, "g");

/** Remove the control and bidi override characters the tree never holds (see STRIPPED_CHARS). One linear pass. */
export function stripControls(text: string): string {
  return text.replace(STRIP_ALL, "");
}

/** Unicode white space as the emphasis rules see it. Joiners (U+200C, U+200D) are not white space. */
export function isWsCode(c: number): boolean {
  return c === 32 || (c >= 9 && c <= 13) || c === 0xa0 || c === 0x1680 || (c >= 0x2000 && c <= 0x200a) || c === 0x2028 || c === 0x2029 || c === 0x202f || c === 0x205f || c === 0x3000;
}

/** ASCII digits and Devanagari digits. */
export function isDigitCode(c: number): boolean {
  return (c >= 48 && c <= 57) || (c >= 0x966 && c <= 0x96f);
}

export function isAsciiDigit(c: number): boolean {
  return c >= 48 && c <= 57;
}

const WORD_RE = /[\p{L}\p{N}\p{M}]/u;

/** Letters, digits and combining marks, plus the joiners that sit inside Devanagari words. */
export function isWordCodePoint(cp: number): boolean {
  if (cp < 0) return false;
  if (cp === 0x200c || cp === 0x200d) return true;
  if (cp < 128) return (cp >= 48 && cp <= 57) || (cp >= 65 && cp <= 90) || (cp >= 97 && cp <= 122);
  return WORD_RE.test(String.fromCodePoint(cp));
}

/** The code point that ends just before index i, or -1 at the start. */
export function codePointBefore(s: string, i: number): number {
  if (i <= 0) return -1;
  const c = s.charCodeAt(i - 1);
  if (c >= 0xdc00 && c <= 0xdfff && i >= 2) {
    const h = s.charCodeAt(i - 2);
    if (h >= 0xd800 && h <= 0xdbff) return ((h - 0xd800) << 10) + (c - 0xdc00) + 0x10000;
  }
  return c;
}

/** The code point that starts at index i, or -1 past the end. */
export function codePointAt(s: string, i: number): number {
  if (i < 0 || i >= s.length) return -1;
  return s.codePointAt(i) ?? -1;
}

/** True when the line holds only spaces and tabs. */
export function isBlankLine(line: string): boolean {
  for (let i = 0; i < line.length; i++) {
    const c = line.charCodeAt(i);
    if (c !== 32 && c !== 9) return false;
  }
  return true;
}

/** Leading white space of a line in columns (a tab goes to the next multiple of four) and the index of the first other character. */
export function indentOf(line: string): { cols: number; idx: number } {
  let cols = 0;
  let idx = 0;
  while (idx < line.length) {
    const c = line.charCodeAt(idx);
    if (c === 32) cols++;
    else if (c === 9) cols += 4 - (cols % 4);
    else break;
    idx++;
  }
  return { cols, idx };
}

/** Remove up to n columns of leading white space (a tab that straddles the edge leaves spaces behind). */
export function stripCols(line: string, n: number): string {
  let cols = 0;
  let idx = 0;
  while (idx < line.length && cols < n) {
    const c = line.charCodeAt(idx);
    if (c === 32) cols++;
    else if (c === 9) cols += 4 - (cols % 4);
    else break;
    idx++;
  }
  const rest = line.slice(idx);
  return cols > n ? " ".repeat(cols - n) + rest : rest;
}

/** Remove leading spaces and tabs only. */
export function trimStartSpaces(line: string): string {
  let i = 0;
  while (i < line.length && (line.charCodeAt(i) === 32 || line.charCodeAt(i) === 9)) i++;
  return i === 0 ? line : line.slice(i);
}

/** Remove trailing spaces and tabs only. */
export function trimEndSpaces(line: string): string {
  let e = line.length;
  while (e > 0 && (line.charCodeAt(e - 1) === 32 || line.charCodeAt(e - 1) === 9)) e--;
  return e === line.length ? line : line.slice(0, e);
}

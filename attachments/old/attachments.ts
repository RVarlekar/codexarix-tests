/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Codexarix. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as path from 'path';
import { pathToFileURL } from 'url';
import { inflateRawSync } from 'zlib';

// Attached documents (PDF, Word, Excel, PowerPoint, ZIP) read as text. Archives are read in memory:
// nothing in them is written to disk, so a name like "../../x" in one cannot reach a file.

/** What an attached document says, or why it was not read (a phrase that follows its name). */
export type DocumentText = { readonly text: string; readonly kind: string; readonly note?: string } | { readonly skipped: string };

/** Whether the request was cancelled (vscode.CancellationToken, without the vscode module). */
export interface Cancellation {
	readonly isCancellationRequested: boolean;
}

/** Reads the text of a PDF (pdf.js, loaded on first use), stopping between pages when cancelled. */
export type PdfReader = (data: Uint8Array, cancel?: Cancellation) => Promise<DocumentText>;

/** The documents read as text, by file extension. */
export const DOCUMENT_KINDS: Record<string, string> = {
	'.pdf': 'PDF',
	'.docx': 'Word', '.docm': 'Word', '.dotx': 'Word', '.dotm': 'Word',
	'.xlsx': 'Excel', '.xlsm': 'Excel', '.xltx': 'Excel', '.xltm': 'Excel',
	'.pptx': 'PowerPoint', '.pptm': 'PowerPoint', '.potx': 'PowerPoint',
	'.zip': 'ZIP',
};

/** Office's binary formats before 2007, which are not read: what to do instead. */
export const OLD_FORMATS: Record<string, string> = {
	'.doc': 'is an old Word file (.doc); save it as .docx in Word to attach it',
	'.xls': 'is an old Excel file (.xls); save it as .xlsx in Excel to attach it',
	'.ppt': 'is an old PowerPoint file (.ppt); save it as .pptx in PowerPoint to attach it',
};

/** Images a model that can see is sent, by file extension. */
export const IMAGE_TYPES: Record<string, string> = {
	'.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
};

/** The type of an image by its first bytes (PNG, JPEG, GIF, WebP), or undefined when it is none of them. */
export function imageType(data: Uint8Array): string | undefined {
	const starts = (offset: number, ...bytes: number[]) => data.length >= offset + bytes.length && bytes.every((b, i) => data[offset + i] === b);
	return starts(0, 0x89, 0x50, 0x4e, 0x47) ? 'image/png'
		: starts(0, 0xff, 0xd8, 0xff) ? 'image/jpeg'
			: starts(0, 0x47, 0x49, 0x46, 0x38) ? 'image/gif'
				: starts(0, 0x52, 0x49, 0x46, 0x46) && starts(8, 0x57, 0x45, 0x42, 0x50) ? 'image/webp'
					: undefined;
}

/** Bytes unzipped from one document, all its parts together: more is a zip bomb, not a document. */
const MAX_UNZIPPED = 64 * 1024 * 1024;
/** Characters of text kept from one document; a large one is then searched for the parts about the question. */
const MAX_DOCUMENT_CHARS = 2_000_000;
const MAX_PDF_PAGES = 500;
const MAX_SHEET_ROWS = 5_000;
/** Names listed from a ZIP file, and characters of its text files read. */
const MAX_ZIP_NAMES = 500;
const MAX_ZIP_TEXT = 200_000;
/** Damaged entries tried in one document before no more of it is unzipped. */
const MAX_DAMAGED_ENTRIES = 3;

/** The text of a document, or why it was not read. */
export async function documentText(name: string, data: Uint8Array, readPdf: PdfReader, cancel?: Cancellation): Promise<DocumentText> {
	const extension = path.extname(name).toLowerCase();
	const kind = DOCUMENT_KINDS[extension];
	if (kind === 'PDF') {
		return readPdf(data, cancel);
	}
	let zip: Zip;
	try {
		zip = new Zip(Buffer.from(data.buffer, data.byteOffset, data.byteLength));
	} catch (err) {
		// An encrypted Office file is not a ZIP file at all (it is an OLE container).
		return { skipped: `could not be opened as a ${kind} file (${message(err)}); it may be protected by a password` };
	}
	try {
		const read: Read = kind === 'Word' ? wordText(zip) : kind === 'Excel' ? { text: excelText(zip), cut: false } : kind === 'PowerPoint' ? slidesText(zip) : { text: zipText(zip), cut: false };
		const text = read.text;
		if (!text.trim()) {
			return { skipped: read.cut ? `has no text in its first ${MAX_DOCUMENT_CHARS.toLocaleString('en-US')} characters (the rest was not read)` : `has no text in it` };
		}
		return text.length > MAX_DOCUMENT_CHARS || read.cut
			? { text: text.slice(0, MAX_DOCUMENT_CHARS), kind, note: `only its first ${MAX_DOCUMENT_CHARS.toLocaleString('en-US')} characters were read` }
			: { text, kind };
	} catch (err) {
		return { skipped: `could not be read as a ${kind} file (${message(err)})` };
	}
}

/**
 * XML text with its entities replaced, up to `room` characters of the result, and whether some of it was left.
 * It is decoded in chunks of about the room left, each ending before an entity it would split, so a huge run
 * costs about what is kept, and a run of entities fills the room as the same text written plainly would.
 */
function decodeWithin(raw: string, room: number): { readonly text: string; readonly left: boolean } {
	// Decoding only makes text shorter: raw text that fits is decoded at once (the usual case, many small pieces).
	if (raw.length <= room) {
		return { text: xmlText(raw), left: false };
	}
	const parts: string[] = [];
	let length = 0;
	let at = 0;
	while (at < raw.length && length < room) {
		let end = Math.min(raw.length, at + Math.max(room - length, MIN_DECODE_CHUNK));
		// An entity the chunk's end would cut is left for the next chunk: its "&" and what follows could still
		// be the start of one (a number may have any count of leading zeros, so no length is assumed).
		const amp = raw.lastIndexOf('&', end - 1);
		if (end < raw.length && amp > at && ENTITY_START.test(raw.slice(amp, end))) {
			end = amp;
		}
		const text = xmlText(raw.slice(at, end));
		parts.push(text);
		length += text.length;
		at = end;
	}
	const text = parts.join('');
	return text.length > room ? { text: text.slice(0, room), left: true } : { text, left: at < raw.length };
}

const MIN_DECODE_CHUNK = 64;
/** The start of an entity xmlText decodes, not yet ended by its ";". */
const ENTITY_START = /^&(?:#x[0-9a-f]*|#\d*|[a-z]*)$/i;

/** A document's text, and whether its reader stopped keeping text at the limit. */
interface Read {
	readonly text: string;
	readonly cut: boolean;
}

/** Text gathered in pieces and joined once (a value written in many fragments costs its length), up to a limit. */
class Pieces {
	private readonly parts: string[] = [];
	private length = 0;

	constructor(private readonly limit: number) { }

	private stopped = false;

	get full(): boolean {
		return this.stopped || this.length >= this.limit;
	}

	/** Raw XML text, decoded up to the limit; once some is left, nothing later is added (no gap in the value). */
	addXml(raw: string): void {
		if (this.full) {
			return;
		}
		const { text, left } = decodeWithin(raw, this.limit - this.length);
		this.parts.push(text);
		this.length += text.length;
		this.stopped = left;
	}

	text(): string {
		return this.parts.join('').slice(0, this.limit);
	}
}

function message(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

class ZipError extends Error { }

interface ZipEntry {
	readonly name: string;
	readonly size: number;
	read(): Buffer;
}

/** A ZIP archive in memory: its central directory, and each entry inflated on demand within one budget. */
class Zip {
	readonly entries: ZipEntry[] = [];
	/** Entries by name (the first of a name, as a search would find it). */
	private readonly byName = new Map<string, ZipEntry>();
	private unzipped = 0;
	/** Why no more of it is unzipped: its budget is spent, or too many of its entries are damaged. */
	private stopped: string | undefined;

	/** Why no more of it is unzipped, once that is so. */
	get stoppedBecause(): string | undefined {
		return this.stopped;
	}
	private damaged = 0;

	constructor(private readonly data: Buffer) {
		// The end-of-central-directory record, within the last 64 KB (its comment can be that long).
		let end = -1;
		for (let at = data.length - 22; at >= Math.max(0, data.length - 22 - 0xffff); at--) {
			if (data.readUInt32LE(at) === 0x06054b50) {
				end = at;
				break;
			}
		}
		if (end < 0) {
			throw new ZipError('not a ZIP file');
		}
		const count = data.readUInt16LE(end + 10);
		let at = data.readUInt32LE(end + 16);
		const zip64 = end >= 20 && data.readUInt32LE(end - 20) === 0x07064b50;
		if (zip64 || at === 0xffffffff) {
			throw new ZipError('a ZIP64 archive, which is not read');
		}
		for (let i = 0; i < count; i++) {
			if (at + 46 > data.length || data.readUInt32LE(at) !== 0x02014b50) {
				throw new ZipError('its list of files is damaged');
			}
			const flags = data.readUInt16LE(at + 8);
			const method = data.readUInt16LE(at + 10);
			const packed = data.readUInt32LE(at + 20);
			const size = data.readUInt32LE(at + 24);
			const nameLength = data.readUInt16LE(at + 28);
			const local = data.readUInt32LE(at + 42);
			const name = data.toString(flags & 0x800 ? 'utf8' : 'latin1', at + 46, at + 46 + nameLength);
			at += 46 + nameLength + data.readUInt16LE(at + 30) + data.readUInt16LE(at + 32);
			const entry: ZipEntry = { name, size, read: () => this.inflate(name, flags, method, packed, size, local) };
			this.entries.push(entry);
			if (!this.byName.has(name)) {
				this.byName.set(name, entry);
			}
		}
	}

	/** The entry with this name, case as written ("word/document.xml"). */
	file(name: string): ZipEntry | undefined {
		return this.byName.get(name);
	}

	/** The text of an entry that must be there. */
	text(name: string): string {
		const entry = this.file(name);
		if (!entry) {
			throw new ZipError(`it has no ${name}`);
		}
		return entry.read().toString('utf8');
	}

	private inflate(name: string, flags: number, method: number, packed: number, size: number, local: number): Buffer {
		if (flags & 1) {
			throw new ZipError(`${name} is encrypted`);
		}
		if (this.stopped) {
			throw new ZipError(this.stopped);
		}
		if (local + 30 > this.data.length || this.data.readUInt32LE(local) !== 0x04034b50) {
			throw new ZipError(`${name} is damaged`);
		}
		const start = local + 30 + this.data.readUInt16LE(local + 26) + this.data.readUInt16LE(local + 28);
		const raw = this.data.subarray(start, start + packed);
		const room = MAX_UNZIPPED - this.unzipped;
		// Over the budget, the whole document stops: entries that all point at one huge stream are not
		// unzipped again and again.
		const tooLarge = () => new ZipError(this.stopped = `it unzips to more than ${MAX_UNZIPPED / 1024 / 1024} MB`);
		if (size > room) {
			throw tooLarge();
		}
		let out: Buffer;
		if (method === 0) {
			// Stored: its real length counts, not the size written for it.
			if (raw.length > room) {
				throw tooLarge();
			}
			out = raw;
		} else if (method === 8) {
			try {
				// The size written in the archive may lie: the output is capped, not trusted.
				out = inflateRawSync(raw, { maxOutputLength: Math.max(1, room) });
			} catch (err) {
				if (err instanceof RangeError) {
					throw tooLarge();
				}
				// A damaged stream may unzip a long way before it fails: a few are said, then no more is tried.
				if (++this.damaged >= MAX_DAMAGED_ENTRIES) {
					this.stopped = `too many of its parts are damaged`;
				}
				throw new ZipError(`${name} is damaged`);
			}
		} else {
			throw new ZipError(`${name} is packed with a method that is not read (${method})`);
		}
		this.unzipped += out.length;
		return out;
	}
}

/** XML text with its entities replaced. */
function xmlText(text: string): string {
	if (!text.includes('&')) {
		return text;
	}
	return text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(lt|gt|amp|quot|apos));/gi, (_whole, hex: string | undefined, dec: string | undefined, named: string | undefined) => {
		if (named) {
			return ({ lt: '<', gt: '>', amp: '&', quot: '"', apos: '\'' } as Record<string, string>)[named.toLowerCase()];
		}
		const code = hex ? parseInt(hex, 16) : Number(dec);
		return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : REPLACEMENT_CHARACTER;
	});
}

const REPLACEMENT_CHARACTER = String.fromCharCode(0xfffd);

/** An attribute of an XML start tag's attributes text. */
function attribute(attributes: string, name: string): string | undefined {
	const found = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attributes);
	return found ? xmlText(found[1]) : undefined;
}

/** One piece of an XML part: text, or a tag (its name as written, without its prefix, and its attributes). */
type XmlPiece =
	| { readonly text: string }
	| { readonly qualified: string; readonly name: string; readonly closing: boolean; readonly empty: boolean; readonly attributes: string };

/**
 * The pieces of an XML part, read in one pass. A tag is a name and its attributes up to ">"; a "<" with
 * no ">" before the next "<" is read as text. No input makes the scan go back over what it has read,
 * so a part of unclosed tags, or a tag that never ends, costs no more than its length.
 */
function* xmlPieces(xml: string): Generator<XmlPiece> {
	for (const m of xml.matchAll(/<(\/?)([\w.-]+(?::[\w.-]+)?)((?:[\s/][^<>]*)?)>|[^<]+|</g)) {
		if (m[2] === undefined) {
			yield { text: m[0] };
			continue;
		}
		const qualified = m[2];
		yield { qualified, name: qualified.slice(qualified.indexOf(':') + 1), closing: m[1] === '/', empty: m[3].endsWith('/'), attributes: m[3] };
	}
}

/** A line without its trailing spaces (and tabs): a loop, not a regex, so a long run of spaces costs its length. */
function trimLineEnd(line: string, characters = ' \t'): string {
	let end = line.length;
	while (end > 0 && characters.includes(line[end - 1])) {
		end--;
	}
	return line.slice(0, end);
}

/** Lines without trailing blanks, and no more than one empty line in a row. */
function tidy(lines: string[]): string {
	return lines.map(line => trimLineEnd(line)).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** A Word document's paragraphs, one a line; a table's cells joined with " | ", a row a line. */
function wordText(zip: Zip): Read {
	const lines: string[] = [];
	// The line being read, and the table cell being read, as pieces joined once: a long row costs its
	// length, not its length for each cell in it.
	let line: string[] = [];
	let cell: string[] = [];
	// Table cells open (nested tables too): a paragraph in a cell does not end the line.
	let cells = 0;
	// Inside a paragraph's properties (<w:pPr>, nested in a tracked change too): their tab stops are not text.
	let properties = 0;
	let inText = false;
	// Characters kept: past the document limit nothing more is kept (it would be cut anyway).
	let kept = 0;
	let cut = false;
	// Once text was left, nothing later is kept (what is kept stays one unbroken start of the document).
	const room = () => !cut && kept <= MAX_DOCUMENT_CHARS;
	const add = (text: string, into = cells ? cell : line) => {
		if (room()) {
			kept += text.length;
			into.push(text);
		} else if (text) {
			cut = true;
		}
	};
	const endLine = () => {
		// A line with text kept is kept; past the limit, empty lines are not. Its trailing blanks, trimmed
		// here (as tidy() would), are taken off what was counted.
		if (line.length || room()) {
			const whole = line.join('');
			const text = trimLineEnd(whole);
			kept += 1 - (whole.length - text.length);
			lines.push(text);
		}
		line = [];
	};
	for (const piece of xmlPieces(zip.text('word/document.xml'))) {
		if ('text' in piece) {
			if (inText && !properties) {
				if (room()) {
					const { text, left } = decodeWithin(piece.text, MAX_DOCUMENT_CHARS - kept);
					add(text);
					cut ||= left;
				} else {
					cut = true;
				}
			}
			continue;
		}
		const tag = piece.qualified;
		if (tag === 'w:pPr') {
			if (!piece.empty) {
				properties = Math.max(0, properties + (piece.closing ? -1 : 1));
			}
			continue;
		}
		if (properties) {
			continue;
		}
		if (tag === 'w:t') {
			inText = !piece.closing && !piece.empty;
		} else if (piece.closing) {
			if (tag === 'w:p') {
				if (cells) {
					add(' ');
				} else {
					endLine();
				}
			} else if (tag === 'w:tc') {
				cells = Math.max(0, cells - 1);
				// The cell's text was counted as it was read: moved, not counted again. Past the limit an empty
				// cell adds nothing (a flood of them would only add separators).
				const whole = cell.join('');
				const text = trimLineEnd(whole, ' ');
				// The spaces trimmed (a paragraph's end inside the cell) were counted as they were read.
				kept -= whole.length - text.length;
				if (text || room()) {
					kept += 3;
					line.push(text, ' | ');
				}
				cell = [];
			} else if (tag === 'w:tr') {
				if (line[line.length - 1] === ' | ') {
					line.pop();
					kept -= 3;
				}
				endLine();
			}
		} else if (tag === 'w:tab') {
			add('\t');
		} else if (tag === 'w:br' || tag === 'w:cr') {
			add(cells ? ' ' : '\n');
		} else if (tag === 'w:tc' && !piece.empty) {
			cells++;
		}
	}
	// A cell still open at the end (a damaged file): its pieces added one by one, not spread as arguments.
	for (const piece of cell) {
		line.push(piece);
	}
	endLine();
	return { text: tidy(lines), cut };
}

/** Column number (from 0) of a cell reference: "B3" is 1. */
function column(reference: string): number {
	let n = 0;
	for (const c of /^[A-Z]{1,3}/i.exec(reference)?.[0].toUpperCase() ?? '') {
		n = n * 26 + c.charCodeAt(0) - 64;
	}
	return n - 1;
}

/** A cell's text on one line: whitespace around its line breaks made one space. */
function oneLine(text: string): string {
	return text.includes('\n') ? text.split('\n').map(part => part.trim()).filter(Boolean).join(' ') : text;
}

/** Empty cells in a row written out one by one up to this many; more are said as a count. */
const MAX_EMPTY_CELLS_SHOWN = 8;
/** Characters of a cell kept (Excel's own limit for one cell). */
const MAX_CELL_CHARS = 32_767;
/** Characters of rows read from a workbook: below the document limit, so the notes and later sheets' names fit. */
const MAX_SHEETS_CHARS = MAX_DOCUMENT_CHARS - 100_000;

/** An Excel workbook's sheets, in order: each row as its number and its cells joined with " | ". */
function excelText(zip: Zip): string {
	const relations = new Map<string, string>();
	for (const piece of xmlPieces(zip.file('xl/_rels/workbook.xml.rels')?.read().toString('utf8') ?? '')) {
		if (!('text' in piece) && piece.name === 'Relationship' && !piece.closing) {
			const id = attribute(piece.attributes, 'Id');
			const target = attribute(piece.attributes, 'Target');
			if (id && target) {
				relations.set(id, target.startsWith('/') ? target.slice(1) : `xl/${target}`);
			}
		}
	}
	// Shared strings: a rich text's runs together; its phonetic guide (<rPh>) is not part of the text.
	const shared: string[] = [];
	let string: Pieces | undefined;
	let phonetic = 0;
	let inText = false;
	for (const piece of xmlPieces(zip.file('xl/sharedStrings.xml')?.read().toString('utf8') ?? '')) {
		if ('text' in piece) {
			if (string && inText && !phonetic && !string.full) {
				string.addXml(piece.text);
			}
		} else if (piece.name === 'si') {
			if (piece.empty) {
				shared.push('');
			} else if (piece.closing) {
				shared.push(string?.text() ?? '');
				string = undefined;
			} else {
				string = new Pieces(MAX_CELL_CHARS);
			}
		} else if (piece.name === 'rPh' && !piece.empty) {
			phonetic = Math.max(0, phonetic + (piece.closing ? -1 : 1));
		} else if (piece.name === 't') {
			inText = !piece.closing && !piece.empty;
		}
	}
	const parts: string[] = [];
	let total = 0;
	for (const sheet of xmlPieces(zip.text('xl/workbook.xml'))) {
		if ('text' in sheet || sheet.name !== 'sheet' || sheet.closing) {
			continue;
		}
		const name = attribute(sheet.attributes, 'name') ?? 'Sheet';
		const target = relations.get(attribute(sheet.attributes, 'r:id') ?? '');
		const entry = target && zip.file(target);
		if (!entry) {
			continue;
		}
		const state = attribute(sheet.attributes, 'state');
		const lines = [`Sheet: ${name}${state && state !== 'visible' ? ' (hidden)' : ''}`];
		total += lines[0].length + 2;
		let rows = 0;
		let more = 0;
		let row: { readonly number: string | undefined; readonly cells: { readonly at: number; readonly text: string }[] } | undefined;
		let cell: { readonly at: number; readonly type: string | undefined; value: Pieces | undefined; readonly inline: Pieces } | undefined;
		let next = 0;
		let inValue = false;
		let inInline = false;
		const endCell = () => {
			if (row && cell) {
				const value = cell.value?.text();
				const text = cell.type === 's' ? shared[Number(value)] ?? ''
					: cell.type === 'inlineStr' ? cell.inline.text()
						: cell.type === 'b' ? (value === '1' ? 'TRUE' : value === '0' ? 'FALSE' : '')
							: value ?? '';
				if (text && cell.at >= 0 && cell.at < 16_384) {
					row.cells.push({ at: cell.at, text: oneLine(text) });
				}
			}
			cell = undefined;
			inValue = inInline = false;
		};
		const endRow = () => {
			endCell();
			if (row?.cells.length) {
				if (rows >= MAX_SHEET_ROWS || total > MAX_SHEETS_CHARS) {
					more++;
				} else {
					// Cells in column order (a later one in the same column wins), gaps kept short.
					const cells = [...row.cells].sort((a, b) => a.at - b.at).filter((c, i, all) => all[i + 1]?.at !== c.at);
					const shown: string[] = [];
					let at = 0;
					for (const c of cells) {
						const gap = c.at - at;
						if (gap > MAX_EMPTY_CELLS_SHOWN) {
							shown.push(`(${gap.toLocaleString('en-US')} empty cells)`);
						} else {
							for (let i = 0; i < gap; i++) {
								shown.push('');
							}
						}
						shown.push(c.text);
						at = c.at + 1;
					}
					const line = `${row.number ?? rows + 1}: ${shown.join(' | ')}`;
					if (total + line.length + 1 > MAX_SHEETS_CHARS) {
						// Over the limit for sheets: this row and the rest are counted, with room left to say so.
						total = MAX_SHEETS_CHARS + 1;
						more++;
					} else {
						rows++;
						total += line.length + 1;
						lines.push(line);
					}
				}
			}
			row = undefined;
			full = rows >= MAX_SHEET_ROWS || total > MAX_SHEETS_CHARS;
		};
		// Past the limit, rows are only counted (one with any text in a value): no cells are laid out.
		let full = false;
		let rowHasText = false;
		for (const piece of xmlPieces(entry.read().toString('utf8'))) {
			if (full) {
				if ('text' in piece) {
					rowHasText ||= (inValue || inInline) && !!piece.text.trim();
				} else if (piece.name === 'row') {
					more += rowHasText ? 1 : 0;
					rowHasText = inValue = inInline = false;
				} else if (piece.name === 'v') {
					inValue = !piece.closing && !piece.empty;
				} else if (piece.name === 't') {
					inInline = !piece.closing && !piece.empty;
				}
				continue;
			}
			if ('text' in piece) {
				if (cell && inValue) {
					(cell.value ??= new Pieces(MAX_CELL_CHARS)).addXml(piece.text);
				} else if (cell && inInline && !cell.inline.full) {
					cell.inline.addXml(piece.text);
				}
				continue;
			}
			if (piece.name === 'row') {
				if (piece.closing || piece.empty) {
					endRow();
				} else {
					endRow();
					row = { number: attribute(piece.attributes, 'r'), cells: [] };
					next = 0;
				}
			} else if (piece.name === 'c' && row) {
				if (piece.closing) {
					endCell();
				} else {
					endCell();
					const reference = attribute(piece.attributes, 'r');
					const at = reference ? column(reference) : next;
					next = at + 1;
					cell = { at, type: attribute(piece.attributes, 't'), value: undefined, inline: new Pieces(MAX_CELL_CHARS) };
					if (piece.empty) {
						endCell();
					}
				}
			} else if (piece.name === 'v' && cell) {
				inValue = !piece.closing && !piece.empty;
			} else if (piece.name === 't' && cell) {
				inInline = !piece.closing && !piece.empty;
			}
		}
		endRow();
		more += full && rowHasText ? 1 : 0;
		if (more) {
			lines.push(`… (${more.toLocaleString('en-US')} more rows not read)`);
		}
		parts.push(lines.join('\n'));
	}
	return parts.join('\n\n');
}

/** A PowerPoint deck's slides in order, each its text a paragraph a line. */
function slidesText(zip: Zip): Read {
	const slides = zip.entries
		.map(e => ({ e, n: Number(/^ppt\/slides\/slide(\d+)\.xml$/.exec(e.name)?.[1]) }))
		.filter(s => s.n > 0)
		.sort((a, b) => a.n - b.n);
	// Characters kept across the deck: past the document limit nothing more is kept (it would be cut anyway).
	let kept = 0;
	let cut = false;
	const parts: string[] = [];
	for (const { e, n } of slides) {
		if (cut || kept > MAX_DOCUMENT_CHARS) {
			cut = true;
			break;
		}
		const lines: string[] = [];
		let line: string[] = [];
		let inText = false;
		const add = (text: string) => {
			if (!cut && kept <= MAX_DOCUMENT_CHARS) {
				kept += text.length;
				line.push(text);
			} else if (text) {
				cut = true;
			}
		};
		for (const piece of xmlPieces(e.read().toString('utf8'))) {
			if ('text' in piece) {
				if (inText) {
					if (!cut && kept <= MAX_DOCUMENT_CHARS) {
						const { text, left } = decodeWithin(piece.text, MAX_DOCUMENT_CHARS - kept);
						add(text);
						cut ||= left;
					} else {
						cut = true;
					}
				}
			} else if (piece.qualified === 'a:t') {
				inText = !piece.closing && !piece.empty;
			} else if (piece.qualified === 'a:br' && !piece.closing) {
				add(' ');
			} else if (piece.qualified === 'a:p' && piece.closing) {
				if (line.length || !cut && kept <= MAX_DOCUMENT_CHARS) {
					kept++;
					lines.push(line.join(''));
				}
				line = [];
			}
		}
		lines.push(line.join(''));
		parts.push(`Slide ${n}:\n${tidy(lines)}`);
	}
	return { text: parts.join('\n\n'), cut };
}

/** A ZIP file's list of names and sizes, then the text of its text files (each up to a limit). */
function zipText(zip: Zip): string {
	const names = zip.entries.slice(0, MAX_ZIP_NAMES).map(e => `${shownName(e.name)}${e.name.endsWith('/') ? '' : ` (${e.size.toLocaleString('en-US')} byte${e.size === 1 ? '' : 's'})`}`);
	const lines = [`Files in it (${zip.entries.length}):`, ...names];
	if (zip.entries.length > names.length) {
		lines.push(`… and ${zip.entries.length - names.length} more`);
	}
	let room = MAX_ZIP_TEXT;
	const left: string[] = [];
	for (const entry of zip.entries) {
		if (entry.name.endsWith('/') || !entry.size) {
			continue;
		}
		if (zip.stoppedBecause && TEXT_EXTENSIONS.has(path.extname(entry.name).toLowerCase()) && entry.size <= room) {
			// Said once, not once for each file left.
			lines.push('', `--- The rest of its files were not unzipped: ${zip.stoppedBecause}`);
			break;
		}
		if (!TEXT_EXTENSIONS.has(path.extname(entry.name).toLowerCase()) || entry.size > room) {
			if (TEXT_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
				left.push(shownName(entry.name));
			}
			continue;
		}
		let text: string;
		try {
			const data = entry.read();
			if (data.includes(0)) {
				continue;
			}
			text = data.toString('utf8');
		} catch (err) {
			lines.push('', `--- ${shownName(entry.name)}: not read (${message(err)})`);
			continue;
		}
		// The size written for it may lie: its real text is held to the limit.
		if (text.length > room) {
			left.push(shownName(entry.name));
			continue;
		}
		room -= text.length;
		lines.push('', `--- ${shownName(entry.name)} ---`, text);
	}
	if (left.length) {
		lines.push('', `(Not read, over the ${MAX_ZIP_TEXT.toLocaleString('en-US')}-character limit: ${left.slice(0, 20).join(', ')}${left.length > 20 ? ` and ${left.length - 20} more` : ''})`);
	}
	return lines.join('\n');
}

/** A name from an archive as shown: control characters (which could break the text it is in) as "?". */
function shownName(name: string): string {
	return name.replace(/[\u0000-\u001f\u007f]/g, '?');
}

/** File extensions read as text inside a ZIP file or a folder. */
export const TEXT_EXTENSIONS = new Set([
	'.txt', '.md', '.markdown', '.rst', '.csv', '.tsv', '.json', '.jsonc', '.xml', '.yaml', '.yml', '.toml', '.ini', '.cfg', '.conf', '.env', '.properties',
	'.html', '.htm', '.css', '.scss', '.less', '.js', '.mjs', '.cjs', '.jsx', '.ts', '.mts', '.cts', '.tsx', '.vue', '.svelte',
	'.cs', '.csproj', '.sln', '.razor', '.cshtml', '.vb', '.fs', '.java', '.kt', '.kts', '.scala', '.go', '.rs', '.c', '.h', '.cc', '.cpp', '.hpp', '.m', '.swift',
	'.py', '.rb', '.php', '.pl', '.lua', '.r', '.dart', '.sql', '.sh', '.bash', '.ps1', '.psm1', '.bat', '.cmd', '.gradle', '.dockerfile', '.tf', '.graphql', '.proto', '.log',
]);

/** The part of pdf.js that is used: a document's pages and their text. */
interface PdfJs {
	readonly GlobalWorkerOptions: { workerSrc: string };
	getDocument(options: object): { readonly promise: Promise<PdfDocument>; destroy(): Promise<void> };
}
interface PdfDocument {
	readonly numPages: number;
	getPage(n: number): Promise<{ getTextContent(): Promise<{ readonly items: readonly (object | { readonly str: string; readonly hasEOL?: boolean })[] }> }>;
}

/**
 * Reads PDFs with pdf.js from `directory` (pdf.min.mjs, pdf.worker.min.mjs, cmaps/, standard_fonts/,
 * copied next to the bundle at build time). It is loaded on the first PDF.
 */
export function pdfReader(directory: string): PdfReader {
	let loaded: Promise<PdfJs> | undefined;
	const load = () => loaded ??= (async () => {
		// pdf.js is an ES module: Node loads it by its file URL (esbuild leaves an import() of a variable as it is).
		const pdfjs = await import(pathToFileURL(path.join(directory, 'pdf.min.mjs')).href) as PdfJs;
		pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(path.join(directory, 'pdf.worker.min.mjs')).href;
		return pdfjs;
	})();
	return async (data, cancel) => {
		let pdfjs: PdfJs;
		try {
			pdfjs = await load();
		} catch (err) {
			loaded = undefined;
			return { skipped: `could not be read: the PDF reader did not load (${message(err)})` };
		}
		let task: ReturnType<PdfJs['getDocument']> | undefined;
		try {
			task = pdfjs.getDocument({
				// A plain Uint8Array (pdf.js refuses a Buffer), copied: pdf.js takes over the one it is given.
				data: new Uint8Array(data),
				// In Node, pdf.js reads these with fs.readFile(folder + name): folders as paths ending in "/" (a file:// URL is not found).
				cMapUrl: path.join(directory, 'cmaps') + '/',
				cMapPacked: true,
				standardFontDataUrl: path.join(directory, 'standard_fonts') + '/',
				isEvalSupported: false,
				verbosity: 0,
			});
			const doc = await task.promise;
			const pages: string[] = [];
			let length = 0;
			const last = Math.min(doc.numPages, MAX_PDF_PAGES);
			for (let n = 1; n <= last && length < MAX_DOCUMENT_CHARS; n++) {
				if (cancel?.isCancellationRequested) {
					return { skipped: 'was not read: the request was cancelled' };
				}
				const content = await (await doc.getPage(n)).getTextContent();
				const text = content.items.map(item => 'str' in item ? item.str + (item.hasEOL ? '\n' : '') : '').join('');
				pages.push(`--- Page ${n} ---\n${tidy(text.split('\n'))}`);
				length += text.length;
			}
			const text = pages.join('\n\n');
			if (!pages.some(p => p.replace(/^--- Page \d+ ---/, '').trim())) {
				return { skipped: 'has no text to read: its pages are probably scanned images (attach them as images to have them read)' };
			}
			const read = pages.length;
			return read < doc.numPages
				? { text: text.slice(0, MAX_DOCUMENT_CHARS), kind: 'PDF', note: `only its first ${read} of ${doc.numPages} pages were read` }
				: { text: text.slice(0, MAX_DOCUMENT_CHARS), kind: 'PDF' };
		} catch (err) {
			const name = err instanceof Error ? err.name : '';
			return { skipped: name === 'PasswordException' ? 'is protected by a password' : `could not be read as a PDF (${message(err)})` };
		} finally {
			await task?.destroy();
		}
	};
}

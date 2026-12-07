import os
import sys
p = os.path.join(sys.argv[1], 'attachments.ts')
s = open(p, encoding='utf-8').read()


def sub(a, b):
    global s
    assert s.count(a) == 1, (s.count(a), a[:140])
    s = s.replace(a, b)


# C18, C19: raw XML text decoded up to a room counted in decoded characters, in chunks that never split an entity.
sub("""/**
 * At most `room` characters of a text read from XML, before its entities are replaced (they only make it
 * shorter): a single huge run is not decoded whole.
 */
function within(text: string, room: number): string {
	return text.length <= room ? text : text.slice(0, Math.max(0, room));
}""", """/**
 * XML text with its entities replaced, up to `room` characters of the result, and whether some of it was left.
 * It is decoded in chunks of about the room left, each ending before an entity it would split, so a huge run
 * costs about what is kept, and a run of entities fills the room as the same text written plainly would.
 */
function decodeWithin(raw: string, room: number): { readonly text: string; readonly left: boolean } {
	const parts: string[] = [];
	let length = 0;
	let at = 0;
	while (at < raw.length && length < room) {
		let end = Math.min(raw.length, at + Math.max(room - length, MIN_DECODE_CHUNK));
		// An entity is at most 10 characters ("&#x10FFFF;"): one cut by the chunk's end is left for the next chunk.
		const amp = raw.lastIndexOf('&', end - 1);
		if (end < raw.length && amp > at && end - amp < MAX_ENTITY_LENGTH && !raw.slice(amp, end).includes(';')) {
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
const MAX_ENTITY_LENGTH = 10;""")

# Pieces: decoded as they come, and once some of a value was left nothing later is added (no gap).
sub("""	/** Characters that can still be added. */
	get room(): number {
		return Math.max(0, this.limit - this.length);
	}

	get full(): boolean {
		return this.length >= this.limit;
	}

	add(text: string): void {
		if (!this.full) {
			this.parts.push(text);
			this.length += text.length;
		}
	}""", """	private stopped = false;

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
	}""")
sub("""				string.add(xmlText(within(piece.text, string.room)));""", """				string.addXml(piece.text);""")
sub("""					(cell.value ??= new Pieces(MAX_CELL_CHARS)).add(piece.text);""", """					(cell.value ??= new Pieces(MAX_CELL_CHARS)).addXml(piece.text);""")
sub("""					cell.inline.add(xmlText(within(piece.text, cell.inline.room)));""", """					cell.inline.addXml(piece.text);""")
sub("""							: value !== undefined ? xmlText(value) : '';""", """							: value ?? '';""")

# Word and slides: the room left, in decoded characters.
for _ in range(2):
    a = s.index('const part = within(piece.text, MAX_DOCUMENT_CHARS + 1 - kept);')
    line_start = s.rindex('\n', 0, a) + 1
    indent = s[line_start:a]
    old = (indent + 'const part = within(piece.text, MAX_DOCUMENT_CHARS + 1 - kept);\n'
           + indent + 'add(xmlText(part));\n'
           + indent + 'cut ||= part.length < piece.text.length;')
    assert s.count(old) >= 1, old
    new = (indent + 'const { text, left } = decodeWithin(piece.text, MAX_DOCUMENT_CHARS - kept);\n'
           + indent + 'add(text);\n'
           + indent + 'cut ||= left;')
    s = s.replace(old, new, 1)

# A document whose kept start is only blanks says so, not "no text".
sub("""		if (!text.trim()) {
			return { skipped: `has no text in it` };
		}""", """		if (!text.trim()) {
			return { skipped: read.cut ? `has no text in its first ${MAX_DOCUMENT_CHARS.toLocaleString('en-US')} characters (the rest was not read)` : `has no text in it` };
		}""")
open(p, 'w', encoding='utf-8').write(s)
print('patched')

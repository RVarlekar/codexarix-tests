import sys
p = sys.argv[1]
s = open(p, encoding='utf-8').read()


def sub(a, b):
    global s
    assert s.count(a) == 1, (s.count(a), a[:120])
    s = s.replace(a, b)


sub(r"""	// C4: a stored entry that lies about its size""", r"""	// attach-limits challenge round 2, C20: an entity longer than 10 characters (leading zeros) is never split.
	const emoji12 = '&#x0001F600;';
	const long26 = '&#x' + '0'.repeat(20) + '41;';
	const fragments = [];
	for (let k = 0; k < 30; k++) {
		const w = await documentText('e.docx', word2(`<w:p><w:r><w:t>${'x'.repeat(2_000_000 - k)}${emoji12.repeat(4)}${long26.repeat(4)}</w:t></w:r></w:p>`), readPdf);
		if (/&#|[0-9a-f];/i.test((w.text ?? '').slice(-40))) {
			fragments.push(['word', k, (w.text ?? '').slice(-20)]);
		}
		const c = await documentText('e.xlsx', book('<row r="1"><c r="A1" t="s"><v>0</v></c></row>', `<sst><si><t>${'y'.repeat(32_767 - k)}${long26.repeat(4)}</t></si></sst>`), readPdf);
		if (/&#|[0-9a-f];/i.test((c.text ?? '').slice(-40))) {
			fragments.push(['cell', k, (c.text ?? '').slice(-20)]);
		}
	}
	// Review N1: an entity longer than the smallest chunk (64), starting where a chunk starts near the cut.
	const long100 = '&#x' + '0'.repeat(95) + '41;';
	for (let k = 0; k < 30; k++) {
		const w = await documentText('e100.docx', word2(`<w:p><w:r><w:t>${'x'.repeat(1_999_970 + k)}${long100.repeat(40)}</w:t></w:r></w:p>`), readPdf);
		if (/0{4}|&#/.test((w.text ?? '').slice(-40))) {
			fragments.push(['word100', k, (w.text ?? '').slice(-20)]);
		}
	}
	check('challenge C20: entities with leading zeros at the cut are kept whole or left whole, never split (30 offsets, Word and a cell)', fragments.length === 0, JSON.stringify(fragments.slice(0, 5)));
	const longRun = await timed('60,000 entities of 996 characters in one run', 'long.docx', word2(`<w:p><w:r><w:t>${('&#x' + '0'.repeat(990) + '41;').repeat(60_000)}</w:t></w:r></w:p>`));
	check('challenge C20: one run of 60,000 very long entities decodes to 60,000 characters, no fragments, no note', longRun.r.text === 'A'.repeat(60_000) && !longRun.r.note && longRun.ms < 3000, JSON.stringify({ ms: longRun.ms, length: longRun.r.text?.length, note: longRun.r.note, bad: (longRun.r.text ?? '').replace(/A/g, '').slice(0, 40) }));

	// C4: a stored entry that lies about its size""")
open(p, 'w', encoding='utf-8').write(s)
print('tests added')

import sys
p = sys.argv[1]
s = open(p, encoding='utf-8').read()


def sub(a, b):
    global s
    assert s.count(a) == 1, (s.count(a), a[:120])
    s = s.replace(a, b)


sub(r"""	// C4: a stored entry that lies about its size""", r"""	// attach-limits challenge: C18 cells cut by their decoded length, never mid-entity, no gap; C19 Word and slides the same.
	const tds = Array.from({ length: 2500 }, (_, i) => `&lt;td&gt;${String(i).padStart(4, '0')}`).join('');
	const richBook = book('<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>'
		+ `<row r="2"><c r="A2" t="inlineStr"><is><r><t>${tds}</t></r><r><t>TAIL</t></r></is></c><c r="B2" t="str"><v>${tds}</v></c></row>`,
		`<sst><si><r><t>${tds}</t></r><r><t>TAIL</t></r></si><si><r><t>${'&amp;'.repeat(8000)}</t></r><r><t>TAIL</t></r></si><si><r><t>${'&amp;'.repeat(40_000)}</t></r><r><t>TAIL</t></r></si></sst>`);
	const rich = await documentText('rich.xlsx', richBook, readPdf);
	const richCells = (rich.text ?? '').split('\n').slice(1).map(line => line.replace(/^\d+: /, '').split(' | '));
	const html = tds.replace(/&lt;/g, '<').replace(/&gt;/g, '>');
	check('challenge C18: a cell of 20,000 characters written with entities is read whole, its next run after it', richCells[0]?.[0] === html + 'TAIL' && richCells[1]?.[0] === html + 'TAIL' && richCells[1]?.[1] === html, JSON.stringify(richCells.map(r => r.map(c => [c.length, c.slice(-12)]))));
	check('challenge C18: 8,000 "&amp;" then a run is read whole; a cell over 32,767 stops there, with no half entity and no later run after a gap', richCells[0]?.[1] === '&'.repeat(8000) + 'TAIL' && richCells[0]?.[2] === '&'.repeat(32_767), JSON.stringify(richCells.map(r => r.map(c => [c.length, c.slice(-12)]))));
	const entityParagraph = await documentText('ep.docx', word2(`<w:p><w:r><w:t>${'&amp;'.repeat(400_000)}${'x'.repeat(1_100_000)}</w:t></w:r></w:p><w:p><w:r><w:t>THE END</w:t></w:r></w:p>`), readPdf);
	check('challenge C19: 1.5M characters written with entities (3.1M in the file) are read whole, with no note', /THE END$/.test(entityParagraph.text ?? '') && !entityParagraph.note && entityParagraph.text.length === 1_500_008, JSON.stringify({ length: entityParagraph.text?.length, note: entityParagraph.note }));
	const exact = await documentText('exact.docx', word2(`<w:p><w:r><w:t>${'x'.repeat(1_999_998)}&amp;&lt;</w:t></w:r></w:p>`), readPdf);
	check('challenge C19: text of exactly the limit ending in entities is read whole and decoded', (exact.text ?? '').endsWith('xx&<') && exact.text.length === 2_000_000 && !exact.note, JSON.stringify({ length: exact.text?.length, note: exact.note, tail: (exact.text ?? '').slice(-6) }));
	const entityCut = await documentText('ec.docx', word2(`<w:p><w:r><w:t>${'&amp;&#x41;'.repeat(5_500_000)}</w:t></w:r></w:p>`), readPdf);
	check('challenge C19: a run of entities past the limit keeps 2,000,000 decoded characters, no half entity, with the note', entityCut.text?.length === 2_000_000 && /^(?:&A)+$/.test(entityCut.text) && /only its first/.test(entityCut.note ?? ''), JSON.stringify({ length: entityCut.text?.length, note: entityCut.note, tail: (entityCut.text ?? '').slice(-6) }));
	const entitySlides = await documentText('es.pptx', makeZip([['ppt/slides/slide1.xml', `<a:p><a:r><a:t>${'&amp;'.repeat(400_000)}${'x'.repeat(1_100_000)}</a:t></a:r></a:p>`], ['ppt/slides/slide2.xml', '<a:p><a:r><a:t>two</a:t></a:r></a:p>']]), readPdf);
	check('challenge C19: a slide written with entities under the limit is read whole, the next slide too', /Slide 2:\ntwo$/.test(entitySlides.text ?? '') && !entitySlides.note, JSON.stringify({ length: entitySlides.text?.length, note: entitySlides.note }));
	const blanks = await documentText('blank.docx', word2(`<w:p><w:r><w:t xml:space="preserve">${' '.repeat(10_000_000)}x</w:t></w:r></w:p>`), readPdf);
	check('challenge C19: a start of only blanks past the limit says so, not "no text"', /has no text in its first 2,000,000 characters \(the rest was not read\)/.test(blanks.skipped ?? ''), JSON.stringify(blanks));

	// C4: a stored entry that lies about its size""")
open(p, 'w', encoding='utf-8').write(s)
print('tests added')

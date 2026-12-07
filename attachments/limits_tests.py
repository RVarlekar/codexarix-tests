import sys
p = sys.argv[1]
s = open(p, encoding='utf-8').read()


def sub(a, b):
    global s
    assert s.count(a) == 1, (s.count(a), a[:120])
    s = s.replace(a, b)


sub(r"""	// C4: a stored entry that lies about its size""", r"""	// Challenge round 4: C16 the limit counts what is kept; C17 a huge text run is cut before it is decoded.
	const paragraphs = n => Array.from({ length: n }, () => `<w:p><w:r><w:t>${hundred}</w:t></w:r></w:p>`).join('');
	const twoCells = n => `<w:tbl>${Array.from({ length: n }, () => `<w:tr><w:tc><w:p><w:r><w:t>${'x'.repeat(50)}</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>${'y'.repeat(50)}</w:t></w:r></w:p></w:tc></w:tr>`).join('')}</w:tbl>`;
	const nearLimit = await documentText('near.docx', word2(paragraphs(10_000) + twoCells(9_300) + '<w:p><w:r><w:t>THE END</w:t></w:r></w:p>'), readPdf);
	check('challenge C16: a document just under the limit (paragraphs then a table) is read whole, with no note', /THE END$/.test(nearLimit.text ?? '') && !nearLimit.note, JSON.stringify({ length: nearLimit.text?.length, note: nearLimit.note, tail: (nearLimit.text ?? '').slice(-30) }));
	const spaceRuns = await documentText('spaces.docx', word2(Array.from({ length: 15_000 }, () => `<w:p><w:r><w:t xml:space="preserve">${' '.repeat(100)}</w:t></w:r></w:p>`).join('') + paragraphs(6_000) + '<w:p><w:r><w:t>THE END</w:t></w:r></w:p>'), readPdf);
	check('challenge C16: paragraphs of only spaces do not use up the limit', /THE END$/.test(spaceRuns.text ?? '') && !spaceRuns.note, JSON.stringify({ length: spaceRuns.text?.length, note: spaceRuns.note }));
	const tinyTables = await documentText('tiny.docx', word2('<w:tbl><w:tr><w:tc><w:p><w:r><w:t>x</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'.repeat(400_000) + '<w:p><w:r><w:t>THE END</w:t></w:r></w:p>'), readPdf);
	check('challenge C16: many one-letter tables are counted as what they keep', /THE END$/.test(tinyTables.text ?? '') && !tinyTables.note, JSON.stringify({ length: tinyTables.text?.length, note: tinyTables.note }));
	const dense = await timed('60 MB of entities in one run', 'dense.docx', word2('<w:p><w:r><w:t>' + '&amp;&#x41;'.repeat(5_500_000) + '</w:t></w:r></w:p>'));
	check('challenge C17: one huge run of entities is cut before it is decoded (under 1 s; it took about 3 s and 1.7 GB), with the note', dense.ms < 1000 && /only its first/.test(dense.r.note ?? '') && dense.r.text.startsWith('&A&A'), JSON.stringify({ ms: dense.ms, length: dense.r.text?.length, note: dense.r.note }));
	const denseSlide = await timed('60 MB of entities in a slide', 'dense.pptx', makeZip([['ppt/slides/slide1.xml', '<a:p><a:r><a:t>' + '&amp;&#x41;'.repeat(5_500_000) + '</a:t></a:r></a:p>']]));
	check('challenge C17: the same in a slide', denseSlide.ms < 1000 && /only its first/.test(denseSlide.r.note ?? ''), JSON.stringify({ ms: denseSlide.ms, note: denseSlide.r.note }));
	const cutStays = await documentText('gap.docx', word2(`<w:p><w:r><w:t>${'a'.repeat(1_999_990)}</w:t><w:t>${'b'.repeat(100)}</w:t></w:r></w:p><w:p><w:r><w:t>LATER</w:t></w:r></w:p>`), readPdf);
	check('challenge C16: once text is left, nothing later is kept (what is kept is one unbroken start)', !/LATER/.test(cutStays.text ?? '') && /only its first/.test(cutStays.note ?? ''), JSON.stringify({ length: cutStays.text?.length, note: cutStays.note, tail: (cutStays.text ?? '').slice(-20) }));

	// C4: a stored entry that lies about its size""")
open(p, 'w', encoding='utf-8').write(s)
print('tests added')

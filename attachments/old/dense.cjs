const path = require('path'); const zlib = require('zlib');
const src = require('fs').readFileSync(path.join(__dirname, '..', 'attachments_test.cjs'), 'utf8');
const makeZip = eval('(' + src.slice(src.indexOf('function makeZip'), src.indexOf('\nconst W =')) + ')');
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const data = makeZip([['word/document.xml', `<?xml version="1.0"?><w:document ${W}><w:body><w:p><w:r><w:t>` + '&amp;&#x41;'.repeat(5_500_000) + '</w:t></w:r></w:p></w:body></w:document>']]);
const { documentText, pdfReader } = require(path.join(__dirname, '..', 'dist', process.argv[2]));
(async () => {
	const before = process.resourceUsage().maxRSS; const t0 = Date.now();
	const r = await documentText('d.docx', data, pdfReader('x'));
	console.log(process.argv[2], 'ms', Date.now() - t0, 'peak +MB', Math.round((process.resourceUsage().maxRSS - before) / 1024), r.note);
})();

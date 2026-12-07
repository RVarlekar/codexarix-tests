'use strict';
// A minimal PDF with one or more pages of Helvetica text, built by hand (offsets computed).
function makePdf(pages, options = {}) {
	const objects = [];
	const add = body => { objects.push(body); return objects.length; };
	const catalog = add(null);
	const pagesId = add(null);
	const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
	const kids = [];
	for (const lines of pages) {
		const ops = ['BT', '/F1 12 Tf', '72 720 Td', '14 TL'];
		for (const line of lines) {
			ops.push(`(${line.replace(/[\\()]/g, c => '\\' + c)}) Tj`, 'T*');
		}
		ops.push('ET');
		const stream = ops.join('\n');
		const content = add(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`);
		kids.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${content} 0 R >>`));
	}
	objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
	objects[pagesId - 1] = `<< /Type /Pages /Kids [${kids.map(k => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
	let out = '%PDF-1.4\n';
	const offsets = [];
	objects.forEach((body, i) => { offsets.push(Buffer.byteLength(out)); out += `${i + 1} 0 obj\n${body}\nendobj\n`; });
	const xref = Buffer.byteLength(out);
	out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
	out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R${options.encrypt ? ' /Encrypt 99 0 R' : ''} >>\nstartxref\n${xref}\n%%EOF\n`;
	return Buffer.from(out, 'latin1');
}
module.exports = { makePdf };

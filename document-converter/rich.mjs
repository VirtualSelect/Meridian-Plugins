// Only saved Tiptap data is accepted here. Never fetch URLs from a document.
export async function noteExport(note) {
  const doc = JSON.parse(note.richText);
  if (doc?.type !== 'doc') throw Error('笔记结构不完整');
  const images = new Map();
  const children = (n) => n.content || [];
  async function visit(n, depth = 0) {
    if (depth > 60) throw Error('笔记嵌套过深');
    const parts = [];
    for (const item of children(n)) parts.push(await visit(item, depth + 1));
    switch (n.type) {
      case 'text': {
        let text = n.text;
        for (const mark of n.marks || []) {
          if (mark.type === 'bold') text = '**' + text + '**';
          if (mark.type === 'italic') text = '*' + text + '*';
          if (mark.type === 'code') text = '`' + text + '`';
        }
        return text;
      }
      case 'hardBreak':
        return '\n';
      case 'heading':
        return '#'.repeat(Math.min(6, Math.max(1, n.attrs?.level || 1))) + ' ' + parts.join('');
      case 'codeBlock':
        return '```\n' + parts.join('') + '\n```';
      case 'blockquote':
        return '> ' + parts.join('\n> ');
      case 'bulletList':
      case 'orderedList':
        return parts.map((part, i) => (n.type === 'orderedList' ? i + 1 + '. ' : '- ') + part).join('\n');
      case 'tableRow':
        return '| ' + parts.map((p) => p.replaceAll('|', '\\|').replaceAll('\n', ' ')).join(' | ') + ' |';
      case 'table': {
        if (parts.length)
          parts.splice(
            1,
            0,
            '| ' +
              children(n.content[0])
                .map(() => '---')
                .join(' | ') +
              ' |',
          );
        return parts.join('\n');
      }
      case 'image': {
        const input = n.attrs?.src?.match(/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+=*)$/);
        if (!input) throw Error('不加载外部图片');
        const raw = Uint8Array.from(atob(input[2]), (c) => c.charCodeAt(0));
        const image = await createImageBitmap(new Blob([raw], { type: 'image/' + input[1] }));
        try {
          const { width, height } = image;
          if (!width || !height || width * height > 24000000) throw Error('笔记图片过大');
          let bytes = raw;
          if (input[1] === 'webp') {
            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;
            canvas.getContext('2d').drawImage(image, 0, 0);
            const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
            bytes = new Uint8Array(await blob.arrayBuffer());
          }
          const id = images.size + 1;
          const name = 'media/image' + id + (input[1] === 'jpeg' ? '.jpg' : '.png');
          const key = '![图片 ' + id + '](' + name + ')';
          images.set(key, { bytes, width, height, name, id });
          return key;
        } finally {
          image.close();
        }
      }
      default:
        return parts.join(n.type === 'paragraph' ? '' : '\n');
    }
  }
  return { text: (note.title ? '# ' + note.title + '\n\n' : '') + (await visit(doc)), images };
}

export function drawing({ id, width, height, fullPage, figure }, inline = false) {
  const floating = fullPage && !inline;
  // PDF coordinates are points. Inline note pictures use CSS pixels instead.
  const unit = fullPage
    ? 12700 * (inline && !figure ? Math.min(1 - 4 / height, 1 - 1 / width) : 1)
    : 9525 * Math.min(1, 600 / width, 850 / height);
  const extent = 'cx="' + Math.round(width * unit) + '" cy="' + Math.round(height * unit) + '"';
  const position = floating
    ? '<wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="0" behindDoc="1" locked="0" layoutInCell="1" allowOverlap="1">' +
      '<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="page"><wp:posOffset>0</wp:posOffset></wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>0</wp:posOffset></wp:positionV>'
    : '<wp:inline distT="0" distB="0" distL="0" distR="0">';
  return (
    (fullPage ? '' : '<w:p>') +
    (inline ? '<w:r><w:rPr><w:sz w:val="2"/></w:rPr>' : '<w:r>') +
    '<w:drawing>' +
    position +
    '<wp:extent ' +
    extent +
    '/>' +
    (floating ? '<wp:wrapNone/>' : '') +
    '<wp:docPr id="' +
    id +
    '" name="image' +
    id +
    '"/>' +
    '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
    '<pic:pic><pic:nvPicPr><pic:cNvPr id="' +
    id +
    '" name="image' +
    id +
    '"/><pic:cNvPicPr/></pic:nvPicPr>' +
    '<pic:blipFill><a:blip r:embed="img' +
    id +
    '"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
    '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext ' +
    extent +
    '/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>' +
    '</pic:pic></a:graphicData></a:graphic>' +
    (floating ? '</wp:anchor>' : '</wp:inline>') +
    '</w:drawing></w:r>' +
    (fullPage ? '' : '</w:p>')
  );
}

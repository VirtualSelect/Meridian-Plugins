import { drawing } from './rich.mjs';

const twips = (n) => Math.round(n * 20);
function section({ width, height }) {
  return (
    '<w:sectPr><w:type w:val="nextPage"/><w:pgSz w:w="' +
    twips(width) +
    '" w:h="' +
    twips(height) +
    '" w:orient="' +
    (width > height ? 'landscape' : 'portrait') +
    '"/>' +
    '<w:pgMar w:top="0" w:right="0" w:bottom="0" w:left="0" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr>'
  );
}
function textRun(run, xml) {
  const { size, text, bold, italic, family, color } = run;
  const half = Math.min(1638, Math.max(2, Math.round(size * 2)));
  return (
    '<w:r><w:rPr><w:rFonts w:ascii="' +
    family +
    '" w:hAnsi="' +
    family +
    '" w:eastAsia="Microsoft YaHei"/>' +
    (bold ? '<w:b/><w:bCs/>' : '') +
    (italic ? '<w:i/><w:iCs/>' : '') +
    '<w:color w:val="' +
    color +
    '"/><w:sz w:val="' +
    half +
    '"/><w:szCs w:val="' +
    half +
    '"/>' +
    '<w:lang w:val="en-US" w:eastAsia="zh-CN"/></w:rPr><w:t xml:space="preserve">' +
    xml(text) +
    '</w:t></w:r>'
  );
}
function paragraph(line, before, height, xml) {
  const stops = line.cells
    .slice(1)
    .map((c) => '<w:tab w:val="left" w:pos="' + twips(c.x) + '"/>')
    .join('');
  return (
    '<w:p><w:pPr><w:widowControl w:val="0"/>' +
    (stops ? '<w:tabs>' + stops + '</w:tabs>' : '') +
    '<w:autoSpaceDE w:val="0"/><w:autoSpaceDN w:val="0"/><w:snapToGrid w:val="0"/>' +
    '<w:spacing w:before="' +
    before +
    '" w:after="0" w:line="' +
    height +
    '" w:lineRule="exact"/>' +
    '<w:ind w:left="' +
    Math.max(0, twips(line.cells[0].x)) +
    '"/></w:pPr>' +
    line.cells.map((c) => c.runs.map((r) => textRun(r, xml)).join('')).join('<w:r><w:tab/></w:r>') +
    '</w:p>'
  );
}

// Preserve PDF geometry using fixed columns and explicit heights. Empty
// cells still get a paragraph so the editor retains the full column grid.
function wordTable(grid, xml) {
  const { xs, ys, cells, color } = grid;
  const widths = xs.slice(1).map((x, i) => twips(x) - twips(xs[i]));
  const border = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
    .map((edge) => '<w:' + edge + ' w:val="single" w:sz="6" w:color="' + color + '"/>')
    .join('');
  const margins = ['top', 'left', 'bottom', 'right']
    .map((edge) => '<w:' + edge + ' w:w="0" w:type="dxa"/>')
    .join('');
  const properties =
    '<w:tblPr><w:tblW w:w="' +
    (twips(xs.at(-1)) - twips(xs[0])) +
    '" w:type="dxa"/>' +
    '<w:tblInd w:w="' +
    twips(xs[0]) +
    '" w:type="dxa"/><w:tblBorders>' +
    border +
    '</w:tblBorders>' +
    '<w:tblLayout w:type="fixed"/><w:tblCellMar>' +
    margins +
    '</w:tblCellMar></w:tblPr>';
  const columns = '<w:tblGrid>' + widths.map((w) => '<w:gridCol w:w="' + w + '"/>').join('') + '</w:tblGrid>';
  const rows = cells
    .map((row, r) => {
      const height = twips(ys[r + 1]) - twips(ys[r]);
      const content = row
        .map(({ fill, lines }, col) => {
          const props =
            '<w:tcPr><w:tcW w:w="' +
            widths[col] +
            '" w:type="dxa"/><w:shd w:val="clear" w:fill="' +
            fill +
            '"/></w:tcPr>';
          let cursor = twips(ys[r]) + 8;
          const paragraphs = lines
            .map((cell) => {
              const size = cell.runs.reduce((n, run) => Math.max(n, run.size), 1);
              const bottom = twips(cell.y + size * 0.23);
              const leading = Math.max(1, Math.min(twips(size * 1.22), bottom - cursor));
              const before = Math.max(0, bottom - cursor - leading);
              cursor += before + leading;
              return paragraph({ cells: [{ x: cell.x - xs[col], runs: cell.runs }] }, before, leading, xml);
            })
            .join('');
          return '<w:tc>' + props + (paragraphs || '<w:p/>') + '</w:tc>';
        })
        .join('');
      return (
        '<w:tr><w:trPr><w:cantSplit/><w:trHeight w:val="' +
        height +
        '" w:hRule="exact"/></w:trPr>' +
        content +
        '</w:tr>'
      );
    })
    .join('');
  return '<w:tbl>' + properties + columns + rows + '</w:tbl>';
}

function lineAt(line, cursor, xml) {
  // Target the original baseline instead of accumulating line rounding errors.
  const bottom = twips(line.y + line.size * 0.23);
  const height = Math.min(twips(line.size * 1.22), Math.max(1, bottom - cursor));
  const before = Math.max(0, bottom - height - cursor);
  return { content: paragraph(line, before, height, xml), cursor: cursor + height + before };
}

function inlineFigure(box, page, xml) {
  const image = page.image;
  const split = box.before ? box.x : box.x + image.width + 1;
  const indent = box.near.length && box.before ? 0 : twips(box.x);
  const pic =
    '<w:p><w:pPr><w:spacing w:before="' +
    twips(box.y - box.start) +
    '" w:after="0"/><w:ind w:left="' +
    indent +
    '"/><w:rPr><w:sz w:val="2"/></w:rPr></w:pPr>' +
    drawing(image, true) +
    '</w:p>';
  if (!box.near.length) return pic;
  let cursor = twips(box.start),
    text = '';
  for (const line of box.near) {
    const shifted = { ...line, cells: line.cells.map((c) => ({ ...c, x: c.x - (box.before ? 0 : split) })) };
    const lineResult = lineAt(shifted, cursor, xml);
    text += lineResult.content;
    cursor = lineResult.cursor;
  }
  const widths = [twips(split), twips(page.width - split)];
  const contents = box.before ? [text, pic] : [pic, text];
  const cells = contents
    .map((v, i) => '<w:tc><w:tcPr><w:tcW w:w="' + widths[i] + '" w:type="dxa"/></w:tcPr>' + v + '</w:tc>')
    .join('');
  return (
    '<w:tbl><w:tblPr><w:tblW w:w="' +
    twips(page.width) +
    '" w:type="dxa"/><w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar><w:tblCaption w:val="Meridian figure"/></w:tblPr>' +
    '<w:tblGrid>' +
    widths.map((n) => '<w:gridCol w:w="' + n + '"/>').join('') +
    '</w:tblGrid><w:tr><w:trPr><w:trHeight w:val="' +
    twips(box.stop - box.start) +
    '" w:hRule="exact"/></w:trPr>' +
    cells +
    '</w:tr></w:tbl>'
  );
}

// A page-relative picture contains only non-text paint operations on editable
// pages. Keep it in its own tiny paragraph to prevent Word stretching the line.
export function wordPages(pages, xml) {
  return pages
    .map((page, index) => {
      const last = index === pages.length - 1;
      if (page.text) {
        const text = page.text
          .map((s) => '<w:p><w:r><w:t xml:space="preserve">' + xml(s) + '</w:t></w:r></w:p>')
          .join('');
        return text + (last ? '<w:sectPr/>' : '<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
      }
      const props = section(page);
      if (page.image && !page.lines.length) {
        // Some readers suppress floating backgrounds. Put full-page scans
        // and image-only exports directly in the main text flow.
        return (
          '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/><w:jc w:val="center"/><w:rPr><w:sz w:val="2"/></w:rPr>' +
          (last ? '' : props) +
          '</w:pPr>' +
          drawing(page.image, true) +
          '</w:p>' +
          (last ? props : '')
        );
      }
      const marker = (content) =>
        '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/>' +
        content +
        '</w:pPr>';
      let body = marker('') + (page.image && !page.image.figure ? drawing(page.image) : '') + '</w:p>';
      let cursor = 20;
      for (const line of page.lines) {
        if (line.grid || line.figure) {
          const space = twips(line.y) - cursor;
          if (space > 0)
            body +=
              '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="' +
              space +
              '" w:lineRule="exact"/></w:pPr></w:p>';
          body += line.grid ? wordTable(line.grid, xml) : inlineFigure(line.figure, page, xml);
          cursor = twips(line.grid?.bottom ?? line.figure.stop);
          continue;
        }
        const result = lineAt(line, cursor, xml);
        body += result.content;
        cursor = result.cursor;
      }
      return body + (last ? props : marker(props) + '</w:p>');
    })
    .join('');
}

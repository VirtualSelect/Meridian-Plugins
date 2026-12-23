// Inspect the page after PDF text has been suppressed. Require continuous
// rules in BOTH directions: aligned prose alone is not evidence of a table.
export function extractGrids(data, w, h, scale, lines) {
  const px = (x, y) => data[y * w + x] & 0xffffff;
  const rgb = (n) => [n & 255, (n >> 8) & 255, (n >> 16) & 255];
  const hex = (n) =>
    rgb(n)
      .map((v) => v.toString(16).padStart(2, '0'))
      .join('');
  const diff = (a, b) =>
    Math.max(
      Math.abs((a & 255) - (b & 255)),
      Math.abs(((a >> 8) & 255) - ((b >> 8) & 255)),
      Math.abs((a >> 16) - (b >> 16)),
    );
  const pad = Math.ceil(2 * scale),
    min = Math.round(7 * scale);
  const edge = (i, d) => {
    const color = data[i] & 0xffffff;
    return (
      color !== 0xffffff &&
      diff(color, data[i - d] & 0xffffff) > 26 &&
      diff(color, data[i + d] & 0xffffff) > 26
    );
  };
  const rows = [];
  for (let y = pad; y < h - pad; y++) {
    let start = -1,
      last = -1;
    for (let x = 0; x <= w; x++) {
      if (x < w && edge(y * w + x, pad * w)) {
        if (start < 0) start = x;
        last = x;
      } else if (start >= 0 && (x - last > pad * 2 || x === w)) {
        if (last - start > scale * 45) {
          const prev = rows.at(-1);
          if (!prev || y - prev.y > pad || Math.abs(prev.start - start) > pad) rows.push({ start, last, y });
        }
        start = -1;
      }
    }
    if (rows.length > 3000) return [];
  }
  const grids = [];
  for (let first = 0; first < rows.length - 2; first++) {
    const { start, last, y: top } = rows[first];
    const ys = [top];
    for (let i = first + 1; i < rows.length; i++) {
      const r = rows[i];
      if (Math.abs(r.start - start) > pad * 2 || Math.abs(r.last - last) > pad * 2) break;
      if (r.y - ys.at(-1) >= min) ys.push(r.y);
    }
    if (ys.length < 3) continue;
    first += ys.length - 1;
    const bottom = ys.at(-1);
    const xs = [];
    for (let x = Math.max(pad, start - pad * 2); x <= Math.min(w - pad - 1, last + pad * 2); x++) {
      let n = 0;
      for (let y = top; y <= bottom; y++) if (edge(y * w + x, pad)) n++;
      if (n >= (bottom - top) * 0.72 && (!xs.length || x - xs.at(-1) > pad)) xs.push(x);
    }
    if (
      xs.length < 3 ||
      xs.length > 64 ||
      Math.abs(xs[0] - start) > pad * 2 ||
      Math.abs(xs.at(-1) - last) > pad * 2 ||
      xs.some((x, i) => i && x - xs[i - 1] < min)
    )
      continue;

    // Preserve illustrations and nonuniform backgrounds. Only replace cells
    // whose interiors can be represented by a single native Word shading.
    const cells = [];
    let valid = true;
    for (let row = 1; row < ys.length && valid; row++) {
      const values = [];
      for (let col = 1; col < xs.length && valid; col++) {
        const left = xs[col - 1] + pad,
          right = xs[col] - pad;
        const fill = px(left, ys[row - 1] + pad);
        for (let y = ys[row - 1] + pad; y < ys[row] - pad && valid; y++) {
          for (let x = left; x < right; x++)
            if (diff(px(x, y), fill) > 8) {
              valid = false;
              break;
            }
        }
        values.push({ fill: hex(fill), lines: [] });
      }
      cells.push(values);
    }
    if (!valid) continue;
    const inside = lines.filter((l) => l.y >= top / scale && l.y < bottom / scale);
    if (inside.length < 2) continue;
    const populated = new Set();
    for (const line of inside) {
      const r = ys.findIndex((y) => y / scale > line.y) - 1;
      for (const cell of line.cells) {
        const column = xs.findIndex((x) => x > cell.x * scale) - 1;
        const target = cells[r]?.[column];
        if (!target || cell.x * scale < xs[0] - 1 || cell.end * scale > xs[column + 1] + pad) {
          valid = false;
          break;
        }
        const prev = target.lines.at(-1);
        if (prev?.y === line.y)
          prev.runs.push({ ...cell.runs[0], text: ' ' + cell.runs[0].text }, ...cell.runs.slice(1));
        else target.lines.push({ y: line.y, x: cell.x, runs: [...cell.runs] });
        populated.add(column);
      }
      if (!valid) break;
    }
    if (!valid || populated.size < 2) continue;
    let ink = 0xffffff;
    const center = Math.round((xs[0] + xs[1]) / 2);
    for (let y = top; y <= top + pad; y++) {
      const color = px(center, y);
      if (diff(color, 0xffffff) > diff(ink, 0xffffff)) ink = color;
    }
    grids.push({
      top: top / scale,
      bottom: bottom / scale,
      xs: xs.map((x) => x / scale),
      ys: ys.map((y) => y / scale),
      cells,
      color: hex(ink),
    });
  }
  return grids;
}

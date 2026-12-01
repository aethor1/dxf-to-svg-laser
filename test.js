// node test.js <dir> : convert every .dxf in dir, write .svg next to it in out/, print stats
const fs = require('fs'), path = require('path');
require('./core.built.js');
const C = globalThis.CAD2SVG;
const dir = process.argv[2], out = path.join(dir, 'out');
fs.mkdirSync(out, { recursive: true });
for (const f of fs.readdirSync(dir).filter(f => /\.dxf$/i.test(f))) {
  const t0 = Date.now();
  try {
    const doc = C.parseDXF(fs.readFileSync(path.join(dir, f), 'latin1'));
    const res = C.extract(doc, {});
    const bb0 = C.bbox(res.shapes);
    const u = C.guessUnits(doc, bb0);
    const r = C.toSVG(res, { unit: u.unit, title: f });
    if (!r) { console.log(f, 'EMPTY', res.skipped); continue; }
    fs.writeFileSync(path.join(out, f.replace(/\.dxf$/i, '.svg')), r.svg);
    console.log(f.padEnd(28), `${res.count} shapes`, `${r.width.toFixed(3)}x${r.height.toFixed(3)} ${r.unit} (${u.unit},${u.source})`,
      `bbox ${bb0.w.toFixed(3)}x${bb0.h.toFixed(3)}`, JSON.stringify(res.skipped), Object.values(res.layers).map(l => l.name + ':' + l.count + (l.defaultHidden ? '(hid)' : '')).join(' '), (Date.now() - t0) + 'ms');
  } catch (e) { console.log(f, 'FAIL', e.stack); }
}

/* CAD -> SVG converter core. Pure JS, no dependencies. */
(function (G) {
'use strict';
const ACI_HEX = "__ACI__";
const FONT = __FONT__; // Hershey "futural" single-stroke font, chars 33..126: [pathData, halfWidth]
const TAU = Math.PI * 2, D2R = Math.PI / 180;

/* ---------------- tokenizer + structure ---------------- */
function Rec(type, g) { this.type = type; this.g = g; this.children = null; }
Rec.prototype.get = function (code, def) {
  for (let i = 0; i < this.g.length; i++) if (this.g[i][0] === code) return this.g[i][1];
  return def;
};
Rec.prototype.num = function (code, def) {
  const v = this.get(code); if (v === undefined) return def;
  const n = parseFloat(v); return isNaN(n) ? def : n;
};
Rec.prototype.all = function (code) { const o = []; for (const p of this.g) if (p[0] === code) o.push(p[1]); return o; };
Rec.prototype.pt = function (c, def) {
  const x = this.num(c, undefined); if (x === undefined) return def;
  return [x, this.num(c + 10, 0), this.num(c + 20, 0)];
};
Rec.prototype.normal = function () { return [this.num(210, 0), this.num(220, 0), this.num(230, 1)]; };

function tokenize(text) {
  const lines = text.split(/\r\n|\r|\n/);
  const out = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const c = parseInt(lines[i], 10);
    if (isNaN(c)) { i--; continue; }
    let v = lines[i + 1];
    if (c !== 1 && c !== 3) v = v.trim();
    out.push([c, v]);
  }
  return out;
}

function parseDXF(text) {
  if (text.startsWith('AutoCAD Binary DXF')) throw new Error('This is a binary DXF. Re-save it as an ASCII DXF (the normal kind) and try again.');
  const t = tokenize(text), n = t.length;
  const doc = { header: {}, layers: {}, ltypes: {}, blocks: {}, entities: [] };
  let i = 0;
  function readRecord() { // at t[i] code 0
    const type = t[i][1].toUpperCase(); const g = []; i++;
    while (i < n && t[i][0] !== 0) { g.push(t[i]); i++; }
    return new Rec(type, g);
  }
  function readEntities(list, endName) {
    let owner = null;
    while (i < n) {
      if (t[i][0] !== 0) { i++; continue; }
      const ty = t[i][1].toUpperCase();
      if (ty === endName || ty === 'ENDSEC' || ty === 'EOF') return ty;
      const r = readRecord();
      if (r.type === 'VERTEX' || r.type === 'ATTRIB') { if (owner) (owner.children || (owner.children = [])).push(r); continue; }
      if (r.type === 'SEQEND') { owner = null; continue; }
      list.push(r);
      owner = (r.type === 'POLYLINE' || r.type === 'INSERT') ? r : null;
    }
    return 'EOF';
  }
  while (i < n) {
    if (t[i][0] === 0 && t[i][1].toUpperCase() === 'SECTION') {
      i++;
      const name = (i < n && t[i][0] === 2) ? t[i][1].toUpperCase() : ''; i++;
      if (name === 'HEADER') {
        let v = null;
        while (i < n && !(t[i][0] === 0 && t[i][1].toUpperCase() === 'ENDSEC')) {
          if (t[i][0] === 9) { v = t[i][1]; doc.header[v] = []; } else if (v) doc.header[v].push(t[i]);
          i++;
        }
      } else if (name === 'TABLES') {
        while (i < n && !(t[i][0] === 0 && t[i][1].toUpperCase() === 'ENDSEC')) {
          if (t[i][0] !== 0) { i++; continue; }
          const r = readRecord();
          if (r.type === 'LAYER') {
            const nm = r.get(2, '0'), col = r.num(62, 7), fl = r.num(70, 0);
            doc.layers[nm.toUpperCase()] = { name: nm, color: Math.abs(col) || 7, off: col < 0, frozen: !!(fl & 1),
              ltype: r.get(6, 'CONTINUOUS'), plot: r.num(290, 1) !== 0, tc: r.get(420) };
          } else if (r.type === 'LTYPE') {
            doc.ltypes[r.get(2, '').toUpperCase()] = r.all(49).map(parseFloat);
          }
        }
      } else if (name === 'BLOCKS') {
        while (i < n && !(t[i][0] === 0 && t[i][1].toUpperCase() === 'ENDSEC')) {
          if (t[i][0] !== 0) { i++; continue; }
          const r = readRecord();
          if (r.type === 'BLOCK') {
            const b = { name: r.get(2, ''), base: r.pt(10, [0, 0, 0]), flags: r.num(70, 0), entities: [] };
            const end = readEntities(b.entities, 'ENDBLK');
            if (end === 'ENDBLK') readRecord();
            doc.blocks[b.name.toUpperCase()] = b;
          }
        }
      } else if (name === 'ENTITIES') {
        readEntities(doc.entities, 'ENDSEC');
      } else {
        while (i < n && !(t[i][0] === 0 && t[i][1].toUpperCase() === 'ENDSEC')) i++;
      }
    } else i++;
  }
  return doc;
}
function hdr(doc, name, code, def) {
  const h = doc.header[name]; if (!h) return def;
  for (const p of h) if (p[0] === code) { const v = parseFloat(p[1]); return isNaN(v) ? def : v; }
  return def;
}

/* ---------------- math ---------------- */
// 3x4 affine matrices, row-major [a b c tx; d e f ty; g h i tz]
const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
function mul(A, B) {
  const R = new Array(12);
  for (let r = 0; r < 3; r++) {
    const a0 = A[r * 4], a1 = A[r * 4 + 1], a2 = A[r * 4 + 2];
    for (let c = 0; c < 4; c++) R[r * 4 + c] = a0 * B[c] + a1 * B[4 + c] + a2 * B[8 + c];
    R[r * 4 + 3] += A[r * 4 + 3];
  }
  return R;
}
const ap = (M, p) => [M[0] * p[0] + M[1] * p[1] + M[2] * (p[2] || 0) + M[3], M[4] * p[0] + M[5] * p[1] + M[6] * (p[2] || 0) + M[7]];
const av = (M, v) => [M[0] * v[0] + M[1] * v[1] + M[2] * (v[2] || 0), M[4] * v[0] + M[5] * v[1] + M[6] * (v[2] || 0)];
const T = (x, y, z) => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z || 0];
const S = (x, y, z) => [x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0];
const Rz = a => { const c = Math.cos(a), s = Math.sin(a); return [c, -s, 0, 0, s, c, 0, 0, 0, 0, 1, 0]; };
function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
function norm(a) { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; }
function ocs(N) {
  N = norm(N);
  if (Math.abs(N[0]) < 1e-12 && Math.abs(N[1]) < 1e-12 && N[2] > 0) return I;
  const Ax = norm(Math.abs(N[0]) < 1 / 64 && Math.abs(N[1]) < 1 / 64 ? cross([0, 1, 0], N) : cross([0, 0, 1], N));
  const Ay = norm(cross(N, Ax));
  return [Ax[0], Ay[0], N[0], 0, Ax[1], Ay[1], N[1], 0, Ax[2], Ay[2], N[2], 0];
}
const det2 = M => M[0] * M[5] - M[1] * M[4];

/* ---------------- path building ---------------- */
function PB() { this.subs = []; this.cur = null; }
PB.prototype.M = function (p) { this.cur = { s: [p[0], p[1]], segs: [], closed: false }; this.subs.push(this.cur); };
PB.prototype.L = function (p) { this.cur.segs.push(['L', p[0], p[1]]); };
PB.prototype.C = function (a, b, p) { this.cur.segs.push(['C', a[0], a[1], b[0], b[1], p[0], p[1]]); };
PB.prototype.Z = function () { this.cur.closed = true; };
PB.prototype.end = function () { const c = this.cur; if (!c) return null; const l = c.segs[c.segs.length - 1]; return l ? [l[l.length - 2], l[l.length - 1]] : c.s; };
PB.prototype.LorM = function (p) { // continue path; line to p if there's a gap
  if (!this.cur) return this.M(p);
  const e = this.end(); if (Math.hypot(e[0] - p[0], e[1] - p[1]) > 1e-9) this.L(p);
};

// Elliptical arc: P(t) = c + u cos t + v sin t (local coords), transformed by M. Exact cubic Beziers (<=45deg spans).
function arcSegs(pb, M, c, u, v, t0, t1, newSub) {
  const C = ap(M, c), U = av(M, u), V = av(M, v);
  const P = t => [C[0] + U[0] * Math.cos(t) + V[0] * Math.sin(t), C[1] + U[1] * Math.cos(t) + V[1] * Math.sin(t)];
  const D = t => [-U[0] * Math.sin(t) + V[0] * Math.cos(t), -U[1] * Math.sin(t) + V[1] * Math.cos(t)];
  const n = Math.max(1, Math.ceil(Math.abs(t1 - t0) / (Math.PI / 4) - 1e-9));
  const h = (t1 - t0) / n, k = 4 / 3 * Math.tan(h / 4);
  if (newSub) pb.M(P(t0)); else pb.LorM(P(t0));
  for (let i = 0; i < n; i++) {
    const a = t0 + h * i, b = a + h, pa = P(a), pb2 = P(b), da = D(a), db = D(b);
    pb.C([pa[0] + k * da[0], pa[1] + k * da[1]], [pb2[0] - k * db[0], pb2[1] - k * db[1]], pb2);
  }
}
function bulgeSeg(pb, M, p1, p2, b, z) {
  if (!b || Math.abs(b) < 1e-12) { pb.LorM(ap(M, [p2[0], p2[1], z])); return; }
  const dx = p2[0] - p1[0], dy = p2[1] - p1[1], d = Math.hypot(dx, dy);
  if (d < 1e-12) return;
  const th = 4 * Math.atan(b), mx = (p1[0] + p2[0]) / 2, my = (p1[1] + p2[1]) / 2;
  const off = (d / 2) / Math.tan(th / 2);
  const cx = mx - dy / d * off, cy = my + dx / d * off, r = Math.hypot(p1[0] - cx, p1[1] - cy);
  const a0 = Math.atan2(p1[1] - cy, p1[0] - cx);
  arcSegs(pb, M, [cx, cy, z], [r, 0, 0], [0, r, 0], a0, a0 + th, false);
}

/* ---- B-splines ---- */
function deBoor(p, U, P, u) { // P: homogeneous points [x,y,z,w]
  let k = p; const n = P.length;
  while (k < n - 1 && U[k + 1] <= u) k++;
  const d = []; for (let j = 0; j <= p; j++) d.push(P[k - p + j].slice());
  for (let r = 1; r <= p; r++) for (let j = p; j >= r; j--) {
    const i = k - p + j, den = U[i + p - r + 1] - U[i], a = den ? (u - U[i]) / den : 0;
    for (let q = 0; q < 4; q++) d[j][q] = (1 - a) * d[j - 1][q] + a * d[j][q];
  }
  const w = d[p][3] || 1; return [d[p][0] / w, d[p][1] / w, d[p][2] / w];
}
function insertKnot(p, U, P, u) {
  let k = p; const n = P.length;
  while (k < n - 1 && U[k + 1] <= u) k++;
  const Q = [];
  for (let i = 0; i <= n; i++) {
    if (i <= k - p) Q.push(P[i]);
    else if (i > k) Q.push(P[i - 1]);
    else {
      const den = U[i + p] - U[i], a = den ? (u - U[i]) / den : 0;
      Q.push([0, 1, 2, 3].map(q => (1 - a) * P[i - 1][q] + a * P[i][q]));
    }
  }
  const U2 = U.slice(0, k + 1).concat([u], U.slice(k + 1));
  return [U2, Q];
}
function splinePath(pb, M, deg, U, P, rational, newSub) { // P homogeneous (weighted)
  const lo = U[deg], hi = U[U.length - deg - 1];
  if (!(hi > lo)) return;
  if (!rational && deg <= 3) {
    // Bezier decomposition by knot insertion (exact)
    const vals = []; for (const u of U) if (u >= lo - 1e-12 && u <= hi + 1e-12 && (!vals.length || Math.abs(u - vals[vals.length - 1]) > 1e-12)) vals.push(u);
    for (const v of vals) {
      let m = U.filter(u => Math.abs(u - v) <= 1e-12).length, guard = 0;
      while (m < deg && guard++ < 8) { [U, P] = insertKnot(deg, U, P, v); m++; }
    }
    let first = true;
    for (let k = deg; k < U.length - deg - 1; k++) {
      if (!(U[k + 1] - U[k] > 1e-12)) continue;
      const B = P.slice(k - deg, k + 1).map(q => ap(M, [q[0], q[1], q[2]]));
      if (first) { if (newSub) pb.M(B[0]); else pb.LorM(B[0]); first = false; }
      if (deg === 1) pb.L(B[1]);
      else if (deg === 2) pb.C([B[0][0] + 2 / 3 * (B[1][0] - B[0][0]), B[0][1] + 2 / 3 * (B[1][1] - B[0][1])],
        [B[2][0] + 2 / 3 * (B[1][0] - B[2][0]), B[2][1] + 2 / 3 * (B[1][1] - B[2][1])], B[2]);
      else pb.C(B[1], B[2], B[3]);
    }
    return;
  }
  // rational or high degree: dense sampling
  let first = true;
  for (let k = deg; k < U.length - deg - 1; k++) {
    if (!(U[k + 1] - U[k] > 1e-12)) continue;
    const N = 32;
    for (let j = first ? 0 : 1; j <= N; j++) {
      const u = U[k] + (U[k + 1] - U[k]) * j / N;
      const q = ap(M, deBoor(deg, U, P, Math.min(u, hi - 1e-12 * Math.abs(hi || 1))));
      if (first) { if (newSub) pb.M(q); else pb.LorM(q); first = false; } else pb.L(q);
    }
  }
}
function fitPath(pb, M, F, closed, newSub) { // centripetal Catmull-Rom through fit points
  const pts = F.map(p => ap(M, p));
  if (pts.length < 2) return;
  if (newSub) pb.M(pts[0]); else pb.LorM(pts[0]);
  const n = pts.length, get = i => closed ? pts[(i + n) % n] : pts[Math.max(0, Math.min(n - 1, i))];
  const last = closed ? n : n - 1;
  for (let i = 0; i < last; i++) {
    const p0 = get(i - 1), p1 = get(i), p2 = get(i + 1), p3 = get(i + 2);
    pb.C([p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6], [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6], p2);
  }
}
function buildSpline(deg, knots, ctrl, weights, fit, closed) {
  // returns {deg,U,P,rational} or {fit}
  if (ctrl.length >= 2) {
    deg = Math.max(1, Math.min(deg || 3, ctrl.length - 1));
    const rational = weights.length === ctrl.length && weights.some(w => Math.abs(w - weights[0]) > 1e-12);
    let P = ctrl.map((c, i) => { const w = rational ? weights[i] : 1; return [c[0] * w, c[1] * w, (c[2] || 0) * w, w]; });
    let U = knots.slice();
    if (U.length !== P.length + deg + 1) {
      if (closed) { for (let i = 0; i < deg; i++) P.push(P[i]); }
      U = []; const m = P.length + deg + 1;
      if (closed) for (let i = 0; i < m; i++) U.push(i);
      else { for (let i = 0; i < m; i++) U.push(i <= deg ? 0 : i >= m - deg - 1 ? 1 : (i - deg) / (m - 2 * deg - 1)); }
    }
    return { deg, U, P, rational };
  }
  return { fit };
}

/* ---------------- text (Hershey single stroke) ---------------- */
const EXTRA = { // custom glyphs in Hershey coords (baseline y=22, cap top y=1)
  '°': ['M6,1 L4,2 3,4 3,6 4,8 6,9 8,9 10,8 11,6 11,4 10,2 8,1 6,1', 7],
  '±': ['M13,4 L13,18 M4,11 L22,11 M4,22 L22,22', 13],
  '∅': ['M12,5 L9,6 7,8 6,11 6,14 7,17 9,19 12,20 15,19 17,17 18,14 18,11 17,8 15,6 12,5 M5,22 L19,3', 12],
  ' ': ['', 8]
};
EXTRA['⌀'] = EXTRA['Ø'] = EXTRA['ø'] = EXTRA['∅'];
function glyph(ch) {
  if (EXTRA[ch]) return EXTRA[ch];
  const c = ch.charCodeAt(0);
  if (c >= 33 && c <= 126) return FONT[c - 33];
  return FONT['?'.charCodeAt(0) - 33];
}
const CAP = 21, BASE = 22;
function glyphAdv(ch) { return glyph(ch)[1] * 2; }
function textWidthUnits(s) { let w = 0; for (const ch of s) w += glyphAdv(ch); return w; }
// draw string s; M maps text-local coords (units: text height=1, baseline y=0, x to the right) to world
function drawString(pb, M, s, x0, y0, h, wf, oblique) {
  const sc = h / CAP; let x = x0;
  const sh = Math.tan((oblique || 0) * D2R);
  for (const ch of s) {
    const gl = glyph(ch); const d = gl[0];
    if (d) {
      const parts = d.split(/(?=[ML])/);
      for (const part of parts) {
        const cmd = part[0]; const nums = part.slice(1).trim().split(/[\s,]+/).map(Number);
        for (let j = 0; j + 1 < nums.length; j += 2) {
          const gy = (BASE - nums[j + 1]) * sc + y0;
          const gx = x + nums[j] * sc * wf + sh * (gy - y0);
          const q = ap(M, [gx, gy, 0]);
          if (j === 0 && cmd === 'M') pb.M(q); else pb.L(q);
        }
      }
    }
    x += gl[1] * 2 * sc * wf;
  }
  return x - x0;
}
function decodeSpecial(s) {
  return s.replace(/%%([dDpPcC%uUoO]|\d{3})/g, (m, c) => {
    const l = c.toLowerCase();
    if (l === 'd') return '°'; if (l === 'p') return '±'; if (l === 'c') return '∅';
    if (l === '%') return '%'; if (l === 'u' || l === 'o') return '';
    if (/^\d{3}$/.test(c)) return String.fromCharCode(parseInt(c, 10));
    return '';
  }).replace(/\\U\+([0-9a-fA-F]{4})/g, (m, h) => String.fromCharCode(parseInt(h, 16)));
}
// MTEXT -> array of lines; each line = array of runs {s, h(scale), stack?:{a,b}}
function parseMText(raw, baseH) {
  baseH = baseH || 1;
  const lines = [[]]; const stack = [{ h: 1, wf: 1 }];
  let st = stack[0], buf = '';
  const flush = () => { if (buf) { lines[lines.length - 1].push({ s: buf, h: st.h, wf: st.wf }); buf = ''; } };
  let i = 0; raw = raw.replace(/\^I/g, '    ').replace(/\^J/g, '\\P');
  while (i < raw.length) {
    const c = raw[i];
    if (c === '\\') {
      const k = raw[i + 1];
      if (k === 'P' || k === 'N' || k === 'X') { flush(); lines.push([]); i += 2; continue; }
      if (k === '~') { buf += ' '; i += 2; continue; }
      if (k === '\\' || k === '{' || k === '}') { buf += k; i += 2; continue; }
      if (k === 'U' && raw[i + 2] === '+') { buf += String.fromCharCode(parseInt(raw.substr(i + 3, 4), 16)); i += 7; continue; }
      if ('LlOoKk'.includes(k)) { i += 2; continue; }
      if (k === 'H' || k === 'W') {
        const e = raw.indexOf(';', i); const val = raw.slice(i + 2, e < 0 ? raw.length : e);
        flush(); const num = parseFloat(val);
        if (!isNaN(num) && num > 0) { const rel = /x$/i.test(val); if (k === 'H') st.h = rel ? st.h * num : num / baseH; else st.wf = num; }
        i = e < 0 ? raw.length : e + 1; continue;
      }
      if (k === 'S') {
        const e = raw.indexOf(';', i); const body = raw.slice(i + 2, e < 0 ? raw.length : e);
        flush(); const m = body.match(/^(.*?)([\^\/#])(.*)$/);
        if (m) lines[lines.length - 1].push({ s: '', h: st.h, wf: st.wf, stack: { a: m[1], b: m[3], t: m[2] } });
        else buf += body;
        i = e < 0 ? raw.length : e + 1; continue;
      }
      if ('fFCcTQApa'.includes(k)) { const e = raw.indexOf(';', i); i = e < 0 ? raw.length : e + 1; continue; }
      buf += k || ''; i += 2; continue;
    }
    if (c === '{') { flush(); st = Object.assign({}, st); stack.push(st); i++; continue; }
    if (c === '}') { flush(); if (stack.length > 1) stack.pop(); st = stack[stack.length - 1]; i++; continue; }
    buf += c; i++;
  }
  flush();
  return lines.map(l => l.map(r => Object.assign(r, { s: decodeSpecial(r.s) })));
}

/* ---------------- colors ---------------- */
function aciHex(i) { i = Math.max(0, Math.min(255, i | 0)); return '#' + ACI_HEX.substr(i * 6, 6); }
function tcHex(v) { const n = parseInt(v, 10) & 0xffffff; return '#' + n.toString(16).padStart(6, '0'); }

/* ---------------- main geometry extraction ---------------- */
const UNIT_NAMES = { 0: null, 1: 'in', 2: 'ft', 3: 'mi', 4: 'mm', 5: 'cm', 6: 'm', 8: 'uin', 9: 'mil', 10: 'yd', 13: 'um', 14: 'dm' };

function extract(doc, opts) {
  opts = opts || {};
  const hidden = opts.hiddenLayers || {};
  const shapes = [], skipped = {}, layersUsed = {};
  let count = 0;
  const ltscaleG = hdr(doc, '$LTSCALE', 1, 1) || 1;
  const dimtxt = hdr(doc, '$DIMTXT', 40, 0.18), dimasz = hdr(doc, '$DIMASZ', 40, 0.18), dimscale = hdr(doc, '$DIMSCALE', 40, 1) || 1;
  const skip = (t, why) => { const k = t + (why ? ' (' + why + ')' : ''); skipped[k] = (skipped[k] || 0) + 1; };
  const layerOf = nm => doc.layers[(nm || '0').toUpperCase()] || { name: nm || '0', color: 7, off: false, frozen: false, ltype: 'CONTINUOUS', plot: true };

  function style(e, ctx) {
    let lname = e.get(8, '0');
    if (lname === '0' && ctx.inBlock) lname = ctx.layer;
    const L = layerOf(lname);
    layersUsed[L.name] = layersUsed[L.name] || { name: L.name, color: L.tc ? tcHex(L.tc) : aciHex(L.color), count: 0, defaultHidden: L.off || L.frozen || !L.plot || L.name.toUpperCase() === 'DEFPOINTS' };
    let color;
    const tc = e.get(420), c = e.num(62, 256);
    if (tc !== undefined) color = tcHex(tc);
    else if (c === 0) color = ctx.color;
    else if (c === 256) color = L.tc ? tcHex(L.tc) : aciHex(L.color);
    else color = aciHex(Math.abs(c));
    let lt = (e.get(6, 'BYLAYER') || 'BYLAYER').toUpperCase();
    if (lt === 'BYLAYER') lt = (L.ltype || 'CONTINUOUS').toUpperCase(); else if (lt === 'BYBLOCK') lt = ctx.ltype;
    const visible = !(e.num(60, 0) === 1);
    return { layer: L.name, layerDefHidden: layersUsed[L.name].defaultHidden, color, ltype: lt, lts: e.num(48, 1) * (ctx.lts || 1), visible };
  }
  function isHidden(st) {
    if (hidden[st.layer] !== undefined) return hidden[st.layer];
    return st.layerDefHidden;
  }
  function emit(pb, st, ctx, fill, text) {
    if (!pb.subs.length) return;
    layersUsed[st.layer].count++;
    const pat = (!fill && doc.ltypes[st.ltype]) || null;
    const scale = Math.sqrt(Math.abs(det2(ctx.M))) || 1;
    shapes.push({ layer: st.layer, color: st.color, fill: !!fill, text: !!text, obj: ctx.obj, subs: pb.subs,
      dash: pat && pat.length > 1 ? pat.map(x => x * ltscaleG * st.lts * scale) : null });
    count++;
  }

  let objN = 0;
  function doEntities(list, ctx) { for (const e of list) { const c = ctx.top ? Object.assign({}, ctx, { obj: ++objN, top: false }) : ctx; try { doEntity(e, c); } catch (err) { skip(e.type, 'error'); } } }

  function doInsertBlock(name, M, st, ctx, base) {
    const b = doc.blocks[(name || '').toUpperCase()];
    if (!b) { skip('INSERT', 'missing block'); return; }
    if (ctx.stack.includes(b) || ctx.stack.length > 40) { skip('INSERT', 'recursive block'); return; }
    if (b.flags & 4) { skip('XREF', 'external reference not included'); return; }
    const Mb = base ? mul(M, T(-b.base[0], -b.base[1], -b.base[2])) : M;
    doEntities(b.entities, { M: Mb, layer: st.layer, color: st.color, ltype: st.ltype, lts: st.lts, inBlock: true, obj: ctx.obj, stack: ctx.stack.concat([b]) });
  }

  function doEntity(e, ctx) {
    const st = style(e, ctx);
    if (!st.visible) return;
    const hid = isHidden(st);
    const M = ctx.M;
    const pb = new PB();
    switch (e.type) {
      case 'LINE': {
        if (hid) return;
        pb.M(ap(M, e.pt(10, [0, 0, 0]))); pb.L(ap(M, e.pt(11, [0, 0, 0]))); emit(pb, st, ctx); return;
      }
      case 'CIRCLE': case 'ARC': {
        if (hid) return;
        const Mo = mul(M, ocs(e.normal())), c = e.pt(10, [0, 0, 0]), r = e.num(40, 0);
        if (!(r > 0)) return;
        let t0 = 0, t1 = TAU;
        if (e.type === 'ARC') { t0 = e.num(50, 0) * D2R; t1 = e.num(51, 360) * D2R; while (t1 <= t0) t1 += TAU; }
        arcSegs(pb, Mo, c, [r, 0, 0], [0, r, 0], t0, t1, true);
        if (e.type === 'CIRCLE') pb.Z();
        emit(pb, st, ctx); return;
      }
      case 'ELLIPSE': {
        if (hid) return;
        const c = e.pt(10, [0, 0, 0]), u = e.pt(11, [1, 0, 0]), N = norm(e.normal()), ratio = e.num(40, 1);
        const v = cross(N, u).map(x => x * ratio);
        let t0 = e.num(41, 0), t1 = e.num(42, TAU); while (t1 <= t0) t1 += TAU;
        arcSegs(pb, M, c, u, v, t0, t1, true);
        if (Math.abs(t1 - t0 - TAU) < 1e-9) pb.Z();
        emit(pb, st, ctx); return;
      }
      case 'LWPOLYLINE': {
        if (hid) return;
        const Mo = mul(M, ocs(e.normal())), z = e.num(38, 0), V = [];
        for (const [c, v] of e.g) {
          if (c === 10) V.push({ x: parseFloat(v), y: 0, b: 0 });
          else if (c === 20 && V.length) V[V.length - 1].y = parseFloat(v);
          else if (c === 42 && V.length) V[V.length - 1].b = parseFloat(v);
        }
        polyPath(pb, Mo, V, !!(e.num(70, 0) & 1), z);
        emit(pb, st, ctx); return;
      }
      case 'POLYLINE': {
        if (hid) return;
        const fl = e.num(70, 0), verts = (e.children || []).filter(v => v.type === 'VERTEX');
        if (fl & 64) { // polyface mesh
          const P = verts.filter(v => (v.num(70, 0) & 64)).map(v => v.pt(10));
          for (const f of verts.filter(v => (v.num(70, 0) & 128) && !(v.num(70, 0) & 64))) {
            const idx = [71, 72, 73, 74].map(c => f.num(c, 0)).filter(x => x);
            for (let k = 0; k < idx.length; k++) {
              const a = idx[k], b = idx[(k + 1) % idx.length];
              if (a < 0) continue;
              const pa = P[Math.abs(a) - 1], pb2 = P[Math.abs(b) - 1];
              if (pa && pb2) { pb.M(ap(M, pa)); pb.L(ap(M, pb2)); }
            }
          }
          emit(pb, st, ctx); return;
        }
        if (fl & 16) { // polygon mesh
          const m = e.num(71, 0), n = e.num(72, 0), P = verts.map(v => ap(M, v.pt(10)));
          for (let i = 0; i < m; i++) { pb.M(P[i * n]); for (let j = 1; j < n; j++) pb.L(P[i * n + j]); if (fl & 32) pb.Z(); }
          for (let j = 0; j < n; j++) { pb.M(P[j]); for (let i = 1; i < m; i++) pb.L(P[i * n + j]); if (fl & 1) pb.Z(); }
          emit(pb, st, ctx); return;
        }
        const use = verts.filter(v => !(v.num(70, 0) & 16));
        if (fl & 8) { // 3D polyline (WCS)
          if (!use.length) return;
          pb.M(ap(M, use[0].pt(10))); for (let k = 1; k < use.length; k++) pb.L(ap(M, use[k].pt(10)));
          if (fl & 1) pb.Z();
        } else {
          const Mo = mul(M, ocs(e.normal())), z = e.num(30, 0);
          polyPath(pb, Mo, use.map(v => ({ x: v.num(10, 0), y: v.num(20, 0), b: v.num(42, 0) })), !!(fl & 1), z);
        }
        emit(pb, st, ctx); return;
      }
      case 'SPLINE': {
        if (hid) return;
        const fl = e.num(70, 0), ctrl = [], fit = [];
        let cur = null, fcur = null;
        for (const [c, v] of e.g) {
          if (c === 10) { cur = [parseFloat(v), 0, 0]; ctrl.push(cur); } else if (c === 20 && cur) cur[1] = parseFloat(v); else if (c === 30 && cur) cur[2] = parseFloat(v);
          else if (c === 11) { fcur = [parseFloat(v), 0, 0]; fit.push(fcur); } else if (c === 21 && fcur) fcur[1] = parseFloat(v); else if (c === 31 && fcur) fcur[2] = parseFloat(v);
        }
        const sp = buildSpline(e.num(71, 3), e.all(40).map(parseFloat), ctrl, e.all(41).map(parseFloat), fit, !!(fl & 1));
        if (sp.fit) fitPath(pb, M, sp.fit, !!(fl & 1), true);
        else splinePath(pb, M, sp.deg, sp.U, sp.P, sp.rational, true);
        emit(pb, st, ctx); return;
      }
      case 'TEXT': case 'ATTRIB': {
        if (hid) return;
        if (e.type === 'ATTRIB' && (e.num(70, 0) & 1)) return;
        textEntity(pb, e, M); emit(pb, st, ctx, false, true); return;
      }
      case 'MTEXT': {
        if (hid) return;
        mtextEntity(pb, e, M); emit(pb, st, ctx, false, true); return;
      }
      case 'INSERT': {
        if (hid) return;
        const Mo = mul(M, ocs(e.normal())), ins = e.pt(10, [0, 0, 0]);
        const sx = e.num(41, 1), sy = e.num(42, 1), sz = e.num(43, 1), rot = e.num(50, 0) * D2R;
        const cols = Math.max(1, e.num(70, 1)), rows = Math.max(1, e.num(71, 1)), cs = e.num(44, 0), rs = e.num(45, 0);
        for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
          const Mi = mul(mul(mul(mul(Mo, T(ins[0], ins[1], ins[2])), Rz(rot)), T(c * cs, r * rs, 0)), S(sx, sy, sz));
          doInsertBlock(e.get(2), Mi, st, ctx, true);
        }
        for (const a of (e.children || [])) if (a.type === 'ATTRIB') doEntity(a, ctx);
        return;
      }
      case 'DIMENSION': case 'ARC_DIMENSION': case 'LARGE_RADIAL_DIMENSION': case 'ACAD_TABLE': {
        if (hid) return;
        const bn = e.get(2);
        if (bn && doc.blocks[bn.toUpperCase()]) { doInsertBlock(bn, M, st, ctx, false); return; }
        if (e.type === 'ACAD_TABLE') { skip(e.type, 'no geometry'); return; }
        // fallback: just the text
        const p = e.pt(11); if (!p) { skip(e.type, 'no geometry'); return; }
        let s = e.get(1, '<>'); const meas = e.num(42);
        if (!s || s === '<>' || s.includes('<>')) s = (s || '<>').replace('<>', meas !== undefined ? (+meas.toFixed(4)).toString() : '');
        const Mo = mul(M, ocs(e.normal()));
        const h = dimtxt * dimscale, w = textWidthUnits(decodeSpecial(s)) * h / CAP;
        drawString(pb, mul(Mo, T(p[0], p[1], 0)), decodeSpecial(s), -w / 2, -h / 2, h, 1, 0);
        emit(pb, st, ctx, false, true); return;
      }
      case 'SOLID': case 'TRACE': {
        if (hid) return;
        const Mo = mul(M, ocs(e.normal()));
        const a = e.pt(10, [0, 0, 0]), b = e.pt(11, [0, 0, 0]), c = e.pt(12, [0, 0, 0]), d = e.pt(13, c);
        pb.M(ap(Mo, a)); pb.L(ap(Mo, b)); pb.L(ap(Mo, d)); if (Math.hypot(d[0] - c[0], d[1] - c[1]) > 1e-12) pb.L(ap(Mo, c)); pb.Z();
        emit(pb, st, ctx, true); return;
      }
      case '3DFACE': {
        if (hid) return;
        const P = [10, 11, 12, 13].map(c => e.pt(c, e.pt(12, [0, 0, 0]))), fl = e.num(70, 0);
        for (let k = 0; k < 4; k++) { if (fl & (1 << k)) continue; const p = P[k], q = P[(k + 1) % 4]; if (Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-12) continue; pb.M(ap(M, p)); pb.L(ap(M, q)); }
        emit(pb, st, ctx); return;
      }
      case 'HATCH': case 'MPOLYGON': {
        if (hid) return;
        hatchEntity(e, st, ctx); return;
      }
      case 'LEADER': {
        if (hid) return;
        const V = []; let cur = null;
        for (const [c, v] of e.g) { if (c === 10) { cur = [parseFloat(v), 0, 0]; V.push(cur); } else if (c === 20 && cur) cur[1] = parseFloat(v); else if (c === 30 && cur) cur[2] = parseFloat(v); }
        if (V.length < 2) return;
        pb.M(ap(M, V[0])); for (let k = 1; k < V.length; k++) pb.L(ap(M, V[k]));
        emit(pb, st, ctx);
        if (e.num(71, 1)) { // arrowhead
          const s = dimasz * dimscale * e.num(40, 1) / (e.num(40, 1) || 1), p = V[0], q = V[1];
          const dx = q[0] - p[0], dy = q[1] - p[1], l = Math.hypot(dx, dy) || 1, ux = dx / l, uy = dy / l;
          const ab = new PB(); ab.M(ap(M, p)); ab.L(ap(M, [p[0] + ux * s - uy * s / 6, p[1] + uy * s + ux * s / 6, p[2]])); ab.L(ap(M, [p[0] + ux * s + uy * s / 6, p[1] + uy * s - ux * s / 6, p[2]])); ab.Z();
          emit(ab, st, ctx, true);
        }
        return;
      }
      case 'POINT': case 'VIEWPORT': case 'ATTDEF': case 'SEQEND': case 'WIPEOUT': return;
      case 'XLINE': case 'RAY': skip(e.type, 'infinite line'); return;
      case 'IMAGE': case 'OLE2FRAME': case 'OLEFRAME': skip(e.type, 'embedded picture'); return;
      case '3DSOLID': case 'REGION': case 'BODY': case 'SURFACE': case 'EXTRUDEDSURFACE': case 'LOFTEDSURFACE': case 'REVOLVEDSURFACE': case 'SWEPTSURFACE': case 'PLANESURFACE':
        skip(e.type, '3D solid'); return;
      case 'MULTILEADER': case 'MLEADER': skip(e.type, 'multileader'); return;
      default: skip(e.type, 'unsupported'); return;
    }
  }

  function polyPath(pb, Mo, V, closed, z) {
    if (!V.length) return;
    pb.M(ap(Mo, [V[0].x, V[0].y, z]));
    for (let k = 1; k < V.length; k++) bulgeSeg(pb, Mo, [V[k - 1].x, V[k - 1].y], [V[k].x, V[k].y], V[k - 1].b, z);
    if (closed && V.length > 1) { const a = V[V.length - 1], b = V[0]; if (a.b || Math.hypot(a.x - b.x, a.y - b.y) > 1e-12) bulgeSeg(pb, Mo, [a.x, a.y], [b.x, b.y], a.b, z); pb.Z(); }
    else if (V.length === 1) pb.L(ap(Mo, [V[0].x, V[0].y, z]));
  }

  function textEntity(pb, e, M) {
    let s = decodeSpecial(e.get(1, '') || ''); if (!s.trim()) return;
    const h = e.num(40, 1) || 1, wf = e.num(41, 1) || 1, obl = e.num(51, 0), gen = e.num(71, 0);
    let hj = e.num(72, 0), vj = e.num(e.type === 'ATTRIB' ? 74 : 73, 0);
    const p1 = e.pt(10, [0, 0, 0]), p2 = e.pt(11);
    let rot = e.num(50, 0) * D2R, anchor = p1, width = textWidthUnits(s) * h / CAP * wf, hs = 1;
    const Mo = mul(M, ocs(e.normal()));
    if ((hj || vj) && p2) anchor = p2;
    if ((hj === 3 || hj === 5) && p2) { // aligned / fit between p1 and p2
      const dx = p2[0] - p1[0], dy = p2[1] - p1[1], L = Math.hypot(dx, dy);
      rot = Math.atan2(dy, dx); hs = width > 0 ? L / width : 1; anchor = p1; width = L; hj = 0; vj = 0;
    }
    let x = 0, y = 0;
    if (hj === 1 || hj === 4) x = -width / 2; else if (hj === 2) x = -width;
    if (hj === 4) y = -h / 2;
    else if (vj === 1) y = h * 7 / CAP; else if (vj === 2) y = -h / 2; else if (vj === 3) y = -h;
    let Mt = mul(mul(Mo, T(anchor[0], anchor[1], anchor[2])), Rz(rot));
    if (gen & 2) Mt = mul(Mt, S(-1, 1, 1)); if (gen & 4) Mt = mul(Mt, S(1, -1, 1));
    drawString(pb, mul(Mt, S(hs, 1, 1)), s, x / hs, y, h, wf, obl);
  }

  function mtextEntity(pb, e, M) {
    const raw = (e.all(3).join('') + (e.get(1, '') || ''));
    if (!raw.trim()) return;
    const h = e.num(40, 1) || 1, refW = e.num(41, 0), att = e.num(71, 1), lsf = e.num(44, 1) || 1;
    const N = e.normal(), ins = e.pt(10, [0, 0, 0]);
    let xdir = e.pt(11);
    let rotM;
    if (xdir && Math.hypot(xdir[0], xdir[1], xdir[2]) > 1e-12) {
      const X = norm(xdir), Z = norm(N), Y = norm(cross(Z, X));
      rotM = [X[0], Y[0], Z[0], 0, X[1], Y[1], Z[1], 0, X[2], Y[2], Z[2], 0];
    } else rotM = mul(ocs(N), Rz(e.num(50, 0)));
    // layout
    let lines = parseMText(raw, h);
    lines = lines.map(l => l.map(r => Object.assign({}, r, { hh: h * (r.h || 1) })));
    const runW = r => r.stack ? Math.max(textWidthUnits(decodeSpecial(r.stack.a)), textWidthUnits(decodeSpecial(r.stack.b))) * r.hh * 0.7 / CAP * r.wf : textWidthUnits(r.s) * r.hh / CAP * r.wf;
    if (refW > 0) { // word wrap
      const out = [];
      for (const l of lines) {
        let cur = [], w = 0;
        const push = () => { out.push(cur); cur = []; w = 0; };
        for (const r of l) {
          if (r.stack) { const rw = runW(r); if (w + rw > refW * 1.0001 && cur.length) push(); cur.push(r); w += rw; continue; }
          const words = r.s.split(/(\s+)/);
          for (const wd of words) {
            if (!wd) continue;
            const piece = Object.assign({}, r, { s: wd }), pw = runW(piece);
            if (w + pw > refW * 1.0001 && w > 0 && !/^\s+$/.test(wd)) push();
            if (!cur.length && /^\s+$/.test(wd)) continue;
            cur.push(piece); w += pw;
          }
        }
        out.push(cur);
      }
      lines = out;
    }
    const lineH = l => Math.max(h, ...l.map(r => r.hh));
    const spacing = l => lineH(l) * 5 / 3 * lsf;
    let total = 0; lines.forEach((l, k) => { total += k === 0 ? lineH(l) : spacing(l); });
    const row = Math.floor((att - 1) / 3), col = (att - 1) % 3;
    let y = row === 0 ? -lineH(lines[0] || []) : row === 1 ? -lineH(lines[0] || []) + total / 2 : total - lineH(lines[0] || []);
    const Mt = mul(mul(rotM, T(0, 0, 0)), I);
    const base = mul(T(ins[0], ins[1], ins[2]), Mt);
    lines.forEach((l, k) => {
      if (k > 0) y -= spacing(l);
      const lw = l.reduce((a, r) => a + runW(r), 0);
      let x = col === 0 ? 0 : col === 1 ? -lw / 2 : -lw;
      for (const r of l) {
        if (r.stack) {
          const sh = r.hh * 0.7, a = decodeSpecial(r.stack.a), b = decodeSpecial(r.stack.b);
          if (r.stack.t === '^') { drawString(pb, base, a, x, y + r.hh * 0.45, sh, r.wf, 0); drawString(pb, base, b, x, y - r.hh * 0.3, sh, r.wf, 0); }
          else { drawString(pb, base, a, x, y + r.hh * 0.45, sh, r.wf, 0); drawString(pb, base, b, x, y - r.hh * 0.3, sh, r.wf, 0);
            pb.M(ap(base, [x, y + r.hh * 0.32, 0])); pb.L(ap(base, [x + runW(r), y + r.hh * 0.32, 0])); }
          x += runW(r);
        } else x += drawString(pb, base, r.s, x, y, r.hh, r.wf, 0);
      }
    });
  }

  function hatchEntity(e, st, ctx) {
    const g = e.g; let i = 0;
    const Mo = mul(ctx.M, ocs(e.normal()));
    const elev = e.pt(10, [0, 0, 0])[2] || 0;
    const solid = e.num(70, 0) === 1 || e.get(450) === '1' || (e.get(2) || '').toUpperCase() === 'SOLID';
    // find boundary data start (code 91)
    while (i < g.length && g[i][0] !== 91) i++;
    const nPaths = i < g.length ? parseInt(g[i][1], 10) : 0; i++;
    const pbF = new PB(); // in OCS (identity), transformed later
    const Id = I;
    const num = () => parseFloat(g[i++][1]);
    const want = (code) => { while (i < g.length && g[i][0] !== code) i++; };
    for (let pIdx = 0; pIdx < nPaths && i < g.length; pIdx++) {
      want(92); const type = parseInt(g[i++][1], 10);
      if (type & 2) { // polyline
        want(72); const hasB = parseInt(g[i++][1], 10); want(73); const closed = parseInt(g[i++][1], 10); want(93); const nv = parseInt(g[i++][1], 10);
        const V = [];
        for (let k = 0; k < nv; k++) { want(10); const x = num(); const y = num(); let b = 0; if (hasB && i < g.length && g[i][0] === 42) b = num(); V.push({ x, y, b }); }
        if (V.length) {
          pbF.M([V[0].x, V[0].y]);
          for (let k = 1; k < V.length; k++) bulgeSeg(pbF, Id, [V[k - 1].x, V[k - 1].y], [V[k].x, V[k].y], V[k - 1].b, 0);
          const a = V[V.length - 1], b = V[0]; if (a.b || Math.hypot(a.x - b.x, a.y - b.y) > 1e-12) bulgeSeg(pbF, Id, [a.x, a.y], [b.x, b.y], a.b, 0);
          pbF.Z();
        }
      } else {
        want(93); const ne = parseInt(g[i++][1], 10); let started = false;
        const startSub = () => { if (!started) { pbF.cur = null; started = true; } };
        for (let k = 0; k < ne && i < g.length; k++) {
          want(72); const et = parseInt(g[i++][1], 10); startSub();
          if (et === 1) { want(10); const x1 = num(), y1 = num(); want(11); const x2 = num(), y2 = num(); pbF.LorM([x1, y1]); pbF.L([x2, y2]); }
          else if (et === 2) {
            want(10); const cx = num(), cy = num(); want(40); const r = num(); want(50); const sa = num(); want(51); const ea = num(); want(73); const ccw = parseInt(g[i++][1], 10);
            let t0, t1;
            if (ccw) { t0 = sa * D2R; t1 = ea * D2R; while (t1 <= t0) t1 += TAU; } else { t0 = -sa * D2R; t1 = -ea * D2R; while (t1 >= t0) t1 -= TAU; }
            arcSegs(pbF, Id, [cx, cy, 0], [r, 0, 0], [0, r, 0], t0, t1, !pbF.cur);
          } else if (et === 3) {
            want(10); const cx = num(), cy = num(); want(11); const mx = num(), my = num(); want(40); const ratio = num(); want(50); const sa = num(); want(51); const ea = num(); want(73); const ccw = parseInt(g[i++][1], 10);
            let t0, t1;
            if (ccw) { t0 = sa * D2R; t1 = ea * D2R; while (t1 <= t0) t1 += TAU; } else { t0 = -sa * D2R; t1 = -ea * D2R; while (t1 >= t0) t1 -= TAU; }
            arcSegs(pbF, Id, [cx, cy, 0], [mx, my, 0], [-my * ratio, mx * ratio, 0], t0, t1, !pbF.cur);
          } else if (et === 4) {
            want(94); const deg = parseInt(g[i++][1], 10); want(73); const rat = parseInt(g[i++][1], 10); want(74); i++;
            want(95); const nk = parseInt(g[i++][1], 10); want(96); const nc = parseInt(g[i++][1], 10);
            const U = []; for (let q = 0; q < nk; q++) { want(40); U.push(num()); }
            const C = [], W = [];
            for (let q = 0; q < nc; q++) { want(10); const x = num(), y = num(); C.push([x, y, 0]); if (rat && i < g.length && g[i][0] === 42) W.push(num()); }
            let F = [];
            if (i < g.length && g[i][0] === 97) { const nf = parseInt(g[i++][1], 10); for (let q = 0; q < nf; q++) { want(11); const x = num(), y = num(); F.push([x, y, 0]); } }
            const sp = buildSpline(deg, U, C, W, F, false);
            if (sp.fit) fitPath(pbF, Id, sp.fit, false, !pbF.cur); else splinePath(pbF, Id, sp.deg, sp.U, sp.P, sp.rational, !pbF.cur);
          }
        }
        if (pbF.cur) pbF.Z();
      }
    }
    if (!pbF.subs.length) return;
    const tr = (sub) => ({ s: ap(Mo, [sub.s[0], sub.s[1], elev]), closed: sub.closed,
      segs: sub.segs.map(s => s[0] === 'L' ? ['L'].concat(ap(Mo, [s[1], s[2], elev])) : ['C'].concat(ap(Mo, [s[1], s[2], elev]), ap(Mo, [s[3], s[4], elev]), ap(Mo, [s[5], s[6], elev]))) });
    if (solid) {
      const pbW = new PB(); pbW.subs = pbF.subs.map(tr); pbW.cur = pbW.subs[pbW.subs.length - 1];
      emit(pbW, st, ctx, true); return;
    }
    // pattern lines
    want(78); const nl = i < g.length ? parseInt(g[i++][1], 10) : 0;
    const fams = [];
    for (let k = 0; k < nl && i < g.length; k++) {
      want(53); const ang = num() * D2R; want(43); const bx = num(); want(44); const by = num(); want(45); const ox = num(); want(46); const oy = num(); want(79); const nd = parseInt(g[i++][1], 10);
      const ds = []; for (let q = 0; q < nd; q++) { want(49); ds.push(num()); }
      fams.push({ ang, bx, by, ox, oy, ds });
    }
    // flatten boundary in OCS
    const polys = pbF.subs.map(flattenSub);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of polys) for (const q of p) { minX = Math.min(minX, q[0]); minY = Math.min(minY, q[1]); maxX = Math.max(maxX, q[0]); maxY = Math.max(maxY, q[1]); }
    const out = new PB(); let nSeg = 0, tooMany = false;
    for (const f of fams) {
      const dx = Math.cos(f.ang), dy = Math.sin(f.ang), nx = -dy, ny = dx;
      const step = f.ox * nx + f.oy * ny; if (Math.abs(step) < 1e-9) continue;
      const corners = [[minX, minY], [maxX, minY], [minX, maxY], [maxX, maxY]].map(c => (c[0] - f.bx) * nx + (c[1] - f.by) * ny);
      let k0 = Math.floor(Math.min(...corners) / step), k1 = Math.ceil(Math.max(...corners) / step); if (k0 > k1) [k0, k1] = [k1, k0];
      if (k1 - k0 > 20000) { tooMany = true; break; }
      const period = f.ds.reduce((a, b) => a + Math.abs(b), 0);
      for (let k = k0; k <= k1; k++) {
        const px = f.bx + k * f.ox, py = f.by + k * f.oy;
        const ts = [];
        for (const poly of polys) for (let q = 0; q < poly.length; q++) {
          const a = poly[q], b = poly[(q + 1) % poly.length];
          const ea = (a[0] - px) * nx + (a[1] - py) * ny, eb = (b[0] - px) * nx + (b[1] - py) * ny;
          if ((ea > 0) === (eb > 0)) continue;
          const s = ea / (ea - eb); const ix = a[0] + (b[0] - a[0]) * s, iy = a[1] + (b[1] - a[1]) * s;
          ts.push((ix - px) * dx + (iy - py) * dy);
        }
        ts.sort((a, b) => a - b);
        for (let q = 0; q + 1 < ts.length; q += 2) {
          const ta = ts[q], tb = ts[q + 1];
          const addSeg = (a, b) => { if (b - a < 1e-9) return; out.M(ap(Mo, [px + dx * a, py + dy * a, elev])); out.L(ap(Mo, [px + dx * b, py + dy * b, elev])); nSeg++; };
          if (!f.ds.length || period < 1e-9) { addSeg(ta, tb); continue; }
          if ((tb - ta) / period > 5000) { addSeg(ta, tb); continue; }
          let t = Math.floor(ta / period) * period;
          while (t < tb) { for (const d of f.ds) { const len = Math.abs(d); if (d >= 0) addSeg(Math.max(t, ta), Math.min(t + Math.max(len, 0), tb)); t += len; if (t >= tb) break; } if (period <= 0) break; }
        }
        if (nSeg > 200000) { tooMany = true; break; }
      }
      if (tooMany) break;
    }
    if (tooMany || !out.subs.length) { const pbW = new PB(); pbW.subs = pbF.subs.map(tr); emit(pbW, st, ctx, true); if (tooMany) skip('HATCH', 'pattern too dense, filled instead'); return; }
    emit(out, Object.assign({}, st, { ltype: 'CONTINUOUS' }), ctx);
  }

  // model space; fall back to paper space if model space is empty
  const root = { M: I, layer: '0', color: aciHex(7), ltype: 'CONTINUOUS', lts: 1, inBlock: false, stack: [], top: true };
  doEntities(doc.entities.filter(e => e.num(67, 0) === 0), root);
  let space = 'model';
  if (!shapes.length) {
    const ps = doc.entities.filter(e => e.num(67, 0) === 1);
    const pb = doc.blocks['*PAPER_SPACE'];
    if (ps.length) doEntities(ps, root); else if (pb) doEntities(pb.entities, root);
    if (shapes.length) space = 'paper';
  }
  if (!shapes.length) { const mb = doc.blocks['*MODEL_SPACE']; if (mb) doEntities(mb.entities, root); }
  return { shapes, skipped, layers: layersUsed, count, space };
}

/* ---------------- flatten / dash / bbox ---------------- */
function bez(p0, p1, p2, p3, t) { const u = 1 - t; return [u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0], u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1]]; }
function flattenSub(sub, n) {
  n = n || 12;
  const out = [sub.s]; let cur = sub.s;
  for (const s of sub.segs) {
    if (s[0] === 'L') { cur = [s[1], s[2]]; out.push(cur); }
    else { const p1 = [s[1], s[2]], p2 = [s[3], s[4]], p3 = [s[5], s[6]]; for (let k = 1; k <= n; k++) out.push(bez(cur, p1, p2, p3, k / n)); cur = p3; }
  }
  return out;
}
function dashShape(sh) {
  const pat = sh.dash, period = pat.reduce((a, b) => a + Math.abs(b), 0);
  if (!(period > 0)) return sh.subs;
  const res = [];
  for (const sub of sh.subs) {
    const pts = flattenSub(sub, 24); if (sub.closed) pts.push(sub.s);
    let total = 0; for (let k = 1; k < pts.length; k++) total += Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]);
    if (total / period > 20000) { res.push(sub); continue; }
    let pi = 0, rem = Math.abs(pat[0]), on = pat[0] >= 0, curSub = null;
    for (let k = 1; k < pts.length; k++) {
      let a = pts[k - 1]; const b = pts[k]; let segLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
      while (segLen > 1e-12) {
        const take = Math.min(rem, segLen), f = take / segLen;
        const m = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
        if (on && take > 0) { if (!curSub) { curSub = { s: a, segs: [], closed: false }; res.push(curSub); } curSub.segs.push(['L', m[0], m[1]]); }
        rem -= take; segLen -= take; a = m;
        if (rem <= 1e-12) { pi = (pi + 1) % pat.length; rem = Math.abs(pat[pi]); on = pat[pi] >= 0; curSub = null; if (rem === 0 && pat[pi] === 0) { pi = (pi + 1) % pat.length; rem = Math.abs(pat[pi]); on = pat[pi] >= 0; } }
      }
    }
  }
  return res;
}
function bbox(shapes) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const add = p => { if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; };
  for (const sh of shapes) for (const sub of sh.subs) {
    add(sub.s); let cur = sub.s;
    for (const s of sub.segs) {
      if (s[0] === 'L') { cur = [s[1], s[2]]; add(cur); }
      else { const p1 = [s[1], s[2]], p2 = [s[3], s[4]], p3 = [s[5], s[6]]; for (let k = 1; k <= 8; k++) add(bez(cur, p1, p2, p3, k / 8)); cur = p3; }
    }
  }
  if (!isFinite(x0)) return null;
  return { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0 };
}

/* ---------------- SVG writer ---------------- */
const UNIT_TO = { in: ['in', 1], ft: ['in', 12], yd: ['in', 36], mi: ['in', 63360], mil: ['in', 0.001], uin: ['in', 1e-6], mm: ['mm', 1], cm: ['mm', 10], m: ['mm', 1000], dm: ['mm', 100], um: ['mm', 0.001] };
function guessUnits(doc, bb) {
  const iu = hdr(doc, '$INSUNITS', 70, 0);
  if (UNIT_NAMES[iu]) return { unit: UNIT_NAMES[iu], source: 'file' };
  const meas = hdr(doc, '$MEASUREMENT', 70, -1);
  if (meas === 0) return { unit: 'in', source: 'guess' };
  if (meas === 1) return { unit: 'mm', source: 'guess' };
  if (bb && Math.max(bb.w, bb.h) < 60) return { unit: 'in', source: 'guess' };
  return { unit: 'mm', source: 'guess' };
}
function toSVG(res, o) {
  o = o || {};
  let [outUnit, k] = UNIT_TO[o.unit] || ['mm', 1];
  if (outUnit === 'mm') { outUnit = 'in'; k = k / 25.4; } // always write the laser file in inches
  const shapes = res.shapes.map(sh => sh.dash ? Object.assign({}, sh, { subs: dashShape(sh), dash: null }) : sh);
  const bb = bbox(shapes);
  if (!bb) return null;
  const dec = outUnit === 'in' ? 5 : 4;
  const f = v => { let s = (Math.round(v * Math.pow(10, dec)) / Math.pow(10, dec)).toFixed(dec); s = s.replace(/\.?0+$/, ''); return s === '-0' ? '0' : s; };
  const sw = outUnit === 'in' ? 0.001 : 0.0254; // hairline (0.001 in)
  const pad = sw;
  const W = bb.w * k + 2 * pad, H = bb.h * k + 2 * pad;
  const X = x => f((x - bb.x0) * k + pad), Y = y => f((bb.y1 - y) * k + pad);
  const byLayer = new Map();
  for (const sh of shapes) { if (!byLayer.has(sh.layer)) byLayer.set(sh.layer, []); byLayer.get(sh.layer).push(sh); }
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const lines = [];
  lines.push('<?xml version="1.0" encoding="UTF-8" standalone="no"?>');
  lines.push(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" version="1.1" width="${f(W)}${outUnit}" height="${f(H)}${outUnit}" viewBox="0 0 ${f(W)} ${f(H)}">`);
  if (o.title) lines.push(`<title>${esc(o.title)}</title>`);
  let lid = 0;
  for (const [layer, list] of byLayer) {
    lines.push(`<g id="layer${++lid}" inkscape:groupmode="layer" inkscape:label="${esc(layer)}" fill="none" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round">`);
    for (const sh of list) {
      let col = sh.color.toLowerCase();
      if (col === '#ffffff' || o.black) col = '#000000';
      if (o.color) col = o.color(sh);
      const d = [];
      for (const sub of sh.subs) {
        d.push('M' + X(sub.s[0]) + ' ' + Y(sub.s[1]));
        for (const s of sub.segs) d.push(s[0] === 'L' ? 'L' + X(s[1]) + ' ' + Y(s[2]) : 'C' + X(s[1]) + ' ' + Y(s[2]) + ' ' + X(s[3]) + ' ' + Y(s[4]) + ' ' + X(s[5]) + ' ' + Y(s[6]));
        if (sub.closed) d.push('Z');
      }
      lines.push(sh.fill && !o.allVector ? `<path d="${d.join('')}" fill="${col}" fill-rule="evenodd" stroke="none"/>` : `<path d="${d.join('')}" stroke="${col}"/>`);
    }
    lines.push('</g>');
  }
  lines.push('</svg>');
  return { svg: lines.join('\n'), width: W, height: H, unit: outUnit, bbox: bb, shapes };
}

/* ---------------- laser layout: per-object geometry in output inches, y down ---------------- */
function endOf(sub) { const g = sub.segs[sub.segs.length - 1]; return !g ? sub.s : g[0] === 'L' ? [g[1], g[2]] : [g[5], g[6]]; }
function layout(res, unit) {
  let [outUnit, k] = UNIT_TO[unit] || ['mm', 1];
  if (outUnit === 'mm') k = k / 25.4;
  const bb = bbox(res.shapes); if (!bb) return null;
  const pad = 0.001, W = bb.w * k + 2 * pad, H = bb.h * k + 2 * pad;
  const tx = (x, y) => [(x - bb.x0) * k + pad, (bb.y1 - y) * k + pad];
  const xsub = sub => ({ s: tx(sub.s[0], sub.s[1]), closed: sub.closed, segs: sub.segs.map(g => {
    if (g[0] === 'L') { const p = tx(g[1], g[2]); return ['L', p[0], p[1]]; }
    const a = tx(g[1], g[2]), b = tx(g[3], g[4]), c = tx(g[5], g[6]); return ['C', a[0], a[1], b[0], b[1], c[0], c[1]];
  }) });
  const objs = new Map();
  for (const sh of res.shapes) {
    let o = objs.get(sh.obj);
    if (!o) { o = { id: sh.obj, shapes: [], polys: [], closedPolys: [], hasFill: false, x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity }; objs.set(sh.obj, o); }
    const subs = sh.subs.map(xsub);
    const lines = sh.dash ? dashShape({ subs, dash: sh.dash.map(d => d * k) }) : subs;
    o.shapes.push({ color: sh.color, layer: sh.layer, fill: sh.fill, text: sh.text, subs, lines });
    if (sh.fill) o.hasFill = true;
    for (const sub of subs) {
      const p = flattenSub(sub, 8); if (sub.closed || sh.fill) { p.push(sub.s); o.closedPolys.push(p); }
      o.polys.push(p);
      for (const q of p) { if (q[0] < o.x0) o.x0 = q[0]; if (q[0] > o.x1) o.x1 = q[0]; if (q[1] < o.y0) o.y0 = q[1]; if (q[1] > o.y1) o.y1 = q[1]; }
    }
  }
  return { W, H, k, pad, bb, objs: [...objs.values()] };
}
function revSub(sub) {
  const pts = [sub.s]; for (const g of sub.segs) pts.push(g[0] === 'L' ? [g[1], g[2]] : [g[5], g[6]]);
  const segs = [];
  for (let i = sub.segs.length - 1; i >= 0; i--) { const g = sub.segs[i], to = pts[i]; segs.push(g[0] === 'L' ? ['L', to[0], to[1]] : ['C', g[3], g[4], g[1], g[2], to[0], to[1]]); }
  return { s: pts[pts.length - 1], segs, closed: false };
}
// Join open pieces end to end. Returns closed loops (with the object ids they're made of) and the leftover open chains.
function chainPieces(pieces) {
  const tol = 5e-4, cell = p => [Math.round(p[0] / tol), Math.round(p[1] / tol)];
  const near = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < tol * 1.5;
  const loops = [], rest = [], items = [], idx = new Map();
  for (const pc of pieces) {
    const sub = pc.sub; if (!sub.segs.length) continue;
    const a = sub.s, b = endOf(sub);
    if (near(a, b)) { loops.push({ sub: Object.assign({}, sub, { closed: true }), ids: [pc.id] }); continue; }
    const it = { sub, id: pc.id, a, b, used: false }; items.push(it);
    for (const p of [a, b]) { const c = cell(p).join(); if (!idx.has(c)) idx.set(c, []); idx.get(c).push(it); }
  }
  const find = p => { const [cx, cy] = cell(p); for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) { const l = idx.get((cx + dx) + ',' + (cy + dy)); if (l) for (const it of l) if (!it.used && (near(it.a, p) || near(it.b, p))) return it; } return null; };
  for (const it of items) {
    if (it.used) continue; it.used = true;
    const chain = [it.sub], ids = [it.id]; const start = it.a; let end = it.b, closed = false;
    for (let g = 0; g < 1e6; g++) {
      if (chain.length > 1 && near(end, start)) { closed = true; break; }
      const c = find(end); if (!c) break;
      c.used = true; ids.push(c.id); const rev = !near(c.a, end); chain.push(rev ? revSub(c.sub) : c.sub); end = rev ? c.a : c.b;
    }
    if (closed) loops.push({ sub: { s: chain[0].s, segs: [].concat(...chain.map(c => c.segs)), closed: true }, ids });
    else rest.push(...chain);
  }
  return { loops, rest };
}
function inPoly(p, P) {
  let c = false;
  for (let i = 0, j = P.length - 1; i < P.length; j = i++)
    if ((P[i][1] > p[1]) !== (P[j][1] > p[1]) && p[0] < (P[j][0] - P[i][0]) * (p[1] - P[i][1]) / (P[j][1] - P[i][1]) + P[i][0]) c = !c;
  return c;
}
// Every closed outline made by the objects keep() accepts: closed shapes plus open pieces that chain into loops.
function loops(L, keep) {
  const out = [], open = [];
  for (const o of L.objs) if (keep(o)) for (const sh of o.shapes) {
    if (sh.text || sh.fill) continue;
    for (const sub of sh.subs) { if (!sub.segs.length) continue; if (sub.closed) out.push({ sub, ids: [o.id] }); else open.push({ sub, id: o.id }); }
  }
  out.push(...chainPieces(open).loops);
  for (const l of out) {
    const P = l.poly = flattenSub(l.sub, 16);
    let a = 0, x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
      a += (P[j][0] + P[i][0]) * (P[j][1] - P[i][1]);
      const q = P[i]; if (q[0] < x0) x0 = q[0]; if (q[0] > x1) x1 = q[0]; if (q[1] < y0) y0 = q[1]; if (q[1] > y1) y1 = q[1];
    }
    Object.assign(l, { area: Math.abs(a) / 2, x0, y0, x1, y1 });
  }
  return out.filter(l => l.area > 1e-9);
}
// The region a click lands in. rl = loops of raster lines, al = loops of everything.
// { outer, holes } when the smallest outline around p is all raster, { blocked: true } when it isn't, null when p isn't inside anything.
function findRegion(rl, al, p) {
  const has = (l, q) => q[0] >= l.x0 && q[0] <= l.x1 && q[1] >= l.y0 && q[1] <= l.y1 && inPoly(q, l.poly);
  const smaller = (a, b) => a.area < b.area * (1 - 1e-3);
  let outer = null, tight = null;
  for (const l of rl) if ((!outer || l.area < outer.area) && has(l, p)) outer = l;
  for (const l of al) if ((!tight || l.area < tight.area) && has(l, p)) tight = l;
  if (!outer) return tight ? { blocked: true } : null;
  if (tight && smaller(tight, outer)) return { blocked: true };
  const samples = l => { const P = l.poly, n = P.length; return [P[0], P[Math.floor(n / 3)], P[Math.floor(2 * n / 3)]]; };
  const within = (c, o) => c.x0 >= o.x0 && c.x1 <= o.x1 && c.y0 >= o.y0 && c.y1 <= o.y1 && samples(c).filter(q => inPoly(q, o.poly)).length >= 2;
  const kids = [];
  for (const c of al) if (smaller(c, outer) && within(c, outer) && !kids.some(k => Math.abs(k.area - c.area) < c.area * 1e-3 && Math.abs(k.x0 - c.x0) < 1e-3 && Math.abs(k.y0 - c.y0) < 1e-3)) kids.push(c);
  const holes = kids.filter(c => !kids.some(d => d !== c && smaller(c, d) && within(c, d)));
  return { outer, holes };
}
// Raster parts: their lines are engraved as lines. Solid fills, and regions the user clicked inside, are filled.
const RASTER_LINE = 0.01; // inches
function rasterGeom(L, ras, regions) {
  const fills = [], strokes = [];
  for (const o of L.objs) if (ras.has(o.id)) for (const sh of o.shapes) {
    if (sh.fill && !sh.text) fills.push(sh.subs); else strokes.push(...sh.lines);
  }
  for (const r of regions || []) fills.push([r.outer.sub, ...r.holes.map(h => h.sub)]);
  return { fills, strokes, lineW: RASTER_LINE };
}
const n3 = v => { const s = (Math.round(v * 1e4) / 1e4).toString(); return s === '-0' ? '0' : s; };
function pathD(subs) {
  let d = '';
  for (const sub of subs) {
    d += 'M' + n3(sub.s[0]) + ' ' + n3(sub.s[1]);
    for (const g of sub.segs) d += g[0] === 'L' ? 'L' + n3(g[1]) + ' ' + n3(g[2]) : 'C' + g.slice(1).map(n3).join(' ');
    if (sub.closed) d += 'Z';
  }
  return d;
}
function subBounds(subs, grow) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const add = (x, y) => { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; };
  for (const sub of subs) { add(sub.s[0], sub.s[1]); for (const g of sub.segs) for (let i = 1; i < g.length; i += 2) add(g[i], g[i + 1]); }
  return isFinite(x0) ? { x: x0 - grow, y: y0 - grow, w: x1 - x0 + 2 * grow, h: y1 - y0 + 2 * grow } : null;
}
const tickP = () => new Promise(r => setTimeout(r, 0));
// Render raster geometry to a 1-bit bitmap (rows packed MSB first, 1 = white) in tiles, so 1000 DPI stays within canvas limits.
async function rasterImage(rg, dpi, page) {
  const b = subBounds([].concat(...rg.fills, rg.strokes), rg.lineW); if (!b) return null;
  if (page) { const x1 = Math.min(page.W, b.x + b.w), y1 = Math.min(page.H, b.y + b.h); b.x = Math.max(0, b.x); b.y = Math.max(0, b.y); b.w = x1 - b.x; b.h = y1 - b.y; } // keep the image on the page
  const pw = Math.max(1, Math.ceil(b.w * dpi)), ph = Math.max(1, Math.ceil(b.h * dpi));
  if (pw * ph > 600e6) throw new Error('The raster part is too big for ' + dpi + ' DPI. Pick a lower DPI.');
  const rowB = Math.ceil(pw / 8), bits = new Uint8Array(rowB * ph).fill(255);
  const mkPath = subs => { const p = new Path2D(); for (const s of subs) { p.moveTo(s.s[0], s.s[1]); for (const g of s.segs) g[0] === 'L' ? p.lineTo(g[1], g[2]) : p.bezierCurveTo(g[1], g[2], g[3], g[4], g[5], g[6]); if (s.closed) p.closePath(); } return p; };
  const fillPs = rg.fills.map(mkPath), strokeP = mkPath(rg.strokes);
  const TW = 4096, TH = 2048, cv = document.createElement('canvas');
  cv.width = Math.min(TW, pw); cv.height = Math.min(TH, ph);
  const cx = cv.getContext('2d', { willReadFrequently: true });
  for (let ty = 0; ty < ph; ty += TH) for (let tx = 0; tx < pw; tx += TW) {
    const w = Math.min(TW, pw - tx), h = Math.min(TH, ph - ty);
    cx.setTransform(1, 0, 0, 1, 0, 0); cx.fillStyle = '#fff'; cx.fillRect(0, 0, cv.width, cv.height);
    cx.setTransform(dpi, 0, 0, dpi, -b.x * dpi - tx, -b.y * dpi - ty);
    cx.fillStyle = '#000'; cx.strokeStyle = '#000'; cx.lineWidth = rg.lineW; cx.lineCap = cx.lineJoin = 'round';
    for (const fp of fillPs) cx.fill(fp, 'evenodd');
    if (rg.strokes.length) cx.stroke(strokeP);
    const px = cx.getImageData(0, 0, w, h).data;
    for (let y = 0; y < h; y++) {
      const row = (ty + y) * rowB, src = y * w * 4;
      for (let x = 0; x < w; x++) if (px[src + x * 4] < 128) { const X = tx + x; bits[row + (X >> 3)] &= ~(128 >> (X & 7)); }
    }
    await tickP();
  }
  return { x: b.x, y: b.y, w: pw / dpi, h: ph / dpi, pw, ph, bits };
}
async function deflate(u8) {
  if (typeof CompressionStream === 'undefined') return null;
  const s = new Blob([u8]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}
function hexRGB(h) { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(v => n3(v / 255)).join(' '); }
// o: { raster: Set of object ids, regions: filled regions from findRegion, dpi, color: shape => '#rrggbb', title, rasterAs: 'image' | 'fill' }
async function toPDF(L, o) {
  const PT = 72, n = v => (Math.round(v * 1000) / 1000).toString();
  const X = x => n(x * PT), Y = y => n((L.H - y) * PT);
  const sp = sub => { let s = X(sub.s[0]) + ' ' + Y(sub.s[1]) + ' m\n'; for (const g of sub.segs) s += g[0] === 'L' ? X(g[1]) + ' ' + Y(g[2]) + ' l\n' : X(g[1]) + ' ' + Y(g[2]) + ' ' + X(g[3]) + ' ' + Y(g[4]) + ' ' + X(g[5]) + ' ' + Y(g[6]) + ' c\n'; if (sub.closed) s += 'h\n'; return s; };
  const rg = rasterGeom(L, o.raster, o.regions);
  const parts = []; let img = null;
  if (rg.fills.length || rg.strokes.length) {
    if (o.rasterAs === 'fill') {
      parts.push('0 g 0 G ' + n(rg.lineW * PT) + ' w 1 J 1 j\n');
      for (const g of rg.fills) parts.push(g.map(sp).join('') + 'f*\n');
      if (rg.strokes.length) parts.push(rg.strokes.map(sp).join('') + 'S\n');
    } else {
      img = await rasterImage(rg, o.dpi || 500, L);
      if (img) parts.push('q ' + n(img.w * PT) + ' 0 0 ' + n(img.h * PT) + ' ' + X(img.x) + ' ' + n((L.H - img.y - img.h) * PT) + ' cm /Im1 Do Q\n');
    }
  }
  const byCol = new Map();
  for (const ob of L.objs) if (!o.raster.has(ob.id)) for (const sh of ob.shapes) {
    const c = o.color(sh); if (!byCol.has(c)) byCol.set(c, []);
    byCol.get(c).push(...(sh.fill ? sh.subs.map(s => Object.assign({}, s, { closed: true })) : sh.lines));
  }
  for (const [c, subs] of byCol) parts.push(hexRGB(c) + ' RG 0.072 w 1 J 1 j\n' + subs.map(sp).join('') + 'S\n');
  const enc = new TextEncoder();
  const content = enc.encode(parts.join(''));
  const cz = await deflate(content);
  // assemble
  const chunks = [], offs = []; let len = 0;
  const put = x => { const u = typeof x === 'string' ? enc.encode(x) : x; chunks.push(u); len += u.length; };
  const obj = (num, dict, stream) => { offs[num] = len; put(num + ' 0 obj\n' + dict); if (stream) { put('\nstream\n'); put(stream); put('\nendstream'); } put('\nendobj\n'); };
  put('%PDF-1.4\n'); put(new Uint8Array([37, 226, 227, 207, 211, 10]));
  const title = String(o.title || 'laser').replace(/[^\x20-\x7e]/g, '?').replace(/([\\()])/g, '\\$1');
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  obj(3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + n(L.W * PT) + ' ' + n(L.H * PT) + '] /Contents 4 0 R /Resources << ' + (img ? '/XObject << /Im1 5 0 R >> ' : '') + '>> >>');
  obj(4, '<< /Length ' + (cz || content).length + (cz ? ' /Filter /FlateDecode' : '') + ' >>', cz || content);
  let nObj = 5;
  if (img) {
    const iz = await deflate(img.bits);
    obj(5, '<< /Type /XObject /Subtype /Image /Width ' + img.pw + ' /Height ' + img.ph + ' /ColorSpace /DeviceGray /BitsPerComponent 1 /Length ' + (iz || img.bits).length + (iz ? ' /Filter /FlateDecode' : '') + ' >>', iz || img.bits);
    nObj = 6;
  }
  obj(nObj, '<< /Title (' + title + ') /Producer (DXF to laser converter) >>');
  const xref = len;
  let x = 'xref\n0 ' + (nObj + 1) + '\n0000000000 65535 f \n';
  for (let i = 1; i <= nObj; i++) x += String(offs[i]).padStart(10, '0') + ' 00000 n \n';
  put(x + 'trailer\n<< /Size ' + (nObj + 1) + ' /Root 1 0 R /Info ' + nObj + ' 0 R >>\nstartxref\n' + xref + '\n%%EOF\n');
  const out = new Uint8Array(len); let p = 0; for (const c of chunks) { out.set(c, p); p += c.length; }
  return { bytes: out, raster: img ? { pw: img.pw, ph: img.ph } : null };
}

G.CAD2SVG = { parseDXF, extract, toSVG, bbox, guessUnits, flattenSub, UNIT_TO, hdr, layout, loops, findRegion, inPoly, rasterGeom, pathD, toPDF, RASTER_LINE };
})(typeof window !== 'undefined' ? window : globalThis);

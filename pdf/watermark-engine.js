/* Repeated-layer (watermark) detector and remover for PDFs.
 *
 * Idea:
 *   1. Read each page's content stream and record every paint operation
 *      (text, image XObject, form XObject, vector path, annotation, and the
 *      Optional Content layer it belongs to), with its position, angle, size,
 *      colour and transparency.
 *   2. Fingerprint each item (what it draws + where). Fingerprints that appear
 *      on many pages at the same place are repeated content.
 *   3. Score each repeated cluster with watermark-like features (repeat ratio,
 *      diagonal angle, light colour or transparency, large size, central
 *      position, being inside a layer). Header/footer bands and invisible
 *      (OCR) text are reported but not pre-selected.
 *   4. Remove chosen items at operator level (exact byte spans), together with
 *      their enclosing q..Q or BDC..EMC group when every paint in it is removed.
 *      Annotations are removed from /Annots; layers are hidden via /OCProperties /D /OFF.
 *
 * The pdf-lib namespace is injected: createWatermarkEngine(PDFLib).
 */

const WS = new Set([' ', '\t', '\n', '\r', '\f', '\0']);
const DELIMS = new Set(['(', ')', '<', '>', '[', ']', '{', '}', '/', '%']);

/* ----------------------------- small helpers ----------------------------- */

const IDENT = [1, 0, 0, 1, 0, 0];

function mul(a, b) {
  return [
    a[0] * b[0] + a[1] * b[2],
    a[0] * b[1] + a[1] * b[3],
    a[2] * b[0] + a[3] * b[2],
    a[2] * b[1] + a[3] * b[3],
    a[4] * b[0] + a[5] * b[2] + b[4],
    a[4] * b[1] + a[5] * b[3] + b[5],
  ];
}

function det(m) {
  return m[0] * m[3] - m[1] * m[2];
}

function hashStr(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

function cell(v) {
  return Math.round(v * 40) / 40; // 2.5 % page cells
}

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

function hexToBin(hex) {
  let clean = hex.replace(/[^0-9a-fA-F]/g, '');
  if (clean.length % 2) clean += '0';
  let out = '';
  for (let i = 0; i < clean.length; i += 2) out += String.fromCharCode(parseInt(clean.substr(i, 2), 16));
  return out;
}

function bytesToLatin1(bytes) {
  let s = '';
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
  }
  return s;
}

function latin1ToBytes(s) {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 255;
  return out;
}

/* ------------------------------ tokenizer -------------------------------- */

function skipWs(s, i) {
  while (i < s.length) {
    const c = s[i];
    if (WS.has(c)) i++;
    else if (c === '%') {
      while (i < s.length && s[i] !== '\n' && s[i] !== '\r') i++;
    } else break;
  }
  return i;
}

function readLiteral(s, i) {
  // s[i] === '('
  let depth = 0;
  let out = '';
  for (let j = i; j < s.length; j++) {
    const c = s[j];
    if (c === '\\') {
      const d = s[j + 1];
      if (d === undefined) break;
      if (d >= '0' && d <= '7') {
        let k = j + 1;
        let oct = '';
        while (k < s.length && oct.length < 3 && s[k] >= '0' && s[k] <= '7') oct += s[k++];
        out += String.fromCharCode(parseInt(oct, 8) & 255);
        j = k - 1;
      } else {
        const map = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' };
        out += map[d] !== undefined ? map[d] : d;
        j++;
      }
    } else if (c === '(') {
      depth++;
      if (depth > 1) out += c;
    } else if (c === ')') {
      depth--;
      if (depth === 0) return { tok: { type: 'str', value: out }, end: j + 1 };
      out += c;
    } else {
      out += c;
    }
  }
  return { tok: { type: 'str', value: out }, end: s.length };
}

function readObj(s, i) {
  i = skipWs(s, i);
  const c = s[i];
  if (c === undefined) return null;

  if (c === '/') {
    let j = i + 1;
    while (j < s.length && !WS.has(s[j]) && !DELIMS.has(s[j])) j++;
    return { tok: { type: 'name', value: s.slice(i, j) }, end: j };
  }
  if (c === '(') return readLiteral(s, i);
  if (c === '<' && s[i + 1] === '<') {
    let j = i + 2;
    const items = [];
    while (j < s.length) {
      j = skipWs(s, j);
      if (j >= s.length) break;
      if (s[j] === '>' && s[j + 1] === '>') {
        j += 2;
        break;
      }
      const r = readObj(s, j);
      if (!r) break;
      items.push(r.tok);
      j = r.end;
    }
    return { tok: { type: 'dict', items }, end: j };
  }
  if (c === '<') {
    let j = i + 1;
    let hex = '';
    while (j < s.length && s[j] !== '>') {
      if (!WS.has(s[j])) hex += s[j];
      j++;
    }
    return { tok: { type: 'str', value: hexToBin(hex), hex: true }, end: j + 1 };
  }
  if (c === '[') {
    let j = i + 1;
    const items = [];
    while (j < s.length) {
      j = skipWs(s, j);
      if (j >= s.length) break;
      if (s[j] === ']') {
        j++;
        break;
      }
      const r = readObj(s, j);
      if (!r) break;
      if (r.tok.type !== 'stray') items.push(r.tok);
      j = r.end;
    }
    return { tok: { type: 'arr', items }, end: j };
  }
  if (c === ')' || c === ']' || c === '>' || c === '{' || c === '}') {
    return { tok: { type: 'stray' }, end: i + 1 };
  }
  let j = i;
  while (j < s.length && !WS.has(s[j]) && !DELIMS.has(s[j])) j++;
  if (j === i) j = i + 1;
  const w = s.slice(i, j);
  if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(w)) return { tok: { type: 'num', value: parseFloat(w) }, end: j };
  if (w === 'true' || w === 'false') return { tok: { type: 'bool', value: w }, end: j };
  if (w === 'null') return { tok: { type: 'null' }, end: j };
  return { tok: { type: 'kw', value: w }, end: j };
}

/* Parse a content stream into operator records. Each record keeps its byte
 * span [start, end) so the stream can be rebuilt without that operator. */
export function parseOps(s) {
  const ops = [];
  let i = 0;
  let pending = [];
  let biStart = -1;
  for (;;) {
    const r = readObj(s, i);
    if (!r) break;
    const tokStart = skipWs(s, i);
    i = r.end;
    const t = r.tok;
    if (t.type === 'stray') continue;
    if (t.type === 'kw' && t.value !== 'true' && t.value !== 'false' && t.value !== 'null') {
      if (t.value === 'BI') {
        biStart = tokStart;
        pending = [];
        continue;
      }
      if (t.value === 'ID' && biStart >= 0) {
        const re = /\sEI(?=\s|$)/g;
        re.lastIndex = i;
        const m = re.exec(s);
        const end = m ? m.index + m[0].length : s.length;
        ops.push({ op: 'INLINE_IMAGE', operands: [], start: biStart, end, idx: ops.length });
        biStart = -1;
        pending = [];
        i = end;
        continue;
      }
      const operands = pending;
      pending = [];
      const start = operands.length ? operands[0].start : tokStart;
      ops.push({ op: t.value, operands: operands.map((x) => x.tok), start, end: r.end, idx: ops.length });
    } else {
      pending.push({ tok: t, start: tokStart });
    }
  }
  return ops;
}

/* ------------------------- pure span helpers -------------------------- */

export function mergeSpans(spans) {
  spans.sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const sp of spans) {
    if (sp[1] <= sp[0]) continue;
    const last = out[out.length - 1];
    if (last && sp[0] <= last[1]) last[1] = Math.max(last[1], sp[1]);
    else out.push([sp[0], sp[1]]);
  }
  return out;
}

export function rebuildStream(s, spans) {
  if (!spans.length) return s;
  let out = '';
  let pos = 0;
  for (const [a, b] of spans) {
    if (a > pos) out += s.slice(pos, a);
    pos = Math.max(pos, b);
  }
  out += s.slice(pos);
  return out;
}

/* --------------------------- pdf-lib adapters ---------------------------- */

export function createWatermarkEngine(L) {
  const { PDFName, PDFArray, PDFDict, PDFRef, PDFRawStream, decodePDFRawStream } = L;

  const resolve = (ctx, v) => (v instanceof PDFRef && ctx ? ctx.lookup(v) : v);
  const nameStr = (v) => (v ? String(v).replace(/^\//, '') : '');
  const num = (v, ctx = null) => {
    const r = resolve(ctx, v);
    if (r && typeof r.asNumber === 'function') return r.asNumber();
    if (typeof r === 'number') return r;
    return Number(r) || 0;
  };
  const refStr = (v) => (v instanceof PDFRef ? String(v) : '');

  function resourcesOf(ctx, pageNode) {
    if (typeof pageNode.Resources === 'function') return pageNode.Resources() || null; // inherits from /Pages
    return resolve(ctx, pageNode.get(PDFName.of('Resources'))) || null;
  }

  function resourceEntry(ctx, res, category, name) {
    if (!res) return null;
    const cat = resolve(ctx, res.get(PDFName.of(category)));
    if (!cat || !(cat instanceof PDFDict)) return null;
    const raw = cat.get(PDFName.of(name));
    return { raw, obj: resolve(ctx, raw) };
  }

  // Decoded bytes of a stream (for content streams and form XObjects).
  function streamBytes(obj) {
    if (!obj) return null;
    if (obj instanceof PDFRawStream) {
      try {
        return decodePDFRawStream(obj).decode();
      } catch (_) {
        return obj.contents instanceof Uint8Array ? obj.contents : null;
      }
    }
    // In-memory (not yet saved) content streams: getContentsString() is the decoded text
    if (typeof obj.getContentsString === 'function') return latin1ToBytes(obj.getContentsString());
    if (typeof obj.getContents === 'function') {
      const b = obj.getContents();
      return typeof b === 'string' ? latin1ToBytes(b) : b;
    }
    return obj.contents instanceof Uint8Array ? obj.contents : null;
  }

  // Encoded bytes of a stream (for hashing images without decoding them).
  function rawBytes(obj) {
    if (!obj) return null;
    if (obj.contents instanceof Uint8Array) return obj.contents;
    return streamBytes(obj);
  }

  function pageContentString(ctx, pageNode) {
    const c = resolve(ctx, pageNode.get(PDFName.of('Contents')));
    if (!c) return '';
    const parts = [];
    const list = c instanceof PDFArray ? c.asArray() : [c];
    for (const part of list) {
      const bytes = streamBytes(resolve(ctx, part));
      if (bytes) parts.push(bytesToLatin1(bytes));
    }
    return parts.join('\n');
  }

  function pageBox(page) {
    const b = page.getMediaBox();
    return { x: b.x, y: b.y, w: b.width || 1, h: b.height || 1 };
  }

  /* ------------------------ content interpretation ----------------------- */

  function textOf(tok) {
    return tok && tok.type === 'str' ? tok.value : null;
  }

  function interpretPage(ctx, pageNode, ops, box, pageIndex) {
    const res = resourcesOf(ctx, pageNode);
    const items = [];
    const frames = []; // { kind:'q'|'mc', open, close, items:[], other:false }
    const openFrames = [];
    const gstack = [];
    const btBlocks = new Map(); // bt op idx -> { start, end, shows:[opIdx] }
    let curBt = null;

    let ctm = IDENT.slice();
    let fill = { lum: 0 };
    let alpha = 1;
    let tm = IDENT.slice();
    let tlm = IDENT.slice();
    let fontName = '';
    let fontRef = '';
    let fsize = 1;
    let leading = 0;
    let tr = 0;
    let pathIdx = [];
    let pathGeom = [];
    let pathPts = [];
    const mcOcStack = [];

    const xformPt = (M, x, y) => [M[0] * x + M[2] * y + M[4], M[1] * x + M[3] * y + M[5]];
    const boundsOfPts = (pts) => {
      if (!pts.length) return null;
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const [px, py] of pts) {
        if (px < minX) minX = px;
        if (py < minY) minY = py;
        if (px > maxX) maxX = px;
        if (py > maxY) maxY = py;
      }
      return [minX, minY, maxX, maxY];
    };

    const addItem = (it) => {
      it.id = `${pageIndex}:${items.length}`;
      items.push(it);
      for (const f of openFrames) f.items.push(it.id);
      return it;
    };
    const markOther = () => {
      for (const f of openFrames) f.other = true;
    };
    const currentOcg = () => (mcOcStack.length ? mcOcStack[mcOcStack.length - 1] : '');

    const normPos = (x, y) => ({
      nx: clamp01((x - box.x) / box.w),
      ny: clamp01(1 - (y - box.y) / box.h),
    });

    const makeTextItem = (text, opIdx) => {
      const M = mul(tm, ctm);
      const { nx, ny } = normPos(M[4], M[5]);
      const size = fsize * Math.sqrt(Math.abs(det(M)));
      const angle = (Math.atan2(M[1], M[0]) * 180) / Math.PI;
      const sample = text;
      const estCharW = (ch) => {
        if (ch >= 'A' && ch <= 'Z') return 0.72;
        if ('ilIjt.,:;\'!|()[] '.includes(ch)) return 0.30;
        if ('mwMW'.includes(ch)) return 0.85;
        return 0.54;
      };
      let rawW = 0;
      for (let k = 0; k < sample.length; k++) rawW += estCharW(sample[k]);
      const estW = Math.max(fsize * 0.6, rawW * fsize);
      const ty0 = -0.22 * fsize;
      const ty1 = 0.85 * fsize;
      const quad = [
        xformPt(M, 0, ty0),
        xformPt(M, estW, ty0),
        xformPt(M, estW, ty1),
        xformPt(M, 0, ty1),
      ];
      const it = addItem({
        kind: 'text',
        opIdx,
        bt: curBt,
        font: fontRef || fontName,
        sample,
        sig: hashStr(`${fontRef || fontName}|${sample}`),
        nx,
        ny,
        angle,
        size,
        cover: 0,
        lum: fill.lum,
        alpha,
        invisible: tr === 3,
        ocg: currentOcg(),
        spanOps: [opIdx],
        bounds: boundsOfPts(quad),
        quad,
      });
      if (curBt !== null) btBlocks.get(curBt).shows.push(opIdx);
      return it;
    };

    const ensureBt = (idx) => {
      if (!btBlocks.has(idx)) btBlocks.set(idx, { start: idx, end: idx, shows: [] });
      return btBlocks.get(idx);
    };

    for (const op of ops) {
      const o = op.operands;
      const n = (k) => (o[k] && o[k].type === 'num' ? o[k].value : 0);
      switch (op.op) {
        case 'q': {
          gstack.push({ ctm: ctm.slice(), fill: { ...fill }, alpha });
          const f = { kind: 'q', open: op.idx, close: -1, items: [], other: false };
          frames.push(f);
          openFrames.push(f);
          break;
        }
        case 'Q': {
          const st = gstack.pop();
          if (st) {
            ctm = st.ctm;
            fill = st.fill;
            alpha = st.alpha;
          }
          for (let k = openFrames.length - 1; k >= 0; k--) {
            if (openFrames[k].kind === 'q') {
              openFrames[k].close = op.idx;
              openFrames.splice(k, 1);
              break;
            }
          }
          break;
        }
        case 'cm':
          ctm = mul([n(0), n(1), n(2), n(3), n(4), n(5)], ctm);
          break;
        case 'gs': {
          const name = nameStr(o[0] && o[0].value);
          const eg = resourceEntry(ctx, res, 'ExtGState', name);
          if (eg && eg.obj && eg.obj.get) {
            const ca = eg.obj.get(PDFName.of('ca'));
            if (ca !== undefined) alpha = num(ca, ctx);
          }
          break;
        }
        case 'rg':
          fill = { lum: 0.299 * n(0) + 0.587 * n(1) + 0.114 * n(2) };
          break;
        case 'g':
          fill = { lum: n(0) };
          break;
        case 'k': {
          const c = n(0), m = n(1), yy = n(2), kk = n(3);
          const r = (1 - c) * (1 - kk), g = (1 - m) * (1 - kk), b = (1 - yy) * (1 - kk);
          fill = { lum: 0.299 * r + 0.587 * g + 0.114 * b };
          break;
        }
        case 'BT':
          tm = IDENT.slice();
          tlm = IDENT.slice();
          curBt = op.idx;
          ensureBt(op.idx).end = op.idx;
          break;
        case 'ET':
          if (curBt !== null) {
            btBlocks.get(curBt).end = op.idx;
          }
          curBt = null;
          break;
        case 'Tf':
          fontName = nameStr(o[0] && o[0].value);
          fsize = n(1) || 1;
          {
            const fe = resourceEntry(ctx, res, 'Font', fontName);
            fontRef = fe ? refStr(fe.raw) : '';
          }
          break;
        case 'TL':
          leading = n(0);
          break;
        case 'Tr':
          tr = n(0);
          break;
        case 'Td':
          tlm = mul([1, 0, 0, 1, n(0), n(1)], tlm);
          tm = tlm.slice();
          break;
        case 'TD':
          leading = -n(1);
          tlm = mul([1, 0, 0, 1, n(0), n(1)], tlm);
          tm = tlm.slice();
          break;
        case 'Tm':
          tlm = [n(0), n(1), n(2), n(3), n(4), n(5)];
          tm = tlm.slice();
          break;
        case 'T*':
          tlm = mul([1, 0, 0, 1, 0, -leading], tlm);
          tm = tlm.slice();
          break;
        case 'Tj':
        case "'":
        case '"': {
          if (op.op !== 'Tj') {
            tlm = mul([1, 0, 0, 1, 0, -leading], tlm);
            tm = tlm.slice();
          }
          const strTok = o[o.length - 1];
          const text = textOf(strTok);
          if (curBt !== null && text !== null) makeTextItem(text, op.idx);
          break;
        }
        case 'TJ': {
          const arr = o[0];
          if (curBt !== null && arr && arr.items) {
            const parts = arr.items.filter((t) => t.type === 'str').map((t) => t.value);
            if (parts.length) makeTextItem(parts.join(''), op.idx);
          }
          break;
        }
        case 'Do': {
          const name = nameStr(o[0] && o[0].value);
          const xe = resourceEntry(ctx, res, 'XObject', name);
          const obj = xe && xe.obj;
          const subtype = obj && obj.dict ? nameStr(obj.dict.get(PDFName.of('Subtype'))) : '';
          const bytes = obj ? rawBytes(obj) : null;
          const sig = bytes ? `${bytes.length}:${hashStr(bytesToLatin1(bytes.subarray(0, 4096)))}` : refStr(xe && xe.raw) || name;
          const cx = ctm[4] + 0.5 * (ctm[0] + ctm[2]);
          const cy = ctm[5] + 0.5 * (ctm[1] + ctm[3]);
          const { nx, ny } = normPos(cx, cy);
          const area = Math.abs(det(ctm));
          const quad = [
            xformPt(ctm, 0, 0),
            xformPt(ctm, 1, 0),
            xformPt(ctm, 1, 1),
            xformPt(ctm, 0, 1),
          ];
          addItem({
            kind: subtype === 'Form' ? 'form' : 'image',
            opIdx: op.idx,
            sig: `${subtype || 'x'}:${sig}`,
            ref: refStr(xe && xe.raw),
            nx,
            ny,
            angle: (Math.atan2(ctm[1], ctm[0]) * 180) / Math.PI,
            size: Math.sqrt(area),
            cover: area / (box.w * box.h),
            lum: 0.5,
            alpha,
            invisible: false,
            ocg: currentOcg(),
            spanOps: [op.idx],
            bounds: boundsOfPts(quad),
            quad,
          });
          break;
        }
        case 'BDC':
        case 'BMC': {
          let ocRef = '';
          if (op.op === 'BDC' && o[0] && nameStr(o[0].value) === 'OC' && o[1] && o[1].type === 'name') {
            const pe = resourceEntry(ctx, res, 'Properties', nameStr(o[1].value));
            ocRef = pe ? refStr(pe.raw) : '';
          }
          mcOcStack.push(ocRef);
          const f = { kind: 'mc', open: op.idx, close: -1, items: [], other: false, ocg: ocRef };
          frames.push(f);
          openFrames.push(f);
          break;
        }
        case 'EMC': {
          mcOcStack.pop();
          for (let k = openFrames.length - 1; k >= 0; k--) {
            if (openFrames[k].kind === 'mc') {
              openFrames[k].close = op.idx;
              openFrames.splice(k, 1);
              break;
            }
          }
          break;
        }
        case 'INLINE_IMAGE':
          markOther();
          break;
        case 'sh':
          markOther();
          break;
        case 'm':
        case 'l':
        case 'c':
        case 'v':
        case 'y':
        case 're':
        case 'h':
          pathIdx.push(op.idx);
          {
            // Read-only user-space points for preview highlighting
            if (op.op === 'm' || op.op === 'l') pathPts.push(xformPt(ctm, n(0), n(1)));
            else if (op.op === 'c') {
              pathPts.push(xformPt(ctm, n(0), n(1)), xformPt(ctm, n(2), n(3)), xformPt(ctm, n(4), n(5)));
            } else if (op.op === 'v' || op.op === 'y') {
              pathPts.push(xformPt(ctm, n(0), n(1)), xformPt(ctm, n(2), n(3)));
            } else if (op.op === 're') {
              const rx = n(0), ry = n(1), rw = n(2), rh = n(3);
              pathPts.push(
                xformPt(ctm, rx, ry),
                xformPt(ctm, rx + rw, ry),
                xformPt(ctm, rx + rw, ry + rh),
                xformPt(ctm, rx, ry + rh)
              );
            }
            // Geometry for signature: transformed by CTM, rounded
            const P = (x, y) => {
              const dx = ctm[0] * x + ctm[2] * y + ctm[4];
              const dy = ctm[1] * x + ctm[3] * y + ctm[5];
              const p = normPos(dx, dy);
              return `${Math.round(p.nx * 200)},${Math.round(p.ny * 200)}`;
            };
            if (op.op === 'm' || op.op === 'l') pathGeom.push(`${op.op}${P(n(0), n(1))}`);
            else if (op.op === 're') pathGeom.push(`re${P(n(0), n(1))}${Math.round(n(2) * 100)}x${Math.round(n(3) * 100)}`);
            else pathGeom.push(op.op);
          }
          break;
        case 'f':
        case 'F':
        case 'f*':
        case 'S':
        case 's':
        case 'B':
        case 'B*':
        case 'b':
        case 'b*':
        case 'n': {
          if (pathIdx.length) {
            const dimsX = pathGeom;
            const sig = hashStr(dimsX.join('|'));
            // approximate centre from the path points
            let sx = 0, sy = 0, cnt = 0;
            for (const g of dimsX) {
              const m = g.match(/^(?:m|l|re)(-?\d+),(-?\d+)/);
              if (m) {
                sx += +m[1];
                sy += +m[2];
                cnt++;
              }
            }
            const nx = cnt ? clamp01(sx / cnt / 200) : 0.5;
            const ny = cnt ? clamp01(sy / cnt / 200) : 0.5;
            const isClip = op.idx > 0 && (ops[op.idx - 1].op === 'W' || ops[op.idx - 1].op === 'W*');
            addItem({
              kind: 'path',
              opIdx: op.idx,
              sig,
              nx,
              ny,
              angle: 0,
              size: 0,
              cover: 0,
              lum: fill.lum,
              alpha,
              invisible: op.op === 'n',
              isClip,
              ocg: currentOcg(),
              spanOps: [...pathIdx, op.idx],
              bounds: boundsOfPts(pathPts),
            });
            pathIdx = [];
            pathGeom = [];
            pathPts = [];
          }
          break;
        }
        default:
          break;
      }
    }

    // BT block end indices (ET missing -> last op)
    for (const b of btBlocks.values()) if (b.end < b.start) b.end = b.start;

    return { items, frames, btBlocks, ops };
  }

  function analyzeAnnotations(ctx, page, box, pageIndex) {
    const annots = resolve(ctx, page.node.get(PDFName.of('Annots')));
    const out = [];
    if (!annots || !(annots instanceof PDFArray)) return out;
    annots.asArray().forEach((raw, k) => {
      const d = resolve(ctx, raw);
      if (!d || !(d instanceof PDFDict)) return;
      const subtype = nameStr(d.get(PDFName.of('Subtype')));
      if (subtype === 'Link' || subtype === 'Widget' || subtype === 'Popup') return;
      const cRaw = d.get(PDFName.of('Contents'));
      const contents = cRaw && typeof cRaw.decodeText === 'function' ? cRaw.decodeText() : '';
      const rectArr = resolve(ctx, d.get(PDFName.of('Rect')));
      let nx = 0.5, ny = 0.5, w = 0, h = 0, bounds = null;
      if (rectArr && rectArr.asArray) {
        const r = rectArr.asArray().map((v) => num(v, ctx));
        if (r.length === 4) {
          const minX = Math.min(r[0], r[2]), maxX = Math.max(r[0], r[2]);
          const minY = Math.min(r[1], r[3]), maxY = Math.max(r[1], r[3]);
          bounds = [minX, minY, maxX, maxY];
          const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
          nx = clamp01((cx - box.x) / box.w);
          ny = clamp01(1 - (cy - box.y) / box.h);
          w = maxX - minX;
          h = maxY - minY;
        }
      }
      out.push({
        kind: 'annot',
        id: `${pageIndex}:a${k}`,
        annotRef: refStr(raw),
        subtype,
        sample: contents,
        sig: hashStr(`${subtype}|${contents}`),
        nx,
        ny,
        angle: 0,
        size: Math.max(w, h),
        cover: (w * h) / (box.w * box.h),
        lum: 0.5,
        alpha: 1,
        invisible: false,
        ocg: '',
        spanOps: [],
        bounds,
      });
    });
    return out;
  }

  /* -------------------------------- analysis ----------------------------- */

  function analyzeDocument(doc) {
    const ctx = doc.context;
    const pages = doc.getPages();
    const perPage = [];
    pages.forEach((page, pageIndex) => {
      const box = pageBox(page);
      const s = pageContentString(ctx, page.node);
      const ops = parseOps(s);
      const interp = interpretPage(ctx, page.node, ops, box, pageIndex);
      const annots = analyzeAnnotations(ctx, page, box, pageIndex);
      perPage.push({ page, pageIndex, box, s, ...interp, annots });
    });

    // Layer names and hidden (/OFF) state from catalog
    const layerNames = new Map();
    const offRefs = new Set();
    const ocp = resolve(ctx, doc.catalog.get(PDFName.of('OCProperties')));
    if (ocp && ocp instanceof PDFDict) {
      const ocgs = resolve(ctx, ocp.get(PDFName.of('OCGs')));
      if (ocgs && ocgs.asArray) {
        for (const raw of ocgs.asArray()) {
          const g = resolve(ctx, raw);
          const nm = g && g.get ? g.get(PDFName.of('Name')) : null;
          layerNames.set(refStr(raw), nm && nm.decodeText ? nm.decodeText() : refStr(raw));
        }
      }
      const d = resolve(ctx, ocp.get(PDFName.of('D')));
      if (d && d instanceof PDFDict) {
        const off = resolve(ctx, d.get(PDFName.of('OFF')));
        if (off && off instanceof PDFArray) {
          for (const raw of off.asArray()) offRefs.add(refStr(raw));
        }
      }
    }

    const N = pages.length;
    const all = [];
    for (const pa of perPage) {
      for (const it of pa.items) all.push({ ...it, pageIndex: pa.pageIndex });
      for (const an of pa.annots) all.push({ ...an, pageIndex: pa.pageIndex });
    }

    const clusters = buildClusters(all, N);
    const layers = buildLayers(all, N, layerNames, offRefs);
    return { N, perPage, all, clusters, layers, layerNames, offRefs };
  }

  function clusterKey(it) {
    const cx = cell(it.nx), cy = cell(it.ny);
    const ang = Math.round(it.angle / 5) * 5;
    const sz = Math.round(it.size / 2) * 2;
    if (it.kind === 'annot') return `a|${it.subtype}|${it.sig}|${cx},${cy}`;
    if (it.kind === 'text') return `t|${it.sig}|${cx},${cy}|${ang}|${sz}`;
    if (it.kind === 'path') return `p|${it.sig}|${cx},${cy}`;
    return `${it.kind}|${it.sig}|${cx},${cy}|${ang}|${sz}`;
  }

  function buildClusters(all, N) {
    const map = new Map();
    for (const it of all) {
      const key = clusterKey(it);
      let c = map.get(key);
      if (!c) {
        c = {
          key,
          kind: it.kind,
          sample: it.sample || it.subtype || it.kind,
          items: [],
          pages: new Set(),
          sumAngle: 0,
          sumLum: 0,
          sumAlpha: 0,
          sumSize: 0,
          sumCover: 0,
          central: 0,
          band: 0,
          invisible: 0,
        };
        map.set(key, c);
      }
      c.items.push(it.id);
      c.pages.add(it.pageIndex);
      c.sumAngle += it.angle;
      c.sumLum += it.lum;
      c.sumAlpha += it.alpha;
      c.sumSize += it.size;
      c.sumCover += it.cover;
      if (Math.abs(it.nx - 0.5) < 0.3 && Math.abs(it.ny - 0.5) < 0.3) c.central++;
      if (it.ny < 0.08 || it.ny > 0.92) c.band++;
      if (it.invisible) c.invisible++;
    }
    const out = [];
    for (const c of map.values()) {
      if (c.pages.size < 2) continue; // must repeat across pages
      out.push(scoreCluster(c, N));
    }
    out.sort((a, b) => b.score - a.score || b.pages.size - a.pages.size);
    return out;
  }

  function summarise(c) {
    const n = c.items.length;
    return {
      key: c.key,
      kind: c.kind,
      sample: c.sample,
      pages: c.pages,
      pageCount: c.pages.size,
      items: c.items,
      angle: c.sumAngle / n,
      lum: c.sumLum / n,
      alpha: c.sumAlpha / n,
      size: c.sumSize / n,
      cover: c.sumCover / n,
      centralRatio: c.central / n,
      bandRatio: c.band / n,
      invisibleRatio: c.invisible / n,
    };
  }

  function scoreCluster(c, N) {
    const s = summarise(c);
    const ratio = s.pageCount / N;
    const repeat = clamp01((ratio - 0.25) / 0.65);
    const a = Math.abs(((s.angle % 90) + 90) % 90);
    const diagonal = s.kind === 'text' || s.kind === 'image' || s.kind === 'form' ? (a > 8 && a < 82 ? 1 : 0) : 0;
    const light = s.lum >= 0.6 || s.alpha < 0.75 ? 1 : 0;
    const large = s.size >= 18 || s.cover >= 0.15 ? 1 : 0;
    const central = s.centralRatio >= 0.6 ? 1 : 0;
    const score = clamp01(0.4 * repeat + 0.2 * diagonal + 0.15 * light + 0.15 * large + 0.1 * central);

    let category = 'ignore';
    let preselect = false;
    if (s.bandRatio >= 0.6 && ratio >= 0.5) category = 'header-footer';
    else if (s.invisibleRatio >= 0.6) category = 'hidden-text';
    else if (score >= 0.6 && ratio >= 0.5) {
      category = 'watermark';
      preselect = true;
    } else if (score >= 0.4 && ratio >= 0.3) category = 'repeated';
    return { ...s, ratio, score, category, preselect, features: { repeat, diagonal, light, large, central } };
  }

  function buildLayers(all, N, layerNames, offRefs = new Set()) {
    const map = new Map();
    for (const it of all) {
      if (!it.ocg) continue;
      let l = map.get(it.ocg);
      if (!l) {
        l = { ocgRef: it.ocg, name: layerNames.get(it.ocg) || it.ocg, items: [], pages: new Set() };
        map.set(it.ocg, l);
      }
      l.items.push(it.id);
      l.pages.add(it.pageIndex);
    }
    const out = [];
    for (const l of map.values()) {
      const ratio = l.pages.size / N;
      const hidden = offRefs.has(l.ocgRef);
      const preselect = !hidden && l.pages.size >= 2 && ratio >= 0.5;
      out.push({
        ...l,
        hidden,
        pageCount: l.pages.size,
        ratio,
        category: hidden ? 'hidden-layer' : preselect ? 'watermark-layer' : 'layer',
        preselect,
      });
    }
    out.sort((a, b) => b.pageCount - a.pageCount);
    return out;
  }

  /* -------------------------------- removal ------------------------------ */

  /* Decide which content spans to delete for one page. */
  function contentDeletions(pa, removeIds) {
    const removeSet = new Set(removeIds);
    const ops = pa.ops;
    const itemByOp = new Map();
    for (const it of pa.items) if (it.opIdx !== undefined) itemByOp.set(it.opIdx, it);
    const spans = [];

    // Text: delete whole BT..ET if every show in the block is removed, else only the show ops
    const btDone = new Set();
    for (const it of pa.items) {
      if (!removeSet.has(it.id) || it.kind !== 'text') continue;
      const bt = it.bt;
      const block = bt !== null && bt !== undefined ? pa.btBlocks.get(bt) : null;
      if (block && !btDone.has(bt)) {
        const allRemoved = block.shows.every((opIdx) => {
          const sib = itemByOp.get(opIdx);
          return sib && removeSet.has(sib.id);
        });
        if (allRemoved) {
          btDone.add(bt);
          spans.push([ops[block.start].start, ops[block.end].end]);
          continue;
        }
      }
      for (const oi of it.spanOps) spans.push([ops[oi].start, ops[oi].end]);
    }

    // Images, forms, paths: their own operators
    for (const it of pa.items) {
      if (!removeSet.has(it.id) || it.kind === 'text') continue;
      for (const oi of it.spanOps) spans.push([ops[oi].start, ops[oi].end]);
    }

    // Groups (q..Q and BDC..EMC): delete when every paint inside is removed
    for (const f of pa.frames) {
      if (f.close < 0 || f.other || f.items.length === 0) continue;
      if (f.items.every((id) => removeSet.has(id))) {
        spans.push([ops[f.open].start, ops[f.close].end]);
      }
    }
    return mergeSpans(spans);
  }

  /* Apply removals to the document in place. selection = Set of item ids,
   * annotation ids, and layer ocg refs to hide. Returns a report. */
  function applyRemoval(doc, analysis, { itemIds = [], layerRefs = [] } = {}) {
    const ctx = doc.context;
    const chosen = new Set(itemIds);
    const report = { pagesChanged: 0, contentBytesBefore: 0, contentBytesAfter: 0, annotsRemoved: 0, layersHidden: 0 };

    for (const pa of analysis.perPage) {
      const removeIds = pa.items.filter((it) => chosen.has(it.id)).map((it) => it.id);
      const annotRefs = new Set(pa.annots.filter((an) => chosen.has(an.id)).map((an) => an.annotRef));

      if (removeIds.length) {
        const spans = contentDeletions(pa, removeIds);
        if (spans.length) {
          const newStr = rebuildStream(pa.s, spans);
          report.contentBytesBefore += pa.s.length;
          report.contentBytesAfter += newStr.length;
          const stream = ctx.flateStream(latin1ToBytes(newStr));
          const ref = ctx.register(stream);
          pa.page.node.set(PDFName.of('Contents'), ref);
          report.pagesChanged++;
        }
      }

      if (annotRefs.size) {
        const arr = resolve(ctx, pa.page.node.get(PDFName.of('Annots')));
        if (arr && arr instanceof PDFArray) {
          for (let k = arr.size() - 1; k >= 0; k--) {
            if (annotRefs.has(refStr(arr.get(k)))) {
              arr.remove(k);
              report.annotsRemoved++;
            }
          }
        }
      }
    }

    if (layerRefs.length) report.layersHidden = hideLayers(doc, layerRefs);
    return report;
  }

  function hideLayers(doc, ocgRefs) {
    const ctx = doc.context;
    let ocp = resolve(ctx, doc.catalog.get(PDFName.of('OCProperties')));
    if (!ocp || !(ocp instanceof PDFDict)) return 0;
    let d = resolve(ctx, ocp.get(PDFName.of('D')));
    if (!d || !(d instanceof PDFDict)) return 0;
    let off = resolve(ctx, d.get(PDFName.of('OFF')));
    if (!off || !(off instanceof PDFArray)) {
      off = ctx.obj([]);
      d.set(PDFName.of('OFF'), off);
    }
    const present = new Set(off.asArray().map((r) => refStr(r)));
    let added = 0;
    const ocgs = resolve(ctx, ocp.get(PDFName.of('OCGs')));
    for (const want of ocgRefs) {
      if (present.has(want)) continue;
      const found = ocgs && ocgs.asArray ? ocgs.asArray().find((r) => refStr(r) === want) : null;
      if (found) {
        off.push(found);
        present.add(want);
        added++;
      }
    }
    return added;
  }

  /* Force a specific Optional Content layer ON in a preview clone so hidden (/OFF) layers can be inspected. */
  function showLayerInClone(doc, ocgRef) {
    const ctx = doc.context;
    const ocp = resolve(ctx, doc.catalog.get(PDFName.of('OCProperties')));
    if (!ocp || !(ocp instanceof PDFDict)) return;
    const d = resolve(ctx, ocp.get(PDFName.of('D')));
    if (!d || !(d instanceof PDFDict)) return;
    const off = resolve(ctx, d.get(PDFName.of('OFF')));
    if (off && off instanceof PDFArray) {
      for (let k = off.size() - 1; k >= 0; k--) {
        if (refStr(off.get(k)) === ocgRef) off.remove(k);
      }
    }
    let on = resolve(ctx, d.get(PDFName.of('ON')));
    if (!on || !(on instanceof PDFArray)) {
      on = ctx.obj([]);
      d.set(PDFName.of('ON'), on);
    }
    const present = new Set(on.asArray().map((r) => refStr(r)));
    if (!present.has(ocgRef)) {
      const ocgs = resolve(ctx, ocp.get(PDFName.of('OCGs')));
      const found = ocgs && ocgs.asArray ? ocgs.asArray().find((r) => refStr(r) === ocgRef) : null;
      if (found) on.push(found);
    }
  }

  /* Rebuild a string with exact [start, end, replacement] edits (non-overlapping). */
  function applyStreamEdits(s, edits) {
    if (!edits.length) return s;
    edits.sort((a, b) => a[0] - b[0]);
    const out = [];
    let pos = 0;
    for (const [a, b, rep] of edits) {
      if (b <= pos || b <= a) continue;
      const start = Math.max(a, pos);
      if (start > pos) out.push(s.slice(pos, start));
      if (rep) out.push(rep);
      pos = b;
    }
    out.push(s.slice(pos));
    return out.join('');
  }

  /* Build a non-mutating 1-page PDF containing only the selected item(s) or layer
   * from original sourceBytes so PDF.js can render a faithful isolated preview. */
  async function buildIsolatedPagePdf(sourceBytes, { pageIndex = 0, itemIds = [], layerOcgRef = '' } = {}) {
    const clone = await L.PDFDocument.load(sourceBytes, { ignoreEncryption: false });
    const pages = clone.getPages();
    if (pageIndex < 0 || pageIndex >= pages.length) {
      throw new Error(`Page index ${pageIndex} out of range`);
    }
    const ctx = clone.context;
    const page = pages[pageIndex];
    const box = pageBox(page);
    const s = pageContentString(ctx, page.node);
    const ops = parseOps(s);
    const interp = interpretPage(ctx, page.node, ops, box, pageIndex);
    const annots = analyzeAnnotations(ctx, page, box, pageIndex);

    const keepIds = new Set(itemIds);
    const keepItems = [];
    for (const it of interp.items) {
      if (layerOcgRef ? it.ocg === layerOcgRef : keepIds.has(it.id)) keepItems.push(it);
    }
    const keepItemIdSet = new Set(keepItems.map((it) => it.id));
    const keepAnnotRefs = new Set(
      annots.filter((an) => !layerOcgRef && keepIds.has(an.id)).map((an) => an.annotRef)
    );

    const edits = [];
    for (const it of interp.items) {
      if (keepItemIdSet.has(it.id)) continue;
      if (it.kind === 'path' && it.isClip) continue; // preserve clipping paths so kept items stay clipped
      if (it.kind === 'text') {
        const opObj = ops[it.opIdx];
        const rep = opObj && (opObj.op === "'" || opObj.op === '"') ? ' T* ' : '';
        edits.push([opObj.start, opObj.end, rep]);
      } else {
        for (const oi of it.spanOps) {
          edits.push([ops[oi].start, ops[oi].end, '']);
        }
      }
    }
    // Strip inline images & shadings outside the isolated target
    for (const op of ops) {
      if (op.op === 'INLINE_IMAGE' || op.op === 'sh') {
        edits.push([op.start, op.end, '']);
      }
    }

    if (edits.length) {
      const nextStr = applyStreamEdits(s, edits);
      const stream = ctx.flateStream(latin1ToBytes(nextStr));
      const ref = ctx.register(stream);
      page.node.set(PDFName.of('Contents'), ref);
    }

    const annotArr = resolve(ctx, page.node.get(PDFName.of('Annots')));
    if (annotArr && annotArr instanceof PDFArray) {
      for (let k = annotArr.size() - 1; k >= 0; k--) {
        if (!keepAnnotRefs.has(refStr(annotArr.get(k)))) annotArr.remove(k);
      }
    }

    if (layerOcgRef) showLayerInClone(clone, layerOcgRef);

    // Drop every other page via removePage so catalog /OCProperties stays intact
    for (let k = pages.length - 1; k >= 0; k--) {
      if (k !== pageIndex) clone.removePage(k);
    }

    const hasVisibleInk =
      keepAnnotRefs.size > 0 || keepItems.some((it) => !it.invisible);
    const bytes = await clone.save();
    return { bytes, hasVisibleInk, keptCount: keepItems.length + keepAnnotRefs.size };
  }

  /* Re-analysis helper for verification: how many clusters still look like watermarks. */
  function remainingWatermarks(analysis) {
    return analysis.clusters.filter((c) => c.category === 'watermark').length;
  }

  return {
    analyzeDocument,
    applyRemoval,
    hideLayers,
    remainingWatermarks,
    buildIsolatedPagePdf,
    parseOps,
  };
}

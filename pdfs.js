/* Đọc PDF, chuyển trang PDF thành ảnh và nén PDF. Thư viện chỉ nạp khi có tệp PDF. */
(() => {
const DPI = 200, MAX_SIDE = 4000;
/* dpi: độ nét tối đa của ảnh nằm trong trang; q: chất lượng JPEG */
const LEVEL = [{ dpi: 200, q: .82 }, { dpi: 150, q: .72 }, { dpi: 110, q: .55 }];
const STOP = () => new Error('dừng');
let stopped = false, rendering = null;

/* ---------- Nạp thư viện ---------- */
const loaded = {};
const script = src => loaded[src] ??= new Promise((ok, no) => {
  const s = document.createElement('script'); s.src = src; s.onload = ok;
  s.onerror = () => { delete loaded[src]; s.remove(); no(new Error('Không nạp được phần đọc PDF, hãy tải lại trang')); }; document.head.append(s);
});
const bytesOf = b64 => Uint8Array.from(atob(b64), c => c.charCodeAt(0));
const DIR = { cMapUrl: 'cmaps/', standardFontDataUrl: 'standard_fonts/', wasmUrl: 'wasm/' };
class Data { async fetch({ kind, filename }) { const d = self.PdfData[DIR[kind] + filename]; if (!d) throw new Error(`Thiếu ${filename}`); return bytesOf(d); } }

let engine;
const start = () => engine ??= (async () => {
  await Promise.all([script('lib/pdf.js'), script('lib/pdf-data.js')]);
  /* Mở trang bằng file:// thì trình duyệt không cho tạo worker, khi đó đọc PDF ngay trên trang. */
  let port = null;
  if (location.protocol !== 'file:') try {
    port = new Worker('lib/pdf-worker.js');
    await new Promise((ok, no) => { port.addEventListener('message', ok, { once: true }); port.addEventListener('error', no, { once: true }); setTimeout(no, 15000); });
  } catch { port?.terminate(); port = null; }
  if (!port) await script('lib/pdf-worker.js');
  return new PdfJs.PDFWorker(port ? { port } : {});
})().catch(e => { engine = null; throw e; });

/* password(wrong) trả về mật khẩu, hoặc null nếu người dùng thôi */
async function open(t, password) {
  const worker = await start(), task = PdfJs.getDocument({
    data: new Uint8Array(await t.file.arrayBuffer()), worker, password: t.password, BinaryDataFactory: Data, useWorkerFetch: false, disableWorkerRendering: true, verbosity: 0,
    ...DIR,
  });
  let locked = false;
  task.onPassword = async (reply, why) => {
    locked = true;
    const p = password ? await password(why === PdfJs.PasswordResponses.INCORRECT_PASSWORD) : null;
    if (p == null) reply(new Error('locked')); else { t.password = p; reply(p); }
  };
  try { return await task.promise; } catch (e) {
    task.destroy().catch(() => {});
    if (locked) { t.password = undefined; throw Object.assign(new Error('PDF có mật khẩu, chưa mở được'), { locked }); }
    throw new Error('Không đọc được PDF, tệp có thể bị hỏng');
  }
}
const close = doc => doc.loadingTask.destroy().catch(() => {});

/* Chữ ký số luôn ghi /ByteRange dạng chữ thường trong tệp, nên chỉ cần dò chuỗi này. */
async function signed(file) {
  const key = '/ByteRange', dec = new TextDecoder('latin1'); let tail = '';
  for (let o = 0; o < file.size; o += 8e6) {
    const s = tail + dec.decode(await file.slice(o, o + 8e6).arrayBuffer()); if (s.includes(key)) return true; tail = s.slice(-key.length);
  }
  return false;
}
async function info(t) {
  const sign = await signed(t.file);
  try { const doc = await open(t); const pages = doc.numPages; close(doc); return { sign, pages }; }
  catch (e) { if (e.locked) return { sign, locked: true }; throw e; }
}

/* ---------- Trang thành ảnh ---------- */
async function render(page, scale) {
  const vp = page.getViewport({ scale }), c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(vp.width)); c.height = Math.max(1, Math.round(vp.height));
  const job = rendering = page.render({ canvas: c, viewport: vp, background: '#fff' });
  try { await job.promise; } finally { rendering = null; }
  return c;
}
async function thumb(doc, n, width) {
  const page = await doc.getPage(n), c = await render(page, width / page.getViewport({ scale: 1 }).width); page.cleanup(); return c;
}
/* choose(tổng số trang) trả về danh sách trang cần lấy */
async function images(t, choose, limit, password, progress) {
  stopped = false;
  const doc = await open(t, password), out = [];
  try {
    const pages = choose(doc.numPages); if (!pages.length) throw new Error('Lượt này đã đủ trang, để lượt sau');
    const digits = Math.max(2, String(doc.numPages).length);
    for (const [i, n] of pages.entries()) {
      if (stopped) throw STOP();
      const page = await doc.getPage(n), v = page.getViewport({ scale: 1 });
      const c = await render(page, Math.min(DPI / 72, MAX_SIDE / Math.max(v.width, v.height)));
      if (stopped) throw STOP();
      const r = await RZImage.fit(c, c.width, c.height, 'image/jpeg', limit);
      c.width = c.height = 0; page.cleanup();
      out.push({ blob: r.blob, page: String(n).padStart(digits, '0') }); progress((i + 1) / pages.length);
    }
    return { out, pages: doc.numPages };
  } catch (e) { throw stopped ? STOP() : e; } finally { close(doc); }
}

/* ---------- Nén PDF ----------
   Giữ nguyên chữ và bố cục, chỉ thu nhỏ các ảnh nằm trong tệp và bỏ dữ liệu thừa. */
function unpredict(d, parms, w, comps, N) {
  const num = k => parms?.lookupMaybe(N.of(k), PDFLib.PDFNumber)?.asNumber(), p = num('Predictor') ?? 1;
  if (p === 1) return d;
  if ((num('Colors') ?? 1) !== comps || (num('BitsPerComponent') ?? 8) !== 8 || (num('Columns') ?? 1) !== w) return null;
  const row = w * comps;
  if (p === 2) { const o = d.slice(); for (let i = 0; i < o.length; i++) if (i % row >= comps) o[i] += o[i - comps]; return o; }
  const h = Math.floor(d.length / (row + 1)), o = new Uint8Array(h * row);
  for (let y = 0; y < h; y++) {
    const f = d[y * (row + 1)], s = y * (row + 1) + 1, q = y * row;
    for (let x = 0; x < row; x++) {
      const a = x >= comps ? o[q + x - comps] : 0, b = y ? o[q + x - row] : 0, c = y && x >= comps ? o[q + x - row - comps] : 0;
      let k = 0;
      if (f === 1) k = a; else if (f === 2) k = b; else if (f === 3) k = a + b >> 1;
      else if (f === 4) { const e = a + b - c, pa = Math.abs(e - a), pb = Math.abs(e - b), pc = Math.abs(e - c); k = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      o[q + x] = d[s + x] + k;
    }
  }
  return o;
}
/* Bỏ thông tin hướng xoay và bảng màu trong JPEG vì trình đọc PDF không dùng tới; trả về cả số kênh màu. */
function plainJpeg(b) {
  if (b[0] !== 0xFF || b[1] !== 0xD8) return null;
  const parts = [b.subarray(0, 2)]; let o = 2, comps = 0;
  while (o + 4 < b.length && b[o] === 0xFF) {
    const m = b[o + 1]; if (m === 0xFF) { o++; continue; }
    if (m === 0xDA) break;
    const n = 2 + (b[o + 2] << 8 | b[o + 3]);
    if (m >= 0xC0 && m <= 0xCF && ![0xC4, 0xC8, 0xCC].includes(m)) comps = b[o + 9];
    if (m !== 0xE1 && m !== 0xE2) parts.push(b.subarray(o, o + n));
    o += n;
  }
  parts.push(b.subarray(o)); return { blob: new Blob(parts, { type: 'image/jpeg' }), comps };
}
async function shrink(ctx, img, cap, q) {
  const { PDFName: N, PDFArray, PDFNumber, PDFRawStream, PDFDict, decodePDFRawStream } = PDFLib, d = img.dict, get = k => ctx.lookup(d.get(N.of(k)));
  const w = get('Width')?.asNumber?.(), h = get('Height')?.asNumber?.();
  if (!w || !h || img.contents.length < 12000 || get('ImageMask')?.asBoolean?.() || get('Decode') || get('Mask') instanceof PDFArray) return null;
  const sm = get('SMask'); if (sm?.dict?.get(N.of('Matte'))) return null;
  const list = x => x instanceof PDFArray ? x.asArray().map(v => ctx.lookup(v)) : x ? [x] : [];
  const fs = list(get('Filter')).map(f => f.asString().slice(1)), ps = list(get('DecodeParms')), last = fs.at(-1);
  let cs = get('ColorSpace'), comps = 0;
  if (cs instanceof PDFArray) { const k = ctx.lookup(cs.get(0)); cs = k === N.of('ICCBased') ? ctx.lookup(cs.get(1))?.dict?.lookup(N.of('N'))?.asNumber() : k; }
  if (cs === 3 || cs === N.of('DeviceRGB') || cs === N.of('CalRGB')) comps = 3; else if (cs === 1 || cs === N.of('DeviceGray') || cs === N.of('CalGray')) comps = 1; else return null;
  const plain = filters => { const c = PDFDict.withContext(ctx); if (filters.length) c.set(N.of('Filter'), ctx.obj(filters)); return filters.length ? decodePDFRawStream(PDFRawStream.of(c, img.contents)).decode() : img.contents; };
  const s = Math.min(1, cap / Math.max(w, h)), W = Math.max(1, Math.round(w * s)), H = Math.max(1, Math.round(h * s));
  let bmp;
  if (last === 'DCTDecode') {
    if (ps.at(-1)?.get?.(N.of('ColorTransform'))) return null;
    const j = plainJpeg(plain(fs.slice(0, -1))); if (!j || j.comps !== comps) return null;
    try { bmp = await createImageBitmap(j.blob); } catch { return null; }
    if (bmp.width !== w || bmp.height !== h) return bmp.close(), null;
  } else if (fs.every(f => ['FlateDecode', 'LZWDecode', 'ASCII85Decode', 'ASCIIHexDecode', 'RunLengthDecode'].includes(f)) && get('BitsPerComponent')?.asNumber() === 8) {
    if (w * h > 4e7) return null;
    let r = plain(fs); const pm = ps.find(p => p instanceof PDFDict); if (pm) r = unpredict(r, pm, w, comps, N);
    if (!r || r.length < w * h * comps) return null;
    const px = new Uint8ClampedArray(w * h * 4).fill(255);
    for (let i = 0, a = 0, b = 0; i < w * h; i++, a += 4) if (comps === 3) { px[a] = r[b++]; px[a + 1] = r[b++]; px[a + 2] = r[b++]; } else px[a] = px[a + 1] = px[a + 2] = r[b++];
    bmp = await createImageBitmap(new ImageData(px, w, h));
  } else return null;
  try {
    const out = new Uint8Array(await (await RZImage.jpeg(bmp, w, h, W, H, q)).arrayBuffer());
    if (out.length > img.contents.length * .9) return null;
    const nd = d.clone(ctx);
    for (const [k, v] of [['Width', PDFNumber.of(W)], ['Height', PDFNumber.of(H)], ['ColorSpace', N.of('DeviceRGB')], ['BitsPerComponent', PDFNumber.of(8)], ['Filter', N.of('DCTDecode')]]) nd.set(N.of(k), v);
    nd.delete(N.of('DecodeParms')); return PDFRawStream.of(nd, out);
  } finally { bmp.close(); }
}
/* Mỗi ảnh ứng với cạnh dài (inch) của trang lớn nhất có dùng ảnh đó. */
function findImages(doc) {
  const { PDFName: N, PDFRef, PDFDict, PDFRawStream } = PDFLib, ctx = doc.context, found = new Map();
  for (const p of doc.getPages()) {
    const { width, height } = p.getSize(), inch = Math.max(width, height) / 72, seen = new Set();
    const go = res => {
      const xo = res instanceof PDFDict ? ctx.lookup(res.get(N.of('XObject'))) : null; if (!(xo instanceof PDFDict)) return;
      for (const [, ref] of xo.entries()) {
        if (!(ref instanceof PDFRef) || seen.has(ref)) continue; seen.add(ref);
        const x = ctx.lookup(ref); if (!(x instanceof PDFRawStream)) continue;
        const k = x.dict.lookup(N.of('Subtype'));
        if (k === N.of('Image')) found.set(ref, Math.max(found.get(ref) || 0, inch)); else if (k === N.of('Form')) go(ctx.lookup(x.dict.get(N.of('Resources'))));
      }
    };
    go(p.node.Resources());
  }
  return found;
}
function sweep(ctx) {
  const { PDFRef, PDFDict, PDFArray, PDFStream } = PDFLib, live = new Set(), stack = [ctx.trailerInfo.Root, ctx.trailerInfo.Info, ctx.trailerInfo.ID];
  while (stack.length) {
    const o = stack.pop();
    if (o instanceof PDFRef) { if (!live.has(o)) { live.add(o); stack.push(ctx.lookup(o)); } }
    else if (o instanceof PDFDict) stack.push(...o.values()); else if (o instanceof PDFArray) for (const v of o.asArray()) stack.push(v); else if (o instanceof PDFStream) stack.push(o.dict);
  }
  for (const [r] of ctx.enumerateIndirectObjects()) if (!live.has(r)) ctx.delete(r);
}
async function compress(t, level, progress) {
  stopped = false; await script('lib/pdf-lib.js');
  let doc; const L = LEVEL[level];
  try { doc = await PDFLib.PDFDocument.load(await t.file.arrayBuffer(), { updateMetadata: false }); }
  catch (e) { throw new Error(/encrypted/i.test(e.message) ? 'PDF có khoá bảo vệ nên không nén được, vẫn chuyển thành ảnh được' : 'Không đọc được PDF, tệp có thể bị hỏng'); }
  const pages = doc.getPageCount(), found = [...findImages(doc)];
  for (const [i, [ref, inch]] of found.entries()) {
    if (stopped) throw STOP();
    const r = await shrink(doc.context, doc.context.lookup(ref), Math.round(inch * L.dpi), L.q); if (r) doc.context.assign(ref, r);
    progress((i + 1) / found.length * .9);
  }
  sweep(doc.context);
  const blob = new Blob([await doc.save({ useObjectStreams: true, addDefaultPage: false, updateFieldAppearances: false })], { type: 'application/pdf' });
  if (stopped) throw STOP();
  if (blob.size > t.file.size * .97) return { keep: 'PDF đã gọn sẵn, giữ bản gốc' };
  /* mở lại bản vừa nén để chắc chắn tệp đọc được và đủ trang */
  const check = await open({ file: blob }), n = check.numPages; close(check);
  if (n !== pages) throw new Error('Bản nén không đủ trang, giữ bản gốc');
  return { blob, ext: '.pdf' };
}
self.RZPdf = { info, open, close, thumb, images, compress, cancel: () => { stopped = true; rendering?.cancel(); } };
})();

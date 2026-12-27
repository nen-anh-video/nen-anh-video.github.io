/* Xử lý ảnh. Chạy được cả trong worker lẫn trên trang (khi mở bằng file://). */
(() => {
const { UPNG, UTIF, parseGIF, decompressFrames, GIFEncoder, quantize, applyPalette } = self.ImgLibs;
const JPEG_BG = '#fff';

/* ---------- Canvas ---------- */
function makeCanvas(w, h) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas'); c.width = w; c.height = h; return c;
}
const toBlob = (c, type, q) => c.convertToBlob
  ? c.convertToBlob({ type, quality: q })
  : new Promise((ok, no) => c.toBlob(b => b ? ok(b) : no(new Error('Trình duyệt không xuất được ảnh')), type, q));

/* Trình duyệt điện thoại có giới hạn diện tích canvas: vượt thì ảnh ra trắng, nên phải thử trước. */
function context(w, h) {
  const c = makeCanvas(w, h), x = c.getContext('2d', { willReadFrequently: false });
  if (x) {
    x.fillRect(w - 1, h - 1, 1, 1);
    let ok = false; try { ok = x.getImageData(w - 1, h - 1, 1, 1).data[3] === 255; } catch {}
    if (ok) { x.clearRect(0, 0, w, h); x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high'; return [c, x]; }
  }
  throw new Error('Ảnh quá lớn so với bộ nhớ trình duyệt, hãy chọn kích thước nhỏ hơn');
}
/* Thu nhỏ từng nấc một nửa để ảnh không bị răng cưa. */
function draw(src, sw, sh, w, h, bg) {
  let cur = src, cw = sw, ch = sh;
  while (cw / 2 >= w && ch / 2 >= h && cw > 2 && ch > 2) {
    const nw = Math.max(w, Math.ceil(cw / 2)), nh = Math.max(h, Math.ceil(ch / 2));
    const [c, x] = context(nw, nh); x.drawImage(cur, 0, 0, cw, ch, 0, 0, nw, nh); cur = c; cw = nw; ch = nh;
  }
  const [c, x] = context(w, h);
  if (bg) { x.fillStyle = bg; x.fillRect(0, 0, w, h); }
  x.drawImage(cur, 0, 0, cw, ch, 0, 0, w, h);
  return [c, x];
}
const hasAlpha = d => { for (let i = 3; i < d.length; i += 4) if (d[i] !== 255) return true; return false; };
const scaled = (n, s) => Math.max(1, Math.round(n * s));

/* ---------- Thông tin chụp (EXIF) ---------- */
const str = (b, o, n) => String.fromCharCode(...b.subarray(o, o + n));
function concat(...a) { const r = new Uint8Array(a.reduce((s, x) => s + x.length, 0)); let o = 0; for (const x of a) { r.set(x, o); o += x.length; } return r; }

/* Đọc hướng xoay trong khối TIFF của EXIF; đặt lại về 1 vì điểm ảnh đã được xoay đúng. */
function orientation(t, set) {
  try {
    const v = new DataView(t.buffer, t.byteOffset, t.byteLength), le = str(t, 0, 2) === 'II';
    const ifd = v.getUint32(4, le), n = v.getUint16(ifd, le);
    for (let i = 0; i < n; i++) {
      const p = ifd + 2 + i * 12;
      if (v.getUint16(p, le) === 0x112) { const o = v.getUint16(p + 8, le); if (set) v.setUint16(p + 8, set, le); return o; }
    }
  } catch {}
  return 1;
}
function jpegExif(b) {
  let o = 2;
  while (o + 4 < b.length && b[o] === 0xFF) {
    const m = b[o + 1], len = b[o + 2] << 8 | b[o + 3];
    if (m === 0xDA) break;
    if (m === 0xE1 && str(b, o + 4, 6) === 'Exif\0\0') return b.slice(o + 10, o + 2 + len);
    o += 2 + len;
  }
  return null;
}
function jpegWithExif(b, t) {
  const len = t.length + 8; if (len > 65535) return b;
  const head = new Uint8Array([0xFF, 0xE1, len >> 8, len & 255, 69, 120, 105, 102, 0, 0]);
  /* giữ đoạn JFIF (nếu có) đứng ngay sau SOI */
  let at = 2; if (b[2] === 0xFF && b[3] === 0xE0) at += 2 + (b[4] << 8 | b[5]);
  return concat(b.subarray(0, at), head, t, b.subarray(at));
}
function riff(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), r = [];
  for (let o = 12; o + 8 <= b.length;) { const n = v.getUint32(o + 4, true); r.push({ id: str(b, o, 4), data: b.subarray(o + 8, o + 8 + n) }); o += 8 + n + (n & 1); }
  return r;
}
function webpWithExif(b, t, w, h) {
  let ch = riff(b).filter(c => c.id !== 'EXIF');
  let x = ch.find(c => c.id === 'VP8X');
  if (x) { x.data = x.data.slice(); x.data[0] |= 8; }
  else {
    const l = ch.find(c => c.id === 'VP8L'), d = new Uint8Array(10);
    d[0] = 8 | (l && l.data[4] >> 4 & 1 ? 16 : 0);
    [w - 1, h - 1].forEach((n, i) => { d[4 + i * 3] = n; d[5 + i * 3] = n >> 8; d[6 + i * 3] = n >> 16; });
    ch.unshift({ id: 'VP8X', data: d });
  }
  ch.push({ id: 'EXIF', data: t });
  const parts = ch.flatMap(c => { const hd = new Uint8Array(8); for (let i = 0; i < 4; i++) hd[i] = c.id.charCodeAt(i); new DataView(hd.buffer).setUint32(4, c.data.length, true); return [hd, c.data, new Uint8Array(c.data.length & 1)]; });
  const body = concat(...parts), head = new Uint8Array(12);
  head.set([82, 73, 70, 70]); new DataView(head.buffer).setUint32(4, body.length + 4, true); head.set([87, 69, 66, 80], 8);
  return concat(head, body);
}
function pngChunks(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), r = [];
  for (let o = 8; o + 12 <= b.length;) { const n = v.getUint32(o); r.push({ id: str(b, o + 4, 4), raw: b.subarray(o, o + 12 + n) }); o += 12 + n; }
  return r;
}

/* ---------- Giải mã ---------- */
async function decode(file, bytes, kind) {
  if (kind === 'tiff') {
    const ifds = UTIF.decode(bytes.buffer);
    const pages = ifds.filter(p => p.t256);
    if (pages.length > 1) return { keep: 'Tệp TIFF nhiều trang, giữ bản gốc để không mất trang' };
    UTIF.decodeImage(bytes.buffer, pages[0]);
    const { width: w, height: h } = pages[0], [c, x] = context(w, h);
    x.putImageData(new ImageData(new Uint8ClampedArray(UTIF.toRGBA8(pages[0])), w, h), 0, 0);
    return { src: c, w, h };
  }
  let bmp;
  try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch { throw new Error(kind === 'heic' ? 'Trình duyệt này không đọc được ảnh HEIC' : 'Không đọc được ảnh, tệp có thể bị hỏng'); }
  return { src: bmp, w: bmp.width, h: bmp.height, close: () => bmp.close() };
}
function sniff(b, name) {
  if (b[0] === 0xFF && b[1] === 0xD8) return 'jpeg';
  if (str(b, 1, 3) === 'PNG') return 'png';
  if (str(b, 0, 3) === 'GIF') return 'gif';
  if (str(b, 0, 4) === 'RIFF' && str(b, 8, 4) === 'WEBP') return 'webp';
  if (str(b, 0, 2) === 'BM') return 'bmp';
  if (['II*\0', 'MM\0*'].includes(str(b, 0, 4))) return 'tiff';
  if (str(b, 4, 4) === 'ftyp' || /\.hei[cf]$/i.test(name)) return 'heic';
  return '';
}

/* ---------- GIF ---------- */
function gif(bytes, scale, colors, tol, progress) {
  const g = parseGIF(bytes.buffer), W = g.lsd.width, H = g.lsd.height;
  const frames = decompressFrames(g, false).filter(f => f.pixels);
  const app = g.frames.find(f => f.application && /NETSCAPE/.test(f.application.id));
  const loop = app ? app.application.blocks[1] | app.application.blocks[2] << 8 : -1;
  const w = scaled(W, scale), h = scaled(H, scale);
  const run = full => {
    const enc = GIFEncoder(), canvas = new Uint8ClampedArray(W * H * 4), shown = new Uint8ClampedArray(w * h * 4);
    const [bc, bx] = context(W, H);
    let saved = null;
    for (let k = 0; k < frames.length; k++) {
      const f = frames[k], d = f.dims, ct = f.colorTable;
      if (f.disposalType === 3) saved = canvas.slice();
      for (let y = 0; y < d.height; y++) for (let x = 0; x < d.width; x++) {
        const i = f.pixels[y * d.width + x], X = d.left + x, Y = d.top + y;
        if (i === f.transparentIndex || X >= W || Y >= H || !ct[i]) continue;
        const p = (Y * W + X) * 4; canvas[p] = ct[i][0]; canvas[p + 1] = ct[i][1]; canvas[p + 2] = ct[i][2]; canvas[p + 3] = 255;
      }
      let px = canvas;
      if (scale !== 1) { bx.putImageData(new ImageData(canvas.slice(), W, H), 0, 0); px = draw(bc, W, H, w, h)[1].getImageData(0, 0, w, h).data; }
      const cur = new Uint8ClampedArray(px), use = new Uint8Array(w * h); let any = false;
      for (let p = 0, q = 0; q < use.length; p += 4, q++) {
        const op = cur[p + 3] > 127;
        if (!op) { if (!full && k && shown[p + 3]) return null; continue; }
        if (!full && k && shown[p + 3] && Math.abs(cur[p] - shown[p]) + Math.abs(cur[p + 1] - shown[p + 1]) + Math.abs(cur[p + 2] - shown[p + 2]) <= tol) continue;
        use[q] = 1; any = true; shown[p] = cur[p]; shown[p + 1] = cur[p + 1]; shown[p + 2] = cur[p + 2]; shown[p + 3] = 255;
      }
      /* chỉ lấy bảng màu từ các điểm thật sự được vẽ ở khung này */
      let n = 0; for (const u of use) n += u;
      const pick = new Uint8ClampedArray(Math.max(1, n) * 4); let o = 0;
      for (let q = 0; q < use.length; q++) if (use[q]) { pick.set(cur.subarray(q * 4, q * 4 + 3), o); pick[o + 3] = 255; o += 4; }
      const pal = quantize(pick, colors - 1), idx = applyPalette(cur, pal), T = pal.length;
      for (let q = 0; q < use.length; q++) if (!use[q]) idx[q] = T;
      enc.writeFrame(idx, w, h, { palette: [...pal, [0, 0, 0]], transparent: true, transparentIndex: T, delay: f.delay || 100, dispose: full ? 2 : 1, repeat: loop });
      if (f.disposalType === 2) for (let y = d.top; y < Math.min(H, d.top + d.height); y++) canvas.fill(0, (y * W + d.left) * 4, (y * W + Math.min(W, d.left + d.width)) * 4);
      if (f.disposalType === 3) canvas.set(saved);
      progress((k + 1) / frames.length);
    }
    enc.finish(); return enc.bytes();
  };
  return { out: run(false) || run(true), w, h, frames: frames.length };
}

/* ---------- Ép dưới một dung lượng ----------
   Tìm bản nét nhất vẫn dưới mức `limit` (byte): giữ chất lượng từ 75 trở lên, không đủ thì mới thu nhỏ dần.
   wrap: hàm gắn thêm thông tin chụp vào dữ liệu đã nén. */
const LOW = .75, HIGH = .95;
async function fit(src, sw, sh, type, limit, wrap) {
  let s = Math.min(1, Math.sqrt(12e6 / (sw * sh)));
  for (let i = 0; i < 16; i++) {
    const w = scaled(sw, s), h = scaled(sh, s), [c] = draw(src, sw, sh, w, h, type === 'image/jpeg' ? JPEG_BG : null);
    const enc = async q => {
      const b = await toBlob(c, type, q); if (b.type !== type) throw Object.assign(new Error('Trình duyệt này không xuất được định dạng ảnh'), { code: 'type' });
      return wrap ? new Blob([wrap(new Uint8Array(await b.arrayBuffer()), w, h)], { type }) : b;
    };
    let best = await enc(LOW);
    if (best.size <= limit) {
      const top = await enc(HIGH); if (top.size <= limit) return { blob: top, w, h };
      for (let lo = LOW, hi = HIGH, k = 0; k < 4; k++) { const q = (lo + hi) / 2, b = await enc(q); if (b.size <= limit) { best = b; lo = q; } else hi = q; }
      return { blob: best, w, h };
    }
    if (w < 64 && h < 64) break;
    s *= Math.max(.3, Math.min(.93, Math.sqrt(limit / best.size) * .97));
  }
  throw new Error('Không đưa được ảnh về dưới 1 MB');
}
/* Ảnh vốn nhỏ thì không thu thêm: cạnh dài không xuống dưới `floor` điểm ảnh. */
const keepSharp = (w, h, o) => o.floor ? Math.min(1, Math.max(o.scale, o.floor / Math.max(w, h))) : o.scale;

/* ---------- Cửa vào ----------
   o: { scale 0..1, floor, quality 1..95, png: bool, limit: byte }  →  { blob, ext, note } | { keep: lý do }
   Có limit thì bỏ qua scale và quality. */
async function process(file, o, progress = () => {}) {
  const bytes = new Uint8Array(await file.arrayBuffer()), kind = sniff(bytes, file.name);
  if (!kind) throw new Error('Không nhận ra định dạng ảnh');
  const L = o.limit, smaller = n => n < file.size;
  if (L && file.size <= L) return { keep: 'Đã dưới 1 MB, giữ bản gốc' };
  const KEEP = { keep: 'Tệp đã gọn sẵn, giữ bản gốc' };

  if (kind === 'gif') {
    if (L) {
      const g = parseGIF(bytes.buffer).lsd;
      for (let s = Math.min(1, Math.sqrt(4e6 / (g.width * g.height))), i = 0; i < 8; i++) {
        const { out, w, h } = gif(bytes, s, i ? 64 : 128, i ? 24 : 12, p => progress(1 - (1 - p) / (i + 1)));
        if (out.length <= L) return { blob: new Blob([out], { type: 'image/gif' }), ext: '', note: `${w} × ${h}` };
        if (w < 32) break;
        s *= Math.max(.3, Math.min(.9, Math.sqrt(L / out.length)));
      }
      throw new Error('Không đưa được ảnh động này về dưới 1 MB');
    }
    const { width: gw, height: gh } = parseGIF(bytes.buffer).lsd, q = o.quality, r = gif(bytes, keepSharp(gw, gh, o), q >= 88 ? 256 : q >= 70 ? 128 : 64, q >= 88 ? 0 : q >= 70 ? 12 : 24, progress);
    return smaller(r.out.length) ? { blob: new Blob([r.out], { type: 'image/gif' }), ext: '' } : KEEP;
  }
  const chunks = kind === 'png' ? pngChunks(bytes) : null, wp = kind === 'webp' ? riff(bytes) : null;
  if (chunks?.some(c => c.id === 'acTL') || wp?.some(c => c.id === 'ANIM')) {
    if (L) throw new Error('Ảnh động PNG/WebP, chưa đưa về dưới 1 MB được');
    return { keep: 'Ảnh động PNG/WebP, giữ bản gốc để không mất chuyển động' };
  }

  const im = await decode(file, bytes, kind);
  if (im.keep) { if (L) throw new Error('Tệp TIFF nhiều trang, chưa đưa về dưới 1 MB được'); return im; }
  try {
    progress(.3);
    let exif = null;
    if (kind === 'jpeg') exif = jpegExif(bytes);
    if (kind === 'webp') { exif = wp.find(k => k.id === 'EXIF')?.data.slice() || null; if (exif && str(exif, 0, 4) === 'Exif') exif = exif.slice(6); }
    if (exif) orientation(exif, 1);
    if (L) return await under(im, kind, L, exif);
    const scale = keepSharp(im.w, im.h, o), resized = scale !== 1, w = scaled(im.w, scale), h = scaled(im.h, scale);
    if (kind === 'png') {
      const [c, x] = draw(im.src, im.w, im.h, w, h);
      const list = [new Uint8Array(await (await toBlob(c, 'image/png')).arrayBuffer())];
      progress(.5);
      const px = x.getImageData(0, 0, w, h).data.buffer;
      list.push(new Uint8Array(UPNG.encode([px], w, h, o.png ? 256 : 0)));
      let out = list.sort((a, b) => a.length - b.length)[0];
      const ex = chunks.find(c => c.id === 'eXIf');
      if (ex) out = concat(out.subarray(0, 33), ex.raw, out.subarray(33));
      return smaller(out.length) ? { blob: new Blob([out], { type: 'image/png' }), ext: '' } : KEEP;
    }
    /* JPEG, WebP giữ định dạng; BMP, TIFF, HEIC chuyển sang JPEG (có nền trong suốt thì PNG) */
    const convert = !['jpeg', 'webp'].includes(kind);
    let type = kind === 'webp' ? 'image/webp' : 'image/jpeg', ext = '';
    let [c, x] = draw(im.src, im.w, im.h, w, h);
    if (convert) {
      ext = '.jpg';
      if (kind !== 'heic' && hasAlpha(x.getImageData(0, 0, w, h).data)) { type = 'image/png'; ext = '.png'; }
    }
    if (type === 'image/jpeg') { x.globalCompositeOperation = 'destination-over'; x.fillStyle = JPEG_BG; x.fillRect(0, 0, w, h); }
    /* Nếu ra to hơn bản gốc thì hạ dần chất lượng (chỉ khi đổi kích thước hoặc đổi định dạng) */
    for (let q = o.quality; ; q -= 12) {
      const b = await toBlob(c, type, q / 100);
      if (b.type !== type) return { keep: 'Trình duyệt này không nén được WebP, giữ bản gốc' };
      let out = new Uint8Array(await b.arrayBuffer());
      if (exif) out = kind === 'webp' ? webpWithExif(out, exif, w, h) : jpegWithExif(out, exif);
      if (smaller(out.length)) return { blob: new Blob([out], { type }), ext };
      if (!(resized || convert) || q - 12 < 40 || type === 'image/png') return KEEP;
    }
  } finally { im.close?.(); }
}
async function under(im, kind, limit, exif) {
  const dims = r => `${r.w} × ${r.h}`;
  if (!['jpeg', 'webp', 'heic'].includes(kind)) {
    let s = Math.min(1, Math.sqrt(12e6 / (im.w * im.h))), clear;
    for (let i = 0; i < 12; i++) {
      const w = scaled(im.w, s), h = scaled(im.h, s), d = draw(im.src, im.w, im.h, w, h)[1].getImageData(0, 0, w, h).data;
      clear ??= hasAlpha(d);
      if (kind !== 'png' && !clear) break;
      const out = UPNG.encode([d.buffer], w, h, 256);
      if (out.byteLength <= limit) return { blob: new Blob([out], { type: 'image/png' }), ext: kind === 'png' ? '' : '.png', note: dims({ w, h }) };
      if (!clear) break; /* ảnh chụp lưu dạng PNG: JPG nét hơn nhiều ở cùng dung lượng */
      s *= Math.max(.3, Math.min(.9, Math.sqrt(limit / out.byteLength)));
    }
    if (clear) throw new Error('Không đưa được ảnh về dưới 1 MB');
  }
  if (kind === 'webp') {
    try { const r = await fit(im.src, im.w, im.h, 'image/webp', limit, exif && ((b, w, h) => webpWithExif(b, exif, w, h))); return { blob: r.blob, ext: '', note: dims(r) }; }
    catch (e) { if (e.code !== 'type') throw e; }
  }
  const r = await fit(im.src, im.w, im.h, 'image/jpeg', limit, exif && (b => jpegWithExif(b, exif)));
  return { blob: r.blob, ext: kind === 'jpeg' ? '' : '.jpg', note: `${kind === 'jpeg' ? '' : 'Đổi sang JPG, '}${dims(r)}` };
}
const jpeg = (src, sw, sh, w, h, q) => toBlob(draw(src, sw, sh, w, h, JPEG_BG)[0], 'image/jpeg', q);
self.RZImage = { process, fit, jpeg };
})();

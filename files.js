/* Đọc tệp, thư mục và lưu kết quả. */
(() => {
const EXT = {
  image: 'jpg jpeg png gif bmp webp tif tiff heic heif', video: 'mp4 mov m4v mkv webm ts mts m2ts avi wmv flv 3gp mpg mpeg', audio: 'mp3 m4a wav aac flac ogg oga opus wma amr', pdf: 'pdf',
};
const kindOf = name => { const e = name.split('.').pop().toLowerCase(); return Object.keys(EXT).find(k => EXT[k].split(' ').includes(e)) || ''; };
const isOutput = name => /_(resize|compressed)(_\d+)?\.[^.]+$/i.test(name);
const canFolder = 'showDirectoryPicker' in self && self === self.top;
const BACKUP = 'Original';

/* path: đường dẫn tương đối của thư mục chứa tệp, tính từ gốc đã chọn */
async function* walk(dir, root = dir, path = []) {
  for await (const h of dir.values()) {
    if (h.kind === 'directory') { if (!(path.length === 0 && h.name === BACKUP)) yield* walk(h, root, [...path, h.name]); }
    else if (kindOf(h.name) && !isOutput(h.name)) { try { yield { file: await h.getFile(), handle: h, dir, root, path }; } catch {} }
  }
}
async function fromDrop(dt) {
  const out = [], items = [...dt.items].filter(i => i.kind === 'file');
  /* phải lấy hết trong cùng một nhịp sự kiện */
  const hs = canFolder && items[0]?.getAsFileSystemHandle ? items.map(i => i.getAsFileSystemHandle()) : null;
  const es = hs ? null : items.map(i => i.webkitGetAsEntry?.() || i.getAsFile());
  if (hs) for (const h of await Promise.all(hs)) {
    if (h?.kind === 'directory') for await (const f of walk(h)) out.push(f);
    else if (h) out.push({ file: await h.getFile(), path: [] });
  } else for (const e of es) await entry(e, [], out, true);
  return out;
}
async function entry(e, path, out, top) {
  if (!e) return;
  if (e instanceof File) { out.push({ file: e, path }); return; }
  if (e.isFile) { out.push({ file: await new Promise((a, b) => e.file(a, b)), path }); return; }
  const rd = e.createReader(), p = top ? [] : [...path, e.name];
  for (;;) { const part = await new Promise((a, b) => rd.readEntries(a, b)); if (!part.length) break; for (const x of part) if (!(top && x.name === BACKUP)) await entry(x, p, out, false); }
}
const fromInput = list => [...list].map(file => ({ file, path: (file.webkitRelativePath || '').split('/').slice(1, -1) })).filter(f => f.path[0] !== BACKUP);

/* ---------- Ghi vào thư mục ---------- */
const exists = async (dir, name) => { try { await dir.getFileHandle(name); return true; } catch (e) { if (e.name === 'NotFoundError') return false; if (e.name === 'TypeMismatchError') return true; throw e; } };
const split = n => { const i = n.lastIndexOf('.'); return i > 0 ? [n.slice(0, i), n.slice(i)] : [n, '']; };
async function free(dir, name, sep) { const [s, e] = split(name); let n = name; for (let i = 1; await exists(dir, n); i++) n = s + sep + i + e; return n; }
async function sub(dir, path) { for (const p of path) dir = await dir.getDirectoryHandle(p, { create: true }); return dir; }
async function write(dir, name, blob) {
  const h = await dir.getFileHandle(name, { create: true }), w = await h.createWritable();
  try { await w.write(blob); await w.close(); } catch (e) { try { await w.abort(); } catch {} throw e; }
  if ((await h.getFile()).size !== blob.size) throw new Error('Ghi tệp không đủ dung lượng');
  return h;
}
async function toFolder(out, t, blob, name, keepPath, suffix) {
  const dir = await sub(out, keepPath ? t.path : []);
  if (t.root && await out.isSameEntry(t.root)) { const [s, e] = split(name); name = s + suffix + e; }
  name = await free(dir, name, '_'); await write(dir, name, blob); return name;
}
/* Ghi đè an toàn: sao lưu xong và kiểm tra đủ byte rồi mới thay tệp gốc. Lỗi ở bước nào thì tệp gốc vẫn nguyên. */
async function overwrite(t, blob, name) {
  const orig = await t.handle.getFile();
  if (orig.size !== t.file.size || orig.lastModified !== t.file.lastModified) throw new Error('Tệp gốc đã thay đổi từ lúc thêm vào, hãy thêm lại');
  const bdir = await sub(t.root, [BACKUP, ...t.path]);
  await write(bdir, await free(bdir, orig.name, '__bak'), orig);
  if (name === orig.name) { await write(t.dir, name, blob); return name; }
  /* đổi đuôi (ví dụ .mov thành .mp4): ghi tệp mới xong mới bỏ tệp cũ, vì đã có bản sao lưu */
  name = await free(t.dir, name, '_'); await write(t.dir, name, blob); await t.dir.removeEntry(orig.name); return name;
}
async function allow(dir) { const o = { mode: 'readwrite' }; return await dir.queryPermission(o) === 'granted' || await dir.requestPermission(o) === 'granted'; }

/* ---------- Tải về ---------- */
const claude = self.claude?.use?.('downloads');
async function download(blob, name) {
  if (self.claude?.use) {
    const d = await claude; if (!d) throw new Error('Chưa tải được trong khung xem này');
    try { await d.save({ filename: name, data: blob }); } catch (e) { if (e.code !== 'declined') throw new Error('Không tải được tệp này trong khung xem thử'); }
    return;
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 6e4);
}
async function zip(items) {
  if (items.reduce((s, i) => s + i.blob.size, 0) > 3.9e9) throw new Error('Tổng quá 3,9 GB, hãy tải từng tệp hoặc lưu vào thư mục');
  const { Zip, ZipPassThrough } = self.ImgLibs, parts = [], used = new Set();
  let fail; const z = new Zip((e, d) => { if (e) fail = e; else parts.push(new Blob([d])); });
  for (const it of items) {
    let n = it.name; const [s, e] = split(n); for (let i = 1; used.has(n.toLowerCase()); i++) n = `${s}_${i}${e}`; used.add(n.toLowerCase());
    const f = new ZipPassThrough(n); z.add(f);
    for (let o = 0; o < it.blob.size; o += 4e6) f.push(new Uint8Array(await it.blob.slice(o, o + 4e6).arrayBuffer()), false);
    f.push(new Uint8Array(0), true); if (fail) throw fail;
  }
  z.end(); return new Blob(parts, { type: 'application/zip' });
}
const accept = k => [k === 'pdf' ? 'application/pdf' : `${k}/*`, ...EXT[k].split(' ').map(e => `.${e}`)].join(',');
self.RZFiles = { kindOf, accept, canFolder, walk, fromDrop, fromInput, split, toFolder, overwrite, allow, download, zip };
})();

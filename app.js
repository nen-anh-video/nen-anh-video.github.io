(() => {
const $ = id => document.getElementById(id), F = RZFiles;
const standalone = matchMedia('(display-mode: standalone)').matches || !!navigator.standalone;
const QUALITY = [90, 80, 60];
const tasks = []; let running = false, stop = false, outDir = null, seq = 0;

/* ---------- Số kiểu Việt Nam ---------- */
const nf = (n, d) => n.toLocaleString('vi-VN', { maximumFractionDigits: d });
const size = b => b < 1000 ? `${b} B` : b < 1e6 ? `${nf(b / 1e3, 0)} KB` : b < 1e9 ? `${nf(b / 1e6, b < 1e7 ? 2 : 1)} MB` : `${nf(b / 1e9, 2)} GB`;
const percent = (a, b) => { const p = Math.min(99, Math.round((1 - b / a) * 100)); return p < 1 ? '−<1%' : `−${p}%`; };

/* ---------- Nhớ tuỳ chọn ---------- */
const KEYS = ['scale', 'quality', 'png', 'height', 'fps', 'mute', 'format', 'recursive', 'structure'];
const level = () => +document.querySelector('[name=level]:checked').value;
function remember() { try { localStorage.setItem('resize', JSON.stringify({ level: level(), ...Object.fromEntries(KEYS.map(k => [k, $(k).type === 'checkbox' ? $(k).checked : $(k).value])) })); } catch {} }
try {
  const s = JSON.parse(localStorage.getItem('resize') || '{}');
  if (s.level != null) document.querySelector(`[name=level][value="${s.level}"]`).checked = true;
  for (const k of KEYS) if (k in s) { if ($(k).type === 'checkbox') $(k).checked = s[k]; else { $(k).value = s[k]; if (!$(k).value) $(k).selectedIndex = 0; } }
} catch {}
$('qOut').value = $('quality').value;

/* ---------- Giao diện ---------- */
const wide = matchMedia('(min-width:900px)'), touch = matchMedia('(pointer:coarse)').matches;
const fit = () => { $('more').open = wide.matches || $('more').dataset.open === '1'; $('dropTitle').textContent = touch ? 'Thêm tệp' : 'Kéo thả tệp hoặc cả thư mục vào đây'; };
wide.addEventListener('change', fit); fit();
$('more').addEventListener('toggle', () => { if (!wide.matches) $('more').dataset.open = $('more').open ? '1' : ''; });
$('pickDir').hidden = !(F.canFolder || (!touch && 'webkitdirectory' in $('dirInput')));
let tt; const toast = m => { $('toast').textContent = m; $('toast').classList.add('on'); clearTimeout(tt); tt = setTimeout(() => $('toast').classList.remove('on'), 4000); };
const ask = (title, text, yes) => new Promise(r => {
  $('askTitle').textContent = title; $('askText').textContent = text; $('askYes').textContent = yes;
  const d = $('ask'); let v = false; $('askYes').onclick = () => { v = true; d.close(); }; $('askNo').onclick = () => d.close(); d.onclose = () => r(v); d.showModal();
});

function addRow(t) {
  const li = t.li = document.createElement('li');
  li.innerHTML = `<span class="ic"><svg><use href="#i-${t.kind}"/></svg></span><div class="info"><div class="top"><span class="nm"></span><span class="pc"></span></div><div class="bar"><i></i></div><div class="sub"></div></div><button type="button" class="act"><svg><use/></svg></button>`;
  li.querySelector('.nm').textContent = li.querySelector('.nm').title = [...t.path, t.file.name].join('/');
  li.querySelector('.act').onclick = () => t.state === 'done' && t.blob ? save(t) : remove(t);
  $('list').append(li); paint(t);
}
/* state: wait | run | done | kept | bad */
function paint(t) {
  const li = t.li, q = s => li.querySelector(s), done = t.state === 'done';
  li.className = done ? 'ok' : t.state === 'bad' ? 'bad' : '';
  q('.pc').textContent = t.state === 'run' ? `${Math.floor(t.p * 100)}%` : done ? percent(t.file.size, t.size) : '';
  q('.bar i').style.width = t.state === 'run' ? `${t.p * 100}%` : done ? `${t.size / t.file.size * 100}%` : '0';
  q('.bar').hidden = ['wait', 'kept', 'bad'].includes(t.state);
  q('.sub').textContent = done ? `${size(t.file.size)} → ${size(t.size)}${t.note ? `. ${t.note}` : ''}` : t.note ? `${size(t.file.size)}. ${t.note}` : size(t.file.size);
  const dl = done && t.blob; q('.act use').setAttribute('href', dl ? '#i-down' : '#i-x');
  q('.act').setAttribute('aria-label', `${dl ? 'Tải' : 'Bỏ'} ${t.file.name}`); q('.act').hidden = running && !dl;
}
const visible = () => tasks.filter(t => $('recursive').checked || !t.path.length);
function refresh() {
  const v = visible(), fin = v.filter(t => t.state === 'done'), blobs = fin.filter(t => t.blob), before = v.reduce((s, t) => s + t.file.size, 0);
  for (const t of tasks) t.li.hidden = !v.includes(t);
  $('empty').hidden = !!tasks.length; $('about').hidden = !!tasks.length || standalone; $('clear').hidden = !tasks.length || running;
  const after = v.reduce((s, t) => s + (t.state === 'done' ? t.size : t.file.size), 0);
  $('totalText').textContent = !v.length ? 'Chưa có tệp nào' : fin.length ? `Tổng ${size(before)} còn` : `Tổng ${v.length} tệp`;
  $('totalSize').textContent = v.length ? size(after) : '';
  const todo = v.filter(t => !t.saved).length;
  $('go').disabled = !running && !todo;
  $('go').textContent = running ? (stop ? 'Đang dừng…' : 'Dừng') : `${v.some(t => t.state !== 'wait') ? 'Nén lại' : 'Nén'}${todo ? ` ${todo} tệp` : ''}`;
  $('save').hidden = running || !blobs.length; $('save').textContent = blobs.length > 1 ? `Tải ${blobs.length} tệp (.zip)` : 'Tải về';
  $('go').classList.toggle('main', !blobs.length || running); $('go').classList.toggle('ghost', !!blobs.length && !running);
  $('save').className = 'main';
  $('dirOpts').hidden = !tasks.some(t => t.path.length);
  destNote();
  document.querySelectorAll('aside input,aside select').forEach(e => e.disabled = running);
  $('drop').disabled = $('pickDir').disabled = running;
}
function destNote() {
  const d = $('dest').value; let n = '';
  for (const o of $('dest').options) if (o.value !== 'download') o.disabled = !F.canFolder;
  if (!F.canFolder) n = self !== self.top ? 'Bản xem thử này chỉ tải về được, không lưu thẳng vào thư mục.' : 'Lưu thẳng vào thư mục chỉ có trên Chrome và Edge.';
  else if (d === 'folder') n = outDir ? `Sẽ lưu vào “${outDir.name}”.` : 'Trình duyệt sẽ hỏi thư mục khi bấm Nén.';
  else if (d === 'overwrite') n = 'Chỉ ghi đè được tệp thêm bằng nút Chọn cả thư mục hoặc kéo thả thư mục.';
  $('destNote').textContent = n; $('destNote').hidden = !n;
}
function remove(t) { if (running) return; tasks.splice(tasks.indexOf(t), 1); t.li.remove(); refresh(); }

/* ---------- Thêm tệp ---------- */
async function add(list) {
  let skip = 0, dup = 0;
  for (const f of list) {
    const kind = F.kindOf(f.file.name) || (/^(image|video|audio)\//.exec(f.file.type) || [])[1];
    if (!kind) { skip++; continue; }
    const key = [...f.path, f.file.name, f.file.size, f.file.lastModified].join('/');
    if (tasks.some(t => t.key === key)) { dup++; continue; }
    const t = { ...f, kind, key, state: 'wait', p: 0 }; tasks.push(t); addRow(t);
  }
  if (skip || dup) toast([skip && `Bỏ qua ${skip} tệp không phải ảnh, video, âm thanh`, dup && `${dup} tệp đã có trong danh sách`].filter(Boolean).join('. '));
  refresh();
}
const guard = fn => async (...a) => { try { await fn(...a); } catch (e) { if (e.name !== 'AbortError') toast(e.message); } };
$('drop').onclick = () => $('files').click();
$('files').onchange = guard(async e => { const l = F.fromInput(e.target.files); await add(l); e.target.value = ''; });
$('dirInput').onchange = guard(async e => { const l = F.fromInput(e.target.files); await add(l); e.target.value = ''; });
$('pickDir').onclick = guard(async () => {
  if (!F.canFolder) return $('dirInput').click();
  const d = await showDirectoryPicker({ id: 'resize-in' }), l = []; for await (const f of F.walk(d)) l.push(f);
  l.sort((a, b) => [...a.path, a.file.name].join('/').localeCompare([...b.path, b.file.name].join('/'), 'vi'));
  if (!l.length) return toast('Thư mục này không có ảnh, video hay âm thanh'); await add(l);
});
let depth = 0;
addEventListener('dragenter', e => { e.preventDefault(); depth++; $('drop').classList.add('over'); });
addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; $('drop').classList.remove('over'); } });
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', guard(async e => { e.preventDefault(); depth = 0; $('drop').classList.remove('over'); if (!running) await add(await F.fromDrop(e.dataTransfer)); }));
$('clear').onclick = () => { tasks.splice(0).forEach(t => t.li.remove()); refresh(); };

/* ---------- Tuỳ chọn ---------- */
document.querySelectorAll('[name=level]').forEach(r => r.onchange = () => { $('quality').value = $('qOut').value = QUALITY[level()]; });
$('quality').oninput = () => $('qOut').value = $('quality').value;
$('dest').onchange = guard(async () => { outDir = null; destNote(); });
document.querySelector('aside').addEventListener('change', () => { remember(); refresh(); });

/* ---------- Xử lý ---------- */
let worker = null, inPage = false;
function image(file, opts, prog) {
  if (inPage) return RZImage.process(file, opts, prog);
  return new Promise((ok, no) => {
    const fall = () => { worker = null; inPage = true; RZImage.process(file, opts, prog).then(ok, no); };
    try { worker ??= new Worker('worker.js'); } catch { return fall(); }
    const id = ++seq;
    worker.onerror = e => { e.preventDefault(); worker?.terminate(); fall(); };
    worker.onmessage = ({ data: d }) => { if (d.id !== id) return; if ('p' in d) prog(d.p); else if ('e' in d) no(new Error(d.e)); else ok(d.r); };
    worker.stopNow = () => { worker.terminate(); worker = null; no(new Error('dừng')); };
    worker.postMessage({ id, file, opts });
  });
}
async function one(t, dest) {
  Object.assign(t, { state: 'run', p: 0, note: '', blob: null }); paint(t); t.li.scrollIntoView({ block: 'nearest' });
  let last = 0; const prog = p => { t.p = Math.min(1, p); const n = performance.now(); if (n - last > 80) { last = n; paint(t); } };
  const r = t.kind === 'image' ? await image(t.file, { scale: +$('scale').value, quality: +$('quality').value, png: $('png').checked }, prog)
    : await RZMedia[t.kind](t.file, { level: level(), height: +$('height').value, fps: +$('fps').value, mute: $('mute').checked, format: $('format').value }, prog);
  if (r.keep) { t.state = 'kept'; t.note = r.keep; return; }
  const name = r.ext ? F.split(t.file.name)[0] + r.ext : t.file.name;
  t.size = r.blob.size; t.note = r.note || (r.ext && r.ext.toLowerCase() !== F.split(t.file.name)[1].toLowerCase() ? `Đổi sang ${r.ext.slice(1).toUpperCase()}` : '');
  if (dest === 'overwrite') { const n = await F.overwrite(t, r.blob, name); t.saved = true; t.note = `Đã ghi đè${n !== t.file.name ? ` thành ${n}` : ''}`; }
  else if (dest === 'folder') { const n = await F.toFolder(outDir, t, r.blob, name, $('structure').checked, +$('scale').value < 1 && t.kind === 'image' ? '_resize' : '_compressed'); t.note = `Đã lưu ${n}`; }
  else { t.blob = r.blob; t.name = name; }
  t.state = 'done';
}
async function start() {
  const dest = $('dest').value; let list = visible().filter(t => !t.saved);
  if (dest === 'folder') { outDir ??= await showDirectoryPicker({ id: 'resize-out', mode: 'readwrite' }); if (!await F.allow(outDir)) return toast('Chưa được cấp quyền ghi vào thư mục'); }
  if (dest === 'overwrite') {
    const ok = list.filter(t => t.handle && t.root);
    if (!ok.length) return toast('Không có tệp nào ghi đè được, hãy thêm bằng nút Chọn cả thư mục');
    const rest = list.length - ok.length; list = ok;
    if (!await ask('Ghi đè tệp gốc?', `${ok.length} tệp sẽ được thay bằng bản đã nén. Bản gốc được chép vào thư mục “Original” trước khi thay.${rest ? ` ${rest} tệp không nằm trong thư mục đã chọn sẽ được bỏ qua.` : ''}`, 'Ghi đè')) return;
    for (const r of new Set(list.map(t => t.root))) if (!await F.allow(r)) return toast('Chưa được cấp quyền ghi vào thư mục');
  }
  running = true; stop = false; let lock; try { lock = await navigator.wakeLock?.request('screen'); } catch {}
  for (const t of list) Object.assign(t, { state: 'wait', note: '', blob: null });
  tasks.forEach(paint); refresh();
  for (const t of list) {
    if (stop) break;
    try { await one(t, dest); } catch (e) { if (stop) Object.assign(t, { state: 'wait', note: 'Đã dừng' }); else { console.error(e); Object.assign(t, { state: 'bad', note: e.message || 'Có lỗi khi xử lý' }); } }
    paint(t); refresh();
  }
  running = false; lock?.release?.().catch(() => {}); tasks.forEach(paint); refresh();
  const n = s => list.filter(t => t.state === s).length;
  toast(stop ? 'Đã dừng' : [`Xong ${n('done')} tệp`, n('kept') && `${n('kept')} tệp giữ nguyên`, n('bad') && `${n('bad')} tệp lỗi`].filter(Boolean).join(', '));
}
$('go').onclick = guard(async () => { if (running) { stop = true; refresh(); worker?.stopNow?.(); RZMedia.cancel(); } else await start(); });

/* ---------- Lưu ---------- */
const save = guard(async t => {
  const f = new File([t.blob], t.name, { type: t.blob.type });
  /* trên điện thoại, bảng chia sẻ cho phép lưu thẳng vào Ảnh hoặc gửi đi */
  if (touch && !self.claude?.use && navigator.canShare?.({ files: [f] })) return navigator.share({ files: [f] });
  await F.download(t.blob, t.name);
});
$('save').onclick = guard(async () => {
  const l = visible().filter(t => t.state === 'done' && t.blob); if (l.length === 1) return save(l[0]);
  $('save').disabled = true;
  try { await F.download(await F.zip(l.map(t => ({ blob: t.blob, name: [...($('structure').checked ? t.path : []), t.name].join('/') }))), 'ReSize.zip'); } finally { $('save').disabled = false; }
});
addEventListener('beforeunload', e => { if (running) e.preventDefault(); });
refresh();

/* ---------- Cài thành ứng dụng ---------- */
{
  const own = self === self.top && isSecureContext && location.protocol.startsWith('http');
  const installed = standalone;
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  let prompt = null; const show = on => $('install').hidden = !on;
  if (own && 'serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  addEventListener('beforeinstallprompt', e => { e.preventDefault(); prompt = e; show(!installed); });
  addEventListener('appinstalled', () => { prompt = null; show(false); toast('Đã cài ReSize'); });
  if (own && ios && !installed) show(true);
  $('install').onclick = async () => {
    if (prompt) { const p = prompt; prompt = null; show(false); return p.prompt(); }
    await ask('Cài ReSize lên iPhone', 'Mở trang này bằng Safari, bấm nút Chia sẻ, rồi chọn “Thêm vào MH chính”.', 'Đã hiểu');
  };
}
})();

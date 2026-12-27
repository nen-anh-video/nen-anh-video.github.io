(() => {
const $ = id => document.getElementById(id), F = RZFiles;
const standalone = matchMedia('(display-mode: standalone)').matches || !!navigator.standalone;
const QUALITY = [90, 80, 60];
const KIND = { image: 'Ảnh', video: 'Video', audio: 'Âm thanh', pdf: 'PDF' };
/* Ứng dụng ghi "tối đa 1 MB" có nơi tính 1.000.000 byte, có nơi 1.048.576; lấy 950.000 để cách nào cũng lọt. */
const LIMIT = 950000;
/* Ảnh nhỏ sẵn không bị thu thêm khi giảm từ 50% trở lên */
const FLOOR = 1280;
/* Giới hạn mỗi lượt. PDF: số tệp khi nén, số trang (tính chung các tệp) khi chuyển thành ảnh */
const MAX = { image: 50, video: 2, audio: 5, pdf: 5 }, MAX_PAGES = 10, MAX_VIDEO = 1e9;
const UNIT = { image: 'ảnh', video: 'video', audio: 'tệp âm thanh', pdf: 'PDF' };
const rest = { image: [], video: [], audio: [], pdf: [] }, big = { video: 0 }, spent = {};
const tasks = []; let tab = 'image', levels = { image: 1, video: 1, audio: 1, pdf: 1 },  running = false, stop = false, outDir = null, seq = 0;

/* ---------- Số kiểu Việt Nam ---------- */
const nf = (n, d) => n.toLocaleString('vi-VN', { maximumFractionDigits: d });
const size = b => b < 1000 ? `${b} B` : b < 1e6 ? `${nf(b / 1e3, 0)} KB` : b < 1e9 ? `${nf(b / 1e6, b < 1e7 ? 2 : 1)} MB` : `${nf(b / 1e9, 2)} GB`;
const percent = (a, b) => { const p = Math.min(99, Math.round((1 - b / a) * 100)); return p < 1 ? '−<1%' : `−${p}%`; };

/* ---------- Nhớ tuỳ chọn ---------- */
const KEYS = ['goal', 'job', 'scale', 'quality', 'png', 'height', 'fps', 'mute', 'format', 'recursive', 'structure'];
const get = k => $(k).type === 'checkbox' ? $(k).checked : $(k).dataset.pick ? $(k).querySelector(':checked').value : $(k).value;
function set(k, v) {
  const e = $(k);
  if (e.type === 'checkbox') e.checked = v; else if (e.dataset.pick) { const r = e.querySelector(`[value="${v}"]`); if (r) r.checked = true; }
  else { const old = e.value; e.value = v; if (!e.value) e.value = old; }
}
function remember() { try { localStorage.setItem('resize2', JSON.stringify({ tab, levels, ...Object.fromEntries(KEYS.map(k => [k, get(k)])) })); } catch {} }
try {
  let s = JSON.parse(localStorage.getItem('resize2') || 'null');
  if (!s) {
    /* bản trước mặc định giữ nguyên kích thước; bỏ mục đó để mọi máy nhận mặc định 50% */
    const { scale, level = 1, ...old } = JSON.parse(localStorage.getItem('resize') || '{}');
    s = { ...old, levels: { image: level, video: level, audio: level } }; localStorage.removeItem('resize');
  }
  Object.assign(levels, s.levels); if (KIND[s.tab]) tab = s.tab;
  for (const k of KEYS) if (k in s) set(k, s[k]);
} catch {}
$('qOut').value = $('quality').value;

/* ---------- Giao diện ---------- */
const wide = matchMedia('(min-width:900px)'), touch = matchMedia('(pointer:coarse)').matches;
const fit = () => { $('more').open = wide.matches || $('more').dataset.open === '1'; };
wide.addEventListener('change', fit); fit();
$('more').addEventListener('toggle', () => { if (!wide.matches) $('more').dataset.open = $('more').open ? '1' : ''; });
$('pickDir').hidden = !(F.canFolder || (!touch && 'webkitdirectory' in $('dirInput')));
let tt; const toast = m => { $('toast').textContent = m; $('toast').classList.add('on'); clearTimeout(tt); tt = setTimeout(() => $('toast').classList.remove('on'), 4000); };
const ask = (title, text, yes, no = 'Thôi', pass = false) => new Promise(r => {
  $('askTitle').textContent = title; $('askText').textContent = text; $('askYes').textContent = yes; $('askNo').textContent = no; $('askPass').hidden = !pass; $('askPass').value = '';
  const d = $('ask'); let v = pass ? null : false; $('askForm').onsubmit = e => { e.preventDefault(); v = pass ? $('askPass').value : true; d.close(); }; $('askNo').onclick = () => d.close(); d.onclose = () => r(v); d.showModal();
});
const password = t => wrong => ask(wrong ? 'Mật khẩu chưa đúng' : 'PDF có mật khẩu', `Nhập mật khẩu của tệp ${t.file.name}. Mật khẩu chỉ dùng trên máy này.`, 'Mở', 'Thôi', true);

function addRow(t) {
  const li = t.li = document.createElement('li');
  li.innerHTML = `<span class="ic"><svg><use href="#i-${t.kind}"/></svg></span><div class="info"><div class="top"><span class="nm"></span><span class="pc"></span></div><div class="bar"><i></i></div><div class="sub"></div><button type="button" class="pages text" hidden></button></div><button type="button" class="act"><svg><use/></svg></button>`;
  li.querySelector('.nm').textContent = li.querySelector('.nm').title = [...t.path, t.file.name].join('/');
  li.querySelector('.act').onclick = () => t.state === 'done' && t.outs ? save(t.outs, t.file.name).then(() => t.got = true) : remove(t);
  li.querySelector('.pages').onclick = () => pick(t);
  $('list').append(li); paint(t);
}
/* state: wait | run | done | kept | bad */
function paint(t) {
  const later = over(t.kind).includes(t), part = t.kind === 'pdf' && allot().get(t), li = t.li, q = s => li.querySelector(s), done = t.state === 'done';
  li.className = done ? 'ok' : t.state === 'bad' ? 'bad' : '';
  q('.pc').textContent = t.state === 'run' ? `${Math.floor(t.p * 100)}%` : done ? t.pics ? `${t.pics} ảnh` : percent(t.file.size, t.size) : '';
  q('.bar i').style.width = t.state === 'run' ? `${t.p * 100}%` : done ? t.pics ? '100%' : `${t.size / t.file.size * 100}%` : '0';
  q('.bar').hidden = ['wait', 'kept', 'bad'].includes(t.state);
  const sel = q('.pages'); sel.hidden = !(t.kind === 'pdf' && toPics() && !running && (t.pages > 1 || t.locked));
  sel.textContent = t.sel ? `Lấy ${t.sel.size}/${t.pages} trang, chọn lại` : t.pages ? part && part.length < t.pages ? `Lấy ${part.length}/${t.pages} trang, bấm để chọn` : `Lấy cả ${t.pages} trang, bấm để chọn` : 'Chọn trang';
  q('.sub').textContent = done && t.pics ? `${size(t.file.size)}. ${t.pics > 1 ? 'Ảnh lớn nhất' : 'Ảnh'} ${size(t.top)}${t.note ? `. ${t.note}` : ''}` : done ? `${size(t.file.size)} → ${size(t.size)}${t.note ? `. ${t.note}` : ''}` : [size(t.file.size), t.note, later && t.state === 'wait' && 'Để lượt sau', t.state === 'wait' && t.sign && !toPics() && 'Có chữ ký số, nén xong chữ ký mất hiệu lực'].filter(Boolean).join('. ');
  const dl = done && t.outs; q('.act use').setAttribute('href', dl ? '#i-down' : '#i-x');
  q('.act').setAttribute('aria-label', `${dl ? 'Tải' : 'Bỏ'} ${t.file.name}`); q('.act').hidden = running && !dl;
}
const toPics = () => get('job') === 'pics';
const visible = (k = tab) => tasks.filter(t => t.kind === k && ($('recursive').checked || !t.path.length));
/* Chia hạn mức trang cho các PDF: tệp đã chọn trang được giữ đủ, tệp còn lại lấy lần lượt từ trang đầu */
function allot() {
  const v = visible('pdf'), m = new Map(); let left = MAX_PAGES - v.reduce((s, t) => s + (t.sel?.size || 0), 0);
  for (const t of v) {
    if (t.sel) { m.set(t, [...t.sel].sort((a, b) => a - b)); continue; }
    if (!t.pages) continue;
    const a = []; for (let i = 1; i <= t.pages && a.length < left; i++) if (!t.skip?.has(i)) a.push(i);
    left -= a.length; m.set(t, a);
  }
  return m;
}
const cap = k => k === 'pdf' && toPics() ? MAX_PAGES : MAX[k];
/* Các tệp trong danh sách nhưng vượt hạn mức của lượt này */
function over(k = tab) {
  if (k === 'pdf' && toPics()) { const m = allot(); return visible(k).filter(t => m.get(t)?.length === 0); }
  return visible(k).slice(MAX[k]);
}
const pagesLeft = t => t.pages && !t.sel ? t.pages - new Set([...(t.skip || []), ...(t.made || [])]).size : 0;
/* Khung báo phần còn lại và nút làm lượt tiếp theo */
function leftBox() {
  const v = visible(), o = over(), pdf = tab === 'pdf' && toPics(), r = rest[tab].length + (pdf ? 0 : o.length), pg = pdf ? v.filter(t => t.state !== 'bad').reduce((s, t) => s + (t.made || t.state === 'wait' ? pagesLeft(t) - (t.made ? 0 : allot().get(t)?.length || 0) : 0), 0) : 0;
  const waiting = v.some(t => t.state === 'wait' && !o.includes(t));
  const what = [r && `${r} ${UNIT[tab]}`, pg > 0 && `${pg} trang`].filter(Boolean).join(' và ');
  $('left').hidden = !what && !(tab === 'video' && big.video);
  $('leftText').textContent = [tab === 'video' && big.video && `${big.video} video từ 1 GB trở lên nên không thêm được.`,
    what && `Mỗi lượt tối đa ${pdf ? `${MAX_PAGES} trang` : `${MAX[tab]} ${UNIT[tab]}`}. Còn ${what} để lượt sau.`].filter(Boolean).join(' ');
  $('next').hidden = running || !what || waiting;
}
async function next() {
  const v = visible(), pdf = tab === 'pdf' && toPics();
  if (v.some(t => t.outs && !t.got) && !await ask('Chưa tải kết quả về', 'Sang lượt tiếp theo thì kết quả của lượt này sẽ bị xoá khỏi danh sách.', 'Sang lượt sau', 'Để tải về đã')) return;
  for (const t of v) {
    if (t.state === 'wait') continue;
    if (pdf && t.state === 'done' && pagesLeft(t) > 0) { t.skip = new Set([...(t.skip || []), ...t.made]); Object.assign(t, { made: null, state: 'wait', note: '', outs: null, pics: 0 }); }
    else { tasks.splice(tasks.indexOf(t), 1); t.li.remove(); }
  }
  await add(rest[tab].splice(0)); tasks.forEach(paint); refresh();
}
/* Mỗi phần tuỳ chọn ghi rõ thuộc tab nào ở data-for; data-when là điều kiện thêm */
function layout() {
  const when = { ratio: get('goal') === 'ratio', limit: get('goal') === 'limit', pics: toPics(), shrink: !toPics() };
  document.querySelectorAll('[data-for],[data-when]').forEach(e => e.hidden = !((!e.dataset.for || e.dataset.for.split(' ').includes(tab)) && (!e.dataset.when || when[e.dataset.when])));
  $('levels').hidden = tab === 'image' && !when.ratio || tab === 'pdf' && when.pics;
  document.querySelector(`[name=level][value="${levels[tab]}"]`).checked = true;
  const n = UNIT[tab];
  $('dropTitle').textContent = touch ? `Thêm ${n}` : `Kéo thả ${n} hoặc cả thư mục vào đây`;
  $('dropHint').textContent = { image: 'JPG, PNG, WebP, HEIC, GIF', video: 'MP4, MOV, MKV, WebM', audio: 'MP3, M4A, WAV, FLAC', pdf: 'Thành ảnh dưới 1 MB, hoặc nén' }[tab] + `. Tối đa ${tab === 'pdf' && toPics() ? `${MAX_PAGES} trang` : tab === 'video' ? `${MAX.video} video dưới 1 GB` : `${MAX[tab]} ${tab === 'audio' ? 'tệp' : n}`} mỗi lượt`;
  $('files').accept = F.accept(tab);
  for (const k in KIND) {
    const b = $(`tab-${k}`), c = visible(k).length; b.setAttribute('aria-selected', k === tab); b.tabIndex = k === tab ? 0 : -1;
    b.querySelector('i').textContent = c || ''; b.querySelector('i').hidden = !c;
  }
  $('panel').setAttribute('aria-labelledby', `tab-${tab}`);
}
function go(k) { if (k === tab) return; tab = k; remember(); tasks.forEach(paint); refresh(); }
function refresh() {
  layout(); leftBox(); self.RZAds?.show(tab);
  const v = visible(), fin = v.filter(t => t.state === 'done'), outs = fin.flatMap(t => t.outs || []), pics = fin.reduce((s, t) => s + (t.pics || 0), 0), before = v.reduce((s, t) => s + t.file.size, 0);
  for (const t of tasks) t.li.hidden = !v.includes(t);
  $('empty').hidden = !!v.length; $('about').hidden = $('setup').hidden = !!v.length || standalone; $('clear').hidden = !v.length || running;
  const after = v.reduce((s, t) => s + (t.state === 'done' ? t.size : t.file.size), 0);
  $('totalText').textContent = !v.length ? 'Chưa có tệp nào' : pics ? `Đã tạo ${pics} ảnh` : fin.length ? `Tổng ${size(before)} còn` : `Tổng ${v.length} tệp`;
  $('totalSize').textContent = v.length ? size(pics ? fin.reduce((s, t) => s + t.size, 0) : after) : '';
  const late = over(), todo = v.filter(t => !t.saved && !late.includes(t)).length;
  $('go').disabled = !running && !todo;
  $('go').textContent = running ? (stop ? 'Đang dừng…' : 'Dừng') : tab === 'pdf' && toPics() ? outs.length ? 'Chuyển lại' : `Chuyển${todo ? ` ${todo} PDF` : ' PDF'} thành ảnh` : `${v.some(t => t.state !== 'wait') ? 'Nén lại' : 'Nén'}${todo ? ` ${todo} tệp` : ''}`;
  $('save').hidden = running || !outs.length; $('save').textContent = outs.length < 2 ? 'Tải về' : `${way(outs) === 'share' ? 'Lưu' : 'Tải'} ${outs.length} ${pics ? 'ảnh' : 'tệp'}${way(outs) === 'zip' ? ' (.zip)' : ''}`;
  $('go').classList.toggle('main', !outs.length || running); $('go').classList.toggle('ghost', !!outs.length && !running);
  $('save').className = 'main';
  $('dirOpts').hidden = !tasks.filter(t => t.kind === tab).some(t => t.path.length);
  destNote();
  document.querySelectorAll('aside input,aside select').forEach(e => e.disabled = running);
  $('drop').disabled = $('pickDir').disabled = $('next').disabled = running;
}
function destNote() {
  const pdf = tab === 'pdf', over = [...$('dest').options].find(o => o.value === 'overwrite');
  for (const o of $('dest').options) if (o.value !== 'download') o.disabled = !F.canFolder;
  over.hidden = pdf; over.disabled ||= pdf; if (pdf && $('dest').value === 'overwrite') $('dest').value = 'download';
  const d = $('dest').value; let n = '';
  if (!F.canFolder) n = self !== self.top ? 'Bản xem thử này chỉ tải về được, không lưu thẳng vào thư mục.' : 'Lưu thẳng vào thư mục chỉ có trên Chrome và Edge.';
  else if (d === 'folder') n = outDir ? `Sẽ lưu vào “${outDir.name}”.` : 'Trình duyệt sẽ hỏi thư mục khi bấm Nén.';
  else if (d === 'overwrite') n = 'Chỉ ghi đè được tệp thêm bằng nút Chọn cả thư mục hoặc kéo thả thư mục.';
  $('destNote').textContent = n; $('destNote').hidden = !n;
}
function remove(t) { if (running) return; tasks.splice(tasks.indexOf(t), 1); t.li.remove(); tasks.forEach(paint); refresh(); }

/* ---------- Thêm tệp ---------- */
async function add(list) {
  let skip = 0, dup = 0; const got = {}; big.video = 0;
  for (const f of list) {
    const kind = F.kindOf(f.file.name) || (/^(image|video|audio)\//.exec(f.file.type) || [])[1] || (f.file.type === 'application/pdf' ? 'pdf' : '');
    if (!kind) { skip++; continue; }
    const key = [...f.path, f.file.name, f.file.size, f.file.lastModified].join('/');
    if (tasks.some(t => t.key === key) || rest[kind].some(r => r.key === key)) { dup++; continue; }
    got[kind] ??= 0;
    if (kind === 'video' && f.file.size >= MAX_VIDEO) { big.video++; continue; }
    if (tasks.filter(t => t.kind === kind).length >= cap(kind)) { rest[kind].push({ ...f, key }); continue; }
    const t = { ...f, kind, key, state: 'wait', p: 0 }; tasks.push(t); addRow(t); got[kind]++; if (kind === 'pdf') look(t);
  }
  if (Object.keys(got).length && !(tab in got)) go(Object.keys(KIND).find(k => got[k]));
  const other = Object.keys(KIND).filter(k => k !== tab && k in got).map(k => `${got[k]} tệp vào tab ${KIND[k]}`);
  if (skip || dup || other.length) toast([other.length && `Đã đưa ${other.join(', ')}`, skip && `Bỏ qua ${skip} tệp chưa hỗ trợ`, dup && `${dup} tệp đã có trong danh sách`].filter(Boolean).join('. '));
  refresh();
}
async function look(t) {
  try { Object.assign(t, await RZPdf.info(t)); } catch (e) { if (t.state === 'wait') Object.assign(t, { state: 'bad', note: e.message }); }
  if (tasks.includes(t)) { tasks.forEach(paint); refresh(); }
}
const guard = fn => async (...a) => { try { await fn(...a); } catch (e) { if (e.name !== 'AbortError') toast(e.message); } };
$('drop').onclick = () => $('files').click();
$('files').onchange = guard(async e => { const l = F.fromInput(e.target.files); await add(l); e.target.value = ''; });
$('dirInput').onchange = guard(async e => { const l = F.fromInput(e.target.files); await add(l); e.target.value = ''; });
$('pickDir').onclick = guard(async () => {
  if (!F.canFolder) return $('dirInput').click();
  const d = await showDirectoryPicker({ id: 'resize-in' }), l = []; for await (const f of F.walk(d)) l.push(f);
  l.sort((a, b) => [...a.path, a.file.name].join('/').localeCompare([...b.path, b.file.name].join('/'), 'vi'));
  if (!l.length) return toast('Thư mục này không có tệp nào ReSize đọc được'); await add(l);
});
let depth = 0;
addEventListener('dragenter', e => { e.preventDefault(); depth++; $('drop').classList.add('over'); });
addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; $('drop').classList.remove('over'); } });
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', guard(async e => { e.preventDefault(); depth = 0; $('drop').classList.remove('over'); if (!running) await add(await F.fromDrop(e.dataTransfer)); }));
$('clear').onclick = () => { for (const t of tasks.filter(t => t.kind === tab)) { tasks.splice(tasks.indexOf(t), 1); t.li.remove(); } rest[tab] = []; big.video = 0; refresh(); };
$('next').onclick = guard(next);

/* ---------- Tuỳ chọn ---------- */
document.querySelectorAll('[name=level]').forEach(r => r.onchange = () => { levels[tab] = +r.value; if (tab === 'image') $('quality').value = $('qOut').value = QUALITY[levels.image]; });
$('quality').oninput = () => $('qOut').value = $('quality').value;
$('dest').onchange = guard(async () => { outDir = null; destNote(); });
document.querySelector('aside').addEventListener('change', () => { remember(); tasks.forEach(paint); refresh(); });
for (const k in KIND) $(`tab-${k}`).onclick = () => go(k);
$('tabs').onkeydown = e => {
  const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (!d) return;
  const ks = Object.keys(KIND), k = ks[(ks.indexOf(tab) + d + ks.length) % ks.length]; go(k); $(`tab-${k}`).focus();
};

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
async function pics(t, { dest }, prog) {
  const { out, pages } = await RZPdf.images(t, n => { t.pages = n; return t.took = allot().get(t) || []; }, LIMIT, password(t), prog), base = F.split(t.file.name)[0];
  const outs = out.map(o => ({ blob: o.blob, name: pages > 1 ? `${base}_trang-${o.page}.jpg` : `${base}.jpg`, dir: t.path }));
  if (dest === 'folder') { for (const o of outs) await F.toFolder(outDir, t, o.blob, o.name, $('structure').checked, '_resize'); t.note = `Đã lưu vào ${outDir.name}`; }
  else t.outs = outs;
  Object.assign(t, { state: 'done', pages, made: new Set([...(t.made || []), ...t.took]), pics: outs.length, size: outs.reduce((s, o) => s + o.blob.size, 0), top: Math.max(...outs.map(o => o.blob.size)) });
}
async function one(t, set) {
  const { dest } = set;
  Object.assign(t, { state: 'run', p: 0, note: '', outs: null, pics: 0 }); paint(t); t.li.scrollIntoView({ block: 'nearest' });
  let last = 0; const prog = p => { t.p = Math.min(1, p); const n = performance.now(); if (n - last > 80) { last = n; paint(t); } };
  if (t.kind === 'pdf' && set.pics) return pics(t, set, prog);
  const r = t.kind === 'image' ? await image(t.file, set.image, prog) : t.kind === 'pdf' ? await RZPdf.compress(t, set.level, prog)
    : await RZMedia[t.kind](t.file, { level: set.level, height: +$('height').value, fps: +$('fps').value, mute: $('mute').checked, format: $('format').value }, prog);
  if (r.keep) { t.state = 'kept'; t.note = r.keep; return; }
  const name = r.ext ? F.split(t.file.name)[0] + r.ext : t.file.name;
  t.size = r.blob.size; t.note = r.note || (r.ext && r.ext.toLowerCase() !== F.split(t.file.name)[1].toLowerCase() ? `Đổi sang ${r.ext.slice(1).toUpperCase()}` : '');
  if (dest === 'overwrite') { const n = await F.overwrite(t, r.blob, name); t.saved = true; t.note = `Đã ghi đè${n !== t.file.name ? ` thành ${n}` : ''}`; }
  else if (dest === 'folder') { const n = await F.toFolder(outDir, t, r.blob, name, $('structure').checked, t.kind === 'image' && (set.image.limit || set.image.scale < 1) ? '_resize' : '_compressed'); t.note = `Đã lưu ${n}`; }
  else t.outs = [{ blob: r.blob, name, dir: t.path }];
  t.state = 'done';
}
async function start() {
  const dest = $('dest').value; let list = visible().filter(t => !t.saved && !over().includes(t));
  const set = { dest, level: levels[tab], pics: toPics(), image: get('goal') === 'limit' ? { limit: LIMIT, scale: 1, quality: 80, png: true } : { scale: +$('scale').value, floor: +$('scale').value >= .5 ? FLOOR : 0, quality: +$('quality').value, png: $('png').checked } };
  const share = allot(), fresh = t => tab === 'pdf' && set.pics ? !t.made || share.get(t)?.some(n => !t.made.has(n)) : !t.ran;
  if (self.RZAds && spent[tab] && list.some(fresh) && !await RZAds.gate(tab)) return;
  if (tab === 'pdf' && !set.pics) {
    const s = list.filter(t => t.sign);
    if (s.length) {
      const all = s.length === list.length;
      const yes = await ask('PDF có chữ ký số', `${s.length === 1 ? s[0].file.name : `${s.length} tệp`} có chữ ký số, ví dụ hoá đơn điện tử. Bản nén sẽ mất hiệu lực chữ ký, bản gốc vẫn còn nguyên.`, 'Vẫn nén', all ? 'Thôi' : 'Bỏ qua tệp có chữ ký');
      if (!yes) { if (all) return; list = list.filter(t => !t.sign); }
    }
  }
  if (dest === 'folder') { outDir ??= await showDirectoryPicker({ id: 'resize-out', mode: 'readwrite' }); if (!await F.allow(outDir)) return toast('Chưa được cấp quyền ghi vào thư mục'); }
  if (dest === 'overwrite') {
    const ok = list.filter(t => t.handle && t.root);
    if (!ok.length) return toast('Không có tệp nào ghi đè được, hãy thêm bằng nút Chọn cả thư mục');
    const rest = list.length - ok.length; list = ok;
    if (!await ask('Ghi đè tệp gốc?', `${ok.length} tệp sẽ được thay bằng bản đã nén. Bản gốc được chép vào thư mục “Original” trước khi thay.${rest ? ` ${rest} tệp không nằm trong thư mục đã chọn sẽ được bỏ qua.` : ''}`, 'Ghi đè')) return;
    for (const r of new Set(list.map(t => t.root))) if (!await F.allow(r)) return toast('Chưa được cấp quyền ghi vào thư mục');
  }
  const tabRun = tab; running = true; stop = false; let lock; try { lock = await navigator.wakeLock?.request('screen'); } catch {}
  for (const t of list) Object.assign(t, { state: 'wait', note: '', outs: null, pics: 0, got: false });
  tasks.forEach(paint); refresh();
  for (const t of list) {
    if (stop) break;
    try { await one(t, set); t.ran = true; spent[tabRun] = true; } catch (e) { if (stop) Object.assign(t, { state: 'wait', note: 'Đã dừng' }); else { console.error(e); Object.assign(t, { state: 'bad', note: e.message || 'Có lỗi khi xử lý' }); } }
    paint(t); refresh();
  }
  running = false; lock?.release?.().catch(() => {}); tasks.forEach(paint); refresh();
  const n = s => list.filter(t => t.state === s).length;
  toast(stop ? 'Đã dừng' : [`Xong ${n('done')} tệp`, n('kept') && `${n('kept')} tệp giữ nguyên`, n('bad') && `${n('bad')} tệp lỗi`].filter(Boolean).join(', '));
}
$('go').onclick = guard(async () => { if (running) { stop = true; refresh(); worker?.stopNow?.(); RZMedia.cancel(); RZPdf.cancel(); } else await start(); });

/* ---------- Lưu ---------- */
const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const fileOf = o => new File([o.blob], o.name, { type: o.blob.type });
/* iPhone: bảng chia sẻ cho lưu thẳng vào Ảnh. Android: tải từng ảnh để có ngay trong thư viện. Máy tính: gói .zip */
function way(outs) {
  if (self.claude?.use) return outs.length > 1 ? 'zip' : 'each';
  if (ios && navigator.canShare?.({ files: outs.map(fileOf) })) return 'share';
  return outs.length === 1 || (touch && outs.length <= 30) ? 'each' : 'zip';
}
const save = guard(async (outs, title = 'ReSize') => {
  let w = way(outs);
  if (w === 'share') try { return await navigator.share({ files: outs.map(fileOf) }); } catch (e) { if (e.name === 'AbortError') return; w = outs.length > 1 ? 'zip' : 'each'; }
  if (w === 'each') { for (const [i, o] of outs.entries()) { if (i) await new Promise(r => setTimeout(r, 400)); await F.download(o.blob, o.name); } return; }
  await F.download(await F.zip(outs.map(o => ({ blob: o.blob, name: [...($('structure').checked ? o.dir : []), o.name].join('/') }))), `${F.split(title)[0] || title}.zip`);
});
$('save').onclick = async () => { $('save').disabled = true; const l = visible().filter(t => t.state === 'done' && t.outs); try { await save(l.flatMap(t => t.outs)); l.forEach(t => t.got = true); } finally { $('save').disabled = false; } };

/* ---------- Chọn trang PDF ---------- */
/* "1-3, 5" thành tập số trang; null nếu gõ sai */
function parse(text, max) {
  const s = new Set();
  for (const p of text.split(/[,;\s]+/).filter(Boolean).join(',').replace(/,?-,?/g, '-').split(',')) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(p); if (!m) return null;
    const a = +m[1], b = +(m[2] || m[1]); if (a < 1 || b > max || a > b) return null;
    for (let i = a; i <= b; i++) s.add(i);
  }
  return s;
}
function brief(s) {
  const a = [...s].sort((x, y) => x - y), r = [];
  for (let i = 0; i < a.length; i++) { const f = a[i]; while (a[i + 1] === a[i] + 1) i++; r.push(f === a[i] ? f : `${f}-${a[i]}`); }
  return r.join(', ');
}
const pick = guard(async t => {
  const doc = await RZPdf.open(t, password(t)), max = t.pages = doc.numPages, d = $('pick'), grid = $('pickGrid'); t.locked = false;
  const room = MAX_PAGES - visible('pdf').reduce((s, x) => s + (x !== t && x.sel?.size || 0), 0), first = brief(new Set(t.sel || allot().get(t)));
  let sel = new Set(t.sel || allot().get(t)), queue = Promise.resolve(), open = true;
  const show = typing => {
    [...grid.children].forEach((b, i) => b.setAttribute('aria-pressed', sel.has(i + 1)));
    if (!typing) $('pickText').value = brief(sel);
    $('pickCount').textContent = room < 1 ? `Các PDF khác đã chọn đủ ${MAX_PAGES} trang của lượt này` : sel.size > room ? `Đã chọn ${sel.size} trang, lượt này chỉ còn lấy được ${room}` : sel.size ? `Đã chọn ${sel.size}/${max} trang` : 'Chưa chọn trang nào';
    $('pickOk').disabled = !sel.size || sel.size > room;
  };
  const seen = new IntersectionObserver(es => es.forEach(e => {
    if (!e.isIntersecting) return; seen.unobserve(e.target);
    queue = queue.then(async () => { if (open) e.target.firstChild.replaceChildren(await RZPdf.thumb(doc, +e.target.dataset.n, 220)); }).catch(() => {});
  }), { root: grid, rootMargin: '200px' });
  grid.replaceChildren(...Array.from({ length: max }, (_, i) => {
    const b = document.createElement('button'); b.type = 'button'; b.dataset.n = i + 1; b.innerHTML = '<span></span><b></b>'; b.lastChild.textContent = i + 1; b.setAttribute('aria-label', `Trang ${i + 1}`);
    b.onclick = () => { sel.has(i + 1) ? sel.delete(i + 1) : sel.add(i + 1); show(); }; seen.observe(b); return b;
  }));
  $('pickName').textContent = t.file.name;
  $('pickText').oninput = () => { const s = parse($('pickText').value, max); if (s) { sel = s; show(true); } else { $('pickCount').textContent = `Gõ số trang từ 1 đến ${max}, ví dụ 1-3, 5`; $('pickOk').disabled = true; } };
  const all = Math.max(0, Math.min(max, room)); $('pickAll').textContent = all < max ? `${all} trang đầu` : 'Tất cả'; $('pickAll').hidden = !all;
  $('pickAll').onclick = () => { sel = new Set(Array.from({ length: all }, (_, i) => i + 1)); show(); };
  $('pickNone').onclick = () => { sel = new Set(); show(); };
  $('pickForm').onsubmit = e => { e.preventDefault(); if ($('pickOk').disabled) return; if (brief(sel) !== first) t.sel = sel; d.close(); };
  $('pickNo').onclick = () => d.close();
  d.onclose = () => { open = false; seen.disconnect(); grid.replaceChildren(); queue.then(() => RZPdf.close(doc)); tasks.forEach(paint); refresh(); };
  show(); d.showModal();
});
addEventListener('beforeunload', e => { if (running) e.preventDefault(); });
refresh();

/* ---------- Cài thành ứng dụng ---------- */
{
  const own = self === self.top && isSecureContext && location.protocol.startsWith('http');
  const ua = navigator.userAgent, android = /Android/.test(ua), phone = (ios || android) && !standalone;
  /* Safari thật có "Version/" và "Safari/"; trình duyệt khác hoặc trang mở trong Zalo, Facebook thì không */
  const safari = ios && /Version\/[\d.]+.*Safari\//.test(ua) && !/CriOS|FxiOS|EdgiOS|Zalo|FBA[NV]|Instagram|Line\//.test(ua);
  const HOME = 'https://nen-anh-video.github.io/';
  let prompt = null;
  /* Điện thoại luôn thấy nút khi chưa mở từ ứng dụng đã cài; máy tính chỉ thấy khi trình duyệt cho cài */
  const show = () => { $('install').hidden = !(phone || prompt && !standalone); $('setupGo').hidden = !phone; };
  if (own && 'serviceWorker' in navigator) {
    const sw = navigator.serviceWorker, had = !!sw.controller;
    sw.register('sw.js', { updateViaCache: 'none' }).then(r => document.addEventListener('visibilitychange', () => { if (!document.hidden) r.update().catch(() => {}); })).catch(() => {});
    /* Có bản mới: tự tải lại, nhưng chỉ khi không nén, danh sách trống và không mở hộp thoại nào */
    let fresh = false; const swap = () => { if (fresh && !running && !tasks.length && !document.querySelector('dialog[open]')) { fresh = false; location.reload(); } };
    if (had) sw.addEventListener('controllerchange', () => { fresh = true; swap(); });
    setInterval(swap, 2000);
  }
  addEventListener('beforeinstallprompt', e => { e.preventDefault(); prompt = e; show(); });
  addEventListener('appinstalled', () => { prompt = null; show(); toast('Đã cài ReSize, mở từ màn hình chính'); });
  show();
  $('install').onclick = $('setupGo').onclick = guard(async () => {
    if (prompt) { const p = prompt; prompt = null; show(); return void await p.prompt(); }
    if (!own) return void await ask('Mở trang chính để cài', `Bản đang mở không cài được. Hãy mở ${HOME} bằng ${ios ? 'Safari' : 'Chrome'} rồi bấm Cài ứng dụng.`, 'Đã hiểu', 'Đóng');
    if (safari) return void await ask('Cài ReSize lên iPhone', '1. Bấm nút Chia sẻ của Safari.\n2. Kéo xuống, chọn “Thêm vào MH chính”.\n3. Bấm Thêm.', 'Đã hiểu', 'Đóng');
    if (ios) { if (await ask('Mở bằng Safari để cài', `Trình duyệt đang dùng có thể không cài được. Bấm Chép địa chỉ, mở Safari, dán vào rồi bấm Cài ứng dụng.`, 'Chép địa chỉ', 'Đóng')) { await navigator.clipboard.writeText(HOME); toast('Đã chép địa chỉ'); } return; }
    if (await ask('Cài ReSize lên Android', '1. Bấm nút ⋮ ở góc trên bên phải trình duyệt.\n2. Chọn “Thêm vào màn hình chính” hoặc “Cài đặt ứng dụng”.\n\nKhông thấy mục này thì bấm Mở bằng Chrome rồi làm lại. Nếu đã cài rồi, tìm ReSize trong danh sách ứng dụng của máy.', 'Mở bằng Chrome', 'Đóng'))
      location.href = `intent://${location.host}${location.pathname}#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(HOME)};end`;
  });
}
})();

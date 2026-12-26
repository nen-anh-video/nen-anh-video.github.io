/* Nén video và âm thanh bằng bộ mã hoá có sẵn của trình duyệt (WebCodecs), qua thư viện Mediabunny. */
(() => {
const M = self.Mediabunny;
let current = null;
/* bpp: số bit cho mỗi điểm ảnh; keep: tỷ lệ tối đa so với bitrate gốc */
const V = [{ bpp: .1, keep: .7, a: 160e3 }, { bpp: .065, keep: .45, a: 128e3 }, { bpp: .035, keep: .25, a: 96e3 }];
const A = [160e3, 128e3, 80e3];
const KEEP = 'Tệp đã gọn sẵn, giữ bản gốc';
const Q = bitrate => new M.Quality({ bitrate: Math.round(bitrate), bitrateMode: 'variable' });

const supported = () => typeof VideoEncoder !== 'undefined' && typeof AudioEncoder !== 'undefined';
let mp3;
const ensureMp3 = () => mp3 ??= (async () => { if (!await M.canEncodeAudio('mp3')) self.MediabunnyMp3Encoder.registerMp3Encoder(); })();

async function open(file) {
  const input = new M.Input({ source: new M.BlobSource(file), formats: M.ALL_FORMATS });
  try { if (!await input.canRead()) throw 0; } catch { throw new Error('Chưa hỗ trợ định dạng này, hoặc tệp bị hỏng'); }
  return input;
}
async function run(input, format, video, audio, tracks, progress) {
  const target = new M.BufferTarget(), output = new M.Output({ format, target });
  const c = current = await M.Conversion.init({ input, output, video, audio, tracks: 'primary', tags: t => t, showWarnings: false });
  const lost = c.discardedTracks.filter(d => d.reason !== 'discarded_by_user' && ['video', 'audio'].includes(d.track.type));
  if (lost.length || !c.isValid) {
    const d = lost[0], src = d && /source/.test(d.reason);
    throw new Error(src ? `Trình duyệt này không đọc được phần ${d.track.type === 'video' ? 'hình' : 'tiếng'} của tệp` : 'Trình duyệt này không mã hoá được tệp');
  }
  c.onProgress = progress;
  await c.execute();
  return target.buffer;
}

async function video(file, o, progress) {
  if (!supported()) throw new Error('Trình duyệt này chưa nén được video, hãy cập nhật hoặc dùng Chrome');
  const input = await open(file);
  try {
    const v = await input.getPrimaryVideoTrack(), a = await input.getPrimaryAudioTrack();
    if (!v) throw new Error('Tệp không có phần hình');
    const L = V[o.level], W = await v.getDisplayWidth(), H = await v.getDisplayHeight();
    const st = await v.computePacketStats(200), fps = Math.min(st.averagePacketRate || 30, 120);
    const s = Math.min(1, (o.height || Infinity) / Math.min(W, H)), even = n => Math.max(2, Math.round(n * s / 2) * 2);
    const w = even(W), h = even(H), rate = o.fps && fps > o.fps + 1 ? o.fps : fps > 31 ? Math.round(fps) : 0; /* nhiều bộ mã hoá ngầm hiểu 30 hình/giây nếu không khai báo */
    /* tính theo cả tệp vì đoạn đầu có thể không đại diện */
    const whole = file.size * 8 / (await input.computeDuration());
    const srcV = Math.max(5e4, whole - (a ? (await a.computePacketStats(200)).averageBitrate : 0));
    const bps = Math.max(8e4, Math.min(w * h * (rate || fps) * L.bpp, srcV * L.keep));
    const codec = await M.getFirstEncodableVideoCodec(['avc', 'hevc', 'vp9', 'av1'], { width: w, height: h, quality: Q(bps) });
    if (!codec) throw new Error('Trình duyệt này không có bộ nén video phù hợp');
    const vo = { codec, quality: Q(bps), width: w, height: h, fit: 'fill', hardwareAcceleration: 'no-preference', ...(rate && { frameRate: rate }) };
    let ao = { discard: true };
    if (a && !o.mute) {
      const ab = (await a.computePacketStats(200)).averageBitrate, ac = await a.getCodec();
      if (['aac', 'mp3'].includes(ac) && ab <= L.a * 1.15) ao = {};
      else {
        await ensureMp3();
        const ch = Math.min(2, await a.getNumberOfChannels()), t = Math.min(L.a, Math.max(48e3, ab));
        ao = { codec: await M.getFirstEncodableAudioCodec(['aac', 'mp3', 'opus'], { numberOfChannels: ch, sampleRate: 48000, quality: Q(t) }), quality: Q(t), numberOfChannels: ch, sampleRate: 48000 };
      }
    }
    const buf = await run(input, new M.Mp4OutputFormat({ fastStart: 'in-memory' }), vo, ao, null, progress);
    /* đổi độ phân giải hay bỏ tiếng vẫn phải nhỏ hơn bản gốc mới lưu */
    return buf.byteLength < file.size ? { blob: new Blob([buf], { type: 'video/mp4' }), ext: '.mp4' } : { keep: KEEP };
  } finally { current = null; input.dispose?.(); }
}

async function audio(file, o, progress) {
  if (typeof AudioEncoder === 'undefined') throw new Error('Trình duyệt này chưa nén được âm thanh, hãy cập nhật hoặc dùng Chrome');
  const input = await open(file);
  try {
    const a = await input.getPrimaryAudioTrack();
    if (!a) throw new Error('Tệp không có phần tiếng');
    await ensureMp3();
    const src = (await a.computePacketStats(200)).averageBitrate, ch = Math.min(2, await a.getNumberOfChannels());
    const sr = await a.getSampleRate(), rate = sr === 44100 ? 44100 : 48000;
    const mono = ch === 1 ? .6 : 1, bps = Math.max(32e3, Math.min(A[o.level] * mono, src * .9));
    const opt = { numberOfChannels: ch, sampleRate: rate, quality: Q(bps) };
    let codec = o.format === 'mp3' ? 'mp3' : 'aac', note = '';
    if (codec === 'aac' && !await M.canEncodeAudio('aac', opt)) { codec = 'mp3'; note = 'Đổi sang MP3 vì trình duyệt không xuất được M4A'; }
    const format = codec === 'mp3' ? new M.Mp3OutputFormat() : new M.Mp4OutputFormat({ fastStart: 'in-memory' });
    const buf = await run(input, format, { discard: true }, { codec, ...opt, forceTranscode: true }, null, progress);
    return buf.byteLength < file.size ? { blob: new Blob([buf], { type: codec === 'mp3' ? 'audio/mpeg' : 'audio/mp4' }), ext: codec === 'mp3' ? '.mp3' : '.m4a', note } : { keep: KEEP };
  } finally { current = null; input.dispose?.(); }
}
self.RZMedia = { video, audio, cancel: () => current?.cancel() };
})();

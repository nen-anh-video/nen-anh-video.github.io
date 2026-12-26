importScripts('lib/image-libs.js', 'image.js');
onmessage = async ({ data: { id, file, opts } }) => {
  try { const r = await RZImage.process(file, opts, p => postMessage({ id, p })); postMessage({ id, r }); }
  catch (e) { postMessage({ id, e: e.message || String(e) }); }
};

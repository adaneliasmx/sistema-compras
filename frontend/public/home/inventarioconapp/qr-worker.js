/* ZXing-WASM 3.1.8, MIT. All assets are served locally. */
importScripts('vendor/zxing-reader-3.1.8.js');
const ready = ZXingWASM.prepareZXingModule({
  overrides: { locateFile: () => new URL('vendor/zxing_reader.wasm', self.location.href).href },
  fireImmediately: true
});
ready.then(() => postMessage({ ready: true })).catch(e => postMessage({ error: String(e) }));
self.onmessage = async ({ data }) => {
  try {
    await ready;
    const results = await ZXingWASM.readBarcodes(data.image, {
      formats: ['QRCode'], tryHarder: true, tryRotate: true, tryInvert: true,
      tryDownscale: true, maxNumberOfSymbols: 8, returnErrors: false
    });
    postMessage({ id: data.id, results: results.map(r => ({ rawValue: r.text, position: r.position })) });
  } catch (e) { postMessage({ id: data.id, error: String(e) }); }
};

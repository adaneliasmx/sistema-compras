/* Camera/decoder only. Payload interpretation belongs to app.js. */
(function (root) {
  'use strict';
  const assetBase = new URL('.', document.currentScript.src);
  // object-fit: cover geometry, then digital zoom, then the visible aiming square.
  function geometry(vw, vh, width, height, zoom = 1, fraction = .72) {
    const scale = Math.max(width / vw, height / vh);
    const sw = width / scale / zoom, sh = height / scale / zoom;
    const view = { x: (vw - sw) / 2, y: (vh - sh) / 2, w: sw, h: sh };
    const side = Math.min(sw, sh) * fraction;
    return { view, roi: { x: (vw - side) / 2, y: (vh - side) / 2, w: side, h: side } };
  }
  class Camera {
    constructor({ host, frame, onResult, accepts, onStatus, onSettings }) {
      Object.assign(this, { host, frame, onResult, accepts, onStatus, onSettings });
      this.video = document.createElement('video');
      this.video.muted = true; this.video.playsInline = true;
      this.video.className = 'qr-source';
      this.preview = document.createElement('canvas'); this.preview.className = 'qr-preview';
      this.canvas = document.createElement('canvas');
      this.host.replaceChildren(this.video, this.preview);
      this.digitalZoom = 1; this.epoch = 0; this.pending = new Map(); this.nextId = 0;
      this.paused = false; this.busy = false; this.stopped = false;
      this.zoomQueue = Promise.resolve();
      this.worker = new Worker(new URL('qr-worker.js', assetBase));
      this.workerReady = new Promise((resolve, reject) => {
        const timeout = this.initTimer = setTimeout(() => reject(new Error('No cargó el motor QR local')), 15000);
        this.worker.onmessage = ({ data }) => {
          if (data.ready) { clearTimeout(timeout); resolve(); }
          else if (!data.id && data.error) { clearTimeout(timeout); reject(new Error(data.error)); }
          else {
            const p = this.pending.get(data.id);
            if (p) { clearTimeout(p.timer); this.pending.delete(data.id); data.error ? p.reject(new Error(data.error)) : p.resolve(data.results); }
          }
        };
        this.worker.onerror = () => { clearTimeout(timeout); reject(new Error('No se pudo iniciar el lector QR')); };
      });
      // Register a handler immediately, even while waiting for camera permission.
      this.workerReady.catch(() => {});
    }
    async start(deviceId) {
      const epoch = ++this.epoch;
      const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: {
        ...(deviceId ? { deviceId: { exact: deviceId } } : { facingMode: { ideal: 'environment' } }),
        width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30, max: 30 }
      } });
      if (this.stopped || epoch !== this.epoch) { stream.getTracks().forEach(t => t.stop()); return; }
      this.stream = stream; this.track = stream.getVideoTracks()[0];
      this.video.srcObject = stream;
      await this.video.play(); await this.workerReady;
      if (this.stopped || epoch !== this.epoch) return;
      this.caps = this.track.getCapabilities ? this.track.getCapabilities() : {};
      this.hardwareZoom = !!(this.caps.zoom && this.caps.zoom.max > this.caps.zoom.min);
      this.zoom = this.hardwareZoom ? (this.track.getSettings().zoom || this.caps.zoom.min) : 1;
      try { await this.focus(); } catch (_) { /* Camera still usable with automatic default. */ }
      try {
        if (typeof BarcodeDetector !== 'undefined' && (await BarcodeDetector.getSupportedFormats()).includes('qr_code'))
          this.native = new BarcodeDetector({ formats: ['qr_code'] });
      } catch (_) { this.native = null; }
      if (this.stopped || epoch !== this.epoch) return;
      this.reportSettings(); this.paint(); this.schedule();
    }
    reportSettings() {
      const cap = this.hardwareZoom ? this.caps.zoom : { min: 1, max: 4, step: .1 };
      this.onSettings({ ...cap, value: this.zoom, mode: this.hardwareZoom ? 'cámara' : 'digital',
        torch: !!this.caps.torch, focus: !!this.caps.focusMode?.includes('continuous'),
        actual: this.track.getSettings() });
    }
    rects() {
      const box = this.host.getBoundingClientRect();
      return geometry(this.video.videoWidth, this.video.videoHeight, box.width, box.height, this.digitalZoom);
    }
    paint() {
      if (this.stopped) return;
      if (!this.paused && this.video.readyState >= 2) {
        const box = this.host.getBoundingClientRect(), ratio = Math.min(devicePixelRatio || 1, 2);
        const width = Math.round(box.width * ratio), height = Math.round(box.height * ratio);
        if (this.preview.width !== width || this.preview.height !== height) { this.preview.width = width; this.preview.height = height; }
        if (width && height) {
          const r = this.rects().view;
          this.preview.getContext('2d').drawImage(this.video, r.x, r.y, r.w, r.h, 0, 0, width, height);
          const side = Math.min(box.width, box.height) * .72;
          this.frame.style.width = side + 'px'; this.frame.style.height = side + 'px';
        }
      }
      this.animation = requestAnimationFrame(() => this.paint());
    }
    schedule() {
      clearTimeout(this.timer);
      if (!this.stopped && !this.paused) this.timer = setTimeout(async () => { await this.capture(false); this.schedule(); }, 160);
    }
    pause(value) { this.paused = value; ++this.epoch; clearTimeout(this.timer); if (!value) this.schedule(); }
    async wasm(canvas) {
      await this.workerReady;
      if (this.stopped) return [];
      const image = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, canvas.width, canvas.height);
      const id = ++this.nextId;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('El motor QR tardó demasiado; reinicia la cámara')); }, 10000);
        this.pending.set(id, { resolve, reject, timer });
        this.worker.postMessage({ id, image }, [image.data.buffer]);
      });
    }
    async decode(canvas) {
      let results = [];
      if (this.native) {
        try { results = await this.native.detect(canvas); } catch (_) { this.native = null; }
        if (results.some(r => this.accepts(r.rawValue))) return results;
      }
      // Even if the native reader finds SKF, give the dense CUESTO QR a chance.
      const extra = await this.wasm(canvas);
      return [...new Map([...results, ...extra].map(r => [r.rawValue, r])).values()];
    }
    async deliver(results, epoch) {
      if (this.stopped || this.paused || epoch !== this.epoch) return false;
      const matches = [...new Set(results.filter(r => this.accepts(r.rawValue)).map(r => r.rawValue))];
      if (matches.length > 1) { this.onStatus('Hay varios QR válidos. Centra una sola etiqueta.', 'warn'); return true; }
      if (matches.length === 1) { await this.onResult(matches[0]); return true; }
      return false;
    }
    async capture(manual) {
      if (this.stopped || this.paused || this.video.readyState < 2) return;
      if (this.busy) { if (manual) this.manualQueued = true; return; }
      this.busy = true; this.idle = new Promise(resolve => { this.resolveIdle = resolve; });
      const epoch = this.epoch; const started = performance.now();
      try {
        const r = this.rects().roi;
        // Preserve source pixels; never resize to the screen's ~200px aiming box.
        this.canvas.width = Math.max(1, Math.round(r.w)); this.canvas.height = Math.max(1, Math.round(r.h));
        this.canvas.getContext('2d', { willReadFrequently: true }).drawImage(this.video, r.x, r.y, r.w, r.h, 0, 0, this.canvas.width, this.canvas.height);
        const results = await this.decode(this.canvas);
        if (this.stopped || this.paused || epoch !== this.epoch) return;
        const delivered = await this.deliver(results, epoch);
        this.diagnostics = { video: [this.video.videoWidth, this.video.videoHeight], roi: [this.canvas.width, this.canvas.height],
          zoom: this.zoom, mode: this.hardwareZoom ? 'cámara' : 'digital', milliseconds: Math.round(performance.now() - started), motor: this.native ? 'nativo + ZXing-WASM' : 'ZXing-WASM' };
        if (!delivered && manual) this.onStatus(results.length ? 'QR ajeno al tipo seleccionado. Centra el QR correcto.' : 'Sin lectura. Mantén el QR completo dentro del marco y prueba otra distancia o luz.', 'warn');
      } catch (e) {
        if (!this.stopped && epoch === this.epoch) { this.pause(true); this.onStatus(e.message, 'error'); }
      } finally {
        this.busy = false; this.resolveIdle?.();
        if (this.manualQueued) { this.manualQueued = false; setTimeout(() => this.capture(true), 0); }
      }
    }
    async setZoom(value) {
      const epoch = ++this.epoch;
      this.zoomQueue = this.zoomQueue.catch(() => {}).then(async () => {
        if (this.stopped || epoch !== this.epoch) return;
        const cap = this.hardwareZoom ? this.caps.zoom : { min: 1, max: 4, step: .1 };
        value = Math.max(cap.min, Math.min(cap.max, cap.min + Math.round((value - cap.min) / (cap.step || .1)) * (cap.step || .1)));
        if (this.hardwareZoom) {
          try {
            await this.track.applyConstraints({ advanced: [{ zoom: value }] });
            const actual = this.track.getSettings().zoom;
            if (actual == null || Math.abs(actual - value) > Math.max(cap.step || .1, .05)) throw new Error('Zoom ignorado');
            this.zoom = actual;
          } catch (_) {
            // Keep current optical view, use an honest additional digital crop.
            this.hardwareZoom = false; this.digitalZoom = 1; this.zoom = 1;
            this.onStatus('Esta cámara no aplica el zoom solicitado. Disponible recorte digital.', 'warn');
          }
        } else { this.zoom = value; this.digitalZoom = value; }
        if (!this.stopped) this.reportSettings();
      });
      return this.zoomQueue;
    }
    async focus() {
      if (this.caps?.focusMode?.includes('continuous')) await this.track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] });
    }
    async torch() {
      const next = !this.torchOn;
      await this.track.applyConstraints({ advanced: [{ torch: next }] });
      const actual = this.track.getSettings().torch;
      if (actual !== next) throw new Error('La cámara no confirmó la linterna');
      return (this.torchOn = next);
    }
    async image(file) {
      if (this.busy) await this.idle;
      if (this.stopped || this.paused || this.busy) return;
      this.busy = true; this.idle = new Promise(resolve => { this.resolveIdle = resolve; });
      const epoch = this.epoch;
      let bitmap;
      try {
        bitmap = await createImageBitmap(file);
        if (bitmap.width * bitmap.height > 40000000) throw new Error('Usa una foto de menos de 40 megapíxeles');
        const canvas = document.createElement('canvas'); canvas.width = bitmap.width; canvas.height = bitmap.height;
        canvas.getContext('2d').drawImage(bitmap, 0, 0);
        const results = await this.decode(canvas);
        if (!await this.deliver(results, epoch) && !this.stopped && epoch === this.epoch) this.onStatus('No se leyó un QR del tipo seleccionado en la foto.', 'warn');
      } finally { bitmap?.close(); this.busy = false; this.resolveIdle?.(); }
    }
    stop() {
      this.stopped = true; ++this.epoch; clearTimeout(this.timer); clearTimeout(this.initTimer); cancelAnimationFrame(this.animation); this.resolveIdle?.();
      this.stream?.getTracks().forEach(t => t.stop()); this.video.srcObject = null; this.worker.terminate();
      for (const p of this.pending.values()) { clearTimeout(p.timer); p.resolve([]); } this.pending.clear();
    }
  }
  root.InvCamera = Camera; root.InvCameraGeometry = geometry;
})(window);

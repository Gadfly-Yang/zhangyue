// Webcam + MediaPipe HandLandmarker (VIDEO mode). On phones, keep inference off the rendering thread.
const VISION = new URL('../vendor/mediapipe/vision_bundle.mjs', import.meta.url).href;
const WASM = new URL('../vendor/mediapipe/wasm', import.meta.url).href;
const MOBILE = matchMedia('(pointer: coarse)').matches || Math.min(innerWidth, innerHeight) <= 500;
// How often the camera picture behind the particles is re-uploaded. Kept independent of the media clock so
// a stalled frame timeline can never pin a single frame on screen.
const PREVIEW_MS = MOBILE ? 30 : 12;
const MODEL = new URL(MOBILE ? '../models/hand_landmarker_lite.task' : '../models/hand_landmarker.task', import.meta.url).href;
const MODEL_CACHE = 'wanxiang-hand-model';
// Update the relevant SHA-256 when replacing a model file.
const MODEL_VERSION = MOBILE
  ? '089dd10e466d89211c52a66fd1d89ad4b1267a5e56179ae0c8529c7bec834b22'
  : 'fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1';
const ENGINE_CACHE = 'wanxiang-hand-engine';
const NO_GPU_KEY = 'wanxiang-no-gpu';   // remembers that GPU inference stalled on this device
// Content fingerprints of the two WASM builds selected by FilesetResolver.
const WASM_VERSIONS = {
  'vision_wasm_internal.wasm': '8da277a733926eac',
  'vision_wasm_nosimd_internal.wasm': 'a28483cd42e74e85',
};

function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function trackerOptions(model, delegate) {
  return {
    baseOptions: { modelAssetBuffer: model, delegate },
    runningMode: 'VIDEO', numHands: 2,
    minHandDetectionConfidence: 0.5, minHandPresenceConfidence: 0.5, minTrackingConfidence: 0.5,
  };
}

async function loadMobileWasm(url, signal) {
  const version = WASM_VERSIONS[new URL(url).pathname.split('/').pop()];
  let cache;
  if (version) {
    try {
      cache = await globalThis.caches?.open(ENGINE_CACHE);
      const cached = await cache?.match(url);
      if (cached?.headers.get('X-Engine-Version') === version) return await cached.blob();
    } catch {
      // Continue over the network when browser storage is unavailable.
    }
  }
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`手势引擎下载失败（HTTP ${response.status}）`);
  const binary = await response.blob();
  if (await binary.slice(0, 4).text() !== '\0asm') throw new Error('手势引擎文件无效，请重试');
  if (cache && !signal.aborted) {
    void cache.put(url, new Response(binary, { headers: { 'X-Engine-Version': version } })).catch(() => {});
  }
  return binary;
}

async function fetchModel(url, onStatus, signal) {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`模型下载失败（HTTP ${res.status}）`);
  if (!res.body) return new Uint8Array(await res.arrayBuffer());
  const reader = res.body.getReader();
  const chunks = [];
  let got = 0;
  let shown = 0;
  const total = Number(res.headers.get('content-length')) || 0;
  const mb = (n) => (n / 1048576).toFixed(1);
  for (;;) {
    // A dead CDN connection otherwise leaves the start screen on "正在下载" forever.
    let timer;
    const { done, value } = await Promise.race([
      reader.read(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('手势模型下载超时（网络太慢），可以先跳过，稍后再用摄像头')), 20000);
      }),
    ]).finally(() => clearTimeout(timer));
    if (done) break;
    chunks.push(value);
    got += value.length;
    const now = performance.now();
    if (now - shown > 200) {
      shown = now;
      onStatus(total
        ? `正在下载手势模型 ${mb(got)} / ${mb(total)} MB（只需一次，下次秒开）`
        : `正在下载手势模型 ${mb(got)} MB（只需一次，下次秒开）`);
    }
  }
  const out = new Uint8Array(got);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.length; }
  return out;
}

async function loadModel(onStatus, signal) {
  let cache;
  try {
    cache = await globalThis.caches?.open(MODEL_CACHE);
    const cached = await cache?.match(MODEL);
    if (cached?.headers.get('X-Model-Version') === MODEL_VERSION) {
      return new Uint8Array(await cached.arrayBuffer());
    }
  } catch {
    // The tracker still works when browser storage is unavailable.
  }

  const model = await fetchModel(MODEL, onStatus, signal);
  if (cache && !signal.aborted) {
    // Verify the complete download before caching it, off the startup path.
    void globalThis.crypto?.subtle?.digest('SHA-256', model).then((hash) => {
      const version = Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
      if (version === MODEL_VERSION) {
        return cache.put(MODEL, new Response(model, { headers: { 'X-Model-Version': version } }));
      }
    }).catch(() => {});
  }
  return model;
}

export class HandCamera {
  constructor(video) {
    this.video = video;
    this.starting = null;
    this.landmarker = null;
    this.worker = null;
    this.stream = null;
    this.running = false;
    this.delegate = null;
    this.lastTs = 0;
    this.frames = 0;             // camera frames processed
    this.fps = 0;
    this.detectMs = 0;
    this._n = 0; this._t = performance.now();
    this._lastPoll = 0;
    // Leave room for the 33 ms interval of a 30 fps camera without skipping every other frame.
    this.minGap = MOBILE ? 28 : 0;
    this.newFrame = false;
    this.pendingFrame = false;
    this.pendingSince = 0;
    this.firstFrameWait = null;
    this.result = undefined;
    this.sampleTime = 0;
    this.videoFrameTime = null;
    this.videoCallback = null;
    // Frame identity for the preview. rVFC calls back once per frame the browser actually presents, so its
    // own count keeps working where mediaTime / currentTime stall or lose precision (WebKit 260798) — but
    // iOS also tears the media layer down when the element stops being rendered (WebKit 220833), silencing
    // rVFC *and* the clock, so a blind wall-clock fallback keeps the picture moving either way.
    this.frameCount = 0;
    this.frameSeen = false;
    this.seenSeq = -1;
    this.seenClock = -1;
    this.lastFreshAt = 0;
    this.previewAt = 0;
    this.blind = false;
    this.revives = 0;
    this.watchAt = 0;
    this.watchClock = 0;
    this.watchCount = 0;
    this._playAt = 0;
    this._onWake = null;
  }

  start(onStatus = () => {}) {
    this.starting ??= this.startTracking(onStatus).finally(() => { this.starting = null; });
    return this.starting;
  }

  async startTracking(onStatus) {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('这个浏览器无法访问摄像头（需要 https 或 localhost）。');
    onStatus('正在请求摄像头…');
    const video = MOBILE ? { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user', frameRate: { ideal: 30 } }
      : { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user', frameRate: { ideal: 30 } };
    const camera = navigator.mediaDevices.getUserMedia({ video, audio: false });
    const download = new AbortController();
    let showProgress = false;
    let engineReady = false;
    let wasmPreload, wasmUrl;

    const engine = withTimeout(import(VISION), 25000, '手势引擎下载超时，请检查网络后重试')
      .then(async ({ FilesetResolver, HandLandmarker }) => {
        const fileset = await withTimeout(FilesetResolver.forVisionTasks(WASM), 30000, '手势引擎初始化超时，请重试');
        if (MOBILE) {
          const binary = await withTimeout(loadMobileWasm(fileset.wasmBinaryPath, download.signal),
            45000, '手势引擎下载超时，请检查网络后重试');
          if (!download.signal.aborted) {
            wasmUrl = URL.createObjectURL(new Blob([binary], { type: 'application/wasm' }));
          }
        } else if (!download.signal.aborted) {
          // Match MediaPipe's fetch so it can reuse the selected WASM download.
          wasmPreload = document.createElement('link');
          wasmPreload.rel = 'preload';
          wasmPreload.as = 'fetch';
          wasmPreload.crossOrigin = 'anonymous';
          wasmPreload.href = fileset.wasmBinaryPath;
          document.head.append(wasmPreload);
        }
        engineReady = true;
        return { HandLandmarker, fileset };
      });
    const model = loadModel((status) => {
      if (showProgress) onStatus(status);
    }, download.signal).then((buffer) => {
      if (MOBILE && showProgress && !engineReady) onStatus('正在下载手势引擎…');
      return buffer;
    });
    const assets = Promise.all([engine, model]);
    // Keep the camera permission result first even if a download fails while it is pending.
    void assets.catch(() => {});

    try {
      this.stream = await camera;
      this.video.srcObject = this.stream;
      this.video.muted = true; this.video.playsInline = true;
      await this.video.play();
      showProgress = true;
      onStatus('正在加载手势识别引擎…');
      const [{ HandLandmarker, fileset }, modelBuf] = await assets;
      const localFileset = wasmUrl ? { ...fileset, wasmBinaryPath: wasmUrl } : fileset;
      const gpu = new URLSearchParams(location.search).get('gpu');
      let noGpu = false;
      try { noGpu = localStorage.getItem(NO_GPU_KEY) === '1'; } catch { /* private mode */ }
      // GPU 图编译会同步占住创建它的线程：放在主线程时连 setTimeout 都不会触发，页面会永远停在
      // 「GPU 初始化中…」。所以默认走 CPU，且图一律在 Worker 里构建（可被 terminate 硬杀）；
      // 只有显式 ?gpu=1 才在 Worker 里试 GPU，首帧不来就退回 CPU。
      let delegate = gpu === '1' && !noGpu ? 'GPU' : 'CPU';
      const canWorker = typeof Worker === 'function' && typeof OffscreenCanvas === 'function'
        && typeof createImageBitmap === 'function';
      let secs = 0;
      const tick = setInterval(() => {
        onStatus(`${delegate} 初始化中…已等待 ${++secs} 秒`);
      }, 1000);
      onStatus(`${delegate} 初始化中…`);
      try {
        const make = (kind, paths = localFileset) => HandLandmarker.createFromOptions(paths, trackerOptions(modelBuf, kind));
        const recover = () => this.recoverWorker(() => make('CPU', fileset), onStatus);
        if (canWorker) {
          if (delegate === 'GPU') {
            try {
              await this.startWorker(localFileset, modelBuf, recover, 'GPU');
              onStatus('GPU 追踪预热中…');
              await this.waitFirstFrame(2500);
              this.rememberGpu(true);
            } catch (error) {
              console.warn('GPU 追踪无响应，改用 CPU', error);
              this.worker?.terminate();
              this.worker = null;
              this.pendingFrame = false;
              delegate = 'CPU';
              onStatus('GPU 没有响应，改用 CPU…');
            }
          }
          if (!this.worker) {
            try {
              await this.startWorker(localFileset, modelBuf, recover, 'CPU');
              this.rememberGpu(false);
            } catch (error) {
              this.worker?.terminate();
              this.worker = null;
              console.warn('手势追踪线程不可用，改用主线程', error);
            }
          }
        }
        if (!this.worker && !this.landmarker) {
          delegate = 'CPU';
          onStatus('CPU 初始化中…');
          this.landmarker = await withTimeout(make('CPU'), MOBILE ? 20000 : 90000, '手势模型初始化超时，请重试');
        }
      } finally {
        clearInterval(tick);
      }
      this.delegate = delegate;
      this.running = true;
      this._t = performance.now();
      this.resetFrameClock();
      if (this.video.requestVideoFrameCallback) {
        const onVideoFrame = (_, metadata) => {
          this.frameCount++;
          this.frameSeen = true;
          this.videoFrameTime = metadata?.mediaTime ?? null;
          if (this.running) this.videoCallback = this.video.requestVideoFrameCallback(onVideoFrame);
        };
        this.videoCallback = this.video.requestVideoFrameCallback(onVideoFrame);
      }
      // iOS pauses the stream while the page is hidden and can leave the layer dead on return.
      this._onWake = () => { if (document.visibilityState !== 'hidden') this.wake(); };
      document.addEventListener('visibilitychange', this._onWake);
      window.addEventListener('pageshow', this._onWake);
      onStatus('');
    } catch (e) {
      this.stop();
      throw e;
    } finally {
      download.abort();
      wasmPreload?.remove();
      if (wasmUrl) URL.revokeObjectURL(wasmUrl);
    }
  }

  async startWorker(fileset, model, onFailure, delegate = 'CPU') {
    const worker = new Worker(new URL('./hands-worker.js', import.meta.url));
    this.worker = worker;
    this.workerFailure = onFailure;
    await withTimeout(new Promise((resolve, reject) => {
      worker.onmessage = ({ data }) => {
        if (data.type === 'ready') resolve();
        else reject(new Error(data.message));
      };
      worker.onerror = (event) => { event.preventDefault(); reject(new Error(event.message)); };
      worker.postMessage({ type: 'start', vision: VISION, fileset, options: trackerOptions(model, delegate) });
    }), delegate === 'GPU' ? 8000 : 20000, '手势追踪线程初始化超时');
    worker.onmessage = ({ data }) => {
      this.pendingFrame = false;
      if (data.type === 'error') { onFailure(); return; }
      this.recordFrame(data.elapsed, data.time);
      this.result = data.hands;
      this.firstFrameWait?.();
    };
    worker.onerror = (event) => { event.preventDefault(); onFailure(); };
  }

  /** Resolves as soon as the worker produces a frame; rejects when the delegate never gets going. */
  waitFirstFrame(ms) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.firstFrameWait = null; reject(new Error('没有跟踪到任何画面')); }, ms);
      this.firstFrameWait = () => { clearTimeout(timer); this.firstFrameWait = null; resolve(); };
    });
  }

  rememberGpu(ok) {
    try {
      if (ok) localStorage.removeItem(NO_GPU_KEY);
      else if (!MOBILE) localStorage.setItem(NO_GPU_KEY, '1');
    } catch { /* private mode */ }
  }

  /** Camera frame at inference size: the model input is 224 px, so a full 720p bitmap is wasted work. */
  async grabFrame(v) {
    const w = v.videoWidth, h = v.videoHeight;
    if (w > 640) {
      try {
        return await createImageBitmap(v, { resizeWidth: 640, resizeHeight: Math.round((h * 640) / w) });
      } catch { /* browsers without resize options */ }
    }
    return createImageBitmap(v);
  }

  recoverWorker(make, onStatus) {
    if (!this.worker) return;
    this.worker.terminate();
    this.worker = null;
    this.workerFailure = null;
    this.pendingFrame = false;
    onStatus('正在恢复手势追踪…');
    void make().then((tracker) => {
      if (this.running) { this.landmarker = tracker; onStatus(''); }
      else tracker.close();
    }).catch((error) => {
      if (this.running) { this.stop(); onStatus(`手势追踪恢复失败：${error.message}`); }
    });
  }

  /** Forget every frame signal; the next frame that arrives must count as new. */
  resetFrameClock() {
    this.seenSeq = -1;
    this.seenClock = -1;
    this.lastFreshAt = performance.now();
    this.videoFrameTime = null;
  }

  /** Called when the page comes back: iOS stops the stream in the background and may leave it dead. */
  wake() {
    if (!this.running) return;
    this.resetFrameClock();
    this.revives = 0;
    if (this.video.paused) void this.video.play().catch(() => {});
  }

  resume(now0) {
    if (now0 - this._playAt < 1000) return;
    this._playAt = now0;
    void this.video.play().catch(() => {});
  }

  /**
   * A media clock that keeps advancing while no frame is ever presented means the video layer was torn
   * down (WebKit 220833) — drawImage and the texture upload both keep returning the same stale frame.
   * Only trusted after rVFC has proven it fires here, which rules out a still scene as a false positive.
   */
  watchPipeline(now0) {
    if (!this.frameSeen || now0 - this.watchAt < 1000) return;
    this.watchAt = now0;
    const moved = this.video.currentTime - this.watchClock;
    const presented = this.frameCount - this.watchCount;
    this.watchClock = this.video.currentTime;
    this.watchCount = this.frameCount;
    if (moved > 0.4 && presented === 0 && this.revives < 2) this.revive();
  }

  /** Re-attach the live stream so the browser builds the media pipeline again from scratch. */
  revive() {
    this.revives++;
    this.resetFrameClock();
    const v = this.video, stream = this.stream;
    if (!stream) return;
    v.pause();
    v.srcObject = null;
    v.srcObject = stream;
    this.watchClock = 0;
    this.watchCount = this.frameCount;
    void v.play().catch(() => {});
  }

  /** Returns undefined when there is no new camera frame, else a list of hands (mirrored, selfie view), possibly empty. */
  poll(time = performance.now() / 1000) {
    const result = this.result;
    this.result = undefined;
    this.newFrame = false;
    const v = this.video;
    if (!this.running) return result;
    if (v.paused) this.resume(performance.now());          // iOS pauses the stream when the page was hidden
    if (v.readyState < 2 || !v.videoWidth) return result;

    const now0 = performance.now();
    // Frame identity is the rVFC callback count (one callback per presented frame), with the media clock as
    // the backup signal. Either advancing proves the camera is live; requiring *both* to advance is what
    // froze iOS, where mediaTime can stay put (WebKit 260798).
    const seq = this.frameCount, clock = v.currentTime;
    const fresh = seq !== this.seenSeq || clock !== this.seenClock;
    this.seenSeq = seq;
    this.seenClock = clock;
    if (fresh) this.lastFreshAt = now0;
    this.blind = now0 - this.lastFreshAt > 400;             // both signals silent: fall back to the wall clock
    this.watchPipeline(now0);

    // Refresh the background picture on its own beat instead of on a timestamp that may never move.
    if ((fresh || this.blind) && now0 - this.previewAt >= PREVIEW_MS) {
      this.previewAt = now0;
      this.newFrame = true;
    }
    if (!fresh && !this.blind) return result;

    // A worker that built its graph but never answers means a stuck GPU delegate: recycle it.
    if (this.pendingFrame && now0 - this.pendingSince > 8000) {
      this.pendingFrame = false;
      this.workerFailure?.();
    }
    const gap = MOBILE && !this.worker ? Math.max(this.minGap, Math.min(90, this.detectMs * 2)) : this.minGap;
    if (this.pendingFrame || now0 - this._lastPoll < gap) return result;
    this._lastPoll = now0;
    const ts = Math.max(Math.round(now0), this.lastTs + 1);      // must strictly increase
    this.lastTs = ts;
    if (this.worker) {
      const worker = this.worker;
      this.pendingFrame = true;
      this.pendingSince = now0;
      void this.grabFrame(v).then((image) => {
        if (this.worker !== worker) { image.close(); return; }
        try { worker.postMessage({ type: 'frame', image, ts, time }, [image]); }
        catch (error) { image.close(); throw error; }
      }).catch(() => { if (this.worker === worker) this.workerFailure?.(); });
      return result;
    }
    if (!this.landmarker) return result;
    const t0 = performance.now();
    const res = this.landmarker.detectForVideo(v, ts);
    this.recordFrame(performance.now() - t0, time);
    return (res.landmarks || []).map((lm) => lm.map((p) => [1 - p.x, p.y]));   // mirror x: selfie view
  }

  recordFrame(elapsed, time) {
    this.detectMs = elapsed;
    this.sampleTime = time;
    this.frames++; this._n++;
    const now = performance.now();
    if (now - this._t > 1000) { this.fps = (this._n * 1000) / (now - this._t); this._n = 0; this._t = now; }
  }

  stop() {
    this.running = false;
    if (this.videoCallback !== null) this.video.cancelVideoFrameCallback?.(this.videoCallback);
    this.videoCallback = null;
    if (this._onWake) {
      document.removeEventListener('visibilitychange', this._onWake);
      window.removeEventListener('pageshow', this._onWake);
      this._onWake = null;
    }
    this.newFrame = false;
    this.worker?.terminate();
    this.worker = null;
    this.workerFailure = null;
    this.pendingFrame = false;
    this.result = undefined;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
    this.landmarker?.close?.();
    this.landmarker = null;
  }
}

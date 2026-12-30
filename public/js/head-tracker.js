// The webcam: has the viewer's face found in each new frame (face-worker.js), works out where their eyes
// are (eye-position.js), and says where they'll be when the next picture is seen.
import { EYE_CORNERS, eyePoint, eyeFilters, DistanceMeter, eyeSpacingInIrises, IRIS_DIAMETER, median, knownWebcam, hfovFromDiagonal } from './eye-position.js';

/** Frames of a face seen square-on to measure the eye spacing from: about five seconds' worth. */
const SPACING_SAMPLES = 90;

export class HeadTracker {
    /** settings: the Settings, for the webcam's calibration and the smoothing. recorder: notes each frame, if recording. */
    constructor(settings, recorder) {
        this.settings = settings;
        this.recorder = recorder;
        this.video = document.createElement('video');
        this.video.playsInline = true;
        this.video.muted = true;
        this.filters = eyeFilters();
        this.distance = new DistanceMeter();
        /** The latest: raw (unsmoothed eye), face (for drawing), when it was photographed (taken) and found (at), ms; and all its landmarks. */
        this.latest = null;
        this.running = false;
        this.detectionsPerSecond = 0;
        /** Which landmarks to join up to draw the face: its mesh and outlines, as pairs of indices. */
        this.drawing = null;
        /** Milliseconds from a frame being taken to its face being found, averaged. */
        this.delay = 0;
        /** The webcam: its name, and if it's one we know, its model and field of view. */
        this.camera = null;
        this.spacingSamples = [];
        this.waiting = new Map();
        this.nextId = 1;
    }

    /** Asks the worker to do something: resolves with its answer. */
    ask(message, transfer = []) {
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            this.waiting.set(id, { resolve, reject });
            this.worker.postMessage({ id, ...message }, transfer);
        });
    }

    async startWorker() {
        const url = new URL('./face-worker.js', import.meta.url);
        // Reloading the page doesn't refresh a worker's cached copy, which would then be out of step with the
        // rest after an update: have the browser check it first. (Offline, the cached one will do.)
        await fetch(url, { cache: 'no-cache' }).catch(() => {});
        this.worker = new Worker(url, { type: 'module' });
        this.worker.onmessage = ({ data }) => {
            const { resolve, reject } = this.waiting.get(data.id);
            this.waiting.delete(data.id);
            if (data.error) reject(new Error(data.error));
            else resolve(data.result);
        };
        this.worker.onerror = (e) => {
            for (const { reject } of this.waiting.values()) reject(new Error(e.message || 'The face tracker failed to load'));
            this.waiting.clear();
            this.worker.terminate();
            this.worker = null;
        };
    }

    async start() {
        if (this.running) return;
        const stream = await this.openCamera();
        this.video.srcObject = stream;
        await this.video.play();
        this.identifyCamera(stream.getVideoTracks()[0]);
        this.spacingSamples = [];
        this.resetSmoothing();
        const delegate = this.settings.get('trackerDelegate');
        if (!this.worker || this.delegate !== delegate) {
            if (!this.worker) await this.startWorker();
            this.drawing = await this.ask({ type: 'start', delegate, base: new URL('../', import.meta.url).href });
            this.delegate = delegate;
        }
        this.running = true;
        this.watch(stream);
    }

    /** The chosen webcam's pictures; or, if none is chosen or it's unplugged, whichever the browser offers. */
    async openCamera() {
        const wanted = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60 } };
        const open = (which) => navigator.mediaDevices.getUserMedia({ video: { ...which, ...wanted }, audio: false });
        const id = this.settings.get('cameraId');
        if (id) {
            try {
                return await open({ deviceId: { exact: id } });
            } catch (e) {
                if (e.name !== 'OverconstrainedError' && e.name !== 'NotFoundError') throw e;
                console.warn('The chosen webcam isn\'t there; using another', e);
            }
        }
        return open({ facingMode: 'user' });
    }

    /** The webcams there are, by name. The browser names them only once it's been allowed to use one. */
    async cameras() {
        const devices = await navigator.mediaDevices.enumerateDevices();
        return devices.filter((d) => d.kind === 'videoinput' && d.deviceId).map((d, i) => ({ id: d.deviceId, label: d.label || `Webcam ${i + 1}` }));
    }

    stop() {
        this.running = false;
        for (const track of this.video.srcObject?.getTracks() ?? []) track.stop();
        this.video.srcObject = null;
        this.latest = null;
    }

    /** Looks for the face in each new frame, skipping those that arrive while one is being searched. */
    watch(stream) {
        const current = () => this.running && this.video.srcObject === stream;
        let busy = false;
        const next = () => {
            if ('requestVideoFrameCallback' in this.video) this.video.requestVideoFrameCallback(each);
            else requestAnimationFrame((now) => each(now, {}));
        };
        const each = async (now, metadata) => {
            if (!current()) return;
            next();
            if (busy) this.recorder?.skipped();
            if (busy || this.video.readyState < 2) return;
            busy = true;
            try {
                // When the webcam took it, where the browser says; otherwise when it reached us.
                const { captureTime } = metadata;
                const taken = captureTime > now - 500 && captureTime <= now ? captureTime : now;
                const { videoWidth: width, videoHeight: height } = this.video;
                const frame = await createImageBitmap(this.video);
                const sent = performance.now();
                const { landmarks, matrix } = await this.ask({ type: 'detect', frame, at: now }, [frame]);
                if (!current()) return;
                const raw = this.found(landmarks, matrix, width, height, taken);
                this.recorder?.webcam({ now, metadata, taken, sent, landmarks, matrix, raw });
            } catch (e) {
                console.error(e);
            } finally {
                busy = false;
            }
        };
        next();
    }

    /** Takes in the face found in a frame taken at `taken` (ms). Returns the eye measured, if there was one. */
    found(landmarks, matrix, width, height, taken) {
        const now = performance.now();
        this.countDetection(now);
        this.delay += (now - taken - this.delay) * (this.delay ? 0.05 : 1);
        if (!landmarks) return;
        const centre = ([a, b]) => ({ x: (landmarks[a].x + landmarks[b].x) / 2, y: (landmarks[a].y + landmarks[b].y) / 2 });
        const face = { right: centre(EYE_CORNERS.right), left: centre(EYE_CORNERS.left), width, height, matrix };
        const camera = this.settings.camera();
        face.distance = this.distance.measure(face, camera);
        const raw = eyePoint(face, camera);
        if (![raw.x, raw.y, raw.z].every(Number.isFinite) || !(raw.z > 0.05 && raw.z < 10)) return;
        this.measureEyeSpacing(landmarks, face);
        const smoothing = this.settings.get('smoothing');
        for (const axis of ['x', 'y', 'z']) this.filters[axis].add(raw[axis], taken / 1000, smoothing);
        this.latest = { raw, face, landmarks, taken, at: now };
        return raw;
    }

    /**
     * Where the eye will be when a picture drawn now (ms, performance.now) is seen: carried forward by
     * the age of the last frame, and by the delay the browser can't see (the lookAhead setting).
     */
    eyeAt(now) {
        const t = (now + this.settings.get('lookAhead')) / 1000;
        return { x: this.filters.x.at(t), y: this.filters.y.at(t), z: this.filters.z.at(t) };
    }

    /**
     * Sets the webcam's field of view from its published specification, if it's a model we know and
     * the field of view hasn't been measured or entered by hand.
     */
    identifyCamera(track) {
        const { width, height } = track?.getSettings() ?? {};
        const known = knownWebcam(track?.label);
        this.camera = { id: track?.getSettings().deviceId, label: track?.label || 'Webcam', width, height, known: null };
        if (!known || !width || !height) return;
        const hfov = Math.round(hfovFromDiagonal(known.diagonalDeg, width / height) * 10) / 10;
        this.camera.known = { ...known, hfov };
        if (this.settings.get('cameraFovSource') !== 'measured' && this.settings.get('cameraFovSource') !== 'entered') {
            this.settings.set('cameraFov', hfov);
            this.settings.set('cameraFovSource', 'specification');
        }
    }

    /**
     * Measures the viewer's eye spacing with their irises as the ruler (eye-position.js), from frames
     * where they face the camera square-on, and sets it once there are enough: no tape measure needed.
     */
    measureEyeSpacing(landmarks, face) {
        if (!this.settings.get('measureEyes') || this.spacingSamples.length >= SPACING_SAMPLES) return;
        const squareOn = !face.matrix || Math.hypot(face.matrix[0], face.matrix[1]) > 0.97;
        const ratio = squareOn ? eyeSpacingInIrises(landmarks, face.width, face.height) : null;
        if (!(ratio > 3 && ratio < 8)) return;
        this.spacingSamples.push(ratio);
        if (this.spacingSamples.length === SPACING_SAMPLES) {
            const mm = Math.round(median(this.spacingSamples) * IRIS_DIAMETER * 2000) / 2;
            if (mm >= 50 && mm <= 80) this.settings.set('eyeSpacing', mm);
        }
    }

    /** How far the eye spacing measurement has got, 0 to 1. */
    get spacingProgress() {
        return this.spacingSamples.length / SPACING_SAMPLES;
    }

    countDetection(now) {
        this.detections = (this.detections ?? []).filter((t) => now - t < 1000);
        this.detections.push(now);
        this.detectionsPerSecond = this.detections.length;
    }

    /** Starts the smoothing afresh, as when the viewer has been away. */
    resetSmoothing() {
        for (const filter of Object.values(this.filters)) filter.reset();
        this.distance.reset();
    }
}

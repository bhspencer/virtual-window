// The face landmarker, in a worker: finding a face takes tens of milliseconds, which on the page's own
// thread would hold up the drawing. Sent one webcam frame at a time; answers with what it found.
import { FaceLandmarker, FilesetResolver } from '../vendor/mediapipe/vision_bundle.mjs';

let landmarker = null;

const handlers = {
    async start({ delegate, base }) {
        landmarker?.close();
        const files = await FilesetResolver.forVisionTasks(`${base}vendor/mediapipe/wasm`, true);
        const create = (delegate) => FaceLandmarker.createFromOptions(files, {
            baseOptions: { modelAssetPath: `${base}models/face_landmarker.task`, delegate },
            runningMode: 'VIDEO', numFaces: 1, outputFacialTransformationMatrixes: true
        });
        try {
            landmarker = await create(delegate);
        } catch (e) {
            if (delegate === 'CPU') throw e;
            console.warn('The GPU face landmarker failed; using the CPU', e);
            landmarker = await create('CPU');
        }
        return {};
    },
    async detect({ frame, at }) {
        try {
            const result = landmarker.detectForVideo(frame, at);
            return { landmarks: result.faceLandmarks?.[0] ?? null, matrix: result.facialTransformationMatrixes?.[0]?.data ?? null };
        } finally {
            frame.close();
        }
    }
};

self.onmessage = async ({ data }) => {
    try {
        self.postMessage({ id: data.id, result: await handlers[data.type](data) });
    } catch (e) {
        self.postMessage({ id: data.id, error: e?.message ?? String(e) });
    }
};

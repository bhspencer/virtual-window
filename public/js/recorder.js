// Records a short session for working out why the view isn't behaving: what was measured in every webcam
// frame and what was drawn in every picture, as numbers, saved as a file. No pictures are kept, nor
// where the window is, and nothing is sent anywhere.

/** What the viewer is asked to do, and for how long (seconds). */
const STEPS = [
    [3, 'Get ready: sit as you usually do'],
    [5, 'Keep still, looking at the middle of the screen'],
    [8, 'Move slowly from side to side'],
    [6, 'Move quickly from side to side, stopping now and then'],
    [6, 'Move slowly nearer and further away'],
    [4, 'Keep still again']
];

/** Landmarks kept from each frame: the eyes' corners, then steady points around the face to compare them with. */
export const KEPT_LANDMARKS = [33, 133, 362, 263, 168, 6, 4, 10, 152, 234, 454, 127, 356];

const PRIVATE = ['latitude', 'longitude', 'cameraId'];
const round = (v, places = 2) => (Number.isFinite(v) ? Number(v.toFixed(places)) : null);

export class Recorder {
    constructor() {
        this.log = null;
    }

    get recording() {
        return this.log !== null;
    }

    /** Records through the steps; `prompt` is told what to ask of the viewer. Resolves with the log. */
    async record(about, prompt) {
        const start = performance.now();
        this.log = {
            version: 1, ...about,
            settings: Object.fromEntries(Object.entries(about.settings).filter(([key]) => !PRIVATE.includes(key))),
            landmarks: KEPT_LANDMARKS, steps: [],
            webcamColumns: ['called', 'captured', 'mediaTime', 'presented', 'taken', 'sent', 'found', 'rawX', 'rawY', 'rawZ', 'points', 'matrix'],
            webcam: [],
            drawnColumns: ['frameTime', 'began', 'ended', 'eyeX', 'eyeY', 'eyeZ', 'tracked'],
            drawn: [], skipped: 0
        };
        for (const [seconds, text] of STEPS) {
            this.log.steps.push([round(performance.now()), text]);
            for (let left = seconds; left > 0; left--) {
                prompt(`${text} (${left})`);
                await new Promise((resolve) => setTimeout(resolve, 1000));
            }
        }
        const log = this.log;
        this.log = null;
        log.span = [round(start), round(performance.now())];
        return log;
    }

    /** One webcam frame: times in ms, `raw` the eye in metres (null if no face was found). */
    webcam({ now, metadata, taken, sent, landmarks, matrix, raw }) {
        if (!this.log) return;
        this.log.webcam.push([
            round(now), round(metadata.captureTime), round(metadata.mediaTime, 5), metadata.presentedFrames ?? null,
            round(taken), round(sent), round(performance.now()), round(raw?.x, 5), round(raw?.y, 5), round(raw?.z, 5),
            landmarks ? KEPT_LANDMARKS.flatMap((i) => [round(landmarks[i].x, 6), round(landmarks[i].y, 6)]) : null,
            matrix ? Array.from(matrix, (v) => round(v, 4)) : null
        ]);
    }

    /** A webcam frame that came while another was being searched. */
    skipped() {
        if (this.log) this.log.skipped++;
    }

    /** One picture: the browser's time for it, when drawing began and ended (ms), and the eye drawn for (m). */
    drawn(frameTime, began, eye, tracked) {
        if (!this.log) return;
        this.log.drawn.push([round(frameTime), round(began), round(performance.now()), round(eye.x, 5), round(eye.y, 5), round(eye.z, 5), tracked ? 1 : 0]);
    }
}

/** Saves the log to the browser's downloads folder. */
export function save(log, name = 'virtual-window-log.json') {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([JSON.stringify(log)], { type: 'application/json' }));
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}

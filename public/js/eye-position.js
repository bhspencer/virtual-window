// From face landmarks in a webcam frame to where the viewer's eyes are, in the window's coordinates
// (metres; see window-projection.js): the eye point the view is rendered from.

/** Face landmarker indices: the corners of each eye. Their midpoints don't move as the gaze does. */
export const EYE_CORNERS = { right: [33, 133], left: [362, 263] };

/**
 * The viewer's eye point -- midway between their eyes, or the one eye `camera.viewFrom` names ('left',
 * 'right') -- in window coordinates.
 *
 * `face`: the two eye centres in normalized image coordinates (0..1, as the landmarker gives them),
 * the image size in pixels, and optionally the face's 4x4 transformation matrix (column-major), used
 * to undo the foreshortening of a turned head.
 *
 * `camera`: where the webcam is and how it sees. hfovDeg: its horizontal field of view. ipd: the
 * distance between the viewer's eyes, in metres. position: the lens, in window coordinates (above
 * the top edge, typically). pitchDeg: how far it is tilted down. mirrored: whether the frames arrive
 * flipped left to right (some cameras and drivers do this).
 */
export function eyePoint(face, camera) {
    const { right, left, width, height } = face;
    const f = focalLength(width, camera);
    const distance = face.distance ?? eyeDistance(face, camera);

    const seen = { left, right }[camera.viewFrom] ?? { x: (left.x + right.x) / 2, y: (left.y + right.y) / 2 };
    const u = seen.x * width;
    const v = seen.y * height;
    // The camera faces the viewer: its image's right is the viewer's left (unless mirrored), and image
    // rows run downwards.
    const xCam = (camera.mirrored ? 1 : -1) * (u - width / 2) / f * distance;
    const yCam = -(v - height / 2) / f * distance;
    // Tilted down by the pitch: its optical axis runs towards the viewer and down.
    const p = (camera.pitchDeg ?? 0) * Math.PI / 180;
    const y = yCam * Math.cos(p) - distance * Math.sin(p);
    const z = yCam * Math.sin(p) + distance * Math.cos(p);
    return {
        x: camera.position.x + xCam,
        y: camera.position.y + y,
        z: camera.position.z + z
    };
}

/** The camera's focal length, in pixels. */
function focalLength(width, camera) {
    return (width / 2) / Math.tan((camera.hfovDeg * Math.PI / 180) / 2);
}

/** How far the eyes are from the camera (m), from how far apart they look. */
export function eyeDistance({ right, left, width, height, matrix }, camera) {
    // A head turned away shows its eyes closer together. The face's left-right axis, projected onto the
    // image, has length sqrt(R00^2 + R10^2); dividing by it gives the separation face-on.
    const facing = matrix ? Math.max(0.5, Math.hypot(matrix[0], matrix[1])) : 1;
    const separation = Math.hypot((left.x - right.x) * width, (left.y - right.y) * height) / facing;
    return focalLength(width, camera) * camera.ipd / separation;
}

/** Between the eyes on the landmarker's own model of a face, in its coordinates (cm). */
const MODEL_EYES = [0, 2.62, 3.4];
/** The vertical field of view the landmarker supposes the camera to have (degrees). */
const SUPPOSED_VFOV = 63;

/**
 * How far the eyes are from the camera (m), from how the landmarker fitted its model of a face to all of
 * this one: some three times steadier than eyeDistance, but it supposes a face of average size and a
 * camera of its own choosing. DistanceMeter puts the two together.
 */
export function faceDistance({ width, height, matrix: m }, camera) {
    const [x, y, z] = MODEL_EYES;
    const supposed = (height / 2) / Math.tan(SUPPOSED_VFOV * Math.PI / 360);
    return -(m[2] * x + m[6] * y + m[10] * z + m[14]) / 100 * focalLength(width, camera) / supposed;
}

/**
 * The eyes' distance, moving as faceDistance does, which is steady, but at the scale of eyeDistance,
 * which is right on average: the proportion between them is averaged over a couple of seconds.
 */
export class DistanceMeter {
    constructor() {
        this.reset();
    }

    reset() {
        this.proportion = null;
        this.readings = 0;
    }

    /** The distance for one frame's face (m). */
    measure(face, camera) {
        const byEyes = eyeDistance(face, camera);
        if (!face.matrix) return byEyes;
        const byFace = faceDistance(face, camera);
        this.readings++;
        const latest = byEyes / byFace;
        this.proportion = this.proportion === null ? latest : this.proportion + (latest - this.proportion) * Math.max(1 / this.readings, 1 / 60);
        return byFace * this.proportion;
    }
}

/**
 * The camera's field of view, from the viewer sitting at a measured distance from it: the eyes'
 * separation in the image at a known distance fixes the focal length.
 */
export function calibrateHfov(face, ipd, measuredDistance) {
    const { right, left, width, height, matrix } = face;
    const facing = matrix ? Math.max(0.5, Math.hypot(matrix[0], matrix[1])) : 1;
    const separation = Math.hypot((left.x - right.x) * width, (left.y - right.y) * height) / facing;
    const f = separation * measuredDistance / ipd;
    return 2 * Math.atan((width / 2) / f) * 180 / Math.PI;
}

/**
 * One coordinate of the viewer's eye, from measurements that arrive late and a little noisy, given for
 * any moment asked about. By the time a webcam frame has been taken, delivered and searched for a face,
 * and the picture drawn from it reaches the screen, the head has moved on by a tenth of a second or so,
 * and a view that trails the head looks like a picture sliding about, not a window. So this keeps the
 * speed as well as the position, and carries the movement forward to when the picture will be seen.
 *
 * It's a Kalman filter for something moving at a slowly changing speed, which copes with frames that
 * are skipped or arrive unevenly. `noise` is how far out a measurement typically is (m) and `agility` how
 * readily the head changes speed; only their proportion matters. Speeds around `noiseSpeed` (m/s) and
 * below are mostly noise and aren't carried forward, so the view is steady when the viewer is.
 *
 * Carrying the speed alone forward runs past when the head stops, and the view springs back like a
 * rubber band. So its slowing is carried forward too: the movement comes to rest, and doesn't reverse.
 *
 * Each measurement corrects the guess made since the last one, in both position and speed. Taking the
 * correction all at once would make the view jump, and changing its speed all at once makes it twitch at
 * the webcam's frame rate, so both are eased in: the view carries on just as it was moving, and is drawn
 * over to the new path. `ease` is about how long that takes (s).
 */
export class MotionFilter {
    constructor({ noise, agility, noiseSpeed, ease }) {
        Object.assign(this, { noise, agility, noiseSpeed, ease });
        this.reset();
    }

    reset() {
        this.t = null;
        this.asked = null;
        /** What's left of the last correction to ease in, and when it was made. */
        this.correction = { size: 0, rate: 0, t: 0 };
    }

    /** x, measured at time t (seconds). `smoothing`: 1 as designed; more is steadier but lags more. */
    add(x, t, smoothing = 1) {
        if (this.t !== null && t - this.t > LONGEST_GAP) this.reset();
        if (this.t === null) {
            Object.assign(this, { t, x, speed: 0, varX: this.noise ** 2, covar: 0, varSpeed: 0.01 });
            /** The last measurement as it came, the speed since the one before, and how that's changing. */
            this.last = { x, speed: null, acceleration: 0 };
            /** What's carried forward: a speed, and how fast it's slowing (never less than 0). */
            this.carried = { speed: 0, slowing: 0 };
            return;
        }
        // Not two readings of the same moment.
        const dt = t - this.t;
        if (dt < 0.004) return;
        const shown = this.asked === null ? null : { x: this.at(this.asked), speed: this.speedAt(this.asked) };

        // Where it was expected, had it gone on slowing as it was.
        const lost = Math.sign(this.speed) * Math.min(Math.abs(this.speed), this.carried.slowing * dt);
        const expected = this.x + (this.speed - lost / 2) * dt;
        const q = this.agility ** 2, r = (this.noise * smoothing) ** 2;
        const varX = this.varX + 2 * dt * this.covar + dt * dt * this.varSpeed + q * dt ** 3 / 3;
        const covar = this.covar + dt * this.varSpeed + q * dt * dt / 2;
        const varSpeed = this.varSpeed + q * dt;
        const kx = varX / (varX + r), ks = covar / (varX + r);
        this.x = expected + kx * (x - expected);
        this.speed += ks * (x - expected) - lost;
        this.varX = (1 - kx) * varX;
        this.covar = (1 - kx) * covar;
        this.varSpeed = varSpeed - ks * covar;
        this.t = t;
        this.carry(x, dt);

        if (shown !== null) {
            const size = shown.x - this.ahead(this.asked);
            this.correction = { size, rate: shown.speed - this.aheadSpeed(this.asked) + size / this.ease, t: this.asked };
        }
    }

    /** Works out what to carry forward from a measurement x, taken dt after the last. */
    carry(x, dt) {
        const { last } = this;
        const latest = (x - last.x) / dt;
        const change = last.speed === null ? 0 : (latest - last.speed) / dt;
        const acceleration = last.acceleration + (change - last.acceleration) * 0.6;
        this.last = { x, speed: latest, acceleration };

        let speed = this.speed;
        const slowing = Math.max(0, -acceleration * Math.sign(speed));
        if (slowing > 0) {
            // The filter is slow to notice, so go no faster than the measurements now show.
            const now = latest + acceleration * dt / 2;
            if (now * speed <= 0) speed = 0;
            else if (Math.abs(now) < Math.abs(speed)) speed = now;
        }
        this.carried = { speed: speed ** 3 / (speed ** 2 + this.noiseSpeed ** 2), slowing };
    }

    /** Where it will be at time t, going by the last measurement alone. */
    ahead(t) {
        const { speed, slowing } = this.carried;
        let dt = Math.min(MAX_LOOK_AHEAD, Math.max(0, t - this.t));
        if (slowing > 0) dt = Math.min(dt, Math.abs(speed) / slowing);
        return this.x + speed * dt - Math.sign(speed) * slowing * dt * dt / 2;
    }

    /** Its speed then, by the same reckoning. */
    aheadSpeed(t) {
        const { speed, slowing } = this.carried, dt = Math.max(0, t - this.t);
        return dt < MAX_LOOK_AHEAD ? Math.sign(speed) * Math.max(0, Math.abs(speed) - slowing * dt) : 0;
    }

    /** Where to draw it for time t, no more than MAX_LOOK_AHEAD past the last measurement. */
    at(t) {
        this.asked = t;
        const { size, rate, t: since } = this.correction, dt = Math.max(0, t - since);
        return this.ahead(t) + (size + rate * dt) * Math.exp(-dt / this.ease);
    }

    /** How fast the drawn position is moving at time t. */
    speedAt(t) {
        const { size, rate, t: since } = this.correction, dt = Math.max(0, t - since);
        return this.aheadSpeed(t) + (rate - (size + rate * dt) / this.ease) * Math.exp(-dt / this.ease);
    }
}

/** Seconds. Further than this and a guess at where the head is going does more harm than good. */
export const MAX_LOOK_AHEAD = 0.15;
/** Seconds without a measurement after which the old ones say nothing about the speed now. */
const LONGEST_GAP = 0.5;

/**
 * The filters for the eye's three coordinates, tuned by replaying a recorded session (recorder.js): the
 * least uneven movement for about 60 ms of lag at most. Heads move fastest side to side; distance is
 * measured the least steadily.
 */
export function eyeFilters() {
    return {
        x: new MotionFilter({ noise: 0.002, agility: 0.4, noiseSpeed: 0.02, ease: 0.04 }),
        y: new MotionFilter({ noise: 0.002, agility: 0.1, noiseSpeed: 0.05, ease: 0.03 }),
        z: new MotionFilter({ noise: 0.012, agility: 0.3, noiseSpeed: 0.12, ease: 0.03 })
    };
}

/** Face landmarker indices: each iris's centre and four points on its rim (right, top, left, bottom). */
export const IRISES = { right: [468, 469, 470, 471, 472], left: [473, 474, 475, 476, 477] };

/**
 * The human iris's visible diameter, in metres: about 11.7 mm, and remarkably consistent between
 * adults (far more so than the distance between the eyes), which is why MediaPipe's own iris depth
 * estimate relies on it.
 */
export const IRIS_DIAMETER = 0.0117;

/**
 * The ratio of the eyes' separation to an iris's width, both measured across the image: the same at
 * any distance and with any camera, so with the iris's known size it measures this viewer's eye
 * spacing without a tape measure. Null if the landmarks have no irises.
 */
export function eyeSpacingInIrises(landmarks, width, height) {
    if (!landmarks || landmarks.length < 478) return null;
    const px = (i) => ({ x: landmarks[i].x * width, y: landmarks[i].y * height });
    const across = (a, b) => Math.hypot(px(a).x - px(b).x, px(a).y - px(b).y);
    const irisWidth = (across(IRISES.right[1], IRISES.right[3]) + across(IRISES.left[1], IRISES.left[3])) / 2;
    const centre = ([a, b]) => ({ x: (px(a).x + px(b).x) / 2, y: (px(a).y + px(b).y) / 2 });
    const r = centre(EYE_CORNERS.right), l = centre(EYE_CORNERS.left);
    return irisWidth > 0 ? Math.hypot(r.x - l.x, r.y - l.y) / irisWidth : null;
}

/** The median of some numbers. */
export function median(values) {
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Published diagonal fields of view of common webcams, by a piece of the name the browser reports for
 * them. Most quote the diagonal; the horizontal follows from the picture's shape (hfovFromDiagonal).
 */
export const WEBCAM_DIAGONAL_FOV = [
    ['c920', 78], ['c922', 78], ['c925e', 78], ['c930', 90], ['c270', 55], ['c310', 60], ['c505', 60],
    ['c615', 78], ['brio 4k', 90], ['brio 500', 90], ['brio 300', 70], ['brio 100', 58], ['brio', 90],
    ['streamcam', 78], ['mx brio', 90], ['kiyo pro', 103], ['kiyo', 81.6], ['lifecam hd-3000', 68.5],
    ['lifecam studio', 75], ['lifecam cinema', 73], ['insta360 link', 79.5], ['emeet c960', 90]
];

/** The webcam's published diagonal field of view, if its name is one we know; else null. */
export function knownWebcam(label) {
    const name = (label ?? '').toLowerCase();
    const found = WEBCAM_DIAGONAL_FOV.find(([part]) => name.includes(part));
    return found ? { model: found[0], diagonalDeg: found[1] } : null;
}

/**
 * The horizontal field of view of a picture `aspect` wide (width / height), from the camera's
 * diagonal field of view. Webcam sensors are 16:9; a narrower picture is cropped from its sides.
 */
export function hfovFromDiagonal(diagonalDeg, aspect) {
    const sensor = 16 / 9;
    const halfDiagonal = Math.tan(diagonalDeg * Math.PI / 360);
    const halfWidth = halfDiagonal * sensor / Math.hypot(sensor, 1) * Math.min(1, aspect / sensor);
    return 2 * Math.atan(halfWidth) * 180 / Math.PI;
}

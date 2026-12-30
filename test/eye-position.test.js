import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eyePoint, calibrateHfov } from '../public/js/eye-position.js';

const close = (a, b, tol, label) => assert.ok(Math.abs(a - b) < tol, `${label}: ${a} vs ${b}`);
const W = 1280, H = 720, HFOV = 60, IPD = 0.063;
const f = (W / 2) / Math.tan(HFOV / 2 * Math.PI / 180);
const camera = { hfovDeg: HFOV, ipd: IPD, position: { x: 0, y: 0.2, z: 0 }, pitchDeg: 0, mirrored: false };

/** The eye centres a camera at the origin would see for an eye point at (x, y, z) in its own frame. */
function seen(x, y, z, mirrored = false) {
    const half = IPD / 2;
    const toU = (px) => (W / 2 + (mirrored ? 1 : -1) * px * f / z) / W;
    const toV = (py) => (H / 2 - py * f / z) / H;
    // The viewer's right eye is at their -x... as the viewer faces the screen, their right is the screen's +x.
    return { right: { x: toU(x + half), y: toV(y) }, left: { x: toU(x - half), y: toV(y) }, width: W, height: H };
}

test('straight ahead of the camera at 60 cm: found there, relative to where the camera is', () => {
    const p = eyePoint(seen(0, 0, 0.6), camera);
    close(p.x, 0, 1e-9, 'x'); close(p.y, 0.2, 1e-9, 'y'); close(p.z, 0.6, 1e-9, 'z');
});

test('off to one side, below, and further away: each comes back as it was', () => {
    const p = eyePoint(seen(0.15, -0.25, 1.1), camera);
    close(p.x, 0.15, 1e-9, 'x, the viewer\'s right'); close(p.y, 0.2 - 0.25, 1e-9, 'y'); close(p.z, 1.1, 1e-9, 'z');
});

test('a mirrored camera feed: still the viewer\'s right', () => {
    const p = eyePoint(seen(0.15, 0, 0.8, true), { ...camera, mirrored: true });
    close(p.x, 0.15, 1e-9, 'x');
});

test('a camera tilted down: what it sees straight ahead is lower and nearer than its axis', () => {
    const p = eyePoint(seen(0, 0, 0.6), { ...camera, pitchDeg: 10 });
    close(p.y, 0.2 - 0.6 * Math.sin(10 * Math.PI / 180), 1e-9, 'y');
    close(p.z, 0.6 * Math.cos(10 * Math.PI / 180), 1e-9, 'z');
});

test('a turned head: its eyes look closer together, which the face\'s orientation undoes', () => {
    const face = seen(0, 0, 0.6);
    const yaw = 30 * Math.PI / 180;
    // Turned 30 degrees: the eyes appear cos(30) as far apart.
    const mid = (face.left.x + face.right.x) / 2;
    const squeezed = { ...face, left: { ...face.left, x: mid + (face.left.x - mid) * Math.cos(yaw) }, right: { ...face.right, x: mid + (face.right.x - mid) * Math.cos(yaw) } };
    const matrix = [Math.cos(yaw), 0, -Math.sin(yaw), 0, 0, 1, 0, 0, Math.sin(yaw), 0, Math.cos(yaw), 0, 0, 0, 0, 1];
    close(eyePoint(squeezed, camera).z, 0.6 / Math.cos(yaw), 1e-9, 'without the matrix: thought further away');
    close(eyePoint({ ...squeezed, matrix }, camera).z, 0.6, 1e-9, 'with it: right');
});

test('calibrating the field of view from a measured distance finds the camera\'s', () => {
    close(calibrateHfov(seen(0, 0, 0.75), IPD, 0.75), HFOV, 1e-9, 'hfov');
});

import { eyeSpacingInIrises, IRIS_DIAMETER, median, knownWebcam, hfovFromDiagonal } from '../public/js/eye-position.js';

test('the irises as a ruler: eye spacing measured in iris widths, the same at any distance', () => {
    /** Landmarks for eyes `spacing` apart, irises IRIS_DIAMETER wide, at distance z. */
    const landmarks = (spacing, z) => {
        const points = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5 }));
        const at = (x) => 0.5 + x * f / z / W;
        for (const [side, sign] of [['right', 1], ['left', -1]]) {
            const cx = sign * spacing / 2;
            const corners = side === 'right' ? [33, 133] : [362, 263];
            points[corners[0]] = { x: at(cx - 0.012), y: 0.5 }; points[corners[1]] = { x: at(cx + 0.012), y: 0.5 };
            const iris = side === 'right' ? [469, 471] : [474, 476];
            points[iris[0]] = { x: at(cx + IRIS_DIAMETER / 2), y: 0.5 }; points[iris[1]] = { x: at(cx - IRIS_DIAMETER / 2), y: 0.5 };
        }
        return points;
    };
    for (const z of [0.4, 0.9, 2.0]) close(eyeSpacingInIrises(landmarks(0.061, z), W, H) * IRIS_DIAMETER, 0.061, 1e-9, `at ${z} m`);
    assert.equal(eyeSpacingInIrises(new Array(468).fill({ x: 0.5, y: 0.5 }), W, H), null, 'no iris landmarks');
});

test('median', () => {
    assert.equal(median([3, 1, 2]), 2);
    assert.equal(median([4, 1, 3, 2]), 2.5);
});

test('known webcams by the name the browser reports, and their horizontal field of view', () => {
    assert.deepEqual(knownWebcam('HD Pro Webcam C920 (046d:082d)'), { model: 'c920', diagonalDeg: 78 });
    assert.equal(knownWebcam('Integrated Camera'), null);
    close(hfovFromDiagonal(78, 16 / 9), 70.42, 0.05, 'C920 at 16:9: its quoted 70.42 degrees');
    assert.ok(hfovFromDiagonal(78, 4 / 3) < hfovFromDiagonal(78, 16 / 9), '4:3 is cropped from the sides');
});

import { eyeFilters } from '../public/js/eye-position.js';

/**
 * Follows a head on `path` as the page does: 30 webcam frames a second, unevenly timed and one in five
 * skipped, each found 55 ms after it was taken; drawn 60 times a second and seen 45 ms later. Returns, in mm,
 * the average error and the worst jump: how far the view moved between two drawn frames beyond the
 * head's own movement.
 */
function follow(axis, path) {
    const filter = eyeFilters()[axis];
    let k = 0, sum = 0, n = 0, jump = 0, last = null;
    for (let now = 0; now < 12; now += 1 / 60) {
        for (; k / 30 + 0.055 <= now; k++) if (k % 5) filter.add(path(k / 30), k / 30 + 0.004 * Math.sin(k * 2.399));
        if (now < 0.2) continue;
        const seen = now + 0.045, out = filter.at(seen) - path(seen);
        if (now > 2) {
            sum += out * out;
            n++;
            jump = Math.max(jump, Math.abs(out - last));
        }
        last = out;
    }
    return { error: Math.sqrt(sum / n) * 1000, jump: jump * 1000 };
}

test('the view keeps up with a moving head, and moves smoothly', () => {
    // A 10 cm sway, one way and back in two seconds; and a gentler one.
    const sway = (t) => 0.1 * Math.sin(Math.PI * t), gentle = (t) => 0.05 * Math.sin(0.4 * Math.PI * t);
    for (const [axis, path, error, jump] of [['x', sway, 20, 7], ['x', gentle, 4, 2], ['z', sway, 32, 9], ['z', gentle, 9, 2.5]]) {
        const r = follow(axis, path);
        assert.ok(r.error < error, `${axis}: ${r.error.toFixed(1)} mm out, on average`);
        assert.ok(r.jump < jump, `${axis}: jumped ${r.jump.toFixed(1)} mm`);
    }
});

test('the view is still when the viewer is, noisy as the measurements are', () => {
    for (const [axis, noise, allowed] of [['x', 0.0004, 0.0004], ['z', 0.003, 0.0025]]) {
        const filter = eyeFilters()[axis];
        let sum = 0, n = 0;
        for (let i = 0; i < 300; i++) {
            // Noise without a random number generator: two waves that never line up with the frames.
            filter.add(0.5 + noise * (Math.sin(i * 2.399) + Math.sin(i * 1.117)), i / 30);
            if (i < 60) continue;
            sum += (filter.at(i / 30 + 0.076) - 0.5) ** 2;
            n++;
        }
        assert.ok(Math.sqrt(sum / n) < allowed, `${axis}: ${(Math.sqrt(sum / n) * 1000).toFixed(2)} mm`);
    }
});

test('it looks only so far ahead, and a repeated frame time is ignored', () => {
    const make = () => { const filter = eyeFilters().x; for (let i = 0; i <= 60; i++) filter.add(i / 30 * 0.3, i / 30); return filter; };
    const once = make(), twice = make();
    twice.add(0.7, 2.0005);
    assert.equal(twice.at(2.05), once.at(2.05), 'the second reading of the same moment');
    close(once.at(2.15), once.at(9), 1e-9, 'no further than the limit');
});

test('the view can be drawn for one eye: half the eye spacing to that side', () => {
    const face = seen(0, 0, 0.6);
    close(eyePoint(face, { ...camera, viewFrom: 'right' }).x, IPD / 2, 1e-9, 'the right eye');
    close(eyePoint(face, { ...camera, viewFrom: 'left' }).x, -IPD / 2, 1e-9, 'the left eye');
});

test('the view stops when the head does, rather than running past and springing back', () => {
    // 25 cm to one side in 0.6 s, as someone leaning over does, then still.
    const path = (t) => { const u = Math.min(1, Math.max(0, (t - 1) / 0.6)); return 0.25 * u * u * (3 - 2 * u); };
    const filter = eyeFilters().x;
    let k = 0, furthest = 0;
    for (let now = 0; now < 3; now += 1 / 120) {
        for (; k / 30 + 0.02 <= now; k++) filter.add(path(k / 30) + 0.0001 * Math.sin(k * 2.399), k / 30);
        if (now > 0.5) furthest = Math.max(furthest, filter.at(now + 0.03));
    }
    assert.ok(furthest - 0.25 < 0.015, `ran ${((furthest - 0.25) * 1000).toFixed(1)} mm past`);
});

test('corrections change the drawn speed gradually, not in steps at the webcam\'s frame rate', () => {
    const filter = eyeFilters().x;
    const path = (t) => 0.1 * Math.sin(Math.PI * t);
    let k = 0, before = null, speed = null, worst = 0;
    for (let now = 0; now < 8; now += 1 / 120) {
        for (; k / 30 + 0.02 <= now; k++) filter.add(path(k / 30) + 0.0003 * Math.sin(k * 2.399), k / 30);
        if (now < 1) continue;
        const x = filter.at(now + 0.045);
        const moving = before === null ? null : (x - before) * 120;
        if (speed !== null) worst = Math.max(worst, Math.abs(moving - speed));
        [before, speed] = [x, moving];
    }
    // The head's own speed changes by up to 8 mm/s from one drawn frame to the next.
    assert.ok(worst < 0.06, `the speed jumped by ${(worst * 1000).toFixed(0)} mm/s`);
});

import { DistanceMeter, faceDistance } from '../public/js/eye-position.js';

test('the distance is as steady as the whole face\'s, at the scale the eyes give', () => {
    const meter = new DistanceMeter();
    // A face 8% bigger than average, so its own distance reads short; the eyes' reading is noisy.
    const matrix = (z) => { const m = new Array(16).fill(0); m[0] = m[5] = m[10] = m[15] = 1; m[14] = -(z * 100 / 1.08 * (H / 2 / Math.tan(31.5 * Math.PI / 180)) / f) - 3.4; return m; };
    let out;
    for (let i = 0; i < 300; i++) out = meter.measure({ ...seen(0, 0, 0.6 * (1 + 0.01 * Math.sin(i * 2.399))), matrix: matrix(0.6) }, camera);
    close(faceDistance({ width: W, height: H, matrix: matrix(0.6) }, camera), 0.6 / 1.08, 1e-9, 'the face alone');
    close(out, 0.6, 0.001, 'together');
});

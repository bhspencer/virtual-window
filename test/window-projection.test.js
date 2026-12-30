import { test } from 'node:test';
import assert from 'node:assert/strict';
import { windowFrustum, nearPlane, applyWindowProjection } from '../public/js/window-projection.js';

const close = (a, b, label) => assert.ok(Math.abs(a - b) < 1e-9, `${label}: ${a} vs ${b}`);

test('centred in front of the window: a symmetric frustum through its edges', () => {
    const f = windowFrustum({ x: 0, y: 0, z: 0.6 }, 0.6, 0.34, 0.6);
    close(f.left, -0.3, 'left'); close(f.right, 0.3, 'right');
    close(f.bottom, -0.17, 'bottom'); close(f.top, 0.17, 'top');
});

test('moving right shifts the view to the left: more of the scene on the left side shows', () => {
    const f = windowFrustum({ x: 0.2, y: 0, z: 0.6 }, 0.6, 0.34, 0.6);
    close(f.left, -0.5, 'left reaches further');
    close(f.right, 0.1, 'right reaches less far');
});

test('moving up shows more of the ground; down shows more of the sky', () => {
    const up = windowFrustum({ x: 0, y: 0.1, z: 0.6 }, 0.6, 0.34, 0.6);
    assert.ok(up.bottom < -0.17 && up.top < 0.17, 'looking down through it from above');
});

test('stepping closer widens the view; stepping back narrows it', () => {
    const near = windowFrustum({ x: 0, y: 0, z: 0.3 }, 0.6, 0.34, 0.1);
    const far = windowFrustum({ x: 0, y: 0, z: 1.2 }, 0.6, 0.34, 0.1);
    assert.ok(near.right / 0.1 > far.right / 0.1, 'wider angle up close');
    close(near.right / 0.1, 0.3 / 0.3, 'the tangent of the half-angle is half-width over distance');
});

test('the frustum, scaled out to the pane, lands exactly on the pane edges wherever the eye is', () => {
    for (const eye of [{ x: 0.13, y: -0.07, z: 0.45 }, { x: -0.4, y: 0.3, z: 2.5 }]) {
        const near = nearPlane(eye);
        const f = windowFrustum(eye, 0.6, 0.34, near);
        const toPane = eye.z / near;
        close(eye.x + f.left * toPane, -0.3, 'left edge'); close(eye.x + f.right * toPane, 0.3, 'right edge');
        close(eye.y + f.bottom * toPane, -0.17, 'bottom edge'); close(eye.y + f.top * toPane, 0.17, 'top edge');
    }
});

test('the eye must be in front of the window', () => {
    assert.throws(() => windowFrustum({ x: 0, y: 0, z: 0 }, 0.6, 0.34, 0.1));
});

test('a screen leaning back: the eye and camera turn with it, and the pane\'s corners still bound the view', async () => {
    const THREE = await import('three');
    const camera = new THREE.PerspectiveCamera();
    const lean = 20 * Math.PI / 180;
    const eye = { x: 0.05, y: 0.02, z: 0.5 };
    applyWindowProjection(camera, eye, 0.3, 0.2, 100, lean);
    // The pane's top-right corner, turned back with the screen, lands on the view's top-right corner.
    const corner = new THREE.Vector3(0.15, 0.1, 0).applyAxisAngle(new THREE.Vector3(1, 0, 0), -lean);
    const ndc = corner.clone().project(camera);
    assert.ok(Math.abs(ndc.x - 1) < 1e-9 && Math.abs(ndc.y - 1) < 1e-9, `${ndc.x}, ${ndc.y}`);
    // Leaning back, the screen's top is further away than its bottom.
    assert.ok(corner.z < 0);
});

test('the test room\'s floor carries on the lines of a laptop\'s base, wherever it\'s seen from and however the lid leans', async () => {
    const THREE = await import('three');
    const { levelBehind } = await import('../public/js/scene/test-room.js');
    const w = 0.3456, h = 0.2234;
    for (const degrees of [0, 10, 25]) for (const eye of [{ x: -0.05, y: 0, z: 0.66 }, { x: 0.2, y: 0.15, z: 0.5 }]) for (const side of [-1, 1]) {
        const lean = degrees * Math.PI / 180;
        const camera = new THREE.PerspectiveCamera();
        applyWindowProjection(camera, eye, w, h, 100, lean);
        const inBox = (x, y, z) => new THREE.Vector3(x, y, z).applyMatrix4(levelBehind(lean));
        const corner = inBox(side * w / 2, -h / 2, 0);
        // The box's front corner is the picture's corner.
        const at = corner.clone().project(camera);
        assert.ok(Math.abs(at.x - side) < 1e-9 && Math.abs(at.y + 1) < 1e-9, `${at.x}, ${at.y}`);
        // The base comes straight out, level; the floor's edge goes back. One line, so in one plane with the eye.
        const from = (p) => p.clone().sub(camera.position);
        const base = from(corner.clone().add(new THREE.Vector3(0, 0, 0.1)));
        const edge = from(inBox(side * w / 2, -h / 2, -0.6));
        assert.ok(Math.abs(from(corner).normalize().dot(base.cross(edge).normalize())) < 1e-9, `leaning ${degrees}`);
    }
});

test('the box\'s opening is the picture\'s edges, and its floor is level, however the screen leans', async () => {
    const THREE = await import('three');
    const { boxShape } = await import('../public/js/scene/box.js');
    for (const degrees of [0, 12, 25]) {
        const lean = degrees * Math.PI / 180, w = 0.346, h = 0.223;
        const camera = new THREE.PerspectiveCamera();
        applyWindowProjection(camera, { x: 0.1, y: -0.01, z: 0.6 }, w, h, 100, lean);
        const s = boxShape(w, h, lean);
        for (const [y, z, edge] of [[s.floor, s.floorFront, -1], [s.top, s.topFront, 1]]) {
            const p = new THREE.Vector3(s.right, y, z).project(camera);
            assert.ok(Math.abs(p.x - 1) < 1e-9 && Math.abs(p.y - edge) < 1e-9, `leaning ${degrees}: ${p.x}, ${p.y}`);
        }
        assert.ok(Math.abs(s.floorFront - s.back - 0.22) < 1e-9);
    }
});

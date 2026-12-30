// A plain box behind the screen, for checking the illusion rather than for looking at: its walls start
// exactly at the picture's edges and go straight back, with posts and rings at known depths. Everything
// is close, so a mistake in the tracking or the measurements shows at once, which it doesn't with
// distant hills. When it's right the box looks solid and still, and the screen looks like its open front.
//
// It runs back level, however the screen leans, so its floor's edges carry on the lines of whatever the
// screen stands on: a laptop's base, or the edges of a desk square to it.
import * as THREE from 'three';

const DEPTH = 0.6;
const GRID = 0.05;

const flat = (color) => new THREE.MeshBasicMaterial({ color, fog: false, toneMapped: false, side: THREE.DoubleSide });

/** A wall with grid lines every 5 cm, its lines drawn from its own size so the squares stay square. */
function wall(w, h, color) {
    const group = new THREE.Group();
    group.add(new THREE.Mesh(new THREE.PlaneGeometry(w, h), flat(color)));
    const points = [];
    for (let x = 0; x <= w / 2 + 1e-6; x += GRID) for (const s of [x, -x]) points.push(s, -h / 2, 0.001, s, h / 2, 0.001);
    for (let y = 0; y <= h / 2 + 1e-6; y += GRID) for (const s of [y, -y]) points.push(-w / 2, s, 0.001, w / 2, s, 0.001);
    const lines = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
    group.add(new THREE.LineSegments(lines, new THREE.LineBasicMaterial({ color: 0x33506b, fog: false, toneMapped: false })));
    return group;
}

/**
 * From a box square to an upright screen to one whose front is a screen leaning back by `lean`: each
 * upright line leans with the screen, and those going back stay level.
 */
export function levelBehind(lean) {
    return new THREE.Matrix4().set(
        1, 0, 0, 0,
        0, Math.cos(lean), 0, 0,
        0, -Math.sin(lean), 1, 0,
        0, 0, 0, 1
    );
}

export function createTestRoom() {
    const group = new THREE.Group();
    group.name = 'test room';
    return {
        group,
        setWindowHeight() {},
        update() {},
        /** Fits the box to the picture, w by h metres; `lean` (radians) is how far the screen leans back. */
        setPane(w, h, lean) {
            group.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
            group.clear();
            const box = new THREE.Group();
            box.matrixAutoUpdate = false;
            box.matrix.copy(levelBehind(lean));
            group.add(box);
            const place = (mesh, x, y, z, rx = 0, ry = 0) => {
                mesh.position.set(x, y, z);
                mesh.rotation.set(rx, ry, 0);
                box.add(mesh);
            };
            place(wall(w, h, 0xc9d6df), 0, 0, -DEPTH);
            place(wall(w, DEPTH, 0x9fb0bd), 0, -h / 2, -DEPTH / 2, -Math.PI / 2);
            place(wall(w, DEPTH, 0xe4ecf1), 0, h / 2, -DEPTH / 2, Math.PI / 2);
            place(wall(DEPTH, h, 0xb7c6d1), -w / 2, 0, -DEPTH / 2, 0, Math.PI / 2);
            place(wall(DEPTH, h, 0xb7c6d1), w / 2, 0, -DEPTH / 2, 0, -Math.PI / 2);
            // Posts standing on the floor, red nearest.
            const posts = [[-0.30, 0.10, 0xd64541], [0.28, 0.25, 0xe8a33d], [-0.12, 0.42, 0x3f8f5b]];
            for (const [across, back, color] of posts) {
                const height = h * 0.6;
                place(new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, height, 24), flat(color)), across * w, -h / 2 + height / 2, -back);
            }
            // Rings in line, one behind another: from straight in front of the middle they nest evenly.
            for (const back of [0.05, 0.2, 0.35, 0.5]) {
                place(new THREE.Mesh(new THREE.TorusGeometry(h * 0.16, 0.0025, 12, 64), flat(0x24527a)), 0, h * 0.12, -back);
            }
        }
    };
}

// An open-fronted wooden box behind the screen: its opening is the size of the picture and its floor is
// 22 cm deep, with a few things on it. It stands upright and level however the screen leans, only its
// opening slanting with the screen, so the floor's edges carry on the lines of a laptop's base. (Square to
// a leaning screen instead, they'd bend away from the base's at the corners.)
import * as THREE from 'three';
import { canvasTexture, plankTexture } from './textures.js';

const DEPTH = 0.22;
/** The thickness of the wood, seen end on around the opening. */
const WOOD = 0.005;

/** Shade that gathers where walls meet: darker towards every edge but the `open` one, at the box's front. */
function cornerShade(open) {
    return canvasTexture(128, (g, s) => {
        g.fillStyle = '#fff';
        g.fillRect(0, 0, s, s);
        const edges = { left: [0, 0, 1, 0], right: [s, 0, -1, 0], top: [0, 0, 0, 1], bottom: [0, s, 0, -1] };
        for (const [name, [x, y, dx, dy]] of Object.entries(edges)) {
            if (name === open) continue;
            const shade = g.createLinearGradient(x, y, x + dx * s * 0.4, y + dy * s * 0.4);
            shade.addColorStop(0, 'rgba(0, 0, 0, 0.6)');
            shade.addColorStop(0.3, 'rgba(0, 0, 0, 0.25)');
            shade.addColorStop(1, 'rgba(0, 0, 0, 0)');
            g.fillStyle = shade;
            g.fillRect(0, 0, s, s);
        }
    }, { srgb: false });
}

/**
 * The inside of the box in the scene's directions, for an opening w by h (m) that leans back by `lean`
 * (radians): the height of the floor and top, and how far forward each starts and the back is (z).
 */
export function boxShape(w, h, lean) {
    const y = h / 2 * Math.cos(lean), z = h / 2 * Math.sin(lean);
    return { right: w / 2, floor: -y, top: y, floorFront: z, topFront: -z, back: z - DEPTH };
}

/** A flat wall from its corners, each [x, y, z, u, v], anticlockwise from the inside. */
function wall(...corners) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(corners.flatMap((c) => c.slice(0, 3)), 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(corners.flatMap((c) => c.slice(3)), 2));
    geometry.setIndex([0, 1, 2, 0, 2, 3]);
    geometry.computeVertexNormals();
    return geometry;
}

export function createBox() {
    const group = new THREE.Group();
    group.name = 'box';

    const across = plankTexture(5), inwards = across.clone();
    inwards.center.set(0.5, 0.5);
    inwards.rotation = Math.PI / 2;
    const wood = (map, open) => new THREE.MeshStandardMaterial({ map, aoMap: cornerShade(open), roughness: 0.75 });
    // Boards go inwards on the floor and top, and around the sides and back.
    const materials = {
        back: wood(across), floor: wood(inwards, 'bottom'), top: wood(inwards, 'top'),
        left: wood(across, 'left'), right: wood(across, 'right'),
        lid: new THREE.MeshStandardMaterial({ shadowSide: THREE.FrontSide }),
        rim: new THREE.MeshStandardMaterial({ color: 0xd9b27c, roughness: 0.8 })
    };
    const paint = (color, roughness = 0.45) => new THREE.MeshStandardMaterial({ color, roughness });
    const red = paint(0xc23b30), blue = paint(0x2b6cb0), yellow = paint(0xe5ae2f), green = paint(0x3f8f5b), white = paint(0xeee8dc, 0.3);

    // A lamp in front of the box, above and to the left, and the room's own light.
    const lamp = new THREE.SpotLight(0xfff1dd, 1.7, 0, 0.6, 0.5, 2);
    lamp.castShadow = true;
    lamp.shadow.mapSize.set(2048, 2048);
    lamp.shadow.camera.near = 0.2;
    lamp.shadow.camera.far = 1.5;
    lamp.shadow.bias = -0.0005;
    lamp.shadow.normalBias = 0.0008;
    lamp.shadow.radius = 2.5;
    const roomLight = new THREE.HemisphereLight(0xffffff, 0xc9b094, 1.3);

    return {
        group,
        /** Has its own light, and no sky. */
        indoors: true,
        setWindowHeight() {},
        update() {},
        /** Fits the box to the picture, w by h metres; `lean` (radians) is how far the screen leans back. */
        setPane(w, h, lean) {
            group.traverse((o) => o.geometry?.dispose());
            group.clear();
            const add = (geometry, material, x = 0, y = 0, z = 0, ry = 0, parent = group) => {
                const mesh = new THREE.Mesh(geometry, material);
                mesh.position.set(x, y, z);
                mesh.rotation.y = ry;
                mesh.castShadow = mesh.receiveShadow = true;
                parent.add(mesh);
            };
            const { right: r, floor, top, floorFront, topFront, back } = boxShape(w - 2 * WOOD, h - 2 * WOOD, lean);
            add(wall([-r, floor, back, 0, 0], [r, floor, back, 1, 0], [r, top, back, 1, 1], [-r, top, back, 0, 1]), materials.back);
            add(wall([-r, floor, floorFront, 0, 0], [r, floor, floorFront, 1, 0], [r, floor, back, 1, 1], [-r, floor, back, 0, 1]), materials.floor);
            // The top and the tops of the sides start further back when the screen leans, so show less of the wood.
            const cut = (floorFront - topFront) / (floorFront - back);
            add(wall([-r, top, back, 0, 0], [r, top, back, 1, 0], [r, top, topFront, 1, 1 - cut], [-r, top, topFront, 0, 1 - cut]), materials.top);
            add(wall([-r, floor, floorFront, 0, 0], [-r, floor, back, 1, 0], [-r, top, back, 1, 1], [-r, top, topFront, cut, 1]), materials.left);
            add(wall([r, floor, back, 0, 0], [r, floor, floorFront, 1, 0], [r, top, topFront, 1 - cut, 1], [r, top, back, 0, 1]), materials.right);
            // The top board's thickness, never seen, but without it light leaks in along the back.
            const lid = topFront - back + 0.03;
            add(new THREE.BoxGeometry(w, WOOD, lid), materials.lid, 0, top + WOOD / 2 + 0.0002, topFront - 0.0005 - lid / 2);
            // The ends of the boards, in the plane of the screen.
            const rim = new THREE.Group();
            rim.rotation.x = -lean;
            group.add(rim);
            for (const side of [-1, 1]) {
                add(new THREE.PlaneGeometry(w, WOOD), materials.rim, 0, side * (h - WOOD) / 2, 0, 0, rim);
                add(new THREE.PlaneGeometry(WOOD, h - 2 * WOOD), materials.rim, side * (w - WOOD) / 2, 0, 0, 0, rim);
            }

            // Things standing on the floor, from near the front to near the back. Sizes suit a 34 by 22 cm box.
            const k = Math.min(w / 0.34, h / 0.22), stand = (geometry, material, x, height, z, turn = 0) =>
                add(geometry, material, x * w, floor + height * k / 2, floorFront + z, turn);
            stand(new THREE.BoxGeometry(0.05 * k, 0.05 * k, 0.05 * k), red, -0.29, 0.05, -0.065, 0.5);
            stand(new THREE.SphereGeometry(0.024 * k, 48, 32), white, 0.12, 0.048, -0.05);
            stand(new THREE.CylinderGeometry(0.02 * k, 0.02 * k, 0.11 * k, 48), blue, 0.31, 0.11, -0.12);
            stand(new THREE.BoxGeometry(0.06 * k, 0.09 * k, 0.04 * k), yellow, -0.08, 0.09, -0.165, -0.3);
            stand(new THREE.ConeGeometry(0.026 * k, 0.07 * k, 48), green, 0.14, 0.07, -0.17);

            lamp.position.set(-0.12, top + 0.065, 0.55);
            lamp.target.position.set(0, -0.02, -DEPTH / 2);
            group.add(lamp, lamp.target, roomLight);
        }
    };
}

// An open-fronted wooden box, as if fixed to the back of the screen: its outside is the size of the
// picture and it's 22 cm deep, with a few things in it. It goes back square to the screen and tilts with
// it, so unlike the views outdoors it looks right whatever the screen's lean, and whatever that's set to.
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
            // Square to the screen, whose own directions the scene is turned from by the lean.
            group.rotation.x = -lean;
            const add = (geometry, material, x, y, z, rx = 0, ry = 0) => {
                const mesh = new THREE.Mesh(geometry, material);
                mesh.position.set(x, y, z);
                mesh.rotation.set(rx, ry, 0);
                mesh.castShadow = mesh.receiveShadow = true;
                group.add(mesh);
            };
            const right = w / 2 - WOOD, top = h / 2 - WOOD, quarter = Math.PI / 2;
            const plane = (a, b) => new THREE.PlaneGeometry(a, b);
            add(plane(2 * right, 2 * top), materials.back, 0, 0, -DEPTH);
            add(plane(2 * right, DEPTH), materials.floor, 0, -top, -DEPTH / 2, -quarter);
            add(plane(2 * right, DEPTH), materials.top, 0, top, -DEPTH / 2, quarter);
            add(plane(DEPTH, 2 * top), materials.left, -right, 0, -DEPTH / 2, 0, quarter);
            add(plane(DEPTH, 2 * top), materials.right, right, 0, -DEPTH / 2, 0, -quarter);
            // The top board's thickness, never seen, but without it light leaks in along the back.
            add(new THREE.BoxGeometry(w, WOOD, DEPTH + 0.03), materials.lid, 0, top + WOOD / 2 + 0.0002, -DEPTH / 2 - 0.0155);
            // The ends of the boards, at the screen.
            for (const side of [-1, 1]) {
                add(plane(w, WOOD), materials.rim, 0, side * (h - WOOD) / 2, 0);
                add(plane(WOOD, 2 * top), materials.rim, side * (w - WOOD) / 2, 0, 0);
            }

            // Things standing on the floor, from near the front to near the back. Sizes suit a 34 by 22 cm box.
            const k = Math.min(w / 0.34, h / 0.22), stand = (geometry, material, x, height, z, turn = 0) =>
                add(geometry, material, x * w, -top + height * k / 2, z, 0, turn);
            stand(new THREE.BoxGeometry(0.05 * k, 0.05 * k, 0.05 * k), red, -0.29, 0.05, -0.065, 0.5);
            stand(new THREE.SphereGeometry(0.024 * k, 48, 32), white, 0.12, 0.048, -0.05);
            stand(new THREE.CylinderGeometry(0.02 * k, 0.02 * k, 0.11 * k, 48), blue, 0.31, 0.11, -0.12);
            stand(new THREE.BoxGeometry(0.06 * k, 0.09 * k, 0.04 * k), yellow, -0.08, 0.09, -0.165, -0.3);
            stand(new THREE.ConeGeometry(0.026 * k, 0.07 * k, 48), green, 0.14, 0.07, -0.17);

            lamp.position.set(-0.12, h / 2 + 0.06, 0.55);
            lamp.target.position.set(0, -0.02, -DEPTH / 2);
            group.add(lamp, lamp.target, roomLight);
        }
    };
}

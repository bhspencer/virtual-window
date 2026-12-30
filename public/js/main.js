// The virtual window: renders the countryside as seen through the screen from wherever the viewer's
// eyes are, tracked by the webcam.
import * as THREE from 'three';
import { Settings, SETTINGS } from './settings.js';
import { applyWindowProjection } from './window-projection.js';
import { pictureRect, pageOnDisplay } from './view-rect.js';
import { HeadTracker } from './head-tracker.js';
import { Recorder, save } from './recorder.js';
import { calibrateHfov } from './eye-position.js';
import { solarPosition, sunDirection } from './sun.js';
import { Atmosphere } from './scene/atmosphere.js';
import { createCountryside } from './scene/countryside.js';
import { createSequoiaGrove } from './scene/sequoia-grove.js';
import { createBox } from './scene/box.js';
import { createTestRoom } from './scene/test-room.js';
import { createWindowFrame } from './scene/window-frame.js';

const settings = new Settings();
const $ = (id) => document.getElementById(id);

// --- The renderer and the scene -------------------------------------------------------------------

const renderer = new THREE.WebGLRenderer({ canvas: $('view'), antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight, false);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.shadowMap.enabled = settings.get('shadows');
renderer.shadowMap.type = THREE.PCFShadowMap;

const scene = new THREE.Scene();
// Its projection is set every frame by applyWindowProjection; never call updateProjectionMatrix().
const camera = new THREE.PerspectiveCamera();
const views = { countryside: createCountryside, sequoias: createSequoiaGrove, box: createBox, room: createTestRoom };
const outside = (views[settings.get('scene')] ?? createCountryside)(settings.get('quality'));
outside.setWindowHeight(settings.get('windowHeight'));
scene.add(outside.group);
/** The sky and its light, unless the view is indoors. */
const atmosphere = outside.indoors ? null : new Atmosphere(scene, renderer);
if (outside.look) atmosphere.setLook(outside.look);
let windowFrame = null;
let framedSize = null;

/** Where the picture is on the display, in metres: the window's pane. */
function picture() {
    const { w, h } = settings.screen();
    return pictureRect({ w, h, pxW: window.screen.width, pxH: window.screen.height }, pageOnDisplay());
}

/** The frame around the pane, rebuilt when the pane's size changes (a setting, or the browser window). */
function placeFrame(pane, rebuild = false) {
    const lean = settings.get('screenLean') * Math.PI / 180;
    const size = `${pane.w.toFixed(3)}x${pane.h.toFixed(3)}x${lean}`;
    if (rebuild || size !== framedSize) {
        if (windowFrame) scene.remove(windowFrame);
        windowFrame = createWindowFrame(outside.setPane ? 'none' : settings.get('frame'), pane.w, pane.h);
        windowFrame.rotation.x = -lean;
        scene.add(windowFrame);
        outside.setPane?.(pane.w, pane.h, lean);
        framedSize = size;
    }
}
placeFrame(picture());

function placeSun() {
    if (!atmosphere) return;
    let date = new Date();
    if (!settings.get('clock')) {
        date = new Date();
        const hour = settings.get('hour');
        date.setHours(Math.floor(hour), Math.round((hour % 1) * 60), 0, 0);
    }
    const position = solarPosition(date, settings.get('latitude'), settings.get('longitude'));
    atmosphere.setSun(sunDirection(position, outside.look?.facing ?? settings.get('facing')));
}
placeSun();
setInterval(placeSun, 20000);

window.addEventListener('resize', () => renderer.setSize(window.innerWidth, window.innerHeight, false));

// --- Saying what's wrong, rather than showing black ---------------------------------------------------

let noticeTimer = null;
function notice(text, { lasting = false } = {}) {
    const el = $('notice');
    el.textContent = text;
    el.hidden = !text;
    clearTimeout(noticeTimer);
    if (text && !lasting) noticeTimer = setTimeout(() => { el.hidden = true; }, 12000);
}
// A graphics card under strain can make the browser drop the scene's context: say so, and let three.js
// bring it back.
renderer.domElement.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    notice('The graphics card dropped the 3D view. Recovering… If this keeps happening, lower Detail in the settings.', { lasting: true });
});
renderer.domElement.addEventListener('webglcontextrestored', () => notice(''));
window.addEventListener('error', (e) => notice(`Something went wrong: ${e.message}`));
window.addEventListener('unhandledrejection', (e) => notice(`Something went wrong: ${e.reason?.message ?? e.reason}`));

// --- Where the eye is -----------------------------------------------------------------------------

const recorder = new Recorder();
const tracker = new HeadTracker(settings, recorder);
const resting = () => ({ x: 0, y: 0, z: settings.get('restingDistance') / 100 });
let eye = resting();

/** Where the view should be from now: the tracked eye, or the resting viewpoint. */
function targetEye(now) {
    const latest = tracker.latest;
    if (tracker.running && latest && now - latest.at < 1200) {
        const eye = tracker.eyeAt(now);
        if (!settings.get('followDistance')) eye.z = settings.get('restingDistance') / 100;
        return { eye, tracked: true };
    }
    return { eye: resting(), tracked: false };
}

let wasTracked = false;
/** On finding a face: how far the view was from where it should be, shrinking away to nothing. */
let catchUp = { x: 0, y: 0, z: 0 };
function updateEye(now, dt) {
    const target = targetEye(now);
    if (target.tracked) {
        if (!wasTracked) for (const axis of ['x', 'y', 'z']) catchUp[axis] = eye[axis] - target.eye[axis];
        wasTracked = true;
        // The face itself is followed at once throughout: only the jump to it is eased.
        const left = Math.exp(-dt / 0.15);
        for (const axis of ['x', 'y', 'z']) {
            catchUp[axis] *= left;
            eye[axis] = target.eye[axis] + catchUp[axis];
        }
        return;
    }
    if (wasTracked) tracker.resetSmoothing();
    wasTracked = false;
    // Glide back to the resting viewpoint.
    const k = 1 - Math.exp(-dt / 0.9);
    for (const axis of ['x', 'y', 'z']) eye[axis] += (target.eye[axis] - eye[axis]) * k;
}

// --- The loop -------------------------------------------------------------------------------------

/**
 * Draws fewer pixels when the graphics card can't keep up, as fullscreen on a 5K display may be: moving
 * smoothly matters more to the illusion than sharpness. If fewer don't help, something else is the
 * limit, so it puts them back and stops trying.
 */
const SMOOTH_FPS = 50, FEWEST_PIXELS = 0.75;
let slowSeconds = 0, lowered = null, keepingUp = true;
function keepUp() {
    if (!keepingUp || document.hidden) return;
    const ratio = renderer.getPixelRatio();
    slowSeconds = fps < SMOOTH_FPS ? slowSeconds + 1 : 0;
    // A few seconds: the first are slow while the scene is made ready, and any one may be a hiccup.
    if (slowSeconds < 3) return;
    slowSeconds = 0;
    if (lowered && fps < lowered.fps * 1.1) {
        renderer.setPixelRatio(lowered.ratio);
        keepingUp = false;
    } else if (ratio > FEWEST_PIXELS) {
        lowered = { ratio, fps };
        renderer.setPixelRatio(Math.max(FEWEST_PIXELS, ratio * 0.75));
    }
}

const clock = new THREE.Timer();
let frames = 0, fps = 0, fpsSince = performance.now();

function frame(frameTime) {
    requestAnimationFrame(frame);
    const now = performance.now();
    clock.update(now);
    const dt = Math.min(0.1, clock.getDelta());
    const t = clock.getElapsed();
    updateEye(now, dt);
    // Never draw from nowhere: a bad position would leave the window black.
    if (![eye.x, eye.y, eye.z].every(Number.isFinite)) eye = resting();
    // The eye is measured from the display's centre; the pane is the page's part of the display.
    const pane = picture();
    placeFrame(pane);
    const lean = settings.get('screenLean') * Math.PI / 180;
    applyWindowProjection(camera, { x: eye.x - pane.cx, y: eye.y - pane.cy, z: Math.max(0.05, eye.z) }, pane.w, pane.h, 40000, lean);
    // Before drawing: a change of resolution clears the picture.
    frames++;
    if (now - fpsSince > 1000) {
        fps = frames * 1000 / (now - fpsSince);
        frames = 0;
        fpsSince = now;
        keepUp();
        showReadout();
    }
    outside.update(t);
    atmosphere?.update(dt);
    renderer.render(scene, camera);
    recorder.drawn(frameTime, now, eye, wasTracked);

    if (!$('preview').hidden) drawPreview();
    if (!$('mirror').hidden) drawMirror(pane);
}
requestAnimationFrame(frame);

/**
 * Checks the tracking with no geometry but a mirror's: in a black, glossy screen the viewer sees their
 * own eyes at the point straight in front of them, so a line drawn at the height the eyes are measured
 * at should run through their reflection.
 */
function drawMirror(pane) {
    $('eye-line').hidden = !wasTracked;
    $('eye-line').style.top = `${(0.5 - (eye.y - pane.cy) / pane.h) * 100}%`;
    $('mirror-text').textContent = wasTracked
        ? `The line should run through your eyes' reflection. Up and down arrows move it (webcam tilt ${settings.get('cameraPitch')}°). M to go back.`
        : 'Can\'t see your face. If tracking is off, press M, then S, and start it.';
}

// --- The panel ------------------------------------------------------------------------------------

function buildForm() {
    const form = $('settings-form');
    form.innerHTML = '';
    const groups = new Map();
    for (const s of SETTINGS) {
        if (s.kind === 'hidden') continue;
        if (!groups.has(s.group)) {
            const fieldset = document.createElement('fieldset');
            fieldset.innerHTML = `<legend>${s.group}</legend>`;
            groups.set(s.group, fieldset);
            form.append(fieldset);
        }
        const label = document.createElement('label');
        const value = settings.get(s.key);
        let input;
        if (s.kind === 'checkbox') {
            label.className = 'checkbox';
            input = document.createElement('input');
            input.type = 'checkbox';
            input.checked = value;
            input.addEventListener('change', () => settings.set(s.key, input.checked));
        } else if (s.kind === 'select') {
            input = document.createElement('select');
            for (const [v, text] of s.options) input.append(new Option(text, v, false, v === value));
            input.addEventListener('change', () => settings.set(s.key, input.value));
        } else {
            input = document.createElement('input');
            Object.assign(input, { type: 'number', min: s.min, max: s.max, step: s.step, value });
            input.addEventListener('change', () => {
                const v = Number(input.value);
                if (Number.isFinite(v)) settings.set(s.key, Math.min(s.max, Math.max(s.min, v)));
                input.value = settings.get(s.key);
                // Entered by hand: not to be overridden by the automatic values.
                if (s.key === 'cameraFov') settings.set('cameraFovSource', 'entered');
                if (s.key === 'eyeSpacing' && settings.get('measureEyes')) {
                    settings.set('measureEyes', false);
                    buildForm();
                }
            });
        }
        input.dataset.key = s.key;
        const text = document.createElement('span');
        text.textContent = s.label;
        label.append(text);
        if (s.unit) {
            const wrap = document.createElement('span');
            wrap.className = 'number';
            const unit = document.createElement('span');
            unit.className = 'unit';
            unit.textContent = s.unit;
            wrap.append(input, unit);
            label.append(wrap);
        } else {
            label.append(input);
        }
        if (s.help) {
            const help = document.createElement('span');
            help.className = 'help';
            help.textContent = s.help;
            label.append(help);
        }
        groups.get(s.group).append(label);
    }
}
buildForm();

settings.onChange((key, value) => {
    if (key === 'windowHeight') outside.setWindowHeight(value);
    if (key === 'frame') placeFrame(picture(), true);
    if (['clock', 'hour', 'latitude', 'longitude', 'facing'].includes(key)) placeSun();
    if (key === 'shadows') {
        renderer.shadowMap.enabled = value;
        scene.traverse((o) => { if (o.material) o.material.needsUpdate = true; });
    }
    if (key === 'debug') showReadout();
    // Set by the tracker (the webcam's field of view, the measured eye spacing): show the new value.
    const field = document.querySelector(`#settings-form [data-key="${key}"]`);
    if (field && document.activeElement !== field) {
        if (field.type === 'checkbox') field.checked = value;
        else field.value = value;
    }
    const setting = SETTINGS.find((s) => s.key === key);
    if (setting?.reload) $('status').textContent = 'Reload the page to apply that.';
});

function openPanel(open) {
    $('panel').hidden = !open;
    $('open-settings').hidden = open;
    $('preview').hidden = !open || !tracker.running;
}
$('open-settings').addEventListener('click', () => openPanel(true));
$('close-settings').addEventListener('click', () => openPanel(false));
$('reset').addEventListener('click', () => {
    if (!confirm('Put every setting back to its default?')) return;
    settings.resetAll();
    buildForm();
});

async function toggleFullscreen() {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
}
$('fullscreen').addEventListener('click', () => toggleFullscreen());
/** Shows the lean for a moment, as the arrow keys change it. */
let leanTimer = null;
function showLean() {
    $('lean').textContent = `Screen leans back ${settings.get('screenLean')}°`;
    $('lean').hidden = false;
    clearTimeout(leanTimer);
    leanTimer = setTimeout(() => { $('lean').hidden = true; }, 1500);
}

window.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
    if (e.key === 's' || e.key === 'S') openPanel($('panel').hidden);
    if (e.key === 'f' || e.key === 'F') toggleFullscreen();
    if (e.key === 'r' || e.key === 'R') record();
    if (e.key === 'Escape') openPanel(false);
    if (e.key === 'm' || e.key === 'M') $('mirror').hidden = !$('mirror').hidden;
    if (!$('mirror').hidden) {
        // The usual reason for the line being off is a webcam that doesn't point quite straight out.
        const step = { ArrowUp: -0.5, ArrowDown: 0.5 }[e.key];
        if (step) {
            e.preventDefault();
            settings.set('cameraPitch', Math.min(45, Math.max(-45, settings.get('cameraPitch') + step)));
        }
        return;
    }
    // For matching the box to the lines of the laptop's base while looking at it.
    if (outside.setPane && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        e.preventDefault();
        const lean = settings.get('screenLean') + (e.key === 'ArrowUp' ? 1 : -1);
        settings.set('screenLean', Math.min(60, Math.max(0, lean)));
        showLean();
    }
});

// Hides the cursor and the gear while nobody is using the mouse: it's a window, not a web page.
let idleTimer = null;
function wake() {
    document.body.classList.remove('idle');
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => document.body.classList.add('idle'), 3000);
}
window.addEventListener('pointermove', wake);
wake();

// --- Tracking -------------------------------------------------------------------------------------

async function startTracking() {
    $('status').textContent = 'Starting the webcam and the face tracker…';
    try {
        await tracker.start();
        $('toggle-tracking').textContent = 'Stop tracking';
        $('status').textContent = 'Tracking. Move your head: the view should shift as a real window\'s would.';
        $('preview').hidden = $('panel').hidden;
        listCameras();
        keepAwake();
    } catch (e) {
        console.error(e);
        $('status').textContent = `Couldn't start tracking: ${e.message}.`;
    }
}

/** Offers the webcams to choose from, when there's more than one. */
async function listCameras() {
    const cameras = await tracker.cameras();
    $('camera').replaceChildren(...cameras.map(({ id, label }) => new Option(label, id, false, id === tracker.camera?.id)));
    $('camera-choice').hidden = cameras.length < 2;
}
navigator.mediaDevices?.addEventListener('devicechange', () => { if (tracker.running) listCameras(); });
$('camera').addEventListener('change', () => {
    settings.set('cameraId', $('camera').value);
    // Another webcam sees differently: forget the last one's field of view.
    settings.set('cameraFov', SETTINGS.find((s) => s.key === 'cameraFov').value);
    settings.set('cameraFovSource', 'default');
    tracker.stop();
    startTracking();
});

$('toggle-tracking').addEventListener('click', () => {
    if (tracker.running) {
        tracker.stop();
        $('toggle-tracking').textContent = 'Start tracking';
        $('status').textContent = 'Not tracking.';
        $('preview').hidden = true;
    } else {
        startTracking();
    }
});

$('calibrate').addEventListener('click', () => {
    const latest = tracker.latest;
    if (!tracker.running || !latest || performance.now() - latest.at > 500) {
        $('calibration-result').textContent = 'Start tracking and face the webcam first.';
        return;
    }
    const distance = Number($('calibration-distance').value) / 100;
    const hfov = calibrateHfov(latest.face, settings.get('eyeSpacing') / 1000, distance);
    if (!(hfov > 20 && hfov < 150)) {
        $('calibration-result').textContent = `That gives ${hfov.toFixed(1)}°, which can't be right: check the distance.`;
        return;
    }
    settings.set('cameraFov', Math.round(hfov * 10) / 10);
    settings.set('cameraFovSource', 'measured');
    buildForm();
    $('calibration-result').textContent = `Field of view set to ${settings.get('cameraFov')}°.`;
});

/** Records what's measured and drawn while the viewer follows some prompts, and saves it as a file. */
async function record() {
    if (recorder.recording) return;
    if (!tracker.running) {
        notice('Start tracking first, then record.');
        return;
    }
    openPanel(false);
    const { width, height, label } = tracker.camera;
    const log = await recorder.record({
        date: new Date().toISOString(), browser: navigator.userAgent, webcamUsed: { label, width, height },
        screen: { width: window.screen.width, height: window.screen.height, ratio: window.devicePixelRatio },
        drawnSize: [renderer.domElement.width, renderer.domElement.height], pane: picture(), settings: settings.values
    }, (text) => notice(text, { lasting: true }));
    save(log);
    notice('Recorded: virtual-window-log.json is in your downloads folder.');
}
$('record').addEventListener('click', record);

// The screen shouldn't sleep while it's being a window.
async function keepAwake() {
    try {
        await navigator.wakeLock?.request('screen');
    } catch {
        // Not offered here; the display's own settings decide.
    }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && tracker.running) keepAwake(); });

// Permission granted once, the webcam starts by itself on later loads.
navigator.permissions?.query({ name: 'camera' }).then((p) => { if (p.state === 'granted') startTracking(); }).catch(() => {});

// --- Readout and preview --------------------------------------------------------------------------

/** The panel's live account of tracking: where you are, the webcam, the eye spacing. */
function showTrackingDetails() {
    const details = $('tracking-details');
    if (!tracker.running) {
        details.textContent = '';
        return;
    }
    const lines = [];
    const latest = tracker.latest;
    if (latest && performance.now() - latest.at < 1200) {
        lines.push(`You're about ${Math.round(latest.raw.z * 100)} cm from the screen, ${Math.round(Math.abs(latest.raw.x) * 100)} cm ${latest.raw.x < 0 ? 'left' : 'right'} of its centre.`);
    } else {
        lines.push('No face in view.');
    }
    const camera = tracker.camera;
    if (camera?.known) lines.push(`${camera.label}: field of view ${camera.known.hfov}°, from its specification.`);
    else if (camera) lines.push(`${camera.label}: not a model we know; its field of view is ${settings.get('cameraFov')}°${settings.get('cameraFovSource') === 'measured' ? ', calibrated' : settings.get('cameraFovSource') === 'entered' ? ', as entered' : '. Calibrate it below for the right distances'}.`);
    if (settings.get('measureEyes')) {
        const progress = tracker.spacingProgress;
        lines.push(progress < 1 ? `Measuring the distance between your eyes: look at the camera… ${Math.round(progress * 100)}%` : `Your eyes are ${settings.get('eyeSpacing')} mm apart, measured.`);
    }
    details.textContent = lines.join(' ');
}

function showReadout() {
    showTrackingDetails();
    const readout = $('readout');
    readout.hidden = !settings.get('debug');
    if (readout.hidden) return;
    const cm = (v) => (v * 100).toFixed(1).padStart(6);
    const latest = tracker.latest;
    readout.textContent = [
        `eye    x ${cm(eye.x)}  y ${cm(eye.y)}  z ${cm(eye.z)} cm`,
        latest ? `raw    x ${cm(latest.raw.x)}  y ${cm(latest.raw.y)}  z ${cm(latest.raw.z)} cm` : 'raw    (no face)',
        (() => {
            const pane = picture();
            return `pane   ${cm(pane.w)} × ${cm(pane.h).trim()} cm, centre x ${cm(pane.cx).trim()} y ${cm(pane.cy).trim()} cm${document.fullscreenElement ? ' (fullscreen)' : ''}`;
        })(),
        `source ${tracker.running ? (latest && performance.now() - latest.at < 1200 ? 'webcam' : 'webcam, no face') : 'resting'}`,
        `render ${fps.toFixed(0)} fps at ${renderer.domElement.width} × ${renderer.domElement.height}   tracker ${tracker.detectionsPerSecond} fps, ${tracker.delay.toFixed(0)} ms behind`
    ].join('\n');
}

/** The webcam's picture with the tracked face drawn over it: its mesh, its features and the two eye points. */
let previewed = null;
function drawPreview() {
    const canvas = $('preview');
    const g = canvas.getContext('2d');
    const video = tracker.video;
    if (video.readyState < 2) return;
    const latest = tracker.latest;
    // Only when there's something new: the window itself needs the time.
    const showing = `${video.currentTime} ${latest?.at}`;
    if (showing === previewed) return;
    previewed = showing;
    g.drawImage(video, 0, 0, canvas.width, canvas.height);
    if (!latest || performance.now() - latest.at > 500) return;
    const { landmarks, face } = latest;
    const join = (pairs, colour, width) => {
        g.beginPath();
        for (const [from, to] of pairs) {
            g.moveTo(landmarks[from].x * canvas.width, landmarks[from].y * canvas.height);
            g.lineTo(landmarks[to].x * canvas.width, landmarks[to].y * canvas.height);
        }
        g.strokeStyle = colour;
        g.lineWidth = width;
        g.stroke();
    };
    if (tracker.drawing) {
        join(tracker.drawing.mesh, 'rgba(143, 193, 255, 0.35)', 1);
        join(tracker.drawing.outlines, 'rgba(143, 193, 255, 0.95)', 2);
    }
    g.fillStyle = '#ffd166';
    for (const p of [face.left, face.right]) {
        g.beginPath();
        g.arc(p.x * canvas.width, p.y * canvas.height, 5, 0, Math.PI * 2);
        g.fill();
    }
}

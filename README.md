# Virtual Window

A wall monitor that looks like a real window. The browser renders an outdoor scene with three.js
(rolling countryside, or a grove of giant sequoias, chosen in the settings under *The view*) and tracks the viewer's head with the webcam. The view is drawn from where their eyes actually are,
so it shifts as they move, the way the view through a window does. Step left and more of the right
side comes into view; step closer and the view widens; nearby things slide past distant ones.

Nothing is uploaded: face tracking runs in the browser (MediaPipe's face landmarker, in wasm), and
every asset is served from the app itself.

## How it works

- **The projection** (`public/js/window-projection.js`). The screen is treated as a window pane of
  its real, physical size. The camera sits at the viewer's eye, never turned, with an *off-axis*
  frustum whose edges pass exactly through the screen's edges (Kooima, "Generalized Perspective
  Projection"). The scene is in metres, behind the pane.
- **Where the eyes are** (`public/js/eye-position.js`, `head-tracker.js`):
  - **Position:** the face landmarker finds the eyes in each webcam frame. The midpoint of each eye's
    corners is used, because it doesn't move when you glance around.
  - **Distance:** worked out from how far apart the eyes appear, given the webcam's field of view and
    the viewer's interpupillary distance. It's corrected for a turned head, using the face's
    orientation.
  - **Keeping up:** a webcam frame is always a little old by the time the picture drawn from it is
    seen, and a view that trails the head looks like a sliding picture, not a window. The eye's
    movement is smoothed (a Kalman filter) and carried forward to when the picture will be seen.
  - **In a worker** (`face-worker.js`), so that searching for the face doesn't hold up the drawing.
  - **Losing the face:** the view glides back to a resting viewpoint.
- **The scene** (`public/js/scene/`), all generated in code, with no image or model files:
  - terrain from the garden to distant mountains, with patchwork fields and hedgerows in the middle
    distance;
  - instanced grass blades moving in the wind, wildflowers, a post-and-rail fence and a farm;
  - broadleaf trees and conifer woods;
  - three.js's physical sky, with drifting cumulus;
  - the sun placed for the real time, latitude, longitude and the direction the window faces, with
    shadows and haze to match;
  - stars at night.
- **The frame:** an optional reveal, the depth of the wall around the opening, whose inner sides show
  as you move, as a real window's do. Glazing bars are optional too.

## Running it

The easiest way: open **https://bhspencer.github.io/virtual-window/** on the machine driving the
monitor. It's deployed there by `.github/workflows/pages.yml` on every push to `main`. Pages serves
real HTTPS, so the webcam works with no certificate warnings.

To run it yourself instead: the webcam only works on a secure origin. `localhost` counts, so the simplest setup is to run the
server on the machine driving the monitor:

```bash
npm install
./scripts/vendor.sh     # copies three.js and MediaPipe into public/vendor, fetches the face model
./scripts/make-cert.sh  # a self-signed cert, for reaching it from another machine by IP
npm start               # https://localhost:8460/
```

Open it in Chrome or Edge on that machine, press **F** for fullscreen, open the settings (gear, or
**S**) and press **Start tracking**. Once the camera is allowed, tracking starts by itself on later
loads. Until it's tracking, the view is from straight in front, at the *viewing distance*.

## Setting it up

The illusion depends on the numbers matching the real world. In the settings:

1. **Screen:** the whole display's lit width and height, in centimetres, and how far it leans back
   from upright (a laptop's lid, typically 10–25°; a wall-mounted screen, 0). The window is the part
   of the display the page fills: when it isn't fullscreen, that's worked out from where the browser
   says its window is, which is close but not exact (and not offered at all on some systems), so
   fullscreen is best.
2. **Webcam:** with more than one, choose it at the top of the settings once tracking has started.
   Then where its lens is, measured from the centre of the screen (usually straight up: half the screen
   height plus the bezel), and whether it's tilted down.
3. **Field of view:** set automatically, from its specification, for common webcams, recognised by
   the name the browser reports (Logitech C920 and similar, Brio, StreamCam, Microsoft LifeCam,
   Razer Kiyo, Insta360 Link). For others, sit facing the webcam at a measured distance, enter it,
   and press **Calibrate**. Distance from one camera depends on its field of view; that's the one
   number to get right.
4. **The distance between your eyes:** 63 mm, the adult average, unless you enter your own (an
   optician's prescription has it). It can also be guessed from the size of your irises, but the guess
   can be well out, so that's off by default.
5. **Mirrored:** if moving left moves the view the wrong way, tick *Picture arrives mirrored*.
6. **Follow my distance:** on, the view changes as you move nearer or further, as a real window's
   does; off, it follows you only side to side and up and down, from the *viewing distance*.
7. **Place and time:** the window's height above the ground outside, which way it faces, and your
   latitude and longitude. The sun follows the real time, or a fixed hour.

While tracking, the settings panel says how far from the screen you are, which webcam it found, and
how the eye measurement is going. **Show tracking readout** keeps the eye position on screen, which
is handy while calibrating: walk to a measured spot and check it agrees.

## If it doesn't look like a window

1. Choose **Test room** under *The view*, reload, and go fullscreen. It's a box behind the screen with
   everything close, so mistakes show at once. When all is well it looks solid and still.
2. Set *Draw the view for* one eye and close the other. With both open, up close, your eyes can tell
   the screen is flat, however good the tracking. If it works with one eye, the tracking is fine.
3. If the box **trails** your head, raise *Look ahead*; if it **overshoots** when you stop, lower it. If
   it **trembles** while you're still, raise *Smoothing*.
4. If the edges of the box's floor don't carry straight on from the sides of the laptop's base, change
   *Leans back from upright by* until they do. (They start a little in from the base's sides, as the lit
   area does, but should run in the same direction.) If they only line up from some places, check the
   screen's size.
5. If it **moves in steps**, look at the readout. Drawing should be near 60 fps (it lowers the
   resolution by itself if it isn't); failing that, lower *Detail*. The tracker should be near the webcam's
   rate, usually 30 fps: more light helps, as webcams slow down in the dark.
6. If it **shears or stretches** as you move, check the screen's size and where the webcam is, then the
   distance in the readout against a tape measure, and **Calibrate** if they differ.
7. Turn off anything that makes the webcam follow you, such as Center Stage or auto framing.

If none of that settles it, press **R** while tracking and follow the prompts for half a minute. It saves
`virtual-window-log.json` to the downloads folder: the numbers measured in every webcam frame and drawn in
every picture. There are no pictures in it, and it leaves out your latitude and longitude.

Face tracking runs on the CPU by default. On the GPU it competes with the scene for the graphics
card, and on a modest one the browser can drop the scene. If that happens, the window says so and
recovers.

Settings are kept in the browser's local storage on that machine.

## Tests

```bash
npm test
```

These cover the projection, the eye-position geometry and calibration, the smoothing filter, and the
sun's position.

## Layout

```
server.js                     HTTPS static server (port 8460)
public/index.html, style.css  the page and the settings panel
public/js/main.js             renderer, the eye's source, the loop, the panel
public/js/window-projection.js  the off-axis projection
public/js/eye-position.js     face landmarks -> eye position; calibration; smoothing and look-ahead
public/js/head-tracker.js     webcam, and where the eye will be when the picture is seen
public/js/face-worker.js      the face landmarker, in a worker
public/js/recorder.js         records a session's measurements to a file
public/js/sun.js              the sun's position for a time and place
public/js/settings.js         the settings and their defaults
public/js/scene/              terrain, grass, trees, props, clouds, atmosphere, window frame, box, test room
public/vendor/, public/models/  three.js, MediaPipe and the face model (scripts/vendor.sh)
test/                         node --test
```

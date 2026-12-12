<div align="center">
<img src="./app/icon.png" alt="Gazer's Museum" width="160" />
<h1>Geiza Bijutsukan ─ Gazer's Museum</h1>
<p>When you gaze into a portrait, the portrait also gazes into you.</p>
<p><a href="https://github.com/kiryuin0121">@kiryuin0121</a>(2005~)</p>
<p><a href="README.md">Japanese</a> | English</p>
</div>

<hr />

![Three paintings on a gallery wall with the words "Gazer's Museum"](./docs/images/thumbnail.png)

Gazer's Museum is a small gallery room in the browser that you walk through, looking at famous paintings one at a time. Three of them, the Mona Lisa, Girl with a Pearl Earring, and kiryuin0121 (a portrait I made), use your webcam to track your face and follow it with their eyes. They keep watching while you look away, so when you look back, you meet their gaze.

Only the irises and eyelids move, to keep as much of the originals' character as possible. Cracks and brushwork stay fixed to the surface, which keeps the eyes from looking like CG pasted on top. The walls between the three hold other public-domain paintings whose eyes stay still.

- Live site: https://gazers-museum.vercel.app
- To run it yourself, see [Running it locally](#-running-it-locally)

It runs in desktop and mobile browsers, and falls back to WebGL2 where WebGPU is not available. The camera feed is processed on your device and never sent anywhere. The on-screen text is in Japanese only.

## <img src="./docs/icons/list.svg" width="24" height="24" alt="" /> Contents

- [How to view it](#-how-to-view-it)
- [How the visuals work](#-how-the-visuals-work)
- [Loading and rendering cost](#-loading-and-rendering-cost)
- [Technology choices](#-technology-choices)
- [Code layout](#-code-layout)
- [Running it locally](#-running-it-locally)
- [Asset rights and license](#-asset-rights-and-license)

## <img src="./docs/icons/eye.svg" width="24" height="24" alt="" /> How to view it

When loading finishes, you are standing in front of the Mona Lisa. Choose the camera option on the first screen and the paintings follow your face. Without the camera, they follow your mouse or finger instead.

- Next or previous work: the arrows at the screen edges, the ← → keys, or a quick left/right swipe on a phone
- Look around: drag
- Step forward or back: mouse wheel or pinch
- Music and input mode: bottom left of the screen

When you arrive at a work, the view pauses on it for a moment, then walks you closer one step at a time. To reach the next work you walk along the wall, and the next painting starts following you with its eyes while you are still on the way. Keep going along the walls and you come back around to the first work.

## <img src="./docs/icons/palette.svg" width="24" height="24" alt="" /> How the visuals work

### Eye movement

The eye movements started from typical values for human eye movement and were then tuned by eye. The values are in [`lib/gaze/gazeEngine.ts`](lib/gaze/gazeEngine.ts).

| Movement | When | How |
|---|---|---|
| Scanning the face | While you are looking at the painting | Small jumps between your left eye, right eye and mouth. It stays 0.5–1.4 s on an eye and 0.3–0.7 s on the mouth, and goes to the mouth about one time in five |
| Saccade (a quick jump of the gaze) | When the target is more than 0.7° away | Starts after a delay of about 0.2 s (±25%) and takes 20 ms + 2 ms × angle. At the end it wobbles back by 5% of the jump. Jumps over 5° stop short at 90% about one time in three, followed by a small correction 0.1 s later |
| Smooth pursuit | While you are moving | Follows at 0.9× your speed (up to 30°/s). Once it falls 2° behind, it catches up with a saccade aimed at where you will be |
| Fixation jitter | While looking at one spot | Drifts slowly (SD 0.12°) and pulls back with small saccades (0.2–0.4°) about 1.5 times a second |
| Vergence | Always | Turns both eyes inward to match your distance. Slower than a saccade, about 0.35 s |
| Eyelid coupling | When looking down | The upper lid lowers by up to 8 px in the eye-region image |
| Blinking | Always | 0.1 s to close, 0.2 s to open. One in four saccades larger than 8° comes with a blink |

The eyes and the blink rate change depending on what you are doing.

| You are | The painting's eyes | Blinks |
|---|---|---|
| Looking at it | Scan your face | 9 per minute |
| Looking away | Keep watching. They stay 1.2–2.7 s on each eye and rarely go to the mouth | 13 per minute |
| Out of view | Hold on the last place they saw you for 1.5 s, then return to the painted gaze at 6°/s (kiryuin0121 returns to looking straight ahead) | 17 per minute |

The hard part was how far to move the irises. When the Mona Lisa's eyes moved by the physically correct amount (the amount that would really point them at you), they did not feel like they were following you even when you moved to the edge of the screen. It ended up at 2.5 times the physical amount.

That did not carry over to the other two. The girl's face is turned to the side, and kiryuin0121's eyes are painted looking to the side. The perceived gaze is the sum of the head direction and the iris position within the eye (the Wollaston effect), so at 2.5× the girl seemed to look past you, and kiryuin0121 went cross-eyed. Both were cut to half the physical amount. But at that setting the girl's irises moved only about 1 mm on the canvas even at the edge of the screen, and she looked like a painting that just blinks, so she is back at 1×. Both eyes share the same reference point and multiplier. With a separate reference for each eye, the two eyes looked like they were moving independently.

### Splitting the eye region into layers

Moving only the iris pixels makes that patch look like CG. The eye-region image is split into a blurred component and a fine-detail component. Only the blurred part (white of the eye, iris, eyelids) moves. The fine detail, such as cracks and brushstrokes, stays fixed to the surface. The detail is stored as a ratio between the original and the blurred image rather than a difference, and is multiplied back in. With a difference, the cracks would fade wherever the iris moves away and brighter white shows through. With nothing moved, the composite differs from the original Mona Lisa by an average of only 0.41/255.

Each painting closes its eyelids a little differently. For the Mona Lisa, interpolating between the open and closed lid lines made the lid edge go straight halfway through, and lowering every column by the same amount closed the corners first into a hook shape. Now each column drops by an amount proportional to the square root of how open that column is. For kiryuin0121, interpolation looked more natural. For the girl and kiryuin0121, the shadow under the upper lid and the lashes sit on a separate layer that does not move with the iris.

These layers are generated from the paintings in Python (`tools/paintings/eye_layers.py`).

### The gallery room

The room is a single gallery of about 10 m × 7 m, based on the dimensions and hanging of real museums. The three moving-eye works have wide space on either side, like the Mona Lisa at the Louvre. The wallpaper, backing panels and baseboards are all in blues, leaving the gold frames as the only accent. The room is kept dim, spotlights light the paintings, and everything except the current work is blurred with depth of field.

The frame is built from a 3D scan of one side of a real frame, copied four times and assembled in Blender, with the original frame's corner ornaments laid over the corners. To fit each painting's size, the corners are left unchanged and the stretching mostly goes into the carved leaf sections between them. The surface detail of the original 1-million-vertex scan is baked into normal and AO textures.

The wallpaper pattern takes only the shapes from an 1880 wallpaper (Cooper Hewitt, CC0). The ground is matte and the pattern shines like satin. The varnish on the paintings does not catch reflections within the normal viewing range of about 30° to either side, and only glints faintly from an angle.

### Camera movement

A camera sliding at constant speed looks artificial, so the movement is modeled on a person walking. Between works it accelerates and slows down, and your gaze turns to the next work before your body does. The speed (±8%), sideways offset from the path (±25 cm) and how far ahead the gaze leads (±15%) vary a little each time.

When stepping up to a work, you shift your weight onto one foot before stepping out. Within each step the head rises and falls like an inverted pendulum, and after stopping you pause about a second before leaning in. The head keeps looking at the center of the painting, so the sway barely shows on screen. After stepping in, you look up only about 3°, and the painting stays centered on screen.

## <img src="./docs/icons/gauge.svg" width="24" height="24" alt="" /> Loading and rendering cost

### Loading

Per-painting and per-wall values used to be written into the shaders as constants, so any difference in values produced a separate shader. After switching to uniforms, the pipeline count dropped from 107 to 70, back when the Mona Lisa was the only moving-eye work. With three works it is now 73.

Everything is compiled ahead of time behind the loading screen, including objects outside the view. This removed a stall of about 0.2 s when a picture frame first came into view.

Images are decoded with `createImageBitmap` before being sent to the GPU (WebGPU only). Before, the browser decoded them on the spot at upload time, blocking the main thread. In a production build, the time the main thread was blocked went from 0.8–1.3 s to 0.5–0.6 s, and the stutter right after the room appeared went away.

The Mona Lisa first appears as a still image, and its eye layers are loaded in the background and swapped in. The other two paintings' layers are then loaded one at a time. The data loaded before the room appears went from 19.4 MB to 9.4 MB (my PC, production build).

When I opened the live site for the first time in a private window, the room took 8.3 s to appear on an iPhone SE (2nd generation) and 4.6 s on a PC (2026-12-12, measured with `?perf`). On the iPhone it still took 8.6 s with everything served from cache, so most of the remaining time is processing on the device, not the network.

### Face tracking

Calling MediaPipe on the main thread blocked rendering until each result came back, halving the frame rate. Inference now runs in a Web Worker (CPU), and the next frame is not sent until the previous inference finishes.

| Where inference runs | fps | Dropped frames |
|---|---|---|
| Main thread (GPU, 30 per second) | 31 | 62% |
| Web Worker | 59–60 | 1–3% |

Measured for 10 s each on a PC with WebGPU and `?fakecam`. In the Worker, results only arrive about 11–19 times a second, so the gaps are filled by predicting from the direction and speed the face was moving. The lag behind face movement went from 185 ms to 110 ms.

### Rendering cost

There is only one shadow-casting spotlight, and it moves to the work being viewed. The other works compute the same light inside their materials. Changing the number of lights recompiles every material, so the count is fixed and only the intensities change. Likewise, only the work being viewed and the one being approached move their eyes. If frames start dropping while walking, the render resolution (DPR) is lowered, and it is restored gradually once you stop.

## <img src="./docs/icons/wrench.svg" width="24" height="24" alt="" /> Technology choices

The biggest decision was to use the position of the viewer's face, not where they are looking. For a painting to look back at you, it needs to know where your face is. It does not need to know where on the screen you are looking. Webcam-based gaze estimation (WebGazer.js and similar) needs a calibration step where you stare at points on the screen to get usable accuracy. Asking for calibration before viewing does not fit the experience, so I did not use it.

| Technology | Used for | Why |
|---|---|---|
| ![MediaPipe](https://img.shields.io/badge/MediaPipe-Face_Landmarker-0097A7?logo=mediapipe&logoColor=white) | Face detection | Gives a rough distance to the screen as well as the face position, without calibration. Its 478 points include the irises, and the iris diameter (nearly constant across people, about 11.7 mm) gives the distance. The nose-tip offset and the iris position within each eye give a rough read on whether you looked away. Inference stays in the browser, so no video leaves the device |
| ![three.js](https://img.shields.io/badge/three.js-r187-000000?logo=threedotjs&logoColor=white)<br>![WebGPU](https://img.shields.io/badge/WebGPU-TSL-005A9C?logo=webgpu&logoColor=white)<br>![WebGL](https://img.shields.io/badge/WebGL-2-990000?logo=webgl&logoColor=white) | Rendering and shaders | There are about ten custom shaders (eye compositing, gold leaf, wallpaper and more). Written once with `WebGPURenderer` and TSL (three.js's shading language), they also run on WebGL2 on devices without WebGPU, so nothing has to be written twice in WGSL and GLSL |
| ![React](https://img.shields.io/badge/React-19-20232A?logo=react&logoColor=61DAFB)<br>![React Three Fiber](https://img.shields.io/badge/React_Three_Fiber-9-20232A?logo=react&logoColor=white) | UI and the 3D scene | Walls and frames are components written the same way as the loading screen and buttons. Things loaded later sit in their own `Suspense` and are placed once ready, so they do not hold up the first screen |
| ![zustand](https://img.shields.io/badge/zustand-5-453F39) | State such as input and the current work | The face position changes every frame, and keeping it in React state would re-render every frame. `getState()` reads it without a re-render. The tracking code, which runs outside React, can write to it too, and the 2D UI and 3D scene share the same state |
| ![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white) | Everything | TSL shaders are written in TypeScript as well, so per-painting settings stay typed all the way into the shaders |
| ![Next.js](https://img.shields.io/badge/Next.js-16-000000?logo=nextdotjs&logoColor=white)<br>![Vercel](https://img.shields.io/badge/Vercel-000000?logo=vercel&logoColor=white) | App framework and hosting | Chosen because the project started as a public service that turned uploaded photos into oil paintings. It no longer uses any server features and Vite would do, but Vercel creates a preview URL on every push, which made testing on real phones easy |
| ![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-4-06B6D4?logo=tailwindcss&logoColor=white) | UI styling | The UI is little more than the loading screen, the entry dialog, the edge arrows and the bottom-left buttons. That is not enough to justify separate CSS files, and class names in place are quicker |
| ![Python](https://img.shields.io/badge/Python-3776AB?logo=python&logoColor=white)<br>![Pillow](https://img.shields.io/badge/Pillow-3776AB)<br>![NumPy](https://img.shields.io/badge/NumPy-013243?logo=numpy&logoColor=white)<br>![SciPy](https://img.shields.io/badge/SciPy-8CAAE6?logo=scipy&logoColor=white) | Preparing assets such as the eye layers and the wallpaper pattern | The Laplace equation that fills in the whites of the eyes is solved with SciPy's sparse solver, and blurring and region extraction come from `scipy.ndimage`. This is heavy, so it runs once ahead of time instead of in the browser, and only the results go in `public/` |
| ![Blender](https://img.shields.io/badge/Blender-4.5-E87D0D?logo=blender&logoColor=white) | Assembling the frames and wall lights | Each painting size needs the frame rebuilt: copying the four sides, stretching the leaf sections and baking normals and AO. Blender runs all of that headless from a Python script, so adding a painting does not mean repeating it by hand |
| ![Bun](https://img.shields.io/badge/Bun-1.4-000000?logo=bun&logoColor=white) | Dependencies and scripts | Used because installs are fast. Nothing about the work itself depends on it |
| ![Biome](https://img.shields.io/badge/Biome-2-60A5FA?logo=biome&logoColor=white) | Linting and formatting | Next.js 16 dropped `next lint`, so a linter has to be added separately. Biome does the job of ESLint plus Prettier in one tool |

Because the MediaPipe wasm comes from a CDN rather than the repository, camera mode does not work offline and the site falls back to mouse or touch. Swapping nodes in a three.js material does not trigger a recompile on its own, so the materials are rebuilt instead.

## <img src="./docs/icons/folder-tree.svg" width="24" height="24" alt="" /> Code layout

| Path | Role |
|---|---|
| [`components/canvas/Scene.tsx`](components/canvas/Scene.tsx) | Renderer setup and the whole scene |
| [`components/canvas/ReadyProbe.tsx`](components/canvas/ReadyProbe.tsx) | Ahead-of-time compilation and the ready check |
| [`components/canvas/GalleryRoom.tsx`](components/canvas/GalleryRoom.tsx), [`lib/galleryRoom.ts`](lib/galleryRoom.ts) | Room shape and hanging positions |
| [`components/canvas/Painting.tsx`](components/canvas/Painting.tsx), [`shaders/eyePainting.ts`](shaders/eyePainting.ts) | Paintings with moving eyes |
| [`data/paintings/`](data/paintings/) | Per-painting eye positions and movement amounts |
| [`lib/gaze/gazeEngine.ts`](lib/gaze/gazeEngine.ts) | Gaze and blink behavior |
| [`lib/tracking/`](lib/tracking/) | Face tracking (Worker, filtering, input switching) |
| [`components/canvas/TourCamera.tsx`](components/canvas/TourCamera.tsx), [`lib/tour/`](lib/tour/) | Walking between works |
| [`components/canvas/StandingViewer.tsx`](components/canvas/StandingViewer.tsx), [`lib/tour/approach.ts`](lib/tour/approach.ts) | The view in front of a work and stepping closer |
| [`shaders/`](shaders/) | Materials for frames, wallpaper, floor, varnish and more |
| [`components/canvas/Effects.tsx`](components/canvas/Effects.tsx) | Depth of field, bloom, anti-aliasing |
| [`tools/`](tools/) | Asset-building scripts (Python, Blender) |

## <img src="./docs/icons/terminal.svg" width="24" height="24" alt="" /> Running it locally

You need [Bun](https://bun.sh) 1.4 or later and a browser with WebGPU or WebGL2. An internet connection is required to load the MediaPipe wasm.

```bash
bun install
bun run dev
```

Open http://localhost:3000. Browsers only allow camera access over HTTPS or on localhost, so to try it on a phone, use the HTTPS dev server.

```bash
bun run dev:lan
```

The certificate is self-signed, so you will need to accept the warning on the phone. For a production build:

```bash
bun run build
bun run start
```

Load times differ a lot between the dev server and a production build. Measure with a production build and keep the tab in the foreground. In a background tab or window, the browser throttles rendering and the times stretch several-fold.

URL parameters for testing:

| Parameter | Effect |
|---|---|
| `?perf` | Shows fps, render resolution and a loading breakdown (seconds for assets, compilation and warm-up, data loaded, pipeline count) at the top right |
| `?debug` | Shows the tuning panel (leva) and where your gaze lands on the screen |
| `?webgl` | Renders with WebGL2 instead of WebGPU |
| `?fakecam` | When you choose camera mode, feeds a Mona Lisa face moving left and right to the model instead of the camera |
| `?stop=kiritan` | Starts in front of the given work (`mona-lisa`, `girl-with-a-pearl-earring`, `kiritan`; `kiritan` is the kiryuin0121 painting) |
| `?gaze=x,y` | Fixes the paintings' gaze (`-1` to `1`, or `painted` for the painted position) |

The scripts in `tools/` build assets from source images in `assets-src/`, which is not in Git. You cannot rebuild the assets from this repository alone, but all the assets the site needs are already in `public/`.

## <img src="./docs/icons/scale.svg" width="24" height="24" alt="" /> Asset rights and license

The source code is under the [MIT License](LICENSE). The bundled assets are not covered by the MIT License and follow their own licenses. Sources are listed in [`docs/credits.md`](docs/credits.md) (in Japanese).

- Paintings (Mona Lisa, Girl with a Pearl Earring, and the other works in the room): public-domain images from Wikimedia Commons, resized and processed
- Frame: "Antique Picture Frame, Green Man" by MattMakesSwords - Scans, [Sketchfab](https://sketchfab.com/3d-models/antique-picture-frame-green-man-3f8304e7a4094fd1b67f5db678edeefc), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Duplicated into a four-sided frame, stretched, simplified and given new materials. The credit is also shown on the loading screen
- Floor, wall lights, spare frame (Fancy Picture Frame 02), paper texture, wallpaper pattern: CC0 from Poly Haven, ambientCG and Cooper Hewitt
- Music: Promenade from Mussorgsky's Pictures at an Exhibition (Musopen recording, public domain)
- Face landmark model `face_landmarker.task`: MediaPipe (Google), Apache License 2.0
- Heading icons (`docs/icons/`): [Lucide](https://lucide.dev), ISC License

The kiryuin0121 painting (in `public/paintings/kiritan/`, `public/paintings/gallery/kiritan.webp`, `app/icon.png`, `app/apple-icon.png` and `docs/images/thumbnail.png`) was made with Canva's image generation and then edited. It is included only to be shown in this work. No other use is permitted, including reposting, redistribution, modification or use for machine learning.

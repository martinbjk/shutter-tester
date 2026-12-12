# Shutter Tester

Web app that measures a film camera's real shutter speeds from a slow-motion video
(made for Moto g75, 240 fps slow motion, Chrome on Android).

Everything runs in the browser. No video is uploaded. No build step: plain HTML + JavaScript.

## Files
- `index.html` – page and layout
- `app.js` – reads the video frame by frame, shows results
- `analysis.js` – the measurement maths
- `manifest.webmanifest`, `icon.svg` – "Add to home screen" support

## How it measures
The phone films the open film gate while the shutter fires. Every video frame collects light.
Open time = (sum of extra light over all frames of one firing) ÷ (brightness of a fully open frame) × frame time.
The fully open brightness comes from a slow speed (reference clip, 1/30 s or longer), so fast speeds
shorter than one video frame can still be measured.

## Deploy on Vercel
Import the GitHub repo in Vercel, Framework Preset "Other", no build command, Deploy.

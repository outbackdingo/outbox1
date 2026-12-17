# Orangepost site graphics

The static site serves the built assets. These tools are only needed to change the drawings or record another clip. No account or running Worker is involved.

## Rebuild

Use Node 22+, FFmpeg with libx264, Chrome, and local checkouts of [Anatomy](https://skills.wheresryan.sh/anatomy) and [Stageshow](https://benji.org/stageshow). The press uses Anatomy revision `1482e8469b0a9e0d8cc18ea2740a01423d29ae80`. Install Stageshow's dependencies in its directory. Set `ANATOMY` and `STAGESHOW` to the respective roots if outside `~/.agents/skills`. For Chromium, set `CHROME_PATH` to the executable.

From the project root, use a fresh directory for each take.

```sh
node graphics/build.mjs press
take=$(mktemp -d)
node graphics/build.mjs schedule "$take/index.html"
node graphics/render.mjs "$take/index.html" "$take"
ffmpeg -y -framerate 30 -start_number 12 -i "$take/%03d.png" -c:v libx264 -pix_fmt yuv420p -crf 15 -movflags +faststart -an site/assets/schedule.mp4
cp "$take/012.png" site/assets/schedule.png
```

## Review

- The press uses the Anatomy projection for the card and die. The card moves at the sent event, takes ink at 700 ms and arrives at 1.4 seconds. The line check found zero floating ends out of 32. Check the resting position, contact, final position and replay on the actual API example.
- The Stageshow Share example informed the cursor timing. The broadcast composer supplies the actual presets. The 7.9-second walkthrough selects Tomorrow 9am, reviews a sample audience, then confirms the schedule. It starts on frame 12 after the entrance so the poster matches playback.
- Stageshow's layout gate returned “rehearsal passed” at 480 and 390 pixels. The real-time film scan reported sampling gaps and flagged label swaps, quick-action padding and the end of the take. The export uses the kit's virtual clock at 30 fps. Reviewed both contact sheets and the rendered start, review and confirmation states. The cursor lands near the edges to keep labels readable.
- Checked the landing page in Chromium at 320, 390, 681, 820, 1024 and 1440 pixels with reduced motion. Checked playback, pause, replay and the moving press at 390 and 1440 pixels. Safari and physical devices were not tested.

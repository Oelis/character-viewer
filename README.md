# Character Viewer

A static website for browsing 3D characters from different games and playing their animations.
It runs entirely in the browser (three.js, bundled in `vendor/`), so it can be hosted on GitHub Pages
with no build step.

- **Gallery** (`#/`): every character, grouped by game, with search and game filters.
- **Viewer** (`#/c/<game>/<character>`): animation list, play/pause, timeline, frame stepping, speed,
  loop, skeleton/grid/wireframe. **Copy link** shares the character *and* the current animation.
- **Import** (`#/import`): drop an `.fbx` or `.glb` with its textures, fill in the game and name, and it
  converts everything into one compact `.glb` with a thumbnail.

## Adding a character

1. Start the local server (needs Python 3):

   ```
   python tools/serve.py
   ```

   It opens http://127.0.0.1:8000/.
2. Open **Import** and drop the model and its textures, for example `Nightcrawler.fbx` plus its `.png` files.
3. Fill in **Game** and **Character name**, pick the default animation and click **Use current view** for
   the thumbnail.
4. Click **Save to site**. This writes `characters/<game>/<character>/` and updates `characters.json`.
5. Commit and push. The GitHub Action publishes the site.

On the hosted site, **Save to site** is disabled because it's read-only. **Download .zip** produces the same
folder: unzip it into the repository root and push.

### Folder layout

```
characters/
  my-game/
    nightcrawler/
      character.json
      model.glb
      thumbnail.webp
```

`character.json`:

```json
{
  "name": "Nightcrawler",
  "game": "My Game",
  "model": "model.glb",
  "thumbnail": "thumbnail.webp",
  "defaultAnimation": "Anim_Nightcrawler_Idle",
  "animations": [],
  "notes": "optional text shown under the name"
}
```

- `model` can also be an `.fbx`. Put its textures in the same folder; they're found by file name.
- `animations` is an optional list of extra `.fbx`/`.glb` files in the folder whose clips are added to the
  model's own clips (for example Mixamo animation-only files).

`characters.json` is generated, so don't edit it by hand. Run `python tools/build_catalog.py` (the server and the
GitHub Action both do this automatically).

## Publishing on GitHub Pages

1. Create a repository on GitHub and push this folder to its `main` branch.
2. In the repository, go to **Settings → Pages → Build and deployment** and set **Source** to **GitHub Actions**.
3. Every push to `main` rebuilds `characters.json` and deploys the site. The URL is shown in the Actions run
   and in Settings → Pages, usually `https://<user>.github.io/<repo>/`.

### Size limits

- GitHub rejects files over **100 MB** and warns above 50 MB. A published Pages site may be at most **1 GB**.
- Prefer `.glb` exported by the Import page: it's binary, textures are embedded and animation tracks are
  reduced. That's much smaller than an ASCII FBX.
- Large files can go in Git LFS (`git lfs track "*.glb"`). The workflow checks out LFS files, but LFS
  bandwidth on free accounts is limited.

### Content you don't own

Models ripped from commercial games belong to their publishers. A public GitHub repository and Pages site
redistributes them to anyone, which can lead to DMCA takedowns. Keep such content in a private
repository (Pages on private repos needs a paid GitHub plan), or only view it locally with
`tools/serve.py`.

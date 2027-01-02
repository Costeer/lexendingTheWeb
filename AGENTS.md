# Working on this repo

Run `npm ci` first, and `npx playwright install chromium` once per machine.

## Which tests to run

| You changed | Run | Takes |
| --- | --- | --- |
| Anything | `npm test` and `npm run check` | 1.5 min |
| Popup, Settings or About | `npm run test:ui:container` | 30 s |
| `src/content.js`, `src/rules.js`, `src/protection.js`, `src/repair.js`, `src/adaptive-layout.js` or `src/shadow-discovery.js` | `npm run test:performance:quick` | 30 s |
| Page behaviour, storage or manifests | `npm run package`, then `npm run test:browser -- firefox` and `-- chrome` | 20 s each |
| Page behaviour, before handing it over | `npm run test:performance` | 4 to 20 min |

While you work, run one file: `node --test test/popup.test.js`.

## Traps

- **Screenshots:** only `npm run test:ui:container` gives valid results. It needs
  Docker and uses the image CI uses. Plain `npm run test:ui` fails many screenshots on
  other machines because their fonts and system differ. If a visual change is intended, run
  `npm run test:ui:update` (same container) and look at the changed images before you
  commit them. Both pass arguments on, for example `-- -g popup`.
- **Old builds:** before you debug an installed extension, open Settings → About and
  compare its version and source fingerprint with the build you just made:
  `cat dist/chrome/build-identity.json`. If they differ, reload the extension in the
  browser's extension manager and reopen its pages.
- **Browser checks:** T3's preview can't open local pages or install the extension.
  `npm run test:browser` does both, using the ZIPs in `dist/releases`, so run
  `npm run package` after every change. Without a display, use
  `MOZ_HEADLESS=1` for Firefox and `xvfb-run -a` for Chrome (on NixOS:
  `nix shell nixpkgs#xvfb-run -c xvfb-run -a npm run test:browser -- chrome`).
- **Performance:** both commands compare the working tree with `HEAD`. For committed
  changes, add `-- --base origin/main`. The quick one works on a busy machine but only
  counts work and never judges timings. The full one needs an idle machine and prints
  `NOT RELIABLE` when it wasn't; run it again then. Don't raise a limit to get a pass.
- **What the extension costs a page:** `npm run test:overhead -- --base REF` runs the
  built extensions of both versions in Chromium and compares them with a browser that
  has none. It takes 3 minutes, or 6 with `--settings '{"layoutRepair":true}'`; narrow it
  with `--only scroll,theme`. Trust `own` for small differences, because `added` is no more
  exact than the `noise` next to it.
- **`src/font.js` is generated.** After changing the Latin font file, run
  `node scripts/embed-font.mjs`.
- **`npm run build` and `npm run package` delete `dist/`**, including test reports.
  Copy a report you want to keep first.

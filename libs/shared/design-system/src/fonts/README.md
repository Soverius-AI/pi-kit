# Theme fonts

## Inter

The standard themes use Inter 4.1 for UI and prose. The unmodified variable WOFF2
files `web/InterVariable.woff2` and `web/InterVariable-Italic.woff2` from the
official release archive are bundled as `inter-variable.woff2` and
`inter-variable-italic.woff2`:

- https://github.com/rsms/inter/releases/download/v4.1/Inter-4.1.zip

Inter is distributed under the SIL Open Font License 1.1; `Inter-OFL.txt` is the
`LICENSE.txt` from the same archive.

## IBM Plex Mono

The standard themes use IBM Plex Mono for code, in weights 400 and 500. The Latin,
Latin Extended and box-drawing (`symbols2`) subsets are bundled, so the desktop app,
pi-kit Cloud and the mobile app make no request to Google Fonts. Other scripts fall
back to the system monospace font.

The unmodified WOFF2 subsets were fetched from the files Google Fonts serves for
`https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500` (version `v23`);
each `@font-face` in `../fonts.css` keeps Google's `unicode-range` for its subset:

| Local file                          | Weight | Subset         |
| ----------------------------------- | ------ | -------------- |
| `ibm-plex-mono-400-latin.woff2`     | 400    | Latin          |
| `ibm-plex-mono-400-latin-ext.woff2` | 400    | Latin Extended |
| `ibm-plex-mono-400-symbols2.woff2`  | 400    | Box drawing    |
| `ibm-plex-mono-500-latin.woff2`     | 500    | Latin          |
| `ibm-plex-mono-500-latin-ext.woff2` | 500    | Latin Extended |
| `ibm-plex-mono-500-symbols2.woff2`  | 500    | Box drawing    |

IBM Plex is distributed under the SIL Open Font License 1.1; `IBMPlexMono-OFL.txt`
is the `LICENSE.txt` from https://github.com/IBM/plex.

## CopilotKit-inspired skin

The CopilotKit-inspired theme uses Plus Jakarta Sans (UI/prose, weights 200–800)
and Spline Sans Mono (code, weights 400–700). Both are bundled locally so this
theme does not require a network connection. The standard themes retain their fonts.

Unmodified variable WOFF2 files were obtained from CopilotKit's public website:

- Plus Jakarta Sans: https://www.copilotkit.ai/_next/static/media/cbd3c16fb126b740-s.p.woff2
- Spline Sans Mono: https://www.copilotkit.ai/_next/static/media/9f73a3ab7cc397fe-s.p.woff2

Both fonts are distributed under the SIL Open Font License 1.1; the accompanying
license files were obtained from the upstream Google Fonts directories:

- https://github.com/google/fonts/tree/main/ofl/plusjakartasans
- https://github.com/google/fonts/tree/main/ofl/splinesansmono

## Omarchy-inspired skin

`pi-omarchy` follows the approved Last Horizon mono-first mock. JetBrains Mono is
used for all UI, prose, user messages and code (normal and italic, variable weights
100–800). Both theme font tokens use the same monospace stack, with no separate prose
family. These theme-scoped fonts do not replace the standard themes' fonts. Four
Latin and Latin Extended subsets are bundled locally and use `font-display: swap`,
so this skin needs no external font request. Its `@font-face` declarations live in
`../omarchy.css` alongside the palette and skin rules; the font binaries and licenses
remain here with the other bundled fonts.

The following unmodified variable WOFF2 assets were fetched from
`https://de.omarchy.org/_astro/` (the identifiers are the website's asset hashes):

| Local file                              | Upstream asset identifier                        |
| --------------------------------------- | ------------------------------------------------ |
| `jetbrains-mono-latin.woff2`            | JetBrains Mono normal Latin, `B9CIFXIH`          |
| `jetbrains-mono-latin-ext.woff2`        | JetBrains Mono normal Latin Extended, `DBQx-q_a` |
| `jetbrains-mono-latin-italic.woff2`     | JetBrains Mono italic Latin, `B2M6KQje`          |
| `jetbrains-mono-latin-ext-italic.woff2` | JetBrains Mono italic Latin Extended, `BrDczivE` |

JetBrains Mono is distributed under SIL Open Font License 1.1. The accompanying
`JetBrainsMono-OFL.txt` was obtained from upstream Google Fonts:

- https://raw.githubusercontent.com/google/fonts/main/ofl/jetbrainsmono/OFL.txt

The Last Horizon palette uses warm near-black surfaces and a dusty rose primary,
not the Omarchy website's Tokyo Night/green palette. It changes paint and typography,
not component geometry.

These are brand-inspired pi-kit themes, not official or endorsed brand products.

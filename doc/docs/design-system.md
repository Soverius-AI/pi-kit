# pi-kit design system

The shared tokens, styles and UI primitives live in `libs/shared/design-system`
([ADR-0008](adr/0008-design-system-lib.md)); feature libraries compose them into the application.
This guide describes those implementations and the conventions they share. The source files remain the reference for exact styling and behavior.

## Who it is for and what it has to do

A developer who keeps this window open next to an editor for hours, reading streamed answers,
code, diffs and command output, and steering a coding agent. The job is long-form legibility and
calm: the content changes constantly, so the chrome must not. The one thing the app has that a
chat app does not is the session tree; that is the signature element, everything else stays quiet.

## Tokens

### Color

Two standard themes, plus named skins and desktop theme integration. Low-chroma neutral surfaces so syntax colours, diffs and generated UI stay
readable; a single amber accent that marks the active path, the current run and the primary action.
The dark theme uses neutral greys with no blue cast, the way VS Code
Dark Modern and Claude Code do: the window sits at `#141414` (below VS Code's sidebar), panels lift to `#1F1F1F` (VS Code's editor), hairlines at
`#3F3F3F` (its input border) read at a glance; text uses a light foreground and a separate muted token; amber, blue,
green and red distinguish interactive and semantic states on near-black.

| Role            | Dark `pi-dark` | Light `pi-light` | Used for                                   |
| --------------- | -------------- | ---------------- | ------------------------------------------ |
| base-100        | `#1F1F1F`      | `#FFFFFF`        | panels, bubbles, menus                     |
| base-200        | `#141414`      | `#F2F3F5`        | window background, composer well           |
| base-300        | `#3F3F3F`      | `#E1E3E8`        | hairlines, rails                           |
| base-content    | `#EDEDED`      | `#1D2026`        | text                                       |
| content-muted   | `#A3A3A3`      | `#6B707A`        | meta, timestamps, hints                    |
| sunken          | `#0F0F0F`      | `#1D2026`        | terminal and code output (always dark)     |
| primary (amber) | `#E9B44C`      | `#8E6512`        | active path, running state, primary button |
| info (branch)   | `#4DAAFC`      | `#2E63B8`        | forks, labels, links                       |
| success         | `#73C991`      | `#2F7D4B`        | done, added lines                          |
| warning         | `#E2A93B`      | `#A3610D`        | approvals, compaction                      |
| error           | `#F85149`      | `#B5362E`        | failures, removed lines, abort             |

Each theme is a daisyUI theme, so daisyUI components inherit it. The standard themes remain
`pi-dark` and `pi-light`. Appearance also offers three brand-inspired skins:

- `pi-soverius`: dark navy surfaces, blue primary/selection states, orange secondary/accent,
  system sans-serif and monospace fonts.
- `pi-copilotkit`: light lavender surfaces, purple interactive states, Plus Jakarta Sans UI/prose
  and Spline Sans Mono code. The transcript has soft green/cyan radial gradients; the header
  has a subtle lilac gradient. Font files are self-hosted with SIL OFL licenses.
- `pi-omarchy`: the **Last Horizon** mono-first skin: warm near-black `#0c0b0c`
  window, `#171416` panels, `#090809` chrome/sunken surfaces, dusty rose `#b59790`
  primary, `#fafcfb` text and `#a9a5a6` muted text. Shared `base-300` stays dark at
  `#3a3234` so hover fills preserve text contrast; the theme-only `--pk-omarchy-border`
  supplies stronger `#584e51` frame/component outlines without changing border geometry.
  Info and secondary are warm `#cbb6b1`, success is sage `#a9c28a`, warning `#d5b382`
  and error `#ed9ba4`; filled actions use `#0c0e10` ink. Primary hover brightens the rose,
  while disabled buttons keep an opaque neutral fill and readable dimmed icons, even over
  coloured parents. All text, including prose and user messages, uses JetBrains Mono.
  Four local normal/italic Latin/Latin Extended WOFF2 subsets are self-hosted under SIL OFL.
  This is an unendorsed Omarchy-inspired pi-kit skin, not an official Omarchy product;
  its palette is Last Horizon, not the website's Tokyo Night palette.

These skins change color, background paint, and font families (plus the scoped motion and decorative field below). They retain the same content markup,
spacing, sizes, weights, corners, borders, and layout. Omarchy alone mounts one non-interactive, aria-hidden canvas behind the main grid area
on empty/new-thread screens. It is removed once a conversation starts, not just hidden; it is an absolute grid item, never an extra layout track or content wrapper.
Shared theme roles and geometry are defined in `tokens.css`; Omarchy's palette, font faces, styling, motion and backdrop placement are concentrated in
`libs/shared/design-system/src/omarchy.css`. Its canvas component, pure painter and regression tests live together in `src/lib/omarchy/`;
the shell only supplies the empty-state condition and modal suspension. Shade with opacity rather than introducing component-specific colors. `ThemeStore.isDark()`
classifies skins for native chrome, sidebar switching, and embedded MCP apps. System follows
the OS using the standard dark/light themes; the quick toggle switches to the opposite standard
theme. Named skins are selected in Settings → Appearance and persist like the standard themes.
The theme picker uses the standard select, keeping all six options inside the existing 320px control column.

**The Omarchy desktop's theme.** In the desktop app on an [Omarchy](https://omarchy.org) desktop, System is the
desktop's own theme (`pi-desktop`, applied but never saved or offered in the picker) and changes with it, live.
It is not the `pi-omarchy` skin above, which is one fixed palette on every desktop and keeps its font, motion
and pixel field to itself. Nothing is installed on the Omarchy side: the app reads
`~/.local/state/omarchy/current/theme/colors.toml` and watches that `current` folder, which
`omarchy theme set` rewrites on every switch (`apps/desktop/src/omarchy-theme.ts`). The palette becomes
the roles above and reaches the page as tokens on `<html>`'s style, so no component knows about it:

| Role                        | Omarchy colour                                                    |
| --------------------------- | ----------------------------------------------------------------- |
| base-100                    | `background`                                                      |
| base-200                    | `dark_background`                                                 |
| base-300                    | `background` with 20 % `foreground`                               |
| base-content                | `foreground`                                                      |
| content-muted               | `foreground` faded towards `background`, kept at 4.5:1 or better  |
| sunken, and its text        | `darker_background`, `foreground` (light in a light theme)        |
| primary, accent             | `accent`                                                          |
| secondary                   | `magenta`                                                         |
| info, success, warning, error | `blue`, `green`, `yellow`, `red`                                |
| text on a filled control    | the palette's end with the most contrast on the fill; black or white if neither reaches 4.5:1        |

The terminal and ANSI-coloured tool output take the theme's sixteen terminal colours (`--pk-ansi-0`…`15`);
the other themes leave those unset and fall back to the roles. `data-scheme` on `<html>` is `dark` or
`light` for every theme: a rule that depends on the scheme reads it, never a theme's name. Fonts,
geometry and the brand mark stay pi-kit's. The saved choice stays `system`, so a browser or a paired
phone, which have no Omarchy palette, follow their own OS.

### Type

The standard themes use **Inter** for UI and prose, **IBM Plex Mono** for code, paths,
commands and anything the user might copy. These families are token defaults, not a restriction on the named skins: Omarchy uses mono throughout. Inter 4 is bundled as two variable files (upright and italic, weights 100–900, with the optical-size axis the browser applies by itself, so 12px text gets more open spacing than a heading). Text keeps the platform's own smoothing: `-webkit-font-smoothing: antialiased` thins every stroke and makes small text soft on a 1x screen, so it is not set. IBM Plex Mono is imported from Google Fonts in `fonts.css`; the Inter, CopilotKit and Omarchy font files are bundled.

| Step  | Size / line | Weight   | Use                                                            |
| ----- | ----------- | -------- | -------------------------------------------------------------- |
| xs    | 12 / 16     | 400      | timestamps, hints                                              |
| sm    | 13 / 18     | 400, 500 | lists, menus, tool rows, meta                                  |
| base  | 14 / 22     | 400      | UI default                                                     |
| prose | 15 / 24     | 400      | transcript text; fills the chat column with fixed side gutters |
| lg    | 17 / 24     | 500      | panel titles                                                   |
| xl    | 22 / 28     | 500      | dialog titles, empty states                                    |

Code blocks: mono 13 / 20. Sentence case everywhere; no all-caps labels; no letter-spacing tricks.

### Space

4px base. Allowed steps: 4, 8, 12, 16, 24, 32, 48. Rules of thumb:

- Panel padding 16; dense lists 12 horizontal, 8 vertical; menus 4 around items.
- Header rows are 48 tall with content vertically centred; status bar 28.
- The chat column and the side panel are inset 8 from the top and right window edges (`--pk-inset`); the sidebar and the status bar are not inset.
- Transcript: 32 between turns, 12 between blocks inside a turn, gutter 24 (16 under 768px).
- Nothing is spaced by eye: pick a step.

### Shape and depth

Radius encodes hierarchy: sheets 12 (`--pk-radius-sheet`: the chat column and the side panel), cards and bubbles 10, fields and buttons 8,
pills and avatars full. Under 768px the sheets are edge to edge with no radius. One shadow, used only for floating things (menus, popovers, drawers on
small screens), the `--pk-shadow` token: `0 12px 32px rgb(0 0 0 / .6)` dark, `0 8px 24px rgb(20 24 32 / .12)` light.
Resting surfaces are separated by background steps, never by shadows: the window is the **desk** (`--pk-desk`, the theme's base-200) and the
sidebar and the status bar are drawn straight on it, with no fill of their own and no rule between them and the rest. The chat column and the side
panel are **sheets** (`--pk-sheet`, the theme's base-100) with one hairline around them (`--pk-hair`, 9 % of the text colour). The header, the
crumbs, the transcript and the composer share the chat sheet and have no rules between them.

Lines come in two strengths, both a share of the text colour so they work on any surface: a **hairline** (`--pk-hair`, 9 %) separates rows and
sections, an **outline** (`--pk-outline`, 14 %) draws the edge of a card, a well or a quote bar. Solid base-300 is not used for either any more in
the shell, Settings, dialogs, the panels, the review view, onboarding or rooms. Floating surfaces (menus, pickers, popovers, the usage popover) are
`--pk-raised`: the sheet colour in a light theme, and the sheet lifted by 7 % of the text colour in a dark one, so a menu is never the same colour
as the sheet under it.

Components written for the old surfaces keep working because `layout.css` swaps the two base colours inside `.pk-threads` and `.pk-main`: there
`--color-base-100` is the desk and `--color-base-200` is the sheet, so a base-100 card is a desk-coloured well on the white sheet and a base-200
thread row is a sheet-coloured card on the desk. Menus, pickers and popovers inside those two regions swap back, so they stay base-100. The side
panel, dialogs, the palette and Settings are outside the swap. New rules for the sidebar or the chat column must be written with that in mind.

## Controls

One size per context, and everything in a row shares it:

| Where                                           | Height | Shape                                                                                                                                                               |
| ----------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Toolbars, headers, dialog footers               | 32px   | pills for grouped icon buttons and for chips, a 32px square button for send ↑ and stop ■, 32px ghost targets for close and the context meter |
| Dense lists (threads, files, graph rows, menus) | 28px   | rectangular 6–8px radius, no pills                                                                                                                                  |
| Inline in text (tags, labels, storage chips)    | 16px   | pill                                                                                                                                                                |

- Icon buttons are 32px, never bare glyphs: three or more related ones share one pill
  container (base-200, 2px padding); a single one is a round ghost target.
- A chip is a pill (base-200, hover base-300) with text and a 14px chevron icon when it opens a
  menu. Chevrons, carets and arrows are always icons from the icon set at 14px (chips) or
  16px (buttons); never text glyphs like ▾ or ↓.
- The send / stop button is a 32px square with radius 10, the context meter and close targets
  32px ghost targets, the same height as the pills beside them, so every control in a row has one
  visible height. The context meter is an 18px pie in a 1.5-unit ring; the send icon is 16px.
- Controls in one row align on one baseline with 4px gaps (8px between groups); a row never
  mixes heights, and a control never truncates its label while a lower-priority control in the
  same row could collapse into a chip or an icon first.

### Icons

- **Room around an icon.** An icon button is 28px with an 18px icon, so 5px on every side, with an 8px radius and the 6 % tint on hover (`.pk-ic`
  in the sidebar, the square buttons of a panel bar); 32px in the header and 22px with a 16px icon inside a thread row are the two other sizes.
  Icons are Lucide's, drawn on a 24px grid with a 2px line, so below 14px their detail runs together and the line blurs: no icon is smaller than
  14px (a glyph on an avatar badge excepted), an icon beside text is 16px, one alone in a button 18px, and a dialog's close X 20px, because
  Lucide's X fills only the middle half of its box. Chevrons stay at 14 to 16px. A close button is always the `close` icon, never a ✕ character. An icon
  beside a label has 6px to it in a dense row and 8px elsewhere. A group of icon buttons is a segmented control (`pk-segmented` with `iconsOnly`): a flat
  track in the 6 % tint, no border and no inner shadow, and the chosen item as a full-height tile.
- **One drawing rule.** Icons follow [Lucide](https://lucide.dev)'s geometry: a **24px grid**, a **2px stroke**, **round caps and round joins**, no fill.
  Most files in `src/icons` are Lucide drawings under pi-kit's own names (the mapping and the ISC licence are in `src/icons/README.md` and
  `LICENSE-lucide.txt`); a template names `sidebar`, never `panel-left`. Thirteen are pi-kit's own on the same grid and stroke: the **identity glyphs**
  (`env-*`, square caps and mitred joins on purpose), the **stop** and **square** marks (a 12-unit rounded square, because Lucide's fills the box), and the
  **effort flask** (`flask` with `flask-bowl`, Lucide's conical flask without its liquid line and the same outline filled, two masks that must line up).
  A new icon is taken from Lucide first; one drawn by hand keeps the grid, the stroke and the caps.
- There is no inline SVG in the templates. Every icon is a file in `libs/shared/design-system/src/icons/<name>.svg` (one per icon, black on transparent,
  the `viewBox` and strokes of the rule above); `pnpm run build:icons` turns the folder into `icons.css` (one `--pk-icon-<name>` data URI each) and
  `lib/icon-names.ts` (the `PkIconName` type), and `pnpm run check` fails when either is stale.
- `<pk-icon name="close" />` paints `currentColor` through the icon as a CSS mask: `color` tints it like text, so hover, state and theme colours need no
  extra rules, and the page loads no icon files (the data URIs fit the `img-src 'self' data:` policy). It is 16px; a context sizes it with
  `.ctx .pk-icon { width; height }` or `size="14"`. It is hidden from assistive technology unless it has a `label`, which makes it an image with that name.
- An icon in two colours is two masks on one element (the effort flask: `::before` and `::after`), never an SVG. A mark that arrives as data, such as a
  connector's logo from the catalog, becomes a mask with `pkIconMask(paths, style)`.
- Charts and gauges drawn from data (the run and context rings, the session graph's rows, the brand logo's facets) are graphics, not icons, and stay SVG.

## Layout

```
┌────────────┬───────────────────────────────┬─────────────────┐
│  sidebar   │          transcript           │   side panel    │
│   320      │  fluid, fixed side gutters    │   400           │
│ projects   │  full-width content           │  tree / files / │
│ + threads  │                               │  changes /      │
│ status     ├───────────────────────────────┤  terminal / …   │
│            │  composer (same gutters)      │                 │
├────────────┴───────────────────────────────┴─────────────────┤
│ status bar 28                                                 │
└───────────────────────────────────────────────────────────────┘
```

The sidebar and the status bar sit on the desk; the transcript column with its composer is one sheet and the side panel is another (see "Shape and depth").

There is exactly one left column. The sidebar owns the project list (every known folder as a group with its
threads), "Add project…", the thread search and the provider/MCP status with the settings button; nothing else
lists threads or opens settings.
The side panel is opened by one segmented control in the header (Tree, Files, Changes,
Terminal, Agents, Artifacts; `pk-panel-switcher` in `apps/renderer`). When the header's available content width is 720px or less, the icons
collapse into a single ellipsis button with a popup listing each panel, its active state and
availability. This follows the chat column's width as either side column is resized. Panel contents load
when first opened, keeping their rendering code out of the initial application bundle. Review mode ([ADR-0012](adr/0012-panels-review-settings-and-trust.md)) swaps the
transcript for a diff and the composer for the comment tray; the columns stay the same.

The sidebar can be collapsed and resized on a wide window (≥ 1024): the header's leading 32px ghost
square (a panel icon, "Hide sidebar (⌘B)" / "Show sidebar (⌘B)"), the same button at the right end of the sidebar's footer and the `toggle-sidebar` shortcut (⌘B by
default, Settings › Keybindings) collapse it to the **rail** (a 48px column of project tiles, see "Sidebar") and bring it back; a 6px separator over its right border drags
its width between 220 and 480 (320 by default; a double-click resets it, ←/→ step 16px; the rail has none). The line shows in
primary on hover, focus and while dragging. Both are view preferences (`ViewPrefs.sidebarCollapsed`,
`sidebarWidth`), saved like the text sizes. Below 1024 neither control exists and there is no rail: ☰ and ⌘B open the drawer, which always holds the full sidebar.

Breakpoints and what collapses, in order:

| Width     | Sidebar                        | Side panel                 | Composer                      |
| --------- | ------------------------------ | -------------------------- | ----------------------------- |
| ≥ 1440    | open, or collapsed by ⌘B       | open when toggled          | full width, 24px side gutters |
| 1024–1439 | open, or collapsed by ⌘B       | overlays as a right drawer | full width, 24px side gutters |
| 768–1023  | drawer behind ☰ in the header | right drawer               | full width, 24px side gutters |
| < 768     | drawer, status bar hidden      | full-screen sheet          | full width, sticky bottom     |

Alignment: everything is left-aligned on the 4px grid. The transcript, the composer, the new-thread page and a room sit in one
centred reading column (`--pk-measure`, 760px); when the chat column is narrower they fill it with fixed horizontal gutters: 24px, or 16px below 768px. Right-aligned items are only
trailing actions and meta in a row. The transcript, the new-thread heading and the composer share the same left edge.

## Components

Shared primitives and feature views use daisyUI classes and the shared tokens; specialized renderers include CopilotKit, xterm.js and sandboxed generated UI.

- **Sidebar** ([ADR-0015](adr/0015-projects-and-thread-state.md)) projects are the structure; nothing in it hides behind a hover except the extra row actions. From the top:
  the 48 bar with the **search field** at the full width left of the "+" (a 32px field with the 6 % tint and no border until it has focus, with a 14px magnifier, the filter icon button inside it at the right; `⌘⇧K` focuses it, because ⌘K is the palette's; while Rooms (preview) is on, a **Rooms / Threads switch** (`pk-segmented` with `iconsOnly` and `size="sm"`, `room` and `code` icons) sits before the field, which narrows to fit; with no rooms, Rooms mode shows a welcome (`pk-empty-state` with `[art]`: `.pk-rooms-hero`, a 48px gradient tile with the room icon inside a dashed orbit of three 10px dots in info, primary and success that turns once every 28s and stands still under reduced motion), then **Start a room** and three numbered steps (`.pk-rooms-steps`); Rooms mode lists **room rows** (`.pk-room-row`: a 28px info-tinted tile with the room icon, the title at 500, then "repository · host" in 11px muted), searches room titles, hides the filter, the quick-actions strip and the new-thread menu (its `+` starts a room from the selected thread), and replaces the environment switch with the muted note "Rooms span all paired environments" (`.pk-rooms-note`); Needs you stays in both modes, and an inactive Threads item carries a warning dot (`attention` on a `pk-segmented` option, named in its accessible label);
  the filter menu holds Show archived, hidden projects and Attendant activity) and the primary `+` join (see "New-thread choice"); the static "Projects" title and the folder icon are gone. Under the bar the
  **quick-actions strip** for the current project (the open thread's, else the one picked last): a project switcher (22px tile, the name at 500, the branch in 11px mono, a chevron; its menu lists the projects and opens the one
  chosen like ⌘1…9 does) and five 26px icon buttons with a 16px icon, 1px apart, each with a `pkTip` that carries the shortcut: **New worktree thread** (⌘⇧N), **Terminal in this project**, **Open in editor** (the desktop app only: in a browser the button is dimmed
  and its tip says "Desktop only"), **Working tree changes** (a primary 14px count badge, absent at 0) and **Project settings** (Settings › Projects, with the project's folder in the request for its own page). Then the scrolling list: the
  **Needs you** strip, the project groups, and **Add a project…** as a ghost row at the bottom (36px, the folder-plus icon, 13px muted). The footer has the backend dot and label, the MCP count, then 24px ghost icon buttons at the right: the **theme switch**
  (a sun while the theme is dark, a moon while it is light; a click flips between the two, "System" stays a choice in Settings › Appearance), Settings behind a gear — never a sun, so the two cannot be mistaken for each other — and, on a wide window, the collapse button (the panel icon).
- **Needs you** a strip at the top of the list that exists only while some thread waits on the person: a 10px-radius block tinted with 9 % warning, a 32px header ("Needs you", the warning colour at 12/500, "2 threads" muted at the right), then one item per waiting thread
  of any visible project, **newest first, with every waiting thread actionable** in the scrolling list. An item: the thread's title (13/18, a button: it opens the thread), the project name (11px muted, right), and under them the question's first words (12px muted, two lines at most) followed by the **answers as 20px
  pill chips**: for a `confirm` dialog **Allow** and **Deny**, for a `select` its options (the first three, then **Open**), for an `input` or `editor` dialog and for a question in prose the attendant's suggested answer when there is one and **Open** otherwise. The attendant's suggestion comes first; the first chip
  is filled with primary when it is the suggestion or Allow, the others are outlined. A chip answers the dialog through the same AG-UI resume the approval block uses, **without opening the thread** (and marks the attendant's suggestion accepted); "Open" opens the thread scrolled to its question. Items slide in and out in 160ms (motion off under
  `prefers-reduced-motion`).
- **Rail** what a collapsed sidebar is on a wide window: a 48px column on the desk with a 32px "+" (new thread) in the text colour, a 32px warning-tinted tile with the count of threads that need you (absent at 0; a click opens the sidebar on the strip), then, under a hairline, one 32px tile for each of the first six visible projects in the sidebar's order, plus the current project and any with a running or waiting thread when they come later (a 24px colour-keyed letter tile; an 11 % tint for the current project; an 8px dot at its top right while a thread of it waits (warning) or runs (primary), a tooltip "name · 2 running, 1 waiting for you"; a click opens the sidebar scrolled to that project, unfolded), a "+N" tile for the projects left out (a click opens the sidebar) and, at the bottom, Settings and the expand button. The resize edge is hidden on the rail. Below 1024px there is no rail: the drawer is the full sidebar.
- **New-thread choice** ([ADR-0020](adr/0020-worktrees-and-coordination.md)) the `+` is the left half of a 32px split button (a join of two primary squares: `+` and a 14px SVG chevron). The `+` still starts a thread in the project's folder (⌘N);
  the chevron opens a 288px menu with two rows, each a 13px title over a 12px muted sentence: **In this folder** ("Works in _name_ itself. ⌘N") and **In a new worktree** ("Its own branch and folder, cut from _main_,
  merged back when done."; disabled with "This project is not a git repository." when it is not one). The project menu has the same second row as "New thread in a worktree", and `/worktree new` does it from the composer.
  The choice is a menu, not a dialog, because there is nothing to type: the branch and the folder are named from the thread, and Settings › Projects holds where, from what and the setup command.
- **Project band** a **full-width band**, 40px (34px in compact density), in the sidebar's own colour (opaque, so rows scroll under it while it is sticky; hover and focus add a 6 % tint), that bleeds past the list's 8px padding: a 16px chevron (turns a quarter when folded), a 22px **letter tile** (two letters at 10/600: the initials of the name's first two words, or the first two characters of a one-word name; drawn in the tile's colour on an 18 % tint of it, not as a solid fill; the colour comes from a hash of the
  name, one of the theme's primary, info, success, secondary or a neutral, never anything outside the tokens, so a project keeps its colour), the name at 600, the branch in 11px mono with the branch glyph (truncates first; not shown while folded), and at the right the counts of running (primary tint) and waiting (warning tint) threads as 20px
  pills (a click on the waiting one opens the first question) and the ⋯ project menu, always visible. Hover or focus also shows a 26px "New thread in _name_" button before it. It is **sticky** (`position: sticky` inside the project's section, `top: -8px`
  because of the list's padding): it stays at the top of the list while its threads scroll and the next band pushes it out. **Folded**, the band keeps **mini tags** ("2 running", "1 waiting", 18px, 10px text) and, as before, the strongest other state (the context gauge, an error or aborted glyph) so a thread that needs you is visible without opening the group; nothing else
  stands beside the name and ⋯. Groups reorder by drag (a 2px info-colour line marks the drop place; the menu has Move up and Move down for the keyboard), fold, and hide (hidden projects are listed in the filter menu). 14px of air separates the projects.
- **Worktree badge** ([ADR-0020](adr/0020-worktrees-and-coordination.md); an icon since) the 13px branch glyph in `--pk-muted`, the first mark after the state on the thread row's status line;
  its tooltip names the branch, the base and the folder. A thread whose worktree is gone has none. The thread menu of such a row gains **Sync with _base_…** and **Merge back…**.
- **Changes pill** (`pk-changes-pill`) what the open thread changed, in the header before the panel switcher while the chat shows: a 28px pill (base-100, a base-300 hairline, muted; hover brightens the hairline and the text) with the 14px branch glyph and `+added −removed` in mono, tabular figures, success and error tinted. It counts the Changes panel's current source and is absent with nothing changed, in review mode and on a learning thread. Its tooltip, also the accessible name, is the review header's line after "Review changes:" ("Review changes: 3 files, +12 −4, from this thread"); pressing it opens review mode.
- **Outcome badge** ([ADR-0028](adr/0028-learning-from-finished-threads.md)) how a thread ended, a muted 16px glyph button (`pk-outcome`, a 14px stroke glyph in `--pk-muted`, no fill, a round base-300 hover) on the thread row's status line, after the state and the worktree mark and before the chips and the time:
  a merge glyph for `merged`, a commit dot (a ring on a line) for `committed`, a pull-request glyph for `pr`. It is not a colour signal: nothing about an outcome is urgent, so no amber, no edge bar and no unread dot. The tooltip says what and when ("Merged into main as a1b2c3d, 2 h ago",
  "Committed as a1b2c3d, 12 min ago", "Pull request opened for a1b2c3d, just now") and is the accessible name. The same badge ends the breadcrumb strip (the `crumbEnd` slot, visible on phones too). Pressing it opens the **context menu** under the badge ("Show the outcome", and for a pull request
  "Open the pull request"); pressing the badge never opens the row's thread, the menu item does.
- **Run ring** (`pk-run-ring`, CSS `.pk-run-ring`) the small gauge that says "running" without a word: a 16px track in the current colour, the context arc filled to `percent` when the context size is known (warning from 70 %, error from 90 %), and while `running` a dot that orbits the ring with a slow pulse of the whole (the running-state motion; still under reduced motion). The sidebar's running rows and the Agents panel's running agents show it, and the sidebar's context gauges (a thread's, a collapsed project's, 13px beside the percentage) are the same ring at rest; `label` is its accessible name ("Running, context 73% full"), and without one the ring is decorative, the element around it carrying the name.
- **Agent card** ([ADR-0033](adr/0033-durable-background-agents.md) §8; `.pk-agent-card` in the Agents panel) one background agent at work, a 12px-radius card with 12px padding. **Head**: a 32px tile with the agent's initials (`.pk-agent-tile`: primary-tinted while it works, warning-tinted while it needs you), the name (14/600, one line with an ellipsis, the whole name as tooltip) over its role (12.5px muted, up to two lines), the running time at the right (12px, tabular, live while it runs) and the icon actions (eye opens the transcript, square stops; each with a tooltip and an accessible name). **Now** (`.pk-agent-now`, a tinted 8px-radius line): the run ring with the context fill and "Running" with the tool in mono (one line, ellipsis) while it generates or runs a tool, else a muted dot and the state in words. A question replaces that line with a warning-tinted block (`.pk-agent-ask`): the state ("Waiting for you"), the question (paths and URLs wrap anywhere), the forwarding note, the choices as full-width numbered buttons (or a field with Answer or Override) and a quiet Dismiss at the right; the card gets a warning edge. A held agent gets the same block with why it waits and "Discard and resume" or "Resume". **Tags**: the permission as an icon with its word (eye read-only, pencil edit in info, worktree isolated in warning) and the model's short name in mono (provider and quantisation left out, the full id as tooltip). **Numbers**: turns, tokens "12.3k in · 1.2k out", spend and, when pi knows the window, "N% context" at the right over a 4px context bar; the last answer ("answered by main agent: …") with Override follows. **History** (`.pk-agent-past`) is one row per finished agent with no card: a filled state dot (green check done, red X failed, grey square stopped, the words as tooltip and accessible name), the name over the first line of its report (or its role), the time and spend at the right, eye and trash on hover or focus (always on touch). Opening a row shows its tags, turns and tokens and the whole report under a hairline rule. The open view puts the agent in the panel's bar (back, tile, name over role, Stop, close) and above the transcript (`.pk-agent-context`, scrolls at 55% of the panel): the Now line, a three-column grid of facts with uppercase 11px labels (running time, turns, spend; tokens over two columns and permission; the pi-durable runtime with its tooltip and the full model id over two columns, with an ellipsis and the id as tooltip), the brief as a card clamped to three lines with Show all, and the tools the permission allows as mono chips. Below is the thread composer's well and field (`copilot-chat-view-input-container` of `chat/feature-composer` on the agent's own store, through the `AGENT_INPUT_VIEW` token): the Deliver chip, shown only while the agent works, says whether a message is a follow-up or a steer; the round button sends. A done agent keeps its composer (a message puts it back to work); a stopped or failed one has none. The transcript there is the thread's at the panel's density (`.pk-agent-transcript`): 12px between turns, 8px inside one, 14/20 prose, the person's messages as slim base-200 bubbles, no turn captions.
- **Context inspector** (the Session panel's third view, "Context"; CSS `.pk-context`; also "Inspect the context" in the context ring's popover) what the model sees right now, piece by piece: a head line with the model's own count against the window and the estimate ("48.2k of 200k tokens in context (estimate 46.9k)"), a progress bar, and one folded line per kind (system prompt sections, tool definitions, compaction summaries, skills in messages, your messages, model text, model thinking, tool calls, tool results, extension notes) with the count, a share bar and the tokens; opening a kind lists its pieces largest first, each a `<details>` with its label, turn, source and tokens, and the text (up to 4,000 characters, in a 320px scroll box) under it. The estimates are pi's own (characters over four, an image as 4,800 characters), so they agree with when pi compacts.
- **Lightbox** (`pk-lightbox`, `PkLightboxService`, CSS `.pk-lightbox`) the one image preview of the window, mounted once in the shell: `open({ src, caption })` from wherever an image is drawn small (a sent message's images, the composer's attachment queue; the small image is a `.pk-thumb` button with a zoom-in cursor), and the overlay shows it at the size the window allows over a dimmed backdrop, the caption under it in 12px, a round close button at the top right. Esc, a click beside the image and the button close it, and the element that opened it gets the focus back; the fade is 140ms and off under reduced motion.
- **Shimmer** (`pk-shimmer`, CSS `.pk-shimmer`) grey bars of staggered widths that sweep while a page's data is on its way, in place of the content (Settings while pi's settings load); `rows` bars, `title` makes the first a short taller one; a `status` region named "Loading…", still under reduced motion. Prefer it to a spinner wherever the shape of what comes is known.
- **Skill draft card** ([ADR-0028](adr/0028-learning-from-finished-threads.md) §2; `pk-skill-draft-card`) appears at the source thread's tail when a draft is available. It uses an info-tinted row, a sparkle icon, the skill name in mono, an optional verification note, **Read** and **Dismiss**. It is information, not an approval interrupt. Read opens the persistent **Learn chat** for that source; Dismiss hides the card without deciding the draft, which remains accessible from the thread menu.
- **Verification box** ([ADR-0028](adr/0028-learning-from-finished-threads.md) §3; on the Learn page, between the Verify first switch and "Where it comes from"; `data-testid=verification`, `data-state` and `data-result`) the report of replaying the skill from the thread's base commit, in the `.pk-wf .box` frame. The head row has the label "Verification", a state chip (`.chip` tones: **Pass** `ok`, **Partial** `warn`, **Failed** `err`, **Verifying** and **Stopped** `off`, **Could not verify** `err`; an extra `warn` chip "Edited since" when the text changed after the report) and, right-aligned, **Stop** (xs ghost) while it runs or **Verify now** / **Verify again** (xs) otherwise. _Before and between runs_: the thread's first prompt in a 12px mono textarea (the person may edit it) and a 12px hint that names the base commit, the model, the number of files it is compared with and the checks it runs again; a draft that cannot be replayed shows "Cannot be verified now: _reason_" instead. _Running_: a `loading-spinner` and the phase in words ("Making a scratch worktree at the base commit…", "The thread is running with the skill pinned…", "Comparing what it did with the outcome…", "Running the thread's checks again…") and a hint that the thread "Verify: _name_" is in the sidebar. _Done_: the summary sentence with the numbers (14px), a daisyUI `progress progress-primary` bar with "91 % of the changed lines match", the files (up to 12 rows, then "and N more": mono path, a status chip `identical` / `reproduced` `ok`, `differs` / `not in the outcome` `warn`, `not touched` `err`, and "92 %, 5 of 6 hunks" muted), the checks (mono command, `passed` / `failed (exit 1)` / `not run` chip, "passed in the thread" muted) and warnings in 12px `--color-warning`. _Stopped_ and _error_ are one sentence (error in `text-error`). Below 768px the file and check rows drop their last column under the path. The footer's primary button follows the box: **Verify first** (switch on, no report for this text), **Verifying…** (disabled), **Verify again** (stopped, failed to run, or edited since), **Approve**; a hint beside it ("Cannot verify first, so Approve goes ahead without a report.", the reason is in the box) says so when the draft cannot be replayed.
- **Skill chip on a row** the attendant's `learn` suggestion on the status line, the same pill as its label suggestion (`pk-schip info`, an outlined info pill, 18px on the status line): "Skill “add-a-migration”, drafted". Clicking it opens the learning workspace (it is read, not applied); the thread menu's "Dismiss “…”" drops the chip without deciding the draft. The thread menu also gains one entry, by the draft's state: **Learn a skill from this thread** (disabled, with the reason as tooltip, for a thread without messages), **Read the skill draft**, **Reopen the skill draft**; an approved draft shows nothing there. The outcome badge's menu gets the same entry after "Show the outcome", behind a hairline.
- **Learn page** ([ADR-0028](adr/0028-learning-from-finished-threads.md) §2) is the main-column view of a persistent learning chat associated with the source thread, not a modal over that thread. The shell embeds `pk-skill-review-dialog` from `libs/threads/feature-learn` with `[embedded]="true"`: there is no backdrop, modal role, floating window or bottom sheet. The page fills the available area and its close/back control returns to the source chat. Opening the learning chat again restores the review or attaches to its existing draft request.
  - **Working** shows progress or the drafting error. **Consent**, when required, names the model and explains what is sent, with Cancel and Send and draft.
  - **Review** shows the Name field, the editable `SKILL.md` including frontmatter and `x-pi-kit` provenance, validation problems, project/user scope choices, Verify first, the verification report and provenance. The name edits the text's `name:` line. Decided drafts are read-only. Pending drafts offer Discard and the primary verification/approval action; discarded drafts can be reopened. Verification does not itself approve the draft: the person approves after reading the result.
  - **Editing an approved skill** from Settings still uses this component as a workflow dialog, not as the embedded Learn page. Its name is read-only; Cancel and Save replace the draft decisions, and verification requires saved text.
- **Learned skill record** ([ADR-0028](adr/0028-learning-from-finished-threads.md) §4; `pk-learned-skill` in `libs/settings/feature-advanced`, CSS `.pk-learned`) a skill that was learned from a thread carries its record in Settings › Extensions and skills, in a block directly under the skill's row (no card of its own: it is part of the row above, indented to the row's 16px padding, 12px under the last line, and the next row's hairline follows it). Lines, top to bottom: **the record** (12/16, `--pk-muted`, `data-testid=learned-record`): "Learned from _Add six notes_ · verified Oct 17, pass · used 4 times, merged after 3 · last used 2 h ago", the thread's title in the text colour at weight 500, the facts separated by a middle dot; a fact says what it does not know ("not verified", "not used yet", "used once, none merged after", "verified Oct 17, pass (edited since)", "a thread that was deleted" for the title); **the flag** (`learned-flag`, 12/16 in `--color-warning` with a 14px triangle glyph, only when it applies, never a fill): "Its last three threads ended without a commit, merge or pull request. Edit it, verify it again, or retire it." or the failed-verification sentence; **the run** while Re-verify works (a `loading-spinner-xs`, the phase in words as in the verification box, a ghost xs **Stop**); a refusal in 12px `--color-error`; and **the actions**, three `btn-xs`: **Re-verify**, **Edit** and a ghost **Retire**, each in a `pkTip` wrapper `span` (a disabled button keeps its reason: "It is being verified now"; all three are off while a replay runs or when the file is gone). **Retire** asks first, in place of the actions: a base-200 box (8px radius, 1px base-300 border, max 560 wide) with "Retire _name_? pi stops loading it. Its folder moves to `.pi/skills/.retired/name/` (`skills/.retired/name/ in pi's folder` for a user skill); nothing is deleted and Restore brings it back." and **Cancel** (ghost) / **Retire** (primary, xs). **Edit** closes Settings and opens the review dialog in its edit mode: the title is "Edit the skill", the name is read-only, the editor is writable, the footer is **Cancel** and **Save** (primary; off until the text changed and passes the same checks as Approve), **Verify again** works on the saved text and says "Save your edit first" otherwise, and the hint under the editor says the `x-pi-kit` block is stamped again when you save. **Retired** (`pk-learned-retired`, `.pk-retired`) is a `.pk-group` after the three resource groups, only while a skill is retired: its header is one button (a 16px chevron that turns a quarter, "Retired", the purpose line, `aria-expanded`) and an `off` count chip; collapsed by default. Opened, it has a `.row` per skill (name, an `off` chip "retired 3 d ago", "Learned from …" as the hint) and **Restore** (`btn-sm`, in a `pkTip` span) in the control column. Below 768px the actions wrap under the record and the retired rows stack as every `.row` does.
- **Outcome badge, second line and menu** while the `@pi-kit/meat-proxy` package is installed and has scored the thread, the badge's tooltip (and accessible name) gets a second line, the score's sentence, never a bare number: "62 % steered: 14 of 23 hunks, 9 by the first prompt, 3 by review comments, 2 by hand"
  (when the outcome moved on since the hunks were labelled it ends "(the outcome has changed since; score it again)"). The badge itself does not change: no number on the glyph, no colour. Its menu gets, behind a hairline, the sentence as a disabled item and **Score this thread again**; a thread not scored yet gets **Score this thread**.
  Without the package the state carries no score: one-line tooltip, the menu is "Show the outcome" (and the learn entry) alone.
- **Thread row** flat on the sidebar, with no fill of its own: **inset 12px** under the band, **6px apart** (2px in compact density), radius 8, 7px above and below its text, no left bar and no separators; hover is the 6 % tint (`--pk-tint`), the open thread is a 14 % primary tint (still no edge bar). In the **Detailed** density a row has up to three
  lines (7px vertical and 8px right padding, 10px left): the **title** (13/18 at 500, 600 when open or unread, one line; in compact density 400 and 500) with the time and the actions at its right; the **summary line** (12/16 muted, one line), the first that exists of the attendant's summary, the question a waiting thread asks as a warning-outlined pill (clicking it opens the thread scrolled to the approval)
  followed by an info-outlined pill with the attendant's suggested answer when there is one ("Allow, suggested"; clicking it is the user answering with that choice, the attendant never answers by itself), the first line of pi's last answer (`ThreadSummary.lastLine`: short, redacted, from the thread index), else "N messages" / "No messages yet"; and the **status line** (11px,
  16px high, 18px with a chip): the state in words and colour, then small marks, then the chips. An idle thread does not say _Idle_: its state is left out, and with no mark or chip
  the row has no status line at all and is two lines high. The reflow is CSS on the unchanged markup (`.f` is `display: contents` and the row is a wrapping flex line), so
  keyboard focus still reaches the chips before the actions. The state is the strongest of: _Waiting for you_ (warning, a question-mark glyph), _The last run failed_ (error), _N % context_ from 90 % (error, a ring), _Running_ (primary, a spinner), _Aborted_ (muted, a square),
  _N % context_ from 70 % (warning, a ring), _Done, unread_ (a primary dot), else _Idle_ (muted). The thread you are looking at has no news. The marks, in order: a context ring with its percentage when the state is something else and the context is over 70 %, the **worktree** icon, the **outcome badge** (`pk-outcome-badge`), the muted `cli` mark (the session was changed in the pi command line); each has a
  tooltip. Then the attendant's label chip and learn chip. On the title line the time ("now", "12m", "2h", "Tue", "3 Oct") is replaced on hover or focus by the actions and is followed by **⋯**, which is always visible (muted); **pin** and **archive** (22px icon buttons with tooltips; archive opens the same confirm when the thread has a worktree) join it on hover and focus. The inline rename, the thread menu, `aria-current` and the archived row's 60 % opacity are as before.
  Section headers ("Pinned", "Today", ...) appear inside a group only when it holds more than eight threads. **Compact** density ("Thread list: Compact" in Settings › Appearance, the same stored value as the old "Compact") shows the title and the time on one 28px line with the state as a small glyph before the time (and the `cli` mark); the summary line, the words and the other marks go.
- **Turn** user: base-100 block, radius 10, 12/16 padding, no avatar: the block is the marker.
  Assistant: no bubble, plain prose in the measure, no mark. The caption ("Turn 8, 12:52",
  "branched here") is hidden until the turn is hovered or focused; nothing else repeats per turn.
  Thinking rows show "Thought for 8s" only (just "Thought" when no timing exists, as for a turn made in
  the CLI); token counts belong to the usage line and are off at rest. Step lines appear only when a run has more than one step.
- **Thinking trace** a disclosure row in the same grid as an activity row: dot, "Thinking",
  a live italic line that shows the newest sentence while streaming (the dot pulses), trailing
  elapsed time. When it finishes it collapses to "Thought for 8s" (no token count);
  expanding shows the full trace in a muted, scroll-capped block with a 2px left rule.
  Streaming thinking appears exactly where it happens in the turn, including between tool calls.
- **Activity list** tool calls are rows in one list with a 2px left rule in the gutter, not
  separate cards. A row is: status dot, tool name (500), target in mono, trailing stat. A running
  row adds a second line, the latest `tool_execution_update` in one sentence (progress, last
  output line, elapsed). Expanding a row reveals output (diff, terminal, file list) in a sunken
  block. A step line ("Step 2 of 3, 4 tool calls", thin progress, elapsed) heads each step when the run has
  more than one. Steps live inside the work group below rather than a separate earlier-tool-calls fold.
- **Work group** (`.pk-work` and `.pk-work-row`) everything a turn did before its answer, as one line: "Ran 7 tool calls"
  (a chevron, muted 13px; "Working · 3 tool calls so far" with a pulsing primary dot while the turn goes). It opens into a bordered,
  8px-radius stack of rows, one per thought, step or interim text, flush against each other with hairlines between: a status dot, the
  tool and what it was given in mono ("bash node --test"), or "3 tool calls · read, bash", or "Thought for 8s", the elapsed time at the
  right, a chevron. A row opens (a `details`) into its details: the activity rows with their output, or the thought's trace. While the
  turn works the group and its newest row are open; once the answer arrives the group folds to its one line, and whatever the person
  opens stays open. Like Claude Code's "Ran 7 commands". A collapsed row's tooltip is the whole command. A message from a background
  agent (its report, a question) is one such row on the user's side (`.pk-from-agent`): the agents glyph, "From agent tester" and how
  it starts; opening shows it whole.
- **Marker** full-width hairline with a centred short label (compaction, branch switch).
- **Approval** warning-tinted block in the activity list with two buttons; it is the only element
  allowed to use the warning fill at rest. It names the question, who asked (extension and tool) and, when the
  extension set a timeout, counts it down in a muted hint line that also lists the keys (⏎ allows, Esc denies;
  ↑ ↓ and a number pick; ⌘⏎ submits an editor). A select lists its options full width with the highlighted one in the
  warning fill; an input shows its validation message under the field; on phones the buttons go under the question.
- **Composer** a writing surface: a card in `--pk-raised` with a 14 % outline, radius 16 and a soft two-layer shadow (on focus the outline turns
  62 % primary, no halo), a textarea in 15/24 with 14 16 6 padding and a minimum of two lines (three on a new thread; phones keep their
  one-line pill), and one toolbar row (2 8 8 padding, 6px gaps) of 32px tiles, every control a tile like send: the 6 % tint at rest, 11 % on
  hover, radius 10, an 18px icon and no chevrons (on a phone the first row's tiles are 44px and the settings row's 40px): on the left ⊕ (18px; it holds the image picker, "Reference a file" and "Run a shell command", so the `@` and `!`
  buttons are hidden and typing `@` or `!` still works), the model chip (6px status dot, the model id in mono 12.5px in the text colour), the
  effort chip (the flask and the level in muted 13px; below a 560px card the flask alone) and the protection lock; then a "Deliver: Steer"
  chip while a run is active; flexible space; on the right the microphone, the **context meter** and send. The meter is an 18px pie in a thin
  ring, so it reads as an amount and never as a spinner: muted, warning from 70 %, error from 90 %, hidden while nothing is in the context;
  clicking it opens a popover with the fill, the compaction point, cost and tokens by model, and links to the usage dialog and "Compact
  now". Send is the one solid thing: a 32px square with radius 10 in the primary with the primary-content arrow, a 9 % tint with a muted arrow
  while there is nothing to send, and while a run is active a neutral square (the text colour with a raised ■), the primary being kept for go.
  The hint row under the well says what Send will do (one line with an ellipsis; two lines below a 560px card) and the shortcuts. The
  composer column is a size container (`composer`). Under 768px the toolbar is two rows: the tools with the ring and the send button beside
  the text, then the chips left-aligned; the usage popover fits the viewport.
  While dictating, the editor row is CopilotKit's waveform (its recorder in the input's
  transcribe mode, primary-coloured, the same 40px as one line of text so nothing moves); the
  words recognised so far and the state are in the hint row, the mic button turns red.
- **The flask** (first drawn as Lucide's brain) the effort control in the composer toolbar and header is an icon, slider and level: a 16px laboratory flask
  (`pk-flask`) whose primary-coloured liquid rises in the bowl by level, 0 / 15 / 30 / 50 / 65 / 80 / 100 % for off / minimal / low / medium / high / xhigh / max
  (two icon masks: `flask-bowl` filled by a gradient that stops at the level, under the `flask` outline). The stroke is muted for off, the text colour for minimal to medium, the primary from high, with a soft glow at max. The styling is `.pk-flask[data-level]` setting
  `--level` (0 to 1) and `color`, so a theme changes those rules, not the markup; the liquid moves in 220ms and not at all under reduced motion. The control is a 32px pill (flask, discrete slider, current level), with tooltip "Effort: high (⌘⇧E cycles)". The native range is labelled "Thinking effort" and exposes the level as `aria-valuetext`. Its steps come directly from the loaded model’s supported levels; a model without adjustable effort disables it and says why. Dragging previews the level and releasing saves it; keyboard arrows, Home and End also work. `/thinking` focuses this slider without opening model selection.
- **Model picker** (`pk-model-picker` hosting the stateless `pk-model-panel`) one popover for the composer's model chip (opens
  upward) and the header button (opens downward), `min(480px, 100vw − 32px)` wide, 10px radius, 120ms pop. From top to bottom: the list, which is the only part that scrolls
  (max 440px or 58vh); the **search field at the bottom** (autofocus, 32px, glob `*flash*` and fuzzy, the count "15
  models" at its right, the keys ↑↓ ⏎ as `kbd`, ⇧⏎ pins the highlighted model); the foot ("Applies to the next message. **Pin** a model to keep it here." and a link to Models and
  effort). Sections are banded rows (base-200, hairlines above and below, sticky): **Pinned** first (a 20px tile with the pin glyph in the primary, the hint "⌘⇧M cycles these · the
  pin on a row adds or removes it", "3 of 15" at the right; with nothing pinned it says ⌘⇧M cycles every model), then one section per provider in the order subscription, API key,
  environment, local: a 20px tile with the letters (a house for a local server), the name (13/600), the state chip (`subscription`, `API key`, `env`, `local`, green outline) and at
  the right the usage ("38 % of 5 h · 12 % of week" after a 56px × 3px bar, green and warning from 80 %; "credit $41.20" for a key) or the address of a local server. A provider with
  no usage source shows neither bar nor words. Rows are 40px minimum: the mono id, a 12px muted detail line (context and price, "subscription" or "free"; Pinned rows start with the
  provider), the badges (default in the primary, thinks, virtual) and the **pin** (a 24px ghost button around a 16px glyph, visible on hover and focus, amber when pinned; it toggles the
  pinned set and does not close the picker). The current model has the base-200 fill, the keyboard cursor a 1px primary outline. A pinned model is listed in Pinned only. Under 480px the
  plan name, the second usage window and the bar drop.
- **Skill chips** a skill or prompt template picked in the composer is a chip in the well's chip row, not text: a 24px pill (base-200, hover
  base-300) with `/skill:` (a prompt template: `/`) in muted mono, the name (500), a 10px scope badge with an info outline (`user`, `project` or a package name), a 16px
  round pin that appears on hover or focus (always on touch; filled and always shown while pinned) and a 16px round close with a 12px SVG cross; no amber, no edge bar.
  A pinned chip is dimmer (a hairline instead of the fill, muted name) because it rides along on the next messages. The row is one wrapping strip, 12px above and
  16px at the sides, 8px between: the skill chips, then CopilotKit's attachment queue (48px image thumbnails, 28px mono `@path` chips), all centred on one line. In
  the transcript the same pill is read-only (no pin, no close; a pin mark on a pinned one) above the sentence of the user's bubble, 8px over it.
- **Queue bar** docked onto the well as one unit while a run is active and something is
  queued (square joint, base-200 on base-100): a 32px header "Queued" with the count as a 16px pill tag, then the delivery rule ("steer goes
  after this turn, follow-up after the run") with Merge and Clear all on the right (Merge joins
  every queued message into one steer, in order, which Edit can then refine), then 36px rows with a fixed kind
  column (steer in amber, follow-up muted), the text on one line, and actions that appear on
  hover (Steer now for a follow-up, Edit = back into the composer and out of the queue) next to
  an always-visible Remove. Each row sits in an `.item`; its text is a button that opens the row's actions on phones. Gone when the queue is empty. On phones the header keeps "Queued",
  the count and the two links on one line (the delivery rule becomes a tooltip), and rows keep
  the kind, the text and Remove, with Steer now / Edit behind a tap on the row.
- **Command menu** popover above the composer, 480 wide, grouped list, one line per command:
  name in mono, description in sm, source badge trailing.
- **Session graph** git-log style rows: 36px two-line rows with a
  lane cell on the left at a 28px lane pitch (lane 0 amber 3px = active path, other lanes at
  30 % content colour, nodes 10px). Title line: turn number (muted), the first sentence of the
  user message, label pill. Sub line (12px muted): what the turn did, tool names in 500 weight,
  then tokens and model when they changed. Trailing: time; on hover or selection the time swaps
  for inline actions (Go here, Edit and branch, Fork, Label, More). Abandoned branches fold into
  one tinted group row ("Branch A, 2 turns, summarised", chevron to expand); expanded side turns
  keep the tint. Compaction is a 28px band across the lanes with a hairline and the warning
  square. Glyphs: circle; filled amber with glow = leaf; dashed = branch summary; dashed hollow =
  the ghost "next turn" row. Each turn node carries a thin ring whose arc is the share of the
  context window in use after that turn (muted, warning from 70 %, error from 90 %); the arc
  drops visibly after a compaction band, and the row's time tooltip gives the exact figure. A sticky foot shows "Turn 7 of 11 · main › fork at turn 6" and
  "Jump to current"; the panel header has a find box and the "Fold side branches" toggle. Past
  200 rows the list is windowed ([ADR-0014](adr/0014-files-decoration-and-graph-v2.md)). The find box filters the rows and marks the match, the fold choice is
  remembered per thread, hovering a turn tints it in the transcript and clicking one on the active path scrolls the
  transcript to it, and the selected-turn card is gone.
- **Breadcrumb strip** 28px row above the transcript listing fork points on the active path
  ("fork at turn 4" in the info colour, earlier ones folded into a count) and the current turn. In
  review mode it holds the file tabs instead. A thread in a worktree starts the strip with its **branch crumb** ([ADR-0020](adr/0020-worktrees-and-coordination.md)): the 12px branch glyph and the branch name in the text colour (not the info colour,
  which is for fork points), its tooltip the base and the folder.
- **Generated UI frame** ([ADR-0011](adr/0011-generative-ui-and-mcp.md)) a hairline box, radius 10, around A2UI surfaces and MCP Apps in
  the transcript: a 36px bar (status dot for MCP Apps, title in 500, a badge for a count, the tool in muted, and
  on the right in xs muted what it is: "Rendered from A2UI", "MCP app, sandboxed"), then the surface. The bar
  is the app's and says where the UI comes from; a surface can set its title and badge, never that label. For A2UI,
  the frame is the catalog's root `Card`, drawn inside CopilotKit's own A2UI renderer, and carries the turn's
  attributes like any other piece. The catalog's `Row`, `Column`, `Badge` and `Table` are daisyUI classes
  (`table table-sm`, `badge`), flush by default so a table and a hairline run edge to edge, `inset` pads a container
  12px; the other components are CopilotKit's, themed by `.pk-a2ui` through its `--a2ui-*` variables (the tokens as
  colours, no margins of their own, controls at the 32px height of `btn-sm` and `input-sm`, headings in the 500
  weight at 20/18/16px). A surface writes its data as an object (`updateDataModel` at `/` with `{ specs: [...] }`).
  MCP Apps draw on the base-200 page colour and receive the theme as MCP Apps style variables.
  The catalog and MCP renderer live in `libs/chat/feature-genui/src/lib/a2ui-catalog.ts` and `mcp-app.ts`; the shared frame is `libs/shared/design-system/src/lib/genui-frame.ts`.
  Open generative UI uses CopilotKit's renderer with the Websandbox loader in `libs/chat/feature-genui/src/lib/open-ui-sandbox.ts`, bootstrapped from the backend rather than `srcdoc`; it is not the A2UI catalog frame.
- **MCP servers** ([ADR-0011](adr/0011-generative-ui-and-mcp.md)) is a section of Settings, opened from the sidebar's MCP count, `/mcp` or `/connect`, not a separate server-status dialog. It lists configured catalog connectors and custom servers as `pk-item` rows with status in words, scope, tool count and exposure. Sign-in and error details expand within their row; Edit and More expose server actions. The header's **+** opens Add a server. The files view offers editing for the user and project `mcp.json` files. See **List pages** and **Server form**.
- **Diff viewer** ([ADR-0012](adr/0012-panels-review-settings-and-trust.md)) mono 13/20 in a base-100 box: header with path, origin and ±counts;
  rows of comment gutter (28), old and new line numbers (44 each, muted), code. Added and removed
  lines use the success/error tints at 14%; hunk headers use base-200. Hovering a row shows the
  amber `+` in the gutter; the rows a comment covers are tinted amber at 12% and its card sits
  directly under the last of them. A comment covers **one line or a range**: drag from one `+` to
  another, or click one and shift-click another, on the same side (old or new); the card's
  by-line says "Comment on lines 38–42" and the batch carries `line` and `endLine`. Long lines
  scroll the whole diff body horizontally, never one row at a time; on phones the old line-number
  column collapses and lines are clipped with an ellipsis.
- **Comment card** base-200, radius 8, sans 13/18, spanning the diff's visible width (sticky, so
  it stays in view when the rows scroll sideways; never indented to the code column): a by-line
  ("You, pending", "lines 38–42" for a range, with Edit/Delete), the text, or a textarea with
  "Cancel" and "Add to batch".
- **Comment tray** replaces the composer in review mode: count and file chips on the left,
  "Discard all" and the primary "Send N comments to pi" on the right.
- **Outcome source** ([ADR-0028](adr/0028-learning-from-finished-threads.md)) the third toggle of the Changes panel's source join, after "This thread" and "Working tree": "Outcome" (`btn-xs join-item`, same states). It is disabled, with a tooltip that says what gives a thread an outcome, until the thread has one. The file list and the diff
  are `git diff base..head` of the outcome in the thread's folder (the project's once its worktree is gone); the review header and the diff subtitle say "in the outcome, merged as a1b2c3d". Comments work on it like on any source; Revert file and Stage all are disabled (it is committed history).
- **Score meter** `pk-score-meter`, at the top of the Outcome view's main column while the thread is scored: a base-200 box, 10px radius, 1px base-300 border, 12px 16px padding. First line (14/20): **"62 % steered"** (600) and "38 % vibe" (muted), and "1 label corrected by you" (muted) when the person relabelled;
  then a 6px bar (a pill, base-300 track, the steered part in `--color-primary`: the primary tint is the person's, pi's own share stays the track), then the rest of the sentence (12/16 muted: "14 of 23 hunks, 9 by the first prompt, 3 by review comments, 2 by hand"). When the labels are out of date the sentence ends, in warning, "The outcome has changed since; score it again." It describes a thread; it is no grade, so there is no red/green and no scale of "good".
- **Hunk label** in the diff viewer's hunk row (the base-200 `@@` row), after the header: a pill (18px, `pk-hunk-mark`, 12/16) with the label word, then the trace in muted 12px (what the label traces to, in the model's or the rule's words), then a `select-xs` "Relabel…" at the row's right edge (`pk-hunk-rel`). Tints: **specified** primary, **corrected** info, **manual** success (14 % fill, text in the colour), **autonomous** the muted base-300 pill: steered is coloured, pi's own is not.
  A label the person set has a 1px outline in the pill's colour and the tooltip "You said specified (was autonomous): …"; its control also offers "Back to the model's label". Choosing a label sends it (`POST /api/threads/:id/score/relabel`) and the meter moves; the model is not called. On a phone the row wraps (the header, the pill and the trace on one line, the control under them). Without the package the row is the plain header.
- **Score histogram** `pk-score-histogram`, one per project in Settings › Projects and trust, in a **Steered or vibed** group (`.pk-group`, a row per project with its scored count as an `off` chip): ten columns (0–9 % ... 90–100 % steered) 72px high with 4px gaps, primary fill, 3px top radius, the tallest column the full height and an empty column a 2px base-300 rule so the scale stays readable;
  under it the axis ("0 % steered" ... "100 %"), the average in a sentence ("On average 62 % steered over 7 scored threads."), and the newest scored threads as a list (the number in 600 and tabular, the title muted and truncated, the sentence as its tooltip). No ranking, no target line. The group is not there while the package is not installed.
- **Diff viewer, split and compact** ([ADR-0012](adr/0012-panels-review-settings-and-trust.md)) split puts two halves in a row (old and new, each with its own gutter, number and
  code; removed lines pair with the added ones that replace them, the empty side is base-200). Before and After each occupy
  half the available review width, including for long lines. Their horizontal scroll offsets stay synchronized; one vertical
  scroll and shared row heights keep code, hunk headers and full-width comment cards aligned. `compact` is the variant inside a transcript row: no header, no gutter, no frame, line numbers only, capped at 320 high. On
  phones the diff is always unified.
- **Files panel** ([ADR-0012](adr/0012-panels-review-settings-and-trust.md)) the folder as a tree of 28px rows with 6px between their parts: a 16px twisty (the `chevron-right` icon at 14px, a quarter turn when open), the 16px type icon, the name (folders 500), an arrow button on hover that
  opens the file in the editor; children are indented 16px behind a hairline; the selected row has base-200 and the 3px amber inset.
  A filter field above searches the whole ignore-aware index; rows are draggable into the composer as `@path`. [ADR-0014](adr/0014-files-decoration-and-graph-v2.md) adds the
  decoration: a 16px icon by file type (`pk-file-icon`: folder, code, config, markdown, image, lock; tinted with tokens at 55–85 %), a
  16px git badge letter after the name in the Changes panel's tints (M warning, A and U success, D and C error, R info; the same
  size and radius as the Changes panel's), a 6px dot on folders with changes inside, a `π` in the amber accent for a file pi
  changed in this thread (apart from the badge), size and time in muted xs at 1440 and wider, ignored rows at half opacity
  behind a "Show ignored" toggle, a deleted file struck through. A right click or ⌘-click opens the **context menu**: a floating
  base-100 menu, radius 10, the shadow token, items 13/18 with 6/8 padding, hairline separators, destructive items in the error
  colour; it is the one floating surface of the panels (the session graph's "More" uses it too).
- **Lease chip and "Also working here"** ([ADR-0020](adr/0020-worktrees-and-coordination.md)) a file another thread edited in the last 30 minutes carries a 16px warning-tinted pill after the name (and after the `π`): a 12px pencil, "being edited by" and the other
  thread's title in 500, truncating the title first (under 480px the words "being edited by" drop and the pencil and title stay); its tooltip adds how long ago and that nothing stops you. Only files get one, never folders. Under the
  filter field a line of 16px pills names the other agents next to the thread ("Also working here": a running one in the primary tint, a waiting one in warning, **pi in a terminal** muted, an idle thread's title plain), and
  is absent when nobody is. In review mode the diff of a leased file is headed by a warning-tinted note (8px radius, a 14px pencil, one sentence); a file with unresolved conflicts gets an error-tinted note and a `conflict` badge in the Changes panel.
- **Worktree dialogs** ([ADR-0020](adr/0020-worktrees-and-coordination.md)) **Sync with _base_** and **Merge back into _base_** are the workflow dialog's frame (`.pk-wf`: 560 wide, a bottom sheet on phones, head with the round 32px close target, body, foot with the buttons
  at the right). A base-200 box first: the branch chip (info outline) and the base chip (muted) joined by a 14px SVG arrow, and one muted line, "2 commits ahead, 1 commit behind main; 3 files with uncommitted changes".
  Then the choices as **choice rows** (`.pk-choice`: a 1px base-300 outline, 8px radius, a 13/500 title over a 12px muted sentence; the selected one is the filled base-300, never an edge bar): Merge or Rebase for a sync; Merge into
  _base_ or Open a pull request for a merge back (the pull request row is disabled with the reason, "no remote" or "gh is not installed"). Merge back adds the commit message (a textarea, five rows, prefilled from the changed
  files, with a hint that says what it is for) and a checkbox "Remove the worktree afterwards" (on). Conflicts are an error-tinted box in the body: "1 file has conflicts", the files in 12px mono, one sentence, the primary
  **Review conflicts** (opens review mode on the working tree) and a ghost **Abort the merge**. After the action the footer's button becomes **Done** and the body ends with one line of result (success colour for a merge). Archive and
  Delete of a thread with a worktree show the same two choice rows, **Keep the worktree** (default) and **Remove the worktree**, with a warning sentence naming the uncommitted changes that would be lost.
- **Terminal panel** ([ADR-0012](adr/0012-panels-review-settings-and-trust.md)) xterm.js on the sunken colour (dark in both themes); the whole panel, bar included, is one sunken sheet with light text, 13px mono, ANSI colours from the tokens
  (error, success, warning, info, primary); the bar says which shell runs where and has Restart.
- **Settings dialog** ([ADR-0012](adr/0012-panels-review-settings-and-trust.md)) a modal 1040 × 720 (full screen under 768):
  a 56 header with the title, a search field, the "Saved" tick (success colour, a spinner while saving) and the close button;
  a 232 nav on base-200 with three headings (App, pi, Workspace), 32 rows with a 16px outline icon, a count or chip at the right
  and the selected row as a base-100 tile with a hairline at weight 500, no edge bar (a horizontal strip of tabs on phones); the page on the right with a
  22/28 title and a muted line, then **groups** (`.pk-group`: no box around the group; a header with a 14 title, a 12 muted purpose line and
  actions over a hairline, rows below with a hairline between them and no side padding). Page tabs (`.pk-tab-list`) are a flat track in the 6 % tint with the chosen tab as a base-100 tile. A **row** is the name with a small info-colour chip that says where the setting is stored (`pi settings.json`,
  `pi-kit database`, `project .pi/…`), the 12 muted description, and the control on the right (toggle, select, join of radios);
  it stacks on phones. Individual settings use their own rows: the attendant's schedule and its cost cap are one row per choice, never several labelled controls inside one control
  (rather than grouping separate settings into one options grid). State chips: ok, warn, err, off. A reload banner (warning tint) sits under the header when a change needs
  a session reload. Provider rows use `pk-item` with state in words and colour; the group header
  opens the add-provider wizard (see **List pages**). Model selection uses `.pk-model-card` rows with a drag grip for pinned models.
- **API key workflow** a 560 dialog above Settings (a bottom sheet on phones) with four steps and a dot
  row: provider, where to get a key, a password field with no reveal toggle and a shape line (success / info / warning dot),
  and the result card (chip validated / rejected / not checked, models, "Saved as OpenRouter key ending in a1b2, auth.json, today").
  A key is never displayed anywhere.
- **Connectors** ([ADR-0018](adr/0018-connectors.md)) share Settings › MCP servers with custom servers. Catalog entries use a logo tile in the same `pk-item` row as other servers, not a separate connector-card layout. The Add a server wizard offers catalog services and custom URL/command servers; credential or OAuth steps depend on the selected service. Connected rows expose their tools and the Direct / Codemode / Deferred exposure control. A waiting sign-in panel stays within its row, with the authorization link, Copy link, Cancel sign-in and the alternate-machine redirect flow. Secrets are entered in the workflow's password fields, never shown as plain text in list rows.
- **Trust dialog** 440 wide (520 for `/trust`, which adds the destructive "Never trust" on the left): the folder in
  mono, one sentence, one row per project resource (badge: extension outline, skill info, mcp warning; path in mono; server count
  muted), then Skip this time (ghost), Trust once and the primary Trust and remember.
- **Onboarding** a full-window flow on base-200: a 280px rail on base-100 (below 1024px a row above the card) with the
  brand, five steps (a 24px numbered disc: amber filled for the step in progress, success outline with an SVG check when done, muted otherwise; title 13/500 and
  a 12px muted sub line) and "Skip setup, I know pi" at its foot; one card at a time, 720px wide, an h1 (22/28, 500), a muted lead and the card's content, and a foot
  row of 32px buttons (ghost Back with a 16px SVG chevron at the left, the one amber primary at the right, a muted status phrase between). The "Found:" box is a
  base-100 panel with 1px base-300 border and 10px radius; each finding is a phrase with its subject in 500. A way to get a model (**provider card**, `.pk-prov`)
  is a 10px-radius row: a 40px tile (base-200, an SVG icon or the initial of Radius tinted amber), the name (14/500) with state chips, one 12px muted
  description, the status of what is already set up through it (12px, success colour, one line per credential: provider, last four characters, store, models), and the
  action at the right (below 1024px it takes its own row). Radius carries a 55 % amber border and the chip "recommended by pi"; no other card has amber. The local card
  expands into a panel under it (detected servers, an address field, Test connection, instructions when nothing answered). The last step is not a card: the flow
  docks into a 88px strip (136px on a phone) at the top of the main column above the real chat page: five amber dots, "First prompt", a state chip (`pi is ready` in
  success, `pi is not ready` in error, a spinner while it asks), the reason truncated, Back and "Finish setup", and a second row of three 32px pills with the suggested prompts.
- **New thread** a thread without a message shows a page in the transcript's place and the **Where row** in the composer. The page (`.pk-start`,
  640px column, 10vh from the top): the question "What are we doing in pi-kit?" (22/28, 500), one 14px muted lead, and up to two tiles (`.pk-recent`, two columns, one on a phone: the title in 13px, a
  12px muted line under it) for the last thread of the project to continue and an unsent draft. The row (`.pk-where`) sits above the well as a line of its own, the width of the well and 8px from it: a summary button (`.pk-where-sum`, 36px, radius 12, a 9 % hairline and no fill; the tint and the 14 % outline on hover and while open) that reads folder or worktree glyph, the project in 13px 500 and, muted, "Local · main" or "Worktree · pi-kit/<name> from main" (branch names in mono 12px; a card under 420px drops the new branch name), then a chevron that turns while open. It opens the **run form** (`.pk-where-panel`, 344px, radius 12, `--pk-raised`, the 14 % outline and `--pk-shadow`, 12px padding, 8px gaps) upwards into the free space over the row, so it never covers the message; under 420px it spans the row. Outside clicks and Esc close it; while the mode is still to be chosen it stays open. In the form, top to bottom: the project as a 32px field, the Local | Worktree switch as a `pk-segmented` with `fill`, the sentence in 12px muted, under a hairline the labelled grid (56px label column, 32px fields in the tint) of branch, from with "carry N changes" under it, and setup (Local has no from), and under a hairline Remember. Checkboxes there are 16px squares with radius 4. Its parts, as the form holds them: the project button (folder glyph, name 500, chevron; opens the list of projects), the Local | Worktree join (28px buttons, a 14px glyph each, the
  chosen one `btn-active` and 500), one 12px muted sentence ("in ~/Development/pi-kit as it is", "a fresh checkout under ~/.pi-kit/worktrees/pi-kit/") and, pushed to the right, a 12px Remember checkbox. Under it, with no
  rule, the **grid of three labelled slots** (12px muted label, 28px value button in the 6 % tint with no border, a 12px mono value and a 12px chevron): **branch · from · setup**, the same three for both modes, so switching
  the mode changes values and never the layout (the values fade in over 160ms). Local: the branch menu, "the folder as it is" (tooltip: N uncommitted files stay), the script or none. Worktree: `<prefix><name>`,
  detached or a typed name; the base with `origin/<branch> (fetch first)` and the checkbox "carry N changes"; the script (the first is the default) or none. A menu (`.pk-where-menu`, 360px, 10px radius, `--pk-shadow`,
  opens upwards because the composer is at the bottom; on a phone it spans the card) lists entries with a mono name and a 12px muted line; one that cannot be chosen is 50 % and keeps its reason in that line
  ("stash or commit the 3 files first", "held by the worktree of “Settings v2 proposal”"). The crumb line says where the thread will run, the hint under the well says what Send will do
  ("Sending makes the worktree pi-kit/<name> from main, carries 3 files of changes, runs npm ci, then starts the thread in it."). Both go with the first message. On a folder that is not a repository the row
  shows the project and its sentence only.
- **Toast** daisyUI `toast` at the bottom right above the status bar, `alert-soft` in the level's colour, with Dismiss; for
  things that belong to the window (a file that cannot be opened here, a revert that happened), not to a transcript.

- **Segmented control** (`PkSegmented`, `pk-segmented`) is every segmented control in the app: the run form's Local | Worktree, the sidebar's Rooms / Threads, the header's side-panel switch, the Changes source, the diff layout, the Session view, a room's autonomy and route, and the settings for density, push-to-talk, a project's start mode and a package's source. `label` (or `labelledBy`, the id of a visible label) names the group, `options` lists `{ value, label, icon?, disabled?, tip?, disabledTip?, ariaLabel?, attention?, testId? }`, and `[(value)]` is the chosen value (a value that matches no option leaves none chosen, and the first enabled option takes the tab stop). It draws on `.pk-seg`: a track in the 6 % tint, the items muted, the chosen one a full-height tile (white with a hairline and a soft shadow in light themes, the text colour at 14 % in dark ones) in the text colour at 500. Sizes: `md` (default) a 36px track with 3px inset and 13px text, `sm` 32px with 2px inset and 12px, `xs` 28px with 11px for dense panel headers. By default it is a radio group: one tab stop, the arrows move and select with wrap, Home and End go to the ends, disabled options are skipped. `toggle` makes it a group of pressed buttons (`aria-pressed`, each its own tab stop) for headers whose buttons switch a view; `clearable` lets a second click on the pressed one clear the value (the side-panel switch closes its panel so). `iconsOnly` shows only the icons (the label stays the accessible name and the tooltip). `tip` is the item's tooltip; a disabled item shows `disabledTip` from the span around it, since a disabled button gets no pointer events; `attention` puts the warning dot on the item and `ariaLabel` overrides its name. `fill` stretches the track over its host, shares the width equally and makes it fit: measured with a ResizeObserver and shown as `data-fit`, it keeps full labels while every option has 88px, then shows icons only (when every option has one) down to 36px an option, or truncated labels with their full text as the tooltip down to 56px, and below that a row that scrolls sideways with snap and no scrollbar, the chosen item scrolled into view. Without `fill` it keeps full labels at its own width and scrolls if a narrow container squeezes it. The story is **Components → Segmented control**.
- **Tabs** (`PkTabs` and `PkTabPanel`) use a segmented, horizontally scrollable tab strip with one selected panel. Each panel has a stable ID linked to its tab, and only the active tab is in the tab sequence. Left/Right wrap across enabled tabs; Home/End select the first/last. Selection follows focus. Inactive panels stay mounted and hidden so drafts, selection and scroll positions survive tab changes. Use `[(value)]` for controlled navigation, a descriptive `label` for the tab list, and unique panel `value`s. Counts are optional; disabled panels cannot be selected. Colours use the theme tokens and transitions respect reduced motion.
- **Scroll area** (`PkScrollArea`) gives a long list its own labeled, keyboard-focusable scroll region. The default height cap is `min(22rem, 42dvh)`, configurable with `maxHeight`. It contains overscroll and reserves scrollbar space. Keep selected-item details and primary actions outside the scroll area. Local model downloads use this to separate search results from file review and consent.
- **List pages** Providers and MCP servers show **what is configured and nothing else**; adding is a wizard behind the group header's one amber square "+".
  Providers and MCP servers use `pk-item` rather than separate provider, connector and MCP card layouts.
  - **`pk-item`** (`[pkItem]`, `libs/shared/design-system`) is the row: a 32px tile (base-200, 8px radius; two letters in weight 600, or a 16–18px outline glyph or the catalog logo in the `[tile]` slot), the **name** (14/20, `[nm]`) with its chips
    (state: ok / warn / err / off; scope; a muted count like "17 models"), **one detail line** (12/16 muted, `[ds]`: what the thing is, or the credential line "key ending in a1b2 · macOS Keychain · added today",
    never the key), the **actions** on the right (`[act]`: ghost icon buttons of 32px with a 16px glyph in the muted colour that darkens on hover; at most **one text button**, amber only when it is the next move, "Sign in")
    and, under the text, what the row opens (`[extra]`: a sign-in panel on base-200, an error box in 12px mono, the tool list). A row that is off is drawn at 60 %. Rows are separated by hairlines. Under 768px the actions drop under the text.
  - The group header carries the title and purpose, the storage chip (its tip is the file), ghost actions (Reload, Check for updates) and **one amber `btn-sm btn-primary btn-square` "+"** (tip "Add a provider" / "Add a server"),
    aligned right on the title's line on phones. The empty state is an invitation inside the group ("No providers yet. Add one to get models.") with the same "+" as a text button. A read-only group ("Keys from the environment") has
    the `read only` chip and rows without icons.
  - **A wizard** is `.pk-wf` with the dots in its head, the close button with the tip "Close (Esc)", a body of one `.wstep` (slides 24px in the direction of travel, 160ms) and a foot with "‹ Back", the step hint ("Step 2 of 4, next: sign in") and the
    primary button on the right (Cancel before it where the wizard has details). **`pk-choices`** are two across (one column under 768px), **`pk-gallery`** three across with a 360px scroll: a tile is a `button[pkChoice]`
    with a 36px (32 in a gallery) tile, the title (14) with chips, one 12px muted line; the recommended one has an amber outline (`recommended`), the picked one a tinted fill and `aria-pressed`. Radius is the one that is recommended.
    A **searchable list** (`.pick`) has 24px letter tiles and an `ok` chip for "signed in". A form in a dialog is **`pk-form`**: a 140px label column and a filling control column, hints under the control in the same column
    (under 768px one column); a secret field is a password input with no reveal toggle (see Secrets) and a hint that says where it goes. The result of a check is a `.box` with one line: an `ok` or `err` chip and the words.
  - **The API-key steps are reused, not copied:** `pk-key-workflow` renders its body and footer (`[embedded]`) inside the Add a provider wizard's window; Done, Back and the "Make … the default for new threads" switch (`[done]` slot) are the wizard's.
  - **Control column**: `--pk-ctl-w: 320px` (tokens), and the shared `[pkSetting]` row in `libs/settings/api/src/lib/setting-row.ts` wraps its projected control in `class="ctl ctl-w"`: the control column of that width on the right, selects and inputs filling it, labels and hints always in the left column.
    Hand-written settings rows use the same column convention (see Alignment, under Projects).
  - **`pk-quota`** is a 72×4px bar (success, warning from 80 %) with words ("5-hour window 38 %, resets 14:30"); it renders only when the provider reports usage (`ProviderInfo.usage`).
  - A **More** menu on a row is the floating context menu (`pk-context-menu`, one allowed floating surface) opened at the button, not a dropdown inside the group, which would clip.

- **File editor** ("Edit here"; `pk-code-editor` in `libs/shared/design-system`, the dialog `pk-file-editor-dialog` in `settings/api`) is a text editor for llama-swap YAML and the two `mcp.json` files. `.pk-editor` is one scroll container (vertical to 380px or half the window, horizontal when a line is long) with a 36px **gutter** of line numbers (mono 12/18, muted, sticky on the left) and the code. The code is a plain `<textarea wrap="off">`
  laid over a `<div class="hl">` that draws the same text in colour (same font, same 8px 10px padding, same 18px lines), so selection, undo, the clipboard and the input method are the browser's; the text of the textarea is transparent and only its caret
  (`--color-base-content`) shows. Colours are tokens: property names `info`, strings `success`, numbers and `true` / `false` / `null` `warning`, punctuation muted; in Markdown headings are semibold, list markers and the frontmatter's colons muted, code `info`. The
  tokenizer is `tokenize(text, 'json' | 'yaml' | 'markdown' | 'text')`, a line at a time, and keeps every character, so a text with an error in it still shows all of it; above 200 000 characters the colours are skipped.
  **The line with the problem** is tinted (`error` at 12 %) and its number is red and bold with a 2px red bar; under the editor a status line (`.pk-editor-status`) has a 8px dot, green with the one-line summary ("Valid · 3 servers · ⌘S reloads them") or red with
  "Line 13: exposure must be one of codemode, deferred, direct, hidden.", and the keys ("⌘S saves · Esc closes") on the right. **Save is disabled while the text is invalid** and while nothing changed. ⌘S / Ctrl+S saves,
  Enter keeps the indentation (and goes one level in after `{` or `[`), Tab is left to focus. The dialog is `.pk-wf` `.win.wide`: the path in mono and a scope chip, "changed 2 h ago", and in the foot "Open in editor" (the default application, desktop only), Revert and the
  primary button ("Save and reload", "Save"). A save sends the modified time or content version the editor saw; a file that changed since is refused ("The file changed since you opened it. Reload and try again.") and Revert becomes **Reload**. Closing with unsaved changes asks once
  ("Discard your changes?", Keep editing / Discard). It is a lazy part of the section that opens it.
- **The server form** (`pk-server-form`) is a `pk-form` of Name, Runs (URL or command), URL + **Headers** or Command + Arguments (one line, quotes group one) + **Environment**, Tools, Description, Scope (fixed when editing) and, editing,
  Enabled; under it a collapsed "As it will be written" (the entry as JSON, live; a secret shows as the command that prints it, never the value). **`.kvs`** is the key/value rows of Headers and Environment: key, value, a 28px lock ("Keep the value in your keychain"), a 28px ×,
  and a small "+ Add a header / a variable" under them, all in one grid so the columns line up. A value that is a secret (the lock, a name like `Authorization`, `X-Api-Key`, `GITHUB_TOKEN`, `DB_PASSWORD`, or the shape of a key) is a **password field with no reveal**;
  a value the file already keeps in the credential store shows the green placeholder "Stored in your keychain · type to replace" and is kept unless something is typed over it. The page never holds a typed secret in a signal and never renders it.
- **Packages** are `pk-item` rows in three groups. **Packages**: the tile is the package glyph; the name with an `ok` / `off` chip for on/off, `bundled` or `project` when it is, the version (muted mono), and
  the amber-outlined **outdated chip** "0.4.0 → 0.5.0" (`update available` for a git source); the detail line is "2 extensions, 3 skills · `npm:pi-subagents` · installed Oct 3" (a folder shows its path, a package that ships with pi-kit "ships with pi-kit"); the actions are
  **Update** (a text button, only when behind), the on/off toggle ("Load this package") and More (Update, Remove…). A package that is configured but not on disk has an `err` chip "not installed". **Remove…** asks in the row (a `.signin` box: "Remove X? pi runs `pi remove` for it",
  Keep it / Remove). Under the row a "Show what it brings" disclosure lists the package's extensions, skills and prompts with a switch each. The header has the storage chip "pi settings.json", "Check for updates" and the amber "+". **Your skills** are rows with the scope chip,
  the description and `/skill:name`, "Add to composer", an edit pencil (the file editor) and the toggle; its "+" opens an inline row (name, For me / This project, Create and edit) that makes the folder from the template and opens the editor. **Your extensions and prompts** are the
  top-level files; the built-in ones have a disabled toggle.
  **Add a package** is a wizard (`.pk-wf` `.win.wide`) with a `join` of three radio buttons in its head (Browse / From git / From a folder). Browse has the search field and a "what it contains" select above `pk-choices.one` results (name with `ships with pi-kit` / `installed`
  / "skills only" chips, a line of what it adds, downloads, "updated 4 days ago", licence). Step 2 shows the name and version, "by … · repository · licence", a `.box` "What it adds" (`kv`: Extensions, Skills, Prompts, Themes with their names, and **Will run** with the exact command in mono),
  the README as plain text in a 160px scroll box, and the switch "Enable for every project" (off installs for this project only: `pi install -l`). Install runs pi's package manager, reloads the idle open threads and closes the wizard; the row is in the list.
- **Tooltips** (`pkTip`) `[pkTip]="'Sign out'"` provides overlay tooltips for settings actions and shared controls. One bubble: base-content on base-100 text, 12/16, 4px 8px padding, 6px radius, max 280 wide, an arrow 5px. It appears **400ms** after the pointer enters or after
  **keyboard** focus (a focus that a click caused shows nothing), fades 120ms, sits **above** the button, below it when there is no room, aligned to the button's edge when it is too near the side of the window; the arrow keeps pointing at the middle of the button.
  It is rendered in the CDK overlay, so a group's `overflow: hidden` cannot cut it (`.pk-tt`; the overlay stylesheet is imported in `styles.css`). **Escape** hides it and that Escape goes no further (the dialog stays); a click, a key press or leaving hide it too;
  a touch pointer never shows one. The button is described by the bubble while it shows (`aria-describedby`); an icon-only button still has its own `aria-label`. Wording: the imperative ("Sign out", "Edit", "Reveal in Finder"), the shortcut in
  parentheses where there is one ("Close (Esc)"), a storage chip's tip is the file it names, a disabled button keeps its reason as the tip (on a wrapper `span`, because a disabled button receives no pointer events).

## Brand

- **Mark:** the πk ligature — pi's π whose right leg is the stem of a k, the k's two arms reaching out; the
  name "pi-kit" as one shape — cut into sixteen triangular facets, lit from the top-left: warm golds
  (`#fbe3a0` → `#a06f28`), amber-orange (`#e2893f`) and copper (`#c46b3a`) on the k's arms, the folds a hairline of
  light (`rgb(255 255 255 / .22)`). Masters in `libs/shared/design-system/src/brand/`: `mark.svg` (one colour via
  `currentColor`, the facets kept by `fill-opacity`, for chrome: `--color-primary`), `mark-gold.svg` (the colours with
  a 1px drop shadow and a soft amber glow, for the splash, README and about), `wordmark.svg` (mark + "pi-kit" in
  IBM Plex Sans 600, the hyphen at weight 400 and muted). Minimum size 16px; at 32 and below the facets merge into
  one shape, which is fine.
- **App icon:** `apps/desktop/build/icon.svg`, a 1024 rounded square (radius 22 %) in a `#2d3038 → #14161a`
  gradient with a faint amber radial glow at the top, a `#3d414b` rim and a top sheen, the faceted mark embossed
  on it. `icon.png`, the 16–512 set, the favicon and the doc images are rendered from the SVG masters with
  `rsvg-convert` and committed; electron-builder makes `.icns` and `.ico` from `icon.png`.
- **Splash:** `apps/desktop/src/splash.html`, 380 × 240, frameless, on `#141414` with the radial glow, the
  88px faceted mark, "pi-kit", one status line ("Starting the backend…", "pi is ready. Opening…"), the credit
  "Built by Soverius.AI GmbH" at the foot and a 2px amber sweep along the bottom edge (still under
  reduced motion). It closes when the main window has painted.
- **Credit:** "Built by Soverius.AI GmbH" appears on the splash, in the About panel (macOS app menu, with
  the copyright line) and in the README; nowhere else in the chrome.

- **Projects** **Settings › Projects** is a list page like Providers: a group **Projects** whose rows are `pk-item.open`: the folder tile, the name with its **trust chip**
  (trusted `ok`, not trusted `err`, waiting `warn`, nothing to trust `off`), the branch chip (`off`; "not git" for a folder that is not a repository, "hidden" for a project the sidebar does not list, drawn at 60 %), one detail line
  (the path in mono with the full path as its tip, then "31 threads · 2 worktrees · starts in a worktree · setup Node", or "4 project resources not loaded" while trust waits) and a chevron button at the right. The whole row opens the
  project's page; the rows are draggable (a 14px grip that appears on hover, the row at 50 % while it is dragged, a 2px amber line above the row it would land before) and **Alt+↑ / Alt+↓ on the chevron** moves one place, for the keyboard.
  The amber "+" adds a folder (the desktop app's picker; a browser types the path in a row that opens under the header). Under the list the group **Defaults for every project** (trust for new folders, worktree folder, new threads start), in the control column.
  - **A project's page** (`.pk-detail`) slides in from the right over 160ms (`pk-detail-in`; 16px and a fade) and slides out on Back (`pk-detail-out`); under the 120ms of a section it is the one place that moves sideways. It starts with the **breadcrumb**
    (`.pk-path`: 13/18 muted, "Projects › pi-kit", the first word is the Back button; a `div` with `role="navigation"`, because `.pk-settings nav` is the side navigation), then the title (the focus goes to it, so Esc and Tab begin there), the path in mono and the trust and
    branch chips, then groups in this order: **Trust** (Run project resources: "Review resources…" ghost button and the switch), **New threads** (Start as a join Local | Worktree | Ask; Local: switching branches), **Worktrees** (Folder, Cut from, Carry
    uncommitted changes, Branch, Branch prefix while the branch is named, Remove the folder), **Setup scripts**, **Open worktrees**, **Sidebar** (Show in the sidebar, Forget this project). A folder that is not a repository has Trust and Sidebar and one group
    that says why the rest is missing. **Esc** goes back before it closes Settings, and the nav tab of the open section leads back to its list. A text field saves when it loses the focus, a select, a join and a switch at once, and only the fields that changed are sent.
  - **Setup scripts** are `pk-item` rows with a terminal glyph, the name with a `default` chip on the first (and a `suggested` chip while the script is the one the lockfile suggests and nothing is saved), the command in mono and "copies .env.local", and the icon
    actions Make default (a star, not on the first), Edit and Remove. Editing opens a `pk-form` under the row (`.extra`, 160ms): Name, Command (mono), Files to copy (a mono textarea, one path per line), a hint under each, an error line, **Cancel** and **Save script**;
    a new script's form opens under the list. The list is saved whole.
  - **Open worktrees** are `pk-item` rows with a branch glyph, the branch (mono; "detached" while it has none) with the thread's state chip (running `ok`, waiting `warn`, merged or pull request `info`, idle `off`), the thread's title, "3 commits ahead of main" and
    the folder (mono, on its own line), and three ghost text buttons: **Hand off to local**, **Merge back…**, **Remove folder** (off while a run goes, with the reason as the tip). Remove folder asks in a line under the row ("This cannot be undone"); a refusal
    ("2 uncommitted changes") replaces the question and the button becomes **Remove anyway**. Hand off and Merge back open the thread's own dialogs above Settings.
  - **Forget this project** asks in the row ("Forget pi-kit", Cancel); the project leaves the list and the sidebar, its threads and files stay, and opening the folder again brings it back.
  - **Alignment**: in every `.pk-group` row of every section the control is in `ctl ctl-w`, one column of `--pk-ctl-w` (320px), so the controls of a section share a left edge. A select or an input fills the column; a toggle, a button or a
    join sits at its right end; icon actions right-align in it; two controls in one row (the release select and its "Use it") share the width. A control carries **no width of its own**: no `w-36`, `w-44`, `w-64`, `w-72` (`w-full`, and the `min-w-`/`max-w-` of a flex line
    in a dialog, are fine). Labels, hints and units are never inside the control: a row says its name and hint on the left and the unit in the hint ("0 means never"). Where one thing needs several fields (a pattern is a name and an expression) the column stacks them (`flex-col`)
    with the button under them at its right. Under 768px the column drops under the label and takes the row's width. The rule is a unit test (`libs/settings/util` `alignment.spec.ts`) that reads the settings templates and fails with the file and line.

## Motion

Only in response to an action: menus and drawers 120ms ease-out (the model picker pops in 120ms: 4px rise and fade), expanding
rows 160ms. The streaming caret blinks, and the run ring's dot orbits while a run goes. Empty-area ambient decoration, Omarchy's pixel field and its thin header-edge signal are the decorative exceptions to
this action-driven rule. The field exists only on empty/new-thread screens; no canvas, particle loop or pointer listener remains during a conversation.
Welcome copy, wells and controls remain opaque reading surfaces. The
Where row: the values of its three slots open over 160ms when the mode changes, its menus over 120ms (a 4px rise). The sidebar:
a "Needs you" item slides in from the left and out to the right in 160ms; a band's chevron turns 120ms; a row's background
eases 120ms. `prefers-reduced-motion` turns it all off.

The Settings transitions, all in response to the click that causes them: a **section** cross-fades in 120ms ease-out with a 4px rise (`pk-pane-in`, on `.page`); a **dialog**'s backdrop fades and its window scales
from .98, 120ms (`pk-fade-in`, `pk-win-in`, on `.pk-settings` and `.pk-wf`); a **wizard step** slides 24px in the direction of travel, 160ms (`.wstep`, with `.back` going back); an **expanding row** (a form opening under a radio, the
tool list, the redirect-URL field) 160ms (`.pk-expand`); a **detail page** slides in from the right, 160ms (`pk-detail-in`), and out again on Back (`pk-detail-out`); the "Saved" tick fades in 120ms; a **tooltip** fades 120ms after its 400ms wait (see Tooltips). `prefers-reduced-motion: reduce` removes
every animation and transition listed here.

The Omarchy skin keeps geometry unchanged and gates all added motion behind
`prefers-reduced-motion: no-preference`. Its motion is deliberately more visible than the standard themes:

- **Theme change:** entering or leaving Omarchy uses a 520ms stepped-band reveal of native View Transition snapshots.
  The temporary `data-pk-theme-transition="omarchy"` marker scopes those pseudo-element styles, including when the destination
  is another theme. Unsupported browsers, reduced motion and initial restoration apply immediately; no backend request is held
  inside the snapshot callback. Rapid changes cancel stale transitions and cleanup the marker.
- **Header edge:** a 2px-high rose signal sweeps along the existing header edge in 5s, 32 steps; only background position changes,
  never header text or layout. It remains during conversations; the pixel field does not.
- **Pixel field:** `PkPixelField` is loaded on demand only for `pi-omarchy` on the no-thread or genuinely empty-thread screen.
  `ShellStore.emptyChat` checks the matching zero-message summary and live transcript, excluding replay, running, review and learning views.
  The first optimistic message removes the component even before its summary count catches up. Existing conversations never mount it.
  The visual follows the website's **fixed, ordered-dither lattice**, not floating particles: uniform 16px tiles form, brighten and dissolve
  in spatially coherent waves. Advected noise at multiple scales and wandering highlights change the field's coverage and tonal bands;
  tile positions never drift. This is an original implementation of that visual approach, without the site's branding, audio or glyph stamps.
  `--pk-pixel-color` (the active primary), `--pk-pixel-mid` (a theme-derived mix) and `--pk-pixel-dim` (base-300) supply three tonal levels.
  `--pk-pixel-cell` is 16 CSS px, `--pk-pixel-opacity` is .85 and `--pk-pixel-speed` is 1.4, all scoped to the named theme.
  Edges are strongest and fade inwards; the central rectangle keeps a faint floor (a quarter of the edge strength), so waves visibly cross behind the welcome copy.
  Welcome copy, recent-thread cards and the composer keep opaque paints. No padding, boxes or transcript-surface overrides are added.
  The canvas is aria-hidden, does not receive focus or pointer input, and occupies the main grid area without consuming a layout cell.
  Its ambient loop is capped at 20 FPS outside Angular with a bounded backing buffer. Styles and cell geometry are cached, not read per frame.
  Document visibility and modal suspension stop pending timers and animation frames; reduced motion renders one static field.
  Resize and theme-attribute changes refresh dimensions/palette. Starting/opening a conversation, entering review/learning or switching themes
  destroys the canvas and its listeners rather than merely hiding the loop.
  **Pointer response:** a passive mouse listener caches coordinates relative to the field; no event-driven drawing or per-event layout/style reads.
  The same capped loop eases a local highlight within `--pk-pixel-pointer-radius` (160 CSS px), with `--pk-pixel-pointer-gain` (.85)
  raising the local density and brightness. The mouse lights tiles rather than pushing them off the grid; final painting always respects
  the edge mask and its faint central floor. The highlight settles as the pointer becomes idle (600ms)
  or leaves the main area/window. Touch, reduced motion, hidden/offscreen and suspended states disable and clear the reaction;
  changing themes/destroying the field removes the mouse/leave/blur listeners too. The canvas remains non-interactive and never moves UI content.
- **Empty area:** the old 6s stepped CSS layer remains a no-canvas fallback, disabled once the canvas has painted so there are never two moving fields.
  Welcome children enter in 450ms with a 75ms stagger.
- **Menus:** model, usage and Where popovers rise 8px and scale from .98 in 260ms. Dialog windows rise 12px and scale from .96
  in 320ms; their backdrops fade in 240ms, Settings sections in 220ms.
- **Panels:** standard side panels enter from 18px to the right in 300ms. Native browser and terminal hosts are not transformed;
  only their header bars enter, preserving native surface bounds and canvas rendering.
- **Press:** buttons, including Send, scale to .94 with a 140ms transition. Disabled controls never receive it.

Reduced motion leaves the decoration static and removes the reveals, entrances and press transitions. Theme reveals animate
frozen snapshots only in response to the explicit theme change; there is no transcript, streaming-text or virtual-row entrance
animation and no layout, size, spacing or radius changes.

## Secrets

A credential is entered once, in a password field with no reveal toggle, inside a step of a
workflow (provider → get a key → paste → validate → done), never in an inline field on a list or
a settings row. After that the UI shows only the provider, the last four characters, where it is
stored and when it was added. Nothing renders, logs or copies a full key, including error messages
and screenshots.

Where it is stored is one of five words, the same everywhere a credential is listed (`credentialStoreText`):
**keychain** (with the system's name, "macOS Keychain"; `auth.json` holds only the command that prints the key),
**auth.json, plain text** (an API key pi keeps in its own 0600 file: a warning chip, and a prompt to move it
when a keychain exists), **auth.json, refreshed by pi** (an OAuth token), **a command that prints it**, and
**environment variable**. A machine with no credential store says so in a warning group on Settings › Providers
and in Advanced, never silently. There is no database recovery-key display or export workflow. Database storage is private plaintext, independent of credential storage; the security panel can report OS disk-encryption status.

Redaction (`[redacted openai key …a1b2]`) is text, not a colour: a key shape in a transcript, a tool's output or an
export is replaced by the kind of key and its last four characters, so two different keys can be told apart; the
transcript marks nothing else and the original is not kept by pi-kit.

## Writing

Buttons say what happens: "Allow", "Deny", "Stop", "Send", "Go here", "Fork to new thread".
Empty states tell the next step ("No threads in this folder yet. Start one with ⌘N."). Errors say
what failed and what to do. Meta text is a short phrase, not a string of items joined by dots.

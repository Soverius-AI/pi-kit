# shared-design-system

The look of pi-kit as `doc/docs/design-system.md` describes it: the stylesheets the renderer imports (`fonts.css`, `preset.css`,
`tokens.css`, `icons.css`, `layout.css`, `components.css`), the icon sources in `src/icons` (built into `icons.css` and
`lib/icon-names.ts` by `pnpm run build:icons`), the brand marks in `src/brand`, and the presentational `pk-*` components and
directives (turn, activity row, approval, tooltip, graph row, list pages, code editor and the rest). The components hold no
app state and call no backend. Tags `scope:shared`, `type:ui`; alias `@pi-kit/design-system`.

`wizard.css` is the look of `pk-wizard` and `pk-wizard-step` (a guided flow in the look of the first-run onboarding); the Cloud client imports it
next to `primitives.css`, which holds what both apps share (tabs, the segmented control, choice tiles, the empty state, and the two
destructive triggers: `pk-remove-trigger`, a ghost trash button for a list row that takes its accessible name and tooltip as `label`
and turns the error colour only on hover and focus, and the class `pk-danger-item` for the last, separated item of a menu or sheet).

`session-pane.css` is the look of the session list both apps draw with `pkSessionRow`, `pkSessionSearch` and `pkSessionProjectHeading`;
these take every text they show as an input, like `pk-scroll-to-latest`.

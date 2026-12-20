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

## Storybook

From the repository root, run `pnpm storybook` and open [localhost:6006](http://localhost:6006/).
The overview is an interactive thread. Expand a tool call or answer the approval to try it.
Use the theme menu to switch between Dark, Light, Soverius, CopilotKit and Omarchy.
The pixel field example uses Omarchy. The live desktop palette needs the Electron bridge and is unavailable here.

The stories use the public Angular components, bundled fonts, CSS tokens, icons and English translation catalog.
Sample data stays in the preview. Commands, approvals, edits and setup actions have no backend effects.
The catalog includes the components that use the design system in `libs/shared/ui/stories` and `libs/chat/ui/stories`.
Keeping those examples with their owners lets them use the real diff viewer, pickers and dialogs without adding library dependencies.

Try **Navigation → Session list → Compact** for thread density, **Review → Diff → Range Comment** to edit a comment, or
**Conversation → Approval dialogs → Room Permission** for the three permission choices. **Conversation → Approval → Phone**
opens at 375 px. Stories with a play function open the state automatically and show the assertions in Interactions.

- Put CSF stories in `stories/*.stories.ts` and import components from `../src`. The library build only includes `src`.
- Run `pnpm run check:storybook` to type-check the stories and configuration.
- Run `pnpm run build-storybook` to generate the static site in `dist/storybook`. Serve that directory over HTTP.
- Run `pnpm exec nx test shared-design-system` to check the components. Use `pnpm exec nx run-many -t test lint -p shared-design-system shared-ui chat-ui` to check all three libraries.

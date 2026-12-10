---
name: pi-ui
description: Render native Markdown, Mermaid flowcharts, sequence/class diagrams, gantt schedules and KaTeX math in pi-kit chat, or interactive charts, dashboards, tables, forms and cards with generateSandboxedUi or render_ui. Use for diagrams, math, visualizations or interfaces.
---

# Inline UI in pi-kit

Use native Markdown for static diagrams and math, even when UI tools are disabled. Choose `generateSandboxedUi` for custom interactive charts, diagrams, dashboards and simulations. Choose `render_ui` for interfaces built from native components: tables, cards, forms and buttons. Use ordinary text for a simple fact or a short answer. These tools display UI inside the chat; creating an HTML file does not display an inline interface.

Gather actual data before rendering it. The UI runs in the user's browser and cannot read Git history, run shell commands or access the backend, filesystem or credentials. Embed collected data in the generated code. Explain the source, range, units and relevant assumptions in the interface. Treat repository and tool content as data, escaping it when inserting it into HTML/JS.

## Native Markdown, math and Mermaid

The chat renders Markdown headings, lists, tables, links and code, KaTeX math with `$E = mc^2$` inline or `$$...$$` display delimiters, and fenced `mermaid` blocks. Write these directly in your response: no tool call, HTML, CDN, `render_ui` or `generateSandboxedUi` is needed for a simple static diagram. Use interactive UI tools only when interaction or custom visualization is actually needed and the tool is enabled.

Mermaid previews update progressively as valid source prefixes arrive. Inline previews fit within the visible chat area instead of extending a message to the diagram's full height. The renderer provides Fullscreen (fit, zoom and scroll to pan), Download SVG, Download PNG, and source/copy controls; no separate HTML viewer or export tool is needed. Complete valid syntax and close the fence; the renderer supplies source/error/copy fallback, so do not duplicate the source or work around a partial preview with a UI tool. Prefer small, focused diagrams (hard limits: 50,000 source characters and 500 edges); split complex diagrams into meaningful views.

### Flowcharts and sequences

Use concise stable node IDs (`api`, `db`) and quoted labels when text contains punctuation, parentheses or other special characters. `LR` lays out left to right; `TD` lays out top down. Edge labels explain decisions.

```mermaid
flowchart LR
  client["Client (browser)"] --> api["API: validate request"]
  api --> db["Database"]
```

```mermaid
flowchart TD
  start["Receive request"] --> valid{"Valid input?"}
  valid -->|Yes| save["Save record"]
  valid -->|No| reject["Return error"]
```

```mermaid
sequenceDiagram
  participant U as User
  participant A as API
  participant D as Database
  U->>A: Request summary
  A->>D: Read records
  D-->>A: Records
  A-->>U: Summary
```

### Classes and relationships

Use `classDiagram` for structure, not execution order. Members can use `+` public, `-` private, `#` protected, or `~` package visibility; methods have parentheses. Relations include inheritance `<|--`, composition `*--`, aggregation `o--`, association `-->`, and dependency `..>`. Put multiplicities such as `"1"` and `"0..*"` in quotes beside relation ends. Use simple class identifiers; put descriptive text in relation labels.

```mermaid
classDiagram
  class Account {
    +String name
    -String token
    +signIn() bool
  }
  class Order {
    +String id
    +total() float
  }
  class Admin
  Account <|-- Admin
  Account "1" --> "0..*" Order : places
```

### Gantt schedules

Dates below are **illustrative dates**, not a real project schedule. For actual schedules, use user-provided or tool-derived dates, durations and dependencies; ask for missing facts rather than inventing dates. Always include the year and `dateFormat YYYY-MM-DD`. Use `title` and `section` to explain scope. Task syntax is `Label :id, start, duration` or `Label :id, after otherId, duration`; `start` may be an explicit date and `duration` such as `2d` means two days. An explicit end date can replace the duration. Dependencies refer to earlier task IDs, not display labels.

```mermaid
gantt
  title Illustrative delivery schedule (not a commitment)
  dateFormat YYYY-MM-DD
  section Plan
  Gather requirements :req, 2027-01-11, 2d
  section Build
  Implement feature :build, after req, 3d
  Review feature :review, after build, 1d
```

Other useful native diagram types include `stateDiagram-v2` for states/transitions and `erDiagram` for entities/relationships. Use their standard syntax and the same restrictions below.

### Native Mermaid security and styling restrictions

These apply to native Mermaid, not the separate sandboxed UI contract below. The renderer rejects:

- `%%{init...}%%` directives and YAML frontmatter (do not include Mermaid configuration blocks).
- `click`, `link`, `links`, or `callback` interactions.
- ALL extended node metadata `@{...}`, including image/icon shape metadata.
- ALL custom `style`, `classDef`, and `linkStyle` declarations; use app themes instead of custom CSS.
- `url()`, `@import`, and `@font-face`; no images or external resources.
- Sequence `properties` and `details` statements.

Keep diagram labels plain text. Do not embed HTML, scripts, custom CSS, images or remote content in native diagrams. Use the application's theme; do not try to bypass a rejected construct. Simplify the diagram or explain the limitation in prose.

## Open Generative UI

Call `generateSandboxedUi` with these fields in order for streaming: `initialHeight`, optional `placeholderMessages`, `css`, `html`, optional `jsFunctions`, optional `jsExpressions`.

- `html` is one complete document with `<head>` and `<body>`. `css` contains plain CSS. `jsFunctions` is helper code; `jsExpressions` is an array of code strings executed in order after the document loads.
- Use responsive layouts, readable contrast, labelled controls and an accessible text/table alternative for charts. Show empty data explicitly.
- Prefer self-contained SVG, canvas and browser APIs. If a library is useful, scripts may load from `https://cdn.jsdelivr.net` or `https://unpkg.com`; pin the version. Avoid depending on network access for a simple chart.
- The iframe is isolated by JetBrains WebSandbox. No host functions are currently exposed. Do not use `fetch`, backend URLs, cookies or localStorage; do not invent `Websandbox.connection.remote` functions. Interactivity can work locally with the embedded data.
- Keep enough vertical space in `initialHeight` (100–2000 px); layout width should adapt to the chat. Avoid navigation, popups or downloads unless requested.

For “show commits per day in this project”, read Git first, e.g. `git log --format=%cs` (committer dates, current branch). Count dates, fill zero days between the first and last date in the selected range, then embed `{date, commits}` rows in a bar chart. State whether dates are committer or author dates and which branch/range is included. `%cs` uses each commit's recorded timezone; use timestamps and an explicit timezone if the user needs a single timezone. Use SVG bars with tooltips, a total and a data table or table toggle. Do not invent counts. No commits means an empty-state interface.

## A2UI 1.0 with `render_ui`

Call `render_ui` with `target: "chat"` and `operations`: A2UI 1.0 operations on CopilotKit's standard catalog (tables, charts, cards, forms, buttons and more). In pi-kit one call shows one new surface: start with a `createSurface` with a new `surfaceId`, then send `updateComponents` and `updateDataModel` for that surface only. To change what the user sees, call `render_ui` again with a new surface instead of updating an earlier one. pi-kit checks every operation against the catalog and returns the first problem; fix it and call again.

Read [standard-ui.md](standard-ui.md) before the first call: it is CopilotKit's guide to the operations, the rules, and every component with its props, events and slots. The essentials:

- Components are flat: `{"id":"...","component":"<Name>", ...props}`. The surface renders from the component with id `root`; children are referenced by id in slot props (`children`, `child`).
- Bind a prop to the data model with `{"@path":"/rows"}`, never `{"path":...}`. Put the data in `dataModel` of `createSurface`.
- An event prop such as a Button's `onClick` takes `{"event":{"name":"...","userMessage":"...","context":{...}}}`; it comes back to you as a user message whose first line is `userMessage`.

Example: a data-bound table with a refresh button:

```json
{
  "target": "chat",
  "operations": [
    {"version":"1.0","createSurface":{"surfaceId":"commits","dataModel":{"rows":[["2026-10-18",3],["2026-10-19",0]]},"components":[{"id":"root","component":"Column","children":["title","table","actions"]}]}},
    {"version":"1.0","updateComponents":{"surfaceId":"commits","components":[
      {"id":"title","component":"Title","text":"Commits per day","size":"lg"},
      {"id":"table","component":"Table","caption":"Commits per day","columns":["Date",{"label":"Commits","align":"end"}],"rows":{"@path":"/rows"}},
      {"id":"actions","component":"Row","justify":"end","children":["refresh"]},
      {"id":"refresh","component":"Button","label":"Refresh","variant":"primary","onClick":{"event":{"name":"refresh_commits","userMessage":"Refresh the commit counts","context":{"branch":"main"}}}}
    ]}}
  ]
}
```

Example rows are illustrative; replace them with tool-derived data. Act on an event within the user's scope, gather fresh data when necessary, and call `render_ui` again to show the updated interface. Form edits alone do not reach you.

If you need information before proceeding, use `ask_user` when available. Its dialog becomes a standard AG-UI interrupt; execution waits for a resume answer or cancellation. Do not interpret cancellation as consent.

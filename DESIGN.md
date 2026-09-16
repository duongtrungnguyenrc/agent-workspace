---
version: alpha
name: Vibe Kanban Control Plane
description: A compact, information-dense local operations interface built from semantic shadcn tokens, crisp bordered surfaces, violet primary actions, status color accents, and responsive grid layouts.
colors:
  background: "oklch(0.985 0.002 247.839)"
  foreground: "oklch(0.145 0 0)"
  card: "oklch(1 0 0)"
  primary: "oklch(0.541 0.281 293.009)"
  primaryForeground: "oklch(0.985 0 0)"
  muted: "oklch(0.967 0.001 286.375)"
  mutedForeground: "oklch(0.552 0.016 285.938)"
  border: "oklch(0.92 0.004 286.32)"
  destructive: "oklch(0.577 0.245 27.325)"
  success: emerald-500
  warning: amber-500
  active: violet-500
typography:
  body:
    fontFamily: "browser sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.5
  heading:
    fontFamily: "browser sans-serif"
    fontSize: "1.5rem"
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: "-0.025em"
  label:
    fontFamily: "browser sans-serif"
    fontSize: "0.75rem"
    fontWeight: 500
    lineHeight: 1.25
  code:
    fontFamily: monospace
    fontSize: "0.6875rem"
    fontWeight: 600
rounded:
  sm: "calc(0.75rem - 4px)"
  md: "calc(0.75rem - 2px)"
  lg: "0.75rem"
  xl: "calc(0.75rem + 4px)"
spacing:
  compact: "0.375rem"
  control: "0.5rem"
  card: "1rem"
  section: "1.5rem"
components:
  card:
    background: "{colors.card}"
    border: "{colors.border}"
    radius: "{rounded.lg}"
    padding: "{spacing.card}"
  primaryButton:
    background: "{colors.primary}"
    foreground: "{colors.primaryForeground}"
    radius: "{rounded.md}"
  statusBadge:
    radius: "9999px"
    font: "{typography.label}"
  detailGrid:
    desktop: "320px minmax(0, 1fr)"
    mobile: "single column"
---

# Overview

Vibe Kanban uses a compact control-plane aesthetic: pale neutral canvas, white bordered cards, restrained shadows, violet primary actions, semantic status accents, and dense but readable operational data. Dark mode mirrors the same hierarchy with charcoal surfaces and translucent borders.

Source files analyzed: `vibe-kanban/ui/src/styles.css`, `vibe-kanban/ui/src/App.tsx`, `vibe-kanban/ui/src/lib/styles.ts`, ticket, activity, workflow, settings, instruction, and shared UI components.

# Key Characteristics

- Prefer structured grids, cards, tabs, badges, and timelines over decorative hero layouts.
- Keep actions compact and close to the data they affect.
- Use semantic color primarily for status, kind, warnings, and selected state.
- Preserve high information density with clear spacing and strong text hierarchy.
- Support light and dark themes through semantic CSS variables, never hard-coded page backgrounds.

# Colors

Use `background`, `card`, `muted`, `border`, and `foreground` for the main hierarchy. Violet is the primary action and active-progress color. Emerald, amber, orange, rose, sky, indigo, fuchsia, and teal are established semantic accents through the shared `tone()` helper. Avoid introducing new page-specific palettes when an existing tone expresses the state.

# Typography

The application currently relies on the browser sans-serif stack and uses monospaced text for ticket codes, hashes, and technical identifiers. Headings are semibold with tight tracking; labels and metadata are compact and muted. Preserve readable line lengths for Markdown and streamed agent output.

# Layout

Desktop detail pages use a narrow metadata rail beside a flexible content column. Page sections use `gap-4`; cards use roughly 1rem internal spacing. On mobile, multi-column grids collapse to one column, action rows wrap, and fixed-width controls expand or remain horizontally scrollable where necessary.

# Elevation & Depth

Borders and subtle tinted backgrounds establish most depth. Reserve shadows for overlays, sheets, dropdowns, and floating monitors. Live or selected areas may use a soft primary tint or colored left accent, but should remain compatible with both themes.

# Shapes

The base radius is 0.75rem. Cards and panels use large rounded corners; inputs and buttons use medium corners; badges and state dots are fully rounded. Avoid mixing sharp rectangular panels into the main application shell.

# Components

- Cards: bordered semantic surfaces with compact headers and content padding.
- Buttons: shadcn variants with visible focus, icons sized consistently, and disabled/loading states.
- Badges: small outlined or softly tinted status labels driven by `tone()`.
- Inputs: labeled, compact, full-width on narrow screens, with explicit error or helper text.
- Tabs: use for peer views inside a detail surface, not primary application navigation.
- Timelines and streams: chronological rows with monospace timestamps/ids and semantic event accents.
- Empty states: concise explanation plus one clear next action when available.

# Do's and Don'ts

- Do reuse `components/ui/*`, `Badge`, and `tone()` before adding new visual primitives.
- Do expose loading, empty, disconnected, error, waiting-for-input, and terminal states.
- Do keep keyboard focus visible and live updates announced without stealing focus.
- Don't copy full agent transcripts into ticket activity cards.
- Don't use gradients, oversized marketing typography, or decorative motion inside operational screens.
- Don't encode state by color alone; pair it with text, icons, or labels.

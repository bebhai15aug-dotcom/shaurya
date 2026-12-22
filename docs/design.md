# Shaurya interface design

This note records the reference study and the rules behind the 2026 redesign.

## What makes the Freebuff window feel calm

The reference was the installed Freebuff app (`/Applications/Freebuff.app`), inspected
read-only: its layout, spacing, palette, type scale and panel behaviour. No logos,
trademarks or assets were copied.

- **One working surface.** A single window with three quiet zones: a narrow icon rail,
  one contextual side panel and a centred stage. There are no nested boxes competing
  for attention.
- **A fixed reading column.** Chat and diff content sit in a centred column (about
  720–820 px), so lines stay readable on a wide display. The composer shares that
  width and stays anchored at the bottom.
- **Few surface levels.** Canvas, panel, and a barely lighter hover state. Depth comes
  from 1 px hairlines and small shadows, not from bright cards or large colour blocks.
- **Restrained type.** Small, quiet UI labels (10–12 px), one readable content size
  (13–14 px), mono only for paths, branches, models and code. Weight, not colour,
  carries hierarchy.
- **Generous but structured spacing.** 44–54 px title bar, 34–38 px toolbars, 24 px
  content padding, and short rows inside panels. Nothing is packed edge to edge.
- **One accent.** A single warm accent marks the active tab, the send action and
  running state. Success, danger and warning colours appear only on real state.
- **Progressive disclosure.** Tool calls, reasoning steps and terminal output collapse
  to slim pills. Raw payloads are available on demand, never in the default flow.
- **Motion with intent.** 150–300 ms transitions, a slide-up for menus and the
  terminal, and no decorative animation.

## What Shaurya changed

| Area | Before | Now |
| --- | --- | --- |
| Shell | Separate header, tab strip and history drawer | One title bar with session tabs, project pill, branch and panel toggles |
| Navigation | Cluttered stacked panels | 50 px rail switching Explorer / Sessions, one 258 px panel |
| Chat | Full-width log with raw JSON tool output | 820 px column, user bubbles, collapsible tool and specialist pills |
| Composer | Plain input plus separate route switcher | Glass card with mentions, slash menu and model/provider pill |
| Diffs | Text blocks in the chat | Collapsed diff card plus a CodeMirror merge view with Accept / Reject / Undo |
| Editor | Legacy pane chrome | Tabbed CodeMirror 6 with a breadcrumb toolbar and Save only when dirty |
| Terminal | Always-visible log box | 34 px dock header; the PTY slides up only when opened |
| Settings | Primary/fallback form | Provider cards, protocol, presets and custom OpenAI-compatible endpoints |
| Palette | Mixed greys and hard borders | `#0A0C10` canvas, `#111318` panels, `#181B22` hover, 7% white hairlines |

## Tokens

- Canvas: `#0A0C10`; panel: `#111318`; raised: `#151821`; hover: `#181B22`.
- Hairline: `rgba(255, 255, 255, 0.07)`; stronger divider: `12%`.
- Text: `#F0F2F5` primary, `#AAB0BB` secondary, `#6F7683` faint.
- Accent: warm amber; success: muted green; danger: muted red. All accents are low
  saturation so the window stays neutral.
- Radii: 6–8 px for controls, 10–12 px for popovers, 16–18 px for the composer.
- Type: system UI at 11–13 px; chat at 13.5 px with 1.72 line height; mono for paths.

## Behavioural rules

- The sidebar never stacks two panels at once.
- The chat column and composer always share the same maximum width.
- Every panel has a toggle in the title bar; the terminal only takes space when open.
- No raw JSON in the default timeline. Tool arguments and results are one click away.
- Model and provider are always visible and switchable from the composer.
- Keys stay in Rust-managed `settings.json` (mode `0600`) and are never rendered in full.

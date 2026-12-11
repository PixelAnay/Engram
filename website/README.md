# Engram for Obsidian: website

A dependency-free static site (plain HTML, CSS and JavaScript) for the
Engram Chat Obsidian plugin. No build step.

## Run locally

```powershell
# from this folder
npx serve .
# or
python -m http.server 8000
```

Opening `index.html` from disk also works. Deploy by publishing this folder
with any static host, for example GitHub Pages with the folder as the Pages
source or an upload workflow for `website/`.

## Files

| File | Purpose |
|---|---|
| `index.html` | Page content |
| `styles.css` | Theme and layout |
| `script.js` | Menu, tabs, permission demo, command filter, copy buttons, scrollspy, reveals |
| `assets/screenshot.png` | Real screenshot from `../assets/`, copied so the folder deploys on its own |
| `assets/fonts/lexend.woff2` | Self-hosted Lexend variable font, one file, no network request |

## Design decisions

Built with the antislop rules in place. Read as a product page for
Obsidian users deciding whether to install a plugin, in the style of a
technical field manual: a printed spec sheet rather than a landing page.
Dials: ENERGY 2, RHYTHM 2, MOTION 1.

- **One light theme.** Warm paper ground, ink text, hairline and dashed
  rules. Reason: a notebook product should feel like paper, and a single
  ground keeps the page calm.
- **Sharp corners, everywhere.** `border-radius: 0` is set globally. Reason:
  the dashes and rules already carry the page; rounded cards would soften
  the field-manual structure into a generic SaaS layout.
- **Dashes are the motif.** Section rules, nav underlines, table rows,
  fieldset dividers, code plates, focus-adjacent rules and the favicon all
  use dashes. Reason: a dash reads as an unfinished note, which is the
  product's premise, and it gives the page one repeating detail instead of
  many decorations.
- **Palette from the plugin.** Paper `#f7f5ef`, surface `#fcfbf8`, ink
  `#17150f`, muted `#5b574d`, accent `#4a3ab0`, accent dark `#392b8c`,
  memory `#8a5300` on `#f8efdc`. Accent is a deeper shade of the plugin's
  brand plum so links and buttons pass WCAG AA on paper. Memory amber is
  reserved for the memory file and appears nowhere else.
- **Lexend for display and body, system mono for labels.** Lexend is
  self-hosted from one variable file. Mono is used only for paths, commands
  and small labels, never as a costume.
- **No gradients, glass, shadows, icon grids, pills or decorative dots.**
  Hierarchy comes from type scale, rules and whitespace. The screenshot is
  the only product image, mounted in a double-rule frame with registration
  corners.
- **Copy is short and sourced.** Obsidian requirement, licence and platform
  come from `../manifest.json`. Features, commands, providers, install steps
  and privacy wording come from `../README.md`. No invented numbers,
  testimonials or claims about approval that the plugin does not support.
- **Motion is restrained.** A hero line rise, staggered reveals, hover fills
  and a scroll progress bar. All initial states are behind the `js` class so
  the page reads without JavaScript, and every animation is disabled under
  `prefers-reduced-motion`.
- **Facts use one ledger, one exhibit.** In Memory, Search and Safety the
  facts sit in a wide left ledger with each label above its description, and
  a single example sits centered on the right: the memory file, the model
  list, the permission demo. The wide measure keeps every description to one
  or two lines and the three sections share the same rhythm.
- **Every control works.** The permission radios change the explanation, the
  command filter has a real empty state and clear button, install tabs follow
  the ARIA tabs pattern with arrow, Home and End keys, copy buttons report
  success or failure and restore their label, and the mobile menu closes on
  Escape and after navigation.

## Accessibility

- Skip link, one `h1`, ordered headings, landmarks and a labelled primary
  nav.
- Text pairs checked for WCAG AA: muted on paper 6.6:1, accent on paper
  7.6:1, white on accent 8.3:1, memory on memory background 5.5:1.
- Visible focus rings, 44px minimum targets, labelled form controls, live
  regions for copy and filter status, and `aria-current` on the active nav
  item. Anchor jumps use `scroll-padding-top` so the sticky header never
  covers the target.
- Commands become a single-column list on small screens; the header turns
  into a labelled menu below 760px.
- Without JavaScript both install paths and all permission descriptions
  show, and the filter and copy controls are hidden. Forced-colors mode
  keeps native radios and outlines the active tab and checked option.

## Keeping it in sync

Content mirrors `../README.md` and `../manifest.json`. The site deliberately
shows no version number, so a plugin release needs no copy change here. The
screenshot predates the current release, so it carries no version caption.

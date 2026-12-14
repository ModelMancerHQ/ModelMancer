# Brand

How ModelMancer looks and sounds. The logo and name are covered by [TRADEMARKS.md](../TRADEMARKS.md).

## The mark

A geometric crow perched on three ascending steps. The steps stand for effort: low, medium, high.
The crow is the one that picks the step.

| File | Use |
|---|---|
| `assets/logo-mark.svg` | Light backgrounds |
| `assets/logo-mark-dark.svg` | Dark backgrounds |
| `assets/logo-monochrome.svg` | One colour, follows the text colour (`currentColor`) |
| `assets/icon.svg`, `assets/icon.png` (512 px) | App icon: the mark on a dark rounded tile |
| `assets/favicon.svg` | Browser tab icon, same as the app icon |

- The eye is cut out of the shape, so the background shows through on any colour.
- Keep clear space around the mark of at least the height of the tallest step.
- Do not recolour parts other than as listed here, stretch, rotate, add effects or put it in a different frame.
- Below 24 px use the app icon, not the mark.

## Wordmark

`ModelMancer`: one word, PascalCase, never "Model Mancer" or "Modelmancer".
Set in Plus Jakarta Sans SemiBold (600), letter-spacing −0.02em, to the right of the mark,
vertically centred. The mark's height is about 1.3 times the cap height of the name.

## Colour

| Token | Light | Dark | Use |
|---|---|---|---|
| `--mm-bg` | `#F3F2EE` | `#090D16` | Page background: warm paper |
| `--mm-surface` | `#FBFAF7` | `#111827` | Cards, panels |
| `--mm-border` | `#D9D6CE` | `#1E293B` | Lines, borders |
| `--mm-ink` | `#0C0C0D` | `#F8FAFC` | Text, the mark |
| `--mm-ink-muted` | `#5A606B` | `#94A3B8` | Secondary text |
| `--mm-accent` | `#2563EB` | `#38BDF8` | Links, buttons, the mark's wing and middle step |
| `--mm-accent-hover` | `#1D4ED8` | `#7DD3FC` | Hover |
| `--mm-tier-low` | `#E7E5DF` | `#94A3B8` | Low effort: the lowest step (a fill; text on it is ink) |
| `--mm-tier-med` | `#2563EB` | `#38BDF8` | Medium effort: the middle step |
| `--mm-tier-high` | `#0C0C0D` | `#F8FAFC` | High effort and above: the top step |
| `--mm-terminal` | `#0B0E15` | `#0B0E15` | Terminal panels: commands and picks |
| `--mm-warning` | `#D97706` | `#FBBF24` | Usage and quota warnings |

Text on the accent is white in light mode and `#090D16` in dark mode.

The effort steps are drawn as a staircase, light to ink, with the crow on the step it picked: the same picture as the mark. modelmancer.dev, the license server's pages and the team dashboard all use these colours.

## Social preview

`assets/social-preview.png` (1200 × 630) is the share image of modelmancer.dev and the GitHub social preview: set it in the repository's Settings, General, Social preview.

## Type

- Headings and the wordmark: Plus Jakarta Sans.
- Interface and body text: Inter.
- Model names, costs, commands and terminal output: JetBrains Mono.

All three are open-licensed (SIL OFL). Serve them from our own domain, never from a third-party
font service, so pages make no requests to other parties. Until they are self-hosted, the system font is the fallback.

## Status line

Plain text, no colour codes: the pick in words, then up to two reasons.

```text
Opus high · data migration
```

- No meter and no product name: Claude Code already labels the line with the plugin name, and the line is often cut short, so every character goes to the pick.
- The effort is a word next to the model, which screen readers read correctly.
- At most two reasons. No extra tags.
- When the pick differs from the person's own setting, the line says both, because the app's picker keeps showing the setting: `sending Opus high (your setting: Medium) · data migration`, or `sending Fable high (your setting: Opus medium)` when the model differs. When the setting's effort is unknown (the model's default), only a different model is called out.
- Observe mode reads `would use Opus high` when the pick matches the setting, and `would send Opus high (your setting: Medium)` when it does not; when ModelMancer is off the line reads `off`.
- With `statusCost` on, the task's estimate is added as `· ~$0.40`: two decimals, `~` because it is an estimate, and nothing at all when there is no estimate.

## Voice

Concise, calm and factual: a trusted senior engineer explaining a choice. Say what was picked and why
in a few words. No hype, no exclamation marks, no cartoon tone. Warnings say what is tight and what to do.

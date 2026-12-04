# Visual refresh

Status: The Signal is the shipped palette (it replaced Nova). No approval, routing, or schema change.

## Palette

The signature palette is The Signal. Paper is `#F7F6F2`, ink and the navigation bar are emerald black `#0B1F17`, and white is `#FFFFFF`. Signal lime `#B6F03C` is the logo dot and a dark-surface accent. It is not used as text on paper, white, or the soft tint. Light-mode accent text is a deep green (`#0F5132`) with white button text. Dark mode uses emerald surfaces and lime accent text with emerald button text.

Primary buttons use a same-family gradient (deep greens in light, lime in dark) so the button label stays above 4.5:1. Badges, meters, charts, and body text stay a solid color. Body ink on paper is above 7:1. Secondary text and accents stay above 4.5:1. Status is never color alone: badges keep their words, and the approval rail is only a second cue.

An industry accent changes only the accent hue. The paper, ink, and type stay the same. Light and dark still follow the system, or the explicit choice in Settings and the profile menu.

## Type, space, motion

The UI face is Outfit (SemiBold for the wordmark and headings). Body type is 18px. Settings, under Appearance, offers 18, 20, and 22 next to light and dark. The choice is stored in this browser and applied before first paint. Small labels stay at least 16px. Controls stay at least 44px. The chat-first layout keeps its wide gaps. Motion is a short rise with no fade. `prefers-reduced-motion` still turns animation off.

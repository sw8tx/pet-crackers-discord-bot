# Pet Crackers system banner set · v3

Seven distinct image banners extend the existing community-v2 visual identity
to the member, support, application, ideas, game, health, and safety panels.
Each uses the original lavender cube cat, midnight violet backdrop, high-contrast
ivory lettering, and a different scene in restrained mint, lavender, and gold.

## Files

All delivery images are opaque, static WebP, 1200 × 400 pixels (3:1), encoded
at quality 92 and method 6. The seven files total 265,054 bytes (about 259 KiB).

| File | Exact title | Scene | Bytes |
| --- | --- | --- | ---: |
| `member-hub.webp` | Member Hub | Cat, mint rabbit, paw badge | 37,246 |
| `support.webp` | Support Desk | Headset and heart chat bubble | 40,182 |
| `applications.webp` | Join the Team | Clipboard and gold star | 38,032 |
| `suggestions.webp` | Your Ideas | Bulb and mint sketchpad | 38,828 |
| `game-status.webp` | Game Status | Controller and floating island | 36,808 |
| `server-health.webp` | Server Health | Mint shield and ivory checkmark | 35,720 |
| `server-safety.webp` | Server Safety | Lavender shield and gold padlock | 38,238 |

## Source and production

Created on 2026-12-08 with the built-in `image_gen.imagegen` tool, one generation
per asset. The existing `assets/panels/community-v2/creator.webp` was inspected
and supplied as the visual reference for all seven generations. Original PNG
outputs were exactly 2172 × 724 pixels. Pillow was used only for proportional
LANCZOS resizing and WebP encoding; no artwork was painted or composed by code.

`design-source.json` records every exact generation prompt, the reference,
generation identifier, source and delivery dimensions, byte count, and SHA-256
checksum. Lettering is part of the raster images. Existing community-v2 images
and the original transparent Rules banner are preserved.

## Review and usage

All seven final WebP images were visually inspected for exact title spelling,
safe margins, coherent mascot identity, legibility, and intact compositions.
Each file was decoded successfully with Pillow and is under 41 KB. The 3:1
source ratio was preserved exactly, with no crop or distortion.

These are decorative headers. Discord buttons, forms, status information, and
messages remain native content beneath them. Game Status contains no live
values or release date; Server Health contains no dynamic health claim.
The public game state remains Coming Soon until a real game is connected.

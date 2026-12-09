# Verified artwork replacement

This is a narrowly scoped, irreversible replacement of the *bot-owned* pc_verified Discord emoji, explicitly requested by the server owner.

- Original 25 icons and the other nine expansion icons remain untouched.
- The new image comes from `assets/emotes/pet-crackers-verified-1/pc_verified.webp`, WebP 96x96 with a fixed hash and byte count.
- Discord cannot update a custom emoji's image in place; the bot first creates `pc_verified_new`, then removes **only the saved bot-owned old pc_verified ID**, then renames the new emoji to `pc_verified`. Old messages referring to the removed emoji ID may no longer render it.
- A separate persistent intent (`emoji-verified-refresh.json`) prevents accidental duplicate uploads after uncertain Discord responses, and the feature is not repeated after completion.
- A third-party name collision, missing permissions, invalid history, insufficient capacity or unknown create outcome stops without deleting the old Verified icon.
- An absent or incomplete original ten-pack blocks replacement until it completes. Never bypass saved guild binding.
- Other emojis, messages, channels, panel banners and user records are not deleted.

New release: 2026.12.09.3.

# Known limitations

## The important ones

1. **Nothing has been tested on live marketplace accounts.** See `INTEGRATION_STATUS.md` for a safe first test.
2. **Double sales can still happen.** Two buyers can pay within seconds, and marketplaces report sales late. Backroom narrows that window and warns you at once. It can't close it.
3. **Poshmark, Mercari, Facebook, Depop and Vinted have no way to report sales.** With hands-free mode, your browser looks at their sold pages every 15 minutes. Without it, record each sale yourself right away.
4. **It only works while your PC is on, awake and online.** It catches up afterwards.
5. **Hands-free mode can cost you an account.** It appears to break the rules on every marketplace it covers. See `MARKETPLACE_RULES.md`. It's off until you turn it on, for each marketplace separately.
6. **Hands-free mode will break sometimes.** It finds buttons by what they say. When a site changes, it stops and hands you the half-finished form instead of guessing.
7. **It never solves CAPTCHAs.** It pauses that marketplace and alerts you. Finish the check in Backroom's window and it carries on by itself.

## Connections

- eBay can turn down a developer application. If it does, use eBay through the extension.
- Etsy has no API for messages or offers. Items must be handmade, supplies, or 20+ years old.
- Depop's API is by invitation.
- eBay can leave out orders that are committed but unpaid.
- Marketplaces change pages and APIs, so a connection can break until it's updated.

## Phone

- Works on your home Wi-Fi without encryption. Don't turn it on for public networks. For access away from home, a private network tool such as Tailscale avoids opening your router.
- Phone alerts use the free ntfy app, because browsers only allow built-in push over HTTPS.
- If the PC goes offline while a page is open, typed drafts are kept on the phone. You can't open Backroom fresh until the PC is back.

## Money

- Default fees are estimates from late 2026 and vary by category and account. Edit them in Settings.
- Profit uses estimated fees until a marketplace reports real ones. Analytics shows how many orders that affects.
- The tax summary organizes records. It isn't tax advice and doesn't replace a preparer.
- Changing currency changes the symbol and converts nothing. One business uses one currency.

## Photos

- Background removal works by color, so busy backgrounds need touch-up with the brush.
- HEIC photos open only in browsers that support them. Most phones convert to JPG when you choose a photo in the browser.

## Moving from Flyp

- No public documentation of a full Flyp inventory export was found. Reviews mention an analytics export and a Facebook-format file. Importing straight from your marketplaces is usually the better route; CSV files import with column matching.

## Not verified here

- The Windows start scripts were written on Linux and haven't been run on Windows.
- Screen readers: automated accessibility checks were run, not a full session with one.
- The money, stock and security code has broad automated tests, but the independent reviews planned for it were only partly finished. Check the first few orders and the profit numbers by hand.
- Photo editing, background removal, label printing and the import screens were built and opened, but not clicked through end to end.

## Home server

- The container images haven't been built or run yet: this was written where base images couldn't be downloaded. Their startup script, the in-memory screen, automatic pairing and recovery after a crash were run directly on Linux and worked. `install.sh` and Tailscale haven't been run.
- The server's browser is signed in to the seller's marketplaces. Anyone who can open its screen can use those accounts. Only devices on your Tailscale can reach it, and the link holds its password, so don't forward the link.
- A server can't report its own death. Set up the outside check in Settings, Home server and help.

## Help requests

- They leave by email, so they need a mail account and app password in Settings, Notifications. Until then they're saved and waiting.
- Backroom sends requests but doesn't read replies. Answers go to the person's email if they gave one under My alerts.
- Technical details are cleaned of emails, phone numbers, street addresses and keys by pattern. People can still type private things into the message itself.

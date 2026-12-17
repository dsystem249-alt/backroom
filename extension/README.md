# Backroom helper (Chrome and Edge)

Helps on marketplaces that don't offer a connection to individual sellers. It fills in forms and shows you where to click. You press Publish, Delete and Share yourself, or turn on **hands-free mode** per marketplace in Backroom's settings and it does the clicking in its own window.

**Testing status:** tested in Chromium against practice copies of marketplace pages. It has **not** been tested on the live, signed-in eBay, Poshmark, Mercari, Facebook, Etsy, Depop or Vinted sites. Sites change often; when a field isn't found, the panel says so and gives you a Copy button.

## Install
1. Open `chrome://extensions` (or `edge://extensions`) and turn on **Developer mode**.
2. Choose **Load unpacked** and pick this `extension` folder. Keep the folder where it is.
3. In Backroom, open Settings, then Browser extension, and make a pairing code.
4. Click the extension's icon, enter the code and choose **Connect**. Codes work once and last 10 minutes.

## What it does
- **List:** open a waiting task from the popup, press *Fill this form*, check it, publish. The new listing's link is saved when the page clearly matches; otherwise it asks.
- **Remove:** a listing counts as removed only when its page says so or you confirm it.
- **Import:** sends the listing, listings or sales you can see to Backroom for review. Nothing is added before you approve it.
- **Share (Poshmark):** scrolls to and highlights the next listing. You press Share. It stops at your daily limit.
- **Vinted:** copy buttons only. Vinted restricts accounts that use automated tools, so it stays this way unless you turn on hands-free mode.

## What it never does
Solve or skip human checks, sign in for you, work on a marketplace you haven't switched on, post the same thing twice, or send data anywhere except your own Backroom address. Marketplaces set their own rules on tools like this, and hands-free mode can get an account limited, so using it is your decision.

## Files
`background.js` talks to Backroom and runs the hands-free queue; `lib/auto.js` does the clicking; `panel.js` is the side panel; `lib/match.js` finds and fills fields; `lib/read.js` reads the open page.

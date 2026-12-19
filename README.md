# Backroom

A command center for a reselling business that runs on your own PC. Inventory, listings, orders, messages, offers, automation, analytics and expenses in one place. No subscription, no item limits, no AI account, and your data stays in a folder you own.

**Setting this up for someone else, or want it running all day?** Use the home server version: `docs/SERVER.md`.

## First-time setup

Create your local admin profile and choose where you sell. Backroom walks through each shop separately. Selecting or clearing a shop in this checklist leaves the actual account alone. **Save for later** puts a **Resume setup** button on Home. Admins can reopen the guide from **Settings → Marketplaces → Set up accounts**.

- For eBay or Etsy, use your own app keys or the browser helper. For Depop, use the helper unless you have approved partner credentials. Sign in on the marketplace and only paste the return address into your own Backroom installation. Use **Test connection**, then check your listing defaults.
- For browser assistance, pair Chrome or Edge once on the computer running Backroom. Open each seller page in that browser and confirm you see the correct account. Vinted uses copy and paste. Backroom checks the pairing and relies on you to confirm the website login.
- You can skip a shop or start with inventory alone. Review each listing before enabling automatic actions. See [the connection guide](docs/MARKETPLACE_SETUP.md) for more detail.

The shareable practice shop only uses sample accounts. Keep real keys, passwords, receipts and customer details out of the demo.

## Install on a PC (Windows, about 3 minutes)

1. Install **Node.js LTS** (version 22.13 or newer) from https://nodejs.org. Accept the defaults.
2. Unzip this folder somewhere permanent, such as `Documents\Backroom`.
3. Double-click **Start Backroom.bat**. Your browser opens `http://127.0.0.1:4780`.
4. Create your login and follow the setup steps.

Nothing else to download: the app has no other runtime dependencies and the interface is already built.

On a Mac, open `Start Backroom.command`. On Linux, run `./start.sh`.

**Keep it running.** Order checks and automatic delisting only happen while the PC is awake and Backroom is running. Double-click **Run at sign-in.bat** to start it with Windows, and set the PC not to sleep. After sleep or a restart it catches up on its own.

## Add the browser extension

Poshmark, Mercari, Facebook Marketplace, Depop and Vinted don't offer ordinary sellers an API, so the extension does the typing. You can press the final button yourself, or turn on hands-free mode and let it do everything, the way Flyp does.

**Before you turn on hands-free mode,** read [what each marketplace allows](docs/MARKETPLACE_RULES.md). Most ban automation and can close an account over it, and Vinted doesn't allow US resellers.

1. In Chrome or Edge open `chrome://extensions` and turn on **Developer mode**.
2. Choose **Load unpacked** and pick the `extension` folder.
3. In Backroom, open Settings, Browser and hands-free, and get a pairing code. Type it into the extension.

## Use it on your phone

Turn on **Phone access** in Settings. Backroom shows an address to open on your phone while it's on the same Wi-Fi. Windows may ask to allow Node.js through the firewall; allow **Private networks** only.

## Where your data is

Everything is in the `data` folder. Keep a second backup on another drive: Settings, Backups, Second backup folder.

## Taxes

Keep recording sales as usual. Backroom builds the annual summary in the background. Open **More → Taxes** on the seller’s phone to check missing costs, attach receipts, confirm fees or print a summary. An admin can open **Taxes → Download tax folder** to save seven CSV reports and the attached receipts for one year. See [how the totals work](docs/USER_GUIDE.md#taxes).

## Updating from v3

1. In **Settings → Backups**, download a full backup. Stop Backroom and keep a copy of the old folder, including its data, in case you need to go back.
2. On a PC, replace the application files while keeping the entire `data` folder in place. For a home server, follow [the server update steps](docs/SERVER.md#updates) and keep `deploy/data` and the server configuration.
3. Start Backroom. The first start upgrades the database. Reload the extension on the browser’s extensions page and refresh any open Backroom tabs.
4. Check **Settings → Home server and help → Email them to** if you want help requests by email. New installations leave the recipient blank. Saved settings carry over.

Restoring a backup puts pending listing work on hold. Check each marketplace before retrying a task so you don’t repeat a listing that already went live.

## Documents

| File | What's in it |
|---|---|
| `docs/SERVER.md` | Home server: install, phones, alerts, updates |
| `docs/SELLER_CARD.md` | One page for the person who sells |
| `docs/USER_GUIDE.md` | How to do everything |
| `docs/MARKETPLACE_SETUP.md` | Getting eBay and Etsy keys |
| [`docs/MARKETPLACE_RULES.md`](docs/MARKETPLACE_RULES.md) | What each marketplace allows: reselling, bots and automation |
| `docs/INTEGRATION_STATUS.md` | What works on each marketplace today |
| `docs/PARITY.md` | Feature by feature against Flyp |
| `docs/LIMITATIONS.md` | What it can't do, and why |
| `docs/DEVELOPER.md` | Architecture, adding a marketplace, tests |
| `docs/FUTURE.md` | Barcode and warehouse plans |

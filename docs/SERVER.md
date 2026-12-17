# Backroom on a home server

For running Backroom all day at the seller's house, with phones as the way in.

## What you need

- A computer that can stay on: an old laptop or a small PC with 8 GB of memory and about 20 GB free. Intel or AMD is the safest choice.
- Ubuntu Server 24.04 or Debian 12, installed fresh. Plug it into the router if you can.
- A free Tailscale account. In its admin page, under DNS, turn on **MagicDNS** and **HTTPS certificates**.

Put it at the seller's house, so marketplaces see the internet address they're used to.

## Try it on a Mac first

With Docker Desktop running:

```
cd Backroom/deploy
./try.sh
```

It builds everything and prints two addresses: Backroom, and the screen of its browser. `docker compose down` stops it.

## Install

```
cd Backroom/deploy
sudo ./install.sh
```

What it does: installs Docker (runs each part in its own box) and Tailscale (a private network between your devices), builds Backroom and its browser, and gives you an `https://` address that only your devices can open. Nothing is opened on the router. Running it again is safe.

## First setup, about 20 minutes

1. Open the address it printed and create **your** login. You're the admin.
2. **Settings, Login and household, Add person**: make the seller's login and leave it on "Sells things".
3. **Settings, Notifications, By email**: add a mail server and app password. Help requests and email alerts use it. For Gmail: `smtp.gmail.com`, port 465, and an app password from your Google account.
4. **Settings, Home server and help**: set **Email them to** for help requests. Open the server's browser and sign in to each marketplace. Let the seller type their own passwords. Then follow the steps there for the offline alert.
5. **Settings, Marketplaces**: turn on the ones they use.
6. **Settings, Browser and hands-free**: switch on one marketplace, list one cheap item, and watch it in the server's browser. Add the next marketplace when that works. Talk this over with the seller first: marketplaces can limit accounts that use automated tools.

## The seller's phone

1. Install Tailscale and sign in. Use your account, or invite theirs to your network.
2. Open the Backroom address, sign in, then "Add to Home screen".
3. In Backroom: **More, Settings, My alerts**. Install ntfy, add the topic shown, and send a test.

## Moving data from a PC

On the PC: **Settings, Backups, Download everything**. On the server: **Settings, Backups, Restore from a file**. Marketplace keys are never in backups, so add those again.

## Updates

```
sudo ./update.sh
```

It copies the data first and goes back to the old version by itself if the new one won't start.

## When something's off

| You see | Try |
|---|---|
| The address won't open | Is Tailscale on, on that phone? Is the server on? |
| "Your browser isn't checking in" | `sudo docker compose restart browser` |
| A marketplace is signed out | Open the server's browser and sign in. Work carries on by itself |
| Anything else | `sudo docker compose logs --tail 100` in the `deploy` folder |

Data lives in `deploy/data`, nightly backups in the folder you chose. Put that folder on a second drive.

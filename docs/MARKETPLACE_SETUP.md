# Connecting eBay, Etsy and Depop

These three marketplaces have official ways for software to work with your shop. Connecting takes about 10 to 20 minutes each, once. Poshmark, Mercari, Facebook Marketplace and Vinted don't offer this to individual US sellers, so they use the browser extension and you press the final button.

**Please read first.** These connections were written from each marketplace's published instructions and tested against stand-in servers. They have **not** been run against a live seller account. When you connect for the first time:

1. Connect one marketplace.
2. Import your listings and compare a few with the website.
3. Publish one inexpensive item, check it on the website, change its price, then remove it.
4. Only then turn on bulk publishing and automatic removal.

Keys are encrypted on your PC. They are not included in backups, so you reconnect after moving to a new PC. Never send your keys to anyone, and never type your marketplace password into Backroom. You only ever type it on the marketplace's own website.

## eBay

You need an eBay seller account and a free eBay developer account. eBay reviews developer sign-ups and sometimes declines them. If yours is declined, use the browser extension for eBay.

### 1. Get your keys

1. Go to developer.ebay.com and register. Use the same email as your selling account if you can.
2. When approved, open **Application Keysets** and enter a name such as `Backroom`.
3. Under **Production**, choose **Create a keyset**. Don't use Sandbox: that is a test site with no real listings.
4. eBay asks about account-deletion notifications before it turns the keyset on. If you only use Backroom for your own account, choose the exemption and say that you don't store other eBay users' data for resale or sharing. Read eBay's wording and answer for your own situation, since Backroom does keep your own orders' buyer names and addresses on your PC.
5. Keep the page open. You'll copy **App ID (Client ID)** and **Cert ID (Client Secret)**.

### 2. Get your RuName

1. Next to the App ID, choose **User Tokens**, then **Get a Token from eBay via Your Application**.
2. Add a redirect URL entry. Fill in the display title and a privacy policy address. Leave the accepted and declined addresses on eBay's default page.
3. Make sure **OAuth** is selected, then save.
4. Copy the **RuName**. It looks like `Your_Name-YourName-Backro-abcdef`. It is a name, not a web address.

### 3. Connect

1. In Backroom, open **Settings, Marketplaces, eBay** and paste the App ID, Cert ID and RuName.
2. Choose **Sign in to eBay**, sign in on eBay's page and agree.
3. You land on an eBay page that says the sign-in finished. Copy the **whole address** from the address bar and paste it into Backroom. The code in it lasts about 5 minutes.

### 4. Choose selling defaults

eBay needs a shipping, payment and return policy. If the lists in Backroom are empty:

1. On eBay, open **Account settings, Business policies**. If it isn't there, search eBay help for "opt in to business policies".
2. Create one of each, then reload the page in Backroom.
3. Enter the ZIP code you ship from.

### Good to know

- eBay picks a category from your title if you don't choose one. Check it on the first listing.
- Some categories need extra details such as Style or Department. Backroom tells you which are missing.
- Listings you created on eBay's website can be imported, repriced and ended from Backroom.
- Offers to interested buyers must be at least 5% off, and eBay decides which listings qualify.
- eBay only shares an order once checkout is complete. An item that is committed but unpaid may appear late or not at all.
- Returns are tracked by hand in Backroom, with a link to the order.

## Etsy

You need an active Etsy shop in good standing. Etsy has a **Seller App** type for people building a tool for their own shop, and says eligible sellers are approved within minutes.

Etsy only allows handmade items, craft supplies, and vintage items at least 20 years old. Backroom stops items that don't qualify. Etsy charges a listing fee each time a listing goes live.

### 1. Create the app

1. Sign in to Etsy as the shop owner and go to etsy.com/developers.
2. Choose to create a new app and pick **Seller App**. Name it something like `My shop tool`. Don't use "Etsy" in the name.
3. For the callback address, enter exactly this, with no slash at the end:
   `https://localhost/backroom/etsy`
4. Save, then copy the **Keystring** and **Shared secret** from **Your Apps**.

### 2. Connect

1. In Backroom, open **Settings, Marketplaces, Etsy** and paste both values.
2. Choose **Sign in to Etsy** and allow access.
3. Your browser then shows **"This site can't be reached"**. That is expected. The address bar has what Backroom needs.
4. Copy the whole address and paste it into Backroom.

### 3. Choose shop defaults

Choose a shipping profile, return policy and processing time. If a list is empty, create it in Etsy's **Settings** first.

### Good to know

- Each item needs "who made it" and "when" before it can go on Etsy.
- Listings with variations can be imported and removed, but change their price or quantity on Etsy.
- Removing a listing deactivates it, so you can bring it back.
- Etsy doesn't offer buyer messages, offers or return cases to seller tools. Use Backroom's links.
- Etsy's sign-in lasts 90 days without use. If Backroom has been off longer than that, sign in again.

## Depop

Depop's connection is **by invitation**. Until you're approved, use the browser extension.

1. Email developers@depop.com. Include your shop name, roughly how many items you list and sell each month, and that you want to manage your own shop's listings and orders with the Selling API.
2. If approved, Depop gives you either an **API key**, or a **client ID and secret**.
3. For an API key: paste it in **Settings, Marketplaces, Depop**. You're done.
4. For a client ID and secret: give Depop this redirect address, `https://localhost/backroom/depop`, then connect the same way as Etsy, including the page that can't be reached.

### Good to know

- Depop loads photos from public web addresses, which your PC doesn't have. You finish each new listing with the extension, then Backroom handles price, orders and removal.
- Items that sell elsewhere are **marked as sold**, as Depop asks. Items you remove for other reasons are deleted.
- Price and removal need a SKU on the Depop listing. Without one, Backroom gives you a link to do it yourself.

## If something goes wrong

| What you see | What to do |
| --- | --- |
| "Needs you to sign in again" | Open Settings, Marketplaces and sign in. Waiting work continues by itself. |
| "That address is from a different sign-in attempt" | Start again from the Sign in button, then paste the newest address. |
| "Didn't allow this" | The key lacks permission. Check it is a Production key (eBay) or a Seller App for this shop (Etsy). |
| "Asked Backroom to slow down" | Nothing. Backroom waits and tries again. |
| "Hasn't confirmed yet" | Backroom checks again before repeating anything. Look at the marketplace if it continues. |

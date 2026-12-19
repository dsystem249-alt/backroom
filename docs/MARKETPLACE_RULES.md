# Marketplace rules on resellers and automation

What each marketplace allows, and what that means for Backroom. Checked **December 19, 2026**, for sellers in the **US**. Rules change, so check the linked page before relying on a row. This isn't legal advice.

**The short version:** official API connections are the safe way to automate. Hands-free mode appears to break the rules on every marketplace it covers. Vinted doesn't allow US resellers at all.

## At a glance

| Marketplace | Reselling | Bots and automation | Recommended in Backroom |
|---|---|---|---|
| eBay | No ban found | Banned without eBay's permission. Official listing APIs are offered | API only |
| Etsy | Mostly not allowed. Vintage (20+ years) and craft supplies are the main exceptions | Automation and browser extensions need written approval. A Seller App is offered for your own shop | API only, for eligible items |
| Depop | No ban found | Bots are banned. Crosslisting tools are allowed, with conditions | API, once Depop approves you |
| Poshmark | No ban found | "Unauthorized programs or other forms of automation" are banned | By hand |
| Mercari | No ban found. No business accounts | Robots and "other automated means" are banned | By hand |
| Facebook Marketplace | Meant for consumer-to-consumer sales | Scripts that automate actions are banned outside Meta's APIs | By hand |
| Vinted | Not allowed for US sellers | External software, including bots, is banned | Don't use |

**By hand** means Backroom prepares the text and photos, and a person does every step on the marketplace, including taking sold items down.

## Each marketplace

### eBay

- The [User Agreement](https://www.ebay.com/help/policies/member-behaviour-policies/user-agreement?id=4259) (section 3) bans using "any robot, spider, scraper, data mining tools, data gathering and extraction tools, or other automated means" to access eBay "except with the prior express permission of eBay". It names AI agents that place orders.
- eBay publishes [APIs for creating and managing listings](https://developer.ebay.com/develop/api/sell/inventory_api). They need a developer account.
- eBay can limit, suspend or end an account, and remove or demote its listings.

### Etsy

- [Reselling isn't allowed](https://help.etsy.com/hc/en-us/articles/23948763872151-Does-Etsy-Allow-Drop-Shipping-or-Reselling), apart from items the seller handpicked or sourced, such as vintage. [Vintage](https://www.etsy.com/legal/policy/vintage-items-on-etsy/242665563649) means at least 20 years old. Craft supplies can be commercially made.
- The [API terms](https://www.etsy.com/legal/api/) ban using automated systems or browser extensions to access, analyze or scrape Etsy without written approval.
- A [Seller App](https://developers.etsy.com/documentation/) connects your own shop. An app used by other sellers needs commercial approval.

### Depop

- The terms ban "any bots or other third party software on the Service".
- They also say you may list the same items elsewhere, including through crosslisting tools, if you follow the terms, remove the item promptly when it sells elsewhere, and accept responsibility if it sells twice.
- How those two rules apply to a browser extension isn't clear. The [Selling API](https://partnerapi.depop.com/api-docs/) is the clear route, and Depop has to approve you.
- **New US terms start January 1, 2027.** They reportedly keep the crosslisting permission, add a ban on AI agents that place orders, and let Depop end an account at any time. See [this summary](https://www.valueaddedresource.net/depop-us-terms-january-2027/).

### Poshmark

- The [Community Guidelines](https://poshmark.com/community_guidelines) say: "we don't allow Poshers to use unauthorized programs or other forms of automation to participate on Poshmark." That covers automatic sharing and following.
- "Excessively reposting the same item for sale" counts as spam.
- Poshmark can remove listings, restrict an account, or close it without notice.

### Mercari

- The [Prohibited Conduct page](https://www.mercari.com/help_center/article/341) bans any "robot, spambot, spider, crawler, scraper or other automated means or interface not provided by us".
- The [terms](https://www.mercari.com/us/help_center/topics/trust/policies/terms-of-service/) describe a consumer-to-consumer marketplace with one account per person or entity and no business accounts.
- Mercari can close an account and hold its balance for up to 90 days, which can be extended to 180.

### Facebook Marketplace

- Meta's [automation rules](https://developers.facebook.com/docs/development/terms-and-policies/automated-data-collection/) ban scripts that automate actions outside its APIs. That page is mainly about collecting data, so applying it to posting listings is our reading.
- The [commerce policy](https://www.facebook.com/policies_center/commerce) says Marketplace "is intended for consumer-to-consumer sales".
- Meta can remove listings, end Marketplace access, or disable the whole Facebook account.

### Vinted

- [Standard accounts can't sell professionally](https://www.vinted.com/help/1120-commercial-selling). That includes buying items and reselling them at a profit.
- Businesses need [Vinted Pro](https://www.vinted.com/help/3/918-vinted-pro-service), which isn't offered in the US.
- The [terms](https://www.vinted.com/terms-and-conditions) (section 6) ban "any kind of external software tools", including bots, and deleting and relisting the same item repeatedly.
- Vinted can block an account for good and refuse a new one.

## What this means for Backroom's features

| Feature | Where it stands |
|---|---|
| API connections | The route the marketplaces provide. Follow each API's own terms |
| Copying text and photos by hand | Lowest risk. Nothing automated touches the marketplace |
| Extension fills in a form, you post | Gray area. Some rules are broad enough to cover it |
| Hands-free posting, editing and removal | Conflicts with the rules above |
| Hands-free checks of sold pages | Also automated access, however slow the timer is |
| Automatic sharing, following and offers to likers | Conflicts with the rules above. Poshmark's is the clearest |
| Relisting the same item often | Poshmark and Vinted restrict it even by hand |

## Proposed changes

These are suggestions. Backroom doesn't work this way yet.

1. Hide Vinted for US sellers.
2. Offer only the API connection for eBay and Etsy.
3. Turn hands-free mode off for the rest, or show the marketplace's rule before it can be switched on.
4. Use sale emails as the trigger for marketplaces without an API. They arrive in the seller's own inbox, so Backroom doesn't have to touch the marketplace.

On marketplaces without an API, a person has to remove a sold item. For one-of-a-kind items, the safest mix is API marketplaces plus at most one other.

## How this was checked

- **Read on the official page, though not always the whole page:** eBay's User Agreement, Meta's automation and commerce pages, Poshmark's guidelines, Mercari's terms, Vinted's terms.
- **From search excerpts of the official page:** Etsy's rules, eBay's API pages, Mercari's Prohibited Conduct page, Vinted's commercial selling and Pro pages. Open these before relying on the exact wording.
- **From a news article quoting the terms:** Depop.
- **Not found:** any marketplace statement on extensions that only fill in forms. Ask the marketplace's support team if it matters to you.
- "No ban found" means none turned up in the parts we read. It doesn't mean reselling is officially approved.

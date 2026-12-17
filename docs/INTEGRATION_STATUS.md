# Marketplace integration status

**No marketplace has been tested with a live account yet.** That needs your own sign-ins. Until you connect one and test a single cheap item, treat every row as "built, not proven live".

| | eBay | Etsy | Depop | Poshmark | Mercari | Facebook | Vinted |
|---|---|---|---|---|---|---|---|
| How it connects | Official API | Official API | API by invitation, otherwise extension | Extension | Extension | Extension | Copy panel |
| What you need | Free developer keys | Seller App keys, active shop | Approval from Depop | Extension | Extension | Extension | Extension |
| List an item | Automatic | Automatic | Your click | Your click | Your click | Your click | Copy and paste |
| Change price | Automatic | Automatic | Automatic with API | Your click | Your click | Your click | Your click |
| Remove a listing | Automatic | Automatic | Automatic with API | Your click | Your click | Your click | Your click |
| Confirm it's gone | Automatic | Automatic | Automatic with API | Page check or you | Page check or you | Page check or you | Page check or you |
| Notice a sale | Every few minutes | Every few minutes | Every few minutes with API | You record it | You record it | You record it | You record it |
| Send tracking | Automatic | Automatic | Automatic with API | By hand | By hand | By hand | By hand |
| Offers | Automatic | No API | By hand | By hand | By hand | By hand | By hand |
| Messages | Automatic | No API | By hand | By hand | By hand | By hand | By hand |
| Payouts | Automatic, least certain part | By hand | By hand | By hand | By hand | By hand | By hand |
| Returns | By hand | By hand | By hand | By hand | By hand | By hand | By hand |

## Hands-free mode

Where the table says "Your click" or "You record it", hands-free mode does it for you through your own signed-in browser: listing, price, text and quantity changes, removal, checking that it's gone, finding sales, offers to likers, and Poshmark sharing and following. Turn it on per marketplace in Settings, Browser and hands-free. Offers from buyers, messages and tracking still need you on those sites.

"By hand" means Backroom has a place to record it and a link to the right page.

## What was tested, and how

- Official API code: against local stand-in servers that mimic each marketplace's published format.
- Extension: in real Chromium, against practice copies of sell, listing and sold pages. Hands-free mode was tested the same way, on a stand-in Poshmark only: posting through menus and pop-ups, repricing, removing, offers, sharing, following, sale checks and stopping at a human check. Live pages will differ, and fields it can't find get a Copy button.
- Everything else: against the practice marketplaces in Backroom, which can be told to fail, time out, sign you out, or claim a listing is gone when it isn't.

## First live test for each marketplace

1. Connect it in Settings, Marketplaces.
2. Import, and compare three items with the website.
3. List one cheap item. Check it on the site.
4. Change its price. Check again.
5. Remove it. Check it's gone.
6. Then use bulk listing.

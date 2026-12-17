# Backroom internal contract
App name **Backroom**. Node ≥22.13, ESM JS, ZERO runtime npm deps (server). React 19 + Vite, prebuilt to `web/dist` and shipped. Money = integer cents everywhere incl. API. Times ISO UTC. `server/migrations/001_init.sql` is the schema source of truth (status value lists below).
Never claim a marketplace action worked without confirmation. Never bypass CAPTCHA / ToS blocks. No AI.

## Status values
- listing.status: draft, publishing, active, update_pending, reserved, sold, delisting, delisted, failed, attention ("not_listed" = no row)
- order_status: new, sold, reserved, completed, canceled, return_requested, returned, disputed
- payment_status: awaiting, pending, confirmed, failed, partially_refunded, refunded
- fulfillment_status: awaiting_payment, ready, packing, packed, label_created, shipped, in_transit, delivered, exception
- payout_status: not_eligible, pending, processing, received, on_hold, failed
- job.status: queued, running, needs_you, blocked (marketplace sign-in expired / paused), succeeded, failed, cancelled
- job.type: publish, update, delist, set_quantity, verify, sync_orders, sync_listings, sync_offers, sync_messages, ship, offer_respond, message_send, offers_to_likers, share_session
- offer.status: pending, accepted, declined, countered, expired, sent, withdrawn ; payout etc as above
- item computed status: unlisted, listed, reserved, sold, out_of_stock, archived
- connection.mode: api | assisted | practice ; connection.status: off, ok, expired, error, setup
- order_items.state: reserved, shipped, released, returned, oversold, unmatched, history

## Context (server/core/context.js, class Context)
`new Context({dir, practice=false})` → `ctx.{dir,practice,db,vault,settings,audit,pricing,notify,inventory,photos,listings,jobs,orders,offers,messages,connections,automations,analytics,expenses,importer,backup,templates,home}`, `ctx.emit(topic, data?)` (SSE topics: items, listings, orders, offers, messages, notifications, jobs, connections, automations, expenses), `ctx.closed`, `ctx.close()`. Every service is `new Svc(ctx)` in its own file; constructors may only touch ctx.db/settings already created before them; cross-calls happen lazily. Real data lives in `<data>/real`, practice data in `<data>/practice` (separate DB; marketplaces there are all simulated, always labeled "Practice").
All user-fixable errors: `throw new AppError(msg, status, {code})`. Marketplace errors: `MarketError(msg, 'retry'|'auth'|'fatal'|'rate')`. Plain English messages, no jargon.

## Adapter interface (server/adapters/<id>.js; registry server/adapters/index.js `adapterFor(ctx, marketplace)`)
`export default class X { constructor(ctx, marketplace, conn /* {creds, config, saveCreds(creds), saveConfig(cfg)} */) ; static capabilities = {publish:'api'|'assisted'|'manual'|'none', update, price, quantity, end, verify, orders, payment, shipping, offers, offer_respond, likers, messages, message_send, returns, payouts, fees, import, share} }`
- `async publish(L)` → `{status:'active', externalId, url, meta}` or `{needsYou:true, url, instructions}`; L = `{listing, item, title, description, price, quantity, photos:[{file,path}], category, condition, overrides}`. Must be idempotent on retry (look at listing.meta / SKU first). May call `L.saveMeta(obj)` mid-way.
- `async update(L, changes)` , `async setQuantity(L, n)`, `async end(L)` , `async verify(L)` → `{state:'active'|'ended'|'sold'|'unknown', price?, quantity?}`
- `async fetchOrders(sinceIso)` → array of normalized orders: `{external_id, buyer, ship_to, sold_at, paid_at, payment_status, order_status, fulfillment_status?, ship_by, carrier, tracking, subtotal, shipping_charged, discount, tax, marketplace_fee?, processing_fee?, fees_known:boolean, shipping_cost?, refunded, payout_status?, payout_amount?, payout_at?, url, lines:[{external_listing_id, sku, title, quantity, unit_price}]}`
- `async fetchListings()` → `[{external_id,url,title,description,price,quantity,sku,condition,category,brand,size,color,photos:[url],status,listed_at}]`
- `async fetchOffers()` → `[{external_id, external_listing_id, buyer, amount, quantity, message, expires_at, url, status}]`; `respondOffer(offer, 'accept'|'decline'|'counter', amount)`; `offersToLikers({percent, price?, message}, listings)` → `{sent, skipped}`
- `fetchConversations()` → `[{external_id,buyer,external_listing_id,url,unread,last_at,messages:[{external_id,direction:'in'|'out',body,at}]}]`; `sendMessage(conv, body)`; `ship(order,{carrier,tracking})`
- static OAuth where relevant: `authUrl(cfg, state, redirect)` , `exchange(cfg, code, ...)`, `test()` → `{account}`
Unsupported method = leave undefined. `assisted.js` implements everything as `needsYou`. `practice.js` is the simulator.

## Services
- listings: `forItem(id)`, `create(itemId, mp, patch)`, `patch(id, b)`, `preview(itemId, mp)`→{title,description,price,floor,fees,profit,problems:[{field,message,level}],limits}, `publish({item_ids, marketplaces, publish_at})`→{queued,skipped[]}, `end(ids, reason)`, `relist(ids)`, `syncItem(itemId)` (push price/text/qty changes of live listings; end or reduce when availability drops; requires approval if drop > settings.profit.approveDropPercent), `confirm(listingId,{state:'active'|'ended'|'sold',url,external_id,by})`, `markRestorable(order)`, `restore(ids)`, `duplicates()`, `query({status,marketplace,search,view:'restorable'|'duplicates',limit,offset})`→{total,counts,listings[]}, `categoryFor`, statuses as above.
- jobs: `add(type,{marketplace,listing_id,item_id,order_id,payload,dedupe,priority,run_at,max_attempts})`, `tick()` runs due jobs to completion (await; used by tests), `start()/stop()`, `retry(id)`, `cancel(id)`, `complete(id,{url,external_id,state,by})` for needs_you, `list({view:'needs_you'|'problems'|'history'|'active'})`, recover interrupted on boot, exponential backoff, dedupe, 'blocked' on auth errors and unblocked upon reconnect.
- orders: `ingest(marketplace, norm, {importId,history})` (idempotent; reserves stock in one transaction; oversold detection; enqueues delist/quantity on others; notifies), `create(b)` manual sale, `patch(id,b)`, `pay`, `ship(id,{carrier,tracking,shipping_cost})`, `deliver`, `cancel(id,{restoreListings})`, `refund(id,{amount,restock})`, `payout(id,{status,amount,at,ref})`, `openCase/closeCase`, `bulk(ids, action, data)`, `matchLine(orderItemId,itemId)`, `query({queue:'ship'|'unpaid'|'overdue'|'returns'|'payouts'|'transit'|'problems'|'all', search, marketplace, from, to, sort, limit, offset})`→{total,counts:{ship,unpaid,overdue,returns,payouts,transit,problems,all},orders[]}, `get(id)`.
  Stock rule: items.quantity = physically on hand; reserved = sold, not shipped; on ship quantity-=n,reserved-=n,sold_count+=n; on cancel reserved-=n; on return optional quantity+=n, sold_count-=n.
- offers: `list`, `respond(id,action,amount,{override})` (blocks below floor unless override), `ingest`, `sendToLikers({listing_ids,percent,message})`, `autoRules()`, `expire()`; messages: `list,get,reply,ingest,markRead`
- connections: `all()` (each: marketplace,name,access,enabled,mode,status,account,capabilities,last_sync_at,last_error,note,links), `enable(mp,{mode})`, `disable`, `saveKeys(mp,keys)`, `authStart(mp)`→{url}, `authFinish(mp, pastedUrlOrCode)`, `test(mp)`, `config(mp,patch)`, `setupOptions(mp)` (eBay policies, Etsy shipping profiles…), `expired(mp,err)`, `ok(mp)`, `sync(mp)`
- automations: `all()`, `patch(key,{enabled,config})`, `run(key,trigger)`, `tick()`, `pauseAll(bool)`, `history({key})`, approvals `approvals()`, `decide(id, approve)`
- analytics: `report({from,to,marketplace,category})`, `drill({from,to,marketplace,category,brand})`, `inventory()`; expenses: CRUD, `report`, `taxSummary(year)`, `reconcile({from,to})`; importer: `preview({kind:'inventory'|'sales'|'listings', text|rows, filename, mapping})`, `commit(...)`, `list()`, `rollback(id)`, exports `exportCsv(kind, q)`; backup: `create({reason})`, `list()`, `restore(name)`, `exportTar(stream)`, `restoreTar(file)`, `check()`; home: `get()`, templates CRUD.

## HTTP (server/routes.js, all under /api, JSON; header `X-Backroom: 1` on writes; `X-Space: practice` (or `?space=practice`) selects practice ctx; errors `{error, code}`)
GET /api/status (public: {setup, user, version, practice, lanUrl}) ; POST /auth/setup {name,username,password} ; /auth/login ; /auth/logout ; /auth/password ; GET,POST,DELETE /auth/users ; GET /events (SSE) ; GET /files/:name (photos)
GET /home ; GET,PUT /settings (PUT {key:value}) ; POST /settings/email-password ; POST /settings/test {channel}
/items GET(query) POST ; /items/facets ; /items/duplicates ; /items/merge ; /items/bulk {ids|query, action} ; /items/archive {ids,on} ; /items/:id GET PATCH ; /items/:id/duplicate ; /items/:id/history ; /items/:id/photos POST (raw body, ?name&width&height) ; /items/:id/photos/order PUT {ids}
/photos GET ; POST (raw) ; /photos/:id/edit POST raw ; /photos/:id/revert ; /photos/:id DELETE ; /photos/assign {ids,item_id}
/listings GET ; POST {item_id,marketplace,...} ; /listings/publish ; /listings/end {ids} ; /listings/relist {ids} ; /listings/restore {ids} ; /listings/duplicates ; /listings/preview?item_id&marketplace ; /listings/:id GET PATCH ; /listings/:id/confirm
/orders GET POST ; /orders/bulk {ids,action,data} ; /orders/:id GET PATCH ; /orders/:id/{pay,ship,deliver,cancel,refund,payout,case} POST ; /orders/cases/:id/close ; /orders/lines/:id/match {item_id}
/offers GET ; /offers/:id/respond {action,amount,override} ; /offers/likers {listing_ids,percent,message} ; /offers POST (log manually)
/messages GET ; /messages/:id GET ; /messages/:id/reply {body} ; /messages/:id/read ; POST /messages (log manually)
/templates GET POST ; /templates/:id PUT DELETE
/jobs GET?view= ; /jobs/:id ; /jobs/:id/{retry,cancel,complete}
/automations GET ; /automations/:key PATCH ; /automations/:key/run ; /automations/pause {paused} ; /automations/history ; /approvals GET ; /approvals/:id {approve}
/notifications GET ; /notifications/act {ids,action,minutes} ; /notifications/counts
/analytics?from&to&marketplace&category ; /analytics/drill ; /analytics/inventory
/expenses GET POST ; /expenses/:id PATCH DELETE ; /expenses/:id/receipt POST raw ; /expenses/recurring GET POST ; /expenses/recurring/:id PATCH DELETE ; /expenses/report ; /expenses/tax?year ; /expenses/reconcile
/connections GET ; /connections/:mp/{enable,disable,keys,auth/start,auth/finish,test,config,options,sync}
/import/preview ; /import/commit ; /import GET ; /import/:id/rollback ; /export/:kind.csv (inventory, sales, expenses, listings, analytics, facebook, tax)
/backups GET POST ; /backups/:name/restore ; /backups/export (tar download) ; /backups/import (raw tar) ; /backups/check
/audit?limit&offset&entity ; /audit/undo {batch}
/practice/{seed,sale,offer,message,outage,expire,reset} (practice ctx only)
Extension (Bearer device token): POST /ext/pair {code,name}→{token} ; /ext/code (signed-in)→{code} ; /ext/devices GET, DELETE /ext/devices/:id ; GET /ext/state → {tasks:[needs_you jobs with full fill data], counts} ; GET /ext/task/:id (fields + photos URLs) ; POST /ext/task/:id/complete ; POST /ext/import {marketplace, kind:'listings'|'sales', rows} → import preview waiting in app ; POST /ext/seen {marketplace, external_id, url, state} (page observation; may confirm a listing)

## Web UI kit (web/src/ui.jsx) – Frontend A owns, Frontend B consumes
`api(path, {method, body, raw, query})` (api.js; throws Error with .code,.status), `useApi(path, query, topics[])`→{data,error,loading,reload} (refetch on SSE topics), `useApp()`→{status,settings,saveSettings,practice,setPractice,counts,connections,go}, `go('#/orders/12')`, `useRoute()`→{parts[],query}, `money(c,{sign,short})`, `fmtDate(iso,'short'|'long'|'time')`, `relTime(iso)`,
components: `Page({title, actions, children, back, wide})`, `Button({kind:'primary'|'soft'|'ghost'|'danger', size, icon, busy, onClick})`, `IconButton({icon,label})`, `Card({title, action, children, pad})`, `Row({left,title,sub,right,onClick})`, `Segmented({options:[{value,label,count}],value,onChange})`, `Field({label,hint,error,children})`, `Input`, `TextArea`, `Select({options})`, `MoneyInput({value(cents),onChange})`, `Toggle({checked,onChange,label,hint})`, `Sheet({open,onClose,title,footer,wide})`, `confirm({title,body,action,danger})`→Promise<bool>, `toast(msg,{kind,undo:batch,action})`, `Status({kind:'listing'|'order'|'payment'|'fulfillment'|'payout'|'job'|'item'|'offer'|'connection', value})` pill with icon+text, `Market({id,size,label})` brand chip, `Empty({icon,title,body,action})`, `ErrorState({error,retry})`, `Skeleton`, `Banner({kind,title,children,action})`, `Photo({file,size})`, `Menu({trigger,items})`, `Search({value,onChange,placeholder})`, `Pager`, `Checkbox`. Icons: lucide-react. CSS in web/src/styles.css with tokens; light/dark/system. Page files in web/src/pages/*.jsx default export; App.jsx lazy-loads: Home, Inventory, Item, Listings, Orders, Order, Messages, Offers, Automation, Analytics, Expenses, Notifications, Settings, Onboarding, Import, Photos, Activity(audit+jobs history).
Design: Apple-contemporary per the user's brief: spacious, system font stack, frosted sidebar/top bar only, big photos, rounded, blue accent #0A66E8-ish, status colors reserved, sentence case, no ALL-CAPS labels, no middle-dot meta strings, no arrows on buttons, 44px touch targets on mobile, bottom tab bar on mobile, reduced motion respected, visible focus.

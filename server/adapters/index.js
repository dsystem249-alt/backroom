import Ebay from './ebay.js';
import Etsy from './etsy.js';
import Depop from './depop.js';
import Assisted from './assisted.js';
import Practice from './practice.js';

/** Marketplaces with an official API. To add one: write an adapter, list it here, and describe the marketplace in core/markets.js. */
export const API_ADAPTERS = { ebay: Ebay, etsy: Etsy, depop: Depop };

export function adapterFor(ctx, marketplace) {
  const conn = ctx.connections.conn(marketplace), r = ctx.connections.row(marketplace);
  if (ctx.practice) return new Practice(ctx, marketplace, conn);
  return new (r.mode === 'api' && API_ADAPTERS[marketplace] || Assisted)(ctx, marketplace, conn);
}

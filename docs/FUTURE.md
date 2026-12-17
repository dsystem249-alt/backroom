# Future expansion: barcodes and physical inventory

Not built yet, on purpose. The database already has room for it, so none of this needs a redesign.

| Idea | What's already in place | What to add |
|---|---|---|
| UPC/EAN scanning | `items.upc` (product type), `item_codes(kind, value)` indexed by value | A scan box that accepts USB/Bluetooth scanners (they type like a keyboard), and camera scanning with the browser's BarcodeDetector |
| One code per physical item | `items.internal_id` (`BR-000001`) is unique and never reused | Label printing: Code 128 or QR of the internal ID |
| Bins, shelves, rooms | `locations` table with `kind`, `code`, `parent_id`; `items.location_id` | Location editor and QR labels |
| Receiving and packing checks | `order_items` links each order line to one item | Scan-to-confirm on the packing screen |
| Stock counts | `quantity`, `reserved`, `sold_count`, audit log | `stock_counts` table and a discrepancy report |
| UPC product lookup | `item_codes` | A lookup adapter; eBay's catalog works with existing eBay keys |

Rule to keep: a manufacturer UPC says what *kind* of thing it is. The internal ID says *which one* it is. Two identical shirts share a UPC and have different internal IDs.

Optional AI helpers (description ideas, photo identification, price research) would be a new file in `server/core` behind a switch in `settings.features`. No core feature may depend on them.

# CODEMAP

Two independent Node packages: `/` = Vite/React/TS frontend, `/server` = Express (ESM JS). They talk only via `/api/*`.

- `backup.sh` — host cron 04:58: `docker cp` of the `labels-data` volume (state JSON, written by rename, + label PDFs; `postpal.db` as a `VACUUM INTO` copy) → borg repo `postpal` on the Storage Box, encrypted (`repokey`; `.backup.env`: `BORG_PASSPHRASE`, `HETZNER_USER` / `HETZNER_URL`, not `.env`, which goes into the container). Keeps 7 daily / 4 weekly / 12 monthly.

## Server (`server/`)
- `index.js` — Express app: JSON body, `/api` router, `/products.json` (today's products via `tablesOn`), static frontend, SPA fallback, graceful shutdown.
- `routes/api.js` — builds shared services, mounts sub-routers; health, credentials status, `GET/PATCH /settings`; daily retention cleanup. `POST /ship` (CM order from intake → `cmIntake.ship`), `GET /ship` (`{ orders: { id: status }, notes }` from `cm-orders.json`: intake archives ship mails of `bought` / `paket` orders; `?delivered=<at>` adds `delivered: { at, orders }`: orders with a number delivered since, `deliveredOrders` in `routes/tracked.js`), `POST /ship/:orderId/address` (`cmIntake.fixAddress`).
- `routes/labels.js` — list, `GET /count` (tab title), `GET /:id`, `GET /:id/pdf` (`?cropped=1` → settings' margins), `POST /:id/print` (CUPS, saved settings), delete, refund (DHL retoure by voucherId), `POST /:id/refund/check` (retoure state → `refund.state` open/refunded/rejected), `POST /:id/orders { orderIds }` (stored letter → its CM orders), purchase (`receiver`, `productCode`, `recipientAddress`; sender, today's price and name added here → `lib/purchase.js`; optional `orderIds`, `replaceLabelId` = refunded once the new label is stored), recover by shopOrderId.
- `routes/wallet.js` — `POST /wallet/balance` (forces token refresh), `POST /wallet/charge` (Portokasse top-up via `lib/topups.js`).
- `routes/paket.js` — `/api/paket`: products by country (`ALL` = DE+EU union for the hide list), orders (POST manual), cart-id fallback, `GET /pay/:id`, `GET /pay-all` (303 to DHL or small Nord HTML page).
- `routes/intake.js` — `GET /api/intake`: merge of CM + Paket orders, newest first. Tracking entries carry DHL status (below). Unchanged since the page's copy → 304, nothing read (`unchanged` in `routes/tracked.js`: times of the JSON files + the DB's change counter + DHL's price of what is still to pay; also for `GET /api/tracked`).
- `routes/tracked.js` — `listShipments` (CM tracked letters + all Paket orders; also the tracker's input). `GET /api/tracked`: those not marked done, with country flag + DHL status; `POST /:key/done` (`cm:<id>` / `paket:<id>`); `GET /order/:orderKey` (`cm:<id>`) → `{ tracking }` of that order, done or not; `POST /order/:orderKey/done` = all its shipments done (both 404 none; lairwatch `cm-watch.user.js` sale page, done on submit to CM). Entries carry `orderKey` (Paket: only with a CM order id). Table `done` (key → at), marks pruned with their source order.
- `lib/tracking.js` — DHL Shipment Tracking – Unified poller (`onDelivered(id, status)` once per number turning delivered) (spec `track_5.yaml`, v1.5.8): every 6 h, each not-delivered tracking number from `listShipments`, ≥ 1.1 s apart; ≤ 240 calls per Berlin day (quota 250), split over the runs, oldest check first. Tables `tracking`, `tracking_calls` (counter survives restarts). `withStatus(entries)` adds `{ statusCode, status, statusAt }` to `tracking[]` entries.
- `lib/settings.js` — UI-editable settings in `PDF_STORAGE_PATH/settings.json`; effective = override ?? env ?? default.
- `lib/config.js` — `envNum`, `berlinDay`. `lib/json-file.js` — `writeJson` (tmp + rename), every JSON state file.
- `lib/purchase.js` — `buyLabel` (reserve shopOrderId → checkout → download → store) and `recoverLabel`; `letterSender` / `missingSender` = sender from the settings. Shared by UI route and CM orders.
- `lib/order-labels.js` — which letter is on which CM order: `check` (before buying), `link` (label → orders: order state, `shipped` event, changed address, 🔁 note), `refundChanged`; `sync` = the order's postage at turbosales, recomputed from its labels.
- `lib/dhl-api.js` — Internetmarke client: auth token cache, cart, checkout, retrieve, wallet charge, refund + refund state; 30 s timeout.
- `lib/dhl-private-api.js` — DHL Parcel DE Private Shipping client: catalog (kept 6 h, one download for everyone asking meanwhile) + `catalogPrice`, `createCart`, `getCart`, `getLabel`.
- `lib/paket.js` — DHL Paket orders (`paket-orders.json`): pay links, pay-all, paid-mail polling → label → print, daily unpaid reminder. `mailExpected()`: a cart opened and not paid (of a paid order: 7 days), a cart in error, or a done one whose mail isn't archived yet; only then `lib/dhl-mail.js` opens the mailbox, the reminder runs either way.
- `lib/cm-intake.js` — CM orders from intake (`ship`, `fixAddress`), pass loop every `MAIL_POLL_SECONDS`: settings, recover, waiting orders, DHL paid mails. Returns `{ ship, fixAddress, editOrders, pollNow }`.
- `lib/cm-orders.js` — order states in `cm-orders.json`: `record`, `tell` (`notes` on the order, newest 10, `{ at, text, alert }`; not posted), `boughtToday` (cap).
- `lib/cm-buy.js` — one CM order: decide → auto top-up → buy → print → note; Paket → pay link; `recoverPending`.
- `lib/label-outcome.js` — after any stored label: `reportShipped` (event + postage → turbosales), `printAndDescribe` (print + ✅ text). Letters and Paket.
- `lib/postage.js` — the one CM fee → product + cost mapping: `loadTables` (`cm-shipping.json` + `products.json` + `postage-history.json` + optional `postage-next.json`, re-read per call), `productsOn(tables, day)` (letter prices: next period's from its `from` day), CM fees: next period's from its `feesFrom` moment (CM switches on another day than Deutsche Post), `feeZones(tables)` → `GET /api/postage/fees` (CM's fees in force now per product; intake's Settings), `decideTables(tables, orderedAt)` (label buying: fee → product by the order's `receivedAt`, price by today's; `otherCostTable` = the other period's fees, tried second by `decide`: orders cross the switch), `estimatePostage({ feeCents, date, country })` → `{ cents, product }` | null. Before `history.currentFrom` (Berlin day): that period's rates. From then, the fee table at `date` + the day's letter prices: Paket code for the country's zone (ISO3, else `EU`), else any zone (no / non-EU country) → cost = fee − 1.00 (CM parcel packaging fee), name `pakProductName`; else letter code → `products.json` cost + name. Served as `POST /api/postage/estimate { orders: [{ feeCents, date, country }] }` (≤ 500) → `{ estimates }` same order, for turbosales' CM orders without a label.
- `postage-next.json` — next price period `{ from, products, feesFrom, costTable }` (`from` = Berlin day of the letter prices, `feesFrom` = moment of the CM fees), same shapes as `products.json` / `cm-shipping.json`; volume-mounted. Once in force: move into those files, delete.
- `postage-history.json` — CM fee periods before `currentFrom` (2022–24); on a DHL price change copy the current mapping in as a period first, then edit the tables and move `currentFrom`.
- `lib/cm-decide.js` — `decide` (all no-buy rules, Paket vs letter; fees at the order's time, then the other period's; refused by both → reason of the table that knows the fee), `itemBlock`. Mail parsing: intake (`cm.js`).
- `lib/plz-check.js` — DE PLZ vs city via OpenPLZ API; warn-only line in CM order summary, never blocks.
- `lib/discord.js` — `notify(text)`: webhook notice, never throws.
- `lib/outbox.js` — the one outbox to turbosales, table `outbox`: `post(path, body)` saved first, sent in the background in order, removed once accepted, retried every 5 min; off without `SALES_URL`. 404 / 5xx stay, any other 4xx dropped with an error line. Used by `sales.js` + `events.js`.
- `lib/sales.js` — postage, fixed address, fee-table re-price ping (`pushReprice` → turbosales `POST /api/postage/reprice`) via the outbox. Fee tables: `pingIfTablesChanged` (postage.js) hashes `loadTables()` at start + every 10 min vs `postage-tables.sha`. Sales come from intake.
- `lib/events.js` — order events → turbosales `POST /api/events` (`SALES_URL`, off when unset), source `postpal`: `shipped` when a CM label is stored (`label-outcome.js`; at = label `createdAt`, detail = tracking number: letters only when `tracked`, Paket `shipmentNumber`), `delivered` when the tracker first sees `statusCode` delivered (at = DHL `statusAt` verbatim, detail = tracking number; orders via `trackingOrders(labels)` / `orderIdsOf`: label `cmOrderIds` / `cmOrderId` / `meta.cmOrderId`). Through `outbox.js`. Never awaited by label buying; turbosales ignores re-sent events.
- `lib/dhl-mail.js` — the only mailbox access: DHL's paid-cart mails (IMAP, only with `MAIL_*`), header / DKIM helpers, archive. CM mails: intake.
- `lib/topups.js` — top-up limits + ledger `topups.json`, shared by UI and auto top-up.
- `lib/print-label.js` — `printWithSettings`: crop → rotate → CUPS, paper length = content; `croppedPdf` (download). Printer values from `settings.json`.
- `lib/label-storage.js` — PDFs + table `labels`; retention cleanup.
- `lib/db.js` — `openDb(dir)` → `postpal.db`: `labels` (whole label as JSON), `tracking`, `tracking_calls`, `done`, `outbox`. Order and money state stays in `cm-orders.json`, `paket-orders.json`, `topups.json`, settings in `settings.json`.
- `lib/pdf-cropper.js` — pixel-scan content detection + page-box crop; rotation.
- `lib/cups-printer.js` — IPP Print-Job with explicit media size; no answer in 30 s = failed (may still print).
- `lib/european-address-parser.js` — heuristic parser, one pattern each for street words, house numbers and second lines; outputs German country names; also bundled into the frontend.
- `lib/address-rules.js` — DP charset allowlist, sanitize, DE `Straße` → `Str.`, field limits, name/additionalName swap; also bundled into the frontend.
- `lib/country-codes.js` — country name / ISO2 / ISO3 → ISO3 (German + English names from `Intl`, other spellings in `COUNTRIES`), `countryName(iso3)` German, `countryFlag(iso3)`; also bundled into the frontend.
- `lib/logger.js` — level-filtered console logger (`LOG_LEVEL`).
- `cm-shipping.json` — CM shipping cost → letter product code, or `paket.<ISO3|EU>.<cost>` → Paket product (`.<service>` = insurance); volume-mounted.
- `test/` — `npm test` (node:test) with anonymized fixtures; fake DHL client. Runs on the host and in the image.

## Frontend (`src/`)
- `pages/Index.tsx` — the only page: create / history / tracked / intake / settings tabs; owns recipient, product, balance, print-mode state.
- `services/labelService.ts` — every `/api` call.
- `hooks/useConfig.ts` — settings via `/api/settings`, debounced PATCH.
- `hooks/useLabelPurchase.ts` — purchase flow: validation, country check, buy, print/download. Sends receiver + product code.
- `hooks/usePaket.ts` — Paket cards for the parsed country, order → DHL checkout tab.
- `hooks/useLabelHistory.ts` — label list, loaded when its tab opens (before: the count); after an upgrade only the replaced label is read again.
- `hooks/useProducts.ts`; `hooks/useLiveData.ts` — load + 30 s question for Intake and Tracked, nothing redrawn while the ETag stays.
- `components/AddressInput.tsx` — raw address textarea, print/download toggle, Ctrl+Enter.
- `components/ParsedAddressEditor.tsx` — parsed fields; an edit rewrites the raw text.
- `components/LabelResult.tsx` — last purchase: recipient preview, reprint/download, copy ID.
- `components/LabelHistory.tsx` — stored labels: tracking link, download, print, refund (status + manual check button in the row), delete, Upgrade shipping (opens Create with address + order, `Upgrade`), link to CM order(s).
- `components/ProductSelector.tsx` — letter product grid + DHL Paket section with optional recipient email; `hiddenProducts` hides letters and Paket (`paket:<id>[.<insurance>]`).
- `components/IntakeView.tsx` — Intake tab: open pay links, pay-all, recent CM + Paket orders (tracking link + DHL status pill); skipped CM order with mail data (`fixable`) → Fix address textarea (400 reason inline). Manual order (lost ship mail): intake's page.
- `components/TrackingStatus.tsx` — DHL status pill (translated `statusCode`, colour) + `statusAt`; DHL text on hover, inline with `detail`. Used by Tracked + Intake.
- `components/TrackedView.tsx` — Tracked tab: letter/parcel quick filter (click again clears), table row per shipment (letter/parcel icon, paid date, buyer + flag, recipient, click-to-copy tracking + DHL status below it, Done; mobile: tracking wraps below); unpaid Paket shows Pay / pay-all instead of Done.
- `components/SettingsPanel.tsx` — sender, printer/crop, product visibility, Automatik (intake) settings.
- `components/WalletBalance.tsx` — header balance, refresh, top-up chips.
- `components/ui/` — shadcn button/input/tabs/textarea/sonner; label, checkbox, select, scroll-area, confirm-dialog (`<dialog>`) are thin native wrappers.
- `lib/address.ts` — `ParsedAddress` type, `parseAddress` (server lib), raw-text formatter, `toReceiver`.
- `lib/addressValidation.ts` — line length + charset per line via `address-rules.js`.
- `lib/countryCodes.ts` — re-export of `server/lib/country-codes.js`.
- `lib/i18n.ts` — `t()` with `{param}` over `locales/de.json` (German only). `lib/when.ts` — Berlin date format.
- `lib/clipboard.ts`, `lib/utils.ts` — copy with Safari fallback; `cn()`.
- `types/shipping.ts` — product + config types. `paper-formats.json` — DHL format IDs + names for the settings dropdown.

## Data (`public/`)
- `products.json` — letter products and prices; volume-mounted, edit without rebuild.

## Key wiring

### Labels, printing
- Stored PDFs are always the original; cropping happens per request. Endless-roll height comes from the crop result, so endless roll + crop failure = print error by design.
- Landscape applies to letters only; Paket always prints portrait. `print-label.js` remaps margins into portrait space before cropping, because the PDF is rotated 90° CW afterwards. Change one side and the other must change too.
- `dhl-paket` labels (MOPS 70×170 mm) get +2 mm top / +3 mm bottom on top of the settings margins (`PAKET_EXTRA_MM`).
- `pdf-cropper.js` thresholds and retry passes were tuned against real DHL labels — change only with real labels to test. Crop math assumes MediaBox starts at (0,0). Stays on `pdfjs-dist` 3.x: newer ones need `@napi-rs/canvas`, whose musl build dies with `Illegal instruction` on alpext's CPU (no AVX; pdfjs 6 itself crops all 305 stored labels the same to 0.2 mm). Until then `isEvalSupported: false` closes its known hole. Crop test runs in the image: `docker run --rm --entrypoint node postpal-app --test test/pdf-cropper.test.js`. `overrides` in `server/package.json` points pdfjs' optional `canvas` at the top-level 3.x; npm won't apply overrides to existing lock entries — delete them from `package-lock.json` and re-resolve. Alpine host has no canvas prebuild: local install needs `--ignore-scripts`.
- Shutdown (SIGTERM/SIGINT) drains requests and lets the CM poll finish its current order, capped at 150 s; compose `stop_grace_period` 160 s must stay above it.
- UI and CM intake share one printer/sender config (`settings.json`). `settings.json` holds only changed values; `null` in a PATCH drops one; validated on write (400); keys of removed settings are ignored on load. Env defaults: intake section only.

### Internetmarke purchase
- Money moves at the checkout call. DHL accepts one checkout per shopOrderId, so a retry must reuse the id; never reserve a new one for an order whose outcome is unclear. After checkout the route must always return the shopOrderId/PDF link, even on failure.
- Never `?directCheckout=true`: DHL ignores the reserved shopOrderId then, a lost response can't be looked up.
- Throw/timeout/non-JSON 2xx/duplicate reject/success without link → `recoverLabel` lookup; unconfirmed → `uncertain: true`; store fails → `paid: true`. DHL answers unknown ids with `400 unknownShopOrderId` — a lookup failure, not "not bought".
- PDF download allow-list: `https://*.deutschepost.de`.
- Every purchase sanitizes and swaps server-side (`prepareReceiver`): DHL prints `additionalName` above `name`, so input line 1 (person) goes to `additionalName` when both exist. Don't run it twice on the same receiver.
- Parser emits German country names; `country-codes.js` must cover each or the purchase is blocked. `address-rules.js` and `country-codes.js` are bundled into the frontend: no Node imports there.
- Top-ups: 10 € DHL minimum, `TOPUP_MAX_EUR` per charge, `TOPUP_DAILY_MAX_EUR` per Berlin day incl. auto. Ledger entry written `pending` before the DHL call; only `rejected` frees the cap (lost response/crash still counts).

### CM intake
- Orders come from intake (`../intake`), which reads the CM mailbox: `POST /api/ship { orderId, buyer, parsed, soldPosted, manual }`, `parsed` = intake's parse of the ship mail (address, cost, items, amounts; same shape postpal's parser had). Recorded `received` with the mail data (`mail`, kept through every later status with `buyer` / `soldPosted` / `manual`) → 202, processed right after; a crash leaves it `received` for the next pass. Known order → 200 + its status (CM mails a ship mail twice at times; mail moves INBOX → Archive), still waiting → 202.
- Manual order (lost ship mail; form on intake's page): intake sends the SOLD mail's data + typed address with `manual: true`. `decide` runs first (400 = fix and resend; nothing recorded), known order → 409. intake sends the sale.
- Fix address (skipped CM order, Intake tab): `{ addressLines }` (2–8 lines) replaces `mail.addressLines`; `decide` first (400 = still bad, nothing changed), only `skipped` with mail data (else 409, unknown 404); then `received` + `manual` → normal path with the CM id: Paket tracking mail to CM, shipped event + postage to turbosales; the fixed lines go to turbosales too (`pushAddress`, overwrites the buyer's; original only on CM).
- Order outcomes (✅ / 💳 / 🧪 / 🔁 / 🛑 / ⚠️ / ⏳) are notes, not Discord posts: `GET /api/ship` → `{ orders: id → status, notes: id → [...] }` (CM notes + Paket label notes of CM orders, `paket.cmNotes`), intake edits them into its one message per order and posts `alert` ones (needs a hand: no label, may be paid, print failed, double Paket payment) as new messages. postpal still posts system messages (top-up, settings, mail polling, Paket cart problems, unpaid reminders) and ✅ for non-CM Paket orders. `soldPosted` unused for messages. Order messages, CM mail archiving and sales are intake's.
- Settings (dry run, daily cap, auto top-up) re-read at the start of every pass; a change after startup → one `⚙️` notice. LIVE without DHL creds or sender → dry run, notified once per missing set.
- An order is written `processing` before the DHL call (shopOrderId added once reserved); on restart those become `interrupted`.
- Each live pass first looks up `uncertain`/`bought-unstored`/`interrupted`/`error` orders older than 60 s: found → stored + printed; 404 → `retry`; no shopOrderId = nothing sent → `retry`; `unknownShopOrderId` → reprocess with the same id, 1 retry, then `failed`. Recovery prints at any hour (intake's print window only holds new orders). `retry` is processed again from the stored mail data.
- Unexpected per-order errors → `error`, no retry; config errors (`cm-shipping.json`, `products.json`) fail the pass without recording (`⚠️ CM intake failing`, once).
- Daily label cap counts every possibly-paid state (all with `productCode` except `dry-run`/`failed`), Berlin days. Paket orders don't count.
- Auto top-up (`AUTO_TOPUP_EUR`, 0 = off) when balance < label price, capped by `AUTO_TOPUP_DAILY_MAX_EUR` and `TOPUP_DAILY_MAX_EUR`; unknown balance → no top-up.
- No print window here: intake holds ship orders outside its window (`../intake`), so a received order is processed at once.
- `✅` notice adds `📦 trackId` for tracked products (`trackId || voucherId`: DHL sends trackId only for international Einschreiben), then the address block.
- Never delete `cm-orders.json` while live: dedupe history is gone (a re-sent ship mail = second label). Orders pruned after 14 days (> intake's 7-day lookback).
- Discord `allowed_mentions` off: buyer text is posted verbatim.
- Postage push (`lib/sales.js`): letter postage (`postageEur` = `products.json` cost, kept in the order record for recovery) on `bought`; Paket postage (`paketPostageEur`: `item.price`; price 0 on `PAK02` = coupon-paid → `intake.paketCouponEur`, env `PAKET_COUPON_EUR`, default 6.09; 0 on any other product → warn, not sent) when the label is stored.
- `cm-shipping.json` Paket keys are per destination (ISO3 beats `EU`) because costs collide across countries (EU Päckchen M = DE PAK10 = 11.49). Paket match wins over a letter code; unlisted cost = no label.

### Replaced labels (`lib/order-labels.js`)
- Letters only. An order's postage = sum of its letters not refunded or refund `rejected`; a letter for several orders counts for its first one, the others get 0. So refund only → 0, declined refund → cost back, failed refund after an upgrade → both. Label price = `postageEur` (stored at purchase), older labels: product table of the label's day.
- Upgrade: check → buy → link → refund old → postage. Failed buy = old label untouched; failed refund / link = reported, label kept (`refundError` / `linkError`).
- Linkable order states: `bought`, `skipped`, `failed`, `dry-run`; others may still get a paid label. Name and last address line both different from the order's label → refused (typo guard), not for the replaced label's own orders.
- `cm-orders.json` `labelId` = the current label: Tracked tab, tracker, userscript and intake's nag follow it; a refunded label is not tracked. Tracked `done` older than the label's `linkedAt` doesn't count (new number not at CM yet).
- turbosales shows the newest `shipped` event's number: a label bought before the one it replaces is sent as 1 s after it. Tracked → untracked still shows the old number there.

### Tracking
- Key = `DHL_PAKET_API_KEY` (prod, also in Paket sandbox mode); unset → tracker off, routes unchanged.
- `statusCode` ∈ pre-transit / transit / delivered / failure / unknown; `status` = DHL `description` (its own `status` field is a code like `AE`); `statusAt` = DHL's event time verbatim (may lack a zone = local time at the event). Delivered → never polled again.
- Tracking number = letter `trackId || voucherId`: national Einschreiben (voucherId only) resolve too; 404 until first scan → no status, retried. International letters often stay `unknown` after leaving DE.
- 429 / 401 / 403 stop the run; other errors skip one number. Entries dropped when their source order is pruned (14 d).

### DHL Paket
- Discord pay links are markdown `[Tailscale](<POSTPAL_URL…>) · [LAN](<POSTPAL_LOCAL_URL…>)`; UI/API get relative `payUrl`/`payAllUrl` (same host the UI runs on).
- Payment is always manual in DHL's checkout (`entryUrl`); `createCart` returns no cart id. `notifyUrl` (`POSTPAL_URL/dhl-paid?order=<id>&cart=<n>`) is never called, only echoed by `getCart` — used as the order tag.
- Paid state comes from DHL's confirmation mail (`noreply@dhl.com` + DKIM, cart id in subject), polled by `dhl-mail.js`, also in dry run. Unpaid carts can't be looked up, so any order in a cart opened <30 min ago gets a confirm page instead of a new cart.
- Pay-all cart matches items by `position` (= request order) confirmed by plz, else unique plz + name (case/accent/truncation tolerant), else unique plz, else `⚠️` unmatched: no label, the cart's still-open orders → `check-manually` (out of pay-all + reminders). Single-order tag: all items belong to it. Tag path matched by suffix (`POSTPAL_URL` may carry a path).
- Each order → `done` as soon as its label is stored; a failed item marks the cart `error` (retried each poll, notified once) without holding back the others.
- Untagged carts (bought outside postpal) → log line only; tagged but unknown order → one notice; cart unknown at DHL (404/`WRONG_SCID`: sandbox test mail in the same mailbox, or a glitch) → notified once, retried 1 h, then `ignored`. 2nd paid cart for an order → stored + double-payment warning.
- DHL drops `addressAddition1` from German labels: DEU line 2 → `name3` (joined with additionalName, 35 together); other countries keep `addressAddition1` (printed after the street).
- CM letter to a DE Packstation/Postfiliale → skipped (Deutsche Post doesn't deliver letters there); UI letter buys unaffected.
- DE Packstation/Postfiliale (`pakLocker`, any line): needs a 6–10 digit Postnummer + a name, else skipped. Sent as name1 person, name2 Postnummer, street `Packstation`/`Postfiliale` + number (sandbox-tested). DHL only warns on an unknown station number — still payable.
- House number required only in `NUMBER_REQUIRED` (DEU AUT ESP EST ITA: DHL's `streetNumberRequired`, tested per EU country in the sandbox; IRL etc. take none), for Paket (`splitStreet`: trailing, or leading for FR-style `12 rue …`) and the mail path's digit check (letters too).
- Paket receivers: `prepareReceiver(…, { paket: true })` — sanitized, no letter swap, DHL limits (name/name3/street/addition/city 35, house number 10, plz 17; spec Private Shipping v1.2). Manual `POST /orders` checks product/insurance, DE+EU, catalog availability.
- Intake error after the Paket order exists → CM order `paket` + pay link, not "do it manually".
- CM orders get recipient email `shipment-<id>@cardmarket.com` (CM relay → DHL tracking mails reach the buyer). Non-DEU → `preAdvice PA_RETURN`. Region `EU` resolved via `EU_ISO3` (API has no member list).
- `paket.js` is serialized by one promise queue. Labels print with no print window.
- UI opens the DHL checkout tab before awaiting the order POST (popup blocker).

# Known bugs from the work order, quote, job and invoice end-to-end run (2026-09-16)

Nine Playwright specs under `e2e/` drive work orders, quotes, jobs, invoices and payments
through the real UI on desktop Chrome and a Pixel 7 profile, then check the database and
every outbound request. Each test asserts what a correct product does. Where the app is
wrong today, the test carries `test.fail(..., "Known bug <claim id>: ...")` so the suite
stays green. When a bug is fixed, its test reports "expected to fail, but passed": take
the marker off and strike the bug here.

How a bug got on this list: a failing test or a code reading raised a claim, and
independent reviewers tried to refute it against the code and a rerun. Claims they
refuted are not listed. The *Confidence* line says how each one survived. Claim ids
(`T-…` from a failing test, `S-…` from code reading) match the markers in the specs.

**156 bugs:** 8 critical, 45 high, 52 medium, 51 low. Duplicates were merged within each area,
not across areas, so a few defects appear under two areas. XC-31 and XC-32 were added on
2026-09-17 while verifying the shell-dashboards-exports lane, from code reading and read-only
production queries.

**Status on 2026-09-23.** Every entry now carries a *Status 2026-09-23* line, and struck entries are done.
- 114 are fixed on main: 87 fixed, 24 already fixed by an earlier change, 2 duplicates, and 1 that is not a bug.
- 38 more are fixed in code but not live yet. 30 wait on edge function deploys and 8 wait on held migrations.
- 3 shipped a safe default and still need an owner decision: QT-03 (payment schedules), QT-28 (who may delete a quote) and JB-06 (whether booking a visit dates the job).
- 2 are still open: XC-31, the critical mix-up of pool prices in dollars and cents, and IP-57 (Collect Payment with a saved bank account).

Severity: *critical* means money moved or recorded wrong, data loss, cross-tenant exposure,
or a core flow unusable. *high* means a wrong status or link, a missing guard on a real
path, or a primary control broken. *medium* means a secondary control is broken or data is
misleading. *low* means cosmetic or an edge case. *Needs review* marks fixes that touch
money, security, migrations or a product decision.

## Critical and high, all areas

- **IP-01** (critical) A homeowner can pay a voided or draft invoice from its portal link
- **IP-02** (critical) A successful 'Charge Card' autopay payment is credited to the invoice twice
- ~~**IP-03** (critical) Every company's invoice and quote texts go out through one shared phone account~~
- **IP-04** (critical) Invoices that have taken payments can be permanently deleted, leaving the payments attached to nothing
- **IP-05** (critical) Refunding one card charge wipes out the invoice's other payments
- ~~**QT-01** (critical) The Collect Deposit screen won't open for any quote~~
- ~~**XC-01** (critical) An invoice made from a job bills the quote's optional add-ons that the customer never chose~~
- **XC-31** (critical) A pool's price is stored in dollars but the app reads it as cents, so most pools show, invoice and export 1/100 of their rate
- **IP-06** (high) A monthly-billing invite completed by the homeowner is never recorded
- **IP-07** (high) A portal bank payment that is still processing shows nothing and offers Pay again
- ~~**IP-08** (high) A refund that went out at Stripe but failed to book shows 'Refund failed', inviting a second refund~~
- **IP-09** (high) A refused edit of a sent invoice still changes its description, notes and due date
- ~~**IP-10** (high) Charge Card can charge a customer's saved card on a written-off invoice~~
- **IP-11** (high) Charge Card says 'Payment collected successfully!' when the payment did not go through
- ~~**IP-12** (high) Editing a taxed invoice turns tax and discount into plain lines, and re-adding tax charges tax twice~~
- **IP-13** (high) Emailing an invoice resets a paid, part-paid, written-off or voided invoice back to 'sent'
- ~~**IP-14** (high) Office notes typed as 'Internal notes' are shown to the customer~~
- **IP-15** (high) Saving invoice lines never checks for errors, so an invoice can end up with a total but no lines
- **IP-16** (high) Sync Status on a Stripe-linked invoice drops card fees from its total
- **IP-17** (high) The Stripe charge detail page asks Stripe for a field it no longer has, so it most likely fails to open
- ~~**IP-18** (high) The client message and contract text typed on an invoice are thrown away on save~~
- ~~**IP-19** (high) The customer portal lists refunded and written-off invoices as money the homeowner still owes~~
- ~~**IP-20** (high) The invoices list shows written-off and refunded invoices as 'Draft' and counts them as money owed~~
- ~~**IP-21** (high) The portal ignores the invoice's card and bank payment switches~~
- ~~**IP-22** (high) Void has no safety check: bulk void voids paid and written-off invoices, and a Stripe-paid invoice can be voided~~
- **IP-57** (high) Collect Payment with a saved bank account reports an error, never credits the debit, and can debit the customer again
- ~~**JB-01** (high) 'Create new item' on the job form saves the catalog item at its cost instead of its selling price~~
- ~~**JB-02** (high) A dispatcher's Schedule calendar shows only their own work, with no Unassigned row and no add-visit button~~
- ~~**JB-03** (high) A tech with a job already open can clock payroll time onto a job the office just deleted~~
- ~~**JB-04** (high) Assigning a tech on the job page does not put the job on their route, and the two assignment screens disagree~~
- ~~**JB-05** (high) Saving the job edit form changes things nobody touched: status, date, price and description~~
- **JB-06** (high) Schedule Visit on a job: 'Schedule later' books it for today, typed line items and end times are thrown away, and a partial failure invites a duplicate visit
- **QT-02** (high) A deposit can still be paid on a quote the homeowner declined (or a draft, archived or converted quote)
- **QT-03** (high) A payment schedule built on a new quote is thrown away when the quote is saved
- ~~**QT-04** (high) After 'Send as Text Message' on a new quote, Save and 'Mark as Awaiting Response' silently do nothing~~
- ~~**QT-05** (high) An owner can delete a converted quote that has a paid deposit and a job~~
- **QT-06** (high) Editing a quote on its page accepts a deposit bigger than the quote
- ~~**QT-07** (high) Homeowners can see the office's private internal notes on their quotes~~
- ~~**QT-08** (high) Homeowners can see, and decline, quotes the office hasn't sent yet~~
- **QT-09** (high) Paying a deposit doesn't mark the quote approved once the homeowner has opened it
- ~~**QT-10** (high) Saving line-item edits deletes every line first, so a failed save leaves the quote empty~~
- **QT-11** (high) The portal's deposit Pay button hides the card fee that is actually charged
- ~~**QT-12** (high) The quote page labels quotes the homeowner opened or declined as 'Draft'~~
- ~~**WO-01** (high) Editing a work order unlinks its pool, and photos taken on a work order are attached to nothing~~
- **XC-02** (high) A quote that already became a job can be turned into a second job
- ~~**XC-03** (high) An invoice made from a job charges too little sales tax when the quote had a deposit~~
- ~~**XC-04** (high) Any company's owner can start the monthly recurring-invoice run for every company~~
- ~~**XC-05** (high) Converting a work order to a job drops the customer's reported problem, and the job's Instructions box never saves~~
- **XC-06** (high) Customer payments on emailed Stripe invoices never reach the payments ledger, so the app refuses to refund them
- **XC-07** (high) Deleting a job's only invoice leaves the job marked Invoiced, so it never shows as needing an invoice
- **XC-08** (high) Deleting a staff member who has clocked hours fails, but only after their jobs, team spots and activity history are already wiped
- ~~**XC-09** (high) Editing a work order and saving unlinks it from its pool~~
- ~~**XC-10** (high) Internal invoice notes, card-decline reasons and dispute details are shown to the homeowner~~
- ~~**XC-32** (high) After signing out, the next person to sign in on the same device is shown the previous person's cached lists, even from another company~~

## Work orders

### ~~WO-01 · high · Editing a work order unlinks its pool, and photos taken on a work order are attached to nothing~~

**Status 2026-09-23:** Fixed on main.

The work order page still looks for an old 'location_id' field that no longer exists. When an owner, manager or office user edits and saves a work order, even just the title, its link to the pool is silently removed while the page says 'Work order updated'. Photos uploaded or taken on a work order are saved with no pool and no work order. The photo section always says 'No photos yet', and the photos only turn up under Photos > Unassigned.

- **Where:** src/pages/RequestDetail.tsx:359 (setEditLocationId(request.location_id || "")), :288 (property_id: editLocationId || null), :611 (Saved picker then defaults to 'Customer address'), :829 (locationId={request.location_id || null}), :441/:448/:480/:483 (convert links use location_id); src/components/RequestPhotos.tsx:52 (if (!locationId) return []), :106; src/lib/upload-location-photo.ts:11-40 (no work order option), :237 (property_id: opts.locationId); src/integrations/supabase/types.ts:7017-7041 (work_orders has property_id, no location_id)
- **Fix:** Replace request.location_id with request.property_id in RequestDetail: startEditing (:359), the RequestPhotos prop (:829) and the four convert links. Add a workOrderId option to UploadLocationPhotoOpts and the photo outbox so visit_photos.work_order_id gets written. Showing the whole pool's photos or only this work order's in the gallery is a product call (see the comment at RequestPhotos.tsx:36-47). Optionally include error.message in the 'Failed to save changes' toast (:292). *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-work-orders-8`, `T-work-orders-20`, `T-work-orders-26`, `S-wo-edit`, `S-rp-wo-edit-vs-reschedule`, `S-wo-photos-upload`, `S-wo-photos-view`, `S-rp-wo-photos`
- **Tests:** e2e/work-orders.spec.ts:2105 [chromium] detail view and editing > editing only the title keeps the work order's property; e2e/work-orders.spec.ts:2889 [chromium] photos > an uploaded photo is recorded against this work order and appears in its gallery; e2e/work-orders.spec.ts:2889 [mobile] photos > an uploaded photo is recorded against this work order and appears in its gallery

### ~~WO-02 · medium · A new work order can be saved with no client and no address~~

**Status 2026-09-23:** Fixed on main.

'Customer - Location' is marked required, but Save never checks it. A work order with a type, date and tech but no client gets created with no client, no pool and no address, so there is nobody to bill and nowhere to send the tech. Converting it to a quote or job later fails (see the separate conversion bug).

- **Where:** src/pages/RequestCreate.tsx:190-221 (checks type, date, time window, tech and a missing address, never customerId), :245 (customer_id: customerId || null), :466 (required asterisk)
- **Fix:** At the top of handleSave: if (!customerId) { toast.error('Select a customer or location'); return; } *(safe)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-work-orders-6`, `S-wo-create`
- **Tests:** e2e/work-orders.spec.ts:1759 [chromium] new work order form > Save refuses a work order with no client and no address

### ~~WO-03 · medium · On a phone, the app-wide + button covers the + on a client's or lead's page, so new records start without the client~~

**Status 2026-09-23:** Already fixed on main by an earlier change.

**Fixed 2026-09-17 (fix/shell-dashboards-exports).** The global + is no longer drawn on /customer/, /lead/, /location/ or /route/ pages, which put their own + (or, on a route, Optimize) in that corner. On a lead's page, Work Order now opens `/requests/new?lead=<id>` like Schedule Work Order, and Expense on the client and lead menus opens the new-expense form (`/expenses?new=1`). An owner on those pages uses the page's own + or the tab bar; the pool page's + still has no Work Order, Quote or Job entry. Marker removed; a mobile test for the lead's + was added.

For owners and managers on a phone, the page's own + button, which fills in the client, sits exactly underneath the app-wide + button. Tapping + opens the general menu instead, so a new work order, quote, job or invoice starts with no client and the user has to find the client again. The client's own create menu can't be reached.

- **Where:** src/components/MobileCreateFab.tsx:8-25 (no /customer/ or /lead/ in hidden routes), :44-45 (shown to admin and manager), :63 (fixed bottom-[4.5rem] right-4 z-50); src/pages/CustomerDetail.tsx:2413-2440 and src/pages/LeadDetail.tsx:926-935 (same position and z-50); src/App.tsx:461 (global button rendered after the page)
- **Fix:** Add '/customer/' and '/lead/' to MobileCreateFab's hiddenPrefixes (it already hides itself on /requests/:id), or let a page register a client-scoped item list with the global button. *(safe)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-work-orders-23`, `S-rp-phone-fab-overlap-customer-lead`
- **Tests:** e2e/work-orders.spec.ts:1966 [mobile] creating from a lead or a client on a phone > on a client's page the + opens that client's menu, and Work Order carries the client

### ~~WO-04 · medium · Starting a work order from a client's page labels the client a 'Lead' and doesn't link their pool~~

**Status 2026-09-23:** Fixed on main.

New > Work Order on a client's page fills in the client but shows '<name> (Lead)', even for an active paying client. No pool gets linked, even when the client has only one, so the saved work order points at the client's billing address instead of the pool.

- **Where:** src/pages/RequestCreate.tsx:35-38 (only customerId preset from ?customer=), :142 (selectedLead set for any customer with no picked property), :476-478 (' (Lead)' appended unconditionally), :534 (the preview does check lead_pipeline_status), :224-235 (billing address snapshot saved as the location); src/pages/CustomerDetail.tsx:1086, :1169, :2417
- **Fix:** Append ' (Lead)' only when selectedLead.lead_pipeline_status is set, as the preview at :534 does. When ?customer= names a client with exactly one active pool, preselect that pool; otherwise prompt the user to pick one. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-work-orders-24`, `S-wo-create-picker`, `S-wo-create-from-customer`
- **Tests:** e2e/work-orders.spec.ts:1988 [mobile] creating from a lead or a client on a phone > a work order started from a client with a property links that property

### ~~WO-05 · medium · The Work Orders list only loads the newest 500, so older work orders silently drop out of the list, counts, search and export~~

**Status 2026-09-23:** Fixed on main.

The list reads at most 500 work orders, newest first, and archived ones count toward that limit. Once a company has more than 500, older open work orders, including overdue and unscheduled ones, disappear from the list, the Overview counts, search and the CSV export, with no warning. The export still says 'Exported N work orders' as if it were complete. The test company hasn't reached 500 yet.

- **Where:** src/pages/Requests.tsx:80-84 (.order(created_at desc).limit(500), no paging), :134-152 (stats built from the capped array), :155-183 (filters and search run in the browser on it), :305-341 and :367 (export of the capped list)
- **Fix:** Page the query, or filter status, type and search on the server, instead of capping at 500. Compute the Overview counts with count queries. Build the export from a full paginated fetch (paginateAll, as RequestCreate already does). *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-work-orders-0`, `S-wo-list-view`, `S-wo-list-summary-stats`, `S-wo-export-csv`
- **Tests:** e2e/work-orders.spec.ts:1070 [chromium] work order list > the list badges, filters, searches, sorts and counts exactly what it loaded

### ~~WO-06 · medium · Work order CSV export lets text starting with = run as a spreadsheet formula~~

**Status 2026-09-23:** Fixed on main.

Export writes customer names, titles and descriptions exactly as stored. A value starting with = + - or @, which anyone who can edit a customer name or submit a request controls, opens in Excel or Google Sheets as a live formula.

- **Where:** src/pages/Requests.tsx:355-358 (escape only quotes on a quote, comma or newline)
- **Fix:** Prefix any cell that starts with = + - @, a tab or a carriage return with a single quote before escaping; share one CSV helper with the report exports (XC-15). *(safe)*
- **Confidence:** verifier and an independent skeptic. Found by a failing a failing test and code reading.
- **Claims:** `T-work-orders-1`, `S-wo-export-csv`
- **Tests:** e2e/work-orders.spec.ts: work order list > Export writes one row per listed work order, with its comments, and cannot inject a formula

### ~~WO-07 · medium · Work orders marked Scheduled or Cancelled show 'Please Select' on the list, can't be filtered, and cancelled ones stay in the active list~~

**Status 2026-09-23:** Fixed on main.

The work order page lets you set Scheduled or Cancelled, but the Work Orders list doesn't recognise either status. Both get the badge 'Please Select', the Status filter has no option for them, and a cancelled work order still shows under 'All' as if it were active. The list also calls 'triaged' 'Assessment complete', while the work order page calls it 'Triaged'.

- **Where:** src/pages/Requests.tsx:48-57 (statusConfig has no scheduled or cancelled), :111-131 (only 'new' gets a derived status), :160 ('All' hides only 'closed'), :431-439 (Status options come from statusConfig), :485 and :622 (fallback to statusConfig.new = 'Please Select'); src/pages/RequestDetail.tsx:61 (MANUAL_STATUS_KEYS offers scheduled and cancelled), :63-65; src/integrations/supabase/types.ts:8385-8391 (work_order_status enum)
- **Fix:** Add 'scheduled' and 'cancelled' entries with real labels to statusConfig in Requests.tsx, which also adds them to the Status filter. Decide whether 'All' should hide cancelled work orders once Cancelled has its own option. Use the same label for 'triaged' on both screens. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-work-orders-0`, `T-work-orders-12`, `S-wo-list-view`, `S-wo-status-change`, `S-wo-list-status-filter`
- **Tests:** e2e/work-orders.spec.ts:1070 [chromium] work order list > the list badges, filters, searches, sorts and counts exactly what it loaded; e2e/work-orders.spec.ts:2287 [chromium] status controls on the detail page > Triaged stamps who and when once, and Scheduled gets a real badge on the list

### ~~WO-08 · low · A read-only user can change a work order's status or archive it and is told it saved, though nothing changed~~

**Status 2026-09-23:** Duplicate; fixed on main with the bug it duplicates.

The status dropdown and Archive are shown to every role, including read-only (reporter) accounts. The database refuses their change, but the page never checks whether any row was actually updated. It shows 'Status updated' while the work order stays exactly as it was.

- **Where:** src/pages/RequestDetail.tsx:212-233 (update without .select(), then success toast), :335-339 (Archive uses the same mutation), :455 and :487 (Archive not role-gated), :802-821 (status Select not role-gated), :313-326 (handleDelete already reads rows back for this reason); src/App.tsx:557 (plain ProtectedRoute); supabase/migrations/20260827120000_role_fence_in_the_database.sql:234, :317 (update allowed for owner, dispatcher, office, tech only)
- **Fix:** Use .update(patch).eq('id', id).select('id') and throw when no rows come back, as handleDelete does. Hide the status select and Archive for the reporter role only. Don't use usePermissions().isReadOnly here: it also covers technicians, who are allowed to update. *(safe)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-work-orders-14`, `S-wo-status-change`, `S-wo-archive-single`, `S-chain-wo-status-change`, `S-wo-role-gating`
- **Tests:** e2e/work-orders.spec.ts:2388 [chromium] status controls on the detail page > a status change that changed no rows is not reported as saved

### ~~WO-09 · low · Converting a work order that has no client fails with a confusing error~~

**Status 2026-09-23:** Fixed on main.

When a work order has no client, Convert to Quote and Convert to Job put the word 'null' into the link as the client. That can happen because the create form allows it, or because the client record was deleted. The quote or job form treats 'null' as a chosen client, so its 'pick a client' check passes, and Save then fails with a database error about an invalid id instead of asking for a client.

- **Where:** src/pages/RequestDetail.tsx:441, :448, :480, :483 (customer=${request.customer_id}); src/pages/QuoteCreate.tsx:77, :218, :322, :349; src/pages/JobCreate.tsx:155, :335, :548, :564; supabase/migrations/20260802180339_baseline_04_work_and_money.sql:58 (work order customer_id nullable, on delete set null)
- **Fix:** Build the convert links with URLSearchParams and add customer only when request.customer_id is set. As a backstop, have QuoteCreate and JobCreate treat a customer parameter that isn't a uuid as empty. *(safe)*
- **Confidence:** two independent reviewers. Found by code reading.
- **Claims:** `S-rp-wo-convert-menu`

### ~~WO-10 · low · Editing or rescheduling a work order allows times outside 6:00 AM to 8:00 PM, which the create form refuses~~

**Status 2026-09-23:** Fixed on main.

The New Work Order form refuses a service time before 6:00 AM or after 8:00 PM. The Edit and Reschedule form has no such check, so an existing work order can be moved to 11:00 PM, including by a technician rescheduling their own visit.

- **Where:** src/pages/RequestCreate.tsx:199-206 (window check), :635-636 (min/max); src/pages/RequestDetail.tsx:249-298 (saveEdits has no time check in either branch), :587 (time input without min/max)
- **Fix:** Move the 06:00-20:00 check into a shared helper. Call it at the top of saveEdits for both the reschedule branch and the full-edit branch, and add min/max to the edit time input. *(safe)*
- **Confidence:** verifier and an independent skeptic. Found by a failing test.
- **Claims:** `T-work-orders-10`
- **Tests:** e2e/work-orders.spec.ts:2189 [chromium] detail view and editing > an edited time outside 6:00 AM to 8:00 PM is refused, as it is on create

### WO-11 · low · Every work order says it was last updated 'by System'

**Status 2026-09-23:** Fixed in code on main. Live once its held migration is applied.

A work order's footer reads 'Updated ... by System' even right after a person created or edited it, because work orders don't record who changed them last. For a similar reason, the 'original_note' column in the CSV export is always empty: it reads a field that work orders don't have.

- **Where:** src/pages/RequestDetail.tsx:175, :191-192, :858 (reads request.updated_by; actorName(undefined) returns 'System'); src/integrations/supabase/types.ts:7017-7041 (work_orders has no updated_by or notes column); src/pages/Requests.tsx:341 (original_note: r.notes)
- **Fix:** Either add work_orders.updated_by with a BEFORE UPDATE trigger that stamps auth.uid() (held migration), or remove the '· by ...' part of the Updated line. Remove or rename the empty original_note column in the export. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-work-orders-7`, `S-wo-detail-view`, `S-wo-export-csv`
- **Tests:** e2e/work-orders.spec.ts:2066 [chromium] detail view and editing > the detail page shows the work order, who last updated it, and its original note

### WO-12 · low · Only the screen stops staff from deleting or rewriting other people's work order notes; the database doesn't

**Status 2026-09-23:** Fixed in code on main. Live once its held migration is applied.

The notes card shows the delete icon only to a note's author and says 'You can only delete your own notes'. The database, however, lets any staff member in the company, technicians included, delete or edit anyone's note, or post a note under someone else's name, with a direct API call. Job notes, added later, do enforce 'your own notes, or back office'. A manager removing a note is allowed by that rule and is not the problem here.

- **Where:** src/components/WorkOrderNotes.tsx:54-58 (client supplies user_id), :66-70 (plain delete by id, no row check), :99 (icon only for the author); supabase/migrations/20260823152908_missing_live_feature_objects.sql:133-140 (table recreated with tenantize only; the author-only policies from 20260817150351 were not restored); supabase/migrations/20260827120000_role_fence_in_the_database.sql:234-247 (default fence: every staff role may insert, update and delete); supabase/migrations/20260828120316_job_notes.sql:76-100 (job notes: own, or owner/dispatcher/office)
- **Fix:** Add a held migration that mirrors job_notes on work_order_comments: insert and update require user_id = auth.uid(), and a restrictive delete policy allows user_id = auth.uid() or owner, dispatcher and office. Add .select('id') in remove() so a refused delete shows an error. *(needs review)*
- **Confidence:** two independent reviewers. Found by code reading.
- **Claims:** `S-wo-notes-delete`

### ~~WO-13 · low · Searching work orders doesn't find them by the address shown in the Property column~~

**Status 2026-09-23:** Fixed on main.

When no pool is linked, the Property column shows the work order's own address or the client's address, and every new work order without a pool stores the client's address that way. Search only looks at the client name, title, type and a linked pool's street, so typing the address you can see on screen returns 0 results.

- **Where:** src/pages/Requests.tsx:163-170 (search matches customers.name, title, work_order_type, locations.address only), :273-280 (resolveProperty shows location_override, then the linked property, then the customer's address); src/pages/RequestCreate.tsx:224-235 (address snapshot written when no property is picked)
- **Fix:** Search the text the row actually shows: match formatProperty(resolveProperty(r)), which covers location_override, the linked property and the customer's address. *(safe)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-work-orders-0`, `S-wo-list-search`
- **Tests:** e2e/work-orders.spec.ts:1070 [chromium] work order list > the list badges, filters, searches, sorts and counts exactly what it loaded

### ~~WO-14 · low · Technicians are offered Convert to Quote and Delete on a work order, but neither can ever work for them~~

**Status 2026-09-23:** Fixed on main.

On a work order, a technician sees Convert to Quote, but the quote screen silently sends anyone who isn't an owner or manager back to Home. A technician who created the work order also sees Delete, but the database only lets owner, dispatcher and office users delete work orders, so it always ends in 'You don't have permission'. Nothing is damaged, but the menu offers two dead ends.

- **Where:** src/pages/RequestDetail.tsx:438-444 and :480-482 (Convert to Quote shown to every role), :459 and :494 (Delete shown to admin or creator); src/pages/QuoteCreate.tsx:70 (canAccess = isAdmin || isManager), :244 (redirect to /home); supabase/migrations/20260827120000_role_fence_in_the_database.sql:257, :317 (work_orders delete = owner, dispatcher, office)
- **Fix:** Show Convert to Quote only to viewers who pass QuoteCreate's canAccess. Show Delete only to roles the database lets delete (owner, dispatcher, office), keeping the converted rule. Check with the owner whether office users should now see Delete. *(needs review)*
- **Confidence:** verifier and an independent skeptic. Found by a failing test.
- **Claims:** `T-work-orders-15`
- **Tests:** e2e/work-orders.spec.ts:2561 [chromium] roles on the detail page > a technician reschedules only, cannot delete, and can convert to a job

### ~~WO-15 · low · The New Work Order picker offers pools that have been archived~~

**Status 2026-09-23:** Fixed on main.

The customer and pool picker on the New Work Order form lists every property, including pools archived on the Pools page or by archiving a client. A work order can be booked against a pool the company has shut down, even though the job, quote and invoice forms already hide archived pools.

- **Where:** src/pages/RequestCreate.tsx:123-130 (locations read with no active filter); src/pages/JobCreate.tsx:73 and src/pages/QuoteCreate.tsx:226 (.eq("active", true)); src/pages/Pools.tsx:335, :419 and src/lib/archive-customer.ts:94 (archiving sets active=false)
- **Fix:** Add .eq("active", true) to the RequestCreate locations query, as JobCreate.tsx:73 does. *(safe)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-work-orders-4`, `S-wo-create-picker`
- **Tests:** e2e/work-orders.spec.ts:1566 [chromium] new work order form > the picker hides archived clients and inactive properties, and Add new property creates the one it uses

### ~~WO-16 · low · What you type into a work order's custom fields is wiped while its saved values are still loading~~

**Status 2026-09-23:** Fixed on main.

While a work order's saved custom field values are loading, the card resets every field to its default each time it redraws, so anything a technician types disappears until loading finishes. On a slow phone connection that can take several seconds. If the load fails, the resets never stop.

- **Where:** src/components/WorkOrderCustomFields.tsx:234 (const { data: rows = [] } creates a new array on every render), :250-259 (the effect keyed on rows calls setValues with a new object each time)
- **Fix:** Use a module-level constant empty array as the default, or seed values only once the query has succeeded (isSuccess or dataUpdatedAt), once per load. *(safe)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-work-orders-19`, `S-wo-custom-fields-edit`
- **Tests:** e2e/work-orders.spec.ts:2804 [chromium] notes and custom fields > typing into a custom field survives the values load, and Save upserts on field_id,entity_id

### WO-17 · low · Work order types differ between screens: portal requests can't be filtered by type, and 'Filter Clean' can't be picked when creating

**Status 2026-09-23:** Fixed in code on main. Live once the edge functions listed in the release notes are deployed.

Requests a homeowner sends from the client portal are saved with the type 'service', which the office app never uses. No Type filter option shows them, not even 'Service Call', and phones show them with no type badge. Separately, the list and the edit form offer 'Filter Clean' but the New Work Order form doesn't, so that type can be set when editing but not when creating.

- **Where:** supabase/functions/client-portal/index.ts:1866 (work_order_type || "service"); src/pages/portal/ClientPortal.tsx:843 (sends only title and description); src/pages/Requests.tsx:38-46, :161 (exact match), :452; src/pages/RequestDetail.tsx:40-48, :543 (edit form offers Filter Clean); src/lib/request-types.ts:1-8 (no Filter Clean); src/pages/RequestCreate.tsx:451
- **Fix:** Keep one shared type list in src/lib/request-types.ts and use it in Requests, RequestDetail, RequestCreate and the client-portal function. Default portal requests to 'Service Call' and fix existing 'service' rows with a held migration, or add 'service' to the list. Decide whether Filter Clean should be a type you can create. *(needs review)*
- **Confidence:** verifier and an independent skeptic. Found by a failing a failing test and code reading.
- **Claims:** `T-work-orders-21`, `T-work-orders-0`, `T-work-orders-4`, `S-wo-list-type-filter`
- **Tests:** e2e/work-orders.spec.ts:3044 [chromium] contact links, print and portal requests > a portal service request lands as a new work order the office can find and filter; e2e/work-orders.spec.ts:1566 [chromium] new work order form > the picker hides archived clients and inactive properties, and Add new property creates the one it uses
- **Status (fix/portal):** Fixed; the server half needs client-portal deployed. The type list lives once, in supabase/functions/_shared/work-order-types.ts (Filter Clean included), and src/lib/request-types.ts, Requests, RequestDetail and RequestCreate all read it. The office reads a stored type through `canonicalWorkOrderType` (exact, then case-insensitive, then the legacy `service` as Service Call), so a portal request is found by the Service Call filter and badged even before the deploy. Types outside the list (the demo tenant's `inspection`, `green-to-clean`, `warranty`) are offered in the Type filter as their raw text. create_request always writes Service Call and ignores any type in the body. Product choices: portal requests are Service Call; a homeowner cannot set the type. The test now asserts the canonical type; marker T-work-orders-21 removed. The T-work-orders-0/-12 and -4 markers are other bugs and stay.

## Quotes and deposits

### ~~QT-01 · critical · The Collect Deposit screen won't open for any quote~~

**Status 2026-09-23:** Fixed on main.

Every quote's Collect Deposit page shows 'Deposit history unavailable' instead of the payment form, on desktop and on phones. The office can't record a cash or check deposit or start a card or bank checkout from any quote.

- **Where:** src/pages/CollectDeposit.tsx:63-70: readInFlightDepositHolds copies supabase.rpc into a local variable and calls it on its own. supabase-js rpc() runs `this.rest.rpc(...)`, so it throws 'Cannot read properties of undefined (reading 'rest')' before any request goes out. The error screen is at CollectDeposit.tsx:257-283. The code has not changed since the run.
- **Fix:** Keep the client attached, e.g. `const rpc = supabase.rpc.bind(supabase) as unknown as (...)`, or cast the client and call `(supabase as ...).rpc('quote_deposit_holds_in_flight', {...})`. Add a unit test that uses a class-based mock with `this`, so an unbound call fails. It is a one-line change, but it turns on the in-flight hold math for the first time, so check the deposit amounts after the fix. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing test.
- **Claims:** `T-quote-delivery-deposits-portal-24`, `T-quote-delivery-deposits-portal-25`, `T-quote-delivery-deposits-portal-26`, `T-quote-delivery-deposits-portal-27`, `T-quote-delivery-deposits-portal-28`, `T-quote-delivery-deposits-portal-29`, `T-quote-delivery-deposits-portal-30`
- **Tests:** e2e/quote-delivery-deposits-portal.spec.ts: a cash deposit writes one paid invoice, credits the quote, refuses a second, and shows on the quote page; e2e/quote-delivery-deposits-portal.spec.ts: a manager charges part of a card deposit through a stubbed Stripe Checkout (chromium and mobile); e2e/quote-delivery-deposits-portal.spec.ts: Save & Email Receipt sends the receipt for the amount that was recorded

### QT-02 · high · A deposit can still be paid on a quote the homeowner declined (or a draft, archived or converted quote)

**Status 2026-09-23:** Fixed in code on main. Live once the edge functions listed in the release notes are deployed.

When a homeowner opens a quote they declined, the portal still says 'Deposit due', sets up a Stripe card payment for it and lets them pay. The quote then stays 'declined' with money on it. The office's 'Collect D.' button also shows on declined quotes, and the server doesn't refuse.

- **Where:** src/pages/portal/ClientPortal.tsx:648-656 asks for a payment intent whenever remaining_cents > 0 and never checks status. supabase/functions/client-portal/index.ts:1155-1170 create_deposit_payment_intent doesn't even read status. supabase/functions/collect-deposit/index.ts:178-183 loadDepositState doesn't read status either. src/pages/QuoteDetail.tsx:800-804 shows 'Collect D.' for every status.
- **Fix:** In client-portal create_deposit_payment_intent and confirm_deposit_payment, select status and return 409 when it is draft, declined or expired (decide on converted). In QuoteView, skip the intent and show 'This quote was declined' for those statuses. For the office screen it is a product decision (a customer may decline online, then phone in with a check): either hide 'Collect D.' on declined or expired quotes, or ask the office to confirm. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `S-chain-portal-pay-deposit`, `S-portal-pay-deposit`, `S-chain-office-collect-deposit-checkout`, `T-quote-delivery-deposits-portal-32`, `T-quote-delivery-deposits-portal-33`, `T-quote-delivery-deposits-portal-27`
- **Tests:** e2e/quote-delivery-deposits-portal.spec.ts: the portal quote screen: no deposit intent on a declined quote, readable lines and totals, approve and decline, print (chromium and mobile); e2e/quote-delivery-deposits-portal.spec.ts: a manual deposit on a declined quote is refused

### QT-03 · high · A payment schedule built on a new quote is thrown away when the quote is saved

**Status 2026-09-23:** Safe default shipped on main. The owner decision in this entry is still open.

The office can split a quote into payments (e.g. 40% then 60%, first one as the deposit), and the form says 'Split into 2 invoices', but none of it is saved. Everything afterwards treats the quote as having no deposit, so the customer is asked for the full price. Opening the line editor and pressing Save also changes the quote's 'schedule' setting to 'none'.

- **Where:** src/pages/QuoteCreate.tsx:105-108 keeps schedulePayments in React state only. The insert at :361-363 writes deposit_mode 'schedule' with deposit_value 0 and no rows. No table or column holds the rows. supabase/functions/collect-deposit/index.ts:197-203 treats anything but 'deposit' as the full total. src/pages/QuoteDetail.tsx:377 loads only 'deposit' or 'none', and :327 writes deposit ? 'deposit' : 'none'.
- **Fix:** Product decision. Either save the schedule (a quote_payment_schedule table or a jsonb column with tenant RLS, read by collect-deposit, client-portal, QuoteDetail and the invoicing steps), or hide the Payment Schedule option until that exists. Meanwhile, map a schedule whose first row is flagged 'Required quote deposit' to deposit_mode 'deposit'. In QuoteDetail, keep 'schedule' across editor saves. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-quote-builder-10`, `T-quote-builder-16`, `S-quote-create-payment-schedule`, `S-quote-detail-edit-line-items`
- **Tests:** e2e/quote-builder.spec.ts: a two-row payment schedule with a required deposit is stored, not dropped; e2e/quote-builder.spec.ts: saving a payment-schedule quote in the line editor keeps its schedule

### ~~QT-04 · high · After 'Send as Text Message' on a new quote, Save and 'Mark as Awaiting Response' silently do nothing~~

**Status 2026-09-23:** Fixed on main.

The text option saves the quote and leaves the New Quote form open and editable. After that, every Save Quote or Mark as Awaiting Response press writes nothing, shows no message and stays on the page. Edits to prices, lines or the title are lost, and the quote stays a draft.

- **Where:** src/pages/QuoteCreate.tsx:318-320 `if (savedQuoteId) return savedQuoteId;` runs before validation, the write, the toast and navigation. :790 (Send as Text Message) sets savedQuoteId and stays on the page. :775 (Save Quote) and :844 (Mark as Awaiting Response) both go through handleSave. QuoteSmsDialog gets no onSent (:874-882).
- **Fix:** Keep the early return only for the email and text retry path (pass a flag). Otherwise, when savedQuoteId is set, update that quote (subject, notes, totals, deposit fields, and status and sent_at when andSend) and replace its line items, then show a toast and navigate. Or, after the text is sent, navigate to /quotes/:id so the stale form isn't left open. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-quote-builder-7`, `T-quote-delivery-deposits-portal-35`, `S-quote-create-save-draft`, `S-quote-create-send-sms`, `S-chain-quote-send-status`
- **Tests:** e2e/quote-builder.spec.ts: after 'Send as Text Message' has saved the quote, a later Save Quote still writes the edits; e2e/quote-delivery-deposits-portal.spec.ts: after Send as Text Message on the create form, later edits and Mark as Awaiting Response still save

### ~~QT-05 · high · An owner can delete a converted quote that has a paid deposit and a job~~

**Status 2026-09-23:** Fixed on main.

An owner can delete a quote that was turned into a job and has a deposit paid, with only a generic 'Are you sure?' prompt. The deposit record on the quote is gone, and the job loses its link to the quote, along with the lines and totals it showed.

- **Where:** src/pages/QuoteDetail.tsx:506-512 handleDelete and :612 canDeleteQuote (`isAdmin || ...`) never check status, deposit_paid_cents or linked jobs. supabase/migrations/20260902122000_same_tenant_fks_set_null_child_column_only.sql:65-66 sets jobs.quote_id to null on delete.
- **Fix:** Block delete (hide it in both More menus and refuse in handleDelete) when status is 'converted', deposit_paid_cents > 0, or a live job points at the quote, and suggest Archive instead. Back it with a BEFORE DELETE trigger on quotes that raises in those cases. *(needs review)*
- **Confidence:** contested: reviewers split, no tiebreak. Found by a failing a failing test and code reading.
- **Claims:** `T-quote-builder-20`, `S-chain-quote-delete`, `S-quote-detail-delete`
- **Tests:** e2e/quote-builder.spec.ts: an owner cannot delete a converted quote that holds a paid deposit and a linked job

### QT-06 · high · Editing a quote on its page accepts a deposit bigger than the quote

**Status 2026-09-23:** Fixed in code on main. Live once the edge functions listed in the release notes are deployed.

On an existing quote's page, the deposit dialog and the line editor's Save accept, for example, a $500 deposit on a $150 quote. The portal and Collect Deposit then ask the customer for the full $500. The link also says 'Add Deposit or Payment Schedule', but the dialog offers only a deposit.

- **Where:** src/pages/QuoteDetail.tsx:1517-1524 (dialog Save, no check) and :323-330 (handleSaveLineItems writes deposit_value unchecked). The link text is at :1096. The New Quote form blocks this case (src/pages/QuoteCreate.tsx:327-336, 'Deposit exceeds total'). collect-deposit/index.ts:197-203 and client-portal/index.ts:1170-1172 do not cap the deposit at the total.
- **Fix:** In the dialog Save and in handleSaveLineItems, work out the deposit against editTotalCents and refuse a percent above 100 or an amount above the total, with QuoteCreate's toast. Also cap required at amount_total in collect-deposit and client-portal. Rename the link to 'Add Deposit' until schedules are supported. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-quote-builder-15`, `S-quote-detail-edit-deposit`, `S-quote-detail-edit-line-items`
- **Tests:** e2e/quote-builder.spec.ts: the editor's deposit dialog refuses a deposit above the total, and offers the payment schedule it names

### ~~QT-07 · high · Homeowners can see the office's private internal notes on their quotes~~

**Status 2026-09-23:** Already fixed on main by an earlier change.

Anyone who opens the homeowner's quote link gets the staff-only 'internal notes' (and the id of the staff member who created the quote) in the page data. A note like 'customer is difficult, pad the price' reaches the customer's browser.

- **Where:** supabase/functions/client-portal/index.ts:1012-1017 get_quote runs select('*, quote_line_items(*)') with the service-role client, and :1124-1136 returns the whole row unfiltered. The internal notes are written at src/pages/QuoteCreate.tsx:353 (field labelled 'Leave an internal note for yourself or a team member', :758-763) and at src/pages/QuoteDetail.tsx:269.
- **Fix:** In get_quote, select only the columns the homeowner needs (id, quote_number, subject, status, notes, contract_text, amount_total, discount_amount, tax_rate, deposit_*, valid_until, sent_at, viewed_at, and the line items), or at least delete internal_notes and created_by before json(). Check get_invoice's select('*') the same way. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `S-quote-create-internal-notes`, `S-quote-detail-edit-internal-notes`, `S-chain-portal-view-quote`, `S-portal-view-quote`, `T-quote-delivery-deposits-portal-31`
- **Tests:** e2e/quote-delivery-deposits-portal.spec.ts: the portal API hides drafts and internal notes, records a view, gates declines, and lets the homeowner approve

### ~~QT-08 · high · Homeowners can see, and decline, quotes the office hasn't sent yet~~

**Status 2026-09-23:** Already fixed on main by an earlier change.

The homeowner's portal lists every draft quote the office is still working on, opens it, and lets the homeowner decline it. Half-finished prices reach the customer, and a draft can flip to 'declined' before it was ever sent.

- **Where:** supabase/functions/client-portal/index.ts:938-944 list_quotes filters only by customer_id, with no status filter. Compare list_invoices :598-607, which leaves drafts out on purpose. get_quote :1009-1024 has no draft check. The decline_quote gate at :984 blocks only converted, approved and expired, so a draft is accepted.
- **Fix:** list_quotes: add .in('status', ['sent','viewed','approved','declined','expired','converted']). get_quote and create_deposit_payment_intent: return 404 when status is draft. decline_quote: allow only sent or viewed. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `S-portal-list-quotes`, `S-chain-portal-view-quote`, `S-portal-view-quote`, `T-quote-delivery-deposits-portal-31`, `T-quote-delivery-deposits-portal-32`, `T-quote-delivery-deposits-portal-33`
- **Tests:** e2e/quote-delivery-deposits-portal.spec.ts: the portal API hides drafts and internal notes, records a view, gates declines, and lets the homeowner approve; e2e/quote-delivery-deposits-portal.spec.ts: the portal quote screen: no deposit intent on a declined quote, readable lines and totals, approve and decline, print (chromium and mobile)
- **Status (fix/portal):** Fixed; the server half needs client-portal deployed. list_quotes lists every status but draft, fenced to the token's tenant. get_quote answers a draft as not found before it records a view. decline_quote answers only a sent or viewed quote, refuses while deposit money is paid or clearing (409 `deposit_on_file`, read by the same helper get_quote uses), and writes a compare-and-set on the status and the deposit ledger it read. The portal page hides drafts even from a server that still sends them, and a quote that fails to load says it isn't available instead of spinning. The T-31 marker stays for QT-12 and until the deploy; the T-32/33 marker stays for QT-23 (its draft check now passes from the page).

### QT-09 · high · Paying a deposit doesn't mark the quote approved once the homeowner has opened it

**Status 2026-09-23:** Fixed in code on main. Live once the edge functions listed in the release notes are deployed.

Opening the quote link changes it from 'sent' to 'viewed'. The Stripe checkout payment approves a quote only if it is still 'sent', so a normal customer (open, read, pay) leaves the quote stuck at viewed. Deposits paid inside the portal never approve the quote at all.

- **Where:** supabase/functions/stripe-webhook/index.ts:1126-1133 does update status 'approved' with .eq('status','sent'). supabase/functions/client-portal/index.ts:1037-1044 changes sent to viewed on every get_quote. No other approval write exists: confirm_deposit_payment (:1441-1789) and the payment_intent.succeeded path never set approved.
- **Fix:** In stripe-webhook, approve from .in('status', ['sent','viewed']). When a portal deposit settles (confirm_deposit_payment success and the payment_intent.succeeded quote_deposit branch), set status 'approved' and approved_at when the status is sent or viewed and paid >= required. *(needs review)*
- **Confidence:** two independent reviewers. Found by code reading.
- **Claims:** `S-quote-collect-deposit-stripe-checkout`, `S-chain-office-collect-deposit-checkout`, `S-chain-portal-pay-deposit`, `S-portal-pay-deposit`

### ~~QT-10 · high · Saving line-item edits deletes every line first, so a failed save leaves the quote empty~~

**Status 2026-09-23:** Fixed on main.

The quote page's line editor deletes all of the quote's lines, then inserts the new ones. If that insert fails (a network drop, say), the customer's quote has no lines but still shows its old total. The totals update isn't checked either, so 'Line items updated' can appear when the totals didn't save.

- **Where:** src/pages/QuoteDetail.tsx:298 deletes and ignores the result. :318-321 inserts and throws on error with no rollback. :323-330 updates quotes without reading the error, then shows the success toast at :333-334.
- **Fix:** Replace the lines and totals in one database transaction (a SECURITY INVOKER RPC such as replace_quote_line_items(quote_id, lines jsonb, totals jsonb)), or insert the new rows first and delete the old ids afterwards. Check the quotes update error before showing success. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-quote-builder-17`, `S-quote-detail-edit-line-items`
- **Tests:** e2e/quote-builder.spec.ts: a failed line insert during the editor save leaves the quote's lines in place

### QT-11 · high · The portal's deposit Pay button hides the card fee that is actually charged

**Status 2026-09-23:** Fixed in code on main. Live once the edge functions listed in the release notes are deployed.

For a company with a card surcharge set, the homeowner's 'Deposit due' and 'Pay $X' show the deposit without the fee, but their card is charged the deposit plus the fee. Ticking 'save this card' after the page loads is also ignored.

- **Where:** src/pages/portal/ClientPortal.tsx:652 calls create_deposit_payment_intent with no payment_method_type. supabase/functions/client-portal/index.ts:1331-1333 then defaults to a card and adds surchargeCents to the charge. ClientPortal.tsx:735-736 and :749 show money(dep.remaining_cents), and the intent response's total and surcharge are ignored. The intent is made once on load with savedMethod=false (:648-656), so a later toggle never reaches setup_future_usage (:1373).
- **Fix:** Offer the card or bank choice the invoice view already has (ClientPortal.tsx:330-334) and send payment_method_type. Show the response's surcharge_cents and total_amount_cents in 'Deposit due' and on the Pay button. Make the intent again when the method or the save toggle changes. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `S-portal-pay-deposit`, `T-quote-delivery-deposits-portal-32`, `T-quote-delivery-deposits-portal-33`
- **Tests:** e2e/quote-delivery-deposits-portal.spec.ts: the portal quote screen: no deposit intent on a declined quote, readable lines and totals, approve and decline, print (chromium and mobile)
- **Status (fix/portal):** Fixed on the page; no deploy needed. The deposit offers Bank (ACH, no fee) and Card, sends `payment_method_type`, and shows the fee and total of the intent the server minted on the headline, in a breakdown and on the Pay button. Figures from an earlier intent are cleared before every new request, a reload after a payment never clears the form or asks for another intent, and the method and save controls are disabled while a payment is being confirmed. The save choice is IP-37. Product decision: Bank is offered on portal deposits, as Collect Deposit and the portal invoice already do. Covered by the new intercepted test in e2e/payments-and-invoice-portal.spec.ts (portal: paying a quote deposit, intercepted).
  - **Follow-up (review), needs client-portal deployed:** making Bank the deposit default exposed two problems, both closed. (1) A company whose Stripe account cannot take bank payments (connect-onboarding asks for card_payments only, so most tenants) answered 502 and left the panel on "Preparing secure payment...". create_payment_intent and create_deposit_payment_intent now answer 409 `payment_method_unavailable`, and the page offers card with a short note. The refusal is learned once per portal session, not per document, so it costs one payment-form request, not two for every invoice or deposit opened. (2) A bank account typed in by hand ended in microdeposit verification: Stripe.js returned `requires_action`, which the page ignored, and nothing cancels a deposit form, so paying the deposit again by card would have taken it twice once the account was verified. Portal bank intents now ask for instant verification, and a form that still ends in microdeposits (an invoice form minted before the deploy, or Stripe not honouring the option) says the payment is waiting on verification, links to Stripe's verification page, and offers no second way to pay; any other `requires_action` shows "Payment not completed". Neither was ever live: the bank deposit default exists only on fix/portal.
  - **Product decision, for the owner to confirm:** portal bank payments (invoices and deposits) and wallet bank saves take only instantly verified bank accounts. A homeowner whose bank can't verify instantly pays by card or through the office. Every tenant's cc_surcharge_pct is 0 today; a tenant that sets one would charge those homeowners the card fee. Whether Stripe refuses the instant option on an account that cannot offer it, or accepts it and shows no bank option, can't be proven with the stubbed Stripe.js here: check on a test-mode connected account before deploying.
  - **Owner's separate choice:** asking for the ACH capability at onboarding would make Bank usable for every tenant.
  - **Still open (IP-07/QT-02 follow-ups):** an office-recorded payment cancels no open portal form, and the deposit path has no sibling-form cancel like confirm_payment's, so a card deposit form opened in a second tab before a bank deposit went to processing can still be confirmed and is only noted as over-collected.

### ~~QT-12 · high · The quote page labels quotes the homeowner opened or declined as 'Draft'~~

**Status 2026-09-23:** Fixed on main.

A quote the customer has viewed or turned down shows a grey 'Draft' badge on its own page, so the office thinks it was never sent. The decline reason, decline date and view date are never shown anywhere on the page.

- **Where:** src/pages/QuoteDetail.tsx:47-55 statusConfig has no 'viewed' or 'declined' key (and has unreachable rejected and changes_requested keys). :609 falls back to statusConfig.draft. The timeline at :1374-1380 shows only rejected_at, which nothing writes. The portal writes viewed at client-portal/index.ts:1037-1044 and declined, declined_at and decline_reason at :993-998. Quotes.tsx fixed this same fallback on the list page only.
- **Fix:** Add viewed ('Viewed') and declined ('Declined', red) to QuoteDetail's statusConfig, keyed on the quote_status enum like Quotes.tsx. Show a neutral label for any status it doesn't know instead of Draft. In the Timeline card, show viewed_at, declined_at and decline_reason in place of rejected_at. *(safe)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-quote-builder-21`, `S-chain-quote-send-status`, `S-quote-detail-view`, `T-quote-delivery-deposits-portal-31`
- **Tests:** e2e/quote-builder.spec.ts: the quote page labels every status, shows decline and view details, and offers Collect D. only where a deposit can be taken; e2e/quote-delivery-deposits-portal.spec.ts: the portal API hides drafts and internal notes, records a view, gates declines, and lets the homeowner approve

### ~~QT-13 · medium · 'Create new item' from a quote line saves the selling price as the item's cost, and doesn't link the line to it~~

**Status 2026-09-23:** Fixed on main.

Saving a typed line to the catalog puts the sale price in the cost field, so the catalog shows cost equal to price and profit looks like zero. The quote line isn't linked to the new catalog item either, so the job can't show a cost for it.

- **Where:** src/pages/QuoteCreate.tsx:254-262 and src/pages/QuoteDetail.tsx:396-404 insert unit_cost: unitCost (the line's unit price) with no .select('id'), and never set the line's product_id. src/pages/settings/ProductsServicesTab.tsx:47-51 productCost falls back to unit_cost when unit_cost_cents is 0.
- **Fix:** In both saveNewProduct functions, write only unit_price_cents (leave unit_cost and unit_cost_cents unset or 0), add .select('id').single(), and set that line's product_id to the returned id. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-quote-builder-1`, `T-quote-builder-14`, `S-quote-create-catalog-new-item`
- **Tests:** e2e/quote-builder.spec.ts: New > Quote from a client page builds a priced draft: catalog, new item, optional, drag, remove, discount, tax; e2e/quote-builder.spec.ts: the line editor replaces the lines and totals; the footer subtotal leaves out the optional line

### ~~QT-14 · medium · 'Send as Email' on a new quote marks it sent before the email goes out~~

**Status 2026-09-23:** Fixed on main.

From the New Quote form, the quote is saved as 'Awaiting response' with a sent date before the email is attempted. If the email fails, the quote still looks sent, and a non-owner creator loses the Delete option. There is one warning toast, and the list gives no other sign. The dialog title also reads 'Email quote #Auto'.

- **Where:** src/pages/QuoteCreate.tsx:899 calls handleSave(true), which inserts status 'sent' with sent_at (:359-360) and navigates to /quotes (:408) before send-quote-email is invoked (:901). send-quote-email already moves a draft to sent, but only after a successful send. The quote page's own email path (QuoteDetail.tsx:1421-1440) doesn't pre-mark anything. quoteNumber="Auto" is passed to the dialog.
- **Fix:** In the QuoteEmailDialog onSend of QuoteCreate, call handleSave(false, true) to save a draft and stay on the page, then invoke send-quote-email (which marks the quote sent on success). Navigate only after success, and leave the dialog open on failure so the office can retry. Pass a better label than 'Auto'. *(safe)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-quote-delivery-deposits-portal-34`, `S-quote-create-send-email`
- **Tests:** e2e/quote-delivery-deposits-portal.spec.ts: a create-form email that fails to deliver leaves the new quote a draft

### ~~QT-15 · medium · A discount bigger than the subtotal saves a quote with a negative total~~

**Status 2026-09-23:** Fixed on main.

A $50 discount on a $20 job saves the quote at -$30.00 (with negative tax), and it can then be sent and converted as a quote that owes the customer money.

- **Where:** src/pages/QuoteCreate.tsx:239-242 works out tax and total with no lower limit. The discount input at :622-632 has no max, and handleSave (:314-345) checks only the deposit. The same math is in src/pages/QuoteDetail.tsx:201-204, and handleSaveLineItems has no check.
- **Fix:** Refuse to save (toast) when the discount exceeds the subtotal, in both handleSave and handleSaveLineItems, or cap it with Math.min. Add max to the discount input. Consider a DB check amount_total >= 0 and discount_amount >= 0 on quotes, like invoices have. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-quote-builder-8`, `S-quote-create-discount`
- **Tests:** e2e/quote-builder.spec.ts: a discount larger than the subtotal is refused instead of saving a negative total

### ~~QT-16 · medium · A failed save leaves an empty quote behind, and saving again makes a duplicate~~

**Status 2026-09-23:** Fixed on main.

If the line items fail to save on the New Quote form, the quote itself is already saved with its total and no lines. Pressing Save again creates a second copy. Create Similar does the same: a failed copy leaves a priced '(Copy)' quote with no lines.

- **Where:** src/pages/QuoteCreate.tsx:348-398: the quote insert comes first, then the line insert throws at :394-395 with no rollback, and setSavedQuoteId runs only on success (:398). src/pages/QuoteDetail.tsx:461-494 handleCreateSimilar inserts the quote at :461-477, then the lines at :480-494, with no cleanup.
- **Fix:** Create the quote and its lines in one transaction (a SECURITY INVOKER RPC such as create_quote_with_lines(quote jsonb, lines jsonb) and duplicate_quote(id)). Or, when the line insert fails, delete the just-inserted quote before showing the error. Upload images after the transaction commits. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-quote-builder-12`, `T-quote-builder-18`, `S-quote-create-save-draft`
- **Tests:** e2e/quote-builder.spec.ts: a failed line-item insert does not leave an empty quote behind, and pressing Save again does not duplicate it; e2e/quote-builder.spec.ts: Create Similar copies the draft and its lines, and a failed copy leaves no empty '(Copy)' behind

### ~~QT-17 · medium · Homeowners can't approve (or decline) a quote online, though the send screens say they can~~

**Status 2026-09-23:** Already fixed on main by an earlier change.

The email and text dialogs tell the office the customer gets a link to 'view and approve' the quote, but the portal has no Approve button and the server has no approve action. A quote with no deposit can never be approved by the homeowner, and the decline action on the server has no button either.

- **Where:** src/components/QuoteEmailDialog.tsx:118 and src/components/QuoteSmsDialog.tsx:124 promise approval. The customer email template quote-portal-link.tsx:60 says 'review, approve'. supabase/functions/client-portal/index.ts has quote actions list_quotes (:938), decline_quote (:959) and get_quote (:1009), with no approve. src/pages/portal/ClientPortal.tsx:726-763 has no approve or decline control.
- **Fix:** Add an approve_quote action modelled on decline_quote (scoped to the customer, allowed only from sent or viewed, sets status 'approved' and approved_at) and Approve and Decline buttons in QuoteView. Until then, change the dialog and template wording to 'view'. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `S-portal-approve-quote`, `T-quote-delivery-deposits-portal-31`, `T-quote-delivery-deposits-portal-32`, `T-quote-delivery-deposits-portal-33`
- **Tests:** e2e/quote-delivery-deposits-portal.spec.ts: the portal API hides drafts and internal notes, records a view, gates declines, and lets the homeowner approve; e2e/quote-delivery-deposits-portal.spec.ts: the portal quote screen: no deposit intent on a declined quote, readable lines and totals, approve and decline, print
- **Status (fix/portal):** Fixed; needs client-portal deployed. A new `approve_quote` action approves a sent or viewed quote with a compare-and-set and `approved_at`, and the portal quote page has Approve and Decline buttons, each behind a confirmation (Decline takes an optional reason). Decline is withheld on the page, and refused by decline_quote, once any deposit money is paid or clearing, and the homeowner is told to contact the company to cancel. The no-deposit panel now follows the status, so a declined quote is no longer told the work will be scheduled. Product defaults, for the owner to confirm: Approve is offered with a deposit still outstanding; a declined, expired or converted quote cannot be approved online; there is no e-signature; valid_until is not enforced; the office is not notified of a portal approve or decline. The dialog and template wording is now true and is unchanged. The Approve and Decline checks in T-32/33 pass from the page; T-31's approve check passes once client-portal is deployed.

### ~~QT-18 · medium · Jobs made from quotes show a $0.00 subtotal and never show the required deposit~~

**Status 2026-09-23:** Already fixed on main by an earlier change.

On a job created from a quote made in the app, the Subtotal reads $0.00 above the real total. The 'Required deposit' and 'Outstanding deposit' rows never appear, even when the quote asks for a deposit.

- **Where:** src/pages/JobDetail.tsx:467 reads quotes.subtotal_cents and deposit_required_cents. :829-833 shows the deposit only when deposit_required_cents > 0, and :846 uses subtotal_cents. No app code, trigger or function writes those columns (or tax_cents): src/pages/QuoteCreate.tsx:348-368 and QuoteDetail.tsx:323-330 and :461-477 don't set them. They are plain `default 0` columns in migrations/20260802180339_baseline_04_work_and_money.sql:78-81, and only the seed script fills them.
- **Fix:** Preferred: have JobDetail work the figures out the way QuoteDetail and CollectDeposit do (deposit = percent ? round(total*value/100) : round(value*100); subtotal = non-optional line sum, or total minus tax plus discount). Or have every quote writer (or a BEFORE INSERT/UPDATE trigger) fill subtotal_cents, tax_cents and deposit_required_cents, and backfill existing quotes. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-quote-builder-1`, `T-quote-builder-9`, `T-quote-delivery-deposits-portal-30`, `S-chain-job-deposit-display`, `S-quote-create-deposit`, `S-quote-create-tax`
- **Tests:** e2e/quote-builder.spec.ts: New > Quote from a client page builds a priced draft: catalog, new item, optional, drag, remove, discount, tax; e2e/quote-builder.spec.ts: the company default deposit is applied, a dollar deposit above the total is blocked, and the deposit is saved in full; e2e/quote-delivery-deposits-portal.spec.ts: deposit holds are read-only from the browser, a payment schedule collects the full total, and the job page shows the quote's deposit

### QT-19 · medium · Photos attached to quote lines are uploaded but never saved on the quote

**Status 2026-09-23:** Fixed in code on main. Live once its held migration is applied.

The office can attach a photo to a quote line, and it uploads, but nothing records it on the line. The photo never appears on the quote, and the uploaded file is left in storage.

- **Where:** src/pages/QuoteCreate.tsx:373-391 works out imageUrl but leaves it out of the inserted row. src/pages/QuoteDetail.tsx:299-317 does the same. The live quote_line_items table has no image column (src/integrations/supabase/types.ts:4694-4707), yet QuoteDetail reads li.image_url. removeImage's cleanup reads _uploadedPath (QuoteCreate.tsx:281), which nothing ever sets.
- **Fix:** Add a nullable image_url text column to quote_line_items as a held migration, regenerate types, and write image_url: imageUrl in both inserts (and in Create Similar). Or remove the photo picker if line photos are out of scope. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-quote-builder-11`, `T-quote-builder-14`, `S-quote-create-line-item-image`, `S-quote-detail-line-item-controls`
- **Tests:** e2e/quote-builder.spec.ts: a line photo is uploaded on save and its path is kept on the line; e2e/quote-builder.spec.ts: the line editor replaces the lines and totals; the footer subtotal leaves out the optional line

### QT-20 · medium · Several controls on Collect Deposit do nothing (Save card, Name on card, Change address)

**Status 2026-09-23:** Fixed in code on main. Live once the edge functions listed in the release notes are deployed.

Ticking 'Save card for future use' never saves the card, so the office thinks it can charge the customer later when it can't. The 'Name on card' box is never sent, and the billing-address 'Change' button does nothing.

- **Where:** src/pages/CollectDeposit.tsx:746 `<Checkbox id="save-card" />` has no state and nothing sends it. collect-deposit/index.ts:670-719 sets no setup_future_usage. The Name on card input at :695 is uncontrolled, and the body sends customer_name from the customer record. The Change button at :707 has no onClick.
- **Fix:** Either wire them (save-card state, then body.save_card, then payment_intent_data.setup_future_usage 'off_session' for card, included in the idempotency fingerprint; send the typed name; open an address editor) or remove the three controls. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `S-quote-collect-deposit-method-amount`, `T-quote-delivery-deposits-portal-25`
- **Tests:** e2e/quote-delivery-deposits-portal.spec.ts: a manager charges part of a card deposit through a stubbed Stripe Checkout

### ~~QT-21 · medium · The card fee disappears from Collect Deposit when you open it from the quote page~~

**Status 2026-09-23:** Fixed on main.

Arriving at Collect Deposit from the quote page (the normal route) reuses a cached company-settings record that has no card-fee field. The office screen shows no fee and a lower total, while the Stripe checkout still adds the fee.

- **Where:** src/pages/QuoteDetail.tsx:167-175 and src/components/DocumentCompanyHeader.tsx:39-46 cache queryKey ['company-settings'] with only company_name, email (and a few display fields). src/pages/CollectDeposit.tsx:111-119 uses the same key with staleTime 10 minutes, so it gets that partial row. At :335 cc_surcharge_pct is then undefined and becomes 0. supabase/functions/collect-deposit/index.ts:629 and :686-691 still add the fee line. Found by reading the code in this claim; the test never reached it because the page doesn't load.
- **Fix:** Give each narrow select its own query key (e.g. ['company-settings', 'identity']), or make CollectDeposit use ['company-settings', 'full'] or a dedicated ['company-surcharge'] key. Better still, show the surcharge the server will apply. *(needs review)*
- **Confidence:** one reviewer only. Found by code reading.
- **Claims:** `T-quote-delivery-deposits-portal-25`
- **Tests:** e2e/quote-delivery-deposits-portal.spec.ts: a manager charges part of a card deposit through a stubbed Stripe Checkout

### ~~QT-22 · medium · The deposit receipt emailed from Collect Deposit says $0.00~~

**Status 2026-09-23:** Fixed on main.

When the office records a deposit at the default amount and clicks 'Save & Email Receipt', the receipt dialog and the email say $0.00, although the full deposit was recorded.

- **Where:** src/pages/CollectDeposit.tsx:330 sets chargeAmountCents to outstandingCents when no amount was typed. After recording, :536-538 refreshes the paid totals, so outstanding drops to 0. handleSendReceipt sends amount_cents: chargeAmountCents (:585), and the dialog shows formatCents(chargeAmountCents) (:929), while recordedCents (:533) holds the real amount.
- **Fix:** Store the recorded amount with the saved invoice (setSavedInvoice({ id, invoice_number, amount_cents: recordedCents })). Use it both for amount_cents in handleSendReceipt and for the dialog's amountFormatted. Key the dialog on the invoice id so its default text is rebuilt. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-quote-delivery-deposits-portal-28`, `S-quote-collect-deposit-email-receipt`
- **Tests:** e2e/quote-delivery-deposits-portal.spec.ts: Save & Email Receipt sends the receipt for the amount that was recorded

### QT-23 · medium · The homeowner's quote screen is confusing: raw '[OPTIONAL]' text, no discount or tax, no contract terms, wrong quote number

**Status 2026-09-23:** Fixed in code on main. Live once the edge functions listed in the release notes are deployed.

In the portal, optional lines appear as '[OPTIONAL] Name: ' with a price, discount and tax are never shown so the lines don't add up to the Total, the contract/disclaimer text is never shown, and the heading uses a random code instead of the quote number in the email. Declined quotes (and drafts) are filed under 'Awaiting Response'.

- **Where:** src/pages/portal/ClientPortal.tsx:701 renders li.description raw. :711 shows only Total. :722 shows notes but never contract_text. :680 shows 'Quote #' plus q.id.slice(0,8). :558-563 classify() has no 'declined' or 'draft' case, so they fall into 'awaiting'. supabase/functions/client-portal/index.ts:940 list_quotes doesn't select quote_number.
- **Fix:** In QuoteView, strip '[OPTIONAL] ' and split name and description like QuoteDetail.tsx:1115-1119, marking those lines Optional. Show Subtotal, Discount and Tax before Total, and render contract_text under the notes. Use quote_number (padded) in the heading and list, adding it to list_quotes' select. Give 'declined' its own group or put it under archived. *(safe)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-quote-delivery-deposits-portal-32`, `T-quote-delivery-deposits-portal-33`, `S-portal-view-quote`, `S-portal-list-quotes`, `S-quote-create-line-item-optional`, `S-quote-detail-edit-contract`
- **Tests:** e2e/quote-delivery-deposits-portal.spec.ts: the portal quote screen: no deposit intent on a declined quote, readable lines and totals, approve and decline, print (chromium and mobile)
- **Status (fix/portal):** Fixed on the page; list_quotes' quote_number needs client-portal deployed. Lines show the name and detail without the `[OPTIONAL] ` storage prefix, and an add-on is labelled 'Optional, not included in the total'. The totals show Subtotal (only when the lines rebuild the stored total), Discount, Tax (rate%) and Total, using the writers' formula (_shared/quote-lines.ts `quoteTotalsBreakdown`). The contract text shows as 'Contract / Disclaimer'. The heading and list card show the office's quote number padded to three digits, with an id prefix only when a quote has none (the card keeps the prefix until the deploy). A declined quote has its own Declined section. Marker T-32/33 removed; the test passes on chromium and mobile.

### ~~QT-24 · medium · The quote page's Subtotal includes optional lines, so it doesn't match the Total~~

**Status 2026-09-23:** Fixed on main.

On a saved quote, the footer Subtotal adds in the optional add-on lines while the Total leaves them out. A $237.50 quote shows a $277.50 subtotal above it.

- **Where:** src/pages/QuoteDetail.tsx:1179 sums every li.amount. amount_total leaves optional lines out (QuoteDetail.tsx:200, QuoteCreate.tsx:238). ClientPreviewDialog.tsx:59 sums the same way.
- **Fix:** Compute the footer subtotal from lines whose description does not start with '[OPTIONAL] ' (same in ClientPreviewDialog), and list optional lines separately if wanted. *(safe)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-quote-builder-14`, `S-quote-create-line-item-optional`, `S-quote-detail-view`
- **Tests:** e2e/quote-builder.spec.ts: the line editor replaces the lines and totals; the footer subtotal leaves out the optional line

### ~~QT-25 · medium · There is no way to collect a deposit from a quote on a phone~~

**Status 2026-09-23:** Fixed on main.

On a phone, the quote page's action bar and More menu have no Collect Deposit entry. The only button is in the desktop-only bar, so staff in the field can only reach the screen by typing the web address.

- **Where:** src/pages/QuoteDetail.tsx:635-729 is the md:hidden phone bar: its More menu has Convert, Create Similar, Email, Text, Approved, Archive, Print, View as Client and Delete, but no collect-deposit. The only navigate to /quotes/:id/collect-deposit is at :800-804, inside the `hidden md:block` desktop bar (:732).
- **Fix:** Add a 'Collect Deposit' DropdownMenuItem (CreditCard icon) to the phone More menu that navigates to `/quotes/${id}/collect-deposit`, with the same visibility rule as the desktop button. *(safe)*
- **Confidence:** contested: reviewers split, no tiebreak. Found by a failing a failing test and code reading.
- **Claims:** `S-rp-quote-detail-actions-phone-vs-desktop`, `S-quote-detail-collect-deposit-nav`, `T-quote-delivery-deposits-portal-26`
- **Tests:** e2e/quote-delivery-deposits-portal.spec.ts: a manager charges part of a card deposit through a stubbed Stripe Checkout (mobile)

### ~~QT-26 · low · 'Apply to all future quotes' under the contract does nothing~~

**Status 2026-09-23:** Fixed on main.

The office can tick 'Apply to all future quotes' under the contract/disclaimer and save, but the company's default contract never changes, so the next quote starts with the old text.

- **Where:** src/pages/QuoteCreate.tsx:749-750 renders `<Checkbox id="apply-future" />` with no state or handler. handleSave writes only quotes.contract_text (:354). The only writer of document_settings.quote_contract_disclaimer is settings/BusinessProfilesTab.tsx:188.
- **Fix:** Product decision: either make it a controlled checkbox and, on a successful save by an admin, upsert document_settings.quote_contract_disclaimer and invalidate its query, or remove it and point to Settings > Documents. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-quote-builder-5`, `S-quote-create-contract`
- **Tests:** e2e/quote-builder.spec.ts: 'Apply to all future quotes' saves the contract as the tenant default, without this run changing document_settings

### ~~QT-27 · low · 'Client view' on the New Quote form shows an empty $0.00 quote, and 'Add Text' adds a priced line~~

**Status 2026-09-23:** Fixed on main.

The preview meant to show 'how the client will see this' shows no lines and $0.00 while the office is building the quote, with no discount, tax or deposit. The 'Add Text' button adds another priced line instead of a text-only note.

- **Where:** src/pages/QuoteCreate.tsx:856-873 passes the lines as quote_line_items (:864) with no amount, discount, tax or deposit, and no docSettings. src/components/ClientPreviewDialog.tsx:58-59 reads data.line_items and sums li.amount. QuoteCreate.tsx:600 'Add Text' calls the same addLineItem as :578.
- **Fix:** Pass line_items (with amount = round(qty*unit*100)), discount_amount, tax_rate, deposit_mode, deposit_type, deposit_value, notes, contract_text and docSettings to the preview. Make 'Add Text' add a text-only line, or remove the button. *(safe)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-quote-builder-4`, `S-quote-create-client-preview`
- **Tests:** e2e/quote-builder.spec.ts: the Client view preview lists the lines being typed

### QT-28 · low · Managers are offered Delete on their own draft quotes, but it always fails

**Status 2026-09-23:** Safe default shipped on main. The owner decision in this entry is still open.

A manager who created an unsent draft sees Delete in the menu. Pressing it always ends in 'You don't have permission', because the database lets only owners delete quotes.

- **Where:** src/pages/QuoteDetail.tsx:507-509 and :612 have `isAdmin || (isQuoteOwner && isDraft && !sent_at)`. supabase/migrations/20260827120000_role_fence_in_the_database.sql:259 (own = array['owner']) and :270 ('quotes', back, back, own).
- **Fix:** Decide the rule. Either set canDeleteQuote and handleDelete's allowed to isAdmin, or add a narrow policy exception letting a dispatcher delete their own draft (created_by = auth.uid(), status 'draft', sent_at null). *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-quote-builder-19`, `S-rp-quote-delete-roles`, `S-quote-detail-delete`
- **Tests:** e2e/quote-builder.spec.ts: a manager offered Delete on their own unsent draft can actually delete it

### QT-29 · low · Picking a 'Sales person' on a quote overwrites who created it

**Status 2026-09-23:** Fixed in code on main. Live once its held migration is applied.

Choosing a sales person rewrites the quote's creator. The timeline then says the sales person created it, and the list's 'Created by' filter moves the quote under that person. The sales person is also offered Delete (the database refuses it for non-owners).

- **Where:** src/pages/QuoteDetail.tsx:874-880: the Sales person Select calls saveField({ created_by: val }). src/pages/Quotes.tsx:174 filters on created_by, RecordProvenance shows created_by as the creator, and QuoteDetail.tsx:612 keys Delete on it. Quotes have no salesperson column (jobs got one in migrations/20260828163107_jobs_salesperson.sql).
- **Fix:** Add quotes.salesperson_id (tenant-composite FK to profiles, on delete set null, as a held migration, like jobs), point the picker at it, and stop writing created_by. Optionally add a Sales person filter on the list. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-quote-builder-13`, `S-quotes-list-filter-created-by`
- **Tests:** e2e/quote-builder.spec.ts: assigning a sales person is saved without rewriting who created the quote

### ~~QT-30 · low · Quote quantities can't have decimals (1.5 gallons becomes 1)~~

**Status 2026-09-23:** Fixed on main.

Typing 1.5 in a quote line's Quantity turns into 1, so fractional quantities like gallons of chemical or hours of labour can't be quoted, and the line is under-billed. The database column accepts decimals.

- **Where:** src/pages/QuoteCreate.tsx:1276-1278 is `min={1}` with `parseInt(e.target.value) || 1`. src/pages/QuoteDetail.tsx:1646 is the same. quote_line_items.quantity is numeric with check (quantity > 0). Note: the skeptic votes filed under this claim id belong to another claim. The votes that actually checked this defect sit under T-quote-builder-5: one confirmed it, and the other could not run the test. The code-reading claim S-quote-create-line-item-add was refuted, on the grounds that the field shows 1 at once, so this is a single vote.
- **Fix:** Use parseFloat (or toNumber) with step="any" and a minimum above 0 in the quantity inputs (QuoteCreate, QuoteDetail and the matching invoice and job inputs). Keep amounts rounded to whole cents. *(needs review)*
- **Confidence:** contested: reviewers split, no tiebreak. Found by a failing test.
- **Claims:** `T-quote-builder-2`
- **Tests:** e2e/quote-builder.spec.ts: a fractional quantity is saved as typed

### ~~QT-31 · low · The printed or PDF quote shows '[OPTIONAL]' codes and leaves out the company name, contract and deposit~~

**Status 2026-09-23:** Fixed on main.

'Print or Save PDF' produces a document with raw '[OPTIONAL] name: ' text, optional lines priced like the rest, no company name, no contract terms and no required deposit. It also ignores the company's document settings (e.g. hide unit price, call it 'Estimate').

- **Where:** src/pages/QuoteDetail.tsx:555-604 handlePrintPDF builds its own HTML. :592 prints esc(li.description) raw, always with Qty and Unit Price columns. There is no DocumentCompanyHeader, contract_text, deposit row or docSettings use, while the on-screen page (:1115-1174) and ClientPreviewDialog handle all of them. (The disabled 'Changes Requested' menu item is intentional, per the comment at :664-677.)
- **Fix:** Build the print from the same data the screen uses: parse the optional prefix, apply the quote_show_* settings and docLabel, and add the company header (useCompanyIdentity or company_settings), a 'Required deposit' row when deposit_mode is 'deposit', and the contract_text section. Or print the rendered printRef content. *(safe)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-quote-builder-22`, `S-quote-detail-print-pdf`, `S-quote-detail-edit-contract`
- **Tests:** e2e/quote-builder.spec.ts: the quote page shows the draft, Print or Save PDF carries the whole quote, View as Client previews it, and the client link opens the client

### ~~QT-32 · low · The quote page can show no deposit paid when Collect Deposit shows one~~

**Status 2026-09-23:** Fixed on main.

If a paid deposit invoice exists but the quote's own paid-deposit counter wasn't updated (e.g. the Stripe webhook failed to credit it), the quote page shows no 'Deposit Paid' or 'Deposit Remaining'. Collect Deposit and the portal count the invoice, so the office sees two different answers.

- **Where:** src/pages/QuoteDetail.tsx:188 uses quotes.deposit_paid_cents only, and the deposit rows are at :950-961. src/pages/CollectDeposit.tsx:309-317 (and client-portal and collect-deposit) take the larger of that counter and the matching deposit invoices.
- **Fix:** In QuoteDetail, load the customer's paid invoices matched with depositDescriptionMatcher(id, quote_number) and show max(deposit_paid_cents, matched invoice total), as CollectDeposit does. Or move that calculation into a shared helper or RPC. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing test.
- **Claims:** `T-quote-delivery-deposits-portal-29`
- **Tests:** e2e/quote-delivery-deposits-portal.spec.ts: the quote page and Collect Deposit agree on what has been paid

## Jobs, scheduling and photos

### ~~JB-01 · high · 'Create new item' on the job form saves the catalog item at its cost instead of its selling price~~

**Status 2026-09-23:** Fixed on main.

When the office types a new line (say cost $12.50, price $30.25) and presses 'Create new item', the catalog item is saved with a $12.50 price. Every later quote, invoice or job that picks the item is underpriced unless someone notices and fixes it.

- **Where:** src/pages/JobCreate.tsx:1487 (onSaveNewProduct(name, description, item.unit_cost)), :198 (unit_price_cents: Math.round(unitCost * 100))
- **Fix:** Pass both unit_cost and unit_price to onSaveNewProduct and write unit_price_cents from the unit price. Existing catalog rows created this way may need a review, because their price may equal their cost. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-jobs-office-2`, `S-jobs-create-save-new-product`
- **Tests:** e2e/jobs-office.spec.ts: job form > Create new item saves the typed line to the catalog at its PRICE

### ~~JB-02 · high · A dispatcher's Schedule calendar shows only their own work, with no Unassigned row and no add-visit button~~

**Status 2026-09-23:** Fixed on main.

A dispatcher opens Schedule and sees one row, their own, with only jobs, visits and work orders assigned to them. The Unassigned row and the add button, meant for the person doing dispatch, appear only for the owner. The Route Dashboard and home page already give dispatchers the whole crew.

- **Where:** src/pages/Schedule.tsx:88 (only isAdmin read), :143 (tech list only for admin), :249, :266 and :279 (reads filtered to user.id unless admin), :665 (Unassigned row admin-only), :916 (add button admin-only); src/hooks/useAuth.tsx:304-305 (dispatcher maps to manager, not admin); compare src/pages/RouteDashboard.tsx:584
- **Fix:** Use canViewAllRoutes = isAdmin || isManager in Schedule.tsx for the tech list, the three reads, the Unassigned row and the add button, as RouteDashboard does. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-jobs-field-schedule-photos-20`, `S-wo-schedule-calendar`, `S-jobs-schedule-calendar`
- **Tests:** e2e/jobs-field-schedule-photos.spec.ts: desktop › Schedule calendar: the Unscheduled bin, converted work orders, opening items, and what a dispatcher sees

### ~~JB-03 · high · A tech with a job already open can clock payroll time onto a job the office just deleted~~

**Status 2026-09-23:** Fixed on main.

If the office moves a job to the trash while a technician has it open, the tech's Clock In button on the job page still starts a payroll time entry against the deleted job. The route stop's own clock refuses this, but the job page does not check. Invoiced jobs also still count as open for clocking.

- **Where:** src/pages/JobDetail.tsx:1297-1304 (handleClockIn inserts without re-reading jobs.deleted_at), :1693 (canClock uses the trashed flag from page load), :1656 (jobOpen excludes only complete/cancelled); compare src/components/JobClockControl.tsx:110-128, which re-reads deleted_at; supabase/migrations/20260828120251_job_time_entries.sql has no trash guard
- **Fix:** Before inserting, re-read jobs.deleted_at (and status) the way JobClockControl does and refuse with the same message. Better still, add a BEFORE INSERT trigger on job_time_entries that refuses a job with deleted_at set, so every client is covered. Decide whether invoiced jobs should take new time. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-jobs-field-schedule-photos-24`, `S-jobs-clock-in-detail`
- **Tests:** e2e/jobs-field-schedule-photos.spec.ts: phone › a job trashed or closed while the technician has it open: the stale job tab and the stale route stop refuse Clock In, and a running clock can still be stopped

### ~~JB-04 · high · Assigning a tech on the job page does not put the job on their route, and the two assignment screens disagree~~

**Status 2026-09-23:** Fixed on main.

Adding a technician on the job page's Assignment card never sets the job's assigned tech, so the job does not show on that tech's My Routes, tech route page or the list avatar. A job assigned in the job form shows 'None assigned' on the card, and in the form only the first of up to four team members is saved.

- **Where:** src/pages/JobDetail.tsx:1168-1229 (toggle writes only job_team_members), :610-614 (card reads only job_team_members); src/pages/JobCreate.tsx:566 (only teamMembers[0] saved to assigned_agent_id), :444 and :945 (up to 4 chips); src/pages/MyRoutes.tsx:257 (routes read assigned_agent_id); no trigger syncs the two in supabase/migrations
- **Fix:** Pick one source of truth. For example: the card's first or primary member sets jobs.assigned_agent_id and the rest go to job_team_members, and the form reads and writes job_team_members for chips 2-4. Alternatively, add a database trigger that keeps assigned_agent_id and job_team_members in step. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-jobs-office-1`, `S-jobs-team-toggle`, `S-jobs-assign-in-form`, `T-jobs-office-0`
- **Tests:** e2e/jobs-office.spec.ts: job assignment > the team toggle writes job_team_members, should set the route assignment, and refuses to write blind; e2e/jobs-office.spec.ts: job form > Update Job keeps what the office did not touch

### ~~JB-05 · high · Saving the job edit form changes things nobody touched: status, date, price and description~~

**Status 2026-09-23:** Fixed on main.

If the office changes only a job's title, a completed, in-progress, invoiced or cancelled job goes back to Scheduled, and a job with no date gets booked for today. Setting the price to $0 keeps the old price, and saving a $0 job erases its description. Several line items collapse into one line when the job is reopened, and on desktop a job that came from a quote has no edit route (the pencil opens the quote instead).

- **Where:** src/pages/JobCreate.tsx:580 (status always recomputed from the date), :174 and :409-412 (date defaults to today; Schedule later forced off on prefill), :578 (estimated_cost: totalPrice || null), :563 (description rebuilt from line items), :420-429 (line items only prefilled when estimated_cost is truthy, as one line); src/pages/JobDetail.tsx:1907-1909 and src/components/job/JobOverviewHeader.tsx:234-237 (Edit Job is phone-only; the desktop pencil opens the quote)
- **Fix:** In edit mode, send only the fields the form actually changed. At minimum, leave status and completed_at out of the update, keep a null scheduled_date when the job had none (seed scheduleLater from the source), send estimated_cost 0 rather than null (and check jobs_reconcile_money accepts 0), and leave description alone unless the line items were edited. Add a desktop Edit Job entry for quote-converted jobs. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-jobs-office-0`, `S-chain-job-edit-save`, `S-jobs-edit-save`, `S-jobs-create-line-items`
- **Tests:** e2e/jobs-office.spec.ts: job form > Update Job keeps what the office did not touch

### JB-06 · high · Schedule Visit on a job: 'Schedule later' books it for today, typed line items and end times are thrown away, and a partial failure invites a duplicate visit

**Status 2026-09-23:** Safe default shipped on main. The owner decision in this entry is still open.

Ticking 'Schedule later' still puts the visit on today's route for the tech. The end date, end time and priced line items the office typed are silently dropped. The job stays 'Unscheduled' with no date after its visit is booked, so the Jobs list and pipeline keep counting it as unscheduled. If the team save fails after the visit is created, the user sees 'Error scheduling visit' and a retry books a second visit.

- **Where:** src/components/ScheduleVisitDialog.tsx:149 (scheduled_date: scheduleLater ? today : startDate), :61-64 and :70-71 (endDate/endTime/lineItems state never read in handleSave), :146-167 (insert has no end or line-item fields and nothing updates jobs), :170-184 then :193 (team upsert after the committed insert, then 'Error scheduling visit'); visits.scheduled_date is NOT NULL (supabase/migrations/20260802180122_baseline_03_pool_domain.sql:148)
- **Fix:** When 'Schedule later' is ticked, do not create a dated visit: either hide the option or leave the job unscheduled with no visit, because visits.scheduled_date cannot be null. Remove the end date, end time and line-item inputs, or give them somewhere to be saved. After a dated visit is booked, set the job's scheduled_date and status if it was unscheduled. When the team upsert fails after the visit insert, say the visit was created and only the team did not save, or delete the visit before reporting the error. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-jobs-field-schedule-photos-17`, `S-chain-job-schedule-visit`, `S-jobs-schedule-visit`
- **Tests:** e2e/jobs-field-schedule-photos.spec.ts: desktop › Schedule Visit: Schedule later keeps only the team, a booked visit schedules the job, a failed team write books nothing, and a job with no property
- **Status (fix/schedule-routes):** Partly fixed. 'Schedule later' now saves only the team and books no visit. The end date, end time and line-item inputs are gone. The team is saved before the visit, so a failed team write books nothing. JB-20 went away with the line items.
- **Open owner decision:** whether a booked visit should mark its job scheduled. Save does not write the job, so the job stays 'Unscheduled' with no date, and the test above keeps its marker for this part alone. Every route reader (My Routes, the tech route page, the Route Dashboard, the week prefetch, route_map_stops and the Schedule grid) treats a job with a lead and a date as a stop of its own, whether or not it has visits. Dating the job from Schedule Visit therefore has two costs. First, every booking puts two stops on the route: the visit and the job. All 47 undated production jobs have no lead, so each booking would also have to set one. Second, the job's stop outlives the visit. Bulk Move moves visits and skips job stops, and skipping or removing a visit leaves the job alone, so the technician is sent to an appointment that was moved or cancelled. A job whose lead is not on the visit's team gets that stop on its lead's route, on a day nobody gave them. If the owner accepts dating the job, every one of those readers must first drop a job's own stop while the job has any live job-linked visit. Hiding the stop only on the visit's day is not enough.

### ~~JB-07 · medium · A technician can open the full job editor, rewrite any job and move it to the trash~~

**Status 2026-09-23:** Fixed on main.

The job page hides Edit Job from technicians, but the edit screen itself never checks the role. A tech who follows 'Create Similar Job' or opens /jobs/new?edit=<id> gets the full editor, can change the price, schedule and status of any job and press Delete to trash it. Only an owner can restore the job.

- **Where:** src/pages/JobCreate.tsx:145-160 (no role check), :482-499 (handleDelete has no role gate), :1069-1077 (Delete and Update Job always shown); src/App.tsx:532 (ProtectedRoute only); src/pages/JobDetail.tsx:348 and :410 (Edit Job needs admin/manager), :1455 (Create Similar Job visible to all)
- **Fix:** Gate JobCreate on the same permission JobDetail uses (admin or manager, plus office if intended). Show a clear 'you don't have access' screen for edit mode, and hide Delete for anyone who cannot trash jobs. The database allowing tech UPDATE on jobs is by design (T-jobs-office-7 and -8 were refuted), so this is a UI fence only. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-jobs-office-3`, `T-jobs-field-schedule-photos-22`, `T-jobs-field-schedule-photos-28`, `S-chain-job-trash-single`, `S-rp-job-create-edit-no-role-gate`, `S-roles-tech-job-writes`
- **Tests:** e2e/jobs-office.spec.ts: job form > a technician who opens /jobs/new?edit= gets no editor and cannot trash the job; the owner's Restore clears deleted_at; e2e/jobs-field-schedule-photos.spec.ts: both layouts › what a technician gets on jobs: the Jobs list, a read-only status the database does not enforce, Create Invoice, Schedule Visit

### ~~JB-08 · medium · Creating a job leaves no entry in the activity log~~

**Status 2026-09-23:** Fixed on main.

When a job is created, nothing is written to the company's activity history, so 'who created this job' cannot be answered. The app skips logging creates because it expects a database trigger to do it, but a read-only check of the live log found no trigger-written create, update or delete rows at all.

- **Where:** src/lib/activity-log.ts:4-7 and :21-24 (job is in DB_AUDITED, so 'created' is skipped); src/pages/JobCreate.tsx:646 (logActivity 'created'); supabase/migrations/20260805121735_f2d4eda5-f43f-4be6-93b5-4fedc4a68999.sql:77-85 (audit triggers created in a loop that includes 'locations' and 'requests', now views, and tg_audit_row swallows every error)
- **Fix:** Check pg_trigger in production for audit_jobs_ins. If it is missing, add a held migration that attaches tg_audit_row to the base tables only (not views), and check that the insert satisfies activity_log's tenant columns. Until then, stop skipping creates in logActivity for entities that have no working trigger. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing test.
- **Claims:** `T-jobs-office-4`
- **Tests:** e2e/jobs-office.spec.ts: job form > New > Job from a client books a fully specified job, and every field reaches the row

### JB-09 · medium · Deleting a job leaves its booked visits on the tech's route

**Status 2026-09-23:** Fixed in code on main. Live once its held migration is applied.

When a job is moved to the trash, or permanently deleted, the visits booked for it stay 'scheduled' and remain stops on the tech's route and the route map, so a tech can drive out for work that was deleted. After a permanent delete the visit points at a job that no longer exists, because the link has no foreign key.

- **Where:** supabase/migrations/20260802140000_baseline_09_app_reconciliation.sql:154 (visits.job_id uuid, no foreign key; pre-baseline had ON DELETE SET NULL); supabase/migrations/20260828181012_route_map_stops_excludes_trashed_jobs.sql:67 and :96-97 (only the jobs branch filters deleted_at); src/pages/MyRoutes.tsx:205 (visit read not fenced by its job); src/pages/JobCreate.tsx:494-497 and src/pages/Jobs.tsx:436-440 (trash and delete leave visits alone)
- **Fix:** In a held migration, add visits.job_id -> jobs(company_id, id) ON DELETE SET NULL (clean up dangling ids first). Then either cancel a job's future scheduled visits when it is trashed and restore them on Restore, or fence visits whose job has deleted_at set in v_route_map_stops and the route reads. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-jobs-office-3`, `T-jobs-field-schedule-photos-24`, `T-jobs-office-6`, `S-chain-trash-fence-route-clock`, `S-chain-job-trash-single`
- **Tests:** e2e/jobs-office.spec.ts: jobs trash > bulk Delete sets deleted_at, Trash lists it, Restore clears it, Delete Forever cascades — and the photo it strands; e2e/jobs-field-schedule-photos.spec.ts: phone › a job trashed while the technician has it open: it leaves today's route, and so does its linked visit

### ~~JB-10 · medium · On a phone, picking a catalog item for a job records its selling price as the job's cost~~

**Status 2026-09-23:** Already fixed on main by an earlier change.

A job built on a phone from a catalog item priced $100 with a $40 cost is saved with a $100 cost, so the job's cost and margin reports show 0% margin. The desktop picker saves the real cost.

- **Where:** src/pages/JobCreate.tsx:1336-1337 (unit_cost: item.unit_amount, unit_price: item.unit_amount); src/components/LineItemPickerSheet.tsx:65 (only unit_amount = productPrice is returned); compare JobCreate.tsx:1356-1357 (desktop uses product.unit_cost)
- **Fix:** Have LineItemPickerSheet also return the product's unit_cost (it already has the product row), and map unit_cost from it in JobCreate. Use 0 for items created in the sheet, which have no cost. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-jobs-office-10`, `S-jobs-create-line-items`
- **Tests:** e2e/jobs-office.spec.ts: job form > phone: a catalog line picked in the sheet saves the product's cost, not its price, as the job's cost

### ~~JB-11 · medium · Permanently deleting a job deletes its photo files but leaves the photo records, so broken photos stay in the pool's gallery~~

**Status 2026-09-23:** Fixed on main.

Delete Forever removes the job's photo files from storage, assuming the photo records go with the job. They do not, because the photo's job link has no foreign key. The records stay on the property and show as broken images. The same delete also quietly removes the job's payroll time entries, and the dialog does not say so.

- **Where:** src/pages/Jobs.tsx:416-418 (comment assumes photo rows cascade), :448-455 (storage files removed); supabase/migrations/20260802150000_baseline_10_compat_views.sql:52-53 (visit_photos.job_id uuid, no FK, never added later); supabase/migrations/20260828120251_job_time_entries.sql:74-78 (time entries ON DELETE CASCADE); src/pages/Jobs.tsx:1063 (dialog copy)
- **Fix:** After the jobs delete succeeds, also soft-delete or delete the visit_photos rows for the deleted job ids before sweeping storage, or add a held migration giving visit_photos.job_id a foreign key with the intended ON DELETE behaviour. Consider naming the payroll time entries in the confirmation. *(needs review)*
- **Confidence:** two independent reviewers. Found by code reading.
- **Claims:** `S-jobs-bulk-delete-forever`

### ~~JB-12 · medium · The Schedule page's Unscheduled list includes jobs that are already scheduled and work orders already turned into jobs or quotes~~

**Status 2026-09-23:** Fixed on main.

A dated, scheduled job that is already on the calendar also appears in the Unscheduled list. A work order that has already become a quote or job stays in the list next to the job it became, so the dispatcher may schedule the same work twice.

- **Where:** src/pages/Schedule.tsx:414 (.in('status', ['unscheduled','scheduled']) with no date or assignee filter), :424 and :276 (.not('status','in','(closed,cancelled)') with no 'converted')
- **Fix:** Limit the bin's jobs to status 'unscheduled' or no scheduled_date, and add 'converted' to the excluded work-order statuses in the bin (and on the grid, if product agrees; one skeptic judged the grid part intended). *(safe)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-jobs-field-schedule-photos-20`, `S-wo-schedule-calendar`, `S-jobs-schedule-calendar`
- **Tests:** e2e/jobs-field-schedule-photos.spec.ts: desktop › Schedule calendar: the Unscheduled bin, converted work orders, opening items, and what a dispatcher sees

### ~~JB-13 · medium · The job form collects End time, End date, Instructions and 'Remind me to invoice' but never saves them~~

**Status 2026-09-23:** Already fixed on main by an earlier change.

What the office types into End date, End time or Instructions, or ticks for 'Remind me to invoice when I close this job', is silently thrown away on save. In the edit layout the checkbox labelled 'Add an unscheduled visit to the calendar' only clears the start time and creates no visit.

- **Where:** src/pages/JobCreate.tsx:160, :175-177 and :182 (instructions, endDate, endTime, remindInvoice state), :558-590 (jobData has none of them), :916 and :1228 (End time inputs), :1009 and :1298 (reminder checkbox), :935 (Anytime label)
- **Fix:** Either remove these inputs, or add columns and wire them through (for Instructions, perhaps into a job note or description). Relabel the edit-layout Anytime box to what it does ('Any time of day'). *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-jobs-office-4`, `S-jobs-create`, `S-jobs-schedule-fields`, `S-jobs-edit-save`
- **Tests:** e2e/jobs-office.spec.ts: job form > New > Job from a client books a fully specified job, and every field reaches the row

### ~~JB-14 · medium · The job form's 'Save and Email / Text Booking Confirmation' send nothing, and 'Create Another' does not open a new form~~

**Status 2026-09-23:** Already fixed on main by an earlier change.

The office picks 'Save and Email Booking Confirmation' or 'Text Booking Confirmation', the job saves, and no message is sent, so they believe the client was notified. 'Save and Create Another' goes back to the jobs list instead of a blank form. The job page already disables these same actions as not built.

- **Where:** src/pages/JobCreate.tsx:1401-1409 (all three items call the plain handleSave), :676 (navigate('/jobs') after create); src/pages/JobDetail.tsx More menu marks booking confirmation and SMS as unavailable
- **Fix:** Remove or disable the Email and Text items with the same explanation the job page uses. Give handleSave a 'next' option so Create Another resets the form and stays on /jobs/new. *(safe)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-jobs-office-9`, `T-jobs-office-14`, `S-rp-job-create-save-and-menu`, `S-jobs-create-save-and-menu`
- **Tests:** e2e/jobs-office.spec.ts: job form > Save and Email / Text Booking Confirmation either send a confirmation for the job or are not offered; e2e/jobs-office.spec.ts: job form > Save and Create Another saves the job and leaves a blank form; Schedule later saves no date

### ~~JB-15 · low · 'Download Job Costs CSV' does nothing in the iPhone app~~

**Status 2026-09-23:** Duplicate; fixed on main with the bug it duplicates.

In the iOS app, tapping Download Job Costs CSV produces no file, because a plain web download link is ignored there. The app already has a save helper that works on iOS, but this button does not use it.

- **Where:** src/pages/JobDetail.tsx:1441-1447 (bare <a download> then revokeObjectURL immediately); src/lib/save-file.ts:4-9 (saveBlob handles native builds)
- **Fix:** Replace the anchor code with await saveBlob(blob, `job-${job_number}-costs.csv`). *(safe)*
- **Confidence:** two independent reviewers. Found by code reading.
- **Claims:** `S-jobs-costs-csv`

### ~~JB-16 · low · 'Job history' on a job shows the whole company's activity, not this job's~~

**Status 2026-09-23:** Fixed on main.

The clock button labelled 'Job history' opens the company-wide activity feed, so the office sees other jobs' and customers' changes instead of this job's history.

- **Where:** src/pages/JobDetail.tsx:2147 (<ActivityFeedSheet open onOpenChange/> with no job id); src/components/ActivityFeedSheet.tsx:173-178 and :200-203 (no entity filter, latest 100 rows)
- **Fix:** Add optional entityType/entityId props to ActivityFeedSheet, filter the activity_log read by them, and pass the job id from JobDetail. Title the sheet 'Job history' in that mode. The Reminders-tab copy flagged by the same test was judged deliberate and is not part of this bug. *(safe)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-jobs-office-11`, `S-jobs-history`
- **Tests:** e2e/jobs-office.spec.ts: job page panels > extras: costs CSV, print, View as Client, the client card, controls shipped disabled, and Job history

### ~~JB-17 · low · A video attached to a job cannot be downloaded or deleted from the job page, and 'New Task' in the viewer does nothing~~

**Status 2026-09-23:** Fixed on main.

The viewer's toolbar, which holds Download and Delete, only appears for photos. A tech who uploads the wrong video has no way to remove it from the job. 'New Task' only shows a pop-up and creates nothing.

- **Where:** src/components/PhotoLightbox.tsx:594 ({photo.media_type === 'photo' && toolbar}, with Download at :614 and Delete at :618), :817 (New Task onClick only shows a toast)
- **Fix:** Render Download and Delete for every media type, keeping rotate and zoom photo-only. Hide 'New Task' until it creates a task, or wire it to task creation. *(safe)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-jobs-field-schedule-photos-21`, `T-jobs-field-schedule-photos-27`, `S-jobs-photos-lightbox`
- **Tests:** e2e/jobs-field-schedule-photos.spec.ts: both layouts › job photos: a JPEG and an MP4 in the tenant folder, a failed gallery read, and the lightbox

### ~~JB-18 · low · If a job note fails to save, the typed note is already gone~~

**Status 2026-09-23:** Fixed on main.

The note box clears and closes as soon as Save is pressed. If the save then fails, the error tells the user to copy their note, but the text has already been wiped.

- **Where:** src/components/job/JobInsightsRail.tsx:244-250 (setDraft('') and close right after calling onAddNote, without waiting); src/pages/JobDetail.tsx:1231-1254 (handleAddNote returns nothing to wait on; fallback copy says 'Copy it before leaving this page')
- **Fix:** Make handleAddNote return a boolean (or throw), await it in handleSaveNote, and clear and close the composer only on success. *(safe)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-jobs-field-schedule-photos-18`, `S-jobs-notes-add`
- **Tests:** e2e/jobs-field-schedule-photos.spec.ts: desktop › a job in the trash refuses notes and photo uploads, and a failed note save keeps the draft

### ~~JB-19 · low · Moving an invoiced job back to Scheduled keeps its old 'closed' date~~

**Status 2026-09-23:** Fixed on main.

If an invoiced job is changed back to Scheduled or In Progress from the header, it keeps its completed date, so the job page still shows when it was marked closed even though it is open again.

- **Where:** src/pages/JobDetail.tsx:961-966 (completed_at cleared only when the old status is 'complete'), :970
- **Fix:** Clear completed_at whenever the new status is not 'complete' or 'invoiced'. Hand-picking Invoiced and Reopen on invoiced jobs were judged intended and are not part of this bug. *(safe)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-jobs-office-5`, `S-jobs-status-change`
- **Tests:** e2e/jobs-office.spec.ts: job header > the status select, Reopen Job and the title pencil write the row and the activity log

### ~~JB-20 · low · On a phone, the Schedule Visit line-item table runs off the screen~~

**Status 2026-09-23:** Fixed on main.

On a typical phone the line-item table in Schedule Visit is wider than the screen, so the Visit Total and remove-row columns are cut off and cannot be scrolled into view.

- **Where:** src/components/ScheduleVisitDialog.tsx:394-396 and :404 (overflow-hidden wrapper, grid-cols-[1fr_80px_100px_100px_40px] with no phone layout)
- **Fix:** Stack each line vertically below the md breakpoint, or make the wrapper overflow-x-auto with a min-width. If the line items are removed as part of the Schedule Visit bug, this goes away. *(safe)*
- **Confidence:** two independent reviewers. Found by a failing test.
- **Claims:** `T-jobs-field-schedule-photos-26`
- **Tests:** e2e/jobs-field-schedule-photos.spec.ts: phone › phone job bars and notes: owner's bottom bar and header menu, the covered tab bar, and who may delete a note

### ~~JB-21 · low · On the Route Dashboard, someone without edit rights can drag stops and is told 'Route order updated' when nothing saved~~

**Status 2026-09-23:** Fixed on main.

A read-only user (or a tech viewing another tech's route) can drag stops on the Route Dashboard. The database quietly refuses the change, the screen says 'Route order updated', and the order snaps back on reload.

- **Where:** src/pages/RouteDashboard.tsx:337 (useSortable disabled only for completed stops; canEditRoute unused), :584-585 (canEditRoute = isAdmin || isManager), :1132-1153 (updates checked only for error, never row count)
- **Fix:** Pass disabled: isLocked || !canEditRoute to useSortable and spread the drag listeners only when allowed. Add .select('id') to each route_order update and treat an empty result as a failure, as RouteMap.tsx does. Apply the same to optimizeRoute. *(safe)*
- **Confidence:** reviewers split, tiebreak confirmed. Found by code reading.
- **Claims:** `S-wo-route-reorder`

### ~~JB-22 · low · Technicians and office staff are offered 'Create Invoice' on a job, and pressing it just sends them home~~

**Status 2026-09-23:** Fixed on main.

The job page header, the phone bottom bar and its More menu all show Create Invoice to technicians, office and read-only users. The invoice screen admits only owners and dispatchers, so the button bounces them to the home page with no explanation.

- **Where:** src/components/job/JobOverviewHeader.tsx:587-591 (gated only on !trashed); src/pages/JobDetail.tsx:2093-2101 (bottom bar primary) and :2119-2121 (More menu); src/pages/InvoiceCreate.tsx:50 and :520 (non-admin/manager redirected to /home)
- **Fix:** Pass a canCreateInvoice = isAdmin || isManager flag into the header, the bottom bar and the More menu, and hide the action (or pick another primary action) when it is false. *(safe)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-jobs-field-schedule-photos-22`, `T-jobs-field-schedule-photos-28`, `S-rp-job-phone-bottom-bar`, `S-roles-tech-job-writes`
- **Tests:** e2e/jobs-field-schedule-photos.spec.ts: both layouts › what a technician gets on jobs: the Jobs list, a read-only status the database does not enforce, Create Invoice, Schedule Visit

### ~~JB-23 · low · The Jobs list status filter shows 'Unscheduled' twice, and its count does not match the rows it filters~~

**Status 2026-09-23:** Fixed on main.

The status popover lists two identical 'Unscheduled' entries. The number next to them counts jobs with status Unscheduled, but choosing it shows open jobs with no date, so the count and the list can disagree.

- **Where:** src/pages/Jobs.tsx:551-555 and :851-855 (derived 'unscheduled' entry plus statusConfig's 'unscheduled', same React key), :360 then :362-364 (derived count overwritten by status count), :318 (filter uses the derived rule)
- **Fix:** Drop one of the two entries (for example, skip statusConfig's unscheduled key in the spread) and use one definition for both the count and the filter. *(safe)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-jobs-office-12`, `S-jobs-list-status-filter`
- **Tests:** e2e/jobs-office.spec.ts: jobs list > desktop: counters, derived filters, Job Type and the four sort headers agree with the rows the page loaded

### ~~JB-24 · low · When a job's photos fail to load, the job says 'No photos yet'~~

**Status 2026-09-23:** Fixed on main.

If the photo gallery cannot be read (for example, a poor connection), the job shows the empty-gallery message instead of an error, so staff think no photos were ever taken.

- **Where:** src/components/JobPhotos.tsx:33 (data: photos = [] with no isError or isLoading check), :207-212 ('No photos yet.')
- **Fix:** Read isError and isLoading from the query, show a 'Couldn't load photos' message with a Retry button on error, and a loading state while pending. *(safe)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-jobs-field-schedule-photos-21`, `T-jobs-field-schedule-photos-27`, `S-jobs-photos-upload`
- **Tests:** e2e/jobs-field-schedule-photos.spec.ts: both layouts › job photos: a JPEG and an MP4 in the tenant folder, a failed gallery read, and the lightbox

### ~~JB-25 · low · When saving a new catalog item from the job form is refused, the form says nothing~~

**Status 2026-09-23:** Fixed on main.

A technician (or anyone without catalog rights) presses 'Create new item'. The database refuses it, but no message appears, so they believe the item is now in the catalog.

- **Where:** src/pages/JobCreate.tsx:196-202 (useMutation with onSuccess only, no onError)
- **Fix:** Add onError to saveNewProduct that shows a 'Couldn't add this to the catalog' toast using reportDbError, and consider hiding 'Create new item' for roles that cannot write products_services. *(safe)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-jobs-office-15`, `S-jobs-create-save-new-product`
- **Tests:** e2e/jobs-office.spec.ts: job form > a technician's Create new item is refused by the database, and the form says so

## Invoices and payments

### IP-01 · critical · A homeowner can pay a voided or draft invoice from its portal link

**Status 2026-09-23:** Fixed in code on main. Live once the edge functions listed in the release notes are deployed.

The portal's invoice list hides drafts and voided invoices, but opening one by its emailed or texted link still shows the Bank and Card pay form, and the server creates a payment for it. A customer can pay an invoice the office cancelled, and confirming the payment turns the void invoice into a paid one.

- **Where:** supabase/functions/client-portal/index.ts:621-629 (get_invoice has no status filter) vs :607 (list_invoices excludes draft and void); :681-704 (create_payment_intent checks only remaining > 0); src/pages/portal/ClientPortal.tsx:326-348 (an intent is created as soon as the invoice loads), :436-485 (pay form)
- **Fix:** Keep one payable-status list in client-portal (sent, partial, partially_refunded). get_invoice returns 404 for drafts and a 'this invoice was voided' state for voids; create_payment_intent and confirm_payment refuse any other status; the portal shows the pay form only for payable invoices. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-payments-and-invoice-portal-31`, `T-payments-and-invoice-portal-32`, `S-portal-view-invoice`, `S-portal-pay-invoice`
- **Tests:** e2e/payments-and-invoice-portal.spec.ts — portal: the homeowner's invoice list and invoice page > a void or draft invoice opened by its link is not payable [chromium]; e2e/payments-and-invoice-portal.spec.ts — portal: the homeowner's invoice list and invoice page > a void or draft invoice opened by its link is not payable [mobile]

### IP-02 · critical · A successful 'Charge Card' autopay payment is credited to the invoice twice

**Status 2026-09-23:** Fixed in code on main. Live once the edge functions listed in the release notes are deployed.

Charge Card marks the invoice paid itself, but it tags the Stripe payment with the invoice id and never records the payment's id on the invoice. When Stripe's 'payment succeeded' notice arrives, the webhook does not recognise the money as already booked and adds the same amount again, so the invoice shows double the money collected and revenue figures are inflated.

- **Where:** supabase/functions/manage-invoices/index.ts:1674-1690 (PaymentIntent metadata carries invoice_id), :1709-1757 (success update writes amount_paid/status but never stripe_payment_intent_id and writes no payments row); supabase/functions/stripe-webhook/index.ts:2127-2215 (finds the invoice by metadata.invoice_id, skips only when stripe_payment_intent_id === intent.id, then amount_paid += base). collect_payment avoids this by using type invoice_payment_batch with no invoice_id (manage-invoices/index.ts:1961-1966).
- **Fix:** In auto_charge's success update, stamp stripe_payment_intent_id: paymentIntent.id with the same compare-and-set the webhook uses, and write the payments row there; or leave crediting to the webhook only. Then reconcile invoices already doubled against Stripe and the payments ledger. *(needs review)*
- **Confidence:** two independent reviewers. Found by code reading.
- **Claims:** `S-invoice-autopay-charge`

### ~~IP-03 · critical · Every company's invoice and quote texts go out through one shared phone account~~

**Status 2026-09-23:** Fixed on main.

Send Text Message uses a single platform-wide OpenPhone key and sends from the first number on that account, or any number the caller names. A pool company's customers get texts from a number that is not the company's, their replies land in another account's inbox, and each text carries the customer's portal link, which opens their invoices and payment screens.

- **Where:** supabase/functions/send-document-sms/index.ts:42 (Deno.env QUO_API_KEY, no tenant lookup), :169-176 (lists that account's numbers; from = body.from || first number); compare supabase/functions/quo-comms/index.ts:36-51 (per-tenant tenant_integrations credential, shared key only for QUO_SHARED_ACCOUNT_COMPANY_ID)
- **Fix:** Resolve the OpenPhone credential the way quo-comms does: the tenant's own tenant_integrations key, the shared key only for QUO_SHARED_ACCOUNT_COMPANY_ID, otherwise refuse with 'SMS not configured'. Ignore body.from unless it belongs to that tenant's account. *(needs review)*
- **Confidence:** two independent reviewers. Found by code reading.
- **Claims:** `S-invoice-send-sms`

### IP-04 · critical · Invoices that have taken payments can be permanently deleted, leaving the payments attached to nothing

**Status 2026-09-23:** Fixed in code on main. Live once the edge functions listed in the release notes are deployed.

Delete on the invoice edit screen (desktop or phone) permanently removes a sent or paid invoice even when cash, check or card money was recorded against it. The invoice and its lines are gone and the payment row is left pointing at no invoice, so the record of what the customer paid for is lost.

- **Where:** supabase/functions/manage-invoices/index.ts:1054-1103 (status and amount_paid selected at :1063 and never checked; the only refusal, :1076-1080, sits inside `if (inv.stripe_invoice_id)`; line items and property links deleted unchecked at :1097-1098 before the invoice delete at :1099); src/pages/InvoiceCreate.tsx:828-843, :902-911, :1843-1852 (Delete offered for every status); supabase/migrations/20260902122000_same_tenant_fks_set_null_child_column_only.sql:74-78 (payments.invoice_id set null on delete)
- **Fix:** In the delete action, before any write, refuse unless status is draft, amount_paid is 0 and no payments row references the invoice, and tell the office to void instead. Do the delete in one transaction (RPC) and drop the manual child deletes (the child FKs already cascade). Hide Delete on the edit screen for non-drafts. Consider ON DELETE RESTRICT on payments.invoice_id. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-invoices-office-10`, `T-invoices-office-12`, `T-invoices-office-13`, `S-invoice-delete`, `S-rp-invoice-delete-roles`
- **Tests:** e2e/invoices-office.spec.ts — invoices office: desktop › a sent invoice that has taken money cannot be hard-deleted; e2e/invoices-office.spec.ts — invoices office: both layouts › deleting an invoice that has a payment never leaves it without its lines or strands the payment [chromium]; e2e/invoices-office.spec.ts — invoices office: both layouts › deleting an invoice that has a payment never leaves it without its lines or strands the payment [mobile]

### IP-05 · critical · Refunding one card charge wipes out the invoice's other payments

**Status 2026-09-23:** Fixed in code on main. Live once the edge functions listed in the release notes are deployed.

When a Stripe charge is refunded, the webhook sets the invoice's amount paid to at most 'this charge minus its refunds'. Any cash, check or other card payment on the same invoice is erased: a $680 invoice paid $200 cash plus $480 card, with $100 of the card refunded, ends at $380 paid instead of $580. The office-side refund also subtracts the card fee from amount paid although only the base amount was ever credited.

- **Where:** supabase/functions/stripe-webhook/index.ts:2383-2404 (remainingCents = charge - refunds; newAmountPaid = Math.min(inv.amount_paid, remainingCents)); supabase/functions/manage-invoices/index.ts:2964-2978 (applyRefundToInvoice subtracts the whole refund, surcharge included)
- **Fix:** In the webhook, decrement amount_paid only by the newly refunded base amount that the ledger has not already recorded (use payments.refunded_cents for that charge as the high-water mark) instead of recomputing from one charge. In applyRefundToInvoice, subtract only the base share of the refund. *(needs review)*
- **Confidence:** two independent reviewers. Found by code reading.
- **Claims:** `S-payment-refund-charge`

### IP-06 · high · A monthly-billing invite completed by the homeowner is never recorded

**Status 2026-09-23:** Fixed in code on main. Live once the edge functions listed in the release notes are deployed.

Turning on 'invite to monthly billing' sends the homeowner a Stripe checkout link. After they sign up, Stripe returns them to the office-only Payments page, which is the only place the enrollment gets saved. A homeowner can't open that page, so the subscription never appears in the CRM. Their bank is debited monthly while the office can't see or cancel it, and the Uninvoiced tab still invites billing them again. Each save also creates another Stripe product and price.

- **Where:** supabase/functions/manage-invoices/index.ts:2342-2351 (new product and price per call), :2355-2365 (success_url built from the request Origin, pointing at /payments?tab=subscriptions&sub_success=true; session metadata only); src/pages/Payments.tsx:636-658 (save_subscription_result only runs for a logged-in office user on /payments); supabase/functions/stripe-webhook/index.ts (no customer_subscriptions insert)
- **Fix:** Point success_url and cancel_url (built from appUrl()) at a public thank-you page. Put type/company/customer/location in subscription_data.metadata and record customer_subscriptions idempotently from checkout.session.completed in stripe-webhook. Reuse one product and price per property. *(needs review)*
- **Confidence:** reviewers split, tiebreak confirmed. Found by code reading.
- **Claims:** `S-invoice-subscription-invite`

### IP-07 · high · A portal bank payment that is still processing shows nothing and offers Pay again

**Status 2026-09-23:** Fixed in code on main. Live once the edge functions listed in the release notes are deployed.

Bank (ACH) is the default portal method, and bank payments normally come back 'processing'. The pay form only reacts to 'succeeded', so for a processing payment the homeowner sees no confirmation and the Pay button turns back on. They are invited to pay again, and reopening the invoice creates a fresh payment for the full balance.

- **Where:** src/pages/portal/ClientPortal.tsx:501-521 (PayForm.submit handles only error or status === 'succeeded'), :316 (ACH default)
- **Fix:** Treat 'processing' as accepted: call the confirm action, show 'Your bank payment is processing; it can take a few business days', and don't offer Pay again. Have get_invoice report an in-flight payment so a reopened invoice doesn't offer a second one. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-payments-and-invoice-portal-39`, `S-portal-pay-invoice`
- **Tests:** e2e/payments-and-invoice-portal.spec.ts — portal: paying an invoice, intercepted > a bank payment that comes back processing tells the homeowner so and does not offer Pay again

### ~~IP-08 · high · A refund that went out at Stripe but failed to book shows 'Refund failed', inviting a second refund~~

**Status 2026-09-23:** Already fixed on main by an earlier change.

If Stripe refunds the money but the invoice can't be updated, the server replies with an error and a 'requires reconciliation' flag. The page never sees that flag because error replies arrive without a body, so the 'Refund sent, but not recorded, do NOT refund again' warning can never show. The office sees 'Refund failed' for money that has already gone back and may refund the customer twice.

- **Where:** src/pages/PaymentDetail.tsx:129-156 (reads requires_reconciliation from res, which is null on any non-2xx); src/lib/edge-errors.ts:140-160 (wrapper only rewrites error.message); supabase/functions/manage-invoices/index.ts:3146-3170 (HTTP 500 with requires_reconciliation)
- **Fix:** In submitRefund, when error is set, read the body from error.context (clone().json()) and check requires_reconciliation there; or have refund_charge return 200 with {refunded:true, recorded:false, requires_reconciliation:true}. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-payments-and-invoice-portal-26`, `S-payment-refund-charge`
- **Tests:** e2e/payments-and-invoice-portal.spec.ts — payment detail and refunds, stubbed > a refund that left Stripe but could not be booked warns the office not to refund again

### IP-09 · high · A refused edit of a sent invoice still changes its description, notes and due date

**Status 2026-09-23:** Fixed in code on main. Live once the edge functions listed in the release notes are deployed.

Edit is offered on every invoice. Saving a sent, part-paid or paid invoice returns 'can no longer be edited', but the server has already rewritten the description, notes, due date, property and payment switches. The office is told nothing changed while the customer's invoice did, including a due date that drives past-due status.

- **Where:** supabase/functions/manage-invoices/index.ts:1134-1146 (header update runs first), :1150-1159 (draft-only guard and 400 afterwards); src/pages/InvoiceDetail.tsx:382 and :740 (Edit on every status); src/pages/InvoiceCreate.tsx:716-731 (form always sends line_items)
- **Fix:** Run the editableStatuses check before any write in update when line_items are sent, or split header-only edits for non-drafts into an explicit, successful path. Gate or warn on Edit for non-drafts. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-invoices-office-6`, `S-invoice-edit`
- **Tests:** e2e/invoices-office.spec.ts — invoices office: desktop › editing round-trips discount and tax, a refused edit leaves the invoice untouched, and a failed save opens no send dialog

### ~~IP-10 · high · Charge Card can charge a customer's saved card on a written-off invoice~~

**Status 2026-09-23:** Fixed on main.

The Charge Card button hides only for paid and void invoices, and the server refuses only paid ones. A written-off (bad debt) invoice still offers Charge Card and charges the saved card, going around the app's own rule that written-off invoices take no payment. The server doesn't refuse void or draft invoices either.

- **Where:** src/pages/InvoiceDetail.tsx:359 (Charge Card shown unless paid/void), :352 (Collect Payment likewise); supabase/functions/manage-invoices/index.ts:1620 (only 'paid' refused) vs :1824-1828 (collect_payment refuses void/paid/bad_debt)
- **Fix:** In auto_charge, refuse any status other than sent, partial and partially_refunded, as collect_payment does. Use one shared 'can take a payment' check for the Charge Card and Collect Payment buttons. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-payments-and-invoice-portal-22`, `S-invoice-autopay-charge`
- **Tests:** e2e/payments-and-invoice-portal.spec.ts — autopay: Charge Card on the invoice page > Charge Card is offered only on an invoice that can still be collected

### IP-11 · high · Charge Card says 'Payment collected successfully!' when the payment did not go through

**Status 2026-09-23:** Fixed in code on main. Live once the edge functions listed in the release notes are deployed.

When the saved-method charge does not succeed right away, the server answers success:false with the status and leaves the invoice unpaid, but the page only checks for an error and shows 'Payment collected successfully!' and logs a completed payment. For autopay bank accounts (ACH), which come back 'processing', the office is told the money is in while the invoice is still unpaid and the payment can still fail.

- **Where:** src/pages/InvoiceDetail.tsx:167-184 (handleAutoCharge checks only error/data.error, then success toast and logActivity 'completed'); supabase/functions/manage-invoices/index.ts:1692-1771 (invoice updated only when status === 'succeeded'; returns success:false with the status otherwise)
- **Fix:** After the error checks, branch on data.success/data.status: success keeps today's toast and log; 'processing' shows 'Bank payment submitted; the invoice updates when it clears' with no completed activity; anything else shows 'Not collected (status)'. Optionally confirm before charging. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-payments-and-invoice-portal-23`, `S-invoice-autopay-charge`
- **Tests:** e2e/payments-and-invoice-portal.spec.ts — autopay: Charge Card on the invoice page > a charge that needs the customer's action is reported as not collected, and needs confirming first

### ~~IP-12 · high · Editing a taxed invoice turns tax and discount into plain lines, and re-adding tax charges tax twice~~

**Status 2026-09-23:** Fixed on main.

Tax and discount are saved only as line items, and the tax rate is never stored. When a draft is reopened, 'Tax (7%)' and 'Discount' load as ordinary fixed lines with the tax switch off. They go stale if items change, and turning tax back on taxes a subtotal that already includes the old tax line, so the customer is overcharged (the test total was $103.04 instead of $96.30).

- **Where:** src/pages/InvoiceCreate.tsx:700-709 (discount and tax pushed as lines), :311-314 (restores tax only from tax_rate, which is never written), :325-335 (every line loaded as an ordinary item), :505-518 (tax computed on the subtotal); supabase/functions/manage-invoices/index.ts:403-438 and :1134-1142 (no tax_rate or discount written)
- **Fix:** Store tax_rate and discount on the invoice in create and update and rebuild the Tax/Discount/Deposit lines from them on edit, or recognise those generated lines on load and restore them into the controls instead of the item list. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-invoices-office-6`, `S-invoice-tax`, `S-invoice-discount`
- **Tests:** e2e/invoices-office.spec.ts — invoices office: desktop › editing round-trips discount and tax, a refused edit leaves the invoice untouched, and a failed save opens no send dialog

### IP-13 · high · Emailing an invoice resets a paid, part-paid, written-off or voided invoice back to 'sent'

**Status 2026-09-23:** Fixed in code on main. Live once the edge functions listed in the release notes are deployed.

Email is offered on every invoice, and sending it sets the status to 'sent' without looking at the current status, before the email is even attempted. Re-sending a paid invoice makes it look unpaid, a voided or written-off invoice comes back to life (a voided one becomes payable again), and the change sticks even when the email fails.

- **Where:** supabase/functions/manage-invoices/index.ts:584 (status not read), :712-717 (update status='sent' with no status condition), :746-781 (email sent afterwards; failure throws without undoing); src/pages/InvoiceDetail.tsx:393 and :733 (Email for every status), :839 (send_portal_email)
- **Fix:** Move the status write after a successful send and only change a draft: add .eq('status','draft'). Refuse, or leave the status alone, for void and bad_debt. *(needs review)*
- **Confidence:** two independent reviewers. Found by code reading.
- **Claims:** `S-invoice-send-email`

### ~~IP-14 · high · Office notes typed as 'Internal notes' are shown to the customer~~

**Status 2026-09-23:** Fixed on main.

The invoice form says internal notes 'will only be seen by your team', but they are saved to the same field the customer sees. They print on the invoice, show in View as Client, and appear on the homeowner's portal invoice page, so notes like gate codes or 'dog bites' reach the customer.

- **Where:** src/pages/InvoiceCreate.tsx:1821-1827 (label), :731 and :775 (notes: internalNotes); src/pages/InvoiceDetail.tsx:620-629 (notes printed on the document); src/components/ClientPreviewDialog.tsx:294-302; supabase/functions/client-portal/index.ts:626 (select *); src/pages/portal/ClientPortal.tsx:419-421 (notes rendered to the homeowner)
- **Fix:** Add an invoices.internal_notes column (quotes already have one), save the Internal notes box there, and keep it off the document, preview, portal and emails. Have client-portal get_invoice select explicit columns. Keep invoices.notes for customer-facing text such as the webhook's in-flight payment line. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-invoices-office-7`, `T-payments-and-invoice-portal-33`, `T-payments-and-invoice-portal-34`, `S-invoice-internal-notes`, `S-portal-view-invoice`
- **Tests:** e2e/invoices-office.spec.ts — invoices office: desktop › internal notes stay off paper and out of the client preview, the print has no app chrome, and balances include part-refunded invoices; e2e/payments-and-invoice-portal.spec.ts — portal: the homeowner's invoice list and invoice page > the homeowner never sees office notes, Download PDF prints, and the navigation fits the device [chromium]; e2e/payments-and-invoice-portal.spec.ts — portal: the homeowner's invoice list and invoice page > the homeowner never sees office notes, Download PDF prints, and the navigation fits the device [mobile]

### IP-15 · high · Saving invoice lines never checks for errors, so an invoice can end up with a total but no lines

**Status 2026-09-23:** Fixed in code on main. Live once the edge functions listed in the release notes are deployed.

On create, the invoice is saved and the line-item insert result is ignored. On edit, all lines are deleted, new ones inserted and the total rewritten, each unchecked. A line the database rejects, such as a typed negative quantity, leaves an invoice with a total and missing lines while the screen says it saved. Quantities are also forced to whole numbers, so 2.5 is billed as 2 without warning.

- **Where:** supabase/functions/manage-invoices/index.ts:445-453 (create line insert unchecked), :1161, :1174, :1177 (update delete/insert/total unchecked), :1236 (success returned); src/pages/InvoiceCreate.tsx:1583 (parseInt(value) || 1 lets negatives through and drops decimals), :786-788 (invoice_locations insert unchecked); supabase/migrations/20260802180339_baseline_04_work_and_money.sql:153 (quantity > 0 check)
- **Fix:** Validate every line server-side (quantity > 0, integer amounts, non-negative total) before any write. Do the invoice, lines and total in one transaction (RPC), or check each error and roll back. Parse quantity with parseFloat and step='any', or reject decimals with a message. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `S-invoice-create-draft`, `S-invoice-line-items`, `T-invoices-office-5`
- **Tests:** e2e/invoices-office.spec.ts — invoices office: desktop › a desktop draft saves properties, terms, a catalog line, quantity, discount, tax, deposit and every note the office typed

### IP-16 · high · Sync Status on a Stripe-linked invoice drops card fees from its total

**Status 2026-09-23:** Fixed in code on main. Live once the edge functions listed in the release notes are deployed.

Sync overwrites the invoice total with Stripe's figure. Card fees that Collect Payment or Charge Card added in the CRM never reach the Stripe invoice, so after a sync the total loses the fee and the invoice reads as overpaid. The same write also takes Stripe's status, which does not know about money taken in the office.

- **Where:** supabase/functions/manage-invoices/index.ts:826-833 (amount_due: stripeInv.amount_due), :835-871 (status mapped from Stripe), :1919-1931 and :1739-1748 (local fee raises amount_due without touching the Stripe invoice)
- **Fix:** In sync, never lower amount_due below the local figure (Math.max(local, Stripe)) or skip it when local fee lines exist, and derive status from the merged amounts rather than Stripe's status alone. *(needs review)*
- **Confidence:** two independent reviewers. Found by code reading.
- **Claims:** `S-invoice-sync-status`

### IP-17 · high · The Stripe charge detail page asks Stripe for a field it no longer has, so it most likely fails to open

**Status 2026-09-23:** Fixed in code on main. Live once the edge functions listed in the release notes are deployed.

Opening a card charge from Payments asks Stripe to expand the charge's invoice. The Stripe API version the app pins removed that field, so Stripe most likely rejects the request and the charge detail page does not load for any charge. At best the 'Applied to Invoice' link never appears.

- **Where:** supabase/functions/manage-invoices/index.ts:2872-2877 (charges.retrieve with expand ['customer','invoice']; charge.invoice cast), :2944 (invoice_id: invoice?.id), :249 and :320 (apiVersion '2025-08-27.basil', which removed Charge.invoice); src/pages/PaymentDetail.tsx:45 (get_charge_detail), :379-386 (Applied to link)
- **Fix:** Drop 'invoice' from the expand list. Find the CRM invoice through this tenant's payments ledger (stripe_charge_id / stripe_payment_intent_id → invoice_id, invoice_number) and return the CRM uuid. Confirm against a live connected account before and after. *(needs review)*
- **Confidence:** one reviewer only. Found by code reading.
- **Claims:** `S-payment-detail-view`

### ~~IP-18 · high · The client message and contract text typed on an invoice are thrown away on save~~

**Status 2026-09-23:** Fixed on main.

The invoice form has 'Client message' and 'Contract / Disclaimer' boxes, but neither is sent when the invoice is saved. They appear only in the preview, and the customer never sees what the office wrote. The real invoice always prints the company's default disclaimer instead.

- **Where:** src/pages/InvoiceCreate.tsx:106 and :111 (notes and contractText state), :716-778 (create and update bodies send only notes: internalNotes), :307 (edit load clears the client message), :1987-1988 (used only in previewData); src/pages/InvoiceDetail.tsx:632-640 (company default disclaimer)
- **Fix:** Add invoice columns for the client message and the per-invoice contract text, send them on create and update, reload them on edit, and render them on the invoice, portal and email. Otherwise remove the two boxes. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-invoices-office-5`, `S-invoice-client-message-and-contract`
- **Tests:** e2e/invoices-office.spec.ts — invoices office: desktop › a desktop draft saves properties, terms, a catalog line, quantity, discount, tax, deposit and every note the office typed

### ~~IP-19 · high · The customer portal lists refunded and written-off invoices as money the homeowner still owes~~

**Status 2026-09-23:** Already fixed on main by an earlier change.

The portal decides 'paid' only from the paid status or a zero balance. A fully refunded invoice (amount paid back to zero) and a written-off invoice both appear under Open or Past due at their full total, telling the homeowner they owe money the company does not expect to collect. Part-paid cards also show the total instead of what is left.

- **Where:** src/pages/portal/ClientPortal.tsx:227-233 (classify ignores refunded and bad_debt), :273-276 (card shows amount_due as Total); supabase/functions/client-portal/index.ts:607 (both statuses are listed)
- **Fix:** In classify, put refunded and bad_debt invoices in a closed group (for example 'Refunded' or 'Closed') before the balance check, and show the remaining balance on part-paid cards. *(safe)*
- **Confidence:** two independent reviewers. Found by a failing test.
- **Claims:** `T-payments-and-invoice-portal-29`, `T-payments-and-invoice-portal-30`
- **Tests:** e2e/payments-and-invoice-portal.spec.ts — portal: the homeowner's invoice list and invoice page > the list groups invoices by what is actually owed and shows each card's balance [chromium]; e2e/payments-and-invoice-portal.spec.ts — portal: the homeowner's invoice list and invoice page > the list groups invoices by what is actually owed and shows each card's balance [mobile]

### ~~IP-20 · high · The invoices list shows written-off and refunded invoices as 'Draft' and counts them as money owed~~

**Status 2026-09-23:** Fixed on main.

The list has no labels for written-off, refunded or partially refunded invoices, so they show as 'Draft', or 'Past due' once overdue. They are also counted in Past due and 'Awaiting payment', and the past-due and sent dollar figures add up full invoice totals instead of what is still owed (the test tenant showed $160.1k past due against $109.9k). The Sent option promised 271 invoices and showed 1.

- **Where:** src/pages/Invoices.tsx:33-42 (STATUS_CONFIG lacks bad_debt, refunded, partially_refunded), :507-508 (falls back to draft), :294 (isAwaiting excludes only paid/void/draft), :306-318 (sent count includes open/partial; amounts sum amount_due), :334-340 (past_due and filters use the same exclusion; Sent keeps only _effectiveStatus 'sent')
- **Fix:** Add STATUS_CONFIG entries for bad_debt ('Written off'), refunded and partially_refunded. Define one closed-status set (paid, void, draft, bad_debt, refunded) and use it for isAwaiting, past-due and the filters. Sum amount_due - amount_paid for owed figures, and compute each option's count with the same predicate its filter uses. *(safe)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-invoices-office-0`, `S-invoices-list-view`, `S-invoices-list-status-filter`, `S-invoice-write-off`
- **Tests:** e2e/invoices-office.spec.ts — invoices office: desktop › the list labels every status, counts what it shows, and its search, sort and date window work

### ~~IP-21 · high · The portal ignores the invoice's card and bank payment switches~~

**Status 2026-09-23:** Already fixed on main by an earlier change.

The office can turn card (or bank) payments off on an invoice, and the switch saves, but the portal always offers both Bank and Card and the server creates a payment for whichever the homeowner picks. A customer can pay by card on an invoice where the company switched cards off.

- **Where:** supabase/functions/client-portal/index.ts:685-688 (accept_card/accept_ach not selected), :750-758 (method taken from the request); src/pages/portal/ClientPortal.tsx:444-465 (both buttons always rendered), :316 (ACH default)
- **Fix:** Select accept_card and accept_ach in create_payment_intent and refuse a disabled method (treat null as allowed for older rows). Return the flags from get_invoice and render only the allowed buttons, defaulting to the first allowed one. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-payments-and-invoice-portal-36`, `S-invoice-payment-method-toggles`, `S-portal-pay-invoice`
- **Tests:** e2e/payments-and-invoice-portal.spec.ts — portal: paying an invoice, intercepted > switching Card off on the invoice form saves it, and the portal then offers no card

### ~~IP-22 · high · Void has no safety check: bulk void voids paid and written-off invoices, and a Stripe-paid invoice can be voided~~

**Status 2026-09-23:** Fixed on main.

Bulk void lets the office select any invoice, and the server voids it whatever its status. A check-paid invoice and a written-off invoice both became void, so collected revenue and bad-debt losses drop out of every total. On invoices linked to Stripe, the server's own 'Cannot void a paid invoice' refusal is swallowed and the paid invoice is voided anyway.

- **Where:** src/pages/Invoices.tsx:412-414 and :1042-1048 (any row selectable), :416-444 (handleBulkVoid); supabase/functions/manage-invoices/index.ts:922-938 (local void, no status check), :944-956 (paid refusal thrown inside a try whose catch swallows any message containing 'void'), :960-969 (void update runs anyway), :974-981 (void vs write-off meaning)
- **Fix:** In the void action, read status first and refuse paid, bad_debt, refunded and partially_refunded (already-void is a no-op) before either branch. Move the Stripe paid check outside the try, or rethrow it explicitly. Have bulk void skip or report ineligible rows, or disable their checkboxes. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-invoices-office-2`, `S-invoices-bulk-void`, `S-invoices-void`
- **Tests:** e2e/invoices-office.spec.ts — invoices office: desktop › bulk void leaves paid and written-off invoices alone and keeps every payment attached

### ~~IP-23 · medium · 'Save and Send as Text' on a new invoice never opens the text dialog, and saving again creates a duplicate invoice~~

**Status 2026-09-23:** Fixed on main.

On a new invoice, 'Save and Send as Text' saves a draft and stays on the form, but no text dialog appears because it only exists for invoices opened for editing. The form still thinks the invoice is new, so pressing Save again creates a second copy of the invoice.

- **Where:** src/pages/InvoiceCreate.tsx:1890-1895 (new-invoice branch sets smsDialogOpen), :1907 and :1303 (dialogs mounted only when editId is set), :57 (editId from the URL), :716 and :755 (create when editId is null), :813-817 (stays on page)
- **Fix:** After a create that stays on the page, replace the URL with ?edit=<new id> (or keep the saved id as the update target), and mount the text dialog whenever a saved id and customer exist. *(safe)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-invoices-office-9`, `S-invoice-create-save-and-text`
- **Tests:** e2e/invoices-office.spec.ts — invoices office: desktop › create-and-send: Save and Send as Email goes through Stripe stubs only, Save and Send as Text opens the text dialog, Save again makes no second invoice, and a tablet gets the phone form

### IP-24 · medium · 'Send Invoice' in the invoices list says 'Invoice sent' when nobody was contacted, and part-paid rows can't be voided there

**Status 2026-09-23:** Fixed in code on main. Live once the edge functions listed in the release notes are deployed.

The list's row menu 'Send Invoice' and the phone card's 'Send' only mark a normal draft as sent; no email or text goes out, yet the toast says 'Invoice sent'. The office believes the customer was billed when they were not. The invoice page already says 'Marked as sent / No email was sent' for the same action. The list and phone cards also offer Void only on sent invoices, while the invoice page allows voiding part-paid ones.

- **Where:** src/pages/Invoices.tsx:383-392 (finalize toasts 'Invoice sent'), :1070-1079 (row 'Send Invoice'), :1125-1130 (card 'Send'), :1080 and :1131 (Void only for sent/open); supabase/functions/manage-invoices/index.ts:509-518 (local finalize only updates status); src/pages/InvoiceDetail.tsx:228-240 (Marked as sent wording), :319-321 (Void includes partial)
- **Fix:** For finalize, toast 'Marked as sent' with 'No email was sent' and rename the item 'Mark as Sent', or route Send to the real email/text send. Include partial in the row and card Void conditions. *(safe)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-invoices-office-1`, `T-invoices-office-15`, `S-rp-invoices-list-phone-actions`, `S-invoices-list-send-draft`
- **Tests:** e2e/invoices-office.spec.ts — invoices office: desktop › export and the row menu: the CSV holds every filtered row, Send and Void do what they say, a part-paid row matches its page; e2e/invoices-office.spec.ts — invoices office: phone › list cards: Send on a draft and Void on a sent invoice work, part-paid matches its page, and no desktop-only controls show

### IP-25 · medium · 'Send Receipt' on a card payment sends nothing to the customer

**Status 2026-09-23:** Fixed in code on main. Live once the edge functions listed in the release notes are deployed.

The Send Receipt button on a charge's detail page only opens Stripe's receipt page in a browser, exactly like Download PDF next to it. No email or text reaches the customer, though the label says it was sent.

- **Where:** src/pages/PaymentDetail.tsx:250-262 (openExternal(charge.receipt_url) only), :234-238 (Download PDF does the same)
- **Fix:** Either send a real receipt (confirm dialog prefilled with the customer's email, calling send-payment-receipt or a tenant-checked manage-invoices action), or rename the button 'View receipt'. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-payments-and-invoice-portal-25`, `S-payment-detail-view`
- **Tests:** e2e/payments-and-invoice-portal.spec.ts — payment detail and refunds, stubbed > Send Receipt sends the customer a receipt rather than only opening Stripe's page

### IP-26 · medium · A card or bank account saved in the portal Wallet never reaches the office

**Status 2026-09-23:** Fixed in code on main. Live once the edge functions listed in the release notes are deployed.

The Wallet tells homeowners that saving details lets the company pay future invoices automatically. The method is attached in Stripe only; nothing records it in the CRM's saved payment methods, which is all that autopay and Collect Payment read. The office can never charge it.

- **Where:** src/pages/portal/ClientPortal.tsx:992 (promise text), :1016-1029 (confirmSetup, then toast only); supabase/functions/client-portal/index.ts:1927-1953 (create_setup_intent only); supabase/functions/stripe-webhook/index.ts (no setup_intent handling; customer_payment_methods written only at :1720 in the checkout path); supabase/functions/manage-invoices/index.ts:1518-1527 (office reads customer_payment_methods)
- **Fix:** Record the method server-side: a setup_intent.succeeded webhook case keyed on metadata.source 'client_portal_wallet', scoped to the event's tenant and metadata.customer_id, or a token-scoped portal action that retrieves and verifies the SetupIntent, then inserts customer_payment_methods. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-payments-and-invoice-portal-41`, `S-portal-wallet`
- **Tests:** e2e/payments-and-invoice-portal.spec.ts — portal: the wallet, intercepted > a method saved in the wallet is handed to the office, as the page promises
- **Status (fix/portal):** Fixed; needs client-portal deployed. After confirmSetup the wallet reports the SetupIntent to a new `record_saved_method` action. It reads the SetupIntent back from the tenant's Stripe account, checks it is the wallet's own for this customer, and records a card or US bank account attached to that Stripe customer in customer_payment_methods, with autopay off and not the default. create_setup_intent now names card and us_bank_account (card only when ACH is not active on the connected account), so Link and Cash App methods, which the office would book as bank payments, are no longer saved. Removing a method in the wallet also removes the office's row. Marker T-41 removed (the test is intercepted).
  - **Follow-up (review), needs client-portal deployed:** a bank account typed in by hand ended in microdeposit verification: confirmSetup came back `requires_action`, the page showed nothing and reported nothing, and nothing records the method once it is verified, so it never reached the office. create_setup_intent now asks for instant verification on bank accounts (card only when Stripe refuses ACH or the instant option), and a save that does not come back succeeded says "Payment method not saved", reports nothing, and starts the form again on a new SetupIntent. Product decision, shared with QT-11's portal payments: until a stripe-webhook setup_intent.succeeded case exists, the wallet saves bank accounts only through instant verification.
  - **Not covered:** a browser that closes between confirmSetup and the report. That needs a stripe-webhook setup_intent.succeeded case and the Connect endpoint subscribed to it.

### ~~IP-27 · medium · A company without a finished Stripe account can't send a new invoice from the invoice form~~

**Status 2026-09-23:** Fixed on main.

'Review and Send' (phone) and 'Save and Send as Email' (desktop) on a new invoice go through Stripe, so a company that hasn't connected or finished verifying Stripe gets 'Connect a Stripe account' and nothing is saved. Emailing an existing invoice works without Stripe. New invoices also never get the email dialog where the subject and message are written.

- **Where:** src/pages/InvoiceCreate.tsx:1291-1294 and :1881-1886 (handleSave(true) for new invoices), :765 (draft_only: !andSend); supabase/functions/manage-invoices/index.ts:361-396 (non-draft create calls Stripe), :300-318 (Stripe proxy throws ConnectNotReadyError)
- **Fix:** For a new invoice, save as a draft first, then open InvoiceEmailDialog and send through send_portal_email, the same path the edit screen and invoice page use. *(needs review)*
- **Confidence:** reviewers split, tiebreak confirmed. Found by code reading.
- **Claims:** `S-invoice-create-and-send`

### IP-28 · medium · A technician can have the system email any customer a receipt for any amount

**Status 2026-09-23:** Fixed in code on main. Live once the edge functions listed in the release notes are deployed.

The receipt function lets technicians and office staff in, on the mistaken belief that they can reach the Collect Payment screens (only owners and managers can). It also takes the amount from the request without checking it against a recorded payment, so a technician could send a customer a company-branded receipt for money that was never paid.

- **Where:** supabase/functions/send-payment-receipt/index.ts:75-79 (roles owner, dispatcher, office, tech), :92-95 (amount_cents from the payload); src/pages/CollectPayment.tsx:65 and src/pages/CollectDeposit.tsx:75-76 (canAccess = isAdmin || isManager)
- **Fix:** Limit roles to owner and dispatcher, matching the Collect screens, and fix the comment. Better, take a payment id and read the amount from the payments row. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-payments-and-invoice-portal-21`, `S-rp-collect-payment-and-receipt-roles`
- **Tests:** e2e/payments-and-invoice-portal.spec.ts — collect payment: recording money taken offline > a technician can neither open Collect Payment nor send a customer a receipt

### ~~IP-29 · medium · On a phone, a second recurring invoice can't be added, and Pause/Delete are cut off the screen~~

**Status 2026-09-23:** Fixed on main.

On a phone, 'New Recurring' lives only in the desktop header, and the 'Create Recurring' button appears only when there are none. Once one setup exists, a phone user can't add another. The recurring table is clipped rather than scrollable, so the Status column and the Pause/Delete menu sit past the right edge of the screen.

- **Where:** src/pages/Invoices.tsx:533-545 (PageHeader 'hidden md:flex'), :529 (MobileHeader with no actions), :723-727 (Create Recurring only when empty), :729 (overflow-hidden table wrapper); src/components/MobileCreateFab.tsx:27-35 (no recurring item)
- **Fix:** Show a New Recurring button on phones (MobileHeader rightActions or above the recurring list), and render recurring setups as cards under md or use overflow-x-auto. *(safe)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-invoices-office-14`, `S-rp-invoices-recurring-phone`, `S-phone-invoices-list`
- **Tests:** e2e/invoices-office.spec.ts — invoices office: phone › recurring tab: with a setup on file there is still a way to add one, and its actions stay on screen

### ~~IP-30 · medium · On a phone, the floating + button covers the Charge / Save Payment button~~

**Status 2026-09-23:** Already fixed on main by an earlier change.

**Fixed 2026-09-17 (fix/shell-dashboards-exports).** The + is hidden on /invoices/:id/collect-payment and /quotes/:id/collect-deposit, as it already was on the create screens. Collect Payment's action bar wraps below sm, and its Save & Email Receipt button shows only its icon there (its accessible name is unchanged), so Save Payment no longer runs off the screen. The spec's precondition changed from one + to none; the covered-point checks remain the assertion. Marker removed.

The floating create (+) button isn't hidden on the Collect Payment screen and sits on top of the right end of its bottom action bar, where the Charge or Save Payment button is. Taps there open the create menu instead, and with a record method chosen, Save Payment is partly cut off at the screen edge.

- **Where:** src/components/MobileCreateFab.tsx:8-25 and :47-50 (hidden routes omit /invoices/:id/collect-payment), :63 (fixed bottom 4.5rem right-4 z-50); src/pages/CollectPayment.tsx:752-775 (fixed action bar at bottom 4.25rem, z-30)
- **Fix:** Hide the + on /invoices/:id/collect-payment (and /quotes/:id/collect-deposit), for example with a route regex next to the /requests/:id check. Let the action bar wrap so Save Payment stays on screen. *(safe)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-payments-and-invoice-portal-35`, `S-rp-mobile-create-fab`
- **Tests:** e2e/payments-and-invoice-portal.spec.ts — phone: the floating create button > never covers Charge or Save Payment, and offers the seven create actions

### ~~IP-31 · medium · On a phone, the invoice page's More Actions runs off screen, and the phone menu has no Mark as Sent or Write Off~~

**Status 2026-09-23:** Fixed on main.

The invoice page's top button row doesn't wrap or hide on phones, so More Actions (and on drafts, Edit) is pushed past the screen edge. The phone's bottom-bar menu lacks 'Mark as Sent' and 'Write Off as Bad Debt', so a phone user can't reliably record a draft as sent or write off a debt. The bottom bar also sits over the tab bar, though the job page uses the same pattern.

- **Where:** src/pages/InvoiceDetail.tsx:338-450 (non-wrapping top row, not hidden under md), :690-760 (phone sticky bar 'md:hidden fixed bottom-0 z-50' and its menu without finalize or write-off); src/components/MobileTabBar.tsx:37-50 and :114 (not hidden on /invoices/:id, z-40)
- **Fix:** Hide the top action row under md (or let it wrap). Add 'Mark as Sent' for drafts and 'Write Off as Bad Debt' for sent/partial invoices with a balance to the phone menu. Decide the tab-bar overlap together with JobDetail. *(safe)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-invoices-office-18`, `S-rp-invoice-detail-phone-layout`
- **Tests:** e2e/invoices-office.spec.ts — invoices office: phone › invoice page bars: More Actions stays on screen, the sticky bar leaves the tab bar usable, and its menu reaches Write Off and Mark as Sent

### ~~IP-32 · medium · On the invoice edit screen, two email dialogs open at once, even after a failed save~~

**Status 2026-09-23:** Fixed on main.

The edit screen renders the phone and desktop forms together, and each mounts its own email and text dialogs, so 'Update and Send as Email' stacks two dialogs. The dialog also opens when the save failed, so the office can email an invoice whose changes were not saved. Its pre-written message quotes the invoice total rather than the balance still owed.

- **Where:** src/pages/InvoiceCreate.tsx:1993-1994 (both forms rendered), :1303 and :1907 (dialogs inside each form), :1280 and :1883 (dialog opened without checking handleSave's returned id), :820-825 (handleSave returns null on error), :1349 and :1953 (balanceFormatted = total)
- **Fix:** Mount the dialogs once, outside the two forms; open the email dialog only when handleSave returns an id; pass the remaining balance as balanceFormatted. *(safe)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-invoices-office-6`, `S-invoice-edit`, `S-invoice-send-email`
- **Tests:** e2e/invoices-office.spec.ts — invoices office: desktop › editing round-trips discount and tax, a refused edit leaves the invoice untouched, and a failed save opens no send dialog

### ~~IP-33 · medium · Printing or downloading an invoice PDF includes the app's buttons and menus~~

**Status 2026-09-23:** Fixed on main.

Print and Download PDF print the live app page. Nothing is hidden for printing, so the customer's copy carries Collect Payment, Edit and More Actions buttons and the app layout around the invoice.

- **Where:** src/pages/InvoiceDetail.tsx:291 (handlePrint = window.print), :338-450 (action bar with no print:hidden), :690-760 (phone bar); src/index.css:488-506 (print rules only restyle glass classes)
- **Fix:** Print only the invoice card, as QuoteDetail does (copy it into a new window and print), or add print:hidden to the app shell, action bars and sticky bar. *(safe)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-invoices-office-7`, `S-invoice-print-pdf`
- **Tests:** e2e/invoices-office.spec.ts — invoices office: desktop › internal notes stay off paper and out of the client preview, the print has no app chrome, and balances include part-refunded invoices

### ~~IP-34 · medium · Recurring invoice setups accept day 0, days 29-31, a blank day and negative amounts~~

**Status 2026-09-23:** Fixed on main.

The form says 'Day of Month (1-28)' but nothing enforces it. A setup for day 0, a blank day or a negative amount saves (the test stored -$50 on day 0), and so does day 30 or 31. The generator only runs on an exact day match, so these setups never bill, or silently skip short months.

- **Where:** src/pages/Invoices.tsx:446-463 (only checks customer and amount are present), :700-707 (min/max attributes on inputs outside a form); supabase/migrations/20260802140000_baseline_09_app_reconciliation.sql:230-241 (no constraints); supabase/functions/generate-recurring-invoices/index.ts:112 (eq day_of_month todayDay)
- **Fix:** In handleSaveRecurring, reject a day that isn't an integer 1-28 and an amount that isn't > 0, with a toast. Add CHECK (day_of_month between 1 and 28) and CHECK (amount > 0) in a migration. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-invoices-office-3`, `S-recurring-config-create`
- **Tests:** e2e/invoices-office.spec.ts — invoices office: desktop › a recurring setup with day 0 and a negative amount is refused

### ~~IP-35 · medium · The Uninvoiced tab lists customers whose invoice this month is part-paid, inviting a second bill~~

**Status 2026-09-23:** Fixed on main.

The Uninvoiced tab treats a customer as billed this month only if their invoice is exactly 'paid' or 'sent'. Once a customer pays part of this month's invoice it becomes 'partial', and the customer reappears as uninvoiced with a Create Invoice button and inflates the uncollected total.

- **Where:** src/pages/Invoices.tsx:253-272 (.in('status', ['paid','sent'])), :275-286 (customer filtered out only when in that set), :611 (screen promises 'no invoice sent or paid this month')
- **Fix:** Count any this-month invoice that isn't draft or void as billed (add partial, partially_refunded, refunded, bad_debt). Per-pool matching and recurring setups are a separate product decision. *(safe)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-invoices-office-4`, `S-uninvoiced-monthly-worklist`
- **Tests:** e2e/invoices-office.spec.ts — invoices office: desktop › the uninvoiced worklist hides customers already billed or on a recurring setup, works per pool, and matches what it loaded

### IP-36 · medium · The emailed payment receipt says 'your payment of $0.00'

**Status 2026-09-23:** Fixed in code on main. Live once the edge functions listed in the release notes are deployed.

After 'Save & Email Receipt' on Collect Payment, the pre-filled message tells the customer 'your payment of $0.00' unless the office edits it, because the dialog captured its text before the amount was known. The receipt also names only the invoice the screen was opened from, and a second genuine payment of the same amount on the same invoice can be silently skipped by the duplicate-send guard.

- **Where:** src/components/PaymentReceiptEmailDialog.tsx:36-53 (useState(defaultBody) with no reset); src/pages/CollectPayment.tsx:75 (receiptAmountCents starts at 0), :780-789 (dialog always mounted), :397-403 (only the anchor invoice id sent); supabase/functions/send-payment-receipt/index.ts:184 (idempotency key receipt:<invoice>:<amount>)
- **Fix:** Reset subject and body when the dialog opens (useEffect on open and amountFormatted), or mount it only while open with a key. Include every invoice the payment covered, and key idempotency on the payment id. *(safe)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-payments-and-invoice-portal-20`, `S-collect-payment-email-receipt`
- **Tests:** e2e/payments-and-invoice-portal.spec.ts — collect payment: recording money taken offline > Save & Email Receipt sends the amount recorded and names every invoice it covered

### ~~IP-37 · medium · The portal's 'Save payment method for future services' checkbox does nothing~~

**Status 2026-09-23:** Already fixed on main by an earlier change.

The checkbox appears only after the payment form is ready, and by then the payment was already created without the 'save' instruction. Ticking it sends nothing, so the card or bank account is never saved for future use.

- **Where:** src/pages/portal/ClientPortal.tsx:329-333 (save_method sent only at intent creation), :348 (effect depends on data and payMethod only), :531 (checkbox)
- **Fix:** Add savedMethod to the effect's dependencies so the intent is recreated with setup_future_usage, or add a token-scoped action that updates the existing PaymentIntent's setup_future_usage before confirming. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-payments-and-invoice-portal-38`, `S-portal-pay-invoice`
- **Tests:** e2e/payments-and-invoice-portal.spec.ts — portal: paying an invoice, intercepted > choosing to save the payment method after the form is ready reaches the server
- **Status (fix/portal):** Fixed. The save box now sits above the pay form on invoices and deposits, and changing it asks for a new intent carrying the choice; only the latest answer reaches the form, and the box and the method buttons are disabled while a payment is being confirmed. confirm_payment and confirm_deposit_payment now record a method the homeowner chose to save in customer_payment_methods (autopay off), which needs client-portal deployed. Marker T-38 removed (the test is intercepted).

### ~~IP-38 · low · 'Mark as Sent' can email the customer through Stripe while saying no email was sent~~

**Status 2026-09-23:** Already fixed on main by an earlier change.

On a draft that already has a Stripe invoice (for example after a create-and-send whose send step failed), Mark as Sent finalizes and sends the Stripe invoice, which emails the customer, while the toast says 'No email was sent'.

- **Where:** supabase/functions/manage-invoices/index.ts:522-551 (finalize then stripe.invoices.sendInvoice when open); src/pages/InvoiceDetail.tsx:410-414 (Mark as Sent calls finalize), :228-240 ('No email was sent')
- **Fix:** On the mark-as-sent path, don't call sendInvoice (finalize with auto_advance false, as send_portal_email does), or return {emailed:true} and word the toast from it. *(needs review)*
- **Confidence:** two independent reviewers. Found by code reading.
- **Claims:** `S-invoice-mark-sent`

### ~~IP-39 · low · 'Sync Status' says 'Status synced' on invoices with nothing to sync~~

**Status 2026-09-23:** Already fixed on main by an earlier change.

On an invoice not linked to Stripe (most of them), the server replies 'No payment provider linked' and changes nothing, but the page still shows 'Status synced'. The page's own comment calls that toast misleading.

- **Where:** supabase/functions/manage-invoices/index.ts:809-814 (returns message 'No payment provider linked'); src/pages/InvoiceDetail.tsx:221-236 (toast 'Status synced' regardless), :405-412 (comment about the misleading no-op), :702-711 (phone Sync Status button)
- **Fix:** When sync returns a message, show that message ('No payment provider linked – nothing to sync') instead of 'Status synced', or hide Sync Status for invoices with no Stripe link. *(safe)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-invoices-office-16`, `S-invoice-sync-status`
- **Tests:** e2e/invoices-office.spec.ts — invoices office: phone › invoice page: Send Invoice texts the customer and the page moves on, and Sync Status does not claim a sync that did nothing

### ~~IP-40 · low · A dollar discount bigger than the subtotal shows $0 on screen but fails to save with a database error~~

**Status 2026-09-23:** Already fixed on main by an earlier change.

The form doesn't stop a discount larger than the line items. The on-screen total stops at $0, but the saved lines add up to a negative amount, which the database refuses, and the office sees a raw database error instead of a plain message.

- **Where:** src/pages/InvoiceCreate.tsx:505-518 (discount uncapped, displayed total clamped at 0), :691-706 (only the deposit is checked; discount pushed as a negative line); supabase/functions/manage-invoices/index.ts:344 and :425 (negative total inserted); supabase/migrations/20260802180339_baseline_04_work_and_money.sql:144 (invoice_totals_sane)
- **Fix:** In handleSave, refuse (or cap) a discount above the subtotal and a percent above 100 with a plain toast. Have create and update reject a negative line total with a 400 before any Stripe call or delete. *(safe)*
- **Confidence:** two independent reviewers. Found by code reading.
- **Claims:** `S-invoice-discount`

### IP-41 · low · A draft that was never sent can be written off as bad debt

**Status 2026-09-23:** Fixed in code on main. Live once the edge functions listed in the release notes are deployed.

The write-off action refuses fully paid, voided and already written-off invoices but not drafts, so a draft never issued to the customer can be booked as a bad-debt loss ($86 in the test). The screen only offers Write Off on sent invoices, so this takes a direct call by an owner or manager.

- **Where:** supabase/functions/manage-invoices/index.ts:1011-1021 (guards omit draft), :1036-1045 (status set to bad_debt); src/pages/InvoiceDetail.tsx:432-445 (UI offers Write Off only for sent/open/partial)
- **Fix:** In write_off, refuse status 'draft' with 'This invoice was never sent; delete or void it instead.' *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-invoices-office-8`, `S-invoice-write-off`
- **Tests:** e2e/invoices-office.spec.ts — invoices office: desktop › invoice page: Email posts the composed message, Mark as Sent sends nothing, Write Off needs a reason and is refused on a draft, Void confirms

### ~~IP-42 · low · A portal Wallet that fails to load looks empty~~

**Status 2026-09-23:** Fixed on main.

If loading saved payment methods fails, the Wallet quietly shows no methods, with no error or retry. The homeowner may think their card was lost and enter it again.

- **Where:** src/pages/portal/ClientPortal.tsx:908-911 (.catch(() => setItems([])))
- **Fix:** Keep a load-error state, show 'Could not load your saved payment methods' with a Try again button, and leave items null on failure. *(safe)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-payments-and-invoice-portal-40`, `S-portal-wallet`
- **Tests:** e2e/payments-and-invoice-portal.spec.ts — portal: the wallet, intercepted > a wallet that fails to load says so instead of looking empty
- **Status (fix/portal):** Fixed on the page; no deploy needed. A failed wallet read says 'Could not load your saved payment methods.' with a Try again button, and keeps the last list shown instead of emptying it. Marker T-40 removed.

### ~~IP-43 · low · After texting a draft invoice, the invoice page still shows Draft and 'Send Invoice'~~

**Status 2026-09-23:** Fixed on main.

Texting a draft marks it as sent in the database, but the invoice page doesn't refresh. It keeps showing Draft and the phone's 'Send Invoice' button until reloaded, inviting the office to text the customer a second time.

- **Where:** src/pages/InvoiceDetail.tsx:866-875 (InvoiceSmsDialog mounted without onSent); src/components/InvoiceSmsDialog.tsx:24 and :78 (onSent supported); supabase/functions/send-document-sms/index.ts:205-215 (draft moved to sent)
- **Fix:** Pass onSent that invalidates ['invoice', id] and ['invoices']. *(safe)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-invoices-office-16`, `S-invoice-send-sms`
- **Tests:** e2e/invoices-office.spec.ts — invoices office: phone › invoice page: Send Invoice texts the customer and the page moves on, and Sync Status does not claim a sync that did nothing

### ~~IP-44 · low · Collect Payment's amount field keeps showing an over-balance amount while less is recorded~~

**Status 2026-09-23:** Fixed on main.

Typing $150 against a $90 balance quietly caps the payment at $90, but the field still shows $150.00 while the total and Save Payment button say $90.00. A clerk entering a $150 check sees one amount in the field while another is recorded.

- **Where:** src/pages/CollectPayment.tsx:686 and :736 (Math.min(cents, inv.balance)); src/components/ui/money-input.tsx:32-37 (text resyncs only when valueCents changes), :47-53 (blur reformats the typed text)
- **Fix:** Give MoneyInput an optional maxCents and clamp in handleChange/handleBlur, or on blur set the text from the valueCents prop rather than the typed text. Consider telling the clerk the amount was capped. *(safe)*
- **Confidence:** two independent reviewers. Found by a failing test.
- **Claims:** `T-payments-and-invoice-portal-19`
- **Tests:** e2e/payments-and-invoice-portal.spec.ts — collect payment: recording money taken offline > the list sorts by balance, and an amount above a balance or at zero cannot be saved

### ~~IP-45 · low · Opening a paid invoice in the portal shows an error, and each payment-method switch creates another Stripe payment~~

**Status 2026-09-23:** Already fixed on main by an earlier change.

The portal asks Stripe for a new payment as soon as any invoice opens, including paid ones. The server refuses with 'Invoice already paid', and the homeowner sees a red error next to 'This invoice has been paid. Thank you!'. Switching between Bank and Card also creates a new Stripe payment each time and leaves the old ones abandoned.

- **Where:** src/pages/portal/ClientPortal.tsx:326-348 (ensureIntent runs whenever data or payMethod changes, paid or not); supabase/functions/client-portal/index.ts:703-704 ('Invoice already paid')
- **Fix:** Skip ensureIntent when the loaded invoice is paid (computed.is_paid) or not payable, and update or cancel the existing PaymentIntent on a method switch instead of creating another. *(safe)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-payments-and-invoice-portal-37`, `S-portal-pay-invoice`
- **Tests:** e2e/payments-and-invoice-portal.spec.ts — portal: paying an invoice, intercepted > a paid invoice asks for no payment intent, and switching method does not mint another
- **Status (fix/portal):** Already fixed. a141ec7 (IP-01) asks for a payment intent only when the invoice is payable, so a paid, void or draft invoice never calls create_payment_intent; the test's marker came out then. 0fa773d (IP-07 review) made the intent's idempotency key a hash of its params, so switching methods back and forth replays the same intent, stale intents above the chargeable amount are cancelled, and every open one is cancelled on a confirmed payment. At most one uncharged open intent per method remains, which moves no money.

### IP-46 · low · Portal Wallet finds the Stripe customer by email, so clients who share an email see each other's saved cards

**Status 2026-09-23:** Fixed in code on main. Live once the edge functions listed in the release notes are deployed.

The Wallet looks up the Stripe customer by the client's email. Two clients of the same company who share an email address see, and can remove, each other's saved cards and bank accounts. A method saved while paying an invoice on a different Stripe customer doesn't show up.

- **Where:** supabase/functions/client-portal/index.ts:1903 (wallet), :1944 (create_setup_intent), :1980 (delete_payment_method): stripe.customers.list({ email, limit: 1 })
- **Fix:** Store the Stripe customer id on the CRM customer (or use the id already stamped on their invoices) and look it up by id, with metadata.customer_id as a check, instead of by email. *(needs review)*
- **Confidence:** one reviewer only. Found by code reading.
- **Claims:** `S-portal-wallet`
- **Status (fix/portal):** Fixed; needs client-portal deployed. The wallet, create_setup_intent, delete_payment_method, create_deposit_payment_intent and the invoice payment path resolve the homeowner's Stripe customers with `resolvePortalStripeCustomers`: the customers the email returns plus the ones this CRM customer's customer_payment_methods rows and invoices name (up to 10 fetched, the rest hidden and logged, never a 503), judged by _shared/portal-stripe-customer.ts. A customer stamped with another CRM customer's id, referenced by another CRM customer, or found only by an email another CRM customer of the company shares is excluded. Every customer the portal creates is stamped `metadata.customer_id`. A delete is refused unless the method is on an owned customer. A deposit is minted only on an owned customer the email list returns (or a new one), so decline_quote's listing always sees it (QT-02). The invoice path reuses an owned customer instead of creating one per invoice. Product choice: an ambiguous legacy customer is hidden and the homeowner re-adds the card. Follow-up, not fixed here: the office paths (manage-invoices, generate-recurring-invoices, collect-deposit) still pick or create Stripe customers by email.

### ~~IP-47 · low · Searching the invoice list by invoice number finds nothing~~

**Status 2026-09-23:** Fixed on main.

Every row shows '#<invoice number>', but search only looks at the customer name, description and internal id. Typing the number the office sees (for example 1997) returns no results.

- **Where:** src/pages/Invoices.tsx:344-351 (search predicate without invoice_number), :1052 and :1114 (number shown on rows)
- **Fix:** Add String(inv.invoice_number ?? '').includes(q.replace(/^#/, '')) to the search predicate. *(safe)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `S-invoices-list-search`, `T-invoices-office-0`
- **Tests:** e2e/invoices-office.spec.ts — invoices office: desktop › the list labels every status, counts what it shows, and its search, sort and date window work

### ~~IP-48 · low · The Payments tab's 'Partially refunded' and 'Pending' filters show nothing~~

**Status 2026-09-23:** Fixed on main.

The Payments tab filter looks for status names that invoices never have ('partial_refund', 'disputed', 'failed'). Choosing 'Partially refunded' always shows an empty list, and part-paid invoices match no filter except All.

- **Where:** src/pages/Payments.tsx:208-214 (non-existent statuses), :554-559 (filters compare raw invoice status to 'partial_refund', 'failed', 'disputed'; Pending matches only open/sent), :780-786 (filter options)
- **Fix:** Use real invoice statuses: filter 'Partially refunded' on partially_refunded, add a Part paid (partial) option, and drop the Failed and In dispute options or base them on the right field. *(safe)*
- **Confidence:** two independent reviewers. Found by code reading.
- **Claims:** `S-invoices-payments-ledger-list`

### ~~IP-49 · low · The charge detail page loses the customer's address when two clients share an email~~

**Status 2026-09-23:** Not a bug on a second reading of the code; no change.

The charge detail page finds the customer's address by email with a single-row lookup. When two clients share that email, the lookup errors and the page shows no address.

- **Where:** supabase/functions/manage-invoices/index.ts:2906-2914 (.eq('email', customer.email).maybeSingle(); error only logged)
- **Fix:** Resolve the CRM customer from the payments ledger or metadata.customer_id, or take the first match with .limit(1) ordered deterministically. *(safe)*
- **Confidence:** one reviewer only. Found by code reading.
- **Claims:** `S-payment-detail-view`

### ~~IP-50 · low · The invoice's 'outstanding on other invoices' figure leaves out partially refunded invoices~~

**Status 2026-09-23:** Fixed on main.

The account balance printed on an invoice counts only sent and part-paid invoices. A partially refunded invoice that still has money owing is left out, so the customer's balance is understated (the test showed $40.00 instead of $70.00).

- **Where:** src/pages/InvoiceDetail.tsx:136-150 (.in('status', ['sent','partial'])); src/pages/CollectPayment.tsx:30-39 (partially_refunded treated as still owing)
- **Fix:** Add partially_refunded to the status list in the account-balance query. *(safe)*
- **Confidence:** verifier and an independent skeptic. Found by a failing test.
- **Claims:** `T-invoices-office-7`
- **Tests:** e2e/invoices-office.spec.ts — invoices office: desktop › internal notes stay off paper and out of the client preview, the print has no app chrome, and balances include part-refunded invoices

### IP-57 · high · Collect Payment with a saved bank account reports an error, never credits the debit, and can debit the customer again

**Status 2026-09-23:** Still open.

Filed from the IP-11 code review. Collect Payment charged to a saved bank account answers 'processing', and the page shows that as a failure. The debit names no invoice, only the customer and the amount, so when it settles nothing credits it and the invoices keep reading owed. Collect Payment also never checks for a payment already in progress, so while a Charge ACH or an earlier Collect Payment debit is still clearing, a saved method or a Checkout bank payment there debits the customer again. Charge ACH now refuses while such a debit is clearing (IP-11), and the invoice page warns against charging again from Collect Payment, but once the debit settles uncredited, either button takes the money a second time.

- **Where:** supabase/functions/manage-invoices/index.ts collect_payment (the saved-method intent's metadata is only type, customer_id and amounts; a non-succeeded intent answers success:false with error 'Payment processing'; no in-flight check before issueDraftsForCharge in the saved or Checkout branch; the Checkout session puts no metadata on its intent); supabase/functions/stripe-webhook/index.ts payment_intent.succeeded (credits only quote deposits and intents with invoice_id); src/pages/CollectPayment.tsx (throws on data.error)
- **Fix:** Owned by the payments lane. Run scanForInFlightInvoicePayment for every allocated invoice before issueDraftsForCharge in both branches and answer the same 409s; write the allocations on the saved-method and Checkout intents and credit a settled batch intent per allocation in payment_intent.succeeded, with payments rows carrying the intent id; let _shared/invoice-in-flight.ts match an allocation naming the invoice, clearing or settled but unbooked; show 'processing' on Collect Payment as submitted, not failed. *(needs review)*
- **Confidence:** two independent reviewers. Found by code reading.

## Conversions, money chain, roles, dashboards and search

### ~~XC-01 · critical · An invoice made from a job bills the quote's optional add-ons that the customer never chose~~

**Status 2026-09-23:** Fixed on main.

Pressing Create Invoice on a job that came from a quote copies every quote line at full price. That includes "[OPTIONAL]" add-ons that the quote left out of its total. Unless someone spots and deletes the line, the customer is overcharged (in the test, a $30 salt-cell upgrade nobody ordered).

- **Where:** src/pages/InvoiceCreate.tsx:185-187 has `items = qli.map(...)` with no [OPTIONAL] filter. Compare src/pages/QuoteCreate.tsx:238, where the quote subtotal filters `!li.optional`. The rerun at HEAD (finish/cross-cutting-chain-conversions-money-chromium.json and -mobile.json, run after commit 7165671) still fails spec:1447 on both chromium and mobile.
- **Fix:** In the jobId prefill, skip quote lines whose description starts with "[OPTIONAL] ", or bring them in as removable lines that don't count toward the total, so the invoice subtotal matches quotes.amount_total. Keep the existing estimated_cost fallback at :223 for when every line is optional. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-chain-conversions-money-2`, `T-chain-conversions-money-5`, `S-chain-invoice-quote-money-carry`
- **Tests:** e2e/chain-conversions-money.spec.ts > job -> invoice (desktop and phone) > Create Invoice from the job page bills the quote: optional lines, tax before the deposit, and a draft that should not mark the job invoiced (chromium, mobile)

### XC-02 · high · A quote that already became a job can be turned into a second job

**Status 2026-09-23:** Fixed in code on main. Live once its held migration is applied.

On a quote that is already converted, Mark as Approved and Archive on the quote page, and bulk Archive on the Quotes list, overwrite its status with no check. That turns Convert to Job back on, and pressing it creates a second job for the same quote, so the same work can be scheduled and billed twice. Archiving also hides that the quote was ever converted.

- **Where:** src/pages/QuoteDetail.tsx:228-244: updateStatus writes any status with no check on the current one. Mark as Approved (:662/:764) and Archive (:681/:783) are disabled only while `acting`. The only duplicate guard is status === 'converted' (:413-416, :646, :748). src/pages/Quotes.tsx:254 bulk-updates status 'expired' on any selected ids. jobs.quote_id has no unique index. The rerun at HEAD fails spec:1171 ('approved'), :1181 (2 jobs), :1195, :1203 and :1234.
- **Fix:** Disable Approved and Archive on converted quotes (phone and desktop menus). Add .neq('status','converted') with a zero-row check to updateStatus and to the bulk archive, and report how many were skipped. In handleConvertToJob, refuse when converted_at is set or a job with this quote_id already exists. As a backstop, add a partial unique index on jobs(company_id, quote_id) where quote_id is not null and deleted_at is null. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-chain-conversions-money-6`, `T-chain-conversions-money-7`, `S-chain-quote-to-job`, `S-chain-quote-manual-status`, `S-quote-detail-convert-to-job`, `S-quote-detail-mark-approved`, `S-quotes-list-bulk-archive`, `S-quote-detail-archive`, `S-chain-quote-bulk-archive`
- **Tests:** e2e/chain-conversions-money.spec.ts > quote -> job (desktop) > one quote, one job: the manager's conversion, then Approved, Archive, bulk Archive and ?quoteId= each reopen it (chromium)

### ~~XC-03 · high · An invoice made from a job charges too little sales tax when the quote had a deposit~~

**Status 2026-09-23:** Fixed on main.

The automatic "Less: Deposit already paid" credit goes in as an ordinary line before tax is worked out, so tax is charged on the price minus the deposit. With a $50 deposit at 7%, the invoice comes out $3.50 short. That tax is owed but never collected. A percent discount is also taken from the reduced amount.

- **Where:** src/pages/InvoiceCreate.tsx:272-278 pushes the deposit credit into lineItems. :500-513 sums every line into subtotal, then works out the discount and tax (subtotal - discount) x rate from that. :516 already subtracts the manual deposit field after tax. The rerun at HEAD still fails spec:1458 (expected 1540, got 1190) on chromium and mobile.
- **Fix:** Keep the deposit out of lineItems. Seed the existing depositAmount (subtracted after tax at :516) and label its line "Less: Deposit already paid" when the final items are built (:710-711). If it has to stay an editable row, flag it and leave flagged rows out of the discount and tax base. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-chain-conversions-money-3`, `T-chain-conversions-money-5`, `S-chain-invoice-quote-money-carry`
- **Tests:** e2e/chain-conversions-money.spec.ts > job -> invoice (desktop and phone) > Create Invoice from the job page bills the quote: optional lines, tax before the deposit, and a draft that should not mark the job invoiced (chromium, mobile)

### ~~XC-04 · high · Any company's owner can start the monthly recurring-invoice run for every company~~

**Status 2026-09-23:** Already fixed on main by an earlier change.

The recurring-billing function lets in any logged-in owner, including a brand-new self-serve signup. It then bills every company's configs due today, not just the caller's, and returns other companies' config ids and error text. A manual call that overlaps the scheduled run can create and send duplicate invoices, because "already billed this month" is checked before the Stripe calls and recorded after them. Separately, when finalizing or sending fails, the config is still marked done, so that customer isn't billed again that month.

- **Where:** supabase/functions/generate-recurring-invoices/index.ts:75-88 checks user_roles role=admin with no company filter, and user_roles maps owner to admin. :108-112 loads configs filtered only by active and day_of_month. :141-146 reads last_generated_at before the Stripe calls. :252-265 swallows a finalize or send failure. :271-275 stamps last_generated_at regardless and doesn't check the result.
- **Fix:** For a user JWT, find the caller's company (requireTenant with the admin role) and add .eq('company_id', ...) to the configs query, or allow manual runs only for the service role. Claim each config atomically before touching Stripe: UPDATE ... SET last_generated_at=now() WHERE id=? AND (last_generated_at IS NULL OR last_generated_at < monthStart) RETURNING id. Don't stamp when finalize or send failed, and check both UPDATE results. *(needs review)*
- **Confidence:** two independent reviewers. Found by code reading.
- **Claims:** `S-recurring-invoice-generation`

### ~~XC-05 · high · Converting a work order to a job drops the customer's reported problem, and the job's Instructions box never saves~~

**Status 2026-09-23:** Fixed on main.

Convert to Job copies the work order's description into the job's Instructions field, but that field is never saved. The job's description is built only from its line items, so the new job has no record of what the customer reported. The Instructions box on Edit Job has the same flaw: anything typed there is silently thrown away.

- **Where:** src/pages/JobCreate.tsx:160 holds the instructions state. :335 prefills it from the work order. :808-812 renders the textarea only in the edit layout. :563 builds description from line-item descriptions only, and `instructions` is read nowhere else. The rerun at HEAD fails spec:995 (jobs.description "") on chromium and mobile. The booking date, time and assignee half of this test is not included: its chromium twin T-10 was refuted as a design choice.
- **Fix:** In handleSave, put instructions.trim() into jobs.description, joined with the line-item text, and show the Instructions box on the create layout. In edit mode, load sourceJob.description into Instructions instead of into the first line item. *(safe)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-chain-conversions-money-11`, `T-chain-conversions-money-13`, `S-chain-wo-to-job`
- **Tests:** e2e/chain-conversions-money.spec.ts > work order -> job (desktop and phone) > Convert to Job links and closes the work order, and should carry the problem, the booking and the assignee (chromium, mobile)

### XC-06 · high · Customer payments on emailed Stripe invoices never reach the payments ledger, so the app refuses to refund them

**Status 2026-09-23:** Fixed in code on main. Live once the edge functions listed in the release notes are deployed.

This covers invoices sent with Save and Send or by the monthly recurring run. When the customer pays one, the webhook marks the invoice paid but writes no payment record. The Payments page shows no payment date or method for it. Pressing Refund fails with "Charge not found for this account".

- **Where:** supabase/functions/stripe-webhook/index.ts:2633-2687: the invoice.paid / invoice.payment_succeeded branch only runs UPDATE invoices {status, amount_paid, paid_at} and never inserts into payments. supabase/functions/manage-invoices/index.ts:3008-3060: refund_charge proves ownership only from payments (by charge id, then by payment intent) and otherwise returns 404. src/pages/Payments.tsx:227-240 reads the ledger for payment date and method.
- **Fix:** In the invoice.paid branch, after the UPDATE succeeds, look up the invoice's PaymentIntent and charge on the connected account (on the basil API, invoicePayments.list). Then insert a payments row: company_id, invoice_id, customer_id, the paid amount minus what was already recorded, method, status succeeded, and the Stripe ids. Deduplicate on the existing charge-id unique key. *(needs review)*
- **Confidence:** two independent reviewers. Found by code reading.
- **Claims:** `S-webhook-hosted-invoice-paid`

### XC-07 · high · Deleting a job's only invoice leaves the job marked Invoiced, so it never shows as needing an invoice

**Status 2026-09-23:** Fixed in code on main. Live once the edge functions listed in the release notes are deployed.

Creating any invoice, even a draft, moves the job to Invoiced. Deleting that invoice never moves it back. The finished job then has no invoice but never shows Requires Invoicing on the job page, in the Jobs list filter or on the Home pipeline, so the work can go unbilled.

- **Where:** supabase/functions/manage-invoices/index.ts:466-477: create sets jobs.status='invoiced'. :1054-1105: delete removes the line items, invoice_locations and the invoice but never reads or writes jobs (its select at :1063 doesn't even fetch job_id). src/pages/JobDetail.tsx:1641-1644 and src/pages/Jobs.tsx:281-282 require status 'complete'. The rerun at HEAD fails spec:1622 (status 'invoiced') and :1630.
- **Fix:** In the delete action, also select job_id. After a successful delete, if no other non-void invoice has that job_id, update jobs set status='complete' where id=job_id, company_id matches, status='invoiced' and deleted_at is null. Treat a failure there as non-fatal and log it. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-chain-conversions-money-19`, `S-chain-job-to-invoice`, `S-chain-invoice-delete-job`
- **Tests:** e2e/chain-conversions-money.spec.ts > invoices against job state (desktop) > invoice outcomes: a deleted draft, a void invoice and a trashed job should each leave the job in the right state (chromium)

### XC-08 · high · Deleting a staff member who has clocked hours fails, but only after their jobs, team spots and activity history are already wiped

**Status 2026-09-23:** Fixed in code on main. Live once the edge functions listed in the release notes are deployed.

Removing a user first unassigns their jobs, pools and work orders, cancels their visits, and deletes their job-team memberships and activity log. Only then does it try to delete the person. Anyone with a time entry can't be deleted (the database blocks it), so the owner gets a failure message. The person is still on the team, but with no work assigned, nothing on their route and their history gone.

- **Where:** supabase/functions/delete-users/index.ts:89-94 cancels visits. :104-135 is one unchecked Promise.all that nulls assignments and deletes job_team_members, activity_log, push_tokens and integrations. :145 ignores the result of the profile delete, and :154 deletes the auth user. supabase/migrations/20260828120251_job_time_entries.sql:80-85: agent_id references profiles ON DELETE RESTRICT.
- **Fix:** Before any write, check each user for job_time_entries rows and any other RESTRICT reference, then refuse with a clear message or offer deactivation instead. Better, run the cleanup and the deletes in one SECURITY DEFINER transaction so a blocked delete rolls everything back. Check every result. *(needs review)*
- **Confidence:** two independent reviewers. Found by code reading.
- **Claims:** `S-jobs-user-removal-cleanup`

### ~~XC-09 · high · Editing a work order and saving unlinks it from its pool~~

**Status 2026-09-23:** Fixed on main.

The edit form loads the pool from a column that work orders don't have (location_id), so the pool picker always starts on the client's address. Saving any change, even just the title, writes an empty pool. The work order loses its pool link, and any later quote or job converted from it loses it too.

- **Where:** src/pages/RequestDetail.tsx:139-140 loads work_orders with select '*' (the table has property_id and no location_id). :359 runs `setEditLocationId(request.location_id || "")`. :611 shows 'none' as the client address. :288 saves `property_id: editLocationId || null`. The same wrong column is used for RequestPhotos at :829.
- **Fix:** Seed setEditLocationId(request.property_id || ""), and use request.property_id in the Convert URLs (:441, :448, :480, :483) and for RequestPhotos (:829). *(safe)*
- **Confidence:** two independent reviewers. Found by code reading.
- **Claims:** `S-chain-wo-to-quote`

### ~~XC-10 · high · Internal invoice notes, card-decline reasons and dispute details are shown to the homeowner~~

**Status 2026-09-23:** Fixed on main.

The invoice form's notes box says "Internal notes will only be seen by your team", but the client portal prints that text on the homeowner's invoice. The Stripe webhook also appends "Payment failed: <decline reason>" and "Dispute opened: <reason> (Amount: $X)" to the same notes, so the customer sees those too.

- **Where:** src/pages/InvoiceCreate.tsx:731 and :775 save `notes: internalNotes`, and :1821-1824 label it team-only. src/pages/portal/ClientPortal.tsx:419-420 renders {inv.notes}. supabase/functions/client-portal/index.ts:626: get_invoice selects '*'. supabase/functions/stripe-webhook/index.ts:2517-2523 (payment_failed) and :2602-2608 (dispute) append to invoices.notes.
- **Fix:** Stop rendering invoices.notes in the portal and have get_invoice return an explicit column list. If customers need a message, add a separate client_message column. Write webhook failure and dispute entries somewhere staff-only (an activity/audit row or an internal column). *(needs review)*
- **Confidence:** two independent reviewers. Found by code reading.
- **Claims:** `S-webhook-payment-failed-dispute-notes`

### ~~XC-11 · medium · A work order that was already converted can be converted again~~

**Status 2026-09-23:** Fixed on main.

Convert to Quote and Convert to Job stay in the work order's menus (desktop and phone) after it has been converted, and neither form checks the work order's status. A second quote or job gets created for the same request, which inflates quote counts, pipeline money and the conversion rate. The page doesn't even say Converted (the status picker shows its placeholder) or link to the existing quote.

- **Where:** src/pages/RequestDetail.tsx:438-451 (phone sheet) and :480-485 (desktop menu) have no status check; only Delete is gated (:302, :459, :494). :804-816: the status select shows its placeholder for 'converted'. src/pages/QuoteCreate.tsx:200-211 reads the work order without its status, and :403-405 flips it unconditionally. The rerun at HEAD fails spec:874 (expected 1 quote, got 2). The tiebreak rated this low because a duplicate is only a draft.
- **Fix:** When request.status === 'converted', hide or disable both Convert items, or put them behind a confirm that links to the existing quote or job, and show a Converted label. In QuoteCreate and JobCreate, read the source work order's status and refuse, or require explicit confirmation, when it is already converted. Re-quoting can use the quote's Duplicate action. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-chain-conversions-money-15`, `S-chain-wo-to-quote`, `S-chain-wo-to-job`
- **Tests:** e2e/chain-conversions-money.spec.ts > work order -> quote (desktop) > Convert to Quote carries the link and the property, should not leak the lead's contact lines, and should refuse a second conversion (chromium)

### ~~XC-12 · medium · Bulk-archiving a pool erases the service address from its finished, billed and trashed jobs, and Unarchive doesn't restore it~~

**Status 2026-09-23:** Already fixed on main by an earlier change.

**Fixed 2026-09-17 (fix/shell-dashboards-exports).** Product decision (owner may override): bulk Archive now unassigns the pool only from live open jobs (unscheduled, scheduled, in_progress, not trashed); complete, invoiced, cancelled and trashed jobs keep their service address. The dialogs and toast say so, including that Unarchive does not reassign the open jobs it unassigned. Alternatives: drop the unlink entirely (relax chain-conversions-money.spec.ts's PATCH check) or cancel open jobs as client archive does. Production had nothing to restore (0 closed or trashed jobs with no pool). Marker removed.

Archiving pools from the Pools list clears the pool from every job at that pool, including completed, invoiced and trashed ones, so past and billed work loses its service address for good. Unarchiving brings the pool back but not the job links. Archiving a single pool leaves jobs linked, so the two paths disagree.

- **Where:** src/pages/Pools.tsx:362-364 runs `jobs.update({ property_id: null }).in('property_id', c)` with no status or deleted_at filter. :366 is the toast. :382-398: handleBulkUnarchive only sets active=true. The single-pool confirmArchive (:415-438) never touches jobs. The rerun at HEAD fails spec:1965 (closed, closed and trashed jobs unlinked) and :1981 (x3 not restored). The dialog does say pools are "unassigned from jobs", and a code-reading claim called the unlink deliberate, so this needs a product call.
- **Fix:** Limit the unlink to live open work, `.is('deleted_at', null).in('status', ['unscheduled','scheduled','in_progress'])`, or remove it to match single-pool archive and client archive. Reword the dialog and toast to match. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing test.
- **Claims:** `T-chain-conversions-money-23`
- **Tests:** e2e/chain-conversions-money.spec.ts > archive cascades (desktop) > archiving pools should only unlink open work, and archiving the client should close its open quotes (chromium)

### ~~XC-13 · medium · Global Search finds almost nothing for office and read-only staff, and technicians can't find work orders assigned to them that have no pool~~

**Status 2026-09-23:** Already fixed on main by an earlier change.

**Fixed 2026-09-17 (fix/shell-dashboards-exports).** Only technicians are fenced. A technician's Search reads work orders assigned to them as well as those at their pools, and scopes pools by any active route assignment (`route_assignments!inner`) instead of the view's oldest-assignment agent. Every Search cache key now carries the signed-in user, so one person's results are never served to the next sign-in on the device. Visibility note (owner may override): office and read-only seats now get company-wide Clients, Pools and Search results, as RLS and their role description allow; Quotes, Jobs and Invoices stay owner and dispatcher lists. The Customers.tsx and Pools.tsx hunks are separable if only the Search change is wanted. Marker removed; a desktop test for an office seat was added.

Search treats everyone who isn't an owner or manager as a technician and limits them to their assigned pools. Office and read-only staff normally have no assigned pools, so their Clients and Work Orders results come back empty. Technicians only see work orders at their assigned pools, so one assigned to them at a customer's address with no pool can never be found.

- **Where:** src/pages/Search.tsx:157 sets `isTech = !!user && !isAdmin && !isManager`. :181 filters pools by assigned_agent_id. :203 and :242 return [] when there are no assigned ids. :244-253 fetch work orders by property_id only, never assigned_to. The rerun at HEAD fails spec:1653 (the technician's unplaced work order isn't found). Hiding the Jobs category from technicians is deliberate (S-jobs-global-search was refuted) and is not part of this bug.
- **Fix:** Scope Search as a technician only for role === 'agent'. For technicians, fetch work orders where assigned_to = user OR property_id is in the chunk (or run both queries and merge by id), and don't return [] when they have no pools. *(safe)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-roles-shell-dashboards-search-34`, `S-wo-global-search`
- **Tests:** e2e/roles-shell-dashboards-search.spec.ts > global search > the owner finds live records by tag; a technician gets Jobs and their own unplaced work order (chromium)

### ~~XC-14 · medium · Read-only staff are shown create and edit buttons that always fail, and a refused work order status change still says "Status updated"~~

**Status 2026-09-23:** Fixed on main.

The Read-only role is described as "Can view and run reports. Cannot change anything." Yet those users are still offered Client and Work order in the desktop '+' menu, New Work Order, the work order status picker, Archive and Convert, the whole New Job form, Clock In, photo Upload, Add note and Schedule Visit. The database refuses every one. The status picker is the worst case: the refusal comes back silently and the page says "Status updated" while nothing changed.

- **Where:** src/components/DesktopTopBar.tsx:55 casts the role to CreateRole. src/lib/create-actions.ts:23-24: Client and Work order have no roles list. src/pages/Requests.tsx:294 shows New Work Order. src/pages/RequestDetail.tsx:224-229: updateStatus checks only `error`, then toasts 'Status updated'. :438-456 and :480-486: Convert and Archive have no role check. src/pages/JobDetail.tsx:1693: canClock has no role term. src/hooks/usePermissions.ts already sets canAddNotes and canUploadPhotos to false for reporter, but these pages don't read those flags. The role fence at 20260827120000:231-249 refuses read_only writes. The rerun at HEAD fails spec:771 and all 8 soft checks of the read-only seat test.
- **Fix:** Gate those controls on !isReporter (or the usePermissions flags). Return no create actions for reporter in DesktopTopBar. Send reporters away from /jobs/new, /requests/new and /add. Add .select('id') to updateStatus and the other work_orders updates, and treat zero rows as "You don't have permission to change this work order". *(safe)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-roles-shell-dashboards-search-26`, `T-roles-shell-dashboards-search-27`, `S-rp-desktop-create-menu`, `S-rp-reporter-role-write-controls`, `S-roles-office-reporter-permission`
- **Tests:** e2e/roles-shell-dashboards-search.spec.ts > role resolution in the browser > a read-only seat is not offered creates the database refuses (chromium); e2e/roles-shell-dashboards-search.spec.ts > read-only seat > is not offered writes the database refuses, and a refused status change is not reported as saved (chromium)

### ~~XC-15 · medium · Report CSV exports let text starting with = run as a spreadsheet formula~~

**Status 2026-09-23:** Already fixed on main by an earlier change.

**Fixed 2026-09-17 (fix/shell-dashboards-exports).** New shared helper src/lib/csv.ts (`csvCell`, `csvLine`, `stripCsvFormulaGuard`) puts a ' before a cell starting with = + - @, tab or carriage return, leaving plain numbers alone. Reports, the report tabs, Clients, Invoices, the job-costs CSV, the product catalog and both admin import/export screens use it; the importers strip the guard so their own files read back exactly. WO-06 (Requests.tsx, work-orders lane) should import `csvLine` from src/lib/csv.ts rather than add its own helper. Marker removed. The Service Cost column in the admin and Import Data exports is still wrong for most pools, a separate unit defect filed as XC-31; the formula guard does not change it.

Export Report puts each cell in quotes but doesn't neutralise a leading = + - or @. A work order title, job title or quote subject that starts with "=" runs as a live formula when the file is opened in Excel or Google Sheets. Homeowners can create work orders with any title from the client portal, so text from outside the company reaches the owner's spreadsheet.

- **Where:** src/pages/Reports.tsx:783-785: exportCSV only quotes cells and doubles embedded quotes. supabase/functions/client-portal/index.ts:1853: create_request inserts the homeowner's title unchanged. Other CSV writers (the JobDetail job-costs export, GrowthChurnTab) have the same gap. The rerun at HEAD fails on the work order, job and quote titles ("=E2E-RS-..."). The same test's raw 'expired' status and missing invoice-number column were judged preferences, not defects.
- **Fix:** Add one shared csvCell helper (e.g. src/lib/csv.ts) that puts a single quote in front of any string cell starting with = + - @, tab or carriage return, then quotes it as now. Use it in Reports exportCSV and the other CSV exporters. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-roles-shell-dashboards-search-35`, `S-jobs-report-export`
- **Tests:** e2e/roles-shell-dashboards-search.spec.ts > report exports > Export Report writes the four CSVs, safely and in the words the app uses (chromium)

### ~~XC-16 · medium · Setting a job's price or cost to $0 doesn't save, and the old amount comes back~~

**Status 2026-09-23:** Already fixed on main by an earlier change.

Saving a job whose total price (or cost) is $0 sends an empty amount. The database trigger that keeps dollars and cents in step ignores an empty dollar value and copies the old cents back, so the job keeps its previous price. That old price shows on the job, in reports and in Edit Job, and Create Invoice uses it when the job has no quote lines.

- **Where:** src/pages/JobCreate.tsx:578-579 sends `estimated_cost: totalPrice || null, actual_cost: totalCost || null` in the edit update (:598-609). supabase/migrations/20260828120405_jobs_money_single_truth.sql:61-73 recompute cents only when the new dollar value is not null, and :77-78 always rewrite dollars from cents. No later migration redefines jobs_reconcile_money. src/pages/JobCreate.tsx:420-428 rebuilds the edit line from estimated_cost. src/pages/InvoiceCreate.tsx:223-224 falls back to job.estimated_cost.
- **Fix:** Have JobCreate send 0 instead of null, or write estimated_cost_cents and actual_cost_cents directly. And/or, in the trigger's UPDATE branch, set cents to 0 when dollars change to NULL. Add an e2e step that zeroes a priced job and reads the cents back. *(needs review)*
- **Confidence:** two independent reviewers. Found by code reading.
- **Claims:** `S-chain-jobs-money-trigger`

### ~~XC-17 · medium · Technicians, office and read-only staff see the company's revenue, net profit and who owes money on Home~~

**Status 2026-09-23:** Fixed on main.

**Fixed 2026-09-17 (fix/shell-dashboards-exports).** Product decision (owner may override): Home draws the line Quotes, Invoices and Payments already draw. Owners and dispatchers keep everything. Office, technician and read-only seats get no Revenue section, no list_payouts call, and a Workflow pipeline with its counts and links but no dollars. HomeDashboard passes the role into fetchHomeDashboard and its query key, so those seats no longer read invoices, expenses, quotes, jobs or work orders for Home at all, and owners no longer read the three visit counts only the technician card shows. This is presentation, not a fence: workflow_pipeline_summary and RLS still let every staff role read the cents and rows, on purpose (20260827120000_role_fence_in_the_database.sql). Left for the owner: managers still see Net Profit and Expenses on Home although Reports is admin-only, and the pipeline's Quotes and Invoices links still send the other roles to pages that bounce them back to Home. Marker removed.

Home never checks the user's role before showing money. A technician sees company revenue, net profit, a receivables table naming the clients who owe the most, and pipeline dollar figures such as "Approved: 59 Quotes, $244k", even though the Quotes, Invoices, Payments and Reports pages all turn them away. Every Home load for those roles also calls the payouts function, which refuses them (403).

- **Where:** src/pages/HomeDashboard.tsx:700 renders <WorkflowPipeline /> for everyone. :703-963: the Revenue section has no canManage check. :586-598: the home-payouts query is `enabled: !!user`. :609: canManage exists but gates only the '+' button and Operations. src/App.tsx:509: /home is ProtectedRoute only. The rerun at HEAD fails all three checks (6 dollar links, Revenue renders, list_payouts 403). Needs a product call: the database lets every staff role read company rows on purpose, and a claim about the pipeline totals alone was refuted on that basis.
- **Fix:** Wrap the Revenue section in canManage, and either do the same for the pipeline's money figures and links or give non-managers a counts-only pipeline. Set `enabled: !!user && canManage` on home-payouts. Optionally skip the money reads in fetchHomeDashboard for non-managers. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-roles-shell-dashboards-search-32`, `S-rp-home-revenue-to-all-roles`, `S-chain-pipeline-home`
- **Tests:** e2e/roles-shell-dashboards-search.spec.ts > Home by role > a technician is shown no tenant money, and Home makes no payouts call it is refused (chromium)

### XC-18 · medium · The Home pipeline counts $0 for jobs that weren't created from a quote

**Status 2026-09-23:** Fixed in code on main. Live once its held migration is applied.

The Jobs row of the Home pipeline (Requires invoicing, Active and Unscheduled dollars) adds up only the linked quote's total. Every job created directly with its own price counts as $0, so Home understates job value. In the test, a $9,000,000 active job added nothing.

- **Where:** supabase/migrations/20260828010258_workflow_pipeline_summary.sql:62-78 sums qt.amount_total through a LEFT JOIN on quotes, under the comment "A job carries no price of its own". No later migration redefines it. src/pages/JobCreate.tsx:578 saves the job's own price, and 20260828120405_jobs_money_single_truth.sql makes estimated_cost_cents the authoritative value. The rerun at HEAD fails spec:1205 (expected >= 900000000, got 2800725).
- **Fix:** In a new migration, create or replace workflow_pipeline_summary so the three job buckets sum coalesce(nullif(jb.estimated_cost_cents,0), qt.amount_total, 0), and fix the comment. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-roles-shell-dashboards-search-30`, `S-chain-pipeline-home`
- **Tests:** e2e/roles-shell-dashboards-search.spec.ts > workflow pipeline > counts a work order overdue by its schedule, and a job's own money (chromium)

### XC-19 · medium · The Home pipeline's Overdue work orders count ignores the schedule, so new work orders never show as overdue

**Status 2026-09-23:** Fixed in code on main. Live once its held migration is applied.

The pipeline treats a work order as overdue only by its due_date, a field nothing in the app ever fills in. The Open items section and the Work Orders page use the scheduled date instead, so a new work order that was scheduled days ago never counts as overdue on the pipeline.

- **Where:** supabase/migrations/20260828010258_workflow_pipeline_summary.sql:43-46 uses `w.due_date < current_date`. Nothing writes work_orders.due_date: the RequestCreate insert, the RequestDetail updates and client-portal create_request set only scheduled_date. src/pages/HomeDashboard.tsx:177 counts overdue by scheduled_date. The e2e soft check at spec:1196 passes only because it asserts a company-wide count >= 1, which older rows can satisfy; the test's own work order is seeded with scheduled_date only.
- **Fix:** In the same new migration as the job-money fix, test `w.status in (...) and coalesce(w.due_date, w.scheduled_date) < current_date`, or scheduled_date alone to match Home. *(needs review)*
- **Confidence:** two independent reviewers. Found by code reading.
- **Claims:** `S-chain-pipeline-home`

### ~~XC-20 · medium · The Manage Team "Create quotes / jobs / invoices" switches do nothing, though the screen says the database enforces them~~

**Status 2026-09-23:** Fixed on main.

Manage Team says every toggle is "enforced in the database... turning one off blocks the action even outside the app." But no current database rule checks these grants, owners and managers bypass them in the app, and New Job already requires owner or manager. Flipping a switch changes nothing: a technician with Create jobs turned off can still insert jobs through the API. Owners are given false confidence about who can create money records.

- **Where:** src/components/admin/AdminUsersTable.tsx:149-153 has the 'enforced in the database' copy. src/lib/permission-keys.ts:1-11 claims has_permission() sits in the RLS INSERT policies. Only the pre-baseline migration 20260802142440_898e5ce6...sql has such policies, the baseline recreated those tables, and role_fence 20260827120000 never references grants (jobs insert is open to all staff). src/hooks/usePermissions.ts:65-67: admins and managers bypass. src/pages/Jobs.tsx:194-195 and :769 use `canEdit && canCreateJob`. The tests that a granted technician should see New Job (T-28, T-29) were refuted as design. The defect is the false promise and the dead switches.
- **Fix:** Either enforce them (add a grant check, with owner and dispatcher bypass, to the role-fence insert rule for customers, quotes, jobs, invoices and expenses, and gate the app's create paths on hasPermission) or remove the switches and the 'enforced in the database' copy. *(needs review)*
- **Confidence:** two independent reviewers. Found by code reading.
- **Claims:** `S-rp-permission-keys-not-enforced`, `S-roles-office-reporter-permission`

### ~~XC-21 · low · A visit can be linked to a job that doesn't exist~~

**Status 2026-09-23:** Already fixed on main by an earlier change.

visits.job_id has no foreign key, so the database accepts a visit linked to a made-up job id (or another company's job id). Every other link the test checked refuses that. The app's own Schedule Visit dialog only writes real job ids, so reaching this takes a direct API call.

- **Where:** supabase/migrations/20260802140000_baseline_09_app_reconciliation.sql:154: `alter table public.visits add column if not exists job_id uuid;` with no constraint, and no later migration adds one. The rerun at HEAD fails spec:1781 (201 where 409 was expected) and :1782 (no 23503).
- **Fix:** New migration: first null any visits.job_id with no matching job in the same company, then add a foreign key (company_id, job_id) references jobs(company_id, id) on delete set null (job_id), plus an index on visits(company_id, job_id). *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing test.
- **Claims:** `T-chain-conversions-money-22`
- **Tests:** e2e/chain-conversions-money.spec.ts > database contracts > links refuse rows that do not exist, the jobs money trigger owns cents, and document numbers only go up (chromium)

### ~~XC-22 · low · A voided invoice still counts as having billed the job~~

**Status 2026-09-23:** Fixed on main.

The job page shows Requires Invoicing only when a completed job has no invoices at all, and the Jobs list counts void invoices as billing too. A job whose only invoice was voided and then set back to Completed is never flagged there, while the Home pipeline, which goes by job status, does count it.

- **Where:** src/pages/JobDetail.tsx:1641-1644 uses `invoices.length === 0`, which counts void invoices. src/pages/Jobs.tsx:225-242 builds the invoiced-job set with no status filter. The manage-invoices void action (index.ts:908-970) leaves the job untouched. The rerun at HEAD fails spec:1678. The full balance on the void row (spec:1672) is a display choice that matches the Invoices list, and is not included.
- **Fix:** In JobDetail, use `invoices.filter(i => i.status !== 'void').length === 0`. In Jobs.tsx, add `.neq('status','void')` to the invoiced-job-ids query so the job page, the Jobs list and the Home pipeline agree. *(safe)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-chain-conversions-money-20`, `S-jobs-billing-invoices-tab`
- **Tests:** e2e/chain-conversions-money.spec.ts > invoices against job state (desktop) > invoice outcomes: a deleted draft, a void invoice and a trashed job should each leave the job in the right state (chromium)

### ~~XC-23 · low · Converting a work order with no client sends "null" as the client and fails with a misleading error~~

**Status 2026-09-23:** Already fixed on main by an earlier change.

For a work order without a client, such as a walk-in lead, Convert to Job and Convert to Quote put customer=null in the link. The form treats the text "null" as a chosen client, so it skips "Choose a client for this job". Saving then fails with a database error suggesting the record was deleted, and reloading repeats it.

- **Where:** src/pages/RequestDetail.tsx:441, :448, :480 and :483 build `customer=${request.customer_id}`. src/pages/JobCreate.tsx:155 keeps the string, :336 never replaces it, and the :548 `!customerId` check is bypassed. src/pages/QuoteCreate.tsx:77 does the same. The rerun at HEAD (chromium and mobile) shows the URL with customer=null and the job POST with customer_id "null".
- **Fix:** Add customer= only when request.customer_id is set (build the link with URLSearchParams). In JobCreate and QuoteCreate, treat any value that isn't a uuid, such as "null", as empty. *(safe)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-chain-conversions-money-12`, `T-chain-conversions-money-13`, `S-wo-convert-to-quote`, `S-wo-convert-to-job`
- **Tests:** e2e/chain-conversions-money.spec.ts > work order -> job (desktop and phone) > Convert to Job links and closes the work order, and should carry the problem, the booking and the assignee (chromium, mobile)

### ~~XC-24 · low · Home's Open items list doesn't mark partly paid invoices Past due~~

**Status 2026-09-23:** Fixed on main.

**Fixed 2026-09-17 (fix/shell-dashboards-exports).** OUTSTANDING (sent or partial) is now module-scope, and the Open items invoice row marks Past due with `OUTSTANDING.includes(inv.status)`. The same sent-only test in the uninvoiced-monthly exclusion (a customer with a partly paid invoice this month counted as unbilled) is fixed too; that panel is still switched off. src/pages/Index.tsx has the same logic but is not routed anywhere and was left alone. Covered by src/pages/__tests__/HomeDashboard.roles.test.tsx.

The recent-invoices list in Open items includes partly paid invoices, but the red Past due marker only appears on invoices with status Sent. A late, partly paid invoice shows no marker, although the "N past due" count right below includes it.

- **Where:** src/pages/HomeDashboard.tsx:1115 tests `inv.status === "sent"`. :98 defines OUTSTANDING = ['sent','partial'] and :258 includes partial invoices in the list. The comment at :94-97 says this exact `=== sent` test was being removed.
- **Fix:** At :1115, test OUTSTANDING.includes(inv.status), hoisting OUTSTANDING to module scope. *(safe)*
- **Confidence:** reviewers split, tiebreak confirmed. Found by code reading.
- **Claims:** `S-chain-home-open-items`

### ~~XC-25 · low · Home's Open items section is turned on for two hardcoded people only, but its data loads for everyone~~

**Status 2026-09-23:** Fixed on main.

**Fixed 2026-09-17 (fix/shell-dashboards-exports).**
- Product decision (owner may override): Open items is back on 9b5722e's role gate, so every tenant's owners and dispatchers see it. The two user ids, which matched 0 of 26 production accounts, are gone from src and e2e, and nobody else runs its reads.
- Its figures are now database counts in workflow_pipeline_summary's buckets, not the lengths of capped or date-windowed lists: draft + sent + viewed quotes and their total (a narrow paged read), scheduled + in_progress and complete jobs not in the trash (head counts), and sent + partial invoices excluding voided and written-off. In My Pool Company the old rules would have printed 20 quotes / $61.1k, 64 active and 41 to invoice beside a pipeline showing 111 / $353.7k, 99 and 75. The five-row lists are for display only.
- Overdue work orders keep Home's and the Work Orders page's rule, status new past scheduled_date. The held migration 20260917090000 (XC-19, fix/roles-db) moves the pipeline's Overdue to that same rule; until it is applied the pipeline still counts by due_date (141 against 1 in the demo tenant). This departs from the reviewed plan, which would have switched Home to due_date and put it against the XC-19 decision.
- The Revenue > Upcoming drill footer reads the same active and completed figures and is corrected with it.
- Alternative: delete the section and its reads, since it overlaps the pipeline. The spec's soft assertion would then have to accept a hidden section.
- Marker removed.

Open items (new and overdue work orders, pending quotes) appears only for two specific user ids, so no other company's owner ever sees it. Yet every Home load for every user still runs the database reads that only that section uses.

- **Where:** src/pages/HomeDashboard.tsx:564-569 holds PIPELINE_ENABLED_USER_IDS, commented "for now". :970 is the gate. :131-135 and :170-177 are the reads that feed only that section. Commit 9b5722e gated it on isAdmin || isManager, and 630f945 put the ids back without mention. The rerun at HEAD fails spec:1431 and :1435. The tiebreak on S-chain-home-open-items called the gate a deliberate flag, so this needs a product call.
- **Fix:** Gate on isAdmin || isManager or a company setting and delete the id list. Pass the gate into fetchHomeDashboard and its query key so a hidden section skips its reads. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing test.
- **Claims:** `T-roles-shell-dashboards-search-33`
- **Tests:** e2e/roles-shell-dashboards-search.spec.ts > Home by role > the tenant owner gets Open items, or Home stops paying for reads nobody sees (chromium)

### ~~XC-26 · low · If marking the work order Converted fails after a quote is saved, nobody is told~~

**Status 2026-09-23:** Fixed on main.

After saving a quote made from a work order, the app marks the work order Converted without checking whether that worked. If the update fails, the user still sees "Quote saved as draft" and the work order stays open, ready to be converted again. The job form already warns in the same situation.

- **Where:** src/pages/QuoteCreate.tsx:403-405 awaits the work_orders update to 'converted' and discards the result. Compare src/pages/JobCreate.tsx:650-671, which checks it and warns. The rerun at HEAD fails spec:917 (no warning after the stubbed failure). A separate code-reading claim judged a real failure unlikely (valid status value, allowed by RLS), so in practice this mainly matters on network errors.
- **Fix:** Add .select('id') to the update. On an error or zero rows, show a destructive toast like JobCreate's: "Quote saved, but the work order is still open". *(safe)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-chain-conversions-money-16`, `S-wo-convert-to-quote`, `S-chain-wo-to-quote`
- **Tests:** e2e/chain-conversions-money.spec.ts > work order -> quote (desktop) > Convert to Quote carries the link and the property, should not leak the lead's contact lines, and should refuse a second conversion (chromium)

### ~~XC-27 · low · In the iOS app, CSV downloads do nothing~~

**Status 2026-09-23:** Fixed on main.

Download Job Costs CSV and every Reports > Export Report file are saved by clicking a hidden download link, which the iOS app's web view ignores. Nothing is saved and no message appears. The app already has a saveBlob helper that opens the share sheet for exactly this case.

- **Where:** src/pages/JobDetail.tsx:1440-1447 and src/pages/Reports.tsx:783-792 create a blob URL, click an <a download> and revoke the URL immediately, with no native branch. src/lib/save-file.ts:3-8 documents that anchor download is ignored in iOS WKWebView and provides saveBlob. The rerun at HEAD (mobile) fails 'Download Job Costs CSV goes through the share sheet'.
- **Fix:** Replace the anchor code with `saveBlob(new Blob([csv], {type: 'text/csv'}), filename)` in JobDetail downloadCostsCsv, in Reports exportCSV and in the other raw-anchor exporters, and show a toast if it fails. *(safe)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-roles-shell-dashboards-search-37`, `S-rp-job-costs-csv-ios`, `S-jobs-report-export`, `S-quotes-report-export`, `S-invoices-report-export`
- **Tests:** e2e/roles-shell-dashboards-search.spec.ts > iOS shell print and download > Download Job Costs CSV goes through the share sheet, not a bare <a download> (mobile)

### ~~XC-28 · low · In the iOS app, Print / Save PDF on quotes, jobs and invoices does nothing~~

**Status 2026-09-23:** Fixed on main.

On a quote, Print or Save PDF asks for a new window, which the iOS app refuses, and then gives up without a word. On jobs and invoices, Print calls the browser's print function, which the iOS web view ignores. The person taps Print and nothing happens, with no message.

- **Where:** src/pages/QuoteDetail.tsx:558-559: `const printWindow = window.open("", "_blank"); if (!printWindow) return;`. src/pages/JobDetail.tsx:1509-1511 and src/pages/InvoiceDetail.tsx:291 call window.print(). None of them checks for the native app. The rerun at HEAD (mobile) fails spec:1925 and the job and invoice window.print checks. The missing Print item on the phone work order sheet was not upheld as a bug.
- **Fix:** Add one shared print helper. In the native app, build the document as a PDF or HTML blob and hand it to saveBlob or the share sheet, or use a native print plugin. At minimum, show a toast when window.open returns null, and hide the print items in the native app until a working path exists. *(safe)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-roles-shell-dashboards-search-36`, `T-roles-shell-dashboards-search-38`, `S-rp-print-pdf-native`
- **Tests:** e2e/roles-shell-dashboards-search.spec.ts > iOS shell print and download > Print or Save PDF on a quote tells the person something when no print window opens (mobile); e2e/roles-shell-dashboards-search.spec.ts > iOS shell print and download > the phone work order, job and invoice print entries exist and avoid window.print (mobile)

### ~~XC-29 · low · The Reports figure 'Avg days in stage' for Work Order to Quote grows whenever a converted work order is edited later~~

**Status 2026-09-23:** Fixed on main.

**Fixed 2026-09-17 (fix/shell-dashboards-exports).** Reports reads each work order with `quotes(created_at), jobs(created_at)` and times a conversion to the first quote or job made from it (new src/lib/work-order-conversion.ts). QuoteCreate and JobCreate record that link before they flip the order to converted, and nothing else converts one, so no column or migration was needed. Converted orders with nothing linked (46 of 57 in production, all seed data) are left out of the average rather than timed by their last edit; a job older than its order counts as 0 days. The Insights 'Lead conversion time' card shows this same work-order figure under a lead label; the label was not changed. New e2e: report exports > Work Order → Quote times a conversion to the quote it became, which runs the real embed through PostgREST before substituting the body.

Time to conversion is measured as last-updated minus created. Any later change to a converted work order, such as a route-order write or an edit, moves its last-updated time, so the average overstates how long conversion took.

- **Where:** src/pages/Reports.tsx:468-473 computes `differenceInDays(r.updated_at, r.created_at)` for converted work orders, shown at :1135. work_orders has no converted_at column, unlike quotes, which use converted_at at :474-478. The touch_updated_at trigger (baseline_04_work_and_money.sql:319) moves updated_at on every update.
- **Fix:** Take the earliest created_at of the quotes or jobs whose work_order_id points at the order, or add work_orders.converted_at stamped where the status flips to converted, and use it in avgRequestTime. *(safe)*
- **Confidence:** two independent reviewers. Found by code reading.
- **Claims:** `S-wo-reports-export`

### XC-30 · low · The invoice server accepts an invoice for a job that is in the trash

**Status 2026-09-23:** Fixed in code on main. Live once the edge functions listed in the release notes are deployed.

The invoice screen blocks a trashed job, but the invoice function doesn't check. A direct call or a stale tab creates an invoice linked to a deleted job, against the app's own message that a trashed job must be restored before it can be invoiced.

- **Where:** supabase/functions/manage-invoices/index.ts:415-421 inserts `job_id: job_id || null` with no deleted_at check. Only the job-status step at :466-477 filters deleted_at. The rerun at HEAD fails spec:1708 (create returned 200) and :1711. A separate code-reading claim (S-chain-trash-fence-invoice) judged this unreachable in normal use, hence low.
- **Fix:** In create, when job_id is given, read the job scoped to the company: return 404 if it's missing and 409 "Restore this job before invoicing it" if deleted_at is set. Optionally back this with a trigger on invoices. *(needs review)*
- **Confidence:** two independent reviewers. Found by a failing a failing test and code reading.
- **Claims:** `T-chain-conversions-money-21`, `S-chain-job-to-invoice`
- **Tests:** e2e/chain-conversions-money.spec.ts > invoices against job state (desktop) > invoice outcomes: a deleted draft, a void invoice and a trashed job should each leave the job in the right state (chromium)

### XC-31 · critical · A pool's price is stored in dollars but the app reads it as cents, so most pools show, invoice and export 1/100 of their rate

**Status 2026-09-23:** Still open.

The `locations` compat view projects a pool's price as `round(sa.rate_cents / 100.0, 2) as service_cost`, which is dollars, and its triggers write `rate_cents = round(service_cost * 100)`. The app reads and writes `service_cost` as cents everywhere. Production (read-only, 2026-09-17) has 1434 pools with a price; 1350 of them are between 0.01 and 999.99 (tenant b3e9ffcb 1107, 533b743b 231, a76a9451 12) and 84 are 1000 or more. For the 722 pools with an active agreement and invoices, the median invoice amount matches rate_cents read as true cents for 517 and matches a 100x rate for none, in every bucket (below and above 1000, touched before and after the 2026-08-02 compat cutover). So nearly all stored rates are true cents and the view is right to project dollars: the app shows a $150 pool as $1.50 and prefills invoices, forecasts and exports at 1/100. The screens that bill do the same. Payments' Subscribe and Payment link dialogs prefill the monthly price at 1/100 and send it as `price_override`, which manage-invoices bills exactly as entered, so an owner who accepts the prefill sets up a $1.60/month Stripe subscription for a $160 pool. The Recurring form on Invoices prefills 1/100 of the rate, saves it as the config's amount, and generate-recurring-invoices bills that amount every month. With no override, as from the enrollment link on InvoiceCreate, create_subscription and create_subscription_link bill `service_cost` read as cents: 1/100 of the rate, or a non-integer amount Stripe rejects. Rows the app writes itself store rate_cents 100x too large, and they can't be told apart from the rest by value.

Nothing has been billed wrong yet (read-only, 2026-09-17). There are 0 recurring_invoice_configs rows. All 9 customer_subscriptions were created before the 2026-08-02 cutover (the newest on 2026-04-03), and none is under $10 (the smallest is $90.00). Of the 342 invoices created since 2026-08-02, none is under $10 and none is within a cent of 1/100 of its pool's active rate (232 of them have one). A Payment link that was generated but never completed leaves no row, but its Stripe Checkout session expires after 24 hours. So the cleanup is limited to the rate_cents rows the app wrote.

- **Where:** supabase/migrations/20260802195011_baseline_08_locations_compat.sql:78 and 20260802150000_baseline_10_compat_views.sql:86 (the view and its triggers).
  - Screens that bill: src/pages/Payments.tsx:1625 and :1633 (the Subscribe price prefill and its location label) and :1701 and :1709 (the Payment link price prefill and label). handleCreateSubscription (:441-443) and handleGenerateLink (:471-473) send that price as `price_override`, and supabase/functions/manage-invoices/index.ts bills it as entered: create_subscription at :2531-2535 and create_subscription_link at :2687-2691. Both fall back to `amountCents = location.service_cost` when there is no override, and both write the override back to `service_cost` at :2541-2542 and :2697-2698, which stores rate_cents 100x. src/pages/InvoiceCreate.tsx:667-686 (generateSubscriptionInvite, the enrollment link) sends no override, so it takes that fallback. src/pages/Invoices.tsx:688-690 prefills the Recurring amount, handleSaveRecurring (:447-461) saves it to recurring_invoice_configs.amount, and supabase/functions/generate-recurring-invoices/index.ts:157 (`const amount = cfg.amount`) bills it every month. src/pages/Invoices.tsx:660 links the uninvoiced list to `/invoices/new?amount=<service_cost>`, which src/pages/InvoiceCreate.tsx:64 and :519-534 read as cents and prefill as the line amount.
  - Other readers and writers that treat it as cents: src/pages/CustomerDetail.tsx:458, 484, 1043, 1340, 1378, 1425, 2301; src/pages/LocationDetail.tsx:400, 953, 1375; src/pages/AddCustomer.tsx:275; src/pages/InvoiceCreate.tsx:515, 668; src/pages/Invoices.tsx:289, 657; src/pages/HomeDashboard.tsx:394, 594; src/components/reports/MonthlyForecastTab.tsx:73; src/lib/route-changes.ts:112 (the Growth and Churn fee); src/components/admin/AdminImportExport.tsx:605, 703, 729 and src/pages/ImportData.tsx:354, 554, 580; src/lib/property-write.ts:168-172 serviceCostToRateCents. supabase/functions/generate-recurring-invoices/index.ts:110 only selects `service_cost` along with the location and does not bill from it.
- **Fix:** The owner picks one unit. Recommended: read `service_cost` as dollars at every reader, converting with `Math.round(x * 100)`, and drop the extra x100 at every writer (property-write, CustomerDetail, LocationDetail, AddCustomer, the imports, manage-invoices price_override), through one tested conversion helper. The alternative is to project cents from the view and fix the triggers. Either way it needs a held data migration for the rows the app wrote since 2026-08-02, found from audit or created_by data rather than by value, and a check of any subscription or invoice created from `service_cost`. Until that ships, a stopgap has to cover every screen that bills, not only create_subscription with no override. Stop prefilling the Subscribe, Payment link, Recurring and Invoices `amount=` prices from `service_cost`, so the owner types the price. Make create_subscription and create_subscription_link refuse to fall back to `service_cost` and stop writing `price_override` back to it; InvoiceCreate's enrollment link then needs a typed price or has to be hidden. Without that stopgap, the owner must not use Subscribe, Payment link, the enrollment link, Recurring, or the uninvoiced list's Create invoice until XC-31 ships. *(needs review)*
- **Confidence:** code reading plus read-only production queries; no failing test yet.
- **Claims:** `S-review-service-cost-units`

### ~~XC-32 · high · After signing out, the next person to sign in on the same device is shown the previous person's cached lists, even from another company~~

**Status 2026-09-23:** Fixed on main.

**Fixed 2026-09-17 (fix/shell-dashboards-exports).** AuthProvider now clears the React Query cache when an auth event names someone other than the person the cache was filled for, or nobody: a sign-out, or someone else signing in with no sign-out in between. It does this on the auth event rather than only in signOut(), because ForcePasswordChange and a revoked refresh token sign out without going through it. A token refresh for the same person, and a refresh that fails out of signal, keep the cache. Search's user-scoped query keys (XC-13) stay as a second fence. New unit test src/hooks/__tests__/useAuth.cache-handover.test.tsx; no e2e, since proving it end to end needs a second company's sign-in in the same tab.

The app keeps one query cache for the life of the tab (data fresh for 5 minutes, kept for 15), and signing in does not reload the page. Sign-out wiped the offline caches, the outboxes and the cached role and company, but never the query cache, and most lists key their cache by what they show rather than by who is looking. On a shared tablet or office PC, company A's owner signs out, a user of company B signs in within a couple of minutes in the same tab, and /customers renders A's whole client list from cache with no refetch, because the data is still fresh. Any page with a static key does the same until its data goes stale. High rather than critical: it is a cross-tenant exposure, but it needs the same browser tab on a shared device within the stale window.

- **Where:** src/lib/query-client.ts (the singleton cache, staleTime 5 min, gcTime 15 min). src/App.tsx:600-610 mounts one QueryClientProvider above AuthProvider. src/hooks/useAuth.tsx: signOut (246-302 before the fix) never cleared it, and the onAuthStateChange handler (199-211) only set state. src/pages/Auth.tsx signs in with signInWithPassword and no reload. src/components/ForcePasswordChange.tsx:130 calls supabase.auth.signOut() directly. src/pages/Customers.tsx:299 and :306 key the client list `["customers-with-locations", "records" | "properties"]` with staleTime 2 min.
- **Fix:** Clear the query cache in AuthProvider's auth handler when the user id changes from a known person to someone else or nobody. *(safe)*
- **Confidence:** code reading.
- **Claims:** `S-review-query-cache-signout`

## Contested claims with no bug entry

- `T-quote-builder-0`: the quote list's Status filter has no Archived option, and the Sent
  and Converted summary cards look pressable but do nothing. Reviewers split; the code-reading
  claims on the same points were refuted. At most a usability issue.
- `T-quote-builder-6`: removing the contract section. Reviewers split on whether the
  form must offer a way to add a contract back; the test carries an "Unconfirmed bug" marker.
- `T-quote-delivery-deposits-portal-27`: whether a deposit may be taken on a declined quote
  is a product decision. The test fails today on QT-01 regardless; judge it once QT-01 is fixed.

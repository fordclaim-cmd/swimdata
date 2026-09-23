/**
 * What to tell the office after manage-invoices' sync, in words that match what
 * the sync actually did (IP-39).
 *
 * Sync Status used to toast "Status synced" whatever the function answered. An
 * invoice with no Stripe link has nothing to sync, and the function reads and
 * writes nothing for it; a Stripe-linked sync can take Stripe's amounts and still
 * leave the status alone, and says why in `message`.
 *
 * Every sync that reached Stripe answers with `status_synced`. The function
 * before this change answered an unlinked invoice with neither `synced` nor
 * `status_synced`, so a missing `status_synced` is read as nothing synced too.
 */
export interface SyncResult {
  status?: string;
  synced?: boolean;
  status_synced?: boolean;
  message?: string;
}

const NOT_LINKED = "This invoice is not linked to Stripe, so there is nothing to sync.";

export function syncResultToast(res: SyncResult | null | undefined): { title: string; description?: string } {
  if (!res || res.synced === false || res.status_synced === undefined) {
    return { title: "Nothing to sync", description: res?.message ?? NOT_LINKED };
  }
  if (res.status_synced === false) {
    return { title: "Synced with Stripe", description: res.message };
  }
  return { title: "Status synced" };
}

#!/usr/bin/env node
// Weeabo Mailbox sync: reads business@weeabo.ai from Hostinger IMAP read-only
// (BODY.PEEK, nothing marked read) and POSTs batches to the dashboard.
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";

const IMAP_HOST = "imap.hostinger.com";
const IMAP_PORT = 993;
const IMAP_USER = "business@weeabo.ai";
const IMAP_PASS = process.env.HOSTINGER_IMAP_PASSWORD;
const SYNC_TOKEN = process.env.MAILBOX_SYNC_TOKEN;
const DASHBOARD_URL = (process.env.DASHBOARD_URL ?? "").replace(/\/$/, "");
const BATCH_SIZE = 50;

function fail(msg) { console.error(`[sync] ✗ ${msg}`); process.exit(1); }
if (!IMAP_PASS) fail("HOSTINGER_IMAP_PASSWORD is not set");
if (!SYNC_TOKEN) fail("MAILBOX_SYNC_TOKEN is not set");
if (!DASHBOARD_URL) fail("DASHBOARD_URL is not set");

async function getLastUid() {
  const res = await fetch(`${DASHBOARD_URL}/api/mailbox-sync/last-uid`, {
    headers: { Authorization: `Bearer ${SYNC_TOKEN}` },
  });
  if (!res.ok) fail(`GET last-uid failed: ${res.status} ${await res.text().catch(() => "")}`);
  const data = await res.json();
  return data.lastUid ?? 0;
}

async function pushBatch(messages) {
  const res = await fetch(`${DASHBOARD_URL}/api/mailbox-sync`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${SYNC_TOKEN}` },
    body: JSON.stringify(messages),
  });
  if (!res.ok) fail(`POST sync failed: ${res.status} ${await res.text().catch(() => "")}`);
  return res.json();
}

async function main() {
  const client = new ImapFlow({
    host: IMAP_HOST, port: IMAP_PORT, secure: true,
    auth: { user: IMAP_USER, pass: IMAP_PASS }, logger: false,
  });
  await client.connect();
  console.log("[sync] connected to IMAP");
  const lock = await client.getMailboxLock("INBOX", { readOnly: true });
  try {
    const lastUid = await getLastUid();
    console.log(`[sync] last synced uid: ${lastUid}`);
    const range = lastUid > 0 ? `${lastUid + 1}:*` : "1:*";
    let batch = [];
    let total = 0;
    for await (const msg of client.fetch(range, { uid: true, source: true }, { uid: true })) {
      if (Number(msg.uid) <= lastUid) continue; // "N:*" always returns the newest message
      const parsed = await simpleParser(msg.source);
      const fromVal = parsed.from?.value?.[0];
      batch.push({
        uid: Number(msg.uid),
        message_id: parsed.messageId ?? null,
        from_name: fromVal?.name ?? null,
        from_email: fromVal?.address ?? null,
        to: parsed.to?.text ?? null,
        subject: parsed.subject ?? "",
        date: parsed.date ? parsed.date.toISOString() : null,
        snippet: (parsed.text ?? "").slice(0, 200),
        body_text: parsed.text ?? null,
        body_html: parsed.html || null,
        has_attachments: (parsed.attachments?.length ?? 0) > 0,
      });
      if (batch.length >= BATCH_SIZE) {
        const r = await pushBatch(batch); total += batch.length; batch = [];
        console.log(`[sync] upserted ${r.upserted ?? "?"}`);
      }
    }
    if (batch.length) { const r = await pushBatch(batch); total += batch.length; console.log(`[sync] upserted ${r.upserted ?? "?"}`); }
    console.log(total ? `[sync] done ✓ ${total} message(s)` : "[sync] up to date");
  } finally {
    lock.release();
  }
  await client.logout();
}

main().catch((err) => fail(err instanceof Error ? err.message : String(err)));

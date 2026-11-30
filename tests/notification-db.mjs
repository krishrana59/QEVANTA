import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
export function notificationTests({
  request,
  db,
  shop,
  owner,
  person,
  join,
  act,
  serve,
}) {
  const configure = (id, channels = ["whatsapp"], actor = owner) =>
    request(
      actor,
      "select public.configure_notifications($1,$2,10,2,15,'standard')",
      [id, channels],
    );
  const consent = (u, id, channels = ["whatsapp"], travel = null, method = "otp") =>
    request(
      u,
      "select public.save_notification_preferences($1,$2,$3,null)",
      [id, channels, travel],
      method,
    );
  const rows = async (id) =>
    (
      await db().query(
        "select * from queue_private.notify_deliveries where business_id=$1 order by created_at,id",
        [id],
      )
    ).rows;
  const scan = async (id) => {
    await db().query(
      "update queue_private.notify_settings set last_scan=null where business_id=$1",
      [id],
    );
    await db().query("select public.scan_notifications()");
  };
  const claimAll = async () =>
    (await db().query("select * from public.claim_notifications(50)")).rows;
  const prepare = async (l) =>
    (
      await db().query("select public.prepare_notification($1,$2) v", [
        l.job,
        l.claim,
      ])
    ).rows[0].v;
  const finish = (l, outcome, ref = null) =>
    db().query("select public.finish_notification($1,$2,$3,$4,null,0)", [
      l.job,
      l.claim,
      outcome,
      ref,
    ]);
  const receipt = (id, state) =>
    db().query(
      "select public.notification_receipt($1,'whatsapp','SM-notice',$2,null)",
      [id, state],
    );
  test("verified channel consent, opt-out evidence, isolation and worker-only access", async () => {
    const s = await shop(),
      other = await shop(),
      u = await person(),
      stranger = await person();
    await assert.rejects(configure(s.id, ["sms"]), /whatsapp_settings_only/);
    await configure(s.id, ["whatsapp"]);
    await assert.rejects(consent(u, s.id, ["sms"]), /whatsapp_consent_only/);
    await configure(other.id);
    await assert.rejects(consent(u, s.id, ["whatsapp"], null, "password"), /Verify/);
    await assert.rejects(configure(s.id, ["whatsapp"], stranger), /owner/);
    await consent(u, s.id);
    await join(s, u);
    await join(other, u);
    assert.deepEqual(
      (await rows(s.id)).map((r) => r.channel),
      ["whatsapp"],
    );
    assert.equal((await rows(other.id)).length, 0);
    const view = (actor, b, ownerView) =>
      request(actor, "select public.notification_dashboard($1,$2) value", [
        b,
        ownerView,
      ]);
    assert.equal((await view(stranger, s.id, false)).history.length, 0);
    assert.equal((await view(owner, s.id, true)).history.length, 1);
    assert.ok(
      !JSON.stringify(await view(owner, s.id, true)).includes('"phone"'),
    );
    await assert.rejects(view(stranger, s.id, true), /owner/);
    await assert.rejects(
      request(stranger, "select public.claim_notifications(5)"),
      /permission denied/,
    );
    await assert.rejects(
      request(u, "select phone from queue_private.notify_contacts"),
      /permission denied/,
    );
    const pending = (await rows(s.id))[0];
    const lease = (await claimAll()).find((l) => l.job === pending.id);
    await consent(u, s.id, []);
    assert.equal(await prepare(lease), null);
    assert.equal((await rows(s.id))[0].status, "suppressed");
    assert.deepEqual(
      (
        await db().query(
          "select enabled from queue_private.notify_consent_history where business_id=$1 order by id",
          [s.id],
        )
      ).rows.map((r) => r.enabled),
      [true, false],
    );
  });
  test("ETA changes defer and reactivate one reminder; cancellation, pause, skip and rapid calls invalidate stale work", async () => {
    const s = await shop(),
      first = await person(),
      next = await person();
    await configure(s.id);
    await consent(next, s.id, ["whatsapp"], 15);
    const lead = await join(s, first),
      t = await join(s, next);
    await scan(s.id);
    await scan(s.id);
    const events = await rows(s.id),
      reminder = events.find((r) => r.event_type === "arrival_reminder");
    assert.ok(reminder);
    assert.equal(
      events.filter((r) => r.event_type === "arrival_reminder").length,
      1,
    );
    let leases = await claimAll();
    let l = leases.find((x) => x.job === reminder.id);
    // An operation extends the projected wait between the periodic sweep and dispatch.
    await db().query("update public.queue_tokens set minutes=50 where id=$1", [
      lead,
    ]);
    assert.equal(await prepare(l), null);
    assert.equal(
      (await rows(s.id)).find((r) => r.id === reminder.id).status,
      "pending",
    );
    await scan(s.id);
    assert.ok((await rows(s.id)).some((r) => r.event_type === "queue_delayed"));
    await act(s, first, lead, "cancel");
    await db().query(
      "update queue_private.notify_deliveries set scheduled_at=now() where id=$1",
      [reminder.id],
    );
    leases = await claimAll();
    l = leases.find((x) => x.job === reminder.id);
    assert.equal((await prepare(l)).event, "arrival_reminder");
    await finish(l, "sandbox");
    await scan(s.id);
    assert.equal(
      (await rows(s.id)).filter((r) => r.event_type === "arrival_reminder")
        .length,
      1,
    );
    await request(owner, "select public.set_queue_state($1,'paused','open')", [
      s.id,
    ]);
    assert.ok((await rows(s.id)).some((r) => r.event_type === "queue_paused"));
    await request(owner, "select public.set_queue_state($1,'open','paused')", [
      s.id,
    ]);
    const called = (await rows(s.id)).find(
      (r) => r.event_type === "token_called",
    );
    l = (await claimAll()).find((x) => x.job === called.id);
    await serve(s, "skip", t);
    assert.equal(await prepare(l), null);
    assert.ok((await rows(s.id)).some((r) => r.event_type === "token_skipped"));
    const newToken = await join(s, next);
    await scan(s.id);
    const reminder2 = (await rows(s.id)).find(
      (r) => r.token_id === newToken && r.event_type === "arrival_reminder",
    );
    l = (await claimAll()).find((x) => x.job === reminder2.id);
    await act(s, next, newToken, "cancel");
    assert.equal(await prepare(l), null);
  });
  test("concurrent claims, bounded retry, lease expiry, duplicate and early callbacks", async () => {
    const s = await shop(),
      u = await person();
    await configure(s.id);
    await consent(u, s.id);
    await join(s, u);
    const id = (await rows(s.id))[0].id;
    const leases = (await Promise.all([claimAll(), claimAll()]))
      .flat()
      .filter((x) => x.job === id);
    assert.equal(leases.length, 1);
    const l = leases[0];
    await prepare(l);
    await finish(l, "retry");
    let rec = (await rows(s.id))[0];
    assert.equal(rec.status, "retry");
    assert.ok(rec.scheduled_at > rec.created_at);
    await db().query(
      "update queue_private.notify_deliveries set scheduled_at=now() where id=$1",
      [id],
    );
    const again = (await claimAll()).find((x) => x.job === id);
    await prepare(again);
    await receipt(id, "delivered");
    await receipt(id, "sent");
    await finish(again, "accepted", "SM-notice");
    await receipt(id, "delivered");
    rec = (await rows(s.id))[0];
    assert.equal(rec.status, "delivered");
    assert.ok(rec.sent_at && rec.delivered_at);
    assert.equal(rec.attempts, 2);
    const u2 = await person();
    await consent(u2, s.id);
    await join(s, u2);
    const newer = (await rows(s.id)).find((r) => r.id !== id);
    const lost = (await claimAll()).find((x) => x.job === newer.id);
    await prepare(lost);
    await db().query(
      "update queue_private.notify_deliveries set locked_at=now()-interval '3 minutes' where id=$1",
      [newer.id],
    );
    await scan(s.id);
    assert.equal(
      (await rows(s.id)).find((r) => r.id === newer.id).status,
      "dead_letter",
    );
  });
  test("six transient rejections exhaust the retry budget", async () => {
    const s = await shop(),
      u = await person();
    await configure(s.id);
    await consent(u, s.id);
    await join(s, u);
    const id = (await rows(s.id))[0].id;
    for (let attempt = 1; attempt <= 6; attempt++) {
      await db().query(
        "update queue_private.notify_deliveries set scheduled_at=now() where id=$1",
        [id],
      );
      const lease = (await claimAll()).find((x) => x.job === id);
      await prepare(lease);
      await finish(lease, "retry");
      const row = (await rows(s.id))[0];
      assert.equal(row.attempts, attempt);
      assert.equal(row.status, attempt === 6 ? "dead_letter" : "retry");
    }
    assert.ok(!(await claimAll()).some((x) => x.job === id));
  });
  test("order events require consent and actual status changes; signed STOP replays are harmless", async () => {
    const s = await shop(),
      u = await person();
    await configure(s.id);
    await consent(u, s.id);
    const phone =
      "+" +
      (await db().query("select phone from auth.users where id=$1", [u]))
        .rows[0].phone;
    const id = await request(
      owner,
      "select public.create_service_order($1,$2,$3) value",
      [
        s.id,
        randomUUID(),
        {
          phone,
          name: "A",
          category: "Appliance Repair",
          description: "Gas stove",
          date: "2020-01-01",
          estimate: 0,
          advance: 0,
        },
      ],
    );
    const claimConfirmation = (recipient) => db().query(
      "select * from public.claim_whatsapp_confirmation($1,$2)", [id, recipient]);
    assert.equal((await claimConfirmation("+12025550000")).rowCount, 0);
    const testLease = (await claimConfirmation(phone)).rows[0];
    assert.equal((await prepare(testLease)).channel, "whatsapp");
    await finish(testLease, "sandbox");
    assert.equal((await claimConfirmation(phone)).rowCount, 0);
    await scan(s.id);
    let events = (await rows(s.id)).map((r) => r.event_type);
    assert.ok(
      events.includes("order_created") &&
        events.includes("order_delayed") &&
        !events.includes("order_ready"),
    );
    for (let revision = 1; revision <= 6; revision++)
      await request(
        owner,
        "select public.change_service_order($1,$2,$3,$4,'next','{}')",
        [s.id, id, randomUUID(), revision],
      );
    events = (await rows(s.id)).map((r) => r.event_type);
    for (const kind of [
      "repair_started",
      "repair_completed",
      "order_ready",
      "order_completed",
    ])
      assert.equal(events.filter((e) => e === kind).length, 1);
    const stop = () =>
      db().query("select public.notification_stop('STOP-id','whatsapp',$1)", [
        phone,
      ]);
    await stop();
    await consent(u, s.id);
    await stop();
    const dashboard = await request(
      u,
      "select public.notification_dashboard($1,false) value",
      [s.id],
    );
    assert.deepEqual(dashboard.consent, ["whatsapp"]);
  });
}

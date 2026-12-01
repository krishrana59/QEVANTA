import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
export function orderTests({
  request,
  shop,
  owner,
  guest,
  outsider,
  person,
  db,
}) {
  const create = (s, p, key = randomUUID(), actor = owner) =>
    request(actor, "select public.create_service_order($1,$2,$3) value", [
      s,
      key,
      p,
    ]);
  const read = (actor, s, id) =>
    request(actor, "select public.service_order_detail($1,$2) value", [s, id]);
  const change = (
    s,
    id,
    rev,
    action,
    data = {},
    key = randomUUID(),
    actor = owner,
  ) =>
    request(
      actor,
      "select public.change_service_order($1,$2,$3,$4,$5,$6) value",
      [s, id, key, rev, action, data],
    );
  const list = (
    actor,
    s,
    search = "",
    bucket = "all",
    stage = "",
    date = null,
    method = "otp",
  ) =>
    request(
      actor,
      "select public.list_service_orders($1,$2,$3,$4,$5,$6) value",
      [s, search, bucket, stage, date, 0],
      method,
    );
  async function fields(user = guest) {
    const phone = (
      await db().query("select phone from auth.users where id=$1", [user])
    ).rows[0].phone;
    return {
      phone: "+" + phone,
      name: "Mira Rao",
      category: "Boutique & Tailoring",
      description: "Adjust sleeve length",
      date: "2090-05-01",
      time: "14:30",
      estimate: 150050,
      advance: 25010,
      items: [{ label: "Garment", detail: "Jacket" }],
      internal_note: "Staff only",
      customer_note: "Bring receipt",
    };
  }
  const events = async (id) =>
    (
      await db().query(
        "select event_type,state from queue_private.order_notification_outbox where order_id=$1 order by id",
        [id],
      )
    ).rows;
  test("order migration consolidates both legacy classifications and retains their queues", async () => {
    const rows = (
      await db().query(
        "select b.category,s.category orders from public.businesses b join public.queues q on q.business_id=b.id join queue_private.order_settings s on s.business_id=b.id where b.name like 'Legacy %' order by b.category",
      )
    ).rows;
    assert.deepEqual(rows, [
      { category: "Boutique & Tailoring", orders: "Boutique & Tailoring" },
      { category: "Boutique & Tailoring", orders: "Boutique & Tailoring" },
    ]);
  });
  test("manual UPI claims require bank verification and serialize partial collections per business", async () => {
    const shopId = (await shop()).id,
      otherShop = (await shop()).id;
    const order = await create(shopId, await fields()),
      key = randomUUID();
    const qr =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aF9sAAAAASUVORK5CYII=";
    const save = (actor, image) =>
      request(actor, "select public.save_upi_qr($1,$2)", [shopId, image]);
    const report = (actor, k, amount, ref) =>
      request(actor, "select public.report_upi_payment($1,$2,$3,$4)", [
        order,
        k,
        amount,
        ref,
      ]);
    const review = (actor, shop, k, ok) =>
      request(actor, "select public.review_upi_payment($1,$2,$3)", [
        shop,
        k,
        ok,
      ]);
    const ledger = (actor, own = false) =>
      request(actor, "select public.order_payments($1,$2) value", [order, own]);
    const revenue = () =>
      request(owner, "select public.upi_dashboard($1) value", [shopId]);
    await assert.rejects(save(guest, qr));
    await assert.rejects(save(owner, "aGVsbG8="));
    await save(owner, qr);
    assert.equal((await ledger(guest)).qr, qr);
    await assert.rejects(ledger(outsider));
    await assert.rejects(ledger(guest, true));
    await assert.rejects(report(outsider, key, 50000, "UTR1"));
    await Promise.all([
      report(guest, key, 50000, "UTR1"),
      report(guest, key, 50000, "UTR1"),
    ]);
    assert.equal((await ledger(guest)).balance, 125040);
    assert.equal((await revenue()).today, 25010);
    await assert.rejects(review(guest, shopId, key, true));
    await assert.rejects(review(owner, otherShop, key, true));
    await Promise.all([
      review(owner, shopId, key, true),
      review(owner, shopId, key, true),
    ]);
    assert.equal((await read(guest, null, order)).balance_paise, 75040);
    assert.equal((await ledger(owner, true)).history[0].verifier, owner);
    assert.equal((await ledger(guest)).history[0].verifier, null);
    const duplicate = randomUUID();
    await report(guest, duplicate, 100, "utr1");
    await assert.rejects(review(owner, shopId, duplicate, true));
    await review(owner, shopId, duplicate, false);
    await assert.rejects(report(guest, randomUUID(), 75041, null));
    const final = randomUUID();
    await report(guest, final, 75040, null);
    await review(owner, shopId, final, true);
    const summary = await revenue();
    assert.deepEqual(
      [summary.today, summary.month, summary.total],
      [150050, 150050, 150050],
    );
    assert.equal(summary.pending.length, 0);
    assert.equal((await ledger(guest)).balance, 0);
  });
  test("atomic creation, exact balances, multiple orders, safe retries and input rollback", async () => {
    const s = (await shop()).id,
      p = await fields(),
      key = randomUUID();
    const [id, retry] = await Promise.all([
      create(s, p, key),
      create(s, p, key),
    ]);
    assert.equal(id, retry);
    await assert.rejects(
      create(s, { ...p, name: "Different" }, key),
      /already used/,
    );
    const v = await read(owner, s, id);
    assert.equal(v.balance_paise, 125040);
    assert.equal(v.items[0].detail, "Jacket");
    assert.equal(v.status, "Order Received");
    assert.ok(v.steps[0].at);
    assert.deepEqual(await events(id), [
      { event_type: "order_created", state: "pending" },
    ]);
    for (const patch of [
      { advance: 200000 },
      { estimate: -1 },
      { phone: "123" },
      { description: " " },
      { items: [{ label: "", detail: "x" }] },
    ])
      await assert.rejects(create(s, { ...p, ...patch }));
    const second = await create(s, p);
    assert.notEqual(second, id);
    for (const q of ["mira", p.phone, "SO-" + v.order_no, id])
      assert.ok((await list(owner, s, q)).orders.some((o) => o.id === id));
    assert.equal((await list(owner, s)).total, 2);
  });
  test("immutable workflow versions, forward transitions, ready/completion history and deduplicated outbox", async () => {
    const s = (await shop()).id,
      p = await fields(),
      id = await create(s, p);
    const custom = ["Accepted", "Assembly", "Pickup desk", "Handed over"];
    await request(owner, "select public.save_order_workflow($1,$2,$3)", [
      s,
      p.category,
      custom,
    ]);
    const later = await create(s, p);
    assert.deepEqual(
      (await read(owner, s, later)).steps.map((st) => st.label),
      custom,
    );
    await change(s, id, 1, "next");
    assert.equal((await read(owner, s, id)).status, "Cutting");
    const key = randomUUID();
    await Promise.all([
      change(s, id, 2, "ready", {}, key),
      change(s, id, 2, "ready", {}, key),
    ]);
    await assert.rejects(change(s, id, 2, "next"), /changed/);
    await change(s, id, 3, "next");
    const v = await read(owner, s, id);
    assert.equal(v.status, "Collected");
    assert.ok(v.completed_at);
    assert.deepEqual(
      v.steps.filter((t) => t.at).map((t) => t.label),
      ["Order Received", "Cutting", "Ready for Pickup", "Collected"],
    );
    assert.deepEqual(
      (await events(id)).map((e) => e.event_type),
      ["order_created", "order_ready", "order_completed"],
    );
    assert.equal((await list(owner, s, "", "completed")).total, 1);
  });
  test("overdue sweep and promise revisions preserve history without completing orders", async () => {
    const s = (await shop()).id,
      p = await fields(),
      id = await create(s, { ...p, date: "2020-01-02", time: null });
    await db().query("select queue_private.enqueue_due_order_delays()");
    await db().query("select queue_private.enqueue_due_order_delays()");
    assert.equal(
      (await list(owner, s, "", "overdue", "", "2020-01-02")).total,
      1,
    );
    const key = randomUUID();
    for (let i = 0; i < 2; i++)
      await change(s, id, 1, "promise", { date: p.date, time: null }, key);
    const v = await read(owner, s, id);
    assert.equal(v.overdue, false);
    assert.equal(v.completed_at, null);
    assert.equal(v.promises.length, 2);
    assert.equal(v.promises[0].date, "2020-01-02");
    assert.deepEqual(
      (await events(id)).map((e) => e.event_type),
      [
        "order_created",
        "order_delayed",
        "expected_completion_changed",
        "order_delayed",
      ],
    );
  });
  test("customer OTP access spans shops; private notes, phones and owner commands are isolated", async () => {
    const a = (await shop()).id,
      b = (await shop()).id,
      p = await fields(),
      id = await create(a, p),
      id2 = await create(b, p);
    const mine = await list(guest, null);
    assert.ok([id, id2].every((k) => mine.orders.some((o) => o.id === k)));
    await change(a, id, 1, "note", {
      visibility: "customer",
      body: "Fitting complete",
    });
    await change(a, id, 2, "note", {
      visibility: "internal",
      body: "Private adjustment",
    });
    const v = await read(guest, null, id);
    assert.equal(v.phone, null);
    assert.deepEqual(
      v.notes.map((n) => n.body),
      ["Bring receipt", "Fitting complete"],
    );
    assert.equal((await read(owner, a, id)).notes.length, 4);
    assert.ok(!(await list(outsider, null)).orders.some((o) => o.id === id));
    for (const [actor, scope] of [
      [outsider, null],
      [outsider, a],
      [owner, b],
      [null, null],
    ])
      await assert.rejects(read(actor, scope, id));
    await assert.rejects(
      list(guest, null, "", "all", "", null, "password"),
      /Verify/,
    );
    await assert.rejects(list(await person(undefined, false), null), /Verify/);
    await assert.rejects(
      change(a, id, 3, "next", {}, randomUUID(), guest),
      /owner/,
    );
    await assert.rejects(
      request(
        outsider,
        "select customer_phone from queue_private.service_orders",
      ),
      /permission denied/,
    );
  });
  test("order-only shop registration has its own workflows, contact and pickup instructions", async () => {
    await db().query("update auth.users set email=$1,email_confirmed_at=now() where id=$2",["repair@example.test",outsider]);
    const key = randomUUID();
    const register = () =>
      request(
        outsider,
        "select public.onboard_business($1,jsonb_build_object('name','Fix House','address','Market','owner_name','Test Owner','contact','9999999999','category','Appliance Repair','service','Haircut','minutes','20','opens','00:00','closes','00:00','zone','UTC')) value",
        [key],
      );
    const id = await register();
    assert.equal(await register(), id);
    await assert.rejects(
      request(
        outsider,
        "select public.register_queue_business('Invalid','Market',null,'Service',10,1)",
      ),
      /permission denied/,
    );
    await request(
      outsider,
      "select public.configure_order_business($1,'Appliance Repair','+91 5555','Counter B','Asia/Kolkata')",
      [id],
    );
    const work = await request(
      outsider,
      "select public.order_workspaces() value",
    );
    assert.equal(
      work.find((s) => s.business_id === id).workflows["Appliance Repair"][0],
      "Service Request Received",
    );
    const order = await create(
      id,
      {
        ...(await fields()),
        category: "Appliance Repair",
        description: "Repair gas stove",
      },
      randomUUID(),
      outsider,
    );
    assert.equal((await read(guest, null, order)).pickup, "Counter B");
    assert.ok(
      (await request(null, "select public.queue_directory() value")).some(
        (b) => b.id === id,
      ),
    );
  });
  test("concurrent edits cannot skip stages or emit a second ready event", async () => {
    const s = (await shop()).id;
    const id = await create(s, await fields());
    const results = await Promise.allSettled([
      change(s, id, 1, "ready"),
      change(s, id, 1, "ready"),
    ]);
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal(
      (await events(id)).filter((e) => e.event_type === "order_ready").length,
      1,
    );
    assert.equal((await read(owner, s, id)).revision, 2);
    await assert.rejects(
      db().query(
        "update queue_private.order_notification_outbox set state='sent' where order_id=$1",
        [id],
      ),
      /check constraint/,
    );
    assert.ok((await events(id)).every((e) => e.state === "pending"));
  });
  test("date-only promises use the end of the local day and retain their original timezone", async () => {
    const s = (await shop()).id;
    await request(
      owner,
      "select public.configure_order_business($1,'Other Service Businesses','Reception','Main door','America/New_York')",
      [s],
    );
    const id = await create(s, {
      ...(await fields()),
      date: "2030-07-01",
      time: null,
    });
    const deadline = async () =>
      (
        await db().query(
          "select due_at from queue_private.service_orders where id=$1",
          [id],
        )
      ).rows[0].due_at.toISOString();
    assert.equal(await deadline(), "2030-07-02T04:00:00.000Z");
    await request(
      owner,
      "select public.configure_order_business($1,'Other Service Businesses','Reception','Main door','UTC')",
      [s],
    );
    await change(s, id, 1, "promise", { date: "2030-07-02", time: "10:30" });
    assert.equal(await deadline(), "2030-07-02T14:30:00.000Z");
    assert.equal((await read(owner, s, id)).promises.length, 2);
  });
}

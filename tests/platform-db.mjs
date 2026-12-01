import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { analytics, overview, profile, summary } from "../src/lib/platform.ts";
export function platformTests({
  db,
  request,
  shop,
  owner,
  guest,
  person,
  join,
  act,
  serve,
}) {
  const call = (actor, sql, args = []) =>
    request(actor, "select public." + sql + " value", args);
  const plan = (s, p) => call(owner, "change_test_plan($1,$2)", [s, p]);
  const enrollment = {
    name: "Thread Studio",
    area: "Market",
    category: "Boutique & Tailoring",
    description: "Alterations and fittings",
    address: "7 Market Rd",
    contact: "9999999999",
    owner_name: "Anita",
    zone: "Asia/Kolkata",

  };
  async function invite(s, u, role) {
    const phone = (
      await db().query("select phone from auth.users where id=$1", [u])
    ).rows[0].phone;
    return call(owner, "invite_staff($1,$2,$3)", [s, "+" + phone, role]);
  }
  test("email-only owner registers with a public contact number and gains no phone identity", async () => {
    const id = randomUUID(), contact = "+91 98765 43210";
    await db().query("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [id,"email-only@example.test"]);
    const business = await call(id,"onboard_business($1,$2)",[randomUUID(),{...enrollment,contact}]);
    assert.equal((await call(null,"public_business($1)",[business])).contact,contact);
    assert.equal((await call(id,"tenant_summary($1)",[business])).role,"owner");
    await assert.rejects(call(guest,"tenant_summary($1)",[business]),/access/);
    assert.deepEqual((await db().query("select phone,phone_confirmed_at from auth.users where id=$1",[id])).rows[0],
      {phone:null,phone_confirmed_at:null});
  });
  test("onboarding is atomic and repeatable, public profile is scoped, old subscriptions are backfilled", async () => {
    const key = randomUUID(),
      register = () =>
        call(owner, "onboard_business($1,$2)", [key, enrollment]);
    const [id, replay] = await Promise.all([register(), register()]);
    assert.equal(id, replay);
    const info = profile.parse(await call(null, "public_business($1)", [id]));
    assert.equal(info.category, enrollment.category);
    assert.equal(info.queue, false);
    assert.equal(info.services.length, 0);
    assert.equal(info.opens,null);
    assert.equal(info.closes,null);
    const view = summary.parse(await call(owner, "tenant_summary($1)", [id]));
    assert.equal(view.plan.code, "free");
    assert.ok(Object.values(view.checklist).every(Boolean));
    await assert.rejects(call(guest, "tenant_summary($1)", [id]), /access/);
    assert.equal(
      (
        await db().query(
          "select distinct plan from queue_private.subscriptions join public.businesses on id=business_id where name like 'Legacy %'",
        )
      ).rows[0].plan,
      "business",
    );
    await assert.rejects(
      call(owner, "onboard_business($1,$2)", [
        randomUUID(),
        { ...enrollment, zone: "not-a-zone" },
      ]),
      /timezone/,
    );
  });
  test("order hours are optional and queue-only fields are enforced atomically", async () => {
    const create = details => call(owner,"onboard_business($1,$2)",[randomUUID(),details]);
    await assert.rejects(create({...enrollment, owner_name:" "}), /owner name/);
    await assert.rejects(create({...enrollment, contact:"letters"}), /contact phone/);
    await assert.rejects(create({...enrollment, category:"Clinic"}));
    const id = await create({...enrollment, category:"Appliance Repair"});
    const hours = (opens, closes) => call(owner,"save_shop_profile($1,'','New address','Shop contact',$2,$3,'Asia/Kolkata')",[id,opens,closes]);
    await assert.rejects(hours("08:00",null),/both opening and closing/);
    await hours("08:00","17:00");
    assert.equal((await call(null,"public_business($1)",[id])).opens,"08:00:00");
    await hours(null,null);
    assert.equal((await call(null,"public_business($1)",[id])).opens,null);
  });
  test("parallel queue admissions and advances respect plan counters, revocation and business scope", async () => {
    const s = await shop(100),
      other = await shop(),
      persons = await Promise.all(Array.from({ length: 48 }, () => person()));
    const results = await Promise.allSettled(persons.map((u) => join(s, u)));
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 30);
    assert.ok(
      results
        .filter((r) => r.status === "rejected")
        .every((r) => r.reason.message.includes("plan limit")),
    );
    const view = await call(owner, "queue_snapshot($1)", [s.id]);
    const head = view.tokens[0].id;
    const controls = await Promise.allSettled(
      Array.from({ length: 12 }, () => serve(s, "next", head)),
    );
    assert.equal(controls.filter((r) => r.status === "fulfilled").length, 1);
    await serve(s, "skip", head);
    assert.equal(
      (await call(owner, "tenant_summary($1)", [s.id])).usage.tokens,
      29,
    );
    await assert.rejects(invite(s.id, guest, "operator"), /plan/);
    await plan(s.id, "business");
    const token = await invite(s.id, guest, "operator");
    assert.equal(
      await call(await person(), "accept_staff($1)", [token]),
      false,
    );
    assert.equal(await call(guest, "accept_staff($1)", [token]), true);
    assert.equal(await call(guest, "accept_staff($1)", [token]), false);
    assert.equal(
      (await call(guest, "queue_snapshot($1)", [s.id])).manager,
      false,
    );
    await call(guest, "set_queue_state($1,'paused','open')", [s.id]);
    await assert.rejects(
      call(guest, "set_queue_state($1,'paused','open')", [other.id]),
      /access/,
    );
    await assert.rejects(
      call(guest, "change_test_plan($1,'free')", [s.id]),
      /access/,
    );
    await assert.rejects(
      call(guest, "configure_queue($1,20,1,0,'01:00','02:00','UTC')", [s.id]),
      /access/,
    );
    await assert.rejects(plan(s.id, "free"), /remove staff/);
    await call(owner, "remove_staff($1,$2)", [s.id, guest]);
    await assert.rejects(
      call(guest, "set_queue_state($1,'open','paused')", [s.id]),
      /access/,
    );
  });
  test("repair order entitlement, staff reports, confirmed notification metrics and per-shop isolation", async () => {
    const s = await shop(),
      analyst = await person(),
      operator = await person();
    const phone =
      "+" +
      (await db().query("select phone from auth.users where id=$1", [guest]))
        .rows[0].phone;
    const details = {
      category: "Appliance Repair",
      phone,
      name: "Test customer",
      description: "Gas stove repair",
      items: [{ label: "Equipment", detail: "Two-burner stove" }],
      date: "2031-05-01",
      estimate: 200,
      advance: 0,
    };
    const orders = await Promise.allSettled(
      Array.from({ length: 14 }, () =>
        call(owner, "create_service_order($1,$2,$3)", [
          s.id,
          randomUUID(),
          details,
        ]),
      ),
    );
    assert.equal(orders.filter((r) => r.status === "fulfilled").length, 10);
    await assert.rejects(
      call(owner, "business_analytics($1,7)", [s.id]),
      /plan/,
    );
    await assert.rejects(
      call(
        owner,
        "configure_notifications($1,array['whatsapp'],25,2,15,'standard')",
        [s.id],
      ),
      /plan/,
    );
    await plan(s.id, "business");
    for (const [user, role] of [
      [analyst, "analyst"],
      [operator, "operator"],
    ])
      assert.equal(
        await call(user, "accept_staff($1)", [await invite(s.id, user, role)]),
        true,
      );
    const id = orders.find((r) => r.status === "fulfilled").value;
    assert.equal(
      (await call(operator, "service_order_detail($1,$2)", [s.id, id])).items[0]
        .detail,
      "Two-burner stove",
    );
    await assert.rejects(
      call(analyst, "service_order_detail($1,$2)", [s.id, id]),
      /access/,
    );
    await call(
      owner,
      "configure_notifications($1,array['whatsapp'],10,2,15,'standard')",
      [s.id],
    );
    await call(
      guest,
      "save_notification_preferences($1,array['whatsapp'],null,null)",
      [s.id],
    );
    let rev = 1;
    await call(operator, "change_service_order($1,$2,$3,$4,'promise',$5)", [
      s.id,
      id,
      randomUUID(),
      rev++,
      { date: "2031-05-03" },
    ]);
    for (let stage = 2; stage <= 7; stage++)
      await call(operator, "change_service_order($1,$2,$3,$4,'next','{}')", [
        s.id,
        id,
        randomUUID(),
        rev++,
      ]);
    assert.equal(
      (await call(guest, "service_order_detail(null,$1)", [id])).kind,
      "complete",
    );
    const delivered = (
      await db().query(
        "select id from queue_private.notify_deliveries where order_id=$1 and event_type='order_completed'",
        [id],
      )
    ).rows[0].id;
    const lease = (
      await db().query("select * from public.claim_notifications(50)")
    ).rows.find((x) => x.job === delivered);
    assert.equal(
      (
        await db().query("select public.prepare_notification($1,$2) v", [
          lease.job,
          lease.claim,
        ])
      ).rows[0].v.event,
      "order_completed",
    );
    await db().query(
      "select public.finish_notification($1,$2,'accepted','receipt-test',null,0)",
      [lease.job, lease.claim],
    );
    await db().query(
      "select public.notification_receipt($1,'whatsapp','receipt-test','delivered',null)",
      [lease.job],
    );
    const data = analytics.parse(
      await call(analyst, "business_analytics($1,90)", [s.id]),
    );
    assert.equal(data.orders, 10);
    assert.equal(data.completed, 1);
    assert.equal(data.success, 100);
    await assert.rejects(
      call(operator, "business_analytics($1,7)", [s.id]),
      /access/,
    );
  });
  test("private administrator allowlist, suspension, health, audit and reactivation", async () => {
    const s = await shop(),
      admin = await person();
    await assert.rejects(call(owner, "platform_overview(0)"), /administrator/);
    await assert.rejects(
      request(owner, "insert into queue_private.platform_admins values($1)", [
        owner,
      ]),
      /permission denied/,
    );
    await db().query("insert into queue_private.platform_admins values($1)", [
      admin,
    ]);
    assert.equal(await call(guest, "accept_staff($1)", [randomUUID()]), false);
    await call(admin, "set_suspension($1,true,'Maintenance')", [s.id]);
    assert.ok((await call(null, "public_business($1)", [s.id])).suspended);
    await assert.rejects(join(s, guest), /accepting|suspended/);
    await assert.rejects(
      call(owner, "set_queue_state($1,'open','closed')", [s.id]),
      /suspended/,
    );
    const panel = overview.parse(await call(admin, "platform_overview(0)"));
    assert.ok(
      panel.audit.some((x) => x.kind === "suspended" && x.business_id === s.id),
    );
    assert.ok(panel.denied > 0);
    await assert.rejects(call(guest, "platform_health()"), /permission/);
    await call(admin, "set_suspension($1,false,'Resuming service')", [s.id]);
    await call(owner, "set_queue_state($1,'open','closed')", [s.id]);
    assert.ok(await join(s, guest));
  });
  test("barber arrival reminder survives refresh, then arrival and completion feed measured analytics", async () => {
    const s = await shop(),
      customer = await person();
    await plan(s.id, "pro");
    await call(
      owner,
      "configure_notifications($1,array['whatsapp'],10,2,15,'standard')",
      [s.id],
    );
    await call(
      customer,
      "save_notification_preferences($1,array['whatsapp'],8,null)",
      [s.id],
    );
    const id = await join(s, customer);
    assert.equal(
      (await call(customer, "queue_snapshot($1)", [s.id])).tokens[0].id,
      id,
    );
    await db().query("select public.scan_notifications()");
    const leases = (
      await db().query("select * from public.claim_notifications(50)")
    ).rows;
    const reminder = (
      await db().query(
        "select id from queue_private.notify_deliveries where token_id=$1 and event_type='arrival_reminder'",
        [id],
      )
    ).rows[0].id;
    const l = leases.find((x) => x.job === reminder);
    assert.ok(
      (
        await db().query("select public.prepare_notification($1,$2) v", [
          l.job,
          l.claim,
        ])
      ).rows[0].v,
    );
    await db().query(
      "select public.finish_notification($1,$2,'sandbox',null,'Recorded in sandbox',0)",
      [l.job, l.claim],
    );
    assert.match(
      await call(customer, "notification_reminder($1)", [s.id]),
      /sandbox/,
    );
    await act(s, customer, id, "arrive");
    await serve(s, "next", id);
    await serve(s, "complete", id);
    const data = analytics.parse(
      await call(owner, "business_analytics($1,7)", [s.id]),
    );
    assert.equal(data.served, 1);
    assert.equal(data.visits, 1);
    assert.ok(data.duration !== null);
  });
}

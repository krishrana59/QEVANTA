import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { analytics, overview, ownerReports, profile, summary } from "../src/lib/platform.ts";
import { orderOverviewSchema, ordersSchema } from "../src/lib/orders/model.ts";
export function platformTests({
  db,
  request,
  shop,
  orderShop,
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
  test("owner order reads sort before pagination and include older upcoming orders without leaking across tenants", async () => {
    const id = await call(owner, "onboard_business($1,$2)", [randomUUID(), enrollment]);
    const other = await shop();
    assert.equal((await call(owner,"owner_order_overview($1)",[id])).activity,null);
    await plan(id,"pro");
    const { rows } = await db().query(`
      insert into queue_private.service_orders (business_id,customer_name,customer_phone,customer_fingerprint,
        description,workflow_id,promised_date,timezone,due_at,estimate_paise,advance_paise)
      select $1,case when i=1 then 'A First' else 'Z Customer '||lpad(i::text,2,'0') end,
        '+919000000011',queue_private.phone_fingerprint('919000000011'),'Fitting',
        queue_private.order_workflow($1,'Boutique & Tailoring'),current_date+i,'Asia/Kolkata',
        now()+make_interval(days=>i),50000,0
      from generate_series(1,30) i returning id,order_no
    `,[id]);
    const list = async (actor, page, sort, bucket = "all", search = "", workspace = id) => ordersSchema.parse(
      await call(actor,"owner_service_orders($1,$2,$3,'',null,$4,$5)",[workspace,search,bucket,page,sort]));
    const first = await list(owner,0,"customer");
    assert.equal(first.total,30);
    assert.equal(first.orders[0].id,rows[0].id);
    assert.equal(first.orders[0].customer_name,"A First");
    assert.ok(!("customer_phone" in (await call(owner,"owner_service_orders($1,'','all','',null,0,'customer')",[id])).orders[0]));
    const second = await list(owner,1,"customer");
    assert.equal(second.orders.length,5);
    assert.equal(new Set([...first.orders,...second.orders].map(order => order.id)).size,30);
    assert.equal((await list(owner,0,"delivery","pending","9000000011")).orders[0].id,rows[0].id);
    assert.equal((await list(owner,0,"newest","completed")).total,0);
    const dashboard = orderOverviewSchema.parse(await call(owner,"owner_order_overview($1)",[id]));
    assert.equal(dashboard.upcoming[0].id,rows[0].id);
    assert.ok(!dashboard.recent.some(order => order.id===rows[0].id));
    assert.equal(dashboard.activity.length,7);
    await assert.rejects(list(owner,0,"invalid"),/filters|sorting/);
    await assert.rejects(list(owner,0,"newest","all","",other.id),/module/);
    await assert.rejects(list(guest,0,"newest"),/access/);
    await assert.rejects(call(null,"owner_order_overview($1)",[id]),/permission/);
    await assert.rejects(call(guest,"owner_order_overview($1)",[id]),/access/);
    await db().query("update queue_private.subscriptions set suspended=true where business_id=$1",[id]);
    await assert.rejects(call(owner,"owner_order_overview($1)",[id]),/suspended/);
  });

  test("owner reports use local completion and delivery dates while retaining role and plan checks", async () => {
    const id = await call(owner,"onboard_business($1,$2)",[randomUUID(),enrollment]);
    const reports = (actor, days) => call(actor,"owner_business_reports($1,$2)",[id,days]);
    await assert.rejects(reports(owner,7),/range/);
    await plan(id,"business");
    const { rows: [order] } = await db().query(`
      insert into queue_private.service_orders (business_id,customer_name,customer_phone,customer_fingerprint,
        description,workflow_id,stage,created_at,completed_at,promised_date,timezone,due_at,estimate_paise,advance_paise)
      select $1,'Returning customer','+919000000011',queue_private.phone_fingerprint('919000000011'),
       'Fitting',w.id,s.position,now()-interval '20 days',now(),
       current_date,'Asia/Kolkata',now()+interval '1 day',50000,0
      from (select queue_private.order_workflow($1,'Boutique & Tailoring') as id) w
       join queue_private.order_stages s on s.workflow_id=w.id and s.kind='complete' returning id,customer_fingerprint
    `,[id]);
    await db().query("insert into queue_private.notify_contacts(business_id,fingerprint,phone) values ($1,$2,'+919000000011')",
      [id,order.customer_fingerprint]);
    await db().query(`
      insert into queue_private.notify_deliveries (business_id,fingerprint,order_id,event_type,event_key,channel,
        template,reference,created_at,scheduled_at,status,sent_at,delivered_at,failed_at,last_error)
      values ($1,$2,$3,'order_created',1,'whatsapp','boutique.order_created','SO-test',now()-interval '20 days',
       now()-interval '20 days','delivered',now()-interval '1 day',now(),null,null),
       ($1,$2,$3,'order_created',2,'whatsapp','boutique.order_created','SO-test',now()-interval '20 days',
       now()-interval '20 days','dead_letter',null,null,now(),'Submission unconfirmed'),
       ($1,$2,$3,'order_created',3,'whatsapp','boutique.order_created','SO-test',now(),now(),'sandbox',null,null,null,null)
    `,[id,order.customer_fingerprint,order.id]);
    const analyst=await person(),operator=await person();
    await db().query("insert into queue_private.staff(business_id,user_id,role) values ($1,$2,'analyst'),($1,$3,'operator')",
      [id,analyst,operator]);
    const d=ownerReports.parse(await reports(analyst,2));
    assert.deepEqual(d.order_activity.trend.map(day => [day.received,day.completed]),[[0,0],[0,1]]);
    assert.equal(d.order_activity.average_hours,480);
    assert.deepEqual(d.notification_trend.map(day => [day.sent,day.delivered,day.failed,day.unknown]),[[1,0,0,0],[0,1,0,1]]);
    assert.equal(d.order_activity.status.complete,0);
    assert.equal((await call(owner,"owner_order_overview($1)",[id])).activity.length,7);
    assert.equal((await call(operator,"owner_order_overview($1)",[id])).activity,null);
    await assert.rejects(reports(operator,2),/access/);
    await assert.rejects(reports(guest,2),/access/);
    await assert.rejects(reports(owner,91),/range/);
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
    const s = await orderShop(),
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
  test("module eligibility protects new orders while legacy orders remain accessible", async () => {
    const salon = await shop();
    const boutique = await call(owner, "onboard_business($1,$2)", [randomUUID(), enrollment]);
    const details = { name: "Client", phone: "+919876543210", description: "Alteration",
      date: "2031-05-01", estimate: 10000, advance: 0 };
    const create = (actor, id) => call(actor, "create_service_order($1,$2,$3)", [id, randomUUID(), details]);
    assert.ok(await create(owner, boutique));
    await assert.rejects(create(guest, boutique), /access/);
    await assert.rejects(create(owner, salon.id), /Order module/);
    await assert.rejects(call(owner, "upi_dashboard($1)", [salon.id]), /Order module/);
    await assert.rejects(call(owner, "save_queue_service($1,null,'Cut',10,100,true)", [boutique]), /Queue module/);
    // Model an existing shop that already took orders before becoming queue-only.
    await db().query("update public.businesses set category='Appliance repair' where id=$1", [salon.id]);
    const historical = await create(owner, salon.id);
    await db().query("update public.businesses set category='Salons' where id=$1", [salon.id]);
    const workspaces = await call(owner, "order_workspaces()");
    assert.equal(workspaces.find(w => w.business_id === salon.id).can_create, false);
    assert.equal(workspaces.find(w => w.business_id === boutique).can_create, true);
    assert.equal((await call(owner, "service_order_detail($1,$2)", [salon.id,historical])).id, historical);
    await assert.rejects(create(owner, salon.id), /Order module/);
    await assert.rejects(call(owner, "configure_order_business($1,'Appliance Repair','x','y','UTC')", [salon.id]), /Order module/);
    await assert.rejects(call(owner, "service_order_detail($1,$2)", [boutique,historical]), /unavailable/);
    await assert.rejects(call(owner, "change_service_order($1,$2,$3,1,'next','{}')", [boutique,historical,randomUUID()]), /unavailable/);
    assert.ok(await join(salon, guest));
  });
  test("suspension revokes private RPC and table reads while preserving customer access and membership", async () => {
    const s = await shop(), admin = await person(), customer = await person();
    await plan(s.id,"business");
    const operator = await person();
    assert.ok(await call(operator,"accept_staff($1)",[await invite(s.id,operator,"operator")]));
    const ticket = await join(s, customer);
    const hidden = await call(owner, "save_queue_service($1,null,'Hidden',10,100,false)", [s.id]);
    const adminDb = db();
    await adminDb.query("update auth.users set email='suspension@example.test',email_confirmed_at=now() where id=$1",[admin]);
    await adminDb.query("insert into queue_private.platform_admins values($1)", [admin]);
    const suspend = value => call(admin, "set_suspension($1,$2,'Security test')", [s.id,value]);
    const direct = (actor, table, filter, id) => request(actor,
      "select exists(select 1 from public." + table + " where " + filter + "=$1) value", [id]);
    const tableReads = actor => Promise.all([
      direct(actor,"queue_tokens","id",ticket), direct(actor,"queue_events","business_id",s.id),
      direct(actor,"services","id",hidden), direct(actor,"business_owners","business_id",s.id),
    ]);
    assert.deepEqual(await tableReads(owner), [true,true,true,true]);
    assert.deepEqual(await tableReads(guest), [false,false,false,false]);
    await suspend(true);
    assert.deepEqual(await tableReads(owner), [false,false,false,false]);
    assert.equal((await call(owner, "tenant_workspaces()")).find(w => w.id === s.id).suspended, true);
    await assert.rejects(call(owner, "tenant_summary($1)", [s.id]), /access/);
    await assert.rejects(call(owner, "notification_dashboard($1,true)", [s.id]), /access/);
    await assert.rejects(serve(s,"next",ticket), /access/);
    for (const actor of [owner, operator, null]) {
      const snap = await call(actor, "queue_snapshot($1)", [s.id]);
      assert.equal(snap.owner,false);
      assert.deepEqual(snap.tokens,[]);
      assert.deepEqual(snap.history,[]);
      assert.equal(snap.services.some(row => row.id === hidden),false);
      assert.ok(snap.workload.length);
    }
    assert.equal((await call(customer,"queue_snapshot($1)",[s.id])).tokens[0].id,ticket);
    await suspend(false);
    assert.deepEqual(await tableReads(owner), [true,true,true,true]);
    assert.equal((await call(operator,"queue_snapshot($1)",[s.id])).owner,true);
    assert.equal((await call(owner,"queue_snapshot($1)",[s.id])).owner,true);
    assert.equal((await call(owner,"tenant_summary($1)",[s.id])).role,"owner");

    const boutique = await call(owner,"onboard_business($1,$2)",[randomUUID(), enrollment]);
    const phone = (await adminDb.query("select phone from auth.users where id=$1",[customer])).rows[0].phone;
    const fields = { name:"Client", phone:"+"+phone, description:"Dress", date:"2031-05-01", estimate:100, advance:0 };
    const create = () => call(owner,"create_service_order($1,$2,$3)",[boutique,randomUUID(),fields]);
    const order = await create();
    await call(admin,"set_suspension($1,true,'Maintenance')",[boutique]);
    assert.equal((await call(owner,"order_workspaces()")).some(w => w.business_id === boutique),false);
    await assert.rejects(create(),/access/);
    await assert.rejects(call(owner,"service_order_detail($1,$2)",[boutique,order]),/access/);
    assert.equal((await call(customer,"service_order_detail(null,$1)",[order])).id,order);
    await call(admin,"set_suspension($1,false,'Restored')",[boutique]);
    assert.ok(await create());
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
    await db().query("update auth.users set email='legacy-admin@example.test',email_confirmed_at=now() where id=$1",[admin]);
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
  test("admin management enforces audited, concurrent changes and fresh WhatsApp resume cutoffs", async () => {
    const boutique=await call(owner,"onboard_business($1,$2)",[randomUUID(),enrollment]);
    const admin=await person(), second=await person();
    await db().query("update auth.users set email=id::text||'@example.test',email_confirmed_at=now(),phone=null where id=any($1::uuid[])",[[admin,second]]);
    await db().query("insert into queue_private.platform_admins values($1),($2)",[admin,second]);
    await db().query(`insert into queue_private.whatsapp_pilots(business_id,paused,automatic_enrollment,live_event_floor,daily_attempt_limit,monthly_reservation_limit_paise)
      values($1,false,true,now()-interval '1 day',100,50000)`,[boutique]);
    await call(owner,"configure_notifications($1,array['whatsapp'],10,2,15,'standard')",[boutique]);
    const read=(actor,view,term="",action="")=>call(actor,"platform_admin_manage_read($1,$2,$3,$4,0)",[view,boutique,term,action]);
    const change=(actor,operation,expected,changes={},reason="Admin fixture reason")=>
      call(actor,"platform_admin_change($1,$2,$3,$4,$5)",[boutique,operation,expected,changes,reason]);
    const policy=async ()=>(await read(admin,"whatsapp")).policy;
    for(const actor of [null,owner,guest]){
      for(const view of ["business","whatsapp","audit"])await assert.rejects(read(actor,view),/permission denied|administrator/);
      await assert.rejects(change(actor,"pause",{}),/permission denied|administrator/);
    }
    const details=await read(admin,"business");
    assert.equal(details.owner_name,"Anita");
    assert.equal(details.owner_email,"owner@example.test");
    assert.equal(details.business_phone,"9999999999");
    await assert.rejects(change(admin,"disable",await policy(),{}," "),/reason/);
    const original=await policy();
    const concurrent=await Promise.allSettled([
      change(admin,"limits",original,{daily_limit:120,monthly_limit_paise:51000}),
      change(second,"limits",original,{daily_limit:130,monthly_limit_paise:52000}),
    ]);
    assert.equal(concurrent.filter(result=>result.status==="fulfilled").length,1);
    assert.match(concurrent.find(result=>result.status==="rejected").reason.message,/changed/);
    assert.equal((await read(admin,"audit","Thread Studio","limits")).rows.length,1);
    await change(admin,"enrollment",await policy(),{enabled:false});
    assert.equal((await policy()).automatic_enrollment,false);
    await change(admin,"enrollment",await policy(),{enabled:true});
    await change(admin,"disable",await policy());
    assert.equal((await policy()).enabled,false);
    assert.equal((await policy()).paused,true);
    assert.equal((await policy()).automatic_enrollment,false);
    await assert.rejects(change(admin,"resume",await policy()),/Resume requires/);
    await change(admin,"enable",await policy());
    assert.equal((await policy()).paused,true);
    await change(admin,"enrollment",await policy(),{enabled:true});
    const order=()=>call(owner,"create_service_order($1,$2,$3)",[boutique,randomUUID(),
      {name:"Fixture customer",phone:"+919000000013",category:"Boutique & Tailoring",description:"Dress",date:"2031-05-01",estimate:100,advance:0,whatsapp_consent:true}]);
    const old=await order();
    const disabledFloor=(await policy()).event_floor;
    await change(admin,"resume",await policy());
    assert.ok(Date.parse((await policy()).event_floor)>=Date.parse(disabledFloor));
    const fresh=await order();
    const prepare=async id=>{
      const job=(await db().query("select id from queue_private.notify_deliveries where order_id=$1",[id])).rows[0].id;
      const lease=(await db().query("select * from public.claim_notifications(50)")).rows.find(row=>row.job===job)
        ?? (await db().query("select id as job,lease as claim from queue_private.notify_deliveries where id=$1 and status='claimed'",[job])).rows[0];
      return (await db().query("select public.prepare_boutique_pilot_notification($1,$2,$3,now()-interval '1 day') as value",
        [lease.job,lease.claim,boutique])).rows[0].value;
    };
    assert.equal(await prepare(old),null);
    assert.equal((await prepare(fresh)).pilot_authorized,true);
    await change(admin,"pause",await policy());
    await change(admin,"suspend",{suspended:false});
    await assert.rejects(order(),/access|suspended/);
    await assert.rejects(change(admin,"resume",await policy()),/Resume requires/);
    await change(admin,"reactivate",{suspended:true});
    assert.equal((await policy()).paused,true);
    assert.ok(await order());
    const entries=await read(admin,"audit","Admin fixture reason");
    assert.equal(entries.total,10);
    const resume=entries.rows.find(row=>row.action==="resume");
    assert.equal(resume.actor,admin);
    assert.equal(resume.previous.paused,true);
    assert.equal(resume.current_value.paused,false);
    assert.equal(resume.reason,"Admin fixture reason");
    assert.ok(Date.parse(resume.recorded_at));
    for (const statement of ["select * from", "delete from", "update"]){
      const sql=statement==="update" ? "update queue_private.admin_change_log set reason='forged'" : statement+" queue_private.admin_change_log";
      await assert.rejects(request(admin,sql),/permission denied/);
    }
  });
  test("super admin read model requires a confirmed allowlisted account and returns scoped summaries", async () => {
    const s = await shop(), admin = await person(), unconfirmed = await person();
    const repair = await orderShop();
    await db().query("update auth.users set email=$2,email_confirmed_at=now(),phone=null,phone_confirmed_at=null where id=$1",
      [admin, "platform-admin@example.test"]);
    await db().query("insert into queue_private.platform_admins values($1),($2)", [admin, unconfirmed]);
    const read = (actor, section, term = "", page = 0, id = null) =>
      call(actor, "platform_admin_read($1,$2,$3,$4)", [section, term, page, id]);
    for (const actor of [null, owner, guest, unconfirmed])
      for (const section of ["access", "overview", "businesses", "business", "health", "whatsapp", "billing"])
        await assert.rejects(read(actor, section, "", 0, s.id), /administrator|permission denied/i);
    const access = (await db().query(`select
      has_function_privilege('service_role','public.platform_admin_read(text,text,integer,uuid,text,text)','execute') as service,
      has_table_privilege('authenticated','queue_private.admin_registrations','select') as direct_view`)).rows[0];
    assert.deepEqual(access, {service:false,direct_view:false});
    assert.equal(await read(admin, "access"), true);
    assert.equal((await read(admin, "overview")).trend.length, 14);
    assert.equal((await read(admin, "business", "", 0, repair.id)).category, "Appliance Repair");
    const detail = await read(admin, "business", "", 0, s.id);
    assert.deepEqual(Object.keys(detail).sort(), ["active_orders","active_tokens","category","name","observed_at","orders","registered_at","suspended","tokens"]);
    const directory = await read(admin, "businesses", detail.name);
    assert.ok(directory.rows.some(b => b.id === s.id));
    const empty=await read(admin, "businesses", "no match " + randomUUID());
    assert.equal(empty.total,0);
    assert.deepEqual(empty.rows,[]);
    const filter=(category,status)=>call(admin,"platform_admin_read('businesses','',0,null,$1,$2)",[category,status]);
    assert.ok((await filter("Appliance Repair","active")).rows.some(row=>row.id===repair.id));
    assert.ok(!(await filter("Appliance Repair","suspended")).rows.some(row=>row.id===repair.id));
    assert.deepEqual((await read(admin, "businesses", "", 10000)).rows, []);
    await assert.rejects(read(admin, "businesses", "", -1), /Invalid directory/);
    assert.equal((await read(admin, "health")).scheduler.state, "unavailable");
    assert.ok((await read(admin, "billing")).rows.every(b => !("phone" in b)));
    assert.ok((await read(admin, "whatsapp")).errors.every(e => !("last_error" in e) && !("reference" in e)));
    await db().query("delete from queue_private.platform_admins where user_id=$1", [admin]);
    await assert.rejects(read(admin, "overview"), /administrator/i);
    await assert.rejects(read(owner, "business", "", 0, s.id), /administrator/i);
  });
}

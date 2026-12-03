import { test } from "node:test";
import assert from "node:assert/strict";
import { dispatch } from "../worker/providers.ts";
import { randomUUID } from "node:crypto";
export function notificationTests({
  request,
  db,
  shop,
  orderShop,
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
  test("only a privileged scheduler can reserve each database minute once", async () => {
    const stmt = "select public.reserve_notification_minute() as admitted";
    await assert.rejects(request(owner, stmt, []), /permission denied/);
    const results = await Promise.all(Array.from({length: 6}, () => db().query(stmt)));
    assert.equal(results.filter(r => r.rows[0].admitted).length, 1);
    await db().query("update queue_private.notification_tick set started_at=started_at-interval '1 minute'");
    assert.equal((await db().query(stmt)).rows[0].admitted, true);
  });
  test("pilot preparation binds the tenant and consumes a lease once", async () => {
    const s = await shop(), customer = await person();
    await configure(s.id);
    await consent(customer, s.id);
    await join(s, customer);
    const delivery = (await rows(s.id))[0];
    // Simulate a historical delivery becoming due again. Its source timestamp cannot move.
    const original = (await db().query("select created_at from public.queue_events where id=$1", [delivery.event_key])).rows[0].created_at;
    await db().query("update queue_private.notify_deliveries set status='retry', scheduled_at=now(), created_at=now(), attempts=1 where id=$1",[delivery.id]);
    const lease = (await claimAll()).find(l => l.job === delivery.id);
    const sql = "select public.prepare_pilot_notification($1,$2) as payload";
    const args = [lease.job, lease.claim];
    await assert.rejects(request(owner, sql, args), /permission denied/);
    const prepared = await Promise.all([db().query(sql, args), db().query(sql, args)]);
    const payloads = prepared.map(r => r.rows[0].payload).filter(Boolean);
    assert.equal(payloads.length, 1);
    assert.equal(payloads[0].business_id, s.id);
    assert.equal(payloads[0].id, delivery.id);
    assert.equal(Date.parse(payloads[0].event_created_at), original.getTime());
    await finish(lease, "sandbox");
  });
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
  test("verified contacts without a WhatsApp preference can receive only consented boutique orders", async () => {
    const customer = await person();
    const phone = "+" + (await db().query("select phone from auth.users where id=$1",[customer])).rows[0].phone;
    const register = async name => {
      const id = await request(owner,"select public.onboard_business($1,$2) value",[randomUUID(),{
        owner_name:"Owner",name,address:"Market",category:"Boutique & Tailoring",contact:"9876543210",
      }]);
      await configure(id);
      // Pre-existing verified contact with no WhatsApp decision (e.g. retired channels).
      await db().query(`insert into queue_private.notify_contacts(business_id,fingerprint,customer_id,phone)
        values($1,queue_private.phone_fingerprint(substr($2,2)),$3,$2)`,[id,phone,customer]);
      return id;
    };
    const a = await register("Boutique A"), b = await register("Boutique B");
    const create = (id, grant=true) => request(owner,"select public.create_service_order($1,$2,$3) value",[
      id,randomUUID(),{name:"Customer",phone,category:"Boutique & Tailoring",description:"Alteration",
        date:"2031-05-01",estimate:0,advance:0,...(grant ? {whatsapp_consent_source:"In person"} : {})},
    ]);
    await create(a,false);
    assert.equal((await rows(a)).length,0);
    const legacy = await register("Boutique with recorded opt-out");
    await db().query(`insert into queue_private.notify_consent_history
      (business_id,fingerprint,customer_id,channel,enabled,evidence)
      select business_id,fingerprint,customer_id,'whatsapp',false,'otp / customer preferences / transactional queue and order updates v1'
      from queue_private.notify_contacts where business_id=$1 and customer_id=$2`,[legacy,customer]);
    await create(legacy);
    assert.equal((await rows(legacy)).length,0);
    const order = await create(a);
    const queued = await rows(a);
    assert.equal(queued.length,1,"order-specific consent must enqueue for an existing verified contact");
    assert.equal(queued[0].order_id,order);
    const [lease] = await claimAll();
    const payload = await prepare(lease);
    assert.equal(payload.phone,phone);
    assert.equal(payload.template,"boutique.order_created");
    await finish(lease,"sandbox");
    const preferences = await request(customer,"select public.notification_dashboard($1,false) value",[a]);
    assert.deepEqual(preferences.consent,[]);
    await create(a,false);
    assert.equal((await rows(a)).length,1);
    const pending = await create(a);
    const [beforeOptOut] = await claimAll();
    await consent(customer,a,[]); // explicitly save unchecked, even though it was already off
    assert.equal(await prepare(beforeOptOut),null);
    assert.equal((await rows(a)).find(r=>r.order_id===pending).status,"suppressed");
    await create(a);
    assert.equal((await rows(a)).length,2);
    await create(b);
    const [otherShop] = await claimAll();
    assert.equal((await prepare(otherShop)).phone,phone);
    await finish(otherShop,"sandbox");
    // An account whose number changes after enqueue must still fail the preparation check.
    const stale = await create(b);
    const [staleLease] = await claimAll();
    await db().query("update auth.users set phone_confirmed_at=null where id=$1",[customer]);
    assert.equal(await prepare(staleLease),null);
    assert.equal((await rows(b)).find(r=>r.order_id===stale).status,"suppressed");
    await db().query("update auth.users set phone_confirmed_at=now() where id=$1",[customer]);
    await db().query("select public.notification_stop($1,'whatsapp',$2)",[randomUUID(),phone.slice(1)]);
    await create(b);
    assert.equal((await rows(b)).length,2);
  });
  test("walk-in boutique orders use order-scoped owner consent, all five templates and durable STOP", async () => {
    const register = name => request(owner,"select public.onboard_business($1,$2) value",[randomUUID(),{
      owner_name:"Owner",name,address:"Market",category:"Boutique & Tailoring",contact:"9876543210",
    }]);
    const shopId = await register("Walk-in Boutique"), otherShop = await register("Other Boutique");
    await configure(shopId);
    await configure(otherShop);
    const phone = "+919876540021";
    const details = {name:"Walk-in",phone,category:"Boutique & Tailoring",description:"Suit",date:"2031-05-01",time:"14:00",estimate:0,advance:0};
    const data = {...details,whatsapp_consent_source:"In person",whatsapp_consented_at:"2026-01-15T09:00:00+05:30"};
    const create = (shop,fields,actor=owner,key=randomUUID()) =>
      request(actor,"select public.create_service_order($1,$2,$3) value",[shop,key,fields]);
    await request(owner,"select public.change_test_plan($1,'business')",[shopId]);
    const operator = await person();
    await db().query("insert into queue_private.staff values($1,$2,'operator')",[shopId,operator]);
    await assert.rejects(create(shopId,data,operator),/access|role/i);
    await assert.rejects(create(otherShop,data,operator),/access|role/i);
    await assert.rejects(create(shopId,{...data,whatsapp_consent_source:"assumed"}),/check constraint/);
    await assert.rejects(create(shopId,{...data,whatsapp_consented_at:"infinity"}),/check constraint/);
    const key = randomUUID(), order = await create(shopId,data,owner,key);
    assert.equal(await create(shopId,data,owner,key),order);
    const audit = await db().query("select source,consented_at,recorded_at,recorded_by from queue_private.order_whatsapp_consent where order_id=$1",[order]);
    assert.equal(audit.rowCount,1);
    assert.equal(audit.rows[0].recorded_by,owner);
    assert.equal(audit.rows[0].source,"In person");
    assert.ok(audit.rows[0].recorded_at instanceof Date);
    assert.equal(audit.rows[0].consented_at.toISOString(),"2026-01-15T03:30:00.000Z");
    await assert.rejects(request(null,"select public.service_order_detail(null,$1)",[order]),/permission/);
    await assert.rejects(request(operator,"select public.service_order_detail(null,$1)",[order]),/unavailable/i);
    const noConsent=await create(shopId,details);
    await request(owner,"select public.change_service_order($1,$2,$3,1,'delay',$4)",
      [shopId,noConsent,randomUUID(),{date:"2031-05-06"}]);
    assert.ok(!(await rows(shopId)).some(r=>r.order_id===noConsent));
    await create(otherShop,details);
    assert.equal((await rows(otherShop)).length,0);
    let revision=1;
    const change = (action,extra={}) => request(owner,"select public.change_service_order($1,$2,$3,$4,$5,$6)",
      [shopId,order,randomUUID(),revision++,action,extra]);
    const deliver = async (name, dates) => {
      const leases=await claimAll();
      assert.equal(leases.length,1);
      const lease = leases[0];
      const source = await db().query("select e.created_at from queue_private.notify_deliveries d join queue_private.order_notification_outbox e on e.id=d.outbox_id where d.id=$1",[lease.job]);
      const prepared = await db().query("select public.prepare_pilot_notification($1,$2) as job",[lease.job,lease.claim]);
      const job = prepared.rows[0].job;
      assert.equal(job.business_id, shopId);
      assert.equal(Date.parse(job.event_created_at), source.rows[0].created_at.getTime());
      assert.equal(job.template,"boutique."+name);
      assert.equal(job.phone,phone);
      if (dates) assert.deepEqual([job.boutique.previous,job.boutique.revised],dates);
      const result=await dispatch(job,{NOTIFICATION_MODE:"sandbox"},async()=>assert.fail("Unexpected network call"));
      assert.equal(result.outcome,"sandbox");
      await finish(leases[0],result.outcome);
    };
    await deliver("order_created");
    await change("next");
    await change("next");
    await deliver("stitching_started");
    const delaySql = "select public.change_service_order($1,$2,$3,$4,$5,$6) value";
    const delayArgs = [shopId,order,randomUUID(),revision,"delay",{date:"2031-05-01",time:"16:15",reason:"Alteration needs a second fitting"}];
    await assert.rejects(request(operator,delaySql,delayArgs),/access|role/i);
    await assert.rejects(request(owner,delaySql,[otherShop,...delayArgs.slice(1)]),/unavailable/i);
    for (const details of [{date:null},{date:"2031-05-01",time:"14:00"},{date:"2031-05-01",time:"13:59"},{date:"2031-04-30"},{date:"infinity"}])
      await assert.rejects(request(owner,delaySql,[...delayArgs.slice(0,5),details]),/later/i);
    await Promise.all([request(owner,delaySql,delayArgs),request(owner,delaySql,delayArgs)]);
    revision++;
    await assert.rejects(request(owner,delaySql,[shopId,order,randomUUID(),revision-1,"delay",delayArgs[5]]),/refresh/i);
    const detail = await request(owner,"select public.service_order_detail($1,$2) value",[shopId,order]);
    assert.equal(detail.promises.length,2);
    assert.equal(detail.promised_time,"16:15:00");
    assert.equal(detail.notes.filter(n=>n.visibility==="internal" && n.body==="Delay reason: Alteration needs a second fitting").length,1);
    const delayEvents = await db().query("select event_type from queue_private.order_notification_outbox where order_id=$1 and event_type in ('order_delayed','expected_completion_changed')",[order]);
    assert.deepEqual(delayEvents.rows,[{event_type:"order_delayed"}]);
    await deliver("order_delayed",["2031-05-01","2031-05-01"]);
    await change("ready");
    await deliver("order_ready");
    await change("delay",{date:"2031-05-02"});
    await deliver("order_delayed",["2031-05-01","2031-05-02"]);
    await change("next");
    await deliver("order_collected");
    await assert.rejects(request(owner,delaySql,[shopId,order,randomUUID(),revision,"delay",{date:"2031-05-03"}]),/unavailable/i);
    const detailSql = "select public.service_order_detail($1,$2) value";
    assert.equal((await request(owner,detailSql,[shopId,order])).owner_whatsapp_consent.source,"In person");
    assert.equal((await request(operator,detailSql,[shopId,order])).owner_whatsapp_consent,null);
    // An explicit web opt-out also overrides an owner grant and future owner-created orders.
    const webUser=await person();
    const webPhone="+"+(await db().query("select phone from auth.users where id=$1",[webUser])).rows[0].phone;
    const webOrder=await create(shopId,{...data,phone:webPhone});
    assert.equal((await request(webUser,detailSql,[null,webOrder])).owner_whatsapp_consent,null);
    await consent(webUser,shopId,[]);
    assert.equal((await rows(shopId)).find(r=>r.order_id===webOrder).status,"suppressed");
    const muted=await create(shopId,{...data,phone:webPhone});
    assert.ok(!(await rows(shopId)).some(r=>r.order_id===muted));
    const beforeStop=await create(shopId,data);
    const [lease]=await claimAll();
    const stop=()=>db().query("select public.notification_stop($1,'whatsapp',$2)",["stop-walkin",phone.slice(1)]);
    await stop(); await stop();
    await request(owner,delaySql,[shopId,beforeStop,randomUUID(),1,"delay",{date:"2031-05-06"}]);
    assert.equal((await rows(shopId)).filter(r=>r.order_id===beforeStop).length,1);
    assert.equal(await prepare(lease),null);
    assert.equal((await rows(shopId)).find(r=>r.order_id===beforeStop).status,"suppressed");
    await create(otherShop,data);
    assert.equal((await rows(otherShop)).length,0);
    assert.equal((await db().query("select customer_id,cardinality(channels) as n from queue_private.notify_contacts where phone=$1",[phone])).rows.every(c=>c.customer_id===null && c.n===0),true);
    await db().query("select public.notification_stop($1,'whatsapp',$2)",["before-first-order","919876540023"]);
    await create(otherShop,{...data,phone:"+919876540023"});
    assert.equal((await rows(otherShop)).length,0);
    await configure(otherShop,[]);
    await create(otherShop,{...data,phone:"+919876540022"});
    assert.equal((await rows(otherShop)).length,0);
  });
  test("consented boutique orders use the five template events and consecutive promise dates", async () => {
    const u = await person();
    const shopId = await request(owner,"select public.onboard_business($1,$2) value",[randomUUID(),{
      owner_name:"Owner",name:"Sana Studio",address:"Market",category:"Boutique & Tailoring",contact:"9876543210",
    }]);
    await configure(shopId);
    const digits = "919876541208", phone = "+" + digits;
    await db().query("update auth.users set email=$2,email_confirmed_at=now(),phone=null,phone_confirmed_at=null where id=$1",
      [u,"buyer@example.test"]);
    const start = "select public.begin_whatsapp_verification($1) value";
    const verified = () => request(u, "select public.customer_contact_verified() value");
    const complete = (sender, message) => db().query("select public.complete_whatsapp_verification($1,$2)",[sender,message]);
    await assert.rejects(request(null,start,[phone]), /permission/);
    await assert.rejects(request(u,start,[phone],"password"), /Verify/);
    await assert.rejects(consent(u,shopId), /Verify/);
    const expired = await request(u,start,[phone]);
    await assert.rejects(request(u,start,[phone]), /Wait one minute/);
    await db().query("update queue_private.customer_whatsapp_challenges set issued_at=now()-interval '11 minutes' where user_id=$1",[u]);
    await complete(digits,expired);
    assert.equal(await verified(),false);
    const message = await request(u,start,[phone]);
    await complete(digits,expired);
    await complete("919876541207",message);
    assert.equal(await verified(),false);
    await assert.rejects(request(u,"select public.complete_whatsapp_verification($1,$2)",[digits,message]), /permission/);
    await complete(digits,message);
    await complete(digits,message);
    assert.equal(await verified(),true);
    assert.equal((await db().query("select phone_confirmed_at from auth.users where id=$1",[u])).rows[0].phone_confirmed_at,null);
    const prefs = "select public.notification_dashboard($1,false) value";
    assert.deepEqual((await request(u,prefs,[shopId])).consent,[]);
    await consent(u,shopId);
    const other = await person(undefined,false);
    await db().query("update auth.users set email='other@example.test',email_confirmed_at=now() where id=$1",[other]);
    const competing = await request(other,start,[phone]);
    await complete(digits,competing);
    assert.equal(await request(other,"select public.customer_contact_verified() value"),false);
    const order = await request(owner,"select public.create_service_order($1,$2,$3) value",[shopId,randomUUID(),{
      name:"Meera",phone,category:"Boutique & Tailoring",description:"Coat",date:"2020-01-01",estimate:0,advance:0,
    }]);
    await assert.rejects(request(other,"select public.service_order_detail(null,$1) value",[order]), /Verify/);
    assert.equal((await request(u,"select public.service_order_detail(null,$1) value",[order])).id,order);
    let revision=1;
    async function change(action, details={}) {
      const args=[shopId,order,randomUUID(),revision++,action,details];
      const sql="select public.change_service_order($1,$2,$3,$4,$5,$6)";
      await request(owner,sql,args);
      await request(owner,sql,args); // replay the identical owner command
    }
    async function nextJob(event) {
      const pending=(await rows(shopId)).filter(r=>r.status==="pending");
      assert.equal(pending.length,1);
      const lease=(await claimAll()).find(l=>l.job===pending[0].id);
      const data=await prepare(lease);
      assert.equal(data.template,"boutique."+event);
      assert.equal(data.event,data.template);
      assert.equal(data.boutique.customer,"Meera");
      assert.equal(data.business,"Sana Studio");
      assert.match(data.reference,/^SO-[0-9]+$/);
      await finish(lease,"sandbox");
      return data.boutique;
    }
    assert.equal((await nextJob("order_created")).expected,"2020-01-01");
    await scan(shopId); // overdue by itself cannot supply a revised date
    const overdue = await request(owner,"select public.service_order_detail($1,$2) value",[shopId,order]);
    assert.equal(overdue.overdue,true);
    assert.equal((await rows(shopId)).length,1);
    await change("note",{visibility:"internal",body:"Overdue review"});
    await change("next"); // Cutting
    await change("promise",{date:"2020-01-01",time:"14:00"});
    await change("promise",{date:"2020-02-01"});
    const automatic = await db().query("select event_type from queue_private.order_notification_outbox where order_id=$1 and event_type='order_delayed'",[order]);
    assert.equal(automatic.rowCount,0);
    assert.deepEqual((await rows(shopId)).filter(r=>r.status==="pending").map(r=>r.event_type),["expected_completion_changed"]);
    const revised=await nextJob("order_delayed");
    assert.deepEqual([revised.previous,revised.revised],["2020-01-01","2020-02-01"]);
    await change("delay",{date:"2031-01-10"});
    const delayed=await nextJob("order_delayed");
    assert.equal(delayed.previous,"2020-02-01");
    assert.equal(delayed.revised,"2031-01-10");
    await change("promise",{date:"2031-01-08"}); // earlier, not delayed
    await change("next"); // actual Stitching history entry
    assert.equal((await nextJob("stitching_started")).expected,"2031-01-08");
    await change("ready");
    await nextJob("order_ready");
    await change("next");
    await nextJob("order_collected");
    assert.equal((await rows(shopId)).length,6);
  });
  test("order events require consent and actual status changes; signed STOP replays are harmless", async () => {
    const s = await orderShop(),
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

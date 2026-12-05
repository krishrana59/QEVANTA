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

  test("boutique pilot allowlist rechecks tenant, consent, chronology and pause before taking a sending lease", async () => {
    const register = async name => {
      const id = await request(owner,"select public.onboard_business($1,$2) value",[randomUUID(),{
        owner_name:"Owner",name,address:"Market",category:"Boutique & Tailoring",contact:"9876543210",
      }]);
      await configure(id);
      return id;
    };
    const shopId = await register("Pilot boutique");
    const other = await register("Other boutique");
    await db().query("update queue_private.subscriptions set plan='pro' where business_id=$1",[shopId]);
    const u = await person(), v = await person();
    const phoneOf = async id => "+"+(await db().query("select phone from auth.users where id=$1",[id])).rows[0].phone;
    const phone = await phoneOf(u), secondPhone = await phoneOf(v);
    const create = (business, number, optedIn=true) => request(owner,"select public.create_service_order($1,$2,$3) value",[
      business,randomUUID(),{name:"Customer",phone:number,category:"Boutique & Tailoring",description:"Alteration",
        date:"2031-05-01",estimate:0,advance:0,...(optedIn ? {whatsapp_consent_source:"In person"} : {})},
    ]);
    const orderNo = async id => (await db().query("select order_no from queue_private.service_orders where id=$1",[id])).rows[0].order_no;
    const authorize = async (actor, id, order) => request(actor,
      "select public.authorize_whatsapp_pilot_recipient($1,$2)",[id,await orderNo(order)]);
    const view = (actor,id) => request(actor,"select public.whatsapp_pilot_dashboard($1) value",[id]);
    const getDelivery = async (business,order) => (await rows(business)).find(r=>r.order_id===order);
    const claim = async (business,order) => {
      const delivery = await getDelivery(business,order);
      const lease = (await claimAll()).find(r=>r.job===delivery.id);
      assert.ok(lease);
      return lease;
    };
    const cutoff = new Date().toISOString();
    const pilotPrepare = "select public.prepare_boutique_pilot_notification($1,$2,$3,$4) value";
    const prepareFor = async (lease,business=shopId,since=cutoff) =>
      (await db().query(pilotPrepare,[lease.job,lease.claim,business,since])).rows[0].value;

    const enrollment = await create(shopId,phone);
    await assert.rejects(authorize(owner,shopId,enrollment),/pilot unavailable/i);
    await db().query("insert into queue_private.whatsapp_pilots(business_id) values($1)",[shopId]);
    await assert.rejects(authorize(u,shopId,enrollment),/owner|role/i);
    const missingConsent = await create(shopId,secondPhone,false);
    await assert.rejects(authorize(owner,shopId,missingConsent),/consent/i);
    await Promise.all([authorize(owner,shopId,enrollment),authorize(owner,shopId,enrollment)]);
    const dashboard = await view(owner,shopId);
    assert.equal(dashboard.paused,true);
    assert.equal(dashboard.recipients.length,1);
    assert.equal(await view(u,shopId),null);
    assert.equal(await view(owner,other),null);
    assert.ok(!JSON.stringify(dashboard).includes(phone));
    await assert.rejects(request(owner,"select * from queue_private.whatsapp_pilot_recipients"),/permission denied/);
    const privileges = (await db().query(`select
      has_function_privilege('service_role','public.prepare_pilot_notification(uuid,uuid)','execute') as legacy,
      has_function_privilege('service_role','public.prepare_boutique_pilot_notification(uuid,uuid,uuid,timestamptz)','execute') as worker,
      has_function_privilege('anon','public.prepare_boutique_pilot_notification(uuid,uuid,uuid,timestamptz)','execute') as anonymous`)).rows[0];
    assert.deepEqual(privileges,{legacy:false,worker:true,anonymous:false});
    assert.equal((await db().query("select public.whatsapp_pilot_can_run($1) as ok",[shopId])).rows[0].ok,false);
    await db().query("update queue_private.whatsapp_pilots set paused=false where business_id=$1",[shopId]);
    assert.equal((await db().query("select public.whatsapp_pilot_can_run($1) as ok",[shopId])).rows[0].ok,true);

    const historicalLease = await claim(shopId,enrollment);
    await assert.rejects(request(owner,pilotPrepare,[historicalLease.job,historicalLease.claim,shopId,cutoff]),/permission denied/);
    assert.equal(await prepareFor(historicalLease),null);
    assert.equal((await getDelivery(shopId,enrollment)).attempts,0);
    assert.equal((await getDelivery(shopId,enrollment)).status,"sandbox");

    const secondEnrollment = await create(shopId,secondPhone);
    const unlisted = await claim(shopId,secondEnrollment);
    assert.equal(await prepareFor(unlisted),null);
    assert.equal((await getDelivery(shopId,secondEnrollment)).attempts,0);
    await authorize(owner,shopId,secondEnrollment);

    const wrongShop = await create(other,phone);
    assert.equal(await prepareFor(await claim(other,wrongShop)),null);
    assert.equal((await getDelivery(other,wrongShop)).attempts,0);
    const pastCutoff = await create(shopId,phone);
    assert.equal(await prepareFor(await claim(shopId,pastCutoff),shopId,new Date(Date.now()+1000).toISOString()),null);
    assert.equal((await getDelivery(shopId,pastCutoff)).last_error,"Event outside approved activation window");

    for (const number of [phone,secondPhone]) {
      const fresh = await create(shopId,number);
      const lease = await claim(shopId,fresh);
      const payloads = await Promise.all([prepareFor(lease),prepareFor(lease)]);
      const [authorized] = payloads.filter(Boolean);
      assert.equal(payloads.filter(Boolean).length,1);
      assert.equal(authorized.pilot_authorized,true);
      assert.equal(authorized.phone,number);
      assert.equal((await getDelivery(shopId,fresh)).attempts,1);
      await finish(lease,"accepted","wamid."+randomUUID());
    }

    const optedOut = await create(shopId,secondPhone);
    const optedOutLease = await claim(shopId,optedOut);
    await consent(v,shopId,[]);
    assert.equal(await prepareFor(optedOutLease),null);
    assert.equal((await getDelivery(shopId,optedOut)).attempts,0);
    const stopped = await create(shopId,phone);
    const stoppedLease = await claim(shopId,stopped);
    await db().query("select public.notification_stop($1,'whatsapp',$2)",[randomUUID(),phone]);
    assert.equal(await prepareFor(stoppedLease),null);
    assert.equal((await getDelivery(shopId,stopped)).attempts,0);
    await assert.rejects(authorize(owner,shopId,enrollment),/consent/i);
    await consent(u,shopId);
    const afterStop = await create(shopId,phone);
    const afterStopLease = await claim(shopId,afterStop);
    assert.equal(await prepareFor(afterStopLease),null);
    assert.equal((await getDelivery(shopId,afterStop)).status,"suppressed");
    assert.equal((await getDelivery(shopId,afterStop)).attempts,0);

    await consent(v,shopId);
    const revoked = await create(shopId,secondPhone);
    const revokedLease = await claim(shopId,revoked);
    const sourceNumber = Number(await orderNo(secondEnrollment));
    const id = (await view(owner,shopId)).recipients.find(r=>r.order_number===sourceNumber).id;
    await request(owner,"select public.revoke_whatsapp_pilot_recipient($1,$2)",[other,id]);
    assert.equal((await view(owner,shopId)).recipients.length,2);
    await request(owner,"select public.revoke_whatsapp_pilot_recipient($1,$2)",[shopId,id]);
    assert.equal(await prepareFor(revokedLease),null);
    assert.equal((await getDelivery(shopId,revoked)).attempts,0);
    await authorize(owner,shopId,secondEnrollment);
    const paused = await create(shopId,secondPhone);
    const pausedLease = await claim(shopId,paused);
    await assert.rejects(request(v,"select public.pause_whatsapp_pilot($1)",[shopId]),/owner|role/i);
    await request(owner,"select public.pause_whatsapp_pilot($1)",[shopId]);
    assert.equal(await prepareFor(pausedLease),null);
    assert.equal((await getDelivery(shopId,paused)).attempts,0);
    assert.equal((await view(owner,shopId)).paused,true);
  });

  test("automatic boutique enrollment is atomic, honors future-order scope and drives accurate pilot status", async () => {
    const setup = async (name, automatic) => {
      const id = await request(owner,"select public.onboard_business($1,$2) value",[randomUUID(),{
        owner_name:"Owner",name,address:"Market",category:"Boutique & Tailoring",contact:"9876543210",
      }]);
      await configure(id);
      await db().query("update queue_private.subscriptions set plan='pro' where business_id=$1",[id]);
      await db().query(`insert into queue_private.whatsapp_pilots
        (business_id,paused,automatic_enrollment,live_event_floor,daily_attempt_limit,monthly_reservation_limit_paise)
        values($1,false,$2,now()-interval '1 minute',2,300)`,[id,automatic]);
      return id;
    };
    const shopId=await setup("Automatic pilot",true);
    const other=await setup("Separate boutique",false);
    const u=await person(), v=await person(), w=await person();
    await db().query(`update auth.users set phone='919'||right(phone,9) where id=any($1::uuid[])`,[[u,v,w]]);
    const phoneOf=async id=>"+"+(await db().query("select phone from auth.users where id=$1",[id])).rows[0].phone;
    const phone=await phoneOf(u), second=await phoneOf(v), third=await phoneOf(w);
    const create=(business,number,details={},key=randomUUID())=>request(owner,"select public.create_service_order($1,$2,$3) value",[
      business,key,{name:"Customer",phone:number,category:"Boutique & Tailoring",description:"Alteration",date:"2031-05-01",
        estimate:0,advance:0,...details},
    ]);
    const view=async id=>(await db().query("select * from queue_private.order_whatsapp_consent where order_id=$1",[id])).rows[0];
    const dashboard=()=>request(owner,"select public.whatsapp_pilot_dashboard($1) value",[shopId]);
    const getDelivery=async (business,id)=>(await rows(business)).find(r=>r.order_id===id);
    const cutoff=(await db().query("select now()-interval '1 minute' as cutoff")).rows[0].cutoff;

    await assert.rejects(create(shopId,phone,{whatsapp_consent:true,items:[{label:"",detail:"Invalid"}]}),/check constraint/);
    assert.equal((await dashboard()).recipients.length,0);
    assert.equal((await rows(shopId)).length,0);
    assert.equal((await db().query("select count(*)::int as n from queue_private.service_orders where business_id=$1",[shopId])).rows[0].n,0);
    assert.equal(await view(await create(shopId,phone)),undefined);
    assert.equal((await rows(shopId)).length,0);

    const key=randomUUID();
    const [first,repeated]=await Promise.all([create(shopId,phone,{whatsapp_consent:true},key),create(shopId,phone,{whatsapp_consent:true},key)]);
    assert.equal(first,repeated);
    const evidence=await view(first);
    assert.equal(evidence.scope,"order_and_future");
    assert.equal(evidence.source,"Owner attestation");
    assert.equal(evidence.recorded_by,owner);
    assert.ok(evidence.consented_at instanceof Date);
    const data=await dashboard();
    assert.equal(data.automatic_enrollment,true);
    assert.equal(data.recipients.length,1);
    assert.equal(data.today.pending,1);
    assert.equal(data.status,"unhealthy");
    await assert.rejects(request(owner,"select public.report_boutique_whatsapp_worker($1,'live')",[shopId]),/permission denied/);
    for(const mode of ["sandbox","live","unhealthy"]){
      await db().query("select public.report_boutique_whatsapp_worker($1,$2)",[shopId,mode]);
      assert.equal((await dashboard()).status,mode);
    }
    await db().query("select public.report_boutique_whatsapp_worker($1,'live')",[shopId]);
    await db().query("update queue_private.whatsapp_pilots set worker_checked_at=now()-interval '4 minutes' where business_id=$1",[shopId]);
    assert.equal((await dashboard()).status,"unhealthy");
    const firstJob=await getDelivery(shopId,first);
    const firstLease=(await claimAll()).find(lease=>lease.job===firstJob.id);
    const authorized=(await db().query("select public.prepare_boutique_pilot_notification($1,$2,$3,$4) as job",
      [firstLease.job,firstLease.claim,shopId,cutoff])).rows[0].job;
    assert.equal(authorized.template,"boutique.order_created");
    assert.equal(authorized.phone,phone);
    assert.equal(authorized.pilot_authorized,true);
    const providerRef="wamid."+randomUUID();
    await finish(firstLease,"accepted",providerRef);
    await db().query("select public.notification_receipt($1,'whatsapp',$2,'delivered',null)",[firstLease.job,providerRef]);
    assert.deepEqual((await dashboard()).today,{sent:1,delivered:1,pending:0,failed:0});

    const reused=await create(shopId,phone);
    assert.equal((await view(reused)).inherited_from,first);
    assert.equal((await view(reused)).consented_at.getTime(),evidence.consented_at.getTime());
    const separate=await create(other,phone,{whatsapp_consent:true});
    assert.equal((await view(separate)).scope,"order");
    assert.equal(await view(await create(other,phone)),undefined);
    assert.equal((await request(owner,"select public.whatsapp_pilot_dashboard($1) value",[other])).recipients.length,0);
    const orderOnly=await create(shopId,second,{whatsapp_consent_source:"In person"});
    assert.equal((await view(orderOnly)).scope,"order");
    const noReuse=await create(shopId,second);
    assert.equal(await view(noReuse),undefined);
    assert.equal(await getDelivery(shopId,noReuse),undefined);

    const revoked=data.recipients[0].id;
    await request(owner,"select public.revoke_whatsapp_pilot_recipient($1,$2)",[shopId,revoked]);
    const afterRevoke=await create(shopId,phone,{whatsapp_consent:true});
    assert.equal(await getDelivery(shopId,afterRevoke),undefined);
    await consent(v,shopId,[]);
    const afterOptOut=await create(shopId,second,{whatsapp_consent:true});
    assert.equal(await getDelivery(shopId,afterOptOut),undefined);
    await consent(v,shopId);
    await request(owner,"select public.change_service_order($1,$2,$3,1,'ready','{}')",[shopId,orderOnly,randomUUID()]);
    assert.ok(!(await rows(shopId)).some(r=>r.order_id===orderOnly&&r.event_type==="order_ready"));
    await db().query("select public.notification_stop($1,'whatsapp',$2)",[randomUUID(),third]);
    const afterStop=await create(shopId,third,{whatsapp_consent:true});
    assert.equal(await getDelivery(shopId,afterStop),undefined);
    assert.equal(await view(await create(shopId,third)),undefined);
    assert.equal((await dashboard()).recipients.length,1);

    const foreign=await create(shopId,"+12025550123",{whatsapp_consent:true});
    const foreignJob=await getDelivery(shopId,foreign);
    const foreignLease=(await claimAll()).find(lease=>lease.job===foreignJob.id);
    const prepare=(lease,after=cutoff)=>db().query("select public.prepare_boutique_pilot_notification($1,$2,$3,$4) as job",
      [lease.job,lease.claim,shopId,after]).then(result=>result.rows[0].job);
    assert.equal(await prepare(foreignLease),null);
    assert.equal((await getDelivery(shopId,foreign)).last_error,"Pilot requires an Indian mobile number");
    const india=await create(shopId,"+919870000011",{whatsapp_consent:true});
    const another=await create(shopId,"+919870000012",{whatsapp_consent:true});
    const dailyJobs=await Promise.all([getDelivery(shopId,india),getDelivery(shopId,another)]);
    const dailyLeases=(await claimAll()).filter(lease=>dailyJobs.some(job=>job.id===lease.job));
    const results=await Promise.all(dailyLeases.map(lease=>prepare(lease)));
    assert.equal(results.filter(Boolean).length,1);
    const sentLease=dailyLeases[results.findIndex(Boolean)];
    assert.equal(await prepare(sentLease),null);
    await finish(sentLease,"dead_letter");
    const limited=dailyLeases[results.indexOf(null)];
    const blocked=(await rows(shopId)).find(row=>row.id===limited.job);
    assert.equal(blocked.attempts,0);
    assert.equal(blocked.status,"suppressed");
    assert.match(blocked.last_error,/daily message limit/);
    assert.deepEqual((await dashboard()).limits,{attempts:2,daily_limit:2,limited:1,reserved_paise:200,monthly_limit_paise:300});
    assert.equal((await dashboard()).today.failed,1);

    await db().query(`update queue_private.whatsapp_pilots set daily_attempt_limit=100,
      monthly_reservation_limit_paise=215,attempt_reservation_paise=15 where business_id=$1`,[shopId]);
    const monthlyOrders=await Promise.all([
      create(shopId,"+919870000013",{whatsapp_consent:true}),
      create(shopId,"+919870000015",{whatsapp_consent:true}),
    ]);
    const monthlyJobs=await Promise.all(monthlyOrders.map(id=>getDelivery(shopId,id)));
    const monthlyLeases=(await claimAll()).filter(lease=>monthlyJobs.some(job=>job.id===lease.job));
    assert.equal(monthlyLeases.length,2);
    const monthlyResults=await Promise.all(monthlyLeases.map(lease=>prepare(lease)));
    assert.equal(monthlyResults.filter(Boolean).length,1);
    await finish(monthlyLeases[monthlyResults.findIndex(Boolean)],"dead_letter");
    assert.equal((await rows(shopId)).find(row=>row.id===monthlyLeases[monthlyResults.indexOf(null)].job).attempts,0);
    assert.deepEqual((await dashboard()).limits,{attempts:3,daily_limit:100,limited:2,reserved_paise:215,monthly_limit_paise:215});
    assert.equal((await db().query("select attempt_reservation_paise from queue_private.whatsapp_pilots where business_id=$1",[other])).rows[0].attempt_reservation_paise,100);

    await db().query(`update queue_private.whatsapp_pilots set monthly_reservation_limit_paise=50000 where business_id=$1`,[shopId]);
    await db().query(`update queue_private.whatsapp_pilot_usage set attempts=99,reserved_paise=reserved_paise+96*15
      where business_id=$1 and local_day=(now() at time zone 'Asia/Kolkata')::date`,[shopId]);
    const nextOrders=await Promise.all([
      create(shopId,"+919870000016",{whatsapp_consent:true}),
      create(shopId,"+919870000017",{whatsapp_consent:true}),
    ]);
    const nextJobs=await Promise.all(nextOrders.map(id=>getDelivery(shopId,id)));
    const nextLeases=(await claimAll()).filter(lease=>nextJobs.some(job=>job.id===lease.job));
    const nextResults=await Promise.all(nextLeases.map(lease=>prepare(lease)));
    assert.equal(nextResults.filter(Boolean).length,1);
    await finish(nextLeases[nextResults.findIndex(Boolean)],"dead_letter");
    assert.deepEqual((await dashboard()).limits,{attempts:100,daily_limit:100,limited:3,reserved_paise:1670,monthly_limit_paise:50000});

    const beforeFloor=await create(shopId,"+919870000014",{whatsapp_consent:true});
    const historical=await getDelivery(shopId,beforeFloor);
    await db().query("update queue_private.whatsapp_pilots set live_event_floor=clock_timestamp() where business_id=$1",[shopId]);
    assert.equal(await prepare((await claimAll()).find(lease=>lease.job===historical.id)),null);
    assert.match((await getDelivery(shopId,beforeFloor)).last_error,/activation window/);
    const access=(await db().query(`select
      has_function_privilege('service_role','queue_private.prepare_boutique_pilot_notification(uuid,uuid,uuid,timestamptz)','execute') as bypass,
      has_table_privilege('authenticated','queue_private.whatsapp_pilot_usage','select') as ledger`)).rows[0];
    assert.deepEqual(access,{bypass:false,ledger:false});
    await request(owner,"select public.pause_whatsapp_pilot($1)",[shopId]);
    assert.equal((await dashboard()).status,"paused");
    for(const lease of await claimAll()) await finish(lease,"sandbox");
  });
  test("WhatsApp budget resets by the India calendar while preserving prior reservations", async () => {
    const {id}=await orderShop();
    await db().query("insert into queue_private.whatsapp_pilots(business_id) values($1)",[id]);
    const budget=async at=>(await db().query(`select local_day::text as day,daily_attempts,daily_limited,
      monthly_reserved_paise::int as reserved from queue_private.whatsapp_pilot_budget($1,$2)`,[id,at])).rows[0];
    await db().query(`insert into queue_private.whatsapp_pilot_usage(business_id,local_day,attempts,reserved_paise,limited)
      values($1,'2030-12-31',20,2000,2)`,[id]);
    assert.deepEqual(await budget("2030-12-31T18:29:59Z"),{day:"2030-12-31",daily_attempts:20,daily_limited:2,reserved:2000});
    assert.deepEqual(await budget("2030-12-31T18:30:00Z"),{day:"2031-01-01",daily_attempts:0,daily_limited:0,reserved:0});
    await db().query(`insert into queue_private.whatsapp_pilot_usage(business_id,local_day,attempts,reserved_paise)
      values($1,'2031-01-01',3,45)`,[id]);
    assert.deepEqual(await budget("2031-01-01T18:29:59Z"),{day:"2031-01-01",daily_attempts:3,daily_limited:0,reserved:45});
    assert.deepEqual(await budget("2031-01-01T18:30:00Z"),{day:"2031-01-02",daily_attempts:0,daily_limited:0,reserved:45});
    await assert.rejects(request(owner,"select * from queue_private.whatsapp_pilot_budget($1,now())",[id]),/permission denied/);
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

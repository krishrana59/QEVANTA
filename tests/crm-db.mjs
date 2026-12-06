import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { crmDirectory, crmProfile, crmSnapshot, crmSnapshots } from "../src/lib/crm.ts";

export function crmTests({ db, request, shop, owner, guest }) {
  const call = (actor, sql, args) => request(actor, "select public." + sql + " value", args);
  const boutique = async () => call(owner,"onboard_business($1,$2)",[randomUUID(),{
    name:"Local Tailoring",owner_name:"Owner",address:"Market Road",contact:"9876543210",category:"Boutique & Tailoring",
  }]);
  const save = (id, details, customer=null, revision=null) =>
    call(owner,"crm_save_customer($1,$2,$3,$4)",[id,customer,revision,details]);
  const read = async (id, customer) => crmProfile.parse(await call(owner,"crm_read($1,'profile',$2)",[id,customer]));
  const order = (id, details, key=randomUUID()) => call(owner,"create_service_order($1,$2,$3)",[id,key,{
    name:"Sana Malik",phone:"+919812345678",description:"Blouse fitting",date:"2031-05-03",
    estimate:240000,advance:50000,...details,
  }]);
  const contact = {name:"Sana Malik",phone:"98123 45678",notes:"Prefers a loose fit"};

  test("tenant customer identity normalizes phones, distinguishes shared numbers and never grants consent",async()=>{
    const id=await boutique(), other=await boutique();
    const [one,two]=await Promise.allSettled([save(id,contact),save(id,{...contact,name:" sana  MALIK "})]);
    assert.equal([one,two].filter(x=>x.status==="fulfilled").length,1);
    const sana=[one,two].find(x=>x.status==="fulfilled").value;
    await assert.rejects(save(id,{name:"Mina",phone:contact.phone}),/shared/);
    const mina=await save(id,{name:"Mina",phone:contact.phone,shared_phone:true});
    assert.notEqual(sana,mina);
    await save(other,{name:"Other customer",phone:contact.phone});
    const matches=await call(owner,"crm_find_customers($1,$2)",[id,"+91 (98123) 45678"]);
    assert.deepEqual(new Set(matches.map(c=>c.id)),new Set([sana,mina]));
    assert.equal((await read(id,sana)).contact.phone,"+919812345678");
    assert.equal((await read(id,sana)).consent,"not_recorded");
    await assert.rejects(call(guest,"crm_find_customers($1,$2)",[id,contact.phone]),/access/);
    await assert.rejects(call(null,"crm_read($1,'directory')",[id]),/permission/);
    await assert.rejects(read(other,sana),/unavailable/);
    await assert.rejects(request(owner,"select * from queue_private.crm_customers",[]),/permission/);
    await save(id,{...contact,notes:"Private fit preference",whatsapp_consent:true},sana,1);
    await assert.rejects(save(id,contact,sana,1),/changed/);
    await call(owner,"crm_archive_customer($1,$2,2,true)",[id,sana]);
    assert.ok((await read(id,sana)).contact.archived_at);
    await assert.rejects(save(id,contact),/already/);
    const archived=crmDirectory.parse(await call(owner,"crm_read($1,'directory',null,'','archived')",[id]));
    assert.equal(archived.rows[0].id,sana);
    await call(owner,"crm_archive_customer($1,$2,3,false)",[id,sana]);
    assert.equal((await read(id,sana)).contact.archived_at,null);
    assert.equal((await db().query("select count(*)::int n from queue_private.notify_deliveries where business_id=$1",[id])).rows[0].n,0);
  });

  test("CRM directory searches and sorts across all matching contacts before paginating",async()=>{
    const id=await boutique(), other=await boutique();
    await db().query(`insert into queue_private.crm_customers(business_id,name,phone,email,created_at)
      select $1,'Customer '||lpad(n::text,2,'0'),'+919000000'||lpad(n::text,3,'0'),
        'family'||n||'@example.test',now()-make_interval(days=>n)
      from generate_series(1,30) n`,[id]);
    await save(other,{name:"Customer 99",phone:"9000000050"});
    const page=async(number,term="",bucket="active")=>crmDirectory.parse(await call(owner,
      "crm_read($1,'directory',null,$2,$3,$4,'name')",[id,term,bucket,number]));
    const first=await page(0), second=await page(1);
    assert.equal(first.total,30);
    assert.equal(first.rows.length,25);
    assert.equal(first.rows[0].name,"Customer 01");
    assert.equal(first.rows[0].total_orders,0);
    assert.equal(first.rows[0].outstanding_paise,0);
    assert.equal(first.rows[0].last_order_at,null);
    assert.deepEqual(second.rows.map(row=>row.name),["Customer 26","Customer 27","Customer 28","Customer 29","Customer 30"]);
    assert.equal((await page(0,"+91 9000000030")).rows[0].name,"Customer 30");
    assert.equal((await page(0,"family5@example.test")).total,1);
    assert.equal((await page(0,"","returning")).total,0);
  });

  test("CRM snapshots, payment totals and explicitly reviewed historical orders retain their original data",async()=>{
    const id=await boutique(), other=await boutique();
    const customer=await save(id,contact), stranger=await save(other,contact);
    const saveMeasure=(target,profile,expected,fields)=>call(owner,"crm_save_measurement($1,$2,$3,$4,$5)",[
      id,target,profile,expected,{label:"Blouse",unit:"cm",fields,notes:"Final cut"},
    ]);
    const profile=await saveMeasure(customer,null,null,{Chest:92,Waist:70});
    await assert.rejects(saveMeasure(customer,profile,1,{Chest:-2}),/measurement/);
    await assert.rejects(order(id,{phone:"+919812345679",crm:{mode:"existing",customer}}),/name or phone/);
    await assert.rejects(order(id,{crm:{mode:"existing",customer:stranger}}),/name or phone/);
    const key=randomUUID(), details={crm:{mode:"existing",customer,measurement:{id:profile,version:1}}};
    const ticket=await order(id,details,key);
    assert.equal(await order(id,details,key),ticket);
    await saveMeasure(customer,profile,1,{Chest:94,Waist:71});
    assert.equal(crmSnapshot.parse(await call(owner,"crm_read($1,'snapshot',$2)",[id,ticket])).fields.Chest,92);
    const before=await read(id,customer);
    assert.equal(before.measurements[0].fields.Chest,94);
    assert.equal(before.measurements[0].history.length,2);
    assert.equal(before.totals.received,50000);
    const legacy=await order(id,{});
    assert.equal((await read(id,customer)).unlinked[0].id,legacy);
    await call(owner,"crm_link_history($1,$2,'order',$3)",[id,customer,legacy]);
    await assert.rejects(call(owner,"crm_link_history($1,$2,'order',$3)",[id,customer,legacy]),/already linked/);
    await db().query(`insert into queue_private.upi_payments(id,business_id,order_id,amount,status,submitted_by,verified_by,verified_at)
      values(gen_random_uuid(),$1,$2,22000,'confirmed',$3,$3,now()),(gen_random_uuid(),$1,$2,9000,'pending',$3,null,null)`,[id,ticket,owner]);
    await save(id,{...contact,phone:"9812345000"},customer,1);
    const after=await read(id,customer);
    assert.deepEqual(after.totals,{orders:2,value:480000,received:122000,outstanding:358000});
    const directory=crmDirectory.parse(await call(owner,"crm_read($1,'directory')",[id]));
    assert.equal(directory.rows[0].total_orders,2);
    assert.equal(directory.rows[0].outstanding_paise,358000);
    assert.equal(directory.rows[0].last_order_at,after.latest_at);
    const historical=(await db().query("select customer_phone,customer_name from queue_private.service_orders where id=$1",[legacy])).rows[0];
    assert.deepEqual(historical,{customer_phone:"+919812345678",customer_name:contact.name});
    assert.equal(await call(owner,"crm_read($1,'snapshot',$2)",[other,ticket]),null);
    await db().query("update queue_private.subscriptions set suspended=true where business_id=$1",[id]);
    await assert.rejects(read(id,customer),/suspended/);
  });

  test("first order, customer and optional measurement snapshot commit or roll back together",async()=>{
    const id=await boutique();
    const draft={label:"Kurta",unit:"in",fields:{Shoulder:15,"Sleeve length":18},notes:"Extra ease"};
    await assert.rejects(order(id,{crm:{mode:"new",measurement_draft:{...draft,fields:{Shoulder:-1}}}}),/measurement/);
    assert.deepEqual(await call(owner,"crm_find_customers($1,$2)",[id,contact.phone]),[]);
    const key=randomUUID(), details={crm:{mode:"new",measurement_draft:draft}};
    const ticket=await order(id,details,key);
    assert.equal(await order(id,details,key),ticket);
    const [customer]=await call(owner,"crm_find_customers($1,$2)",[id,contact.phone]);
    const before=await read(id,customer.id);
    assert.equal(before.totals.orders,1);
    assert.equal(before.measurements.length,1);
    const snapshot=crmSnapshot.parse(await call(owner,"crm_read($1,'snapshot',$2)",[id,ticket]));
    assert.deepEqual(snapshot.fields,draft.fields);
    assert.equal(snapshot.version,1);
    const unlinked=await order(id,{crm:{mode:"unlinked"}});
    assert.equal((await read(id,customer.id)).totals.orders,1);
    assert.equal(await call(owner,"crm_read($1,'snapshot',$2)",[id,unlinked]),null);
    assert.equal((await db().query("select count(*)::int n from queue_private.notify_deliveries where business_id=$1",[id])).rows[0].n,0);
  });

  test("orders pin multiple saved and new garment versions without changing earlier orders",async()=>{
    const id=await boutique(), other=await boutique();
    const customer=await save(id,contact), outsider=await save(other,contact);
    const garment=(label,fields)=>({label,unit:"cm",fields,notes:"Private fitting details"});
    const make=async(shop,person,label)=>call(owner,"crm_save_measurement($1,$2,null,null,$3)",[
      shop,person,garment(label,{Shoulder:40}),
    ]);
    const blouse=await make(id,customer,"Blouse");
    const trousers=await make(id,customer,"Trousers");
    const foreign=await make(other,outsider,"Foreign profile");
    const old=await order(id,{crm:{mode:"existing",customer,measurement:{id:blouse,version:1}}});
    const selection=[{profile:{id:blouse,version:1}},{profile:{id:trousers,version:1}},{draft:garment("Kurta",{Chest:92})}];
    const key=randomUUID(), details={crm:{mode:"existing",customer,measurements:selection}};
    const [ticket,retry]=await Promise.all([order(id,details,key),order(id,details,key)]);
    assert.equal(retry,ticket);
    const snapshots=async(shop,ticketId)=>crmSnapshots.parse(await call(owner,"crm_read($1,'snapshots',$2)",[shop,ticketId]));
    assert.deepEqual((await snapshots(id,ticket)).map(item=>item.label),["Blouse","Trousers","Kurta"]);
    assert.deepEqual((await snapshots(id,old)).map(item=>item.label),["Blouse"]);
    assert.equal((await read(id,customer)).measurements.length,3);
    await call(owner,"crm_save_measurement($1,$2,$3,1,$4)",[id,customer,blouse,garment("Updated blouse",{Shoulder:43})]);
    assert.equal((await snapshots(id,ticket))[0].fields.Shoulder,40);
    assert.equal(crmSnapshot.parse(await call(owner,"crm_read($1,'snapshot',$2)",[id,old])).version,1);
    assert.deepEqual(await snapshots(other,ticket),[]);
    await assert.rejects(order(id,{crm:{mode:"existing",customer,measurements:[selection[2],{profile:{id:foreign,version:1}}]}}),/belonging/);
    await assert.rejects(order(id,{crm:{mode:"existing",customer,measurements:[selection[2],selection[0],selection[0]]}}),/distinct/);
    await assert.rejects(order(id,{crm:{mode:"unlinked",measurements:[selection[2]]}}),/linked customer/);
    await assert.rejects(order(id,{crm:{mode:"existing",customer,measurements:Array(31).fill(selection[2])}}),/up to 30/);
    assert.equal((await read(id,customer)).measurements.length,3);
    assert.equal((await read(id,customer)).totals.orders,2);
    await call(owner,"crm_archive_customer($1,$2,1,true)",[id,customer]);
    await assert.rejects(order(id,details),/no longer matches/);
    assert.equal((await snapshots(id,ticket)).length,3);
  });

  test("verified public tracking excludes CRM records and financial totals follow the verified payment ledger",async()=>{
    const id=await boutique(), other=await boutique();
    const {rows:[account]}=await db().query("select '+'||ltrim(phone,'+') phone from auth.users where id=$1",[guest]);
    const first={...contact,phone:account.phone,notes:"CRM fitting note: private"};
    const customer=await save(id,first);
    const ticket=await order(id,{phone:account.phone,internal_note:"Private order note",customer_note:"Pickup after 4 PM",crm:{
      mode:"existing",customer,measurements:[{draft:{label:"Private fit profile",unit:"in",fields:{Shoulder:16},notes:"Private fit note"}}],
    }});
    const readOrder=await call(guest,"service_order_detail(null,$1)",[ticket]);
    assert.deepEqual(readOrder.notes.map(note=>note.body),["Pickup after 4 PM"]);
    const payload=JSON.stringify(readOrder);
    assert.ok(!/Private fit|Private order note|CRM fitting note|crm_customer|measurement/i.test(payload));
    for (const actor of [guest,null]) {
      await assert.rejects(call(actor,"crm_read($1,'snapshots',$2)",[id,ticket]),/access|permission/);
      await assert.rejects(call(actor,"crm_read($1,'profile',$2)",[id,customer]),/access|permission/);
      await assert.rejects(request(actor,"select * from queue_private.crm_order_measurements"),/permission/);
    }
    const qr="iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aF9sAAAAASUVORK5CYII=";
    await call(owner,"save_upi_qr($1,$2)",[id,qr]);
    const report=(amount,ref)=>call(guest,"report_upi_payment($1,$2,$3,$4)",[ticket,randomUUID(),amount,ref]);
    const key=randomUUID();
    await call(guest,"report_upi_payment($1,$2,$3,$4)",[ticket,key,22000,"CRM CONFIRMED"]);
    assert.equal((await read(id,customer)).totals.received,50000);
    await assert.rejects(call(owner,"review_upi_payment($1,$2,true)",[other,key]));
    await call(owner,"review_upi_payment($1,$2,true)",[id,key]);
    await report(9000,"CRM PENDING");
    const ownLedger=await call(owner,"order_payments($1,true)",[ticket]);
    assert.equal(ownLedger.received,72000);
    assert.equal(ownLedger.balance,168000);
    assert.deepEqual((await read(id,customer)).totals,{orders:1,value:240000,received:ownLedger.received,outstanding:ownLedger.balance});
    const directory=crmDirectory.parse(await call(owner,"crm_read($1,'directory')",[id]));
    assert.equal(directory.rows[0].outstanding_paise,ownLedger.balance);
  });

  test("reviewed previous orders use exact identity and link atomically without consent side effects",async()=>{
    const id=await boutique(), other=await boutique();
    const legacy=await order(id,{});
    const link={history:{kind:"order",id:legacy}};
    await assert.rejects(save(id,{...contact,...link,phone:"9812345000"}),/do not match/);
    await assert.rejects(save(other,{...contact,...link}),/do not match/);
    assert.deepEqual(await call(owner,"crm_find_customers($1,$2)",[other,contact.phone]),[]);
    assert.equal((await call(owner,"crm_read($1,'history',null,'','visits')",[id])).total,0);
    assert.equal((await call(owner,"crm_read($1,'history',null,'','orders')",[id])).total,1);
    const customer=await save(id,{...contact,...link});
    const profile=await read(id,customer);
    assert.equal(profile.orders[0].id,legacy);
    assert.equal(profile.consent,"not_recorded");
    assert.equal((await call(owner,"crm_read($1,'history',null,'','orders')",[id])).total,0);
    assert.equal((await db().query("select count(*)::int n from queue_private.notify_deliveries where business_id=$1",[id])).rows[0].n,0);
  });

  test("CRM future consent stays with the confirmed person even on a shared number",async()=>{
    const id=await boutique();
    await db().query("insert into queue_private.whatsapp_pilots(business_id,automatic_enrollment,paused,live_event_floor,daily_attempt_limit,monthly_reservation_limit_paise) values($1,true,false,now()-interval '1 minute',20,30000)",[id]);
    await call(owner,"configure_notifications($1,array['whatsapp'],10,2,15,'standard')",[id]);
    const sana=await save(id,contact), mina=await save(id,{name:"Mina",phone:contact.phone,shared_phone:true});
    const confirmed=await order(id,{crm:{mode:"existing",customer:sana},whatsapp_consent:true});
    const returning=await order(id,{crm:{mode:"existing",customer:sana}});
    const shared=await order(id,{name:"Mina",crm:{mode:"existing",customer:mina}});
    const unlinked=await order(id,{crm:{mode:"unlinked"}});
    const sentJobs=(await db().query("select order_id from queue_private.notify_deliveries where business_id=$1",[id])).rows.map(x=>x.order_id);
    assert.deepEqual(new Set(sentJobs),new Set([confirmed,returning]));
    assert.ok(!sentJobs.includes(shared)&&!sentJobs.includes(unlinked));
    assert.equal((await read(id,mina)).consent,"not_recorded");
    const recipient=(await db().query("select id from queue_private.whatsapp_pilot_recipients where business_id=$1",[id])).rows[0].id;
    await call(owner,"revoke_whatsapp_pilot_recipient($1,$2)",[id,recipient]);
    const stopped=await order(id,{crm:{mode:"existing",customer:sana}});
    assert.equal((await read(id,sana)).consent,"opted_out");
    assert.equal((await db().query("select count(*)::int n from queue_private.notify_deliveries where order_id=$1",[stopped])).rows[0].n,0);
  });

  test("queue history is reviewed with the correct name and fingerprint, and non-tailors cannot save measurements",async()=>{
    const s=await shop();
    const customer=await save(s.id,contact);
    const wrong=await save(s.id,{name:contact.name,phone:"9810001234"});
    const token=await call(guest,"join_contact_queue($1,$2,$3,$4,$5)",[
      s.id,s.service,randomUUID(),contact.name,"9812345678",
    ]);
    const list=await call(owner,"crm_read($1,'history')",[s.id]);
    assert.equal(list.rows[0].phone,null);
    await assert.rejects(call(owner,"crm_link_history($1,$2,'queue',$3)",[s.id,wrong,token]),/do not match/);
    await call(owner,"crm_link_history($1,$2,'queue',$3)",[s.id,customer,token]);
    assert.equal((await read(s.id,customer)).visits[0].id,token);
    const directory=crmDirectory.parse(await call(owner,"crm_read($1,'directory')",[s.id]));
    const row=directory.rows.find(row=>row.id===customer);
    assert.equal(row.queue_visits,1);
    assert.ok(row.last_visit_at);
    assert.equal(row.total_orders,0);
    await assert.rejects(call(owner,"crm_save_measurement($1,$2,null,null,$3)",[
      s.id,customer,{label:"Coat",unit:"in",fields:{Chest:40}},
    ]),/tailoring/);
  });
}

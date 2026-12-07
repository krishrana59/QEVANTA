import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {test} from "node:test";
import {financeCsv,financeReportCsv,financeOutstanding,financeOverview,financeTransactions} from "../src/lib/finance.ts";

export function financeTests({db,request,shop,owner,guest,person}) {
  const call=(actor,fn,args)=>request(actor,"select public."+fn+" value",args);
  const today=async zone=>(await db().query("select (now() at time zone $1)::date::text today", [zone])).rows[0].today;
  const boutique=async(actor=owner)=>call(actor,"onboard_business($1,$2)",[randomUUID(),{
    name:"Finance boutique",category:"Boutique & Tailoring",owner_name:"Fixture owner",address:"Market Road",contact:"9876543210",
  }]);
  const write=(id,details,key=randomUUID(),actor=owner)=>call(actor,"finance_record($1,$2,$3)",[id,key,details]);
  const overview=async(id,period="today",from=null,to=null)=>financeOverview.parse(
    await call(owner,"finance_overview($1,$2,$3,$4)",[id,period,from,to]));
  const list=async(id,filters={})=>financeTransactions.parse(await call(owner,"finance_list($1,'transactions',$2)",[id,filters]));
  const outstanding=async(id,view="orders",filters={})=>financeOutstanding.parse(await call(owner,"finance_list($1,$2,$3)",[id,view,filters]));
  const qr="iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aF9sAAAAASUVORK5CYII=";

  test("finance reuses advances and confirmed UPI claims, serializes receipts, and updates the CRM and order balance",async()=>{
    const id=await boutique(), other=await boutique();
    const phone=(await db().query("select '+'||ltrim(phone,'+') phone from auth.users where id=$1",[guest])).rows[0].phone;
    const date=(await overview(id)).today;
    const args={name:"Sana",phone,date,description:"Fitting",estimate:100000,advance:20000,
      advance_method:"upi",advance_reference:"BANK-ADVANCE-A",crm:{mode:"new"}};
    const order=(tenant,payload,key=randomUUID())=>call(owner,"create_service_order($1,$2,$3)",[tenant,key,payload]);
    const key=randomUUID(), ticket=await order(id,args,key);
    assert.equal(await order(id,args,key),ticket);
    await assert.rejects(order(id,{...args,crm:{mode:"unlinked"}}),/reference is already recorded/);
    await order(other,{...args,crm:{mode:"unlinked"}});
    await call(owner,"save_upi_qr($1,$2)",[id,qr]);
    const report=async(amount,ref)=>{
      const payment=randomUUID();
      await call(guest,"report_upi_payment($1,$2,$3,$4)",[ticket,payment,amount,ref]);
      return payment;
    };
    const review=(payment,approved)=>call(owner,"review_upi_payment($1,$2,$3)",[id,payment,approved]);
    const repeated=await report(20000,"bank-advance-a");
    assert.equal((await overview(id)).totals.received,20000);
    await assert.rejects(review(repeated,true),/reference is already recorded/);
    await review(repeated,false);
    const payment=await report(20000,"BANK-ORDER-B");
    await Promise.all([review(payment,true),review(payment,true)]);
    const receipt={action:"receipt",order:ticket,date,amount:30000,method:"cash"};
    const receiptKey=randomUUID();
    const [first,second]=await Promise.all([write(id,receipt,receiptKey),write(id,receipt,receiptKey)]);
    assert.equal(first,second);
    await assert.rejects(write(id,{...receipt,amount:30001},receiptKey),/already used/);
    const races=await Promise.allSettled([write(id,{...receipt,amount:20000}),write(id,{...receipt,amount:20000})]);
    assert.equal(races.filter(x=>x.status==="fulfilled").length,1);
    await assert.rejects(write(id,{...receipt,amount:200,method:"upi",reference:"bank-order-b"}),/already recorded/);
    const refund={action:"refund",date,method:"upi",reason:"Partial return",target:payment,target_kind:"upi",amount:12000};
    const refunds=await Promise.allSettled([write(id,refund),write(id,refund)]);
    assert.equal(refunds.filter(x=>x.status==="fulfilled").length,1);
    await write(id,{action:"reverse_receipt",date,target:first,target_kind:"receipt",reason:"Cash entered in error"});
    const reportTotals=(await overview(id)).totals;
    assert.deepEqual(reportTotals,{received:90000,refunds:42000,expenses:0,surplus:48000,outstanding:52000,estimated:100000});
    const customer=(await outstanding(id)).rows[0].customer_id;
    const grouped=await outstanding(id,"customers");
    assert.equal(grouped.rows[0].customer_id,customer);
    assert.equal(grouped.rows[0].balance,52000);
    assert.equal((await outstanding(id,"orders",{customer})).rows[0].id,ticket);
    const crm=await call(owner,"crm_read($1,'profile',$2)",[id,customer]);
    assert.deepEqual(crm.totals,{orders:1,value:100000,received:48000,outstanding:52000});
    const publicPayment=await call(guest,"order_payments($1,false)",[ticket]);
    assert.equal(publicPayment.received,48000);
    assert.equal(publicPayment.adjustments.length,4);
    assert.doesNotMatch(JSON.stringify(publicPayment),/Partial return|Cash entered in error|BANK-ADVANCE-A/);
    assert.equal((await call(owner,"upi_dashboard($1)",[id])).total,48000);
    assert.equal((await list(id,{kind:"income"})).total,4);
    assert.equal((await list(id,{kind:"refund"})).rows[0].amount,12000);
    assert.equal((await list(id,{method:"upi"})).total,3);
    assert.equal((await db().query("select count(*) n from queue_private.notify_deliveries where business_id=$1",[id])).rows[0].n,"0");
    assert.equal(await call(owner,"finance_list($1,'orders',$2)",[other,{customer}]).then(x=>x.total),0);
    const manualUpi={...receipt,amount:5000,method:"upi",reference:"BOOKING INDIA"};
    const wrong=await write(id,manualUpi);
    await assert.rejects(write(id,manualUpi),/already recorded/);
    await write(id,{action:"reverse_receipt",date,target:wrong,target_kind:"receipt",reason:"Correct the amount"});
    await write(id,{...manualUpi,amount:5500});
    await assert.rejects(write(id,manualUpi),/already recorded/);
    assert.equal((await call(guest,"order_payments($1,false)",[ticket])).received,53500);
  });

  test("category-specific income uses exact balances and standalone sales never create an order or CRM profile",async()=>{
    const id=await boutique(), date=(await overview(id)).today;
    const ticket=await call(owner,"create_service_order($1,$2,$3)",[id,randomUUID(),{
      name:"Anita Gupta",phone:"+919831234567",date,description:"Silk blouse",estimate:50050,advance:10000,
      advance_method:"cash",crm:{mode:"new"},
    }]);
    const baselineOrders=(await overview(id)).totals.estimated;
    const baseline=await outstanding(id);
    const customer=baseline.rows[0].customer_id;
    assert.deepEqual([baseline.rows[0].order_total,baseline.rows[0].received,baseline.rows[0].balance],[50050,10000,40050]);
    const add=(category,amount,order)=>write(id,{action:"receipt",category,amount,order,date,method:"cash"});
    for(const amount of [2001,1030,555]){
      const category=amount===2001 ? "product_sale" : amount===1030 ? "service_income" : "other_income";
      await add(category,amount);
    }
    assert.equal((await overview(id)).totals.estimated,baselineOrders);
    assert.equal((await outstanding(id)).rows[0].balance,40050);
    assert.equal((await call(owner,"crm_read($1,'directory')",[id])).metrics.total,1);
    await assert.rejects(add("product_sale",100,ticket),/Standalone income/);
    await assert.rejects(add("customer_advance",100),/Choose an order/);
    await assert.rejects(add("made_up",100),/Choose an income category/);
    await add("customer_advance",10001,ticket);
    await add("order_payment",7654,ticket);
    const left=22395;
    const matched=(await outstanding(id,"orders",{search:"98312 34567"})).rows[0];
    assert.deepEqual([matched.order_total,matched.received,matched.balance],[50050,27655,left]);
    await assert.rejects(add("remaining_payment",left-1,ticket),/balance has changed/);
    const attempts=await Promise.allSettled([add("remaining_payment",left,ticket),add("remaining_payment",left,ticket)]);
    assert.equal(attempts.filter(x=>x.status==="fulfilled").length,1);
    assert.equal((await outstanding(id)).rows.length,0);
    const totals=(await overview(id)).totals;
    assert.deepEqual(totals,{received:53636,refunds:0,expenses:0,surplus:53636,outstanding:0,estimated:50050});
    assert.equal((await overview(id)).categories.length,0);
    const crm=await call(owner,"crm_read($1,'profile',$2)",[id,customer]);
    assert.deepEqual(crm.totals,{orders:1,value:50050,received:50050,outstanding:0});
    const csv=financeCsv((await list(id,{kind:"income"})).rows);
    assert.match(csv,/"Product sale","Product sale","Cash","","","","",20\.01,/);
    assert.match(csv,/"Remaining order payment","Remaining order payment","Cash","SO-\d+","Anita Gupta","",.*,223\.95,/);
    assert.match(financeReportCsv(await overview(id)),/,536\.36,0\.00,0\.00,.*,536\.36,0\.00,500\.50/);
  });

  test("Finance rejects cross-tenant identifiers, unauthorized export pages, protected table access and suspended owners",async()=>{
    const intruder=await person();
    await db().query("update auth.users set email='finance-other@example.test',email_confirmed_at=now() where id=$1",[intruder]);
    const id=await boutique(), other=await boutique(intruder);
    const date=(await overview(id)).today;
    const receipt={action:"receipt",category:"product_sale",date,amount:15000,method:"cash",label:"Private finance example"};
    const order=await call(owner,"create_service_order($1,$2,$3)",[id,randomUUID(),{
      name:"Tenant A customer",phone:"+919828273999",date,description:"Private order",estimate:50000,advance:0,
    }]);
    const original=await write(id,receipt);
    for(const actor of [null,guest,intruder]){
      for(const view of ["transactions","orders","customers"]){
        await assert.rejects(call(actor,"finance_list($1,$2,$3)",[id,view,{period:"today",page:1,cutoff:new Date().toISOString()}]),/access|permission/);
      }
      await assert.rejects(call(actor,"finance_overview($1)",[id]),/access|permission/);
      await assert.rejects(write(id,receipt,randomUUID(),actor),/access|permission/);
    }
    await assert.rejects(write(other,{...receipt,category:"order_payment",order},randomUUID(),intruder),/Order unavailable/);
    await assert.rejects(write(other,{action:"refund",date,amount:500,method:"cash",target:original,target_kind:"receipt",
      reason:"Foreign receipt"},randomUUID(),intruder),/Original transaction unavailable/);
    const foreignReads=await call(intruder,"finance_list($1,'transactions',$2)",[other,{search:receipt.label,period:"today"}]);
    assert.equal(foreignReads.total,0);
    for(const role of ["anon","authenticated","service_role"]){
      const {rows:[access]}=await db().query("select has_table_privilege($1,'queue_private.finance_movements','select,insert,update,delete') writes",[role]);
      assert.equal(access.writes,false);
    }
    await db().query("update queue_private.subscriptions set suspended=true where business_id=$1",[id]);
    await assert.rejects(call(owner,"finance_overview($1)",[id]),/suspended/);
    for(const view of ["transactions","orders","customers"]){
      await assert.rejects(call(owner,"finance_list($1,$2,$3)",[id,view,{period:"today",page:1}]),/suspended/);
    }
    await assert.rejects(write(id,receipt),/suspended/);
    assert.equal((await db().query("select count(*) n from queue_private.finance_movements where business_id=$1",[id])).rows[0].n,"1");
  });

  test("expenses can be corrected and reversed with an immutable audit trail and tenant authorization",async()=>{
    const id=(await shop()).id, other=(await shop()).id, date=(await overview(id)).today;
    const expense={action:"expense",date,amount:20000,method:"bank",category:"Electricity",notes:"December meter bill"};
    const created=await write(id,expense);
    await assert.rejects(write(id,expense,randomUUID(),guest),/access/);
    await assert.rejects(call(null,"finance_overview($1)",[id]),/permission/);
    await assert.rejects(request(owner,"select * from queue_private.finance_movements"),/permission/);
    await assert.rejects(request(owner,"update queue_private.finance_movements set amount=1"),/permission/);
    const edit={...expense,action:"edit_expense",target:created,amount:25000,reason:"Correct utility bill total"};
    await assert.rejects(write(other,edit),/unavailable/);
    const attempts=await Promise.allSettled([write(id,edit),write(id,{...edit,amount:26000})]);
    assert.equal(attempts.filter(x=>x.status==="fulfilled").length,1);
    const revision=attempts.find(x=>x.status==="fulfilled").value;
    const retained=(await db().query("select kind,amount,actor,replaces_expense_id from queue_private.finance_movements where id=any($1::uuid[])",[[created,revision]])).rows;
    assert.equal(retained.find(x=>x.replaces_expense_id===created).actor,owner);
    assert.ok(retained.some(x=>x.amount==="20000"));
    const reverse={action:"reverse_expense",date,target:revision,reason:"Supplier reimbursed the charge"};
    const reverseId=randomUUID();
    assert.equal(await write(id,reverse,reverseId),await write(id,reverse,reverseId));
    assert.equal((await list(id,{kind:"correction"})).total,2);
    assert.equal((await overview(id)).totals.expenses,0);
    await assert.rejects(write(id,reverse),/already corrected/);
    await db().query("update queue_private.subscriptions set suspended=true where business_id=$1",[id]);
    await assert.rejects(overview(id),/suspended/);
    await assert.rejects(write(id,expense),/suspended/);
  });

  test("finance uses the queue business timezone, supports date presets, pagination, and safe CSV",async()=>{
    const id=(await shop()).id, other=await boutique();
    const zone="Pacific/Kiritimati";
    await db().query("update public.queues set timezone=$2 where business_id=$1",[id,zone]);
    const date=await today(zone);
    const yesterday=(await db().query("select ($1::date-1)::text as day",[date])).rows[0].day;
    const receipt={action:"receipt",date,amount:14510,method:"cash",label:"Haircut and wash"};
    await write(id,receipt);
    await write(id,{...receipt,date:yesterday});
    await write(id,{action:"expense",date,amount:5000,method:"cash",category:"Cleaning",notes:"=1+1"});
    await assert.rejects(write(other,{...receipt,date:(await overview(other)).today,category:"order_payment"}),/Choose an order/);
    const now=await overview(id);
    assert.equal(now.zone,zone);
    assert.equal(now.today,date);
    assert.deepEqual(now.totals,{received:14510,refunds:0,expenses:5000,surplus:9510,outstanding:0,estimated:0});
    assert.equal((await overview(id,"yesterday")).totals.received,14510);
    for(const period of ["week","month","year"]) assert.equal((await overview(id,period)).to,date);
    const custom=await overview(id,"custom",yesterday,date);
    assert.equal(custom.totals.received,29020);
    assert.equal(custom.trend.length,2);
    assert.match(financeReportCsv(custom),/,290\.20,0\.00,50\.00,/);
    await assert.rejects(overview(id,"custom",date,yesterday),/date range/);
    await db().query(`insert into queue_private.finance_movements(business_id,kind,amount,method,day,label,notes,actor)
      select $1,'receipt',5000,'cash',$2,'Haircut '||i,'',$3 from generate_series(1,30) i`,[id,date,owner]);
    const first=await list(id,{search:"haircut",method:"cash",period:"today"});
    assert.equal(first.total,31);
    assert.equal(first.rows.length,25);
    await write(id,receipt);
    const second=await list(id,{search:"haircut",method:"cash",period:"today",page:1,cutoff:first.cutoff});
    assert.equal(second.total,31);
    assert.equal(second.rows.length,6);
    assert.equal(new Set([...first.rows,...second.rows].map(row=>row.id)).size,31);
    const all=await list(id,{kind:"expense",period:"today"});
    assert.match(financeCsv(all.rows),/"'=1\+1"/);
    assert.match(financeCsv(all.rows),/,-50\.00,/);
  });
}

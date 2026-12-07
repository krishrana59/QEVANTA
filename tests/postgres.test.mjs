import { before, beforeEach, after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import EmbeddedPostgres from "embedded-postgres";
import pg from "pg";
import { orderTests } from "./service-orders.mjs";
import { platformTests } from "./platform-db.mjs";
import { notificationTests } from "./notification-db.mjs";
import { crmTests } from "./crm-db.mjs";
import { financeTests } from "./finance-db.mjs";
import { directorySchema, snapshotSchema } from "../src/lib/queue/model.ts";

let cluster, pool;
const owner = randomUUID(),
  guest = randomUUID(),
  outsider = randomUUID();
const password = randomUUID();
let phoneSequence = 1000000000;
async function person(id = randomUUID(), confirmed = true) {
  await pool.query("insert into auth.users values ($1,$2,$3)", [
    id,
    String(++phoneSequence),
    confirmed ? new Date() : null,
  ]);
  return id;
}
// Separate database connections and transactions, with the effective role and
// request claims set the same way PostgREST sets them after validating a JWT.
async function request(user, sql, args = [], method = "otp") {
  const c = await pool.connect();
  try {
    await c.query("begin");
    await c.query(
      user ? "set local role authenticated" : "set local role anon",
    );
    await c.query("select set_config('request.jwt.claims',$1,true)", [
      JSON.stringify({ sub: user, amr: [{ method }] }),
    ]);
    const { rows } = await c.query(sql, args);
    await c.query("commit");
    return rows[0]?.value;
  } catch (e) {
    await c.query("rollback");
    throw e;
  } finally {
    c.release();
  }
}
before(async () => {
  const port = await new Promise((resolve) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
  cluster = new EmbeddedPostgres({
    databaseDir: await mkdtemp(path.join(tmpdir(), "queueless-db-")),
    port,
    password,
    persistent: false,
    postgresFlags: [
      "-c",
      "wal_level=logical",
      "-c",
      "io_method=sync",
      "-c",
      "listen_addresses=127.0.0.1",
    ],
    onLog: () => {},
  });
  await cluster.initialise();
  await cluster.start();
  pool = new pg.Pool({
    host: "127.0.0.1",
    port,
    database: "postgres",
    user: "postgres",
    password,
    max: 20,
  });
  await pool.query(`create role authenticated; create role anon; create role service_role; create schema auth;
   create table auth.users(id uuid primary key,phone text,phone_confirmed_at timestamptz,email text,email_confirmed_at timestamptz);
   create function auth.jwt() returns jsonb language sql stable as $$select current_setting('request.jwt.claims',true)::jsonb$$;
   create function auth.uid() returns uuid language sql stable as $$select (auth.jwt()->>'sub')::uuid$$;
   grant usage on schema auth to anon,authenticated;create publication supabase_realtime;`);
  const dir = new URL("../supabase/migrations/", import.meta.url);
  for (const file of (await readdir(dir)).sort()) {
    if (file === "202611220001_service_orders.sql") {
      await pool.query(
        "insert into public.businesses(name,area,category) values ('Legacy Boutique','Market','Boutiques'),('Legacy Tailor','Market','Tailors')",
      );
      await pool.query(
        "insert into public.queues(business_id) select id from public.businesses",
      );
    }
    await pool.query(await readFile(new URL(file, dir), "utf8"));
  }
  await Promise.all([owner, guest, outsider].map((id) => person(id)));
  await pool.query("update auth.users set email=$1,email_confirmed_at=now() where id=$2",["owner@example.test",owner]);
});
// Cases share fixture users but each exercises its own rate-limit window.
beforeEach(async () => { await pool.query("delete from queue_private.notify_limits"); });
after(async () => {
  try {
    if (pool)
      await pool.query(
        await readFile(
          new URL("../supabase/checks/phase5.sql", import.meta.url),
          "utf8",
        ),
      );
  } finally {
    await pool?.end();
    await cluster?.stop();
  }
});
test("registration requires authenticated confirmed email and OTP", async () => {
  const sql = "select public.onboard_business($1,jsonb_build_object('name','Studio','address','Market','owner_name','Test Owner','contact','9999999999','category','Boutique & Tailoring','service','Haircut','minutes','20','opens','00:00','closes','00:00','zone','UTC')) value";
  await assert.rejects(request(guest,sql,[randomUUID()]), /Verify your email/);
  await assert.rejects(request(owner,sql,[randomUUID()],"password"), /Verify your email/);
  await assert.rejects(request(null,sql,[randomUUID()]), /permission denied/);
});
test("PostgreSQL publishes committed queue revisions and public responses match the client contract", async () => {
  const s = await shop();
  await pool.query(
    "select pg_create_logical_replication_slot('queue_audit','pgoutput')",
  );
  try {
    const ticket = await join(s, guest);
    const { rows } =
      await pool.query(`select data from pg_logical_slot_get_binary_changes(
      'queue_audit',null,null,'proto_version','1','publication_names','supabase_realtime')`);
    assert.ok(rows.some((row) => row.data[0] === "U".charCodeAt(0)));
    const wire = Buffer.concat(rows.map((row) => row.data)).toString("latin1");
    assert.ok(!wire.includes(ticket) && !wire.includes(guest));
    const directory = directorySchema.parse(
      await request(null, "select public.queue_directory() value"),
    );
    assert.equal(directory.find((b) => b.id === s.id).owned, false);
    assert.equal(
      snapshotSchema.parse(await snapshot(s, guest)).tokens[0].id,
      ticket,
    );
    assert.equal(
      snapshotSchema.parse(await snapshot(s, null)).tokens.length,
      0,
    );
  } finally {
    await pool.query("select pg_drop_replication_slot('queue_audit')");
  }
});
async function shop(capacity = 30, providers = 1, grace = 0) {
  const id = await request(
    owner,
    "select public.onboard_business(gen_random_uuid(),jsonb_build_object('name','Test shop','address','Market','owner_name','Test Owner','contact','9999999999','category','Barber','service','Haircut','minutes','20','opens','00:00','closes','00:00','zone','UTC')) value",
  );
  await request(
    owner,
    "select public.configure_queue($1,$2,$3,$4,'00:00','00:00','UTC')",
    [id, capacity, providers, grace],
  );
  await request(owner, "select public.set_queue_state($1,'open','closed')", [
    id,
  ]);
  const service = (
    await pool.query("select id from public.services where business_id=$1", [
      id,
    ])
  ).rows[0].id;
  return { id, service };
}
const join = (s, u, key = randomUUID()) =>
  request(u, "select public.join_queue($1,$2,$3) value", [
    s.id,
    s.service,
    key,
  ]);
const snapshot = (s, u) =>
  request(u, "select public.queue_snapshot($1) value", [s.id]);
const serve = (s, action, t) =>
  request(owner, "select public.serve_queue($1,$2,$3)", [s.id, action, t]);
const act = (s, u, t, action) =>
  request(u, "select public.customer_queue_action($1,$2,$3)", [
    s.id,
    t,
    action,
  ]);

async function orderShop() {
  const id = await request(owner, "select public.onboard_business($1,$2) value", [
    randomUUID(), { name: "Repair shop", address: "Market", owner_name: "Test Owner",
      contact: "9999999999", category: "Appliance Repair" },
  ]);
  return { id };
}
orderTests({ request, shop: orderShop, owner, guest, outsider, person, db: () => pool });
notificationTests({
  orderShop,
  request,
  shop,
  owner,
  person,
  join,
  act,
  serve,
  db: () => pool,
});
platformTests({
  orderShop,
  request,
  shop,
  owner,
  guest,
  person,
  join,
  act,
  serve,
  db: () => pool,
});
crmTests({ db: () => pool, request, shop, owner, guest });
financeTests({ db: () => pool, request, shop, owner, guest, person });

test("concurrent duplicate joins and competing owner controls produce one transition", async () => {
  const s = await shop();
  const joins = await Promise.allSettled([join(s, guest), join(s, guest)]);
  assert.equal(joins.filter((v) => v.status === "fulfilled").length, 1);
  const first = (await snapshot(s, guest)).tokens[0].id;
  const second = await join(s, outsider);
  await act(s, guest, first, "arrive");
  await serve(s, "next", first);
  const results = await Promise.allSettled([
    serve(s, "complete", first),
    serve(s, "complete", first),
  ]);
  assert.equal(results.filter((v) => v.status === "fulfilled").length, 1);
  const v = await snapshot(s, owner);
  assert.equal(v.history.length, 1);
  assert.equal(v.tokens[0].id, second);
  assert.equal(v.tokens[0].status, "called");
});
test("configuration, service snapshots, opening hours, and event publication", async () => {
  const s = await shop();
  const token = await join(s, guest);
  await request(
    owner,
    "select public.save_queue_service($1,$2,'Updated cut',45,200,false)",
    [s.id, s.service],
  );
  await assert.rejects(join(s, outsider), /unavailable/);
  assert.equal(
    (await snapshot(s, guest)).tokens.find((t) => t.id === token).minutes,
    20,
  );
  await request(
    owner,
    "select public.save_queue_service($1,$2,'Updated cut',45,200,true)",
    [s.id, s.service],
  );
  await request(
    owner,
    `select public.configure_queue($1,20,1,5,
   ((now() at time zone 'UTC')+interval '1 hour')::time,
   ((now() at time zone 'UTC')+interval '2 hours')::time,'UTC')`,
    [s.id],
  );
  await assert.rejects(join(s, outsider), /not accepting/);
  assert.equal(
    (
      await pool.query(
        "select tablename from pg_publication_tables where pubname='supabase_realtime'",
      )
    ).rows[0].tablename,
    "queues",
  );
  assert.ok(
    (await request(
      owner,
      "select count(*)::int value from public.queue_events where business_id=$1",
      [s.id],
    )) > 0,
  );
  assert.equal(
    await request(
      outsider,
      "select count(*)::int value from public.queue_events where business_id=$1",
      [s.id],
    ),
    0,
  );
});

test("concurrent connections serialize numbering and enforce capacity", async () => {
  const s = await shop(8);
  const people = await Promise.all(Array.from({ length: 12 }, () => person()));
  const all = await Promise.allSettled(people.map((u) => join(s, u)));
  assert.equal(all.filter((r) => r.status === "fulfilled").length, 8);
  assert.ok(
    all
      .filter((r) => r.status === "rejected")
      .every((r) => r.reason.message.includes("full")),
  );
  assert.deepEqual(
    (await snapshot(s, owner)).tokens.map((t) => t.number),
    [1, 2, 3, 4, 5, 6, 7, 8],
  );
});
test("duplicate verified phone, retry key, independent shops and tenant services", async () => {
  const a = await shop(),
    b = await shop();
  const key = randomUUID();
  const [first, retry] = await Promise.all([
    join(a, guest, key),
    join(a, guest, key),
  ]);
  assert.equal(first, retry);
  await assert.rejects(join(a, guest), /active token/);
  const samePhone = await person();
  await pool.query(
    "update auth.users set phone=(select phone from auth.users where id=$1) where id=$2",
    [guest, samePhone],
  );
  await assert.rejects(join(a, samePhone), /active token/);
  await assert.rejects(
    join({ ...b, service: a.service }, outsider),
    /unavailable/,
  );
  await join(b, guest);
  assert.equal((await snapshot(b, guest)).tokens[0].number, 1);
  await act(a, guest, first, "cancel");
  assert.equal(await join(a, guest, key), first);
  assert.equal((await snapshot(a, guest)).history[0].status, "cancelled");
});
test("FIFO, arrival, multiple providers, atomic complete-and-next and skip", async () => {
  const s = await shop(10, 2);
  const ids = [guest, outsider, await person(), await person()];
  const tokens = [];
  for (const u of ids) tokens.push(await join(s, u));
  await act(s, ids[0], tokens[0], "arrive");
  await act(s, ids[2], tokens[2], "on_way");
  await assert.rejects(serve(s, "next", tokens[1]), /waiting list/);
  await serve(s, "next", tokens[0]);
  await serve(s, "next", tokens[1]);
  await assert.rejects(serve(s, "next", tokens[2]), /available provider/);
  await serve(s, "complete", tokens[0]);
  await assert.rejects(serve(s, "complete", tokens[0]), /unavailable/);
  await serve(s, "skip", tokens[1]);
  await act(s, ids[2], tokens[2], "arrive");
  const view = await snapshot(s, owner);
  assert.deepEqual(
    view.tokens.map((t) => t.status),
    ["serving", "called"],
  );
  assert.deepEqual(view.history.map((t) => t.status).sort(), [
    "completed",
    "skipped",
  ]);
});
test("owner can start a called visit in person and registration retries return one shop", async () => {
  const key = randomUUID();
  const register = () =>
    request(
      owner,
      "select public.onboard_business($1,jsonb_build_object('name','Studio','address','Market','owner_name','Test Owner','contact','9999999999','category','Salon','service','Haircut','minutes','20','opens','00:00','closes','00:00','zone','UTC')) value",
      [key],
    );
  const [first, second] = await Promise.all([register(), register()]);
  assert.equal(first, second);
  const s = await shop();
  const t = await join(s, guest);
  await serve(s, "next", t);
  await serve(s, "start", t);
  const v = await snapshot(s, guest);
  assert.equal(v.tokens[0].status, "serving");
  assert.equal(v.tokens[0].arrival, "arrived");
});
test("grace starts at call, pause and close stop advancement; no ETA-driven skip", async () => {
  const s = await shop(10, 1, 15),
    first = await join(s, guest),
    second = await join(s, outsider);
  await serve(s, "next", first);
  await assert.rejects(serve(s, "skip", first), /grace/);
  await request(owner, "select public.set_queue_state($1,'paused','open')", [
    s.id,
  ]);
  await assert.rejects(join(s, await person()), /not accepting/);
  await act(s, guest, first, "cancel");
  assert.equal((await snapshot(s, owner)).tokens[0].status, "waiting");
  await request(owner, "select public.set_queue_state($1,'open','paused')", [
    s.id,
  ]);
  assert.equal((await snapshot(s, owner)).tokens[0].status, "called");
  await pool.query(
    "update public.queue_tokens set skip_after=now()-interval '1 minute' where id=$1",
    [second],
  );
  assert.equal((await snapshot(s, owner)).tokens[0].status, "called");
  await serve(s, "skip", second);
  await request(owner, "select public.set_queue_state($1,'closed','open')", [
    s.id,
  ]);
  await assert.rejects(join(s, guest), /not accepting/);
});
test("OTP, RLS, restricted writes, private identifiers, and cross-shop authorization", async () => {
  const s = await shop();
  const unverified = await person(undefined, false);
  await assert.rejects(join(s, unverified), /Verify your phone/);
  await assert.rejects(
    request(
      guest,
      "select public.join_queue($1,$2,$3)",
      [s.id, s.service, randomUUID()],
      "password",
    ),
    /Verify your phone/,
  );
  await assert.rejects(join(s, null), /permission denied/);
  const t = await join(s, guest);
  await assert.rejects(act(s, outsider, t, "cancel"), /unavailable/);
  await assert.rejects(
    request(guest, "select public.serve_queue($1,'next',$2)", [s.id, t]),
    /owner access/,
  );
  await assert.rejects(
    request(guest, "update public.queue_tokens set number=1 where id=$1", [t]),
    /permission denied/,
  );
  await assert.rejects(
    request(
      owner,
      "select fingerprint from queue_private.customer_verifications",
    ),
    /permission denied/,
  );
  assert.equal(
    await request(
      outsider,
      "select count(id)::integer value from public.queue_tokens where business_id=$1",
      [s.id],
    ),
    0,
  );
  assert.equal(
    await request(
      owner,
      "select count(id)::integer value from public.queue_tokens where business_id=$1",
      [s.id],
    ),
    1,
  );
  const publicView = await snapshot(s, null);
  assert.equal(publicView.tokens.length, 0);
  assert.ok(!JSON.stringify(publicView).includes(guest));
  assert.ok(!JSON.stringify(publicView).includes(t));
  const other = await shop();
  await assert.rejects(serve(other, "next", t), /Unknown token/);
});

test("contact bookings isolate sessions, normalize mobile numbers, and limit repeat admissions", async () => {
  const s = await shop(), a = await person(), b = await person();
  const book = (u, phone, key=randomUUID()) => request(u,
    "select public.join_contact_queue($1,$2,$3,'Asha',$4) value",[s.id,s.service,key,phone],"anonymous");
  await assert.rejects(book(null,"9876543210"), /permission denied/);
  await assert.rejects(book(a,"1234567890"), /valid Indian/);
  const k=randomUUID(), t=await book(a,"+91 98765 43210",k);
  assert.equal(await book(a,"9876543210",k),t);
  await assert.rejects(book(b,"9876543210"),/active token/);
  await assert.rejects(act(s,b,t,"cancel"),/Token unavailable/);
  assert.deepEqual((await snapshot(s,b)).tokens,[]);
  assert.equal((await snapshot(s,owner)).tokens[0].customer_name,"Asha");
  assert.equal((await pool.query("select verification_id from public.queue_tokens where id=$1",[t])).rows[0].verification_id,null);
  await act(s,a,t,"cancel");
  for(let i=1;i<5;i++) await act(s,a,await book(a,"9876543210"),"cancel");
  await assert.rejects(book(b,"919876543210"),/Too many bookings/);
});

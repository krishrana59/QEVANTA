// Loopback-only acceptance fixture. Build the static site with the documented test origin first.
import fs from "node:fs/promises";
import path from "node:path";
import http from "node:http";
import os from "node:os";
import crypto from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import Embedded from "embedded-postgres";
import { chromium } from "playwright-core";
const require = createRequire(import.meta.url);
const postgrest = process.env.POSTGREST_BIN || "postgrest";
execFileSync(postgrest, ["--version"], { stdio: "ignore", windowsHide: true });
execFileSync("python", ["--version"], { stdio: "ignore", windowsHide: true });
async function localContext(browser, options) {
  const context = await browser.newContext({ reducedMotion: "reduce", ...options });
  await context.route("**/*", (route) =>
    new URL(route.request().url()).hostname === "127.0.0.1"
      ? route.continue()
      : route.abort(),
  );
  return context;
}
function localRequest(url, options = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      url,
      {
        method: options.method || "GET",
        headers: options.headers || {},
        agent: false,
      },
      (res) => {
        const chunks = [];
        res.on("data", (d) => chunks.push(d));
        res.once("error", reject);
        res.on("end", () =>
          resolve({
            ok: res.statusCode >= 200 && res.statusCode < 300,
            status: res.statusCode,
            text: async () => Buffer.concat(chunks).toString(),
          }),
        );
      },
    );
    req.on("error", reject);
    req.setTimeout(10000, () =>
      req.destroy(new Error("Local request timeout")),
    );
    req.end(options.body);
  });
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const buyer = crypto.randomUUID();
  const pw = crypto.randomUUID(),
    secret = crypto.randomBytes(36).toString("hex"),
    owner = crypto.randomUUID(),
    customer = crypto.randomUUID();
  const cluster = new Embedded({
    databaseDir: await fs.mkdtemp(path.join(os.tmpdir(), "queueless-rest-")),
    port: 45824,
    password: pw,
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
  let pg, rest, web, proxy, browser, worker;
  const errors = [];
  function session(id, phone, email = "", anonymous = false) {
    const now = Math.floor(Date.now() / 1000);
    const claims = {
      is_anonymous: anonymous,
      sub: id,
      role: "authenticated",
      aud: "authenticated",
      exp: now + 3600,
      iat: now,
      amr: [{ method: "otp", timestamp: now }],
      phone, email,
    };
    const header =
      Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString(
        "base64url",
      ) +
      "." +
      Buffer.from(JSON.stringify(claims)).toString("base64url");
    const jwt =
      header +
      "." +
      crypto.createHmac("sha256", secret).update(header).digest("base64url");
    return {
      access_token: jwt,
      token_type: "bearer",
      expires_in: 3600,
      expires_at: now + 3600,
      refresh_token: crypto.randomUUID(),
      user: {
        is_anonymous: anonymous,
        id,
        phone,
        aud: "authenticated",
        role: "authenticated",
        email,
        email_confirmed_at: email ? new Date().toISOString() : undefined,
        phone_confirmed_at: phone ? new Date().toISOString() : undefined,
        app_metadata: { provider: email ? "email" : "phone", providers: [email ? "email" : "phone"] },
        user_metadata: {},
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    };
  }
  try {
    await cluster.initialise();
    await cluster.start();
    pg = cluster.getPgClient();
    await pg.connect();
    await pg.query(`create role anon;create role authenticated;create role service_role;create schema auth;create table auth.users(id uuid primary key,phone text,phone_confirmed_at timestamptz,email text,email_confirmed_at timestamptz);
 create function auth.jwt() returns jsonb language sql stable as $$select nullif(current_setting('request.jwt.claims',true),'')::jsonb$$;
 create function auth.uid() returns uuid language sql stable as $$select (auth.jwt()->>'sub')::uuid$$;
 grant usage on schema auth to anon,authenticated;create publication supabase_realtime;`);
    await pg.query(
      "insert into auth.users values($1,null,null,'owner@example.test',now()),($2,'919999999981',now(),null,null)",
      [owner, customer],
    );
    await pg.query("insert into auth.users(id,email,email_confirmed_at) values ($1,'buyer@example.test',now())",[buyer]);
    for (const file of (await fs.readdir("supabase/migrations")).sort())
      await pg.query(
        await fs.readFile(path.join("supabase/migrations", file), "utf8"),
      );
    rest = spawn(postgrest, [], {
      windowsHide: true,
      env: {
        ...process.env,
        PGRST_DB_URI: "postgres://postgres:" + pw + "@127.0.0.1:45824/postgres",
        PGRST_DB_SCHEMAS: "public",
        PGRST_DB_ANON_ROLE: "anon",
        PGRST_SERVER_HOST: "127.0.0.1",
        PGRST_SERVER_PORT: "45823",
        PGRST_JWT_SECRET: secret,
      },
      stdio: "ignore",
    });
    const base = "http://127.0.0.1:45821";
    const serviceClaims = Buffer.from(
      JSON.stringify({
        role: "service_role",
        exp: Math.floor(Date.now() / 1000) + 600,
      }),
    ).toString("base64url");
    const header =
      Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString(
        "base64url",
      ) +
      "." +
      serviceClaims;
    const serviceJwt =
      header +
      "." +
      crypto.createHmac("sha256", secret).update(header).digest("base64url");
    const cron = crypto.randomUUID();
    worker = spawn(process.execPath, ["--import", "tsx", "worker/server.ts"], {
      windowsHide: true,
      env: {
        ...process.env,
        PORT: "45825",
        SUPABASE_URL: "http://127.0.0.1:45822",
        SUPABASE_SERVICE_ROLE_KEY: serviceJwt,
        NOTIFICATION_CRON_SECRET: cron,
        WA_APP_SECRET: "local-sandbox-fixture", WA_PHONE_NUMBER_ID: "12345",
        NOTIFICATION_MODE: "sandbox",
        NOTIFICATION_LIVE_APPROVED: "false",
        OPS_ALERT_URL: "",
      },
      stdio: "inherit",
    });
    async function tick() {
      const r = await localRequest("http://127.0.0.1:45825/run", {
        method: "POST",
        headers: { Authorization: "Bearer " + cron },
      });
      assert.equal(r.status, 200, await r.text());
    }
    const ownerSession = session(owner, "", "owner@example.test"),
      legacySession = session(owner, "", "", true),
      customerSession = session(customer, "919999999981"),
      buyerSession = session(buyer, "", "buyer@example.test");
    proxy = http.createServer(async (req, res) => {
      const cors = {
        "access-control-allow-origin": base,
        "access-control-allow-methods": "GET,POST,PUT,OPTIONS",
        "access-control-allow-headers":
          req.headers["access-control-request-headers"] || "*",
        "access-control-expose-headers": "*",
      };
      if (req.method === "OPTIONS") {
        res.writeHead(204, cors).end();
        return;
      }
      const parts = [];
      for await (const part of req) parts.push(part);
      const body = Buffer.concat(parts).toString();
      if (req.url.startsWith("/auth/v1/")) {
        const input = JSON.parse(body.toString() || "{}");
        const path = new URL(req.url,base);
        const json = (status, data) => res.writeHead(status,{...cors,"content-type":"application/json"}).end(JSON.stringify(data));
        if (path.pathname === "/auth/v1/signup" && req.method === "POST" && !input.email && !input.phone) {
          const id = crypto.randomUUID();
          await pg.query("insert into auth.users(id) values($1)",[id]);
          return json(200,session(id,"","",true));
        }
        if (path.pathname === "/auth/v1/logout" && req.method === "POST") return res.writeHead(204,cors).end();
        if (path.pathname === "/auth/v1/user" && req.method === "PUT" &&
            req.headers.authorization === "Bearer "+legacySession.access_token && input.email === ownerSession.user.email)
          return json(200, {...legacySession.user, new_email: input.email});
        if (path.pathname === "/auth/v1/verify" && input.type === "email_change" &&
            input.email === ownerSession.user.email && input.token === "654321")
          return json(200,ownerSession);
        if (path.pathname === "/auth/v1/user")
          return req.headers.authorization === "Bearer "+ownerSession.access_token ? json(200,ownerSession.user) : json(401,{msg:"Invalid token"});
        if (input.email && input.token === "111111") return json(403,{code:"otp_expired",msg:"Token expired"});
        if (input.email === "limited@example.test") return json(429,{code:"over_email_send_rate_limit",msg:"retry in 60 seconds"});
        if (input.email && path.pathname === "/auth/v1/otp") {
          assert.equal(path.searchParams.has("redirect_to"), false);
        }
        if (
          req.method !== "POST" ||
          !["buyer@example.test", "owner@example.test"].includes(input.email) ||
          (req.url.includes("verify") && input.type !== (input.email ? "email" : "sms")) ||
          (req.url.includes("verify") && input.token !== "123456")
        ) {
          res.writeHead(400, {...cors, "content-type":"application/json"}).end(JSON.stringify({msg:"Invalid verification code"}));
          return;
        }
        const payload = req.url.includes("verify") ? (input.email === "buyer@example.test" ? buyerSession : ownerSession) : {};
        res
          .writeHead(200, { ...cors, "content-type": "application/json" })
          .end(JSON.stringify(payload));
        return;
      }
      try {
        const headers = {
          "content-type": "application/json",
          accept: "application/json",
        };
        if (req.headers.authorization?.startsWith("Bearer ey"))
          headers.authorization = req.headers.authorization;
        const response = await localRequest(
          "http://127.0.0.1:45823" + req.url.replace("/rest/v1", ""),
          { method: req.method, headers, body: body || undefined },
        );
        const text = await response.text();
        if (response.status >= 400)
          errors.push("RPC returned " + response.status);
        res
          .writeHead(response.status, {
            ...cors,
            "content-type": "application/json",
          })
          .end(text);
      } catch (e) {
        errors.push("REST connection: " + e.message);
        res.writeHead(503, cors).end();
      }
    });
    proxy.on("upgrade", (_req, socket) => socket.destroy());
    await new Promise((resolve, reject) =>
      proxy.once("error", reject).listen(45822, "127.0.0.1", resolve),
    );
    web = spawn(
      "python",
      [
        "-m",
        "http.server",
        "45821",
        "--bind",
        "127.0.0.1",
        "--directory",
        "out",
      ],
      { windowsHide: true, stdio: "ignore" },
    );
    for (let i = 0; i < 60; i++) {
      try {
        if (
          (await localRequest("http://127.0.0.1:45823/")).ok &&
          (await localRequest(base)).ok
        )
          break;
      } catch {}
      await wait(250);
    }
    browser = await chromium.launch({
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
      headless: true,
    });
    const a = await localContext(browser, {
      viewport: { width: 390, height: 844 },
    });
    const o = await a.newPage();
    o.setDefaultTimeout(12000);
    await o.goto(base + "/owner/register/");
    await o.getByLabel("Business email").fill("owner@example.test");
    await o.getByRole("button",{name:"Request email code"}).click();
    await o.getByLabel("Email code for owner@example.test").fill("000000");
    await o.getByRole("button",{name:"Verify OTP"}).click();
    await o.getByRole("alert").filter({hasText:"Invalid verification code"}).waitFor();
    await o.getByLabel("Email code for owner@example.test").fill("111111");
    await o.getByRole("button",{name:"Verify OTP"}).click();
    await o.getByRole("alert").filter({hasText:"expired"}).waitFor();
    await o.getByLabel("Email code for owner@example.test").fill("123456");
    await o.getByRole("button",{name:"Verify OTP"}).click();
    await o.getByLabel("Business name",{exact:true}).waitFor();
    await o.getByLabel("Business category",{exact:true}).selectOption("Boutique & Tailoring");
    assert.equal(await o.getByLabel("Opening time").count(),0);
    assert.equal(await o.getByLabel("First service").count(),0);
    await o.getByLabel("Business name",{exact:true}).fill("Willow Studio");
    await o.getByLabel("Owner name").fill("Asha");
    await o.getByLabel("Public address").fill("7 Market Street");
    await o.getByLabel("Business contact phone").fill("+919876543210");
    await o.getByRole("button",{name:"Create workspace"}).click();
    await o.getByRole("heading",{name:"Willow Studio"}).waitFor();
    assert.equal(await o.getByRole("link",{name:"Queue controls"}).count(),0);
    await o.getByRole("link",{name:"Order management",exact:true}).click();
    await o.getByRole("button", { name: "Payment Settings" }).click();
    await o.getByLabel("Business UPI QR image").setInputFiles("public/icon-192.png");
    await o.getByRole("button", { name: "Save QR" }).click();
    await o.getByText("Payment QR saved.").waitFor();
    const linkContext = await localContext(browser,{});
    const linkPage = await linkContext.newPage();
    linkPage.setDefaultTimeout(12000);
    await linkPage.clock.install();
    await linkPage.goto(base+"/owner/");
    await linkPage.getByLabel("Business email").fill("owner@example.test");
    await linkPage.getByRole("button",{name:"Request email code"}).click();
    const otp = linkPage.getByLabel("Email code for owner@example.test");
    await linkPage.getByRole("button",{name:"Change Email"}).click();
    await linkPage.getByLabel("Business email").waitFor();
    await linkPage.getByRole("button",{name:"I already have an email code"}).click();
    await otp.fill("12345");
    assert.equal(await otp.evaluate(el=>el.checkValidity()),false);
    const resend = linkPage.getByRole("button",{name:"Resend OTP"});
    assert.ok(await resend.isDisabled());
    await linkPage.clock.fastForward(61000);
    await Promise.all([linkPage.waitForResponse(r => r.url().includes("/auth/v1/otp") && r.ok()),resend.click()]);
    await otp.fill("123456");
    await linkPage.getByRole("button",{name:"Verify OTP"}).click();
    await linkPage.getByText(/Verified email: owner@example.test/).waitFor();
    await linkPage.reload();
    await linkPage.getByText(/Verified email: owner@example.test/).waitFor();
    await linkPage.goto(base+"/owner/orders/");
    await linkPage.getByRole("button", {name:"Settings & workflow"}).waitFor();
    await linkPage.getByRole("button",{name:"Sign out"}).click();
    await linkPage.getByLabel("Business email").waitFor();
    await linkPage.reload();
    await linkPage.getByLabel("Business email").waitFor();
    await linkContext.close();
    const recovery = await localContext(browser,{});
    const recover = await recovery.newPage();
    await recover.goto(base);
    await recover.evaluate(session => localStorage.setItem("sb-127-auth-token",JSON.stringify(session)),legacySession);
    await recover.goto(base+"/owner/register/");
    await recover.getByText("Link your business email to keep this workspace").waitFor();
    assert.equal(await recover.getByRole("button",{name:"Create workspace"}).count(),0);
    await recover.getByLabel("Business email").fill("owner@example.test");
    await recover.getByRole("button",{name:"Request email code"}).click();
    await recover.getByLabel("Email code for owner@example.test").fill("654321");
    await recover.getByRole("button",{name:"Verify OTP"}).click();
    await recover.waitForURL(base+"/owner/");
    await recover.getByText(/Verified email: owner@example.test/).waitFor();
    await recovery.close();
    const limited = await localContext(browser,{});
    const retry = await limited.newPage();
    await retry.goto(base+"/owner/");
    await retry.getByLabel("Business email").fill("limited@example.test");
    await retry.getByRole("button",{name:"Request email code"}).click();
    await retry.getByRole("alert").filter({hasText:"limited"}).waitFor();
    await retry.reload();
    await retry.getByText(/Retry email requests in/).waitFor();
    assert.ok(await retry.getByRole("button",{name:"Request email code"}).isDisabled());
    await retry.getByLabel("Business email").fill("owner@example.test");
    await retry.getByRole("button",{name:"I already have an email code"}).click();
    await retry.getByLabel("Email code for owner@example.test").fill("123456");
    await retry.getByRole("button",{name:"Verify OTP"}).click();
    await retry.getByText(/Verified email: owner@example.test/).waitFor();
    await limited.close();

    await o.getByRole("button", { name: "Settings & workflow" }).click();
    await o.getByLabel("Customer contact information").fill("Willow reception");
    await o.getByLabel("Pickup instructions").fill("Collect at counter B");
    await o.getByRole("button", { name: "Save business settings" }).click();
    await o.getByText("Contact, pickup and order settings saved.").waitFor();
    await tick();
    await o.getByRole("button", { name: "Notifications", exact: true }).click();
    await o
      .getByRole("button", { name: "Notification settings & delivery" })
      .click();
    await o.getByRole("checkbox", { name: /WhatsApp/ }).check();
    await o.getByRole("button", { name: "Save notification settings" }).click();
    const preview = await localContext(browser, {
      viewport: { width: 320, height: 800 },
    });
    const prefs = await preview.newPage();
    await prefs.goto(base + "/orders/");
    await prefs.getByLabel("Email address").fill("buyer@example.test");
    await prefs.getByRole("button", {name:"Request email code"}).click();
    await prefs.getByLabel(/Email code for/).fill("123456");
    await prefs.getByRole("button", {name:"Verify OTP"}).click();
    await prefs.getByLabel("Your WhatsApp number").fill("+919999999982");
    await prefs.getByRole("button", {name:"Start verification"}).click();
    const wa = prefs.getByRole("link", {name:"Open WhatsApp"});
    await wa.waitFor();
    const message = new URL(await wa.getAttribute("href")).searchParams.get("text");
    const event = JSON.stringify({object:"whatsapp_business_account",entry:[{changes:[{field:"messages",value:{
      metadata:{phone_number_id:"12345"},messages:[{id:"pair-fixture",type:"text",from:"919999999982",text:{body:message}}]
    }}]}]});
    const signed = await localRequest("http://127.0.0.1:45825/hooks/whatsapp",{method:"POST",body:event,
      headers:{"x-hub-signature-256":"sha256="+crypto.createHmac("sha256","local-sandbox-fixture").update(event).digest("hex")}});
    assert.equal(signed.status,204);
    await prefs.getByRole("button", {name:"Check verification"}).click();
    await prefs
      .getByRole("button", { name: "Notifications & reminders" })
      .click();
    await prefs
      .getByRole("combobox", { name: /Business/ })
      .selectOption({ index: 1 });
    assert.equal(await prefs.getByRole("checkbox", { name: /WhatsApp/ }).isChecked(), false);
    await prefs.getByRole("checkbox", { name: /WhatsApp/ }).check();
    await prefs.getByLabel(/Travel time in minutes/).fill("8");
    await Promise.all([
      prefs.waitForResponse(
        (r) => r.url().includes("save_notification_preferences") && r.ok(),
      ),
      prefs.getByRole("button", { name: "Save my preferences" }).click(),
    ]);
    assert.ok(
      await prefs.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      "320px preference overflow",
    );
    await o.getByRole("button", { name: "New order", exact: true }).click();
    await o.getByLabel("Customer name").fill("Sana Test");
    await o
      .getByLabel("Customer phone with country code")
      .fill("+919999999982");
    await o
      .getByLabel("Service description")
      .fill("Shorten winter coat sleeves");
    await o.getByLabel("Delivery date").fill("2030-01-10");
    await o.getByLabel("Estimated price").fill("240.75");
    await o.getByLabel("Advance payment").fill("20.25");
    await o.getByRole("button", { name: "Add item detail" }).click();
    await o.getByLabel("Item type").fill("Garment");
    await o.getByLabel("Details", { exact: true }).fill("Wool coat");
    await o
      .getByLabel("Private internal note")
      .fill("Internal fitting reference");
    await o.getByLabel("Customer-visible note").fill("Bring the receipt");
    await o.getByRole("button", { name: "Create order", exact: true }).click();
    await o.getByText("Order created.", { exact: true }).waitFor();
    await o.getByText("Internal fitting reference", { exact: true }).waitFor();
    // Exercise the hosted scheduler adapter through real PostgREST and its service role.
    const { tsImport } = await import("tsx/esm/api");
    const { tick: edgeTick } = await tsImport("../supabase/functions/notification-tick/tick.ts", import.meta.url);
    const { databaseRpc } = await import("../worker/rpc.mjs");
    const stamp = String(Math.floor(Date.now() / 1000));
    const signedTick = new Request("http://127.0.0.1/notification-tick", {method:"POST", headers:{
      "x-qevanta-timestamp":stamp,
      "x-qevanta-signature":crypto.createHmac("sha256", cron).update("notification-tick:" + stamp).digest("hex"),
    }});
    const edgeResult = await edgeTick(signedTick, {NOTIFICATION_MODE:"sandbox", NOTIFICATION_CRON_SECRET:cron},
      databaseRpc("http://127.0.0.1:45822", serviceJwt));
    assert.equal(edgeResult.status, 200);
    assert.equal((await edgeResult.json()).claimed, 1);
    await prefs.reload();
    await prefs
      .getByRole("button", { name: "Notifications & reminders" })
      .click();
    await prefs
      .getByRole("combobox", { name: /Business/ })
      .selectOption({ index: 1 });
    await prefs.getByText(/SO-1 .*order created/).waitFor();
    await prefs
      .getByRole("article")
      .getByText(/WhatsApp .*Sandbox .*recorded only/)
      .waitFor();
    await prefs.getByRole("checkbox", { name: /WhatsApp/ }).uncheck();
    await Promise.all([
      prefs.waitForResponse(
        (r) => r.url().includes("save_notification_preferences") && r.ok(),
      ),
      prefs.getByRole("button", { name: "Save my preferences" }).click(),
    ]);
    await o.getByRole("button", { name: "Mark Cutting", exact: true }).click();
    await o
      .getByRole("button", { name: "Mark Stitching", exact: true })
      .waitFor();
    await o.getByLabel("Revised completion date").fill("2030-01-12");
    await o.getByRole("button", { name: "Save revised estimate" }).click();
    await o.getByText("Expected completion updated.").waitFor();
    await o.getByLabel("Note visibility").selectOption("customer");
    await o.getByLabel("Update text").fill("Sleeves prepared");
    await o.getByRole("button", { name: "Add note", exact: true }).click();
    await o.getByText("Sleeves prepared", { exact: true }).waitFor();
    await o
      .getByRole("button", { name: "Mark ready for pickup", exact: true })
      .click();
    await o
      .getByRole("button", { name: "Mark Collected", exact: true })
      .waitFor();
    const c = await localContext(browser, {
      viewport: { width: 320, height: 800 },
    });
    const p = await c.newPage();
    p.setDefaultTimeout(12000);
    await p.goto(base + "/orders/");
    await p.getByLabel("Email address").fill("buyer@example.test");
    await p.getByRole("button", { name: "Request email code" }).click();
    await p.getByLabel(/Email code for/).fill("123456");
    await p.getByRole("button", { name: "Verify OTP", exact: true }).click();
    await p.getByRole("button", { name: "Track order" }).click();
    await p.getByText("Sleeves prepared", { exact: true }).waitFor();
    await p.getByText("Collect at counter B", { exact: true }).waitFor();
    await p.getByAltText("Business UPI payment QR code").waitFor();
    await p.getByLabel("Amount you paid").fill("100.25");
    await p.getByLabel("UPI transaction reference").fill("TEST-RECEIPT");
    await p.getByRole("button", {name:"I've Paid"}).click();
    await p.getByText(/100.25 .*Awaiting Owner Verification/).waitFor();
    const cashier = await a.newPage();
    await cashier.goto(base+"/owner/orders/");
    await cashier.getByRole("button",{name:"Payment Settings"}).click();
    await cashier.getByText("UPI reference: TEST-RECEIPT").waitFor();
    await cashier.getByRole("button",{name:"Confirm bank credit"}).click();
    await cashier.getByText("Payment confirmed.").waitFor();
    await cashier.close();
    await p.reload();
    await p.getByRole("button",{name:"Track order"}).click();
    await p.getByText(/Remaining balance .*120.25/).waitFor();

    assert.equal(await p.getByText("Internal fitting reference").count(), 0);
    assert.equal(
      await p.getByRole("button", { name: "Mark Collected" }).count(),
      0,
    );
    assert.ok(
      await p.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      "Customer order overflow at 320px",
    );
    await o
      .getByRole("button", { name: "Mark Collected", exact: true })
      .click();
    await o.getByText("Collected", { exact: true }).first().waitFor();
    await o.getByRole("button", { name: "Back to orders" }).click();
    await o.getByLabel("Search ID, customer name or phone").fill("9999999982");
    await o.getByLabel("Order group").selectOption("completed");
    await o.getByRole("button", { name: "Apply filters" }).click();
    await o.getByRole("button", { name: "Manage order" }).waitFor();
    for (const width of [320, 768, 1440]) {
      await o.setViewportSize({ width, height: 840 });
      assert.ok(
        await o.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        "Owner search overflow at " + width,
      );
    }
    await tick();
    assert.equal(
      (
        await pg.query(
          "select count(*)::int n from queue_private.notify_deliveries",
        )
      ).rows[0].n,
      1,
    );
    await o.getByRole("button", {name:"New order",exact:true}).click();
    const source = o.getByLabel(/WhatsApp consent for this order/);
    assert.equal(await source.inputValue(),"");
    await o.getByLabel("Customer name").fill("Walk-in customer");
    await o.getByLabel("Customer phone with country code").fill("+919876543299");
    await source.selectOption("Phone call");
    await o.getByLabel("Service description").fill("Alter a sleeve");
    await o.getByLabel("Delivery date").fill("2020-04-10");
    await o.getByLabel("Delivery time (optional)").fill("14:00");
    await o.getByLabel("Estimated price").fill("200");
    await o.getByRole("button",{name:"Create order",exact:true}).click();
    await o.getByText("Order created.",{exact:true}).waitFor();
    await tick();
    await o.getByText("WhatsApp consent at order creation").waitFor();
    const offline = await pg.query(
      "select g.source,d.status,c.customer_id from queue_private.order_whatsapp_consent g join queue_private.notify_deliveries d using(order_id,business_id) join queue_private.notify_contacts c using(business_id,fingerprint) where c.phone=$1",
      ["+919876543299"]);
    assert.deepEqual(offline.rows,[{source:"Phone call",status:"sandbox",customer_id:null}]);
    await o.getByText("Overdue",{exact:true}).waitFor();
    await o.getByRole("button",{name:"Mark as delayed",exact:true}).click();
    const revised = o.getByLabel("Revised delivery date");
    assert.equal(await revised.evaluate(el=>el.validity.valueMissing),true);
    await revised.fill("2020-04-10");
    await o.getByLabel("Optional time").fill("16:15");
    await o.getByLabel("Delay reason (optional, private)").fill("Awaiting fabric");
    await o.getByRole("button",{name:"Confirm delay",exact:true}).click();
    await o.getByText("Delay confirmed. Delivery estimate updated.").waitFor();
    await o.getByText("Delay reason: Awaiting fabric").waitFor();
    await tick();
    const delays = await pg.query(
      "select d.template,d.status from queue_private.notify_deliveries d join queue_private.notify_contacts c using(business_id,fingerprint) where c.phone=$1 order by d.created_at",
      ["+919876543299"]);
    assert.deepEqual(delays.rows,[{template:"boutique.order_created",status:"sandbox"},{template:"boutique.order_delayed",status:"sandbox"}]);
    const legacyCustomer = await localContext(browser, {});
    await legacyCustomer.addInitScript(s => localStorage.setItem("sb-127-auth-token",JSON.stringify(s)), customerSession);
    await checkWorkspace(o, await legacyCustomer.newPage(), base, tick, pg, customer);
    await legacyCustomer.close();
    console.log(
      "Verified mobile owner and customer notification forms, sandbox worker via signed role and real PostgREST, history and opt-out.",
    );
    assert.deepEqual(errors, []);
    console.log(
      "Passed service registration, pickup configuration, order creation, price and deposit, stage advance, reschedule, notes, customer tracking and isolation, ready/collected, search and responsive layouts using local PostgREST and PostgreSQL.",
    );
  } catch (e) {
    console.error("PostgREST errors:", errors);
    throw e;
  } finally {
    await browser?.close();
    worker?.kill();
    proxy?.closeAllConnections();
    proxy?.close();
    web?.kill();
    rest?.kill();
    await pg?.end();
    await cluster.stop();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});

async function checkWorkspace(ownerPage, customerPage, base, tick, pg, adminId) {
  await ownerPage.goto(base + "/owner/register/");
  await ownerPage.waitForURL(base + "/owner/");
  await ownerPage.getByRole("heading", { name: "Willow Studio" }).waitFor();
  await ownerPage.getByRole("link", { name: "Register another business" }).click();
  for (const [label, value] of Object.entries({
    "Business name": "Elm Salon",
    "Owner name": "Mira",
    Description: "Neighborhood salon",
    "Public address": "5 Market Road",
    "Business contact phone": "+91 98765 43210",
    "First service": "Haircut",
    "Opening time": "00:00",
    "Closing time": "00:00",
  }))
    await ownerPage.getByLabel(label, { exact: true }).fill(value);
  await ownerPage.getByRole("button", { name: "Create workspace" }).click();
  await ownerPage.getByRole("heading", { name: "Elm Salon" }).waitFor();
  assert.equal(await ownerPage.getByRole("link",{name:"Order management",exact:true}).count(),0);
  await ownerPage
    .getByRole("button", { name: "Select Pro", exact: true })
    .click();
  await ownerPage.getByText("No activity in this period.").waitFor();
  const href = await ownerPage
    .getByRole("link", { name: "Preview public page" })
    .getAttribute("href");
  for (const width of [320, 768, 1440]) {
    await ownerPage.setViewportSize({ width, height: 840 });
    assert.ok(
      await ownerPage.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      "Workspace overflow at " + width,
    );
  }
  await ownerPage.addScriptTag({
    path: require.resolve("axe-core/axe.min.js"),
  });
  const violations = await ownerPage.evaluate(async () =>
    (
      await window.axe.run(document, {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa"] },
      })
    ).violations.map((v) => v.id),
  );
  assert.deepEqual(violations, []);
  assert.equal(await ownerPage.getByText(/^Staff/).count(), 0);
  const switcher = ownerPage.getByLabel("Business workspace", { exact: true });
  const salon = await switcher.inputValue();
  const boutique = await switcher.locator("option", { hasText: "Willow Studio" }).getAttribute("value");
  await switcher.selectOption(boutique);
  await ownerPage.getByRole("button", { name: "New order", exact: true }).waitFor();
  await ownerPage.reload();
  await ownerPage.getByRole("heading", { name: "Willow Studio" }).waitFor();
  await ownerPage.goto(base + "/owner/orders/?business=" + crypto.randomUUID());
  await ownerPage.getByRole("alert").filter({ hasText: "do not have access" }).waitFor();
  assert.equal(await ownerPage.getByRole("button", { name: "New order", exact: true }).count(), 0);
  await ownerPage.goto(base);
  await ownerPage.waitForURL(base + "/owner/");
  await ownerPage.getByLabel("Business workspace", { exact: true }).selectOption(salon);
  await ownerPage
    .getByRole("button", { name: "Open queue", exact: true })
    .click();
  await ownerPage
    .getByRole("button", { name: "Notification settings & delivery" })
    .click();
  await ownerPage.getByRole("checkbox", { name: /WhatsApp/ }).check();
  await ownerPage
    .getByRole("button", { name: "Save notification settings" })
    .click();
  await customerPage.goto(base + href);
  await customerPage.getByRole("link", { name: "Open live queue" }).click();
  await customerPage
    .getByRole("button", { name: "Notifications & reminders" })
    .click();
  await customerPage.getByRole("checkbox", { name: /WhatsApp/ }).check();
  await customerPage
    .getByRole("button", { name: "Save my preferences" })
    .click();
  await customerPage.getByLabel("Your name").fill("Existing customer");
  await customerPage
    .getByRole("button", { name: "Join queue", exact: true })
    .click();
  await customerPage
    .getByRole("heading", { name: "Your queue token" })
    .waitFor();
  await tick();
  await customerPage.context().setOffline(true);
  await customerPage.getByRole("button", { name: "Confirm arrival" }).click();
  await customerPage.getByRole("alert").first().waitFor();
  await customerPage.context().setOffline(false);
  await customerPage.reload();
  await customerPage
    .getByRole("button", { name: "Notifications & reminders" })
    .click();
  await customerPage.getByText(/Arrival reminder for #1.*sandbox/).waitFor();
  await customerPage.getByRole("button", { name: "Confirm arrival" }).click();
  await customerPage.getByText(/Arrival · Arrived/).waitFor();
  await ownerPage.reload();
  await ownerPage.getByRole("button", { name: /Call next/ }).click();
  await ownerPage.getByRole("button", { name: "Complete & next" }).click();
  await ownerPage.getByText(/Haircut · completed/).waitFor();
  await ownerPage.getByRole("button",{name:"Show QR code"}).click();
  const qrUrl = await ownerPage.getByRole("link",{name:"Open business page"}).getAttribute("href");
  const guestContext = await localContext(ownerPage.context().browser(),{viewport:{width:360,height:800}});
  const mobile = await guestContext.newPage();
  const otpCalls = [];
  mobile.on("request",req => { if (req.url().includes("/auth/v1/otp")) otpCalls.push(req.url()); });
  await mobile.goto(base+qrUrl);
  await mobile.getByLabel("Your name").fill("Asha");
  await mobile.getByLabel("Indian mobile number").fill("9876543210");
  await mobile.getByRole("button",{name:"Join queue",exact:true}).click();
  await mobile.getByRole("heading",{name:"Your queue token"}).waitFor();
  await mobile.reload();
  await mobile.getByRole("button",{name:"Confirm arrival"}).click();
  await mobile.getByText(/Arrival · Arrived/).waitFor();
  await ownerPage.reload();
  await ownerPage.getByText(/Haircut · Asha/).first().waitFor();
  await mobile.getByRole("button",{name:"Cancel token"}).click();
  await mobile.getByRole("button",{name:"Confirm cancellation"}).click();
  await mobile.getByText(/Haircut · cancelled/).waitFor();
  assert.deepEqual(otpCalls,[]);
  await guestContext.close();
  await pg.query("insert into queue_private.platform_admins values ($1)", [
    adminId,
  ]);
  await customerPage.goto(base + "/admin/");
  await customerPage.getByRole("heading", { name: "Platform usage" }).waitFor();
  assert.equal(
    (await localRequest("http://127.0.0.1:45825/readyz")).status,
    200,
  );
  console.log(
    "Passed onboarding, test subscription, public profile, mobile accessibility, remote queue, sandbox reminder, offline recovery, service completion and admin health.",
  );
}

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
const productionAdmin = process.argv.includes("--production-admin");
const productionNavigation = productionAdmin || process.argv.includes("--production-navigation");
const adminPreview = process.argv.includes("--admin-preview");
const productionSite = "https://www.qevanta.in";
const productionSupabase = "https://xwaomlggrhfsvqjfldlt.supabase.co";
const postgrest = process.env.POSTGREST_BIN || "postgrest";
execFileSync(postgrest, ["--version"], { stdio: "ignore", windowsHide: true });
execFileSync("python", ["--version"], { stdio: "ignore", windowsHide: true });
async function localContext(browser, options) {
  const context = await browser.newContext({ reducedMotion: "reduce", serviceWorkers: "block", ...options });
  await context.route("**/*", async route => {
    const url = new URL(route.request().url());
    // The deployed frontend can be tested with the local Auth and database fixtures.
    // Never forward fixture authentication or mutations to hosted Supabase.
    if (productionNavigation && url.origin === productionSupabase) {
      const response = await route.fetch({
        url: "http://127.0.0.1:45822" + url.pathname + url.search,
        maxRedirects: 0,
      });
      await route.fulfill({
        response, headers: { ...response.headers(), "access-control-allow-origin": productionSite },
      });
    } else if (url.hostname === "127.0.0.1" ||
        (productionNavigation && url.origin === productionSite && !route.request().headers().authorization)) {
      await route.continue();
    } else {
      await route.abort();
    }
  });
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
  if (adminPreview) {
    const html = await fs.readFile("out/admin/index.html", "utf8");
    const assets = [...html.matchAll(/<script[^>]+src="(\/_next\/static\/[^"]+\.js)"/g)];
    const js = (await Promise.all(assets.map(([,asset]) => fs.readFile(path.join("out",asset),"utf8")))).join("");
    assert.ok(js.includes("http://127.0.0.1:45822") && js.includes("local-fixture") && !js.includes(productionSupabase),
      "Build with the isolated local Supabase URL and fixture key before starting the admin preview.");
  }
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
        if (response.status >= 400 && !(
          (response.status === 401 || response.status === 403) && req.url === "/rest/v1/rpc/platform_admin_read"))
          errors.push("RPC returned " + response.status + " for " + req.url);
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
    if (adminPreview) {
      await pg.query("insert into queue_private.platform_admins values ($1)", [buyer]);
      const [boutique,alterations]=await seedAdminPreview(pg,ownerSession);
      await seedAdminHistory(pg,buyer,boutique,alterations);
      console.log("Local admin preview: " + base + "/admin/ (buyer@example.test, fixture code 123456)");
      await new Promise(resolve => {
        process.once("SIGINT", resolve);
        process.once("SIGTERM", resolve);
      });
      return;
    }
    browser = await chromium.launch({
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
      headless: true,
    });
    if (productionAdmin || process.argv.includes("--super-admin")) {
      await checkAdmin(browser, productionAdmin ? productionSite : base, pg, ownerSession, buyerSession, buyer);
      assert.deepEqual(errors, []);
      return;
    }
    if (productionNavigation || process.argv.includes("--whatsapp-pilot")) {
      async function rpc(name, args) {
        const response = await localRequest("http://127.0.0.1:45822/rest/v1/rpc/"+name,{
          method:"POST",headers:{Authorization:"Bearer "+ownerSession.access_token,"Content-Type":"application/json"},
          body:JSON.stringify(args),
        });
        const body = await response.text();
        assert.ok(response.ok,body);
        return body ? JSON.parse(body) : null;
      }
      const shop = await rpc("onboard_business",{
        request_key:crypto.randomUUID(),details:{owner_name:"Owner",name:"Pilot Boutique",address:"Market",
          category:"Boutique & Tailoring",contact:"9876543210"},
      });
      await rpc("configure_notifications",{
        shop,enabled:["whatsapp"],arrival_buffer:10,approaching:2,significant_delay:15,template_profile:"standard",
      });
      const order = await rpc("create_service_order",{
        shop,request_key:crypto.randomUUID(),details:{name:"Pilot customer",phone:"+919876543299",
          category:"Boutique & Tailoring",description:"Alteration",date:"2031-05-01",estimate:0,advance:0,
          whatsapp_consent_source:"In person"},
      });
      const pilotOrder = (await pg.query("select business_id,order_no from queue_private.service_orders where id=$1",[order])).rows[0];
      await checkPilotControls(browser,productionNavigation ? productionSite : base,pg,ownerSession,pilotOrder,true);
      await checkAutomaticPilot(browser,productionNavigation ? productionSite : base,pg,ownerSession,shop);
      assert.deepEqual(errors,[]);
      return;
    }
    await checkLanding(browser, base);
    const a = await localContext(browser, {
      viewport: { width: 390, height: 844 },
    });
    const o = await a.newPage();
    o.setDefaultTimeout(12000);
    await o.clock.install();
    await o.goto(base + "/owner/register/");
    const ownerTheme = o.getByRole("button", { name: "Light mode", exact: true });
    await ownerTheme.click();
    assert.equal(await o.locator("html").getAttribute("data-theme"), "light");
    await ownerTheme.click();
    const registration = o.getByRole("region", { name: "Business registration" });
    await registration.getByText("Step 1 of 3 · Verify your email").waitFor();
    for (const title of ["Automatic WhatsApp Updates", "Live Queue Dashboard", "QR Code for Your Counter"])
      await o.getByRole("heading", { name: title, exact: true }).waitFor();
    assert.equal(await o.getByRole("link", { name: "Customer website" }).count(), 0);
    assert.equal(await o.getByRole("button", { name: "I already have an email code" }).count(), 0);
    for (const width of [320, 390, 768, 1440]) {
      await o.setViewportSize({ width, height: 844 });
      assert.ok(await o.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        "Registration overflow at " + width);
    }
    await o.setViewportSize({ width: 390, height: 844 });
    const emailField = registration.getByLabel("Business email", { exact: true });
    const sendCode = registration.getByRole("button", { name: "Send me a code", exact: true });
    const emailCode = registration.getByLabel("Email code for owner@example.test");
    const verifyCode = registration.getByRole("button", { name: "Verify and Continue", exact: true });
    await emailField.fill("owner@example.test");
    await sendCode.click();
    await registration.getByText("Step 2 of 3 · Enter the code").waitFor();
    assert.equal(await registration.locator(".registration-code-boxes span").count(), 6);
    assert.ok(await verifyCode.isDisabled());
    await registration.getByRole("button", { name: "Change Email" }).click();
    await registration.getByText("Step 1 of 3 · Verify your email").waitFor();
    assert.equal(await emailField.inputValue(), "owner@example.test");
    await o.clock.fastForward(61000);
    await sendCode.click();
    const resendCode = registration.getByRole("button", { name: /^Resend Code/ });
    await resendCode.waitFor();
    assert.ok(await resendCode.isDisabled());
    await o.clock.fastForward(61000);
    await Promise.all([o.waitForResponse(response => response.url().includes("/auth/v1/otp") && response.ok()),
      resendCode.click()]);
    await emailCode.fill("000000");
    await verifyCode.click();
    await registration.getByRole("alert").filter({ hasText: "Invalid verification code" }).waitFor();
    await emailCode.fill("111111");
    await verifyCode.click();
    await registration.getByRole("alert").filter({ hasText: "expired" }).waitFor();
    await emailCode.fill("123456");
    await verifyCode.click();
    await registration.getByText("Step 3 of 3 · Business details").waitFor();
    await registration.getByText("Email verified", { exact: true }).waitFor();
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
    assert.equal(await o.getByRole("link",{name:"Live Queue"}).count(),0);
    assert.equal(await o.getByRole("navigation",{name:"Main navigation"}).count(),0);
    assert.equal(await o.getByText("Phase 1 demo",{exact:true}).count(),0);
    assert.equal(await o.getByText(/Test billing/).count(),0);
    await o.getByRole("heading", { name: "Recent orders" }).waitFor();
    await o.getByText("No orders yet.", { exact: true }).waitFor();
    const menu = o.getByRole("button", { name: "Menu", exact: true });
    assert.equal(await menu.getAttribute("aria-expanded"), "false");
    await menu.click();
    const boutiqueNav = o.getByRole("navigation", { name: "Business navigation" });
    assert.deepEqual(await boutiqueNav.getByRole("link").allTextContents(),
      ["Dashboard", "Orders", "Notifications", "Settings"]);
    assert.equal(await boutiqueNav.getByRole("link", { name: "Dashboard" }).getAttribute("aria-current"), "page");
    await menu.click();
    await o.getByRole("link",{name:"Customer website"}).click();
    await o.waitForURL(base + "/?site=customer");
    assert.equal(await o.getByRole("navigation",{name:"Main navigation",includeHidden:true}).count(), 0);
    await o.goto(base + "/discover/");
    await o.locator("header").getByRole("link",{name:"Qevanta home"}).click();
    await o.waitForURL(base + "/?site=customer");
    await o.locator("header").getByRole("link",{name:"Register Business",exact:true}).click();
    await o.waitForURL(base + "/owner/");
    await clickBusinessNav(o, "Orders");
    await clickBusinessNav(o, "Settings");
    await o.getByRole("link", { name: "Payment Settings" }).click();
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
    await linkPage.getByRole("heading", { name: "Willow Studio" }).waitFor();
    await linkPage.locator(".owner-account summary").click();
    await linkPage.getByText(/Verified email: owner@example.test/).waitFor();
    await linkPage.locator(".owner-account summary").click();
    await linkPage.reload();
    await linkPage.getByRole("heading", { name: "Willow Studio" }).waitFor();
    await linkPage.locator(".owner-account summary").click();
    await linkPage.getByText(/Verified email: owner@example.test/).waitFor();
    await linkPage.locator(".owner-account summary").click();
    await linkPage.goto(base+"/owner/orders/");
    await linkPage.getByRole("heading", {name:"Willow Studio"}).waitFor();
    await linkPage.locator(".owner-account summary").click();
    await linkPage.getByRole("button",{name:"Sign out"}).click();
    await linkPage.getByLabel("Business email").waitFor();
    await linkPage.reload();
    await linkPage.getByLabel("Business email").waitFor();
    await linkContext.close();
    const recovery = await localContext(browser,{});
    await recovery.addInitScript(session => {
      if (sessionStorage.getItem("fixture-legacy-seeded")) return;
      localStorage.setItem("sb-127-auth-token",JSON.stringify(session));
      sessionStorage.setItem("fixture-legacy-seeded","1");
    },legacySession);
    const recover = await recovery.newPage();
    await recover.goto(base+"/owner/register/");
    await recover.getByText("Link your business email to keep this workspace").waitFor();
    assert.equal(await recover.getByRole("button",{name:"Create workspace"}).count(),0);
    await recover.getByLabel("Business email").fill("owner@example.test");
    await recover.getByRole("button",{name:"Send me a code"}).click();
    await recover.getByLabel("Email code for owner@example.test").fill("654321");
    await recover.getByRole("button",{name:"Verify and Continue"}).click();
    await recover.waitForURL(base+"/owner/");
    await recover.getByRole("heading", { name: "Willow Studio" }).waitFor();
    await recover.locator(".owner-account summary").click();
    await recover.getByText(/Verified email: owner@example.test/).waitFor();
    await recover.locator(".owner-account summary").click();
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
    await retry.getByRole("heading", { name: "Willow Studio" }).waitFor();
    await retry.locator(".owner-account summary").click();
    await retry.getByText(/Verified email: owner@example.test/).waitFor();
    await retry.locator(".owner-account summary").click();
    await limited.close();

    await clickBusinessNav(o, "Settings");
    await o.getByLabel("Customer contact information").fill("Willow reception");
    await o.getByLabel("Pickup instructions").fill("Collect at counter B");
    await o.getByRole("button", { name: "Save business settings" }).click();
    await o.getByText("Contact, pickup and order settings saved.").waitFor();
    await tick();
    await clickBusinessNav(o, "Notifications");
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
    await clickBusinessNav(o, "Dashboard");
    await o.getByRole("link", { name: "New Order", exact: true }).click();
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
    const pilotOrder = (await pg.query(`select business_id,order_no from queue_private.service_orders
      where customer_phone=$1`,["+919999999982"])).rows[0];
    await checkPilotControls(browser,base,pg,ownerSession,pilotOrder);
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
    await clickBusinessNav(cashier, "Settings");
    await cashier.getByRole("link",{name:"Payment Settings"}).click();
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
    await clickBusinessNav(o, "Dashboard");
    await o.locator(".business-metrics").getByText("Completed", { exact: true }).waitFor();
    assert.equal(await o.locator(".business-metrics > div").filter({ hasText: "Completed" }).locator("dd").innerText(), "1");
    await o.getByRole("link", { name: /^View order SO-/ }).first().click();
    await o.getByRole("button", { name: "Back to orders" }).waitFor();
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
    await o.getByRole("link", {name:"New Order",exact:true}).click();
    const source = o.getByRole("checkbox", { name: "Customer agrees to WhatsApp updates for this order" });
    assert.equal(await source.isChecked(),false);
    await o.getByLabel("Customer name").fill("Walk-in customer");
    await o.getByLabel("Customer phone with country code").fill("+919876543299");
    await source.check();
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
    assert.deepEqual(offline.rows,[{source:"Owner attestation",status:"sandbox",customer_id:null}]);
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
    if (process.env.QEVANTA_BROWSER_NAV_DEBUG === "1" && browser) {
      for (const page of browser.contexts().flatMap(context => context.pages())) {
        const url = new URL(page.url());
        if (!url.pathname.startsWith("/owner/")) continue;
        const state = await page.evaluate(() => ({
          restoringSession: document.body.innerText.includes("Restoring session"),
          ownerLoginVisible: !!document.querySelector("input[type=email]"),
          workspaceVisible: !!document.querySelector(".business-sidebar-header"),
          accessDenied: !!document.querySelector('[role=alert]'),
          localSessionPresent: Object.keys(localStorage).some(key => /^sb-.*-auth-token$/.test(key)),
        })).catch(() => null);
        console.error("Owner navigation state:", url.pathname, state);
      }
    }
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

async function checkPilotControls(browser,base,pg,ownerSession,order,verifyNavigation=false) {
  await pg.query("insert into queue_private.whatsapp_pilots(business_id,paused) values($1,false)",[order.business_id]);
  const context = await localContext(browser,{viewport:{width:390,height:844}});
  try {
    await context.addInitScript(({key,session})=>localStorage.setItem(key,JSON.stringify(session)),{
      key: productionNavigation ? "sb-xwaomlggrhfsvqjfldlt-auth-token" : "sb-127-auth-token", session: ownerSession,
    });
    const page = await context.newPage();
    if (verifyNavigation) {
      await page.goto(base+"/owner/orders/?business="+order.business_id);
      await clickBusinessNav(page,"Settings");
      await page.getByRole("link",{name:"Payment Settings",exact:true}).click();
      await page.getByRole("heading",{name:"Payment Settings",exact:true}).first().waitFor();
      await page.reload();
      await page.getByRole("heading",{name:"Payment Settings",exact:true}).first().waitFor();
      await clickBusinessNav(page,"Notifications");
    } else {
      await page.goto(base+"/owner/?business="+order.business_id+"&view=notifications");
    }
    const pilot = page.getByRole("region",{name:"WhatsApp pilot",exact:true});
    await pilot.getByRole("heading",{name:"WhatsApp pilot",exact:true}).waitFor();
    assert.equal(await page.getByRole("button",{name:"Notification settings & delivery"}).getAttribute("aria-expanded"),"false");
    assert.equal(await pilot.getByRole("heading").evaluate(el=>el.getBoundingClientRect().top<innerHeight),true);
    await pilot.getByLabel("Consented order number").fill(String(order.order_no));
    await pilot.getByRole("button",{name:"Authorize recipient",exact:true}).click();
    await pilot.getByText("Authorized from SO-"+order.order_no).waitFor();
    await pilot.getByRole("button",{name:"Pause WhatsApp pilot",exact:true}).click();
    await pilot.getByText("Pilot paused",{exact:true}).waitFor();
    await pilot.getByRole("button",{name:"Revoke recipient from SO-"+order.order_no,exact:true}).click();
    await pilot.getByText("No recipients authorized.",{exact:true}).waitFor();
  } finally {
    await context.close();
  }
  console.log("Verified mobile pilot authorization, pause and revocation via PostgREST.");
}

async function checkAutomaticPilot(browser,base,pg,ownerSession,shop) {
  await pg.query(`update queue_private.whatsapp_pilots set automatic_enrollment=true,paused=false,
    live_event_floor=now(),daily_attempt_limit=20,monthly_reservation_limit_paise=30000 where business_id=$1`,[shop]);
  await pg.query("select public.report_boutique_whatsapp_worker($1,'sandbox')",[shop]);
  const context = await localContext(browser,{viewport:{width:390,height:844}});
  try {
    await context.addInitScript(({key,session})=>localStorage.setItem(key,JSON.stringify(session)),{
      key: productionNavigation ? "sb-xwaomlggrhfsvqjfldlt-auth-token" : "sb-127-auth-token", session:ownerSession,
    });
    const page = await context.newPage();
    await page.goto(base+"/owner/?business="+shop+"&view=new");
    const checkbox=page.getByRole("checkbox",{name:"Customer agrees to WhatsApp updates for this and future orders"});
    await checkbox.waitFor();
    assert.equal(await checkbox.isChecked(),false);
    await page.getByLabel("Customer name").fill("New pilot customer");
    await page.getByLabel("Customer phone with country code").fill("+919876543298");
    await checkbox.check();
    await page.getByLabel("Service description").fill("Alteration");
    await page.getByLabel("Delivery date").fill("2031-05-02");
    await page.getByLabel("Estimated price").fill("100");
    await page.getByRole("button",{name:"Create order",exact:true}).click();
    await page.getByText("Order created.",{exact:true}).waitFor();
    await page.goto(base+"/owner/?business="+shop+"&view=notifications");
    const pilot=page.getByRole("region",{name:"WhatsApp pilot",exact:true});
    await pilot.getByText("Authorized from SO-2",{exact:true}).waitFor();
    await pilot.getByText(/0 of 20 send attempts used today/).waitFor();
    await pilot.getByText("Sandbox · recorded only",{exact:true}).waitFor();
    assert.equal(await pilot.getByLabel("Consented order number").count(),0);
    await page.getByRole("button",{name:"Notification settings & delivery"}).click();
    await page.getByRole("button",{name:"Save notification settings"}).waitFor();
    assert.equal(await page.getByLabel("Arrival buffer (minutes)").count(),0);
    await pg.query(`update queue_private.notify_deliveries set status='failed',failed_at=now()
      where business_id=$1 and status='pending'`,[shop]);
    await pg.query(`insert into queue_private.whatsapp_pilot_usage(business_id,local_day,attempts,reserved_paise,limited)
      values($1,(now() at time zone 'Asia/Kolkata')::date,20,2000,1)`,[shop]);
    await page.reload();
    await pilot.getByRole("alert").filter({hasText:"WhatsApp delivery failures need review"}).waitFor();
    await pilot.getByRole("alert").filter({hasText:"A pilot limit blocked 1 messages today"}).waitFor();
  } finally {
    await context.close();
  }
  console.log("Verified automatic consent enrollment, boutique controls, and delivery and budget alerts.");
}

async function seedAdminPreview(pg, ownerSession) {
  const shops = [
    ["Threadline Boutique","Boutique & Tailoring",13], ["Marigold Alterations","Boutique & Tailoring",12],
    ["Studio Eight Salon","Salon",1], ["Northside Barber Co.","Barber",2],
    ["Maple Family Clinic","Clinic",5], ["Wheelhouse Repair","Bike & Motorcycle Repair",6],
    ["Bright Home Appliance","Appliance Repair",8], ["The Lunch Counter","Restaurant",10],
    ["Copper Leaf Salon","Salon",11], ["Little Loom Studio","Boutique & Tailoring",13],
  ];
  const ids = [];
  for (const [name,category,days] of shops) {
    const seed=await localRequest("http://127.0.0.1:45822/rest/v1/rpc/onboard_business",{
      method:"POST",headers:{Authorization:"Bearer "+ownerSession.access_token,"Content-Type":"application/json"},
      body:JSON.stringify({request_key:crypto.randomUUID(),details:{
        owner_name:"Fixture Owner",name,address:"Market Road",category,contact:"9876543210",
        service:"Standard visit",minutes:25,opens:"09:00",closes:"19:00",
      }}),
    });
    const body=await seed.text();
    assert.ok(seed.ok,body);
    const id=JSON.parse(body);
    ids.push(id);
    await pg.query("update queue_private.platform_audit set at=now()-make_interval(days=>$2) where business_id=$1 and kind='onboarded'",[id,days]);
    await pg.query("update public.queue_events set created_at=now()-make_interval(days=>$2) where business_id=$1 and kind='registered'",[id,days]);
  }

  for (const [i,id] of ids.slice(0,2).entries()) {
    await pg.query("update queue_private.subscriptions set plan='business' where business_id=$1",[id]);
    await pg.query(`insert into queue_private.notify_settings (business_id,channels) values ($1,array['whatsapp']::queue_private.notify_channel[])
      on conflict (business_id) do update set channels=excluded.channels`,[id]);
    await pg.query(`insert into queue_private.whatsapp_pilots
      (business_id,paused,automatic_enrollment,worker_mode,worker_checked_at,live_event_floor,daily_attempt_limit,monthly_reservation_limit_paise,attempt_reservation_paise)
      values ($1,false,true,'sandbox',now(),now()-interval '14 days',100,50000,15)`,[id]);
    await pg.query(`insert into queue_private.whatsapp_pilot_usage (business_id,local_day,attempts,reserved_paise,limited)
      select $1,(now() at time zone 'Asia/Kolkata')::date-g,
        case when g=0 then $2::int else 23+(g*11)%37 end,
        (case when g=0 then $2::int else 23+(g*11)%37 end)*15,case when g=0 then $3::int else 0 end
      from generate_series(0,$4::int) g`,[id,i===0?48:26,i===0?2:0,shops[i][2]]);
    await pg.query(`with created as (
      insert into queue_private.service_orders
       (business_id,customer_name,customer_phone,customer_fingerprint,description,workflow_id,created_at,completed_at,
        promised_date,timezone,due_at,estimate_paise,advance_paise)
      select $1,'Fixture customer','+919000000001',queue_private.phone_fingerprint('919000000001'),'Garment alteration',
       queue_private.order_workflow($1,'Boutique & Tailoring'),now()-make_interval(days=>(g*17+g/9)%($3::int+1)),
       case when g%4<>0 then now() end,current_date+7,'Asia/Kolkata',now()+interval '7 days',180000,50000
      from generate_series(1,$2::int) g returning *
    ) select count(*) from created`,[id,i===0?108:72,shops[i][2]]);
    await pg.query(`insert into queue_private.notify_contacts(business_id,fingerprint,phone)
      values($1,queue_private.phone_fingerprint('919000000001'),'+919000000001') on conflict do nothing`,[id]);
    await pg.query(`with sample as (
      select o.*,row_number() over(order by o.order_no) as ix from queue_private.service_orders o where o.business_id=$1
    ), delivery as (
      select sample.*,case when ix%15=0 then 'failed' when ix%16=0 then 'pending'
       when ix%13=0 then 'suppressed' else 'delivered' end as disposition,
       case when ix%4=0 then now() else created_at end as message_time from sample
    )
    insert into queue_private.notify_deliveries(business_id,fingerprint,order_id,event_type,event_key,channel,template,reference,
      created_at,scheduled_at,attempts,status,sent_at,delivered_at,failed_at,last_error)
    select business_id,customer_fingerprint,id,'order_created',1,'whatsapp','boutique.order_created','SO-'||order_no,
      message_time,message_time,(disposition in ('failed','delivered'))::int,disposition,
      case when disposition='delivered' then message_time end,case when disposition='delivered' then message_time end,
      case when disposition='failed' then message_time end,case when disposition='failed' then 'Provider code 131026' end
    from delivery`,[id]);
  }

  const customer = (await pg.query("select id from auth.users where phone is not null limit 1")).rows[0].id;
  const verification = (await pg.query(`insert into queue_private.customer_verifications(fingerprint)
    values(queue_private.phone_fingerprint('919000000002')) returning id`)).rows[0].id;
  for(const [i,id] of ids.slice(2,5).entries()) {
    await pg.query(`insert into public.queue_tokens(business_id,customer_id,verification_id,request_id,number,service_id,service_name,minutes,status,created_at,ended_at,contact_fingerprint)
      select $1,$2,$3,gen_random_uuid(),g,s.id,s.name,s.minutes,'completed',visit.at,visit.at+interval '25 minutes',
       queue_private.phone_fingerprint('919000000002')
      from generate_series(1,60) g cross join lateral (select * from public.services where business_id=$1 limit 1) s
      cross join lateral (select now()-make_interval(days=>(g*11+g/4)%($4::int+1),mins=>g*3) as at) visit`,[id,customer,verification,shops[i+2][2]]);
  }
  await pg.query("update queue_private.subscriptions set suspended=true where business_id=$1",[ids.at(-1)]);
  await pg.query("select public.report_notification_worker(array[]::text[])");
  return ids;
}

async function seedAdminHistory(pg,actor,boutique,alterations) {
  // Only the explicitly loopback-only preview calls this fixture.
  await pg.query("begin");
  try {
    await pg.query("select set_config('request.jwt.claims',$1,true)",[JSON.stringify({sub:actor})]);
    const change=async (shop,action,details,reason)=>{
      const {rows}=await pg.query("select public.platform_admin_manage_read('whatsapp',$1)->'policy' as policy",[shop]);
      await pg.query("select public.platform_admin_change($1,$2,$3,$4,$5)",[shop,action,rows[0].policy,details,reason]);
    };
    await change(boutique,"limits",{daily_limit:110,monthly_limit_paise:50000},"Allow for the weekend order schedule");
    await change(alterations,"pause",{},"Validate the sender settings before resuming");
    await change(alterations,"resume",{},"Sender checks completed");
    await pg.query("commit");
  } catch(error) {
    await pg.query("rollback");
    throw error;
  }
}

async function checkAdmin(browser,base,pg,ownerSession,adminSession,adminId) {
  await seedAdminPreview(pg,ownerSession);
  await pg.query("insert into queue_private.platform_admins values ($1)",[adminId]);
  const owner=await localContext(browser,{viewport:{width:1440,height:900}});
  const admin=await localContext(browser,{viewport:{width:1440,height:900}});
  const mobile=await localContext(browser,{viewport:{width:390,height:844}});
  const storageKey = productionAdmin ? "sb-xwaomlggrhfsvqjfldlt-auth-token" : "sb-127-auth-token";
  try {
    await owner.addInitScript(({key,session}) => localStorage.setItem(key,JSON.stringify(session)),{key:storageKey,session:ownerSession});
    const denied=await owner.newPage();
    await denied.goto(base+"/admin/");
    await denied.getByRole("alert").getByText("Platform administrator access is required.").waitFor();
    assert.equal(await denied.getByRole("navigation",{name:"Admin sections"}).count(),0);

    const desktop=await admin.newPage();
    await desktop.goto(base+"/admin/");
    const request=desktop.waitForRequest(r=>r.url().endsWith("/auth/v1/otp"));
    await desktop.getByLabel("Business email").fill("buyer@example.test");
    await desktop.getByRole("button",{name:"Request email code",exact:true}).click();
    assert.equal((await request).postDataJSON().create_user,false);
    await desktop.getByLabel("Email code for buyer@example.test").fill("123456");
    await desktop.getByRole("button",{name:"Verify OTP",exact:true}).click();
    await desktop.getByRole("heading",{name:"Overview",exact:true}).waitFor();
    await desktop.getByRole("heading",{name:"Registrations and activity"}).waitFor();
    await desktop.reload();
    await desktop.getByRole("heading",{name:"Registrations and activity"}).waitFor();
    const nav=desktop.getByRole("navigation",{name:"Admin sections"});
    assert.deepEqual((await nav.getByRole("button").allTextContents()).map(s=>s.trim()),["Overview","Businesses","WhatsApp","System Health","Billing","Audit Logs"]);
    await desktop.getByRole("button",{name:"Collapse sidebar"}).click();
    await nav.waitFor({state:"hidden"});
    await desktop.getByRole("button",{name:"Expand sidebar"}).click();
    await nav.getByRole("button",{name:"Businesses"}).click();
    await desktop.getByLabel("Business name").fill("Threadline");
    await desktop.getByLabel("Category",{exact:true}).selectOption("Boutique & Tailoring");
    await desktop.getByLabel("Status",{exact:true}).selectOption("active");
    await desktop.getByRole("button",{name:"Search",exact:true}).click();
    await desktop.getByRole("button",{name:"Threadline Boutique"}).click();
    await desktop.getByRole("heading",{name:"Threadline Boutique"}).waitFor();
    await desktop.getByText("owner@example.test",{exact:true}).waitFor();
    const confirm=async reason=>{
      await desktop.getByRole("textbox",{name:"Reason",exact:true}).fill(reason);
      await desktop.getByRole("button",{name:"Confirm change",exact:true}).click();
    };
    await desktop.getByRole("button",{name:"Suspend business",exact:true}).click();
    assert.equal(await desktop.getByRole("textbox",{name:"Reason",exact:true}).evaluate(el=>el.validity.valueMissing),true);
    await confirm("Fixture suspension review");
    await desktop.getByRole("button",{name:"Reactivate business",exact:true}).click();
    await confirm("Fixture tenant restored");
    await desktop.getByRole("button",{name:"Suspend business",exact:true}).waitFor();
    await desktop.getByRole("button",{name:"Back to directory"}).click();
    await nav.getByRole("button",{name:"WhatsApp",exact:true}).click();
    await desktop.getByRole("heading",{name:"Recent delivery errors"}).waitFor();
    await desktop.getByRole("progressbar",{name:"Threadline Boutique monthly reservation"}).waitFor();
    assert.equal(await desktop.getByText("Delivery success rate",{exact:true}).count(),2);
    const unconfigured=desktop.getByRole("row").filter({has:desktop.getByRole("rowheader",{name:"Studio Eight Salon",exact:true})});
    await unconfigured.getByText("WhatsApp not configured",{exact:true}).waitFor();
    assert.equal(await unconfigured.getByRole("button").count(),0);
    assert.equal(await desktop.getByRole("button",{name:/^Manage WhatsApp for/}).count(),2);
    const manage=desktop.getByRole("button",{name:"Manage WhatsApp for Threadline Boutique"});
    assert.equal((await manage.innerText()).trim(),"Manage");
    await manage.click();
    await desktop.getByRole("button",{name:"Edit limits"}).click();
    await desktop.getByLabel("Daily attempt limit",{exact:true}).fill("120");
    await desktop.getByLabel("Monthly reservation ceiling (INR)",{exact:true}).fill("550");
    await confirm("Fixture limit adjustment");
    await desktop.getByRole("progressbar",{name:"Monthly reservation",exact:true})
      .and(desktop.locator('progress[max="55000"]')).waitFor();
    assert.equal(await desktop.getByRole("progressbar",{name:"Daily attempts",exact:true}).getAttribute("max"),"120");
    await desktop.getByRole("button",{name:"Disable automatic enrollment",exact:true}).click();
    await confirm("Fixture enrollment disabled");
    await desktop.getByRole("button",{name:"Enable automatic enrollment",exact:true}).click();
    await confirm("Fixture enrollment enabled");
    await desktop.getByRole("button",{name:"Disable WhatsApp",exact:true}).click();
    await confirm("Fixture WhatsApp disabled");
    const resume=desktop.getByRole("button",{name:"Resume delivery",exact:true});
    await resume.waitFor();
    assert.equal(await resume.isDisabled(),true);
    await desktop.getByRole("button",{name:"Enable WhatsApp",exact:true}).click();
    await confirm("Fixture WhatsApp enabled");
    await desktop.getByRole("button",{name:"Resume delivery",exact:true}).click();
    await confirm("Fixture review complete");
    await desktop.getByRole("button",{name:"Emergency pause",exact:true}).click();
    await confirm("Fixture emergency pause");
    await desktop.getByRole("button",{name:"Resume delivery",exact:true}).waitFor();
    await nav.getByRole("button",{name:"Audit Logs"}).click();
    await desktop.getByText("Fixture emergency pause",{exact:true}).waitFor();
    for (const reason of ["Fixture enrollment disabled","Fixture enrollment enabled","Fixture WhatsApp disabled","Fixture WhatsApp enabled","Fixture review complete"])
      await desktop.getByText(reason,{exact:true}).waitFor();
    await desktop.getByLabel("Action",{exact:true}).selectOption("limits");
    await desktop.getByText("Fixture limit adjustment",{exact:true}).waitFor();
    assert.equal(await desktop.getByText("Fixture emergency pause",{exact:true}).count(),0);
    await nav.getByRole("button",{name:"Billing",exact:true}).click();
    await desktop.getByText(/Meta balance and actual charges are unavailable/).waitFor();
    await desktop.getByRole("term").filter({hasText:/^Estimated today$/}).waitFor();
    await desktop.getByText("Last updated",{exact:false}).waitFor();
    await desktop.getByRole("button",{name:"Light mode"}).click();
    assert.equal(await desktop.locator("html").getAttribute("data-theme"),"light");
    await desktop.getByRole("button",{name:"Sign out",exact:true}).click();
    await desktop.getByRole("button",{name:"Request email code",exact:true}).waitFor();

    await mobile.addInitScript(({key,session}) => localStorage.setItem(key,JSON.stringify(session)),{key:storageKey,session:adminSession});
    const phone=await mobile.newPage();
    await phone.goto(base+"/admin/");
    await phone.getByRole("heading",{name:"Overview",exact:true}).waitFor();
    if (!productionAdmin) await phone.getByText(/Local preview · fixture data only/).waitFor();
    else assert.equal(await phone.getByText(/Local preview · fixture data only/).count(),0);
    await phone.getByRole("button",{name:"Open navigation"}).click();
    await phone.getByRole("button",{name:"System Health",exact:true}).click();
    await phone.getByText("Last successful cron dispatch",{exact:true}).waitFor();
    await phone.getByRole("heading",{name:"Infrastructure quotas"}).waitFor();
    await phone.getByRole("button",{name:"Open navigation"}).waitFor();
    assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth),true);
    await phone.setViewportSize({width:768,height:1024});
    assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth),true);
    await phone.getByRole("button",{name:"Open navigation"}).click();
    await phone.getByRole("button",{name:"Audit Logs",exact:true}).click();
    await phone.getByText("Fixture emergency pause",{exact:true}).waitFor();
    assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth),true);
  } finally {
    await Promise.all([owner.close(),admin.close(),mobile.close()]);
    await pg.query("delete from queue_private.platform_admins where user_id=$1",[adminId]);
  }
  console.log("Verified admin access, OTP, business and WhatsApp controls, and audit logs on desktop and mobile.");
}

async function checkLanding(browser, base) {
  const context = await localContext(browser, { reducedMotion: "no-preference", colorScheme: "light" });
  try {
    const page = await context.newPage();
    await page.clock.install();
    await page.goto(base);
    const hero = page.getByRole("region", { name: "Qevanta for local businesses" });
    await hero.getByRole("heading", { name: /More business/ }).waitFor();
    assert.equal(await hero.getByRole("link", { name: "Register your business" }).getAttribute("href"), "/owner/register/");
    assert.equal(await hero.getByRole("link", { name: "Explore businesses" }).count(), 0);
    assert.equal(await page.getByText("In your neighborhood", { exact: true }).count(), 0);
    await page.clock.fastForward(5000);
    await hero.getByRole("heading", { name: /More style/ }).waitFor();
    await hero.getByRole("button", { name: "Pause banners" }).click();
    await hero.getByRole("button", { name: "Show Clinics", exact: true }).click();
    await page.clock.fastForward(6000);
    await hero.getByRole("heading", { name: /More care/ }).waitFor();
    assert.equal(await hero.getByRole("button", { name: "Show Clinics", exact: true }).getAttribute("aria-pressed"), "true");
    const photo = await hero.locator("img.landing-banner-active").evaluate(async img => {
      await img.decode();
      return img.currentSrc;
    });
    assert.match(photo, /clinic-(640|1440)\.webp$/);
    const categories = page.getByRole("region", { name: "Services we support" });
    const originalURL = page.url();
    assert.equal(await categories.getByRole("link").count(), 0);
    for (const [category, title, image] of [
      ["Barbershops", "More business.", "barbershop"],
      ["Salons", "More style.", "salon"],
      ["Boutique & Tailoring", "More stitching.", "tailoring"],
      ["Bike repair", "More repairs.", "bike-repair"],
      ["Appliance repair", "Smoother repairs.", "appliance-repair"],
      ["Clinics", "More care.", "clinic"],
      ["Restaurants", "More hospitality.", "restaurant"],
      ["Other Services", "More service.", "local-services"],
    ]) {
      const card = categories.getByRole("button", { name: category, exact: true });
      const description = hero.locator(".landing-hero-description");
      const previous = await description.textContent();
      await card.click();
      await hero.getByRole("heading", { name: new RegExp(title) }).waitFor();
      assert.notEqual(await description.textContent(), previous);
      assert.equal(await card.getAttribute("aria-pressed"), "true");
      assert.equal(await hero.getByRole("button", { name: "Show " + category, exact: true })
        .getAttribute("aria-pressed"), "true");
      assert.match(await hero.locator("img.landing-banner-active").getAttribute("src"),
        new RegExp("/" + image + "-1440\.webp$"));
      assert.equal(page.url(), originalURL);
      assert.equal(context.pages().length, 1);
    }
    await hero.getByRole("button", { name: "Play banners" }).click();
    await page.clock.fastForward(5000);
    await hero.getByRole("heading", { name: /More business/ }).waitFor();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.reload();
    await hero.getByRole("button", { name: "Play banners" }).waitFor();
    await page.clock.fastForward(6000);
    await hero.getByRole("heading", { name: /More business/ }).waitFor();
    const header = page.getByRole("banner");
    const logo = header.getByRole("link", { name: "Qevanta home", exact: true });
    const register = header.getByRole("link", { name: "Register Business", exact: true });
    assert.equal(await register.getAttribute("href"), "/owner/register/");
    for (const width of [320, 390, 768, 1280, 1440, 1920]) {
      await page.setViewportSize({ width, height: 850 });
      assert.equal(await header.getByRole("link", { includeHidden: true }).count(), 2);
      assert.equal(await header.getByRole("button", { includeHidden: true }).count(), 0);
      assert.equal(await header.getByRole("navigation", { includeHidden: true }).count(), 0);
      const [left, right] = await Promise.all([logo.boundingBox(), register.boundingBox()]);
      assert.ok(left && right && left.x + left.width < right.x &&
        Math.abs(left.y + left.height / 2 - right.y - right.height / 2) <= 1 &&
        right.x + right.width <= width, "Landing header alignment at " + width);
      const layout = await page.evaluate(() => {
        const root = document.documentElement;
        const sections = [".landing-header", ".landing-hero", ".landing-services",
          ".landing-about", ".landing-steps", ".landing-callout", "footer"];
        return {
          viewport: root.clientWidth,
          page: root.scrollWidth,
          sections: sections.map(selector => {
            const { x, width, height } = document.querySelector(selector).getBoundingClientRect();
            return { x, width, height };
          }),
          categoryRows: [...document.querySelectorAll(".landing-category")]
            .map(card => card.getBoundingClientRect().top),
          contentStarts: [".landing-hero-content", ".landing-section-heading", "footer .footer-inner > span"]
            .map(selector => document.querySelector(selector).getBoundingClientRect().x),
        };
      });
      assert.ok(layout.page <= layout.viewport, "Landing overflow at " + width);
      if (width >= 768) {
        for (const section of layout.sections) {
          assert.equal(section.x, 0, "Section left edge at " + width);
          assert.equal(section.width, layout.viewport, "Section width at " + width);
        }
        assert.ok(layout.contentStarts.every(start => Math.abs(start - left.x) <= 1),
          "Shared header, hero, category and footer alignment at " + width);
      } else {
        assert.equal(layout.sections[0].x, 10, "Mobile header inset");
        assert.ok(layout.sections[1].height >= 390, "Mobile hero minimum height");
        assert.equal(new Set(layout.categoryRows).size, 4, "Mobile category rows");
      }
      assert.equal(layout.categoryRows.length, 8);
      if (width >= 1280) {
        assert.ok(layout.sections[1].height >= 500 && layout.sections[1].height <= 600,
          "Desktop hero height at " + width);
        assert.equal(new Set(layout.categoryRows).size, 1, "Desktop category row at " + width);
      }
    }
    const theme = page.getByRole("button", { name: "Light mode", exact: true });
    await page.getByRole("contentinfo").getByRole("button", { name: "Light mode", exact: true }).waitFor();
    assert.equal(await page.locator("html").evaluate(root => getComputedStyle(root).colorScheme), "dark");
    await theme.focus();
    await page.keyboard.press("Space");
    assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
    await page.reload();
    await theme.waitFor();
    assert.equal(await page.locator("html").evaluate(root => getComputedStyle(root).colorScheme), "light");
    await hero.getByRole("link", { name: "How it works", exact: true }).click();
    await page.waitForURL(url => url.hash === "#how-it-works");
    await page.goto(base + "/discover/?category=Boutique%20%26%20Tailoring");
    const discoveryNav = page.getByRole("navigation", { name: "Main navigation" });
    await discoveryNav.getByRole("link", { name: "Discover", exact: true }).waitFor();
    assert.equal(await discoveryNav.getByRole("link").count(), 4);
    assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
    await theme.click();
    assert.equal(await page.locator("html").evaluate(root => getComputedStyle(root).colorScheme), "dark");

  } finally {
    await context.close();
  }
}

async function clickBusinessNav(page, name) {
  await page.locator(".business-sidebar-header").waitFor();
  const toggle = page.getByRole("button", { name: "Menu", exact: true });
  const nav = page.getByRole("navigation", { name: "Business navigation" });
  if (await toggle.isVisible() && await toggle.getAttribute("aria-expanded") === "false")
    await toggle.click();
  await nav.getByRole("link", { name, exact: true }).click();
}

async function checkWorkspace(ownerPage, customerPage, base, tick, pg, adminId) {
  await ownerPage.setViewportSize({ width: 390, height: 844 });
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
  await ownerPage.getByRole("heading", { name: "Recent queue activity" }).waitFor();
  const salonMenu = ownerPage.getByRole("button", { name: "Menu", exact: true });
  await salonMenu.click();
  assert.deepEqual(await ownerPage.getByRole("navigation", { name: "Business navigation" })
    .getByRole("link").allTextContents(), ["Dashboard", "Live Queue", "Token History", "Services", "Notifications", "Settings"]);
  await salonMenu.click();
  await clickBusinessNav(ownerPage, "Settings");
  await ownerPage.getByText("Business plan",{exact:true}).click();
  await ownerPage
    .getByRole("button", { name: "Select Pro", exact: true })
    .click();

  const href = await ownerPage
    .getByRole("link", { name: "Preview public page" })
    .getAttribute("href");
  await clickBusinessNav(ownerPage, "Analytics");
  await ownerPage.getByText("No activity in this period.").waitFor();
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
  await ownerPage.getByRole("link", { name: "New Order", exact: true }).waitFor();
  await ownerPage.reload();
  await ownerPage.getByRole("heading", { name: "Willow Studio" }).waitFor();
  await ownerPage.getByRole("heading", { name: "Recent orders" }).waitFor();
  await pg.query("update queue_private.subscriptions set suspended=true where business_id=$1", [salon]);
  await ownerPage.goto(base + "/owner/?business=" + salon);
  await ownerPage.getByRole("alert").filter({ hasText: "Business suspended" }).waitFor();
  assert.equal(await ownerPage.getByRole("navigation", { name: "Business navigation" }).count(), 0);
  assert.equal(await ownerPage.getByRole("heading", { name: "Recent orders" }).count(), 0);
  await pg.query("update queue_private.subscriptions set suspended=false where business_id=$1", [salon]);
  await ownerPage.goto(base + "/owner/orders/?business=" + crypto.randomUUID());
  await ownerPage.getByRole("alert").filter({ hasText: "do not have access" }).waitFor();
  assert.equal(await ownerPage.getByRole("link", { name: "New Order", exact: true }).count(), 0);
  const { rows: [privateBusiness] } = await pg.query(
    "insert into public.businesses(name,area) values ('Private fixture shop','Local') returning id",
  );
  await pg.query("insert into public.business_owners values ($1,$2,$3)", [privateBusiness.id, adminId, crypto.randomUUID()]);
  await ownerPage.goto(base + "/owner/?business=" + privateBusiness.id);
  await ownerPage.getByRole("alert").filter({ hasText: "do not have access" }).waitFor();
  assert.equal(await ownerPage.getByLabel("Business workspace").getByText("Private fixture shop").count(), 0);
  assert.equal(await ownerPage.getByRole("heading", { name: "Recent orders" }).count(), 0);
  await ownerPage.goto(base);
  await ownerPage.waitForURL(base + "/owner/");
  await ownerPage.getByLabel("Business workspace", { exact: true }).selectOption(salon);
  await clickBusinessNav(ownerPage, "Services");
  await ownerPage.getByText("Queue settings & services",{exact:true}).waitFor();
  await clickBusinessNav(ownerPage, "Live Queue");
  await ownerPage
    .getByRole("button", { name: "Open queue", exact: true })
    .click();
  await clickBusinessNav(ownerPage, "Notifications");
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
  await clickBusinessNav(ownerPage, "Live Queue");
  await ownerPage.reload();
  await ownerPage.getByRole("button", { name: /Call next/ }).click();
  await ownerPage.getByRole("button", { name: "Complete & next" }).click();
  await clickBusinessNav(ownerPage, "Dashboard");
  await ownerPage.locator(".business-metrics").getByText("Completed tokens").waitFor();
  assert.equal(await ownerPage.locator(".business-metrics > div").filter({ hasText: "Completed tokens" }).locator("dd").first().innerText(), "1");
  await clickBusinessNav(ownerPage, "Token History");
  await ownerPage.getByText(/Haircut · completed/).waitFor();
  await clickBusinessNav(ownerPage, "Live Queue");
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
  assert.equal(
    (await localRequest("http://127.0.0.1:45825/readyz")).status,
    200,
  );
  console.log(
    "Passed onboarding, test subscription, public profile, mobile accessibility, remote queue, sandbox reminder, offline recovery and service completion.",
  );
}

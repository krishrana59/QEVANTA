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
const ownerPreview = process.argv.includes("--owner-preview");
const ownerRedesign = process.argv.includes("--owner-redesign");
const staticExport = ownerPreview && process.env.OWNER_PREVIEW_EXPORT_DIR
  ? path.resolve(process.env.OWNER_PREVIEW_EXPORT_DIR) : "out";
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
  if (adminPreview || ownerPreview || ownerRedesign) {
    const html = await fs.readFile(path.join(staticExport, adminPreview ? "admin/index.html" : "owner/index.html"), "utf8");
    const assets = [...html.matchAll(/<script[^>]+src="(\/_next\/static\/[^"]+\.js)"/g)];
    const js = (await Promise.all(assets.map(([,asset]) => fs.readFile(path.join(staticExport,asset),"utf8")))).join("");
    assert.ok(js.includes("http://127.0.0.1:45822") && js.includes("local-fixture") && !js.includes(productionSupabase),
      "Build with the isolated local Supabase URL and fixture key before starting the preview.");
  }
  const buyer = crypto.randomUUID();
  const pw = crypto.randomUUID(),
    secret = crypto.randomBytes(36).toString("hex"),
    owner = crypto.randomUUID(),
    customer = crypto.randomUUID();
  const databaseDir = await fs.mkdtemp(path.join(os.tmpdir(), "queueless-rest-"));
  const cluster = new Embedded({
    databaseDir,
    port: 45824,
    password: pw,
    persistent: true,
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
  function session(id, phone, email = "", anonymous = false, signingKey = secret) {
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
      crypto.createHmac("sha256", signingKey).update(header).digest("base64url");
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
        PGRST_JWT_SECRET_IS_BASE64: "false",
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
    const staleOwnerSession = session(owner, "", "owner@example.test", false, crypto.randomBytes(32));
    const refreshSessions = new Map();
    function issueEmailSession(account) {
      const fresh = session(account.user.id, "", account.user.email);
      refreshSessions.set(fresh.refresh_token, fresh);
      return fresh;
    }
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
        if (path.pathname === "/auth/v1/token" && path.searchParams.get("grant_type") === "refresh_token") {
          const previous = refreshSessions.get(input.refresh_token);
          if (!previous) return json(400,{code:"refresh_token_not_found",msg:"Session expired"});
          refreshSessions.delete(input.refresh_token);
          return json(200,issueEmailSession(previous));
        }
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
        const payload = req.url.includes("verify") ? issueEmailSession(input.email === "buyer@example.test" ? buyerSession : ownerSession) : {};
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
        const expectedStaleSession = response.status === 401 && req.url === "/rest/v1/rpc/tenant_workspaces"
          && headers.authorization === "Bearer " + staleOwnerSession.access_token;
        const expectedFinanceDuplicate = response.status === 400 && req.url === "/rest/v1/rpc/finance_record"
          && JSON.parse(body).details?.reference === "fixture-income-partial" && text.includes("UPI bank reference is already recorded");
        if (response.status >= 400 && !expectedStaleSession && !expectedFinanceDuplicate && !(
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
        staticExport,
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
    if (adminPreview || ownerPreview) {
      const [boutique, alterations, salon] = await seedAdminPreview(pg, ownerSession);
      if (ownerPreview) {
        await seedOwnerPreview(pg, owner, boutique);
        await seedCrmPreview(pg, owner, boutique, salon);
        await seedFinancePreview(pg,owner,boutique,salon);
        console.log("Local owner preview: " + base + "/owner/?business=" + boutique + " (owner@example.test, fixture code 123456)");
        console.log("Local Finance preview: " + base + "/owner/?business=" + boutique + "&view=finance");
      } else {
        await pg.query("insert into queue_private.platform_admins values ($1)", [buyer]);
        await seedAdminHistory(pg,buyer,boutique,alterations);
        console.log("Local admin preview: " + base + "/admin/ (buyer@example.test, fixture code 123456)");
      }
      // Keep the fixture's status current without starting delivery processing.
      const previewHeartbeat = ownerPreview ? setInterval(() => {
        void pg.query("select public.report_boutique_whatsapp_worker(id,'sandbox') from unnest($1::uuid[]) id",
          [[boutique, alterations]]).catch(error => console.error("Local preview heartbeat:", error.message));
      }, 45000) : undefined;
      try {
        await new Promise(resolve => {
          process.once("SIGINT", resolve);
          process.once("SIGTERM", resolve);
        });
      } finally {
        clearInterval(previewHeartbeat);
      }
      return;
    }
    browser = await chromium.launch({
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
      headless: true,
    });
    if (ownerRedesign) {
      const [boutique,, salon] = await seedAdminPreview(pg, ownerSession);
      await seedOwnerPreview(pg, owner, boutique);
      await seedCrmPreview(pg, owner, boutique, salon);
      await seedFinancePreview(pg,owner,boutique,salon);
      await checkOwnerRedesign(browser, base, boutique, salon, staleOwnerSession);
      await checkCrm(browser, base, boutique, salon, pg, buyer, buyerSession);
      await checkFinance(browser,base,boutique,salon,ownerSession);
      await checkIncomeDialog(browser,base,boutique,ownerSession);
      await checkFinanceAccess(pg,boutique,ownerSession,buyerSession);
      await checkOfflineFallback(browser);
      assert.deepEqual(errors, []);
      return;
    }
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
    await o.locator(".owner-topbar").getByText("Willow Studio",{exact:true}).waitFor();
    assert.equal(await o.getByRole("link",{name:"Live Queue"}).count(),0);
    assert.equal(await o.getByRole("navigation",{name:"Main navigation"}).count(),0);
    assert.equal(await o.getByText("Phase 1 demo",{exact:true}).count(),0);
    assert.equal(await o.getByText(/Test billing/).count(),0);
    await o.getByRole("heading", { name: "Recent orders" }).waitFor();
    await o.getByText("New orders will appear here.", { exact: true }).waitFor();
    const menu = o.getByRole("button", { name: "Menu", exact: true });
    assert.equal(await o.getByRole("dialog", { name: "Business menu" }).count(), 0);
    await menu.click();
    const boutiqueNav = o.getByRole("navigation", { name: "Business navigation" });
    assert.deepEqual(await boutiqueNav.getByRole("link").allTextContents(),
      ["Dashboard", "Orders", "Customers", "Finance", "Notifications", "Settings"]);
    assert.equal(await boutiqueNav.getByRole("link", { name: "Dashboard" }).getAttribute("aria-current"), "page");
    await o.keyboard.press("Escape");
    assert.equal(await o.getByRole("link", { name: /Customer website|Register another business/i }).count(), 0);
    await o.goto(base + "/?site=customer");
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
    await linkPage.locator(".owner-topbar").getByText("Willow Studio",{exact:true}).waitFor();
    await openOwnerAccount(linkPage);
    await linkPage.getByText(/Verified email: owner@example.test/).waitFor();
    await linkPage.getByRole("button", { name: "Close account" }).click();
    await linkPage.reload();
    await linkPage.locator(".owner-topbar").getByText("Willow Studio",{exact:true}).waitFor();
    await openOwnerAccount(linkPage);
    await linkPage.getByText(/Verified email: owner@example.test/).waitFor();
    await linkPage.getByRole("button", { name: "Close account" }).click();
    await linkPage.goto(base+"/owner/orders/");
    await linkPage.locator(".owner-topbar").getByText("Willow Studio",{exact:true}).waitFor();
    await openOwnerAccount(linkPage);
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
    await recover.locator(".owner-topbar").getByText("Willow Studio",{exact:true}).waitFor();
    await openOwnerAccount(recover);
    await recover.getByText(/Verified email: owner@example.test/).waitFor();
    await recover.getByRole("button", { name: "Close account" }).click();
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
    await retry.locator(".owner-topbar").getByText("Willow Studio",{exact:true}).waitFor();
    await openOwnerAccount(retry);
    await retry.getByText(/Verified email: owner@example.test/).waitFor();
    await retry.getByRole("button", { name: "Close account" }).click();
    await limited.close();

    await clickBusinessNav(o, "Settings");
    await o.getByLabel("Customer contact information").fill("Willow reception");
    await o.getByLabel("Pickup instructions").fill("Collect at counter B");
    await o.getByRole("button", { name: "Save business settings" }).click();
    await o.getByText("Contact, pickup and order settings saved.").waitFor();
    await tick();
    await clickBusinessNav(o, "Notifications");
    await o.getByRole("heading", { name: "Delivery history" }).waitFor();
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
    await o.getByLabel("Advance payment (₹)",{exact:true}).fill("20.25");
    await o.getByRole("combobox",{name:/Advance payment method/}).selectOption("cash");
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
    await o.locator(".owner-metrics").getByText("Completed orders", { exact: true }).waitFor();
    assert.equal(await o.locator(".owner-metric").filter({ hasText: "Completed orders" }).locator("dd").innerText(), "1");
    await o.getByRole("link", { name: /^View order SO-/ }).first().click();
    await o.getByRole("button", { name: "Back to orders" }).waitFor();
    await o.getByRole("button", { name: "Back to orders" }).click();
    await o.getByLabel("Search ID, customer name or phone").fill("9999999982");
    await o.getByRole("group", { name: "Quick order filters" }).getByRole("button", { name: "Completed", exact: true }).click();
    await o.waitForURL(url => url.searchParams.get("bucket") === "completed");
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
          workspaceVisible: !!document.querySelector(".owner-topbar"),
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
    // Windows can briefly retain handles after the fixture's Postgres process exits.
    await fs.rm(databaseDir,{recursive:true,force:true,maxRetries:6,retryDelay:125});
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});

async function checkOfflineFallback(browser) {
  const [worker, offline] = await Promise.all([
    fs.readFile(path.join(staticExport,"sw.js")),
    fs.readFile(path.join(staticExport,"offline.html")),
  ]);
  const server=http.createServer((req,res)=>{
    if (req.url==="/sw.js") return res.writeHead(200,{"content-type":"text/javascript","cache-control":"no-cache"}).end(worker);
    if (req.url==="/offline.html") return res.writeHead(308,{location:"/offline"}).end();
    if (req.url==="/offline") return res.writeHead(200,{"content-type":"text/html"}).end(offline);
    res.writeHead(200,{"content-type":"text/html"}).end("<title>Owner workspace</title><h1>Online dashboard</h1>");
  });
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  const context=await browser.newContext();
  try {
    const page=await context.newPage();
    await page.goto("http://127.0.0.1:"+server.address().port+"/owner/");
    await page.evaluate(async()=>{
      await caches.open("queueless-offline-v3");
      await navigator.serviceWorker.register("/sw.js");
    });
    await page.waitForFunction(()=>Boolean(navigator.serviceWorker.controller));
    assert.equal(await page.evaluate(async()=>{
      const page=await caches.match("/offline.html");
      return page?.status===200 && !page.redirected && !(await caches.has("queueless-offline-v3"));
    }),true);
    await context.setOffline(true);
    await page.reload({waitUntil:"domcontentloaded"});
    await page.getByRole("heading",{name:/offline/i}).waitFor();
    await context.setOffline(false);
    await page.reload({waitUntil:"domcontentloaded"});
    await page.getByRole("heading",{name:"Online dashboard",exact:true}).waitFor();
    console.log("Verified the service worker recovers after a redirected offline fallback.");
  } finally {
    await context.close();
    server.close();
  }
}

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
    const pilot = page.getByRole("region",{name:"WhatsApp Automation",exact:true});
    await pilot.getByRole("heading",{name:"WhatsApp Automation",exact:true}).waitFor();
    await page.getByRole("heading",{name:"Delivery history",exact:true}).waitFor();
    assert.equal(await pilot.getByRole("heading",{name:"WhatsApp Automation",exact:true}).evaluate(el=>el.getBoundingClientRect().top<innerHeight),true);
    await pilot.getByLabel("Consented order number").fill(String(order.order_no));
    await pilot.getByRole("button",{name:"Authorize recipient",exact:true}).click();
    await pilot.getByText("Authorized from SO-"+order.order_no).waitFor();
    await pilot.getByRole("button",{name:"Pause WhatsApp updates",exact:true}).click();
    await pilot.getByRole("button",{name:"Confirm pause",exact:true}).click();
    await pilot.getByText("Paused",{exact:true}).waitFor();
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
    const pilot=page.getByRole("region",{name:"WhatsApp Automation",exact:true});
    await pilot.getByText("Authorized from SO-2",{exact:true}).waitFor();
    await pilot.getByText("20 attempts left today",{exact:true}).waitFor();
    await pilot.getByText("Sandbox · no messages sent",{exact:true}).waitFor();
    assert.equal(await pilot.getByLabel("Consented order number").count(),0);
    await page.getByRole("heading",{name:"Delivery history",exact:true}).waitFor();
    await page.getByRole("button",{name:"Save notification settings"}).waitFor();
    assert.equal(await page.getByLabel("Arrival buffer (minutes)").count(),0);
    await pg.query(`update queue_private.notify_deliveries set status='failed',failed_at=now()
      where business_id=$1 and status='pending'`,[shop]);
    await pg.query(`insert into queue_private.whatsapp_pilot_usage(business_id,local_day,attempts,reserved_paise,limited)
      values($1,(now() at time zone 'Asia/Kolkata')::date,20,2000,1)`,[shop]);
    await page.reload();
    await pilot.getByRole("alert").filter({hasText:"WhatsApp delivery failures need review"}).waitFor();
    await pilot.getByRole("alert").filter({hasText:"1 message was blocked by a sending limit today."}).waitFor();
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

async function seedOwnerPreview(pg, owner, boutique) {
  await pg.query(`
    with sample as (
      select id,workflow_id,row_number() over(order by order_no desc)::int as ix
      from queue_private.service_orders where business_id=$1
    ), scheduled as (
      select sample.*, (now() at time zone 'Asia/Kolkata')::date as today,
        case when ix%9=0 then -2 else 1+(ix-1)%6 end as days,
        case when ix%4=0 then 'complete' when ix%4=1 then 'ready' else 'working' end as status_kind
      from sample
    )
    update queue_private.service_orders o set
       customer_name=(array['Meera K.','Aarav S.','Nisha B.','Riya M.','Kabir P.','Anika R.'])[(s.ix-1)%6+1],
       description=(array['Linen trousers hem','Sage kurta stitching','Blouse fitting and alterations','Jacket sleeve adjustment',
         'Custom cotton kurta','Wedding outfit fitting'])[(s.ix-1)%6+1],
       promised_date=s.today+s.days,promised_time=time '17:30',
       due_at=(s.today+s.days+time '17:30') at time zone 'Asia/Kolkata',
       stage=(select min(st.position) from queue_private.order_stages st where st.workflow_id=s.workflow_id and st.kind::text=s.status_kind),
       completed_at=case when s.status_kind='complete' then now() end,
       estimate_paise=75000+s.ix%10*25000,advance_paise=25000+s.ix%4*10000
    from scheduled s where o.id=s.id`,[boutique]);
  await pg.query(`
    update queue_private.service_orders o set customer_name='Aadi Oldest',completed_at=null,
      promised_date=((now()+interval '10 minutes') at time zone 'Asia/Kolkata')::date,
      promised_time=((now()+interval '10 minutes') at time zone 'Asia/Kolkata')::time,
      due_at=now()+interval '10 minutes',
      stage=(select min(s.position) from queue_private.order_stages s where s.workflow_id=o.workflow_id and s.kind='working')
    where o.id=(select id from queue_private.service_orders where business_id=$1 order by order_no limit 1)`,[boutique]);
  await pg.query(`
    insert into queue_private.order_status_history(order_id,workflow_id,stage,recorded_at)
    select o.id,o.workflow_id,s.position,o.created_at+s.position*interval '30 minutes'
    from queue_private.service_orders o join queue_private.order_stages s on s.workflow_id=o.workflow_id
    where o.business_id=$1 and s.position<=o.stage on conflict do nothing`,[boutique]);
  await pg.query(`
    insert into queue_private.order_promises(order_id,revision,promised_date,promised_time,due_at,recorded_at)
    select id,1,promised_date,promised_time,due_at,created_at from queue_private.service_orders
    where business_id=$1 on conflict do nothing`,[boutique]);
  await pg.query(`
    insert into queue_private.whatsapp_pilot_recipients(business_id,fingerprint,source_order,authorized_by)
    select business_id,customer_fingerprint,id,$2 from queue_private.service_orders where business_id=$1
    order by order_no desc limit 1`,[boutique,owner]);
}

async function seedCrmPreview(pg, owner, boutique, salon) {
  await pg.query(`
    insert into queue_private.crm_customers(business_id,name,phone,notes,email)
    values($1,'Meera K.','+919000000001','Prefers a relaxed fit.','meera@example.test'),($1,'Aarav S.','+919000000001','Shared family mobile.',''),
      ($1,'Nisha B.','+919123450012','Call before the next fitting.',''),($2,'Ira M.','+919000000002','Prefers morning visits.','');
  `,[boutique,salon]);
  const {rows:[meera]}=await pg.query("select id from queue_private.crm_customers where business_id=$1 and name='Meera K.'",[boutique]);
  const {rows:[profile]}=await pg.query(`
    insert into queue_private.crm_measurements(business_id,customer_id,version) values($1,$2,2) returning id`,[boutique,meera.id]);
  await pg.query(`insert into queue_private.crm_measurement_versions
    (business_id,profile_id,version,label,unit,fields,notes,recorded_by)
    values($1,$2,1,'Blouse','cm','{"Chest":90,"Waist":71}','First fitting',$3),
      ($1,$2,2,'Blouse','cm','{"Chest":92,"Waist":72}','Allow ease at the sleeve',$3)`,[boutique,profile.id,owner]);
  await pg.query(`
    with selection as (
      select o.id,c.id contact,c.phone,row_number() over(partition by c.id order by o.created_at desc,o.id) rank
      from queue_private.service_orders o join queue_private.crm_customers c on c.business_id=o.business_id and c.name=o.customer_name
      where o.business_id=$1
    )
    update queue_private.service_orders o set
      customer_phone=s.phone,customer_fingerprint=queue_private.phone_fingerprint(substring(s.phone from 2)),
      crm_customer_id=case when s.rank<=4 and o.customer_name<>'Nisha B.' then s.contact end
    from selection s where o.id=s.id`,[boutique]);
  await pg.query(`
    insert into queue_private.upi_payments(id,business_id,order_id,amount,status,submitted_by,verified_by,verified_at)
      select gen_random_uuid(),business_id,id,12000,'confirmed',$3,$3,now()
      from queue_private.service_orders where business_id=$1 and crm_customer_id=$2 order by created_at desc,id limit 1`,[boutique,meera.id,owner]);
  await pg.query(`
    insert into queue_private.crm_order_measurements(business_id,order_id,profile_id,version)
      select business_id,id,$3,1 from queue_private.service_orders where business_id=$1 and crm_customer_id=$2
      order by created_at desc,id limit 1`,[boutique,meera.id,profile.id]);
  await pg.query(`
    with garment as (
      insert into queue_private.crm_measurements(business_id,customer_id) values($1,$2) returning id
    )
    , version as (
      insert into queue_private.crm_measurement_versions(business_id,profile_id,version,label,unit,fields,notes,recorded_by)
      select $1,id,1,'Kurta','in','{"Shoulder":14,"Sleeve length":18,"Garment length":41}','Three-quarter sleeves',$3
      from garment returning profile_id
    )
    insert into queue_private.crm_order_measurements(business_id,order_id,profile_id,version,position)
    select $1,o.id,v.profile_id,1,2 from version v cross join lateral (
      select id from queue_private.service_orders where business_id=$1 and crm_customer_id=$2 order by created_at desc,id limit 1
    ) o`,[boutique,meera.id,owner]);
  await pg.query(`with visit as (
    update public.queue_tokens set customer_name='Ira M.' where id=(select id from public.queue_tokens
      where business_id=$1 order by created_at desc limit 1) returning id
    )
    insert into queue_private.crm_queue_links(business_id,token_id,customer_id)
      select $1,visit.id,c.id from visit cross join queue_private.crm_customers c where c.business_id=$1 and c.name='Ira M.'`,[salon]);
}

async function seedFinancePreview(pg,owner,boutique,salon) {
  await pg.query(`
    with fixture(kind,position,label,category,method,amount) as (values
      ('expense',0,'Fabric and lining','Materials','upi',280000),
      ('expense',1,'Workshop electricity','Electricity','bank',126500),
      ('expense',2,'Local courier','Transport','cash',35000),
      ('expense',3,'Machine service','Maintenance','cash',75000),
      ('expense',4,'Studio rent','Rent','bank',650000),
      ('expense',5,'Stitching wages','Worker wages','bank',370000)
    )
    insert into queue_private.finance_movements(business_id,kind,amount,method,day,label,category,notes,actor)
      select $1::uuid,kind,amount,method,(now() at time zone 'Asia/Kolkata')::date-position,label,category,'', $3::uuid from fixture
      union all select $2::uuid,'expense',35000,'cash',(now() at time zone 'Asia/Kolkata')::date,
        'Cape laundry and salon supplies','Materials','', $3::uuid`,[boutique,salon,owner]);
  await pg.query(`
    insert into queue_private.finance_movements(business_id,kind,amount,method,day,label,notes,actor)
    select $1,'receipt',(42000+i*3400),'cash',(now() at time zone 'Asia/Kolkata')::date-(i%4),
      (array['Wash and cut','Hair colouring','Hair trim','Beard trim'])[1+i%4],'',$2
    from generate_series(0,9) i`,[salon,owner]);
}

async function checkFinance(browser,base,boutique,salon,ownerSession) {
  const context=await localContext(browser,{viewport:{width:1440,height:900}});
  try {
    await context.addInitScript(session=>localStorage.setItem("sb-127-auth-token",JSON.stringify(session)),ownerSession);
    const page=await context.newPage();
    await page.goto(base+"/owner/?business="+boutique+"&view=finance");
    await page.getByRole("heading",{name:"Income and expenses",exact:true}).waitFor();
    await page.getByText("Net cash surplus",{exact:true}).waitFor();
    await page.getByText("Estimated order value",{exact:true}).waitFor();
    await page.getByRole("heading",{name:"Expense breakdown",exact:true}).waitFor();
    const reportDownload=page.waitForEvent("download");
    await page.getByRole("button",{name:"Export report CSV",exact:true}).click();
    assert.equal((await reportDownload).suggestedFilename(),"qevanta-finance-report.csv");
    for(const width of [320,390,768,1280,1440,1920]){
      await page.setViewportSize({width,height:900});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    }
    await page.setViewportSize({width:390,height:844});
    await page.getByRole("button",{name:"Add income",exact:true}).click();
    let modal=page.getByRole("dialog",{name:"Add income",exact:true});
    await modal.getByRole("combobox",{name:/Income category/}).selectOption("product_sale");
    await modal.getByLabel("Amount (₹)",{exact:true}).fill("84.43");
    await modal.getByLabel("Description (optional)").fill("Retail dupatta");
    await modal.getByRole("button",{name:"Add income",exact:true}).click();
    const toast=page.locator(".owner-finance-toast").getByText("Transaction saved.",{exact:true});
    await toast.waitFor();
    await toast.waitFor({state:"hidden",timeout:7500});
    await page.getByRole("button",{name:"Add income",exact:true}).click();
    modal=page.getByRole("dialog",{name:"Add income",exact:true});
    await modal.getByRole("combobox",{name:/Income category/}).selectOption("customer_advance");
    await modal.getByLabel("Find a customer or order").fill("Meera K.");
    const orders=modal.getByRole("combobox",{name:"Unpaid order",exact:true});
    const match=orders.getByRole("option",{name:/Meera K\./}).first();
    await match.waitFor({state:"attached"});
    await orders.selectOption(await match.getAttribute("value"));
    await modal.getByLabel("Amount (₹)",{exact:true}).fill("25.10");
    await modal.getByRole("button",{name:"Add income",exact:true}).click();
    await modal.waitFor({state:"hidden"});
    await page.getByRole("button",{name:"Add expense",exact:true}).click();
    modal=page.getByRole("dialog",{name:"Add expense",exact:true});
    await modal.getByLabel("Amount (₹)",{exact:true}).fill("14.50");
    await modal.getByRole("combobox",{name:/Expense category/}).selectOption("Materials");
    await modal.getByLabel("Notes (optional)",{exact:true}).fill("Buttons for wedding jacket");
    await modal.getByRole("button",{name:"Add expense",exact:true}).click();
    await page.getByText("Transaction saved.",{exact:true}).waitFor();
    await page.getByRole("button",{name:"Transactions",exact:true}).click();
    let table=page.getByRole("table",{name:"Transactions"});
    const standalone=table.getByRole("row").filter({hasText:"Retail dupatta"});
    await standalone.getByText("+₹84.43",{exact:true}).waitFor();
    assert.equal(await standalone.locator("bdi").getAttribute("data-direction"),"in");
    const credit=table.getByRole("row").filter({hasText:"Customer advance"}).filter({hasText:"+₹25.10"});
    await credit.getByRole("button",{name:"Record refund",exact:true}).click();
    modal=page.getByRole("dialog",{name:"Record refund",exact:true});
    await modal.getByLabel("Amount (₹)",{exact:true}).fill("5.05");
    await modal.getByLabel("Reason",{exact:true}).fill("Return a small excess payment");
    await modal.getByRole("button",{name:"Record refund",exact:true}).click();
    const refund=table.getByRole("row").filter({hasText:"Return a small excess payment"});
    await refund.getByText("-₹5.05",{exact:true}).waitFor();
    const row=table.getByRole("row").filter({hasText:"Buttons for wedding jacket"});
    await row.getByText("-₹14.50",{exact:true}).waitFor();
    assert.equal(await row.locator("bdi").getAttribute("data-direction"),"out");
    await row.getByRole("button",{name:"Edit expense",exact:true}).click();
    modal=page.getByRole("dialog",{name:"Edit expense",exact:true});
    await modal.getByLabel("Amount (₹)",{exact:true}).fill("17.25");
    await modal.getByLabel("Reason",{exact:true}).fill("Adjusted supplier receipt");
    await modal.getByRole("button",{name:"Edit expense",exact:true}).click();
    const replacement=table.getByRole("row").filter({hasText:"Buttons for wedding jacket"}).filter({hasText:"17.25"});
    await replacement.getByRole("button",{name:"Reverse expense",exact:true}).click();
    modal=page.getByRole("dialog",{name:"Reverse expense",exact:true});
    await modal.getByLabel("Reason",{exact:true}).fill("Supplier reimbursed");
    await modal.getByRole("button",{name:"Reverse expense",exact:true}).click();
    await table.getByText("Supplier reimbursed",{exact:true}).waitFor();
    await page.getByRole("button",{name:"Outstanding",exact:true}).click();
    await page.getByRole("button",{name:"By customer",exact:true}).click();
    const customer=page.getByRole("row").filter({hasText:"Meera K."});
    await customer.getByRole("button",{name:"View orders",exact:true}).click();
    await page.getByRole("button",{name:"Record payment",exact:true}).first().click();
    modal=page.getByRole("dialog",{name:"Record payment",exact:true});
    await modal.getByLabel("Amount (₹)",{exact:true}).fill("25");
    await modal.getByRole("button",{name:"Record payment",exact:true}).click();
    await modal.waitFor({state:"hidden"});
    await page.getByRole("button",{name:"Transactions",exact:true}).click();
    await page.getByLabel("Search transactions").fill("Order payment");
    await page.getByRole("button",{name:"Apply filters",exact:true}).click();
    table=page.getByRole("table",{name:"Transactions"});
    await table.getByText("Order payment",{exact:true}).waitFor();
    const download=page.waitForEvent("download");
    await page.getByRole("button",{name:"Export CSV",exact:true}).click();
    assert.equal((await download).suggestedFilename(),"qevanta-transactions.csv");
    await page.goto(base+"/owner/?business="+salon+"&view=finance");
    await page.getByRole("heading",{name:"Income and expenses",exact:true}).waitFor();
    await page.getByRole("button",{name:"Add income",exact:true}).click();
    modal=page.getByRole("dialog",{name:"Add income",exact:true});
    await modal.getByRole("combobox",{name:/Income category/}).selectOption("service_income");
    await modal.getByLabel("Amount (₹)",{exact:true}).fill("200");
    await modal.getByLabel("Description (optional)").fill("Haircut with wash");
    await modal.getByRole("button",{name:"Add income",exact:true}).click();
    await modal.waitFor({state:"hidden"});
    assert.equal(await page.getByRole("button",{name:"Outstanding",exact:true}).count(),0);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    console.log("Verified Finance at six widths, boutique and salon income, order payments, refunds, corrections, signed amounts, temporary notices and CSV.");
  } finally { await context.close(); }
}

async function financeFixtureRpc(session,name,body) {
  const response=await localRequest("http://127.0.0.1:45823/rpc/"+name,{
    method:"POST",
    headers:{"Content-Type":"application/json",...(session && {Authorization:"Bearer "+session.access_token})},
    body:JSON.stringify(body),
  });
  return {...response,json:async()=>JSON.parse(await response.text())};
}

async function checkIncomeDialog(browser,base,boutique,ownerSession) {
  const run=async(name,args)=>{
    const response=await financeFixtureRpc(ownerSession,name,args);
    assert.equal(response.status,200,await response.text());
    return response.json();
  };
  const destination=base+"/owner/?business="+boutique+"&view=finance";
  const date=(await run("finance_overview",{shop:boutique,period:"today"})).today;
  const name="Rhea Kapoor";
  const phone="+919100200341";
  const ticket=await run("create_service_order",{shop:boutique,request_key:crypto.randomUUID(),details:{
    name,phone,description:"Ceremony jacket sleeve and lining",date,estimate:30079,advance:5023,advance_method:"cash",crm:{mode:"new"},
  }});
  const balanceList=()=>run("finance_list",{shop:boutique,view_name:"orders",filters:{search:name}});
  const {rows:[stored]}=await balanceList();
  assert.deepEqual([stored.order_total,stored.received,stored.balance],[30079,5023,25056]);
  const context=await localContext(browser,{viewport:{width:1440,height:900}});
  try {
    await context.addInitScript(session=>localStorage.setItem("sb-127-auth-token",JSON.stringify(session)),ownerSession);
    const page=await context.newPage();
    const issues=[];
    page.on("pageerror",error=>issues.push(error.message));
    await page.goto(destination);
    const add=page.getByRole("button",{name:"Add income",exact:true});
    const modal=page.getByRole("dialog",{name:"Add income",exact:true});
    const submit=modal.getByRole("button",{name:"Add income",exact:true});
    async function open(category) {
      await add.click();
      await modal.getByRole("combobox",{name:"Income category",exact:true}).selectOption(category);
    }
    async function chooseOrder() {
      assert.equal(await submit.isEnabled(),false);
      await modal.getByLabel("Find a customer or order").fill("91002 00341");
      await modal.getByRole("combobox",{name:"Unpaid order",exact:true}).selectOption(ticket);
      const summary=modal.getByRole("region",{name:"Selected order",exact:true});
      await summary.getByText(name,{exact:true}).waitFor();
      await summary.getByText(new RegExp("SO-"+stored.order_no+" ")).waitFor();
      return summary;
    }
    async function totals(received,balance) {
      const ledger=await run("order_payments",{ticket,owner_view:true});
      assert.deepEqual([ledger.received,ledger.balance],[received,balance]);
      const detail=await run("service_order_detail",{shop:boutique,ticket});
      assert.deepEqual([detail.estimate_paise,detail.balance_paise],[30079,balance]);
      const crm=await run("crm_read",{shop:boutique,view_name:"profile",target:stored.customer_id});
      assert.deepEqual(crm.totals,{orders:1,value:30079,received,outstanding:balance});
      const openOrders=await balanceList();
      if(balance>0){
        assert.deepEqual([openOrders.rows[0].received,openOrders.rows[0].balance],[received,balance]);
      } else assert.equal(openOrders.total,0);
    }
    await open("customer_advance");
    let width=await modal.evaluate(el=>el.getBoundingClientRect().width);
    assert.ok(width>=520 && width<=600);
    let summary=await chooseOrder();
    await summary.getByText("₹300.79",{exact:true}).waitFor();
    await summary.getByText("₹50.23",{exact:true}).waitFor();
    await summary.getByText("₹250.56",{exact:true}).waitFor();
    await summary.getByRole("button",{name:"Change order",exact:true}).click();
    summary=await chooseOrder();
    for(const viewport of [320,390,768,1440]){
      await page.setViewportSize({width:viewport,height:600});
      const footer=modal.locator(".owner-finance-entry-footer");
      const before=await footer.boundingBox();
      await modal.locator(".owner-finance-entry-fields").evaluate(el=>el.scrollTop=el.scrollHeight);
      const after=await footer.boundingBox();
      assert.ok(before && after && Math.abs(before.y-after.y)<1 && after.y+after.height<=600);
      assert.ok(await modal.evaluate(el=>el.scrollWidth<=el.clientWidth && document.documentElement.scrollWidth<=innerWidth));
    }
    await modal.getByLabel("Amount (₹)",{exact:true}).fill("20.01");
    await submit.click();
    await modal.waitFor({state:"hidden"});
    await totals(7024,23055);

    await page.setViewportSize({width:390,height:650});
    await open("order_payment");
    await chooseOrder();
    const amount=modal.getByLabel("Amount (₹)",{exact:true});
    await amount.fill("999");
    assert.equal(await amount.evaluate(el=>el.validity.rangeOverflow),true);
    await submit.click();
    await totals(7024,23055);
    await amount.fill("35.35");
    await modal.getByRole("combobox",{name:"Payment method",exact:true}).selectOption("upi");
    const reference=modal.getByLabel("UPI bank reference",{exact:true});
    assert.equal(await reference.evaluate(el=>el.validity.valueMissing),true);
    await reference.fill("FIXTURE-INCOME-PARTIAL");
    await submit.click();
    await modal.waitFor({state:"hidden"});
    await totals(10559,19520);

    await open("order_payment");
    await chooseOrder();
    await amount.fill("1.01");
    await modal.getByRole("combobox",{name:"Payment method",exact:true}).selectOption("upi");
    await reference.fill("fixture-income-partial");
    await submit.click();
    await modal.getByRole("alert").getByText(/UPI bank reference is already recorded/).waitFor();
    await modal.getByRole("button",{name:"Cancel",exact:true}).click();
    await totals(10559,19520);

    await open("remaining_payment");
    summary=await chooseOrder();
    await summary.getByText("₹105.59",{exact:true}).waitFor();
    await summary.getByText("₹195.20",{exact:true}).waitFor();
    assert.equal(await amount.inputValue(),"195.20");
    assert.equal(await amount.evaluate(el=>el.readOnly),true);
    await submit.click();
    await modal.waitFor({state:"hidden"});
    await totals(30079,0);

    const standalone=[
      ["product_sale","84.43","Fixture retail stole","cash"],
      ["service_income","70.07","Fixture hemming service","upi"],
      ["other_income","12.10","Fixture fabric offcut","cash"],
    ];
    for(const [category,price,label,method] of standalone){
      await open(category);
      assert.equal(await modal.getByRole("region",{name:"Selected order",exact:true}).count(),0);
      await amount.fill(price);
      await modal.getByLabel("Description (optional)",{exact:true}).fill(label);
      await modal.getByRole("combobox",{name:"Payment method",exact:true}).selectOption(method);
      if(method==="upi") await reference.fill("FIXTURE-INCOME-SERVICE");
      await submit.click();
      await modal.waitFor({state:"hidden"});
    }
    await totals(30079,0);
    await page.getByRole("button",{name:"Transactions",exact:true}).click();
    const table=page.getByRole("table",{name:"Transactions",exact:true});
    for(const [,price,label] of standalone){
      const row=table.getByRole("row").filter({hasText:label});
      await row.getByText("+₹"+price,{exact:true}).waitFor();
      assert.doesNotMatch(await row.innerText(),/SO-\d+/);
    }
    await table.getByRole("row").filter({hasText:"Remaining order payment"}).getByText("+₹195.20",{exact:true}).waitFor();
    const transactions=await run("finance_list",{shop:boutique,view_name:"transactions",filters:{search:name,period:"today"}});
    assert.equal(transactions.total,4);
    assert.deepEqual(transactions.rows.map(row=>row.amount).sort((a,b)=>a-b),[2001,3535,5023,19520]);
    assert.deepEqual(issues,[]);
    console.log("Verified all six income categories, sticky mobile footer, order and CRM balances, overpayment validation and duplicate UPI rejection.");
  } finally { await context.close(); }
}

async function checkFinanceAccess(pg,boutique,ownerSession,buyerSession) {
  const rpc=financeFixtureRpc;
  const registration=await rpc(buyerSession,"onboard_business",{request_key:crypto.randomUUID(),details:{
    name:"Isolated finance fixture",owner_name:"Fixture Buyer",address:"Market Road",category:"Boutique & Tailoring",contact:"9876543210",
  }});
  assert.equal(registration.status,200);
  const isolated=await registration.json();
  const overview=await rpc(ownerSession,"finance_overview",{shop:boutique,period:"today"});
  assert.equal(overview.status,200);
  const {today}=await overview.json();
  const writeArgs={shop:boutique,request_key:crypto.randomUUID(),details:{
    action:"receipt",category:"product_sale",date:today,amount:1750,method:"cash",label:"Isolated ledger probe",
  }};
  const tenantOrders=await rpc(ownerSession,"finance_list",{shop:boutique,view_name:"orders",filters:{}});
  const {rows:[order]}=await tenantOrders.json();
  assert.ok(order?.id);
  const ownExport=await rpc(ownerSession,"finance_list",{shop:boutique,view_name:"transactions",filters:{period:"today"}});
  assert.equal(ownExport.status,200);
  const {cutoff}=await ownExport.json();
  for(const session of [null,buyerSession]){
    const requests=[
      rpc(session,"finance_overview",{shop:boutique,period:"today"}),
      rpc(session,"finance_list",{shop:boutique,view_name:"transactions",filters:{period:"today",page:1,cutoff}}),
      rpc(session,"finance_list",{shop:boutique,view_name:"orders",filters:{search:"Meera"}}),
      rpc(session,"finance_list",{shop:boutique,view_name:"customers",filters:{}}),
      rpc(session,"finance_record",writeArgs),
    ];
    for(const response of await Promise.all(requests)){
      assert.ok([401,403].includes(response.status),await response.text());
    }
  }
  const forgedOrder=await rpc(buyerSession,"finance_record",{...writeArgs,shop:isolated,details:{
    ...writeArgs.details,category:"order_payment",order:order.id,
  }});
  assert.equal(forgedOrder.status,400);
  assert.match(await forgedOrder.text(),/Order unavailable/);
  const modifiedShop=await rpc(ownerSession,"finance_record",{...writeArgs,shop:isolated});
  assert.equal(modifiedShop.status,403);
  const privateTable=await localRequest("http://127.0.0.1:45823/finance_movements",{
    headers:{Authorization:"Bearer "+buyerSession.access_token,"Accept-Profile":"queue_private"},
  });
  assert.equal(privateTable.status,406);
  const authorized=await rpc(buyerSession,"finance_record",{...writeArgs,shop:isolated});
  assert.equal(authorized.status,200);
  await pg.query("update queue_private.subscriptions set suspended=true where business_id=$1",[isolated]);
  for(const response of await Promise.all([
    rpc(buyerSession,"finance_overview",{shop:isolated,period:"today"}),
    rpc(buyerSession,"finance_list",{shop:isolated,view_name:"transactions",filters:{period:"today",page:1,cutoff}}),
    rpc(buyerSession,"finance_record",{...writeArgs,shop:isolated,request_key:crypto.randomUUID()}),
  ])) assert.equal(response.status,403);
  const {rows:[counts]}=await pg.query("select count(*)::int total from queue_private.finance_movements where label='Isolated ledger probe'");
  assert.equal(counts.total,1);
  console.log("Verified direct Finance API authorization, modified tenant and order IDs, exports, anonymous access and suspension.");
}

async function checkCrm(browser,base,boutique,salon,pg,buyer,buyerSession) {
  const context=await localContext(browser,{viewport:{width:1440,height:920}});
  try {
    const page=await context.newPage();
    await page.goto(base+"/owner/?business="+boutique+"&view=customers");
    await page.getByLabel("Business email").fill("owner@example.test");
    await page.getByRole("button",{name:"Request email code"}).click();
    await page.getByLabel("Email code for owner@example.test").fill("123456");
    await page.getByRole("button",{name:"Verify OTP",exact:true}).click();
    const directory=page.getByRole("table",{name:"Customer directory"});
    await directory.getByText("Meera K.",{exact:true}).waitFor();
    for (const width of [320,390,768,1280,1440,1920]) {
      await page.setViewportSize({width,height:900});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      const widths=await page.locator(".owner-crm-directory-metrics .owner-metric").evaluateAll(cards=>cards.map(card=>card.getBoundingClientRect().width));
      assert.equal(widths.length,3);
      assert.ok(Math.max(...widths)-Math.min(...widths)<1);
    }
    assert.equal(await directory.getByRole("columnheader",{name:"Outstanding",exact:true}).count(),1);
    await page.getByRole("button",{name:"Add customer",exact:true}).click();
    const add=page.getByRole("dialog",{name:"Add customer"});
    await add.waitFor();
    assert.equal(await add.getByRole("checkbox",{name:/number is shared/}).count(),0);
    await add.getByLabel("Customer phone").fill("90000 00001");
    await add.getByRole("checkbox",{name:/number is shared/}).waitFor();
    await page.keyboard.press("Escape");
    await add.waitFor({state:"hidden"});
    await page.getByRole("button",{name:"Previous Orders"}).click();
    await page.getByRole("heading",{name:"Previous Orders"}).waitFor();
    await page.getByRole("listitem").filter({hasText:"Nisha B."}).getByRole("button",{name:"Link customer"}).first().click();
    const link=page.getByRole("dialog",{name:/^Link SO-/});
    assert.ok(await link.getByRole("button",{name:"Confirm link"}).isDisabled());
    await link.getByRole("combobox",{name:/Customer to link/}).selectOption({label:"Nisha B."});
    await link.getByRole("checkbox",{name:/I confirm/}).check();
    await link.getByRole("button",{name:"Confirm link"}).click();
    await page.getByRole("heading",{name:"Nisha B.",exact:true}).waitFor();
    await page.getByRole("heading",{name:"Order history"}).waitFor();
    await page.getByRole("link",{name:"Back to customers"}).click();
    await page.getByRole("button",{name:"Directory",exact:true}).click();
    await page.getByRole("row").filter({hasText:"Meera K."}).getByRole("link",{name:"View profile"}).click();
    await page.getByRole("heading",{name:"Measurement profiles"}).waitFor();
    await page.getByText("Measurement history",{exact:true}).click();
    await page.getByText("Blouse · Version 1",{exact:true}).waitFor();
    await page.getByRole("link",{name:"New Order",exact:true}).click();
    assert.equal(await page.getByLabel("Customer name").inputValue(),"Meera K.");
    const savedProfiles=page.getByRole("combobox",{name:"Add saved measurement profile"});
    await savedProfiles.selectOption({label:"Blouse · cm"});
    await savedProfiles.selectOption({label:"Kurta · in"});
    const selection=page.getByRole("list",{name:"Measurements for this order"});
    assert.equal(await selection.getByRole("listitem").count(),2);
    for (const width of [320,390,768,1440,1920]) {
      await page.setViewportSize({width,height:900});
      assert.ok(await selection.evaluate(el=>el.scrollWidth<=el.clientWidth && document.documentElement.scrollWidth<=innerWidth));
    }
    await selection.getByRole("button",{name:"Remove measurements for Kurta"}).click();
    await savedProfiles.selectOption({label:"Kurta · in"});
    await selection.getByRole("button",{name:"Edit measurements for Blouse"}).click();
    await page.getByLabel("Bust / chest",{exact:true}).fill("93");
    await page.getByRole("button",{name:"Save measurements"}).click();
    await page.getByText("Measurements saved and selected.",{exact:true}).waitFor();
    assert.equal(await page.getByRole("checkbox",{name:/Customer agrees to WhatsApp/}).isChecked(),false);
    await page.getByRole("button",{name:"Add measurement profile"}).click();
    await page.getByLabel("Profile name").fill("Matching trousers");
    await page.getByLabel("Waist",{exact:true}).fill("76");
    await page.getByRole("button",{name:"Use these measurements"}).click();
    await page.getByLabel("Service description").fill("Fitting");
    await page.getByLabel("Delivery date",{exact:true}).fill("2031-05-01");
    await page.getByLabel("Estimated price").fill("1200");
    await page.getByRole("button",{name:"Create order",exact:true}).click();
    await page.getByRole("heading",{name:"Order measurements",exact:true}).waitFor();
    await page.getByText("Blouse · Version 3",{exact:true}).waitFor();
    await page.getByRole("heading",{name:"Kurta · Version 1",exact:true}).waitFor();
    await page.getByRole("heading",{name:"Matching trousers · Version 1",exact:true}).waitFor();
    await page.goto(base+"/owner/?business="+boutique+"&view=new");
    await page.getByLabel("Customer phone with country code").fill("90000 00001");
    await page.getByText("This number matches more than one customer",{exact:true}).waitFor();
    await page.getByRole("button",{name:"Use customer Aarav S.",exact:true}).click();
    assert.equal(await page.getByLabel("Customer name").inputValue(),"Aarav S.");
    await page.getByLabel("Customer phone with country code").fill("91234 50018");
    await page.getByText("A customer profile will be saved when you create the order.").waitFor();
    await page.getByLabel("Customer name").fill("Pooja N.");
    await page.getByRole("button",{name:"Add measurement profile"}).click();
    assert.ok(await page.getByRole("button",{name:"Create order",exact:true}).isDisabled());
    await page.getByLabel("Profile name").fill("Kurta fitting");
    await page.getByLabel("Shoulder",{exact:true}).fill("36");
    await page.getByRole("button",{name:"Add custom measurement"}).click();
    await page.getByLabel("Measurement 1",{exact:true}).fill("Cuff");
    await page.getByLabel("Value",{exact:true}).fill("17");
    await page.getByRole("button",{name:"Use these measurements"}).click();
    await page.getByRole("button",{name:"Add measurement profile"}).click();
    await page.getByLabel("Profile name").fill("Jacket fitting");
    await page.getByLabel("Shoulder",{exact:true}).fill("39");
    await page.getByLabel("Measurement notes").fill("Private garment adjustment");
    await page.getByRole("button",{name:"Use these measurements"}).click();
    await page.getByLabel("Private internal note (optional)").fill("Private order adjustment");
    await page.getByLabel("Customer-visible note (optional)").fill("Bring your receipt");
    await page.getByLabel("Service description").fill("Kurta fitting");
    await page.getByLabel("Delivery date",{exact:true}).fill("2031-05-01");
    await page.getByLabel("Estimated price").fill("1450");
    await page.getByRole("button",{name:"Create order",exact:true}).click();
    await page.getByRole("heading",{name:"Kurta fitting · Version 1"}).waitFor();
    await page.getByRole("heading",{name:"Jacket fitting · Version 1"}).waitFor();
    await pg.query("insert into queue_private.customer_whatsapp_links(user_id,phone) values($1,'+919123450018')",[buyer]);
    const publicContext=await localContext(browser,{viewport:{width:390,height:844}});
    try {
      await publicContext.addInitScript(session=>localStorage.setItem("sb-127-auth-token",JSON.stringify(session)),buyerSession);
      const tracking=await publicContext.newPage();
      let privateReads=0;
      tracking.on("request",req=>{if (req.url().includes("/rpc/crm_")) privateReads++;});
      await tracking.goto(base+"/orders/");
      await tracking.locator("article").filter({hasText:"Kurta fitting"}).getByRole("button",{name:"Track order"}).click();
      await tracking.getByText("Bring your receipt",{exact:true}).waitFor();
      assert.equal(await tracking.getByText(/Private (garment|order) adjustment|Jacket fitting|Order measurements/).count(),0);
      assert.equal(privateReads,0);
    } finally { await publicContext.close(); }
    await page.goto(base+"/owner/?business="+boutique+"&view=customers");
    await page.getByRole("row").filter({hasText:"Pooja N."}).getByRole("link",{name:"View profile"}).click();
    await page.getByRole("heading",{name:"Kurta fitting",exact:true}).waitFor();
    await page.getByRole("heading",{name:"Jacket fitting",exact:true}).waitFor();
    await page.goto(base+"/owner/?business="+salon+"&view=customers");
    await page.setViewportSize({width:390,height:844});
    await page.getByRole("row").filter({hasText:"Ira M."}).getByRole("link",{name:"View profile"}).click();
    await page.getByRole("heading",{name:"Queue history"}).waitFor();
    assert.equal(await page.getByRole("heading",{name:"Measurement profiles"}).count(),0);
    await page.getByLabel("Customer actions").click();
    await page.getByRole("button",{name:"Archive customer",exact:true}).click();
    await page.getByRole("button",{name:"Confirm archive",exact:true}).click();
    await page.getByText("Customer archived.",{exact:true}).waitFor();
    await page.getByLabel("Customer actions").click();
    await page.getByRole("button",{name:"Restore customer",exact:true}).click();
    await page.getByRole("button",{name:"Confirm restore",exact:true}).click();
    await page.getByText("Customer restored.",{exact:true}).waitFor();
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    console.log("Verified the CRM directory, shared numbers, multi-garment snapshots, private tracking and mobile queue profiles.");
  } finally { await context.close(); }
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

async function openOwnerMenu(page) {
  await page.locator(".owner-topbar").waitFor();
  const menu = page.getByRole("button", { name: "Menu", exact: true });
  if (await menu.isVisible() && !await page.getByRole("dialog", { name: "Business menu" }).isVisible())
    await menu.click();
}

async function clickBusinessNav(page, name) {
  await openOwnerMenu(page);
  await page.getByRole("navigation", { name: "Business navigation" })
    .getByRole("link", { name, exact: true }).click();
}

async function openOwnerAccount(page) {
  await openOwnerMenu(page);
  await page.getByRole("button", { name: "Account", exact: true }).click();
  await page.getByRole("dialog", { name: "Account" }).waitFor();
}

async function checkOwnerRedesign(browser, base, boutique, salon, staleSession) {
  const context = await localContext(browser, { viewport: { width: 1440, height: 920 } });
  const page = await context.newPage();
  await page.addInitScript(session => {
    if (sessionStorage.getItem("fixture-stale-session-installed")) return;
    sessionStorage.setItem("fixture-stale-session-installed", "1");
    localStorage.setItem("sb-127-auth-token", JSON.stringify(session));
  }, staleSession);
  const problems = [];
  page.on("pageerror", error => problems.push(error.message));
  try {
    const rejected = page.waitForResponse(r => r.url().endsWith("/rpc/tenant_workspaces") && r.status() === 401);
    await page.goto(base + "/owner/?business=" + boutique);
    assert.equal((await (await rejected).json()).code, "PGRST301");
    const login = page.getByRole("region", { name: "Owner sign-in" });
    await login.getByRole("heading", { name: "Welcome back" }).waitFor();
    assert.equal(await page.getByText(/No suitable key or wrong key type/i).count(), 0);
    assert.equal(await page.evaluate(() => localStorage.getItem("sb-127-auth-token")), null);
    await login.getByLabel("Business email").fill("owner@example.test");
    await login.getByRole("button", { name: "Request email code" }).click();
    await login.getByRole("heading", { name: "Check your inbox" }).waitFor();
    await login.getByLabel("Email code for owner@example.test").fill("123456");
    await login.getByRole("button", { name: "Verify OTP" }).click();
    await page.getByRole("table", { name: "Recent orders" }).getByText("Meera K.").waitFor();
    assert.equal(await page.getByRole("link", { name: /^View order SO-/ }).first()
      .evaluate(link => getComputedStyle(link).whiteSpace), "nowrap");
    await page.getByRole("link", { name: /Aadi Oldest/ }).waitFor();
    const quick = page.getByRole("group", { name: "Quick order filters" });
    for (const [name, filter] of [["Pending orders", "Pending"], ["Completed orders", "Completed"],
      ["Ready for delivery", "Ready"], ["Overdue orders", "Overdue"]]) {
      await page.getByRole("link", { name, exact: true }).click();
      await quick.getByRole("button", { name: filter, exact: true, pressed: true }).waitFor();
      await page.locator(".owner-page-heading").getByRole("link", { name: "New Order" }).waitFor();
      await clickBusinessNav(page, "Dashboard");
    }
    await page.getByRole("heading", { name: "WhatsApp updates" }).waitFor();
    assert.equal(await page.getByRole("link", { name: /Customer website|Register another business/i }).count(), 0);
    assert.equal(await page.locator(".owner-metric").count(), 4);
    const widths = await page.locator(".owner-metric").evaluateAll(cards => cards.map(card => card.getBoundingClientRect().width));
    assert.ok(Math.max(...widths) - Math.min(...widths) < 1);
    const theme = page.getByRole("button", { name: "Light mode" });
    await theme.click();
    await page.reload();
    await page.getByRole("table", { name: "Recent orders" }).waitFor();
    const previousRefresh = await page.evaluate(() => {
      const saved = JSON.parse(localStorage.getItem("sb-127-auth-token"));
      saved.expires_at = Math.floor(Date.now() / 1000) - 60;
      localStorage.setItem("sb-127-auth-token", JSON.stringify(saved));
      return saved.refresh_token;
    });
    const refreshed = page.waitForResponse(r => r.url().includes("grant_type=refresh_token") && r.ok());
    await page.reload();
    await refreshed;
    await page.getByRole("table", { name: "Recent orders" }).waitFor();
    assert.notEqual(await page.evaluate(() =>
      JSON.parse(localStorage.getItem("sb-127-auth-token")).refresh_token), previousRefresh);
    assert.equal(await theme.getAttribute("aria-pressed"), "true");
    await theme.click();
    const sections = [["Dashboard", "Recent orders"], ["Orders", "Service orders"], ["Analytics", "Order activity"],
      ["Notifications", "Delivery history"], ["Settings", "Business information"]];
    for (const width of [320, 390, 768, 1440, 1920]) {
      await page.setViewportSize({ width, height: 920 });
      for (const [area, title] of sections) {
        await clickBusinessNav(page, area);
        await page.getByRole("heading", { name: title, exact: true }).waitFor();
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), area + " overflow at " + width);
        if (area === "Settings") {
          const qr = page.getByLabel("QR code for Threadline Boutique");
          assert.ok(await qr.evaluate(canvas => {
            const box = canvas.getBoundingClientRect();
            return box.width >= 150 && Math.abs(box.width - box.height) < 1;
          }), "Square, readable QR at " + width);
          assert.equal(await page.getByRole("link", { name: "Open business page" }).count(), 1);
        }
      }
    }
    await clickBusinessNav(page, "Orders");
    await page.getByLabel("Sort matching orders").selectOption("customer");
    const list = page.getByRole("table", { name: "Service orders" });
    await list.getByRole("row").nth(1).getByText("Aadi Oldest").waitFor();
    await page.getByRole("navigation", { name: "Order pages" }).getByRole("button", { name: "Next page" }).click();
    await page.getByText(/Page 2 of 5/).waitFor();
    assert.equal(await list.getByText("Aadi Oldest", { exact: true }).count(), 0);
    await page.getByLabel("Sort matching orders").selectOption("newest");
    await page.getByText(/Page 1 of 5/).waitFor();
    await list.getByRole("row").nth(1).getByText("Meera K.").waitFor();
    await page.getByLabel("Search ID, customer name or phone").fill("Meera");
    await page.getByRole("button", { name: "Apply filters" }).click();
    await list.getByText("Meera K.").first().waitFor();
    assert.equal(await list.getByText("Aarav S.", { exact: true }).count(), 0);
    await list.getByRole("button", { name: "Manage order" }).first().click();
    await page.getByRole("heading", { name: "Progress timeline" }).waitFor();
    await page.getByRole("button", { name: "Back to orders" }).click();
    await page.getByRole("button", { name: "Clear filters", exact: true }).click();
    await page.getByText(/Page 1 of 5/).waitFor();
    assert.equal(await page.getByLabel("Search ID, customer name or phone").inputValue(), "");
    await page.getByRole("link", { name: "New Order", exact: true }).click();
    const consent = page.getByRole("checkbox", { name: /Customer agrees to WhatsApp updates/ });
    await consent.waitFor();
    assert.equal(await consent.isChecked(), false);
    await clickBusinessNav(page, "Notifications");
    await page.getByRole("progressbar", { name: "Daily sending allowance" }).waitFor();
    await page.getByText("52 attempts left today", { exact: true }).waitFor();
    const historyPages = page.getByRole("navigation", { name: "Delivery history pages" });
    await historyPages.getByRole("button", { name: "Next page" }).click();
    await historyPages.getByText(/^Page 2 of/).waitFor();
    assert.equal(await page.getByText(/Monthly budget reserved/).count(), 0);
    await page.setViewportSize({ width: 390, height: 844 });
    await openOwnerAccount(page);
    await page.getByLabel("Switch business").selectOption(salon);
    await page.waitForURL(url => url.searchParams.get("business") === salon);
    await page.locator(".owner-topbar").getByText("Studio Eight Salon", { exact: true }).waitFor();
    await clickBusinessNav(page, "Services");
    await page.getByRole("heading", { name: "Queue settings", exact: true }).waitFor();
    await clickBusinessNav(page, "Token History");
    await page.getByRole("heading", { name: /^Token history ·/ }).waitFor();
    await openOwnerAccount(page);
    await page.getByRole("button", { name: "Sign out" }).click();
    await login.getByRole("heading", { name: "Welcome back" }).waitFor();
    assert.deepEqual(problems, []);
    console.log("Verified owner redesign at five widths, including OTP, themes, orders, settings, WhatsApp and category switching.");
  } catch (error) {
    console.error("Owner redesign at", page.url(), "header:", await page.locator(".owner-topbar").allTextContents(),
      "open dialogs:", await page.locator("dialog[open]").evaluateAll(dialogs => dialogs.map(dialog => dialog.getAttribute("aria-label") ?? dialog.getAttribute("aria-labelledby"))),
      "alerts:", await page.getByRole("alert").allTextContents(), "runtime:", problems);
    throw error;
  } finally {
    await context.close();
  }
}

async function checkWorkspace(ownerPage, customerPage, base, tick, pg, adminId) {
  await ownerPage.setViewportSize({ width: 390, height: 844 });
  await ownerPage.goto(base + "/owner/register/");
  await ownerPage.waitForURL(base + "/owner/");
  await ownerPage.locator(".owner-topbar").getByText("Willow Studio",{exact:true}).waitFor();
  assert.equal(await ownerPage.getByRole("link", { name: "Register another business" }).count(), 0);
  await ownerPage.goto(base + "/owner/register/?new=1");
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
  await ownerPage.locator(".owner-topbar").getByText("Elm Salon",{exact:true}).waitFor();
  await ownerPage.getByRole("heading", { name: "Recent queue activity" }).waitFor();
  const salonMenu = ownerPage.getByRole("button", { name: "Menu", exact: true });
  await salonMenu.click();
  assert.deepEqual(await ownerPage.getByRole("navigation", { name: "Business navigation" })
    .getByRole("link").allTextContents(), ["Dashboard", "Live Queue", "Token History", "Services", "Customers", "Finance", "Notifications", "Settings"]);
  await ownerPage.keyboard.press("Escape");
  await clickBusinessNav(ownerPage, "Settings");
  await ownerPage.getByText("Business plan",{exact:true}).click();
  await ownerPage
    .getByRole("button", { name: "Select Pro", exact: true })
    .click();

  const href = await ownerPage
    .getByRole("link", { name: "Open business page" })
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
  await openOwnerAccount(ownerPage);
  const switcher = ownerPage.getByRole("dialog", { name: "Account" }).getByLabel("Switch business");
  const salon = await switcher.inputValue();
  const boutique = await switcher.locator("option", { hasText: "Willow Studio" }).getAttribute("value");
  await switcher.selectOption(boutique);
  await ownerPage.getByRole("link", { name: "New Order", exact: true }).waitFor();
  await ownerPage.reload();
  await ownerPage.locator(".owner-topbar").getByText("Willow Studio",{exact:true}).waitFor();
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
  await ownerPage.getByText("Account", { exact: true }).click();
  assert.equal(await ownerPage.getByLabel("Switch business").getByText("Private fixture shop").count(), 0);
  assert.equal(await ownerPage.getByRole("heading", { name: "Recent orders" }).count(), 0);
  await ownerPage.goto(base);
  await ownerPage.waitForURL(base + "/owner/");
  await openOwnerAccount(ownerPage);
  await ownerPage.getByRole("dialog", { name: "Account" }).getByLabel("Switch business").selectOption(salon);
  await clickBusinessNav(ownerPage, "Services");
  await ownerPage.getByRole("heading", { name: "Queue settings", exact: true }).waitFor();
  await clickBusinessNav(ownerPage, "Live Queue");
  await ownerPage
    .getByRole("button", { name: "Open queue", exact: true })
    .click();
  await clickBusinessNav(ownerPage, "Notifications");
  await ownerPage.getByRole("heading", { name: "Delivery history" }).waitFor();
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
  await ownerPage.locator(".owner-metrics").getByText("Completed tokens").waitFor();
  assert.equal(await ownerPage.locator(".owner-metric").filter({ hasText: "Completed tokens" }).locator("dd").first().innerText(), "1");
  await clickBusinessNav(ownerPage, "Token History");
  await ownerPage.getByRole("listitem").filter({ hasText: "Haircut" })
    .getByText("completed", { exact: true }).waitFor();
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

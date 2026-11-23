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
  const context = await browser.newContext(options);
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
  function session(id, phone) {
    const now = Math.floor(Date.now() / 1000);
    const claims = {
      sub: id,
      role: "authenticated",
      aud: "authenticated",
      exp: now + 3600,
      iat: now,
      amr: [{ method: "otp", timestamp: now }],
      phone,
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
        id,
        phone,
        aud: "authenticated",
        role: "authenticated",
        phone_confirmed_at: new Date().toISOString(),
        app_metadata: { provider: "phone", providers: ["phone"] },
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
    await pg.query(`create role anon;create role authenticated;create role service_role;create schema auth;create table auth.users(id uuid primary key,phone text,phone_confirmed_at timestamptz);
 create function auth.jwt() returns jsonb language sql stable as $$select nullif(current_setting('request.jwt.claims',true),'')::jsonb$$;
 create function auth.uid() returns uuid language sql stable as $$select (auth.jwt()->>'sub')::uuid$$;
 grant usage on schema auth to anon,authenticated;create publication supabase_realtime;`);
    await pg.query(
      "insert into auth.users values($1,'919999999981',now()),($2,'919999999982',now())",
      [owner, customer],
    );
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
    const ownerSession = session(owner, "919999999981"),
      customerSession = session(customer, "919999999982");
    proxy = http.createServer(async (req, res) => {
      const cors = {
        "access-control-allow-origin": base,
        "access-control-allow-methods": "GET,POST,OPTIONS",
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
        const input = JSON.parse(body || "{}");
        if (
          req.method !== "POST" ||
          input.phone !== "+919999999982" ||
          (req.url.includes("verify") && input.token !== "123456")
        ) {
          res.writeHead(400, cors).end();
          return;
        }
        const payload = req.url.includes("verify") ? customerSession : {};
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
    await a.addInitScript((s) => {
      if (!localStorage.getItem("sb-127-auth-token"))
        localStorage.setItem("sb-127-auth-token", JSON.stringify(s));
    }, ownerSession);
    const o = await a.newPage();
    o.setDefaultTimeout(12000);
    await o.goto(base + "/owner/orders/");
    await o.getByLabel("Business name", { exact: true }).fill("Willow Studio");
    await o.getByLabel("Pickup location or neighborhood").fill("Market Street");
    await o.getByLabel("Service category").selectOption("Boutique & Tailoring");
    await o.getByRole("button", { name: "Register service business" }).click();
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
    await o.getByRole("checkbox", { name: /SMS/ }).check();
    await o.getByRole("button", { name: "Save notification settings" }).click();
    const preview = await localContext(browser, {
      viewport: { width: 320, height: 800 },
    });
    await preview.addInitScript(
      (s) => localStorage.setItem("sb-127-auth-token", JSON.stringify(s)),
      customerSession,
    );
    const prefs = await preview.newPage();
    await prefs.goto(base + "/activity/");
    await prefs
      .getByRole("button", { name: "Notifications & reminders" })
      .click();
    await prefs
      .getByRole("combobox", { name: /Business/ })
      .selectOption({ index: 1 });
    await prefs.getByRole("checkbox", { name: /SMS/ }).check();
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
    await o.getByLabel("Expected completion date").fill("2030-01-10");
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
    await tick();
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
      .getByText(/SMS .*Sandbox .*recorded only/)
      .waitFor();
    await prefs.getByRole("checkbox", { name: /SMS/ }).uncheck();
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
    await p.getByLabel("Mobile number with country code").fill("+919999999982");
    await p.getByRole("button", { name: "Request SMS code" }).click();
    await p.getByLabel(/SMS code for/).fill("123456");
    await p.getByRole("button", { name: "Verify code", exact: true }).click();
    await p.getByRole("button", { name: "Track order" }).click();
    await p.getByText("Sleeves prepared", { exact: true }).waitFor();
    await p.getByText("Collect at counter B", { exact: true }).waitFor();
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
    await checkWorkspace(o, p, base, tick, pg, owner);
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

async function checkWorkspace(ownerPage, customerPage, base, tick, pg, owner) {
  await ownerPage.goto(base + "/owner/register/");
  for (const [label, value] of Object.entries({
    "Business name": "Elm Salon",
    Neighborhood: "Market",
    Description: "Neighborhood salon",
    "Public address": "5 Market Road",
    "Public contact details": "Reception desk",
    "First service": "Haircut",
    "Opening time": "00:00",
    "Closing time": "00:00",
  }))
    await ownerPage.getByLabel(label, { exact: true }).fill(value);
  await ownerPage.getByRole("button", { name: "Create workspace" }).click();
  await ownerPage.getByRole("heading", { name: "Elm Salon" }).waitFor();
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
  await ownerPage.getByRole("link", { name: "Queue controls" }).click();
  await ownerPage
    .getByRole("button", { name: "Open queue", exact: true })
    .click();
  await ownerPage
    .getByRole("button", { name: "Notification settings & delivery" })
    .click();
  await ownerPage.getByRole("checkbox", { name: /SMS/ }).check();
  await ownerPage
    .getByRole("button", { name: "Save notification settings" })
    .click();
  await customerPage.goto(base + href);
  await customerPage.getByRole("link", { name: "Open live queue" }).click();
  await customerPage
    .getByRole("button", { name: "Notifications & reminders" })
    .click();
  await customerPage.getByRole("checkbox", { name: /SMS/ }).check();
  await customerPage
    .getByRole("button", { name: "Save my preferences" })
    .click();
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
  await pg.query("insert into queue_private.platform_admins values ($1)", [
    owner,
  ]);
  await ownerPage.goto(base + "/admin/");
  await ownerPage.getByRole("heading", { name: "Platform usage" }).waitFor();
  assert.equal(
    (await localRequest("http://127.0.0.1:45825/readyz")).status,
    200,
  );
  console.log(
    "Passed onboarding, test subscription, public profile, mobile accessibility, remote queue, sandbox reminder, offline recovery, service completion and admin health.",
  );
}

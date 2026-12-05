import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { tick } from "./tick.ts";
import type { Rpc } from "../../../worker/handlers.ts";

Deno.test("scheduled requests authenticate before admission and complete five sandbox deliveries", async () => {
  const secret = "fixture-only-test-key-of-at-least-32-characters";
  const env = { NOTIFICATION_MODE: "sandbox", NOTIFICATION_CRON_SECRET: secret };
  const request = (age = 0, key = secret) => {
    const stamp = String(Math.floor(Date.now() / 1000) - age);
    return new Request("https://fixture.invalid/notification-tick", {
      method: "POST", headers: {
        "x-qevanta-timestamp": stamp,
        "x-qevanta-signature": createHmac("sha256", key).update("notification-tick:" + stamp).digest("hex"),
      },
    });
  };
  let admitted = false;
  let finished = 0;
  const rpc: Rpc = async (name, args) => {
    switch (name) {
      case "reserve_notification_minute":
        if (admitted) return false;
        admitted = true;
        return true;
      case "claim_notifications":
        assert.equal(args.batch, 5);
        return Array.from({length: 5}, () => ({ job: randomUUID(), claim: randomUUID() }));
      case "prepare_notification":
        return { id: args.job, channel: "whatsapp", phone: "+919000000000", business: "Fixture",
          reference: "SO-7", template: "boutique.order_ready", event: "boutique.order_ready",
          detail: "", subscription: null, boutique: { customer: "Fixture", expected: null, previous: null, revised: null } };
      case "finish_notification":
        assert.equal(args.outcome, "sandbox");
        finished++;
    }
  };
  assert.equal((await tick(new Request("https://fixture.invalid"), env, rpc)).status, 405);
  assert.equal((await tick(request(61), env, rpc)).status, 403);
  assert.equal((await tick(request(0, "wrong"), env, rpc)).status, 403);
  assert.equal((await tick(request(), {...env, NOTIFICATION_MODE:"live"}, rpc)).status, 503);
  assert.equal(admitted, false);
  assert.deepEqual(await (await tick(request(), env, rpc)).json(), {claimed:5});
  assert.deepEqual(await (await tick(request(), env, rpc)).json(), {skipped:true});
  assert.equal(finished, 5);
});

Deno.test("live pilot validates configuration before claiming and sends only eligible leases", async () => {
  const business = randomUUID(), phone = "+919000000000";
  const secret = "fixture-only-test-key-of-at-least-32-characters";
  const templates = {
    "boutique.order_created": "order_confirmed", "boutique.stitching_started": "boutique_stitching_started",
    "boutique.order_ready": "boutique_order_ready", "boutique.order_collected": "boutique_order_collected",
    "boutique.order_delayed": "boutique_order_delayed",
  };
  const env = { NOTIFICATION_CRON_SECRET: secret, NOTIFICATION_MODE: "live", NOTIFICATION_LIVE_APPROVED: "true",
    NOTIFICATION_LIVE_CHANNELS: "whatsapp", WA_PILOT_ACTIVATED_AT:"2031-01-01T00:00:00Z", WA_PILOT_BUSINESS_ID: business,
    WA_LANGUAGE: "en", WA_GRAPH_VERSION: "v27.0", WA_ACCESS_TOKEN: "fixture", WA_APP_SECRET: "fixture",
    WA_VERIFY_TOKEN: "fixture", WA_PHONE_NUMBER_ID: "123", WA_TEMPLATES_JSON: JSON.stringify(templates) };
  const stamp = String(Math.floor(Date.now()/1000));
  const request = () => new Request("https://fixture.invalid", { method: "POST", headers: {
    "x-qevanta-timestamp": stamp, "x-qevanta-signature": createHmac("sha256", secret).update("notification-tick:" + stamp).digest("hex"),
  } });
  for (const override of [{ WA_LANGUAGE: "en-US" }, { WA_ACCESS_TOKEN: " " }, { WA_TEMPLATES_JSON: "{}" },
    { WA_TEMPLATES_JSON: "{" }, { WA_TEMPLATES_JSON: JSON.stringify({...templates, "boutique.order_created":"wrong"}) },
    { WA_PILOT_BUSINESS_ID: "*" }, { NOTIFICATION_LIVE_CHANNELS: "whatsapp,sms" },
    { NOTIFICATION_LIVE_APPROVED: "false" }]) {
    assert.equal((await tick(request(), {...env,...override}, async () => assert.fail("unexpected RPC"))).status, 503);
  }
  const paused = await tick(request(),env,async (name) => {
    if (name === "reserve_notification_minute") return true;
    if (name === "report_notification_worker") return;
    if (name === "whatsapp_pilot_can_run") return false;
    if (name === "report_boutique_whatsapp_worker") return;
    assert.fail("The paused pilot must not claim jobs");
  },async () => assert.fail("The paused pilot must not submit jobs"));
  assert.deepEqual(await paused.json(), { claimed: 0 });
  const ids = Array.from({length:5}, () => randomUUID());
  const outcomes = new Map(), submissions: string[] = [];
  let reserved = false;
  const rpc: Rpc = async (name, args) => {
    switch (name) {
      case "reserve_notification_minute":
        if (reserved) return false;
        reserved = true; return true;
      case "report_notification_worker": assert.deepEqual(args.live_channels, []); return;
      case "whatsapp_pilot_can_run": assert.deepEqual(args, { shop: business }); return true;
      case "report_boutique_whatsapp_worker": assert.deepEqual(args,{shop:business,worker_status:"live"}); return;
      case "scan_notifications": return;
      case "claim_notifications": assert.equal(args.batch, 5); return ids.map(job => ({job, claim:randomUUID()}));
      case "prepare_boutique_pilot_notification": {
        assert.equal(args.shop,business);
        assert.equal(args.activated_after,"2031-01-01T00:00:00.000Z");
        const index = ids.indexOf(args.job as typeof ids[number]);
        return {id:args.job, event_created_at:"2031-01-02T00:00:00Z", business_id:index === 1 ? randomUUID() : business, pilot_authorized:index !== 2, phone:index === 3 ? "+919000000001" : phone,
          channel:"whatsapp", business:"Fixture", event:"boutique.order_ready", template:"boutique.order_ready",
          reference:"SO-1", detail:"", subscription:null, boutique:{customer:"Customer",expected:null,previous:null,revised:null}};
      }
      case "finish_notification": outcomes.set(args.job,args); return;
      default: assert.fail(name);
    }
  };
  const send: typeof fetch = async (url, init) => {
    assert.equal(String(url), "https://graph.facebook.com/v27.0/123/messages");
    const body = JSON.parse(String(init?.body));
    const id = body.biz_opaque_callback_data;
    assert.equal(body.to, id === ids[3] ? "+919000000001" : phone);
    submissions.push(id);
    if (id === ids[3]) return new Response(null, {status:429, headers:{"Retry-After":"45"}});
    if (id === ids[4]) throw new TypeError("lost acknowledgement");
    return Response.json({messages:[{id:"fixture-ack"}]});
  };
  const replies = await Promise.all([tick(request(),env,rpc,send), tick(request(),env,rpc,send)]);
  assert.deepEqual(await Promise.all(replies.map(r=>r.json())), [{claimed:5},{skipped:true}]);
  assert.deepEqual(submissions.sort(), [ids[0],ids[3],ids[4]].sort());
  assert.deepEqual(ids.map(id=>outcomes.get(id).outcome), ["accepted","sandbox","sandbox","retry","dead_letter"]);
  assert.equal(outcomes.get(ids[0]).provider_ref,"fixture-ack");
  assert.equal(outcomes.get(ids[3]).retry_seconds,45);
});

Deno.test("signed diagnostics report invalid settings by name without admitting work", async () => {
  const secret = "fixture-only-test-key-of-at-least-32-characters";
  const env = {
    NOTIFICATION_MODE: "sandbox", NOTIFICATION_LIVE_APPROVED: "false",
    NOTIFICATION_CRON_SECRET: secret, WA_PILOT_BUSINESS_ID: randomUUID(),
    WA_PILOT_ACTIVATED_AT: "2031-01-01T00:00:00.000Z",
    WA_LANGUAGE: "en", WA_GRAPH_VERSION: "v27.0", WA_PHONE_NUMBER_ID: "123",
    WA_ACCESS_TOKEN: "fixture", WA_VERIFY_TOKEN: "fixture", WA_APP_SECRET: "fixture",
    WA_TEMPLATES_JSON: "do-not-echo-this-value",
  };
  const stamp = String(Math.floor(Date.now() / 1000));
  const request = (path: string, scope: string) => new Request("https://fixture.invalid" + path, {
    method: "POST", headers: {
      "x-qevanta-timestamp": stamp,
      "x-qevanta-signature": createHmac("sha256", secret).update(scope + ":" + stamp).digest("hex"),
    },
  });
  const noWork = () => { throw new Error("Unexpected RPC or outbound request"); };
  const root = "/functions/v1/notification-tick";
  const diagnostic = root + "/diagnostics";
  assert.equal((await tick(request(diagnostic, "notification-tick"), env, noWork, noWork)).status, 403);
  assert.equal((await tick(request(root, "notification-tick:diagnostics"), env, noWork, noWork)).status, 403);
  const config = await tick(request(diagnostic, "notification-tick:diagnostics"), env, noWork, noWork);
  assert.equal(config.headers.get("cache-control"), "no-store");
  assert.deepEqual(await config.json(), {
    sandbox: true, liveReady: false,
    invalidForLive: ["NOTIFICATION_MODE", "NOTIFICATION_LIVE_APPROVED", "NOTIFICATION_LIVE_CHANNELS",
      "WA_PILOT_ACTIVATED_AT", "WA_TEMPLATES_JSON"],
  });
  const invalidLive = await tick(request(root, "notification-tick"), {
    ...env, NOTIFICATION_MODE: "live", NOTIFICATION_LIVE_APPROVED: "true", NOTIFICATION_LIVE_CHANNELS: "whatsapp",
  }, noWork, noWork);
  assert.equal(invalidLive.status, 503);
  assert.deepEqual(await invalidLive.json(), {
    error: "Invalid notification configuration", invalid: ["WA_PILOT_ACTIVATED_AT", "WA_TEMPLATES_JSON"],
  });

  const senderPath = root + "/diagnostics-sender";
  const senderScope = "notification-tick:diagnostics-sender";
  assert.equal((await tick(request(senderPath, "notification-tick:diagnostics"), env, noWork, noWork)).status, 403);
  const sender = await tick(request(senderPath, senderScope), env, noWork, async (url, init) => {
    assert.equal(String(url), "https://graph.facebook.com/v27.0/123?fields=id");
    assert.equal(init?.method, "GET");
    return Response.json({ error: { code: 190, error_subcode: 463, message: "private provider details" } },
      { status: 400 });
  });
  assert.deepEqual(await sender.json(), {
    senderReadable: false, providerStatus: 400, providerCode: 190, providerSubcode: 463,
  });
});

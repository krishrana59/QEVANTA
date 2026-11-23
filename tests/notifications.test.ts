import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import twilio from "twilio";
import { dispatch, supportedPushEndpoint, type Job } from "../worker/providers";
import { handle, runBatch } from "../worker/handlers";

const job: Job = {
  id: randomUUID(),
  channel: "sms",
  phone: "+12025550123",
  subscription: null,
  business: "Local shop",
  reference: "#12",
  event: "token_called",
  template: "standard.token_called",
  detail: "",
};
const env = {
  NOTIFICATION_MODE: "live",
  NOTIFICATION_LIVE_APPROVED: "true",
  NOTIFICATION_LIVE_CHANNELS: "sms,whatsapp,push",
  SMS_PROVIDER: "twilio",
  TWILIO_ACCOUNT_SID: "AC" + "1".repeat(32),
  TWILIO_MESSAGING_SERVICE_SID: "MG" + "2".repeat(32),
  TWILIO_AUTH_TOKEN: "fixture",
  NOTIFICATION_PUBLIC_URL: "https://example.test",
  WA_ACCESS_TOKEN: "fixture",
  WA_APP_SECRET: "secret",
  WA_PHONE_NUMBER_ID: "12345",
  WA_VERIFY_TOKEN: "verify",
  WA_GRAPH_VERSION: "v22.0",
  WA_LANGUAGE: "en_US",
  WA_TEMPLATES_JSON: JSON.stringify({ [job.template]: "queue_called" }),
};
test("missing credentials and sandbox never make an external request", async () => {
  let requests = 0;
  for (const channel of ["sms", "whatsapp", "push"] as const) {
    for (const config of [
      {},
      { NOTIFICATION_MODE: "live", NOTIFICATION_LIVE_CHANNELS: channel },
    ]) {
      assert.equal(
        (
          await dispatch({ ...job, channel }, config, async () => {
            requests++;
            throw Error();
          })
        ).outcome,
        "sandbox",
      );
    }
  }
  assert.equal(requests, 0);
});
for (const channel of ["sms", "whatsapp"] as const)
  test(
    channel +
      " validates submission, rate limits, permanent errors, and ambiguous responses",
    async () => {
      const j = { ...job, channel };
      let body = "";
      const ok = await dispatch(j, env, async (_url, options) => {
        body = String(options?.body);
        return Response.json(
          channel === "sms"
            ? { sid: "SM123" }
            : { messages: [{ id: "wamid.123" }] },
        );
      });
      assert.ok(body.includes(job.id));
      assert.equal(ok.outcome, "accepted");
      if (channel === "whatsapp") assert.match(body, /queue_called/);
      const limited = await dispatch(
        j,
        env,
        async () =>
          new Response(null, { status: 429, headers: { "Retry-After": "90" } }),
      );
      assert.equal(limited.outcome, "retry");
      assert.equal(limited.retry_seconds, 90);
      assert.equal(
        (
          await dispatch(
            j,
            env,
            async () => new Response(null, { status: 503 }),
          )
        ).outcome,
        "retry",
      );
      assert.equal(
        (
          await dispatch(j, env, async () =>
            Response.json({ code: 21211 }, { status: 400 }),
          )
        ).outcome,
        "failed",
      );
      assert.equal(
        (
          await dispatch(j, env, async () => {
            throw Error("socket closed");
          })
        ).outcome,
        "dead_letter",
      );
    },
  );
test("India route requires registered templates; push restricts remote endpoints", async () => {
  const r = await dispatch(
    { ...job, phone: "+919000000000" },
    env,
    async () => {
      throw Error();
    },
  );
  assert.equal(r.outcome, "failed");
  assert.match(r.problem!, /DLT/);
  const registered = await dispatch(
    { ...job, phone: "+919000000000" },
    {
      ...env,
      SMS_INDIA_ENTITY_ID: "registered-entity",
      SMS_INDIA_DLT_JSON: JSON.stringify({
        [job.template]: "registered-template",
      }),
      SMS_TEMPLATES_JSON: JSON.stringify({ [job.template]: "HX-template" }),
    },
    async (_url, options) => {
      const fields = new URLSearchParams(String(options?.body));
      assert.equal(fields.get("DltTemplateId"), "registered-template");
      assert.equal(fields.get("ContentSid"), "HX-template");
      assert.equal(fields.has("Body"), false);
      return Response.json({ sid: "SM-accepted" });
    },
  );
  assert.equal(registered.outcome, "accepted");
  assert.ok(
    supportedPushEndpoint("https://fcm.googleapis.com/fcm/send/device"),
  );
  for (const url of [
    "http://localhost",
    "https://127.0.0.1/a",
    "https://fcm.googleapis.com.example.org",
    "https://fcm.googleapis.com:4321/",
  ])
    assert.equal(supportedPushEndpoint(url), false);
});
test("Meta challenge, raw HMAC, sender scoping, delivery callbacks and STOP", async () => {
  const calls: unknown[][] = [];
  const rpc = async (name: string, args: Record<string, unknown>) => {
    calls.push([name, args]);
    return null;
  };
  const endpoint = "https://example.test/hooks/whatsapp";
  const get = await handle(
    new Request(
      endpoint +
        "?hub.mode=subscribe&hub.verify_token=verify&hub.challenge=765",
    ),
    env,
    rpc,
  );
  assert.equal(await get.text(), "765");
  const value = {
    metadata: { phone_number_id: "12345" },
    statuses: [
      { id: "wamid.123", status: "read", biz_opaque_callback_data: job.id },
    ],
    messages: [{ id: "stop1", from: "12025550123", text: { body: "STOP" } }],
  };
  const body = JSON.stringify({
    object: "whatsapp_business_account",
    entry: [{ changes: [{ field: "messages", value }] }],
  });
  const sig =
    "sha256=" + createHmac("sha256", "secret").update(body).digest("hex");
  const req = (sig: string) =>
    new Request(endpoint, {
      method: "POST",
      body,
      headers: { "X-Hub-Signature-256": sig },
    });
  assert.equal((await handle(req("wrong"), env, rpc)).status, 403);
  assert.equal(
    (await handle(req(sig), { ...env, WA_PHONE_NUMBER_ID: "other" }, rpc))
      .status,
    204,
  );
  assert.equal(calls.length, 0);
  assert.equal((await handle(req(sig), env, rpc)).status, 204);
  assert.deepEqual(calls[0], [
    "notification_receipt",
    {
      job: job.id,
      via: "whatsapp",
      delivery: "delivered",
      provider_ref: "wamid.123",
      problem: null,
    },
  ]);
  assert.equal(calls[1][0], "notification_stop");
});
test("Twilio signatures cover the public URL, account and form fields", async () => {
  const url = env.NOTIFICATION_PUBLIC_URL + "/hooks/sms?job=" + job.id;
  const fields = {
    MessageStatus: "undelivered",
    AccountSid: env.TWILIO_ACCOUNT_SID,
    MessageSid: "SM123",
    ErrorCode: "30003",
  };
  const sig = twilio.getExpectedTwilioSignature(
    env.TWILIO_AUTH_TOKEN,
    url,
    fields,
  );
  const calls: unknown[] = [];
  const rpc = async (_name: string, args: Record<string, unknown>) => {
    calls.push(args);
    return null;
  };
  const req = (signature: string) =>
    new Request(url, {
      method: "POST",
      headers: { "x-twilio-signature": signature },
      body: new URLSearchParams(fields),
    });
  assert.equal((await handle(req("bad"), env, rpc)).status, 403);
  assert.equal((await handle(req(sig), env, rpc)).status, 204);
  assert.deepEqual(calls, [
    {
      job: job.id,
      via: "sms",
      delivery: "failed",
      provider_ref: "SM123",
      problem: "Provider code 30003",
    },
  ]);
});
test("scheduler requires a bearer secret and records sandbox dispositions", async () => {
  const names: string[] = [];
  const claim = randomUUID();
  let result: unknown;
  const rpc = async (name: string, args: Record<string, unknown>) => {
    names.push(name);
    if (name === "claim_notifications") return [{ job: job.id, claim }];
    if (name === "prepare_notification") return job;
    if (name === "finish_notification") result = args.outcome;
    return null;
  };
  assert.equal(
    (
      await handle(
        new Request("https://example.test/run", { method: "POST" }),
        {},
        rpc,
      )
    ).status,
    403,
  );
  assert.equal(names.length, 0);
  assert.equal(await runBatch(rpc, {}), 1);
  assert.equal(result, "sandbox");
  assert.deepEqual(names, [
    "report_notification_worker",
    "scan_notifications",
    "claim_notifications",
    "prepare_notification",
    "finish_notification",
  ]);
});

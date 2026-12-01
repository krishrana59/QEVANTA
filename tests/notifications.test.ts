import { test } from "node:test";
import handler from "../api/whatsapp.mjs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { dispatch, type Job } from "../worker/providers";
import { handle, runBatch } from "../worker/handlers";

const job: Job = {
  id: randomUUID(),
  channel: "whatsapp",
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
  NOTIFICATION_PUBLIC_URL: "https://example.test",
  WA_ACCESS_TOKEN: "fixture",
  WA_APP_SECRET: "secret",
  WA_PHONE_NUMBER_ID: "12345",
  WA_VERIFY_TOKEN: "verify",
  WA_GRAPH_VERSION: "v22.0",
  WA_LANGUAGE: "en_US",
  WA_TEMPLATES_JSON: JSON.stringify({ [job.template]: "queue_called" }),
};
test("Vercel callback preserves signed bytes and rejects oversized bodies", async () => {
  const keys = ["WA_VERIFY_TOKEN", "WA_PHONE_NUMBER_ID", "WA_APP_SECRET"] as const;
  const previous = keys.map(key => process.env[key]);
  const server = createServer(handler);
  await new Promise<void>(resolve => server.listen(0,"127.0.0.1",resolve));
  try {
    for (const key of keys) process.env[key] = env[key];
    const url = "http://127.0.0.1:"+(server.address() as AddressInfo).port+"/api/whatsapp";
    const get = (token: string) => fetch(new Request(url+"?hub.mode=subscribe&hub.verify_token="+token+"&hub.challenge=007"));
    assert.equal((await get("incorrect")).status,403);
    const verified = await get(env.WA_VERIFY_TOKEN);
    assert.equal(verified.headers.get("cache-control"),"no-store");
    assert.equal(await verified.text(),"007");
    const body = '{ "object": "whatsapp_business_account", "entry": [] }\n';
    const signature = "sha256="+createHmac("sha256",env.WA_APP_SECRET).update(body).digest("hex");
    const post = (body: string) => fetch(new Request(url,{
      method:"POST", headers:{"X-Hub-Signature-256":signature}, body,
    }));
    assert.equal((await post(body)).status,204);
    assert.equal((await post(body.trim())).status,403);
    assert.equal((await post("x".repeat(256*1024+1))).status,413);
    assert.equal((await fetch(new Request(url,{method:"DELETE"}))).status,405);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    keys.forEach((key,i) => {
      if(previous[i] === undefined) delete process.env[key];
      else process.env[key] = previous[i];
    });
  }
});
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

  test(
    "whatsapp" +
      " validates submission, rate limits, permanent errors, and ambiguous responses",
    async () => {
      const j = job;
      let body = "";
      const ok = await dispatch(j, env, async (_url, options) => {
        body = String(options?.body);
        return Response.json(
          { messages: [{ id: "wamid.123" }] },
        );
      });
      assert.ok(body.includes(job.id));
      assert.equal(ok.outcome, "accepted");
      assert.match(body, /queue_called/);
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
test("retired channels cannot dispatch even with live approval", async () => {
  for (const channel of ["sms","push"] as const)
    assert.equal((await dispatch({...job, channel}, env, async () => assert.fail("network call"))).outcome, "failed");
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

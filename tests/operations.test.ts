import { test } from "node:test";
import assert from "node:assert/strict";
import { handle } from "../worker/handlers";
import { validateWorkerEnv } from "../worker/operations";
import { dispatch, liveChannels, type Job } from "../worker/providers";
test("operational probes distinguish liveness, migration level and stale scheduler; response hides counts", async () => {
  const snapshot = {
    schema: 5,
    migrated: true,
    worker: { recent: true },
    failed_day: 5,
    due: 3,
  };
  for (const [state, code] of [
    [snapshot, 200],
    [{ ...snapshot, migrated: false }, 503],
    [{ ...snapshot, worker: { recent: false } }, 503],
    [{}, 503],
  ] as const) {
    const response = await handle(
      new Request("https://local.test/readyz"),
      {},
      async () => state,
    );
    assert.equal(response.status, code);
    assert.deepEqual(await response.json(), {
      status: code === 200 ? "ready" : "unready",
    });
  }
  assert.equal(
    (
      await handle(new Request("https://local.test/healthz"), {}, async () => {
        throw Error();
      })
    ).status,
    200,
  );
});
test("production configuration requires TLS, worker secrets and an explicit notification approval", async () => {
  const config = {
    SUPABASE_URL: "https://project.example",
    SUPABASE_SERVICE_ROLE_KEY: "test-value",
    NOTIFICATION_CRON_SECRET: "x".repeat(32),
  };
  validateWorkerEnv(config);
  for (const options of [
    { SUPABASE_URL: "http://remote.example" },
    { OPS_ALERT_URL: "http://alerts.example" },
    { NOTIFICATION_CRON_SECRET: "short" },
    { PORT: "100000" },
    { NOTIFICATION_MODE: "typo" },
  ])
    assert.throws(() => validateWorkerEnv({ ...config, ...options }));
  const env = {
    NOTIFICATION_MODE: "live",
    NOTIFICATION_LIVE_CHANNELS: "sms",
    SMS_PROVIDER: "twilio",
    TWILIO_ACCOUNT_SID: "fixture",
    TWILIO_AUTH_TOKEN: "fixture",
    TWILIO_MESSAGING_SERVICE_SID: "fixture",
    NOTIFICATION_PUBLIC_URL: "https://test.example",
  };
  assert.deepEqual(liveChannels(env), []);
  const job: Job = {
    id: crypto.randomUUID(),
    event: "token_created",
    channel: "sms",
    phone: "+12025550122",
    business: "Shop",
    reference: "#1",
    template: "standard.token_created",
    detail: "",
    subscription: null,
  };
  assert.equal(
    (
      await dispatch(job, env, async () =>
        assert.fail("unexpected network request"),
      )
    ).outcome,
    "sandbox",
  );
});

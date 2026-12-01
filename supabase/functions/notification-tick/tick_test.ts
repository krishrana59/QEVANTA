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

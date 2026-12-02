// Run against local Wrangler configured with the fixture bindings in the pilot guide.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createServer } from "node:http";
const base = "http://127.0.0.1:48945";
const calls = [];
const stub = createServer(async (req, res) => {
  let text = "";
  for await (const chunk of req) text += chunk;
  calls.push([req.url, JSON.parse(text)]);
  res.writeHead(200).end("null");
});
await new Promise(resolve => stub.listen(48946, "127.0.0.1", resolve));
try {
  for (const path of [
    "/", "/owner/", "/owner/register/", "/owner/workspace/",
    "/owner/orders/?business=fixture", "/queue/", "/orders/", "/shop/",
    "/manifest.webmanifest", "/sw.js",
  ]) {
    const page = await fetch(base + path);
    assert.equal(page.status, 200, path);
    assert.equal(page.headers.get("x-content-type-options"), "nosniff");
  }
  for (const path of ["/hooks/whatsapp", "/hooks/whatsapp/"]) {
    const url = base + path;
    assert.equal((await fetch(url)).status, 403);
    const challenge = await fetch(url + "?hub.mode=subscribe&hub.verify_token=fixture-verify&hub.challenge=007");
    assert.equal(challenge.headers.get("cache-control"), "no-store");
    assert.equal(await challenge.text(), "007");
    const body = JSON.stringify({object:"whatsapp_business_account",entry:[{changes:[{field:"messages",value:{
      metadata:{phone_number_id:"12345"},messages:[{id:"fixture-event",from:"919000000000",text:{body:"STOP"}}]
    }}]}]}) + "\n";
    const signature = "sha256=" + createHmac("sha256", "fixture-sign").update(body).digest("hex");
    const post = bytes => fetch(url, {method:"POST",headers:{"x-hub-signature-256":signature},body:bytes});
    assert.equal((await post(body.trim())).status, 403);
    assert.equal((await post(body)).status, 204);
    assert.equal((await post("x".repeat(262145))).status, 413);
  }
  assert.deepEqual(calls.map(([path]) => path), Array(2).fill("/rest/v1/rpc/notification_stop"));
  console.log("Pages static routes, headers, both callback paths, signatures, size limit and signed STOP passed.");
} finally {
  stub.closeAllConnections();
  await new Promise(resolve => stub.close(resolve));
}

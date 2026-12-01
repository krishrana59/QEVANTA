import { receiveWebhook } from "../../worker/webhook-handler.mjs";

export function onRequest({ request, env }) {
  return receiveWebhook(request, env, request.headers.get("cf-connecting-ip") ?? "unknown");
}

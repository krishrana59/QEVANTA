import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import { dispatch, jobSchema, liveChannels } from "./providers";
import { validateWorkerEnv } from "./operations";

async function main() {
  const env = process.env;
  const phone = z.e164().parse(env.WA_TEST_PHONE);
  const order = z.uuid().parse(process.argv[2]);
  if (!liveChannels(env).includes("whatsapp"))
    throw new Error("Configure and approve live WhatsApp before testing.");
  const { base, key } = validateWorkerEnv(env);
  const db = createClient(base, key!, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data } = await db.rpc("claim_whatsapp_confirmation", {
    target_order: order, authorized_phone: phone,
  }).throwOnError();
  if (!data?.length) throw new Error("No pending confirmation for that order and authorized number.");
  const lease = data[0];
  const prepared = await db.rpc("prepare_notification", lease).throwOnError();
  if (!prepared.data) throw new Error("The confirmation is no longer eligible.");
  const job = jobSchema.parse(prepared.data);
  if (job.phone !== phone || job.channel !== "whatsapp" || !["order_created","boutique.order_created"].includes(job.event))
    throw new Error("Confirmation identity mismatch.");
  const outcome = await dispatch(job, env);
  await db.rpc("finish_notification", { ...lease, ...outcome }).throwOnError();
  console.log("WhatsApp submission:", outcome.outcome);
  if (outcome.outcome !== "accepted") process.exitCode = 1;
}
main().catch((error) => {
  console.error(error instanceof Error && !(error instanceof z.ZodError) ? error.message : "Check the order ID, authorized phone and worker configuration.");
  process.exitCode = 1;
});

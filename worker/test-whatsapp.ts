import { z } from "zod";
import { sendTestConfirmation } from "./handlers";
import { databaseRpc } from "./rpc.mjs";
import { validateWorkerEnv } from "./operations";

async function main() {
  const env = process.env;
  const { base, key } = validateWorkerEnv(env);
  const outcome = await sendTestConfirmation(databaseRpc(base, key), env, process.argv[2]);
  console.log("WhatsApp submission:", outcome);
  if (outcome !== "accepted") process.exitCode = 1;
}
main().catch((error) => {
  console.error(error instanceof Error && !(error instanceof z.ZodError) ? error.message : "Check the order ID, authorized phone and worker configuration.");
  process.exitCode = 1;
});

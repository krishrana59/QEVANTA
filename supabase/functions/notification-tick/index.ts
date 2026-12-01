import { databaseConfig, databaseRpc } from "../../../worker/rpc.mjs";
import { tick } from "./tick.ts";

const env = Deno.env.toObject();
const { base, key } = databaseConfig(env);
const rpc = databaseRpc(base, key);
Deno.serve((request) => tick(request, env, rpc));

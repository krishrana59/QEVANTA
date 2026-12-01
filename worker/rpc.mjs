// @ts-check
/** @param {import("./providers.ts").Env} env */
export function databaseConfig(env) {
  const url = new URL(env.SUPABASE_URL ?? "invalid:");
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/" ||
    !["https:", "http:"].includes(url.protocol) ||
    (url.protocol === "http:" &&
      !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))
  )
    throw new Error("Set a valid HTTPS Supabase origin or loopback test URL.");
  if (!env.SUPABASE_SERVICE_ROLE_KEY)
    throw new Error("Worker database key missing.");
  return { base: url.origin, key: env.SUPABASE_SERVICE_ROLE_KEY };
}

/** @param {string} base @param {string} key @returns {import("./handlers.ts").Rpc} */
export function databaseRpc(base, key) {
  return async (name, args) => {
    const response = await fetch(new URL("/rest/v1/rpc/" + name, base), {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(20000),
      headers: {
        apikey: key,
        Authorization: "Bearer " + key,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(args),
    });
    if (!response.ok) throw new Error("Database notification operation failed");
    const body = await response.text();
    return body ? JSON.parse(body) : null;
  };
}

import type { Rpc } from "./handlers";

export function databaseRpc(base: string, key: string): Rpc {
  return async (name, args) => {
    const response = await fetch(new URL("/rest/v1/rpc/" + name, base), {
      method: "POST",
      redirect: "error",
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

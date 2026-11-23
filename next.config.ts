import type { NextConfig } from "next";
const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
if (Boolean(url) !== Boolean(key))
  throw new Error("Set both public Supabase values or leave both empty.");
if (url && key) {
  const api = new URL(url);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(api.hostname);
  if (
    api.username ||
    api.password ||
    (!local && api.protocol !== "https:") ||
    key.startsWith("sb_secret_")
  )
    throw new Error("Invalid public Supabase configuration.");
  if (key.split(".").length === 3) {
    const claims = JSON.parse(
      Buffer.from(key.split(".")[1], "base64url").toString(),
    );
    if (claims.role !== "anon")
      throw new Error(
        "Only a publishable or anon key belongs in the web build.",
      );
  } else if (!local && !key.startsWith("sb_publishable_"))
    throw new Error("Expected a Supabase publishable key.");
}
const config: NextConfig = {
  output: "export",
  outputFileTracingRoot: process.cwd(),
  trailingSlash: true,
  images: { unoptimized: true },
  devIndicators: false,
};
export default config;

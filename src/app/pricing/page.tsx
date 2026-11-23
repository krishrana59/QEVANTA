import Link from "next/link";
import { Pricing } from "@/components/platform/workspace";
import { getSupabasePublicConfig } from "@/lib/supabase/config";
export default function Page() {
  return (
    <div className="container page">
      <h1>Business plans</h1>
      {getSupabasePublicConfig() ? (
        <Pricing />
      ) : (
        <section>
          <p>
            Plan preview · Test billing. Connect a workspace for its configured
            allowances.
          </p>
          <div className="plan-grid">
            {[
              [
                "Free",
                "Basic queue management and a limited number of active tokens and orders.",
              ],
              [
                "Pro",
                "Higher allowances, business analytics and configurable queue reminders.",
              ],
              [
                "Business",
                "Staff roles, extended reporting periods and higher operating limits.",
              ],
            ].map(([name, description]) => (
              <article className="panel" key={name}>
                <h2>{name}</h2>
                <p>{description}</p>
              </article>
            ))}
          </div>
        </section>
      )}
      <Link className="button secondary" href="/owner/workspace/">
        Manage subscription
      </Link>
    </div>
  );
}

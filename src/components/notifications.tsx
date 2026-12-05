"use client";
import { useCallback, useState, type FormEvent } from "react";
import { Bell } from "lucide-react";
import { command } from "@/lib/supabase/client";
import {
  channel,
  channelNames,
  notificationData,
  notificationShops,
  whatsappPilotData,
  type NotificationData,
} from "@/lib/notifications";
import { useResource } from "./live/use-queue";
import { LoadProblem } from "./live/queue-ui";
import { ResultMessage, useOrderAction } from "./orders/use-order-action";

export function Notifications({
  shop,
  owner = false,
  boutique = false,
}: {
  shop?: string;
  owner?: boolean;
  boutique?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      {owner && shop && <WhatsAppPilot key={shop} shop={shop} />}
      <section className="panel live-section">
        <button
          className="text-link inline-actions"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <Bell size={18} aria-hidden />{" "}
          {owner
            ? "Notification settings & delivery"
            : "Notifications & reminders"}
        </button>
        {open &&
          (shop ? (
            <ShopNotifications key={shop} shop={shop} owner={owner} boutique={boutique} />
          ) : (
            <ShopPicker />
          ))}
      </section>
    </>
  );
}
function ShopPicker() {
  const shops = useResource(
    "notification-shops",
    null,
    notificationShops,
    false,
  );
  const [selected, setSelected] = useState("");
  if (shops.error)
    return <LoadProblem message={shops.error} retry={shops.refresh} />;
  if (!shops.data) return <p role="status">Loading businesses…</p>;
  if (!shops.data.length) return <p>No businesses have registered yet.</p>;
  return (
    <div className="form-panel">
      <label>
        Business
        <select value={selected} onChange={(e) => setSelected(e.target.value)}>
          <option value="">Choose a business</option>
          {shops.data.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name} · {s.area}
            </option>
          ))}
        </select>
      </label>
      {selected && (
        <ShopNotifications key={selected} shop={selected} owner={false} />
      )}
    </div>
  );
}
function ShopNotifications({ shop, owner, boutique = false }: { shop: string; owner: boolean; boutique?: boolean }) {
  const load = useCallback(() => notificationData(shop, owner), [shop, owner]);
  const r = useResource("notifications/" + shop + "/" + owner, shop, load);
  if (r.error) return <LoadProblem message={r.error} retry={r.refresh} />;
  if (!r.data) return <p role="status">Loading notification preferences…</p>;
  const d = r.data;
  const settingsKey = JSON.stringify([
    d.channels,
    d.consent,
    d.travel,
    d.profile,
    d.approaching,
    d.buffer,
    d.delay,
  ]);
  return (
    <div className="stack">
      {d.reminder && (
        <p className="confirmation" role="status">
          {d.reminder}
        </p>
      )}
      <NotificationForm
        settingsKey={settingsKey}
        shop={shop}
        owner={owner}
        boutique={boutique}
        d={d}
        refresh={r.refresh}
      />
      <DeliveryHistory d={d} />
    </div>
  );
}

function WhatsAppPilot({ shop }: { shop: string }) {
  const load = useCallback(() => whatsappPilotData(shop), [shop]);
  const r = useResource("whatsapp-pilot/" + shop, shop, load, false);
  const a = useOrderAction();
  if (r.error) return <LoadProblem message={r.error} retry={r.refresh} />;
  if (!r.data) return null;
  const d = r.data;
  const status = {
    live: "WhatsApp live",
    paused: "Pilot paused",
    sandbox: "Sandbox · recorded only",
    unhealthy: "Worker unhealthy · check scheduler",
  }[d.status ?? (d.paused ? "paused" : "unhealthy")];

  function authorize(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const order_number = Number(new FormData(form).get("order"));
    void a.run({}, async () => {
      await command("authorize_whatsapp_pilot_recipient", { shop, order_number });
      form.reset();
      r.refresh();
    }, "Recipient authorized for future eligible events.");
  }

  function pause() {
    void a.run({}, async () => {
      await command("pause_whatsapp_pilot", { shop });
      r.refresh();
    }, "Pilot paused. Messages already submitted may still arrive.");
  }

  function revoke(recipient: string) {
    void a.run({}, async () => {
      await command("revoke_whatsapp_pilot_recipient", { shop, recipient });
      r.refresh();
    }, "Recipient removed from the pilot.");
  }

  return (
    <section className="panel form-panel" aria-label="WhatsApp pilot">
      <h3>WhatsApp pilot</h3>
      <p role="status">{status}</p>
      {d.today ? (
        <dl className="form-pair">
          <div><dt>Sent today</dt><dd>{d.today.sent}</dd></div>
          <div><dt>Delivered today</dt><dd>{d.today.delivered}</dd></div>
          <div><dt>Pending today</dt><dd>{d.today.pending}</dd></div>
          <div><dt>Failed today</dt><dd>{d.today.failed}</dd></div>
        </dl>
      ) : <p>{d.queued} queued or processing</p>}
      {d.today && d.today.failed > 0 && (
        <p role="alert">WhatsApp delivery failures need review in delivery history.</p>
      )}
      {d.limits && <>
        <p>{d.limits.attempts} of {d.limits.daily_limit} send attempts used today. Monthly budget reserved ₹{(d.limits.reserved_paise / 100).toFixed(2)} of ₹{(d.limits.monthly_limit_paise / 100).toFixed(2)}.</p>
        {d.limits.limited > 0 && (
          <p role="alert">A pilot limit blocked {d.limits.limited} messages today. Blocked messages are not retried.</p>
        )}
      </>}
      {!d.paused && <button type="button" className="button secondary" disabled={a.busy} onClick={pause}>Pause WhatsApp pilot</button>}
      {d.automatic_enrollment ? <p>Customers are enrolled when WhatsApp consent is recorded on a new order.</p> : (
      <form className="stack" onSubmit={authorize}>
        <label>
          Consented order number
          <input name="order" type="number" required min="1" step="1" inputMode="numeric" />
        </label>
        <button className="button secondary" disabled={a.busy}>Authorize recipient</button>
      </form>)}
      {!d.recipients.length && <p>No recipients authorized.</p>}
      {d.recipients.map((recipient) => (
        <div key={recipient.id} className="inline-actions">
          <span>Authorized from SO-{recipient.order_number}</span>
          <button type="button" className="text-link" disabled={a.busy}
            aria-label={`Revoke recipient from SO-${recipient.order_number}`} onClick={() => revoke(recipient.id)}>
            Revoke
          </button>
        </div>
      ))}
      <ResultMessage error={a.error} notice={a.notice} />
    </section>
  );
}
function NotificationForm({
  settingsKey,
  shop,
  owner,
  boutique,
  d,
  refresh,
}: {
  settingsKey: string;
  shop: string;
  owner: boolean;
  boutique: boolean;
  d: NotificationData;
  refresh: () => void;
}) {
  const a = useOrderAction();
  const [saved, setSaved] = useState(false);
  const active = owner ? d.channels : d.consent;
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget),
      enabled = channel.array().parse(f.getAll("channel"));
    const minutes = f.get("travel");
    await a.run(
      {},
      async () => {
        if (owner)
          await command("configure_notifications", {
            shop,
            enabled,
            arrival_buffer: boutique ? d.buffer : Number(f.get("buffer")),
            approaching: boutique ? d.approaching : Number(f.get("ahead")),
            significant_delay: boutique ? d.delay : Number(f.get("delay")),
            template_profile: boutique ? d.profile : String(f.get("profile")),
          });
        else {
          await command("save_notification_preferences", {
            shop,
            enabled,
            travel: minutes ? Number(minutes) : null,
            device: null,
          });
        }
        setSaved(true);
        refresh();
      },
      "Preferences saved.",
    );
  }
  return (
    <form
      key={settingsKey}
      className="form-panel"
      onSubmit={save}
      onChange={() => setSaved(false)}
    >
      <fieldset>
        <legend>
          {owner
            ? "Channels offered by this business"
            : "Send me queue and service order updates from this business"}
        </legend>
        {(["whatsapp"] as const).map((ch) => {
          const available = d.channels.includes(ch);
          const mode = !d.worker?.recent
            ? "Worker status unknown"
            : d.worker.live.includes(ch)
              ? "Live provider configured"
              : "Sandbox · recorded only";
          return (
            <label key={ch} className="checkbox">
              <input
                type="checkbox"
                name="channel"
                value={ch}
                defaultChecked={active.includes(ch)}
                disabled={!owner && !available && !active.includes(ch)}
              />
              <span>
                {channelNames[ch]}{" "}
                {!boutique && <small>
                  · {!owner && !available ? "Business channel off" : mode}
                </small>}
              </span>
            </label>
          );
        })}
      </fieldset>
      {owner && !boutique ? (
        <>
          <div className="form-pair">
            <label>
              Arrival buffer (minutes)
              <input
                name="buffer"
                type="number"
                min="0"
                max="180"
                required
                defaultValue={d.buffer}
              />
            </label>
            <label>
              Approaching when this many are ahead
              <input
                name="ahead"
                type="number"
                min="0"
                max="20"
                required
                defaultValue={d.approaching}
              />
            </label>
            <label>
              Significant delay (minutes)
              <input
                name="delay"
                type="number"
                min="1"
                max="180"
                required
                defaultValue={d.delay}
              />
            </label>
            <label>
              Template profile
              <select name="profile" defaultValue={d.profile}>
                <option value="standard">Standard</option>
                <option value="compact">Compact</option>
              </select>
            </label>
          </div>
          <p>
            Profiles use the provider templates configured for this workspace.
            Customers must opt in to WhatsApp separately.
          </p>
        </>
      ) : !owner && (
        <>
          <label>
            Travel time in minutes (optional)
            <input
              type="number"
              name="travel"
              min="0"
              max="360"
              defaultValue={d.travel ?? ""}
              placeholder="Unknown"
            />
          </label>
          <p>
            Your arrival reminder becomes eligible when your approximate wait
            reaches your travel time plus {d.buffer} minutes. With travel time
            blank, the reminder uses {d.buffer} minutes. You can opt out by
            clearing a channel and saving.
          </p>
        </>
      )}
      <button className="button secondary" disabled={a.busy}>
        {a.busy
          ? "Saving…"
          : owner
            ? "Save notification settings"
            : "Save my preferences"}
      </button>
      <ResultMessage error={a.error} notice={saved ? a.notice : ""} />
    </form>
  );
}
function DeliveryHistory({ d }: { d: NotificationData }) {
  const [failures, setFailures] = useState(false);
  const rows = failures
    ? d.history.filter((h) =>
        ["failed", "dead_letter", "retry"].includes(h.status),
      )
    : d.history;
  return (
    <section>
      <h3>Recent notification history</h3>
      <label className="checkbox">
        <input
          type="checkbox"
          checked={failures}
          onChange={(e) => setFailures(e.target.checked)}
        />{" "}
        Show problems only
      </label>
      {!rows.length && (
        <p>
          {failures
            ? "No problems in recent history."
            : "No notifications recorded yet."}
        </p>
      )}
      {rows.map((h, i) => (
        <article
          className="order-log"
          key={h.created_at + h.reference + h.channel + i}
        >
          <strong>
            {h.reference} · {h.event_type.replaceAll("_", " ")}
          </strong>
          <p>
            {channelNames[h.channel]} ·{" "}
            {h.status === "sandbox"
              ? "Sandbox · recorded only"
              : h.status === "accepted"
                ? "Accepted by provider · delivery unconfirmed"
                : h.status === "dead_letter" &&
                    /unconfirmed/i.test(h.last_error ?? "")
                  ? "Delivery unknown · operator review"
                  : h.status.replaceAll("_", " ")}
          </p>
          <small>
            {new Date(h.created_at).toLocaleString()} · {h.attempts} attempt(s)
            {h.delivered_at
              ? " · Delivery confirmed " +
                new Date(h.delivered_at).toLocaleString()
              : ""}
          </small>
          {h.last_error && h.status !== "sandbox" && (
            <small>{h.last_error}</small>
          )}
        </article>
      ))}
    </section>
  );
}

"use client";
import { useCallback, useState, type FormEvent } from "react";
import { Bell } from "lucide-react";
import { command } from "@/lib/supabase/client";
import {
  channel,
  channelNames,
  notificationData,
  notificationShops,
  subscribeDevice,
  type NotificationData,
} from "@/lib/notifications";
import { useResource } from "./live/use-queue";
import { LoadProblem } from "./live/queue-ui";
import { ResultMessage, useOrderAction } from "./orders/use-order-action";

export function Notifications({
  shop,
  owner = false,
}: {
  shop?: string;
  owner?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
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
          <ShopNotifications key={shop} shop={shop} owner={owner} />
        ) : (
          <ShopPicker />
        ))}
    </section>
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
function ShopNotifications({ shop, owner }: { shop: string; owner: boolean }) {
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
        d={d}
        refresh={r.refresh}
      />
      <DeliveryHistory d={d} />
    </div>
  );
}
function NotificationForm({
  settingsKey,
  shop,
  owner,
  d,
  refresh,
}: {
  settingsKey: string;
  shop: string;
  owner: boolean;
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
            arrival_buffer: Number(f.get("buffer")),
            approaching: Number(f.get("ahead")),
            significant_delay: Number(f.get("delay")),
            template_profile: String(f.get("profile")),
          });
        else {
          const device =
            enabled.includes("push") && !active.includes("push")
              ? await subscribeDevice()
              : null;
          await command("save_notification_preferences", {
            shop,
            enabled,
            travel: minutes ? Number(minutes) : null,
            device,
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
        {channel.options.map((ch) => {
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
                <small>
                  · {!owner && !available ? "Business channel off" : mode}
                </small>
              </span>
            </label>
          );
        })}
      </fieldset>
      {owner ? (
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
            Customers choose their channels separately.
          </p>
        </>
      ) : (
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

"use client";
import { useCallback, useState, type FormEvent, type ReactNode } from "react";
import { ArrowRight, Bell, CircleAlert, CircleCheck, Clock3, MessageCircle, Pause, Send } from "lucide-react";
import Link from "next/link";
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
import { dashboardUrl } from "./platform/dashboard-modules";
import { OwnerEmpty, OwnerLoading, OwnerMetrics, OwnerStatus } from "./platform/owner-ui";

export function Notifications({
  shop,
  owner = false,
  orderBusiness = false,
}: {
  shop?: string;
  owner?: boolean;
  orderBusiness?: boolean;
}) {
  const [open, setOpen] = useState(false);
  if (owner && shop) return <WhatsAppAutomation key={shop} shop={shop}>
    <ShopNotifications key={shop} shop={shop} owner orderBusiness={orderBusiness} />
  </WhatsAppAutomation>;
  return (
    <>
      <section className="panel live-section">
        <button
          className="text-link inline-actions"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <Bell size={18} aria-hidden />{" "}
          Notifications &amp; reminders
        </button>
        {open &&
          (shop ? (
            <ShopNotifications key={shop} shop={shop} owner={owner} orderBusiness={orderBusiness} />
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
function ShopNotifications({ shop, owner, orderBusiness = false }: { shop: string; owner: boolean; orderBusiness?: boolean }) {
  const load = useCallback(() => notificationData(shop, owner), [shop, owner]);
  const r = useResource("notifications/" + shop + "/" + owner, shop, load);
  if (r.error) return <LoadProblem message={r.error} retry={r.refresh} />;
  if (!r.data) return owner ? <OwnerLoading label="Loading notification preferences…" />
    : <p role="status">Loading notification preferences…</p>;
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
  const form = <NotificationForm settingsKey={settingsKey} shop={shop} owner={owner}
    orderBusiness={orderBusiness} d={d} refresh={r.refresh} />;
  return (
    <div className="stack">
      {d.reminder && (
        <p className="confirmation" role="status">
          {d.reminder}
        </p>
      )}
      {owner ? <section className="panel">
        <h2>Notification preferences</h2>
        <p className="owner-muted">Choose which updates your business offers. Customers control their own consent.</p>
        {form}
      </section> : form}
      <DeliveryHistory d={d} owner={owner} />
    </div>
  );
}

type PilotData = NonNullable<Awaited<ReturnType<typeof whatsappPilotData>>>;

function pilotStatus(data: PilotData) {
  return ({
    live: { label: "Live", tone: "green" },
    paused: { label: "Paused", tone: "yellow" },
    sandbox: { label: "Sandbox · no messages sent", tone: "blue" },
    unhealthy: { label: "Delivery unavailable", tone: "red" },
  })[data.status ?? (data.paused ? "paused" : "unhealthy")];
}

function useWhatsAppPilot(shop: string) {
  const load = useCallback(() => whatsappPilotData(shop), [shop]);
  return useResource("whatsapp-pilot/" + shop, shop, load, false);
}

export function WhatsAppSummary({ shop }: { shop: string }) {
  const r = useWhatsAppPilot(shop);
  const status = r.data && pilotStatus(r.data);
  return <section className="panel owner-whatsapp-summary">
    <div className="owner-section-heading"><h2>WhatsApp updates</h2><MessageCircle size={20} aria-hidden /></div>
    {r.error ? <LoadProblem message={r.error} retry={r.refresh} />
      : !r.received ? <OwnerLoading label="Loading delivery status…" />
      : status ? <>
        <OwnerStatus tone={status.tone}>{status.label}</OwnerStatus>
        <p><strong>{r.data?.today?.delivered ?? r.data?.delivered_today}</strong> delivered today
          {r.data?.queued ? ` · ${r.data.queued} pending` : ""}</p>
      </> : <p className="owner-muted">Automatic WhatsApp updates are unavailable for this business.</p>}
    <Link className="owner-inline-link" href={dashboardUrl(shop, "notifications")}>
      Notification details <ArrowRight size={15} aria-hidden />
    </Link>
  </section>;
}

function WhatsAppAutomation({ shop, children }: { shop: string; children: ReactNode }) {
  const r = useWhatsAppPilot(shop);
  const a = useOrderAction();
  const pauseAction = useOrderAction();
  const [confirmPause, setConfirmPause] = useState(false);
  const [recipientPage, setRecipientPage] = useState(0);
  if (r.error) return <><LoadProblem message={r.error} retry={r.refresh} />{children}</>;
  if (!r.received) return <><OwnerLoading label="Loading WhatsApp settings…" />{children}</>;
  if (!r.data) return <><section className="panel">
    <div className="owner-section-heading"><h2>WhatsApp Automation</h2><OwnerStatus>Unavailable</OwnerStatus></div>
    <p>Automatic sending is unavailable for this business. You can still manage its notification preferences below.</p>
  </section>{children}</>;
  const d = r.data;
  const status = pilotStatus(d);
  const recipientPages = Math.max(1, Math.ceil(d.recipients.length / 8));
  const visiblePage = Math.min(recipientPage, recipientPages - 1);
  const recipients = d.recipients.slice(visiblePage * 8, (visiblePage + 1) * 8);

  function authorize(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const order_number = Number(new FormData(form).get("order"));
    void a.run({}, async () => {
      await command("authorize_whatsapp_pilot_recipient", { shop, order_number });
      form.reset();
      r.refresh();
    }, "Recipient authorized for future eligible updates.");
  }

  function pause() {
    void pauseAction.run({}, async () => {
      await command("pause_whatsapp_pilot", { shop });
      setConfirmPause(false);
      r.refresh();
    }, "WhatsApp paused. Messages already submitted may still arrive.");
  }

  function revoke(recipient: string) {
    void a.run({}, async () => {
      await command("revoke_whatsapp_pilot_recipient", { shop, recipient });
      r.refresh();
    }, "WhatsApp permission removed for this customer.");
  }

  return (
    <section className="owner-notification-grid" aria-label="WhatsApp Automation">
      <div className="panel owner-wa-status">
        <div className="owner-section-heading">
          <h2>WhatsApp Automation</h2>
          <span role="status"><OwnerStatus tone={status.tone}>{status.label}</OwnerStatus></span>
        </div>
        {d.automatic_enrollment ? <p>Customers can receive automatic updates when you record their WhatsApp consent on an order.</p>
          : <p>Customer permission is managed manually. Use a consented order to allow updates.</p>}
        {!d.paused && (confirmPause ? <div className="owner-pause-confirm">
          <p>Pause new WhatsApp updates? Messages already submitted may still arrive.</p>
          <div className="inline-actions">
            <button className="button secondary" type="button" disabled={pauseAction.busy} onClick={pause}>Confirm pause</button>
            <button className="plain" type="button" disabled={pauseAction.busy} onClick={() => setConfirmPause(false)}>Cancel</button>
          </div>
        </div> : <button type="button" className="button secondary" disabled={pauseAction.busy} onClick={() => setConfirmPause(true)}>
          <Pause size={16} aria-hidden /> Pause WhatsApp updates
        </button>)}
        <ResultMessage error={pauseAction.error} notice={pauseAction.notice} />
      </div>
      <div className="panel owner-wa-allowance">
        <h2>Daily sending allowance</h2>
        {d.limits ? <>
          <p className="owner-wa-remaining"><strong>{Math.max(0, d.limits.daily_limit - d.limits.attempts)}</strong> attempts left today</p>
          <p className="owner-muted">{d.limits.attempts} of {d.limits.daily_limit} send attempts used today</p>
          <progress value={Math.min(d.limits.attempts, d.limits.daily_limit)} max={d.limits.daily_limit} aria-label="Daily sending allowance" />
          {d.limits.limited > 0 && (
            <p role="alert">{d.limits.limited} {d.limits.limited === 1 ? "message was" : "messages were"} blocked by a sending limit today.</p>
          )}
        </> : <OwnerEmpty>No sending allowance is available.</OwnerEmpty>}
      </div>
      <div className="owner-wa-metrics">
        <OwnerMetrics items={[
          { label: "Sent today", value: d.today?.sent ?? "—", icon: Send, tone: "blue" },
          { label: "Delivered today", value: d.today?.delivered ?? d.delivered_today, icon: CircleCheck, tone: "green" },
          { label: "Pending", value: d.queued, icon: Clock3, tone: "yellow" },
          { label: "Failed today", value: d.today?.failed ?? "—", icon: CircleAlert, tone: "red" },
        ]} />
        {d.today && d.today.failed > 0 && (
          <p className="owner-signal" role="alert">WhatsApp delivery failures need review in delivery history.</p>
        )}
      </div>
      <div className="stack owner-wa-preferences">{children}</div>
      <section className="panel owner-wa-recipients">
        <div className="owner-section-heading"><h2>Customer consent</h2>
          <span className="owner-muted">{d.recipients.length} authorized</span></div>
        <p className="owner-muted">Revoke access if the customer no longer wants updates for this business.</p>
        {!d.automatic_enrollment && <form className="owner-authorize form-panel" onSubmit={authorize}>
          <label>
            Consented order number
            <input name="order" type="number" required min="1" step="1" inputMode="numeric" />
          </label>
          <button className="button secondary" disabled={a.busy}>Authorize recipient</button>
        </form>}
        {!d.recipients.length ? <OwnerEmpty>No recipients authorized.</OwnerEmpty> :
          <ul className="owner-recipients">{recipients.map(recipient => (
            <li key={recipient.id}>
              <span>Authorized from SO-{recipient.order_number}</span>
              <button type="button" className="text-link" disabled={a.busy}
                aria-label={`Revoke recipient from SO-${recipient.order_number}`} onClick={() => revoke(recipient.id)}>
                Revoke
              </button>
            </li>
          ))}</ul>}
        {recipientPages > 1 && <nav className="owner-recipient-pages" aria-label="Customer consent pages">
          <span>Page {visiblePage + 1} of {recipientPages}</span>
          <button type="button" className="button secondary" disabled={visiblePage === 0}
            onClick={() => setRecipientPage(visiblePage - 1)}>Previous</button>
          <button type="button" className="button secondary" disabled={visiblePage + 1 >= recipientPages}
            onClick={() => setRecipientPage(visiblePage + 1)}>Next</button>
        </nav>}
        <ResultMessage error={a.error} notice={a.notice} />
      </section>
    </section>
  );
}

function NotificationForm({
  settingsKey,
  shop,
  owner,
  orderBusiness,
  d,
  refresh,
}: {
  settingsKey: string;
  shop: string;
  owner: boolean;
  orderBusiness: boolean;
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
            arrival_buffer: orderBusiness ? d.buffer : Number(f.get("buffer")),
            approaching: orderBusiness ? d.approaching : Number(f.get("ahead")),
            significant_delay: orderBusiness ? d.delay : Number(f.get("delay")),
            template_profile: orderBusiness ? d.profile : String(f.get("profile")),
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
                {!orderBusiness && <small>
                  · {!owner && !available ? "Business channel off" : mode}
                </small>}
              </span>
            </label>
          );
        })}
      </fieldset>
      {owner && !orderBusiness ? (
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
const historyStatuses: Record<string, { label: string; tone?: string }> = {
  sandbox: { label: "Sandbox · recorded only", tone: "blue" },
  accepted: { label: "Sent · delivery unconfirmed", tone: "blue" },
  delivered: { label: "Delivered", tone: "green" },
  pending: { label: "Pending", tone: "yellow" },
  retry: { label: "Waiting to retry", tone: "yellow" },
  failed: { label: "Failed", tone: "red" },
  dead_letter: { label: "Delivery needs review", tone: "red" },
  suppressed: { label: "Not sent" },
};
const ownerEventLabels: Record<string, string> = {
  order_created: "Order confirmation",
  stitching_started: "Stitching started",
  order_ready: "Ready for pickup",
  order_completed: "Order collected",
  expected_completion_changed: "Delivery date updated",
  order_delayed: "Order delayed",
};

function DeliveryHistory({ d, owner }: { d: NotificationData; owner: boolean }) {
  const [failures, setFailures] = useState(false);
  const [historyPage, setHistoryPage] = useState(0);
  const rows = failures
    ? d.history.filter((h) =>
        ["failed", "dead_letter", "retry"].includes(h.status),
      )
    : d.history;
  const pages = Math.max(1, Math.ceil(rows.length / 8));
  const current = Math.min(historyPage, pages - 1);
  if (owner) return (
    <section className="panel owner-table-card">
      <div className="owner-section-heading">
        <h2>Delivery history</h2>
        <label className="checkbox"><input type="checkbox" checked={failures}
          onChange={event => {
            setFailures(event.target.checked);
            setHistoryPage(0);
          }} /> Show problems only</label>
      </div>
      {rows.length ? <table className="owner-table" role="table" aria-label="Notification delivery history">
        <thead role="rowgroup"><tr role="row">
          <th scope="col" role="columnheader">Reference</th><th scope="col" role="columnheader">Update</th>
          <th scope="col" role="columnheader">Status</th><th scope="col" role="columnheader">Recorded</th>
          <th scope="col" role="columnheader">Delivered</th>
        </tr></thead>
        <tbody role="rowgroup">{rows.slice(current * 8, (current + 1) * 8).map((h, i) => {
          const status = h.status === "dead_letter" && /unconfirmed/i.test(h.last_error ?? "")
            ? { label: "Delivery unknown", tone: "red" } : historyStatuses[h.status];
          return <tr role="row" key={h.created_at + h.reference + h.channel + i}>
            <td role="cell"><strong>{h.reference}</strong></td>
            <td role="cell">{ownerEventLabels[h.event_type] ?? <span className="owner-event">{h.event_type.replaceAll("_", " ")}</span>}
              <small>{channelNames[h.channel]} · {h.attempts} {h.attempts === 1 ? "attempt" : "attempts"}</small></td>
            <td role="cell"><OwnerStatus tone={status?.tone}>{status?.label ?? h.status.replaceAll("_", " ")}</OwnerStatus></td>
            <td role="cell" data-label="Recorded">{new Date(h.created_at).toLocaleString()}</td>
            <td role="cell" data-label="Delivered">{h.delivered_at ? new Date(h.delivered_at).toLocaleString() : "—"}</td>
          </tr>;
        })}</tbody>
      </table> : <OwnerEmpty>{failures ? "No problems in recent history." : "No notifications recorded yet."}</OwnerEmpty>}
      {pages > 1 && <nav className="owner-pagination" aria-label="Delivery history pages">
        <p>Page {current + 1} of {pages}</p>
        <div className="inline-actions">
          <button className="button secondary" disabled={current === 0}
            onClick={() => setHistoryPage(current - 1)}>Previous</button>
          <button className="button secondary" disabled={current + 1 >= pages}
            onClick={() => setHistoryPage(current + 1)}>Next page</button>
        </div>
      </nav>}
    </section>
  );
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

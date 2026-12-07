"use client";
import Image from "next/image";
import { useState, type FormEvent } from "react";
import { z } from "zod";
import { platform } from "@/lib/platform";
import { currency, toPaise } from "@/lib/orders/model";
import { financeMethods,formatFinanceDay,kindLabel,methodLabel } from "@/lib/finance";
import { ReadState, usePlatformRead } from "../platform/shared";
import { ResultMessage, useOrderAction } from "./use-order-action";

const claim = z.object({
  id: z.uuid(),
  amount: z.number(),
  reference: z.string().nullable(),
});
const dashboard = z.object({
  qr: z.string().nullable(),
  today: z.number(),
  month: z.number(),
  total: z.number(),
  pending: claim.extend({ order_no: z.number(), name: z.string() }).array(),
});
const history = z.object({
  qr: z.string().nullable(),
  balance: z.number(),
  received: z.number(),
  advance: z.number(),
  adjustments: z.array(z.object({
    id:z.uuid(),kind:z.enum(["receipt","refund","receipt_reversal"]),amount:z.number(),day:z.iso.date(),method:z.enum(financeMethods),
  })).default([]),
  history: claim
    .extend({
      status: z.enum(["confirmed", "pending", "rejected"]),
      at: z.string(),
      verified_at: z.string().nullable(),
      verifier: z.string().nullable(),
    })
    .array(),
});
function Qr({ data }: { data: string }) {
  return (
    <Image
      unoptimized
      src={"data:image/png;base64," + data}
      width={280}
      height={280}
      style={{ objectFit: "contain", maxWidth: "100%", background: "white" }}
      alt="Business UPI payment QR code"
    />
  );
}
async function encodeQr(file: File) {
  if (
    !["image/jpeg", "image/png", "image/webp"].includes(file.type) ||
    file.size > 5 * 1024 * 1024
  )
    throw new Error("Choose a PNG, JPEG or WebP image under 5 MiB.");
  const image = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 1024 / Math.max(image.width, image.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Image processing unavailable.");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const data = canvas.toDataURL("image/png").split(",")[1];
    if (data.length > 699052)
      throw new Error("Crop the image to the QR and its white border.");
    return data;
  } finally {
    image.close();
  }
}

export function PaymentSettings({ shop }: { shop: string }) {
  const r = usePlatformRead("upi_dashboard", { shop }, dashboard),
    a = useOrderAction();
  const [file, choose] = useState<File | null>(null);
  if (!r.data || r.error) return <ReadState {...r} retry={r.refresh} />;
  const d = r.data;
  return (
    <div className="owner-settings-grid owner-payment-settings">
      <section className="panel form-panel">
        <h2>UPI payment QR</h2>
        {d.qr && <Qr data={d.qr} />}
        <label>
          Business UPI QR image
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp"
            onChange={(e) => choose(e.target.files?.[0] ?? null)}
          />
        </label>
        <button
          className="button secondary"
          disabled={a.busy || !file}
          onClick={() =>
            file &&
            a.run(
              "qr",
              async () => {
                await platform("save_upi_qr", {
                  shop,
                  image_data: await encodeQr(file),
                });
                r.refresh();
              },
              "Payment QR saved.",
            )
          }
        >
          Save QR
        </button>
      </section>
      <section className="panel owner-report-details">
        <h2>Net order collections</h2>
        <p>Recorded advances and confirmed payments after refunds and reversals.</p>
        <dl>
          <div><dt>Today</dt><dd>{currency(d.today)}</dd></div>
          <div><dt>This month</dt><dd>{currency(d.month)}</dd></div>
          <div><dt>All time</dt><dd>{currency(d.total)}</dd></div>
        </dl>
      </section>
      <section className="panel form-panel owner-payment-claims">
        <h2>Awaiting owner verification</h2>
        {!d.pending.length && <p>No payments awaiting verification.</p>}
        {d.pending.map((p) => (
          <article key={p.id} className="panel">
            <strong>
              SO-{p.order_no} · {p.name} · {currency(p.amount)}
            </strong>
            <p>UPI reference: {p.reference || "Not provided"}</p>
            <p>
              Check your UPI or bank statement and match this credit before
              confirming.
            </p>
            <div className="inline-actions">
              {[true, false].map((approve) => (
                <button
                  key={String(approve)}
                  disabled={a.busy}
                  className="button secondary"
                  onClick={() =>
                    a.run(
                      [p.id, approve],
                      async () => {
                        await platform("review_upi_payment", {
                          shop,
                          payment: p.id,
                          approve,
                        });
                        r.refresh();
                      },
                      approve ? "Payment confirmed." : "Payment rejected.",
                    )
                  }
                >
                  {approve ? "Confirm bank credit" : "Reject"}
                </button>
              ))}
            </div>
          </article>
        ))}
      </section>
      <div className="owner-detail-feedback">
        <ResultMessage {...a} />
      </div>
    </div>
  );
}

export function OrderPayment({
  ticket,
  owner,
}: {
  ticket: string;
  owner: boolean;
}) {
  const r = usePlatformRead(
      "order_payments",
      { ticket, owner_view: owner },
      history,
    ),
    a = useOrderAction();
  if (!r.data || r.error) return <ReadState {...r} retry={r.refresh} />;
  const d = r.data;
  function report(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const amount = String(data.get("amount")),
      ref = String(data.get("reference") || "").trim();
    void a.run(
      [ticket, amount, ref],
      async (key) => {
        await platform("report_upi_payment", {
          ticket,
          request_key: key,
          amount_paise: toPaise(amount),
          txn_ref: ref || null,
        });
        r.refresh();
      },
      "Awaiting Owner Verification",
    );
  }
  return (
    <section className="panel form-panel">
      <h2>Order payment</h2>
      <strong>Remaining balance · {currency(d.balance)}</strong>
      <p>Net amount received · {currency(d.received)}</p>
      {!owner &&
        d.balance > 0 &&
        (d.qr ? (
          <>
            <Qr data={d.qr} />
            <p>
              Scan with Google Pay, PhonePe, Paytm or another UPI app. Check the
              payee and enter the amount yourself. The static QR may not set the
              amount.
            </p>
            {!d.history.some((p) => p.status === "pending") && (
              <form className="form-panel" onSubmit={report}>
                <label>
                  Amount you paid (₹)
                  <input
                    name="amount"
                    type="number"
                    inputMode="decimal"
                    required
                    min="0.01"
                    max={d.balance / 100}
                    step="0.01"
                    defaultValue={(d.balance / 100).toFixed(2)}
                  />
                </label>
                <label>
                  UPI transaction reference (optional)
                  <input name="reference" maxLength={80} />
                </label>
                <button className="button primary" disabled={a.busy}>
                  I&apos;ve Paid
                </button>
              </form>
            )}
          </>
        ) : (
          <p>The business has not uploaded a payment QR.</p>
        ))}
      <ResultMessage {...a} />
      <h3>Qevanta payment history</h3>
      {d.advance > 0 && (
        <p>Advance recorded at order creation · {currency(d.advance)}</p>
      )}
      {!d.advance && !d.history.length && !d.adjustments.length && <p>No payments recorded.</p>}
      {d.adjustments.map(row=><article key={row.id}>
        <strong>{currency(row.kind==="receipt" ? row.amount : -row.amount)} · {kindLabel[row.kind]}</strong>
        <p>{formatFinanceDay(row.day)} · {methodLabel[row.method]}</p>
      </article>)}
      {d.history.map((p) => (
        <article key={p.id}>
          <strong>
            {currency(p.amount)} ·{" "}
            {p.status === "pending"
              ? "Awaiting Owner Verification"
              : p.status === "confirmed"
                ? "Confirmed"
                : "Rejected"}
          </strong>
          <p>
            {new Date(p.at).toLocaleString()}
            {p.reference && " · " + p.reference}
          </p>
          {p.verified_at && (
            <small>
              Reviewed {new Date(p.verified_at).toLocaleString()}
              {p.verifier && " · " + p.verifier}
            </small>
          )}
        </article>
      ))}
    </section>
  );
}

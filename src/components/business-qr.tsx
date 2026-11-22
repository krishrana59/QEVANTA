"use client";
import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import Link from "next/link";
import { businessHref, catalog } from "@/lib/catalog";
import type { Business } from "@/lib/types";
export function BusinessQr({ business }: { business: Business }) {
  return (
    <PrintableQr
      name={business.name}
      href={businessHref(business)}
      demo
      local={!catalog.find(business.id)}
    />
  );
}
export function PrintableQr({
  name,
  href,
  demo = false,
  local = false,
}: {
  name: string;
  href: string;
  demo?: boolean;
  local?: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    let mounted = true;
    QRCode.toCanvas(el, new URL(href, location.origin).href, {
      width: 640,
      margin: 4,
    })
      .then(() => {
        if (mounted) setReady(true);
      })
      .catch(() => {
        if (mounted) setFailed(true);
      });
    return () => {
      mounted = false;
    };
  }, [href]);
  function download() {
    if (!canvas.current) return;
    const link = document.createElement("a");
    link.download = "QueueLess-" + name + ".png";
    link.href = canvas.current.toDataURL("image/png");
    link.click();
  }
  function print() {
    if (!canvas.current) return;
    const frame = document.createElement("iframe");
    frame.className = "qr-print-frame";
    frame.title = "Printable queue code";
    document.body.append(frame);
    const doc = frame.contentDocument;
    const win = frame.contentWindow;
    if (!doc || !win) {
      frame.remove();
      return;
    }
    const title = doc.createElement("h1");
    title.textContent = name;
    doc.title = name + " · QueueLess";
    const img = doc.createElement("img");
    img.width = 320;
    img.height = 320;
    img.alt = "Queue QR code";
    const address = doc.createElement("p");
    address.textContent = new URL(href, location.origin).href;
    doc.body.append(title, img, address);
    win.addEventListener("afterprint", () => frame.remove(), { once: true });
    img.onload = () => {
      win.focus();
      win.print();
    };
    img.src = canvas.current.toDataURL("image/png");
  }
  return (
    <section className="panel qr-panel">
      <h2>Business QR code</h2>
      <p>
        {demo
          ? "Scan to open this demo listing."
          : "Scan or open the link from home to join this business’s queue."}
      </p>
      {failed ? (
        <p role="alert">QR preview unavailable.</p>
      ) : (
        <canvas
          style={{ width: 180, height: 180 }}
          aria-label={"QR code for " + name}
          ref={canvas}
        />
      )}
      <div className="inline-actions">
        <button
          type="button"
          className="button secondary"
          disabled={!ready}
          onClick={download}
        >
          Download PNG
        </button>
        <button
          type="button"
          className="button secondary"
          disabled={!ready}
          onClick={print}
        >
          Print QR code
        </button>
      </div>
      <Link className="text-link" href={href}>
        Open business page
      </Link>
      {local && (
        <small>This local listing is available in this browser only.</small>
      )}
    </section>
  );
}

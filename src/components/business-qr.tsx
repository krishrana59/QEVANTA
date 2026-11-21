"use client";
import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import Link from "next/link";
import { businessHref, catalog } from "@/lib/catalog";
import type { Business } from "@/lib/types";
export function BusinessQr({ business }: { business: Business }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    let mounted = true;
    QRCode.toCanvas(el, new URL(businessHref(business), location.origin).href, {
      width: 180,
      margin: 4,
    }).catch(() => {
      if (mounted) setFailed(true);
    });
    return () => {
      mounted = false;
    };
  }, [business]);
  return (
    <section className="panel qr-panel">
      <h2>Business QR code</h2>
      <p>
        Scan to open the service listing. Joining requires a separate demo
        action.
      </p>
      {failed ? (
        <p role="alert">QR preview unavailable.</p>
      ) : (
        <canvas aria-label={"QR code for " + business.name} ref={canvas} />
      )}
      <Link className="text-link" href={businessHref(business)}>
        Open business page
      </Link>
      {!catalog.find(business.id) && (
        <small>This local listing is available in this browser only.</small>
      )}
    </section>
  );
}

"use client";
import { useEffect, useState } from "react";
import { normalizeCrmPhone } from "@/lib/crm";

export function useCustomerLookupPhone(value: string) {
  const phone = normalizeCrmPhone(value);
  const [ready, setReady] = useState<string | null>(phone);
  useEffect(() => {
    const timer = window.setTimeout(() => setReady(phone), 220);
    return () => window.clearTimeout(timer);
  }, [phone]);
  return ready === phone ? phone : null;
}

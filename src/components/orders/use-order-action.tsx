"use client";
import { useRef, useState } from "react";
// A transport timeout leaves the last outcome unknown. Keep the request key
// for the identical intent until the server acknowledges it.
export function useOrderAction() {
  const pending = useRef(false),
    intent = useRef<{ key: string; input: string } | null>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  async function run(
    input: unknown,
    operation: (key: string) => Promise<void>,
    success: string,
  ) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const serialized = JSON.stringify(input);
      if (intent.current?.input !== serialized)
        intent.current = { key: crypto.randomUUID(), input: serialized };
      await operation(intent.current.key);
      intent.current = null;
      setNotice(success);
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Could not confirm the change. Please retry.",
      );
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return { run, busy, error, notice, setError };
}
export function ResultMessage({
  error,
  notice,
}: {
  error: string;
  notice: string;
}) {
  return error ? (
    <p role="alert" className="error-message">
      {error}
    </p>
  ) : notice ? (
    <p role="status" className="confirmation">
      {notice}
    </p>
  ) : null;
}

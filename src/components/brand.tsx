import Link from "next/link";
export function Brand() {
  return (
    <Link href="/" className="brand" aria-label="QueueLess home">
      <span className="brand-icon" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      QueueLess<span className="brand-period">.</span>
    </Link>
  );
}

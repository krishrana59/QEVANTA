import Link from "next/link";
export function Brand() {
  return (
    <Link href="/" className="brand" aria-label="Qevanta home">
      <span className="brand-icon" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      Qevanta<span className="brand-period">.</span>
    </Link>
  );
}

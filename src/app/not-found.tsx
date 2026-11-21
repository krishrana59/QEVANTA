import Link from "next/link";
export default function NotFound() {
  return (
    <div className="container page">
      <h1>Page not found</h1>
      <p>This page or sample business is unavailable.</p>
      <Link className="button primary" href="/discover/">
        Explore businesses
      </Link>
    </div>
  );
}

"use client";
import { useState } from "react";
import { useSearchParams, useRouter, usePathname } from "next/navigation";
import { Search, MapPin, SlidersHorizontal, Bookmark } from "lucide-react";
import { categories } from "@/lib/types";
import { allBusinesses, useDemo } from "@/lib/demo-store";
import { BusinessCard } from "./business-card";
import { EmptyState, DemoNote } from "./ui";
export function Discovery() {
  const state = useDemo(),
    params = useSearchParams(),
    router = useRouter(),
    path = usePathname();
  const category = params.get("category") || "";
  const [query, setQuery] = useState("");
  const [saved, setSaved] = useState(false);
  const [module, setModule] = useState("");
  function changeCategory(value: string) {
    router.replace(
      path + (value ? "?category=" + encodeURIComponent(value) : ""),
      { scroll: false },
    );
  }
  const results = allBusinesses(state).filter(
    (b) =>
      (!category || b.category === category) &&
      (!saved || state.saved.includes(b.id)) &&
      (!module || b.modules.some((m) => m === module)) &&
      [b.name, b.category, b.area, ...b.services.map((s) => s.name)]
        .join(" ")
        .toLowerCase()
        .includes(query.toLowerCase().trim()),
  );
  return (
    <div className="container page">
      <span className="eyebrow">
        <MapPin size={15} />
        BENGALURU, INDIA
      </span>
      <h1>Discover businesses</h1>
      <p className="lead">
        Find a service, explore a neighborhood, or check a sample wait time.
      </p>
      <div className="filters">
        <label className="search-field">
          <Search size={19} />
          <input
            aria-label="Search businesses"
            placeholder="Search names, services, or areas"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <label className="select-label">
          <SlidersHorizontal size={16} />
          <select
            aria-label="Category"
            value={category}
            onChange={(e) => changeCategory(e.target.value)}
          >
            <option value="">All categories</option>
            {categories.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
        <select
          aria-label="Service module"
          value={module}
          onChange={(e) => setModule(e.target.value)}
        >
          <option value="">All services</option>
          <option value="queue">Queue enabled</option>
          <option value="orders">Order tracking</option>
        </select>
        <button
          className={"button secondary " + (saved ? "selected" : "")}
          aria-pressed={saved}
          onClick={() => setSaved(!saved)}
        >
          <Bookmark size={16} />
          Saved
        </button>
      </div>
      <div className="result-line" aria-live="polite">
        {results.length} {results.length === 1 ? "business" : "businesses"}
        {category ? " · " + category : ""}
      </div>
      {results.length ? (
        <div className="cards">
          {results.map((b) => (
            <BusinessCard key={b.id} business={b} />
          ))}
        </div>
      ) : (
        <EmptyState title="No matching businesses">
          <p>Try another search or clear your filters.</p>
          <button
            className="button secondary"
            onClick={() => {
              setQuery("");
              setModule("");
              setSaved(false);
              changeCategory("");
            }}
          >
            Clear filters
          </button>
        </EmptyState>
      )}
      <DemoNote>
        Listings, ratings, and wait estimates are sample data.
      </DemoNote>
    </div>
  );
}

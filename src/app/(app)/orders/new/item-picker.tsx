"use client";

import { useDeferredValue, useMemo, useState, type RefObject } from "react";
import { Plus, Search, X } from "lucide-react";

import { formatCurrency } from "@/lib/money";
import { formatQuantity, unitLabel } from "@/lib/units";
import { cn } from "@/lib/utils";

export interface ServiceOption {
  id: string;
  name: string;
  code: string;
  unit: string;
  basePrice: number;
  turnaroundHours: number;
}

export interface GarmentTypeOption {
  id: string;
  name: string;
  code: string;
  category: string;
}

/** One sellable thing: a garment type done with a service, at its rate. */
export interface CatalogueItem {
  key: string;
  serviceId: string;
  serviceName: string;
  garmentTypeId: string;
  garmentName: string;
  unit: string;
  rate: number;
}

export const itemKey = (serviceId: string, garmentTypeId: string) => `${serviceId}:${garmentTypeId}`;

const ROWS = 48;

const categoryLabel = (value: string) =>
  value.charAt(0).toUpperCase() + value.slice(1).toLowerCase().replace(/_/g, " ");

/**
 * The catalogue at the counter: type a few letters or tap a chip, then tap an
 * item to add it. The list scrolls inside its own box, so the search field and
 * the order stay where they are however many items are added.
 */
export function ItemPicker({
  services,
  garmentTypes,
  rates,
  frequent,
  quantities,
  onAdd,
  searchRef,
}: {
  services: ServiceOption[];
  garmentTypes: GarmentTypeOption[];
  /** Rate per itemKey, where it differs from the service's base price. */
  rates: Record<string, number>;
  /** itemKeys in order of how often this firm sells them. */
  frequent: string[];
  /** Quantity already in the order, per itemKey. */
  quantities: Map<string, number>;
  onAdd: (item: CatalogueItem) => void;
  searchRef: RefObject<HTMLInputElement | null>;
}) {
  const [query, setQuery] = useState("");
  const [serviceId, setServiceId] = useState("all");
  const [category, setCategory] = useState("all");
  const deferredQuery = useDeferredValue(query);

  const categories = useMemo(() => [...new Set(garmentTypes.map((type) => type.category))].sort(), [garmentTypes]);

  const catalogue = useMemo(() => {
    const rank = new Map(frequent.map((key, index) => [key, index]));
    return services
      .flatMap((service) =>
        garmentTypes.map((type) => {
          const key = itemKey(service.id, type.id);
          return {
            key,
            serviceId: service.id,
            serviceName: service.name,
            garmentTypeId: type.id,
            garmentName: type.name,
            unit: service.unit,
            rate: rates[key] ?? service.basePrice,
            category: type.category,
            rank: rank.get(key) ?? Infinity,
            haystack: `${type.name} ${service.name} ${type.category} ${type.code} ${service.code}`.toLowerCase(),
          };
        }),
      )
      .sort((a, b) =>
        a.rank !== b.rank
          ? a.rank - b.rank
          : a.garmentName.localeCompare(b.garmentName) || a.serviceName.localeCompare(b.serviceName),
      );
  }, [services, garmentTypes, rates, frequent]);

  const found = useMemo(() => {
    const words = deferredQuery.toLowerCase().split(/\s+/).filter(Boolean);
    const rows = catalogue.filter(
      (item) =>
        (serviceId === "all" || item.serviceId === serviceId) &&
        (category === "all" || item.category === category) &&
        words.every((word) => item.haystack.includes(word)),
    );
    // "shirt" should offer Shirt before T-Shirt or Sweatshirt.
    if (words.length === 0) return rows;
    const starts = (item: { garmentName: string }) => (item.garmentName.toLowerCase().startsWith(words[0]) ? 0 : 1);
    return [...rows].sort((a, b) => starts(a) - starts(b));
  }, [catalogue, deferredQuery, serviceId, category]);

  const shown = found.slice(0, ROWS);

  return (
    <div className="space-y-2">
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <input
          ref={searchRef}
          type="text"
          role="searchbox"
          aria-label="Search items"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              if (query.trim() && found[0]) {
                onAdd(found[0]);
                event.currentTarget.select();
              }
            } else if (event.key === "Escape" && query) {
              event.preventDefault();
              setQuery("");
            }
          }}
          placeholder="Search items — e.g. shirt dry"
          autoComplete="off"
          className="h-10 w-full rounded-xl border border-input bg-card pl-9 pr-9 text-base shadow-sm focus:outline-none focus:ring-2 focus:ring-ring sm:text-sm"
        />
        {query ? (
          <button
            type="button"
            aria-label="Clear search"
            className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-foreground"
            onClick={() => {
              setQuery("");
              searchRef.current?.focus();
            }}
          >
            <X className="size-4" />
          </button>
        ) : null}
      </div>

      <Chips
        label="Service"
        value={serviceId}
        onChange={setServiceId}
        options={[{ value: "all", label: "All services" }, ...services.map((s) => ({ value: s.id, label: s.name }))]}
      />
      {categories.length > 1 ? (
        <Chips
          label="Category"
          value={category}
          onChange={setCategory}
          options={[{ value: "all", label: "All categories" }, ...categories.map((c) => ({ value: c, label: categoryLabel(c) }))]}
        />
      ) : null}

      <div
        className="max-h-[38vh] overflow-y-auto overscroll-contain rounded-xl border border-border lg:max-h-80"
        aria-label="Items"
        role="group"
      >
        <div className="grid grid-cols-1 gap-px bg-border sm:grid-cols-2 xl:grid-cols-3">
          {shown.map((item) => {
            const inOrder = quantities.get(item.key);
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => onAdd(item)}
                aria-label={`Add ${item.garmentName} ${item.serviceName}`}
                className={cn(
                  "flex min-h-11 items-center gap-2 bg-card px-3 py-1.5 text-left text-sm transition hover:bg-accent focus-visible:relative focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  inOrder && "bg-primary/5",
                )}
              >
                <span className="min-w-0 flex-1 leading-tight">
                  <span className="block truncate font-medium">{item.garmentName}</span>
                  <span className="block truncate text-xs text-muted-foreground">{item.serviceName}</span>
                </span>
                <span className="shrink-0 text-right leading-tight">
                  <span className="numeric block">{formatCurrency(item.rate)}</span>
                  <span className="block text-xs text-muted-foreground">per {unitLabel(item.unit)}</span>
                </span>
                {inOrder ? (
                  <span className="numeric grid h-6 min-w-6 shrink-0 place-items-center rounded-full bg-primary px-1.5 text-xs font-semibold text-primary-foreground">
                    {formatQuantity(inOrder)}
                  </span>
                ) : (
                  <Plus className="size-4 shrink-0 text-primary" />
                )}
              </button>
            );
          })}
        </div>
        {shown.length === 0 ? (
          <p role="status" className="p-6 text-center text-sm text-muted-foreground">
            No items match{query.trim() ? ` “${query.trim()}”` : " these filters"}.
          </p>
        ) : null}
        {found.length > shown.length ? (
          <p className="border-t border-border bg-card p-2 text-center text-xs text-muted-foreground">
            Showing {shown.length} of {found.length} — search or pick a service to narrow it down
          </p>
        ) : null}
      </div>
    </div>
  );
}

/** A single scrolling row of filters: never wraps, so it never pushes the list down. */
function Chips({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
}) {
  return (
    <div role="group" aria-label={`${label} filter`} className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
          className={cn(
            "shrink-0 rounded-full border px-3 py-1 text-xs font-medium transition",
            value === option.value
              ? "border-primary bg-primary text-primary-foreground"
              : "border-border bg-card hover:bg-accent",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

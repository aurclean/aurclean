import Link from "next/link";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export const CATALOGUE_PAGE_SIZE = 50;

/** Filters by name and slices to one page. */
export function pageByName<T>(rows: T[], name: (row: T) => string, q = "", page = "1") {
  const needle = q.trim().toLowerCase();
  const matched = needle ? rows.filter((row) => name(row).toLowerCase().includes(needle)) : rows;
  const pages = Math.max(1, Math.ceil(matched.length / CATALOGUE_PAGE_SIZE));
  const current = Math.min(pages, Math.max(1, Number(page) || 1));
  const start = (current - 1) * CATALOGUE_PAGE_SIZE;
  return { rows: matched.slice(start, start + CATALOGUE_PAGE_SIZE), total: matched.length, current, pages };
}

/** Plain GET search and pager, so a long rate list stays light. */
export function CatalogueFilter({
  q = "",
  current,
  pages,
  total,
  params = {},
}: {
  q?: string;
  current: number;
  pages: number;
  total: number;
  /** Query values to keep across searches and page changes. */
  params?: Record<string, string>;
}) {
  const href = (page: number) => `?${new URLSearchParams({ ...params, q, page: String(page) })}`;

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 p-3">
      <form className="flex gap-2">
        {Object.entries(params).map(([key, value]) => (
          <input key={key} type="hidden" name={key} value={value} />
        ))}
        <Input name="q" defaultValue={q} placeholder="Search garments" className="h-8 w-48 text-xs" />
        <Button type="submit" variant="outline" size="sm">
          Search
        </Button>
      </form>
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span>
          {total} garments · page {current} of {pages}
        </span>
        {current > 1 ? <Link href={href(current - 1)}>Previous</Link> : null}
        {current < pages ? <Link href={href(current + 1)}>Next</Link> : null}
      </div>
    </div>
  );
}

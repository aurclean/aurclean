"use client";

import * as React from "react";
import { Check, ChevronDown, Loader2, Search } from "lucide-react";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

/**
 * The app's one dropdown. Same parts as before (Select / SelectTrigger /
 * SelectValue / SelectContent / SelectItem), with a search box built in:
 *
 *  - lists of SEARCH_THRESHOLD options or more get one automatically;
 *  - `searchable` on SelectContent forces it on for shorter lists of records
 *    (branches, staff, orders...) or off;
 *  - short fixed choices such as Low / Medium / High stay a plain list, where
 *    typing a letter still jumps to the option.
 *
 * Search matches every word typed, in any order, against the visible text and
 * the item's `keywords` (codes, phone numbers). Arrow keys, Home/End, Enter
 * and Escape work throughout.
 */
const SEARCH_THRESHOLD = 5;
/** Rows drawn at once; typing narrows a longer list. */
const MAX_ROWS = 100;

interface Option {
  value: string;
  node: React.ReactNode;
  text: string;
  haystack: string;
  disabled?: boolean;
  className?: string;
  group?: string;
}

interface SelectContextValue {
  value: string;
  options: Option[];
  open: boolean;
  setOpen: (open: boolean) => void;
  choose: (value: string) => void;
  disabled?: boolean;
  listId: string;
}

const SelectContext = React.createContext<SelectContextValue | null>(null);

function useSelect(part: string) {
  const context = React.useContext(SelectContext);
  if (!context) throw new Error(`${part} must be used inside <Select>`);
  return context;
}

function textOf(node: React.ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) return textOf(node.props.children);
  return "";
}

/** Reads the options out of the JSX, so the closed trigger can show the chosen label. */
function collect(children: React.ReactNode, group: string | undefined, into: Option[]) {
  let currentGroup = group;
  React.Children.forEach(children, (child) => {
    if (!React.isValidElement(child)) return;
    if (child.type === SelectItem) {
      const props = child.props as SelectItemProps;
      const text = textOf(props.children).replace(/\s+/g, " ").trim();
      into.push({
        value: props.value,
        node: props.children,
        text,
        haystack: `${text} ${props.keywords ?? ""}`.toLowerCase(),
        disabled: props.disabled,
        className: props.className,
        group: currentGroup,
      });
    } else if (child.type === SelectLabel) {
      currentGroup = textOf((child.props as { children?: React.ReactNode }).children);
    } else {
      collect((child.props as { children?: React.ReactNode }).children, currentGroup, into);
    }
  });
}

interface SelectProps {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  disabled?: boolean;
  children?: React.ReactNode;
}

function Select({ value, defaultValue, onValueChange, disabled, children }: SelectProps) {
  const [inner, setInner] = React.useState(defaultValue ?? "");
  const [open, setOpen] = React.useState(false);
  const listId = React.useId();
  const current = value ?? inner;

  const options: Option[] = [];
  collect(children, undefined, options);

  const choose = (next: string) => {
    setOpen(false);
    if (next === current) return;
    if (value === undefined) setInner(next);
    onValueChange?.(next);
  };

  return (
    <SelectContext.Provider value={{ value: current, options, open, setOpen, choose, disabled, listId }}>
      <Popover modal open={open} onOpenChange={(next) => !disabled && setOpen(next)}>
        {children}
      </Popover>
    </SelectContext.Provider>
  );
}

const triggerClass =
  "flex h-9 w-full items-center justify-between gap-2 whitespace-nowrap rounded-xl border border-input bg-card px-3 py-2 text-left text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-ring disabled:cursor-not-allowed disabled:opacity-50 [&>span]:min-w-0 [&>span]:truncate";

const SelectTrigger = React.forwardRef<HTMLButtonElement, React.ComponentPropsWithoutRef<"button">>(
  ({ className, children, onKeyDown, ...props }, ref) => {
    const { open, setOpen, disabled, listId } = useSelect("SelectTrigger");
    return (
      <PopoverTrigger asChild>
        <button
          ref={ref}
          type="button"
          role="combobox"
          aria-expanded={open}
          aria-haspopup="listbox"
          aria-controls={open ? listId : undefined}
          disabled={disabled}
          className={cn(triggerClass, className)}
          onKeyDown={(event) => {
            onKeyDown?.(event);
            if (!open && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
              event.preventDefault();
              setOpen(true);
            }
          }}
          {...props}
        >
          {children}
          <ChevronDown className="size-4 shrink-0 opacity-50" />
        </button>
      </PopoverTrigger>
    );
  },
);
SelectTrigger.displayName = "SelectTrigger";

function SelectValue({ placeholder, children }: { placeholder?: React.ReactNode; children?: React.ReactNode }) {
  const { value, options } = useSelect("SelectValue");
  const chosen = options.find((option) => option.value === value);
  if (children) return <span>{children}</span>;
  return chosen ? (
    <span>{chosen.node}</span>
  ) : (
    <span className="text-muted-foreground">{placeholder ?? "Select…"}</span>
  );
}

interface SelectContentProps {
  children?: React.ReactNode;
  className?: string;
  searchable?: boolean;
  searchPlaceholder?: string;
  /** Kept for call sites written against the previous component. */
  position?: string;
  align?: "start" | "center" | "end";
}

function SelectContent({ className, searchable, searchPlaceholder, align = "start" }: SelectContentProps) {
  const { value, options, open, choose, listId } = useSelect("SelectContent");
  if (!open) return null;
  return (
    <PopoverContent
      align={align}
      onOpenAutoFocus={(event) => event.preventDefault()}
      className={cn("w-auto min-w-[var(--radix-popover-trigger-width)] max-w-[calc(100vw-1.5rem)] p-0", className)}
    >
      <OptionList
        id={listId}
        options={options}
        value={value}
        onChoose={choose}
        searchable={searchable ?? options.length >= SEARCH_THRESHOLD}
        searchPlaceholder={searchPlaceholder}
      />
    </PopoverContent>
  );
}

function matches(option: Option, words: string[]) {
  return words.every((word) => option.haystack.includes(word));
}

function OptionList({
  id,
  options,
  value,
  onChoose,
  searchable,
  searchPlaceholder = "Search…",
  query: controlledQuery,
  onQueryChange,
  loading,
  hint,
}: {
  id: string;
  options: Option[];
  value: string;
  onChoose: (value: string) => void;
  searchable: boolean;
  searchPlaceholder?: string;
  /** When set, the caller searches on the server and `options` are its results. */
  query?: string;
  onQueryChange?: (query: string) => void;
  loading?: boolean;
  hint?: string;
}) {
  const [localQuery, setLocalQuery] = React.useState("");
  const query = controlledQuery ?? localQuery;
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const found = onQueryChange || words.length === 0 ? options : options.filter((option) => matches(option, words));
  const rows = found.slice(0, MAX_ROWS);

  const [active, setActive] = React.useState(() => Math.max(0, options.findIndex((option) => option.value === value)));
  const listRef = React.useRef<HTMLDivElement>(null);
  const focusRef = React.useRef<HTMLElement | null>(null);
  const typed = React.useRef({ text: "", at: 0 });
  const index = Math.min(active, rows.length - 1);

  React.useEffect(() => {
    focusRef.current?.focus({ preventScroll: true });
  }, []);

  React.useEffect(() => {
    listRef.current?.querySelector(`[data-index="${index}"]`)?.scrollIntoView({ block: "nearest" });
  }, [index]);

  const move = (from: number, step: number) => {
    for (let next = from; next >= 0 && next < rows.length; next += step) {
      if (!rows[next].disabled) return setActive(next);
    }
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "ArrowDown") move(index + 1, 1);
    else if (event.key === "ArrowUp") move(index - 1, -1);
    else if (event.key === "Home" && !searchable) move(0, 1);
    else if (event.key === "End" && !searchable) move(rows.length - 1, -1);
    else if (event.key === "Enter") {
      const row = rows[index];
      if (row && !row.disabled) onChoose(row.value);
    } else if (!searchable && event.key.length === 1 && !event.ctrlKey && !event.metaKey) {
      const now = Date.now();
      typed.current = { text: (now - typed.current.at < 700 ? typed.current.text : "") + event.key.toLowerCase(), at: now };
      const hit = rows.findIndex((row) => !row.disabled && row.text.toLowerCase().startsWith(typed.current.text));
      if (hit >= 0) setActive(hit);
    } else return;
    event.preventDefault();
    event.stopPropagation();
  };

  const activeId = rows[index] ? `${id}-${index}` : undefined;

  return (
    <div onKeyDown={onKeyDown}>
      {searchable ? (
        <div className="flex items-center gap-2 border-b border-border px-3">
          <Search className="size-4 shrink-0 text-muted-foreground" />
          <input
            ref={(element) => {
              focusRef.current = element;
            }}
            type="text"
            role="searchbox"
            aria-label={searchPlaceholder.replace("…", "")}
            aria-controls={id}
            aria-activedescendant={activeId}
            value={query}
            placeholder={searchPlaceholder}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => {
              setActive(0);
              if (onQueryChange) onQueryChange(event.target.value);
              else setLocalQuery(event.target.value);
            }}
            // 16px on phones stops iOS zooming the page when the box is focused.
            className="h-10 w-full bg-transparent text-base outline-none placeholder:text-muted-foreground sm:text-sm"
          />
          {loading ? <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground" /> : null}
        </div>
      ) : null}

      <div
        ref={(element) => {
          listRef.current = element;
          if (!searchable) focusRef.current = element;
        }}
        id={id}
        role="listbox"
        tabIndex={-1}
        aria-activedescendant={searchable ? undefined : activeId}
        className="max-h-[min(18rem,45vh)] overflow-y-auto overscroll-contain p-1 outline-none"
      >
        {rows.map((option, position) => (
          <React.Fragment key={option.value}>
            {option.group && option.group !== rows[position - 1]?.group ? (
              <div className="px-2 py-1.5 text-xs font-semibold text-muted-foreground">{option.group}</div>
            ) : null}
            <div
              id={`${id}-${position}`}
              data-index={position}
              role="option"
              aria-selected={option.value === value}
              aria-disabled={option.disabled || undefined}
              onMouseMove={() => !option.disabled && position !== index && setActive(position)}
              onClick={() => !option.disabled && onChoose(option.value)}
              className={cn(
                "relative flex w-full cursor-pointer select-none items-center rounded-sm py-2 pl-8 pr-2 text-sm sm:py-1.5",
                position === index && "bg-accent text-accent-foreground",
                option.disabled && "pointer-events-none opacity-50",
                option.className,
              )}
            >
              {option.value === value ? <Check className="absolute left-2 size-4" /> : null}
              <span className="min-w-0">{option.node}</span>
            </div>
          </React.Fragment>
        ))}
        {rows.length === 0 ? (
          <p role="status" className="px-3 py-4 text-center text-sm text-muted-foreground">
            {loading ? "Searching…" : query.trim() ? `No results for “${query.trim()}”` : (hint ?? "Nothing to choose from")}
          </p>
        ) : null}
        {found.length > rows.length ? (
          <p className="px-3 py-2 text-center text-xs text-muted-foreground">
            Showing {rows.length} of {found.length} — keep typing to narrow it down
          </p>
        ) : null}
      </div>
    </div>
  );
}

interface SelectItemProps {
  value: string;
  children?: React.ReactNode;
  /** Extra text to search by that isn't shown: a phone number, a code. */
  keywords?: string;
  disabled?: boolean;
  className?: string;
}

/** Declares an option. Select reads its props; the list above draws it. */
function SelectItem(_props: SelectItemProps) {
  return null;
}

function SelectGroup({ children }: { children?: React.ReactNode }) {
  return <>{children}</>;
}

function SelectLabel(_props: { children?: React.ReactNode; className?: string }) {
  return null;
}

export interface RemoteOption {
  value: string;
  label: string;
  description?: string;
}

/**
 * A dropdown over a list too long to load (orders, customers): shows the most
 * relevant few when opened and searches on the server while typing.
 */
export function RemoteSelect({
  value,
  selected,
  onSelect,
  search,
  placeholder = "Select…",
  searchPlaceholder = "Search…",
  disabled,
  className,
  "aria-label": ariaLabel,
}: {
  value: string;
  /** The chosen option, which may not be among the current results. */
  selected: RemoteOption | null;
  onSelect: (option: RemoteOption) => void;
  search: (query: string) => Promise<RemoteOption[]>;
  placeholder?: string;
  searchPlaceholder?: string;
  disabled?: boolean;
  className?: string;
  "aria-label"?: string;
}) {
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [results, setResults] = React.useState<RemoteOption[]>([]);
  const [loading, setLoading] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  const listId = React.useId();
  const searchRef = React.useRef(search);
  searchRef.current = search;

  React.useEffect(() => {
    if (!open) return;
    let stale = false;
    setLoading(true);
    const timer = setTimeout(
      () => {
        searchRef.current(query.trim()).then(
          (rows) => {
            if (stale) return;
            setResults(rows);
            setFailed(false);
            setLoading(false);
          },
          () => {
            if (stale) return;
            setResults([]);
            setFailed(true);
            setLoading(false);
          },
        );
      },
      query ? 200 : 0,
    );
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [open, query]);

  const options: Option[] = results.map((row) => ({
    value: row.value,
    text: row.label,
    haystack: "",
    node: (
      <span className="block min-w-0">
        <span className="block truncate">{row.label}</span>
        {row.description ? <span className="block truncate text-xs text-muted-foreground">{row.description}</span> : null}
      </span>
    ),
  }));

  return (
    <Popover
      modal
      open={open}
      onOpenChange={(next) => {
        if (disabled) return;
        setOpen(next);
        if (next) setQuery("");
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          role="combobox"
          aria-label={ariaLabel}
          aria-expanded={open}
          aria-haspopup="listbox"
          aria-controls={open ? listId : undefined}
          disabled={disabled}
          className={cn(triggerClass, className)}
        >
          <span className={selected ? undefined : "text-muted-foreground"}>{selected?.label ?? placeholder}</span>
          <ChevronDown className="size-4 shrink-0 opacity-50" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        onOpenAutoFocus={(event) => event.preventDefault()}
        className="w-[var(--radix-popover-trigger-width)] min-w-72 max-w-[calc(100vw-1.5rem)] p-0"
      >
        <OptionList
          id={listId}
          options={options}
          value={value}
          onChoose={(next) => {
            const row = results.find((entry) => entry.value === next);
            if (row) onSelect(row);
            setOpen(false);
          }}
          searchable
          searchPlaceholder={searchPlaceholder}
          query={query}
          onQueryChange={setQuery}
          loading={loading}
          hint={failed ? "Search failed — try again" : "Nothing to choose from"}
        />
      </PopoverContent>
    </Popover>
  );
}

export { Select, SelectGroup, SelectValue, SelectTrigger, SelectContent, SelectLabel, SelectItem };

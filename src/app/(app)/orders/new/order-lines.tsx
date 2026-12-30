"use client";

import { useState } from "react";
import { Minus, Plus, StickyNote, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatCurrency, lineAmount } from "@/lib/money";
import { FLAT_UNIT, formatQuantity, piecesFor, quantityProblem, unitDef, unitLabel } from "@/lib/units";
import { cn } from "@/lib/utils";

export interface OrderLine {
  key: string;
  serviceId: string;
  serviceName: string;
  garmentTypeId: string;
  garmentName: string;
  unit: string;
  quantity: number;
  /** Tags to print, for units that don't say how many pieces they are. */
  pieces: number;
  /** The catalogue or contract rate. */
  rate: number;
  /** A rate typed in for this order only; the catalogue is not touched. */
  customRate: number | null;
  notes: string;
}

export const lineRate = (line: OrderLine) => line.customRate ?? line.rate;
export const lineTotal = (line: OrderLine) => lineAmount(lineRate(line), line.quantity);
export const linePieces = (line: OrderLine) => piecesFor(line.unit, line.quantity) ?? line.pieces;

/** The order so far: every line shows unit, quantity, rate and amount, all editable in place. */
export function OrderLines({
  lines,
  canEditRate,
  onChange,
  onRemove,
}: {
  lines: OrderLine[];
  canEditRate: boolean;
  onChange: (key: string, patch: Partial<OrderLine>) => void;
  onRemove: (key: string) => void;
}) {
  if (lines.length === 0) {
    return (
      <p className="rounded-xl border border-dashed border-border p-5 text-center text-sm text-muted-foreground">
        No items yet — search or tap an item to add it.
      </p>
    );
  }

  return (
    <ul className="divide-y divide-border" aria-label="Items in this order">
      {lines.map((line) => (
        <LineRow key={line.key} line={line} canEditRate={canEditRate} onChange={onChange} onRemove={onRemove} />
      ))}
    </ul>
  );
}

function LineRow({
  line,
  canEditRate,
  onChange,
  onRemove,
}: {
  line: OrderLine;
  canEditRate: boolean;
  onChange: (key: string, patch: Partial<OrderLine>) => void;
  onRemove: (key: string) => void;
}) {
  const [noteOpen, setNoteOpen] = useState(false);
  const title = `${line.garmentName} ${line.serviceName}`;
  const unit = unitDef(line.unit);
  const nudge = unit.step === 0.5 ? 0.5 : 1;
  const flat = line.unit === FLAT_UNIT;
  const problem = flat ? null : quantityProblem(line.unit, line.quantity);
  const setQuantity = (quantity: number) => onChange(line.key, { quantity: Math.round(quantity * 1000) / 1000 });

  return (
    <li className="space-y-1 py-2" data-line={title}>
      <div className="flex items-start gap-1">
        <p className="min-w-0 flex-1 text-sm leading-tight">
          <span className="font-medium">{line.garmentName}</span>{" "}
          <span className="text-muted-foreground">{line.serviceName}</span>
        </p>
        <span className="numeric shrink-0 pr-1 text-sm font-semibold" data-amount>
          {formatCurrency(lineTotal(line))}
        </span>
        <button
          type="button"
          aria-label={`Note for ${title}`}
          aria-expanded={noteOpen}
          onClick={() => setNoteOpen((open) => !open)}
          className={cn("rounded p-1 hover:bg-accent", line.notes ? "text-primary" : "text-muted-foreground")}
        >
          <StickyNote className="size-4" />
        </button>
        <button
          type="button"
          aria-label={`Remove ${title}`}
          onClick={() => onRemove(line.key)}
          className="rounded p-1 text-destructive hover:bg-accent"
        >
          <Trash2 className="size-4" />
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        {flat ? (
          <span className="text-muted-foreground">Flat rate</span>
        ) : (
          <div className="flex items-center gap-1">
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="size-8"
              aria-label={`Less ${title}`}
              disabled={line.quantity <= nudge}
              onClick={() => setQuantity(line.quantity - nudge)}
            >
              <Minus />
            </Button>
            <NumberInput
              label={`Quantity of ${title}`}
              value={line.quantity}
              step={unit.step}
              invalid={Boolean(problem)}
              onCommit={setQuantity}
              className="w-14"
            />
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="size-8"
              aria-label={`More ${title}`}
              onClick={() => setQuantity(line.quantity + nudge)}
            >
              <Plus />
            </Button>
            <span className="text-xs text-muted-foreground">{unitLabel(line.unit)}</span>
          </div>
        )}

        <div className="flex items-center gap-1">
          <span className="text-muted-foreground">× ₹</span>
          {canEditRate ? (
            <NumberInput
              label={`Rate of ${title}`}
              value={lineRate(line)}
              step={0.01}
              allowZero
              onCommit={(rate) => {
                const next = Math.round(rate * 100) / 100;
                onChange(line.key, { customRate: next === line.rate ? null : next });
              }}
              className="w-16"
            />
          ) : (
            <span className="numeric">{lineRate(line)}</span>
          )}
        </div>

        {piecesFor(line.unit, line.quantity) === null ? (
          <label className="flex items-center gap-1 text-xs text-muted-foreground" title="How many garments to print tags for">
            Tags
            <NumberInput
              label={`Garments to tag for ${title}`}
              value={line.pieces}
              step={1}
              onCommit={(pieces) => onChange(line.key, { pieces: Math.max(1, Math.round(pieces)) })}
              className="w-11"
            />
          </label>
        ) : null}
      </div>

      {problem ? <p className="text-xs text-destructive">{problem}</p> : null}
      {line.customRate !== null ? (
        <p className="text-xs text-muted-foreground">
          Rate changed for this order (usually {formatCurrency(line.rate)}) ·{" "}
          <button type="button" className="underline" onClick={() => onChange(line.key, { customRate: null })}>
            Undo
          </button>
        </p>
      ) : null}
      {noteOpen || line.notes ? (
        <Input
          value={line.notes}
          onChange={(event) => onChange(line.key, { notes: event.target.value })}
          placeholder="Description — stains, colour, special handling…"
          aria-label={`Description of ${title}`}
          maxLength={500}
          autoFocus={noteOpen && !line.notes}
          className="h-8 text-xs"
        />
      ) : null}
    </li>
  );
}

/** Keeps what is being typed ("4.", "") separate from the last valid number. */
function NumberInput({
  label,
  value,
  step,
  allowZero = false,
  invalid,
  onCommit,
  className,
}: {
  label: string;
  value: number;
  step: number;
  allowZero?: boolean;
  invalid?: boolean;
  onCommit: (value: number) => void;
  className?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <Input
      aria-label={label}
      aria-invalid={invalid || undefined}
      inputMode={step === 1 ? "numeric" : "decimal"}
      value={draft ?? formatQuantity(value)}
      onFocus={(event) => event.target.select()}
      onChange={(event) => {
        const text = event.target.value.replace(",", ".");
        if (!/^\d*\.?\d*$/.test(text)) return;
        setDraft(text);
        const next = Number(text);
        if (text !== "" && text !== "." && Number.isFinite(next) && (allowZero ? next >= 0 : next > 0)) onCommit(next);
      }}
      onBlur={() => setDraft(null)}
      className={cn("numeric h-8 px-2 text-right", invalid && "border-destructive", className)}
    />
  );
}

"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { ChevronDown, Plus } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { FormError, FormField } from "@/components/shared/form-field";
import { computeTotals, formatCurrency } from "@/lib/money";
import { FLAT_UNIT, piecesFor, quantityProblem } from "@/lib/units";
import { cn } from "@/lib/utils";
import { createOrderAction, quoteOrderAction } from "@/app/(app)/orders/actions";
import type { FieldErrors } from "@/lib/action-result";
import { signalDataChange } from "@/components/shared/live-refresh";
import { CustomerPicker, type PickedCustomer } from "@/app/(app)/orders/new/customer-picker";
import {
  itemKey,
  ItemPicker,
  type CatalogueItem,
  type GarmentTypeOption,
  type ServiceOption,
} from "@/app/(app)/orders/new/item-picker";
import { linePieces, lineTotal, OrderLines, type OrderLine } from "@/app/(app)/orders/new/order-lines";

const FORM_ID = "new-order-form";

interface OrderFormProps {
  initialCustomer: PickedCustomer | null;
  services: ServiceOption[];
  garmentTypes: GarmentTypeOption[];
  rates: Record<string, number>;
  frequent: string[];
  branches: { id: string; name: string; code: string }[];
  b2bAccounts: { id: string; businessName: string; code: string }[];
  defaultBranchId: string | null;
  canDiscount: boolean;
  canEditRate: boolean;
  /** Prefilled due time, in shop time, ready for a datetime-local input. */
  defaultDueAt: string;
}

export function OrderForm({
  initialCustomer,
  services,
  garmentTypes,
  rates,
  frequent,
  branches,
  b2bAccounts,
  defaultBranchId,
  canDiscount,
  canEditRate,
  defaultDueAt,
}: OrderFormProps) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const errorRef = useRef<HTMLDivElement>(null);
  const itemSearchRef = useRef<HTMLInputElement>(null);
  const itemsCardRef = useRef<HTMLDivElement>(null);

  const [branchId, setBranchId] = useState(defaultBranchId ?? branches[0]?.id ?? "");
  const [type, setType] = useState("WALK_IN");
  const [priority, setPriority] = useState("NORMAL");
  const [b2bAccountId, setB2bAccountId] = useState("none");

  const [customer, setCustomer] = useState<PickedCustomer | null>(initialCustomer);
  const [customerName, setCustomerName] = useState(initialCustomer?.name ?? "");
  const [customerPhone, setCustomerPhone] = useState(initialCustomer?.phone ?? "");
  const [customerEmail, setCustomerEmail] = useState(initialCustomer?.email ?? "");
  const [addressLine, setAddressLine] = useState(initialCustomer?.addressLine ?? "");
  const [city, setCity] = useState(initialCustomer?.city ?? "");
  const [pincode, setPincode] = useState(initialCustomer?.pincode ?? "");
  const [landmark, setLandmark] = useState(initialCustomer?.landmark ?? "");

  const applyCustomer = (picked: PickedCustomer) => {
    setCustomer(picked);
    setCustomerName(picked.name);
    setCustomerPhone(picked.phone);
    setCustomerEmail(picked.email ?? "");
    setAddressLine(picked.addressLine ?? "");
    setCity(picked.city ?? "");
    setPincode(picked.pincode ?? "");
    setLandmark(picked.landmark ?? "");
  };

  const [expectedDeliveryAt, setExpectedDeliveryAt] = useState(defaultDueAt);
  const [pickupScheduledAt, setPickupScheduledAt] = useState("");

  const [lines, setLines] = useState<OrderLine[]>([]);
  const [discountAmount, setDiscountAmount] = useState(0);
  const [discountReason, setDiscountReason] = useState("");
  const [advanceAmount, setAdvanceAmount] = useState(0);
  const [advanceMethod, setAdvanceMethod] = useState("CASH");

  const [specialInstructions, setSpecialInstructions] = useState("");
  const [stainNotes, setStainNotes] = useState("");
  const [damageNotes, setDamageNotes] = useState("");
  const [moreOpen, setMoreOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  // Rates come from the server for exactly the lines on the order, so the
  // counter sees what booking will charge - contract rate cards included.
  const quoteKey = JSON.stringify({
    items: lines.map(({ serviceId, garmentTypeId }) => ({ serviceId, garmentTypeId })),
    b2bAccountId: b2bAccountId === "none" ? null : b2bAccountId,
  });

  useEffect(() => {
    const payload = JSON.parse(quoteKey) as Parameters<typeof quoteOrderAction>[0];
    if (payload.items.length === 0) return;

    let cancelled = false;
    void quoteOrderAction(payload).then((result) => {
      if (cancelled) return;
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      setLines((current) =>
        current.map((line, index) => {
          const quoted = result.data[index];
          if (!quoted || (quoted.unitPrice === line.rate && quoted.unit === line.unit)) return line;
          return { ...line, rate: quoted.unitPrice, unit: quoted.unit };
        }),
      );
    });
    return () => {
      cancelled = true;
    };
  }, [quoteKey]);

  const addItem = (item: CatalogueItem) => {
    setLines((current) => {
      const existing = current.find(
        (line) => itemKey(line.serviceId, line.garmentTypeId) === item.key && !line.notes && line.customRate === null,
      );
      if (existing) {
        if (existing.unit === FLAT_UNIT) return current;
        return current.map((line) =>
          line === existing ? { ...line, quantity: Math.round((line.quantity + 1) * 1000) / 1000 } : line,
        );
      }
      return [
        ...current,
        {
          key: crypto.randomUUID(),
          serviceId: item.serviceId,
          serviceName: item.serviceName,
          garmentTypeId: item.garmentTypeId,
          garmentName: item.garmentName,
          unit: item.unit,
          quantity: 1,
          pieces: 1,
          rate: item.rate,
          customRate: null,
          notes: "",
        },
      ];
    });
  };

  const updateLine = (key: string, patch: Partial<OrderLine>) =>
    setLines((current) => current.map((line) => (line.key === key ? { ...line, ...patch } : line)));

  const quantities = useMemo(() => {
    const map = new Map<string, number>();
    for (const line of lines) {
      const key = itemKey(line.serviceId, line.garmentTypeId);
      map.set(key, (map.get(key) ?? 0) + line.quantity);
    }
    return map;
  }, [lines]);

  // Same arithmetic, from the same helpers, that the server uses when saving.
  const totals = computeTotals({
    subtotal: lines.reduce((sum, line) => sum + lineTotal(line), 0),
    discountAmount,
  });
  const totalPieces = lines.reduce((sum, line) => sum + linePieces(line), 0);

  /**
   * Where to go after a successful booking. A counter working through a queue
   * wants the form back and empty; one booking a single order wants to see it
   * and print the tag.
   */
  const [after, setAfter] = useState<"view" | "again">("view");

  const resetForNext = () => {
    setCustomer(null);
    setCustomerName("");
    setCustomerPhone("");
    setCustomerEmail("");
    setAddressLine("");
    setCity("");
    setPincode("");
    setLandmark("");
    setLines([]);
    setDiscountAmount(0);
    setDiscountReason("");
    setAdvanceAmount(0);
    setSpecialInstructions("");
    setStainNotes("");
    setDamageNotes("");
    setPickupScheduledAt("");
    setFormError(null);
    setFieldErrors({});
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const fail = (message: string, errors: FieldErrors = {}) => {
    setFormError(message);
    setFieldErrors(errors);
    toast.error(message);
    requestAnimationFrame(() => errorRef.current?.scrollIntoView({ block: "center", behavior: "smooth" }));
  };

  const submit = () => {
    setFormError(null);
    setFieldErrors({});

    if (lines.length === 0) return fail("Add at least one item to the order");
    const bad = lines.find((line) => line.unit !== FLAT_UNIT && quantityProblem(line.unit, line.quantity));
    if (bad) {
      return fail(`${bad.garmentName} ${bad.serviceName}: ${quantityProblem(bad.unit, bad.quantity)}`);
    }

    startTransition(async () => {
      const result = await createOrderAction({
        branchId,
        type,
        priority,
        customerId: customer?.id ?? null,
        customerName,
        customerPhone,
        customerEmail,
        addressLine,
        city,
        pincode,
        landmark,
        b2bAccountId: b2bAccountId === "none" ? null : b2bAccountId,
        expectedDeliveryAt,
        items: lines.map((line) => ({
          serviceId: line.serviceId,
          garmentTypeId: line.garmentTypeId,
          unit: line.unit,
          quantity: line.quantity,
          pieces: piecesFor(line.unit, line.quantity) === null ? line.pieces : null,
          unitPriceOverride: line.customRate,
          notes: line.notes,
        })),
        discountAmount,
        discountReason,
        advanceAmount,
        advanceMethod,
        specialInstructions,
        stainNotes,
        damageNotes,
        pickupScheduledAt: pickupScheduledAt || null,
      });

      if (result.ok) {
        toast.success(
          `${result.data.orderNumber} created with ${result.data.garmentCount} tagged garment${result.data.garmentCount === 1 ? "" : "s"}`,
        );
        signalDataChange();
        if (after === "again") {
          resetForNext();
          toast.message("Ready for the next one", {
            description: `${result.data.orderNumber} is on the orders list.`,
            action: {
              label: "Open it",
              onClick: () => router.push(`/orders/${result.data.id}`),
            },
          });
        } else {
          router.push(`/orders/${result.data.id}`);
        }
      } else {
        fail(result.error, result.fieldErrors ?? {});
      }
    });
  };

  const goToItems = () => {
    itemsCardRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
    itemSearchRef.current?.focus({ preventScroll: true });
  };

  const forJob = type === "PICKUP" ? "pickup" : type === "DELIVERY" ? "delivery" : null;
  const showContact = !customer || Boolean(fieldErrors.customerName || fieldErrors.customerPhone);
  const extras = [
    priority !== "NORMAL" ? priority.toLowerCase() : null,
    b2bAccountId !== "none" ? "corporate account" : null,
    !forJob && addressLine ? "address" : null,
    specialInstructions || stainNotes || damageNotes ? "notes" : null,
  ].filter(Boolean);

  const addressFields = (
    <>
      <FormField
        label="Address"
        htmlFor="addressLine"
        className="sm:col-span-2 lg:col-span-4"
        hint={
          forJob
            ? `Optional now — needed before the ${forJob} can be assigned`
            : "Optional — can be added later"
        }
        error={fieldErrors.addressLine}
      >
        <Input
          id="addressLine"
          value={addressLine}
          onChange={(event) => setAddressLine(event.target.value)}
          placeholder="Flat / house, street, area"
        />
      </FormField>
      <FormField label="City" htmlFor="city">
        <Input id="city" value={city} onChange={(event) => setCity(event.target.value)} />
      </FormField>
      <FormField label="Pincode" htmlFor="pincode">
        <Input id="pincode" value={pincode} onChange={(event) => setPincode(event.target.value)} inputMode="numeric" />
      </FormField>
      <FormField label="Landmark" htmlFor="landmark" className="sm:col-span-2">
        <Input id="landmark" value={landmark} onChange={(event) => setLandmark(event.target.value)} placeholder="Near…" />
      </FormField>
    </>
  );

  // Phones: running total, add and save stay under the thumb at all times. Drawn
  // on <body> because the page's entrance animation would otherwise capture
  // `fixed` and leave the bar at the end of the document.
  const actionBar = (
    <div
      role="region"
      aria-label="Order actions"
      className="fixed inset-x-0 bottom-16 z-30 flex items-center gap-2 border-t border-border bg-card/95 px-3 py-2 backdrop-blur lg:hidden"
    >
      <div className="min-w-0 flex-1 leading-tight">
        <p className="numeric truncate text-base font-semibold">{formatCurrency(totals.totalAmount)}</p>
        <p className="text-xs text-muted-foreground">
          {lines.length} item{lines.length === 1 ? "" : "s"}
        </p>
      </div>
      <Button type="button" variant="outline" onClick={goToItems}>
        <Plus /> Add item
      </Button>
      <Button type="submit" form={FORM_ID} loading={isPending} onClick={() => setAfter("view")}>
        Save
      </Button>
    </div>
  );

  return (
    <form
      id={FORM_ID}
      className="grid grid-cols-1 gap-4 pb-16 lg:grid-cols-[minmax(0,1fr)_25rem] lg:pb-0"
      noValidate
      onKeyDown={(event) => {
        // Enter in a field moves on; only the Save buttons save the order.
        if (event.key === "Enter" && (event.target as HTMLElement).tagName === "INPUT") event.preventDefault();
      }}
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <div className="min-w-0 space-y-4">
        <div ref={errorRef}>{formError ? <FormError message={formError} /> : null}</div>

        <Card>
          <CardContent className="grid grid-cols-1 gap-3 pt-5 sm:grid-cols-2 lg:grid-cols-4">
            <div className="sm:col-span-2 lg:col-span-4">
              <CustomerPicker selected={customer} onSelect={applyCustomer} onClear={() => setCustomer(null)} />
            </div>

            {showContact ? (
              <>
                <FormField
                  label="Customer name"
                  htmlFor="customerName"
                  required
                  className="lg:col-span-2"
                  error={fieldErrors.customerName}
                >
                  <Input
                    id="customerName"
                    value={customerName}
                    onChange={(event) => setCustomerName(event.target.value)}
                    placeholder="e.g. Priya Sharma"
                  />
                </FormField>
                <FormField
                  label="Phone number"
                  htmlFor="customerPhone"
                  required
                  className="lg:col-span-2"
                  error={fieldErrors.customerPhone}
                >
                  <Input
                    id="customerPhone"
                    value={customerPhone}
                    onChange={(event) => setCustomerPhone(event.target.value)}
                    placeholder="9876543210"
                    inputMode="tel"
                  />
                </FormField>
              </>
            ) : null}

            <FormField label="Order type">
              <Select value={type} onValueChange={setType}>
                <SelectTrigger aria-label="Order type"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="WALK_IN">Walk-in</SelectItem>
                  <SelectItem value="PICKUP">Pickup</SelectItem>
                  <SelectItem value="DELIVERY">Delivery</SelectItem>
                </SelectContent>
              </Select>
            </FormField>

            <FormField label="Expected delivery" htmlFor="expectedDeliveryAt" required error={fieldErrors.expectedDeliveryAt}>
              <Input
                id="expectedDeliveryAt"
                type="datetime-local"
                value={expectedDeliveryAt}
                onChange={(event) => setExpectedDeliveryAt(event.target.value)}
              />
            </FormField>

            {type === "PICKUP" ? (
              <FormField label="Pickup scheduled for" htmlFor="pickupScheduledAt" error={fieldErrors.pickupScheduledAt}>
                <Input
                  id="pickupScheduledAt"
                  type="datetime-local"
                  value={pickupScheduledAt}
                  onChange={(event) => setPickupScheduledAt(event.target.value)}
                />
              </FormField>
            ) : null}

            {branches.length > 1 ? (
              <FormField label="Branch" required error={fieldErrors.branchId}>
                <Select value={branchId} onValueChange={setBranchId}>
                  <SelectTrigger aria-label="Branch"><SelectValue placeholder="Select branch" /></SelectTrigger>
                  <SelectContent searchable searchPlaceholder="Search branches…">
                    {branches.map((branch) => (
                      <SelectItem key={branch.id} value={branch.id}>
                        {branch.name} ({branch.code})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </FormField>
            ) : null}

            {forJob ? addressFields : null}
          </CardContent>
        </Card>

        <Card ref={itemsCardRef} className="scroll-mt-4">
          <CardHeader className="pb-3">
            <CardTitle>Add items</CardTitle>
          </CardHeader>
          <CardContent>
            <ItemPicker
              services={services}
              garmentTypes={garmentTypes}
              rates={rates}
              frequent={frequent}
              quantities={quantities}
              onAdd={addItem}
              searchRef={itemSearchRef}
            />
          </CardContent>
        </Card>

        <Card>
          <button
            type="button"
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen((open) => !open)}
            className="flex w-full items-center justify-between gap-3 px-6 py-4 text-left"
          >
            <span>
              <span className="block text-sm font-semibold">More details</span>
              <span className="block text-xs text-muted-foreground">
                {extras.length > 0
                  ? `Includes ${extras.join(", ")}`
                  : `Priority, ${forJob ? "" : "address, "}email, notes${b2bAccounts.length > 0 ? ", corporate account" : ""} — all optional`}
              </span>
            </span>
            <ChevronDown className={cn("size-4 shrink-0 transition-transform", moreOpen && "rotate-180")} />
          </button>
          {moreOpen ? (
            <CardContent className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <FormField label="Priority">
                <Select value={priority} onValueChange={setPriority}>
                  <SelectTrigger aria-label="Priority"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="NORMAL">Normal</SelectItem>
                    <SelectItem value="EXPRESS">Express</SelectItem>
                    <SelectItem value="URGENT">Urgent</SelectItem>
                  </SelectContent>
                </Select>
              </FormField>
              <FormField label="Email" htmlFor="customerEmail" error={fieldErrors.customerEmail}>
                <Input
                  id="customerEmail"
                  type="email"
                  value={customerEmail}
                  onChange={(event) => setCustomerEmail(event.target.value)}
                  placeholder="optional"
                />
              </FormField>
              {b2bAccounts.length > 0 ? (
                <FormField
                  label="Corporate account"
                  hint="Applies the account's contracted rate card"
                  className="sm:col-span-2"
                >
                  <Select value={b2bAccountId} onValueChange={setB2bAccountId}>
                    <SelectTrigger aria-label="Corporate account"><SelectValue /></SelectTrigger>
                    <SelectContent searchable searchPlaceholder="Search accounts…">
                      <SelectItem value="none">Retail customer</SelectItem>
                      {b2bAccounts.map((account) => (
                        <SelectItem key={account.id} value={account.id}>
                          {account.businessName} ({account.code})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </FormField>
              ) : null}
              {forJob ? null : addressFields}
              <div className="grid grid-cols-1 gap-3 sm:col-span-2 sm:grid-cols-3 lg:col-span-4">
                <FormField label="Special instructions">
                  <Textarea
                    value={specialInstructions}
                    onChange={(event) => setSpecialInstructions(event.target.value)}
                    placeholder="Handle with care, no starch…"
                  />
                </FormField>
                <FormField label="Stain notes">
                  <Textarea
                    value={stainNotes}
                    onChange={(event) => setStainNotes(event.target.value)}
                    placeholder="Ink on left cuff…"
                  />
                </FormField>
                <FormField label="Damage notes">
                  <Textarea
                    value={damageNotes}
                    onChange={(event) => setDamageNotes(event.target.value)}
                    placeholder="Loose button, small tear…"
                  />
                </FormField>
              </div>
            </CardContent>
          ) : null}
        </Card>
      </div>

      <div className="min-w-0">
        <Card className="lg:sticky lg:top-4 lg:flex lg:max-h-[calc(100dvh-2rem)] lg:flex-col">
          <CardHeader className="flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle>Order summary</CardTitle>
            <span className="text-xs text-muted-foreground">
              {lines.length} item{lines.length === 1 ? "" : "s"} · {totalPieces} pc{totalPieces === 1 ? "" : "s"}
            </span>
          </CardHeader>
          <CardContent className="space-y-3 lg:flex lg:min-h-0 lg:flex-1 lg:flex-col">
            {fieldErrors.items ? <FormError message={fieldErrors.items[0]} /> : null}
            <div className="lg:min-h-24 lg:flex-1 lg:overflow-y-auto">
              <OrderLines
                lines={lines}
                canEditRate={canEditRate}
                onChange={updateLine}
                onRemove={(key) => setLines((current) => current.filter((line) => line.key !== key))}
              />
            </div>

            <Separator />

            <dl className="space-y-1 text-sm">
              <div className="flex justify-between">
                <dt className="text-muted-foreground">Subtotal</dt>
                <dd className="numeric">{formatCurrency(totals.subtotal)}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-muted-foreground">Discount</dt>
                <dd className="numeric">
                  {totals.discountAmount > 0 ? "−" : ""}
                  {formatCurrency(totals.discountAmount)}
                </dd>
              </div>
              <div className="flex items-baseline justify-between pt-1">
                <dt className="font-medium">Grand Total</dt>
                <dd className="numeric text-xl font-semibold">{formatCurrency(totals.totalAmount)}</dd>
              </div>
            </dl>

            <div className="grid grid-cols-2 gap-2">
              {canDiscount ? (
                <>
                  <FormField label="Discount ₹" htmlFor="discountAmount" error={fieldErrors.discountAmount}>
                    <Input
                      id="discountAmount"
                      type="number"
                      min={0}
                      step="0.01"
                      value={discountAmount || ""}
                      placeholder="0"
                      onChange={(event) => setDiscountAmount(Math.max(0, Number(event.target.value) || 0))}
                    />
                  </FormField>
                  <FormField label="Reason" htmlFor="discountReason">
                    <Input
                      id="discountReason"
                      value={discountReason}
                      onChange={(event) => setDiscountReason(event.target.value)}
                      placeholder="Loyalty, offer…"
                    />
                  </FormField>
                </>
              ) : null}
              <FormField label="Advance ₹" htmlFor="advanceAmount" error={fieldErrors.advanceAmount}>
                <Input
                  id="advanceAmount"
                  type="number"
                  min={0}
                  step="0.01"
                  value={advanceAmount || ""}
                  placeholder="0"
                  onChange={(event) => setAdvanceAmount(Math.max(0, Number(event.target.value) || 0))}
                />
              </FormField>
              <FormField label="Payment method">
                <Select value={advanceMethod} onValueChange={setAdvanceMethod}>
                  <SelectTrigger aria-label="Payment method"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="CASH">Cash</SelectItem>
                    <SelectItem value="UPI">UPI</SelectItem>
                    <SelectItem value="CARD">Card</SelectItem>
                    <SelectItem value="ONLINE">Online</SelectItem>
                    <SelectItem value="BANK_TRANSFER">Bank transfer</SelectItem>
                    <SelectItem value="OTHER">Other</SelectItem>
                  </SelectContent>
                </Select>
              </FormField>
            </div>

            <div className="flex items-baseline justify-between text-sm">
              <span className="text-muted-foreground">Balance due</span>
              <span className="numeric font-semibold">
                {formatCurrency(Math.max(0, totals.totalAmount - advanceAmount))}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <Button type="submit" variant="outline" disabled={isPending} onClick={() => setAfter("again")}>
                <Plus /> Save & add another
              </Button>
              <Button type="submit" loading={isPending} onClick={() => setAfter("view")}>
                Save & view order
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>

      {mounted ? createPortal(actionBar, document.body) : null}
    </form>
  );
}

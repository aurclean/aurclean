"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Pencil } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { FormError, FormField } from "@/components/shared/form-field";
import { updateOrderAction } from "@/app/(app)/orders/actions";
import type { FieldErrors } from "@/lib/action-result";

export interface EditableOrder {
  id: string;
  customerName: string;
  customerPhone: string;
  customerEmail: string;
  addressLine: string;
  city: string;
  pincode: string;
  landmark: string;
  /** Shop time, as a datetime-local value. */
  expectedDeliveryAt: string;
  priority: string;
  specialInstructions: string;
  stainNotes: string;
  damageNotes: string;
}

/** Corrects contact, address and due time after booking. Items and prices are untouched. */
export function EditOrderDialog({ order }: { order: EditableOrder }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [form, setForm] = useState(order);

  const field = (key: keyof EditableOrder, label: string, props: React.ComponentProps<typeof Input> = {}, className?: string) => (
    <FormField label={label} htmlFor={`edit-${key}`} className={className} error={fieldErrors[key]}>
      <Input
        id={`edit-${key}`}
        value={form[key]}
        onChange={(event) => setForm({ ...form, [key]: event.target.value })}
        {...props}
      />
    </FormField>
  );

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setForm(order);
          setError(null);
          setFieldErrors({});
        }
      }}
    >
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm">
          <Pencil /> {order.addressLine ? "Edit" : "Add address"}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Edit order details</DialogTitle>
          <DialogDescription>Items, rates and totals are not changed here.</DialogDescription>
        </DialogHeader>
        {error ? <FormError message={error} /> : null}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {field("addressLine", "Address", { placeholder: "Flat / house, street, area" }, "sm:col-span-2")}
          {field("city", "City")}
          {field("pincode", "Pincode", { inputMode: "numeric" })}
          {field("landmark", "Landmark", {}, "sm:col-span-2")}
          {field("customerName", "Customer name")}
          {field("customerPhone", "Phone number", { inputMode: "tel" })}
          {field("expectedDeliveryAt", "Expected delivery", { type: "datetime-local" })}
          <FormField label="Priority">
            <Select value={form.priority} onValueChange={(priority) => setForm({ ...form, priority })}>
              <SelectTrigger aria-label="Priority"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="NORMAL">Normal</SelectItem>
                <SelectItem value="EXPRESS">Express</SelectItem>
                <SelectItem value="URGENT">Urgent</SelectItem>
              </SelectContent>
            </Select>
          </FormField>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button
            loading={isPending}
            onClick={() =>
              startTransition(async () => {
                setError(null);
                setFieldErrors({});
                const { id, ...details } = form;
                const result = await updateOrderAction({ orderId: id, ...details });
                if (result.ok) {
                  toast.success("Order details saved");
                  setOpen(false);
                  router.refresh();
                } else {
                  setError(result.error);
                  setFieldErrors(result.fieldErrors ?? {});
                }
              })
            }
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { Checkbox } from "@/components/ui/checkbox";
import { setAutoMessagesAction } from "@/app/(app)/settings/whatsapp/actions";

export function AutoMessagesToggle({ enabled }: { enabled: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <label className="flex items-start gap-2 pt-1">
      <Checkbox
        className="mt-0.5"
        checked={enabled}
        disabled={pending}
        onCheckedChange={(checked) =>
          startTransition(async () => {
            const result = await setAutoMessagesAction(checked === true);
            if (result.ok) router.refresh();
            else toast.error(result.error);
          })
        }
      />
      <span>
        Message customers automatically
        <span className="block text-xs text-muted-foreground">
          Order booked, pickup scheduled and collected, ready after QC, out for delivery, delivered, payment received and payment reminders, using the templates above.
        </span>
      </span>
    </label>
  );
}

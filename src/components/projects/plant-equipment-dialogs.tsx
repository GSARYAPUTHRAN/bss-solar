"use client";

import { useState } from "react";
import { FastForward, Loader2, Pencil } from "lucide-react";
import { commissionProject, updateEquipment } from "@/app/(app)/projects/actions";
import { FormError } from "@/components/layout";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { useClientUpdateNudge } from "@/components/whatsapp/use-client-update-nudge";
import type { PlantEquipment } from "@/lib/domain/equipment";
import { NO_PLANT_DETAILS, type PlantDetails } from "@/lib/domain/plant-details";
import { PlantDetailFields } from "@/components/service-plants/plant-detail-fields";
import { BrandFields, type BrandOptions } from "./brand-fields";
import { useProjectAction, type ProjectActionSaved } from "./use-project-action";

export type { BrandOptions } from "./brand-fields";

function Footer({ pending, label, loading }: { pending: boolean; label: string; loading: string }) {
  return (
    <DialogFooter>
      <DialogClose asChild>
        <Button type="button" variant="outline" className="h-10 md:h-8">
          Cancel
        </Button>
      </DialogClose>
      <Button type="submit" className="h-10 md:h-8" disabled={pending}>
        {pending ? (
          <>
            <Loader2 className="animate-spin" data-icon="inline-start" />
            {loading}
          </>
        ) : (
          label
        )}
      </Button>
    </DialogFooter>
  );
}

/**
 * Office: record or correct the plant's equipment any time — the panel and
 * inverter brands, and the rest (system type, panel model and count, inverter
 * model, battery). A commissioned solar plant keeps a brand once recorded (the
 * action says so).
 */
export function EquipmentDialog({
  projectId,
  equipment,
  details = NO_PLANT_DETAILS,
  suggestions,
}: {
  projectId: string;
  equipment: PlantEquipment;
  details?: PlantDetails;
  suggestions: BrandOptions;
}) {
  const [open, setOpen] = useState(false);
  const recorded = Boolean(equipment.panel_brand || equipment.inverter_brand);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" className="h-10 md:h-8">
          <Pencil className="mr-2 h-4 w-4" aria-hidden />
          {recorded ? "Edit brands" : "Record brands"}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Plant equipment</DialogTitle>
          <DialogDescription>
            What is installed. Service tickets are filtered by the brands, the service report
            counts complaints per brand, and the engineer sees all of it before a visit.
          </DialogDescription>
        </DialogHeader>
        <EquipmentForm
          projectId={projectId}
          equipment={equipment}
          details={details}
          suggestions={suggestions}
          onSaved={() => setOpen(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

function EquipmentForm({
  projectId,
  equipment,
  details,
  suggestions,
  onSaved,
}: {
  projectId: string;
  equipment: PlantEquipment;
  details: PlantDetails;
  suggestions: BrandOptions;
  onSaved: () => void;
}) {
  const { error, pending, onSubmit } = useProjectAction(updateEquipment, onSaved);
  return (
    <form onSubmit={onSubmit} className="space-y-4" aria-busy={pending}>
      <FormError message={error} />
      <input type="hidden" name="project_id" value={projectId} />
      <BrandFields equipment={equipment} suggestions={suggestions} required={false} />
      <PlantDetailFields defaults={details} />
      <Footer pending={pending} label="Save brands" loading="Saving…" />
    </form>
  );
}

/**
 * Office, when only the last step of a solar plant is left: "Complete Next
 * Milestone" opens this instead of completing it outright. It asks for the
 * panel and inverter brands (prefilled when on record) and commissions the
 * plant in one go — a solar plant is commissioned with both on record. Once
 * done, the page offers to tell the customer on WhatsApp.
 *
 * `stepDone`: every step is already completed but the plant is not
 * commissioned (a commissioning that stopped after its last step was saved);
 * the dialog finishes it.
 */
export function CommissionDialog({
  projectId,
  stepLabel,
  equipment,
  suggestions,
  stepDone = false,
}: {
  projectId: string;
  /** The last step's name ("Plant Commissioning"). */
  stepLabel: string;
  equipment: PlantEquipment;
  suggestions: BrandOptions;
  stepDone?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const nudge = useClientUpdateNudge(`/projects/${projectId}`);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" className="w-full">
          <FastForward className="mr-2 h-4 w-4" aria-hidden />{" "}
          {stepDone ? "Finish commissioning" : "Complete Next Milestone"}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Commission the plant</DialogTitle>
          <DialogDescription>
            {stepDone
              ? `${stepLabel}, the last step, is marked done, but the plant is not commissioned yet. Record the panel and inverter brands installed to finish — a solar plant is commissioned with both on record.`
              : `This completes ${stepLabel}, the last step. Record the panel and inverter brands installed — a solar plant is commissioned with both on record.`}
          </DialogDescription>
        </DialogHeader>
        <CommissionForm
          projectId={projectId}
          equipment={equipment}
          suggestions={suggestions}
          onSaved={(saved) => {
            setOpen(false);
            nudge(saved.clientUpdate);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

function CommissionForm({
  projectId,
  equipment,
  suggestions,
  onSaved,
}: {
  projectId: string;
  equipment: PlantEquipment;
  suggestions: BrandOptions;
  onSaved: (saved: ProjectActionSaved) => void;
}) {
  const { error, pending, onSubmit } = useProjectAction(commissionProject, onSaved);
  return (
    <form onSubmit={onSubmit} className="space-y-4" aria-busy={pending}>
      <FormError message={error} />
      <input type="hidden" name="project_id" value={projectId} />
      <BrandFields equipment={equipment} suggestions={suggestions} required />
      <Footer pending={pending} label="Commission plant" loading="Commissioning…" />
    </form>
  );
}

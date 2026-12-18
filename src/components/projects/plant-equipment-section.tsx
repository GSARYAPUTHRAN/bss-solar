import { Cpu } from "lucide-react";
import { Field, FieldGrid, Section } from "@/components/layout";
import {
  EQUIPMENT_BRAND_LABELS,
  UNRECORDED_BRAND_LABEL,
  missingBrands,
  type PlantEquipment,
} from "@/lib/domain/equipment";
import {
  NO_PLANT_DETAILS,
  batteryLine,
  systemTypeLabel,
  type PlantDetails,
} from "@/lib/domain/plant-details";
import type { PlanType } from "@/lib/types";
import { EquipmentDialog, type BrandOptions } from "./plant-equipment-dialogs";

function brandValue(brand: string | null) {
  return brand ?? <span className="font-normal text-muted-foreground">{UNRECORDED_BRAND_LABEL}</span>;
}

/**
 * The plant's panel and inverter brands. Everyone on the sale reads them; the
 * office records and corrects them any time (`canEdit` — the action and RLS
 * decide again). A solar plant is commissioned with both on record; a custom
 * plan may carry either or neither.
 */
export function PlantEquipmentSection({
  projectId,
  equipment,
  details = NO_PLANT_DETAILS,
  plan,
  isCompleted,
  canEdit,
  suggestions,
  className,
}: {
  projectId: string;
  equipment: PlantEquipment;
  /** The rest of the plant (all optional). */
  details?: PlantDetails;
  plan: PlanType;
  isCompleted: boolean;
  canEdit: boolean;
  /** The office's suggestions (unused when it cannot edit). */
  suggestions?: BrandOptions;
  className?: string;
}) {
  const missing = missingBrands(equipment).length > 0;
  const note =
    plan === "custom"
      ? "Optional for a custom plan."
      : missing && !isCompleted
        ? "Both are needed before the plant is commissioned."
        : null;

  return (
    <Section
      title="Plant equipment"
      icon={Cpu}
      className={className}
      contentClassName="space-y-4"
      actions={
        canEdit ? (
          <EquipmentDialog
            projectId={projectId}
            equipment={equipment}
            details={details}
            suggestions={suggestions ?? { panel: [], inverter: [] }}
          />
        ) : undefined
      }
    >
      <FieldGrid cols={2}>
        <Field label={EQUIPMENT_BRAND_LABELS.panel} value={brandValue(equipment.panel_brand)} />
        <Field
          label={EQUIPMENT_BRAND_LABELS.inverter}
          value={brandValue(equipment.inverter_brand)}
        />
        {details.system_type && <Field label="System type" value={systemTypeLabel(details.system_type)} />}
        {(details.panel_model || details.panel_count) && (
          <Field
            label="Panels"
            value={[details.panel_model, details.panel_count && `${details.panel_count} panels`]
              .filter(Boolean)
              .join(" · ")}
          />
        )}
        {details.inverter_model && <Field label="Inverter model" value={details.inverter_model} />}
        {batteryLine(details) && <Field label="Battery" value={batteryLine(details)} />}
      </FieldGrid>
      {note && <p className="text-xs text-muted-foreground">{note}</p>}
    </Section>
  );
}

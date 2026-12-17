import { Cpu } from "lucide-react";
import { Field, FieldGrid, Section } from "@/components/layout";
import {
  EQUIPMENT_BRAND_LABELS,
  UNRECORDED_BRAND_LABEL,
  missingBrands,
  type PlantEquipment,
} from "@/lib/domain/equipment";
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
  plan,
  isCompleted,
  canEdit,
  suggestions,
  className,
}: {
  projectId: string;
  equipment: PlantEquipment;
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
      </FieldGrid>
      {note && <p className="text-xs text-muted-foreground">{note}</p>}
    </Section>
  );
}

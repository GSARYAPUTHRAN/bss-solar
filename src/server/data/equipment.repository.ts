import { createClient } from "@/lib/supabase/server";
import { toBrandStats, type BrandStat } from "@/lib/domain/equipment";

/**
 * Brand figures from `equipment_brand_stats()`: live commissioned plants per
 * panel and per inverter brand. The office and supervisors only — anyone else
 * is refused by the function (42501). A failed read throws: the services
 * report must not show part of the figures as if they were all.
 */
export const equipmentRepository = {
  async brandStats(): Promise<BrandStat[]> {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("equipment_brand_stats");
    if (error) throw new Error(`Could not load the brand figures: ${error.message}`);
    return toBrandStats(data ?? []);
  },
};

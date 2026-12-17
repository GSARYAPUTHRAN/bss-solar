import { createClient } from "@/lib/supabase/server";
import {
  toBrandStats,
  toRecordedBrands,
  type BrandStat,
  type RecordedBrand,
} from "@/lib/domain/equipment";

/**
 * Brand figures and spellings. The office and supervisors only — anyone else
 * is refused by the functions (42501).
 */
export const equipmentRepository = {
  /**
   * `equipment_brand_stats()`: live commissioned plants per panel and per
   * inverter brand. A failed read throws: the services report must not show
   * part of the figures as if they were all.
   */
  async brandStats(): Promise<BrandStat[]> {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("equipment_brand_stats");
    if (error) throw new Error(`Could not load the brand figures: ${error.message}`);
    return toBrandStats(data ?? []);
  },

  /**
   * `equipment_brands()`: every panel and inverter brand on record, whatever
   * the plant's status — what a typed brand is matched against. A failed read
   * throws.
   */
  async brands(): Promise<RecordedBrand[]> {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("equipment_brands");
    if (error) throw new Error(`Could not load the recorded brands: ${error.message}`);
    return toRecordedBrands(data ?? []);
  },
};

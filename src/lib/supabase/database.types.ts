export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

export type Database = {
  graphql_public: {
    Tables: {
      [_ in never]: never;
    };
    Views: {
      [_ in never]: never;
    };
    Functions: {
      graphql: {
        Args: {
          extensions?: Json;
          operationName?: string;
          query?: string;
          variables?: Json;
        };
        Returns: Json;
      };
    };
    Enums: {
      [_ in never]: never;
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
  public: {
    Tables: {
      audit_log: {
        Row: {
          action: string | null;
          actor_id: string | null;
          actor_name: string | null;
          actor_role: string | null;
          at: string;
          changed: Json | null;
          id: number;
          ip: string | null;
          operation: string;
          record_id: string | null;
          record_label: string | null;
          sale_id: string | null;
          source: string;
          table_name: string;
          txid: number;
          user_agent: string | null;
          audit_row_hash: string | null;
        };
        ComputedFields: "audit_row_hash";
        Insert: {
          action?: string | null;
          actor_id?: string | null;
          actor_name?: string | null;
          actor_role?: string | null;
          at?: string;
          changed?: Json | null;
          id?: never;
          ip?: string | null;
          operation: string;
          record_id?: string | null;
          record_label?: string | null;
          sale_id?: string | null;
          source: string;
          table_name: string;
          txid?: number;
          user_agent?: string | null;
        };
        Update: {
          action?: string | null;
          actor_id?: string | null;
          actor_name?: string | null;
          actor_role?: string | null;
          at?: string;
          changed?: Json | null;
          id?: never;
          ip?: string | null;
          operation?: string;
          record_id?: string | null;
          record_label?: string | null;
          sale_id?: string | null;
          source?: string;
          table_name?: string;
          txid?: number;
          user_agent?: string | null;
        };
        Relationships: [];
      };
      audit_registry: {
        Row: {
          audited: boolean;
          exclude_columns: string[];
          reason: string;
          table_name: string;
        };
        ComputedFields: never;
        Insert: {
          audited: boolean;
          exclude_columns?: string[];
          reason: string;
          table_name: string;
        };
        Update: {
          audited?: boolean;
          exclude_columns?: string[];
          reason?: string;
          table_name?: string;
        };
        Relationships: [];
      };
      collection_followups: {
        Row: {
          created_at: string;
          created_by: string | null;
          id: string;
          next_followup_on: string | null;
          note: string | null;
          outcome: string;
          promised_on: string | null;
          request_id: string | null;
          work_order_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          created_by?: string | null;
          id?: string;
          next_followup_on?: string | null;
          note?: string | null;
          outcome: string;
          promised_on?: string | null;
          request_id?: string | null;
          work_order_id: string;
        };
        Update: {
          created_at?: string;
          created_by?: string | null;
          id?: string;
          next_followup_on?: string | null;
          note?: string | null;
          outcome?: string;
          promised_on?: string | null;
          request_id?: string | null;
          work_order_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "collection_followups_created_by_fkey";
            columns: ["created_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "collection_followups_work_order_id_fkey";
            columns: ["work_order_id"];
            isOneToOne: false;
            referencedRelation: "work_orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "collection_followups_work_order_id_fkey";
            columns: ["work_order_id"];
            isOneToOne: false;
            referencedRelation: "work_orders_list";
            referencedColumns: ["id"];
          },
        ];
      };
      coordinator_incentive_payments: {
        Row: {
          amount: number;
          coordinator_id: string;
          created_at: string;
          id: string;
          note: string | null;
          paid_on: string;
          recorded_by: string | null;
          request_id: string | null;
          updated_at: string;
          work_order_id: string;
        };
        ComputedFields: never;
        Insert: {
          amount: number;
          coordinator_id: string;
          created_at?: string;
          id?: string;
          note?: string | null;
          paid_on: string;
          recorded_by?: string | null;
          request_id?: string | null;
          updated_at?: string;
          work_order_id: string;
        };
        Update: {
          amount?: number;
          coordinator_id?: string;
          created_at?: string;
          id?: string;
          note?: string | null;
          paid_on?: string;
          recorded_by?: string | null;
          request_id?: string | null;
          updated_at?: string;
          work_order_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "coordinator_incentive_payments_incentive_fkey";
            columns: ["work_order_id", "coordinator_id"];
            isOneToOne: false;
            referencedRelation: "coordinator_incentives";
            referencedColumns: ["work_order_id", "coordinator_id"];
          },
          {
            foreignKeyName: "coordinator_incentive_payments_recorded_by_fkey";
            columns: ["recorded_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      coordinator_incentives: {
        Row: {
          amount: number | null;
          coordinator_id: string;
          created_at: string;
          paid_on: string | null;
          updated_at: string;
          updated_by: string | null;
          work_order_id: string;
        };
        ComputedFields: never;
        Insert: {
          amount?: number | null;
          coordinator_id: string;
          created_at?: string;
          paid_on?: string | null;
          updated_at?: string;
          updated_by?: string | null;
          work_order_id: string;
        };
        Update: {
          amount?: number | null;
          coordinator_id?: string;
          created_at?: string;
          paid_on?: string | null;
          updated_at?: string;
          updated_by?: string | null;
          work_order_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "coordinator_incentives_member_fkey";
            columns: ["work_order_id", "coordinator_id"];
            isOneToOne: true;
            referencedRelation: "work_order_coordinators";
            referencedColumns: ["work_order_id", "coordinator_id"];
          },
          {
            foreignKeyName: "coordinator_incentives_updated_by_fkey";
            columns: ["updated_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      deleted_records: {
        Row: {
          deleted_at: string;
          deleted_by: string | null;
          deleted_by_name: string | null;
          id: number;
          record_id: string;
          snapshot: NonNullable<Json>;
          table_name: string;
          tx: number;
        };
        ComputedFields: never;
        Insert: {
          deleted_at?: string;
          deleted_by?: string | null;
          deleted_by_name?: string | null;
          id?: never;
          record_id: string;
          snapshot: NonNullable<Json>;
          table_name: string;
          tx?: number;
        };
        Update: {
          deleted_at?: string;
          deleted_by?: string | null;
          deleted_by_name?: string | null;
          id?: never;
          record_id?: string;
          snapshot?: NonNullable<Json>;
          table_name?: string;
          tx?: number;
        };
        Relationships: [
          {
            foreignKeyName: "deleted_records_deleted_by_fkey";
            columns: ["deleted_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      notification_dedupe: {
        Row: {
          created_at: string;
          dedupe_key: string;
          recipient_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          dedupe_key: string;
          recipient_id: string;
        };
        Update: {
          created_at?: string;
          dedupe_key?: string;
          recipient_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "notification_dedupe_recipient_id_fkey";
            columns: ["recipient_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      notifications: {
        Row: {
          body: string | null;
          created_at: string;
          dedupe_key: string | null;
          id: string;
          link: string | null;
          read_at: string | null;
          recipient_id: string;
          title: string;
          type: string;
        };
        ComputedFields: never;
        Insert: {
          body?: string | null;
          created_at?: string;
          dedupe_key?: string | null;
          id?: string;
          link?: string | null;
          read_at?: string | null;
          recipient_id: string;
          title: string;
          type: string;
        };
        Update: {
          body?: string | null;
          created_at?: string;
          dedupe_key?: string | null;
          id?: string;
          link?: string | null;
          read_at?: string | null;
          recipient_id?: string;
          title?: string;
          type?: string;
        };
        Relationships: [
          {
            foreignKeyName: "notifications_recipient_id_fkey";
            columns: ["recipient_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      payments: {
        Row: {
          amount: number;
          created_at: string;
          id: string;
          legacy_slot: number | null;
          method: Database["public"]["Enums"]["payment_method"];
          notes: string | null;
          paid_by_office: boolean;
          paid_on: string;
          purpose: Database["public"]["Enums"]["payment_purpose"];
          recorded_by: string | null;
          reference: string | null;
          request_id: string | null;
          updated_at: string;
          work_order_id: string;
        };
        ComputedFields: never;
        Insert: {
          amount: number;
          created_at?: string;
          id?: string;
          legacy_slot?: number | null;
          method?: Database["public"]["Enums"]["payment_method"];
          notes?: string | null;
          paid_by_office?: boolean;
          paid_on: string;
          purpose?: Database["public"]["Enums"]["payment_purpose"];
          recorded_by?: string | null;
          reference?: string | null;
          request_id?: string | null;
          updated_at?: string;
          work_order_id: string;
        };
        Update: {
          amount?: number;
          created_at?: string;
          id?: string;
          legacy_slot?: number | null;
          method?: Database["public"]["Enums"]["payment_method"];
          notes?: string | null;
          paid_by_office?: boolean;
          paid_on?: string;
          purpose?: Database["public"]["Enums"]["payment_purpose"];
          recorded_by?: string | null;
          reference?: string | null;
          request_id?: string | null;
          updated_at?: string;
          work_order_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "payments_recorded_by_fkey";
            columns: ["recorded_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "payments_work_order_id_fkey";
            columns: ["work_order_id"];
            isOneToOne: false;
            referencedRelation: "work_orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "payments_work_order_id_fkey";
            columns: ["work_order_id"];
            isOneToOne: false;
            referencedRelation: "work_orders_list";
            referencedColumns: ["id"];
          },
        ];
      };
      profiles: {
        Row: {
          created_at: string;
          full_name: string;
          id: string;
          phone: string | null;
          role: Database["public"]["Enums"]["user_role"];
          roles: Database["public"]["Enums"]["user_role"][];
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          full_name: string;
          id: string;
          phone?: string | null;
          role?: Database["public"]["Enums"]["user_role"];
          roles?: Database["public"]["Enums"]["user_role"][];
        };
        Update: {
          created_at?: string;
          full_name?: string;
          id?: string;
          phone?: string | null;
          role?: Database["public"]["Enums"]["user_role"];
          roles?: Database["public"]["Enums"]["user_role"][];
        };
        Relationships: [];
      };
      project_milestones: {
        Row: {
          completed_at: string | null;
          completed_on: string | null;
          id: string;
          notes: string | null;
          project_id: string;
          sort_order: number;
          stage: Database["public"]["Enums"]["project_stage"];
          status: Database["public"]["Enums"]["milestone_status"];
          updated_at: string | null;
          updated_by: string | null;
        };
        ComputedFields: never;
        Insert: {
          completed_at?: string | null;
          completed_on?: string | null;
          id?: string;
          notes?: string | null;
          project_id: string;
          sort_order: number;
          stage: Database["public"]["Enums"]["project_stage"];
          status?: Database["public"]["Enums"]["milestone_status"];
          updated_at?: string | null;
          updated_by?: string | null;
        };
        Update: {
          completed_at?: string | null;
          completed_on?: string | null;
          id?: string;
          notes?: string | null;
          project_id?: string;
          sort_order?: number;
          stage?: Database["public"]["Enums"]["project_stage"];
          status?: Database["public"]["Enums"]["milestone_status"];
          updated_at?: string | null;
          updated_by?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "project_milestones_project_id_fkey";
            columns: ["project_id"];
            isOneToOne: false;
            referencedRelation: "projects";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "project_milestones_project_id_fkey";
            columns: ["project_id"];
            isOneToOne: false;
            referencedRelation: "projects_list";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "project_milestones_project_id_fkey";
            columns: ["project_id"];
            isOneToOne: false;
            referencedRelation: "ticket_project_options";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "project_milestones_project_id_fkey";
            columns: ["project_id"];
            isOneToOne: false;
            referencedRelation: "work_orders_list";
            referencedColumns: ["project_id"];
          },
          {
            foreignKeyName: "project_milestones_updated_by_fkey";
            columns: ["updated_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      projects: {
        Row: {
          battery_brand: string | null;
          battery_capacity: string | null;
          battery_count: number | null;
          battery_model: string | null;
          cancellation:
            | Database["public"]["Enums"]["project_cancellation"]
            | null;
          cancellation_remarks: string | null;
          cancelled_by: string | null;
          cancelled_on: string | null;
          completed_at: string | null;
          coordinator_id: string;
          coordinator_incentive: number | null;
          created_at: string;
          current_stage: Database["public"]["Enums"]["project_stage"];
          documents_handed_over_before_tracking: boolean;
          documents_handed_over_by: string | null;
          documents_handed_over_on: string | null;
          documents_note: string | null;
          feasibility_date: string | null;
          has_battery: boolean | null;
          id: string;
          incentive_paid_on: string | null;
          inverter_brand: string | null;
          inverter_model: string | null;
          is_completed: boolean;
          panel_brand: string | null;
          panel_count: number | null;
          panel_model: string | null;
          stage_entered_at: string;
          started_at: string;
          system_type: string | null;
          updated_at: string;
          work_order_id: string;
        };
        ComputedFields: never;
        Insert: {
          battery_brand?: string | null;
          battery_capacity?: string | null;
          battery_count?: number | null;
          battery_model?: string | null;
          cancellation?:
            | Database["public"]["Enums"]["project_cancellation"]
            | null;
          cancellation_remarks?: string | null;
          cancelled_by?: string | null;
          cancelled_on?: string | null;
          completed_at?: string | null;
          coordinator_id: string;
          coordinator_incentive?: number | null;
          created_at?: string;
          current_stage?: Database["public"]["Enums"]["project_stage"];
          documents_handed_over_before_tracking?: boolean;
          documents_handed_over_by?: string | null;
          documents_handed_over_on?: string | null;
          documents_note?: string | null;
          feasibility_date?: string | null;
          has_battery?: boolean | null;
          id?: string;
          incentive_paid_on?: string | null;
          inverter_brand?: string | null;
          inverter_model?: string | null;
          is_completed?: boolean;
          panel_brand?: string | null;
          panel_count?: number | null;
          panel_model?: string | null;
          stage_entered_at?: string;
          started_at?: string;
          system_type?: string | null;
          updated_at?: string;
          work_order_id: string;
        };
        Update: {
          battery_brand?: string | null;
          battery_capacity?: string | null;
          battery_count?: number | null;
          battery_model?: string | null;
          cancellation?:
            | Database["public"]["Enums"]["project_cancellation"]
            | null;
          cancellation_remarks?: string | null;
          cancelled_by?: string | null;
          cancelled_on?: string | null;
          completed_at?: string | null;
          coordinator_id?: string;
          coordinator_incentive?: number | null;
          created_at?: string;
          current_stage?: Database["public"]["Enums"]["project_stage"];
          documents_handed_over_before_tracking?: boolean;
          documents_handed_over_by?: string | null;
          documents_handed_over_on?: string | null;
          documents_note?: string | null;
          feasibility_date?: string | null;
          has_battery?: boolean | null;
          id?: string;
          incentive_paid_on?: string | null;
          inverter_brand?: string | null;
          inverter_model?: string | null;
          is_completed?: boolean;
          panel_brand?: string | null;
          panel_count?: number | null;
          panel_model?: string | null;
          stage_entered_at?: string;
          started_at?: string;
          system_type?: string | null;
          updated_at?: string;
          work_order_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "projects_cancelled_by_fkey";
            columns: ["cancelled_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "projects_coordinator_id_fkey";
            columns: ["coordinator_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "projects_documents_handed_over_by_fkey";
            columns: ["documents_handed_over_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "projects_work_order_id_fkey";
            columns: ["work_order_id"];
            isOneToOne: true;
            referencedRelation: "work_orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "projects_work_order_id_fkey";
            columns: ["work_order_id"];
            isOneToOne: true;
            referencedRelation: "work_orders_list";
            referencedColumns: ["id"];
          },
        ];
      };
      push_subscriptions: {
        Row: {
          auth: string;
          created_at: string;
          endpoint: string;
          id: string;
          last_seen_at: string;
          p256dh: string;
          user_agent: string | null;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          auth: string;
          created_at?: string;
          endpoint: string;
          id?: string;
          last_seen_at?: string;
          p256dh: string;
          user_agent?: string | null;
          user_id: string;
        };
        Update: {
          auth?: string;
          created_at?: string;
          endpoint?: string;
          id?: string;
          last_seen_at?: string;
          p256dh?: string;
          user_agent?: string | null;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "push_subscriptions_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      service_plants: {
        Row: {
          address: string | null;
          battery_brand: string | null;
          battery_capacity: string | null;
          battery_count: number | null;
          battery_model: string | null;
          client_name: string;
          client_phone: string | null;
          consumer_number: string | null;
          created_at: string;
          created_by: string | null;
          has_battery: boolean | null;
          id: string;
          installed_on: string | null;
          installer: string | null;
          inverter_brand: string | null;
          inverter_model: string | null;
          kseb_section: string | null;
          location_url: string | null;
          notes: string | null;
          panel_brand: string | null;
          panel_count: number | null;
          panel_model: string | null;
          plant_capacity: string | null;
          system_type: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          address?: string | null;
          battery_brand?: string | null;
          battery_capacity?: string | null;
          battery_count?: number | null;
          battery_model?: string | null;
          client_name: string;
          client_phone?: string | null;
          consumer_number?: string | null;
          created_at?: string;
          created_by?: string | null;
          has_battery?: boolean | null;
          id?: string;
          installed_on?: string | null;
          installer?: string | null;
          inverter_brand?: string | null;
          inverter_model?: string | null;
          kseb_section?: string | null;
          location_url?: string | null;
          notes?: string | null;
          panel_brand?: string | null;
          panel_count?: number | null;
          panel_model?: string | null;
          plant_capacity?: string | null;
          system_type?: string | null;
          updated_at?: string;
        };
        Update: {
          address?: string | null;
          battery_brand?: string | null;
          battery_capacity?: string | null;
          battery_count?: number | null;
          battery_model?: string | null;
          client_name?: string;
          client_phone?: string | null;
          consumer_number?: string | null;
          created_at?: string;
          created_by?: string | null;
          has_battery?: boolean | null;
          id?: string;
          installed_on?: string | null;
          installer?: string | null;
          inverter_brand?: string | null;
          inverter_model?: string | null;
          kseb_section?: string | null;
          location_url?: string | null;
          notes?: string | null;
          panel_brand?: string | null;
          panel_count?: number | null;
          panel_model?: string | null;
          plant_capacity?: string | null;
          system_type?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "service_plants_created_by_fkey";
            columns: ["created_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      service_tickets: {
        Row: {
          action_taken: string | null;
          amc_charge: number | null;
          approval: Database["public"]["Enums"]["ticket_approval"];
          approval_at: string | null;
          approval_by: string | null;
          assigned_to: string | null;
          bat_bank_nos: number | null;
          bat_capacity_ah: string | null;
          bat_make: string | null;
          bat_model: string | null;
          bat_qty: number | null;
          battery_voltage: string | null;
          battery_water_level: string | null;
          charging_current: string | null;
          closed_at: string | null;
          cost_of_spares: number | null;
          created_at: string;
          created_by: string | null;
          defects_found: string | null;
          id: string;
          mppt_readings: Json | null;
          nature_of_complaint: string | null;
          project_id: string | null;
          rejection_reason: string | null;
          request_id: string | null;
          scheduled_date: string | null;
          service_charge: number | null;
          service_date: string | null;
          service_plant_id: string | null;
          spv_make: string | null;
          spv_module_capacity: string | null;
          spv_no_of_strings: number | null;
          spv_string_readings: Json | null;
          spv_total_nos: number | null;
          spv_total_watts: number | null;
          spv_voc: string | null;
          status: Database["public"]["Enums"]["ticket_status"];
          sys_capacity: string | null;
          sys_loading_capacity: string | null;
          sys_make: string | null;
          sys_model: string | null;
          sys_serial_no: string | null;
          ticket_no: string | null;
          ticket_type: Database["public"]["Enums"]["ticket_type"];
          total: number | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          action_taken?: string | null;
          amc_charge?: number | null;
          approval?: Database["public"]["Enums"]["ticket_approval"];
          approval_at?: string | null;
          approval_by?: string | null;
          assigned_to?: string | null;
          bat_bank_nos?: number | null;
          bat_capacity_ah?: string | null;
          bat_make?: string | null;
          bat_model?: string | null;
          bat_qty?: number | null;
          battery_voltage?: string | null;
          battery_water_level?: string | null;
          charging_current?: string | null;
          closed_at?: string | null;
          cost_of_spares?: number | null;
          created_at?: string;
          created_by?: string | null;
          defects_found?: string | null;
          id?: string;
          mppt_readings?: Json | null;
          nature_of_complaint?: string | null;
          project_id?: string | null;
          rejection_reason?: string | null;
          request_id?: string | null;
          scheduled_date?: string | null;
          service_charge?: number | null;
          service_date?: string | null;
          service_plant_id?: string | null;
          spv_make?: string | null;
          spv_module_capacity?: string | null;
          spv_no_of_strings?: number | null;
          spv_string_readings?: Json | null;
          spv_total_nos?: number | null;
          spv_total_watts?: number | null;
          spv_voc?: string | null;
          status?: Database["public"]["Enums"]["ticket_status"];
          sys_capacity?: string | null;
          sys_loading_capacity?: string | null;
          sys_make?: string | null;
          sys_model?: string | null;
          sys_serial_no?: string | null;
          ticket_no?: string | null;
          ticket_type?: Database["public"]["Enums"]["ticket_type"];
          total?: number | null;
          updated_at?: string;
        };
        Update: {
          action_taken?: string | null;
          amc_charge?: number | null;
          approval?: Database["public"]["Enums"]["ticket_approval"];
          approval_at?: string | null;
          approval_by?: string | null;
          assigned_to?: string | null;
          bat_bank_nos?: number | null;
          bat_capacity_ah?: string | null;
          bat_make?: string | null;
          bat_model?: string | null;
          bat_qty?: number | null;
          battery_voltage?: string | null;
          battery_water_level?: string | null;
          charging_current?: string | null;
          closed_at?: string | null;
          cost_of_spares?: number | null;
          created_at?: string;
          created_by?: string | null;
          defects_found?: string | null;
          id?: string;
          mppt_readings?: Json | null;
          nature_of_complaint?: string | null;
          project_id?: string | null;
          rejection_reason?: string | null;
          request_id?: string | null;
          scheduled_date?: string | null;
          service_charge?: number | null;
          service_date?: string | null;
          service_plant_id?: string | null;
          spv_make?: string | null;
          spv_module_capacity?: string | null;
          spv_no_of_strings?: number | null;
          spv_string_readings?: Json | null;
          spv_total_nos?: number | null;
          spv_total_watts?: number | null;
          spv_voc?: string | null;
          status?: Database["public"]["Enums"]["ticket_status"];
          sys_capacity?: string | null;
          sys_loading_capacity?: string | null;
          sys_make?: string | null;
          sys_model?: string | null;
          sys_serial_no?: string | null;
          ticket_no?: string | null;
          ticket_type?: Database["public"]["Enums"]["ticket_type"];
          total?: number | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "service_tickets_approval_by_fkey";
            columns: ["approval_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "service_tickets_assigned_to_fkey";
            columns: ["assigned_to"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "service_tickets_created_by_fkey";
            columns: ["created_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "service_tickets_project_id_fkey";
            columns: ["project_id"];
            isOneToOne: false;
            referencedRelation: "projects";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "service_tickets_project_id_fkey";
            columns: ["project_id"];
            isOneToOne: false;
            referencedRelation: "projects_list";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "service_tickets_project_id_fkey";
            columns: ["project_id"];
            isOneToOne: false;
            referencedRelation: "ticket_project_options";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "service_tickets_project_id_fkey";
            columns: ["project_id"];
            isOneToOne: false;
            referencedRelation: "work_orders_list";
            referencedColumns: ["project_id"];
          },
          {
            foreignKeyName: "service_tickets_service_plant_id_fkey";
            columns: ["service_plant_id"];
            isOneToOne: false;
            referencedRelation: "service_plants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "service_tickets_service_plant_id_fkey";
            columns: ["service_plant_id"];
            isOneToOne: false;
            referencedRelation: "service_plants_list";
            referencedColumns: ["id"];
          },
        ];
      };
      work_order_coordinators: {
        Row: {
          added_by: string | null;
          coordinator_id: string;
          created_at: string;
          sort_order: number;
          work_order_id: string;
        };
        ComputedFields: never;
        Insert: {
          added_by?: string | null;
          coordinator_id: string;
          created_at?: string;
          sort_order: number;
          work_order_id: string;
        };
        Update: {
          added_by?: string | null;
          coordinator_id?: string;
          created_at?: string;
          sort_order?: number;
          work_order_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "work_order_coordinators_added_by_fkey";
            columns: ["added_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "work_order_coordinators_coordinator_id_fkey";
            columns: ["coordinator_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "work_order_coordinators_work_order_id_fkey";
            columns: ["work_order_id"];
            isOneToOne: false;
            referencedRelation: "work_orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "work_order_coordinators_work_order_id_fkey";
            columns: ["work_order_id"];
            isOneToOne: false;
            referencedRelation: "work_orders_list";
            referencedColumns: ["id"];
          },
        ];
      };
      work_orders: {
        Row: {
          address: string | null;
          advance_amount: number | null;
          advance_method: Database["public"]["Enums"]["payment_method"] | null;
          advance_paid_on: string | null;
          advance_reference: string | null;
          client_name: string;
          client_phone: string | null;
          consumer_number: string | null;
          coordinator_id: string;
          created_at: string;
          feasibility_date: string | null;
          financing_type: Database["public"]["Enums"]["financing_type"];
          id: string;
          kseb_section: string | null;
          loan_bank_name: string | null;
          loan_handled_by: string | null;
          location_url: string | null;
          notes: string | null;
          order_date: string;
          plan_type: Database["public"]["Enums"]["plan_type"];
          plant_capacity: string;
          plant_capacity_kw: number | null;
          site_survey_on: string | null;
          status: Database["public"]["Enums"]["work_order_status"];
          system_type: string | null;
          total_cost: number;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          address?: string | null;
          advance_amount?: number | null;
          advance_method?: Database["public"]["Enums"]["payment_method"] | null;
          advance_paid_on?: string | null;
          advance_reference?: string | null;
          client_name: string;
          client_phone?: string | null;
          consumer_number?: string | null;
          coordinator_id: string;
          created_at?: string;
          feasibility_date?: string | null;
          financing_type?: Database["public"]["Enums"]["financing_type"];
          id?: string;
          kseb_section?: string | null;
          loan_bank_name?: string | null;
          loan_handled_by?: string | null;
          location_url?: string | null;
          notes?: string | null;
          order_date?: string;
          plan_type?: Database["public"]["Enums"]["plan_type"];
          plant_capacity: string;
          plant_capacity_kw?: never;
          site_survey_on?: string | null;
          status?: Database["public"]["Enums"]["work_order_status"];
          system_type?: string | null;
          total_cost?: number;
          updated_at?: string;
        };
        Update: {
          address?: string | null;
          advance_amount?: number | null;
          advance_method?: Database["public"]["Enums"]["payment_method"] | null;
          advance_paid_on?: string | null;
          advance_reference?: string | null;
          client_name?: string;
          client_phone?: string | null;
          consumer_number?: string | null;
          coordinator_id?: string;
          created_at?: string;
          feasibility_date?: string | null;
          financing_type?: Database["public"]["Enums"]["financing_type"];
          id?: string;
          kseb_section?: string | null;
          loan_bank_name?: string | null;
          loan_handled_by?: string | null;
          location_url?: string | null;
          notes?: string | null;
          order_date?: string;
          plan_type?: Database["public"]["Enums"]["plan_type"];
          plant_capacity?: string;
          plant_capacity_kw?: never;
          site_survey_on?: string | null;
          status?: Database["public"]["Enums"]["work_order_status"];
          system_type?: string | null;
          total_cost?: number;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "work_orders_coordinator_id_fkey";
            columns: ["coordinator_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
    };
    Views: {
      collection_followups_latest: {
        Row: {
          created_at: string | null;
          created_by: string | null;
          created_by_name: string | null;
          followups: number | null;
          id: string | null;
          next_followup_on: string | null;
          note: string | null;
          outcome: string | null;
          promised_on: string | null;
          work_order_id: string | null;
        };
        ComputedFields: never;
        Relationships: [
          {
            foreignKeyName: "collection_followups_created_by_fkey";
            columns: ["created_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "collection_followups_work_order_id_fkey";
            columns: ["work_order_id"];
            isOneToOne: false;
            referencedRelation: "work_orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "collection_followups_work_order_id_fkey";
            columns: ["work_order_id"];
            isOneToOne: false;
            referencedRelation: "work_orders_list";
            referencedColumns: ["id"];
          },
        ];
      };
      projects_list: {
        Row: {
          address: string | null;
          advance_amount: number | null;
          amount_received: number | null;
          balance_due: number | null;
          cancellation:
            | Database["public"]["Enums"]["project_cancellation"]
            | null;
          cancellation_remarks: string | null;
          cancelled_on: string | null;
          client_name: string | null;
          client_phone: string | null;
          client_phone_digits: string | null;
          completed_at: string | null;
          consumer_digits: string | null;
          consumer_key: string | null;
          consumer_number: string | null;
          coordinator_id: string | null;
          coordinator_ids: string[] | null;
          coordinator_incentive: number | null;
          coordinator_name: string | null;
          coordinator_names: string[] | null;
          created_at: string | null;
          current_stage: Database["public"]["Enums"]["project_stage"] | null;
          days_in_stage: number | null;
          documents_handed_over_before_tracking: boolean | null;
          documents_handed_over_on: string | null;
          documents_pending: boolean | null;
          feasibility_date: string | null;
          feasibility_days_left: number | null;
          feasibility_expired: boolean | null;
          feasibility_extension_cost: number | null;
          feasibility_periods: number | null;
          feasibility_renewals: number | null;
          feasibility_valid_until: string | null;
          financing_type: Database["public"]["Enums"]["financing_type"] | null;
          id: string | null;
          incentive_count: number | null;
          incentive_paid: number | null;
          incentive_paid_coordinator_ids: string[] | null;
          incentive_paid_on: string | null;
          incentive_total: number | null;
          incentive_unpaid: number | null;
          incentive_unpaid_coordinator_ids: string[] | null;
          incentive_unpaid_count: number | null;
          inverter_brand: string | null;
          is_completed: boolean | null;
          kseb_fees_by_office: number | null;
          kseb_fees_collected: number | null;
          kseb_section: string | null;
          last_payment_on: string | null;
          loan_bank_name: string | null;
          location_url: string | null;
          milestones_done: number | null;
          milestones_total: number | null;
          panel_brand: string | null;
          payment_count: number | null;
          payment_pending: boolean | null;
          payments_total: number | null;
          plan_type: Database["public"]["Enums"]["plan_type"] | null;
          plant_capacity: string | null;
          plant_capacity_kw: number | null;
          refunded_total: number | null;
          stage_entered_at: string | null;
          started_at: string | null;
          total_cost: number | null;
          work_order_id: string | null;
          written_off_total: number | null;
        };
        ComputedFields: never;
        Relationships: [
          {
            foreignKeyName: "projects_coordinator_id_fkey";
            columns: ["coordinator_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "projects_work_order_id_fkey";
            columns: ["work_order_id"];
            isOneToOne: true;
            referencedRelation: "work_orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "projects_work_order_id_fkey";
            columns: ["work_order_id"];
            isOneToOne: true;
            referencedRelation: "work_orders_list";
            referencedColumns: ["id"];
          },
        ];
      };
      service_plants_list: {
        Row: {
          address: string | null;
          battery_brand: string | null;
          battery_capacity: string | null;
          battery_count: number | null;
          battery_model: string | null;
          client_name: string | null;
          client_phone: string | null;
          client_phone_digits: string | null;
          consumer_digits: string | null;
          consumer_key: string | null;
          consumer_number: string | null;
          created_at: string | null;
          created_by: string | null;
          has_battery: boolean | null;
          id: string | null;
          installed_on: string | null;
          installer: string | null;
          inverter_brand: string | null;
          inverter_model: string | null;
          kseb_section: string | null;
          last_ticket_at: string | null;
          last_visit_on: string | null;
          location_url: string | null;
          notes: string | null;
          open_ticket_no: string | null;
          open_tickets: number | null;
          panel_brand: string | null;
          panel_count: number | null;
          panel_model: string | null;
          plant_capacity: string | null;
          system_type: string | null;
          tickets_total: number | null;
          updated_at: string | null;
        };
        ComputedFields: never;
        Relationships: [
          {
            foreignKeyName: "service_plants_created_by_fkey";
            columns: ["created_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      service_tickets_list: {
        Row: {
          address: string | null;
          approval: Database["public"]["Enums"]["ticket_approval"] | null;
          approval_at: string | null;
          approval_by: string | null;
          approval_by_name: string | null;
          assigned_to: string | null;
          assignee_name: string | null;
          battery_brand: string | null;
          battery_capacity: string | null;
          battery_count: number | null;
          battery_model: string | null;
          client_name: string | null;
          client_phone: string | null;
          client_phone_digits: string | null;
          closed_at: string | null;
          commissioned_on: string | null;
          consumer_digits: string | null;
          consumer_key: string | null;
          consumer_number: string | null;
          created_at: string | null;
          created_by: string | null;
          created_by_name: string | null;
          has_battery: boolean | null;
          id: string | null;
          installer: string | null;
          inverter_brand: string | null;
          inverter_model: string | null;
          kseb_section: string | null;
          location_url: string | null;
          panel_brand: string | null;
          panel_count: number | null;
          panel_model: string | null;
          plan_type: Database["public"]["Enums"]["plan_type"] | null;
          plant_capacity: string | null;
          project_id: string | null;
          rejection_reason: string | null;
          scheduled_date: string | null;
          service_date: string | null;
          service_plant_id: string | null;
          site_completed: boolean | null;
          site_kind: string | null;
          status: Database["public"]["Enums"]["ticket_status"] | null;
          system_type: string | null;
          ticket_no: string | null;
          ticket_type: Database["public"]["Enums"]["ticket_type"] | null;
          total: number | null;
          updated_at: string | null;
        };
        ComputedFields: never;
        Relationships: [
          {
            foreignKeyName: "service_tickets_approval_by_fkey";
            columns: ["approval_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "service_tickets_assigned_to_fkey";
            columns: ["assigned_to"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "service_tickets_created_by_fkey";
            columns: ["created_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "service_tickets_project_id_fkey";
            columns: ["project_id"];
            isOneToOne: false;
            referencedRelation: "projects";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "service_tickets_project_id_fkey";
            columns: ["project_id"];
            isOneToOne: false;
            referencedRelation: "projects_list";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "service_tickets_project_id_fkey";
            columns: ["project_id"];
            isOneToOne: false;
            referencedRelation: "ticket_project_options";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "service_tickets_project_id_fkey";
            columns: ["project_id"];
            isOneToOne: false;
            referencedRelation: "work_orders_list";
            referencedColumns: ["project_id"];
          },
          {
            foreignKeyName: "service_tickets_service_plant_id_fkey";
            columns: ["service_plant_id"];
            isOneToOne: false;
            referencedRelation: "service_plants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "service_tickets_service_plant_id_fkey";
            columns: ["service_plant_id"];
            isOneToOne: false;
            referencedRelation: "service_plants_list";
            referencedColumns: ["id"];
          },
        ];
      };
      ticket_project_options: {
        Row: {
          address: string | null;
          cancellation:
            | Database["public"]["Enums"]["project_cancellation"]
            | null;
          client_name: string | null;
          client_phone: string | null;
          id: string | null;
          is_completed: boolean | null;
          plant_capacity: string | null;
        };
        ComputedFields: never;
        Relationships: [];
      };
      ticket_site_options: {
        Row: {
          address: string | null;
          cancellation:
            | Database["public"]["Enums"]["project_cancellation"]
            | null;
          client_name: string | null;
          client_phone: string | null;
          client_phone_digits: string | null;
          consumer_digits: string | null;
          consumer_key: string | null;
          consumer_number: string | null;
          id: string | null;
          is_completed: boolean | null;
          kind: string | null;
          kseb_section: string | null;
          open_ticket_no: string | null;
          open_tickets: number | null;
          pending_ticket_id: string | null;
          pending_ticket_no: string | null;
          plant_capacity: string | null;
        };
        ComputedFields: never;
        Relationships: [];
      };
      work_orders_list: {
        Row: {
          address: string | null;
          advance_amount: number | null;
          amount_received: number | null;
          balance_due: number | null;
          cancellation:
            | Database["public"]["Enums"]["project_cancellation"]
            | null;
          cancelled_on: string | null;
          client_name: string | null;
          client_phone: string | null;
          client_phone_digits: string | null;
          consumer_digits: string | null;
          consumer_key: string | null;
          consumer_number: string | null;
          coordinator_id: string | null;
          coordinator_ids: string[] | null;
          coordinator_name: string | null;
          coordinator_names: string[] | null;
          created_at: string | null;
          current_stage: Database["public"]["Enums"]["project_stage"] | null;
          feasibility_date: string | null;
          feasibility_days_left: number | null;
          financing_type: Database["public"]["Enums"]["financing_type"] | null;
          id: string | null;
          is_completed: boolean | null;
          kseb_fees_by_office: number | null;
          kseb_fees_collected: number | null;
          kseb_section: string | null;
          last_payment_on: string | null;
          loan_bank_name: string | null;
          loan_handled_by: string | null;
          location_url: string | null;
          notes: string | null;
          order_date: string | null;
          payment_count: number | null;
          payments_total: number | null;
          plan_type: Database["public"]["Enums"]["plan_type"] | null;
          plant_capacity: string | null;
          plant_capacity_kw: number | null;
          project_id: string | null;
          refunded_total: number | null;
          status: Database["public"]["Enums"]["work_order_status"] | null;
          system_type: string | null;
          total_cost: number | null;
          updated_at: string | null;
          written_off_total: number | null;
        };
        ComputedFields: never;
        Relationships: [
          {
            foreignKeyName: "work_orders_coordinator_id_fkey";
            columns: ["coordinator_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
    };
    Functions: {
      account_directory: {
        Args: Record<PropertyKey, never>;
        Returns: {
          email: string;
          full_name: string;
          id: string;
          role: Database["public"]["Enums"]["user_role"];
        }[];
      };
      approve_ticket_request: {
        Args: {
          p_assigned_to?: string;
          p_scheduled_date?: string;
          p_ticket_id: string;
          p_was_rejected?: boolean;
        };
        Returns: undefined;
      };
      audit_attach: {
        Args: { p_exclude?: string[]; p_reason?: string; p_table: string };
        Returns: undefined;
      };
      audit_caller_ip: { Args: { p_headers: Json }; Returns: string };
      audit_conflict_entries: {
        Args: {
          p_from: string;
          p_limit?: number;
          p_tables?: string[];
          p_to?: string;
        };
        Returns: {
          action: string;
          actor_id: string;
          actor_name: string;
          actor_role: string;
          at: string;
          changed: Json;
          id: number;
          ip: string;
          operation: string;
          record_id: string;
          record_label: string;
          sale_id: string;
          source: string;
          table_name: string;
          txid: number;
          user_agent: string;
        }[];
      };
      audit_drop_month: {
        Args: { p_confirm: string; p_keep_months?: number; p_month: string };
        Returns: number;
      };
      audit_ensure_partitions: {
        Args: { p_months_ahead?: number };
        Returns: Json;
      };
      audit_exempt: {
        Args: { p_reason: string; p_table: string };
        Returns: undefined;
      };
      audit_label: {
        Args: { p_row: Json; p_table: string };
        Returns: Record<string, unknown>;
      };
      audit_month_export: {
        Args: { p_month: string };
        Returns: {
          action: string | null;
          actor_id: string | null;
          actor_name: string | null;
          actor_role: string | null;
          at: string;
          changed: Json | null;
          id: number;
          ip: string | null;
          operation: string;
          record_id: string | null;
          record_label: string | null;
          sale_id: string | null;
          source: string;
          table_name: string;
          txid: number;
          user_agent: string | null;
        }[];
        SetofOptions: {
          from: "*";
          to: "audit_log";
          isOneToOne: false;
          isSetofReturn: true;
        };
      };
      audit_request_address: {
        Args: Record<PropertyKey, never>;
        Returns: Json;
      };
      audit_row_hash: {
        Args: {
          r: Omit<
            Database["public"]["Tables"]["audit_log"]["Row"],
            Database["public"]["Tables"]["audit_log"]["ComputedFields"]
          >;
        };
        Returns: string;
      };
      audit_search: {
        Args: {
          p_actor?: string;
          p_before_at?: string;
          p_before_id?: number;
          p_from?: string;
          p_hash?: boolean;
          p_limit?: number;
          p_no_actor?: boolean;
          p_operations?: string[];
          p_q?: string;
          p_record?: string;
          p_sale?: string;
          p_table?: string;
          p_tables?: string[];
          p_to?: string;
        };
        Returns: {
          action: string;
          actor_id: string;
          actor_name: string;
          actor_role: string;
          at: string;
          changed: Json;
          id: number;
          ip: string;
          operation: string;
          record_id: string;
          record_label: string;
          row_hash: string;
          sale_id: string;
          source: string;
          table_name: string;
          txid: number;
          user_agent: string;
        }[];
      };
      audit_set_actor: {
        Args: { p_actor: string; p_source?: string };
        Returns: undefined;
      };
      audit_user_summary: {
        Args: { p_actor: string; p_from?: string; p_to?: string };
        Returns: {
          n: number;
          operation: string;
          table_name: string;
        }[];
      };
      can_delete: { Args: Record<PropertyKey, never>; Returns: boolean };
      can_manage_tickets: {
        Args: Record<PropertyKey, never>;
        Returns: boolean;
      };
      canonical_roles: {
        Args: { p_roles: Database["public"]["Enums"]["user_role"][] };
        Returns: Database["public"]["Enums"]["user_role"][];
      };
      collection_followups_due: {
        Args: Record<PropertyKey, never>;
        Returns: {
          due_today: number;
          overdue: number;
        }[];
      };
      consumer_key: { Args: { p_number: string }; Returns: string };
      coordinator_directory: {
        Args: Record<PropertyKey, never>;
        Returns: {
          full_name: string;
          id: string;
          role: Database["public"]["Enums"]["user_role"];
        }[];
      };
      current_user_role: {
        Args: Record<PropertyKey, never>;
        Returns: Database["public"]["Enums"]["user_role"];
      };
      dashboard_metrics: {
        Args: Record<PropertyKey, never>;
        Returns: {
          active_projects: number;
          approved_pipeline: number;
          cancelled_projects: number;
          commissioned: number;
          commissioned_unpaid: number;
          documents_pending: number;
          feasibility_expired: number;
          feasibility_expiring: number;
          feasibility_extension_cost: number;
          incentive_pending: number;
          open_tickets: number;
          outstanding_amount: number;
          pending_approvals: number;
          refunded_projects: number;
          ticket_requests_pending: number;
          total_work_orders: number;
        }[];
      };
      delete_coordinator_incentive: {
        Args: { p_coordinator_id: string; p_work_order_id: string };
        Returns: undefined;
      };
      delete_work_orders: { Args: { p_ids: string[] }; Returns: string[] };
      digits_only: { Args: { p_value: string }; Returns: string };
      end_user_sessions: { Args: { p_user: string }; Returns: number };
      engineer_tickets: {
        Args: Record<PropertyKey, never>;
        Returns: {
          address: string;
          battery_brand: string;
          battery_capacity: string;
          battery_count: number;
          battery_model: string;
          client_name: string;
          client_phone: string;
          client_phone_digits: string;
          commissioned_on: string;
          consumer_digits: string;
          consumer_key: string;
          consumer_number: string;
          created_at: string;
          has_battery: boolean;
          id: string;
          installer: string;
          inverter_brand: string;
          inverter_model: string;
          kseb_section: string;
          location_url: string;
          nature_of_complaint: string;
          panel_brand: string;
          panel_count: number;
          panel_model: string;
          plan_type: Database["public"]["Enums"]["plan_type"];
          plant_capacity: string;
          project_id: string;
          scheduled_date: string;
          service_date: string;
          service_plant_id: string;
          site_completed: boolean;
          site_kind: string;
          status: Database["public"]["Enums"]["ticket_status"];
          system_type: string;
          ticket_no: string;
          ticket_type: Database["public"]["Enums"]["ticket_type"];
        }[];
      };
      equipment_brand_stats: {
        Args: Record<PropertyKey, never>;
        Returns: {
          brand: string;
          kind: string;
          plants: number;
        }[];
      };
      equipment_brands: {
        Args: Record<PropertyKey, never>;
        Returns: {
          brand: string;
          kind: string;
        }[];
      };
      feasibility_periods: {
        Args: { p_as_of: string; p_started: string };
        Returns: number;
      };
      feasibility_renewal_fee: {
        Args: Record<PropertyKey, never>;
        Returns: number;
      };
      feasibility_validity_days: {
        Args: Record<PropertyKey, never>;
        Returns: number;
      };
      feasibility_warning_days: {
        Args: Record<PropertyKey, never>;
        Returns: number;
      };
      fill_site_equipment: {
        Args: { p_inverter?: string; p_panel?: string; p_ticket_id: string };
        Returns: {
          inverter_brand: string;
          panel_brand: string;
        }[];
      };
      first_coordinator: { Args: { p_work_order_id: string }; Returns: string };
      import_projects: {
        Args: {
          p_default_coordinator: string;
          p_rows: Json;
          p_skip_existing?: boolean;
        };
        Returns: {
          message: string;
          row_no: number;
          status: string;
          work_order_id: string;
        }[];
      };
      incentive_paid: {
        Args: { p_coordinator_id: string; p_work_order_id: string };
        Returns: number;
      };
      incentive_paid_date: {
        Args: {
          p_amount: number;
          p_coordinator_id: string;
          p_work_order_id: string;
        };
        Returns: string;
      };
      incentive_summary: {
        Args: { p_coordinator?: string };
        Returns: {
          paid: number;
          pending: number;
          pending_projects: number;
          projects: number;
          total: number;
        }[];
      };
      insert_notifications: {
        Args: { p_rows: Json };
        Returns: {
          id: string;
          recipient_id: string;
        }[];
      };
      is_admin: { Args: Record<PropertyKey, never>; Returns: boolean };
      is_service_engineer: {
        Args: Record<PropertyKey, never>;
        Returns: boolean;
      };
      is_superadmin: { Args: Record<PropertyKey, never>; Returns: boolean };
      is_supervisor: { Args: Record<PropertyKey, never>; Returns: boolean };
      ist_today: { Args: Record<PropertyKey, never>; Returns: string };
      loan_handler_names: {
        Args: Record<PropertyKey, never>;
        Returns: string[];
      };
      lock_ticket_request: {
        Args: { p_ticket_id: string };
        Returns: {
          action_taken: string | null;
          amc_charge: number | null;
          approval: Database["public"]["Enums"]["ticket_approval"];
          approval_at: string | null;
          approval_by: string | null;
          assigned_to: string | null;
          bat_bank_nos: number | null;
          bat_capacity_ah: string | null;
          bat_make: string | null;
          bat_model: string | null;
          bat_qty: number | null;
          battery_voltage: string | null;
          battery_water_level: string | null;
          charging_current: string | null;
          closed_at: string | null;
          cost_of_spares: number | null;
          created_at: string;
          created_by: string | null;
          defects_found: string | null;
          id: string;
          mppt_readings: Json | null;
          nature_of_complaint: string | null;
          project_id: string | null;
          rejection_reason: string | null;
          request_id: string | null;
          scheduled_date: string | null;
          service_charge: number | null;
          service_date: string | null;
          service_plant_id: string | null;
          spv_make: string | null;
          spv_module_capacity: string | null;
          spv_no_of_strings: number | null;
          spv_string_readings: Json | null;
          spv_total_nos: number | null;
          spv_total_watts: number | null;
          spv_voc: string | null;
          status: Database["public"]["Enums"]["ticket_status"];
          sys_capacity: string | null;
          sys_loading_capacity: string | null;
          sys_make: string | null;
          sys_model: string | null;
          sys_serial_no: string | null;
          ticket_no: string | null;
          ticket_type: Database["public"]["Enums"]["ticket_type"];
          total: number | null;
          updated_at: string;
        };
        SetofOptions: {
          from: "*";
          to: "service_tickets";
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      log_audit_event: {
        Args: {
          p_action: string;
          p_actor: string;
          p_detail?: Json;
          p_ip?: string;
          p_label?: string;
          p_record_id?: string;
          p_source?: string;
          p_table?: string;
          p_user_agent?: string;
        };
        Returns: undefined;
      };
      mark_notifications_read: { Args: { p_ids?: string[] }; Returns: number };
      max_sale_coordinators: {
        Args: Record<PropertyKey, never>;
        Returns: number;
      };
      my_partner_ids: { Args: Record<PropertyKey, never>; Returns: string[] };
      my_project_ids: { Args: Record<PropertyKey, never>; Returns: string[] };
      my_work_order_ids: {
        Args: Record<PropertyKey, never>;
        Returns: string[];
      };
      parse_capacity_kw: { Args: { p_label: string }; Returns: number };
      ranked_role: {
        Args: { p_roles: Database["public"]["Enums"]["user_role"][] };
        Returns: Database["public"]["Enums"]["user_role"];
      };
      recent_deletion_txs: { Args: { p_limit?: number }; Returns: number[] };
      register_push_subscription: {
        Args: {
          p_auth: string;
          p_endpoint: string;
          p_p256dh: string;
          p_user_agent?: string;
        };
        Returns: string;
      };
      reject_ticket_request: {
        Args: { p_reason: string; p_ticket_id: string };
        Returns: undefined;
      };
      set_meter_installation: {
        Args: {
          p_completed_on?: string;
          p_project: string;
          p_status: Database["public"]["Enums"]["milestone_status"];
        };
        Returns: {
          done_on: string;
          milestone_id: string;
          new_status: Database["public"]["Enums"]["milestone_status"];
          previous_status: Database["public"]["Enums"]["milestone_status"];
        }[];
      };
      set_work_order_coordinators: {
        Args: { p_coordinator_ids: string[]; p_work_order_id: string };
        Returns: {
          change: string;
          coordinator_id: string;
        }[];
      };
      switch_role: {
        Args: { p_role: Database["public"]["Enums"]["user_role"] };
        Returns: undefined;
      };
      team_update_profile: {
        Args: { p_actor: string; p_id: string; p_patch: Json };
        Returns: undefined;
      };
      ticket_requests_waiting: {
        Args: Record<PropertyKey, never>;
        Returns: {
          address: string;
          client_name: string;
          client_phone: string;
          created_at: string;
          created_by: string;
          created_by_name: string;
          id: string;
          nature_of_complaint: string;
          plant_capacity: string;
          project_id: string;
          rejected_before: number;
          site_ticket_count: number;
          site_tickets: Json;
          ticket_no: string;
          ticket_type: Database["public"]["Enums"]["ticket_type"];
        }[];
      };
      ticket_site_card: {
        Args: { p_id: string; p_kind: string };
        Returns: {
          address: string;
          battery_brand: string;
          battery_capacity: string;
          battery_count: number;
          battery_model: string;
          cancellation: Database["public"]["Enums"]["project_cancellation"];
          client_name: string;
          client_phone: string;
          commissioned_on: string;
          consumer_number: string;
          has_battery: boolean;
          id: string;
          installer: string;
          inverter_brand: string;
          inverter_model: string;
          kind: string;
          kseb_section: string;
          location_url: string;
          notes: string;
          panel_brand: string;
          panel_count: number;
          panel_model: string;
          plan_type: Database["public"]["Enums"]["plan_type"];
          plant_capacity: string;
          site_completed: boolean;
          system_type: string;
        }[];
      };
      ticket_site_history: {
        Args: { p_ticket_id: string };
        Returns: {
          action_taken: string;
          approval: Database["public"]["Enums"]["ticket_approval"];
          closed_at: string;
          created_at: string;
          defects_found: string;
          engineer_name: string;
          id: string;
          nature_of_complaint: string;
          scheduled_date: string;
          service_date: string;
          spv_make: string;
          status: Database["public"]["Enums"]["ticket_status"];
          sys_make: string;
          sys_model: string;
          sys_serial_no: string;
          ticket_no: string;
          ticket_type: Database["public"]["Enums"]["ticket_type"];
        }[];
      };
      ticket_site_tickets: {
        Args: { p_id: string; p_kind: string };
        Returns: {
          approval: Database["public"]["Enums"]["ticket_approval"];
          created_at: string;
          id: string;
          nature_of_complaint: string;
          scheduled_date: string;
          service_date: string;
          status: Database["public"]["Enums"]["ticket_status"];
          ticket_no: string;
          ticket_type: Database["public"]["Enums"]["ticket_type"];
        }[];
      };
      ticket_switch_role: {
        Args: { p_ticket_id: string };
        Returns: Database["public"]["Enums"]["user_role"];
      };
      unregister_push_subscription: {
        Args: { p_endpoint: string };
        Returns: undefined;
      };
    };
    Enums: {
      financing_type: "self" | "loan";
      milestone_status: "pending" | "in_progress" | "completed";
      payment_method:
        | "cash"
        | "upi"
        | "bank_transfer"
        | "cheque"
        | "loan_disbursement"
        | "other";
      payment_purpose: "contract" | "kseb_fees" | "refund" | "write_off";
      plan_type: "solar" | "custom";
      project_cancellation: "cancelled" | "refunded";
      project_stage:
        | "site_feasibility_survey"
        | "kseb_portal_registration"
        | "kseb_feasibility_clearance"
        | "material_dispatch"
        | "structure_fabrication"
        | "panel_installation"
        | "wcr_submitted"
        | "meter_installation"
        | "kseb_inspection_meter"
        | "plant_commissioning";
      ticket_approval: "pending" | "approved" | "rejected";
      ticket_status:
        | "open"
        | "scheduled"
        | "in_progress"
        | "completed"
        | "cancelled";
      ticket_type: "routine_6m" | "adhoc";
      user_role:
        | "admin"
        | "coordinator"
        | "superadmin"
        | "service_engineer"
        | "supervisor";
      work_order_status: "pending" | "approved" | "rejected";
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
};

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">;

type DefaultSchema = DatabaseWithoutInternals[Extract<
  keyof Database,
  "public"
>];

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals;
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R;
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R;
      }
      ? R
      : never
    : never;

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals;
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I;
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I;
      }
      ? I
      : never
    : never;

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals;
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U;
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U;
      }
      ? U
      : never
    : never;

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals;
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never;

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals;
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never;

export const Constants = {
  graphql_public: {
    Enums: {},
  },
  public: {
    Enums: {
      financing_type: ["self", "loan"],
      milestone_status: ["pending", "in_progress", "completed"],
      payment_method: [
        "cash",
        "upi",
        "bank_transfer",
        "cheque",
        "loan_disbursement",
        "other",
      ],
      payment_purpose: ["contract", "kseb_fees", "refund", "write_off"],
      plan_type: ["solar", "custom"],
      project_cancellation: ["cancelled", "refunded"],
      project_stage: [
        "site_feasibility_survey",
        "kseb_portal_registration",
        "kseb_feasibility_clearance",
        "material_dispatch",
        "structure_fabrication",
        "panel_installation",
        "wcr_submitted",
        "meter_installation",
        "kseb_inspection_meter",
        "plant_commissioning",
      ],
      ticket_approval: ["pending", "approved", "rejected"],
      ticket_status: [
        "open",
        "scheduled",
        "in_progress",
        "completed",
        "cancelled",
      ],
      ticket_type: ["routine_6m", "adhoc"],
      user_role: [
        "admin",
        "coordinator",
        "superadmin",
        "service_engineer",
        "supervisor",
      ],
      work_order_status: ["pending", "approved", "rejected"],
    },
  },
} as const;

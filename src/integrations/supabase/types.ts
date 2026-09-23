export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.17"
  }
  public: {
    Tables: {
      activity_log: {
        Row: {
          action: string
          company_id: string
          created_at: string
          detail: Json
          entity_id: string | null
          entity_label: string | null
          entity_type: string
          id: string
          metadata: Json | null
          user_id: string | null
        }
        Insert: {
          action: string
          company_id?: string
          created_at?: string
          detail?: Json
          entity_id?: string | null
          entity_label?: string | null
          entity_type: string
          id?: string
          metadata?: Json | null
          user_id?: string | null
        }
        Update: {
          action?: string
          company_id?: string
          created_at?: string
          detail?: Json
          entity_id?: string | null
          entity_label?: string | null
          entity_type?: string
          id?: string
          metadata?: Json | null
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "activity_log_actor_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "activity_log_actor_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "activity_log_actor_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["user_id"]
          },
          {
            foreignKeyName: "activity_log_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "activity_log_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
        ]
      }
      app_versions: {
        Row: {
          company_id: string
          created_at: string
          enabled: boolean
          id: string
          is_blocking: boolean
          latest_version: string
          minimum_version: string
          platform: string
          release_notes: string | null
          store_url: string | null
          updated_at: string
        }
        Insert: {
          company_id?: string
          created_at?: string
          enabled?: boolean
          id?: string
          is_blocking?: boolean
          latest_version?: string
          minimum_version?: string
          platform: string
          release_notes?: string | null
          store_url?: string | null
          updated_at?: string
        }
        Update: {
          company_id?: string
          created_at?: string
          enabled?: boolean
          id?: string
          is_blocking?: boolean
          latest_version?: string
          minimum_version?: string
          platform?: string
          release_notes?: string | null
          store_url?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "app_versions_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "app_versions_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
        ]
      }
      automation_enrollments: {
        Row: {
          cancelled_at: string | null
          company_id: string
          completed_at: string | null
          created_at: string
          current_step_order: number
          customer_id: string
          enrolled_at: string
          id: string
          invoice_id: string | null
          last_step_sent_at: string | null
          sequence_id: string
          status: string
          updated_at: string
        }
        Insert: {
          cancelled_at?: string | null
          company_id?: string
          completed_at?: string | null
          created_at?: string
          current_step_order?: number
          customer_id: string
          enrolled_at?: string
          id?: string
          invoice_id?: string | null
          last_step_sent_at?: string | null
          sequence_id: string
          status?: string
          updated_at?: string
        }
        Update: {
          cancelled_at?: string | null
          company_id?: string
          completed_at?: string | null
          created_at?: string
          current_step_order?: number
          customer_id?: string
          enrolled_at?: string
          id?: string
          invoice_id?: string | null
          last_step_sent_at?: string | null
          sequence_id?: string
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "automation_enrollments_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "automation_enrollments_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "automation_enrollments_customer_same_tenant"
            columns: ["company_id", "customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "automation_enrollments_invoice_same_tenant"
            columns: ["company_id", "invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "automation_enrollments_sequence_same_tenant"
            columns: ["company_id", "sequence_id"]
            isOneToOne: false
            referencedRelation: "automation_sequences"
            referencedColumns: ["company_id", "id"]
          },
        ]
      }
      automation_sequences: {
        Row: {
          company_id: string
          created_at: string
          id: string
          is_active: boolean
          name: string
          trigger_type: string
          updated_at: string
        }
        Insert: {
          company_id?: string
          created_at?: string
          id?: string
          is_active?: boolean
          name: string
          trigger_type?: string
          updated_at?: string
        }
        Update: {
          company_id?: string
          created_at?: string
          id?: string
          is_active?: boolean
          name?: string
          trigger_type?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "automation_sequences_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "automation_sequences_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
        ]
      }
      automation_steps: {
        Row: {
          body_template: string
          channel: string
          company_id: string
          created_at: string
          delay_days: number
          delay_reference: string
          id: string
          image_url: string | null
          is_active: boolean
          sequence_id: string
          step_order: number
          subject: string | null
          updated_at: string
        }
        Insert: {
          body_template?: string
          channel?: string
          company_id?: string
          created_at?: string
          delay_days?: number
          delay_reference?: string
          id?: string
          image_url?: string | null
          is_active?: boolean
          sequence_id: string
          step_order?: number
          subject?: string | null
          updated_at?: string
        }
        Update: {
          body_template?: string
          channel?: string
          company_id?: string
          created_at?: string
          delay_days?: number
          delay_reference?: string
          id?: string
          image_url?: string | null
          is_active?: boolean
          sequence_id?: string
          step_order?: number
          subject?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "automation_steps_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "automation_steps_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "automation_steps_sequence_same_tenant"
            columns: ["company_id", "sequence_id"]
            isOneToOne: false
            referencedRelation: "automation_sequences"
            referencedColumns: ["company_id", "id"]
          },
        ]
      }
      billable_property_months: {
        Row: {
          company_id: string
          first_completed_visit_at: string
          id: string
          period_month: string
          property_id: string
          recorded_at: string
        }
        Insert: {
          company_id: string
          first_completed_visit_at: string
          id?: string
          period_month: string
          property_id: string
          recorded_at?: string
        }
        Update: {
          company_id?: string
          first_completed_visit_at?: string
          id?: string
          period_month?: string
          property_id?: string
          recorded_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "billable_property_months_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "billable_property_months_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
        ]
      }
      bodies_of_water: {
        Row: {
          active: boolean
          chemical_preferences: string | null
          company_id: string
          created_at: string
          gallons: number
          gallons_confidence: number | null
          gallons_source: Database["public"]["Enums"]["gallons_source"]
          id: string
          kind: Database["public"]["Enums"]["body_kind"]
          name: string
          pool_size: string | null
          pool_type: string | null
          property_id: string
          sanitizer_type: string | null
          surface_type: string | null
          updated_at: string
        }
        Insert: {
          active?: boolean
          chemical_preferences?: string | null
          company_id?: string
          created_at?: string
          gallons: number
          gallons_confidence?: number | null
          gallons_source?: Database["public"]["Enums"]["gallons_source"]
          id?: string
          kind?: Database["public"]["Enums"]["body_kind"]
          name?: string
          pool_size?: string | null
          pool_type?: string | null
          property_id: string
          sanitizer_type?: string | null
          surface_type?: string | null
          updated_at?: string
        }
        Update: {
          active?: boolean
          chemical_preferences?: string | null
          company_id?: string
          created_at?: string
          gallons?: number
          gallons_confidence?: number | null
          gallons_source?: Database["public"]["Enums"]["gallons_source"]
          id?: string
          kind?: Database["public"]["Enums"]["body_kind"]
          name?: string
          pool_size?: string | null
          pool_type?: string | null
          property_id?: string
          sanitizer_type?: string | null
          surface_type?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "bodies_of_water_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bodies_of_water_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "bow_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "bow_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "bow_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "v_property_water"
            referencedColumns: ["company_id", "property_id"]
          },
        ]
      }
      call_intelligence_reports: {
        Row: {
          company_id: string
          created_at: string
          created_by: string | null
          id: string
          metadata: Json | null
          report_date: string | null
          source: string | null
          summary_md: string | null
          title: string | null
          updated_at: string
        }
        Insert: {
          company_id?: string
          created_at?: string
          created_by?: string | null
          id?: string
          metadata?: Json | null
          report_date?: string | null
          source?: string | null
          summary_md?: string | null
          title?: string | null
          updated_at?: string
        }
        Update: {
          company_id?: string
          created_at?: string
          created_by?: string | null
          id?: string
          metadata?: Json | null
          report_date?: string | null
          source?: string | null
          summary_md?: string | null
          title?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "call_intelligence_reports_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "call_intelligence_reports_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
        ]
      }
      checklist_items: {
        Row: {
          applies_to_kind: Database["public"]["Enums"]["body_kind"] | null
          company_id: string
          id: string
          label: string
          photo_path: string | null
          required: boolean
          requires_photo: boolean
          sort_order: number
          template_id: string
        }
        Insert: {
          applies_to_kind?: Database["public"]["Enums"]["body_kind"] | null
          company_id?: string
          id?: string
          label: string
          photo_path?: string | null
          required?: boolean
          requires_photo?: boolean
          sort_order?: number
          template_id: string
        }
        Update: {
          applies_to_kind?: Database["public"]["Enums"]["body_kind"] | null
          company_id?: string
          id?: string
          label?: string
          photo_path?: string | null
          required?: boolean
          requires_photo?: boolean
          sort_order?: number
          template_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "checklist_items_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "checklist_items_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "checklist_items_template_id_fkey"
            columns: ["template_id"]
            isOneToOne: false
            referencedRelation: "checklist_templates"
            referencedColumns: ["id"]
          },
        ]
      }
      checklist_templates: {
        Row: {
          active: boolean
          applies_to: string
          company_id: string
          created_at: string
          created_by: string | null
          id: string
          name: string
          property_id: string | null
        }
        Insert: {
          active?: boolean
          applies_to?: string
          company_id?: string
          created_at?: string
          created_by?: string | null
          id?: string
          name: string
          property_id?: string | null
        }
        Update: {
          active?: boolean
          applies_to?: string
          company_id?: string
          created_at?: string
          created_by?: string | null
          id?: string
          name?: string
          property_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "checklist_templates_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "checklist_templates_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
        ]
      }
      client_portal_tokens: {
        Row: {
          company_id: string
          created_at: string
          customer_id: string
          expires_at: string | null
          id: string
          last_used_at: string | null
          revoked: boolean | null
          revoked_at: string | null
          token: string
        }
        Insert: {
          company_id?: string
          created_at?: string
          customer_id: string
          expires_at?: string | null
          id?: string
          last_used_at?: string | null
          revoked?: boolean | null
          revoked_at?: string | null
          token: string
        }
        Update: {
          company_id?: string
          created_at?: string
          customer_id?: string
          expires_at?: string | null
          id?: string
          last_used_at?: string | null
          revoked?: boolean | null
          revoked_at?: string | null
          token?: string
        }
        Relationships: [
          {
            foreignKeyName: "client_portal_tokens_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_portal_tokens_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "client_portal_tokens_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
        ]
      }
      comm_calls: {
        Row: {
          answered_at: string | null
          company_id: string
          completed_at: string | null
          created_at: string
          customer_id: string | null
          customer_phone_normalized: string | null
          direction: Database["public"]["Enums"]["comm_direction"]
          duration_sec: number | null
          from_number: string | null
          id: string
          occurred_at: string
          openphone_id: string | null
          participants: string[] | null
          recording_path: string | null
          status: string | null
          to_number: string | null
          to_numbers: string[] | null
          transcript: string | null
        }
        Insert: {
          answered_at?: string | null
          company_id?: string
          completed_at?: string | null
          created_at?: string
          customer_id?: string | null
          customer_phone_normalized?: string | null
          direction: Database["public"]["Enums"]["comm_direction"]
          duration_sec?: number | null
          from_number?: string | null
          id?: string
          occurred_at?: string
          openphone_id?: string | null
          participants?: string[] | null
          recording_path?: string | null
          status?: string | null
          to_number?: string | null
          to_numbers?: string[] | null
          transcript?: string | null
        }
        Update: {
          answered_at?: string | null
          company_id?: string
          completed_at?: string | null
          created_at?: string
          customer_id?: string | null
          customer_phone_normalized?: string | null
          direction?: Database["public"]["Enums"]["comm_direction"]
          duration_sec?: number | null
          from_number?: string | null
          id?: string
          occurred_at?: string
          openphone_id?: string | null
          participants?: string[] | null
          recording_path?: string | null
          status?: string | null
          to_number?: string | null
          to_numbers?: string[] | null
          transcript?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "comm_calls_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "comm_calls_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "comm_calls_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
        ]
      }
      comm_messages: {
        Row: {
          body: string | null
          channel: Database["public"]["Enums"]["comm_channel"]
          company_id: string
          created_at: string
          customer_id: string | null
          customer_phone_normalized: string | null
          direction: Database["public"]["Enums"]["comm_direction"]
          from_number: string | null
          id: string
          occurred_at: string
          openphone_id: string | null
          status: string | null
          to_number: string | null
          to_numbers: string[] | null
        }
        Insert: {
          body?: string | null
          channel?: Database["public"]["Enums"]["comm_channel"]
          company_id?: string
          created_at?: string
          customer_id?: string | null
          customer_phone_normalized?: string | null
          direction: Database["public"]["Enums"]["comm_direction"]
          from_number?: string | null
          id?: string
          occurred_at?: string
          openphone_id?: string | null
          status?: string | null
          to_number?: string | null
          to_numbers?: string[] | null
        }
        Update: {
          body?: string | null
          channel?: Database["public"]["Enums"]["comm_channel"]
          company_id?: string
          created_at?: string
          customer_id?: string | null
          customer_phone_normalized?: string | null
          direction?: Database["public"]["Enums"]["comm_direction"]
          from_number?: string | null
          id?: string
          occurred_at?: string
          openphone_id?: string | null
          status?: string | null
          to_number?: string | null
          to_numbers?: string[] | null
        }
        Relationships: [
          {
            foreignKeyName: "comm_messages_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "comm_messages_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "comm_messages_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
        ]
      }
      companies: {
        Row: {
          addon_photo_app: boolean
          canceled_at: string | null
          connect_charges_enabled: boolean
          connect_payouts_enabled: boolean
          created_at: string
          current_period_end: string | null
          id: string
          name: string
          plan: string
          plan_interval: string
          slug: string
          status: string
          stripe_connect_account_id: string | null
          stripe_platform_customer_id: string | null
          stripe_subscription_id: string | null
          timezone: string
          trial_ends_at: string | null
          updated_at: string
        }
        Insert: {
          addon_photo_app?: boolean
          canceled_at?: string | null
          connect_charges_enabled?: boolean
          connect_payouts_enabled?: boolean
          created_at?: string
          current_period_end?: string | null
          id?: string
          name: string
          plan?: string
          plan_interval?: string
          slug: string
          status?: string
          stripe_connect_account_id?: string | null
          stripe_platform_customer_id?: string | null
          stripe_subscription_id?: string | null
          timezone?: string
          trial_ends_at?: string | null
          updated_at?: string
        }
        Update: {
          addon_photo_app?: boolean
          canceled_at?: string | null
          connect_charges_enabled?: boolean
          connect_payouts_enabled?: boolean
          created_at?: string
          current_period_end?: string | null
          id?: string
          name?: string
          plan?: string
          plan_interval?: string
          slug?: string
          status?: string
          stripe_connect_account_id?: string | null
          stripe_platform_customer_id?: string | null
          stripe_subscription_id?: string | null
          timezone?: string
          trial_ends_at?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      company_settings: {
        Row: {
          about_text: string | null
          accept_online_invoice_payments: boolean | null
          accept_online_quote_deposits: boolean | null
          allow_deposits: boolean | null
          brand_accent_color: string | null
          brand_main_color: string | null
          business_hours: Json | null
          cc_surcharge_pct: number
          city: string | null
          company_id: string
          company_name: string | null
          country: string | null
          date_format: string | null
          default_deposit_type: string | null
          default_deposit_value: number | null
          default_payment_option: string | null
          default_pool_gallons: number
          default_tax_rate: number
          email: string | null
          email_footer_text: string | null
          email_header_text: string | null
          first_day: string | null
          flag_missing_photos: boolean
          from_name: string | null
          google_ads_webhook_url: string | null
          id: string | null
          legal_name: string | null
          logo_path: string | null
          mileage_rate_cents: number | null
          payment_notification_email: string | null
          phone: string | null
          policies_text: string | null
          send_payment_receipts: boolean | null
          sending_domain: string | null
          sending_domain_verified: boolean
          services_text: string | null
          show_business_hours: boolean | null
          show_costs: boolean | null
          sidebar_color: string | null
          social_angi: string | null
          social_facebook: string | null
          social_google: string | null
          social_instagram: string | null
          social_x: string | null
          social_yelp: string | null
          state: string | null
          street1: string | null
          street2: string | null
          subscription_email_template: string | null
          tax_description: string | null
          tax_id: string | null
          tax_id_secondary: string | null
          tax_name: string | null
          tax_rate: number | null
          time_format: string | null
          updated_at: string
          website: string | null
          zip: string | null
        }
        Insert: {
          about_text?: string | null
          accept_online_invoice_payments?: boolean | null
          accept_online_quote_deposits?: boolean | null
          allow_deposits?: boolean | null
          brand_accent_color?: string | null
          brand_main_color?: string | null
          business_hours?: Json | null
          cc_surcharge_pct?: number
          city?: string | null
          company_id?: string
          company_name?: string | null
          country?: string | null
          date_format?: string | null
          default_deposit_type?: string | null
          default_deposit_value?: number | null
          default_payment_option?: string | null
          default_pool_gallons?: number
          default_tax_rate?: number
          email?: string | null
          email_footer_text?: string | null
          email_header_text?: string | null
          first_day?: string | null
          flag_missing_photos?: boolean
          from_name?: string | null
          google_ads_webhook_url?: string | null
          id?: string | null
          legal_name?: string | null
          logo_path?: string | null
          mileage_rate_cents?: number | null
          payment_notification_email?: string | null
          phone?: string | null
          policies_text?: string | null
          send_payment_receipts?: boolean | null
          sending_domain?: string | null
          sending_domain_verified?: boolean
          services_text?: string | null
          show_business_hours?: boolean | null
          show_costs?: boolean | null
          sidebar_color?: string | null
          social_angi?: string | null
          social_facebook?: string | null
          social_google?: string | null
          social_instagram?: string | null
          social_x?: string | null
          social_yelp?: string | null
          state?: string | null
          street1?: string | null
          street2?: string | null
          subscription_email_template?: string | null
          tax_description?: string | null
          tax_id?: string | null
          tax_id_secondary?: string | null
          tax_name?: string | null
          tax_rate?: number | null
          time_format?: string | null
          updated_at?: string
          website?: string | null
          zip?: string | null
        }
        Update: {
          about_text?: string | null
          accept_online_invoice_payments?: boolean | null
          accept_online_quote_deposits?: boolean | null
          allow_deposits?: boolean | null
          brand_accent_color?: string | null
          brand_main_color?: string | null
          business_hours?: Json | null
          cc_surcharge_pct?: number
          city?: string | null
          company_id?: string
          company_name?: string | null
          country?: string | null
          date_format?: string | null
          default_deposit_type?: string | null
          default_deposit_value?: number | null
          default_payment_option?: string | null
          default_pool_gallons?: number
          default_tax_rate?: number
          email?: string | null
          email_footer_text?: string | null
          email_header_text?: string | null
          first_day?: string | null
          flag_missing_photos?: boolean
          from_name?: string | null
          google_ads_webhook_url?: string | null
          id?: string | null
          legal_name?: string | null
          logo_path?: string | null
          mileage_rate_cents?: number | null
          payment_notification_email?: string | null
          phone?: string | null
          policies_text?: string | null
          send_payment_receipts?: boolean | null
          sending_domain?: string | null
          sending_domain_verified?: boolean
          services_text?: string | null
          show_business_hours?: boolean | null
          show_costs?: boolean | null
          sidebar_color?: string | null
          social_angi?: string | null
          social_facebook?: string | null
          social_google?: string | null
          social_instagram?: string | null
          social_x?: string | null
          social_yelp?: string | null
          state?: string | null
          street1?: string | null
          street2?: string | null
          subscription_email_template?: string | null
          tax_description?: string | null
          tax_id?: string | null
          tax_id_secondary?: string | null
          tax_name?: string | null
          tax_rate?: number | null
          time_format?: string | null
          updated_at?: string
          website?: string | null
          zip?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "company_settings_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: true
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "company_settings_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: true
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
        ]
      }
      custom_field_definitions: {
        Row: {
          applies_to_types: string[] | null
          company_id: string
          default_value: string | null
          description: string | null
          display_name: string
          entity_type: string
          field_type: string
          id: string
          is_active: boolean
          is_required: boolean
          key: string
          options: string[] | null
          sort_order: number
        }
        Insert: {
          applies_to_types?: string[] | null
          company_id?: string
          default_value?: string | null
          description?: string | null
          display_name: string
          entity_type: string
          field_type?: string
          id?: string
          is_active?: boolean
          is_required?: boolean
          key: string
          options?: string[] | null
          sort_order?: number
        }
        Update: {
          applies_to_types?: string[] | null
          company_id?: string
          default_value?: string | null
          description?: string | null
          display_name?: string
          entity_type?: string
          field_type?: string
          id?: string
          is_active?: boolean
          is_required?: boolean
          key?: string
          options?: string[] | null
          sort_order?: number
        }
        Relationships: [
          {
            foreignKeyName: "custom_field_definitions_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "custom_field_definitions_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
        ]
      }
      custom_field_values: {
        Row: {
          company_id: string
          entity_id: string
          field_id: string
          id: string
          value: string | null
          value_boolean: boolean | null
          value_date: string | null
          value_datetime: string | null
          value_json: Json | null
          value_number: number | null
          value_text: string | null
        }
        Insert: {
          company_id?: string
          entity_id: string
          field_id: string
          id?: string
          value?: string | null
          value_boolean?: boolean | null
          value_date?: string | null
          value_datetime?: string | null
          value_json?: Json | null
          value_number?: number | null
          value_text?: string | null
        }
        Update: {
          company_id?: string
          entity_id?: string
          field_id?: string
          id?: string
          value?: string | null
          value_boolean?: boolean | null
          value_date?: string | null
          value_datetime?: string | null
          value_json?: Json | null
          value_number?: number | null
          value_text?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "custom_field_values_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "custom_field_values_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "custom_field_values_definition_id_fkey"
            columns: ["field_id"]
            isOneToOne: false
            referencedRelation: "custom_field_definitions"
            referencedColumns: ["id"]
          },
        ]
      }
      customer_comments: {
        Row: {
          body: string
          company_id: string
          created_at: string
          customer_id: string
          id: string
          property_id: string | null
          user_id: string | null
        }
        Insert: {
          body: string
          company_id?: string
          created_at?: string
          customer_id: string
          id?: string
          property_id?: string | null
          user_id?: string | null
        }
        Update: {
          body?: string
          company_id?: string
          created_at?: string
          customer_id?: string
          id?: string
          property_id?: string | null
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "customer_comments_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_comments_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "customer_comments_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_comments_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_comments_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_comments_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "v_property_water"
            referencedColumns: ["property_id"]
          },
          {
            foreignKeyName: "customer_comments_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_comments_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_comments_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["user_id"]
          },
        ]
      }
      customer_contacts: {
        Row: {
          company_id: string
          created_at: string
          customer_id: string
          email: string | null
          id: string
          is_primary: boolean
          name: string
          phone: string | null
          role: string | null
          sort_order: number | null
        }
        Insert: {
          company_id?: string
          created_at?: string
          customer_id: string
          email?: string | null
          id?: string
          is_primary?: boolean
          name: string
          phone?: string | null
          role?: string | null
          sort_order?: number | null
        }
        Update: {
          company_id?: string
          created_at?: string
          customer_id?: string
          email?: string | null
          id?: string
          is_primary?: boolean
          name?: string
          phone?: string | null
          role?: string | null
          sort_order?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "contacts_customer_same_tenant"
            columns: ["company_id", "customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "customer_contacts_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_contacts_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
        ]
      }
      customer_payment_methods: {
        Row: {
          autopay_enabled: boolean | null
          brand: string | null
          company_id: string
          created_at: string
          customer_id: string
          exp_month: number | null
          exp_year: number | null
          id: string
          is_default: boolean
          last4: string | null
          payment_type: string | null
          stripe_customer_id: string | null
          stripe_payment_method_id: string
        }
        Insert: {
          autopay_enabled?: boolean | null
          brand?: string | null
          company_id?: string
          created_at?: string
          customer_id: string
          exp_month?: number | null
          exp_year?: number | null
          id?: string
          is_default?: boolean
          last4?: string | null
          payment_type?: string | null
          stripe_customer_id?: string | null
          stripe_payment_method_id: string
        }
        Update: {
          autopay_enabled?: boolean | null
          brand?: string | null
          company_id?: string
          created_at?: string
          customer_id?: string
          exp_month?: number | null
          exp_year?: number | null
          id?: string
          is_default?: boolean
          last4?: string | null
          payment_type?: string | null
          stripe_customer_id?: string | null
          stripe_payment_method_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "cpm_customer_same_tenant"
            columns: ["company_id", "customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "customer_payment_methods_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_payment_methods_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
        ]
      }
      customer_report_sends: {
        Row: {
          company_id: string
          created_at: string
          customer_id: string | null
          draft_body_override: string | null
          draft_subject: string | null
          error_message: string | null
          id: string
          is_draft: boolean | null
          property_id: string
          recipient_email: string | null
          sent_by: string | null
          status: string | null
          token: string | null
          updated_at: string
          visit_id: string
        }
        Insert: {
          company_id?: string
          created_at?: string
          customer_id?: string | null
          draft_body_override?: string | null
          draft_subject?: string | null
          error_message?: string | null
          id?: string
          is_draft?: boolean | null
          property_id: string
          recipient_email?: string | null
          sent_by?: string | null
          status?: string | null
          token?: string | null
          updated_at?: string
          visit_id: string
        }
        Update: {
          company_id?: string
          created_at?: string
          customer_id?: string | null
          draft_body_override?: string | null
          draft_subject?: string | null
          error_message?: string | null
          id?: string
          is_draft?: boolean | null
          property_id?: string
          recipient_email?: string | null
          sent_by?: string | null
          status?: string | null
          token?: string | null
          updated_at?: string
          visit_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "crs_customer_same_tenant"
            columns: ["company_id", "customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "crs_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "crs_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "crs_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "v_property_water"
            referencedColumns: ["company_id", "property_id"]
          },
          {
            foreignKeyName: "crs_visit_same_tenant"
            columns: ["company_id", "visit_id"]
            isOneToOne: false
            referencedRelation: "visits"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "customer_report_sends_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_report_sends_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
        ]
      }
      customer_report_settings: {
        Row: {
          auto_send_enabled: boolean
          auto_send_hour: number
          company_id: string
          created_at: string
          email_subject: string | null
          enabled: boolean | null
          id: string
          include_notes: boolean | null
          include_photos: boolean | null
          intro_text: string | null
          max_inline_photos: number | null
          sign_off: string | null
          updated_at: string
        }
        Insert: {
          auto_send_enabled?: boolean
          auto_send_hour?: number
          company_id?: string
          created_at?: string
          email_subject?: string | null
          enabled?: boolean | null
          id?: string
          include_notes?: boolean | null
          include_photos?: boolean | null
          intro_text?: string | null
          max_inline_photos?: number | null
          sign_off?: string | null
          updated_at?: string
        }
        Update: {
          auto_send_enabled?: boolean
          auto_send_hour?: number
          company_id?: string
          created_at?: string
          email_subject?: string | null
          enabled?: boolean | null
          id?: string
          include_notes?: boolean | null
          include_photos?: boolean | null
          intro_text?: string | null
          max_inline_photos?: number | null
          sign_off?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "customer_report_settings_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_report_settings_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
        ]
      }
      customer_reports: {
        Row: {
          ai_error: string | null
          ai_generated_at: string | null
          ai_key_points: Json
          ai_status: string | null
          ai_summary: string | null
          company_id: string
          created_at: string
          created_by: string | null
          customer_id: string
          file_name: string | null
          file_path: string | null
          id: string
          mime_type: string | null
          notes: string | null
          performed_by: string | null
          property_id: string | null
          report_date: string
          report_type: string
          source: string
          title: string
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          ai_error?: string | null
          ai_generated_at?: string | null
          ai_key_points?: Json
          ai_status?: string | null
          ai_summary?: string | null
          company_id?: string
          created_at?: string
          created_by?: string | null
          customer_id: string
          file_name?: string | null
          file_path?: string | null
          id?: string
          mime_type?: string | null
          notes?: string | null
          performed_by?: string | null
          property_id?: string | null
          report_date?: string
          report_type?: string
          source?: string
          title: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          ai_error?: string | null
          ai_generated_at?: string | null
          ai_key_points?: Json
          ai_status?: string | null
          ai_summary?: string | null
          company_id?: string
          created_at?: string
          created_by?: string | null
          customer_id?: string
          file_name?: string | null
          file_path?: string | null
          id?: string
          mime_type?: string | null
          notes?: string | null
          performed_by?: string | null
          property_id?: string | null
          report_date?: string
          report_type?: string
          source?: string
          title?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "customer_reports_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_reports_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "customer_reports_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_reports_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_reports_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["user_id"]
          },
          {
            foreignKeyName: "customer_reports_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_reports_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_reports_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_reports_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "v_property_water"
            referencedColumns: ["property_id"]
          },
          {
            foreignKeyName: "customer_reports_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_reports_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_reports_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["user_id"]
          },
        ]
      }
      customer_subscriptions: {
        Row: {
          amount: number
          canceled_at: string | null
          company_id: string
          created_at: string
          current_period_end: string | null
          current_period_start: string | null
          customer_id: string
          id: string
          interval: string
          property_id: string | null
          service_agreement_id: string | null
          status: Database["public"]["Enums"]["sub_status"]
          stripe_customer_id: string | null
          stripe_price_id: string | null
          stripe_subscription_id: string | null
          updated_at: string
        }
        Insert: {
          amount?: number
          canceled_at?: string | null
          company_id?: string
          created_at?: string
          current_period_end?: string | null
          current_period_start?: string | null
          customer_id: string
          id?: string
          interval?: string
          property_id?: string | null
          service_agreement_id?: string | null
          status?: Database["public"]["Enums"]["sub_status"]
          stripe_customer_id?: string | null
          stripe_price_id?: string | null
          stripe_subscription_id?: string | null
          updated_at?: string
        }
        Update: {
          amount?: number
          canceled_at?: string | null
          company_id?: string
          created_at?: string
          current_period_end?: string | null
          current_period_start?: string | null
          customer_id?: string
          id?: string
          interval?: string
          property_id?: string | null
          service_agreement_id?: string | null
          status?: Database["public"]["Enums"]["sub_status"]
          stripe_customer_id?: string | null
          stripe_price_id?: string | null
          stripe_subscription_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "cs_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "cs_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "cs_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "v_property_water"
            referencedColumns: ["company_id", "property_id"]
          },
          {
            foreignKeyName: "customer_subscriptions_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_subscriptions_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "customer_subscriptions_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_subscriptions_service_agreement_id_fkey"
            columns: ["service_agreement_id"]
            isOneToOne: false
            referencedRelation: "service_agreements"
            referencedColumns: ["id"]
          },
        ]
      }
      customers: {
        Row: {
          ad_name: string | null
          address: string | null
          alt_phone: string | null
          archive_notes: string | null
          archive_reason: string | null
          archived_at: string | null
          archived_by: string | null
          autopay_enabled: boolean | null
          billing_line2: string | null
          book_reported_at: string | null
          business_name: string | null
          campaign_name: string | null
          city: string | null
          company_id: string
          consent_timestamp: string | null
          created_at: string
          customer_code: string | null
          customer_type: string | null
          email: string | null
          first_name: string | null
          form_name: string | null
          ga_client_id: string | null
          has_screen_enclosure: boolean | null
          heavy_debris_load: boolean | null
          id: string
          idempotency_key: string | null
          last_activity_at: string | null
          last_name: string | null
          lead_details: Json
          lead_pipeline_status: string | null
          lead_source: string | null
          name: string
          name_source: string
          notes: string | null
          phone: string | null
          service_requested: string | null
          state: string | null
          status: Database["public"]["Enums"]["customer_status"]
          tags: string[]
          updated_at: string
          utm_campaign: string | null
          utm_medium: string | null
          utm_source: string | null
          zip: string | null
        }
        Insert: {
          ad_name?: string | null
          address?: string | null
          alt_phone?: string | null
          archive_notes?: string | null
          archive_reason?: string | null
          archived_at?: string | null
          archived_by?: string | null
          autopay_enabled?: boolean | null
          billing_line2?: string | null
          book_reported_at?: string | null
          business_name?: string | null
          campaign_name?: string | null
          city?: string | null
          company_id?: string
          consent_timestamp?: string | null
          created_at?: string
          customer_code?: string | null
          customer_type?: string | null
          email?: string | null
          first_name?: string | null
          form_name?: string | null
          ga_client_id?: string | null
          has_screen_enclosure?: boolean | null
          heavy_debris_load?: boolean | null
          id?: string
          idempotency_key?: string | null
          last_activity_at?: string | null
          last_name?: string | null
          lead_details?: Json
          lead_pipeline_status?: string | null
          lead_source?: string | null
          name: string
          name_source?: string
          notes?: string | null
          phone?: string | null
          service_requested?: string | null
          state?: string | null
          status?: Database["public"]["Enums"]["customer_status"]
          tags?: string[]
          updated_at?: string
          utm_campaign?: string | null
          utm_medium?: string | null
          utm_source?: string | null
          zip?: string | null
        }
        Update: {
          ad_name?: string | null
          address?: string | null
          alt_phone?: string | null
          archive_notes?: string | null
          archive_reason?: string | null
          archived_at?: string | null
          archived_by?: string | null
          autopay_enabled?: boolean | null
          billing_line2?: string | null
          book_reported_at?: string | null
          business_name?: string | null
          campaign_name?: string | null
          city?: string | null
          company_id?: string
          consent_timestamp?: string | null
          created_at?: string
          customer_code?: string | null
          customer_type?: string | null
          email?: string | null
          first_name?: string | null
          form_name?: string | null
          ga_client_id?: string | null
          has_screen_enclosure?: boolean | null
          heavy_debris_load?: boolean | null
          id?: string
          idempotency_key?: string | null
          last_activity_at?: string | null
          last_name?: string | null
          lead_details?: Json
          lead_pipeline_status?: string | null
          lead_source?: string | null
          name?: string
          name_source?: string
          notes?: string | null
          phone?: string | null
          service_requested?: string | null
          state?: string | null
          status?: Database["public"]["Enums"]["customer_status"]
          tags?: string[]
          updated_at?: string
          utm_campaign?: string | null
          utm_medium?: string | null
          utm_source?: string | null
          zip?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "customers_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customers_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
        ]
      }
      document_counters: {
        Row: {
          company_id: string
          doc_type: string
          next_value: number
        }
        Insert: {
          company_id: string
          doc_type: string
          next_value?: number
        }
        Update: {
          company_id?: string
          doc_type?: string
          next_value?: number
        }
        Relationships: [
          {
            foreignKeyName: "document_counters_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "document_counters_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
        ]
      }
      document_settings: {
        Row: {
          company_id: string
          id: string | null
          invoice_contract_disclaimer: string | null
          invoice_footer: string | null
          invoice_late_stamp: boolean | null
          invoice_return_stub: boolean | null
          invoice_show_account_balance: boolean | null
          invoice_show_paid_date: boolean | null
          invoice_show_qty: boolean | null
          invoice_show_total_cost: boolean | null
          invoice_show_unit_price: boolean | null
          invoice_terms: string | null
          job_contract_disclaimer: string | null
          job_show_signature_line: boolean | null
          payment_instructions: string | null
          quote_contract_disclaimer: string | null
          quote_deposit_language: string | null
          quote_refer_as_estimate: boolean | null
          quote_show_qty: boolean | null
          quote_show_signature_line: boolean | null
          quote_show_total_cost: boolean | null
          quote_show_totals_footer: boolean | null
          quote_show_unit_price: boolean | null
          quote_terms: string | null
          style_footer_font_size: string | null
          style_header_layout: string | null
          style_header_style: string | null
          style_logo_size: string | null
          style_show_client_phone: boolean | null
          style_show_company_email: boolean | null
          style_show_company_name: boolean | null
          style_show_company_phone: boolean | null
          style_show_company_website: boolean | null
          style_theme_color: string | null
          updated_at: string
        }
        Insert: {
          company_id?: string
          id?: string | null
          invoice_contract_disclaimer?: string | null
          invoice_footer?: string | null
          invoice_late_stamp?: boolean | null
          invoice_return_stub?: boolean | null
          invoice_show_account_balance?: boolean | null
          invoice_show_paid_date?: boolean | null
          invoice_show_qty?: boolean | null
          invoice_show_total_cost?: boolean | null
          invoice_show_unit_price?: boolean | null
          invoice_terms?: string | null
          job_contract_disclaimer?: string | null
          job_show_signature_line?: boolean | null
          payment_instructions?: string | null
          quote_contract_disclaimer?: string | null
          quote_deposit_language?: string | null
          quote_refer_as_estimate?: boolean | null
          quote_show_qty?: boolean | null
          quote_show_signature_line?: boolean | null
          quote_show_total_cost?: boolean | null
          quote_show_totals_footer?: boolean | null
          quote_show_unit_price?: boolean | null
          quote_terms?: string | null
          style_footer_font_size?: string | null
          style_header_layout?: string | null
          style_header_style?: string | null
          style_logo_size?: string | null
          style_show_client_phone?: boolean | null
          style_show_company_email?: boolean | null
          style_show_company_name?: boolean | null
          style_show_company_phone?: boolean | null
          style_show_company_website?: boolean | null
          style_theme_color?: string | null
          updated_at?: string
        }
        Update: {
          company_id?: string
          id?: string | null
          invoice_contract_disclaimer?: string | null
          invoice_footer?: string | null
          invoice_late_stamp?: boolean | null
          invoice_return_stub?: boolean | null
          invoice_show_account_balance?: boolean | null
          invoice_show_paid_date?: boolean | null
          invoice_show_qty?: boolean | null
          invoice_show_total_cost?: boolean | null
          invoice_show_unit_price?: boolean | null
          invoice_terms?: string | null
          job_contract_disclaimer?: string | null
          job_show_signature_line?: boolean | null
          payment_instructions?: string | null
          quote_contract_disclaimer?: string | null
          quote_deposit_language?: string | null
          quote_refer_as_estimate?: boolean | null
          quote_show_qty?: boolean | null
          quote_show_signature_line?: boolean | null
          quote_show_total_cost?: boolean | null
          quote_show_totals_footer?: boolean | null
          quote_show_unit_price?: boolean | null
          quote_terms?: string | null
          style_footer_font_size?: string | null
          style_header_layout?: string | null
          style_header_style?: string | null
          style_logo_size?: string | null
          style_show_client_phone?: boolean | null
          style_show_company_email?: boolean | null
          style_show_company_name?: boolean | null
          style_show_company_phone?: boolean | null
          style_show_company_website?: boolean | null
          style_theme_color?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "document_settings_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: true
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "document_settings_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: true
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
        ]
      }
      dosage_definitions: {
        Row: {
          active: boolean
          code: string
          company_id: string
          created_at: string
          id: string
          label: string
          sort_order: number
          taxable: boolean
          unit: string
          unit_cost_cents: number
          unit_price_cents: number
        }
        Insert: {
          active?: boolean
          code: string
          company_id?: string
          created_at?: string
          id?: string
          label: string
          sort_order?: number
          taxable?: boolean
          unit?: string
          unit_cost_cents?: number
          unit_price_cents?: number
        }
        Update: {
          active?: boolean
          code?: string
          company_id?: string
          created_at?: string
          id?: string
          label?: string
          sort_order?: number
          taxable?: boolean
          unit?: string
          unit_cost_cents?: number
          unit_price_cents?: number
        }
        Relationships: [
          {
            foreignKeyName: "dosage_definitions_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "dosage_definitions_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
        ]
      }
      dosages: {
        Row: {
          billable: boolean
          body_of_water_id: string
          company_id: string
          definition_id: string
          id: string
          invoiced_at: string | null
          quantity: number
          recorded_at: string
          recorded_by: string | null
          unit_cost_cents: number
          unit_price_cents: number
          visit_id: string
        }
        Insert: {
          billable?: boolean
          body_of_water_id: string
          company_id?: string
          definition_id: string
          id?: string
          invoiced_at?: string | null
          quantity: number
          recorded_at?: string
          recorded_by?: string | null
          unit_cost_cents?: number
          unit_price_cents?: number
          visit_id: string
        }
        Update: {
          billable?: boolean
          body_of_water_id?: string
          company_id?: string
          definition_id?: string
          id?: string
          invoiced_at?: string | null
          quantity?: number
          recorded_at?: string
          recorded_by?: string | null
          unit_cost_cents?: number
          unit_price_cents?: number
          visit_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "dosages_body_same_tenant"
            columns: ["company_id", "body_of_water_id"]
            isOneToOne: false
            referencedRelation: "bodies_of_water"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "dosages_body_same_tenant"
            columns: ["company_id", "body_of_water_id"]
            isOneToOne: false
            referencedRelation: "water_bodies"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "dosages_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "dosages_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "dosages_definition_id_fkey"
            columns: ["definition_id"]
            isOneToOne: false
            referencedRelation: "dosage_definitions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "dosages_recorded_by_fkey"
            columns: ["recorded_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "dosages_recorded_by_fkey"
            columns: ["recorded_by"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "dosages_recorded_by_fkey"
            columns: ["recorded_by"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["user_id"]
          },
          {
            foreignKeyName: "dosages_visit_same_tenant"
            columns: ["company_id", "visit_id"]
            isOneToOne: false
            referencedRelation: "visits"
            referencedColumns: ["company_id", "id"]
          },
        ]
      }
      email_send_log: {
        Row: {
          company_id: string | null
          created_at: string
          entity_id: string | null
          entity_type: string | null
          error_message: string | null
          id: string
          message_id: string | null
          recipient_email: string
          sent_at: string | null
          status: string
          subject: string | null
          template_name: string | null
        }
        Insert: {
          company_id?: string | null
          created_at?: string
          entity_id?: string | null
          entity_type?: string | null
          error_message?: string | null
          id?: string
          message_id?: string | null
          recipient_email: string
          sent_at?: string | null
          status?: string
          subject?: string | null
          template_name?: string | null
        }
        Update: {
          company_id?: string | null
          created_at?: string
          entity_id?: string | null
          entity_type?: string | null
          error_message?: string | null
          id?: string
          message_id?: string | null
          recipient_email?: string
          sent_at?: string | null
          status?: string
          subject?: string | null
          template_name?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "email_send_log_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "email_send_log_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
        ]
      }
      email_send_state: {
        Row: {
          company_id: string
          hour_started_at: string
          retry_after_until: string | null
          sent_this_hour: number
          updated_at: string
        }
        Insert: {
          company_id?: string
          hour_started_at?: string
          retry_after_until?: string | null
          sent_this_hour?: number
          updated_at?: string
        }
        Update: {
          company_id?: string
          hour_started_at?: string
          retry_after_until?: string | null
          sent_this_hour?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "email_send_state_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: true
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "email_send_state_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: true
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
        ]
      }
      email_unsubscribe_tokens: {
        Row: {
          company_id: string
          created_at: string
          email: string
          id: string
          token: string
          used_at: string | null
        }
        Insert: {
          company_id?: string
          created_at?: string
          email: string
          id?: string
          token: string
          used_at?: string | null
        }
        Update: {
          company_id?: string
          created_at?: string
          email?: string
          id?: string
          token?: string
          used_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "email_unsubscribe_tokens_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "email_unsubscribe_tokens_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
        ]
      }
      equipment: {
        Row: {
          body_of_water_id: string | null
          brand: string | null
          category: string | null
          company_id: string
          condition: string | null
          created_at: string
          id: string
          installed_on: string | null
          manufacturer: string | null
          model: string | null
          name: string | null
          notes: string | null
          photo_url: string | null
          property_id: string
          serial_number: string | null
          status: string
          updated_at: string
          warranty_until: string | null
        }
        Insert: {
          body_of_water_id?: string | null
          brand?: string | null
          category?: string | null
          company_id?: string
          condition?: string | null
          created_at?: string
          id?: string
          installed_on?: string | null
          manufacturer?: string | null
          model?: string | null
          name?: string | null
          notes?: string | null
          photo_url?: string | null
          property_id: string
          serial_number?: string | null
          status?: string
          updated_at?: string
          warranty_until?: string | null
        }
        Update: {
          body_of_water_id?: string | null
          brand?: string | null
          category?: string | null
          company_id?: string
          condition?: string | null
          created_at?: string
          id?: string
          installed_on?: string | null
          manufacturer?: string | null
          model?: string | null
          name?: string | null
          notes?: string | null
          photo_url?: string | null
          property_id?: string
          serial_number?: string | null
          status?: string
          updated_at?: string
          warranty_until?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "equipment_body_of_water_id_fkey"
            columns: ["body_of_water_id"]
            isOneToOne: false
            referencedRelation: "bodies_of_water"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "equipment_body_of_water_id_fkey"
            columns: ["body_of_water_id"]
            isOneToOne: false
            referencedRelation: "water_bodies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "equipment_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "equipment_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "equipment_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "equipment_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "equipment_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "v_property_water"
            referencedColumns: ["company_id", "property_id"]
          },
        ]
      }
      expense_categories: {
        Row: {
          active: boolean
          company_id: string
          id: string
          name: string
          sort_order: number | null
        }
        Insert: {
          active?: boolean
          company_id?: string
          id?: string
          name: string
          sort_order?: number | null
        }
        Update: {
          active?: boolean
          company_id?: string
          id?: string
          name?: string
          sort_order?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "expense_categories_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "expense_categories_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
        ]
      }
      expenses: {
        Row: {
          amount: number | null
          amount_cents: number
          category: string | null
          category_id: string | null
          company_id: string
          created_at: string
          description: string | null
          entered_by: string | null
          expense_date: string
          id: string
          job_id: string | null
          property_id: string | null
          receipt_path: string | null
          receipt_url: string | null
          reimbursed_to: string | null
          status: string | null
          title: string | null
          vendor: string | null
        }
        Insert: {
          amount?: number | null
          amount_cents: number
          category?: string | null
          category_id?: string | null
          company_id?: string
          created_at?: string
          description?: string | null
          entered_by?: string | null
          expense_date?: string
          id?: string
          job_id?: string | null
          property_id?: string | null
          receipt_path?: string | null
          receipt_url?: string | null
          reimbursed_to?: string | null
          status?: string | null
          title?: string | null
          vendor?: string | null
        }
        Update: {
          amount?: number | null
          amount_cents?: number
          category?: string | null
          category_id?: string | null
          company_id?: string
          created_at?: string
          description?: string | null
          entered_by?: string | null
          expense_date?: string
          id?: string
          job_id?: string | null
          property_id?: string | null
          receipt_path?: string | null
          receipt_url?: string | null
          reimbursed_to?: string | null
          status?: string | null
          title?: string | null
          vendor?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "expenses_agent_id_fkey"
            columns: ["entered_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "expenses_agent_id_fkey"
            columns: ["entered_by"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "expenses_agent_id_fkey"
            columns: ["entered_by"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["user_id"]
          },
          {
            foreignKeyName: "expenses_category_id_fkey"
            columns: ["category_id"]
            isOneToOne: false
            referencedRelation: "expense_categories"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "expenses_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "expenses_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "expenses_job_id_fkey"
            columns: ["job_id"]
            isOneToOne: false
            referencedRelation: "jobs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "expenses_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "expenses_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "expenses_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "v_property_water"
            referencedColumns: ["property_id"]
          },
        ]
      }
      guide_media: {
        Row: {
          caption: string | null
          company_id: string
          created_at: string
          guide_id: string
          id: string
          media_type: string | null
          media_url: string | null
          property_id: string
          uploaded_by: string | null
        }
        Insert: {
          caption?: string | null
          company_id?: string
          created_at?: string
          guide_id: string
          id?: string
          media_type?: string | null
          media_url?: string | null
          property_id: string
          uploaded_by?: string | null
        }
        Update: {
          caption?: string | null
          company_id?: string
          created_at?: string
          guide_id?: string
          id?: string
          media_type?: string | null
          media_url?: string | null
          property_id?: string
          uploaded_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "gm_guide_same_tenant"
            columns: ["company_id", "guide_id"]
            isOneToOne: false
            referencedRelation: "pool_guides"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "gm_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "gm_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "gm_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "v_property_water"
            referencedColumns: ["company_id", "property_id"]
          },
          {
            foreignKeyName: "guide_media_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "guide_media_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
        ]
      }
      inspection_items: {
        Row: {
          company_id: string
          created_at: string
          id: string
          inspection_id: string
          item_key: string
          item_label: string
          note: string | null
          photo_paths: string[]
          rating: Database["public"]["Enums"]["inspection_rating"]
          sort_order: number
        }
        Insert: {
          company_id: string
          created_at?: string
          id?: string
          inspection_id: string
          item_key: string
          item_label: string
          note?: string | null
          photo_paths?: string[]
          rating: Database["public"]["Enums"]["inspection_rating"]
          sort_order: number
        }
        Update: {
          company_id?: string
          created_at?: string
          id?: string
          inspection_id?: string
          item_key?: string
          item_label?: string
          note?: string | null
          photo_paths?: string[]
          rating?: Database["public"]["Enums"]["inspection_rating"]
          sort_order?: number
        }
        Relationships: [
          {
            foreignKeyName: "inspection_items_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "inspection_items_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "inspection_items_inspection_id_fkey"
            columns: ["inspection_id"]
            isOneToOne: false
            referencedRelation: "inspection_summary"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "inspection_items_inspection_id_fkey"
            columns: ["inspection_id"]
            isOneToOne: false
            referencedRelation: "inspections"
            referencedColumns: ["id"]
          },
        ]
      }
      inspections: {
        Row: {
          approx_gallons: number | null
          cc_emails: string[]
          chem_ch: number | null
          chem_cya: number | null
          chem_fc: number | null
          chem_ph: number | null
          chem_salt: number | null
          chem_ta: number | null
          chem_tc: number | null
          chem_water_temp_f: number | null
          company_id: string
          created_at: string
          customer_id: string | null
          extra_photo_paths: string[]
          filter_make_model: string | null
          follow_up_needed: boolean
          heater_make_model: string | null
          id: string
          inspected_at: string
          inspector_name: string
          overall_condition: Database["public"]["Enums"]["inspection_overall"]
          pdf_path: string | null
          pool_type: string | null
          property_address: string
          property_city: string | null
          property_id: string | null
          property_state: string | null
          property_zip: string | null
          pump_make_model: string | null
          purchaser_company: string | null
          purchaser_email: string
          purchaser_name: string
          purchaser_phone: string | null
          purchaser_role: string | null
          report_id: string
          submitted_accuracy_m: number | null
          submitted_by: string | null
          submitted_lat: number | null
          submitted_lng: number | null
          summary_notes: string | null
        }
        Insert: {
          approx_gallons?: number | null
          cc_emails?: string[]
          chem_ch?: number | null
          chem_cya?: number | null
          chem_fc?: number | null
          chem_ph?: number | null
          chem_salt?: number | null
          chem_ta?: number | null
          chem_tc?: number | null
          chem_water_temp_f?: number | null
          company_id: string
          created_at?: string
          customer_id?: string | null
          extra_photo_paths?: string[]
          filter_make_model?: string | null
          follow_up_needed?: boolean
          heater_make_model?: string | null
          id?: string
          inspected_at: string
          inspector_name: string
          overall_condition: Database["public"]["Enums"]["inspection_overall"]
          pdf_path?: string | null
          pool_type?: string | null
          property_address: string
          property_city?: string | null
          property_id?: string | null
          property_state?: string | null
          property_zip?: string | null
          pump_make_model?: string | null
          purchaser_company?: string | null
          purchaser_email: string
          purchaser_name: string
          purchaser_phone?: string | null
          purchaser_role?: string | null
          report_id: string
          submitted_accuracy_m?: number | null
          submitted_by?: string | null
          submitted_lat?: number | null
          submitted_lng?: number | null
          summary_notes?: string | null
        }
        Update: {
          approx_gallons?: number | null
          cc_emails?: string[]
          chem_ch?: number | null
          chem_cya?: number | null
          chem_fc?: number | null
          chem_ph?: number | null
          chem_salt?: number | null
          chem_ta?: number | null
          chem_tc?: number | null
          chem_water_temp_f?: number | null
          company_id?: string
          created_at?: string
          customer_id?: string | null
          extra_photo_paths?: string[]
          filter_make_model?: string | null
          follow_up_needed?: boolean
          heater_make_model?: string | null
          id?: string
          inspected_at?: string
          inspector_name?: string
          overall_condition?: Database["public"]["Enums"]["inspection_overall"]
          pdf_path?: string | null
          pool_type?: string | null
          property_address?: string
          property_city?: string | null
          property_id?: string | null
          property_state?: string | null
          property_zip?: string | null
          pump_make_model?: string | null
          purchaser_company?: string | null
          purchaser_email?: string
          purchaser_name?: string
          purchaser_phone?: string | null
          purchaser_role?: string | null
          report_id?: string
          submitted_accuracy_m?: number | null
          submitted_by?: string | null
          submitted_lat?: number | null
          submitted_lng?: number | null
          summary_notes?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "inspections_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "inspections_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "inspections_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "inspections_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "inspections_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "inspections_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "v_property_water"
            referencedColumns: ["property_id"]
          },
        ]
      }
      invoice_line_items: {
        Row: {
          amount: number | null
          company_id: string
          description: string
          dosage_id: string | null
          id: string
          invoice_id: string
          product_id: string | null
          quantity: number
          sort_order: number
          taxable: boolean
          unit_amount: number | null
          unit_price_cents: number
        }
        Insert: {
          amount?: number | null
          company_id?: string
          description: string
          dosage_id?: string | null
          id?: string
          invoice_id: string
          product_id?: string | null
          quantity?: number
          sort_order?: number
          taxable?: boolean
          unit_amount?: number | null
          unit_price_cents?: number
        }
        Update: {
          amount?: number | null
          company_id?: string
          description?: string
          dosage_id?: string | null
          id?: string
          invoice_id?: string
          product_id?: string | null
          quantity?: number
          sort_order?: number
          taxable?: boolean
          unit_amount?: number | null
          unit_price_cents?: number
        }
        Relationships: [
          {
            foreignKeyName: "ili_invoice_same_tenant"
            columns: ["company_id", "invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "invoice_line_items_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoice_line_items_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "invoice_line_items_dosage_id_fkey"
            columns: ["dosage_id"]
            isOneToOne: false
            referencedRelation: "dosages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoice_line_items_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products_services"
            referencedColumns: ["id"]
          },
        ]
      }
      invoice_properties: {
        Row: {
          company_id: string
          id: string
          invoice_id: string
          property_id: string
        }
        Insert: {
          company_id?: string
          id?: string
          invoice_id: string
          property_id: string
        }
        Update: {
          company_id?: string
          id?: string
          invoice_id?: string
          property_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "invoice_properties_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoice_properties_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "ip_invoice_same_tenant"
            columns: ["company_id", "invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "ip_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "ip_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "ip_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "v_property_water"
            referencedColumns: ["company_id", "property_id"]
          },
        ]
      }
      invoices: {
        Row: {
          accept_ach: boolean | null
          accept_card: boolean | null
          amount_due: number
          amount_paid: number
          company_id: string
          contract_text: string | null
          created_at: string
          created_by: string | null
          currency: string | null
          customer_id: string
          description: string | null
          due_date: string | null
          id: string
          internal_notes: string | null
          invoice_number: number | null
          issued_at: string
          job_id: string | null
          notes: string | null
          paid_at: string | null
          property_id: string | null
          sent_at: string | null
          service_agreement_id: string | null
          status: Database["public"]["Enums"]["invoice_status"]
          stripe_customer_id: string | null
          stripe_invoice_id: string | null
          stripe_payment_intent_id: string | null
          subtotal_cents: number
          tax_cents: number
          updated_at: string
          void_reason: string | null
          voided_at: string | null
          voided_by: string | null
          write_off_reason: string | null
          written_off_at: string | null
          written_off_by: string | null
        }
        Insert: {
          accept_ach?: boolean | null
          accept_card?: boolean | null
          amount_due?: number
          amount_paid?: number
          company_id?: string
          contract_text?: string | null
          created_at?: string
          created_by?: string | null
          currency?: string | null
          customer_id: string
          description?: string | null
          due_date?: string | null
          id?: string
          internal_notes?: string | null
          invoice_number?: number | null
          issued_at?: string
          job_id?: string | null
          notes?: string | null
          paid_at?: string | null
          property_id?: string | null
          sent_at?: string | null
          service_agreement_id?: string | null
          status?: Database["public"]["Enums"]["invoice_status"]
          stripe_customer_id?: string | null
          stripe_invoice_id?: string | null
          stripe_payment_intent_id?: string | null
          subtotal_cents?: number
          tax_cents?: number
          updated_at?: string
          void_reason?: string | null
          voided_at?: string | null
          voided_by?: string | null
          write_off_reason?: string | null
          written_off_at?: string | null
          written_off_by?: string | null
        }
        Update: {
          accept_ach?: boolean | null
          accept_card?: boolean | null
          amount_due?: number
          amount_paid?: number
          company_id?: string
          contract_text?: string | null
          created_at?: string
          created_by?: string | null
          currency?: string | null
          customer_id?: string
          description?: string | null
          due_date?: string | null
          id?: string
          internal_notes?: string | null
          invoice_number?: number | null
          issued_at?: string
          job_id?: string | null
          notes?: string | null
          paid_at?: string | null
          property_id?: string | null
          sent_at?: string | null
          service_agreement_id?: string | null
          status?: Database["public"]["Enums"]["invoice_status"]
          stripe_customer_id?: string | null
          stripe_invoice_id?: string | null
          stripe_payment_intent_id?: string | null
          subtotal_cents?: number
          tax_cents?: number
          updated_at?: string
          void_reason?: string | null
          voided_at?: string | null
          voided_by?: string | null
          write_off_reason?: string | null
          written_off_at?: string | null
          written_off_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "invoices_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoices_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "invoices_customer_same_tenant"
            columns: ["company_id", "customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "invoices_job_same_tenant"
            columns: ["company_id", "job_id"]
            isOneToOne: false
            referencedRelation: "jobs"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "invoices_service_agreement_id_fkey"
            columns: ["service_agreement_id"]
            isOneToOne: false
            referencedRelation: "service_agreements"
            referencedColumns: ["id"]
          },
        ]
      }
      job_notes: {
        Row: {
          body: string
          company_id: string
          created_at: string
          id: string
          job_id: string
          updated_at: string
          user_id: string | null
        }
        Insert: {
          body: string
          company_id?: string
          created_at?: string
          id?: string
          job_id: string
          updated_at?: string
          user_id?: string | null
        }
        Update: {
          body?: string
          company_id?: string
          created_at?: string
          id?: string
          job_id?: string
          updated_at?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "job_notes_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "job_notes_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "job_notes_job_same_tenant"
            columns: ["company_id", "job_id"]
            isOneToOne: false
            referencedRelation: "jobs"
            referencedColumns: ["company_id", "id"]
          },
        ]
      }
      job_team_members: {
        Row: {
          agent_id: string
          company_id: string
          id: string
          job_id: string
        }
        Insert: {
          agent_id: string
          company_id?: string
          id?: string
          job_id: string
        }
        Update: {
          agent_id?: string
          company_id?: string
          id?: string
          job_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "job_team_members_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "job_team_members_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "job_team_members_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["user_id"]
          },
          {
            foreignKeyName: "job_team_members_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "job_team_members_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "job_team_members_job_id_fkey"
            columns: ["job_id"]
            isOneToOne: false
            referencedRelation: "jobs"
            referencedColumns: ["id"]
          },
        ]
      }
      job_time_entries: {
        Row: {
          agent_id: string
          company_id: string
          created_at: string
          duration_minutes: number | null
          ended_at: string | null
          id: string
          job_id: string
          note: string | null
          started_at: string
          updated_at: string
        }
        Insert: {
          agent_id: string
          company_id?: string
          created_at?: string
          duration_minutes?: number | null
          ended_at?: string | null
          id?: string
          job_id: string
          note?: string | null
          started_at?: string
          updated_at?: string
        }
        Update: {
          agent_id?: string
          company_id?: string
          created_at?: string
          duration_minutes?: number | null
          ended_at?: string | null
          id?: string
          job_id?: string
          note?: string | null
          started_at?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "job_time_entries_agent_same_tenant"
            columns: ["company_id", "agent_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "job_time_entries_agent_same_tenant"
            columns: ["company_id", "agent_id"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "job_time_entries_agent_same_tenant"
            columns: ["company_id", "agent_id"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["company_id", "user_id"]
          },
          {
            foreignKeyName: "job_time_entries_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "job_time_entries_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "job_time_entries_job_same_tenant"
            columns: ["company_id", "job_id"]
            isOneToOne: false
            referencedRelation: "jobs"
            referencedColumns: ["company_id", "id"]
          },
        ]
      }
      jobs: {
        Row: {
          actual_cost: number | null
          actual_cost_cents: number
          assigned_agent_id: string | null
          company_id: string
          completed_at: string | null
          created_at: string
          created_by: string | null
          customer_id: string
          deleted_at: string | null
          description: string | null
          estimated_cost: number | null
          estimated_cost_cents: number
          id: string
          job_number: number | null
          job_type: string | null
          priority: Database["public"]["Enums"]["job_priority"]
          property_id: string | null
          quote_id: string | null
          route_order: number | null
          salesperson_id: string | null
          scheduled_date: string | null
          scheduled_time: string | null
          status: Database["public"]["Enums"]["job_status"]
          title: string
          updated_at: string
          work_order_id: string | null
        }
        Insert: {
          actual_cost?: number | null
          actual_cost_cents?: number
          assigned_agent_id?: string | null
          company_id?: string
          completed_at?: string | null
          created_at?: string
          created_by?: string | null
          customer_id: string
          deleted_at?: string | null
          description?: string | null
          estimated_cost?: number | null
          estimated_cost_cents?: number
          id?: string
          job_number?: number | null
          job_type?: string | null
          priority?: Database["public"]["Enums"]["job_priority"]
          property_id?: string | null
          quote_id?: string | null
          route_order?: number | null
          salesperson_id?: string | null
          scheduled_date?: string | null
          scheduled_time?: string | null
          status?: Database["public"]["Enums"]["job_status"]
          title: string
          updated_at?: string
          work_order_id?: string | null
        }
        Update: {
          actual_cost?: number | null
          actual_cost_cents?: number
          assigned_agent_id?: string | null
          company_id?: string
          completed_at?: string | null
          created_at?: string
          created_by?: string | null
          customer_id?: string
          deleted_at?: string | null
          description?: string | null
          estimated_cost?: number | null
          estimated_cost_cents?: number
          id?: string
          job_number?: number | null
          job_type?: string | null
          priority?: Database["public"]["Enums"]["job_priority"]
          property_id?: string | null
          quote_id?: string | null
          route_order?: number | null
          salesperson_id?: string | null
          scheduled_date?: string | null
          scheduled_time?: string | null
          status?: Database["public"]["Enums"]["job_status"]
          title?: string
          updated_at?: string
          work_order_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "jobs_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "jobs_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "jobs_customer_same_tenant"
            columns: ["company_id", "customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "jobs_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "jobs_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "jobs_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "v_property_water"
            referencedColumns: ["company_id", "property_id"]
          },
          {
            foreignKeyName: "jobs_quote_same_tenant"
            columns: ["company_id", "quote_id"]
            isOneToOne: false
            referencedRelation: "quotes"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "jobs_salesperson_same_tenant"
            columns: ["company_id", "salesperson_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "jobs_salesperson_same_tenant"
            columns: ["company_id", "salesperson_id"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "jobs_salesperson_same_tenant"
            columns: ["company_id", "salesperson_id"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["company_id", "user_id"]
          },
          {
            foreignKeyName: "jobs_work_order_same_tenant"
            columns: ["company_id", "work_order_id"]
            isOneToOne: false
            referencedRelation: "work_orders"
            referencedColumns: ["company_id", "id"]
          },
        ]
      }
      lead_seen_at: {
        Row: {
          company_id: string
          seen_at: string | null
          user_id: string
        }
        Insert: {
          company_id?: string
          seen_at?: string | null
          user_id: string
        }
        Update: {
          company_id?: string
          seen_at?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "lead_seen_at_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lead_seen_at_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "lsa_profile_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lsa_profile_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "user_roles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lsa_profile_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "user_roles"
            referencedColumns: ["user_id"]
          },
        ]
      }
      notification_preferences: {
        Row: {
          company_id: string
          created_at: string
          id: string
          notify_location_archived: boolean | null
          notify_missed_routes: boolean | null
          notify_new_jobs: boolean | null
          notify_new_leads: boolean | null
          notify_route_changes: boolean | null
          updated_at: string
          user_id: string
        }
        Insert: {
          company_id?: string
          created_at?: string
          id?: string
          notify_location_archived?: boolean | null
          notify_missed_routes?: boolean | null
          notify_new_jobs?: boolean | null
          notify_new_leads?: boolean | null
          notify_route_changes?: boolean | null
          updated_at?: string
          user_id: string
        }
        Update: {
          company_id?: string
          created_at?: string
          id?: string
          notify_location_archived?: boolean | null
          notify_missed_routes?: boolean | null
          notify_new_jobs?: boolean | null
          notify_new_leads?: boolean | null
          notify_route_changes?: boolean | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "notification_preferences_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "notification_preferences_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "np_profile_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "np_profile_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "np_profile_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["user_id"]
          },
        ]
      }
      notification_tracking_prefs: {
        Row: {
          company_id: string
          created_at: string
          enabled: boolean | null
          id: string
          observer_id: string
          tracked_user_id: string
          updated_at: string
        }
        Insert: {
          company_id?: string
          created_at?: string
          enabled?: boolean | null
          id?: string
          observer_id: string
          tracked_user_id: string
          updated_at?: string
        }
        Update: {
          company_id?: string
          created_at?: string
          enabled?: boolean | null
          id?: string
          observer_id?: string
          tracked_user_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "notification_tracking_prefs_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "notification_tracking_prefs_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "ntp_observer_fkey"
            columns: ["observer_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ntp_observer_fkey"
            columns: ["observer_id"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ntp_observer_fkey"
            columns: ["observer_id"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["user_id"]
          },
          {
            foreignKeyName: "ntp_tracked_fkey"
            columns: ["tracked_user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ntp_tracked_fkey"
            columns: ["tracked_user_id"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ntp_tracked_fkey"
            columns: ["tracked_user_id"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["user_id"]
          },
        ]
      }
      payments: {
        Row: {
          amount_cents: number
          company_id: string
          created_at: string
          customer_id: string
          fee_cents: number
          id: string
          invoice_id: string | null
          method: Database["public"]["Enums"]["payment_method"]
          net_cents: number
          notes: string | null
          received_at: string
          refunded_cents: number
          status: Database["public"]["Enums"]["payment_status"]
          stripe_charge_id: string | null
          stripe_event_id: string | null
          stripe_payment_intent_id: string | null
        }
        Insert: {
          amount_cents: number
          company_id?: string
          created_at?: string
          customer_id: string
          fee_cents?: number
          id?: string
          invoice_id?: string | null
          method?: Database["public"]["Enums"]["payment_method"]
          net_cents?: number
          notes?: string | null
          received_at?: string
          refunded_cents?: number
          status?: Database["public"]["Enums"]["payment_status"]
          stripe_charge_id?: string | null
          stripe_event_id?: string | null
          stripe_payment_intent_id?: string | null
        }
        Update: {
          amount_cents?: number
          company_id?: string
          created_at?: string
          customer_id?: string
          fee_cents?: number
          id?: string
          invoice_id?: string | null
          method?: Database["public"]["Enums"]["payment_method"]
          net_cents?: number
          notes?: string | null
          received_at?: string
          refunded_cents?: number
          status?: Database["public"]["Enums"]["payment_status"]
          stripe_charge_id?: string | null
          stripe_event_id?: string | null
          stripe_payment_intent_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "payments_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payments_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "payments_customer_same_tenant"
            columns: ["company_id", "customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "payments_invoice_same_tenant"
            columns: ["company_id", "invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["company_id", "id"]
          },
        ]
      }
      pending_invites: {
        Row: {
          created_at: string
          email: string
          expires_at: string
          id: string
          invited_by: string | null
          invited_company_id: string
          invited_role: Database["public"]["Enums"]["company_role"]
        }
        Insert: {
          created_at?: string
          email: string
          expires_at?: string
          id?: string
          invited_by?: string | null
          invited_company_id: string
          invited_role: Database["public"]["Enums"]["company_role"]
        }
        Update: {
          created_at?: string
          email?: string
          expires_at?: string
          id?: string
          invited_by?: string | null
          invited_company_id?: string
          invited_role?: Database["public"]["Enums"]["company_role"]
        }
        Relationships: [
          {
            foreignKeyName: "pending_invites_invited_company_id_fkey"
            columns: ["invited_company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pending_invites_invited_company_id_fkey"
            columns: ["invited_company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
        ]
      }
      photo_comments: {
        Row: {
          body: string | null
          company_id: string
          created_at: string
          id: string
          photo_id: string
          updated_at: string
          user_id: string
        }
        Insert: {
          body?: string | null
          company_id?: string
          created_at?: string
          id?: string
          photo_id: string
          updated_at?: string
          user_id: string
        }
        Update: {
          body?: string | null
          company_id?: string
          created_at?: string
          id?: string
          photo_id?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "pc_photo_same_tenant"
            columns: ["company_id", "photo_id"]
            isOneToOne: false
            referencedRelation: "location_photos"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "pc_photo_same_tenant"
            columns: ["company_id", "photo_id"]
            isOneToOne: false
            referencedRelation: "visit_photos"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "photo_comments_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "photo_comments_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
        ]
      }
      platform_admin_audit: {
        Row: {
          action: string
          actor_user_id: string
          at: string
          id: string
          params: Json
          target_company_id: string | null
        }
        Insert: {
          action: string
          actor_user_id: string
          at?: string
          id?: string
          params?: Json
          target_company_id?: string | null
        }
        Update: {
          action?: string
          actor_user_id?: string
          at?: string
          id?: string
          params?: Json
          target_company_id?: string | null
        }
        Relationships: []
      }
      platform_admins: {
        Row: {
          granted_at: string
          granted_by: string | null
          user_id: string
        }
        Insert: {
          granted_at?: string
          granted_by?: string | null
          user_id: string
        }
        Update: {
          granted_at?: string
          granted_by?: string | null
          user_id?: string
        }
        Relationships: []
      }
      pool_guides: {
        Row: {
          body: string | null
          company_id: string
          content: string | null
          created_at: string
          created_by: string | null
          id: string
          property_id: string
          title: string
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          body?: string | null
          company_id?: string
          content?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          property_id: string
          title: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          body?: string | null
          company_id?: string
          content?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          property_id?: string
          title?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "pool_guides_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pool_guides_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "pool_guides_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pool_guides_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pool_guides_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "v_property_water"
            referencedColumns: ["property_id"]
          },
        ]
      }
      products_services: {
        Row: {
          active: boolean
          category: string | null
          company_id: string
          created_at: string
          description: string | null
          id: string
          kind: string
          name: string
          taxable: boolean
          type: string | null
          unit_cost: number | null
          unit_cost_cents: number
          unit_price_cents: number
          updated_at: string | null
        }
        Insert: {
          active?: boolean
          category?: string | null
          company_id?: string
          created_at?: string
          description?: string | null
          id?: string
          kind?: string
          name: string
          taxable?: boolean
          type?: string | null
          unit_cost?: number | null
          unit_cost_cents?: number
          unit_price_cents?: number
          updated_at?: string | null
        }
        Update: {
          active?: boolean
          category?: string | null
          company_id?: string
          created_at?: string
          description?: string | null
          id?: string
          kind?: string
          name?: string
          taxable?: boolean
          type?: string | null
          unit_cost?: number | null
          unit_cost_cents?: number
          unit_price_cents?: number
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "products_services_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "products_services_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
        ]
      }
      profiles: {
        Row: {
          active: boolean
          agent_type: string
          avatar_url: string | null
          company_id: string
          created_at: string
          email: string | null
          full_name: string
          id: string
          must_change_password: boolean
          phone: string | null
          record_scope: Database["public"]["Enums"]["record_scope"]
          role: Database["public"]["Enums"]["company_role"]
          updated_at: string
          user_id: string | null
          username: string | null
        }
        Insert: {
          active?: boolean
          agent_type?: string
          avatar_url?: string | null
          company_id?: string
          created_at?: string
          email?: string | null
          full_name?: string
          id: string
          must_change_password?: boolean
          phone?: string | null
          record_scope?: Database["public"]["Enums"]["record_scope"]
          role?: Database["public"]["Enums"]["company_role"]
          updated_at?: string
          user_id?: string | null
          username?: string | null
        }
        Update: {
          active?: boolean
          agent_type?: string
          avatar_url?: string | null
          company_id?: string
          created_at?: string
          email?: string | null
          full_name?: string
          id?: string
          must_change_password?: boolean
          phone?: string | null
          record_scope?: Database["public"]["Enums"]["record_scope"]
          role?: Database["public"]["Enums"]["company_role"]
          updated_at?: string
          user_id?: string | null
          username?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "profiles_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "profiles_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
        ]
      }
      properties: {
        Row: {
          access_notes: string | null
          active: boolean
          city: string | null
          company_id: string
          created_at: string
          customer_id: string
          gate_code: string | null
          has_screen_enclosure: boolean
          heavy_debris_load: boolean
          id: string
          latitude: number | null
          line1: string
          line2: string | null
          longitude: number | null
          nickname: string | null
          pet_info: string | null
          postal_code: string | null
          preferred_time: string | null
          property_code: string | null
          send_visit_reports: boolean
          service_notes: string | null
          state: string | null
          tax_group: string | null
          updated_at: string
          zone: string | null
        }
        Insert: {
          access_notes?: string | null
          active?: boolean
          city?: string | null
          company_id?: string
          created_at?: string
          customer_id: string
          gate_code?: string | null
          has_screen_enclosure?: boolean
          heavy_debris_load?: boolean
          id?: string
          latitude?: number | null
          line1: string
          line2?: string | null
          longitude?: number | null
          nickname?: string | null
          pet_info?: string | null
          postal_code?: string | null
          preferred_time?: string | null
          property_code?: string | null
          send_visit_reports?: boolean
          service_notes?: string | null
          state?: string | null
          tax_group?: string | null
          updated_at?: string
          zone?: string | null
        }
        Update: {
          access_notes?: string | null
          active?: boolean
          city?: string | null
          company_id?: string
          created_at?: string
          customer_id?: string
          gate_code?: string | null
          has_screen_enclosure?: boolean
          heavy_debris_load?: boolean
          id?: string
          latitude?: number | null
          line1?: string
          line2?: string | null
          longitude?: number | null
          nickname?: string | null
          pet_info?: string | null
          postal_code?: string | null
          preferred_time?: string | null
          property_code?: string | null
          send_visit_reports?: boolean
          service_notes?: string | null
          state?: string | null
          tax_group?: string | null
          updated_at?: string
          zone?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "properties_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "properties_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "properties_customer_same_tenant"
            columns: ["company_id", "customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["company_id", "id"]
          },
        ]
      }
      push_tokens: {
        Row: {
          company_id: string
          created_at: string
          device_name: string | null
          id: string
          platform: string | null
          token: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          company_id?: string
          created_at?: string
          device_name?: string | null
          id?: string
          platform?: string | null
          token?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          company_id?: string
          created_at?: string
          device_name?: string | null
          id?: string
          platform?: string | null
          token?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "pt_profile_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pt_profile_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pt_profile_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["user_id"]
          },
          {
            foreignKeyName: "push_tokens_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "push_tokens_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
        ]
      }
      quote_deposit_holds: {
        Row: {
          amount_cents: number
          company_id: string
          created_at: string
          customer_id: string | null
          expires_at: string
          id: string
          quote_id: string
          resolution_note: string | null
          resolved_at: string | null
          source: string
          status: string
          stripe_object_id: string
          stripe_object_kind: string
        }
        Insert: {
          amount_cents: number
          company_id: string
          created_at?: string
          customer_id?: string | null
          expires_at: string
          id?: string
          quote_id: string
          resolution_note?: string | null
          resolved_at?: string | null
          source: string
          status?: string
          stripe_object_id: string
          stripe_object_kind: string
        }
        Update: {
          amount_cents?: number
          company_id?: string
          created_at?: string
          customer_id?: string | null
          expires_at?: string
          id?: string
          quote_id?: string
          resolution_note?: string | null
          resolved_at?: string | null
          source?: string
          status?: string
          stripe_object_id?: string
          stripe_object_kind?: string
        }
        Relationships: [
          {
            foreignKeyName: "quote_deposit_holds_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quote_deposit_holds_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "quote_deposit_holds_quote_id_fkey"
            columns: ["quote_id"]
            isOneToOne: false
            referencedRelation: "quotes"
            referencedColumns: ["id"]
          },
        ]
      }
      quote_line_items: {
        Row: {
          amount: number | null
          company_id: string
          description: string
          id: string
          image_url: string | null
          product_id: string | null
          quantity: number
          quote_id: string
          sort_order: number
          taxable: boolean
          unit_amount: number | null
          unit_price_cents: number
        }
        Insert: {
          amount?: number | null
          company_id?: string
          description: string
          id?: string
          image_url?: string | null
          product_id?: string | null
          quantity?: number
          quote_id: string
          sort_order?: number
          taxable?: boolean
          unit_amount?: number | null
          unit_price_cents?: number
        }
        Update: {
          amount?: number | null
          company_id?: string
          description?: string
          id?: string
          image_url?: string | null
          product_id?: string | null
          quantity?: number
          quote_id?: string
          sort_order?: number
          taxable?: boolean
          unit_amount?: number | null
          unit_price_cents?: number
        }
        Relationships: [
          {
            foreignKeyName: "quote_line_items_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quote_line_items_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "quote_line_items_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quote_line_items_quote_id_fkey"
            columns: ["quote_id"]
            isOneToOne: false
            referencedRelation: "quotes"
            referencedColumns: ["id"]
          },
        ]
      }
      quotes: {
        Row: {
          amount_total: number
          approved_at: string | null
          company_id: string
          contract_text: string | null
          converted_at: string | null
          created_at: string
          created_by: string | null
          customer_id: string
          decline_reason: string | null
          declined_at: string | null
          deposit_mode: string | null
          deposit_paid_cents: number
          deposit_required_cents: number
          deposit_type: string | null
          deposit_value: number | null
          discount_amount: number | null
          id: string
          internal_notes: string | null
          notes: string | null
          property_id: string | null
          quote_number: number | null
          rejected_at: string | null
          salesperson_id: string | null
          sent_at: string | null
          status: Database["public"]["Enums"]["quote_status"]
          subject: string | null
          subtotal_cents: number
          tax_cents: number
          tax_rate: number | null
          updated_at: string
          valid_until: string | null
          viewed_at: string | null
          work_order_id: string | null
        }
        Insert: {
          amount_total?: number
          approved_at?: string | null
          company_id?: string
          contract_text?: string | null
          converted_at?: string | null
          created_at?: string
          created_by?: string | null
          customer_id: string
          decline_reason?: string | null
          declined_at?: string | null
          deposit_mode?: string | null
          deposit_paid_cents?: number
          deposit_required_cents?: number
          deposit_type?: string | null
          deposit_value?: number | null
          discount_amount?: number | null
          id?: string
          internal_notes?: string | null
          notes?: string | null
          property_id?: string | null
          quote_number?: number | null
          rejected_at?: string | null
          salesperson_id?: string | null
          sent_at?: string | null
          status?: Database["public"]["Enums"]["quote_status"]
          subject?: string | null
          subtotal_cents?: number
          tax_cents?: number
          tax_rate?: number | null
          updated_at?: string
          valid_until?: string | null
          viewed_at?: string | null
          work_order_id?: string | null
        }
        Update: {
          amount_total?: number
          approved_at?: string | null
          company_id?: string
          contract_text?: string | null
          converted_at?: string | null
          created_at?: string
          created_by?: string | null
          customer_id?: string
          decline_reason?: string | null
          declined_at?: string | null
          deposit_mode?: string | null
          deposit_paid_cents?: number
          deposit_required_cents?: number
          deposit_type?: string | null
          deposit_value?: number | null
          discount_amount?: number | null
          id?: string
          internal_notes?: string | null
          notes?: string | null
          property_id?: string | null
          quote_number?: number | null
          rejected_at?: string | null
          salesperson_id?: string | null
          sent_at?: string | null
          status?: Database["public"]["Enums"]["quote_status"]
          subject?: string | null
          subtotal_cents?: number
          tax_cents?: number
          tax_rate?: number | null
          updated_at?: string
          valid_until?: string | null
          viewed_at?: string | null
          work_order_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "quotes_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quotes_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "quotes_customer_same_tenant"
            columns: ["company_id", "customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "quotes_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "quotes_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "quotes_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "v_property_water"
            referencedColumns: ["company_id", "property_id"]
          },
          {
            foreignKeyName: "quotes_salesperson_same_tenant"
            columns: ["company_id", "salesperson_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "quotes_work_order_same_tenant"
            columns: ["company_id", "work_order_id"]
            isOneToOne: false
            referencedRelation: "work_orders"
            referencedColumns: ["company_id", "id"]
          },
        ]
      }
      rate_limit_counters: {
        Row: {
          bucket_key: string
          expires_at: string
          hits: number
          window_start: string
        }
        Insert: {
          bucket_key: string
          expires_at: string
          hits?: number
          window_start: string
        }
        Update: {
          bucket_key?: string
          expires_at?: string
          hits?: number
          window_start?: string
        }
        Relationships: []
      }
      reading_definitions: {
        Row: {
          active: boolean
          allowed_values: string[] | null
          code: string
          company_id: string
          created_at: string
          default_value: string | null
          id: string
          kind: Database["public"]["Enums"]["reading_kind"]
          label: string
          sort_order: number
          target_max: number | null
          target_min: number | null
          unit: string | null
        }
        Insert: {
          active?: boolean
          allowed_values?: string[] | null
          code: string
          company_id?: string
          created_at?: string
          default_value?: string | null
          id?: string
          kind?: Database["public"]["Enums"]["reading_kind"]
          label: string
          sort_order?: number
          target_max?: number | null
          target_min?: number | null
          unit?: string | null
        }
        Update: {
          active?: boolean
          allowed_values?: string[] | null
          code?: string
          company_id?: string
          created_at?: string
          default_value?: string | null
          id?: string
          kind?: Database["public"]["Enums"]["reading_kind"]
          label?: string
          sort_order?: number
          target_max?: number | null
          target_min?: number | null
          unit?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "reading_definitions_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reading_definitions_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
        ]
      }
      readings: {
        Row: {
          body_of_water_id: string
          company_id: string
          definition_id: string
          id: string
          recorded_at: string
          recorded_by: string | null
          value_numeric: number | null
          value_text: string | null
          visit_id: string
        }
        Insert: {
          body_of_water_id: string
          company_id?: string
          definition_id: string
          id?: string
          recorded_at?: string
          recorded_by?: string | null
          value_numeric?: number | null
          value_text?: string | null
          visit_id: string
        }
        Update: {
          body_of_water_id?: string
          company_id?: string
          definition_id?: string
          id?: string
          recorded_at?: string
          recorded_by?: string | null
          value_numeric?: number | null
          value_text?: string | null
          visit_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "readings_body_same_tenant"
            columns: ["company_id", "body_of_water_id"]
            isOneToOne: false
            referencedRelation: "bodies_of_water"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "readings_body_same_tenant"
            columns: ["company_id", "body_of_water_id"]
            isOneToOne: false
            referencedRelation: "water_bodies"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "readings_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "readings_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "readings_definition_id_fkey"
            columns: ["definition_id"]
            isOneToOne: false
            referencedRelation: "reading_definitions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "readings_recorded_by_fkey"
            columns: ["recorded_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "readings_recorded_by_fkey"
            columns: ["recorded_by"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "readings_recorded_by_fkey"
            columns: ["recorded_by"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["user_id"]
          },
          {
            foreignKeyName: "readings_visit_same_tenant"
            columns: ["company_id", "visit_id"]
            isOneToOne: false
            referencedRelation: "visits"
            referencedColumns: ["company_id", "id"]
          },
        ]
      }
      recommended_upgrades: {
        Row: {
          company_id: string
          created_at: string
          created_by: string | null
          description: string | null
          id: string
          property_id: string
          title: string | null
          updated_at: string
        }
        Insert: {
          company_id?: string
          created_at?: string
          created_by?: string | null
          description?: string | null
          id?: string
          property_id: string
          title?: string | null
          updated_at?: string
        }
        Update: {
          company_id?: string
          created_at?: string
          created_by?: string | null
          description?: string | null
          id?: string
          property_id?: string
          title?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "recommended_upgrades_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "recommended_upgrades_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "ru_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "ru_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "ru_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "v_property_water"
            referencedColumns: ["company_id", "property_id"]
          },
        ]
      }
      recurring_invoice_configs: {
        Row: {
          active: boolean | null
          amount: number | null
          company_id: string
          created_at: string
          customer_id: string
          day_of_month: number | null
          description: string | null
          id: string
          last_generated_at: string | null
          property_id: string | null
          updated_at: string
        }
        Insert: {
          active?: boolean | null
          amount?: number | null
          company_id?: string
          created_at?: string
          customer_id: string
          day_of_month?: number | null
          description?: string | null
          id?: string
          last_generated_at?: string | null
          property_id?: string | null
          updated_at?: string
        }
        Update: {
          active?: boolean | null
          amount?: number | null
          company_id?: string
          created_at?: string
          customer_id?: string
          day_of_month?: number | null
          description?: string | null
          id?: string
          last_generated_at?: string | null
          property_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "recurring_invoice_configs_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "recurring_invoice_configs_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "ric_customer_same_tenant"
            columns: ["company_id", "customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "ric_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "ric_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "ric_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "v_property_water"
            referencedColumns: ["company_id", "property_id"]
          },
        ]
      }
      route_assignments: {
        Row: {
          active: boolean
          agent_id: string | null
          anchor_date: string | null
          company_id: string
          created_at: string
          day_of_week: number
          end_date: string | null
          id: string
          property_id: string
          route_order: number
          service_agreement_id: string | null
          start_date: string
          updated_at: string
          visit_frequency: Database["public"]["Enums"]["visit_frequency"]
        }
        Insert: {
          active?: boolean
          agent_id?: string | null
          anchor_date?: string | null
          company_id?: string
          created_at?: string
          day_of_week: number
          end_date?: string | null
          id?: string
          property_id: string
          route_order?: number
          service_agreement_id?: string | null
          start_date?: string
          updated_at?: string
          visit_frequency?: Database["public"]["Enums"]["visit_frequency"]
        }
        Update: {
          active?: boolean
          agent_id?: string | null
          anchor_date?: string | null
          company_id?: string
          created_at?: string
          day_of_week?: number
          end_date?: string | null
          id?: string
          property_id?: string
          route_order?: number
          service_agreement_id?: string | null
          start_date?: string
          updated_at?: string
          visit_frequency?: Database["public"]["Enums"]["visit_frequency"]
        }
        Relationships: [
          {
            foreignKeyName: "assignment_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "assignment_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "assignment_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "v_property_water"
            referencedColumns: ["company_id", "property_id"]
          },
          {
            foreignKeyName: "route_assignments_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "route_assignments_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "route_assignments_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["user_id"]
          },
          {
            foreignKeyName: "route_assignments_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "route_assignments_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "route_assignments_service_agreement_id_fkey"
            columns: ["service_agreement_id"]
            isOneToOne: false
            referencedRelation: "service_agreements"
            referencedColumns: ["id"]
          },
        ]
      }
      route_change_log: {
        Row: {
          action: string
          actor_id: string | null
          agent_id: string | null
          assignment_id: string | null
          changed_at: string
          company_id: string
          day_of_week: number | null
          details: Json | null
          id: string
          location_label: string | null
          previous_agent_id: string | null
          previous_day_of_week: number | null
          previous_route_order: number | null
          property_id: string | null
          route_order: number | null
          source: string | null
        }
        Insert: {
          action: string
          actor_id?: string | null
          agent_id?: string | null
          assignment_id?: string | null
          changed_at?: string
          company_id?: string
          day_of_week?: number | null
          details?: Json | null
          id?: string
          location_label?: string | null
          previous_agent_id?: string | null
          previous_day_of_week?: number | null
          previous_route_order?: number | null
          property_id?: string | null
          route_order?: number | null
          source?: string | null
        }
        Update: {
          action?: string
          actor_id?: string | null
          agent_id?: string | null
          assignment_id?: string | null
          changed_at?: string
          company_id?: string
          day_of_week?: number | null
          details?: Json | null
          id?: string
          location_label?: string | null
          previous_agent_id?: string | null
          previous_day_of_week?: number | null
          previous_route_order?: number | null
          property_id?: string | null
          route_order?: number | null
          source?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "route_change_log_actor_id_fkey"
            columns: ["actor_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "route_change_log_actor_id_fkey"
            columns: ["actor_id"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "route_change_log_actor_id_fkey"
            columns: ["actor_id"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["user_id"]
          },
          {
            foreignKeyName: "route_change_log_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "route_change_log_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "route_change_log_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["user_id"]
          },
          {
            foreignKeyName: "route_change_log_assignment_id_fkey"
            columns: ["assignment_id"]
            isOneToOne: false
            referencedRelation: "route_assignments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "route_change_log_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "route_change_log_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "route_change_log_previous_agent_id_fkey"
            columns: ["previous_agent_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "route_change_log_previous_agent_id_fkey"
            columns: ["previous_agent_id"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "route_change_log_previous_agent_id_fkey"
            columns: ["previous_agent_id"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["user_id"]
          },
          {
            foreignKeyName: "route_change_log_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "route_change_log_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "route_change_log_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "v_property_water"
            referencedColumns: ["property_id"]
          },
        ]
      }
      route_drop_alerts: {
        Row: {
          acknowledged: boolean
          agent_id: string | null
          baseline_date: string | null
          company_id: string
          created_at: string
          current_count: number
          day_of_week: number | null
          drop_pct: number | null
          id: string
          previous_count: number
          severity: string
          stops_lost: number
        }
        Insert: {
          acknowledged?: boolean
          agent_id?: string | null
          baseline_date?: string | null
          company_id?: string
          created_at?: string
          current_count?: number
          day_of_week?: number | null
          drop_pct?: number | null
          id?: string
          previous_count?: number
          severity?: string
          stops_lost?: number
        }
        Update: {
          acknowledged?: boolean
          agent_id?: string | null
          baseline_date?: string | null
          company_id?: string
          created_at?: string
          current_count?: number
          day_of_week?: number | null
          drop_pct?: number | null
          id?: string
          previous_count?: number
          severity?: string
          stops_lost?: number
        }
        Relationships: [
          {
            foreignKeyName: "route_drop_alerts_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "route_drop_alerts_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "route_drop_alerts_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["user_id"]
          },
          {
            foreignKeyName: "route_drop_alerts_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "route_drop_alerts_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
        ]
      }
      route_edit_locks: {
        Row: {
          agent_id: string
          company_id: string
          day_of_week: number
          id: string
          locked_at: string
          locked_by: string | null
        }
        Insert: {
          agent_id: string
          company_id?: string
          day_of_week: number
          id?: string
          locked_at?: string
          locked_by?: string | null
        }
        Update: {
          agent_id?: string
          company_id?: string
          day_of_week?: number
          id?: string
          locked_at?: string
          locked_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "route_edit_locks_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "route_edit_locks_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "route_edit_locks_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["user_id"]
          },
          {
            foreignKeyName: "route_edit_locks_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "route_edit_locks_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "route_edit_locks_locked_by_fkey"
            columns: ["locked_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "route_edit_locks_locked_by_fkey"
            columns: ["locked_by"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "route_edit_locks_locked_by_fkey"
            columns: ["locked_by"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["user_id"]
          },
        ]
      }
      route_stop_snapshots: {
        Row: {
          agent_id: string | null
          company_id: string
          day_of_week: number | null
          id: string
          snapshot_date: string
          stop_count: number
        }
        Insert: {
          agent_id?: string | null
          company_id?: string
          day_of_week?: number | null
          id?: string
          snapshot_date?: string
          stop_count?: number
        }
        Update: {
          agent_id?: string | null
          company_id?: string
          day_of_week?: number | null
          id?: string
          snapshot_date?: string
          stop_count?: number
        }
        Relationships: [
          {
            foreignKeyName: "route_stop_snapshots_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "route_stop_snapshots_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "route_stop_snapshots_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["user_id"]
          },
          {
            foreignKeyName: "route_stop_snapshots_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "route_stop_snapshots_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
        ]
      }
      service_agreements: {
        Row: {
          autopay_enabled: boolean
          bill_in_advance: boolean
          company_id: string
          created_at: string
          customer_id: string
          end_date: string | null
          frequency: Database["public"]["Enums"]["visit_frequency"]
          id: string
          notes: string | null
          property_id: string
          rate_cents: number
          rate_type: Database["public"]["Enums"]["rate_type"]
          start_date: string
          status: Database["public"]["Enums"]["agreement_status"]
          updated_at: string
        }
        Insert: {
          autopay_enabled?: boolean
          bill_in_advance?: boolean
          company_id?: string
          created_at?: string
          customer_id: string
          end_date?: string | null
          frequency?: Database["public"]["Enums"]["visit_frequency"]
          id?: string
          notes?: string | null
          property_id: string
          rate_cents?: number
          rate_type?: Database["public"]["Enums"]["rate_type"]
          start_date?: string
          status?: Database["public"]["Enums"]["agreement_status"]
          updated_at?: string
        }
        Update: {
          autopay_enabled?: boolean
          bill_in_advance?: boolean
          company_id?: string
          created_at?: string
          customer_id?: string
          end_date?: string | null
          frequency?: Database["public"]["Enums"]["visit_frequency"]
          id?: string
          notes?: string | null
          property_id?: string
          rate_cents?: number
          rate_type?: Database["public"]["Enums"]["rate_type"]
          start_date?: string
          status?: Database["public"]["Enums"]["agreement_status"]
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "agreement_customer_same_tenant"
            columns: ["company_id", "customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "agreement_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "agreement_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "agreement_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "v_property_water"
            referencedColumns: ["company_id", "property_id"]
          },
          {
            foreignKeyName: "service_agreements_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "service_agreements_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
        ]
      }
      short_links: {
        Row: {
          company_id: string
          created_at: string
          id: string
          metadata: Json
          target_url: string
          token: string
          updated_at: string
        }
        Insert: {
          company_id?: string
          created_at?: string
          id?: string
          metadata?: Json
          target_url: string
          token: string
          updated_at?: string
        }
        Update: {
          company_id?: string
          created_at?: string
          id?: string
          metadata?: Json
          target_url?: string
          token?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "short_links_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "short_links_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
        ]
      }
      stripe_webhook_events: {
        Row: {
          company_id: string | null
          event_id: string
          event_type: string
          id: string
          payload: Json | null
          received_at: string
          source: string
        }
        Insert: {
          company_id?: string | null
          event_id: string
          event_type: string
          id?: string
          payload?: Json | null
          received_at?: string
          source?: string
        }
        Update: {
          company_id?: string | null
          event_id?: string
          event_type?: string
          id?: string
          payload?: Json | null
          received_at?: string
          source?: string
        }
        Relationships: [
          {
            foreignKeyName: "stripe_webhook_events_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stripe_webhook_events_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
        ]
      }
      suppressed_emails: {
        Row: {
          company_id: string
          created_at: string
          email: string
          id: string
          reason: string | null
        }
        Insert: {
          company_id?: string
          created_at?: string
          email: string
          id?: string
          reason?: string | null
        }
        Update: {
          company_id?: string
          created_at?: string
          email?: string
          id?: string
          reason?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "suppressed_emails_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "suppressed_emails_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
        ]
      }
      task_attachments: {
        Row: {
          caption: string | null
          company_id: string
          created_at: string
          file_type: string | null
          file_url: string | null
          id: string
          task_id: string
          uploaded_by: string | null
        }
        Insert: {
          caption?: string | null
          company_id?: string
          created_at?: string
          file_type?: string | null
          file_url?: string | null
          id?: string
          task_id: string
          uploaded_by?: string | null
        }
        Update: {
          caption?: string | null
          company_id?: string
          created_at?: string
          file_type?: string | null
          file_url?: string | null
          id?: string
          task_id?: string
          uploaded_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "ta_task_same_tenant"
            columns: ["company_id", "task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "task_attachments_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "task_attachments_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
        ]
      }
      tasks: {
        Row: {
          assigned_to: string | null
          company_id: string
          completed_at: string | null
          created_at: string
          created_by: string | null
          customer_id: string | null
          due_date: string | null
          id: string
          instructions: string | null
          priority: Database["public"]["Enums"]["job_priority"]
          property_id: string | null
          reminder_date: string | null
          status: Database["public"]["Enums"]["task_status"]
          subject: string
          updated_at: string
        }
        Insert: {
          assigned_to?: string | null
          company_id?: string
          completed_at?: string | null
          created_at?: string
          created_by?: string | null
          customer_id?: string | null
          due_date?: string | null
          id?: string
          instructions?: string | null
          priority?: Database["public"]["Enums"]["job_priority"]
          property_id?: string | null
          reminder_date?: string | null
          status?: Database["public"]["Enums"]["task_status"]
          subject: string
          updated_at?: string
        }
        Update: {
          assigned_to?: string | null
          company_id?: string
          completed_at?: string | null
          created_at?: string
          created_by?: string | null
          customer_id?: string | null
          due_date?: string | null
          id?: string
          instructions?: string | null
          priority?: Database["public"]["Enums"]["job_priority"]
          property_id?: string | null
          reminder_date?: string | null
          status?: Database["public"]["Enums"]["task_status"]
          subject?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "tasks_assigned_to_fkey"
            columns: ["assigned_to"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tasks_assigned_to_fkey"
            columns: ["assigned_to"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tasks_assigned_to_fkey"
            columns: ["assigned_to"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["user_id"]
          },
          {
            foreignKeyName: "tasks_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tasks_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "tasks_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tasks_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tasks_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["user_id"]
          },
          {
            foreignKeyName: "tasks_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tasks_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "tasks_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "tasks_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "v_property_water"
            referencedColumns: ["company_id", "property_id"]
          },
        ]
      }
      tenant_integrations: {
        Row: {
          active: boolean
          company_id: string
          config: Json
          created_at: string
          external_id: string
          id: string
          provider: string
        }
        Insert: {
          active?: boolean
          company_id: string
          config?: Json
          created_at?: string
          external_id: string
          id?: string
          provider: string
        }
        Update: {
          active?: boolean
          company_id?: string
          config?: Json
          created_at?: string
          external_id?: string
          id?: string
          provider?: string
        }
        Relationships: [
          {
            foreignKeyName: "tenant_integrations_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tenant_integrations_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
        ]
      }
      tenant_usage: {
        Row: {
          company_id: string
          id: string
          metric: string
          period_month: string
          quantity: number
        }
        Insert: {
          company_id: string
          id?: string
          metric: string
          period_month: string
          quantity?: number
        }
        Update: {
          company_id?: string
          id?: string
          metric?: string
          period_month?: string
          quantity?: number
        }
        Relationships: [
          {
            foreignKeyName: "tenant_usage_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tenant_usage_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
        ]
      }
      user_grants: {
        Row: {
          company_id: string
          grant_key: Database["public"]["Enums"]["grant_key"]
          granted_at: string
          granted_by: string | null
          id: string
          profile_id: string
        }
        Insert: {
          company_id?: string
          grant_key: Database["public"]["Enums"]["grant_key"]
          granted_at?: string
          granted_by?: string | null
          id?: string
          profile_id: string
        }
        Update: {
          company_id?: string
          grant_key?: Database["public"]["Enums"]["grant_key"]
          granted_at?: string
          granted_by?: string | null
          id?: string
          profile_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "user_grants_company_id_profile_id_fkey"
            columns: ["company_id", "profile_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "user_grants_company_id_profile_id_fkey"
            columns: ["company_id", "profile_id"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "user_grants_company_id_profile_id_fkey"
            columns: ["company_id", "profile_id"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["company_id", "user_id"]
          },
          {
            foreignKeyName: "user_grants_granted_by_fkey"
            columns: ["granted_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "user_grants_granted_by_fkey"
            columns: ["granted_by"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "user_grants_granted_by_fkey"
            columns: ["granted_by"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["user_id"]
          },
        ]
      }
      visit_checklist_results: {
        Row: {
          body_of_water_id: string | null
          company_id: string
          completed: boolean
          completed_at: string | null
          id: string
          item_id: string
          note: string | null
          visit_id: string
        }
        Insert: {
          body_of_water_id?: string | null
          company_id?: string
          completed?: boolean
          completed_at?: string | null
          id?: string
          item_id: string
          note?: string | null
          visit_id: string
        }
        Update: {
          body_of_water_id?: string | null
          company_id?: string
          completed?: boolean
          completed_at?: string | null
          id?: string
          item_id?: string
          note?: string | null
          visit_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "visit_checklist_results_body_of_water_id_fkey"
            columns: ["body_of_water_id"]
            isOneToOne: false
            referencedRelation: "bodies_of_water"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "visit_checklist_results_body_of_water_id_fkey"
            columns: ["body_of_water_id"]
            isOneToOne: false
            referencedRelation: "water_bodies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "visit_checklist_results_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "visit_checklist_results_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "visit_checklist_results_item_id_fkey"
            columns: ["item_id"]
            isOneToOne: false
            referencedRelation: "checklist_items"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "visit_checklist_results_visit_id_fkey"
            columns: ["visit_id"]
            isOneToOne: false
            referencedRelation: "visits"
            referencedColumns: ["id"]
          },
        ]
      }
      visit_photos: {
        Row: {
          body_of_water_id: string | null
          caption: string | null
          company_id: string
          compressed_at: string | null
          content_hash: string | null
          created_at: string
          deleted_at: string | null
          deleted_by: string | null
          derivatives_ready: boolean
          equipment_scanned_at: string | null
          id: string
          job_id: string | null
          lat: number | null
          lng: number | null
          media_type: string | null
          phase: string | null
          property_id: string | null
          storage_path: string
          taken_at: string
          taken_by: string | null
          visit_id: string | null
          work_order_id: string | null
        }
        Insert: {
          body_of_water_id?: string | null
          caption?: string | null
          company_id?: string
          compressed_at?: string | null
          content_hash?: string | null
          created_at?: string
          deleted_at?: string | null
          deleted_by?: string | null
          derivatives_ready?: boolean
          equipment_scanned_at?: string | null
          id?: string
          job_id?: string | null
          lat?: number | null
          lng?: number | null
          media_type?: string | null
          phase?: string | null
          property_id?: string | null
          storage_path: string
          taken_at?: string
          taken_by?: string | null
          visit_id?: string | null
          work_order_id?: string | null
        }
        Update: {
          body_of_water_id?: string | null
          caption?: string | null
          company_id?: string
          compressed_at?: string | null
          content_hash?: string | null
          created_at?: string
          deleted_at?: string | null
          deleted_by?: string | null
          derivatives_ready?: boolean
          equipment_scanned_at?: string | null
          id?: string
          job_id?: string | null
          lat?: number | null
          lng?: number | null
          media_type?: string | null
          phase?: string | null
          property_id?: string | null
          storage_path?: string
          taken_at?: string
          taken_by?: string | null
          visit_id?: string | null
          work_order_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "visit_photos_body_of_water_id_fkey"
            columns: ["body_of_water_id"]
            isOneToOne: false
            referencedRelation: "bodies_of_water"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "visit_photos_body_of_water_id_fkey"
            columns: ["body_of_water_id"]
            isOneToOne: false
            referencedRelation: "water_bodies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "visit_photos_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "visit_photos_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "visit_photos_deleted_by_fkey"
            columns: ["deleted_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "visit_photos_deleted_by_fkey"
            columns: ["deleted_by"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "visit_photos_deleted_by_fkey"
            columns: ["deleted_by"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["user_id"]
          },
          {
            foreignKeyName: "visit_photos_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "visit_photos_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "visit_photos_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "v_property_water"
            referencedColumns: ["property_id"]
          },
          {
            foreignKeyName: "visit_photos_taken_by_fkey"
            columns: ["taken_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "visit_photos_taken_by_fkey"
            columns: ["taken_by"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "visit_photos_taken_by_fkey"
            columns: ["taken_by"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["user_id"]
          },
          {
            foreignKeyName: "visit_photos_visit_id_fkey"
            columns: ["visit_id"]
            isOneToOne: false
            referencedRelation: "visits"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "visit_photos_work_order_id_fkey"
            columns: ["work_order_id"]
            isOneToOne: false
            referencedRelation: "work_orders"
            referencedColumns: ["id"]
          },
        ]
      }
      visit_qa_results: {
        Row: {
          company_id: string
          created_at: string
          debris_severity: string | null
          dismissed_at: string | null
          dismissed_by: string | null
          dismissed_reason: string | null
          equipment_issues: Json | null
          error: string | null
          flags: Json | null
          id: string
          model: string | null
          overall_score: number | null
          photo_count: number | null
          property_id: string | null
          raw_response: Json | null
          status: string | null
          tech_coaching_notes: string | null
          test_strip_detected: boolean | null
          test_strip_readings: Json | null
          updated_at: string
          visible_debris: boolean | null
          visit_id: string
          water_clarity: string | null
        }
        Insert: {
          company_id?: string
          created_at?: string
          debris_severity?: string | null
          dismissed_at?: string | null
          dismissed_by?: string | null
          dismissed_reason?: string | null
          equipment_issues?: Json | null
          error?: string | null
          flags?: Json | null
          id?: string
          model?: string | null
          overall_score?: number | null
          photo_count?: number | null
          property_id?: string | null
          raw_response?: Json | null
          status?: string | null
          tech_coaching_notes?: string | null
          test_strip_detected?: boolean | null
          test_strip_readings?: Json | null
          updated_at?: string
          visible_debris?: boolean | null
          visit_id: string
          water_clarity?: string | null
        }
        Update: {
          company_id?: string
          created_at?: string
          debris_severity?: string | null
          dismissed_at?: string | null
          dismissed_by?: string | null
          dismissed_reason?: string | null
          equipment_issues?: Json | null
          error?: string | null
          flags?: Json | null
          id?: string
          model?: string | null
          overall_score?: number | null
          photo_count?: number | null
          property_id?: string | null
          raw_response?: Json | null
          status?: string | null
          tech_coaching_notes?: string | null
          test_strip_detected?: boolean | null
          test_strip_readings?: Json | null
          updated_at?: string
          visible_debris?: boolean | null
          visit_id?: string
          water_clarity?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "visit_qa_results_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "visit_qa_results_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "vqr_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "vqr_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "vqr_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "v_property_water"
            referencedColumns: ["company_id", "property_id"]
          },
          {
            foreignKeyName: "vqr_visit_same_tenant"
            columns: ["company_id", "visit_id"]
            isOneToOne: false
            referencedRelation: "visits"
            referencedColumns: ["company_id", "id"]
          },
        ]
      }
      visit_report_tokens: {
        Row: {
          company_id: string
          created_at: string
          expires_at: string | null
          id: string
          token: string
          viewed_at: string | null
          visit_id: string
        }
        Insert: {
          company_id?: string
          created_at?: string
          expires_at?: string | null
          id?: string
          token: string
          viewed_at?: string | null
          visit_id: string
        }
        Update: {
          company_id?: string
          created_at?: string
          expires_at?: string | null
          id?: string
          token?: string
          viewed_at?: string | null
          visit_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "visit_report_tokens_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "visit_report_tokens_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "visit_report_tokens_visit_id_fkey"
            columns: ["visit_id"]
            isOneToOne: false
            referencedRelation: "visits"
            referencedColumns: ["id"]
          },
        ]
      }
      visits: {
        Row: {
          agent_id: string | null
          client_uuid: string | null
          company_id: string
          completed_at: string | null
          created_at: string
          created_by: string | null
          duration_minutes: number | null
          gps_checked_at: string | null
          gps_distance_meters: number | null
          gps_lat: number | null
          gps_lng: number | null
          gps_verified: boolean | null
          id: string
          job_id: string | null
          missed_reason: string | null
          navigated_at: string | null
          no_photo_confirmed: boolean
          notes: string | null
          office_notes: string | null
          photo_url: string | null
          property_id: string
          route_assignment_id: string | null
          route_order: number | null
          scheduled_date: string
          scheduled_time: string | null
          service_agreement_id: string | null
          skip_reason: string | null
          started_at: string | null
          status: Database["public"]["Enums"]["visit_status"]
          tech_notes: string | null
          title: string | null
          updated_at: string
          visit_type: Database["public"]["Enums"]["visit_type"]
        }
        Insert: {
          agent_id?: string | null
          client_uuid?: string | null
          company_id?: string
          completed_at?: string | null
          created_at?: string
          created_by?: string | null
          duration_minutes?: number | null
          gps_checked_at?: string | null
          gps_distance_meters?: number | null
          gps_lat?: number | null
          gps_lng?: number | null
          gps_verified?: boolean | null
          id?: string
          job_id?: string | null
          missed_reason?: string | null
          navigated_at?: string | null
          no_photo_confirmed?: boolean
          notes?: string | null
          office_notes?: string | null
          photo_url?: string | null
          property_id: string
          route_assignment_id?: string | null
          route_order?: number | null
          scheduled_date: string
          scheduled_time?: string | null
          service_agreement_id?: string | null
          skip_reason?: string | null
          started_at?: string | null
          status?: Database["public"]["Enums"]["visit_status"]
          tech_notes?: string | null
          title?: string | null
          updated_at?: string
          visit_type?: Database["public"]["Enums"]["visit_type"]
        }
        Update: {
          agent_id?: string | null
          client_uuid?: string | null
          company_id?: string
          completed_at?: string | null
          created_at?: string
          created_by?: string | null
          duration_minutes?: number | null
          gps_checked_at?: string | null
          gps_distance_meters?: number | null
          gps_lat?: number | null
          gps_lng?: number | null
          gps_verified?: boolean | null
          id?: string
          job_id?: string | null
          missed_reason?: string | null
          navigated_at?: string | null
          no_photo_confirmed?: boolean
          notes?: string | null
          office_notes?: string | null
          photo_url?: string | null
          property_id?: string
          route_assignment_id?: string | null
          route_order?: number | null
          scheduled_date?: string
          scheduled_time?: string | null
          service_agreement_id?: string | null
          skip_reason?: string | null
          started_at?: string | null
          status?: Database["public"]["Enums"]["visit_status"]
          tech_notes?: string | null
          title?: string | null
          updated_at?: string
          visit_type?: Database["public"]["Enums"]["visit_type"]
        }
        Relationships: [
          {
            foreignKeyName: "visits_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "visits_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "visits_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["user_id"]
          },
          {
            foreignKeyName: "visits_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "visits_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "visits_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "visits_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "visits_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "v_property_water"
            referencedColumns: ["company_id", "property_id"]
          },
          {
            foreignKeyName: "visits_route_assignment_id_fkey"
            columns: ["route_assignment_id"]
            isOneToOne: false
            referencedRelation: "route_assignments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "visits_service_agreement_id_fkey"
            columns: ["service_agreement_id"]
            isOneToOne: false
            referencedRelation: "service_agreements"
            referencedColumns: ["id"]
          },
        ]
      }
      work_order_comments: {
        Row: {
          body: string
          company_id: string
          created_at: string
          id: string
          user_id: string | null
          work_order_id: string
        }
        Insert: {
          body: string
          company_id?: string
          created_at?: string
          id?: string
          user_id?: string | null
          work_order_id: string
        }
        Update: {
          body?: string
          company_id?: string
          created_at?: string
          id?: string
          user_id?: string | null
          work_order_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "work_order_comments_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "work_order_comments_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "work_order_comments_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "work_order_comments_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "work_order_comments_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["user_id"]
          },
          {
            foreignKeyName: "work_order_comments_work_order_id_fkey"
            columns: ["work_order_id"]
            isOneToOne: false
            referencedRelation: "work_orders"
            referencedColumns: ["id"]
          },
        ]
      }
      work_orders: {
        Row: {
          assigned_to: string | null
          company_id: string
          created_at: string
          created_by: string | null
          customer_id: string | null
          description: string | null
          due_date: string | null
          id: string
          location_override: Json | null
          priority: Database["public"]["Enums"]["job_priority"]
          property_id: string | null
          requested_date: string
          route_order: number | null
          scheduled_date: string | null
          scheduled_time: string | null
          source: string | null
          status: Database["public"]["Enums"]["work_order_status"]
          title: string
          triaged_at: string | null
          triaged_by: string | null
          updated_at: string
          work_order_type: string | null
        }
        Insert: {
          assigned_to?: string | null
          company_id?: string
          created_at?: string
          created_by?: string | null
          customer_id?: string | null
          description?: string | null
          due_date?: string | null
          id?: string
          location_override?: Json | null
          priority?: Database["public"]["Enums"]["job_priority"]
          property_id?: string | null
          requested_date?: string
          route_order?: number | null
          scheduled_date?: string | null
          scheduled_time?: string | null
          source?: string | null
          status?: Database["public"]["Enums"]["work_order_status"]
          title: string
          triaged_at?: string | null
          triaged_by?: string | null
          updated_at?: string
          work_order_type?: string | null
        }
        Update: {
          assigned_to?: string | null
          company_id?: string
          created_at?: string
          created_by?: string | null
          customer_id?: string | null
          description?: string | null
          due_date?: string | null
          id?: string
          location_override?: Json | null
          priority?: Database["public"]["Enums"]["job_priority"]
          property_id?: string | null
          requested_date?: string
          route_order?: number | null
          scheduled_date?: string | null
          scheduled_time?: string | null
          source?: string | null
          status?: Database["public"]["Enums"]["work_order_status"]
          title?: string
          triaged_at?: string | null
          triaged_by?: string | null
          updated_at?: string
          work_order_type?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "work_orders_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "work_orders_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "work_orders_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "work_orders_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "work_orders_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "work_orders_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "v_property_water"
            referencedColumns: ["property_id"]
          },
        ]
      }
    }
    Views: {
      chemical_readings: {
        Row: {
          alkalinity: number | null
          calcium_hardness: number | null
          company_id: string | null
          created_at: string | null
          cya: number | null
          free_chlorine: number | null
          id: string | null
          notes: string | null
          ph: number | null
          property_id: string | null
          reading_date: string | null
          recorded_by: string | null
          salt_level: number | null
          tds: number | null
          total_chlorine: number | null
          visit_id: string | null
          water_temperature: number | null
        }
        Relationships: [
          {
            foreignKeyName: "readings_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "readings_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "readings_visit_same_tenant"
            columns: ["company_id", "visit_id"]
            isOneToOne: false
            referencedRelation: "visits"
            referencedColumns: ["company_id", "id"]
          },
        ]
      }
      inspection_summary: {
        Row: {
          company_id: string | null
          created_at: string | null
          follow_up_needed: boolean | null
          id: string | null
          inspected_at: string | null
          inspector_name: string | null
          overall_condition:
            | Database["public"]["Enums"]["inspection_overall"]
            | null
          pdf_path: string | null
          property_address: string | null
          purchaser_company: string | null
          purchaser_email: string | null
          purchaser_name: string | null
          repair_count: number | null
          repair_items: string[] | null
          report_id: string | null
          watch_count: number | null
        }
        Relationships: [
          {
            foreignKeyName: "inspections_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "inspections_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
        ]
      }
      integrations: {
        Row: {
          access_token: string | null
          company_id: string | null
          connected_at: string | null
          created_at: string | null
          external_id: string | null
          id: string | null
          last_synced_at: string | null
          property_id: string | null
          provider: string | null
          refresh_token: string | null
          sync_appointments: boolean | null
          sync_contacts: boolean | null
          sync_notes: boolean | null
          token_expires_at: string | null
          updated_at: string | null
          user_id: string | null
        }
        Insert: {
          access_token?: never
          company_id?: string | null
          connected_at?: string | null
          created_at?: string | null
          external_id?: string | null
          id?: string | null
          last_synced_at?: never
          property_id?: never
          provider?: string | null
          refresh_token?: never
          sync_appointments?: never
          sync_contacts?: never
          sync_notes?: never
          token_expires_at?: never
          updated_at?: string | null
          user_id?: never
        }
        Update: {
          access_token?: never
          company_id?: string | null
          connected_at?: string | null
          created_at?: string | null
          external_id?: string | null
          id?: string | null
          last_synced_at?: never
          property_id?: never
          provider?: string | null
          refresh_token?: never
          sync_appointments?: never
          sync_contacts?: never
          sync_notes?: never
          token_expires_at?: never
          updated_at?: string | null
          user_id?: never
        }
        Relationships: [
          {
            foreignKeyName: "tenant_integrations_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tenant_integrations_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
        ]
      }
      invoice_locations: {
        Row: {
          company_id: string | null
          created_at: string | null
          id: string | null
          invoice_id: string | null
          property_id: string | null
        }
        Insert: {
          company_id?: string | null
          created_at?: never
          id?: string | null
          invoice_id?: string | null
          property_id?: string | null
        }
        Update: {
          company_id?: string | null
          created_at?: never
          id?: string | null
          invoice_id?: string | null
          property_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "invoice_properties_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoice_properties_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "ip_invoice_same_tenant"
            columns: ["company_id", "invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "ip_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "ip_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "ip_property_same_tenant"
            columns: ["company_id", "property_id"]
            isOneToOne: false
            referencedRelation: "v_property_water"
            referencedColumns: ["company_id", "property_id"]
          },
        ]
      }
      invoice_payments: {
        Row: {
          amount: number | null
          company_id: string | null
          created_at: string | null
          customer_id: string | null
          id: string | null
          invoice_id: string | null
          method: Database["public"]["Enums"]["payment_method"] | null
          notes: string | null
          paid_at: string | null
          status: Database["public"]["Enums"]["payment_status"] | null
          stripe_charge_id: string | null
          stripe_payment_intent_id: string | null
        }
        Insert: {
          amount?: never
          company_id?: string | null
          created_at?: string | null
          customer_id?: string | null
          id?: string | null
          invoice_id?: string | null
          method?: Database["public"]["Enums"]["payment_method"] | null
          notes?: string | null
          paid_at?: string | null
          status?: Database["public"]["Enums"]["payment_status"] | null
          stripe_charge_id?: string | null
          stripe_payment_intent_id?: string | null
        }
        Update: {
          amount?: never
          company_id?: string | null
          created_at?: string | null
          customer_id?: string | null
          id?: string | null
          invoice_id?: string | null
          method?: Database["public"]["Enums"]["payment_method"] | null
          notes?: string | null
          paid_at?: string | null
          status?: Database["public"]["Enums"]["payment_status"] | null
          stripe_charge_id?: string | null
          stripe_payment_intent_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "payments_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payments_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "payments_customer_same_tenant"
            columns: ["company_id", "customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "payments_invoice_same_tenant"
            columns: ["company_id", "invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["company_id", "id"]
          },
        ]
      }
      location_photos: {
        Row: {
          caption: string | null
          category: string | null
          company_id: string | null
          compressed_at: string | null
          content_hash: string | null
          created_at: string | null
          deleted_at: string | null
          deleted_by: string | null
          derivatives_ready: boolean | null
          equipment_scanned_at: string | null
          id: string | null
          job_id: string | null
          lat: number | null
          lng: number | null
          media_type: string | null
          photo_url: string | null
          property_id: string | null
          request_id: string | null
          taken_at: string | null
          uploaded_by: string | null
          visit_id: string | null
          water_body_id: string | null
        }
        Insert: {
          caption?: string | null
          category?: string | null
          company_id?: string | null
          compressed_at?: string | null
          content_hash?: string | null
          created_at?: string | null
          deleted_at?: string | null
          deleted_by?: string | null
          derivatives_ready?: boolean | null
          equipment_scanned_at?: string | null
          id?: string | null
          job_id?: string | null
          lat?: number | null
          lng?: number | null
          media_type?: string | null
          photo_url?: string | null
          property_id?: string | null
          request_id?: string | null
          taken_at?: string | null
          uploaded_by?: string | null
          visit_id?: string | null
          water_body_id?: string | null
        }
        Update: {
          caption?: string | null
          category?: string | null
          company_id?: string | null
          compressed_at?: string | null
          content_hash?: string | null
          created_at?: string | null
          deleted_at?: string | null
          deleted_by?: string | null
          derivatives_ready?: boolean | null
          equipment_scanned_at?: string | null
          id?: string | null
          job_id?: string | null
          lat?: number | null
          lng?: number | null
          media_type?: string | null
          photo_url?: string | null
          property_id?: string | null
          request_id?: string | null
          taken_at?: string | null
          uploaded_by?: string | null
          visit_id?: string | null
          water_body_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "visit_photos_body_of_water_id_fkey"
            columns: ["water_body_id"]
            isOneToOne: false
            referencedRelation: "bodies_of_water"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "visit_photos_body_of_water_id_fkey"
            columns: ["water_body_id"]
            isOneToOne: false
            referencedRelation: "water_bodies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "visit_photos_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "visit_photos_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "visit_photos_deleted_by_fkey"
            columns: ["deleted_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "visit_photos_deleted_by_fkey"
            columns: ["deleted_by"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "visit_photos_deleted_by_fkey"
            columns: ["deleted_by"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["user_id"]
          },
          {
            foreignKeyName: "visit_photos_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "visit_photos_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "visit_photos_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "v_property_water"
            referencedColumns: ["property_id"]
          },
          {
            foreignKeyName: "visit_photos_taken_by_fkey"
            columns: ["uploaded_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "visit_photos_taken_by_fkey"
            columns: ["uploaded_by"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "visit_photos_taken_by_fkey"
            columns: ["uploaded_by"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["user_id"]
          },
          {
            foreignKeyName: "visit_photos_visit_id_fkey"
            columns: ["visit_id"]
            isOneToOne: false
            referencedRelation: "visits"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "visit_photos_work_order_id_fkey"
            columns: ["request_id"]
            isOneToOne: false
            referencedRelation: "work_orders"
            referencedColumns: ["id"]
          },
        ]
      }
      locations: {
        Row: {
          active: boolean | null
          address: string | null
          assigned_agent_id: string | null
          chemical_preferences: string | null
          city: string | null
          company_id: string | null
          created_at: string | null
          customer_id: string | null
          day_of_week: number | null
          gate_code: string | null
          has_screen_enclosure: boolean | null
          has_spa: boolean | null
          heavy_debris_load: boolean | null
          id: string | null
          lat: number | null
          lng: number | null
          monthly_service_client: boolean | null
          name: string | null
          notes: string | null
          pet_info: string | null
          pool_size: string | null
          pool_surface: string | null
          pool_type: string | null
          preferred_time: string | null
          send_visit_reports: boolean | null
          service_cost: number | null
          service_notes: string | null
          state: string | null
          updated_at: string | null
          visit_frequency: string | null
          zip: string | null
          zone: string | null
        }
        Relationships: [
          {
            foreignKeyName: "properties_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "properties_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "properties_customer_same_tenant"
            columns: ["company_id", "customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "route_assignments_agent_id_fkey"
            columns: ["assigned_agent_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "route_assignments_agent_id_fkey"
            columns: ["assigned_agent_id"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "route_assignments_agent_id_fkey"
            columns: ["assigned_agent_id"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["user_id"]
          },
        ]
      }
      user_permissions: {
        Row: {
          company_id: string | null
          created_at: string | null
          granted: boolean | null
          granted_by: string | null
          id: string | null
          permission_key: string | null
          updated_at: string | null
          user_id: string | null
        }
        Insert: {
          company_id?: string | null
          created_at?: string | null
          granted?: never
          granted_by?: string | null
          id?: string | null
          permission_key?: never
          updated_at?: string | null
          user_id?: string | null
        }
        Update: {
          company_id?: string | null
          created_at?: string | null
          granted?: never
          granted_by?: string | null
          id?: string | null
          permission_key?: never
          updated_at?: string | null
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "user_grants_company_id_profile_id_fkey"
            columns: ["company_id", "user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "user_grants_company_id_profile_id_fkey"
            columns: ["company_id", "user_id"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "user_grants_company_id_profile_id_fkey"
            columns: ["company_id", "user_id"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["company_id", "user_id"]
          },
          {
            foreignKeyName: "user_grants_granted_by_fkey"
            columns: ["granted_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "user_grants_granted_by_fkey"
            columns: ["granted_by"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "user_grants_granted_by_fkey"
            columns: ["granted_by"]
            isOneToOne: false
            referencedRelation: "user_roles"
            referencedColumns: ["user_id"]
          },
        ]
      }
      user_roles: {
        Row: {
          company_id: string | null
          id: string | null
          role: string | null
          user_id: string | null
        }
        Insert: {
          company_id?: string | null
          id?: string | null
          role?: never
          user_id?: string | null
        }
        Update: {
          company_id?: string | null
          id?: string | null
          role?: never
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "profiles_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "profiles_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
        ]
      }
      v_company_usage: {
        Row: {
          company_id: string | null
          current_period_end: string | null
          plan: string | null
          pool_count: number | null
          pool_limit: number | null
          status: string | null
          trial_ends_at: string | null
          user_count: number | null
        }
        Insert: {
          company_id?: string | null
          current_period_end?: string | null
          plan?: string | null
          pool_count?: never
          pool_limit?: never
          status?: string | null
          trial_ends_at?: string | null
          user_count?: never
        }
        Update: {
          company_id?: string | null
          current_period_end?: string | null
          plan?: string | null
          pool_count?: never
          pool_limit?: never
          status?: string | null
          trial_ends_at?: string | null
          user_count?: never
        }
        Relationships: []
      }
      v_property_water: {
        Row: {
          company_id: string | null
          needs_volume_confirmation: boolean | null
          primary_body_of_water_id: string | null
          primary_gallons: number | null
          primary_name: string | null
          property_id: string | null
          water_count: number | null
        }
        Relationships: [
          {
            foreignKeyName: "properties_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "properties_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
        ]
      }
      v_route_map_stops: {
        Row: {
          agent_id: string | null
          company_id: string | null
          customer_name: string | null
          description: string | null
          id: string | null
          kind: string | null
          location_address: string | null
          location_city: string | null
          location_id: string | null
          location_lat: number | null
          location_lng: number | null
          location_name: string | null
          location_state: string | null
          location_zip: string | null
          route_order: number | null
          scheduled_date: string | null
          scheduled_time: string | null
          status: string | null
        }
        Relationships: []
      }
      water_bodies: {
        Row: {
          active: boolean | null
          chemical_preferences: string | null
          company_id: string | null
          created_at: string | null
          gallons: number | null
          gallons_confidence: number | null
          gallons_source: Database["public"]["Enums"]["gallons_source"] | null
          id: string | null
          kind: Database["public"]["Enums"]["body_kind"] | null
          location_id: string | null
          name: string | null
          pool_size: string | null
          pool_type: string | null
          sanitizer_type: string | null
          surface_type: string | null
          updated_at: string | null
        }
        Insert: {
          active?: boolean | null
          chemical_preferences?: string | null
          company_id?: string | null
          created_at?: string | null
          gallons?: number | null
          gallons_confidence?: number | null
          gallons_source?: Database["public"]["Enums"]["gallons_source"] | null
          id?: string | null
          kind?: Database["public"]["Enums"]["body_kind"] | null
          location_id?: string | null
          name?: string | null
          pool_size?: string | null
          pool_type?: string | null
          sanitizer_type?: string | null
          surface_type?: string | null
          updated_at?: string | null
        }
        Update: {
          active?: boolean | null
          chemical_preferences?: string | null
          company_id?: string | null
          created_at?: string | null
          gallons?: number | null
          gallons_confidence?: number | null
          gallons_source?: Database["public"]["Enums"]["gallons_source"] | null
          id?: string | null
          kind?: Database["public"]["Enums"]["body_kind"] | null
          location_id?: string | null
          name?: string | null
          pool_size?: string | null
          pool_type?: string | null
          sanitizer_type?: string | null
          surface_type?: string | null
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "bodies_of_water_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bodies_of_water_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "v_company_usage"
            referencedColumns: ["company_id"]
          },
          {
            foreignKeyName: "bow_property_same_tenant"
            columns: ["company_id", "location_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "bow_property_same_tenant"
            columns: ["company_id", "location_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "bow_property_same_tenant"
            columns: ["company_id", "location_id"]
            isOneToOne: false
            referencedRelation: "v_property_water"
            referencedColumns: ["company_id", "property_id"]
          },
        ]
      }
    }
    Functions: {
      acquire_route_edit_lock: {
        Args: { _agent: string; _day: number }
        Returns: boolean
      }
      assign_route_day_tech: {
        Args: { _assignment_ids?: string[]; _day: number; _new_agent: string }
        Returns: number
      }
      auth_claims: { Args: never; Returns: Json }
      auth_company_id: { Args: never; Returns: string }
      auth_record_scope: { Args: never; Returns: string }
      auth_role: { Args: never; Returns: string }
      check_route_stop_drops: { Args: never; Returns: number }
      clear_route_stops: {
        Args: { _agent: string; _day: number; _ids: string[] }
        Returns: number
      }
      company_pool_count: { Args: { p_company: string }; Returns: number }
      create_company: {
        Args: {
          _name: string
          _owner_user_id: string
          _slug: string
          _timezone?: string
        }
        Returns: string
      }
      custom_access_token_hook: { Args: { event: Json }; Returns: Json }
      delete_email: {
        Args: { message_id: number; queue_name: string }
        Returns: boolean
      }
      enqueue_email: {
        Args: { payload: Json; queue_name: string }
        Returns: number
      }
      get_assignable_staff: {
        Args: never
        Returns: {
          agent_type: string
          full_name: string
          user_id: string
        }[]
      }
      get_lead_comm_stats: {
        Args: never
        Returns: {
          customer_id: string
          last_outbound_at: string
          outbound_calls: number
          outbound_texts: number
          outbound_total: number
        }[]
      }
      get_lead_last_contact: {
        Args: never
        Returns: {
          customer_id: string
          last_contacted_at: string
        }[]
      }
      get_own_agent_type: { Args: { _user_id?: string }; Returns: string }
      has_company_role: { Args: { _roles: string[] }; Returns: boolean }
      has_entitlement: { Args: { _feature: string }; Returns: boolean }
      has_grant: {
        Args: { _key: Database["public"]["Enums"]["grant_key"] }
        Returns: boolean
      }
      has_role: { Args: { _role: string; _user_id: string }; Returns: boolean }
      materialize_my_route_visits: {
        Args: { _end: string; _start: string }
        Returns: number
      }
      materialize_route_visits: {
        Args: { days_ahead?: number }
        Returns: number
      }
      move_route_day: {
        Args: {
          _agent: string
          _dry_run?: boolean
          _from_date: string
          _from_day: number
          _mode?: string
          _to_day: number
        }
        Returns: Json
      }
      move_to_dlq: {
        Args: {
          dlq_name: string
          message_id: number
          payload: Json
          source_queue: string
        }
        Returns: number
      }
      next_document_number: {
        Args: { _company: string; _doc_type: string }
        Returns: number
      }
      norm_phone: { Args: { _p: string }; Returns: string }
      place_quote_deposit_hold: {
        Args: {
          p_amount_cents: number
          p_company_id: string
          p_customer_id: string
          p_hold_days?: number
          p_quote_id: string
          p_source: string
          p_stripe_object_id: string
          p_stripe_object_kind: string
        }
        Returns: string
      }
      plan_pool_limit: { Args: { p_plan: string }; Returns: number }
      plan_property_limit: { Args: { _plan: string }; Returns: number }
      platform_company_roster: {
        Args: { p_actor: string }
        Returns: {
          active_customer_count: number
          active_pool_count: number
          active_user_count: number
          cancel_scheduled: boolean
          canceled_at: string
          company_id: string
          company_name: string
          current_period_end: string
          customer_count: number
          has_stripe_platform_customer: boolean
          has_stripe_subscription: boolean
          last_activity_at: string
          lifecycle_state: string
          plan: string
          plan_interval: string
          signed_up_at: string
          status: string
          trial_days_remaining: number
          trial_ends_at: string
        }[]
      }
      platform_company_slugs: {
        Args: { p_actor: string }
        Returns: {
          company_id: string
          slug: string
        }[]
      }
      provision_tenant_defaults: {
        Args: { _company_id: string }
        Returns: undefined
      }
      prune_stripe_webhook_payloads: { Args: never; Returns: number }
      quote_deposit_hold_cents: {
        Args: { p_company_id?: string; p_quote_id: string }
        Returns: number
      }
      quote_deposit_holds_in_flight: {
        Args: { p_company_id?: string; p_quote_id: string }
        Returns: {
          amount_cents: number
          created_at: string
          expires_at: string
          id: string
          source: string
          stripe_object_id: string
          stripe_object_kind: string
        }[]
      }
      rate_limit_hit: {
        Args: { p_bucket: string; p_max_hits: number; p_window_seconds: number }
        Returns: {
          hit_count: number
          is_allowed: boolean
          retry_after_seconds: number
        }[]
      }
      read_email_batch: {
        Args: { batch_size: number; queue_name: string; vt: number }
        Returns: {
          message: Json
          msg_id: number
          read_ct: number
        }[]
      }
      reading_def: {
        Args: {
          p_code: string
          p_kind?: Database["public"]["Enums"]["reading_kind"]
        }
        Returns: string
      }
      reassign_route_stops: {
        Args: {
          _agent: string
          _day: number
          _ids: string[]
          _new_agent: string
        }
        Returns: number
      }
      rebuild_route_day: {
        Args: {
          _agent: string
          _day: number
          _dry_run?: boolean
          _end: string
          _start: string
        }
        Returns: Json
      }
      release_route_edit_lock: {
        Args: { _agent: string; _day: number }
        Returns: undefined
      }
      remove_location_from_route: {
        Args: { _location_id: string }
        Returns: number
      }
      reorder_route_stops: {
        Args: {
          _agent: string
          _boundary?: string
          _day: number
          _ids: string[]
        }
        Returns: undefined
      }
      resolve_quote_deposit_hold: {
        Args: {
          p_company_id: string
          p_note?: string
          p_resolution: string
          p_stripe_object_id: string
        }
        Returns: number
      }
      resolve_short_link: { Args: { p_token: string }; Returns: string }
      role_fence: {
        Args: {
          _delete_roles: string[]
          _insert_extra?: string
          _insert_roles: string[]
          _table: string
          _update_extra?: string
          _update_roles: string[]
        }
        Returns: undefined
      }
      route_board_week: {
        Args: { _end: string; _start: string }
        Returns: {
          agent_id: string
          completed: number
          scheduled_date: string
          total: number
        }[]
      }
      route_sync_issues: {
        Args: never
        Returns: {
          assignment_agent_id: string
          assignment_agent_name: string
          assignment_day: number
          assignment_id: string
          customer_name: string
          location_active: boolean
          location_id: string
          location_name: string
          next_visit_date: string
          reason: string
          visit_agent_id: string
          visit_agent_name: string
          visit_count: number
          visit_days: number[]
        }[]
      }
      run_route_trigger_regression_tests: {
        Args: never
        Returns: {
          detail: string
          passed: boolean
          test_name: string
        }[]
      }
      seed_company_required_settings: {
        Args: { _company_id: string; _company_name: string }
        Returns: undefined
      }
      seed_company_starter_data: {
        Args: { _company_id: string }
        Returns: undefined
      }
      storage_tenant_buckets: { Args: never; Returns: string[] }
      swap_route_day_techs: {
        Args: {
          _agent_a: string
          _agent_b: string
          _day_a: number
          _day_b: number
        }
        Returns: Json
      }
      sync_assignment_from_visits: {
        Args: { _agent_id: string; _day: number; _location_id: string }
        Returns: string
      }
      sync_visits_from_assignment: {
        Args: { _location_id: string }
        Returns: number
      }
      tenantize: {
        Args: { _restrictive_fence?: boolean; _table: string }
        Returns: undefined
      }
      unassign_route_day: {
        Args: { _agent: string; _day: number }
        Returns: number
      }
      workflow_pipeline_summary: { Args: never; Returns: Json }
    }
    Enums: {
      agreement_status: "active" | "paused" | "cancelled"
      body_kind: "pool" | "spa" | "water_feature"
      comm_channel: "sms" | "call" | "email"
      comm_direction: "inbound" | "outbound"
      company_role: "owner" | "dispatcher" | "office" | "tech" | "read_only"
      customer_status: "lead" | "active" | "archived"
      gallons_source: "measured" | "estimated_manual" | "estimated_ai"
      grant_key:
        | "see_pricing"
        | "collect_payment"
        | "job_costing"
        | "manage_users"
        | "manage_billing"
        | "edit_routes"
        | "view_reports"
        | "delete_records"
        | "customers.create"
        | "quotes.create"
        | "jobs.create"
        | "invoices.create"
        | "expenses.create"
        | "reports.view"
      inspection_overall: "good" | "fair" | "poor"
      inspection_rating: "ok" | "watch" | "repair" | "na"
      invoice_status:
        | "draft"
        | "sent"
        | "partial"
        | "paid"
        | "void"
        | "bad_debt"
        | "refunded"
        | "partially_refunded"
      job_priority: "low" | "normal" | "high" | "urgent"
      job_status:
        | "unscheduled"
        | "scheduled"
        | "in_progress"
        | "complete"
        | "invoiced"
        | "cancelled"
      payment_method: "card" | "ach" | "cash" | "check" | "other"
      payment_status:
        | "pending"
        | "succeeded"
        | "failed"
        | "refunded"
        | "partially_refunded"
      quote_status:
        | "draft"
        | "sent"
        | "viewed"
        | "approved"
        | "declined"
        | "expired"
        | "converted"
      rate_type:
        | "per_stop"
        | "per_month"
        | "per_month_plus_chems"
        | "chems_included"
      reading_kind: "numeric" | "picklist" | "boolean" | "text"
      record_scope: "all" | "assigned"
      sub_status: "active" | "past_due" | "paused" | "cancelled"
      task_status: "open" | "in_progress" | "done" | "cancelled"
      visit_frequency:
        | "weekly"
        | "twice_weekly"
        | "three_times_weekly"
        | "four_times_weekly"
        | "biweekly"
        | "monthly"
        | "custom"
      visit_status:
        | "scheduled"
        | "in_progress"
        | "completed"
        | "skipped"
        | "cancelled"
      visit_type: "recurring" | "one_off" | "callback"
      work_order_status:
        | "new"
        | "triaged"
        | "scheduled"
        | "converted"
        | "closed"
        | "cancelled"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      agreement_status: ["active", "paused", "cancelled"],
      body_kind: ["pool", "spa", "water_feature"],
      comm_channel: ["sms", "call", "email"],
      comm_direction: ["inbound", "outbound"],
      company_role: ["owner", "dispatcher", "office", "tech", "read_only"],
      customer_status: ["lead", "active", "archived"],
      gallons_source: ["measured", "estimated_manual", "estimated_ai"],
      grant_key: [
        "see_pricing",
        "collect_payment",
        "job_costing",
        "manage_users",
        "manage_billing",
        "edit_routes",
        "view_reports",
        "delete_records",
        "customers.create",
        "quotes.create",
        "jobs.create",
        "invoices.create",
        "expenses.create",
        "reports.view",
      ],
      inspection_overall: ["good", "fair", "poor"],
      inspection_rating: ["ok", "watch", "repair", "na"],
      invoice_status: [
        "draft",
        "sent",
        "partial",
        "paid",
        "void",
        "bad_debt",
        "refunded",
        "partially_refunded",
      ],
      job_priority: ["low", "normal", "high", "urgent"],
      job_status: [
        "unscheduled",
        "scheduled",
        "in_progress",
        "complete",
        "invoiced",
        "cancelled",
      ],
      payment_method: ["card", "ach", "cash", "check", "other"],
      payment_status: [
        "pending",
        "succeeded",
        "failed",
        "refunded",
        "partially_refunded",
      ],
      quote_status: [
        "draft",
        "sent",
        "viewed",
        "approved",
        "declined",
        "expired",
        "converted",
      ],
      rate_type: [
        "per_stop",
        "per_month",
        "per_month_plus_chems",
        "chems_included",
      ],
      reading_kind: ["numeric", "picklist", "boolean", "text"],
      record_scope: ["all", "assigned"],
      sub_status: ["active", "past_due", "paused", "cancelled"],
      task_status: ["open", "in_progress", "done", "cancelled"],
      visit_frequency: [
        "weekly",
        "twice_weekly",
        "three_times_weekly",
        "four_times_weekly",
        "biweekly",
        "monthly",
        "custom",
      ],
      visit_status: [
        "scheduled",
        "in_progress",
        "completed",
        "skipped",
        "cancelled",
      ],
      visit_type: ["recurring", "one_off", "callback"],
      work_order_status: [
        "new",
        "triaged",
        "scheduled",
        "converted",
        "closed",
        "cancelled",
      ],
    },
  },
} as const

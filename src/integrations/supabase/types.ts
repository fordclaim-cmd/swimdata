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
    PostgrestVersion: "14.1"
  }
  public: {
    Tables: {
      activity_log: {
        Row: {
          action: string
          created_at: string
          entity_id: string | null
          entity_label: string | null
          entity_type: string
          id: string
          metadata: Json | null
          user_id: string
        }
        Insert: {
          action: string
          created_at?: string
          entity_id?: string | null
          entity_label?: string | null
          entity_type: string
          id?: string
          metadata?: Json | null
          user_id: string
        }
        Update: {
          action?: string
          created_at?: string
          entity_id?: string | null
          entity_label?: string | null
          entity_type?: string
          id?: string
          metadata?: Json | null
          user_id?: string
        }
        Relationships: []
      }
      ai_conversations: {
        Row: {
          created_at: string
          id: string
          last_message_at: string
          title: string
          updated_at: string
          user_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          last_message_at?: string
          title?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          last_message_at?: string
          title?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      ai_messages: {
        Row: {
          content: string
          conversation_id: string
          created_at: string
          id: string
          role: string
          user_id: string
        }
        Insert: {
          content?: string
          conversation_id: string
          created_at?: string
          id?: string
          role: string
          user_id: string
        }
        Update: {
          content?: string
          conversation_id?: string
          created_at?: string
          id?: string
          role?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "ai_messages_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: false
            referencedRelation: "ai_conversations"
            referencedColumns: ["id"]
          },
        ]
      }
      automation_enrollments: {
        Row: {
          cancelled_at: string | null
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
            foreignKeyName: "automation_enrollments_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "automation_enrollments_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "automation_enrollments_sequence_id_fkey"
            columns: ["sequence_id"]
            isOneToOne: false
            referencedRelation: "automation_sequences"
            referencedColumns: ["id"]
          },
        ]
      }
      automation_sequences: {
        Row: {
          created_at: string
          id: string
          is_active: boolean
          name: string
          trigger_type: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          id?: string
          is_active?: boolean
          name: string
          trigger_type?: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          is_active?: boolean
          name?: string
          trigger_type?: string
          updated_at?: string
        }
        Relationships: []
      }
      automation_steps: {
        Row: {
          body_template: string
          channel: string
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
            foreignKeyName: "automation_steps_sequence_id_fkey"
            columns: ["sequence_id"]
            isOneToOne: false
            referencedRelation: "automation_sequences"
            referencedColumns: ["id"]
          },
        ]
      }
      call_intelligence_reports: {
        Row: {
          created_at: string
          created_by: string | null
          id: string
          metadata: Json | null
          report_date: string
          source: string | null
          summary_md: string
          title: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          id?: string
          metadata?: Json | null
          report_date: string
          source?: string | null
          summary_md: string
          title: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          id?: string
          metadata?: Json | null
          report_date?: string
          source?: string | null
          summary_md?: string
          title?: string
          updated_at?: string
        }
        Relationships: []
      }
      checklist_items: {
        Row: {
          created_at: string
          id: string
          label: string
          photo_path: string | null
          requires_photo: boolean
          sort_order: number
          template_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          label: string
          photo_path?: string | null
          requires_photo?: boolean
          sort_order?: number
          template_id: string
        }
        Update: {
          created_at?: string
          id?: string
          label?: string
          photo_path?: string | null
          requires_photo?: boolean
          sort_order?: number
          template_id?: string
        }
        Relationships: [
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
          created_at: string
          created_by: string | null
          id: string
          is_global: boolean
          property_id: string | null
          name: string
          updated_at: string
          visit_type: string | null
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          id?: string
          is_global?: boolean
          property_id?: string | null
          name: string
          updated_at?: string
          visit_type?: string | null
        }
        Update: {
          created_at?: string
          created_by?: string | null
          id?: string
          is_global?: boolean
          property_id?: string | null
          name?: string
          updated_at?: string
          visit_type?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "checklist_templates_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["id"]
          },
        ]
      }
      chemical_readings: {
        Row: {
          alkalinity: number | null
          calcium_hardness: number | null
          created_at: string
          cya: number | null
          free_chlorine: number | null
          id: string
          property_id: string
          notes: string | null
          ph: number | null
          reading_date: string
          recorded_by: string | null
          salt_level: number | null
          tds: number | null
          total_chlorine: number | null
          visit_id: string | null
          water_temperature: number | null
        }
        Insert: {
          alkalinity?: number | null
          calcium_hardness?: number | null
          created_at?: string
          cya?: number | null
          free_chlorine?: number | null
          id?: string
          property_id: string
          notes?: string | null
          ph?: number | null
          reading_date?: string
          recorded_by?: string | null
          salt_level?: number | null
          tds?: number | null
          total_chlorine?: number | null
          visit_id?: string | null
          water_temperature?: number | null
        }
        Update: {
          alkalinity?: number | null
          calcium_hardness?: number | null
          created_at?: string
          cya?: number | null
          free_chlorine?: number | null
          id?: string
          property_id?: string
          notes?: string | null
          ph?: number | null
          reading_date?: string
          recorded_by?: string | null
          salt_level?: number | null
          tds?: number | null
          total_chlorine?: number | null
          visit_id?: string | null
          water_temperature?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "chemical_readings_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "chemical_readings_visit_id_fkey"
            columns: ["visit_id"]
            isOneToOne: false
            referencedRelation: "visits"
            referencedColumns: ["id"]
          },
        ]
      }
      client_portal_tokens: {
        Row: {
          created_at: string
          customer_id: string
          expires_at: string
          id: string
          last_used_at: string | null
          revoked: boolean
          token: string
        }
        Insert: {
          created_at?: string
          customer_id: string
          expires_at?: string
          id?: string
          last_used_at?: string | null
          revoked?: boolean
          token: string
        }
        Update: {
          created_at?: string
          customer_id?: string
          expires_at?: string
          id?: string
          last_used_at?: string | null
          revoked?: boolean
          token?: string
        }
        Relationships: [
          {
            foreignKeyName: "client_portal_tokens_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: true
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
        ]
      }
      comm_calls: {
        Row: {
          answered_at: string | null
          completed_at: string | null
          created_at: string
          customer_id: string | null
          customer_phone_normalized: string | null
          direction: string
          duration_sec: number | null
          from_number: string | null
          id: string
          inserted_at: string
          openphone_id: string
          participants: string[] | null
          phone_number_id: string | null
          raw: Json | null
          recording_url: string | null
          status: string | null
          to_numbers: string[] | null
          transcript: Json | null
          updated_at: string
          user_id: string | null
        }
        Insert: {
          answered_at?: string | null
          completed_at?: string | null
          created_at: string
          customer_id?: string | null
          customer_phone_normalized?: string | null
          direction: string
          duration_sec?: number | null
          from_number?: string | null
          id?: string
          inserted_at?: string
          openphone_id: string
          participants?: string[] | null
          phone_number_id?: string | null
          raw?: Json | null
          recording_url?: string | null
          status?: string | null
          to_numbers?: string[] | null
          transcript?: Json | null
          updated_at?: string
          user_id?: string | null
        }
        Update: {
          answered_at?: string | null
          completed_at?: string | null
          created_at?: string
          customer_id?: string | null
          customer_phone_normalized?: string | null
          direction?: string
          duration_sec?: number | null
          from_number?: string | null
          id?: string
          inserted_at?: string
          openphone_id?: string
          participants?: string[] | null
          phone_number_id?: string | null
          raw?: Json | null
          recording_url?: string | null
          status?: string | null
          to_numbers?: string[] | null
          transcript?: Json | null
          updated_at?: string
          user_id?: string | null
        }
        Relationships: [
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
          created_at: string
          customer_id: string | null
          customer_phone_normalized: string | null
          direction: string
          from_number: string | null
          id: string
          inserted_at: string
          openphone_id: string
          phone_number_id: string | null
          raw: Json | null
          status: string | null
          to_numbers: string[] | null
          updated_at: string
          user_id: string | null
        }
        Insert: {
          body?: string | null
          created_at: string
          customer_id?: string | null
          customer_phone_normalized?: string | null
          direction: string
          from_number?: string | null
          id?: string
          inserted_at?: string
          openphone_id: string
          phone_number_id?: string | null
          raw?: Json | null
          status?: string | null
          to_numbers?: string[] | null
          updated_at?: string
          user_id?: string | null
        }
        Update: {
          body?: string | null
          created_at?: string
          customer_id?: string | null
          customer_phone_normalized?: string | null
          direction?: string
          from_number?: string | null
          id?: string
          inserted_at?: string
          openphone_id?: string
          phone_number_id?: string | null
          raw?: Json | null
          status?: string | null
          to_numbers?: string[] | null
          updated_at?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "comm_messages_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
        ]
      }
      company_settings: {
        Row: {
          about_text: string
          accept_online_invoice_payments: boolean
          accept_online_quote_deposits: boolean
          allow_deposits: boolean
          brand_accent_color: string
          brand_main_color: string
          business_hours: Json | null
          cc_surcharge_pct: number
          city: string | null
          company_name: string
          country: string | null
          date_format: string | null
          default_deposit_type: string
          default_deposit_value: number
          default_payment_option: string
          email: string | null
          email_footer_text: string
          email_header_text: string
          first_day: string | null
          google_ads_webhook_url: string | null
          id: number
          logo_path: string | null
          mileage_rate_cents: number
          payment_notification_email: string
          phone: string | null
          policies_text: string
          send_payment_receipts: boolean
          services_text: string
          show_business_hours: boolean
          show_costs: boolean
          social_angi: string
          social_facebook: string
          social_google: string
          social_instagram: string
          social_x: string
          social_yelp: string
          state: string | null
          street1: string | null
          street2: string | null
          subscription_email_template: string | null
          tax_description: string
          tax_id: string | null
          tax_id_secondary: string
          tax_name: string | null
          tax_rate: number | null
          time_format: string | null
          timezone: string
          updated_at: string | null
          website: string | null
          zip: string | null
        }
        Insert: {
          about_text?: string
          accept_online_invoice_payments?: boolean
          accept_online_quote_deposits?: boolean
          allow_deposits?: boolean
          brand_accent_color?: string
          brand_main_color?: string
          business_hours?: Json | null
          cc_surcharge_pct?: number
          city?: string | null
          company_name?: string
          country?: string | null
          date_format?: string | null
          default_deposit_type?: string
          default_deposit_value?: number
          default_payment_option?: string
          email?: string | null
          email_footer_text?: string
          email_header_text?: string
          first_day?: string | null
          google_ads_webhook_url?: string | null
          id?: number
          logo_path?: string | null
          mileage_rate_cents?: number
          payment_notification_email?: string
          phone?: string | null
          policies_text?: string
          send_payment_receipts?: boolean
          services_text?: string
          show_business_hours?: boolean
          show_costs?: boolean
          social_angi?: string
          social_facebook?: string
          social_google?: string
          social_instagram?: string
          social_x?: string
          social_yelp?: string
          state?: string | null
          street1?: string | null
          street2?: string | null
          subscription_email_template?: string | null
          tax_description?: string
          tax_id?: string | null
          tax_id_secondary?: string
          tax_name?: string | null
          tax_rate?: number | null
          time_format?: string | null
          timezone?: string
          updated_at?: string | null
          website?: string | null
          zip?: string | null
        }
        Update: {
          about_text?: string
          accept_online_invoice_payments?: boolean
          accept_online_quote_deposits?: boolean
          allow_deposits?: boolean
          brand_accent_color?: string
          brand_main_color?: string
          business_hours?: Json | null
          cc_surcharge_pct?: number
          city?: string | null
          company_name?: string
          country?: string | null
          date_format?: string | null
          default_deposit_type?: string
          default_deposit_value?: number
          default_payment_option?: string
          email?: string | null
          email_footer_text?: string
          email_header_text?: string
          first_day?: string | null
          google_ads_webhook_url?: string | null
          id?: number
          logo_path?: string | null
          mileage_rate_cents?: number
          payment_notification_email?: string
          phone?: string | null
          policies_text?: string
          send_payment_receipts?: boolean
          services_text?: string
          show_business_hours?: boolean
          show_costs?: boolean
          social_angi?: string
          social_facebook?: string
          social_google?: string
          social_instagram?: string
          social_x?: string
          social_yelp?: string
          state?: string | null
          street1?: string | null
          street2?: string | null
          subscription_email_template?: string | null
          tax_description?: string
          tax_id?: string | null
          tax_id_secondary?: string
          tax_name?: string | null
          tax_rate?: number | null
          time_format?: string | null
          timezone?: string
          updated_at?: string | null
          website?: string | null
          zip?: string | null
        }
        Relationships: []
      }
      custom_field_definitions: {
        Row: {
          created_at: string
          created_by: string | null
          default_value: string | null
          description: string | null
          display_name: string
          entity_type: Database["public"]["Enums"]["custom_field_entity"]
          field_type: Database["public"]["Enums"]["custom_field_type"]
          id: string
          internal_name: string
          is_active: boolean
          is_chartable: boolean
          is_filterable: boolean
          is_groupable: boolean
          is_required: boolean
          is_sortable: boolean
          is_summable: boolean
          options: Json | null
          sort_order: number
          updated_at: string
          validation_rules: Json | null
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          default_value?: string | null
          description?: string | null
          display_name: string
          entity_type: Database["public"]["Enums"]["custom_field_entity"]
          field_type: Database["public"]["Enums"]["custom_field_type"]
          id?: string
          internal_name: string
          is_active?: boolean
          is_chartable?: boolean
          is_filterable?: boolean
          is_groupable?: boolean
          is_required?: boolean
          is_sortable?: boolean
          is_summable?: boolean
          options?: Json | null
          sort_order?: number
          updated_at?: string
          validation_rules?: Json | null
        }
        Update: {
          created_at?: string
          created_by?: string | null
          default_value?: string | null
          description?: string | null
          display_name?: string
          entity_type?: Database["public"]["Enums"]["custom_field_entity"]
          field_type?: Database["public"]["Enums"]["custom_field_type"]
          id?: string
          internal_name?: string
          is_active?: boolean
          is_chartable?: boolean
          is_filterable?: boolean
          is_groupable?: boolean
          is_required?: boolean
          is_sortable?: boolean
          is_summable?: boolean
          options?: Json | null
          sort_order?: number
          updated_at?: string
          validation_rules?: Json | null
        }
        Relationships: []
      }
      custom_field_values: {
        Row: {
          created_at: string
          entity_id: string
          field_id: string
          id: string
          updated_at: string
          value_boolean: boolean | null
          value_date: string | null
          value_datetime: string | null
          value_json: Json | null
          value_number: number | null
          value_text: string | null
        }
        Insert: {
          created_at?: string
          entity_id: string
          field_id: string
          id?: string
          updated_at?: string
          value_boolean?: boolean | null
          value_date?: string | null
          value_datetime?: string | null
          value_json?: Json | null
          value_number?: number | null
          value_text?: string | null
        }
        Update: {
          created_at?: string
          entity_id?: string
          field_id?: string
          id?: string
          updated_at?: string
          value_boolean?: boolean | null
          value_date?: string | null
          value_datetime?: string | null
          value_json?: Json | null
          value_number?: number | null
          value_text?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "custom_field_values_field_id_fkey"
            columns: ["field_id"]
            isOneToOne: false
            referencedRelation: "custom_field_definitions"
            referencedColumns: ["id"]
          },
        ]
      }
      customer_contacts: {
        Row: {
          created_at: string
          customer_id: string
          email: string | null
          id: string
          name: string
          phone: string | null
          role: string | null
          sort_order: number
          updated_at: string
        }
        Insert: {
          created_at?: string
          customer_id: string
          email?: string | null
          id?: string
          name: string
          phone?: string | null
          role?: string | null
          sort_order?: number
          updated_at?: string
        }
        Update: {
          created_at?: string
          customer_id?: string
          email?: string | null
          id?: string
          name?: string
          phone?: string | null
          role?: string | null
          sort_order?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "customer_contacts_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
        ]
      }
      customer_payment_methods: {
        Row: {
          autopay_enabled: boolean
          brand: string | null
          created_at: string
          customer_id: string
          exp_month: number | null
          exp_year: number | null
          id: string
          is_default: boolean
          last4: string | null
          payment_type: string
          stripe_customer_id: string
          stripe_payment_method_id: string
          updated_at: string
        }
        Insert: {
          autopay_enabled?: boolean
          brand?: string | null
          created_at?: string
          customer_id: string
          exp_month?: number | null
          exp_year?: number | null
          id?: string
          is_default?: boolean
          last4?: string | null
          payment_type?: string
          stripe_customer_id: string
          stripe_payment_method_id: string
          updated_at?: string
        }
        Update: {
          autopay_enabled?: boolean
          brand?: string | null
          created_at?: string
          customer_id?: string
          exp_month?: number | null
          exp_year?: number | null
          id?: string
          is_default?: boolean
          last4?: string | null
          payment_type?: string
          stripe_customer_id?: string
          stripe_payment_method_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "customer_payment_methods_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
        ]
      }
      customer_report_sends: {
        Row: {
          created_at: string
          customer_id: string | null
          draft_body_override: string | null
          draft_subject: string | null
          error_message: string | null
          id: string
          is_draft: boolean
          property_id: string
          recipient_email: string
          sent_by: string | null
          status: string
          token: string | null
          updated_at: string
          visit_id: string
        }
        Insert: {
          created_at?: string
          customer_id?: string | null
          draft_body_override?: string | null
          draft_subject?: string | null
          error_message?: string | null
          id?: string
          is_draft?: boolean
          property_id: string
          recipient_email: string
          sent_by?: string | null
          status?: string
          token?: string | null
          updated_at?: string
          visit_id: string
        }
        Update: {
          created_at?: string
          customer_id?: string | null
          draft_body_override?: string | null
          draft_subject?: string | null
          error_message?: string | null
          id?: string
          is_draft?: boolean
          property_id?: string
          recipient_email?: string
          sent_by?: string | null
          status?: string
          token?: string | null
          updated_at?: string
          visit_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "customer_report_sends_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_report_sends_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_report_sends_visit_id_fkey"
            columns: ["visit_id"]
            isOneToOne: false
            referencedRelation: "visits"
            referencedColumns: ["id"]
          },
        ]
      }
      customer_report_settings: {
        Row: {
          created_at: string
          email_subject: string
          enabled: boolean
          id: string
          include_notes: boolean
          include_photos: boolean
          intro_text: string
          max_inline_photos: number
          sign_off: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          email_subject?: string
          enabled?: boolean
          id?: string
          include_notes?: boolean
          include_photos?: boolean
          intro_text?: string
          max_inline_photos?: number
          sign_off?: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          email_subject?: string
          enabled?: boolean
          id?: string
          include_notes?: boolean
          include_photos?: boolean
          intro_text?: string
          max_inline_photos?: number
          sign_off?: string
          updated_at?: string
        }
        Relationships: []
      }
      customer_subscriptions: {
        Row: {
          amount: number
          canceled_at: string | null
          created_at: string
          currency: string
          current_period_end: string | null
          current_period_start: string | null
          customer_id: string
          id: string
          property_id: string
          status: string
          stripe_customer_id: string
          stripe_price_id: string | null
          stripe_subscription_id: string
          updated_at: string
        }
        Insert: {
          amount?: number
          canceled_at?: string | null
          created_at?: string
          currency?: string
          current_period_end?: string | null
          current_period_start?: string | null
          customer_id: string
          id?: string
          property_id: string
          status?: string
          stripe_customer_id: string
          stripe_price_id?: string | null
          stripe_subscription_id: string
          updated_at?: string
        }
        Update: {
          amount?: number
          canceled_at?: string | null
          created_at?: string
          currency?: string
          current_period_end?: string | null
          current_period_start?: string | null
          customer_id?: string
          id?: string
          property_id?: string
          status?: string
          stripe_customer_id?: string
          stripe_price_id?: string | null
          stripe_subscription_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "customer_subscriptions_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_subscriptions_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["id"]
          },
        ]
      }
      customers: {
        Row: {
          ad_name: string | null
          address: string | null
          business_name: string | null
          campaign_name: string | null
          city: string | null
          consent_ip: string | null
          consent_method: string | null
          consent_source_url: string | null
          consent_text: string | null
          consent_timestamp: string | null
          consent_user_agent: string | null
          consent_version: string | null
          created_at: string
          customer_type: string
          email: string | null
          estimate_high: number | null
          estimate_low: number | null
          fbclid: string | null
          first_name: string | null
          form_name: string | null
          gbraid: string | null
          gclid: string | null
          has_screen_enclosure: boolean
          has_spa: boolean
          heavy_debris_load: boolean
          id: string
          idempotency_key: string | null
          ip_address: string | null
          is_junk: boolean
          landing_page_url: string | null
          last_activity_at: string | null
          last_name: string | null
          lead_pipeline_status: string
          lead_source: string | null
          msclkid: string | null
          name: string
          notes: string | null
          phone: string | null
          pool_size: string | null
          pool_type: string | null
          referrer: string | null
          session_id: string | null
          spam_score: number | null
          state: string | null
          status: Database["public"]["Enums"]["customer_status"]
          submitted_at: string | null
          ttclid: string | null
          updated_at: string
          user_agent: string | null
          utm_campaign: string | null
          utm_content: string | null
          utm_id: string | null
          utm_medium: string | null
          utm_source: string | null
          utm_term: string | null
          wbraid: string | null
          zip: string | null
          zone: string | null
        }
        Insert: {
          ad_name?: string | null
          address?: string | null
          business_name?: string | null
          campaign_name?: string | null
          city?: string | null
          consent_ip?: string | null
          consent_method?: string | null
          consent_source_url?: string | null
          consent_text?: string | null
          consent_timestamp?: string | null
          consent_user_agent?: string | null
          consent_version?: string | null
          created_at?: string
          customer_type?: string
          email?: string | null
          estimate_high?: number | null
          estimate_low?: number | null
          fbclid?: string | null
          first_name?: string | null
          form_name?: string | null
          gbraid?: string | null
          gclid?: string | null
          has_screen_enclosure?: boolean
          has_spa?: boolean
          heavy_debris_load?: boolean
          id?: string
          idempotency_key?: string | null
          ip_address?: string | null
          is_junk?: boolean
          landing_page_url?: string | null
          last_activity_at?: string | null
          last_name?: string | null
          lead_pipeline_status?: string
          lead_source?: string | null
          msclkid?: string | null
          name: string
          notes?: string | null
          phone?: string | null
          pool_size?: string | null
          pool_type?: string | null
          referrer?: string | null
          session_id?: string | null
          spam_score?: number | null
          state?: string | null
          status?: Database["public"]["Enums"]["customer_status"]
          submitted_at?: string | null
          ttclid?: string | null
          updated_at?: string
          user_agent?: string | null
          utm_campaign?: string | null
          utm_content?: string | null
          utm_id?: string | null
          utm_medium?: string | null
          utm_source?: string | null
          utm_term?: string | null
          wbraid?: string | null
          zip?: string | null
          zone?: string | null
        }
        Update: {
          ad_name?: string | null
          address?: string | null
          business_name?: string | null
          campaign_name?: string | null
          city?: string | null
          consent_ip?: string | null
          consent_method?: string | null
          consent_source_url?: string | null
          consent_text?: string | null
          consent_timestamp?: string | null
          consent_user_agent?: string | null
          consent_version?: string | null
          created_at?: string
          customer_type?: string
          email?: string | null
          estimate_high?: number | null
          estimate_low?: number | null
          fbclid?: string | null
          first_name?: string | null
          form_name?: string | null
          gbraid?: string | null
          gclid?: string | null
          has_screen_enclosure?: boolean
          has_spa?: boolean
          heavy_debris_load?: boolean
          id?: string
          idempotency_key?: string | null
          ip_address?: string | null
          is_junk?: boolean
          landing_page_url?: string | null
          last_activity_at?: string | null
          last_name?: string | null
          lead_pipeline_status?: string
          lead_source?: string | null
          msclkid?: string | null
          name?: string
          notes?: string | null
          phone?: string | null
          pool_size?: string | null
          pool_type?: string | null
          referrer?: string | null
          session_id?: string | null
          spam_score?: number | null
          state?: string | null
          status?: Database["public"]["Enums"]["customer_status"]
          submitted_at?: string | null
          ttclid?: string | null
          updated_at?: string
          user_agent?: string | null
          utm_campaign?: string | null
          utm_content?: string | null
          utm_id?: string | null
          utm_medium?: string | null
          utm_source?: string | null
          utm_term?: string | null
          wbraid?: string | null
          zip?: string | null
          zone?: string | null
        }
        Relationships: []
      }
      document_settings: {
        Row: {
          id: number
          invoice_contract_disclaimer: string | null
          invoice_late_stamp: boolean
          invoice_return_stub: boolean
          invoice_show_account_balance: boolean
          invoice_show_paid_date: boolean
          invoice_show_qty: boolean
          invoice_show_total_cost: boolean
          invoice_show_unit_price: boolean
          job_contract_disclaimer: string | null
          job_show_signature_line: boolean
          quote_contract_disclaimer: string | null
          quote_deposit_language: string | null
          quote_refer_as_estimate: boolean
          quote_show_qty: boolean
          quote_show_signature_line: boolean
          quote_show_total_cost: boolean
          quote_show_totals_footer: boolean
          quote_show_unit_price: boolean
          style_footer_font_size: string
          style_header_layout: string
          style_header_style: string
          style_logo_size: string
          style_show_client_phone: boolean
          style_show_company_email: boolean
          style_show_company_name: boolean
          style_show_company_phone: boolean
          style_show_company_website: boolean
          style_theme_color: string
          updated_at: string
        }
        Insert: {
          id?: number
          invoice_contract_disclaimer?: string | null
          invoice_late_stamp?: boolean
          invoice_return_stub?: boolean
          invoice_show_account_balance?: boolean
          invoice_show_paid_date?: boolean
          invoice_show_qty?: boolean
          invoice_show_total_cost?: boolean
          invoice_show_unit_price?: boolean
          job_contract_disclaimer?: string | null
          job_show_signature_line?: boolean
          quote_contract_disclaimer?: string | null
          quote_deposit_language?: string | null
          quote_refer_as_estimate?: boolean
          quote_show_qty?: boolean
          quote_show_signature_line?: boolean
          quote_show_total_cost?: boolean
          quote_show_totals_footer?: boolean
          quote_show_unit_price?: boolean
          style_footer_font_size?: string
          style_header_layout?: string
          style_header_style?: string
          style_logo_size?: string
          style_show_client_phone?: boolean
          style_show_company_email?: boolean
          style_show_company_name?: boolean
          style_show_company_phone?: boolean
          style_show_company_website?: boolean
          style_theme_color?: string
          updated_at?: string
        }
        Update: {
          id?: number
          invoice_contract_disclaimer?: string | null
          invoice_late_stamp?: boolean
          invoice_return_stub?: boolean
          invoice_show_account_balance?: boolean
          invoice_show_paid_date?: boolean
          invoice_show_qty?: boolean
          invoice_show_total_cost?: boolean
          invoice_show_unit_price?: boolean
          job_contract_disclaimer?: string | null
          job_show_signature_line?: boolean
          quote_contract_disclaimer?: string | null
          quote_deposit_language?: string | null
          quote_refer_as_estimate?: boolean
          quote_show_qty?: boolean
          quote_show_signature_line?: boolean
          quote_show_total_cost?: boolean
          quote_show_totals_footer?: boolean
          quote_show_unit_price?: boolean
          style_footer_font_size?: string
          style_header_layout?: string
          style_header_style?: string
          style_logo_size?: string
          style_show_client_phone?: boolean
          style_show_company_email?: boolean
          style_show_company_name?: boolean
          style_show_company_phone?: boolean
          style_show_company_website?: boolean
          style_theme_color?: string
          updated_at?: string
        }
        Relationships: []
      }
      email_send_log: {
        Row: {
          created_at: string
          error_message: string | null
          id: string
          message_id: string | null
          metadata: Json | null
          recipient_email: string
          status: string
          template_name: string
        }
        Insert: {
          created_at?: string
          error_message?: string | null
          id?: string
          message_id?: string | null
          metadata?: Json | null
          recipient_email: string
          status: string
          template_name: string
        }
        Update: {
          created_at?: string
          error_message?: string | null
          id?: string
          message_id?: string | null
          metadata?: Json | null
          recipient_email?: string
          status?: string
          template_name?: string
        }
        Relationships: []
      }
      email_send_state: {
        Row: {
          auth_email_ttl_minutes: number
          batch_size: number
          id: number
          retry_after_until: string | null
          send_delay_ms: number
          transactional_email_ttl_minutes: number
          updated_at: string
        }
        Insert: {
          auth_email_ttl_minutes?: number
          batch_size?: number
          id?: number
          retry_after_until?: string | null
          send_delay_ms?: number
          transactional_email_ttl_minutes?: number
          updated_at?: string
        }
        Update: {
          auth_email_ttl_minutes?: number
          batch_size?: number
          id?: number
          retry_after_until?: string | null
          send_delay_ms?: number
          transactional_email_ttl_minutes?: number
          updated_at?: string
        }
        Relationships: []
      }
      email_unsubscribe_tokens: {
        Row: {
          created_at: string
          email: string
          id: string
          token: string
          used_at: string | null
        }
        Insert: {
          created_at?: string
          email: string
          id?: string
          token: string
          used_at?: string | null
        }
        Update: {
          created_at?: string
          email?: string
          id?: string
          token?: string
          used_at?: string | null
        }
        Relationships: []
      }
      employee_payments: {
        Row: {
          amount: number
          created_at: string
          employee_id: string
          id: string
          method: string | null
          notes: string | null
          paid_on: string
          updated_at: string
        }
        Insert: {
          amount?: number
          created_at?: string
          employee_id: string
          id?: string
          method?: string | null
          notes?: string | null
          paid_on?: string
          updated_at?: string
        }
        Update: {
          amount?: number
          created_at?: string
          employee_id?: string
          id?: string
          method?: string | null
          notes?: string | null
          paid_on?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "employee_payments_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
        ]
      }
      employees: {
        Row: {
          address: string | null
          city: string | null
          created_at: string
          created_by: string | null
          date_of_birth_encrypted: string | null
          department: string | null
          email: string | null
          emergency_contact_name: string | null
          emergency_contact_phone: string | null
          emergency_contact_relationship: string | null
          employment_type: string
          first_name: string
          hire_date: string | null
          id: string
          last_name: string
          notes: string | null
          pay_rate: number | null
          pay_type: string | null
          phone: string | null
          preferred_name: string | null
          ssn_encrypted: string | null
          state: string | null
          status: string
          termination_date: string | null
          title: string | null
          updated_at: string
          user_id: string | null
          zip: string | null
        }
        Insert: {
          address?: string | null
          city?: string | null
          created_at?: string
          created_by?: string | null
          date_of_birth_encrypted?: string | null
          department?: string | null
          email?: string | null
          emergency_contact_name?: string | null
          emergency_contact_phone?: string | null
          emergency_contact_relationship?: string | null
          employment_type?: string
          first_name: string
          hire_date?: string | null
          id?: string
          last_name: string
          notes?: string | null
          pay_rate?: number | null
          pay_type?: string | null
          phone?: string | null
          preferred_name?: string | null
          ssn_encrypted?: string | null
          state?: string | null
          status?: string
          termination_date?: string | null
          title?: string | null
          updated_at?: string
          user_id?: string | null
          zip?: string | null
        }
        Update: {
          address?: string | null
          city?: string | null
          created_at?: string
          created_by?: string | null
          date_of_birth_encrypted?: string | null
          department?: string | null
          email?: string | null
          emergency_contact_name?: string | null
          emergency_contact_phone?: string | null
          emergency_contact_relationship?: string | null
          employment_type?: string
          first_name?: string
          hire_date?: string | null
          id?: string
          last_name?: string
          notes?: string | null
          pay_rate?: number | null
          pay_type?: string | null
          phone?: string | null
          preferred_name?: string | null
          ssn_encrypted?: string | null
          state?: string | null
          status?: string
          termination_date?: string | null
          title?: string | null
          updated_at?: string
          user_id?: string | null
          zip?: string | null
        }
        Relationships: []
      }
      equipment: {
        Row: {
          brand: string | null
          condition: string | null
          created_at: string
          id: string
          install_date: string | null
          property_id: string
          model: string | null
          name: string
          notes: string | null
          photo_url: string | null
          serial_number: string | null
          updated_at: string
        }
        Insert: {
          brand?: string | null
          condition?: string | null
          created_at?: string
          id?: string
          install_date?: string | null
          property_id: string
          model?: string | null
          name: string
          notes?: string | null
          photo_url?: string | null
          serial_number?: string | null
          updated_at?: string
        }
        Update: {
          brand?: string | null
          condition?: string | null
          created_at?: string
          id?: string
          install_date?: string | null
          property_id?: string
          model?: string | null
          name?: string
          notes?: string | null
          photo_url?: string | null
          serial_number?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "equipment_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["id"]
          },
        ]
      }
      expense_categories: {
        Row: {
          active: boolean
          created_at: string
          id: string
          name: string
          sort_order: number
          updated_at: string
        }
        Insert: {
          active?: boolean
          created_at?: string
          id?: string
          name: string
          sort_order?: number
          updated_at?: string
        }
        Update: {
          active?: boolean
          created_at?: string
          id?: string
          name?: string
          sort_order?: number
          updated_at?: string
        }
        Relationships: []
      }
      expenses: {
        Row: {
          amount: number
          category: string | null
          created_at: string
          customer_id: string | null
          description: string | null
          entered_by: string | null
          expense_date: string
          id: string
          job_id: string | null
          property_id: string | null
          notes: string | null
          receipt_url: string | null
          status: string
          title: string
          updated_at: string
        }
        Insert: {
          amount?: number
          category?: string | null
          created_at?: string
          customer_id?: string | null
          description?: string | null
          entered_by?: string | null
          expense_date?: string
          id?: string
          job_id?: string | null
          property_id?: string | null
          notes?: string | null
          receipt_url?: string | null
          status?: string
          title: string
          updated_at?: string
        }
        Update: {
          amount?: number
          category?: string | null
          created_at?: string
          customer_id?: string | null
          description?: string | null
          entered_by?: string | null
          expense_date?: string
          id?: string
          job_id?: string | null
          property_id?: string | null
          notes?: string | null
          receipt_url?: string | null
          status?: string
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "expenses_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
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
        ]
      }
      guide_media: {
        Row: {
          caption: string | null
          created_at: string
          guide_id: string
          id: string
          property_id: string
          media_type: string
          media_url: string
          uploaded_by: string | null
        }
        Insert: {
          caption?: string | null
          created_at?: string
          guide_id: string
          id?: string
          property_id: string
          media_type?: string
          media_url: string
          uploaded_by?: string | null
        }
        Update: {
          caption?: string | null
          created_at?: string
          guide_id?: string
          id?: string
          property_id?: string
          media_type?: string
          media_url?: string
          uploaded_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "guide_media_guide_id_fkey"
            columns: ["guide_id"]
            isOneToOne: false
            referencedRelation: "pool_guides"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "guide_media_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["id"]
          },
        ]
      }
      hr_document_templates: {
        Row: {
          body_html: string | null
          category: string | null
          created_at: string
          created_by: string | null
          description: string | null
          id: string
          is_active: boolean
          merge_fields: Json | null
          name: string
          source_file_path: string | null
          source_mime_type: string | null
          updated_at: string
        }
        Insert: {
          body_html?: string | null
          category?: string | null
          created_at?: string
          created_by?: string | null
          description?: string | null
          id?: string
          is_active?: boolean
          merge_fields?: Json | null
          name: string
          source_file_path?: string | null
          source_mime_type?: string | null
          updated_at?: string
        }
        Update: {
          body_html?: string | null
          category?: string | null
          created_at?: string
          created_by?: string | null
          description?: string | null
          id?: string
          is_active?: boolean
          merge_fields?: Json | null
          name?: string
          source_file_path?: string | null
          source_mime_type?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      hr_employee_documents: {
        Row: {
          created_at: string
          created_by: string | null
          employee_id: string
          file_path: string | null
          id: string
          merge_data: Json | null
          name: string
          rendered_html: string | null
          sent_at: string | null
          sent_by: string | null
          signed_at: string | null
          status: string
          template_id: string | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          employee_id: string
          file_path?: string | null
          id?: string
          merge_data?: Json | null
          name: string
          rendered_html?: string | null
          sent_at?: string | null
          sent_by?: string | null
          signed_at?: string | null
          status?: string
          template_id?: string | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          employee_id?: string
          file_path?: string | null
          id?: string
          merge_data?: Json | null
          name?: string
          rendered_html?: string | null
          sent_at?: string | null
          sent_by?: string | null
          signed_at?: string | null
          status?: string
          template_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "hr_employee_documents_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "hr_employee_documents_template_id_fkey"
            columns: ["template_id"]
            isOneToOne: false
            referencedRelation: "hr_document_templates"
            referencedColumns: ["id"]
          },
        ]
      }
      integrations: {
        Row: {
          access_token: string | null
          company_id: string | null
          connected_at: string | null
          created_at: string
          id: string
          last_synced_at: string | null
          property_id: string | null
          provider: string
          refresh_token: string | null
          sync_appointments: boolean
          sync_contacts: boolean
          sync_notes: boolean
          token_expires_at: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          access_token?: string | null
          company_id?: string | null
          connected_at?: string | null
          created_at?: string
          id?: string
          last_synced_at?: string | null
          property_id?: string | null
          provider?: string
          refresh_token?: string | null
          sync_appointments?: boolean
          sync_contacts?: boolean
          sync_notes?: boolean
          token_expires_at?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          access_token?: string | null
          company_id?: string | null
          connected_at?: string | null
          created_at?: string
          id?: string
          last_synced_at?: string | null
          property_id?: string | null
          provider?: string
          refresh_token?: string | null
          sync_appointments?: boolean
          sync_contacts?: boolean
          sync_notes?: boolean
          token_expires_at?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      invoice_line_items: {
        Row: {
          amount: number
          created_at: string
          description: string
          id: string
          invoice_id: string
          quantity: number
          stripe_price_id: string | null
          unit_amount: number
        }
        Insert: {
          amount?: number
          created_at?: string
          description: string
          id?: string
          invoice_id: string
          quantity?: number
          stripe_price_id?: string | null
          unit_amount?: number
        }
        Update: {
          amount?: number
          created_at?: string
          description?: string
          id?: string
          invoice_id?: string
          quantity?: number
          stripe_price_id?: string | null
          unit_amount?: number
        }
        Relationships: [
          {
            foreignKeyName: "invoice_line_items_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
        ]
      }
      invoice_locations: {
        Row: {
          created_at: string
          id: string
          invoice_id: string
          property_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          invoice_id: string
          property_id: string
        }
        Update: {
          created_at?: string
          id?: string
          invoice_id?: string
          property_id?: string
        }
        Relationships: []
      }
      invoices: {
        Row: {
          accept_ach: boolean
          accept_card: boolean
          accept_partial: boolean
          amount_due: number
          amount_paid: number
          created_at: string
          created_by: string | null
          currency: string
          customer_id: string
          description: string | null
          due_date: string | null
          id: string
          invoice_number: number
          issued_at: string | null
          job_id: string | null
          property_id: string | null
          notes: string | null
          paid_at: string | null
          partner_company_id: string | null
          rev_share_type: string | null
          rev_share_value: number | null
          status: string
          stripe_customer_id: string | null
          stripe_invoice_id: string | null
          updated_at: string
        }
        Insert: {
          accept_ach?: boolean
          accept_card?: boolean
          accept_partial?: boolean
          amount_due?: number
          amount_paid?: number
          created_at?: string
          created_by?: string | null
          currency?: string
          customer_id: string
          description?: string | null
          due_date?: string | null
          id?: string
          invoice_number?: number
          issued_at?: string | null
          job_id?: string | null
          property_id?: string | null
          notes?: string | null
          paid_at?: string | null
          partner_company_id?: string | null
          rev_share_type?: string | null
          rev_share_value?: number | null
          status?: string
          stripe_customer_id?: string | null
          stripe_invoice_id?: string | null
          updated_at?: string
        }
        Update: {
          accept_ach?: boolean
          accept_card?: boolean
          accept_partial?: boolean
          amount_due?: number
          amount_paid?: number
          created_at?: string
          created_by?: string | null
          currency?: string
          customer_id?: string
          description?: string | null
          due_date?: string | null
          id?: string
          invoice_number?: number
          issued_at?: string | null
          job_id?: string | null
          property_id?: string | null
          notes?: string | null
          paid_at?: string | null
          partner_company_id?: string | null
          rev_share_type?: string | null
          rev_share_value?: number | null
          status?: string
          stripe_customer_id?: string | null
          stripe_invoice_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "invoices_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoices_job_id_fkey"
            columns: ["job_id"]
            isOneToOne: false
            referencedRelation: "jobs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoices_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoices_partner_company_id_fkey"
            columns: ["partner_company_id"]
            isOneToOne: false
            referencedRelation: "partner_companies"
            referencedColumns: ["id"]
          },
        ]
      }
      job_team_members: {
        Row: {
          agent_id: string
          created_at: string
          id: string
          job_id: string
        }
        Insert: {
          agent_id: string
          created_at?: string
          id?: string
          job_id: string
        }
        Update: {
          agent_id?: string
          created_at?: string
          id?: string
          job_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "job_team_members_job_id_fkey"
            columns: ["job_id"]
            isOneToOne: false
            referencedRelation: "jobs"
            referencedColumns: ["id"]
          },
        ]
      }
      jobs: {
        Row: {
          actual_cost: number | null
          assigned_agent_id: string | null
          completed_at: string | null
          created_at: string
          created_by: string | null
          customer_id: string | null
          deleted_at: string | null
          description: string | null
          estimated_cost: number | null
          id: string
          job_number: number
          job_type: Database["public"]["Enums"]["visit_type"]
          property_id: string | null
          notes: string | null
          partner_company_id: string | null
          priority: Database["public"]["Enums"]["job_priority"]
          quote_id: string | null
          rev_share_type: string | null
          rev_share_value: number | null
          scheduled_date: string | null
          scheduled_time: string | null
          status: Database["public"]["Enums"]["job_status"]
          title: string
          updated_at: string
        }
        Insert: {
          actual_cost?: number | null
          assigned_agent_id?: string | null
          completed_at?: string | null
          created_at?: string
          created_by?: string | null
          customer_id?: string | null
          deleted_at?: string | null
          description?: string | null
          estimated_cost?: number | null
          id?: string
          job_number?: number
          job_type?: Database["public"]["Enums"]["visit_type"]
          property_id?: string | null
          notes?: string | null
          partner_company_id?: string | null
          priority?: Database["public"]["Enums"]["job_priority"]
          quote_id?: string | null
          rev_share_type?: string | null
          rev_share_value?: number | null
          scheduled_date?: string | null
          scheduled_time?: string | null
          status?: Database["public"]["Enums"]["job_status"]
          title: string
          updated_at?: string
        }
        Update: {
          actual_cost?: number | null
          assigned_agent_id?: string | null
          completed_at?: string | null
          created_at?: string
          created_by?: string | null
          customer_id?: string | null
          deleted_at?: string | null
          description?: string | null
          estimated_cost?: number | null
          id?: string
          job_number?: number
          job_type?: Database["public"]["Enums"]["visit_type"]
          property_id?: string | null
          notes?: string | null
          partner_company_id?: string | null
          priority?: Database["public"]["Enums"]["job_priority"]
          quote_id?: string | null
          rev_share_type?: string | null
          rev_share_value?: number | null
          scheduled_date?: string | null
          scheduled_time?: string | null
          status?: Database["public"]["Enums"]["job_status"]
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "jobs_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "jobs_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "jobs_partner_company_id_fkey"
            columns: ["partner_company_id"]
            isOneToOne: false
            referencedRelation: "partner_companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "jobs_quote_id_fkey"
            columns: ["quote_id"]
            isOneToOne: false
            referencedRelation: "quotes"
            referencedColumns: ["id"]
          },
        ]
      }
      lead_seen_at: {
        Row: {
          seen_at: string
          user_id: string
        }
        Insert: {
          seen_at?: string
          user_id: string
        }
        Update: {
          seen_at?: string
          user_id?: string
        }
        Relationships: []
      }
      location_photos: {
        Row: {
          caption: string | null
          category: string | null
          compressed_at: string | null
          created_at: string
          id: string
          job_id: string | null
          lat: number | null
          lng: number | null
          property_id: string
          media_type: string
          photo_url: string
          taken_at: string | null
          uploaded_by: string | null
          visit_id: string | null
        }
        Insert: {
          caption?: string | null
          category?: string | null
          compressed_at?: string | null
          created_at?: string
          id?: string
          job_id?: string | null
          lat?: number | null
          lng?: number | null
          property_id: string
          media_type?: string
          photo_url: string
          taken_at?: string | null
          uploaded_by?: string | null
          visit_id?: string | null
        }
        Update: {
          caption?: string | null
          category?: string | null
          compressed_at?: string | null
          created_at?: string
          id?: string
          job_id?: string | null
          lat?: number | null
          lng?: number | null
          property_id?: string
          media_type?: string
          photo_url?: string
          taken_at?: string | null
          uploaded_by?: string | null
          visit_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "location_photos_job_id_fkey"
            columns: ["job_id"]
            isOneToOne: false
            referencedRelation: "jobs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "location_photos_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "location_photos_visit_id_fkey"
            columns: ["visit_id"]
            isOneToOne: false
            referencedRelation: "visits"
            referencedColumns: ["id"]
          },
        ]
      }
      locations: {
        Row: {
          active: boolean
          address: string
          assigned_agent_id: string | null
          chemical_preferences: string | null
          city: string | null
          created_at: string
          customer_id: string
          day_of_week: number
          gate_code: string | null
          has_screen_enclosure: boolean
          has_spa: boolean
          heavy_debris_load: boolean
          id: string
          lat: number | null
          lng: number | null
          monthly_service_client: boolean
          name: string
          notes: string | null
          pet_info: string | null
          pool_size: string | null
          pool_surface: string | null
          pool_type: string | null
          preferred_time: string | null
          send_visit_reports: boolean
          service_cost: number | null
          service_notes: string | null
          state: string | null
          updated_at: string
          visit_frequency: Database["public"]["Enums"]["visit_type"]
          zip: string | null
          zone: string | null
        }
        Insert: {
          active?: boolean
          address: string
          assigned_agent_id?: string | null
          chemical_preferences?: string | null
          city?: string | null
          created_at?: string
          customer_id: string
          day_of_week?: number
          gate_code?: string | null
          has_screen_enclosure?: boolean
          has_spa?: boolean
          heavy_debris_load?: boolean
          id?: string
          lat?: number | null
          lng?: number | null
          monthly_service_client?: boolean
          name: string
          notes?: string | null
          pet_info?: string | null
          pool_size?: string | null
          pool_surface?: string | null
          pool_type?: string | null
          preferred_time?: string | null
          send_visit_reports?: boolean
          service_cost?: number | null
          service_notes?: string | null
          state?: string | null
          updated_at?: string
          visit_frequency?: Database["public"]["Enums"]["visit_type"]
          zip?: string | null
          zone?: string | null
        }
        Update: {
          active?: boolean
          address?: string
          assigned_agent_id?: string | null
          chemical_preferences?: string | null
          city?: string | null
          created_at?: string
          customer_id?: string
          day_of_week?: number
          gate_code?: string | null
          has_screen_enclosure?: boolean
          has_spa?: boolean
          heavy_debris_load?: boolean
          id?: string
          lat?: number | null
          lng?: number | null
          monthly_service_client?: boolean
          name?: string
          notes?: string | null
          pet_info?: string | null
          pool_size?: string | null
          pool_surface?: string | null
          pool_type?: string | null
          preferred_time?: string | null
          send_visit_reports?: boolean
          service_cost?: number | null
          service_notes?: string | null
          state?: string | null
          updated_at?: string
          visit_frequency?: Database["public"]["Enums"]["visit_type"]
          zip?: string | null
          zone?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "locations_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
        ]
      }
      notification_preferences: {
        Row: {
          created_at: string
          id: string
          notify_location_archived: boolean
          notify_missed_routes: boolean
          notify_new_jobs: boolean
          notify_new_leads: boolean
          notify_route_changes: boolean
          updated_at: string
          user_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          notify_location_archived?: boolean
          notify_missed_routes?: boolean
          notify_new_jobs?: boolean
          notify_new_leads?: boolean
          notify_route_changes?: boolean
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          notify_location_archived?: boolean
          notify_missed_routes?: boolean
          notify_new_jobs?: boolean
          notify_new_leads?: boolean
          notify_route_changes?: boolean
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      notification_tracking_prefs: {
        Row: {
          created_at: string
          enabled: boolean
          id: string
          observer_id: string
          tracked_user_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          enabled?: boolean
          id?: string
          observer_id: string
          tracked_user_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          enabled?: boolean
          id?: string
          observer_id?: string
          tracked_user_id?: string
          updated_at?: string
        }
        Relationships: []
      }
      oauth_state_tokens: {
        Row: {
          created_at: string
          id: string
          state_token: string
          used: boolean
          user_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          state_token: string
          used?: boolean
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          state_token?: string
          used?: boolean
          user_id?: string
        }
        Relationships: []
      }
      partner_companies: {
        Row: {
          active: boolean
          contact_email: string | null
          contact_phone: string | null
          created_at: string
          default_rev_share_type: string
          default_rev_share_value: number
          id: string
          name: string
          notes: string | null
          updated_at: string
        }
        Insert: {
          active?: boolean
          contact_email?: string | null
          contact_phone?: string | null
          created_at?: string
          default_rev_share_type?: string
          default_rev_share_value?: number
          id?: string
          name: string
          notes?: string | null
          updated_at?: string
        }
        Update: {
          active?: boolean
          contact_email?: string | null
          contact_phone?: string | null
          created_at?: string
          default_rev_share_type?: string
          default_rev_share_value?: number
          id?: string
          name?: string
          notes?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      partner_lead_submissions: {
        Row: {
          address: string | null
          city: string | null
          converted_customer_id: string | null
          created_at: string
          customer_name: string
          email: string | null
          id: string
          notes: string | null
          partner_company_id: string
          phone: string | null
          state: string | null
          status: string
          submitted_by: string | null
          updated_at: string
          zip: string | null
        }
        Insert: {
          address?: string | null
          city?: string | null
          converted_customer_id?: string | null
          created_at?: string
          customer_name: string
          email?: string | null
          id?: string
          notes?: string | null
          partner_company_id: string
          phone?: string | null
          state?: string | null
          status?: string
          submitted_by?: string | null
          updated_at?: string
          zip?: string | null
        }
        Update: {
          address?: string | null
          city?: string | null
          converted_customer_id?: string | null
          created_at?: string
          customer_name?: string
          email?: string | null
          id?: string
          notes?: string | null
          partner_company_id?: string
          phone?: string | null
          state?: string | null
          status?: string
          submitted_by?: string | null
          updated_at?: string
          zip?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "partner_lead_submissions_converted_customer_id_fkey"
            columns: ["converted_customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "partner_lead_submissions_partner_company_id_fkey"
            columns: ["partner_company_id"]
            isOneToOne: false
            referencedRelation: "partner_companies"
            referencedColumns: ["id"]
          },
        ]
      }
      partner_payouts: {
        Row: {
          amount_owed: number
          created_at: string
          id: string
          invoice_amount_paid: number
          invoice_id: string
          notes: string | null
          paid_at: string | null
          paid_by: string | null
          partner_company_id: string
          rev_share_type: string
          rev_share_value: number
          status: string
          updated_at: string
        }
        Insert: {
          amount_owed?: number
          created_at?: string
          id?: string
          invoice_amount_paid?: number
          invoice_id: string
          notes?: string | null
          paid_at?: string | null
          paid_by?: string | null
          partner_company_id: string
          rev_share_type: string
          rev_share_value: number
          status?: string
          updated_at?: string
        }
        Update: {
          amount_owed?: number
          created_at?: string
          id?: string
          invoice_amount_paid?: number
          invoice_id?: string
          notes?: string | null
          paid_at?: string | null
          paid_by?: string | null
          partner_company_id?: string
          rev_share_type?: string
          rev_share_value?: number
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "partner_payouts_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: true
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "partner_payouts_partner_company_id_fkey"
            columns: ["partner_company_id"]
            isOneToOne: false
            referencedRelation: "partner_companies"
            referencedColumns: ["id"]
          },
        ]
      }
      partner_users: {
        Row: {
          created_at: string
          id: string
          partner_company_id: string
          user_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          partner_company_id: string
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          partner_company_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "partner_users_partner_company_id_fkey"
            columns: ["partner_company_id"]
            isOneToOne: false
            referencedRelation: "partner_companies"
            referencedColumns: ["id"]
          },
        ]
      }
      photo_comments: {
        Row: {
          body: string
          created_at: string
          id: string
          photo_id: string
          updated_at: string
          user_id: string
        }
        Insert: {
          body: string
          created_at?: string
          id?: string
          photo_id: string
          updated_at?: string
          user_id: string
        }
        Update: {
          body?: string
          created_at?: string
          id?: string
          photo_id?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "photo_comments_photo_id_fkey"
            columns: ["photo_id"]
            isOneToOne: false
            referencedRelation: "location_photos"
            referencedColumns: ["id"]
          },
        ]
      }
      pool_guides: {
        Row: {
          content: string
          created_at: string
          created_by: string
          id: string
          instructions: string | null
          property_id: string
          pool_type_notes: string | null
          tech_notes: string | null
          unique_items: string | null
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          content: string
          created_at?: string
          created_by: string
          id?: string
          instructions?: string | null
          property_id: string
          pool_type_notes?: string | null
          tech_notes?: string | null
          unique_items?: string | null
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          content?: string
          created_at?: string
          created_by?: string
          id?: string
          instructions?: string | null
          property_id?: string
          pool_type_notes?: string | null
          tech_notes?: string | null
          unique_items?: string | null
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "pool_guides_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["id"]
          },
        ]
      }
      products_services: {
        Row: {
          created_at: string
          description: string | null
          id: string
          name: string
          type: string
          unit_cost: number | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          description?: string | null
          id?: string
          name: string
          type?: string
          unit_cost?: number | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          description?: string | null
          id?: string
          name?: string
          type?: string
          unit_cost?: number | null
          updated_at?: string
        }
        Relationships: []
      }
      profiles: {
        Row: {
          agent_type: Database["public"]["Enums"]["agent_type"]
          avatar_url: string | null
          created_at: string
          full_name: string
          id: string
          must_change_password: boolean
          phone: string | null
          updated_at: string
          user_id: string
          username: string | null
        }
        Insert: {
          agent_type?: Database["public"]["Enums"]["agent_type"]
          avatar_url?: string | null
          created_at?: string
          full_name?: string
          id?: string
          must_change_password?: boolean
          phone?: string | null
          updated_at?: string
          user_id: string
          username?: string | null
        }
        Update: {
          agent_type?: Database["public"]["Enums"]["agent_type"]
          avatar_url?: string | null
          created_at?: string
          full_name?: string
          id?: string
          must_change_password?: boolean
          phone?: string | null
          updated_at?: string
          user_id?: string
          username?: string | null
        }
        Relationships: []
      }
      push_tokens: {
        Row: {
          created_at: string
          device_name: string | null
          id: string
          platform: string
          token: string
          updated_at: string
          user_id: string
        }
        Insert: {
          created_at?: string
          device_name?: string | null
          id?: string
          platform?: string
          token: string
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          device_name?: string | null
          id?: string
          platform?: string
          token?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      quote_line_items: {
        Row: {
          amount: number
          created_at: string
          description: string
          id: string
          image_url: string | null
          quantity: number
          quote_id: string
          sort_order: number
          unit_amount: number
        }
        Insert: {
          amount?: number
          created_at?: string
          description: string
          id?: string
          image_url?: string | null
          quantity?: number
          quote_id: string
          sort_order?: number
          unit_amount?: number
        }
        Update: {
          amount?: number
          created_at?: string
          description?: string
          id?: string
          image_url?: string | null
          quantity?: number
          quote_id?: string
          sort_order?: number
          unit_amount?: number
        }
        Relationships: [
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
          contract_text: string | null
          converted_at: string | null
          created_at: string
          created_by: string | null
          customer_id: string
          deposit_mode: string | null
          deposit_type: string | null
          deposit_value: number | null
          discount_amount: number
          id: string
          internal_notes: string | null
          property_id: string | null
          notes: string | null
          partner_company_id: string | null
          quote_number: number
          rejected_at: string | null
          rev_share_type: string | null
          rev_share_value: number | null
          sent_at: string | null
          status: string
          subject: string | null
          tax_rate: number
          updated_at: string
          valid_until: string | null
        }
        Insert: {
          amount_total?: number
          approved_at?: string | null
          contract_text?: string | null
          converted_at?: string | null
          created_at?: string
          created_by?: string | null
          customer_id: string
          deposit_mode?: string | null
          deposit_type?: string | null
          deposit_value?: number | null
          discount_amount?: number
          id?: string
          internal_notes?: string | null
          property_id?: string | null
          notes?: string | null
          partner_company_id?: string | null
          quote_number?: number
          rejected_at?: string | null
          rev_share_type?: string | null
          rev_share_value?: number | null
          sent_at?: string | null
          status?: string
          subject?: string | null
          tax_rate?: number
          updated_at?: string
          valid_until?: string | null
        }
        Update: {
          amount_total?: number
          approved_at?: string | null
          contract_text?: string | null
          converted_at?: string | null
          created_at?: string
          created_by?: string | null
          customer_id?: string
          deposit_mode?: string | null
          deposit_type?: string | null
          deposit_value?: number | null
          discount_amount?: number
          id?: string
          internal_notes?: string | null
          property_id?: string | null
          notes?: string | null
          partner_company_id?: string | null
          quote_number?: number
          rejected_at?: string | null
          rev_share_type?: string | null
          rev_share_value?: number | null
          sent_at?: string | null
          status?: string
          subject?: string | null
          tax_rate?: number
          updated_at?: string
          valid_until?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "quotes_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quotes_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quotes_partner_company_id_fkey"
            columns: ["partner_company_id"]
            isOneToOne: false
            referencedRelation: "partner_companies"
            referencedColumns: ["id"]
          },
        ]
      }
      recommended_upgrades: {
        Row: {
          created_at: string
          created_by: string | null
          description: string | null
          id: string
          property_id: string
          title: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          description?: string | null
          id?: string
          property_id: string
          title?: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          description?: string | null
          id?: string
          property_id?: string
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "recommended_upgrades_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["id"]
          },
        ]
      }
      recurring_invoice_configs: {
        Row: {
          active: boolean
          amount: number
          created_at: string
          customer_id: string
          day_of_month: number
          description: string
          id: string
          last_generated_at: string | null
          property_id: string | null
          updated_at: string
        }
        Insert: {
          active?: boolean
          amount?: number
          created_at?: string
          customer_id: string
          day_of_month?: number
          description?: string
          id?: string
          last_generated_at?: string | null
          property_id?: string | null
          updated_at?: string
        }
        Update: {
          active?: boolean
          amount?: number
          created_at?: string
          customer_id?: string
          day_of_month?: number
          description?: string
          id?: string
          last_generated_at?: string | null
          property_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "recurring_invoice_configs_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "recurring_invoice_configs_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["id"]
          },
        ]
      }
      requests: {
        Row: {
          assigned_to: string | null
          created_at: string
          created_by: string | null
          customer_id: string
          description: string | null
          id: string
          property_id: string | null
          location_override: Json | null
          request_type: string | null
          requested_date: string
          scheduled_date: string | null
          scheduled_time: string | null
          status: Database["public"]["Enums"]["request_status"]
          title: string
          updated_at: string
        }
        Insert: {
          assigned_to?: string | null
          created_at?: string
          created_by?: string | null
          customer_id: string
          description?: string | null
          id?: string
          property_id?: string | null
          location_override?: Json | null
          request_type?: string | null
          requested_date?: string
          scheduled_date?: string | null
          scheduled_time?: string | null
          status?: Database["public"]["Enums"]["request_status"]
          title?: string
          updated_at?: string
        }
        Update: {
          assigned_to?: string | null
          created_at?: string
          created_by?: string | null
          customer_id?: string
          description?: string | null
          id?: string
          property_id?: string | null
          location_override?: Json | null
          request_type?: string | null
          requested_date?: string
          scheduled_date?: string | null
          scheduled_time?: string | null
          status?: Database["public"]["Enums"]["request_status"]
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "requests_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "requests_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["id"]
          },
        ]
      }
      route_assignments: {
        Row: {
          active: boolean
          agent_id: string
          anchor_date: string | null
          created_at: string
          day_of_week: number
          end_date: string | null
          id: string
          property_id: string
          route_order: number
          updated_at: string
          visit_frequency: Database["public"]["Enums"]["visit_type"]
        }
        Insert: {
          active?: boolean
          agent_id: string
          anchor_date?: string | null
          created_at?: string
          day_of_week: number
          end_date?: string | null
          id?: string
          property_id: string
          route_order?: number
          updated_at?: string
          visit_frequency?: Database["public"]["Enums"]["visit_type"]
        }
        Update: {
          active?: boolean
          agent_id?: string
          anchor_date?: string | null
          created_at?: string
          day_of_week?: number
          end_date?: string | null
          id?: string
          property_id?: string
          route_order?: number
          updated_at?: string
          visit_frequency?: Database["public"]["Enums"]["visit_type"]
        }
        Relationships: [
          {
            foreignKeyName: "route_assignments_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["id"]
          },
        ]
      }
      suppressed_emails: {
        Row: {
          created_at: string
          email: string
          id: string
          metadata: Json | null
          reason: string
        }
        Insert: {
          created_at?: string
          email: string
          id?: string
          metadata?: Json | null
          reason: string
        }
        Update: {
          created_at?: string
          email?: string
          id?: string
          metadata?: Json | null
          reason?: string
        }
        Relationships: []
      }
      task_attachments: {
        Row: {
          caption: string | null
          created_at: string
          file_type: string
          file_url: string
          id: string
          task_id: string
          uploaded_by: string | null
        }
        Insert: {
          caption?: string | null
          created_at?: string
          file_type?: string
          file_url: string
          id?: string
          task_id: string
          uploaded_by?: string | null
        }
        Update: {
          caption?: string | null
          created_at?: string
          file_type?: string
          file_url?: string
          id?: string
          task_id?: string
          uploaded_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "task_attachments_task_id_fkey"
            columns: ["task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
        ]
      }
      tasks: {
        Row: {
          assigned_to: string | null
          completed_at: string | null
          created_at: string
          created_by: string | null
          customer_id: string | null
          due_date: string | null
          id: string
          instructions: string | null
          property_id: string | null
          priority: string
          reminder_date: string | null
          status: string
          subject: string
          updated_at: string
        }
        Insert: {
          assigned_to?: string | null
          completed_at?: string | null
          created_at?: string
          created_by?: string | null
          customer_id?: string | null
          due_date?: string | null
          id?: string
          instructions?: string | null
          property_id?: string | null
          priority?: string
          reminder_date?: string | null
          status?: string
          subject: string
          updated_at?: string
        }
        Update: {
          assigned_to?: string | null
          completed_at?: string | null
          created_at?: string
          created_by?: string | null
          customer_id?: string | null
          due_date?: string | null
          id?: string
          instructions?: string | null
          property_id?: string | null
          priority?: string
          reminder_date?: string | null
          status?: string
          subject?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "tasks_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tasks_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["id"]
          },
        ]
      }
      training_certificates: {
        Row: {
          certificate_number: string
          course_id: string
          id: string
          issued_at: string
          pdf_path: string | null
          user_id: string
        }
        Insert: {
          certificate_number: string
          course_id: string
          id?: string
          issued_at?: string
          pdf_path?: string | null
          user_id: string
        }
        Update: {
          certificate_number?: string
          course_id?: string
          id?: string
          issued_at?: string
          pdf_path?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "training_certificates_course_id_fkey"
            columns: ["course_id"]
            isOneToOne: false
            referencedRelation: "training_courses"
            referencedColumns: ["id"]
          },
        ]
      }
      training_courses: {
        Row: {
          category: string | null
          created_at: string
          created_by: string | null
          deleted_at: string | null
          description: string | null
          id: string
          is_published: boolean
          sort_order: number
          thumbnail_path: string | null
          title: string
          updated_at: string
        }
        Insert: {
          category?: string | null
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          description?: string | null
          id?: string
          is_published?: boolean
          sort_order?: number
          thumbnail_path?: string | null
          title: string
          updated_at?: string
        }
        Update: {
          category?: string | null
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          description?: string | null
          id?: string
          is_published?: boolean
          sort_order?: number
          thumbnail_path?: string | null
          title?: string
          updated_at?: string
        }
        Relationships: []
      }
      training_lesson_resources: {
        Row: {
          created_at: string
          created_by: string | null
          external_url: string | null
          file_path: string | null
          file_size_bytes: number | null
          id: string
          lesson_id: string
          mime_type: string | null
          sort_order: number
          title: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          external_url?: string | null
          file_path?: string | null
          file_size_bytes?: number | null
          id?: string
          lesson_id: string
          mime_type?: string | null
          sort_order?: number
          title: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          external_url?: string | null
          file_path?: string | null
          file_size_bytes?: number | null
          id?: string
          lesson_id?: string
          mime_type?: string | null
          sort_order?: number
          title?: string
        }
        Relationships: [
          {
            foreignKeyName: "training_lesson_resources_lesson_id_fkey"
            columns: ["lesson_id"]
            isOneToOne: false
            referencedRelation: "training_lessons"
            referencedColumns: ["id"]
          },
        ]
      }
      training_lessons: {
        Row: {
          content: string | null
          course_id: string
          created_at: string
          deleted_at: string | null
          duration_minutes: number | null
          id: string
          lesson_type: string
          pdf_path: string | null
          sort_order: number
          title: string
          updated_at: string
          video_subdomain: string | null
          video_uid: string | null
        }
        Insert: {
          content?: string | null
          course_id: string
          created_at?: string
          deleted_at?: string | null
          duration_minutes?: number | null
          id?: string
          lesson_type: string
          pdf_path?: string | null
          sort_order?: number
          title: string
          updated_at?: string
          video_subdomain?: string | null
          video_uid?: string | null
        }
        Update: {
          content?: string | null
          course_id?: string
          created_at?: string
          deleted_at?: string | null
          duration_minutes?: number | null
          id?: string
          lesson_type?: string
          pdf_path?: string | null
          sort_order?: number
          title?: string
          updated_at?: string
          video_subdomain?: string | null
          video_uid?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "training_lessons_course_id_fkey"
            columns: ["course_id"]
            isOneToOne: false
            referencedRelation: "training_courses"
            referencedColumns: ["id"]
          },
        ]
      }
      training_progress: {
        Row: {
          completed_at: string | null
          created_at: string
          id: string
          lesson_id: string
          updated_at: string
          user_id: string
          video_position_seconds: number
        }
        Insert: {
          completed_at?: string | null
          created_at?: string
          id?: string
          lesson_id: string
          updated_at?: string
          user_id: string
          video_position_seconds?: number
        }
        Update: {
          completed_at?: string | null
          created_at?: string
          id?: string
          lesson_id?: string
          updated_at?: string
          user_id?: string
          video_position_seconds?: number
        }
        Relationships: [
          {
            foreignKeyName: "training_progress_lesson_id_fkey"
            columns: ["lesson_id"]
            isOneToOne: false
            referencedRelation: "training_lessons"
            referencedColumns: ["id"]
          },
        ]
      }
      training_quiz_attempts: {
        Row: {
          answers: Json
          attempted_at: string
          id: string
          max_score: number
          passed: boolean
          quiz_id: string
          score: number
          user_id: string
        }
        Insert: {
          answers?: Json
          attempted_at?: string
          id?: string
          max_score?: number
          passed?: boolean
          quiz_id: string
          score?: number
          user_id: string
        }
        Update: {
          answers?: Json
          attempted_at?: string
          id?: string
          max_score?: number
          passed?: boolean
          quiz_id?: string
          score?: number
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "training_quiz_attempts_quiz_id_fkey"
            columns: ["quiz_id"]
            isOneToOne: false
            referencedRelation: "training_quizzes"
            referencedColumns: ["id"]
          },
        ]
      }
      training_quiz_questions: {
        Row: {
          correct_answer: string
          created_at: string
          id: string
          options: Json
          points: number
          question: string
          question_type: string
          quiz_id: string
          sort_order: number
        }
        Insert: {
          correct_answer: string
          created_at?: string
          id?: string
          options?: Json
          points?: number
          question: string
          question_type?: string
          quiz_id: string
          sort_order?: number
        }
        Update: {
          correct_answer?: string
          created_at?: string
          id?: string
          options?: Json
          points?: number
          question?: string
          question_type?: string
          quiz_id?: string
          sort_order?: number
        }
        Relationships: [
          {
            foreignKeyName: "training_quiz_questions_quiz_id_fkey"
            columns: ["quiz_id"]
            isOneToOne: false
            referencedRelation: "training_quizzes"
            referencedColumns: ["id"]
          },
        ]
      }
      training_quizzes: {
        Row: {
          allow_retakes: boolean
          created_at: string
          id: string
          lesson_id: string
          pass_threshold: number
        }
        Insert: {
          allow_retakes?: boolean
          created_at?: string
          id?: string
          lesson_id: string
          pass_threshold?: number
        }
        Update: {
          allow_retakes?: boolean
          created_at?: string
          id?: string
          lesson_id?: string
          pass_threshold?: number
        }
        Relationships: [
          {
            foreignKeyName: "training_quizzes_lesson_id_fkey"
            columns: ["lesson_id"]
            isOneToOne: true
            referencedRelation: "training_lessons"
            referencedColumns: ["id"]
          },
        ]
      }
      user_permissions: {
        Row: {
          created_at: string
          granted: boolean
          granted_by: string | null
          id: string
          permission_key: string
          updated_at: string
          user_id: string
        }
        Insert: {
          created_at?: string
          granted?: boolean
          granted_by?: string | null
          id?: string
          permission_key: string
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          granted?: boolean
          granted_by?: string | null
          id?: string
          permission_key?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      user_roles: {
        Row: {
          id: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        Insert: {
          id?: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        Update: {
          id?: string
          role?: Database["public"]["Enums"]["app_role"]
          user_id?: string
        }
        Relationships: []
      }
      visit_qa_results: {
        Row: {
          created_at: string
          debris_severity: string | null
          dismissed_at: string | null
          dismissed_by: string | null
          dismissed_reason: string | null
          equipment_issues: Json | null
          error: string | null
          flags: Json | null
          id: string
          property_id: string | null
          model: string | null
          overall_score: number | null
          photo_count: number
          raw_response: Json | null
          status: string
          tech_coaching_notes: string | null
          test_strip_detected: boolean | null
          test_strip_readings: Json | null
          updated_at: string
          visible_debris: boolean | null
          visit_id: string
          water_clarity: string | null
        }
        Insert: {
          created_at?: string
          debris_severity?: string | null
          dismissed_at?: string | null
          dismissed_by?: string | null
          dismissed_reason?: string | null
          equipment_issues?: Json | null
          error?: string | null
          flags?: Json | null
          id?: string
          property_id?: string | null
          model?: string | null
          overall_score?: number | null
          photo_count?: number
          raw_response?: Json | null
          status?: string
          tech_coaching_notes?: string | null
          test_strip_detected?: boolean | null
          test_strip_readings?: Json | null
          updated_at?: string
          visible_debris?: boolean | null
          visit_id: string
          water_clarity?: string | null
        }
        Update: {
          created_at?: string
          debris_severity?: string | null
          dismissed_at?: string | null
          dismissed_by?: string | null
          dismissed_reason?: string | null
          equipment_issues?: Json | null
          error?: string | null
          flags?: Json | null
          id?: string
          property_id?: string | null
          model?: string | null
          overall_score?: number | null
          photo_count?: number
          raw_response?: Json | null
          status?: string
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
            foreignKeyName: "visit_qa_results_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "visit_qa_results_visit_id_fkey"
            columns: ["visit_id"]
            isOneToOne: true
            referencedRelation: "visits"
            referencedColumns: ["id"]
          },
        ]
      }
      visit_report_tokens: {
        Row: {
          created_at: string
          expires_at: string
          token: string
          visit_id: string
        }
        Insert: {
          created_at?: string
          expires_at?: string
          token: string
          visit_id: string
        }
        Update: {
          created_at?: string
          expires_at?: string
          token?: string
          visit_id?: string
        }
        Relationships: [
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
          completed_at: string | null
          created_at: string
          gps_verified: boolean | null
          id: string
          job_id: string | null
          property_id: string
          notes: string | null
          photo_url: string | null
          route_assignment_id: string | null
          route_order: number | null
          scheduled_date: string
          scheduled_time: string | null
          started_at: string | null
          status: Database["public"]["Enums"]["visit_status"]
          updated_at: string
          visit_type: Database["public"]["Enums"]["visit_type"]
        }
        Insert: {
          agent_id?: string | null
          completed_at?: string | null
          created_at?: string
          gps_verified?: boolean | null
          id?: string
          job_id?: string | null
          property_id: string
          notes?: string | null
          photo_url?: string | null
          route_assignment_id?: string | null
          route_order?: number | null
          scheduled_date: string
          scheduled_time?: string | null
          started_at?: string | null
          status?: Database["public"]["Enums"]["visit_status"]
          updated_at?: string
          visit_type?: Database["public"]["Enums"]["visit_type"]
        }
        Update: {
          agent_id?: string | null
          completed_at?: string | null
          created_at?: string
          gps_verified?: boolean | null
          id?: string
          job_id?: string | null
          property_id?: string
          notes?: string | null
          photo_url?: string | null
          route_assignment_id?: string | null
          route_order?: number | null
          scheduled_date?: string
          scheduled_time?: string | null
          started_at?: string | null
          status?: Database["public"]["Enums"]["visit_status"]
          updated_at?: string
          visit_type?: Database["public"]["Enums"]["visit_type"]
        }
        Relationships: [
          {
            foreignKeyName: "visits_job_id_fkey"
            columns: ["job_id"]
            isOneToOne: false
            referencedRelation: "jobs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "visits_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "visits_route_assignment_id_fkey"
            columns: ["route_assignment_id"]
            isOneToOne: false
            referencedRelation: "route_assignments"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      can_access_location: { Args: { _loc_id: string }; Returns: boolean }
      can_edit_training: { Args: { _user_id: string }; Returns: boolean }
      delete_email: {
        Args: { message_id: number; queue_name: string }
        Returns: boolean
      }
      email_queue_dispatch: { Args: never; Returns: undefined }
      enqueue_email: {
        Args: { payload: Json; queue_name: string }
        Returns: number
      }
      get_lead_last_contact: {
        Args: never
        Returns: {
          customer_id: string
          last_contacted_at: string
        }[]
      }
      get_own_agent_type: {
        Args: { _user_id: string }
        Returns: Database["public"]["Enums"]["agent_type"]
      }
      get_quiz_questions_for_learner: {
        Args: { _quiz_id: string }
        Returns: {
          id: string
          options: Json
          points: number
          question: string
          question_type: string
          quiz_id: string
          sort_order: number
        }[]
      }
      get_user_partner_company: { Args: { _user_id: string }; Returns: string }
      has_hr_access: { Args: { _user_id: string }; Returns: boolean }
      has_role: {
        Args: {
          _role: Database["public"]["Enums"]["app_role"]
          _user_id: string
        }
        Returns: boolean
      }
      materialize_route_visits: {
        Args: { days_ahead?: number }
        Returns: number
      }
      merge_customers: {
        Args: { dup_id: string; keeper_id: string }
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
      norm_phone: { Args: { p: string }; Returns: string }
      read_email_batch: {
        Args: { batch_size: number; queue_name: string; vt: number }
        Returns: {
          message: Json
          msg_id: number
          read_ct: number
        }[]
      }
      submit_quiz_attempt: {
        Args: { _answers: Json; _quiz_id: string }
        Returns: Json
      }
    }
    Enums: {
      agent_type:
        | "technician"
        | "repairman"
        | "sales"
        | "contractor"
        | "manager"
      app_role:
        | "admin"
        | "agent"
        | "manager"
        | "partner"
        | "hr"
        | "training_editor"
        | "office"
        | "reporter"
      custom_field_entity: "location" | "customer" | "visit"
      custom_field_type:
        | "text"
        | "long_text"
        | "number"
        | "decimal"
        | "currency"
        | "date"
        | "datetime"
        | "boolean"
        | "single_select"
        | "multi_select"
        | "user"
      customer_status: "lead" | "active" | "archived"
      job_priority: "low" | "normal" | "high" | "urgent"
      job_status:
        | "pending"
        | "scheduled"
        | "in_progress"
        | "completed"
        | "cancelled"
        | "on_hold"
      request_status:
        | "new"
        | "assessment_complete"
        | "overdue"
        | "unscheduled"
        | "converted"
        | "archived"
      visit_status:
        | "scheduled"
        | "in_progress"
        | "completed"
        | "skipped"
        | "cancelled"
      visit_type:
        | "weekly_maintenance"
        | "biweekly_maintenance"
        | "triweekly_maintenance"
        | "repair"
        | "service_call"
        | "sales_call"
        | "pool_startup"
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
      agent_type: ["technician", "repairman", "sales", "contractor", "manager"],
      app_role: [
        "admin",
        "agent",
        "manager",
        "partner",
        "hr",
        "training_editor",
        "office",
        "reporter",
      ],
      custom_field_entity: ["location", "customer", "visit"],
      custom_field_type: [
        "text",
        "long_text",
        "number",
        "decimal",
        "currency",
        "date",
        "datetime",
        "boolean",
        "single_select",
        "multi_select",
        "user",
      ],
      customer_status: ["lead", "active", "archived"],
      job_priority: ["low", "normal", "high", "urgent"],
      job_status: [
        "pending",
        "scheduled",
        "in_progress",
        "completed",
        "cancelled",
        "on_hold",
      ],
      request_status: [
        "new",
        "assessment_complete",
        "overdue",
        "unscheduled",
        "converted",
        "archived",
      ],
      visit_status: [
        "scheduled",
        "in_progress",
        "completed",
        "skipped",
        "cancelled",
      ],
      visit_type: [
        "weekly_maintenance",
        "biweekly_maintenance",
        "triweekly_maintenance",
        "repair",
        "service_call",
        "sales_call",
        "pool_startup",
      ],
    },
  },
} as const


-- Calls table
CREATE TABLE public.comm_calls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  openphone_id text UNIQUE NOT NULL,
  phone_number_id text,
  direction text NOT NULL,
  status text,
  duration_sec integer,
  participants text[] DEFAULT '{}',
  from_number text,
  to_numbers text[] DEFAULT '{}',
  user_id text,
  answered_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL,
  recording_url text,
  transcript jsonb,
  customer_id uuid REFERENCES public.customers(id) ON DELETE SET NULL,
  customer_phone_normalized text,
  raw jsonb,
  inserted_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_comm_calls_created_at ON public.comm_calls(created_at DESC);
CREATE INDEX idx_comm_calls_customer ON public.comm_calls(customer_id);
CREATE INDEX idx_comm_calls_phone ON public.comm_calls(customer_phone_normalized);
CREATE INDEX idx_comm_calls_direction_status ON public.comm_calls(direction, status);

-- Messages table
CREATE TABLE public.comm_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  openphone_id text UNIQUE NOT NULL,
  phone_number_id text,
  direction text NOT NULL,
  status text,
  body text,
  from_number text,
  to_numbers text[] DEFAULT '{}',
  user_id text,
  created_at timestamptz NOT NULL,
  customer_id uuid REFERENCES public.customers(id) ON DELETE SET NULL,
  customer_phone_normalized text,
  raw jsonb,
  inserted_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_comm_messages_created_at ON public.comm_messages(created_at DESC);
CREATE INDEX idx_comm_messages_customer ON public.comm_messages(customer_id);
CREATE INDEX idx_comm_messages_phone ON public.comm_messages(customer_phone_normalized);
CREATE INDEX idx_comm_messages_direction ON public.comm_messages(direction);

-- updated_at triggers
CREATE TRIGGER trg_comm_calls_updated BEFORE UPDATE ON public.comm_calls
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE TRIGGER trg_comm_messages_updated BEFORE UPDATE ON public.comm_messages
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Phone normalizer: returns last 10 digits
CREATE OR REPLACE FUNCTION public.norm_phone(p text)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN p IS NULL THEN NULL
    ELSE RIGHT(regexp_replace(p, '[^0-9]', '', 'g'), 10)
  END;
$$;

-- Auto-link customer trigger
CREATE OR REPLACE FUNCTION public.link_comm_to_customer()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_phone text;
  v_cust uuid;
  v_p text;
BEGIN
  IF TG_TABLE_NAME = 'comm_calls' THEN
    -- pick first participant that isn't one of "our" numbers (best effort: first participant)
    FOREACH v_p IN ARRAY COALESCE(NEW.participants, ARRAY[]::text[]) LOOP
      v_phone := public.norm_phone(v_p);
      IF v_phone IS NOT NULL AND length(v_phone) = 10 THEN EXIT; END IF;
    END LOOP;
  ELSE
    IF NEW.direction = 'incoming' THEN
      v_phone := public.norm_phone(NEW.from_number);
    ELSE
      v_phone := public.norm_phone(COALESCE(NEW.to_numbers[1], NEW.from_number));
    END IF;
  END IF;

  NEW.customer_phone_normalized := v_phone;

  IF v_phone IS NOT NULL AND length(v_phone) = 10 THEN
    SELECT id INTO v_cust FROM public.customers
      WHERE public.norm_phone(phone) = v_phone
      LIMIT 1;
    NEW.customer_id := v_cust;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_comm_calls_link
  BEFORE INSERT OR UPDATE OF participants, from_number, to_numbers
  ON public.comm_calls
  FOR EACH ROW EXECUTE FUNCTION public.link_comm_to_customer();

CREATE TRIGGER trg_comm_messages_link
  BEFORE INSERT OR UPDATE OF from_number, to_numbers, direction
  ON public.comm_messages
  FOR EACH ROW EXECUTE FUNCTION public.link_comm_to_customer();

-- RLS
ALTER TABLE public.comm_calls ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.comm_messages ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admins/managers view calls" ON public.comm_calls
  FOR SELECT TO authenticated
  USING (has_role(auth.uid(),'admin'::app_role) OR has_role(auth.uid(),'manager'::app_role));

CREATE POLICY "Admins/managers view messages" ON public.comm_messages
  FOR SELECT TO authenticated
  USING (has_role(auth.uid(),'admin'::app_role) OR has_role(auth.uid(),'manager'::app_role));

-- Service role bypasses RLS by default; no INSERT/UPDATE policies for authenticated needed.

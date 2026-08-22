ALTER TABLE public.employee_payments
  ADD COLUMN IF NOT EXISTS commissions numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS truck_bonus numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS gas_reimbursement numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS other_amount numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS reviews numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS contractor_pay numeric NOT NULL DEFAULT 0;

UPDATE public.employee_payments
SET contractor_pay = amount
WHERE commissions = 0 AND truck_bonus = 0 AND gas_reimbursement = 0
  AND other_amount = 0 AND reviews = 0 AND contractor_pay = 0;

CREATE OR REPLACE FUNCTION public.employee_payment_total()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.amount := COALESCE(NEW.commissions,0) + COALESCE(NEW.truck_bonus,0)
    + COALESCE(NEW.gas_reimbursement,0) + COALESCE(NEW.other_amount,0)
    + COALESCE(NEW.reviews,0) + COALESCE(NEW.contractor_pay,0);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_employee_payment_total ON public.employee_payments;
CREATE TRIGGER trg_employee_payment_total
BEFORE INSERT OR UPDATE ON public.employee_payments
FOR EACH ROW EXECUTE FUNCTION public.employee_payment_total();
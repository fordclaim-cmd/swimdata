-- Add reimbursed_to to expenses: records WHO the expense should be reimbursed
-- to when an admin marks it reimbursable on someone's behalf.
ALTER TABLE public.expenses
  ADD COLUMN IF NOT EXISTS reimbursed_to UUID REFERENCES auth.users(id) ON DELETE SET NULL;

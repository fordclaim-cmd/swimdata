
-- Add route_order to visits for ordering stops within a route
ALTER TABLE public.visits ADD COLUMN IF NOT EXISTS route_order integer DEFAULT 0;

-- Enable realtime for visits to track progress
ALTER PUBLICATION supabase_realtime ADD TABLE public.visits;

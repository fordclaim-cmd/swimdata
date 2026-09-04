-- The last "request"-named thing on the table itself.
--
-- work_orders.request_type is the same half-rename this whole change set exists
-- to avoid -- a column whose name contradicts its table is worse than either
-- name used consistently.
--
-- requested_date is deliberately NOT renamed: it means "the date the customer
-- asked for service", which reads correctly on a work order and is a natural
-- phrase rather than an entity name.
alter table public.work_orders rename column request_type to work_order_type;

comment on column public.work_orders.work_order_type is
  'Category of work requested, e.g. repair, green-to-clean, equipment install.';;

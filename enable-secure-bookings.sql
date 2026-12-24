-- Run after supabase-setup.sql. The public website must use the Edge Function.
revoke all on function public.create_zova_booking(jsonb) from public, anon, authenticated;
grant execute on function public.create_zova_booking(jsonb) to service_role;

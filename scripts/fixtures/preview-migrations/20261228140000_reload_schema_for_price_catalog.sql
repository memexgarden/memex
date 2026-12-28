-- PostgREST knows only the functions that it read at its last schema load.
-- The price list release added functions without a reload, so PostgREST
-- answers "Could not find the function public.memex_price_catalog".
notify pgrst, 'reload schema';

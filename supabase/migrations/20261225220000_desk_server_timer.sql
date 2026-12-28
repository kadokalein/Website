-- Runs the server desk every 5 minutes while it is switched on, and tells the owner's phone if it
-- has not finished a check for 20 minutes (at most every 6 hours).
create function public.desk_server_tick() returns void
language plpgsql security definer set search_path = '' as $$
declare d public.desk_server;
begin
  for d in select * from public.desk_server where enabled loop
    perform net.http_post(
      url := 'https://mbxuttajnjgjakuzcton.supabase.co/functions/v1/desk-server',
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-desk-token',
        (select decrypted_secret from vault.decrypted_secrets where name = 'desk_server_token')),
      body := '{}'::jsonb, timeout_milliseconds := 10000);
    if d.last_ok_at < now() - interval '20 minutes' and coalesce(d.late_alert_at, '-infinity') < now() - interval '6 hours'
       and (d.notify #>> '{ntfy,enabled}') = 'true' and (d.notify #>> '{ntfy,alertTopic}') is not null then
      perform net.http_post(url := 'https://ntfy.sh/', headers := '{"Content-Type":"application/json"}'::jsonb,
        body := jsonb_build_object('topic', d.notify #>> '{ntfy,alertTopic}', 'title', 'The trading server has stopped checking',
          'message', 'No finished check for 20 minutes. Open the Live page to see why, and check your Coinbase positions if live trading is on.', 'priority', 5));
      update public.desk_server set late_alert_at = now() where user_id = d.user_id;
    end if;
  end loop;
end $$;
revoke all on function public.desk_server_tick() from public, anon, authenticated;
select cron.schedule('desk-server', '*/5 * * * *', 'select public.desk_server_tick()');
select cron.schedule('desk-server-tidy', '17 4 * * *', $$delete from cron.job_run_details where end_time < now() - interval '3 days'$$);

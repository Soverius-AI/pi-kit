-- Custom SQL migration file, put your code below! --
  create function remote_delete_account(target_subject text, confirmed_teams uuid[], identity_pending boolean)
    returns jsonb
    language plpgsql
    security definer
    set search_path = pg_catalog, public, pg_temp
    as $account_delete$
    declare
      marker constant text := 'deleted-account';
      account_email text;
      owned uuid[];
      departed uuid[];
      hosts uuid[] := array[]::uuid[];
      removed uuid[];
      team record;
    begin
      perform pg_advisory_xact_lock(hashtextextended(target_subject, 868390924));
      select email into account_email from public.remote_cloud_account where subject=target_subject for update;
      if not found then return jsonb_build_object('outcome', 'missing'); end if;

      perform 1 from public.remote_team t
        where t.id in (select team_id from public.remote_team_member where subject=target_subject)
        order by t.id for update;
      select coalesce(array_agg(team_id order by team_id), array[]::uuid[]) into owned
        from public.remote_team_member where subject=target_subject and role='owner';
      if owned is distinct from (
        select coalesce(array_agg(distinct confirmed order by confirmed), array[]::uuid[])
          from unnest(confirmed_teams) as confirmed
      ) then return jsonb_build_object('outcome', 'changed'); end if;

      for team in select t.id, t.name from public.remote_team t where t.id = any(owned) order by t.id loop
        removed := public.remote_delete_team(team.id, target_subject, team.name);
        if removed is null then raise exception 'team % could not be deleted with its owner', team.id; end if;
        hosts := hosts || removed;
      end loop;

      select coalesce(array_agg(team_id order by team_id), array[]::uuid[]) into departed
        from public.remote_team_member where subject=target_subject;
      delete from public.remote_team_member where subject=target_subject;
      delete from public.remote_team_invitation where email=account_email or accepted_subject=target_subject;
      update public.remote_team_invitation set inviter=marker where inviter=target_subject;
      update public.remote_team_audit set actor=marker where actor=target_subject;
      update public.remote_team_audit set target=marker where target=target_subject;
      insert into public.remote_team_audit(team_id, actor, action, target)
        select left_team, marker, 'member.account-deleted', marker from unnest(departed) as left_team;
      update public.remote_usage_operation set actor=marker where actor=target_subject;
      update public.remote_runner_job set requester=marker where requester=target_subject;
      update public.remote_runner_job set approved_by=marker where approved_by=target_subject;
      update public.remote_team_deletion set actor=marker where actor=target_subject;
      delete from public.remote_browser_session where subject=target_subject;
      delete from public.remote_cloud_account where subject=target_subject;
      if identity_pending then
        insert into public.remote_account_deletion(subject) values (target_subject) on conflict do nothing;
      end if;
      return jsonb_build_object('outcome', 'deleted', 'hosts', to_jsonb(hosts), 'teams', to_jsonb(owned), 'left', to_jsonb(departed));
    end;
    $account_delete$;
--> statement-breakpoint
revoke all on function remote_delete_account(text, uuid[], boolean) from public;

-- Custom SQL migration file, put your code below! --
  create function remote_delete_team(target_team uuid, owner_subject text, confirmed_name text)
    returns uuid[]
    language plpgsql
    security definer
    set search_path = pg_catalog, public, pg_temp
    as $team_delete$
    declare
      hosts uuid[];
    begin
      perform 1 from public.remote_team where id=target_team and name=confirmed_name for update;
      if not found then return null; end if;
      if not exists (
        select 1 from public.remote_team_member where team_id=target_team and subject=owner_subject and role='owner'
      ) then return null; end if;

      select coalesce(array_agg(id), array[]::uuid[]) into hosts
        from public.remote_team_host where team_id=target_team;
      delete from public.remote_team where id=target_team;
      insert into public.remote_team_deletion(team_id, actor) values (target_team, owner_subject);
      return hosts;
    end;
    $team_delete$;
--> statement-breakpoint
revoke all on function remote_delete_team(uuid, text, text) from public;

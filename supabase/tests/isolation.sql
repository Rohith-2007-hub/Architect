-- Can one signed-in person reach another person's data? Run in the Supabase SQL editor.
-- It always finishes with an error on purpose: that carries the results out AND undoes
-- every row it made, so nothing is left behind.
do $$
declare
  a uuid := gen_random_uuid(); b uuid := gen_random_uuid();
  pa uuid; pb uuid; n int; r text := ''; bad int := 0;
  tbl text;
begin
  insert into auth.users (id, aud, role, email, raw_user_meta_data) values
    (a, 'authenticated', 'authenticated', 'user-a@example.test', '{"full_name":"User A"}'),
    (b, 'authenticated', 'authenticated', 'user-b@example.test', '{"full_name":"User B"}');

  -- User B makes a project with a plan, a model, an asset and a file.
  perform set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated')::text, true);
  set local role authenticated;
  insert into public.projects (project_name) values ('B private house') returning id into pb;
  perform public.save_floor_plan(pb, '{"x":1}', '{"plot_width_ft":30,"plot_length_ft":50,"plot_unit":"ft","facing_direction":"east","floors":"G","bhk":2}');
  insert into public.generated_models (project_id, model_hash) values (pb, 'aaaaaaaaaaaaaaaaaaaaaaaa');
  insert into public.project_assets (project_id, asset_type, asset_path, mime_type, size_bytes) values (pb, 'plan_image', b || '/' || pb || '/plan.jpg', 'image/jpeg', 10);
  insert into storage.objects (bucket_id, name) values ('project-files', b || '/' || pb || '/plan.jpg');
  select count(*) into n from public.projects; r := r || format(E'\nB sees own project: %s (want 1)', n); bad := bad + (n <> 1)::int;
  select latest_version into n from public.projects where id = pb; r := r || format(E'\nB saved plan version: %s (want 1)', n); bad := bad + (n <> 1)::int;

  -- User A tries everything, knowing B's exact ids.
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  insert into public.projects (project_name) values ('A house') returning id into pa;
  foreach tbl in array array['projects', 'floor_plans', 'generated_models', 'project_assets', 'profiles'] loop
    execute format('select count(*) from public.%I where %I = $1', tbl, case tbl when 'profiles' then 'id' else 'user_id' end) into n using b;
    r := r || format(E'\nA reads B %s: %s (want 0)', tbl, n); bad := bad + (n <> 0)::int;
  end loop;
  select count(*) into n from storage.objects where name like b || '/%'; r := r || format(E'\nA reads B files: %s (want 0)', n); bad := bad + (n <> 0)::int;
  update public.projects set project_name = 'hacked' where id = pb; get diagnostics n = row_count; r := r || format(E'\nA renames B project: %s (want 0)', n); bad := bad + n;
  delete from public.projects where id = pb; get diagnostics n = row_count; r := r || format(E'\nA deletes B project: %s (want 0)', n); bad := bad + n;
  update public.floor_plans set selected_option = 3 where project_id = pb; get diagnostics n = row_count; r := r || format(E'\nA edits B plan: %s (want 0)', n); bad := bad + n;
  delete from public.generated_models where project_id = pb; get diagnostics n = row_count; r := r || format(E'\nA deletes B model: %s (want 0)', n); bad := bad + n;
  begin perform public.save_floor_plan(pb, '{"x":2}', '{}'); r := r || E'\nA saves into B project: ALLOWED (BAD)'; bad := bad + 1;
  exception when others then r := r || E'\nA saves into B project: refused'; end;
  begin insert into public.floor_plans (project_id, version, plan_data) values (pb, 9, '{}'); r := r || E'\nA adds plan to B project: ALLOWED (BAD)'; bad := bad + 1;
  exception when others then r := r || E'\nA adds plan to B project: refused'; end;
  begin insert into public.projects (project_name, user_id) values ('forged', b); r := r || E'\nA forges owner id: ALLOWED (BAD)'; bad := bad + 1;
  exception when others then r := r || E'\nA forges owner id: refused'; end;
  begin update public.projects set user_id = b where id = pa; r := r || E'\nA gives project away: ALLOWED (BAD)'; bad := bad + 1;
  exception when others then r := r || E'\nA gives project away: refused'; end;
  begin update public.profiles set email = 'x@example.test' where id = a; r := r || E'\nA rewrites profile email: ALLOWED (BAD)'; bad := bad + 1;
  exception when others then r := r || E'\nA rewrites profile email: refused'; end;
  begin insert into storage.objects (bucket_id, name) values ('project-files', b || '/' || pb || '/evil.jpg'); r := r || E'\nA uploads into B folder: ALLOWED (BAD)'; bad := bad + 1;
  exception when others then r := r || E'\nA uploads into B folder: refused'; end;
  begin insert into storage.objects (bucket_id, name) values ('project-files', a || '/' || pb || '/evil.jpg'); r := r || E'\nA uploads under B project id: ALLOWED (BAD)'; bad := bad + 1;
  exception when others then r := r || E'\nA uploads under B project id: refused'; end;
  insert into storage.objects (bucket_id, name) values ('project-files', a || '/' || pa || '/plan.jpg'), ('avatars', a || '/me.jpg');
  r := r || E'\nA uploads own files: ok';

  -- A visitor who is not signed in.
  reset role; perform set_config('request.jwt.claims', '{"role":"anon"}', true); set local role anon;
  foreach tbl in array array['projects', 'floor_plans', 'generated_models', 'project_assets', 'profiles'] loop
    begin execute format('select count(*) from public.%I', tbl) into n; r := r || format(E'\nVisitor reads %s: ALLOWED (BAD)', tbl); bad := bad + 1;
    exception when insufficient_privilege then r := r || format(E'\nVisitor reads %s: refused', tbl); end;
  end loop;
  select count(*) into n from storage.objects; r := r || format(E'\nVisitor reads files: %s (want 0)', n); bad := bad + (n <> 0)::int;

  reset role;
  select count(*) into n from public.profiles where id in (a, b) and full_name like 'User _'; r := r || format(E'\nProfiles made on sign-up: %s (want 2)', n); bad := bad + (n <> 2)::int;
  delete from auth.users where id = b;
  select count(*) into n from public.floor_plans where user_id = b; r := r || format(E'\nB data left after account deletion: %s (want 0)', n); bad := bad + n;

  raise exception E'ISOLATION TEST %: % problem(s). Everything undone.%', case when bad = 0 then 'PASSED' else 'FAILED' end, bad, r;
end $$;

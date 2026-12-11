-- =====================================================================
-- Browsing accounts: profiles, friends and picture storage.
--
-- Run it once:  Supabase dashboard -> SQL Editor -> New query -> paste ALL of
-- this file -> Run.  It is safe to run again later.
--
-- Security model: every table has Row Level Security switched on, so the public
-- key inside the app can only do what the rules below allow.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Profiles (one row per account, created automatically at sign-up)
-- ---------------------------------------------------------------------
create table if not exists public.profiles (
  id            uuid primary key references auth.users (id) on delete cascade,
  username      text not null unique check (username ~ '^[a-z0-9_]{3,20}$'),
  display_name  text check (char_length(display_name) <= 40),
  bio           text check (char_length(bio) <= 300),
  avatar_path   text check (avatar_path is null or avatar_path ~ '^[0-9a-f-]{36}/[A-Za-z0-9._-]{1,80}$'),
  banner_path   text check (banner_path is null or banner_path ~ '^[0-9a-f-]{36}/[A-Za-z0-9._-]{1,80}$'),
  accent        text check (accent is null or accent ~ '^#[0-9a-fA-F]{6}$'),
  favourites    jsonb not null default '[]'::jsonb
                check (jsonb_typeof(favourites) = 'array' and jsonb_array_length(favourites) <= 12),
  stickers      jsonb not null default '[]'::jsonb
                check (jsonb_typeof(stickers) = 'array' and jsonb_array_length(stickers) <= 12),
  visibility    text not null default 'friends' check (visibility in ('public', 'friends', 'private')),
  discoverable  boolean not null default true,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

alter table public.profiles enable row level security;

-- ---------------------------------------------------------------------
-- 2. Friendships (a request is "pending" until the other person accepts)
-- ---------------------------------------------------------------------
create table if not exists public.friendships (
  id          bigint generated always as identity primary key,
  requester   uuid not null references public.profiles (id) on delete cascade,
  addressee   uuid not null references public.profiles (id) on delete cascade,
  status      text not null default 'pending' check (status in ('pending', 'accepted')),
  created_at  timestamptz not null default now(),
  check (requester <> addressee)
);

-- only one row per pair of people, whichever way round the request went
create unique index if not exists friendships_pair
  on public.friendships (least(requester, addressee), greatest(requester, addressee));
create index if not exists friendships_addressee on public.friendships (addressee);

alter table public.friendships enable row level security;

-- ---------------------------------------------------------------------
-- 3. Reserved for syncing bookmarks / settings / tabs (used in a later version)
-- ---------------------------------------------------------------------
create table if not exists public.sync_data (
  user_id     uuid not null references auth.users (id) on delete cascade,
  kind        text not null check (kind in ('bookmarks', 'settings', 'tabs')),
  data        jsonb not null,
  updated_at  timestamptz not null default now(),
  primary key (user_id, kind)
);
alter table public.sync_data enable row level security;

-- ---------------------------------------------------------------------
-- 4. Helper functions
-- ---------------------------------------------------------------------
create or replace function public.touch_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

drop trigger if exists profiles_touch on public.profiles;
create trigger profiles_touch before update on public.profiles
  for each row execute function public.touch_updated_at();

-- creates the profile row when someone signs up (the username comes from the sign-up form)
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, username, display_name)
  values (new.id,
          lower(new.raw_user_meta_data ->> 'username'),
          new.raw_user_meta_data ->> 'username');
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.are_friends(a uuid, b uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.friendships f
    where f.status = 'accepted'
      and ((f.requester = a and f.addressee = b) or (f.requester = b and f.addressee = a))
  );
$$;

create or replace function public.username_available(name text) returns boolean
language sql stable security definer set search_path = public as $$
  select not exists (select 1 from public.profiles where username = lower(name));
$$;

-- search by username (only shows people who allow it, plus people you already have a link with)
create or replace function public.find_user(q text)
returns table (id uuid, username text, display_name text, avatar_path text, relation text)
language sql stable security definer set search_path = public as $$
  with s as (
    select replace(lower(regexp_replace(coalesce(q, ''), '[^A-Za-z0-9_]', '', 'g')), '_', '\_') as pat
  )
  select p.id, p.username, p.display_name, p.avatar_path,
         case when f.id is null then 'none'
              when f.status = 'accepted' then 'friend'
              when f.requester = auth.uid() then 'sent'
              else 'received' end
  from s, public.profiles p
  left join public.friendships f
    on (f.requester = auth.uid() and f.addressee = p.id)
    or (f.addressee = auth.uid() and f.requester = p.id)
  where auth.uid() is not null
    and char_length(s.pat) >= 2
    and p.id <> auth.uid()
    and (p.discoverable or f.id is not null)
    and p.username like s.pat || '%'
  order by (p.username = replace(s.pat, '\_', '_')) desc, p.username
  limit 10;
$$;

-- send a friend request by exact username (if they already asked you, this accepts it)
create or replace function public.send_friend_request(target text) returns text
language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  other uuid;
  f public.friendships%rowtype;
begin
  if me is null then raise exception 'Not signed in'; end if;
  select id into other from public.profiles where username = lower(target);
  if other is null then return 'not_found'; end if;
  if other = me then return 'self'; end if;

  select * into f from public.friendships
   where (requester = me and addressee = other) or (requester = other and addressee = me);
  if found then
    if f.status = 'accepted' then return 'already_friends'; end if;
    if f.requester = me then return 'already_sent'; end if;
    update public.friendships set status = 'accepted' where id = f.id;
    return 'accepted';
  end if;

  if (select count(*) from public.friendships where requester = me and status = 'pending') >= 50 then
    return 'too_many';
  end if;
  insert into public.friendships (requester, addressee) values (me, other);
  return 'sent';
end $$;

-- everyone you are connected to, with the basics needed to show them in a list
create or replace function public.my_friends()
returns table (id bigint, status text, direction text, user_id uuid, username text,
               display_name text, avatar_path text, since timestamptz)
language sql stable security definer set search_path = public as $$
  select f.id, f.status,
         case when f.requester = auth.uid() then 'out' else 'in' end,
         p.id, p.username, p.display_name, p.avatar_path, f.created_at
  from public.friendships f
  join public.profiles p
    on p.id = case when f.requester = auth.uid() then f.addressee else f.requester end
  where auth.uid() in (f.requester, f.addressee)
  order by f.created_at desc;
$$;

create or replace function public.pending_count() returns integer
language sql stable security definer set search_path = public as $$
  select count(*)::int from public.friendships where addressee = auth.uid() and status = 'pending';
$$;

create or replace function public.delete_my_account() returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  delete from auth.users where id = auth.uid();   -- profile, friendships and sync data go with it
end $$;

-- who may call which function
revoke execute on function public.handle_new_user() from public, anon, authenticated;
revoke execute on function public.are_friends(uuid, uuid) from public, anon;
revoke execute on function public.username_available(text) from public;
revoke execute on function public.find_user(text) from public, anon;
revoke execute on function public.send_friend_request(text) from public, anon;
revoke execute on function public.my_friends() from public, anon;
revoke execute on function public.pending_count() from public, anon;
revoke execute on function public.delete_my_account() from public, anon;
grant execute on function public.username_available(text) to anon, authenticated;
grant execute on function public.are_friends(uuid, uuid) to authenticated;
grant execute on function public.find_user(text) to authenticated;
grant execute on function public.send_friend_request(text) to authenticated;
grant execute on function public.my_friends() to authenticated;
grant execute on function public.pending_count() to authenticated;
grant execute on function public.delete_my_account() to authenticated;

-- ---------------------------------------------------------------------
-- 5. Table permissions and Row Level Security rules
-- ---------------------------------------------------------------------
revoke all on public.profiles    from anon, authenticated;
revoke all on public.friendships from anon, authenticated;
revoke all on public.sync_data   from anon, authenticated;

-- profiles: read what visibility allows; change only your own, and only these columns
grant select on public.profiles to authenticated;
grant update (display_name, bio, avatar_path, banner_path, accent, favourites, stickers, visibility, discoverable)
  on public.profiles to authenticated;

drop policy if exists "profiles readable" on public.profiles;
create policy "profiles readable" on public.profiles for select to authenticated
  using (
    id = auth.uid()
    or visibility = 'public'
    or (visibility = 'friends' and public.are_friends(auth.uid(), id))
  );

drop policy if exists "profiles update own" on public.profiles;
create policy "profiles update own" on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

-- friendships: see and remove your own; only the person who was asked can accept
grant select, delete on public.friendships to authenticated;
grant update (status) on public.friendships to authenticated;

drop policy if exists "friendships read own" on public.friendships;
create policy "friendships read own" on public.friendships for select to authenticated
  using (auth.uid() in (requester, addressee));

drop policy if exists "friendships delete own" on public.friendships;
create policy "friendships delete own" on public.friendships for delete to authenticated
  using (auth.uid() in (requester, addressee));

drop policy if exists "friendships accept" on public.friendships;
create policy "friendships accept" on public.friendships for update to authenticated
  using (addressee = auth.uid() and status = 'pending')
  with check (addressee = auth.uid() and status = 'accepted');

-- sync data: strictly your own rows
grant select, insert, update, delete on public.sync_data to authenticated;
drop policy if exists "sync own rows" on public.sync_data;
create policy "sync own rows" on public.sync_data for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- ---------------------------------------------------------------------
-- 6. Picture storage (profile pictures, banners and stickers)
--    Public bucket: files have random names, so only people who are shown a
--    profile get to know the address. Only png / jpeg / gif / webp, 6 MB max.
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('profiles', 'profiles', true, 6291456, array['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "profile files: add to own folder" on storage.objects;
create policy "profile files: add to own folder" on storage.objects for insert to authenticated
  with check (bucket_id = 'profiles' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "profile files: list own folder" on storage.objects;
create policy "profile files: list own folder" on storage.objects for select to authenticated
  using (bucket_id = 'profiles' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "profile files: delete from own folder" on storage.objects;
create policy "profile files: delete from own folder" on storage.objects for delete to authenticated
  using (bucket_id = 'profiles' and (storage.foldername(name))[1] = auth.uid()::text);

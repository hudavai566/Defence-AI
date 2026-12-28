-- ১. ইউজার প্রোফাইল ও ক্রেডিট টেবিল
create table if not exists profiles (
  id uuid references auth.users on delete cascade primary key,
  email text unique not null,
  credits integer not null default 20,
  referral_code text unique not null default substr(md5(random()::text || clock_timestamp()::text), 1, 8),
  referred_by text,
  referral_claimed boolean not null default false,
  created_at timestamp with time zone default now()
);

-- ২. চ্যাট সেশন টেবিল
create table if not exists chats (
  id uuid default gen_random_uuid() primary key,
  user_id uuid references auth.users on delete cascade not null,
  title text not null,
  created_at timestamp with time zone default now()
);

-- ৩. মেসেজ টেবিল (chat.js-এর সাথে ১০০% সামঞ্জস্যপূর্ণ)
create table if not exists messages (
  id bigint generated always as identity primary key,
  chat_id uuid references chats on delete cascade not null,
  role text not null check (role in ('user', 'assistant')),
  content text not null,
  created_at timestamp with time zone default now()
);

-- ৪. নতুন ইউজার সাইন-আপ করলে অটো প্রোফাইল ও ২০ ফ্রি ক্রেডিট
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email, credits)
  values (new.id, new.email, 20)
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

-- ৫. নিরাপদ ক্রেডিট খরচ ফাংশন (race-safe)
create or replace function public.spend_credit(uid uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  new_bal integer;
begin
  update public.profiles
  set credits = credits - 1
  where id = uid and credits > 0
  returning credits into new_bal;
  return new_bal; -- ক্রেডিট ০ হলে null ফেরত দেবে
end;
$$;

-- ৬. API ব্যর্থ হলে ক্রেডিট রিফান্ড ফাংশন
create or replace function public.refund_credit(uid uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.profiles
  set credits = credits + 1
  where id = uid;
end;
$$;

-- ৭. Invite Bonus ক্লেইম ফাংশন (উভয়কে +10 ক্রেডিট, একবারই)
create or replace function public.apply_referral(uid uuid, ref_code text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  me profiles%rowtype;
  referrer profiles%rowtype;
begin
  select * into me from public.profiles where id = uid;
  if me.id is null then
    return jsonb_build_object('ok', false, 'error', 'Profile not found');
  end if;
  if me.referral_claimed then
    return jsonb_build_object('ok', false, 'error', 'Referral already claimed');
  end if;

  select * into referrer from public.profiles where referral_code = trim(ref_code);
  if referrer.id is null or referrer.id = uid then
    return jsonb_build_object('ok', false, 'error', 'Invalid referral code');
  end if;

  update public.profiles
  set credits = credits + 10, referred_by = referrer.referral_code, referral_claimed = true
  where id = uid;

  update public.profiles
  set credits = credits + 10
  where id = referrer.id;

  return jsonb_build_object('ok', true, 'bonus', 10);
end;
$$;

-- ৮. Row Level Security
alter table profiles enable row level security;
alter table chats enable row level security;
alter table messages enable row level security;

drop policy if exists "Users can view own profile" on profiles;
create policy "Users can view own profile" on profiles
  for select using (auth.uid() = id);

drop policy if exists "Users can manage own chats" on chats;
create policy "Users can manage own chats" on chats
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "Users can view own messages" on messages;
create policy "Users can view own messages" on messages
  for select using (
    exists (
      select 1 from chats
      where chats.id = messages.chat_id and chats.user_id = auth.uid()
    )
  );

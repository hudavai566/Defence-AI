-- ইউজার প্রোফাইল ও ক্রেডিট টেবিল
create table if not exists profiles (
  id uuid references auth.users on delete cascade primary key,
  email text unique not null,
  credits integer default 20,
  referral_code text unique default substr(md5(random()::text), 1, 8),
  referred_by text,
  created_at timestamp with time zone default now()
);

-- চ্যাট হিস্ট্রি টেবিল
create table if not exists messages (
  id bigint generated always as identity primary key,
  user_id uuid references auth.users on delete cascade not null,
  role text not null,
  model text not null,
  content text not null,
  created_at timestamp with time zone default now()
);

-- নতুন ইউজার সাইন-আপ করলে অটো প্রোফাইল ও ২০ ফ্রি ক্রেডিট
create or replace function public.handle_new_user()
returns trigger as $$
begin
  insert into public.profiles (id, email, credits)
  values (new.id, new.email, 20);
  return new;
end;
$$ language plpgsql security definer;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

-- Row Level Security (যাতে একজন ইউজার অন্যজনের ডেটা দেখতে না পারে)
alter table profiles enable row level security;
alter table messages enable row level security;

create policy "Users can view own profile" on profiles
  for select using (auth.uid() = id);

create policy "Users can view own messages" on messages
  for select using (auth.uid() = user_id);

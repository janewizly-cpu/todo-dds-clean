create extension if not exists pgcrypto;

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = timezone('utc', now());
  return new;
end;
$$;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null unique,
  name text not null,
  role text not null check (role in ('admin', 'employee', 'viewer')) default 'viewer',
  is_active boolean not null default true,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

create table if not exists public.business_directions (
  id text primary key,
  name text not null unique,
  is_active boolean not null default true,
  comment text not null default '',
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

create table if not exists public.accounts (
  id text primary key,
  name text not null unique,
  type text not null check (type in ('cash', 'bank', 'qr', 'other')),
  linked_direction_id text references public.business_directions(id) on delete set null,
  opening_balance numeric(14,2) not null default 0,
  is_active boolean not null default true,
  comment text not null default '',
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

create table if not exists public.categories (
  id text primary key,
  name text not null unique,
  type text not null check (type in ('income', 'expense', 'universal')),
  group_name text not null default 'Прочее',
  is_active boolean not null default true,
  comment text not null default '',
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

create table if not exists public.counterparties (
  id text primary key,
  name text not null unique,
  type text not null check (type in ('client', 'supplier', 'contractor', 'employee', 'other')),
  is_active boolean not null default true,
  comment text not null default '',
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

create table if not exists public.operations (
  id text primary key,
  operation_date date not null,
  created_at timestamptz not null default timezone('utc', now()),
  type text not null check (type in ('income', 'expense', 'transfer', 'refund', 'debt_in', 'debt_out', 'partial_payment', 'planned_payment')),
  direction_id text not null references public.business_directions(id) on delete restrict,
  account_id text not null references public.accounts(id) on delete restrict,
  to_account_id text references public.accounts(id) on delete set null,
  category_id text references public.categories(id) on delete set null,
  counterparty_id text references public.counterparties(id) on delete set null,
  amount numeric(14,2) not null check (amount >= 0),
  comment text not null default '',
  responsible_name text not null default '',
  status text not null check (status in ('posted', 'draft', 'cancelled')) default 'posted',
  is_system_linked boolean not null default false,
  related_operation_id text references public.operations(id) on delete set null,
  linked_debt_id text,
  updated_at timestamptz not null default timezone('utc', now())
);

create table if not exists public.debts (
  id text primary key,
  type text not null check (type in ('owed_to_us', 'we_owe')),
  direction_id text not null references public.business_directions(id) on delete restrict,
  counterparty_id text not null references public.counterparties(id) on delete restrict,
  total_amount numeric(14,2) not null check (total_amount >= 0),
  remaining_amount numeric(14,2) not null check (remaining_amount >= 0),
  issue_date date not null,
  due_date date,
  comment text not null default '',
  status text not null check (status in ('open', 'partial', 'closed')) default 'open',
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

alter table public.operations
  add constraint operations_linked_debt_fkey
  foreign key (linked_debt_id)
  references public.debts(id)
  on delete set null;

create table if not exists public.planned_payments (
  id text primary key,
  planned_date date not null,
  direction_id text not null references public.business_directions(id) on delete restrict,
  account_id text references public.accounts(id) on delete set null,
  category_id text references public.categories(id) on delete set null,
  counterparty_id text references public.counterparties(id) on delete set null,
  recurring_expense_id text,
  amount numeric(14,2) not null check (amount >= 0),
  comment text not null default '',
  status text not null check (status in ('planned', 'executed', 'cancelled')) default 'planned',
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

create table if not exists public.recurring_expenses (
  id text primary key,
  name text not null,
  direction_id text not null references public.business_directions(id) on delete restrict,
  account_id text references public.accounts(id) on delete set null,
  category_id text references public.categories(id) on delete set null,
  counterparty_id text references public.counterparties(id) on delete set null,
  amount numeric(14,2) not null check (amount >= 0),
  frequency text not null check (frequency in ('weekly', 'monthly', 'quarterly')),
  start_date date not null,
  next_due_date date not null,
  comment text not null default '',
  is_active boolean not null default true,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

alter table public.planned_payments
  add constraint planned_payments_recurring_expense_fkey
  foreign key (recurring_expense_id)
  references public.recurring_expenses(id)
  on delete set null;

create trigger set_profiles_updated_at before update on public.profiles for each row execute procedure public.set_updated_at();
create trigger set_directions_updated_at before update on public.business_directions for each row execute procedure public.set_updated_at();
create trigger set_accounts_updated_at before update on public.accounts for each row execute procedure public.set_updated_at();
create trigger set_categories_updated_at before update on public.categories for each row execute procedure public.set_updated_at();
create trigger set_counterparties_updated_at before update on public.counterparties for each row execute procedure public.set_updated_at();
create trigger set_operations_updated_at before update on public.operations for each row execute procedure public.set_updated_at();
create trigger set_debts_updated_at before update on public.debts for each row execute procedure public.set_updated_at();
create trigger set_plans_updated_at before update on public.planned_payments for each row execute procedure public.set_updated_at();
create trigger set_recurring_expenses_updated_at before update on public.recurring_expenses for each row execute procedure public.set_updated_at();

insert into public.business_directions (id, name, is_active, comment)
values
  ('retail', 'Розница', true, ''),
  ('online', 'Интернет-магазин', true, ''),
  ('studio', 'Студия печати', true, '')
on conflict (id) do nothing;

insert into public.categories (id, name, type, group_name, is_active, comment)
values
  ('sales-retail', 'Продажи / розница', 'income', 'Продажи', true, ''),
  ('sales-online', 'Продажи / интернет', 'income', 'Продажи', true, ''),
  ('sales-studio', 'Продажи / студия печати', 'income', 'Продажи', true, ''),
  ('debt-return', 'Возврат долга', 'income', 'Долги', true, ''),
  ('goods', 'Закупка товара', 'expense', 'Склад', true, ''),
  ('rent', 'Аренда', 'expense', 'Постоянные расходы', true, ''),
  ('salary', 'Зарплата', 'expense', 'Команда', true, ''),
  ('taxes', 'Налоги', 'expense', 'Обязательства', true, ''),
  ('ads', 'Реклама', 'expense', 'Маркетинг', true, ''),
  ('delivery', 'Доставка', 'expense', 'Операционные', true, ''),
  ('refund', 'Возврат клиенту', 'expense', 'Возвраты', true, '')
on conflict (id) do nothing;

create or replace function public.app_role()
returns text
language sql
stable
as $$
  select coalesce((select role from public.profiles where id = auth.uid()), 'viewer');
$$;

alter table public.profiles enable row level security;
alter table public.business_directions enable row level security;
alter table public.accounts enable row level security;
alter table public.categories enable row level security;
alter table public.counterparties enable row level security;
alter table public.operations enable row level security;
alter table public.debts enable row level security;
alter table public.planned_payments enable row level security;
alter table public.recurring_expenses enable row level security;

create policy "profiles_select_authenticated" on public.profiles for select to authenticated using (true);
create policy "profiles_admin_manage" on public.profiles for all to authenticated using (public.app_role() = 'admin') with check (public.app_role() = 'admin');

create policy "directions_select" on public.business_directions for select to authenticated using (true);
create policy "accounts_select" on public.accounts for select to authenticated using (true);
create policy "categories_select" on public.categories for select to authenticated using (true);
create policy "counterparties_select" on public.counterparties for select to authenticated using (true);
create policy "operations_select" on public.operations for select to authenticated using (true);
create policy "debts_select" on public.debts for select to authenticated using (true);
create policy "plans_select" on public.planned_payments for select to authenticated using (true);
create policy "recurring_expenses_select" on public.recurring_expenses for select to authenticated using (true);

create policy "directions_write_admin" on public.business_directions for all to authenticated using (public.app_role() = 'admin') with check (public.app_role() = 'admin');
create policy "accounts_write_admin" on public.accounts for all to authenticated using (public.app_role() = 'admin') with check (public.app_role() = 'admin');
create policy "categories_write_admin" on public.categories for all to authenticated using (public.app_role() = 'admin') with check (public.app_role() = 'admin');
create policy "counterparties_write_admin" on public.counterparties for all to authenticated using (public.app_role() = 'admin') with check (public.app_role() = 'admin');

create policy "operations_insert_admin_employee" on public.operations for insert to authenticated with check (public.app_role() in ('admin', 'employee'));
create policy "operations_update_admin_employee" on public.operations for update to authenticated using (public.app_role() in ('admin', 'employee')) with check (public.app_role() in ('admin', 'employee'));
create policy "operations_delete_admin" on public.operations for delete to authenticated using (public.app_role() = 'admin');

create policy "debts_insert_admin_employee" on public.debts for insert to authenticated with check (public.app_role() in ('admin', 'employee'));
create policy "debts_update_admin_employee" on public.debts for update to authenticated using (public.app_role() in ('admin', 'employee')) with check (public.app_role() in ('admin', 'employee'));
create policy "debts_delete_admin" on public.debts for delete to authenticated using (public.app_role() = 'admin');

create policy "plans_insert_admin_employee" on public.planned_payments for insert to authenticated with check (public.app_role() in ('admin', 'employee'));
create policy "plans_update_admin_employee" on public.planned_payments for update to authenticated using (public.app_role() in ('admin', 'employee')) with check (public.app_role() in ('admin', 'employee'));
create policy "plans_delete_admin" on public.planned_payments for delete to authenticated using (public.app_role() = 'admin');

create policy "recurring_expenses_insert_admin_employee" on public.recurring_expenses for insert to authenticated with check (public.app_role() in ('admin', 'employee'));
create policy "recurring_expenses_update_admin_employee" on public.recurring_expenses for update to authenticated using (public.app_role() in ('admin', 'employee')) with check (public.app_role() in ('admin', 'employee'));
create policy "recurring_expenses_delete_admin" on public.recurring_expenses for delete to authenticated using (public.app_role() = 'admin');

comment on table public.profiles is 'Профили пользователей приложения и их роли';
comment on table public.operations is 'Журнал фактических денежных операций';
comment on table public.debts is 'Долги нам и наши долги';
comment on table public.planned_payments is 'Плановые платежи, не влияющие на текущий остаток';
comment on table public.recurring_expenses is 'Шаблоны регулярных расходов для быстрого формирования плановых платежей';

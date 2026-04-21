import { useEffect, useMemo, useRef, useState } from 'react';
import { hasEnv, supabase } from './supabase';

const tables = {
  directions: 'business_directions',
  accounts: 'accounts',
  categories: 'categories',
  counterparties: 'counterparties',
  operations: 'operations',
  debts: 'debts',
  plannedPayments: 'planned_payments',
  recurringExpenses: 'recurring_expenses',
  profiles: 'profiles',
};

const EMPTY_DATA = {
  directions: [],
  accounts: [],
  categories: [],
  counterparties: [],
  operations: [],
  debts: [],
  plannedPayments: [],
  recurringExpenses: [],
  profiles: [],
};

const today = new Date().toISOString().slice(0, 10);
const monthStart = `${today.slice(0, 7)}-01`;

const rub = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB', maximumFractionDigits: 0 });

function formatMoney(value) {
  return rub.format(Number(value || 0));
}

function formatDate(value) {
  if (!value) return '—';
  return new Date(`${value}T00:00:00`).toLocaleDateString('ru-RU');
}

function id(prefix) {
  return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
}

function classNames(...items) {
  return items.filter(Boolean).join(' ');
}

async function fetchAll() {
  const [directions, accounts, categories, counterparties, operations, debts, plannedPayments, recurringExpenses] = await Promise.all([
    supabase.from(tables.directions).select('*').order('name'),
    supabase.from(tables.accounts).select('*').order('name'),
    supabase.from(tables.categories).select('*').order('name'),
    supabase.from(tables.counterparties).select('*').order('name'),
    supabase.from(tables.operations).select('*').order('operation_date', { ascending: false }).order('created_at', { ascending: false }),
    supabase.from(tables.debts).select('*').order('issue_date', { ascending: false }),
    supabase.from(tables.plannedPayments).select('*').order('planned_date'),
    supabase.from(tables.recurringExpenses).select('*').order('next_due_date'),
  ]);

  const checks = [directions, accounts, categories, counterparties, operations, debts, plannedPayments, recurringExpenses];
  const firstError = checks.find((r) => r.error)?.error;
  if (firstError) throw firstError;

  return {
    directions: directions.data || [],
    accounts: accounts.data || [],
    categories: categories.data || [],
    counterparties: counterparties.data || [],
    operations: operations.data || [],
    debts: debts.data || [],
    plannedPayments: plannedPayments.data || [],
    recurringExpenses: recurringExpenses.data || [],
  };
}

function computeAccountBalances(data) {
  const balances = new Map();
  data.accounts.forEach((acc) => balances.set(acc.id, Number(acc.opening_balance || 0)));

  data.operations
    .filter((op) => op.status === 'posted')
    .forEach((op) => {
      const current = balances.get(op.account_id) ?? 0;
      if (op.type === 'income' || (op.type === 'partial_payment' && linkedDebtType(data.debts, op) === 'owed_to_us')) {
        balances.set(op.account_id, current + Number(op.amount));
        return;
      }
      if (
        op.type === 'expense' ||
        op.type === 'refund' ||
        (op.type === 'partial_payment' && linkedDebtType(data.debts, op) === 'we_owe')
      ) {
        balances.set(op.account_id, current - Number(op.amount));
        return;
      }
      if (op.type === 'transfer') {
        balances.set(op.account_id, current - Number(op.amount));
        if (op.to_account_id) {
          balances.set(op.to_account_id, (balances.get(op.to_account_id) ?? 0) + Number(op.amount));
        }
      }
    });

  return balances;
}

function linkedDebtType(debts, operation) {
  return debts.find((item) => item.id === operation.linked_debt_id)?.type;
}

function riskMetrics(data) {
  const totalBalance = [...computeAccountBalances(data).values()].reduce((sum, value) => sum + value, 0);
  const horizons = [7, 14, 30];
  return horizons.map((days) => {
    const until = shiftDays(today, days);
    const planned = data.plannedPayments
      .filter((item) => item.status === 'planned' && item.planned_date <= until)
      .reduce((sum, item) => sum + Number(item.amount), 0);
    const openDebts = data.debts
      .filter((item) => item.type === 'we_owe' && item.status !== 'closed' && item.due_date && item.due_date <= until)
      .reduce((sum, item) => sum + Number(item.remaining_amount), 0);
    const recurring = data.recurringExpenses
      .filter((item) => item.is_active && item.next_due_date <= until)
      .reduce((sum, item) => sum + Number(item.amount), 0);

    return {
      days,
      balanceAfter: totalBalance - planned - openDebts - recurring,
      planned,
      openDebts,
      recurring,
    };
  });
}

function shiftDays(dateString, days) {
  const d = new Date(`${dateString}T00:00:00`);
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

function createPlannedFromRecurring(item) {
  return {
    id: id('plan'),
    planned_date: item.next_due_date,
    direction_id: item.direction_id,
    account_id: item.account_id || null,
    category_id: item.category_id || null,
    counterparty_id: item.counterparty_id || null,
    recurring_expense_id: item.id,
    amount: Number(item.amount),
    comment: item.comment || item.name,
    status: 'planned',
  };
}

function App() {
  const [session, setSession] = useState(null);
  const [profile, setProfile] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [tab, setTab] = useState('dashboard');
  const [data, setData] = useState(EMPTY_DATA);
  const [loginForm, setLoginForm] = useState({ email: '', password: '' });
  const [range, setRange] = useState({ from: monthStart, to: today });
  const authInitDoneRef = useRef(false);
  const lastHydratedUserRef = useRef(null);
  const sessionHandlerBusyRef = useRef(false);

  const [forms, setForms] = useState({
    direction: { name: '' },
    account: { name: '', type: 'cash', linked_direction_id: '', opening_balance: '', comment: '' },
    category: { name: '', type: 'expense', group_name: '', comment: '' },
    counterparty: { name: '', type: 'supplier', comment: '' },
    operation: {
      operation_date: today,
      type: 'expense',
      direction_id: '',
      account_id: '',
      to_account_id: '',
      category_id: '',
      counterparty_id: '',
      amount: '',
      comment: '',
      responsible_name: '',
      status: 'posted',
    },
    debt: {
      type: 'we_owe',
      direction_id: '',
      counterparty_id: '',
      total_amount: '',
      issue_date: today,
      due_date: '',
      comment: '',
    },
    plannedPayment: {
      planned_date: today,
      direction_id: '',
      account_id: '',
      category_id: '',
      counterparty_id: '',
      amount: '',
      comment: '',
    },
    recurringExpense: {
      name: '',
      direction_id: '',
      account_id: '',
      category_id: '',
      counterparty_id: '',
      amount: '',
      frequency: 'monthly',
      start_date: today,
      next_due_date: today,
      comment: '',
    },
    debtPayment: {},
  });

    useEffect(() => {
    if (!hasEnv) {
      setLoading(false);
      return;
    }

    let cancelled = false;

    const applySignedOut = () => {
      if (cancelled) return;
      setSession(null);
      setProfile(null);
      setData(EMPTY_DATA);
      lastHydratedUserRef.current = null;
      setLoading(false);
    };

    const applySignedIn = async (currentSession) => {
      if (cancelled || !currentSession?.user?.id) {
        applySignedOut();
        return;
      }

      const userId = currentSession.user.id;
      setSession(currentSession);

      if (lastHydratedUserRef.current === userId && authInitDoneRef.current) {
        setLoading(false);
        return;
      }

      if (sessionHandlerBusyRef.current) return;
      sessionHandlerBusyRef.current = true;

      try {
        await hydrate(userId);
        lastHydratedUserRef.current = userId;
        authInitDoneRef.current = true;
      } finally {
        sessionHandlerBusyRef.current = false;
      }
    };

    const { data: listener } = supabase.auth.onAuthStateChange((event, currentSession) => {
      if (cancelled) return;

      if (event === 'INITIAL_SESSION') {
        if (currentSession) {
          void applySignedIn(currentSession);
        } else {
          applySignedOut();
          authInitDoneRef.current = true;
        }
        return;
      }

      if (!authInitDoneRef.current) return;

      if (event === 'SIGNED_OUT') {
        applySignedOut();
        return;
      }

      if (
        event === 'SIGNED_IN' ||
        event === 'TOKEN_REFRESHED' ||
        event === 'USER_UPDATED'
      ) {
        void applySignedIn(currentSession);
      }
    });

    const failSafe = window.setTimeout(() => {
      if (!cancelled) {
        setLoading(false);
      }
    }, 8000);

    return () => {
      cancelled = true;
      window.clearTimeout(failSafe);
      listener.subscription.unsubscribe();
    };
  }, []);

  async function hydrate(userId) {
    setLoading(true);
    setError('');
    try {
      const [profileRes, payload] = await Promise.all([
        supabase.from(tables.profiles).select('*').eq('id', userId).single(),
        fetchAll(),
      ]);
      if (profileRes.error) throw profileRes.error;
      setProfile(profileRes.data);
      setData(payload);
      if (!forms.operation.direction_id && payload.directions[0]) {
        setForms((prev) => ({
          ...prev,
          operation: {
            ...prev.operation,
            direction_id: payload.directions[0].id,
            account_id: payload.accounts[0]?.id || '',
            category_id: payload.categories[0]?.id || '',
            counterparty_id: payload.counterparties[0]?.id || '',
          },
        }));
      }
    } catch (e) {
      setError(e.message || 'Не удалось загрузить данные');
    } finally {
      setLoading(false);
    }
  }

  const maps = useMemo(() => ({
    directions: new Map(data.directions.map((item) => [item.id, item])),
    accounts: new Map(data.accounts.map((item) => [item.id, item])),
    categories: new Map(data.categories.map((item) => [item.id, item])),
    counterparties: new Map(data.counterparties.map((item) => [item.id, item])),
  }), [data]);

  const dashboard = useMemo(() => {
    const balances = computeAccountBalances(data);
    const totalBalance = [...balances.values()].reduce((sum, value) => sum + value, 0);
    const periodOps = data.operations.filter(
      (item) => item.status === 'posted' && item.operation_date >= range.from && item.operation_date <= range.to,
    );
    const income = periodOps
      .filter((item) => item.type === 'income' || (item.type === 'partial_payment' && linkedDebtType(data.debts, item) === 'owed_to_us'))
      .reduce((sum, item) => sum + Number(item.amount), 0);
    const expense = periodOps
      .filter((item) => item.type === 'expense' || item.type === 'refund' || (item.type === 'partial_payment' && linkedDebtType(data.debts, item) === 'we_owe'))
      .reduce((sum, item) => sum + Number(item.amount), 0);

    return {
      balances,
      totalBalance,
      income,
      expense,
      net: income - expense,
      debtsToUs: data.debts.filter((item) => item.type === 'owed_to_us' && item.status !== 'closed').reduce((sum, item) => sum + Number(item.remaining_amount), 0),
      debtsWeOwe: data.debts.filter((item) => item.type === 'we_owe' && item.status !== 'closed').reduce((sum, item) => sum + Number(item.remaining_amount), 0),
      risk: riskMetrics(data),
    };
  }, [data, range]);

  const canEdit = profile?.role === 'admin' || profile?.role === 'employee';
  const canDelete = profile?.role === 'admin';

  async function login(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const { error: authError } = await supabase.auth.signInWithPassword(loginForm);
      if (authError) throw authError;
    } catch (e) {
      setError(e.message || 'Не удалось войти');
    } finally {
      setBusy(false);
    }
  }

  async function logOut() {
    await supabase.auth.signOut();
  }

  async function insert(tableKey, payload) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const { error: insertError } = await supabase.from(tables[tableKey]).insert(payload);
      if (insertError) throw insertError;
      const fresh = await fetchAll();
      setData(fresh);
      setNotice('Сохранено');
    } catch (e) {
      setError(e.message || 'Не удалось сохранить');
    } finally {
      setBusy(false);
    }
  }

  async function remove(tableKey, rowId) {
    if (!confirm('Удалить запись?')) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const { error: deleteError } = await supabase.from(tables[tableKey]).delete().eq('id', rowId);
      if (deleteError) throw deleteError;
      const fresh = await fetchAll();
      setData(fresh);
      setNotice('Удалено');
    } catch (e) {
      setError(e.message || 'Не удалось удалить');
    } finally {
      setBusy(false);
    }
  }

  async function addDirection(event) {
    event.preventDefault();
    if (!forms.direction.name.trim()) return;
    await insert('directions', { id: id('dir'), name: forms.direction.name.trim(), comment: '', is_active: true });
    setForms((prev) => ({ ...prev, direction: { name: '' } }));
  }

  async function addAccount(event) {
    event.preventDefault();
    if (!forms.account.name.trim()) return;
    await insert('accounts', {
      id: id('acc'),
      name: forms.account.name.trim(),
      type: forms.account.type,
      linked_direction_id: forms.account.linked_direction_id || null,
      opening_balance: Number(forms.account.opening_balance || 0),
      comment: forms.account.comment || '',
      is_active: true,
    });
    setForms((prev) => ({ ...prev, account: { name: '', type: 'cash', linked_direction_id: '', opening_balance: '', comment: '' } }));
  }

  async function addCategory(event) {
    event.preventDefault();
    if (!forms.category.name.trim()) return;
    await insert('categories', {
      id: id('cat'),
      name: forms.category.name.trim(),
      type: forms.category.type,
      group_name: forms.category.group_name || 'Прочее',
      comment: forms.category.comment || '',
      is_active: true,
    });
    setForms((prev) => ({ ...prev, category: { name: '', type: 'expense', group_name: '', comment: '' } }));
  }

  async function addCounterparty(event) {
    event.preventDefault();
    if (!forms.counterparty.name.trim()) return;
    await insert('counterparties', {
      id: id('cp'),
      name: forms.counterparty.name.trim(),
      type: forms.counterparty.type,
      comment: forms.counterparty.comment || '',
      is_active: true,
    });
    setForms((prev) => ({ ...prev, counterparty: { name: '', type: 'supplier', comment: '' } }));
  }

  async function addOperation(event) {
    event.preventDefault();
    if (!forms.operation.direction_id || !forms.operation.account_id || !forms.operation.amount) return;
    await insert('operations', {
      id: id('op'),
      operation_date: forms.operation.operation_date,
      type: forms.operation.type,
      direction_id: forms.operation.direction_id,
      account_id: forms.operation.account_id,
      to_account_id: forms.operation.type === 'transfer' ? forms.operation.to_account_id || null : null,
      category_id: forms.operation.type === 'transfer' ? null : forms.operation.category_id || null,
      counterparty_id: forms.operation.counterparty_id || null,
      amount: Number(forms.operation.amount),
      comment: forms.operation.comment || '',
      responsible_name: forms.operation.responsible_name || '',
      status: forms.operation.status,
      is_system_linked: false,
      related_operation_id: null,
      linked_debt_id: null,
    });
    setForms((prev) => ({
      ...prev,
      operation: {
        ...prev.operation,
        amount: '',
        comment: '',
        responsible_name: '',
        to_account_id: '',
      },
    }));
  }

  async function addDebt(event) {
    event.preventDefault();
    if (!forms.debt.direction_id || !forms.debt.counterparty_id || !forms.debt.total_amount) return;
    await insert('debts', {
      id: id('debt'),
      type: forms.debt.type,
      direction_id: forms.debt.direction_id,
      counterparty_id: forms.debt.counterparty_id,
      total_amount: Number(forms.debt.total_amount),
      remaining_amount: Number(forms.debt.total_amount),
      issue_date: forms.debt.issue_date,
      due_date: forms.debt.due_date || null,
      comment: forms.debt.comment || '',
      status: 'open',
    });
    setForms((prev) => ({
      ...prev,
      debt: { ...prev.debt, total_amount: '', comment: '' },
    }));
  }

  async function addPlannedPayment(event) {
    event.preventDefault();
    if (!forms.plannedPayment.direction_id || !forms.plannedPayment.amount) return;
    await insert('plannedPayments', {
      id: id('plan'),
      planned_date: forms.plannedPayment.planned_date,
      direction_id: forms.plannedPayment.direction_id,
      account_id: forms.plannedPayment.account_id || null,
      category_id: forms.plannedPayment.category_id || null,
      counterparty_id: forms.plannedPayment.counterparty_id || null,
      recurring_expense_id: null,
      amount: Number(forms.plannedPayment.amount),
      comment: forms.plannedPayment.comment || '',
      status: 'planned',
    });
    setForms((prev) => ({
      ...prev,
      plannedPayment: { ...prev.plannedPayment, amount: '', comment: '' },
    }));
  }

  async function addRecurringExpense(event) {
    event.preventDefault();
    if (!forms.recurringExpense.name.trim() || !forms.recurringExpense.direction_id || !forms.recurringExpense.amount) return;
    await insert('recurringExpenses', {
      id: id('rec'),
      name: forms.recurringExpense.name.trim(),
      direction_id: forms.recurringExpense.direction_id,
      account_id: forms.recurringExpense.account_id || null,
      category_id: forms.recurringExpense.category_id || null,
      counterparty_id: forms.recurringExpense.counterparty_id || null,
      amount: Number(forms.recurringExpense.amount),
      frequency: forms.recurringExpense.frequency,
      start_date: forms.recurringExpense.start_date,
      next_due_date: forms.recurringExpense.next_due_date,
      comment: forms.recurringExpense.comment || '',
      is_active: true,
    });
    setForms((prev) => ({
      ...prev,
      recurringExpense: { ...prev.recurringExpense, name: '', amount: '', comment: '' },
    }));
  }

  async function payDebt(debtId, amount) {
    const debt = data.debts.find((item) => item.id === debtId);
    if (!debt || !amount || Number(amount) <= 0) return;
    const remaining = Math.max(0, Number(debt.remaining_amount) - Number(amount));
    const status = remaining === 0 ? 'closed' : 'partial';
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const opPayload = {
        id: id('op'),
        operation_date: today,
        type: 'partial_payment',
        direction_id: debt.direction_id,
        account_id: forms.operation.account_id || data.accounts[0]?.id || null,
        to_account_id: null,
        category_id: null,
        counterparty_id: debt.counterparty_id,
        amount: Number(amount),
        comment: `Погашение долга ${debt.id}`,
        responsible_name: profile?.name || '',
        status: 'posted',
        is_system_linked: true,
        related_operation_id: null,
        linked_debt_id: debt.id,
      };
      if (!opPayload.account_id) throw new Error('Сначала создай хотя бы один счет');
      const { error: insertError } = await supabase.from(tables.operations).insert(opPayload);
      if (insertError) throw insertError;
      const { error: updateError } = await supabase
        .from(tables.debts)
        .update({ remaining_amount: remaining, status })
        .eq('id', debt.id);
      if (updateError) throw updateError;
      setForms((prev) => ({ ...prev, debtPayment: { ...prev.debtPayment, [debt.id]: '' } }));
      const fresh = await fetchAll();
      setData(fresh);
      setNotice('Оплата проведена');
    } catch (e) {
      setError(e.message || 'Не удалось провести оплату');
    } finally {
      setBusy(false);
    }
  }

  async function materializeRecurring(recurringId) {
    const recurring = data.recurringExpenses.find((item) => item.id === recurringId);
    if (!recurring) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const duplicate = data.plannedPayments.find(
        (item) => item.recurring_expense_id === recurring.id && item.planned_date === recurring.next_due_date && item.status === 'planned',
      );
      if (duplicate) throw new Error('На эту дату план уже создан');
      const payload = createPlannedFromRecurring(recurring);
      const { error: insertError } = await supabase.from(tables.plannedPayments).insert(payload);
      if (insertError) throw insertError;
      const nextDate = advanceRecurring(recurring.next_due_date, recurring.frequency);
      const { error: updateError } = await supabase.from(tables.recurringExpenses).update({ next_due_date: nextDate }).eq('id', recurring.id);
      if (updateError) throw updateError;
      const fresh = await fetchAll();
      setData(fresh);
      setNotice('Плановый платеж создан');
    } catch (e) {
      setError(e.message || 'Не удалось создать план');
    } finally {
      setBusy(false);
    }
  }

  function advanceRecurring(date, frequency) {
    const d = new Date(`${date}T00:00:00`);
    if (frequency === 'weekly') d.setDate(d.getDate() + 7);
    if (frequency === 'monthly') d.setMonth(d.getMonth() + 1);
    if (frequency === 'quarterly') d.setMonth(d.getMonth() + 3);
    return d.toISOString().slice(0, 10);
  }

  if (!hasEnv) {
    return (
      <div className="center-screen">
        <div className="card large-card">
          <span className="badge">TODO • Управленческий ДДС</span>
          <h1>Нужны переменные окружения</h1>
          <p>
            Создай файл <code>.env</code> и добавь туда <code>VITE_SUPABASE_URL</code> и <code>VITE_SUPABASE_ANON_KEY</code>.
          </p>
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="center-screen">
        <div className="card">Загрузка...</div>
      </div>
    );
  }

  if (!session) {
    return (
      <div className="split-screen">
        <div className="card hero">
          <span className="badge">TODO • Управленческий ДДС</span>
          <h1>Чистая версия для GitHub и Vercel</h1>
          <p>
            Эта сборка специально собрана заново: без мусора, без <code>node_modules</code> в репозитории и с понятной структурой.
          </p>
        </div>
        <form className="card auth-card" onSubmit={login}>
          <h2>Вход</h2>
          <label>
            Email
            <input
              type="email"
              value={loginForm.email}
              onChange={(e) => setLoginForm((prev) => ({ ...prev, email: e.target.value }))}
              placeholder="you@example.com"
            />
          </label>
          <label>
            Пароль
            <input
              type="password"
              value={loginForm.password}
              onChange={(e) => setLoginForm((prev) => ({ ...prev, password: e.target.value }))}
            />
          </label>
          {error && <div className="alert error">{error}</div>}
          <button className="primary" disabled={busy} type="submit">
            {busy ? 'Входим...' : 'Войти'}
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div>
          <div className="brand">TODO ДДС</div>
          <div className="subtext">{profile?.name} • {roleLabel(profile?.role)}</div>
        </div>
        <nav className="tab-list">
          {[
            ['dashboard', 'Дашборд'],
            ['operations', 'Операции'],
            ['debts', 'Долги и планы'],
            ['directories', 'Справочники'],
          ].map(([key, label]) => (
            <button key={key} className={classNames('tab-button', tab === key && 'active')} onClick={() => setTab(key)}>
              {label}
            </button>
          ))}
        </nav>
        <button className="ghost" onClick={logOut}>Выйти</button>
      </aside>

      <main className="content">
        <header className="page-header">
          <div>
            <h1>{tabTitle(tab)}</h1>
            <div className="subtext">Чистый фронтенд под GitHub → Vercel → Supabase</div>
          </div>
          <div className="header-actions">
            <label>
              С
              <input type="date" value={range.from} onChange={(e) => setRange((prev) => ({ ...prev, from: e.target.value }))} />
            </label>
            <label>
              По
              <input type="date" value={range.to} onChange={(e) => setRange((prev) => ({ ...prev, to: e.target.value }))} />
            </label>
          </div>
        </header>

        {error && <div className="alert error">{error}</div>}
        {notice && <div className="alert success">{notice}</div>}

        {tab === 'dashboard' && (
          <>
            <section className="grid metrics-grid">
              <Metric title="Денег сейчас" value={formatMoney(dashboard.totalBalance)} />
              <Metric title="Поступления за период" value={formatMoney(dashboard.income)} />
              <Metric title="Расходы за период" value={formatMoney(dashboard.expense)} />
              <Metric title="Чистый поток" value={formatMoney(dashboard.net)} />
              <Metric title="Нам должны" value={formatMoney(dashboard.debtsToUs)} />
              <Metric title="Мы должны" value={formatMoney(dashboard.debtsWeOwe)} />
            </section>

            <section className="grid two-columns">
              <div className="card">
                <h3>Остатки по счетам</h3>
                <div className="list">
                  {data.accounts.map((item) => (
                    <div className="list-row" key={item.id}>
                      <div>
                        <div className="strong">{item.name}</div>
                        <div className="subtext">{typeLabel(item.type)} · {maps.directions.get(item.linked_direction_id)?.name || 'Общий счет'}</div>
                      </div>
                      <div>{formatMoney(dashboard.balances.get(item.id) ?? 0)}</div>
                    </div>
                  ))}
                </div>
              </div>
              <div className="card">
                <h3>Риск кассового разрыва</h3>
                <div className="list">
                  {dashboard.risk.map((item) => (
                    <div className="list-row" key={item.days}>
                      <div>
                        <div className="strong">Горизонт {item.days} дней</div>
                        <div className="subtext">
                          Плановые: {formatMoney(item.planned)} · Долги: {formatMoney(item.openDebts)} · Регулярные: {formatMoney(item.recurring)}
                        </div>
                      </div>
                      <div className={classNames(item.balanceAfter < 0 && 'danger-text')}>{formatMoney(item.balanceAfter)}</div>
                    </div>
                  ))}
                </div>
              </div>
            </section>
          </>
        )}

        {tab === 'operations' && (
          <section className="grid two-columns">
            <form className="card form-card" onSubmit={addOperation}>
              <h3>Новая операция</h3>
              <div className="quick-types">
                {[
                  ['income', 'Быстрый приход'],
                  ['expense', 'Быстрый расход'],
                  ['transfer', 'Перевод'],
                  ['refund', 'Возврат'],
                ].map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    className={classNames('chip', forms.operation.type === value && 'active-chip')}
                    onClick={() => setForms((prev) => ({ ...prev, operation: { ...prev.operation, type: value } }))}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="grid-form">
                <label>Дата<input type="date" value={forms.operation.operation_date} onChange={(e) => updateForm('operation', 'operation_date', e.target.value, setForms)} /></label>
                <label>Направление<select value={forms.operation.direction_id} onChange={(e) => updateForm('operation', 'direction_id', e.target.value, setForms)}>{optionItems(data.directions)}</select></label>
                <label>Счет<select value={forms.operation.account_id} onChange={(e) => updateForm('operation', 'account_id', e.target.value, setForms)}>{optionItems(data.accounts)}</select></label>
                {forms.operation.type === 'transfer' && <label>Счет назначения<select value={forms.operation.to_account_id} onChange={(e) => updateForm('operation', 'to_account_id', e.target.value, setForms)}>{optionItems(data.accounts)}</select></label>}
                {forms.operation.type !== 'transfer' && <label>Статья<select value={forms.operation.category_id} onChange={(e) => updateForm('operation', 'category_id', e.target.value, setForms)}>{optionItems(data.categories)}</select></label>}
                <label>Контрагент<select value={forms.operation.counterparty_id} onChange={(e) => updateForm('operation', 'counterparty_id', e.target.value, setForms)}><option value="">—</option>{optionItems(data.counterparties)}</select></label>
                <label>Сумма<input type="number" value={forms.operation.amount} onChange={(e) => updateForm('operation', 'amount', e.target.value, setForms)} /></label>
                <label>Кто внес<input value={forms.operation.responsible_name} onChange={(e) => updateForm('operation', 'responsible_name', e.target.value, setForms)} /></label>
                <label className="full-width">Комментарий<input value={forms.operation.comment} onChange={(e) => updateForm('operation', 'comment', e.target.value, setForms)} /></label>
              </div>
              <button className="primary" disabled={!canEdit || busy}>Сохранить операцию</button>
            </form>

            <div className="card">
              <h3>Журнал операций</h3>
              <div className="table-scroll">
                <table>
                  <thead><tr><th>Дата</th><th>Тип</th><th>Направление</th><th>Счет</th><th>Сумма</th><th></th></tr></thead>
                  <tbody>
                    {data.operations.map((item) => (
                      <tr key={item.id}>
                        <td>{formatDate(item.operation_date)}</td>
                        <td>{operationLabel(item.type)}</td>
                        <td>{maps.directions.get(item.direction_id)?.name || '—'}</td>
                        <td>{maps.accounts.get(item.account_id)?.name || '—'}</td>
                        <td>{formatMoney(item.amount)}</td>
                        <td>{canDelete && <button className="danger-link" onClick={() => remove('operations', item.id)}>Удалить</button>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </section>
        )}

        {tab === 'debts' && (
          <div className="stack">
            <section className="grid three-columns">
              <form className="card form-card" onSubmit={addDebt}>
                <h3>Новый долг</h3>
                <div className="grid-form">
                  <label>Тип<select value={forms.debt.type} onChange={(e) => updateForm('debt', 'type', e.target.value, setForms)}><option value="we_owe">Мы должны</option><option value="owed_to_us">Нам должны</option></select></label>
                  <label>Направление<select value={forms.debt.direction_id} onChange={(e) => updateForm('debt', 'direction_id', e.target.value, setForms)}>{optionItems(data.directions)}</select></label>
                  <label>Контрагент<select value={forms.debt.counterparty_id} onChange={(e) => updateForm('debt', 'counterparty_id', e.target.value, setForms)}>{optionItems(data.counterparties)}</select></label>
                  <label>Сумма<input type="number" value={forms.debt.total_amount} onChange={(e) => updateForm('debt', 'total_amount', e.target.value, setForms)} /></label>
                  <label>Дата<input type="date" value={forms.debt.issue_date} onChange={(e) => updateForm('debt', 'issue_date', e.target.value, setForms)} /></label>
                  <label>Срок<input type="date" value={forms.debt.due_date} onChange={(e) => updateForm('debt', 'due_date', e.target.value, setForms)} /></label>
                  <label className="full-width">Комментарий<input value={forms.debt.comment} onChange={(e) => updateForm('debt', 'comment', e.target.value, setForms)} /></label>
                </div>
                <button className="primary" disabled={!canEdit || busy}>Сохранить долг</button>
              </form>

              <form className="card form-card" onSubmit={addPlannedPayment}>
                <h3>Плановый платеж</h3>
                <div className="grid-form">
                  <label>Дата<input type="date" value={forms.plannedPayment.planned_date} onChange={(e) => updateForm('plannedPayment', 'planned_date', e.target.value, setForms)} /></label>
                  <label>Направление<select value={forms.plannedPayment.direction_id} onChange={(e) => updateForm('plannedPayment', 'direction_id', e.target.value, setForms)}>{optionItems(data.directions)}</select></label>
                  <label>Счет<select value={forms.plannedPayment.account_id} onChange={(e) => updateForm('plannedPayment', 'account_id', e.target.value, setForms)}><option value="">—</option>{optionItems(data.accounts)}</select></label>
                  <label>Статья<select value={forms.plannedPayment.category_id} onChange={(e) => updateForm('plannedPayment', 'category_id', e.target.value, setForms)}><option value="">—</option>{optionItems(data.categories)}</select></label>
                  <label>Контрагент<select value={forms.plannedPayment.counterparty_id} onChange={(e) => updateForm('plannedPayment', 'counterparty_id', e.target.value, setForms)}><option value="">—</option>{optionItems(data.counterparties)}</select></label>
                  <label>Сумма<input type="number" value={forms.plannedPayment.amount} onChange={(e) => updateForm('plannedPayment', 'amount', e.target.value, setForms)} /></label>
                  <label className="full-width">Комментарий<input value={forms.plannedPayment.comment} onChange={(e) => updateForm('plannedPayment', 'comment', e.target.value, setForms)} /></label>
                </div>
                <button className="primary" disabled={!canEdit || busy}>Создать план</button>
              </form>

              <form className="card form-card" onSubmit={addRecurringExpense}>
                <h3>Регулярный расход</h3>
                <div className="grid-form">
                  <label>Название<input value={forms.recurringExpense.name} onChange={(e) => updateForm('recurringExpense', 'name', e.target.value, setForms)} /></label>
                  <label>Направление<select value={forms.recurringExpense.direction_id} onChange={(e) => updateForm('recurringExpense', 'direction_id', e.target.value, setForms)}>{optionItems(data.directions)}</select></label>
                  <label>Счет<select value={forms.recurringExpense.account_id} onChange={(e) => updateForm('recurringExpense', 'account_id', e.target.value, setForms)}><option value="">—</option>{optionItems(data.accounts)}</select></label>
                  <label>Статья<select value={forms.recurringExpense.category_id} onChange={(e) => updateForm('recurringExpense', 'category_id', e.target.value, setForms)}><option value="">—</option>{optionItems(data.categories)}</select></label>
                  <label>Сумма<input type="number" value={forms.recurringExpense.amount} onChange={(e) => updateForm('recurringExpense', 'amount', e.target.value, setForms)} /></label>
                  <label>Частота<select value={forms.recurringExpense.frequency} onChange={(e) => updateForm('recurringExpense', 'frequency', e.target.value, setForms)}><option value="weekly">Раз в неделю</option><option value="monthly">Раз в месяц</option><option value="quarterly">Раз в квартал</option></select></label>
                  <label>Старт<input type="date" value={forms.recurringExpense.start_date} onChange={(e) => updateForm('recurringExpense', 'start_date', e.target.value, setForms)} /></label>
                  <label>Следующая дата<input type="date" value={forms.recurringExpense.next_due_date} onChange={(e) => updateForm('recurringExpense', 'next_due_date', e.target.value, setForms)} /></label>
                  <label className="full-width">Комментарий<input value={forms.recurringExpense.comment} onChange={(e) => updateForm('recurringExpense', 'comment', e.target.value, setForms)} /></label>
                </div>
                <button className="primary" disabled={!canEdit || busy}>Сохранить шаблон</button>
              </form>
            </section>

            <section className="grid two-columns">
              <div className="card">
                <h3>Долги</h3>
                <div className="list">
                  {data.debts.map((item) => (
                    <div className="list-row wrap" key={item.id}>
                      <div>
                        <div className="strong">{maps.counterparties.get(item.counterparty_id)?.name || item.counterparty_id}</div>
                        <div className="subtext">{item.type === 'we_owe' ? 'Мы должны' : 'Нам должны'} · Остаток {formatMoney(item.remaining_amount)} · до {formatDate(item.due_date)}</div>
                      </div>
                      <div className="inline-actions">
                        <input
                          type="number"
                          className="small-input"
                          value={forms.debtPayment[item.id] || ''}
                          onChange={(e) => setForms((prev) => ({ ...prev, debtPayment: { ...prev.debtPayment, [item.id]: e.target.value } }))}
                          placeholder="Оплата"
                        />
                        <button className="secondary" disabled={!canEdit || busy} onClick={() => payDebt(item.id, forms.debtPayment[item.id])}>Погасить</button>
                        {canDelete && <button className="danger-link" onClick={() => remove('debts', item.id)}>Удалить</button>}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="card">
                <h3>Планы и регулярные</h3>
                <div className="list">
                  {data.recurringExpenses.map((item) => (
                    <div className="list-row wrap" key={item.id}>
                      <div>
                        <div className="strong">{item.name}</div>
                        <div className="subtext">{formatMoney(item.amount)} · {frequencyLabel(item.frequency)} · {formatDate(item.next_due_date)}</div>
                      </div>
                      <div className="inline-actions">
                        <button className="secondary" disabled={!canEdit || busy} onClick={() => materializeRecurring(item.id)}>Создать платеж</button>
                        {canDelete && <button className="danger-link" onClick={() => remove('recurringExpenses', item.id)}>Удалить</button>}
                      </div>
                    </div>
                  ))}
                  {data.plannedPayments.map((item) => (
                    <div className="list-row" key={item.id}>
                      <div>
                        <div className="strong">{formatMoney(item.amount)}</div>
                        <div className="subtext">{formatDate(item.planned_date)} · {maps.categories.get(item.category_id)?.name || 'Без статьи'}</div>
                      </div>
                      <div className="inline-actions">{canDelete && <button className="danger-link" onClick={() => remove('plannedPayments', item.id)}>Удалить</button>}</div>
                    </div>
                  ))}
                </div>
              </div>
            </section>
          </div>
        )}

        {tab === 'directories' && (
          <div className="grid two-columns">
            <DirectoryCard title="Направления" form={addDirection}>
              <div className="list compact-list">{data.directions.map((item) => <DirectoryRow key={item.id} label={item.name} onDelete={canDelete ? () => remove('directions', item.id) : null} />)}</div>
              <div className="inline-form"><input placeholder="Новое направление" value={forms.direction.name} onChange={(e) => updateForm('direction', 'name', e.target.value, setForms)} /><button className="primary" disabled={!canEdit || busy}>Добавить</button></div>
            </DirectoryCard>

            <DirectoryCard title="Счета и кассы" form={addAccount}>
              <div className="list compact-list">{data.accounts.map((item) => <DirectoryRow key={item.id} label={`${item.name} · ${formatMoney(item.opening_balance)}`} sublabel={`${typeLabel(item.type)} · ${maps.directions.get(item.linked_direction_id)?.name || 'Общий счет'}`} onDelete={canDelete ? () => remove('accounts', item.id) : null} />)}</div>
              <div className="grid-form">
                <input placeholder="Название счета" value={forms.account.name} onChange={(e) => updateForm('account', 'name', e.target.value, setForms)} />
                <select value={forms.account.type} onChange={(e) => updateForm('account', 'type', e.target.value, setForms)}><option value="cash">Наличные</option><option value="bank">Банк</option><option value="qr">QR</option><option value="other">Иное</option></select>
                <select value={forms.account.linked_direction_id} onChange={(e) => updateForm('account', 'linked_direction_id', e.target.value, setForms)}><option value="">Общий счет</option>{optionItems(data.directions)}</select>
                <input type="number" placeholder="Начальный остаток" value={forms.account.opening_balance} onChange={(e) => updateForm('account', 'opening_balance', e.target.value, setForms)} />
                <input className="full-width" placeholder="Комментарий" value={forms.account.comment} onChange={(e) => updateForm('account', 'comment', e.target.value, setForms)} />
                <button className="primary full-width" disabled={!canEdit || busy}>Добавить счет</button>
              </div>
            </DirectoryCard>

            <DirectoryCard title="Статьи ДДС" form={addCategory}>
              <div className="list compact-list">{data.categories.map((item) => <DirectoryRow key={item.id} label={item.name} sublabel={`${categoryTypeLabel(item.type)} · ${item.group_name}`} onDelete={canDelete ? () => remove('categories', item.id) : null} />)}</div>
              <div className="grid-form">
                <input placeholder="Название статьи" value={forms.category.name} onChange={(e) => updateForm('category', 'name', e.target.value, setForms)} />
                <select value={forms.category.type} onChange={(e) => updateForm('category', 'type', e.target.value, setForms)}><option value="income">Приход</option><option value="expense">Расход</option><option value="universal">Универсальная</option></select>
                <input placeholder="Группа" value={forms.category.group_name} onChange={(e) => updateForm('category', 'group_name', e.target.value, setForms)} />
                <input className="full-width" placeholder="Комментарий" value={forms.category.comment} onChange={(e) => updateForm('category', 'comment', e.target.value, setForms)} />
                <button className="primary full-width" disabled={!canEdit || busy}>Добавить статью</button>
              </div>
            </DirectoryCard>

            <DirectoryCard title="Контрагенты" form={addCounterparty}>
              <div className="list compact-list">{data.counterparties.map((item) => <DirectoryRow key={item.id} label={item.name} sublabel={counterpartyTypeLabel(item.type)} onDelete={canDelete ? () => remove('counterparties', item.id) : null} />)}</div>
              <div className="grid-form">
                <input placeholder="Имя или название" value={forms.counterparty.name} onChange={(e) => updateForm('counterparty', 'name', e.target.value, setForms)} />
                <select value={forms.counterparty.type} onChange={(e) => updateForm('counterparty', 'type', e.target.value, setForms)}><option value="client">Клиент</option><option value="supplier">Поставщик</option><option value="contractor">Подрядчик</option><option value="employee">Сотрудник</option><option value="other">Прочее</option></select>
                <input className="full-width" placeholder="Комментарий" value={forms.counterparty.comment} onChange={(e) => updateForm('counterparty', 'comment', e.target.value, setForms)} />
                <button className="primary full-width" disabled={!canEdit || busy}>Добавить контрагента</button>
              </div>
            </DirectoryCard>
          </div>
        )}
      </main>
    </div>
  );
}

function Metric({ title, value }) {
  return (
    <div className="card metric-card">
      <div className="subtext">{title}</div>
      <div className="metric-value">{value}</div>
    </div>
  );
}

function DirectoryCard({ title, children, form }) {
  return (
    <form className="card form-card" onSubmit={form}>
      <h3>{title}</h3>
      {children}
    </form>
  );
}

function DirectoryRow({ label, sublabel, onDelete }) {
  return (
    <div className="list-row wrap">
      <div>
        <div className="strong">{label}</div>
        {sublabel && <div className="subtext">{sublabel}</div>}
      </div>
      {onDelete && <button className="danger-link" type="button" onClick={onDelete}>Удалить</button>}
    </div>
  );
}

function optionItems(items) {
  return items.map((item) => (
    <option key={item.id} value={item.id}>{item.name}</option>
  ));
}

function updateForm(form, key, value, setForms) {
  setForms((prev) => ({ ...prev, [form]: { ...prev[form], [key]: value } }));
}

function tabTitle(tab) {
  return {
    dashboard: 'Дашборд',
    operations: 'Операции',
    debts: 'Долги и планы',
    directories: 'Справочники',
  }[tab];
}

function roleLabel(value) {
  if (value === 'admin') return 'Администратор';
  if (value === 'employee') return 'Сотрудник';
  return 'Просмотр';
}

function typeLabel(value) {
  return { cash: 'Наличные', bank: 'Банк', qr: 'QR', other: 'Иное' }[value] || value;
}

function categoryTypeLabel(value) {
  return { income: 'Приход', expense: 'Расход', universal: 'Универсальная' }[value] || value;
}

function counterpartyTypeLabel(value) {
  return {
    client: 'Клиент',
    supplier: 'Поставщик',
    contractor: 'Подрядчик',
    employee: 'Сотрудник',
    other: 'Прочее',
  }[value] || value;
}

function operationLabel(value) {
  return {
    income: 'Приход',
    expense: 'Расход',
    transfer: 'Перевод',
    refund: 'Возврат',
    partial_payment: 'Частичная оплата',
  }[value] || value;
}

function frequencyLabel(value) {
  return { weekly: 'Еженедельно', monthly: 'Ежемесячно', quarterly: 'Ежеквартально' }[value] || value;
}

export default App;

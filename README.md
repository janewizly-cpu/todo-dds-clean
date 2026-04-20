# TODO — Управленческий ДДС

Чистая версия фронтенда под **GitHub → Vercel → Supabase**.

## Что внутри
- React + Vite
- логин через Supabase Auth
- дашборд с остатками и риском кассового разрыва
- справочники: направления, счета, статьи ДДС, контрагенты
- операции: приход, расход, перевод, возврат
- долги и частичное погашение
- плановые платежи
- регулярные расходы

## Что нужно перед запуском
1. Создать проект в Supabase.
2. Выполнить файл `supabase/schema.sql`.
3. Создать пользователя в `Authentication`.
4. Добавить ему строку в таблицу `profiles` с ролью `admin`.

## Локальный запуск
```bash
npm install
npm run dev
```

Создай файл `.env` рядом с `package.json`:
```env
VITE_SUPABASE_URL=https://your-project.supabase.co
VITE_SUPABASE_ANON_KEY=your_publishable_or_anon_key
```

## Загрузка в GitHub
```bash
git init
git branch -M main
git add .
git commit -m "Initial clean version"
git remote add origin https://github.com/YOUR_LOGIN/todo-dds.git
git push -u origin main
```

## Публикация в Vercel
1. Import Git Repository
2. Выбрать репозиторий `todo-dds`
3. В Environment Variables добавить:
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_ANON_KEY`
4. Нажать Deploy

## Важно
`.env`, `node_modules`, `dist` и `.vercel` уже добавлены в `.gitignore`.

# TrelloClone — Split-Inbox Kanban & Planner

A modern, zero-build **Trello Clone** built with HTML5, CSS3, Vanilla JavaScript, **Supabase** (Auth + Postgres + Realtime), and **PWA** support for multi-device sync across laptop, tablet, and phone.

---

## Features

- **Split-Pane Workspace:**
  - **Collapsible Inbox Sidebar:** Capture quick ideas at the top with inline `+ Add a card`, sort/filter via the `...` menu, and drag cards directly between the Inbox and any Board list.
  - **Horizontal Scrollable Board Canvas:** Create, rename, reorder (drag headers horizontally), collapse (`><`), and manage lists (`Today`, `This Week`, `Later`, `In Progress`, `Completed`, or custom lists).
  - **Planner View:** Rolling 7-day timeline + Unscheduled column organized by card due date, with one-click day scheduling.
  - **Floating Bottom Dock:** Instant switching between **Inbox**, **Planner**, **Board**, and **Switch boards**.
- **Rich Card Details Modal:**
  - Circular completion checkbox on both the card front and inside the modal
  - Color & gradient card covers
  - Color-coded & custom labels (with expandable label text on card fronts)
  - Interactive checklists with live completion percentage bar
  - Due dates with color-coded status pills (`Overdue`, `Due Soon`, `Completed`)
  - Markdown-friendly description editor with live preview
  - Timestamped activity & comments log
  - Move (across boards/Inbox), Copy, and Delete actions
- **Customizable Board Themes:** Switch between Trello gradients (`Magenta`, `Ocean`, `Forest`, `Sunset`), `Dark Slate`, and a **Soft Neumorphic (`#e0e5ec`)** theme from the board background palette.
- **Multi-Device Cloud Sync (Supabase):**
  - Email/Password & Google OAuth authentication via `@supabase/supabase-js` v2
  - Postgres persistence with **Row Level Security (RLS)** so each user only accesses their own data
  - **Supabase Realtime** subscriptions for instant cross-device updates
  - Automatic starter workspace seeding on first sign-in (with **Reset Demo Data** in settings)
- **Mobile Touch & PWA Support:**
  - Long-press touchscreen drag-and-drop with edge auto-scrolling
  - Responsive drawer layout & safe-area dock spacing
  - Installable as a standalone Progressive Web App (`manifest.json` + `sw.js`)

---

## Tech Stack

- **Frontend:** HTML5, CSS3 (CSS Variables + Flexbox/Grid), Vanilla JavaScript
- **Backend / Sync:** Supabase (`@supabase/supabase-js` v2 — Auth, Postgres, Realtime)
- **PWA:** Web App Manifest (`manifest.json`) & Service Worker (`sw.js`)

---

## Project Structure

```text
├── index.html           # Auth screen, split-pane layout, dock, and modals
├── styles.css           # Modern Trello themes, Soft Neumorphic preset, responsive & Auth CSS
├── state.js             # Supabase Postgres queries, row mappers, Realtime subscription & demo seeder
├── app.js               # Auth flow, UI rendering, drag-and-drop (desktop + touch), Planner & shortcuts
├── supabase-config.js   # Supabase project URL & public anon/publishable key
├── supabase-schema.sql  # Postgres tables (boards, lists, labels, cards), RLS policies & Realtime setup
├── manifest.json        # PWA standalone app manifest
├── sw.js                # Service Worker for app-shell caching
└── icons/
    ├── icon-192.png     # 192x192 PWA icon
    └── icon-512.png     # 512x512 PWA icon
```

---

## Supabase Setup

1. **Create a Supabase Project** at [supabase.com](https://supabase.com).
2. **Run the Database Schema:**
   - Open **SQL Editor** in your Supabase Dashboard.
   - Paste the contents of [`supabase-schema.sql`](supabase-schema.sql) and click **Run**.
   - This creates `boards`, `lists`, `labels`, and `cards`, enables RLS (`auth.uid() = user_id`), and adds all four tables to the `supabase_realtime` publication.
3. **Configure Authentication:**
   - Under **Authentication → Providers**, make sure **Email** is enabled.
   - *(Optional)* To enable **Google OAuth**, toggle **Google** on, add your Google Cloud OAuth Client ID & Secret (with authorized redirect URI `https://<your-project-ref>.supabase.co/auth/v1/callback`), and add your site URL (e.g., `https://your-app.vercel.app/**` or `http://localhost:8080/**`) under **Authentication → URL Configuration → Redirect URLs**.
4. **Update `supabase-config.js`:**
   ```js
   window.SUPABASE_CONFIG = {
     url: 'https://your-project-ref.supabase.co',
     anonKey: 'your-public-anon-or-publishable-key',
   };
   ```

---

## Running & Deploying

Because there is no build step, you can deploy the repository directly to any static host (**Vercel**, **Netlify**, **GitHub Pages**, or **Cloudflare Pages**) or serve it locally over HTTP (e.g., with VS Code **Live Server**).

> **Note:** Serving over `https://` (or `http://localhost`) is required for Google OAuth redirects and PWA installation on mobile and desktop browsers.

---

## Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `N` or `C` | Open Quick Create modal (New Card / New Board) |
| `F` | Focus global search bar |
| `B` | Open Board Switcher |
| `Esc` | Close active modal, popover, or inline composer |

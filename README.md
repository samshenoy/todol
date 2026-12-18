# Daylist 2.0 — Multi-user To-Do Manager

A full-stack task manager with an Express/Node.js API, MongoDB persistence, JWT authentication, and an Electron desktop shell.

## Features

- Email/password sign-up and login; bcrypt password hashing and signed JWT sessions.
- Multi-user data isolation: every task and list is scoped to the authenticated user.
- MongoDB collections for users, lists, and tasks.
- Task title, notes, due date/time, completion state, list, and priority (low/medium/high/urgent).
- Create custom lists; starter lists are Personal, Chores, and College.
- Search tasks by title/notes; filter by list, status, and priority.
- Dark/light theme saved to the user's account.
- Due-date desktop/browser notifications while the app is running and the user is signed in.
- Password reset flow with expiring, hashed reset tokens. Configure SMTP for email delivery.
- Account deletion removes the user's tasks, lists, and account after password confirmation.
- Electron Windows installer with the Daylist icon.

## Requirements

- Node.js 18+ (Node.js 20 LTS recommended)
- MongoDB Atlas cluster or a reachable MongoDB server
- For desktop packaging: Windows (to build the Windows NSIS installer)

## Setup

1. Extract the project and open this directory in a terminal.
2. Install dependencies:

   ```bash
   npm install
   ```

3. Copy `.env.example` to `.env` and set:
   - `MONGODB_URI`: MongoDB Atlas connection string. Create a database user and allow your deployment host's IP in Atlas Network Access. For Render, use the provider's supported outbound access configuration; do not leave a production database open to the world unless you understand the risk.
   - `JWT_SECRET`: a long random secret (never commit it).
   - `APP_URL`: public app URL when deployed.
4. Start the server:

   ```bash
   npm start
   ```

5. Open http://localhost:3000.

## MongoDB Atlas

Create a free cluster, create a database user, configure network access, and copy the Node.js driver connection string. Replace the username/password and database name in `MONGODB_URI`. The application creates its collections and indexes through Mongoose models as data is saved.

## Desktop app

The Electron shell starts the same Express server locally and opens it in a desktop window. The desktop app still connects to the configured MongoDB server, so an internet connection and a reachable MongoDB instance are required. Configure `.env` before launching.

```bash
npm run desktop
```

Build a Windows installer:

```bash
npm run dist
```

The installer is created in `dist/`. Due-date notifications are checked every 30 seconds while Daylist is open and signed in. Windows notification settings must allow notifications for Daylist. Notifications cannot fire while the app is fully closed in this implementation.

## Deploy to Render

1. Push this project to GitHub.
2. Create a Render **Web Service** connected to the repository.
3. Root directory: the directory containing `package.json` (leave blank if it is repository root).
4. Build command: `npm install`
5. Start command: `npm start`
6. Add environment variables in Render: `MONGODB_URI`, `JWT_SECRET`, `APP_URL`, and optional SMTP variables.
7. Deploy. GitHub Pages is not suitable for this app because it requires a running Node.js backend.

Use a persistent MongoDB service such as Atlas; do not use local JSON-file storage for production.

## Password reset email

Set `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, and `SMTP_FROM`. The API generates a cryptographically random token, stores only its SHA-256 hash, and expires it after 30 minutes. Without SMTP, the token is returned only in non-production mode to support local testing; production responds generically and does not expose tokens.

## API overview

All endpoints except sign-up, login, health, and reset request/confirmation require `Authorization: Bearer <JWT>`.

| Method | Route | Purpose |
|---|---|---|
| POST | `/api/auth/signup` | Create account and starter lists |
| POST | `/api/auth/login` | Sign in |
| GET | `/api/auth/me` | Current account |
| POST | `/api/auth/forgot-password` | Request reset email |
| POST | `/api/auth/reset-password` | Complete password reset |
| DELETE | `/api/account` | Delete account (password confirmation) |
| GET/PATCH | `/api/settings` | Read/update theme |
| GET/POST | `/api/lists` | List/create lists |
| PATCH/DELETE | `/api/lists/:id` | Rename/delete empty list |
| GET/POST | `/api/tasks` | Search/filter tasks; create task |
| PATCH/DELETE | `/api/tasks/:id` | Update/delete task |
| GET | `/api/health` | Health and database connection status |

## Data model

- **User**: name, unique email, bcrypt password hash, theme, password-reset token hash/expiry.
- **List**: owner user ID, name, color.
- **Task**: owner user ID, list ID, title, notes, due date, priority, completion and notification timestamp.

All read/update/delete operations use the authenticated owner ID. Never trust a user ID supplied by the browser.

## Security and operational notes

- Set a strong `JWT_SECRET` and keep `.env` out of Git.
- Use HTTPS in production and a secure SMTP provider.
- Configure MongoDB Atlas network access and strong credentials.
- The password-reset email is optional until SMTP variables are configured.
- Notifications are client-side reminders; they require the desktop/browser app to remain open. System-level reminders while the app is closed would require a separate OS scheduler/background process.
- For production, consider rate limiting auth endpoints, email verification, refresh-token/session revocation, audit logging, and automated database backups.

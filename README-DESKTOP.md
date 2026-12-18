# Daylist Desktop

1. Install Node.js 20 LTS.
2. Copy `.env.example` to `.env`; configure MongoDB Atlas and JWT_SECRET.
3. Run `npm install`.
4. Run `npm run desktop` to launch the Electron app.
5. Run `npm run dist` on Windows to build the NSIS installer in `dist/`.

The desktop app uses the same MongoDB-backed account and task API as the hosted app. Due-date notifications are shown while the app is open and signed in. See README.md for deployment, SMTP password reset, API routes, and security notes.

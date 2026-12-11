# CampusArena (`https://adityalabs.online`)

Zero-Cash Model B Shared-Pool Sports Prediction Web Application built with **FastAPI**, **SQLite**, **Firebase Google Sign-In**, and a mobile-first frontend.

## Project Structure
- `backend/` — FastAPI app (`main.py`), environment config (`config.py`), Firebase Google token verifier (`firebase_auth.py`), and transactional Model B SQLite engine (`store.py`).
- `frontend/` — Mobile-first public WebUI (`index.html`, `styles.css`, `app.js`) and hidden operator console (`admin.html`, `admin.js` served exclusively at `/admin`).
- `.env` / `.env.example` — Environment secrets & Firebase configuration.
- `firestore.rules` — Strict Firebase Firestore Security Rules.
- `tests/test_api.py` — FastAPI + Model B + auth test suite.

## Setup & Run (with Python `.venv`)
```bash
# Activate the virtual environment
source .venv/bin/activate

# Install dependencies (already installed in .venv)
pip install -r requirements.txt

# Run the FastAPI server
uvicorn backend.main:app --host 0.0.0.0 --port 8000
```
- Public app: `http://localhost:8000/`
- Operator console: `http://localhost:8000/admin` (Google Sign-In restricted to `CAMPUS_ARENA_OPERATOR_EMAIL`)

## Firebase Google Sign-In Setup
1. Go to [Firebase Console](https://console.firebase.google.com/) and create/open your project.
2. Open **Authentication → Sign-in method → Add new provider → Google**, toggle **Enable**, set your support email, and save.
3. Under **Authentication → Settings → Authorized domains**, add `adityalabs.online` (and `localhost` for local testing).
4. Go to **Project Settings (gear icon) → General → Your apps → Web app (`</>`)**, register a web app, and copy the values into `.env`:
   - `FIREBASE_API_KEY`
   - `FIREBASE_AUTH_DOMAIN`
   - `FIREBASE_PROJECT_ID`
   - `FIREBASE_STORAGE_BUCKET`
   - `FIREBASE_MESSAGING_SENDER_ID`
   - `FIREBASE_APP_ID`
5. *(Optional)* In **Project Settings → Service Accounts → Generate new private key**, save the JSON as `firebase-service-account.json` in the project root and set `FIREBASE_SERVICE_ACCOUNT_PATH=./firebase-service-account.json` in `.env`. (Even without it, the backend verifies Firebase Google ID tokens using `FIREBASE_PROJECT_ID` + Google's public certs.)
6. Set `CAMPUS_ARENA_OPERATOR_EMAIL=bholeaditya11@gmail.com` in `.env` (only this verified Google account is allowed to sign in to `/admin`).

## Run Tests
```bash
.venv/bin/python -m unittest tests/test_api.py -v
```

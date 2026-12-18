# LifeOS Backend

Industry-ready Node.js backend with Express, Mongoose, and MongoDB Atlas.

## Features

- ✅ Express.js REST API
- ✅ MongoDB Atlas integration with Mongoose
- ✅ JWT-based authentication
- ✅ Password hashing with bcrypt
- ✅ Input validation with express-validator
- ✅ Error handling middleware
- ✅ Rate limiting
- ✅ Security headers with Helmet
- ✅ CORS configuration
- ✅ Winston logging
- ✅ Environment variable management
- ✅ Modular architecture

## Project Structure

```
src/
├─ config/
│  ├─ db.js              # MongoDB connection
│  ├─ env.js              # Environment variables
│  └─ constants.js        # Application constants
│
├─ modules/
│  ├─ auth/               # Authentication module
│  │  ├─ auth.controller.js
│  │  ├─ auth.service.js
│  │  ├─ auth.routes.js
│  │  └─ auth.schema.js
│  │
│  ├─ dashboard/          # Dashboard module
│  │  ├─ dashboard.controller.js
│  │  ├─ dashboard.service.js
│  │  └─ dashboard.routes.js
│  │
│  ├─ tasks/              # Tasks module (to be implemented)
│  ├─ expenses/           # Expenses module (to be implemented)
│  ├─ subscriptions/      # Subscriptions module (to be implemented)
│  ├─ journal/            # Journal module (to be implemented)
│  └─ goals/              # Goals module (to be implemented)
│
├─ middlewares/
│  ├─ auth.middleware.js      # JWT authentication
│  ├─ error.middleware.js      # Error handling
│  └─ rateLimit.middleware.js # Rate limiting
│
├─ utils/
│  ├─ date.util.js        # Date utilities
│  ├─ response.util.js    # Response helpers
│  └─ logger.util.js      # Winston logger
│
├─ app.js                 # Express app configuration
└─ server.js              # Server entry point
```

## Installation

1. Navigate to the backend directory:
   ```bash
   cd backend
   ```

2. Install dependencies:
   ```bash
   npm install
   ```

3. Create a `.env` file based on `.env.example`:
   ```bash
   cp .env.example .env
   ```

4. Update `.env` with your configuration:
   - MongoDB Atlas connection string
   - JWT secret key
   - Other environment variables

## Running the Application

### Development
```bash
npm run dev
```

### Production
```bash
npm start
```

## API Endpoints

### Authentication
- `POST /api/auth/register` - Register a new user
- `POST /api/auth/login` - Login user
- `GET /api/auth/profile` - Get current user profile (requires authentication)

### Dashboard
- `GET /api/dashboard` - Get dashboard data (requires authentication)

### Health Check
- `GET /health` - Server health check

## Environment Variables

See `.env.example` for all required environment variables.

## Security Features

- Password hashing with bcrypt
- JWT token authentication
- Rate limiting on API endpoints
- Helmet.js for security headers
- Input validation
- CORS configuration

## Logging

Logs are written to:
- Console (development)
- `logs/combined.log` (all logs)
- `logs/error.log` (errors only)
- `logs/exceptions.log` (uncaught exceptions)
- `logs/rejections.log` (unhandled rejections)

## Next Steps

1. Implement remaining modules (tasks, expenses, subscriptions, journal, goals)
2. Add unit and integration tests
3. Add API documentation (Swagger/OpenAPI)
4. Set up CI/CD pipeline
5. Add database migrations
6. Implement caching (Redis)

## License

ISC

### AI Brain runtime

`POST /api/brain/chat` runs one bounded assistant turn through the existing authenticated SSE endpoint. The runtime sends each validated read result back to the model, which can call another tool or answer. Identical calls within a turn reuse their first result. The turn stops at an answer, a proposed write, a limit, or a provider failure. A proposed write uses the existing approval endpoints. The next chat request sees any saved approval outcome.

`runtime/context.js` combines recent dialogue, bounded evidence from stored tool results, and relevant excerpts from older turns. Automatic personal memory remains internal. OpenAI and Gemini adapters translate the active turn's tool calls and results into their native formats.

`connectors/lifeos.js` registers the current Journal and Money tools. To add a connector, pass a new connector to `createToolRegistry` in `tools/registry.js`:

- Declare unique tool names, the model-facing argument schema, and a host-owned read, write, or destructive policy.
- Supply a validator that returns validated arguments. Implement `invoke(args, scope)` to return a JSON object with a short summary and bounded evidence. Scope carries the authenticated user, conversation, locale, and cancellation signal.
- For writes, supply `preview(args, scope)` with the approved arguments, verification, and any connector state needed for execution. The runtime stages the preview. Only the confirmation path can invoke it. Connector writes need their own idempotency or receipt recovery.
- An MCP adapter can implement this interface when added. Keep discovery, OAuth credentials, tool allowlists, and write policy in the backend.

Run `BRAIN_TEST_MONGODB_URI=mongodb://127.0.0.1:27017 npm run test:brain` against a disposable MongoDB instance. The suite creates a unique database and mocks provider traffic.

#### Calculator

`math.calculate` is a read-only Brain tool. It accepts decimal numbers, parentheses, addition, subtraction, multiplication, division, and postfix percentages. The calculation uses exact decimal inputs, with ties rounded away from zero at the requested final precision. Currency calculations normally request two decimal places. For example, `4465.50 * 2` returns `8931.00` when called with two decimal places.

#### Live model evaluation

Run `BRAIN_TEST_MONGODB_URI=mongodb://127.0.0.1:27017 npm run test:brain:live` with `OPENAI_API_KEY` and `GOOGLE_AI_API_KEY` in the backend environment. This opt-in command makes paid requests to the configured OpenAI and Gemini model IDs and creates and drops a separate test database with synthetic fixtures. Use `npm run test:brain:live -- openai` or `npm run test:brain:live -- gemini` to test one provider. The suite checks calculator routing, dependent tool calls, follow-up context, and that a proposed expense cannot bypass approval.

#### Google Calendar availability

The optional connector can check dates and fully free weekends on the connected account's primary Google Calendar. It asks for the Google `calendar.freebusy` scope only. It never requests event names or exposes a Calendar write tool.

Enable the Google Calendar API, set up the OAuth consent screen, and create a **Web application** OAuth client in Google Cloud. Register the exact value of `GOOGLE_CALENDAR_REDIRECT_URI` as an authorized redirect URI. For the local preview, use `http://127.0.0.1:3000/api/brain/connectors/google-calendar/callback`. Fill the five `GOOGLE_CALENDAR_*` settings from `.env.example` in the backend's private `.env` and restart it. Add your Google account as a test user if the consent screen is in testing mode. Keep the token encryption key stable across restarts. After setting up OAuth, open **AI Brain → Google Calendar → Connect Google Calendar**. Disconnect from the same control to remove the local grant and request revocation from Google.

The regular Brain regression suite covers the OAuth handshake and the combined Calendar and trip-spending workflow with simulated provider responses. With `BRAIN_TEST_MONGODB_URI` pointing to a disposable local database, `npm run test:brain:calendar:live -- openai` (or `-- gemini`) uses a real model with synthetic Google Calendar availability. That command does not access anyone's Google account.

## Run Brain Live locally

Add these entries to the root `.env` in `lifeos-backend`:

```dotenv
BRAIN_LIVE_ENABLED=true
FISH_API_KEY=your_fish_audio_api_key
```

Use a Fish Audio key with Realtime access and available API credit. Keep the key on the backend. Install the backend dependencies with `npm install` if needed, then restart `npm run dev` from the backend directory so it reloads `.env`. A running nodemon process can also be restarted with `rs`.

Open the local frontend, sign in to a Lifetime account, and choose **More → AI Brain → Go Live → Start call**. Allow mic access and try a fictional question such as “What is 4,640.50 divided by two?” Press **End call** to see the saved recap in the thread. Calls have a 10-minute cap shown in the Live countdown and can end earlier after 35 seconds of silence. A full 10-minute call costs about USD 0.20 at the configured Fish Audio rate. Live stays disabled with the flag off and shows setup required when the key is absent.

Live uses the same LifeOS tool registry as typed Chat. When you start a call, Fish Audio can receive the microphone audio, recent text from the current conversation, stored preferences, and the relevant tool results. LifeOS keeps raw audio out of storage. The Calendar connector still requires an existing Google connection and reads only primary-calendar availability.

Diary and spending changes use the same on-screen review cards as Chat. Type `ARCHIVE` and click **Confirm** for diary archives. A new spoken turn or the end of a call closes any unconfirmed Live review. Completed tool results and available caller transcripts are saved in the same chat.

# PickMate

PickMate is a shopping app for discovering home audio products, comparing options, and delegating shopping tasks to Picki, a personal shopping agent.

Browse the catalog, filter search results, save favorites, manage a cart, and preview a purchase. Ask Picki about a product without leaving its detail page. My Tasks and Updates keep ongoing work and results in one place. Accounts keep each user's conversations, purchases, preferences, and tasks separate.

## Product screenshots

<table>
  <tr>
    <td align="center"><img src="screenshots/home/home.png" alt="Home with audio categories and featured collections" width="200"><br>Home</td>
    <td align="center"><img src="screenshots/product-detail/detail.png" alt="Product detail with price and Ask Picki" width="200"><br>Product detail</td>
    <td align="center"><img src="screenshots/picki/linked-task-result.png" alt="Picki working on a home audio plan" width="200"><br>Picki</td>
    <td align="center"><img src="screenshots/price-watch/active.png" alt="Price Watch with price history and target" width="200"><br>Price Watch</td>
  </tr>
</table>

[Browse the screenshot gallery](screenshots/) · [Feature overview](screenshots/design/feature-overview.jpg) · [Icon system](screenshots/design/pickmate-icon-system.png)

## Personal Shopping Agent skills

| Skill | What it does |
| --- | --- |
| [Price Watch](screenshots/price-watch/) | Tracks products against price targets and shows price history. |
| [Find Deals](screenshots/find-deals/) | Compares cart totals and surfaces lower-priced alternatives. |
| [Compare](screenshots/compare/) | Compares specifications, prices, and review evidence side by side. |
| [Smart Watch](screenshots/smart-watch/) | Monitors the catalog for products that meet saved criteria. |
| [Shopping Plans](screenshots/shopping-plans/) | Organizes purchases around a budget, checklist, and candidates. |
| [Reminders](screenshots/reminders/) | Schedules one-time or recurring shopping reminders. |
| [Product Care](screenshots/product-care/) | Keeps purchase records and helps with post-purchase follow-ups. |
| [Shopping Research](screenshots/shopping-research/) | Summarizes ratings, common issues, and archived review evidence. |

Picki can combine skills in one request, such as planning a home audio setup, comparing candidates, tracking prices, and scheduling a reminder.

## Architecture

| Component | Technology |
| --- | --- |
| Client | Expo, React Native, Expo Router, and TypeScript |
| API | FastAPI, Python, and Pydantic |
| Agent | Picki's orchestration layer, with validated tool calls and an optional OpenAI-compatible model endpoint |
| Worker | Separate Python process that runs scheduled tasks and saves updates |
| Storage | Local SQLite catalog and a separate application database for accounts, conversations, memory, and tasks |

## Run locally

Use Python 3.11 and Node.js 20 with npm. Place an authorized, compatible Home Audio & Theater catalog at `apps/api/data/home-audio-1000.db`, or set `PICKMATE_PRODUCT_DB_PATH` to its location. If you have a compatible source database with this category, use `scripts/build_home_audio_1000.py --help` to see how to prepare the subset. Catalog data and attribution are described in the [third-party notices](THIRD_PARTY_NOTICES.md).

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r apps/api/requirements.txt
cp -n .env.example .env
npm ci
```

Run the API, Worker, and Expo client in separate terminals from the repository root.

```bash
# Terminal 1
source .venv/bin/activate
npm run dev:api

# Terminal 2
source .venv/bin/activate
npm run dev:worker

# Terminal 3, with the native development build installed on your device
EXPO_PUBLIC_ACCOUNT_MODE=false EXPO_PUBLIC_DEMO_MODE=false \
  EXPO_PUBLIC_API_URL=http://127.0.0.1:8011 npm --workspace @pickmate/expo run start -- --dev-client
```

To install a development build, run `npx expo run:ios` or `npx expo run:android` from `apps/expo` with Xcode or the Android SDK configured. Use `10.0.2.2` in the API URL on the Android emulator, or the host's LAN address on a physical device. The API health check is available at `/health` on port 8011. To test sign-up and login on a simulator, use a separate application database, run the API and Worker with `APP_ENV=production` and `PICKMATE_PUBLIC_ORIGIN=https://127.0.0.1:8011`, and set `EXPO_PUBLIC_ACCOUNT_MODE=true` on the native client.

## Configuration

- Copy [`.env.example`](.env.example) for local development. The API and Worker share the same application database and catalog. The application initializes and migrates its SQLite database on startup.
- `PICKMATE_OFFER_MODE=simulated` uses reproducible prices derived from the local catalog. The interface labels simulated prices. The mobile checkout screen is a local purchase preview.
- The default agent runs without a model key. To connect an OpenAI-compatible endpoint, set `LLM_MODE=real`, `PICKI_AGENT_MODE=assist`, and the server-side `PICKI_MODEL_BASE_URL`, `PICKI_MODEL_API_KEY`, and `PICKI_MODEL_NAME` values. Keep secrets out of `EXPO_PUBLIC_*`.
- Set `PICKMATE_DEV_POSTGRES_PASSWORD` locally if you enable the optional PostgreSQL service in the Compose `extras` profile. See the [deployment runbook](docs/deployment.md) for Docker Compose, database backups, and production configuration.
